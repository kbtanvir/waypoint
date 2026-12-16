import type { TripResponse } from '../api/generated/waypoint';
import { clockZ, fmtInt, routeNo } from '../core/format';
import { LEVEL_COLORS, LEVELS, type Factor } from '../core/rules';
import { ClockIcon, FACTOR_ICONS } from './icons';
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
      <div className="ihead">
        <div className="num"><ClockIcon /> ETA {clockZ(Date.parse(c.eta), c.zone, departMs)}</div><Chip level={r.level} />
      </div>
      <small className="isub">Weather at ETA · forecast valid {clockZ(validMs, c.zone, departMs)} (+{c.forecastHour} h)</small>
      <table className="factors">
        <tbody>
          {[...r.factors.map((f) => ({ key: f.factor, label: THRESHOLDS[f.factor as Factor].label, value: fmtValue(f.factor as Factor, f.value), level: f.level as number | null })),
            { key: 'load', label: 'Load', value: `${fmtInt(plan.trip.loadLb)} lb`, level: r.loadRule ? r.loadRule.level : null }].map((row) => {
            const Icon = FACTOR_ICONS[row.key as keyof typeof FACTOR_ICONS];
            const decides = r.level > 0 && r.causes.some((k) => k.factor === row.key);
            return (
              <tr key={row.key} className={decides ? 'decider' : undefined} style={decides ? ({ '--lc': LEVEL_COLORS[r.level] } as React.CSSProperties) : undefined}>
                <th scope="row"><Icon /> {row.label}{decides && <small className="sets">sets level</small>}</th>
                <td className="val">{row.value}</td>
                <td>{row.level === null ? <small>no rule</small> : <Chip level={row.level} />}</td>
              </tr>
            );
          })}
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
