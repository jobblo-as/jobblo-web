const {
  safePayCalculation,
  customerTotal,
  checkoutTotal,
  feeSplit,
  payoutFee,
  safePayFee,
  feeVat,
  feeRuleOf,
  safePayLimitError,
} = require('../utils/safePayAmounts');
const settings = require('../services/config/settings');

describe('SafePay amounts: 3 % on top, min. 29 kr, VAT included; the provider gets the price', () => {
  it.each([
    // [price, fee, customer pays, VAT inside the fee]
    [500, 29, 529, 5.8], // 3 % is 15: the 29 kr floor applies
    [966, 29, 995, 5.8], // 3 % is 28.98 → 29: floor and percent meet
    [1000, 30, 1030, 6], // above the floor: plain 3 %
    [5000, 150, 5150, 30],
    [10000, 300, 10300, 60],
    [50000, 1500, 51500, 300],
  ])('%i kr: fee %i, customer pays %i, VAT %d', (price, fee, total, vat) => {
    expect(checkoutTotal(price)).toBe(total);
    expect(safePayCalculation({ agreedPrice: price })).toEqual({
      basePrice: price,
      fee,
      feeVat: vat,
      customerFee: fee,
      total,
      providerNet: price,
    });
  });

  it('an order charged price + fee pays out the full price', () => {
    const order = { agreedPrice: 500, checkoutAmountMinor: 51500 };
    expect(customerTotal(order)).toBe(515);
    expect(payoutFee(order)).toBe(0);
    expect(safePayCalculation(order).providerNet).toBe(500);
  });

  it('an order charged the price only (old rule) still has the fee taken from its payout', () => {
    const order = { agreedPrice: 500, checkoutAmountMinor: 50000 };
    expect(customerTotal(order)).toBe(500);
    expect(payoutFee(order)).toBe(15);
    expect(safePayCalculation(order)).toMatchObject({
      total: 500,
      customerFee: 0,
      providerNet: 485,
    });
  });

  it('the fee is never counted twice, whatever was charged', () => {
    expect(feeSplit(500, 530, 3)).toEqual({ fee: 15, customerFee: 15, providerFee: 0 });
    expect(feeSplit(500, 490, 3)).toEqual({ fee: 15, customerFee: 0, providerFee: 15 });
    expect(feeSplit(500, 507, 3)).toEqual({ fee: 15, customerFee: 7, providerFee: 8 });
  });

  it('no price is zero, never NaN (the floor needs a price)', () => {
    expect(safePayCalculation({})).toEqual({
      basePrice: 0,
      fee: 0,
      feeVat: 0,
      customerFee: 0,
      total: 0,
      providerNet: 0,
    });
    expect(safePayFee(0)).toBe(0);
  });
});

describe('the floor is part of the order snapshot', () => {
  it('an order checked out with the floor keeps it and pays out the full price', () => {
    const order = {
      agreedPrice: 500,
      checkoutAmountMinor: 52900,
      safePayFeePercent: 3,
      safePayFeeMinNok: 29,
    };
    expect(feeRuleOf(order)).toEqual({ percent: 3, minNok: 29 });
    expect(safePayCalculation(order)).toEqual({
      basePrice: 500,
      fee: 29,
      feeVat: 5.8,
      customerFee: 29,
      total: 529,
      providerNet: 500,
    });
    expect(payoutFee(order)).toBe(0);
  });

  it('an order checked out before the floor existed keeps no floor', () => {
    const order = { agreedPrice: 500, checkoutAmountMinor: 51500, safePayFeePercent: 3 };
    expect(feeRuleOf(order)).toEqual({ percent: 3, minNok: 0 });
    expect(safePayCalculation(order)).toMatchObject({ fee: 15, total: 515, providerNet: 500 });
    expect(payoutFee(order)).toBe(0);
  });

  it('an order checked out before any snapshot: 3 % and no floor', () => {
    expect(feeRuleOf({ agreedPrice: 500, checkoutAmountMinor: 51500 })).toEqual({
      percent: 3,
      minNok: 0,
    });
  });
});

describe('VAT inside the fee', () => {
  it.each([
    [29, 5.8],
    [30, 6],
    [15, 3],
    [31, 6.2],
    [0, 0],
  ])('a %i kr fee holds %d kr VAT (25 % included = a fifth)', (fee, vat) => {
    expect(feeVat(fee)).toBe(vat);
  });
});

describe('with the admin fee percent', () => {
  it('an order checked out at 5 % on top pays the provider the full price', () => {
    const order = { agreedPrice: 1000, checkoutAmountMinor: 105000, safePayFeePercent: 5 };
    expect(safePayCalculation(order)).toEqual({
      basePrice: 1000,
      fee: 50,
      feeVat: 10,
      customerFee: 50,
      total: 1050,
      providerNet: 1000,
    });
    expect(payoutFee(order)).toBe(0);
  });

  it('checkoutTotal and feeSplit take a bare percent (no floor) or a rule', () => {
    expect(checkoutTotal(500, 2.5)).toBe(513); // the fee is whole kroner: 12.5 rounds to 13
    expect(feeSplit(500, 500, 5)).toEqual({ fee: 25, customerFee: 0, providerFee: 25 });
    expect(checkoutTotal(500, { percent: 3, minNok: 29 })).toBe(529);
    expect(checkoutTotal(500, { percent: 3, minNok: 0 })).toBe(515);
  });
});

describe('the SafePay limit (client decision 2026-12-07)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('20 000 kr by default: up to it is allowed, above it is refused with the limit', () => {
    expect(safePayLimitError(20000)).toBeNull();
    expect(safePayLimitError(19999)).toBeNull();
    expect(safePayLimitError(20001)).toMatchObject({
      code: 'safepay_limit_exceeded',
      limitNok: 20000,
      error: expect.stringContaining('uten SafePay'),
    });
  });

  it('0 switches the limit off (after the switch to direct charges)', () => {
    const real = settings.getSettingSync;
    jest
      .spyOn(settings, 'getSettingSync')
      .mockImplementation((key) => (key === 'SAFEPAY_MAX_JOB_NOK' ? 0 : real(key)));
    expect(safePayLimitError(500000)).toBeNull();
  });
});
