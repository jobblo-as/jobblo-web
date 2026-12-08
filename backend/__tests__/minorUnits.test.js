const { toMinor } = require('../utils/minorUnits');

describe('toMinor: kroner → whole øre', () => {
  it.each([
    [515, 51500],
    [0, 0],
    [12.5, 1250],
    [0.1 + 0.2, 30], // the float that is 0.30000000000000004 in kroner
    [19.99, 1999],
    ['49', 4900],
  ])('%p kr → %p øre', (kr, ore) => {
    expect(toMinor(kr)).toBe(ore);
  });

  it.each([null, undefined, '', 'abc', NaN, Infinity, 1e300])('%p is not an amount', (v) => {
    expect(toMinor(v)).toBeNull();
  });
});

describe('the four money models carry the øre twins', () => {
  it.each([
    ['Order', ['agreedPriceMinor', 'priceMinor']],
    ['Payment', ['amountMinor']],
    [
      'Payout',
      ['grossAmountMinor', 'platformFeeMinor', 'taxAmountMinor', 'netProviderAmountMinor'],
    ],
    [
      'SafePayHistory',
      [
        'amountsMinor.agreedPrice',
        'amountsMinor.fee',
        'amountsMinor.tax',
        'amountsMinor.totalCustomer',
        'amountsMinor.netProvider',
      ],
    ],
  ])('%s', (name, paths) => {
    const Model = require(`../models/${name}`);
    for (const p of paths) expect(Model.schema.path(p)).toBeDefined();
  });
});
