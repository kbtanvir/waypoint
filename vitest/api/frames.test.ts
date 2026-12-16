import { describe, expect, it } from 'vitest';
import { demoTrip, post } from './client';

describe('POST /trips/frames', () => {
  it('one grid, 49 hourly frames from the departure hour', async () => {
    const trip = await demoTrip({ departH: 0.5 });
    const { status, body } = await post('/trips/frames', trip);
    expect(status).toBe(200);
    const { grid, frames, start } = body;
    const n = grid.cols * grid.rows;
    expect(grid.near).toHaveLength(n);
    expect(grid.band).toHaveLength(n);
    expect(Date.parse(start)).toBe(Math.floor(Date.parse(trip.departAt) / 3600e3) * 3600e3);
    expect(frames.map((f: any) => f.hour)).toEqual([...Array(49).keys()]);
    for (const f of frames) {
      expect(Date.parse(f.validAt)).toBe(Date.parse(start) + f.hour * 3600e3);
      for (const k of ['wind', 'rain', 'snow', 'u', 'v']) expect(f[k]).toHaveLength(n);
    }
    // The grid holds every route.
    const routes = (await post('/trips', trip)).body.routes;
    const south = grid.north - grid.rows * grid.cellLat, east = grid.west + grid.cols * grid.cellLon;
    for (const r of routes) for (const [lon, lat] of r.geometry) {
      expect(lon).toBeGreaterThan(grid.west); expect(lon).toBeLessThan(east);
      expect(lat).toBeGreaterThan(south); expect(lat).toBeLessThan(grid.north);
    }
  });

  it('the front sweeps through: snow appears in the window, and later frames come from cache', async () => {
    const trip = await demoTrip({ departH: 1 });
    const first = await post('/trips/frames', trip);
    expect(Math.max(...first.body.frames.flatMap((f: any) => f.snow))).toBeGreaterThanOrEqual(0.5);
    const again = await post('/trips/frames', { ...trip, loadLb: 10000 });
    expect(again.body.meta.weatherFetched).toBe(0);
  });

  it('wind vectors match wind speed', async () => {
    const { body } = await post('/trips/frames', await demoTrip());
    const f = body.frames[3];
    f.wind.forEach((w: number, i: number) => expect(Math.hypot(f.u[i], f.v[i])).toBeCloseTo(w, 0));
  });
});

describe('GET /schema', () => {
  it('types every operation with a response schema', async () => {
    const r = await fetch(`${process.env.TEST_API_URL}/schema?format=json`);
    const schema = await r.json();
    const ops = Object.values<any>(schema.paths).flatMap((p) => Object.values<any>(p));
    expect(ops.length).toBe(4);
    for (const op of ops) expect(op.responses['200'].content['application/json'].schema.$ref).toMatch(/^#\/components\/schemas\//);
  });
});
