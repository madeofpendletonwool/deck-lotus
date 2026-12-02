/**
 * Cube event records: a draft (or sealed) night run with a cube, who sat where, what each
 * player drafted and built, and how their matches went. Decks are stored as card names, like
 * saved versions, so they survive card data re-imports.
 *
 * Each seat carries data-quality flags, because records come from photos and half-uploaded lists:
 * a seat that only has a pool (`built` = 0) counts towards nothing; one whose land or key-card
 * count can't be read still counts towards win rates but not towards land or key-card analysis.
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS cube_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      deck_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      event_date TEXT,                 -- YYYY-MM-DD
      kind TEXT NOT NULL DEFAULT 'draft', -- draft | sealed | other
      source TEXT NOT NULL DEFAULT 'manual', -- manual | bots | import
      rounds INTEGER NOT NULL DEFAULT 3,
      best_of INTEGER NOT NULL DEFAULT 3,
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (deck_id) REFERENCES decks(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_cube_events_deck ON cube_events(deck_id, event_date);

    CREATE TABLE IF NOT EXISTS cube_event_seats (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id INTEGER NOT NULL,
      seat INTEGER NOT NULL,           -- 1-based seat at the table
      player TEXT NOT NULL,
      main TEXT,                       -- JSON [[card name, quantity], ...] as built
      side TEXT,                       -- JSON, the rest of the pool
      picks TEXT,                      -- JSON [card name, ...] in pick order, when known
      built INTEGER NOT NULL DEFAULT 1,      -- 0: only the pool is known
      lands_known INTEGER NOT NULL DEFAULT 1,
      key_known INTEGER NOT NULL DEFAULT 1,  -- the cube's key card count can be read
      dropped INTEGER NOT NULL DEFAULT 0,
      notes TEXT,
      FOREIGN KEY (event_id) REFERENCES cube_events(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_cube_event_seats_event ON cube_event_seats(event_id, seat);

    CREATE TABLE IF NOT EXISTS cube_event_matches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id INTEGER NOT NULL,
      round INTEGER NOT NULL,
      seat_a INTEGER NOT NULL,
      seat_b INTEGER,                  -- NULL: a bye
      wins_a INTEGER NOT NULL DEFAULT 0,
      wins_b INTEGER NOT NULL DEFAULT 0,
      draws INTEGER NOT NULL DEFAULT 0,
      reported INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (event_id) REFERENCES cube_events(id) ON DELETE CASCADE,
      FOREIGN KEY (seat_a) REFERENCES cube_event_seats(id) ON DELETE CASCADE,
      FOREIGN KEY (seat_b) REFERENCES cube_event_seats(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_cube_event_matches_event ON cube_event_matches(event_id, round);
  `);
  console.log('✓ Added cube events');
}

export function down(db) {
  db.exec(`
    DROP TABLE IF EXISTS cube_event_matches;
    DROP TABLE IF EXISTS cube_event_seats;
    DROP TABLE IF EXISTS cube_events;
  `);
}
