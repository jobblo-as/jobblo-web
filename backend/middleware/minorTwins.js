const { toMinor } = require('../utils/minorUnits');

/**
 * Every API response carries each money amount in øre too (subscriptions spec section 9:
 * "amounts as integers in øre"): next to `agreedPrice: 500` it adds `agreedPriceMinor: 50000`.
 * The kroner fields stay, because app builds already in the App Store read them; the web and
 * new app builds read the øre twin (`nok()` helpers). An øre twin already in the payload (the
 * money records store their own) is kept as it is.
 *
 * ponytail: a key allowlist on the way out, not per-endpoint types. Ceiling: a money field
 * under a new name gets no twin until it is listed here; a field named like one that is not
 * kroner gets a wrong twin, which is why ambiguous names (`amount`) are left out. Upgrade path: per-endpoint
 * response schemas, then drop the kroner fields once old app builds are gone.
 */
const MONEY_KEYS = new Set([
  'price',
  'agreedPrice',
  'hourlyRate',
  // Not `amount`: the Stripe finance views send it already in øre, so a twin would be 100x;
  // Payment and Transaction store their own `amountMinor` (models, dualWriteMinor).
  'amountNok',
  'priceNok',
  'basePrice',
  'fee',
  'feeVat',
  'customerFee',
  'providerFee',
  'platformFee',
  'tax',
  'total',
  'totalCustomer',
  'netProvider',
  'providerNet',
  'grossAmount',
  'netAmount',
  'refundAmount',
  'refundedAmount',
  'payoutAmount',
  'perContactPrice',
  'totalPaidForExtraContacts',
  'extraRevenueThisMonthNok',
]);

// Bounds so a huge response is passed through untouched instead of slowing the API down.
const MAX_DEPTH = 12;
const MAX_NODES = 20000;

/**
 * A copy of `value` with øre twins added; never mutates the input (lean results can be
 * cached and reused). Mongoose documents and ObjectIds go through their own toJSON first,
 * exactly as JSON.stringify would. Returns `undefined` when the bounds are exceeded.
 */
function withMinorTwins(value) {
  let nodes = 0;
  const walk = (v, depth) => {
    if (v === null || typeof v !== 'object') return v;
    if (v instanceof Date || Buffer.isBuffer(v)) return v;
    if (++nodes > MAX_NODES || depth > MAX_DEPTH) throw walk.tooBig;
    if (typeof v.toJSON === 'function') {
      const json = v.toJSON();
      if (json === null || typeof json !== 'object') return json; // ObjectId -> string
      v = json;
    }
    if (Array.isArray(v)) return v.map((item) => walk(item, depth + 1));
    const out = {};
    for (const [key, item] of Object.entries(v)) out[key] = walk(item, depth + 1);
    for (const key of Object.keys(out)) {
      if (!MONEY_KEYS.has(key) || typeof out[key] !== 'number') continue;
      const twin = `${key}Minor`;
      if (out[twin] !== undefined) continue;
      const minor = toMinor(out[key]);
      if (minor !== null) out[twin] = minor;
    }
    return out;
  };
  walk.tooBig = new Error('too big');
  try {
    return walk(value, 0);
  } catch (error) {
    if (error === walk.tooBig) return undefined;
    throw error;
  }
}

/** Express middleware: wraps res.json so the body gets its øre twins. */
function minorTwins(_req, res, next) {
  const json = res.json.bind(res);
  res.json = (body) => {
    const twinned = withMinorTwins(body);
    return json(twinned === undefined ? body : twinned);
  };
  next();
}

module.exports = { minorTwins, withMinorTwins, MONEY_KEYS };
