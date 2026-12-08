/**
 * Mobile order routing — the single source of truth for where an order opens.
 *
 * Adapted from frontend/src/utils/orderRoute.ts and frontend/src/constants/statuses.ts.
 *
 * Every SafePay entry point (alerts, my-jobs, job-applicants, chat, the success screen)
 * routes through here so the customer/provider split and the paid/approvable thresholds
 * can only be defined once. Returned values are Expo Router object hrefs, which keeps the
 * dynamic segments type-checked instead of hand-built template strings.
 *
 * Providers are never routed to `/safepay/checkout` or `/safepay/approval`: both screens
 * are customer-only and would render an access wall.
 */

import { customerOrderScreen } from './orderStatus';

interface OrderRouteSubject {
  _id?: string;
  customerId?: unknown;
  providerId?: unknown;
  paymentStatus?: string;
  status?: string;
  paymentMethod?: string;
  serviceId?: unknown;
}

/** What a direct hire needs to find its place: the job it belongs to. */
export interface OrderRouteDirect {
  paymentMethod?: string;
  serviceId?: unknown;
}

/** Object hrefs, so `router.push(...)` needs no cast at the call site. */
export type OrderRoute =
  | { pathname: '/(app)/safepay/checkout/[orderId]'; params: { orderId: string } }
  | { pathname: '/(app)/safepay/approval/[orderId]'; params: { orderId: string } }
  | { pathname: '/(app)/safepay/success'; params: { orderId: string } }
  | { pathname: '/(app)/provider/orders/[orderId]'; params: { orderId: string } }
  | { pathname: '/(app)/job-applicants/[serviceId]'; params: { serviceId: string } };

const idOf = (value: unknown): string | null => {
  if (typeof value === 'string') return value.trim() || null;
  if (value && typeof value === 'object' && '_id' in value) {
    const id = (value as { _id?: unknown })._id;
    if (typeof id === 'string') return id.trim() || null;
  }
  return null;
};

/** The customer's destination for an order (decided by customerOrderScreen). */
export function customerOrderRoute(
  orderId: string,
  status?: string,
  paymentStatus?: string,
  direct?: OrderRouteDirect
): OrderRoute {
  const id = orderId.trim();
  // A direct hire (no SafePay) has no checkout, status or approval screen: its «betalt og
  // ferdig» and cancel live in the job's applicants screen. It used to open the SafePay
  // screens, and the approval one offered a dispute the server refuses.
  const serviceId = direct?.paymentMethod === 'direct' ? idOf(direct.serviceId) : null;
  if (serviceId) {
    return { pathname: '/(app)/job-applicants/[serviceId]', params: { serviceId } };
  }
  // The decision lives in orderStatus.ts (one status list; `disputed` opens the status
  // screen now, it used to fall through to the checkout).
  const screen = customerOrderScreen(status, paymentStatus);
  if (screen === 'approval') {
    return { pathname: '/(app)/safepay/approval/[orderId]', params: { orderId: id } };
  }
  if (screen === 'success') {
    // `/(app)/safepay/success` reads `orderId` from the query string. The
    // `/safepay/success/[orderId]` path exists only as a deep-link alias that redirects here.
    return { pathname: '/(app)/safepay/success', params: { orderId: id } };
  }
  // Cancelled (the screen shows reason + refund status) or still awaiting payment.
  return { pathname: '/(app)/safepay/checkout/[orderId]', params: { orderId: id } };
}

/** The provider's destination for an order — always their own order workspace. */
export function providerOrderRoute(orderId: string): OrderRoute {
  return { pathname: '/(app)/provider/orders/[orderId]', params: { orderId: orderId.trim() } };
}

/** Role-aware destination when the caller already knows which side of the order it is on. */
export function orderRouteForRole(
  orderId: string,
  isCustomer: boolean,
  status?: string,
  paymentStatus?: string,
  direct?: OrderRouteDirect
): OrderRoute {
  return isCustomer
    ? customerOrderRoute(orderId, status, paymentStatus, direct)
    : providerOrderRoute(orderId);
}

/**
 * Resolves the destination for an order object of unknown shape — used where the order
 * arrives embedded in another payload (notifications) and the viewer's role has to be
 * derived from the populated party ids.
 *
 * @returns an href, or null when there is nothing safe to navigate to (missing id, an
 *   unpopulated order, or a viewer who is neither party).
 */
export function resolveOrderRoute(order: unknown, userId?: string | null): OrderRoute | null {
  const orderId = idOf(order);
  if (!orderId) return null;

  const populated = order && typeof order === 'object' ? (order as OrderRouteSubject) : null;

  if (!populated || !userId) return null;

  if (idOf(populated.customerId) === String(userId)) {
    return customerOrderRoute(orderId, populated.status, populated.paymentStatus, populated);
  }

  if (idOf(populated.providerId) === String(userId)) {
    return providerOrderRoute(orderId);
  }

  return null;
}
