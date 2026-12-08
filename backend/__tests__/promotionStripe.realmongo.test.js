/**
 * Promotion paid with Stripe (client decision 2026-12-07: like «Haster», charged at once),
 * against a REAL MongoDB and a FAKE Stripe: only a Checkout session the server itself reads as
 * paid promotes the job, once; an expired one never does; a prepaid one («Nesten ferdig») is
 * tied to its job when published, or refunded once after 24 h; the webhook only points at a
 * purchase. Opt-in:
 *   SAFEPAY_REAL_MONGO_URI=mongodb://127.0.0.1:27017/jobblo-promotion-test npx jest promotionStripe
 */
const state = { ready: true };
const fakeStripe = {
  sessions: new Map(),
  created: [],
  refunds: [],
  failRefund: false,
};
jest.mock('../config/stripe', () => ({
  ...jest.requireActual('../config/stripe'),
  getStripeConfiguration: async () => ({ testMode: true, mode: 'test', keyModeValid: state.ready }),
  getStripeForMode: async () => ({
    checkout: {
      sessions: {
        create: async (params, opts) => {
          const id = `cs_test_${fakeStripe.sessions.size + 1}`;
          fakeStripe.created.push({ params, opts });
          const session = {
            id,
            url: `https://checkout.stripe.test/${id}`,
            status: 'open',
            payment_status: 'unpaid',
            mode: params.mode,
            amount_total: params.line_items[0].price_data.unit_amount,
            currency: params.line_items[0].price_data.currency,
            livemode: false,
            metadata: params.metadata,
            payment_intent: `pi_${id}`,
          };
          fakeStripe.sessions.set(id, session);
          return session;
        },
        retrieve: async (id) => ({ ...fakeStripe.sessions.get(id) }),
      },
    },
    refunds: {
      create: async (params, opts) => {
        if (fakeStripe.failRefund)
          throw Object.assign(new Error('try again'), { code: 'api_error' });
        fakeStripe.refunds.push({ params, opts });
        return { id: `re_${fakeStripe.refunds.length}` };
      },
    },
  }),
}));
jest.mock('../services/stripe/customers', () => ({
  resolveStripeCustomer: async () => 'cus_test',
}));
jest.mock('../utils/errorLogger', () => ({ logApplicationError: jest.fn(async () => {}) }));
jest.mock('../middleware/auth', () => {
  const actual = jest.requireActual('../middleware/auth');
  return {
    ...actual,
    authenticate: (req, res, next) => {
      if (!req.headers['x-user']) return res.status(401).json({ error: 'Unauthorized' });
      req.user = { _id: req.headers['x-user'], id: req.headers['x-user'], role: 'user' };
      next();
    },
  };
});

const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const Service = require('../models/Service');
const PromotionPurchase = require('../models/PromotionPurchase');
const promotion = require('../services/promotion/promotion');
const { logApplicationError } = require('../utils/errorLogger');

const uri = process.env.SAFEPAY_REAL_MONGO_URI;
jest.setTimeout(30_000);
const run =
  uri && /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[\w-]+-test(\?.*)?$/.test(uri)
    ? describe
    : describe.skip;

const app = express();
app.use(express.json());
app.use('/api/promotions', require('../routes/promotion'));

const id = () => new mongoose.Types.ObjectId().toString();
const KARI = id();
const OLA = id();
const as = (user) => ({ 'x-user': user });
let serviceId;
const start = (user = KARI, body = { serviceId }) =>
  request(app).post('/api/promotions').set(as(user)).send(body);
const refresh = (reference, user = KARI) =>
  request(app).post(`/api/promotions/${reference}/refresh`).set(as(user));
const sessionOf = async (reference) =>
  fakeStripe.sessions.get(
    (await PromotionPurchase.findOne({ reference }).lean()).checkoutSessionId
  );
const pay = async (reference) => {
  const s = await sessionOf(reference);
  s.status = 'complete';
  s.payment_status = 'paid';
  return s;
};

run('promotion with Stripe (real MongoDB, fake Stripe)', () => {
  beforeAll(async () => {
    await mongoose.connect(uri, { dbName: 'jobblo-test-promotion-stripe' });
    await Promise.all([Service.init(), PromotionPurchase.init()]);
  });
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  beforeEach(async () => {
    state.ready = true;
    fakeStripe.sessions.clear();
    fakeStripe.created.length = 0;
    fakeStripe.refunds.length = 0;
    fakeStripe.failRefund = false;
    logApplicationError.mockClear();
    await Promise.all([Service.deleteMany({}), PromotionPurchase.deleteMany({})]);
    const service = await Service.create({
      userId: KARI,
      title: 'Male stue',
      price: 3000,
      status: 'open',
      categories: ['Maling'],
      location: { type: 'Point', coordinates: [10.75, 59.91], city: 'Oslo' },
    });
    serviceId = String(service._id);
  });

  it('config: on with Stripe ready, off without; price 15 kr, 24 h', async () => {
    expect((await request(app).get('/api/promotions/config')).body).toEqual({
      enabled: true,
      priceNok: 15,
      durationMinutes: 1440,
    });
    state.ready = false;
    expect((await request(app).get('/api/promotions/config')).body.enabled).toBe(false);
    const res = await start();
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('PROMOTION_UNAVAILABLE');
    expect(fakeStripe.created).toEqual([]);
  });

  it('only the owner of an open job can start; bad input is refused', async () => {
    expect((await request(app).post('/api/promotions').send({ serviceId })).status).toBe(401);
    expect((await start(OLA)).status).toBe(403);
    expect((await start(KARI, { serviceId: 'nope' })).status).toBe(400);
    expect((await start(KARI, { serviceId: { $ne: null } })).status).toBe(400);
    expect((await start(KARI, { serviceId: id() })).status).toBe(404);
    await Service.updateOne({ _id: serviceId }, { $set: { status: 'completed' } });
    expect((await start()).body.code).toBe('SERVICE_CLOSED');
    expect(await PromotionPurchase.countDocuments()).toBe(0);
  });

  it('a Stripe Checkout of 15 kr, back to the job page (or the edit form); Vipps left to Stripe', async () => {
    const res = await start().expect(201);
    const { reference, redirectUrl } = res.body;
    expect(redirectUrl).toMatch(/^https:\/\/checkout\.stripe\.test\/cs_test_/);
    const [{ params, opts }] = fakeStripe.created;
    expect(params).toMatchObject({
      mode: 'payment',
      customer: 'cus_test',
      line_items: [{ quantity: 1, price_data: { currency: 'nok', unit_amount: 1500 } }],
      metadata: { type: 'promotion', reference, serviceId },
    });
    expect(params.success_url).toMatch(new RegExp(`/jobs/${serviceId}\\?promotion=${reference}$`));
    expect(params.cancel_url).toBe(params.success_url);
    // No method list: Stripe shows what the Dashboard has on (Vipps once Stripe enables it).
    expect(params).not.toHaveProperty('payment_method_types');
    expect(opts.idempotencyKey).toMatch(/^jobblo-promotion:/);
    const purchase = await PromotionPurchase.findOne({ reference }).lean();
    expect(purchase).toMatchObject({ provider: 'stripe', stripeMode: 'test', status: 'pending' });

    await refresh(reference); // still open
    (await sessionOf(reference)).status = 'expired';
    await refresh(reference);
    const edit = (await start(KARI, { serviceId, returnTo: 'edit' }).expect(201)).body;
    expect(fakeStripe.created[1].params.success_url).toMatch(
      new RegExp(`/Publish-job/${serviceId}\\?promotion=${edit.reference}$`)
    );
  });

  it('paid: the job is promoted for 24 h, once, also when read at once', async () => {
    const { reference } = (await start().expect(201)).body;
    expect((await refresh(reference)).body.status).toBe('pending');
    expect((await refresh(reference, OLA)).status).toBe(404);
    expect((await Service.findById(serviceId).lean()).promoted).toBe(false);

    await pay(reference);
    const results = await Promise.all([refresh(reference), refresh(reference), refresh(reference)]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    const purchase = await PromotionPurchase.findOne({ reference }).lean();
    expect(purchase).toMatchObject({
      status: 'paid',
      paymentIntentId: expect.stringMatching(/^pi_/),
    });
    const job = await Service.findById(serviceId).lean();
    expect(job.promoted).toBe(true);
    expect(new Date(job.promotedUntil).getTime()).toBe(new Date(purchase.promotedUntil).getTime());
    const hours = (new Date(job.promotedUntil) - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThanOrEqual(24);
    expect((await start()).body.code).toBe('ALREADY_PROMOTED');
  });

  it('a second start while one is waiting gives back the same Checkout', async () => {
    const first = (await start().expect(201)).body;
    const again = (await start().expect(201)).body;
    expect(again).toMatchObject({ reference: first.reference, redirectUrl: first.redirectUrl });
    expect(fakeStripe.created).toHaveLength(1);
  });

  it('an expired Checkout never promotes, and a new one can start', async () => {
    const { reference } = (await start().expect(201)).body;
    (await sessionOf(reference)).status = 'expired';
    expect((await refresh(reference)).body.status).toBe('expired');
    expect((await Service.findById(serviceId).lean()).promoted).toBe(false);
    expect((await start().expect(201)).body.reference).not.toBe(reference);
  });

  it('the webhook only points at the purchase; the server reads the session itself', async () => {
    const { reference } = (await start().expect(201)).body;
    // A forged "paid" event: the session at Stripe is still unpaid.
    const forged = { ...(await sessionOf(reference)), payment_status: 'paid', status: 'complete' };
    await promotion.handleStripeSession(forged);
    expect((await Service.findById(serviceId).lean()).promoted).toBe(false);
    expect(await promotion.handleStripeSession({ metadata: {} })).toEqual({
      handled: 'promotion_invalid_metadata',
    });
    expect(
      await promotion.handleStripeSession({ metadata: { reference: 'jobblo-promo-unknown-1' } })
    ).toEqual({ handled: 'promotion_unknown' });
    await promotion.handleStripeSession(await pay(reference));
    expect((await Service.findById(serviceId).lean()).promoted).toBe(true);
  });

  it('a session that does not match its purchase never pays it, and raises an incident', async () => {
    const { reference } = (await start().expect(201)).body;
    const s = await pay(reference);
    s.amount_total = 100; // not what we asked for
    expect((await refresh(reference)).body.status).toBe('pending');
    expect((await Service.findById(serviceId).lean()).promoted).toBe(false);
    expect(logApplicationError).toHaveBeenCalledWith(
      expect.objectContaining({ errorCode: 'PROMOTION_PAYMENT_MISMATCH' })
    );
  });

  it('a crash between "paid" and promoting is finished by the sweep, once', async () => {
    const { reference } = (await start().expect(201)).body;
    await pay(reference);
    // As if the process died right after recording the payment.
    await PromotionPurchase.updateOne(
      { reference },
      { $set: { status: 'paid', paidAt: new Date() } }
    );
    expect((await Service.findById(serviceId).lean()).promoted).toBe(false);
    await promotion.sweepOpenPromotions();
    const first = (await Service.findById(serviceId).lean()).promotedUntil;
    expect(first).toBeTruthy();
    await promotion.sweepOpenPromotions();
    expect((await Service.findById(serviceId).lean()).promotedUntil).toEqual(first);
  });

  describe('prepaid on «Nesten ferdig» (before the job exists)', () => {
    const startPrepaid = (user = KARI) =>
      request(app).post('/api/promotions').set(as(user)).send({});
    const buy = async () => {
      const { reference } = (await startPrepaid().expect(201)).body;
      expect(fakeStripe.created.at(-1).params.success_url).toMatch(
        new RegExp(`/Publish-job\\?promotion=${reference}$`)
      );
      await pay(reference);
      expect((await refresh(reference)).body).toMatchObject({ status: 'paid', prepaid: true });
      return reference;
    };

    it('paid at once; asking again gives the same purchase, no second charge', async () => {
      const reference = await buy();
      expect((await startPrepaid().expect(201)).body).toMatchObject({
        alreadyPaid: true,
        reference,
      });
      expect(fakeStripe.created).toHaveLength(1);
    });

    it('publishing ties it to the new job and promotes it; never twice, never another user', async () => {
      const reference = await buy();
      expect(await promotion.consumePromotion({ userId: OLA, reference, serviceId })).toEqual({
        used: false,
      });
      const used = await promotion.consumePromotion({ userId: KARI, reference, serviceId });
      expect(used).toMatchObject({ used: true, status: 'paid' });
      const job = await Service.findById(serviceId).lean();
      expect(job.promoted).toBe(true);
      expect(new Date(job.promotedUntil).getTime()).toBe(new Date(used.promotedUntil).getTime());
      expect((await promotion.consumePromotion({ userId: KARI, reference, serviceId })).used).toBe(
        false
      );
      // Used: a new prepaid start is a new purchase. And never refunded.
      expect((await startPrepaid().expect(201)).body.alreadyPaid).toBeUndefined();
      const dayLater = new Date(Date.now() + promotion.PREPAID_HOLD_MS + 1000);
      await promotion.sweepOpenPromotions({ now: dayLater });
      expect(fakeStripe.refunds).toHaveLength(0);
    });

    it('never published: refunded once after 24 h, and can no longer be used', async () => {
      const reference = await buy();
      await promotion.sweepOpenPromotions();
      expect(fakeStripe.refunds).toHaveLength(0);
      const dayLater = new Date(Date.now() + promotion.PREPAID_HOLD_MS + 1000);
      await Promise.all([
        promotion.sweepOpenPromotions({ now: dayLater }),
        promotion.sweepOpenPromotions({ now: dayLater }),
      ]);
      expect(fakeStripe.refunds).toHaveLength(1);
      expect(fakeStripe.refunds[0].params.payment_intent).toMatch(/^pi_/);
      expect(fakeStripe.refunds[0].opts.idempotencyKey).toMatch(/^jobblo-promotion-refund:/);
      expect((await PromotionPurchase.findOne({ reference }).lean()).status).toBe('refunded');
      expect((await promotion.consumePromotion({ userId: KARI, reference, serviceId })).used).toBe(
        false
      );
    });

    it('a refund Stripe refuses goes back to paid and is retried later', async () => {
      const reference = await buy();
      const dayLater = new Date(Date.now() + promotion.PREPAID_HOLD_MS + 1000);
      fakeStripe.failRefund = true;
      jest.spyOn(console, 'error').mockImplementation(() => {});
      await promotion.sweepOpenPromotions({ now: dayLater });
      expect((await PromotionPurchase.findOne({ reference }).lean()).status).toBe('paid');
      fakeStripe.failRefund = false;
      await promotion.sweepOpenPromotions({ now: dayLater });
      expect((await PromotionPurchase.findOne({ reference }).lean()).status).toBe('refunded');
      expect(fakeStripe.refunds).toHaveLength(1);
    });
  });
});
