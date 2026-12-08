const express = require('express');
const { ipKeyGenerator } = require('express-rate-limit');
const { makeLimiter } = require('../middleware/rateLimiter');
const { authenticate } = require('../middleware/auth');
const promotion = require('../services/promotion/promotion');

/**
 * Promotion of a job with Vipps (subscriptions spec section 7; services/promotion/promotion.js).
 * Separate from «Haster» (/api/stripe/create-urgent-payment).
 */
const router = express.Router();

// Starting and checking payments call Vipps: a cap per user (or IP) keeps a loop from hammering it.
const userLimiter = makeLimiter('promotion', {
  windowMs: 15 * 60 * 1000,
  max: 60,
  keyGenerator: (req) => String(req.user?._id || ipKeyGenerator(req.ip)),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'For mange forespørsler. Prøv igjen om litt.' },
});
const webhookLimiter = makeLimiter('promotion-webhook', {
  windowMs: 60 * 1000,
  max: 300,
  keyGenerator: (req) => ipKeyGenerator(req.ip),
  standardHeaders: true,
  legacyHeaders: false,
});

const send = (res, err) => {
  if (err instanceof promotion.PromotionError)
    return res.status(err.status).json({ error: err.message, code: err.code });
  console.error('[promotion] request failed:', err);
  return res.status(500).json({ error: 'Noe gikk galt. Prøv igjen.' });
};

/** Whether promotion can be bought now, its price and duration. Public. */
router.get('/config', async (req, res) => {
  try {
    res.json(await promotion.promotionConfig());
  } catch (err) {
    send(res, err);
  }
});

/** The owner starts a Vipps payment for one job: { serviceId } -> { reference, redirectUrl }. */
router.post('/', authenticate, userLimiter, async (req, res) => {
  try {
    res.status(201).json(
      await promotion.createPromotion({
        userId: req.user._id,
        serviceId: req.body?.serviceId,
        returnTo: req.body?.returnTo === 'edit' ? 'edit' : undefined,
      })
    );
  } catch (err) {
    send(res, err);
  }
});

/** Back from Vipps: the server reads the payment there and promotes the job once it is paid. */
router.post('/:reference/refresh', authenticate, userLimiter, async (req, res) => {
  try {
    res.json(await promotion.syncPromotion(req.params.reference, { userId: req.user._id }));
  } catch (err) {
    send(res, err);
  }
});

/**
 * Vipps webhook (epayments.payment.*.v1), POST /api/promotions/vipps/webhook. Mounted in app.js
 * with the raw body before express.json(): the HMAC signature covers the exact bytes.
 */
const vippsWebhook = [
  webhookLimiter,
  async (req, res) => {
    try {
      res.sendStatus(
        await promotion.handleWebhook({
          rawBody: req.body,
          headers: req.headers,
          host: req.get('host'),
          pathAndQuery: req.originalUrl,
        })
      );
    } catch (err) {
      console.error('[promotion] webhook failed:', err.message);
      res.sendStatus(500); // Vipps retries
    }
  },
];

module.exports = router;
module.exports.vippsWebhook = vippsWebhook;
