const mongoose = require('mongoose');
const Order = require('../../models/Order');
const Payment = require('../../models/Payment');
const Payout = require('../../models/Payout');
const StripeTransferRecord = require('../../models/StripeTransferRecord');
const StripePaymentIncident = require('../../models/StripePaymentIncident');
const StripeFinancialOperation = require('../../models/StripeFinancialOperation');
const { getStripeForMode } = require('../../config/stripe');
const {
  executeRefund,
  executeTransferReversal,
} = require('../../services/stripe/financialOperations');
const { logActivity } = require('../../services/admin/activityService');

function idOf(value) {
  return typeof value === 'string' ? value : value?.id || null;
}

/**
 * These tools recover money held on the PLATFORM. A direct-charge order (point 2) is paid on the
 * provider's own account: Stripe settles its chargebacks and duplicates there, with Stripe (not
 * Jobblo) carrying the losses, so there is nothing here to move.
 */
const { isDirect, chargeOptions } = require('../../services/safepay/directCharges');
const { minorOf } = require('../../utils/minorUnits');
const directNotApplicable = (res) =>
  res.status(409).json({
    code: 'direct_charge_not_applicable',
    message:
      'Betalingen ble belastet utførerens egen Stripe-konto. Stripe håndterer dette på den kontoen.',
  });

function destinationAccountForRecovery(payout, transferRecord) {
  return payout?.stripeConnectAccountId || transferRecord?.stripeAccountId || null;
}

exports.list = async (req, res) => {
  try {
    const page = Math.max(1, Math.min(1000, Number(req.query.page) || 1));
    const limit = Math.max(1, Math.min(100, Number(req.query.limit) || 20));
    // Allowlist: the query value went into the filter as is, so `status[$ne]=x` was an operator.
    const status = ['manual_review', 'reconciled'].includes(req.query.status)
      ? req.query.status
      : 'manual_review';
    const query = { status };
    const [items, total] = await Promise.all([
      StripePaymentIncident.find(query)
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate('orderId', 'status paymentStatus agreedPrice')
        .lean(),
      StripePaymentIncident.countDocuments(query),
    ]);
    return res.json({
      items,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (_error) {
    return res.status(500).json({ message: 'Kunne ikke hente finansielle avvik.' });
  }
};

/**
 * GET .../payment-incidents/:id/evidence: the chargeback documentation pack as one PDF
 * (contract, payment, timeline and approvals, chat, photos) for the admin to upload to Stripe.
 * Read-only; every download is logged.
 */
exports.downloadEvidence = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ code: 'invalid_incident_id' });
    }
    const { buildChargebackEvidence } = require('../../services/safepay/chargebackEvidencePdf');
    const pack = await buildChargebackEvidence(req.params.id);
    if (!pack) {
      return res.status(404).json({
        code: 'evidence_not_available',
        message: 'Fant ingen chargeback med ordre for denne hendelsen.',
      });
    }
    await logActivity({
      adminId: req.user._id,
      action: 'other',
      targetModel: 'StripePaymentIncident',
      targetId: req.params.id,
      description: 'Admin downloaded the chargeback documentation pack.',
      metadata: { orderId: String(pack.orderId) },
      ip: req.ip,
      userAgent: req.get?.('user-agent') || 'unknown',
    });
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${pack.filename}"`,
      'Cache-Control': 'no-store',
    });
    return res.send(pack.pdf);
  } catch (error) {
    console.error('chargeback evidence pack failed: %s', error.message);
    return res.status(500).json({ message: 'Kunne ikke lage dokumentasjonen.' });
  }
};

exports.refundDuplicatePayment = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ code: 'invalid_incident_id' });
    }
    const incident = await StripePaymentIncident.findById(req.params.id);
    if (!incident || incident.kind !== 'duplicate_payment') {
      return res.status(404).json({ code: 'incident_not_found' });
    }
    if (incident.status === 'reconciled') {
      return res.status(409).json({ code: 'incident_already_reconciled' });
    }
    const order = await Order.findById(incident.orderId);
    if (isDirect(order)) return directNotApplicable(res);
    const payment = await Payment.findOne({ orderId: incident.orderId });
    if (
      !order ||
      !payment ||
      String(payment.stripePaymentIntentId) !== String(incident.originalPaymentIntentId) ||
      incident.duplicatePaymentIntentId === incident.originalPaymentIntentId ||
      order.checkoutMode !== (incident.livemode ? 'live' : 'test') ||
      payment.stripeLivemode !== incident.livemode ||
      (order.checkoutCustomerId || payment.stripeCustomerId) !== incident.stripeCustomerId
    ) {
      return res.status(409).json({ code: 'incident_payment_mismatch' });
    }

    const stripe = await getStripeForMode(incident.livemode === false);
    const originalSession = await stripe.checkout.sessions.retrieve(
      incident.originalCheckoutSessionId
    );
    const originalIntent = await stripe.paymentIntents.retrieve(incident.originalPaymentIntentId);
    const originalChargeId = idOf(originalIntent.latest_charge);
    const originalCharge = originalChargeId
      ? await stripe.charges.retrieve(originalChargeId)
      : null;
    const session = await stripe.checkout.sessions.retrieve(incident.duplicateCheckoutSessionId);
    const intent = await stripe.paymentIntents.retrieve(incident.duplicatePaymentIntentId);
    const chargeId = idOf(intent.latest_charge);
    if (!chargeId) return res.status(409).json({ code: 'duplicate_charge_missing' });
    const charge = await stripe.charges.retrieve(chargeId);
    if (
      originalSession.id !== incident.originalCheckoutSessionId ||
      originalSession.livemode !== incident.livemode ||
      originalSession.status !== 'complete' ||
      originalSession.payment_status !== 'paid' ||
      idOf(originalSession.payment_intent) !== incident.originalPaymentIntentId ||
      idOf(originalSession.customer) !== incident.stripeCustomerId ||
      String(originalSession.metadata?.orderId) !== String(order._id) ||
      String(originalSession.metadata?.userId) !== String(order.customerId) ||
      originalSession.amount_total !== order.checkoutAmountMinor ||
      String(originalSession.currency).toUpperCase() !==
        String(order.checkoutCurrency).toUpperCase() ||
      originalIntent.status !== 'succeeded' ||
      originalIntent.livemode !== incident.livemode ||
      originalIntent.amount_received !== order.checkoutAmountMinor ||
      idOf(originalIntent.customer) !== incident.stripeCustomerId ||
      !originalCharge ||
      originalCharge.id !== incident.originalChargeId ||
      originalCharge.paid !== true ||
      originalCharge.captured !== true ||
      originalCharge.amount !== order.checkoutAmountMinor ||
      String(originalCharge.currency).toUpperCase() !==
        String(order.checkoutCurrency).toUpperCase() ||
      idOf(originalCharge.payment_intent) !== incident.originalPaymentIntentId ||
      idOf(originalCharge.customer) !== incident.stripeCustomerId ||
      originalCharge.livemode !== incident.livemode ||
      session.id !== incident.duplicateCheckoutSessionId ||
      session.livemode !== incident.livemode ||
      session.mode !== 'payment' ||
      session.status !== 'complete' ||
      session.payment_status !== 'paid' ||
      idOf(session.payment_intent) !== incident.duplicatePaymentIntentId ||
      idOf(session.customer) !== incident.stripeCustomerId ||
      String(session.metadata?.orderId) !== String(order._id) ||
      String(session.metadata?.userId) !== String(order.customerId) ||
      session.amount_total !== incident.amount ||
      intent.id !== incident.duplicatePaymentIntentId ||
      intent.status !== 'succeeded' ||
      intent.livemode !== incident.livemode ||
      intent.amount_received !== incident.amount ||
      String(intent.currency).toUpperCase() !== String(incident.currency).toUpperCase() ||
      idOf(intent.customer) !== incident.stripeCustomerId ||
      charge.id !== incident.chargeId ||
      charge.paid !== true ||
      charge.captured !== true ||
      charge.livemode !== incident.livemode ||
      charge.disputed === true ||
      idOf(charge.payment_intent) !== incident.duplicatePaymentIntentId ||
      String(charge.currency).toUpperCase() !== String(incident.currency).toUpperCase()
    ) {
      return res.status(409).json({ code: 'duplicate_charge_verification_failed' });
    }

    const result = await executeRefund(stripe, {
      operationKey: `duplicate-payment:${incident._id}:refund:${incident.duplicatePaymentIntentId}`,
      orderId: order._id,
      paymentId: payment._id,
      incidentId: incident._id,
      stripeMode: incident.livemode ? 'live' : 'test',
      paymentIntentId: incident.duplicatePaymentIntentId,
      chargeId,
      amount: incident.amount,
      currency: incident.currency,
    });
    incident.chargeId = chargeId;
    incident.resolutionOperationId = result.operation._id;
    incident.lastError = null;
    await logActivity({
      adminId: req.user._id,
      action: 'duplicate_payment_refund',
      targetModel: 'StripePaymentIncident',
      targetId: incident._id,
      description: 'Admin approved recovery refund for a verified duplicate SafePay payment.',
      metadata: {
        orderId: String(order._id),
        duplicatePaymentIntentId: incident.duplicatePaymentIntentId,
        refundId: result.refund.id,
        operationId: String(result.operation._id),
        status: result.status,
      },
      ip: req.ip,
      userAgent: req.get?.('user-agent') || 'unknown',
    });
    if (result.status === 'succeeded') {
      incident.status = 'reconciled';
      incident.reason =
        'The separately verified duplicate SafePay charge was refunded after administrator approval.';
      await incident.save();
      return res.json({
        status: 'refunded',
        refundId: result.refund.id,
      });
    }
    await incident.save();
    return res.status(202).json({
      status: 'pending',
      refundId: result.refund.id,
    });
  } catch (error) {
    if (req.params.id && mongoose.Types.ObjectId.isValid(req.params.id)) {
      await StripePaymentIncident.updateOne(
        { _id: req.params.id, status: 'manual_review' },
        { $set: { lastError: error?.code || error?.type || 'financial_recovery_unresolved' } }
      );
    }
    return res.status(503).json({
      code: error?.code || 'financial_recovery_unresolved',
      message: 'Finansiell gjenoppretting krever ny avstemming eller manuell kontroll.',
    });
  }
};

exports.reverseChargebackTransfer = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ code: 'invalid_incident_id' });
    }
    const amount = req.body?.amountMinor;
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    if (!Number.isSafeInteger(amount) || amount <= 0 || reason.length < 8) {
      return res.status(400).json({
        code: 'invalid_recovery_request',
        message: 'Angi et positivt beløp i minor units og en begrunnelse på minst 8 tegn.',
      });
    }

    const incident = await StripePaymentIncident.findById(req.params.id);
    if (
      !incident ||
      incident.kind !== 'charge_dispute' ||
      incident.status !== 'manual_review' ||
      !incident.stripeDisputeId
    ) {
      return res.status(409).json({ code: 'chargeback_not_recoverable' });
    }
    const order = await Order.findById(incident.orderId);
    if (isDirect(order)) return directNotApplicable(res);
    const payment = await Payment.findOne({ orderId: incident.orderId });
    const payout = await Payout.findOne({ orderId: incident.orderId }).lean();
    const transferRecord = await StripeTransferRecord.findOne({
      orderId: incident.orderId,
      livemode: incident.livemode,
    }).lean();
    if (
      !order ||
      !payment ||
      payment.stripePaymentIntentId !== incident.paymentIntentId ||
      payment.stripeSessionId !== incident.checkoutSessionId ||
      payment.stripeLivemode !== incident.livemode ||
      order.checkoutMode !== (incident.livemode ? 'live' : 'test') ||
      order.checkoutSessionId !== incident.checkoutSessionId ||
      order.paymentIntentId !== incident.paymentIntentId ||
      order.checkoutCustomerId !== incident.stripeCustomerId
    ) {
      return res.status(409).json({ code: 'chargeback_payment_mismatch' });
    }

    const stripe = await getStripeForMode(incident.livemode === false);
    const dispute = await stripe.disputes.retrieve(incident.stripeDisputeId);
    if (
      dispute.id !== incident.stripeDisputeId ||
      dispute.livemode !== incident.livemode ||
      dispute.status !== 'lost' ||
      idOf(dispute.charge) !== incident.chargeId ||
      idOf(dispute.payment_intent) !== incident.paymentIntentId ||
      Number(dispute.amount) !== incident.amount ||
      String(dispute.currency).toUpperCase() !== String(incident.currency).toUpperCase()
    ) {
      return res.status(409).json({ code: 'chargeback_not_final_or_mismatched' });
    }

    const session = await stripe.checkout.sessions.retrieve(incident.checkoutSessionId);
    const intent = await stripe.paymentIntents.retrieve(incident.paymentIntentId);
    const chargeId = idOf(intent.latest_charge);
    const charge = chargeId ? await stripe.charges.retrieve(chargeId) : null;
    if (
      !charge ||
      !Number.isSafeInteger(dispute.amount) ||
      dispute.amount <= 0 ||
      dispute.amount > charge.amount ||
      charge.id !== incident.chargeId ||
      session.id !== incident.checkoutSessionId ||
      session.status !== 'complete' ||
      session.payment_status !== 'paid' ||
      session.livemode !== incident.livemode ||
      session.mode !== 'payment' ||
      idOf(session.payment_intent) !== incident.paymentIntentId ||
      idOf(session.customer) !== incident.stripeCustomerId ||
      String(session.metadata?.orderId) !== String(order._id) ||
      String(session.metadata?.userId) !== String(order.customerId) ||
      session.amount_total !== order.checkoutAmountMinor ||
      String(session.currency).toUpperCase() !== String(order.checkoutCurrency).toUpperCase() ||
      intent.status !== 'succeeded' ||
      intent.livemode !== incident.livemode ||
      intent.amount_received !== order.checkoutAmountMinor ||
      idOf(intent.customer) !== incident.stripeCustomerId ||
      charge.paid !== true ||
      charge.captured !== true ||
      charge.livemode !== incident.livemode ||
      idOf(charge.payment_intent) !== incident.paymentIntentId ||
      idOf(charge.customer) !== incident.stripeCustomerId ||
      String(charge.currency).toUpperCase() !== String(incident.currency).toUpperCase()
    ) {
      return res.status(409).json({ code: 'chargeback_payment_verification_failed' });
    }

    const transferId = payout?.stripeTransferId || transferRecord?.stripeObjectId;
    if (
      !transferId ||
      !destinationAccountForRecovery(payout, transferRecord) ||
      (payout?.stripeLivemode !== null &&
        payout?.stripeLivemode !== undefined &&
        payout.stripeLivemode !== incident.livemode) ||
      (incident.providerTransferId && incident.providerTransferId !== transferId)
    ) {
      return res.status(409).json({ code: 'chargeback_transfer_not_found' });
    }
    const transfer = await stripe.transfers.retrieve(transferId);
    const expectedTransferAmount =
      payout?.netProviderAmount == null
        ? transferRecord?.amount
        : minorOf(payout, 'netProviderAmount');
    const reversedAmount = transfer.amount_reversed === undefined ? 0 : transfer.amount_reversed;
    const remainingAmount = transfer.amount - reversedAmount;
    const destinationAccount = destinationAccountForRecovery(payout, transferRecord);
    if (
      transfer.id !== transferId ||
      transfer.livemode !== incident.livemode ||
      idOf(transfer.source_transaction) !== incident.chargeId ||
      idOf(transfer.destination) !== destinationAccount ||
      transfer.amount !== expectedTransferAmount ||
      String(transfer.currency).toUpperCase() !== String(incident.currency).toUpperCase() ||
      !Number.isSafeInteger(reversedAmount) ||
      !Number.isSafeInteger(remainingAmount) ||
      remainingAmount <= 0 ||
      amount > remainingAmount ||
      amount > incident.amount
    ) {
      return res.status(409).json({ code: 'chargeback_transfer_mismatch' });
    }

    // Cumulative cap. Each approval was bounded only by the incident amount on its own,
    // and the operation key includes the amount, so two approvals of different amounts
    // (e.g. 600 then 500 against a 1000 chargeback) both ran and recovered 1100 from the
    // provider. Count every other recovery already started or done for this incident;
    // a retry of the SAME amount (same key) is the idempotent case and is not counted.
    const operationKey = `chargeback:${incident._id}:reversal:${transferId}:${amount}`;
    // Every charge.dispute.* event (created, funds_withdrawn, closed) opens its own incident
    // for the same Stripe dispute; counting this incident alone let each of them recover
    // the chargeback again. The cap covers all incidents of one Stripe dispute.
    const siblingIds = incident.stripeDisputeId
      ? (
          await StripePaymentIncident.find({ stripeDisputeId: incident.stripeDisputeId })
            .select('_id')
            .lean()
        ).map((i) => i._id)
      : [incident._id];
    // The cap is read-then-create, so two concurrent approvals both passed it. One lease
    // lock per Stripe dispute (on its lowest incident id) serialises them until the
    // reversal's operation record exists, which every later cap read then counts.
    // ponytail: a request outliving the 5-minute lease can overlap the next; upgrade: a transaction.
    const lockId = siblingIds.map(String).sort()[0];
    const lockedAt = new Date();
    const locked = await StripePaymentIncident.findOneAndUpdate(
      {
        _id: lockId,
        $or: [
          { recoveryLockedAt: null },
          { recoveryLockedAt: { $lte: new Date(lockedAt.getTime() - 5 * 60 * 1000) } },
        ],
      },
      { $set: { recoveryLockedAt: lockedAt } }
    );
    if (!locked) return res.status(409).json({ code: 'chargeback_recovery_in_progress' });
    let result;
    try {
      const priorRecoveries = await StripeFinancialOperation.find({
        incidentId: { $in: siblingIds },
        type: 'transfer_reversal',
        status: { $in: ['pending', 'succeeded', 'reconciliation_required'] },
        operationKey: { $ne: operationKey },
      })
        .select('amount')
        .lean();
      const alreadyRecovered = priorRecoveries.reduce((sum, op) => sum + Number(op.amount || 0), 0);
      if (amount > incident.amount - alreadyRecovered) {
        return res
          .status(409)
          .json({ code: 'chargeback_recovery_exceeds_incident', alreadyRecovered });
      }

      result = await executeTransferReversal(stripe, {
        operationKey,
        orderId: order._id,
        paymentId: payment._id,
        incidentId: incident._id,
        stripeMode: incident.livemode ? 'live' : 'test',
        paymentIntentId: incident.paymentIntentId,
        chargeId: incident.chargeId,
        transferId,
        amount,
        currency: incident.currency,
      });
    } finally {
      await StripePaymentIncident.updateOne(
        { _id: lockId, recoveryLockedAt: lockedAt },
        { $set: { recoveryLockedAt: null } }
      );
    }
    incident.providerTransferId = transferId;
    incident.resolutionOperationId = result.operation._id;
    incident.lastError = null;
    if (result.status === 'succeeded') {
      const updatedTransfer = await stripe.transfers.retrieve(transferId);
      if (
        updatedTransfer.id !== transferId ||
        updatedTransfer.livemode !== incident.livemode ||
        idOf(updatedTransfer.source_transaction) !== incident.chargeId ||
        !Number.isSafeInteger(updatedTransfer.amount_reversed)
      ) {
        return res.status(202).json({ status: 'reconciliation_required' });
      }
      incident.transferReversedAmount = updatedTransfer.amount_reversed;
      // At most the transfer can be recovered: a full-charge chargeback (103) against a
      // net transfer (97) never reached incident.amount, so it never reconciled.
      if (updatedTransfer.amount_reversed >= Math.min(incident.amount, transfer.amount)) {
        incident.status = 'reconciled';
        incident.reason = 'Stripe confirmed transfer recovery for the recorded chargeback amount.';
        if (incident.stripeDisputeId) {
          await StripePaymentIncident.updateMany(
            {
              stripeDisputeId: incident.stripeDisputeId,
              _id: { $ne: incident._id },
              status: 'manual_review',
            },
            { $set: { status: 'reconciled', reason: incident.reason } }
          );
        }
      }
    }
    await incident.save();
    await logActivity({
      adminId: req.user._id,
      action: 'stripe_chargeback_transfer_reversal',
      targetModel: 'StripePaymentIncident',
      targetId: incident._id,
      description: `Admin approved transfer recovery for Stripe chargeback: ${reason}`,
      metadata: {
        orderId: String(order._id),
        disputeId: incident.stripeDisputeId,
        transferId,
        amountMinor: amount,
        operationId: String(result.operation._id),
        status: result.status,
      },
      ip: req.ip,
      userAgent: req.get?.('user-agent') || 'unknown',
    });
    return res.status(result.status === 'succeeded' ? 200 : 202).json({
      status: result.status === 'succeeded' ? incident.status : 'pending',
      transferReversedAmount: incident.transferReversedAmount || 0,
    });
  } catch (error) {
    return res.status(503).json({
      code: error?.code || 'chargeback_recovery_unresolved',
      message: 'Gjenoppretting av overføringen krever ny avstemming eller manuell kontroll.',
    });
  }
};

/**
 * A chargeback lost BEFORE any payout: the bank already returned the money to the
 * customer and the provider was never paid, so there is no transfer to recover and
 * reverseChargebackTransfer could only answer chargeback_transfer_not_found. The
 * incident stayed in review and the order `disputed` for good. This closes it the way a
 * full refund ends: payout cancelled, payment refunded, order cancelled.
 */
exports.closeLostChargebackWithoutTransfer = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ code: 'invalid_incident_id' });
    }
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    if (reason.length < 8) {
      return res
        .status(400)
        .json({ code: 'invalid_close_request', message: 'Angi en begrunnelse på minst 8 tegn.' });
    }
    const incident = await StripePaymentIncident.findById(req.params.id);
    if (
      !incident ||
      incident.kind !== 'charge_dispute' ||
      incident.status !== 'manual_review' ||
      !incident.stripeDisputeId
    ) {
      return res.status(409).json({ code: 'chargeback_not_closable' });
    }
    const [order, payment, payout, transferRecord] = await Promise.all([
      Order.findById(incident.orderId),
      Payment.findOne({ orderId: incident.orderId }),
      Payout.findOne({ orderId: incident.orderId }).lean(),
      StripeTransferRecord.findOne({ orderId: incident.orderId }).lean(),
    ]);
    if (!order || !payment || payment.stripePaymentIntentId !== incident.paymentIntentId) {
      return res.status(409).json({ code: 'chargeback_payment_mismatch' });
    }
    // Any transfer, or an attempt whose outcome is unknown, goes through the reversal path.
    // A direct order (point 2) closes the same way; its money and chargeback live on the
    // provider's account, and a bank payout made from there counts as a transfer.
    if (
      transferRecord ||
      payout?.stripeTransferId ||
      payout?.stripeBankPayoutId ||
      (payout && !['pending', 'failed', 'released_internal', 'cancelled'].includes(payout.status))
    ) {
      return res.status(409).json({ code: 'chargeback_transfer_exists' });
    }

    const stripe = await getStripeForMode(incident.livemode === false);
    const { onAccountArgs } = require('../../services/safepay/directCharges');
    const dispute = await stripe.disputes.retrieve(
      incident.stripeDisputeId,
      ...onAccountArgs(order)
    );
    const charge = await stripe.charges.retrieve(incident.chargeId, ...onAccountArgs(order));
    if (
      dispute.id !== incident.stripeDisputeId ||
      dispute.livemode !== incident.livemode ||
      dispute.status !== 'lost' ||
      idOf(dispute.charge) !== incident.chargeId ||
      idOf(dispute.payment_intent) !== incident.paymentIntentId ||
      charge.id !== incident.chargeId ||
      idOf(charge.payment_intent) !== incident.paymentIntentId ||
      // Only a chargeback of the whole remaining charge returned all of the customer's money.
      dispute.amount !== charge.amount - Number(charge.amount_refunded || 0)
    ) {
      return res.status(409).json({ code: 'chargeback_not_final_or_partial' });
    }

    // Payout first: while the incident is still in review no new transfer can start.
    if (payout) {
      const cancelled = await Payout.updateOne(
        {
          _id: payout._id,
          status: { $in: ['pending', 'failed', 'released_internal', 'cancelled'] },
          stripeTransferId: null,
          stripeBankPayoutId: null,
        },
        {
          $set: {
            status: 'cancelled',
            failureReason: 'Stripe chargeback lost; the customer was refunded by the bank.',
          },
        }
      );
      if (!cancelled.matchedCount)
        return res.status(409).json({ code: 'chargeback_transfer_exists' });
    }
    await Payment.updateOne({ _id: payment._id }, { $set: { status: 'refunded' } });
    const cancelledOrder = await Order.findOneAndUpdate(
      { _id: order._id, status: { $ne: 'cancelled' } },
      {
        $set: { status: 'cancelled', paymentStatus: 'refunded' },
        $push: {
          history: {
            action: 'stripe_chargeback_lost',
            userId: req.user._id,
            timestamp: new Date(),
            data: { stripeDisputeId: incident.stripeDisputeId, reason },
          },
        },
      },
      { new: true }
    );
    // The bank took the money back before the job was done: the job goes back on the market.
    // A completed job's listing stays completed (releaseListing matches only held statuses).
    if (cancelledOrder) {
      const { releaseListingAfterCancel } = require('../../services/order/releaseListing');
      await releaseListingAfterCancel(cancelledOrder).catch((err) =>
        console.error('chargeback lost: listing release failed: %s', err.message)
      );
    }
    await StripePaymentIncident.updateMany(
      { stripeDisputeId: incident.stripeDisputeId, status: 'manual_review' },
      {
        $set: {
          status: 'reconciled',
          disputeStatus: 'lost',
          reason: `Chargeback lost before any payout; closed by admin: ${reason}`,
        },
      }
    );
    await logActivity({
      adminId: req.user._id,
      action: 'other',
      targetModel: 'Order',
      targetId: order._id,
      description: `Admin closed a lost Stripe chargeback with no provider transfer: ${reason}`,
      metadata: {
        incidentId: String(incident._id),
        stripeDisputeId: incident.stripeDisputeId,
        amountMinor: dispute.amount,
      },
      ip: req.ip,
      userAgent: req.get?.('user-agent') || 'unknown',
    });
    return res.json({ status: 'reconciled' });
  } catch (error) {
    return res.status(503).json({
      code: error?.code || 'chargeback_close_unresolved',
      message: 'Avslutning av tilbakeføringen krever ny avstemming eller manuell kontroll.',
    });
  }
};

/** Kinds with no money action of their own; the admin closes them after checking Stripe. */
const REVIEWABLE_KINDS = ['unmatched', 'refund', 'charge_refund'];

/**
 * Is the customer's money for this incident's PaymentIntent still with us (succeeded and not
 * fully refunded, or still processing)? A direct-charge order's intent lives on the provider's
 * account.
 */
async function paymentStillHeld(incident) {
  const order = incident.orderId
    ? await Order.findById(incident.orderId).select('chargeModel chargeAccountId').lean()
    : null;
  const stripe = await getStripeForMode(incident.livemode === false);
  const intent = await stripe.paymentIntents.retrieve(
    incident.paymentIntentId,
    { expand: ['latest_charge'] },
    order ? chargeOptions(order) : {}
  );
  if (intent.status === 'processing') return true;
  if (intent.status !== 'succeeded') return false;
  const charge =
    intent.latest_charge && typeof intent.latest_charge === 'object' ? intent.latest_charge : null;
  if (!charge) return true;
  return Number(charge.amount_refunded || 0) < Number(charge.amount_captured ?? charge.amount);
}

/**
 * POST .../payment-incidents/:id/mark-reviewed «Marker som kontrollert» (scan3 A-2).
 *
 * `unmatched`, `refund` and `charge_refund` incidents had no action at all and stayed in review
 * for good; an unmatched paid checkout also blocks that order's checkout
 * (payment_review_required), so the customer could never pay. This moves no money: it closes
 * the incident with the admin's note. An unmatched payment is closed only once Stripe shows it
 * fully refunded, or the customer would be charged twice when they pay again.
 *
 * ponytail: the refund of an unmatched payment is done in the Stripe Dashboard. An in-app
 * refund (like refund-duplicate) is the upgrade if these become common.
 */
exports.markReviewed = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ code: 'invalid_incident_id' });
    }
    const note = typeof req.body?.note === 'string' ? req.body.note.trim() : '';
    if (note.length < 8 || note.length > 1000) {
      return res.status(400).json({
        code: 'invalid_review_note',
        message: 'Skriv hva som er kontrollert (8–1000 tegn).',
      });
    }
    const incident = await StripePaymentIncident.findById(req.params.id);
    if (!incident) return res.status(404).json({ code: 'incident_not_found' });
    if (!REVIEWABLE_KINDS.includes(incident.kind)) {
      return res.status(409).json({
        code: 'incident_has_own_action',
        message: 'Denne hendelsen avsluttes med sin egen handling.',
      });
    }
    if (incident.status !== 'manual_review') {
      return res.status(409).json({ code: 'incident_already_reconciled' });
    }
    if (incident.kind === 'unmatched' && incident.paymentIntentId) {
      if (await paymentStillHeld(incident)) {
        return res.status(409).json({
          code: 'unmatched_payment_still_held',
          message:
            'Betalingen er fortsatt trukket hos kunden. Refunder den i Stripe først, og marker deretter som kontrollert.',
        });
      }
    }

    const closed = await StripePaymentIncident.findOneAndUpdate(
      { _id: incident._id, status: 'manual_review' },
      {
        $set: {
          status: 'reconciled',
          lastError: null,
          reviewedBy: req.user._id,
          reviewedAt: new Date(),
          reviewNote: note,
        },
      },
      { new: true }
    );
    if (!closed) return res.status(409).json({ code: 'incident_already_reconciled' });

    await logActivity({
      adminId: req.user._id,
      action: 'other',
      targetModel: 'StripePaymentIncident',
      targetId: incident._id,
      description: `Admin marked a Stripe ${incident.kind} incident as reviewed.`,
      metadata: {
        orderId: incident.orderId ? String(incident.orderId) : null,
        paymentIntentId: incident.paymentIntentId || null,
        note,
      },
      ip: req.ip,
      userAgent: req.get?.('user-agent') || 'unknown',
    });
    return res.json({ status: 'reconciled' });
  } catch (error) {
    console.error('mark incident reviewed failed: %s', error?.code || error?.message);
    return res.status(503).json({
      code: error?.code || 'incident_review_unresolved',
      message: 'Kunne ikke kontrollere betalingen i Stripe. Prøv igjen.',
    });
  }
};
