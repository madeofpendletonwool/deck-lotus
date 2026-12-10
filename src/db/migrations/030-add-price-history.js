/**
 * Price history, value snapshots and percent-move price watches.
 *
 * price_series: one row per printing, provider and finish (see shared/priceHistory.js for the
 *   codes). No foreign key to printings: a card data sync deletes and re-imports every printing,
 *   and history must survive that. MTGJSON uuids are stable across imports.
 * price_points: change points only ([day, cents] when the price differs from the point before),
 *   WITHOUT ROWID so a row is just its key and price.
 * price_history_days: which days were captured and from where, for coverage and gap display.
 * collection_value_snapshots / deck_value_snapshots: what a collection or deck was actually worth
 *   on a day, written after price captures. User data, so it's backed up.
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS price_series (
      id INTEGER PRIMARY KEY,
      printing_uuid TEXT NOT NULL,
      provider INTEGER NOT NULL,
      finish INTEGER NOT NULL,
      first_day INTEGER NOT NULL,
      last_day INTEGER NOT NULL,
      last_cents INTEGER NOT NULL,
      UNIQUE (printing_uuid, provider, finish)
    );

    CREATE TABLE IF NOT EXISTS price_points (
      series_id INTEGER NOT NULL,
      day INTEGER NOT NULL,
      cents INTEGER NOT NULL,
      PRIMARY KEY (series_id, day)
    ) WITHOUT ROWID;

    CREATE TABLE IF NOT EXISTS price_history_days (
      day INTEGER PRIMARY KEY,
      source TEXT NOT NULL,
      series INTEGER NOT NULL DEFAULT 0,
      captured_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS collection_value_snapshots (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      day INTEGER NOT NULL,
      value_cents INTEGER NOT NULL,
      nonfoil_cents INTEGER NOT NULL DEFAULT 0,
      foil_cents INTEGER NOT NULL DEFAULT 0,
      card_count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, day)
    ) WITHOUT ROWID;

    CREATE TABLE IF NOT EXISTS deck_value_snapshots (
      deck_id INTEGER NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
      day INTEGER NOT NULL,
      value_cents INTEGER NOT NULL,
      card_count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (deck_id, day)
    ) WITHOUT ROWID;

    -- Percent-move and new-low watches, judged against price history rather than a live API.
    -- rule_type 'price' is the existing behaviour (target price or new low from live checks).
    ALTER TABLE price_watches ADD COLUMN rule_type TEXT NOT NULL DEFAULT 'price';
    ALTER TABLE price_watches ADD COLUMN pct_change REAL;
    ALTER TABLE price_watches ADD COLUMN window_days INTEGER;
  `);
}

export function down(db) {
  db.exec(`
    DROP TABLE IF EXISTS price_points;
    DROP TABLE IF EXISTS price_series;
    DROP TABLE IF EXISTS price_history_days;
    DROP TABLE IF EXISTS collection_value_snapshots;
    DROP TABLE IF EXISTS deck_value_snapshots;
    ALTER TABLE price_watches DROP COLUMN rule_type;
    ALTER TABLE price_watches DROP COLUMN pct_change;
    ALTER TABLE price_watches DROP COLUMN window_days;
  `);
}
