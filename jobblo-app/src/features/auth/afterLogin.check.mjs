// Check: the login screen's `next` param only ever leads to a known page.
// Run: node src/features/auth/afterLogin.check.mjs
import assert from 'node:assert/strict';
import { afterLoginRoute } from './afterLogin.ts';

assert.equal(afterLoginRoute('payout'), '/profile/settings/payout');
for (const bad of [
  undefined,
  null,
  '',
  'unknown',
  '/profile/settings/payout',
  'toString',
  ['payout'],
  1,
])
  assert.equal(afterLoginRoute(bad), null, `refused: ${String(bad)}`);
console.log('afterLogin: ok');
