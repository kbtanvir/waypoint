import { useEffect, useRef, useState, type FocusEvent } from 'react';
import type { Route, TripInputRequest, TripResponse } from '../api/generated/waypoint';
import { clock, clockSpan, clockZ, duration, fmtDepart, fmtInt, fromZonedInput, routeNo, toZonedInput, zoneAbbr } from '../core/format';
import { ADVICE, arrivalMs, badStretches, lowerFirst, outlook, pill, PILLS, plainHazard, stretchText, tiesOnRisk, zoneAtMile } from '../core/words';
import { AlertIcon, CheckIcon, RouteIcon } from './icons';

type Props = {
  plan: TripResponse;
  input: TripInputRequest;
  selected: number;
  /** The server runs live, so the scripted demo storm is a real choice. */
  demoAvailable: boolean;
  /** The route whose numbers are open on the right, or -1. */
  detailsOpen: number;
  collapsed: boolean;
  onCollapse(collapsed: boolean): void;
  onEdit(patch: Partial<TripInputRequest>): void;
  onSelect(i: number): void;
  onDetails(i: number): void;
};

/** The left panel: the trip, every route as a card, and the drive on the selected one. */
export function RoutePanel({ plan, input, selected, demoAvailable, detailsOpen, collapsed, onCollapse, onEdit, onSelect, onDetails }: Props) {
  const [editorOpen, setEditorOpen] = useState(false);
  const [note, setNote] = useState('');
  const routes = plan.routes, route = routes[selected], rec = plan.recommendation;
  const departMs = Date.parse(plan.trip.departAt);
  const oz = plan.trip.origin.zone, dz = plan.trip.destination.zone;
  const state = pill(route, departMs, dz);
  const radios = useRef<(HTMLButtonElement | null)[]>([]), panel = useRef<HTMLElement>(null);
  useEffect(() => setNote(''), [selected, plan]);

  // Keep the selected card in view inside the panel (on a phone sheet it can start below the fold).
  useEffect(() => {
    const p = panel.current, c = p?.querySelector<HTMLElement>('.rcard.on');
    if (!p || !c || collapsed) return;
    const pr = p.getBoundingClientRect(), cr = c.getBoundingClientRect();
    const bottom = pr.bottom - (p.querySelector('.actions')?.getBoundingClientRect().height ?? 0);
    if (cr.top < pr.top || cr.height > bottom - pr.top) p.scrollTop += cr.top - pr.top - 8;
    else if (cr.bottom > bottom) p.scrollTop += cr.bottom - bottom + 8;
  }, [selected, plan, collapsed]);

  const arrive = clockZ(arrivalMs(route, departMs), dz, departMs);

  // The cards are one radio group: arrows move the selection, and focus goes with it.
  const onKey = (e: React.KeyboardEvent, i: number) => {
    const n = routes.length;
    const to = ({ ArrowDown: i + 1, ArrowRight: i + 1, ArrowUp: i - 1, ArrowLeft: i - 1, Home: 0, End: n - 1 } as Record<string, number>)[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const k = (to + n) % n;
    onSelect(k);
    radios.current[k]?.focus();
  };

  return (
    <section className={`panel decide${collapsed ? ' collapsed' : ''}`} id="decide" aria-live="polite" aria-label="Routes" ref={panel}>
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
        <TripEditor input={input} zone={oz} fake={demoAvailable ? !!input.demo : plan.meta.routing === 'fake'} demoAvailable={demoAvailable} open={editorOpen} onEdit={onEdit} onDone={() => setEditorOpen(false)} />

        {plan.meta.partialRoutes ? (
          <p className="fewer" data-testid="partial-routes">
            <AlertIcon /><span>The routing service got busy, so we couldn't check every route. Plan again in a minute.</span>
          </p>
        ) : routes.length < 3 && (
          <p className="fewer" data-testid="fewer-routes">
            <RouteIcon /><span>Only {routes.length === 2 ? 'two distinct routes' : 'one route'} found for this trip.</span>
          </p>
        )}
        {rec.winner < 0 && (
          <p className="fewer" data-testid="no-safe">
            <AlertIcon /><span>No route is safe while you'd be on it. Wait for it to pass, or lighten the load.</span>
          </p>
        )}
        {demoAvailable && !input.demo && routes.every((r) => outlook(r, departMs, dz).kind === 'clear') && (
          <p className="fewer calm" data-testid="calm-hint">
            <CheckIcon /><span>Calm weather on this trip. <button className="linkish inline" onClick={() => onEdit({ demo: true })}>Try the demo storm</button> to see how risk changes the pick.</span>
          </p>
        )}

        <div className="rcards" role="radiogroup" aria-label="Routes">
          {routes.map((r, i) => (
            <RouteCard key={r.id} plan={plan} route={r} i={i} on={i === selected} best={i === rec.winner} tie={tiesOnRisk(routes, rec, i)} detailsOpen={detailsOpen === i}
              pickRef={(el) => (radios.current[i] = el)} onPick={() => onSelect(i)} onKey={(e) => onKey(e, i)} onDetails={() => onDetails(i)} />
          ))}
        </div>
        <div className="micro">Your drive on {route.name}</div>
        <Drive plan={plan} route={route} />

        <div className="actions">
          <button className={state === 'stop' ? '' : 'primary'} onClick={() => setNote('Demo only: turn-by-turn navigation is not part of this app.')}>
            {state === 'stop' ? 'Start anyway' : 'Start this route'}
          </button>
        </div>
        <div className="note" role="status">{note}</div>
      </div>
    </section>
  );
}

/** One route: name and Best on the left, its pill and Details on the right; the selected one adds its miles, its via, and a tie on risk. */
function RouteCard({ plan, route: r, i, on, best, tie, detailsOpen, pickRef, onPick, onKey, onDetails }: {
  plan: TripResponse; route: Route; i: number; on: boolean; best: boolean; tie: boolean; detailsOpen: boolean;
  pickRef(el: HTMLButtonElement | null): void; onPick(): void; onKey(e: React.KeyboardEvent): void; onDetails(): void;
}) {
  const departMs = Date.parse(plan.trip.departAt), dz = plan.trip.destination.zone;
  const ps = pill(r, departMs, dz), b = r.brief, w = b.watch, o = outlook(r, departMs, dz);
  const worst = w ? r.checkpoints[w.checkpointIndex] : null;
  const watchSpan = w ? clockSpan(Date.parse(w.fromAt), zoneAtMile(r, w.fromMile, dz), Date.parse(w.toAt), zoneAtMile(r, w.toMile, dz), departMs) : '';
  const what = w && worst ? `${plainHazard(worst)}, ${watchSpan}` : o.kind === 'clear' ? 'No bad weather on the way' : stretchText(o.stretch, departMs);
  return (
    <div className={`rcard${on ? ' on' : ''}`} data-testid="route-card" data-route={i}>
      {/* The whole card is the radio; Details sits above it. */}
      <button className="rpick" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} ref={pickRef}
        aria-labelledby={`rname${i}`} aria-describedby={`rdesc${i}`} onClick={onPick} onKeyDown={onKey} />
      <div className="rtop">
        <span className="rleft"><b id={`rname${i}`} data-testid={on ? 'route-name' : undefined}>{r.name}</b>{best && <span className="best">★ Best</span>}</span>
        <span className="rright">
          <span className={`st ${ps}`} data-testid={on ? 'drive-state' : undefined}>{PILLS[ps]}</span>
          <button className="details" data-details={i} aria-expanded={detailsOpen} aria-controls="drawer" aria-label={`Details: all the numbers for ${r.name}`} onClick={onDetails}>Details</button>
        </span>
      </div>
      <div id={`rdesc${i}`}>
        <span className="when">Arrive {clockZ(arrivalMs(r, departMs), dz, departMs)} · {duration(r.durationMin)}{on && ` · ${r.miles} mi`}</span>
        {on && <small className="meta">{routeNo(i)} · via {r.via}</small>}
        {/* The selected route's weather is in its drive below; the others keep theirs to compare. */}
        {!on && <span className="what">{what}</span>}
        {on && tie && <p className="reason"><RouteIcon /><span data-testid="reason">{r.brief.reason}</span></p>}
      </div>
    </div>
  );
}

/** "Your drive on …": leave, each bad stretch and when it clears, arrive. */
function Drive({ plan, route }: { plan: TripResponse; route: Route }) {
  const departMs = Date.parse(plan.trip.departAt), oz = plan.trip.origin.zone, dz = plan.trip.destination.zone;
  const bad = badStretches(route, departMs, dz), arrive = arrivalMs(route, departMs), look = outlook(route, departMs, dz);
  const leaveSub = look.kind === 'clear' ? 'No bad weather expected on this route.'
    : look.kind === 'moderate' ? `At worst: ${lowerFirst(stretchText(look.stretch, departMs))}.` : '';
  const rows: { ms: number; zone: string; level: number; title: string; sub?: string }[] = [
    { ms: departMs, zone: oz, level: 0, title: `Leave ${plan.trip.origin.label}`, sub: leaveSub },
  ];
  bad.forEach((s, k) => {
    rows.push({ ms: s.fromMs, zone: s.fromZone, level: s.cp.risk.level, title: plainHazard(s.cp), sub: `mi ${s.fromMile}–${s.toMile} · ${ADVICE[s.cp.risk.level]}` });
    if (s.toMs < arrive - 60e3 && (!bad[k + 1] || bad[k + 1].fromMs > s.toMs + 60e3)) rows.push({ ms: s.toMs, zone: s.toZone, level: 0, title: 'Weather gets better' });
  });
  rows.push({ ms: arrive, zone: dz, level: 0, title: `Arrive in ${plan.trip.destination.label}` });
  return (
    <ol className="drive" data-testid="drive">
      {rows.map((r, k) => (
        <li key={k}><time>{clock(r.ms, r.zone, departMs)}{(k === 0 || zoneAbbr(r.ms, r.zone) !== zoneAbbr(rows[k - 1].ms, rows[k - 1].zone)) && <small> {zoneAbbr(r.ms, r.zone)}</small>}</time><i className={`l${r.level}`} /><div><b>{r.title}</b>{r.sub && <span>{r.sub}</span>}</div></li>
      ))}
    </ol>
  );
}

/** Edits apply as you type: load and departure after a short pause, places when you leave the field. */
const DEMO_FROM = 'Chicago, IL', DEMO_TO = 'Detroit, MI';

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
    if (fake) return;
    const o = origin.trim(), d = dest.trim();
    if (o && d && (o !== input.origin || d !== input.destination)) onEdit({ origin: o, destination: d });
  };
  // Focus moving from one city to the other is still one edit: plan when it leaves the pair.
  const leavePlaces = (e: FocusEvent) => {
    if (!(e.relatedTarget instanceof Node && places.current?.contains(e.relatedTarget))) commitPlaces();
  };
  const places = useRef<HTMLDivElement>(null);
  // The demo storm is one scripted trip: its own places, not the ones typed (which come back when it is off).
  const shown = fake ? [DEMO_FROM, DEMO_TO] : [origin, dest];

  return (
    <div className={`editor${open ? ' open' : ''}`} id="editor" role="group" aria-label="Your trip">
      <div className="micro">Your trip</div>
      <div className="fields">
        <div className="places" ref={places}>
          <label>From<input value={shown[0]} readOnly={fake} autoComplete="off" onChange={(e) => setOrigin(e.target.value)} onBlur={leavePlaces} onKeyDown={(e) => e.key === 'Enter' && commitPlaces()} /></label>
          <label>To<input value={shown[1]} readOnly={fake} autoComplete="off" onChange={(e) => setDest(e.target.value)} onBlur={leavePlaces} onKeyDown={(e) => e.key === 'Enter' && commitPlaces()} /></label>
        </div>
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
      {fake && <small data-testid="demo-note">The demo storm is a fixed Chicago to Detroit trip.</small>}
      <button className="primary done" onClick={() => { commitPlaces(); onDone(); }}>Done</button>
    </div>
  );
}
