import { expect, test } from '@playwright/test';
import { boot } from './helpers';

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
const r2 = (x: number) => Math.round(x * 100) / 100;

/** Measures what the design's performance table measures; attaches the numbers to the report. */
test('@perf slider swaps stay under 2 ms once warm', async ({ page }, info) => {
  // Timings only mean something on a real GPU; on a busy machine with software WebGL they are noise.
  test.skip(process.env.TEST_GPU !== '1', 'performance runs need TEST_GPU=1');
  await boot(page);
  await page.waitForFunction(() => window.__perf.warmWallMs > 0, null, { timeout: 30_000 });
  const p0 = await page.evaluate(() => ({ ...window.__perf }));
  const out: Record<string, unknown> = {
    viewport: page.viewportSize(),
    bootMs: p0.bootMs, framesMs: p0.framesMs, firstFieldMs: p0.firstFieldMs, warmMs: p0.warmMs, warmWallMs: p0.warmWallMs,
  };

  const slider = page.getByLabel('Forecast hour after departure');
  const swaps: Record<string, unknown> = {};
  for (const [name, label] of [['wind', 'Wind layer'], ['rain', 'Rain layer'], ['snow', 'Snow layer'], ['risk', 'Risk layer']]) {
    await page.getByRole('button', { name: label }).click();
    await slider.focus();
    await page.keyboard.press('Home');
    await page.evaluate(() => (window.__perf.swap = []));
    for (let i = 0; i < 48; i++) await page.keyboard.press('ArrowRight');
    const s = await page.evaluate(() => window.__perf.swap);
    swaps[name] = { median: r2(median(s)), max: r2(Math.max(...s)), n: s.length };
    expect(median(s)).toBeLessThan(2);
  }
  out.swapMs = swaps;

  for (const [name, label, hour] of [['wind', 'Wind layer', 0], ['snow', 'Snow layer', 26]] as const) {
    await page.getByRole('button', { name: label }).click();
    await slider.focus();
    await page.keyboard.press('Home');
    for (let i = 0; i < hour; i++) await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(2500);
    const p = await page.evaluate(() => ({ ...window.__perf }));
    out[`particles_${name}`] = { fps: p.fps, stepMs: (p as unknown as { particleMs: number }).particleMs, count: (p as unknown as { particles: number }).particles };
  }

  if (!info.project.name.includes('phone')) {
    await page.getByLabel('Load weight (lb)').fill('45000');
    await expect(page.getByTestId('route-name')).toHaveText('Southern');
    await page.waitForFunction(() => window.__perf.loadEditMs > 0);
    out.loadEditMs = await page.evaluate(() => window.__perf.loadEditMs);
  }

  console.log(`perf ${info.project.name}: ${JSON.stringify(out)}`);
  await info.attach('perf', { body: JSON.stringify(out, null, 2), contentType: 'application/json' });
});
