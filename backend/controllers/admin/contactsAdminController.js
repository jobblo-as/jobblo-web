const SubscriptionUsagePeriod = require('../../models/SubscriptionUsagePeriod');
const { userContactHistory, periodView } = require('../../services/subscriptions/contactHistory');
const ExtraContactPurchase = require('../../models/ExtraContactPurchase');
const JobRequest = require('../../models/JobRequest');
const User = require('../../models/User');
const { parsePagination, parseObjectId } = require('../../utils/pagination');
const { escapeRegex } = require('../../utils/devQuery');

/**
 * Admin "Kontakter" (subscriptions spec, admin module Contacts): included and purchased
 * balance, free and charged contacts, and history. Read-only: balances change only through
 * applications, purchases and Stripe events, never by hand.
 *
 * A contact is used when a job application is sent (v2Entitlements.consumeApplicationContact):
 * the usage period records `job-request:<id>` as consumed (or released). A free application
 * (private user on a small job, or entitlements off) is recorded nowhere, so free = the
 * applications in the period that have no consumed or released operation.
 */

const PAID_PURCHASE = ['paid', 'consumed'];

/** Applications per user in each user's own period window: [{ userId, count }]. */
async function applicationCounts(periods) {
  if (!periods.length) return new Map();
  const rows = await JobRequest.aggregate([
    {
      $match: {
        $or: periods.map((p) => ({
          customerId: p.userId,
          createdAt: { $gte: p.billingPeriodStart, $lt: p.billingPeriodEnd },
        })),
      },
    },
    { $group: { _id: '$customerId', count: { $sum: 1 } } },
  ]);
  return new Map(rows.map((r) => [String(r._id), r.count]));
}

/** GET /api/admin/contacts?page&limit&search&planType=private|business */
exports.listContacts = async (req, res) => {
  try {
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 25, maxLimit: 100 });
    const now = new Date();
    const current = { billingPeriodStart: { $lte: now }, billingPeriodEnd: { $gt: now } };

    const userFilter = {};
    const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 80) : '';
    if (search) {
      const rx = { $regex: escapeRegex(search), $options: 'i' };
      userFilter.$or = [{ name: rx }, { email: rx }];
    }
    const planType = ['private', 'business'].includes(req.query.planType)
      ? req.query.planType
      : null;
    if (planType) userFilter.planType = planType;

    const match = { ...current };
    if (search || planType) {
      const ids = await User.find(userFilter).select('_id').limit(2000).lean();
      match.userId = { $in: ids.map((u) => u._id) };
    }

    const [periods, total, totals] = await Promise.all([
      SubscriptionUsagePeriod.find(match)
        .sort({ updatedAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate({ path: 'userId', select: 'name email planType role' })
        .populate({ path: 'planId', select: 'name type' })
        .lean(),
      SubscriptionUsagePeriod.countDocuments(match),
      SubscriptionUsagePeriod.aggregate([
        { $match: current },
        {
          $group: {
            _id: null,
            users: { $sum: 1 },
            included: { $sum: '$includedContacts' },
            includedUsed: { $sum: '$consumedIncludedContacts' },
            extraPurchased: { $sum: '$purchasedExtraContacts' },
            extraUsed: { $sum: '$consumedExtraContacts' },
          },
        },
      ]),
    ]);

    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const [revenue] = await ExtraContactPurchase.aggregate([
      { $match: { status: { $in: PAID_PURCHASE }, paidAt: { $gte: monthStart } } },
      { $group: { _id: null, count: { $sum: 1 }, amountMinor: { $sum: '$amountMinor' } } },
    ]);

    const valid = periods.filter((p) => p.userId);
    const counts = await applicationCounts(valid.map((p) => ({ ...p, userId: p.userId._id })));

    return res.json({
      success: true,
      data: {
        summary: {
          users: totals[0]?.users || 0,
          included: totals[0]?.included || 0,
          includedUsed: totals[0]?.includedUsed || 0,
          extraPurchased: totals[0]?.extraPurchased || 0,
          extraUsed: totals[0]?.extraUsed || 0,
          extraBoughtThisMonth: revenue?.count || 0,
          extraRevenueThisMonthNok: (revenue?.amountMinor || 0) / 100,
        },
        users: valid.map((p) => ({
          user: {
            id: String(p.userId._id),
            name: p.userId.name || '',
            email: p.userId.email || '',
            planType: p.userId.planType || (p.userId.role === 'company' ? 'business' : 'private'),
          },
          ...periodView(p, counts.get(String(p.userId._id)) || 0),
        })),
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
    console.error('Admin contacts list failed:', error.message);
    return res.status(500).json({ success: false, message: 'Kunne ikke hente kontaktoversikten.' });
  }
};

/** GET /api/admin/contacts/users/:userId — periods, application history, extra purchases. */
exports.getUserContacts = async (req, res) => {
  try {
    const userId = parseObjectId(req.params.userId);
    if (!userId) return res.status(400).json({ success: false, message: 'Ugyldig bruker-ID.' });
    const user = await User.findById(userId).select('name email planType role').lean();
    if (!user) return res.status(404).json({ success: false, message: 'Fant ikke brukeren.' });

    return res.json({
      success: true,
      data: {
        user: {
          id: String(user._id),
          name: user.name || '',
          email: user.email || '',
          planType: user.planType || (user.role === 'company' ? 'business' : 'private'),
        },
        ...(await userContactHistory(userId)),
      },
    });
  } catch (error) {
    console.error('Admin user contacts failed:', error.message);
    return res
      .status(500)
      .json({ success: false, message: 'Kunne ikke hente brukerens kontakter.' });
  }
};
