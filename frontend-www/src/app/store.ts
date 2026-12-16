/** A tiny observable value. The forecast hour lives here so slider moves skip React. */
export type Store<T> = { get(): T; set(v: T): void; subscribe(fn: () => void): () => void };

export function createStore<T>(initial: T): Store<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(v) {
      if (Object.is(v, value)) return;
      value = v;
      listeners.forEach((fn) => fn());
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

/** Hours after the departure hour shown on the map, 0–48. */
export const hourStore = createStore(0);
