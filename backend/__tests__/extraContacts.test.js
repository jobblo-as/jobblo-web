/**
 * Bought extra contacts (services/subscriptions/v2ExtraContacts.js): 1–10 per purchase at the
 * plan's perContactPrice, at most maxContact bought per billing period (0 = off), a balance
 * that never expires, Stripe-confirmed payment only. Using the balance (and the ContactUnlock
 * cooldown on it) is tested against real MongoDB in extraContactBalance.realmongo.test.js.
 */
jest.mock('../models/Service', () => ({ findById: jest.fn() }));
jest.mock('../models/JobRequest', () => ({ exists: jest.fn() }));
jest.mock('../models/User', () => ({ findById: jest.fn() }));
jest.mock('../models/SubscriptionUsagePeriod', () => ({ updateOne: jest.fn() }));
jest.mock('../config/stripe', () => ({
  getStripeConfiguration: jest.fn(),
  getStripeForMode: jest.fn(),
}));
jest.mock('../services/stripe/customers', () => ({ resolveStripeCustomer: jest.fn() }));
jest.mock('../utils/errorLogger', () => ({ logApplicationError: jest.fn() }));

const mongoose = require('mongoose');
const Service = require('../models/Service');
const JobRequest = require('../models/JobRequest');
const User = require('../models/User');
const UsageModel = require('../models/SubscriptionUsagePeriod');
const {
  extraContactOffer,
  createExtraContactCheckout,
  confirmExtraContactSession,
  refreshPendingExtraContact,
} = require('../services/subscriptions/v2ExtraContacts');

// ── in-memory ExtraContactPurchase honouring the filters used by the service ────────
function fakeModel() {
  const rows = [];
  const match = (d, f) =>
    Object.entries(f).every(([k, c]) => {
      if (k === '$or') return c.some((x) => match(d, x));
      const v = d[k];
      if (
        c &&
        typeof c === 'object' &&
        !(c instanceof Date) &&
        !(c instanceof mongoose.Types.ObjectId)
      ) {
        if ('$in' in c) return c.$in.includes(v);
        if ('$gt' in c) return v > c.$gt;
        if ('$lte' in c) return v <= c.$lte;
      }
      if (c instanceof Date) return v instanceof Date && v.getTime() === c.getTime();
      return String(v) === String(c);
    });
  const chain = (v) => ({
    sort() {
      return this;
    },
    select() {
      return this;
    },
    lean: async () => v,
  });
  return {
    rows,
    find: (f) => chain(rows.filter((d) => match(d, f))),
    exists: async (f) => rows.some((d) => match(d, f)),
    countDocuments: async (f) => rows.filter((d) => match(d, f)).length,
    findOne: (f) =>
      chain(
        [...rows]
          .filter((d) => match(d, f))
          .sort((a, b) => (b.consumedAt || 0) - (a.consumedAt || 0))[0] || null
      ),
    findById: (id) => chain(rows.find((d) => String(d._id) === String(id)) || null),
    create: async (doc) => {
      if (rows.some((d) => String(d.userId) === String(doc.userId) && d.status === 'pending'))
        throw Object.assign(new Error('dup'), { code: 11000 });
      const row = {
        _id: new mongoose.Types.ObjectId(),
        status: 'pending',
        currency: 'nok',
        ...doc,
      };
      rows.push(row);
      return row;
    },
    updateMany: async (f, u) => {
      rows.filter((d) => match(d, f)).forEach((d) => Object.assign(d, u.$set));
    },
    updateOne: async (f, u) => {
      const d = rows.find((x) => match(x, f));
      if (d) Object.assign(d, u.$set);
      return { matchedCount: d ? 1 : 0 };
    },
    findOneAndUpdate: async (f, u) => {
      const d = rows.find((x) => match(x, f));
      if (!d) return null;
      Object.assign(d, u.$set);
      return { ...d };
    },
  };
}

const NOW = new Date('2026-10-21T12:00:00Z');
const userId = new mongoose.Types.ObjectId();
const serviceId = new mongoose.Types.ObjectId();
const periodStart = '2026-10-01T00:00:00.000Z';
const ents = (over = {}) => ({
  period: { start: periodStart, end: '2026-11-01T00:00:00.000Z' },
  remainingIncludedContacts: 0,
  entitlements: { perContactPrice: 49, maxContact: 3, ContactUnlock: 120, ...over },
});
let Model;
beforeEach(() => {
  jest.clearAllMocks();
  Model = fakeModel();
});

describe('extraContactOffer', () => {
  const offer = (e) => extraContactOffer({ userId, entitlements: e, now: NOW }, Model);
  const base = { userId, billingPeriodStart: new Date(periodStart) };

  it('offers up to maxContact at perContactPrice, also while included contacts remain', async () => {
    await expect(offer({ ...ents(), remainingIncludedContacts: 2 })).resolves.toMatchObject({
      available: true,
      priceNok: 49,
      maxPerPeriod: 3,
      boughtThisPeriod: 0,
      maxQuantity: 3,
      balance: 0,
    });
  });
  it('never more than 10 in one purchase', async () => {
    await expect(offer(ents({ maxContact: 25 }))).resolves.toMatchObject({ maxQuantity: 10 });
  });
  it.each([[{ maxContact: 0 }], [{ perContactPrice: 0 }]])(
    'is off for the plan when %o',
    async (over) => {
      await expect(offer(ents(over))).resolves.toMatchObject({
        available: false,
        reason: 'disabled',
      });
    }
  );
  it('counts contacts bought this period by quantity, up to the limit', async () => {
    Model.rows.push({ ...base, status: 'paid', quantity: 2 });
    await expect(offer(ents())).resolves.toMatchObject({ boughtThisPeriod: 2, maxQuantity: 1 });
    Model.rows.push({ ...base, status: 'consumed', quantity: 1 });
    await expect(offer(ents())).resolves.toMatchObject({
      available: false,
      reason: 'period_limit_reached',
      boughtThisPeriod: 3,
    });
  });
  it('an open checkout is not bought yet: it is reported apart and blocks a second one', async () => {
    const expiresAt = new Date(NOW.getTime() + 20 * 60_000);
    Model.rows.push({ ...base, status: 'pending', quantity: 3, expiresAt });
    await expect(offer(ents())).resolves.toMatchObject({
      available: false,
      reason: 'checkout_open',
      boughtThisPeriod: 0,
      pending: { quantity: 3, expiresAt },
    });
  });
  it("an expired checkout and last month's purchases do not count against this month", async () => {
    Model.rows.push({ ...base, status: 'pending', expiresAt: new Date(NOW.getTime() - 1) });
    Model.rows.push({
      userId,
      billingPeriodStart: new Date('2026-09-01T00:00:00.000Z'),
      status: 'paid',
      quantity: 3,
    });
    await expect(offer(ents())).resolves.toMatchObject({
      available: true,
      boughtThisPeriod: 0,
      balance: 3, // last month's unused contacts are still there
    });
  });
  it('the cooldown does not stop buying; it says when the next one can be used', async () => {
    Model.rows.push({
      ...base,
      status: 'paid',
      quantity: 2,
      consumedCount: 1,
      consumedAt: new Date(NOW.getTime() - 30 * 60_000),
    });
    await expect(offer(ents())).resolves.toMatchObject({
      available: true,
      balance: 1,
      unlockAt: new Date(NOW.getTime() + 90 * 60_000),
    });
    await expect(offer(ents({ ContactUnlock: 0 }))).resolves.toMatchObject({ unlockAt: null });
  });
});

describe('createExtraContactCheckout', () => {
  let stripe;
  const deps = (over = {}) => ({
    Model,
    now: () => NOW,
    resolveEntitlements: async () => ents(),
    entitlementsEnabled: () => true,
    getStripeConfiguration: async () => ({ mode: 'test', testMode: true, keyModeValid: true }),
    getStripeForMode: async () => stripe,
    resolveStripeCustomer: async () => 'cus_1',
    ...over,
  });
  beforeEach(() => {
    stripe = {
      checkout: {
        sessions: {
          create: jest.fn(async () => ({
            id: 'cs_test_1',
            url: 'https://checkout.stripe.com/c/pay/cs_test_1',
          })),
        },
      },
    };
    Service.findById.mockReturnValue({
      select: () => ({
        lean: async () => ({
          userId: new mongoose.Types.ObjectId(),
          status: 'open',
          title: 'Maling',
        }),
      }),
    });
    JobRequest.exists.mockResolvedValue(null);
    User.findById.mockResolvedValue({ _id: userId });
  });

  it('from a job page: one contact at perContactPrice, back to the job', async () => {
    await expect(createExtraContactCheckout({ userId, serviceId }, deps())).resolves.toMatchObject({
      sessionId: 'cs_test_1',
      priceNok: 49,
    });
    const [params, opts] = stripe.checkout.sessions.create.mock.calls[0];
    expect(params).toMatchObject({
      mode: 'payment',
      customer: 'cus_1',
      line_items: [{ quantity: 1, price_data: { currency: 'nok', unit_amount: 4900 } }],
      metadata: {
        type: 'extra_contact',
        userId: String(userId),
        serviceId: String(serviceId),
        stripeMode: 'test',
      },
    });
    expect(params.success_url).toContain('/jobs/' + String(serviceId));
    expect(opts.idempotencyKey).toMatch(/^jobblo-extra-contact:/);
    expect(Model.rows[0]).toMatchObject({
      status: 'pending',
      quantity: 1,
      amountMinor: 4900,
      checkoutSessionId: 'cs_test_1',
    });
  });
  it('from «Kontakter»: several contacts, no job, back to the settings page', async () => {
    await expect(
      createExtraContactCheckout({ userId, quantity: 3 }, deps())
    ).resolves.toMatchObject({ quantity: 3, priceNok: 49 });
    const [params] = stripe.checkout.sessions.create.mock.calls[0];
    expect(params.line_items).toEqual([
      expect.objectContaining({
        quantity: 3,
        price_data: expect.objectContaining({ unit_amount: 4900 }),
      }),
    ]);
    expect(params.metadata).toMatchObject({ serviceId: '', quantity: '3' });
    expect(params.success_url).toContain('/settings/contacts?extra_contact=success');
    expect(Model.rows[0]).toMatchObject({ quantity: 3, amountMinor: 14700 });
    expect(Model.rows[0]).not.toHaveProperty('serviceId');
    expect(Service.findById).not.toHaveBeenCalled();
  });
  it.each([[0], [11], [2.5], ['3'], [-1], [null]])('refuses quantity %p', async (quantity) => {
    await expect(createExtraContactCheckout({ userId, quantity }, deps())).rejects.toMatchObject({
      code: 'INVALID_QUANTITY',
      status: 400,
    });
    expect(Model.rows).toHaveLength(0);
  });
  it('refuses more than this month allows, and creates nothing', async () => {
    Model.rows.push({
      userId,
      billingPeriodStart: new Date(periodStart),
      status: 'consumed',
      quantity: 2,
    });
    await expect(createExtraContactCheckout({ userId, quantity: 2 }, deps())).rejects.toMatchObject(
      {
        code: 'EXTRA_CONTACT_UNAVAILABLE',
        details: { extraContact: { maxQuantity: 1 } },
      }
    );
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
    await expect(createExtraContactCheckout({ userId, quantity: 1 }, deps())).resolves.toBeTruthy();
  });
  it('only one open checkout per user at a time', async () => {
    await createExtraContactCheckout({ userId, serviceId }, deps());
    await expect(
      createExtraContactCheckout({ userId, serviceId: new mongoose.Types.ObjectId() }, deps())
    ).rejects.toMatchObject({
      code: 'EXTRA_CONTACT_CHECKOUT_OPEN',
      details: { extraContact: { pending: { quantity: 1 } } },
    });
  });
  it.each([
    [
      'own job',
      () =>
        Service.findById.mockReturnValue({
          select: () => ({ lean: async () => ({ userId, status: 'open' }) }),
        }),
      'OWN_SERVICE',
    ],
    [
      'closed job',
      () =>
        Service.findById.mockReturnValue({
          select: () => ({
            lean: async () => ({ userId: new mongoose.Types.ObjectId(), status: 'closed' }),
          }),
        }),
      'SERVICE_CLOSED',
    ],
    [
      'already applied',
      () => JobRequest.exists.mockResolvedValue({ _id: 'jr' }),
      'ALREADY_APPLIED',
    ],
  ])('refuses for an %s', async (_l, arrange, code) => {
    arrange();
    await expect(createExtraContactCheckout({ userId, serviceId }, deps())).rejects.toMatchObject({
      code,
    });
  });
  it('frees the slot when Stripe fails', async () => {
    stripe.checkout.sessions.create.mockRejectedValueOnce(new Error('down'));
    await expect(createExtraContactCheckout({ userId, serviceId }, deps())).rejects.toMatchObject({
      code: 'STRIPE_UNAVAILABLE',
    });
    expect(Model.rows[0].status).toBe('expired');
  });
  it('is off when V2 entitlements are disabled', async () => {
    await expect(
      createExtraContactCheckout({ userId, serviceId }, deps({ entitlementsEnabled: () => false }))
    ).rejects.toMatchObject({ code: 'SUBSCRIPTION_V2_ENTITLEMENTS_DISABLED' });
  });
});

describe('confirmExtraContactSession (Stripe-verified only)', () => {
  let purchase;
  const session = (over = {}) => ({
    id: 'cs_test_1',
    mode: 'payment',
    payment_status: 'paid',
    amount_total: 4900,
    currency: 'nok',
    livemode: false,
    payment_intent: 'pi_1',
    metadata: {
      type: 'extra_contact',
      purchaseId: String(purchase._id),
      userId: String(userId),
      serviceId: String(serviceId),
    },
    ...over,
  });
  beforeEach(async () => {
    purchase = await Model.create({
      userId,
      serviceId,
      billingPeriodStart: new Date(periodStart),
      stripeMode: 'test',
      amountMinor: 4900,
      expiresAt: NOW,
    });
    purchase.checkoutSessionId = 'cs_test_1';
  });

  it('marks the purchase paid once, and counts it on the usage period', async () => {
    await expect(confirmExtraContactSession(session(), Model, UsageModel)).resolves.toEqual({
      handled: 'extra_contact_paid',
    });
    expect(Model.rows[0]).toMatchObject({ status: 'paid', paymentIntentId: 'pi_1' });
    await expect(confirmExtraContactSession(session(), Model, UsageModel)).resolves.toEqual({
      handled: 'extra_contact_already_paid',
    });
    expect(UsageModel.updateOne).toHaveBeenCalledTimes(1);
  });
  it.each([
    ['a different amount', { amount_total: 100 }],
    ['another session', { id: 'cs_test_other' }],
    ['the wrong Stripe mode', { livemode: true }],
    ['another currency', { currency: 'usd' }],
  ])('refuses %s', async (_l, over) => {
    await expect(confirmExtraContactSession(session(over), Model, UsageModel)).resolves.toEqual({
      handled: 'extra_contact_mismatch',
    });
    expect(Model.rows[0].status).toBe('pending');
    // A mismatched (possibly paid) session raises an incident for manual review.
    expect(require('../utils/errorLogger').logApplicationError).toHaveBeenCalledWith(
      expect.objectContaining({ errorCode: 'EXTRA_CONTACT_PAYMENT_MISMATCH', httpStatus: 500 })
    );
  });
  it("adds the whole quantity to the period's bought contacts", async () => {
    Model.rows[0].quantity = 3;
    Model.rows[0].amountMinor = 14700;
    await confirmExtraContactSession(session({ amount_total: 14700 }), Model, UsageModel);
    expect(UsageModel.updateOne).toHaveBeenCalledWith(expect.anything(), {
      $inc: { purchasedExtraContacts: 3 },
    });
  });
  it('a purchase without a job matches an empty serviceId', async () => {
    delete Model.rows[0].serviceId;
    const jobless = session();
    jobless.metadata.serviceId = '';
    await expect(confirmExtraContactSession(jobless, Model, UsageModel)).resolves.toEqual({
      handled: 'extra_contact_paid',
    });
  });
  it('does nothing for an unpaid session', async () => {
    await expect(
      confirmExtraContactSession(session({ payment_status: 'unpaid' }), Model, UsageModel)
    ).resolves.toEqual({ handled: 'extra_contact_unpaid' });
  });
});

describe('refreshPendingExtraContact (opening «Kontakter» settles an open checkout)', () => {
  const pendingRow = (over = {}) =>
    Model.rows.push({
      _id: new mongoose.Types.ObjectId(),
      userId,
      billingPeriodStart: new Date(periodStart),
      stripeMode: 'test',
      amountMinor: 14700,
      currency: 'nok',
      quantity: 3,
      status: 'pending',
      checkoutSessionId: 'cs_test_open',
      expiresAt: new Date(NOW.getTime() + 60_000),
      ...over,
    });
  const deps = (session) => ({
    Model,
    entitlementsEnabled: () => true,
    getStripeForMode: async () => ({
      checkout: { sessions: { retrieve: jest.fn(async () => session) } },
    }),
  });
  const stripeSession = (over = {}) => ({
    id: 'cs_test_open',
    mode: 'payment',
    status: 'complete',
    payment_status: 'paid',
    amount_total: 14700,
    currency: 'nok',
    livemode: false,
    payment_intent: 'pi_open',
    metadata: {
      type: 'extra_contact',
      purchaseId: String(Model.rows[0]._id),
      userId: String(userId),
      serviceId: '',
    },
    ...over,
  });

  it('paid at Stripe but no webhook: becomes paid, the 3 contacts go to the period', async () => {
    pendingRow();
    await expect(refreshPendingExtraContact(userId, deps(stripeSession()))).resolves.toMatchObject({
      status: 'paid',
      quantity: 3,
    });
    expect(Model.rows[0].status).toBe('paid');
    expect(UsageModel.updateOne).toHaveBeenCalledWith(expect.anything(), {
      $inc: { purchasedExtraContacts: 3 },
    });
  });
  it('expired at Stripe: freed, nothing added', async () => {
    pendingRow();
    await refreshPendingExtraContact(
      userId,
      deps(stripeSession({ status: 'expired', payment_status: 'unpaid' }))
    );
    expect(Model.rows[0].status).toBe('expired');
    expect(UsageModel.updateOne).not.toHaveBeenCalled();
  });
  it('still open and unpaid: stays pending', async () => {
    pendingRow();
    await refreshPendingExtraContact(
      userId,
      deps(stripeSession({ status: 'open', payment_status: 'unpaid' }))
    );
    expect(Model.rows[0].status).toBe('pending');
  });
  it('no open checkout: no Stripe call', async () => {
    const getStripeForMode = jest.fn();
    await expect(
      refreshPendingExtraContact(userId, {
        Model,
        entitlementsEnabled: () => true,
        getStripeForMode,
      })
    ).resolves.toBeNull();
    expect(getStripeForMode).not.toHaveBeenCalled();
  });
});

describe('resume / cancel the open checkout («Fortsett betaling» / «Avbryt»)', () => {
  const {
    resumeExtraContactCheckout,
    cancelExtraContactCheckout,
  } = require('../services/subscriptions/v2ExtraContacts');
  const pending = (over = {}) => {
    const row = {
      _id: new mongoose.Types.ObjectId(),
      userId,
      billingPeriodStart: new Date(periodStart),
      stripeMode: 'test',
      amountMinor: 4900,
      currency: 'nok',
      quantity: 1,
      status: 'pending',
      checkoutSessionId: 'cs_test_open',
      expiresAt: new Date(NOW.getTime() + 60_000),
      ...over,
    };
    Model.rows.push(row);
    return row;
  };
  const session = (row, over = {}) => ({
    id: 'cs_test_open',
    url: 'https://checkout.stripe.com/c/pay/cs_test_open',
    mode: 'payment',
    status: 'open',
    payment_status: 'unpaid',
    amount_total: row.amountMinor,
    currency: 'nok',
    livemode: false,
    payment_intent: 'pi_open',
    metadata: {
      type: 'extra_contact',
      purchaseId: String(row._id),
      userId: String(userId),
      serviceId: '',
    },
    ...over,
  });
  const stripeWith = (retrieveSessions, expire = jest.fn(async () => ({}))) => {
    const retrieve = jest.fn();
    retrieveSessions.forEach((s) => retrieve.mockResolvedValueOnce(s));
    const stripe = { checkout: { sessions: { retrieve, expire } } };
    return {
      stripe,
      deps: { Model, entitlementsEnabled: () => true, getStripeForMode: async () => stripe },
    };
  };

  it('resume: an open session gives its Stripe URL back', async () => {
    const row = pending();
    const { deps } = stripeWith([session(row)]);
    await expect(resumeExtraContactCheckout({ userId }, deps)).resolves.toEqual({
      url: 'https://checkout.stripe.com/c/pay/cs_test_open',
      sessionId: 'cs_test_open',
    });
  });
  it('resume: paid meanwhile becomes paid instead of reopening', async () => {
    const row = pending();
    const { deps } = stripeWith([session(row, { status: 'complete', payment_status: 'paid' })]);
    await expect(resumeExtraContactCheckout({ userId }, deps)).resolves.toEqual({
      status: 'paid',
    });
    expect(row.status).toBe('paid');
  });
  it('resume / cancel: nothing open (or only another user\u2019s) is 404', async () => {
    pending({ userId: new mongoose.Types.ObjectId() });
    const { deps } = stripeWith([]);
    await expect(resumeExtraContactCheckout({ userId }, deps)).rejects.toMatchObject({
      status: 404,
      code: 'EXTRA_CONTACT_NOT_FOUND',
    });
    await expect(cancelExtraContactCheckout({ userId }, deps)).rejects.toMatchObject({
      status: 404,
    });
    expect(Model.rows[0].status).toBe('pending'); // the other user's checkout is untouched
  });
  it('cancel: expires the Stripe session first, then the purchase', async () => {
    const row = pending();
    const { stripe, deps } = stripeWith([session(row)]);
    await expect(cancelExtraContactCheckout({ userId }, deps)).resolves.toEqual({
      status: 'expired',
    });
    expect(stripe.checkout.sessions.expire).toHaveBeenCalledWith('cs_test_open');
    expect(row.status).toBe('expired');
    expect(UsageModel.updateOne).not.toHaveBeenCalled();
  });
  it('cancel: paid in the same moment is kept paid, never cancelled', async () => {
    const row = pending();
    const expire = jest.fn(async () => {
      throw Object.assign(new Error('session is complete'), { code: 'checkout_session_complete' });
    });
    const { deps } = stripeWith(
      [session(row), session(row, { status: 'complete', payment_status: 'paid' })],
      expire
    );
    await expect(cancelExtraContactCheckout({ userId }, deps)).resolves.toEqual({ status: 'paid' });
    expect(row.status).toBe('paid');
    expect(UsageModel.updateOne).toHaveBeenCalledWith(expect.anything(), {
      $inc: { purchasedExtraContacts: 1 },
    });
  });
  it('cancel: Stripe down leaves it pending and says so', async () => {
    const row = pending();
    const expire = jest.fn(async () => {
      throw new Error('network');
    });
    const { deps } = stripeWith([session(row), session(row)], expire);
    await expect(cancelExtraContactCheckout({ userId }, deps)).rejects.toMatchObject({
      status: 503,
      code: 'STRIPE_UNAVAILABLE',
    });
    expect(row.status).toBe('pending');
  });
  it('cancel: a checkout Stripe never created is simply expired', async () => {
    const row = pending({ checkoutSessionId: undefined });
    const { stripe, deps } = stripeWith([]);
    await expect(cancelExtraContactCheckout({ userId }, deps)).resolves.toEqual({
      status: 'expired',
    });
    expect(row.status).toBe('expired');
    expect(stripe.checkout.sessions.retrieve).not.toHaveBeenCalled();
  });
});
