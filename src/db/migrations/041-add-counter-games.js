/**
 * Games logged by the life counter (web /table and the Android app). All columns are optional,
 * so games typed in by hand and older clients carry on as before.
 *
 *  - source: 'manual' (typed in on a deck's Games tab) or 'counter' (logged by a life counter)
 *  - duration_seconds: from the counter's start to the end of the game
 *  - life_log: the counter's compact timeline, JSON (shape documented in shared/lifeCounter.js)
 *  - match_id, game_number: games of one best-of-three share a match_id; game_number is 1, 2, 3
 *  - client_ref: the counter's own id for the game, so a log sent twice (offline queue, flaky
 *    network) is stored once per user
 */
export function up(db) {
  db.exec(`
    ALTER TABLE deck_games ADD COLUMN source TEXT NOT NULL DEFAULT 'manual';
    ALTER TABLE deck_games ADD COLUMN duration_seconds INTEGER;
    ALTER TABLE deck_games ADD COLUMN life_log TEXT;
    ALTER TABLE deck_games ADD COLUMN match_id TEXT;
    ALTER TABLE deck_games ADD COLUMN game_number INTEGER;
    ALTER TABLE deck_games ADD COLUMN client_ref TEXT;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_deck_games_client_ref ON deck_games(user_id, client_ref) WHERE client_ref IS NOT NULL;
  `);
  console.log('✓ Play logs take games from the life counter');
}

export function down(db) {
  db.exec(`DROP INDEX IF EXISTS idx_deck_games_client_ref`);
  for (const col of ['source', 'duration_seconds', 'life_log', 'match_id', 'game_number', 'client_ref']) {
    try {
      db.exec(`ALTER TABLE deck_games DROP COLUMN ${col}`);
    } catch {
      // Older SQLite: the column is harmless if left
    }
  }
}
