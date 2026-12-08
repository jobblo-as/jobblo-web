const Service = require('../../models/Service');
const Order = require('../../models/Order');
const mongoose = require('mongoose');
const { evaluateListingCapabilities } = require('../../utils/listingCapabilities');
const {
  SERVICE_LIMITS,
  validateServiceFields,
  pickContactUpdates,
  norwegianPhone,
} = require('./serviceHelpers');
const { inputOrServerError } = require('../../utils/serverError');
const { isOurPublicBlobUrl } = require('../../utils/azureUpload');
const { knownJobType } = require('../../utils/aiSmartFill');
const { parseProject } = require('../../services/renovation/project');
// Body image URLs (no files uploaded in this request) must be our own public uploads, never a
// private-container (evidence) URL, which responses sign; at most MAX_IMAGES per listing.
// `kept` are URLs already on the listing (may predate this rule).
/** true / false from JSON or a multipart form ('true' / 'false'); undefined for anything else. */
const parseFlag = (v) =>
  v === true || v === 'true' ? true : v === false || v === 'false' ? false : undefined;

const MAX_IMAGES = 6;
const bodyImageError = (images, kept = []) => {
  const list = [].concat(images || []);
  if (list.length + kept.length > MAX_IMAGES) return `Maks ${MAX_IMAGES} bilder per oppdrag.`;
  if (
    list.some((url) => typeof url !== 'string' || (!kept.includes(url) && !isOurPublicBlobUrl(url)))
  )
    return 'Bilde-URL er ikke tillatt. Last opp bildet først.';
  return null;
};

/** Writing listings: create, update and delete (with the capability guards). */

/** A client checklist (array or JSON string) → `{ items: [{ id, text }] }` or `{ error }`. */
function parseChecklist(raw) {
  let list;
  try {
    list = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    list = null;
  }
  if (!Array.isArray(list)) return { error: 'Sjekklisten kunne ikke leses.' };
  if (list.length > SERVICE_LIMITS.MAX_CHECKLIST_ITEMS) {
    return { error: `Sjekklisten kan ha maks ${SERVICE_LIMITS.MAX_CHECKLIST_ITEMS} punkter.` };
  }
  return {
    items: list.map((item) => ({
      id: item?.id,
      text: String(item?.text ?? '').slice(0, SERVICE_LIMITS.CHECKLIST_TEXT_MAX),
    })),
  };
}
exports.parseChecklist = parseChecklist;

const jsonArray = (value) => {
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

/**
 * "Bilder": the order the owner chose. `imageOrder` lists each photo as its URL, or `new:<i>`
 * for the i-th file of this request.
 * Only photos already on the listing are placed and none is dropped (unlisted ones keep their
 * place at the end). Returns null when the client sent no order (older clients, the app).
 */
function imageLayout({ images = [], imageMetadata = [] }, body, newUrls) {
  const order = jsonArray(body?.imageOrder);
  if (!order) return null;
  const known = new Set(images);
  const placed = [];
  order.forEach((token) => {
    const url =
      typeof token === 'string' && /^new:\d+$/.test(token)
        ? newUrls[Number(token.slice(4))]
        : token;
    if (!known.has(url) || placed.includes(url)) return;
    placed.push(url);
  });
  const ordered = [...placed, ...images.filter((url) => !placed.includes(url))];
  const rank = (url) => ordered.indexOf(url);
  return {
    images: ordered,
    // The share card takes the first entry's ogUrl: keep it on the first photo.
    imageMetadata: [...imageMetadata].sort((a, b) => rank(a.url) - rank(b.url)),
  };
}
exports.imageLayout = imageLayout;

/**
 * Photos already uploaded with the poster's own draft ("Dine utkast"), by the URLs the form
 * placed in `imageOrder`: those are published as they are, not uploaded again. Only the
 * draft's server-written list is trusted, never a URL from the body alone.
 */
async function draftImagesFor(userId, draftId, body) {
  const order = jsonArray(body?.imageOrder);
  if (!order || !mongoose.Types.ObjectId.isValid(String(draftId || ''))) return [];
  const draft = await require('../../models/JobDraft')
    .findOne({ _id: draftId, user: userId })
    .select('images')
    .lean();
  return (draft?.images || []).filter((image) => order.includes(image.url));
}
exports.draftImagesFor = draftImagesFor;

/** The renovation plan on the poster's own draft (from the planner), re-checked; else undefined. */
async function draftRenovationFor(userId, draftId) {
  if (!mongoose.Types.ObjectId.isValid(String(draftId || ''))) return undefined;
  const draft = await require('../../models/JobDraft')
    .findOne({ _id: draftId, user: userId })
    .select('renovation')
    .lean();
  return draft?.renovation ? parseProject(draft.renovation).project : undefined;
}

// ------------------- Create Service -------------------

exports.createService = async (req, res) => {
  try {
    const userId = req.userId;
    const {
      images,
      // Never trusted from the client: metadata names the blobs a delete removes, so
      // it is only ever built from this request's own uploads (req.files) below.
      imageMetadata: _ignoredClientImageMetadata,
      countyCode,
      municipalityCode,
      areaCode,
      checklist,
      contactPhone,
      contactEmail,
      ...serviceData
    } = req.body;

    if (!mongoose.Types.ObjectId.isValid(userId))
      return res.status(400).json({ error: 'Invalid user ID format' });

    const User = require('../../models/User');
    const user = await User.findById(userId);
    if (!user) return res.status(404).json({ error: 'User not found' });

    // Normalize address
    if (serviceData.location?.address && !serviceData.location.city) {
      const [addr, city] = serviceData.location.address.split(',').map((s) => s.trim());
      serviceData.location.address = addr || '';
      serviceData.location.city = city || '';
    }

    const fieldError = validateServiceFields(req.body);
    if (fieldError) return res.status(400).json({ error: fieldError });

    // A job needs a number to reach the poster on: the one typed in the form, else the
    // profile's. Without either it is not posted (the web and app forms say so first).
    const phone = norwegianPhone(contactPhone) || norwegianPhone(user.phone);
    if (!phone)
      return res.status(400).json({
        error: 'Legg til et gyldig telefonnummer (8 siffer) før du legger ut oppdraget.',
        code: 'PHONE_REQUIRED',
      });

    // Validate paymentType & price (especially Anbud estimated budget)
    const priceNum = Number(serviceData.price);
    if (serviceData.paymentType === 'Anbud') {
      if (
        serviceData.price === undefined ||
        serviceData.price === null ||
        isNaN(priceNum) ||
        priceNum <= 0
      ) {
        return res
          .status(400)
          .json({ error: 'Anbud oppdrag må ha et antatt budsjett større enn 0 kr' });
      }
    } else if (serviceData.paymentType === 'Fastpris') {
      if (
        serviceData.price === undefined ||
        serviceData.price === null ||
        isNaN(priceNum) ||
        priceNum <= 0
      ) {
        return res.status(400).json({ error: 'Fastpris oppdrag må ha en pris større enn 0 kr' });
      }
    } else if (serviceData.paymentType === 'Timepris') {
      const hourlyNum = Number(serviceData.hourlyRate || serviceData.price);
      if (isNaN(hourlyNum) || hourlyNum <= 0) {
        return res
          .status(400)
          .json({ error: 'Timepris oppdrag må ha en timepris større enn 0 kr' });
      }
    }

    // defaults
    serviceData.status = serviceData.status || 'open';
    serviceData.equipment = serviceData.equipment || 'utstyrfri';

    serviceData.urgent = false;

    // Add images from Multer (Azure)
    if (req.files && req.files.length > 0) {
      serviceData.images = req.files.map((file) => file.path);
      serviceData.imageMetadata = req.files.map((file) => ({
        url: file.path,
        blobName: file.filename,
        ogUrl: file.ogPath,
        ogBlobName: file.ogFilename,
        uploadedAt: new Date(),
      }));
    } else {
      // Fallback to body image URLs (backwards compatibility). No metadata: a URL
      // alone carries no authority to delete anything.
      const imageError = images && bodyImageError(images);
      if (imageError) return res.status(400).json({ error: imageError });
      if (images) serviceData.images = [].concat(images);
    }
    const fromDraft = await draftImagesFor(userId, req.body.draftId, req.body);
    if (fromDraft.length) {
      serviceData.images = [...(serviceData.images || []), ...fromDraft.map((i) => i.url)];
      serviceData.imageMetadata = [
        ...(serviceData.imageMetadata || []),
        ...fromDraft.map((i) => ({ ...i, uploadedAt: new Date() })),
      ];
      if (serviceData.images.length > MAX_IMAGES)
        return res.status(400).json({ error: `Maks ${MAX_IMAGES} bilder per oppdrag.` });
    }
    const createLayout = imageLayout(
      serviceData,
      req.body,
      (req.files || []).map((file) => file.path)
    );
    if (createLayout) Object.assign(serviceData, createLayout);

    // Parse checklist (frontend sends it as JSON string)
    // Swallowing a bad checklist created the job with an EMPTY one and returned 201, so
    // the poster believed it was saved and the contract later had nothing to tick off.
    let parsedChecklist = [];
    if (checklist) {
      const parsed = parseChecklist(checklist);
      if (parsed.error) return res.status(400).json({ error: parsed.error });
      parsedChecklist = parsed.items.map((item) => ({
        ...item,
        checked: false,
        checkedBy: null,
        checkedAt: null,
      }));
    }

    // Whitelist what a client may set.
    //
    // This used to spread the un-filtered rest of req.body straight into create, so a
    // client could set `promoted: true` (a paid placement), inflate `views`, or choose
    // its own `status`. The UPDATE path was hardened with a whitelist; create was not.
    const SERVICE_CREATABLE_FIELDS = [
      'title',
      'description',
      'price',
      'hourlyRate',
      'paymentType',
      'location',
      'categories',
      'tags',
      'duration',
      'fromDate',
      'toDate',
      'equipment',
      'maxApplicants',
      'images',
      'imageMetadata', // only ever set from req.files above
      'urgent',
      'jobType',
    ];
    const safeServiceData = {};
    // "Betal trygt med SafePay": a multipart form sends it as the string 'true' / 'false'.
    const safePayPreferred = parseFlag(serviceData.safePayPreferred);
    if (safePayPreferred !== undefined) safeServiceData.safePayPreferred = safePayPreferred;
    for (const field of SERVICE_CREATABLE_FIELDS) {
      if (serviceData[field] !== undefined) safeServiceData[field] = serviceData[field];
    }
    if (safeServiceData.jobType !== undefined)
      safeServiceData.jobType = knownJobType(safeServiceData.jobType);

    const renovation = await draftRenovationFor(userId, req.body.draftId);

    const service = await Service.create({
      ...safeServiceData,
      renovation,
      ...pickContactUpdates(req.body),
      contactPhone: phone,
      userId,
      countyCode,
      municipalityCode,
      areaCode,
      checklist: parsedChecklist,
      // Never client-supplied.
      status: 'open',
      promoted: false,
      views: 0,
    });

    // Hast paid on "Nesten ferdig" before publishing: urgent only if that payment is this
    // user's, confirmed by Stripe and not used for another job.
    if (
      req.body.urgentPurchaseId &&
      (await require('../../services/urgentPurchase').consumeUrgentPurchase({
        userId,
        purchaseId: req.body.urgentPurchaseId,
        serviceId: service._id,
      }))
    ) {
      Object.assign(service, require('../../services/urgentPurchase').urgentMark());
      await service.save();
    }

    // Promotion reserved with Vipps on "Nesten ferdig": taken now and the job promoted, only if
    // that reservation is this user's and unused (services/promotion). Never blocks publishing.
    if (typeof req.body.promotionReference === 'string' && req.body.promotionReference) {
      const promotion = await require('../../services/promotion/promotion').consumePromotion({
        userId,
        reference: req.body.promotionReference,
        serviceId: service._id,
      });
      if (promotion.status === 'paid')
        Object.assign(service, { promoted: true, promotedUntil: promotion.promotedUntil });
    }

    res.status(201).json(service);
  } catch (err) {
    inputOrServerError(res, err);
  }
};

// ------------------- Update Service -------------------

exports.updateService = async (req, res) => {
  try {
    const id = req.params.id;

    if (!mongoose.Types.ObjectId.isValid(id))
      return res.status(400).json({ error: 'Invalid service ID format' });

    const service = await Service.findById(id);
    if (!service) return res.status(404).json({ error: 'Service not found' });

    if (service.userId.toString() !== req.userId) {
      return res.status(403).json({ error: 'Unauthorized' });
    }

    /**
     * Same gate as delete. Editing a listing that already has a contract rewrites the
     * terms the other party agreed to -- price, scope and dates are exactly the fields
     * this endpoint accepts -- after they have committed, and in the paid case after
     * the money is in escrow.
     */
    const capabilities = await loadCapabilities(service);
    if (!capabilities.canEdit) {
      return res.status(409).json({
        error: capabilities.blockedReason,
        code: capabilities.blockedCode,
        blockingStatus: capabilities.blockingStatus,
      });
    }

    // Validate paymentType & price if being updated
    const updatedPaymentType = req.body.paymentType || service.paymentType;
    const updatedPrice = req.body.price !== undefined ? Number(req.body.price) : service.price;
    if (updatedPaymentType === 'Anbud') {
      if (!updatedPrice || isNaN(updatedPrice) || updatedPrice <= 0) {
        return res
          .status(400)
          .json({ error: 'Anbud oppdrag må ha et antatt budsjett større enn 0 kr' });
      }
    } else if (updatedPaymentType === 'Fastpris') {
      if (!updatedPrice || isNaN(updatedPrice) || updatedPrice <= 0) {
        return res.status(400).json({ error: 'Fastpris oppdrag må ha en pris større enn 0 kr' });
      }
    } else if (updatedPaymentType === 'Timepris') {
      const updatedHourly =
        req.body.hourlyRate !== undefined ? Number(req.body.hourlyRate) : service.hourlyRate;
      if (!updatedHourly || isNaN(updatedHourly) || updatedHourly <= 0) {
        return res
          .status(400)
          .json({ error: 'Timepris oppdrag må ha en timepris større enn 0 kr' });
      }
    }

    // Split "address, city"
    if (req.body.location?.address && !req.body.location.city) {
      const [addr, city] = req.body.location.address.split(',').map((s) => s.trim());
      req.body.location.address = addr || '';
      req.body.location.city = city || '';
    }

    // ⭐ HANDLE IMAGE DELETION
    // Only entries already on THIS listing are candidates; the blobs themselves are
    // removed after the save (deleteListingImage verifies each one first).
    const removedImageMetadata = [];
    if (req.body.imagesToDelete) {
      const toDelete = Array.isArray(req.body.imagesToDelete)
        ? req.body.imagesToDelete
        : [req.body.imagesToDelete];

      for (const imageUrl of toDelete) {
        if (typeof imageUrl !== 'string') continue;
        removedImageMetadata.push(...service.imageMetadata.filter((m) => m.url === imageUrl));
        service.images = service.images.filter((url) => url !== imageUrl);
        service.imageMetadata = service.imageMetadata.filter((m) => m.url !== imageUrl);
      }
    }

    // ⭐ MERGE existing + new images (handle Multer files)
    if (req.files && req.files.length > 0) {
      const newImageUrls = req.files.map((file) => file.path);
      const newImageMetadata = req.files.map((file) => ({
        url: file.path,
        blobName: file.filename,
        ogUrl: file.ogPath,
        ogBlobName: file.ogFilename,
        uploadedAt: new Date(),
      }));

      service.images = [...service.images, ...newImageUrls];
      service.imageMetadata = [...service.imageMetadata, ...newImageMetadata];
    } else if (req.body.images) {
      // Fallback for body image URLs. Client imageMetadata is ignored — see createService.
      // [].concat: a single URL arrives as a string, and spreading it added one "image"
      // per character. URLs already on the listing are not added twice.
      const added = [].concat(req.body.images).filter((url) => !service.images.includes(url));
      const imageError = added.length > 0 && bodyImageError(added, service.images);
      if (imageError) return res.status(400).json({ error: imageError });
      service.images = [...service.images, ...added];
    }

    const editLayout = imageLayout(
      service,
      req.body,
      (req.files || []).map((file) => file.path)
    );
    if (editLayout) Object.assign(service, editLayout);

    // ⭐ HANDLE CHECKLIST UPDATE
    // Same parser and caps as create: a non-array 500'd on .map, and errors were swallowed.
    if (req.body.checklist) {
      const parsed = parseChecklist(req.body.checklist);
      if (parsed.error) return res.status(400).json({ error: parsed.error });
      // Update checklist, preserving existing checked state if available
      service.checklist = parsed.items.map((newItem) => {
        const existingItem = service.checklist.find((item) => item.id === newItem.id);
        return {
          ...newItem,
          checked: existingItem ? existingItem.checked : false,
          checkedBy: existingItem ? existingItem.checkedBy : null,
          checkedAt: existingItem ? existingItem.checkedAt : null,
        };
      });
    }

    // Whitelist, mirroring the allowedUpdates pattern in userController.
    //
    // This used to be `Object.assign(service, otherFields)` with everything the
    // client sent. `otherFields` still carried `status`, `userId`, `promoted`,
    // `urgent` and `views`, so the owner could PUT {"promoted":true,"urgent":true}
    // for free promotion, re-open a job that already had a paid contract with
    // {"status":"open"}, or hand the listing to someone else with a new userId.
    const SERVICE_UPDATABLE_FIELDS = [
      'title',
      'description',
      'price',
      'hourlyRate',
      'paymentType',
      'location',
      'categories',
      'tags',
      'duration',
      'fromDate',
      'toDate',
      'equipment',
      'maxApplicants',
      'customerType',
      'jobType',
    ];

    // Same bounds as create, applied to whichever fields this edit actually sends.
    const editError = validateServiceFields(req.body, { partial: true });
    if (editError) return res.status(400).json({ error: editError });

    for (const field of SERVICE_UPDATABLE_FIELDS) {
      if (req.body[field] !== undefined) service[field] = req.body[field];
    }
    if (req.body.jobType !== undefined) service.jobType = knownJobType(req.body.jobType);
    const safePayPreferred = parseFlag(req.body.safePayPreferred);
    if (safePayPreferred !== undefined) service.safePayPreferred = safePayPreferred;
    Object.assign(service, pickContactUpdates(req.body));

    // `urgent` is bought ("Hast", services/urgentPurchase.js), never set by an edit: the
    // body's value is ignored, so saving the edit form keeps a paid Haster mark.

    const { countyCode, municipalityCode, areaCode } = req.body;
    if (countyCode !== undefined) service.countyCode = countyCode;
    if (municipalityCode !== undefined) service.municipalityCode = municipalityCode;
    if (areaCode !== undefined) service.areaCode = areaCode;

    await service.save();

    // After the save: a failed save must not leave the listing pointing at deleted blobs.
    const { deleteListingImage } = require('../../utils/azureUpload');
    for (const meta of removedImageMetadata) await deleteListingImage(meta, service._id);

    res.json(service);
  } catch (err) {
    console.error(err);
    if (err.name === 'ValidationError') return res.status(400).json({ error: err.message });
    res.status(500).json({ error: 'Server error' });
  }
};

// ------------------- Delete Service -------------------

/**
 * Load the orders attached to a listing and work out what its owner may do with it.
 *
 * Both the edit and the delete endpoint call this before writing. The same evaluation
 * is attached to every listing in getMyPostedServices, so in normal use the interface
 * has already explained the situation and never offers the action -- this is the check
 * that makes that true rather than merely presentational.
 */
async function loadCapabilities(service) {
  const orders = await Order.find({ serviceId: service._id }).select('status').lean();
  return evaluateListingCapabilities({ service, orders });
}

exports.deleteService = async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id))
      return res.status(400).json({ error: 'Invalid service ID format' });

    const service = await Service.findById(id);
    if (!service) return res.status(404).json({ error: 'Service not found' });

    if (service.userId.toString() !== req.userId) {
      return res.status(403).json({ error: 'Unauthorized' });
    }

    /**
     * Refuse when the listing is tied to a live commitment.
     *
     * This used to check ownership and nothing else, so an owner could delete a
     * listing with a paid SafePay escrow, work in progress or an open dispute against
     * it. The Order survives pointing at a `serviceId` that no longer resolves, and so
     * does every Review carrying it -- the provider's order page and the customer's
     * approval page lose the job they describe while the money is still held.
     */
    const capabilities = await loadCapabilities(service);
    if (!capabilities.canDelete) {
      return res.status(409).json({
        error: capabilities.blockedReason,
        code: capabilities.blockedCode,
        blockingStatus: capabilities.blockingStatus,
      });
    }

    await service.deleteOne();

    // ⭐ DELETE THIS LISTING'S OWN IMAGES FROM AZURE (verified per blob; after the
    // document is gone so a failed delete never leaves it pointing at missing files).
    const { deleteListingImage } = require('../../utils/azureUpload');
    for (const meta of service.imageMetadata || []) await deleteListingImage(meta, service._id);

    // Cascade cleanup: delete Orders and Reviews referencing this service.
    // Orders are not deleted but cancelled to preserve audit trail of completed work.
    try {
      const cancelledOrders = await require('../../models/Order').updateMany(
        { serviceId: id, status: { $in: ['pending', 'accepted'] } },
        { $set: { status: 'cancelled', cancelledAt: new Date() } }
      );
      if (cancelledOrders.modifiedCount > 0) {
        console.log(
          `deleteService: cancelled ${cancelledOrders.modifiedCount} pending orders for service ${id}`
        );
      }
    } catch (orderErr) {
      console.error('Order cascade cancel on service delete failed:', orderErr.message);
    }

    // Delete all Reviews for this service. Reviews become meaningless once the service
    // is gone, and preserving them orphaned clutters the database.
    try {
      const deletedReviews = await require('../../models/Review').deleteMany({ serviceId: id });
      if (deletedReviews.deletedCount > 0) {
        console.log(
          `deleteService: deleted ${deletedReviews.deletedCount} reviews for service ${id}`
        );
      }
    } catch (reviewErr) {
      console.error('Review cascade delete on service delete failed:', reviewErr.message);
    }

    res.json({ message: 'Service deleted' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
};

Object.assign(exports, { loadCapabilities });
