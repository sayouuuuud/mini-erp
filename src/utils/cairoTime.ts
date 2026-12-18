/**
 * Shared Africa/Cairo timezone helpers so all financial date filters, presets,
 * daily boundaries, and audit windows agree regardless of host/browser timezone.
 */

const CAIRO_TZ = 'Africa/Cairo';
const ISO_DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

const cairoDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: CAIRO_TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
});

/**
 * Convert an ISO timestamp, date string, or Date object into 'YYYY-MM-DD'
 * evaluated strictly in the Africa/Cairo timezone.
 */
export function toCairoDateKey(value?: string | Date | null): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (ISO_DATE_ONLY_RE.test(trimmed)) {
      const [y, m, d] = trimmed.split('-').map(Number);
      const check = new Date(Date.UTC(y, m - 1, d));
      if (
        check.getUTCFullYear() === y &&
        check.getUTCMonth() + 1 === m &&
        check.getUTCDate() === d
      ) {
        return trimmed;
      }
      return null;
    }
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) return null;
    return cairoDateFormatter.format(parsed);
  }
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return cairoDateFormatter.format(value);
  }
  return null;
}

export function getCairoTodayKey(now: Date = new Date()): string {
  return cairoDateFormatter.format(now);
}

export function getCairoMonthKey(now: Date = new Date()): string {
  return getCairoTodayKey(now).slice(0, 7);
}

export function addCairoDays(dateKey: string, deltaDays: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d + deltaDays, 12, 0, 0));
  return utc.toISOString().slice(0, 10);
}

/**
 * Map a calendar preset to inclusive [from, to] Cairo date keys ('YYYY-MM-DD').
 * Returns empty bounds for 'all' or 'custom'.
 */
export function getCairoPresetDateRange(
  preset: string,
  now: Date = new Date()
): { from: string; to: string } {
  const today = getCairoTodayKey(now);
  const [yearStr, monthStr, dayStr] = today.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);

  switch (preset) {
    case 'today':
      return { from: today, to: today };
    case 'yesterday': {
      const yest = addCairoDays(today, -1);
      return { from: yest, to: yest };
    }
    case 'last_7_days':
      return { from: addCairoDays(today, -6), to: today };
    case 'last_30_days':
      return { from: addCairoDays(today, -29), to: today };
    case 'this_week': {
      // Arab region week starts on Saturday (UTC day 6)
      const dow = new Date(Date.UTC(year, month - 1, day, 12, 0, 0)).getUTCDay();
      const diff = (dow + 1) % 7;
      return { from: addCairoDays(today, -diff), to: today };
    }
    case 'last_week': {
      const dow = new Date(Date.UTC(year, month - 1, day, 12, 0, 0)).getUTCDay();
      const diff = (dow + 1) % 7;
      const lastFriday = addCairoDays(today, -diff - 1);
      return { from: addCairoDays(lastFriday, -6), to: lastFriday };
    }
    case 'this_month':
      return { from: `${yearStr}-${monthStr}-01`, to: today };
    case 'last_month': {
      const prevMonthEnd = new Date(Date.UTC(year, month - 1, 0, 12, 0, 0));
      const pmYear = prevMonthEnd.getUTCFullYear();
      const pmMonth = String(prevMonthEnd.getUTCMonth() + 1).padStart(2, '0');
      const pmLastDay = String(prevMonthEnd.getUTCDate()).padStart(2, '0');
      return {
        from: `${pmYear}-${pmMonth}-01`,
        to: `${pmYear}-${pmMonth}-${pmLastDay}`
      };
    }
    case 'this_quarter': {
      const qStartMonth = Math.floor((month - 1) / 3) * 3 + 1;
      return {
        from: `${yearStr}-${String(qStartMonth).padStart(2, '0')}-01`,
        to: today
      };
    }
    case 'this_year':
      return { from: `${yearStr}-01-01`, to: today };
    case 'all':
    case 'custom':
    default:
      return { from: '', to: '' };
  }
}

/**
 * Inclusive Africa/Cairo date range comparison. Missing/invalid timestamps are
 * excluded when an active bound exists so undated rows never leak into filtered periods.
 */
export function isIsoInCairoRange(
  dateStr?: string | null,
  fromKey?: string,
  toKey?: string
): boolean {
  if (!fromKey && !toKey) return true;
  const itemKey = toCairoDateKey(dateStr);
  if (!itemKey) return false;
  if (fromKey && itemKey < fromKey) return false;
  if (toKey && itemKey > toKey) return false;
  return true;
}
