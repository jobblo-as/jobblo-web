import { test } from '@playwright/test';
import { expect, mockApi, shot, USERS } from './helpers/app.js';

/** The last nine rescan items (docs/state-machines-rescan-2026-12-03.html), web side. */

test('W-30: the cookie choice can be changed in settings', async ({ page }) => {
  await mockApi(page, { as: 'user' });
  // After mockApi's own seed ('rejected'), and only on the first load: the reload must keep the new choice.
  await page.addInitScript(() => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    localStorage.setItem('cookie-consent', 'accepted');
  });
  await page.goto('/settings/cookies');
  await expect(page.getByTestId('cookie-consent-state')).toHaveText(
    'Du har godtatt alle informasjonskapsler.'
  );
  await page.getByRole('button', { name: 'Bare nødvendige' }).click();
  // Ads were allowed, so the page reloads to drop them, and the choice holds after it.
  await expect(page.getByTestId('cookie-consent-state')).toHaveText(
    'Du bruker bare nødvendige informasjonskapsler.'
  );
  expect(await page.evaluate(() => localStorage.getItem('cookie-consent'))).toBe('rejected');
  await shot(page, 'rescan-w30-cookies');
});

test('W-27: the payout banner follows the live Connect status, not the stored user', async ({
  page,
}) => {
  await mockApi(page, {
    // The stored user still says payouts are on; Stripe has restricted the account since.
    as: { ...USERS.provider, payoutEnabled: true, stripeConnectAccountId: 'acct_1' },
    routes: {
      'GET /api/connect/status': () => ({ payoutReady: false, hasAccount: true }),
      '~GET ^/api/safepay/': () => ({ history: [], items: [] }),
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/settings/safepay');
  await expect(page.getByText('Verifisering kreves for utbetalinger')).toBeVisible();
  await expect(page.getByText('Stripe Connect utbetalingskonto er aktiv')).toHaveCount(0);
});

test('A-16: a reservation on a published job is not called "ikke publisert"', async ({ page }) => {
  const row = (id, job) => ({
    id,
    reference: `ref-${id}`,
    status: 'authorized',
    prepaid: true,
    amountNok: 49,
    vippsMode: 'test',
    vippsState: 'AUTHORIZED',
    pspReference: null,
    createdAt: '2026-12-01T10:00:00.000Z',
    authorizedAt: '2026-12-01T10:01:00.000Z',
    paidAt: null,
    endedAt: null,
    start: null,
    expiry: null,
    user: { id: 'u1', name: 'Kari', email: 'k@test.no' },
    job,
  });
  await mockApi(page, {
    as: 'superAdmin',
    routes: {
      'GET /api/admin/promotions/vipps/active': () => ({
        success: true,
        data: {
          priceNok: 49,
          durationMinutes: 10080,
          summary: {
            active: 0,
            expiringWithin24h: 0,
            neverExpires: 0,
            reservedUnused: 1,
            inProgress: 1,
            paidThisMonth: 0,
            revenueThisMonthNok: 0,
          },
          rows: [],
        },
      }),
      'GET /api/admin/promotions/vipps/purchases': () => ({
        success: true,
        data: { purchases: [row('p1', { id: 'j1', title: 'Male stue' }), row('p2', null)] },
        pagination: { page: 1, limit: 20, total: 2, totalPages: 1 },
      }),
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/dashboard/promotions');
  await page.getByRole('tab', { name: 'Fremheving' }).click();
  await page.getByRole('tab', { name: 'Alle betalinger' }).click();
  await expect(page.getByText('Reservert (trekkes ved publisering)')).toBeVisible();
  await expect(page.getByText('Reservert (ikke publisert)')).toHaveCount(1);
});

test('A-18: a restricted chat has a label and a filter', async ({ page }) => {
  await mockApi(page, {
    as: 'superAdmin',
    routes: {
      '~GET ^/api/admin/chats$': () => ({
        success: true,
        data: {
          chats: [
            {
              _id: 'c1',
              status: 'restricted',
              clientId: { _id: 'u1', name: 'Kari' },
              providerId: { _id: 'u2', name: 'Ola' },
              serviceId: { _id: 's1', title: 'Male stue' },
              reportCount: 0,
              createdAt: '2026-12-01T10:00:00.000Z',
            },
          ],
        },
        pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
      }),
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/dashboard/chats');
  await expect(page.getByText('Begrenset').first()).toBeVisible();
  await expect(page.getByText('restricted', { exact: true })).toHaveCount(0);
});
