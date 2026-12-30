import { test } from '@playwright/test';
import { expect, mockApi } from './helpers/app.js';

const campaignId = '64c000000000000000000099';
const bannerText = 'Legg ut et oppdrag i desember og bli med i trekningen av 10 × 1 500 kr!';

const competition = {
  id: campaignId,
  kind: 'monthlyCompetition',
  name: 'Månedskonkurranse desember 2026',
  startDate: '2026-12-01T00:00:00.000Z',
  endDate: '2026-12-31T23:59:59.999Z',
  bannerText,
  bannerCtaLabel: 'Legg ut oppdrag',
  bannerCtaUrl: '/Publish-job',
  popupVersionA: bannerText,
  popupVersionB: bannerText,
  popupCtaLabel: 'Legg ut oppdrag',
  popupCtaUrl: '/Publish-job',
  popupDelayMs: 0,
  popupCooldownMs: 60000,
  termsLabel: 'Konkurranseregler',
  termsUrl: `/konkurranseregler?campaignId=${campaignId}`,
  popupOncePerVisitor: true,
};

test('shows the competition popup once per visitor and links its published rules', async ({
  page,
}) => {
  test.setTimeout(60000);
  const { calls } = await mockApi(page, {
    routes: {
      'GET /api/campaigns/public': () => ({
        success: true,
        data: {
          campaign: competition,
          assignment: { variant: 'A', token: 'signed-test-assignment' },
        },
      }),
      'GET /api/campaigns/terms': () => ({
        success: true,
        data: {
          name: competition.name,
          disclaimer: 'Endelige konkurranseregler.',
          kind: 'monthlyCompetition',
        },
      }),
    },
  });

  await page.goto('/');
  await expect(page.getByText(bannerText).first()).toBeVisible();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByRole('button', { name: 'Lukk kampanjevindu' }).click();
  await page.reload();
  await expect(page.getByText(bannerText).first()).toBeVisible();
  await page.waitForTimeout(100);
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.getByRole('link', { name: 'Konkurranseregler' }).first().click();
  await expect
    .poll(
      () =>
        calls.some(
          (call) => call.pathname === '/api/campaigns/terms' && call.search.includes(campaignId)
        ),
      { timeout: 10000 }
    )
    .toBe(true);
  await expect(page.getByRole('heading', { name: 'Konkurranseregler' })).toBeVisible();
  await expect(page.getByText('Endelige konkurranseregler.')).toBeVisible();
});
