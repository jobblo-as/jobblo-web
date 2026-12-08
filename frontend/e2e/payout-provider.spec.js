import { test } from '@playwright/test';
import { SERVICE, expect, mockApi, watchErrors } from './helpers/app.js';

/**
 * The person doing the job and payouts (Abdi's payments task 1): the apply dialog says what
 * getting paid with SafePay needs and where they stand, and «Mine søknader» reminds them while
 * payouts are not set up.
 */
test.describe.configure({ timeout: 120_000 });

const shotDir = process.env.E2E_SHOTS;
const jobRoutes = (payoutReady, service = SERVICE) => ({
  [`GET /api/services/${service._id}`]: () => service,
  'GET /api/connect/status': () => ({ payoutReady, hasAccount: payoutReady }),
  'GET /api/stripe/v2/entitlements': () => ({
    includedContacts: 5,
    consumedIncludedContacts: 0,
    remainingIncludedContacts: 5,
  }),
  'GET /api/config/FREE_PRIVATE_JOBS_UNDER_10000': () => ({ value: false }),
});
const NOTE = 'For å motta SafePay-betalinger må du ha satt opp utbetaling.';

test('a SafePay job: the apply dialog says payouts are set up', async ({ page }) => {
  const errors = watchErrors(page);
  await mockApi(page, { as: 'provider', routes: jobRoutes(true) });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`/job-listing/${SERVICE._id}`);
  await page.getByRole('button', { name: 'Send forespørsel', exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Send forespørsel' });
  const note = dialog.getByTestId('provider-payout-note');
  await expect(note).toContainText(NOTE);
  await expect(note).toContainText(
    'Utbetaling er satt opp. Du får pengene når jobben er godkjent.'
  );
  if (shotDir) await dialog.screenshot({ path: `${shotDir}/apply-payout-ready.png` });
  expect(errors).toEqual([]);
});

test('a direct-payment job: asking for SafePay without payouts offers to set them up', async ({
  page,
}) => {
  const direct = { ...SERVICE, safePayPreferred: false };
  await mockApi(page, { as: 'provider', routes: jobRoutes(false, direct) });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`/job-listing/${SERVICE._id}`);
  await page.getByRole('button', { name: 'Send forespørsel', exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Send forespørsel' });
  // Direct payment: nothing about payouts until they ask for SafePay.
  await expect(dialog.getByTestId('provider-payout-note')).toHaveCount(0);
  await dialog.getByRole('switch', { name: 'Jeg ønsker SafePay' }).click();
  const note = dialog.getByTestId('provider-payout-note');
  await expect(note).toContainText(NOTE);
  await expect(note.getByRole('link', { name: 'Sett opp utbetaling' })).toHaveAttribute(
    'href',
    '/settings/payout'
  );
  if (shotDir) await dialog.screenshot({ path: `${shotDir}/apply-payout-missing.png` });
});

const overviewRoutes = (payoutReady) => ({
  'GET /api/connect/status': () => ({ payoutReady, hasAccount: false }),
});

test('«Mine søknader» reminds while payouts are not set up', async ({ page }) => {
  const errors = watchErrors(page);
  await mockApi(page, { as: 'provider', routes: overviewRoutes(false) });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/my-applicants');
  await page
    .getByRole('tab', { name: /Mine søknader/ })
    .first()
    .click();
  const reminder = page.getByTestId('payout-reminder');
  await expect(reminder).toContainText('Du har ikke satt opp utbetaling ennå');
  await expect(reminder.getByRole('link', { name: 'Sett opp utbetaling' })).toHaveAttribute(
    'href',
    '/settings/payout'
  );
  if (shotDir) await page.screenshot({ path: `${shotDir}/my-applications-payout-reminder.png` });
  expect(errors).toEqual([]);
});

test('no reminder once payouts are ready', async ({ page }) => {
  await mockApi(page, { as: 'provider', routes: overviewRoutes(true) });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/my-applicants');
  await page
    .getByRole('tab', { name: /Mine søknader/ })
    .first()
    .click();
  await expect(page.getByText(/Du har ikke søkt på noe ennå|Mine søknader/).first()).toBeVisible();
  await expect(page.getByTestId('payout-reminder')).toHaveCount(0);
});

// The provider's order page (Abdi's payments task 1): a paid SafePay order waiting to start
// says up front that payouts are missing, instead of only after "Start jobben" fails.
const ORDER_ID = '64d000000000000000000077';
const orderRoutes = (connect) => ({
  [`GET /api/safepay/orders/${ORDER_ID}`]: () => ({
    order: {
      _id: ORDER_ID,
      status: 'paid',
      paymentStatus: 'paid',
      serviceId: SERVICE,
      customerId: { _id: 'u-customer', name: 'Kari' },
      providerId: { _id: 'u-provider', name: 'Ola' },
      agreedPrice: 3000,
      checklist: [],
      history: [],
      beforeImages: [],
      afterImages: [],
      createdAt: '2026-10-20T10:00:00.000Z',
      updatedAt: '2026-10-21T10:00:00.000Z',
    },
    calculation: { basePrice: 3000, fee: 90, customerFee: 90, total: 3090, providerNet: 3000 },
    isProvider: true,
    isCustomer: false,
    activeDispute: null,
  }),
  'GET /api/connect/status': connect,
});

test('provider order page: payouts missing shows the set-up box before starting', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await mockApi(page, {
    as: 'provider',
    routes: orderRoutes(() => ({ payoutReady: false, hasAccount: false })),
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`/provider/orders/${ORDER_ID}`);
  const box = page.getByTestId('provider-order-payout');
  await expect(box).toContainText('Du må fullføre og verifisere Stripe Connect-kontoen din');
  if (shotDir) {
    await box.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${shotDir}/provider-order-payout-missing.png` });
  }
  await box.getByRole('button', { name: 'Fullfør Stripe Connect' }).click();
  await expect(page).toHaveURL(/\/settings\/payout$/);
  expect(errors).toEqual([]);
});

test('provider order page: no box when ready, and none while the status cannot be read', async ({
  page,
}) => {
  await mockApi(page, {
    as: 'provider',
    routes: orderRoutes(() => ({ payoutReady: true, hasAccount: true })),
  });
  await page.goto(`/provider/orders/${ORDER_ID}`);
  await expect(page.getByRole('button', { name: 'Start jobben' })).toBeVisible();
  await expect(page.getByTestId('provider-order-payout')).toHaveCount(0);

  // A failed status read is not "ready" and not "missing": nothing is claimed, the server
  // still checks when "Start jobben" is pressed.
  await mockApi(page, {
    as: 'provider',
    routes: orderRoutes(() => ({ status: 503, json: { error: 'Stripe utilgjengelig' } })),
  });
  await page.goto(`/provider/orders/${ORDER_ID}`);
  await expect(page.getByRole('button', { name: 'Start jobben' })).toBeVisible();
  await expect(page.getByTestId('provider-order-payout')).toHaveCount(0);
});

test('direct charges on: a provider with only the older account is asked to set up the new one', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await mockApi(page, {
    as: 'provider',
    routes: {
      'GET /api/connect/status': () => ({
        hasAccount: true,
        mode: 'test',
        payoutReady: true,
        transfersEnabled: true,
        payoutOnboardingStatus: 'enabled',
        payoutEnabled: true,
        chargesEnabled: true,
        detailsSubmitted: true,
        accountId: 'acct_old',
        needsDirectAccount: true,
      }),
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/settings/payout');
  await expect(page.getByTestId('payout-direct-account-note')).toContainText(
    'SafePay-betalinger går nå direkte til din egen Stripe-konto'
  );
  await expect(page.getByRole('button', { name: 'Sett opp ny utbetalingskonto' })).toBeVisible();
  if (shotDir) await page.screenshot({ path: `${shotDir}/payout-direct-account-note.png` });
  expect(errors).toEqual([]);
});
