import { expect, test } from '@playwright/test';
import { boot } from './helpers';

test('boot: the recommended route and its state are the first thing on screen', async ({ page }) => {
  await boot(page);
  await expect(page.getByTestId('status')).toHaveText('Recommended route');
  await expect(page.getByTestId('route-name')).toHaveText('Direct');
  await expect(page.getByTestId('drive-state')).toHaveText('CAUTION');
  await expect(page.getByTestId('reason')).toHaveText('Avoids the 53 mph gusts on the Northern route (lakeshore).');
  await expect(page.getByRole('button', { name: /Northern · 18 min faster · ⛔/ })).toBeVisible();
  await expect(page.locator('.maplibregl-canvas')).toBeVisible();
});

test('a 45,000 lb load turns the Direct squall Severe, so Southern wins', async ({ page }) => {
  await boot(page);
  await page.getByLabel('Load weight (lb)').fill('45000');
  await expect(page.getByTestId('route-name')).toHaveText('Southern');
  await expect(page.getByTestId('status')).toHaveText('Recommended route');
  await expect(page.getByTestId('reason')).toHaveText(/^Avoids the 53 mph gusts on the Northern route/);
});

test('departing into the cold front: no safe route', async ({ page }) => {
  await boot(page, '?dep=22');
  await expect(page.getByTestId('status')).toHaveText('No safe route right now');
  await expect(page.getByTestId('drive-state')).toHaveText("DON'T GO");
  await expect(page.getByTestId('reason')).toHaveText(/Every route crosses No Travel weather/);
});

test('selecting another route explains what it loses on, and comes back', async ({ page }) => {
  await boot(page);
  await page.getByRole('button', { name: /Southern · 18 min slower/ }).click();
  await expect(page.getByTestId('status')).toHaveText('Alternative route');
  await expect(page.getByTestId('reason')).toHaveText('More high-risk miles than Direct (100 vs 50).');
  await page.getByRole('button', { name: '← Recommended' }).click();
  await expect(page.getByTestId('route-name')).toHaveText('Direct');
});

test('deep links open the drawer with the numbers and the rules', async ({ page }) => {
  await boot(page, '?drawer&rules&spacing=10');
  const drawer = page.getByTestId('drawer');
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole('heading', { name: 'Why this route' })).toBeVisible();
  await expect(drawer.getByText("Take the Direct route. It's your safest way to Detroit, MI.")).toBeVisible();
  await expect(drawer.getByText('Route 02: 0 severe mi on both; ties broken on high miles (50 mi vs 100 mi on Route 03).')).toBeVisible();
  await expect(drawer.getByText('Each band includes its lower bound', { exact: false })).toBeVisible();
  await expect(drawer.getByRole('button', { name: '10 mi' })).toHaveAttribute('aria-pressed', 'true');
  await expect(drawer.locator('.seg[data-route="0"]')).toHaveCount(27);
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
});

test('deep links select a route and inspect a checkpoint', async ({ page }) => {
  await boot(page, '?cp=2.6&layer=rain&mm');
  const inspector = page.getByTestId('inspector');
  await expect(inspector).toContainText('ROUTE 02 · CHECKPOINT 6 OF 12 · MILES 125–150');
  await expect(inspector).toContainText('forecast valid');
  await expect(page.getByRole('button', { name: '☂ Rain' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'mm/hr' })).toHaveAttribute('aria-pressed', 'true');
});

test('the slider moves through 48 hours without a single network request', async ({ page }) => {
  await boot(page);
  // Start counting once boot traffic (basemap tiles, fonts) has settled.
  await page.waitForLoadState('networkidle');
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  const slider = page.getByLabel('Forecast hour after departure');
  await slider.focus();
  for (let i = 0; i < 48; i++) await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('clock')).toContainText('+48 h');
  for (const layer of ['☂ Rain', '❄ Snow', '◆ Risk']) {
    await page.getByRole('button', { name: layer }).click();
    await slider.focus();
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowLeft');
  }
  await expect(page.getByTestId('clock')).toContainText('+30 h');
  expect(requests).toEqual([]);
});

test('@phone the decision card is a bottom sheet under a full-screen map', async ({ page }) => {
  await boot(page);
  const vh = page.viewportSize()!.height;
  const card = await page.locator('#decide').boundingBox();
  const map = await page.locator('.maplibregl-canvas').boundingBox();
  expect(card!.y).toBeGreaterThan(vh * 0.4);
  expect(map!.width).toBe(page.viewportSize()!.width);
  await expect(page.getByRole('button', { name: /Chicago, IL → Detroit, MI/ })).toBeVisible();
  await expect(page.getByLabel('Load weight (lb)')).toBeHidden();
  await page.getByRole('button', { name: /Chicago, IL → Detroit, MI/ }).click();
  await expect(page.getByLabel('Load weight (lb)')).toBeVisible();
  await expect(page.getByTestId('drive-state')).toHaveText('CAUTION');
});
