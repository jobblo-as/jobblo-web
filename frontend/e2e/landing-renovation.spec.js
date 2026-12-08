import { test } from '@playwright/test';
import { expect, mockApi, shot, watchErrors } from './helpers/app.js';

/** The renovation planner on the landing page: a hero shortcut and section "04 — Oppussing". */
test.describe.configure({ timeout: 120_000 });

test('landing: the planner section and the hero shortcut open the calculator', async ({ page }) => {
  const errors = watchErrors(page);
  await mockApi(page, {});
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');

  // From the first screen, without scrolling.
  const hero = page.getByTestId('hero-renovation');
  await expect(hero).toBeVisible();
  await expect(hero).toBeInViewport();
  await expect(hero).toContainText('Skal du pusse opp? Beregn prisen');
  await shot(page, 'landing-hero-renovation');

  const section = page.getByTestId('landing-renovation');
  await section.scrollIntoViewIfNeeded();
  await expect(section.getByText('04 — Oppussing')).toBeVisible();
  await expect(section.getByRole('heading', { name: /Hva koster oppussingen/ })).toBeVisible();
  await expect(section.getByRole('listitem')).toHaveCount(4); // three steps and the note
  await shot(page, 'landing-renovation-section');

  await section.getByRole('button', { name: /Prøv oppussingskalkulatoren/ }).click();
  await expect(page).toHaveURL(/\/oppussingskalkulator$/);

  await page.goto('/');
  await page.getByTestId('hero-renovation').click();
  await expect(page).toHaveURL(/\/oppussingskalkulator$/);
  expect(errors).toEqual([]);
});

test('landing on a phone: both entries fit without sideways scroll', async ({ page }) => {
  await mockApi(page, {});
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.getByTestId('hero-renovation')).toBeVisible();
  await shot(page, 'landing-hero-renovation-mobile');
  const section = page.getByTestId('landing-renovation');
  await section.scrollIntoViewIfNeeded();
  await expect(section.getByRole('button', { name: /Prøv oppussingskalkulatoren/ })).toBeVisible();
  await shot(page, 'landing-renovation-section-mobile');
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(overflow).toBeLessThanOrEqual(0);
});
