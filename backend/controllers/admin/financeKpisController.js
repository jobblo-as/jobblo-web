const SubscriptionV2 = require('../../models/SubscriptionV2');
const VippsSubscription = require('../../models/VippsSubscription');
const SubscriptionPlan = require('../../models/SubscriptionPlan');
const SubscriptionUsagePeriod = require('../../models/SubscriptionUsagePeriod');
const JobRequest = require('../../models/JobRequest');
const UrgentPurchase = require('../../models/UrgentPurchase');
const PromotionPurchase = require('../../models/PromotionPurchase');
const StripeFinancialOperation = require('../../models/StripeFinancialOperation');
const Service = require('../../models/Service');
const User = require('../../models/User');

/**
 * Admin "Nøkkeltall" (subscriptions spec, admin Finance): MRR, active subscribers per
 * package, free and paid contacts, promotions and refunds. Read-only.
 *
 * MRR is the monthly plan price of every subscription still billing: active, past_due (a
 * renewal failed but is being retried) and canceling (paid to the end of the period, will not
 * renew). Each is reported on its own as well, so nobody mistakes MRR for guaranteed revenue.
 * The price is the one the subscriber is on (last planHistory entry), not today's list price.
 *
 * Promotions are two products: «Haster» (Stripe, UrgentPurchase) and «Fremheving» (Vipps,
 * PromotionPurchase). `promotions` is their total, with each on its own under `urgent` and
 * `vipps`. A Vipps promotion counts once captured (`paid`); the mode filter applies to it
 * (vippsMode), so Vipps test payments are not live revenue. A Vipps promotion is never refunded:
 * one that is not used is only cancelled at Vipps before any money is taken.
 *
 * Plans paid with Vipps (VippsSubscription, active or canceling) count in MRR, subscribers and
 * packages like the card ones, at the price fixed in their agreement; `subscriptionsByProvider`
 * splits them, and `vippsSubscriptions.revenueThisMonthNok` is the monthly charges Vipps took
 * this calendar month. The mode filter applies to them as vippsMode.
 */

const BILLING = ['active', 'past_due', 'canceling'];
const PAID_URGENT = ['paid', 'consumed', 'refunding', 'refunded'];

const monthStart = (now) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

/** GET /api/admin/finance/kpis?mode=live|test|all */
exports.getFinanceKpis = async (req, res) => {
  try {
    const mode = req.query.mode || 'live';
    if (!['all', 'test', 'live'].includes(mode))
      return res.status(400).json({ success: false, message: 'Ugyldig Stripe-modus.' });
    const now = new Date();
    const since = monthStart(now);
    const modeMatch = mode === 'all' ? {} : { stripeMode: mode };

    const [
      subs,
      plans,
      current,
      applicationsThisMonth,
      urgent,
      activePromotions,
      safePayRefunds,
      urgentRefunds,
      privateUsers,
      vipps,
      vippsActive,
      vippsSubs,
      vippsCharges,
    ] = await Promise.all([
      SubscriptionV2.find({ ...modeMatch, status: { $in: BILLING } })
        .select('planId planType status planHistory')
        .lean(),
      SubscriptionPlan.find({}).select('name type price').lean(),
      SubscriptionUsagePeriod.aggregate([
        { $match: { billingPeriodStart: { $lte: now }, billingPeriodEnd: { $gt: now } } },
        {
          $group: {
            _id: null,
            included: { $sum: '$consumedIncludedContacts' },
            extra: { $sum: '$consumedExtraContacts' },
          },
        },
      ]),
      JobRequest.countDocuments({ createdAt: { $gte: since } }),
      // Mode-filtered like the subscriptions: test Haster payments showed under "Live".
      UrgentPurchase.aggregate([
        { $match: { status: { $in: PAID_URGENT }, paidAt: { $gte: since }, ...modeMatch } },
        { $group: { _id: null, count: { $sum: 1 }, amountMinor: { $sum: '$amountMinor' } } },
      ]),
      Service.countDocuments({ urgent: true, urgentUntil: { $gt: now } }),
      // Every SafePay refund Stripe confirmed (start deadline, dispute, duplicate payment) is a
      // succeeded refund operation. The Payment fields used before were written by the start-
      // deadline refund only, so dispute refunds were missing from the total.
      StripeFinancialOperation.aggregate([
        {
          $match: {
            type: 'refund',
            status: 'succeeded',
            completedAt: { $gte: since },
            ...modeMatch,
          },
        },
        { $group: { _id: null, count: { $sum: 1 }, amountMinor: { $sum: '$amount' } } },
      ]),
      UrgentPurchase.aggregate([
        { $match: { status: 'refunded', refundedAt: { $gte: since }, ...modeMatch } },
        { $group: { _id: null, count: { $sum: 1 }, amountMinor: { $sum: '$amountMinor' } } },
      ]),
      User.countDocuments({ planType: 'private', isDeleted: { $ne: true } }),
      PromotionPurchase.aggregate([
        {
          $match: {
            status: 'paid',
            paidAt: { $gte: since },
            // Vipps purchases carry vippsMode, Stripe ones (since 2026-12-07) stripeMode.
            ...(mode === 'all' ? {} : { $or: [{ vippsMode: mode }, { stripeMode: mode }] }),
          },
        },
        { $group: { _id: null, count: { $sum: 1 }, amountMinor: { $sum: '$amountMinor' } } },
      ]),
      Service.countDocuments({ promoted: true, promotedUntil: { $gt: now } }),
      VippsSubscription.find({
        open: true,
        status: { $in: ['active', 'canceling'] },
        ...(mode === 'all' ? {} : { vippsMode: mode }),
      })
        .select('planId planType status priceMinor')
        .lean(),
      VippsSubscription.aggregate([
        { $match: mode === 'all' ? {} : { vippsMode: mode } },
        { $unwind: '$periods' },
        { $match: { 'periods.paidAt': { $gte: since } } },
        {
          $group: { _id: null, count: { $sum: 1 }, amountMinor: { $sum: '$periods.amountMinor' } },
        },
      ]),
    ]);

    const planById = new Map(plans.map((p) => [String(p._id), p]));
    const perPlan = new Map();
    const byStatus = { active: 0, past_due: 0, canceling: 0 };
    let mrr = 0;
    let vippsMrr = 0;
    const all = [...subs, ...vippsSubs.map((v) => ({ ...v, vipps: true }))];
    for (const sub of all) {
      const plan = planById.get(String(sub.planId));
      const last = sub.planHistory?.[sub.planHistory.length - 1];
      const price = sub.vipps
        ? sub.priceMinor / 100
        : Number(last?.planPrice ?? plan?.price ?? 0) || 0;
      if (sub.vipps) vippsMrr += price;
      mrr += price;
      byStatus[sub.status] += 1;
      const key = String(sub.planId);
      const row = perPlan.get(key) || {
        planId: key,
        name: plan?.name || 'Ukjent plan',
        type: plan?.type || sub.planType,
        price: plan?.price ?? price,
        subscribers: 0,
        mrr: 0,
      };
      row.subscribers += 1;
      row.mrr += price;
      perPlan.set(key, row);
    }

    // Private users without a paid plan are on the free Standard tier.
    const paidPrivate = all.filter((s) => s.planType === 'private').length;
    const freePlan = plans.find((p) => p.type === 'private' && Number(p.price) === 0);
    const packages = [...perPlan.values()].sort((a, b) =>
      a.type === b.type ? a.price - b.price : a.type === 'private' ? -1 : 1
    );
    if (freePlan)
      packages.unshift({
        planId: String(freePlan._id),
        name: freePlan.name,
        type: 'private',
        price: 0,
        // Counted across modes: the free tier has no Stripe subscription.
        subscribers: Math.max(0, privateUsers - paidPrivate),
        mrr: 0,
        free: true,
      });

    const paidContacts = (current[0]?.included || 0) + (current[0]?.extra || 0);
    return res.json({
      success: true,
      data: {
        mode,
        mrr,
        subscribers: all.length,
        byStatus,
        subscriptionsByProvider: {
          stripe: { subscribers: subs.length, mrr: mrr - vippsMrr },
          vipps: { subscribers: vippsSubs.length, mrr: vippsMrr },
        },
        vippsSubscriptions: {
          subscribers: vippsSubs.length,
          mrr: vippsMrr,
          paymentsThisMonth: vippsCharges[0]?.count || 0,
          revenueThisMonthNok: (vippsCharges[0]?.amountMinor || 0) / 100,
        },
        packages,
        contacts: {
          // Contacts used in the periods running now (included + purchased).
          paid: paidContacts,
          includedUsed: current[0]?.included || 0,
          extraUsed: current[0]?.extra || 0,
          // Applications sent this calendar month; free ones are those not charged (approx.:
          // paid periods do not always start on the 1st).
          applicationsThisMonth,
          freeApprox: Math.max(0, applicationsThisMonth - paidContacts),
        },
        promotions: {
          boughtThisMonth: (urgent[0]?.count || 0) + (vipps[0]?.count || 0),
          revenueThisMonthNok: ((urgent[0]?.amountMinor || 0) + (vipps[0]?.amountMinor || 0)) / 100,
          activeNow: activePromotions + vippsActive,
          urgent: {
            boughtThisMonth: urgent[0]?.count || 0,
            revenueThisMonthNok: (urgent[0]?.amountMinor || 0) / 100,
            activeNow: activePromotions,
          },
          vipps: {
            boughtThisMonth: vipps[0]?.count || 0,
            revenueThisMonthNok: (vipps[0]?.amountMinor || 0) / 100,
            activeNow: vippsActive,
          },
        },
        refunds: {
          safePayCount: safePayRefunds[0]?.count || 0,
          safePayNok: (safePayRefunds[0]?.amountMinor || 0) / 100,
          promotionCount: urgentRefunds[0]?.count || 0,
          promotionNok: (urgentRefunds[0]?.amountMinor || 0) / 100,
          totalNok:
            ((safePayRefunds[0]?.amountMinor || 0) + (urgentRefunds[0]?.amountMinor || 0)) / 100,
        },
      },
    });
  } catch (error) {
    console.error('Admin finance KPIs failed:', error.message);
    return res.status(500).json({ success: false, message: 'Kunne ikke hente nøkkeltall.' });
  }
};
