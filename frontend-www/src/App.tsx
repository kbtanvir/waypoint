import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TripInputRequest, TripResponse } from './api/generated/waypoint';
import { ApiError, fetchDefaults, fetchFrames, fetchHealth, fetchPlan } from './app/api';
import { readDeepLinks } from './app/deeplinks';
import { PHONE_QUERY, useMedia } from './app/hooks';
import { perf } from './app/perf';
import { hourStore } from './app/store';
import { WeatherField } from './app/weather';
import { HOUR_MS } from './core/format';
import type { Layer } from './core/ramps';
import { MapController, type Padding } from './map/controller';
import { RoutePanel } from './ui/RoutePanel';
import { Drawer } from './ui/Drawer';
import { Inspector } from './ui/Inspector';
import { LayerPanel } from './ui/LayerPanel';
import { TimeBar } from './ui/TimeBar';
import { hasWebGL } from './map/webgl';

const LABEL_ROOM = 70;

const bottomOf = (stage: DOMRect, sel: string) => {
  const b = document.querySelector(sel)?.getBoundingClientRect();
  return b && b.height ? b.bottom - stage.top : 0;
};

/** The part of the map no panel covers, as fitBounds padding. */
/** Waits before each retry of a failed heatmap request: soon at first, then backing off. */
const FRAMES_RETRY_MS = [3000, 6000, 12000, 30000, 60000];

function freePadding(phone: boolean, drawer: boolean): Padding {
  const stage = document.querySelector('.stage')!.getBoundingClientRect();
  if (!phone) {
    const dw = Math.min(660, stage.width * 0.48);
    // Left of the free area: the route panel's measured right edge, plus room for the
    // origin's label, which is centred under its dot. Right: the legend or the drawer, plus
    // room for the destination's label.
    const card = document.getElementById('decide')?.getBoundingClientRect();
    const cardRight = card && card.width ? card.right - stage.left : 350;
    const panelRight = drawer ? dw : 0;
    // Room for the city labels, unless the map between the panels is too narrow to spare it.
    const room = stage.width - cardRight - panelRight - 2 * (24 + LABEL_ROOM) >= 240 ? 24 + LABEL_ROOM : 12;
    // The layer bar and the slim legend only cover a band along the top right.
    const top = drawer ? 24 : Math.max(bottomOf(stage, '.layers'), bottomOf(stage, '.scale')) + 12;
    return { left: cardRight + room, top, bottom: 84, right: panelRight + room };
  }
  const top = Math.max(bottomOf(stage, '.layers'), bottomOf(stage, '.scale')) + 8;
  // One bottom sheet at a time: the route panel, or the inspector in its place.
  const dec = (document.getElementById('decide') ?? document.querySelector('.inspect:not(.docked)'))?.getBoundingClientRect();
  const free = dec && dec.height ? dec.top - stage.top - 8 : stage.height - 64;
  return { left: 46, right: 90, top, bottom: stage.height - Math.max(free, top + 120) };
}

const describe = (e: unknown) => (e instanceof ApiError ? e.message : 'Could not reach the server.');

export function App() {
  const links = useMemo(() => readDeepLinks(location.search), []);
  const phone = useMedia(PHONE_QUERY);
  const [dark, setDark] = useState(!links.light);
  const [input, setInput] = useState<TripInputRequest | null>(null);
  const [plan, setPlan] = useState<TripResponse | null>(null);
  const [weather, setWeather] = useState<WeatherField | null>(null);
  const [selected, setSelected] = useState(0);
  const [cp, setCp] = useState(-1);
  const [layer, setLayer] = useState<Layer>(links.layer ?? 'wind');
  const [heatOn, setHeatOn] = useState(true);
  const [rainUnit, setRainUnit] = useState<'in' | 'mm'>(links.mm ? 'mm' : 'in');
  const [drawer, setDrawer] = useState(links.drawer);
  const [rulesOpen, setRulesOpen] = useState(links.rules);
  const [playing, setPlaying] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The heatmap is extra: when its request fails, the routes stay up and it quietly retries.
  const [framesTry, setFramesTry] = useState(0);
  const [weatherDown, setWeatherDown] = useState(false);
  const [busy, setBusy] = useState(true);

  const mapEl = useRef<HTMLDivElement>(null), particlesEl = useRef<HTMLCanvasElement>(null), pillEl = useRef<HTMLDivElement>(null);
  const ctl = useRef<MapController | null>(null);
  // The demo storm is offered only when the server runs on live sources: on the fakes it is already the demo.
  const [serverLive, setServerLive] = useState(false);
  // Without WebGL there is no map, but the plan, the card, the drawer and the numbers all still work.
  const [noMap, setNoMap] = useState(() => !hasWebGL());
  const firstPlan = useRef(true), framesKey = useRef(''), focusSeg = useRef(false), loadEditT0 = useRef(0);

  const select = useCallback((i: number) => { setSelected(i); setCp(-1); }, []);
  // The route whose Details opened the numbers: focus goes back to its badge on close.
  const detailsFrom = useRef(-1);
  const openDetails = useCallback((i: number) => { detailsFrom.current = i; select(i); setDrawer(true); }, [select]);
  const inspect = useCallback((i: number, j: number, focus = false) => { setSelected(i); setCp(j); focusSeg.current = focus; }, []);

  // ---- map ----
  useEffect(() => {
    if (noMap) return;
    let c: MapController;
    try {
      c = new MapController(mapEl.current!, particlesEl.current!, pillEl.current!, {
        onSelect: (i) => select(i),
        onInspect: (j) => setCp(j),
      }, !links.light);
    } catch (e) {
      console.error(e);
      setNoMap(true);
      return;
    }
    ctl.current = c;
    return () => { ctl.current = null; c.map.remove(); };
  }, [select, links, noMap]);

  // ---- boot: defaults + deep links ----
  useEffect(() => {
    hourStore.set(Math.max(0, Math.min(48, Math.round(links.hour ?? 0))));
    fetchHealth().then((h) => setServerLive(h.routing === 'live' || h.weather === 'live'), () => {});
    fetchDefaults().then((d) => {
      setInput({
        origin: d.origin,
        destination: d.destination,
        departAt: new Date(Date.parse(d.departAt) + (links.dep ?? 0) * HOUR_MS).toISOString(),
        loadLb: links.load ?? d.loadLb,
        spacingMi: links.spacing ?? (d.spacingMi as 10 | 25 | 50),
        ...(links.demo ? { demo: true } : {}),
      });
    }, (e) => { setError(describe(e)); setBusy(false); });
  }, [links]);

  // ---- the plan: routes, checkpoints, recommendation ----
  useEffect(() => {
    if (!input) return;
    const ac = new AbortController();
    setBusy(true);
    fetchPlan(input, ac.signal).then((p) => {
      setError(null);
      setPlan(p);
      const rec = p.recommendation;
      if (firstPlan.current) {
        firstPlan.current = false;
        if (links.cp) { setSelected(links.cp[0]); setCp(links.cp[1]); }
        else { setSelected(links.route !== undefined && p.routes[links.route] ? links.route : rec.selected); setCp(-1); }
        requestAnimationFrame(() => (perf.bootMs = Math.round(performance.now())));
      } else {
        setSelected(rec.selected);
        setCp(-1);
        if (loadEditT0.current) {
          const t0 = loadEditT0.current;
          loadEditT0.current = 0;
          requestAnimationFrame(() => (perf.loadEditMs = Math.round(performance.now() - t0)));
        }
      }
    }, (e) => { if (!ac.signal.aborted) setError(describe(e)); }).finally(() => !ac.signal.aborted && setBusy(false));
    return () => ac.abort();
  }, [input, links]);

  // ---- the heatmap frames: a second request, after the routes are on screen ----
  useEffect(() => {
    if (!plan || !input || noMap) return;
    const key = `${input.origin}|${input.destination}|${plan.trip.frameStart}|${input.demo ? 'demo' : ''}`;
    if (key === framesKey.current) return;
    framesKey.current = key;
    const ac = new AbortController(), t0 = performance.now();
    let retry = 0;
    fetchFrames(input, ac.signal).then((res) => {
      setWeatherDown(false);
      const w = new WeatherField(res, input.loadLb);
      const f0 = performance.now();
      w.image(layer, hourStore.get());
      perf.firstFieldMs = +(performance.now() - f0).toFixed(1);
      setWeather((old) => { old?.dispose(); return w; });
      requestAnimationFrame(() => (perf.framesMs = Math.round(performance.now() - t0)));
      w.warm(layer);
    }, () => {
      if (ac.signal.aborted) return;
      framesKey.current = '';
      setWeatherDown(true);
      retry = window.setTimeout(() => setFramesTry((n) => n + 1), FRAMES_RETRY_MS[Math.min(framesTry, FRAMES_RETRY_MS.length - 1)]);
    });
    return () => { ac.abort(); clearTimeout(retry); };
    // The frames depend on places and the departure hour only; load and spacing never refetch them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan?.trip.frameStart, input?.origin, input?.destination, input?.demo, framesTry, noMap]);

  // ---- push state into the map ----
  useEffect(() => { weather?.setLoad(input?.loadLb ?? 0); }, [weather, input?.loadLb]);
  useEffect(() => ctl.current?.setWeather(weather), [weather]);
  useEffect(() => {
    ctl.current?.setLayer({ layer, heatOn, rainUnit, loadLb: plan?.trip.loadLb ?? 0 });
  }, [layer, heatOn, rainUnit, plan?.trip.loadLb, weather]);
  useEffect(() => { if (weather) weather.warm(layer); }, [layer, weather]);
  useEffect(() => {
    if (!plan) return;
    ctl.current?.setView({
      routes: plan.routes, rec: plan.recommendation, selected, cp,
      departMs: Date.parse(plan.trip.departAt), frameStartMs: Date.parse(plan.trip.frameStart),
      origin: plan.trip.origin.label, destination: plan.trip.destination.label,
    });
  }, [plan, selected, cp]);
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    ctl.current?.setTheme(dark);
  }, [dark]);

  // ---- framing: fit the corridor into the free area, refit when that area changes ----
  // On phones the inspector takes the route sheet's place (one bottom sheet at a time).
  const inspectorSheet = phone && cp >= 0 && !drawer;
  const fit = useCallback(() => {
    if (!ctl.current || !plan) return;
    ctl.current.resize();
    ctl.current.fit(freePadding(phone, drawer));
  }, [plan, phone, drawer, inspectorSheet]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { requestAnimationFrame(fit); }, [fit]);
  useEffect(() => {
    let t = 0;
    const onResize = () => { clearTimeout(t); t = window.setTimeout(fit, 120); };
    window.addEventListener('resize', onResize);
    // The card's (or the inspector sheet's) size sets the free area: refit when it changes.
    const sheet = document.getElementById('decide') ?? document.querySelector<HTMLElement>('.inspect:not(.docked)');
    const ro = sheet ? new ResizeObserver(onResize) : null;
    if (ro && sheet) ro.observe(sheet);
    return () => { window.removeEventListener('resize', onResize); ro?.disconnect(); };
  }, [fit]);

  // ---- keyboard and focus ----
  useEffect(() => {
    if (!focusSeg.current || cp < 0) return;
    focusSeg.current = false;
    document.querySelector<HTMLElement>(`.seg[data-route="${selected}"][data-cp="${cp}"]`)?.focus();
  }, [selected, cp]);
  const closeDrawer = useCallback(() => {
    setDrawer(false);
    const i = detailsFrom.current >= 0 ? detailsFrom.current : selected;
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-details="${i}"]`)?.focus());
  }, [selected]);
  const closeInspector = useCallback(() => {
    const seg = document.querySelector<HTMLElement>(`.seg[data-route="${selected}"][data-cp="${cp}"]`);
    setCp(-1);
    // Back to the segment it came from, else to the drawer it was docked in.
    requestAnimationFrame(() => (seg ?? document.getElementById('drawer'))?.focus());
  }, [selected, cp]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (cp >= 0) closeInspector();
      else if (drawer) closeDrawer();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [cp, drawer, closeInspector, closeDrawer]);

  const onEdit = useCallback((patch: Partial<TripInputRequest>) => {
    setInput((prev) => {
      if (!prev) return prev;
      const next = { ...prev, ...patch };
      if (Object.keys(patch).every((k) => k === 'loadLb')) loadEditT0.current = performance.now();
      return next;
    });
  }, []);
  const pause = useCallback(() => setPlaying(false), []);



  const inspector = (docked: boolean) => plan && (
    <Inspector plan={plan} selected={selected} cp={cp} docked={docked} onInspect={(j) => setCp(j)} onClose={closeInspector} onPause={pause} />
  );

  return (
    <div className={`app${drawer ? ' drawer-open' : ''}`}>
      <header className="topbar">
        <div className="brand">◈ WAYPOINT</div>
        <button className="icon" aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'} onClick={() => setDark(!dark)}>{dark ? '☀' : '☾'}</button>
      </header>
      <main className="stage">
        <div className="map" ref={mapEl} role="region" aria-label="Map of the route options over the weather field" />
        <canvas className="particles" ref={particlesEl} aria-hidden="true" />
        <div className="pill" ref={pillEl} hidden />
        {noMap && (
          <div className="panel nomap" role="status" data-testid="no-webgl">
            The map needs WebGL, which is off in this browser. Turn on hardware acceleration or try another browser.
            Route planning still works without it.
          </div>
        )}

        {plan && input && !inspectorSheet && (
          <RoutePanel plan={plan} input={input} selected={selected} demoAvailable={serverLive} detailsOpen={drawer ? selected : -1}
            collapsed={collapsed} onCollapse={setCollapsed} onEdit={onEdit} onSelect={select} onDetails={(i) => (drawer && i === selected ? closeDrawer() : openDetails(i))} />
        )}
        {!noMap && <LayerPanel layer={layer} heatOn={heatOn} rainUnit={rainUnit} loadLb={input?.loadLb ?? 0}
          onLayer={setLayer} onHeat={setHeatOn} onRainUnit={setRainUnit} />}
        {plan && !noMap && (
          <TimeBar frameStartMs={Date.parse(plan.trip.frameStart)} departMs={Date.parse(plan.trip.departAt)} zone={plan.trip.origin.zone} place={plan.trip.origin.label} playing={playing} onPlaying={setPlaying} />
        )}
        {/* With the drawer open the inspector docks inside it as a bottom pane, so the two never overlap. */}
        {plan && cp >= 0 && plan.routes[selected]?.checkpoints[cp] && !drawer && inspector(false)}
        {plan && drawer && (
          <Drawer plan={plan} selected={selected} cp={cp} rulesOpen={rulesOpen}
            onClose={closeDrawer} onSelect={select} onInspect={inspect} onSpacing={(s) => onEdit({ spacingMi: s })}
            onRules={setRulesOpen}>
            {cp >= 0 && plan.routes[selected]?.checkpoints[cp] && inspector(true)}
          </Drawer>
        )}
        {error && (
          <div className="panel banner error" role="alert">
            {error}
            {plan && <span className="stale" data-testid="stale-note"> Still showing your last plan, {plan.trip.origin.label} → {plan.trip.destination.label}.</span>}
          </div>
        )}
        {!error && busy && !plan && <div className="panel banner" role="status">Planning routes…</div>}
        {!error && plan && weatherDown && <div className="panel banner quiet" role="status" data-testid="weather-note">Weather map unavailable, retrying</div>}
      </main>
      <footer className="foot">
        WAYPOINT ·{' '}
        {plan && <span data-testid="sources">{plan.meta.weather === 'live' ? 'Forecast: Open-Meteo' : 'Simulated weather'} · {plan.meta.routing === 'live' ? 'Routing: openrouteservice' : plan.meta.routing === 'recorded' ? 'Routing: recorded openrouteservice replies' : 'Demo routes'} · </span>}
        Not for navigation ·{' '}
        Map <a href="https://openfreemap.org" target="_blank" rel="noreferrer">OpenFreeMap</a> © <a href="https://www.openmaptiles.org/" target="_blank" rel="noreferrer">OpenMapTiles</a>{' '}
        Data © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a>
      </footer>
    </div>
  );
}
