const express = require('express');
const router = express.Router();
const multer = require('multer');
const safePayController = require('../controllers/safepayController');
const disputeController = require('../controllers/disputeController');
const providerWorkController = require('../controllers/providerWorkController');
const financeController = require('../controllers/safepayFinanceController');
const { authenticate } = require('../middleware/auth');
const {
  checkFileTypes,
  DOCUMENT_TYPES,
  uploadLimiter,
  MULTIPART_LIMITS,
} = require('../middleware/upload');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { ...MULTIPART_LIMITS, fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ALLOWED = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
    if (ALLOWED.includes(file.mimetype)) return cb(null, true);
    // INVALID_FILE_TYPE: the error handler answers 400 with this text, not a bare 500.
    const err = new Error(`Ugyldig filtype (${file.mimetype}). Last opp JPG, PNG, WEBP eller PDF.`);
    err.code = 'INVALID_FILE_TYPE';
    cb(err);
  },
});

// ── Contract (unified) ────────────────────────────────────────────────────────
router.post('/create-contract', authenticate, safePayController.createContract);
// A hire without SafePay ("Velg uten SafePay"): the customer marks it done, either side calls it off.
router.post(
  '/orders/:orderId/complete-direct',
  authenticate,
  safePayController.completeDirectOrder
);
router.post('/orders/:orderId/cancel-direct', authenticate, safePayController.cancelDirectOrder);
router.get('/contract/:orderId', authenticate, safePayController.getContract);

// ── Order detail (provider + customer) ───────────────────────────────────────
router.get('/orders/:orderId', authenticate, providerWorkController.getOrderDetail);

// ── Provider actions ──────────────────────────────────────────────────────────
router.post('/orders/:orderId/start', authenticate, providerWorkController.startJob);
router.post(
  '/orders/:orderId/ready-for-review',
  authenticate,
  providerWorkController.markReadyForReview
);
router.post(
  '/orders/:orderId/evidence',
  authenticate,
  uploadLimiter,
  upload.array('files', 10),
  checkFileTypes(DOCUMENT_TYPES),
  providerWorkController.uploadEvidence
);
router.delete('/orders/:orderId/evidence', authenticate, providerWorkController.deleteEvidence);
router.patch(
  '/orders/:orderId/provider-checklist/:itemId',
  authenticate,
  providerWorkController.updateProviderChecklist
);

// ── Customer actions ──────────────────────────────────────────────────────────
router.patch(
  '/orders/:orderId/customer-checklist/:itemId',
  authenticate,
  providerWorkController.updateCustomerChecklist
);

// ── Payment reconciliation ────────────────────────────────────────────────────
router.post(
  '/orders/:orderId/reconcile-payment',
  authenticate,
  providerWorkController.reconcilePayment
);

// ── Legacy routes (backward compat) ──────────────────────────────────────────
router.post('/contract/:orderId/start', authenticate, providerWorkController.startJob);
// REMOVED (F-32): POST /contract/:orderId/complete -> safePayController.completeJobAndPayout.
// It released a Stripe Connect payout after checking only customer ownership — no
// paymentStatus check, no lifecycle-state check, no dispute check — so a customer could
// trigger a transfer for money the platform never collected. It had no callers.
// The hardened replacement is POST /api/safepay-checkout/approve (approveAndPayout).
router.get('/history', authenticate, safePayController.getSafePayHistory);
router.get('/history/:userId', authenticate, safePayController.getSafePayHistory);
router.put(
  '/contract/:orderId/checklist/:itemId',
  authenticate,
  safePayController.updateChecklistItem
);

// Financial history is read-only; listing it never creates a Stripe transfer or payout.
router.get('/finance/transfers', authenticate, financeController.getTransfers);
router.get('/finance/transfers/:id', authenticate, financeController.getTransfer);
router.get('/finance/bank-payouts', authenticate, financeController.getBankPayouts);
router.get('/finance/bank-payouts/:id', authenticate, financeController.getBankPayout);
router.get('/finance/summary', authenticate, financeController.getSummary);

// ── Disputes ──────────────────────────────────────────────────────────────────
router.post('/contract/:orderId/dispute', authenticate, disputeController.openDisputeByUser);
router.get('/contract/:orderId/dispute', authenticate, disputeController.getDisputeByOrder);
// The parties settle a dispute themselves (client rule 2026-12-07).
router.post(
  '/contract/:orderId/dispute/agreement',
  authenticate,
  disputeController.proposeAgreement
);
router.post(
  '/contract/:orderId/dispute/agreement/accept',
  authenticate,
  disputeController.acceptAgreement
);
router.post(
  '/contract/:orderId/dispute/agreement/decline',
  authenticate,
  disputeController.declineAgreement
);
router.post('/disputes/:disputeId/message', authenticate, disputeController.addUserDisputeMessage);
router.post('/orders/:orderId/dispute', authenticate, disputeController.openDisputeByUser);

module.exports = router;
