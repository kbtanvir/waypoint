import { useEffect, useRef, useState } from 'react';
import type { TripInputRequest, TripResponse } from '../api/generated/waypoint';
import { clockSpan, clockZ, duration, fmtDepart, fmtInt, fromZonedInput, routeNo, toZonedInput, zoneAbbr } from '../core/format';
import { outlook, pill, PILLS, STATUS_TEXT, zoneAtMile } from '../core/words';
import { LEVEL_COLORS } from '../core/rules';
import { AlertIcon, CheckIcon, ClockIcon, RouteIcon } from './icons';

type Props = {
  plan: TripResponse;
  input: TripInputRequest;
  selected: number;
  /** The server runs live, so the scripted demo storm is a real choice. */
  demoAvailable: boolean;
  drawerOpen: boolean;
  collapsed: boolean;
  onCollapse(collapsed: boolean): void;
  onEdit(patch: Partial<TripInputRequest>): void;
  onBack(): void;
  onToggleDrawer(): void;
};

/** "Which route, and is it safe to go?" Trip inputs on top, then the answer. */
export function DecisionCard({ plan, input, selected, demoAvailable, drawerOpen, collapsed, onCollapse, onEdit, onBack, onToggleDrawer }: Props) {
  const [editorOpen, setEditorOpen] = useState(false);
  const [note, setNote] = useState('');
  const route = plan.routes[selected], b = route.brief, rec = plan.recommendation;
  const departMs = Date.parse(plan.trip.departAt);
  const w = b.watch, oz = plan.trip.origin.zone, dz = plan.trip.destination.zone;
  const state = pill(route, departMs, dz);
  useEffect(() => setNote(''), [selected, plan]);

  const arrive = clockZ(departMs + route.durationMin * 60e3, dz, departMs);

  return (
    <section className={`panel decide${collapsed ? ' collapsed' : ''}`} id="decide" aria-live="polite" aria-label="Recommendation">
      <button className="grab" aria-expanded={!collapsed} aria-controls="decide-body"
        aria-label={collapsed ? 'Show the recommendation' : 'Collapse the recommendation to one line'} onClick={() => onCollapse(!collapsed)}>
        <span aria-hidden="true">{collapsed ? '▴' : '▾'}</span>
      </button>
      {collapsed && (
        <button className="peek" data-testid="peek" onClick={() => onCollapse(false)}>
          <b>{route.name}</b>
          <span className={`state ${state}`}>{PILLS[state]}</span>
          <span className="peek-arrive">Arrive {arrive}</span>
        </button>
      )}
      <div className="dbody" id="decide-body" hidden={collapsed}>
        <button className="tripsum" aria-expanded={editorOpen} aria-controls="editor" onClick={() => setEditorOpen(!editorOpen)}>
          <b>{plan.trip.origin.label} → {plan.trip.destination.label}</b>
          <span>{fmtDepart(departMs, oz)} · {fmtInt(input.loadLb)} lb · Change</span>
        </button>
        <TripEditor input={input} zone={oz} fake={plan.meta.routing === 'fake'} demoAvailable={demoAvailable} open={editorOpen} onEdit={onEdit} onDone={() => setEditorOpen(false)} />

        <div className="micro" data-testid="status">{STATUS_TEXT[b.status]}</div>
        <div className={`namerow ${state}`}>
          <h2 className="rname" data-testid="route-name">{route.name}</h2>
          <span className={`state ${state}`} data-testid="drive-state">{PILLS[state]}</span>
        </div>
        <div className="cols">
          <div className="col-a">
            <div className="arrive"><span className="num"><ClockIcon /> Arrive {arrive}</span></div>
            <small className="meta">{duration(route.durationMin)} · {route.miles} mi</small>
            <small className="meta">{routeNo(selected)} · via {route.via}</small>
          </div>
          <div className="col-b">
            <p className="reason"><RouteIcon /><span data-testid="reason">{b.reason}</span></p>
            <p className={`watch${w ? ' has' : ''}`} style={w ? ({ '--lc': LEVEL_COLORS[w.level] } as React.CSSProperties) : undefined}>
              {w ? <AlertIcon /> : <CheckIcon />}<span>
              {w ? (
                <>
                  <b>{w.level === 4 ? 'No Travel' : 'Watch'}:</b> <span className="nw">{w.hazard}</span> · <span className="nw">mi {w.fromMile}–{w.toMile}</span> · <span className="nw">{clockSpan(Date.parse(w.fromAt), zoneAtMile(route, w.fromMile, dz), Date.parse(w.toAt), zoneAtMile(route, w.toMile, dz), departMs)}</span>
                </>
              ) : 'No High-risk stretch at your ETAs.'}
              </span>
            </p>
          </div>
        </div>
        {plan.routes.length < 3 && (
          <p className="fewer" data-testid="fewer-routes">
            <RouteIcon /><span>Only {plan.routes.length === 2 ? 'two distinct routes' : 'one route'} found for this trip.</span>
          </p>
        )}
        {demoAvailable && !input.demo && plan.routes.every((r) => outlook(r, departMs, dz).kind === 'clear') && (
          <p className="fewer calm" data-testid="calm-hint">
            <CheckIcon /><span>Calm weather on this trip. <button className="linkish inline" onClick={() => onEdit({ demo: true })}>Try the demo storm</button> to see how risk changes the pick.</span>
          </p>
        )}
        <div className="actions">
          <button className={state === 'stop' ? '' : 'primary'} onClick={() => setNote('Demo only: turn-by-turn navigation is not part of this app.')}>
            {state === 'stop' ? 'Start anyway' : 'Start this route'}
          </button>
        </div>
        <div className="spread links">
          <button className="linkish" id="why" aria-expanded={drawerOpen} aria-controls="drawer" onClick={onToggleDrawer}>Why this route · details ›</button>
          {rec.winner >= 0 && selected !== rec.winner && <button className="linkish" onClick={onBack}>← Recommended</button>}
        </div>
        <div className="note" role="status">{note}</div>
      </div>
    </section>
  );
}

/** Edits apply as you type: load and departure after a short pause, places when you leave the field. */
function TripEditor({ input, zone, fake, demoAvailable, open, onEdit, onDone }: {
  input: TripInputRequest; zone: string; fake: boolean; demoAvailable: boolean; open: boolean; onEdit(p: Partial<TripInputRequest>): void; onDone(): void;
}) {
  const [origin, setOrigin] = useState(input.origin);
  const [dest, setDest] = useState(input.destination);
  const [when, setWhen] = useState(toZonedInput(Date.parse(input.departAt), zone));
  const [load, setLoad] = useState(String(input.loadLb));
  const timer = useRef(0);

  useEffect(() => { setOrigin(input.origin); setDest(input.destination); }, [input.origin, input.destination]);
  useEffect(() => setWhen(toZonedInput(Date.parse(input.departAt), zone)), [input.departAt, zone]);
  useEffect(() => setLoad(String(input.loadLb)), [input.loadLb]);

  const later = (patch: () => Partial<TripInputRequest> | null) => {
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { const p = patch(); if (p) onEdit(p); }, 250);
  };
  const commitPlaces = () => {
    const o = origin.trim(), d = dest.trim();
    if (o && d && (o !== input.origin || d !== input.destination)) onEdit({ origin: o, destination: d });
  };

  return (
    <div className={`editor${open ? ' open' : ''}`} id="editor" role="group" aria-label="Your trip">
      <div className="micro">Your trip</div>
      <div className="fields">
        <label>From<input value={origin} autoComplete="off" onChange={(e) => setOrigin(e.target.value)} onBlur={commitPlaces} onKeyDown={(e) => e.key === 'Enter' && commitPlaces()} /></label>
        <label>To<input value={dest} autoComplete="off" onChange={(e) => setDest(e.target.value)} onBlur={commitPlaces} onKeyDown={(e) => e.key === 'Enter' && commitPlaces()} /></label>
        <label>Leaving ({zoneAbbr(Date.parse(input.departAt), zone)}, at the start)<input type="datetime-local" step={60} value={when} onChange={(e) => {
          setWhen(e.target.value);
          const ms = fromZonedInput(e.target.value, zone);
          later(() => (Number.isFinite(ms) ? { departAt: new Date(ms).toISOString() } : null));
        }} /></label>
        <label>Load weight (lb)<input type="number" min={0} max={80000} step={1000} value={load} onChange={(e) => {
          setLoad(e.target.value);
          const lb = Number(e.target.value);
          later(() => (e.target.value !== '' && Number.isFinite(lb) && lb >= 0 ? { loadLb: Math.round(lb) } : null));
        }} /></label>
      </div>
      {demoAvailable && (
        <label className="switch">
          <input type="checkbox" role="switch" data-testid="demo-toggle" checked={!!input.demo} onChange={(e) => onEdit({ demo: e.target.checked })} />
          <span>Demo storm <small>scripted routes and weather</small></span>
        </label>
      )}
      {fake && <small>Demo data: from and to only change the labels.</small>}
      <button className="primary done" onClick={() => { commitPlaces(); onDone(); }}>Done</button>
    </div>
  );
}
