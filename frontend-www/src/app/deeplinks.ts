/** Deep links: ?load ?spacing ?dep ?h ?layer ?route ?cp ?drawer ?rules ?light ?mm ?demo */

import type { Layer } from '../core/ramps';
import { LAYERS } from '../core/ramps';

export type DeepLinks = {
  load?: number;
  spacing?: 10 | 25 | 50;
  dep?: number; // hours after the default departure
  hour?: number;
  layer?: Layer;
  route?: number; // 0-based
  cp?: [route: number, checkpoint: number]; // 0-based
  drawer: boolean;
  rules: boolean;
  light: boolean;
  /** Replay the scripted demo storm, even on a server running live. */
  demo: boolean;
  mm: boolean;
};

const num = (q: URLSearchParams, k: string) => {
  const v = q.get(k);
  if (v === null || v.trim() === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};

export function readDeepLinks(search: string): DeepLinks {
  const q = new URLSearchParams(search);
  const spacing = num(q, 'spacing');
  const layer = q.get('layer') as Layer | null;
  const route = num(q, 'route');
  const cp = q.get('cp')?.split('.').map(Number);
  return {
    load: num(q, 'load'),
    spacing: spacing === 10 || spacing === 25 || spacing === 50 ? spacing : undefined,
    dep: num(q, 'dep'),
    hour: num(q, 'h'),
    layer: layer && LAYERS.includes(layer) ? layer : undefined,
    route: route !== undefined ? route - 1 : undefined,
    cp: cp && cp.length === 2 && cp.every(Number.isFinite) ? [cp[0] - 1, cp[1] - 1] : undefined,
    drawer: q.has('drawer'),
    rules: q.has('rules'),
    light: q.has('light'),
    demo: q.has('demo'),
    mm: q.has('mm'),
  };
}
