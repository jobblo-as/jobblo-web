import { test } from '@playwright/test';
import { expect, mockApi } from './helpers/app.js';

test('the removed calculator URL stays unavailable', async ({ page }) => {
  await mockApi(page, {});
  await page.goto('/oppussingskalkulator');
  await expect(page.getByRole('heading', { name: 'Siden finnes ikke' })).toBeVisible();
});
