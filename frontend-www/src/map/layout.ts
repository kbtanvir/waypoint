/**
 * Places the HTML labels on the map so they never sit on each other or on the route ends:
 * endpoint labels go on the side away from the route, and route tags walk along their route
 * until they find a clear spot inside the part of the map no panel covers. Pure geometry in
 * screen pixels; the controller runs it after every move.
 */

export type Pt = { x: number; y: number };
export type Rect = { x0: number; y0: number; x1: number; y1: number };
export type Size = { w: number; h: number };

export const rectAt = (c: Pt, s: Size): Rect => ({ x0: c.x - s.w / 2, y0: c.y - s.h / 2, x1: c.x + s.w / 2, y1: c.y + s.h / 2 });
export const hits = (a: Rect, b: Rect, pad = 0) => a.x0 < b.x1 + pad && b.x0 < a.x1 + pad && a.y0 < b.y1 + pad && b.y0 < a.y1 + pad;
const inside = (r: Rect, area: Rect) => r.x0 >= area.x0 && r.y0 >= area.y0 && r.x1 <= area.x1 && r.y1 <= area.y1;
/** Slide a centre so its box lies inside the area (as far as it fits). */
const clampInto = (c: Pt, s: Size, area: Rect): Pt => ({
  x: Math.min(Math.max(c.x, area.x0 + s.w / 2), area.x1 - s.w / 2),
  y: Math.min(Math.max(c.y, area.y0 + s.h / 2), area.y1 - s.h / 2),
});
const clear = (r: Rect, taken: Rect[], area: Rect) => inside(r, area) && !taken.some((t) => hits(r, t, 4));

/** Radius kept clear around each route end: its dot, and the truck when it stands there. */
export const END_R = 16;

const DIRS: Pt[] = Array.from({ length: 8 }, (_, k) => ({ x: Math.cos((k * Math.PI) / 4), y: Math.sin((k * Math.PI) / 4) }));

/** Centre for an endpoint label: beside the end, on the side facing away from the route. */
export function placeEnd(end: Pt, toward: Pt, size: Size, taken: Rect[], area: Rect): Pt {
  const dx = toward.x - end.x, dy = toward.y - end.y, n = Math.hypot(dx, dy) || 1;
  const away = DIRS.slice().sort((a, b) => (a.x * dx + a.y * dy) / n - (b.x * dx + b.y * dy) / n);
  const gap = END_R + 6; // clear of the end's ring, with the same 4 px margin clear() keeps
  const at = (u: Pt): Pt => ({ x: end.x + u.x * (gap + size.w / 2 * Math.abs(u.x)), y: end.y + u.y * (gap + size.h / 2 * Math.abs(u.y)) });
  // Each side in turn, slid back onto the map if it hangs off an edge, until one is clear.
  for (const u of away) {
    const c = clampInto(at(u), size, area);
    if (clear(rectAt(c, size), taken, area)) return c;
  }
  return clampInto(at(away[0]), size, area);
}

const FRACS = [0.5, 0.42, 0.58, 0.35, 0.65, 0.28, 0.72, 0.22, 0.78, 0.16, 0.84];

/** How badly a box is placed: area shared with what is taken, plus whatever hangs outside the area. */
function cost(r: Rect, taken: Rect[], area: Rect): number {
  const ov = (a: Rect, b: Rect) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) + 4) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) + 4);
  const out = (r.x1 - r.x0) * (r.y1 - r.y0) - Math.max(0, Math.min(r.x1, area.x1) - Math.max(r.x0, area.x0)) * Math.max(0, Math.min(r.y1, area.y1) - Math.max(r.y0, area.y0));
  return taken.reduce((sum, t) => sum + (hits(r, t, 4) ? ov(r, t) : 0), 0) + 2 * out;
}

/** Fraction along its route and vertical offset for a tag: the first clear spot, preferred side
 *  first, or else the least crowded one. */
export function placeTag(pointAt: (f: number) => Pt, size: Size, above: boolean, taken: Rect[], area: Rect): { frac: number; dy: number } {
  const gap = size.h / 2 + 10;
  // Close to the line on the preferred side, then the other side, then a little further out.
  const sides = above ? [-gap, gap, -gap - 18, gap + 18, -gap - 36, gap + 36] : [gap, -gap, gap + 18, -gap - 18, gap + 36, -gap - 36];
  let best = { frac: 0.5, dy: sides[0] }, bestCost = Infinity;
  for (const frac of FRACS) {
    const p = pointAt(frac);
    for (const dy of sides) {
      const c = cost(rectAt({ x: p.x, y: p.y + dy }, size), taken, area);
      if (c === 0) return { frac, dy };
      if (c < bestCost) { bestCost = c; best = { frac, dy }; }
    }
  }
  return best;
}
