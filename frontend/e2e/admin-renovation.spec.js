import { test } from '@playwright/test';
import { expect, mockApi, shot, watchErrors } from './helpers/app.js';

/**
 * Super admin "Oppussing": every renovation project with its stage in the flow (offers, accepted
 * offer, contract and signatures, BankID, SafePay), and one project end to end. Read-only.
 */
test.describe.configure({ timeout: 120_000 });

const PID = '64f000000000000000000001';
const summary = {
  plans: 7,
  projects: 3,
  open: 2,
  taken: 1,
  offers: 4,
  acceptedOffers: 1,
  contractsDraft: 0,
  contractsSigned: 1,
  signedWithBankid: 1,
  bankidOpen: 0,
  safepayOrders: 1,
};
const row = (over) => ({
  _id: PID,
  title: 'Oppussing: bad og kjøkken',
  status: 'awaiting_payment',
  createdAt: '2026-11-28T10:00:00.000Z',
  image: null,
  city: 'Oslo',
  owner: { _id: 'u1', name: 'Kari Nordmann', email: 'k@example.test' },
  budget: 300000,
  estimate: { low: 220000, high: 330000 },
  offers: { total: 3, live: 1 },
  contract: {
    status: 'signed',
    bankid: 'closed',
    paymentTerms: 'safepay',
    price: 250000,
    signedBy: ['customer', 'business'],
  },
  order: { _id: 'o1', status: 'awaiting_payment', agreedPrice: 250000 },
  stage: 'payment',
  ...over,
});
const sig = (name, extra = {}) => ({
  signedAt: '2026-11-30T12:00:00.000Z',
  name,
  method: 'bankid',
  verifiedName: name.toUpperCase(),
  ip: '203.0.113.7',
  userAgent: 'Mozilla/5.0 Test',
  ...extra,
});
const detail = {
  project: {
    _id: PID,
    title: 'Oppussing: bad og kjøkken',
    status: 'awaiting_payment',
    createdAt: '2026-11-28T10:00:00.000Z',
    images: [],
    owner: { _id: 'u1', name: 'Kari Nordmann', email: 'k@example.test', phone: '41234567' },
    address: { street: 'Storgata 1', postalCode: '0155', city: 'Oslo' },
    plan: {
      facts: { sizeM2: 82, rooms: 3, bathrooms: 1 },
      quality: 'standard',
      areas: [],
      budget: 300000,
    },
    yearBuilt: 1978,
    homeType: 'leilighet',
    estimate: {
      low: 220000,
      high: 330000,
      areas: [{ label: 'Bad', scope: 'full', quality: 'standard', low: 180000, high: 260000 }],
    },
    acceptedAt: '2026-11-29T10:00:00.000Z',
  },
  stage: 'payment',
  stages: [],
  offers: [
    {
      _id: 'r1',
      business: { _id: 'b1', name: 'Bjørn', email: 'b@example.test', companyName: 'Bygg Bjørn AS' },
      status: 'accepted',
      offer: {
        price: 250000,
        vatIncluded: true,
        includes: 'Alt arbeid og materialer.',
        startDate: '2026-12-14T00:00:00.000Z',
        durationDays: 21,
        validUntil: '2026-12-20T00:00:00.000Z',
      },
      expired: false,
      message: null,
      createdAt: '2026-11-28T12:00:00.000Z',
      accepted: true,
    },
    {
      _id: 'r2',
      business: {
        _id: 'b2',
        name: 'Anne',
        email: 'a@example.test',
        companyName: 'Bad & Fliser AS',
      },
      status: 'declined',
      offer: {
        price: 345000,
        vatIncluded: false,
        includes: 'Premium flis.',
        startDate: '2026-12-30T00:00:00.000Z',
        durationDays: 25,
        validUntil: '2026-12-25T00:00:00.000Z',
      },
      expired: false,
      message: null,
      createdAt: '2026-11-28T13:00:00.000Z',
      accepted: false,
    },
  ],
  contract: {
    _id: 'c1',
    status: 'signed',
    version: 2,
    createdAt: '2026-11-29T10:00:00.000Z',
    signedAt: '2026-11-30T12:05:00.000Z',
    documentHash: 'a'.repeat(64),
    terms: {
      price: 250000,
      vatIncluded: true,
      paymentTerms: 'safepay',
      startDate: '2026-12-14T00:00:00.000Z',
      endDate: '2027-01-04T00:00:00.000Z',
      clauses: [{ key: 'payment', title: 'Betaling', paragraphs: ['SafePay før start.'] }],
    },
    signatures: { customer: sig('Kari Nordmann'), business: sig('Bygg Bjørn AS') },
    bankid: {
      status: 'closed',
      orderId: 'so-1',
      version: 2,
      startedAt: '2026-11-30T11:00:00.000Z',
      earlyStartRequested: false,
      signedPdfSha256: 'b'.repeat(64),
    },
  },
  orders: [
    {
      _id: 'o1',
      status: 'awaiting_payment',
      agreedPrice: 250000,
      createdAt: '2026-11-30T12:10:00.000Z',
    },
  ],
  events: [
    { at: '2026-11-28T10:00:00.000Z', kind: 'posted', text: 'Prosjektet ble lagt ut' },
    { at: '2026-11-29T10:00:00.000Z', kind: 'accepted', text: 'Kunden godtok et tilbud' },
    { at: '2026-11-30T12:05:00.000Z', kind: 'signed', text: 'Avtalen er signert av begge' },
  ],
};

test('super admin: renovation overview, filters, and one project end to end', async ({ page }) => {
  const errors = watchErrors(page);
  const listCalls = [];
  await mockApi(page, {
    as: 'superAdmin',
    routes: {
      'GET /api/admin/renovation/summary': () => ({ success: true, data: summary }),
      'GET /api/admin/renovation/projects': ({ url }) => {
        listCalls.push(Object.fromEntries(url.searchParams));
        return {
          success: true,
          data: {
            projects: [
              row(),
              row({
                _id: '64f000000000000000000002',
                title: 'Oppussing: gang',
                stage: 'offers',
                contract: null,
                order: null,
                offers: { total: 2, live: 2 },
              }),
            ],
          },
          pagination: { page: 1, limit: 20, total: 2, totalPages: 1 },
        };
      },
      [`GET /api/admin/renovation/projects/${PID}`]: () => ({ success: true, data: detail }),
    },
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/dashboard/renovation');

  // In the sidebar, under the marketplace.
  await expect(page.getByRole('link', { name: 'Oppussing' }).first()).toHaveAttribute(
    'href',
    '/dashboard/renovation'
  );
  const stats = page.getByTestId('renovation-admin-stats');
  await expect(stats).toContainText('2 åpne · 1 tatt · 7 lagrede planer');
  await expect(stats).toContainText('1 signert · 1 med BankID · 0 pågår');
  await expect(page.getByText('Venter på betaling').first()).toBeVisible();
  await expect(page.getByText('Signert (BankID)')).toBeVisible();
  await expect(page.getByText('Tilbud mottatt').first()).toBeVisible();
  await shot(page, 'admin-renovation-list');

  await page.getByLabel('Søk i tittel').fill('gang');
  await expect.poll(() => listCalls.at(-1)?.q).toBe('gang');
  await page.getByLabel('Søk i tittel').fill('');

  await page.getByRole('link', { name: 'Oppussing: bad og kjøkken', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Oppussing: bad og kjøkken' })).toBeVisible();
  const flow = page.getByTestId('renovation-admin-flow');
  await expect(flow.locator('[aria-current="step"]')).toHaveText('Venter på betaling');
  await expect(page.getByText('Storgata 1, 0155 Oslo')).toBeVisible();
  const offers = page.getByTestId('renovation-admin-offers');
  await expect(offers).toContainText('Bygg Bjørn AS');
  await expect(offers).toContainText('345 000 kr eks. mva.');
  const contract = page.getByTestId('renovation-admin-contract');
  await expect(contract).toContainText('Signert av begge');
  await expect(contract).toContainText('BankID (Idura Signatures)');
  await expect(contract).toContainText('IP: 203.0.113.7');
  await expect(contract).toContainText('so-1');
  await expect(page.getByTestId('renovation-admin-timeline')).toContainText(
    'Avtalen er signert av begge'
  );
  await expect(page.getByTestId('renovation-admin-orders')).toContainText('250 000 kr');
  await shot(page, 'admin-renovation-detail');
  expect(errors).toEqual([]);
});

test('super admin: stops an open BankID signing and cancels the contract, each with a reason', async ({
  page,
}) => {
  const errors = watchErrors(page);
  let current = {
    ...detail,
    stage: 'accepted',
    orders: [],
    contract: {
      ...detail.contract,
      status: 'draft',
      signedAt: null,
      signatures: {},
      bankid: { ...detail.contract.bankid, status: 'open', signedPdfSha256: null },
      cancellation: null,
    },
  };
  const bankidCancels = [];
  const contractCancels = [];
  await mockApi(page, {
    as: 'superAdmin',
    routes: {
      [`GET /api/admin/renovation/projects/${PID}`]: () => ({ success: true, data: current }),
      [`POST /api/admin/renovation/projects/${PID}/bankid/cancel`]: ({ body }) => {
        bankidCancels.push(body);
        current = {
          ...current,
          contract: {
            ...current.contract,
            bankid: { ...current.contract.bankid, status: 'cancelled' },
          },
        };
        return { success: true, message: 'BankID-signeringen er avbrutt.', data: {} };
      },
      [`POST /api/admin/renovation/projects/${PID}/contract/cancel`]: ({ body }) => {
        contractCancels.push(body);
        current = {
          ...current,
          stage: 'cancelled',
          contract: {
            ...current.contract,
            status: 'cancelled',
            cancellation: {
              at: '2026-12-01T09:00:00.000Z',
              by: 'admin',
              reason: 'admin',
              note: body.note,
            },
          },
        };
        return { success: true, message: 'Avtalen er kansellert.', data: {} };
      },
    },
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/dashboard/renovation/${PID}`);
  const actions = page.getByTestId('renovation-admin-actions');
  const submit = page.getByTestId('renovation-admin-action-submit');

  // BankID first: a reason under 5 characters is not enough.
  await actions.getByRole('button', { name: 'Avbryt BankID-signering' }).click();
  await page.getByLabel('Begrunnelse (5–500 tegn)').fill('kort');
  await expect(submit).toBeDisabled();
  await page.getByLabel('Begrunnelse (5–500 tegn)').fill('Kunden ba om å endre datoene.');
  await submit.click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toContainText('Den åpne signeringsordren hos Idura stoppes.');
  await confirm.getByRole('button', { name: 'Avbryt BankID-signering' }).click();
  await expect.poll(() => bankidCancels).toEqual([{ note: 'Kunden ba om å endre datoene.' }]);
  await expect(page.getByText('BankID-signeringen er avbrutt.')).toBeVisible();
  await expect(actions.getByRole('button', { name: 'Avbryt BankID-signering' })).toHaveCount(0);

  await actions.getByRole('button', { name: 'Kanseller avtalen' }).click();
  await page.getByLabel('Begrunnelse (5–500 tegn)').fill('Partene ble enige om å avslutte.');
  await submit.click();
  await shot(page, 'admin-renovation-cancel-confirm');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Kanseller avtalen' }).click();
  await expect.poll(() => contractCancels).toEqual([{ note: 'Partene ble enige om å avslutte.' }]);

  const contract = page.getByTestId('renovation-admin-contract');
  await expect(contract).toContainText('Kansellert');
  await expect(page.getByTestId('renovation-admin-cancellation')).toContainText(
    'Kansellert av admin'
  );
  await expect(page.getByTestId('renovation-admin-cancellation')).toContainText(
    'Partene ble enige om å avslutte.'
  );
  await expect(page.getByTestId('renovation-admin-actions')).toHaveCount(0);
  await expect(page.getByTestId('renovation-admin-flow')).toContainText('Avsluttet');
  await shot(page, 'admin-renovation-cancelled');
  expect(errors).toEqual([]);
});
