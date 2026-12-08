/**
 * Admin price change for a paid plan (subscriptions spec, section 8 Membership: prices).
 *
 * A plan's price lives in two places that must agree: `plan.price` (kroner) and its Stripe
 * Price (stripePriceId / stripePriceIdTest). Checkout, activation and plan management all
 * verify a subscription's Stripe Price against the plan's CURRENT one. So:
 *
 *   1. Refused while the plan has a live subscriber (pending, active, past_due, canceling) or a
 *      live checkout in progress: their activation, renewal check and upgrade/cancel would no
 *      longer match. ponytail: no grandfathering. Ceiling: a price can only change before the
 *      plan has live customers. Upgrade path: keep a list of accepted older Price ids per plan
 *      and let the verifiers accept them.
 *   2. For every Stripe mode the plan is linked in, a new monthly NOK Price is created first
 *      (same lookup_key / idempotency scheme as scripts/configure-plan-prices.js, so a retry
 *      re-uses it). If any mode fails, nothing is saved.
 *   3. Then the plan is updated with a compare-and-set on the old price, and the change logged.
 *   4. The old Stripe Prices are archived (best effort; a subscription on one keeps billing).
 */
const mongoose = require('mongoose');
const SubscriptionPlan = require('../../models/SubscriptionPlan');
const SubscriptionV2 = require('../../models/SubscriptionV2');
const SubscriptionBillingOperationV2 = require('../../models/SubscriptionBillingOperationV2');
const { getStripeForMode } = require('../../config/stripe');

const BLOCKING_STATUSES = ['pending', 'active', 'past_due', 'canceling'];
const MIN_PRICE = 1;
const MAX_PRICE = 100000;

const MODES = [
  {
    mode: 'test',
    testMode: true,
    priceField: 'stripePriceIdTest',
    productField: 'stripeProductIdTest',
  },
  { mode: 'live', testMode: false, priceField: 'stripePriceId', productField: 'stripeProductId' },
];

const idOf = (v) => (typeof v === 'string' ? v : v?.id);

class PlanPriceError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    Object.assign(this, extra);
  }
}

/** Live subscribers and live checkouts that would break if the price changed. */
async function blockers(planId, deps) {
  const [subscribers, checkouts] = await Promise.all([
    deps.SubscriptionModel.countDocuments({
      planId,
      stripeMode: 'live',
      status: { $in: BLOCKING_STATUSES },
    }),
    deps.OperationModel.countDocuments({
      targetPlanId: planId,
      stripeMode: 'live',
      operationType: 'checkout',
      status: 'pending',
    }),
  ]);
  return { subscribers, checkouts };
}

/** The new Price in one Stripe mode (found by lookup_key, else created). */
async function priceForMode(stripe, plan, cfg, amountMinor) {
  const lookupKey = `jobblo_plan_${plan._id}_${amountMinor}`;
  const existing = (await stripe.prices.list({ lookup_keys: [lookupKey], limit: 1 })).data[0];
  // Back to an earlier amount: its Price was archived when the price moved on; use it again.
  if (existing)
    return existing.active ? existing : stripe.prices.update(existing.id, { active: true });
  let productId = plan[cfg.productField];
  if (!productId) {
    const current = await stripe.prices.retrieve(plan[cfg.priceField]);
    productId = idOf(current.product);
  }
  return stripe.prices.create(
    {
      product: productId,
      currency: 'nok',
      unit_amount: amountMinor,
      recurring: { interval: 'month', interval_count: 1 },
      lookup_key: lookupKey,
      metadata: { planId: String(plan._id) },
    },
    { idempotencyKey: `jobblo-plan-price:${plan._id}:${amountMinor}:${cfg.mode}` }
  );
}

/**
 * @param {{ planId: string, price: unknown, admin: { _id }, ip?: string, userAgent?: string }} input
 * @returns {Promise<{ from: number, to: number, modes: string[] }>}
 */
async function changePlanPrice({ planId, price, admin, ip, userAgent }, overrides = {}) {
  const deps = {
    PlanModel: SubscriptionPlan,
    SubscriptionModel: SubscriptionV2,
    OperationModel: SubscriptionBillingOperationV2,
    getStripeForMode,
    logActivity: require('../admin/activityService').logActivity,
    ...overrides,
  };

  if (!mongoose.Types.ObjectId.isValid(String(planId || ''))) {
    throw new PlanPriceError(400, 'PLAN_ID_INVALID', 'Ugyldig pakke.');
  }
  const to = typeof price === 'string' && price.trim() !== '' ? Number(price) : price;
  if (!Number.isInteger(to) || to < MIN_PRICE || to > MAX_PRICE) {
    throw new PlanPriceError(
      400,
      'PLAN_PRICE_INVALID',
      `Prisen må være et heltall mellom ${MIN_PRICE} og ${MAX_PRICE} kr.`
    );
  }
  const plan = await deps.PlanModel.findById(planId).lean();
  if (!plan) throw new PlanPriceError(404, 'PLAN_NOT_FOUND', 'Pakken finnes ikke.');
  if (!(plan.price > 0)) {
    throw new PlanPriceError(400, 'PLAN_FREE', 'Gratispakken kan ikke få pris her.');
  }
  if (plan.price === to)
    throw new PlanPriceError(400, 'PLAN_PRICE_UNCHANGED', 'Prisen er den samme.');

  const blocked = await blockers(plan._id, deps);
  if (blocked.subscribers || blocked.checkouts) {
    throw new PlanPriceError(
      409,
      'PLAN_HAS_SUBSCRIBERS',
      `Prisen kan ikke endres mens pakken har ${blocked.subscribers} aktive abonnenter og ${blocked.checkouts} betalinger som pågår.`,
      blocked
    );
  }

  // 1. New Stripe Prices first, for every mode the plan is linked in. Any failure: save nothing.
  const amountMinor = to * 100;
  const updates = { price: to };
  const oldPrices = [];
  const modes = [];
  for (const cfg of MODES) {
    if (!plan[cfg.priceField]) continue; // not linked in this mode: configure-plan-prices links it later
    let stripe;
    let created;
    try {
      stripe = await deps.getStripeForMode(cfg.testMode);
      created = await priceForMode(stripe, plan, cfg, amountMinor);
    } catch (error) {
      console.error(`[plans] price change: Stripe ${cfg.mode} failed:`, error.message);
      throw new PlanPriceError(
        503,
        'STRIPE_UNAVAILABLE',
        `Kunne ikke opprette ny pris i Stripe (${cfg.mode}). Ingenting er endret.`
      );
    }
    if (
      created.unit_amount !== amountMinor ||
      String(created.currency).toLowerCase() !== 'nok' ||
      created.recurring?.interval !== 'month' ||
      created.recurring?.interval_count !== 1
    ) {
      throw new PlanPriceError(
        409,
        'STRIPE_PRICE_MISMATCH',
        `Stripe-prisen (${cfg.mode}) stemmer ikke. Ingenting er endret.`
      );
    }
    updates[cfg.priceField] = created.id;
    updates[cfg.productField] = idOf(created.product);
    oldPrices.push({ stripe, oldId: plan[cfg.priceField], newId: created.id });
    modes.push(cfg.mode);
  }

  // 2. The plan, only if nobody changed it meanwhile.
  const saved = await deps.PlanModel.updateOne(
    { _id: plan._id, price: plan.price },
    { $set: updates }
  );
  if (!saved.modifiedCount) {
    throw new PlanPriceError(
      409,
      'PLAN_CHANGED',
      'Pakken ble endret samtidig. Last siden på nytt.'
    );
  }

  await deps.logActivity({
    adminId: admin?._id,
    action: 'settings_updated',
    targetModel: 'SubscriptionPlan',
    targetId: plan._id,
    description: `Pris endret: ${plan.name} (${plan.type}) ${plan.price} → ${to} kr`,
    metadata: { changes: { price: { from: plan.price, to } }, modes },
    ip,
    userAgent,
  });

  // 3. Old Prices can no longer start a subscription. A subscription on one keeps billing.
  for (const { stripe, oldId, newId } of oldPrices) {
    if (oldId === newId) continue;
    await stripe.prices.update(oldId, { active: false }).catch((error) => {
      console.error('[plans] archiving the old Stripe price failed:', error.message);
    });
  }

  return { from: plan.price, to, modes };
}

module.exports = { changePlanPrice, PlanPriceError, BLOCKING_STATUSES };
