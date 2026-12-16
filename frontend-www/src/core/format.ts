export const HOUR_MS = 3600e3;
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const pad = (n: number) => String(n).padStart(2, '0');
export const fmtInt = (n: number) => Math.round(n).toLocaleString('en-US');
export const duration = (m: number) => `${Math.floor(m / 60)}h ${String(Math.round(m % 60)).padStart(2, '0')}m`;
export const routeNo = (i: number) => `Route ${pad(i + 1)}`;

/*
 * Clock times are always shown in the zone of the place they describe (the server names the
 * IANA zone of every place and checkpoint), never in the browser's zone: a driver leaving
 * Chicago at 08:00 arrives in Detroit at 13:28 ET.
 */

type Wall = { y: number; mo: number; d: number; h: number; mi: number; wd: string; abbr: string };
const formats = new Map<string, Intl.DateTimeFormat>();

/** Wall-clock parts of an instant in a zone, with the zone's short name ("CT", "ET"). */
export function wall(ms: number, zone: string): Wall {
  let f = formats.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hourCycle: 'h23', weekday: 'short', year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', timeZoneName: 'shortGeneric',
    });
    formats.set(zone, f);
  }
  const p: Record<string, string> = {};
  for (const { type, value } of f.formatToParts(ms)) p[type] = value;
  return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, wd: p.weekday, abbr: p.timeZoneName };
}

export const zoneAbbr = (ms: number, zone: string) => wall(ms, zone).abbr;

/** "10:23", or "Fri 03:10" when it falls on another day than refMs (both in this zone). */
export function clock(ms: number, zone: string, refMs: number): string {
  const w = wall(ms, zone), r = wall(refMs, zone), hm = `${pad(w.h)}:${pad(w.mi)}`;
  return w.y === r.y && w.mo === r.mo && w.d === r.d ? hm : `${w.wd} ${hm}`;
}

/** clock() with the zone named: "13:28 ET". */
export const clockZ = (ms: number, zone: string, refMs: number) => `${clock(ms, zone, refMs)} ${zoneAbbr(ms, zone)}`;

/** A time range, naming the zone once when both ends share it: "10:23–11:10 ET", "11:40 CT–12:10 ET". */
export function clockSpan(a: number, aZone: string, b: number, bZone: string, refMs: number): string {
  const za = zoneAbbr(a, aZone), zb = zoneAbbr(b, bZone);
  return za === zb ? `${clock(a, aZone, refMs)}–${clock(b, bZone, refMs)} ${zb}` : `${clockZ(a, aZone, refMs)}–${clockZ(b, bZone, refMs)}`;
}

/** "Thu 17 Dec 08:00 CT" */
export function fmtDepart(ms: number, zone: string): string {
  const w = wall(ms, zone);
  return `${w.wd} ${w.d} ${MON[w.mo - 1]} ${pad(w.h)}:${pad(w.mi)} ${w.abbr}`;
}

/** Value for an <input type="datetime-local">, as wall time in the zone. */
export function toZonedInput(ms: number, zone: string): string {
  const w = wall(ms, zone);
  return `${w.y}-${pad(w.mo)}-${pad(w.d)}T${pad(w.h)}:${pad(w.mi)}`;
}

/** The instant a datetime-local value means as wall time in the zone; NaN if it doesn't parse. */
export function fromZonedInput(value: string, zone: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value);
  if (!m) return NaN;
  const target = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  const offset = (ms: number) => {
    const w = wall(ms, zone);
    return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi) - Math.floor(ms / 60e3) * 60e3;
  };
  let ms = target - offset(target);
  ms = target - offset(ms); // second pass settles instants near a daylight-saving change
  return ms;
}
