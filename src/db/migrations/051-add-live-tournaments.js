/**
 * Tournaments more than one person uses at once.
 * - tournament_ops: the changes already applied, so one sent twice counts once. `error` is the reason
 *   one was refused, for a sender that never got the answer.
 * - share_token: the public page's address (/t/<token>); null while it's off. `reporting`: players may
 *   enter their own results there. `live_rev` goes up when something about the page changes that `rev`
 *   doesn't cover.
 * - tournament_seats: which phone picked which name. `device` is a hash of the phone's own secret.
 */
export function up(db) {
  db.exec(`
    ALTER TABLE tournaments ADD COLUMN share_token TEXT;
    ALTER TABLE tournaments ADD COLUMN reporting INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE tournaments ADD COLUMN live_rev INTEGER NOT NULL DEFAULT 0;
    CREATE UNIQUE INDEX idx_tournaments_share ON tournaments(share_token) WHERE share_token IS NOT NULL;

    CREATE TABLE tournament_ops (
      tournament_id INTEGER NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
      op_id TEXT NOT NULL,
      error TEXT,
      PRIMARY KEY (tournament_id, op_id)
    ) WITHOUT ROWID;

    CREATE TABLE tournament_seats (
      tournament_id INTEGER NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
      player_id INTEGER NOT NULL,
      device TEXT NOT NULL,
      PRIMARY KEY (tournament_id, player_id),
      UNIQUE (tournament_id, device)
    ) WITHOUT ROWID;
  `);
  console.log('✓ Added live tournaments');
}

export function down(db) {
  db.exec(`
    DROP TABLE IF EXISTS tournament_seats;
    DROP TABLE IF EXISTS tournament_ops;
    DROP INDEX IF EXISTS idx_tournaments_share;
    ALTER TABLE tournaments DROP COLUMN live_rev;
    ALTER TABLE tournaments DROP COLUMN reporting;
    ALTER TABLE tournaments DROP COLUMN share_token;
  `);
}
