import { test } from '@playwright/test';
import { expect, mockApi, shot } from './helpers/app.js';

const campaignId = '64c000000000000000000098';
const campaign = {
  _id: campaignId,
  kind: 'monthlyCompetition',
  competitionMonth: '2026-12',
  rulesApproved: false,
  popupOncePerVisitor: true,
  name: 'Månedskonkurranse desember 2026',
  enabled: false,
  startDate: '2026-12-01T00:00:00.000Z',
  endDate: '2026-12-31T23:59:59.999Z',
  bannerText: 'Legg ut et oppdrag i desember og bli med i trekningen av 10 × 1 500 kr!',
  bannerCtaLabel: 'Legg ut oppdrag',
  bannerCtaUrl: '/Publish-job',
  popupVersionA: 'Legg ut et oppdrag i desember og bli med i trekningen av 10 × 1 500 kr!',
  popupVersionB: 'Legg ut et oppdrag i desember og bli med i trekningen av 10 × 1 500 kr!',
  popupCtaLabel: 'Legg ut oppdrag',
  popupCtaUrl: '/Publish-job',
  popupDelayMs: 2500,
  popupCooldownMs: 86400000,
  termsLabel: 'Konkurranseregler',
  termsUrl: '/konkurranseregler',
  disclaimer: 'Testvilkår.',
};

test('opens campaign details from its title and accepts an eight-hour popup cooldown', async ({
  page,
}) => {
  await mockApi(page, {
    as: 'superAdmin',
    routes: {
      'GET /api/admin/campaigns': () => ({
        success: true,
        data: { campaigns: [campaign] },
      }),
      'GET /api/admin/campaigns/defaults': () => ({
        success: true,
        data: { defaults: campaign, monthlyCompetition: campaign },
      }),
      [`GET /api/admin/campaigns/${campaignId}/analytics`]: () => ({
        success: true,
        data: {
          analytics: {
            total: { impressions: 0, clicks: 0, closes: 0, ctr: 0 },
            variants: {
              A: { impressions: 0, clicks: 0, closes: 0, ctr: 0 },
              B: { impressions: 0, clicks: 0, closes: 0, ctr: 0 },
            },
          },
        },
      }),
      'GET /api/admin/competitions/2026-12/entries': () => ({
        success: true,
        data: {
          month: '2026-12',
          campaign: { _id: campaignId, enabled: false, rulesApproved: false, canDraw: false },
          entries: [],
          total: 0,
          eligibleCount: 0,
          page: 1,
          limit: 25,
          draw: null,
        },
      }),
    },
  });

  await page.goto('/dashboard/campaigns');
  await expect(page.getByRole('heading', { name: 'Kampanjer' })).toBeVisible();
  await page.getByRole('button', { name: campaign.name, exact: true }).click();
  await expect(page.getByRole('heading', { name: campaign.name })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Kampanje' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Banner' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Popup' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Vilkår' })).toBeVisible();
  await expect(page.locator('section[aria-labelledby^="campaign-details"] h2')).toHaveText([
    'Kampanje',
    'Banner',
    'Popup',
    'Vilkår',
  ]);
  await expect(page.getByText(campaign.bannerText).first()).toBeVisible();
  await expect(page.getByText(campaign.disclaimer)).toBeVisible();
  await shot(page, 'admin-campaign-details');
  await page.getByRole('button', { name: 'Rediger kampanje' }).click();
  await page.getByRole('tab', { name: 'Popup' }).click();

  const cooldown = page.getByLabel('Pause etter lukking (timer)');
  await cooldown.fill('08');
  await expect(cooldown).toHaveValue('08');
  expect(await cooldown.evaluate((input) => input.checkValidity())).toBe(true);
  await shot(page, 'admin-campaign-cooldown-eight-hours');
});
