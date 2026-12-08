/**
 * Point 2 (docs/direct-charges-plan-2026-12-08.md): with the admin switch on, a SafePay job is
 * charged on the provider's own Stripe account (Express Dashboard, Stripe-owned losses, manual
 * payouts) and Jobblo keeps only its fee as an application fee. Against a REAL MongoDB with a
 * fake Stripe: checkout, the webhook confirmation (and what it refuses), the payout on approval,
 * refunds, and the SafePay limit. Opt-in:
 *   SAFEPAY_REAL_MONGO_URI=mongodb://127.0.0.1:27017/jobblo-direct-test npx jest directCharges
 */
const fake = {};
jest.mock('../config/stripe', () => ({
  ...jest.requireActual('../config/stripe'),
  getStripeConfiguration: async () => ({ testMode: true, mode: 'test', keyModeValid: true }),
  getStripeForMode: async () => fake.stripe,
}));
jest.mock('../services/stripe/webhookReadiness', () => ({
  getStripeWebhookReadiness: async () => ({ ready: true }),
}));
jest.mock('../services/stripe/customers', () => ({
  resolveStripeCustomer: jest.fn(async () => 'cus_platform'),
}));
jest.mock('../services/notifications', () => ({
  notify: jest.fn(async () => {}),
  emitToUser: jest.fn(),
}));

const mongoose = require('mongoose');
const Service = require('../models/Service');
const Order = require('../models/Order');
const Payment = require('../models/Payment');
const Payout = require('../models/Payout');
const User = require('../models/User');
const settings = require('../services/config/settings');
const { resolveStripeCustomer } = require('../services/stripe/customers');
const {
  createSafePaySession,
  confirmPaidSession,
} = require('../controllers/SafePayCheckoutController');
const releasePayoutToProvider = require('../services/payout/releasePayoutToProvider');
const { executeRefund } = require('../services/stripe/financialOperations');
const { safePayLimitFor, directReadiness } = require('../services/safepay/directCharges');

const uri = process.env.SAFEPAY_REAL_MONGO_URI;
jest.setTimeout(30_000);
const run =
  uri && /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[\w-]+-test(\?.*)?$/.test(uri)
    ? describe
    : describe.skip;

const ACCT = 'acct_direct_1';
const id = () => new mongoose.Types.ObjectId();
const call = async (handler, { userId, body = {} }) => {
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
  await handler({ userId: String(userId), body, params: {}, headers: {}, app: { get() {} } }, res);
  return res;
};

const readyAccount = (over = {}) => ({
  id: ACCT,
  payouts_enabled: true,
  charges_enabled: true,
  details_submitted: true,
  capabilities: { transfers: 'active', card_payments: 'active' },
  requirements: { currently_due: [], past_due: [], pending_verification: [] },
  settings: { payouts: { schedule: { interval: 'manual' } } },
  metadata: {},
  ...over,
});

describe('a direct account is ready only with manual payouts and card payments', () => {
  it.each([
    [readyAccount(), true],
    [readyAccount({ settings: { payouts: { schedule: { interval: 'daily' } } } }), false],
    [readyAccount({ capabilities: { transfers: 'active', card_payments: 'inactive' } }), false],
    [readyAccount({ charges_enabled: false }), false],
  ])('%#', (account, ready) => {
    expect(directReadiness(account).ready).toBe(ready);
  });
});

run('SafePay charged on the provider account (real MongoDB)', () => {
  const provider = id();
  const customer = id();
  let switchOn = true;
  let session; // the checkout as Stripe completes it
  let feeOnIntent; // what Stripe says the application fee is

  beforeAll(async () => {
    await mongoose.connect(uri, { dbName: 'jobblo-test-direct-charges' });
    const real = settings.getSettingSync;
    jest
      .spyOn(settings, 'getSettingSync')
      .mockImplementation((k) => (k === 'SAFEPAY_DIRECT_CHARGES_ENABLED' ? switchOn : real(k)));
  });
  afterAll(async () => {
    jest.restoreAllMocks();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  beforeEach(async () => {
    switchOn = true;
    feeOnIntent = undefined;
    await Promise.all([Service, Order, Payment, Payout, User].map((M) => M.deleteMany({})));
    await User.collection.insertMany([
      {
        _id: provider,
        name: 'Ola',
        email: 'ola@example.test',
        stripeDirectAccountIdTest: ACCT,
      },
      { _id: customer, name: 'Kari', email: 'kari@example.test' },
    ]);
    const charge = () => ({
      id: 'ch_1',
      paid: true,
      captured: true,
      amount: session.amount_total,
      amount_refunded: 0,
      currency: 'nok',
      payment_intent: 'pi_1',
      customer: null,
      disputed: false,
    });
    fake.stripe = {
      accounts: { retrieve: jest.fn(async () => readyAccount({ metadata: {} })) },
      checkout: {
        sessions: {
          create: jest.fn(async (params) => {
            session = {
              id: 'cs_direct_1',
              url: 'https://checkout.stripe.test/direct',
              status: 'open',
              mode: 'payment',
              livemode: false,
              currency: 'nok',
              customer: null,
              amount_total: params.line_items[0].price_data.unit_amount,
              metadata: params.metadata,
            };
            return session;
          }),
          retrieve: jest.fn(async () => session),
        },
      },
      paymentIntents: {
        retrieve: jest.fn(async (_id, params) => ({
          id: 'pi_1',
          status: 'succeeded',
          amount_received: session.amount_total,
          currency: 'nok',
          customer: null,
          application_fee_amount:
            feeOnIntent === undefined
              ? fake.stripe.checkout.sessions.create.mock.calls[0][0].payment_intent_data
                  .application_fee_amount
              : feeOnIntent,
          latest_charge: params?.expand ? charge() : 'ch_1',
        })),
      },
      charges: { retrieve: jest.fn(async () => charge()) },
      payouts: {
        list: jest.fn(async () => ({ data: [], has_more: false })),
        create: jest.fn(async (params) => ({
          id: 'po_1',
          object: 'payout',
          amount: params.amount,
          currency: 'nok',
          livemode: false,
        })),
      },
      refunds: {
        list: jest.fn(async () => ({ data: [], has_more: false })),
        create: jest.fn(async (params) => ({
          id: `re_${params.amount}`,
          status: 'succeeded',
          amount: params.amount,
          currency: 'nok',
          payment_intent: 'pi_1',
          charge: 'ch_1',
        })),
      },
    };
  });

  async function awaitingPayment(price) {
    const serviceId = id();
    await Service.collection.insertOne({
      _id: serviceId,
      title: 'Male stue',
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

  async function paidOrder(price) {
    const orderId = await awaitingPayment(price);
    await call(createSafePaySession, { userId: customer, body: { orderId } });
    session = { ...session, status: 'complete', payment_status: 'paid', payment_intent: 'pi_1' };
    const confirmed = await confirmPaidSession(session, null, { eventAccount: ACCT });
    expect(confirmed.ok).toBe(true);
    return orderId;
  }

  it('checkout charges the provider account; Jobblo takes only its fee', async () => {
    const orderId = await awaitingPayment(1000);
    const res = await call(createSafePaySession, { userId: customer, body: { orderId } });
    expect(res.statusCode).toBe(200);

    const [params, opts] = fake.stripe.checkout.sessions.create.mock.calls[0];
    expect(opts.stripeAccount).toBe(ACCT);
    expect(params.line_items[0].price_data.unit_amount).toBe(103000); // 1 000 + 3 %
    expect(params.payment_intent_data.application_fee_amount).toBe(3000);
    // No platform customer on someone else's account.
    expect(params.customer).toBeUndefined();
    expect(params.customer_email).toBe('kari@example.test');
    expect(resolveStripeCustomer).not.toHaveBeenCalled();

    const order = await Order.findById(orderId).lean();
    expect(order).toMatchObject({ chargeModel: 'direct', chargeAccountId: ACCT });
    expect(order.checkoutCustomerId).toBeNull();
  });

  it('with the switch off nothing changes: the platform charges, as before', async () => {
    switchOn = false;
    const orderId = await awaitingPayment(1000);
    await call(createSafePaySession, { userId: customer, body: { orderId } });
    const [params, opts] = fake.stripe.checkout.sessions.create.mock.calls[0];
    expect(opts.stripeAccount).toBeUndefined();
    expect(params.customer).toBe('cus_platform');
    expect(params.payment_intent_data.application_fee_amount).toBeUndefined();
    expect((await Order.findById(orderId).lean()).chargeModel).toBeUndefined();
  });

  it('confirmation refuses an event from elsewhere, and a session without our fee', async () => {
    const orderId = await awaitingPayment(1000);
    await call(createSafePaySession, { userId: customer, body: { orderId } });
    session = { ...session, status: 'complete', payment_status: 'paid', payment_intent: 'pi_1' };

    // From the platform, or from another account: not where this order's money sits.
    for (const eventAccount of [null, 'acct_someone_else']) {
      expect(await confirmPaidSession(session, null, { eventAccount })).toEqual({
        ok: false,
        reason: 'charge_account_mismatch',
      });
    }
    // The provider's own session, copying our metadata, carries no application fee.
    feeOnIntent = null;
    expect(await confirmPaidSession(session, null, { eventAccount: ACCT })).toEqual({
      ok: false,
      reason: 'payment_intent_mismatch',
    });
    expect((await Order.findById(orderId).lean()).paymentStatus).toBe('unpaid');

    feeOnIntent = 3000;
    expect((await confirmPaidSession(session, null, { eventAccount: ACCT })).ok).toBe(true);
    expect((await Order.findById(orderId).lean()).paymentStatus).toBe('paid');
  });

  it('approval pays out from the provider account to their bank, once', async () => {
    const orderId = await paidOrder(1000);
    await Order.updateOne({ _id: orderId }, { $set: { status: 'ready_for_review' } });
    const order = await Order.findById(orderId).lean();
    const args = {
      orderId,
      providerId: provider,
      customerId: customer,
      serviceId: order.serviceId,
      grossAmount: 1000,
      platformFee: 0,
      releaseSource: 'customer_approve',
      releasedBy: customer,
      stripePaymentIntentId: 'pi_1',
      stripeCheckoutSessionId: 'cs_direct_1',
    };
    const first = await releasePayoutToProvider(args);
    expect(first.alreadyPaid).toBe(false);
    const [params, opts] = fake.stripe.payouts.create.mock.calls[0];
    expect(params).toMatchObject({ amount: 100000, currency: 'nok' });
    expect(params.destination).toBeUndefined();
    expect(opts.stripeAccount).toBe(ACCT);

    const payout = await Payout.findOne({ orderId }).lean();
    expect(payout).toMatchObject({
      status: 'transferred',
      stripeBankPayoutId: 'po_1',
      stripeConnectAccountId: ACCT,
    });
    expect(payout.stripeTransferId).toBeUndefined();
    expect((await Payment.findOne({ orderId }).lean()).status).toBe('released');

    const again = await releasePayoutToProvider(args);
    expect(again.alreadyPaid).toBe(true);
    expect(fake.stripe.payouts.create).toHaveBeenCalledTimes(1);
  });

  it('funds not yet available: the payout fails, nothing moved, and it is retried later', async () => {
    const orderId = await paidOrder(1000);
    await Order.updateOne({ _id: orderId }, { $set: { status: 'ready_for_review' } });
    const order = await Order.findById(orderId).lean();
    fake.stripe.payouts.create.mockRejectedValueOnce(
      Object.assign(new Error('Insufficient funds'), {
        statusCode: 400,
        code: 'balance_insufficient',
      })
    );
    await expect(
      releasePayoutToProvider({
        orderId,
        providerId: provider,
        customerId: customer,
        serviceId: order.serviceId,
        grossAmount: 1000,
        platformFee: 0,
        releaseSource: 'customer_approve',
        releasedBy: customer,
        stripePaymentIntentId: 'pi_1',
        stripeCheckoutSessionId: 'cs_direct_1',
      })
    ).rejects.toMatchObject({ code: 'PAYOUT_TRANSFER_FAILED', retryable: true });
    expect((await Payout.findOne({ orderId }).lean()).status).toBe('failed');
  });

  it('a full refund returns Jobblo’s fee too; a split refund comes out of the job price', async () => {
    const orderId = await paidOrder(1000);
    const payment = await Payment.findOne({ orderId }).lean();
    const base = {
      orderId,
      paymentId: payment._id,
      stripeMode: 'test',
      paymentIntentId: 'pi_1',
      chargeId: 'ch_1',
      currency: 'nok',
    };
    await executeRefund(
      fake.stripe,
      { ...base, operationKey: `t:${orderId}:full`, amount: 103000 },
      { stripeAccount: ACCT }
    );
    let [params, opts] = fake.stripe.refunds.create.mock.calls[0];
    expect(params.refund_application_fee).toBe(true);
    expect(opts.stripeAccount).toBe(ACCT);

    await executeRefund(
      fake.stripe,
      { ...base, operationKey: `t:${orderId}:part`, amount: 40000 },
      { stripeAccount: ACCT }
    );
    [params] = fake.stripe.refunds.create.mock.calls[1];
    expect(params.refund_application_fee).toBeUndefined();
  });

  it('the SafePay limit does not apply when the provider account takes the charge', async () => {
    expect(await safePayLimitFor(provider, 50000)).toBeNull();
    switchOn = false;
    expect(await safePayLimitFor(provider, 50000)).toMatchObject({
      code: 'safepay_limit_exceeded',
    });
    // Switched on, but the account pays itself out automatically: not ready, so limited.
    switchOn = true;
    fake.stripe.accounts.retrieve.mockResolvedValueOnce(
      readyAccount({ settings: { payouts: { schedule: { interval: 'daily' } } } })
    );
    expect(await safePayLimitFor(provider, 50000)).toMatchObject({
      code: 'safepay_limit_exceeded',
    });
  });
});
