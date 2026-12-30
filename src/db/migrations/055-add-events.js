/**
 * Events that hold several drafts. A draft stays a row of `tournaments`; an event is what they share.
 *
 * - events: `share_token`, `reporting` and `live_rev` as for a tournament, but for all its drafts.
 * - event_players: the event's one list. `gone`: went home.
 * - event_entries: which person each player of a draft is. A draft's own player ids never change, so moving
 *   it in or out doesn't touch what phones and offline pages know. `deck_id`: the deck they played there,
 *   which only they see.
 * - event_slots: a time at which drafts start, several at once if need be.
 * - tournament_cubes: a cube that is played. With an event_id it is on the event's list and any of its
 *   drafts can use it; without, it belongs to a single tournament. `deck_id`: the owner's own cube, or null
 *   when it is just a name.
 * - tournaments: `counts` is for the overall standings. `feeds`: its results go into its cube's Events, as
 *   `cube_event_id`; tournament_cube_seats says which seat there is which player. For a team draft that
 *   is whoever held the seat first, since the deck stays.
 * - tournament_seats (phones), tournament_people and tournament_log can belong to an event now instead of a
 *   tournament. `player_id` is then a person on its list.
 */
/**
 * Rebuild the tables of phones, people and log, whose rows belong to a tournament or, `withEvents`, to an
 * event instead. A player can be on two phones once a tournament with its own link is in an event.
 */
function shared(db, withEvents) {
  const [columns, rest] = withEvents
    ? ['tournament_id INTEGER REFERENCES tournaments(id) ON DELETE CASCADE, event_id INTEGER REFERENCES events(id) ON DELETE CASCADE', 'CHECK ((tournament_id IS NULL) <> (event_id IS NULL))']
    : ['tournament_id INTEGER NOT NULL', 'FOREIGN KEY (tournament_id) REFERENCES tournaments(id) ON DELETE CASCADE'];
  db.exec(`
    CREATE TABLE seats_new (
      ${columns},
      player_id INTEGER NOT NULL,
      device TEXT NOT NULL,
      ${withEvents ? '' : 'PRIMARY KEY (tournament_id, player_id), UNIQUE (tournament_id, device),'}
      ${rest}
    );
    INSERT OR IGNORE INTO seats_new (tournament_id, player_id, device) SELECT tournament_id, player_id, device FROM tournament_seats WHERE tournament_id IS NOT NULL;
    DROP TABLE tournament_seats;
    ALTER TABLE seats_new RENAME TO tournament_seats;

    DROP TRIGGER tournament_people_gone;
    CREATE TABLE people_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ${columns},
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('co', 'judge', 'player')),
      player_id INTEGER,
      state TEXT NOT NULL DEFAULT 'asked' CHECK (state IN ('asked', 'on', 'declined', 'off')),
      deck_id INTEGER REFERENCES decks(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      CHECK ((role = 'player') = (player_id IS NOT NULL)),
      ${rest}
    );
    INSERT INTO people_new (id, tournament_id, user_id, name, role, player_id, state, deck_id, created_at)
      SELECT id, tournament_id, user_id, name, role, player_id, state, deck_id, created_at FROM tournament_people WHERE tournament_id IS NOT NULL;
    DROP TABLE tournament_people;
    ALTER TABLE people_new RENAME TO tournament_people;
    CREATE UNIQUE INDEX idx_tournament_helpers ON tournament_people(tournament_id, user_id) WHERE state = 'on' AND role <> 'player';
    CREATE UNIQUE INDEX idx_tournament_player_accounts ON tournament_people(tournament_id, user_id) WHERE state = 'on' AND role = 'player';
    CREATE UNIQUE INDEX idx_tournament_player_names ON tournament_people(tournament_id, player_id) WHERE state = 'on' AND role = 'player';
    CREATE INDEX idx_tournament_people_user ON tournament_people(user_id, state);
    -- An invitation outlives the account it was for, or the organizer could tell there was one
    CREATE TRIGGER tournament_people_gone BEFORE DELETE ON users BEGIN
      DELETE FROM tournament_people WHERE user_id = OLD.id AND state IN ('on', 'off');
    END;

    CREATE TABLE log_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ${columns},
      at INTEGER NOT NULL,
      who TEXT NOT NULL,
      role TEXT NOT NULL,
      round INTEGER,
      text TEXT NOT NULL,
      ${rest}
    );
    INSERT INTO log_new (id, tournament_id, at, who, role, round, text) SELECT id, tournament_id, at, who, role, round, text FROM tournament_log WHERE tournament_id IS NOT NULL;
    DROP TABLE tournament_log;
    ALTER TABLE log_new RENAME TO tournament_log;
    CREATE INDEX idx_tournament_log ON tournament_log(tournament_id, id);
  `);
  if (withEvents) db.exec(`
    CREATE UNIQUE INDEX idx_tournament_phones ON tournament_seats(tournament_id, device) WHERE tournament_id IS NOT NULL;
    CREATE UNIQUE INDEX idx_event_phones ON tournament_seats(event_id, device) WHERE event_id IS NOT NULL;
    CREATE UNIQUE INDEX idx_event_helpers ON tournament_people(event_id, user_id) WHERE state = 'on' AND role <> 'player';
    CREATE UNIQUE INDEX idx_event_player_accounts ON tournament_people(event_id, user_id) WHERE state = 'on' AND role = 'player';
    CREATE UNIQUE INDEX idx_event_player_names ON tournament_people(event_id, player_id) WHERE state = 'on' AND role = 'player';
    CREATE INDEX idx_event_log ON tournament_log(event_id, id) WHERE event_id IS NOT NULL;
  `);
}

export function up(db) {
  db.exec(`
    CREATE TABLE events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      ref TEXT NOT NULL,
      name TEXT NOT NULL,
      share_token TEXT,
      reporting INTEGER NOT NULL DEFAULT 0,
      rev INTEGER NOT NULL DEFAULT 1,
      live_rev INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (user_id, ref)
    );
    CREATE UNIQUE INDEX idx_events_share ON events(share_token) WHERE share_token IS NOT NULL;

    CREATE TABLE event_players (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      gone INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX idx_event_players ON event_players(event_id);

    CREATE TABLE event_slots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      name TEXT,
      starts_at INTEGER
    );
    CREATE INDEX idx_event_slots ON event_slots(event_id);

    CREATE TABLE tournament_cubes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      event_id INTEGER REFERENCES events(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      deck_id INTEGER REFERENCES decks(id) ON DELETE SET NULL
    );
    CREATE INDEX idx_tournament_cubes_event ON tournament_cubes(event_id);
    CREATE INDEX idx_tournament_cubes_deck ON tournament_cubes(deck_id);

    ALTER TABLE tournaments ADD COLUMN event_id INTEGER REFERENCES events(id) ON DELETE SET NULL;
    ALTER TABLE tournaments ADD COLUMN slot_id INTEGER REFERENCES event_slots(id) ON DELETE SET NULL;
    ALTER TABLE tournaments ADD COLUMN counts INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE tournaments ADD COLUMN cube_id INTEGER REFERENCES tournament_cubes(id) ON DELETE SET NULL;
    ALTER TABLE tournaments ADD COLUMN feeds INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE tournaments ADD COLUMN cube_event_id INTEGER REFERENCES cube_events(id) ON DELETE SET NULL;
    CREATE INDEX idx_tournaments_event ON tournaments(event_id);
    CREATE INDEX idx_tournaments_slot ON tournaments(slot_id);
    CREATE INDEX idx_tournaments_cube ON tournaments(cube_id);
    CREATE UNIQUE INDEX idx_tournaments_cube_event ON tournaments(cube_event_id) WHERE cube_event_id IS NOT NULL;

    CREATE TABLE event_entries (
      tournament_id INTEGER NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
      player_id INTEGER NOT NULL,
      person_id INTEGER NOT NULL REFERENCES event_players(id) ON DELETE CASCADE,
      deck_id INTEGER REFERENCES decks(id) ON DELETE SET NULL,
      PRIMARY KEY (tournament_id, player_id),
      UNIQUE (tournament_id, person_id)
    ) WITHOUT ROWID;
    CREATE INDEX idx_event_entries_person ON event_entries(person_id);
    CREATE INDEX idx_event_entries_deck ON event_entries(deck_id);

    CREATE TABLE tournament_cube_seats (
      tournament_id INTEGER NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
      player_id INTEGER NOT NULL,
      seat_id INTEGER NOT NULL UNIQUE REFERENCES cube_event_seats(id) ON DELETE CASCADE,
      PRIMARY KEY (tournament_id, player_id)
    ) WITHOUT ROWID;
  `);
  shared(db, true);
  console.log('✓ Added events');
}

/**
 * Takes out everything events added. Drafts stay, as single tournaments with their players' phones and
 * accounts; an event's link and helpers go with it.
 */
export function down(db) {
  db.exec(`
    INSERT OR IGNORE INTO tournament_seats (tournament_id, player_id, device)
      SELECT e.tournament_id, e.player_id, s.device FROM event_entries e JOIN event_players p ON p.id = e.person_id
      JOIN tournament_seats s ON s.event_id = p.event_id AND s.player_id = p.id JOIN tournaments t ON t.id = e.tournament_id WHERE t.share_token IS NOT NULL;
    INSERT OR IGNORE INTO tournament_people (tournament_id, user_id, name, role, player_id, state, deck_id)
      SELECT e.tournament_id, a.user_id, a.name, a.role, e.player_id, a.state, CASE a.state WHEN 'on' THEN e.deck_id END FROM event_entries e JOIN event_players p ON p.id = e.person_id
      JOIN tournament_people a ON a.event_id = p.event_id AND a.role = 'player' AND a.player_id = p.id WHERE a.state IN ('on', 'off');
  `);
  shared(db, false);
  db.exec(`
    DROP TABLE tournament_cube_seats;
    DROP TABLE event_entries;
    DROP INDEX idx_tournaments_event;
    DROP INDEX idx_tournaments_slot;
    DROP INDEX idx_tournaments_cube;
    DROP INDEX idx_tournaments_cube_event;
    ALTER TABLE tournaments DROP COLUMN event_id;
    ALTER TABLE tournaments DROP COLUMN slot_id;
    ALTER TABLE tournaments DROP COLUMN counts;
    ALTER TABLE tournaments DROP COLUMN cube_id;
    ALTER TABLE tournaments DROP COLUMN feeds;
    ALTER TABLE tournaments DROP COLUMN cube_event_id;
    DROP TABLE tournament_cubes;
    DROP TABLE event_slots;
    DROP TABLE event_players;
    DROP TABLE events;
  `);
}
