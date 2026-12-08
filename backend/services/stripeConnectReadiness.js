const User = require('../models/User');
const { getStripeConfiguration, getStripeForMode } = require('../config/stripe');

const REQUIRED_MESSAGE =
  'Du må fullføre og verifisere Stripe Connect-kontoen din før du kan sende forespørsler eller starte oppdrag.';

class StripeConnectUnavailableError extends Error {
  constructor(cause) {
    super('Kunne ikke bekrefte Stripe Connect-status.');
    this.name = 'StripeConnectUnavailableError';
    this.code = 'STRIPE_CONNECT_STATUS_UNAVAILABLE';
    this.cause = cause;
  }
}

/**
 * Pure: is this Stripe account allowed to receive SafePay payouts? The one definition used by
 * the payout gate (getConnectReadiness) and the developer Connect Health Center.
 */
function readinessFromAccount(account) {
  const requirements = account.requirements || {};
  const currentlyDue = requirements.currently_due || [];
  const pastDue = requirements.past_due || [];
  const pendingVerification = requirements.pending_verification || [];
  const transfersEnabled = account.capabilities?.transfers === 'active';
  const ready =
    !account.deleted &&
    account.payouts_enabled === true &&
    transfersEnabled &&
    account.details_submitted === true &&
    !requirements.disabled_reason &&
    currentlyDue.length === 0 &&
    pastDue.length === 0 &&
    pendingVerification.length === 0;
  return {
    ready,
    payoutEnabled: account.payouts_enabled === true,
    transfersEnabled,
    detailsSubmitted: account.details_submitted === true,
    chargesEnabled: account.charges_enabled === true,
    disabledReason: requirements.disabled_reason || null,
    currentlyDue,
    pastDue,
    pendingVerification,
    eventuallyDue: requirements.eventually_due || [],
    currentDeadline: requirements.current_deadline
      ? new Date(requirements.current_deadline * 1000)
      : null,
    errors: (requirements.errors || []).map((e) => ({
      requirement: e.requirement,
      code: e.code,
      reason: e.reason,
    })),
    payoutOnboardingStatus: ready
      ? 'enabled'
      : requirements.disabled_reason
        ? 'restricted'
        : pendingVerification.length > 0
          ? 'pending_verification'
          : 'started',
  };
}

/**
 * The cached Connect fields on User, from the one formula above. The cache used to be written
 * by a second, shorter formula (stripeConnectController: details_submitted + payouts_enabled),
 * so a restricted account could read 'enabled' in admin and monitoring while the payout gate
 * refused it.
 */
function connectCacheFields(account) {
  const r = readinessFromAccount(account);
  return {
    payoutOnboardingStatus: r.payoutOnboardingStatus,
    payoutEnabled: r.payoutEnabled,
    chargesEnabled: r.chargesEnabled,
    detailsSubmitted: r.detailsSubmitted,
    payoutOnboardingLastRefreshedAt: new Date(),
  };
}

/**
 * `account.updated` (a Connect webhook): re-read the account from Stripe and refresh the cache
 * of the user who owns it. Nothing listened before, so the cache changed only when the user
 * opened their payout settings. Returns whether a user was updated.
 */
async function syncConnectAccountFromStripe(accountId, livemode, deps = {}) {
  if (typeof accountId !== 'string' || !accountId) return false;
  const stripe = deps.stripe || (await getStripeForMode(livemode === false));
  const account = await stripe.accounts.retrieve(accountId);
  if (!account || account.id !== accountId) return false;
  const field = livemode === false ? 'stripeConnectAccountIdTest' : 'stripeConnectAccountId';
  const directField = livemode === false ? 'stripeDirectAccountIdTest' : 'stripeDirectAccountId';
  const filter = { $or: [{ [field]: accountId }, { [directField]: accountId }] };
  // Never cross owners: the account names its Jobblo user when we created it.
  if (account.metadata?.jobbloUserId) filter._id = account.metadata.jobbloUserId;
  const result = await User.updateOne(filter, { $set: connectCacheFields(account) });
  return result.matchedCount > 0;
}

/**
 * Is the provider ready for SafePay work? With direct charges switched on (point 2), the new
 * direct account is the one that counts and the one the payout settings set up; a provider who
 * only has the older account stays ready (their orders use the platform flow, as before) and
 * is told to set up the new one (`needsDirectAccount`).
 */
async function getConnectReadiness(userId, selectedConfig) {
  let config = selectedConfig;
  try {
    config ||= await getStripeConfiguration();
  } catch (error) {
    throw new StripeConnectUnavailableError(error);
  }
  // Lazy: directCharges requires this module.
  const { directChargesEnabled } = require('./safepay/directCharges');
  if (!directChargesEnabled()) return readinessOf(userId, config, 'platform');
  const direct = await readinessOf(userId, config, 'direct');
  if (direct.ready) return { ...direct, needsDirectAccount: false };
  const legacy = await readinessOf(userId, config, 'platform');
  return legacy.ready
    ? { ...legacy, needsDirectAccount: true }
    : { ...direct, needsDirectAccount: true };
}

async function readinessOf(userId, config, kind) {
  try {
    const { directAccountField, directReadiness } = require('./safepay/directCharges');
    const accountField =
      kind === 'direct'
        ? directAccountField(config.testMode)
        : config.testMode
          ? 'stripeConnectAccountIdTest'
          : 'stripeConnectAccountId';
    const user = await User.findById(userId).select(
      `${accountField} payoutOnboardingStatus payoutEnabled chargesEnabled detailsSubmitted connectAccountCreatedAt payoutOnboardingLastRefreshedAt`
    );
    if (!user) {
      const error = new Error('Bruker ikke funnet');
      error.code = 'USER_NOT_FOUND';
      throw error;
    }

    const accountId = user[accountField];
    const base = {
      mode: config.mode,
      accountKind: kind,
      hasAccount: Boolean(accountId),
      accountId: accountId || null,
      payoutEnabled: false,
      transfersEnabled: false,
      chargesEnabled: false,
      detailsSubmitted: false,
      payoutOnboardingStatus: accountId ? 'started' : 'none',
      connectedAt: user.connectAccountCreatedAt || null,
      lastRefreshed: user.payoutOnboardingLastRefreshedAt || null,
    };
    if (!accountId) return { ...base, ready: false, reason: 'no_account' };

    const stripe = await getStripeForMode(config.testMode);
    const account = await stripe.accounts.retrieve(accountId);
    if (
      account.id !== accountId ||
      (account.metadata?.jobbloUserId && account.metadata.jobbloUserId !== String(userId))
    ) {
      const error = new Error('Connected account does not match the stored Jobblo provider.');
      error.code = 'STRIPE_CONNECT_ACCOUNT_MODE_MISMATCH';
      throw error;
    }
    const r = kind === 'direct' ? directReadiness(account) : readinessFromAccount(account);
    return {
      ...base,
      ready: r.ready,
      reason: r.ready ? null : 'onboarding_incomplete',
      payoutEnabled: r.payoutEnabled,
      transfersEnabled: r.transfersEnabled,
      detailsSubmitted: r.detailsSubmitted,
      chargesEnabled: r.chargesEnabled,
      payoutOnboardingStatus: r.payoutOnboardingStatus,
    };
  } catch (error) {
    if (
      error.type === 'StripeInvalidRequestError' &&
      (error.code === 'resource_missing' || error.statusCode === 404)
    ) {
      const missing = new Error(
        'Stored Stripe Connect account was not found in the selected mode.'
      );
      missing.code = 'STRIPE_CONNECT_ACCOUNT_NOT_FOUND';
      missing.cause = error;
      throw missing;
    }
    if (error.type === 'StripeInvalidRequestError' && error.code === 'account_invalid') {
      const mismatch = new Error('Stored Stripe Connect account does not match the selected mode.');
      mismatch.code = 'STRIPE_CONNECT_ACCOUNT_MODE_MISMATCH';
      mismatch.cause = error;
      throw mismatch;
    }
    if (['USER_NOT_FOUND', 'STRIPE_CONNECT_ACCOUNT_MODE_MISMATCH'].includes(error.code)) {
      throw error;
    }
    if (error.code === 'STRIPE_CONNECT_ACCOUNT_NOT_FOUND') throw error;
    throw new StripeConnectUnavailableError(error);
  }
}

function sendConnectReadinessFailure(res, errorOrReadiness) {
  if (errorOrReadiness?.code === 'STRIPE_CONNECT_STATUS_UNAVAILABLE') {
    return res.status(503).json({
      error: 'Stripe Connect-status er midlertidig utilgjengelig. Prøv igjen senere.',
      code: 'STRIPE_CONNECT_STATUS_UNAVAILABLE',
    });
  }
  return res.status(403).json({
    error: REQUIRED_MESSAGE,
    code: 'STRIPE_CONNECT_REQUIRED',
  });
}

module.exports = {
  getConnectReadiness,
  readinessFromAccount,
  connectCacheFields,
  syncConnectAccountFromStripe,
  sendConnectReadinessFailure,
  StripeConnectUnavailableError,
  REQUIRED_MESSAGE,
};
