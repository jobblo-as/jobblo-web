/**
 * The extra-contact balance (v2ExtraContacts.consumeExtraContact) against a REAL MongoDB
 * replica set: oldest purchase first (one bought from this job's page before that), several
 * contacts per purchase, records from before the balance, the ContactUnlock cooldown, and two
 * applications racing for the last contact. Opt-in:
 *   SAFEPAY_REAL_MONGO_URI=mongodb://127.0.0.1:27017/jobblo-extra-balance-test npx jest extraContactBalance
 * The database name must end in "-test"; it is dropped afterwards.
 */
const mongoose = require('mongoose');
const ExtraContactPurchase = require('../models/ExtraContactPurchase');
const SubscriptionUsagePeriod = require('../models/SubscriptionUsagePeriod');
const { consumeExtraContact, extraBalance } = require('../services/subscriptions/v2ExtraContacts');

const uri = process.env.SAFEPAY_REAL_MONGO_URI;
const run =
  uri && /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[\w-]+-test(\?.*)?$/.test(uri)
    ? describe
    : describe.skip;

const id = () => new mongoose.Types.ObjectId();
const DAY = 24 * 3600 * 1000;

run('extra-contact balance (real MongoDB)', () => {
  const userId = id();
  let usage;

  beforeAll(async () => {
    await mongoose.connect(uri, { dbName: 'jobblo-test-extra-balance' });
    await Promise.all([ExtraContactPurchase, SubscriptionUsagePeriod].map((M) => M.init()));
  });
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  beforeEach(async () => {
    await Promise.all([ExtraContactPurchase, SubscriptionUsagePeriod].map((M) => M.deleteMany({})));
    usage = await SubscriptionUsagePeriod.create({
      userId,
      periodType: 'free',
      billingPeriodStart: new Date(Date.now() - 5 * DAY),
      billingPeriodEnd: new Date(Date.now() + 25 * DAY),
      includedContacts: 5,
      consumedIncludedContacts: 5,
    });
  });

  const buy = (over = {}) =>
    ExtraContactPurchase.create({
      userId,
      billingPeriodStart: new Date(Date.now() - 40 * DAY),
      stripeMode: 'test',
      amountMinor: 4900 * (over.quantity || 1),
      expiresAt: new Date(),
      status: 'paid',
      paidAt: new Date(Date.now() - DAY),
      ...over,
    });
  // One application: consumes inside a transaction, as createJobRequest does.
  const apply = async ({ serviceId = id(), cooldownMinutes = 0, now = new Date() } = {}) => {
    const jobRequestId = id();
    const session = await mongoose.startSession();
    try {
      let result;
      await session.withTransaction(async () => {
        result = await consumeExtraContact(
          {
            userId,
            serviceId,
            jobRequestId,
            usagePeriodId: usage._id,
            operationId: `job-request:${jobRequestId}`,
            cooldownMinutes,
            now,
          },
          { session }
        );
      });
      return { ...result, jobRequestId };
    } finally {
      await session.endSession();
    }
  };

  it('uses the oldest purchase first, several contacts per purchase, then marks it used up', async () => {
    const older = await buy({ quantity: 2, paidAt: new Date(Date.now() - 3 * DAY) });
    const newer = await buy({ quantity: 1, paidAt: new Date(Date.now() - DAY) });
    expect(await extraBalance(userId)).toBe(3);

    const first = await apply();
    const second = await apply();
    expect(first.used && second.used).toBe(true);
    const o = await ExtraContactPurchase.findById(older._id).lean();
    expect(o).toMatchObject({ status: 'consumed', consumedCount: 2 });
    expect(o.jobRequestIds.map(String)).toEqual([
      String(first.jobRequestId),
      String(second.jobRequestId),
    ]);
    expect((await ExtraContactPurchase.findById(newer._id).lean()).status).toBe('paid');
    expect(await extraBalance(userId)).toBe(1);

    const u = await SubscriptionUsagePeriod.findById(usage._id).lean();
    expect(u.consumedExtraContacts).toBe(2);
    expect(u.consumedIncludedContacts).toBe(5); // included untouched
    expect(u.contactOperations.map((op) => op.operationId)).toEqual([
      `job-request:${first.jobRequestId}`,
      `job-request:${second.jobRequestId}`,
    ]);

    await apply();
    expect(await apply()).toMatchObject({ used: false });
    expect(await extraBalance(userId)).toBe(0);
  });

  it("a contact bought from this job's page goes before older ones", async () => {
    const serviceId = id();
    const older = await buy({ paidAt: new Date(Date.now() - 3 * DAY) });
    const forJob = await buy({ serviceId });
    await apply({ serviceId });
    expect((await ExtraContactPurchase.findById(forJob._id).lean()).status).toBe('consumed');
    expect((await ExtraContactPurchase.findById(older._id).lean()).status).toBe('paid');
  });

  it('a record from before the balance (no quantity) holds exactly one contact', async () => {
    await ExtraContactPurchase.collection.insertOne({
      userId,
      serviceId: id(),
      billingPeriodStart: new Date(),
      stripeMode: 'test',
      amountMinor: 4900,
      currency: 'nok',
      status: 'paid',
      expiresAt: new Date(),
      paidAt: new Date(),
    });
    expect(await extraBalance(userId)).toBe(1);
    expect(await apply()).toMatchObject({ used: true });
    expect(await apply()).toMatchObject({ used: false });
    const [row] = await ExtraContactPurchase.find({ userId }).lean();
    expect(row).toMatchObject({ status: 'consumed', consumedCount: 1 });
  });

  it('ContactUnlock: the next extra contact waits; the balance stays', async () => {
    await buy({ quantity: 2 });
    const now = new Date();
    expect(await apply({ cooldownMinutes: 60, now })).toMatchObject({ used: true });
    const waiting = await apply({
      cooldownMinutes: 60,
      now: new Date(now.getTime() + 10 * 60_000),
    });
    expect(waiting.used).toBe(false);
    expect(waiting.unlockAt.getTime()).toBe(now.getTime() + 60 * 60_000);
    expect(await extraBalance(userId)).toBe(1);
    const later = await apply({ cooldownMinutes: 60, now: new Date(now.getTime() + 61 * 60_000) });
    expect(later.used).toBe(true);
  });

  it('two applications racing for the last contact: exactly one gets it', async () => {
    await buy({ quantity: 1 });
    const results = await Promise.all([apply(), apply(), apply()]);
    expect(results.filter((r) => r.used)).toHaveLength(1);
    expect(await extraBalance(userId)).toBe(0);
    const u = await SubscriptionUsagePeriod.findById(usage._id).lean();
    expect(u.consumedExtraContacts).toBe(1);
  });
});
