/**
 * The client's copy of the risk rules. The server decides every checkpoint and the
 * recommendation; this copy only recolours the Risk layer when the load changes, and the
 * same test vectors as the server keep the two in step.
 *
 * Levels: 0 Low, 1 Moderate, 2 High, 3 Severe, 4 No Travel. Every band includes its lower
 * bound; rain and snow No Travel are strict (> 1.00, > 3.0), wind No Travel is >= 55.
 */

export const LEVELS = ['Low', 'Moderate', 'High', 'Severe', 'No Travel'] as const;
export const LEVEL_COLORS = ['#16a34a', '#eab308', '#ea580c', '#dc2626', '#881337'] as const;

export type Factor = 'wind' | 'rain' | 'snow';
export const FACTORS: Factor[] = ['wind', 'rain', 'snow'];

type Threshold = { label: string; unit: string; digits: number; bounds: [number, number, number, number]; strictTop: boolean };

export const THRESHOLDS: Record<Factor, Threshold> = {
  wind: { label: 'Wind', unit: 'mph', digits: 0, bounds: [25, 35, 45, 55], strictTop: false },
  rain: { label: 'Rain', unit: 'in/hr', digits: 2, bounds: [0.1, 0.25, 0.5, 1.0], strictTop: true },
  snow: { label: 'Snow', unit: 'in/hr', digits: 1, bounds: [0.5, 1.0, 2.0, 3.0], strictTop: true },
};

export type LoadRule = { minWind: number; maxWind: number; overLb: number; level: number; text: string };

/** Wind in [minWind, maxWind) with a load strictly over overLb raises the level. */
export const LOAD_RULES: LoadRule[] = [
  { minWind: 45, maxWind: 55, overLb: 30000, level: 4, text: 'Wind 45–54 mph with load over 30,000 lb → No Travel' },
  { minWind: 35, maxWind: 45, overLb: 40000, level: 3, text: 'Wind 35–44 mph with load over 40,000 lb → Severe' },
];

export type WeatherValues = { wind: number; rain: number; snow: number };

export function bandLevel(factor: Factor, value: number): number {
  const { bounds, strictTop } = THRESHOLDS[factor];
  if (strictTop ? value > bounds[3] : value >= bounds[3]) return 4;
  let level = 0;
  for (let i = 0; i < 3; i++) if (value >= bounds[i]) level = i + 1;
  return level;
}

export type Classified = {
  level: number;
  loadRule: LoadRule | null;
  /** What set the level: the load rule first, then every factor at that level. */
  causes: { factor: Factor | 'load'; value: number }[];
};

export function classify(w: WeatherValues, loadLb: number): Classified {
  const levels = FACTORS.map((f) => bandLevel(f, w[f]));
  const loadRule = LOAD_RULES.find((r) => w.wind >= r.minWind && w.wind < r.maxWind && loadLb > r.overLb) ?? null;
  const level = Math.max(loadRule ? loadRule.level : 0, ...levels);
  const causes: Classified['causes'] = [];
  if (loadRule && loadRule.level === level) causes.push({ factor: 'load', value: w.wind });
  if (level > 0) FACTORS.forEach((f, i) => levels[i] === level && causes.push({ factor: f, value: w[f] }));
  return { level, loadRule, causes };
}

/** Round to display precision before classifying, like the server (JS Math.round, half up). */
export function roundWeather(w: WeatherValues): WeatherValues {
  const r = (v: number, d: number) => Math.round(Math.max(0, v) * 10 ** d) / 10 ** d;
  return { wind: r(w.wind, 0), rain: r(w.rain, 2), snow: r(w.snow, 1) };
}

/**
 * Risk as a continuous score for the Risk layer: the level plus how far into its band the
 * deciding factor is. Integers are exactly the rule levels; the fraction only softens edges.
 */
export function riskScore(wind: number, rain: number, snow: number, loadLb: number): number {
  const r = classify(roundWeather({ wind, rain, snow }), loadLb);
  const c = r.causes[0];
  let f: number;
  if (!c) f = Math.max(wind / 25, rain / 0.1, snow / 0.5);
  else {
    const fac: Factor = c.factor === 'load' ? 'wind' : c.factor;
    const t = THRESHOLDS[fac].bounds;
    const b = [0, ...t, t[3] * 1.5];
    const l = bandLevel(fac, c.value);
    f = (c.value - b[l]) / (b[l + 1] - b[l]);
  }
  return r.level + Math.min(0.98, Math.max(0, f));
}
