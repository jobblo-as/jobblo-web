/**
 * Admin "Nøkkeltall" (financeKpisController) against a REAL MongoDB: MRR, subscribers per
 * package, contacts, promotions and refunds. Opt-in:
 *   SAFEPAY_REAL_MONGO_URI=mongodb://127.0.0.1:27017/jobblo-admin-kpis-test npx jest adminFinanceKpis
 * The database name must end in "-test"; it is dropped afterwards. Records are inserted raw
 * (no model validation): this tests the sums, not the models.
 */
const mongoose = require('mongoose');
const SubscriptionV2 = require('../models/SubscriptionV2');
const SubscriptionPlan = require('../models/SubscriptionPlan');
const SubscriptionUsagePeriod = require('../models/SubscriptionUsagePeriod');
const JobRequest = require('../models/JobRequest');
const UrgentPurchase = require('../models/UrgentPurchase');
const PromotionPurchase = require('../models/PromotionPurchase');
const StripeFinancialOperation = require('../models/StripeFinancialOperation');
const Service = require('../models/Service');
const User = require('../models/User');
const { getFinanceKpis } = require('../controllers/admin/financeKpisController');

const uri = process.env.SAFEPAY_REAL_MONGO_URI;
const run =
  uri && /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[\w-]+-test(\?.*)?$/.test(uri)
    ? describe
    : describe.skip;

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
  await getFinanceKpis({ query }, res);
  return res;
};

const id = () => new mongoose.Types.ObjectId();
const raw = (Model, docs) => Model.collection.insertMany(docs);

run('admin finance KPIs (real MongoDB)', () => {
  const now = new Date();
  const lastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15));
  const plans = { standard: id(), plus: id(), start: id() };

  beforeAll(() => mongoose.connect(uri, { dbName: 'jobblo-test-admin-kpis' }));
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  beforeEach(async () => {
    const models = [SubscriptionV2, SubscriptionPlan, SubscriptionUsagePeriod, JobRequest];
    await Promise.all(
      [...models, UrgentPurchase, PromotionPurchase, StripeFinancialOperation, Service, User].map(
        (M) => M.deleteMany({})
      )
    );
    await raw(SubscriptionPlan, [
      { _id: plans.standard, name: 'Standard', type: 'private', price: 0 },
      { _id: plans.plus, name: 'Plus', type: 'private', price: 99 },
      { _id: plans.start, name: 'Start', type: 'business', price: 199 },
    ]);
    const sub = (planId, planType, status, stripeMode = 'live', planPrice) => ({
      userId: id(),
      planId,
      planType,
      status,
      stripeMode,
      // Unique per (stripeMode, stripeSubscriptionId): each record is its own Stripe subscription.
      stripeSubscriptionId: `sub_${id()}`,
      planHistory: planPrice ? [{ planId, planPrice }] : [],
    });
    await raw(SubscriptionV2, [
      sub(plans.plus, 'private', 'active'),
      sub(plans.plus, 'private', 'canceling', 'live', 89), // kept an older price
      sub(plans.start, 'business', 'active'),
      sub(plans.start, 'business', 'past_due'),
      sub(plans.start, 'business', 'canceled'), // not billing
      sub(plans.plus, 'private', 'active', 'test'), // test mode
    ]);
    // 5 private users, 2 of them on a paid live plan → 3 on free Standard.
    await raw(
      User,
      Array.from({ length: 6 }, (_, i) => ({
        name: `U${i}`,
        email: `u${i}@example.test`,
        planType: i < 5 ? 'private' : 'business',
        isDeleted: false,
      }))
    );
    await raw(SubscriptionUsagePeriod, [
      {
        userId: id(),
        periodType: 'free',
        billingPeriodStart: new Date(now.getTime() - 86400000),
        billingPeriodEnd: new Date(now.getTime() + 86400000),
        includedContacts: 5,
        consumedIncludedContacts: 2,
        consumedExtraContacts: 1,
      },
    ]);
    await raw(
      JobRequest,
      Array.from({ length: 7 }, (_, i) => ({
        serviceId: id(),
        customerId: id(),
        providerId: id(),
        status: 'pending',
        createdAt: i < 5 ? now : lastMonth,
      }))
    );
    await raw(UrgentPurchase, [
      { userId: id(), status: 'consumed', amountMinor: 3900, paidAt: now, stripeMode: 'live' },
      {
        userId: id(),
        status: 'refunded',
        amountMinor: 3900,
        paidAt: now,
        refundedAt: now,
        stripeMode: 'live',
      },
      { userId: id(), status: 'pending', amountMinor: 3900, stripeMode: 'live' },
      { userId: id(), status: 'paid', amountMinor: 3900, paidAt: lastMonth, stripeMode: 'live' },
      // A test payment is not live revenue (the Haster aggregates ignored the mode).
      { userId: id(), status: 'paid', amountMinor: 3900, paidAt: now, stripeMode: 'test' },
    ]);
    await raw(Service, [
      { title: 'A', urgent: true, urgentUntil: new Date(now.getTime() + 3600000) },
      { title: 'B', urgent: true, urgentUntil: new Date(now.getTime() - 3600000) },
      { title: 'C', urgent: false },
      // Fremheving (Vipps): one running, one ran out.
      { title: 'D', promoted: true, promotedUntil: new Date(now.getTime() + 3600000) },
      { title: 'E', promoted: true, promotedUntil: new Date(now.getTime() - 3600000) },
    ]);
    const vipps = (over) => ({
      userId: id(),
      reference: `jobblo-promo-${id()}`,
      amountMinor: 1500,
      durationMinutes: 1440,
      vippsMode: 'live',
      ...over,
    });
    await raw(PromotionPurchase, [
      vipps({ serviceId: id(), status: 'paid', paidAt: now }),
      vipps({ serviceId: id(), status: 'paid', paidAt: now }),
      vipps({ serviceId: id(), status: 'paid', paidAt: now, vippsMode: 'test' }),
      vipps({ serviceId: id(), status: 'paid', paidAt: lastMonth }),
      // Reserved or cancelled: no money taken, not revenue.
      vipps({ serviceId: null, prepaid: true, status: 'authorized', authorizedAt: now }),
      vipps({ serviceId: id(), status: 'cancelled', endedAt: now }),
    ]);
    // Every refund Stripe confirmed is a succeeded refund operation: the start-deadline one
    // and a dispute refund (which the old Payment-field sum missed).
    const refund = (over) => ({
      type: 'refund',
      status: 'succeeded',
      stripeMode: 'live',
      idempotencyKey: `key-${over.operationKey}`,
      ...over,
    });
    await raw(StripeFinancialOperation, [
      refund({ operationKey: 'timeout-1', amount: 50000, completedAt: now }),
      refund({ operationKey: 'dispute-1', amount: 30000, completedAt: now }),
      refund({ operationKey: 'old-1', amount: 20000, completedAt: lastMonth }),
      refund({ operationKey: 'test-1', amount: 10000, completedAt: now, stripeMode: 'test' }),
      refund({ operationKey: 'pending-1', amount: 9900, status: 'pending' }),
    ]);
  });

  it('MRR and subscribers per package (live, billing statuses only)', async () => {
    const { body, statusCode } = await call();
    expect(statusCode).toBe(200);
    const d = body.data;
    // 99 + 89 (old price kept) + 199 + 199
    expect(d.mrr).toBe(586);
    expect(d.subscribers).toBe(4);
    expect(d.byStatus).toEqual({ active: 2, past_due: 1, canceling: 1 });
    const byName = Object.fromEntries(d.packages.map((p) => [p.name, p]));
    expect(byName.Standard).toMatchObject({ subscribers: 3, mrr: 0, free: true });
    expect(byName.Plus).toMatchObject({ subscribers: 2, mrr: 188 });
    expect(byName.Start).toMatchObject({ subscribers: 2, mrr: 398 });
    expect(d.packages.map((p) => p.name)).toEqual(['Standard', 'Plus', 'Start']);
  });

  it('test mode and all modes', async () => {
    expect((await call({ mode: 'test' })).body.data).toMatchObject({ mrr: 99, subscribers: 1 });
    expect((await call({ mode: 'all' })).body.data).toMatchObject({ mrr: 685, subscribers: 5 });
    expect((await call({ mode: 'prod' })).statusCode).toBe(400);
  });

  it('contacts, promotions and refunds this month', async () => {
    const d = (await call()).body.data;
    expect(d.contacts).toEqual({
      paid: 3,
      includedUsed: 2,
      extraUsed: 1,
      applicationsThisMonth: 5,
      freeApprox: 2,
    });
    // Haster paid this month: the consumed one and the one later refunded (not pending, not last
    // month). Vipps: the two live ones captured this month (not test, reserved or cancelled).
    expect(d.promotions).toEqual({
      boughtThisMonth: 4,
      revenueThisMonthNok: 108,
      activeNow: 2,
      urgent: { boughtThisMonth: 2, revenueThisMonthNok: 78, activeNow: 1 },
      vipps: { boughtThisMonth: 2, revenueThisMonthNok: 30, activeNow: 1 },
    });
    // The mode filter applies to Vipps: test payments are not live revenue.
    expect((await call({ mode: 'test' })).body.data.promotions.vipps).toMatchObject({
      boughtThisMonth: 1,
      revenueThisMonthNok: 15,
    });
    expect(d.refunds).toEqual({
      safePayCount: 2,
      safePayNok: 800,
      promotionCount: 1,
      promotionNok: 39,
      totalNok: 839,
    });
    // Test refunds and Haster payments only in test mode.
    const t = (await call({ mode: 'test' })).body.data;
    expect(t.refunds).toMatchObject({ safePayCount: 1, safePayNok: 100, promotionCount: 0 });
    expect(t.promotions.urgent).toMatchObject({ boughtThisMonth: 1, revenueThisMonthNok: 39 });
  });
});
