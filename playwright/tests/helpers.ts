import { expect, type Page } from '@playwright/test';

/** Open the app and wait for the recommendation and the heatmap frames. */
export async function boot(page: Page, query = '') {
  await page.goto('/' + query);
  // On phones a deep-linked checkpoint shows the inspector in place of the decision sheet.
  await expect(page.getByTestId('route-name').or(page.getByTestId('inspector')).first()).toBeVisible();
  await page.waitForFunction(() => window.__perf?.framesMs > 0);
}

declare global {
  interface Window {
    __perf: { framesMs: number; bootMs: number; firstFieldMs: number; warmMs: number; warmWallMs: number; swap: number[]; loadEditMs: number };
  }
}
