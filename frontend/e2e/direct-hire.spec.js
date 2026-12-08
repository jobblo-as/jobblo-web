import { test } from '@playwright/test';
import { expect, mockApi, shot, watchErrors, SERVICE, USERS } from './helpers/app.js';

/**
 * Hiring without SafePay ("Velg uten SafePay"): the owner picks an applicant directly, sees
 * the direct-order panel instead of SafePay steps, and marks the job done.
 */

const ORDER_ID = '64d000000000000000000009';
const METHODS = 'Dere kan betale med Vipps, bankoverføring eller kontant.';
const WARNING =
  'Ved direkte betaling har du ikke SafePay-beskyttelse. Avtalen og betalingen er mellom dere, og Jobblo er ikke part i den.';
const provider = { ...USERS.provider, lastName: 'Utfører', averageRating: 4.5 };

const applicant = {
  _id: 'req-1',
  status: 'pending',
  message: 'Jeg kan!',
  appliedAt: '2026-10-20T11:00:00.000Z',
  providerWantsSafePay: true,
  applicant: {
    ...provider,
    skills: [],
    locations: [],
    rating: 4.5,
    reviewCount: 2,
    completedJobs: 3,
  },
};

test('a direct job: "Velg tilbyder" hires directly, its panel, and "Marker som betalt og ferdig"', async ({
  page,
}) => {
  const errors = watchErrors(page);
  let activeOrder = null;
  const { calls } = await mockApi(page, {
    as: 'user',
    routes: {
      [`GET /api/applicants/${SERVICE._id}`]: () => ({
        service: { ...SERVICE, price: 3000, safePayPreferred: false },
        applicants: [applicant],
        activeOrder,
      }),
      'POST /api/safepay/create-contract': ({ body }) => {
        activeOrder = {
          _id: ORDER_ID,
          status: 'accepted',
          providerId: provider._id,
          paymentMethod: 'direct',
        };
        return { orderId: ORDER_ID, paymentMethod: body.direct ? 'direct' : 'safepay' };
      },
      [`POST /api/safepay/orders/${ORDER_ID}/complete-direct`]: () => {
        activeOrder = {
          ...activeOrder,
          status: 'completed',
          directPaidAt: '2026-12-08T12:00:00.000Z',
        };
        return { orderId: ORDER_ID, status: 'completed', directPaidAt: activeOrder.directPaidAt };
      },
    },
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/job-applicants/${SERVICE._id}`);

  await expect(page.getByText('Ønsker SafePay')).toBeVisible();
  // The owner chose direct payment: no SafePay steps or fees, direct hiring comes first.
  await expect(page.getByTestId('direct-job-note')).toContainText('Du har valgt direkte betaling');
  // How to pay directly, and the warning (payments spec).
  await expect(page.getByTestId('direct-job-note')).toContainText(METHODS);
  await expect(page.getByTestId('direct-payment-card')).toContainText(METHODS);
  await expect(page.getByTestId('direct-payment-card')).toContainText(WARNING);
  await expect(page.getByText('SafePay-gebyr')).toHaveCount(0);
  await expect(page.getByText('Avtal betalingen')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Velg og start SafePay' })).toHaveCount(0);
  await shot(page, 'direct-job-applicants');
  await page.getByRole('button', { name: 'Velg tilbyder' }).click();

  const hire = calls.find((c) => c.pathname === '/api/safepay/create-contract');
  expect(hire.body).toMatchObject({ applicantId: provider._id, requestId: 'req-1', direct: true });
  const panel = page.getByTestId('direct-order-panel');
  await expect(panel).toContainText('Avtalt uten SafePay');
  await expect(panel).toContainText(METHODS);
  await expect(panel.getByTestId('direct-payment-warning')).toHaveText(WARNING);
  await expect(page).toHaveURL(new RegExp(`/job-applicants/${SERVICE._id}$`)); // no checkout
  await shot(page, 'direct-hire-panel');

  // Not paid yet: no «Betalt» line while the job is running.
  await expect(panel.getByTestId('direct-paid-at')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Marker som betalt og ferdig' }).click();
  await expect(panel).toContainText('Oppdraget er fullført');
  await expect(panel.getByTestId('direct-paid-at')).toHaveText(/^Betalt direkte 8\. des\.? 2026$/);
  await expect(panel.getByRole('button', { name: 'Marker som betalt og ferdig' })).toHaveCount(0);
  await shot(page, 'direct-hire-paid');
  expect(calls.some((c) => c.pathname === `/api/safepay/orders/${ORDER_ID}/complete-direct`)).toBe(
    true
  );
  expect(errors).toEqual([]);
});

test('a direct job can still hire with SafePay ("Velg med SafePay")', async ({ page }) => {
  const { calls } = await mockApi(page, {
    as: 'user',
    routes: {
      [`GET /api/applicants/${SERVICE._id}`]: () => ({
        service: { ...SERVICE, price: 3000, safePayPreferred: false },
        applicants: [applicant],
        activeOrder: null,
      }),
      'POST /api/safepay/create-contract': () => ({ orderId: ORDER_ID, paymentMethod: 'safepay' }),
    },
  });
  await page.goto(`/job-applicants/${SERVICE._id}`);
  await page.getByRole('button', { name: 'Velg med SafePay' }).click();
  await expect
    .poll(() => calls.find((c) => c.pathname === '/api/safepay/create-contract')?.body)
    .toBeTruthy();
  const hire = calls.find((c) => c.pathname === '/api/safepay/create-contract');
  expect(hire.body).not.toHaveProperty('direct');
});

test('a SafePay job is unchanged: SafePay first, its steps and its fees', async ({ page }) => {
  await mockApi(page, {
    as: 'user',
    routes: {
      [`GET /api/applicants/${SERVICE._id}`]: () => ({
        service: { ...SERVICE, price: 3000 }, // no field: an older job, SafePay
        applicants: [applicant],
        activeOrder: null,
      }),
    },
  });
  await page.goto(`/job-applicants/${SERVICE._id}`);
  await expect(page.getByRole('button', { name: 'Velg og start SafePay' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Velg uten SafePay' })).toBeVisible();
  await expect(page.getByText('SafePay-gebyr')).toBeVisible();
  await expect(page.getByTestId('direct-job-note')).toHaveCount(0);
  await expect(page.getByTestId('direct-payment-card')).toHaveCount(0);
});

test('a SafePay job: "Velg uten SafePay" shows the warning first; Avbryt hires nobody', async ({
  page,
}) => {
  const errors = watchErrors(page);
  const { calls } = await mockApi(page, {
    as: 'user',
    routes: {
      [`GET /api/applicants/${SERVICE._id}`]: () => ({
        service: { ...SERVICE, price: 3000 },
        applicants: [applicant],
        activeOrder: null,
      }),
      'POST /api/safepay/create-contract': () => ({ orderId: ORDER_ID, paymentMethod: 'direct' }),
    },
  });
  await page.goto(`/job-applicants/${SERVICE._id}`);
  const shown = [];

  page.once('dialog', (dialog) => {
    shown.push(dialog.message());
    dialog.dismiss();
  });
  await page.getByRole('button', { name: 'Velg uten SafePay' }).click();
  await expect.poll(() => shown.length).toBe(1);
  expect(shown[0]).toContain(WARNING);
  expect(shown[0]).toContain(METHODS);
  expect(calls.some((c) => c.pathname === '/api/safepay/create-contract')).toBe(false);

  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Velg uten SafePay' }).click();
  await expect
    .poll(() => calls.find((c) => c.pathname === '/api/safepay/create-contract')?.body)
    .toMatchObject({ direct: true });
  expect(errors).toEqual([]);
});

test('above the SafePay limit (20 000 kr for launch): SafePay is off, a direct hire is offered', async ({
  page,
}) => {
  await mockApi(page, {
    as: 'user',
    routes: {
      [`GET /api/applicants/${SERVICE._id}`]: () => ({
        service: { ...SERVICE, price: 25000 },
        applicants: [applicant],
        activeOrder: null,
      }),
    },
  });
  await page.goto(`/job-applicants/${SERVICE._id}`);
  await expect(page.getByTestId('safepay-limit-note')).toContainText('opp til 20 000 kr');
  await expect(page.getByRole('button', { name: 'Velg og start SafePay' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Velg uten SafePay' })).toBeEnabled();
  await expect(page.getByText('SafePay anbefales for oppdrag over')).toHaveCount(0);
  await shot(page, 'safepay-limit-applicants');
});
