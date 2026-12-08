/**
 * Admin "Abonnenter" (subscribersAdminController) against a REAL MongoDB: the list, its
 * filters and the status summary. Opt-in:
 *   SAFEPAY_REAL_MONGO_URI=mongodb://127.0.0.1:27017/jobblo-admin-subscribers-test npx jest adminSubscribers
 * The database name must end in "-test"; it is dropped afterwards. Records are inserted raw.
 */
const mongoose = require('mongoose');
const SubscriptionV2 = require('../models/SubscriptionV2');
const SubscriptionPlan = require('../models/SubscriptionPlan');
const User = require('../models/User');
const { listSubscribers } = require('../controllers/admin/subscribersAdminController');

const uri = process.env.SAFEPAY_REAL_MONGO_URI;
const run =
  uri && /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[\w-]+-test(\?.*)?$/.test(uri)
    ? describe
    : describe.skip;

const id = () => new mongoose.Types.ObjectId();
const call = async (query = {}) => {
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
  await listSubscribers({ query }, res);
  return res;
};

run('admin subscribers (real MongoDB)', () => {
  const plans = { plus: id(), start: id() };
  const users = { kari: id(), ola: id(), per: id(), test: id() };

  beforeAll(() => mongoose.connect(uri, { dbName: 'jobblo-test-admin-subscribers' }));
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  beforeEach(async () => {
    await Promise.all([SubscriptionV2, SubscriptionPlan, User].map((M) => M.deleteMany({})));
    await SubscriptionPlan.collection.insertMany([
      { _id: plans.plus, name: 'Plus', type: 'private', price: 99 },
      { _id: plans.start, name: 'Start', type: 'business', price: 199 },
    ]);
    await User.collection.insertMany([
      { _id: users.kari, name: 'Kari', lastName: 'Nordmann', email: 'kari@example.test' },
      { _id: users.ola, name: 'Ola', email: 'ola@firma.test' },
      { _id: users.per, name: 'Per', email: 'per@firma.test' },
      { _id: users.test, name: 'Test', email: 'test@example.test' },
    ]);
    const sub = (userId, planId, planType, status, over = {}) => ({
      userId,
      planId,
      planType,
      status,
      stripeMode: 'live',
      stripeCustomerId: `cus_${id()}`,
      stripeSubscriptionId: `sub_${id()}`,
      planHistory: [],
      createdAt: new Date(),
      ...over,
    });
    await SubscriptionV2.collection.insertMany([
      sub(users.kari, plans.plus, 'private', 'active', {
        planHistory: [{ planId: plans.plus, planPrice: 89 }], // kept an older price
        nextRenewalAt: new Date('2026-12-01T00:00:00Z'),
      }),
      sub(users.ola, plans.start, 'business', 'past_due', {
        paymentRecoveryStatus: 'retrying',
        gracePeriodEndsAt: new Date('2026-12-01T00:00:00Z'),
      }),
      sub(users.per, plans.start, 'business', 'canceled'), // one record per user
      sub(users.test, plans.plus, 'private', 'active', { stripeMode: 'test' }),
    ]);
  });

  it('live by default: rows with user, package, the price they pay, and a status summary', async () => {
    const res = await call();
    expect(res.statusCode).toBe(200);
    const { mode, summary, subscribers, plans: planList } = res.body.data;
    expect(mode).toBe('live');
    expect(res.body.pagination.total).toBe(3);
    expect(summary).toMatchObject({ active: 1, past_due: 1, canceled: 1, canceling: 0 });
    expect(planList).toHaveLength(2);
    const kari = subscribers.find((s) => s.user?.email === 'kari@example.test');
    expect(kari).toMatchObject({
      user: { name: 'Kari Nordmann' },
      plan: { name: 'Plus', type: 'private' },
      priceNok: 89,
      status: 'active',
    });
    expect(kari.nextRenewalAt).toBeTruthy();
    const ola = subscribers.find((s) => s.status === 'past_due');
    expect(ola).toMatchObject({ priceNok: 199, paymentRecoveryStatus: 'retrying' });
  });

  it('filters: status, package, search and mode; bad input is ignored or refused', async () => {
    expect((await call({ status: 'past_due' })).body.pagination.total).toBe(1);
    expect((await call({ planId: String(plans.start) })).body.pagination.total).toBe(2);
    expect((await call({ q: 'firma' })).body.pagination.total).toBe(2);
    expect((await call({ q: '.*' })).body.pagination.total).toBe(0); // regex is escaped
    expect((await call({ mode: 'test' })).body.pagination.total).toBe(1);
    expect((await call({ mode: 'all' })).body.pagination.total).toBe(4);
    expect((await call({ status: { $ne: 'x' } })).body.pagination.total).toBe(3); // ignored
    expect((await call({ planId: 'nope' })).statusCode).toBe(400);
  });
});
