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

export const fetchHealth = async (): Promise<Health> => unwrap<Health>(await health());
export const fetchDefaults = async (): Promise<TripDefaults> => unwrap<TripDefaults>(await tripDefaults());
export const fetchPlan = async (trip: TripInputRequest, signal?: AbortSignal): Promise<TripResponse> =>
  unwrap<TripResponse>(await planTrip(trip, { signal }));
export const fetchFrames = async (trip: TripInputRequest, signal?: AbortSignal): Promise<FramesResponse> =>
  unwrap<FramesResponse>(await tripFrames(trip, { signal }));
