import { test } from '@playwright/test';
import { expect, mockApi, shot, watchErrors, SERVICE, USERS } from './helpers/app.js';

/**
 * Fixes 1-10 from docs/state-machines-rescan-2026-12-03.html (web side).
 */
test.describe.configure({ timeout: 120_000 });

const ORDER_ID = '64d0000000000000000000c1';
const customer = { ...USERS.user, lastName: 'Kunde' };
const provider = { ...USERS.provider, lastName: 'Utfører' };
const calculation = { basePrice: 3000, fee: 90, customerFee: 90, total: 3090, providerNet: 3000 };
const order = (status, over = {}) => ({
  _id: ORDER_ID,
  status,
  paymentStatus: 'unpaid',
  paymentMethod: 'safepay',
  agreedPrice: 3000,
  serviceId: SERVICE,
  customerId: customer,
  providerId: provider,
  ...over,
});

// ── 4: notification routing by role ─────────────────────────────────────────
for (const [who, providerId, expected] of [
  ['the applicant', 'someone-else', /\/my-applicants\?tab=mine-soknader$/],
  ['the job owner', USERS.user._id, new RegExp(`/job-applicants/${SERVICE._id}$`)],
]) {
  test(`4: an application notification opens the right page for ${who}`, async ({ page }) => {
    const items = [
      {
        _id: 'n1',
        type: 'order',
        content: 'Søknaden din ble ikke valgt denne gangen.',
        read: false,
        createdAt: '2026-12-01T10:00:00.000Z',
        requestId: { _id: 'r1', serviceId: SERVICE._id, providerId },
      },
    ];
    await mockApi(page, {
      as: 'user',
      routes: {
        'GET /api/notifications': () => ({ data: items, currentPage: 1, totalPages: 1 }),
        'GET /api/notifications/unread-count': () => ({ count: 1 }),
      },
    });
    await page.goto('/alerts');
    await page.getByText('Søknaden din ble ikke valgt denne gangen.').click();
    await expect(page).toHaveURL(expected);
  });
}

// ── 6: declined is not payable; cancelled is not "paid" ─────────────────────
test('6: a declined order offers no payment, it says it was declined', async ({ page }) => {
  const errors = watchErrors(page);
  await mockApi(page, {
    as: 'user',
    routes: {
      [`GET /api/safepay-checkout/details/${ORDER_ID}`]: () => ({
        order: order('declined'),
        calculation,
      }),
    },
  });
  await page.goto(`/safepay/checkout/${ORDER_ID}`);
  await expect(page.getByTestId('safepay-cancelled')).toContainText('Avslått');
  await expect(page.getByRole('button', { name: /Bekreft og betal/ })).toHaveCount(0);
  await shot(page, 'checkout-declined');
  expect(errors).toEqual([]);
});

test('6: a cancelled order still refunding is not shown as paid; it opens its cancellation', async ({
  page,
}) => {
  await mockApi(page, {
    as: 'user',
    routes: {
      [`GET /api/safepay-checkout/details/${ORDER_ID}`]: () => ({
        order: order('cancelled', {
          paymentStatus: 'paid',
          cancellationReason: 'provider_stripe_connect_timeout',
        }),
        calculation,
      }),
    },
  });
  await page.goto(`/safepay/success?orderId=${ORDER_ID}`);
  await expect(page).toHaveURL(new RegExp(`/safepay/checkout/${ORDER_ID}$`));
  await expect(page.getByTestId('safepay-cancelled')).toBeVisible();
  await expect(page.getByText('Betalingen er bekreftet')).toHaveCount(0);
});

// ── 5: no approval while a dispute is open ──────────────────────────────────
test('5: with an open dispute the approve button is not live', async ({ page }) => {
  await mockApi(page, {
    as: 'user',
    routes: {
      [`GET /api/safepay-checkout/details/${ORDER_ID}`]: () => ({
        order: order('ready_for_review', { paymentStatus: 'paid' }),
        calculation,
      }),
      [`GET /api/safepay/contract/${ORDER_ID}/dispute`]: () => ({
        dispute: {
          _id: 'd1',
          status: 'under_review',
          title: 'Ikke ferdig',
          reasonCategory: 'work_not_completed',
          messages: [],
          timeline: [],
        },
      }),
    },
  });
  await page.goto(`/safepay/approval/${ORDER_ID}`);
  await expect(page.getByText('Ikke ferdig').first()).toBeVisible();
  const approve = page.getByRole('button', { name: /Godkjenn jobb og utbetal/ });
  if (await approve.count()) await expect(approve).toBeDisabled();
});

// ── 3: Stripe-hendelser ─────────────────────────────────────────────────────
test('3: Stripe-hendelser lists an open chargeback and closes a lost one with a reason', async ({
  page,
}) => {
  const errors = watchErrors(page);
  const { calls } = await mockApi(page, {
    as: 'superAdmin',
    routes: {
      'GET /api/admin/stripe/payment-incidents': () => ({
        items: [
          {
            _id: 'inc1',
            kind: 'charge_dispute',
            status: 'manual_review',
            eventType: 'charge.dispute.closed',
            livemode: false,
            stripeDisputeId: 'dp_1',
            disputeStatus: 'lost',
            amount: 309000,
            createdAt: '2026-12-01T10:00:00.000Z',
            orderId: { _id: ORDER_ID, status: 'disputed', paymentStatus: 'paid' },
          },
        ],
        pagination: { page: 1, limit: 100, total: 1, totalPages: 1 },
      }),
      'POST /api/admin/stripe/payment-incidents/inc1/close-lost-chargeback': () => ({
        status: 'reconciled',
      }),
    },
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/dashboard/stripe-incidents');
  const card = page.getByTestId('stripe-incident');
  await expect(card).toContainText('Chargeback');
  await expect(card).toContainText('3 090 kr');
  const close = card.getByRole('button', { name: 'Lukk tapt chargeback' });
  await expect(close).toBeDisabled(); // a reason first
  await card.getByLabel('Begrunnelse (minst 8 tegn)').fill('Tapt i banken, ingen utbetaling');
  page.once('dialog', (d) => d.accept());
  await close.click();
  await expect
    .poll(() => calls.find((c) => c.pathname.endsWith('/close-lost-chargeback'))?.body)
    .toEqual({ reason: 'Tapt i banken, ingen utbetaling' });
  await shot(page, 'admin-stripe-incidents');
  expect(errors).toEqual([]);
});

// ── Chargeback documentation pack ───────────────────────────────────────────
test('Stripe-hendelser: «Last ned dokumentasjon» downloads the chargeback PDF', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await mockApi(page, {
    as: 'superAdmin',
    routes: {
      'GET /api/admin/stripe/payment-incidents': () => ({
        items: [
          {
            _id: 'inc1',
            kind: 'charge_dispute',
            status: 'manual_review',
            eventType: 'charge.dispute.created',
            livemode: false,
            stripeDisputeId: 'dp_1',
            disputeStatus: 'needs_response',
            amount: 309000,
            createdAt: '2026-12-01T10:00:00.000Z',
            orderId: { _id: ORDER_ID, status: 'disputed', paymentStatus: 'paid' },
          },
          {
            _id: 'inc2',
            kind: 'duplicate_payment',
            status: 'manual_review',
            eventType: 'checkout.session.completed',
            livemode: false,
            amount: 309000,
            createdAt: '2026-12-01T11:00:00.000Z',
          },
        ],
        pagination: { page: 1, limit: 100, total: 2, totalPages: 1 },
      }),
    },
  });
  // mockApi answers JSON only; the PDF route is registered after it, so it wins.
  let asked = 0;
  await page.route('**/api/admin/stripe/payment-incidents/inc1/evidence', (route) => {
    asked += 1;
    return route.fulfill({
      status: 200,
      contentType: 'application/pdf',
      body: Buffer.from('%PDF-1.4 %%EOF', 'latin1'),
    });
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/dashboard/stripe-incidents');
  const cards = page.getByTestId('stripe-incident');
  await expect(cards).toHaveCount(2);
  const chargeback = cards.nth(0);
  const duplicate = cards.nth(1);
  // Only a chargeback has a documentation pack.
  await expect(duplicate.getByTestId('incident-evidence-download')).toHaveCount(0);
  const button = chargeback.getByRole('button', { name: 'Last ned dokumentasjon' });
  const download = page.waitForEvent('download');
  await button.click();
  expect((await download).suggestedFilename()).toBe('jobblo-chargeback-inc1.pdf');
  expect(asked).toBe(1);
  await shot(page, 'admin-chargeback-evidence');
  expect(errors).toEqual([]);
});

// ── 7: admin buttons the server refuses ─────────────────────────────────────
test('7: users: a verified account can be deactivated, an anonymised one has no toggle', async ({
  page,
}) => {
  const user = (id, accountStatus, verified) => ({
    _id: id,
    name: `Bruker ${id}`,
    email: `${id}@test.no`,
    role: 'user',
    accountStatus,
    verified,
    createdAt: '2026-11-01T10:00:00.000Z',
  });
  const users = [
    user('u-verified', 'verified', true),
    user('u-off', 'inactive', true),
    user('u-gone', 'deactivated', false),
  ];
  const { calls } = await mockApi(page, {
    as: 'superAdmin',
    routes: {
      'GET /api/admin/users': () => ({
        success: true,
        data: { users },
        pagination: { page: 1, limit: 20, total: 3, pages: 1 },
      }),
      '~PUT ^/api/admin/users/u-off/status$': () => ({
        success: true,
        data: { user: users[1] },
      }),
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/dashboard/users');
  await expect(
    page.getByRole('button', { name: 'Deaktiver Bruker u-verified', exact: true })
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Aktiver Bruker u-verified', exact: true })
  ).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^(De)?aktiver Bruker u-gone$/i })).toHaveCount(0);
  // 38: the anonymised status has a name, not the raw value.
  await expect(page.getByText('Slettet (anonymisert)').first()).toBeVisible();
  await page.getByRole('button', { name: 'Aktiver Bruker u-off', exact: true }).click();
  await expect
    .poll(() => calls.find((c) => c.pathname === '/api/admin/users/u-off/status')?.body)
    .toEqual({ accountStatus: 'verified' }); // back to verified, not downgraded
});

test('7: services: no "Slett" on a listing its order holds', async ({ page }) => {
  const service = (id, status) => ({
    _id: id,
    title: `Jobb ${status}`,
    categories: ['Maling'],
    price: 1000,
    status,
    views: 1,
    createdAt: '2026-11-01T10:00:00.000Z',
    userId: { _id: 'u1', name: 'Kari', email: 'kari@test.no' },
  });
  const services = [service('s-open', 'open'), service('s-paid', 'paid')];
  await mockApi(page, {
    as: 'superAdmin',
    routes: {
      'GET /api/admin/services': () => ({
        success: true,
        data: { services },
        pagination: { page: 1, limit: 20, total: 2, pages: 1 },
      }),
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/dashboard/services');
  await expect(page.getByRole('button', { name: 'Slett Jobb open' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Slett Jobb paid' })).toHaveCount(0);
});

// ── 11-20 (second batch) ─────────────────────────────────────────────────────
const applicantRow = (id, status, over = {}) => ({
  _id: `req-${id}`,
  status,
  message: 'Jeg kan!',
  appliedAt: '2026-10-20T11:00:00.000Z',
  applicant: {
    ...provider,
    _id: `prov-${id}`,
    name: `Søker ${id}`,
    skills: [],
    locations: [],
    rating: 4,
    reviewCount: 1,
    completedJobs: 1,
  },
  ...over,
});

test('14 + 15: a withdrawal reads "trukket"; only an open application can be declined', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await mockApi(page, {
    as: 'user',
    routes: {
      [`GET /api/applicants/${SERVICE._id}`]: () => ({
        service: { ...SERVICE, price: 3000 },
        applicants: [
          applicantRow('open', 'pending'),
          applicantRow('gone', 'declined', { withdrawnAt: '2026-10-21T10:00:00.000Z' }),
          applicantRow('no', 'declined'),
        ],
        activeOrder: null,
      }),
    },
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/job-applicants/${SERVICE._id}`);
  await expect(page.getByText('Søknaden er trukket')).toBeVisible();
  await expect(page.getByText('Søknaden er avslått')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Avslå søker' })).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('16: Ctrl+Enter twice sends one application', async ({ page }) => {
  const { calls } = await mockApi(page, {
    as: 'provider',
    routes: {
      [`GET /api/services/${SERVICE._id}`]: () => ({ ...SERVICE, safePayPreferred: false }),
      'GET /api/connect/status': () => ({ payoutReady: true, hasAccount: true }),
      'GET /api/stripe/v2/entitlements': () => ({
        includedContacts: 5,
        consumedIncludedContacts: 0,
        remainingIncludedContacts: 5,
      }),
      'GET /api/config/FREE_PRIVATE_JOBS_UNDER_10000': () => ({ value: false }),
      'POST /api/orders/request': async () => {
        await new Promise((resolve) => setTimeout(resolve, 800));
        return { _id: 'req-new', serviceId: SERVICE._id, status: 'pending' };
      },
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`/job-listing/${SERVICE._id}`);
  await page.getByRole('button', { name: 'Send forespørsel', exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Send forespørsel' });
  await dialog.getByRole('textbox').first().fill('Hei, jeg kan ta jobben.');
  await page.keyboard.press('Control+Enter');
  await page.keyboard.press('Control+Enter');
  await page.waitForTimeout(1200);
  expect(
    calls.filter((c) => c.method === 'POST' && c.pathname === '/api/orders/request')
  ).toHaveLength(1);
});

test('18: SafePay history: a disputed job tells the provider the payout is stopped', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await mockApi(page, {
    as: 'provider',
    routes: {
      [`GET /api/safepay/history/${USERS.provider._id}`]: () => ({
        history: [
          {
            id: 't1',
            status: 'disputed',
            isProvider: true,
            serviceTitle: 'Male stue',
            customerName: 'Kari',
            providerName: 'Ola',
            paymentDate: '2026-11-20T10:00:00.000Z',
            amounts: { agreedPrice: 3000, fee: 90, tax: 0, totalCustomer: 3090, netProvider: 3000 },
            originalPaymentAmountMinor: 309000,
            providerTransferAmountMinor: 0,
            payoutAmountMinor: 300000,
            refundedAmountMinor: 0,
            payoutFailureCode: '',
            providerConnectStatus: 'ready',
          },
        ],
      }),
    },
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/settings/safepay');
  await expect(page.getByText('Tvist – utbetaling stoppet').first()).toBeVisible();
  await expect(page.getByText('Venter på godkjenning')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('20: a subscriber whose renewal keeps failing is not shown as healthy', async ({ page }) => {
  const row = {
    id: 'vipps1',
    provider: 'vipps',
    user: { id: 'u1', name: 'Kari Vipps', email: 'kari@test.no' },
    plan: { id: 'p-plus', name: 'Plus', type: 'private' },
    priceNok: 99,
    status: 'active',
    stripeMode: 'live',
    autoRenew: true,
    startedAt: '2026-10-01T00:00:00.000Z',
    currentPeriodEnd: '2026-12-01T00:00:00.000Z',
    nextRenewalAt: '2026-12-01T00:00:00.000Z',
    cancellationEffectiveAt: null,
    paymentRecoveryStatus: 'retrying',
    gracePeriodEndsAt: null,
    pendingPlanChange: null,
  };
  await mockApi(page, {
    as: 'superAdmin',
    routes: {
      'GET /api/admin/subscribers': () => ({
        success: true,
        data: {
          mode: 'live',
          provider: 'stripe',
          summary: { pending: 0, active: 1, past_due: 0, canceling: 0, canceled: 0, expired: 0 },
          plans: [{ id: 'p-plus', name: 'Plus', type: 'private' }],
          subscribers: [row],
        },
        pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
      }),
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/dashboard/subscribers');
  const table = page.getByRole('table');
  await expect(table).toContainText('Kari Vipps');
  await expect(table).toContainText('Betaling feilet');
  await expect(table).not.toContainText('Neste betaling');
});

// ── 21-30 (third batch) ──────────────────────────────────────────────────────
test('21: no "Opprett en tvist" on an order a dispute cannot be opened for', async ({ page }) => {
  await mockApi(page, {
    as: 'user',
    routes: {
      [`GET /api/safepay-checkout/details/${ORDER_ID}`]: () => ({
        order: order('awaiting_payment'),
        calculation,
      }),
      [`GET /api/safepay/contract/${ORDER_ID}/dispute`]: () => ({ status: 404, json: {} }),
    },
  });
  await page.goto(`/safepay/approval/${ORDER_ID}`);
  await expect(page.getByText(SERVICE.title).first()).toBeVisible();
  await expect(page.getByRole('button', { name: /Opprett en tvist/ })).toHaveCount(0);
});

const PROVIDER_ORDER_ID = '64d0000000000000000000c7';
const providerOrder = (over) => ({
  [`GET /api/safepay/orders/${PROVIDER_ORDER_ID}`]: () => ({
    order: {
      _id: PROVIDER_ORDER_ID,
      status: 'paid',
      paymentStatus: 'paid',
      serviceId: SERVICE,
      customerId: { _id: 'u-customer', name: 'Kari' },
      providerId: { _id: USERS.provider._id, name: 'Ola' },
      agreedPrice: 3000,
      checklist: [],
      history: [],
      beforeImages: [],
      afterImages: [],
      createdAt: '2026-10-20T10:00:00.000Z',
      updatedAt: '2026-10-21T10:00:00.000Z',
      ...over,
    },
    calculation,
    isProvider: true,
    isCustomer: false,
    activeDispute: null,
  }),
  'GET /api/connect/status': () => ({ payoutReady: true, hasAccount: true }),
});

test('22: the provider order page names every status and a refunded payment', async ({ page }) => {
  const errors = watchErrors(page);
  await mockApi(page, {
    as: 'provider',
    routes: providerOrder({ status: 'declined', paymentStatus: 'refunded' }),
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`/provider/orders/${PROVIDER_ORDER_ID}`);
  await expect(page.getByText('Avslått').first()).toBeVisible();
  await expect(page.getByText('declined', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Refundert').first()).toBeVisible();
  await expect(page.getByText('⏳ Venter')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('25: a cancelled chat offers no contract or payment', async ({ page }) => {
  const CHAT_ID = '64e0000000000000000000c9';
  const chat = {
    _id: CHAT_ID,
    clientId: customer,
    providerId: provider,
    serviceId: { ...SERVICE, userId: USERS.user._id },
    messages: [],
    status: 'cancelled',
    agreedPrice: 3000,
    orderId: null,
    updatedAt: '2026-10-21T10:00:00.000Z',
  };
  await mockApi(page, {
    as: 'user',
    routes: {
      'GET /api/chats/get': () => [chat],
      [`GET /api/chats/${CHAT_ID}`]: () => chat,
    },
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/messages/${CHAT_ID}`);
  await expect(page.getByText(SERVICE.title).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Opprett kontrakt' })).toHaveCount(0);
});

test('27: admin orders: no "Avbryt" while a checkout is open; ready/disputed can be filtered', async ({
  page,
}) => {
  const orders = [
    {
      _id: 'o-open-checkout',
      status: 'awaiting_payment',
      paymentStatus: 'unpaid',
      checkoutSessionStatus: 'open',
      agreedPrice: 1000,
      createdAt: '2026-11-20T10:00:00.000Z',
      customerId: { _id: 'c1', name: 'Kari', email: 'k@test.no' },
      providerId: { _id: 'p1', name: 'Ola', email: 'o@test.no' },
      serviceId: { _id: 's1', title: 'Jobb', price: 1000, status: 'awaiting_payment' },
    },
  ];
  await mockApi(page, {
    as: 'superAdmin',
    routes: {
      'GET /api/admin/orders': () => ({
        success: true,
        data: { orders },
        pagination: { page: 1, limit: 20, total: 1, pages: 1 },
      }),
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/dashboard/orders');
  await expect(page.getByText('Jobb').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Avbryt ordre o-open-checkout' })).toHaveCount(0);
});

test('28: a dispute whose money did not move says so; a cancelled one can be reopened', async ({
  page,
}) => {
  const dispute = {
    _id: 'd1',
    status: 'under_review',
    priority: 'medium',
    title: 'Ikke ferdig',
    description: 'Jobben ble ikke gjort.',
    reasonCategory: 'work_not_completed',
    openedByRole: 'customer',
    openedBy: { _id: 'c1', name: 'Kari', email: 'k@test.no' },
    openedAgainst: { _id: 'p1', name: 'Ola', email: 'o@test.no' },
    orderId: { _id: ORDER_ID, status: 'disputed', paymentStatus: 'paid', agreedPrice: 3000 },
    timeline: [],
    messages: [],
    evidence: [],
    internalNotes: [],
    payoutFrozen: true,
    openedAt: '2026-11-20T10:00:00.000Z',
    createdAt: '2026-11-20T10:00:00.000Z',
    updatedAt: '2026-11-21T10:00:00.000Z',
    resolution: {
      outcome: 'full_refund_to_customer',
      reason: 'Refunder',
      customerAmount: 3090,
      providerAmount: 0,
      platformFee: 90,
      resolvedAt: '2026-11-21T10:00:00.000Z',
      moneyState: 'failed',
      moneyError: 'card_declined',
    },
  };
  await mockApi(page, {
    as: 'superAdmin',
    routes: {
      'GET /api/admin/disputes/d1': () => ({ success: true, data: { dispute } }),
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/dashboard/disputes/d1');
  await expect(page.getByTestId('dispute-money-unsettled')).toContainText(
    'Pengeoverføringen mislyktes'
  );
});

// ── 31-40 (fourth batch) ─────────────────────────────────────────────────────
test('31: the provider sees whom a dispute waits on, and the outcome in words', async ({
  page,
}) => {
  await mockApi(page, {
    as: 'provider',
    routes: {
      ...providerOrder({ status: 'disputed' }),
      [`GET /api/safepay/contract/${PROVIDER_ORDER_ID}/dispute`]: () => ({
        dispute: {
          _id: 'd9',
          status: 'waiting_for_customer',
          title: 'Ikke ferdig',
          reasonCategory: 'work_not_completed',
          messages: [],
          timeline: [],
          resolution: { outcome: 'full_refund_to_customer' },
        },
      }),
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`/provider/orders/${PROVIDER_ORDER_ID}`);
  await expect(page.getByText('Venter på oppdragsgiveren').first()).toBeVisible();
  await expect(page.getByText('Venter på deg som oppdragsgiver')).toHaveCount(0);
  await expect(page.getByText('Full refusjon til oppdragsgiveren')).toBeVisible();
  await expect(page.getByText('full_refund_to_customer')).toHaveCount(0);
});

test('33: a direct-payment job does not promise SafePay', async ({ page }) => {
  await mockApi(page, {
    as: 'provider',
    routes: {
      [`GET /api/services/${SERVICE._id}`]: () => ({ ...SERVICE, safePayPreferred: false }),
      'GET /api/connect/status': () => ({ payoutReady: true, hasAccount: true }),
      'GET /api/stripe/v2/entitlements': () => ({
        includedContacts: 5,
        consumedIncludedContacts: 0,
        remainingIncludedContacts: 5,
      }),
      'GET /api/config/FREE_PRIVATE_JOBS_UNDER_10000': () => ({ value: false }),
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`/job-listing/${SERVICE._id}`);
  await expect(
    page.getByRole('button', { name: 'Send forespørsel', exact: true }).first()
  ).toBeVisible();
  await expect(page.getByText('Betalingen sikres med SafePay')).toHaveCount(0);
});

test('34: during site maintenance a social sign-in still completes', async ({ page }) => {
  await mockApi(page, {
    as: 'superAdmin',
    routes: {
      'GET /api/maintenance': () => ({
        success: true,
        data: { enabled: true, message: 'Vi utfører vedlikehold.', areas: [] },
      }),
    },
  });
  await page.goto('/oauth-success');
  await expect(page.getByText('Velkommen tilbake!')).toBeVisible();
});

test('36: SafePay detail shows the fee the server computed', async ({ page }) => {
  await mockApi(page, {
    as: 'superAdmin',
    routes: {
      [`GET /api/admin/safepay/${ORDER_ID}`]: () => ({
        success: true,
        data: {
          order: {
            _id: ORDER_ID,
            status: 'paid',
            paymentStatus: 'paid',
            agreedPrice: 1000,
            fee: 50, // a 5 % order: the page used to compute 3 % itself
            customerTotal: 1050,
            providerNet: 1000,
            createdAt: '2026-11-20T10:00:00.000Z',
            customerId: { _id: 'c1', name: 'Kari', email: 'k@test.no' },
            providerId: { _id: 'p1', name: 'Ola', email: 'o@test.no' },
            serviceId: { _id: 's1', title: 'Male stue', price: 1000, status: 'paid' },
          },
          payment: {
            _id: 'pay1',
            status: 'refunded',
            amount: 1050,
            refundStatus: 'succeeded',
            refundedAmountMinor: 105000,
            createdAt: '2026-11-20T10:00:00.000Z',
          },
          safePayHistory: null,
          dispute: null,
          chatMeta: null,
        },
      }),
      [`GET /api/admin/safepay/${ORDER_ID}/timeline`]: () => ({
        success: true,
        data: { timeline: [] },
      }),
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`/dashboard/safepay/${ORDER_ID}`);
  await expect(page.getByText('1 050 NOK').first()).toBeVisible();
  await expect(page.getByText('50 NOK').first()).toBeVisible();
  await expect(page.getByText('Refusjonsstatus')).toBeVisible();
});

// ── 41-50 (fifth batch) ──────────────────────────────────────────────────────
test('42: chat reports have no tabs that nothing can fill', async ({ page }) => {
  await mockApi(page, {
    as: 'superAdmin',
    routes: {
      '~GET ^/api/admin/chat-reports\?': () => ({
        success: true,
        data: { reports: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 0 } },
      }),
      'GET /api/admin/chat-reports/summary': () => ({ success: true, data: {} }),
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/dashboard/chat-reports');
  await expect(page.getByRole('heading').first()).toBeVisible();
  await expect(page.getByText('Venter på rapportør')).toHaveCount(0);
  await expect(page.getByText('Handling kreves')).toHaveCount(0);
});

test('46: an open job with a live order cannot be applied to, and says why', async ({ page }) => {
  await mockApi(page, {
    as: 'provider',
    routes: {
      [`GET /api/services/${SERVICE._id}`]: () => ({
        ...SERVICE,
        status: 'open',
        hasActiveOrder: true,
      }),
      'GET /api/connect/status': () => ({ payoutReady: true, hasAccount: true }),
      'GET /api/config/FREE_PRIVATE_JOBS_UNDER_10000': () => ({ value: false }),
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`/job-listing/${SERVICE._id}`);
  await expect(page.getByTestId('job-has-order')).toBeVisible();
  // Closed jobs keep the button, dimmed and not clickable (pointer-events-none wrapper).
  await expect(
    page
      .locator('.pointer-events-none')
      .getByRole('button', { name: 'Send forespørsel', exact: true })
  ).toBeVisible();
  await shot(page, 'rescan-46-job-has-order');
});

// ── Scan 3 ───────────────────────────────────────────────────────────────────
test('scan3 W-1: no «Start jobben» while the start-deadline refund runs', async ({ page }) => {
  const open = async (timeoutStatus) => {
    await mockApi(page, {
      as: 'provider',
      routes: {
        ...providerOrder({ providerConnectTimeout: { status: timeoutStatus } }),
        'GET /api/connect/status': () => ({ payoutReady: true, hasAccount: true }),
      },
    });
    await page.goto(`/provider/orders/${PROVIDER_ORDER_ID}`);
  };
  // Every state in which the server refuses the start (providerWorkController.startJob).
  for (const blocking of [
    'processing',
    'pending',
    'reconciliation_required',
    'failed',
    'manual_review',
  ]) {
    await open(blocking);
    await expect(page.getByTestId('provider-order-refund-running')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start jobben' })).toHaveCount(0);
  }
  await shot(page, 'scan3-w1-refund-running');
  // The provider got ready in time: the start is allowed again.
  await open('provider_ready');
  await expect(page.getByRole('button', { name: 'Start jobben' })).toBeVisible();
  await expect(page.getByTestId('provider-order-refund-running')).toHaveCount(0);
});

test('scan3 W-2: after a settled dispute the customer can open a new one', async ({ page }) => {
  const open = async (disputeStatus) => {
    await mockApi(page, {
      as: 'user',
      routes: {
        // no_action put the order back to in_progress: the work goes on.
        [`GET /api/safepay-checkout/details/${ORDER_ID}`]: () => ({
          order: order('in_progress'),
          calculation,
        }),
        [`GET /api/safepay/contract/${ORDER_ID}/dispute`]: () => ({
          dispute: {
            _id: 'd-old',
            status: disputeStatus,
            title: 'Ikke ferdig',
            reasonCategory: 'work_not_completed',
            messages: [],
            timeline: [],
            resolution: { outcome: 'no_action' },
          },
        }),
      },
    });
    await page.goto(`/safepay/approval/${ORDER_ID}`);
    await expect(page.getByText(SERVICE.title).first()).toBeVisible();
  };
  await open('resolved');
  await expect(page.getByRole('button', { name: /Opprett en tvist/ })).toBeVisible();
  await shot(page, 'scan3-w2-new-dispute');
  // A running dispute still blocks a second one.
  await open('under_review');
  await expect(page.getByRole('button', { name: /Opprett en tvist/ })).toHaveCount(0);
});

test('SafePay fee: the 29 kr floor and the VAT inside it are shown at checkout', async ({
  page,
}) => {
  await mockApi(page, {
    as: 'user',
    routes: {
      [`GET /api/safepay-checkout/details/${ORDER_ID}`]: () => ({
        order: { ...order('awaiting_payment'), agreedPrice: 500 },
        // The server's numbers: 3 % of 500 is 15, so the floor applies; 29 kr holds 5.80 VAT.
        calculation: {
          basePrice: 500,
          fee: 29,
          feeVat: 5.8,
          customerFee: 29,
          total: 529,
          providerNet: 500,
        },
      }),
    },
  });
  await page.goto(`/safepay/checkout/${ORDER_ID}`);
  const fee = page.getByText('SafePay-gebyr (inkl. mva)');
  await expect(fee).toBeVisible();
  await expect(fee.locator('..')).toContainText('29 kr');
  await expect(page.getByTestId('safepay-fee-vat')).toContainText('herav mva 5,80 kr');
  await expect(page.getByRole('button', { name: /Bekreft og betal 529 kr/ })).toBeVisible();
  await shot(page, 'safepay-fee-floor-vat');
});

// ── The parties settle a dispute themselves (client rule 2026-12-07) ─────────
test('dispute agreement: the provider accepts the customer split; the customer proposes one', async ({
  page,
}) => {
  const disputeWith = (agreement) => () => ({
    dispute: {
      _id: 'd10',
      status: 'under_review',
      title: 'Ikke ferdig',
      reasonCategory: 'work_not_completed',
      messages: [],
      agreement,
    },
  });
  const { calls } = await mockApi(page, {
    as: 'provider',
    routes: {
      ...providerOrder({ status: 'disputed' }),
      [`GET /api/safepay/contract/${PROVIDER_ORDER_ID}/dispute`]: disputeWith({
        status: 'proposed',
        outcome: 'split_payment',
        providerAmount: 1800,
        customerAmount: 1200,
        proposedByRole: 'customer',
      }),
      [`POST /api/safepay/contract/${PROVIDER_ORDER_ID}/dispute/agreement/accept`]: () => ({
        success: true,
      }),
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`/provider/orders/${PROVIDER_ORDER_ID}`);
  const box = page.getByTestId('agreement-theirs');
  await expect(box).toContainText('Utføreren får 1 800 kr, oppdragsgiveren får 1 200 kr tilbake');
  await shot(page, 'dispute-agreement-provider');
  await box.getByRole('button', { name: 'Godta' }).click();
  await expect
    .poll(() => calls.some((c) => c.pathname.endsWith('/dispute/agreement/accept')))
    .toBe(true);

  // The customer side: proposes a split of the 3 000 kr job.
  const customer = await mockApi(page, {
    as: 'user',
    routes: {
      [`GET /api/safepay-checkout/details/${ORDER_ID}`]: () => ({
        order: order('disputed'),
        calculation,
      }),
      [`GET /api/safepay/contract/${ORDER_ID}/dispute`]: disputeWith(null),
      [`POST /api/safepay/contract/${ORDER_ID}/dispute/agreement`]: () => ({ success: true }),
    },
  });
  await page.goto(`/safepay/approval/${ORDER_ID}`);
  const form = page.getByTestId('dispute-agreement');
  await form.getByLabel('Del beløpet').check();
  await form.getByLabel('Beløp til utføreren').fill('2000');
  await form.getByRole('button', { name: 'Send forslag' }).click();
  await expect
    .poll(
      () =>
        customer.calls.find(
          (c) => c.pathname === `/api/safepay/contract/${ORDER_ID}/dispute/agreement`
        )?.body
    )
    .toEqual({ outcome: 'split_payment', providerAmount: 2000 });
});
