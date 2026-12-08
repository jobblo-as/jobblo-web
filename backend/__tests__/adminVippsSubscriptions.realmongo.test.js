/**
 * Plans paid with Vipps in the admin views, against a REAL MongoDB: "Abonnenter" lists them
 * with provider=vipps (and never mixes them into the card list), and "Nøkkeltall" counts them
 * in MRR and subscribers, split out, with this month's Vipps charges; test mode stays apart.
 * Opt-in:
 *   SAFEPAY_REAL_MONGO_URI=mongodb://127.0.0.1:27017/jobblo-admin-vipps-test npx jest adminVipps
 * Records are inserted raw: this tests the lists and sums, not the models.
 */
const mongoose = require('mongoose');
const SubscriptionV2 = require('../models/SubscriptionV2');
const SubscriptionPlan = require('../models/SubscriptionPlan');
const VippsSubscription = require('../models/VippsSubscription');
const User = require('../models/User');
const { getFinanceKpis } = require('../controllers/admin/financeKpisController');
const { listSubscribers } = require('../controllers/admin/subscribersAdminController');

const uri = process.env.SAFEPAY_REAL_MONGO_URI;
const run =
  uri && /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[\w-]+-test(\?.*)?$/.test(uri)
    ? describe
    : describe.skip;

const call = async (handler, query = {}) => {
  const res = {
    statusCode: 200,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
  await handler({ query }, res);
  return res;
};
const id = () => new mongoose.Types.ObjectId();

run('admin views of plans paid with Vipps (real MongoDB)', () => {
  const now = new Date();
  const plus = id();
  const kari = id();
  const ola = id();
  const per = id();

  beforeAll(() => mongoose.connect(uri, { dbName: 'jobblo-test-admin-vipps' }));
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  beforeEach(async () => {
    await Promise.all(
      [SubscriptionV2, SubscriptionPlan, VippsSubscription, User].map((M) => M.deleteMany({}))
    );
    await SubscriptionPlan.collection.insertMany([
      { _id: id(), name: 'Standard', type: 'private', price: 0 },
      { _id: plus, name: 'Plus', type: 'private', price: 99 },
    ]);
    await User.collection.insertMany([
      { _id: kari, name: 'Kari', email: 'kari@example.test', planType: 'private' },
      { _id: ola, name: 'Ola', email: 'ola@example.test', planType: 'private' },
      { _id: per, name: 'Per', email: 'per@example.test', planType: 'private' },
    ]);
    // One card plan (live).
    await SubscriptionV2.collection.insertOne({
      userId: per,
      planId: plus,
      planType: 'private',
      stripeMode: 'live',
      status: 'active',
      planHistory: [{ planId: plus, planPrice: 99 }],
      createdAt: now,
    });
    const paidAt = new Date(now.getTime() - 60 * 1000);
    const end = new Date(now.getTime() + 20 * 24 * 3600 * 1000);
    await VippsSubscription.collection.insertMany([
      {
        userId: kari,
        planId: plus,
        planType: 'private',
        planName: 'Plus',
        priceMinor: 8900, // the price fixed in the agreement, not today's 99
        reference: 'jbsub-a',
        vippsMode: 'live',
        status: 'active',
        open: true,
        currentPeriodStart: paidAt,
        currentPeriodEnd: end,
        periods: [{ start: paidAt, end, chargeId: 'c1', amountMinor: 8900, paidAt }],
        createdAt: now,
      },
      {
        userId: ola,
        planId: plus,
        planType: 'private',
        planName: 'Plus',
        priceMinor: 9900,
        reference: 'jbsub-b',
        vippsMode: 'test',
        status: 'active',
        open: true,
        currentPeriodEnd: end,
        periods: [{ start: paidAt, end, chargeId: 'c2', amountMinor: 9900, paidAt }],
        createdAt: now,
      },
      {
        userId: ola,
        planId: plus,
        planType: 'private',
        planName: 'Plus',
        priceMinor: 9900,
        reference: 'jbsub-c',
        vippsMode: 'live',
        status: 'failed',
        open: false,
        periods: [],
        createdAt: now,
      },
    ]);
  });

  it('"Abonnenter": card plans by default, Vipps plans with provider=vipps', async () => {
    const card = await call(listSubscribers, {});
    expect(card.body.data.provider).toBe('stripe');
    expect(card.body.data.subscribers.map((s) => s.user.name)).toEqual(['Per']);

    const vipps = await call(listSubscribers, { provider: 'vipps' });
    expect(vipps.body.data.provider).toBe('vipps');
    const rows = vipps.body.data.subscribers;
    expect(rows).toHaveLength(2); // live only: Kari active, Ola's failed start
    const kariRow = rows.find((r) => r.user.name === 'Kari');
    expect(kariRow).toMatchObject({
      provider: 'vipps',
      priceNok: 89,
      status: 'active',
      stripeMode: 'live',
      plan: { name: 'Plus', type: 'private' },
    });
    expect(kariRow.nextRenewalAt).toBeTruthy();
    // A start Vipps refused shows as expired, and counts there.
    expect(rows.find((r) => r.user.name === 'Ola').status).toBe('expired');
    expect(vipps.body.data.summary).toMatchObject({ active: 1, expired: 1 });

    const expired = await call(listSubscribers, { provider: 'vipps', status: 'expired' });
    expect(expired.body.data.subscribers.map((s) => s.user.name)).toEqual(['Ola']);
    const test = await call(listSubscribers, { provider: 'vipps', mode: 'test' });
    expect(test.body.data.subscribers).toHaveLength(1);
  });

  it('"Nøkkeltall": Vipps plans in MRR and subscribers, split out, live only', async () => {
    const live = (await call(getFinanceKpis, {})).body.data;
    expect(live.mrr).toBe(99 + 89);
    expect(live.subscribers).toBe(2);
    expect(live.subscriptionsByProvider).toEqual({
      stripe: { subscribers: 1, mrr: 99 },
      vipps: { subscribers: 1, mrr: 89 },
    });
    expect(live.vippsSubscriptions).toEqual({
      subscribers: 1,
      mrr: 89,
      paymentsThisMonth: 1,
      revenueThisMonthNok: 89,
    });
    const plusRow = live.packages.find((p) => p.name === 'Plus');
    expect(plusRow).toMatchObject({ subscribers: 2, mrr: 188 });

    const all = (await call(getFinanceKpis, { mode: 'all' })).body.data;
    expect(all.vippsSubscriptions).toMatchObject({ subscribers: 2, revenueThisMonthNok: 188 });
  });
});
