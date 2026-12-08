import { errorBody } from './getErrorMessage';

/**
 * Right after a plan change Stripe already bills the new price, but Jobblo's record keeps the
 * old plan until the webhook lands (about 2 seconds). Meanwhile GET /api/stripe/subscription
 * answers 409 SUBSCRIPTION_PLAN_MISMATCH (services/subscriptions/v2Management.js).
 */
export const isPlanSyncing = (err: unknown) =>
  errorBody<{ code?: string }>(err)?.code === 'SUBSCRIPTION_PLAN_MISMATCH';

/** Query options for ['my-subscription']: keep asking while the plan syncs (~15 s), else once. */
export const planSyncRetry = {
  retry: (failures: number, err: unknown) => (isPlanSyncing(err) ? failures < 10 : failures < 1),
  retryDelay: 1500,
};

export const PLAN_SYNC_TEXT = 'Oppgraderingen behandles… Dette tar vanligvis bare noen sekunder.';
