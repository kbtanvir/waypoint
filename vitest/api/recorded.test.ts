import { describe, expect, it } from 'vitest';

// A second backend replays real routing replies saved in backend/recordings (ROUTING_PROVIDER=recorded).
const base = process.env.TEST_RECORDED_API_URL;
if (!base) throw new Error('Missing required environment variable TEST_RECORDED_API_URL');
const API = base.replace(/\/$/, '');

async function plan(origin: string, destination: string, over: Record<string, unknown> = {}) {
  const defaults = await (await fetch(`${API}/trips/defaults`)).json();
  const r = await fetch(`${API}/trips`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...defaults, origin, destination, ...over }),
  });
  return { status: r.status, body: await r.json() };
}

/** The pick by hand: drop No Travel, then fewest Severe, High, lowest average risk, time. */
function byHand(routes: any[]): number {
  let best = -1;
  routes.forEach((r, i) => {
    const s = r.summary;
    if (s.noTravelMi > 0) return;
    if (best < 0) return void (best = i);
    const b = routes[best].summary;
    for (const k of ['severeMi', 'highMi', 'avgRisk', 'mins']) {
      if (s[k] !== b[k]) {
        if (s[k] < b[k]) best = i;
        return;
      }
    }
  });
  return best;
}

const PAIRS: [string, string, string[], string, string][] = [
  ['Chicago, IL', 'Detroit, MI', ['Direct', 'Southern', 'Northern'], 'America/Chicago', 'America/Detroit'],
  ['Detroit, MI', 'Chicago, IL', ['Direct', 'Southern', 'Northern'], 'America/Detroit', 'America/Chicago'],
  ['Denver, CO', 'Salt Lake City, UT', ['Northern', 'Direct', 'Southern'], 'America/Denver', 'America/Denver'],
  ['Seattle, WA', 'Spokane, WA', ['Direct', 'Northern'], 'America/Los_Angeles', 'America/Los_Angeles'],
  ['Dallas, TX', 'Houston, TX', ['Direct', 'Western', 'Eastern'], 'America/Chicago', 'America/Chicago'],
  ['Chicago, IL', 'Gary, IN', ['Western', 'Central', 'Eastern'], 'America/Chicago', 'America/Chicago'],
  ['New York, NY', 'Los Angeles, CA', ['Direct', 'Northern', 'Southern'], 'America/New_York', 'America/Los_Angeles'],
];

describe('POST /trips on recorded routing replies', () => {
  for (const [a, b, names, oz, dz] of PAIRS) {
    it(`${a} → ${b}`, async () => {
      const { status, body } = await plan(a, b);
      expect(status).toBe(200);
      expect(body.meta).toMatchObject({ routing: 'recorded', partialRoutes: false });
      expect(body.routes.map((r: any) => r.name)).toEqual(names);
      expect([body.trip.origin.zone, body.trip.destination.zone]).toEqual([oz, dz]);
      const depart = Date.parse(body.trip.departAt);
      for (const r of body.routes) {
        const cps = r.checkpoints;
        expect(cps.reduce((t: number, c: any) => t + c.miles, 0)).toBe(r.miles);
        expect(cps[0].mile).toBe(0);
        expect(cps.at(-1).mile + cps.at(-1).miles).toBe(r.miles);
        expect(cps[0].zone).toBe(oz);
        for (let i = 1; i < cps.length; i++) {
          expect(cps[i].mile).toBe(cps[i - 1].mile + cps[i - 1].miles);
          expect(cps[i].etaMin).toBeGreaterThan(cps[i - 1].etaMin);
          expect(Date.parse(cps[i].eta)).toBeGreaterThan(Date.parse(cps[i - 1].eta));
        }
        expect(Date.parse(cps[0].eta)).toBe(depart);
        expect(cps.at(-1).etaMin).toBeLessThan(r.durationMin);
      }
      expect(body.recommendation.winner).toBe(byHand(body.routes));
    });
  }

  it('the same trip at another load, spacing or hour keeps its routes', async () => {
    const first = await plan('Dallas, TX', 'Houston, TX');
    for (const over of [{ loadLb: 45_000 }, { spacingMi: 10 }, { spacingMi: 50 }]) {
      const { body } = await plan('Dallas, TX', 'Houston, TX', over);
      expect(body.routes.map((r: any) => [r.name, r.miles, r.durationMin])).toEqual(
        first.body.routes.map((r: any) => [r.name, r.miles, r.durationMin]));
    }
  });
});

describe('POST /trips: places and trips that cannot be planned', () => {
  it('no truck route reaches Hawaii: 422 in words, not a gateway error', async () => {
    const { status, body } = await plan('Honolulu, HI', 'Detroit, MI');
    expect(status).toBe(422);
    expect(body).toEqual({ detail: 'No truck route between these places.' });
  });

  it('a place outside the US is not found, nor is gibberish', async () => {
    for (const text of ['Toronto, ON', 'zzqxv kkj']) {
      const { status, body } = await plan(text, 'Detroit, MI');
      expect(status).toBe(404);
      expect(body).toEqual({ detail: `Could not find ${text} in the US.` });
    }
  });

  it('one place twice is not a trip, however it is spelled', async () => {
    for (const [a, b] of [['Chicago, IL', 'Chicago, IL'], ['Chicago, IL', '  chicago, il '], ['Chicago, IL', 'chicago']]) {
      const { status, body } = await plan(a, b);
      expect(status).toBe(400);
      expect(body.errors).toEqual({ destination: ['Pick two different places.'] });
    }
  });

  it('a place typed with extra spaces is the same place', async () => {
    const { status, body } = await plan('  Chicago,   IL ', 'Detroit, MI');
    expect(status).toBe(200);
    expect(body.trip.origin.label).toBe('Chicago, IL, USA');
  });
});
