const crypto = require('crypto');
const mongoose = require('mongoose');
const RenovationContract = require('../../models/RenovationContract');
const Service = require('../../models/Service');
const JobRequest = require('../../models/JobRequest');
const User = require('../../models/User');
const Chat = require('../../models/ChatMessage');
const Order = require('../../models/Order');
const { acquireServiceContractLock } = require('../order/contractLock');
const { notify } = require('../notifications');
const { catalogue } = require('./estimate');
const { estimateProject } = require('./project');
const {
  buildClauses,
  clausesOf,
  payableKr,
  startsInsideWithdrawal,
  WITHDRAWAL_DAYS,
} = require('./contractClauses');
const idura = require('./idura');

// A BankID signature order in these states locks the terms (bankidSigning.js).
const BANKID_ACTIVE = ['creating', 'open', 'closing'];
// A BankID order still waiting for signatures: cancelling the contract cancels it at Idura.
const BANKID_OPEN = ['creating', 'open'];
// An order in these states holds the project: the contract cannot be cancelled under it. A
// completed order too: the work is done and paid, so there is nothing left to cancel.
const HOLDING_ORDER = [
  'awaiting_payment',
  'accepted',
  'paid',
  'in_progress',
  'ready_for_review',
  'disputed',
  'completed',
];
const CANCEL_REASONS = ['withdrawal', 'cancellation'];
const NOTE_MAX = 500;

/**
 * The contract from an accepted renovation offer (renovation PDF section 11): generated with
 * the parties, address, work, price, payment terms, dates and the clauses (contractClauses.js:
 * scope, price, payment, time, changes, delay, handover, defects, cancellation, withdrawal,
 * disputes); the customer may set payment terms and dates until somebody signs; both sign in the
 * app; the signed terms are frozen with a hash. No order or payment is created here: with
 * SafePay the customer continues to the existing SafePay award (safepayController), which reads
 * the agreed price this sets on the pair's chat.
 */

/** Shown in the offer view and before signing. To be checked by a lawyer before launch. */
const AGREEMENT_NOTICE =
  'Avtalen inngås direkte mellom oppdragsgiver og oppdragstaker. Jobblo er ikke part i avtalen og har ikke ansvar for utførelsen av arbeidet. Jobblo formidler kontakt mellom partene og tilbyr verktøy for avtale og betaling.';

const PAYMENT_TERMS = ['safepay', 'direct'];
const DAY = 24 * 60 * 60 * 1000;
const MAX_AHEAD_DAYS = 2 * 365;

class ContractError extends Error {
  constructor(status, error, code) {
    super(error);
    this.status = status;
    this.body = code ? { error, code } : { error };
  }
}

const startOfDay = (now) => new Date(Math.floor(now.getTime() / DAY) * DAY);
const dayOf = (value) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(value)) return null;
  const date = new Date(`${value.slice(0, 10)}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) ? null : date;
};
const fullName = (user) =>
  [user?.name, user?.lastName].filter(Boolean).join(' ').trim() || 'Ukjent';

/** Stable JSON (sorted keys) of the terms, so the same terms always give the same hash. */
const stable = (value) =>
  Array.isArray(value)
    ? `[${value.map(stable).join(',')}]`
    : value && typeof value === 'object' && !(value instanceof Date)
      ? `{${Object.keys(value)
          .filter((k) => value[k] !== undefined)
          .sort()
          .map((k) => `${JSON.stringify(k)}:${stable(value[k])}`)
          .join(',')}}`
      : JSON.stringify(value instanceof Date ? value.toISOString() : (value ?? null));
const termsHash = (terms) => crypto.createHash('sha256').update(stable(terms)).digest('hex');

/** Plain terms from a (lean or hydrated) contract: what both parties sign and the hash covers. */
const plainTerms = (contract) => {
  const terms = contract.terms?.toObject ? contract.terms.toObject() : contract.terms;
  return JSON.parse(JSON.stringify(terms));
};

/** The terms generated from the accepted offer, the job and both accounts. */
function buildTerms({ service, request, customer, business }) {
  const labels = catalogue();
  const label = (list, key) => list.find((item) => item.key === key)?.label ?? key;
  const priced = estimateProject(service.renovation);
  const { plan, yearBuilt, homeType } = service.renovation;
  const start = new Date(request.offer.startDate);
  return {
    title: service.title,
    address: {
      street: service.location?.address || '',
      postalCode: service.location?.postalCode || '',
      city: service.location?.city || '',
    },
    customer: {
      name: fullName(customer),
      email: customer.email || '',
      phone: customer.phone || '',
    },
    business: {
      name: fullName(business),
      companyName: business.companyName || '',
      orgNumber: business.orgNumber || '',
      email: business.email || '',
      phone: business.phone || '',
    },
    work: {
      includes: request.offer.includes,
      areas: (priced?.areas || plan.areas).map((a) => ({
        label: a.label || label(labels.areas, a.key),
        scope: label(labels.scopes, a.scope),
        quality: label(labels.qualities, a.quality),
      })),
      home: {
        sizeM2: plan.facts.sizeM2,
        rooms: plan.facts.rooms,
        bathrooms: plan.facts.bathrooms,
        yearBuilt: yearBuilt ?? null,
        homeType: homeType ? label(labels.homeTypes, homeType) : null,
      },
    },
    price: request.offer.price,
    vatIncluded: request.offer.vatIncluded !== false,
    paymentTerms: 'safepay',
    startDate: start,
    endDate: new Date(start.getTime() + request.offer.durationDays * DAY),
    clauses: buildClauses({
      paymentTerms: 'safepay',
      vatIncluded: request.offer.vatIncluded !== false,
      price: request.offer.price,
    }),
    notice: AGREEMENT_NOTICE,
  };
}

/**
 * The contract for an accepted offer, created on first use (acceptOffer calls this right
 * away). Idempotent: a second call, or two at once, return the same contract.
 */
async function ensureContract(serviceId) {
  const existing = await RenovationContract.findOne({ serviceId });
  if (existing) return existing;
  const service = await Service.findById(serviceId)
    .select('userId title location renovation')
    .lean();
  const requestId = service?.renovation?.acceptedRequestId;
  if (!requestId) return null;
  const request = await JobRequest.findById(requestId).lean();
  if (!request?.offer?.price) return null;
  const [customer, business] = await Promise.all([
    User.findById(service.userId).select('name lastName email phone').lean(),
    User.findById(request.customerId)
      .select('name lastName companyName orgNumber email phone')
      .lean(),
  ]);
  if (!customer || !business) return null;
  try {
    return await RenovationContract.create({
      serviceId,
      requestId,
      customerId: service.userId,
      businessId: request.customerId,
      terms: buildTerms({ service, request, customer, business }),
    });
  } catch (err) {
    if (err.code === 11000) return RenovationContract.findOne({ serviceId });
    throw err;
  }
}

/** Which side of the contract this user is on, or null. */
const roleOf = (contract, userId) =>
  String(contract.customerId) === String(userId)
    ? 'customer'
    : String(contract.businessId) === String(userId)
      ? 'business'
      : null;

/** The contract for one of its two parties (or an admin); throws 404 for anyone else. */
async function contractFor(serviceId, user) {
  if (!mongoose.Types.ObjectId.isValid(String(serviceId || '')))
    throw new ContractError(404, 'Fant ikke avtalen.');
  const contract = await ensureContract(serviceId);
  if (!contract) throw new ContractError(404, 'Fant ikke avtalen.');
  const role = roleOf(contract, user._id);
  if (!role && user.role !== 'superAdmin') throw new ContractError(404, 'Fant ikke avtalen.');
  return { contract, role };
}

/**
 * The client's view: the terms, both signatures (without IP and user agent), whose turn.
 * `order` and `liveOrder` come from clientView (the project's latest order, and whether one holds
 * the project); without them the view says no order.
 */
const toClient = (contract, role, { order = null, liveOrder = false, now = new Date() } = {}) => {
  const signature = (s) =>
    s?.signedAt
      ? {
          signedAt: s.signedAt,
          name: s.name,
          method: s.method,
          verifiedName: s.verifiedName || null,
          earlyStartRequested: Boolean(s.earlyStartRequested),
        }
      : null;
  const signatures = {
    customer: signature(contract.signatures?.customer),
    business: signature(contract.signatures?.business),
  };
  return {
    _id: contract._id,
    serviceId: contract.serviceId,
    requestId: contract.requestId,
    customerId: contract.customerId,
    businessId: contract.businessId,
    status: contract.status,
    version: contract.version,
    terms: {
      ...plainTerms(contract),
      clauses: clausesOf(plainTerms(contract)),
      // What the customer pays (VAT added to a price without VAT); computed, never stored.
      payable: payableKr(contract.terms),
    },
    signatures,
    signedAt: contract.signedAt || null,
    documentHash: contract.documentHash || null,
    role,
    // Payment terms and dates can change only while nobody has signed, and only by the customer.
    editable:
      role === 'customer' &&
      contract.status === 'draft' &&
      !signatures.customer &&
      !signatures.business &&
      !BANKID_ACTIVE.includes(contract.bankid?.status),
    // Work would start inside the withdrawal period: the customer must ask for that to sign.
    earlyStartNeeded:
      role === 'customer' &&
      contract.status === 'draft' &&
      !signatures.customer &&
      startsInsideWithdrawal(contract.terms.startDate),
    // Signing with BankID (Idura Signatures) when it is on; the links are only handed out by
    // POST .../contract/bankid, to the party they belong to.
    bankid: {
      enabled: idura.enabled(),
      status: contract.bankid?.status || null,
      signedPdf: contract.bankid?.status === 'closed',
    },
    cancellation: contract.cancellation?.at
      ? {
          at: contract.cancellation.at,
          by: contract.cancellation.by,
          reason: contract.cancellation.reason,
          note: contract.cancellation.note || null,
        }
      : null,
    // What the customer may do now (POST .../contract/cancel); nothing while an order holds it.
    canCancel: {
      withdrawal:
        role === 'customer' &&
        !liveOrder &&
        contract.status !== 'cancelled' &&
        withdrawalOpen(contract, now),
      cancellation:
        role === 'customer' &&
        !liveOrder &&
        ['draft', 'signed'].includes(contract.status) &&
        contract.bankid?.status !== 'closing',
    },
    // The project's latest order that is not cancelled (SafePay or a direct hire), or null.
    order: order
      ? { _id: order._id, status: order.status, paymentMethod: order.paymentMethod || 'safepay' }
      : null,
  };
};

/** Angrerett: 14 days from when both had signed. */
const withdrawalOpen = (contract, now = new Date()) =>
  contract.status === 'signed' &&
  Boolean(contract.signedAt) &&
  now.getTime() < new Date(contract.signedAt).getTime() + WITHDRAWAL_DAYS * DAY;

/** The project's latest order that is not cancelled, and whether a live order holds it. */
async function ordersOf(serviceId) {
  const [order, live] = await Promise.all([
    Order.findOne({ serviceId, status: { $ne: 'cancelled' } })
      .sort({ createdAt: -1 })
      .select('status paymentMethod')
      .lean(),
    Order.exists({ serviceId, status: { $in: HOLDING_ORDER } }),
  ]);
  return { order, liveOrder: Boolean(live) };
}

/** toClient with the project's order: what every contract route returns to a party. */
async function clientView(contract, role, now = new Date()) {
  return toClient(contract, role, { ...(await ordersOf(contract.serviceId)), now });
}

/** A cancelled contract cannot be edited or signed. */
const refuseCancelled = (contract) => {
  if (contract.status === 'cancelled')
    throw new ContractError(400, 'Avtalen er kansellert.', 'CONTRACT_CANCELLED');
};

/** The customer sets payment terms and dates before anyone signs. */
async function updateTerms({ serviceId, user, body, now = new Date() }) {
  const { contract, role } = await contractFor(serviceId, user);
  if (role !== 'customer') throw new ContractError(403, 'Bare oppdragsgiver kan endre avtalen.');
  refuseCancelled(contract);
  if (BANKID_ACTIVE.includes(contract.bankid?.status))
    throw new ContractError(
      409,
      'Avtalen er sendt til signering med BankID. Avbryt signeringen før du endrer den.',
      'BANKID_SIGNING_OPEN'
    );
  const set = {};
  if (body?.paymentTerms !== undefined) {
    if (!PAYMENT_TERMS.includes(body.paymentTerms))
      throw new ContractError(400, 'Velg SafePay eller direkte betaling.');
    set['terms.paymentTerms'] = body.paymentTerms;
    // Payment, handover and dispute clauses follow the payment terms.
    set['terms.clauses'] = buildClauses({
      paymentTerms: body.paymentTerms,
      vatIncluded: contract.terms.vatIncluded,
      price: contract.terms.price,
    });
  }
  const today = startOfDay(now);
  const start = body?.startDate !== undefined ? dayOf(body.startDate) : contract.terms.startDate;
  const end = body?.endDate !== undefined ? dayOf(body.endDate) : contract.terms.endDate;
  if (body?.startDate !== undefined) {
    if (!start || start < today || start - today > MAX_AHEAD_DAYS * DAY)
      throw new ContractError(400, 'Velg en oppstartsdato fra i dag og innen to år.');
    set['terms.startDate'] = start;
  }
  if (body?.endDate !== undefined) {
    if (!end || end - today > (MAX_AHEAD_DAYS + 365) * DAY)
      throw new ContractError(400, 'Ugyldig ferdigdato.');
    set['terms.endDate'] = end;
  }
  if (end < start) throw new ContractError(400, 'Ferdigdato kan ikke være før oppstart.');
  if (!Object.keys(set).length) return clientView(contract, role);

  const updated = await RenovationContract.findOneAndUpdate(
    {
      _id: contract._id,
      status: 'draft',
      version: contract.version,
      'signatures.customer.signedAt': { $exists: false },
      'signatures.business.signedAt': { $exists: false },
      'bankid.status': { $nin: BANKID_ACTIVE },
    },
    { $set: set, $inc: { version: 1 } },
    { new: true }
  );
  if (!updated)
    throw new ContractError(
      409,
      'Avtalen er endret eller signert i mellomtiden. Last inn på nytt.'
    );
  return clientView(updated, role);
}

/**
 * One party signs the version they saw. The signature is claimed atomically on that version,
 * so terms changed underneath, or a second click, never sign something else. When both have
 * signed, the contract is frozen with its hash, the agreed price goes on the pair's chat (the
 * SafePay award reads it) and both are told.
 */
async function signContract({
  serviceId,
  user,
  version,
  earlyStart,
  ip,
  userAgent,
  now = new Date(),
}) {
  const { contract, role } = await contractFor(serviceId, user);
  if (!role) throw new ContractError(403, 'Bare partene kan signere avtalen.');
  refuseCancelled(contract);
  // With BankID on, a click in the app is not a signature (bankidSigning.startSigning).
  if (idura.enabled())
    throw new ContractError(409, 'Avtalen signeres med BankID.', 'BANKID_REQUIRED');
  if (!Number.isInteger(version) || version !== contract.version)
    throw new ContractError(409, 'Avtalen er endret. Les den på nytt før du signerer.');
  if (contract.signatures?.[role]?.signedAt)
    throw new ContractError(400, 'Du har allerede signert avtalen.');
  // Angrerettloven: work inside the withdrawal period only at the consumer's explicit request.
  const early = role === 'customer' && startsInsideWithdrawal(contract.terms.startDate, now);
  if (early && earlyStart !== true)
    throw new ContractError(
      400,
      'Oppstart er innen angrefristen. Bekreft at arbeidet kan starte før den er ute, eller velg en senere oppstart.',
      'EARLY_START_CONSENT'
    );

  const signer = await User.findById(user._id)
    .select('name lastName companyName identityVerification')
    .lean();
  const verifiedName = signer?.identityVerification?.verifiedName;
  const hash = termsHash(plainTerms(contract));
  const signature = {
    signedAt: now,
    name: role === 'business' && signer?.companyName ? signer.companyName : fullName(signer),
    method: verifiedName ? 'bankid_verified' : 'in_app',
    verifiedName: verifiedName || undefined,
    ip: typeof ip === 'string' ? ip.slice(0, 64) : undefined,
    userAgent: typeof userAgent === 'string' ? userAgent.slice(0, 300) : undefined,
    termsHash: hash,
    earlyStartRequested: early || undefined,
  };
  let updated = await RenovationContract.findOneAndUpdate(
    {
      _id: contract._id,
      status: 'draft',
      version,
      [`signatures.${role}.signedAt`]: { $exists: false },
    },
    { $set: { [`signatures.${role}`]: signature } },
    { new: true }
  );
  if (!updated) throw new ContractError(409, 'Avtalen er endret eller allerede signert.');

  const other = role === 'customer' ? 'business' : 'customer';
  const otherId = role === 'customer' ? updated.businessId : updated.customerId;
  if (updated.signatures?.[other]?.signedAt) {
    updated =
      (await RenovationContract.findOneAndUpdate(
        { _id: updated._id, status: 'draft' },
        { $set: { status: 'signed', signedAt: now, documentHash: hash } },
        { new: true }
      )) || (await RenovationContract.findById(updated._id));
    await afterBothSigned(updated, now);
  } else {
    await notify({
      userId: otherId,
      senderId: user._id,
      type: 'application',
      content: `${signature.name} har signert avtalen for "${updated.terms.title}". Nå er det din tur.`,
      payload: { serviceId: String(updated.serviceId) },
    });
  }
  return clientView(updated, role);
}

/** The chat between the two parties about this project (either may have started it). */
const pairChatOf = (contract) =>
  Chat.findOne({
    serviceId: contract.serviceId,
    $or: [
      { clientId: contract.businessId, providerId: contract.customerId },
      { clientId: contract.customerId, providerId: contract.businessId },
    ],
  });

/** Both signed: the agreed price on the pair's chat, a line in it, and both told. */
async function afterBothSigned(contract, now) {
  const chat = await pairChatOf(contract);
  if (chat) {
    chat.agreedPrice = payableKr(contract.terms);
    chat.messages.push({
      type: 'system_status',
      systemData: { event: 'contract_signed', serviceId: contract.serviceId },
      text: 'Avtalen er signert av begge parter.',
      createdAt: now,
    });
    await chat.save();
  }
  for (const userId of [contract.customerId, contract.businessId]) {
    await notify({
      userId,
      type: 'application',
      content: `Avtalen for "${contract.terms.title}" er signert av begge parter.`,
      payload: { serviceId: String(contract.serviceId) },
    });
  }
}

/** A note from the customer (optional) or an admin (required, 5..500), trimmed. */
function noteOf(note, { required = false } = {}) {
  if (note !== undefined && note !== null && typeof note !== 'string')
    throw new ContractError(400, 'Ugyldig begrunnelse.');
  const text = typeof note === 'string' ? note.trim() : '';
  if (text.length > NOTE_MAX)
    throw new ContractError(400, `Begrunnelsen kan være maks ${NOTE_MAX} tegn.`);
  if (required && text.length < 5)
    throw new ContractError(400, `Skriv en begrunnelse (5–${NOTE_MAX} tegn).`);
  return text;
}

/** The contract by its project, for a super admin (no party check). */
async function contractForAdmin(serviceId) {
  if (!mongoose.Types.ObjectId.isValid(String(serviceId || '')))
    throw new ContractError(404, 'Fant ikke avtalen.');
  const contract = await RenovationContract.findOne({ serviceId });
  if (!contract) throw new ContractError(404, 'Fant ikke avtalen.');
  return contract;
}

/** Best effort: Idura's order stops; a failure is logged (the order then expires at Idura). */
async function cancelAtIdura(orderId) {
  if (!orderId) return;
  try {
    await idura.cancelOrder(orderId);
  } catch (err) {
    console.error('[renovation] cancelling the BankID order failed:', err.message);
  }
}

/**
 * Ends the contract before any order holds the project (renovation PDF section 11): the customer
 * withdraws (angrerett, within 14 days of signing) or cancels (avbestilling, draft or signed), or
 * a super admin cancels it (`admin`: the admin user). Never touches orders or money: with a live
 * order the order must be ended first. One cancel wins (compare-and-swap on the status and the
 * BankID state); an open BankID order is cancelled at Idura; the project closes; the business is
 * told and the pair's chat gets a line. Returns the updated contract.
 */
async function cancelContract({ serviceId, user, reason, note, admin = null, now = new Date() }) {
  let contract;
  if (admin) {
    contract = await contractForAdmin(serviceId);
  } else {
    const found = await contractFor(serviceId, user);
    if (found.role !== 'customer')
      throw new ContractError(403, 'Bare oppdragsgiver kan kansellere avtalen.');
    contract = found.contract;
    if (!CANCEL_REASONS.includes(reason))
      throw new ContractError(400, 'Velg angrerett eller avbestilling.');
  }
  const text = noteOf(note, { required: Boolean(admin) });
  if (contract.status === 'cancelled')
    throw new ContractError(400, 'Avtalen er allerede kansellert.', 'CONTRACT_CANCELLED');
  if (!['draft', 'signed'].includes(contract.status))
    throw new ContractError(400, 'Avtalen kan ikke kanselleres.');
  if (contract.bankid?.status === 'closing')
    throw new ContractError(
      409,
      'BankID-signeringen fullføres akkurat nå. Prøv igjen om litt.',
      'BANKID_CLOSING'
    );
  if (!admin && reason === 'withdrawal' && !withdrawalOpen(contract, now))
    throw new ContractError(
      400,
      `Angreretten gjelder i ${WITHDRAWAL_DAYS} dager etter at avtalen er signert av begge. Velg avbestilling i stedet.`,
      'WITHDRAWAL_EXPIRED'
    );
  const bankidOpen = BANKID_OPEN.includes(contract.bankid?.status);
  const cancellation = {
    at: now,
    by: admin ? 'admin' : 'customer',
    reason: admin ? 'admin' : reason,
    ...(admin && { adminId: admin._id }),
    ...(text && { note: text }),
  };
  // The award paths (safepayController, chatController) hold this lock across their contract
  // check and order.save(): holding it here too, no order can appear between the check and the swap.
  const lock = await acquireServiceContractLock(contract.serviceId);
  if (!lock)
    throw new ContractError(409, 'Oppdraget opprettes akkurat nå. Prøv igjen om litt.', 'BUSY');
  let updated;
  try {
    if (await Order.exists({ serviceId: contract.serviceId, status: { $in: HOLDING_ORDER } }))
      throw new ContractError(
        409,
        'Avslutt eller avbryt oppdraget før avtalen kanselleres.',
        'CONTRACT_HAS_ORDER'
      );
    updated = await RenovationContract.findOneAndUpdate(
      {
        _id: contract._id,
        status: contract.status,
        'bankid.status': contract.bankid?.status || null,
      },
      {
        $set: {
          status: 'cancelled',
          cancellation,
          ...(bankidOpen && { 'bankid.status': 'cancelled' }),
        },
      },
      { new: true }
    );
  } finally {
    await lock.release();
  }
  if (!updated) {
    const fresh = await RenovationContract.findById(contract._id).select('status').lean();
    if (fresh?.status === 'cancelled')
      throw new ContractError(400, 'Avtalen er allerede kansellert.', 'CONTRACT_CANCELLED');
    throw new ContractError(409, 'Avtalen er endret i mellomtiden. Last inn på nytt.');
  }
  if (bankidOpen) await cancelAtIdura(contract.bankid.orderId);
  // The project closes: it no longer lists on /oppussing. A finished job keeps its status.
  await Service.updateOne(
    { _id: contract.serviceId, status: { $ne: 'completed' } },
    { $set: { status: 'cancelled' } }
  );

  const title = updated.terms.title;
  const line = admin
    ? `Jobblo har kansellert avtalen for "${title}".`
    : reason === 'withdrawal'
      ? `Oppdragsgiver har brukt angreretten. Avtalen for "${title}" er kansellert.`
      : `Oppdragsgiver har avbestilt. Avtalen for "${title}" er kansellert.`;
  const chat = await pairChatOf(updated);
  if (chat) {
    chat.messages.push({
      type: 'system_status',
      systemData: { event: 'contract_cancelled', serviceId: updated.serviceId },
      text: line,
      createdAt: now,
    });
    await chat.save();
  }
  for (const userId of admin ? [updated.businessId, updated.customerId] : [updated.businessId])
    await notify({
      userId,
      ...(!admin && { senderId: updated.customerId }),
      type: 'application',
      content: line,
      payload: { serviceId: String(updated.serviceId) },
    });
  return updated;
}

/**
 * A super admin stops the contract's open BankID order (a stuck or wrong signing): cancelled at
 * Idura (best effort), and any BankID signature from it removed so the parties can sign again.
 * Returns the updated contract.
 */
async function cancelBankidByAdmin({ serviceId, note }) {
  const contract = await contractForAdmin(serviceId);
  noteOf(note, { required: true });
  const bankid = contract.bankid;
  if (!BANKID_OPEN.includes(bankid?.status))
    throw new ContractError(400, 'Ingen åpen BankID-signering å avbryte.', 'BANKID_NOT_OPEN');
  const claimed = await RenovationContract.updateOne(
    { _id: contract._id, 'bankid.status': bankid.status, 'bankid.startedAt': bankid.startedAt },
    { $set: { 'bankid.status': 'cancelled' } }
  );
  if (!claimed.modifiedCount)
    throw new ContractError(409, 'BankID-signeringen er endret i mellomtiden. Last inn på nytt.');
  await cancelAtIdura(bankid.orderId);
  // Read after the cancel at Idura, so a signature recorded meanwhile is removed too.
  const fresh = await RenovationContract.findById(contract._id).lean();
  const unset = {};
  for (const role of ['customer', 'business'])
    if (fresh.signatures?.[role]?.method === 'bankid') unset[`signatures.${role}`] = 1;
  if (Object.keys(unset).length)
    await RenovationContract.updateOne(
      { _id: contract._id, status: 'draft', 'bankid.status': 'cancelled' },
      { $unset: unset }
    );
  for (const userId of [contract.customerId, contract.businessId])
    await notify({
      userId,
      type: 'application',
      content: `BankID-signeringen av avtalen for "${contract.terms.title}" ble avbrutt av Jobblo. Dere kan signere på nytt.`,
      payload: { serviceId: String(contract.serviceId) },
    });
  return RenovationContract.findById(contract._id);
}

module.exports = {
  afterBothSigned,
  cancelContract,
  cancelBankidByAdmin,
  clientView,
  refuseCancelled,
  HOLDING_ORDER,
  AGREEMENT_NOTICE,
  ContractError,
  buildTerms,
  ensureContract,
  contractFor,
  toClient,
  updateTerms,
  signContract,
  termsHash,
  plainTerms,
};
