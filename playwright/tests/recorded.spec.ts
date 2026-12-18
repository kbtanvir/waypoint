import { expect, test, type Page, type Route } from '@playwright/test';

/**
 * Real routing replies, recorded once and replayed by a second backend (ROUTING_PROVIDER=recorded),
 * so trips between real cities run the live router's code with no network. Every /api call the page
 * makes goes there. After each change, what is on screen must be the newest reply, and only it.
 */
const recorded = process.env.TEST_RECORDED_API_URL;
if (!recorded) throw new Error('Missing required environment variable TEST_RECORDED_API_URL');

async function forward(route: Route) {
  const url = new URL(route.request().url());
  try {
    const res = await route.fetch({ url: recorded!.replace(/\/$/, '') + url.pathname.replace(/^\/api/, '') + url.search });
    await route.fulfill({ response: res });
  } catch (e) {
    if (!/closed|aborted/i.test(String(e))) throw e; // a request still in flight when the test ends
  }
}

/** Open the app on the recorded backend. Returns a way to wait for the next trip reply. */
async function open(page: Page) {
  await page.route((url) => url.pathname.startsWith('/api/'), forward); // not the app's own /src/api modules
  await page.goto('/');
  await expect(page.getByTestId('route-name')).toBeVisible();
  const first = await lastReply(page);
  await expectScreen(page, first);
  return first;
}

let replies: { body: any; at: number }[] = [];
test.beforeEach(({ page }) => {
  replies = [];
  page.on('response', async (res) => {
    if (res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/trips') {
      try { replies.push({ body: await res.json(), at: Date.now() }); } catch { /* aborted */ }
    }
  });
});

/** The trip reply the app asked for last (requests the app aborted never count). */
async function lastReply(page: Page) {
  await expect.poll(() => replies.length).toBeGreaterThan(0);
  await page.waitForLoadState('networkidle');
  return replies.at(-1)!.body;
}

const hhmm = (ms: number, zone: string) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ms);

/** Cards, badges, recommendation, timeline, map: all from this reply, nothing from an older one. */
async function expectScreen(page: Page, r: any) {
  const names = r.routes.map((x: any) => x.name), sel = r.recommendation.selected, win = r.recommendation.winner;
  const panel = page.locator('#decide');
  await expect(panel.locator('.tripsum b')).toHaveText(`${r.trip.origin.label} → ${r.trip.destination.label}`);
  await expect(panel.locator('.rcard b[id^="rname"]')).toHaveText(names);
  await expect(panel.locator('.rcard.on')).toHaveAttribute('data-route', String(sel));
  await expect(page.getByTestId('route-name')).toHaveText(names[sel]);
  await expect(panel.locator('.rcard .best')).toHaveCount(win >= 0 ? 1 : 0);
  if (win >= 0) await expect(panel.locator(`.rcard[data-route="${win}"] .best`)).toHaveText('★ Best');
  for (const [i, x] of r.routes.entries()) {
    if (x.brief.state !== 'go') await expect(panel.locator(`.rcard[data-route="${i}"] .st`)).toHaveClass(new RegExp(`\\b${x.brief.state}\\b`));
  }
  if (r.meta.partialRoutes) await expect(page.getByTestId('partial-routes')).toBeVisible();
  else await expect(page.getByTestId('partial-routes')).toHaveCount(0);
  // The drive on the selected route: leave at the departure, in the origin's zone; arrive in the destination's.
  const s = r.routes[sel], depart = Date.parse(r.trip.departAt);
  const rows = page.getByTestId('drive').locator('li');
  await expect(rows.first().locator('b')).toHaveText(`Leave ${r.trip.origin.label}`);
  await expect(rows.first().locator('time')).toContainText(hhmm(depart, r.trip.origin.zone));
  await expect(rows.last().locator('b')).toHaveText(`Arrive in ${r.trip.destination.label}`);
  await expect(rows.last().locator('time')).toContainText(hhmm(depart + s.durationMin * 60e3, r.trip.destination.zone));
  // The map: these routes, this one selected, its checkpoints, its two ends; a tag on each other route.
  await expect.poll(() => page.evaluate(() => (window as any).__perf.drawn)).toEqual({
    routes: names, selected: sel, checkpoints: s.checkpoints.length,
    ends: [s.geometry[0], s.geometry.at(-1)],
  });
  await expect(page.locator('.tag')).toHaveCount(names.length - 1);
  await expect(page.getByRole('slider', { name: 'Forecast hour after departure' })).toHaveAttribute('max', '48');
}

/** All the numbers: the tie-break line, a row per route, a segment per checkpoint. */
async function expectNumbers(page: Page, r: any) {
  const drawer = page.getByTestId('drawer');
  await expect(drawer.locator('.why')).toHaveText(r.recommendation.why);
  await expect(drawer.locator('.rrow')).toHaveCount(r.routes.length);
  await expect(drawer.locator('.rrow.selected')).toHaveCount(1);
  for (const [i, x] of r.routes.entries()) await expect(drawer.locator(`.seg[data-route="${i}"]`)).toHaveCount(x.checkpoints.length);
}

const from = (page: Page) => page.getByRole('textbox', { name: 'From' });
const to = (page: Page) => page.getByRole('textbox', { name: 'To' });

/** Type a place and press Enter: that plans, wherever the focus is. */
async function place(page: Page, field: 'From' | 'To', text: string) {
  const box = field === 'From' ? from(page) : to(page);
  await box.fill(text);
  await box.press('Enter');
}

/** Change both ends at once: empty one first, so no trip is planned halfway. */
async function both(page: Page, a: string, b: string) {
  await to(page).fill('');
  await place(page, 'From', a);
  await place(page, 'To', b);
}

async function settle(page: Page, before: number) {
  await expect.poll(() => replies.length).toBeGreaterThan(before);
  return lastReply(page);
}

test('changing the destination, the origin, both, then swapping: only the new trip stays', async ({ page }) => {
  const start = await open(page);
  expect(start.trip.origin.label).toBe('Chicago, IL, USA');

  let n = replies.length;
  await place(page, 'To', 'Gary, IN'); // short: the service's own three alternatives
  const gary = await settle(page, n);
  expect(gary.routes.map((x: any) => x.name)).toEqual(['Western', 'Central', 'Eastern']);
  await expectScreen(page, gary);

  n = replies.length;
  await both(page, 'Gary, IN', 'Detroit, MI'); // then only the origin differs from the first trip
  await expectScreen(page, await settle(page, n));
  n = replies.length;
  await place(page, 'From', 'Chicago, IL');
  await expectScreen(page, await settle(page, n));

  n = replies.length;
  await both(page, 'Dallas, TX', 'Houston, TX');
  const dallas = await settle(page, n);
  expect(dallas.routes.map((x: any) => x.name)).toEqual(['Direct', 'Western', 'Eastern']);
  await expectScreen(page, dallas);

  n = replies.length;
  await both(page, 'Detroit, MI', 'Chicago, IL');
  const back = await settle(page, n);
  expect([back.trip.origin.zone, back.trip.destination.zone]).toEqual(['America/Detroit', 'America/Chicago']);
  await expectScreen(page, back);
  await page.getByRole('button', { name: /^Details: all the numbers for / }).first().click();
  await expectNumbers(page, back);
});

test('three routes to two while the third is selected and its numbers are open', async ({ page }) => {
  const start = await open(page);
  expect(start.routes).toHaveLength(3);
  await page.getByRole('radio', { name: start.routes[2].name }).click();
  await page.getByRole('button', { name: `Details: all the numbers for ${start.routes[2].name}` }).click();
  await expect(page.locator('.rrow.selected')).toContainText(start.routes[2].name);

  const n = replies.length;
  await both(page, 'Seattle, WA', 'Spokane, WA');
  const two = await settle(page, n);
  expect(two.routes.map((x: any) => x.name)).toEqual(['Direct', 'Northern']);
  await expectScreen(page, two);
  await expect(page.getByTestId('fewer-routes')).toHaveText('Only two distinct routes found for this trip.');
  // The numbers stay open, for a route that exists, with nothing left of the third.
  await expectNumbers(page, two);
  await expect(page.locator('.rrow.selected')).toContainText(two.routes[two.recommendation.selected].name);
  await expect(page.getByTestId('drawer').locator('.rrow')).toHaveText(two.routes.map((x: any) => new RegExp(x.name)));
});

test('load, spacing and departure, one at a time: the result and its labels follow', async ({ page }) => {
  await open(page);
  let n = replies.length;
  await page.getByLabel('Load weight (lb)').fill('42000');
  let r = await settle(page, n);
  expect(r.trip.loadLb).toBe(42000);
  await expect(page.locator('.tripsum span')).toContainText('42,000 lb');
  await expectScreen(page, r);

  await page.getByRole('button', { name: /^Details: all the numbers for / }).first().click();
  n = replies.length;
  await page.getByTestId('drawer').getByRole('button', { name: '10 mi' }).click();
  r = await settle(page, n);
  expect(r.trip.spacingMi).toBe(10);
  await expect(page.getByTestId('drawer').getByRole('button', { name: '10 mi' })).toHaveAttribute('aria-pressed', 'true');
  await expectNumbers(page, r);
  await expectScreen(page, r);
  await page.keyboard.press('Escape');

  n = replies.length;
  const leaving = page.getByLabel(/^Leaving/);
  const next = (await leaving.inputValue()).replace(/T08:00$/, 'T15:30');
  await leaving.fill(next);
  r = await settle(page, n);
  expect(hhmm(Date.parse(r.trip.departAt), r.trip.origin.zone)).toBe('15:30');
  await expect(page.locator('.tripsum span')).toContainText('15:30');
  await expectScreen(page, r);
});

test('two quick edits: the newer wins even when the older reply arrives last', async ({ page }) => {
  await open(page);
  let calls = 0;
  const released: number[] = [];
  let newerLanded = () => {};
  const newer = new Promise<void>((r) => { newerLanded = r; });
  await page.route('**/api/trips', async (route) => {
    const mine = ++calls;
    if (mine === 1) await newer; // the first reply comes back last, however slow the second is
    try { await forward(route); released.push(mine); } catch { released.push(-mine); /* the app gave up on it */ }
    if (mine === 2) newerLanded();
  });
  const load = page.getByLabel('Load weight (lb)');
  await load.fill('40000');
  await expect.poll(() => calls).toBe(1);
  await load.fill('45000');
  await expect.poll(() => calls).toBe(2);
  await expect.poll(() => released.length, { timeout: 10_000 }).toBe(2);
  expect(released.map(Math.abs)).toEqual([2, 1]); // the older one really did arrive last
  await page.waitForTimeout(300);
  await expect(page.locator('.tripsum span')).toContainText('45,000 lb');
  const newest = replies.filter((x) => x.body.trip.loadLb === 45000).at(-1)!.body;
  await expectScreen(page, newest);
});

test('half a city, a cleared field, extra spaces and Enter twice', async ({ page }) => {
  await open(page);
  let n = replies.length;
  await place(page, 'To', 'Detr'); // half typed, then left: the service finds Detroit
  let r = await settle(page, n);
  expect(r.trip.destination.label).toBe('Detroit, MI, USA');
  await expectScreen(page, r);

  n = replies.length;
  await place(page, 'To', ''); // cleared: nothing to plan, nothing sent, nothing lost
  await page.waitForTimeout(500);
  expect(replies.length).toBe(n);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expectScreen(page, r);

  let sent = 0;
  page.on('request', (q) => q.method() === 'POST' && new URL(q.url()).pathname === '/api/trips' && sent++);
  await to(page).fill('   Gary,    IN   ');
  await to(page).press('Enter');
  await to(page).press('Enter');
  r = await settle(page, n);
  expect(sent).toBe(1); // the second Enter asks nothing new
  expect(r.trip.destination.label).toBe('Gary, IN, USA');
  await expectScreen(page, r);
});

test('moving from one city to the other plans nothing; leaving the pair plans the trip once', async ({ page }) => {
  await open(page);
  const asked: string[] = [];
  page.on('request', (q) => {
    if (q.method() === 'POST' && new URL(q.url()).pathname === '/api/trips') asked.push(`${q.postDataJSON().origin} > ${q.postDataJSON().destination}`);
  });
  await from(page).fill('Seattle, WA');
  await from(page).press('Tab');
  await expect(to(page)).toBeFocused();
  await page.waitForTimeout(500);
  expect(asked).toEqual([]); // not Seattle to Detroit, which nobody asked for

  const n = replies.length;
  await to(page).fill('Spokane, WA');
  await to(page).press('Tab');
  const r = await settle(page, n);
  await expectScreen(page, r);
  expect(asked).toEqual(['Seattle, WA > Spokane, WA']);

  // Back and forth without a change asks nothing.
  await to(page).focus();
  await from(page).focus();
  await page.getByLabel('Load weight (lb)').focus();
  await page.waitForTimeout(500);
  expect(asked).toHaveLength(1);
});

test('a departure past the forecast names the latest one, and leaving then plans the trip and its weather map', async ({ page }) => {
  const start = await open(page);
  const when = page.getByLabel(/^Leaving/);
  const far = new Date(Date.now() + 15 * 24 * 3600e3).toISOString().slice(0, 16);
  await when.fill(far);
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('and the weather map needs the 48 hours after you leave. Still showing your last plan');
  await expectScreen(page, start);

  const [, month, day, time] = (await alert.textContent())!.match(/^Leave by (\w+) (\d+), (\d\d:\d\d)/)!;
  const mm = String('JanFebMarAprMayJunJulAugSepOctNovDec'.indexOf(month) / 3 + 1).padStart(2, '0');
  const n = replies.length;
  const frames = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/trips/frames');
  const year = Number(far.slice(0, 4)) - (Number(mm) > Number(far.slice(5, 7)) ? 1 : 0);
  await when.fill(`${year}-${mm}-${day.padStart(2, '0')}T${time}`);
  await settle(page, n);
  await expect(alert).toHaveCount(0);
  expect((await frames).status()).toBe(200);
  await expect(page.getByTestId('weather-note')).toHaveCount(0);
});

test('an error keeps the last plan, says so, and goes with the next good plan', async ({ page }) => {
  const start = await open(page);
  await place(page, 'From', 'Toronto, ON');
  await expect(page.getByRole('alert')).toHaveText(
    `Could not find Toronto, ON in the US. Still showing your last plan, ${start.trip.origin.label} → ${start.trip.destination.label}.`);
  await expectScreen(page, start);

  await place(page, 'From', 'zzqxv kkj');
  await expect(page.getByRole('alert')).toContainText('Could not find zzqxv kkj in the US.');

  await both(page, 'Honolulu, HI', 'Detroit, MI');
  await expect(page.getByRole('alert')).toContainText('No truck route between these places.');

  await both(page, 'Chicago, IL', 'chicago');
  await expect(page.getByRole('alert')).toHaveText( // the field's own message, with no "Invalid trip." before it
    `Pick two different places. Still showing your last plan, ${start.trip.origin.label} → ${start.trip.destination.label}.`);

  const n = replies.length;
  await both(page, 'Chicago, IL', 'Detroit, MI');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expectScreen(page, await settle(page, n));
});

test('a reply that is not JSON, as a CDN sends for a gateway error, still gets words', async ({ page }) => {
  const start = await open(page);
  await page.route('**/api/trips', (route) => route.fulfill({ status: 502, contentType: 'text/plain', body: 'error code: 502' }));
  await page.getByLabel('Load weight (lb)').fill('41000');
  await expect(page.getByRole('alert')).toContainText('The server did not answer properly. Try again in a minute.');
  await expectScreen(page, start);
});

test('a partial set of routes says the service got busy, from the cache too, and the note goes with a full set', async ({ page }) => {
  const start = await open(page);
  let partial = true;
  // The backend sets the flag when the routing service stops part way; here it is set on a real reply.
  await page.route('**/api/trips', async (route) => {
    const res = await route.fetch({ url: recorded!.replace(/\/$/, '') + '/trips' });
    const json = await res.json();
    if (partial) { json.routes = json.routes.slice(0, 1); json.recommendation = { ...json.recommendation, winner: 0, runnerUp: -1, selected: 0, order: [0], viable: [0] }; json.meta.partialRoutes = true; }
    await route.fulfill({ response: res, json });
  });
  await page.getByLabel('Load weight (lb)').fill('36000');
  await expect(page.getByTestId('partial-routes')).toHaveText("The routing service got busy, so we couldn't check every route. Plan again in a minute.");
  await expect(page.getByTestId('fewer-routes')).toHaveCount(0); // "only one route found" would be untrue
  await page.getByLabel('Load weight (lb)').fill('37000');
  await expect(page.getByTestId('partial-routes')).toBeVisible();
  partial = false;
  await page.getByLabel('Load weight (lb)').fill('38000');
  await expect(page.getByTestId('partial-routes')).toHaveCount(0);
  await expect(page.locator('.rcard')).toHaveCount(start.routes.length);
});

test('@phone the same trips on a phone: a city change, and an error then a good plan', async ({ page }) => {
  const start = await open(page);
  await page.locator('.tripsum').click();
  const n = replies.length;
  await both(page, 'Dallas, TX', 'Houston, TX');
  const dallas = await settle(page, n);
  await expectScreen(page, dallas);
  await place(page, 'From', 'Toronto, ON');
  await expect(page.getByRole('alert')).toContainText('Could not find Toronto, ON in the US');
  await expect(page.getByRole('alert')).toContainText('Still showing your last plan, Dallas, TX, USA → Houston, TX, USA.');
  const m = replies.length;
  await both(page, start.trip.origin.label.replace(', USA', ''), start.trip.destination.label.replace(', USA', ''));
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expectScreen(page, await settle(page, m));
});
