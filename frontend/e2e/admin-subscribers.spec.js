import { test } from '@playwright/test';
import { expect, mockApi, shot, watchErrors } from './helpers/app.js';

/** Super Admin → Abonnenter: who is on which package, the price, status and next step. */

const sub = (over) => ({
  id: over.id,
  user: { id: `u-${over.id}`, name: over.name, email: `${over.id}@example.test` },
  plan: { id: 'p-plus', name: 'Plus', type: 'private' },
  priceNok: 99,
  status: 'active',
  stripeMode: 'live',
  autoRenew: true,
  startedAt: '2026-10-01T00:00:00.000Z',
  currentPeriodEnd: '2026-12-01T00:00:00.000Z',
  nextRenewalAt: '2026-12-01T00:00:00.000Z',
  cancellationEffectiveAt: null,
  paymentRecoveryStatus: 'none',
  gracePeriodEndsAt: null,
  pendingPlanChange: null,
  ...over,
});

const ALL = [
  sub({ id: 'kari', name: 'Kari Nordmann', priceNok: 89 }),
  sub({
    id: 'ola',
    name: 'Ola Firma',
    plan: { id: 'p-start', name: 'Start', type: 'business' },
    priceNok: 199,
    status: 'past_due',
    paymentRecoveryStatus: 'retrying',
    gracePeriodEndsAt: '2026-12-01T00:00:00.000Z',
  }),
  sub({
    id: 'per',
    name: 'Per',
    status: 'canceling',
    cancellationEffectiveAt: '2026-12-01T00:00:00.000Z',
  }),
];

test('list with price, status and next step; the status filter asks the server', async ({
  page,
}) => {
  const errors = watchErrors(page);
  const { calls } = await mockApi(page, {
    as: 'superAdmin',
    routes: {
      'GET /api/admin/subscribers': ({ url }) => {
        const status = url.searchParams.get('status');
        const rows = status ? ALL.filter((s) => s.status === status) : ALL;
        return {
          success: true,
          data: {
            mode: 'live',
            summary: { pending: 0, active: 1, past_due: 1, canceling: 1, canceled: 2, expired: 0 },
            plans: [
              { id: 'p-plus', name: 'Plus', type: 'private' },
              { id: 'p-start', name: 'Start', type: 'business' },
            ],
            subscribers: rows,
          },
          pagination: {
            page: 1,
            limit: 20,
            total: rows.length,
            totalPages: 1,
            hasNextPage: false,
            hasPreviousPage: false,
          },
        };
      },
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/dashboard/subscribers');

  await expect(page.getByRole('heading', { name: 'Abonnenter' }).first()).toBeVisible();
  const table = page.getByRole('table');
  await expect(table.getByRole('row', { name: /Kari Nordmann/ })).toContainText('89 kr/mnd');
  await expect(table.getByRole('row', { name: /Kari Nordmann/ })).toContainText('Neste betaling');
  await expect(table.getByRole('row', { name: /Ola Firma/ })).toContainText('Betaling feilet');
  await expect(table.getByRole('row', { name: /Ola Firma/ })).toContainText('Frist');
  await expect(table.getByRole('row', { name: /Per/ })).toContainText('Avsluttes');
  expect(calls.find((c) => c.pathname === '/api/admin/subscribers').search).toContain('mode=live');
  await shot(page, 'admin-subscribers');

  await page.getByLabel('Alle statuser').click();
  await page.getByRole('option', { name: 'Betaling feilet', exact: true }).click();
  await expect(table.getByRole('row', { name: /Kari Nordmann/ })).toHaveCount(0);
  expect(
    calls.some((c) => c.pathname === '/api/admin/subscribers' && /status=past_due/.test(c.search))
  ).toBe(true);
  expect(errors).toEqual([]);
});

test('"Betaling: Vipps" lists the plans paid with Vipps', async ({ page }) => {
  const errors = watchErrors(page);
  const vippsRow = sub({ id: 'siri', name: 'Siri Vipps', provider: 'vipps', priceNok: 99 });
  const { calls } = await mockApi(page, {
    as: 'superAdmin',
    routes: {
      'GET /api/admin/subscribers': ({ url }) => {
        const vipps = url.searchParams.get('provider') === 'vipps';
        const rows = vipps ? [vippsRow] : ALL;
        return {
          success: true,
          data: {
            mode: 'live',
            provider: vipps ? 'vipps' : 'stripe',
            summary: {
              pending: 0,
              active: rows.length,
              past_due: 0,
              canceling: 0,
              canceled: 0,
              expired: 0,
            },
            plans: [{ id: 'p-plus', name: 'Plus', type: 'private' }],
            subscribers: rows,
          },
          pagination: {
            page: 1,
            limit: 20,
            total: rows.length,
            totalPages: 1,
            hasNextPage: false,
            hasPreviousPage: false,
          },
        };
      },
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/dashboard/subscribers');
  const table = page.getByRole('table');
  await expect(table.getByRole('row', { name: /Kari Nordmann/ })).toBeVisible();
  expect(calls.find((c) => c.pathname === '/api/admin/subscribers').search).toContain(
    'provider=stripe'
  );

  await page.getByLabel('Betaling').click();
  await page.getByRole('option', { name: 'Vipps', exact: true }).click();
  const row = table.getByRole('row', { name: /Siri Vipps/ });
  await expect(row).toContainText('99 kr/mnd');
  await expect(row).toContainText('Vipps');
  await expect(table.getByRole('row', { name: /Kari Nordmann/ })).toHaveCount(0);
  expect(
    calls.some((c) => c.pathname === '/api/admin/subscribers' && /provider=vipps/.test(c.search))
  ).toBe(true);
  await shot(page, 'admin-subscribers-vipps');
  expect(errors).toEqual([]);
});
