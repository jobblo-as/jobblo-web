import { test } from '@playwright/test';
import { expect, mockApi, shot, watchErrors } from './helpers/app.js';

/**
 * Developer → Stripe Connect health with point 2's direct accounts: a provider with an older and
 * a direct account has two rows, the direct one is marked, a click opens that account's detail
 * (`?account=`), and «Resync» is only offered on the account our flags describe (`current`).
 */
test.describe.configure({ timeout: 120_000 });

const OLA = '64a0000000000000000000aa';
const stripe = (ready, status = ready ? 'enabled' : 'restricted') => ({
  ready,
  status,
  payoutsEnabled: ready,
  transfersEnabled: true,
  chargesEnabled: true,
  disabledReason: null,
  currentlyDue: 0,
  pastDue: ready ? 0 : 1,
  pendingVerification: 0,
  currentDeadline: null,
  country: 'NO',
  created: '2026-12-01T10:00:00.000Z',
});
const row = (accountId, kind, current, ready, issues = []) => ({
  userId: OLA,
  name: 'TEST Ola',
  email: 'ola@example.test',
  accountId,
  kind,
  current,
  db: { payoutEnabled: true, status: 'enabled', lastRefreshed: null },
  stripe: stripe(ready),
  heldNok: 0,
  heldOrders: 0,
  issues,
  worst: issues[0]?.severity ?? null,
});
const SCAN = {
  generatedAt: '2026-12-08T10:00:00.000Z',
  mode: 'test',
  stripeError: null,
  providers: [
    row('acct_old_ola', 'platform', false, false, [
      { code: 'past_due', severity: 'high', detail: '1 requirement(s) past due' },
    ]),
    row('acct_dir_ola', 'direct', true, true),
  ],
  withoutAccount: [],
  orphanAccounts: [],
  failedPayouts: [],
  bankFailures: [],
  summary: {
    accounts: 2,
    direct: 1,
    ready: 1,
    restricted: 1,
    pending: 0,
    missing: 0,
    staleFlags: 0,
    blockedNok: 0,
    failedPayouts: 0,
    bankFailures: 0,
  },
};
const detail = (kind) => ({
  mode: 'test',
  user: {
    _id: OLA,
    name: 'TEST Ola',
    email: 'ola@example.test',
    accountId: kind === 'direct' ? 'acct_dir_ola' : 'acct_old_ola',
    kind,
    current: kind === 'direct',
    db: {
      payoutEnabled: true,
      status: 'enabled',
      chargesEnabled: true,
      detailsSubmitted: true,
      lastRefreshed: null,
      connectedAt: null,
    },
  },
  stripeError: null,
  stripe: null,
  issues: [],
  payouts: [],
  bankPayouts: [],
  heldOrders: [],
});

test('Connect health: the direct account has its own row, detail and resync', async ({ page }) => {
  const errors = watchErrors(page);
  const { calls } = await mockApi(page, {
    as: 'developer',
    routes: {
      'GET /api/developer/connect': () => ({ success: true, data: SCAN }),
      [`GET /api/developer/connect/${OLA}`]: ({ url }) => ({
        success: true,
        data: detail(url.searchParams.get('account') === 'platform' ? 'platform' : 'direct'),
      }),
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/developer/connect');

  // Two rows for one provider (keyed by account, not by user), the direct one marked.
  await expect(page.getByText('acct_old_ola')).toBeVisible();
  await expect(page.getByText('acct_dir_ola')).toBeVisible();
  await expect(page.getByTestId('connect-direct-badge')).toHaveCount(1);
  await shot(page, 'developer-connect-direct');

  // The direct row opens the direct account; it is current, so resync is offered.
  await page.getByText('acct_dir_ola').click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByText('acct_dir_ola')).toBeVisible();
  await expect(sheet.getByText('direct', { exact: true })).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Resync flags from Stripe' })).toBeVisible();
  expect(
    calls.some(
      (c) => c.pathname === `/api/developer/connect/${OLA}` && c.search === '?account=direct'
    )
  ).toBe(true);
  await shot(page, 'developer-connect-direct-sheet');
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);

  // The older row opens the older account; our flags do not describe it, so no resync.
  await page.getByText('acct_old_ola').click();
  await expect(sheet.getByText('acct_old_ola')).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Resync flags from Stripe' })).toHaveCount(0);
  expect(
    calls.some(
      (c) => c.pathname === `/api/developer/connect/${OLA}` && c.search === '?account=platform'
    )
  ).toBe(true);
  expect(errors).toEqual([]);
});
