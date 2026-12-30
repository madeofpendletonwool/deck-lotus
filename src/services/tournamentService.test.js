import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'deck-lotus-tournaments-'));
process.env.DATABASE_PATH = join(dir, 'test.db');
process.env.DATA_PATH = dir;
process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-1234';
const log = console.log;
console.log = () => {};
const { runMigrations, getDb, closeDb } = await import('../db/index.js');
await runMigrations();
console.log = log;
const svc = await import('./tournamentService.js');
const { createBackup, restoreBackup } = await import('./backupService.js');
const { newTournament, setResult, startRound } = await import('../../shared/tournament.js');
after(() => { closeDb(); rmSync(dir, { recursive: true, force: true }); });
for (const [id, name] of [[1, 'ann'], [2, 'bob']]) {
  getDb().prepare(`INSERT INTO users (id, username, email, password_hash) VALUES (?, ?, ?, 'x')`).run(id, name, `${name}@example.com`);
}
const fresh = () => newTournament({ name: 'Friday', players: ['A', 'B'] });

test('a lost answer can be sent again; another device gets a conflict', () => {
  const made = svc.createTournament(1, { data: fresh(), ref: 'r1', writer: 'phone' });
  assert.equal(svc.createTournament(1, { data: fresh(), ref: 'r1', writer: 'phone' }).id, made.id);
  const playing = startRound(made.data);
  assert.equal(svc.saveTournament(1, made.id, { data: playing, rev: 1, writer: 'phone' }).rev, 2);
  assert.equal(svc.saveTournament(1, made.id, { data: playing, rev: 1, writer: 'phone' }).rev, 3);
  assert.throws(() => svc.saveTournament(1, made.id, { data: playing, rev: 2, writer: 'laptop' }), { statusCode: 409 });
  assert.equal(svc.saveTournament(1, made.id, { data: playing, rev: 3, writer: 'laptop' }).rev, 4);
  assert.throws(() => svc.saveTournament(1, made.id, { data: playing, rev: 3, writer: 'phone' }), { statusCode: 409 });
});

test('tournaments belong to their user, and finished ones list their winner', () => {
  const made = svc.createTournament(1, { data: fresh(), ref: 'r2' });
  for (const call of [() => svc.getTournament(2, made.id), () => svc.deleteTournament(2, made.id), () => svc.saveTournament(2, made.id, { data: fresh(), rev: 1 })]) {
    assert.throws(call, { statusCode: 404 });
  }
  const over = { ...setResult(startRound(made.data), 1, 1, [0, 2, 0]), phase: 'done' };
  svc.saveTournament(1, made.id, { data: over, rev: 1 });
  assert.equal(svc.listTournaments(1).find((t) => t.id === made.id).winner, 'B');
  assert.deepEqual(svc.listTournaments(2), []);
});

test('backups bring tournaments back once', () => {
  const backup = JSON.parse(JSON.stringify(createBackup()));
  const before = svc.listTournaments(1).length;
  svc.deleteTournament(1, svc.listTournaments(1)[0].id);
  assert.deepEqual(restoreBackup(backup).errors, []);
  restoreBackup(backup, { userId: 1 });
  assert.equal(svc.listTournaments(1).length, before);
});

test('operations: once each, on the latest version, and only for the owner', () => {
  const { id, data } = svc.createTournament(1, { data: newTournament({ name: 'Ops', players: ['A', 'B', 'C', 'D'] }), ref: 'ops' });
  const start = { id: 'start-1', type: 'round', round: 1, seed: 1 };
  const first = svc.changeTournament(1, id, { ops: [start] });
  assert.deepEqual([first.rev, first.results], [2, [{ id: 'start-1', error: null }]]);
  assert.equal(svc.changeTournament(1, id, { ops: [start] }).rev, 2, 'a resend changes nothing');
  const again = svc.changeTournament(1, id, { ops: [{ ...start, id: 'start-2' }] });
  assert.match(again.results[0].error, /already started/);
  assert.equal(svc.changeTournament(1, id, { ops: [{ ...start, id: 'start-2' }] }).results[0].error, again.results[0].error, 'the reason is remembered');
  assert.equal(again.data.matches.length, 2);

  // One refused operation doesn't stop the others, and rubbish is refused, not a server error
  const [m1, m2] = first.data.matches;
  const mixed = svc.changeTournament(1, id, { ops: [
    { id: 'r1', type: 'result', round: 1, a: m1.seat_a, b: m1.seat_b, score: [2, 0, 0], was: null, saw: null },
    { id: 'bad', type: 'add', players: 7 }, null, { type: 'nonsense' },
    { id: 'r2', type: 'result', round: 1, a: m2.seat_a, b: m2.seat_b, score: [1, 2, 0], was: null, saw: null },
  ] });
  assert.deepEqual(mixed.results.map((r) => !!r.error), [false, true, true, true, false]);
  assert.ok(mixed.data.matches.every((m) => m.reported));
  assert.equal(mixed.rev, 3);

  assert.throws(() => svc.changeTournament(2, id, { ops: [start] }), { statusCode: 404 });
  for (const ops of [undefined, [], 'x', Array(201).fill(start)]) assert.throws(() => svc.changeTournament(1, id, { ops }), { statusCode: 400 });
  assert.equal(svc.getTournament(1, id).rev, 3);
  assert.equal(data.phase, 'setup');
});

test('a whole save from an older page still works, keeps reports, and can’t undo operations', () => {
  const made = svc.createTournament(1, { data: startRound(fresh()), ref: 'old', writer: 'old-page' });
  const result = { type: 'result', round: 1, a: 1, b: 2 };
  svc.changeTournament(1, made.id, { ops: [{ ...result, score: [2, 0, 0] }, { ...result, score: [0, 2, 0], was: null, saw: null }] });
  // Its last save was from this page, but the operations came after
  assert.throws(() => svc.saveTournament(1, made.id, { data: made.data, rev: made.rev, writer: 'old-page' }), { statusCode: 409 });
  const now = svc.getTournament(1, made.id);
  const strip = { ...now.data, name: 'Renamed', matches: now.data.matches.map(({ by, other, ...m }) => m) };
  const saved = svc.saveTournament(1, made.id, { data: strip, rev: now.rev, writer: 'old-page' });
  assert.equal(saved.data.name, 'Renamed');
  assert.deepEqual(saved.data.matches[0].other, { score: [2, 0, 0], by: 'staff' });
});

test('a page from before brackets keeps late players, and can’t save over a bracket', () => {
  const made = svc.createTournament(1, { data: newTournament({ players: ['A', 'B', 'C', 'D'] }), ref: 'older' });
  const old = ({ format, untimed, playoff, ...data }) => ({ ...data, players: data.players.map(({ late, ...p }) => p) });
  let now = svc.changeTournament(1, made.id, { ops: [{ type: 'round', round: 1 }, { type: 'add', players: [{ id: 9, name: 'E' }], losses: false }] });
  now = svc.saveTournament(1, made.id, { data: old(now.data), rev: now.rev, writer: 'old-page' });
  assert.deepEqual(now.data.players.at(-1).late, { from: 2, losses: false });
  now = svc.changeTournament(1, made.id, { ops: [
    ...now.data.matches.map((m) => ({ type: 'result', round: 1, a: m.seat_a, b: m.seat_b, score: [2, 0, 0] })), { type: 'playoff', round: 1, size: 4 },
  ] });
  assert.equal(now.data.playoff.seeds.length, 4);
  assert.throws(() => svc.saveTournament(1, made.id, { data: old(now.data), rev: now.rev, writer: 'old-page' }), { statusCode: 409 });
  assert.deepEqual(svc.saveTournament(1, made.id, { data: now.data, rev: now.rev, writer: 'new-page' }).data, now.data);
});

test('team drafts: an older page can’t save over one, and the list says how it stands', () => {
  const players = ['A', 'B', 'C', 'D', 'E', 'F'];
  const made = svc.createTournament(1, { data: newTournament({ players, format: 'team', teams: [{ name: 'Reds', players: players.slice(0, 3) }, { players: players.slice(3) }] }), ref: 'teams' });
  const now = svc.changeTournament(1, made.id, { ops: [{ type: 'round', round: 1 }] });
  // As a page from the version before sends it: it takes the tournament for Swiss rounds
  const { teams, ...old } = { ...now.data, format: 'swiss', matches: now.data.matches.map((m) => ({ ...m, reported: true, wins_a: 2 })) };
  assert.throws(() => svc.saveTournament(1, made.id, { data: old, rev: now.rev, writer: 'old-page' }), { statusCode: 409, message: /team draft/ });
  assert.deepEqual(svc.getTournament(1, made.id).data, now.data);
  assert.deepEqual(svc.saveTournament(1, made.id, { data: now.data, rev: now.rev, writer: 'new-page' }).data, now.data);
  const listed = () => { const { stage, winner, format } = svc.listTournaments(1).find((t) => t.id === made.id); return { stage, winner, format }; };
  assert.deepEqual(listed(), { stage: 'Reds 0, Team B 0', winner: null, format: 'team' });
  svc.changeTournament(1, made.id, { ops: [...now.data.matches.map((m) => ({ type: 'result', round: m.round, a: m.seat_a, b: m.seat_b, score: [2, 0, 0] })), { type: 'finish', round: 3 }] });
  assert.equal(listed().winner, 'Reds');
});
