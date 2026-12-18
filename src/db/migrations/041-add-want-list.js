/**
 * Want list and purchase pipeline.
 *
 * Kyle's buying flow, tracked inside Deck Lotus:
 *   wanted  -> you're after the item; watched with a price alert (cards only for now; watch_id
 *              links a price_watch, created when a target price is set).
 *   ordered -> you bought it; it moves to the incoming pile, alert stops, history kept.
 *   received-> it arrived; it's added to your collection and the row leaves the pipeline.
 *
 * A want is either a CARD (card_id, optional printing_id) or a SEALED product (sealed_uuid). It
 * may be for something you already own — wanting another copy or a better printing is normal —
 * so nothing here filters on ownership.
 *
 * Sealed wants point at the MTGJSON uuid, not the row id, because sealed_products is wiped and
 * rebuilt on every card-data sync — the same reason owned_sealed keys on uuid. `kind` says which
 * kind of want a row is, and the CHECK keeps card_id / sealed_uuid mutually exclusive to it.
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS want_list (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind          TEXT NOT NULL DEFAULT 'card' CHECK (kind IN ('card','sealed')),
      card_id       INTEGER REFERENCES cards(id) ON DELETE CASCADE,
      sealed_uuid   TEXT,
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
      updated_at    TEXT NOT NULL DEFAULT (datetime('now')),
      CHECK ((kind = 'card'   AND card_id IS NOT NULL AND sealed_uuid IS NULL)
          OR (kind = 'sealed' AND sealed_uuid IS NOT NULL AND card_id IS NULL AND printing_id IS NULL))
    );

    CREATE UNIQUE INDEX IF NOT EXISTS uq_want_card
      ON want_list(user_id, card_id, IFNULL(printing_id, 0)) WHERE kind = 'card';
    CREATE UNIQUE INDEX IF NOT EXISTS uq_want_sealed
      ON want_list(user_id, sealed_uuid) WHERE kind = 'sealed';
    CREATE INDEX IF NOT EXISTS idx_want_user_status
      ON want_list(user_id, status);
  `);
  console.log('✓ Added want list (cards + sealed purchase pipeline)');
}

export function down(db) {
  db.exec(`DROP TABLE IF EXISTS want_list`);
}
