import { test } from '@playwright/test';
import { expect, mockApi, shot, watchErrors } from './helpers/app.js';

/** Settings → Kontakter: this period's balance and how each application was paid for. */
test.describe.configure({ timeout: 120_000 });

const contacts = {
  current: {
    status: 'free',
    planType: 'private',
    plan: { id: 'p1', name: 'Standard', price: 0 },
    includedContacts: 5,
    consumedIncludedContacts: 2,
    remainingIncludedContacts: 3,
    period: { start: '2026-11-01T00:00:00.000Z', end: '2026-12-01T00:00:00.000Z', type: 'free' },
  },
  periods: [
    {
      id: 'now',
      periodType: 'free',
      start: '2026-11-01T00:00:00.000Z',
      end: '2026-12-01T00:00:00.000Z',
      plan: { name: 'Standard', type: 'private' },
      included: 5,
      includedUsed: 2,
      includedLeft: 3,
      extraPurchased: 0,
      extraUsed: 0,
      charged: 2,
      free: 1,
    },
    {
      id: 'oct',
      periodType: 'free',
      start: '2026-10-01T00:00:00.000Z',
      end: '2026-11-01T00:00:00.000Z',
      plan: { name: 'Standard', type: 'private' },
      included: 5,
      includedUsed: 4,
      includedLeft: 1,
      extraPurchased: 0,
      extraUsed: 0,
      charged: 4,
      free: 0,
    },
  ],
  history: [
    {
      id: 'r4',
      createdAt: '2026-11-20T10:00:00.000Z',
      status: 'pending',
      job: { id: 'j2', title: 'Flytte sofa', price: 12000 },
      contact: 'reused',
    },
    {
      id: 'r3',
      createdAt: '2026-11-12T10:00:00.000Z',
      status: 'declined',
      job: { id: 'j2', title: 'Flytte sofa', price: 12000 },
      contact: 'included',
    },
    {
      id: 'r2',
      createdAt: '2026-11-10T10:00:00.000Z',
      status: 'accepted',
      job: { id: 'j1', title: 'Male stue', price: 3000 },
      contact: 'free',
    },
  ],
  extraBalance: 1,
  extraOffer: {
    available: true,
    reason: null,
    priceNok: 49,
    maxPerPeriod: 5,
    boughtThisPeriod: 2,
    maxQuantity: 3,
    balance: 1,
    cooldownMinutes: 0,
    unlockAt: null,
  },
  purchases: [
    {
      id: 'p2',
      createdAt: '2026-11-18T10:00:00.000Z',
      status: 'paid',
      amountNok: 49,
      quantity: 1,
      consumedCount: 0,
      paidAt: '2026-11-18T10:05:00.000Z',
      jobRequestIds: [],
      job: { id: 'j3', title: 'Klippe hekk' },
    },
    {
      id: 'p1',
      createdAt: '2026-11-05T10:00:00.000Z',
      status: 'consumed',
      amountNok: 49,
      quantity: 1,
      consumedCount: 1,
      paidAt: '2026-11-05T10:05:00.000Z',
      jobRequestIds: ['r3'],
      job: { id: 'j4', title: 'Bad' },
    },
  ],
};

test('shows the balance, each application and earlier periods', async ({ page }) => {
  const errors = watchErrors(page);
  await mockApi(page, { as: 'user', routes: { 'GET /api/stripe/v2/contacts': () => contacts } });
  await page.goto('/settings/contacts');

  const balance = page.getByTestId('contacts-balance');
  await expect(balance).toContainText('3 av 5 kontakter igjen');
  await expect(balance).toContainText('Standard');

  // Tiles: included, used, left, and extra contacts bought but not used yet.
  const tiles = page.getByTestId('contacts-tiles');
  await expect(tiles).toContainText('Ekstra kontakter');
  await expect(tiles).toContainText('2 kjøpt · 1 brukt');
  await expect(page.getByText('Ekstra kontakter ikke brukt:')).toContainText('1');
  await expect(page.getByText('Betalt for ekstra kontakter:')).toContainText('98 kr');

  const bought = page.getByTestId('contacts-purchases').getByRole('listitem');
  await expect(bought).toHaveCount(2);
  await expect(bought.nth(0)).toContainText('Ikke brukt ennå');
  await expect(bought.nth(1)).toContainText('Brukt');
  await expect(page.getByRole('progressbar', { name: 'Brukte kontakter' })).toHaveAttribute(
    'aria-valuenow',
    '2'
  );

  const rows = page.getByTestId('contacts-history').getByRole('listitem');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText('Samme oppdrag');
  await expect(rows.nth(1)).toContainText('Fra planen');
  await expect(rows.nth(2)).toContainText('Gratis');
  await expect(page.getByText('4 av 5 brukt')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Kontakter' }).first()).toBeVisible();
  await shot(page, 'settings-contacts');

  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, 'settings-contacts-mobile');
  expect(errors).toEqual([]);
});

test('a business without a plan and no applications', async ({ page }) => {
  await mockApi(page, {
    as: 'user',
    routes: {
      'GET /api/stripe/v2/contacts': () => ({
        current: { ...contacts.current, planType: 'business', plan: null, period: null },
        extraBalance: 0,
        extraOffer: null,
        periods: [],
        history: [],
        purchases: [],
      }),
    },
  });
  await page.goto('/settings/contacts');
  await expect(page.getByTestId('contacts-balance')).toContainText(
    'Bedrifter trenger en plan for å kontakte oppdragsgivere'
  );
  await expect(page.getByText('Du har ikke søkt på noen oppdrag ennå.')).toBeVisible();
});

test('a failed load offers a retry', async ({ page }) => {
  let fail = true;
  await mockApi(page, {
    as: 'user',
    routes: {
      'GET /api/stripe/v2/contacts': () => {
        if (fail) return { status: 503, json: { code: 'CONTACT_HISTORY_UNAVAILABLE' } };
        return contacts;
      },
    },
  });
  await page.goto('/settings/contacts');
  await expect(page.getByText('Kunne ikke hente kontaktene dine.')).toBeVisible({
    timeout: 30_000,
  });
  fail = false;
  await page.getByRole('button', { name: 'Prøv igjen' }).click();
  await expect(page.getByTestId('contacts-balance')).toContainText('3 av 5 kontakter igjen');
});

test('buys 1 to maxQuantity contacts; the server confirms the payment', async ({ page }) => {
  const errors = watchErrors(page);
  let paid = false;
  const { calls } = await mockApi(page, {
    as: 'user',
    routes: {
      'GET /api/stripe/v2/contacts': () =>
        paid
          ? {
              ...contacts,
              extraBalance: 4,
              extraOffer: {
                ...contacts.extraOffer,
                available: false,
                reason: 'period_limit_reached',
                boughtThisPeriod: 5,
                maxQuantity: 0,
                balance: 4,
              },
            }
          : contacts,
      // Stripe Checkout stands in as a straight return to the page.
      'POST /api/stripe/create-extra-contact-payment': () => ({
        url: '/settings/contacts?extra_contact=success&session_id=cs_test_e2e',
        sessionId: 'cs_test_e2e',
      }),
      'GET /api/stripe/extra-contact-status/cs_test_e2e': () => {
        paid = true;
        return { status: 'paid', serviceId: null, quantity: 3 };
      },
    },
  });
  await page.goto('/settings/contacts');

  const card = page.getByTestId('buy-extra-contacts');
  await expect(card).toContainText('49 kr per kontakt');
  await expect(card).toContainText('Du kan kjøpe 3 til denne måneden');
  const more = card.getByRole('button', { name: 'Flere kontakter' });
  await more.click();
  await more.click();
  await expect(page.getByTestId('extra-quantity')).toHaveText('3');
  await expect(more).toBeDisabled(); // maxQuantity
  await shot(page, 'settings-contacts-buy');

  await card.getByRole('button', { name: 'Kjøp 3 kontakter – 147 kr' }).click();
  await expect
    .poll(() => calls.find((c) => c.pathname === '/api/stripe/create-extra-contact-payment')?.body)
    .toEqual({ quantity: 3 }); // the price is never sent: the server sets it
  // Back from "Stripe" the page reloads and asks the server. Under a long parallel run that takes
  // 30-50 s (measured with CPU throttling), so wait for the confirmation itself, then the toast.
  await expect
    .poll(() => calls.some((c) => c.pathname === '/api/stripe/extra-contact-status/cs_test_e2e'), {
      timeout: 60_000,
    })
    .toBe(true);
  await expect(page.getByText('Kontaktene er lagt til.')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('contacts-tiles')).toContainText('4');
  await expect(page.getByText('Du har kjøpt 5 av 5 ekstra kontakter denne måneden')).toBeVisible();
  await expect(page).toHaveURL(/\/settings\/contacts$/);
  expect(errors).toEqual([]);
});

test('a refused purchase shows the server message and stays on the page', async ({ page }) => {
  await mockApi(page, {
    as: 'user',
    routes: {
      'GET /api/stripe/v2/contacts': () => contacts,
      'POST /api/stripe/create-extra-contact-payment': () => ({
        status: 409,
        json: { code: 'EXTRA_CONTACT_CHECKOUT_OPEN', message: 'Du har allerede en åpen betaling.' },
      }),
    },
  });
  await page.goto('/settings/contacts');
  await page.getByRole('button', { name: 'Kjøp 1 kontakt – 49 kr' }).click();
  await expect(page.getByText('Du har allerede en åpen betaling.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Kjøp 1 kontakt – 49 kr' })).toBeEnabled();
});

test('a plan without extra contacts says so; a cooldown says when', async ({ page }) => {
  await mockApi(page, {
    as: 'user',
    routes: {
      'GET /api/stripe/v2/contacts': () => ({
        ...contacts,
        extraOffer: {
          ...contacts.extraOffer,
          available: false,
          reason: 'disabled',
          maxQuantity: 0,
          unlockAt: '2026-11-25T15:30:00.000Z',
        },
      }),
    },
  });
  await page.goto('/settings/contacts');
  await expect(page.getByText('Planen din har ikke ekstra kontakter')).toBeVisible();
  await expect(page.getByTestId('buy-extra-contacts')).toHaveCount(0);
  await expect(page.getByTestId('extra-cooldown')).toContainText('Neste ekstra kontakt kan brukes');
});

test('an unpaid open checkout is not called bought; it says it is waiting', async ({ page }) => {
  await mockApi(page, {
    as: 'user',
    routes: {
      'GET /api/stripe/v2/contacts': () => ({
        ...contacts,
        extraOffer: {
          ...contacts.extraOffer,
          available: false,
          reason: 'checkout_open',
          boughtThisPeriod: 0,
          maxQuantity: 0,
          pending: { quantity: 6, expiresAt: '2026-11-25T17:36:03.917Z' },
        },
      }),
    },
  });
  await page.goto('/settings/contacts');
  await expect(page.getByText('Du har en åpen betaling for 6 kontakter')).toBeVisible();
  await expect(page.getByTestId('open-checkout')).toContainText('Den er ikke betalt ennå');
  await expect(page.getByText(/Du har kjøpt \d+ av/)).toHaveCount(0);
  await expect(page.getByTestId('buy-extra-contacts')).toHaveCount(0);
});

const openOffer = {
  ...contacts,
  extraOffer: {
    ...contacts.extraOffer,
    available: false,
    reason: 'checkout_open',
    maxQuantity: 0,
    pending: { quantity: 1, expiresAt: '2026-11-26T23:47:00.000Z' },
  },
};

test('«Fortsett betaling» goes back to the open Stripe checkout', async ({ page }) => {
  const { calls } = await mockApi(page, {
    as: 'user',
    routes: {
      'GET /api/stripe/v2/contacts': () => openOffer,
      // Stripe Checkout stands in as a page on this site.
      'POST /api/stripe/extra-contact/resume': () => ({
        url: '/settings/contacts?extra_contact=success&session_id=cs_test_open',
        sessionId: 'cs_test_open',
      }),
      'GET /api/stripe/extra-contact-status/cs_test_open': () => ({ status: 'paid', quantity: 1 }),
    },
  });
  await page.goto('/settings/contacts');
  await expect(page.getByTestId('open-checkout')).toContainText('åpen betaling for 1 kontakt');
  await page.getByTestId('open-checkout').scrollIntoViewIfNeeded();
  await shot(page, 'settings-contacts-open-checkout');
  await page.getByRole('button', { name: 'Fortsett betaling' }).click();
  // As above: wait for the server confirmation (slow under load), then the toast.
  await expect
    .poll(() => calls.some((c) => c.pathname === '/api/stripe/extra-contact-status/cs_test_open'), {
      timeout: 60_000,
    })
    .toBe(true);
  await expect(page.getByText('Kontaktene er lagt til.')).toBeVisible({ timeout: 20_000 });
  expect(calls.some((c) => c.pathname === '/api/stripe/extra-contact/resume')).toBe(true);
});

test('«Avbryt betalingen» ends it and the buy card comes back', async ({ page }) => {
  let cancelled = false;
  await mockApi(page, {
    as: 'user',
    routes: {
      'GET /api/stripe/v2/contacts': () => (cancelled ? contacts : openOffer),
      'POST /api/stripe/extra-contact/cancel': () => {
        cancelled = true;
        return { status: 'expired' };
      },
    },
  });
  await page.goto('/settings/contacts');
  await page.getByRole('button', { name: 'Avbryt betalingen' }).click();
  await expect(page.getByText('Betalingen er avsluttet. Du kan kjøpe på nytt.')).toBeVisible();
  await expect(page.getByTestId('buy-extra-contacts')).toBeVisible();
  await expect(page.getByTestId('open-checkout')).toHaveCount(0);
});

test('a cancel that came too late (already paid) says the contacts were added', async ({
  page,
}) => {
  await mockApi(page, {
    as: 'user',
    routes: {
      'GET /api/stripe/v2/contacts': () => openOffer,
      'POST /api/stripe/extra-contact/cancel': () => ({ status: 'paid' }),
    },
  });
  await page.goto('/settings/contacts');
  await page.getByRole('button', { name: 'Avbryt betalingen' }).click();
  await expect(page.getByText('Kontaktene er lagt til.')).toBeVisible();
});

test('a purchase opens to its payment details and the jobs it was used on', async ({ page }) => {
  await mockApi(page, { as: 'user', routes: { 'GET /api/stripe/v2/contacts': () => contacts } });
  await page.goto('/settings/contacts');
  const used = page.getByTestId('contacts-purchases').getByRole('listitem').nth(1);
  await expect(page.getByTestId('purchase-details')).toHaveCount(0);
  await used.getByRole('button').click();
  const details = page.getByTestId('purchase-details');
  await expect(details).toContainText('Betalingsdetaljer');
  await expect(details).toContainText('1 kontakt');
  await expect(details).toContainText('49 NOK');
  await expect(details).toContainText('1 av 1');
  await expect(details).toContainText('Kjøpt fra');
  // r3 is the "Flytte sofa" application in the history.
  await expect(details.getByRole('link', { name: 'Flytte sofa' })).toBeVisible();
  await details.scrollIntoViewIfNeeded();
  await shot(page, 'settings-contacts-purchase-details');
  await used.getByRole('button').first().click();
  await expect(page.getByTestId('purchase-details')).toHaveCount(0);
});

test('back from Stripe without paying: the message shows once', async ({ page }) => {
  await mockApi(page, { as: 'user', routes: { 'GET /api/stripe/v2/contacts': () => contacts } });
  await page.goto('/settings/contacts?extra_contact=cancelled');
  await expect(page.getByText('Kjøpet ble avbrutt.')).toBeVisible();
  await page.waitForTimeout(1500); // give a second (StrictMode) run the time to show a copy
  await expect(page.getByText('Kjøpet ble avbrutt.')).toHaveCount(1);
  await expect(page).toHaveURL(/\/settings\/contacts$/);
});
