/**
 * SafePay money, in one place.
 *
 * The customer pays Jobblo's fee on top of the job price, and the provider receives the full
 * price: on a 1000 kr job at 3 % the customer pays 1030, the provider gets 1000 and Jobblo
 * keeps 30 (subscriptions spec, section 6).
 *
 * The fee is a percent with a floor, both admin settings (SAFEPAY_FEE_PERCENT and
 * SAFEPAY_FEE_MIN_NOK, services/config/settings.js): 3 % but never under 29 kr, so a 500 kr
 * job pays 29, not 15. The fee INCLUDES Norwegian VAT (Jobblo AS is VAT registered and
 * consumer prices must include it): the 25 % VAT inside it is `feeVat`, it is never added on
 * top.
 *
 * An order keeps the rule it was checked out under (`Order.safePayFeePercent` and
 * `Order.safePayFeeMinNok`), so changing a setting never changes the fee of an order that is
 * already paid. Orders checked out before the floor existed have no `safePayFeeMinNok` and
 * keep a floor of 0: they were charged without one.
 *
 * Until 2026-11-24 the fee came out of the provider's payout instead (customer 500, provider
 * 485). Orders charged under that rule keep it: what a customer was actually charged is the
 * order's `checkoutAmountMinor` snapshot, written when the Checkout session is created, and
 * `feeSplit` reads who paid the fee from it. So an order paid at 500 still pays out 485, and
 * an order paid at 515 pays out 500. Receipts, refunds and amount checks stay true for both.
 */

// The rate orders were charged before it became an admin setting (and the setting's default).
const LEGACY_FEE_PERCENT = 3;

/** Norwegian standard VAT rate, included in the fee. */
const VAT_PERCENT = 25;

const setting = (key) => require('../services/config/settings').getSettingSync(key);

/** The rule a new checkout is charged under right now. */
const currentFeeRule = () => ({
  percent: setting('SAFEPAY_FEE_PERCENT'),
  minNok: setting('SAFEPAY_FEE_MIN_NOK'),
});

/**
 * The fee rule ({ percent, minNok }) an order is charged under: its checkout snapshot (floor 0
 * when the snapshot predates the floor); 3 % and no floor for an order checked out before any
 * snapshot existed; the current settings for one not checked out yet.
 */
function feeRuleOf(order) {
  if (Number.isFinite(order?.safePayFeePercent)) {
    return {
      percent: order.safePayFeePercent,
      minNok: Number.isFinite(order?.safePayFeeMinNok) ? order.safePayFeeMinNok : 0,
    };
  }
  if (Number.isSafeInteger(order?.checkoutAmountMinor)) {
    return { percent: LEGACY_FEE_PERCENT, minNok: 0 };
  }
  return currentFeeRule();
}

// A bare number is a percent with no floor (legacy callers and the old rule).
const asRule = (rule) => (typeof rule === 'number' ? { percent: rule, minNok: 0 } : rule);

/**
 * Jobblo's fee for this price, in whole kroner, VAT included. `percent / 100` first: at 3 % that
 * is the same float as the old literal 0.03, so every rounding stays exactly as it was. The
 * floor applies to any job with a price; a job with no price has no fee.
 */
function safePayFee(price, rule = currentFeeRule()) {
  const { percent, minNok } = asRule(rule);
  const base = Number(price) || 0;
  if (base <= 0) return 0;
  return Math.max(Number(minNok) || 0, Math.round(base * (percent / 100)));
}

/** The VAT inside a fee (kroner, to the øre): 25 % VAT included is a fifth of the fee. */
const feeVat = (fee) =>
  Math.round(((Number(fee) || 0) * 100 * VAT_PERCENT) / (100 + VAT_PERCENT)) / 100;

/**
 * The SafePay limit a job price breaks (client decision 2026-12-07: 20 000 kr until SafePay
 * charges on the contractor's own Stripe account), or null when it is allowed. The admin
 * setting SAFEPAY_MAX_JOB_NOK; 0 switches the limit off.
 */
function safePayLimitError(price) {
  const max = Number(setting('SAFEPAY_MAX_JOB_NOK')) || 0;
  if (max <= 0 || !(Number(price) > max)) return null;
  return {
    error: `SafePay kan brukes for oppdrag opp til ${max.toLocaleString('nb-NO')} kr. Avtal dette oppdraget uten SafePay.`,
    code: 'safepay_limit_exceeded',
    limitNok: max,
  };
}

/** What a new SafePay checkout charges for this price, in kroner: price + fee. */
const checkoutTotal = (price, rule = currentFeeRule()) =>
  (Number(price) || 0) + safePayFee(price, rule);

/** What the customer pays (or paid) for this order, in kroner. */
function customerTotal(order) {
  const snapshot = order?.checkoutAmountMinor;
  if (Number.isSafeInteger(snapshot) && snapshot > 0) return snapshot / 100;
  return checkoutTotal(order?.agreedPrice, feeRuleOf(order));
}

/**
 * Who paid Jobblo's fee, from what the customer was charged. `customerFee` is the part paid
 * on top of the price; the rest (`providerFee`) is deducted from the payout.
 */
function feeSplit(price, paidTotal, rule = currentFeeRule()) {
  const basePrice = Number(price) || 0;
  const fee = safePayFee(basePrice, rule);
  const customerFee = Math.max(0, Math.min(fee, (Number(paidTotal) || 0) - basePrice));
  return { fee, customerFee, providerFee: fee - customerFee };
}

/** The part of the fee taken from this order's payout (0 for orders charged price + fee). */
const payoutFee = (order) =>
  feeSplit(order?.agreedPrice, customerTotal(order), feeRuleOf(order)).providerFee;

/**
 * The breakdown the SafePay screens show: price, fee (VAT included, `feeVat` of it is VAT),
 * what the customer pays, the payout.
 */
function safePayCalculation(order) {
  const basePrice = Number(order?.agreedPrice) || 0;
  const total = customerTotal(order);
  const { fee, customerFee, providerFee } = feeSplit(basePrice, total, feeRuleOf(order));
  return {
    basePrice,
    fee,
    feeVat: feeVat(fee),
    customerFee,
    total,
    providerNet: basePrice - providerFee,
  };
}

module.exports = {
  LEGACY_FEE_PERCENT,
  VAT_PERCENT,
  feeRuleOf,
  safePayFee,
  feeVat,
  safePayLimitError,
  checkoutTotal,
  customerTotal,
  feeSplit,
  payoutFee,
  safePayCalculation,
};
