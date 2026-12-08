import { test } from '@playwright/test';
import { expect, mockApi, watchErrors } from './helpers/app.js';

/**
 * Landing «Er pengene mine trygge? Ja.» (Abdi's payments task, section 1): under the customer's
 * three SafePay steps, a line for the person doing the job and «Sett opp utbetaling», which opens
 * the payout settings (after logging in when logged out).
 */
test.describe.configure({ timeout: 120_000 });

const LINE =
  'Skal du få betalt med SafePay? Sett opp utbetaling gratis via Jobblo med Stripe – det tar et par minutter.';

test('a visitor sees the payout line; the button asks to log in first', async ({ page }) => {
  const errors = watchErrors(page);
  await mockApi(page, {});
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');

  const block = page.getByTestId('safepay-payout-setup');
  await block.scrollIntoViewIfNeeded();
  await expect(block).toContainText(LINE);
  // The customer's three steps are still there, above it.
  await expect(page.getByText('Du betaler til SafePay')).toBeVisible();
  // The section alone, for review.
  if (process.env.E2E_SHOTS)
    await page
      .locator('#trygghet')
      .screenshot({ path: `${process.env.E2E_SHOTS}/landing-safepay-payout-desktop.png` });

  await block.getByRole('link', { name: 'Sett opp utbetaling' }).click();
  await expect(page).toHaveURL(/\/login/);
  expect(errors).toEqual([]);
});

test('logged in, «Sett opp utbetaling» opens the payout settings', async ({ page }) => {
  await mockApi(page, {
    as: 'provider',
    routes: {
      'GET /api/connect/status': () => ({
        hasAccount: false,
        payoutReady: false,
        transfersEnabled: false,
        payoutEnabled: false,
      }),
    },
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const block = page.getByTestId('safepay-payout-setup');
  await block.scrollIntoViewIfNeeded();
  await expect(block).toContainText(LINE);
  if (process.env.E2E_SHOTS)
    await page
      .locator('#trygghet')
      .screenshot({ path: `${process.env.E2E_SHOTS}/landing-safepay-payout-mobile.png` });
  await block.getByRole('link', { name: 'Sett opp utbetaling' }).click();
  await expect(page).toHaveURL(/\/settings\/payout$/);
});

test('«Hvordan fungerer det?» step 04 says payouts are set up with Stripe via Jobblo', async ({
  page,
}) => {
  await mockApi(page, {});
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');
  const section = page.locator('#slik-fungerer-det');
  await section.scrollIntoViewIfNeeded();
  await expect(section).toContainText('Få betalt trygt');
  await expect(section).toContainText(
    'Sett opp utbetaling med Stripe via Jobblo. Pengene holdes trygt og utbetales når jobben er godkjent.'
  );
  await expect(section).not.toContainText(
    'Betalingen frigis via SafePay så snart jobben er godkjent.'
  );
  if (process.env.E2E_SHOTS)
    await section.screenshot({ path: `${process.env.E2E_SHOTS}/landing-how-it-works-step4.png` });
});

test('hero: free to post, 3 % only with SafePay (desktop)', async ({ page }) => {
  await mockApi(page, {});
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');
  const free = page.getByRole('button', { name: 'Gratis å legge ut' });
  const fee = page.getByRole('button', { name: '3 % kun når du bruker SafePay' });
  await expect(free).toBeVisible();
  await expect(fee).toBeVisible();
  await expect(page.getByText('3 % når jobben faktisk blir gjort')).toHaveCount(0);
  if (process.env.E2E_SHOTS)
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/landing-hero-fee.png` });
  await fee.click();
  // The fee link still opens Medlemskap, which sends a visitor to log in first (as before).
  await expect(page).toHaveURL(/\/login$/);
});

// ── Logo strip: only what works today; no Vipps until Vipps on Stripe is live; no Tøyen without an agreement ──
const strip = (page) => page.getByTestId('trust-bar');

test('logo strip without Vipps payment: Apple Pay, BankID, Stripe (no Vipps, no Tøyen)', async ({
  page,
}) => {
  await mockApi(page, {
    routes: {
      'GET /api/promotions/config': () => ({ enabled: false, priceNok: 15, durationMinutes: 1440 }),
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');
  await expect(strip(page)).toHaveAttribute(
    'aria-label',
    'Betaling og innlogging: Apple Pay, BankID, Stripe'
  );
  await expect(strip(page).locator('[title="Vipps"]')).toHaveCount(0);
  await expect(strip(page).locator('[title="Tøyen Unlimited"]')).toHaveCount(0);
  if (process.env.E2E_SHOTS)
    await strip(page).screenshot({ path: `${process.env.E2E_SHOTS}/landing-logos-today.png` });
});

test('no Vipps logo anywhere, even with the Vipps promotion switched on', async ({ page }) => {
  // Client decision 2026-12-07: no direct Vipps for launch; the logo waits for Vipps on Stripe.
  await mockApi(page, {
    routes: {
      'GET /api/promotions/config': () => ({ enabled: true, priceNok: 15, durationMinutes: 1440 }),
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');
  await expect(strip(page)).toHaveAttribute(
    'aria-label',
    'Betaling og innlogging: Apple Pay, BankID, Stripe'
  );
  await expect(strip(page).locator('[title="Vipps"]')).toHaveCount(0);
  // The footer (on every page) neither.
  await expect(page.locator('footer').getByRole('img', { name: 'Vipps' })).toHaveCount(0);
  await expect(page.locator('footer').getByRole('img', { name: 'Stripe' }).first()).toBeVisible();
  if (process.env.E2E_SHOTS)
    await page
      .locator('footer')
      .screenshot({ path: `${process.env.E2E_SHOTS}/footer-no-vipps.png` });
});

test('the admin switch «Vis Vipps-logo» brings Vipps back in the strip and the footer', async ({
  page,
}) => {
  await mockApi(page, {
    routes: {
      'GET /api/config/public': () => ({ VIPPS_PAYMENT_LIVE: true }),
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');
  await expect(strip(page)).toHaveAttribute(
    'aria-label',
    'Betaling og innlogging: Apple Pay, BankID, Vipps, Stripe'
  );
  await expect(page.locator('footer').getByRole('img', { name: 'Vipps' })).toBeVisible();
});

test('«Klar til å komme i gang?»: "Gratis å registrere seg."', async ({ page }) => {
  await mockApi(page, {});
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');
  // The green block: the heading's text column and its parent (no <section> around it).
  const band = page
    .getByRole('heading', { name: 'Klar til å komme i gang?' })
    .locator('xpath=../..');
  await band.scrollIntoViewIfNeeded();
  await expect(band.getByText('Gratis å registrere seg.', { exact: true })).toBeVisible();
  await expect(page.getByText(/ingen abonnement nødvendig/)).toHaveCount(0);
  if (process.env.E2E_SHOTS)
    await band.screenshot({ path: `${process.env.E2E_SHOTS}/landing-cta.png` });
});
