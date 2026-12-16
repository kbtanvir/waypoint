import { describe, expect, it } from 'vitest';
import { bandLevel, classify, riskScore, roundWeather } from './rules';

// The shared vectors: the server's pytest suite runs the same table.
const VECTORS: [wind: number, rain: number, snow: number, load: number, level: number][] = [
  [0, 0.25, 0, 0, 2],
  [0, 0.1, 0, 0, 1],
  [0, 1.0, 0, 0, 3],
  [0, 1.01, 0, 0, 4],
  [35, 0, 0, 40000, 2],
  [35, 0, 0, 40001, 3],
  [45, 0, 0, 30000, 3],
  [45, 0, 0, 30001, 4],
  [54, 0, 0, 0, 3],
  [55, 0, 0, 0, 4],
  [0, 0, 3.0, 0, 3],
  [0, 0, 3.1, 0, 4],
];

describe('classify', () => {
  it.each(VECTORS)('wind %s, rain %s, snow %s, load %s → level %s', (wind, rain, snow, load, level) => {
    expect(classify({ wind, rain, snow }, load).level).toBe(level);
  });

  it.each([
    ['wind', 24, 0], ['wind', 25, 1], ['wind', 35, 2], ['wind', 45, 3],
    ['rain', 0.09, 0], ['rain', 0.24, 1], ['rain', 0.49, 2], ['rain', 0.5, 3],
    ['snow', 0.4, 0], ['snow', 0.5, 1], ['snow', 1.0, 2], ['snow', 2.0, 3], ['snow', 3.0, 3],
  ] as const)('%s %s is level %s: bands include their lower bound', (f, v, level) => {
    expect(bandLevel(f, v)).toBe(level);
  });

  it('names the load rule first when it sets the level', () => {
    const r = classify({ wind: 40, rain: 0.6, snow: 0 }, 41000);
    expect(r.level).toBe(3);
    expect(r.causes.map((c) => c.factor)).toEqual(['load', 'rain']);
  });

  it('wind 55 is No Travel from the table, not the load rule', () => {
    const r = classify({ wind: 55, rain: 0, snow: 0 }, 50000);
    expect([r.level, r.loadRule]).toEqual([4, null]);
  });
});

describe('roundWeather', () => {
  it('rounds half up to display precision and clamps negatives', () => {
    expect(roundWeather({ wind: 34.5, rain: 0.125, snow: 2.95 })).toEqual({ wind: 35, rain: 0.13, snow: 3.0 });
    expect(roundWeather({ wind: -1, rain: -0.2, snow: -0.01 })).toEqual({ wind: 0, rain: 0, snow: 0 });
  });
});

describe('riskScore', () => {
  it.each(VECTORS)('floors to the classify level (%s, %s, %s, %s)', (wind, rain, snow, load, level) => {
    const s = riskScore(wind, rain, snow, load);
    expect(Math.floor(s)).toBe(level);
    expect(s - level).toBeLessThan(0.99);
  });

  it('recolours with the load: the same wind is Severe only when heavy', () => {
    expect(Math.floor(riskScore(40, 0, 0, 35000))).toBe(2);
    expect(Math.floor(riskScore(40, 0, 0, 45000))).toBe(3);
  });
});
