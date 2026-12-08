const Service = require('../../models/Service');
const JobRequest = require('../../models/JobRequest');
const RenovationPlan = require('../../models/RenovationPlan');
const RenovationContract = require('../../models/RenovationContract');
const Order = require('../../models/Order');
const { estimateProject } = require('../../services/renovation/project');
const { clausesOf } = require('../../services/renovation/contractClauses');
const { offerExpired } = require('../../services/renovation/offers');
const {
  cancelContract,
  cancelBankidByAdmin,
  ContractError,
} = require('../../services/renovation/contract');
const { logActivity } = require('../../services/admin/activityService');
const {
  sendSuccess,
  sendError,
  asyncHandler,
  buildPagination,
} = require('../../utils/apiResponse');
const { parsePagination, parseObjectId } = require('../../utils/pagination');

/**
 * Super admin: the renovation flow (renovation PDF sections 1–11) end to end. Each
 * project's stage, its offers, the contract (terms, signatures, BankID), the SafePay order and a
 * timeline. Admins see everything, including the address and the signature audit (IP, browser).
 * Two actions, both logged: cancel the contract, and stop a stuck BankID signing.
 */

const LIVE_ORDER = ['awaiting_payment', 'paid', 'in_progress', 'ready_for_review', 'disputed'];
const STAGES = [
  'posted',
  'offers',
  'accepted',
  'contract_signed',
  'payment',
  'in_progress',
  'completed',
  'cancelled',
];

/** Where a project is in the flow, from the job, its offers, contract and latest order. */
function stageOf({ service, offerCount, contract, order }) {
  if (order?.status === 'completed') return 'completed';
  // A direct-payment order sits at `accepted` for the whole job: it was never counted, so the
  // project stayed at «contract_signed».
  if (['paid', 'accepted', 'in_progress', 'ready_for_review', 'disputed'].includes(order?.status))
    return 'in_progress';
  if (order?.status === 'awaiting_payment') return 'payment';
  // The latest order ended without the work: the project ends with it (it read as signed).
  if (['cancelled', 'declined'].includes(order?.status)) return 'cancelled';
  if (contract?.status === 'cancelled') return 'cancelled';
  if (['cancelled', 'expired', 'closed'].includes(service.status)) return 'cancelled';
  if (contract?.status === 'signed') return 'contract_signed';
  if (service.renovation?.acceptedRequestId) return 'accepted';
  if (offerCount > 0) return 'offers';
  return 'posted';
}

const person = (u) =>
  u ? { _id: u._id, name: [u.name, u.lastName].filter(Boolean).join(' '), email: u.email } : null;

/** Offers, contracts and latest orders for these projects, keyed by project id. */
async function related(serviceIds) {
  const [offerRows, contracts, orders] = await Promise.all([
    JobRequest.aggregate([
      { $match: { serviceId: { $in: serviceIds }, offer: { $exists: true } } },
      {
        $group: {
          _id: '$serviceId',
          total: { $sum: 1 },
          live: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $in: ['$status', ['pending', 'accepted']] },
                    { $eq: [{ $ifNull: ['$withdrawnAt', null] }, null] },
                  ],
                },
                1,
                0,
              ],
            },
          },
        },
      },
    ]),
    RenovationContract.find({ serviceId: { $in: serviceIds } })
      .select(
        'serviceId status bankid.status signatures.customer.signedAt signatures.business.signedAt terms.paymentTerms terms.price'
      )
      .lean(),
    Order.find({ serviceId: { $in: serviceIds } })
      .select('serviceId status agreedPrice paymentStatus createdAt')
      .sort({ createdAt: -1 })
      .lean(),
  ]);
  const by = (rows, key = 'serviceId') => {
    const map = new Map();
    for (const row of rows) if (!map.has(String(row[key]))) map.set(String(row[key]), row);
    return map;
  };
  return { offers: by(offerRows, '_id'), contracts: by(contracts), orders: by(orders) };
}

// ── Summary ──────────────────────────────────────────────────────────────────
const getSummary = asyncHandler(async (req, res) => {
  const projectFilter = { 'renovation.plan': { $exists: true } };
  const projectIds = (await Service.find(projectFilter).select('_id').lean()).map((s) => s._id);
  const [plans, projects, taken, offers, acceptedOffers, contracts, orders] = await Promise.all([
    RenovationPlan.countDocuments(),
    Service.countDocuments(projectFilter),
    Service.countDocuments({ ...projectFilter, 'renovation.acceptedRequestId': { $ne: null } }),
    JobRequest.countDocuments({ serviceId: { $in: projectIds }, offer: { $exists: true } }),
    JobRequest.countDocuments({
      serviceId: { $in: projectIds },
      offer: { $exists: true },
      status: 'accepted',
    }),
    RenovationContract.aggregate([
      {
        $group: {
          _id: null,
          draft: { $sum: { $cond: [{ $eq: ['$status', 'draft'] }, 1, 0] } },
          signed: { $sum: { $cond: [{ $eq: ['$status', 'signed'] }, 1, 0] } },
          signedWithBankid: {
            $sum: { $cond: [{ $eq: ['$bankid.status', 'closed'] }, 1, 0] },
          },
          bankidOpen: {
            $sum: { $cond: [{ $in: ['$bankid.status', ['creating', 'open', 'closing']] }, 1, 0] },
          },
        },
      },
    ]),
    Order.countDocuments({
      serviceId: { $in: projectIds },
      status: { $in: [...LIVE_ORDER, 'completed'] },
    }),
  ]);
  const c = contracts[0] || {};
  return sendSuccess(res, {
    plans,
    projects,
    open: projects - taken,
    taken,
    offers,
    acceptedOffers,
    contractsDraft: c.draft || 0,
    contractsSigned: c.signed || 0,
    signedWithBankid: c.signedWithBankid || 0,
    bankidOpen: c.bankidOpen || 0,
    safepayOrders: orders,
  });
});

// ── Projects list ───────────────────────────────────────────────────────────
const getProjects = asyncHandler(async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query);
  const query = { 'renovation.plan': { $exists: true } };
  if (req.query.taken === 'true') query['renovation.acceptedRequestId'] = { $ne: null };
  if (req.query.taken === 'false') query['renovation.acceptedRequestId'] = null;
  if (typeof req.query.q === 'string' && req.query.q.trim()) {
    const escaped = req.query.q
      .trim()
      .slice(0, 80)
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    query.title = { $regex: escaped, $options: 'i' };
  }

  const [total, services] = await Promise.all([
    Service.countDocuments(query),
    Service.find(query)
      .select('title status createdAt location.city countyCode renovation userId price images')
      .populate('userId', 'name lastName email')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
  ]);
  const { offers, contracts, orders } = await related(services.map((s) => s._id));
  const projects = services.map((service) => {
    const id = String(service._id);
    const offerCount = offers.get(id)?.total || 0;
    const contract = contracts.get(id) || null;
    const order = orders.get(id) || null;
    const priced = estimateProject(service.renovation);
    return {
      _id: service._id,
      title: service.title,
      status: service.status,
      createdAt: service.createdAt,
      image: service.images?.[0] || null,
      city: service.location?.city || null,
      owner: person(service.userId),
      budget: service.renovation.plan.budget ?? null,
      estimate: priced ? { low: priced.total.low, high: priced.total.high } : null,
      offers: { total: offerCount, live: offers.get(id)?.live || 0 },
      contract: contract
        ? {
            status: contract.status,
            bankid: contract.bankid?.status || null,
            paymentTerms: contract.terms?.paymentTerms || null,
            price: contract.terms?.price ?? null,
            signedBy: ['customer', 'business'].filter((r) => contract.signatures?.[r]?.signedAt),
          }
        : null,
      order: order
        ? { _id: order._id, status: order.status, agreedPrice: order.agreedPrice }
        : null,
      stage: stageOf({ service, offerCount, contract, order }),
    };
  });
  const stage = STAGES.includes(req.query.stage) ? req.query.stage : null;
  return sendSuccess(
    res,
    // ponytail: the stage filter works on this page only (stage is derived, not stored). Store
    // it on the job if admins need to page through one stage across many projects.
    { projects: stage ? projects.filter((p) => p.stage === stage) : projects, stages: STAGES },
    'Oppussingsprosjekter hentet.',
    buildPagination(total, page, limit)
  );
});

// ── Project detail ──────────────────────────────────────────────────────────
const getProject = asyncHandler(async (req, res) => {
  const id = parseObjectId(req.params.id);
  if (!id) return sendError(res, 'Ugyldig prosjekt-ID.', 400);
  const service = await Service.findOne({ _id: id, 'renovation.plan': { $exists: true } })
    .populate('userId', 'name lastName email phone')
    .lean();
  if (!service) return sendError(res, 'Fant ikke prosjektet.', 404);

  const [requests, contract, orders] = await Promise.all([
    JobRequest.find({ serviceId: id })
      .populate('customerId', 'name lastName companyName email')
      .sort({ createdAt: 1 })
      .lean(),
    RenovationContract.findOne({ serviceId: id }).lean(),
    Order.find({ serviceId: id })
      .select('status paymentStatus agreedPrice createdAt updatedAt providerId')
      .sort({ createdAt: 1 })
      .lean(),
  ]);
  const priced = estimateProject(service.renovation);
  const offers = requests
    .filter((r) => r.offer)
    .map((r) => ({
      _id: r._id,
      business: {
        ...person(r.customerId),
        companyName: r.customerId?.companyName || null,
      },
      status: r.withdrawnAt ? 'withdrawn' : r.status,
      offer: r.offer,
      expired: offerExpired(r.offer),
      message: r.message || null,
      createdAt: r.createdAt,
      accepted: String(service.renovation.acceptedRequestId) === String(r._id),
    }));
  const order = orders.at(-1) || null;

  // The flow in time order.
  const events = [
    { at: service.createdAt, kind: 'posted', text: 'Prosjektet ble lagt ut' },
    ...offers.map((o) => ({
      at: o.createdAt,
      kind: 'offer',
      text: `Tilbud fra ${o.business.companyName || o.business.name}: ${o.offer.price} kr`,
    })),
    service.renovation.acceptedAt && {
      at: service.renovation.acceptedAt,
      kind: 'accepted',
      text: 'Kunden godtok et tilbud',
    },
    contract && { at: contract.createdAt, kind: 'contract', text: 'Avtalen ble laget' },
    contract?.bankid?.startedAt && {
      at: contract.bankid.startedAt,
      kind: 'bankid',
      text: `BankID-signering startet (${contract.bankid.status})`,
    },
    ...['customer', 'business']
      .map(
        (role) =>
          contract?.signatures?.[role]?.signedAt && {
            at: contract.signatures[role].signedAt,
            kind: 'signature',
            text: `${role === 'customer' ? 'Oppdragsgiver' : 'Oppdragstaker'} signerte (${contract.signatures[role].method})`,
          }
      )
      .filter(Boolean),
    contract?.signedAt && {
      at: contract.signedAt,
      kind: 'signed',
      text: 'Avtalen er signert av begge',
    },
    ...orders.map((o) => ({
      at: o.createdAt,
      kind: 'order',
      text: `SafePay-ordre ${o.status} (${o.agreedPrice} kr)`,
    })),
  ]
    .filter(Boolean)
    .sort((a, b) => new Date(a.at) - new Date(b.at));

  return sendSuccess(res, {
    project: {
      _id: service._id,
      title: service.title,
      status: service.status,
      createdAt: service.createdAt,
      images: service.images || [],
      owner: { ...person(service.userId), phone: service.userId?.phone || null },
      address: {
        street: service.location?.address || '',
        postalCode: service.location?.postalCode || '',
        city: service.location?.city || '',
      },
      plan: service.renovation.plan,
      yearBuilt: service.renovation.yearBuilt ?? null,
      homeType: service.renovation.homeType || null,
      estimate: priced
        ? {
            low: priced.total.low,
            high: priced.total.high,
            areas: priced.areas.map((a) => ({
              label: a.label,
              scope: a.scope,
              quality: a.quality,
              low: a.low,
              high: a.high,
            })),
          }
        : null,
      acceptedAt: service.renovation.acceptedAt || null,
    },
    stage: stageOf({ service, offerCount: offers.length, contract, order }),
    stages: STAGES,
    offers,
    contract: contract
      ? {
          _id: contract._id,
          status: contract.status,
          version: contract.version,
          createdAt: contract.createdAt,
          signedAt: contract.signedAt || null,
          documentHash: contract.documentHash || null,
          cancellation: contract.cancellation?.at ? contract.cancellation : null,
          terms: { ...contract.terms, clauses: clausesOf(contract.terms) },
          signatures: contract.signatures || {},
          bankid: contract.bankid
            ? {
                status: contract.bankid.status,
                orderId: contract.bankid.orderId || null,
                version: contract.bankid.version ?? null,
                startedAt: contract.bankid.startedAt || null,
                earlyStartRequested: Boolean(contract.bankid.earlyStartRequested),
                signedPdfSha256: contract.bankid.signedPdfSha256 || null,
              }
            : null,
        }
      : null,
    orders,
    events,
  });
});

// ── Actions ─────────────────────────────────────────────────────────────────
/** Runs one admin action on a project's contract: a ContractError becomes the admin shape. */
const contractAction = (run) =>
  asyncHandler(async (req, res) => {
    try {
      await run(req, res);
    } catch (err) {
      if (!(err instanceof ContractError)) throw err;
      return res.status(err.status).json({
        success: false,
        message: err.message,
        ...(err.body.code && { code: err.body.code }),
      });
    }
  });

const audit = (req, action, contract, description) =>
  logActivity({
    adminId: req.user._id,
    action,
    targetModel: 'RenovationContract',
    targetId: contract._id,
    description,
    metadata: { serviceId: String(contract.serviceId), note: req.body.note.trim() },
    ip: req.ip || 'unknown',
    userAgent: req.get('user-agent') || 'unknown',
  });

/** POST /projects/:id/contract/cancel { note }: the same rules as the customer's cancel. */
const cancelProjectContract = contractAction(async (req, res) => {
  const contract = await cancelContract({
    serviceId: req.params.id,
    note: req.body?.note,
    admin: req.user,
  });
  await audit(req, 'renovation.contract_cancel', contract, 'Kansellerte oppussingsavtale');
  return sendSuccess(
    res,
    {
      contract: { _id: contract._id, status: contract.status, cancellation: contract.cancellation },
    },
    'Avtalen er kansellert.'
  );
});

/** POST /projects/:id/bankid/cancel { note }: stop an open BankID signing so both can sign again. */
const cancelProjectBankid = contractAction(async (req, res) => {
  const contract = await cancelBankidByAdmin({ serviceId: req.params.id, note: req.body?.note });
  await audit(
    req,
    'renovation.bankid_cancel',
    contract,
    'Avbrøt BankID-signering av oppussingsavtale'
  );
  return sendSuccess(
    res,
    {
      contract: {
        _id: contract._id,
        status: contract.status,
        bankid: { status: contract.bankid?.status || null },
        signedBy: ['customer', 'business'].filter((r) => contract.signatures?.[r]?.signedAt),
      },
    },
    'BankID-signeringen er avbrutt.'
  );
});

module.exports = {
  getSummary,
  getProjects,
  getProject,
  cancelProjectContract,
  cancelProjectBankid,
  stageOf,
  STAGES,
};
