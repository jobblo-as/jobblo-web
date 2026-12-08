/**
 * A monthly plan paid with Vipps (Recurring API v3), next to Stripe's (SubscriptionV2, untouched).
 * Behind SUBSCRIPTION_VIPPS_ENABLED=true plus the Vipps keys (services/promotion/vipps.js).
 *
 * Flow:
 *   1. start: an agreement at the plan's price, with the first month charged at once. The user
 *      approves it in Vipps and comes back to /membership?vipps=return.
 *   2. Nothing is granted until the server itself reads the agreement ACTIVE and its first charge
 *      CHARGED at Vipps (the return, the webhook and the scheduler only say what to read).
 *   3. Three days before a paid month ends the scheduler creates the next month's charge (due on
 *      the day the month ends, Vipps retries it for RETRY_DAYS). Once read CHARGED, the next month
 *      starts. A charge that finally fails ends the plan and stops the agreement.
 *   4. Stop (here, or by the user in the Vipps app): no more charges; the plan runs to the end of
 *      the month already paid. A stopped agreement cannot be started again (Vipps), so coming
 *      back is a new agreement. Plan changes are not offered for Vipps yet.
 *
 * Money: no refunds here and nothing is charged twice: every write to Vipps carries an
 * idempotency key, every state change here is a compare-and-swap on the record, and a month is
 * granted once per charge (usage periods are upserts keyed by user and start).
 */
const crypto = require('crypto');
const mongoose = require('mongoose');
const VippsSubscription = require('../../models/VippsSubscription');
const SubscriptionPlan = require('../../models/SubscriptionPlan');
const SubscriptionV2 = require('../../models/SubscriptionV2');
const SubscriptionBillingOperationV2 = require('../../models/SubscriptionBillingOperationV2');
const SubscriptionUsagePeriod = require('../../models/SubscriptionUsagePeriod');
const vipps = require('../promotion/vipps');
const { ensurePaidUsagePeriod } = require('./v2Entitlements');

const DAY = 24 * 60 * 60 * 1000;
// Vipps tries a failed monthly charge again for this many days.
const RETRY_DAYS = 3;
// The next month's charge is created this long before the paid month ends (Vipps needs it at
// least one day before it is due).
const CHARGE_AHEAD_MS = 3 * DAY;
// While a renewal is being charged the user keeps what is left of the last month; after this,
// without a paid charge, nothing.
const RENEWAL_GRACE_MS = (RETRY_DAYS + 2) * DAY;
// Vipps NOK limits for one charge: 1 kr to 20 000 kr.
const MAX_MINOR = 2_000_000;
const OPEN = ['pending', 'active', 'canceling'];

class VippsSubscriptionError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const fail = (status, code, message) => new VippsSubscriptionError(status, code, message);

const enabled = (env = process.env) =>
  env.SUBSCRIPTION_VIPPS_ENABLED === 'true' && vipps.hasCredentials(env);

const frontendUrl = (env = process.env) =>
  (env.FRONTEND_URL || 'http://localhost:5173').trim().replace(/\/+$/, '');

const accountPlanType = (user) =>
  user?.role === 'company' || user?.planType === 'business' ? 'business' : 'private';

/** One calendar month later, the day clamped to the month's last (31 Jan -> 28/29 Feb). */
function addMonth(date) {
  const d = new Date(date);
  const target = new Date(
    Date.UTC(
      d.getUTCFullYear(),
      d.getUTCMonth() + 1,
      1,
      d.getUTCHours(),
      d.getUTCMinutes(),
      d.getUTCSeconds(),
      d.getUTCMilliseconds()
    )
  );
  const lastDay = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)
  ).getUTCDate();
  target.setUTCDate(Math.min(d.getUTCDate(), lastDay));
  return target;
}

/** YYYY-MM-DD in Norway. */
const osloDate = (date) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Oslo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);

/** The day a charge for a month ending at `periodEnd` is due: that day, never before tomorrow. */
function dueDate(periodEnd, now) {
  const end = osloDate(periodEnd);
  const tomorrow = osloDate(new Date(now.getTime() + DAY));
  return end > tomorrow ? end : tomorrow;
}

/** What the client sees. */
const view = (r) =>
  r && {
    reference: r.reference,
    planId: String(r.planId),
    plan: r.planName,
    priceNok: r.priceMinor / 100,
    status: r.status,
    vippsMode: r.vippsMode,
    confirmationUrl: r.status === 'pending' ? r.confirmationUrl || null : null,
    currentPeriodStart: r.currentPeriodStart || null,
    currentPeriodEnd: r.currentPeriodEnd || null,
    // The next payment is taken on the day the paid month ends, while active.
    nextPaymentAt: r.status === 'active' ? r.currentPeriodEnd || null : null,
    cancelRequestedAt: r.cancelRequestedAt || null,
    endedAt: r.endedAt || null,
    endReason: r.endReason || null,
  };

/** The user's open record, else the last one (for "ended" messages). */
async function mine(userId) {
  if (!mongoose.Types.ObjectId.isValid(String(userId || ''))) return null;
  return (
    (await VippsSubscription.findOne({ userId, open: true }).lean()) ||
    VippsSubscription.findOne({ userId }).sort({ createdAt: -1 }).lean()
  );
}

/** A Stripe subscription that still bills, or a Stripe checkout in progress, blocks Vipps. */
async function assertNoStripeSubscription(userId, deps) {
  const { assertNoExistingSubscription, SubscriptionV2Error } = require('./v2Checkout');
  try {
    const pending = await assertNoExistingSubscription({ _id: userId }, null, {
      SubscriptionV2Model: deps.SubscriptionV2Model || SubscriptionV2,
      OperationModel: deps.OperationModel || SubscriptionBillingOperationV2,
      stripeForMode: deps.stripeForMode || require('../../config/stripe').getStripeForMode,
    });
    if (pending)
      throw fail(409, 'SUBSCRIPTION_CHECKOUT_IN_PROGRESS', 'En kortbetaling pågår allerede.');
  } catch (err) {
    if (err instanceof VippsSubscriptionError) throw err;
    if (err instanceof SubscriptionV2Error && err.code === 'active_subscription_exists')
      throw fail(409, 'active_subscription_exists', 'Du har allerede et aktivt abonnement.');
    if (err instanceof SubscriptionV2Error && err.status === 409)
      throw fail(409, 'SUBSCRIPTION_CHECKOUT_IN_PROGRESS', 'En kortbetaling pågår allerede.');
    throw fail(503, 'SUBSCRIPTION_STATUS_UNAVAILABLE', 'Kunne ikke sjekke abonnementet ditt.');
  }
}

/**
 * Starts an agreement. Returns { reference, redirectUrl } (the user approves in Vipps), or the
 * same pending one again.
 * ponytail: no route calls this since 2026-12-08 (client: subscriptions by card only); kept for
 * the tests that set up agreements made before. Delete it with the rest of this file once no
 * Vipps agreement is open (admin «Finans» shows them).
 */
async function startVippsSubscription({ user, planId }, { deps = {}, now = new Date() } = {}) {
  const env = deps.env || process.env;
  if (!enabled(env))
    throw fail(503, 'VIPPS_SUBSCRIPTION_UNAVAILABLE', 'Vipps er ikke tilgjengelig akkurat nå.');
  if (!user?._id) throw fail(401, 'AUTHENTICATION_REQUIRED', 'Logg inn først.');
  if (!mongoose.Types.ObjectId.isValid(String(planId || '')))
    throw fail(400, 'INVALID_PLAN_ID', 'Velg en gyldig plan.');
  const plan = await SubscriptionPlan.findById(planId).lean();
  if (!plan) throw fail(404, 'PLAN_NOT_FOUND', 'Planen finnes ikke.');
  if (plan.isActive === false) throw fail(409, 'plan_inactive', 'Planen er ikke tilgjengelig.');
  if (plan.type !== accountPlanType(user))
    throw fail(403, 'plan_type_not_allowed', 'Planen er ikke tilgjengelig for kontotypen din.');
  const priceMinor = Math.round(Number(plan.price) * 100);
  if (!Number.isSafeInteger(priceMinor) || priceMinor < 100 || priceMinor > MAX_MINOR)
    throw fail(400, 'PLAN_NOT_PAYABLE_WITH_VIPPS', 'Denne planen kan ikke betales med Vipps.');

  // Already one here: settle it first.
  const existing = await VippsSubscription.findOne({ userId: user._id, open: true }).lean();
  if (existing) {
    const fresh = await syncVippsSubscription(existing._id, { deps, now });
    if (fresh.open && fresh.status === 'pending') {
      if (String(fresh.planId) === String(plan._id) && fresh.confirmationUrl)
        return { reference: fresh.reference, redirectUrl: fresh.confirmationUrl };
      throw fail(
        409,
        'VIPPS_SUBSCRIPTION_PENDING',
        'Du har en Vipps-avtale som venter på godkjenning. Godkjenn eller avvis den i Vipps først.'
      );
    }
    if (fresh.open)
      throw fail(409, 'active_subscription_exists', 'Du har allerede et aktivt abonnement.');
  }
  await assertNoStripeSubscription(user._id, deps);

  const reference = `jbsub-${crypto.randomUUID().replace(/-/g, '')}`;
  let record;
  try {
    record = await VippsSubscription.create({
      userId: user._id,
      planId: plan._id,
      planType: plan.type,
      planName: plan.name,
      priceMinor,
      reference,
      vippsMode: vipps.modeOf(env),
      status: 'pending',
      open: true,
    });
  } catch (err) {
    if (err?.code === 11000)
      throw fail(409, 'VIPPS_SUBSCRIPTION_PENDING', 'En Vipps-avtale er allerede startet.');
    throw err;
  }

  let created;
  try {
    created = await vipps.createAgreement(
      {
        reference,
        amountMinor: priceMinor,
        productName: `Jobblo ${plan.name}`.slice(0, 45),
        productDescription: `Månedlig abonnement, ${plan.price} kr per måned`.slice(0, 100),
        redirectUrl: `${frontendUrl(env)}/membership?vipps=return`,
        agreementUrl: `${frontendUrl(env)}/membership`,
      },
      deps
    );
  } catch (err) {
    await VippsSubscription.updateOne(
      { _id: record._id, status: 'pending', agreementId: { $exists: false } },
      { $set: { status: 'failed', open: false, endedAt: now, endReason: 'agreement_refused' } }
    );
    console.error('[vipps-subscription] agreement not created:', err.message);
    throw fail(502, 'VIPPS_UNAVAILABLE', 'Kunne ikke starte Vipps. Prøv igjen.');
  }
  if (!created?.agreementId || !created?.vippsConfirmationUrl) {
    await VippsSubscription.updateOne(
      { _id: record._id, status: 'pending' },
      { $set: { status: 'failed', open: false, endedAt: now, endReason: 'agreement_incomplete' } }
    );
    throw fail(502, 'VIPPS_UNAVAILABLE', 'Kunne ikke starte Vipps. Prøv igjen.');
  }
  await VippsSubscription.updateOne(
    { _id: record._id },
    {
      $set: {
        agreementId: created.agreementId,
        initialChargeId: created.chargeId || undefined,
        confirmationUrl: created.vippsConfirmationUrl,
      },
    }
  );
  return { reference, redirectUrl: created.vippsConfirmationUrl };
}

/** Grants a paid month once (upsert keyed by user and start). */
async function grantMonth(record, start, end) {
  const plan = await SubscriptionPlan.findById(record.planId).lean();
  if (!plan) throw new Error('vipps_subscription_plan_missing');
  await ensurePaidUsagePeriod(
    { userId: record.userId, subscriptionId: record._id, plan, start, end },
    SubscriptionUsagePeriod
  );
}

/** The first charge of an agreement read ACTIVE. Its id from the create answer, else the list. */
async function initialCharge(record, deps) {
  if (record.initialChargeId)
    return vipps.getCharge(record.agreementId, record.initialChargeId, deps);
  const list = await vipps.listCharges(record.agreementId, deps);
  const charges = Array.isArray(list) ? list : list?.charges || [];
  return charges.find((c) => c.type === 'INITIAL') || null;
}

async function end(record, status, reason, now) {
  await VippsSubscription.updateOne(
    { _id: record._id, open: true },
    { $set: { status, open: false, endedAt: now, endReason: reason }, $unset: { nextCharge: 1 } }
  );
}

/** pending: read the agreement; activate once its first charge is taken. */
async function syncPending(record, { deps, now }) {
  if (!record.agreementId) {
    // The create call never answered: nothing at Vipps to wait for after a while.
    if (now - record.createdAt > 30 * 60 * 1000)
      await end(record, 'failed', 'agreement_unknown', now);
    return;
  }
  const agreement = await vipps.getAgreement(record.agreementId, deps);
  if (['STOPPED', 'EXPIRED'].includes(agreement?.status)) {
    await end(record, 'expired', 'not_approved', now);
    return;
  }
  if (agreement?.status !== 'ACTIVE') return;
  if (agreement.pricing?.amount !== record.priceMinor || agreement.pricing?.currency !== 'NOK') {
    console.error('[vipps-subscription] agreement price differs; not granting', record.reference);
    return;
  }
  const charge = await initialCharge(record, deps);
  if (charge?.status !== 'CHARGED' || charge.amount !== record.priceMinor) return;
  const start = now;
  const periodEnd = addMonth(start);
  const claimed = await VippsSubscription.updateOne(
    { _id: record._id, status: 'pending', open: true },
    {
      $set: {
        status: 'active',
        activatedAt: now,
        currentPeriodStart: start,
        currentPeriodEnd: periodEnd,
      },
      $push: {
        periods: {
          start,
          end: periodEnd,
          chargeId: charge.id || record.initialChargeId,
          amountMinor: charge.amount,
          paidAt: now,
        },
      },
    }
  );
  if (claimed.modifiedCount === 1) await grantMonth(record, start, periodEnd);
}

/** The next month's charge: read it, or create it when the month is about to end. */
async function syncRenewal(record, { deps, now }) {
  const next = record.nextCharge;
  if (next?.chargeId) {
    const charge = await vipps.getCharge(record.agreementId, next.chargeId, deps);
    if (charge?.status === 'CHARGED' && charge.amount === record.priceMinor) {
      const moved = await VippsSubscription.updateOne(
        { _id: record._id, 'nextCharge.chargeId': next.chargeId },
        {
          $set: { currentPeriodStart: next.periodStart, currentPeriodEnd: next.periodEnd },
          $unset: { nextCharge: 1 },
          $push: {
            periods: {
              start: next.periodStart,
              end: next.periodEnd,
              chargeId: next.chargeId,
              amountMinor: charge.amount,
              paidAt: now,
            },
          },
        }
      );
      if (moved.modifiedCount === 1) await grantMonth(record, next.periodStart, next.periodEnd);
      return;
    }
    if (['FAILED', 'CANCELLED'].includes(charge?.status)) {
      if (record.status === 'canceling') {
        await VippsSubscription.updateOne(
          { _id: record._id, 'nextCharge.chargeId': next.chargeId },
          { $unset: { nextCharge: 1 } }
        );
        return;
      }
      await stopQuietly(record, deps);
      await end(record, 'expired', 'payment_failed', now);
      return;
    }
    await VippsSubscription.updateOne(
      { _id: record._id, 'nextCharge.chargeId': next.chargeId },
      {
        $set: {
          'nextCharge.status': charge?.status || null,
          'nextCharge.failureReason': charge?.failureReason || null,
        },
      }
    );
    // Still not taken long after the month ended: give up (cancel it, stop the agreement).
    if (now - record.currentPeriodEnd >= RENEWAL_GRACE_MS) {
      try {
        await vipps.cancelCharge(record.agreementId, next.chargeId, `${record.reference}-x`, deps);
      } catch (err) {
        console.error('[vipps-subscription] late charge not cancelled:', err.message);
        return; // read again next time; never end while the charge may still be taken
      }
      await stopQuietly(record, deps);
      await end(record, 'expired', 'payment_failed', now);
    }
    return;
  }

  if (record.status !== 'active') return;
  if (record.currentPeriodEnd - now > CHARGE_AHEAD_MS) return;
  // Stopped in the Vipps app? Then no charge, and the plan runs out.
  const agreement = await vipps.getAgreement(record.agreementId, deps);
  if (agreement?.status !== 'ACTIVE') {
    await VippsSubscription.updateOne(
      { _id: record._id, status: 'active' },
      { $set: { status: 'canceling', stoppedBy: 'vipps', cancelRequestedAt: now } }
    );
    return;
  }
  const periodStart = record.currentPeriodEnd;
  const periodEnd = addMonth(periodStart);
  const due = dueDate(periodStart, now);
  // One key per month: a retry returns the same charge.
  const month = record.periods?.length || 1;
  const created = await vipps.createCharge(
    record.agreementId,
    {
      amountMinor: record.priceMinor,
      description: `Jobblo ${record.planName}`.slice(0, 100),
      due,
      retryDays: RETRY_DAYS,
      idempotencyKey: `${record.reference}-m${month}`,
    },
    deps
  );
  if (!created?.chargeId) throw new Error('vipps_charge_without_id');
  await VippsSubscription.updateOne(
    { _id: record._id, status: 'active', nextCharge: null, currentPeriodEnd: periodStart },
    { $set: { nextCharge: { chargeId: created.chargeId, periodStart, periodEnd, due } } }
  );
}

async function stopQuietly(record, deps) {
  try {
    await vipps.stopAgreement(record.agreementId, `${record.reference}-stop`, deps);
  } catch (err) {
    console.error('[vipps-subscription] stop failed (read again later):', err.message);
  }
}

/**
 * Reads the record's agreement and charges at Vipps and moves it on. Safe to run any number
 * of times, from anywhere. Returns the record as it is now.
 */
async function syncVippsSubscription(id, { deps = {}, now = new Date() } = {}) {
  let record = await VippsSubscription.findById(id).lean();
  if (!record) throw fail(404, 'NOT_FOUND', 'Fant ikke abonnementet.');
  if (!record.open) return record;
  if (record.status === 'pending') await syncPending(record, { deps, now });
  else await syncRenewal(record, { deps, now });
  record = await VippsSubscription.findById(id).lean();
  // A stopped plan runs out at the end of the paid month (no charge left to read).
  if (
    record.open &&
    record.status === 'canceling' &&
    !record.nextCharge?.chargeId &&
    record.currentPeriodEnd <= now
  ) {
    await end(record, 'canceled', record.stoppedBy || 'stopped', now);
    record = await VippsSubscription.findById(id).lean();
  }
  return record;
}

/** POST /api/subscriptions/vipps/refresh: back from Vipps, or "check again". */
async function refreshMine(userId, opts = {}) {
  const record = await mine(userId);
  if (!record) return null;
  return view(record.open ? await syncVippsSubscription(record._id, opts) : record);
}

/**
 * POST /api/subscriptions/vipps/cancel: stops the agreement at Vipps; the plan runs to the end of
 * the month already paid. A pending one is simply ended.
 */
async function cancelMine(userId, { deps = {}, now = new Date() } = {}) {
  const found = await VippsSubscription.findOne({ userId, open: true }).lean();
  if (!found) throw fail(404, 'NOT_FOUND', 'Du har ikke et Vipps-abonnement.');
  // Read first: a charge taken just now moves the month on before stopping.
  const record = await syncVippsSubscription(found._id, { deps, now });
  if (!record.open) return view(record);
  if (record.status === 'canceling') return view(record);
  if (record.agreementId) {
    try {
      await vipps.stopAgreement(record.agreementId, `${record.reference}-stop`, deps);
    } catch (err) {
      console.error('[vipps-subscription] stop failed:', err.message);
      throw fail(502, 'VIPPS_UNAVAILABLE', 'Kunne ikke si opp hos Vipps. Prøv igjen.');
    }
  }
  if (record.status === 'pending') {
    await end(record, 'expired', 'stopped_before_approval', now);
    return view(await VippsSubscription.findById(record._id).lean());
  }
  if (record.nextCharge?.chargeId) {
    try {
      await vipps.cancelCharge(
        record.agreementId,
        record.nextCharge.chargeId,
        `${record.reference}-x`,
        deps
      );
    } catch (err) {
      // Stopping the agreement cancels its open charges at Vipps too; the sync reads the outcome.
      console.error('[vipps-subscription] charge cancel after stop:', err.message);
    }
  }
  await VippsSubscription.updateOne(
    { _id: record._id, status: 'active', open: true },
    { $set: { status: 'canceling', stoppedBy: 'user_here', cancelRequestedAt: now } }
  );
  return view(await syncVippsSubscription(record._id, { deps, now }));
}

/** Vipps webhook (recurring.*): names an agreement; read it. */
async function handleWebhook({ rawBody, headers = {}, host, pathAndQuery }, deps = {}) {
  const env = deps.env || process.env;
  const secret = env.VIPPS_RECURRING_WEBHOOK_SECRET;
  if (
    secret &&
    !vipps.webhookValid(
      { rawBody, headers, host: env.VIPPS_WEBHOOK_HOST || host, pathAndQuery },
      secret
    )
  )
    return 401;
  let body;
  try {
    body = JSON.parse(Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody));
  } catch {
    return 400;
  }
  const agreementId = body?.agreementId;
  if (typeof agreementId !== 'string' || !/^[\w-]{1,100}$/.test(agreementId)) return 200;
  const record = await VippsSubscription.findOne({ agreementId }).select('_id').lean();
  if (!record) return 200; // not ours
  try {
    await syncVippsSubscription(record._id, { deps });
  } catch (err) {
    console.error('[vipps-subscription] webhook sync failed:', err.message);
    return 500; // Vipps retries
  }
  return 200;
}

/** Scheduler: every open record that has something to read or do. */
async function sweepVippsSubscriptions({ now = new Date(), deps = {}, limit = 100 } = {}) {
  const due = await VippsSubscription.find({
    open: true,
    $or: [
      { status: 'pending', createdAt: { $lte: new Date(now - 60 * 1000) } },
      { 'nextCharge.chargeId': { $type: 'string' } },
      { status: 'active', currentPeriodEnd: { $lte: new Date(now.getTime() + CHARGE_AHEAD_MS) } },
      { status: 'canceling', currentPeriodEnd: { $lte: now } },
    ],
  })
    .sort({ updatedAt: 1 })
    .limit(limit)
    .select('_id')
    .lean();
  let failed = 0;
  for (const { _id } of due) {
    try {
      await syncVippsSubscription(_id, { deps, now });
    } catch (err) {
      failed += 1;
      console.error('[vipps-subscription] sweep failed for one record:', err.message);
    }
  }
  return { checked: due.length, failed };
}

module.exports = {
  VippsSubscriptionError,
  enabled,
  view,
  mine,
  startVippsSubscription,
  syncVippsSubscription,
  refreshMine,
  cancelMine,
  handleWebhook,
  sweepVippsSubscriptions,
  addMonth,
  dueDate,
  OPEN,
  RETRY_DAYS,
  RENEWAL_GRACE_MS,
};
