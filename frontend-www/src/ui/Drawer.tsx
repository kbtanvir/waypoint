import { useEffect, useRef, useState } from 'react';
import type { Route, TripResponse } from '../api/generated/waypoint';
import { clockZ, HOUR_MS, routeNo } from '../core/format';
import { LEVELS, LOAD_RULES, THRESHOLDS } from '../core/rules';
import { arrivalMs, criterionText } from '../core/words';
import { hourStore } from '../app/store';
import { axisTicks } from './axis';

type Props = {
  plan: TripResponse;
  selected: number;
  cp: number;
  rulesOpen: boolean;
  onClose(): void;
  onSelect(i: number): void;
  onInspect(i: number, j: number, focus?: boolean): void;
  onSpacing(s: 10 | 25 | 50): void;
  onRules(open: boolean): void;
  /** The checkpoint inspector, docked as the drawer's bottom pane while both are open. */
  children?: React.ReactNode;
};

const CRITERIA = [
  { key: 'severe_mi', label: 'SEVERE', head: 'Severe', title: '1st: fewest Severe miles' },
  { key: 'high_mi', label: 'HIGH', head: 'High', title: '2nd: fewest High miles' },
  { key: 'avg_risk', label: 'AVG RISK', head: 'Avg', title: '3rd: lowest mile-weighted average risk (Low 0 … No Travel 4)' },
  { key: 'mins', label: 'TIME', head: 'Time', title: '4th: shortest drive time' },
];

/** The right panel, opened by a route's Details: every number behind the recommendation. */
export function Drawer(p: Props) {
  const { plan } = p, rec = plan.recommendation;
  const ref = useRef<HTMLElement>(null);
  useEffect(() => ref.current?.focus(), []);

  return (
    <section className="drawer" id="drawer" aria-labelledby="drawerTitle" tabIndex={-1} ref={ref} data-testid="drawer">
      <div className="dscroll">
      <div className="spread"><h2 id="drawerTitle">All the numbers</h2><button aria-label="Close the numbers" onClick={p.onClose}>×</button></div>
      <div className="numbers">
        <p className="why">{rec.why}</p>
        <p className="why2">{rec.excluded.join(' ')}</p>
        <div className="spread spacing" style={{ marginTop: 14 }}>
          <small>Risk from the forecast at each checkpoint's ETA, held to the next checkpoint</small>
          <div>
            <small id="spacingLbl">SPACING</small>
            <div className="seggroup" role="group" aria-labelledby="spacingLbl">
              {([10, 25, 50] as const).map((s) => (
                <button key={s} aria-pressed={plan.trip.spacingMi === s} onClick={() => p.onSpacing(s)}>{s} mi</button>
              ))}
            </div>
          </div>
        </div>
        <Compare {...p} />
        <Legend rulesOpen={p.rulesOpen} onRules={p.onRules} />
      </div>
      </div>
      {p.children}
    </section>
  );
}

function Compare({ plan, selected, cp, onSelect, onInspect }: Props) {
  const routes = plan.routes, rec = plan.recommendation, departMs = Date.parse(plan.trip.departAt);
  const oz = plan.trip.origin.zone, dz = plan.trip.destination.zone;
  const frameStartMs = Date.parse(plan.trip.frameStart);
  const span = Math.max(...routes.map((r) => r.durationMin)), fastest = Math.min(...routes.map((r) => r.durationMin));
  const decider = CRITERIA.findIndex((c) => c.key === rec.decidingCriterion);
  const root = useRef<HTMLDivElement>(null), axis = useRef<HTMLDivElement>(null);
  const [axisPx, setAxisPx] = useState(0);

  // Axis labels are thinned to the pixels the axis actually has.
  useEffect(() => {
    const el = axis.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setAxisPx(Math.round(el.clientWidth)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // The time cursor follows the slider without re-rendering.
  useEffect(() => {
    const place = () => {
      const m = (frameStartMs + hourStore.get() * HOUR_MS - departMs) / 60e3, show = m >= 0 && m <= span;
      root.current?.querySelectorAll<HTMLElement>('.cursor').forEach((c) => {
        c.hidden = !show;
        if (show) c.style.left = `calc(${((m / span) * 100).toFixed(2)}% - 1px)`;
      });
    };
    place();
    return hourStore.subscribe(place);
  }, [frameStartMs, departMs, span, plan]);

  const ticks = axisTicks(departMs, span, oz, axisPx);

  const onKey = (e: React.KeyboardEvent, i: number, j: number, n: number) => {
    const to = ({ ArrowRight: j + 1, ArrowLeft: j - 1, Home: 0, End: n - 1 } as Record<string, number>)[e.key];
    if (to === undefined) return;
    e.preventDefault();
    onInspect(i, Math.max(0, Math.min(n - 1, to)), true);
  };

  const cell = (route: Route, i: number, k: number, text: string, cls = '', title?: string) => (
    <div data-k={CRITERIA[k].label} title={title}
      className={`${cls}${(i === rec.winner || i === rec.runnerUp) && k === decider ? ' decider' : ''}`}>{text}</div>
  );

  return (
    <div ref={root} className="compare">
      <div className="cmp axisrow" aria-hidden="true">
        <div />
        <div className="axis" ref={axis}>{ticks.map(({ x, text, align }) => <span key={`${x}-${text}`} className={align} style={align === 'end' ? { right: 0 } : { left: `${x.toFixed(2)}%` }}>{text}</span>)}</div>
        <div className="mhead">{CRITERIA.map((c, k) => <span key={c.key} title={c.title}><small>{k + 1}</small>{c.head}</span>)}</div>
      </div>
      {routes.map((route, i) => {
        const s = route.summary, win = i === rec.winner, out = s.noTravelMi > 0;
        return (
          <div key={route.id} className={`rrow cmp${selected === i ? ' selected' : ''}${win ? ' win' : ''}${out ? ' out' : ''}`}>
            <button className="rbtn" aria-current={selected === i} onClick={() => onSelect(i)}>
              <small>{routeNo(i).toUpperCase()} · {route.via}</small><br />
              <b>{route.name}</b> <small>{route.miles} mi</small><br />
              {win && <span className="badge win">★ Recommended</span>} {out && <span className="badge out">Not recommended</span>} {route.durationMin === fastest && <span className="badge fast">Fastest</span>}
            </button>
            <div className="trackwrap">
              <div className="track" role="group" aria-label={`${routeNo(i)} segments, ${route.checkpoints.length} checkpoints. Use arrow keys.`}
>
                {route.checkpoints.map((c, j) => {
                  const on = i === selected && j === cp;
                  const label = `${routeNo(i)}, checkpoint ${j + 1}, miles ${c.mile} to ${c.mile + c.miles}, ${LEVELS[c.risk.level]} risk, ETA ${clockZ(Date.parse(c.eta), c.zone, departMs)}`;
                  const tab = (selected === i ? (cp < 0 ? j === 0 : on) : j === 0) ? 0 : -1;
                  return (
                    <button key={j} className={`seg l${c.risk.level}${on ? ' on' : ''}`} data-route={i} data-cp={j} tabIndex={tab}
                      style={{ flexBasis: `calc(${((c.miles / route.miles) * (route.durationMin / span) * 100).toFixed(3)}% - 1px)` }} aria-label={label} title={label}
                      onClick={() => onInspect(i, j, true)} onKeyDown={(e) => onKey(e, i, j, route.checkpoints.length)} />
                  );
                })}
                {route.durationMin < span && <i className="arrive" style={{ left: `${((route.durationMin / span) * 100).toFixed(2)}%` }} />}
              </div>
              <div className="cursor" hidden />
              <div className="under">
                <small>{s.byLevel[1]} mi moderate</small><small>{s.highMi} mi high</small>
                <small style={out ? { color: 'var(--nt)', fontWeight: 700 } : undefined}>{s.noTravelMi} mi no travel</small>
                <small>ETA {clockZ(arrivalMs(route, departMs), dz, departMs)}</small>
              </div>
            </div>
            <div className="mvals">
              {out ? cell(route, i, 0, `⛔ ${s.noTravelMi} mi`, 'ntv', 'Excluded: No Travel miles') : cell(route, i, 0, criterionText(route, 'severe_mi'), s.severeMi ? 'bad' : 'zero')}
              {cell(route, i, 1, criterionText(route, 'high_mi'), s.highMi ? '' : 'zero')}
              {cell(route, i, 2, criterionText(route, 'avg_risk'))}
              {cell(route, i, 3, criterionText(route, 'mins'))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function Legend({ rulesOpen, onRules }: { rulesOpen: boolean; onRules(open: boolean): void }) {
  return (
    <div className="legend">
      {LEVELS.map((n, i) => <span key={n}><i className={`swatch l${i}`} />{n}</span>)}
      <details className="rules" open={rulesOpen} onToggle={(e) => onRules((e.target as HTMLDetailsElement).open)}>
        <summary><span className="i" aria-hidden="true">i</span>How risk is set</summary>
        <div className="rulebox">
          Each band <b>includes its lower bound</b>: rain 0.25 in/hr is High, wind 35 mph is High. Rain and snow reach No Travel only <b>above</b> 1.00 and 3.0 in/hr, as the rules are written.
          <table>
            <thead><tr><th />{LEVELS.map((l) => <th key={l}>{l}</th>)}</tr></thead>
            <tbody>
              {Object.values(THRESHOLDS).map((t) => {
                const b = t.bounds.map((v) => v.toFixed(t.digits));
                return (
                  <tr key={t.label}>
                    <th>{t.label} ({t.unit})</th><td>&lt; {b[0]}</td><td>{b[0]}–&lt;{b[1]}</td><td>{b[1]}–&lt;{b[2]}</td>
                    <td>{b[2]}–{t.strictTop ? b[3] : `<${b[3]}`}</td><td>{t.strictTop ? '> ' : '≥ '}{b[3]}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          Load rules (strictly over the weight): {LOAD_RULES.map((r) => r.text).join('; ')}; wind ≥ 55 mph is No Travel for any load.
          A checkpoint takes the worst of wind, rain, snow and the load rule, and that risk holds to the next checkpoint.
          Recommended route: no No Travel miles, then fewest Severe miles, fewest High miles, lowest mile-weighted average risk (Low 0 … No Travel 4), shortest time.
        </div>
      </details>
    </div>
  );
}
