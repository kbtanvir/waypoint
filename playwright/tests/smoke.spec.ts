import { expect, test, type Page } from '@playwright/test';
import { boot } from './helpers';

test('boot: the recommended route and its state are the first thing on screen', async ({ page }) => {
  await boot(page);
  await expect(page.getByTestId('route-name')).toHaveText('Direct');
  await expect(page.locator('.rcard.on .best')).toHaveText('★ Best');
  await expect(page.getByTestId('drive-state')).toHaveText('Caution');
  // No reason or Watch line: the pills and the card's weather line already say it.
  await expect(page.getByTestId('reason')).toHaveCount(0);
  await expect(page.locator('.rcard.on .watch')).toHaveCount(0);
  // Its weather is in the drive below, so its card leaves it out; the others keep theirs.
  await expect(page.locator('.rcard.on .what')).toHaveCount(0);
  await expect(page.locator('.rcard:not(.on) .what')).toHaveCount(2);
  await expect(page.getByTestId('drive').locator('li span').filter({ hasText: /^mi \d+–\d+ · / }).first()).toBeVisible();
  // Leaving Chicago at 08:00 CT, the browser in Tokyo: arrival is Detroit's local time.
  await expect(page.getByText('Arrive 13:28 ET')).toBeVisible();
  await expect(page.getByLabel(/^Leaving \(CT/)).toHaveValue(/T08:00$/);
  await expect(page.getByTestId('clock')).toHaveText(/^08:00 CT · \+0 h$/);
  await expect(page.getByTestId('demo-note')).toHaveText('The demo storm is a fixed Chicago to Detroit trip.');
  await expect(page.getByTestId('sources')).toHaveText('Simulated weather · Demo routes · ');
  await expect(page.getByTestId('legend-title')).toContainText('Wind (mph)');
  await expect(page.getByRole('button', { name: /Northern · 18 min faster · ⛔/ })).toBeVisible();
  await expect(page.locator('.maplibregl-canvas')).toBeVisible();
});

test('with live providers the demo notes are gone', async ({ page }) => {
  // The live providers need a key, so relabel the demo plan as live on its way to the page.
  await page.route('**/api/trips', async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    body.meta = { ...body.meta, routing: 'live', weather: 'live' };
    await route.fulfill({ response: res, json: body });
  });
  await boot(page);
  await expect(page.getByTestId('sources')).toHaveText('Forecast: Open-Meteo · Routing: openrouteservice · ');
  await expect(page.getByText(/Demo data/)).toHaveCount(0);
});

test('a 45,000 lb load turns the Direct squall Severe, so Southern wins', async ({ page }) => {
  await boot(page);
  await page.getByLabel('Load weight (lb)').fill('45000');
  await expect(page.getByTestId('route-name')).toHaveText('Southern');
  await expect(page.locator('.rcard.on .best')).toHaveText('★ Best');
  await expect(page.getByTestId('reason')).toHaveCount(0);
});

test('departing into the cold front: no safe route', async ({ page }) => {
  await boot(page, '?dep=22');
  await expect(page.getByTestId('drive-state')).toHaveText('No travel');
  await expect(page.locator('#decide .best')).toHaveCount(0);
  await expect(page.locator('#decide .rcard .st')).toHaveText(['No travel', 'No travel', 'No travel']);
  await expect(page.getByTestId('no-safe')).toHaveText("No route is safe while you'd be on it. Wait for it to pass, or lighten the load.");
});

test('selecting another route on the map moves the selection, and its card comes back', async ({ page }) => {
  await boot(page);
  await page.getByRole('button', { name: /Southern · 18 min slower/ }).click();
  await expect(page.getByRole('radio', { name: 'Southern' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('route-name')).toHaveText('Southern');
  await expect(page.getByTestId('reason')).toHaveCount(0);
  await expect(page.locator('.rcard.on .best')).toHaveCount(0);
  await page.getByRole('radio', { name: 'Direct' }).click();
  await expect(page.getByTestId('route-name')).toHaveText('Direct');
});

test('clicking a card selects its route, on the map too', async ({ page }) => {
  await boot(page);
  await expect(page.locator('.tag', { hasText: 'Southern' })).toHaveCount(1);
  await page.locator('.rcard[data-route="2"]').click({ position: { x: 40, y: 40 } });
  await expect(page.getByRole('radio', { name: 'Southern' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('radio', { name: 'Direct' })).toHaveAttribute('aria-checked', 'false');
  await expect(page.locator('.rcard.on')).toHaveAttribute('data-route', '2');
  // The map follows: Southern is the drawn route now, so its tag is gone and Direct has one.
  await expect(page.locator('.tag', { hasText: 'Southern' })).toHaveCount(0);
  await expect(page.locator('.tag', { hasText: 'Direct' })).toHaveCount(1);
  await expect(page.getByTestId('drive')).toContainText('Arrive in Detroit, MI');
  await expect(page.locator('.micro', { hasText: 'Your drive on Southern' })).toBeVisible();
});

test('the route cards are a radio group: arrow keys move the selection', async ({ page }) => {
  await boot(page);
  await expect(page.getByRole('radiogroup', { name: 'Routes' })).toBeVisible();
  const direct = page.getByRole('radio', { name: 'Direct' });
  await direct.focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('radio', { name: 'Southern' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('radio', { name: 'Southern' })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect(page.getByRole('radio', { name: 'Northern' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('route-name')).toHaveText('Northern');
  await page.keyboard.press('End');
  await expect(page.getByRole('radio', { name: 'Southern' })).toBeFocused();
  // Only the checked radio is in the tab order.
  await expect(page.locator('.rpick[tabindex="0"]')).toHaveCount(1);
});

test('Details opens the full-height numbers for that route, and Esc returns to it', async ({ page }) => {
  await boot(page);
  const details = page.locator('[data-details="2"]');
  await expect(details).toHaveText('Details');
  await details.click();
  const drawer = page.getByTestId('drawer');
  await expect(drawer.getByRole('heading', { name: 'All the numbers' })).toBeVisible();
  await expect(details).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('radio', { name: 'Southern' })).toHaveAttribute('aria-checked', 'true');
  await expect(drawer.locator('.rrow.selected')).toContainText('Southern');
  await expect(drawer.locator('.mvals .decider')).toHaveCount(2);
  const stage = (await page.locator('.stage').boundingBox())!, d = (await drawer.boundingBox())!;
  expect(Math.abs(d.y - stage.y)).toBeLessThan(1);
  expect(Math.abs(d.height - stage.height)).toBeLessThan(1);
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await expect(details).toBeFocused();
  await expect(details).toHaveAttribute('aria-expanded', 'false');
});

test('no separate "Recommended" button or details link: the cards carry it', async ({ page }) => {
  await boot(page, '?route=3');
  await expect(page.getByRole('button', { name: /Recommended/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Why this route/ })).toHaveCount(0);
  await expect(page.getByTestId('route-card')).toHaveCount(3);
  await expect(page.getByRole('button', { name: /^Details: all the numbers for / })).toHaveCount(3);
  await expect(page.getByRole('button', { name: 'Start this route' })).toHaveCount(1);
});

test('deep links open the drawer with the numbers and the rules', async ({ page }) => {
  await boot(page, '?drawer&rules&spacing=10');
  const drawer = page.getByTestId('drawer');
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole('heading', { name: 'All the numbers' })).toBeVisible();
  await expect(page.getByTestId('route-name')).toHaveText('Direct');
  await expect(page.locator('.rcard.on .best')).toHaveText('★ Best');
  await expect(drawer.getByText('Route 02: 0 severe mi on both; ties broken on high miles (50 mi vs 100 mi on Route 03).')).toBeVisible();
  await expect(drawer.getByText('Each band includes its lower bound', { exact: false })).toBeVisible();
  await expect(drawer.getByRole('button', { name: '10 mi' })).toHaveAttribute('aria-pressed', 'true');
  await expect(drawer.locator('.seg[data-route="0"]')).toHaveCount(27);
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
});

for (const size of [{ width: 1440, height: 900 }, { width: 1024, height: 768 }]) {
  test(`with the drawer open the inspector docks inside it and covers none of it (${size.width}×${size.height})`, async ({ page }) => {
    await page.setViewportSize(size);
    await boot(page, '?drawer&rules&cp=2.6');
    const drawer = page.getByTestId('drawer'), inspector = page.getByTestId('inspector');
    await expect(drawer).toBeVisible();
    await expect(inspector).toContainText('CHECKPOINT 6 OF 12');
    const d = (await drawer.boundingBox())!, i = (await inspector.boundingBox())!;
    const content = (await drawer.locator('.dscroll').boundingBox())!;
    // Docked: inside the drawer, and below its content pane, never over it.
    expect(i.x).toBeGreaterThanOrEqual(d.x - 1);
    expect(i.x + i.width).toBeLessThanOrEqual(d.x + d.width + 1);
    expect(i.y + i.height).toBeLessThanOrEqual(d.y + d.height + 1);
    expect(i.y).toBeGreaterThanOrEqual(content.y + content.height - 1);
    expect(content.height).toBeGreaterThan(d.height * 0.45);
    // Esc closes the inspector first, then the drawer.
    await page.keyboard.press('Escape');
    await expect(inspector).toBeHidden();
    await expect(drawer).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
  });
}

test('deep links select a route and inspect a checkpoint', async ({ page }) => {
  await boot(page, '?cp=2.6&layer=rain&mm');
  const inspector = page.getByTestId('inspector');
  await expect(inspector).toContainText('ROUTE 02 · CHECKPOINT 6 OF 12 · MILES 125–150');
  await expect(inspector).toContainText('forecast valid');
  await expect(page.getByRole('button', { name: 'Rain layer' })).toHaveAttribute('aria-pressed', 'true');
  // The legend is one slim row; its bands, and the units toggle, are one tap away.
  await expect(page.getByTestId('legend-title')).toHaveText('Rain (mm/hr)');
  await expect(page.getByRole('button', { name: 'mm/hr', exact: true })).toBeHidden();
  await page.getByTestId('legend-title').click();
  await expect(page.getByRole('button', { name: 'mm/hr', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('>25.4')).toBeVisible();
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
  for (const layer of ['Rain layer', 'Snow layer', 'Risk layer']) {
    await page.getByRole('button', { name: layer }).click();
    await slider.focus();
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowLeft');
  }
  await expect(page.getByTestId('clock')).toContainText('+30 h');
  expect(requests).toEqual([]);
});

test('@phone the route panel is a bottom sheet under a full-screen map', async ({ page }) => {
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
  await expect(page.getByTestId('drive-state')).toHaveText('Caution');
});

test('@phone the sheet collapses to a one-line peek and the map takes the space', async ({ page }) => {
  await boot(page);
  const label = page.locator('.city', { hasText: 'Chicago, IL' });
  const before = (await label.boundingBox())!;
  const sheet = (await page.locator('#decide').boundingBox())!;

  const handle = page.getByRole('button', { name: 'Collapse the recommendation to one line' });
  await expect(handle).toHaveAttribute('aria-expanded', 'true');
  await handle.click();
  const peek = page.getByTestId('peek');
  await expect(peek).toHaveText(/^Direct\s*Caution\s*Arrive 13:28 ET$/);
  await expect(page.getByTestId('route-name')).toBeHidden();
  const peekBox = (await page.locator('#decide').boundingBox())!;
  expect(peekBox.height).toBeLessThan(sheet.height / 3);
  // The map refits to the freed space: the corridor moves down into it.
  await expect.poll(async () => (await label.boundingBox())!.y).toBeGreaterThan(before.y + 40);

  // Back with the keyboard.
  const open = page.getByRole('button', { name: 'Show the recommendation' });
  await expect(open).toHaveAttribute('aria-expanded', 'false');
  await open.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('route-name')).toHaveText('Direct');
  await expect(peek).toHaveCount(0);
});

test('@phone the route sheet fits a 390 px phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await boot(page, '?dep=6'); // the widest pills: No travel, Caution, Moderate risk
  const sheet = page.locator('#decide');
  const m = await sheet.evaluate((root) => {
    const box = (e: Element) => e.getBoundingClientRect();
    const cards = [...root.querySelectorAll('.rcard')].map((c) => {
      const top = c.querySelector('.rtop')!, st = c.querySelector('.st')!, d = c.querySelector('.details')!;
      return { card: box(c).toJSON(), top: box(top).height, st: box(st).toJSON(), d: box(d).toJSON() };
    });
    return { sheet: box(root).toJSON(), over: root.scrollWidth - root.clientWidth, cards };
  });
  expect(m.sheet.left).toBeGreaterThanOrEqual(0);
  expect(m.sheet.right).toBeLessThanOrEqual(390);
  expect(m.over).toBeLessThanOrEqual(0);
  for (const c of m.cards) {
    // One row: pill and Details side by side, the same height, a gap between, inside the card.
    expect(c.top).toBeLessThan(c.st.height * 2);
    expect(Math.abs(c.st.height - c.d.height)).toBeLessThan(1);
    expect(Math.abs(c.st.top - c.d.top)).toBeLessThan(1);
    expect(c.d.left - c.st.right).toBeGreaterThanOrEqual(6);
    expect(c.d.right).toBeLessThanOrEqual(c.card.right);
  }
  // Details answers a finger 44 px tall: its hit area reaches past the badge.
  const d = page.locator('[data-details="2"]');
  await d.scrollIntoViewIfNeeded();
  const b = (await d.boundingBox())!;
  const hits = await page.evaluate(({ x, ys }) => ys.map((y) => (document.elementFromPoint(x, y) as HTMLElement | null)?.dataset.details ?? null),
    { x: b.x + b.width / 2, ys: [b.y + b.height / 2 - 21, b.y + b.height / 2 + 21] });
  expect(hits).toEqual(['2', '2']);
  // The selected card is in view inside the sheet.
  await expect(page.locator('.rcard.on')).toBeInViewport({ ratio: 0.5 });
});

/** Every map label, tag and the truck: no two boxes may intersect. */
async function expectNoLabelOverlap(page: import('@playwright/test').Page) {
  await expect(page.locator('.city')).toHaveCount(2); // the map's own markers arrive with the style
  await page.waitForTimeout(300); // the label layout runs on the map's moveend
  const boxes = await page.locator('.city, .tag, .truck').evaluateAll((els) => els.map((e) => {
    const r = e.getBoundingClientRect();
    return { what: `${e.className.split(' ')[0]} ${e.textContent}`, x0: r.left, y0: r.top, x1: r.right, y1: r.bottom };
  }));
  const clashes: string[] = [];
  boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => {
    if (a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1) clashes.push(`${a.what} × ${b.what}`);
  }));
  expect(clashes).toEqual([]);
}

for (const query of ['', '?layer=risk&route=1&cp=1.3', '?route=3']) {
  test(`map labels, tags and the truck never overlap (${query || 'default'})`, async ({ page }) => {
    await boot(page, query);
    await expectNoLabelOverlap(page);
  });
  test(`@phone map labels, tags and the truck never overlap (${query || 'default'})`, async ({ page }) => {
    await boot(page, query);
    await expectNoLabelOverlap(page);
  });
}

/** The numbers panel: axis labels clear each other, headers stay on one line, tracks span the axis. */
async function expectTidyNumbers(page: Page) {
  const panel = page.getByTestId('drawer').locator('.numbers');
  await expect(panel.locator('.axis span').first()).toBeVisible();
  await expect(panel.locator('.axis span.end')).toHaveCount(1);
  await panel.locator('.compare').scrollIntoViewIfNeeded();
  const m = await panel.evaluate((root) => {
    const box = (e: Element) => e.getBoundingClientRect();
    const visible = (e: Element) => box(e).width > 0 && getComputedStyle(e).display !== 'none';
    const labels = [...root.querySelectorAll('.axis span')].map((e) => ({ t: e.textContent, ...box(e).toJSON() }));
    const heads = [...root.querySelectorAll('.mhead span')].filter(visible)
      .map((e) => ({ t: e.textContent, h: box(e).height, line: parseFloat(getComputedStyle(e).lineHeight) || 1.4 * parseFloat(getComputedStyle(e).fontSize) }));
    const axis = box(root.querySelector('.axis')!);
    const tracks = [...root.querySelectorAll('.track')].map((e) => [box(e).left, box(e).right]);
    const note = box(root.querySelector('.spacing > small')!), group = box(root.querySelector('.spacing .seggroup')!);
    const buttons = [...root.querySelectorAll('.spacing .seggroup button')].map((e) => [box(e).height, (e as HTMLElement).scrollWidth - (e as HTMLElement).clientWidth]);
    const cells = [...root.querySelectorAll('.mvals div')].map((e) => (e as HTMLElement).scrollWidth - (e as HTMLElement).clientWidth);
    const badges = [...root.querySelectorAll('.rbtn .badge')].map((e) => ({ t: e.textContent, h: box(e).height, fs: parseFloat(getComputedStyle(e).fontSize) }));
    return { labels, heads, axis: [axis.left, axis.right], tracks, note: note.toJSON(), group: group.toJSON(), buttons, cells, badges };
  });
  // No two axis labels touch, and all of them sit inside the axis.
  const ls = [...m.labels].sort((a, b) => a.left - b.left);
  for (let i = 1; i < ls.length; i++) expect(ls[i].left, `${ls[i - 1].t} / ${ls[i].t}`).toBeGreaterThanOrEqual(ls[i - 1].right);
  for (const l of ls) {
    expect(l.left).toBeGreaterThanOrEqual(m.axis[0] - 0.5);
    expect(l.right).toBeLessThanOrEqual(m.axis[1] + 0.5);
  }
  // Column headers (when shown) are one line each.
  for (const h of m.heads) expect(h.h, h.t!).toBeLessThan(h.line * 1.5);
  // Every track spans exactly the axis above it.
  for (const [l, r] of m.tracks) {
    expect(Math.abs(l - m.axis[0])).toBeLessThan(1.5);
    expect(Math.abs(r - m.axis[1])).toBeLessThan(1.5);
  }
  // The spacing note never squeezes the buttons: one-line buttons, no overflow, no overlap.
  for (const [h, over] of m.buttons) {
    expect(h).toBeLessThan(40);
    expect(over).toBeLessThanOrEqual(0);
  }
  const apart = m.note.right <= m.group.left || m.note.bottom <= m.group.top;
  expect(apart).toBe(true);
  // No number overflows its cell.
  for (const over of m.cells) expect(over).toBeLessThanOrEqual(0);
  // Badges ("Not recommended", "Fastest") stay on one line.
  expect(m.badges.length).toBeGreaterThan(0);
  for (const b of m.badges) expect(b.h, b.t!).toBeLessThan(b.fs * 2.2);
}

// The numbers widen the drawer to min(660 px, 48vw): these viewports give a 660 and a 440 px drawer.
for (const [drawerPx, size] of [[660, { width: 1440, height: 900 }], [440, { width: 917, height: 900 }]] as const) {
  test(`the numbers panel stays tidy in a ${drawerPx} px drawer`, async ({ page }) => {
    await page.setViewportSize(size);
    await boot(page, '?drawer&rules');
    expect(Math.round((await page.getByTestId('drawer').boundingBox())!.width)).toBe(drawerPx);
    await expectTidyNumbers(page);
  });
}

test('@phone the numbers panel stays tidy', async ({ page }) => {
  await boot(page, '?drawer&rules');
  await expectTidyNumbers(page);
});

test('a trip with only two distinct routes says so', async ({ page }) => {
  await page.route('**/api/trips', async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    const k = body.routes.length - 1, rec = body.recommendation;
    expect([rec.winner, rec.selected]).not.toContain(k);
    body.routes = body.routes.slice(0, k);
    rec.order = rec.order.filter((i: number) => i !== k);
    rec.viable = rec.viable.filter((i: number) => i !== k);
    if (rec.runnerUp === k) rec.runnerUp = rec.viable.find((i: number) => i !== rec.winner) ?? -1;
    await route.fulfill({ response: res, json: body });
  });
  await boot(page);
  await expect(page.getByTestId('fewer-routes')).toHaveText('Only two distinct routes found for this trip.');
  await expect(page.locator('.tag')).toHaveCount(1);
});

test('when the weather map fails, the routes still show and it quietly retries', async ({ page }) => {
  let down = true; // the weather service stays down until the note has shown
  await page.route('**/api/trips/frames', async (route) => {
    if (down) return route.fulfill({ status: 502, json: { detail: 'weather service returned 429 after 4 tries' } });
    return route.continue();
  });
  await page.goto('/'); // not boot(): it waits for the heatmap, which is the thing that fails here
  await expect(page.getByTestId('route-name')).toHaveText('Direct');
  await expect(page.getByTestId('weather-note')).toHaveText('Weather map unavailable, retrying');
  await expect(page.getByRole('alert')).toHaveCount(0);
  down = false;
  await expect(page.getByTestId('weather-note')).toHaveCount(0, { timeout: 10_000 }); // the retry lands
});

test('three routes need no such note', async ({ page }) => {
  await boot(page);
  await expect(page.getByTestId('fewer-routes')).toHaveCount(0);
});

test('@phone one bottom sheet at a time: the inspector takes the decision sheet\'s place', async ({ page }) => {
  await boot(page, '?layer=risk&route=1&cp=1.3');
  await expect(page.getByTestId('inspector')).toBeVisible();
  await expect(page.locator('#decide')).toHaveCount(0);
  await expect(page.getByTestId('inspector').locator('tr.decider')).toContainText('sets level');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('inspector')).toHaveCount(0);
  await expect(page.locator('#decide')).toBeVisible();
  await expect(page.getByTestId('route-name')).toHaveText('Northern');
});

/** A browser with no WebGL (hardware acceleration off, or a lost GPU): every context request returns null. */
async function withoutWebGL(page: Page) {
  await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, ...rest: unknown[]) {
      return /webgl/i.test(kind) ? null : get.call(this, kind as '2d', ...(rest as []));
    } as typeof get;
  });
}

async function expectWorksWithoutMap(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await withoutWebGL(page);
  await page.goto('/?drawer&rules');
  await expect(page.getByTestId('no-webgl')).toHaveText(/The map needs WebGL, which is off in this browser\./);
  // The trip still plans: the route panel and the numbers both render.
  await expect(page.getByTestId('route-name')).toHaveText('Direct');
  await expect(page.getByTestId('drive-state')).toHaveText('Caution');
  const drawer = page.getByTestId('drawer');
  await expect(drawer.getByRole('heading', { name: 'All the numbers' })).toBeVisible();
  await expect(drawer.locator('.seg[data-route="0"]').first()).toBeAttached();
  await expect(page.getByTestId('crash')).toHaveCount(0);
  await expect(page.locator('.maplibregl-canvas')).toHaveCount(0);
  expect(errors).toEqual([]);
}

test('without WebGL the map steps aside and the trip still plans', async ({ page }) => {
  await expectWorksWithoutMap(page);
});

test('@phone without WebGL the map steps aside and the trip still plans', async ({ page }) => {
  await expectWorksWithoutMap(page);
});

test('a busy routing service says to wait, and the last plan stays on screen', async ({ page }) => {
  await boot(page);
  await expect(page.getByTestId('route-card')).toHaveCount(3);
  // The reply the backend sends when the routing service answers 429.
  await page.route('**/api/trips', (route) => route.fulfill({
    status: 503, json: { detail: 'The routing service is busy. Wait a minute and try again.' },
  }));
  await page.getByLabel('Load weight (lb)').fill('40000');
  await expect(page.getByRole('alert')).toHaveText(
    'The routing service is busy. Wait a minute and try again. Still showing your last plan, Chicago, IL → Detroit, MI.');
  await expect(page.getByTestId('route-card')).toHaveCount(3);
  await expect(page.getByTestId('route-name')).toHaveText('Direct');
  // A minute later it answers again, and the message goes.
  await page.unroute('**/api/trips');
  await page.getByLabel('Load weight (lb)').fill('35000');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByTestId('route-name')).toHaveText('Direct');
});

test('an unexpected error shows a message and a reload, never a blank page', async ({ page }) => {
  // A malformed plan makes rendering throw; the error boundary catches it.
  await page.route('**/api/trips', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"trip":{}}' }));
  await page.goto('/');
  await expect(page.getByTestId('crash')).toContainText('Something went wrong.');
  await expect(page.getByRole('button', { name: 'Reload' })).toBeVisible();
});

/**
 * The demo storm on a server running live. The test backend runs on the fakes, so health is made to
 * say "live", and a non-demo trip is sent to a calm hour of the same simulation and labelled live:
 * the real backend answers every request, only the "live" label is borrowed.
 */
async function asLiveServer(page: Page) {
  await page.route('**/api/health', (route) =>
    route.fulfill({ json: { status: 'ok', routing: 'live', weather: 'live' } }));
  for (const path of ['**/api/trips', '**/api/trips/frames']) {
    await page.route(path, async (route) => {
      const body = route.request().postDataJSON();
      if (body.demo) return route.continue();
      const calm = { ...body, departAt: new Date(Date.parse(body.departAt) + 12 * 3600e3).toISOString() };
      const res = await route.fetch({ postData: JSON.stringify(calm) });
      const json = await res.json();
      json.meta = { ...json.meta, routing: 'live', weather: 'live' };
      await route.fulfill({ response: res, json });
    });
  }
}

test('on a live server, a calm trip suggests the demo storm, and the storm flips the pick', async ({ page }) => {
  await asLiveServer(page);
  await page.goto('/');
  await expect(page.getByTestId('route-name')).toHaveText('Northern');
  await expect(page.getByTestId('drive-state')).toHaveText('Low risk');
  await expect(page.getByTestId('sources')).toHaveText('Forecast: Open-Meteo · Routing: openrouteservice · ');
  const hint = page.getByTestId('calm-hint');
  await expect(hint).toHaveText('Calm weather on this trip. Try the demo storm to see how risk changes the pick.');
  await expect(page.getByTestId('demo-note')).toHaveCount(0);

  await hint.getByRole('button', { name: 'Try the demo storm' }).click();
  await expect(page.getByTestId('route-name')).toHaveText('Direct');
  await expect(page.getByTestId('drive-state')).toHaveText('Caution');
  await expect(page.getByTestId('demo-toggle')).toBeChecked();
  await expect(hint).toHaveCount(0);
  await expect(page.getByTestId('sources')).toHaveText('Simulated weather · Demo routes · ');
  await expect(page.getByTestId('demo-note')).toHaveText('The demo storm is a fixed Chicago to Detroit trip.');

  // And back: the toggle off returns the live, calm pick.
  await page.getByTestId('demo-toggle').click();
  await expect(page.getByTestId('route-name')).toHaveText('Northern');
  await expect(page.getByTestId('calm-hint')).toBeVisible();
  await page.unrouteAll({ behavior: 'ignoreErrors' }); // a heatmap fetch may still be in flight
});

test('the demo storm shows its own cities, locked, and turning it off brings back the ones typed', async ({ page }) => {
  await asLiveServer(page);
  let failing = false;
  const asked: any[] = [];
  await page.route('**/api/trips', async (route) => {
    const body = route.request().postDataJSON();
    asked.push(body);
    if (failing) return route.fulfill({ status: 503, json: { detail: "The routing service isn't answering. Try again in a minute." } });
    return route.fallback();
  });
  await page.goto('/');
  await expect(page.getByTestId('route-name')).toBeVisible();
  const from = page.getByRole('textbox', { name: 'From' }), to = page.getByRole('textbox', { name: 'To' });
  await from.fill('Seattle, WA');
  await to.fill('Spokane, WA');
  await to.press('Enter');
  await expect.poll(() => asked.at(-1).origin).toBe('Seattle, WA');

  await page.getByTestId('demo-toggle').click();
  await expect(page.locator('.tripsum b')).toHaveText('Chicago, IL → Detroit, MI');
  await expect(from).toHaveValue('Chicago, IL');
  await expect(to).toHaveValue('Detroit, MI');
  await expect(from).not.toBeEditable();
  await expect(to).not.toBeEditable();
  await expect(page.getByTestId('demo-note')).toHaveText('The demo storm is a fixed Chicago to Detroit trip.');
  await expect(page.locator('.city', { hasText: /Seattle|Spokane/ })).toHaveCount(0); // nor on the map

  // Off again, even if the live plan then fails: the cities are back and can be changed.
  failing = true;
  await page.getByTestId('demo-toggle').click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(from).toHaveValue('Seattle, WA');
  await expect(to).toHaveValue('Spokane, WA');
  await expect(from).toBeEditable();
  await expect(page.getByTestId('demo-note')).toHaveCount(0);
  expect(asked.at(-1)).toMatchObject({ origin: 'Seattle, WA', destination: 'Spokane, WA', demo: false });
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('the ?demo deep link opens straight into the demo storm on a live server', async ({ page }) => {
  await asLiveServer(page);
  await page.goto('/?demo');
  await expect(page.getByTestId('route-name')).toHaveText('Direct');
  await expect(page.getByTestId('demo-toggle')).toBeChecked();
  await expect(page.getByTestId('sources')).toHaveText('Simulated weather · Demo routes · ');
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('a calm trip that ties on risk says so in the reason, not "safest"', async ({ page }) => {
  await asLiveServer(page);
  await page.goto('/');
  const panel = page.locator('#decide');
  await expect(page.getByTestId('route-name')).toHaveText('Northern');
  await expect(page.locator('.rcard.on .best')).toHaveText('★ Best');
  await expect(page.getByTestId('reason')).toHaveText(/^Same risk as (Direct|Southern), \d+ min faster\.$/);
  await expect(panel.getByText(/safest|Don't drive/)).toHaveCount(0);
  await expect(panel.locator('.rcard .what')).toHaveText(['No bad weather on the way', 'No bad weather on the way']);
  await expect(panel.locator('.rcard .st')).toHaveText(['Low risk', 'Low risk', 'Low risk']);
  await expect(page.getByTestId('drive-state')).toHaveText('Low risk');
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('a route with only Moderate weather names it, never "No bad weather"', async ({ page }) => {
  // Six hours on, the storm has moved off the Southern route but left a Moderate stretch.
  await boot(page, '?dep=6');
  const drawer = page.locator('#decide');
  await expect(page.getByTestId('route-name')).toHaveText('Southern');
  // Go by the server's rules, but not Low the whole way: the pill says Moderate.
  await expect(page.getByTestId('drive-state')).toHaveText('Moderate risk');
  await expect(page.getByTestId('drive-state')).toHaveClass(/\bmoderate\b/);
  const southern = drawer.locator('.rcard').filter({ hasText: 'Southern' });
  await expect(southern.locator('.st')).toHaveText('Moderate risk');
  await expect(drawer.getByText('Low risk', { exact: true })).toHaveCount(0);
  await expect(drawer.getByText(/No bad weather/)).toHaveCount(0);
  await expect(drawer.locator('.drive li').first()).toContainText(/At worst: some (wind|rain|snow)/);
  // Selected, its weather is in the drive; seen from another route, its card names it.
  await expect(southern.locator('.what')).toHaveCount(0);
  await page.getByRole('radio', { name: 'Direct' }).click();
  await expect(southern.locator('.what')).toHaveText(/^Some (wind|rain|snow).*, \d\d:\d\d–\d\d:\d\d ET$/);
  await expect(page.getByTestId('calm-hint')).toHaveCount(0);
});

test('on a live server, a trip with Moderate weather is not called calm', async ({ page }) => {
  // Shifted to the live hour, every route is Go but each crosses a Moderate stretch.
  await asLiveServer(page);
  await page.goto('/?dep=4');
  await expect(page.getByTestId('drive-state')).toHaveText('Moderate risk');
  await expect(page.getByTestId('demo-toggle')).toHaveCount(1);
  await expect(page.getByTestId('calm-hint')).toHaveCount(0);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('on a server already running the fakes there is no demo switch to offer', async ({ page }) => {
  await boot(page);
  await expect(page.getByTestId('demo-toggle')).toHaveCount(0);
  await expect(page.getByTestId('calm-hint')).toHaveCount(0);
});
