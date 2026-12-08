// Run: node src/utils/contactLimit.check.mjs
// "No contacts left": the backend's 403 codes (and the old 402) become the sheet's text and
// buttons; where buying is not allowed (iOS) there is never a purchase button.
import assert from 'node:assert/strict';
const { contactLimitFrom, contactLimitView } = await import('./contactLimit.ts');

const offer = { available: true, priceNok: 49, reason: null, unlockAt: null, usedThisPeriod: 0 };

// What the backend sends today: 403 with a code (the app used to look only for 402).
const limit = contactLimitFrom(403, { code: 'CONTACT_LIMIT_REACHED', extraContact: offer });
assert.deepEqual(limit, {
  code: 'CONTACT_LIMIT_REACHED',
  extraContact: { available: true, priceNok: 49, reason: null, unlockAt: null },
});
assert.equal(contactLimitFrom(402, {})?.code, 'CONTACT_LIMIT_REACHED'); // older servers
assert.equal(
  contactLimitFrom(403, { code: 'PAID_SUBSCRIPTION_REQUIRED' })?.code,
  'PAID_SUBSCRIPTION_REQUIRED'
);
// Other 403s (cool-down, Stripe Connect) are not this sheet.
assert.equal(contactLimitFrom(403, { isDelayed: true, unlockAt: '2026-11-24T10:00:00Z' }), null);
assert.equal(contactLimitFrom(403, { code: 'STRIPE_CONNECT_REQUIRED' }), null);
assert.equal(contactLimitFrom(500, null), null);

// Buying allowed (Android with membership): buy this job's contact, or upgrade.
const buyable = contactLimitView(limit, true);
assert.equal(buyable.buyLabel, 'Kjøp én kontakt – 49 kr');
assert.equal(buyable.showUpgrade, true);

// Not offered: upgrade only, with the reason.
const capped = contactLimitView(
  {
    code: 'CONTACT_LIMIT_REACHED',
    extraContact: { ...offer, available: false, reason: 'period_limit_reached' },
  },
  true
);
assert.equal(capped.buyLabel, null);
assert.match(capped.body, /maks antall ekstra kontakter/);
const off = contactLimitView({ code: 'CONTACT_LIMIT_REACHED', extraContact: null }, true);
assert.equal(off.buyLabel, null);
assert.equal(off.showUpgrade, true);

// iOS (no In-App Purchase): explain only, never a purchase or plan button.
for (const l of [limit, { code: 'PAID_SUBSCRIPTION_REQUIRED', extraContact: null }]) {
  const view = contactLimitView(l, false);
  assert.equal(view.buyLabel, null);
  assert.equal(view.showUpgrade, false);
  assert.ok(view.body.length > 20);
}

// Business without a plan, where plans can be bought: the plans.
const business = contactLimitView({ code: 'PAID_SUBSCRIPTION_REQUIRED', extraContact: null }, true);
assert.equal(business.title, 'Abonnement kreves');
assert.equal(business.showUpgrade, true);

console.log('contactLimit: ok');
