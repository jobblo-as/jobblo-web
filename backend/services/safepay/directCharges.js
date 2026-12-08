/**
 * SafePay direct charges (point 2, docs/direct-charges-plan-2026-12-08.md).
 *
 * The customer is charged on the provider's own Stripe account and Jobblo takes only its fee
 * (`application_fee_amount`). The money waits in that account under a MANUAL payout schedule
 * until a release rule pays it out (releasePayoutToProvider). Stripe, not Jobblo, carries the
 * account's losses (`controller.losses.payments = 'stripe'`), so Jobblo is not the merchant.
 *
 * An order keeps the model it was checked out with (Order.chargeModel): flipping the admin
 * switch never moves money that is already held.
 */
const User = require('../../models/User');
const settings = require('../config/settings');
const { readinessFromAccount } = require('../stripeConnectReadiness');

/** Admin switch «SafePay direkte på utførerens Stripe-konto». */
const directChargesEnabled = () =>
  settings.getSettingSync('SAFEPAY_DIRECT_CHARGES_ENABLED') === true;

const directAccountField = (testMode) =>
  testMode ? 'stripeDirectAccountIdTest' : 'stripeDirectAccountId';

/**
 * The provider's new account. Express Dashboard (no self-service payouts), Stripe collects the
 * requirements and owns the losses, the platform pays Stripe's processing fees (so the provider
 * still receives the full agreed price, as today) and only the platform starts payouts.
 */
function directAccountParams(user, userId) {
  return {
    country: 'NO',
    email: user.email,
    controller: {
      stripe_dashboard: { type: 'express' },
      losses: { payments: 'stripe' },
      fees: { payer: 'application' },
      requirement_collection: 'stripe',
    },
    capabilities: {
      card_payments: { requested: true },
      transfers: { requested: true },
    },
    business_type: 'individual',
    settings: { payouts: { schedule: { interval: 'manual' } } },
    metadata: { jobbloUserId: String(userId), jobbloAccountKind: 'direct' },
  };
}

/**
 * Pure: may this account take a direct charge now? The payout gate's own formula, plus card
 * payments, and the schedule still manual: an account that pays itself out automatically would
 * hand the customer's money over before the job is approved.
 */
function directReadiness(account) {
  const base = readinessFromAccount(account);
  const manual = account?.settings?.payouts?.schedule?.interval === 'manual';
  const cards = account?.capabilities?.card_payments === 'active';
  const ready = base.ready && base.chargesEnabled && cards && manual;
  return {
    ...base,
    manualPayouts: manual,
    cardPaymentsEnabled: cards,
    ready,
    payoutOnboardingStatus:
      ready || base.payoutOnboardingStatus !== 'enabled'
        ? base.payoutOnboardingStatus
        : 'pending_verification',
  };
}

/**
 * The provider's direct account id when the switch is on and the account is ready, else null
 * (the order then uses the platform flow, as before). Never throws: a Stripe hiccup falls back
 * to the platform flow, which is the existing, safe one.
 */
async function directAccountFor(providerId, { stripe, testMode }) {
  if (!directChargesEnabled() || !providerId) return null;
  try {
    const field = directAccountField(testMode);
    const provider = await User.findById(providerId).select(field).lean();
    const accountId = provider?.[field];
    if (!accountId) return null;
    const account = await stripe.accounts.retrieve(accountId);
    if (account?.id !== accountId) return null;
    if (account.metadata?.jobbloUserId && account.metadata.jobbloUserId !== String(providerId)) {
      return null;
    }
    return directReadiness(account).ready ? accountId : null;
  } catch (error) {
    console.error('[safepay-direct] provider account check failed:', error?.code || error?.message);
    return null;
  }
}

/**
 * The SafePay limit (SAFEPAY_MAX_JOB_NOK) for hiring this provider at this price: it bounds what
 * Jobblo holds, so it does not apply when the job will be charged on the provider's own account.
 * Returns the limit error, or null.
 */
async function safePayLimitFor(providerId, price) {
  const overLimit = require('../../utils/safePayAmounts').safePayLimitError(price);
  if (!overLimit || !directChargesEnabled()) return overLimit;
  try {
    const { getStripeConfiguration, getStripeForMode } = require('../../config/stripe');
    const config = await getStripeConfiguration();
    const stripe = await getStripeForMode(config.testMode);
    return (await directAccountFor(providerId, { stripe, testMode: config.testMode }))
      ? null
      : overLimit;
  } catch {
    return overLimit;
  }
}

const isDirect = (order) => order?.chargeModel === 'direct' && Boolean(order.chargeAccountId);

/** Request options for a Stripe call on this order's charge: its account, or the platform's. */
const chargeOptions = (order) => (isDirect(order) ? { stripeAccount: order.chargeAccountId } : {});

/**
 * Trailing arguments for a Stripe retrieve/list on this order's charge: unchanged for a
 * platform order (so its calls stay exactly as before), plus the provider's account for a
 * direct one. `stripe.charges.retrieve(id, ...onAccountArgs(order, { expand: ['dispute'] }))`.
 */
const onAccountArgs = (order, params) =>
  isDirect(order) ? [params || {}, chargeOptions(order)] : params ? [params] : [];

/**
 * Does a Stripe event belong to where this order's money sits? A direct order's events come
 * from its provider's account; a platform order's from the platform (no `account`). A provider
 * can create sessions on their own account, so this is what stops one of those, carrying our
 * metadata, from marking an order paid.
 */
const eventMatchesOrder = (eventAccount, order) =>
  isDirect(order) ? eventAccount === order.chargeAccountId : !eventAccount;

module.exports = {
  directChargesEnabled,
  directAccountField,
  directAccountParams,
  directReadiness,
  directAccountFor,
  safePayLimitFor,
  isDirect,
  chargeOptions,
  onAccountArgs,
  eventMatchesOrder,
};
