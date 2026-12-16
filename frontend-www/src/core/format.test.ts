import { describe, expect, it } from 'vitest';
import { clock, clockSpan, clockZ, fmtDepart, fromZonedInput, toZonedInput } from './format';

const CHI = 'America/Chicago', DET = 'America/Detroit';
const depart = Date.parse('2026-12-17T14:00:00Z'); // 08:00 in Chicago

describe('clock times in the zone of the place', () => {
  it('leaving Chicago at 08:00, a 4h28m drive arrives in Detroit at 13:28 ET', () => {
    expect(clockZ(depart, CHI, depart)).toBe('08:00 CT');
    expect(clockZ(depart + 268 * 60e3, DET, depart)).toBe('13:28 ET');
    expect(fmtDepart(depart, CHI)).toBe('Thu 17 Dec 08:00 CT');
  });

  it('names the day when a time falls on another day in that zone', () => {
    expect(clock(depart + 17 * 3600e3, CHI, depart)).toBe('Fri 01:00');
    expect(clock(depart + 15 * 3600e3, DET, depart)).toBe('Fri 00:00');
  });

  it('names the zone once for a range inside one zone, at both ends across a line', () => {
    expect(clockSpan(depart, DET, depart + 3600e3, DET, depart)).toBe('09:00–10:00 ET');
    expect(clockSpan(depart, CHI, depart + 3600e3, DET, depart)).toBe('08:00 CT–10:00 ET');
  });

  it('the departure field round-trips as wall time in the origin zone, across a DST change', () => {
    expect(toZonedInput(depart, CHI)).toBe('2026-12-17T08:00');
    expect(fromZonedInput('2026-12-17T08:00', CHI)).toBe(depart);
    expect(fromZonedInput('2026-07-01T08:00', CHI)).toBe(Date.parse('2026-07-01T13:00:00Z'));
    expect(fromZonedInput('2026-03-08T03:30', CHI)).toBe(Date.parse('2026-03-08T08:30:00Z'));
    expect(fromZonedInput('nope', CHI)).toBeNaN();
  });
});
