/** Turning the server's numbers into a driver's words. Nothing here decides risk. */

import type { Checkpoint, Recommendation, Risk, Route } from '../api/generated/waypoint';
import { clockSpan, duration } from './format';
import { LEVELS, THRESHOLDS, type Factor } from './rules';

export type DriveState = 'go' | 'caution' | 'stop';
export const STATES: Record<DriveState, string> = { go: 'Low risk', caution: 'Caution', stop: 'No travel' };

export const STATUS_TEXT: Record<string, string> = {
  recommended: 'Recommended route',
  best_available: 'Best available route',
  alternative: 'Alternative route',
  not_recommended: 'Not recommended',
  no_safe_route: 'No safe route right now',
};

const PLAIN: Record<Factor, string[]> = {
  wind: ['', 'Some wind', 'Strong wind', 'Very strong wind', 'Dangerous wind'],
  rain: ['', 'Some rain', 'Heavy rain', 'Very heavy rain', 'Dangerous rain'],
  snow: ['', 'Some snow', 'Heavy snow', 'Very heavy snow', 'Dangerous snow'],
};
export const ADVICE = ['', '', 'Slow down and leave extra room.', 'Only drive this if you have to. Go slow.', 'Do not drive through this.'];

export const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

export const fmtValue = (f: Factor, v: number) => `${v.toFixed(THRESHOLDS[f].digits)} ${THRESHOLDS[f].unit}`;

export const arrivalMs = (route: Route, departMs: number) => departMs + route.durationMin * 60e3;

/** Highest level; among equals the strongest wind; among those the first. */
export function worstCheckpoint(cps: Checkpoint[]): Checkpoint {
  return cps.reduce((w, c) =>
    c.risk.level > w.risk.level || (c.risk.level === w.risk.level && c.weather.wind > w.weather.wind) ? c : w);
}

export function plainHazard(cp: Checkpoint): string {
  const c = cp.risk.causes[0], l = cp.risk.level;
  if (!c || !l) return 'Good weather';
  if (c.factor === 'load') return `${PLAIN.wind[l]} for your load (${Math.round(c.value)} mph)`;
  return PLAIN[c.factor as Factor][l] + (c.factor === 'wind' ? ` (${Math.round(c.value)} mph)` : '');
}

export type Stretch = { cp: Checkpoint; fromMs: number; fromZone: string; toMs: number; toZone: string; fromMile: number; toMile: number };

/** The time zone at a road mile: the zone of the checkpoint covering it, or the destination's at the end. */
export function zoneAtMile(route: Route, mile: number, destZone: string): string {
  if (mile >= route.miles) return destZone;
  let z = route.checkpoints[0]?.zone ?? destZone;
  for (const c of route.checkpoints) if (c.mile <= mile) z = c.zone;
  return z;
}

/** Every contiguous run at or above a risk level, with its worst checkpoint and clock times. */
export function stretches(route: Route, departMs: number, destZone: string, minLevel: number): Stretch[] {
  const out: Stretch[] = [], cps = route.checkpoints;
  const endMs = (b: number) => (b + 1 < cps.length ? Date.parse(cps[b + 1].eta) : arrivalMs(route, departMs));
  const endZone = (b: number) => (b + 1 < cps.length ? cps[b + 1].zone : destZone);
  for (let a = 0; a < cps.length; a++) {
    if (cps[a].risk.level < minLevel) continue;
    let b = a;
    while (b + 1 < cps.length && cps[b + 1].risk.level >= minLevel) b++;
    out.push({ cp: worstCheckpoint(cps.slice(a, b + 1)), fromMs: Date.parse(cps[a].eta), fromZone: cps[a].zone, toMs: endMs(b), toZone: endZone(b), fromMile: cps[a].mile, toMile: cps[b].mile + cps[b].miles });
    a = b;
  }
  return out;
}

/** Every contiguous run of High or worse. */
export const badStretches = (route: Route, departMs: number, destZone: string) => stretches(route, departMs, destZone, 2);

/**
 * How bad a route's weather gets. Clear only when every checkpoint is Low; otherwise the worst
 * stretch at the route's worst level, so a Moderate-only route still says what it has.
 */
export type Outlook = { kind: 'clear' } | { kind: 'moderate' | 'high'; stretch: Stretch };

export function outlook(route: Route, departMs: number, destZone: string): Outlook {
  const top = Math.max(0, ...route.checkpoints.map((c) => c.risk.level));
  if (top === 0) return { kind: 'clear' };
  const runs = stretches(route, departMs, destZone, Math.min(top, 2));
  const worst = worstCheckpoint(runs.map((r) => r.cp));
  return { kind: top >= 2 ? 'high' : 'moderate', stretch: runs.find((r) => r.cp === worst)! };
}

/** The pill on a route: the server's drive state, except that a Go route crossing Moderate weather says so. */
export type Pill = DriveState | 'moderate';
export const PILLS: Record<Pill, string> = { ...STATES, moderate: 'Moderate risk' };

export function pill(route: Route, departMs: number, destZone: string): Pill {
  const s = route.brief.state as DriveState;
  return s === 'go' && outlook(route, departMs, destZone).kind !== 'clear' ? 'moderate' : s;
}

/** "Some wind (23 mph), 11:20–11:45 ET" */
export const stretchText = (s: Stretch, departMs: number) =>
  `${plainHazard(s.cp)}, ${clockSpan(s.fromMs, s.fromZone, s.toMs, s.toZone, departMs)}`;

const sameRisk = (a: Route, b: Route) =>
  a.summary.noTravelMi === b.summary.noTravelMi && a.summary.severeMi === b.summary.severeMi
  && a.summary.highMi === b.summary.highMi && a.summary.avgRisk === b.summary.avgRisk;

/**
 * Whether a route's reason line says something the cards don't: that it ties on risk with the
 * route it is compared to ("Same risk as Direct, 12 min faster."). Every other reason restates a
 * pill or a weather line, so the card leaves it out.
 */
export function tiesOnRisk(routes: Route[], rec: Recommendation, i: number): boolean {
  if (rec.winner < 0 || routes[i].summary.noTravelMi > 0) return false;
  const other = i === rec.winner ? rec.runnerUp : rec.winner;
  return other >= 0 && sameRisk(routes[i], routes[other]);
}

/** The tag on narrow maps: name, time difference and the No Travel mark, without the weather words. */
export function routeTagShort(routes: Route[], rec: Recommendation, i: number, selected: number): string {
  const r = routes[i], dm = r.durationMin - routes[selected].durationMin;
  const delta = dm === 0 ? 'same time' : `${dm > 0 ? '+' : '−'}${Math.abs(dm)} min`;
  return `${i === rec.winner ? '★ ' : ''}${r.name} · ${delta}${r.summary.noTravelMi > 0 ? ' · ⛔' : ''}`;
}

/** Map tag for an unselected route: "★ Northern · 18 min faster · ⛔ Dangerous wind". */
export function routeTag(routes: Route[], rec: Recommendation, i: number, selected: number): string {
  const r = routes[i], dm = r.durationMin - routes[selected].durationMin;
  const delta = dm === 0 ? 'same time' : `${Math.abs(dm)} min ${dm > 0 ? 'slower' : 'faster'}`;
  const w = worstCheckpoint(r.checkpoints), c = w.risk.causes[0];
  const words = c && w.risk.level ? PLAIN[(c.factor === 'load' ? 'wind' : c.factor) as Factor][w.risk.level] : 'Good weather';
  return `${i === rec.winner ? '★ ' : ''}${r.name} · ${delta} · ${r.summary.noTravelMi > 0 ? '⛔ ' : ''}${words}`;
}

export function causeText(risk: Risk): string {
  if (risk.level === 0) return 'all conditions below Moderate';
  return risk.causes
    .map((c) => (c.factor === 'load' ? `load rule: ${c.rule?.text}` : `${THRESHOLDS[c.factor as Factor].label.toLowerCase()} ${fmtValue(c.factor as Factor, c.value)}`))
    .join(' + ');
}

export const levelName = (l: number) => LEVELS[l];

/** The comparison cell text for a criterion. */
export function criterionText(route: Route, key: string): string {
  const s = route.summary;
  if (key === 'mins') return duration(s.mins);
  if (key === 'avg_risk') return s.avgRisk.toFixed(2);
  return `${key === 'severe_mi' ? s.severeMi : s.highMi} mi`;
}
