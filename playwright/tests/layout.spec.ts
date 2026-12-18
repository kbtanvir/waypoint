import { expect, test, type Page } from '@playwright/test';

/**
 * Layout with the scrollbars a desktop browser draws: headless Chrome hides them, and a scrollbar
 * takes width from the panel. The replies are the backend's own, with only the state under test set.
 */
const base = { args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] };
test.use({ launchOptions: { ...base, ignoreDefaultArgs: ['--hide-scrollbars'] } });

/** Every route shows this pill, and the one marked Best has the longest name. */
async function withPill(page: Page, pill: string) {
  await page.route('**/api/trips', async (route) => {
    const res = await route.fetch();
    const json = await res.json();
    for (const r of json.routes) {
      r.brief.state = pill === 'moderate' ? 'go' : pill;
      for (const c of r.checkpoints) c.risk.level = pill === 'moderate' ? 1 : pill === 'go' ? 0 : c.risk.level;
    }
    json.routes[json.recommendation.selected].name = 'Northern';
    await route.fulfill({ response: res, json });
  });
}

const PILLS = { go: 'Low risk', moderate: 'Moderate risk', caution: 'Caution', stop: 'No travel' };

async function cardsFit(page: Page) {
  for (const [state, words] of Object.entries(PILLS)) {
    await withPill(page, state);
    await page.goto('/');
    await expect(page.locator('.rcard .st').first()).toHaveText(words);
    const m = await page.locator('#decide').evaluate((root) => ({
      client: root.clientWidth,
      scroll: root.scrollWidth,
      rows: [...root.querySelectorAll('.rcard')].map((c) => {
        const box = (s: string) => c.querySelector(s)!.getBoundingClientRect();
        return { card: c.getBoundingClientRect().right, name: box('.rleft').right, st: box('.st').left, details: box('.details').right, oneLine: Math.abs(box('.rleft').top + box('.rleft').height / 2 - box('.st').top - box('.st').height / 2) < 6 };
      }),
    }));
    expect(m.scroll, `${state}: no sideways scroll`).toBe(m.client);
    for (const r of m.rows) {
      expect(r.details, `${state}: Details inside the card`).toBeLessThanOrEqual(r.card);
      expect(r.name, `${state}: the name clears the pill`).toBeLessThanOrEqual(r.st);
      expect(r.oneLine, `${state}: one line`).toBe(true);
    }
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  }
}

test('every name, Best and pill fits the route card', async ({ page }) => {
  await page.setViewportSize({ width: 1372, height: 871 });
  await cardsFit(page);
});

test('@phone every name, Best and pill fits the route card, down to a 360 px phone', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await cardsFit(page);
});

async function errorClearOf(page: Page, blocks: string[]) {
  await page.goto('/');
  await expect(page.getByTestId('route-name')).toBeVisible();
  await page.locator('[data-details="0"]').click();
  await expect(page.locator('.drawer h2')).toBeVisible();
  await page.route('**/api/trips', (route) => route.fulfill({
    status: 503, json: { detail: "The routing service isn't answering. Try again in a minute." },
  }));
  // The numbers cover the form on a phone, so the failing edit is made from the numbers themselves.
  await page.locator('.spacing .seggroup button:not([aria-pressed="true"])').first().click();
  const alert = page.getByRole('alert');
  await expect(alert).toContainText("The routing service isn't answering. Try again in a minute. Still showing your last plan");
  const a = (await alert.boundingBox())!;
  const view = page.viewportSize()!;
  expect(a.x).toBeGreaterThanOrEqual(0);
  expect(a.x + a.width).toBeLessThanOrEqual(view.width);
  expect(a.y + a.height).toBeLessThanOrEqual(view.height);
  for (const sel of blocks) {
    const b = (await page.locator(sel).first().boundingBox())!;
    const apart = a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
    expect(apart, `the error is clear of ${sel}`).toBe(true);
  }
}

for (const [width, height, blocks] of [[1372, 871, ['#decide', '.drawer']], [1024, 768, ['#decide', '.drawer h2']], [800, 700, ['#decide', '.drawer h2']]] as [number, number, string[]][]) {
  test(`an error stays clear of the route panel and the open numbers (${width} px)`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await errorClearOf(page, blocks);
    await page.screenshot({ path: test.info().outputPath('error.png') });
  });
}

test('@phone an error stays clear of the open numbers’ title', async ({ page }) => {
  await errorClearOf(page, ['.drawer h2']);
  await page.screenshot({ path: test.info().outputPath('error.png') });
});
