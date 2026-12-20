// Compares the last snapshot of cons (gftvfurst_con_state) with what OneLink
// has now (gftvonelink_furcons) and says what changed. Pure: no I/O.
//
// Kinds: new (not in the snapshot), status, dates (start, end or the written
// date text), removed (in the snapshot, gone now). On the very first run the
// snapshot is empty, so everything would look new: that run reports no
// changes and just fills the snapshot (firstRun).

function day(value) {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  return String(value).slice(0, 10);
}

function text(value) {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  return String(value);
}

// The columns kept in the snapshot, from a DB row (or an earlier snapshot row).
function stateRow(row) {
  return {
    id: row.id,
    year: row.year === undefined ? null : row.year,
    name: row.name,
    region: text(row.region),
    country: text(row.country),
    status: text(row.status),
    start_date: day(row.start_date),
    end_date: day(row.end_date),
    date_text: text(row.date_text),
  };
}

function datesOf(state) {
  return { start: state.start_date, end: state.end_date, dateText: state.date_text };
}

function summary(state) {
  return { status: state.status, region: state.region, ...datesOf(state) };
}

export function diffCons(snapshotRows, currentRows) {
  const snapshot = new Map();
  for (const row of snapshotRows || []) {
    snapshot.set(row.id, stateRow(row));
  }
  const firstRun = snapshot.size === 0;
  const changes = [];
  const upserts = [];
  const seen = new Set();

  for (const row of currentRows || []) {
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
