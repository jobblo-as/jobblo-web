import { test } from '@playwright/test';
import { API, USERS, expect, mockApi, shot, watchErrors } from './helpers/app.js';

/**
 * Offers on renovation projects (renovation PDF section 10): a business sends an offer with
 * price, what is included, start, duration and validity; the customer compares the offers next
 * to their budget and Jobblo's estimate, asks in chat, and accepts one.
 */
test.describe.configure({ timeout: 120_000 });

const JOB_ID = '64f000000000000000000001';
const CUSTOMER = USERS.user;
const day = (offset) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const JOB = (over = {}) => ({
  _id: JOB_ID,
  title: 'Oppussing: bad og kjøkken',
  description: 'Vi ønsker tilbud på hele jobben.',
  status: 'open',
  price: 300000,
  paymentType: 'Anbud',
  categories: ['Oppussing'],
  images: [],
  location: { city: 'Oslo', coordinates: [10.75, 59.91] },
  userId: { _id: CUSTOMER._id, name: CUSTOMER.name, role: 'user' },
  renovation: {
    plan: {
      facts: { sizeM2: 82, rooms: 3, bathrooms: 1 },
      quality: 'standard',
      areas: [{ key: 'bathroom', scope: 'full', quality: 'standard' }],
      budget: 300000,
    },
    acceptedRequestId: null,
  },
  ...over,
});

const jobRoutes = (job) => ({
  [`GET /api/services/${JOB_ID}`]: () => job,
  'GET /api/orders/requests/my': () => [],
  'GET /api/connect/status': () => ({ payoutReady: true }),
  'GET /api/stripe/v2/entitlements': () => ({
    includedContacts: 35,
    consumedIncludedContacts: 1,
    remainingIncludedContacts: 34,
  }),
});

test('business: sends an offer with price, included, start, duration and validity', async ({
  page,
}) => {
  const errors = watchErrors(page);
  const sent = [];
  await mockApi(page, {
    as: 'provider',
    routes: {
      ...jobRoutes(JOB()),
      'POST /api/orders/request': ({ body }) => {
        sent.push(body);
        return { status: 201, json: { _id: 'r1', status: 'pending', chatId: 'c1' } };
      },
    },
  });
  await page.goto(`/jobs/${JOB_ID}`);
  await expect(page.getByRole('heading', { name: 'Oppussing: bad og kjøkken' })).toBeVisible({
    timeout: 30_000,
  });
  await page.getByRole('button', { name: 'Send tilbud', exact: true }).first().click();

  const dialog = page.getByRole('dialog', { name: 'Send tilbud' });
  await expect(dialog).toContainText('Jobblo er ikke part i avtalen');
  await expect(dialog).toContainText('Å sende et tilbud bruker én kontakt.');
  // Nothing filled in: the form says what is missing and sends nothing.
  await dialog.getByRole('button', { name: 'Send tilbud' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Oppgi en pris.');

  await dialog.getByLabel('Pris for hele jobben (kr)').fill('250000');
  // With VAT is the default; this business quotes without.
  await expect(dialog.getByRole('radio', { name: 'Inkl. mva.' })).toHaveAttribute(
    'aria-checked',
    'true'
  );
  await dialog.getByRole('radio', { name: 'Eks. mva.' }).click();
  await expect(dialog.getByLabel('Pris for hele jobben (kr)')).toHaveValue(/^250\s000$/);
  await dialog
    .getByLabel('Hva er inkludert')
    .fill('Riving, membran, flis, toalett og servant. Rørlegger og elektriker inkludert.');
  await dialog.getByRole('button', { name: 'Oppstart' }).click();
  // The calendar (shadcn): tomorrow, or the 1st of next month at a month's end.
  const calendar = page.locator('[data-slot="calendar"], .rdp-root').last();
  await calendar.locator('button:not([disabled])', { hasText: /^\d+$/ }).nth(1).click();
  await dialog.getByLabel('Varighet (dager)').fill('21');
  await shot(page, 'renovation-offer-form');
  await dialog.getByRole('button', { name: 'Send tilbud' }).click();

  await expect.poll(() => sent.length).toBe(1);
  const [{ serviceId, offer }] = sent;
  expect(serviceId).toBe(JOB_ID);
  expect(offer).toMatchObject({
    price: 250000,
    vatIncluded: false,
    durationDays: 21,
    validUntil: day(14),
  });
  expect(offer.includes).toMatch(/^Riving/);
  expect(offer.startDate > day(0)).toBe(true);
  await expect(page.getByText('Tilbudet er sendt. Kunden kan svare deg i chatten.')).toBeVisible();
  expect(errors).toEqual([]);
});

test('business: a project with an accepted offer takes no more offers', async ({ page }) => {
  await mockApi(page, {
    as: 'provider',
    routes: jobRoutes(
      JOB({ renovation: { ...JOB().renovation, acceptedRequestId: '64f0000000000000000000aa' } })
    ),
  });
  await page.goto(`/jobs/${JOB_ID}`);
  await expect(page.getByTestId('project-taken')).toHaveText(
    'Prosjektet er tatt. Kunden har valgt et tilbud.'
  );
  await shot(page, 'renovation-offer-project-taken');
});

const OFFERS = () => ({
  project: {
    _id: JOB_ID,
    title: 'Oppussing: bad og kjøkken',
    status: 'open',
    createdAt: '2026-11-28T10:00:00.000Z',
    images: [],
    place: { city: 'Oslo', countyCode: '03', municipalityCode: '0301' },
    home: { sizeM2: 82, rooms: 3, bathrooms: 1, yearBuilt: 1978, homeType: 'leilighet' },
    quality: 'standard',
    budget: 300000,
    areas: [],
    estimate: { low: 220000, high: 330000, weeks: [3, 6] },
    taken: false,
  },
  acceptedRequestId: null,
  offers: [
    {
      _id: 'o1',
      status: 'pending',
      createdAt: '2026-11-29T10:00:00.000Z',
      message: 'Vi kan starte tidlig.',
      offer: {
        price: 240000,
        includes: 'Alt arbeid og materialer.',
        startDate: `${day(10)}T00:00:00.000Z`,
        durationDays: 18,
        validUntil: `${day(20)}T00:00:00.000Z`,
      },
      expired: false,
      business: { _id: 'b1', name: 'Bygg Bjørn AS', avatarUrl: null },
      chatId: 'chat-b1',
    },
    {
      _id: 'o2',
      status: 'pending',
      createdAt: '2026-11-29T11:00:00.000Z',
      message: null,
      offer: {
        price: 345000,
        vatIncluded: false,
        includes: 'Premium flis, varmekabler.',
        startDate: `${day(30)}T00:00:00.000Z`,
        durationDays: 25,
        validUntil: `${day(25)}T00:00:00.000Z`,
      },
      expired: false,
      business: { _id: 'b2', name: 'Bad & Fliser AS', avatarUrl: null },
      chatId: 'chat-b2',
    },
    {
      _id: 'o3',
      status: 'pending',
      createdAt: '2026-11-20T11:00:00.000Z',
      message: null,
      offer: {
        price: 260000,
        includes: 'Arbeid.',
        startDate: `${day(5)}T00:00:00.000Z`,
        durationDays: 20,
        validUntil: `${day(-1)}T00:00:00.000Z`,
      },
      expired: true,
      business: { _id: 'b3', name: 'Cecilie Bygg', avatarUrl: null },
      chatId: 'chat-b3',
    },
  ],
});

test('customer: offers side by side with budget and estimate, accept one', async ({ page }) => {
  const errors = watchErrors(page);
  let state = OFFERS();
  const accepted = [];
  await mockApi(page, {
    as: 'user',
    routes: {
      ...jobRoutes(JOB()),
      [`GET /api/renovation/projects/${JOB_ID}/offers`]: () => state,
      '~POST ^/api/renovation/offers/[^/]+/accept$': ({ url }) => {
        const requestId = url.pathname.split('/')[4];
        accepted.push(requestId);
        state = {
          ...state,
          acceptedRequestId: requestId,
          project: { ...state.project, taken: true },
          offers: state.offers.map((o) => ({
            ...o,
            status: o._id === requestId ? 'accepted' : 'declined',
          })),
        };
        return { requestId, chatId: 'chat-b1', declined: 2 };
      },
    },
  });

  // The owner's button on the job page leads to the offers.
  await page.goto(`/jobs/${JOB_ID}`);
  await page.getByRole('button', { name: 'Se tilbud', exact: true }).first().click();
  await expect(page).toHaveURL(new RegExp(`/oppussing/${JOB_ID}/tilbud$`));

  await expect(page.getByTestId('offers-budget')).toHaveText('300 000 kr');
  await expect(page.getByTestId('offers-estimate')).toHaveText('220 000–330 000 kr');
  const cards = page.getByTestId('offer-card');
  await expect(cards).toHaveCount(3);
  const bjorn = cards.filter({ hasText: 'Bygg Bjørn AS' });
  await expect(bjorn).toContainText('240 000 kr');
  await expect(bjorn).toContainText('Innenfor budsjettet ditt');
  await expect(bjorn).toContainText('Innenfor Jobblos prisanslag');
  await expect(bjorn).toContainText('ca. 18 dager');
  await expect(bjorn).toContainText('Vi kan starte tidlig.');
  const fliser = cards.filter({ hasText: 'Bad & Fliser AS' });
  // Quoted without VAT: compared with VAT (345 000 × 1.25 = 431 250) against budget and estimate.
  await expect(fliser).toContainText('345 000 kr eks. mva.');
  await expect(fliser.getByTestId('offer-vat-total')).toHaveText('≈ 431 250 kr inkl. mva.');
  await expect(fliser).toContainText('131 250 kr over budsjettet ditt');
  await expect(bjorn.getByTestId('offer-vat-total')).toHaveCount(0);
  await expect(cards.filter({ hasText: 'Bygg Bjørn AS' })).toContainText('240 000 kr inkl. mva.');
  await expect(fliser).toContainText('Over Jobblos prisanslag');
  const expired = cards.filter({ hasText: 'Cecilie Bygg' });
  await expect(expired).toContainText('Utløpt');
  await expect(expired.getByRole('button', { name: 'Godta tilbudet' })).toHaveCount(0);
  await expect(bjorn.getByRole('link', { name: 'Still spørsmål i chatten' })).toHaveAttribute(
    'href',
    '/messages/chat-b1'
  );
  await expect(page.getByText(/Jobblo er ikke part i avtalen/)).toBeVisible();
  await shot(page, 'renovation-offers-compare');

  await bjorn.getByRole('button', { name: 'Godta tilbudet' }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toContainText('Bygg Bjørn AS på 240 000 kr');
  await confirm.getByRole('button', { name: 'Godta tilbudet' }).click();
  await expect.poll(() => accepted).toEqual(['o1']);

  await expect(page.getByTestId('offer-accepted-banner')).toContainText(
    'Du har godtatt tilbudet fra Bygg Bjørn AS'
  );
  await expect(bjorn).toContainText('Godtatt');
  await expect(fliser).toContainText('Ikke valgt');
  await expect(page.getByRole('button', { name: 'Godta tilbudet' })).toHaveCount(0);
  await shot(page, 'renovation-offers-accepted');
  expect(errors).toEqual([]);
});

test('customer: the own project card links to its offers with the count', async ({ page }) => {
  await mockApi(page, {
    as: 'user',
    routes: {
      'GET /api/renovation/catalogue': async () =>
        (await page.request.get(`${API}/api/renovation/catalogue`)).json(),
      'GET /api/renovation/projects': () => ({
        access: 'own',
        projects: [{ ...OFFERS().project, areas: [], offers: 3 }],
        page: 1,
        limit: 12,
        total: 1,
      }),
    },
  });
  await page.goto('/oppussing');
  const link = page.getByTestId('project-offers-link');
  await expect(link).toHaveText('Se tilbud (3)');
  await expect(link).toHaveAttribute('href', `/oppussing/${JOB_ID}/tilbud`);
});

test('customer on a phone: the offers fit without sideways scroll', async ({ page }) => {
  await mockApi(page, {
    as: 'user',
    routes: { [`GET /api/renovation/projects/${JOB_ID}/offers`]: () => OFFERS() },
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/oppussing/${JOB_ID}/tilbud`);
  await expect(page.getByTestId('offer-card')).toHaveCount(3);
  await shot(page, 'renovation-offers-mobile');
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

test('customer: an offer without VAT is compared with VAT added', async ({ page }) => {
  const base = OFFERS();
  // 260 000 eks. mva. is 325 000 with VAT: over the 300 000 budget, inside the estimate.
  const offer = { ...base.offers[1], offer: { ...base.offers[1].offer, price: 260000 } };
  await mockApi(page, {
    as: 'user',
    routes: {
      [`GET /api/renovation/projects/${JOB_ID}/offers`]: () => ({ ...base, offers: [offer] }),
    },
  });
  await page.goto(`/oppussing/${JOB_ID}/tilbud`);
  const card = page.getByTestId('offer-card');
  await expect(card).toContainText('260 000 kr eks. mva.');
  await expect(card.getByTestId('offer-vat-total')).toHaveText('≈ 325 000 kr inkl. mva.');
  await expect(card).toContainText('25 000 kr over budsjettet ditt');
  await expect(card).toContainText('Innenfor Jobblos prisanslag');
  await expect(card).not.toContainText('Innenfor budsjettet ditt');
  await shot(page, 'renovation-offers-vat');
});
