/**
 * The SafePay limit note on the hiring screen (client decision 2026-12-07: a SafePay job is at
 * most 20 000 kr until SafePay charges on the contractor's own Stripe account). Admin setting
 * SAFEPAY_MAX_JOB_NOK, 0 = no limit. With direct charges on, the limit depends on the provider's
 * own account, so the server decides (as the web). Label only: the server refuses the award.
 */
export function safePayLimitNote(
  price: number,
  maxNok: number,
  directCharges: boolean
): string | null {
  if (directCharges || !(maxNok > 0) || !(price > maxNok)) return null;
  return `SafePay kan brukes for oppdrag opp til ${maxNok.toLocaleString('nb-NO')} kr. Velg uten SafePay.`;
}
