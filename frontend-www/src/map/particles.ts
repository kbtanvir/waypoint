/**
 * Wind streaks and snow flakes on a 2D canvas over the map, living only in the trip corridor.
 *
 * Positions are kept in lon/lat and projected each frame. The loop measures itself every 60
 * frames and sheds or adds particles to stay under ~6 ms. It stops while the map moves, when
 * the tab is hidden, and never runs under prefers-reduced-motion.
 */

import type { Map as MlMap } from 'maplibre-gl';
import type { Line } from '../core/geo';
import { sampleField } from '../core/field';
import type { Layer } from '../core/ramps';
import { perf } from '../app/perf';
import type { WeatherField } from '../app/weather';

const MAXP = 3000;
/** Wind streaks still drift at this speed in calm air, so a still hour shows the field is live. */
const WIND_FLOOR_MPH = 3;
/** Grid cells a wind streak moves per frame for each mph (plus the floor): 20 mph creeps, 45+ races. */
const WIND_CELLS_PER_MPH = 1 / 1200;
/** Share of a wind trail's alpha kept each frame: higher keeps slow streaks reading as lines. */
const WIND_TRAIL_KEEP = 0.9;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const gauss3 = () => Math.random() + Math.random() + Math.random() - 1.5;

export type ParticleInputs = {
  weather: WeatherField | null;
  layer: Layer;
  heatOn: boolean;
  hour: number;
  lines: Line[];
  phone: boolean;
};

export class Particles {
  private ctx: CanvasRenderingContext2D;
  private x = new Float64Array(MAXP);
  private y = new Float64Array(MAXP);
  private age = new Float32Array(MAXP);
  private life = new Float32Array(MAXP);
  private n = 0;
  private kind: Layer = 'wind';
  private raf = 0;
  private lastTs = 0;
  private budgetMs = 0;
  private budgetFrames = 0;
  private fpsFrames = 0;
  private fpsT0 = 0;
  private moving = false;
  private dpr = 1;

  constructor(private canvas: HTMLCanvasElement, private map: MlMap, private inputs: () => ParticleInputs) {
    this.ctx = canvas.getContext('2d')!;
    map.on('movestart', () => { this.moving = true; this.stop(); this.clear(); });
    map.on('moveend', () => { this.moving = false; this.reset(); });
    document.addEventListener('visibilitychange', () => (document.hidden ? this.stop() : this.reset()));
    reduceMotion.addEventListener('change', () => this.reset());
  }

  private animating(): boolean {
    const s = this.inputs();
    return !!s.weather && s.heatOn && !reduceMotion.matches && !document.hidden && !this.moving && (s.layer === 'wind' || s.layer === 'snow');
  }

  private target(): number {
    const s = this.inputs(), r = this.canvas.getBoundingClientRect();
    const per = s.layer === 'wind' ? 2600 : 2550;
    return Math.min(s.phone ? 170 : 800, Math.round((r.width * r.height) / per));
  }

  private resize() {
    const r = this.canvas.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    const w = Math.round(r.width * this.dpr), h = Math.round(r.height * this.dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
  }

  private clear() {
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  stop() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  /** Re-seed for the current layer and view. Call after any change of layer, data or size. */
  reset() {
    this.stop();
    this.resize();
    this.clear();
    const s = this.inputs();
    this.kind = s.layer;
    this.n = this.animating() ? this.target() : 0;
    for (let i = 0; i < this.n; i++) { this.respawn(i); this.age[i] = Math.random() * Math.max(this.life[i], 1); }
    perf.particles = this.n;
    if (this.n) { this.lastTs = 0; this.raf = requestAnimationFrame(this.tick); }
  }

  /** The hour changed: flakes that found no snow get another try. */
  hourChanged() {
    if (this.kind !== 'snow') return;
    for (let i = 0; i < this.n; i++) if (this.life[i] < 0) this.respawn(i);
  }

  private respawn(i: number) {
    const s = this.inputs(), w = s.weather!, g = w.grid, f = w.frame(s.hour);
    this.age[i] = 0;
    for (let k = 0; k < 4; k++) {
      // Spawn along a random route, scattered across the corridor.
      const line = s.lines[(Math.random() * s.lines.length) | 0];
      const [lon, lat] = line.pointAt(Math.random());
      const x = lon + gauss3() * 3 * g.cellLon, y = lat + gauss3() * 3 * g.cellLat;
      if (sampleField(g, g.band, x, y) < 0.35) continue;
      if (this.kind === 'wind') { this.x[i] = x; this.y[i] = y; this.life[i] = 40 + Math.random() * 50; return; }
      const v = sampleField(g, f.snow, x, y);
      if (v >= 0.5 && Math.random() < 0.25 + (v - 0.5) / 2) { this.x[i] = x; this.y[i] = y; this.life[i] = 20 + Math.random() * 30; return; }
    }
    this.life[i] = -1; // dormant: try again next frame
  }

  private tick = (ts: number) => {
    this.raf = requestAnimationFrame(this.tick);
    const dt = this.lastTs ? Math.min(3, (ts - this.lastTs) / 16.67) : 1;
    this.lastTs = ts;
    const t0 = performance.now(), s = this.inputs(), w = s.weather;
    if (!w) return this.stop();
    const g = w.grid, f = w.frame(s.hour), ctx = this.ctx, map = this.map, dpr = this.dpr;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'destination-in';
    ctx.fillStyle = this.kind === 'wind' ? `rgba(0,0,0,${WIND_TRAIL_KEEP})` : 'rgba(0,0,0,0.5)';
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.globalCompositeOperation = 'source-over';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    if (this.kind === 'wind') {
      const paths = [new Path2D(), new Path2D(), new Path2D()];
      for (let i = 0; i < this.n; i++) {
        if (++this.age[i] > this.life[i]) { this.respawn(i); continue; }
        const x = this.x[i], y = this.y[i];
        const u = sampleField(g, f.u, x, y), v = sampleField(g, f.v, x, y), sp = Math.hypot(u, v);
        // (floor + mph) * cells-per-mph grid cells a frame, along the wind's direction.
        const k = ((WIND_FLOOR_MPH + sp) / (sp || 1)) * WIND_CELLS_PER_MPH * dt;
        const nx = x + u * k * g.cellLon, ny = y - v * k * g.cellLat;
        const a = map.project([x, y]), b = map.project([nx, ny]);
        const p = paths[sp < 20 ? 0 : sp < 38 ? 1 : 2];
        p.moveTo(a.x, a.y);
        p.lineTo(b.x, b.y);
        this.x[i] = nx; this.y[i] = ny;
        if (sampleField(g, g.band, nx, ny) < 0.2) this.age[i] = this.life[i]; // left the corridor
      }
      ctx.lineWidth = 1;
      ctx.lineCap = 'round';
      [0.18, 0.34, 0.6].forEach((alpha, b) => { ctx.strokeStyle = `rgba(255,255,255,${alpha})`; ctx.stroke(paths[b]); });
    } else {
      ctx.fillStyle = 'rgba(255,255,255,0.7)';
      for (let i = 0; i < this.n; i++) {
        if (this.life[i] < 0 || ++this.age[i] > this.life[i]) { this.respawn(i); continue; }
        const x = this.x[i], y = this.y[i];
        const u = sampleField(g, f.u, x, y), v = sampleField(g, f.v, x, y);
        this.x[i] = x + (u * 0.0003 + Math.sin(this.age[i] * 0.15 + i) * 0.0125) * dt * g.cellLon;
        this.y[i] = y - (v * 0.0003 + 0.0225) * dt * g.cellLat;
        const p = map.project([this.x[i], this.y[i]]);
        ctx.fillRect(p.x - 0.9, p.y - 0.9, 1.8, 1.8);
        if (sampleField(g, f.snow, this.x[i], this.y[i]) < 0.5 || sampleField(g, g.band, this.x[i], this.y[i]) < 0.2) this.age[i] = this.life[i];
      }
    }

    // Measure and adapt: keep the step under ~6 ms.
    this.budgetMs += performance.now() - t0;
    this.budgetFrames++;
    this.fpsFrames++;
    if (!this.fpsT0) this.fpsT0 = ts;
    if (ts - this.fpsT0 > 1000) { perf.fps = Math.round((this.fpsFrames * 1000) / (ts - this.fpsT0)); this.fpsFrames = 0; this.fpsT0 = ts; }
    if (this.budgetFrames === 60) {
      perf.particleMs = +(this.budgetMs / 60).toFixed(2);
      const cap = this.target();
      if (perf.particleMs > 6 && this.n > 150) this.n = Math.round(this.n * 0.8);
      else if (perf.particleMs < 2.5 && this.n < cap) {
        const n0 = this.n;
        this.n = Math.min(cap, Math.round(this.n * 1.1) + 1);
        for (let i = n0; i < this.n; i++) this.respawn(i);
      }
      perf.particles = this.n;
      this.budgetMs = 0;
      this.budgetFrames = 0;
    }
  };
}
