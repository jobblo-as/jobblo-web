/**
 * Hiring without SafePay ("Velg uten SafePay") against a REAL MongoDB: the order is a direct
 * one, no money path accepts it, and it ends completed or cancelled (listing reopened).
 * Opt-in:
 *   SAFEPAY_REAL_MONGO_URI=mongodb://127.0.0.1:27017/jobblo-direct-hire-test npx jest directHire
 * The database name must end in "-test"; it is dropped afterwards.
 */
// Stripe is reachable for the checkout guard to be reached; it must refuse before any call.
jest.mock('../config/stripe', () => ({
  ...jest.requireActual('../config/stripe'),
  getStripeConfiguration: async () => ({ testMode: true, mode: 'test', keyModeValid: true }),
  getStripeForMode: async () => ({}),
}));
jest.mock('../services/stripe/webhookReadiness', () => ({
  getStripeWebhookReadiness: async () => ({ ready: true }),
}));
const mongoose = require('mongoose');
const Service = require('../models/Service');
const Order = require('../models/Order');
const JobRequest = require('../models/JobRequest');
const User = require('../models/User');
const safepay = require('../controllers/safepayController');
const { createSafePaySession } = require('../controllers/SafePayCheckoutController');
const { openDispute } = require('../services/admin/safePayStateService');

const uri = process.env.SAFEPAY_REAL_MONGO_URI;
const run =
  uri && /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[\w-]+-test(\?.*)?$/.test(uri)
    ? describe
    : describe.skip;

const id = () => new mongoose.Types.ObjectId();
const call = async (handler, { userId, body = {}, params = {} }) => {
  const res = {
    statusCode: 200,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  await handler({ userId: String(userId), body, params, headers: {}, user: { _id: userId } }, res);
  return res;
};

run('direct hire (real MongoDB)', () => {
  const owner = id();
  const worker = id();
  const other = id();
  let serviceId;
  let requestId;
  let otherRequestId;

  beforeAll(() => mongoose.connect(uri, { dbName: 'jobblo-test-direct-hire' }));
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  beforeEach(async () => {
    await Promise.all([Service, Order, JobRequest, User].map((M) => M.deleteMany({})));
    await User.collection.insertMany([
      { _id: owner, name: 'Eier', email: 'eier@example.test' },
      { _id: worker, name: 'Ola', email: 'ola@example.test' },
      { _id: other, name: 'Kari', email: 'kari@example.test' },
    ]);
    serviceId = id();
    await Service.collection.insertOne({
      _id: serviceId,
      title: 'Male gjerde',
      price: 3000,
      status: 'open',
      userId: owner,
      safePayPreferred: false,
    });
    requestId = id();
    otherRequestId = id();
    await JobRequest.collection.insertMany([
      {
        _id: requestId,
        serviceId,
        customerId: worker,
        providerId: owner,
        status: 'pending',
        providerWantsSafePay: false,
      },
      { _id: otherRequestId, serviceId, customerId: other, providerId: owner, status: 'pending' },
    ]);
  });

  const hireDirect = () =>
    call(safepay.createContract, {
      userId: owner,
      body: {
        serviceId: String(serviceId),
        applicantId: String(worker),
        requestId: String(requestId),
        direct: true,
      },
    });

  it('a direct hire needs no payout set-up and holds the listing', async () => {
    const res = await hireDirect();
    expect(res.statusCode).toBe(201);
    expect(res.body.paymentMethod).toBe('direct');
    const order = await Order.findById(res.body.orderId).lean();
    expect(order).toMatchObject({
      status: 'accepted',
      paymentMethod: 'direct',
      paymentStatus: 'unpaid',
    });
    expect((await Service.findById(serviceId).lean()).status).toBe('in_progress');
    expect((await JobRequest.findById(requestId).lean()).status).toBe('accepted');
    expect((await JobRequest.findById(otherRequestId).lean()).status).toBe('declined');
    // A second hire on the same job is refused while the direct one is live.
    expect((await hireDirect()).statusCode).toBe(400);
  });

  it('no SafePay money path accepts a direct order', async () => {
    const { body } = await hireDirect();
    const checkout = await call(createSafePaySession, {
      userId: owner,
      body: { orderId: body.orderId },
    });
    expect(checkout.statusCode).toBe(409);
    expect(checkout.body.code).toBe('order_direct_payment');
    await expect(
      openDispute({ orderId: body.orderId, reason: 'x', description: 'x', adminId: id() })
    ).rejects.toThrow(/SafePay/);
  });

  it('the customer marks it done: order and listing complete', async () => {
    const { body } = await hireDirect();
    expect(
      (
        await call(safepay.completeDirectOrder, {
          userId: worker,
          params: { orderId: body.orderId },
        })
      ).statusCode
    ).toBe(403);
    const done = await call(safepay.completeDirectOrder, {
      userId: owner,
      params: { orderId: body.orderId },
    });
    expect(done.body).toMatchObject({ status: 'completed' });
    const completed = await Order.findById(body.orderId).lean();
    expect(completed.status).toBe('completed');
    // «Marker som betalt og ferdig»: paid and done at the same moment, returned to the client.
    expect(completed.directPaidAt).toBeInstanceOf(Date);
    expect(completed.directPaidAt.getTime()).toBe(completed.completedAt.getTime());
    expect(new Date(done.body.directPaidAt).getTime()).toBe(completed.directPaidAt.getTime());
    // A second press (double click, second tab) changes nothing.
    const again = await call(safepay.completeDirectOrder, {
      userId: owner,
      params: { orderId: body.orderId },
    });
    expect(again.body.directPaidAt).toEqual(done.body.directPaidAt);
    expect((await Order.findById(body.orderId).lean()).directPaidAt.getTime()).toBe(
      completed.directPaidAt.getTime()
    );
    expect((await Service.findById(serviceId).lean()).status).toBe('completed');
    // Done is done: it cannot be cancelled afterwards.
    expect(
      (await call(safepay.cancelDirectOrder, { userId: owner, params: { orderId: body.orderId } }))
        .statusCode
    ).toBe(409);
  });

  it('either side calls it off: the listing reopens and the declined applicant is back', async () => {
    const { body } = await hireDirect();
    const res = await call(safepay.cancelDirectOrder, {
      userId: worker,
      params: { orderId: body.orderId },
    });
    expect(res.body).toMatchObject({ status: 'cancelled' });
    expect((await Service.findById(serviceId).lean()).status).toBe('open');
    expect((await JobRequest.findById(otherRequestId).lean()).status).toBe('pending');
    expect(
      (await call(safepay.cancelDirectOrder, { userId: other, params: { orderId: body.orderId } }))
        .statusCode
    ).toBe(403);
  });

  it('the direct endpoints refuse a SafePay order', async () => {
    const order = await Order.create({
      serviceId,
      customerId: owner,
      providerId: worker,
      status: 'awaiting_payment',
      agreedPrice: 3000,
    });
    const res = await call(safepay.completeDirectOrder, {
      userId: owner,
      params: { orderId: String(order._id) },
    });
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('order_safepay');
  });
});
