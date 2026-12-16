import { describe, expect, it } from 'vitest';
import { get } from './client';

describe('GET /health', () => {
  it('is up, on the offline providers', async () => {
    const { status, body } = await get('/health');
    expect(status).toBe(200);
    expect(body).toEqual({ status: 'ok', routing: 'fake', weather: 'fake' });
  });
});

