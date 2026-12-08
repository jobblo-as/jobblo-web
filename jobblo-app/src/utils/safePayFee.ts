// SafePay fee, as the backend computes it (backend/utils/safePayAmounts.js): a percent with a
// floor, VAT included, both admin settings (usePublicSettings().SAFEPAY_FEE_PERCENT and
// SAFEPAY_FEE_MIN_NOK; 3 % and 29 kr by default). `percent / 100` first, like the backend, so
// 3 % rounds exactly as the old 0.03 did. Labels only: the server always charges its own values,
// and pages that have the server's `calculation` show that instead.
export const safePayFee = (price: number, percent = 3, minNok = 29): number => {
  const base = Number(price) || 0;
  if (base <= 0) return 0;
  return Math.max(Number(minNok) || 0, Math.round(base * (percent / 100)));
};

/** What the customer pays for a SafePay job at this price: price + fee. */
export const safePayCustomerTotal = (price: number, percent = 3, minNok = 29): number =>
  (Number(price) || 0) + safePayFee(price, percent, minNok);
