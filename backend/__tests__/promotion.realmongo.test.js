/**
 * Promotions bought with Vipps ePayment BEFORE the switch to Stripe (client decision 2026-12-07;
 * new purchases: promotionStripe.realmongo.test.js). Purchases already in the database must still
 * settle: against a REAL MongoDB and a FAKE Vipps ePayment API, only a payment the server reads as
 * AUTHORIZED and captures promotes the job, once; cancelled or expired payments never do; a job
 * closed meanwhile gets its authorization cancelled; a stopped capture is finished by the sweep;
 * a prepaid reservation is taken on publishing or let go; the mark runs out. Opt-in:
 *   SAFEPAY_REAL_MONGO_URI=mongodb://127.0.0.1:27017/jobblo-promotion-test npx jest promotion
 */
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
const vipps = require('../services/promotion/vipps');

const uri = process.env.SAFEPAY_REAL_MONGO_URI;
jest.setTimeout(30_000);
const run =
  uri && /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[\w-]+-test(\?.*)?$/.test(uri)
    ? describe
    : describe.skip;

// As app.js: the webhook with its raw body (the HMAC covers the bytes), before express.json().
const app = express();
app.post(
  '/api/promotions/vipps/webhook',
  express.raw({ type: 'application/json' }),
  ...require('../routes/promotion').vippsWebhook
);
app.use(express.json());
app.use('/api/promotions', require('../routes/promotion'));
const crypto = require('crypto');

const id = () => new mongoose.Types.ObjectId().toString();
const KARI = id();
const OLA = id();
const as = (user) => ({ 'x-user': user });
const ENV = {
  PROMOTION_VIPPS_ENABLED: 'true',
  VIPPS_EPAYMENT_CLIENT_ID: 'test-client',
  VIPPS_EPAYMENT_CLIENT_SECRET: 'test-secret',
  VIPPS_EPAYMENT_SUB_KEY: 'test-sub-key',
  VIPPS_EPAYMENT_MSN: '123456',
};

// ── A fake Vipps ePayment API (fetch), only what the promotion calls ────────────────────────
const fake = { payments: new Map(), calls: [], failCapture: false };
const nok = (value) => ({ currency: 'NOK', value });
const fakeFetch = jest.fn(async (url, init) => {
  const path = new URL(url).pathname;
  const reply = (status, data) => ({ ok: status < 300, status, json: async () => data });
  fake.calls.push(`${init.method} ${path}`);
  if (path === '/accesstoken/get') {
    if (init.headers.client_secret !== 'test-secret') return reply(401, {});
    return reply(200, { access_token: 'token-1', expires_in: '3600' });
  }
  expect(init.headers.Authorization).toBe('Bearer token-1');
  expect(init.headers['Merchant-Serial-Number']).toBe('123456');
  if (path === '/webhooks/v1/webhooks' && init.method === 'POST') {
    fake.webhook = JSON.parse(init.body);
    return reply(201, { id: 'wh-1', secret: 'whsec-test' });
  }
  if (path === '/epayment/v1/payments' && init.method === 'POST') {
    const body = JSON.parse(init.body);
    expect(init.headers['Idempotency-Key']).toBe(body.reference);
    fake.payments.set(body.reference, {
      body,
      state: 'CREATED',
      aggregate: {
        authorizedAmount: nok(0),
        capturedAmount: nok(0),
        cancelledAmount: nok(0),
      },
    });
    return reply(201, {
      reference: body.reference,
      redirectUrl: `https://pay.vipps.test/${body.reference}`,
    });
  }
  const [, reference, action] =
    path.match(/^\/epayment\/v1\/payments\/([^/]+)(?:\/(capture|cancel))?$/) || [];
  const payment = fake.payments.get(reference);
  if (!payment) return reply(404, { title: 'Not found' });
  if (!action)
    return reply(200, {
      reference,
      state: payment.state,
      aggregate: payment.aggregate,
      pspReference: 'psp-1',
    });
  if (action === 'capture') {
    if (fake.failCapture) return reply(503, { title: 'Try again' });
    // Idempotent per key, as Vipps: a repeat does not capture twice.
    payment.aggregate.capturedAmount = nok(JSON.parse(init.body).modificationAmount.value);
    return reply(200, { aggregate: payment.aggregate });
  }
  payment.aggregate.cancelledAmount = payment.aggregate.authorizedAmount;
  return reply(200, { aggregate: payment.aggregate });
});
const authorize = (reference, amount = 1500) => {
  const p = fake.payments.get(reference);
  p.state = 'AUTHORIZED';
  p.aggregate.authorizedAmount = nok(amount);
};
const count = (call) => fake.calls.filter((c) => c.includes(call)).length;

let serviceId;
let seq = 0;
/** A Vipps purchase made before the switch (no `provider`), and its payment at the fake Vipps. */
const legacy = async ({ user = KARI, job = serviceId, prepaid = false } = {}) => {
  seq += 1;
  const reference = `jobblo-promo-legacy-${String(seq).padStart(8, '0')}`;
  await PromotionPurchase.collection.insertOne({
    userId: new mongoose.Types.ObjectId(user),
    serviceId: job ? new mongoose.Types.ObjectId(job) : null,
    prepaid,
    reference,
    vippsMode: 'test',
    amountMinor: 1500,
    currency: 'NOK',
    durationMinutes: 1440,
    status: 'pending',
    redirectUrl: `https://pay.vipps.test/${reference}`,
    createdAt: new Date(Date.now() - 2 * 60 * 1000),
    updatedAt: new Date(),
  });
  fake.payments.set(reference, {
    body: { reference },
    state: 'CREATED',
    aggregate: { authorizedAmount: nok(0), capturedAmount: nok(0), cancelledAmount: nok(0) },
  });
  return { reference };
};
const refresh = (reference, user = KARI) =>
  request(app).post(`/api/promotions/${reference}/refresh`).set(as(user));

run('promotion: older Vipps purchases still settle (real MongoDB, fake Vipps)', () => {
  const realFetch = global.fetch;
  const savedEnv = {};
  beforeAll(async () => {
    await mongoose.connect(uri, { dbName: 'jobblo-test-promotion' });
    await Promise.all([Service.init(), PromotionPurchase.init()]);
  });
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  beforeEach(async () => {
    for (const [k, v] of Object.entries(ENV)) {
      savedEnv[k] = process.env[k];
      process.env[k] = v;
    }
    delete process.env.VIPPS_EPAYMENT_BASE_URL;
    global.fetch = fakeFetch;
    vipps.resetToken();
    fake.payments.clear();
    fake.calls.length = 0;
    fake.failCapture = false;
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
  afterEach(() => {
    global.fetch = realFetch;
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('a paid payment promotes the job for 24 h, captured once, also when read at once', async () => {
    const { reference } = await legacy();

    // Not approved yet: nothing happens.
    expect((await refresh(reference)).body.status).toBe('pending');
    expect((await Service.findById(serviceId).lean()).promoted).toBe(false);
    // Somebody else cannot read it.
    expect((await refresh(reference, OLA)).status).toBe(404);

    authorize(reference);
    const results = await Promise.all([refresh(reference), refresh(reference), refresh(reference)]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    const final = (await refresh(reference)).body;
    expect(final.status).toBe('paid');
    expect(count('/capture')).toBe(1);
    const job = await Service.findById(serviceId).lean();
    expect(job.promoted).toBe(true);
    const hours = (new Date(job.promotedUntil) - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThanOrEqual(24);
  });

  it('cancelled or expired at Vipps: never promoted', async () => {
    const { reference } = await legacy();
    fake.payments.get(reference).state = 'ABORTED';
    expect((await refresh(reference)).body.status).toBe('expired');
    expect((await Service.findById(serviceId).lean()).promoted).toBe(false);
  });

  it('a job closed before the capture: the authorization is cancelled, no money taken', async () => {
    const { reference } = await legacy();
    authorize(reference);
    await Service.updateOne({ _id: serviceId }, { $set: { status: 'cancelled' } });
    expect((await refresh(reference)).body.status).toBe('cancelled');
    expect(count('/capture')).toBe(0);
    expect(count('/cancel')).toBe(1);
    expect((await Service.findById(serviceId).lean()).promoted).toBe(false);
  });

  it('a capture that failed is finished by the sweep after the lease, once', async () => {
    const { reference } = await legacy();
    authorize(reference);
    fake.failCapture = true;
    expect((await refresh(reference)).body.status).toBe('capturing');
    expect((await Service.findById(serviceId).lean()).promoted).toBe(false);

    fake.failCapture = false;
    // Inside the lease nothing is retried.
    expect((await promotion.sweepOpenPromotions()).settled).toBe(0);
    const later = new Date(Date.now() + promotion.CAPTURE_LEASE_MS + 1000);
    expect(await promotion.sweepOpenPromotions({ now: later })).toEqual({ checked: 1, settled: 1 });
    expect((await PromotionPurchase.findOne({ reference }).lean()).status).toBe('paid');
    expect((await Service.findById(serviceId).lean()).promoted).toBe(true);
  });

  it('a retry after a crash between promoting and "paid" does not extend the job twice', async () => {
    const { reference } = await legacy();
    authorize(reference);
    await refresh(reference);
    const first = (await Service.findById(serviceId).lean()).promotedUntil;
    // As if the process died right after promoting: the purchase is still "capturing".
    await PromotionPurchase.updateOne(
      { reference },
      { $set: { status: 'capturing', captureStartedAt: new Date(0) } }
    );
    await promotion.syncPromotion(reference);
    expect((await Service.findById(serviceId).lean()).promotedUntil).toEqual(first);
    expect(count('/capture')).toBe(1);
  });

  it('the webhook only points at a payment; anything else is acknowledged', async () => {
    const { reference } = await legacy();
    authorize(reference);
    const hook = (body) => request(app).post('/api/promotions/vipps/webhook').send(body);
    await hook({ reference: 'something-else-1234' }).expect(200);
    await hook({ reference: { $ne: null } }).expect(200);
    await hook({}).expect(200);
    await hook({ reference: 'jobblo-promo-00000000-unknown' }).expect(200);
    expect((await Service.findById(serviceId).lean()).promoted).toBe(false);
    await hook({ reference, name: 'AUTHORIZED' }).expect(200);
    expect((await Service.findById(serviceId).lean()).promoted).toBe(true);
  });

  describe('webhook signature (VIPPS_WEBHOOK_SECRET set)', () => {
    const SECRET = 'whsec-test';
    const PATH = '/api/promotions/vipps/webhook';
    // Signed as the Webhooks API docs describe: content hash, then HMAC over
    // "POST\n<path>\n<date>;<host>;<hash>" with the secret.
    const signed = (body, { secret = SECRET, host, tamper } = {}) => {
      const raw = JSON.stringify(body);
      const date = new Date().toUTCString();
      const hash = crypto.createHash('sha256').update(raw).digest('base64');
      const signature = crypto
        .createHmac('sha256', secret)
        .update(['POST', PATH, `${date};${host};${hash}`].join('\n'))
        .digest('base64');
      return request(app)
        .post(PATH)
        .set('Content-Type', 'application/json')
        .set('Host', host)
        .set('x-ms-date', date)
        .set('x-ms-content-sha256', hash)
        .set(
          'Authorization',
          `HMAC-SHA256 SignedHeaders=x-ms-date;host;x-ms-content-sha256&Signature=${signature}`
        )
        .send(tamper ? JSON.stringify({ ...body, ...tamper }) : raw);
    };
    let host;
    beforeEach(() => {
      process.env.VIPPS_WEBHOOK_SECRET = SECRET;
      host = undefined;
    });
    afterEach(() => {
      delete process.env.VIPPS_WEBHOOK_SECRET;
      delete process.env.VIPPS_WEBHOOK_HOST;
    });

    it('only a request signed by Vipps is read; unsigned, wrong secret or changed body: 401', async () => {
      const { reference } = await legacy();
      authorize(reference);
      // The Host the request carries (supertest's own changes per request, so it is set here).
      const probe = await request(app).post(PATH).send({ reference });
      expect(probe.status).toBe(401); // unsigned
      host = 'webhook.jobblo.test';
      await signed({ reference }, { host, secret: 'wrong' }).expect(401);
      await signed(
        { reference },
        { host, tamper: { reference: 'jobblo-promo-other-0001' } }
      ).expect(401);
      expect((await Service.findById(serviceId).lean()).promoted).toBe(false);
      await signed({ reference }, { host }).expect(200);
      expect((await Service.findById(serviceId).lean()).promoted).toBe(true);
    });

    it('VIPPS_WEBHOOK_HOST: the host Vipps signed, when a proxy changes the Host header', async () => {
      const { reference } = await legacy();
      authorize(reference);
      process.env.VIPPS_WEBHOOK_HOST = 'api.jobblo.example';
      await signed({ reference }, { host: 'api.jobblo.example' }).expect(200);
      expect((await Service.findById(serviceId).lean()).promoted).toBe(true);
    });

    it('registering sends the URL and the ePayment events, and returns the secret once', async () => {
      const created = await vipps.registerWebhook('https://api.jobblo.example' + PATH);
      expect(created).toEqual({ id: 'wh-1', secret: 'whsec-test' });
      expect(fake.webhook).toEqual({
        url: 'https://api.jobblo.example' + PATH,
        events: vipps.WEBHOOK_EVENTS,
      });
      expect(vipps.WEBHOOK_EVENTS).toContain('epayments.payment.authorized.v1');
    });
  });

  it('a promotion that ran out ends; a mark set by hand (no end) stays', async () => {
    const other = await Service.create({
      userId: OLA,
      title: 'Klippe hekk',
      price: 2000,
      status: 'open',
      promoted: true,
      location: { type: 'Point', coordinates: [10.75, 59.91], city: 'Oslo' },
    });
    await Service.updateOne(
      { _id: serviceId },
      { $set: { promoted: true, promotedUntil: new Date(Date.now() - 1000) } }
    );
    expect(await promotion.expirePromotedMarks()).toEqual({ expired: 1 });
    expect((await Service.findById(serviceId).lean()).promoted).toBe(false);
    expect((await Service.findById(other._id).lean()).promoted).toBe(true);
  });

  describe('prepaid on «Nesten ferdig» (before the job exists)', () => {
    const reserve = async () => {
      const { reference } = await legacy({ job: null, prepaid: true });
      authorize(reference);
      expect((await refresh(reference)).body).toMatchObject({
        status: 'authorized',
        prepaid: true,
      });
      return reference;
    };

    it('only reserved at Vipps (no money taken)', async () => {
      await reserve();
      expect(count('/capture')).toBe(0);
    });

    it('publishing takes it: captured once and the new job promoted; never twice, never another user', async () => {
      const reference = await reserve();
      expect(await promotion.consumePromotion({ userId: OLA, reference, serviceId })).toEqual({
        used: false,
      });
      const used = await promotion.consumePromotion({ userId: KARI, reference, serviceId });
      expect(used).toMatchObject({ used: true, status: 'paid' });
      expect(count('/capture')).toBe(1);
      const job = await Service.findById(serviceId).lean();
      expect(job.promoted).toBe(true);
      expect(new Date(job.promotedUntil).getTime()).toBe(new Date(used.promotedUntil).getTime());
      expect((await promotion.consumePromotion({ userId: KARI, reference, serviceId })).used).toBe(
        false
      );
      expect(count('/capture')).toBe(1);
    });

    it('a capture that fails while publishing is finished by the sweep', async () => {
      const reference = await reserve();
      fake.failCapture = true;
      const used = await promotion.consumePromotion({ userId: KARI, reference, serviceId });
      expect(used.used).toBe(true);
      expect((await Service.findById(serviceId).lean()).promoted).toBe(false);
      fake.failCapture = false;
      const later = new Date(Date.now() + promotion.CAPTURE_LEASE_MS + 1000);
      await promotion.sweepOpenPromotions({ now: later });
      expect((await PromotionPurchase.findOne({ reference }).lean()).status).toBe('paid');
      expect((await Service.findById(serviceId).lean()).promoted).toBe(true);
      // The failed attempt took nothing; the money is taken once (1 500 øre = 15 kr).
      expect(fake.payments.get(reference).aggregate.capturedAmount.value).toBe(1500);
    });

    it('never published: the reservation is let go after 24 h, no money taken', async () => {
      const reference = await reserve();
      expect((await promotion.sweepOpenPromotions()).settled).toBe(0);
      const dayLater = new Date(Date.now() + promotion.PREPAID_HOLD_MS + 1000);
      expect(await promotion.sweepOpenPromotions({ now: dayLater })).toEqual({
        checked: 1,
        settled: 1,
      });
      expect((await PromotionPurchase.findOne({ reference }).lean()).status).toBe('cancelled');
      expect(count('/cancel')).toBe(1);
      expect(count('/capture')).toBe(0);
      expect((await promotion.consumePromotion({ userId: KARI, reference, serviceId })).used).toBe(
        false
      );
    });

    it('cancelled in Vipps: nothing reserved', async () => {
      const { reference } = await legacy({ job: null, prepaid: true });
      fake.payments.get(reference).state = 'ABORTED';
      expect((await refresh(reference)).body.status).toBe('expired');
      expect((await promotion.consumePromotion({ userId: KARI, reference, serviceId })).used).toBe(
        false
      );
    });
  });
});
