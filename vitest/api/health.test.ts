import { describe, expect, it } from 'vitest';
import { get } from './client';

describe('GET /health', () => {
  it('is up, on the offline providers', async () => {
    const { status, body } = await get('/health');
    expect(status).toBe(200);
    // The rest of the suite asserts the demo scenario, which only the fake providers replay.
    expect(body).toEqual({ status: 'ok', routing: 'fake', weather: 'fake' });
  });
});

describe('GET /trips/defaults', () => {
  it('is the demo trip: tomorrow 08:00, 35,000 lb, 25 mi spacing', async () => {
    const { status, body } = await get('/trips/defaults');
    expect(status).toBe(200);
    expect(body).toMatchObject({ loadLb: 35000, spacingMi: 25 });
    expect(Date.parse(body.departAt)).toBeGreaterThan(Date.now());
    expect(new Date(body.departAt).getUTCMinutes()).toBe(0);
  });
});
