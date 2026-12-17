import { describe, expect, it } from 'vitest';
import { demoTrip, post } from './client';

const NORTHERN = 0, DIRECT = 1, SOUTHERN = 2;
const plan = async (over = {}) => post('/trips', await demoTrip(over));

describe('POST /trips: the demo script', () => {
  it('default: Northern is out on a gust cell, Direct wins on high miles', async () => {
    const { status, body } = await plan();
    expect(status).toBe(200);
    expect(body.routes.map((r: any) => r.name)).toEqual(['Northern', 'Direct', 'Southern']);
    const [n, d, s] = body.routes;
    expect(n.summary.noTravelMi).toBe(50);
    expect([d.summary.highMi, s.summary.highMi]).toEqual([50, 100]);
    expect(body.recommendation).toMatchObject({
      winner: DIRECT, runnerUp: SOUTHERN, selected: DIRECT, decidingCriterion: 'high_mi',
      order: [DIRECT, SOUTHERN, NORTHERN], viable: [DIRECT, SOUTHERN],
      why: 'Route 02: 0 severe mi on both; ties broken on high miles (50 mi vs 100 mi on Route 03).',
      excluded: ['Route 01 excluded: 50 mi No Travel.'],
    });
    expect(body.routes.map((r: any) => [r.brief.status, r.brief.state])).toEqual([
      ['not_recommended', 'stop'], ['recommended', 'caution'], ['alternative', 'caution'],
    ]);
    expect(d.brief.reason).toBe('Avoids the 53 mph gusts on the Northern route (lakeshore).');
    expect(n.brief.reason).toBe('53 mph gusts with 35,000 lb make it No Travel for 50 mi.');
    expect(d.brief.watch).toMatchObject({ level: 2, hazard: '42 mph winds', fromMile: 150, toMile: 200 });
  });

  it('names the time zone of every place and checkpoint', async () => {
    const { body } = await plan();
    expect(body.trip.origin.zone).toBe('America/Chicago');
    expect(body.trip.destination.zone).toBe('America/Detroit');
    for (const r of body.routes) {
      expect(r.checkpoints[0].zone).toBe('America/Chicago');
      expect(r.checkpoints.every((c: any) => typeof c.zone === 'string' && c.zone.length > 0)).toBe(true);
      expect(r.checkpoints.some((c: any) => c.zone !== 'America/Chicago')).toBe(true); // they cross into Eastern time
    }
  });

  it('45,000 lb: the squall on Direct turns Severe, Southern wins', async () => {
    const { body } = await plan({ loadLb: 45000 });
    expect(body.routes[DIRECT].summary.severeMi).toBeGreaterThan(0);
    expect(body.recommendation).toMatchObject({ winner: SOUTHERN, decidingCriterion: 'severe_mi' });
  });

  it('25,000 lb: Northern drops to Severe and still loses', async () => {
    const { body } = await plan({ loadLb: 25000 });
    expect(body.routes[NORTHERN].summary).toMatchObject({ noTravelMi: 0, severeMi: 50 });
    expect(body.recommendation.winner).toBe(DIRECT);
  });

  it('a load-only change never refetches weather', async () => {
    const trip = await demoTrip({ departH: 3 });
    await post('/trips', trip);
    const { body } = await post('/trips', { ...trip, loadLb: 41000 });
    expect(body.meta.weatherFetched).toBe(0);
  });

  it.each([[10, [27, 29, 30]], [25, [11, 12, 12]], [50, [6, 6, 6]]])('%i mi spacing tells the same story', async (spacing, counts) => {
    const { body } = await plan({ spacingMi: spacing });
    expect(body.routes.map((r: any) => r.checkpoints.length)).toEqual(counts);
    expect(body.recommendation.winner).toBe(DIRECT);
    expect(body.routes[NORTHERN].summary.noTravelMi).toBeGreaterThan(0);
  });

  it('+10 h: the cells have passed and the fastest route wins', async () => {
    const { body } = await plan({ departH: 10 });
    expect(body.recommendation).toMatchObject({ winner: NORTHERN, decidingCriterion: 'mins' });
    expect(body.routes.map((r: any) => r.brief.state)).toEqual(['go', 'go', 'go']);
  });

  it.each([19, 22, 26, 30])('+%i h: a cold front leaves no safe route', async (h) => {
    const { body } = await plan({ departH: h });
    expect(body.recommendation.winner).toBe(-1);
    expect(body.recommendation.selected).toBe(body.recommendation.order[0]);
    expect(body.routes.every((r: any) => r.brief.status === 'no_safe_route')).toBe(true);
  });
});

describe('POST /trips: route and checkpoint shape', () => {
  it('checkpoints carry ETA, forecast hour, rounded weather and risk', async () => {
    const { body } = await plan();
    const trip = body.trip;
    expect(trip.origin.label).toBe('Chicago, IL');
    for (const route of body.routes) {
      expect(route.geometry.length).toBeGreaterThan(2);
      expect(route.checkpoints.reduce((m: number, c: any) => m + c.miles, 0)).toBe(route.miles);
      route.checkpoints.forEach((c: any, i: number) => {
        expect(c.index).toBe(i);
        expect(c.mile).toBe(i * 25);
        expect(Date.parse(c.eta) - Date.parse(trip.departAt)).toBeCloseTo(c.etaMin * 60e3, -1);
        const nearest = Math.round((Date.parse(c.eta) - Date.parse(trip.frameStart)) / 3600e3);
        expect(c.forecastHour).toBe(nearest);
        expect(Date.parse(c.forecastAt)).toBe(Date.parse(trip.frameStart) + nearest * 3600e3);
        expect(Number.isInteger(c.weather.wind)).toBe(true);
        expect(c.weather.rain).toBe(Math.round(c.weather.rain * 100) / 100);
        expect(c.risk.level).toBe(Math.max(c.risk.loadRule?.level ?? 0, ...c.risk.factors.map((f: any) => f.level)));
        expect(c.risk.label).toBe(['Low', 'Moderate', 'High', 'Severe', 'No Travel'][c.risk.level]);
      });
    }
    const last = body.routes[NORTHERN].checkpoints.at(-1);
    expect([last.mile, last.miles]).toEqual([250, 12]);
  });

  it('the load rule is named as the cause when it sets the level', async () => {
    const { body } = await plan();
    const worst = body.routes[NORTHERN].checkpoints.find((c: any) => c.risk.level === 4);
    expect(worst.risk.causes[0]).toMatchObject({ factor: 'load', rule: { overLb: 30000, level: 4 } });
  });
});

describe('POST /trips: the demo switch', () => {
  it('demo: true replays the scripted storm and reports the simulated sources', async () => {
    const { status, body } = await plan({ demo: true });
    expect(status).toBe(200);
    expect(body.meta).toMatchObject({ routing: 'fake', weather: 'fake' });
    expect(body.routes.map((r: any) => r.name)).toEqual(['Northern', 'Direct', 'Southern']);
    expect(body.recommendation).toMatchObject({ winner: DIRECT, decidingCriterion: 'high_mi' });
    expect(body.routes[DIRECT].brief.reason).toBe('Avoids the 53 mph gusts on the Northern route (lakeshore).');
    const frames = await post('/trips/frames', await demoTrip({ demo: true }));
    expect(frames.status).toBe(200);
    expect(frames.body.meta.weather).toBe('fake');
  });

  it('demo must be a boolean', async () => {
    const { status, body } = await plan({ demo: 'storm' as any });
    expect(status).toBe(400);
    expect(body.errors).toHaveProperty('demo');
  });
});

describe('POST /trips: validation', () => {
  it.each([
    ['spacing not 10/25/50', { spacingMi: 20 }, 'spacingMi'],
    ['negative load', { loadLb: -1 }, 'loadLb'],
    ['missing origin', { origin: '' }, 'origin'],
    ['departure too far out', { departH: 24 * 20 }, 'departAt'],
  ])('rejects %s', async (_name, over, field) => {
    const { status, body } = await post('/trips', await demoTrip(over as any));
    expect(status).toBe(400);
    expect(body.errors).toHaveProperty(field);
  });
});
