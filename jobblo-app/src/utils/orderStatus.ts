/**
 * The app's one order-status vocabulary (mirrors frontend/src/constants/statuses.ts and the
 * backend table in backend/services/order/orderState.js). Self-contained, so
 * orderStatus.check.mjs runs it with plain node.
 *
 * Before this the app kept seven copies of "paid": orderRoute, useSafePayCheckout, the
 * success and checkout screens each had their own, none had `disputed`, so a disputed order
 * opened the checkout ("Betal med SafePay") as if it were unpaid.
 */

/** The customer's money has been taken (a dispute needs a paid order). */
export const PAID_ORDER_STATUSES = [
  'paid',
  'in_progress',
  'ready_for_review',
  'completed',
  'disputed',
];

/** The provider has reported the work finished: the approval screen is the place to be. */
export const APPROVABLE_ORDER_STATUSES = ['ready_for_review', 'completed'];

/** The provider has started. */
export const WORKING_ORDER_STATUSES = ['in_progress', 'ready_for_review', 'completed'];

/** The order is over without the work: no payment and no next step. */
export const ENDED_ORDER_STATUSES = ['cancelled', 'declined'];

export const isPaidOrder = (status?: string | null): boolean =>
  !!status && PAID_ORDER_STATUSES.includes(status);

export type CustomerOrderScreen = 'checkout' | 'approval' | 'success';

/**
 * Which customer screen an order opens. A cancelled order opens the checkout, which shows the
 * reason and the refund; an order still awaiting payment opens it to pay.
 */
export function customerOrderScreen(status?: string, paymentStatus?: string): CustomerOrderScreen {
  if (status === 'cancelled') return 'checkout';
  if (status && APPROVABLE_ORDER_STATUSES.includes(status)) return 'approval';
  if (paymentStatus === 'paid' || isPaidOrder(status)) return 'success';
  return 'checkout';
}

/**
 * The button on an order in Mine annonser. It used to be derived from the screen alone, so
 * every order that opened the checkout read "Betal med SafePay": cancelled ones, declined
 * ones, and direct hires that never go through SafePay.
 */
export function customerOrderActionLabel(order: {
  status?: string;
  paymentStatus?: string;
  paymentMethod?: string;
}): string {
  if (order.paymentMethod === 'direct') return 'Se avtalen';
  if (order.status && ENDED_ORDER_STATUSES.includes(order.status)) return 'Se ordren';
  const screen = customerOrderScreen(order.status, order.paymentStatus);
  if (screen === 'approval') return 'Godkjenn arbeid';
  if (screen === 'success') return 'Se SafePay-ordre';
  return order.status === 'awaiting_payment' ? 'Betal med SafePay' : 'Se ordren';
}

/**
 * How many of the five steps (Søkt, Valgt, Betalt, Under arbeid, Fullført) are done, counted
 * from the start. "Betalt" used to be true only while the status was literally `paid`, so a
 * running job skipped it, a finished one read "Steg 4 av 5", and a disputed one stopped at
 * "Valgt".
 */
export function applicationStepCount(
  applicationStatus?: string,
  orderStatus?: string | null
): number {
  const status = orderStatus ?? '';
  const liveOrder = !!status && !ENDED_ORDER_STATUSES.includes(status);
  const reached = [
    true,
    applicationStatus === 'accepted' || liveOrder,
    isPaidOrder(status),
    WORKING_ORDER_STATUSES.includes(status),
    status === 'completed',
  ];
  const firstMissing = reached.indexOf(false);
  return firstMissing === -1 ? reached.length : firstMissing;
}
