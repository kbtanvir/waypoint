/** Colour ramps for the weather layers, anchored on the rule thresholds so the legend equals the rules. */

export type Layer = 'wind' | 'rain' | 'snow' | 'risk';
export const LAYERS: Layer[] = ['wind', 'rain', 'snow', 'risk'];

type Stop = [value: number, hex: string, alpha: number];

export const RAMPS: Record<Layer, Stop[]> = {
  wind: [[0, '#28306a', 0.8], [12, '#2c5b96', 0.8], [25, '#2a9a92', 0.8], [35, '#c9b13d', 0.82], [45, '#e2672f', 0.85], [55, '#c32b5c', 0.88], [70, '#7d1a6a', 0.9]],
  // Stacked bands: dry is clear, light rain a faint edge, each heavier band a brighter blob inside
  // the last. Every colour change is centred on a rule threshold with a short soft edge.
  rain: [[0, '#4a72bb', 0], [0.015, '#4a72bb', 0], [0.088, '#4f7cc6', 0.24],
    [0.112, '#2b9ea8', 0.5], [0.228, '#33b0b2', 0.55],
    [0.272, '#d2c143', 0.64], [0.46, '#ddcc4d', 0.68],
    [0.54, '#ee7c2f', 0.76], [0.93, '#ea6a30', 0.79],
    [1.07, '#da3d5f', 0.86], [1.6, '#a8327f', 0.9]],
  snow: [[0, '#3f5f99', 0], [0.15, '#4f74b3', 0.3], [0.5, '#6b8ee0', 0.6], [1.0, '#8b6be0', 0.72], [2.0, '#b452d6', 0.82], [3.0, '#e94fbf', 0.9], [4.0, '#ff9fe6', 0.95]],
  risk: [[0, '#16a34a', 0.06], [0.9, '#16a34a', 0.2], [1.06, '#eab308', 0.5], [1.9, '#eab308', 0.56], [2.06, '#ea580c', 0.6], [2.9, '#ea580c', 0.66],
    [3.06, '#dc2626', 0.68], [3.9, '#dc2626', 0.74], [4.06, '#a3134f', 0.78], [5, '#a3134f', 0.82]],
};

export const LAYER_INFO: Record<Layer, { name: string; icon: string; unit: string; labels: string[]; ticks: number[] }> = {
  wind: { name: 'Wind', icon: '≋', unit: 'Wind · mph', labels: ['0', '25', '35', '45', '55+'], ticks: [0, 25, 35, 45, 55, 70] },
  rain: { name: 'Rain', icon: '☂', unit: 'Rain · in/hr', labels: ['0', '0.10', '0.25', '0.50', '>1.00'], ticks: [0, 0.1, 0.25, 0.5, 1.0, 1.5] },
  snow: { name: 'Snow', icon: '❄', unit: 'Snow · in/hr', labels: ['0', '0.5', '1.0', '2.0', '>3.0'], ticks: [0, 0.5, 1.0, 2.0, 3.0, 4.0] },
  risk: { name: 'Risk', icon: '◆', unit: 'Risk at load', labels: ['Low', 'Mod', 'High', 'Sev', 'No trav'], ticks: [0, 1, 2, 3, 4, 4] },
};

/** Rain legend: one chip per band colour, labelled with the band's lower bound. */
export const RAIN_CHIPS = [
  { v: 1.2, lo: 1.0, prefix: '>', lvl: 'No Travel' },
  { v: 0.75, lo: 0.5, prefix: '', lvl: 'Severe' },
  { v: 0.37, lo: 0.25, prefix: '', lvl: 'High' },
  { v: 0.17, lo: 0.1, prefix: '', lvl: 'Moderate' },
  { v: 0.06, lo: 0.1, prefix: '<', lvl: 'Light' },
];

export const MM_PER_IN = 25.4;
export const mm1 = (v: number) => (Math.round(v * MM_PER_IN * 10) / 10).toFixed(1);
export const fmtRain = (v: number, unit: 'in' | 'mm') => (unit === 'mm' ? `${mm1(v)} mm/hr` : `${v.toFixed(2)} in/hr`);

const hexRgb = (h: string) => [1, 3, 5].map((k) => parseInt(h.slice(k, k + 2), 16));

/** [r, g, b, alpha 0..1] at a value. */
export function rampAt(layer: Layer, v: number): [number, number, number, number] {
  const s = RAMPS[layer];
  if (v <= s[0][0]) return [...hexRgb(s[0][1]), s[0][2]] as [number, number, number, number];
  for (let k = 1; k < s.length; k++) {
    if (v <= s[k][0]) {
      const t = (v - s[k - 1][0]) / (s[k][0] - s[k - 1][0]);
      const a = hexRgb(s[k - 1][1]), b = hexRgb(s[k][1]);
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, s[k - 1][2] + (s[k][2] - s[k - 1][2]) * t];
    }
  }
  const last = s[s.length - 1];
  return [...hexRgb(last[1]), last[2]] as [number, number, number, number];
}

export const css = (c: number[], alpha = c[3]) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${alpha.toFixed(2)})`;

// 1024-step lookup tables, so colouring a cell is a few array reads.
export const LUT_MAX: Record<Layer, number> = { wind: 80, rain: 2, snow: 5, risk: 5 };
export const LUT_N = 1024;
const luts: Partial<Record<Layer, Uint8ClampedArray>> = {};
export function lut(layer: Layer): Uint8ClampedArray {
  const hit = luts[layer];
  if (hit) return hit;
  const t = new Uint8ClampedArray(LUT_N * 4);
  for (let k = 0; k < LUT_N; k++) {
    const c = rampAt(layer, (k / (LUT_N - 1)) * LUT_MAX[layer]);
    t.set([c[0], c[1], c[2], c[3] * 255], k * 4);
  }
  return (luts[layer] = t);
}
