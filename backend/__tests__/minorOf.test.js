/**
 * Øre step 1: the Stripe boundary reads stored amounts through `minorOf` (the øre twin first),
 * and the backfill only writes where the operator named the database.
 */
const { minorOf } = require('../utils/minorUnits');
const { applyAllowed } = require('../scripts/backfill-minor-amounts');

describe('minorOf', () => {
  let errorSpy;
  beforeEach(() => {
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => errorSpy.mockRestore());

  it('reads the øre twin when it agrees with the kroner field', () => {
    expect(
      minorOf({ netProviderAmount: 485, netProviderAmountMinor: 48500 }, 'netProviderAmount')
    ).toBe(48500);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('a twin alone is enough (kroner not selected)', () => {
    expect(minorOf({ agreedPriceMinor: 300000 }, 'agreedPrice')).toBe(300000);
  });

  it('falls back to kroner for records without a twin, exactly as before', () => {
    expect(minorOf({ agreedPrice: 1234.5 }, 'agreedPrice')).toBe(123450);
    expect(minorOf({ agreedPrice: 0.1 + 0.2 }, 'agreedPrice')).toBe(30);
    expect(minorOf({ agreedPrice: 3000, agreedPriceMinor: null }, 'agreedPrice')).toBe(300000);
  });

  it('a twin that disagrees loses to kroner (what every reader used so far) and is logged', () => {
    const payout = { _id: 'p1', netProviderAmount: 485, netProviderAmountMinor: 48400 };
    expect(minorOf(payout, 'netProviderAmount')).toBe(48500);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('[minor-mismatch]'),
      'p1',
      'netProviderAmount',
      485,
      'netProviderAmountMinor',
      48400
    );
  });

  it('no amount, no document, junk: null (never NaN)', () => {
    expect(minorOf(null, 'agreedPrice')).toBeNull();
    expect(minorOf({}, 'agreedPrice')).toBeNull();
    expect(minorOf({ agreedPrice: 'abc' }, 'agreedPrice')).toBeNull();
    expect(minorOf({ agreedPriceMinor: 1.5 }, 'agreedPrice')).toBeNull(); // not a whole øre
  });

  it('an explicit øre path for names that do not follow <field>Minor', () => {
    expect(minorOf({ fee: 9, feeOre: 900 }, 'fee', 'feeOre')).toBe(900);
  });
});

describe('backfill applyAllowed', () => {
  it('a local *-test database needs no confirmation', () => {
    expect(applyAllowed({ host: '127.0.0.1', dbName: 'jobblo-minor-test' })).toBe(true);
    expect(applyAllowed({ host: 'localhost', dbName: 'x-test' })).toBe(true);
  });

  it('anything else only with the exact database name typed', () => {
    const prod = { host: 'cluster0.example.mongodb.net', dbName: 'jobblo' };
    expect(applyAllowed(prod)).toBe(false);
    expect(applyAllowed({ ...prod, confirmDb: 'jobblo-dev' })).toBe(false);
    expect(applyAllowed({ ...prod, confirmDb: 'jobblo' })).toBe(true);
    // A local database that is not a test one is treated like any other.
    expect(applyAllowed({ host: '127.0.0.1', dbName: 'jobblo' })).toBe(false);
    expect(applyAllowed({ host: '127.0.0.1', dbName: '', confirmDb: '' })).toBe(false);
  });
});
