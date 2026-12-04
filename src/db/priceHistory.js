/**
 * Writing price history. Used by the card data sync (scripts/import-mtgjson.js), the daily
 * capture and the 90-day backfill (scripts/price-history.js), so it takes a better-sqlite3
 * handle rather than the app's shared connection.
 *
 * Nothing here deletes history except applyRetention, which only trims days older than the
 * retention window an admin chose. Syncs, restores and re-imports never touch these tables.
 */
import {
  PROVIDER_CODES, FINISH_CODES, USD_PROVIDERS, mergeSeries, diffPoints, valueAt,
} from '../../shared/priceHistory.js';

export const PRICE_TYPES = ['normal', 'foil', 'etched'];

/** Every printing someone owns, has in a deck, or watches (by card), for the "tracked" scope. */
export function trackedUuids(db) {
  const rows = db.prepare(`
    SELECT p.uuid FROM owned_printings op JOIN printings p ON p.id = op.printing_id
    UNION SELECT p.uuid FROM deck_cards dc JOIN printings p ON p.id = dc.printing_id
    UNION SELECT p.uuid FROM price_watches w JOIN cards c ON c.name = w.card_name JOIN printings p ON p.card_id = c.id
  `).all();
  return new Set(rows.map((r) => r.uuid));
}

/**
 * A writer for one capture run. Call record() per series, then finish() to log the days.
 * The caller owns transactions: wrap batches of record() calls in db.transaction.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{ source: string, scope?: 'all'|'tracked', providers?: string[] }} options
 */
export function createHistoryRecorder(db, { source, scope = 'all', providers = USD_PROVIDERS } = {}) {
  const tracked = scope === 'tracked' ? trackedUuids(db) : null;
  const getSeries = db.prepare(`SELECT id, first_day, last_day, last_cents FROM price_series WHERE printing_uuid = ? AND provider = ? AND finish = ?`);
  const insertSeries = db.prepare(`INSERT INTO price_series (printing_uuid, provider, finish, first_day, last_day, last_cents) VALUES (?, ?, ?, ?, ?, ?)`);
  const updateSeries = db.prepare(`UPDATE price_series SET first_day = ?, last_day = ?, last_cents = ? WHERE id = ?`);
  const getPoints = db.prepare(`SELECT day, cents FROM price_points WHERE series_id = ? ORDER BY day`).raw();
  const upsertPoint = db.prepare(`INSERT INTO price_points (series_id, day, cents) VALUES (?, ?, ?) ON CONFLICT(series_id, day) DO UPDATE SET cents = excluded.cents`);
  const deletePoint = db.prepare(`DELETE FROM price_points WHERE series_id = ? AND day = ?`);
  const providerSet = new Set(providers);
  const days = new Map(); // day -> series seen that day
  let series = 0;
  let pointsWritten = 0;

  const countDay = (day) => days.set(day, (days.get(day) || 0) + 1);

  /**
   * Record observations [day, cents] (sorted by day) for one series.
   * Returns false when the scope or provider leaves it out.
   */
  function record(uuid, provider, finish, observations) {
    if (!observations.length || !providerSet.has(provider)) return false;
    if (tracked && !tracked.has(uuid)) return false;
    const providerCode = PROVIDER_CODES[provider];
    const finishCode = FINISH_CODES[finish];
    if (providerCode == null || finishCode == null) return false;
    series++;
    for (const [day] of observations) countDay(day);

    const row = getSeries.get(uuid, providerCode, finishCode);
    const first = observations[0][0];
    const last = observations[observations.length - 1][0];

    if (!row) {
      const merged = mergeSeries([], observations, null);
      const id = insertSeries.run(uuid, providerCode, finishCode, first, merged.lastDay, valueAt(merged.points, merged.lastDay)).lastInsertRowid;
      for (const [day, cents] of merged.points) upsertPoint.run(id, day, cents);
      pointsWritten += merged.points.length;
      return true;
    }

    // The daily case: one new day after everything stored. Only a changed price needs a point.
    if (observations.length === 1 && first > row.last_day) {
      const cents = observations[0][1];
      if (cents !== row.last_cents) {
        upsertPoint.run(row.id, first, cents);
        pointsWritten++;
      }
      updateSeries.run(row.first_day, first, cents, row.id);
      return true;
    }

    // Anything else (a backfill, a re-capture of a day we have) merges with what's stored
    const existing = getPoints.all(row.id);
    const merged = mergeSeries(existing, observations, row.last_day);
    const { remove, upsert } = diffPoints(existing, merged.points);
    for (const day of remove) deletePoint.run(row.id, day);
    for (const [day, cents] of upsert) upsertPoint.run(row.id, day, cents);
    pointsWritten += upsert.length;
    updateSeries.run(Math.min(row.first_day, first), merged.lastDay, valueAt(merged.points, merged.lastDay), row.id);
    return true;
  }

  /** Log which days this run covered. Only days with a real share of series count as captured. */
  function finish() {
    const logDay = db.prepare(`
      INSERT INTO price_history_days (day, source, series) VALUES (?, ?, ?)
      ON CONFLICT(day) DO UPDATE SET source = excluded.source, series = MAX(series, excluded.series), captured_at = datetime('now')
    `);
    db.transaction(() => {
      for (const [day, count] of days) logDay.run(day, source, count);
    })();
    return { series, points: pointsWritten, days: days.size };
  }

  return { record, finish };
}

/**
 * Record one MTGJSON price entry ({ paper: { provider: { retail: { finish: { date: price } } } } }).
 * `toDay`/`toCents` are passed in so this file stays free of date handling.
 */
export function recordMtgjsonEntry(recorder, uuid, entry, { dayFromDate, toCents }) {
  let written = 0;
  const paper = entry?.paper;
  if (!paper) return 0;
  for (const provider of Object.keys(paper)) {
    const retail = paper[provider]?.retail;
    if (!retail) continue;
    for (const finish of PRICE_TYPES) {
      const byDate = retail[finish];
      if (!byDate || typeof byDate !== 'object') continue;
      const observations = [];
      for (const date of Object.keys(byDate).sort()) {
        const cents = toCents(byDate[date]);
        if (cents != null) observations.push([dayFromDate(date), cents]);
      }
      if (recorder.record(uuid, provider, finish, observations)) written++;
    }
  }
  return written;
}

/**
 * Trim history older than `retentionDays` (0 keeps everything). Each series keeps its last point
 * at or before the cutoff, so prices on the cutoff day stay right.
 */
export function applyRetention(db, retentionDays, today) {
  if (!retentionDays || retentionDays <= 0) return { points: 0, series: 0 };
  const cutoff = today - retentionDays;
  return db.transaction(() => {
    const deadSeries = db.prepare(`SELECT id FROM price_series WHERE last_day < ?`).all(cutoff).map((r) => r.id);
    const dropPoints = db.prepare(`DELETE FROM price_points WHERE series_id = ?`);
    const dropSeries = db.prepare(`DELETE FROM price_series WHERE id = ?`);
    for (const id of deadSeries) {
      dropPoints.run(id);
      dropSeries.run(id);
    }
    const points = db.prepare(`
      DELETE FROM price_points
      WHERE day < ?
        AND EXISTS (SELECT 1 FROM price_points later
                    WHERE later.series_id = price_points.series_id AND later.day > price_points.day AND later.day <= ?)
    `).run(cutoff, cutoff).changes;
    db.prepare(`UPDATE price_series SET first_day = ? WHERE first_day < ?`).run(cutoff, cutoff);
    db.prepare(`DELETE FROM price_history_days WHERE day < ?`).run(cutoff);
    return { points, series: deadSeries.length };
  })();
}
