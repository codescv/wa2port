/** Calendar fields of an instant in a time zone (`java.time.ZonedDateTime` subset). */
export interface ZonedParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
  readonly millis: number;
  /** Offset from UTC in minutes (east positive). */
  readonly offsetMinutes: number;
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string | undefined): Intl.DateTimeFormat {
  const key = timeZone ?? '';
  let f = fmtCache.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      ...(timeZone ? { timeZone } : {}),
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    fmtCache.set(key, f);
  }
  return f;
}

/** Splits [epochMs] into calendar fields in [timeZone] (IANA id; default = runtime zone; `UTC` ok). */
export function zonedParts(epochMs: number, timeZone?: string): ZonedParts {
  const ms = ((epochMs % 1000) + 1000) % 1000;
  const base = epochMs - ms;
  const parts = formatter(timeZone).formatToParts(new Date(base));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const year = get('year');
  const month = get('month');
  const day = get('day');
  const hour = get('hour') % 24;
  const minute = get('minute');
  const second = get('second');
  const asUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  const offsetMinutes = Math.round((asUtc - base) / 60000);
  return { year, month, day, hour, minute, second, millis: ms, offsetMinutes };
}

/** Epoch millis of a local date-time in [timeZone] (earlier offset on DST overlaps, like `ZonedDateTime.of`). */
export function localToEpochMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  millis: number,
  timeZone?: string,
): number | null {
  const d = new Date(Date.UTC(year, month - 1, day, hour, minute, second, millis));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  const guess = d.getTime();
  // Two passes resolve the offset at the target local time.
  let t = guess - zonedParts(guess, timeZone).offsetMinutes * 60000;
  t = guess - zonedParts(t, timeZone).offsetMinutes * 60000;
  return t;
}

const p2 = (n: number) => String(n).padStart(2, '0');
const p3 = (n: number) => String(n).padStart(3, '0');
const p4 = (n: number) => (n < 0 ? '-' + String(-n).padStart(4, '0') : String(n).padStart(4, '0'));

/** `yyyy-MM-dd'T'HH:mm:ss.SSSxxx` (explicit numeric offset, never `Z`). */
export function formatIsoLocalOffset(epochMs: number, timeZone?: string): string {
  const z = zonedParts(epochMs, timeZone);
  const off = z.offsetMinutes;
  const sign = off < 0 ? '-' : '+';
  const a = Math.abs(off);
  return `${p4(z.year)}-${p2(z.month)}-${p2(z.day)}T${p2(z.hour)}:${p2(z.minute)}:${p2(z.second)}.${p3(z.millis)}${sign}${p2(Math.trunc(a / 60))}:${p2(a % 60)}`;
}

/** `yyyyMMdd-HHmmss`. */
export function formatFileStamp(epochMs: number, timeZone?: string): string {
  const z = zonedParts(epochMs, timeZone);
  return `${p4(z.year)}${p2(z.month)}${p2(z.day)}-${p2(z.hour)}${p2(z.minute)}${p2(z.second)}`;
}

export { p2 as pad2 };
