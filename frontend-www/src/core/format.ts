export const HOUR_MS = 3600e3;
const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const pad = (n: number) => String(n).padStart(2, '0');
export const fmtInt = (n: number) => Math.round(n).toLocaleString('en-US');
export const duration = (m: number) => `${Math.floor(m / 60)}h ${String(Math.round(m % 60)).padStart(2, '0')}m`;
export const routeNo = (i: number) => `Route ${pad(i + 1)}`;

const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();

/** "10:23", or "Fri 03:10" when it falls on another day than refMs. */
export function clock(ms: number, refMs: number): string {
  const d = new Date(ms), hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return sameDay(ms, refMs) ? hm : `${DAY[d.getDay()]} ${hm}`;
}

export function fmtDepart(ms: number): string {
  const d = new Date(ms);
  return `${DAY[d.getDay()]} ${d.getDate()} ${MON[d.getMonth()]} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Value for an <input type="datetime-local">, in local time. */
export function toLocalInput(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
