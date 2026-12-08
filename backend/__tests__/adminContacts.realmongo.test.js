/**
 * Admin "Kontakter" (contactsAdminController) against a REAL MongoDB: included and purchased
 * balance, free and charged applications, history and filters. Opt-in:
 *   SAFEPAY_REAL_MONGO_URI=mongodb://127.0.0.1:27017/jobblo-admin-contacts-test npx jest adminContacts
 * The database name must end in "-test"; it is dropped afterwards.
 */
const mongoose = require('mongoose');
const User = require('../models/User');
const Service = require('../models/Service');
const JobRequest = require('../models/JobRequest');
const SubscriptionPlan = require('../models/SubscriptionPlan');
const SubscriptionUsagePeriod = require('../models/SubscriptionUsagePeriod');
const ExtraContactPurchase = require('../models/ExtraContactPurchase');
const { listContacts, getUserContacts } = require('../controllers/admin/contactsAdminController');
const { getMyContacts } = require('../controllers/subscriptionV2Controller');

const uri = process.env.SAFEPAY_REAL_MONGO_URI;
const run =
  uri && /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[\w-]+-test(\?.*)?$/.test(uri)
    ? describe
    : describe.skip;

const call = async (handler, req) => {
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
  await handler({ query: {}, params: {}, ...req }, res);
  return res;
};

run('admin contacts (real MongoDB)', () => {
  let kari, firma, owner, plan, jobs;
  const now = new Date();
  const start = new Date(now.getTime() - 10 * 24 * 3600 * 1000);
  const end = new Date(now.getTime() + 20 * 24 * 3600 * 1000);

  // The fixture period is not month-aligned, so with entitlements on (a local .env) the user's
  // own endpoint would open this month's free period first. These tests are about the history.
  const entitlementsFlag = process.env.SUBSCRIPTION_V2_ENTITLEMENTS_ENABLED;
  beforeAll(async () => {
    process.env.SUBSCRIPTION_V2_ENTITLEMENTS_ENABLED = 'false';
    await mongoose.connect(uri, { dbName: 'jobblo-test-admin-contacts' });
  });
  afterAll(async () => {
    if (entitlementsFlag === undefined) delete process.env.SUBSCRIPTION_V2_ENTITLEMENTS_ENABLED;
    else process.env.SUBSCRIPTION_V2_ENTITLEMENTS_ENABLED = entitlementsFlag;
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  beforeEach(async () => {
    await Promise.all(
      [
        User,
        Service,
        JobRequest,
        SubscriptionPlan,
        SubscriptionUsagePeriod,
        ExtraContactPurchase,
      ].map((M) => M.deleteMany({}))
    );
    [kari, firma, owner] = await User.insertMany([
      { name: 'Kari Nordmann', email: 'kari@example.test', planType: 'private', password: 'x' },
      { name: 'Firma AS', email: 'post@firma.test', planType: 'business', password: 'x' },
      { name: 'Eier', email: 'eier@example.test', planType: 'private', password: 'x' },
    ]);
    plan = await SubscriptionPlan.create({
      name: 'Standard',
      price: 0,
      type: 'private',
      entitlements: { radius: 50, freeContact: 5 },
    });
    jobs = await Service.insertMany(
      ['Male stue', 'Flytte sofa', 'Klippe hekk', 'Bad'].map((title, i) => ({
        title,
        description: 'Testoppdrag',
        price: [3000, 12000, 15000, 20000][i],
        userId: owner._id,
        status: 'open',
        location: { type: 'Point', coordinates: [10.75, 59.91], city: 'Oslo' },
      }))
    );
    // Kari: 4 applications this period: 1 free (small job), 1 included, 1 extra, 1 released.
    const [free, included, extra, released] = await JobRequest.insertMany(
      jobs.map((job, i) => ({
        serviceId: job._id,
        customerId: kari._id,
        providerId: owner._id,
        status: i === 3 ? 'declined' : 'pending',
        createdAt: new Date(now.getTime() - (i + 1) * 3600 * 1000),
      }))
    );
    void free;
    await SubscriptionUsagePeriod.create({
      userId: kari._id,
      planId: plan._id,
      periodType: 'free',
      billingPeriodStart: start,
      billingPeriodEnd: end,
      includedContacts: 5,
      consumedIncludedContacts: 1,
      purchasedExtraContacts: 1,
      consumedExtraContacts: 1,
      contactOperations: [
        { operationId: `job-request:${included._id}`, status: 'consumed' },
        { operationId: `job-request:${extra._id}`, status: 'consumed' },
        { operationId: `job-request:${released._id}`, status: 'released' },
      ],
    });
    await ExtraContactPurchase.create({
      userId: kari._id,
      serviceId: jobs[2]._id,
      billingPeriodStart: start,
      stripeMode: 'test',
      amountMinor: 4900,
      status: 'consumed',
      expiresAt: end,
      paidAt: now,
      consumedAt: now,
      jobRequestId: extra._id,
    });
    // Firma: a period with nothing used; an old, ended period must not count as current.
    await SubscriptionUsagePeriod.insertMany([
      {
        userId: firma._id,
        periodType: 'paid',
        billingPeriodStart: start,
        billingPeriodEnd: end,
        includedContacts: 10,
      },
      {
        userId: firma._id,
        periodType: 'paid',
        billingPeriodStart: new Date(start.getTime() - 40 * 24 * 3600 * 1000),
        billingPeriodEnd: new Date(start.getTime() - 10 * 24 * 3600 * 1000),
        includedContacts: 10,
        consumedIncludedContacts: 7,
      },
    ]);
  });

  it('summarises the current period and lists each user', async () => {
    const res = await call(listContacts, {});
    expect(res.statusCode).toBe(200);
    expect(res.body.data.summary).toEqual({
      users: 2,
      included: 15,
      includedUsed: 1,
      extraPurchased: 1,
      extraUsed: 1,
      extraBoughtThisMonth: 1,
      extraRevenueThisMonthNok: 49,
    });
    const row = res.body.data.users.find((u) => u.user.name === 'Kari Nordmann');
    expect(row).toMatchObject({
      included: 5,
      includedUsed: 1,
      includedLeft: 4,
      extraPurchased: 1,
      extraUsed: 1,
      charged: 2,
      free: 1, // the small job: no operation at all
      plan: { name: 'Standard', type: 'private' },
    });
    expect(res.body.pagination).toMatchObject({ total: 2, page: 1 });
  });

  it('filters by name/e-mail and by private/business', async () => {
    const byName = await call(listContacts, { query: { search: 'firma' } });
    expect(byName.body.data.users.map((u) => u.user.name)).toEqual(['Firma AS']);
    const business = await call(listContacts, { query: { planType: 'business' } });
    expect(business.body.data.users.map((u) => u.user.planType)).toEqual(['business']);
    // A search is text, never a regex or an operator.
    const weird = await call(listContacts, { query: { search: '.*(' } });
    expect(weird.statusCode).toBe(200);
    expect(weird.body.data.users).toEqual([]);
    const ignored = await call(listContacts, { query: { planType: { $ne: 'x' } } });
    expect(ignored.body.data.users).toHaveLength(2);
  });

  it("a user's page: periods, how each application was paid, extra purchases", async () => {
    const res = await call(getUserContacts, { params: { userId: String(kari._id) } });
    expect(res.statusCode).toBe(200);
    const { periods, history, purchases } = res.body.data;
    expect(periods).toHaveLength(1);
    expect(periods[0]).toMatchObject({ charged: 2, free: 1, includedLeft: 4 });
    const kind = Object.fromEntries(history.map((h) => [h.job.title, h.contact]));
    expect(kind).toEqual({
      'Male stue': 'free',
      'Flytte sofa': 'included',
      'Klippe hekk': 'extra',
      Bad: 'released',
    });
    expect(purchases).toEqual([
      expect.objectContaining({
        status: 'consumed',
        amountNok: 49,
        job: expect.objectContaining({ title: 'Klippe hekk' }),
        // The old one-contact record names its one application.
        jobRequestIds: [history.find((h) => h.job.title === 'Klippe hekk').id],
      }),
    ]);
  });

  it('bad or unknown user id', async () => {
    expect((await call(getUserContacts, { params: { userId: 'nope' } })).statusCode).toBe(400);
    const missing = new mongoose.Types.ObjectId().toString();
    expect((await call(getUserContacts, { params: { userId: missing } })).statusCode).toBe(404);
  });
  it('applying again to a job already paid for shows as reused, not free', async () => {
    // A second application by Kari to "Flytte sofa", which the plan already paid for (the
    // pending one blocks another pending, so this one is accepted).
    await JobRequest.create({
      serviceId: jobs[1]._id,
      customerId: kari._id,
      providerId: owner._id,
      status: 'accepted',
      createdAt: now,
    });
    const res = await call(getUserContacts, { params: { userId: String(kari._id) } });
    const kinds = res.body.data.history.map((h) => [h.job.title, h.contact]);
    expect(kinds[0]).toEqual(['Flytte sofa', 'reused']);
    expect(kinds).toContainEqual(['Male stue', 'free']);
  });

  it('GET /api/stripe/v2/contacts: only the caller\x27s own data, no admin fields', async () => {
    const res = await call(getMyContacts, { user: { _id: kari._id } });
    expect(res.statusCode).toBe(200);
    expect(res.body.history).toHaveLength(4);
    expect(res.body.periods[0]).toMatchObject({ includedLeft: 4, charged: 2 });
    expect(res.body.purchases).toHaveLength(1);
    expect(res.body.purchases[0]).not.toHaveProperty('stripeMode');
    expect(res.body).not.toHaveProperty('user');

    // Someone else sees none of Kari's rows.
    const other = await call(getMyContacts, { user: { _id: firma._id } });
    expect(other.statusCode).toBe(200);
    expect(other.body.history).toEqual([]);
    expect(other.body.purchases).toEqual([]);

    expect((await call(getMyContacts, {})).statusCode).toBe(401);
  });
});
