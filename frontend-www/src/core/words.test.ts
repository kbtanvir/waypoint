import { describe, expect, it } from 'vitest';
import type { Recommendation, Route } from '../api/generated/waypoint';
import { outlook, pill, PILLS, stretchText, verdict } from './words';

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

const rec = (winner: number, decidingCriterion: string | null): Recommendation =>
  ({ winner, decidingCriterion } as unknown as Recommendation);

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

describe('the verdict', () => {
  it('says "safest" when risk decided the pick', () => {
    const routes = [route('Northern', [0, 2, 0], 250, { highMi: 25, avgRisk: 0.5 }), route('Direct', [0, 0, 0], 268)];
    expect(verdict(routes, rec(1, 'high_mi'), 'Detroit, MI'))
      .toBe("Take the Direct route. It's your safest way to Detroit, MI. Northern is 18 min faster, but the weather on it is worse.");
  });

  it('a two-way tie on risk is joint safest, and the fastest', () => {
    const routes = [route('Northern', [0, 0, 0], 343), route('Direct', [0, 0, 0], 268), route('Southern', [0, 1, 0], 286, { avgRisk: 0.3 })];
    expect(verdict(routes, rec(1, 'mins'), 'Detroit, MI')).toBe("Take the Direct route. It's joint safest with Northern, and the fastest.");
  });

  it('a two-way tie with a faster, riskier route says so', () => {
    const routes = [route('Northern', [0, 2, 0], 250, { highMi: 25, avgRisk: 0.5 }), route('Direct', [0, 0, 0], 268), route('Southern', [0, 0, 0], 286)];
    expect(verdict(routes, rec(1, 'mins'), 'Detroit, MI'))
      .toBe("Take the Direct route. It's joint safest with Southern, and faster. Northern is 18 min faster, but the weather on it is worse.");
  });

  it('a three-way tie is as safe as the others', () => {
    const routes = [route('Northern', [0, 0, 0], 250), route('Direct', [0, 0, 0], 268), route('Southern', [0, 0, 0], 286)];
    expect(verdict(routes, rec(0, 'mins'), 'Detroit, MI')).toBe("Take the Northern route. It's as safe as the others, and the fastest.");
  });

  it('a tie with two of three others names both', () => {
    const routes = [route('A', [0, 0], 250), route('B', [0, 0], 268), route('C', [0, 0], 286), route('D', [2, 0], 240, { highMi: 25, avgRisk: 1 })];
    expect(verdict(routes, rec(0, 'mins'), 'X')).toBe("Take the A route. It's joint safest with B and C, and the fastest of them. D is 10 min faster, but the weather on it is worse.");
  });
});
