const { estimatedJobTotal } = require('../utils/jobTotal');
const Order = require('../models/Order');
const Service = require('../models/Service');
const mongoose = require('mongoose');
const Chat = require('../models/ChatMessage');
const Notification = require('../models/Notification');
const Payment = require('../models/Payment');
const JobRequest = require('../models/JobRequest');

const User = require('../models/User');
const { calculatePointsFromService } = require('../utils/points');
const { notify } = require('../services/notifications');
const { ensureProviderConnectReady } = require('../middleware/requireProviderConnect');
const {
  consumeApplicationContact,
  V2EntitlementError,
} = require('../services/subscriptions/v2Entitlements');
const { serverError } = require('../utils/serverError');
const { parsePagination } = require('../utils/pagination');
const renovationOffers = require('../services/renovation/offers');

// Helper to validate ObjectId
const isValidId = (id) => mongoose.Types.ObjectId.isValid(id);

/**
 * The id behind an order reference, whether or not it has been populated.
 *
 * `getOrderById` populates `customerId` and `providerId` before authorising, so the ref
 * is a Mongoose document by the time it is checked and `.toString()` returns the whole
 * document rendered as a string — never an id. The comparison could not match, so the
 * endpoint answered 403 to the customer and the provider alike on every order.
 */
const refId = (ref) => {
  if (!ref) return null;
  if (typeof ref === 'string') return ref;
  return String(ref._id ?? ref);
};

// Helper to authorize order actions
function authorizeOrderAction(req, order) {
  const customerId = refId(order.customerId);
  const providerId = refId(order.providerId);
  if (!customerId || !providerId) return false;

  const userId = String(req.userId);
  return customerId === userId || providerId === userId;
}

/**
 * POST /api/orders/request
 * Opprett ny jobb-forespørsel (Application)
 */
exports.createJobRequest = async (req, res) => {
  try {
    const { serviceId, message } = req.body;
    // "Jeg ønsker SafePay": the applicant asks to be paid through SafePay.
    const providerWantsSafePay =
      req.body.providerWantsSafePay === true || req.body.providerWantsSafePay === 'true';
    const customerId = req.userId;

    if (!serviceId) return res.status(400).json({ error: 'Service ID is required' });

    if (!isValidId(serviceId)) return res.status(400).json({ error: 'Invalid service ID format' });

    // The message becomes the chat's first message, so it gets the chat's checks (it was
    // stored unchecked: any type, any length).
    const { MAX_MESSAGE_LENGTH } = require('./chatController');
    if (message != null && (typeof message !== 'string' || message.length > MAX_MESSAGE_LENGTH)) {
      return res
        .status(400)
        .json({ error: `Meldingen må være tekst på maks ${MAX_MESSAGE_LENGTH} tegn.` });
    }

    const service = await Service.findById(serviceId);
    if (!service) return res.status(404).json({ error: 'Service not found' });

    // ── Block applications on non-open services ───────────────────────────────
    const BLOCKED_STATUSES = [
      'completed',
      'in_progress',
      'closed',
      'cancelled',
      'expired',
      'draft',
      'waiting_for_approval',
    ];
    if (BLOCKED_STATUSES.includes(service.status)) {
      const STATUS_MESSAGES = {
        completed: 'Dette oppdraget er allerede fullført.',
        in_progress: 'Dette oppdraget er under arbeid og tar ikke imot nye søknader.',
        closed: 'Dette oppdraget er lukket.',
        cancelled: 'Dette oppdraget er kansellert.',
        expired: 'Dette oppdraget har utløpt.',
        draft: 'Dette oppdraget er ikke publisert ennå.',
        waiting_for_approval: 'Dette oppdraget venter på godkjenning.',
      };
      return res.status(400).json({
        error: STATUS_MESSAGES[service.status] || 'Dette oppdraget er ikke tilgjengelig.',
        serviceStatus: service.status,
      });
    }

    // Block if an active order/contract already exists for this service
    const activeOrder = await Order.findOne({
      serviceId,
      status: { $in: ['awaiting_payment', 'paid', 'in_progress', 'ready_for_review', 'disputed'] },
    });
    if (activeOrder) {
      return res.status(400).json({
        error: 'En utfører er allerede valgt for dette oppdraget.',
        serviceStatus: service.status,
      });
    }

    const providerId = service.userId;

    if (providerId.toString() === customerId)
      return res.status(400).json({ error: 'Cannot request your own service' });

    // A renovation project takes offers (renovation PDF section 10), only from businesses with
    // an active business plan, and none once the customer has accepted one.
    let offer;
    if (service.renovation?.plan) {
      if (service.renovation.acceptedRequestId)
        return res.status(400).json({ error: 'Prosjektet er allerede tatt.' });
      if (!(await renovationOffers.hasBusinessPlan(customerId)))
        return res.status(403).json({
          code: 'BUSINESS_PLAN_REQUIRED',
          error:
            'Bare bedrifter med aktivt bedriftsabonnement kan sende tilbud på oppussingsprosjekter.',
        });
      const parsed = renovationOffers.parseOffer(req.body.offer);
      if (parsed.error) return res.status(400).json({ error: parsed.error });
      offer = parsed.offer;
    }

    // Payout set-up is only needed when SafePay may be used: the owner prefers it, or the
    // applicant asks for it. Hiring with SafePay checks it again (safepayController).
    if (
      (service.safePayPreferred !== false || providerWantsSafePay) &&
      !(await ensureProviderConnectReady(req, res, customerId))
    )
      return;

    // Applying opens a chat with the owner, so a block in either direction stops it here too.
    if (await require('./chatController').isBlockedBetween(customerId, providerId)) {
      return res
        .status(403)
        .json({ error: 'Du kan ikke søke på dette oppdraget.', code: 'user_blocked' });
    }

    // A pending or an accepted request blocks a new one. Accepting does not change the job's
    // status (it stays open until payment), so an accepted applicant could apply again: a
    // second request, a second contact used, and the owner saw the same person twice.
    const existingRequest = await JobRequest.findOne({
      serviceId,
      customerId,
      status: { $in: ['pending', 'accepted'] },
    });
    if (existingRequest) {
      return res.status(400).json({
        error:
          existingRequest.status === 'accepted'
            ? 'Søknaden din er allerede godkjent. Fortsett i chatten med oppdragsgiveren.'
            : 'Du har allerede sendt en forespørsel på dette oppdraget',
      });
    }

    // The listing shows "limit reached" (isLimitReached) but nothing enforced it.
    // ponytail: count-then-create, so two simultaneous applications can pass one over the
    // limit; an atomic counter on Service is the upgrade if that ever matters.
    if (service.maxApplicants > 0) {
      const applicantCount = await JobRequest.countDocuments({
        serviceId,
        status: { $in: ['pending', 'accepted'] },
      });
      if (applicantCount >= service.maxApplicants) {
        return res.status(400).json({
          error: 'Dette oppdraget tar ikke imot flere søknader.',
          limitReached: true,
        });
      }
    }

    const jobRequestId = new mongoose.Types.ObjectId();
    // Earlier applications by this person to this job: their contact covers this one too.
    const previousJobRequestIds = (
      await JobRequest.find({ serviceId, customerId }).select('_id').lean()
    ).map((r) => r._id);
    // An offer (renovation projects) always opens the chat, with the offer as its first line,
    // so the customer can ask about it straight away.
    const typed = typeof message === 'string' ? message.trim() : '';
    const firstMessage = offer
      ? [renovationOffers.offerSummary(offer), typed].filter(Boolean).join('\n\n')
      : typed;
    let jobRequest;
    let chat;
    const session = await mongoose.startSession();
    try {
      // Contact, application and chat are written together (spec section 4): either all three
      // exist or none does, so a contact is never spent without its conversation.
      await session.withTransaction(async () => {
        chat = null; // withTransaction may retry the callback
        await consumeApplicationContact(
          {
            userId: customerId,
            jobRequestId,
            // The estimated total (Timepris: rate × hours); null when unknown, which is never
            // treated as a small job (spec section 4).
            servicePrice: estimatedJobTotal(service),
            serviceId: service._id,
            previousJobRequestIds,
          },
          { session }
        );
        [jobRequest] = await JobRequest.create(
          [
            {
              _id: jobRequestId,
              serviceId,
              customerId,
              providerId,
              providerWantsSafePay,
              ...(message && { message }),
              ...(offer && { offer }),
            },
          ],
          { session }
        );

        // Direction-agnostic: match the pair, not the slots. If the owner messaged the
        // applicant first, the chat exists as { clientId: owner, providerId: applicant },
        // and a slot-specific lookup here would miss it and open a second conversation for
        // the same pair and job.
        chat = await Chat.findOne(
          {
            serviceId,
            $or: [
              { clientId: customerId, providerId }, // applicant applied first
              { clientId: providerId, providerId: customerId }, // owner messaged first
            ],
          },
          null,
          { session }
        );

        // No message, no chat: the request alone waits for the owner, and accepting it opens
        // the chat (updateJobRequestStatus).
        if (!chat && firstMessage) {
          const now = new Date();
          [chat] = await Chat.create(
            [
              {
                clientId: customerId,
                providerId,
                serviceId,
                messages: [
                  {
                    senderId: customerId,
                    text: firstMessage,
                    createdAt: now,
                    seenBy: [customerId],
                  },
                  {
                    type: 'system_status',
                    systemData: { event: 'application_submitted', requestId: jobRequestId },
                    text: `Forespørsel sendt for "${service.title}"`,
                    createdAt: now,
                  },
                ],
                lastMessage: firstMessage,
                status: 'requested',
              },
            ],
            { session }
          );
        }
      });
    } catch (err) {
      if (err.code === 11000) {
        return res.status(400).json({
          error: 'Du har allerede sendt en forespørsel på dette oppdraget',
        });
      }
      if (err instanceof V2EntitlementError) throw err;
      console.error('[Orders] atomic contact application failed:', err);
      return res.status(503).json({
        code: 'APPLICATION_CREATION_UNAVAILABLE',
        message: 'Could not safely create the application. Please retry.',
      });
    } finally {
      await session.endSession();
    }

    await jobRequest.populate('serviceId');
    await jobRequest.populate('customerId', 'name');

    // Tell the job owner someone applied. `notify` creates and delivers in one call, so
    // this can never again end up written to the database but not sent.
    await notify({
      userId: providerId,
      senderId: customerId,
      requestId: jobRequest._id,
      type: 'application',
      content: offer
        ? `${jobRequest.customerId.name} har sendt et tilbud på "${jobRequest.serviceId.title}"`
        : `${jobRequest.customerId.name} har søkt på "${jobRequest.serviceId.title}"`,
      event: 'new_job_request',
      payload: jobRequest,
    });

    res.status(201).json({ ...jobRequest.toObject(), chatId: chat?._id ?? null });
  } catch (err) {
    if (err instanceof V2EntitlementError) {
      return res.status(err.status).json({
        code: err.code,
        message: err.message,
        ...(err.extraContact && { extraContact: err.extraContact }),
      });
    }
    console.error('[Orders] application creation failed:', err);
    serverError(res, err);
  }
};

/**
 * PATCH /api/orders/request/:id
 * Godkjenn eller avvis forespørsel
 */
exports.updateJobRequestStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body;
    const userId = req.userId;

    if (!['accepted', 'declined'].includes(status)) {
      return res.status(400).json({ error: 'Invalid status' });
    }

    const jobRequest = await JobRequest.findById(id);
    if (!jobRequest) {
      return res.status(404).json({ error: 'Request not found' });
    }

    if (jobRequest.providerId.toString() !== userId) {
      return res.status(403).json({ error: 'Not authorized' });
    }

    // 🔒 Prevent multiple status changes
    if (jobRequest.status !== 'pending') {
      return res.status(400).json({
        error: `Forespørselen er allerede ${jobRequest.status === 'accepted' ? 'godkjent' : 'avvist'}`,
      });
    }

    // An offer (only renovation projects take them): accepting it takes the project and
    // declines the rest, the same as POST /api/renovation/offers/:id/accept.
    if (status === 'accepted' && jobRequest.offer?.price) {
      try {
        const result = await renovationOffers.acceptOffer({ requestId: id, ownerId: userId });
        return res.json(result.request);
      } catch (err) {
        if (err instanceof renovationOffers.OfferError)
          return res.status(err.status).json(err.body);
        throw err;
      }
    }

    // Accepting opens a chat and posts into it; a block either way stops that (declining still works).
    const { isBlockedBetween, BLOCKED_DEAL } = require('./chatController');
    if (
      status === 'accepted' &&
      (await isBlockedBetween(jobRequest.customerId, jobRequest.providerId))
    ) {
      return res.status(403).json(BLOCKED_DEAL);
    }

    // Compare-and-swap: two concurrent accept/decline calls both passed the check above,
    // so a request could end up accepted and declined (two notifications, two chats).
    const claimed = await JobRequest.findOneAndUpdate(
      { _id: jobRequest._id, providerId: userId, status: 'pending' },
      { $set: { status } }
    );
    if (!claimed) {
      return res.status(400).json({ error: 'Forespørselen er allerede behandlet' });
    }
    jobRequest.status = status;

    if (status === 'accepted') {
      // 1. Create Chat
      // Same direction-agnostic match as createJobRequest — otherwise accepting a
      // request opens a duplicate conversation whenever the owner messaged first.
      let chat = await Chat.findOne({
        serviceId: jobRequest.serviceId,
        $or: [
          { clientId: jobRequest.customerId, providerId: jobRequest.providerId },
          { clientId: jobRequest.providerId, providerId: jobRequest.customerId },
        ],
      });

      if (!chat) {
        chat = await Chat.create({
          clientId: jobRequest.customerId,
          providerId: jobRequest.providerId,
          serviceId: jobRequest.serviceId,
          messages: [
            {
              senderId: jobRequest.providerId,
              text: 'Forespørsel godkjent! Vi kan nå starte samtalen.',
            },
          ],
        });
      }

      const service = await Service.findById(jobRequest.serviceId);

      // 3. Notify the applicant
      await notify({
        userId: jobRequest.customerId,
        senderId: jobRequest.providerId,
        requestId: jobRequest._id,
        type: 'application',
        content: `Søknaden din på "${service.title}" er godkjent`,
        event: 'order_approved',
        payload: { requestId: jobRequest._id, chatId: chat._id },
      });
    } else {
      // Notify Rejection
      await jobRequest.populate('serviceId');
      await notify({
        userId: jobRequest.customerId,
        senderId: jobRequest.providerId,
        requestId: jobRequest._id,
        type: 'application',
        content: `Søknaden din på "${jobRequest.serviceId.title}" ble ikke valgt denne gangen`,
        event: 'request_declined',
        payload: { requestId: jobRequest._id },
      });
    }

    res.json(jobRequest);
  } catch (err) {
    serverError(res, err);
  }
};

/**
 * GET /api/orders/requests/my
 */
exports.getMyJobRequests = async (req, res) => {
  try {
    const userId = req.userId;
    // Clients read the whole array, so the page is generous — but no longer unbounded.
    const { limit, skip } = parsePagination(req.query, { defaultLimit: 100 });
    const requests = await JobRequest.find({
      $or: [{ customerId: userId }, { providerId: userId }],
    })
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate('serviceId')
      .populate('customerId', 'name')
      .populate('providerId', 'name');

    res.json(requests);
  } catch (err) {
    serverError(res, err);
  }
};

/**
 * GET /api/orders
 * Hent alle ordre relatert til bruker (både som kunde og tilbyder)
 */
exports.getAllOrders = async (req, res) => {
  try {
    const userId = req.userId;
    // Clients read the whole array, so the page is generous — but no longer unbounded.
    const { limit, skip } = parsePagination(req.query, { defaultLimit: 100 });

    const orders = await Order.find({
      $or: [{ customerId: userId }, { providerId: userId }],
    })
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate('serviceId')
      .populate('customerId', 'name avatarUrl')
      .populate('providerId', 'name avatarUrl')
      .lean();

    // Email is contact information, and an Order exists from the moment the job is
    // awarded — before any money moves. Populating 'name email' here handed both
    // parties each other's address at `awaiting_payment`, which is precisely the
    // point at which they can agree to settle off-platform. Released only once the
    // payment is confirmed, which is when they legitimately need to reach each other.
    const paidOrderIds = orders.filter((o) => o.paymentStatus === 'paid').map((o) => o._id);

    if (paidOrderIds.length > 0) {
      const contactIds = new Set();
      for (const o of orders) {
        if (o.paymentStatus !== 'paid') continue;
        if (o.customerId?._id) contactIds.add(String(o.customerId._id));
        if (o.providerId?._id) contactIds.add(String(o.providerId._id));
      }
      const contacts = await User.find({ _id: { $in: [...contactIds] } })
        .select('email')
        .lean();
      const emailById = new Map(contacts.map((u) => [String(u._id), u.email]));

      for (const o of orders) {
        if (o.paymentStatus !== 'paid') continue;
        if (o.customerId?._id) o.customerId.email = emailById.get(String(o.customerId._id));
        if (o.providerId?._id) o.providerId.email = emailById.get(String(o.providerId._id));
      }
    }

    res.json(orders);
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
};

/**
 * GET /api/orders/:id
 */
exports.getOrderById = async (req, res) => {
  try {
    const { id } = req.params;

    if (!isValidId(id)) return res.status(400).json({ error: 'Invalid order ID format' });

    const order = await Order.findById(id)
      .populate('serviceId')
      .populate('customerId', 'name')
      .populate('providerId', 'name');

    if (!order) return res.status(404).json({ error: 'Order not found' });

    // Authorization
    if (!authorizeOrderAction(req, order)) {
      return res.status(403).json({ error: 'Not authorized' });
    }

    res.json(order);
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
};

/**
 * REMOVED: POST /api/orders (createOrder)
 *
 * Two problems, either of which is disqualifying:
 *
 *  1. It built the Order with the roles INVERTED. Every other path treats the job
 *     owner as the payer (safepayController: "Service owner is the customer"), but
 *     this set customerId to the CALLER and providerId to the service owner. The
 *     resulting order sat at status 'pending', which confirmPaidSession accepts, so
 *     it was fully payable — a second account could order a stranger's 1 kr listing,
 *     pay it, complete it, and inflate the listing owner's completedJobs and earnings.
 *
 *  2. It required no application, no ownership and no service-status check.
 *
 * No component called it (the useCreateOrderMutation hook existed but was unused).
 * Orders are created by the award flow: POST /api/safepay/create-contract, or
 * POST /api/chats/:chatId/contracts — both of which verify service ownership and
 * derive payer/payee from the service.
 */

/**
 * REMOVED: PATCH /api/orders/:id (updateOrder)
 *
 * Its private statusFlow declared `paid: ['completed']` and authorizeOrderAction
 * accepts EITHER party, so a provider could complete their own paid order: past
 * review, past evidence, and past releasePayoutToProvider. approveAndPayout then
 * refused the customer''s approval as "already completed" and the escrowed money
 * had no remaining route out.
 *
 * Order transitions now go through services/order/orderState.js, which owns the
 * one legality table and refuses any terminal state that would leave captured
 * money unaccounted for. The supported paths are the SafePay flow and the admin
 * routes under /api/admin/orders.
 */

/**
 * GET /api/orders/:id/completed-details
 * Get detailed information for a completed job (order, service, payment, chat, etc.)
 */
exports.getCompletedJobDetails = async (req, res) => {
  try {
    const { id } = req.params; // id is orderId

    if (!isValidId(id)) return res.status(400).json({ error: 'Invalid order ID format' });

    const order = await Order.findById(id)
      .populate('serviceId')
      .populate('customerId', 'name email avatarUrl')
      .populate('providerId', 'name email avatarUrl');

    if (!order) return res.status(404).json({ error: 'Order not found' });

    // Authorization
    if (!authorizeOrderAction(req, order)) {
      return res.status(403).json({ error: 'Not authorized' });
    }

    // Get payment
    const payment = await Payment.findOne({ orderId: id });

    // Get chat messages
    const ChatMessage = require('../models/ChatMessage');
    // Order.customerId is the job OWNER and Order.providerId is the worker, but the
    // chat created by applying stores them the other way round — so this slot-specific
    // lookup returned null for every apply-created conversation and the completed-job
    // view showed no message history at all. Prefer the chat the order already points
    // at; fall back to a direction-agnostic pair match for older orders.
    const chat = order.chatId
      ? await ChatMessage.findById(order.chatId)
      : await ChatMessage.findOne({
          serviceId: order.serviceId._id,
          $or: [
            { clientId: order.customerId._id, providerId: order.providerId._id },
            { clientId: order.providerId._id, providerId: order.customerId._id },
          ],
        });

    // Get all transactions (optional, from Transaction model if exists)
    let transactions = [];
    try {
      const Transaction = require('../models/Transaction');
      transactions = await Transaction.find({ orderId: id }).sort({
        createdAt: -1,
      });
    } catch (e) {
      // Transaction model might not exist, ignore
    }

    // Contact details only once the job is paid — the same rule as the order list. Before that
    // this endpoint handed both parties each other's email (security review C3).
    const out = order.toObject();
    if (out.paymentStatus !== 'paid') {
      for (const party of [out.customerId, out.providerId])
        if (party && typeof party === 'object') delete party.email;
    }

    res.json({
      order: out,
      service: out.serviceId,
      customer: out.customerId,
      provider: out.providerId,
      payment,
      chat,
      transactions,
      timeline: order.history,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
};

/**
 * REMOVED: DELETE /api/orders/:id (deleteOrder)
 *
 * Set status to cancelled from ANY state — including paid, in_progress and
 * ready_for_review — with no refund, no payout and no dispute check, available to
 * either party. Cancelling a paid order is now only reachable through the dispute
 * resolution flow, which records where the money went.
 */
