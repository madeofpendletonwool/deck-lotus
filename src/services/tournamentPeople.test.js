/** Helpers, players' accounts, match history and activity, through the real routes: above all who may not. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';

const dir = mkdtempSync(join(tmpdir(), 'deck-lotus-people-'));
process.env.DATABASE_PATH = join(dir, 'test.db');
process.env.DATA_PATH = dir;
process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-1234';
const log = console.log;
console.log = () => {};
const { runMigrations, getDb, closeDb } = await import('../db/index.js');
await runMigrations();
console.log = log;
const { registerUser, generateApiKey, deleteUser } = await import('./authService.js');
const svc = await import('./tournamentService.js');
const { createBackup, restoreBackup } = await import('./backupService.js');
const { newTournament } = await import('../../shared/tournament.js');
const { OPS } = await import('../../shared/tournamentOps.js');
const { errorHandler } = await import('../middleware/errorHandler.js');

const app = express();
app.set('query parser', (text) => Object.fromEntries(new URLSearchParams(text)));
app.use(express.json());
app.use((req, res, next) => { req.body ??= {}; next(); });
app.use('/api/tournaments', (await import('../routes/tournaments.js')).default);
app.use('/api/live', (await import('../routes/live.js')).default);
app.use(errorHandler);
const server = app.listen(0, '127.0.0.1');
await new Promise((done) => { server.once('listening', done); });
after(() => { server.close(); closeDb(); rmSync(dir, { recursive: true, force: true }); });

const sql = (text, ...args) => getDb().prepare(text)[/^select/i.test(text) ? 'all' : 'run'](...args);
let users = 0;
const account = async (name) => {
  const { user, accessToken } = await registerUser(`${name}_${++users}`, `${name}${users}@example.com`, 'password-one-1');
  return { ...user, headers: { Authorization: `Bearer ${accessToken}` } };
};
const phone = (n) => ({ 'X-Phone-Secret': `${'0123456789abcdef'.repeat(2).slice(0, 31)}${n}` });
const [ann, cody, judy, lina, otto] = await Promise.all(['annie', 'cody', 'judy', 'lina', 'otto'].map(account));
const keyFor = (user, scope) => ({ 'X-API-Key': generateApiKey(user.id, 'k', scope) });
const WHO = {
  owner: ann.headers, co: cody.headers, judge: judy.headers, linked: lina.headers, phone: phone(2), other: otto.headers, nobody: {},
  ownerKey: keyFor(ann), judgeKey: keyFor(judy), readKey: keyFor(ann, 'read'),
};
const call = async (headers, method, path, body) => {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
    method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};

let made = 0;
/** Round 1 of four players, 1 against 3 and 2 against 4: with both helpers, lina as P1, and a phone as P2. */
async function fixture(...ops) {
  const { id } = svc.createTournament(ann.id, { data: newTournament({ name: 'Night', players: ['P1', 'P2', 'P3', 'P4'] }), ref: `t${++made}` });
  svc.changeTournament(ann.id, id, { ops: [{ type: 'round', round: 1 }, ...ops] });
  const add = (user, role, player = null, state = 'on') => Number(sql(`INSERT INTO tournament_people (tournament_id, user_id, name, role, player_id, state) VALUES (?, ?, ?, ?, ?, ?)`, id, user.id, user.username, role, player, state).lastInsertRowid);
  const people = { co: add(cody, 'co'), judge: add(judy, 'judge'), linked: add(lina, 'player', 1) };
  const { token } = (await call(WHO.owner, 'PUT', `/tournaments/${id}/share`, { on: true, reporting: true })).body;
  // Straight into the table: a phone may only pick so many names a minute
  sql(`INSERT INTO tournament_seats (tournament_id, player_id, device) VALUES (?, 2, ?)`, id, createHash('sha256').update(phone(2)['X-Phone-Secret']).digest('hex'));
  return { id, token, people, add, path: `/tournaments/${id}` };
}
const stateOf = (id) => JSON.stringify(['tournaments', 'tournament_people', 'tournament_seats'].map((t) => sql(`SELECT * FROM ${t} WHERE ${t === 'tournaments' ? 'id' : 'tournament_id'} = ?`, id)));

const WIN = { round: 1, a: 1, b: 3, score: [2, 0, 0] };
const ALL_IN = [{ type: 'result', ...WIN }, { type: 'result', ...WIN, a: 2, b: 4 }];
/** Each operation at a moment when it makes sense: [operation, what happened before, who may]. */
const STAFF = ['owner', 'co', 'judge'];
const HOSTS = ['owner', 'co'];
/** The four of the fixture and two more, as a team draft that is ready to start. */
const SIX = [{ type: 'undo', round: 1 }, { type: 'add', players: [{ id: 5, name: 'P5' }, { id: 6, name: 'P6' }] }, { type: 'settings', format: 'team' },
  { type: 'teams', teams: [{ id: 1, name: '', seats: [[1], [2], [3]] }, { id: 2, name: '', seats: [[4], [5], [6]] }] }];
const OPERATIONS = {
  add: [{ players: [{ name: 'Zed' }] }, [], STAFF],
  remove: [{ player: 9 }, [{ type: 'add', players: [{ id: 9, name: 'Zed' }] }], STAFF],
  order: [{ players: [4, 3, 2, 1] }, [{ type: 'undo', round: 1 }], HOSTS],
  rename: [{ player: 1, name: 'Paul' }, [], HOSTS],
  settings: [{ name: 'Mine now' }, [], HOSTS],
  round: [{ round: 2 }, ALL_IN, STAFF],
  playoff: [{ round: 1, size: 2 }, ALL_IN, STAFF],
  undo: [{ round: 1 }, [], STAFF],
  finish: [{ round: 1 }, ALL_IN, HOSTS],
  reopen: [{}, [...ALL_IN, { type: 'finish', round: 1 }], HOSTS],
  result: [WIN, [], STAFF],
  report: [{ round: 1, opponent: 3, score: [2, 0, 0] }, [], []],
  drop: [{ player: 1, dropped: true }, [], STAFF],
  clock: [{ action: 'start' }, [], STAFF],
  teams: [{ teams: [{ id: 1, name: '', seats: [[6], [5], [4]] }] }, SIX, HOSTS],
  seat: [{ player: 1, swap: 6 }, SIX, HOSTS],
  team: [{ team: 2, name: 'Reds' }, SIX, HOSTS],
  sub: [{ player: 1, by: { name: 'Zed' } }, [...SIX, { type: 'round', round: 1 }], STAFF],
};
const base = (who) => who.replace(/Key$/, '');

test('every operation, for every kind of caller', async () => {
  assert.deepEqual(Object.keys(OPERATIONS).sort(), Object.keys(OPS).sort(), 'a new operation needs a line here');
  for (const [type, [op, before, allowed]] of Object.entries(OPERATIONS)) {
    for (const [who, headers] of Object.entries(WHO)) {
      const t = await fixture(...before);
      const was = stateOf(t.id);
      const { status, body } = await call(headers, 'POST', `${t.path}/ops`, { ops: [{ type, ...op }] });
      const inside = STAFF.includes(base(who)) && who !== 'readKey';
      const what = `${type} by ${who}`;
      assert.equal(status, inside ? 200 : who === 'readKey' ? 403 : ['phone', 'nobody'].includes(who) ? 401 : 404, what);
      if (allowed.includes(base(who)) && inside) {
        assert.equal(body.results[0].error, null, what);
        assert.notEqual(stateOf(t.id), was, what);
      } else {
        if (inside) assert.match(body.results[0].error, /can't do that/, what);
        assert.equal(stateOf(t.id), was, `${what} changed nothing`);
      }
    }
  }
});

test('every endpoint, for every kind of caller', async () => {
  const people = (t, name) => `${t.path}/people/${t.people[name]}`;
  /** [what, method, path, body, [owner, co, judge, linked, phone, other, nobody, ownerKey, judgeKey, readKey]] */
  const ENDPOINTS = [
    ['open it', 'GET', (t) => t.path, null, [200, 200, 200, 404, 401, 404, 401, 200, 200, 200]],
    ['replace it', 'PUT', (t) => t.path, (t) => ({ data: newTournament({ name: 'Gone', players: ['X', 'Y'] }), rev: svc.getTournament(ann.id, t.id).rev }), [200, 403, 403, 404, 401, 404, 401, 200, 403, 403]],
    ['delete it', 'DELETE', (t) => t.path, null, [200, 403, 403, 404, 401, 404, 401, 200, 403, 403]],
    ['see the activity', 'GET', (t) => `${t.path}/activity`, null, [200, 200, 200, 404, 401, 404, 401, 200, 200, 200]],
    ['see the link', 'GET', (t) => `${t.path}/share`, null, [200, 200, 403, 404, 401, 404, 401, 403, 403, 403]],
    ['turn off the link', 'PUT', (t) => `${t.path}/share`, { on: false }, [200, 200, 403, 404, 401, 404, 401, 403, 403, 403]],
    ['free a name', 'DELETE', (t) => `${t.path}/share/names/2`, null, [200, 200, 403, 404, 401, 404, 401, 403, 403, 403]],
    ['see the people', 'GET', (t) => `${t.path}/people`, null, [200, 200, 403, 404, 401, 404, 401, 403, 403, 403]],
    ['invite a helper', 'POST', (t) => `${t.path}/people`, { role: 'judge', name: 'whoever' }, [200, 403, 403, 404, 401, 404, 401, 403, 403, 403]],
    ['change a role', 'PUT', (t) => people(t, 'judge'), { role: 'co' }, [200, 403, 403, 404, 401, 404, 401, 403, 403, 403]],
    ['raise yourself', 'PUT', (t) => people(t, 'co'), { role: 'judge' }, [200, 403, 403, 404, 401, 404, 401, 403, 403, 403]],
    ['remove a helper', 'DELETE', (t) => people(t, 'judge'), null, [200, 403, 403, 404, 401, 404, 401, 403, 403, 403]],
    ['stop helping', 'DELETE', (t) => `${t.path}/people/me`, null, [403, 200, 200, 404, 401, 404, 401, 403, 403, 403]],
    ['ask a player', 'POST', (t) => `${t.path}/people`, { role: 'player', player: 2, name: 'whoever' }, [200, 200, 403, 404, 401, 404, 401, 403, 403, 403]],
    ['unlink a player', 'DELETE', (t) => people(t, 'linked'), null, [200, 200, 403, 404, 401, 404, 401, 403, 403, 403]],
    // Anyone who is signed in and has the public link, for themselves
    ['see my own link', 'GET', (t) => `/tournaments/link/${t.token}`, null, [200, 200, 200, 200, 401, 200, 401, 403, 403, 403]],
    ['link myself', 'PUT', (t) => `/tournaments/link/${t.token}`, { player: 4 }, [200, 200, 200, 200, 401, 200, 401, 403, 403, 403]],
    ['link myself to a name a phone holds', 'PUT', (t) => `/tournaments/link/${t.token}`, { player: 2 }, [409, 409, 409, 409, 401, 409, 401, 403, 403, 403]],
    ['link myself to a name that has an account', 'PUT', (t) => `/tournaments/link/${t.token}`, { player: 1 }, [409, 409, 409, 200, 401, 409, 401, 403, 403, 403]],
    ['unlink myself', 'DELETE', (t) => `/tournaments/link/${t.token}`, null, [200, 200, 200, 200, 401, 200, 401, 403, 403, 403]],
    // Only ever the caller's own
    ['my matches', 'GET', () => '/tournaments/matches', null, [200, 200, 200, 200, 401, 200, 401, 200, 200, 200]],
    ["someone else's match history", 'DELETE', (t) => `/tournaments/matches/p${t.people.linked}`, null, [404, 404, 404, 200, 401, 404, 401, 404, 404, 403]],
    ["someone else's deck", 'PUT', (t) => `/tournaments/matches/p${t.people.linked}/deck`, { deckId: null }, [404, 404, 404, 200, 401, 404, 401, 404, 404, 403]],
    ['my invitations', 'GET', () => '/tournaments/invitations', null, [200, 200, 200, 200, 401, 200, 401, 403, 403, 403]],
    ["someone else's invitation", 'POST', (t) => `/tournaments/invitations/${t.asked}`, { accept: true }, [404, 404, 404, 404, 401, 200, 401, 403, 403, 403]],
  ];
  for (const [what, method, path, body, expected] of ENDPOINTS) {
    for (const [i, [who, headers]] of Object.entries(WHO).entries()) {
      const t = await fixture();
      t.asked = t.add(otto, 'judge', null, 'asked');
      const was = stateOf(t.id);
      const res = await call(headers, method, path(t), typeof body === 'function' ? body(t) : body);
      assert.equal(res.status, expected[i], `${what}, ${who}: ${JSON.stringify(res.body).slice(0, 120)}`);
      if (res.status !== 200) assert.equal(stateOf(t.id), was, `${what}, ${who} changed nothing`);
      sql('DELETE FROM tournaments WHERE id = ?', t.id);
    }
  }
});

test('inviting says the same whether or not the account exists', async () => {
  const t = await fixture();
  const real = await account('real');
  const invite = (name, rest = { role: 'judge' }) => call(WHO.owner, 'POST', `${t.path}/people`, { name, ...rest });
  const strip = ({ status, body }) => ({ status, body: JSON.stringify(body, (k, v) => (k === 'id' ? 0 : v)) });
  const listed = async () => (await call(WHO.owner, 'GET', `${t.path}/people`)).body.helpers.filter((h) => h.waiting);
  const same = (x, y, a, b) => assert.deepEqual(strip(x), { ...strip(y), body: strip(y).body.replaceAll(b, a) });
  const ghost = 'ghost_1x';
  same(await invite(real.username), await invite(ghost).then((r) => { r.body.helpers = r.body.helpers.filter((h) => h.name !== real.username); return r; }), real.username, ghost);
  same(await invite(real.username.toUpperCase()), await invite(ghost.toUpperCase()), real.username, ghost);
  assert.deepEqual((await listed()).map((h) => [h.name, h.role]), [[real.username, 'judge'], [ghost, 'judge']]);
  // Nobody is let in before they say yes, and they are told who asks
  assert.equal((await call(real.headers, 'GET', t.path)).status, 404);
  const [asked] = (await call(real.headers, 'GET', '/tournaments/invitations')).body;
  assert.deepEqual({ ...asked, id: 0 }, { id: 0, role: 'judge', from: ann.username, tournament: 'Night', event: false, player: null });
  // Saying no doesn't show, nor does deleting the account
  assert.equal((await call(real.headers, 'POST', `/tournaments/invitations/${asked.id}`, { accept: false })).body.tournament, null);
  assert.equal((await listed()).length, 2);
  assert.equal((await call(real.headers, 'POST', `/tournaments/invitations/${asked.id}`, { accept: true })).status, 404);
  deleteUser(real.id);
  assert.equal((await listed()).length, 2);
  // Someone who takes that username later isn't who was invited
  const later = await account('later');
  sql('UPDATE users SET username = ? WHERE id = ?', ghost, later.id);
  assert.deepEqual((await call(later.headers, 'GET', '/tournaments/invitations')).body, []);
  assert.match((await invite('a@b.com')).body.error, /not their email/);
  assert.match((await invite(ann.username)).body.error, /your own/);
  for (const body of [{ role: 'owner', name: 'x' }, { role: 'judge' }, { role: 'player', name: 'x', player: 77 }, {}]) assert.equal((await call(WHO.owner, 'POST', `${t.path}/people`, body)).status, 400);
});

test('there is a limit to inviting', async () => {
  const pest = await account('pest');
  const { id } = svc.createTournament(pest.id, { data: newTournament({ players: ['A', 'B'] }), ref: 'pest' });
  const tries = [];
  for (let i = 0; i < 45; i++) tries.push((await call(pest.headers, 'POST', `/tournaments/${id}/people`, { role: 'player', player: 1, name: `guess_${i}` })).status);
  assert.deepEqual([tries.indexOf(429), tries.filter((s) => s === 200).length], [40, 40]);
});

test('helpers join, are listed with their role, and lose access at once', async () => {
  const t = await fixture();
  const hal = await account('hal');
  await call(WHO.owner, 'POST', `${t.path}/people`, { role: 'co', name: hal.username });
  const [asked] = (await call(hal.headers, 'GET', '/tournaments/invitations')).body;
  assert.equal((await call(hal.headers, 'POST', `/tournaments/invitations/${asked.id}`, { accept: true })).body.tournament, t.id);
  const mine = (await call(hal.headers, 'GET', '/tournaments')).body;
  assert.deepEqual(mine.map((x) => [x.id, x.role, x.owner]), [[t.id, 'co', ann.username]]);
  assert.deepEqual((await call(WHO.owner, 'GET', '/tournaments')).body.filter((x) => x.id === t.id).map((x) => [x.role, 'owner' in x]), [['owner', false]]);
  const send = (...ops) => call(hal.headers, 'POST', `${t.path}/ops`, { ops });

  // Demoted with work queued: what a judge may do goes through, the rest is refused with the reason
  const { helpers } = (await call(WHO.owner, 'GET', `${t.path}/people`)).body;
  const me = helpers.find((h) => h.name === hal.username).id;
  await call(WHO.owner, 'PUT', `${t.path}/people/${me}`, { role: 'judge' });
  const { body } = await send({ id: 'a', type: 'settings', name: 'Not any more' }, { id: 'b', type: 'result', ...WIN });
  assert.deepEqual([body.role, body.data.name, body.data.matches[0].reported], ['judge', 'Night', true]);
  assert.deepEqual(body.results.map((r) => r.error), ["Judges can't do that. Ask the organizer", null]);
  // Another person's operation with the same id is another operation
  const other = await call(WHO.owner, 'POST', `${t.path}/ops`, { ops: [{ id: 'b', type: 'result', ...WIN, a: 2, b: 4 }] });
  assert.equal(other.body.data.matches[1].reported, true);

  await call(WHO.owner, 'DELETE', `${t.path}/people/${me}`);
  assert.equal((await send({ id: 'c', type: 'result', ...WIN, score: [0, 2, 0] })).status, 404);
  assert.deepEqual((await call(hal.headers, 'GET', '/tournaments')).body, []);
  assert.deepEqual(svc.getTournament(ann.id, t.id).data.matches.map((m) => m.wins_a), [2, 2], 'what they entered before stays');

  const lines = (await call(WHO.judge, 'GET', `${t.path}/activity`)).body.lines.map((l) => [l.who, l.role, l.text]);
  assert.deepEqual(lines.slice(0, 5), [
    [ann.username, 'owner', `Removed ${hal.username} as a judge`],
    [ann.username, 'owner', 'Round 1, P2 against P4: 2-0'],
    [hal.username, 'judge', 'Round 1, P1 against P3: 2-0'],
    [ann.username, 'owner', `Made ${hal.username} a judge`],
    [hal.username, 'co', 'Joined as a co-organizer'],
  ]);
});

test('a helper’s account is deleted, and an owner’s', async () => {
  const boss = await account('boss');
  const help = await account('help');
  const plays = await account('plays');
  const { id } = svc.createTournament(boss.id, { data: newTournament({ name: 'Theirs', players: ['A', 'B'] }), ref: 'x' });
  svc.changeTournament(boss.id, id, { ops: [{ type: 'round', round: 1 }] });
  for (const [user, role, player] of [[help, 'judge', null], [plays, 'player', 2]]) sql(`INSERT INTO tournament_people (tournament_id, user_id, name, role, player_id, state) VALUES (?, ?, ?, ?, ?, 'on')`, id, user.id, user.username, role, player);
  await call(help.headers, 'POST', `/tournaments/${id}/ops`, { ops: [{ type: 'result', round: 1, a: 1, b: 2, score: [2, 1, 0] }] });
  deleteUser(help.id);
  assert.deepEqual((await call(boss.headers, 'GET', `/tournaments/${id}/people`)).body.helpers, []);
  assert.equal((await call(boss.headers, 'GET', `/tournaments/${id}/activity`)).body.lines[0].who, help.username, 'what they did is still theirs');
  assert.equal(svc.getTournament(boss.id, id).data.matches[0].reported, true);
  // The owner's account takes the tournament along; who played keeps their matches
  deleteUser(boss.id);
  const { record, tournaments } = (await call(plays.headers, 'GET', '/tournaments/matches')).body;
  assert.deepEqual([record.loss, tournaments[0].name, tournaments[0].deleted, tournaments[0].matches[0].opponent], [1, 'Theirs', true, 'A']);
  assert.deepEqual(sql('SELECT * FROM tournament_people WHERE tournament_id = ?', id), []);
});

test('linking an account from the public page', async () => {
  const t = await fixture();
  const page = `/tournaments/link/${t.token}`;
  const mia = await account('mia');
  const link = (user, player, headers = {}) => call({ ...user.headers, ...headers }, 'PUT', page, { player });
  assert.deepEqual((await call(mia.headers, 'GET', page)).body, { account: mia.username, player: null });
  assert.deepEqual((await link(mia, 4)).body, { account: mia.username, player: 4 });
  assert.equal((await link(mia, 4)).status, 200, 'twice does no harm');
  assert.deepEqual((await link(mia, 3)).body.player, 3, 'one name per account: this one now');
  assert.equal((await link(otto, 4)).status, 200, 'so the first is free again');
  assert.match((await link(otto, 3)).body.error, /another account/);
  assert.equal((await link(mia, 2)).status, 409, 'P2 is on a phone');
  assert.equal((await link(mia, 2, phone(2))).body.player, 2, 'unless it is this one');
  assert.equal((await link(mia, 77)).status, 400);
  // The public page doesn't say, not even that someone linked: its version is the same
  const before = (await call({}, 'GET', `/live/${t.token}`)).body;
  await call(mia.headers, 'DELETE', page);
  await link(mia, 2, phone(2));
  const now = (await call({}, 'GET', `/live/${t.token}`)).body;
  assert.equal(now.v, before.v);
  for (const name of [mia, otto, lina, ann, cody, judy].map((u) => u.username)) assert.ok(!JSON.stringify(now).includes(name.split('_')[0]), name);
  assert.doesNotMatch(JSON.stringify(now), /account|user|linked/i);

  // The organizer undoes it: it can't be made again from the page, but on their word it can
  const people = async () => (await call(WHO.co, 'GET', `${t.path}/people`)).body.players;
  const row = (await people()).find((p) => p.name === mia.username);
  await call(WHO.co, 'DELETE', `${t.path}/people/${row.id}`);
  assert.equal((await call(mia.headers, 'GET', '/tournaments/matches')).body.tournaments.length, 0);
  assert.match((await link(mia, 2, phone(2))).body.error, /organizer unlinked/);
  assert.equal((await link(mia, 3)).status, 200, 'another name is another matter');
  await call(WHO.co, 'POST', `${t.path}/people`, { role: 'player', player: 2, name: mia.username });
  const [asked] = (await call(mia.headers, 'GET', '/tournaments/invitations')).body;
  assert.deepEqual([asked.role, asked.player], ['player', 'P2']);
  await call(mia.headers, 'POST', `/tournaments/invitations/${asked.id}`, { accept: true });
  assert.deepEqual((await people()).map((p) => [p.name, p.player, p.waiting]).sort(), [[lina.username, 1, false], [mia.username, 2, false], [otto.username, 4, false]].sort());
  // An organizer who plays links themselves without asking themselves
  await call(WHO.co, 'POST', `${t.path}/people`, { role: 'player', player: 3, name: cody.username });
  assert.equal((await people()).find((p) => p.player === 3).waiting, false);
  // The link going off stops the linking, not the history
  await call(WHO.owner, 'PUT', `${t.path}/share`, { on: false });
  assert.equal((await call(mia.headers, 'GET', page)).status, 404);
  assert.equal((await call(mia.headers, 'GET', '/tournaments/matches')).body.tournaments.length, 1);
});

test('links follow the player: renamed, dropped, late, removed', async () => {
  const t = await fixture({ type: 'add', players: [{ id: 9, name: 'Zed' }] });
  t.add(otto, 'player', 9);
  const seen = async (user) => (await call(user.headers, 'GET', '/tournaments/matches')).body.tournaments.map((x) => x.player);
  const change = (...ops) => svc.changeTournament(ann.id, t.id, { ops }).results.map((r) => r.error);
  assert.deepEqual(change({ type: 'rename', player: 9, name: 'Zoe' }, { type: 'drop', player: 1, dropped: true }), [null, null]);
  assert.deepEqual([await seen(otto), await seen(lina)].map((x) => x.at(0)), ['Zoe', 'P1']);
  change({ type: 'remove', player: 9 });
  assert.deepEqual(sql('SELECT player_id FROM tournament_people WHERE tournament_id = ? AND role = ?', t.id, 'player'), [{ player_id: 1 }]);
  // A whole save that gives the id to somebody else
  const { data, rev } = svc.getTournament(ann.id, t.id);
  svc.saveTournament(ann.id, t.id, { rev, data: { ...data, players: data.players.map((p) => (p.id === 1 ? { ...p, name: 'Someone else' } : p)) } });
  assert.deepEqual(sql('SELECT * FROM tournament_people WHERE tournament_id = ? AND role = ?', t.id, 'player'), []);
});

test('match history: own decks only, kept after the tournament is deleted, and gone when they say so', async () => {
  const vic = await account('vic');
  const deck = (user, name) => Number(sql(`INSERT INTO decks (user_id, name, format) VALUES (?, ?, 'modern')`, user.id, name).lastInsertRowid);
  const [own, foreign] = [deck(vic, 'Burn'), deck(otto, 'Secret brew')];
  const t = await fixture(...ALL_IN);
  t.add(vic, 'player', 3);
  const history = async (method = 'GET', path = '', body) => (await call(vic.headers, method, `/tournaments/matches${path}`, body));
  const [entry] = (await history()).body.tournaments;
  assert.deepEqual([entry.name, entry.deck, entry.deleted, entry.matches], ['Night', null, false, [{ round: 1, stage: 'Round 1', opponent: 'P1', score: [0, 2, 0], result: 'loss' }]]);
  assert.equal((await history('PUT', `/${entry.key}/deck`, { deckId: foreign })).status, 404);
  assert.deepEqual((await history('PUT', `/${entry.key}/deck`, { deckId: own })).body.tournaments[0].deck, { id: own, name: 'Burn' });
  for (const user of [WHO.owner, WHO.co]) for (const path of ['', '/people', '/activity']) assert.doesNotMatch(JSON.stringify((await call(user, 'GET', `${t.path}${path}`)).body), /Burn|deck/i);
  for (const key of ['x', 'p0', 'h1', `h${entry.key.slice(1)}`, 'p1%20OR%201=1']) assert.equal((await history('DELETE', `/${key}`)).status, 404, key);

  // Deleted while a disputed match and an unplayed one are open: only what was decided is kept
  svc.changeTournament(ann.id, t.id, { ops: [{ type: 'round', round: 2 }] });
  await call(WHO.owner, 'DELETE', t.path);
  const after = (await history()).body;
  assert.deepEqual([after.record.loss, after.tournaments.length, after.tournaments[0].deleted, after.tournaments[0].matches.length, after.tournaments[0].deck.name], [1, 1, true, 1, 'Burn']);
  assert.deepEqual((await history('DELETE', `/${after.tournaments[0].key}`)).body.tournaments, []);
  // Nothing was played: nothing to keep
  const empty = await fixture();
  empty.add(vic, 'player', 3);
  await call(WHO.owner, 'DELETE', empty.path);
  assert.deepEqual((await history()).body.tournaments, []);
});

test('the activity list stays small, and one phone can’t fill it', async () => {
  const t = await fixture({ type: 'drop', player: 4, dropped: true }, { type: 'drop', player: 4, dropped: false });
  for (let i = 0; i < 25; i++) await call(phone(2), 'POST', `/live/${t.token}/results`, { id: `s${i}`, round: 1, opponent: 4, score: i % 2 ? [2, 0, 0] : [0, 2, 0] });
  const { lines } = (await call(WHO.judge, 'GET', `${t.path}/activity`)).body;
  assert.equal(lines.filter((l) => l.role === 'player').length, 8);
  assert.deepEqual([lines[0].who, lines[0].text], ['P2', 'Round 1, P2 against P4: 0-2 instead of 2-0']);
  const add = getDb().prepare(`INSERT INTO tournament_log (tournament_id, at, who, role, text) VALUES (?, 0, 'x', 'owner', 'old')`);
  for (let i = 0; i < 1200; i++) add.run(t.id);
  svc.changeTournament(ann.id, t.id, { ops: [{ type: 'drop', player: 4, dropped: true }] });
  assert.equal(sql('SELECT COUNT(*) AS n FROM tournament_log WHERE tournament_id = ?', t.id)[0].n, 1000);
  const first = (await call(WHO.owner, 'GET', `${t.path}/activity`)).body;
  const second = (await call(WHO.owner, 'GET', `${t.path}/activity?before=${first.lines.at(-1).id}`)).body;
  assert.deepEqual([first.lines.length, first.more, second.lines.length, second.lines[0].id < first.lines[49].id], [50, true, 50, true]);
  // Doing nothing isn't activity, nor is a resend
  const n = () => sql('SELECT COUNT(*) AS n, MAX(id) AS id FROM tournament_log WHERE tournament_id = ?', t.id)[0].id;
  const was = n();
  svc.changeTournament(ann.id, t.id, { ops: [{ type: 'drop', player: 4, dropped: true }, { type: 'reopen' }] });
  assert.equal(n(), was);
});

test('backups: the server’s own brings people back, somebody’s own file doesn’t', async () => {
  const vic = await account('vera');
  const deckId = Number(sql(`INSERT INTO decks (user_id, name, format) VALUES (?, 'Elves', 'modern')`, vic.id).lastInsertRowid);
  const t = await fixture(...ALL_IN);
  const link = t.add(vic, 'player', 3);
  sql('UPDATE tournament_people SET deck_id = ? WHERE id = ?', deckId, link);
  t.add(otto, 'judge', null, 'asked');
  const json = (x) => JSON.parse(JSON.stringify(x));
  const whole = json(createBackup());
  const [annOwn, vicOwn] = [json(createBackup(ann.id)), json(createBackup(vic.id))];
  const history = async () => (await call(vic.headers, 'GET', '/tournaments/matches')).body;
  const people = () => sql('SELECT user_id, role, player_id, state FROM tournament_people WHERE tournament_id = (SELECT MAX(id) FROM tournaments) ORDER BY id');
  const were = sql('SELECT user_id, role, player_id, state FROM tournament_people WHERE tournament_id = ? ORDER BY id', t.id);
  const was = await history();
  assert.ok(annOwn.data.tournaments.every((x) => !('people' in x)));
  assert.ok(!JSON.stringify(vicOwn).includes(ann.username));
  const mine = (row) => row.ref.startsWith(`t${made}:`);
  assert.deepEqual([vicOwn.data.tournaments.length, vicOwn.data.tournament_history.filter(mine).length], [0, 1]);

  // Still here: a removed helper isn't let back in, and nothing is listed twice
  const { people: [co] } = { people: sql(`SELECT id FROM tournament_people WHERE tournament_id = ? AND role = 'co'`, t.id) };
  await call(WHO.owner, 'DELETE', `${t.path}/people/${co.id}`);
  for (const [file, options] of [[whole, {}], [vicOwn, { userId: vic.id }], [annOwn, { userId: ann.id }]]) assert.deepEqual(restoreBackup(file, options).errors, []);
  assert.equal((await call(WHO.co, 'GET', t.path)).status, 404);
  assert.deepEqual(await history(), was);
  // Your decks get new ids when you restore over them; the link finds its deck again
  restoreBackup(vicOwn, { userId: vic.id, overwrite: true });
  const again = await history();
  assert.deepEqual([again.tournaments.length, again.tournaments[0].deck.name], [1, 'Elves']);

  // Gone: the owner's own file brings the tournament back without anybody, even if the file says otherwise
  svc.deleteTournament(ann.id, t.id);
  const forged = json(annOwn);
  forged.data.tournaments.at(-1).people = [{ user_id: otto.id, name: 'x', role: 'player', player_id: 1, state: 'on' }, { user_id: otto.id, name: 'x', role: 'co', player_id: null, state: 'on' }];
  assert.deepEqual(restoreBackup(forged, { userId: ann.id }).errors, []);
  assert.deepEqual(people(), []);
  assert.equal((await history()).tournaments[0].deleted, true);
  assert.ok(sql('SELECT * FROM tournament_log WHERE tournament_id = (SELECT MAX(id) FROM tournaments)').length >= 3, 'with what happened in it');

  // The server's own brings everything back
  svc.deleteTournament(ann.id, sql('SELECT MAX(id) AS id FROM tournaments')[0].id);
  assert.deepEqual(restoreBackup(whole).errors, []);
  assert.deepEqual(people(), were);
  const back = await history();
  assert.deepEqual([back.tournaments.length, back.tournaments[0].deleted, back.record], [1, false, was.record]);

  // Another person's file gives you their matches at most, never their link
  const eve = await account('eve');
  const stolen = json(vicOwn);
  stolen.data.users[0].id = eve.id;
  stolen.data.tournament_history.forEach((h) => { h.user_id = eve.id; });
  restoreBackup(stolen, { userId: eve.id });
  assert.deepEqual((await call(eve.headers, 'GET', '/tournaments/matches')).body.tournaments.map((x) => x.deleted), [true]);
  assert.deepEqual(sql('SELECT * FROM tournament_people WHERE user_id = ?', eve.id), []);
});

test('a substitution in a team draft: both people keep their account and their own matches', async () => {
  const t = await fixture(...SIX, { type: 'round', round: 1 }); // lina is P1, a phone has P2
  const zoe = await account('zoe');
  const op = async (...ops) => {
    const { body } = await call(WHO.judge, 'POST', `${t.path}/ops`, { ops });
    assert.deepEqual(body.results.map((r) => r.error), ops.map(() => null));
    return body.data;
  };
  const mine = async (who) => (await call(who.headers, 'GET', '/tournaments/matches')).body.tournaments.find((x) => x.name === 'Night' && x.team);
  // P1 meets 5, 6 and 4
  await op({ type: 'result', round: 1, a: 1, b: 5, score: [2, 0, 0] }, { type: 'sub', player: 1, by: { id: 9, name: 'Zoe' } });
  t.add(zoe, 'player', 9);
  await op({ type: 'result', round: 2, a: 9, b: 6, score: [1, 2, 0] });
  const seen = (h) => h.matches.map((m) => [m.stage, m.opponent, m.result]);
  assert.deepEqual(seen(await mine(lina)), [['Round 1', 'P5', 'win']]);
  assert.deepEqual(seen(await mine(zoe)), [['Round 2', 'P6', 'loss'], ['Round 3', 'P4', null]]);
  assert.deepEqual((await mine(zoe)).team, { name: 'Team A', against: 'Team B', score: [1, 1], result: null });
  // P1 comes back, then leaves for good: their link never moved
  await op({ type: 'sub', player: 9, by: { id: 1 } }, { type: 'drop', player: 1, dropped: true });
  assert.deepEqual(seen(await mine(lina)), [['Round 1', 'P5', 'win'], ['Round 3', 'P4', 'left']]);
  assert.deepEqual(seen(await mine(zoe)), [['Round 2', 'P6', 'loss']]);
  const { lines } = (await call(WHO.owner, 'GET', `${t.path}/activity`)).body;
  assert.deepEqual(lines.slice(0, 5).map((l) => l.text), [
    'P1 left without a substitute', 'P1 is back in Team A, in place of Zoe', 'Round 2, Zoe against P6: 1-2', "Zoe took P1's place in Team A", 'Round 1, P1 against P5: 2-0',
  ]);

  // Through a backup, onto a server where the tournament is gone
  const file = createBackup();
  const before = svc.getTournament(ann.id, t.id);
  const people = () => sql('SELECT user_id, player_id FROM tournament_people WHERE role = \'player\' AND tournament_id = (SELECT MAX(id) FROM tournaments) ORDER BY player_id');
  sql('DELETE FROM tournaments WHERE id = ?', t.id);
  assert.equal(await mine(zoe), undefined);
  restoreBackup(JSON.parse(JSON.stringify(file)), {});
  const [{ id }] = sql('SELECT MAX(id) AS id FROM tournaments');
  assert.deepEqual(svc.getTournament(ann.id, id).data, before.data);
  assert.deepEqual(people(), [{ user_id: lina.id, player_id: 1 }, { user_id: zoe.id, player_id: 9 }]);
  // Deleted: each keeps a copy, with the team's result
  svc.deleteTournament(ann.id, id);
  const kept = await mine(zoe);
  assert.deepEqual([kept.deleted, kept.format, kept.team.name, seen(kept)], [true, 'team', 'Team A', [['Round 2', 'P6', 'loss']]]);
});
