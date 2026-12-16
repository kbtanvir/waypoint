import { describe, expect, it } from 'vitest';
import { END_R, hits, placeEnd, placeTag, rectAt, type Rect } from './layout';

const area: Rect = { x0: 0, y0: 0, x1: 400, y1: 300 };

describe('map label layout', () => {
  it('puts an endpoint label on the side away from the route', () => {
    const c = placeEnd({ x: 200, y: 150 }, { x: 300, y: 150 }, { w: 80, h: 18 }, [], area);
    expect(c.x).toBeLessThan(200 - END_R);
  });

  it('moves the label when that side is taken or off the map', () => {
    const blocked = rectAt({ x: 150, y: 150 }, { w: 90, h: 40 });
    const c = placeEnd({ x: 200, y: 150 }, { x: 300, y: 150 }, { w: 80, h: 18 }, [blocked], area);
    expect(hits(rectAt(c, { w: 80, h: 18 }), blocked)).toBe(false);
    const edge = placeEnd({ x: 10, y: 150 }, { x: 300, y: 150 }, { w: 80, h: 18 }, [], area);
    expect(edge.x - 40).toBeGreaterThanOrEqual(0);
  });

  it('walks a tag along its route until it clears what is taken', () => {
    const line = (f: number) => ({ x: 50 + 300 * f, y: 150 });
    const taken = [rectAt({ x: 200, y: 129 }, { w: 120, h: 24 })];
    const t = placeTag(line, { w: 100, h: 22 }, true, taken, area);
    const box = rectAt({ x: line(t.frac).x, y: 150 + t.dy }, { w: 100, h: 22 });
    expect(taken.some((r) => hits(box, r, 4))).toBe(false);
  });
});
