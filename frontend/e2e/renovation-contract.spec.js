import { test } from '@playwright/test';
import { USERS, expect, mockApi, shot, watchErrors } from './helpers/app.js';

/**
 * The contract from an accepted renovation offer (renovation PDF section 11): generated from the
 * offer, the customer sets payment terms and dates, both sign the version they read, the PDF
 * downloads, and with SafePay the customer continues to the checkout.
 */
test.describe.configure({ timeout: 120_000 });

const JOB_ID = '64f000000000000000000001';
const CUSTOMER = USERS.user;
const BUSINESS = USERS.provider;
const day = (offset) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const NOTICE =
  'Avtalen inngås direkte mellom oppdragsgiver og oppdragstaker. Jobblo er ikke part i avtalen og har ikke ansvar for utførelsen av arbeidet. Jobblo formidler kontakt mellom partene og tilbyr verktøy for avtale og betaling.';

const CONTRACT = (over = {}) => ({
  _id: '64f0000000000000000000cc',
  serviceId: JOB_ID,
  requestId: '64f0000000000000000000aa',
  customerId: CUSTOMER._id,
  businessId: BUSINESS._id,
  status: 'draft',
  version: 1,
  terms: {
    title: 'Oppussing: bad og kjøkken',
    address: { street: 'Storgata 1', postalCode: '0155', city: 'Oslo' },
    customer: { name: 'Kari Nordmann', email: 'kari@example.test', phone: '41234567' },
    business: {
      name: 'Bjørn',
      companyName: 'Bygg Bjørn AS',
      email: 'bjorn@example.test',
      phone: '41234568',
    },
    work: {
      includes: 'Riving, membran, flis, toalett og servant. Rørlegger og elektriker inkludert.',
      areas: [
        { label: 'Bad', scope: 'Total', quality: 'Standard' },
        { label: 'Kjøkken', scope: 'Overflate', quality: 'Standard' },
      ],
      home: { sizeM2: 82, rooms: 3, bathrooms: 1, yearBuilt: 1978, homeType: 'Leilighet' },
    },
    price: 250000,
    payable: 250000,
    paymentTerms: 'safepay',
    startDate: `${day(14)}T00:00:00.000Z`,
    endDate: `${day(35)}T00:00:00.000Z`,
    clauses: [
      {
        key: 'payment',
        title: 'Betaling',
        paragraphs: [
          'Oppdragsgiver betaler hele beløpet med SafePay i Jobblo før arbeidet starter.',
        ],
      },
      {
        key: 'handover',
        title: 'Overtakelse',
        paragraphs: ['Arbeidet er overtatt når oppdragsgiver godkjenner det i Jobblo.'],
      },
      {
        key: 'withdrawal',
        title: 'Angrerett',
        paragraphs: ['Oppdragsgiver har angrerett i 14 dager etter angrerettloven.'],
      },
    ],
    notice: NOTICE,
  },
  signatures: { customer: null, business: null },
  signedAt: null,
  documentHash: null,
  role: 'customer',
  editable: true,
  earlyStartNeeded: false,
  bankid: { enabled: false, status: null, signedPdf: false },
  order: null,
  cancellation: null,
  canCancel: { withdrawal: false, cancellation: false },
  ...over,
});

const signature = (name, method = 'in_app', verifiedName = null) => ({
  signedAt: new Date().toISOString(),
  name,
  method,
  verifiedName,
});

test('customer: reads the contract, changes payment and dates, signs, downloads, pays', async ({
  page,
}) => {
  const errors = watchErrors(page);
  let contract = CONTRACT();
  const patches = [];
  const signs = [];
  const awards = [];
  await mockApi(page, {
    as: 'user',
    routes: {
      [`GET /api/renovation/projects/${JOB_ID}/contract`]: () => ({ contract }),
      [`PATCH /api/renovation/projects/${JOB_ID}/contract`]: ({ body }) => {
        patches.push(body);
        contract = {
          ...contract,
          version: contract.version + 1,
          terms: {
            ...contract.terms,
            paymentTerms: body.paymentTerms,
            startDate: `${body.startDate}T00:00:00.000Z`,
            endDate: `${body.endDate}T00:00:00.000Z`,
          },
        };
        return { contract };
      },
      [`POST /api/renovation/projects/${JOB_ID}/contract/sign`]: ({ body }) => {
        signs.push(body);
        contract = {
          ...contract,
          status: 'signed',
          editable: false,
          signedAt: new Date().toISOString(),
          documentHash: 'a'.repeat(64),
          signatures: {
            business: signature('Bygg Bjørn AS'),
            customer: signature('Kari Nordmann', 'bankid_verified', 'KARI NORDMANN'),
          },
        };
        return { contract };
      },
      [`GET /api/renovation/projects/${JOB_ID}/contract/pdf`]: () => ({
        status: 200,
        headers: { 'content-type': 'application/pdf' },
        body: '%PDF-1.4\n%%EOF\n',
      }),
      'POST /api/safepay/create-contract': ({ body }) => {
        awards.push(body);
        return { message: 'Kontrakt opprettet', orderId: 'order-1' };
      },
    },
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/oppussing/${JOB_ID}/avtale`);

  const terms = page.getByTestId('contract-terms');
  await expect(page.getByRole('heading', { name: 'Avtale om oppussing' })).toBeVisible();
  await expect(page.getByTestId('contract-status')).toHaveText('Venter på signaturer');
  await expect(terms).toContainText('Oppdragsgiver: Kari Nordmann');
  await expect(terms).toContainText('Bygg Bjørn AS (Bjørn)');
  await expect(terms).toContainText('Storgata 1, 0155 Oslo');
  await expect(terms).toContainText('Bad: total, standard kvalitet');
  await expect(page.getByTestId('contract-price')).toHaveText('250 000 kr inkl. mva.');
  await expect(page.getByTestId('contract-notice')).toHaveText(NOTICE);
  await shot(page, 'renovation-contract-draft');

  // Payment terms and dates, saved before signing (signing is blocked while unsaved).
  await page.getByRole('radio', { name: 'Direkte mellom partene' }).click();
  await page.getByRole('checkbox').check();
  await expect(page.getByRole('button', { name: 'Signer avtalen' })).toBeDisabled();
  await page.getByRole('button', { name: 'Lagre endringene' }).click();
  await expect.poll(() => patches.length).toBe(1);
  expect(patches[0]).toEqual({
    paymentTerms: 'direct',
    startDate: day(14),
    endDate: day(35),
  });
  // Back to SafePay for the rest of the flow.
  await page.getByRole('radio', { name: 'SafePay i Jobblo' }).click();
  await page.getByRole('button', { name: 'Lagre endringene' }).click();
  await expect.poll(() => patches.length).toBe(2);

  const signBox = page.getByTestId('contract-sign');
  await expect(signBox).toContainText(NOTICE);
  await signBox.getByRole('button', { name: 'Signer avtalen' }).click();
  await expect.poll(() => signs).toEqual([{ version: 3, accept: true }]);
  // The clauses are numbered after the five fixed sections, then Om Jobblo and the signatures.
  await expect(page.getByRole('heading', { name: '6. Betaling' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '8. Angrerett' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '9. Om Jobblo' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '10. Signaturer' })).toBeVisible();

  await expect(page.getByTestId('contract-status')).toHaveText('Signert av begge');
  const signatures = page.getByTestId('contract-signatures');
  await expect(signatures).toContainText('Kari Nordmann');
  await expect(signatures).toContainText('BankID-verifisert: KARI NORDMANN');
  await expect(signatures).toContainText('Bygg Bjørn AS');
  await expect(page.getByText(/Dokument-hash \(SHA-256\): a{64}/)).toBeVisible();
  await shot(page, 'renovation-contract-signed');

  const download = page.waitForEvent('download');
  await page.getByTestId('contract-pdf').click();
  expect((await download).suggestedFilename()).toBe('jobblo-avtale.pdf');

  await page.getByTestId('contract-safepay').click();
  await expect
    .poll(() => awards)
    .toEqual([
      { serviceId: JOB_ID, applicantId: BUSINESS._id, requestId: '64f0000000000000000000aa' },
    ]);
  await expect(page).toHaveURL(/\/safepay\/checkout\/order-1$/);
  expect(errors).toEqual([]);
});

test('customer: a start inside the 14-day withdrawal period must be asked for', async ({
  page,
}) => {
  const signs = [];
  await mockApi(page, {
    as: 'user',
    routes: {
      [`GET /api/renovation/projects/${JOB_ID}/contract`]: () => ({
        contract: CONTRACT({ earlyStartNeeded: true }),
      }),
      [`POST /api/renovation/projects/${JOB_ID}/contract/sign`]: ({ body }) => {
        signs.push(body);
        return {
          contract: CONTRACT({
            status: 'signed',
            editable: false,
            signatures: {
              business: signature('Bygg Bjørn AS'),
              customer: { ...signature('Kari Nordmann'), earlyStartRequested: true },
            },
          }),
        };
      },
    },
  });
  await page.goto(`/oppussing/${JOB_ID}/avtale`);
  const sign = page.getByTestId('contract-sign');
  await sign.getByRole('checkbox', { name: /Jeg har lest avtalen/ }).check();
  const button = sign.getByRole('button', { name: 'Signer avtalen' });
  await expect(button).toBeDisabled(); // the early start is not asked for yet
  await expect(page.getByTestId('contract-early-start')).toContainText(
    'før angrefristen på 14 dager er ute'
  );
  await shot(page, 'renovation-contract-early-start');
  await page.getByTestId('contract-early-start').getByRole('checkbox').check();
  await button.click();
  await expect.poll(() => signs).toEqual([{ version: 1, accept: true, earlyStart: true }]);
  await expect(page.getByTestId('contract-signatures')).toContainText(
    'Ba om oppstart før angrefristen er ute.'
  );
});

test('business: cannot change the terms, signs after the customer', async ({ page }) => {
  let contract = CONTRACT({
    role: 'business',
    editable: false,
    signatures: { customer: signature('Kari Nordmann'), business: null },
  });
  await mockApi(page, {
    as: 'provider',
    routes: {
      [`GET /api/renovation/projects/${JOB_ID}/contract`]: () => ({ contract }),
      [`POST /api/renovation/projects/${JOB_ID}/contract/sign`]: () => {
        contract = {
          ...contract,
          status: 'signed',
          signatures: { ...contract.signatures, business: signature('Bygg Bjørn AS') },
        };
        return { contract };
      },
    },
  });
  await page.goto(`/oppussing/${JOB_ID}/avtale`);
  await expect(page.getByRole('radio')).toHaveCount(0);
  await expect(page.getByLabel('Oppstart')).toHaveCount(0);
  await expect(page.getByTestId('contract-terms')).toContainText('Oppstart:');
  const button = page.getByRole('button', { name: 'Signer avtalen' });
  await expect(button).toBeDisabled(); // no consent yet
  await page.getByRole('checkbox').check();
  await button.click();
  await expect(page.getByTestId('contract-status')).toHaveText('Signert av begge');
  await expect(page.getByText('Kunden betaler inn beløpet med SafePay')).toBeVisible();
  await expect(page.getByTestId('contract-safepay')).toHaveCount(0);
});

test('the contract is reachable from the accepted offer', async ({ page }) => {
  await mockApi(page, {
    as: 'user',
    routes: {
      [`GET /api/renovation/projects/${JOB_ID}/offers`]: () => ({
        project: {
          _id: JOB_ID,
          title: 'Oppussing: bad og kjøkken',
          budget: 300000,
          estimate: { low: 220000, high: 330000, weeks: [3, 6] },
          taken: true,
          areas: [],
        },
        acceptedRequestId: 'o1',
        offers: [
          {
            _id: 'o1',
            status: 'accepted',
            createdAt: '2026-11-29T10:00:00.000Z',
            message: null,
            offer: {
              price: 250000,
              includes: 'Alt.',
              startDate: `${day(14)}T00:00:00.000Z`,
              durationDays: 21,
              validUntil: `${day(20)}T00:00:00.000Z`,
            },
            expired: false,
            business: { _id: BUSINESS._id, name: 'Bygg Bjørn AS', avatarUrl: null },
            chatId: 'chat-1',
          },
        ],
      }),
      [`GET /api/renovation/projects/${JOB_ID}/contract`]: () => ({ contract: CONTRACT() }),
    },
  });
  await page.goto(`/oppussing/${JOB_ID}/tilbud`);
  await page.getByTestId('offers-contract-link').click();
  await expect(page).toHaveURL(new RegExp(`/oppussing/${JOB_ID}/avtale$`));
  await expect(page.getByRole('heading', { name: 'Avtale om oppussing' })).toBeVisible();
});

test('a stranger gets "not found"; the page fits a phone', async ({ page }) => {
  await mockApi(page, {
    as: 'user',
    routes: {
      [`GET /api/renovation/projects/${JOB_ID}/contract`]: () => ({
        status: 404,
        json: { error: 'Fant ikke avtalen.' },
      }),
    },
  });
  await page.goto(`/oppussing/${JOB_ID}/avtale`);
  await expect(page.getByText('Fant ikke avtalen.')).toBeVisible();

  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await mockApi(page, {
    as: 'user',
    routes: {
      [`GET /api/renovation/projects/${JOB_ID}/contract`]: () => ({ contract: CONTRACT() }),
    },
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/oppussing/${JOB_ID}/avtale`);
  await expect(page.getByTestId('contract-terms')).toBeVisible();
  await shot(page, 'renovation-contract-mobile');
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

test('applicants page of a renovation project leads to offers and contract, never straight to SafePay', async ({
  page,
}) => {
  const { calls } = await mockApi(page, {
    as: 'user',
    routes: {
      [`GET /api/applicants/${JOB_ID}`]: () => ({
        service: {
          _id: JOB_ID,
          title: 'Oppussing: bad og kjøkken',
          price: 300000,
          status: 'open',
          location: { city: 'Oslo' },
          isRenovation: true,
        },
        applicants: [
          {
            _id: '64f0000000000000000000aa',
            status: 'accepted',
            message: 'Tilbud: 250 000 kr inkl. mva.',
            applicant: { ...BUSINESS, lastName: 'AS', averageRating: 4.5 },
            createdAt: '2026-11-29T10:00:00.000Z',
          },
        ],
        activeOrder: null,
      }),
      [`GET /api/renovation/projects/${JOB_ID}/offers`]: () => ({
        project: {
          _id: JOB_ID,
          title: 'Oppussing: bad og kjøkken',
          budget: 300000,
          estimate: null,
          taken: true,
          areas: [],
        },
        acceptedRequestId: null,
        offers: [],
      }),
      'POST /api/safepay/create-contract': () => ({ orderId: 'must-not-happen' }),
    },
  });
  await page.goto(`/job-applicants/${JOB_ID}`);
  const button = page.getByRole('button', { name: 'Gå til tilbud og avtale' });
  await expect(button).toBeVisible();
  await expect(page.getByRole('button', { name: 'Velg og start SafePay' })).toHaveCount(0);
  await shot(page, 'renovation-applicants-guard');
  await button.click();
  await expect(page).toHaveURL(new RegExp(`/oppussing/${JOB_ID}/tilbud$`));
  expect(calls.some((c) => c.pathname === '/api/safepay/create-contract')).toBe(false);
});

test('with BankID on: sign at Idura, come back, the contract shows the BankID signatures', async ({
  page,
}) => {
  const starts = [];
  const refreshes = [];
  let contract = CONTRACT({
    role: 'business',
    editable: false,
    bankid: { enabled: true, status: null, signedPdf: false },
    signatures: {
      customer: { ...signature('Kari Nordmann', 'bankid', 'KARI NORDMANN') },
      business: null,
    },
  });
  await mockApi(page, {
    as: 'provider',
    routes: {
      [`GET /api/renovation/projects/${JOB_ID}/contract`]: () => ({ contract }),
      [`POST /api/renovation/projects/${JOB_ID}/contract/sign`]: () => ({
        status: 409,
        json: { error: 'Avtalen signeres med BankID.', code: 'BANKID_REQUIRED' },
      }),
      // Idura's signing page is simulated: the link brings the signer straight back.
      [`POST /api/renovation/projects/${JOB_ID}/contract/bankid`]: ({ body }) => {
        starts.push(body);
        return { href: `/oppussing/${JOB_ID}/avtale?bankid=1` };
      },
      [`POST /api/renovation/projects/${JOB_ID}/contract/bankid/refresh`]: () => {
        refreshes.push(1);
        contract = {
          ...contract,
          status: 'signed',
          signedAt: new Date().toISOString(),
          bankid: { enabled: true, status: 'closed', signedPdf: true },
          signatures: {
            ...contract.signatures,
            business: signature('Bygg Bjørn AS', 'bankid', 'BJØRN BYGG'),
          },
        };
        return { contract };
      },
    },
  });
  await page.goto(`/oppussing/${JOB_ID}/avtale`);
  const box = page.getByTestId('contract-sign');
  await expect(box).toContainText('Du signerer med BankID hos Idura');
  await expect(page.getByRole('button', { name: 'Signer avtalen' })).toHaveCount(0);
  const button = page.getByTestId('contract-sign-bankid');
  await expect(button).toBeDisabled();
  await box.getByRole('checkbox').check();
  await shot(page, 'renovation-contract-bankid');
  await button.click();
  await expect.poll(() => starts).toEqual([{ version: 1, accept: true }]);

  await expect.poll(() => refreshes.length).toBe(1);
  await expect(page).toHaveURL(new RegExp(`/oppussing/${JOB_ID}/avtale$`));
  await expect(page.getByTestId('contract-status')).toHaveText('Signert av begge');
  const signatures = page.getByTestId('contract-signatures');
  await expect(signatures).toContainText('Signert med BankID');
  await expect(signatures).toContainText('BJØRN BYGG');
  await shot(page, 'renovation-contract-bankid-signed');
});

test('with BankID on: the customer can stop an open signing to change the terms', async ({
  page,
}) => {
  let contract = CONTRACT({
    editable: false,
    bankid: { enabled: true, status: 'open', signedPdf: false },
  });
  await mockApi(page, {
    as: 'user',
    routes: {
      [`GET /api/renovation/projects/${JOB_ID}/contract`]: () => ({ contract }),
      [`POST /api/renovation/projects/${JOB_ID}/contract/bankid/cancel`]: () => {
        contract = {
          ...contract,
          editable: true,
          bankid: { ...contract.bankid, status: 'cancelled' },
        };
        return { contract };
      },
    },
  });
  await page.goto(`/oppussing/${JOB_ID}/avtale`);
  await expect(page.getByTestId('contract-sign-bankid')).toHaveText(
    'Fortsett signering med BankID'
  );
  await expect(page.getByRole('radio')).toHaveCount(0); // locked while it is open
  await page.getByTestId('contract-bankid-cancel').click();
  await expect(page.getByRole('radio', { name: 'Direkte mellom partene' })).toBeVisible();
  await expect(page.getByTestId('contract-sign-bankid')).toHaveText('Signer med BankID');
});

/** Signed by both, no order yet. */
const SIGNED = (over = {}) =>
  CONTRACT({
    status: 'signed',
    editable: false,
    signedAt: new Date().toISOString(),
    signatures: { customer: signature('Kari Nordmann'), business: signature('Bygg Bjørn AS') },
    ...over,
  });
const DIRECT_EX_VAT = (over = {}) =>
  SIGNED({
    terms: {
      ...CONTRACT().terms,
      paymentTerms: 'direct',
      price: 200000,
      vatIncluded: false,
      payable: 250000,
    },
    ...over,
  });

test('customer: a signed direct contract starts the job in Jobblo, then links to it', async ({
  page,
}) => {
  const errors = watchErrors(page);
  let contract = DIRECT_EX_VAT();
  const awards = [];
  await mockApi(page, {
    as: 'user',
    routes: {
      [`GET /api/renovation/projects/${JOB_ID}/contract`]: () => ({ contract }),
      'POST /api/safepay/create-contract': ({ body }) => {
        awards.push(body);
        contract = {
          ...contract,
          order: { _id: 'order-2', status: 'in_progress', paymentMethod: 'direct' },
        };
        return { message: 'Oppdraget er startet', orderId: 'order-2', paymentMethod: 'direct' };
      },
    },
  });
  await page.goto(`/oppussing/${JOB_ID}/avtale`);
  // Quoted without VAT: the total with 25 % VAT is what the customer pays.
  await expect(page.getByTestId('contract-price')).toHaveText('200 000 kr eks. mva.');
  await expect(page.getByTestId('contract-payable')).toHaveText('Totalt med 25 % mva: 250 000 kr');
  await expect(page.getByTestId('contract-safepay')).toHaveCount(0);
  await expect(page.getByTestId('contract-order-link')).toHaveCount(0);
  await shot(page, 'renovation-contract-direct-start');

  await page.getByTestId('contract-start-direct').click();
  await expect
    .poll(() => awards)
    .toEqual([
      {
        serviceId: JOB_ID,
        applicantId: BUSINESS._id,
        requestId: '64f0000000000000000000aa',
        direct: true,
      },
    ]);
  await expect(
    page.getByText('Oppdraget er startet. Dere avtaler betalingen direkte.')
  ).toBeVisible();
  const link = page.getByTestId('contract-order-link');
  await expect(link).toHaveText('Gå til oppdraget');
  await expect(link).toHaveAttribute('href', `/job-applicants/${JOB_ID}`);
  await expect(page.getByTestId('contract-start-direct')).toHaveCount(0);
  await shot(page, 'renovation-contract-direct-started');
  expect(errors).toEqual([]);
});

test('the order link: pay an unpaid SafePay order; the business goes to the job', async ({
  page,
}) => {
  let contract = SIGNED({
    order: { _id: 'order-1', status: 'awaiting_payment', paymentMethod: 'safepay' },
  });
  const { state } = await mockApi(page, {
    as: 'user',
    routes: { [`GET /api/renovation/projects/${JOB_ID}/contract`]: () => ({ contract }) },
  });
  await page.goto(`/oppussing/${JOB_ID}/avtale`);
  const link = page.getByTestId('contract-order-link');
  await expect(link).toHaveText('Gå til betaling');
  await expect(link).toHaveAttribute('href', '/safepay/checkout/order-1');
  await expect(page.getByTestId('contract-safepay')).toHaveCount(0);

  // The business: a direct contract without an order waits for the customer.
  state.session = BUSINESS;
  contract = DIRECT_EX_VAT({ role: 'business' });
  await page.reload();
  await expect(
    page.getByText('Kunden starter oppdraget i Jobblo. Betalingen avtaler dere direkte.')
  ).toBeVisible();
  await expect(page.getByTestId('contract-start-direct')).toHaveCount(0);
  await expect(page.getByTestId('contract-cancel')).toHaveCount(0);

  contract = SIGNED({
    role: 'business',
    order: { _id: 'order-1', status: 'awaiting_payment', paymentMethod: 'safepay' },
  });
  await page.reload();
  await expect(link).toHaveText('Gå til oppdraget');
  await expect(link).toHaveAttribute('href', `/jobs/${JOB_ID}`);
});

test('customer: withdraws from the contract with the angrerett', async ({ page }) => {
  const errors = watchErrors(page);
  let contract = SIGNED({ canCancel: { withdrawal: true, cancellation: true } });
  const cancels = [];
  await mockApi(page, {
    as: 'user',
    routes: {
      [`GET /api/renovation/projects/${JOB_ID}/contract`]: () => ({ contract }),
      [`POST /api/renovation/projects/${JOB_ID}/contract/cancel`]: ({ body }) => {
        cancels.push(body);
        contract = {
          ...contract,
          status: 'cancelled',
          canCancel: { withdrawal: false, cancellation: false },
          cancellation: {
            at: new Date().toISOString(),
            by: 'customer',
            reason: body.reason,
            note: body.note ?? null,
          },
        };
        return { contract };
      },
    },
  });
  await page.goto(`/oppussing/${JOB_ID}/avtale`);
  const box = page.getByTestId('contract-cancel');
  await expect(box.getByRole('heading', { name: 'Kanseller avtalen' })).toBeVisible();
  await expect(page.getByTestId('contract-cancelled')).toHaveCount(0);
  await page.getByTestId('contract-withdraw').click();
  await expect(box).toContainText('Bedriften får beskjed, og prosjektet lukkes.');
  const note = box.getByLabel('Melding til bedriften (valgfritt)');
  await expect(note).toHaveAttribute('maxlength', '500');
  await note.fill('Vi har ombestemt oss.');
  await shot(page, 'renovation-contract-withdraw');
  await page.getByTestId('contract-cancel-confirm').click();
  await expect
    .poll(() => cancels)
    .toEqual([{ reason: 'withdrawal', note: 'Vi har ombestemt oss.' }]);

  const banner = page.getByTestId('contract-cancelled');
  await expect(banner).toContainText('Angret med angrerett av kunden');
  await expect(banner).toContainText('Vi har ombestemt oss.');
  await expect(page.getByTestId('contract-status')).toHaveText('Kansellert');
  await expect(page.getByTestId('contract-cancel')).toHaveCount(0);
  await expect(page.getByTestId('contract-safepay')).toHaveCount(0);
  await expect(page.getByTestId('contract-sign')).toHaveCount(0);
  await shot(page, 'renovation-contract-cancelled');
  expect(errors).toEqual([]);
});

test('customer: avbestilling is refused once an order exists, then goes through', async ({
  page,
}) => {
  let contract = SIGNED({ canCancel: { withdrawal: false, cancellation: true } });
  const cancels = [];
  await mockApi(page, {
    as: 'user',
    routes: {
      [`GET /api/renovation/projects/${JOB_ID}/contract`]: () => ({ contract }),
      [`POST /api/renovation/projects/${JOB_ID}/contract/cancel`]: ({ body }) => {
        cancels.push(body);
        if (cancels.length === 1)
          return {
            status: 409,
            json: {
              error: 'Oppdraget er allerede startet. Avbestill det fra oppdraget.',
              code: 'CONTRACT_HAS_ORDER',
            },
          };
        contract = {
          ...contract,
          status: 'cancelled',
          canCancel: { withdrawal: false, cancellation: false },
          cancellation: {
            at: new Date().toISOString(),
            by: 'customer',
            reason: 'cancellation',
            note: null,
          },
        };
        return { contract };
      },
    },
  });
  await page.goto(`/oppussing/${JOB_ID}/avtale`);
  await expect(page.getByTestId('contract-withdraw')).toHaveCount(0);
  await page.getByTestId('contract-cancellation').click();
  await expect(page.getByTestId('contract-cancel')).toContainText(
    'Bedriften kan kreve betalt for arbeid som er utført og for kostnader de har hatt.'
  );
  await page.getByTestId('contract-cancel-confirm').click();
  await expect(page.getByTestId('contract-cancel-error')).toHaveText(
    'Oppdraget er allerede startet. Avbestill det fra oppdraget.'
  );
  await shot(page, 'renovation-contract-cancel-409');
  await page.getByTestId('contract-cancel-confirm').click();
  await expect.poll(() => cancels.length).toBe(2);
  // No note typed: none is sent.
  expect(cancels).toEqual([{ reason: 'cancellation' }, { reason: 'cancellation' }]);
  await expect(page.getByTestId('contract-cancelled')).toContainText('Avbestilt av kunden');
});

test('business: a contract cancelled by Jobblo shows why, with nothing to sign or pay', async ({
  page,
}) => {
  await mockApi(page, {
    as: 'provider',
    routes: {
      [`GET /api/renovation/projects/${JOB_ID}/contract`]: () => ({
        contract: CONTRACT({
          role: 'business',
          editable: false,
          status: 'cancelled',
          cancellation: {
            at: '2026-11-30T12:00:00.000Z',
            by: 'admin',
            reason: 'admin',
            note: 'Kunden ba oss avslutte.',
          },
        }),
      }),
    },
  });
  await page.goto(`/oppussing/${JOB_ID}/avtale`);
  const banner = page.getByTestId('contract-cancelled');
  await expect(banner).toContainText('Kansellert av Jobblo');
  await expect(banner).toContainText('Kunden ba oss avslutte.');
  await expect(page.getByTestId('contract-sign')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Signer avtalen' })).toHaveCount(0);
  await expect(page.getByTestId('contract-order-link')).toHaveCount(0);
});
