// Calendar-day arithmetic on YYYY-MM-DD strings. Everything is Singapore time
// (GFTV's home) because the sheet, the OneLink sync and the Monday digest all
// count days there. Strings compare correctly with < and > in this format.

const SGT_OFFSET_MS = 8 * 3600 * 1000;

export function todayInSingapore(now = new Date()) {
  return new Date(now.getTime() + SGT_OFFSET_MS).toISOString().slice(0, 10);
}

// 0 = Sunday .. 6 = Saturday, as the weekday is in Singapore right now.
export function sgWeekday(now = new Date()) {
  return new Date(now.getTime() + SGT_OFFSET_MS).getUTCDay();
}

export function shiftDays(isoDate, days) {
  const [year, month, day] = String(isoDate).split('-').map(Number);
  const moved = new Date(Date.UTC(year, month - 1, day + days));
  return moved.toISOString().slice(0, 10);
}

// A con's first and last day, from either a public Con (start/end) or a
// database row (start_date/end_date). A con with only one date is a one day con.
export function conRange(con) {
  if (!con) {
    return null;
  }
  const start = con.start || con.start_date || null;
  const end = con.end || con.end_date || start;
  if (!start) {
    return null;
  }
  return { start, end: end < start ? start : end };
}

// True when any day of the con falls in fromIso..toIso, both inclusive.
// A con with no date overlaps nothing.
export function overlaps(con, fromIso, toIso) {
  const range = conRange(con);
  if (!range) {
    return false;
  }
  return range.start <= toIso && range.end >= fromIso;
}
