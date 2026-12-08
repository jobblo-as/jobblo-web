/**
 * Scan3 A-2: `unmatched`, `refund` and `charge_refund` Stripe incidents had no admin action and
 * stayed in review for good, and an unmatched paid checkout blocked that order's checkout
 * (payment_review_required) for ever. «Marker som kontrollert» closes them; an unmatched payment
 * only once Stripe shows it refunded. Against a REAL MongoDB with a fake Stripe. Opt-in:
 *   SAFEPAY_REAL_MONGO_URI=mongodb://127.0.0.1:27017/jobblo-incident-review-test npx jest stripeIncidentReview
 */
const fake = {};
jest.mock('../config/stripe', () => ({
  ...jest.requireActual('../config/stripe'),
  getStripeConfiguration: async () => ({ testMode: true, mode: 'test', keyModeValid: true }),
  getStripeForMode: async () => fake.stripe,
}));
jest.mock('../services/stripe/webhookReadiness', () => ({
  getStripeWebhookReadiness: async () => ({ ready: true }),
}));

const mongoose = require('mongoose');
const Order = require('../models/Order');
const Service = require('../models/Service');
const StripePaymentIncident = require('../models/StripePaymentIncident');
const { markReviewed } = require('../controllers/admin/stripePaymentIncidentController');
const { createSafePaySession } = require('../controllers/SafePayCheckoutController');

const uri = process.env.SAFEPAY_REAL_MONGO_URI;
jest.setTimeout(30_000);
const run =
  uri && /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[\w-]+-test(\?.*)?$/.test(uri)
    ? describe
    : describe.skip;

const id = () => new mongoose.Types.ObjectId();
function fakeRes() {
  const res = { statusCode: 200, body: null };
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (body) => {
    res.body = body;
    return res;
  };
  return res;
}
const call = async (handler, req) => {
  const res = fakeRes();
  await handler({ headers: {}, params: {}, body: {}, get: () => 'jest', ...req }, res);
  return res;
};
/** A PaymentIntent as Stripe returns it with latest_charge expanded. */
const intent = (status, refunded = 0) => ({
  id: 'pi_unmatched',
  status,
  latest_charge: { id: 'ch_1', amount: 51500, amount_captured: 51500, amount_refunded: refunded },
});

run('scan3 A-2: Stripe incidents without an action can be closed', () => {
  const admin = { _id: id() };
  let order;
  let retrieveCalls;

  beforeAll(async () => {
    await mongoose.connect(uri, { dbName: 'jobblo-test-incident-review' });
  });
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  beforeEach(async () => {
    await Promise.all([Order, Service, StripePaymentIncident].map((m) => m.deleteMany({})));
    retrieveCalls = [];
    fake.stripe = {
      paymentIntents: {
        retrieve: async (...args) => {
          retrieveCalls.push(args);
          return fake.intent;
        },
      },
    };
    const service = await Service.collection.insertOne({ title: 'Maling', price: 500 });
    order = await Order.create({
      serviceId: service.insertedId,
      customerId: id(), // no such user: a checkout that gets past the review gate ends in 404
      providerId: id(),
      status: 'awaiting_payment',
      agreedPrice: 500,
      checkoutSessionId: 'cs_unmatched',
    });
  });

  const unmatched = (over = {}) =>
    StripePaymentIncident.create({
      eventId: `evt_${id()}`,
      eventType: 'checkout.session.completed',
      kind: 'unmatched',
      orderId: order._id,
      checkoutSessionId: 'cs_unmatched',
      paymentIntentId: 'pi_unmatched',
      livemode: false,
      amount: 51500,
      ...over,
    });
  const review = (incident, note = 'Refundert i Stripe, kunden betaler på nytt') =>
    call(markReviewed, { params: { id: String(incident._id) }, body: { note }, user: admin });
  const checkout = () =>
    call(createSafePaySession, { body: { orderId: String(order._id) }, userId: order.customerId });

  it('refuses while the money is still taken; once refunded it closes and checkout opens', async () => {
    const incident = await unmatched();
    expect((await checkout()).body).toMatchObject({ code: 'payment_review_required' });

    fake.intent = intent('succeeded');
    const held = await review(incident);
    expect(held.statusCode).toBe(409);
    expect(held.body.code).toBe('unmatched_payment_still_held');
    fake.intent = intent('succeeded', 20000); // a part refund still leaves money taken
    expect((await review(incident)).body.code).toBe('unmatched_payment_still_held');
    fake.intent = intent('processing');
    expect((await review(incident)).body.code).toBe('unmatched_payment_still_held');
    expect((await StripePaymentIncident.findById(incident._id)).status).toBe('manual_review');
    // Platform order: looked up on the platform account (no stripeAccount option).
    expect(retrieveCalls[0]).toEqual(['pi_unmatched', { expand: ['latest_charge'] }, {}]);

    fake.intent = intent('succeeded', 51500);
    const ok = await review(incident);
    expect(ok.statusCode).toBe(200);
    const closed = await StripePaymentIncident.findById(incident._id).lean();
    expect(closed).toMatchObject({
      status: 'reconciled',
      reviewNote: 'Refundert i Stripe, kunden betaler på nytt',
    });
    expect(String(closed.reviewedBy)).toBe(String(admin._id));
    // The gate is gone: checkout now reaches the (missing) customer lookup.
    expect((await checkout()).statusCode).toBe(404);

    expect((await review(incident)).body.code).toBe('incident_already_reconciled');
  });

  it('a payment that never went through closes without a refund; a direct order is looked up on its account', async () => {
    await Order.updateOne(
      { _id: order._id },
      { $set: { chargeModel: 'direct', chargeAccountId: 'acct_direct_1' } }
    );
    const incident = await unmatched();
    fake.intent = intent('canceled');
    expect((await review(incident)).statusCode).toBe(200);
    expect(retrieveCalls[0][2]).toEqual({ stripeAccount: 'acct_direct_1' });
  });

  it('refund / charge_refund close with a note and no Stripe call; other kinds and bad input are refused', async () => {
    const refund = await unmatched({ kind: 'refund', eventType: 'charge.refunded' });
    expect((await review(refund, 'kort')).statusCode).toBe(400);
    expect((await review(refund)).statusCode).toBe(200);
    const chargeRefund = await unmatched({ kind: 'charge_refund', eventType: 'refund.updated' });
    expect((await review(chargeRefund)).statusCode).toBe(200);
    expect(retrieveCalls).toHaveLength(0);

    // Chargebacks and duplicates keep their own money actions.
    const chargeback = await unmatched({
      kind: 'charge_dispute',
      eventType: 'charge.dispute.created',
    });
    expect((await review(chargeback)).body.code).toBe('incident_has_own_action');
    const duplicate = await unmatched({ kind: 'duplicate_payment' });
    expect((await review(duplicate)).body.code).toBe('incident_has_own_action');

    expect(
      (await call(markReviewed, { params: { id: 'x' }, body: {}, user: admin })).statusCode
    ).toBe(400);
    expect(
      (
        await call(markReviewed, {
          params: { id: String(id()) },
          body: { note: 'Kontrollert i Stripe' },
          user: admin,
        })
      ).statusCode
    ).toBe(404);
  });

  it('Stripe down: 503 and the incident stays in review', async () => {
    const incident = await unmatched();
    fake.stripe.paymentIntents.retrieve = async () => {
      throw Object.assign(new Error('down'), { code: 'api_connection_error' });
    };
    const res = await review(incident);
    expect(res.statusCode).toBe(503);
    expect((await StripePaymentIncident.findById(incident._id)).status).toBe('manual_review');
  });

  it('two admins at once: only one closes it', async () => {
    const incident = await unmatched({ kind: 'refund', eventType: 'charge.refunded' });
    const results = await Promise.all([review(incident), review(incident)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  });
});
