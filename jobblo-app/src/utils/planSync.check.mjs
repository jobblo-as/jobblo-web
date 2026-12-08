// Run: node src/utils/planSync.check.mjs
// After an upgrade the subscription read answers 409 SUBSCRIPTION_PLAN_MISMATCH for ~2 s;
// the app keeps retrying that one error and shows «Oppgraderingen behandles…».
import assert from 'node:assert/strict';
import { isPlanSyncing, planSyncRetry } from './planSync.ts';

const mismatch = { response: { status: 409, data: { code: 'SUBSCRIPTION_PLAN_MISMATCH' } } };
const other = { response: { status: 409, data: { code: 'SUBSCRIPTION_PRICE_INVALID' } } };

assert.equal(isPlanSyncing(mismatch), true);
assert.equal(isPlanSyncing(other), false);
assert.equal(isPlanSyncing(new Error('Network Error')), false);
assert.equal(isPlanSyncing(null), false);
assert.equal(isPlanSyncing(undefined), false);

// The sync error is retried up to 10 times, anything else once.
assert.equal(planSyncRetry.retry(0, mismatch), true);
assert.equal(planSyncRetry.retry(9, mismatch), true);
assert.equal(planSyncRetry.retry(10, mismatch), false);
assert.equal(planSyncRetry.retry(0, other), true);
assert.equal(planSyncRetry.retry(1, other), false);

console.log('planSync.check: ok');
