/** The weather field: a regular lon/lat grid (row 0 north) and its hourly frames. */

import type { Frame as ApiFrame, Grid as ApiGrid } from '../api/generated/waypoint';
import { riskScore } from './rules';

export type FieldGrid = {
  west: number;
  north: number;
  cellLon: number;
  cellLat: number;
  cols: number;
  rows: number;
  n: number;
  near: Float32Array; // field opacity: 0.9 on the corridor, 0.3 far away
  band: Float32Array; // 1 inside the corridor, 0 outside: where particles live
};

export type FieldFrame = {
  hour: number;
  validMs: number;
  wind: Float32Array;
  rain: Float32Array;
  snow: Float32Array;
  u: Float32Array; // mph toward the east
  v: Float32Array; // mph toward the south
};

export function toGrid(g: ApiGrid): FieldGrid {
  return {
    west: g.west, north: g.north, cellLon: g.cellLon, cellLat: g.cellLat, cols: g.cols, rows: g.rows,
    n: g.cols * g.rows, near: Float32Array.from(g.near), band: Float32Array.from(g.band),
  };
}

export function toFrame(f: ApiFrame): FieldFrame {
  return {
    hour: f.hour, validMs: Date.parse(f.validAt),
    wind: Float32Array.from(f.wind), rain: Float32Array.from(f.rain), snow: Float32Array.from(f.snow),
    u: Float32Array.from(f.u), v: Float32Array.from(f.v),
  };
}

/** The four corners, for a map image source: top-left, top-right, bottom-right, bottom-left. */
export function gridCorners(g: FieldGrid): [[number, number], [number, number], [number, number], [number, number]] {
  const east = g.west + g.cols * g.cellLon, south = g.north - g.rows * g.cellLat;
  return [[g.west, g.north], [east, g.north], [east, south], [g.west, south]];
}

/** Bilinear sample of a per-cell array at a lon/lat. 0 outside the grid's cell centres. */
export function sampleField(g: FieldGrid, arr: ArrayLike<number>, lon: number, lat: number): number {
  const gx = (lon - g.west) / g.cellLon - 0.5, gy = (g.north - lat) / g.cellLat - 0.5;
  const c = Math.floor(gx), r = Math.floor(gy);
  if (c < 0 || r < 0 || c >= g.cols - 1 || r >= g.rows - 1) return 0;
  const fx = gx - c, fy = gy - r, i = r * g.cols + c;
  return (arr[i] * (1 - fx) + arr[i + 1] * fx) * (1 - fy) + (arr[i + g.cols] * (1 - fx) + arr[i + g.cols + 1] * fx) * fy;
}

/** The Risk layer's per-cell score for one frame at a load. */
export function riskField(f: FieldFrame, loadLb: number): Float32Array {
  const out = new Float32Array(f.wind.length);
  for (let i = 0; i < out.length; i++) out[i] = riskScore(f.wind[i], f.rain[i], f.snow[i], loadLb);
  return out;
}
