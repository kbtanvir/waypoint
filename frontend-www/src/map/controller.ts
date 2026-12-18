/**
 * Everything on the map, driven imperatively so slider moves never go through React:
 * the weather field (a canvas source swapped from cached images), the routes, checkpoints,
 * route tags, the truck and its glowing segment, the particles and the readout pill.
 */

import maplibregl, { type CanvasSource, type GeoJSONSource, type Map as MlMap, type Marker } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { Recommendation, Route } from '../api/generated/waypoint';
import { gridCorners, sampleField } from '../core/field';
import { HOUR_MS } from '../core/format';
import { bounds, Line, type LonLat } from '../core/geo';
import type { Layer } from '../core/ramps';
import { fmtRain } from '../core/ramps';
import { bandLevel, classify, LEVEL_COLORS, LEVELS } from '../core/rules';
import { routeTag, routeTagShort } from '../core/words';
import { perf, recordSwap } from '../app/perf';
import { hourStore } from '../app/store';
import { UP, type WeatherField } from '../app/weather';
import { Particles } from './particles';
import { END_R, placeEnd, placeTag, rectAt, type Pt, type Rect, type Size } from './layout';

const STYLES = {
  dark: 'https://tiles.openfreemap.org/styles/dark',
  light: 'https://tiles.openfreemap.org/styles/positron',
};
const THEME = {
  dark: { hi: '#f8fafc', casing: '#05080c', accent: '#3a9cbd' },
  light: { hi: '#1c2733', casing: '#ffffff', accent: '#176b87' },
};
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

export type Padding = { top: number; right: number; bottom: number; left: number };

export type MapView = {
  routes: Route[];
  rec: Recommendation;
  selected: number;
  cp: number;
  departMs: number;
  frameStartMs: number;
  origin: string;
  destination: string;
};

export type Callbacks = { onSelect(i: number): void; onInspect(j: number): void };

type Pill = { layer: Layer; heatOn: boolean; rainUnit: 'in' | 'mm'; loadLb: number };

const fc = (features: GeoJSON.Feature[]): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features });
const lineF = (coords: LonLat[], props: Record<string, unknown> = {}): GeoJSON.Feature => ({
  type: 'Feature', properties: props, geometry: { type: 'LineString', coordinates: coords },
});

/** Diagonal hatch tiles for Severe and No Travel: colour is never the only cue. */
function hatch(size: number, stripe: number, base: string, line: string) {
  const hex = (h: string) => [1, 3, 5].map((k) => parseInt(h.slice(k, k + 2), 16));
  const a = hex(base), b = hex(line), data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const c = (x + y) % size < stripe ? b : a, o = (y * size + x) * 4;
    data.set([c[0], c[1], c[2], 255], o);
  }
  return { width: size, height: size, data };
}

export class MapController {
  readonly map: MlMap;
  private dark = true;
  private view: MapView | null = null;
  private lines: Line[] = [];
  private weather: WeatherField | null = null;
  private fieldCanvas: HTMLCanvasElement | null = null;
  private pillState: Pill = { layer: 'wind', heatOn: true, rainUnit: 'in', loadLb: 0 };
  private particles: Particles;
  private tags: Marker[] = [];
  private cities: Marker[] = [];
  private truck: Marker;
  private ready = false;
  private haloRaf = 0;
  private pointerType = 'mouse';
  private pillTimer = 0;
  private lastFitKey = '';
  private tagRoutes: number[] = [];
  /** The map area no panel covers, in container pixels, from the last fit. */
  private area: Rect | null = null;
  /** The basemap's place-label filters, before we hide the names our own labels repeat. */
  private placeFilters = new Map<string, maplibregl.FilterSpecification | undefined>();

  constructor(container: HTMLElement, particleCanvas: HTMLCanvasElement, private pill: HTMLElement, private cb: Callbacks, dark: boolean) {
    this.dark = dark;
    this.map = new maplibregl.Map({
      container,
      style: dark ? STYLES.dark : STYLES.light,
      center: [-85, 42],
      zoom: 5,
      dragRotate: false,
      pitchWithRotate: false,
      attributionControl: false, // credited in the page footer
    });
    this.map.touchZoomRotate.disableRotation();
    this.map.on('style.load', () => this.install());
    this.map.on('moveend', () => this.layout());
    // The basemap references a few sprite icons it does not ship; give them an empty image.
    this.map.on('styleimagemissing', (e) => {
      if (!this.map.hasImage(e.id)) this.map.addImage(e.id, { width: 1, height: 1, data: new Uint8Array(4) });
    });

    const el = document.createElement('div');
    el.className = 'truck';
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML = '<svg viewBox="-12 -12 24 24" width="24" height="24"><circle r="10" /><path d="M-5 -4h6v7h-6zM1 -1h3l2 2v2h-5z" fill="#fff"/></svg>';
    this.truck = new maplibregl.Marker({ element: el });

    this.particles = new Particles(particleCanvas, this.map, () => ({
      weather: this.weather,
      layer: this.pillState.layer,
      heatOn: this.pillState.heatOn,
      hour: hourStore.get(),
      lines: this.lines,
      phone: matchMedia('(max-width:700px), (max-aspect-ratio:1/1)').matches,
    }));

    this.map.on('click', (e) => this.onClick(e.point, e.lngLat));
    this.map.on('mousemove', (e) => this.pointerType === 'mouse' && this.showPill(e.point, e.lngLat));
    container.addEventListener('pointerdown', (e) => (this.pointerType = e.pointerType));
    container.addEventListener('pointermove', (e) => (this.pointerType = e.pointerType));
    container.addEventListener('pointerleave', () => this.hidePill());
    for (const id of ['route-hit', 'cp-hit']) {
      this.map.on('mouseenter', id, () => (this.map.getCanvas().style.cursor = 'pointer'));
      this.map.on('mouseleave', id, () => (this.map.getCanvas().style.cursor = ''));
    }
    hourStore.subscribe(() => this.onHour());
    reduceMotion.addEventListener('change', () => this.placeTruck());
  }

  // ---- style --------------------------------------------------------------------------------

  setTheme(dark: boolean) {
    if (dark === this.dark) return;
    this.dark = dark;
    this.ready = false;
    this.map.setStyle(dark ? STYLES.dark : STYLES.light);
  }

  /** (Re)install our sources and layers; runs on every style load. */
  private install() {
    const m = this.map, t = this.dark ? THEME.dark : THEME.light;
    if (this.dark) this.tuneDarkBasemap();
    m.addImage('pat3', hatch(9, 3, '#dc2626', '#7f1d1d'));
    m.addImage('pat4', hatch(8, 3, '#881337', '#fecdd3'));

    m.addSource('routes', { type: 'geojson', data: fc([]) });
    m.addSource('sel', { type: 'geojson', data: fc([]) });
    m.addSource('segs', { type: 'geojson', data: fc([]) });
    m.addSource('halo', { type: 'geojson', data: fc([]) });
    m.addSource('cps', { type: 'geojson', data: fc([]) });
    m.addSource('ends', { type: 'geojson', data: fc([]) });

    const notSel = ['!=', ['get', 'sel'], true] as maplibregl.FilterSpecification;
    m.addLayer({ id: 'other-case', type: 'line', source: 'routes', filter: notSel, layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': t.casing, 'line-opacity': 0.45, 'line-width': 5.5 } });
    m.addLayer({ id: 'other-line', type: 'line', source: 'routes', filter: notSel, layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': t.hi, 'line-opacity': 0.55, 'line-width': 2.5, 'line-dasharray': [2.5, 2] } });
    // The selected route wears the accent as an outer ring, the same accent as its card.
    m.addLayer({ id: 'sel-accent', type: 'line', source: 'sel', layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': t.accent, 'line-opacity': 0.95, 'line-width': 15 } });
    m.addLayer({ id: 'sel-case', type: 'line', source: 'sel', layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': t.casing, 'line-opacity': 0.8, 'line-width': 11 } });
    m.addLayer({ id: 'halo', type: 'line', source: 'halo', layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': ['get', 'color'], 'line-width': 24, 'line-blur': 10, 'line-opacity': 0.9 } });
    m.addLayer({ id: 'sel-line', type: 'line', source: 'sel', layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': t.hi, 'line-width': 5 } });
    m.addLayer({ id: 'sel-segs', type: 'line', source: 'segs', filter: ['<', ['get', 'level'], 3], layout: { 'line-join': 'round' },
      paint: { 'line-color': ['match', ['get', 'level'], 1, LEVEL_COLORS[1], LEVEL_COLORS[2]], 'line-width': 5 } });
    m.addLayer({ id: 'sel-segs-hatch', type: 'line', source: 'segs', filter: ['>=', ['get', 'level'], 3], layout: { 'line-join': 'round' },
      paint: { 'line-pattern': ['match', ['get', 'level'], 3, 'pat3', 'pat4'], 'line-width': 6 } });
    m.addLayer({ id: 'route-hit', type: 'line', source: 'routes', paint: { 'line-color': '#000', 'line-opacity': 0, 'line-width': 22 } });
    m.addLayer({ id: 'ends', type: 'circle', source: 'ends',
      paint: { 'circle-radius': 5.5, 'circle-color': t.hi, 'circle-stroke-color': t.casing, 'circle-stroke-width': 2 } });
    const level = ['get', 'level'] as maplibregl.ExpressionSpecification, on = ['get', 'on'] as maplibregl.ExpressionSpecification;
    m.addLayer({ id: 'cp-dots', type: 'circle', source: 'cps', paint: {
      'circle-radius': ['case', on, 6, ['>', level, 0], 4.5, 3],
      'circle-color': ['case', on, t.accent, ['>', level, 0], ['match', level, 1, LEVEL_COLORS[1], 2, LEVEL_COLORS[2], 3, LEVEL_COLORS[3], LEVEL_COLORS[4]], t.casing],
      'circle-stroke-color': ['case', ['any', on, ['>', level, 0]], t.casing, t.hi],
      'circle-stroke-width': ['case', on, 2.5, 1.4],
    } });
    m.addLayer({ id: 'cp-hit', type: 'circle', source: 'cps', paint: { 'circle-radius': 10, 'circle-opacity': 0 } });

    this.placeFilters.clear();
    for (const l of m.getStyle().layers) {
      if (l.type === 'symbol' && l['source-layer'] === 'place' && !/state|country/.test(l.id)) this.placeFilters.set(l.id, l.filter);
    }

    this.ready = true;
    this.hideDuplicatePlaces();
    if (this.weather) this.installField();
    this.renderRoutes();
    this.drawField();
  }

  private tuneDarkBasemap() {
    // A desaturated dark basemap: water a few shades bluer than land, borders thin and light.
    const m = this.map, set = (id: string, k: string, v: unknown) => m.getLayer(id) && m.setPaintProperty(id, k, v);
    set('background', 'background-color', '#1d232a');
    set('water', 'fill-color', '#0d1a2a');
    set('waterway', 'line-color', '#0d1a2a');
    for (const id of ['boundary_state', 'boundary_country_z0-4', 'boundary_country_z5-']) {
      set(id, 'line-color', '#a5b1bd');
      set(id, 'line-opacity', 0.35);
    }
    for (const l of m.getStyle().layers) {
      if (l.type === 'symbol' && l.id.startsWith('place')) set(l.id, 'text-color', '#8b98a5');
      if (l.type === 'fill' && (l.id.startsWith('landuse') || l.id.startsWith('landcover'))) set(l.id, 'fill-opacity', 0.25);
    }
  }

  /** Weather goes above the basemap's fills and lines and under its trailing labels. */
  private labelsBeforeId(): string | undefined {
    const layers = this.map.getStyle().layers;
    let lastNonSymbol = -1;
    layers.forEach((l, i) => { if (l.type !== 'symbol' && !['other-case', 'route-hit'].includes(l.id) && !this.ours(l.id)) lastNonSymbol = i; });
    return layers.slice(lastNonSymbol + 1).find((l) => l.type === 'symbol' && !this.ours(l.id))?.id;
  }

  private ours(id: string) {
    return ['field', 'other-case', 'other-line', 'sel-accent', 'sel-case', 'halo', 'sel-line', 'sel-segs', 'sel-segs-hatch', 'route-hit', 'ends', 'cp-dots', 'cp-hit'].includes(id);
  }

  // ---- weather field ------------------------------------------------------------------------

  setWeather(w: WeatherField | null) {
    this.weather = w;
    if (!w) {
      this.fieldCanvas = null;
      if (this.ready && this.map.getLayer('field')) { this.map.removeLayer('field'); this.map.removeSource('field'); }
      this.particles.reset();
      return;
    }
    this.fieldCanvas = document.createElement('canvas');
    this.fieldCanvas.width = w.grid.cols * UP;
    this.fieldCanvas.height = w.grid.rows * UP;
    if (this.ready) this.installField();
    this.drawField();
    this.particles.reset();
  }

  private installField() {
    const m = this.map, w = this.weather!;
    if (m.getLayer('field')) m.removeLayer('field');
    if (m.getSource('field')) m.removeSource('field');
    m.addSource('field', { type: 'canvas', canvas: this.fieldCanvas!, coordinates: gridCorners(w.grid), animate: false });
    m.addLayer({ id: 'field', type: 'raster', source: 'field',
      paint: { 'raster-resampling': 'linear', 'raster-fade-duration': 0, 'raster-opacity': 1 } }, this.labelsBeforeId());
  }

  setLayer(p: Pill) {
    const changed = p.layer !== this.pillState.layer || p.heatOn !== this.pillState.heatOn || p.loadLb !== this.pillState.loadLb;
    this.pillState = p;
    this.hidePill();
    if (changed) { this.drawField(); this.particles.reset(); }
  }

  /** Swap the field to the current layer and hour: one drawImage of a cached image. */
  drawField() {
    const c = this.fieldCanvas, w = this.weather;
    if (!c || !w) return;
    const t0 = performance.now(), g = c.getContext('2d')!;
    g.clearRect(0, 0, c.width, c.height);
    if (this.pillState.heatOn) {
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';
      g.drawImage(w.image(this.pillState.layer, hourStore.get()), 0, 0, c.width, c.height);
    }
    recordSwap(performance.now() - t0);
    const src = this.ready ? (this.map.getSource('field') as CanvasSource | undefined) : undefined;
    if (src) {
      // Upload the canvas once, on the next render, then stop re-reading it.
      src.play();
      this.map.once('render', () => src.pause());
    }
  }

  // ---- routes -------------------------------------------------------------------------------

  setView(v: MapView) {
    const linesChanged = !this.view || this.view.routes !== v.routes;
    const placesChanged = !this.view || this.view.origin !== v.origin || this.view.destination !== v.destination;
    this.view = v;
    if (placesChanged) this.hideDuplicatePlaces();
    if (linesChanged) this.lines = v.routes.map((r) => new Line(r.geometry as LonLat[]));
    this.renderRoutes();
    if (linesChanged) this.particles.reset();
  }

  private renderRoutes() {
    const v = this.view;
    if (!v || !this.ready) return;
    const m = this.map, sel = v.routes[v.selected], line = this.lines[v.selected];
    (m.getSource('routes') as GeoJSONSource).setData(fc(v.routes.map((r, i) => lineF(r.geometry as LonLat[], { i, sel: i === v.selected }))));
    (m.getSource('sel') as GeoJSONSource).setData(fc([lineF(sel.geometry as LonLat[])]));
    (m.getSource('segs') as GeoJSONSource).setData(fc(sel.checkpoints.filter((c) => c.risk.level > 0).map((c) =>
      lineF(line.slice(c.mile / sel.miles, Math.min(1, (c.mile + c.miles) / sel.miles)), { level: c.risk.level }))));
    (m.getSource('cps') as GeoJSONSource).setData(fc(sel.checkpoints.map((c, j) => ({
      type: 'Feature', properties: { j, level: c.risk.level, on: j === v.cp },
      geometry: { type: 'Point', coordinates: c.position },
    }))));
    const a = sel.geometry[0], b = sel.geometry[sel.geometry.length - 1];
    (m.getSource('ends') as GeoJSONSource).setData(fc([a, b].map((p) => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: p } }))));
    perf.drawn = { routes: v.routes.map((r) => r.name), selected: v.selected, checkpoints: sel.checkpoints.length, ends: [a, b] };
    this.renderTags();
    this.renderCities(a as LonLat, b as LonLat);
    this.placeTruck();
    this.layout();
  }

  /** Our endpoint labels name the cities: hide the basemap's own label for them. */
  private hideDuplicatePlaces() {
    const v = this.view;
    if (!v || !this.ready) return;
    const names = [v.origin, v.destination].map((s) => s.split(',')[0].trim()).filter(Boolean);
    const not = ['!', ['in', ['get', 'name'], ['literal', names]]] as maplibregl.ExpressionSpecification;
    for (const [id, base] of this.placeFilters) {
      if (this.map.getLayer(id)) this.map.setFilter(id, (base ? ['all', base, not] : not) as maplibregl.FilterSpecification);
    }
  }

  /** Endpoint labels beside their ends, away from the route; tags along their routes, clear of both and of each other. */
  private layout() {
    const v = this.view;
    if (!v || !this.ready || !this.lines.length) return;
    const m = this.map, c = m.getContainer(), W = c.clientWidth, H = c.clientHeight;
    const full: Rect = { x0: 4, y0: 4, x1: W - 4, y1: H - 4 };
    const f = this.area;
    // Tags stay above and below the panels (the fit's free band), and may use the full width.
    const area: Rect = f ? { x0: 4, y0: Math.max(4, f.y0 - 8), x1: W - 4, y1: Math.min(H - 4, f.y1 + 8) } : full;
    const px = (p: LonLat): Pt => { const q = m.project(p as [number, number]); return { x: q.x, y: q.y }; };
    const size = (el: HTMLElement): Size => ({ w: el.offsetWidth, h: el.offsetHeight });
    const line = this.lines[v.selected], a = px(line.pointAt(0)), b = px(line.pointAt(1));
    const end = { w: END_R * 2, h: END_R * 2 };
    const taken: Rect[] = [rectAt(a, end), rectAt(b, end)];
    // The selected route itself: labels and tags must not sit on the line the driver follows.
    for (let k = 1; k < 25; k++) taken.push(rectAt(px(line.pointAt(k / 25)), { w: 10, h: 10 }));
    ([[0, a, px(line.pointAt(0.08))], [1, b, px(line.pointAt(0.92))]] as const).forEach(([k, at, toward]) => {
      const mk = this.cities[k];
      if (!mk) return;
      const s = size(mk.getElement()), ctr = placeEnd(at, toward, s, taken, full);
      mk.setOffset([ctr.x - at.x, ctr.y - at.y]);
      taken.push(rectAt(ctr, s));
    });
    const mids = this.lines.map((l) => l.pointAt(0.5)[1]);
    const top = mids.indexOf(Math.max(...mids));
    this.tags.forEach((mk, k) => {
      const i = this.tagRoutes[k], l = this.lines[i], s = size(mk.getElement());
      const t = placeTag((fr) => px(l.pointAt(fr)), s, i === top, taken, area);
      const p = px(l.pointAt(t.frac));
      mk.setLngLat(l.pointAt(t.frac) as [number, number]).setOffset([0, t.dy]);
      taken.push(rectAt({ x: p.x, y: p.y + t.dy }, s));
    });
  }

  private renderTags() {
    const v = this.view!;
    this.tags.forEach((t) => t.remove());
    this.tagRoutes = [];
    this.tags = v.routes.flatMap((r, i) => {
      if (i === v.selected) return [];
      const el = document.createElement('button');
      el.className = `tag${r.summary.noTravelMi > 0 ? ' out' : ''}${i === v.rec.winner ? ' win' : ''}`;
      // Narrow maps get the short tag; the full words stay in its name and tooltip.
      const full = routeTag(v.routes, v.rec, i, v.selected);
      el.textContent = this.map.getContainer().clientWidth < 560 ? routeTagShort(v.routes, v.rec, i, v.selected) : full;
      el.title = full;
      el.setAttribute('aria-label', `Select ${full}`);
      el.addEventListener('click', (e) => { e.stopPropagation(); this.cb.onSelect(i); });
      this.tagRoutes.push(i);
      return [new maplibregl.Marker({ element: el }).setLngLat(this.lines[i].pointAt(0.5)).addTo(this.map)]; // layout() places it
    });
  }

  private renderCities(a: LonLat, b: LonLat) {
    const v = this.view!;
    this.cities.forEach((c) => c.remove());
    const city = (text: string, at: LonLat) => {
      const el = document.createElement('div');
      el.className = 'city';
      el.textContent = text;
      return new maplibregl.Marker({ element: el }).setLngLat(at).addTo(this.map); // layout() places it
    };
    this.cities = [city(v.origin, a), city(v.destination, b)];
  }

  // ---- time: truck and its glowing segment --------------------------------------------------

  private onHour() {
    this.drawField();
    this.placeTruck();
    this.particles.hourChanged();
  }

  /** Road miles reached `min` minutes after departure, from the checkpoints' ETAs. */
  private mileAt(route: Route, min: number): number {
    const cps = route.checkpoints;
    const pts = [...cps.map((c) => [c.etaMin, c.mile]), [route.durationMin, route.miles]];
    for (let k = 1; k < pts.length; k++) {
      if (min <= pts[k][0]) {
        const [t0, m0] = pts[k - 1], [t1, m1] = pts[k];
        return m0 + ((min - t0) / (t1 - t0 || 1)) * (m1 - m0);
      }
    }
    return route.miles;
  }

  private placeTruck() {
    const v = this.view;
    if (!v || !this.ready) return;
    const sel = v.routes[v.selected], minutes = (v.frameStartMs + hourStore.get() * HOUR_MS - v.departMs) / 60e3;
    const halo = this.map.getSource('halo') as GeoJSONSource | undefined;
    if (minutes < 0 || minutes > sel.durationMin) {
      this.truck.remove();
      halo?.setData(fc([]));
      this.breathe(false);
      return;
    }
    const mile = this.mileAt(sel, minutes), line = this.lines[v.selected];
    this.truck.setLngLat(line.pointAt(mile / sel.miles)).addTo(this.map);
    const cp = sel.checkpoints.find((c) => mile >= c.mile && mile < c.mile + c.miles) ?? sel.checkpoints[sel.checkpoints.length - 1];
    const color = cp.risk.level ? LEVEL_COLORS[cp.risk.level] : (this.dark ? THEME.dark : THEME.light).accent;
    halo?.setData(fc([lineF(line.slice(cp.mile / sel.miles, Math.min(1, (cp.mile + cp.miles) / sel.miles)), { color })]));
    this.breathe(true);
  }

  /** The halo breathes slowly; off under reduced motion and while the tab is hidden. */
  private breathe(on: boolean) {
    cancelAnimationFrame(this.haloRaf);
    if (!on || reduceMotion.matches || !this.ready) {
      if (this.ready && this.map.getLayer('halo')) this.map.setPaintProperty('halo', 'line-opacity', 0.9);
      return;
    }
    let last = 0;
    const loop = (ts: number) => {
      this.haloRaf = requestAnimationFrame(loop);
      if (document.hidden || ts - last < 80) return;
      last = ts;
      const a = 0.7 + 0.2 * Math.cos((ts / 2400) * 2 * Math.PI);
      if (this.map.getLayer('halo')) this.map.setPaintProperty('halo', 'line-opacity', a);
    };
    this.haloRaf = requestAnimationFrame(loop);
  }

  // ---- interaction --------------------------------------------------------------------------

  private onClick(point: maplibregl.Point, at: maplibregl.LngLat) {
    if (this.pointerType !== 'mouse') {
      this.showPill(point, at);
      clearTimeout(this.pillTimer);
      this.pillTimer = window.setTimeout(() => this.hidePill(), 2500);
    }
    if (!this.ready) return;
    const hits = this.map.queryRenderedFeatures(point, { layers: ['cp-hit', 'route-hit'] });
    const cp = hits.find((f) => f.layer.id === 'cp-hit'), route = hits.find((f) => f.layer.id === 'route-hit');
    if (cp) this.cb.onInspect(cp.properties.j as number);
    else if (route) this.cb.onSelect(route.properties.i as number);
  }

  private hidePill() {
    this.pill.hidden = true;
  }

  /** The value under the pointer, from the same bilinear sample as the field. */
  private showPill(point: maplibregl.Point, at: maplibregl.LngLat) {
    const w = this.weather, s = this.pillState;
    if (!w || !s.heatOn) return this.hidePill();
    const g = w.grid, f = w.frame(hourStore.get()), at2 = (arr: Float32Array) => sampleField(g, arr, at.lng, at.lat);
    let text: string;
    if (s.layer === 'rain') {
      const v = at2(f.rain);
      text = fmtRain(Math.max(0, v), s.rainUnit) + (v < 0.01 ? ' · dry' : v < 0.1 ? ' · light' : ` · ${LEVELS[bandLevel('rain', v)]}`);
    } else if (s.layer === 'wind') text = `${Math.round(at2(f.wind))} mph`;
    else if (s.layer === 'snow') text = `${Math.max(0, at2(f.snow)).toFixed(1)} in/hr snow`;
    else {
      const r = classify({ wind: Math.round(at2(f.wind)), rain: Math.round(at2(f.rain) * 100) / 100, snow: Math.round(at2(f.snow) * 10) / 10 }, s.loadLb);
      text = `${LEVELS[r.level]} risk`;
    }
    this.pill.textContent = text;
    this.pill.style.left = `${point.x}px`;
    this.pill.style.top = `${point.y}px`;
    this.pill.hidden = false;
  }

  // ---- framing ------------------------------------------------------------------------------

  /** Frame every route in the part of the map no panel covers. Skips a fit identical to the last. */
  fit(padding: Padding, force = false) {
    const v = this.view;
    if (!v) return;
    const key = JSON.stringify([padding, v.routes.map((r) => r.id + r.geometry.length)]);
    if (!force && key === this.lastFitKey) return;
    this.lastFitKey = key;
    const [sw, ne] = bounds(v.routes.map((r) => r.geometry as LonLat[]));
    const c = this.map.getContainer();
    // Keep the padding inside the canvas, or MapLibre refuses to fit.
    const maxH = c.clientWidth - 40, maxV = c.clientHeight - 40;
    const scale = (a: number, b: number, max: number) => (a + b > max ? max / (a + b) : 1);
    const kh = scale(padding.left, padding.right, maxH), kv = scale(padding.top, padding.bottom, maxV);
    this.area = { x0: padding.left * kh, y0: padding.top * kv, x1: c.clientWidth - padding.right * kh, y1: c.clientHeight - padding.bottom * kv };
    this.map.fitBounds([sw, ne], {
      padding: { top: padding.top * kv, bottom: padding.bottom * kv, left: padding.left * kh, right: padding.right * kh },
      duration: 0,
    });
  }

  resize() {
    this.map.resize();
    this.layout();
    this.particles.reset();
  }
}
