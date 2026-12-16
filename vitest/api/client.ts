// Talks to a running backend. Point TEST_API_URL at its /api root.
const base = process.env.TEST_API_URL;
if (!base) throw new Error('Missing required environment variable TEST_API_URL');

export const API = base.replace(/\/$/, '');

export async function get<T = any>(path: string): Promise<{ status: number; body: T }> {
  const r = await fetch(API + path);
  return { status: r.status, body: (await r.json()) as T };
}
