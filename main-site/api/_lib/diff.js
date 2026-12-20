// Compares the last snapshot of cons (gftvfurst_con_state) with what OneLink
// has now (gftvonelink_furcons) and says what changed. Pure: no I/O.
//
// Kinds: new (not in the snapshot), status, dates (start, end or the written
// date text), removed (in the snapshot, gone now). On the very first run the
// snapshot is empty, so everything would look new: that run reports no
// changes and just fills the snapshot (firstRun).

function listOrEmpty(list) {
  if (Array.isArray(list)) {
    return list;
  }
  return [];
}

// A date as YYYY-MM-DD, or null when empty.
function day(value) {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  return String(value).slice(0, 10);
}

// Text, or null when empty.
function text(value) {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  return String(value);
}

function yearOrNull(year) {
  if (year === undefined) {
    return null;
  }
  return year;
}

// The columns kept in the snapshot, from a DB row (or an earlier snapshot row).
function stateRow(row) {
  return {
    id: row.id,
    year: yearOrNull(row.year),
    name: row.name,
    region: text(row.region),
    country: text(row.country),
    status: text(row.status),
    start_date: day(row.start_date),
    end_date: day(row.end_date),
    date_text: text(row.date_text),
  };
}

// The date fields of a snapshot row, as the site names them.
function datesOf(state) {
  return { start: state.start_date, end: state.end_date, dateText: state.date_text };
}

// What the change log keeps of a con that appeared or went away. Only fields
// the site shows: status and dates.
function summary(state) {
  return { status: state.status, ...datesOf(state) };
}

// Compares the snapshot rows with the current rows and lists the changes, the
// snapshot rows to write, and whether this is the very first run.
export function diffCons(snapshotRows, currentRows) {
  const snapshot = new Map();
  for (const row of listOrEmpty(snapshotRows)) {
    snapshot.set(row.id, stateRow(row));
  }
  const firstRun = snapshot.size === 0;
  const changes = [];
  const upserts = [];
  const seen = new Set();

  for (const row of listOrEmpty(currentRows)) {
    const now = stateRow(row);
    seen.add(now.id);
    const before = snapshot.get(now.id);
    if (!before) {
      upserts.push(now);
      if (!firstRun) {
        changes.push({ conId: now.id, kind: 'new', name: now.name, year: now.year, country: now.country, before: null, after: summary(now) });
      }
      continue;
    }
    const statusChanged = before.status !== now.status;
    const datesChanged = before.start_date !== now.start_date || before.end_date !== now.end_date || before.date_text !== now.date_text;
    const quietChange = before.name !== now.name || before.region !== now.region || before.country !== now.country || before.year !== now.year;
    if (statusChanged) {
      changes.push({ conId: now.id, kind: 'status', name: now.name, year: now.year, country: now.country, before: { status: before.status }, after: { status: now.status } });
    }
    if (datesChanged) {
      changes.push({ conId: now.id, kind: 'dates', name: now.name, year: now.year, country: now.country, before: datesOf(before), after: datesOf(now) });
    }
    // A rename or region fix updates the snapshot but is not worth a message.
    if (statusChanged || datesChanged || quietChange) {
      upserts.push(now);
    }
  }

  for (const [id, before] of snapshot) {
    if (!seen.has(id)) {
      changes.push({ conId: id, kind: 'removed', name: before.name, year: before.year, country: before.country, before: summary(before), after: null });
    }
  }

  if (firstRun) {
    return { changes: [], upserts, firstRun: true };
  }
  return { changes, upserts, firstRun: false };
}

// A day with more removed cons than this share of the snapshot, or more than
// MAX_REMOVED_ROWS, is treated as a bad sync rather than real news.
const MAX_REMOVED_SHARE = 0.2;
const MAX_REMOVED_ROWS = 50;
// More new cons than this in one day is a bulk import (a new year tab), not news.
const MAX_NEW_ROWS = 40;

// Decides whether a diff is safe to log and announce. Returns
// { abort: reason or null, bulkNew: true when the new cons are a bulk import }.
// An aborted run changes nothing; a bulk import saves the snapshot silently.
export function judgeDiff(snapshotCount, currentCount, changes) {
  if (snapshotCount > 0 && currentCount === 0) {
    return { abort: 'the con list is empty but the snapshot is not (a bad sync?)', bulkNew: false };
  }
  const removedCount = changes.filter((change) => change.kind === 'removed').length;
  if (removedCount > MAX_REMOVED_ROWS || removedCount > snapshotCount * MAX_REMOVED_SHARE) {
    return { abort: `${removedCount} cons would be removed at once (a bad sync?)`, bulkNew: false };
  }
  const newCount = changes.filter((change) => change.kind === 'new').length;
  return { abort: null, bulkNew: newCount > MAX_NEW_ROWS };
}
