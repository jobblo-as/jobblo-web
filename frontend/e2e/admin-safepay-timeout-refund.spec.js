import { test } from '@playwright/test';
import { expect, mockApi, shot, watchErrors } from './helpers/app.js';

/**
 * Super Admin → SafePay order: Stripe failed the automatic start-deadline refund. The admin
 * authorizes one new attempt ("Prøv refusjon igjen"); nothing retried it before.
 */

const ORDER_ID = '64d0000000000000000000aa';

const detail = (timeoutStatus) => ({
  success: true,
  data: {
    order: {
      _id: ORDER_ID,
      status: 'cancelled',
      paymentStatus: 'paid',
      cancellationReason: 'provider_stripe_connect_timeout',
      agreedPrice: 1000,
      createdAt: '2026-11-20T10:00:00.000Z',
      paymentConfirmedAt: '2026-11-20T10:05:00.000Z',
      providerConnectDeadlineDays: 3,
      providerConnectDeadlineAt: '2026-11-23T10:05:00.000Z',
      providerConnectTimeout: {
        status: timeoutStatus,
        operationKey: `safepay-connect-timeout:${ORDER_ID}:pi_1`,
        lastErrorCode: timeoutStatus === 'failed' ? 'stripe_refund_failed' : undefined,
        originalPaymentAmountMinor: 103000,
      },
      customerId: { _id: 'c1', name: 'Kari Kunde', email: 'kari@test.no' },
      providerId: { _id: 'p1', name: 'Ola Utfører', email: 'ola@test.no' },
      serviceId: { _id: 's1', title: 'Male stue', price: 1000, status: 'cancelled' },
    },
    payment: {
      _id: 'pay1',
      status: 'completed',
      amount: 1030,
      createdAt: '2026-11-20T10:05:00.000Z',
    },
    safePayHistory: null,
    dispute: null,
    chatMeta: null,
  },
});

test('a failed timeout refund: "Prøv refusjon igjen" asks first, then posts once', async ({
  page,
}) => {
  const errors = watchErrors(page);
  let status = 'failed';
  const { calls } = await mockApi(page, {
    as: 'superAdmin',
    routes: {
      [`GET /api/admin/safepay/${ORDER_ID}`]: () => detail(status),
      [`GET /api/admin/safepay/${ORDER_ID}/timeline`]: () => ({
        success: true,
        data: { timeline: [] },
      }),
      [`POST /api/admin/safepay/${ORDER_ID}/retry-timeout-refund`]: () => {
        status = 'pending';
        return {
          success: true,
          message: 'Refusjonen er sendt til Stripe og venter på bekreftelse.',
          data: { result: 'pending' },
        };
      },
    },
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/dashboard/safepay/${ORDER_ID}`);

  const button = page.getByTestId('retry-timeout-refund');
  await expect(button).toBeVisible();
  await expect(page.getByText('Stripe avviste refusjonen.')).toBeVisible();
  await shot(page, 'admin-safepay-retry-timeout-refund');

  // Avbryt: nothing is sent.
  page.once('dialog', (dialog) => dialog.dismiss());
  await button.click();
  const retryPath = `/api/admin/safepay/${ORDER_ID}/retry-timeout-refund`;
  expect(calls.some((c) => c.pathname === retryPath)).toBe(false);

  page.once('dialog', (dialog) => dialog.accept());
  await button.click();
  await expect(page.getByText('Refusjonen er sendt til Stripe')).toBeVisible();
  expect(calls.filter((c) => c.pathname === retryPath)).toHaveLength(1);
  // The detail is read again: no longer failed, so the button is gone.
  await expect(button).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('no button unless the timeout refund failed', async ({ page }) => {
  await mockApi(page, {
    as: 'superAdmin',
    routes: {
      [`GET /api/admin/safepay/${ORDER_ID}`]: () => detail('pending'),
      [`GET /api/admin/safepay/${ORDER_ID}/timeline`]: () => ({
        success: true,
        data: { timeline: [] },
      }),
    },
  });
  await page.goto(`/dashboard/safepay/${ORDER_ID}`);
  await expect(page.getByText('Startfrist og automatisk refusjon')).toBeVisible();
  await expect(page.getByTestId('retry-timeout-refund')).toHaveCount(0);
});
