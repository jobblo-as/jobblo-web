const { hashPassword } = require('../../utils/passwordUtils');
const User = require('../../models/User');
const Session = require('../../models/Session');
const {
  asyncHandler,
  sendSuccess,
  sendError,
  buildPagination,
} = require('../../utils/apiResponse');
const { parsePagination, parseObjectId, parseSort, parseDate } = require('../../utils/pagination');
const { logActivity } = require('../../services/admin/activityService');
const { queryString } = require('../../utils/devQuery');

// Allowed role values — canonical set (used for filtering).
const ALL_ROLES = ['user', 'provider', 'company', 'superAdmin', 'developer'];
// What a new account may be created with: never superAdmin.
const ASSIGNABLE_ROLES = ALL_ROLES.filter((r) => r !== 'superAdmin');
// What an existing account may be changed to. superAdmin only behind step-up (an emailed
// one-time code), enforced on the route by requireStepUpForSuperAdmin.
const CHANGEABLE_ROLES = ALL_ROLES;

// Fields never returned in user lists or details
const SENSITIVE_SELECT = '-password -passwordResetToken -passwordResetExpires';

// Allowed sort fields for users list
const SORT_FIELDS = ['name', 'email', 'createdAt', 'lastLogin', 'role'];

/**
 * GET /api/admin/users
 * Server-side paginated, searchable, filterable user list.
 */
const getUsers = asyncHandler(async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query);
  const sort = parseSort(req.query.sortBy, req.query.sortOrder, SORT_FIELDS, 'createdAt');

  const query = { isDeleted: { $ne: true } };

  if (req.query.search) {
    const escaped = queryString(req.query.search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    query.$or = [
      { name: { $regex: escaped, $options: 'i' } },
      { email: { $regex: escaped, $options: 'i' } },
      { phone: { $regex: escaped, $options: 'i' } },
    ];
  }

  if (req.query.role && ALL_ROLES.includes(req.query.role)) {
    query.role = req.query.role;
  }

  if (
    req.query.accountStatus &&
    // 'deactivated': accounts the users deleted themselves (anonymised), now findable.
    ['active', 'inactive', 'verified', 'deactivated'].includes(req.query.accountStatus)
  ) {
    query.accountStatus = req.query.accountStatus;
    // Anonymised accounts are also isDeleted; the filter would otherwise always be empty.
    if (req.query.accountStatus === 'deactivated') delete query.isDeleted;
  }

  if (req.query.verified === 'true') query.verified = true;
  if (req.query.verified === 'false') query.verified = false;

  const dateFrom = parseDate(req.query.dateFrom);
  const dateTo = parseDate(req.query.dateTo);
  if (dateFrom || dateTo) {
    query.createdAt = {};
    if (dateFrom) query.createdAt.$gte = dateFrom;
    if (dateTo) query.createdAt.$lte = new Date(dateTo.setHours(23, 59, 59, 999));
  }

  // Also filter for archived/deleted when explicitly requested
  if (req.query.showDeleted === 'true') {
    delete query.isDeleted;
    query.isDeleted = true;
  }

  const [total, users] = await Promise.all([
    User.countDocuments(query),
    User.find(query).select(SENSITIVE_SELECT).sort(sort).skip(skip).limit(limit).lean(),
  ]);

  return sendSuccess(res, { users }, 'Brukere hentet.', buildPagination(total, page, limit));
});

/**
 * POST /api/admin/users
 * Create a new user. Role cannot be set to superAdmin through this endpoint.
 */
const createUser = asyncHandler(async (req, res) => {
  const { name, email, phone, password, role } = req.body;

  if (!name || !email || !password) {
    return sendError(res, 'Navn, e-post og passord er påkrevd.', 400);
  }

  if (role && !ASSIGNABLE_ROLES.includes(role)) {
    return sendError(res, `Ugyldig rolle. Tillatte roller: ${ASSIGNABLE_ROLES.join(', ')}.`, 400);
  }

  const existing = await User.findOne({ email: email.toLowerCase().trim() });
  if (existing) {
    return sendError(res, 'E-postadressen er allerede registrert.', 409);
  }

  const hashed = await hashPassword(password);
  const newUser = await User.create({
    name: name.trim(),
    email: email.toLowerCase().trim(),
    phone: phone?.trim() || undefined,
    password: hashed,
    role: role || 'user',
  });

  await logActivity({
    adminId: req.user._id,
    action: 'user_created',
    targetModel: 'User',
    targetId: newUser._id,
    description: `Admin opprettet bruker: ${newUser.email}`,
    metadata: { role: newUser.role },
    ip: req.ip,
    userAgent: req.headers['user-agent'],
  });

  const safeUser = newUser.toObject();
  delete safeUser.password;
  delete safeUser.passwordResetToken;
  delete safeUser.passwordResetExpires;

  return sendSuccess(res, { user: safeUser }, 'Bruker opprettet.', null, 201);
});

/**
 * GET /api/admin/users/:id
 * User detail without sensitive fields.
 */
const getUserById = asyncHandler(async (req, res) => {
  const id = parseObjectId(req.params.id);
  if (!id) return sendError(res, 'Ugyldig bruker-ID.', 400);

  const user = await User.findOne({ _id: id, isDeleted: { $ne: true } })
    .select(SENSITIVE_SELECT)
    .lean();

  if (!user) return sendError(res, 'Bruker ikke funnet.', 404);

  return sendSuccess(res, { user });
});

/**
 * Granting superAdmin needs a fresh step-up token (X-Step-Up-Token, from the same emailed
 * code flow as the developer dashboard, bound to this admin and login session). Every other
 * role change goes through as before.
 */
const requireStepUpForSuperAdmin = (req, res, next) => {
  if (req.body?.role !== 'superAdmin') return next();
  return require('../../services/developer/stepUp').requireStepUp(req, res, () => {
    req.stepUpVerified = true;
    next();
  });
};

/**
 * PUT /api/admin/users/:id/role
 * Change a user's role. superAdmin only with step-up (requireStepUpForSuperAdmin), never to an
 * inactive account. Cannot change own role.
 * Cannot remove the last superAdmin.
 */
const changeUserRole = asyncHandler(async (req, res) => {
  const id = parseObjectId(req.params.id);
  if (!id) return sendError(res, 'Ugyldig bruker-ID.', 400);

  const { role } = req.body;
  if (typeof role !== 'string' || !CHANGEABLE_ROLES.includes(role)) {
    return sendError(
      res,
      `Ugyldig rolle. Tilgjengelige roller: ${CHANGEABLE_ROLES.join(', ')}.`,
      400
    );
  }

  // Second lock: the controller itself never grants superAdmin unless the guard ran.
  if (role === 'superAdmin' && req.stepUpVerified !== true) {
    return sendError(res, 'Bekreft med engangskode først.', 401);
  }

  // Prevent demoting self
  if (id.equals(req.user._id)) {
    return sendError(res, 'Du kan ikke endre din egen rolle.', 403);
  }

  const targetUser = await User.findById(id)
    .select('role name email isDeleted accountStatus')
    .lean();
  if (!targetUser || targetUser.isDeleted) {
    return sendError(res, 'Bruker ikke funnet.', 404);
  }
  if (role === 'superAdmin' && targetUser.accountStatus === 'inactive') {
    return sendError(res, 'En deaktivert konto kan ikke bli superadmin.', 400);
  }

  const prevRole = targetUser.role;

  // If the target is a superAdmin, prevent demotion if they are the last one
  if (prevRole === 'superAdmin') {
    const superAdminCount = await User.countDocuments({
      role: 'superAdmin',
      isDeleted: { $ne: true },
    });
    if (superAdminCount <= 1) {
      return sendError(res, 'Kan ikke endre rollen til den siste superadmin.', 403);
    }
  }

  const updated = await User.findByIdAndUpdate(
    id,
    { role },
    { new: true, runValidators: true }
  ).select(SENSITIVE_SELECT);

  if (!updated) return sendError(res, 'Bruker ikke funnet.', 404);

  await logActivity({
    adminId: req.user._id,
    action: 'role_change',
    targetModel: 'User',
    targetId: id,
    description: `Rolle endret fra "${prevRole}" til "${role}" for ${targetUser.email}`,
    metadata: { prevRole, newRole: role },
    ip: req.ip,
    userAgent: req.headers['user-agent'],
  });

  return sendSuccess(res, { user: updated }, 'Brukerrolle oppdatert.');
});

/**
 * PUT /api/admin/users/:id/status
 * Activate or deactivate a user account.
 */
const updateUserStatus = asyncHandler(async (req, res) => {
  const id = parseObjectId(req.params.id);
  if (!id) return sendError(res, 'Ugyldig bruker-ID.', 400);

  const { accountStatus } = req.body;
  if (!accountStatus || !['active', 'inactive', 'verified'].includes(accountStatus)) {
    return sendError(
      res,
      'Ugyldig kontostatus. Tillatte verdier: active, inactive, verified.',
      400
    );
  }

  if (id.equals(req.user._id)) {
    return sendError(res, 'Du kan ikke endre din egen kontostatus.', 403);
  }

  // Never on an account the user deleted themselves (anonymised): that used to revive it.
  const user = await User.findOneAndUpdate(
    { _id: id, accountStatus: { $ne: 'deactivated' } },
    accountStatus === 'inactive'
      ? { accountStatus, deactivatedAt: new Date(), deactivatedBy: req.user._id }
      : { accountStatus, deactivatedAt: null, deactivatedBy: null },
    { new: true }
  ).select(SENSITIVE_SELECT);

  if (!user) return sendAnonymisedOrMissing(res, id);

  if (accountStatus === 'inactive') await Session.deleteMany({ userId: id });

  const action = accountStatus === 'inactive' ? 'user_deactivated' : 'user_activated';
  await logActivity({
    adminId: req.user._id,
    action,
    targetModel: 'User',
    targetId: id,
    description: `Kontostatus satt til "${accountStatus}" for ${user.email}`,
    metadata: { accountStatus },
    ip: req.ip,
    userAgent: req.headers['user-agent'],
  });

  return sendSuccess(res, { user }, 'Kontostatus oppdatert.');
});

/**
 * PUT /api/admin/users/:id/verify
 * Mark a user as verified.
 */
const verifyUser = asyncHandler(async (req, res) => {
  const id = parseObjectId(req.params.id);
  if (!id) return sendError(res, 'Ugyldig bruker-ID.', 400);

  // Verifying is not reactivating: `accountStatus` moves to 'verified' only from 'active'.
  // It used to be set whatever it was, so verifying a deactivated ('inactive') account
  // let it log in again.
  // Nor is an anonymised (deleted) account verified: it is no longer a person.
  const target = await User.findById(id).select('isDeleted accountStatus').lean();
  if (!target) return sendError(res, 'Bruker ikke funnet.', 404);
  if (target.isDeleted || target.accountStatus === 'deactivated') {
    return sendError(res, 'En slettet (anonymisert) konto kan ikke verifiseres.', 409);
  }
  const found = await User.findOneAndUpdate(
    { _id: id, isDeleted: { $ne: true }, accountStatus: { $ne: 'deactivated' } },
    { verified: true }
  ).select('_id');
  if (!found) return sendError(res, 'En slettet (anonymisert) konto kan ikke verifiseres.', 409);
  await User.updateOne({ _id: id, accountStatus: 'active' }, { accountStatus: 'verified' });
  const user = await User.findById(id).select(SENSITIVE_SELECT);

  await logActivity({
    adminId: req.user._id,
    action: 'user_verified',
    targetModel: 'User',
    targetId: id,
    description: `Bruker verifisert: ${user.email}`,
    ip: req.ip,
    userAgent: req.headers['user-agent'],
  });

  return sendSuccess(res, { user }, 'Bruker verifisert.');
});

/**
 * DELETE /api/admin/users/:id
 * Deactivate the account without deleting the user or historical data.
 * Cannot delete self or the last superAdmin.
 */
const softDeleteUser = asyncHandler(async (req, res) => {
  const id = parseObjectId(req.params.id);
  if (!id) return sendError(res, 'Ugyldig bruker-ID.', 400);

  // Cannot delete self
  if (id.equals(req.user._id)) {
    return sendError(res, 'Du kan ikke slette din egen konto.', 403);
  }

  const targetUser = await User.findById(id).select('role name email isDeleted').lean();
  if (!targetUser || targetUser.isDeleted) {
    return sendError(res, 'Bruker ikke funnet.', 404);
  }

  // Cannot delete the last superAdmin
  if (targetUser.role === 'superAdmin') {
    const superAdminCount = await User.countDocuments({
      role: 'superAdmin',
      isDeleted: { $ne: true },
    });
    if (superAdminCount <= 1) {
      return sendError(res, 'Kan ikke slette den siste superadmin.', 403);
    }
  }

  await User.findByIdAndUpdate(id, {
    accountStatus: 'inactive',
    deactivatedAt: new Date(),
    deactivatedBy: req.user._id,
  });
  await Session.deleteMany({ userId: id });

  await logActivity({
    adminId: req.user._id,
    action: 'user_deactivated',
    targetModel: 'User',
    targetId: id,
    description: `Bruker deaktivert: ${targetUser.email}`,
    metadata: { role: targetUser.role },
    ip: req.ip,
    userAgent: req.headers['user-agent'],
  });

  return sendSuccess(res, {}, 'Bruker deaktivert. Historiske data er beholdt.');
});

/** 409 for an anonymised (self-deleted) account, else 404. */
async function sendAnonymisedOrMissing(res, id) {
  const existing = await User.findById(id).select('accountStatus').lean();
  if (existing?.accountStatus === 'deactivated') {
    return sendError(
      res,
      'Brukeren slettet kontoen selv og er anonymisert. Statusen kan ikke endres.',
      409
    );
  }
  return sendError(res, 'Bruker ikke funnet.', 404);
}

const reactivateUser = asyncHandler(async (req, res) => {
  const id = parseObjectId(req.params.id);
  if (!id) return sendError(res, 'Ugyldig bruker-ID.', 400);
  if (id.equals(req.user._id))
    return sendError(res, 'Du kan ikke endre din egen kontostatus.', 403);

  const user = await User.findOneAndUpdate(
    { _id: id, accountStatus: { $ne: 'deactivated' } },
    { accountStatus: 'active', deactivatedAt: null, deactivatedBy: null },
    { new: true }
  ).select(SENSITIVE_SELECT);
  if (!user) return sendAnonymisedOrMissing(res, id);
  await Session.deleteMany({ userId: id });
  return sendSuccess(res, { user }, 'Bruker aktivert. Logg inn på nytt.');
});

/**
 * PUT /api/admin/users/:id/restore
 * Restore a soft-deleted user.
 */
const restoreUser = asyncHandler(async (req, res) => {
  const id = parseObjectId(req.params.id);
  if (!id) return sendError(res, 'Ugyldig bruker-ID.', 400);

  // Only an archived account comes back. One the user deleted themselves was anonymised
  // ('deactivated': name, e-mail and profile wiped, financial history kept); restoring it
  // revived an empty "Slettet bruker" account that could be signed in to.
  const user = await User.findOneAndUpdate(
    { _id: id, isDeleted: true, accountStatus: { $ne: 'deactivated' } },
    { isDeleted: false, deletedAt: null, accountStatus: 'active' },
    { new: true }
  ).select(SENSITIVE_SELECT);

  if (!user) {
    const existing = await User.findById(id).select('isDeleted accountStatus').lean();
    if (!existing) return sendError(res, 'Bruker ikke funnet.', 404);
    if (existing.accountStatus === 'deactivated') {
      return sendError(
        res,
        'Brukeren slettet kontoen selv og er anonymisert. Den kan ikke gjenopprettes.',
        409
      );
    }
    return sendError(res, 'Brukeren er ikke slettet.', 409);
  }

  await logActivity({
    adminId: req.user._id,
    action: 'user_restored',
    targetModel: 'User',
    targetId: id,
    description: `Bruker gjenopprettet: ${user.email}`,
    ip: req.ip,
    userAgent: req.headers['user-agent'],
  });

  return sendSuccess(res, { user }, 'Bruker gjenopprettet.');
});

/**
 * DELETE /api/admin/users/:id/sessions
 * Revoke all active sessions for a user.
 */
const revokeUserSessions = asyncHandler(async (req, res) => {
  const id = parseObjectId(req.params.id);
  if (!id) return sendError(res, 'Ugyldig bruker-ID.', 400);

  const result = await Session.deleteMany({ userId: id });

  await logActivity({
    adminId: req.user._id,
    action: 'session_revoked',
    targetModel: 'Session',
    targetId: id,
    description: `${result.deletedCount} sesjon(er) tilbakekalt for bruker ${id}`,
    ip: req.ip,
    userAgent: req.headers['user-agent'],
  });

  return sendSuccess(res, { revokedCount: result.deletedCount }, 'Sesjoner tilbakekalt.');
});

module.exports = {
  getUsers,
  requireStepUpForSuperAdmin,
  createUser,
  getUserById,
  changeUserRole,
  updateUserStatus,
  verifyUser,
  softDeleteUser,
  restoreUser,
  reactivateUser,
  revokeUserSessions,
};
