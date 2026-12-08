// Run: node src/utils/orderRoute.check.mjs
// Scan3 P-1 (docs/state-machines-scan3-2026-12-03.html): a direct hire (no SafePay) opened the
// SafePay screens, and the approval / provider / dispute screens offered a dispute the server
// refuses («Tvist kan bare åpnes for oppdrag betalt med SafePay»).
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// orderRoute.ts imports './orderStatus' without an extension (Metro resolves it; node does not).
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === './orderStatus') return next('./orderStatus.ts', context);
    return next(specifier, context);
  },
});
const { customerOrderRoute, orderRouteForRole, resolveOrderRoute } =
  await import('./orderRoute.ts');
const { isDisputeEligibleOrderStatus } = await import('../types/Dispute.ts');

const ORDER = 'o1';
const JOB = 's1';
const applicants = { pathname: '/(app)/job-applicants/[serviceId]', params: { serviceId: JOB } };

// A direct hire opens its job's applicants screen (where «betalt og ferdig» and cancel live),
// whatever its status: never checkout, success or approval.
for (const status of ['accepted', 'in_progress', 'completed', 'cancelled']) {
  assert.deepEqual(
    customerOrderRoute(ORDER, status, 'unpaid', { paymentMethod: 'direct', serviceId: JOB }),
    applicants,
    status
  );
}
// A populated service works too (notifications, chat).
assert.deepEqual(
  customerOrderRoute(ORDER, 'completed', 'unpaid', {
    paymentMethod: 'direct',
    serviceId: { _id: JOB },
  }),
  applicants
);

// SafePay orders are unchanged.
assert.equal(
  customerOrderRoute(ORDER, 'completed', 'paid', { paymentMethod: 'safepay', serviceId: JOB })
    .pathname,
  '/(app)/safepay/approval/[orderId]'
);
assert.equal(
  customerOrderRoute(ORDER, 'awaiting_payment').pathname,
  '/(app)/safepay/checkout/[orderId]'
);
assert.equal(customerOrderRoute(ORDER, 'paid', 'paid').pathname, '/(app)/safepay/success');
// A direct order without its job falls back to the old screens rather than nowhere.
assert.equal(
  customerOrderRoute(ORDER, 'completed', 'unpaid', { paymentMethod: 'direct' }).pathname,
  '/(app)/safepay/approval/[orderId]'
);

// Role-aware and notification paths carry it through; the provider keeps their order page.
assert.deepEqual(
  orderRouteForRole(ORDER, true, 'completed', 'unpaid', {
    paymentMethod: 'direct',
    serviceId: JOB,
  }),
  applicants
);
assert.equal(
  orderRouteForRole(ORDER, false, 'completed', 'unpaid', {
    paymentMethod: 'direct',
    serviceId: JOB,
  }).pathname,
  '/(app)/provider/orders/[orderId]'
);
const notified = {
  _id: ORDER,
  customerId: 'c1',
  providerId: 'p1',
  status: 'completed',
  paymentStatus: 'unpaid',
  paymentMethod: 'direct',
  serviceId: JOB,
};
assert.deepEqual(resolveOrderRoute(notified, 'c1'), applicants);
assert.equal(resolveOrderRoute(notified, 'p1').pathname, '/(app)/provider/orders/[orderId]');

// No dispute on a direct hire, on any screen (one shared rule).
assert.equal(isDisputeEligibleOrderStatus('completed', 'direct'), false);
assert.equal(isDisputeEligibleOrderStatus('in_progress', 'direct'), false);
assert.equal(isDisputeEligibleOrderStatus('completed', 'safepay'), true);
assert.equal(isDisputeEligibleOrderStatus('completed'), true);
assert.equal(isDisputeEligibleOrderStatus('cancelled', 'safepay'), false);

console.log('orderRoute.check.mjs: ok');
