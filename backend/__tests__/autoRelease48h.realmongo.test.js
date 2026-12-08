/**
 * Client decision 2026-12-07: «No complaint within 48 hours after the job is marked done →
 * automatic payout», against a REAL MongoDB. An order put into review now carries its own
 * release moment (Order.autoReleaseAt, admin setting, 48 h); orders put into review before
 * keep the old 14 days, so the switch never pays out a waiting order early. Opt-in:
 *   SAFEPAY_REAL_MONGO_URI=mongodb://127.0.0.1:27017/jobblo-autorelease-test npx jest autoRelease48h
 */
jest.mock('../services/payout/releasePayoutToProvider', () => jest.fn(async () => ({})));
jest.mock('../services/notifications', () => ({ notify: jest.fn(async () => {}) }));
jest.mock('../utils/errorLogger', () => ({ logApplicationError: jest.fn(async () => {}) }));

const mongoose = require('mongoose');
const Order = require('../models/Order');
const Payment = require('../models/Payment');
const Dispute = require('../models/Dispute');
const releasePayoutToProvider = require('../services/payout/releasePayoutToProvider');
const { notify } = require('../services/notifications');
const settings = require('../services/config/settings');
const { autoReleaseAtFrom, durationText, warnHours } = require('../services/safepay/autoRelease');
const jobs = require('../services/scheduler/jobs');

const uri = process.env.SAFEPAY_REAL_MONGO_URI;
jest.setTimeout(30_000);
const run =
  uri && /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[\w-]+-test(\?.*)?$/.test(uri)
    ? describe
    : describe.skip;

const HOUR = 3600 * 1000;
const oid = () => new mongoose.Types.ObjectId();
const ago = (ms) => new Date(Date.now() - ms);

async function inReview(fields) {
  const order = {
    _id: oid(),
    customerId: oid(),
    providerId: oid(),
    serviceId: oid(),
    status: 'ready_for_review',
    paymentStatus: 'paid',
    paymentMethod: 'safepay',
    agreedPrice: 1000,
    checkoutAmountMinor: 103000,
    safePayFeePercent: 3,
    history: [],
    autoReleaseWarnedAt: null,
    ...fields,
  };
  await Order.collection.insertOne(order);
  await Payment.collection.insertOne({
    _id: oid(),
    orderId: order._id,
    amount: 1030,
    status: 'completed',
    stripePaymentIntentId: 'pi_1',
    stripeSessionId: 'cs_1',
  });
  return order;
}
const statusOf = async (o) => (await Order.findById(o._id).lean()).status;

describe('the 48 h window (no database)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('is fixed from the admin setting when the order goes into review', () => {
    const now = new Date('2026-12-08T10:00:00Z');
    expect(autoReleaseAtFrom(now).toISOString()).toBe('2026-12-10T10:00:00.000Z'); // 48 h
    const real = settings.getSettingSync;
    jest
      .spyOn(settings, 'getSettingSync')
      .mockImplementation((k) => (k === 'SAFEPAY_AUTO_RELEASE_HOURS' ? 6 : real(k)));
    expect(autoReleaseAtFrom(now).toISOString()).toBe('2026-12-08T16:00:00.000Z');
    // The warning is never longer than the window (24 h warning, 6 h window).
    expect(warnHours()).toBe(6);
  });

  it.each([
    [48, '2 dager'],
    [24, '1 dag'],
    [36, '36 timer'],
    [1, '1 time'],
    [0.2, '1 time'],
  ])('%s hours read as «%s»', (h, text) => {
    expect(durationText(h)).toBe(text);
  });
});

run('auto-release: 48 h for new orders, the old 14 days for older ones (real MongoDB)', () => {
  beforeAll(async () => {
    // Its own database: the real-Mongo suites run side by side and drop theirs at the end.
    await mongoose.connect(uri, { dbName: 'jobblo-test-auto-release' });
  });
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  beforeEach(async () => {
    jest.clearAllMocks();
    await Promise.all([Order.deleteMany({}), Payment.deleteMany({}), Dispute.deleteMany({})]);
  });

  it('a new order is paid out at its own moment; an older one waiting 3 days is not', async () => {
    const fresh = await inReview({
      readyForReviewAt: ago(49 * HOUR),
      autoReleaseAt: ago(1 * HOUR), // 48 h after it was marked done
    });
    const older = await inReview({ readyForReviewAt: ago(3 * 24 * HOUR) }); // no autoReleaseAt
    const notYet = await inReview({
      readyForReviewAt: ago(10 * HOUR),
      autoReleaseAt: new Date(Date.now() + 38 * HOUR),
    });

    await jobs.autoReleaseStaleReviews();

    expect(await statusOf(fresh)).toBe('completed');
    expect(await statusOf(older)).toBe('ready_for_review'); // still on its 14 days
    expect(await statusOf(notYet)).toBe('ready_for_review');
    expect(releasePayoutToProvider).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: fresh.customerId,
        content: 'Oppdraget ble automatisk godkjent etter 2 dager, og betalingen er utbetalt.',
      })
    );
    const history = (await Order.findById(fresh._id).lean()).history.at(-1);
    expect(history.data.reason).toBe('Automatisk frigitt etter 2 dager uten svar');
  });

  it('an older order is still paid out after 14 days', async () => {
    const older = await inReview({ readyForReviewAt: ago(15 * 24 * HOUR) });
    await jobs.autoReleaseStaleReviews();
    expect(await statusOf(older)).toBe('completed');
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        content: 'Oppdraget ble automatisk godkjent etter 14 dager, og betalingen er utbetalt.',
      })
    );
  });

  it('never over an open dispute', async () => {
    const order = await inReview({ readyForReviewAt: ago(49 * HOUR), autoReleaseAt: ago(HOUR) });
    await Dispute.collection.insertOne({ _id: oid(), orderId: order._id, status: 'open' });
    await jobs.autoReleaseStaleReviews();
    expect(await statusOf(order)).toBe('ready_for_review');
    expect(releasePayoutToProvider).not.toHaveBeenCalled();
  });

  it('warns 24 h before its own moment, once; an older order on its old days', async () => {
    const soon = await inReview({
      readyForReviewAt: ago(30 * HOUR),
      autoReleaseAt: new Date(Date.now() + 18 * HOUR),
    });
    const later = await inReview({
      readyForReviewAt: ago(1 * HOUR),
      autoReleaseAt: new Date(Date.now() + 47 * HOUR),
    });
    const olderEarly = await inReview({ readyForReviewAt: ago(5 * 24 * HOUR) }); // 14 d - 3 d = 11 d

    expect(await jobs.warnBeforeAutoRelease()).toEqual({ warned: 1 });
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: soon.customerId,
        content:
          'Du har 18 timer på deg til å godkjenne oppdraget. Etter det frigis betalingen automatisk.',
      })
    );
    expect((await Order.findById(later._id).lean()).autoReleaseWarnedAt).toBeNull();
    expect((await Order.findById(olderEarly._id).lean()).autoReleaseWarnedAt).toBeNull();
    // Once only.
    expect(await jobs.warnBeforeAutoRelease()).toEqual({ warned: 0 });
  });
});
