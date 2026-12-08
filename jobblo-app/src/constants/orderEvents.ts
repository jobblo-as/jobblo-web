/**
 * Socket events the server emits as an order moves (mirrors backend/constants/orderEvents.js
 * and frontend/src/features/notifications/orderEvents.ts; orderStatus.check.mjs keeps them
 * equal). Self-contained so the check runs it with plain node.
 */
export const ORDER_LIFECYCLE_EVENTS = [
  // applications
  'new_job_request',
  'order_approved',
  'request_declined',
  'worker_selected',
  // the order and its money
  'order_paid',
  'provider_connect_deadline',
  'provider_connect_timeout_refunded',
  'provider_connect_refund_pending',
  'provider_connect_refund_failed',
  'provider_connect_refund_reconciliation',
  'payment_confirmed',
  'order_status_changed',
  'job_started',
  'evidence_uploaded',
  'order_ready_for_review',
  'work_approved',
  'order_completed',
  'payout_sent',
  'payout_failed',
  // disputes
  'dispute_opened',
  'dispute_updated',
  'dispute_resolved',
  // older spellings still heard from queued events
  'order_started',
  'ready_for_review',
];

/** `orderId` from a payload, whether sent as an id or a populated order. */
export function orderIdFrom(payload: unknown): string | undefined {
  const value =
    payload && typeof payload === 'object' ? (payload as { orderId?: unknown }).orderId : null;
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && '_id' in value) {
    const id = (value as { _id?: unknown })._id;
    if (typeof id === 'string') return id;
  }
  return undefined;
}
