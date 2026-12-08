/**
 * Admin settings (spec section 8): bounds, defaults without a database, and that each money
 * path uses the setting for NEW money only (an order keeps its SafePay percent, a purchase
 * keeps its price).
 */
const mongoose = require('mongoose');
const settings = require('../services/config/settings');
const { safePayFee, feeRuleOf, safePayCalculation } = require('../utils/safePayAmounts');

afterEach(() => jest.restoreAllMocks());

describe('validateSetting', () => {
  it.each([
    ['SAFEPAY_FEE_PERCENT', 2.55, 2.55],
    ['SAFEPAY_FEE_PERCENT', '4', 4],
    ['SAFEPAY_FEE_PERCENT', 0, 0],
    ['SAFEPAY_FEE_MIN_NOK', 29, 29],
    ['SAFEPAY_FEE_MIN_NOK', 0, 0],
    ['URGENT_PRICE_NOK', 15, 15],
    ['URGENT_DURATION_MINUTES', 1440, 1440],
    ['FREE_PRIVATE_JOB_PRICE_LIMIT', 5000, 5000],
  ])('%s accepts %p', (key, raw, value) => {
    expect(settings.validateSetting(key, raw)).toEqual({ value });
  });

  it.each([
    ['SAFEPAY_FEE_PERCENT', 2.555], // three decimals
    ['SAFEPAY_FEE_PERCENT', 25], // above 20 %
    ['SAFEPAY_FEE_PERCENT', -1],
    ['SAFEPAY_FEE_MIN_NOK', 29.5], // whole kroner
    ['SAFEPAY_FEE_MIN_NOK', -1],
    ['URGENT_PRICE_NOK', 2], // Stripe minimum is 3 kr
    ['URGENT_PRICE_NOK', 15.5], // whole kroner
    ['URGENT_DURATION_MINUTES', 0],
    ['FREE_PRIVATE_JOB_PRICE_LIMIT', 'abc'],
    ['FREE_PRIVATE_JOB_PRICE_LIMIT', { $gt: 0 }], // never an object from the client
    ['UNKNOWN_KEY', 1],
  ])('%s refuses %p', (key, raw) => {
    expect(settings.validateSetting(key, raw)).toHaveProperty('error');
  });

  it('without a database every setting is its default (behaviour as before)', () => {
    settings.resetSettingsCache();
    expect(settings.getSettingSync('FREE_PRIVATE_JOB_PRICE_LIMIT')).toBe(5000);
    expect(settings.getSettingSync('SAFEPAY_FEE_PERCENT')).toBe(3);
    expect(settings.getSettingSync('SAFEPAY_FEE_MIN_NOK')).toBe(29);
    expect(settings.getSettingSync('URGENT_PRICE_NOK')).toBe(39);
    expect(settings.publicSettings()).toEqual({
      FREE_PRIVATE_JOB_PRICE_LIMIT: 5000,
      SAFEPAY_FEE_PERCENT: 3,
      SAFEPAY_FEE_MIN_NOK: 29,
      URGENT_PRICE_NOK: 39,
      URGENT_DURATION_MINUTES: settings.getSettingSync('URGENT_DURATION_MINUTES'),
      PROMOTION_PRICE_NOK: 15,
      PROMOTION_DURATION_MINUTES: 1440,
      // The Vipps logo switch; the other payment switches are never public.
      VIPPS_PAYMENT_LIVE: false,
      SAFEPAY_MAX_JOB_NOK: 20000,
      // Point 2 switch: public so the hiring page leaves the limit to the server.
      SAFEPAY_DIRECT_CHARGES_ENABLED: false,
    });
  });

  it.each([
    ['SAFEPAY_VIPPS_ENABLED', true, true],
    ['SAFEPAY_VIPPS_ENABLED', 'false', false],
    ['VIPPS_PAYMENT_LIVE', 'true', true],
    ['STRIPE_VAT_TAX_RATE_ID', ' txr_1AbC ', 'txr_1AbC'],
    ['STRIPE_VAT_TAX_RATE_ID_TEST', '', ''], // empty: off
  ])('switch / text %s accepts %p', (key, raw, value) => {
    expect(settings.validateSetting(key, raw)).toEqual({ value });
  });

  it.each([
    ['SAFEPAY_VIPPS_ENABLED', 'yes'],
    ['SAFEPAY_VIPPS_ENABLED', 1],
    ['STRIPE_VAT_TAX_RATE_ID', 'price_123'], // not a tax rate id
    ['STRIPE_VAT_TAX_RATE_ID', { $ne: '' }], // never an object from the client
    ['STRIPE_VAT_TAX_RATE_ID', 'txr_' + 'a'.repeat(120)],
  ])('switch / text %s refuses %p', (key, raw) => {
    expect(settings.validateSetting(key, raw)).toHaveProperty('error');
  });

  it('the SafePay Vipps switch falls back to the old env switch until an admin saves it', () => {
    settings.resetSettingsCache();
    const saved = process.env.SAFEPAY_VIPPS_ENABLED;
    process.env.SAFEPAY_VIPPS_ENABLED = 'true';
    expect(settings.getSettingSync('SAFEPAY_VIPPS_ENABLED')).toBe(true);
    delete process.env.SAFEPAY_VIPPS_ENABLED;
    expect(settings.getSettingSync('SAFEPAY_VIPPS_ENABLED')).toBe(false);
    if (saved !== undefined) process.env.SAFEPAY_VIPPS_ENABLED = saved;
  });
});

describe('SafePay: an order keeps the percent it was checked out under', () => {
  it('its own snapshot wins over a changed setting', () => {
    jest.spyOn(settings, 'getSettingSync').mockReturnValue(5);
    const order = { agreedPrice: 1000, checkoutAmountMinor: 100000, safePayFeePercent: 3 };
    expect(feeRuleOf(order).percent).toBe(3);
    expect(safePayCalculation(order)).toMatchObject({ fee: 30, providerNet: 970 });
  });

  it('checked out before the snapshot existed: the old 3 %', () => {
    jest.spyOn(settings, 'getSettingSync').mockReturnValue(5);
    expect(feeRuleOf({ agreedPrice: 1000, checkoutAmountMinor: 100000 }).percent).toBe(3);
  });

  it('not checked out yet: the current setting', () => {
    jest.spyOn(settings, 'getSettingSync').mockReturnValue(5);
    expect(feeRuleOf({ agreedPrice: 1000 }).percent).toBe(5);
    // Not paid yet: the customer is charged price + fee, the provider gets the full price.
    expect(safePayCalculation({ agreedPrice: 1000 })).toMatchObject({
      fee: 50,
      total: 1050,
      providerNet: 1000,
    });
  });

  it('at 3 % the rounding is exactly the old Math.round(price * 0.03)', () => {
    for (let price = 0; price <= 20000; price += 1) {
      expect(safePayFee(price, 3)).toBe(Math.round(price * 0.03));
    }
  });
});

describe('«Haster»: a new checkout uses the price setting, a purchase keeps its own', () => {
  const urgent = require('../services/urgentPurchase');
  const User = require('../models/User');
  const userId = new mongoose.Types.ObjectId();

  const deps = (Model, stripe) => ({
    Model,
    getStripeConfiguration: async () => ({ keyModeValid: true, testMode: true, mode: 'test' }),
    getStripeForMode: async () => stripe,
    resolveStripeCustomer: async () => 'cus_1',
  });
  const emptyModel = () => ({
    findOne: jest.fn(() => {
      const chain = { select: () => chain, lean: async () => null };
      return chain;
    }),
    updateMany: jest.fn(async () => ({})),
    updateOne: jest.fn(async () => ({})),
    create: jest.fn(async (doc) => ({ _id: new mongoose.Types.ObjectId(), ...doc })),
  });

  it('charges the price set by the admin', async () => {
    jest.spyOn(settings, 'getSetting').mockResolvedValue(15);
    jest.spyOn(User, 'findById').mockResolvedValue({ _id: userId });
    const Model = emptyModel();
    const stripe = {
      checkout: {
        sessions: {
          create: jest.fn(async () => ({ id: 'cs_new', url: 'https://checkout.stripe.test/new' })),
        },
      },
    };
    const out = await urgent.createUrgentCheckout({ userId }, deps(Model, stripe));
    expect(Model.create).toHaveBeenCalledWith(expect.objectContaining({ amountMinor: 1500 }));
    expect(stripe.checkout.sessions.create.mock.calls[0][0].line_items[0].price_data).toMatchObject(
      { unit_amount: 1500 }
    );
    expect(out).toMatchObject({ sessionId: 'cs_new', priceNok: 15 });
  });

  it('an unused purchase bought at the old price is handed back at that price', async () => {
    jest.spyOn(settings, 'getSetting').mockResolvedValue(15);
    const paid = { _id: new mongoose.Types.ObjectId(), amountMinor: 3900 };
    const Model = {
      ...emptyModel(),
      findOne: jest.fn((q) => {
        const chain = {
          select: () => chain,
          lean: async () => (q.status === 'paid' ? paid : null),
        };
        return chain;
      }),
    };
    const out = await urgent.createUrgentCheckout({ userId }, deps(Model, {}));
    expect(out).toEqual({ alreadyPaid: true, purchaseId: String(paid._id), priceNok: 39 });
  });
});

describe('free contact limit comes from the setting', () => {
  const { consumeApplicationContact } = require('../services/subscriptions/v2Entitlements');

  // Minimal private V2 user with one paid period; the switch FREE_PRIVATE_JOBS_UNDER_10000 on.
  const fixture = () => {
    const userId = new mongoose.Types.ObjectId();
    const planId = new mongoose.Types.ObjectId();
    const start = new Date('2026-10-01T00:00:00Z');
    const end = new Date('2026-11-01T00:00:00Z');
    const lean = (v) => ({ lean: async () => v, then: (r, j) => Promise.resolve(v).then(r, j) });
    const usage = {
      _id: new mongoose.Types.ObjectId(),
      userId,
      planId,
      periodType: 'free',
      billingPeriodStart: start,
      billingPeriodEnd: end,
      includedContacts: 5,
      consumedIncludedContacts: 0,
      purchasedExtraContacts: 0,
      consumedExtraContacts: 0,
      contactOperations: [],
    };
    return { userId, usage, lean, planId };
  };

  it.each([
    [3000, 2999, true],
    [3000, 3000, false],
    [8000, 7999, true],
    [8000, null, false], // unknown total (e.g. Timepris without hours): one contact
  ])('limit %i: a %i kr job is free = %p', async (limit, price, free) => {
    jest.spyOn(settings, 'getSetting').mockResolvedValue(limit);
    const { userId, usage, lean, planId } = fixture();
    const User = require('../models/User');
    jest.spyOn(User, 'findById').mockReturnValue({
      select: () => ({ lean: async () => ({ _id: userId, role: 'user', planType: 'private' }) }),
      lean: async () => ({ _id: userId, role: 'user', planType: 'private' }),
      then: (r) => r({ _id: userId, role: 'user', planType: 'private' }),
    });
    const result = await consumeApplicationContact(
      { userId, jobRequestId: new mongoose.Types.ObjectId(), servicePrice: price },
      {
        env: { SUBSCRIPTION_V2_ENTITLEMENTS_ENABLED: 'true' },
        SubscriptionModel: { findOne: () => lean(null) },
        PlanModel: {
          findOne: () =>
            lean({
              _id: planId,
              name: 'Standard',
              price: 0,
              type: 'private',
              entitlements: { freeContact: 5 },
            }),
          findById: () =>
            lean({
              _id: planId,
              name: 'Standard',
              price: 0,
              type: 'private',
              entitlements: { freeContact: 5 },
            }),
        },
        UserModel: User,
        VippsSubscriptionModel: {
          findOne: () => ({ lean: async () => null }),
          exists: async () => null,
        },
        UsageModel: {
          findOne: () => lean(usage),
          findOneAndUpdate: jest.fn(async () => usage),
        },
        GlobalConfigModel: { findOne: () => lean({ value: true }) },
      }
    ).catch((error) => ({ error }));
    if (free) expect(result).toMatchObject({ exempt: true });
    else expect(result.exempt).toBeUndefined();
  });
});
