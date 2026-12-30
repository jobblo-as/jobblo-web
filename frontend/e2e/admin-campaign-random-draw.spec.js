import { randomInt } from 'node:crypto';
import { test } from '@playwright/test';
import { expect, mockApi, shot } from './helpers/app.js';

const campaignId = '64c000000000000000000099';
const month = '2026-11';
const campaign = {
  _id: campaignId,
  kind: 'monthlyCompetition',
  competitionMonth: month,
  rulesApproved: true,
  popupOncePerVisitor: true,
  name: 'E2E simulert trekning november 2026',
  enabled: true,
  startDate: '2026-11-01T00:00:00.000Z',
  endDate: '2026-11-30T23:59:59.999Z',
  bannerText: 'E2E testkampanje, ingen ekte trekning.',
  bannerCtaLabel: 'Legg ut oppdrag',
  bannerCtaUrl: '/Publish-job',
  popupVersionA: 'E2E testkampanje.',
  popupVersionB: 'E2E testkampanje.',
  popupCtaLabel: 'Legg ut oppdrag',
  popupCtaUrl: '/Publish-job',
  popupDelayMs: 2500,
  popupCooldownMs: 86400000,
  termsLabel: 'Konkurranseregler',
  termsUrl: '/konkurranseregler',
  disclaimer: 'E2E testdata. Ingen ekte trekning er gjennomført.',
};

const entries = Array.from({ length: 14 }, (_, index) => ({
  userId: `e2e-user-${index + 1}`,
  name: `E2E Deltaker ${index + 1}`,
  email: `e2e-user-${index + 1}@example.test`,
  jobCount: 1,
  activeJobCount: index === 13 ? 0 : 1,
  bankIdVerified: index !== 12,
  eligible: index < 12,
  exclusionReason: index === 12 ? 'bankid_required' : index === 13 ? 'no_active_job' : null,
  firstJobAt: '2026-11-15T10:00:00.000Z',
}));
const eligibleEntries = entries.filter((entry) => entry.eligible);

test('runs a simulated monthly draw and displays ten random winners', async ({ page }) => {
  let draw = null;
  const competitionData = ({ url }) => {
    const search = (url.searchParams.get('search') || '').toLocaleLowerCase('nb-NO');
    const status = url.searchParams.get('status') || 'all';
    const filteredEntries = entries.filter((entry) => {
      const matchesSearch =
        !search ||
        entry.name.toLocaleLowerCase('nb-NO').includes(search) ||
        entry.email.toLocaleLowerCase('nb-NO').includes(search);
      const matchesStatus =
        status === 'all' ||
        (status === 'eligible' && entry.eligible) ||
        (status === 'ineligible' && !entry.eligible);
      return matchesSearch && matchesStatus;
    });

    return {
      success: true,
      data: {
        month,
        campaign: { _id: campaignId, enabled: true, rulesApproved: true, canDraw: true },
        entries: filteredEntries,
        total: entries.length,
        eligibleCount: eligibleEntries.length,
        filteredTotal: filteredEntries.length,
        page: 1,
        limit: 25,
        draw,
      },
    };
  };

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
      [`GET /api/admin/competitions/${month}/entries`]: competitionData,
      [`POST /api/admin/competitions/${month}/draw`]: () => {
        const shuffled = [...eligibleEntries];
        for (let index = shuffled.length - 1; index > 0; index -= 1) {
          const swapIndex = randomInt(index + 1);
          [shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]];
        }

        draw = {
          drawnBy: {
            _id: 'e2e-admin',
            name: 'E2E Admin',
            email: 'e2e-admin@example.test',
          },
          drawnAt: '2026-12-01T12:00:00.000Z',
          entryCount: entries.length,
          eligibleCount: eligibleEntries.length,
          prizeNok: 1500,
          candidateHash: 'e'.repeat(64),
          winners: shuffled.slice(0, 10).map((entry) => ({
            userId: { _id: entry.userId, name: entry.name, email: entry.email },
            serviceId: { _id: `job-${entry.userId}`, title: `E2E oppdrag ${entry.name}` },
          })),
        };
        return { success: true, data: { draw } };
      },
    },
  });

  await page.goto('/dashboard/campaigns');
  await page.getByRole('button', { name: campaign.name, exact: true }).click();
  await page.getByRole('link', { name: 'Åpne konkurranseoversikten' }).click();
  await expect(page).toHaveURL(`/dashboard/campaigns/competition/${month}`);
  await expect(page.getByRole('heading', { name: `Konkurransebidrag ${month}` })).toBeVisible();
  await expect(page.getByText('Slik fungerer oversikten')).toBeVisible();
  await expect(page.getByText('Trekningen er klar')).toBeVisible();
  await expect(page.getByRole('row')).toHaveCount(15);
  await page.getByPlaceholder('Søk på navn eller e-post').fill('E2E Deltaker 14');
  await expect(page.getByRole('row')).toHaveCount(2);
  await expect(page.getByText('Viser 1-1 av 1 deltakere')).toBeVisible();
  await page.getByRole('button', { name: 'Tøm søk' }).click();
  await expect(page.getByRole('row')).toHaveCount(15);
  await page.getByRole('combobox', { name: 'Alle deltakere' }).click();
  await page.getByRole('option', { name: 'Ikke kvalifiserte', exact: true }).click();
  await expect(page.getByRole('row')).toHaveCount(3);
  await page.getByRole('combobox', { name: 'Alle deltakere' }).click();
  await page.getByRole('option', { name: 'Kvalifiserte', exact: true }).click();
  await expect(page.getByRole('row')).toHaveCount(13);
  await page.getByRole('combobox', { name: 'Alle deltakere' }).click();
  await page.getByRole('option', { name: 'Alle deltakere', exact: true }).click();
  await expect(page.getByRole('row')).toHaveCount(15);
  await page.getByRole('button', { name: 'Kjør trekning' }).click();
  await expect(page.getByText(/velger 10 vinnere tilfeldig blant 12 kvalifiserte/i)).toBeVisible();
  await page.getByRole('button', { name: 'Trekk vinnere' }).click();

  await expect(page.getByText('Vinnere', { exact: true })).toBeVisible();
  await expect(page.getByText('E2E Admin (e2e-admin@example.test)')).toBeVisible();
  await expect(page.getByText('1 500 kr per vinner')).toBeVisible();
  const winnerItems = page
    .locator('[data-slot="card"]')
    .filter({ hasText: 'SHA-256 kandidatgrunnlag' })
    .locator('ol li');
  await expect(winnerItems).toHaveCount(10);
  const winnerTexts = await winnerItems.allTextContents();
  expect(new Set(winnerTexts).size).toBe(10);
  expect(winnerTexts.every((text) => text.includes('E2E Deltaker'))).toBe(true);
  await expect(page.getByRole('button', { name: 'Kjør trekning' })).toHaveCount(0);
  await expect(page.getByText('Trekningen er gjennomført og loggført.')).toBeHidden();
  await shot(page, 'admin-campaign-random-draw-simulated');
});
