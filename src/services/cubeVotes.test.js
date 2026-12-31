/** Cube votes through the real routes: who may not, what phones are told, pods from staging to drafts, and what is kept. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';

const dir = mkdtempSync(join(tmpdir(), 'deck-lotus-votes-'));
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
const cv = await import('./cubeVoteService.js');
const cubeEvents = await import('./cubeEventService.js');
const { createBackup, restoreBackup } = await import('./backupService.js');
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
const phone = (n) => ({ 'X-Phone-Secret': `${'0123456789abcdef'.repeat(2).slice(0, 29)}${String(n).padStart(3, '0')}` });
const [ann, cody, judy, lina, otto, dora] = await Promise.all(['annie', 'cody', 'judy', 'lina', 'otto', 'dora'].map(account));
const keyFor = (user, scope) => ({ 'X-API-Key': generateApiKey(user.id, 'k', scope) });
const WHO = {
  owner: ann.headers, co: cody.headers, judge: judy.headers, one: dora.headers, linked: lina.headers, phone: phone(2), other: otto.headers, nobody: {},
  ownerKey: keyFor(ann), judgeKey: keyFor(judy), readKey: keyFor(ann, 'read'),
};
const call = async (headers, method, path, body) => {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
const helper = (key, id, user, role, player = null) => Number(sql(`INSERT INTO tournament_people (${key}, user_id, name, role, player_id, state) VALUES (?, ?, ?, ?, ?, 'on')`, id, user.id, user.username, role, player).lastInsertRowid);
const cubeOf = (user, name = 'My cube') => Number(sql(`INSERT INTO decks (user_id, name, format) VALUES (?, ?, 'cube')`, user.id, name).lastInsertRowid);
const json = (x) => JSON.parse(JSON.stringify(x));

/** `n` people signed up for a vote between the owner's own cube, B and C. `state`: how far it is. */
async function fixture({ n = 16, state = 'closed', user = ann } = {}) {
  const { id } = ev.createEvent(user.id, { name: 'Weekend' });
  const p = ev.addPlayers(user.id, id, { names: Array.from({ length: n }, (_, i) => `P${i + 1}`) }).players.map((x) => x.id);
  const deck = cubeOf(user);
  const made = cv.addVote(user.id, id, { name: 'Saturday', startsAt: 1.8e12, cubes: [{ cube: { deckId: deck } }, { cube: { name: 'B' } }, { cube: { name: 'C' }, seats: 8 }], open: true, everyone: true });
  const vote = made.vote;
  const c = made.votes[0].cubes.map((x) => x.id);
  p.forEach((x, i) => cv.changeVoter(user.id, id, vote, x, { ranks: i % 2 ? [c[0], c[1]] : [c[1], c[0]], avoids: i === 3 ? [c[2]] : [] }));
  if (state !== 'open') cv.changeVote(user.id, id, vote, { state: 'closed' });
  const t = { id, p, c, deck, vote, path: `/events/${id}`, now: () => ev.getEvent(user.id, id).votes.find((v) => v.id === vote), event: () => ev.getEvent(user.id, id) };
  t.staging = (op) => cv.changeStaging(user.id, id, vote, { rev: t.now().podsRev, ...op });
  t.publish = () => cv.publishPods(user.id, id, vote, { rev: t.now().podsRev });
  if (state === 'published') t.publish();
  if (user === ann) {
    helper('event_id', id, cody, 'co');
    helper('event_id', id, judy, 'judge');
    helper('event_id', id, lina, 'player', p[0]);
    const own = ev.addDraft(ann.id, id, { name: 'Other' }).draft;
    helper('tournament_id', own, dora, 'judge');
    t.token = (await call(WHO.owner, 'PUT', `${t.path}/share`, { on: true })).body.token;
  }
  t.at = `${t.path}/votes/${vote}`;
  t.live = `/live/${t.token}`;
  return t;
}

test('every endpoint, for every kind of caller', async () => {
  const HOST = [200, 200, 403, 404, 404, 401, 404, 401, 200, 403, 403];
  const STAFF = [200, 200, 200, 404, 404, 401, 404, 401, 200, 200, 403];
  const made = (row) => row.map((s) => (s === 200 ? 201 : s));
  /** [what, state, method, path, body, [owner, co, judge, one, linked, phone, other, nobody, ownerKey, judgeKey, readKey]] */
  const ENDPOINTS = [
    ['add a vote', 'open', 'POST', (t) => `${t.path}/votes`, { cubes: [{ cube: { name: 'X' } }] }, made(HOST)],
    ["add one with one of the owner's cubes", 'open', 'POST', (t) => `${t.path}/votes`, (t) => ({ cubes: [{ cube: { deckId: t.deck } }] }), [201, 403, 403, 404, 404, 401, 404, 401, 201, 403, 403]],
    ['close it', 'open', 'PUT', (t) => t.at, { state: 'closed' }, HOST],
    ["change it to one of the owner's cubes", 'open', 'PUT', (t) => t.at, (t) => ({ cubes: [{ cube: { deckId: t.deck } }] }), [200, 403, 403, 404, 404, 401, 404, 401, 200, 403, 403]],
    ['delete it', 'open', 'DELETE', (t) => t.at, null, HOST],
    ['sign somebody up', 'open', 'POST', (t) => `${t.at}/people`, { names: ['Zed'] }, STAFF],
    ['enter a ranking', 'open', 'PUT', (t) => `${t.at}/people/${t.p[0]}`, (t) => ({ ranks: [t.c[2]], avoids: [] }), STAFF],
    ['suggest pods', 'closed', 'POST', (t) => `${t.at}/pods`, (t) => ({ type: 'suggest', rev: t.now().podsRev }), HOST],
    ['publish the pods', 'closed', 'POST', (t) => `${t.at}/publish`, (t) => ({ rev: t.now().podsRev }), HOST],
    ['take them back', 'published', 'DELETE', (t) => `${t.at}/publish`, null, HOST],
    ['move a player to another pod', 'published', 'POST', (t) => `${t.at}/seat`, (t) => ({ person: t.p[0], to: null }), HOST],
    ['start the pods', 'published', 'POST', (t) => `${t.at}/start`, {}, STAFF],
  ];
  const TABLES = ['event_votes', 'event_vote_people', 'event_vote_cubes', 'event_players', 'event_slots', 'tournaments', 'tournament_cubes'];
  const stateOf = () => JSON.stringify(TABLES.map((x) => sql(`SELECT * FROM ${x}`)));
  for (const [what, state, method, path, body, expected] of ENDPOINTS) {
    for (const [i, [who, headers]] of Object.entries(WHO).entries()) {
      const t = await fixture({ state });
      const was = stateOf();
      const res = await call(headers, method, path(t), typeof body === 'function' ? body(t) : body);
      assert.equal(res.status, expected[i], `${what}, ${who}: ${JSON.stringify(res.body).slice(0, 160)}`);
      if (res.status > 201) assert.equal(stateOf(), was, `${what}, ${who} changed nothing`);
      sql('DELETE FROM events');
      sql('DELETE FROM tournaments');
    }
  }
  // A vote isn't found by way of another event
  const [one, two] = [await fixture(), await fixture()];
  assert.equal((await call(WHO.owner, 'PUT', `${one.path}/votes/${two.vote}`, { state: 'open' })).status, 404);
  assert.equal((await call(WHO.owner, 'PUT', `${one.at}/people/${two.p[0]}`, { ranks: [] })).status, 404);
});

test('a helper sees neither which decks the cubes are, nor, as a judge, who ranked what', async () => {
  const t = await fixture();
  const as = async (who) => (await call(WHO[who], 'GET', t.path)).body;
  for (const who of ['owner', 'co']) {
    const v = (await as(who)).votes[0];
    assert.ok(v.people[0].ranks.length && v.staging.pods.length, who);
    assert.ok(!JSON.stringify(v).includes('deck'), who);
  }
  const co = await as('co');
  assert.ok(!('deck' in co.cubes[0]) && co.cubes[0].own);
  const judge = await as('judge');
  assert.deepEqual(judge.votes[0].people[0], { id: t.p[0], playing: true, ranked: true });
  assert.ok(!/ranks|avoids|staging|undos/.test(JSON.stringify(judge.votes)));
  t.publish();
  assert.equal((await as('judge')).votes[0].drafts.length, 2, 'the pods once they are out');
  // What a judge does shows in the activity without what somebody voted
  await call(WHO.judge, 'PUT', `${t.at}/people/${t.p[4]}`, { ranks: [t.c[2]] });
  const lines = (await call(WHO.judge, 'GET', `${t.path}/activity`)).body.lines.map((l) => l.text);
  assert.ok(lines.includes('Entered the cube ranking of P5'));
});

test('voting from a phone, and what the public page says', async () => {
  const t = await fixture({ state: 'open' });
  let ops = 0;
  const vote = (n, body, headers = phone(n)) => call(headers, 'PUT', `${t.live}/votes/${t.vote}`, { op: `op-${++ops}`, playing: true, ...body });
  assert.equal((await vote(1, { ranks: [t.c[0]] })).status, 403, 'not without a name');
  assert.equal((await vote(1, {}, {})).status, 403);
  // Results aren't reported by players here, but names can be picked for the vote
  assert.equal((await call(phone(1), 'PUT', `${t.live}/me`, { player: t.p[0] })).body.you, t.p[0]);
  assert.equal((await call(phone(2), 'PUT', `${t.live}/me`, { player: t.p[0] })).status, 409);
  await call(phone(2), 'PUT', `${t.live}/me`, { player: t.p[1] });
  const mine = (await vote(1, { ranks: [t.c[2], t.c[0], 999], avoids: [t.c[1]] })).body.mine[t.vote];
  assert.deepEqual(mine, { playing: true, ranks: [t.c[2], t.c[0]], avoids: [t.c[1]] });
  assert.deepEqual(t.now().people.find((p) => p.id === t.p[0]), { id: t.p[0], ...mine });
  // Nobody else hears of it: not what it says, how many there are, or that anything changed
  const seen = (await call(phone(2), 'GET', t.live)).body;
  assert.deepEqual(seen.votes, [{ id: t.vote, name: 'Saturday', startsAt: 1.8e12, state: 'open', self: true, cubes: [{ id: t.c[0], name: 'My cube' }, { id: t.c[1], name: 'B' }, { id: t.c[2], name: 'C' }] }]);
  assert.deepEqual(Object.keys(seen.mine), [String(t.vote)]);
  assert.deepEqual(seen.mine[t.vote].ranks, [t.c[0], t.c[1]], 'only their own');
  assert.deepEqual((await call({}, 'GET', t.live)).body.mine, {});
  await vote(1, { ranks: [t.c[0]] });
  const { v } = seen;
  assert.equal((await call(phone(2), 'GET', `${t.live}?v=${encodeURIComponent(v)}`)).body.same, true);
  // A resend after the organizer corrected it doesn't bring the old one back
  await vote(1, { op: 'resent', ranks: [t.c[1]] });
  await call(WHO.judge, 'PUT', `${t.at}/people/${t.p[0]}`, { ranks: [t.c[2]], avoids: [] });
  assert.deepEqual((await vote(1, { op: 'resent', ranks: [t.c[1]] })).body.mine[t.vote].ranks, [t.c[2]]);
  // Not playing, and back in
  assert.equal((await vote(1, { playing: false })).body.mine[t.vote].playing, false);
  assert.equal((await vote(1, { ranks: [t.c[0]] })).body.mine[t.vote].playing, true);
  // Not on the list yet
  const join = (n, name) => call(phone(n), 'POST', `${t.live}/names`, { name });
  assert.match((await join(7, ' p1 ')).body.error, /on the list already/);
  const zoe = (await join(7, 'Zoe')).body;
  assert.equal(zoe.people.find((p) => p.id === zoe.you).name, 'Zoe');
  assert.equal((await join(7, 'Another')).status, 409, 'one for each phone');
  assert.equal((await vote(7, { ranks: [t.c[0]] })).status, 200);
  assert.equal(t.now().people.length, 17);
  cv.changeVote(ann.id, t.id, t.vote, { self: false });
  assert.equal((await join(8, 'Yan')).status, 403);
  // Closed: nothing more comes in, and phones aren't told that there are pods
  cv.changeVote(ann.id, t.id, t.vote, { state: 'closed' });
  assert.equal((await vote(1, { ranks: [t.c[1]] })).status, 409);
  const page = JSON.stringify((await call(phone(1), 'GET', t.live)).body);
  assert.ok(t.now().staging.pods.length && !/pods|staging/.test(page));
  t.publish();
  const out = (await call(phone(1), 'GET', t.live)).body;
  assert.deepEqual([out.votes[0].pods.length, out.votes[0].waiting], [t.now().drafts.length, true]);
  assert.ok(out.drafts.some((d) => Object.values(d.who).includes(t.p[0]) && d.phase === 'setup'));
});

test('from closed to started, once, whoever presses and however often', async () => {
  const t = await fixture();
  const v = t.now();
  assert.deepEqual([v.staging.pods.length, v.staging.pods.map((p) => p.people.length)], [2, [8, 8]]);
  const publish = () => ['owner', 'co', 'owner'].map((who) => call(WHO[who], 'POST', `${t.at}/publish`, { rev: v.podsRev }));
  assert.deepEqual((await Promise.all(publish())).map((r) => r.status), [200, 200, 200]);
  const pods = t.event().drafts.filter((d) => d.data.name !== 'Other');
  assert.deepEqual(pods.map((d) => [d.data.name, d.data.phase, d.startsAt, d.data.players.length]), [['Saturday, pod 1', 'setup', 1.8e12, 8], ['Saturday, pod 2', 'setup', 1.8e12, 8]]);
  assert.deepEqual(pods.map((d) => d.cube.id), [t.c[0], t.c[1]]);
  // In the seats that were staged
  assert.deepEqual(pods[0].data.players.map((p) => pods[0].who[p.id]), v.staging.pods[0].people);
  const one = v.staging.pods[0].people[0];
  const start = (who, body = {}) => call(WHO[who], 'POST', `${t.at}/start`, body);
  assert.equal((await start('owner', { drafts: [pods[1].id] })).status, 200);
  await Promise.all([start('owner'), start('judge'), start('co')]);
  const drafts = t.event().drafts.filter((d) => d.data.name !== 'Other');
  assert.deepEqual(drafts.map((d) => [d.data.phase, d.data.matches.length]), [['playing', 4], ['playing', 4]]);
  // Its results are in the owner's cube's Events
  const m = drafts[0].data.matches[0];
  svc.changeTournament(ann.id, drafts[0].id, { ops: [{ type: 'result', round: 1, a: m.seat_a, b: m.seat_b, score: [2, 0, 0] }] });
  const [record] = cubeEvents.listEvents(t.deck, ann.id).events;
  assert.deepEqual([record.name, record.matches.filter((x) => x.reported).length], ['Weekend: Saturday, pod 1', 1]);
  // Too late to take them back, or to move somebody
  assert.equal((await call(WHO.owner, 'DELETE', `${t.at}/publish`)).status, 409);
  assert.match((await call(WHO.owner, 'POST', `${t.at}/seat`, { person: one, to: drafts[1].id })).body.error, /has started/);
  assert.equal((await call(WHO.owner, 'PUT', `${t.at}/people/${one}`, { playing: false })).status, 409);
  // A draft moves out as it always could, and the vote goes on without it
  ev.moveOut(ann.id, t.id, drafts[0].id, { forget: true });
  assert.deepEqual([t.now().drafts.length, svc.getTournament(ann.id, drafts[0].id).data.phase, t.now().people.length], [1, 'playing', 8]);
  cv.deleteVote(ann.id, t.id, t.vote);
  assert.deepEqual([t.event().votes, t.event().drafts.find((d) => d.id === drafts[1].id).startsAt], [[], 1.8e12]);
});

test('staging: two organizers, undo, and what changed meanwhile', async () => {
  const t = await fixture();
  const first = t.now();
  const [a, b] = first.staging.pods;
  const move = { type: 'move', person: a.people[0], from: a.id, to: b.id, rev: first.podsRev };
  assert.equal((await call(WHO.co, 'POST', `${t.at}/pods`, move)).status, 200);
  // The other one still had the pods from before that in sight
  assert.match((await call(WHO.owner, 'POST', `${t.at}/pods`, { ...move, person: a.people[1] })).body.error, /changed on another device/);
  assert.equal((await call(WHO.owner, 'POST', `${t.at}/publish`, { rev: first.podsRev })).status, 409);
  t.staging({ type: 'undo' });
  assert.deepEqual([t.now().staging.pods, t.now().undos], [first.staging.pods, 0]);
  assert.throws(() => t.staging({ type: 'undo' }), /nothing to undo/);
  assert.throws(() => t.staging({ type: 'nonsense' }), (e) => e.statusCode === 409);
  // Somebody drops, and somebody comes: the pods stay as they are until the organizer says so
  cv.changeVoter(ann.id, t.id, t.vote, a.people[0], { playing: false });
  cv.signUp(ann.id, t.id, t.vote, { names: ['Late'] });
  assert.deepEqual(t.now().staging.pods, first.staging.pods);
  assert.equal(t.now().podsRev, first.podsRev + 2);
  // Published like that, who dropped isn't in a draft
  t.publish();
  assert.deepEqual(t.event().drafts.filter((d) => d.data.name !== 'Other').map((d) => d.data.players.length).sort(), [7, 8]);
  // The late one is put at a table before it starts, another taken out, and it can all be taken back
  const [d1, d2] = t.now().drafts;
  const late = t.event().players.at(-1).id;
  cv.moveSeat(ann.id, t.id, t.vote, { person: late, to: d1.id });
  cv.moveSeat(ann.id, t.id, t.vote, { person: b.people[0], to: d1.id });
  cv.changeVoter(ann.id, t.id, t.vote, b.people[1], { playing: false });
  const sizes = () => t.now().drafts.map((d) => t.event().drafts.find((x) => x.id === d.id).data.players.length);
  assert.deepEqual([sizes(), d2.pod], [[9, 6], b.id]);
  cv.unpublishPods(ann.id, t.id, t.vote);
  assert.deepEqual([t.now().state, t.now().staging.pods.map((p) => p.people.length), t.now().staging.pods[0].people.includes(late), t.event().drafts.filter((d) => d.data.name !== 'Other').length], ['closed', [9, 6], true, 0]);
  t.publish();
  assert.deepEqual(sizes(), [9, 6]);
});

test('what stands in the way', async () => {
  const t = await fixture({ n: 1 });
  assert.deepEqual(t.now().staging.pods, []);
  assert.throws(() => t.publish(), /no pods/);
  assert.throws(() => cv.addVote(ann.id, t.id, { open: true, cubes: [] }), /Choose a cube first/);
  assert.throws(() => cv.changeVote(ann.id, t.id, t.vote, { cubes: [] }), /Choose a cube first/);
  assert.throws(() => cv.addVote(ann.id, t.id, { cubes: Array(21).fill({ cube: { name: 'x' } }) }), /20 at most/);
  const again = { ref: 'same', cubes: [{ cube: { name: 'X' } }] };
  assert.equal(cv.addVote(ann.id, t.id, again).vote, cv.addVote(ann.id, t.id, again).vote);
  // Somebody alone in a pod
  const u = await fixture();
  const [a, b] = u.now().staging.pods;
  for (const p of a.people.slice(1)) u.staging({ type: 'move', person: p, from: a.id, to: b.id });
  assert.throws(() => u.publish(), /is alone in a pod/);
});

test("the event's list: merged, renamed, gone home, taken off", async () => {
  const t = await fixture();
  const [a, b] = t.now().staging.pods;
  const [x, y] = [a.people[0], b.people[0]];
  // A second entry for x, who voted by it: x keeps their own ranking and place
  const twin = ev.addPlayers(ann.id, t.id, { names: ['Twin'] }).players.at(-1).id;
  cv.changeVoter(ann.id, t.id, t.vote, twin, { ranks: [t.c[2]] });
  const own = t.now().people.find((p) => p.id === x);
  ev.mergePlayer(ann.id, t.id, twin, { into: x });
  assert.deepEqual([t.now().people.find((p) => p.id === x), t.now().people.some((p) => p.id === twin)], [own, false]);
  // The other way around, the one that stays had no place yet and takes it over
  const stays = ev.addPlayers(ann.id, t.id, { names: ['Real name'] }).players.at(-1).id;
  ev.mergePlayer(ann.id, t.id, x, { into: stays });
  assert.deepEqual([t.now().staging.pods[0].people[0], t.now().people.find((p) => p.id === stays).ranks], [stays, own.ranks]);
  assert.ok(!Object.hasOwn(t.now().staging.basis.people, x) && Object.hasOwn(t.now().staging.basis.people, stays));
  // Both had one: only one place is left
  ev.mergePlayer(ann.id, t.id, y, { into: stays });
  assert.equal(t.now().staging.pods.flatMap((p) => p.people).filter((p) => p === stays || p === y).length, 1);
  ev.changePlayer(ann.id, t.id, stays, { gone: true });
  assert.equal(t.now().people.find((p) => p.id === stays).playing, false);
  ev.removePlayer(ann.id, t.id, stays);
  assert.ok(!JSON.stringify(sql('SELECT pods, undo FROM event_votes')).includes(`[${stays},`) && !t.now().staging.pods.some((p) => p.people.includes(stays)));
  assert.deepEqual(sql('SELECT * FROM event_vote_people WHERE person_id = ?', stays), []);
  // In two pods that are out, they can't be one person
  t.publish();
  const ds = t.event().drafts.filter((d) => d.data.name !== 'Other').map((d) => Object.values(d.who));
  assert.throws(() => ev.mergePlayer(ann.id, t.id, ds[0][0], { into: ds[1][0] }), /different pods of Saturday/);
  ev.changePlayer(ann.id, t.id, ds[0][0], { name: 'Renamed' });
  assert.equal(t.event().drafts.find((d) => Object.values(d.who).includes(ds[0][0])).data.players[0].name, 'Renamed');
});

test('cubes: taken out of the vote, or deleted, and an ordinary draft at the same time', async () => {
  const t = await fixture();
  cv.changeVote(ann.id, t.id, t.vote, { cubes: [{ cube: { id: t.c[1] }, tables: 2 }, { cube: { id: t.c[2] } }] });
  assert.deepEqual(t.now().people[1].ranks, [t.c[1]]);
  assert.deepEqual(t.now().staging.pods.map((p) => p.cube), [t.c[1]], 'whoever was at the other one has no pod now');
  cv.changeVote(ann.id, t.id, t.vote, { cubes: t.c.map((id) => ({ cube: { id } })) });
  assert.equal(t.now().people[1].ranks.length, 2, 'put back, the rankings are still there');
  sql('DELETE FROM decks WHERE id = ?', t.deck);
  assert.deepEqual([t.now().cubes[0].name, t.now().cubes[0].own], ['My cube', false]);
  // A draft at the same time isn't part of the vote. A pod whose time isn't changed stays in it
  ev.addDraft(ann.id, t.id, { name: 'Side', startsAt: 1.8e12 });
  t.staging({ type: 'suggest' });
  t.publish();
  const [pod] = t.now().drafts;
  ev.changeDraft(ann.id, t.id, pod.id, { name: 'Renamed pod', startsAt: 1.8e12 });
  cv.changeVote(ann.id, t.id, t.vote, { startsAt: 1.9e12 });
  const at = (name) => t.event().drafts.find((d) => d.data.name === name).startsAt;
  assert.deepEqual([at('Side'), at('Renamed pod')], [1.8e12, 1.9e12]);
  // Deleting a pod's draft leaves its players without one
  svc.deleteTournament(ann.id, pod.id);
  assert.equal(t.now().drafts.length, 1);
  ev.deleteEvent(ann.id, t.id, { keepDrafts: true });
  assert.deepEqual(['event_votes', 'event_vote_cubes', 'event_vote_people', 'event_slots'].map((x) => sql(`SELECT COUNT(*) AS n FROM ${x} WHERE ${x === 'event_slots' ? 'event_id' : x === 'event_votes' ? 'id' : 'vote_id'} = ?`, x === 'event_slots' ? t.id : t.vote)[0].n), [0, 0, 0, 0]);
});

test('backups bring votes back, with new ids', async () => {
  const vic = await account('vera');
  const t = await fixture({ user: vic });
  t.staging({ type: 'keep', person: t.now().staging.pods[0].people[0], on: true });
  t.staging({ type: 'add', cube: t.c[2] });
  cv.changeVoter(vic.id, t.id, t.vote, t.p[5], { ranks: [t.c[2]] });
  cv.changeVoter(vic.id, t.id, t.vote, t.p[6], { playing: false });
  const other = cv.addVote(vic.id, t.id, { name: 'Sunday', cubes: [{ cube: { name: 'B' }, tables: 2 }], open: true, everyone: true }).vote;
  cv.changeVote(vic.id, t.id, other, { state: 'closed' });
  cv.publishPods(vic.id, t.id, other, { rev: ev.getEvent(vic.id, t.id).votes.find((v) => v.id === other).podsRev });
  /** Everything about the votes, by name and not by id. */
  const shape = (eventId) => {
    const e = ev.getEvent(vic.id, eventId);
    const [who, what] = [new Map(e.players.map((p) => [p.id, p.name])), new Map(e.cubes.map((c) => [c.id, c.name]))];
    const cubes = (l) => l.map((c) => what.get(c));
    return e.votes.map((v) => ({
      name: v.name, state: v.state, startsAt: v.startsAt, settings: v.settings, cubes: v.cubes.map((c) => [c.name, c.own, c.tables, c.seats]),
      people: v.people.map((p) => [who.get(p.id), p.playing, cubes(p.ranks), cubes(p.avoids)]),
      pods: v.staging.pods.map((p) => [p.id, what.get(p.cube), p.people.map((x) => who.get(x)), p.locked, p.asked]), kept: v.staging.kept.map((x) => who.get(x)),
      limits: Object.entries(v.staging.limits).map(([c, n]) => [what.get(Number(c)), n]),
      basis: Object.entries(v.staging.basis.people).map(([p, k]) => [who.get(Number(p)), k.split('/').map((x) => cubes(x.split(',').filter(Boolean).map(Number)))]),
      drafts: v.drafts?.map((d) => [d.pod, e.drafts.find((x) => x.id === d.id).data.name, e.drafts.find((x) => x.id === d.id).startsAt]),
    }));
  };
  const { changesSince } = await import('../../shared/cubeVote.js');
  const stale = (eventId) => { const v = ev.getEvent(vic.id, eventId).votes.find((x) => x.name === 'Saturday'); return changesSince(v.staging, { cubes: v.cubes, people: v.people.filter((p) => p.playing) }); };
  const [was, whole, own] = [shape(t.id), json(createBackup()), json(createBackup(vic.id))];
  assert.deepEqual([stale(t.id).cubes, stale(t.id).voted.length, stale(t.id).left.length], [false, 1, 1]);
  assert.deepEqual(restoreBackup(own, { userId: vic.id }).errors, []);
  assert.deepEqual(shape(t.id), was, 'over what is still here, nothing changes');
  // Something else first, so that ids are other ones
  ev.deleteEvent(vic.id, t.id);
  sql('DELETE FROM decks WHERE user_id = ?', vic.id);
  await fixture({ n: 7 });
  for (const [file, options] of [[own, { userId: vic.id }], [whole, {}]]) {
    assert.deepEqual(restoreBackup(file, options).errors, []);
    const [{ id }] = ev.listEvents(vic.id);
    assert.deepEqual(shape(id), was);
    assert.deepEqual([stale(id).cubes, stale(id).voted.length, stale(id).left.length], [false, 1, 1]);
    assert.equal(sql('SELECT COUNT(*) AS n FROM event_slots WHERE event_id = ?', id)[0].n, 2);
    // Only the vote gone: it comes back too
    cv.deleteVote(vic.id, id, ev.getEvent(vic.id, id).votes[0].id);
    assert.deepEqual(restoreBackup(file, options).errors, []);
    assert.deepEqual(shape(id).map((v) => v.name).sort(), ['Saturday', 'Sunday']);
    ev.deleteEvent(vic.id, id);
    sql('DELETE FROM decks WHERE user_id = ?', vic.id);
  }
  // A file somebody made up
  const forged = json(own);
  const [v] = forged.data.tournament_events[0].votes;
  Object.assign(v, { state: 'whatever', settings: 'x', people: [{ person_id: 99999, ranks: 'x' }, null, { person_id: v.people[0].person_id, ranks: [1e9], avoids: null }], pods: { pods: [{ id: 'x', cube: 5, people: 'y' }], basis: 7, kept: 1, limits: null } });
  v.cubes.push({ id: 'x' }, null);
  const { errors } = restoreBackup(forged, { userId: vic.id });
  assert.deepEqual(errors, []);
  assert.equal(ev.getEvent(vic.id, ev.listEvents(vic.id)[0].id).votes.length, 2);
});
