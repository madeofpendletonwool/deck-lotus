/**
 * Copy details, storage locations and pull lists (all optional, per user, off by default).
 *
 *  - owned_printings rows become "stacks": identical copies in one place. New columns condition
 *    (NM/LP/MP/HP/DMG, default NM), language (Scryfall code, default 'en'), location_id (NULL: not
 *    put away anywhere), purchase_price (per copy, the stack's average), acquired_at and notes.
 *    The unique key becomes (user, printing, finish, condition, language, location). SQLite can't
 *    change a UNIQUE constraint in place, so the table is rebuilt as 023 did; every existing row
 *    becomes a default stack and keeps its id, so nothing that counts copies changes.
 *    location_id is NULL for "nowhere", and NULLs never collide in a UNIQUE constraint, so the key
 *    is a unique index on IFNULL(location_id, 0) instead.
 *    location_id has no foreign key on purpose: deleting a user cascades to both tables, and an
 *    ON DELETE SET NULL firing first could merge two of that user's stacks into one key and abort
 *    the delete. Locations are only removed through copiesService, which moves their copies first.
 *  - storage_locations: binders, boxes and deck boxes, one optional level of nesting, optionally
 *    linked to a deck (a deck box).
 *  - users.track_condition / track_purchase_price / track_locations switch the features on, and
 *    users.copy_settings holds their options (condition multipliers, bulk box threshold) as JSON.
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS storage_locations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'binder' CHECK (kind IN ('binder', 'box', 'deck_box', 'other')),
      parent_id INTEGER,
      deck_id INTEGER,
      sort_order INTEGER NOT NULL DEFAULT 0,
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (parent_id) REFERENCES storage_locations(id) ON DELETE SET NULL,
      FOREIGN KEY (deck_id) REFERENCES decks(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_storage_locations_user ON storage_locations(user_id);

    CREATE TABLE owned_printings_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      printing_id INTEGER NOT NULL,
      quantity INTEGER DEFAULT 1,
      finish TEXT NOT NULL DEFAULT 'nonfoil' CHECK (finish IN ('nonfoil', 'foil', 'etched')),
      condition TEXT NOT NULL DEFAULT 'NM' CHECK (condition IN ('NM', 'LP', 'MP', 'HP', 'DMG')),
      language TEXT NOT NULL DEFAULT 'en',
      location_id INTEGER,
      purchase_price REAL,
      acquired_at TEXT,
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (printing_id) REFERENCES printings(id) ON DELETE CASCADE
    );

    INSERT INTO owned_printings_new (id, user_id, printing_id, quantity, finish, created_at, updated_at)
      SELECT id, user_id, printing_id, quantity, finish, created_at, updated_at FROM owned_printings;

    DROP TABLE owned_printings;
    ALTER TABLE owned_printings_new RENAME TO owned_printings;

    CREATE INDEX idx_owned_printings_user_id ON owned_printings(user_id);
    CREATE INDEX idx_owned_printings_printing_id ON owned_printings(printing_id);
    CREATE INDEX idx_owned_printings_location ON owned_printings(location_id);
    CREATE UNIQUE INDEX idx_owned_printings_stack
      ON owned_printings(user_id, printing_id, finish, condition, language, IFNULL(location_id, 0));

    ALTER TABLE users ADD COLUMN track_condition INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE users ADD COLUMN track_purchase_price INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE users ADD COLUMN track_locations INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE users ADD COLUMN copy_settings TEXT;
  `);
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM owned_printings').get();
  console.log(`✓ Added copy details and storage locations (${n} owned rows are now default stacks)`);
}

export function down(db) {
  // Fold stacks back into one row per printing and finish; the details are dropped.
  db.exec(`
    CREATE TABLE owned_printings_old (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      printing_id INTEGER NOT NULL,
      quantity INTEGER DEFAULT 1,
      finish TEXT NOT NULL DEFAULT 'nonfoil' CHECK (finish IN ('nonfoil', 'foil', 'etched')),
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (printing_id) REFERENCES printings(id) ON DELETE CASCADE,
      UNIQUE(user_id, printing_id, finish)
    );
    INSERT INTO owned_printings_old (id, user_id, printing_id, quantity, finish, created_at, updated_at)
      SELECT MIN(id), user_id, printing_id, SUM(quantity), finish, MIN(created_at), MAX(updated_at)
      FROM owned_printings GROUP BY user_id, printing_id, finish;
    DROP TABLE owned_printings;
    ALTER TABLE owned_printings_old RENAME TO owned_printings;
    CREATE INDEX idx_owned_printings_user_id ON owned_printings(user_id);
    CREATE INDEX idx_owned_printings_printing_id ON owned_printings(printing_id);

    DROP TABLE IF EXISTS storage_locations;
    ALTER TABLE users DROP COLUMN track_condition;
    ALTER TABLE users DROP COLUMN track_purchase_price;
    ALTER TABLE users DROP COLUMN track_locations;
    ALTER TABLE users DROP COLUMN copy_settings;
  `);
  console.log('✓ Folded stacks back into owned printings and dropped storage locations');
}
