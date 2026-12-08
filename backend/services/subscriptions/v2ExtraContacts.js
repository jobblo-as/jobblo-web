/**
 * Paid extra contacts (Subscription V2): a balance the user buys 1–10 at a time.
 *
 *   - price: the plan's `perContactPrice` (NOK) per contact, set by the server, never the client;
 *   - at most `maxContact` contacts BOUGHT per billing period (0 = feature off for the plan);
 *   - bought contacts never expire: what is not used carries over to the next month and to a
 *     new plan (subscriptions spec section 5, "separate balance");
 *   - an application uses one only after the period's included contacts are gone, oldest first;
 *   - after one is used, the next one can be used `ContactUnlock` minutes later (included
 *     contacts have no cooldown);
 *   - payment is confirmed only from Stripe (signed webhook or a server-side session read).
 * All three values are per plan, set by the admin on the plans page.
 */
const mongoose = require('mongoose');
const ExtraContactPurchase = require('../../models/ExtraContactPurchase');
const SubscriptionUsagePeriod = require('../../models/SubscriptionUsagePeriod');
const Service = require('../../models/Service');
const JobRequest = require('../../models/JobRequest');
const User = require('../../models/User');
const { getStripeConfiguration, getStripeForMode } = require('../../config/stripe');
const { resolveStripeCustomer } = require('../stripe/customers');
const { logApplicationError } = require('../../utils/errorLogger');

const CHECKOUT_MINUTES = 30; // Stripe's minimum Checkout lifetime
const MAX_PER_PURCHASE = 10;
const CLOSED_SERVICE_STATUSES = [
  'completed',
  'in_progress',
  'closed',
  'cancelled',
  'expired',
  'draft',
  'waiting_for_approval',
];

class ExtraContactError extends Error {
  constructor(status, code, message, details = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
const fail = (status, code, message, details) =>
  new ExtraContactError(status, code, message, details);
const idOf = (value) => (typeof value === 'string' ? value : value?.id);
const frontendUrl = () =>
  (process.env.FRONTEND_URL || 'http://localhost:5173').trim().replace(/\/+$/, '');

/** Contacts left in one purchase (records from before the balance hold one). */
const remainingIn = (p) =>
  p.status === 'paid' ? Math.max(0, (p.quantity ?? 1) - (p.consumedCount ?? 0)) : 0;
const sessionOpts = (session) => (session ? { session } : {});

/** The user's extra-contact balance: paid, not yet used. */
async function extraBalance(userId, { Model = ExtraContactPurchase, session } = {}) {
  const rows = await Model.find({ userId, status: 'paid' }, null, sessionOpts(session))
    .select('status quantity consumedCount')
    .lean();
  return rows.reduce((sum, p) => sum + remainingIn(p), 0);
}

/** When the next extra contact may be used (ContactUnlock after the last use), or null. */
async function extraUnlockAt(
  userId,
  cooldownMinutes,
  { Model = ExtraContactPurchase, session, now = new Date() } = {}
) {
  if (!(cooldownMinutes > 0)) return null;
  const last = await Model.findOne(
    { userId, status: { $in: ['paid', 'consumed'] } },
    null,
    sessionOpts(session)
  )
    .sort({ consumedAt: -1 })
    .select('consumedAt')
    .lean();
  if (!last?.consumedAt) return null;
  const unlockAt = new Date(last.consumedAt.getTime() + cooldownMinutes * 60 * 1000);
  return unlockAt > now ? unlockAt : null;
}

/**
 * What this user may buy right now: price, how many (1 to maxQuantity), the balance and the
 * cooldown on using one. `entitlements` is the resolveEntitlements() snapshot.
 */
async function extraContactOffer(
  { userId, entitlements, now = new Date() },
  Model = ExtraContactPurchase
) {
  const plan = entitlements?.entitlements || {};
  const priceNok = Number(plan.perContactPrice) || 0;
  const maxPerPeriod = Number(plan.maxContact) || 0;
  const cooldownMinutes = Number(plan.ContactUnlock) || 0;
  const [balance, unlockAt] = await Promise.all([
    extraBalance(userId, { Model }),
    extraUnlockAt(userId, cooldownMinutes, { Model, now }),
  ]);
  const base = {
    available: false,
    priceNok,
    maxPerPeriod,
    cooldownMinutes,
    boughtThisPeriod: 0,
    maxQuantity: 0,
    balance,
    unlockAt,
  };
  if (!entitlements?.period) return { ...base, reason: 'no_period' };
  if (priceNok <= 0 || maxPerPeriod <= 0) return { ...base, reason: 'disabled' };

  // Bought this period: paid or used. An open (unpaid) checkout is not bought yet, but it
  // holds its contacts against the limit and blocks a second checkout until it ends.
  const rows = await Model.find({
    userId,
    billingPeriodStart: new Date(entitlements.period.start),
    $or: [
      { status: { $in: ['paid', 'consumed'] } },
      { status: 'pending', expiresAt: { $gt: now } },
    ],
  })
    .select('status quantity expiresAt')
    .lean();
  const open = rows.find((p) => p.status === 'pending');
  const boughtThisPeriod = rows
    .filter((p) => p.status !== 'pending')
    .reduce((sum, p) => sum + (p.quantity ?? 1), 0);
  const pending = open ? { quantity: open.quantity ?? 1, expiresAt: open.expiresAt } : null;
  if (pending) return { ...base, boughtThisPeriod, pending, reason: 'checkout_open' };
  const maxQuantity = Math.max(0, Math.min(MAX_PER_PURCHASE, maxPerPeriod - boughtThisPeriod));
  if (maxQuantity === 0) return { ...base, boughtThisPeriod, reason: 'period_limit_reached' };
  return { ...base, boughtThisPeriod, maxQuantity, available: true, reason: null };
}

/**
 * POST /api/stripe/create-extra-contact-payment { quantity?, serviceId? }
 * From «Kontakter» (no job) or from a job page (`serviceId`: return there and check the job).
 */
async function createExtraContactCheckout({ userId, serviceId, quantity = 1 }, overrides = {}) {
  const deps = {
    Model: ExtraContactPurchase,
    now: () => new Date(),
    resolveEntitlements: require('./v2Entitlements').resolveEntitlements,
    entitlementsEnabled: require('./v2Entitlements').enabled,
    getStripeConfiguration,
    getStripeForMode,
    resolveStripeCustomer,
    ...overrides,
  };
  if (!deps.entitlementsEnabled())
    throw fail(503, 'SUBSCRIPTION_V2_ENTITLEMENTS_DISABLED', 'Extra contacts are not available.');
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_PER_PURCHASE)
    throw fail(400, 'INVALID_QUANTITY', `Velg mellom 1 og ${MAX_PER_PURCHASE} kontakter.`);

  let service = null;
  if (serviceId != null && serviceId !== '') {
    if (!mongoose.Types.ObjectId.isValid(String(serviceId)))
      throw fail(400, 'SERVICE_REQUIRED', 'A valid job is required.');
    service = await Service.findById(serviceId).select('userId status title').lean();
    if (!service) throw fail(404, 'SERVICE_NOT_FOUND', 'Oppdraget finnes ikke.');
    if (String(service.userId) === String(userId))
      throw fail(400, 'OWN_SERVICE', 'Du kan ikke kjøpe kontakt til ditt eget oppdrag.');
    if (CLOSED_SERVICE_STATUSES.includes(service.status))
      throw fail(400, 'SERVICE_CLOSED', 'Oppdraget tar ikke imot søknader.');
    if (await JobRequest.exists({ serviceId, customerId: userId, status: 'pending' })) {
      throw fail(
        400,
        'ALREADY_APPLIED',
        'Du har allerede sendt en forespørsel på dette oppdraget.'
      );
    }
  }

  const now = deps.now();
  const entitlements = await deps.resolveEntitlements(userId);
  const offer = await extraContactOffer({ userId, entitlements, now }, deps.Model);
  if (offer.reason === 'checkout_open') {
    throw fail(
      409,
      'EXTRA_CONTACT_CHECKOUT_OPEN',
      'Du har allerede en åpen betaling for ekstra kontakter. Fullfør eller vent til den utløper.',
      { extraContact: offer }
    );
  }
  if (!offer.available || quantity > offer.maxQuantity) {
    throw fail(409, 'EXTRA_CONTACT_UNAVAILABLE', 'Ekstra kontakt er ikke tilgjengelig nå.', {
      extraContact: offer,
    });
  }

  const config = await deps.getStripeConfiguration();
  if (!config.keyModeValid)
    throw fail(503, 'STRIPE_UNAVAILABLE', 'Betaling er ikke tilgjengelig nå.');
  const stripe = await deps.getStripeForMode(config.testMode);
  const user = await User.findById(userId);
  const customerId = await deps.resolveStripeCustomer(stripe, user, config.testMode);

  // Free the single open-checkout slot from a session that has already expired.
  await deps.Model.updateMany(
    { userId, status: 'pending', expiresAt: { $lte: now } },
    { $set: { status: 'expired' } }
  );
  let purchase;
  try {
    purchase = await deps.Model.create({
      userId,
      ...(service && { serviceId }),
      quantity,
      billingPeriodStart: new Date(entitlements.period.start),
      stripeMode: config.mode,
      amountMinor: Math.round(offer.priceNok * 100) * quantity,
      expiresAt: new Date(now.getTime() + (CHECKOUT_MINUTES + 1) * 60 * 1000),
    });
  } catch (error) {
    if (error?.code !== 11000) throw error;
    throw fail(
      409,
      'EXTRA_CONTACT_CHECKOUT_OPEN',
      'Du har allerede en åpen betaling for ekstra kontakt. Fullfør eller vent til den utløper.'
    );
  }

  const metadata = {
    type: 'extra_contact',
    purchaseId: String(purchase._id),
    userId: String(userId),
    serviceId: service ? String(serviceId) : '',
    quantity: String(quantity),
    stripeMode: config.mode,
  };
  // From a job page Stripe returns there; otherwise to «Kontakter».
  const back = service
    ? `${frontendUrl()}/jobs/${serviceId}`
    : `${frontendUrl()}/settings/contacts`;
  let session;
  try {
    session = await stripe.checkout.sessions.create(
      {
        mode: 'payment',
        customer: customerId,
        client_reference_id: String(userId),
        line_items: [
          {
            quantity,
            price_data: {
              currency: 'nok',
              unit_amount: Math.round(offer.priceNok * 100),
              product_data: {
                name: 'Ekstra kontakt',
                ...(service && {
                  description: String(service.title || 'Jobblo-oppdrag').slice(0, 200),
                }),
              },
            },
          },
        ],
        metadata,
        payment_intent_data: { metadata },
        expires_at: Math.floor(now.getTime() / 1000) + CHECKOUT_MINUTES * 60,
        success_url: `${back}?extra_contact=success&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${back}?extra_contact=cancelled`,
      },
      { idempotencyKey: `jobblo-extra-contact:${purchase._id}` }
    );
  } catch (error) {
    await deps.Model.updateOne(
      { _id: purchase._id, status: 'pending' },
      { $set: { status: 'expired' } }
    );
    console.error(
      '[extra-contact] checkout creation failed:',
      error.code || error.type || error.message
    );
    throw fail(503, 'STRIPE_UNAVAILABLE', 'Kunne ikke starte betalingen. Prøv igjen.');
  }
  await deps.Model.updateOne({ _id: purchase._id }, { $set: { checkoutSessionId: session.id } });
  return { url: session.url, sessionId: session.id, priceNok: offer.priceNok, quantity };
}

/**
 * Mark a purchase paid from a VERIFIED Stripe Checkout session (signed webhook, or the
 * status endpoint's own server-side retrieve). Idempotent.
 */
async function confirmExtraContactSession(
  session,
  Model = ExtraContactPurchase,
  UsageModel = SubscriptionUsagePeriod
) {
  const metadata = session?.metadata || {};
  if (
    metadata.type !== 'extra_contact' ||
    !mongoose.Types.ObjectId.isValid(String(metadata.purchaseId || ''))
  ) {
    return { handled: 'extra_contact_invalid_metadata' };
  }
  const purchase = await Model.findById(metadata.purchaseId).lean();
  if (
    !purchase ||
    purchase.checkoutSessionId !== session.id ||
    String(purchase.userId) !== String(metadata.userId) ||
    (purchase.serviceId ? String(purchase.serviceId) : '') !== String(metadata.serviceId || '') ||
    session.mode !== 'payment' ||
    session.amount_total !== purchase.amountMinor ||
    String(session.currency || '').toLowerCase() !== purchase.currency ||
    session.livemode !== (purchase.stripeMode === 'live')
  ) {
    console.error('[extra-contact] session does not match its purchase; manual review', {
      sessionId: session?.id,
      purchaseId: metadata.purchaseId,
    });
    // The customer may have paid for nothing: raise an incident, not just a log line.
    await logApplicationError({
      error: new Error('Extra-contact Checkout session does not match its purchase'),
      requestPath: 'stripe/extra-contact',
      httpMethod: 'POST',
      httpStatus: 500,
      errorCode: 'EXTRA_CONTACT_PAYMENT_MISMATCH',
      source: 'stripe',
      metadata: {
        sessionId: session?.id,
        purchaseId: String(metadata.purchaseId),
        paymentStatus: session?.payment_status,
      },
    });
    return { handled: 'extra_contact_mismatch' };
  }
  if (session.payment_status !== 'paid') return { handled: 'extra_contact_unpaid' };
  if (['paid', 'consumed'].includes(purchase.status))
    return { handled: 'extra_contact_already_paid' };

  // `expired` too: a payment that completed right at the session's expiry was still taken.
  const updated = await Model.findOneAndUpdate(
    { _id: purchase._id, status: { $in: ['pending', 'expired'] } },
    {
      $set: {
        status: 'paid',
        paidAt: new Date(),
        paymentIntentId: idOf(session.payment_intent) || null,
      },
    },
    { new: true }
  );
  if (!updated) return { handled: 'extra_contact_already_paid' };
  await UsageModel.updateOne(
    { userId: purchase.userId, billingPeriodStart: purchase.billingPeriodStart },
    { $inc: { purchasedExtraContacts: purchase.quantity ?? 1 } }
  );
  return { handled: 'extra_contact_paid' };
}

async function expireExtraContactSession(session, Model = ExtraContactPurchase) {
  await Model.updateOne(
    { checkoutSessionId: session.id, status: 'pending' },
    { $set: { status: 'expired' } }
  );
  return { handled: 'extra_contact_expired' };
}

/** GET /api/stripe/extra-contact-status/:sessionId — owner only; re-checks Stripe while pending. */
async function getExtraContactStatus({ userId, sessionId }, overrides = {}) {
  const deps = {
    Model: ExtraContactPurchase,
    getStripeForMode,
    entitlementsEnabled: require('./v2Entitlements').enabled,
    ...overrides,
  };
  if (!deps.entitlementsEnabled())
    throw fail(503, 'SUBSCRIPTION_V2_ENTITLEMENTS_DISABLED', 'Extra contacts are not available.');
  if (typeof sessionId !== 'string' || !/^cs_(test_|live_)?[A-Za-z0-9]+$/.test(sessionId)) {
    throw fail(404, 'EXTRA_CONTACT_NOT_FOUND', 'Betalingen ble ikke funnet.');
  }
  let purchase = await deps.Model.findOne({ checkoutSessionId: sessionId, userId }).lean();
  if (!purchase) throw fail(404, 'EXTRA_CONTACT_NOT_FOUND', 'Betalingen ble ikke funnet.');
  if (purchase.status === 'pending') {
    const stripe = await deps.getStripeForMode(purchase.stripeMode === 'test');
    const session = await stripe.checkout.sessions.retrieve(sessionId);
    if (session.status === 'expired') await expireExtraContactSession(session, deps.Model);
    else await confirmExtraContactSession(session, deps.Model);
    purchase = await deps.Model.findById(purchase._id).lean();
  }
  return {
    status: purchase.status,
    serviceId: purchase.serviceId ? String(purchase.serviceId) : null,
    quantity: purchase.quantity ?? 1,
  };
}

/**
 * Settle the user's open checkout with Stripe (paid -> balance, expired -> freed). The page
 * calls this so a payment is not stuck as "pending" when the webhook is late or missing and
 * the user came back without the success redirect.
 */
async function refreshPendingExtraContact(userId, overrides = {}) {
  const Model = overrides.Model || ExtraContactPurchase;
  const open = await Model.findOne({ userId, status: 'pending' })
    .select('checkoutSessionId')
    .lean();
  if (!open?.checkoutSessionId) return null;
  return getExtraContactStatus({ userId, sessionId: open.checkoutSessionId }, overrides);
}

/**
 * The user's own open checkout and its Stripe session, settled first: a session that was
 * paid becomes paid, one that ended becomes expired. Returns { purchase, session } while it is
 * still open, or { done: status } once it is not.
 */
async function openCheckout(userId, overrides = {}) {
  const deps = {
    Model: ExtraContactPurchase,
    getStripeForMode,
    entitlementsEnabled: require('./v2Entitlements').enabled,
    ...overrides,
  };
  if (!deps.entitlementsEnabled())
    throw fail(503, 'SUBSCRIPTION_V2_ENTITLEMENTS_DISABLED', 'Extra contacts are not available.');
  const purchase = await deps.Model.findOne({ userId, status: 'pending' }).lean();
  if (!purchase)
    throw fail(404, 'EXTRA_CONTACT_NOT_FOUND', 'Du har ingen åpen betaling for ekstra kontakter.');
  // Stripe never got the session (it failed before the id was saved): nothing to resume.
  if (!purchase.checkoutSessionId) {
    await deps.Model.updateOne(
      { _id: purchase._id, status: 'pending' },
      { $set: { status: 'expired' } }
    );
    return { deps, done: 'expired' };
  }
  const stripe = await deps.getStripeForMode(purchase.stripeMode === 'test');
  const session = await stripe.checkout.sessions.retrieve(purchase.checkoutSessionId);
  if (session.status === 'open') return { deps, stripe, purchase, session };
  if (session.status === 'expired') await expireExtraContactSession(session, deps.Model);
  else await confirmExtraContactSession(session, deps.Model);
  const after = await deps.Model.findById(purchase._id).select('status').lean();
  return { deps, done: after?.status || 'expired' };
}

/**
 * POST /api/stripe/extra-contact/resume — back to the user's open Stripe Checkout.
 * { url } while it is open; { status } when it was paid or ended meanwhile.
 */
async function resumeExtraContactCheckout({ userId }, overrides = {}) {
  const open = await openCheckout(userId, overrides);
  if (open.done) return { status: open.done };
  if (!open.session.url) return { status: 'pending' };
  return { url: open.session.url, sessionId: open.session.id };
}

/**
 * POST /api/stripe/extra-contact/cancel — end the user's open checkout so a new one can start.
 * Expires the Stripe session first, so it cannot be paid after it is marked expired. A session
 * paid in the meantime is kept: { status: 'paid' }, never cancelled.
 */
async function cancelExtraContactCheckout({ userId }, overrides = {}) {
  const open = await openCheckout(userId, overrides);
  if (open.done) return { status: open.done };
  try {
    await open.stripe.checkout.sessions.expire(open.session.id);
  } catch (error) {
    // Paid (or ended) between the read and the expire: settle it from Stripe instead.
    const session = await open.stripe.checkout.sessions.retrieve(open.session.id);
    if (session.status === 'open') {
      console.error('[extra-contact] expire failed:', error.code || error.message);
      throw fail(503, 'STRIPE_UNAVAILABLE', 'Kunne ikke avbryte betalingen. Prøv igjen.');
    }
    if (session.status === 'expired') await expireExtraContactSession(session, open.deps.Model);
    else await confirmExtraContactSession(session, open.deps.Model);
    const after = await open.deps.Model.findById(open.purchase._id).select('status').lean();
    return { status: after?.status || 'expired' };
  }
  await expireExtraContactSession(open.session, open.deps.Model);
  return { status: 'expired' };
}

/**
 * Inside the application transaction, once the included contacts are gone: use one contact
 * from the balance. One bought from this job's page goes first, then the oldest.
 * Returns { used: true }, or { used: false, unlockAt } while the ContactUnlock cooldown runs,
 * or { used: false } with no balance.
 */
async function consumeExtraContact(
  {
    userId,
    serviceId,
    jobRequestId,
    usagePeriodId,
    operationId,
    cooldownMinutes = 0,
    now = new Date(),
  },
  { session, Model = ExtraContactPurchase, UsageModel = SubscriptionUsagePeriod } = {}
) {
  const opts = sessionOpts(session);
  const left = {
    userId,
    status: 'paid',
    $expr: { $lt: [{ $ifNull: ['$consumedCount', 0] }, { $ifNull: ['$quantity', 1] }] },
  };
  const has = await Model.findOne(left, null, opts).select('_id').lean();
  if (!has) return { used: false };

  // ponytail: check-then-use, so two applications in the same instant can both pass the
  // cooldown; the balance itself cannot go below zero. A per-user lock is the upgrade.
  const unlockAt = await extraUnlockAt(userId, cooldownMinutes, { Model, session, now });
  if (unlockAt) return { used: false, unlockAt };

  const use = [
    {
      $set: {
        consumedCount: { $add: [{ $ifNull: ['$consumedCount', 0] }, 1] },
        consumedAt: now,
        jobRequestId,
        jobRequestIds: { $concatArrays: [{ $ifNull: ['$jobRequestIds', []] }, [jobRequestId]] },
      },
    },
    {
      $set: {
        status: {
          $cond: [{ $gte: ['$consumedCount', { $ifNull: ['$quantity', 1] }] }, 'consumed', 'paid'],
        },
      },
    },
  ];
  const oldestFirst = { sort: { paidAt: 1, _id: 1 }, new: true, ...opts };
  const purchase =
    (serviceId && (await Model.findOneAndUpdate({ ...left, serviceId }, use, oldestFirst))) ||
    (await Model.findOneAndUpdate(left, use, oldestFirst));
  if (!purchase) return { used: false };
  if (usagePeriodId) {
    await UsageModel.updateOne(
      { _id: usagePeriodId },
      {
        $inc: { consumedExtraContacts: 1 },
        $push: { contactOperations: { operationId, status: 'consumed' } },
      },
      opts
    );
  }
  return { used: true };
}

module.exports = {
  ExtraContactError,
  extraContactOffer,
  createExtraContactCheckout,
  confirmExtraContactSession,
  expireExtraContactSession,
  getExtraContactStatus,
  refreshPendingExtraContact,
  resumeExtraContactCheckout,
  cancelExtraContactCheckout,
  consumeExtraContact,
  extraBalance,
  extraUnlockAt,
  MAX_PER_PURCHASE,
};
