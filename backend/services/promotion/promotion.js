/**
 * Promotion of a job (subscriptions spec section 7): the owner pays, the job is shown
 * with «Sponset» and placed right after «Haster» jobs in the default list order, for
 * PROMOTION_DURATION_MINUTES (default 24 h) at PROMOTION_PRICE_NOK (default 15 kr). Separate from
 * «Haster» (services/urgentPurchase.js), which this never touches.
 *
 * Since 2026-12-07 (client decision) a new purchase is paid like «Haster»: Stripe Checkout,
 * charged at once, confirmed only by the server's own read of the session (return page, signed
 * webhook, scheduler sweep), one compare-and-swap per step so nothing is promoted or refunded
 * twice. No payment method list is sent, so Stripe shows what the Stripe Dashboard has on:
 * Vipps appears there by itself once Stripe enables it for Jobblo. The Vipps flow below stays
 * for purchases made with Vipps ePayment before the switch (`provider` missing or 'vipps').
 *
 * Nothing is promoted until the server itself reads the payment at Vipps as AUTHORIZED and has
 * captured it: the return to the job page, the webhook and the scheduler's sweep only say which
 * payment to read. One claim per payment (`pending` -> `capturing`, a compare-and-swap with a
 * lease) and an idempotent capture at Vipps, so two readers cannot promote or charge twice.
 * A payment cancelled, expired or failed at Vipps never promotes. No automatic renewal.
 * Promotion never deducts contacts.
 */
const mongoose = require('mongoose');
const PromotionPurchase = require('../../models/PromotionPurchase');
const Service = require('../../models/Service');
const crypto = require('crypto');
const settings = require('../config/settings');
const vipps = require('./vipps');
const { getStripeConfiguration, getStripeForMode } = require('../../config/stripe');
const { resolveStripeCustomer } = require('../stripe/customers');
const { createCheckoutSession } = require('../stripe/vippsCheckout');
const User = require('../../models/User');
const { logApplicationError } = require('../../utils/errorLogger');

// The job statuses that can be promoted (as «Haster»).
const OPEN_STATUSES = ['open', 'pending'];
const FINAL = ['paid', 'cancelled', 'expired'];
const CHECKOUT_MINUTES = 30; // Stripe's minimum Checkout lifetime
const isStripe = (purchase) => purchase?.provider === 'stripe';
const VIPPS_FINAL_UNPAID = ['ABORTED', 'EXPIRED', 'TERMINATED'];
// A capture attempt older than this is taken over (the capture itself is idempotent at Vipps).
const CAPTURE_LEASE_MS = 2 * 60 * 1000;
// A prepaid reservation («Nesten ferdig») the job was never published with is let go after this.
const PREPAID_HOLD_MS = 24 * 60 * 60 * 1000;

class PromotionError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const fail = (status, code, message) => new PromotionError(status, code, message);

const frontendUrl = (env = process.env) =>
  (env.FRONTEND_URL || 'http://localhost:5173').trim().replace(/\/+$/, '');

/** Whether the job's promotion is running now (a hand-set mark has no end). */
const isPromoted = (service, now = new Date()) =>
  Boolean(service?.promoted) && (!service.promotedUntil || service.promotedUntil > now);

/** What the client sees of one purchase. */
const view = (p) => ({
  reference: p.reference,
  serviceId: p.serviceId ? String(p.serviceId) : null,
  prepaid: Boolean(p.prepaid),
  status: p.status,
  amountNok: p.amountMinor / 100,
  promotedUntil: p.promotedUntil || null,
});

/** Stripe for a new purchase, or null when payments are not configured. */
async function stripeFor(deps = {}) {
  const config = await (deps.getStripeConfiguration || getStripeConfiguration)();
  if (!config?.keyModeValid) return null;
  return { config, stripe: await (deps.getStripeForMode || getStripeForMode)(config.testMode) };
}

/** GET /api/promotions/config: whether promotion can be bought now, its price and duration. */
async function promotionConfig(env = process.env, deps = {}) {
  void env; // kept for callers; Stripe decides now
  const config = await (deps.getStripeConfiguration || getStripeConfiguration)().catch(() => null);
  return {
    enabled: Boolean(config?.keyModeValid),
    priceNok: await settings.getSetting('PROMOTION_PRICE_NOK'),
    durationMinutes: await settings.getSetting('PROMOTION_DURATION_MINUTES'),
  };
}

/**
 * POST /api/promotions { serviceId }: the job's owner starts a payment (Stripe Checkout).
 * Returns { reference, redirectUrl, priceNok }; the client sends the user to `redirectUrl`.
 * Without a serviceId it is prepaid (createPrepaidPromotion), and may answer
 * { alreadyPaid: true, reference } for a reservation not used yet.
 */
async function createPromotion({ userId, serviceId, returnTo, deps = {}, now = new Date() }) {
  const ready = await (deps.getStripeConfiguration || getStripeConfiguration)().catch(() => null);
  if (!ready?.keyModeValid)
    throw fail(503, 'PROMOTION_UNAVAILABLE', 'Fremheving er ikke tilgjengelig akkurat nå.');
  if (serviceId === undefined || serviceId === null || serviceId === '')
    return createPrepaidPromotion({ userId, deps, now });
  if (!mongoose.Types.ObjectId.isValid(String(serviceId || '')))
    throw fail(400, 'SERVICE_REQUIRED', 'Velg en annonse.');
  const service = await Service.findById(serviceId)
    .select('userId status title promoted promotedUntil')
    .lean();
  if (!service) throw fail(404, 'SERVICE_NOT_FOUND', 'Annonsen finnes ikke.');
  if (String(service.userId) !== String(userId))
    throw fail(403, 'NOT_OWNER', 'Du kan bare fremheve dine egne annonser.');
  if (!OPEN_STATUSES.includes(service.status))
    throw fail(400, 'SERVICE_CLOSED', 'Annonsen er ikke åpen lenger.');
  if (isPromoted(service, now))
    throw fail(409, 'ALREADY_PROMOTED', 'Annonsen er allerede fremhevet.');

  // A payment already in progress for this job (another tab, a reload): settle it first.
  const open = await PromotionPurchase.findOne({
    serviceId,
    status: { $in: ['pending', 'authorized', 'capturing'] },
  }).lean();
  if (open) {
    const fresh = await syncPromotion(open.reference, { deps, now });
    if (fresh.status === 'pending' && open.redirectUrl)
      return {
        reference: open.reference,
        redirectUrl: open.redirectUrl,
        priceNok: fresh.amountNok,
      };
    if (fresh.status === 'paid')
      throw fail(409, 'ALREADY_PROMOTED', 'Annonsen er allerede fremhevet.');
    if (fresh.status === 'capturing' || fresh.status === 'authorized')
      throw fail(409, 'PAYMENT_IN_PROGRESS', 'Betalingen behandles. Prøv igjen om litt.');
  }

  return startPayment({
    fields: { userId, serviceId },
    // `returnTo: 'edit'`: back to the owner's edit form («Nesten ferdig»), else the job page.
    returnPath: returnTo === 'edit' ? `/Publish-job/${serviceId}` : `/jobs/${serviceId}`,
    description: `Fremheving av «${String(service.title || 'annonse').slice(0, 80)}» på Jobblo`,
    deps,
    now,
  });
}

/**
 * Prepaid on the web's «Nesten ferdig», before the job exists: Vipps only reserves the amount
 * and returns to the form; publishing takes it (consumePromotion). A reservation already made
 * and not used yet is given back instead of a second payment.
 */
async function createPrepaidPromotion({ userId, deps, now }) {
  const mine = { userId, prepaid: true, serviceId: null };
  // Reserved at Vipps (older), or paid at Stripe and not used for a job yet: no second payment.
  const reserved = await PromotionPurchase.findOne({
    ...mine,
    $or: [{ status: 'authorized' }, { status: 'paid', provider: 'stripe' }],
  }).lean();
  if (reserved)
    return {
      alreadyPaid: true,
      reference: reserved.reference,
      priceNok: reserved.amountMinor / 100,
    };
  const open = await PromotionPurchase.findOne({ ...mine, status: 'pending' }).lean();
  if (open) {
    const fresh = await syncPromotion(open.reference, { deps, now });
    if (fresh.status === 'authorized' || fresh.status === 'paid')
      return { alreadyPaid: true, reference: open.reference, priceNok: fresh.amountNok };
    if (fresh.status === 'pending' && open.redirectUrl)
      return {
        reference: open.reference,
        redirectUrl: open.redirectUrl,
        priceNok: fresh.amountNok,
      };
  }
  return startPayment({
    fields: { userId, serviceId: null, prepaid: true },
    returnPath: '/Publish-job',
    description: 'Fremheving av en annonse på Jobblo',
    deps,
    now,
  });
}

/**
 * A new purchase and its Stripe Checkout (charged at once, like «Haster»). Stripe returns to
 * `returnPath?promotion=<reference>` either way; the page then asks syncPromotion.
 */
async function startPayment({ fields, returnPath, description, deps, now }) {
  const ready = await stripeFor(deps);
  if (!ready)
    throw fail(503, 'PROMOTION_UNAVAILABLE', 'Fremheving er ikke tilgjengelig akkurat nå.');
  const { config, stripe } = ready;
  const priceNok = await settings.getSetting('PROMOTION_PRICE_NOK');
  const reference = `jobblo-promo-${crypto.randomUUID()}`;
  let purchase;
  try {
    purchase = await PromotionPurchase.create({
      ...fields,
      reference,
      provider: 'stripe',
      stripeMode: config.mode,
      amountMinor: Math.round(priceNok * 100),
      durationMinutes: await settings.getSetting('PROMOTION_DURATION_MINUTES'),
    });
  } catch (err) {
    if (err?.code === 11000)
      throw fail(409, 'PAYMENT_IN_PROGRESS', 'En betaling for fremheving er allerede startet.');
    throw err;
  }

  const back = `${frontendUrl(deps.env)}${returnPath}?promotion=${reference}`;
  const metadata = {
    type: 'promotion',
    purchaseId: String(purchase._id),
    reference,
    userId: String(fields.userId),
    serviceId: fields.serviceId ? String(fields.serviceId) : '',
    stripeMode: config.mode,
  };
  let session;
  try {
    const user = await User.findById(fields.userId);
    const customer = await (deps.resolveStripeCustomer || resolveStripeCustomer)(
      stripe,
      user,
      config.testMode
    );
    session = await createCheckoutSession(
      stripe,
      {
        mode: 'payment',
        customer,
        client_reference_id: String(fields.userId),
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: 'nok',
              unit_amount: purchase.amountMinor,
              product_data: { name: 'Fremheving – «Sponset»', description },
            },
          },
        ],
        metadata,
        payment_intent_data: { metadata },
        expires_at: Math.floor(now.getTime() / 1000) + CHECKOUT_MINUTES * 60,
        success_url: back,
        cancel_url: back,
      },
      { idempotencyKey: `jobblo-promotion:${purchase._id}` },
      { log: 'promotion' }
    );
  } catch (err) {
    console.error('[promotion] Stripe Checkout not created:', err.code || err.type || err.message);
    await PromotionPurchase.updateOne(
      { _id: purchase._id, status: 'pending' },
      { $set: { status: 'expired', endedAt: now } }
    );
    throw fail(502, 'PAYMENT_UNAVAILABLE', 'Kunne ikke starte betalingen. Prøv igjen.');
  }
  await PromotionPurchase.updateOne(
    { _id: purchase._id },
    { $set: { checkoutSessionId: session.id, redirectUrl: session.url } }
  );
  return { reference, redirectUrl: session.url, priceNok };
}

/** Ends an open purchase without money taken (cancelled, expired at Vipps). */
async function endUnpaid(purchase, status, vippsState, now) {
  await PromotionPurchase.updateOne(
    { _id: purchase._id, status: { $in: ['pending', 'authorized', 'capturing'] } },
    { $set: { status, vippsState, endedAt: now } }
  );
}

/**
 * A prepaid reservation never used for a job: closed here first (so publishing can no longer
 * take it), then cancelled at Vipps. If Vipps cannot be reached, the reservation is never
 * captured and runs out at Vipps by itself; no money is taken either way.
 */
async function releaseUnused(purchase, deps, now) {
  const released = await PromotionPurchase.findOneAndUpdate(
    { _id: purchase._id, status: 'authorized', serviceId: null },
    { $set: { status: 'cancelled', endedAt: now } },
    { new: true }
  ).lean();
  if (!released) return view(await PromotionPurchase.findById(purchase._id).lean());
  try {
    await vipps.cancelPayment(purchase.reference, deps);
  } catch (err) {
    console.error('[promotion] cancelling an unused reservation failed:', err.message);
  }
  return view(released);
}

/**
 * Publishing a job on «Nesten ferdig» with a promotion reserved there: the reservation is tied
 * to the new job, then taken and the job promoted (syncPromotion). Only this user's reservation,
 * not used for another job. Never throws: the job is published either way; a capture that fails
 * now is finished by the sweep. Returns { used, status, promotedUntil }.
 */
async function consumePromotion({ userId, reference, serviceId, deps = {}, now = new Date() }) {
  if (typeof reference !== 'string' || !/^[a-zA-Z0-9-]{8,64}$/.test(reference))
    return { used: false };
  const tied = await PromotionPurchase.findOneAndUpdate(
    {
      reference,
      userId,
      prepaid: true,
      serviceId: null,
      // Reserved at Vipps (older), or paid at Stripe.
      $or: [{ status: 'authorized' }, { status: 'paid', provider: 'stripe' }],
    },
    { $set: { serviceId, consumedAt: now } },
    { new: true }
  ).lean();
  if (!tied) return { used: false };
  try {
    const after = await syncPromotion(reference, { deps, now });
    return { used: true, status: after.status, promotedUntil: after.promotedUntil };
  } catch (err) {
    console.error('[promotion] taking a reserved promotion failed:', err.message);
    return { used: true, status: 'authorized', promotedUntil: null };
  }
}

/**
 * The job's promotion window, fixed on the purchase first so a retry after a crash reuses it
 * instead of extending the job twice; `$max` keeps the job update idempotent too. From now, or
 * from the end of a promotion still running.
 */
async function promote(purchase, now) {
  let { promotedFrom: from, promotedUntil: until } = purchase;
  if (!until) {
    const service = await Service.findById(purchase.serviceId).select('promotedUntil').lean();
    from =
      service?.promotedUntil && service.promotedUntil > now ? service.promotedUntil : new Date(now);
    until = new Date(from.getTime() + purchase.durationMinutes * 60 * 1000);
    const fixed = await PromotionPurchase.findOneAndUpdate(
      { _id: purchase._id, promotedUntil: null },
      { $set: { promotedFrom: from, promotedUntil: until } },
      { new: true }
    ).lean();
    if (!fixed) {
      const other = await PromotionPurchase.findById(purchase._id).lean();
      until = other.promotedUntil;
    }
  }
  await Service.updateOne(
    { _id: purchase.serviceId },
    { $set: { promoted: true }, $max: { promotedUntil: until } }
  );
}

/** A Stripe purchase's Checkout session must be the one we made for it. */
function sessionMatches(session, purchase) {
  const m = session?.metadata || {};
  return (
    session &&
    m.type === 'promotion' &&
    m.purchaseId === String(purchase._id) &&
    m.reference === purchase.reference &&
    session.id === purchase.checkoutSessionId &&
    session.mode === 'payment' &&
    session.amount_total === purchase.amountMinor &&
    String(session.currency || '').toLowerCase() === 'nok' &&
    session.livemode === (purchase.stripeMode === 'live')
  );
}

/**
 * Brings a Stripe purchase up to date: reads the session at Stripe while pending, records the
 * payment, promotes the job once (for a prepaid one: once it is tied to its job), and refunds a
 * prepaid one never used within PREPAID_HOLD_MS. Safe to call any number of times, at once.
 */
async function syncStripePromotion(purchase, { deps = {}, now = new Date() } = {}) {
  let current = purchase;
  if (current.status === 'pending' || current.status === 'expired') {
    if (!current.checkoutSessionId) return view(current);
    let session;
    try {
      const stripe = await (deps.getStripeForMode || getStripeForMode)(
        current.stripeMode === 'test'
      );
      session = await stripe.checkout.sessions.retrieve(current.checkoutSessionId);
    } catch (err) {
      throw fail(502, 'PAYMENT_UNAVAILABLE', 'Kunne ikke sjekke betalingen. Prøv igjen.');
    }
    if (!sessionMatches(session, current)) {
      // The customer may have paid for nothing: an incident, not just a log line.
      await logApplicationError({
        error: new Error('Promotion Checkout session does not match its purchase'),
        requestPath: 'stripe/promotion',
        httpMethod: 'POST',
        httpStatus: 500,
        errorCode: 'PROMOTION_PAYMENT_MISMATCH',
        source: 'stripe',
        metadata: { sessionId: session?.id, purchaseId: String(current._id) },
      }).catch(() => {});
      return view(current);
    }
    if (session.payment_status === 'paid') {
      // `expired` too: a payment that completed right at the session's expiry was still taken.
      const paid = await PromotionPurchase.findOneAndUpdate(
        { _id: current._id, status: { $in: ['pending', 'expired'] } },
        {
          $set: {
            status: 'paid',
            paidAt: now,
            paymentIntentId:
              (typeof session.payment_intent === 'string'
                ? session.payment_intent
                : session.payment_intent?.id) || undefined,
          },
        },
        { new: true }
      ).lean();
      current = paid || (await PromotionPurchase.findById(current._id).lean());
    } else if (session.status === 'expired' && current.status === 'pending') {
      await PromotionPurchase.updateOne(
        { _id: current._id, status: 'pending' },
        { $set: { status: 'expired', endedAt: now } }
      );
      return view({ ...current, status: 'expired' });
    } else {
      return view(current);
    }
  }

  if (current.status === 'paid' && current.serviceId && !current.promotedUntil) {
    await promote(current, now);
    current = await PromotionPurchase.findById(current._id).lean();
  }
  // Prepaid, paid, never tied to a job: refunded after the hold (claimed first, so publishing
  // can no longer take it and two runs never refund it twice).
  if (
    current.status === 'paid' &&
    current.prepaid &&
    !current.serviceId &&
    current.paidAt <= new Date(now.getTime() - PREPAID_HOLD_MS)
  ) {
    return refundUnusedStripe(current, deps, now);
  }
  return view(current);
}

async function refundUnusedStripe(purchase, deps, now) {
  const claimed = await PromotionPurchase.findOneAndUpdate(
    { _id: purchase._id, status: 'paid', serviceId: null },
    { $set: { status: 'refunding' } },
    { new: true }
  ).lean();
  if (!claimed) return view(await PromotionPurchase.findById(purchase._id).lean());
  try {
    const stripe = await (deps.getStripeForMode || getStripeForMode)(claimed.stripeMode === 'test');
    const refund = await stripe.refunds.create(
      {
        payment_intent: claimed.paymentIntentId,
        metadata: { type: 'promotion_unused', purchaseId: String(claimed._id) },
      },
      { idempotencyKey: `jobblo-promotion-refund:${claimed._id}` }
    );
    const done = await PromotionPurchase.findOneAndUpdate(
      { _id: claimed._id, status: 'refunding' },
      { $set: { status: 'refunded', refundedAt: now, refundId: refund.id, endedAt: now } },
      { new: true }
    ).lean();
    return view(done || claimed);
  } catch (err) {
    // Back to paid: the next sweep tries again with the same idempotency key.
    await PromotionPurchase.updateOne(
      { _id: claimed._id, status: 'refunding' },
      { $set: { status: 'paid' } }
    );
    console.error(
      '[promotion] unused promotion refund failed:',
      err.code || err.type || err.message
    );
    return view({ ...claimed, status: 'paid' });
  }
}

/**
 * Stripe webhook (services/stripe/webhookDispatcher): a promotion Checkout completed or expired.
 * Only a hint: syncPromotion reads the session at Stripe itself.
 */
async function handleStripeSession(session, deps = {}) {
  const reference = session?.metadata?.reference;
  if (typeof reference !== 'string') return { handled: 'promotion_invalid_metadata' };
  try {
    const after = await syncPromotion(reference, { deps });
    return { handled: `promotion_${after.status}` };
  } catch (err) {
    if (err instanceof PromotionError && err.status === 404)
      return { handled: 'promotion_unknown' };
    throw err; // Stripe retries
  }
}

/**
 * Brings one purchase up to date with Vipps, and promotes the job once it is paid. Safe to call
 * any number of times, at once, from the return page, the webhook and the sweep. `userId`: only
 * that user's purchase (the return page). Returns the purchase's view.
 */
async function syncPromotion(reference, { userId = null, deps = {}, now = new Date() } = {}) {
  if (typeof reference !== 'string' || !/^[a-zA-Z0-9-]{8,64}$/.test(reference))
    throw fail(404, 'PROMOTION_NOT_FOUND', 'Fant ikke betalingen.');
  const purchase = await PromotionPurchase.findOne({ reference }).lean();
  if (!purchase || (userId && String(purchase.userId) !== String(userId)))
    throw fail(404, 'PROMOTION_NOT_FOUND', 'Fant ikke betalingen.');
  if (isStripe(purchase)) return syncStripePromotion(purchase, { deps, now });
  if (FINAL.includes(purchase.status)) return view(purchase);
  // Prepaid and reserved, waiting for its job to be published: nothing to read at Vipps. One
  // never used is let go after PREPAID_HOLD_MS (the reservation cancelled, no money taken).
  if (purchase.status === 'authorized' && !purchase.serviceId) {
    if (purchase.authorizedAt > new Date(now.getTime() - PREPAID_HOLD_MS)) return view(purchase);
    return releaseUnused(purchase, deps, now);
  }
  const leased =
    purchase.status === 'capturing' &&
    purchase.captureStartedAt > new Date(now.getTime() - CAPTURE_LEASE_MS);
  if (leased) return view(purchase);

  let payment;
  try {
    payment = await vipps.getPayment(reference, deps);
  } catch (err) {
    // A payment Vipps never registered (the create call failed after our record): ends unpaid.
    if (err.status === 404 && purchase.status === 'pending') {
      await endUnpaid(purchase, 'expired', 'NOT_FOUND', now);
      return view({ ...purchase, status: 'expired' });
    }
    throw fail(502, 'VIPPS_UNAVAILABLE', 'Kunne ikke sjekke betalingen hos Vipps. Prøv igjen.');
  }
  const state = payment?.state;
  if (state === 'CREATED') return view(purchase);
  if (VIPPS_FINAL_UNPAID.includes(state)) {
    await endUnpaid(purchase, 'expired', state, now);
    return view({ ...purchase, status: 'expired' });
  }
  if (state !== 'AUTHORIZED')
    throw fail(502, 'VIPPS_UNAVAILABLE', 'Kunne ikke sjekke betalingen hos Vipps. Prøv igjen.');

  // Prepaid, no job yet: only reserved. The money is taken when the job is published.
  if (purchase.status === 'pending' && !purchase.serviceId) {
    const reserved = await PromotionPurchase.findOneAndUpdate(
      { _id: purchase._id, status: 'pending', serviceId: null },
      { $set: { status: 'authorized', authorizedAt: now, vippsState: state } },
      { new: true }
    ).lean();
    return view(reserved || (await PromotionPurchase.findById(purchase._id).lean()));
  }

  // One reader captures and promotes: claim the purchase (or take over a stale claim).
  const claimed = await PromotionPurchase.findOneAndUpdate(
    {
      _id: purchase._id,
      serviceId: { $ne: null },
      $or: [
        { status: 'pending' },
        { status: 'authorized' }, // prepaid, its job published (consumePromotion)
        { status: 'capturing', captureStartedAt: { $lte: new Date(now - CAPTURE_LEASE_MS) } },
      ],
    },
    { $set: { status: 'capturing', captureStartedAt: now, vippsState: state } },
    { new: true }
  ).lean();
  if (!claimed) return view(await PromotionPurchase.findById(purchase._id).lean());

  const aggregate = payment.aggregate || {};
  const captured = Number(aggregate.capturedAmount?.value) || 0;
  const authorized = Number(aggregate.authorizedAmount?.value) || 0;
  if (captured < claimed.amountMinor) {
    // Before taking the money: the job must still be promotable, and the amount ours.
    const service = await Service.findById(claimed.serviceId).select('userId status').lean();
    const promotable =
      service &&
      String(service.userId) === String(claimed.userId) &&
      OPEN_STATUSES.includes(service.status) &&
      authorized === claimed.amountMinor &&
      captured === 0;
    if (!promotable) {
      try {
        await vipps.cancelPayment(reference, deps);
      } catch (err) {
        // Left `capturing`: the sweep tries the cancel again after the lease.
        console.error('[promotion] Vipps cancel failed:', err.message);
        return view(claimed);
      }
      await endUnpaid(claimed, 'cancelled', state, now);
      return view({ ...claimed, status: 'cancelled' });
    }
    try {
      await vipps.capturePayment(reference, claimed.amountMinor, deps);
    } catch (err) {
      // Left `capturing`: retried after the lease with the same idempotency key.
      console.error('[promotion] Vipps capture failed:', err.message);
      return view(claimed);
    }
  }

  // Paid: promoted from now (or from the end of a promotion still running) for its duration.
  // The window is fixed on the purchase first, so a retry after a crash reuses it instead of
  // extending the job a second time; `$max` makes the job update idempotent too.
  let { promotedFrom: from, promotedUntil: until } = claimed;
  if (!until) {
    const service = await Service.findById(claimed.serviceId).select('promotedUntil').lean();
    from =
      service?.promotedUntil && service.promotedUntil > now ? service.promotedUntil : new Date(now);
    until = new Date(from.getTime() + claimed.durationMinutes * 60 * 1000);
    await PromotionPurchase.updateOne(
      { _id: claimed._id, status: 'capturing' },
      { $set: { promotedFrom: from, promotedUntil: until } }
    );
  }
  await Service.updateOne(
    { _id: claimed.serviceId },
    { $set: { promoted: true }, $max: { promotedUntil: until } }
  );
  const paid = await PromotionPurchase.findOneAndUpdate(
    { _id: claimed._id, status: 'capturing' },
    {
      $set: {
        status: 'paid',
        paidAt: now,
        pspReference: payment.pspReference || undefined,
      },
    },
    { new: true }
  ).lean();
  return view(paid || (await PromotionPurchase.findById(claimed._id).lean()));
}

/**
 * POST /api/promotions/vipps/webhook (raw body, app.js): Vipps says something happened to a
 * payment. With VIPPS_WEBHOOK_SECRET set (scripts/registerVippsWebhook.js) the request must carry
 * Vipps's HMAC signature, else 401. Either way the event is only a hint about which payment to
 * read: nothing in it is trusted, the server reads the payment at Vipps itself.
 * `request`: { rawBody, headers, host, pathAndQuery }. Returns the HTTP status to answer.
 */
async function handleWebhook({ rawBody, headers = {}, host, pathAndQuery }, deps = {}) {
  const env = deps.env || process.env;
  if (
    env.VIPPS_WEBHOOK_SECRET &&
    !vipps.webhookValid(
      { rawBody, headers, host: env.VIPPS_WEBHOOK_HOST || host, pathAndQuery },
      env.VIPPS_WEBHOOK_SECRET
    )
  )
    return 401;
  let body;
  try {
    body = JSON.parse(Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody));
  } catch {
    return 400;
  }
  const reference = body?.reference;
  if (typeof reference !== 'string' || !/^jobblo-promo-[a-zA-Z0-9-]{8,64}$/.test(reference))
    return 200; // not ours: acknowledged, nothing to do
  try {
    await syncPromotion(reference, { deps });
  } catch (err) {
    if (err instanceof PromotionError && err.status === 404) return 200;
    console.error('[promotion] webhook sync failed:', err.message);
    return 500; // Vipps retries
  }
  return 200;
}

/**
 * Scheduler: open purchases nobody came back for (closed tab, missed webhook), and captures
 * that stopped half-way. Read at Vipps one by one.
 */
async function sweepOpenPromotions({ now = new Date(), deps = {}, limit = 50 } = {}) {
  const open = await PromotionPurchase.find({
    $or: [
      { status: 'pending', createdAt: { $lte: new Date(now - 60 * 1000) } },
      // Stripe: paid for a job but not promoted yet (a crash in between), and prepaid never used.
      { provider: 'stripe', status: 'paid', serviceId: { $ne: null }, promotedUntil: null },
      {
        provider: 'stripe',
        status: 'paid',
        serviceId: null,
        paidAt: { $lte: new Date(now - PREPAID_HOLD_MS) },
      },
      { status: 'capturing', captureStartedAt: { $lte: new Date(now - CAPTURE_LEASE_MS) } },
      // Prepaid: tied to its published job but not taken yet, or never used.
      { status: 'authorized', serviceId: { $ne: null } },
      {
        status: 'authorized',
        serviceId: null,
        authorizedAt: { $lte: new Date(now - PREPAID_HOLD_MS) },
      },
    ],
  })
    .sort({ createdAt: 1 })
    .limit(limit)
    .select('reference')
    .lean();
  let settled = 0;
  for (const { reference } of open) {
    try {
      const after = await syncPromotion(reference, { deps, now });
      if ([...FINAL, 'refunded'].includes(after.status)) settled += 1;
    } catch (err) {
      console.error('[promotion] sweep failed for one payment:', err.message);
    }
  }
  return { checked: open.length, settled };
}

/** Scheduler: a paid promotion that ran out loses «Sponset». A hand-set mark (no end) stays. */
async function expirePromotedMarks(now = new Date()) {
  const res = await Service.updateMany(
    { promoted: true, promotedUntil: { $ne: null, $lte: now } },
    { $set: { promoted: false } }
  );
  return { expired: res.modifiedCount || 0 };
}

module.exports = {
  promotionConfig,
  createPromotion,
  consumePromotion,
  syncPromotion,
  handleWebhook,
  handleStripeSession,
  sweepOpenPromotions,
  expirePromotedMarks,
  isPromoted,
  PromotionError,
  OPEN_STATUSES,
  CAPTURE_LEASE_MS,
  PREPAID_HOLD_MS,
};
