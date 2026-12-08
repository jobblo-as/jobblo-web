import { test } from '@playwright/test';
import { SERVICE, USERS, expect, mockApi, shot, watchErrors } from './helpers/app.js';

/**
 * Promotion with Vipps (subscriptions spec section 7): the owner of an open job pays 15 kr with
 * Vipps; back on the job page the server confirms the payment before «Sponset» shows. Separate
 * from «Haster». Vipps itself is mocked: its redirect comes straight back to the job page.
 */
test.describe.configure({ timeout: 120_000 });

const MINE = {
  ...SERVICE,
  _id: '64b0000000000000000000c1',
  title: 'TEST Male stue',
  userId: { ...USERS.user },
};
const REF = 'jobblo-promo-e2e-0001';
const CONFIG = { enabled: true, priceNok: 15, durationMinutes: 1440 };
const until = new Date(Date.now() + 24 * 3600 * 1000).toISOString();

test('the owner pays with Vipps; back on the page the server confirms and the job is promoted', async ({
  page,
}) => {
  const errors = watchErrors(page);
  const started = [];
  let paid = false;
  await mockApi(page, {
    as: 'user',
    routes: {
      'GET /api/promotions/config': () => CONFIG,
      [`GET /api/services/${MINE._id}`]: () =>
        paid ? { ...MINE, promoted: true, promotedUntil: until } : MINE,
      'POST /api/promotions': ({ body }) => {
        started.push(body);
        // Vipps approves and returns the user to the job page.
        return {
          status: 201,
          json: {
            reference: REF,
            redirectUrl: `/jobs/${MINE._id}?promotion=${REF}`,
            priceNok: 15,
          },
        };
      },
      [`POST /api/promotions/${REF}/refresh`]: () => {
        paid = true;
        return {
          reference: REF,
          serviceId: MINE._id,
          status: 'paid',
          amountNok: 15,
          promotedUntil: until,
        };
      },
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`/job-listing/${MINE._id}`);

  const card = page.getByTestId('promote-job');
  await expect(card).toContainText('Fremhev annonsen');
  await expect(card).toContainText('i 24 timer');
  await shot(page, 'promotion-owner-card');
  await card.getByRole('button', { name: 'Betal 15 kr' }).click();
  await expect.poll(() => started).toEqual([{ serviceId: MINE._id }]);

  await expect(page.getByText('Betalt. Annonsen er fremhevet.')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('promotion-active')).toContainText('Fremhevet til');
  await expect(page.getByText('Sponset').first()).toBeVisible();
  await expect(page.getByTestId('promote-job')).toHaveCount(0);
  // The reference is gone from the address bar (a reload does not confirm again).
  expect(new URL(page.url()).searchParams.get('promotion')).toBeNull();
  await shot(page, 'promotion-paid');
  expect(errors).toEqual([]);
});

test('a payment cancelled in Vipps: not promoted, and the owner can try again', async ({
  page,
}) => {
  await mockApi(page, {
    as: 'user',
    routes: {
      'GET /api/promotions/config': () => CONFIG,
      [`GET /api/services/${MINE._id}`]: () => MINE,
      [`POST /api/promotions/${REF}/refresh`]: () => ({
        reference: REF,
        serviceId: MINE._id,
        status: 'expired',
        amountNok: 15,
        promotedUntil: null,
      }),
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`/jobs/${MINE._id}?promotion=${REF}`);
  await expect(
    page.getByText('Betalingen ble ikke fullført. Annonsen er ikke fremhevet.')
  ).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('promote-job')).toBeVisible();
  await expect(page.getByTestId('promotion-active')).toHaveCount(0);
});

test('nothing to buy for a visitor, or when promotion is switched off', async ({ page }) => {
  await mockApi(page, {
    as: 'provider',
    routes: {
      'GET /api/promotions/config': () => CONFIG,
      [`GET /api/services/${MINE._id}`]: () => MINE,
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`/job-listing/${MINE._id}`);
  await expect(page.getByRole('heading', { name: MINE.title })).toBeVisible();
  await expect(page.getByTestId('promote-job')).toHaveCount(0);

  await mockApi(page, {
    as: 'user',
    routes: {
      'GET /api/promotions/config': () => ({ ...CONFIG, enabled: false }),
      [`GET /api/services/${MINE._id}`]: () => MINE,
    },
  });
  await page.goto(`/job-listing/${MINE._id}`);
  await expect(page.getByRole('heading', { name: MINE.title })).toBeVisible();
  await expect(page.getByTestId('promote-job')).toHaveCount(0);
});

// ── «Nesten ferdig»: promotion picked while posting, paid with Vipps right after publishing ──
const POSTER = { ...USERS.user, phone: '41234567' };
const DRAFT = {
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
};
const postingRoutes = (extra) => ({
  'GET /api/job-drafts': () => ({ drafts: [] }),
  'GET /api/job-drafts/d1': () => DRAFT,
  'PUT /api/job-drafts/d1': () => ({ draft: { _id: 'd1' } }),
  'DELETE /api/job-drafts/d1': () => ({ ok: true }),
  'GET /api/promotions/config': () => CONFIG,
  'POST /api/services': () => ({ status: 201, json: { ...SERVICE } }),
  'GET /api/location-filter/tree': () => [
    { code: '03', name: 'Oslo', children: [{ code: '0301', name: 'Oslo' }] },
  ],
  ...extra,
});
const toNestenFerdig = async (page) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/Publish-job?utkast=d1');
  await expect(page.getByText('Steg 2 av 3')).toBeVisible();
  await page.getByRole('button', { name: /Gå videre/ }).click();
  await expect(page.getByRole('heading', { name: 'Nesten ferdig!' })).toBeVisible();
};

test('«Nesten ferdig» with Standard: promote, pay with Vipps first, then publish', async ({
  page,
}) => {
  const errors = watchErrors(page);
  const REF2 = 'jobblo-promo-e2e-0002';
  const { calls } = await mockApi(page, {
    as: POSTER,
    routes: postingRoutes({
      // Prepaid (no job yet): Stripe takes the amount and returns to the form.
      'POST /api/promotions': () => ({
        status: 201,
        json: { reference: REF2, redirectUrl: `/Publish-job?promotion=${REF2}`, priceNok: 15 },
      }),
      [`POST /api/promotions/${REF2}/refresh`]: () => ({
        reference: REF2,
        serviceId: null,
        prepaid: true,
        // Stripe: paid, not used for a job yet.
        status: 'paid',
        amountNok: 15,
        promotedUntil: null,
      }),
      'POST /api/services': () => ({
        status: 201,
        json: { ...SERVICE, promoted: true, promotedUntil: until },
      }),
      [`GET /api/services/${SERVICE._id}`]: () => ({
        ...SERVICE,
        promoted: true,
        promotedUntil: until,
      }),
    }),
  });
  await toNestenFerdig(page);

  // Standard: the switch is free. On: its own Vipps button replaces «Publiser oppdrag».
  const choice = page.getByTestId('promote-choice');
  await expect(choice).toContainText('Fremhev annonsen · 15 kr');
  await expect(choice).toContainText('i 24 timer');
  const toggle = choice.getByRole('switch', { name: 'Fremhev annonsen' });
  await expect(toggle).toBeEnabled();
  await toggle.click();
  await expect(page.getByRole('button', { name: /Publiser oppdrag/ })).toHaveCount(0);
  await shot(page, 'promotion-nesten-ferdig');
  await choice.getByRole('button', { name: 'Betal 15 kr' }).click();

  // Back from Vipps: reserved; the switch is locked on and «Publiser oppdrag» is back.
  await expect(page.getByText('Betalt. Publiser oppdraget')).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByTestId('promote-choice')).toContainText('Betalt (15 kr)');
  await expect(page.getByRole('switch', { name: 'Fremhev annonsen' })).toBeDisabled();
  await shot(page, 'promotion-reserved-publish');
  const started = calls.find((c) => c.method === 'POST' && c.pathname === '/api/promotions');
  expect(started.body).toEqual({}); // prepaid: no job yet
  expect(calls.some((c) => c.method === 'POST' && c.pathname === '/api/services')).toBe(false);

  await page.getByRole('button', { name: /Publiser oppdrag/ }).click();
  await expect(page).toHaveURL(new RegExp(`/jobs/${SERVICE._id}$`));
  const posted = String(
    calls.find((c) => c.method === 'POST' && c.pathname === '/api/services').body
  );
  expect(posted).toMatch(new RegExp(`name="promotionReference"\\s+${REF2}`));
  expect(posted).not.toContain('name="promote"');
  await expect(page.getByText('Sponset').first()).toBeVisible();
  await shot(page, 'promotion-after-publish');
  expect(errors).toEqual([]);
});

test('«Nesten ferdig» with Hast: promotion waits until Hast is paid, then it is free to pick', async ({
  page,
}) => {
  await mockApi(page, {
    as: POSTER,
    routes: postingRoutes({
      'GET /api/stripe/urgent-status/cs_test_abc': () => ({ status: 'paid', purchaseId: 'p1' }),
    }),
  });
  await toNestenFerdig(page);
  const toggle = page.getByRole('switch', { name: 'Fremhev annonsen' });
  await toggle.click(); // on with Standard…
  await page.getByRole('radio', { name: /^Hast/ }).check();
  // …Hast picked and not paid: the switch goes off and waits.
  await expect(toggle).toBeDisabled();
  await expect(toggle).not.toBeChecked();
  await expect(page.getByTestId('promote-waits-for-hast')).toBeVisible();
  await expect(page.getByRole('button', { name: /Betal 15 kr/ })).toHaveCount(0);
  await shot(page, 'promotion-waits-for-hast');

  // Hast paid (back from Stripe): the switch is free; on means Vipps before publishing.
  await page.goto('/Publish-job?hast=paid&session_id=cs_test_abc');
  await expect(page.getByText(/Betalingen er fullført/)).toBeVisible();
  await expect(toggle).toBeEnabled();
  await expect(page.getByRole('button', { name: /Publiser oppdrag/ })).toBeVisible();
  await toggle.click();
  await expect(page.getByRole('button', { name: 'Betal 15 kr' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Publiser oppdrag/ })).toHaveCount(0);
  await toggle.click(); // off again: the user's choice
  await expect(page.getByRole('button', { name: /Publiser oppdrag/ })).toBeVisible();
});

test('«Nesten ferdig» without promotion: no Vipps payment', async ({ page }) => {
  const { calls } = await mockApi(page, {
    as: POSTER,
    routes: postingRoutes({ [`GET /api/services/${SERVICE._id}`]: () => SERVICE }),
  });
  await toNestenFerdig(page);
  await expect(page.getByTestId('promote-choice')).toBeVisible();
  await page.getByRole('button', { name: /Publiser oppdrag/ }).click();
  await expect.poll(() => calls.some((c) => c.pathname === '/api/services')).toBe(true);
  await page.waitForTimeout(500);
  expect(calls.some((c) => c.pathname === '/api/promotions')).toBe(false);
});

// ── «Mine annonser»: «Fremhev annonsen» in the card's ••• menu ──────────────────────────────
test('«Mine annonser»: «Fremhev annonsen» in the ••• menu goes to Vipps; a promoted one says until when', async ({
  page,
}) => {
  const errors = watchErrors(page);
  const REF3 = 'jobblo-promo-e2e-0003';
  const PROMOTED = {
    ...MINE,
    _id: '64b0000000000000000000c2',
    title: 'TEST Klippe hekk',
    promoted: true,
    promotedUntil: until,
  };
  const CLOSED = {
    ...MINE,
    _id: '64b0000000000000000000c3',
    title: 'TEST Pågående jobb',
    status: 'in_progress',
  };
  let paid = false;
  const { calls } = await mockApi(page, {
    as: 'user',
    routes: {
      'GET /api/promotions/config': () => CONFIG,
      'GET /api/services/my-posted': () => [MINE, PROMOTED, CLOSED],
      'POST /api/promotions': () => ({
        status: 201,
        json: { reference: REF3, redirectUrl: `/jobs/${MINE._id}?promotion=${REF3}`, priceNok: 15 },
      }),
      [`GET /api/services/${MINE._id}`]: () =>
        paid ? { ...MINE, promoted: true, promotedUntil: until } : MINE,
      [`POST /api/promotions/${REF3}/refresh`]: () => {
        paid = true;
        return {
          reference: REF3,
          serviceId: MINE._id,
          status: 'paid',
          amountNok: 15,
          promotedUntil: until,
        };
      },
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/mine-annonser');

  // Already promoted: says until when, nothing to buy.
  await page.getByRole('button', { name: `Flere valg for ${PROMOTED.title}` }).click();
  await expect(page.getByRole('menuitem', { name: /Fremhevet til/ })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /Fremhev annonsen/ })).toHaveCount(0);
  await page.keyboard.press('Escape');

  // A job already in progress cannot be promoted (its own tab).
  await page.getByRole('combobox').first().click();
  await page.getByRole('option', { name: 'Pågående' }).click();
  await page.getByRole('button', { name: `Flere valg for ${CLOSED.title}` }).click();
  await expect(page.getByRole('menuitem', { name: 'Del annonse' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /Fremhev/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByRole('combobox').first().click();
  await page.getByRole('option', { name: 'Aktive oppdrag' }).click();

  await page.getByRole('button', { name: `Flere valg for ${MINE.title}` }).click();
  const item = page.getByRole('menuitem', { name: 'Fremhev annonsen · 15 kr' });
  await expect(item).toBeVisible();
  await shot(page, 'promotion-mine-annonser-menu');
  await item.click();

  await expect(page.getByText('Betalt. Annonsen er fremhevet.')).toBeVisible({ timeout: 20_000 });
  const started = calls.find((c) => c.method === 'POST' && c.pathname === '/api/promotions');
  expect(started.body).toEqual({ serviceId: MINE._id });
  expect(errors).toEqual([]);
});

// ── Editing a published job: Vipps first (the edits are saved on the way), then save ──────────
test('editing: promote → «Betal 15 kr» (edits saved first) → back on the form, promoted', async ({
  page,
}) => {
  const errors = watchErrors(page);
  const REF4 = 'jobblo-promo-e2e-0004';
  let paid = false;
  const full = {
    ...SERVICE,
    countyCode: '03',
    municipalityCode: '0301',
    images: ['https://example.test/a.jpg'],
    fromDate: '2026-11-01',
    toDate: '2026-11-02',
    duration: { value: 2, unit: 'hours' },
  };
  const { calls } = await mockApi(page, {
    as: 'user',
    routes: {
      'GET /api/promotions/config': () => CONFIG,
      [`GET /api/services/${SERVICE._id}`]: () =>
        paid ? { ...full, promoted: true, promotedUntil: until } : full,
      [`PUT /api/services/${SERVICE._id}`]: () => full,
      'POST /api/promotions': () => ({
        status: 201,
        json: {
          reference: REF4,
          redirectUrl: `/Publish-job/${SERVICE._id}?promotion=${REF4}`,
          priceNok: 15,
        },
      }),
      [`POST /api/promotions/${REF4}/refresh`]: () => {
        paid = true;
        return {
          reference: REF4,
          serviceId: SERVICE._id,
          prepaid: false,
          status: 'paid',
          amountNok: 15,
          promotedUntil: until,
        };
      },
    },
  });
  await page.route('https://ws.geonorge.no/**', (route) =>
    route.fulfill({
      json: {
        adresser: [
          {
            adressetekst: 'Bryggen 1',
            postnummer: '5003',
            poststed: 'BERGEN',
            kommunenummer: '4601',
            kommunenavn: 'BERGEN',
            representasjonspunkt: { lat: 60.397, lon: 5.324 },
          },
        ],
      },
    })
  );
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`/Publish-job/${SERVICE._id}`);
  await page.getByRole('button', { name: 'Neste', exact: true }).click();
  await expect(page.getByText('Steg 2 av 3')).toBeVisible();
  await page.locator('#job-address').fill('Bryggen 1');
  await page.getByRole('option').getByText('Bryggen 1').click();
  await page.getByRole('button', { name: /Gå videre/ }).click();

  const choice = page.getByTestId('promote-choice');
  await expect(choice).toContainText('endringene lagres før du går dit');
  await choice.getByRole('switch', { name: 'Fremhev annonsen' }).click();
  // Pay first: the save button waits for it.
  await expect(page.getByRole('button', { name: 'Lagre endringer' })).toHaveCount(0);
  await shot(page, 'promotion-edit-pay-first');
  await choice.getByRole('button', { name: 'Betal 15 kr' }).click();

  // Back from Vipps on the edit form: paid, the job is promoted, the save button is back.
  await expect(page.getByText('Betalt. Annonsen er fremhevet.')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('already-promoted')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Lagre endringer' })).toBeVisible();
  await shot(page, 'promotion-edit-paid');

  // The edits were saved before going to Vipps, and the payment was for this job, back here.
  const put = calls.findIndex(
    (c) => c.method === 'PUT' && c.pathname === `/api/services/${SERVICE._id}`
  );
  const started = calls.findIndex((c) => c.method === 'POST' && c.pathname === '/api/promotions');
  expect(put).toBeGreaterThan(-1);
  expect(calls[started].body).toEqual({ serviceId: SERVICE._id, returnTo: 'edit' });
  expect(String(calls[put].body)).not.toContain('name="promote"');
  expect(errors.filter((e) => !e.includes('example.test'))).toEqual([]);
});
