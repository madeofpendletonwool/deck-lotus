/**
 * Deck simulations played by the Phase runner (phase-sim/). One row per run: a deck, or two
 * versions of it ("arms"), against some opponents.
 *
 *   arms       JSON [{ label, version_id }], one entry or two; version_id null is the list as it was
 *   opponents  JSON [{ label, source }]
 *   decks      JSON, the lists being played, arms first; cleared once the run is over
 *   results    JSON [{ game, outcome, winner, first, turns, ms, reason }], see shared/simStats.js
 *   coverage   JSON [{ unknown, partial }] per deck: cards Phase can't play, or not fully
 *   job_id     the runner's id while it has the job; `synced` counts the results taken from it
 */
export function up(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS deck_sims (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      deck_id INTEGER NOT NULL,
      state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'done', 'failed', 'cancelled')),
      format TEXT NOT NULL,
      difficulty TEXT NOT NULL,
      pod INTEGER NOT NULL DEFAULT 0,
      rounds INTEGER NOT NULL,
      seed INTEGER NOT NULL,
      arms TEXT NOT NULL,
      opponents TEXT NOT NULL,
      decks TEXT,
      results TEXT NOT NULL DEFAULT '[]',
      coverage TEXT,
      error TEXT,
      phase_version TEXT,
      job_id TEXT,
      synced INTEGER NOT NULL DEFAULT 0,
      sends INTEGER NOT NULL DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      started_at DATETIME,
      finished_at DATETIME,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (deck_id) REFERENCES decks(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_deck_sims_deck ON deck_sims(deck_id, id);
    CREATE INDEX IF NOT EXISTS idx_deck_sims_state ON deck_sims(state);
  `);
  console.log('✓ Deck simulations');
}

export function down(db) {
  db.exec(`DROP TABLE IF EXISTS deck_sims;`);
}
