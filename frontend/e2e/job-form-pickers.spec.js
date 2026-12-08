import { test } from '@playwright/test';
import { expect, mockApi, shot, watchErrors, SERVICE, USERS } from './helpers/app.js';

/** Job form: shadcn date pickers on "Når skal det gjøres?" and the SafePay switch. */
test.describe.configure({ timeout: 120_000 });

const POSTER = { ...USERS.user, phone: '41234567' }; // a new job needs a phone

async function openDraft(page) {
  const errors = watchErrors(page);
  const { calls } = await mockApi(page, {
    as: POSTER,
    routes: {
      'GET /api/job-drafts': () => ({ drafts: [] }),
      'GET /api/job-drafts/d1': () => ({
        draft: {
          _id: 'd1',
          data: {
            title: SERVICE.title,
            description: SERVICE.description,
            categories: 'Maling',
            address: 'Testveien 1',
            city: 'Oslo',
            postalCode: '0150',
            countyCode: '03',
            municipalityCode: '0301',
            latitude: 59.91,
            longitude: 10.75,
            price: 3000,
            paymentType: 'Fastpris',
            durationValue: 2,
            durationUnit: 'hours',
            currentStep: 2,
          },
        },
      }),
      'PUT /api/job-drafts/d1': () => ({ draft: { _id: 'd1' } }),
      'GET /api/location-filter/tree': () => [
        { code: '03', name: 'Oslo', children: [{ code: '0301', name: 'Oslo' }] },
      ],
    },
  });
  await page.goto('/Publish-job?utkast=d1');
  await expect(page.getByText('Steg 2 av 3')).toBeVisible();
  return { calls, errors };
}

/** The enabled day buttons of an open calendar. */
const enabledDays = (calendar) =>
  calendar.locator('button:not([disabled])').filter({ hasText: /^\d{1,2}$/ });

test('dates: a calendar opens, past days are off, a day can be picked and cleared', async ({
  page,
}) => {
  const { errors } = await openDraft(page);
  const from = page.getByRole('button', { name: 'Fra dato' });
  await expect(from).toContainText('Velg dato');
  await expect(page.locator('input[type="date"]')).toHaveCount(0); // no native date inputs left

  await from.click();
  const calendar = page.getByTestId('job-from-date-calendar');
  await expect(calendar).toBeVisible();
  // Yesterday or earlier cannot be picked (min = today): the first enabled day is today.
  const today = String(new Date().getDate());
  await expect(enabledDays(calendar).first()).toHaveText(today);
  await shot(page, 'job-form-date-picker');
  await enabledDays(calendar).first().click();
  await expect(calendar).toHaveCount(0);
  const picked = new Date().toLocaleDateString('nb-NO', { day: 'numeric', month: 'long' });
  await expect(from).toContainText(picked);

  // "Til dato" starts from the chosen "Fra dato".
  await page.getByRole('button', { name: 'Til dato' }).click();
  await expect(enabledDays(page.getByTestId('job-to-date-calendar')).first()).toHaveText(today);
  await page.keyboard.press('Escape');

  // Optional: "Fjern dato" empties it again.
  await from.click();
  await page.getByRole('button', { name: 'Fjern dato' }).click();
  await expect(from).toContainText('Velg dato');
  expect(errors).toEqual([]);
});

test('SafePay is a switch: on by default, off says the provider is paid directly', async ({
  page,
}) => {
  const { errors } = await openDraft(page);
  // The profile phone fills the contact step; wait for it before moving on.
  await expect(page.getByText('412 34 567')).toBeVisible();
  await page.getByRole('button', { name: /Gå videre/ }).click();
  await expect(page.getByText('Steg 3 av 3')).toBeVisible();

  const safePay = page.getByRole('switch', { name: 'Betal trygt med SafePay' });
  await expect(safePay).toBeChecked();
  await expect(page.getByText('Anbefalt. Pengene holdes trygt')).toBeVisible();
  await expect(page.locator('input[type="checkbox"][role="switch"]')).toHaveCount(0);
  await safePay.scrollIntoViewIfNeeded();
  await shot(page, 'job-form-safepay-switch-on');

  await safePay.click();
  await expect(safePay).not.toBeChecked();
  await expect(page.getByText('Du betaler tilbyderen direkte.')).toBeVisible();
  // The payments spec's warning, the moment direct payment is chosen.
  const warning = page.getByTestId('post-job-direct-warning');
  await expect(warning).toContainText(
    'Ved direkte betaling har du ikke SafePay-beskyttelse. Avtalen og betalingen er mellom dere, og Jobblo er ikke part i den.'
  );
  await expect(warning).toContainText('Vipps, bankoverføring eller kontant');
  await warning.scrollIntoViewIfNeeded();
  await shot(page, 'job-form-safepay-switch-off');
  // The label text toggles it too.
  await page.getByText('Betal trygt med SafePay', { exact: true }).click();
  await expect(safePay).toBeChecked();
  await expect(page.getByTestId('post-job-direct-warning')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('editing a job has the third page too: the SafePay switch and the packages', async ({
  page,
}) => {
  const errors = watchErrors(page);
  const job = {
    ...SERVICE,
    userId: { ...POSTER },
    safePayPreferred: false,
    urgent: false,
    location: {
      ...SERVICE.location,
      type: 'Point',
      coordinates: [10.75, 59.91],
      address: 'Testveien 1',
      city: 'Oslo',
      postalCode: '0150',
    },
    countyCode: '03',
    municipalityCode: '0301',
    duration: { value: 2, unit: 'hours' },
  };
  let saved = null;
  await mockApi(page, {
    as: POSTER,
    routes: {
      [`GET /api/services/${SERVICE._id}`]: () => job,
      [`PUT /api/services/${SERVICE._id}`]: ({ body }) => {
        saved = String(body);
        return { ...job, safePayPreferred: true };
      },
      'GET /api/location-filter/tree': () => [
        { code: '03', name: 'Oslo', children: [{ code: '0301', name: 'Oslo' }] },
      ],
    },
  });
  await page.goto(`/Publish-job/${SERVICE._id}`);
  await expect(page.getByText('Steg 1 av 3')).toBeVisible();
  // The form bar's "Neste" (an image carousel on the page has its own).
  await page.getByRole('button', { name: 'Neste', exact: true }).last().click();
  await expect(page.getByText('Steg 2 av 3')).toBeVisible();
  await page.getByRole('button', { name: /Gå videre/ }).click();

  await expect(page.getByText('Steg 3 av 3')).toBeVisible();
  const safePay = page.getByRole('switch', { name: 'Betal trygt med SafePay' });
  await expect(safePay).not.toBeChecked(); // the job's own choice, not the default
  // Standard stays picked: saving costs nothing.
  await expect(page.getByRole('radio', { name: /^Standard/ })).toBeChecked();
  await safePay.click();
  await expect(safePay).toBeChecked();
  await shot(page, 'job-edit-third-page');

  await page.getByRole('button', { name: 'Lagre endringer' }).click();
  await expect.poll(() => saved).toContain('name="safePayPreferred"');
  expect(saved).toMatch(/name="safePayPreferred"\r?\n\r?\ntrue/);
  expect(errors).toEqual([]);
});

/** A published job of POSTER's, opened for editing on page 3. */
async function editJobPage3(page, over = {}, routes = {}) {
  const errors = watchErrors(page);
  const job = {
    ...SERVICE,
    userId: { ...POSTER },
    safePayPreferred: true,
    urgent: false,
    location: {
      ...SERVICE.location,
      type: 'Point',
      coordinates: [10.75, 59.91],
      address: 'Testveien 1',
      city: 'Oslo',
      postalCode: '0150',
    },
    countyCode: '03',
    municipalityCode: '0301',
    duration: { value: 2, unit: 'hours' },
    ...over,
  };
  const { calls } = await mockApi(page, {
    as: POSTER,
    routes: {
      [`GET /api/services/${SERVICE._id}`]: () => job,
      [`PUT /api/services/${SERVICE._id}`]: () => job,
      'GET /api/location-filter/tree': () => [
        { code: '03', name: 'Oslo', children: [{ code: '0301', name: 'Oslo' }] },
      ],
      ...routes,
    },
  });
  await page.route('https://checkout.stripe.test/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<h1>Stripe</h1>' })
  );
  await page.goto(`/Publish-job/${SERVICE._id}`);
  await page.getByRole('button', { name: 'Neste', exact: true }).last().click();
  await expect(page.getByText('Steg 2 av 3')).toBeVisible();
  await page.getByRole('button', { name: /Gå videre/ }).click();
  await expect(page.getByText('Steg 3 av 3')).toBeVisible();
  return { calls, errors };
}

const saves = (calls) =>
  calls.filter((c) => c.method === 'PUT' && c.pathname === `/api/services/${SERVICE._id}`);
const checkouts = (calls) =>
  calls.filter((c) => c.method === 'POST' && c.pathname === '/api/stripe/create-urgent-payment');

test('editing: Hast for the published job saves the edits first, then goes to Stripe', async ({
  page,
}) => {
  const { calls, errors } = await editJobPage3(
    page,
    {},
    {
      'POST /api/stripe/create-urgent-payment': () => ({ url: 'https://checkout.stripe.test/pay' }),
    }
  );
  await page.getByRole('radio', { name: /^Hast/ }).check();
  // Its own pay button replaces "Lagre endringer", and says the edits are saved first.
  await expect(page.getByRole('button', { name: 'Lagre endringer' })).toHaveCount(0);
  await expect(page.getByText('Endringene lagres først.')).toBeVisible();
  await page.getByRole('heading', { name: 'Nesten ferdig!' }).scrollIntoViewIfNeeded();
  await shot(page, 'job-edit-hast');
  await page.getByRole('button', { name: 'Betal 39 kr' }).click();

  await expect(page).toHaveURL('https://checkout.stripe.test/pay');
  // For this job, and the checkout came before the save.
  expect(checkouts(calls)[0].body).toEqual({ serviceId: SERVICE._id });
  expect(saves(calls)).toHaveLength(1);
  expect(calls.indexOf(checkouts(calls)[0])).toBeLessThan(calls.indexOf(saves(calls)[0]));
  expect(errors).toEqual([]);
});

test('editing: a checkout that cannot start saves nothing and stays', async ({ page }) => {
  const { calls } = await editJobPage3(
    page,
    {},
    {
      'POST /api/stripe/create-urgent-payment': () => ({
        status: 503,
        json: { code: 'STRIPE_UNAVAILABLE', message: 'Betaling er ikke tilgjengelig nå.' },
      }),
    }
  );
  await page.getByRole('radio', { name: /^Hast/ }).check();
  await page.getByRole('button', { name: 'Betal 39 kr' }).click();
  await expect(page.getByText('Betaling er ikke tilgjengelig nå.')).toBeVisible();
  expect(saves(calls)).toHaveLength(0);
  await expect(page.getByText('Steg 3 av 3')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Betal 39 kr' })).toBeEnabled();
});

test('editing a job that is already «Haster»: nothing to buy, saving works', async ({ page }) => {
  const { calls } = await editJobPage3(page, { urgent: true });
  await expect(page.getByTestId('already-urgent')).toContainText('allerede merket «Haster»');
  await expect(page.getByRole('radio', { name: /^Hast/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Lagre endringer' }).click();
  await expect.poll(() => saves(calls).length).toBe(1);
  expect(checkouts(calls)).toHaveLength(0);
});
