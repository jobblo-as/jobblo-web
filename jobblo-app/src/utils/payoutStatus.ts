/**
 * Payments spec: the Stripe payout status on the profile, in three stages (Not set up / Pending /
 * Ready). frontend/src/components/profile/PayoutStatusCard.tsx has the same rule. null while the
 * status is unknown, so nothing is shown (no false alarm).
 */
export type PayoutStage = 'none' | 'pending' | 'ready';

type ConnectSummary = {
  hasAccount?: boolean;
  payoutReady?: boolean;
  payoutOnboardingStatus?: string;
  needsDirectAccount?: boolean;
};

export function payoutStage(status?: ConnectSummary | null): PayoutStage | null {
  if (!status) return null;
  if (status.payoutReady === true) return 'ready';
  // A provider who must set up the new account (point 2) starts again.
  if (!status.hasAccount || status.payoutOnboardingStatus === 'none' || status.needsDirectAccount)
    return 'none';
  return 'pending';
}

export const PAYOUT_STAGE_LABEL: Record<PayoutStage, string> = {
  none: 'Ikke satt opp',
  pending: 'Venter',
  ready: 'Klar',
};
