import { test } from '@playwright/test';
import { API, expect, mockApi, shot, watchErrors } from './helpers/app.js';

/**
 * The "Oppussing" page (renovation PDF section 9): businesses with an active business plan see
 * every open renovation project with filters and go to the job to send an offer; a private user
 * sees only their own projects. Who sees what is decided by the server (access: all | own).
 */
test.describe.configure({ timeout: 120_000 });

const TREE = [
  { type: 'county', code: '03', name: 'Oslo' },
  { type: 'county', code: '46', name: 'Vestland' },
];

const card = (over = {}) => ({
  _id: '64e000000000000000000001',
  title: 'Oppussing: bad og kjøkken',
  status: 'open',
  createdAt: '2026-11-28T10:00:00.000Z',
  images: [],
  place: { city: 'Oslo', countyCode: '03', municipalityCode: '0301' },
  home: { sizeM2: 82, rooms: 3, bathrooms: 1, yearBuilt: 1978, homeType: 'leilighet' },
  quality: 'standard',
  budget: 300000,
  areas: [
    {
      key: 'bathroom',
      label: 'Bad',
      scope: 'full',
      quality: 'standard',
      low: 180000,
      high: 260000,
    },
    {
      key: 'kitchen',
      label: 'Kjøkken',
      scope: 'surface',
      quality: 'standard',
      low: 40000,
      high: 70000,
    },
  ],
  estimate: { low: 220000, high: 330000, weeks: [3, 6] },
  ...over,
});

const BERGEN = card({
  _id: '64e000000000000000000002',
  title: 'Oppussing: kjøkken',
  place: { city: 'Bergen', countyCode: '46', municipalityCode: '4601' },
  home: { sizeM2: 60, rooms: 2, bathrooms: 1, yearBuilt: null, homeType: 'enebolig' },
  quality: 'premium',
  budget: null,
  areas: [
    {
      key: 'kitchen',
      label: 'Kjøkken',
      scope: 'full',
      quality: 'premium',
      low: 250000,
      high: 400000,
    },
  ],
  estimate: { low: 250000, high: 400000, weeks: [3, 5] },
});

const routes = (page, { access, projects }) => {
  const queries = [];
  return {
    queries,
    routes: {
      'GET /api/renovation/catalogue': async () =>
        (await page.request.get(`${API}/api/renovation/catalogue`)).json(),
      'GET /api/location-filter/tree': () => TREE,
      'GET /api/renovation/projects': ({ url }) => {
        const query = Object.fromEntries(url.searchParams);
        queries.push(query);
        // A tiny stand-in for the server's filters, enough to see the list change.
        const shown = projects.filter(
          (p) =>
            (!query.area || p.areas.some((a) => a.key === query.area)) &&
            (!query.county || p.place.countyCode === query.county) &&
            (!query.budgetMin || (p.budget ?? -1) >= Number(query.budgetMin))
        );
        return { access, projects: shown, page: 1, limit: 12, total: shown.length };
      },
    },
  };
};

test('business with a plan: all projects, filters, and on to the job to offer', async ({
  page,
}) => {
  const errors = watchErrors(page);
  const mock = routes(page, { access: 'all', projects: [card(), BERGEN] });
  await mockApi(page, { as: 'provider', routes: mock.routes });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/oppussing');

  await expect(page.getByRole('heading', { name: /Oppussingsprosjekter/ })).toBeVisible();
  const cards = page.getByTestId('project-card');
  await expect(cards).toHaveCount(2);
  const oslo = cards.filter({ hasText: 'Oppussing: bad og kjøkken' });
  // Area, home facts, scope and quality, budget and Jobblo's estimate; never an address.
  await expect(oslo).toContainText('Oslo, Oslo');
  await expect(oslo).toContainText('Leilighet · 82 m² · 3 rom · 1 bad · bygget 1978');
  await expect(oslo).toContainText('Bad · total · Standard');
  await expect(oslo).toContainText('Kjøkken · overflate · Standard');
  await expect(oslo).toContainText('300 000 kr');
  await expect(oslo).toContainText('220 000–330 000 kr');
  await expect(cards.filter({ hasText: 'Bergen' })).toContainText('Ikke oppgitt');
  await expect(page.getByTestId('projects-own-only')).toHaveCount(0);
  await shot(page, 'renovation-projects-business');

  // Filters go to the server as allowlisted query params.
  await page.getByLabel('Type').click();
  await page.getByRole('option', { name: 'Bad', exact: true }).click();
  await expect(cards).toHaveCount(1);
  expect(mock.queries.at(-1)).toMatchObject({ area: 'bathroom', page: '1' });
  await page.getByLabel('Type').click();
  await page.getByRole('option', { name: 'Alle typer' }).click();
  await page.getByLabel('Fylke').click();
  await page.getByRole('option', { name: 'Vestland' }).click();
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText('Bergen');
  expect(mock.queries.at(-1)).toMatchObject({ county: '46' });
  await page.getByRole('button', { name: 'Nullstill filtre' }).click();
  await page.getByLabel('Budsjett fra').fill('250 000');
  await expect(cards).toHaveCount(1);
  expect(mock.queries.at(-1)).toMatchObject({ budgetMin: '250000' });
  await page.getByLabel('Kvalitet').click();
  await page.getByRole('option', { name: 'Premium' }).click();
  expect(mock.queries.at(-1)).toMatchObject({ quality: 'premium' });
  await page.getByRole('button', { name: 'Nullstill filtre' }).click();
  await expect(cards).toHaveCount(2);
  await shot(page, 'renovation-projects-filters');

  // "Mine prosjekter" asks the server for the business's own projects.
  await page.getByRole('button', { name: 'Mine prosjekter' }).click();
  await expect.poll(() => mock.queries.at(-1)?.mine).toBe('1');
  await page.getByRole('button', { name: 'Alle prosjekter' }).click();

  await oslo.getByRole('link', { name: 'Se prosjektet og send tilbud' }).click();
  await expect(page).toHaveURL(/\/job-listing\/64e000000000000000000001$/);
  expect(errors).toEqual([]);
});

test('private user: only their own projects, with status and the way to a business plan', async ({
  page,
}) => {
  const mock = routes(page, {
    access: 'own',
    projects: [card({ status: 'paid', title: 'Mitt prosjekt' })],
  });
  await mockApi(page, { as: 'user', routes: mock.routes });
  await page.goto('/oppussing');

  const notice = page.getByTestId('projects-own-only');
  await expect(notice).toContainText('Du ser dine egne prosjekter');
  await expect(notice.getByRole('link', { name: 'Se bedriftsabonnement' })).toHaveAttribute(
    'href',
    '/membership'
  );
  await expect(page.getByRole('button', { name: 'Nullstill filtre' })).toHaveCount(0);
  await expect(page.getByLabel('Type')).toHaveCount(0); // no filters without access
  const cards = page.getByTestId('project-card');
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText('Tildelt');
  await expect(cards.first().getByRole('link', { name: 'Se prosjektet' })).toBeVisible();
  await shot(page, 'renovation-projects-private');
});

test('private user without projects, on a phone: empty state, no sideways scroll', async ({
  page,
}) => {
  const mock = routes(page, { access: 'own', projects: [] });
  await mockApi(page, { as: 'user', routes: mock.routes });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/oppussing');
  await expect(page.getByTestId('projects-empty')).toHaveText(
    'Du har ingen oppussingsprosjekter ennå.'
  );
  await shot(page, 'renovation-projects-empty-mobile');
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

test('signed out: /oppussing asks to log in; the planner links to the page', async ({ page }) => {
  await mockApi(page, {
    routes: {
      'GET /api/renovation/catalogue': async () =>
        (await page.request.get(`${API}/api/renovation/catalogue`)).json(),
    },
  });
  await page.goto('/oppussingskalkulator');
  await expect(page.getByTestId('planner-projects-link')).toHaveAttribute('href', '/oppussing');
  await page.goto('/oppussing');
  await expect(page).not.toHaveURL(/\/oppussing$/);
});
