// node src/utils/money.check.mjs — nok(): øre twin first, kroner as fallback.
import assert from 'node:assert/strict';
import { nok } from './money.ts';

assert.equal(nok({ agreedPrice: 500, agreedPriceMinor: 51500 }, 'agreedPrice'), 515);
assert.equal(nok({ agreedPrice: 500 }, 'agreedPrice'), 500); // older server: kroner
assert.equal(nok({ fee: 15.5, feeMinor: 1550 }, 'fee'), 15.5);
assert.equal(nok({ price: '3000' }, 'price'), 3000);
assert.equal(nok({ price: 'abc' }, 'price'), 0);
assert.equal(nok({ priceMinor: 12.5, price: 7 }, 'price'), 7); // not an integer: ignored
assert.equal(nok(null, 'price'), 0);
assert.equal(nok(undefined, 'price'), 0);
console.log('money: ok');
