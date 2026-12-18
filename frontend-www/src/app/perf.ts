/** Timings the app records about itself, and what the map last drew, readable as window.__perf (the browser tests read them). */
export const perf = {
  bootMs: 0, // navigation start → routes on the map
  framesMs: 0, // frames request → first field image drawn
  firstFieldMs: 0, // building the first field image
  warmMs: 0, // CPU spent warming the other frames and images
  warmWallMs: 0, // wall time until warm-up finished
  swap: [] as number[], // per slider move: drawing the cached field image
  loadEditMs: 0, // load edit → new plan painted
  particleMs: 0,
  fps: 0,
  particles: 0,
  // The map draws on a canvas: what is on it, for tests to compare with the plan.
  drawn: { routes: [] as string[], selected: -1, checkpoints: 0, ends: [] as number[][] },
};

declare global {
  interface Window {
    __perf: typeof perf;
  }
}
window.__perf = perf;

export function recordSwap(ms: number) {
  perf.swap.push(ms);
  if (perf.swap.length > 200) perf.swap.shift();
}
