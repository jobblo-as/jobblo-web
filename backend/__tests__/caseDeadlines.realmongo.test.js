/**
 * Client rules 2026-12-07, against a REAL MongoDB: a dispute with no agreement within 30 days is
 * refunded to the customer (through the admin's own resolveDispute, mocked here: its money path
 * has its own tests), and money held after 80 days alerts the super admins, once. Opt-in:
 *   SAFEPAY_REAL_MONGO_URI=mongodb://127.0.0.1:27017/jobblo-deadlines-test npx jest caseDeadlines
 */
const calls = [];
let answer = { status: 200, body: { success: true } };
jest.mock('../controllers/admin/disputesAdminController', () => ({
  resolveDispute: jest.fn(async (req, res) => {
    calls.push(req);
    return res.status(answer.status).json(answer.body);
  }),
}));
jest.mock('../utils/errorLogger', () => ({ logApplicationError: jest.fn(async () => {}) }));

const mongoose = require('mongoose');
const Dispute = require('../models/Dispute');
const Order = require('../models/Order');
const User = require('../models/User');
const Notification = require('../models/Notification');
const {
  autoRefundStaleDisputes,
  alertLongOpenCases,
} = require('../services/safepay/caseDeadlines');

const uri = process.env.SAFEPAY_REAL_MONGO_URI;
jest.setTimeout(30_000);
const run =
  uri && /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[\w-]+-test(\?.*)?$/.test(uri)
    ? describe
    : describe.skip;

const DAY = 24 * 3600 * 1000;
const oid = () => new mongoose.Types.ObjectId();
const daysAgo = (d) => new Date(Date.now() - d * DAY);

async function dispute(fields) {
  const doc = { _id: oid(), orderId: oid(), status: 'open', openedAt: daysAgo(31), ...fields };
  await Dispute.collection.insertOne(doc);
  return doc;
}
async function order(fields) {
  const doc = {
    _id: oid(),
    customerId: oid(),
    providerId: oid(),
    serviceId: oid(),
    status: 'in_progress',
    paymentStatus: 'paid',
    paymentMethod: 'safepay',
    agreedPrice: 1000,
    paymentConfirmedAt: daysAgo(81),
    longOpenAlertedAt: null,
    history: [],
    ...fields,
  };
  await Order.collection.insertOne(doc);
  return doc;
}

run('fixed rules for held money (real MongoDB)', () => {
  beforeAll(async () => {
    // Its own database: the real-Mongo suites run side by side and drop theirs at the end.
    await mongoose.connect(uri, { dbName: 'jobblo-test-case-deadlines' });
  });
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  beforeEach(async () => {
    calls.length = 0;
    answer = { status: 200, body: { success: true } };
    await Promise.all([
      Dispute.deleteMany({}),
      Order.deleteMany({}),
      User.deleteMany({}),
      Notification.deleteMany({}),
    ]);
  });

  it('30 days without agreement: a full refund to the customer, by the system', async () => {
    const stale = await dispute({ status: 'waiting_for_provider' });
    await dispute({ openedAt: daysAgo(29) }); // inside the window
    await dispute({ status: 'resolved', resolution: { outcome: 'no_action' } }); // decided
    await dispute({ resolution: { outcome: 'partial_refund', moneyState: 'failed' } }); // admin's

    expect(await autoRefundStaleDisputes()).toEqual({ due: 1, refunded: 1, skipped: 0 });
    expect(calls).toHaveLength(1);
    expect(calls[0].params.disputeId).toBe(String(stale._id));
    expect(calls[0].body).toEqual({
      outcome: 'full_refund_to_customer',
      reason: 'Automatisk refusjon: ingen enighet innen 30 dager (fast regel).',
    });
    expect(calls[0].user._id).toBeNull(); // the system, not an admin
  });

  it('refused by the money path (e.g. an open bank chargeback): skipped, tried again later', async () => {
    await dispute({});
    answer = { status: 409, body: { message: 'Ordren har en åpen Stripe-chargeback.' } };
    expect(await autoRefundStaleDisputes()).toEqual({ due: 1, refunded: 0, skipped: 1 });
  });

  it('80 days with the money held: every super admin is alerted, once', async () => {
    const admins = [
      { _id: oid(), name: 'A', email: 'a@test.no', role: 'superAdmin' },
      { _id: oid(), name: 'B', email: 'b@test.no', role: 'superAdmin' },
    ];
    await User.collection.insertMany(admins);
    const held = await order({ status: 'disputed' });
    await order({ paymentConfirmedAt: daysAgo(79) }); // not yet
    await order({ status: 'completed' }); // paid out
    await order({ paymentMethod: 'direct', paymentStatus: 'unpaid' }); // no SafePay money
    await order({ paymentStatus: 'refunded', status: 'cancelled' }); // refunded

    expect(await alertLongOpenCases()).toEqual({ alerted: 1 });
    const notes = await Notification.find({ type: 'alert' }).lean();
    expect(notes.map((n) => String(n.userId)).sort()).toEqual(
      admins.map((a) => String(a._id)).sort()
    );
    expect(notes[0].content).toContain('over 80 dager');
    expect(String(notes[0].orderId)).toBe(String(held._id));
    expect((await Order.findById(held._id).lean()).longOpenAlertedAt).toBeTruthy();
    // Once.
    expect(await alertLongOpenCases()).toEqual({ alerted: 0 });
    expect(await Notification.countDocuments({ type: 'alert' })).toBe(2);
  });
});
