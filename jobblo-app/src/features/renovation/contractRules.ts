/**
 * Pure rules for the renovation contract and offers screens (no React, no API), so
 * `contractRules.check.mjs` can run them with plain Node.
 */

/** Norwegian VAT on renovation work. */
export const VAT_RATE = 0.25;

/**
 * The amount the customer pays: a price quoted "eks. mva." plus 25 % VAT, rounded to whole
 * kroner. A missing `vatIncluded` is the old default (quoted with VAT).
 */
export function withVat(price: number, vatIncluded?: boolean): number {
  return vatIncluded === false ? Math.round(price * (1 + VAT_RATE)) : price;
}

/** `terms.payable` from the server; computed the same way when an older server leaves it out. */
export function payableOf(terms: { price: number; vatIncluded?: boolean; payable?: number }) {
  return typeof terms.payable === 'number'
    ? terms.payable
    : withVat(terms.price, terms.vatIncluded);
}

type ContractLike = {
  status: 'draft' | 'signed' | 'cancelled';
  role: 'customer' | 'business' | null;
  terms: { paymentTerms: 'safepay' | 'direct' };
  order?: { _id: string; status: string; paymentMethod: 'safepay' | 'direct' } | null;
  canCancel?: { withdrawal: boolean; cancellation: boolean };
};

/** Which cancel buttons the customer sees; never on a cancelled contract or for the business. */
export function cancelButtons(contract: ContractLike) {
  const allowed = contract.role === 'customer' && contract.status !== 'cancelled';
  return {
    withdrawal: allowed && Boolean(contract.canCancel?.withdrawal),
    cancellation: allowed && Boolean(contract.canCancel?.cancellation),
  };
}

/**
 * What comes after both signed:
 * - `pay`: customer, SafePay, no order yet ("Betal med SafePay")
 * - `start`: customer, direct, no order yet ("Start oppdraget")
 * - `checkout`: customer, SafePay order waiting for payment ("Gå til betaling")
 * - `open`: there is an order ("Gå til oppdraget")
 * - `waitPay` / `waitStart`: the business waits for the customer (text only)
 * - `none`: not signed, cancelled, or not a party
 */
export type NextStep = 'pay' | 'start' | 'checkout' | 'open' | 'waitPay' | 'waitStart' | 'none';

export function nextStep(contract: ContractLike): NextStep {
  if (contract.status !== 'signed' || !contract.role) return 'none';
  const { order, role } = contract;
  if (order) {
    return role === 'customer' &&
      order.paymentMethod === 'safepay' &&
      order.status === 'awaiting_payment'
      ? 'checkout'
      : 'open';
  }
  const direct = contract.terms.paymentTerms === 'direct';
  if (role === 'customer') return direct ? 'start' : 'pay';
  return direct ? 'waitStart' : 'waitPay';
}
