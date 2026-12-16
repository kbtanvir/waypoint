import { useEffect, useRef, useState } from 'react';
import type { TripInputRequest, TripResponse } from '../api/generated/waypoint';
import { clock, duration, fmtDepart, fmtInt, routeNo, toLocalInput } from '../core/format';
import { STATES, STATUS_TEXT, type DriveState } from '../core/words';

type Props = {
  plan: TripResponse;
  input: TripInputRequest;
  selected: number;
  drawerOpen: boolean;
  onEdit(patch: Partial<TripInputRequest>): void;
  onBack(): void;
  onToggleDrawer(): void;
};

/** "Which route, and is it safe to go?" Trip inputs on top, then the answer. */
export function DecisionCard({ plan, input, selected, drawerOpen, onEdit, onBack, onToggleDrawer }: Props) {
  const [editorOpen, setEditorOpen] = useState(false);
  const [note, setNote] = useState('');
  const route = plan.routes[selected], b = route.brief, rec = plan.recommendation;
  const departMs = Date.parse(plan.trip.departAt);
  const state = b.state as DriveState;
  const w = b.watch;
  useEffect(() => setNote(''), [selected, plan]);

  return (
    <section className="panel decide" id="decide" aria-live="polite" aria-label="Recommendation">
      <button className="tripsum" aria-expanded={editorOpen} aria-controls="editor" onClick={() => setEditorOpen(!editorOpen)}>
        <b>{plan.trip.origin.label} → {plan.trip.destination.label}</b>
        <span>{fmtDepart(departMs)} · {fmtInt(input.loadLb)} lb · Change</span>
      </button>
      <TripEditor input={input} fake={plan.meta.routing === 'fake'} open={editorOpen} onEdit={onEdit} onDone={() => setEditorOpen(false)} />

      <div className="micro" data-testid="status">{STATUS_TEXT[b.status]}</div>
      <div className="rname" data-testid="route-name">{route.name}</div>
      <small>{routeNo(selected)} · via {route.via} · {route.miles} mi</small>
      <div><span className={`state ${state}`} data-testid="drive-state">{STATES[state]}</span></div>
      <div className="arrive">
        <span className="num">Arrive {clock(departMs + route.durationMin * 60e3, departMs)}</span>
        <small>{duration(route.durationMin)}</small>
      </div>
      <p className="reason" data-testid="reason">{b.reason}</p>
      <p className="watch">
        {w ? (
          <>
            <b>{w.level === 4 ? 'No Travel' : 'Watch'}:</b> {w.hazard} · mi {w.fromMile}–{w.toMile} · {clock(Date.parse(w.fromAt), departMs)}–{clock(Date.parse(w.toAt), departMs)}
          </>
        ) : 'No High-risk stretch at your ETAs.'}
      </p>
      <div className="actions">
        <button className={state === 'stop' ? '' : 'primary'} onClick={() => setNote('Demo only: turn-by-turn navigation is not part of this app.')}>
          {state === 'stop' ? 'Start anyway' : 'Start this route'}
        </button>
      </div>
      <div className="spread">
        <button className="linkish" id="why" aria-expanded={drawerOpen} aria-controls="drawer" onClick={onToggleDrawer}>Why this route · details ›</button>
        {rec.winner >= 0 && selected !== rec.winner && <button className="linkish" onClick={onBack}>← Recommended</button>}
      </div>
      <div className="note" role="status">{note}</div>
    </section>
  );
}

/** Edits apply as you type: load and departure after a short pause, places when you leave the field. */
function TripEditor({ input, fake, open, onEdit, onDone }: {
  input: TripInputRequest; fake: boolean; open: boolean; onEdit(p: Partial<TripInputRequest>): void; onDone(): void;
}) {
  const [origin, setOrigin] = useState(input.origin);
  const [dest, setDest] = useState(input.destination);
  const [when, setWhen] = useState(toLocalInput(Date.parse(input.departAt)));
  const [load, setLoad] = useState(String(input.loadLb));
  const timer = useRef(0);

  useEffect(() => { setOrigin(input.origin); setDest(input.destination); }, [input.origin, input.destination]);
  useEffect(() => setWhen(toLocalInput(Date.parse(input.departAt))), [input.departAt]);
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
        <label>Leaving<input type="datetime-local" step={60} value={when} onChange={(e) => {
          setWhen(e.target.value);
          const ms = new Date(e.target.value).getTime();
          later(() => (Number.isFinite(ms) ? { departAt: new Date(ms).toISOString() } : null));
        }} /></label>
        <label>Load weight (lb)<input type="number" min={0} max={80000} step={1000} value={load} onChange={(e) => {
          setLoad(e.target.value);
          const lb = Number(e.target.value);
          later(() => (e.target.value !== '' && Number.isFinite(lb) && lb >= 0 ? { loadLb: Math.round(lb) } : null));
        }} /></label>
      </div>
      {fake && <small>Demo data: from and to only change the labels.</small>}
      <button className="primary done" onClick={() => { commitPlaces(); onDone(); }}>Done</button>
    </div>
  );
}
