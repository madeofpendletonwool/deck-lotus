/** Migration 055 there and back again, on a database that has an event in it. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'deck-lotus-055-'));
process.env.DATABASE_PATH = join(dir, 'test.db');
process.env.DATA_PATH = dir;
process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-1234';
const log = console.log;
console.log = () => {};
const { runMigrations, getDb, closeDb } = await import('./index.js');
const [events055, votes056] = [await import('./migrations/055-add-events.js'), await import('./migrations/056-add-cube-votes.js')];
// What came after builds on it, so that goes first
const down = (db) => { votes056.down(db); events055.down(db); };
const up = (db) => { events055.up(db); votes056.up(db); };
await runMigrations();
const { registerUser } = await import('../services/authService.js');
const svc = await import('../services/tournamentService.js');
const events = await import('../services/eventService.js');
const { newTournament } = await import('../../shared/tournament.js');
after(() => { console.log = log; closeDb(); rmSync(dir, { recursive: true, force: true }); });

test('055 can be undone and done again with an event in the database', async () => {
  const db = getDb();
  const all = (sql) => db.prepare(sql).all();
  const schema = () => all(`SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name`);
  const { user } = await registerUser('ann', 'ann@example.com', 'password-one-1');
  const { user: zoe } = await registerUser('zoe', 'zoe@example.com', 'password-one-1');
  const cube = Number(db.prepare(`INSERT INTO decks (user_id, name, format) VALUES (?, 'My cube', 'cube')`).run(user.id).lastInsertRowid);
  const deck = Number(db.prepare(`INSERT INTO decks (user_id, name, format) VALUES (?, 'Elves', 'modern')`).run(zoe.id).lastInsertRowid);
  const single = svc.createTournament(user.id, { data: newTournament({ name: 'Single', players: ['A', 'B'] }), cube: { name: 'Any' } });
  const event = events.createEvent(user.id, { name: 'Weekend' });
  const { players } = events.addPlayers(user.id, event.id, { names: ['Ann', 'Bob'] });
  const { draft } = events.addDraft(user.id, event.id, { name: 'First', people: players.map((p) => p.id), startsAt: 1e12, cube: { deckId: cube } });
  svc.changeTournament(user.id, draft, { ops: [{ type: 'round', round: 1 }, { type: 'result', round: 1, a: 1, b: 2, score: [2, 0, 0] }] });
  db.prepare(`UPDATE tournaments SET share_token = 'aaaaaaaaaaaaaaaaaaaaaa' WHERE id = ?`).run(draft);
  for (const device of ['one', 'two']) db.prepare(`INSERT INTO tournament_seats (event_id, player_id, device) VALUES (?, ?, ?)`).run(event.id, players[0].id, device);
  db.prepare(`INSERT INTO tournament_people (event_id, user_id, name, role, player_id, state) VALUES (?, ?, 'zoe', 'player', ?, 'on')`).run(event.id, zoe.id, players[1].id);
  db.prepare(`INSERT INTO tournament_people (event_id, user_id, name, role, state) VALUES (?, ?, 'zoe', 'judge', 'on')`).run(event.id, zoe.id);
  db.prepare(`UPDATE event_entries SET deck_id = ? WHERE player_id = 2`).run(deck);
  const [with055, matches, tournaments] = [schema(), all('SELECT * FROM cube_event_matches'), all('SELECT id, data, share_token FROM tournaments')];
  assert.equal(matches.length, 1);

  db.transaction(() => down(db))();
  assert.ok(!/event_players|event_entries|event_slots|tournament_cube|CREATE TABLE "?events/.test(JSON.stringify(schema())), 'nothing of it is left');
  assert.deepEqual(db.pragma('foreign_key_check'), []);
  assert.deepEqual(all('SELECT id, data, share_token FROM tournaments'), tournaments);
  assert.deepEqual(all('SELECT * FROM tournament_seats'), [{ tournament_id: draft, player_id: 1, device: 'one' }]);
  assert.deepEqual(all('SELECT tournament_id, user_id, role, player_id, state, deck_id FROM tournament_people'), [{ tournament_id: draft, user_id: zoe.id, role: 'player', player_id: 2, state: 'on', deck_id: deck }]);
  assert.deepEqual(all('SELECT * FROM cube_event_matches'), matches, "the cube's record stays");

  db.transaction(() => up(db))();
  assert.deepEqual(schema(), with055);
  assert.deepEqual(db.pragma('foreign_key_check'), []);
  assert.deepEqual(events.listEvents(user.id), []);
  assert.equal(svc.getTournament(user.id, draft).event, null);
  assert.equal(svc.getTournament(user.id, single.id).data.name, 'Single');
  events.moveIn(user.id, events.createEvent(user.id, { name: 'Again' }).id, draft, { who: [{ player: 1, person: null }, { player: 2, person: null }] });

  // The tables it widened are again as they were before it
  db.transaction(() => down(db))();
  const old = schema();
  db.transaction(() => { up(db); down(db); })();
  assert.deepEqual(schema(), old);
});
