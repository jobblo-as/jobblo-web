// Run: node src/features/renovation/contractRules.check.mjs
// The VAT amount and the contract buttons (renovation-contract.tsx, renovation-offers.tsx).
import assert from 'node:assert/strict';
import { cancelButtons, nextStep, payableOf, withVat } from './contractRules.ts';

// VAT: only "eks. mva." adds 25 %; missing means the old default, with VAT.
assert.equal(withVat(100000, false), 125000);
assert.equal(withVat(100000, true), 100000);
assert.equal(withVat(100000), 100000);
assert.equal(withVat(99999, false), 124999); // 124998.75 rounds to whole kroner
assert.equal(payableOf({ price: 80000, vatIncluded: false, payable: 100000 }), 100000);
assert.equal(payableOf({ price: 80000, vatIncluded: false }), 100000);
assert.equal(payableOf({ price: 80000 }), 80000);

const contract = (over = {}) => ({
  status: 'signed',
  role: 'customer',
  terms: { paymentTerms: 'safepay' },
  order: null,
  canCancel: { withdrawal: true, cancellation: true },
  ...over,
});

// Cancel buttons follow canCancel, for the customer only, never once cancelled.
assert.deepEqual(cancelButtons(contract()), { withdrawal: true, cancellation: true });
assert.deepEqual(
  cancelButtons(contract({ canCancel: { withdrawal: false, cancellation: true } })),
  {
    withdrawal: false,
    cancellation: true,
  }
);
assert.deepEqual(cancelButtons(contract({ role: 'business' })), {
  withdrawal: false,
  cancellation: false,
});
assert.deepEqual(cancelButtons(contract({ status: 'cancelled' })), {
  withdrawal: false,
  cancellation: false,
});
assert.deepEqual(cancelButtons(contract({ canCancel: undefined })), {
  withdrawal: false,
  cancellation: false,
});

// Next step after signing.
assert.equal(nextStep(contract({ status: 'draft' })), 'none');
assert.equal(nextStep(contract({ status: 'cancelled' })), 'none');
assert.equal(nextStep(contract({ role: null })), 'none');
assert.equal(nextStep(contract()), 'pay');
assert.equal(nextStep(contract({ terms: { paymentTerms: 'direct' } })), 'start');
assert.equal(nextStep(contract({ role: 'business' })), 'waitPay');
assert.equal(
  nextStep(contract({ role: 'business', terms: { paymentTerms: 'direct' } })),
  'waitStart'
);
const order = (status, paymentMethod = 'safepay') => ({ _id: 'o1', status, paymentMethod });
assert.equal(nextStep(contract({ order: order('awaiting_payment') })), 'checkout');
assert.equal(nextStep(contract({ order: order('paid') })), 'open');
assert.equal(nextStep(contract({ order: order('awaiting_payment', 'direct') })), 'open');
assert.equal(nextStep(contract({ role: 'business', order: order('awaiting_payment') })), 'open');

console.log('contractRules.check.mjs: all assertions passed');
