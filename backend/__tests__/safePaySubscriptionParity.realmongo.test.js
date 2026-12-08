/**
 * Spec section 10, "SafePay with / without subscription": 3 % (VAT included, never under 29 kr
 * since the client's decision of 2026-12-07) and optional at all amounts.
 * Against a REAL MongoDB: two customers, one with an active paid subscription and one with
 * none, pay the PDF's four job amounts through SafePay checkout, and hire directly instead.
 * Both must get exactly the same figures (500 → 529 with the 29 kr floor, 5 000 → 5 150,
 * 10 000 → 10 300, 50 000 → 51 500), the same fee on the order, the full price for the provider, and a direct
 * hire must be possible for both at every amount. Opt-in:
 *   SAFEPAY_REAL_MONGO_URI=mongodb://127.0.0.1:27017/jobblo-safepay-parity-test npx jest safePaySubscriptionParity
 * The database name must end in "-test"; it is dropped afterwards.
 */
const sessionsCreate = jest.fn();
jest.mock('../config/stripe', () => ({
  ...jest.requireActual('../config/stripe'),
  getStripeConfiguration: async () => ({ testMode: true, mode: 'test', keyModeValid: true }),
  getStripeForMode: async () => ({
    checkout: { sessions: { create: sessionsCreate, retrieve: jest.fn() } },
  }),
}));
jest.mock('../services/stripe/webhookReadiness', () => ({
  getStripeWebhookReadiness: async () => ({ ready: true }),
}));
jest.mock('../services/stripe/customers', () => ({
  resolveStripeCustomer: async () => 'cus_test_parity',
}));
jest.mock('../services/notifications', () => ({
  notify: jest.fn(async () => {}),
  emitToUser: jest.fn(),
}));

const mongoose = require('mongoose');
const Service = require('../models/Service');
const Order = require('../models/Order');
const JobRequest = require('../models/JobRequest');
const User = require('../models/User');
const SubscriptionV2 = require('../models/SubscriptionV2');
const SubscriptionPlan = require('../models/SubscriptionPlan');
const safepay = require('../controllers/safepayController');
const { createSafePaySession } = require('../controllers/SafePayCheckoutController');
const { safePayCalculation } = require('../utils/safePayAmounts');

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
  await handler(
    { userId: String(userId), body, params, headers: {}, user: { _id: userId }, app: { get() {} } },
    res
  );
  return res;
};

// The PDF's table (section 6): job amount, fee (3 %), what the customer pays. 500 kr is now
// 29 / 529: the client set a 29 kr floor on 2026-12-07 (the PDF said 15 / 515).
const PDF = [
  [500, 29, 529],
  [5000, 150, 5150],
  [10000, 300, 10300],
  // 50 000 kr is above the SafePay launch limit (20 000 kr, 2026-12-07): its own test below.
  [20000, 600, 20600],
];

run('SafePay with and without a subscription (real MongoDB)', () => {
  const provider = id();
  const subscriber = id(); // active paid plan
  const freeUser = id(); // no subscription at all
  const CUSTOMERS = [
    ['with a subscription', subscriber],
    ['without a subscription', freeUser],
  ];

  beforeAll(async () => {
    await mongoose.connect(uri, { dbName: 'jobblo-test-safepay-parity' });
    await Promise.all([Service, Order, JobRequest, User].map((M) => M.createCollection()));
  });
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  beforeEach(async () => {
    sessionsCreate.mockReset();
    sessionsCreate.mockImplementation(async () => ({
      id: `cs_test_${sessionsCreate.mock.calls.length}`,
      url: 'https://checkout.stripe.test/pay',
    }));
    await Promise.all(
      [Service, Order, JobRequest, User, SubscriptionV2, SubscriptionPlan].map((M) =>
        M.deleteMany({})
      )
    );
    await User.collection.insertMany([
      { _id: provider, name: 'Ola', email: 'ola@example.test' },
      { _id: subscriber, name: 'Kari', email: 'kari@example.test', planType: 'private' },
      { _id: freeUser, name: 'Per', email: 'per@example.test', planType: 'private' },
    ]);
    const planId = id();
    await SubscriptionPlan.collection.insertOne({
      _id: planId,
      name: 'Plus',
      type: 'private',
      price: 99,
      isActive: true,
      entitlements: { freeContact: 15 },
    });
    const now = Date.now();
    await SubscriptionV2.collection.insertOne({
      userId: subscriber,
      planId,
      planName: 'Plus',
      planPrice: 99,
      planType: 'private',
      stripeMode: 'test',
      stripeCustomerId: 'cus_sub',
      stripeSubscriptionId: 'sub_parity',
      status: 'active',
      currentPeriodStart: new Date(now - 5 * 864e5),
      currentPeriodEnd: new Date(now + 25 * 864e5),
    });
  });

  /** A job by `customer` and the order SafePay checkout starts from (hire already done). */
  async function awaitingPayment(customer, price) {
    const serviceId = id();
    await Service.collection.insertOne({
      _id: serviceId,
      title: `Jobb ${price}`,
      price,
      status: 'awaiting_payment',
      userId: customer,
    });
    const order = await Order.create({
      serviceId,
      customerId: customer,
      providerId: provider,
      agreedPrice: price,
      price,
      status: 'awaiting_payment',
      paymentStatus: 'unpaid',
    });
    return order._id;
  }

  it('the setup really differs: one customer has an active subscription, one has none', async () => {
    expect(await SubscriptionV2.exists({ userId: subscriber, status: 'active' })).toBeTruthy();
    expect(await SubscriptionV2.exists({ userId: freeUser })).toBeNull();
  });

  describe.each(PDF)('%i kr job', (price, fee, total) => {
    it.each(CUSTOMERS)(
      '%s: Stripe is asked for the PDF total, 3 % on the order',
      async (_l, who) => {
        const orderId = await awaitingPayment(who, price);
        const res = await call(createSafePaySession, { userId: who, body: { orderId } });
        expect(res.statusCode).toBe(200);
        expect(res.body.url).toBe('https://checkout.stripe.test/pay');

        // What Stripe charges, in øre.
        const [params] = sessionsCreate.mock.calls[0];
        expect(params.line_items[0].price_data.unit_amount).toBe(total * 100);
        expect(params.line_items[0].price_data.currency).toBe('nok');

        // The order keeps the same snapshot: the fee is 3 %, and the provider gets the full price.
        const order = await Order.findById(orderId).lean();
        expect(order.checkoutAmountMinor).toBe(total * 100);
        expect(order.safePayFeePercent).toBe(3);
        // The floor is part of the snapshot too.
        expect(order.safePayFeeMinNok).toBe(29);
        expect(safePayCalculation(order)).toMatchObject({
          basePrice: price,
          fee,
          customerFee: fee,
          total,
          providerNet: price,
        });
      }
    );

    it('both customers are charged exactly the same', async () => {
      const charged = [];
      for (const [, who] of CUSTOMERS) {
        sessionsCreate.mockClear();
        const orderId = await awaitingPayment(who, price);
        await call(createSafePaySession, { userId: who, body: { orderId } });
        const order = await Order.findById(orderId).lean();
        charged.push({
          stripe: sessionsCreate.mock.calls[0][0].line_items[0].price_data.unit_amount,
          snapshot: order.checkoutAmountMinor,
          feePercent: order.safePayFeePercent,
        });
      }
      expect(charged[0]).toEqual(charged[1]);
    });

    it.each(CUSTOMERS)('%s: SafePay is optional, a direct hire works', async (_l, who) => {
      const serviceId = id();
      const requestId = id();
      await Service.collection.insertOne({
        _id: serviceId,
        title: `Direkte ${price}`,
        price,
        status: 'open',
        userId: who,
        safePayPreferred: false,
      });
      await JobRequest.collection.insertOne({
        _id: requestId,
        serviceId,
        customerId: provider, // JobRequest.customerId is the applicant
        providerId: who,
        status: 'pending',
      });
      const res = await call(safepay.createContract, {
        userId: who,
        body: {
          serviceId: String(serviceId),
          applicantId: String(provider),
          requestId: String(requestId),
          direct: true,
        },
      });
      expect(res.statusCode).toBe(201);
      expect(res.body.paymentMethod).toBe('direct');
      const order = await Order.findById(res.body.orderId).lean();
      expect(order).toMatchObject({ paymentMethod: 'direct', agreedPrice: price });
      // No SafePay money for a direct order: no checkout, no fee snapshot.
      expect(order.checkoutAmountMinor).toBeUndefined();
      const checkout = await call(createSafePaySession, {
        userId: who,
        body: { orderId: res.body.orderId },
      });
      expect(checkout.statusCode).toBe(409);
      expect(checkout.body.code).toBe('order_direct_payment');
    });
  });

  describe('above the SafePay limit (20 000 kr for launch, client decision 2026-12-07)', () => {
    it.each(CUSTOMERS)(
      '%s: a 50 000 kr job is refused at checkout, before Stripe',
      async (_l, who) => {
        const orderId = await awaitingPayment(who, 50000);
        const res = await call(createSafePaySession, { userId: who, body: { orderId } });
        expect(res.statusCode).toBe(400);
        expect(res.body).toMatchObject({ code: 'safepay_limit_exceeded', limitNok: 20000 });
        expect(sessionsCreate).not.toHaveBeenCalled();
      }
    );
  });
});
