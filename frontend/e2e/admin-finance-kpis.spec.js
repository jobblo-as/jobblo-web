import { test } from '@playwright/test';
import { expect, mockApi, shot, watchErrors } from './helpers/app.js';

/** Super Admin → Nøkkeltall: MRR, subscribers per package, contacts, promotions, refunds. */

const kpis = (mode, mrr) => ({
  success: true,
  data: {
    mode,
    mrr,
    subscribers: 4,
    byStatus: { active: 2, past_due: 1, canceling: 1 },
    subscriptionsByProvider: {
      stripe: { subscribers: 3, mrr: 487 },
      vipps: { subscribers: 1, mrr: 99 },
    },
    vippsSubscriptions: { subscribers: 1, mrr: 99, paymentsThisMonth: 1, revenueThisMonthNok: 99 },
    packages: [
      {
        planId: 'p0',
        name: 'Standard',
        type: 'private',
        price: 0,
        subscribers: 3,
        mrr: 0,
        free: true,
      },
      { planId: 'p1', name: 'Plus', type: 'private', price: 99, subscribers: 2, mrr: 188 },
      { planId: 'p2', name: 'Start', type: 'business', price: 199, subscribers: 2, mrr: 398 },
    ],
    contacts: { paid: 3, includedUsed: 2, extraUsed: 1, applicationsThisMonth: 5, freeApprox: 2 },
    promotions: {
      boughtThisMonth: 4,
      revenueThisMonthNok: 108,
      activeNow: 2,
      urgent: { boughtThisMonth: 2, revenueThisMonthNok: 78, activeNow: 1 },
      vipps: { boughtThisMonth: 2, revenueThisMonthNok: 30, activeNow: 1 },
    },
    refunds: {
      safePayCount: 1,
      safePayNok: 500,
      promotionCount: 1,
      promotionNok: 39,
      totalNok: 539,
    },
  },
});

test('MRR, packages and this month, live by default; the mode switch asks again', async ({
  page,
}) => {
  const errors = watchErrors(page);
  const { calls } = await mockApi(page, {
    as: 'superAdmin',
    routes: {
      'GET /api/admin/finance/kpis': ({ url }) => {
        const mode = url.searchParams.get('mode');
        return kpis(mode, mode === 'test' ? 99 : 586);
      },
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/dashboard/finance-kpis');

  await expect(page.getByRole('heading', { name: 'Nøkkeltall' }).first()).toBeVisible();
  expect(calls.find((c) => c.pathname === '/api/admin/finance/kpis').search).toContain('mode=live');
  await expect(page.getByText(/586\s?kr/).first()).toBeVisible();
  const table = page.getByRole('table');
  await expect(table.getByRole('row', { name: /Standard.*gratis/ })).toBeVisible();
  await expect(table.getByRole('row', { name: /Start\s+Bedrift/ })).toContainText('398');
  await expect(page.getByText('2 av 5 søknader')).toBeVisible();
  await expect(page.getByText(/539\s?kr/).first()).toBeVisible();
  // Promotions: Haster and Fremheving together on the card, each on its own below.
  await expect(page.getByText('4 · 108 kr · 2 aktive')).toBeVisible();
  await expect(page.getByTestId('promotion-split')).toContainText(
    'Haster 2 (78 kr, 1 aktive), Fremheving 2 (30 kr, 1 aktive)'
  );
  // Plans paid with Vipps: in the totals, and split out with this month's Vipps charges.
  await expect(page.getByTestId('kpi-vipps-subscriptions')).toContainText(
    /kort \(Stripe\) 3 \(487\s?kr MRR\), Vipps 1 \(99\s?kr MRR\)\. Vipps-trekk denne måneden: 1 \(99\s?kr\)/
  );
  await shot(page, 'admin-finance-kpis');

  await page.getByLabel('Stripe-modus').click();
  await page.getByRole('option', { name: 'Test', exact: true }).click();
  await expect(page.getByText(/^99\s?kr$/).first()).toBeVisible();
  expect(
    calls.some((c) => c.pathname === '/api/admin/finance/kpis' && /mode=test/.test(c.search))
  ).toBe(true);
  expect(errors).toEqual([]);
});
