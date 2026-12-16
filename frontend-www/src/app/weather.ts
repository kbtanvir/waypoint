/**
 * The heatmap's frames and their coloured images.
 *
 * The hour on screen is coloured at once. Every other hour and layer fills in during idle
 * time in ~6 ms slices, so boot and departure changes stay responsive and every later
 * slider move is a cached drawImage. A load change only drops the Risk images.
 */

import type { FramesResponse } from '../api/generated/waypoint';
import { type FieldFrame, type FieldGrid, riskField, toFrame, toGrid } from '../core/field';
import { LAYERS, type Layer, LUT_MAX, LUT_N, lut } from '../core/ramps';
import { perf } from './perf';

/** Rain and Risk are bilinear-upsampled this much before colouring, so band edges curve. */
export const UP = 5;
const HOURS = 49;

const idle = (fn: () => void) =>
  'requestIdleCallback' in window ? requestIdleCallback(fn, { timeout: 50 }) : setTimeout(fn, 1);

/** Share of each side over which the field fades out, so it never ends in a hard box edge. */
const EDGE = 0.18;

function edgeFade(g: FieldGrid): Float32Array {
  const out = new Float32Array(g.cols * g.rows);
  const ramp = (i: number, n: number) => {
    const t = Math.min(1, Math.min(i, n - 1 - i) / Math.max(1, (n - 1) * EDGE));
    return t * t * (3 - 2 * t); // smoothstep
  };
  for (let y = 0; y < g.rows; y++) {
    const fy = ramp(y, g.rows);
    for (let x = 0; x < g.cols; x++) out[y * g.cols + x] = g.near[y * g.cols + x] * fy * ramp(x, g.cols);
  }
  return out;
}

export class WeatherField {
  readonly grid: FieldGrid;
  readonly startMs: number;
  private raw: FramesResponse['frames'];
  private frames: (FieldFrame | null)[];
  private images = new Map<string, HTMLCanvasElement>();
  private generation = 0;
  private loadLb: number;
  /** Opacity per cell: the corridor falloff (grid.near) times a fade to 0 at the grid's edge. */
  private fade: Float32Array;
  disposed = false;

  constructor(res: FramesResponse, loadLb: number) {
    this.grid = toGrid(res.grid);
    this.startMs = Date.parse(res.start);
    this.raw = res.frames;
    this.frames = new Array(HOURS).fill(null);
    this.loadLb = loadLb;
    this.fade = edgeFade(this.grid);
  }

  frame(h: number): FieldFrame {
    return this.frames[h] ?? (this.frames[h] = toFrame(this.raw[h]));
  }

  setLoad(loadLb: number) {
    if (loadLb === this.loadLb) return;
    this.loadLb = loadLb;
    for (const key of [...this.images.keys()]) if (key.startsWith('risk')) this.images.delete(key);
  }

  /** The coloured image for a layer and hour: grid-sized for wind and snow, upsampled for rain and risk. */
  image(layer: Layer, h: number): HTMLCanvasElement {
    const key = layer + h;
    const hit = this.images.get(key);
    if (hit) return hit;
    const f = this.frame(h);
    const c =
      layer === 'risk' ? this.upImage(riskField(f, this.loadLb), 'risk')
      : layer === 'rain' ? this.upImage(f.rain, 'rain')
      : this.cellImage(f[layer], layer);
    this.images.set(key, c);
    return c;
  }

  private cellImage(val: Float32Array, layer: Layer): HTMLCanvasElement {
    const { cols, rows, n } = this.grid, near = this.fade;
    const c = document.createElement('canvas');
    c.width = cols;
    c.height = rows;
    const g = c.getContext('2d')!, img = g.createImageData(cols, rows), d = img.data, t = lut(layer), k = (LUT_N - 1) / LUT_MAX[layer];
    for (let i = 0; i < n; i++) {
      const j = Math.min(LUT_N - 1, Math.max(0, Math.round(val[i] * k))) * 4;
      d[i * 4] = t[j]; d[i * 4 + 1] = t[j + 1]; d[i * 4 + 2] = t[j + 2]; d[i * 4 + 3] = t[j + 3] * near[i];
    }
    g.putImageData(img, 0, 0);
    return c;
  }

  private upImage(val: Float32Array, layer: Layer): HTMLCanvasElement {
    const { cols, rows } = this.grid, near = this.fade, W = cols * UP, H = rows * UP;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const g = c.getContext('2d')!, img = g.createImageData(W, H), d = img.data, t = lut(layer), k = (LUT_N - 1) / LUT_MAX[layer];
    for (let y = 0; y < H; y++) {
      const gy = Math.min(rows - 1.001, Math.max(0, (y + 0.5) / UP - 0.5)), r0 = gy | 0, fy = gy - r0;
      for (let x = 0; x < W; x++) {
        const gx = Math.min(cols - 1.001, Math.max(0, (x + 0.5) / UP - 0.5)), c0 = gx | 0, fx = gx - c0, i = r0 * cols + c0;
        const v = (val[i] * (1 - fx) + val[i + 1] * fx) * (1 - fy) + (val[i + cols] * (1 - fx) + val[i + cols + 1] * fx) * fy;
        const nr = (near[i] * (1 - fx) + near[i + 1] * fx) * (1 - fy) + (near[i + cols] * (1 - fx) + near[i + cols + 1] * fx) * fy;
        const j = Math.min(LUT_N - 1, Math.max(0, Math.round(v * k))) * 4, o = (y * W + x) * 4;
        d[o] = t[j]; d[o + 1] = t[j + 1]; d[o + 2] = t[j + 2]; d[o + 3] = t[j + 3] * nr;
      }
    }
    g.putImageData(img, 0, 0);
    return c;
  }

  /** Fill every frame, then every image, current layer first, in idle slices. */
  warm(first: Layer) {
    const gen = ++this.generation, t0 = performance.now();
    let spent = 0;
    const order = [first, ...LAYERS.filter((l) => l !== first)];
    const step = () => {
      if (gen !== this.generation || this.disposed) return;
      const s0 = performance.now();
      while (performance.now() - s0 < 6) {
        const h = this.frames.findIndex((f) => !f);
        if (h >= 0) { this.frame(h); continue; }
        const layer = order.find((l) => this.missing(l) >= 0);
        if (!layer) {
          spent += performance.now() - s0;
          perf.warmMs = Math.round(spent);
          perf.warmWallMs = Math.round(performance.now() - t0);
          return;
        }
        this.image(layer, this.missing(layer));
      }
      spent += performance.now() - s0;
      idle(step);
    };
    idle(step);
  }

  private missing(layer: Layer): number {
    for (let h = 0; h < HOURS; h++) if (!this.images.has(layer + h)) return h;
    return -1;
  }

  dispose() {
    this.disposed = true;
    this.images.clear();
  }
}
