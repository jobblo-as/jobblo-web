import { test } from '@playwright/test';
import { expect, mockApi, shot, watchErrors } from './helpers/app.js';

/** Super Admin → Promotering: active «Haster» posts with start/expiry, and all purchases. */

const HOUR = 3600 * 1000;
const at = (ms) => new Date(Date.now() + ms).toISOString();
const owner = { id: 'u1', name: 'Kari Nordmann', email: 'kari@example.test' };

const active = {
  success: true,
  data: {
    durationMinutes: 4320,
    summary: { active: 2, expiringWithin24h: 1, neverExpires: 1, unusedPrepaid: 3 },
    rows: [
      {
        job: { id: 'j1', title: 'Male stue', status: 'open' },
        owner,
        source: 'purchase',
        start: at(-70 * HOUR),
        expiry: at(2 * HOUR),
        neverExpires: false,
        amountNok: 39,
        stripeMode: 'live',
      },
      {
        job: { id: 'j2', title: 'Flytte sofa', status: 'open' },
        owner,
        source: 'admin',
        start: null,
        expiry: null,
        neverExpires: true,
        amountNok: null,
        stripeMode: null,
      },
    ],
  },
};

const purchase = (id, status) => ({
  id,
  status,
  amountNok: 39,
  stripeMode: 'live',
  createdAt: at(-HOUR),
  paidAt: at(-HOUR),
  refundedAt: null,
  start: status === 'consumed' ? at(-HOUR) : null,
  user: owner,
  job: status === 'consumed' ? { id: 'j1', title: 'Male stue', urgentUntil: at(2 * HOUR) } : null,
});

test('active posts with start and expiry; purchases with a status filter', async ({ page }) => {
  const errors = watchErrors(page);
  const { calls } = await mockApi(page, {
    as: 'superAdmin',
    routes: {
      'GET /api/admin/promotions/active': () => active,
      'GET /api/admin/promotions/purchases': ({ url }) => {
        const status = url.searchParams.get('status');
        const purchases = status
          ? [purchase('p2', status)]
          : [purchase('p1', 'paid'), purchase('p2', 'consumed')];
        return {
          success: true,
          data: { purchases },
          pagination: {
            page: 1,
            limit: 20,
            total: purchases.length,
            totalPages: 1,
            hasNextPage: false,
            hasPreviousPage: false,
          },
        };
      },
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/dashboard/promotions');

  await expect(page.getByRole('heading', { name: 'Promotering' }).first()).toBeVisible();
  await expect(page.getByText('Varighet nå: 3 døgn', { exact: false })).toBeVisible();
  const table = page.getByRole('table');
  await expect(table.getByRole('row', { name: /Male stue/ })).toContainText(' igjen');
  await expect(table.getByRole('row', { name: /Flytte sofa/ })).toContainText('Utløper aldri');
  await expect(table.getByRole('row', { name: /Flytte sofa/ })).toContainText('Satt av admin');
  await shot(page, 'admin-promotions-active');

  await page.getByRole('tab', { name: 'Alle kjøp' }).click();
  await expect(page.getByText('Ikke brukt ennå')).toBeVisible();
  await page.getByLabel('Alle statuser').click();
  await page.getByRole('option', { name: 'Brukt', exact: true }).click();
  await expect(page.getByRole('table').getByRole('row', { name: /Brukt/ })).toBeVisible();
  expect(
    calls.some(
      (c) => c.pathname === '/api/admin/promotions/purchases' && /status=consumed/.test(c.search)
    )
  ).toBe(true);
  await shot(page, 'admin-promotions-purchases');
  expect(errors).toEqual([]);
});

// ── Fremheving (Vipps): «Sponset» posts and every Vipps payment ─────────────────────────────
const vippsActive = {
  success: true,
  data: {
    priceNok: 15,
    durationMinutes: 1440,
    summary: {
      active: 2,
      expiringWithin24h: 1,
      neverExpires: 1,
      reservedUnused: 2,
      inProgress: 1,
      paidThisMonth: 4,
      revenueThisMonthNok: 60,
    },
    rows: [
      {
        job: { id: 'j3', title: 'Klippe hekk', status: 'open' },
        owner,
        source: 'purchase',
        start: at(-20 * HOUR),
        expiry: at(4 * HOUR),
        neverExpires: false,
        amountNok: 15,
        vippsMode: 'test',
        prepaid: true,
      },
      {
        job: { id: 'j4', title: 'Vaske vinduer', status: 'open' },
        owner,
        source: 'admin',
        start: null,
        expiry: null,
        neverExpires: true,
        amountNok: null,
        vippsMode: null,
        prepaid: false,
      },
    ],
  },
};
const vippsPayment = (id, status, extra = {}) => ({
  id,
  reference: `jobblo-promo-${id}`,
  status,
  prepaid: false,
  amountNok: 15,
  vippsMode: 'test',
  vippsState: status === 'paid' ? 'AUTHORIZED' : null,
  pspReference: null,
  createdAt: at(-HOUR),
  authorizedAt: null,
  paidAt: status === 'paid' ? at(-HOUR) : null,
  endedAt: null,
  start: status === 'paid' ? at(-HOUR) : null,
  expiry: status === 'paid' ? at(23 * HOUR) : null,
  user: owner,
  job: { id: 'j3', title: 'Klippe hekk' },
  ...extra,
});

test('Fremheving (Vipps): active «Sponset» posts and every Vipps payment, with a status filter', async ({
  page,
}) => {
  const errors = watchErrors(page);
  const { calls } = await mockApi(page, {
    as: 'superAdmin',
    routes: {
      'GET /api/admin/promotions/active': () => active,
      'GET /api/admin/promotions/vipps/active': () => vippsActive,
      'GET /api/admin/promotions/vipps/purchases': ({ url }) => {
        const status = url.searchParams.get('status');
        const purchases = status
          ? [vippsPayment('v2', status, { prepaid: true, job: null })]
          : [
              vippsPayment('v1', 'paid'),
              vippsPayment('v2', 'authorized', { prepaid: true, job: null }),
            ];
        return {
          success: true,
          data: { purchases },
          pagination: {
            page: 1,
            limit: 20,
            total: purchases.length,
            totalPages: 1,
            hasNextPage: false,
            hasPreviousPage: false,
          },
        };
      },
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/dashboard/promotions');

  // «Haster» stays the first view; Vipps is its own tab.
  await expect(page.getByRole('tab', { name: 'Haster (Stripe)' })).toHaveAttribute(
    'aria-selected',
    'true'
  );
  await page.getByRole('tab', { name: 'Fremheving' }).click();
  await expect(page.getByText(/Pris nå: 15 kr, varighet: 1 døgn/)).toBeVisible();
  const stats = page.getByTestId('vipps-promotion-stats');
  await expect(stats).toContainText('4 · 60 kr');
  await expect(stats).toContainText('2 · 1');
  await expect(page.getByText('Klippe hekk')).toBeVisible();
  await expect(page.getByText('TEST · ved publisering')).toBeVisible();
  await expect(page.getByText('Utløper aldri')).toBeVisible();
  await expect(page.getByText(/uten utløp \(satt av admin\)/)).toBeVisible();
  await shot(page, 'admin-vipps-promotions-active');

  await page.getByRole('tab', { name: 'Alle betalinger' }).click();
  await expect(page.getByText('jobblo-promo-v1')).toBeVisible();
  await expect(page.getByText('Reservert (ikke publisert)')).toBeVisible();
  await expect(page.getByText('Ikke publisert ennå')).toBeVisible();
  await page.getByRole('combobox').last().click();
  await page.getByRole('option', { name: 'Reservert (ikke publisert)' }).click();
  await expect
    .poll(() =>
      calls.some(
        (c) =>
          c.pathname === '/api/admin/promotions/vipps/purchases' &&
          c.search.includes('status=authorized')
      )
    )
    .toBe(true);
  await shot(page, 'admin-vipps-promotions-payments');
  expect(errors).toEqual([]);
});
