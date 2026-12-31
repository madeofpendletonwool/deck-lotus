/**
 * Players rank the cubes for a time slot of an event, and are put in pods by it. The rules are in
 * shared/cubeVote.js.
 *
 * - event_votes: one for a slot that has one. `state`: not opened yet, players can vote, the organizer is
 *   making the pods, or everyone can see them. `self`: players can put their own name on the event's list.
 *   `settings`: what its drafts get. `pods`: the staged pods as JSON, and `undo` what they were before,
 *   newest last. `rev` counts every change, `pods_rev` those to the pods and what came of them. The drafts it
 *   makes have the ref 'v-<ref>-<pod id>', which is also how a pod knows its draft.
 * - event_vote_cubes: the choices, in order. `tables` and `seats`: how many at most, and players at each.
 * - event_vote_people: who is playing in it. `ranks` and `avoids` are JSON lists of cube ids. `op`: the last
 *   change from a phone, so a resend doesn't undo what the organizer did since.
 */
export function up(db) {
  db.exec(`
    CREATE TABLE event_votes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slot_id INTEGER NOT NULL UNIQUE REFERENCES event_slots(id) ON DELETE CASCADE,
      ref TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'setup' CHECK (state IN ('setup', 'open', 'closed', 'published')),
      self INTEGER NOT NULL DEFAULT 1,
      settings TEXT NOT NULL DEFAULT '{}',
      pods TEXT,
      undo TEXT NOT NULL DEFAULT '[]',
      rev INTEGER NOT NULL DEFAULT 1,
      pods_rev INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE event_vote_cubes (
      vote_id INTEGER NOT NULL REFERENCES event_votes(id) ON DELETE CASCADE,
      cube_id INTEGER NOT NULL REFERENCES tournament_cubes(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      tables INTEGER NOT NULL DEFAULT 1,
      seats INTEGER NOT NULL DEFAULT 10,
      PRIMARY KEY (vote_id, cube_id)
    ) WITHOUT ROWID;
    CREATE INDEX idx_event_vote_cubes_cube ON event_vote_cubes(cube_id);

    CREATE TABLE event_vote_people (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vote_id INTEGER NOT NULL REFERENCES event_votes(id) ON DELETE CASCADE,
      person_id INTEGER NOT NULL REFERENCES event_players(id) ON DELETE CASCADE,
      playing INTEGER NOT NULL DEFAULT 1,
      ranks TEXT NOT NULL DEFAULT '[]',
      avoids TEXT NOT NULL DEFAULT '[]',
      op TEXT,
      UNIQUE (vote_id, person_id)
    );
    CREATE INDEX idx_event_vote_people_person ON event_vote_people(person_id);
  `);
  console.log('✓ Added cube votes');
}

/** Takes the votes and the pods that weren't published yet out. Drafts made from them stay. */
export function down(db) {
  db.exec(`
    DROP TABLE event_vote_people;
    DROP TABLE event_vote_cubes;
    DELETE FROM event_slots WHERE id IN (SELECT slot_id FROM event_votes) AND NOT EXISTS (SELECT 1 FROM tournaments WHERE slot_id = event_slots.id);
    DROP TABLE event_votes;
  `);
}
