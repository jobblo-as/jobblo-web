// Run: node src/utils/payoutStatus.check.mjs
// Payments spec: the profile's Stripe status is Not set up / Pending / Ready.
import assert from 'node:assert/strict';
import { payoutStage, PAYOUT_STAGE_LABEL } from './payoutStatus.ts';

// Unknown (loading or error): nothing shown.
assert.equal(payoutStage(undefined), null);
assert.equal(payoutStage(null), null);

// Not set up: no account, or onboarding never started.
assert.equal(payoutStage({ hasAccount: false, payoutReady: false }), 'none');
assert.equal(
  payoutStage({ hasAccount: true, payoutReady: false, payoutOnboardingStatus: 'none' }),
  'none'
);
// SafePay moved to the provider's own account (point 2): the new account is not set up yet.
assert.equal(
  payoutStage({
    hasAccount: true,
    payoutReady: false,
    payoutOnboardingStatus: 'enabled',
    needsDirectAccount: true,
  }),
  'none'
);

// Pending: started, restricted or being verified.
for (const s of ['started', 'restricted', 'pending_verification', 'enabled'])
  assert.equal(
    payoutStage({ hasAccount: true, payoutReady: false, payoutOnboardingStatus: s }),
    'pending'
  );

// Ready wins over everything else.
assert.equal(
  payoutStage({ hasAccount: true, payoutReady: true, payoutOnboardingStatus: 'enabled' }),
  'ready'
);

assert.deepEqual(PAYOUT_STAGE_LABEL, { none: 'Ikke satt opp', pending: 'Venter', ready: 'Klar' });
console.log('payoutStatus: ok');
