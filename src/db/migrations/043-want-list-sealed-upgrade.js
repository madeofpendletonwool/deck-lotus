/**
 * Upgrade an interim `want_list` (created by the first version of migration 041, before sealed
 * support) to the sealed-aware shape. Fresh databases already have kind/sealed_uuid from 041 and
 * this is a no-op; databases that ran the interim 041 (which recorded 041 by filename and so won't
 * re-run the edited version) get rebuilt here, and the old uq_want_user_card_printing index is
 * replaced by the per-kind partial indexes.
 */
export function up(db) {
  const cols = db.pragma(`table_info(want_list)`).map((c) => c.name);
  if (cols.includes('kind') && cols.includes('sealed_uuid')) {
    console.log('⊘ want_list already sealed-aware');
    return;
  }

  db.exec(`
    CREATE TABLE want_list_new (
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

    INSERT INTO want_list_new
      (id, user_id, kind, card_id, sealed_uuid, printing_id, status, quantity, target_price,
       source, notes, ordered_at, received_at, watch_id, created_at, updated_at)
    SELECT id, user_id, 'card', card_id, NULL, printing_id, status, quantity, target_price,
       source, notes, ordered_at, received_at, watch_id, created_at, updated_at
    FROM want_list;
  `);

  // Drop the interim unique index (it treated NULL card_id as distinct) and swap the tables over.
  db.exec(`DROP INDEX IF EXISTS uq_want_user_card_printing;`);
  db.exec(`DROP TABLE want_list;`);
  db.exec(`ALTER TABLE want_list_new RENAME TO want_list;`);
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_want_card
      ON want_list(user_id, card_id, IFNULL(printing_id, 0)) WHERE kind = 'card';
    CREATE UNIQUE INDEX IF NOT EXISTS uq_want_sealed
      ON want_list(user_id, sealed_uuid) WHERE kind = 'sealed';
    CREATE INDEX IF NOT EXISTS idx_want_user_status
      ON want_list(user_id, status);
  `);
  console.log('✓ Upgraded want_list to sealed-aware shape');
}

export function down(db) {
  // Rebuild back to the interim card-only shape.
  const cols = db.pragma(`table_info(want_list)`).map((c) => c.name);
  if (!cols.includes('kind')) return;
  db.exec(`
    CREATE TABLE want_list_old (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      card_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
      printing_id INTEGER REFERENCES printings(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'wanted' CHECK (status IN ('wanted','ordered','received')),
      quantity INTEGER NOT NULL DEFAULT 1,
      target_price REAL, source TEXT, notes TEXT,
      ordered_at TEXT, received_at TEXT,
      watch_id INTEGER REFERENCES price_watches(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    INSERT INTO want_list_old (id,user_id,card_id,printing_id,status,quantity,target_price,source,notes,ordered_at,received_at,watch_id,created_at,updated_at)
      SELECT id,user_id,card_id,printing_id,status,quantity,target_price,source,notes,ordered_at,received_at,watch_id,created_at,updated_at
      FROM want_list WHERE kind = 'card';
    DROP INDEX IF EXISTS uq_want_card;
    DROP INDEX IF EXISTS uq_want_sealed;
    DROP INDEX IF EXISTS idx_want_user_status;
    DROP TABLE want_list;
    ALTER TABLE want_list_old RENAME TO want_list;
    CREATE UNIQUE INDEX uq_want_user_card_printing ON want_list(user_id, card_id, IFNULL(printing_id,0));
    CREATE INDEX idx_want_user_status ON want_list(user_id, status);
  `);
}
