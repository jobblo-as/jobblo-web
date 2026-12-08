/**
 * Money bugs 1, 2, 3, 5 and 6 from docs/bugs-implicit-state-2026-12-02.html, against a REAL
 * MongoDB (bug 4 is in paymentLifecycle.test.js). Opt-in:
 *   SAFEPAY_REAL_MONGO_URI=mongodb://127.0.0.1:27017/jobblo-final-test npx jest orderStateMoneyFixes
 *
 *  1. An approved order whose payout never got a Payout row is paid by a sweep.
 *  2. The order table matches the moves the code makes (disputed -> paid), the unrouted
 *     startJob is gone.
 *  3. An admin can authorize a new refund after Stripe failed the start-deadline refund.
 *  5. Dispute resolution never writes a stale Payment/Order back.
 *  6. A `transfer.*` webhook that finds the transfer finishes the payout (Payment, lock,
 *     earnings), not just the Payout row.
 */
jest.mock('../services/payout/releasePayoutToProvider', () => {
  const actual = jest.requireActual('../services/payout/releasePayoutToProvider');
  const release = jest.fn(async () => ({}));
  release.settleTransferredPayout = actual.settleTransferredPayout;
  release.NEEDS_RECONCILIATION = actual.NEEDS_RECONCILIATION;
  return release;
});
jest.mock('../services/notifications', () => ({ notify: jest.fn(async () => {}) }));
jest.mock('../utils/errorLogger', () => ({ logApplicationError: jest.fn(async () => {}) }));
jest.mock('../services/admin/activityService', () => ({ logActivity: jest.fn(async () => {}) }));

const mongoose = require('mongoose');
const Order = require('../models/Order');
const Payment = require('../models/Payment');
const Payout = require('../models/Payout');
const Dispute = require('../models/Dispute');
const User = require('../models/User');
const StripePaymentIncident = require('../models/StripePaymentIncident');
const releasePayoutToProvider = require('../services/payout/releasePayoutToProvider');
const { logApplicationError } = require('../utils/errorLogger');

const uri = process.env.SAFEPAY_REAL_MONGO_URI;
jest.setTimeout(30_000);
const run =
  uri && /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[\w-]+-test(\?.*)?$/.test(uri)
    ? describe
    : describe.skip;

const oid = () => new mongoose.Types.ObjectId();
const minutesAgo = (m) => new Date(Date.now() - m * 60 * 1000);

/** Raw inserts: fixtures describe a state, they do not go through the app's validators. */
async function insertOrder(fields = {}) {
  const doc = {
    _id: oid(),
    customerId: oid(),
    providerId: oid(),
    serviceId: oid(),
    agreedPrice: 1000,
    paymentMethod: 'safepay',
    history: [],
    lastAutoAttemptAt: null,
    ...fields,
  };
  await Order.collection.insertOne(doc);
  return doc;
}
async function insertPayment(orderId, fields = {}) {
  const doc = {
    _id: oid(),
    orderId,
    amount: 1030,
    status: 'completed',
    stripePaymentIntentId: 'pi_1',
    stripeSessionId: 'cs_1',
    ...fields,
  };
  await Payment.collection.insertOne(doc);
  return doc;
}
function fakeRes() {
  const res = { statusCode: 200, body: null };
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (body) => {
    res.body = body;
    return res;
  };
  return res;
}

run('order state money fixes (real Mongo)', () => {
  beforeAll(async () => {
    await mongoose.connect(uri);
  });
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  beforeEach(async () => {
    jest.clearAllMocks();
    await Promise.all(
      [
        Order,
        Payment,
        Payout,
        Dispute,
        User,
        StripePaymentIncident,
        require('../models/Service'),
        require('../models/JobRequest'),
        require('../models/ChatReport'),
        require('../models/ChatMessage'),
      ].map((M) => M.deleteMany({}))
    );
  });

  describe('bug 1: approved order without a Payout row', () => {
    const { payApprovedOrdersWithoutPayout } = require('../services/scheduler/jobs');

    it('pays an approved order whose payout never got a row, once', async () => {
      const order = await insertOrder({
        status: 'completed',
        paymentStatus: 'paid',
        completedAt: minutesAgo(60),
      });
      await insertPayment(order._id);

      const first = await payApprovedOrdersWithoutPayout();
      expect(first).toEqual({ scanned: 1, paid: 1 });
      expect(releasePayoutToProvider).toHaveBeenCalledTimes(1);
      expect(releasePayoutToProvider).toHaveBeenCalledWith(
        expect.objectContaining({
          orderId: order._id,
          providerId: order.providerId,
          grossAmount: 1000,
          platformFee: 0, // the customer paid the fee on top (no checkoutAmountMinor: legacy 0)
          releaseSource: 'customer_approve',
          releasedBy: order.customerId,
          stripePaymentIntentId: 'pi_1',
          stripeCheckoutSessionId: 'cs_1',
        })
      );

      // Stamped: the next run inside the retry window leaves it alone.
      const second = await payApprovedOrdersWithoutPayout();
      expect(second.scanned).toBe(0);
      expect(releasePayoutToProvider).toHaveBeenCalledTimes(1);
    });

    it('leaves alone: a Payout row exists, direct hire, an approval still running, money gone', async () => {
      const withRow = await insertOrder({
        status: 'completed',
        paymentStatus: 'paid',
        completedAt: minutesAgo(60),
      });
      await insertPayment(withRow._id);
      await Payout.collection.insertOne({ orderId: withRow._id, status: 'failed' });

      await insertOrder({
        status: 'completed',
        paymentStatus: 'paid',
        paymentMethod: 'direct',
        completedAt: minutesAgo(60),
      });
      const fresh = await insertOrder({
        status: 'completed',
        paymentStatus: 'paid',
        completedAt: minutesAgo(2),
      });
      await insertPayment(fresh._id);
      const refunded = await insertOrder({
        status: 'completed',
        paymentStatus: 'paid',
        completedAt: minutesAgo(60),
      });
      await insertPayment(refunded._id, { status: 'refunded' });

      await payApprovedOrdersWithoutPayout();
      expect(releasePayoutToProvider).not.toHaveBeenCalled();
    });

    it('a refusal does not stop the batch', async () => {
      const a = await insertOrder({
        status: 'completed',
        paymentStatus: 'paid',
        completedAt: minutesAgo(60),
      });
      const b = await insertOrder({
        status: 'completed',
        paymentStatus: 'paid',
        completedAt: minutesAgo(60),
      });
      await insertPayment(a._id);
      await insertPayment(b._id);
      releasePayoutToProvider.mockRejectedValueOnce(
        Object.assign(new Error('mode unknown'), { code: 'PAYOUT_MODE_UNKNOWN' })
      );

      const result = await payApprovedOrdersWithoutPayout();
      expect(result).toEqual({ scanned: 2, paid: 1 });
      expect(releasePayoutToProvider).toHaveBeenCalledTimes(2);
    });
  });

  describe('bug 2: one order table', () => {
    const { transitionOrder, isValidTransition } = require('../services/order/orderState');

    it('disputed -> paid is legal (a dispute opened before the work started, ruled no_action)', async () => {
      expect(isValidTransition('disputed', 'paid')).toBe(true);
      const order = await insertOrder({ status: 'disputed', paymentStatus: 'paid' });
      const moved = await transitionOrder({ orderId: order._id, to: 'paid' });
      expect(moved.changed).toBe(true);
      expect((await Order.findById(order._id)).status).toBe('paid');
    });

    it('the unrouted startJob that moved awaiting_payment -> in_progress without a check is gone', () => {
      expect(require('../controllers/safepayController').startJob).toBeUndefined();
    });
  });

  describe('bug 3: failed start-deadline refund', () => {
    const {
      retryFailedTimeoutRefund,
      timeoutOperationKeys,
      CANCEL_REASON,
    } = require('../services/safepay/providerConnectTimeout');

    const failedTimeoutOrder = (base) =>
      insertOrder({
        status: 'cancelled',
        cancellationReason: CANCEL_REASON,
        paymentStatus: 'paid',
        startedAt: null,
        paymentIntentId: 'pi_1',
        providerConnectDeadlineAt: minutesAgo(600),
        providerConnectTimeout: {
          status: 'failed',
          operationKey: base,
          lockUntil: new Date(Date.now() + 3600_000),
          lastErrorCode: 'stripe_refund_failed',
        },
      });

    it('each authorized retry gets its own refund key', () => {
      const candidate = { _id: 'o1', paymentIntentId: 'pi_1' };
      expect(timeoutOperationKeys(candidate).operationKey).toBe('safepay-connect-timeout:o1:pi_1');
      expect(
        timeoutOperationKeys({ ...candidate, providerConnectTimeout: { refundAttempt: 2 } })
          .operationKey
      ).toBe('safepay-connect-timeout:o1:pi_1:retry2');
    });

    it('an admin retry claims the failed refund once and runs it at once', async () => {
      const order = await failedTimeoutOrder('safepay-connect-timeout:x:pi_1');
      const adminId = oid();

      // Two admins at once: exactly one claims it.
      const results = await Promise.all([
        retryFailedTimeoutRefund(order._id, adminId),
        retryFailedTimeoutRefund(order._id, adminId),
      ]);
      expect(results.filter((r) => r === null)).toHaveLength(1);
      // No Payment record in this fixture, so the attempt stops in manual review — which
      // proves the refund run started (the claim made the order eligible again).
      expect(results.find((r) => r !== null)).toBe('manual_review');

      const after = await Order.findById(order._id).lean();
      expect(after.providerConnectTimeout.refundAttempt).toBe(1);
      expect(after.providerConnectTimeout.operationKey).toBe(
        `safepay-connect-timeout:${order._id}:pi_1:retry1`
      );
      expect(after.history.map((h) => h.action)).toContain('timeout_refund_retry_authorized');
    });

    it('refuses an order whose refund did not fail', async () => {
      const order = await insertOrder({
        status: 'paid',
        paymentStatus: 'paid',
        providerConnectTimeout: { status: 'pending' },
      });
      expect(await retryFailedTimeoutRefund(order._id, oid())).toBeNull();
    });
  });

  describe('bug 5: dispute resolution writes', () => {
    const { resolveDispute } = require('../controllers/admin/disputesAdminController');
    const admin = { _id: oid() };

    async function openDisputeOn(order, fields = {}) {
      const dispute = await Dispute.create({
        orderId: order._id,
        openedBy: order.customerId,
        openedAgainst: order.providerId,
        openedByRole: 'customer',
        reasonCategory: 'work_not_started',
        title: 'Ikke startet',
        description: 'Utfører har ikke startet.',
        status: 'under_review',
        previousOrderStatus: 'paid',
        ...fields,
      });
      return dispute;
    }
    const resolve = async (disputeId, body) => {
      const res = fakeRes();
      await resolveDispute(
        { params: { disputeId: String(disputeId) }, body, user: admin, headers: {} },
        res,
        (err) => {
          throw err;
        }
      );
      return res;
    };

    it('no_action returns the order to paid through the table, and keeps a webhook refund', async () => {
      const order = await insertOrder({ status: 'disputed', paymentStatus: 'paid' });
      // A Stripe refund webhook recorded `refunded` while the admin had the page open.
      await insertPayment(order._id, { status: 'refunded' });
      const dispute = await openDisputeOn(order);

      const res = await resolve(dispute._id, { outcome: 'no_action', reason: 'Ingen grunn' });
      expect(res.statusCode).toBe(200);

      expect((await Payment.findOne({ orderId: order._id })).status).toBe('refunded');
      const after = await Order.findById(order._id).lean();
      expect(after.status).toBe('paid');
      expect(after.history.at(-1)).toMatchObject({
        action: 'dispute_resolved',
        data: { from: 'disputed', to: 'paid', outcome: 'no_action' },
      });
      expect(logApplicationError).toHaveBeenCalledWith(
        expect.objectContaining({ errorCode: 'DISPUTE_PAYMENT_STATE_CONFLICT' })
      );
    });

    it('the scheduler resolves as the system (no admin): recorded with no user (30-day rule)', async () => {
      const order = await insertOrder({ status: 'disputed', paymentStatus: 'paid' });
      await insertPayment(order._id, { status: 'completed' });
      const dispute = await openDisputeOn(order);
      const res = fakeRes();
      await resolveDispute(
        {
          params: { disputeId: String(dispute._id) },
          body: { outcome: 'no_action', reason: 'Automatisk (fast regel)' },
          user: { _id: null, role: 'system' },
          headers: { 'user-agent': 'jobblo-scheduler' },
          ip: '',
          originalUrl: 'scheduler/autoRefundStaleDisputes',
        },
        res,
        (err) => {
          throw err;
        }
      );
      expect(res.statusCode).toBe(200);
      const after = await Dispute.findById(dispute._id).lean();
      expect(after.status).toBe('resolved');
      expect(after.resolution.resolvedBy ?? null).toBeNull();
      expect((await Order.findById(order._id).lean()).status).toBe('paid');
    });

    it('an order that left `disputed` meanwhile is not written back; the conflict is logged', async () => {
      const order = await insertOrder({ status: 'cancelled', paymentStatus: 'refunded' });
      await insertPayment(order._id, { status: 'completed' });
      const dispute = await openDisputeOn(order);

      const res = await resolve(dispute._id, { outcome: 'no_action', reason: 'Ingen grunn' });
      expect(res.statusCode).toBe(200);
      expect((await Order.findById(order._id)).status).toBe('cancelled');
      expect(logApplicationError).toHaveBeenCalledWith(
        expect.objectContaining({ errorCode: 'DISPUTE_ORDER_STATE_CONFLICT' })
      );
    });

    it('bug 4 too: refuses while a Stripe chargeback on the order is under review', async () => {
      const order = await insertOrder({ status: 'disputed', paymentStatus: 'paid' });
      await insertPayment(order._id, { status: 'disputed' });
      const dispute = await openDisputeOn(order);
      await StripePaymentIncident.collection.insertOne({
        orderId: order._id,
        kind: 'charge_dispute',
        status: 'manual_review',
        eventId: 'evt_cb_1',
        eventType: 'charge.dispute.created',
        livemode: false,
      });

      const res = await resolve(dispute._id, { outcome: 'no_action', reason: 'Ingen grunn' });
      expect(res.statusCode).toBe(409);
      expect((await Dispute.findById(dispute._id)).status).toBe('under_review');
      expect((await Order.findById(order._id)).status).toBe('disputed');
    });
  });

  describe('bug 11: admin listing status follows its order', () => {
    const Service = require('../models/Service');
    const { updateServiceStatus } = require('../controllers/admin/servicesAdminController');
    const setStatus = async (id, status) => {
      const res = fakeRes();
      await updateServiceStatus(
        { params: { id: String(id) }, body: { status }, user: { _id: oid() }, headers: {} },
        res,
        (err) => {
          throw err;
        }
      );
      return res;
    };

    it('refuses to reopen or close a listing whose order holds money', async () => {
      const serviceId = oid();
      await Service.collection.insertOne({ _id: serviceId, title: 'Male', status: 'paid' });
      await insertOrder({ serviceId, status: 'paid', paymentStatus: 'paid' });

      expect((await setStatus(serviceId, 'open')).statusCode).toBe(409);
      expect((await setStatus(serviceId, 'closed')).statusCode).toBe(409);
      expect((await Service.findById(serviceId).lean()).status).toBe('paid');
    });

    it('refuses to reopen a finished job, allows open/close without a live order', async () => {
      const done = oid();
      await Service.collection.insertOne({ _id: done, title: 'Ferdig', status: 'completed' });
      await insertOrder({ serviceId: done, status: 'completed', paymentStatus: 'paid' });
      expect((await setStatus(done, 'open')).statusCode).toBe(409);

      const free = oid();
      await Service.collection.insertOne({ _id: free, title: 'Ledig', status: 'closed' });
      await insertOrder({ serviceId: free, status: 'cancelled', paymentStatus: 'refunded' });
      expect((await setStatus(free, 'open')).statusCode).toBe(200);
      expect((await Service.findById(free).lean()).status).toBe('open');
    });
  });

  describe('bugs 20-27: listings, accounts, disputes, applications', () => {
    const Service = require('../models/Service');
    const JobRequest = require('../models/JobRequest');
    const ChatReport = require('../models/ChatReport');
    const run = async (handler, req) => {
      const res = fakeRes();
      await handler({ headers: {}, params: {}, body: {}, ...req }, res, (err) => {
        throw err;
      });
      return res;
    };

    it('21: a paid order cancelled by a refund puts its listing back on the market', async () => {
      const { releaseListingAfterCancel } = require('../services/order/releaseListing');
      const serviceId = oid();
      await Service.collection.insertOne({ _id: serviceId, title: 'Male', status: 'in_progress' });
      const order = await insertOrder({
        serviceId,
        status: 'cancelled',
        paymentStatus: 'refunded',
      });
      expect(await releaseListingAfterCancel(order)).toBe(true);
      expect((await Service.findById(serviceId).lean()).status).toBe('open');

      // A finished job stays finished.
      const done = oid();
      await Service.collection.insertOne({ _id: done, title: 'Ferdig', status: 'completed' });
      const doneOrder = await insertOrder({ serviceId: done, status: 'cancelled' });
      expect(await releaseListingAfterCancel(doneOrder)).toBe(false);
      expect((await Service.findById(done).lean()).status).toBe('completed');
    });

    it('22: only open listings are public', () => {
      expect(require('../constants/serviceVisibility').PUBLIC_SERVICE_STATUSES).toEqual(['open']);
    });

    it('23: a self-deleted (deactivated) account is a valid User status', () => {
      expect(User.schema.path('accountStatus').enumValues).toContain('deactivated');
    });

    it('24: verifying does not reactivate; an anonymised account is not restored', async () => {
      const { verifyUser, restoreUser } = require('../controllers/admin/usersAdminController');
      const admin = { _id: oid() };
      const inactive = await User.collection.insertOne({
        email: 'off@test.no',
        accountStatus: 'inactive',
        verified: false,
      });
      const res = await run(verifyUser, {
        params: { id: String(inactive.insertedId) },
        user: admin,
      });
      expect(res.statusCode).toBe(200);
      const after = await User.collection.findOne({ _id: inactive.insertedId });
      expect(after).toMatchObject({ verified: true, accountStatus: 'inactive' });

      const active = await User.collection.insertOne({
        email: 'on@test.no',
        accountStatus: 'active',
      });
      await run(verifyUser, { params: { id: String(active.insertedId) }, user: admin });
      expect((await User.collection.findOne({ _id: active.insertedId })).accountStatus).toBe(
        'verified'
      );

      const wiped = await User.collection.insertOne({
        email: 'slettet+x@jobblo.invalid',
        isDeleted: true,
        accountStatus: 'deactivated',
      });
      const refused = await run(restoreUser, {
        params: { id: String(wiped.insertedId) },
        user: admin,
      });
      expect(refused.statusCode).toBe(409);
      expect((await User.collection.findOne({ _id: wiped.insertedId })).isDeleted).toBe(true);

      const archived = await User.collection.insertOne({
        email: 'arkiv@test.no',
        isDeleted: true,
        accountStatus: 'inactive',
      });
      const ok = await run(restoreUser, {
        params: { id: String(archived.insertedId) },
        user: admin,
      });
      expect(ok.statusCode).toBe(200);
      expect(await User.collection.findOne({ _id: archived.insertedId })).toMatchObject({
        isDeleted: false,
        accountStatus: 'active',
      });
    });

    it('26: a dispute from a chat report is opened by the reporter, against the other party', async () => {
      const {
        createDisputeFromReport,
      } = require('../controllers/admin/chatReportsAdminController');
      const order = await insertOrder({ status: 'in_progress', paymentStatus: 'paid' });
      const reportId = oid();
      await ChatReport.collection.insertOne({
        _id: reportId,
        chatId: oid(),
        scope: 'chat',
        reportType: 'harassment',
        reportedBy: order.providerId, // the provider reported
        reportedUser: order.customerId,
        orderId: order._id,
        title: 'Kunden svarer ikke',
        description: 'Ingen svar på en uke.',
        timeline: [],
        internalNotes: [],
        status: 'open',
      });
      const res = await run(createDisputeFromReport, {
        params: { reportId: String(reportId) },
        user: { _id: oid() },
      });
      expect(res.statusCode).toBe(200);
      const dispute = await Dispute.findOne({ orderId: order._id }).lean();
      expect(String(dispute.openedBy)).toBe(String(order.providerId));
      expect(String(dispute.openedAgainst)).toBe(String(order.customerId));
      expect(dispute.openedByRole).toBe('provider');
    });

    it('27: a withdrawal never declines an application that was awarded meanwhile', async () => {
      const { withdrawApplication } = require('../controllers/myApplicationsController');
      const applicant = oid();
      const request = await JobRequest.collection.insertOne({
        serviceId: oid(),
        customerId: applicant,
        providerId: oid(),
        status: 'accepted', // the award landed after the applicant opened the page
      });
      // The handler reads `pending` first; simulate that read losing the race.
      const original = JobRequest.findById;
      JobRequest.findById = async (id) => {
        const doc = await original.call(JobRequest, id);
        doc.status = 'pending';
        return doc;
      };
      try {
        const res = await run(withdrawApplication, {
          params: { requestId: String(request.insertedId) },
          userId: String(applicant),
        });
        expect(res.statusCode).toBe(409);
      } finally {
        JobRequest.findById = original;
      }
      expect((await JobRequest.collection.findOne({ _id: request.insertedId })).status).toBe(
        'accepted'
      );
    });

    it('27: an award does not hire an applicant who withdrew', async () => {
      const { createContract } = require('../controllers/safepayController');
      const owner = oid();
      const applicant = oid();
      const serviceId = oid();
      await Service.collection.insertOne({
        _id: serviceId,
        title: 'Male',
        status: 'open',
        userId: owner,
        price: 1000,
      });
      // Read as pending by the award's first check, withdrawn by the time it claims.
      const request = await JobRequest.collection.insertOne({
        serviceId,
        customerId: applicant,
        providerId: owner,
        status: 'pending',
        withdrawnAt: new Date(),
      });
      const res = await run(createContract, {
        body: {
          serviceId: String(serviceId),
          applicantId: String(applicant),
          requestId: String(request.insertedId),
          direct: true,
        },
        userId: String(owner),
        user: { _id: owner },
      });
      expect(res.statusCode).toBe(409);
      expect(await Order.countDocuments({ serviceId })).toBe(0);
    });

    it('20: account.updated refreshes the owner cache with the payout-gate formula', async () => {
      const { syncConnectAccountFromStripe } = require('../services/stripeConnectReadiness');
      const user = await User.collection.insertOne({
        email: 'p@test.no',
        stripeConnectAccountIdTest: 'acct_1',
        payoutOnboardingStatus: 'enabled',
        payoutEnabled: true,
      });
      const restricted = {
        id: 'acct_1',
        payouts_enabled: true, // the old short formula read this as 'enabled'
        details_submitted: true,
        charges_enabled: true,
        capabilities: { transfers: 'active' },
        requirements: { disabled_reason: 'requirements.past_due', past_due: ['external_account'] },
        metadata: { jobbloUserId: String(user.insertedId) },
      };
      const stripe = { accounts: { retrieve: async () => restricted } };
      expect(await syncConnectAccountFromStripe('acct_1', false, { stripe })).toBe(true);
      expect(await User.collection.findOne({ _id: user.insertedId })).toMatchObject({
        payoutOnboardingStatus: 'restricted',
      });

      // An account that names another owner updates nobody.
      const foreign = { ...restricted, metadata: { jobbloUserId: String(oid()) } };
      const other = { accounts: { retrieve: async () => foreign } };
      expect(await syncConnectAccountFromStripe('acct_1', false, { stripe: other })).toBe(false);
    });
  });

  describe('rescan fixes (3 Dec): admin actions the server must refuse', () => {
    const Service = require('../models/Service');
    const ChatReport = require('../models/ChatReport');
    const run = async (handler, req) => {
      const res = fakeRes();
      await handler({ headers: {}, params: {}, body: {}, ...req }, res, (err) => {
        throw err;
      });
      return res;
    };

    it('an anonymised account keeps its status (status change and reactivate refuse 409)', async () => {
      const {
        updateUserStatus,
        reactivateUser,
      } = require('../controllers/admin/usersAdminController');
      const gone = await User.collection.insertOne({
        email: 'slettet+y@jobblo.invalid',
        isDeleted: true,
        accountStatus: 'deactivated',
      });
      const admin = { _id: oid() };
      const a = await run(updateUserStatus, {
        params: { id: String(gone.insertedId) },
        body: { accountStatus: 'active' },
        user: admin,
      });
      const b = await run(reactivateUser, { params: { id: String(gone.insertedId) }, user: admin });
      expect([a.statusCode, b.statusCode]).toEqual([409, 409]);
      expect((await User.collection.findOne({ _id: gone.insertedId })).accountStatus).toBe(
        'deactivated'
      );
    });

    it('a listing with a paid order cannot be deleted; one with only a cancelled award can', async () => {
      const { deleteService } = require('../controllers/admin/servicesAdminController');
      const held = oid();
      await Service.collection.insertOne({ _id: held, title: 'Betalt', status: 'paid' });
      await insertOrder({ serviceId: held, status: 'paid', paymentStatus: 'paid' });
      const refused = await run(deleteService, {
        params: { id: String(held) },
        user: { _id: oid() },
      });
      expect(refused.statusCode).toBe(409);
      expect(await Service.exists({ _id: held })).toBeTruthy();

      const free = oid();
      await Service.collection.insertOne({ _id: free, title: 'Ledig', status: 'open' });
      await insertOrder({ serviceId: free, status: 'cancelled', paymentStatus: 'unpaid' });
      const ok = await run(deleteService, { params: { id: String(free) }, user: { _id: oid() } });
      expect(ok.statusCode).toBe(200);
      expect(await Service.exists({ _id: free })).toBeFalsy();
    });

    it('a chat report can open a dispute (routed), and a refused one is a 409 with the reason', async () => {
      const router = require('../routes/admin/index');
      const routed = router.stack.some(
        (l) => l.route?.path === '/chat-reports/:reportId/dispute' && l.route.methods.post
      );
      expect(routed).toBe(true);

      const {
        createDisputeFromReport,
      } = require('../controllers/admin/chatReportsAdminController');
      // A direct hire: openDispute refuses ("Tvist kan bare åpnes for oppdrag betalt med SafePay").
      const order = await insertOrder({
        status: 'in_progress',
        paymentStatus: 'paid',
        paymentMethod: 'direct',
      });
      const reportId = oid();
      await ChatReport.collection.insertOne({
        _id: reportId,
        chatId: oid(),
        scope: 'chat',
        reportType: 'harassment',
        reportedBy: order.customerId,
        reportedUser: order.providerId,
        orderId: order._id,
        title: 'Svarer ikke',
        description: 'Ingen svar.',
        timeline: [],
        internalNotes: [],
        status: 'open',
      });
      const res = await run(createDisputeFromReport, {
        params: { reportId: String(reportId) },
        user: { _id: oid() },
      });
      expect(res.statusCode).toBe(409);
      expect(res.body.message).toMatch(/SafePay/);
    });
  });

  describe('rescan 11: chat report outcomes do what they say', () => {
    const ChatReport = require('../models/ChatReport');
    const Chat = require('../models/ChatMessage');
    const run = async (handler, req) => {
      const res = fakeRes();
      await handler({ headers: {}, params: {}, body: {}, ...req }, res, (err) => {
        throw err;
      });
      return res;
    };
    const report = async (over = {}) => {
      const doc = {
        _id: oid(),
        chatId: oid(),
        scope: 'chat',
        reportType: 'harassment',
        reportedBy: oid(),
        reportedUser: oid(),
        title: 'Trakassering',
        description: 'Stygge meldinger.',
        timeline: [],
        internalNotes: [],
        status: 'open',
        ...over,
      };
      await ChatReport.collection.insertOne(doc);
      return doc;
    };

    it('"Chat begrenset" restricts the chat, and nobody can write in it any more', async () => {
      const { resolveReport } = require('../controllers/admin/chatReportsAdminController');
      const { postChatMessage } = require('../controllers/chatController');
      const client = oid();
      const chat = await Chat.collection.insertOne({
        clientId: client,
        providerId: oid(),
        serviceId: oid(),
        status: 'agreed',
        messages: [],
      });
      const r = await report({ chatId: chat.insertedId });
      const res = await run(resolveReport, {
        params: { reportId: String(r._id) },
        body: { outcome: 'chat_restricted', reason: 'Trakassering i chatten' },
        user: { _id: oid() },
      });
      expect(res.statusCode).toBe(200);
      // Its own field: the order stage in `status` is left alone.
      const after = await Chat.collection.findOne({ _id: chat.insertedId });
      expect(after.status).toBe('agreed');
      expect(after.restrictedAt).toBeInstanceOf(Date);
      const sent = await postChatMessage({
        chatId: String(chat.insertedId),
        userId: String(client),
        text: 'Hei',
      });
      expect(sent).toMatchObject({ status: 403, code: 'CHAT_RESTRICTED' });
    });

    it('scan3 A-1: an order step rewriting the chat stage no longer lifts the restriction', async () => {
      const { postChatMessage } = require('../controllers/chatController');
      const { liftRestriction } = require('../controllers/admin/chatsAdminController');
      const client = oid();
      const chat = await Chat.collection.insertOne({
        clientId: client,
        providerId: oid(),
        serviceId: oid(),
        status: 'paid',
        restrictedAt: new Date(),
        messages: [],
      });
      const chatId = String(chat.insertedId);
      // What providerWorkController / checkout / complete do to the chat.
      for (const status of ['in_progress', 'completed', 'cancelled']) {
        await Chat.updateOne({ _id: chat.insertedId }, { $set: { status } });
        expect(
          await postChatMessage({ chatId, userId: String(client), text: 'Hei' })
        ).toMatchObject({ status: 403, code: 'CHAT_RESTRICTED' });
      }

      // Lifting needs a reason, is refused on a free chat, and then the chat is open again.
      const short = await run(liftRestriction, {
        params: { chatId },
        body: { reason: 'ok' },
        user: { _id: oid() },
      });
      expect(short.statusCode).toBe(400);
      const lifted = await run(liftRestriction, {
        params: { chatId },
        body: { reason: 'Saken er avklart med begge' },
        user: { _id: oid() },
      });
      expect(lifted.statusCode).toBe(200);
      const free = await Chat.collection.findOne({ _id: chat.insertedId });
      expect(free.restrictedAt).toBeNull();
      expect(free.status).toBe('cancelled');
      expect(await postChatMessage({ chatId, userId: String(client), text: 'Hei' })).toHaveProperty(
        'message'
      );
      const again = await run(liftRestriction, {
        params: { chatId },
        body: { reason: 'Saken er avklart med begge' },
        user: { _id: oid() },
      });
      expect(again.statusCode).toBe(409);
    });

    it('scan3 A-1: a restricted chat takes no price or contract; an old status-restricted chat lifts', async () => {
      const { updateAgreedPrice, createContract } = require('../controllers/chatController');
      const { liftRestriction } = require('../controllers/admin/chatsAdminController');
      const Service = require('../models/Service');
      const owner = oid();
      const svc = await Service.collection.insertOne({
        userId: owner,
        title: 'Maling',
        price: 500,
      });
      const chat = await Chat.collection.insertOne({
        clientId: owner,
        providerId: oid(),
        serviceId: svc.insertedId,
        status: 'agreed',
        restrictedAt: new Date(),
        messages: [],
      });
      const params = { chatId: String(chat.insertedId) };
      const user = { id: String(owner), _id: owner };
      const price = await run(updateAgreedPrice, { params, body: { agreedPrice: 900 }, user });
      expect(price.statusCode).toBe(403);
      expect(price.body).toMatchObject({ code: 'CHAT_RESTRICTED' });
      const contract = await run(createContract, { params, body: {}, user });
      expect(contract.statusCode).toBe(403);
      expect(contract.body).toMatchObject({ code: 'CHAT_RESTRICTED' });
      expect(await Order.countDocuments({ chatId: chat.insertedId })).toBe(0);

      // Restricted before the field existed: the stage was overwritten, so it gets the nearest one.
      const old = await Chat.collection.insertOne({
        clientId: owner,
        providerId: oid(),
        serviceId: svc.insertedId,
        status: 'restricted',
        messages: [],
      });
      const res = await run(liftRestriction, {
        params: { chatId: String(old.insertedId) },
        body: { reason: 'Gammel begrensning opphevet' },
        user: { _id: oid() },
      });
      expect(res.statusCode).toBe(200);
      expect((await Chat.collection.findOne({ _id: old.insertedId })).status).toBe('requested');
    });

    it('"Bruker suspendert" deactivates the reported user; never a staff account', async () => {
      const { resolveReport } = require('../controllers/admin/chatReportsAdminController');
      const bad = await User.collection.insertOne({
        email: 'bad@test.no',
        role: 'user',
        accountStatus: 'active',
      });
      const r = await report({ reportedUser: bad.insertedId });
      const res = await run(resolveReport, {
        params: { reportId: String(r._id) },
        body: { outcome: 'user_suspended', reason: 'Gjentatte brudd' },
        user: { _id: oid() },
      });
      expect(res.statusCode).toBe(200);
      expect((await User.collection.findOne({ _id: bad.insertedId })).accountStatus).toBe(
        'inactive'
      );

      const staff = await User.collection.insertOne({
        email: 'dev@test.no',
        role: 'developer',
        accountStatus: 'active',
      });
      const r2 = await report({ reportedUser: staff.insertedId });
      const refused = await run(resolveReport, {
        params: { reportId: String(r2._id) },
        body: { outcome: 'user_suspended', reason: 'Gjentatte brudd' },
        user: { _id: oid() },
      });
      expect(refused.statusCode).toBe(409);
      expect((await User.collection.findOne({ _id: staff.insertedId })).accountStatus).toBe(
        'active'
      );
    });

    it('"SafePay-tvist åpnet" needs a dispute; "Bruker begrenset" is no longer accepted', async () => {
      const { resolveReport } = require('../controllers/admin/chatReportsAdminController');
      const r = await report();
      const noDispute = await run(resolveReport, {
        params: { reportId: String(r._id) },
        body: { outcome: 'safepay_dispute_opened', reason: 'Tvist åpnet' },
        user: { _id: oid() },
      });
      expect(noDispute.statusCode).toBe(400);
      const restricted = await run(resolveReport, {
        params: { reportId: String(r._id) },
        body: { outcome: 'user_restricted', reason: 'Begrenset' },
        user: { _id: oid() },
      });
      expect(restricted.statusCode).toBe(400);
      expect((await ChatReport.findById(r._id)).status).toBe('open');
    });
  });

  describe('rescan 35-38: admin lists and details', () => {
    const run = async (handler, req) => {
      const res = fakeRes();
      await handler({ headers: {}, params: {}, body: {}, query: {}, ...req }, res, (err) => {
        throw err;
      });
      return res;
    };

    it('38: the users list finds anonymised (deactivated) accounts', async () => {
      const { getUsers } = require('../controllers/admin/usersAdminController');
      await User.collection.insertMany([
        { email: 'a@test.no', name: 'A', role: 'user', accountStatus: 'active' },
        {
          email: 'slettet+z@jobblo.invalid',
          name: 'Slettet bruker',
          role: 'user',
          accountStatus: 'deactivated',
          isDeleted: true,
        },
      ]);
      const res = await run(getUsers, {
        query: { accountStatus: 'deactivated' },
        user: { _id: oid(), role: 'superAdmin' },
      });
      expect(res.statusCode).toBe(200);
      const users = res.body.data.users;
      expect(users.map((u) => u.email)).toEqual(['slettet+z@jobblo.invalid']);
    });

    it('36: the SafePay detail sends the payment refund fields the page shows', async () => {
      const { getSafePayDetail } = require('../controllers/admin/safePayAdminController');
      const order = await insertOrder({ status: 'cancelled', paymentStatus: 'refunded' });
      await insertPayment(order._id, {
        status: 'refunded',
        refundStatus: 'succeeded',
        refundAmountMinor: 103000,
        refundedAmountMinor: 103000,
        stripeRefundId: 're_1234567890abcdef',
      });
      const res = await run(getSafePayDetail, {
        params: { orderId: String(order._id) },
        user: { _id: oid(), role: 'superAdmin' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.body.data.payment).toMatchObject({
        refundStatus: 'succeeded',
        refundedAmountMinor: 103000,
        stripeRefundId: '...90abcdef',
      });
    });
  });

  describe('bug 6: transfer webhook finishes the payout', () => {
    const { recordStripeTransfer } = require('../services/stripe/financialHistory');

    it('releases the Payment, frees the lock and credits earnings once', async () => {
      const provider = await User.collection.insertOne({ email: 'p@test.no', earnings: 0 });
      const order = await insertOrder({
        providerId: provider.insertedId,
        status: 'completed',
        paymentStatus: 'paid',
      });
      await insertPayment(order._id, { status: 'completed' });
      const payoutId = oid();
      await Order.collection.updateOne(
        { _id: order._id },
        { $set: { payoutLockId: String(payoutId), payoutLockedAt: new Date() } }
      );
      await Payout.collection.insertOne({
        _id: payoutId,
        orderId: order._id,
        providerId: provider.insertedId,
        customerId: order.customerId,
        serviceId: order.serviceId,
        grossAmount: 1000,
        platformFee: 0,
        netProviderAmount: 1000,
        currency: 'NOK',
        status: 'processing',
        stripeConnectAccountId: 'acct_1',
        stripeLivemode: false,
        stripePaymentIntentId: 'pi_1',
      });
      const transfer = {
        id: 'tr_1',
        object: 'transfer',
        destination: 'acct_1',
        amount: 100000,
        amount_reversed: 0,
        reversed: false,
        currency: 'nok',
        created: Math.floor(Date.now() / 1000),
        metadata: { payoutId: String(payoutId), orderId: String(order._id) },
      };

      await recordStripeTransfer(transfer, { livemode: false });
      await recordStripeTransfer(transfer, { livemode: false }); // a redelivered webhook

      expect((await Payout.findById(payoutId)).status).toBe('transferred');
      expect((await Payment.findOne({ orderId: order._id })).status).toBe('released');
      expect((await Order.findById(order._id)).payoutLockId).toBeNull();
      const user = await User.collection.findOne({ _id: provider.insertedId });
      expect(user.earnings).toBe(1000);
    });

    it('never releases a Payment that was refunded', async () => {
      const order = await insertOrder({ status: 'completed', paymentStatus: 'refunded' });
      await insertPayment(order._id, { status: 'refunded' });
      const { settleTransferredPayout } = jest.requireActual(
        '../services/payout/releasePayoutToProvider'
      );
      await settleTransferredPayout({
        _id: oid(),
        orderId: order._id,
        providerId: oid(),
        netProviderAmount: 1000,
      });
      expect((await Payment.findOne({ orderId: order._id })).status).toBe('refunded');
    });
  });
  describe('rescan 42-46: reports, finance history, apply block', () => {
    const run = async (handler, req) => {
      const res = fakeRes();
      await handler({ headers: {}, params: {}, body: {}, query: {}, ...req }, res, (err) => {
        throw err;
      });
      return res;
    };

    it('42: a status change cannot close a report without a decision', async () => {
      const ChatReport = require('../models/ChatReport');
      const { updateStatus } = require('../controllers/admin/chatReportsAdminController');
      const reportId = oid();
      await ChatReport.collection.insertOne({
        _id: reportId,
        chatId: oid(),
        scope: 'chat',
        reportType: 'harassment',
        reportedBy: oid(),
        reportedUser: oid(),
        title: 'Trakassering',
        description: 'Stygge meldinger.',
        timeline: [],
        internalNotes: [],
        status: 'open',
      });
      const closed = await run(updateStatus, {
        params: { reportId: String(reportId) },
        body: { status: 'resolved' },
        user: { _id: oid() },
      });
      expect(closed.statusCode).toBe(400);
      expect((await ChatReport.findById(reportId).lean()).status).toBe('open');

      const review = await run(updateStatus, {
        params: { reportId: String(reportId) },
        body: { status: 'under_review' },
        user: { _id: oid() },
      });
      expect(review.statusCode).toBe(200);
      expect((await ChatReport.findById(reportId).lean()).status).toBe('under_review');
    });

    it('43: a payout that needs reconciliation shows in the transfer history', async () => {
      const { getAdminTransfers } = require('../controllers/safepayFinanceController');
      const order = await insertOrder({ status: 'completed', paymentStatus: 'paid' });
      const payoutId = oid();
      await Payout.collection.insertOne({
        _id: payoutId,
        orderId: order._id,
        providerId: order.providerId,
        customerId: order.customerId,
        serviceId: order.serviceId,
        status: 'reconciliation_required',
        grossAmount: 1000,
        netProviderAmount: 1000,
        transferInitiatedAt: new Date(Date.now() - 60_000),
        createdAt: new Date(Date.now() - 60_000),
      });
      for (const query of [{}, { status: 'reconciliation_required' }]) {
        const res = await run(getAdminTransfers, {
          query,
          user: { _id: oid(), role: 'superAdmin' },
        });
        expect(res.statusCode).toBe(200);
        const row = res.body.items.find((i) => i.payoutId === String(payoutId));
        expect(row).toBeDefined();
        expect(row.status).toBe('reconciliation_required');
      }
    });

    it('46: an open listing with a live order says so (apply is refused anyway)', async () => {
      const Service = require('../models/Service');
      const { getServiceById } = require('../controllers/services/browseController');
      const owner = oid();
      const make = async (title) => {
        const _id = oid();
        await Service.collection.insertOne({
          _id,
          userId: owner,
          title,
          description: 'Maling av stue',
          price: 1000,
          status: 'open',
          createdAt: new Date(),
        });
        return _id;
      };
      const held = await make('Med ordre');
      const free = await make('Uten ordre');
      await insertOrder({ serviceId: held, customerId: owner, status: 'paid' });
      await insertOrder({ serviceId: free, customerId: owner, status: 'cancelled' });

      const heldRes = await run(getServiceById, { params: { id: String(held) }, userId: oid() });
      expect(heldRes.statusCode).toBe(200);
      expect(heldRes.body.hasActiveOrder).toBe(true);
      const freeRes = await run(getServiceById, { params: { id: String(free) }, userId: oid() });
      expect(freeRes.body.hasActiveOrder).toBe(false);
    });
  });
});
