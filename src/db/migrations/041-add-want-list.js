/**
 * Want list and purchase pipeline.
 *
 * Kyle's buying flow, tracked inside Deck Lotus:
 *   wanted  -> you're after the card; watched with a price alert (linked price_watch, added in a
 *              later step; watch_id is nullable until then).
 *   ordered -> you bought it; it moves to the incoming pile, alert stops, history kept.
 *   received-> it arrived; copies are added to the collection and the row leaves the pipeline.
 *
 * A want MAY be for a card you already own (another copy, or a better printing), so nothing here
 * filters on ownership. One row per (user, card, printing): printing_id NULL means "any printing
 * of this card" and is stored as 0 in the unique index so several any-printing wants can't collide.
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS want_list (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      card_id       INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
      printing_id   INTEGER REFERENCES printings(id) ON DELETE SET NULL,
      status        TEXT NOT NULL DEFAULT 'wanted' CHECK (status IN ('wanted','ordered','received')),
      quantity      INTEGER NOT NULL DEFAULT 1,
      target_price  REAL,
      source        TEXT,
      notes         TEXT,
      ordered_at    TEXT,
      received_at   TEXT,
      watch_id      INTEGER REFERENCES price_watches(id) ON DELETE SET NULL,
      created_at    TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE UNIQUE INDEX IF NOT EXISTS uq_want_user_card_printing
      ON want_list(user_id, card_id, IFNULL(printing_id, 0));
    CREATE INDEX IF NOT EXISTS idx_want_user_status
      ON want_list(user_id, status);
  `);
  console.log('✓ Added want list (purchase pipeline)');
}

export function down(db) {
  db.exec(`DROP TABLE IF EXISTS want_list`);
}
