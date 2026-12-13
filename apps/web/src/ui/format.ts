// The house format of dates and numbers (owner, 2026-12-13): `13.12.2026, 14:05`, 24 h, a space between thousands
// (`10 091 049`). One format in every product and language. Anything unreadable shows as `—`, never `Invalid Date`.

/** What a value that cannot be read shows as. */
export const NO_VALUE = '—';

/** A no-break space: thousands never split across lines. */
const GROUP = '\u00a0';

export type DateValue = Date | string | number | null | undefined;

export interface DateOptions {
  /** An IANA zone such as `Europe/Kyiv`; default the browser's. */
  timeZone?: string | undefined;
}

// `2026-12-13`: a day on the calendar, not a moment, so no time zone moves it to the 12th.
const CALENDAR = /^(\d{4})-(\d{2})-(\d{2})$/;

function calendarDay(value: DateValue): string | null {
  if (typeof value !== 'string') return null;
  const match = CALENDAR.exec(value.trim());
  if (!match) return null;
  const [, y = '', m = '', d = ''] = match;
  const day = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  // 2026-02-30 rolls over to March: not a day.
  if (day.getUTCFullYear() !== Number(y) || day.getUTCMonth() !== Number(m) - 1 || day.getUTCDate() !== Number(d)) return NO_VALUE;
  return `${d}.${m}.${y}`;
}

function toDate(value: DateValue): Date | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

const dateFormats = new Map<string, Intl.DateTimeFormat>();

function fields(date: Date, timeZone: string | undefined): Record<string, string> {
  const key = timeZone ?? '';
  let format = dateFormats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    dateFormats.set(key, format);
  }
  const out: Record<string, string> = {};
  for (const part of format.formatToParts(date)) out[part.type] = part.value;
  return out;
}

/** `13.12.2026`. A `YYYY-MM-DD` string is that day as written; a Date, an ISO moment or epoch ms is the day in `timeZone`. */
export function formatDate(value: DateValue, { timeZone }: DateOptions = {}): string {
  const day = calendarDay(value);
  if (day) return day;
  const date = toDate(value);
  if (!date) return NO_VALUE;
  const f = fields(date, timeZone);
  return `${f.day}.${f.month}.${f.year}`;
}

/** `13.12.2026, 14:05`, 24 h. A `YYYY-MM-DD` string has no time and shows as the date alone. */
export function formatDateTime(value: DateValue, { timeZone }: DateOptions = {}): string {
  const day = calendarDay(value);
  if (day) return day;
  const date = toDate(value);
  if (!date) return NO_VALUE;
  const f = fields(date, timeZone);
  return `${f.day}.${f.month}.${f.year}, ${f.hour}:${f.minute}`;
}

const numberFormats = new Map<string, Intl.NumberFormat>();

/** `10 091 049`, `1 234.5`, `12%` with `{ style: 'percent' }`; any `Intl.NumberFormat` option, the grouping is ours. */
export function formatNumber(value: number | bigint | string | null | undefined, options: Intl.NumberFormatOptions = {}): string {
  if (value === null || value === undefined) return NO_VALUE;
  let n: number | bigint;
  if (typeof value === 'string') {
    if (value.trim() === '') return NO_VALUE;
    n = Number(value);
  } else n = value;
  if (typeof n === 'number' && !Number.isFinite(n)) return NO_VALUE;
  const key = JSON.stringify(options);
  let format = numberFormats.get(key);
  if (!format) {
    format = new Intl.NumberFormat('en-US', options);
    numberFormats.set(key, format);
  }
  return format
    .formatToParts(n)
    .map((part) => (part.type === 'group' ? GROUP : part.value))
    .join('');
}
