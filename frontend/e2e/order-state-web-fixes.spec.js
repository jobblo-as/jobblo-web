import { test } from '@playwright/test';
import { expect, mockApi, shot, watchErrors, SERVICE, USERS } from './helpers/app.js';

/**
 * Web order-state bugs 8-11 (docs/bugs-implicit-state-2026-12-02.html):
 *   8  a disputed order counts as paid (no "Bekreft og betal" again)
 *   9  admin "Avbryt" only where the server can cancel
 *  10  chat "Start fiks ferdig-betaling" only for an order still awaiting payment
 *  11  admin "Åpne"/"Lukk" not on a listing whose order owns its status
 */
test.describe.configure({ timeout: 120_000 });

const ORDER_ID = '64d0000000000000000000b1';
const CHAT_ID = '64e0000000000000000000b1';
const customer = { ...USERS.user, lastName: 'Kunde' };
const provider = { ...USERS.provider, lastName: 'Utfører' };

test('8: a disputed order is paid: the checkout offers no payment', async ({ page }) => {
  const errors = watchErrors(page);
  await mockApi(page, {
    as: 'user',
    routes: {
      [`GET /api/safepay-checkout/details/${ORDER_ID}`]: () => ({
        order: {
          _id: ORDER_ID,
          status: 'disputed',
          // A Stripe chargeback also moves paymentStatus off 'paid'.
          paymentStatus: 'disputed',
          agreedPrice: 3000,
          serviceId: SERVICE,
          customerId: customer,
          providerId: provider,
        },
        calculation: { basePrice: 3000, fee: 90, customerFee: 90, total: 3090, providerNet: 3000 },
      }),
    },
  });
  await page.goto(`/safepay/checkout/${ORDER_ID}`);
  await expect(page.getByText(SERVICE.title).first()).toBeVisible();
  await expect(page.getByRole('button', { name: /Bekreft og betal/ })).toHaveCount(0);
  expect(errors).toEqual([]);
});

const adminOrder = (id, status, paymentStatus) => ({
  _id: id,
  status,
  paymentStatus,
  agreedPrice: 1000,
  createdAt: '2026-11-20T10:00:00.000Z',
  customerId: { _id: 'c1', name: 'Kari Kunde', email: 'kari@test.no' },
  providerId: { _id: 'p1', name: 'Ola Utfører', email: 'ola@test.no' },
  serviceId: { _id: 's1', title: `Jobb ${status}`, price: 1000, status: 'open' },
});

test('9: admin "Avbryt" only where the server can cancel', async ({ page }) => {
  const errors = watchErrors(page);
  const orders = [
    adminOrder('o-await', 'awaiting_payment', 'unpaid'),
    adminOrder('o-accepted', 'accepted', 'unpaid'),
    adminOrder('o-declined', 'declined', 'unpaid'),
    adminOrder('o-progress', 'in_progress', 'paid'),
    adminOrder('o-review', 'ready_for_review', 'paid'),
    adminOrder('o-disputed', 'disputed', 'paid'),
    adminOrder('o-paid', 'paid', 'paid'),
    adminOrder('o-refunded', 'in_progress', 'refunded'),
  ];
  await mockApi(page, {
    as: 'superAdmin',
    routes: {
      'GET /api/admin/orders': () => ({
        success: true,
        data: { orders },
        pagination: { page: 1, limit: 20, total: orders.length, pages: 1 },
      }),
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/dashboard/orders');
  const cancel = (id) => page.getByRole('button', { name: `Avbryt ordre ${id}` });
  await expect(cancel('o-await')).toBeVisible();
  await expect(cancel('o-accepted')).toBeVisible();
  await expect(cancel('o-refunded')).toBeVisible();
  for (const id of ['o-declined', 'o-progress', 'o-review', 'o-disputed', 'o-paid']) {
    await expect(cancel(id)).toHaveCount(0);
  }
  await shot(page, 'admin-orders-cancel');
  expect(errors).toEqual([]);
});

const chatWith = (order) => ({
  _id: CHAT_ID,
  clientId: customer,
  providerId: provider,
  // A string userId, as chatController populates it.
  serviceId: { ...SERVICE, userId: USERS.user._id },
  messages: [],
  status: 'contracted',
  agreedPrice: 3000,
  orderId: order,
  updatedAt: '2026-10-21T10:00:00.000Z',
});

for (const [name, order, shown] of [
  ['awaiting payment', { status: 'awaiting_payment', paymentStatus: 'unpaid' }, true],
  ['refunded and cancelled', { status: 'cancelled', paymentStatus: 'refunded' }, false],
  ['declined', { status: 'declined', paymentStatus: 'unpaid' }, false],
  [
    'a direct hire',
    { status: 'accepted', paymentStatus: 'unpaid', paymentMethod: 'direct' },
    false,
  ],
]) {
  test(`10: chat payment button, ${name}: ${shown ? 'shown' : 'hidden'}`, async ({ page }) => {
    const errors = watchErrors(page);
    const chat = chatWith({ _id: ORDER_ID, paymentMethod: 'safepay', ...order });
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
    await expect(page.getByRole('button', { name: 'Start fiks ferdig-betaling' })).toHaveCount(
      shown ? 1 : 0
    );
    expect(errors).toEqual([]);
  });
}

test('11: admin "Åpne"/"Lukk" not on a listing whose order owns its status', async ({ page }) => {
  const errors = watchErrors(page);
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
  const services = [
    service('s-open', 'open'),
    service('s-closed', 'closed'),
    service('s-paid', 'paid'),
    service('s-progress', 'in_progress'),
    service('s-await', 'awaiting_payment'),
    service('s-done', 'completed'),
  ];
  const { calls } = await mockApi(page, {
    as: 'superAdmin',
    routes: {
      'GET /api/admin/services': () => ({
        success: true,
        data: { services },
        pagination: { page: 1, limit: 20, total: services.length, pages: 1 },
      }),
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/dashboard/services');
  await expect(page.getByRole('button', { name: 'Lukk Jobb open' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Åpne Jobb closed' })).toBeVisible();
  for (const status of ['paid', 'in_progress', 'awaiting_payment', 'completed']) {
    await expect(page.getByRole('button', { name: `Åpne Jobb ${status}` })).toHaveCount(0);
  }
  await shot(page, 'admin-services-toggle');
  expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  expect(errors).toEqual([]);
});
