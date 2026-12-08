import { test } from '@playwright/test';
import { expect, mockApi, shot, watchErrors, USERS } from './helpers/app.js';

/**
 * Payments spec: the profile shows the Stripe payout status (Ikke satt opp / Venter / Klar for
 * utbetalinger) with a button to the payout setup. Nothing while the status cannot be read.
 */

test.describe.configure({ timeout: 120_000 });

const STAGES = [
  {
    name: 'not set up',
    status: { hasAccount: false, payoutReady: false, payoutOnboardingStatus: 'none' },
    label: 'Ikke satt opp',
    button: 'Sett opp utbetaling',
  },
  {
    name: 'pending',
    status: {
      hasAccount: true,
      payoutReady: false,
      payoutOnboardingStatus: 'pending_verification',
    },
    label: 'Venter',
    button: 'Fullfør oppsettet',
  },
  {
    name: 'ready',
    status: { hasAccount: true, payoutReady: true, payoutOnboardingStatus: 'enabled' },
    label: 'Klar for utbetalinger',
    button: 'Se utbetaling',
  },
];

for (const stage of STAGES) {
  test(`profile: Stripe status ${stage.name}`, async ({ page }) => {
    const errors = watchErrors(page);
    await mockApi(page, {
      as: USERS.user,
      routes: { 'GET /api/connect/status': () => stage.status },
    });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/profile');
    const card = page.getByTestId('payout-status-card').locator('visible=true');
    await expect(card.getByTestId('payout-status-label')).toHaveText(stage.label);
    const button = card.getByRole('link', { name: stage.button });
    await expect(button).toHaveAttribute('href', '/settings/payout');
    await card.scrollIntoViewIfNeeded();
    await shot(page, `profile-payout-status-${stage.name.replace(/ /g, '-')}`);
    // The mobile layout has its own copy of the card; exactly one is visible at a time.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId('payout-status-card').locator('visible=true')).toHaveCount(1);
    expect(errors).toEqual([]);
  });
}

test('profile: no Stripe status card when the status cannot be read', async ({ page }) => {
  await mockApi(page, {
    as: USERS.user,
    routes: {
      'GET /api/connect/status': () => ({ status: 503, json: { error: 'Stripe utilgjengelig' } }),
    },
  });
  await page.goto('/profile');
  await expect(page.getByTestId('identity-verification-card').first()).toBeAttached();
  await expect(page.getByTestId('payout-status-card')).toHaveCount(0);
});
