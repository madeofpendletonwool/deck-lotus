/**
 * Games played in Phase (src/services/phasePlayService.js).
 *
 *  - phase_play: one write token per user. A result sent to /api/phase/results/<token>/<deck id>
 *    is logged on that user's deck, and the token can do nothing else. Kept as it is, not hashed,
 *    because every "Play in Phase" link is built from it. Backups leave it out.
 *  - deck_games.vs_ai: 1 when every opponent was an AI, 0 when there were people, NULL when not
 *    known (every paper game). ai_difficulty is what Phase calls it: "Hard", or "Easy, Hard".
 *
 * deck_games.source takes a third value, 'phase'. The switch for logging is the user feature
 * phase_auto_log.
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS phase_play (
      user_id INTEGER PRIMARY KEY,
      token TEXT NOT NULL UNIQUE,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      last_result_at DATETIME,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    ALTER TABLE deck_games ADD COLUMN vs_ai INTEGER;
    ALTER TABLE deck_games ADD COLUMN ai_difficulty TEXT;
  `);
  console.log('✓ Play logs take games from Phase');
}

export function down(db) {
  db.exec(`DROP TABLE IF EXISTS phase_play;`);
  for (const col of ['vs_ai', 'ai_difficulty']) {
    try {
      db.exec(`ALTER TABLE deck_games DROP COLUMN ${col}`);
    } catch {
      // Older SQLite: the column is harmless if left
    }
  }
}
