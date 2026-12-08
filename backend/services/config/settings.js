/**
 * Admin-editable business settings (subscriptions spec, section 8 "Settings"): the private
 * free-contact limit, the SafePay fee and the promotion («Haster») price and duration.
 *
 * Stored in GlobalConfig (one document per key). Every value has a default here, so a fresh
 * database behaves exactly as before, and a bounds check, so an admin typo cannot set a 0 kr
 * promotion or a 300 % fee. Changes go through `updateSetting`, which logs who changed what.
 *
 * Money stays honest when a value changes:
 *   - SafePay: each order keeps the percent and the floor it was charged under
 *     (`Order.safePayFeePercent`, `Order.safePayFeeMinNok`, written at checkout), so a new
 *     rate only applies to new checkouts. Both are VAT included.
 *   - Promotion: each purchase keeps its own `amountMinor`; the duration applies to marks
 *     set after the change.
 *
 * ponytail: values are cached in memory and re-read every 60 s, so the sync readers
 * (fee maths, the expiry window) need no database call. Ceiling: another server instance
 * sees a change up to 60 s late. Upgrade path: publish changes over Redis pub/sub.
 */
const mongoose = require('mongoose');
const GlobalConfig = require('../../models/GlobalConfig');

const DAY_MINUTES = 24 * 60;

const durationDefault = () => {
  const minutes = Number(process.env.HAST_DURATION_MINUTES);
  return Number.isFinite(minutes) && minutes > 0 ? minutes : 3 * DAY_MINUTES;
};

/**
 * key → definition. `public` settings are readable without login (the web shows them).
 * `type`: 'number' (the default: unit, integer, min, max), 'boolean' (an on/off switch) or 'text'
 * (`pattern`, `maxLength`; empty means off).
 */
const DEFINITIONS = {
  FREE_PRIVATE_JOB_PRICE_LIMIT: {
    label: 'Grense for gratis kontakt (privat)',
    description: 'Private brukere kontakter gratis på oppdrag under dette beløpet.',
    unit: 'kr',
    integer: true,
    min: 0,
    max: 1_000_000,
    default: () => 5000,
    public: true,
  },
  SAFEPAY_FEE_PERCENT: {
    label: 'SafePay-gebyr',
    description: 'Inkl. mva. Gjelder nye SafePay-betalinger. Betalte ordrer beholder sin sats.',
    unit: '%',
    integer: false,
    min: 0,
    max: 20,
    default: () => 3,
    public: true,
  },
  // The fee is a percent, but never under this (client decision 2026-12-07: 3 %, min. 29 kr).
  SAFEPAY_FEE_MIN_NOK: {
    label: 'Minste SafePay-gebyr',
    description:
      'Inkl. mva. Gebyret er prosenten over, men aldri under dette beløpet. Gjelder nye SafePay-betalinger.',
    unit: 'kr',
    integer: true,
    min: 0,
    max: 10_000,
    default: () => 29,
    public: true,
  },
  URGENT_PRICE_NOK: {
    label: 'Pris for «Haster»',
    description: 'Gjelder nye kjøp. Stripe krever minst 3 kr.',
    unit: 'kr',
    integer: true,
    min: 3,
    max: 10_000,
    default: () => 39,
    public: true,
  },
  URGENT_DURATION_MINUTES: {
    label: 'Varighet for «Haster»',
    description: 'Hvor lenge merket varer. Gjelder merker som settes etter endringen.',
    unit: 'min',
    integer: true,
    min: 1,
    max: 30 * DAY_MINUTES,
    default: durationDefault,
    public: true, // the web and the app say «i 3 dager»
  },
  // Promotion («Fremhev», subscriptions spec section 7): paid with Stripe Checkout (client decision
  // 2026-12-07), separate from «Haster».
  PROMOTION_PRICE_NOK: {
    label: 'Pris for fremheving',
    description: 'Betales i Stripe Checkout. Gjelder nye kjøp.',
    unit: 'kr',
    integer: true,
    min: 1,
    max: 10_000,
    default: () => 15,
    public: true,
  },
  PROMOTION_DURATION_MINUTES: {
    label: 'Varighet for fremheving',
    description:
      'Hvor lenge annonsen er fremhevet. Gjelder fremhevinger som starter etter endringen.',
    unit: 'min',
    integer: true,
    min: 1,
    max: 30 * DAY_MINUTES,
    default: () => DAY_MINUTES,
    public: true,
  },
  // Client decision 2026-12-07: until SafePay charges on the contractor's own Stripe account
  // (estimated 4-6 weeks, after launch), a SafePay job is at most 20 000 kr. 0 = no limit.
  SAFEPAY_MAX_JOB_NOK: {
    label: 'Maks oppdragsbeløp med SafePay',
    description:
      'Høyeste avtalte pris for et SafePay-oppdrag. Over grensen avtales oppdraget uten SafePay. 0 = ingen grense.',
    unit: 'kr',
    integer: true,
    min: 0,
    max: 1_000_000,
    default: () => 20000,
    public: true,
  },
  // Client decision 2026-12-07: «No complaint within 48 hours after the job is marked done →
  // automatic payout». Each order keeps the moment it got (Order.autoReleaseAt).
  SAFEPAY_AUTO_RELEASE_HOURS: {
    label: 'Automatisk utbetaling etter',
    description:
      'Tid etter at oppdraget er meldt ferdig før betalingen frigis uten svar fra oppdragsgiver. Gjelder oppdrag som meldes ferdig etter endringen.',
    unit: 't',
    integer: true,
    min: 1,
    max: 1440, // 60 days: well inside Stripe's 90-day window
    default: () => 48,
    public: false,
  },
  SAFEPAY_AUTO_RELEASE_WARN_HOURS: {
    label: 'Varsel før automatisk utbetaling',
    description:
      'Så lenge før den automatiske utbetalingen får oppdragsgiver et varsel. Aldri lenger enn tiden over.',
    unit: 't',
    integer: true,
    min: 0,
    max: 720,
    default: () => 24,
    public: false,
  },
  // Client decision 2026-12-07: no agreement in a dispute within 30 days → refund to the
  // customer; a case still open after 80 days → admin alert (services/safepay/caseDeadlines).
  SAFEPAY_DISPUTE_AUTO_REFUND_DAYS: {
    label: 'Automatisk refusjon av tvist etter',
    description:
      'En tvist uten enighet refunderes automatisk til oppdragsgiver etter så mange dager. En åpen bank-chargeback avgjøres av banken, aldri her.',
    unit: 'd',
    integer: true,
    min: 1,
    max: 80,
    default: () => 30,
    public: false,
  },
  SAFEPAY_CASE_ALERT_DAYS: {
    label: 'Varsel til admin for åpen sak etter',
    description:
      'En SafePay-sak der pengene fortsatt holdes etter så mange dager gir et varsel til super admin (Stripe: 90 dager).',
    unit: 'd',
    integer: true,
    min: 1,
    max: 89,
    default: () => 80,
    public: false,
  },
  // Payment switches (client decisions 2026-12-07), managed here instead of the server's env.
  SAFEPAY_VIPPS_ENABLED: {
    type: 'boolean',
    label: 'Vipps i SafePay, Haster og fremheving (via Stripe)',
    description:
      'Slå på først når Stripe har godkjent Vipps for kontoen. Avviser Stripe Vipps, betales det uten Vipps.',
    // Until an admin saves it, the server's old env switch decides.
    default: () => process.env.SAFEPAY_VIPPS_ENABLED === 'true',
    public: false,
  },
  // Point 2 (client, 2026-12-07; design chosen 2026-12-08): the job is charged on the
  // provider's own Stripe account and Jobblo keeps only its fee (services/safepay/directCharges.js).
  // Only orders checked out while this is on use it; every older order keeps the platform flow.
  SAFEPAY_DIRECT_CHARGES_ENABLED: {
    type: 'boolean',
    label: 'SafePay direkte på utførerens Stripe-konto',
    description:
      'Nye SafePay-betalinger belastes utførerens egen Stripe-konto, og Jobblo tar bare gebyret. Gjelder bare utførere med ny utbetalingskonto; andre bruker dagens løsning med beløpsgrensen.',
    default: () => false,
    // Public: with it on, the hiring page leaves the SafePay limit to the server, which knows
    // whether this provider's own account takes the charge.
    public: true,
  },
  // Client, 2026-12-07 (renovation point 9): the 2 G line is set by admin, not in code.
  RENOVATION_LARGE_PROJECT_KR: {
    label: 'Grense for store oppussingsprosjekter (2 G)',
    description:
      'Fra denne prisen nevner oppussingsavtalen standardkontrakten Byggblankett 3501. Vanligvis 2 G (to ganger folketrygdens grunnbeløp); oppdater når G endres i mai. Gjelder nye avtaler, ikke signerte.',
    unit: 'kr',
    integer: true,
    min: 10_000,
    max: 10_000_000,
    default: () => 260000,
    public: false,
  },
  VIPPS_PAYMENT_LIVE: {
    type: 'boolean',
    label: 'Vis Vipps-logo',
    description:
      'Viser Vipps-logoen på forsiden, i bunnteksten og i appen. Slå på når Vipps-betaling er i drift.',
    default: () => false,
    public: true,
  },
  STRIPE_VAT_TAX_RATE_ID_TEST: {
    type: 'text',
    label: 'Stripe mva-sats for abonnement (TEST)',
    description:
      'Id for en inkluderende 25 % mva-sats i Stripe (txr_…), vises som mva på fakturaene. Tom = av. En sats som ikke er inkluderende 25 % brukes aldri.',
    pattern: /^(txr_[A-Za-z0-9]+)?$/,
    maxLength: 100,
    default: () => String(process.env.STRIPE_VAT_TAX_RATE_ID_TEST || '').trim(),
    public: false,
  },
  STRIPE_VAT_TAX_RATE_ID: {
    type: 'text',
    label: 'Stripe mva-sats for abonnement (LIVE)',
    description:
      'Id for en inkluderende 25 % mva-sats i Stripe (txr_…), vises som mva på fakturaene. Tom = av. En sats som ikke er inkluderende 25 % brukes aldri.',
    pattern: /^(txr_[A-Za-z0-9]+)?$/,
    maxLength: 100,
    default: () => String(process.env.STRIPE_VAT_TAX_RATE_ID || '').trim(),
    public: false,
  },
};

const typeOf = (def) => def.type || 'number';

const REFRESH_MS = 60 * 1000;
let cache = new Map();
let loadedAt = 0;
let loading = null;

const defaultOf = (key) => DEFINITIONS[key].default();

/** Validates and normalises a value for `key`; returns { value } or { error }. */
function validateSetting(key, raw) {
  const def = DEFINITIONS[key];
  if (!def) return { error: 'Ukjent innstilling.' };
  if (typeOf(def) === 'boolean') {
    if (raw === true || raw === 'true') return { value: true };
    if (raw === false || raw === 'false') return { value: false };
    return { error: 'Må være på eller av.' };
  }
  if (typeOf(def) === 'text') {
    // Never an object from the client.
    if (typeof raw !== 'string') return { error: 'Må være tekst.' };
    const text = raw.trim();
    if (text.length > def.maxLength) return { error: `Maks ${def.maxLength} tegn.` };
    if (!def.pattern.test(text)) return { error: 'Ugyldig format.' };
    return { value: text };
  }
  const value = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  if (typeof value !== 'number' || !Number.isFinite(value)) return { error: 'Må være et tall.' };
  if (def.integer && !Number.isInteger(value)) return { error: 'Må være et heltall.' };
  if (!def.integer && Math.abs(Math.round(value * 100) - value * 100) > 1e-9) {
    return { error: 'Maks to desimaler.' };
  }
  if (value < def.min || value > def.max) {
    return { error: `Må være mellom ${def.min} og ${def.max} ${def.unit}.` };
  }
  return { value };
}

/** Re-reads every setting from the database into the cache. Never throws. */
async function refreshSettings() {
  if (loading) return loading;
  // No database (a unit test, startup): keep the defaults rather than queue a query.
  if (mongoose.connection.readyState !== 1) return undefined;
  loading = (async () => {
    try {
      const docs = await GlobalConfig.find({ key: { $in: Object.keys(DEFINITIONS) } }).lean();
      const next = new Map();
      for (const doc of docs) {
        const checked = validateSetting(doc.key, doc.value);
        if (!checked.error) next.set(doc.key, checked.value);
      }
      cache = next;
      loadedAt = Date.now();
    } catch (err) {
      // Keep serving the last known values (or the defaults): a slow Mongo must not change a fee.
      console.error('[settings] refresh failed:', err.message);
    } finally {
      loading = null;
    }
  })();
  return loading;
}

/** The current value, from the cache (defaults until the first load). Starts a refresh when stale. */
function getSettingSync(key) {
  if (!DEFINITIONS[key]) throw new Error(`Unknown setting ${key}`);
  if (Date.now() - loadedAt > REFRESH_MS) void refreshSettings();
  return cache.has(key) ? cache.get(key) : defaultOf(key);
}

/** The current value, re-reading the database first when the cache is stale. */
async function getSetting(key) {
  if (Date.now() - loadedAt > REFRESH_MS) await refreshSettings();
  return getSettingSync(key);
}

/** Every setting with its definition, for the admin page. */
async function listSettings() {
  await refreshSettings();
  const docs = await GlobalConfig.find({ key: { $in: Object.keys(DEFINITIONS) } })
    .select('key updatedAt')
    .lean();
  const updatedAt = new Map(docs.map((d) => [d.key, d.updatedAt]));
  return Object.entries(DEFINITIONS).map(([key, def]) => ({
    key,
    type: typeOf(def),
    label: def.label,
    description: def.description,
    unit: def.unit,
    integer: def.integer,
    min: def.min,
    max: def.max,
    default: def.default(),
    value: getSettingSync(key),
    isDefault: !cache.has(key),
    updatedAt: updatedAt.get(key) || null,
  }));
}

/**
 * Saves a setting and logs the change. Returns { from, to } or { error }.
 * @param {{ key: string, value: unknown, admin: { _id }, ip?: string, userAgent?: string }} input
 */
async function updateSetting({ key, value, admin, ip, userAgent }) {
  const checked = validateSetting(key, value);
  if (checked.error) return { error: checked.error };
  const before = await GlobalConfig.findOne({ key }).lean();
  const from = before ? before.value : null;
  const saved = await GlobalConfig.findOneAndUpdate(
    { key },
    { $set: { value: checked.value, description: DEFINITIONS[key].description } },
    { new: true, upsert: true }
  ).lean();
  await logConfigChange({
    key,
    from,
    to: checked.value,
    admin,
    ip,
    userAgent,
    configId: saved._id,
  });
  await refreshSettings();
  return { from, to: checked.value };
}

/** Audit entry for any GlobalConfig change (also used by the old /api/config/update). */
async function logConfigChange({ key, from, to, admin, ip, userAgent, configId }) {
  if (JSON.stringify(from) === JSON.stringify(to)) return;
  const { logActivity } = require('../admin/activityService');
  await logActivity({
    adminId: admin?._id,
    action: 'settings_updated',
    targetModel: 'GlobalConfig',
    targetId: configId || null,
    description: `Innstilling endret: ${key} (${JSON.stringify(from)} → ${JSON.stringify(to)})`,
    metadata: { key, from, to },
    ip,
    userAgent,
  });
}

/** The public settings (no login), for the web and the app. */
function publicSettings() {
  return Object.fromEntries(
    Object.entries(DEFINITIONS)
      .filter(([, def]) => def.public)
      .map(([key]) => [key, getSettingSync(key)])
  );
}

// Load the saved values as soon as the database is up, so the first fee is not a default.
mongoose.connection.on('connected', () => void refreshSettings());

/** Test helper: forget the cache. */
function resetSettingsCache() {
  cache = new Map();
  loadedAt = 0;
}

module.exports = {
  DEFINITIONS,
  validateSetting,
  refreshSettings,
  getSettingSync,
  getSetting,
  listSettings,
  updateSetting,
  logConfigChange,
  publicSettings,
  resetSettingsCache,
};
