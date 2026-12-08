import { test } from '@playwright/test';
import { expect, mockApi, shot, watchErrors } from './helpers/app.js';

/** Super Admin → Abonnementer: a new price goes through /price first, then the rest is saved. */

const plan = (over) => ({
  _id: 'p-plus',
  name: 'Plus',
  type: 'private',
  price: 99,
  isActive: true,
  featuresText: ['15 kontakter per måned'],
  entitlements: { freeContact: 15, perContactPrice: 29, maxContact: 0, radius: 50 },
  ...over,
});

async function openPlus(page, priceReply) {
  const errors = watchErrors(page);
  const plans = [plan({ _id: 'p-std', name: 'Standard', price: 0 }), plan({})];
  const { calls } = await mockApi(page, {
    as: 'superAdmin',
    routes: {
      'GET /api/plans': () => plans,
      'GET /api/config': () => [{ key: 'STRIPE_TEST_MODE', value: true }],
      'PUT /api/plans/p-plus/price': priceReply,
      'PUT /api/plans/p-plus': ({ body }) => ({ ...plans[1], ...body }),
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/dashboard/plans');
  await page.getByRole('row', { name: /Plus/ }).getByRole('button').first().click();
  return { calls, errors };
}

test('a new price is sent to /price before the plan is saved', async ({ page }) => {
  const { calls, errors } = await openPlus(page, ({ body }) => ({
    from: 99,
    to: body.price,
    modes: ['test', 'live'],
  }));
  await page.getByLabel('Pris (NOK) *').fill('149');
  await expect(page.getByText('Ny pris lages i Stripe')).toBeVisible();
  await shot(page, 'admin-plan-price');
  await page.getByRole('button', { name: /Lagre/ }).click();
  await expect(page.getByText('Plan oppdatert.')).toBeVisible();

  const priceCall = calls.findIndex((c) => c.pathname === '/api/plans/p-plus/price');
  const saveCall = calls.findIndex((c) => c.method === 'PUT' && c.pathname === '/api/plans/p-plus');
  expect(calls[priceCall].body).toEqual({ price: 149 });
  expect(priceCall).toBeGreaterThan(-1);
  expect(saveCall).toBeGreaterThan(priceCall);
  expect(calls[saveCall].body.price).toBe(149);
  expect(errors).toEqual([]);
});

test('refused while the plan has subscribers: the reason is shown, nothing else is saved', async ({
  page,
}) => {
  const { calls } = await openPlus(page, () => ({
    status: 409,
    json: {
      code: 'PLAN_HAS_SUBSCRIBERS',
      message:
        'Prisen kan ikke endres mens pakken har 2 aktive abonnenter og 0 betalinger som pågår.',
      subscribers: 2,
      checkouts: 0,
    },
  }));
  await page.getByLabel('Pris (NOK) *').fill('149');
  await page.getByRole('button', { name: /Lagre/ }).click();
  await expect(page.getByText(/2 aktive abonnenter/)).toBeVisible();
  expect(calls.some((c) => c.method === 'PUT' && c.pathname === '/api/plans/p-plus')).toBe(false);
});

test('the table shows each plan’s extra contacts; setting a monthly maximum turns them on', async ({
  page,
}) => {
  const plans = [
    plan({ _id: 'p-std', name: 'Standard', price: 0 }),
    plan({ entitlements: { ...plan({}).entitlements, maxContact: 10, ContactUnlock: 60 } }),
  ];
  const { calls } = await mockApi(page, {
    as: 'superAdmin',
    routes: {
      'GET /api/plans': () => plans,
      'GET /api/config': () => [{ key: 'STRIPE_TEST_MODE', value: true }],
      'PUT /api/plans/p-std': ({ body }) => {
        Object.assign(plans[0], body);
        return plans[0];
      },
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/dashboard/plans');
  await expect(page.getByTestId('plan-extra-p-plus')).toContainText('29 NOK · maks 10/mnd');
  await expect(page.getByTestId('plan-extra-p-plus')).toContainText('Ventetid 60 min');
  await expect(page.getByTestId('plan-extra-p-std')).toContainText('Av');
  await expect(page.getByTestId('plan-extra-p-std')).toContainText('Sett maks per måned');
  await shot(page, 'admin-plans-extra-contacts');

  await page
    .getByRole('row', { name: /Standard/ })
    .getByRole('button')
    .first()
    .click();
  await page.getByLabel('Ekstra kontakter: maks kjøp per måned (0 = av)').fill('5');
  await page.getByRole('button', { name: /Lagre/ }).click();
  await expect
    .poll(() => calls.find((c) => c.method === 'PUT' && c.pathname === '/api/plans/p-std')?.body)
    .toMatchObject({ entitlements: expect.objectContaining({ maxContact: 5 }) });
  await expect(page.getByTestId('plan-extra-p-std')).toContainText('29 NOK · maks 5/mnd');
});
