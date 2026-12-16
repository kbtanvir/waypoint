/** Turning the server's numbers into a driver's words. Nothing here decides risk. */

import type { Checkpoint, Recommendation, Risk, Route } from '../api/generated/waypoint';
import { duration } from './format';
import { LEVELS, THRESHOLDS, type Factor } from './rules';

export type DriveState = 'go' | 'caution' | 'stop';
export const STATES: Record<DriveState, string> = { go: 'GO', caution: 'CAUTION', stop: "DON'T GO" };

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

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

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

export type Stretch = { cp: Checkpoint; fromMs: number; fromZone: string; toMs: number; toZone: string };

/** The time zone at a road mile: the zone of the checkpoint covering it, or the destination's at the end. */
export function zoneAtMile(route: Route, mile: number, destZone: string): string {
  if (mile >= route.miles) return destZone;
  let z = route.checkpoints[0]?.zone ?? destZone;
  for (const c of route.checkpoints) if (c.mile <= mile) z = c.zone;
  return z;
}

/** Every contiguous run of High or worse, with its worst checkpoint and clock times. */
export function badStretches(route: Route, departMs: number, destZone: string): Stretch[] {
  const out: Stretch[] = [], cps = route.checkpoints;
  const endMs = (b: number) => (b + 1 < cps.length ? Date.parse(cps[b + 1].eta) : arrivalMs(route, departMs));
  const endZone = (b: number) => (b + 1 < cps.length ? cps[b + 1].zone : destZone);
  for (let a = 0; a < cps.length; a++) {
    if (cps[a].risk.level < 2) continue;
    let b = a;
    while (b + 1 < cps.length && cps[b + 1].risk.level >= 2) b++;
    out.push({ cp: worstCheckpoint(cps.slice(a, b + 1)), fromMs: Date.parse(cps[a].eta), fromZone: cps[a].zone, toMs: endMs(b), toZone: endZone(b) });
    a = b;
  }
  return out;
}

/** The one-sentence verdict at the top of "Why this route". */
export function verdict(routes: Route[], rec: Recommendation, destination: string): string {
  if (rec.winner < 0) return "Don't drive yet. Every route has dangerous weather while you'd be on it. Try leaving later, or carrying less weight.";
  const w = routes[rec.winner];
  const f = routes.reduce((m, r) => (r.durationMin < m.durationMin ? r : m));
  let v = `Take the ${w.name} route. It's your safest way to ${destination}.`;
  if (f.durationMin === w.durationMin) return v + " It's the fastest one too.";
  const d = Math.round(w.durationMin - f.durationMin);
  v += f.summary.noTravelMi > 0
    ? ` ${f.name} is ${d} min faster, but it has ${lowerFirst(plainHazard(worstCheckpoint(f.checkpoints)))}.`
    : ` ${f.name} is ${d} min faster, but the weather on it is worse.`;
  return v;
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
