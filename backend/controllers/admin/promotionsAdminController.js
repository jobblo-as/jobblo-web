const UrgentPurchase = require('../../models/UrgentPurchase');
const Service = require('../../models/Service');
const { parsePagination } = require('../../utils/pagination');
const { urgentDurationMs } = require('../../services/urgentPurchase');

/**
 * Admin "Promotering" (subscriptions spec, admin module Promotion): the paid «Haster» mark.
 * Active posts with start and expiry, and every purchase. Read-only.
 *
 * Start: when the mark went on the job: `consumedAt` for a web purchase made before the job
 * existed (it is claimed on publishing), else `paidAt` (the app pays for a published job).
 * Expiry: the job's `urgentUntil`. A job marked urgent by an admin has no purchase and may have
 * no `urgentUntil`; the expiry sweep (scheduler expireUrgentMarks) never clears those, so they
 * are listed with a warning.
 */

const STATUSES = ['pending', 'paid', 'consumed', 'refunding', 'refunded', 'expired'];

const startOf = (p) => (p ? p.consumedAt || (p.serviceId ? p.paidAt : null) || null : null);

const purchaseView = (p) => ({
  id: String(p._id),
  status: p.status,
  amountNok: (p.amountMinor || 0) / 100,
  stripeMode: p.stripeMode,
  createdAt: p.createdAt,
  paidAt: p.paidAt || null,
  refundedAt: p.refundedAt || null,
  start: startOf(p),
  user: p.userId
    ? { id: String(p.userId._id), name: p.userId.name || '', email: p.userId.email || '' }
    : null,
  job: p.serviceId
    ? {
        id: String(p.serviceId._id),
        title: p.serviceId.title || '',
        urgentUntil: p.serviceId.urgentUntil || null,
      }
    : null,
});

/** GET /api/admin/promotions/active — jobs with the mark on now. */
exports.listActive = async (req, res) => {
  try {
    const now = new Date();
    const jobs = await Service.find({
      urgent: true,
      $or: [{ urgentUntil: { $gt: now } }, { urgentUntil: null }],
    })
      .select('title status urgentUntil userId createdAt')
      .populate({ path: 'userId', select: 'name email' })
      .sort({ urgentUntil: 1 })
      .limit(500)
      .lean();

    // The purchase that put the mark on each job (latest paid or used one).
    const purchases = await UrgentPurchase.find({
      serviceId: { $in: jobs.map((j) => j._id) },
      status: { $in: ['paid', 'consumed'] },
    })
      .sort({ paidAt: -1 })
      .lean();
    const byJob = new Map();
    for (const p of purchases)
      if (!byJob.has(String(p.serviceId))) byJob.set(String(p.serviceId), p);

    const dayAhead = new Date(now.getTime() + 24 * 3600 * 1000);
    const rows = jobs.map((job) => {
      const purchase = byJob.get(String(job._id));
      return {
        job: { id: String(job._id), title: job.title || '', status: job.status },
        owner: job.userId
          ? {
              id: String(job.userId._id),
              name: job.userId.name || '',
              email: job.userId.email || '',
            }
          : null,
        source: purchase ? 'purchase' : 'admin',
        provider: purchase ? (purchase.provider === 'stripe' ? 'stripe' : 'vipps') : null,
        start: startOf(purchase),
        expiry: job.urgentUntil || null,
        neverExpires: !job.urgentUntil,
        amountNok: purchase ? (purchase.amountMinor || 0) / 100 : null,
        stripeMode: purchase?.stripeMode || null,
      };
    });
    // Soonest expiry first; marks that never expire last (Mongo would sort null first).
    const at = (r) => (r.expiry ? new Date(r.expiry).getTime() : Infinity);
    rows.sort((a, b) => at(a) - at(b));

    return res.json({
      success: true,
      data: {
        durationMinutes: Math.round(urgentDurationMs() / 60000),
        summary: {
          active: rows.length,
          expiringWithin24h: rows.filter((r) => r.expiry && new Date(r.expiry) <= dayAhead).length,
          neverExpires: rows.filter((r) => r.neverExpires).length,
          unusedPrepaid: await UrgentPurchase.countDocuments({ status: 'paid', serviceId: null }),
        },
        rows,
      },
    });
  } catch (error) {
    console.error('Admin active promotions failed:', error.message);
    return res
      .status(500)
      .json({ success: false, message: 'Kunne ikke hente aktive promoteringer.' });
  }
};

/** GET /api/admin/promotions/purchases?page&limit&status — every Haster purchase. */
exports.listPurchases = async (req, res) => {
  try {
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 25, maxLimit: 100 });
    const filter = STATUSES.includes(req.query.status) ? { status: req.query.status } : {};
    const [purchases, total] = await Promise.all([
      UrgentPurchase.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate({ path: 'userId', select: 'name email' })
        .populate({ path: 'serviceId', select: 'title urgentUntil' })
        .lean(),
      UrgentPurchase.countDocuments(filter),
    ]);
    return res.json({
      success: true,
      data: { purchases: purchases.map(purchaseView) },
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
        hasNextPage: page * limit < total,
        hasPreviousPage: page > 1,
      },
    });
  } catch (error) {
    console.error('Admin promotion purchases failed:', error.message);
    return res.status(500).json({ success: false, message: 'Kunne ikke hente promoteringskjøp.' });
  }
};

// ── Fremheving (Vipps, services/promotion): separate from «Haster» above ──────────────────────

const PromotionPurchase = require('../../models/PromotionPurchase');
const settings = require('../../services/config/settings');

const VIPPS_STATUSES = [
  'pending',
  'authorized',
  'capturing',
  'paid',
  'cancelled',
  'expired',
  'refunding',
  'refunded',
];

const vippsView = (p) => ({
  id: String(p._id),
  reference: p.reference,
  status: p.status,
  prepaid: Boolean(p.prepaid),
  amountNok: (p.amountMinor || 0) / 100,
  // Stripe since 2026-12-07; older purchases are Vipps.
  provider: p.provider === 'stripe' ? 'stripe' : 'vipps',
  vippsMode: p.vippsMode || p.stripeMode || null,
  vippsState: p.vippsState || null,
  pspReference: p.pspReference || null,
  createdAt: p.createdAt,
  authorizedAt: p.authorizedAt || null,
  paidAt: p.paidAt || null,
  endedAt: p.endedAt || null,
  start: p.promotedFrom || null,
  expiry: p.promotedUntil || null,
  user: p.userId
    ? { id: String(p.userId._id), name: p.userId.name || '', email: p.userId.email || '' }
    : null,
  job: p.serviceId ? { id: String(p.serviceId._id), title: p.serviceId.title || '' } : null,
});

/**
 * GET /api/admin/promotions/vipps/active — jobs promoted («Sponset») now, with start and expiry
 * from the Vipps payment that promoted them. A mark set by hand in the admin has no payment and
 * no end (expirePromotedMarks never clears it): listed with a warning. Read-only.
 */
exports.listVippsActive = async (req, res) => {
  try {
    const now = new Date();
    const jobs = await Service.find({
      promoted: true,
      $or: [{ promotedUntil: { $gt: now } }, { promotedUntil: null }],
    })
      .select('title status promotedUntil userId')
      .populate({ path: 'userId', select: 'name email' })
      .limit(500)
      .lean();
    const purchases = await PromotionPurchase.find({
      serviceId: { $in: jobs.map((j) => j._id) },
      status: 'paid',
    })
      .sort({ paidAt: -1 })
      .lean();
    const byJob = new Map();
    for (const p of purchases)
      if (!byJob.has(String(p.serviceId))) byJob.set(String(p.serviceId), p);

    const rows = jobs.map((job) => {
      const purchase = byJob.get(String(job._id));
      return {
        job: { id: String(job._id), title: job.title || '', status: job.status },
        owner: job.userId
          ? {
              id: String(job.userId._id),
              name: job.userId.name || '',
              email: job.userId.email || '',
            }
          : null,
        source: purchase ? 'purchase' : 'admin',
        provider: purchase ? (purchase.provider === 'stripe' ? 'stripe' : 'vipps') : null,
        start: purchase?.promotedFrom || null,
        expiry: job.promotedUntil || null,
        neverExpires: !job.promotedUntil,
        amountNok: purchase ? (purchase.amountMinor || 0) / 100 : null,
        vippsMode: purchase?.vippsMode || null,
        prepaid: Boolean(purchase?.prepaid),
      };
    });
    const at = (r) => (r.expiry ? new Date(r.expiry).getTime() : Infinity);
    rows.sort((a, b) => at(a) - at(b));

    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const dayAhead = new Date(now.getTime() + 24 * 3600 * 1000);
    const [reserved, waiting, paidThisMonth] = await Promise.all([
      // Prepaid, not used for a job yet: reserved at Vipps, or paid at Stripe.
      PromotionPurchase.countDocuments({
        serviceId: null,
        $or: [{ status: 'authorized' }, { status: 'paid', provider: 'stripe', prepaid: true }],
      }),
      PromotionPurchase.countDocuments({ status: { $in: ['pending', 'capturing'] } }),
      PromotionPurchase.aggregate([
        { $match: { status: 'paid', paidAt: { $gte: monthStart } } },
        { $group: { _id: null, count: { $sum: 1 }, minor: { $sum: '$amountMinor' } } },
      ]),
    ]);
    return res.json({
      success: true,
      data: {
        priceNok: await settings.getSetting('PROMOTION_PRICE_NOK'),
        durationMinutes: await settings.getSetting('PROMOTION_DURATION_MINUTES'),
        summary: {
          active: rows.length,
          expiringWithin24h: rows.filter((r) => r.expiry && new Date(r.expiry) <= dayAhead).length,
          neverExpires: rows.filter((r) => r.neverExpires).length,
          reservedUnused: reserved,
          inProgress: waiting,
          paidThisMonth: paidThisMonth[0]?.count || 0,
          revenueThisMonthNok: (paidThisMonth[0]?.minor || 0) / 100,
        },
        rows,
      },
    });
  } catch (error) {
    console.error('Admin Vipps promotions failed:', error.message);
    return res
      .status(500)
      .json({ success: false, message: 'Kunne ikke hente aktive fremhevinger.' });
  }
};

/** GET /api/admin/promotions/vipps/purchases?page&limit&status — every Vipps payment. */
exports.listVippsPurchases = async (req, res) => {
  try {
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 25, maxLimit: 100 });
    const filter = VIPPS_STATUSES.includes(req.query.status) ? { status: req.query.status } : {};
    const [purchases, total] = await Promise.all([
      PromotionPurchase.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate({ path: 'userId', select: 'name email' })
        .populate({ path: 'serviceId', select: 'title' })
        .lean(),
      PromotionPurchase.countDocuments(filter),
    ]);
    return res.json({
      success: true,
      data: { purchases: purchases.map(vippsView) },
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
        hasNextPage: page * limit < total,
        hasPreviousPage: page > 1,
      },
    });
  } catch (error) {
    console.error('Admin Vipps promotion payments failed:', error.message);
    return res.status(500).json({ success: false, message: 'Kunne ikke hente Vipps-betalinger.' });
  }
};
