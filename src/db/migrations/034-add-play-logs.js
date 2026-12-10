/**
 * Deck history for every deck, and play logs.
 *
 *  - deck_versions grows the rest of a constructed list: the sideboard and which cards are the
 *    commanders (the existing `cards` column stays the mainboard, as cube versions use it), and a
 *    `kind`: 'manual' (saved by hand), 'auto' (saved when a game was logged against a changed
 *    list) or 'restore' (saved just before a version was restored, so the restore can be undone).
 *  - deck_games: one row per game played with a deck. version_id is the saved version that
 *    matches the list played; opponents, tags and card lists are JSON.
 */
export function up(db) {
  db.exec(`
    ALTER TABLE deck_versions ADD COLUMN sideboard TEXT;     -- JSON [[card name, quantity], ...]
    ALTER TABLE deck_versions ADD COLUMN commanders TEXT;    -- JSON [card name, ...]
    ALTER TABLE deck_versions ADD COLUMN kind TEXT NOT NULL DEFAULT 'manual';

    CREATE TABLE IF NOT EXISTS deck_games (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      deck_id INTEGER NOT NULL,
      version_id INTEGER,
      played_at TEXT NOT NULL,           -- YYYY-MM-DD HH:MM:SS, UTC
      format TEXT,
      result TEXT NOT NULL,              -- win | loss | draw
      players INTEGER NOT NULL DEFAULT 2,
      seat INTEGER,                      -- 1-based turn order, NULL when not recorded
      opponents TEXT,                    -- JSON [{ name, deck, colors }]
      mulligans INTEGER,                 -- NULL when not recorded
      turns INTEGER,                     -- the turn the game was won or lost
      how TEXT,                          -- free text: how it was won or lost
      tags TEXT,                         -- JSON [tag, ...]: combo, combat, commander-damage, ...
      mvp_cards TEXT,                    -- JSON [card name, ...]
      weak_cards TEXT,                   -- JSON [card name, ...]: underperformed
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (deck_id) REFERENCES decks(id) ON DELETE CASCADE,
      FOREIGN KEY (version_id) REFERENCES deck_versions(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_deck_games_deck ON deck_games(deck_id, played_at);
    CREATE INDEX IF NOT EXISTS idx_deck_games_user ON deck_games(user_id, played_at);
  `);
  console.log('✓ Added play logs and full-list deck versions');
}

export function down(db) {
  db.exec(`DROP TABLE IF EXISTS deck_games;`);
  // SQLite can drop columns since 3.35; the version columns are harmless if left
  for (const col of ['sideboard', 'commanders', 'kind']) {
    try {
      db.exec(`ALTER TABLE deck_versions DROP COLUMN ${col}`);
    } catch {
      // Older SQLite: leave it
    }
  }
}
