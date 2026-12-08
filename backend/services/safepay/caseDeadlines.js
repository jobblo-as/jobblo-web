/**
 * Fixed rules for money held by SafePay (client decision 2026-12-07, «Jobblo never makes
 * decisions itself»):
 *
 *  - A dispute with no agreement within SAFEPAY_DISPUTE_AUTO_REFUND_DAYS (30) is refunded to
 *    the customer automatically. It goes through the admin's own resolveDispute, so the money
 *    path is the same one (compare-and-swap, Stripe idempotency, the refused-while-chargeback
 *    rule: a bank chargeback is decided by the bank, never here).
 *  - A case whose money is still held after SAFEPAY_CASE_ALERT_DAYS (80) raises an alert for
 *    the super admins, once: Stripe allows refunds and payouts within 90 days.
 *
 * Both run from the scheduler (services/scheduler/index.js) and are safe to run any number of
 * times at once.
 */
const Dispute = require('../../models/Dispute');
const Order = require('../../models/Order');
const User = require('../../models/User');
const Notification = require('../../models/Notification');
const settings = require('../config/settings');
const { logApplicationError } = require('../../utils/errorLogger');

const DAY = 24 * 60 * 60 * 1000;
const ACTIVE_DISPUTE = [
  'open',
  'under_review',
  'waiting_for_customer',
  'waiting_for_provider',
  'evidence_submitted',
];
// Money taken and neither paid out nor refunded.
const HELD_ORDER = ['paid', 'in_progress', 'ready_for_review', 'disputed'];

/** A response object for calling an admin handler from the scheduler. */
function captureRes() {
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

async function autoRefundStaleDisputes({ now = new Date(), limit = 20 } = {}) {
  const days = settings.getSettingSync('SAFEPAY_DISPUTE_AUTO_REFUND_DAYS');
  const due = await Dispute.find({
    status: { $in: ACTIVE_DISPUTE },
    openedAt: { $lte: new Date(now.getTime() - days * DAY) },
    // Not decided yet (a decision whose money is still moving is the admin's to retry).
    'resolution.outcome': null,
  })
    .sort({ openedAt: 1 })
    .select('_id')
    .limit(limit)
    .lean();

  const { resolveDispute } = require('../../controllers/admin/disputesAdminController');
  let refunded = 0;
  let skipped = 0;
  for (const { _id } of due) {
    const res = captureRes();
    try {
      await resolveDispute(
        {
          params: { disputeId: String(_id) },
          body: {
            outcome: 'full_refund_to_customer',
            reason: `Automatisk refusjon: ingen enighet innen ${days} dager (fast regel).`,
          },
          // The system, not an admin: recorded as no user.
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
      if (res.statusCode < 300) refunded += 1;
      else skipped += 1; // e.g. an open bank chargeback: the bank decides
    } catch (err) {
      skipped += 1;
      await logApplicationError({
        error: err,
        requestPath: 'scheduler/autoRefundStaleDisputes',
        httpMethod: 'POST',
        httpStatus: 500,
        errorCode: 'DISPUTE_AUTO_REFUND_FAILED',
        source: 'scheduler',
        metadata: { disputeId: String(_id) },
      }).catch(() => {});
    }
  }
  return { due: due.length, refunded, skipped };
}

async function alertLongOpenCases({ now = new Date(), limit = 50 } = {}) {
  const days = settings.getSettingSync('SAFEPAY_CASE_ALERT_DAYS');
  const before = new Date(now.getTime() - days * DAY);
  const due = await Order.find({
    paymentMethod: { $ne: 'direct' },
    paymentStatus: 'paid',
    status: { $in: HELD_ORDER },
    longOpenAlertedAt: null,
    $or: [
      { paymentConfirmedAt: { $lte: before } },
      { paymentConfirmedAt: null, createdAt: { $lte: before } },
    ],
  })
    .select('_id status')
    .limit(limit)
    .lean();
  if (due.length === 0) return { alerted: 0 };

  const admins = await User.find({ role: 'superAdmin', isDeleted: { $ne: true } })
    .select('_id')
    .lean();
  let alerted = 0;
  for (const order of due) {
    // Once per order, also when two runs overlap.
    const claimed = await Order.findOneAndUpdate(
      { _id: order._id, longOpenAlertedAt: null },
      { $set: { longOpenAlertedAt: now } }
    );
    if (!claimed) continue;
    if (admins.length) {
      await Notification.insertMany(
        admins.map((a) => ({
          userId: a._id,
          type: 'alert',
          content: `SafePay-sak åpen i over ${days} dager (ordre ${order._id}, ${order.status}). Stripe tillater refusjon og utbetaling innen 90 dager.`,
          orderId: order._id,
        }))
      );
    }
    alerted += 1;
  }
  return { alerted };
}

module.exports = { autoRefundStaleDisputes, alertLongOpenCases, ACTIVE_DISPUTE, HELD_ORDER };
