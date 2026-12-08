import { test } from '@playwright/test';
import { API, expect, mockApi, shot, watchErrors } from './helpers/app.js';

/**
 * "Hent annonsen fra FINN" in the renovation planner (renovation PDF section 1): offered only
 * when the server has FINN fetching on (FINN_FETCH_ENABLED, off until FINN allows it). The
 * listing's text goes into the text field and the AI reads facts from it. FINN itself is never
 * contacted here: the server's answer is mocked.
 */
test.describe.configure({ timeout: 120_000 });

const catalogue = (page, finnFetch) => async () => ({
  ...(await (await page.request.get(`${API}/api/renovation/catalogue`)).json()),
  finnFetch,
});

const LISTING_TEXT =
  'Pen 3-roms leilighet på Grünerløkka\n82 m², byggeår 1978\nOriginalt kjøkken fra 1985.';

test('FINN fetching on: the listing text is fetched and read by the AI', async ({ page }) => {
  const errors = watchErrors(page);
  const finnCalls = [];
  const factsCalls = [];
  await mockApi(page, {
    as: 'user',
    routes: {
      'GET /api/renovation/catalogue': catalogue(page, true),
      'POST /api/renovation/finn': ({ body }) => {
        finnCalls.push(body);
        return { finnCode: '412345678', title: 'Pen 3-roms leilighet', text: LISTING_TEXT };
      },
      'POST /api/ai/renovation-facts': ({ body }) => {
        factsCalls.push(body);
        return {
          success: true,
          facts: {
            sizeM2: 82,
            rooms: 3,
            bathrooms: 1,
            yearBuilt: 1978,
            homeType: 'leilighet',
            standardNotes: [{ area: 'kitchen', text: 'Originalt kjøkken fra 1985' }],
            outdatedAreas: ['kitchen'],
            photoAreas: [],
          },
        };
      },
    },
  });
  await page.goto('/oppussingskalkulator');
  await expect(page.getByTestId('finn-fetch')).toHaveCount(0); // nothing to fetch yet
  await page
    .getByPlaceholder('https://www.finn.no/... eller 412345678')
    .fill('https://www.finn.no/realestate/homes/ad.html?finnkode=412345678');
  await expect(page.getByText('Vi henter ikke innhold fra FINN selv.')).toHaveCount(0);
  await page.getByTestId('finn-fetch').click();

  await expect
    .poll(() => finnCalls)
    .toEqual([{ finn: 'https://www.finn.no/realestate/homes/ad.html?finnkode=412345678' }]);
  await expect(page.getByPlaceholder(/Kopier beskrivelsen/)).toHaveValue(LISTING_TEXT);
  await expect.poll(() => factsCalls.length).toBe(1);
  expect(factsCalls[0].text).toBe(LISTING_TEXT);
  await expect(page.getByLabel('Størrelse')).toHaveValue('82');
  await shot(page, 'renovation-finn-fetched');
  expect(errors).toEqual([]);
});

test('FINN fetching on, but FINN fails: a clear message, and pasting still works', async ({
  page,
}) => {
  await mockApi(page, {
    as: 'user',
    routes: {
      'GET /api/renovation/catalogue': catalogue(page, true),
      'POST /api/renovation/finn': () => ({
        status: 502,
        json: { error: 'FINN svarte ikke. Prøv igjen, eller lim inn teksten selv.' },
      }),
    },
  });
  await page.goto('/oppussingskalkulator');
  await page.getByPlaceholder('https://www.finn.no/... eller 412345678').fill('412345678');
  await page.getByTestId('finn-fetch').click();
  await expect(
    page.getByText('FINN svarte ikke. Prøv igjen, eller lim inn teksten selv.')
  ).toBeVisible();
  await expect(page.getByPlaceholder(/Kopier beskrivelsen/)).toHaveValue('');
});

test('FINN fetching off (default): no fetch button, only the link to open the listing', async ({
  page,
}) => {
  const finnCalls = [];
  await mockApi(page, {
    routes: {
      'GET /api/renovation/catalogue': catalogue(page, false),
      'POST /api/renovation/finn': () => {
        finnCalls.push(1);
        return { status: 404, json: { code: 'FINN_FETCH_DISABLED' } };
      },
    },
  });
  await page.goto('/oppussingskalkulator');
  await page.getByPlaceholder('https://www.finn.no/... eller 412345678').fill('412345678');
  await expect(page.getByRole('link', { name: /Åpne annonsen på FINN/ })).toHaveAttribute(
    'href',
    'https://www.finn.no/412345678'
  );
  await expect(page.getByTestId('finn-fetch')).toHaveCount(0);
  expect(finnCalls).toEqual([]);
});
