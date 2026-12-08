/**
 * Scan3 admin fixes (A-5/A-6, A-7, A-15, A-17, A-18, A-20) against a REAL MongoDB. Opt-in:
 *   SAFEPAY_REAL_MONGO_URI=mongodb://127.0.0.1:27017/jobblo-scan3-admin-test npx jest scan3AdminFixes
 */
jest.mock('../services/admin/activityService', () => ({ logActivity: async () => {} }));

const mongoose = require('mongoose');
const User = require('../models/User');
const Order = require('../models/Order');
require('../models/Service'); // populated by the SafePay list
const Dispute = require('../models/Dispute');
const JobReport = require('../models/JobReport');
const ChatReport = require('../models/ChatReport');
const StripePaymentIncident = require('../models/StripePaymentIncident');
const { verifyUser } = require('../controllers/admin/usersAdminController');
const { updateStatus } = require('../controllers/admin/jobReportsAdminController');
const { createDisputeFromReport } = require('../controllers/admin/chatReportsAdminController');
const {
  getSafePayList,
  getSafePaySummary,
} = require('../controllers/admin/safePayAdminController');
const { getDisputesSummary } = require('../controllers/admin/disputesAdminController');
const incidents = require('../controllers/admin/stripePaymentIncidentController');

const uri = process.env.SAFEPAY_REAL_MONGO_URI;
jest.setTimeout(30_000);
const run =
  uri && /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[\w-]+-test(\?.*)?$/.test(uri)
    ? describe
    : describe.skip;

const id = () => new mongoose.Types.ObjectId();
function fakeRes() {
  const res = { statusCode: 200, body: null, set: () => res };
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
const admin = { _id: id(), role: 'superAdmin' };
const call = async (handler, req) => {
  const res = fakeRes();
  await handler(
    { headers: {}, params: {}, body: {}, query: {}, user: admin, get: () => 'jest', ...req },
    res,
    (err) => {
      throw err;
    }
  );
  return res;
};
const user = (over = {}) => ({
  _id: id(),
  name: 'Test',
  email: `${new mongoose.Types.ObjectId()}@example.test`,
  password: 'x'.repeat(20),
  ...over,
});

run('scan3 admin fixes (real MongoDB)', () => {
  beforeAll(async () => {
    await mongoose.connect(uri, { dbName: 'jobblo-test-scan3-admin' });
  });
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  beforeEach(async () => {
    await Promise.all(
      [User, Order, Dispute, JobReport, ChatReport, StripePaymentIncident].map((m) =>
        m.deleteMany({})
      )
    );
  });

  test('A-7: an anonymised account is not verified; an inactive one is not reactivated', async () => {
    const [gone, off, ok] = await User.create([
      user({ isDeleted: true, accountStatus: 'active' }),
      user({ accountStatus: 'inactive' }),
      user({ accountStatus: 'active' }),
    ]);
    const res = await call(verifyUser, { params: { id: String(gone._id) } });
    expect(res.statusCode).toBe(409);
    expect((await User.findById(gone._id).lean()).verified).not.toBe(true);

    expect((await call(verifyUser, { params: { id: String(off._id) } })).statusCode).toBe(200);
    const offAfter = await User.findById(off._id).lean();
    expect(offAfter).toMatchObject({ verified: true, accountStatus: 'inactive' });

    expect((await call(verifyUser, { params: { id: String(ok._id) } })).statusCode).toBe(200);
    expect((await User.findById(ok._id).lean()).accountStatus).toBe('verified');
  });

  test('A-18: reopening a job report keeps the earlier decision in history', async () => {
    const decidedAt = new Date('2026-11-01T10:00:00Z');
    const decider = id();
    const report = await JobReport.create({
      serviceId: id(),
      reportedBy: id(),
      reportedUser: id(),
      reportType: 'spam',
      description: 'Spam',
      status: 'resolved',
      resolutionNote: 'Fjernet annonsen',
      resolvedBy: decider,
      resolvedAt: decidedAt,
    });
    const params = { reportId: String(report._id) };
    const reopen = await call(updateStatus, {
      params,
      body: { status: 'under_review', note: 'Ny info' },
    });
    expect(reopen.statusCode).toBe(200);
    const again = await call(updateStatus, { params, body: { status: 'dismissed', note: 'Ok' } });
    expect(again.statusCode).toBe(200);

    const saved = await JobReport.findById(report._id).lean();
    expect(saved.history.map((h) => h.status)).toEqual(['resolved', 'under_review', 'dismissed']);
    expect(saved.history[0]).toMatchObject({ note: 'Fjernet annonsen', at: decidedAt });
    expect(String(saved.history[0].by)).toBe(String(decider));
    expect(saved.resolutionNote).toBe('Ok');
  });

  test('A-20: no dispute from a closed chat report', async () => {
    const report = await ChatReport.create({
      chatId: id(),
      scope: 'chat',
      reportedBy: id(),
      reportedUser: id(),
      reportType: ChatReport.schema.path('reportType').enumValues[0],
      title: 'Svindel',
      description: 'Ba om betaling utenfor Jobblo',
      status: 'resolved',
      orderId: id(),
    });
    const res = await call(createDisputeFromReport, { params: { reportId: String(report._id) } });
    expect(res.statusCode).toBe(409);
    expect(await Dispute.countDocuments()).toBe(0);
  });

  test('A-5/A-6: the SafePay list and totals leave direct hires out; filters are allowlisted', async () => {
    const order = (paymentMethod, status, paymentStatus) => ({
      serviceId: id(),
      customerId: id(),
      providerId: id(),
      status,
      paymentStatus,
      paymentMethod,
      agreedPrice: 1000,
    });
    await Order.create([
      order('safepay', 'ready_for_review', 'paid'),
      order('safepay', 'completed', 'partially_refunded'),
      order('direct', 'completed', 'unpaid'),
    ]);
    const rows = async (query = {}) => (await call(getSafePayList, { query })).body.data.contracts;
    expect(await rows()).toHaveLength(2);
    expect(await rows({ status: 'ready_for_review' })).toHaveLength(1);
    expect(await rows({ paymentStatus: 'partially_refunded' })).toHaveLength(1);
    // An operator object is ignored, not used as a filter.
    expect(await rows({ status: { $ne: 'x' } })).toHaveLength(2);

    const summary = await call(getSafePaySummary, {});
    expect(summary.body.data.orders.total).toBe(2);
  });

  test('A-17: the disputes summary counts evidence_submitted as active', async () => {
    const dispute = (status, priority, assignedAdminId = null) => ({
      orderId: id(),
      openedBy: id(),
      openedAgainst: id(),
      reasonCategory: 'poor_quality',
      title: 'Dårlig arbeid',
      description: 'Dårlig arbeid',
      status,
      priority,
      assignedAdminId,
    });
    await Dispute.create([
      dispute('evidence_submitted', 'high'),
      dispute('open', 'low', admin._id),
      dispute('resolved', 'critical'),
    ]);
    const res = await call(getDisputesSummary, {});
    expect(res.body.data).toMatchObject({
      evidence_submitted: 1,
      unassigned: 1,
      high_priority: 1,
    });
  });

  test('A-15: the incidents list ignores a status that is not on the allowlist', async () => {
    const base = { eventType: 'payment_intent.succeeded', kind: 'unmatched', livemode: false };
    await StripePaymentIncident.create([
      { ...base, eventId: 'evt_a', status: 'manual_review' },
      { ...base, eventId: 'evt_b', status: 'reconciled' },
    ]);
    const res = await call(incidents.list, { query: { status: { $ne: 'manual_review' } } });
    expect(res.body.items.map((i) => i.status)).toEqual(['manual_review']);
    const done = await call(incidents.list, { query: { status: 'reconciled' } });
    expect(done.body.items.map((i) => i.status)).toEqual(['reconciled']);
  });
});
