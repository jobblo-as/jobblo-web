import mainLink from './mainURLs';

// ── A monthly plan paid with Vipps (backend routes/subscriptionVipps.js) ──────
// Only agreements made before 2026-12-08: new plans are paid by card (stripeAPI), client decision.

export type VippsSubscription = {
  reference: string;
  planId: string;
  plan: string;
  priceNok: number;
  /** `pending`: waiting for approval in Vipps; `canceling`: stopped, runs to the month's end. */
  status: 'pending' | 'active' | 'canceling' | 'canceled' | 'expired' | 'failed';
  vippsMode: 'test' | 'live';
  /** Where to approve the agreement in Vipps, while pending. */
  confirmationUrl: string | null;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  nextPaymentAt: string | null;
  cancelRequestedAt: string | null;
  endedAt: string | null;
  endReason: string | null;
};

export const VIPPS_OPEN_STATUSES: VippsSubscription['status'][] = [
  'pending',
  'active',
  'canceling',
];

/** The user's Vipps plan: the open one, else the last one; null when never. */
export const getMyVippsSubscription = async () =>
  (await mainLink.get<{ subscription: VippsSubscription | null }>('/api/subscriptions/vipps/me'))
    .data.subscription;

/** The server reads the agreement at Vipps (never the redirect alone). */
export const refreshVippsSubscription = async () =>
  (
    await mainLink.post<{ subscription: VippsSubscription | null }>(
      '/api/subscriptions/vipps/refresh'
    )
  ).data.subscription;

/** Stops the agreement; the plan runs to the end of the month already paid. */
export const cancelVippsSubscription = async () =>
  (
    await mainLink.post<{ subscription: VippsSubscription | null }>(
      '/api/subscriptions/vipps/cancel'
    )
  ).data.subscription;
