/** Thin wrappers over the generated client: unwrap the data or throw the server's message. */

import {
  health,
  planTrip,
  tripDefaults,
  tripFrames,
  type FramesResponse,
  type Health,
  type TripDefaults,
  type TripInputRequest,
  type TripResponse,
} from '../api/generated/waypoint';

export class ApiError extends Error {}

type Result<T> = { status: number; data: unknown } & ({ status: 200; data: T } | { status: number; data: unknown });

function unwrap<T>(res: Result<T>): T {
  if (res.status === 200) return res.data as T;
  const detail = (res.data as { detail?: string; errors?: Record<string, string[]> }) ?? {};
  const fields = detail.errors ? ' ' + Object.values(detail.errors).flat().join(' ') : '';
  throw new ApiError((detail.detail ?? `Request failed (${res.status}).`) + fields);
}

/** Anything in front of the app (a CDN, a proxy) may answer with a page of its own instead of JSON. */
const UNREADABLE = 'The server did not answer properly. Try again in a minute.';

async function call<T>(send: () => Promise<Result<T>>): Promise<T> {
  let res: Result<T>;
  try {
    res = await send();
  } catch (e) {
    if (e instanceof SyntaxError) throw new ApiError(UNREADABLE);
    throw e;
  }
  return unwrap(res);
}

export const fetchHealth = (): Promise<Health> => call<Health>(() => health());
export const fetchDefaults = (): Promise<TripDefaults> => call<TripDefaults>(() => tripDefaults());
export const fetchPlan = (trip: TripInputRequest, signal?: AbortSignal): Promise<TripResponse> =>
  call<TripResponse>(() => planTrip(trip, { signal }));
export const fetchFrames = (trip: TripInputRequest, signal?: AbortSignal): Promise<FramesResponse> =>
  call<FramesResponse>(() => tripFrames(trip, { signal }));
