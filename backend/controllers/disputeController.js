const mongoose = require('mongoose');
const Order = require('../models/Order');
const Dispute = require('../models/Dispute');
const { openDispute } = require('../services/admin/safePayStateService');
const { serverError } = require('../utils/serverError');

/**
 * POST /api/safepay/contract/:orderId/dispute
 * Allow customer or provider to open a dispute.
 */
exports.openDisputeByUser = async (req, res) => {
  try {
    const { orderId } = req.params;
    const userId = req.userId;

    if (!mongoose.Types.ObjectId.isValid(orderId)) {
      return res.status(400).json({ success: false, message: 'Ugyldig ordre-ID.' });
    }

    const { reasonCategory, title, description } = req.body;

    if (!reasonCategory || !title?.trim() || !description?.trim()) {
      return res
        .status(400)
        .json({ success: false, message: 'Kategori, tittel og beskrivelse er påkrevd.' });
    }

    const order = await Order.findById(orderId);
    if (!order) return res.status(404).json({ success: false, message: 'Kontrakt ikke funnet.' });

    const isCustomer = String(order.customerId) === String(userId);
    const isProvider = String(order.providerId) === String(userId);

    if (!isCustomer && !isProvider) {
      return res.status(403).json({ success: false, message: 'Ikke autorisert.' });
    }

    const dispute = await openDispute({
      orderId,
      openedByUserId: userId,
      openedByRole: isCustomer ? 'customer' : 'provider',
      reasonCategory,
      title: title.trim(),
      description: description.trim(),
      adminId: userId,
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    });

    return res.status(201).json({ success: true, message: 'Tvist åpnet.', disputeId: dispute._id });
  } catch (err) {
    // openDispute refuses with plain Errors carrying a Norwegian reason; anything else
    // (a database failure) must not reach the client as raw text.
    if (err?.name !== 'Error') return serverError(res, err);
    return res.status(400).json({ success: false, message: err.message || 'Serverfeil.' });
  }
};

/**
 * GET /api/safepay/contract/:orderId/dispute
 * Get dispute for an order (only participants can view).
 */
exports.getDisputeByOrder = async (req, res) => {
  try {
    const { orderId } = req.params;
    const userId = req.userId;

    if (!mongoose.Types.ObjectId.isValid(orderId)) {
      return res.status(400).json({ success: false, message: 'Ugyldig ordre-ID.' });
    }

    const order = await Order.findById(orderId).select('customerId providerId agreedPrice').lean();
    if (!order) return res.status(404).json({ success: false, message: 'Kontrakt ikke funnet.' });

    const isParticipant =
      String(order.customerId) === String(userId) || String(order.providerId) === String(userId);
    if (!isParticipant)
      return res.status(403).json({ success: false, message: 'Ikke autorisert.' });

    // The projection that used to sit here (`.select('-messages.isInternal')`)
    // stripped the very flag the filter below tests. With the field gone,
    // `!m.isInternal` was `!undefined` — true for every message — so the filter kept
    // ALL of them and admin-only notes were served to the people being adjudicated.
    // Read the flag, then filter on it.
    //
    // Also scoped to the newest dispute: on a re-disputed order this returned
    // whichever one Mongo found first, which could be the older resolved one.
    const dispute = await Dispute.findOne({ orderId }).sort({ createdAt: -1 }).lean();

    if (!dispute) return res.status(404).json({ success: false, message: 'Ingen tvist funnet.' });

    if (dispute.messages) {
      dispute.messages = dispute.messages.filter((m) => !m.isInternal);
    }

    // The job price, for a split the parties agree on themselves (the app has no order here).
    dispute.jobPrice = order.agreedPrice ?? null;
    return res.json({ success: true, dispute });
  } catch {
    return res.status(500).json({ success: false, message: 'Serverfeil.' });
  }
};

/**
 * POST /api/safepay/disputes/:disputeId/message
 * User adds a message to the dispute.
 */
exports.addUserDisputeMessage = async (req, res) => {
  try {
    const { disputeId } = req.params;
    const userId = req.userId;
    const { message } = req.body;

    if (!mongoose.Types.ObjectId.isValid(disputeId)) {
      return res.status(400).json({ success: false, message: 'Ugyldig tvist-ID.' });
    }
    if (!message?.trim())
      return res.status(400).json({ success: false, message: 'Melding er påkrevd.' });

    const dispute = await Dispute.findById(disputeId).populate('orderId', 'customerId providerId');
    if (!dispute) return res.status(404).json({ success: false, message: 'Tvist ikke funnet.' });

    const order = dispute.orderId;
    const isCustomer = String(order.customerId) === String(userId);
    const isProvider = String(order.providerId) === String(userId);
    if (!isCustomer && !isProvider)
      return res.status(403).json({ success: false, message: 'Ikke autorisert.' });

    const ACTIVE = [
      'open',
      'under_review',
      'waiting_for_customer',
      'waiting_for_provider',
      'evidence_submitted',
    ];
    if (!ACTIVE.includes(dispute.status)) {
      return res.status(400).json({ success: false, message: 'Tvisten er avsluttet.' });
    }

    const answersRequest =
      (dispute.status === 'waiting_for_customer' && isCustomer) ||
      (dispute.status === 'waiting_for_provider' && isProvider);
    // Compare-and-swap on the status read above: a load-then-save wrote it back over a
    // concurrent `resolved`, leaving a settled dispute active.
    const updated = await Dispute.findOneAndUpdate(
      { _id: dispute._id, status: dispute.status },
      {
        $push: {
          messages: {
            senderId: userId,
            senderRole: isCustomer ? 'customer' : 'provider',
            message: message.trim(),
            isInternal: false,
          },
        },
        ...(answersRequest ? { $set: { status: 'evidence_submitted' } } : {}),
      },
      { runValidators: true }
    );
    if (!updated)
      return res
        .status(409)
        .json({ success: false, message: 'Tvisten ble endret samtidig. Prøv igjen.' });
    return res.json({ success: true, message: 'Melding sendt.' });
  } catch {
    return res.status(500).json({ success: false, message: 'Serverfeil.' });
  }
};

// ── The parties agree themselves (client rule 2026-12-07) ────────────────────
const ACTIVE_DISPUTE = [
  'open',
  'under_review',
  'waiting_for_customer',
  'waiting_for_provider',
  'evidence_submitted',
];
const AGREEMENT_OUTCOMES = ['release_to_provider', 'full_refund_to_customer', 'split_payment'];

/** The caller's active dispute on this order, and their side; or an HTTP answer. */
async function partyDispute(req, res) {
  const { orderId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(orderId)) {
    res.status(400).json({ success: false, message: 'Ugyldig ordre-ID.' });
    return null;
  }
  const order = await Order.findById(orderId).select('customerId providerId agreedPrice').lean();
  if (!order) {
    res.status(404).json({ success: false, message: 'Kontrakt ikke funnet.' });
    return null;
  }
  const isCustomer = String(order.customerId) === String(req.userId);
  const isProvider = String(order.providerId) === String(req.userId);
  if (!isCustomer && !isProvider) {
    res.status(403).json({ success: false, message: 'Ikke autorisert.' });
    return null;
  }
  const dispute = await Dispute.findOne({ orderId, status: { $in: ACTIVE_DISPUTE } })
    .sort({ createdAt: -1 })
    .lean();
  if (!dispute) {
    res.status(404).json({ success: false, message: 'Ingen aktiv tvist.' });
    return null;
  }
  return { order, dispute, role: isCustomer ? 'customer' : 'provider' };
}

/**
 * POST /api/safepay/contract/:orderId/dispute/agreement { outcome, providerAmount? }
 * One side proposes how to settle: everything to the provider, everything back to the
 * customer, or a split (the provider's share of the job price; the customer gets the rest of
 * the job price back, the SafePay fee is kept, as in a partial admin decision).
 */
exports.proposeAgreement = async (req, res) => {
  try {
    const found = await partyDispute(req, res);
    if (!found) return undefined;
    const { order, dispute, role } = found;
    const { outcome } = req.body || {};
    if (!AGREEMENT_OUTCOMES.includes(outcome)) {
      return res.status(400).json({ success: false, message: 'Ugyldig forslag.' });
    }
    const price = Number(order.agreedPrice) || 0;
    let providerAmount = 0;
    let customerAmount = 0;
    if (outcome === 'split_payment') {
      providerAmount = req.body.providerAmount;
      if (
        typeof providerAmount !== 'number' ||
        !Number.isInteger(providerAmount) ||
        providerAmount <= 0 ||
        providerAmount >= price
      ) {
        return res.status(400).json({
          success: false,
          message: `Beløpet til utføreren må være et helt beløp mellom 1 og ${price - 1} kr.`,
        });
      }
      customerAmount = price - providerAmount;
    }
    // Replaces nothing but a proposal of one's own, or an answered one.
    const updated = await Dispute.findOneAndUpdate(
      {
        _id: dispute._id,
        status: { $in: ACTIVE_DISPUTE },
        $or: [
          { agreement: null },
          { 'agreement.status': { $ne: 'proposed' } },
          { 'agreement.proposedBy': req.userId },
        ],
      },
      {
        $set: {
          agreement: {
            status: 'proposed',
            outcome,
            providerAmount,
            customerAmount,
            proposedBy: req.userId,
            proposedByRole: role,
            proposedAt: new Date(),
          },
        },
      },
      { new: true, runValidators: true }
    ).lean();
    if (!updated) {
      return res.status(409).json({
        success: false,
        message: 'Den andre parten har allerede et forslag. Svar på det først.',
      });
    }
    const other = role === 'customer' ? order.providerId : order.customerId;
    await require('../services/notifications')
      .notify({
        userId: other,
        type: 'order',
        content: 'Du har fått et forslag til hvordan tvisten kan løses. Godta eller avslå i appen.',
        orderId: order._id,
      })
      .catch(() => {});
    return res.json({ success: true, agreement: updated.agreement });
  } catch (err) {
    return serverError(res, err);
  }
};

/** POST /api/safepay/contract/:orderId/dispute/agreement/decline — the other side says no. */
exports.declineAgreement = async (req, res) => {
  try {
    const found = await partyDispute(req, res);
    if (!found) return undefined;
    const updated = await Dispute.findOneAndUpdate(
      {
        _id: found.dispute._id,
        'agreement.status': 'proposed',
        'agreement.proposedBy': { $ne: req.userId },
      },
      { $set: { 'agreement.status': 'declined', 'agreement.answeredAt': new Date() } },
      { new: true }
    ).lean();
    if (!updated)
      return res.status(409).json({ success: false, message: 'Ingen forslag å avslå.' });
    return res.json({ success: true, agreement: updated.agreement });
  } catch (err) {
    return serverError(res, err);
  }
};

/**
 * POST /api/safepay/contract/:orderId/dispute/agreement/accept — the other side agrees, and
 * the money moves as agreed through the admin's resolveDispute (same money path: compare-and-
 * swap, Stripe idempotency, refused while a bank chargeback is open). Claimed first, so one
 * acceptance only; given back if the money path refuses.
 */
exports.acceptAgreement = async (req, res) => {
  try {
    const found = await partyDispute(req, res);
    if (!found) return undefined;
    const claimed = await Dispute.findOneAndUpdate(
      {
        _id: found.dispute._id,
        status: { $in: ACTIVE_DISPUTE },
        'agreement.status': 'proposed',
        'agreement.proposedBy': { $ne: req.userId },
      },
      { $set: { 'agreement.status': 'accepted', 'agreement.answeredAt': new Date() } },
      { new: true }
    ).lean();
    if (!claimed)
      return res.status(409).json({ success: false, message: 'Ingen forslag å godta.' });
    const a = claimed.agreement;
    const { resolveDispute } = require('./admin/disputesAdminController');
    const result = { statusCode: 200, body: null };
    const capture = {
      status(code) {
        result.statusCode = code;
        return capture;
      },
      json(body) {
        result.body = body;
        return capture;
      },
    };
    await resolveDispute(
      {
        params: { disputeId: String(claimed._id) },
        body: {
          outcome: a.outcome,
          reason: 'Partene ble enige i appen.',
          ...(a.outcome === 'split_payment'
            ? { customerAmount: a.customerAmount, providerAmount: a.providerAmount }
            : {}),
        },
        // Carried out for the parties, not decided by an admin.
        user: { _id: null, role: 'system' },
        headers: { 'user-agent': req.headers?.['user-agent'] || '' },
        ip: req.ip || '',
        originalUrl: req.originalUrl,
      },
      capture,
      (err) => {
        throw err;
      }
    );
    if (result.statusCode >= 300) {
      // Not carried out (e.g. an open bank chargeback): the proposal stands again.
      await Dispute.updateOne(
        { _id: claimed._id, 'agreement.status': 'accepted' },
        { $set: { 'agreement.status': 'proposed' }, $unset: { 'agreement.answeredAt': 1 } }
      );
      return res.status(result.statusCode).json({
        success: false,
        message: result.body?.message || result.body?.error || 'Kunne ikke gjennomføre avtalen.',
      });
    }
    return res.json({ success: true, message: 'Avtalen er gjennomført.', result: result.body });
  } catch (err) {
    return serverError(res, err);
  }
};
