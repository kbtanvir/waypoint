/** Polylines in lon/lat, measured by great-circle distance (as the server samples them). */

export type LonLat = [number, number];
const R_MI = 3958.7613;
const rad = (d: number) => (d * Math.PI) / 180;

export function haversineMi(a: LonLat, b: LonLat): number {
  const h = Math.sin(rad(b[1] - a[1]) / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(rad(b[0] - a[0]) / 2) ** 2;
  return 2 * R_MI * Math.asin(Math.min(1, Math.sqrt(h)));
}

export class Line {
  readonly cum: number[];
  constructor(readonly points: LonLat[]) {
    this.cum = [0];
    for (let i = 1; i < points.length; i++) this.cum.push(this.cum[i - 1] + haversineMi(points[i - 1], points[i]));
  }

  get length() {
    return this.cum[this.cum.length - 1];
  }

  /** The point a fraction of the way along, by distance. */
  pointAt(frac: number): LonLat {
    const d = Math.min(Math.max(frac, 0), 1) * this.length;
    let lo = 0, hi = this.cum.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.cum[mid] < d) lo = mid;
      else hi = mid;
    }
    const span = this.cum[hi] - this.cum[lo] || 1, t = (d - this.cum[lo]) / span;
    const a = this.points[lo], b = this.points[hi];
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  }

  /** The stretch between two fractions, as a coordinate list. */
  slice(f0: number, f1: number): LonLat[] {
    const d0 = f0 * this.length, d1 = f1 * this.length, out: LonLat[] = [this.pointAt(f0)];
    this.cum.forEach((c, i) => c > d0 && c < d1 && out.push(this.points[i]));
    out.push(this.pointAt(f1));
    return out;
  }
}

export function bounds(lines: LonLat[][]): [LonLat, LonLat] {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const l of lines) for (const [x, y] of l) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
  return [[w, s], [e, n]];
}
