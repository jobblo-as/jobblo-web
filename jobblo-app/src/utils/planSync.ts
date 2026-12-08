/**
 * Right after a plan change Stripe already bills the new price, but Jobblo's record keeps the
 * old plan until the webhook lands (about 2 seconds). Meanwhile GET /api/stripe/subscription
 * answers 409 SUBSCRIPTION_PLAN_MISMATCH (backend services/subscriptions/v2Management.js).
 */
export function isPlanSyncing(error: unknown): boolean {
  const code = (error as { response?: { data?: { code?: unknown } } } | null)?.response?.data?.code;
  return code === 'SUBSCRIPTION_PLAN_MISMATCH';
}

/** Query options for the current subscription: keep asking while the plan syncs (~15 s). */
export const planSyncRetry = {
  retry: (failures: number, error: unknown) =>
    isPlanSyncing(error) ? failures < 10 : failures < 1,
  retryDelay: 1500,
};

export const PLAN_SYNC_TEXT = 'Oppgraderingen behandles… Dette tar vanligvis bare noen sekunder.';
