const Dispute = require('../../models/Dispute');
const Order = require('../../models/Order');
const Payment = require('../../models/Payment');
const Payout = require('../../models/Payout');
const StripeFinancialOperation = require('../../models/StripeFinancialOperation');
const StripePaymentIncident = require('../../models/StripePaymentIncident');
const SafePayHistory = require('../../models/SafePayHistory');
const Chat = require('../../models/ChatMessage');
const Notification = require('../../models/Notification');
const User = require('../../models/User');
const { logApplicationError } = require('../../utils/errorLogger');
const {
  asyncHandler,
  sendSuccess,
  sendError,
  buildPagination,
} = require('../../utils/apiResponse');
const { parsePagination, parseObjectId, parseSort, parseDate } = require('../../utils/pagination');
const { logActivity } = require('../../services/admin/activityService');
const { notify } = require('../../services/notifications');
const { safePayFee, feeRuleOf, feeSplit } = require('../../utils/safePayAmounts');
const { transitionOrder } = require('../../services/order/orderState');
const { getStripeForMode } = require('../../config/stripe');
const { isDirect, onAccountArgs } = require('../../services/safepay/directCharges');
const {
  executeRefund,
  executeTransferReversal,
} = require('../../services/stripe/financialOperations');
const { minorOf } = require('../../utils/minorUnits');
const {
  DISPUTE_ELIGIBLE_STATUSES,
  hasUnresolvedPayout,
  UNRESOLVED_PAYOUT_MESSAGE,
} = require('../../services/admin/safePayStateService');

const SORT_FIELDS = ['createdAt', 'updatedAt', 'openedAt'];
/** A `pending` resolution idle this long is no longer being run by a live request. */
const PENDING_RESOLUTION_RETRY_MS = 10 * 60 * 1000;
const VALID_STATUSES = [
  'open',
  'under_review',
  'waiting_for_customer',
  'waiting_for_provider',
  'evidence_submitted',
  'resolved',
  'closed',
  'cancelled',
];
const VALID_PRIORITIES = ['low', 'medium', 'high', 'critical'];

function stripeId(value) {
  return typeof value === 'string' ? value : value?.id || null;
}

async function verifyDisputePayment(stripe, order, payment) {
  // A direct order's payment lives on the provider's account, without a platform customer.
  const direct = isDirect(order);
  const session = await stripe.checkout.sessions.retrieve(
    payment.stripeSessionId,
    ...onAccountArgs(order)
  );
  const intent = await stripe.paymentIntents.retrieve(
    payment.stripePaymentIntentId,
    ...onAccountArgs(order)
  );
  const chargeId = stripeId(intent.latest_charge);
  if (!chargeId) throw new Error('Verified SafePay charge is unavailable for this dispute.');
  const charge = await stripe.charges.retrieve(
    chargeId,
    ...onAccountArgs(order, { expand: ['dispute'] })
  );
  const expectedAmount = order.checkoutAmountMinor;
  const customerId = direct ? null : order.checkoutCustomerId;
  if (
    !expectedAmount ||
    (!direct && !customerId) ||
    session.id !== order.checkoutSessionId ||
    session.id !== payment.stripeSessionId ||
    session.livemode !== (order.checkoutMode === 'live') ||
    session.status !== 'complete' ||
    session.payment_status !== 'paid' ||
    session.mode !== 'payment' ||
    stripeId(session.payment_intent) !== payment.stripePaymentIntentId ||
    (!direct && stripeId(session.customer) !== customerId) ||
    String(session.metadata?.orderId) !== String(order._id) ||
    String(session.metadata?.userId) !== String(order.customerId) ||
    session.amount_total !== expectedAmount ||
    String(session.currency).toLowerCase() !==
      String(order.checkoutCurrency || 'nok').toLowerCase() ||
    intent.id !== payment.stripePaymentIntentId ||
    intent.status !== 'succeeded' ||
    intent.amount_received !== expectedAmount ||
    (!direct && stripeId(intent.customer) !== customerId) ||
    charge.id !== chargeId ||
    charge.paid !== true ||
    charge.captured !== true ||
    charge.amount !== expectedAmount ||
    charge.currency !== session.currency ||
    stripeId(charge.payment_intent) !== payment.stripePaymentIntentId ||
    (!direct && stripeId(charge.customer) !== customerId) ||
    // `disputed` stays true after a chargeback is WON; only an open or lost one blocks.
    (charge.disputed === true && !['won', 'warning_closed'].includes(charge.dispute?.status))
  ) {
    throw new Error('SafePay payment does not match the order; manual reconciliation is required.');
  }
  return { session, intent, charge, chargeId };
}

// ── Disputes list ─────────────────────────────────────────────────────────────
const getDisputes = asyncHandler(async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query);
  const sort = parseSort(req.query.sortBy, req.query.sortOrder, SORT_FIELDS, 'createdAt');

  const query = {};

  if (req.query.status && VALID_STATUSES.includes(req.query.status)) {
    query.status = req.query.status;
  }
  if (req.query.priority && VALID_PRIORITIES.includes(req.query.priority)) {
    query.priority = req.query.priority;
  }
  if (req.query.assignedToMe === 'true') {
    query.assignedAdminId = req.user._id;
  }
  if (req.query.unassigned === 'true') {
    query.assignedAdminId = null;
  }

  const dateFrom = parseDate(req.query.dateFrom);
  const dateTo = parseDate(req.query.dateTo);
  if (dateFrom || dateTo) {
    query.createdAt = {};
    if (dateFrom) query.createdAt.$gte = dateFrom;
    if (dateTo) query.createdAt.$lte = new Date(dateTo.setHours(23, 59, 59, 999));
  }

  const [total, disputes] = await Promise.all([
    Dispute.countDocuments(query),
    Dispute.find(query)
      .sort(sort)
      .skip(skip)
      .limit(limit)
      .select('-messages -evidence -timeline')
      .populate('orderId', 'agreedPrice status paymentStatus')
      .populate('openedBy', 'name email role')
      .populate('openedAgainst', 'name email role')
      .populate('serviceId', 'title')
      .populate('assignedAdminId', 'name email')
      .lean(),
  ]);

  return sendSuccess(res, { disputes }, 'Tvister hentet.', buildPagination(total, page, limit));
});

// ── Disputes summary ──────────────────────────────────────────────────────────
const getDisputesSummary = asyncHandler(async (req, res) => {
  const now = new Date();
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

  // The cards count what the list acts on: «Ta sak» is offered on every active status, and a
  // closed dispute is no longer a priority. Both used to count other sets.
  const ACTIVE = [
    'open',
    'under_review',
    'waiting_for_customer',
    'waiting_for_provider',
    'evidence_submitted',
  ];
  const [statusCounts, priorityCounts] = await Promise.all([
    Dispute.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    Dispute.aggregate([
      { $match: { status: { $in: ACTIVE } } },
      { $group: { _id: '$priority', count: { $sum: 1 } } },
    ]),
  ]);

  const byStatus = {};
  statusCounts.forEach((s) => {
    byStatus[s._id] = s.count;
  });
  const byPriority = {};
  priorityCounts.forEach((p) => {
    byPriority[p._id] = p.count;
  });

  const resolvedThisMonth = await Dispute.countDocuments({
    status: 'resolved',
    updatedAt: { $gte: startOfMonth },
  });
  const unassigned = await Dispute.countDocuments({
    assignedAdminId: null,
    status: { $in: ACTIVE },
  });

  return sendSuccess(res, {
    open: byStatus['open'] ?? 0,
    under_review: byStatus['under_review'] ?? 0,
    waiting_for_customer: byStatus['waiting_for_customer'] ?? 0,
    waiting_for_provider: byStatus['waiting_for_provider'] ?? 0,
    evidence_submitted: byStatus['evidence_submitted'] ?? 0,
    resolved: byStatus['resolved'] ?? 0,
    closed: byStatus['closed'] ?? 0,
    resolvedThisMonth,
    unassigned,
    high_priority: (byPriority['high'] ?? 0) + (byPriority['critical'] ?? 0),
  });
});

// ── Dispute detail ────────────────────────────────────────────────────────────
const getDisputeById = asyncHandler(async (req, res) => {
  const id = parseObjectId(req.params.disputeId);
  if (!id) return sendError(res, 'Ugyldig tvist-ID.', 400);

  const dispute = await Dispute.findById(id)
    .populate(
      'orderId',
      'status paymentStatus agreedPrice createdAt serviceId customerId providerId'
    )
    .populate('openedBy', 'name email role avatarUrl accountStatus verified')
    .populate('openedAgainst', 'name email role avatarUrl accountStatus verified')
    .populate('serviceId', 'title price status categories')
    .populate('assignedAdminId', 'name email')
    .populate('resolution.resolvedBy', 'name email')
    .populate('messages.senderId', 'name email role')
    .populate('timeline.actorId', 'name email')
    .lean();

  if (!dispute) return sendError(res, 'Tvist ikke funnet.', 404);

  // Filter out internal messages for response (admin sees all, but mark them clearly)
  return sendSuccess(res, { dispute });
});

// ── Assign ────────────────────────────────────────────────────────────────────
const assignDispute = asyncHandler(async (req, res) => {
  const id = parseObjectId(req.params.disputeId);
  if (!id) return sendError(res, 'Ugyldig tvist-ID.', 400);

  const dispute = await Dispute.findById(id);
  if (!dispute) return sendError(res, 'Tvist ikke funnet.', 404);
  if (['resolved', 'closed', 'cancelled'].includes(dispute.status)) {
    return sendError(res, 'Kan ikke tildele en lukket tvist.', 400);
  }

  // Compare-and-swap on the status read above: a load-then-save wrote it back over a
  // concurrent `resolved`, leaving a settled dispute active (and blocking auto-release).
  const updated = await Dispute.findOneAndUpdate(
    { _id: id, status: dispute.status },
    {
      $set: {
        assignedAdminId: req.user._id,
        status: dispute.status === 'open' ? 'under_review' : dispute.status,
      },
      $push: {
        timeline: {
          action: 'assigned',
          actorId: req.user._id,
          note: `Tvist tildelt til ${req.user.name}`,
        },
      },
    },
    { new: true, runValidators: true }
  );
  if (!updated) return sendError(res, 'Tvisten ble endret samtidig. Last inn på nytt.', 409);

  await logActivity({
    adminId: req.user._id,
    action: 'other',
    targetModel: 'other',
    targetId: id,
    description: `Tvist tildelt til admin: ${req.user.name}`,
    ip: req.ip,
    userAgent: req.headers['user-agent'],
  });

  return sendSuccess(res, { dispute: updated }, 'Tvist tildelt.');
});

// ── Status update ─────────────────────────────────────────────────────────────
const updateDisputeStatus = asyncHandler(async (req, res) => {
  const id = parseObjectId(req.params.disputeId);
  if (!id) return sendError(res, 'Ugyldig tvist-ID.', 400);

  const { status, note } = req.body;
  if (!status || !VALID_STATUSES.includes(status)) {
    return sendError(res, `Ugyldig status. Tillatte: ${VALID_STATUSES.join(', ')}.`, 400);
  }

  const TERMINAL = ['resolved', 'closed', 'cancelled'];
  // A dispute ends only through resolve, which settles the money and the order. Setting
  // `closed`/`cancelled` here left the order `disputed` and the payout frozen for good.
  if (TERMINAL.includes(status)) {
    return sendError(res, 'En tvist avsluttes med «Løs tvist», ikke med statusendring.', 400);
  }
  const dispute = await Dispute.findById(id);
  if (!dispute) return sendError(res, 'Tvist ikke funnet.', 404);
  if (TERMINAL.includes(dispute.status)) {
    return sendError(res, 'Kan ikke endre status på en avsluttet tvist.', 400);
  }

  const updated = await Dispute.findOneAndUpdate(
    { _id: id, status: dispute.status }, // CAS: never over a concurrent resolve
    {
      $set: { status },
      $push: {
        timeline: {
          action: `status_changed_to_${status}`,
          actorId: req.user._id,
          note: note ?? `Status endret til ${status}`,
        },
      },
    },
    { new: true, runValidators: true }
  );
  if (!updated) return sendError(res, 'Tvisten ble endret samtidig. Last inn på nytt.', 409);

  return sendSuccess(res, { dispute: updated }, 'Tviststatus oppdatert.');
});

// ── Request information ───────────────────────────────────────────────────────
const requestInformation = asyncHandler(async (req, res) => {
  const id = parseObjectId(req.params.disputeId);
  if (!id) return sendError(res, 'Ugyldig tvist-ID.', 400);

  const { from, message } = req.body;
  if (!from || !['customer', 'provider'].includes(from)) {
    return sendError(res, 'Spesifiser "from": customer eller provider.', 400);
  }
  if (!message?.trim()) return sendError(res, 'Melding er påkrevd.', 400);

  const dispute = await Dispute.findById(id)
    .populate('openedBy', '_id')
    .populate('openedAgainst', '_id');
  if (!dispute) return sendError(res, 'Tvist ikke funnet.', 404);
  if (['resolved', 'closed', 'cancelled'].includes(dispute.status)) {
    return sendError(res, 'Tvisten er avsluttet.', 400);
  }

  // Add official dispute message (visible to parties). CAS on the status, as in assign.
  const updated = await Dispute.findOneAndUpdate(
    { _id: id, status: dispute.status },
    {
      $set: { status: from === 'customer' ? 'waiting_for_customer' : 'waiting_for_provider' },
      $push: {
        messages: {
          senderId: req.user._id,
          senderRole: 'admin',
          message: message.trim(),
          isInternal: false,
        },
        timeline: {
          action: `information_requested_from_${from}`,
          actorId: req.user._id,
          note: `Admin ba om informasjon fra ${from}`,
        },
      },
    },
    { new: true, runValidators: true }
  );
  if (!updated) return sendError(res, 'Tvisten ble endret samtidig. Last inn på nytt.', 409);

  // Notify the relevant party
  const order = await Order.findById(dispute.orderId).select('customerId providerId').lean();
  if (order) {
    const notifyUserId = from === 'customer' ? order.customerId : order.providerId;
    await notify({
      userId: notifyUserId,
      type: 'alert',
      content: 'Support ber om mer informasjon om tvisten din.',
      orderId: dispute.orderId,
      event: 'dispute_updated',
      payload: { disputeId: String(dispute._id) },
    });
  }

  return sendSuccess(res, { dispute: updated }, 'Informasjonsforespørsel sendt.');
});

// ── Add dispute message (official, visible to parties) ────────────────────────
const addDisputeMessage = asyncHandler(async (req, res) => {
  const id = parseObjectId(req.params.disputeId);
  if (!id) return sendError(res, 'Ugyldig tvist-ID.', 400);

  const { message } = req.body;
  if (!message?.trim()) return sendError(res, 'Melding er påkrevd.', 400);

  const dispute = await Dispute.findById(id);
  if (!dispute) return sendError(res, 'Tvist ikke funnet.', 404);
  if (['resolved', 'closed', 'cancelled'].includes(dispute.status)) {
    return sendError(res, 'Tvisten er avsluttet.', 400);
  }

  dispute.messages.push({
    senderId: req.user._id,
    senderRole: 'admin',
    message: message.trim(),
    isInternal: false,
  });
  await dispute.save();

  return sendSuccess(res, {}, 'Melding sendt.');
});

// ── Internal note (never visible to parties) ──────────────────────────────────
const addInternalNote = asyncHandler(async (req, res) => {
  const id = parseObjectId(req.params.disputeId);
  if (!id) return sendError(res, 'Ugyldig tvist-ID.', 400);

  const { note } = req.body;
  if (!note?.trim()) return sendError(res, 'Notat er påkrevd.', 400);

  const dispute = await Dispute.findById(id);
  if (!dispute) return sendError(res, 'Tvist ikke funnet.', 404);

  dispute.messages.push({
    senderId: req.user._id,
    senderRole: 'admin',
    message: note.trim(),
    isInternal: true,
  });
  dispute.timeline.push({
    action: 'internal_note_added',
    actorId: req.user._id,
    note: 'Internt notat lagt til',
  });
  await dispute.save();

  return sendSuccess(res, {}, 'Internt notat lagret.');
});

// ── Resolve dispute ────────────────────────────────────────────────────────────
/**
 * POST /api/admin/disputes/:disputeId/resolve
 * Controlled resolution — validates all amounts before writing.
 * For refunds, calls Stripe API. Does NOT fake payment success.
 */
const resolveDispute = asyncHandler(async (req, res) => {
  const id = parseObjectId(req.params.disputeId);
  if (!id) return sendError(res, 'Ugyldig tvist-ID.', 400);

  const { outcome, reason, customerAmount, providerAmount } = req.body;

  const VALID_OUTCOMES = [
    'release_to_provider',
    'full_refund_to_customer',
    'partial_refund',
    'split_payment',
    'cancel_without_payment',
    'no_action',
  ];
  if (!outcome || !VALID_OUTCOMES.includes(outcome)) {
    return sendError(res, `Ugyldig utfall. Tillatte: ${VALID_OUTCOMES.join(', ')}.`, 400);
  }
  if (!reason?.trim()) return sendError(res, 'Begrunnelse er påkrevd.', 400);
  // Amounts become Stripe refunds/transfers: finite numbers, never negative, at most øre precision.
  for (const amount of [customerAmount, providerAmount]) {
    if (
      amount != null &&
      !(
        typeof amount === 'number' &&
        Number.isFinite(amount) &&
        amount >= 0 &&
        Math.round(amount * 100) / 100 === amount
      )
    ) {
      return sendError(res, 'Beløp må være et tall ≥ 0 med høyst to desimaler.', 400);
    }
  }

  const dispute = await Dispute.findById(id).populate('orderId');
  if (!dispute) return sendError(res, 'Tvist ikke funnet.', 404);

  const ACTIVE_STATUSES = [
    'open',
    'under_review',
    'waiting_for_customer',
    'waiting_for_provider',
    'evidence_submitted',
  ];
  if (!ACTIVE_STATUSES.includes(dispute.status)) {
    return sendError(res, 'Tvisten er ikke aktiv og kan ikke løses.', 400);
  }

  // Prevent duplicate resolution. A resolution whose money movement FAILED is the
  // one case worth retrying — the Stripe calls below are all idempotent, so a retry
  // re-attempts the transfer/refund without duplicating it. A `pending` one may be
  // re-entered too (the atomic claim below enforces when): a refund Stripe left pending
  // used to make the dispute impossible to finish.
  if (
    dispute.resolution?.outcome &&
    !['failed', 'reconciliation_required', 'pending'].includes(dispute.resolution?.moneyState)
  ) {
    return sendError(res, 'Tvisten er allerede løst.', 409);
  }

  const order = dispute.orderId;
  if (!order) return sendError(res, 'Ordre ikke funnet.', 404);

  // A bank chargeback shares the order's `disputed` status. Resolving the Jobblo dispute
  // under it would unfreeze the order (or refund a charge Stripe has frozen); the
  // chargeback is settled first, under Stripe-hendelser.
  if (
    await StripePaymentIncident.exists({
      orderId: order._id,
      kind: 'charge_dispute',
      status: 'manual_review',
    })
  ) {
    return sendError(
      res,
      'Ordren har en åpen Stripe-chargeback. Avgjør den under Stripe-hendelser før tvisten løses.',
      409
    );
  }

  const payment = await Payment.findOne({ orderId: order._id });
  if (!payment && outcome !== 'cancel_without_payment') {
    return sendError(res, 'Betaling ikke funnet. Kan ikke behandle utbetaling.', 400);
  }

  const securedAmount = order.agreedPrice ?? 0;
  const fee = safePayFee(securedAmount, feeRuleOf(order));
  // A full refund returns what the customer actually paid, the fee included — the
  // same as the start-deadline refund. It used to return the job price only.
  const paidTotal =
    Number.isSafeInteger(order.checkoutAmountMinor) && order.checkoutAmountMinor > 0
      ? order.checkoutAmountMinor / 100
      : securedAmount + fee;
  const cust = customerAmount ?? 0;
  const prov = providerAmount ?? 0;

  // Validate amounts don't exceed what the customer actually paid (the fee included only
  // when it was charged on top).
  if (cust + prov > paidTotal) {
    return sendError(
      res,
      `Sum av beløp (${cust + prov}) overstiger sikret beløp (${paidTotal}).`,
      400
    );
  }
  // Direct (point 2): only the job price sits on the provider's account; Jobblo's fee comes
  // back only with a full refund, so a split can share the job price alone.
  if (
    isDirect(order) &&
    ['partial_refund', 'split_payment'].includes(outcome) &&
    cust + prov > securedAmount
  ) {
    return sendError(
      res,
      `Ved betaling direkte til utføreren kan bare oppdragsbeløpet (${securedAmount} kr) deles.`,
      400
    );
  }

  // ── Decide where the money goes, for every outcome ──────────────────────────
  //
  // Three outcomes previously recorded amounts that nothing ever moved:
  //   partial_refund          refunded the customer but never paid the provider's share
  //   split_payment           made NO Stripe call at all, yet cancelled the order
  //   cancel_without_payment  refunded nobody, so the platform simply kept the money
  // and `no_action` — documented as "no action" — cancelled the order.
  //
  // Every branch below names both a refund and a payout amount, and the order status
  // follows from what actually moved.
  const plan = (() => {
    switch (outcome) {
      case 'release_to_provider':
        return {
          refund: 0,
          payout: securedAmount,
          // Out of the payout only when the customer was charged the price alone.
          payoutFee: feeSplit(securedAmount, paidTotal, feeRuleOf(order)).providerFee,
          payment: 'released',
          order: 'completed',
        };
      case 'full_refund_to_customer':
        return {
          refund: paidTotal,
          payout: 0,
          payoutFee: 0,
          payment: 'refunded',
          order: 'cancelled',
        };
      case 'partial_refund':
      case 'split_payment':
        return {
          refund: cust,
          payout: prov,
          payoutFee: 0, // `prov` is already the provider's net share
          payment:
            cust > 0 && prov === 0 ? 'refunded' : cust > 0 ? 'partially_refunded' : 'completed',
          order: prov > 0 ? 'completed' : 'cancelled',
        };
      case 'cancel_without_payment':
        return {
          refund:
            payment && ['completed', 'released', 'disputed'].includes(payment.status)
              ? paidTotal
              : 0,
          payout: 0,
          payoutFee: 0,
          payment: payment ? 'refunded' : 'pending',
          order: 'cancelled',
        };
      case 'no_action':
      default:
        // Genuinely no action: the order returns to where the dispute found it.
        return {
          refund: 0,
          payout: 0,
          payoutFee: 0,
          payment: 'completed',
          order: dispute.previousOrderStatus || 'ready_for_review',
        };
    }
  })();

  if (plan.refund > 0 && !payment?.stripePaymentIntentId) {
    return sendError(
      res,
      'Ingen Stripe Payment Intent ID funnet. Manuell handling i Stripe-dashboard kreves.',
      400
    );
  }

  const movesMoney = plan.refund > 0 || plan.payout > 0;

  // ── Record the intent BEFORE calling Stripe ─────────────────────────────────
  //
  // The refund used to run inside a MongoDB transaction. Stripe is not part of that
  // transaction, so an abort after a successful refund left the customer refunded and
  // the database certain it had never happened — irreversible and invisible. MongoDB
  // and Stripe cannot be made atomic, so instead: write the intent, act, write the
  // result. A crash in between leaves `moneyState: 'pending'` for a reconciliation
  // sweep to find, and every Stripe call below is idempotent.
  //
  // The amounts recorded are the ones the plan will move. `release_to_provider` pays the
  // full secured amount, but recorded whatever providerAmount the admin form sent (0
  // when left empty), and the payout service requires the two to be equal — so that
  // outcome could never pay out.
  const recordedCustomerAmount = outcome === 'release_to_provider' ? 0 : cust;
  const recordedProviderAmount = outcome === 'release_to_provider' ? plan.payout : prov;
  const resolution = {
    outcome,
    reason: reason.trim(),
    customerAmount: recordedCustomerAmount,
    providerAmount: recordedProviderAmount,
    platformFee: fee,
    resolvedBy: req.user._id,
    resolvedAt: new Date(),
    moneyState: movesMoney ? 'pending' : 'settled',
  };
  // Atomic claim. The duplicate check above and this write were separate, so two
  // admins could both pass it and move money for two different outcomes (one refund,
  // one transfer). Claimable: never resolved, or its money movement failed, or a
  // `pending` attempt for the SAME outcome and amounts that has been idle long enough
  // that no request is still running it (same outcome => same idempotent Stripe keys).
  const claimed = await Dispute.findOneAndUpdate(
    {
      _id: dispute._id,
      status: { $in: ACTIVE_STATUSES },
      $or: [
        { 'resolution.outcome': null }, // never resolved (missing or null)
        { 'resolution.moneyState': { $in: ['failed', 'reconciliation_required'] } },
        {
          'resolution.moneyState': 'pending',
          'resolution.outcome': outcome,
          'resolution.customerAmount': recordedCustomerAmount,
          'resolution.providerAmount': recordedProviderAmount,
          'resolution.resolvedAt': { $lte: new Date(Date.now() - PENDING_RESOLUTION_RETRY_MS) },
        },
      ],
    },
    { $set: { resolution } },
    { new: true }
  );
  if (!claimed) {
    return sendError(res, 'Tvisten behandles allerede eller er løst.', 409);
  }
  dispute.resolution = claimed.resolution;

  let stripeRefundId = null;
  let stripeRefundStatus = null;
  let payoutResult = null;
  let stripeTransferId = null;
  let stripeReversalId = null;
  let existingPayout = null;

  try {
    let stripe;
    let charge;
    if (movesMoney || plan.refund > 0) {
      existingPayout = await Payout.findOne({ orderId: order._id }).lean();
      // Direct: a payout already sent the money from the provider's account to their bank, and
      // nothing on Stripe's side can be reversed; only a release of exactly that payout stands.
      if (
        isDirect(order) &&
        existingPayout?.status === 'transferred' &&
        (plan.refund > 0 || plan.payout !== existingPayout.grossAmount)
      ) {
        const error = new Error(
          'The provider has already been paid out from their own account; settle this outside SafePay.'
        );
        error.code = 'DIRECT_PAYOUT_RECONCILIATION_REQUIRED';
        throw error;
      }
      if (
        ['processing', 'reconciliation_required'].includes(existingPayout?.status) &&
        !existingPayout.stripeTransferId
      ) {
        const error = new Error(
          'A prior transfer attempt must be reconciled before dispute money can move.'
        );
        error.code = 'PAYOUT_RECONCILIATION_REQUIRED';
        throw error;
      }
      if (!['test', 'live'].includes(order.checkoutMode)) {
        throw new Error(
          'Payment mode is missing; financial recovery requires manual reconciliation.'
        );
      }
      stripe = await getStripeForMode(order.checkoutMode === 'test');
      if (payment) {
        const source = await verifyDisputePayment(stripe, order, payment);
        charge = source.charge;
      }
    }

    // The refund is checked BEFORE any reversal or payout: a refund larger than what is
    // still unrefunded on the charge (an earlier partial refund) used to fail only after
    // the provider's transfer had already been reversed.
    let refundKey = null;
    if (plan.refund > 0) {
      const base = `dispute:${dispute._id}:refund:${payment.stripePaymentIntentId}:${Math.round(plan.refund * 100)}`;
      // A refund Stripe later failed (e.g. a closed card) blocked every retry: the same key
      // replays the failure. A new resolve starts a new attempt instead.
      refundKey = base;
      for (let n = 2; n <= 20; n += 1) {
        const op = await StripeFinancialOperation.findOne({ operationKey: refundKey })
          .select('status')
          .lean();
        if (op?.status !== 'failed') break;
        refundKey = `${base}:attempt${n}`;
      }
      const inFlight = await StripeFinancialOperation.exists({
        operationKey: refundKey,
        status: { $in: ['pending', 'succeeded', 'reconciliation_required'] },
      });
      const remaining = Number(charge.amount) - Number(charge.amount_refunded || 0);
      if (!inFlight && Math.round(plan.refund * 100) > remaining) {
        const error = new Error(
          `The refund exceeds what is still refundable on the payment (${remaining / 100} NOK).`
        );
        error.code = 'DISPUTE_REFUND_EXCEEDS_REMAINING';
        throw error;
      }
    }
    // A refund an earlier attempt of THIS dispute started (outcome unknown, or done before a
    // later step failed) can only be finished by the same outcome and amounts. Any other
    // resolution uses another key and refunded again: 30 refunded, re-resolved 33/70 => 133 out of 103.
    const earlierRefund = await StripeFinancialOperation.exists({
      disputeId: dispute._id,
      type: 'refund',
      status: { $in: ['pending', 'succeeded', 'reconciliation_required'] },
      ...(refundKey ? { operationKey: { $ne: refundKey } } : {}),
    });
    if (earlierRefund) {
      const error = new Error(
        'An earlier refund of this dispute must be finished with the same outcome and amounts, or reconciled in Stripe.'
      );
      error.code = 'DISPUTE_REFUND_RECONCILIATION_REQUIRED';
      throw error;
    }

    if (plan.payout > 0) {
      const releasePayoutToProvider = require('../../services/payout/releasePayoutToProvider');
      if (
        ['transferred', 'processing', 'reconciliation_required'].includes(existingPayout?.status) &&
        existingPayout.stripeTransferId
      ) {
        const transfer = await stripe.transfers.retrieve(existingPayout.stripeTransferId);
        const targetAmount = Math.round((plan.payout - plan.payoutFee) * 100);
        const remainingAmount = Number(transfer.amount) - Number(transfer.amount_reversed || 0);
        if (
          transfer.id !== existingPayout.stripeTransferId ||
          transfer.livemode !== (order.checkoutMode === 'live') ||
          stripeId(transfer.destination) !== existingPayout.stripeConnectAccountId ||
          stripeId(transfer.source_transaction) !== charge.id ||
          transfer.amount !== minorOf(existingPayout, 'netProviderAmount') ||
          String(transfer.currency).toUpperCase() !== String(charge.currency).toUpperCase() ||
          !Number.isSafeInteger(remainingAmount) ||
          remainingAmount < targetAmount
        ) {
          throw new Error(
            'Existing provider transfer cannot safely satisfy the approved dispute outcome.'
          );
        }
        stripeTransferId = transfer.id;
        const reversalAmount = remainingAmount - targetAmount;
        if (reversalAmount > 0) {
          const reversal = await executeTransferReversal(stripe, {
            operationKey: `dispute:${dispute._id}:reversal:${transfer.id}:${reversalAmount}`,
            orderId: order._id,
            paymentId: payment._id,
            disputeId: dispute._id,
            stripeMode: order.checkoutMode,
            paymentIntentId: payment.stripePaymentIntentId,
            chargeId: charge.id,
            transferId: transfer.id,
            amount: reversalAmount,
            currency: transfer.currency,
          });
          stripeReversalId = reversal.reversal.id;
        }
        payoutResult = { payout: existingPayout, alreadyPaid: true };
      } else {
        payoutResult = await releasePayoutToProvider({
          orderId: order._id,
          providerId: order.providerId,
          customerId: order.customerId,
          serviceId: order.serviceId,
          grossAmount: plan.payout,
          platformFee: plan.payoutFee,
          releaseSource: 'dispute_release',
          releasedBy: req.user._id,
          stripePaymentIntentId: payment?.stripePaymentIntentId,
          stripeCheckoutSessionId: payment?.stripeSessionId,
          disputeId: dispute._id,
        });
        // Earnings are credited by releasePayoutToProvider, once per transferred payout.
        stripeTransferId = payoutResult?.payout?.stripeTransferId || null;
      }
    }

    if (plan.refund > 0 && plan.payout === 0) {
      if (
        ['transferred', 'processing', 'reconciliation_required'].includes(existingPayout?.status) &&
        existingPayout.stripeTransferId
      ) {
        const transfer = await stripe.transfers.retrieve(existingPayout.stripeTransferId);
        const remainingAmount = Number(transfer.amount) - Number(transfer.amount_reversed || 0);
        if (
          transfer.id !== existingPayout.stripeTransferId ||
          transfer.livemode !== (order.checkoutMode === 'live') ||
          stripeId(transfer.destination) !== existingPayout.stripeConnectAccountId ||
          stripeId(transfer.source_transaction) !== charge.id ||
          String(transfer.currency).toUpperCase() !== String(charge.currency).toUpperCase() ||
          !Number.isSafeInteger(remainingAmount)
        ) {
          throw new Error('Existing provider transfer cannot be verified for the approved refund.');
        }
        if (remainingAmount > 0) {
          const reversal = await executeTransferReversal(stripe, {
            operationKey: `dispute:${dispute._id}:reversal:${transfer.id}:${remainingAmount}`,
            orderId: order._id,
            paymentId: payment._id,
            disputeId: dispute._id,
            stripeMode: order.checkoutMode,
            paymentIntentId: payment.stripePaymentIntentId,
            chargeId: charge.id,
            transferId: transfer.id,
            amount: remainingAmount,
            currency: transfer.currency,
          });
          stripeReversalId = reversal.reversal.id;
        }
        stripeTransferId = transfer.id;
      }
    }
    // The customer is refunded LAST, only after the provider's transfer has been
    // reversed (or the provider's share paid). It used to refund first: when the reversal
    // then failed (provider balance already paid out) the platform had paid the money
    // twice. A failed reversal now stops here with nothing refunded, and the dispute stays
    // open and retryable. Every step is idempotent, so a retry repeats none of them.
    if (plan.refund > 0) {
      const refundResult = await executeRefund(
        stripe,
        {
          operationKey: refundKey,
          orderId: order._id,
          paymentId: payment._id,
          disputeId: dispute._id,
          stripeMode: order.checkoutMode,
          paymentIntentId: payment.stripePaymentIntentId,
          chargeId: charge.id,
          amount: Math.round(plan.refund * 100),
          currency: charge.currency,
        },
        ...(isDirect(order) ? [{ stripeAccount: order.chargeAccountId }] : [])
      );
      stripeRefundId = refundResult.refund.id;
      stripeRefundStatus = refundResult.refund.status;
      dispute.resolution.stripeRefundId = stripeRefundId;
      dispute.resolution.stripeRefundStatus = stripeRefundStatus;
      await dispute.save();
      if (refundResult.status !== 'succeeded') {
        return res.status(202).json({
          message:
            'Refunderingen behandles fortsatt av Stripe. Tvisten forblir åpen til betalingen er bekreftet.',
          code: 'refund_pending',
          stripeRefundId,
          stripeRefundStatus,
        });
      }
    }
  } catch (moneyErr) {
    // Leave the dispute unresolved and retryable, and say so loudly. The previous code
    // returned 502 for a refund failure and merely console.error'd a failed transfer,
    // so a provider could be left unpaid with the dispute marked resolved.
    dispute.resolution.moneyState = String(moneyErr.code || '').includes('RECONCILIATION_REQUIRED')
      ? 'reconciliation_required'
      : 'failed';
    dispute.resolution.moneyError = moneyErr.message?.slice(0, 500);
    dispute.resolution.stripeRefundId = stripeRefundId;
    dispute.resolution.stripeRefundStatus = stripeRefundStatus;
    dispute.resolution.stripeReversalId = stripeReversalId;
    await dispute.save();

    await logApplicationError({
      error: moneyErr,
      requestPath: req.originalUrl,
      httpMethod: 'POST',
      httpStatus: 502,
      ip: req.ip,
      userAgent: req.headers['user-agent'],
      userId: req.user?._id,
      errorCode:
        dispute.resolution.moneyState === 'reconciliation_required'
          ? 'DISPUTE_RESOLUTION_RECONCILIATION_REQUIRED'
          : 'DISPUTE_RESOLUTION_MONEY_FAILED',
      source: 'dispute_resolution',
      metadata: {
        disputeId: String(dispute._id),
        orderId: String(order._id),
        outcome,
        refundPlanned: plan.refund,
        payoutPlanned: plan.payout,
        stripeRefundId,
      },
    });

    return sendError(
      res,
      `Pengeoverføringen mislyktes: ${moneyErr.message}. Tvisten er ikke lukket — prøv igjen.`,
      502
    );
  }

  // ── Money has moved. Now record the outcome. ────────────────────────────────
  dispute.status = 'resolved';
  dispute.payoutFrozen = false;
  dispute.closedAt = new Date();
  dispute.resolution.stripeRefundId = stripeRefundId;
  dispute.resolution.stripeRefundStatus = stripeRefundStatus;
  dispute.resolution.stripeTransferId = stripeTransferId;
  dispute.resolution.stripeReversalId = stripeReversalId;
  dispute.resolution.moneyState = 'settled';
  dispute.timeline.push({
    action: 'dispute_resolved',
    actorId: req.user._id,
    note: `Tvist løst: ${outcome}. ${reason.trim()}`,
    metadata: { customerAmount: cust, providerAmount: prov, stripeRefundId, stripeTransferId },
  });
  await dispute.save();

  // Compare-and-swap: a refund recorded by a Stripe webhook while this request ran is
  // never overwritten (the stale document used to be saved back whole).
  if (payment) {
    const paymentMoved = await Payment.updateOne(
      {
        _id: payment._id,
        ...(plan.payment === 'refunded' ? {} : { status: { $ne: 'refunded' } }),
      },
      { $set: { status: plan.payment } }
    );
    if (!paymentMoved.matchedCount) {
      await logApplicationError({
        error: new Error('Dispute resolution found the payment already refunded'),
        requestPath: req.originalUrl,
        httpMethod: 'POST',
        httpStatus: 409,
        errorCode: 'DISPUTE_PAYMENT_STATE_CONFLICT',
        source: 'dispute_resolution',
        metadata: { disputeId: String(dispute._id), orderId: String(order._id), outcome },
      });
    }
  }
  // The customer got the money back, so an unpaid payout for this order is void. Left
  // `failed`, the retry job re-tried it every 2 h forever and raised a reconciliation alert.
  if (plan.order === 'cancelled') {
    await Payout.updateOne(
      { orderId: order._id, status: { $in: ['pending', 'failed', 'released_internal'] } },
      {
        $set: {
          status: 'cancelled',
          failureReason: 'Dispute resolved with a refund to the customer; no payout.',
        },
      }
    );
  }

  // Through the order table, out of `disputed` only: the populated order is stale by now,
  // and saving it back overwrote whatever a webhook had set meanwhile.
  const orderStatus = plan.order;
  let orderMoved = false;
  try {
    const moved = await transitionOrder({
      orderId: order._id,
      to: orderStatus,
      allowedFrom: ['disputed'],
      actorId: req.user._id,
      action: 'dispute_resolved',
      reason: reason.trim(),
      resolution: 'dispute_resolution',
      historyData: { outcome, refunded: plan.refund, paidOut: plan.payout },
      // Back to review after a no_action ruling: a fresh review window and warning, or the
      // auto-release (and its warning) ran from the pre-dispute date.
      set:
        orderStatus === 'ready_for_review'
          ? {
              readyForReviewAt: new Date(),
              autoReleaseWarnedAt: null,
              autoReleaseAt: require('../../services/safepay/autoRelease').autoReleaseAtFrom(),
            }
          : {},
    });
    orderMoved = moved.changed || moved.alreadyThere;
  } catch (err) {
    if (err.name !== 'OrderTransitionError') throw err;
  }
  if (!orderMoved) {
    // The money has moved and the dispute is resolved; only the order status is left.
    await logApplicationError({
      error: new Error(`Dispute resolved but the order could not move to ${orderStatus}`),
      requestPath: req.originalUrl,
      httpMethod: 'POST',
      httpStatus: 409,
      errorCode: 'DISPUTE_ORDER_STATE_CONFLICT',
      source: 'dispute_resolution',
      metadata: { disputeId: String(dispute._id), orderId: String(order._id), outcome },
    });
  }

  // A refund that cancelled the order puts the job back on the market (when no other
  // order holds it), as a cancelled unpaid award does.
  if (orderMoved && orderStatus === 'cancelled') {
    const { releaseListingAfterCancel } = require('../../services/order/releaseListing');
    await releaseListingAfterCancel(order).catch((err) =>
      console.error('resolveDispute: listing release failed: %s', err.message)
    );
  }

  if (orderMoved && order.chatId) {
    await Chat.findByIdAndUpdate(order.chatId, {
      status:
        orderStatus === 'completed'
          ? 'completed'
          : orderStatus === 'cancelled'
            ? 'cancelled'
            : 'paid',
    });
  }

  if (orderMoved) {
    await SafePayHistory.findOneAndUpdate(
      { orderId: order._id },
      {
        status:
          orderStatus === 'completed'
            ? 'completed'
            : orderStatus === 'cancelled'
              ? 'refunded'
              : 'in_progress',
      }
    );
  }

  // Notifications are best-effort and must never fail the resolution.
  try {
    await Promise.all([
      notify({
        userId: order.customerId,
        type: 'alert',
        content: `Tvisten din er avgjort. Utfall: ${outcome}.`,
        orderId: order._id,
        event: 'dispute_resolved',
        payload: { orderId: String(order._id), outcome },
      }),
      notify({
        userId: order.providerId,
        type: 'alert',
        content: `Tvisten på oppdraget ditt er avgjort. Utfall: ${outcome}.`,
        orderId: order._id,
        event: 'dispute_resolved',
        payload: { orderId: String(order._id), outcome },
      }),
    ]);
  } catch {
    // Notification failure is non-critical
  }

  await logActivity({
    adminId: req.user._id,
    action: 'other',
    targetModel: 'Order',
    targetId: order._id,
    description: `Tvist løst: ${outcome}. Refundert: ${plan.refund}. Utbetalt: ${plan.payout}. Stripe refusjon: ${stripeRefundId ?? 'N/A'}`,
    ip: req.ip,
    userAgent: req.headers['user-agent'],
  });

  return sendSuccess(
    res,
    { dispute, stripeRefundId, stripeRefundStatus, stripeTransferId },
    'Tvist løst.'
  );
});

// ── Reopen dispute ────────────────────────────────────────────────────────────
const reopenDispute = asyncHandler(async (req, res) => {
  const id = parseObjectId(req.params.disputeId);
  if (!id) return sendError(res, 'Ugyldig tvist-ID.', 400);

  const { reason } = req.body;
  if (!reason?.trim()) return sendError(res, 'Årsak til gjenåpning er påkrevd.', 400);

  const dispute = await Dispute.findById(id);
  if (!dispute) return sendError(res, 'Tvist ikke funnet.', 404);
  // `cancelled` too: older disputes were cancelled without a resolution and left the
  // order `disputed`; reopening and resolving them is the way out.
  if (!['resolved', 'closed', 'cancelled'].includes(dispute.status)) {
    return sendError(res, 'Kun avsluttede tvister kan gjenåpnes.', 400);
  }
  // A resolution that moved money cannot be redone here: resolving again could refund
  // or pay out a second time. That needs a manual correction in Stripe.
  const old = dispute.resolution || {};
  if (old.stripeRefundId || old.stripeTransferId || old.stripeReversalId) {
    return sendError(
      res,
      'Tvisten har allerede flyttet penger og kan ikke gjenåpnes. Korriger i Stripe.',
      409
    );
  }
  const otherActive = await Dispute.findOne({
    _id: { $ne: dispute._id },
    orderId: dispute.orderId,
    status: {
      $in: [
        'open',
        'under_review',
        'waiting_for_customer',
        'waiting_for_provider',
        'evidence_submitted',
      ],
    },
  }).select('_id');
  if (otherActive) return sendError(res, 'Ordren har allerede en aktiv tvist.', 409);
  if (await hasUnresolvedPayout(dispute.orderId))
    return sendError(res, UNRESOLVED_PAYOUT_MESSAGE, 409);

  // Put the order back under the dispute, with the same guards as opening one: never
  // while a transfer holds the order lock or a start-deadline refund is running.
  const now = new Date();
  const order = await Order.findOneAndUpdate(
    {
      _id: dispute.orderId,
      status: { $in: [...DISPUTE_ELIGIBLE_STATUSES, 'disputed'] },
      'providerConnectTimeout.status': {
        $nin: ['processing', 'pending', 'reconciliation_required', 'failed', 'manual_review'],
      },
      $or: [
        { payoutLockId: null },
        { payoutLockedAt: { $lte: new Date(now.getTime() - 5 * 60 * 1000) } },
      ],
    },
    {
      $set: { status: 'disputed' },
      $push: {
        history: {
          action: 'dispute_reopened',
          userId: req.user._id,
          timestamp: now,
          data: { disputeId: dispute._id },
        },
      },
    },
    { new: false }
  ).select('status');
  if (!order) {
    return sendError(
      res,
      'Ordren kan ikke settes under tvist nå (refusjon eller utbetaling pågår, eller ordren er avsluttet).',
      409
    );
  }
  if (order.status !== 'disputed') dispute.previousOrderStatus = order.status;
  await Payment.updateOne(
    { orderId: dispute.orderId, status: { $in: ['completed', 'released'] } },
    { $set: { status: 'disputed' } }
  );

  // The old resolution kept `resolve` refusing ("already resolved") forever.
  dispute.resolution = undefined;
  dispute.status = 'under_review';
  dispute.payoutFrozen = true;
  dispute.closedAt = null;
  dispute.timeline.push({
    action: 'dispute_reopened',
    actorId: req.user._id,
    note: `Tvist gjenåpnet: ${reason.trim()}`,
  });
  await dispute.save();

  return sendSuccess(res, { dispute }, 'Tvist gjenåpnet.');
});

module.exports = {
  getDisputes,
  getDisputesSummary,
  getDisputeById,
  assignDispute,
  updateDisputeStatus,
  requestInformation,
  addDisputeMessage,
  addInternalNote,
  resolveDispute,
  reopenDispute,
};
