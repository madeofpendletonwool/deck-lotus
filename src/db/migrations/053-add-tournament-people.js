/**
 * Accounts in a tournament other than its owner's.
 * - tournament_people: helpers (role 'co' or 'judge') and accounts linked to a player's name (role
 *   'player'). Everything starts as an invitation: `name` is the username the organizer typed, and
 *   `user_id` whose it is, null if nobody's, which the organizer isn't told. `state`: 'asked', 'on'
 *   (accepted), 'declined', or 'off' (a link the organizer undid, so it can't simply be made again).
 *   `deck_id` is the deck a player used, which only they see.
 * - tournament_history: what a player keeps of a tournament that was deleted: their own matches.
 *   `ref` is that of the tournament with the player's id, so a restored tournament isn't listed twice.
 * - tournament_log: who changed what. `who` is their name at the time, so it outlasts the account.
 */
export function up(db) {
  db.exec(`
    CREATE TABLE tournament_people (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tournament_id INTEGER NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('co', 'judge', 'player')),
      player_id INTEGER,
      state TEXT NOT NULL DEFAULT 'asked' CHECK (state IN ('asked', 'on', 'declined', 'off')),
      deck_id INTEGER REFERENCES decks(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      CHECK ((role = 'player') = (player_id IS NOT NULL))
    );
    CREATE UNIQUE INDEX idx_tournament_helpers ON tournament_people(tournament_id, user_id) WHERE state = 'on' AND role <> 'player';
    CREATE UNIQUE INDEX idx_tournament_player_accounts ON tournament_people(tournament_id, user_id) WHERE state = 'on' AND role = 'player';
    CREATE UNIQUE INDEX idx_tournament_player_names ON tournament_people(tournament_id, player_id) WHERE state = 'on' AND role = 'player';
    CREATE INDEX idx_tournament_people_user ON tournament_people(user_id, state);
    -- An invitation outlives the account it was for, or the organizer could tell there was one
    CREATE TRIGGER tournament_people_gone BEFORE DELETE ON users BEGIN
      DELETE FROM tournament_people WHERE user_id = OLD.id AND state IN ('on', 'off');
    END;

    CREATE TABLE tournament_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      ref TEXT NOT NULL,
      data TEXT NOT NULL,
      deck_id INTEGER REFERENCES decks(id) ON DELETE SET NULL,
      UNIQUE (user_id, ref)
    );

    CREATE TABLE tournament_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tournament_id INTEGER NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
      at INTEGER NOT NULL,
      who TEXT NOT NULL,
      role TEXT NOT NULL,
      round INTEGER,
      text TEXT NOT NULL
    );
    CREATE INDEX idx_tournament_log ON tournament_log(tournament_id, id);
  `);
  console.log('✓ Added tournament helpers, player accounts and activity');
}

export function down(db) {
  db.exec(`
    DROP TABLE IF EXISTS tournament_log;
    DROP TABLE IF EXISTS tournament_history;
    DROP TRIGGER IF EXISTS tournament_people_gone;
    DROP TABLE IF EXISTS tournament_people;
  `);
}
