const express = require('express');
const router = express.Router();
const { authenticate, requireAdmin } = require('../../middleware/auth');
const { adminLimiter, financeSyncLimiter } = require('../../middleware/rateLimiter');

const dashboardController = require('../../controllers/admin/dashboardController');
const usersAdminController = require('../../controllers/admin/usersAdminController');
const activityAdminController = require('../../controllers/admin/activityAdminController');
const ordersAdminController = require('../../controllers/admin/ordersAdminController');
const servicesAdminController = require('../../controllers/admin/servicesAdminController');
const upload = require('../../middleware/upload');
const reviewsAdminController = require('../../controllers/admin/reviewsAdminController');
const categoriesAdminController = require('../../controllers/admin/categoriesAdminController');
const transactionsAdminController = require('../../controllers/admin/transactionsAdminController');
const safePayAdminController = require('../../controllers/admin/safePayAdminController');
const disputesAdminController = require('../../controllers/admin/disputesAdminController');
const stripePaymentIncidentController = require('../../controllers/admin/stripePaymentIncidentController');
const chatsAdminController = require('../../controllers/admin/chatsAdminController');
const chatReportsAdminController = require('../../controllers/admin/chatReportsAdminController');
const jobReportsAdminController = require('../../controllers/admin/jobReportsAdminController');
const systemAdminController = require('../../controllers/admin/systemAdminController');
const contentAdminController = require('../../controllers/admin/contentAdminController');
const evidenceUploadController = require('../../controllers/admin/evidenceUploadController');
const shopAdminController = require('../../controllers/admin/shopAdminController');
const campaignController = require('../../controllers/campaignController');
const campaignCompetitionController = require('../../controllers/admin/campaignCompetitionController');
const stripeWebhookHealthController = require('../../controllers/admin/stripeWebhookHealthController');
const safePayFinanceController = require('../../controllers/safepayFinanceController');
const subscriptionRebuildInProgress = require('../../middleware/subscriptionRebuildInProgress');
const promotionCodeController = require('../../controllers/admin/promotionCodeController');
const subscriptionBillingController = require('../../controllers/admin/subscriptionBillingController');
const contactsAdminController = require('../../controllers/admin/contactsAdminController');
const financeKpisController = require('../../controllers/admin/financeKpisController');
const promotionsAdminController = require('../../controllers/admin/promotionsAdminController');
const settingsAdminController = require('../../controllers/admin/settingsAdminController');
const subscribersAdminController = require('../../controllers/admin/subscribersAdminController');

// Apply auth + admin check + rate limiter to ALL routes
router.use(authenticate, requireAdmin, adminLimiter);

router.get('/stripe/webhook-readiness', stripeWebhookHealthController.getWebhookReadiness);
router.get('/stripe/payment-incidents', stripePaymentIncidentController.list);
router.get(
  '/stripe/payment-incidents/:id/evidence',
  stripePaymentIncidentController.downloadEvidence
);
router.post(
  '/stripe/payment-incidents/:id/refund-duplicate',
  stripePaymentIncidentController.refundDuplicatePayment
);
router.post(
  '/stripe/payment-incidents/:id/reverse-chargeback-transfer',
  stripePaymentIncidentController.reverseChargebackTransfer
);
router.post(
  '/stripe/payment-incidents/:id/close-lost-chargeback',
  stripePaymentIncidentController.closeLostChargebackWithoutTransfer
);
router.post(
  '/stripe/payment-incidents/:id/mark-reviewed',
  stripePaymentIncidentController.markReviewed
);
router.get('/billing/subscriptions/summary', subscriptionBillingController.getAdminSummary);
// Kontakter: included / purchased balance, free and charged contacts, history (read-only).
router.get('/contacts', contactsAdminController.listContacts);
router.get('/contacts/users/:userId', contactsAdminController.getUserContacts);
// Nøkkeltall: MRR, subscribers per package, contacts, promotions, refunds (read-only).
router.get('/finance/kpis', financeKpisController.getFinanceKpis);
// Promotering («Haster»): active posts with start/expiry, and every purchase (read-only).
router.get('/promotions/active', promotionsAdminController.listActive);
router.get('/promotions/purchases', promotionsAdminController.listPurchases);
router.get('/promotions/vipps/active', promotionsAdminController.listVippsActive);
router.get('/promotions/vipps/purchases', promotionsAdminController.listVippsPurchases);
router.get('/settings', settingsAdminController.listSettings);
router.get('/subscribers', subscribersAdminController.listSubscribers);
router.put('/settings/:key', settingsAdminController.updateSetting);
router.post('/billing/subscriptions/reconcile', financeSyncLimiter, subscriptionRebuildInProgress);

// ── Stripe membership promotion codes ─────────────────────────────────────
router.get('/promotion-codes', promotionCodeController.listPromotionCodes);
router.post('/promotion-codes', promotionCodeController.createPromotionCode);
router.post('/promotion-codes/:id/deactivate', promotionCodeController.deactivatePromotionCode);

// ── Promotional campaigns ───────────────────────────────────────────────────
router.get('/campaigns/defaults', campaignController.getCampaignDefaults);
router.get('/campaigns', campaignController.listCampaigns);
router.post('/campaigns', campaignController.createCampaign);
router.put('/campaigns/:id', campaignController.updateCampaign);
router.delete('/campaigns/:id', campaignController.deleteCampaign);
router.get('/campaigns/:id/analytics', campaignController.getAnalytics);
router.get('/competitions/:month/entries', campaignCompetitionController.getEntries);
router.post('/competitions/:month/draw', campaignCompetitionController.runDraw);

// ── Dashboard ──────────────────────────────────────────────────────────────
router.get('/overview', dashboardController.getOverview);

// ── Users ──────────────────────────────────────────────────────────────────
router.get('/users', usersAdminController.getUsers);
router.post('/users', usersAdminController.createUser);
router.get('/users/:id', usersAdminController.getUserById);
router.get(
  '/users/:id/overview',
  require('../../controllers/admin/userOverviewController').getUserOverview
);
router.put(
  '/users/:id/role',
  usersAdminController.requireStepUpForSuperAdmin,
  usersAdminController.changeUserRole
);
router.post('/users/:id/mfa/reset', require('../../controllers/mfaController').resetForUser);
router.put('/users/:id/status', usersAdminController.updateUserStatus);
router.put('/users/:id/verify', usersAdminController.verifyUser);
router.delete('/users/:id', usersAdminController.softDeleteUser);
router.put('/users/:id/restore', usersAdminController.restoreUser);
router.put('/users/:id/reactivate', usersAdminController.reactivateUser);
router.delete('/users/:id/sessions', usersAdminController.revokeUserSessions);

// ── Orders ─────────────────────────────────────────────────────────────────
router.get('/orders', ordersAdminController.getOrders);
router.get('/orders/:id', ordersAdminController.getOrderById);
// Full lifecycle (payment, SafePay, payout, disputes, timeline, health) — same view as Job Diagnostics.
router.get(
  '/orders/:id/details',
  require('../../controllers/developer/diagnosticsController').getJob
);
router.put('/orders/:id/status', ordersAdminController.updateOrderStatus);

// ── Renovation (oppussing): projects, offers, contracts, BankID, SafePay ──
const renovationAdminController = require('../../controllers/admin/renovationAdminController');
router.get('/renovation/summary', renovationAdminController.getSummary);
router.get('/renovation/projects', renovationAdminController.getProjects);
router.get('/renovation/projects/:id', renovationAdminController.getProject);
router.post(
  '/renovation/projects/:id/contract/cancel',
  renovationAdminController.cancelProjectContract
);
router.post(
  '/renovation/projects/:id/bankid/cancel',
  renovationAdminController.cancelProjectBankid
);

// ── Services ───────────────────────────────────────────────────────────────
router.get('/services', servicesAdminController.getServices);
router.get('/services/:id', servicesAdminController.getServiceById);
router.get('/services/:id/activity', servicesAdminController.getServiceActivity);
router.put('/services/:id', upload.array('images', 6), servicesAdminController.updateService);
router.put('/services/:id/status', servicesAdminController.updateServiceStatus);
router.delete('/services/:id', servicesAdminController.deleteService);

// ── Reviews ────────────────────────────────────────────────────────────────
router.get('/reviews', reviewsAdminController.getReviews);
router.delete('/reviews/:id', reviewsAdminController.deleteReview);

// ── Categories ─────────────────────────────────────────────────────────────
router.get('/categories', categoriesAdminController.getCategories);
router.post('/categories', categoriesAdminController.createCategory);
router.put('/categories/:id', categoriesAdminController.updateCategory);
router.put('/categories/:id/toggle', categoriesAdminController.toggleCategory);
router.delete('/categories/:id', categoriesAdminController.deleteCategory);

// ── Transactions ───────────────────────────────────────────────────────────
router.get('/transactions', transactionsAdminController.getTransactions);
router.get('/transactions/:id', transactionsAdminController.getTransactionById);

// ── SafePay ────────────────────────────────────────────────────────────────
router.get('/safepay', safePayAdminController.getSafePayList);
router.get('/safepay/summary', safePayAdminController.getSafePaySummary);
router.get('/safepay/finance/transfers', safePayFinanceController.getAdminTransfers);
router.get('/safepay/finance/transfers/:id', safePayFinanceController.getAdminTransfer);
router.get('/safepay/finance/bank-payouts', safePayFinanceController.getAdminBankPayouts);
router.get('/safepay/finance/bank-payouts/:id', safePayFinanceController.getAdminBankPayout);
router.get('/safepay/finance/summary', safePayFinanceController.getAdminSummary);
router.post('/safepay/finance/reconcile', financeSyncLimiter, safePayFinanceController.reconcile);
router.get(
  '/safepay/finance/reconciliation-issues',
  safePayFinanceController.getReconciliationIssues
);
router.get('/safepay/:orderId', safePayAdminController.getSafePayDetail);
router.get('/safepay/:orderId/timeline', safePayAdminController.getSafePayTimeline);
router.get('/safepay/:orderId/chat', safePayAdminController.getSafePayChat);
router.post('/safepay/:orderId/retry-timeout-refund', safePayAdminController.retryTimeoutRefund);

// ── Disputes ───────────────────────────────────────────────────────────────
router.get('/disputes', disputesAdminController.getDisputes);
router.get('/disputes/summary', disputesAdminController.getDisputesSummary);
router.get('/disputes/:disputeId', disputesAdminController.getDisputeById);
router.patch('/disputes/:disputeId/assign', disputesAdminController.assignDispute);
router.patch('/disputes/:disputeId/status', disputesAdminController.updateDisputeStatus);
router.post('/disputes/:disputeId/request-information', disputesAdminController.requestInformation);
router.post('/disputes/:disputeId/message', disputesAdminController.addDisputeMessage);
router.post('/disputes/:disputeId/internal-note', disputesAdminController.addInternalNote);
router.post('/disputes/:disputeId/resolve', disputesAdminController.resolveDispute);
router.post('/disputes/:disputeId/reopen', disputesAdminController.reopenDispute);

// ── Admin Chats ────────────────────────────────────────────────────────────
router.get('/chats', chatsAdminController.getChats);
router.get('/chats/:chatId', chatsAdminController.getChatById);
router.get('/chats/:chatId/messages', chatsAdminController.getChatMessages);
router.get('/chats/:chatId/reports', chatsAdminController.getChatReports);
router.post('/chats/:chatId/access-log', chatsAdminController.logChatAccess);
router.post('/chats/:chatId/lift-restriction', chatsAdminController.liftRestriction);
// ── Admin Chat Reports ─────────────────────────────────────────────────────
router.get('/chat-reports', chatReportsAdminController.getReports);
router.get('/chat-reports/summary', chatReportsAdminController.getReportsSummary);
router.get('/chat-reports/:reportId', chatReportsAdminController.getReportById);
router.patch('/chat-reports/:reportId/assign', chatReportsAdminController.assignReport);
router.patch('/chat-reports/:reportId/priority', chatReportsAdminController.updatePriority);
router.patch('/chat-reports/:reportId/status', chatReportsAdminController.updateStatus);
router.post('/chat-reports/:reportId/internal-notes', chatReportsAdminController.addInternalNote);
router.post(
  '/chat-reports/:reportId/request-information',
  chatReportsAdminController.requestInformation
);
router.post(
  '/chat-reports/:reportId/official-message',
  chatReportsAdminController.addOfficialMessage
);
router.post('/chat-reports/:reportId/resolve', chatReportsAdminController.resolveReport);
router.post('/chat-reports/:reportId/dismiss', chatReportsAdminController.dismissReport);
router.post('/chat-reports/:reportId/reopen', chatReportsAdminController.reopenReport);
// A SafePay dispute on the report's order, on the reporting party's behalf. The handler
// existed but was never routed, so a report could not lead to a dispute.
router.post('/chat-reports/:reportId/dispute', chatReportsAdminController.createDisputeFromReport);

// ── Job Reports ───────────────────────────────────────────────────────────────
router.get('/job-reports', jobReportsAdminController.getReports);
router.get('/job-reports/summary', jobReportsAdminController.getReportsSummary);
router.get('/job-reports/:reportId', jobReportsAdminController.getReportById);
router.patch('/job-reports/:reportId/assign', jobReportsAdminController.assignReport);
router.patch('/job-reports/:reportId/status', jobReportsAdminController.updateStatus);

// ── Activity Log ───────────────────────────────────────────────────────────
router.get('/activity', activityAdminController.getActivityLog);

// ── System Monitoring ──────────────────────────────────────────────────────
router.get('/system/health', systemAdminController.getSystemHealth);
router.get('/system/metrics', systemAdminController.getSystemMetrics);
router.get('/system/errors', systemAdminController.getSystemErrors);
router.get('/system/disk', systemAdminController.getDiskInfo);

// ── Content Management ─────────────────────────────────────────────────────
// Global Config
router.get('/config', contentAdminController.getAllConfigs);
router.get('/config/:key', contentAdminController.getConfigByKey);
router.put('/config', contentAdminController.updateConfig);
router.delete('/config/:key', contentAdminController.deleteConfig);

// Feature Flags
router.get('/feature-flags', contentAdminController.getFeatureFlags);
router.put('/feature-flags/toggle', contentAdminController.toggleFeatureFlag);

// Homepage Content
router.get('/content/homepage', contentAdminController.getHomepageContent);
router.put('/content/homepage', contentAdminController.updateHomepageContent);

// Navigation & Footer
router.get('/content/navigation', contentAdminController.getNavigation);
router.put('/content/navigation', contentAdminController.updateNavigation);
router.get('/content/footer', contentAdminController.getFooter);
router.put('/content/footer', contentAdminController.updateFooter);

// Announcements
router.get('/content/announcements', contentAdminController.getAnnouncements);
router.put('/content/announcements', contentAdminController.updateAnnouncement);

// Maintenance Mode
router.get('/maintenance', contentAdminController.getMaintenanceMode);
router.put('/maintenance', contentAdminController.toggleMaintenanceMode);

// ── Evidence Upload ────────────────────────────────────────────────────────
// Field "files" (max 5, 5 MB each). Buffered only; the controller uploads after finding the report.
const multer = require('multer');
router.post(
  '/chat-reports/:reportId/evidence',
  multer({
    storage: multer.memoryStorage(),
    limits: { ...upload.MULTIPART_LIMITS, fileSize: 5 * 1024 * 1024, files: 5 },
  }).array('files', 5),
  upload.checkFileTypes(upload.DOCUMENT_TYPES),
  evidenceUploadController.uploadEvidence
);

// ── Shop Management ────────────────────────────────────────────────────────
router.get('/shop', shopAdminController.getShopItems);
router.post('/shop', shopAdminController.createShopItem);
router.put('/shop/:id', shopAdminController.updateShopItem);
router.put('/shop/:id/toggle', shopAdminController.toggleShopItem);
router.delete('/shop/:id', shopAdminController.deleteShopItem);

module.exports = router;
