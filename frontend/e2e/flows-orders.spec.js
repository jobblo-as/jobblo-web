import { test } from '@playwright/test';
import { expect, mockApi, shot, watchErrors, SERVICE, USERS } from './helpers/app.js';

/**
 * The SafePay journey on a mocked API: pick an applicant (contract), chat, pay (Stripe
 * redirect stubbed), provider starts and delivers, customer approves with a review or
 * opens a dispute, and an admin resolves it.
 */

test.describe.configure({ timeout: 120_000 });

const ORDER_ID = '64d000000000000000000001';
const CHAT_ID = '64e000000000000000000001';
const customer = { ...USERS.user, lastName: 'Kunde' };
const provider = { ...USERS.provider, lastName: 'Utfører', averageRating: 4.5 };
// The customer pays the 3 % on top; the provider gets the full price (since 2026-11-24).
const calculation = { basePrice: 3000, fee: 90, customerFee: 90, total: 3090, providerNet: 3000 };
const order = (status, over = {}) => ({
  _id: ORDER_ID,
  status,
  paymentStatus: ['awaiting_payment'].includes(status) ? 'pending' : 'paid',
  serviceId: SERVICE,
  customerId: customer,
  providerId: provider,
  agreedPrice: 3000,
  checklist: [],
  history: [],
  beforeImages: [],
  afterImages: [],
  chatId: CHAT_ID,
  createdAt: '2026-10-20T10:00:00.000Z',
  updatedAt: '2026-10-21T10:00:00.000Z',
  ...over,
});

test('customer picks an applicant: contract is created and checkout opens', async ({ page }) => {
  const errors = watchErrors(page);
  const applicant = {
    _id: 'req-1',
    status: 'pending',
    message: 'Jeg kan!',
    applicant: { ...provider },
    createdAt: '2026-10-20T11:00:00.000Z',
  };
  const { calls } = await mockApi(page, {
    as: 'user',
    routes: {
      [`GET /api/applicants/${SERVICE._id}`]: () => ({
        service: SERVICE,
        applicants: [applicant],
        activeOrder: null,
      }),
      'POST /api/safepay/create-contract': () => ({ orderId: ORDER_ID }),
      [`GET /api/safepay-checkout/details/${ORDER_ID}`]: () => ({
        order: order('awaiting_payment'),
        calculation,
      }),
    },
  });
  await page.goto(`/job-applicants/${SERVICE._id}`);
  await expect(page.getByText(provider.name).first()).toBeVisible();
  await page.getByRole('button', { name: 'Velg og start SafePay' }).click();
  await expect(page).toHaveURL(new RegExp(`/safepay/checkout/${ORDER_ID}$`));
  expect(calls.find((c) => c.pathname === '/api/safepay/create-contract').body).toEqual({
    serviceId: SERVICE._id,
    applicantId: provider._id,
    requestId: 'req-1',
  });
  await expect(page.getByRole('button', { name: /Bekreft og betal 3 090 kr/ })).toBeVisible();
  // VAT included; no fixed "3 %" in the label, the 29 kr floor can apply.
  const fee = page.getByText('SafePay-gebyr (inkl. mva)');
  await expect(fee).toBeVisible();
  await expect(fee.locator('..')).toContainText('90 kr');
  await expect(page.getByTestId('safepay-fee-note')).toHaveCount(0);
  await expect(page.getByText(/mottar\s+3\s000 kr først/)).toBeVisible();
  await fee.scrollIntoViewIfNeeded();
  await shot(page, 'safepay-checkout-gebyr-paa-toppen');
  expect(errors).toEqual([]);
});

test('customer starts a chat with an applicant and sends a message', async ({ page }) => {
  const errors = watchErrors(page);
  const applicant = {
    _id: 'req-1',
    status: 'pending',
    applicant: { ...provider },
    createdAt: '2026-10-20T11:00:00.000Z',
  };
  const messages = [];
  const chat = () => ({
    _id: CHAT_ID,
    clientId: customer,
    providerId: provider,
    serviceId: SERVICE,
    messages: [...messages],
    status: 'requested',
    updatedAt: '2026-10-21T10:00:00.000Z',
  });
  const { calls } = await mockApi(page, {
    as: 'user',
    routes: {
      [`GET /api/applicants/${SERVICE._id}`]: () => ({
        service: SERVICE,
        applicants: [applicant],
        activeOrder: null,
      }),
      'POST /api/chats/create': () => chat(),
      'GET /api/chats/get': () => [chat()],
      [`GET /api/chats/${CHAT_ID}`]: () => chat(),
      [`POST /api/chats/${CHAT_ID}/message`]: ({ body }) => {
        const m = {
          _id: `m${messages.length}`,
          senderId: customer._id,
          text: body.text,
          createdAt: new Date().toISOString(),
          type: 'text',
        };
        messages.push(m);
        return m;
      },
    },
  });
  await page.goto(`/job-applicants/${SERVICE._id}`);
  await page.getByRole('button', { name: 'Send melding' }).click();
  await expect(page).toHaveURL(new RegExp(`/messages/${CHAT_ID}$`));
  expect(calls.find((c) => c.pathname === '/api/chats/create').body).toEqual({
    providerId: provider._id,
    serviceId: SERVICE._id,
  });
  const input = page.getByPlaceholder('Skriv en melding…');
  await input.fill('Hei! Når kan du starte?');
  await input.press('Enter');
  await expect(page.getByText('Hei! Når kan du starte?').first()).toBeVisible();
  expect(calls.find((c) => c.pathname === `/api/chats/${CHAT_ID}/message`).body).toEqual({
    text: 'Hei! Når kan du starte?',
  });
  expect(errors).toEqual([]);
});

test('SafePay checkout sends the customer to Stripe', async ({ page }) => {
  const errors = watchErrors(page);
  const { calls } = await mockApi(page, {
    as: 'user',
    routes: {
      [`GET /api/safepay-checkout/details/${ORDER_ID}`]: () => ({
        order: order('awaiting_payment'),
        calculation,
      }),
      // A local stand-in for Stripe's hosted Checkout page.
      'POST /api/safepay-checkout/create-session': () => ({
        url: `${new URL(page.url()).origin}/mock-stripe-checkout`,
        sessionId: 'cs_test_1',
      }),
    },
  });
  await page.goto(`/safepay/checkout/${ORDER_ID}`);
  await expect(page.getByText(SERVICE.title).first()).toBeVisible();
  // Who needs what: the customer needs no Stripe account (cards; no Vipps in SafePay).
  const noStripe = page.getByTestId('safepay-no-stripe');
  await expect(noStripe).toHaveText(
    'Du trenger ikke Stripe-konto. Betal med kort, eller Apple Pay og Google Pay der det er tilgjengelig.'
  );
  await expect(noStripe).not.toContainText('Vipps');
  if (process.env.E2E_SHOTS) {
    await noStripe.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/safepay-checkout-no-stripe.png` });
  }
  await page.getByRole('button', { name: /Bekreft og betal/ }).click();
  await page.waitForURL('**/mock-stripe-checkout');
  expect(calls.find((c) => c.pathname === '/api/safepay-checkout/create-session').body).toEqual({
    orderId: ORDER_ID,
  });
  expect(errors).toEqual([]);
});

test('SafePay checkout names Vipps only when the server offers it', async ({ page }) => {
  const errors = watchErrors(page);
  await mockApi(page, {
    as: 'user',
    routes: {
      [`GET /api/safepay-checkout/details/${ORDER_ID}`]: () => ({
        order: order('awaiting_payment'),
        calculation,
        paymentMethods: ['card', 'vipps'],
      }),
    },
  });
  await page.goto(`/safepay/checkout/${ORDER_ID}`);
  await expect(page.getByText('Kort eller Vipps', { exact: true })).toBeVisible();
  const noStripe = page.getByTestId('safepay-no-stripe');
  await expect(noStripe).toHaveText(
    'Du trenger ikke Stripe-konto. Betal med kort eller Vipps, eller Apple Pay og Google Pay der det er tilgjengelig.'
  );
  if (process.env.E2E_SHOTS) {
    await noStripe.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/safepay-checkout-vipps.png` });
  }
  expect(errors).toEqual([]);
});

test('a paid order shows no payment button', async ({ page }) => {
  await mockApi(page, {
    as: 'user',
    routes: {
      [`GET /api/safepay-checkout/details/${ORDER_ID}`]: () => ({
        order: order('paid'),
        calculation,
      }),
    },
  });
  await page.goto(`/safepay/checkout/${ORDER_ID}`);
  await expect(page.getByText(SERVICE.title).first()).toBeVisible();
  await expect(page.getByRole('button', { name: /Bekreft og betal/ })).toHaveCount(0);
});

// cancelled + refunded matched neither "paid" nor "payable", so it offered "Bekreft og betal".
test('a cancelled, refunded order shows why and the refund, never a payment button', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await mockApi(page, {
    as: 'user',
    routes: {
      [`GET /api/safepay-checkout/details/${ORDER_ID}`]: () => ({
        order: order('cancelled', {
          paymentStatus: 'refunded',
          cancellationReason: 'provider_no_start_deadline',
        }),
        calculation,
      }),
    },
  });
  await page.goto(`/safepay/checkout/${ORDER_ID}`);
  const card = page.getByTestId('safepay-cancelled');
  await expect(card).toContainText('Oppdragstakeren startet ikke oppdraget innen fristen.');
  await expect(card).toContainText('Full refusjon (3 090 kr) er bekreftet');
  await expect(page.getByRole('button', { name: /Bekreft og betal/ })).toHaveCount(0);
  await shot(page, 'safepay-checkout-kansellert');
  expect(errors).toEqual([]);
});

test('provider starts the job, then marks it done', async ({ page }) => {
  const errors = watchErrors(page);
  let status = 'paid';
  const { calls } = await mockApi(page, {
    as: 'provider',
    routes: {
      [`GET /api/safepay/orders/${ORDER_ID}`]: () => ({
        order: order(status),
        calculation,
        isProvider: true,
        isCustomer: false,
        activeDispute: null,
      }),
      [`POST /api/safepay/orders/${ORDER_ID}/start`]: () => {
        status = 'in_progress';
        return { success: true };
      },
      [`POST /api/safepay/orders/${ORDER_ID}/ready-for-review`]: () => {
        status = 'ready_for_review';
        return { success: true };
      },
    },
  });
  await page.goto(`/provider/orders/${ORDER_ID}`);
  await page.getByRole('button', { name: 'Start jobben' }).click();
  await expect(page.getByText('Jobb startet!')).toBeVisible();
  await page.getByRole('button', { name: 'Meld jobb som ferdig' }).click();
  await expect(page.getByText('Meldt ferdig!')).toBeVisible();
  await expect(page.getByText(/venter på godkjenning fra oppdragsgiver/)).toBeVisible();
  expect(
    calls
      .filter((c) => c.method === 'POST' && c.pathname.startsWith('/api/safepay/'))
      .map((c) => c.pathname)
  ).toEqual([
    `/api/safepay/orders/${ORDER_ID}/start`,
    `/api/safepay/orders/${ORDER_ID}/ready-for-review`,
  ]);
  expect(errors).toEqual([]);
});

test('provider reviews the customer after completion', async ({ page }) => {
  const reviews = [];
  const { calls } = await mockApi(page, {
    as: 'provider',
    routes: {
      [`GET /api/safepay/orders/${ORDER_ID}`]: () => ({
        order: order('completed'),
        calculation,
        isProvider: true,
        isCustomer: false,
        activeDispute: null,
      }),
      [`GET /api/orders/${ORDER_ID}/review`]: () => reviews,
      'POST /api/reviews': ({ body }) => {
        reviews.push({ ...body, reviewerId: provider._id });
        return { success: true };
      },
    },
  });
  await page.goto(`/provider/orders/${ORDER_ID}`);
  await page.getByRole('button', { name: 'Vurder oppdragsgiver' }).click();
  const send = page.getByRole('button', { name: 'Send vurdering' });
  await expect(send).toBeDisabled();
  // The five stars have no accessible name (see report); pick the fourth by position.
  await page.getByText('Helhetlig opplevelse').locator('..').getByRole('button').nth(3).click();
  await page.getByPlaceholder('Skriv en anmeldelse...').fill('Ryddig og hyggelig kunde.');
  await send.click();
  await expect(page.getByText('Du har vurdert oppdragsgiver')).toBeVisible();
  expect(calls.find((c) => c.pathname === '/api/reviews').body).toMatchObject({
    orderId: ORDER_ID,
    revieweeId: customer._id,
    revieweeRole: 'seeker',
    rating: 4,
    comment: 'Ryddig og hyggelig kunde.',
  });
});

// BUG (a11y): the provider's star-rating buttons are icon-only <button>s with no
// accessible name, so a screen reader announces five unlabeled "button"s.
test('provider review stars have accessible names', async ({ page }) => {
  await mockApi(page, {
    as: 'provider',
    routes: {
      [`GET /api/safepay/orders/${ORDER_ID}`]: () => ({
        order: order('completed'),
        calculation,
        isProvider: true,
        isCustomer: false,
        activeDispute: null,
      }),
    },
  });
  await page.goto(`/provider/orders/${ORDER_ID}`);
  await page.getByRole('button', { name: 'Vurder oppdragsgiver' }).click();
  await expect(page.getByRole('button', { name: /4/ })).toHaveCount(1);
});

test('customer approves the delivered job with a rating', async ({ page }) => {
  const errors = watchErrors(page);
  const { calls } = await mockApi(page, {
    as: 'user',
    routes: {
      [`GET /api/safepay-checkout/details/${ORDER_ID}`]: () => ({
        order: order('ready_for_review'),
        calculation,
      }),
      'POST /api/safepay-checkout/approve': () => ({ success: true }),
    },
  });
  await page.goto(`/safepay/approval/${ORDER_ID}`);
  const approve = page.getByRole('button', { name: /Godkjenn jobb og utbetal 3000 kr/ });
  await approve.click();
  await expect(
    page.getByText('Vennligst gi en helhetlig vurdering (1-5 stjerner)').first()
  ).toBeVisible();
  expect(calls.some((c) => c.pathname === '/api/safepay-checkout/approve')).toBe(false);
  await page
    .getByRole('radiogroup', { name: 'Vurdering' })
    .first()
    .getByLabel(/Gi 5 av 5 stjerner/)
    .click();
  await approve.click();
  await expect(page.getByText('Jobb godkjent!').first()).toBeVisible();
  expect(calls.find((c) => c.pathname === '/api/safepay-checkout/approve').body).toMatchObject({
    orderId: ORDER_ID,
    ratings: { overall: 5 },
  });
  expect(errors).toEqual([]);
});

test('customer opens a dispute instead of approving', async ({ page }) => {
  const errors = watchErrors(page);
  const { calls } = await mockApi(page, {
    as: 'user',
    routes: {
      [`GET /api/safepay-checkout/details/${ORDER_ID}`]: () => ({
        order: order('ready_for_review'),
        calculation,
      }),
      [`POST /api/safepay/contract/${ORDER_ID}/dispute`]: () => ({
        success: true,
        dispute: { _id: 'disp-1', status: 'open' },
      }),
    },
  });
  await page.goto(`/safepay/approval/${ORDER_ID}`);
  await page.getByRole('button', { name: /Ikke fornøyd\? Opprett en tvist/ }).click();
  await page.getByRole('button', { name: 'Send tvist' }).click();
  await expect(page.getByText('Velg en årsak')).toBeVisible();
  expect(calls.some((c) => c.method === 'POST' && c.pathname.endsWith('/dispute'))).toBe(false);
  await page
    .locator('select')
    .filter({ has: page.locator('option', { hasText: 'Velg årsak…' }) })
    .selectOption({ index: 1 });
  await page
    .getByPlaceholder('Kort beskrivelse av problemet (min. 5 tegn)')
    .fill('Ikke ferdig malt');
  await page
    .getByPlaceholder('Beskriv problemet i detalj (min. 20 tegn)…')
    .fill('Halve veggen mangler fortsatt maling etter avtalt dag.');
  await page.getByRole('button', { name: 'Send tvist' }).click();
  await expect(page.getByText(/Tvisten er opprettet/)).toBeVisible();
  expect(
    calls.find((c) => c.method === 'POST' && c.pathname.endsWith('/dispute')).body
  ).toMatchObject({ title: 'Ikke ferdig malt' });
  expect(errors).toEqual([]);
});

test('admin sees the dispute and resolves it', async ({ page }) => {
  const errors = watchErrors(page);
  const dispute = {
    _id: 'disp-1',
    title: 'Ikke ferdig malt',
    description: 'Halve veggen mangler.',
    status: 'open',
    priority: 'high',
    reasonCategory: 'work_not_completed',
    orderId: { _id: ORDER_ID },
    openedAt: '2026-10-22T10:00:00.000Z',
    createdAt: '2026-10-22T10:00:00.000Z',
    messages: [],
    evidence: [],
  };
  const { calls } = await mockApi(page, {
    as: 'superAdmin',
    routes: {
      'GET /api/admin/disputes': () => ({
        success: true,
        data: { disputes: [dispute] },
        pagination: { total: 1, page: 1, limit: 20, totalPages: 1 },
      }),
      'GET /api/admin/disputes/summary': () => ({
        success: true,
        data: { open: 1, under_review: 0, resolved: 0, total: 1 },
      }),
      'GET /api/admin/disputes/disp-1': () => ({ success: true, data: { dispute } }),
      'POST /api/admin/disputes/disp-1/resolve': ({ body }) => {
        Object.assign(dispute, {
          status: 'resolved',
          resolution: { outcome: body.outcome, resolvedAt: new Date().toISOString() },
        });
        return { success: true, data: { dispute } };
      },
    },
  });
  await page.goto('/dashboard/disputes');
  await expect(page.getByText('work not completed').first()).toBeVisible();
  await page.getByRole('link', { name: 'Se detaljer' }).first().click();
  await expect(page.getByRole('heading', { name: dispute.title })).toBeVisible();
  await page.getByRole('button', { name: 'Løs tvist' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: 'Bekreft løsning' })).toBeDisabled();
  await dialog.getByRole('combobox', { name: 'Utfall *' }).click();
  await page.getByRole('option', { name: 'Full refusjon til kunde' }).click();
  await dialog.getByPlaceholder('Forklar beslutningen…').fill('Arbeidet ble ikke levert.');
  await dialog.getByRole('button', { name: 'Bekreft løsning' }).click();
  await expect
    .poll(() => calls.some((c) => c.pathname === '/api/admin/disputes/disp-1/resolve'))
    .toBe(true);
  expect(calls.find((c) => c.pathname === '/api/admin/disputes/disp-1/resolve').body).toMatchObject(
    { outcome: 'full_refund_to_customer', reason: 'Arbeidet ble ikke levert.' }
  );
  await expect(page.getByRole('button', { name: 'Gjenåpne' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('admin Transactions: a Hast payment shows as "Hast", and the type filter finds it', async ({
  page,
}) => {
  const hast = {
    _id: 'tx-hast',
    userId: { _id: 'u1', name: 'Kari Nordmann', email: 'kari@example.test' },
    serviceId: null,
    planName: 'Hast',
    planType: 'urgent',
    amount: 39,
    currency: 'nok',
    status: 'succeeded',
    type: 'urgent',
    createdAt: '2026-10-29T10:00:00.000Z',
  };
  const { calls } = await mockApi(page, {
    as: 'superAdmin',
    routes: {
      'GET /api/admin/transactions': () => ({
        success: true,
        data: { transactions: [hast] },
        pagination: { total: 1, page: 1, limit: 20, totalPages: 1 },
      }),
    },
  });
  await page.goto('/dashboard/transactions');
  const row = page.getByRole('row', { name: /Kari Nordmann/ });
  await expect(row.getByText('Hast', { exact: true }).first()).toBeVisible();
  await expect(row.getByText(/39\s*NOK/)).toBeVisible();
  await shot(page, 'admin-transaksjoner-hast');
  // The filter asks the server for type=urgent.
  await page.getByRole('combobox', { name: 'Alle typer' }).click();
  await page.getByRole('option', { name: 'Hast' }).click();
  await expect
    .poll(() =>
      calls.some((c) => c.pathname === '/api/admin/transactions' && /type=urgent/.test(c.search))
    )
    .toBe(true);
});

test('contract and order page show both parties’ e-mail, phone and the full address', async ({
  page,
}) => {
  const errors = watchErrors(page);
  const withContact = order('cancelled', {
    paymentStatus: 'refunded',
    cancellationReason: 'provider_stripe_connect_timeout',
    serviceId: {
      ...SERVICE,
      location: { ...SERVICE.location, address: 'Oslia 17', postalCode: '2460', city: 'Osen' },
      contactPhone: '41234567', // the job's own number wins over the profile's
      contactEmail: 'jobb@example.test',
    },
    customerId: { ...customer, phone: '99999999', email: 'kunde@example.test' },
    providerId: { ...provider, phone: '+4792345678', email: 'utforer@example.test' },
  });
  await mockApi(page, {
    as: 'provider',
    routes: {
      [`GET /api/safepay/orders/${ORDER_ID}`]: () => ({
        order: withContact,
        calculation,
        isProvider: true,
        isCustomer: false,
        activeDispute: null,
      }),
      [`GET /api/safepay-checkout/details/${ORDER_ID}`]: () => ({
        order: withContact,
        calculation,
        startDeadline: null,
      }),
    },
  });
  await page.goto(`/provider/orders/${ORDER_ID}`);
  await expect(page.getByText('Oslia 17, 2460 Osen')).toBeVisible();
  await expect(page.getByRole('link', { name: '412 34 567' })).toHaveAttribute(
    'href',
    'tel:41234567'
  );
  await expect(page.getByRole('link', { name: 'jobb@example.test' })).toHaveAttribute(
    'href',
    'mailto:jobb@example.test'
  );
  await expect(page.getByRole('link', { name: '923 45 678' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'utforer@example.test' })).toBeVisible();
  await shot(page, 'order-page-contact');

  await page.getByRole('button', { name: /Se kontrakt/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Kontrakt' });
  await expect(dialog.getByText('Oslia 17, 2460 Osen')).toBeVisible();
  await expect(dialog.getByRole('link', { name: '412 34 567' })).toBeVisible();
  await expect(dialog.getByRole('link', { name: 'utforer@example.test' })).toBeVisible();
  await shot(page, 'contract-contact');
  expect(errors).toEqual([]);
});
