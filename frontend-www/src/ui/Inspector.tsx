import type { TripResponse } from '../api/generated/waypoint';
import { clockZ, fmtInt, routeNo } from '../core/format';
import { LEVELS, type Factor } from '../core/rules';
import { causeText, fmtValue } from '../core/words';
import { THRESHOLDS } from '../core/rules';
import { hourStore } from '../app/store';

const Chip = ({ level }: { level: number }) => <span className={`chip l${level}`}>{LEVELS[level]}</span>;

/** One checkpoint: weather at its ETA, the level and what set it. */
export function Inspector({ plan, selected, cp, docked = false, onInspect, onClose, onPause }: {
  docked?: boolean; plan: TripResponse; selected: number; cp: number; onInspect(j: number): void; onClose(): void; onPause(): void;
}) {
  const route = plan.routes[selected], c = route.checkpoints[cp], r = c.risk;
  const departMs = Date.parse(plan.trip.departAt), validMs = Date.parse(c.forecastAt);
  return (
    <aside className={`panel inspect${docked ? ' docked' : ''}`} aria-label="Checkpoint details" data-testid="inspector">
      <div className="spread">
        <small>{routeNo(selected).toUpperCase()} · CHECKPOINT {c.index + 1} OF {route.checkpoints.length} · MILES {c.mile}–{c.mile + c.miles}</small>
        <button className="close" aria-label="Close checkpoint details" onClick={onClose}>×</button>
      </div>
      <div className="spread"><div className="num">ETA {clockZ(Date.parse(c.eta), c.zone, departMs)}</div><Chip level={r.level} /></div>
      <small>Weather at ETA · forecast valid {clockZ(validMs, c.zone, departMs)} (+{c.forecastHour} h)</small>
      <table>
        <tbody>
          {r.factors.map((f) => (
            <tr key={f.factor}><td>{THRESHOLDS[f.factor as Factor].label}</td><td>{fmtValue(f.factor as Factor, f.value)}</td><td><Chip level={f.level} /></td></tr>
          ))}
          <tr><td>Load</td><td>{fmtInt(plan.trip.loadLb)} lb</td><td>{r.loadRule ? <Chip level={r.loadRule.level} /> : <small>no rule</small>}</td></tr>
        </tbody>
      </table>
      <div className="cause">{r.level === 0 ? 'Every condition is below Moderate.' : <><b>{LEVELS[r.level]}</b>, set by {causeText(r)}.</>}</div>
      <div className="nav">
        <button aria-label="Previous checkpoint" disabled={cp === 0} onClick={() => onInspect(cp - 1)}>◀</button>
        <button className="grow" onClick={() => { onPause(); hourStore.set(c.forecastHour); }}>Show map at {clockZ(validMs, plan.trip.origin.zone, departMs)}</button>
        <button aria-label="Next checkpoint" disabled={cp === route.checkpoints.length - 1} onClick={() => onInspect(cp + 1)}>▶</button>
      </div>
    </aside>
  );
}
