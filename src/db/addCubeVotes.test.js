/** Migration 056 there and back again, on a database that has votes in it, one of them with drafts. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'deck-lotus-056-'));
process.env.DATABASE_PATH = join(dir, 'test.db');
process.env.DATA_PATH = dir;
process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-1234';
const log = console.log;
console.log = () => {};
const { runMigrations, getDb, closeDb } = await import('./index.js');
const { up, down } = await import('./migrations/056-add-cube-votes.js');
await runMigrations();
const { registerUser } = await import('../services/authService.js');
const events = await import('../services/eventService.js');
const votes = await import('../services/cubeVoteService.js');
after(() => { console.log = log; closeDb(); rmSync(dir, { recursive: true, force: true }); });

test('056 can be undone and done again with votes in the database', async () => {
  const db = getDb();
  const all = (sql) => db.prepare(sql).all();
  const schema = () => all(`SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name`);
  const { user } = await registerUser('ann', 'ann@example.com', 'password-one-1');
  const { id } = events.createEvent(user.id, { name: 'Weekend' });
  events.addPlayers(user.id, id, { names: Array.from({ length: 16 }, (_, i) => `P${i + 1}`) });
  const vote = (name) => votes.addVote(user.id, id, { name, startsAt: 1e12, cubes: [{ cube: { name: 'A' } }, { cube: { name: 'B' } }], open: true, everyone: true }).vote;
  vote('Open');
  const out = vote('Out');
  const { podsRev } = votes.changeVote(user.id, id, out, { state: 'closed' }).votes.find((v) => v.id === out);
  votes.publishPods(user.id, id, out, { rev: podsRev });
  const [with056, tournaments, slots] = [schema(), all('SELECT id, data, slot_id, cube_id FROM tournaments'), all('SELECT * FROM event_slots')];
  assert.deepEqual([tournaments.length, slots.length], [2, 2]);

  db.transaction(() => down(db))();
  assert.ok(!schema().some((x) => /event_vote/.test(x.name)));
  assert.deepEqual(db.pragma('foreign_key_check'), []);
  assert.deepEqual(all('SELECT id, data, slot_id, cube_id FROM tournaments'), tournaments);
  assert.deepEqual(all('SELECT * FROM event_slots'), slots.filter((s) => s.id === tournaments[0].slot_id), 'only the slot that has drafts is left');

  db.transaction(() => up(db))();
  assert.deepEqual(schema(), with056);
  const event = events.getEvent(user.id, id);
  assert.deepEqual([event.votes, event.drafts.map((d) => d.startsAt)], [[], [1e12, 1e12]]);
  assert.ok(vote('Again'));
});
