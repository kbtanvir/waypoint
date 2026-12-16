import { clock, HOUR_MS, wall, zoneAbbr } from '../core/format';

export type Tick = { x: number; text: string; align: 'start' | 'middle' | 'end' };

/** Hour steps the axis may use, finest first. */
const STEPS = [1, 2, 3, 6, 12, 24];
/** Rough label width at the axis font (11 px): about 6 px a character. */
const CHAR_PX = 6;
/** Clear space kept between two labels. */
const GAP_PX = 6;
/** A step needs this much more room than one label, so a regular run of labels survives the ends. */
const ROOM = 1.5;

const textPx = (s: string) => s.length * CHAR_PX;

/**
 * Labels for the compare panel's time axis, `widthPx` wide, from departure to departure + spanMin.
 * Departure sits at the left edge, the zone is named once at the right edge, and whole hours
 * fill the middle at the finest step (1, 2, 3, 6, 12 or 24 h) whose labels fit the pixels.
 * x is a percentage of the axis width; no two labels' boxes overlap.
 */
export function axisTicks(departMs: number, spanMin: number, zone: string, widthPx: number): Tick[] {
  const first: Tick = { x: 0, text: clock(departMs, zone, departMs), align: 'start' };
  if (widthPx <= 0 || spanMin <= 0) return [first];
  const endMs = departMs + spanMin * 60e3;
  const last: Tick = { x: 100, text: zoneAbbr(departMs, zone), align: 'end' };

  const hours: number[] = [];
  for (let t = Math.ceil(departMs / HOUR_MS + 1e-9) * HOUR_MS; t < endMs; t += HOUR_MS) hours.push(t);
  const widest = Math.max(textPx(first.text), ...hours.map((t) => textPx(clock(t, zone, departMs))));
  const pxPerHour = (widthPx * HOUR_MS) / (endMs - departMs);
  const step = STEPS.find((s) => s * pxPerHour >= (widest + GAP_PX) * ROOM);
  if (step === undefined) return widthPx >= textPx(first.text) + GAP_PX + textPx(last.text) ? [first, last] : [first];

  // Boxes in pixels; a candidate is kept only if it clears everything already kept.
  const box = (t: Tick) => {
    const w = textPx(t.text), at = (t.x / 100) * widthPx;
    const l = t.align === 'start' ? at : t.align === 'end' ? at - w : at - w / 2;
    return [l, l + w] as const;
  };
  const kept: Tick[] = [first];
  const fits = (t: Tick) => kept.every((k) => {
    const [a, b] = box(k), [c, d] = box(t);
    return c >= b + GAP_PX || d <= a - GAP_PX;
  });
  if (fits(last)) kept.push(last);
  for (const t of hours) {
    if (wall(t, zone).h % step) continue;
    const tick: Tick = { x: ((t - departMs) / (endMs - departMs)) * 100, text: clock(t, zone, departMs), align: 'middle' };
    const [l, r] = box(tick);
    if (l >= 0 && r <= widthPx && fits(tick)) kept.push(tick);
  }
  return kept.sort((a, b) => a.x - b.x);
}
