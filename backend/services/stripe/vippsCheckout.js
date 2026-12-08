/**
 * Vipps through Stripe Checkout (client decisions 2026-12-07): SafePay, «Haster» and promotion
 * offer Vipps next to cards when the admin switch SAFEPAY_VIPPS_ENABLED is on («Priser og
 * grenser»; until saved, the old env switch decides). Switch it on only after Stripe has approved
 * the Vipps private preview for the account. Payments are captured at once, so Vipps's 7-day
 * limit on uncaptured authorisations does not apply.
 * STRIPE_VIPPS_API_VERSION: the preview version Stripe's Vipps docs give (default below).
 */
const settings = require('../config/settings');

/** Null when off, else the payment method types and the per-request API version. */
function stripeVipps(env = process.env) {
  if (!settings.getSettingSync('SAFEPAY_VIPPS_ENABLED')) return null;
  return {
    paymentMethodTypes: ['card', 'vipps'],
    apiVersion: env.STRIPE_VIPPS_API_VERSION || '2026-11-18.preview; vipps_preview=v1',
  };
}

/**
 * stripe.checkout.sessions.create for a platform purchase («Haster», promotion). Off: exactly as
 * before (the Dashboard's payment methods). On: cards + Vipps on the preview API version; if
 * Stripe refuses that request outright (Vipps not enabled yet, so no session was made), the same
 * session again without Vipps under a key of its own. Any other error is thrown as it is.
 */
async function createCheckoutSession(stripe, params, options, { log = 'stripe' } = {}) {
  const vipps = stripeVipps();
  if (!vipps) return stripe.checkout.sessions.create(params, options);
  try {
    return await stripe.checkout.sessions.create(
      { ...params, payment_method_types: vipps.paymentMethodTypes },
      { ...options, apiVersion: vipps.apiVersion }
    );
  } catch (err) {
    if (err?.type !== 'StripeInvalidRequestError') throw err;
    console.error(`[${log}] Stripe refused Vipps; without Vipps:`, err.code || err.message);
    return stripe.checkout.sessions.create(params, {
      ...options,
      idempotencyKey: `${options.idempotencyKey}:no-vipps`,
    });
  }
}

module.exports = { stripeVipps, createCheckoutSession };
