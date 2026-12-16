import { describe, expect, it } from 'vitest';
import { axisTicks, type Tick } from './axis';

const CHI = 'America/Chicago';
const depart = Date.parse('2026-12-17T14:00:00Z'); // 08:00 CT

/** Pixel boxes as axisTicks reasons about them. */
function boxes(ticks: Tick[], w: number) {
  return ticks.map((t) => {
    const px = t.text.length * 6, at = (t.x / 100) * w;
    const l = t.align === 'start' ? at : t.align === 'end' ? at - px : at - px / 2;
    return [l, l + px];
  });
}

describe('axisTicks', () => {
  it('labels every hour when there is room, and names the zone once at the end', () => {
    const t = axisTicks(depart, 286, CHI, 600);
    expect(t.map((k) => k.text)).toEqual(['08:00', '09:00', '10:00', '11:00', '12:00', 'CT']);
    expect(t.filter((k) => k.text === 'CT')).toHaveLength(1);
    expect(t.at(-1)).toMatchObject({ x: 100, align: 'end' });
  });

  it('thins to a coarser step on a narrow axis, on whole steps of the local clock', () => {
    const t = axisTicks(depart, 286, CHI, 150);
    const mid = t.filter((k) => k.align === 'middle').map((k) => +k.text.slice(0, 2));
    expect(mid.length).toBeGreaterThan(0);
    expect(mid.length).toBeLessThan(4);
    // Every label a whole multiple of the step (here 2 h: 10:00, 12:00), never 09:00 or 11:00.
    expect(mid.every((h) => h % 2 === 0)).toBe(true);
  });

  it('never lets two labels overlap, at any width', () => {
    for (let w = 20; w <= 700; w += 7) {
      for (const span of [45, 286, 900, 2000]) {
        const b = boxes(axisTicks(depart, span, CHI, w), w);
        for (let i = 1; i < b.length; i++) expect(b[i][0]).toBeGreaterThanOrEqual(b[i - 1][1]);
      }
    }
  });

  it('keeps just the departure when nothing else fits', () => {
    expect(axisTicks(depart, 286, CHI, 30).map((k) => k.text)).toEqual(['08:00']);
    expect(axisTicks(depart, 286, CHI, 0).map((k) => k.text)).toEqual(['08:00']);
  });
});
