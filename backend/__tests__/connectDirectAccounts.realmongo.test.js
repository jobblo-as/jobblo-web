/**
 * Point 2 (docs/direct-charges-plan-2026-12-08.md): the developer Connect Health page and the
 * scheduler's read-only finance sync also cover the providers' new direct accounts
 * (stripeDirectAccountId[Test]), not only the older ones. Against a REAL MongoDB with a fake
 * Stripe. Opt-in:
 *   SAFEPAY_REAL_MONGO_URI=mongodb://127.0.0.1:27017/jobblo-connect-direct-test npx jest connectDirectAccounts
 */
const fake = {};
jest.mock('../config/stripe', () => ({
  ...jest.requireActual('../config/stripe'),
  getStripeConfiguration: async () => ({ testMode: true, mode: 'test', keyModeValid: true }),
  getStripeForMode: async () => fake.stripe,
}));

const mongoose = require('mongoose');
const User = require('../models/User');
const Order = require('../models/Order');
const StripeFinancialSyncState = require('../models/StripeFinancialSyncState');
const settings = require('../services/config/settings');
const connect = require('../services/monitoring/connectHealth');
const { reconcileConnectedAccountsBatch } = require('../services/stripe/financialHistory');

const uri = process.env.SAFEPAY_REAL_MONGO_URI;
jest.setTimeout(30_000);
const run =
  uri && /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[\w-]+-test(\?.*)?$/.test(uri)
    ? describe
    : describe.skip;

const id = () => new mongoose.Types.ObjectId();
const account = (accountId, over = {}) => ({
  id: accountId,
  country: 'NO',
  created: 1765000000,
  payouts_enabled: true,
  details_submitted: true,
  charges_enabled: true,
  capabilities: { transfers: 'active', card_payments: 'active' },
  settings: { payouts: { schedule: { interval: 'daily' } } },
  requirements: {
    currently_due: [],
    past_due: [],
    pending_verification: [],
    eventually_due: [],
    errors: [],
  },
  metadata: {},
  ...over,
});
const manual = { settings: { payouts: { schedule: { interval: 'manual' } } } };
const restricted = {
  requirements: {
    currently_due: ['external_account'],
    past_due: ['external_account'],
    pending_verification: [],
    eventually_due: [],
    errors: [],
  },
};

run('Connect Health and finance sync see the direct accounts (real MongoDB)', () => {
  let switchOn = true;
  const ola = id(); // older account (restricted) + a ready direct account
  const kari = id(); // only a direct account, wrongly on an automatic payout schedule
  const nils = id(); // only an older account
  const customer = id();

  beforeAll(async () => {
    await mongoose.connect(uri, { dbName: 'jobblo-test-connect-direct' });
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
    await Promise.all([User, Order, StripeFinancialSyncState].map((m) => m.deleteMany({})));
    const user = (_id, name, over) => ({
      _id,
      name,
      email: `${name.toLowerCase()}@example.test`,
      password: 'x'.repeat(20),
      ...over,
    });
    await User.create([
      user(ola, 'Ola', {
        stripeConnectAccountIdTest: 'acct_old_ola',
        stripeDirectAccountIdTest: 'acct_dir_ola',
        payoutEnabled: true, // our flags describe the direct account while the switch is on
      }),
      user(kari, 'Kari', { stripeDirectAccountIdTest: 'acct_dir_kari', payoutEnabled: false }),
      user(nils, 'Nils', { stripeConnectAccountIdTest: 'acct_old_nils', payoutEnabled: true }),
      user(customer, 'Kunde'),
    ]);
    const order = (providerId, chargeModel, agreedPrice) => ({
      serviceId: id(),
      customerId: customer,
      providerId,
      status: 'paid',
      paymentStatus: 'paid',
      chargeModel,
      chargeAccountId: chargeModel === 'direct' ? 'acct_dir_kari' : undefined,
      agreedPrice,
    });
    await Order.create([order(kari, 'direct', 4000), order(ola, 'platform', 1000)]);

    const accounts = [
      account('acct_old_ola', restricted),
      account('acct_dir_ola', manual),
      account('acct_dir_kari'), // automatic payouts: never a direct charge
      account('acct_old_nils'),
      account('acct_stray', { metadata: { jobbloUserId: 'nobody' } }),
    ];
    const byId = new Map(accounts.map((a) => [a.id, a]));
    fake.stripe = {
      accounts: {
        list: () =>
          (async function* list() {
            yield* accounts;
          })(),
        retrieve: jest.fn(async (accountId) => byId.get(accountId)),
      },
      transfers: { list: jest.fn(async () => ({ data: [], has_more: false })) },
      payouts: { list: jest.fn(async () => ({ data: [], has_more: false })) },
    };
  });

  const rowOf = (scan, accountId) => scan.providers.find((r) => r.accountId === accountId);
  const codes = (row) => row.issues.map((i) => i.code);

  it('every account is its own row; direct accounts are no longer orphans', async () => {
    const scan = await connect.scan({ force: true });
    expect(scan.providers.map((r) => [r.accountId, r.kind]).sort()).toEqual(
      [
        ['acct_dir_kari', 'direct'],
        ['acct_dir_ola', 'direct'],
        ['acct_old_nils', 'platform'],
        ['acct_old_ola', 'platform'],
      ].sort()
    );
    expect(scan.orphanAccounts.map((a) => a.id)).toEqual(['acct_stray']);
    expect(scan.summary).toMatchObject({ accounts: 4, direct: 2 });
    // Kari has only a direct account: she is not "working without an account".
    expect(scan.withoutAccount.map((p) => p.userId)).not.toContain(String(kari));
  });

  it('a direct account on an automatic payout schedule is critical, and its money is blocked', async () => {
    const row = rowOf(await connect.scan({ force: true }), 'acct_dir_kari');
    expect(row).toMatchObject({ kind: 'direct', current: true, heldNok: 4000, heldOrders: 1 });
    expect(row.stripe.ready).toBe(false);
    expect(codes(row)).toEqual(expect.arrayContaining(['money_blocked', 'payouts_not_manual']));
    expect(row.worst).toBe('critical');
  });

  it('held money sits on the right account: platform orders on the older one', async () => {
    const scan = await connect.scan({ force: true });
    expect(rowOf(scan, 'acct_old_ola')).toMatchObject({ heldNok: 1000, heldOrders: 1 });
    expect(rowOf(scan, 'acct_dir_ola')).toMatchObject({ heldNok: 0, heldOrders: 0 });
    expect(scan.summary.blockedNok).toBe(5000); // Kari's direct 4000 + Ola's older 1000
  });

  it('our cached flags are compared only with the current account', async () => {
    // Switch on: the flags describe the direct account.
    let scan = await connect.scan({ force: true });
    expect(rowOf(scan, 'acct_dir_ola')).toMatchObject({ current: true, issues: [] });
    expect(codes(rowOf(scan, 'acct_old_ola'))).not.toContain('db_says_ready');
    expect(rowOf(scan, 'acct_old_ola').current).toBe(false);

    // Switch off: the older account is current again, and its stale flag shows.
    switchOn = false;
    scan = await connect.scan({ force: true });
    expect(codes(rowOf(scan, 'acct_old_ola'))).toContain('db_says_ready');
    expect(codes(rowOf(scan, 'acct_dir_ola'))).not.toContain('db_says_ready');
    expect(rowOf(scan, 'acct_dir_ola').current).toBe(false);
  });

  it('provider detail opens the asked account, else the current one', async () => {
    const direct = await connect.providerDetail(String(kari));
    expect(direct.user).toMatchObject({
      accountId: 'acct_dir_kari',
      kind: 'direct',
      current: true,
    });
    expect(direct.stripe).toMatchObject({ ready: false, manualPayouts: false });
    expect(direct.issues.map((i) => i.code)).toContain('payouts_not_manual');
    expect(direct.heldOrders).toHaveLength(1);

    const older = await connect.providerDetail(String(ola), { kind: 'platform' });
    expect(older.user).toMatchObject({
      accountId: 'acct_old_ola',
      kind: 'platform',
      current: false,
    });
    expect(older.heldOrders).toHaveLength(1);
    const olaDirect = await connect.providerDetail(String(ola), { kind: 'direct' });
    expect(olaDirect.heldOrders).toHaveLength(0);
    expect(olaDirect.stripe.ready).toBe(true);
  });

  it('finance sync: older accounts get transfers + bank payouts, direct accounts bank payouts', async () => {
    const out = await reconcileConnectedAccountsBatch(fake.stripe, false, { limit: 10 });
    expect(out).toMatchObject({ synchronizedAccounts: 3, failedAccounts: 0 });
    const transferDestinations = fake.stripe.transfers.list.mock.calls.map((c) => c[0].destination);
    expect(transferDestinations.sort()).toEqual(['acct_old_nils', 'acct_old_ola']);
    const payoutAccounts = fake.stripe.payouts.list.mock.calls.map((c) => c[1].stripeAccount);
    expect(payoutAccounts.sort()).toEqual([
      'acct_dir_kari',
      'acct_dir_ola',
      'acct_old_nils',
      'acct_old_ola',
    ]);
    // Read-only: nothing is created at Stripe.
    expect(fake.stripe.transfers.create).toBeUndefined();
    expect(fake.stripe.payouts.create).toBeUndefined();
  });
});
