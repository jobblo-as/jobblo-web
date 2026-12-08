// Run: node src/utils/safePayFee.check.mjs
// The app's and the web's fee previews must match what the backend charges (client decision
// 2026-12-07: 3 % VAT included, never under 29 kr). Compares all three for every price up to
// 60 000 kr, then a few fixed cases.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as app from './safePayFee.ts';
import * as web from '../../../frontend/src/utils/safePayFee.ts';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const backend = require(join(here, '../../../backend/utils/safePayAmounts.js'));
const rule = { percent: 3, minNok: 29 };

for (let price = 0; price <= 60000; price += 1) {
  const fee = backend.safePayFee(price, rule);
  assert.equal(app.safePayFee(price, 3, 29), fee, `app fee at ${price}`);
  assert.equal(web.safePayFee(price, 3, 29), fee, `web fee at ${price}`);
  assert.equal(app.safePayCustomerTotal(price, 3, 29), backend.checkoutTotal(price, rule));
  assert.equal(web.safePayCustomerTotal(price, 3, 29), backend.checkoutTotal(price, rule));
}
// The floor, the percent, and no fee without a price.
assert.equal(app.safePayFee(500), 29);
assert.equal(app.safePayFee(1000), 30);
assert.equal(app.safePayFee(0), 0);
assert.equal(app.safePayCustomerTotal(500), 529);
// A 29 kr fee holds 5.80 kr VAT (25 % included).
assert.equal(backend.feeVat(29), 5.8);
console.log('safePayFee.check: ok');
