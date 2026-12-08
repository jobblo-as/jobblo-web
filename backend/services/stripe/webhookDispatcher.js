const Stripe = require('stripe');
const { getStripeConfigurationForMode, getStripeForMode } = require('../../config/stripe');
const { recordVerifiedDelivery, recordDeliveryProblem } = require('./webhookReadiness');
const { claimEvent, markProcessed, releaseClaim } = require('./eventLedger');
const { logApplicationError } = require('../../utils/errorLogger');
const {
  recordStripePaymentLifecycle,
  recordRejectedSafePayPayment,
} = require('./paymentLifecycle');

/**
 * The single verified ingress for Stripe events.
 *
 * There is one endpoint, not one per purchase type: a second endpoint would mean a
 * second raw-body mount, a second signing secret, a second dashboard registration
 * and a second thing to forget. This dispatches on the session's mode and on the
 * metadata we set ourselves when creating the session — never on anything the
 * client supplied.
 *
 * Mounted in app.js with express.raw BEFORE express.json(), because signature
 * verification needs the untouched body, and before the rate limiter, because
 * throttling Stripe's retry storm loses captured payments.
 */

const ORDER_EVENT_TYPES = new Set([
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed',
  'checkout.session.expired',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'invoice.paid',
  'invoice.payment_failed',
  'invoice.payment_action_required',
  'subscription_schedule.created',
  'subscription_schedule.updated',
  'subscription_schedule.canceled',
  'subscription_schedule.released',
  'subscription_schedule.aborted',
  'transfer.created',
  'transfer.updated',
  'transfer.reversed',
  'charge.dispute.created',
  'charge.dispute.updated',
  'charge.dispute.closed',
  'charge.dispute.funds_withdrawn',
  'charge.dispute.funds_reinstated',
  'charge.refunded',
  'charge.refund.updated',
  'refund.created',
  'refund.updated',
  'refund.failed',
  'payout.created',
  'payout.updated',
  'payout.paid',
  'payout.failed',
  'payout.canceled',
  // Connect: a provider's payout account changed (needs "events on connected accounts").
  'account.updated',
]);

const PERMANENT_SAFEPAY_REJECTION_REASONS = new Set([
  'missing_order_metadata',
  'order_not_found',
  'session_customer_mismatch',
  'session_details_mismatch',
  'session_mode_missing',
  'stripe_mode_mismatch',
  'amount_mismatch',
  'currency_mismatch',
  'customer_mismatch',
  'checkout_attempt_mismatch',
  'checkout_session_mismatch',
  'payment_intent_mismatch',
  'charge_missing',
  'charge_mismatch',
  'duplicate_successful_payment',
  'order_state_conflict',
  'charge_account_mismatch',
]);

function isLegacySubscriptionSession(session) {
  return session?.mode === 'subscription' || session?.metadata?.type === 'subscription';
}

/** Paid extra contact (services/subscriptions/v2ExtraContacts.js). */
function isExtraContactSession(session) {
  return session?.metadata?.type === 'extra_contact';
}

/** A promotion («Sponset») paid with Stripe (services/promotion/promotion.js). */
function isPromotionSession(session) {
  return session?.metadata?.type === 'promotion';
}

/** "Hast" bought for a job (services/urgentPurchase.js). */
function isUrgentSession(session) {
  return session?.metadata?.type === 'urgent';
}

function isV2SubscriptionEvent(event) {
  const object = event?.data?.object;
  if (event?.type === 'subscription_schedule.created') return true;
  if (event?.type?.startsWith('checkout.session.')) {
    return object?.mode === 'subscription' && object?.metadata?.subscriptionV2 === 'true';
  }
  if (event?.type?.startsWith('customer.subscription.')) {
    return object?.metadata?.subscriptionV2 === 'true';
  }
  if (event?.type?.startsWith('subscription_schedule.')) {
    return object?.metadata?.subscriptionV2 === 'true';
  }
  if (
    event?.type === 'invoice.paid' ||
    event?.type === 'invoice.payment_failed' ||
    event?.type === 'invoice.payment_action_required'
  ) {
    return object?.parent?.subscription_details?.metadata?.subscriptionV2 === 'true';
  }
  return false;
}

async function handleV2SubscriptionEvent(event, stripe) {
  const { processVerifiedEvent } = require('../subscriptions/v2WebhookProcessor');
  const mode = event.livemode ? 'live' : 'test';
  return processVerifiedEvent(event, mode, stripe);
}

/** Log a payment failure where an admin will actually see it, without leaking secrets. */
async function logPaymentFailure({ req, error, httpStatus, errorCode, metadata }) {
  await logApplicationError({
    error,
    requestPath: req.originalUrl || '/api/stripe/webhook',
    httpMethod: 'POST',
    httpStatus,
    ip: req.ip,
    userAgent: req.headers?.['user-agent'],
    // Required: the logger drops 4xx entries that carry no errorCode, and the
    // signature failure below is a 400 — the single most security-relevant event
    // this file can produce.
    errorCode,
    source: 'stripe_webhook',
    metadata,
  });
}

/**
 * An event on a provider's own Stripe account (direct charges, point 2). The provider can
 * create checkout sessions there themselves, with any metadata, so nothing but SafePay is ever
 * read from there (a promotion, «Hast» or subscription is only ever paid on the platform), and a
 * SafePay session must still prove it is the order's own (confirmPaidSession). Returns null for
 * the events handled the same way as on the platform (refunds, disputes, payouts, account).
 */
async function handleConnectedAccountEvent(event, { confirmSafePay, Order }) {
  const session = event.data?.object;
  const safePaySession = session?.metadata?.type === 'safepay_payment';
  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded':
      if (!safePaySession) return { handled: 'ignored_connected_account_session' };
      if (session.payment_status !== 'paid') return { handled: 'ignored_unpaid' };
      return confirmSafePay(session);
    case 'checkout.session.async_payment_failed':
    case 'checkout.session.expired':
      if (!safePaySession) return { handled: 'ignored_connected_account_session' };
      await Order.updateOne(
        {
          checkoutSessionId: session.id,
          chargeAccountId: event.account,
          paymentStatus: { $ne: 'paid' },
        },
        {
          $set: {
            checkoutSessionStatus: event.type === 'checkout.session.expired' ? 'expired' : 'failed',
          },
        }
      );
      return { handled: 'safepay_direct_session_closed' };
    case 'charge.dispute.created':
    case 'charge.dispute.updated':
    case 'charge.dispute.funds_withdrawn':
    case 'charge.dispute.funds_reinstated':
    case 'charge.dispute.closed':
    case 'charge.refunded':
    case 'charge.refund.updated':
    case 'refund.created':
    case 'refund.updated':
    case 'refund.failed':
    case 'account.updated':
    case 'payout.created':
    case 'payout.updated':
    case 'payout.paid':
    case 'payout.failed':
    case 'payout.canceled':
      return null;
    default:
      return { handled: 'ignored_connected_account_event' };
  }
}

/**
 * Route one verified event. Throwing from here releases the claim and returns 500,
 * which is what asks Stripe to retry — so throw for transient faults, and return
 * normally for anything a retry cannot fix.
 */
async function handleEvent(event, { io, stripe } = {}) {
  // Required lazily: SafePayCheckoutController requires this module's siblings, and
  // a top-level import would close the cycle.
  const { confirmPaidSession } = require('../../controllers/SafePayCheckoutController');
  const Order = require('../../models/Order');
  const { recordStripeTransfer, recordStripeBankPayout } = require('./financialHistory');
  // `eventAccount`: where the event came from (null = the platform). confirmPaidSession refuses
  // a session that does not come from where the order's money is meant to sit.
  const confirmSafePay = async (session) => {
    const confirmation = await confirmPaidSession(session, io, {
      eventAccount: event.account || null,
    });
    if (confirmation.ok) return { handled: 'safepay', result: confirmation };
    if (!PERMANENT_SAFEPAY_REJECTION_REASONS.has(confirmation.reason)) {
      throw new Error('SafePay checkout confirmation returned an unknown result');
    }
    await recordRejectedSafePayPayment({ event, session, reason: confirmation.reason });
    return { handled: 'safepay_manual_review' };
  };

  if (event.account) {
    const handled = await handleConnectedAccountEvent(event, { confirmSafePay, Order });
    if (handled) return handled;
  }

  switch (event.type) {
    case 'checkout.session.completed': {
      const session = event.data.object;
      if (isV2SubscriptionEvent(event)) {
        const result = await handleV2SubscriptionEvent(event, stripe);
        return result;
      }
      if (isExtraContactSession(session)) {
        return require('../subscriptions/v2ExtraContacts').confirmExtraContactSession(session);
      }
      if (isPromotionSession(session)) {
        return require('../promotion/promotion').handleStripeSession(session);
      }
      if (isUrgentSession(session)) {
        return require('../urgentPurchase').confirmUrgentSession(session);
      }
      if (isLegacySubscriptionSession(session)) {
        return { handled: 'subscription_rebuild_in_progress' };
      }
      if (session.payment_status !== 'paid') {
        return { handled: 'ignored_unpaid' };
      }

      // Default is SafePay: the original behaviour of this endpoint, and the only
      // type whose sessions predate the metadata convention.
      return confirmSafePay(session);
    }

    case 'checkout.session.async_payment_succeeded': {
      const session = event.data.object;
      if (isV2SubscriptionEvent(event)) {
        return handleV2SubscriptionEvent(event, stripe);
      }
      if (isExtraContactSession(session)) {
        return require('../subscriptions/v2ExtraContacts').confirmExtraContactSession(session);
      }
      if (isPromotionSession(session)) {
        return require('../promotion/promotion').handleStripeSession(session);
      }
      if (isUrgentSession(session)) {
        return require('../urgentPurchase').confirmUrgentSession(session);
      }
      if (isLegacySubscriptionSession(session)) {
        return { handled: 'subscription_rebuild_in_progress' };
      }
      const outcome = await confirmSafePay(session);
      return outcome.handled === 'safepay'
        ? { ...outcome, handled: 'safepay_async_payment_succeeded' }
        : outcome;
    }

    case 'checkout.session.async_payment_failed': {
      const session = event.data.object;
      if (isV2SubscriptionEvent(event)) {
        return handleV2SubscriptionEvent(event, stripe);
      }
      if (isExtraContactSession(session)) {
        return require('../subscriptions/v2ExtraContacts').expireExtraContactSession(session);
      }
      if (isPromotionSession(session)) {
        return require('../promotion/promotion').handleStripeSession(session);
      }
      if (isUrgentSession(session)) {
        return require('../urgentPurchase').expireUrgentSession(session);
      }
      if (isLegacySubscriptionSession(session)) {
        return { handled: 'subscription_rebuild_in_progress' };
      }
      await Order.updateOne(
        { checkoutSessionId: session.id, paymentStatus: { $ne: 'paid' } },
        { $set: { checkoutSessionStatus: 'failed' } }
      );
      return { handled: 'safepay_async_payment_failed' };
    }

    case 'checkout.session.expired':
      if (isV2SubscriptionEvent(event)) {
        return handleV2SubscriptionEvent(event, stripe);
      }
      if (isExtraContactSession(event.data.object)) {
        return require('../subscriptions/v2ExtraContacts').expireExtraContactSession(
          event.data.object
        );
      }
      if (isPromotionSession(event.data.object)) {
        return require('../promotion/promotion').handleStripeSession(event.data.object);
      }
      if (isUrgentSession(event.data.object)) {
        return require('../urgentPurchase').expireUrgentSession(event.data.object);
      }
      if (isLegacySubscriptionSession(event.data.object)) {
        return { handled: 'subscription_rebuild_in_progress' };
      }
      // Clear the stale session so createSafePaySession stops trying to reuse it.
      await Order.updateOne(
        { checkoutSessionId: event.data.object.id },
        { $set: { checkoutSessionStatus: 'expired' } }
      );
      return { handled: 'session_expired' };

    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
    case 'invoice.paid':
    case 'invoice.payment_failed':
    case 'invoice.payment_action_required':
      if (isV2SubscriptionEvent(event)) {
        return handleV2SubscriptionEvent(event, stripe);
      }
      return { handled: 'subscription_rebuild_in_progress' };

    case 'subscription_schedule.created':
      if (isV2SubscriptionEvent(event)) {
        return handleV2SubscriptionEvent(event, stripe);
      }
      return { handled: 'subscription_event_ignored' };

    case 'subscription_schedule.updated':
    case 'subscription_schedule.canceled':
    case 'subscription_schedule.released':
    case 'subscription_schedule.aborted':
      if (isV2SubscriptionEvent(event)) {
        return handleV2SubscriptionEvent(event, stripe);
      }
      return { handled: 'subscription_event_ignored' };

    case 'charge.dispute.created':
    case 'charge.dispute.updated':
    case 'charge.dispute.funds_withdrawn':
    case 'charge.dispute.funds_reinstated':
    case 'charge.dispute.closed':
    case 'charge.refunded':
    case 'charge.refund.updated':
    case 'refund.created':
    case 'refund.updated':
    case 'refund.failed':
      await recordStripePaymentLifecycle(event);
      return { handled: 'stripe_payment_incident' };

    case 'account.updated': {
      const { syncConnectAccountFromStripe } = require('../stripeConnectReadiness');
      const updated = await syncConnectAccountFromStripe(event.data.object?.id, event.livemode);
      return { handled: updated ? 'connect_account_synced' : 'connect_account_unknown' };
    }

    case 'transfer.created':
    case 'transfer.updated':
    case 'transfer.reversed':
      await recordStripeTransfer(event.data.object, {
        livemode: event.livemode,
        event,
      });
      return { handled: 'stripe_transfer' };

    case 'payout.created':
    case 'payout.updated':
    case 'payout.paid':
    case 'payout.failed':
    case 'payout.canceled':
      if (!event.account) return { handled: 'ignored_platform_bank_payout' };
      await recordStripeBankPayout(event.data.object, {
        stripeAccountId: event.account,
        livemode: event.livemode,
        event,
      });
      return { handled: 'stripe_connected_bank_payout' };

    default:
      return { handled: 'ignored_type' };
  }
}

/**
 * Express handler. Requires req.body to be a raw Buffer.
 *
 * Verifies against BOTH modes' signing secrets and processes each event in its own
 * livemode, independent of the STRIPE_TEST_MODE toggle. Gating on the toggle meant
 * that after a switch, the other mode's events (live refunds, disputes, retries of
 * earlier deliveries) failed with 400 until Stripe gave up on them after ~3 days.
 */
async function stripeWebhook(req, res) {
  let event;
  let signedBy;

  const configs = [true, false].map(getStripeConfigurationForMode);
  const signers = configs.filter((c) => c.webhookSecretValid);
  if (!signers.length) {
    const configurationCode = configs.some((c) => c.webhookSecret)
      ? 'STRIPE_WEBHOOK_CONFIGURATION_INVALID'
      : 'STRIPE_WEBHOOK_SECRET_MISSING';
    await logPaymentFailure({
      req,
      error: new Error(configurationCode),
      httpStatus: 503,
      errorCode: configurationCode,
      metadata: {},
    });
    return res.status(503).send('Webhook configuration unavailable');
  }

  let signatureError;
  let signedByConnect = false;
  // Each mode's platform endpoint, then its Connect endpoint (events on providers' accounts).
  const secrets = [
    ...signers.map((config) => ({ config, secret: config.webhookSecret, connect: false })),
    ...configs
      .filter((c) => c.connectWebhookSecret)
      .map((config) => ({ config, secret: config.connectWebhookSecret, connect: true })),
  ];
  for (const { config, secret, connect } of secrets) {
    try {
      event = Stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], secret);
      signedBy = config;
      signedByConnect = connect;
      break;
    } catch (err) {
      signatureError = err;
    }
  }
  if (!signedBy) {
    // Signature mismatch or malformed payload — never process it.
    await logPaymentFailure({
      req,
      error: signatureError,
      httpStatus: 400,
      errorCode: 'STRIPE_WEBHOOK_SIGNATURE_FAILED',
      metadata: {},
    });
    return res.status(400).send('Webhook signature verification failed');
  }

  // Each endpoint only ever sends its own mode, so a live event signed with the test
  // secret means the secrets are swapped in the environment, not a mode switch.
  if (typeof event.livemode !== 'boolean' || event.livemode !== (signedBy.mode === 'live')) {
    await logPaymentFailure({
      req,
      error: new Error('Stripe event mode does not match its signing secret'),
      httpStatus: 400,
      errorCode: 'STRIPE_WEBHOOK_MODE_MISMATCH',
      metadata: { eventId: event.id, eventType: event.type },
    });
    return res.status(400).send('Webhook event mode mismatch');
  }

  // The Connect endpoint only ever sends events of a connected account.
  if (signedByConnect && (typeof event.account !== 'string' || !event.account)) {
    await logPaymentFailure({
      req,
      error: new Error('Connect event without an account'),
      httpStatus: 400,
      errorCode: 'STRIPE_WEBHOOK_CONNECT_ACCOUNT_MISSING',
      metadata: { eventId: event.id, eventType: event.type },
    });
    return res.status(400).send('Webhook event account missing');
  }

  // The event's own mode, not the toggle, decides which keys handle it.
  const stripeConfig = signedBy;
  let stripe;
  try {
    stripe = await getStripeForMode(stripeConfig.testMode);
  } catch (_err) {
    // 503 keeps the event retryable until the matching API key is configured.
    await logPaymentFailure({
      req,
      error: new Error('STRIPE_WEBHOOK_CONFIGURATION_INVALID'),
      httpStatus: 503,
      errorCode: 'STRIPE_WEBHOOK_CONFIGURATION_INVALID',
      metadata: { eventId: event.id, eventType: event.type, mode: stripeConfig.mode },
    });
    return res.status(503).send('Webhook configuration unavailable');
  }

  // Only claim ledger rows for events we actually act on, so an account-wide event
  // firehose does not fill the collection.
  if (!ORDER_EVENT_TYPES.has(event.type)) {
    try {
      await recordVerifiedDelivery(stripeConfig, event.id);
    } catch (_err) {
      return res.status(500).send('Webhook health update failed');
    }
    return res.json({ received: true, ignored: true });
  }

  const claim = await claimEvent(event);
  if (!claim.claimed) {
    if (claim.reason === 'duplicate') {
      await recordVerifiedDelivery(stripeConfig, event.id);
      return res.json({ received: true, duplicate: true, reason: claim.reason });
    }
    return res.status(503).send('Webhook event is still being processed');
  }

  try {
    const outcome = await handleEvent(event, { io: req.app?.get('io'), stripe });
    await markProcessed(event.id);
    await recordVerifiedDelivery(stripeConfig, event.id);
    return res.json({ received: true, handled: outcome.handled });
  } catch (err) {
    // Release first: a claim left behind would make Stripe's retry look like a
    // duplicate and the payment would be lost for good.
    await releaseClaim(event.id, err);
    try {
      await recordDeliveryProblem(stripeConfig, event.id, 'verified_event_processing_failed');
    } catch (_healthErr) {
      // The webhook request already returns 500; a later verified delivery repairs
      // readiness once the health store is available again.
    }
    await logPaymentFailure({
      req,
      error: err,
      httpStatus: 500,
      errorCode: 'STRIPE_WEBHOOK_HANDLER_FAILED',
      metadata: { eventId: event.id, eventType: event.type, objectId: event.data?.object?.id },
    });
    // 500 asks Stripe to retry — correct for transient database failures.
    return res.status(500).send('Webhook handler failed');
  }
}

module.exports = { stripeWebhook, handleEvent, ORDER_EVENT_TYPES };
