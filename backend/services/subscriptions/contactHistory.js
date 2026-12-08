const SubscriptionUsagePeriod = require('../../models/SubscriptionUsagePeriod');
const ExtraContactPurchase = require('../../models/ExtraContactPurchase');
const JobRequest = require('../../models/JobRequest');

/**
 * One user's contacts: periods (included and purchased balance), application history and
 * extra-contact purchases. Read by the admin "Kontakter" page and by the user's own
 * "Kontakter" settings page.
 *
 * A contact is used when a job application is sent (v2Entitlements.consumeApplicationContact):
 * the usage period records `job-request:<id>` as consumed (or released). A free application
 * (private user on a small job, or entitlements off) is recorded nowhere, and applying again
 * to the same job reuses the earlier contact, so it is recorded nowhere either.
 */

const opJobRequestId = (operationId) => String(operationId || '').replace(/^job-request:/, '');

const charged = (period) =>
  (period.contactOperations || []).filter((op) => op.status === 'consumed').length;
const touched = (period) => (period.contactOperations || []).length;

function periodView(period, applications = 0) {
  const includedUsed = period.consumedIncludedContacts || 0;
  return {
    id: String(period._id),
    periodType: period.periodType,
    start: period.billingPeriodStart,
    end: period.billingPeriodEnd,
    plan: period.planId ? { name: period.planId.name, type: period.planId.type } : null,
    included: period.includedContacts || 0,
    includedUsed,
    includedLeft: Math.max(0, (period.includedContacts || 0) - includedUsed),
    extraPurchased: period.purchasedExtraContacts || 0,
    extraUsed: period.consumedExtraContacts || 0,
    charged: charged(period),
    // Applications this period that never touched the quota (exempt, reused or entitlements off).
    free: Math.max(0, applications - touched(period)),
  };
}

/** How each application was paid for: included | extra | released | reused | free. */
function contactKinds(requests, periods, purchases) {
  const opStatus = new Map();
  for (const p of periods)
    for (const op of p.contactOperations || [])
      opStatus.set(opJobRequestId(op.operationId), op.status);
  const viaExtra = new Set(
    purchases
      .flatMap((p) => [...(p.jobRequestIds || []), ...(p.jobRequestId ? [p.jobRequestId] : [])])
      .map(String)
  );
  const kindOf = (id) =>
    viaExtra.has(id)
      ? 'extra'
      : opStatus.get(id) === 'consumed'
        ? 'included'
        : opStatus.get(id) === 'released'
          ? 'released'
          : null;

  // Oldest first, so an application can see whether an earlier one paid for the same job.
  const paidJobs = new Set();
  const kinds = new Map();
  for (const r of [...requests].sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))) {
    const id = String(r._id);
    const job = r.serviceId ? String(r.serviceId._id ?? r.serviceId) : null;
    const kind = kindOf(id);
    if (kind === 'extra' || kind === 'included') {
      if (job) paidJobs.add(job);
      kinds.set(id, kind);
    } else {
      kinds.set(id, kind || (job && paidJobs.has(job) ? 'reused' : 'free'));
    }
  }
  return kinds;
}

/** The user's contacts, newest first. Applications are capped at 100, periods at 12. */
async function userContactHistory(userId) {
  const [periods, requests, purchases] = await Promise.all([
    SubscriptionUsagePeriod.find({ userId })
      .sort({ billingPeriodStart: -1 })
      .limit(12)
      .populate({ path: 'planId', select: 'name type' })
      .lean(),
    JobRequest.find({ customerId: userId })
      .sort({ createdAt: -1 })
      .limit(100)
      .populate({ path: 'serviceId', select: 'title price paymentType' })
      .select('serviceId status createdAt')
      .lean(),
    ExtraContactPurchase.find({ userId })
      .sort({ createdAt: -1 })
      .limit(50)
      .populate({ path: 'serviceId', select: 'title' })
      .lean(),
  ]);

  // Applications per period, counted in the database (the history below is capped at 100).
  const counts = new Map(
    await Promise.all(
      periods.map(async (p) => [
        String(p._id),
        await JobRequest.countDocuments({
          customerId: userId,
          createdAt: { $gte: p.billingPeriodStart, $lt: p.billingPeriodEnd },
        }),
      ])
    )
  );
  const kinds = contactKinds(requests, periods, purchases);

  return {
    periods: periods.map((p) => periodView(p, counts.get(String(p._id)) || 0)),
    history: requests.map((r) => ({
      id: String(r._id),
      createdAt: r.createdAt,
      status: r.status,
      job: r.serviceId
        ? {
            id: String(r.serviceId._id),
            title: r.serviceId.title || '',
            price: r.serviceId.price ?? null,
            paymentType: r.serviceId.paymentType || '',
          }
        : null,
      contact: kinds.get(String(r._id)),
    })),
    purchases: purchases.map((p) => ({
      id: String(p._id),
      createdAt: p.createdAt,
      status: p.status,
      amountNok: (p.amountMinor || 0) / 100,
      // Records from before the balance hold one contact.
      quantity: p.quantity ?? 1,
      consumedCount: p.consumedCount ?? (p.status === 'consumed' ? 1 : 0),
      stripeMode: p.stripeMode,
      job: p.serviceId ? { id: String(p.serviceId._id), title: p.serviceId.title || '' } : null,
      paidAt: p.paidAt || null,
      consumedAt: p.consumedAt || null,
      // The applications that used its contacts (old records: the one jobRequestId).
      jobRequestIds: (p.jobRequestIds?.length
        ? p.jobRequestIds
        : p.jobRequestId
          ? [p.jobRequestId]
          : []
      ).map(String),
    })),
  };
}

module.exports = { userContactHistory, periodView, contactKinds, opJobRequestId };
