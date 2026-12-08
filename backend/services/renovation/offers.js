const mongoose = require('mongoose');
const Service = require('../../models/Service');
const JobRequest = require('../../models/JobRequest');
const Chat = require('../../models/ChatMessage');
const { notify } = require('../notifications');
const { resolveEntitlements } = require('../subscriptions/v2Entitlements');

/**
 * Offers on renovation projects (renovation PDF section 10). An offer is the application
 * (JobRequest) a business sends on a renovation job, with `offer` filled in: price, what is
 * included, start date, duration and how long it is valid. Sending one uses a contact like any
 * application (orderController.createJobRequest). The customer accepts one offer: the project is
 * marked taken and every other open offer is declined with a notification. The contract that
 * follows is section 11; no order or payment is created here.
 */

const DAY = 24 * 60 * 60 * 1000;
const LIMITS = {
  price: [1, 100_000_000], // whole kroner, as the plan's budget
  includes: 2000,
  durationDays: [1, 730],
  startWithinDays: 2 * 365,
  validForDays: 90,
};

/** Today at 00:00 UTC: a date chosen in a date picker is valid for that whole day. */
const startOfDay = (now) => new Date(Math.floor(now.getTime() / DAY) * DAY);

/** "2026-12-01" (or a full ISO string) → that day at 00:00 UTC; anything else → null. */
const dayOf = (value) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(value)) return null;
  const date = new Date(`${value.slice(0, 10)}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) ? null : date;
};

const wholeNumber = (value, [min, max]) => {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
};

/** The client's offer → `{ offer }` or `{ error }` (Norwegian, shown to the business). */
function parseOffer(input, now = new Date()) {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    return { error: 'Fyll ut tilbudet.' };
  const price = wholeNumber(input.price, LIMITS.price);
  if (price === null) return { error: 'Oppgi en pris i hele kroner.' };
  const includes = typeof input.includes === 'string' ? input.includes.trim() : '';
  if (!includes) return { error: 'Beskriv hva som er inkludert i prisen.' };
  if (includes.length > LIMITS.includes)
    return { error: `Hva som er inkludert kan være maks ${LIMITS.includes} tegn.` };
  const durationDays = wholeNumber(input.durationDays, LIMITS.durationDays);
  if (durationDays === null) return { error: 'Oppgi hvor mange dager jobben tar (1–730).' };

  const today = startOfDay(now);
  const startDate = dayOf(input.startDate);
  if (!startDate || startDate < today || startDate - today > LIMITS.startWithinDays * DAY)
    return { error: 'Velg en oppstartsdato fra i dag og innen to år.' };
  const validUntil = dayOf(input.validUntil);
  if (!validUntil || validUntil < today || validUntil - today > LIMITS.validForDays * DAY)
    return { error: `Tilbudet må gjelde fra i dag og maks ${LIMITS.validForDays} dager.` };

  // Consumer prices are normally quoted with VAT, so that is the default (also for app versions
  // that do not send it yet); the business says so when its price is without.
  if (input.vatIncluded !== undefined && typeof input.vatIncluded !== 'boolean')
    return { error: 'Oppgi om prisen er med eller uten mva.' };
  const vatIncluded = input.vatIncluded !== false;

  return { offer: { price, vatIncluded, includes, startDate, durationDays, validUntil } };
}

/** Valid through its last day; expired from the day after. */
const offerExpired = (offer, now = new Date()) =>
  Boolean(offer?.validUntil) && new Date(offer.validUntil) < startOfDay(now);

/** The first chat message of an offer, so the customer can ask about it straight away. */
const offerSummary = (offer) =>
  [
    `Tilbud: ${offer.price.toLocaleString('nb-NO').replace(/\s/g, ' ')} kr ${offer.vatIncluded === false ? 'eks.' : 'inkl.'} mva.`,
    `Oppstart ${offer.startDate.toISOString().slice(0, 10)}, ca. ${offer.durationDays} dager.`,
    `Inkludert: ${offer.includes}`,
    `Gjelder til ${offer.validUntil.toISOString().slice(0, 10)}.`,
  ].join('\n');

/**
 * Whether this user may send offers on renovation projects: a business with an active paid
 * business subscription. A plan that cannot be verified right now (Stripe down) counts as none.
 * ponytail: asks Stripe on every call for a subscriber; cache per user if it gets busy.
 */
async function hasBusinessPlan(userId) {
  try {
    const entitlements = await resolveEntitlements(userId);
    return entitlements.planType === 'business' && entitlements.isPaid === true;
  } catch {
    return false;
  }
}

class OfferError extends Error {
  constructor(status, error, code) {
    super(error);
    this.status = status;
    this.body = code ? { error, code } : { error };
  }
}

/**
 * The customer accepts one offer. The project is claimed first (compare-and-swap on the job), so
 * two accepts at once can never both win; then the offer, then every other open offer declined
 * and its business told the project is taken. Throws OfferError for the client.
 */
async function acceptOffer({ requestId, ownerId, now = new Date() }) {
  if (!mongoose.Types.ObjectId.isValid(String(requestId || '')))
    throw new OfferError(404, 'Fant ikke tilbudet.');
  const request = await JobRequest.findById(requestId).lean();
  if (!request || String(request.providerId) !== String(ownerId))
    throw new OfferError(404, 'Fant ikke tilbudet.');
  if (request.withdrawnAt) throw new OfferError(400, 'Bedriften har trukket tilbudet.');
  if (request.status !== 'pending') throw new OfferError(400, 'Tilbudet er allerede behandlet.');
  if (!request.offer?.price) throw new OfferError(400, 'Dette er ikke et tilbud.');
  if (offerExpired(request.offer, now))
    throw new OfferError(400, 'Tilbudet har utløpt. Be bedriften om et nytt.');
  // Accepting opens a chat with the business; a block either way stops it.
  const { isBlockedBetween, BLOCKED_DEAL } = require('../../controllers/chatController');
  if (await isBlockedBetween(request.customerId, ownerId))
    throw new OfferError(403, BLOCKED_DEAL.error, BLOCKED_DEAL.code);

  const service = await Service.findOneAndUpdate(
    {
      _id: request.serviceId,
      userId: ownerId,
      status: 'open',
      'renovation.plan': { $exists: true },
      'renovation.acceptedRequestId': null,
    },
    { $set: { 'renovation.acceptedRequestId': request._id, 'renovation.acceptedAt': now } },
    { new: true }
  );
  if (!service) throw new OfferError(400, 'Prosjektet er allerede tatt eller ikke åpent.');

  const accepted = await JobRequest.findOneAndUpdate(
    { _id: request._id, status: 'pending', withdrawnAt: null },
    { $set: { status: 'accepted' } },
    { new: true }
  );
  if (!accepted) {
    // Withdrawn or handled in the meantime: give the project back.
    await Service.updateOne(
      { _id: service._id, 'renovation.acceptedRequestId': request._id },
      { $unset: { 'renovation.acceptedRequestId': 1, 'renovation.acceptedAt': 1 } }
    );
    throw new OfferError(400, 'Tilbudet er ikke lenger tilgjengelig.');
  }

  // ponytail: an offer sent in the instant between the claim above and this query stays
  // pending; createJobRequest refuses new offers on a taken project, so the window is tiny.
  const others = await JobRequest.find({
    serviceId: service._id,
    _id: { $ne: request._id },
    status: 'pending',
  })
    .select('_id customerId')
    .lean();
  if (others.length) {
    await JobRequest.updateMany(
      { _id: { $in: others.map((o) => o._id) }, status: 'pending' },
      { $set: { status: 'declined' } }
    );
  }

  const pair = [
    { clientId: request.customerId, providerId: ownerId },
    { clientId: ownerId, providerId: request.customerId },
  ];
  let chat = await Chat.findOne({ serviceId: service._id, $or: pair });
  const text = `Tilbudet på ${request.offer.price.toLocaleString('nb-NO').replace(/\s/g, ' ')} kr er godtatt.`;
  if (chat) {
    chat.messages.push({
      type: 'system_status',
      systemData: { event: 'offer_accepted', requestId: request._id },
      text,
      createdAt: now,
    });
    await chat.save();
  } else {
    chat = await Chat.create({
      clientId: request.customerId,
      providerId: ownerId,
      serviceId: service._id,
      messages: [{ senderId: ownerId, text, createdAt: now }],
      lastMessage: text,
    });
  }

  await notify({
    userId: request.customerId,
    senderId: ownerId,
    requestId: request._id,
    type: 'application',
    content: `Tilbudet ditt på "${service.title}" er godtatt`,
    event: 'order_approved',
    payload: { requestId: request._id, chatId: chat._id },
  });
  for (const other of others) {
    await notify({
      userId: other.customerId,
      senderId: ownerId,
      requestId: other._id,
      type: 'application',
      content: `Prosjektet "${service.title}" er tatt. Kunden valgte et annet tilbud.`,
      event: 'request_declined',
      payload: { requestId: other._id },
    });
  }

  // The contract (section 11) is generated from the offer now, so both can read and sign it.
  // Best effort: GET .../contract creates it on first use if this fails.
  try {
    await require('./contract').ensureContract(service._id);
  } catch (err) {
    console.error('[renovation] contract generation failed:', err.message);
  }

  return { request: accepted, chatId: chat._id, declined: others.length };
}

module.exports = {
  parseOffer,
  offerExpired,
  offerSummary,
  hasBusinessPlan,
  acceptOffer,
  OfferError,
  LIMITS,
};
