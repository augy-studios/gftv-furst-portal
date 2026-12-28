// Calendar-day arithmetic on YYYY-MM-DD strings. Everything is Singapore time
// (GFTV's home) because the sheet, the OneLink sync and the Monday digest all
// count days there. Strings compare correctly with < and > in this format.

const SGT_OFFSET_MS = 8 * 3600 * 1000;

// Today as YYYY-MM-DD in Singapore time.
export function todayInSingapore(now = new Date()) {
  return new Date(now.getTime() + SGT_OFFSET_MS).toISOString().slice(0, 10);
}

// 0 = Sunday .. 6 = Saturday, as the weekday is in Singapore right now.
export function sgWeekday(now = new Date()) {
  return new Date(now.getTime() + SGT_OFFSET_MS).getUTCDay();
}

// Moves a YYYY-MM-DD date by a number of days (negative goes back).
export function shiftDays(isoDate, days) {
  const [year, month, day] = String(isoDate).split('-').map(Number);
  const moved = new Date(Date.UTC(year, month - 1, day + days));
  return moved.toISOString().slice(0, 10);
}

// The Monday that starts the week a YYYY-MM-DD date is in (Monday to Sunday).
export function mondayOf(isoDate) {
  const weekday = new Date(`${isoDate}T00:00:00Z`).getUTCDay();
  return shiftDays(isoDate, -((weekday + 6) % 7));
}

// Returns the first value that is a non-empty text, or null when none is.
function firstText(...candidates) {
  for (const candidate of candidates) {
    if (candidate) {
      return candidate;
    }
  }
  return null;
}

// A con's first and last day, from either a public Con (start/end) or a
// database row (start_date/end_date). A con with only one date is a one day con.
export function conRange(con) {
  if (!con) {
    return null;
  }
  const start = firstText(con.start, con.start_date);
  if (!start) {
    return null;
  }
  let end = firstText(con.end, con.end_date);
  if (!end || end < start) {
    end = start;
  }
  return { start, end };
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
