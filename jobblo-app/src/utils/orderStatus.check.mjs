// Run: node src/utils/orderStatus.check.mjs
// App order-state bugs 13-17 (docs/bugs-implicit-state-2026-12-02.html).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applicationStepCount,
  customerOrderActionLabel,
  customerOrderScreen,
  isPaidOrder,
} from './orderStatus.ts';
import { ORDER_LIFECYCLE_EVENTS, orderIdFrom } from '../constants/orderEvents.ts';

// 13: a disputed order is paid; it opens the status screen, never the checkout.
assert.equal(isPaidOrder('disputed'), true);
assert.equal(customerOrderScreen('disputed', 'paid'), 'success');
assert.equal(customerOrderScreen('disputed', 'disputed'), 'success');
assert.equal(customerOrderScreen('awaiting_payment', 'unpaid'), 'checkout');
assert.equal(customerOrderScreen('cancelled', 'refunded'), 'checkout'); // reason + refund
assert.equal(customerOrderScreen('ready_for_review', 'paid'), 'approval');
assert.equal(customerOrderScreen('in_progress', 'paid'), 'success');

// 14 + 15: "Betal med SafePay" only for an order that still waits for its payment.
assert.equal(customerOrderActionLabel({ status: 'awaiting_payment' }), 'Betal med SafePay');
assert.equal(
  customerOrderActionLabel({ status: 'cancelled', paymentStatus: 'refunded' }),
  'Se ordren'
);
assert.equal(customerOrderActionLabel({ status: 'declined' }), 'Se ordren');
assert.equal(
  customerOrderActionLabel({ status: 'accepted', paymentMethod: 'direct' }),
  'Se avtalen'
);
assert.equal(
  customerOrderActionLabel({ status: 'completed', paymentMethod: 'direct' }),
  'Se avtalen'
);
assert.equal(customerOrderActionLabel({ status: 'ready_for_review' }), 'Godkjenn arbeid');
assert.equal(customerOrderActionLabel({ status: 'disputed' }), 'Se SafePay-ordre');
assert.equal(customerOrderActionLabel({ status: 'pending' }), 'Se ordren');

// 16: the five steps count from the start (Søkt, Valgt, Betalt, Under arbeid, Fullført).
assert.equal(applicationStepCount('pending', null), 1);
assert.equal(applicationStepCount('accepted', null), 2);
assert.equal(applicationStepCount('accepted', 'awaiting_payment'), 2);
assert.equal(applicationStepCount('accepted', 'paid'), 3);
assert.equal(applicationStepCount('accepted', 'in_progress'), 4); // "Betalt" used to be skipped
assert.equal(applicationStepCount('accepted', 'ready_for_review'), 4);
assert.equal(applicationStepCount('accepted', 'completed'), 5); // used to read "Steg 4 av 5"
assert.equal(applicationStepCount('accepted', 'disputed'), 3); // used to stop at "Valgt"
assert.equal(applicationStepCount('pending', 'cancelled'), 1);

// 17: the app listens to the events the backend emits, all of them.
const here = dirname(fileURLToPath(import.meta.url));
const backend = readFileSync(join(here, '../../../backend/constants/orderEvents.js'), 'utf8');
const emitted = new Set();
for (const block of backend.matchAll(
  /const (\w+_EVENTS|LEGACY_ALIASES) = Object\.freeze\(\[([\s\S]*?)\]\)/g
)) {
  for (const m of block[2].matchAll(/'([a-z_]+)'/g)) emitted.add(m[1]);
}
assert.ok(emitted.size > 20, 'backend event list not found');
assert.deepEqual([...ORDER_LIFECYCLE_EVENTS].sort(), [...emitted].sort());
assert.equal(orderIdFrom({ orderId: 'o1' }), 'o1');
assert.equal(orderIdFrom({ orderId: { _id: 'o2' } }), 'o2');
assert.equal(orderIdFrom({}), undefined);
assert.equal(orderIdFrom(null), undefined);

console.log('orderStatus.check: ok');
