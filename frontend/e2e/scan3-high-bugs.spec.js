import { test } from '@playwright/test';
import { expect, mockApi, shot, watchErrors } from './helpers/app.js';

/**
 * Scan3 high bugs (docs/state-machines-scan3-2026-12-03.html), admin web side.
 * A-1: a restricted chat says so and can be lifted, with a logged reason.
 * A-2: unknown payments and Stripe refunds can be closed with «Marker som kontrollert».
 */
test.describe.configure({ timeout: 120_000 });

const CHAT_ID = '64e0000000000000000000a1';
const ORDER_ID = '64e0000000000000000000b1';

const chatDetail = (restricted) => ({
  success: true,
  data: {
    chat: {
      _id: CHAT_ID,
      status: 'in_progress',
      restricted,
      restrictedAt: restricted ? '2026-12-08T09:00:00.000Z' : null,
      agreedPrice: 3000,
      messageCount: 0,
      attachmentCount: 0,
      reportCount: 1,
      createdAt: '2026-12-01T10:00:00.000Z',
      updatedAt: '2026-12-08T09:00:00.000Z',
      lastMessageAt: null,
    },
    participants: { customer: null, provider: null },
    relatedRecords: {},
    messages: [],
    reports: [],
    accessLogged: true,
  },
});

test('A-1: a restricted chat shows it, and «Opphev begrensning» lifts it with a reason', async ({
  page,
}) => {
  const errors = watchErrors(page);
  const { calls } = await mockApi(page, {
    as: 'superAdmin',
    routes: {
      [`GET /api/admin/chats/${CHAT_ID}`]: () => chatDetail(true),
      [`POST /api/admin/chats/${CHAT_ID}/lift-restriction`]: () => ({
        success: true,
        data: { restricted: false },
      }),
    },
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/dashboard/chats/${CHAT_ID}`);
  await page.getByRole('button', { name: 'Bekreft og åpne chat' }).click();

  await expect(page.getByTestId('chat-restricted-note')).toBeVisible();
  await shot(page, 'scan3-a1-chat-restricted');

  await page.getByRole('button', { name: 'Opphev begrensning' }).click();
  const dialog = page.getByRole('alertdialog');
  await dialog.getByLabel('Begrunnelse').fill('Saken er avklart med begge');
  await dialog.getByRole('button', { name: 'Opphev' }).click();
  await expect
    .poll(() => calls.find((c) => c.pathname.endsWith('/lift-restriction'))?.body)
    .toEqual({ reason: 'Saken er avklart med begge' });
  await expect(page.getByTestId('chat-restricted-note')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('A-1: a chat that is not restricted shows no restriction card', async ({ page }) => {
  await mockApi(page, {
    as: 'superAdmin',
    routes: { [`GET /api/admin/chats/${CHAT_ID}`]: () => chatDetail(false) },
  });
  await page.goto(`/dashboard/chats/${CHAT_ID}`);
  await page.getByRole('button', { name: 'Bekreft og åpne chat' }).click();
  await expect(page.getByText('Meldinger (0)')).toBeVisible();
  await expect(page.getByTestId('chat-restricted-note')).toHaveCount(0);
});

test('A-2: an unknown payment is closed with «Marker som kontrollert»; the refusal is shown', async ({
  page,
}) => {
  const errors = watchErrors(page);
  let refunded = false;
  const { calls } = await mockApi(page, {
    as: 'superAdmin',
    routes: {
      'GET /api/admin/stripe/payment-incidents': () => ({
        items: [
          {
            _id: 'inc_unmatched',
            kind: 'unmatched',
            status: 'manual_review',
            eventType: 'checkout.session.completed',
            livemode: false,
            paymentIntentId: 'pi_unmatched_1',
            amount: 309000,
            createdAt: '2026-12-08T10:00:00.000Z',
            orderId: { _id: ORDER_ID, status: 'awaiting_payment', paymentStatus: 'unpaid' },
          },
        ],
        pagination: { page: 1, limit: 100, total: 1, totalPages: 1 },
      }),
      'POST /api/admin/stripe/payment-incidents/inc_unmatched/mark-reviewed': () =>
        refunded
          ? { status: 'reconciled' }
          : {
              status: 409,
              json: {
                code: 'unmatched_payment_still_held',
                message:
                  'Betalingen er fortsatt trukket hos kunden. Refunder den i Stripe først, og marker deretter som kontrollert.',
              },
            },
    },
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/dashboard/stripe-incidents');
  const card = page.getByTestId('stripe-incident');
  await expect(card).toContainText('Ukjent betaling');
  await expect(card.getByTestId('incident-unmatched-hint')).toContainText('pi_unmatched_1');
  const mark = card.getByRole('button', { name: 'Marker som kontrollert' });
  await expect(mark).toBeDisabled(); // a note first
  await card.getByLabel('Hva er kontrollert (minst 8 tegn)').fill('Refundert i Stripe i dag');
  await shot(page, 'scan3-a2-incident-review');

  await mark.click();
  await expect(page.getByText('Refunder den i Stripe først').first()).toBeVisible();

  refunded = true;
  await mark.click();
  await expect(page.getByText('Hendelsen er avstemt.')).toBeVisible();
  const posts = calls.filter((c) => c.pathname.endsWith('/mark-reviewed'));
  expect(posts).toHaveLength(2);
  expect(posts[1].body).toEqual({ note: 'Refundert i Stripe i dag' });
  expect(errors.filter((e) => !/409/.test(e))).toEqual([]);
});
