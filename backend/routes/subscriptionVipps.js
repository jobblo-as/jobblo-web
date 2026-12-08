const express = require('express');
const { ipKeyGenerator } = require('express-rate-limit');
const { makeLimiter } = require('../middleware/rateLimiter');
const { authenticate } = require('../middleware/auth');
const vippsSubscription = require('../services/subscriptions/vippsSubscription');

/**
 * A monthly plan paid with Vipps (services/subscriptions/vippsSubscription.js), next to the card
 * subscription under /api/stripe/v2/*. Client decision 2026-12-07: subscriptions are paid by
 * card only, so a new Vipps plan cannot be started (no start or config route since 2026-12-08).
 * What is left serves agreements made before: read, check again, cancel, and the webhook.
 */
const router = express.Router();

// Every call here reads or writes at Vipps: a cap per user (or IP).
const userLimiter = makeLimiter('subscription-vipps', {
  windowMs: 15 * 60 * 1000,
  max: 60,
  keyGenerator: (req) => String(req.user?._id || ipKeyGenerator(req.ip)),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'For mange forespørsler. Prøv igjen om litt.' },
});
const webhookLimiter = makeLimiter('subscription-vipps-webhook', {
  windowMs: 60 * 1000,
  max: 300,
  keyGenerator: (req) => ipKeyGenerator(req.ip),
  standardHeaders: true,
  legacyHeaders: false,
});

const send = (res, err) => {
  if (err instanceof vippsSubscription.VippsSubscriptionError)
    return res
      .status(err.status)
      .json({ error: err.message, message: err.message, code: err.code });
  console.error('[vipps-subscription] request failed:', err);
  return res.status(500).json({ error: 'Noe gikk galt. Prøv igjen.' });
};

/** The user's Vipps plan (open, else the last one), or null. Read from the database only. */
router.get('/me', authenticate, async (req, res) => {
  try {
    res.json({ subscription: vippsSubscription.view(await vippsSubscription.mine(req.user._id)) });
  } catch (err) {
    send(res, err);
  }
});

/** Back from Vipps, or "check again": the server reads the agreement at Vipps. */
router.post('/refresh', authenticate, userLimiter, async (req, res) => {
  try {
    res.json({ subscription: await vippsSubscription.refreshMine(req.user._id) });
  } catch (err) {
    send(res, err);
  }
});

/** Stops the agreement; the plan runs to the end of the month already paid. */
router.post('/cancel', authenticate, userLimiter, async (req, res) => {
  try {
    res.json({ subscription: await vippsSubscription.cancelMine(req.user._id) });
  } catch (err) {
    send(res, err);
  }
});

/**
 * Vipps webhook (recurring.*.v1), POST /api/subscriptions/vipps/webhook. Mounted in app.js with
 * the raw body before express.json(): the HMAC signature (VIPPS_RECURRING_WEBHOOK_SECRET) covers
 * the exact bytes.
 */
const vippsWebhook = [
  webhookLimiter,
  async (req, res) => {
    try {
      res.sendStatus(
        await vippsSubscription.handleWebhook({
          rawBody: req.body,
          headers: req.headers,
          host: req.get('host'),
          pathAndQuery: req.originalUrl,
        })
      );
    } catch (err) {
      console.error('[vipps-subscription] webhook failed:', err.message);
      res.sendStatus(500); // Vipps retries
    }
  },
];

module.exports = router;
module.exports.vippsWebhook = vippsWebhook;
