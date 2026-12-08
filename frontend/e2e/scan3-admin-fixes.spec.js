import { test } from '@playwright/test';
import { expect, mockApi, shot, watchErrors } from './helpers/app.js';

/**
 * Scan3 admin fixes (docs/state-machines-scan3-2026-12-03.html), web side.
 * A-7: an anonymised account has no «Verifiser». A-13: chargeback recovery only once it is lost.
 * A-17: «Bevis innlevert» is counted. A-18: a reopened job report keeps its history.
 * A-21: dispute reason and outcome in Norwegian.
 */
test.describe.configure({ timeout: 120_000 });

const ORDER_ID = '64e0000000000000000000c1';
const RID = '64d000000000000000000009';

test('A-7: an anonymised account offers no «Verifiser» and no role change', async ({ page }) => {
  const errors = watchErrors(page);
  const user = (id, over) => ({
    _id: id,
    name: `Bruker ${id}`,
    email: `${id}@test.no`,
    role: 'user',
    accountStatus: 'active',
    verified: false,
    createdAt: '2026-11-01T10:00:00.000Z',
    ...over,
  });
  await mockApi(page, {
    as: 'superAdmin',
    routes: {
      'GET /api/admin/users': () => ({
        success: true,
        data: {
          users: [
            user('u-new'),
            user('u-gone', { accountStatus: 'deactivated' }),
            user('u-deleted', { isDeleted: true }),
          ],
        },
        pagination: { page: 1, limit: 20, total: 3, pages: 1 },
      }),
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/dashboard/users');
  await expect(page.getByRole('button', { name: 'Verifiser Bruker u-new' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Verifiser Bruker u-gone' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Verifiser Bruker u-deleted' })).toHaveCount(0);
  await expect(page.getByLabel('Endre rolle for Bruker u-gone')).toHaveCount(0);
  await shot(page, 'scan3-a7-users-anonymised');
  expect(errors).toEqual([]);
});

test('A-13: an open chargeback waits; no recovery buttons before it is lost', async ({ page }) => {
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
        ],
        pagination: { page: 1, limit: 100, total: 1, totalPages: 1 },
      }),
    },
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/dashboard/stripe-incidents');
  const card = page.getByTestId('stripe-incident');
  await expect(card.getByTestId('chargeback-waiting')).toBeVisible();
  await expect(card.getByRole('button', { name: 'Lukk tapt chargeback' })).toHaveCount(0);
  await expect(card).not.toContainText('needs_response');
  await shot(page, 'scan3-a13-chargeback-waiting');
});

const dispute = {
  _id: 'd1',
  status: 'resolved',
  priority: 'medium',
  title: 'Ikke ferdig',
  description: 'Jobben ble ikke gjort.',
  reasonCategory: 'work_not_completed',
  openedByRole: 'customer',
  openedBy: { _id: 'c1', name: 'Kari', email: 'k@test.no' },
  openedAgainst: { _id: 'p1', name: 'Ola', email: 'o@test.no' },
  orderId: { _id: ORDER_ID, status: 'completed', paymentStatus: 'refunded', agreedPrice: 3000 },
  timeline: [],
  messages: [],
  evidence: [],
  internalNotes: [],
  openedAt: '2026-11-20T10:00:00.000Z',
  createdAt: '2026-11-20T10:00:00.000Z',
  updatedAt: '2026-11-21T10:00:00.000Z',
  resolution: {
    outcome: 'full_refund_to_customer',
    reason: 'Refunder',
    customerAmount: 3090,
    providerAmount: 0,
    resolvedAt: '2026-11-21T10:00:00.000Z',
    moneyState: 'done',
  },
};

test('A-17/A-21: evidence is counted; reason and outcome are in Norwegian', async ({ page }) => {
  const errors = watchErrors(page);
  await mockApi(page, {
    as: 'superAdmin',
    routes: {
      'GET /api/admin/disputes': () => ({
        success: true,
        data: { disputes: [dispute] },
        pagination: { total: 1, page: 1, limit: 20, totalPages: 1 },
      }),
      'GET /api/admin/disputes/summary': () => ({
        success: true,
        data: { open: 0, under_review: 0, evidence_submitted: 2, resolved: 1, unassigned: 2 },
      }),
      'GET /api/admin/disputes/d1': () => ({ success: true, data: { dispute } }),
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/dashboard/disputes');
  await expect(page.getByText('Bevis innlevert').first()).toBeVisible();
  await expect(page.getByText('Jobben er ikke fullført').first()).toBeVisible();
  await expect(page.getByText('work not completed')).toHaveCount(0);
  await shot(page, 'scan3-a17-disputes-summary');

  await page.goto('/dashboard/disputes/d1');
  await expect(page.getByText('Full refusjon til oppdragsgiveren').first()).toBeVisible();
  await expect(page.getByText('full refund to customer')).toHaveCount(0);
  await expect(page.getByText('work not completed')).toHaveCount(0);
  await shot(page, 'scan3-a21-dispute-labels');
  expect(errors).toEqual([]);
});

test('A-18: a reopened job report shows the earlier decision', async ({ page }) => {
  const report = {
    _id: RID,
    serviceId: { _id: 's1', title: 'Male terrasse', price: 2400, status: 'open', images: [] },
    reportedBy: { _id: 'u5', name: 'Kari Berg', email: 'kari@example.test' },
    reportedUser: { _id: 'u6', name: 'Svein', email: 'svein@example.test' },
    reportType: 'spam',
    description: 'Samme annonse fem ganger.',
    status: 'under_review',
    createdAt: '2026-11-08T09:00:00.000Z',
    updatedAt: '2026-11-09T09:00:00.000Z',
    history: [
      {
        status: 'resolved',
        note: 'Annonsen er fjernet.',
        by: { _id: 'a1', name: 'Admin' },
        at: '2026-11-08T12:00:00.000Z',
      },
      {
        status: 'under_review',
        note: 'Ny info fra melder',
        by: { _id: 'a1', name: 'Admin' },
        at: '2026-11-09T09:00:00.000Z',
      },
    ],
  };
  await mockApi(page, {
    as: 'superAdmin',
    routes: {
      [`GET /api/admin/job-reports/${RID}`]: () => ({
        success: true,
        data: { report, related: [], reportedUserReports: 0 },
      }),
    },
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`/dashboard/job-reports/${RID}`);
  const history = page.getByTestId('job-report-history');
  await expect(history).toContainText('Annonsen er fjernet.');
  await expect(history).toContainText('Ny info fra melder');
  await shot(page, 'scan3-a18-job-report-history');
});
