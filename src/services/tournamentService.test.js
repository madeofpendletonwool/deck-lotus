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
