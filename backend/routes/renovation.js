const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const express = require('express');
const { ipKeyGenerator } = require('express-rate-limit');
const { makeLimiter } = require('../middleware/rateLimiter');
const { authenticate } = require('../middleware/auth');
const { parseObjectId, parsePagination } = require('../utils/pagination');
const RenovationPlan = require('../models/RenovationPlan');
const Service = require('../models/Service');
const JobRequest = require('../models/JobRequest');
const Chat = require('../models/ChatMessage');
const {
  parsePlan,
  estimate,
  catalogue,
  AREA_KEYS,
  QUALITIES,
  HOME_TYPES,
} = require('../services/renovation/estimate');
const { estimateProject, yearBuiltOf } = require('../services/renovation/project');
const {
  hasBusinessPlan,
  acceptOffer,
  offerExpired,
  OfferError,
} = require('../services/renovation/offers');
const contracts = require('../services/renovation/contract');
const finn = require('../services/renovation/finn');
const bankidSigning = require('../services/renovation/bankidSigning');
const RenovationContract = require('../models/RenovationContract');
const { renderContractPdf } = require('../services/renovation/contractPdf');

/**
 * Renovation planner ("Oppussingskalkulator"). The calculator is public: people use it before
 * they have an account, and it is pure arithmetic over the pricing config, so the limit is only
 * against abuse. Saved plans belong to a signed-in user; a shared plan is readable by anyone
 * with its link. Reading facts from a listing is AI and lives in routes/ai.js.
 */
const router = express.Router();

const MAX_PLANS = 20;

const estimateLimiter = makeLimiter('renovation-estimate', {
  windowMs: 60 * 60 * 1000,
  max: 300,
  keyGenerator: (req) => ipKeyGenerator(req.ip),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'For mange forespørsler. Prøv igjen senere.' },
});

router.get('/catalogue', (req, res) => {
  // finnFetch: whether "Hent annonsen fra FINN" is offered (FINN_FETCH_ENABLED).
  res.json({ ...catalogue(), finnFetch: finn.enabled() });
});

// Reading FINN is per user and modest: a person plans a few homes, not hundreds.
const finnLimiter = makeLimiter('renovation-finn', {
  windowMs: 60 * 60 * 1000,
  max: 20,
  keyGenerator: (req) => String(req.user?._id || ipKeyGenerator(req.ip)),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'For mange FINN-oppslag. Prøv igjen senere, eller lim inn teksten selv.' },
});

/**
 * POST /api/renovation/finn { finn } — the text of one FINN listing (a FINN link or code), for
 * the AI to read like pasted text. Off unless FINN_FETCH_ENABLED=true (see services/renovation/finn).
 */
router.post('/finn', authenticate, finnLimiter, async (req, res, next) => {
  try {
    const code = finnCodeOf(req.body?.finn);
    if (!code) return res.status(400).json({ error: 'Lim inn en FINN-lenke eller FINN-kode.' });
    res.json(await finn.fetchListing(code));
  } catch (err) {
    if (err instanceof finn.FinnError) return res.status(err.status).json(err.body);
    next(err);
  }
});

router.post('/estimate', estimateLimiter, (req, res) => {
  const { error, plan } = parsePlan(req.body);
  if (error) return res.status(400).json({ error });
  return res.json(estimate(plan));
});

/** "12345678", "finnkode=12345678" or a FINN URL → the code; '' when there is none. */
const finnCodeOf = (value) => {
  if (typeof value !== 'string') return '';
  const match =
    value.match(/(?:finnkode=|\/)(\d{6,12})(?:\D|$)/) || value.match(/^\s*(\d{6,12})\s*$/);
  return match ? match[1] : '';
};

/** The saved-plan body: everything parsePlan checks, plus title, year, home type, notes, FINN code. */
function parseSavedPlan(body) {
  const { error, plan } = parsePlan(body);
  if (error) return { error };
  const notes = Array.isArray(body?.notes) ? body.notes : [];
  return {
    doc: {
      title:
        (typeof body?.title === 'string' && body.title.trim().slice(0, 120)) ||
        'Min oppussingsplan',
      plan,
      yearBuilt: yearBuiltOf(body?.facts?.yearBuilt),
      homeType: HOME_TYPES.includes(body?.facts?.homeType) ? body.facts.homeType : undefined,
      notes: notes
        .filter(
          (n) => n && AREA_KEYS.includes(n.area) && typeof n.text === 'string' && n.text.trim()
        )
        .slice(0, 8)
        .map((n) => ({ area: n.area, text: n.text.trim().slice(0, 160) })),
      finnCode: finnCodeOf(body?.finnCode) || undefined,
    },
  };
}

/**
 * A stored plan's estimate at today's rates. Stored plans are re-checked first: an area or
 * quality removed from the config since the plan was saved must not crash the page.
 */
const estimateSaved = (doc) => {
  const { error, plan } = parsePlan(doc.plan);
  return error ? null : estimate(plan);
};

const toClient = (doc, { withOwnerFields = true } = {}) => ({
  ...(withOwnerFields ? { _id: doc._id, shareId: doc.shareId || null } : {}),
  title: doc.title,
  plan: doc.plan,
  yearBuilt: doc.yearBuilt ?? null,
  homeType: doc.homeType || null,
  notes: doc.notes || [],
  finnCode: doc.finnCode || null,
  updatedAt: doc.updatedAt,
  estimate: estimateSaved(doc),
});

/** Owner-scoped lookup; a bad or foreign id is the same 404. */
const findMine = (req) => {
  const id = parseObjectId(req.params.id);
  return id ? RenovationPlan.findOne({ _id: id, user: req.user._id }) : null;
};

router.get('/plans', authenticate, async (req, res, next) => {
  try {
    const plans = await RenovationPlan.find({ user: req.user._id })
      .sort({ updatedAt: -1 })
      .limit(MAX_PLANS)
      .lean();
    res.json({
      plans: plans.map((p) => {
        const total = estimateSaved(p)?.total;
        return {
          _id: p._id,
          title: p.title,
          updatedAt: p.updatedAt,
          shareId: p.shareId || null,
          total: total ? { low: total.low, high: total.high } : null,
        };
      }),
    });
  } catch (err) {
    next(err);
  }
});

router.get('/plans/:id', authenticate, async (req, res, next) => {
  try {
    const plan = await findMine(req)?.lean();
    if (!plan) return res.status(404).json({ error: 'Fant ikke planen.' });
    res.json({ plan: toClient(plan) });
  } catch (err) {
    next(err);
  }
});

router.post('/plans', authenticate, async (req, res, next) => {
  try {
    const { error, doc } = parseSavedPlan(req.body);
    if (error) return res.status(400).json({ error });
    if ((await RenovationPlan.countDocuments({ user: req.user._id })) >= MAX_PLANS)
      return res
        .status(409)
        .json({ error: `Du kan ha maks ${MAX_PLANS} planer. Slett en gammel først.` });
    const plan = await RenovationPlan.create({ ...doc, user: req.user._id });
    res.status(201).json({ plan: toClient(plan.toObject()) });
  } catch (err) {
    next(err);
  }
});

router.put('/plans/:id', authenticate, async (req, res, next) => {
  try {
    const { error, doc } = parseSavedPlan(req.body);
    if (error) return res.status(400).json({ error });
    const id = parseObjectId(req.params.id);
    const plan =
      id &&
      (await RenovationPlan.findOneAndUpdate(
        { _id: id, user: req.user._id },
        { $set: doc, ...(doc.finnCode ? {} : { $unset: { finnCode: 1 } }) },
        { new: true, lean: true }
      ));
    if (!plan) return res.status(404).json({ error: 'Fant ikke planen.' });
    res.json({ plan: toClient(plan) });
  } catch (err) {
    next(err);
  }
});

router.delete('/plans/:id', authenticate, async (req, res, next) => {
  try {
    const id = parseObjectId(req.params.id);
    const result = id && (await RenovationPlan.deleteOne({ _id: id, user: req.user._id }));
    if (!result?.deletedCount) return res.status(404).json({ error: 'Fant ikke planen.' });
    res.json({ message: 'Planen er slettet.' });
  } catch (err) {
    next(err);
  }
});

/** Start sharing: one random, unguessable link per plan (the same link on every call). */
router.post('/plans/:id/share', authenticate, async (req, res, next) => {
  try {
    const plan = await findMine(req);
    if (!plan) return res.status(404).json({ error: 'Fant ikke planen.' });
    if (!plan.shareId) {
      plan.shareId = crypto.randomBytes(12).toString('base64url');
      await plan.save();
    }
    res.json({ shareId: plan.shareId });
  } catch (err) {
    next(err);
  }
});

/** Stop sharing: the old link stops working. */
router.delete('/plans/:id/share', authenticate, async (req, res, next) => {
  try {
    const id = parseObjectId(req.params.id);
    const plan =
      id &&
      (await RenovationPlan.findOneAndUpdate(
        { _id: id, user: req.user._id },
        { $unset: { shareId: 1 } },
        { new: true }
      ));
    if (!plan) return res.status(404).json({ error: 'Fant ikke planen.' });
    res.json({ shareId: null });
  } catch (err) {
    next(err);
  }
});

/** A shared plan, read-only. Never says whose plan it is. */
router.get('/shared/:shareId', estimateLimiter, async (req, res, next) => {
  try {
    const { shareId } = req.params;
    if (!/^[A-Za-z0-9_-]{16}$/.test(shareId))
      return res.status(404).json({ error: 'Fant ikke planen.' });
    const plan = await RenovationPlan.findOne({ shareId }).lean();
    if (!plan) return res.status(404).json({ error: 'Fant ikke planen.' });
    res.json({ plan: toClient(plan, { withOwnerFields: false }) });
  } catch (err) {
    next(err);
  }
});

/**
 * Who sees which renovation projects on the "Oppussing" page: admins and businesses with an
 * active paid business subscription see every open project; everyone else only their own.
 * A subscription that cannot be verified right now (Stripe down) counts as none.
 */
const seesAllProjects = async (user) => user.role === 'superAdmin' || hasBusinessPlan(user._id);

const WHOLE_KRONER = /^\d{1,9}$/;

/** Filters from the query string, each checked against an allowlist; { error } on a bad one. */
function projectFilters(query) {
  const filter = {};
  const { county, area, quality, budgetMin, budgetMax } = query;
  if (county !== undefined) {
    if (typeof county !== 'string' || !/^\d{2}$/.test(county)) return { error: 'Ugyldig fylke.' };
    filter.countyCode = county;
  }
  if (area !== undefined) {
    if (!AREA_KEYS.includes(area)) return { error: 'Ukjent område.' };
    filter['renovation.plan.areas.key'] = area;
  }
  if (quality !== undefined) {
    if (!QUALITIES.includes(quality)) return { error: 'Ugyldig kvalitet.' };
    filter['renovation.plan.quality'] = quality;
  }
  const budget = {};
  for (const [value, op] of [
    [budgetMin, '$gte'],
    [budgetMax, '$lte'],
  ]) {
    if (value === undefined || value === '') continue;
    if (typeof value !== 'string' || !WHOLE_KRONER.test(value))
      return { error: 'Ugyldig budsjett.' };
    budget[op] = Number(value);
  }
  if (Object.keys(budget).length) filter['renovation.plan.budget'] = budget;
  return { filter };
}

/** A project card: never the street address, coordinates or contact details. */
function toProject(service) {
  const { plan, yearBuilt, homeType } = service.renovation;
  const priced = estimateProject(service.renovation);
  return {
    _id: service._id,
    title: service.title,
    status: service.status,
    createdAt: service.createdAt,
    images: (service.images || []).slice(0, 6),
    place: {
      city: service.location?.city || null,
      countyCode: service.countyCode || null,
      municipalityCode: service.municipalityCode || null,
    },
    home: { ...plan.facts, yearBuilt: yearBuilt ?? null, homeType: homeType || null },
    quality: plan.quality,
    budget: plan.budget ?? null,
    areas: (priced?.areas || plan.areas).map((a) => ({
      key: a.key,
      label: a.label || null,
      scope: a.scope,
      quality: a.quality,
      low: a.low ?? null,
      high: a.high ?? null,
    })),
    estimate: priced
      ? { low: priced.total.low, high: priced.total.high, weeks: priced.total.weeks }
      : null,
    // An offer was accepted: the project takes no more offers.
    taken: Boolean(service.renovation.acceptedRequestId),
  };
}

/** Live offers per project (sent, not withdrawn), for the owner's own cards. */
async function offerCounts(serviceIds) {
  if (!serviceIds.length) return new Map();
  const rows = await JobRequest.aggregate([
    {
      $match: {
        serviceId: { $in: serviceIds },
        offer: { $exists: true },
        withdrawnAt: null,
        status: { $in: ['pending', 'accepted'] },
      },
    },
    { $group: { _id: '$serviceId', n: { $sum: 1 } } },
  ]);
  return new Map(rows.map((r) => [String(r._id), r.n]));
}

/**
 * GET /api/renovation/projects — the "Oppussing" page: renovation projects posted from the
 * planner. Query: county (2 digits), area, quality, budgetMin, budgetMax, mine=1, page, limit.
 */
router.get('/projects', authenticate, async (req, res, next) => {
  try {
    const { error, filter } = projectFilters(req.query);
    if (error) return res.status(400).json({ error });
    const all = req.query.mine !== '1' && (await seesAllProjects(req.user));
    const query = {
      ...filter,
      'renovation.plan': { $exists: true },
      // Businesses see open projects nobody has taken yet; owners see all of theirs.
      ...(all
        ? { status: 'open', 'renovation.acceptedRequestId': null }
        : { userId: req.user._id }),
    };
    const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 12, maxLimit: 48 });
    const [services, total] = await Promise.all([
      Service.find(query)
        .select(
          'title status createdAt images location.city countyCode municipalityCode renovation'
        )
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Service.countDocuments(query),
    ]);
    const counts = all ? null : await offerCounts(services.map((s) => s._id));
    res.json({
      access: all ? 'all' : 'own',
      projects: services.map((s) => ({
        ...toProject(s),
        ...(counts && { offers: counts.get(String(s._id)) || 0 }),
      })),
      page,
      limit,
      total,
    });
  } catch (err) {
    next(err);
  }
});

// ponytail: one page of offers per project; a renovation job rarely gets near it. Page it if so.
const MAX_OFFERS = 100;

/**
 * GET /api/renovation/projects/:id/offers — the customer's offers side by side, next to their
 * budget and Jobblo's estimate (renovation PDF section 10). Only the project's owner (or an admin).
 */
router.get('/projects/:id/offers', authenticate, async (req, res, next) => {
  try {
    const id = parseObjectId(req.params.id);
    const service =
      id &&
      (await Service.findOne({
        _id: id,
        'renovation.plan': { $exists: true },
        ...(req.user.role === 'superAdmin' ? {} : { userId: req.user._id }),
      })
        .select(
          'userId title status createdAt images location.city countyCode municipalityCode renovation'
        )
        .lean());
    if (!service) return res.status(404).json({ error: 'Fant ikke prosjektet.' });

    const requests = await JobRequest.find({
      serviceId: service._id,
      offer: { $exists: true },
      withdrawnAt: null,
    })
      .sort({ 'offer.price': 1, createdAt: 1 })
      .limit(MAX_OFFERS)
      .populate('customerId', 'name lastName companyName avatarUrl')
      .lean();
    const businessIds = requests.map((r) => r.customerId?._id).filter(Boolean);
    const chats = await Chat.find({
      serviceId: service._id,
      $or: [
        { clientId: { $in: businessIds }, providerId: service.userId },
        { clientId: service.userId, providerId: { $in: businessIds } },
      ],
    })
      .select('_id clientId providerId')
      .lean();
    const chatWith = (userId) =>
      chats.find((c) => [String(c.clientId), String(c.providerId)].includes(String(userId)))?._id ||
      null;

    res.json({
      project: toProject(service),
      acceptedRequestId: service.renovation.acceptedRequestId || null,
      offers: requests.map((r) => {
        const business = r.customerId || {};
        return {
          _id: r._id,
          status: r.status,
          createdAt: r.createdAt,
          message: r.message || null,
          offer: r.offer,
          expired: offerExpired(r.offer),
          business: {
            _id: business._id || null,
            name:
              business.companyName ||
              [business.name, business.lastName].filter(Boolean).join(' ') ||
              'Bedrift',
            avatarUrl: business.avatarUrl || null,
          },
          chatId: chatWith(business._id),
        };
      }),
    });
  } catch (err) {
    next(err);
  }
});

/** POST /api/renovation/offers/:requestId/accept — the customer picks one offer. */
router.post('/offers/:requestId/accept', authenticate, async (req, res, next) => {
  try {
    const result = await acceptOffer({ requestId: req.params.requestId, ownerId: req.user._id });
    res.json({ requestId: result.request._id, chatId: result.chatId, declined: result.declined });
  } catch (err) {
    if (err instanceof OfferError) return res.status(err.status).json(err.body);
    next(err);
  }
});

/** A ContractError becomes its status and body; anything else goes to the error handler. */
const contractRoute = (handler) => async (req, res, next) => {
  try {
    await handler(req, res);
  } catch (err) {
    if (err instanceof contracts.ContractError) return res.status(err.status).json(err.body);
    next(err);
  }
};

/**
 * The contract for a project with an accepted offer (renovation PDF section 11), for its two
 * parties only. GET reads it, PATCH (customer, before anyone signs) sets payment terms and
 * dates, POST .../sign signs the version read, GET .../pdf downloads it.
 */
router.get(
  '/projects/:id/contract',
  authenticate,
  contractRoute(async (req, res) => {
    const { contract, role } = await contracts.contractFor(req.params.id, req.user);
    res.json({ contract: await contracts.clientView(contract, role) });
  })
);

router.patch(
  '/projects/:id/contract',
  authenticate,
  contractRoute(async (req, res) => {
    const contract = await contracts.updateTerms({
      serviceId: req.params.id,
      user: req.user,
      body: req.body,
    });
    res.json({ contract });
  })
);

router.post(
  '/projects/:id/contract/sign',
  authenticate,
  contractRoute(async (req, res) => {
    if (req.body?.accept !== true)
      return res.status(400).json({ error: 'Bekreft at du har lest og godtar avtalen.' });
    const contract = await contracts.signContract({
      serviceId: req.params.id,
      user: req.user,
      version: req.body.version,
      earlyStart: req.body.earlyStart,
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });
    res.json({ contract });
  })
);

// Signed with BankID: Idura's signed PDF (PAdES-LTA). Otherwise rendered from the stored terms.
const sendPdf = async (res, contract, disposition) => {
  const signed =
    contract.bankid?.status === 'closed'
      ? (await RenovationContract.findById(contract._id).select('+signedPdf').lean())?.signedPdf
      : null;
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `${disposition}; filename="jobblo-avtale-${contract._id}.pdf"`,
    'Cache-Control': 'private, no-store',
  });
  res.send(signed ? Buffer.from(signed.buffer || signed) : renderContractPdf(contract.toObject()));
};

/**
 * Signing with BankID (Idura Signatures), when it is on. POST .../bankid gives this party its
 * signing link (same consent rules as the in-app signature); .../bankid/refresh reads the order
 * when a signer comes back; .../bankid/cancel lets the customer stop it to change the terms.
 */
router.post(
  '/projects/:id/contract/bankid',
  authenticate,
  contractRoute(async (req, res) => {
    if (req.body?.accept !== true)
      return res.status(400).json({ error: 'Bekreft at du har lest og godtar avtalen.' });
    const { href } = await bankidSigning.startSigning({
      serviceId: req.params.id,
      user: req.user,
      version: req.body.version,
      earlyStart: req.body.earlyStart,
    });
    res.json({ href });
  })
);

router.post(
  '/projects/:id/contract/bankid/refresh',
  authenticate,
  contractRoute(async (req, res) => {
    const { contract, role } = await contracts.contractFor(req.params.id, req.user);
    try {
      await bankidSigning.syncSigning(contract._id);
    } catch (err) {
      // Idura down: show what is known; the next visit or webhook reads it again.
      console.error('[renovation] BankID refresh failed:', err.message);
    }
    const fresh = await contracts.contractFor(req.params.id, req.user);
    res.json({ contract: await contracts.clientView(fresh.contract, role) });
  })
);

router.post(
  '/projects/:id/contract/bankid/cancel',
  authenticate,
  contractRoute(async (req, res) => {
    await bankidSigning.cancelSigning({ serviceId: req.params.id, user: req.user });
    const { contract, role } = await contracts.contractFor(req.params.id, req.user);
    res.json({ contract: await contracts.clientView(contract, role) });
  })
);

/**
 * The customer ends the contract before any order holds the project: `reason` 'withdrawal'
 * (angrerett, within 14 days of signing) or 'cancellation' (avbestilling), with an optional
 * note. The project closes; the business is told. 409 CONTRACT_HAS_ORDER while an order is live.
 */
router.post(
  '/projects/:id/contract/cancel',
  authenticate,
  contractRoute(async (req, res) => {
    const contract = await contracts.cancelContract({
      serviceId: req.params.id,
      user: req.user,
      reason: req.body?.reason,
      note: req.body?.note,
    });
    res.json({ contract: await contracts.clientView(contract, 'customer') });
  })
);

router.get(
  '/projects/:id/contract/pdf',
  authenticate,
  contractRoute(async (req, res) => {
    const { contract } = await contracts.contractFor(req.params.id, req.user);
    await sendPdf(res, contract, 'attachment');
  })
);

// The app opens the PDF in the browser, which has no login: a link valid for 5 minutes, for this
// user and contract. Its key is derived from JWT_SECRET for this purpose only, so the token can
// never pass as an access token (and an access token never opens a PDF here).
const PDF_LINK_TTL_S = 5 * 60;
const pdfLinkKey = () => {
  // Never derive a key from a missing secret: that key would be public.
  if (!process.env.JWT_SECRET)
    throw new contracts.ContractError(503, 'Nedlasting er ikke tilgjengelig akkurat nå.');
  return crypto
    .createHash('sha256')
    .update(`${process.env.JWT_SECRET}:renovation-contract-pdf`)
    .digest();
};

router.post(
  '/projects/:id/contract/pdf-link',
  authenticate,
  contractRoute(async (req, res) => {
    const { contract } = await contracts.contractFor(req.params.id, req.user);
    const token = jwt.sign(
      { sub: String(req.user._id), cid: String(contract.serviceId), purpose: 'contract_pdf' },
      pdfLinkKey(),
      { expiresIn: PDF_LINK_TTL_S }
    );
    res.json({ path: `/api/renovation/contract-pdf/${token}`, expiresIn: PDF_LINK_TTL_S });
  })
);

router.get(
  '/contract-pdf/:token',
  contractRoute(async (req, res) => {
    let claims;
    try {
      claims = jwt.verify(req.params.token, pdfLinkKey());
    } catch {
      return res.status(401).json({ error: 'Lenken har utløpt. Åpne avtalen på nytt.' });
    }
    if (claims.purpose !== 'contract_pdf')
      return res.status(401).json({ error: 'Lenken har utløpt. Åpne avtalen på nytt.' });
    // Re-checked now: a party removed since the link was made gets nothing.
    const { contract } = await contracts.contractFor(claims.cid, { _id: claims.sub, role: 'user' });
    await sendPdf(res, contract, 'inline');
  })
);

module.exports = router;
module.exports.finnCodeOf = finnCodeOf;
