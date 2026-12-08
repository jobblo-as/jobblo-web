const SubscriptionV2 = require('../../models/SubscriptionV2');
const VippsSubscription = require('../../models/VippsSubscription');
const SubscriptionPlan = require('../../models/SubscriptionPlan');
const User = require('../../models/User');
const { parsePagination, parseObjectId } = require('../../utils/pagination');
const { escapeRegex } = require('../../utils/devQuery');

/**
 * Admin "Abonnenter" (subscriptions spec, section 8 Membership: subscriptions and status):
 * who is on which package, its status, period and next payment. Read-only.
 *
 * The price shown is the one the subscriber pays (the last planHistory entry), not today's
 * list price. Live mode by default, like Nøkkeltall: test subscriptions are not customers.
 * `provider=vipps` lists the plans paid with Vipps (VippsSubscription) in the same row shape.
 */

const STATUSES = ['pending', 'active', 'past_due', 'canceling', 'canceled', 'expired'];
const MODES = ['live', 'test'];

const priceOf = (sub, plan) => {
  const last = sub.planHistory?.[sub.planHistory.length - 1];
  if (last && String(last.planId) === String(sub.planId)) return last.planPrice;
  return plan?.price ?? null;
};

/** A Vipps record as a list row (its 'failed' = never started, shown as expired). */
const vippsRow = (s, planById) => {
  const user = s.userId && typeof s.userId === 'object' ? s.userId : null;
  return {
    id: String(s._id),
    provider: 'vipps',
    user: user
      ? {
          id: String(user._id),
          name: [user.name, user.lastName].filter(Boolean).join(' '),
          email: user.email || '',
        }
      : null,
    plan: {
      id: String(s.planId),
      name: s.planName || planById.get(String(s.planId))?.name || '—',
      type: s.planType,
    },
    priceNok: s.priceMinor / 100,
    status: s.status === 'failed' ? 'expired' : s.status,
    stripeMode: s.vippsMode,
    autoRenew: s.status === 'active',
    startedAt: s.activatedAt || s.createdAt,
    currentPeriodEnd: s.currentPeriodEnd || null,
    nextRenewalAt: s.status === 'active' ? s.currentPeriodEnd || null : null,
    cancellationEffectiveAt: s.status === 'canceling' ? s.currentPeriodEnd || null : null,
    // A monthly charge Vipps is still retrying.
    paymentRecoveryStatus: s.nextCharge?.failureReason ? 'retrying' : 'none',
    gracePeriodEndsAt: null,
    pendingPlanChange: null,
  };
};

/** GET /api/admin/subscribers?page&limit&status&planId&mode&q&provider=stripe|vipps */
exports.listSubscribers = async (req, res) => {
  try {
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 25, maxLimit: 100 });
    const mode =
      req.query.mode === 'all' ? null : MODES.includes(req.query.mode) ? req.query.mode : 'live';
    const vipps = req.query.provider === 'vipps';
    const Model = vipps ? VippsSubscription : SubscriptionV2;
    const base = mode ? (vipps ? { vippsMode: mode } : { stripeMode: mode }) : {};

    // A failing renewal keeps the record `active` while the charge is retried (Vipps always,
    // Stripe during recovery); the page shows it as «Betaling feilet». The filter and the
    // counts follow what is shown: Vipps never has `past_due`, so that filter was always empty.
    const retrying = vipps
      ? { status: 'active', 'nextCharge.failureReason': { $nin: [null, ''] } }
      : { status: 'active', paymentRecoveryStatus: 'retrying' };
    const filter = { ...base };
    if (req.query.status === 'past_due') {
      filter.$or = [{ status: 'past_due' }, retrying];
    } else if (req.query.status === 'active') {
      filter.status = 'active';
      filter.$nor = [retrying];
    } else if (STATUSES.includes(req.query.status))
      filter.status =
        vipps && req.query.status === 'expired' ? { $in: ['expired', 'failed'] } : req.query.status;
    if (req.query.planId) {
      const planId = parseObjectId(req.query.planId);
      if (!planId) return res.status(400).json({ success: false, message: 'Ugyldig pakke.' });
      filter.planId = planId;
    }
    if (typeof req.query.q === 'string' && req.query.q.trim()) {
      const re = new RegExp(escapeRegex(req.query.q.trim().slice(0, 100)), 'i');
      const users = await User.find({ $or: [{ name: re }, { lastName: re }, { email: re }] })
        .select('_id')
        .limit(500)
        .lean();
      filter.userId = { $in: users.map((u) => u._id) };
    }

    const [subs, total, byStatus, plans, retryingCount] = await Promise.all([
      Model.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate({ path: 'userId', select: 'name lastName email' })
        .lean(),
      Model.countDocuments(filter),
      Model.aggregate([{ $match: base }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
      SubscriptionPlan.find().select('name type price').lean(),
      Model.countDocuments({ ...base, ...retrying }),
    ]);
    // Move the retrying ones from «Aktiv» to «Betaling feilet», as the rows show them.
    if (retryingCount > 0) {
      const active = byStatus.find((b) => b._id === 'active');
      if (active) active.n -= retryingCount;
      const pastDue = byStatus.find((b) => b._id === 'past_due');
      if (pastDue) pastDue.n += retryingCount;
      else byStatus.push({ _id: 'past_due', n: retryingCount });
    }
    const planById = new Map(plans.map((p) => [String(p._id), p]));

    if (vipps) {
      const failed = byStatus.find((b) => b._id === 'failed')?.n || 0;
      const expired = byStatus.find((b) => b._id === 'expired');
      if (expired) expired.n += failed;
      else if (failed) byStatus.push({ _id: 'expired', n: failed });
    }
    const rows = subs.map((s) => {
      if (vipps) return vippsRow(s, planById);
      const plan = planById.get(String(s.planId));
      const user = s.userId && typeof s.userId === 'object' ? s.userId : null;
      return {
        id: String(s._id),
        provider: 'stripe',
        user: user
          ? {
              id: String(user._id),
              name: [user.name, user.lastName].filter(Boolean).join(' '),
              email: user.email || '',
            }
          : null,
        plan: { id: String(s.planId), name: plan?.name || '—', type: s.planType },
        priceNok: priceOf(s, plan),
        status: s.status,
        stripeMode: s.stripeMode,
        autoRenew: s.autoRenew !== false,
        startedAt: s.createdAt,
        currentPeriodEnd: s.currentPeriodEnd || null,
        nextRenewalAt:
          s.status === 'active' || s.status === 'past_due' ? s.nextRenewalAt || null : null,
        cancellationEffectiveAt: s.cancellationEffectiveAt || null,
        paymentRecoveryStatus: s.paymentRecoveryStatus || 'none',
        gracePeriodEndsAt: s.gracePeriodEndsAt || null,
        pendingPlanChange: s.pendingPlanChange?.targetPlanId
          ? {
              planName: planById.get(String(s.pendingPlanChange.targetPlanId))?.name || '—',
              effectiveAt: s.pendingPlanChange.effectiveAt,
            }
          : null,
      };
    });

    return res.json({
      success: true,
      data: {
        mode: mode || 'all',
        provider: vipps ? 'vipps' : 'stripe',
        summary: Object.fromEntries(
          STATUSES.map((st) => [st, byStatus.find((b) => b._id === st)?.n || 0])
        ),
        plans: plans.map((p) => ({ id: String(p._id), name: p.name, type: p.type })),
        subscribers: rows,
      },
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
    console.error('Admin subscribers list failed:', error.message);
    return res.status(500).json({ success: false, message: 'Kunne ikke hente abonnentene.' });
  }
};
