/**
 * Cube votes on the organizer's side: setting one up, who plays in it, the pods while they're being made,
 * publishing them as drafts and starting those. Rules: shared/cubeVote.js. Storage: cubeVotes.js. Phones vote
 * through tournamentLiveService.js.
 *
 * Who may do what: the owner and co-organizers everything. A judge signs people up, takes them out, enters a
 * ranking somebody tells them, and starts round 1, all of which they do for drafts too. But they aren't shown who
 * ranked what, the totals or the pods before they're published.
 */
import crypto from 'crypto';
import db from '../db/connection.js';
import { MAX_DRAFTS, cleanName } from '../../shared/event.js';
import { newTournament } from '../../shared/tournament.js';
import { MAX_CHOICES, MAX_VOTERS, changePods, cleanChoice, hasRanked } from '../../shared/cubeVote.js';
import { HOST, applyOps, createTournament, dropTournament, key, note, store } from './tournamentService.js';
import { addPerson, bumpEvent } from './eventEntries.js';
import { chooseCube, setCube } from './cubeFeedService.js';
import { addPlayers, eventAccess, getEvent, time } from './eventService.js';
import { bumpVote, cleanSettings, contextOf, draftsOfVote, keepPods, newRef, refOf, setVote, undosOf, voteOf, voteRow, voteRows } from './cubeVotes.js';

const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const noteEvent = (row, actor, text) => note(row.id, actor, text, null, 'event_id');
/** What phones see changed. */
const bumpPublic = (eventId) => db.run(`UPDATE events SET live_rev = live_rev + 1 WHERE id = ?`, [eventId]);

function open(userId, eventId, id, roles = null) {
  const { row, actor } = eventAccess(userId, eventId, roles);
  const vote = voteRow(row.id, id);
  if (!vote) throw fail(404, 'That cube vote is no longer there');
  return { event: row, actor, vote };
}
const titleOf = (vote) => vote.name || 'the cube vote';

/** One vote as someone with this role sees it. */
export function shownVote(row, role) {
  const { staging, ...vote } = voteOf(row);
  const host = role !== 'judge';
  const published = row.state === 'published';
  return {
    ...vote, rev: row.rev,
    cubes: vote.cubes.map(({ deck_id: deck, ...c }) => ({ ...c, own: !!deck })),
    people: vote.people.map((p) => (host ? p : { id: p.id, playing: p.playing, ranked: hasRanked(p) })),
    ...(host && { staging, undos: undosOf(row).length }),
    ...(published && { drafts: draftsOfVote(row, staging?.pods ?? []) }),
  };
}
export const shownVotes = (eventId, role) => voteRows(eventId).map((row) => shownVote(row, role));
export const votesVersion = (eventId) => voteRows(eventId).map((v) => `v${v.id}.${v.rev}`);

// ---- Setting it up --------------------------------------------------------------------------

/** [{ cube: { id } | { deckId } | { name }, tables, seats }], stored as this vote's choices. True if they changed. */
function setCubes(event, vote, cubes, owner) {
  if (!Array.isArray(cubes) || cubes.length > MAX_CHOICES) throw fail(400, `cubes is required: a list of ${MAX_CHOICES} at most`);
  const read = () => JSON.stringify(db.all(`SELECT * FROM event_vote_cubes WHERE vote_id = ? ORDER BY position`, [vote.id]));
  const was = read();
  const chosen = new Map();
  for (const c of cubes) {
    if (!c?.cube) throw fail(400, 'Choose a cube');
    const id = chooseCube(event, c.cube, { owner });
    if (!chosen.has(id)) chosen.set(id, cleanChoice(c));
  }
  db.run(`DELETE FROM event_vote_cubes WHERE vote_id = ?`, [vote.id]);
  [...chosen].forEach(([id, { tables, seats }], i) => db.run(`INSERT INTO event_vote_cubes (vote_id, cube_id, position, tables, seats) VALUES (?, ?, ?, ?, ?)`, [vote.id, id, i, tables, seats]));
  return read() !== was;
}

/**
 * { ref, name, startsAt, cubes: see setCubes, settings: { format, timerMinutes, counts, feeds }, self: can players add
 * their own name, open: let them vote at once, everyone: sign up the whole list }. The same `ref` again is the same vote.
 */
export function addVote(userId, eventId, { ref, name, startsAt, cubes, settings, self, open: now, everyone } = {}) {
  const { row: event, actor } = eventAccess(userId, eventId, HOST);
  const mine = key(ref)?.slice(0, 40) || newRef();
  const id = db.transaction(() => {
    const known = voteRows(event.id).find((v) => v.ref === mine);
    if (known) return known.id;
    if (voteRows(event.id).length >= 30) throw fail(400, 'An event can have 30 cube votes at most');
    const slot = Number(db.run(`INSERT INTO event_slots (event_id, name, starts_at) VALUES (?, ?, ?)`, [event.id, cleanName(name, 60) || null, time(startsAt)]).lastInsertRowid);
    const made = Number(db.run(`INSERT INTO event_votes (slot_id, ref, state, self, settings) VALUES (?, ?, 'setup', ?, ?)`, [slot, mine, self === false ? 0 : 1, JSON.stringify(cleanSettings(settings))]).lastInsertRowid);
    const vote = voteRow(event.id, made);
    setCubes(event, vote, cubes ?? [], actor.role === 'owner');
    if (everyone) for (const p of db.all(`SELECT id FROM event_players WHERE event_id = ? AND gone = 0 ORDER BY id LIMIT ?`, [event.id, MAX_VOTERS])) setVote(vote, p.id, {});
    if (now) openIt(vote);
    bumpEvent(event.id);
    noteEvent(event, actor, now ? `Opened voting for ${titleOf(vote)}` : `Added ${titleOf(vote)}`);
    return made;
  });
  return { ...getEvent(userId, eventId), vote: id };
}
function needCubes(vote) {
  if (!db.get(`SELECT 1 FROM event_vote_cubes WHERE vote_id = ?`, [vote.id])) throw fail(400, 'Choose a cube first');
}
function openIt(vote) {
  needCubes(vote);
  db.run(`UPDATE event_votes SET state = 'open' WHERE id = ?`, [vote.id]);
}

/** Any of { name, startsAt, cubes, settings, self, state: 'open' | 'closed' }. Closing also suggests pods, if there are none yet. */
export function changeVote(userId, eventId, id, { name, startsAt, cubes, settings, self, state } = {}) {
  const { event, actor, vote } = open(userId, eventId, id, HOST);
  db.transaction(() => {
    const facts = () => { const v = voteRow(event.id, vote.id); return JSON.stringify([v.name, v.starts_at, v.state, v.self]); };
    const was = facts();
    if (name !== undefined) db.run(`UPDATE event_slots SET name = ? WHERE id = ?`, [cleanName(name, 60) || null, vote.slot_id]);
    if (startsAt !== undefined) db.run(`UPDATE event_slots SET starts_at = ? WHERE id = ?`, [time(startsAt), vote.slot_id]);
    if (typeof self === 'boolean') db.run(`UPDATE event_votes SET self = ? WHERE id = ?`, [self ? 1 : 0, vote.id]);
    if (settings) db.run(`UPDATE event_votes SET settings = ? WHERE id = ?`, [JSON.stringify(cleanSettings({ ...JSON.parse(vote.settings), ...settings })), vote.id]);
    let cubesChanged = false;
    if (cubes !== undefined) {
      if (vote.state === 'published') throw fail(409, 'The pods are published. Change the cube of a draft instead');
      cubesChanged = setCubes(event, vote, cubes, actor.role === 'owner');
      if (vote.state !== 'setup') needCubes(vote);
    }
    if (['open', 'closed'].includes(state) && state !== vote.state) {
      if (vote.state === 'published') throw fail(409, 'The pods are published already');
      if (state === 'open') openIt(vote);
      else {
        db.run(`UPDATE event_votes SET state = 'closed' WHERE id = ?`, [vote.id]);
        if (!vote.pods) makePods(voteRow(event.id, vote.id));
      }
      noteEvent(event, actor, `${state === 'open' ? 'Opened' : 'Closed'} voting for ${titleOf(voteRow(event.id, vote.id))}`);
    }
    bumpVote(vote.id);
    if (cubesChanged || facts() !== was) bumpPublic(event.id);
  });
  return getEvent(userId, eventId);
}
const randomSeed = () => crypto.randomInt(2 ** 32);
function makePods(row, op = { type: 'suggest' }) {
  const vote = voteOf(row);
  keepPods(row, changePods(vote.staging, op, contextOf(vote), { seed: randomSeed() }));
}

/** The drafts it made stay. */
export function deleteVote(userId, eventId, id) {
  const { event, actor, vote } = open(userId, eventId, id, HOST);
  db.transaction(() => {
    db.run(`DELETE FROM event_votes WHERE id = ?`, [vote.id]);
    db.run(`DELETE FROM event_slots WHERE id = ? AND NOT EXISTS (SELECT 1 FROM tournaments WHERE slot_id = event_slots.id)`, [vote.slot_id]);
    bumpEvent(event.id);
    noteEvent(event, actor, `Deleted ${titleOf(vote)}`);
  });
  return getEvent(userId, eventId);
}

// ---- Who plays ------------------------------------------------------------------------------

/** Is there room for these people as well? */
function mayAdd(vote, people) {
  const on = new Set(db.all(`SELECT person_id FROM event_vote_people WHERE vote_id = ? AND playing = 1`, [vote.id]).map((p) => p.person_id));
  for (const p of people) on.add(p);
  if (on.size > MAX_VOTERS) throw fail(400, `${MAX_VOTERS} players can sign up at most`);
}
/** Sign up people from the event's list by id, and by name: someone new goes on the event's list too. */
export function signUp(userId, eventId, id, { people, names } = {}) {
  const { event, vote } = open(userId, eventId, id);
  const known = new Map(db.all(`SELECT id, name, gone FROM event_players WHERE event_id = ?`, [event.id]).map((p) => [p.id, p]));
  const typed = (Array.isArray(names) ? names.slice(0, 500) : []).map((n) => cleanName(n)).filter(Boolean);
  db.transaction(() => {
    if (typed.length) addPlayers(userId, eventId, { names: typed });
    const byName = typed.length ? db.all(`SELECT id, name FROM event_players WHERE event_id = ?`, [event.id]).filter((p) => typed.some((n) => n.toLowerCase() === p.name.toLowerCase())).map((p) => p.id) : [];
    const list = [...new Set([...(Array.isArray(people) ? people : []).map(Number).filter((p) => known.has(p)), ...byName])];
    mayAdd(vote, list);
    for (const p of list) {
      if (known.get(p)?.gone) {
        db.run(`UPDATE event_players SET gone = 0 WHERE id = ?`, [p]);
        bumpEvent(event.id);
      }
      setVote(vote, p, { playing: true });
    }
  });
  return getEvent(userId, eventId);
}

/**
 * For someone without a phone, or to put something right: any of { playing, ranks, avoids }. Also after voting
 * closed. Once the pods are published, not playing takes them out of their draft, if it hasn't started.
 */
export function changeVoter(userId, eventId, id, personId, { playing, ranks, avoids } = {}) {
  const { event, actor, vote } = open(userId, eventId, id);
  const person = db.get(`SELECT id, name FROM event_players WHERE event_id = ? AND id = ?`, [event.id, Number(personId) || 0]);
  if (!person) throw fail(404, 'That player is no longer on the list');
  db.transaction(() => {
    if (playing !== false) mayAdd(vote, [person.id]);
    if (playing === false && vote.state === 'published') {
      const at = podDraft(vote, person.id);
      if (at) takeSeat(at, person, actor);
    }
    const ranked = ranks !== undefined || avoids !== undefined;
    const changed = setVote(vote, person.id, { playing: typeof playing === 'boolean' ? playing : ranked ? true : undefined, ranks, avoids });
    // That it was done, and not what it says: a judge can read this
    if (changed && ranked) noteEvent(event, actor, `Entered the cube ranking of ${person.name}`);
  });
  return getEvent(userId, eventId);
}

// ---- The pods, before anyone sees them ------------------------------------------------------

/** One change (shared/cubeVote.js, changePods, or { type: 'undo' }), made to the pods as they were at `rev`. */
export function changeStaging(userId, eventId, id, { rev, ...op } = {}) {
  const { event, vote } = open(userId, eventId, id, HOST);
  if (vote.state !== 'closed') throw fail(409, vote.state === 'published' ? 'The pods are published already' : 'Close voting first');
  if (Number(rev) !== vote.pods_rev) throw fail(409, 'The pods were changed on another device. Look again before you go on');
  db.transaction(() => {
    if (op.type === 'undo') {
      const before = undosOf(vote);
      if (!before.length) throw fail(409, "There's nothing to undo");
      keepPods(vote, before.pop(), { undo: before });
      return;
    }
    try {
      makePods(vote, op);
    } catch (error) {
      throw error.constructor === Error && !error.statusCode ? fail(409, error.message) : error;
    }
  });
  return getEvent(userId, event.id);
}

/**
 * Make a draft of every pod, and let everybody see them. `rev`: the pods as the organizer saw them. Pressed twice, by
 * one person or two, it happens once. Someone who isn't playing any more is left out.
 */
export function publishPods(userId, eventId, id, { rev } = {}) {
  const { event, actor, vote } = open(userId, eventId, id, HOST);
  db.transaction(() => {
    if (vote.state === 'published') {
      if (Number(rev) === vote.pods_rev - 1) return;
      throw fail(409, 'The pods are published already');
    }
    if (vote.state !== 'closed') throw fail(409, 'Close voting first');
    if (Number(rev) !== vote.pods_rev) throw fail(409, 'The pods were changed on another device. Look again before you go on');
    const { staging, settings, people } = voteOf(vote);
    const here = new Set(people.filter((p) => p.playing).map((p) => p.id));
    const names = new Map(db.all(`SELECT id, name FROM event_players WHERE event_id = ?`, [event.id]).map((p) => [p.id, p.name]));
    const pods = (staging?.pods ?? []).map((p) => ({ ...p, people: p.people.filter((x) => here.has(x)) })).filter((p) => p.people.length);
    if (!pods.length) throw fail(409, 'There are no pods to publish');
    const alone = pods.findIndex((p) => p.people.length < 2);
    if (alone >= 0) throw fail(409, `${names.get(pods[alone].people[0])} is alone in a pod. Move them first`);
    if (db.get(`SELECT COUNT(*) AS n FROM tournaments WHERE event_id = ?`, [event.id]).n + pods.length > MAX_DRAFTS) throw fail(400, `An event can have ${MAX_DRAFTS} drafts at most`);
    pods.forEach((pod, i) => {
      const data = newTournament({ name: vote.name ? `${vote.name}, pod ${i + 1}` : `Pod ${i + 1}`, format: settings.format, timerMinutes: settings.timerMinutes, players: pod.people.map((p) => names.get(p)) });
      const draft = createTournament(event.user_id, { ref: refOf(vote, pod.id), data });
      if (draft.event) return;
      db.run(`UPDATE tournaments SET event_id = ?, slot_id = ?, counts = ?, feeds = ? WHERE id = ?`, [event.id, vote.slot_id, settings.counts ? 1 : 0, settings.feeds ? 1 : 0, draft.id]);
      store(draft.id, draft.data);
      setCube(draft.id, { id: pod.cube }, { owner: true });
    });
    db.run(`UPDATE event_votes SET state = 'published' WHERE id = ?`, [vote.id]);
    keepPods({ ...vote, pods: null }, { ...staging, pods }, { undo: [] });
    bumpEvent(event.id);
    noteEvent(event, actor, `Published ${pods.length} ${pods.length === 1 ? 'pod' : 'pods'} for ${titleOf(vote)}`);
  });
  return getEvent(userId, eventId);
}

/** Take the drafts back and go on changing the pods. Only while none has started. Moves made since are kept. */
export function unpublishPods(userId, eventId, id) {
  const { event, actor, vote } = open(userId, eventId, id, HOST);
  if (vote.state !== 'published') throw fail(409, "The pods aren't published");
  db.transaction(() => {
    const { staging } = voteOf(vote);
    const drafts = draftsOfVote(vote, staging.pods);
    const started = drafts.find((d) => d.phase !== 'setup');
    if (started) throw fail(409, `Pod ${staging.pods.findIndex((p) => p.id === started.pod) + 1} has started, so the pods can't be taken back`);
    const pods = staging.pods.map((pod) => {
      const draft = drafts.find((d) => d.pod === pod.id);
      if (!draft) return { ...pod, people: [] };
      const row = db.get(`SELECT * FROM tournaments WHERE id = ?`, [draft.id]);
      const who = new Map(db.all(`SELECT player_id, person_id FROM event_entries WHERE tournament_id = ?`, [draft.id]).map((e) => [e.player_id, e.person_id]));
      const people = JSON.parse(row.data).players.map((p) => who.get(p.id)).filter(Boolean);
      dropTournament(row);
      return { ...pod, people };
    }).filter((p) => p.people.length);
    db.run(`UPDATE event_votes SET state = 'closed' WHERE id = ?`, [vote.id]);
    keepPods({ ...vote, pods: null }, { ...staging, pods }, { undo: [] });
    bumpEvent(event.id);
    noteEvent(event, actor, `Took the pods for ${titleOf(vote)} back`);
  });
  return getEvent(userId, eventId);
}

// ---- Once they're published -----------------------------------------------------------------

const podsOf = (vote) => draftsOfVote(vote, voteOf(vote).staging?.pods ?? []);
/** The pod's draft this person is in: { id, phase, no, player }, or null. */
function podDraft(vote, person) {
  const drafts = podsOf(vote);
  const at = db.get(`SELECT tournament_id AS id, player_id AS player FROM event_entries WHERE person_id = ? AND tournament_id IN (${drafts.map(() => '?').join(',') || 'NULL'})`, [person, ...drafts.map((d) => d.id)]);
  return at ? { ...drafts.find((d) => d.id === at.id), player: at.player } : null;
}
const nameOf = (draftId) => db.get(`SELECT data ->> 'name' AS name FROM tournaments WHERE id = ?`, [draftId])?.name || 'That draft';
function change(draftId, op, actor) {
  const [{ error }] = applyOps(draftId, [op], actor);
  if (error) throw fail(409, error);
}
function takeSeat(at, person, actor) {
  if (at.phase !== 'setup') throw fail(409, `${nameOf(at.id)} has started. Open it to drop ${person.name}`);
  change(at.id, { type: 'remove', player: at.player }, actor);
}
/** Move someone who is signed up to another pod's draft, `to`, or with null just out of theirs. Until those start. */
export function moveSeat(userId, eventId, id, { person: who, to = null } = {}) {
  const { event, actor, vote } = open(userId, eventId, id, HOST);
  if (vote.state !== 'published') throw fail(409, "The pods aren't published yet");
  const person = db.get(`SELECT p.id, p.name FROM event_players p JOIN event_vote_people v ON v.person_id = p.id AND v.vote_id = ? AND v.playing = 1 WHERE p.event_id = ? AND p.id = ?`, [vote.id, event.id, Number(who) || 0]);
  if (!person) throw fail(404, "That player isn't signed up any more");
  const next = to == null ? null : podsOf(vote).find((d) => d.id === Number(to));
  if (to != null && !next) throw fail(404, "That pod isn't there any more");
  db.transaction(() => {
    const at = podDraft(vote, person.id);
    if (at?.id === next?.id) return;
    if (next && next.phase !== 'setup') throw fail(409, `${nameOf(next.id)} has started. Open it to add ${person.name} as a late player`);
    if (at) takeSeat(at, person, actor);
    if (next) change(next.id, { type: 'add', players: [{ id: 1000 + crypto.randomInt(1e9), name: person.name }] }, actor);
    bumpVote(vote.id);
  });
  return getEvent(userId, eventId);
}

/** Start round 1 in all its drafts that haven't started, or in `drafts` of them: { failed: [{ name, error }] } beside the event. */
export function startPods(userId, eventId, id, { drafts, day } = {}) {
  const { actor, vote } = open(userId, eventId, id);
  if (vote.state !== 'published') throw fail(409, 'Publish the pods first');
  const failed = [];
  db.transaction(() => {
    for (const d of podsOf(vote)) {
      if (d.phase !== 'setup' || (Array.isArray(drafts) && !drafts.includes(d.id))) continue;
      const [{ error }] = applyOps(d.id, [{ type: 'round', round: 1, seed: randomSeed(), day: typeof day === 'string' ? day : undefined }], actor);
      if (error) failed.push({ name: nameOf(d.id), error });
    }
    bumpVote(vote.id);
  });
  return { ...getEvent(userId, eventId), failed };
}

// ---- Phones ---------------------------------------------------------------------------------

/** What somebody picked on their phone: { op, playing, ranks, avoids }. A resend changes nothing. */
export function voteFromPhone(eventId, id, person, { op, playing, ranks, avoids } = {}) {
  const vote = voteRow(eventId, id);
  if (!vote || vote.state === 'setup') throw fail(409, 'That vote is no longer there');
  const opId = key(op);
  if (!opId) throw fail(400, 'op is required');
  const was = db.get(`SELECT op FROM event_vote_people WHERE vote_id = ? AND person_id = ?`, [vote.id, person]);
  if (was?.op === opId) return;
  if (vote.state !== 'open') throw fail(409, "Voting has closed, so that wasn't saved. Tell the organizer if something has to change");
  if (db.get(`SELECT gone FROM event_players WHERE id = ?`, [person]).gone) throw fail(409, 'The organizer marked you as gone home. Tell them you are back');
  if (playing !== false) mayAdd(vote, [person]);
  setVote(vote, person, { playing: playing !== false, ranks, avoids }, opId);
}

/** Somebody who isn't on the list puts their own name on it, while there is a vote that lets them. Returns their id. */
export function addOwnName(eventId, name) {
  const wanted = cleanName(name);
  if (!wanted) throw fail(400, 'Type your name');
  if (!voteRows(eventId).some((v) => v.state === 'open' && v.self)) throw fail(403, "Only the organizer can add players. Ask them to put you on the list");
  const same = db.all(`SELECT name FROM event_players WHERE event_id = ?`, [eventId]).find((p) => p.name.toLowerCase() === wanted.toLowerCase());
  if (same) throw fail(409, `${same.name} is on the list already. If that's you, pick it. If not, add a letter to your name`);
  const id = addPerson(eventId, wanted);
  note(eventId, { role: 'player', name: wanted }, 'Put their own name on the list', null, 'event_id');
  bumpEvent(eventId);
  return id;
}
