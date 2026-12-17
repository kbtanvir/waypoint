import { describe, expect, it } from 'vitest';
import type { Recommendation, Route } from '../api/generated/waypoint';
import { outlook, pill, PILLS, stretchText, tiesOnRisk } from './words';

const DET = 'America/Detroit';
const depart = Date.parse('2026-12-17T15:00:00Z'); // 10:00 ET

/** A route from per-checkpoint levels, one checkpoint every 20 minutes, wind as the cause. */
function route(name: string, levels: number[], durationMin = 268, summary: Partial<Route['summary']> = {}): Route {
  const checkpoints = levels.map((level, i) => ({
    mile: i * 25,
    zone: DET,
    eta: new Date(depart + i * 20 * 60e3).toISOString(),
    weather: { wind: 10 + level * 12 + i, rain: 0, snow: 0 },
    risk: { level, causes: level ? [{ factor: 'wind', value: 10 + level * 12 + i }] : [] },
  }));
  return {
    name, durationMin, miles: levels.length * 25, checkpoints,
    brief: { state: levels.some((l) => l >= 4) ? 'stop' : levels.some((l) => l >= 2) ? 'caution' : 'go' },
    summary: { severeMi: 0, highMi: 0, noTravelMi: 0, avgRisk: 0, mins: durationMin, ...summary },
  } as unknown as Route;
}

describe('how bad a route gets', () => {
  it('is clear only when every checkpoint is Low', () => {
    expect(outlook(route('A', [0, 0, 0, 0]), depart, DET).kind).toBe('clear');
  });

  it('a Moderate-only route names its worst moderate stretch with clock times', () => {
    const o = outlook(route('Southern', [0, 1, 0, 0, 1, 1, 0]), depart, DET);
    expect(o.kind).toBe('moderate');
    if (o.kind === 'clear') throw new Error('expected a stretch');
    expect(stretchText(o.stretch, depart)).toBe('Some wind (27 mph), 11:20–12:00 ET');
  });

  it('a route with High weather is classed high, never moderate', () => {
    expect(outlook(route('A', [0, 1, 2, 1, 0]), depart, DET).kind).toBe('high');
  });
});

describe('the pill on a route', () => {
  const label = (levels: number[]) => PILLS[pill(route('A', levels), depart, DET)];

  it('reads Low risk only when every checkpoint is Low', () => {
    expect(label([0, 0, 0])).toBe('Low risk');
  });

  it('a Go route with Moderate weather reads Moderate risk, with its own class', () => {
    expect(pill(route('A', [0, 1, 0]), depart, DET)).toBe('moderate');
    expect(label([0, 1, 1, 0])).toBe('Moderate risk');
  });

  it('Caution and No travel come from the server state unchanged', () => {
    expect(label([0, 1, 2, 0])).toBe('Caution');
    expect(label([0, 4, 0])).toBe('No travel');
  });
});

describe('the reason line on a card', () => {
  const rec = (winner: number, runnerUp: number) => ({ winner, runnerUp } as unknown as Recommendation);
  const a = route('Northern', [0, 1, 0], 250, { avgRisk: 0.3 });
  const b = route('Direct', [0, 1, 0], 268, { avgRisk: 0.3 });
  const c = route('Southern', [0, 2, 0], 240, { highMi: 25, avgRisk: 0.6 });

  it('shows only when the route ties on risk with the one it is compared to', () => {
    expect(tiesOnRisk([a, b, c], rec(0, 1), 0)).toBe(true);
    expect(tiesOnRisk([a, b, c], rec(0, 1), 1)).toBe(true);
    expect(tiesOnRisk([a, b, c], rec(0, 1), 2)).toBe(false);
    expect(tiesOnRisk([a, c], rec(0, 1), 0)).toBe(false);
  });

  it('never shows when no route is safe', () => {
    expect(tiesOnRisk([a, b], rec(-1, -1), 0)).toBe(false);
  });
});

describe('a bad stretch', () => {
  it('knows its road miles', () => {
    const r = route('Direct', [0, 2, 2, 0]);
    r.checkpoints.forEach((cp) => (cp.miles = 25));
    expect(outlook(r, depart, DET)).toMatchObject({ kind: 'high', stretch: { fromMile: 25, toMile: 75 } });
  });
});
