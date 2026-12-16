import { describe, expect, it } from 'vitest';
import { type FieldGrid, gridCorners, sampleField } from './field';
import { LUT_N, lut, rampAt } from './ramps';

const grid: FieldGrid = {
  west: -90, north: 44, cellLon: 1, cellLat: 1, cols: 3, rows: 2, n: 6,
  near: new Float32Array(6), band: new Float32Array(6),
};

describe('sampleField', () => {
  const arr = [0, 10, 20, 30, 40, 50]; // row 0 (north) then row 1

  it('hits cell centres exactly', () => {
    expect(sampleField(grid, arr, -89.5, 43.5)).toBe(0);
    expect(sampleField(grid, arr, -88.5, 43.5)).toBe(10);
  });

  it('is bilinear between centres', () => {
    expect(sampleField(grid, arr, -89, 43)).toBeCloseTo(20); // midway between 0, 10, 30, 40
  });

  it('is 0 outside the centres', () => {
    expect(sampleField(grid, arr, -95, 43)).toBe(0);
  });

  it('gives the image corners north-west first', () => {
    expect(gridCorners(grid)).toEqual([[-90, 44], [-87, 44], [-87, 42], [-90, 42]]);
  });
});

describe('ramps', () => {
  it('dry is transparent and No Travel rain is opaque', () => {
    expect(rampAt('rain', 0)[3]).toBe(0);
    expect(rampAt('rain', 1.2)[3]).toBeGreaterThan(0.85);
  });

  it('rain changes colour band at each rule threshold', () => {
    const hue = (v: number) => rampAt('rain', v).slice(0, 3).map(Math.round).join();
    expect(hue(0.2)).not.toBe(hue(0.3));
    expect(hue(0.4)).not.toBe(hue(0.6));
  });

  it('builds a full lookup table', () => {
    expect(lut('wind')).toHaveLength(LUT_N * 4);
  });
});
