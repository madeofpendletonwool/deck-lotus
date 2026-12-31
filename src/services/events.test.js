/** Events with several drafts, through the real routes: who may not, what moves, what counts and what is kept. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';

const dir = mkdtempSync(join(tmpdir(), 'deck-lotus-events-'));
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
const ev = await import('./eventService.js');
const cubes = await import('./cubeEventService.js');
const { createBackup, restoreBackup } = await import('./backupService.js');
const { newTournament } = await import('../../shared/tournament.js');
const { errorHandler } = await import('../middleware/errorHandler.js');

const app = express();
app.set('query parser', (text) => Object.fromEntries(new URLSearchParams(text)));
app.use(express.json());
app.use((req, res, next) => { req.body ??= {}; next(); });
app.use('/api/tournaments', (await import('../routes/tournaments.js')).default);
app.use('/api/events', (await import('../routes/events.js')).default);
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
const phone = (n) => ({ 'X-Phone-Secret': `${'0123456789abcdef'.repeat(2).slice(0, 30)}${String(n).padStart(2, '0')}` });
const hash = (n) => createHash('sha256').update(phone(n)['X-Phone-Secret']).digest('hex');
const [ann, cody, judy, lina, otto, dora] = await Promise.all(['annie', 'cody', 'judy', 'lina', 'otto', 'dora'].map(account));
const keyFor = (user, scope) => ({ 'X-API-Key': generateApiKey(user.id, 'k', scope) });
/** `one`: a judge of the first draft only. `other`: has nothing to do with it. */
const WHO = {
  owner: ann.headers, co: cody.headers, judge: judy.headers, one: dora.headers, linked: lina.headers, phone: phone(2), other: otto.headers, nobody: {},
  ownerKey: keyFor(ann), judgeKey: keyFor(judy), readKey: keyFor(ann, 'read'),
};
const call = async (headers, method, path, body) => {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
    method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};
const ops = (id, ...list) => {
  const { results } = svc.changeTournament(ann.id, id, { ops: list });
  for (const r of results) assert.equal(r.error, null);
};
const helper = (key, id, user, role, player = null, state = 'on') => Number(sql(`INSERT INTO tournament_people (${key}, user_id, name, role, player_id, state) VALUES (?, ?, ?, ?, ?, ?)`, id, user.id, user.username, role, player, state).lastInsertRowid);
const cubeOf = (user, name = 'My cube') => Number(sql(`INSERT INTO decks (user_id, name, format) VALUES (?, ?, 'cube')`, user.id, name).lastInsertRowid);

/** People P1 to P6. The first draft is P1 to P4 in round 1, 1 against 3 and 2 against 4; the second, P3 to P6, hasn't started. */
async function fixture() {
  const { id } = ev.createEvent(ann.id, { name: 'Weekend' });
  const { players } = ev.addPlayers(ann.id, id, { names: ['P1', 'P2', 'P3', 'P4', 'P5', 'P6'] });
  const p = players.map((x) => x.id);
  const first = ev.addDraft(ann.id, id, { name: 'First', people: p.slice(0, 4) }).draft;
  const second = ev.addDraft(ann.id, id, { name: 'Second', people: p.slice(2) }).draft;
  ops(first, { type: 'round', round: 1 });
  const people = { co: helper('event_id', id, cody, 'co'), judge: helper('event_id', id, judy, 'judge'), linked: helper('event_id', id, lina, 'player', p[0]) };
  helper('tournament_id', first, dora, 'judge');
  const { token } = (await call(WHO.owner, 'PUT', `/events/${id}/share`, { on: true, reporting: true })).body;
  sql(`INSERT INTO tournament_seats (event_id, player_id, device) VALUES (?, ?, ?)`, id, p[1], hash(2));
  return { id, p, first, second, people, token, path: `/events/${id}` };
}
const single = (user, name, players = ['A', 'B'], rest = {}) => svc.createTournament(user.id, { data: newTournament({ name, players }), ...rest }).id;
const TABLES = { events: 'id', event_players: 'event_id', event_slots: 'event_id', tournaments: 'event_id', tournament_seats: 'event_id', tournament_people: 'event_id', tournament_log: 'event_id' };
const stateOf = (id) => JSON.stringify(Object.entries(TABLES).map(([t, key]) => sql(`SELECT * FROM ${t} WHERE ${key} = ?`, id)));

test('every endpoint, for every kind of caller', async () => {
  const person = (t, name) => `${t.path}/people/${t.people[name]}`;
  const HOST = [200, 200, 403, 404, 404, 401, 404, 401, 200, 403, 403];
  const STAFF = [200, 200, 200, 404, 404, 401, 404, 401, 200, 200, 403];
  const OWNER = [200, 403, 403, 404, 404, 401, 404, 401, 200, 403, 403];
  const READ = [200, 200, 200, 404, 404, 401, 404, 401, 200, 200, 200];
  const SESSION_HOST = [200, 200, 403, 404, 404, 401, 404, 401, 403, 403, 403];
  const SESSION_OWNER = [200, 403, 403, 404, 404, 401, 404, 401, 403, 403, 403];
  const made = (row) => row.map((s) => (s === 200 ? 201 : s));
  /** [what, method, path, body, [owner, co, judge, one, linked, phone, other, nobody, ownerKey, judgeKey, readKey]] */
  const ENDPOINTS = [
    ['open it', 'GET', (t) => t.path, null, READ],
    ['see the activity', 'GET', (t) => `${t.path}/activity`, null, READ],
    ['rename it', 'PUT', (t) => t.path, { name: 'Mine now' }, HOST],
    ['delete it', 'DELETE', (t) => t.path, null, OWNER],
    ['delete it but keep the drafts', 'DELETE', (t) => `${t.path}?drafts=keep`, null, OWNER],
    ['add players', 'POST', (t) => `${t.path}/players`, { names: ['Zed'] }, STAFF],
    ['rename a player', 'PUT', (t) => `${t.path}/players/${t.p[0]}`, { name: 'Paul' }, HOST],
    ['send a player home', 'PUT', (t) => `${t.path}/players/${t.p[0]}`, { gone: true }, HOST],
    ['take a player off', 'DELETE', (t) => `${t.path}/players/${t.p[5]}`, null, HOST],
    ['make two players one', 'POST', (t) => `${t.path}/players/${t.p[5]}/merge`, (t) => ({ into: t.p[0] }), HOST],
    ['add a draft', 'POST', (t) => `${t.path}/drafts`, { name: 'Third' }, made(HOST)],
    ['clone a draft', 'POST', (t) => `${t.path}/drafts`, (t) => ({ name: 'Third', like: t.first }), made(HOST)],
    ['change a draft', 'PUT', (t) => `${t.path}/drafts/${t.first}`, { name: 'Other', counts: false, startsAt: 1e12, cube: { name: 'Any' } }, HOST],
    ['move a draft out', 'POST', (t) => `${t.path}/drafts/${t.first}/out`, {}, OWNER],
    ['see the link', 'GET', (t) => `${t.path}/share`, null, SESSION_HOST],
    ['turn off the link', 'PUT', (t) => `${t.path}/share`, { on: false }, SESSION_HOST],
    ['free a name', 'DELETE', (t) => `${t.path}/share/names/${t.p[1]}`, null, SESSION_HOST],
    ['see the people', 'GET', (t) => `${t.path}/people`, null, SESSION_HOST],
    ['invite a helper', 'POST', (t) => `${t.path}/people`, { role: 'judge', name: 'whoever' }, SESSION_OWNER],
    ['change a role', 'PUT', (t) => person(t, 'judge'), { role: 'co' }, SESSION_OWNER],
    ['raise yourself', 'PUT', (t) => person(t, 'co'), { role: 'judge' }, SESSION_OWNER],
    ['remove a helper', 'DELETE', (t) => person(t, 'judge'), null, SESSION_OWNER],
    ['ask a player', 'POST', (t) => `${t.path}/people`, (t) => ({ role: 'player', player: t.p[2], name: 'whoever' }), SESSION_HOST],
    ['unlink a player', 'DELETE', (t) => person(t, 'linked'), null, SESSION_HOST],
    ['stop helping', 'DELETE', (t) => `${t.path}/people/me`, null, [403, 200, 200, 404, 404, 401, 404, 401, 403, 403, 403]],
    // Its drafts, for whoever is let in by the event or only by the draft
    ['open the first draft', 'GET', (t) => `/tournaments/${t.first}`, null, [200, 200, 200, 200, 404, 401, 404, 401, 200, 200, 200]],
    ['open the second draft', 'GET', (t) => `/tournaments/${t.second}`, null, [200, 200, 200, 404, 404, 401, 404, 401, 200, 200, 200]],
    ['set the cube', 'PUT', (t) => `/tournaments/${t.first}/cube`, { cube: { name: 'Any' } }, [200, 200, 403, 403, 404, 401, 404, 401, 200, 403, 403]],
    ["set one of the owner's cubes", 'PUT', (t) => `/tournaments/${t.first}/cube`, (t) => ({ cube: { deckId: t.cube } }), [200, 403, 403, 403, 404, 401, 404, 401, 200, 403, 403]],
    ['delete a draft that has started', 'DELETE', (t) => `/tournaments/${t.first}`, null, [200, 403, 403, 403, 404, 401, 404, 401, 200, 403, 403]],
    ["delete one that hasn't", 'DELETE', (t) => `/tournaments/${t.second}`, null, [200, 200, 403, 404, 404, 401, 404, 401, 200, 403, 403]],
    ['stop helping with one draft', 'DELETE', (t) => `/tournaments/${t.first}/people/me`, null, [403, 400, 400, 200, 404, 401, 404, 401, 403, 403, 403]],
    // Anyone with the link, for themselves
    ['link myself', 'PUT', (t) => `/tournaments/link/${t.token}`, (t) => ({ player: t.p[4] }), [200, 200, 200, 200, 200, 401, 200, 401, 403, 403, 403]],
    ['link myself to a name a phone holds', 'PUT', (t) => `/tournaments/link/${t.token}`, (t) => ({ player: t.p[1] }), [409, 409, 409, 409, 409, 401, 409, 401, 403, 403, 403]],
    ['link myself to a name that has an account', 'PUT', (t) => `/tournaments/link/${t.token}`, (t) => ({ player: t.p[0] }), [409, 409, 409, 409, 200, 401, 409, 401, 403, 403, 403]],
    ["someone else's match history", 'DELETE', (t) => `/tournaments/matches/e${t.people.linked}-${t.first}`, null, [404, 404, 404, 404, 200, 401, 404, 401, 404, 404, 403]],
    ["someone else's deck", 'PUT', (t) => `/tournaments/matches/e${t.people.linked}-${t.first}/deck`, { deckId: null }, [404, 404, 404, 404, 200, 401, 404, 401, 404, 404, 403]],
    ["someone else's invitation", 'POST', (t) => `/tournaments/invitations/${t.asked}`, { accept: true }, [404, 404, 404, 404, 404, 401, 200, 401, 403, 403, 403]],
  ];
  const cube = cubeOf(ann);
  for (const [what, method, path, body, expected] of ENDPOINTS) {
    for (const [i, [who, headers]] of Object.entries(WHO).entries()) {
      const t = await fixture();
      t.cube = cube;
      t.asked = helper('event_id', t.id, otto, 'judge', null, 'asked');
      const was = stateOf(t.id);
      const res = await call(headers, method, path(t), typeof body === 'function' ? body(t) : body);
      assert.equal(res.status, expected[i], `${what}, ${who}: ${JSON.stringify(res.body).slice(0, 120)}`);
      if (res.status > 201) assert.equal(stateOf(t.id), was, `${what}, ${who} changed nothing`);
      sql('DELETE FROM events WHERE id = ?', t.id);
      sql('DELETE FROM tournaments WHERE user_id = ?', ann.id);
    }
  }
  // Lists are only ever the caller's own
  const t = await fixture();
  const lists = {};
  for (const [who, headers] of Object.entries(WHO)) lists[who] = (await call(headers, 'GET', '/events')).body?.length;
  assert.deepEqual(lists, { owner: 1, co: 1, judge: 1, one: 0, linked: 0, phone: undefined, other: 0, nobody: undefined, ownerKey: 1, judgeKey: 1, readKey: 1 });
  assert.equal((await call(WHO.readKey, 'POST', '/events', { name: 'x' })).status, 403);
  assert.equal((await call({}, 'POST', '/events', { name: 'x' })).status, 401);
  ev.deleteEvent(ann.id, t.id);
});

test('nobody gets into a tournament by moving it into an event', async () => {
  const t = await fixture();
  const who = [{ player: 1, person: null }, { player: 2, person: null }];
  // Ann's own, somebody else's that the co-organizer helps with, and one the co-organizer owns
  const anns = single(ann, 'Hers');
  const ottos = single(otto, 'His');
  const codys = single(cody, 'Codys');
  helper('tournament_id', ottos, cody, 'co');
  helper('tournament_id', ottos, ann, 'co');
  const into = (headers, id, body = { who }) => call(headers, 'POST', `${t.path}/drafts/${id}/in`, body);
  for (const id of [anns, ottos, codys]) {
    for (const name of ['co', 'judge', 'judgeKey', 'readKey']) assert.equal((await into(WHO[name], id)).status, 403, `${name} ${id}`);
    for (const name of ['one', 'linked', 'other']) assert.equal((await into(WHO[name], id)).status, 404, `${name} ${id}`);
    for (const name of ['phone', 'nobody']) assert.equal((await into(WHO[name], id)).status, 401, `${name} ${id}`);
  }
  // The event's owner can't take one that isn't theirs either, whether they help with it or not
  assert.equal((await into(WHO.owner, ottos)).status, 403);
  assert.equal((await into(WHO.owner, codys)).status, 404);
  // Nor put their own into an event they only help with
  const cs = ev.createEvent(cody.id, { name: 'Codys' });
  helper('event_id', cs.id, ann, 'co');
  assert.equal((await call(WHO.owner, 'POST', `/events/${cs.id}/drafts/${anns}/in`, { who })).status, 403);
  assert.equal(sql('SELECT COUNT(*) AS n FROM tournaments WHERE id IN (?, ?, ?) AND event_id IS NULL', anns, ottos, codys)[0].n, 3);

  // The owner was shown who gets in. Someone who joined since then stops it
  const helpers = [t.people.co, t.people.judge];
  const newer = helper('event_id', t.id, otto, 'judge');
  assert.equal((await into(WHO.owner, anns, { who, helpers })).status, 409);
  assert.equal((await call(WHO.other, 'GET', `/tournaments/${anns}`)).status, 404);
  sql('DELETE FROM tournament_people WHERE id = ?', newer);
  assert.equal((await into(WHO.owner, anns, { who, helpers })).status, 200);
  // Exactly those get in, with their role in the event and nothing more
  const roles = {};
  for (const name of ['co', 'judge', 'one', 'linked', 'other']) roles[name] = (await call(WHO[name], 'GET', `/tournaments/${anns}`)).body.role;
  assert.deepEqual(roles, { co: 'co', judge: 'judge', one: undefined, linked: undefined, other: undefined });
  // and are out again with it
  assert.equal((await call(WHO.owner, 'POST', `${t.path}/drafts/${anns}/out`, { forget: true })).status, 200);
  for (const name of ['co', 'judge']) assert.equal((await call(WHO[name], 'GET', `/tournaments/${anns}`)).status, 404);
});

test('a removed helper loses the event and all its drafts at once', async () => {
  const t = await fixture();
  helper('tournament_id', t.second, judy, 'co'); // from before the draft came into the event
  assert.equal((await call(WHO.judge, 'GET', `/tournaments/${t.second}`)).body.role, 'co', 'the role that may do more counts');
  assert.equal((await call(WHO.owner, 'DELETE', `${t.path}/people/${t.people.judge}`)).status, 200);
  for (const path of [t.path, `/tournaments/${t.first}`, `/tournaments/${t.second}`]) assert.equal((await call(WHO.judge, 'GET', path)).status, 404, path);
  assert.equal((await call(WHO.judge, 'POST', `/tournaments/${t.first}/ops`, { ops: [{ type: 'clock', action: 'start' }] })).status, 404);
  assert.ok(!(await call(WHO.judgeKey, 'GET', '/events')).body.some((e) => e.id === t.id));
  // The judge of one draft sees that one only, and what it is part of
  const mine = (await call(WHO.one, 'GET', '/tournaments')).body.find((x) => x.id === t.first);
  assert.deepEqual([mine.role, mine.event.name, mine.event.open], ['judge', 'Weekend', false]);
});

test('one list of players for all drafts', async () => {
  const t = await fixture();
  const now = () => ev.getEvent(ann.id, t.id);
  const names = (d) => now().drafts.find((x) => x.id === d).data.players.map((p) => p.name);
  // A name is one person: written differently, they're the same
  assert.deepEqual(ev.addPlayers(ann.id, t.id, { names: ['p1', ' Zed '] }).skipped, ['p1']);
  // Renamed on the list or in a draft, everywhere at once
  ev.changePlayer(ann.id, t.id, t.p[2], { name: 'Cat' });
  assert.deepEqual([names(t.first)[2], names(t.second)[0]], ['Cat', 'Cat']);
  ops(t.second, { type: 'rename', player: 2, name: 'Dan' });
  assert.deepEqual([names(t.first)[3], now().players[3].name], ['Dan', 'Dan']);
  // but never to somebody else's
  assert.throws(() => ev.changePlayer(ann.id, t.id, t.p[2], { name: 'dan' }), /already a Dan/);
  assert.match(svc.changeTournament(ann.id, t.second, { ops: [{ type: 'rename', player: 1, name: 'P1' }] }).results[0].error, /Someone else at this event is called P1/);
  // Late in a draft: whoever has that name, or somebody new on the list
  ops(t.first, { type: 'add', players: [{ id: 9, name: 'zed' }, { id: 10, name: 'New' }] });
  assert.deepEqual([names(t.first).slice(4), now().players.length], [['Zed', 'New'], 8]);
  assert.equal(now().drafts[0].who[9], now().players[6].id);
  // Taking someone off: not when they've played
  assert.throws(() => ev.removePlayer(ann.id, t.id, t.p[0]), /First, which has started/);
  ev.removePlayer(ann.id, t.id, t.p[5]);
  assert.deepEqual(names(t.second), ['Cat', 'Dan', 'P5']);
  // Gone home: dropped where they play, taken out where they don't yet
  ev.changePlayer(ann.id, t.id, t.p[2], { gone: true });
  assert.deepEqual([names(t.second), now().drafts[0].data.players[2].dropped], [['Dan', 'P5'], true]);
  // Two entries for one person: everything goes to the one that stays
  assert.throws(() => ev.mergePlayer(ann.id, t.id, t.p[4], { into: t.p[3] }), /both in Second/);
  ev.mergePlayer(ann.id, t.id, t.p[4], { into: t.p[0] });
  assert.deepEqual([names(t.second), now().drafts[1].who[3]], [['Dan', 'P1'], t.p[0]]);
  // A repeated request makes no second draft, and a clone takes settings and can take the people
  const again = { ref: 'same', name: 'Third', like: t.first, people: t.p.slice(0, 2) };
  assert.equal(ev.addDraft(ann.id, t.id, again).draft, ev.addDraft(ann.id, t.id, again).draft);
  assert.equal(now().drafts.length, 3);
});

test('moving a running tournament in and out loses nothing', async () => {
  const t = await fixture();
  const id = single(ann, 'Running', ['P1', 'Bea', 'Cy', 'Di']);
  ops(id, { type: 'round', round: 1 }, { type: 'result', round: 1, a: 1, b: 3, score: [2, 1, 0] });
  const share = (await call(WHO.owner, 'PUT', `/tournaments/${id}/share`, { on: true, reporting: true })).body;
  assert.equal((await call(phone(11), 'PUT', `/live/${share.token}/me`, { player: 2 })).body.you, 2);
  assert.equal((await call(phone(12), 'PUT', `/live/${share.token}/me`, { player: 1 })).body.you, 1);
  const zoe = await account('zoe');
  await call(zoe.headers, 'PUT', `/tournaments/link/${share.token}`, { player: 4 });
  await call(WHO.linked, 'PUT', `/tournaments/link/${share.token}`, { player: 3 }); // lina is P1 at the event already
  helper('tournament_id', id, otto, 'judge');
  const [before, lines] = [svc.getTournament(ann.id, id), svc.activityOf(ann.id, id).lines.length];

  assert.throws(() => ev.moveIn(ann.id, t.id, id, { who: [{ player: 1, person: t.p[0] }] }), /./, 'every player has to be somebody');
  assert.throws(() => ev.moveIn(ann.id, t.id, id, { who: [1, 2, 3, 4].map((player) => ({ player, person: t.p[0] })) }), /./, 'nobody twice');
  const event = ev.moveIn(ann.id, t.id, id, { who: [{ player: 1, person: t.p[0] }, { player: 2, person: null }, { player: 3, person: null, name: 'Cyril' }, { player: 4, person: null }] });
  const inside = event.drafts.find((d) => d.id === id);
  assert.deepEqual(inside.data.matches, before.data.matches);
  assert.deepEqual(inside.data.players.map((p) => p.name), ['P1', 'Bea', 'Cyril', 'Di']);
  assert.equal(svc.activityOf(ann.id, id).lines.length, lines + 1);
  // The old link still works, for the same phones, and the phones are the event's as well
  assert.equal((await call(phone(11), 'GET', `/live/${share.token}`)).body.you, 2);
  assert.equal((await call(phone(11), 'GET', `/live/${t.token}`)).body.you, inside.who[2]);
  assert.equal((await call(phone(11), 'POST', `/live/${share.token}/results`, { id: 'r1', round: 1, opponent: 4, score: [2, 0, 0] })).status, 200);
  assert.equal((await call(phone(12), 'GET', `/live/${t.token}`)).body.you, t.p[0]);
  // Its judge stays its judge, and sees nothing else
  assert.deepEqual([(await call(WHO.other, 'GET', `/tournaments/${id}`)).status, (await call(WHO.other, 'GET', t.path)).status], [200, 404]);
  const mine = async (user) => (await call(user.headers, 'GET', '/tournaments/matches')).body.tournaments.map((x) => [x.name, x.event, x.player]);
  assert.deepEqual(await mine(zoe), [['Running', 'Weekend', 'Di']]);
  assert.deepEqual((await mine(lina)).filter((x) => x[0] === 'Running').map((x) => x[2]).sort(), ['Cyril', 'P1'], 'both of what the account was linked to');
  // A new link for a draft alone isn't made, but its own can be turned off
  assert.equal((await call(WHO.owner, 'PUT', `/tournaments/${t.first}/share`, { on: true })).status, 409);

  ev.moveOut(ann.id, t.id, id, { forget: true });
  const out = svc.getTournament(ann.id, id);
  assert.deepEqual([out.event, out.data.matches.length, out.data.matches.filter((m) => m.reported).length], [null, 2, 2]);
  assert.equal((await call(phone(11), 'GET', `/live/${share.token}`)).body.you, 2);
  assert.deepEqual(await mine(zoe), [['Running', null, 'Di']]);
  assert.deepEqual([ev.getEvent(ann.id, t.id).players.length, (await call(WHO.other, 'GET', `/tournaments/${id}`)).status], [6, 200]);
  // A person with a phone from each side goes on being one person: phone 2 and P1's
  assert.equal((await call(phone(12), 'GET', `/live/${t.token}`)).body.you, t.p[0]);
});

test('the public page of an event', async () => {
  const t = await fixture();
  const page = (await call({}, 'GET', `/live/${t.token}`)).body;
  assert.deepEqual(Object.keys(page).sort(), ['drafts', 'event', 'mine', 'name', 'names', 'now', 'people', 'picked', 'reporting', 'v', 'votes', 'you']);
  assert.deepEqual(Object.keys(page.drafts[0]).sort(), ['counts', 'cube', 'format', 'id', 'matches', 'name', 'phase', 'players', 'playoff', 'round', 'rounds', 'startsAt', 'teams', 'timer', 'timerMinutes', 'topCut', 'untimed', 'who']);
  for (const user of [ann, cody, judy, lina, dora]) assert.ok(!JSON.stringify(page).includes(user.username) && !JSON.stringify(page).includes(user.email));
  assert.deepEqual((await call({}, 'GET', `/live/${t.token}?v=${encodeURIComponent(page.v)}`)).body.same, true);
  // One name for the whole event, and only its holder reports, in the draft they're in
  const report = (n, body) => call(phone(n), 'POST', `/live/${t.token}/results`, { id: `op${n}${Math.random()}`, draft: t.first, round: 1, opponent: 4, score: [2, 0, 0], ...body });
  assert.equal((await call(phone(3), 'PUT', `/live/${t.token}/me`, { player: t.p[1] })).status, 409, 'phone 2 has that name');
  assert.equal((await report(9)).status, 403);
  assert.equal((await report(2, { draft: t.second })).status, 409);
  assert.equal((await report(2, { draft: single(ann, 'Elsewhere') })).status, 409);
  assert.equal((await report(2, { opponent: 3 })).status, 409, "not somebody else's match");
  assert.equal((await report(2)).status, 200);
  // Only the draft that changed is sent again
  const next = (await call(phone(2), 'GET', `/live/${t.token}?v=${encodeURIComponent(page.v)}`)).body;
  assert.deepEqual([next.drafts.map((d) => !!d.same), next.you], [[false, true], t.p[1]]);
  // The event's link doesn't open the organizer's side, and turning it off works at once
  assert.equal((await call({}, 'GET', t.path)).status, 401);
  await call(WHO.owner, 'PUT', `${t.path}/share`, { replace: true });
  assert.equal((await call({}, 'GET', `/live/${t.token}`)).status, 404);
  const { token } = (await call(WHO.owner, 'GET', `${t.path}/share`)).body;
  assert.equal((await call(phone(2), 'GET', `/live/${token}`)).body.you, null);
  await call(WHO.owner, 'PUT', `${t.path}/share`, { reporting: false });
  assert.equal((await call(phone(2), 'PUT', `/live/${token}/me`, { player: t.p[1] })).status, 403);
});

test("results go into the cube's Events: once, corrected, and never over what was entered there", async () => {
  const t = await fixture();
  const cube = cubeOf(ann);
  const id = ev.addDraft(ann.id, t.id, { name: 'Cube', people: t.p.slice(0, 4), cube: { deckId: cube } }).draft;
  const records = () => cubes.listEvents(cube, ann.id).events;
  assert.equal(records().length, 0, 'not before it starts');
  ops(id, { type: 'round', round: 1 }, { type: 'result', round: 1, a: 1, b: 3, score: [2, 0, 0] });
  const [first] = records();
  assert.deepEqual([first.name, first.seats.length, first.matches.filter((m) => m.reported).length, first.tournament.id], ['Weekend: Cube', 4, 1, id]);
  // The cube's side: a deck, a note, a name
  cubes.updateSeat(cube, ann.id, first.id, first.seats[0].id, { main: ['Llanowar Elves'], notes: 'Mono green', player: 'Hacker', dropped: true });
  cubes.updateEvent(cube, ann.id, first.id, { name: 'My name for it', notes: 'Fun' });
  sql('UPDATE cube_event_seats SET main = ? WHERE id = ?', '["Llanowar Elves"]', first.seats[0].id);
  for (const change of [() => cubes.addSeat(cube, ann.id, first.id, { player: 'x' }), () => cubes.deleteSeat(cube, ann.id, first.id, first.seats[0].id), () => cubes.pairRound(cube, ann.id, first.id), () => cubes.deleteMatch(cube, ann.id, first.id, first.matches[0].id),
    () => cubes.updateMatch(cube, ann.id, first.id, first.matches[0].id, { wins_a: 0 }), () => cubes.addMatch(cube, ann.id, first.id, {}), () => cubes.unpairRound(cube, ann.id, first.id, 1)]) assert.throws(change, (e) => e.statusCode === 409);
  // Corrected, renamed and played on: the same record, the same matches
  ops(id, { type: 'result', round: 1, a: 1, b: 3, score: [1, 2, 0], force: true }, { type: 'result', round: 1, a: 2, b: 4, score: [2, 0, 0] }, { type: 'round', round: 2 });
  ev.changePlayer(ann.id, t.id, t.p[0], { name: 'Paula' });
  const [now, ...more] = records();
  assert.deepEqual([more.length, now.id, now.name, now.notes, now.matches.length], [0, first.id, 'My name for it', 'Fun', 4]);
  assert.deepEqual([now.seats[0].id, now.seats[0].player, now.seats[0].notes, now.seats[0].dropped], [first.seats[0].id, 'Paula', 'Mono green', first.seats[0].dropped]);
  assert.match(JSON.stringify(now.seats[0].main), /Llanowar Elves/);
  const one = now.matches.find((m) => m.id === first.matches.find((x) => x.reported).id);
  assert.deepEqual([one.wins_a, one.wins_b], [1, 2], 'the same match, corrected');
  // A helper sees that it's the owner's own cube, not which one, and has no way in
  const seen = (await call(WHO.co, 'GET', `/tournaments/${id}`)).body.cube;
  assert.deepEqual([seen.own, 'deck' in seen], [true, false]);
  assert.throws(() => cubes.listEvents(cube, cody.id), (e) => e.statusCode === 404);
  // Deleted on the cube's side: it doesn't come back
  cubes.deleteEvent(cube, ann.id, first.id);
  ops(id, { type: 'result', round: 2, a: now.matches.length && svc.getTournament(ann.id, id).data.matches[2].seat_a, b: svc.getTournament(ann.id, id).data.matches[2].seat_b, score: [2, 0, 0] });
  assert.equal(records().length, 0);
  // Switched on again it does, and deleting the tournament leaves it as a record of its own
  ev.changeDraft(ann.id, t.id, id, { feeds: true });
  assert.equal(records()[0].matches.filter((m) => m.reported).length, 3);
  svc.deleteTournament(ann.id, id);
  assert.deepEqual([records().length, records()[0].tournament], [1, null]);
  // The cube itself deleted: the tournament goes on with its name
  const other = ev.addDraft(ann.id, t.id, { name: 'Late', people: t.p.slice(0, 2), cube: { deckId: cube } }).draft;
  ops(other, { type: 'round', round: 1 });
  sql('DELETE FROM decks WHERE id = ?', cube);
  ops(other, { type: 'result', round: 1, a: 1, b: 2, score: [2, 0, 0] });
  assert.deepEqual([svc.getTournament(ann.id, other).cube.name, svc.getTournament(ann.id, other).cube.own], ['My cube', false]);
});

test("a team draft's substitute shares a seat, and a single tournament can have a cube too", async () => {
  const cube = cubeOf(ann, 'Team cube');
  const data = { ...newTournament({ name: 'Teams', format: 'team', players: ['A', 'B', 'C', 'D', 'E', 'F'] }) };
  data.teams = [{ id: 1, name: '', seats: [[1], [2], [3]] }, { id: 2, name: '', seats: [[4], [5], [6]] }];
  const { id } = svc.createTournament(ann.id, { data, cube: { deckId: cube } });
  ops(id, { type: 'round', round: 1 }, { type: 'sub', player: 1, by: { id: 7, name: 'Gus' } });
  const m = svc.getTournament(ann.id, id).data.matches.find((x) => [x.seat_a, x.seat_b].includes(7));
  ops(id, { type: 'result', round: m.round, a: m.seat_a, b: m.seat_b, score: [2, 0, 0] });
  const [record] = cubes.listEvents(cube, ann.id).events;
  assert.deepEqual([record.name, record.seats.length, record.seats.some((s) => s.player === 'A / Gus'), record.matches.filter((x) => x.reported).length], ['Teams', 6, true, 1]);
});

test('deleting an event: its players keep their matches, and its drafts can stay', async () => {
  const t = await fixture();
  ops(t.first, { type: 'result', round: 1, a: 1, b: 3, score: [2, 0, 0] });
  const mine = async () => (await call(WHO.linked, 'GET', '/tournaments/matches')).body.tournaments.filter((x) => x.event === 'Weekend' || x.name === 'First');
  const before = (await mine()).length;
  ev.deleteEvent(ann.id, t.id, { keepDrafts: true });
  assert.equal(svc.getTournament(ann.id, t.first).event, null);
  assert.equal((await mine()).length, before);
  assert.equal((await call(WHO.judge, 'GET', `/tournaments/${t.first}`)).status, 404);
  const u = await fixture();
  ops(u.first, { type: 'result', round: 1, a: 1, b: 3, score: [2, 0, 0] });
  ev.deleteEvent(ann.id, u.id);
  const [last] = (await mine()).filter((x) => x.deleted);
  assert.deepEqual([last.deleted, last.event, last.name], [true, 'Weekend', 'First']);
  assert.throws(() => svc.getTournament(ann.id, u.first), /not found/i);
  // Forgetting one of an event's drafts unlinks you from the event
  const v = await fixture();
  await call(WHO.linked, 'DELETE', `/tournaments/matches/e${v.people.linked}-${v.first}`);
  assert.deepEqual(sql(`SELECT * FROM tournament_people WHERE id = ?`, v.people.linked), []);
});

test('backups bring an event back, with new ids and nothing twice', async () => {
  const vic = await account('vera');
  const [cube, deck] = [cubeOf(vic, 'Vintage cube'), Number(sql(`INSERT INTO decks (user_id, name, format) VALUES (?, 'Elves', 'modern')`, lina.id).lastInsertRowid)];
  const { id } = ev.createEvent(vic.id, { name: 'Camp' });
  const p = ev.addPlayers(vic.id, id, { names: ['A', 'B', 'C', 'D'] }).players.map((x) => x.id);
  const draft = ev.addDraft(vic.id, id, { name: 'One', people: p.slice(0, 2), startsAt: 1.8e12, counts: false, cube: { deckId: cube } }).draft;
  ev.addDraft(vic.id, id, { name: 'Two', people: p.slice(1), startsAt: 1.8e12, cube: { name: 'A friend’s' } });
  svc.changeTournament(vic.id, draft, { ops: [{ type: 'round', round: 1 }, { type: 'result', round: 1, a: 1, b: 2, score: [2, 1, 0] }] });
  helper('event_id', id, judy, 'judge');
  helper('event_id', id, lina, 'player', p[1]);
  sql('UPDATE event_entries SET deck_id = ? WHERE tournament_id = ? AND player_id = 2', deck, draft);
  const { token } = (await call(vic.headers, 'PUT', `/events/${id}/share`, { on: true, reporting: true })).body;
  sql(`INSERT INTO tournament_seats (event_id, player_id, device) VALUES (?, ?, ?)`, id, p[1], hash(7));
  const json = (x) => JSON.parse(JSON.stringify(x));
  const shape = (eventId) => {
    const e = ev.getEvent(vic.id, eventId);
    const name = new Map(e.players.map((x) => [x.id, x.name]));
    return { name: e.name, players: e.players.map((x) => x.name), cubes: e.cubes.map((c) => [c.name, c.own]), drafts: e.drafts.map((d) => ({ data: d.data, who: Object.entries(d.who).map(([k, v]) => [k, name.get(v)]), startsAt: d.startsAt, counts: d.counts, cube: [d.cube.name, d.cube.own, d.cube.recorded, d.cube.feeds] })) };
  };
  const records = () => sql(`SELECT e.name, COUNT(m.id) AS n FROM cube_events e JOIN decks d ON d.id = e.deck_id LEFT JOIN cube_event_matches m ON m.event_id = e.id WHERE d.user_id = ? GROUP BY e.id`, vic.id);
  const [was, whole, own, kept] = [shape(id), json(createBackup()), json(createBackup(vic.id)), records()];
  assert.deepEqual(kept, [{ name: 'Camp: One', n: 1 }]);
  assert.ok(own.data.tournament_events.every((e) => !('people' in e)) && !JSON.stringify(own).includes(lina.username));

  // Restored over what is still here: nothing twice, and results still reach the cube, which has a new id
  assert.deepEqual(restoreBackup(own, { userId: vic.id }).errors, []);
  assert.deepEqual([shape(id), records()], [was, [...kept, ...kept]], 'without overwriting, every deck gets a copy, with its events');
  assert.equal(sql('SELECT deck_id FROM cube_events WHERE id = (SELECT cube_event_id FROM tournaments WHERE id = ?)', draft)[0].deck_id, cube, 'the tournament stays with the first');
  assert.deepEqual(restoreBackup(own, { userId: vic.id, overwrite: true }).errors, []);
  assert.deepEqual([shape(id), records()], [was, kept]);
  svc.changeTournament(vic.id, draft, { ops: [{ type: 'result', round: 1, a: 1, b: 2, score: [0, 2, 0], force: true }] });
  assert.deepEqual(records(), kept);
  assert.equal(sql(`SELECT m.wins_b FROM cube_event_matches m JOIN cube_events e ON e.id = m.event_id JOIN decks d ON d.id = e.deck_id WHERE d.user_id = ?`, vic.id)[0].wins_b, 2);

  // Gone, and back from their own file: everything but the link, the phones and the people
  ev.deleteEvent(vic.id, id);
  sql('DELETE FROM decks WHERE user_id = ?', vic.id);
  const forged = json(own);
  forged.data.tournament_events[0].people = [{ user_id: judy.id, name: 'x', role: 'co', player_id: null, state: 'on' }];
  assert.deepEqual(restoreBackup(forged, { userId: vic.id }).errors, []);
  const [{ id: mine }] = ev.listEvents(vic.id);
  assert.notEqual(mine, id);
  assert.deepEqual([shape(mine), records()], [was, kept]);
  assert.equal((await call({}, 'GET', `/live/${token}`)).status, 404);
  assert.deepEqual(sql('SELECT * FROM tournament_people WHERE event_id = ?', mine), []);

  // The server's own brings back the rest
  ev.deleteEvent(vic.id, mine);
  sql('DELETE FROM decks WHERE user_id = ?', vic.id);
  assert.deepEqual(restoreBackup(whole).errors, []);
  const [{ id: back }] = ev.listEvents(vic.id);
  assert.deepEqual([shape(back), records()], [was, kept]);
  assert.equal((await call(WHO.judge, 'GET', `/events/${back}`)).body.role, 'judge');
  const live = (await call(phone(7), 'GET', `/live/${token}`)).body;
  assert.equal(live.people.find((x) => x.id === live.you).name, 'B');
  const hers = (await call(WHO.linked, 'GET', '/tournaments/matches')).body.tournaments.filter((x) => x.event === 'Camp');
  assert.deepEqual(hers.map((x) => [x.name, x.deck?.name, x.deleted]), [['Two', undefined, false], ['One', 'Elves', false]]);
  // Only one draft gone: it comes back into the event that is still here
  svc.deleteTournament(vic.id, ev.getEvent(vic.id, back).drafts[1].id);
  assert.deepEqual(restoreBackup(whole).errors, []);
  assert.deepEqual([shape(back), records()], [was, kept]);
});
