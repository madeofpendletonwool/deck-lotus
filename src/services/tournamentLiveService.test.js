/** The public tournament page, through its real routes: what it shows, and above all what it refuses. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';

const dir = mkdtempSync(join(tmpdir(), 'deck-lotus-live-'));
process.env.DATABASE_PATH = join(dir, 'test.db');
process.env.DATA_PATH = dir;
process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-1234';
const log = console.log;
console.log = () => {};
const { runMigrations, getDb, closeDb } = await import('../db/index.js');
await runMigrations();
console.log = log;
const { registerUser, generateApiKey } = await import('./authService.js');
const svc = await import('./tournamentService.js');
const { createBackup, restoreBackup } = await import('./backupService.js');
const { newTournament } = await import('../../shared/tournament.js');
const { errorHandler } = await import('../middleware/errorHandler.js');

const app = express();
app.set('query parser', (text) => Object.fromEntries(new URLSearchParams(text)));
app.use('/api/live', express.json({ limit: '4kb' }));
app.use(express.json());
app.use((req, res, next) => { req.body ??= {}; next(); });
app.use('/api/tournaments', (await import('../routes/tournaments.js')).default);
app.use('/api/live', (await import('../routes/live.js')).default);
app.use(errorHandler);
const server = app.listen(0, '127.0.0.1');
await new Promise((done) => { server.once('listening', done); });
after(() => { server.close(); closeDb(); rmSync(dir, { recursive: true, force: true }); });

const call = async (method, path, { body, headers = {} } = {}) => {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
    method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body),
  });
  return { status: res.status, ...(await res.json()) };
};
const ann = await registerUser('annie_account', 'ann@example.com', 'password-one-1');
const bob = await registerUser('bobby_account', 'bob@example.com', 'password-two-2');
const signedIn = (user) => ({ headers: { Authorization: `Bearer ${user.accessToken}` } });
const phone = (n) => ({ headers: { 'X-Phone-Secret': `${'0123456789abcdef'.repeat(2).slice(0, 31)}${n}` } });

/** Four players, 1 against 3 and 2 against 4, with the link on. */
async function shared(ref, { reporting = true } = {}) {
  const made = svc.createTournament(ann.user.id, { data: newTournament({ name: 'Night', players: ['P1', 'P2', 'P3', 'P4'] }), ref });
  svc.changeTournament(ann.user.id, made.id, { ops: [{ type: 'round', round: 1 }] });
  const { token } = await call('PUT', `/tournaments/${made.id}/share`, { ...signedIn(ann), body: { on: true, reporting } });
  return { id: made.id, token };
}
const result = (opponent, score, rest = {}) => ({ id: `op-${Math.random().toString(36).slice(2)}`, round: 1, opponent, score, ...rest });

test('the link is off until its owner turns it on, and nobody else can', async () => {
  const { id } = svc.createTournament(ann.user.id, { data: newTournament({ players: ['A', 'B'] }), ref: 'off' });
  const path = `/tournaments/${id}/share`;
  assert.deepEqual(await call('GET', path, signedIn(ann)), { status: 200, token: null, reporting: false, names: false, picked: [] });
  const key = generateApiKey(ann.user.id, 'k');
  for (const [who, status] of [[{}, 401], [signedIn(bob), 404], [{ headers: { 'X-API-Key': key } }, 403]]) {
    assert.equal((await call('GET', path, who)).status, status);
    assert.equal((await call('PUT', path, { ...who, body: { on: true } })).status, status);
    assert.equal((await call('DELETE', `${path}/names/1`, who)).status, status);
  }
  assert.equal((await call('POST', `/tournaments/${id}/ops`, { body: { ops: [{ type: 'reopen' }] } })).status, 401);
  assert.equal((await call('POST', `/tournaments/${id}/ops`, { ...signedIn(bob), body: { ops: [{ type: 'reopen' }] } })).status, 404);
  assert.equal((await call('GET', path, signedIn(ann))).token, null);
});

test('the page shows the tournament and nothing about accounts', async () => {
  const { token } = await shared('page', { reporting: false });
  assert.match(token, /^[\w-]{22}$/);
  const page = await call('GET', `/live/${token}`);
  assert.deepEqual(Object.keys(page).sort(), ['format', 'matches', 'name', 'now', 'phase', 'picked', 'players', 'playoff', 'reporting', 'round', 'rounds', 'status', 'teams', 'timer', 'timerMinutes', 'topCut', 'untimed', 'v', 'you']);
  assert.deepEqual(Object.keys(page.players[0]).sort(), ['dropped', 'id', 'late', 'name']);
  assert.doesNotMatch(JSON.stringify(page), /annie|example\.com|user/i);
  const same = await call('GET', `/live/${token}?v=${page.v}`);
  assert.deepEqual([same.same, same.v, Object.keys(same).length], [true, page.v, 5]);
});

test('turning the link off or replacing it cuts access at once', async () => {
  const { id, token } = await shared('cut');
  await call('PUT', `/live/${token}/me`, { ...phone(1), body: { player: 1 } });
  const next = await call('PUT', `/tournaments/${id}/share`, { ...signedIn(ann), body: { replace: true } });
  assert.notEqual(next.token, token);
  assert.deepEqual(next.picked, []);
  const page = await call('GET', `/live/${next.token}`);
  assert.equal(page.you, null);
  for (const old of [token, `${token}?v=${page.v}`]) assert.deepEqual(await call('GET', `/live/${old}`), { status: 404, error: 'This link is no longer active', gone: true });
  assert.equal((await call('POST', `/live/${token}/results`, { ...phone(1), body: result(3, [2, 0, 0]) })).status, 404);
  await call('PUT', `/tournaments/${id}/share`, { ...signedIn(ann), body: { on: false } });
  assert.equal((await call('GET', `/live/${next.token}?v=${page.v}`)).status, 404);
  assert.equal((await call('GET', '/live/null')).status, 404);
  // Replacing doesn't turn one on that is off
  assert.equal((await call('PUT', `/tournaments/${id}/share`, { ...signedIn(ann), body: { replace: true } })).token, null);
});

test('nobody reports while reporting is off', async () => {
  const { id, token } = await shared('off-reports', { reporting: false });
  assert.equal((await call('PUT', `/live/${token}/me`, { ...phone(1), body: { player: 1 } })).status, 403);
  await call('PUT', `/tournaments/${id}/share`, { ...signedIn(ann), body: { reporting: true } });
  assert.equal((await call('PUT', `/live/${token}/me`, { ...phone(1), body: { player: 1 } })).you, 1);
  await call('PUT', `/tournaments/${id}/share`, { ...signedIn(ann), body: { reporting: false } });
  assert.equal((await call('POST', `/live/${token}/results`, { ...phone(1), body: result(3, [2, 0, 0]) })).status, 403);
  assert.ok(svc.getTournament(ann.user.id, id).data.matches.every((m) => !m.reported));
});

test('a phone acts for the one name it holds', async () => {
  const { id, token } = await shared('names');
  const me = (n, player) => call('PUT', `/live/${token}/me`, { ...phone(n), body: { player } });
  const send = (n, body) => call('POST', `/live/${token}/results`, { ...phone(n), body });
  assert.equal((await send(1, result(3, [2, 0, 0]))).status, 403, 'no name yet');
  assert.equal((await me(1, 1)).you, 1);
  assert.equal((await me(1, 1)).you, 1, 'a resend');
  assert.equal((await me(2, 1)).status, 409, 'taken');
  assert.equal((await me(2, 99)).status, 400);
  assert.equal((await call('PUT', `/live/${token}/me`, { body: { player: 2 } })).status, 400, 'no secret');
  assert.equal((await call('PUT', `/live/${token}/me`, { headers: { 'X-Phone-Secret': 'short' }, body: { player: 2 } })).status, 400);
  // Saying who you are in the body changes nothing
  assert.equal((await send(1, { ...result(4, [2, 0, 0]), player: 2, actor: { role: 'owner' } })).status, 409);
  assert.equal((await send(1, { ...result(3, [2, 0, 0]), type: 'finish' })).status, 200);
  const { data } = svc.getTournament(ann.user.id, id);
  assert.deepEqual([data.phase, data.matches.map((m) => m.by)], ['playing', ['a', null]]);
  // Another name lets go of the first
  assert.equal((await me(1, 2)).you, 2);
  assert.equal((await send(1, result(3, [0, 2, 0]))).status, 409);
  assert.equal((await me(2, 1)).you, 1);
  // The organizer frees one: that phone can't report until it picks a name again
  assert.deepEqual((await call('DELETE', `/tournaments/${id}/share/names/1`, signedIn(ann))).picked, [2]);
  assert.equal((await send(2, result(3, [2, 1, 0]))).status, 403);
  assert.equal((await call('GET', `/live/${token}`, phone(2))).you, null);
  assert.equal((await call('DELETE', `/live/${token}/me`, phone(1))).you, null);
});

test('a resent report counts once, and a contradiction reaches the organizer', async () => {
  const { id, token } = await shared('reports');
  for (const n of [1, 3]) await call('PUT', `/live/${token}/me`, { ...phone(n), body: { player: n } });
  const first = result(3, [2, 1, 0]);
  const once = await call('POST', `/live/${token}/results`, { ...phone(1), body: first });
  assert.equal((await call('POST', `/live/${token}/results`, { ...phone(1), body: first })).v, once.v);
  // The same id from another phone is another report
  await call('POST', `/live/${token}/results`, { ...phone(3), body: { ...result(1, [2, 0, 0]), id: first.id } });
  assert.deepEqual(svc.getTournament(ann.user.id, id).data.matches[0].other, { score: [0, 2, 0], by: 'b' });
});

test('phones play a bracket out: no draws, no waiting for the others, nothing after the next match', async () => {
  const { id, token } = await shared('bracket');
  const change = (...ops) => svc.changeTournament(ann.user.id, id, { ops });
  change({ type: 'undo', round: 1 }, { type: 'settings', format: 'single' }, { type: 'round', round: 1 });
  for (const n of [1, 2, 3, 4]) await call('PUT', `/live/${token}/me`, { ...phone(n), body: { player: n } });
  const send = (n, body) => call('POST', `/live/${token}/results`, { ...phone(n), body });
  assert.match((await send(1, result(4, [1, 1, 1]))).error, /needs a winner/);
  assert.equal((await send(1, result(4, [2, 0, 0]))).status, 200);
  const page = await send(2, result(3, [2, 1, 0]));
  assert.deepEqual([page.round, page.rounds, page.playoff, page.matches.length], [2, 2, { from: 1, seeds: [1, 2, 3, 4] }, 3]);
  // The bracket isn't a phone's to take back
  assert.equal((await send(3, result(2, [2, 0, 0]))).round, 1);
  assert.equal((await send(3, result(2, [1, 2, 0]))).round, 2);
  await send(1, result(2, [2, 0, 0], { round: 2 }));
  assert.match((await send(4, { ...result(1, [2, 0, 0]), redo: true })).error, /next match already has a result/);
  const { winner, stage, rounds } = svc.listTournaments(ann.user.id).find((t) => t.id === id);
  assert.deepEqual([winner, stage, rounds], ['P1', 'Final', 2]);
  // It survives a backup
  const { data } = svc.getTournament(ann.user.id, id);
  const backup = JSON.parse(JSON.stringify(createBackup()));
  svc.deleteTournament(ann.user.id, id);
  assert.deepEqual(restoreBackup(backup).errors, []);
  assert.deepEqual((await call('GET', `/live/${token}`)).playoff, data.playoff);
});

test('a whole-server restore brings the link and names back; somebody’s own file doesn’t', async () => {
  const { id, token } = await shared('backup');
  await call('PUT', `/live/${token}/me`, { ...phone(1), body: { player: 1 } });
  const backup = JSON.parse(JSON.stringify(createBackup()));
  // Still here: left alone, with the link it has now
  await call('PUT', `/tournaments/${id}/share`, { ...signedIn(ann), body: { on: false } });
  assert.deepEqual(restoreBackup(backup).errors, []);
  assert.equal((await call('GET', `/live/${token}`)).status, 404);
  svc.deleteTournament(ann.user.id, id);
  restoreBackup(backup, { userId: bob.user.id });
  assert.equal((await call('GET', `/live/${token}`)).status, 404);
  assert.deepEqual(restoreBackup(backup).errors, []);
  assert.equal((await call('GET', `/live/${token}`, phone(1))).you, 1);
});

test('deleting a tournament deletes what hangs off it', async () => {
  const { id, token } = await shared('gone');
  await call('PUT', `/live/${token}/me`, { ...phone(1), body: { player: 1 } });
  svc.deleteTournament(ann.user.id, id);
  assert.equal((await call('GET', `/live/${token}`)).status, 404);
  for (const t of ['tournament_ops', 'tournament_seats']) assert.equal(getDb().prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE tournament_id = ?`).get(id).n, 0);
});

test('a team draft: the teams are on the page, and players report whichever of their matches is next', async () => {
  const { id } = svc.createTournament(ann.user.id, { data: newTournament({ name: 'Teams', players: ['A1', 'A2', 'A3', 'B1', 'B2', 'B3'], format: 'team', teams: [{ name: '', players: ['A1', 'A2', 'A3'] }, { name: 'Reds', players: ['B1', 'B2', 'B3'] }] }), ref: 'teams' });
  svc.changeTournament(ann.user.id, id, { ops: [{ type: 'round', round: 1 }] });
  const { token } = await call('PUT', `/tournaments/${id}/share`, { ...signedIn(ann), body: { on: true, reporting: true } });
  let page = await call('GET', `/live/${token}`);
  assert.deepEqual(page.teams, [{ id: 1, name: 'Team A', seats: [[1], [2], [3]] }, { id: 2, name: 'Reds', seats: [[4], [5], [6]] }]);
  assert.deepEqual([page.matches.length, page.round, page.rounds, page.playoff], [9, 1, 3, null]);
  await call('PUT', `/live/${token}/me`, { ...phone(7), body: { player: 1 } });
  const says = (opponent, round, score) => call('POST', `/live/${token}/results`, { ...phone(7), body: result(opponent, score, { round }) });
  // Player 1 meets 5, 6 and 4, and doesn't wait for the others to finish round 1
  assert.equal((await says(5, 1, [2, 0, 0])).status, 200);
  page = await says(6, 2, [2, 1, 0]);
  assert.deepEqual([page.status, page.round, page.matches.filter((m) => m.reported).length], [200, 1, 2]);
  assert.match((await says(5, 1, [0, 2, 0])).error, /Round 1 is over/);
  assert.match((await says(2, 3, [2, 0, 0])).error, /not in the pairings/);
  // Substituted: the phone keeps the name, and its matches, but has none left to report
  svc.changeTournament(ann.user.id, id, { ops: [{ type: 'sub', player: 1, by: { id: 9, name: 'Zed' } }] });
  page = await call('GET', `/live/${token}`, phone(7));
  assert.deepEqual([page.you, page.teams[0].seats[0], page.matches.filter((m) => m.seat_a === 1).length], [1, [1, 9], 2]);
  assert.equal((await call('PUT', `/live/${token}/me`, { ...phone(8), body: { player: 9 } })).you, 9);
  // Taken back: Zed was never in it, so that phone picks again
  svc.changeTournament(ann.user.id, id, { ops: [{ type: 'sub', player: 9, by: { id: 1 } }] });
  assert.deepEqual([(await call('GET', `/live/${token}`, phone(8))).you, (await call('GET', `/live/${token}`, phone(7))).you], [null, 1]);
});

test('a phone that sends too much waits, and so does guessing at links', async () => {
  const { token } = await shared('limits');
  const spam = await Promise.all(Array.from({ length: 40 }, () => call('PUT', `/live/${token}/me`, { ...phone(7), body: { player: 1 } })));
  assert.ok(spam.some((r) => r.status === 429));
  assert.equal((await call('GET', `/live/${token}`)).status, 200);
  assert.equal((await call('PUT', `/live/${token}/me`, { ...phone(8), body: { player: 2, pad: 'x'.repeat(5000) } })).status, 413);
  let guessed = 0;
  while ((await call('GET', `/live/${'a'.repeat(20)}${100 + guessed}`)).status === 404) guessed++;
  assert.ok(guessed <= 300);
  assert.equal((await call('GET', `/live/${token}`)).status, 200, 'a real link still works from there');
});
