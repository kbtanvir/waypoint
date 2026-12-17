// Talks to a running backend. Point TEST_API_URL at its /api root.
const base = process.env.TEST_API_URL;
if (!base) throw new Error('Missing required environment variable TEST_API_URL');

export const API = base.replace(/\/$/, '');

export async function get<T = any>(path: string): Promise<{ status: number; body: T }> {
  const r = await fetch(API + path);
  return { status: r.status, body: (await r.json()) as T };
}

export async function post<T = any>(path: string, payload: unknown): Promise<{ status: number; body: T }> {
  const r = await fetch(API + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return { status: r.status, body: (await r.json()) as T };
}

export type TripInput = {
  origin: string;
  destination: string;
  departAt: string;
  loadLb: number;
  spacingMi: number;
  demo?: boolean;
};

/** The demo trip, optionally shifted: `departH` hours after the default departure. */
export async function demoTrip(over: Partial<TripInput> & { departH?: number } = {}): Promise<TripInput> {
  const { body } = await get<TripInput>('/trips/defaults');
  const { departH = 0, ...rest } = over;
  const departAt = new Date(Date.parse(body.departAt) + departH * 3600e3).toISOString();
  return { ...body, departAt, ...rest };
}
