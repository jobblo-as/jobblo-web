/**
 * Admin "Promotering" (promotionsAdminController) against a REAL MongoDB: active «Haster»
 * posts with start and expiry (purchased and admin-set), and the purchase list. Opt-in:
 *   SAFEPAY_REAL_MONGO_URI=mongodb://127.0.0.1:27017/jobblo-admin-promotions-test npx jest adminPromotions
 * The database name must end in "-test"; it is dropped afterwards. Records are inserted raw.
 */
const mongoose = require('mongoose');
const UrgentPurchase = require('../models/UrgentPurchase');
const Service = require('../models/Service');
const User = require('../models/User');
const PromotionPurchase = require('../models/PromotionPurchase');
const {
  listActive,
  listPurchases,
  listVippsActive,
  listVippsPurchases,
} = require('../controllers/admin/promotionsAdminController');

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

const HOUR = 3600 * 1000;

run('admin promotions (real MongoDB)', () => {
  const now = new Date();
  const owner = new mongoose.Types.ObjectId();
  const ids = {
    app: new mongoose.Types.ObjectId(),
    web: new mongoose.Types.ObjectId(),
    admin: new mongoose.Types.ObjectId(),
    over: new mongoose.Types.ObjectId(),
  };

  beforeAll(() => mongoose.connect(uri, { dbName: 'jobblo-test-admin-promotions' }));
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  beforeEach(async () => {
    await Promise.all([UrgentPurchase, Service, User].map((M) => M.deleteMany({})));
    await User.collection.insertOne({ _id: owner, name: 'Eier', email: 'eier@example.test' });
    await Service.collection.insertMany([
      {
        _id: ids.app,
        title: 'App-jobb',
        status: 'open',
        userId: owner,
        urgent: true,
        urgentUntil: new Date(now.getTime() + 2 * HOUR),
      },
      {
        _id: ids.web,
        title: 'Web-jobb',
        status: 'open',
        userId: owner,
        urgent: true,
        urgentUntil: new Date(now.getTime() + 48 * HOUR),
      },
      {
        _id: ids.admin,
        title: 'Admin-jobb',
        status: 'open',
        userId: owner,
        urgent: true,
        urgentUntil: null,
      },
      {
        _id: ids.over,
        title: 'Utløpt',
        status: 'open',
        userId: owner,
        urgent: true,
        urgentUntil: new Date(now.getTime() - HOUR),
      },
    ]);
    const paidAt = new Date(now.getTime() - 70 * HOUR);
    const consumedAt = new Date(now.getTime() - 24 * HOUR);
    await UrgentPurchase.collection.insertMany([
      // The app pays for a published job: the mark starts at payment.
      {
        userId: owner,
        serviceId: ids.app,
        status: 'paid',
        amountMinor: 3900,
        stripeMode: 'live',
        paidAt,
        createdAt: paidAt,
      },
      // The web pays first and claims it on publishing: the mark starts then.
      {
        userId: owner,
        serviceId: ids.web,
        status: 'consumed',
        amountMinor: 3900,
        stripeMode: 'live',
        paidAt,
        consumedAt,
        createdAt: paidAt,
      },
      // Prepaid, not used yet.
      {
        userId: owner,
        serviceId: null,
        status: 'paid',
        amountMinor: 3900,
        stripeMode: 'test',
        paidAt: now,
        createdAt: now,
      },
      {
        userId: owner,
        serviceId: null,
        status: 'expired',
        amountMinor: 3900,
        stripeMode: 'live',
        createdAt: now,
      },
    ]);
  });

  it('active posts: start, expiry, source; expired ones left out', async () => {
    const res = await call(listActive);
    expect(res.statusCode).toBe(200);
    const { summary, rows } = res.body.data;
    expect(summary).toEqual({ active: 3, expiringWithin24h: 1, neverExpires: 1, unusedPrepaid: 1 });
    const byTitle = Object.fromEntries(rows.map((r) => [r.job.title, r]));
    expect(byTitle).not.toHaveProperty('Utløpt');
    expect(byTitle['App-jobb']).toMatchObject({
      source: 'purchase',
      amountNok: 39,
      neverExpires: false,
    });
    expect(new Date(byTitle['App-jobb'].start).getTime()).toBe(now.getTime() - 70 * HOUR);
    expect(new Date(byTitle['Web-jobb'].start).getTime()).toBe(now.getTime() - 24 * HOUR);
    expect(byTitle['Admin-jobb']).toMatchObject({
      source: 'admin',
      start: null,
      expiry: null,
      neverExpires: true,
    });
    // Soonest expiry first, the never-expiring one last.
    expect(rows[0].job.title).toBe('App-jobb');
    expect(res.body.data.durationMinutes).toBeGreaterThan(0);
  });

  it('purchases: newest first, status filter, unknown status ignored', async () => {
    const all = await call(listPurchases);
    expect(all.body.pagination).toMatchObject({ total: 4, page: 1 });
    expect(all.body.data.purchases[0]).toMatchObject({ amountNok: 39 });
    const used = await call(listPurchases, { status: 'consumed' });
    expect(used.body.data.purchases).toHaveLength(1);
    expect(used.body.data.purchases[0]).toMatchObject({
      status: 'consumed',
      job: expect.objectContaining({ title: 'Web-jobb' }),
      user: expect.objectContaining({ name: 'Eier' }),
    });
    expect((await call(listPurchases, { status: { $ne: 'x' } })).body.pagination.total).toBe(4);
  });

  describe('Fremheving (Vipps)', () => {
    const vipps = {
      paid: new mongoose.Types.ObjectId(),
      hand: new mongoose.Types.ObjectId(),
      over: new mongoose.Types.ObjectId(),
    };
    const purchase = (over) => ({
      userId: owner,
      reference: `jobblo-promo-${new mongoose.Types.ObjectId()}`,
      vippsMode: 'test',
      amountMinor: 1500,
      durationMinutes: 1440,
      createdAt: now,
      ...over,
    });
    beforeEach(async () => {
      await PromotionPurchase.deleteMany({});
      await Service.collection.insertMany([
        {
          _id: vipps.paid,
          title: 'Sponset jobb',
          status: 'open',
          userId: owner,
          promoted: true,
          promotedUntil: new Date(now.getTime() + 3 * HOUR),
        },
        // Set by hand in the admin: no payment, no end.
        { _id: vipps.hand, title: 'Håndsatt', status: 'open', userId: owner, promoted: true },
        {
          _id: vipps.over,
          title: 'Utløpt',
          status: 'open',
          userId: owner,
          promoted: true,
          promotedUntil: new Date(now.getTime() - HOUR),
        },
      ]);
      await PromotionPurchase.collection.insertMany([
        purchase({
          serviceId: vipps.paid,
          status: 'paid',
          paidAt: now,
          promotedFrom: new Date(now.getTime() - 21 * HOUR),
          promotedUntil: new Date(now.getTime() + 3 * HOUR),
        }),
        purchase({ serviceId: null, prepaid: true, status: 'authorized', authorizedAt: now }),
        purchase({ serviceId: vipps.over, status: 'pending' }),
        purchase({ serviceId: vipps.over, status: 'expired', endedAt: now }),
      ]);
    });

    it('active: start and expiry from the payment, hand-set marks flagged, ran out left out', async () => {
      const res = await call(listVippsActive);
      expect(res.statusCode).toBe(200);
      const { rows, summary, priceNok, durationMinutes } = res.body.data;
      expect(priceNok).toBe(15);
      expect(durationMinutes).toBe(1440);
      expect(rows.map((r) => r.job.title)).toEqual(['Sponset jobb', 'Håndsatt']);
      expect(rows[0]).toMatchObject({ source: 'purchase', amountNok: 15, vippsMode: 'test' });
      expect(new Date(rows[0].start).getTime()).toBe(now.getTime() - 21 * HOUR);
      expect(rows[1]).toMatchObject({ source: 'admin', neverExpires: true, start: null });
      expect(summary).toMatchObject({
        active: 2,
        expiringWithin24h: 1,
        neverExpires: 1,
        reservedUnused: 1,
        inProgress: 1,
        paidThisMonth: 1,
        revenueThisMonthNok: 15,
      });
    });

    it('payments: newest first, status filter, no Mongo operator through the filter', async () => {
      const all = await call(listVippsPurchases);
      expect(all.body.pagination.total).toBe(4);
      const reserved = await call(listVippsPurchases, { status: 'authorized' });
      expect(reserved.body.data.purchases).toEqual([
        expect.objectContaining({ status: 'authorized', prepaid: true, job: null, amountNok: 15 }),
      ]);
      const paid = (await call(listVippsPurchases, { status: 'paid' })).body.data.purchases[0];
      expect(paid).toMatchObject({
        job: { title: 'Sponset jobb' },
        user: expect.objectContaining({ name: 'Eier' }),
      });
      expect(paid.expiry).toBeTruthy();
      expect((await call(listVippsPurchases, { status: { $ne: 'x' } })).body.pagination.total).toBe(
        4
      );
    });
  });
});
