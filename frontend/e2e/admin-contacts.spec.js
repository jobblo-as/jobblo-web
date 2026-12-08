import { test } from '@playwright/test';
import { expect, mockApi, shot, watchErrors } from './helpers/app.js';

/** Super Admin → Kontakter: this period's balances per user, filters, and one user's history. */

const period = {
  periodType: 'free',
  start: '2026-11-01T00:00:00.000Z',
  end: '2026-12-01T00:00:00.000Z',
  plan: { name: 'Standard', type: 'private' },
  included: 5,
  includedUsed: 1,
  includedLeft: 4,
  extraPurchased: 1,
  extraUsed: 1,
  charged: 2,
  free: 1,
};
const kari = {
  id: '64a0000000000000000000c1',
  name: 'Kari Nordmann',
  email: 'kari@example.test',
  planType: 'private',
};

test('contacts overview, search and a user history', async ({ page }) => {
  const errors = watchErrors(page);
  const { calls } = await mockApi(page, {
    as: 'superAdmin',
    routes: {
      'GET /api/admin/contacts': () => ({
        success: true,
        data: {
          summary: {
            users: 1,
            included: 5,
            includedUsed: 1,
            extraPurchased: 1,
            extraUsed: 1,
            extraBoughtThisMonth: 1,
            extraRevenueThisMonthNok: 49,
          },
          users: [{ ...period, id: 'p1', user: kari }],
        },
        pagination: {
          page: 1,
          limit: 20,
          total: 1,
          totalPages: 1,
          hasNextPage: false,
          hasPreviousPage: false,
        },
      }),
      [`GET /api/admin/contacts/users/${kari.id}`]: () => ({
        success: true,
        data: {
          user: kari,
          periods: [{ ...period, id: 'p1' }],
          history: [
            {
              id: 'r1',
              createdAt: '2026-11-20T10:00:00.000Z',
              status: 'pending',
              job: { id: 's1', title: 'Klippe hekk', price: 15000, paymentType: 'Fastpris' },
              contact: 'extra',
            },
            {
              id: 'r2',
              createdAt: '2026-11-19T10:00:00.000Z',
              status: 'pending',
              job: { id: 's2', title: 'Male stue', price: 3000, paymentType: 'Fastpris' },
              contact: 'free',
            },
          ],
          purchases: [
            {
              id: 'x1',
              createdAt: '2026-11-20T09:00:00.000Z',
              status: 'consumed',
              amountNok: 49,
              stripeMode: 'test',
              job: { id: 's1', title: 'Klippe hekk' },
            },
          ],
        },
      }),
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/dashboard/contacts');

  await expect(page.getByRole('heading', { name: 'Kontakter' }).first()).toBeVisible();
  await expect(page.getByText('49 kr').first()).toBeVisible(); // extra revenue this month
  await expect(page.getByRole('button', { name: /Kari Nordmann/ })).toBeVisible();
  await expect(page.getByText('4 igjen')).toBeVisible();

  // Search goes to the API (debounced).
  await page.getByPlaceholder('Søk på navn eller e-post...').fill('kari');
  await expect
    .poll(() =>
      calls.some((c) => c.pathname === '/api/admin/contacts' && /search=kari/.test(c.search))
    )
    .toBe(true);

  // One user's page: how each application was paid for, and the extra purchase.
  await page.getByRole('button', { name: /Kari Nordmann/ }).click();
  await expect(page.getByText('Kari Nordmann · kari@example.test')).toBeVisible();
  await expect(page.getByText('Ekstra kjøpt', { exact: true })).toBeVisible();
  await expect(page.getByText('Gratis', { exact: true }).last()).toBeVisible();
  await expect(page.getByText('Ekstra kontakter kjøpt')).toBeVisible();
  await shot(page, 'admin-contacts');

  // Read-only: the page never writes.
  expect(
    calls.filter((c) => c.pathname.startsWith('/api/admin/contacts') && c.method !== 'GET')
  ).toEqual([]);
  expect(errors).toEqual([]);
});
