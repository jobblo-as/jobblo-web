/**
 * Client rule 2026-12-07: «Both parties agree in the app (payout, refund or split) → executed
 * as agreed», against a REAL MongoDB. One side proposes, only the other side accepts or
 * declines, an accepted proposal runs once through the admin's resolveDispute (mocked: its
 * money path has its own tests), and a refused one stands again. Opt-in:
 *   SAFEPAY_REAL_MONGO_URI=mongodb://127.0.0.1:27017/jobblo-agreement-test npx jest disputeAgreement
 */
const resolved = [];
let answer = { status: 200, body: { success: true } };
jest.mock('../controllers/admin/disputesAdminController', () => ({
  resolveDispute: jest.fn(async (req, res) => {
    resolved.push(req);
    return res.status(answer.status).json(answer.body);
  }),
}));
jest.mock('../services/notifications', () => ({ notify: jest.fn(async () => {}) }));

const mongoose = require('mongoose');
const Order = require('../models/Order');
const Dispute = require('../models/Dispute');
const { notify } = require('../services/notifications');
const disputes = require('../controllers/disputeController');

const uri = process.env.SAFEPAY_REAL_MONGO_URI;
jest.setTimeout(30_000);
const run =
  uri && /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[\w-]+-test(\?.*)?$/.test(uri)
    ? describe
    : describe.skip;

const oid = () => new mongoose.Types.ObjectId();
const CUSTOMER = oid();
const PROVIDER = oid();
let order;
let dispute;

function fakeRes() {
  const res = { statusCode: 200, body: null };
  res.status = (c) => {
    res.statusCode = c;
    return res;
  };
  res.json = (b) => {
    res.body = b;
    return res;
  };
  return res;
}
const call = async (handler, user, body = {}) => {
  const res = fakeRes();
  await handler(
    { params: { orderId: String(order._id) }, userId: String(user), body, headers: {} },
    res
  );
  return res;
};
const agreementOf = async () => (await Dispute.findById(dispute._id).lean()).agreement;

run('the parties settle a dispute themselves (real MongoDB)', () => {
  beforeAll(async () => {
    // Its own database: the real-Mongo suites run side by side and drop theirs at the end.
    await mongoose.connect(uri, { dbName: 'jobblo-test-dispute-agreement' });
  });
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  beforeEach(async () => {
    resolved.length = 0;
    answer = { status: 200, body: { success: true } };
    jest.clearAllMocks();
    await Promise.all([Order.deleteMany({}), Dispute.deleteMany({})]);
    order = {
      _id: oid(),
      customerId: CUSTOMER,
      providerId: PROVIDER,
      serviceId: oid(),
      status: 'disputed',
      paymentStatus: 'paid',
      paymentMethod: 'safepay',
      agreedPrice: 1000,
      history: [],
    };
    await Order.collection.insertOne(order);
    dispute = {
      _id: oid(),
      orderId: order._id,
      openedBy: CUSTOMER,
      openedAgainst: PROVIDER,
      openedByRole: 'customer',
      reasonCategory: 'work_not_completed',
      title: 'Ikke ferdig',
      description: 'Halve jobben',
      status: 'under_review',
      openedAt: new Date(),
      agreement: null,
    };
    await Dispute.collection.insertOne(dispute);
  });

  it('a split is proposed by one side and carried out once when the other accepts', async () => {
    const proposed = await call(disputes.proposeAgreement, CUSTOMER, {
      outcome: 'split_payment',
      providerAmount: 600,
    });
    expect(proposed.statusCode).toBe(200);
    expect(await agreementOf()).toMatchObject({
      status: 'proposed',
      outcome: 'split_payment',
      providerAmount: 600,
      customerAmount: 400, // the rest of the job price back to the customer
      proposedByRole: 'customer',
    });
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ userId: PROVIDER }));

    // The proposer cannot accept their own proposal.
    expect((await call(disputes.acceptAgreement, CUSTOMER)).statusCode).toBe(409);

    const [first, second] = await Promise.all([
      call(disputes.acceptAgreement, PROVIDER),
      call(disputes.acceptAgreement, PROVIDER),
    ]);
    expect([first.statusCode, second.statusCode].sort()).toEqual([200, 409]);
    expect(resolved).toHaveLength(1);
    expect(resolved[0].body).toEqual({
      outcome: 'split_payment',
      reason: 'Partene ble enige i appen.',
      customerAmount: 400,
      providerAmount: 600,
    });
    expect(resolved[0].user._id).toBeNull();
    expect((await agreementOf()).status).toBe('accepted');
  });

  it('release or full refund carry no amounts; the money path decides them', async () => {
    await call(disputes.proposeAgreement, PROVIDER, { outcome: 'full_refund_to_customer' });
    await call(disputes.acceptAgreement, CUSTOMER);
    expect(resolved[0].body).toEqual({
      outcome: 'full_refund_to_customer',
      reason: 'Partene ble enige i appen.',
    });
  });

  it('the other side can decline; then either side may propose again', async () => {
    await call(disputes.proposeAgreement, CUSTOMER, { outcome: 'release_to_provider' });
    // The other side cannot overwrite a waiting proposal with their own.
    expect(
      (await call(disputes.proposeAgreement, PROVIDER, { outcome: 'full_refund_to_customer' }))
        .statusCode
    ).toBe(409);
    expect((await call(disputes.declineAgreement, CUSTOMER)).statusCode).toBe(409); // own
    expect((await call(disputes.declineAgreement, PROVIDER)).statusCode).toBe(200);
    expect((await agreementOf()).status).toBe('declined');
    expect(
      (await call(disputes.proposeAgreement, PROVIDER, { outcome: 'full_refund_to_customer' }))
        .statusCode
    ).toBe(200);
    expect(resolved).toHaveLength(0);
  });

  it('refused by the money path (e.g. a bank chargeback): the proposal stands again', async () => {
    await call(disputes.proposeAgreement, CUSTOMER, { outcome: 'release_to_provider' });
    answer = { status: 409, body: { message: 'Ordren har en åpen Stripe-chargeback.' } };
    const res = await call(disputes.acceptAgreement, PROVIDER);
    expect(res.statusCode).toBe(409);
    expect(res.body.message).toContain('chargeback');
    expect((await agreementOf()).status).toBe('proposed');
  });

  it('the dispute is served with the job price (the app has no order on that screen)', async () => {
    const res = await call(disputes.getDisputeByOrder, PROVIDER);
    expect(res.body.dispute.jobPrice).toBe(1000);
  });

  it('bad input and outsiders are refused', async () => {
    const stranger = oid();
    expect(
      (await call(disputes.proposeAgreement, stranger, { outcome: 'release_to_provider' }))
        .statusCode
    ).toBe(403);
    for (const body of [
      { outcome: 'no_action' },
      { outcome: { $ne: null } },
      { outcome: 'split_payment', providerAmount: 1000 }, // all of it: that is a release
      { outcome: 'split_payment', providerAmount: 0 },
      { outcome: 'split_payment', providerAmount: 12.5 },
      { outcome: 'split_payment', providerAmount: '600' },
    ]) {
      expect((await call(disputes.proposeAgreement, CUSTOMER, body)).statusCode).toBe(400);
    }
    // No active dispute: nothing to agree on.
    await Dispute.updateOne({ _id: dispute._id }, { $set: { status: 'resolved' } });
    expect(
      (await call(disputes.proposeAgreement, CUSTOMER, { outcome: 'release_to_provider' }))
        .statusCode
    ).toBe(404);
  });
});
