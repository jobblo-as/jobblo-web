import { test } from '@playwright/test';
import { expect, mockApi, shot, watchErrors } from './helpers/app.js';

/** Super Admin → Priser og grenser: the four business settings and the change log. */

const setting = (over) => ({
  integer: true,
  isDefault: true,
  updatedAt: null,
  ...over,
});

const state = () => ({
  settings: [
    setting({
      key: 'FREE_PRIVATE_JOB_PRICE_LIMIT',
      label: 'Grense for gratis kontakt (privat)',
      description: 'Private brukere kontakter gratis på oppdrag under dette beløpet.',
      unit: 'kr',
      min: 0,
      max: 1000000,
      default: 5000,
      value: 5000,
    }),
    setting({
      key: 'SAFEPAY_FEE_PERCENT',
      label: 'SafePay-gebyr',
      description: 'Gjelder nye SafePay-betalinger. Betalte ordrer beholder sin sats.',
      unit: '%',
      integer: false,
      min: 0,
      max: 20,
      default: 3,
      value: 3,
    }),
    // The fee's floor, as the backend lists it (services/config/settings.js).
    setting({
      key: 'SAFEPAY_FEE_MIN_NOK',
      label: 'Minste SafePay-gebyr',
      description:
        'Inkl. mva. Gebyret er prosenten over, men aldri under dette beløpet. Gjelder nye SafePay-betalinger.',
      unit: 'kr',
      min: 0,
      max: 10000,
      default: 29,
      value: 29,
    }),
    setting({
      key: 'URGENT_PRICE_NOK',
      label: 'Pris for «Haster»',
      description: 'Gjelder nye kjøp. Stripe krever minst 3 kr.',
      unit: 'kr',
      min: 3,
      max: 10000,
      default: 39,
      value: 39,
    }),
    setting({
      key: 'URGENT_DURATION_MINUTES',
      label: 'Varighet for «Haster»',
      description: 'Hvor lenge merket varer.',
      unit: 'min',
      min: 1,
      max: 43200,
      default: 4320,
      value: 4320,
    }),
    // Renovation point 9: the 2 G line for Byggblankett 3501, set here, not in code.
    setting({
      key: 'RENOVATION_LARGE_PROJECT_KR',
      label: 'Grense for store oppussingsprosjekter (2 G)',
      description:
        'Fra denne prisen nevner oppussingsavtalen standardkontrakten Byggblankett 3501. Vanligvis 2 G (to ganger folketrygdens grunnbeløp); oppdater når G endres i mai. Gjelder nye avtaler, ikke signerte.',
      unit: 'kr',
      min: 10000,
      max: 10000000,
      default: 260000,
      value: 260000,
    }),
    // The payment switches (2026-12-07): on/off and a Stripe id, managed here, not in the env.
    setting({
      key: 'SAFEPAY_VIPPS_ENABLED',
      type: 'boolean',
      label: 'Vipps i SafePay, Haster og fremheving (via Stripe)',
      description: 'Slå på først når Stripe har godkjent Vipps for kontoen.',
      default: false,
      value: false,
    }),
    setting({
      key: 'VIPPS_PAYMENT_LIVE',
      type: 'boolean',
      label: 'Vis Vipps-logo',
      description: 'Viser Vipps-logoen på forsiden, i bunnteksten og i appen.',
      default: false,
      value: false,
    }),
    setting({
      key: 'STRIPE_VAT_TAX_RATE_ID',
      type: 'text',
      label: 'Stripe mva-sats for abonnement (LIVE)',
      description: 'Id for en inkluderende 25 % mva-sats i Stripe (txr_…).',
      default: '',
      value: '',
    }),
  ],
  history: [
    {
      id: 'h1',
      at: '2026-11-24T10:00:00.000Z',
      admin: { name: 'Kari Admin', email: 'kari@example.test' },
      key: 'STRIPE_TEST_MODE',
      from: false,
      to: true,
      description: 'Innstilling endret',
    },
  ],
});

test('settings with bounds; a save sends the number and shows the new value', async ({ page }) => {
  const errors = watchErrors(page);
  const data = state();
  const { calls } = await mockApi(page, {
    as: 'superAdmin',
    routes: {
      'GET /api/admin/settings': () => ({ success: true, data }),
      'PUT /api/admin/settings/URGENT_PRICE_NOK': ({ body }) => {
        const row = data.settings.find((s) => s.key === 'URGENT_PRICE_NOK');
        const from = row.value;
        row.value = body.value;
        row.isDefault = false;
        data.history.unshift({
          id: 'h2',
          at: '2026-11-24T11:00:00.000Z',
          admin: { name: 'TEST Admin', email: 'admin@example.test' },
          key: 'URGENT_PRICE_NOK',
          from,
          to: body.value,
          description: 'Innstilling endret',
        });
        return { success: true, data: { key: 'URGENT_PRICE_NOK', from, to: body.value } };
      },
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/dashboard/business-settings');

  await expect(page.getByRole('heading', { name: 'Priser og grenser' }).first()).toBeVisible();
  const price = page.getByLabel('Pris for «Haster»');
  await expect(price).toHaveValue('39');
  await expect(page.getByText('STRIPE_TEST_MODE')).toBeVisible();
  // The SafePay fee floor is editable like the other settings.
  await expect(page.getByLabel('Minste SafePay-gebyr')).toHaveValue('29');
  await page.getByLabel('Minste SafePay-gebyr').scrollIntoViewIfNeeded();
  await shot(page, 'admin-safepay-fee-floor');
  const twoG = page.getByLabel('Grense for store oppussingsprosjekter (2 G)');
  await expect(twoG).toHaveValue('260000');
  await twoG.scrollIntoViewIfNeeded();
  await shot(page, 'admin-renovation-2g');

  // Below Stripe's minimum: the form refuses before the server is asked.
  await price.fill('2');
  const row = price.locator('xpath=ancestor::form');
  await expect(row.getByRole('button', { name: 'Lagre' })).toBeDisabled();

  await price.fill('15');
  await row.getByRole('button', { name: 'Lagre' }).click();
  await expect(page.getByLabel('Pris for «Haster»')).toHaveValue('15');
  const put = calls.find((c) => c.pathname === '/api/admin/settings/URGENT_PRICE_NOK');
  expect(put.body).toEqual({ value: 15 });
  await expect(page.getByRole('row', { name: /URGENT_PRICE_NOK/ })).toContainText('39 → 15');
  await shot(page, 'admin-business-settings');
  expect(errors).toEqual([]);
});

test('payment switches: on/off saves at once, the VAT rate takes only a tax rate id', async ({
  page,
}) => {
  const errors = watchErrors(page);
  const data = state();
  const { calls } = await mockApi(page, {
    as: 'superAdmin',
    routes: {
      'GET /api/admin/settings': () => ({ success: true, data }),
      '~PUT ^/api/admin/settings/[A-Z_]+$': ({ url, body }) => {
        const key = url.pathname.split('/').pop();
        const row = data.settings.find((s) => s.key === key);
        const from = row.value;
        row.value = body.value;
        row.isDefault = false;
        return { success: true, data: { key, from, to: body.value } };
      },
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/dashboard/business-settings');

  const vipps = page.getByRole('switch', {
    name: 'Vipps i SafePay, Haster og fremheving (via Stripe)',
  });
  await expect(vipps).toHaveAttribute('aria-checked', 'false');
  await vipps.click();
  await expect(vipps).toHaveAttribute('aria-checked', 'true');
  expect(
    calls.find((c) => c.pathname === '/api/admin/settings/SAFEPAY_VIPPS_ENABLED').body
  ).toEqual({ value: true });

  const rate = page.getByLabel('Stripe mva-sats for abonnement (LIVE)');
  const form = rate.locator('xpath=ancestor::form');
  await rate.fill('price_123'); // not a tax rate
  await expect(form.getByRole('button', { name: 'Lagre' })).toBeDisabled();
  await rate.fill('txr_1AbC');
  await form.getByRole('button', { name: 'Lagre' }).click();
  await expect
    .poll(
      () => calls.find((c) => c.pathname === '/api/admin/settings/STRIPE_VAT_TAX_RATE_ID')?.body
    )
    .toEqual({ value: 'txr_1AbC' });
  await page.getByRole('switch', { name: 'Vis Vipps-logo' }).scrollIntoViewIfNeeded();
  await shot(page, 'admin-payment-switches');
  expect(errors).toEqual([]);
});
