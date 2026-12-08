/**
 * A monthly plan paid with Vipps (Recurring API), against a REAL MongoDB and a FAKE Vipps
 * Recurring API: nothing is granted until the agreement is ACTIVE and its first charge CHARGED;
 * the next month is charged once and granted once; a failed charge ends the plan; a stop (here
 * or in the Vipps app) runs to the end of the paid month; a Vipps plan and a card plan never
 * both bill; the webhook needs a valid signature. Opt-in:
 *   SAFEPAY_REAL_MONGO_URI=mongodb://127.0.0.1:27017/jobblo-vipps-sub-test npx jest vippsSubscription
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

const crypto = require('crypto');
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const User = require('../models/User');
const SubscriptionPlan = require('../models/SubscriptionPlan');
const SubscriptionV2 = require('../models/SubscriptionV2');
const SubscriptionUsagePeriod = require('../models/SubscriptionUsagePeriod');
const VippsSubscription = require('../models/VippsSubscription');
const vipps = require('../services/promotion/vipps');
const sub = require('../services/subscriptions/vippsSubscription');
const { resolveEntitlements } = require('../services/subscriptions/v2Entitlements');
const { createSubscriptionCheckoutSession } = require('../services/subscriptions/v2Checkout');

const uri = process.env.SAFEPAY_REAL_MONGO_URI;
jest.setTimeout(30_000);
const run =
  uri && /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[\w-]+-test(\?.*)?$/.test(uri)
    ? describe
    : describe.skip;

const app = express();
app.post(
  '/api/subscriptions/vipps/webhook',
  express.raw({ type: 'application/json' }),
  ...require('../routes/subscriptionVipps').vippsWebhook
);
app.use(express.json());
app.use('/api/subscriptions/vipps', require('../routes/subscriptionVipps'));

const id = () => new mongoose.Types.ObjectId().toString();
const KARI = id();
const OLA = id();
const as = (user) => ({ 'x-user': user });
const ENV = {
  SUBSCRIPTION_VIPPS_ENABLED: 'true',
  VIPPS_EPAYMENT_CLIENT_ID: 'test-client',
  VIPPS_EPAYMENT_CLIENT_SECRET: 'test-secret',
  VIPPS_EPAYMENT_SUB_KEY: 'test-sub-key',
  VIPPS_EPAYMENT_MSN: '123456',
  FRONTEND_URL: 'https://jobblo.test',
};
const DAY = 24 * 60 * 60 * 1000;

// ── A fake Vipps Recurring API (fetch) ─────────────────────────────────────────────────────
const fake = { agreements: new Map(), charges: new Map(), keys: new Map(), calls: [], n: 0 };
const fakeFetch = jest.fn(async (url, init) => {
  const path = new URL(url).pathname;
  const reply = (status, data) => ({ ok: status < 300, status, json: async () => data });
  fake.calls.push(`${init.method} ${path}`);
  if (path === '/accesstoken/get') return reply(200, { access_token: 'tok', expires_in: '3600' });
  expect(init.headers.Authorization).toBe('Bearer tok');
  const key = init.headers['Idempotency-Key'];
  if (['POST', 'PATCH', 'DELETE'].includes(init.method)) {
    expect(typeof key).toBe('string');
    expect(key.length).toBeLessThanOrEqual(50);
    expect(key).not.toMatch(/[#?/\\]/);
  }
  if (path === '/recurring/v3/agreements' && init.method === 'POST') {
    const body = JSON.parse(init.body);
    if (fake.keys.has(key)) return reply(201, fake.keys.get(key));
    fake.n += 1;
    const agreementId = `agr_${fake.n}`;
    const chargeId = `chg_init_${fake.n}`;
    fake.agreements.set(agreementId, { id: agreementId, status: 'PENDING', ...body });
    fake.charges.set(chargeId, {
      id: chargeId,
      agreementId,
      type: 'INITIAL',
      status: 'PENDING',
      amount: body.initialCharge.amount,
    });
    const out = {
      agreementId,
      chargeId,
      vippsConfirmationUrl: `https://vipps.test/confirm/${agreementId}`,
    };
    fake.keys.set(key, out);
    return reply(201, out);
  }
  const m = path.match(/^\/recurring\/v3\/agreements\/([^/]+)(?:\/charges(?:\/([^/]+))?)?$/);
  if (!m) return reply(404, { title: 'Not found' });
  const [, agreementId, chargeId] = m;
  const agreement = fake.agreements.get(agreementId);
  if (!agreement) return reply(404, { title: 'Not found' });
  const isCharges = path.includes('/charges');
  if (!isCharges && init.method === 'GET') return reply(200, agreement);
  if (!isCharges && init.method === 'PATCH') {
    agreement.status = 'STOPPED';
    for (const c of fake.charges.values())
      if (c.agreementId === agreementId && ['PENDING', 'DUE'].includes(c.status))
        c.status = 'CANCELLED';
    return reply(204, null);
  }
  if (isCharges && !chargeId && init.method === 'POST') {
    if (agreement.status !== 'ACTIVE') return reply(400, { title: 'Agreement not active' });
    if (fake.keys.has(key)) return reply(201, fake.keys.get(key));
    const body = JSON.parse(init.body);
    expect(body.due).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    fake.n += 1;
    const cid = `chg_${fake.n}`;
    fake.charges.set(cid, { id: cid, agreementId, type: 'RECURRING', status: 'DUE', ...body });
    fake.keys.set(key, { chargeId: cid });
    return reply(201, { chargeId: cid });
  }
  if (isCharges && !chargeId && init.method === 'GET')
    return reply(
      200,
      [...fake.charges.values()].filter((c) => c.agreementId === agreementId)
    );
  const charge = fake.charges.get(chargeId);
  if (!charge || charge.agreementId !== agreementId) return reply(404, { title: 'Not found' });
  if (init.method === 'GET') return reply(200, charge);
  if (init.method === 'DELETE') {
    if (charge.status === 'CHARGED') return reply(409, { title: 'Already charged' });
    charge.status = 'CANCELLED';
    return reply(204, null);
  }
  return reply(405, {});
});
const approve = (agreementId) => {
  fake.agreements.get(agreementId).status = 'ACTIVE';
  for (const c of fake.charges.values())
    if (c.agreementId === agreementId && c.type === 'INITIAL') c.status = 'CHARGED';
};
const recurringCharges = () => [...fake.charges.values()].filter((c) => c.type === 'RECURRING');
const count = (call) => fake.calls.filter((c) => c === call).length;

let pro;
// No start route since 2026-12-08 (subscriptions by card only): agreements made before are set
// up through the service, answering like the old route did.
const start = async (user = KARI, planId = pro._id) => {
  try {
    const body = await sub.startVippsSubscription({
      user: { _id: user, id: user, role: 'user' },
      planId: String(planId),
    });
    return { status: 201, body };
  } catch (err) {
    if (!(err instanceof sub.VippsSubscriptionError)) throw err;
    return { status: err.status, body: { error: err.message, code: err.code } };
  }
};
const refresh = (user = KARI) =>
  request(app).post('/api/subscriptions/vipps/refresh').set(as(user));
const entitlementsAt = (user, at) => resolveEntitlements(user, { now: () => at });
const agreementOf = async (user = KARI) =>
  (await VippsSubscription.findOne({ userId: user }).sort({ createdAt: -1 }).lean()).agreementId;

/** Starts and approves a plan for KARI; returns the record. */
async function activePlan(now = new Date()) {
  expect((await start()).status).toBe(201);
  approve(await agreementOf());
  return sub.syncVippsSubscription((await VippsSubscription.findOne({ userId: KARI }).lean())._id, {
    now,
  });
}

run('plans paid with Vipps (real MongoDB, fake Vipps Recurring)', () => {
  const realFetch = global.fetch;
  const savedEnv = {};
  beforeAll(async () => {
    await mongoose.connect(uri, { dbName: 'jobblo-test-vipps-subscription' });
    await Promise.all(
      [User, SubscriptionPlan, SubscriptionV2, SubscriptionUsagePeriod, VippsSubscription].map(
        (m) => m.init()
      )
    );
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
    delete process.env.VIPPS_RECURRING_WEBHOOK_SECRET;
    global.fetch = fakeFetch;
    vipps.resetToken();
    fake.agreements.clear();
    fake.charges.clear();
    fake.keys.clear();
    fake.calls.length = 0;
    await Promise.all(
      [User, SubscriptionPlan, SubscriptionV2, SubscriptionUsagePeriod, VippsSubscription].map(
        (m) => m.deleteMany({})
      )
    );
    await User.create([
      { _id: KARI, name: 'Kari', email: 'kari@example.test', password: 'x'.repeat(20) },
      { _id: OLA, name: 'Ola', email: 'ola@example.test', password: 'x'.repeat(20) },
    ]);
    const plans = await SubscriptionPlan.create([
      {
        name: 'Standard',
        type: 'private',
        price: 0,
        entitlements: { freeContact: 3, radius: 10 },
      },
      {
        name: 'Pro',
        type: 'private',
        price: 299,
        entitlements: { freeContact: 25, radius: 50 },
        stripePriceIdTest: 'price_pro_test',
      },
      {
        name: 'Bedrift',
        type: 'business',
        price: 999,
        entitlements: { freeContact: 50, radius: 100 },
      },
    ]);
    pro = plans[1];
  });
  afterEach(() => {
    global.fetch = realFetch;
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('a new Vipps plan cannot be started over HTTP (subscriptions by card only)', async () => {
    const post = await request(app)
      .post('/api/subscriptions/vipps')
      .set(as(KARI))
      .send({ planId: String(pro._id) });
    expect(post.status).toBe(404);
    expect((await request(app).get('/api/subscriptions/vipps/config')).status).toBe(404);
    expect(count('POST /recurring/v3/agreements')).toBe(0);
    expect(await VippsSubscription.countDocuments({})).toBe(0);
  });

  it('the service is off without the switch or the keys', async () => {
    expect(sub.enabled()).toBe(true);
    delete process.env.VIPPS_EPAYMENT_MSN;
    expect(sub.enabled()).toBe(false);
    expect((await start()).status).toBe(503);
    process.env.VIPPS_EPAYMENT_MSN = '123456';
    process.env.SUBSCRIPTION_VIPPS_ENABLED = 'false';
    expect((await start()).status).toBe(503);
  });

  it('nothing is granted until Vipps says the agreement is active and the first month paid', async () => {
    const res = await start();
    expect(res.status).toBe(201);
    expect(res.body.redirectUrl).toMatch(/^https:\/\/vipps\.test\/confirm\/agr_/);
    const sent = fake.agreements.get(await agreementOf());
    expect(sent.pricing).toEqual({ type: 'LEGACY', amount: 29900, currency: 'NOK' });
    expect(sent.interval).toEqual({ unit: 'MONTH', count: 1 });
    expect(sent.initialCharge).toMatchObject({ amount: 29900, transactionType: 'DIRECT_CAPTURE' });
    expect(sent.merchantRedirectUrl).toBe('https://jobblo.test/membership?vipps=return');
    expect(sent.merchantAgreementUrl).toBe('https://jobblo.test/membership');

    // The same click again gives the same approval link, not a second agreement.
    expect((await start()).body.redirectUrl).toBe(res.body.redirectUrl);
    expect(count('POST /recurring/v3/agreements')).toBe(1);

    // Not approved yet: free plan.
    expect((await refresh()).body.subscription.status).toBe('pending');
    expect((await entitlementsAt(KARI, new Date())).isPaid).toBe(false);

    // Agreement active but the first charge still processing: still nothing.
    fake.agreements.get(await agreementOf()).status = 'ACTIVE';
    expect((await refresh()).body.subscription.status).toBe('pending');

    approve(await agreementOf());
    const after = (await refresh()).body.subscription;
    expect(after.status).toBe('active');
    expect(after.plan).toBe('Pro');
    expect(after.priceNok).toBe(299);
    const ent = await entitlementsAt(KARI, new Date());
    expect(ent).toMatchObject({ isPaid: true, status: 'active', includedContacts: 25 });
    expect(ent.plan.name).toBe('Pro');

    // Read again (webhook, sweep, another tab): granted once.
    await refresh();
    await sub.sweepVippsSubscriptions({ now: new Date(Date.now() + 2 * 60 * 1000) });
    const record = await VippsSubscription.findOne({ userId: KARI }).lean();
    expect(record.periods).toHaveLength(1);
    expect(await SubscriptionUsagePeriod.countDocuments({ subscriptionId: record._id })).toBe(1);
  });

  it('a price at Vipps that is not the plan price is never granted', async () => {
    await start();
    const agreement = fake.agreements.get(await agreementOf());
    approve(agreement.id);
    agreement.pricing = { ...agreement.pricing, amount: 100 };
    expect((await refresh()).body.subscription.status).toBe('pending');
    expect((await entitlementsAt(KARI, new Date())).isPaid).toBe(false);
  });

  it('a declined or expired approval ends it, and a new one can be started', async () => {
    await start();
    fake.agreements.get(await agreementOf()).status = 'EXPIRED';
    expect((await refresh()).body.subscription).toMatchObject({
      status: 'expired',
      endReason: 'not_approved',
    });
    expect((await entitlementsAt(KARI, new Date())).isPaid).toBe(false);
    expect((await start()).status).toBe(201);
    expect(count('POST /recurring/v3/agreements')).toBe(2);
  });

  it('the account type must match the plan, and a bad plan id is refused', async () => {
    const business = await SubscriptionPlan.findOne({ type: 'business' });
    expect((await start(KARI, business._id)).status).toBe(403);
    expect((await start(KARI, 'nope')).status).toBe(400);
  });

  it('next month: charged once three days ahead, granted once when Vipps has taken it', async () => {
    const t0 = new Date();
    const record = await activePlan(t0);
    const end1 = record.currentPeriodEnd;
    expect(end1).toEqual(sub.addMonth(t0));

    // Too early: no charge.
    await sub.sweepVippsSubscriptions({ now: new Date(end1 - 4 * DAY) });
    expect(recurringCharges()).toHaveLength(0);

    // Three days before: one charge, due the day the month ends, even with two runs at once.
    const ahead = new Date(end1 - 2 * DAY);
    await Promise.all([
      sub.syncVippsSubscription(record._id, { now: ahead }),
      sub.syncVippsSubscription(record._id, { now: ahead }),
      sub.sweepVippsSubscriptions({ now: ahead }),
    ]);
    expect(recurringCharges()).toHaveLength(1);
    const [charge] = recurringCharges();
    expect(charge).toMatchObject({ amount: 29900, retryDays: sub.RETRY_DAYS });
    expect(charge.due).toBe(sub.dueDate(end1, ahead));

    // Not taken yet when the month ends: the rest of the month's contacts, marked past due.
    const justAfter = new Date(end1.getTime() + 60 * 1000);
    await sub.syncVippsSubscription(record._id, { now: justAfter });
    const grace = await entitlementsAt(KARI, justAfter);
    expect(grace).toMatchObject({ isPaid: true, status: 'past_due' });

    // Taken: the new month starts, once.
    fake.charges.get(charge.id).status = 'CHARGED';
    await Promise.all([
      sub.syncVippsSubscription(record._id, { now: justAfter }),
      sub.syncVippsSubscription(record._id, { now: justAfter }),
    ]);
    const after = await VippsSubscription.findById(record._id).lean();
    expect(after.periods).toHaveLength(2);
    expect(after.currentPeriodStart).toEqual(end1);
    expect(after.currentPeriodEnd).toEqual(sub.addMonth(end1));
    expect(after.nextCharge).toBeUndefined();
    const ent = await entitlementsAt(KARI, justAfter);
    expect(ent).toMatchObject({ isPaid: true, status: 'active', includedContacts: 25 });
    expect(ent.period.start).toBe(end1.toISOString());
    expect(await SubscriptionUsagePeriod.countDocuments({ subscriptionId: record._id })).toBe(2);
  });

  it('a charge that finally fails ends the plan and stops the agreement', async () => {
    const record = await activePlan();
    const ahead = new Date(record.currentPeriodEnd - DAY);
    await sub.syncVippsSubscription(record._id, { now: ahead });
    const [charge] = recurringCharges();
    charge.status = 'FAILED';
    const later = new Date(record.currentPeriodEnd.getTime() + 3 * DAY);
    const after = await sub.syncVippsSubscription(record._id, { now: later });
    expect(after).toMatchObject({ status: 'expired', open: false, endReason: 'payment_failed' });
    expect(fake.agreements.get(record.agreementId).status).toBe('STOPPED');
    expect((await entitlementsAt(KARI, later)).isPaid).toBe(false);
  });

  it('a charge still not taken long after the month ended: cancelled, plan ended', async () => {
    const record = await activePlan();
    await sub.syncVippsSubscription(record._id, { now: new Date(record.currentPeriodEnd - DAY) });
    const late = new Date(record.currentPeriodEnd.getTime() + sub.RENEWAL_GRACE_MS + 1000);
    expect((await entitlementsAt(KARI, late)).isPaid).toBe(false);
    const after = await sub.syncVippsSubscription(record._id, { now: late });
    expect(after.status).toBe('expired');
    expect(recurringCharges()[0].status).toBe('CANCELLED');
  });

  it('cancel here: no more charges, the paid month runs out, then it ends', async () => {
    const record = await activePlan();
    // The next charge was already made: cancelling also cancels it.
    await sub.syncVippsSubscription(record._id, { now: new Date(record.currentPeriodEnd - DAY) });
    const res = await request(app).post('/api/subscriptions/vipps/cancel').set(as(KARI));
    expect(res.status).toBe(200);
    expect(res.body.subscription.status).toBe('canceling');
    expect(fake.agreements.get(record.agreementId).status).toBe('STOPPED');
    expect(recurringCharges()[0].status).toBe('CANCELLED');
    // Still paid until the month ends.
    const ent = await entitlementsAt(KARI, new Date(record.currentPeriodEnd - 1000));
    expect(ent).toMatchObject({ isPaid: true, status: 'canceling' });
    // Then: ended, free, and a new plan can be started.
    const after = new Date(record.currentPeriodEnd.getTime() + 1000);
    await sub.sweepVippsSubscriptions({ now: after });
    const ended = await VippsSubscription.findById(record._id).lean();
    expect(ended).toMatchObject({ status: 'canceled', open: false });
    expect((await entitlementsAt(KARI, after)).isPaid).toBe(false);
    expect((await start()).status).toBe(201);
    // Cancelling twice is harmless; nothing open now but the new pending one.
    expect((await request(app).post('/api/subscriptions/vipps/cancel').set(as(OLA))).status).toBe(
      404
    );
  });

  it('stopped in the Vipps app: no charge is made, the paid month runs out', async () => {
    const record = await activePlan();
    fake.agreements.get(record.agreementId).status = 'STOPPED';
    await sub.sweepVippsSubscriptions({ now: new Date(record.currentPeriodEnd - DAY) });
    expect(recurringCharges()).toHaveLength(0);
    const after = await VippsSubscription.findById(record._id).lean();
    expect(after).toMatchObject({ status: 'canceling', stoppedBy: 'vipps' });
  });

  it('a card plan and a Vipps plan never both bill', async () => {
    // A billing Stripe subscription blocks Vipps.
    await SubscriptionV2.create({
      userId: OLA,
      planId: pro._id,
      planType: 'private',
      stripeCustomerId: 'cus_1',
      stripeSubscriptionId: 'sub_1',
      stripeMode: 'test',
      status: 'active',
    });
    const stripeForMode = async () => ({
      subscriptions: { retrieve: async () => ({ id: 'sub_1', status: 'active' }) },
    });
    await expect(
      sub.startVippsSubscription(
        { user: { _id: OLA, role: 'user' }, planId: pro._id },
        { deps: { stripeForMode } }
      )
    ).rejects.toMatchObject({ status: 409, code: 'active_subscription_exists' });
    expect(count('POST /recurring/v3/agreements')).toBe(0);

    // An open Vipps plan blocks the card checkout.
    await activePlan();
    await expect(
      createSubscriptionCheckoutSession(
        { user: { _id: KARI, role: 'user' }, planId: pro._id },
        {
          getConfiguration: async () => ({
            keyModeValid: true,
            secretKey: 'sk_test_x',
            mode: 'test',
            testMode: true,
          }),
          stripeForMode: async () => ({
            prices: {
              retrieve: async () => ({
                id: 'price_pro_test',
                active: true,
                livemode: false,
                currency: 'nok',
                type: 'recurring',
                recurring: { interval: 'month', interval_count: 1 },
                unit_amount: 29900,
              }),
            },
          }),
        }
      )
    ).rejects.toMatchObject({ status: 409, code: 'active_subscription_exists' });
  });

  it('webhook: wrong signature refused, unknown agreements ignored, ours read', async () => {
    const secret = 'whsec-recurring';
    process.env.VIPPS_RECURRING_WEBHOOK_SECRET = secret;
    await start();
    const agreementId = await agreementOf();
    approve(agreementId);
    const send = (payload, sign = true) => {
      const body = JSON.stringify(payload);
      const date = new Date().toUTCString();
      const hash = crypto.createHash('sha256').update(body).digest('base64');
      const host = '127.0.0.1';
      const signed = `POST\n/api/subscriptions/vipps/webhook\n${date};${host};${hash}`;
      const sig = crypto
        .createHmac('sha256', sign ? secret : 'wrong')
        .update(signed)
        .digest('base64');
      return request(app)
        .post('/api/subscriptions/vipps/webhook')
        .set('Host', host)
        .set('Content-Type', 'application/json')
        .set('x-ms-date', date)
        .set('x-ms-content-sha256', hash)
        .set(
          'Authorization',
          `HMAC-SHA256 SignedHeaders=x-ms-date;host;x-ms-content-sha256&Signature=${sig}`
        )
        .send(body);
    };
    const event = { agreementId, eventType: 'recurring.agreement-activated.v1' };
    expect((await send(event, false)).status).toBe(401);
    expect((await VippsSubscription.findOne({ agreementId }).lean()).status).toBe('pending');
    expect((await send({ agreementId: 'agr_someone_else' })).status).toBe(200);
    expect((await send(event)).status).toBe(200);
    expect((await VippsSubscription.findOne({ agreementId }).lean()).status).toBe('active');
  });

  it('GET /me shows the plan, no auth no access', async () => {
    expect((await request(app).get('/api/subscriptions/vipps/me')).status).toBe(401);
    expect((await request(app).get('/api/subscriptions/vipps/me').set(as(KARI))).body).toEqual({
      subscription: null,
    });
    await activePlan();
    const me = (await request(app).get('/api/subscriptions/vipps/me').set(as(KARI))).body;
    expect(me.subscription).toMatchObject({ plan: 'Pro', status: 'active', vippsMode: 'test' });
    expect(me.subscription.nextPaymentAt).toBeTruthy();
  });

  it('two starts at once (double click, two tabs): one agreement, the other refused', async () => {
    const results = await Promise.all([start(), start(), start()]);
    const created = results.filter((r) => r.status === 201);
    expect(created.length).toBeGreaterThanOrEqual(1);
    for (const r of results) expect([201, 409]).toContain(r.status);
    // Every 201 points at the same agreement; only one record is open.
    expect(new Set(created.map((r) => r.body.redirectUrl)).size).toBe(1);
    expect(await VippsSubscription.countDocuments({ userId: KARI, open: true })).toBe(1);
    expect(count('POST /recurring/v3/agreements')).toBe(1);
  });

  it('months end on the same day, clamped at month end', () => {
    expect(sub.addMonth(new Date('2027-01-31T10:00:00Z')).toISOString()).toBe(
      '2027-02-28T10:00:00.000Z'
    );
    expect(sub.addMonth(new Date('2027-12-15T23:30:00Z')).toISOString()).toBe(
      '2028-01-15T23:30:00.000Z'
    );
    // Due date is never before tomorrow.
    const now = new Date('2027-03-10T12:00:00Z');
    expect(sub.dueDate(new Date('2027-03-10T13:00:00Z'), now)).toBe('2027-03-11');
    expect(sub.dueDate(new Date('2027-03-20T13:00:00Z'), now)).toBe('2027-03-20');
  });
});
