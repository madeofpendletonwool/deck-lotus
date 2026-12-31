/**
 * Reading and keeping the cube votes of an event, for the organizer's side (cubeVoteService.js), the public page
 * (tournamentLiveService.js) and the event itself. Nothing here decides who may do what. The rules are in
 * shared/cubeVote.js.
 */
import crypto from 'crypto';
import db from '../db/connection.js';
import { cleanChoice, cleanRanking, cleanStaging, hasRanked } from '../../shared/cubeVote.js';

const parse = (text, fallback) => {
  try {
    return JSON.parse(text) ?? fallback;
  } catch {
    return fallback;
  }
};
const FORMATS = ['swiss', 'single'];
/** What the drafts made from a vote get. */
export const cleanSettings = (s) => ({
  format: FORMATS.includes(s?.format) ? s.format : 'swiss',
  timerMinutes: Math.min(600, Math.max(1, Math.round(Number(s?.timerMinutes)) || 50)),
  counts: s?.counts !== false, feeds: s?.feeds !== false,
});

const VOTES = `SELECT v.*, s.event_id, s.name, s.starts_at, e.user_id FROM event_votes v JOIN event_slots s ON s.id = v.slot_id JOIN events e ON e.id = s.event_id`;
export const voteRow = (eventId, id) => db.get(`${VOTES} WHERE s.event_id = ? AND v.id = ?`, [eventId, Number(id) || 0]);
export const voteRows = (eventId) => db.all(`${VOTES} WHERE s.event_id = ? ORDER BY s.starts_at IS NULL, s.starts_at, v.id`, [eventId]);

export const cubesOf = (voteId) => db.all(`SELECT c.id, c.name, c.deck_id, v.tables, v.seats FROM event_vote_cubes v JOIN tournament_cubes c ON c.id = v.cube_id WHERE v.vote_id = ? ORDER BY v.position, c.id`, [voteId]);
const rankingOf = (row, cubes) => cleanRanking({ ranks: parse(row.ranks, []), avoids: parse(row.avoids, []) }, cubes);

/** Everybody who signed up, in that order: [{ id, playing, ranks, avoids }]. Someone who went home isn't playing. */
export function peopleOf(voteId, cubes) {
  return db.all(`SELECT v.person_id AS id, v.playing AND NOT p.gone AS playing, v.ranks, v.avoids FROM event_vote_people v JOIN event_players p ON p.id = v.person_id WHERE v.vote_id = ? ORDER BY v.id`, [voteId])
    .map((p) => ({ id: p.id, playing: !!p.playing, ...rankingOf(p, cubes) }));
}

/** All there is to a vote, as shared/cubeVote.js has it. */
export function voteOf(row) {
  const cubes = cubesOf(row.id);
  const known = cubes.map((c) => c.id);
  const people = peopleOf(row.id, known);
  const everyone = db.all(`SELECT id FROM event_players WHERE event_id = ?`, [row.event_id]).map((p) => p.id);
  return {
    id: row.id, name: row.name ?? '', startsAt: row.starts_at, state: row.state, self: !!row.self, settings: cleanSettings(parse(row.settings, {})),
    cubes, people, staging: row.pods && cleanStaging(parse(row.pods, null), { cubes: known, people: everyone }), podsRev: row.pods_rev,
  };
}
export const contextOf = (vote) => ({ cubes: vote.cubes, people: vote.people.filter((p) => p.playing) });

export const refOf = (row, pod) => `v-${row.ref}-${pod}`;
/** The drafts a published vote made that are still in the event: [{ id, pod, phase }], in the order of the pods. */
export function draftsOfVote(row, pods) {
  const drafts = new Map(db.all(`SELECT id, ref, data ->> 'phase' AS phase FROM tournaments WHERE event_id = ? AND ref LIKE ?`, [row.event_id, `v-${row.ref}-%`]).map((t) => [t.ref, t]));
  return pods.map((p) => ({ pod: p.id, ...drafts.get(refOf(row, p.id)) })).filter((d) => d.id).map(({ id, pod, phase }) => ({ id, pod, phase }));
}

export const bumpVote = (id, pods = false) => db.run(`UPDATE event_votes SET rev = rev + 1${pods ? ', pods_rev = pods_rev + 1' : ''} WHERE id = ?`, [id]);

/** What someone wants to play: any of { playing, ranks, avoids }. True if that changed something. */
export function setVote(row, person, { playing, ranks, avoids }, op = null) {
  const known = cubesOf(row.id).map((c) => c.id);
  const was = db.get(`SELECT * FROM event_vote_people WHERE vote_id = ? AND person_id = ?`, [row.id, person]);
  const old = was ? rankingOf(was, known) : { ranks: [], avoids: [] };
  const next = ranks === undefined && avoids === undefined ? old : cleanRanking({ ranks, avoids }, known);
  const on = typeof playing === 'boolean' ? playing : was ? !!was.playing : true;
  if (!was) db.run(`INSERT INTO event_vote_people (vote_id, person_id, playing, ranks, avoids, op) VALUES (?, ?, ?, ?, ?, ?)`, [row.id, person, on ? 1 : 0, JSON.stringify(next.ranks), JSON.stringify(next.avoids), op]);
  // Somebody who comes back signs up again, behind those who were there
  else if (on && !was.playing) db.run(`UPDATE event_vote_people SET id = (SELECT MAX(id) + 1 FROM event_vote_people), playing = 1, ranks = ?, avoids = ?, op = COALESCE(?, op) WHERE id = ?`, [JSON.stringify(next.ranks), JSON.stringify(next.avoids), op, was.id]);
  else db.run(`UPDATE event_vote_people SET playing = ?, ranks = ?, avoids = ?, op = COALESCE(?, op) WHERE id = ?`, [on ? 1 : 0, JSON.stringify(next.ranks), JSON.stringify(next.avoids), op, was.id]);
  const changed = !was || on !== !!was.playing || JSON.stringify(old) !== JSON.stringify(next);
  if (changed) bumpVote(row.id);
  return changed;
}

/** Keep `staging`. The one before it can be brought back, unless `forget`. */
const UNDOS = 20;
export function keepPods(row, staging, { undo = null } = {}) {
  const before = undo ?? [...parse(row.undo, []), ...(row.pods ? [parse(row.pods, null)] : [])].slice(-UNDOS);
  db.run(`UPDATE event_votes SET pods = ?, undo = ? WHERE id = ?`, [staging && JSON.stringify(staging), JSON.stringify(before), row.id]);
  bumpVote(row.id, true);
}
export const undosOf = (row) => parse(row.undo, []);

// ---- When the event's list of players changes -----------------------------------------------

/** Replace a person in all pods, or take them out of them (`to` null). */
function inPods(eventId, from, to) {
  const swap = (staging) => {
    if (!staging) return staging;
    const there = to != null && staging.pods?.some((p) => p.people.includes(to));
    const list = (l) => (l ?? []).flatMap((x) => (x !== from ? [x] : to != null && !there ? [to] : []));
    const { [from]: basis, ...people } = staging.basis?.people ?? {};
    return {
      ...staging, pods: staging.pods.map((p) => ({ ...p, people: list(p.people) })), kept: list(staging.kept),
      basis: { ...staging.basis, people: basis !== undefined && to != null && !Object.hasOwn(people, to) ? { ...people, [to]: basis } : people },
    };
  };
  for (const row of voteRows(eventId)) {
    if (!row.pods) continue;
    const next = JSON.stringify(swap(parse(row.pods, null)));
    if (next === row.pods) continue;
    db.run(`UPDATE event_votes SET pods = ?, undo = ? WHERE id = ?`, [next, JSON.stringify(parse(row.undo, []).map(swap)), row.id]);
    bumpVote(row.id, true);
  }
}
export const forgetVotes = (eventId, person) => {
  inPods(eventId, person, null);
  db.run(`DELETE FROM event_vote_people WHERE person_id = ?`, [person]);
};

/** Two entries on the list were one person: `into` gets the place, and the ranking unless they have their own. */
export function mergeVotes(eventId, from, into) {
  for (const row of voteRows(eventId)) {
    const at = (id) => db.get(`SELECT * FROM event_vote_people WHERE vote_id = ? AND person_id = ?`, [row.id, id]);
    const [theirs, own] = [at(from), at(into)];
    if (!theirs) continue;
    if (!own) db.run(`UPDATE event_vote_people SET person_id = ? WHERE id = ?`, [into, theirs.id]);
    else {
      const known = cubesOf(row.id).map((c) => c.id);
      const ranking = [own, theirs].map((x) => rankingOf(x, known)).find(hasRanked);
      setVote(row, into, { playing: !!(own.playing || theirs.playing), ...ranking });
      db.run(`DELETE FROM event_vote_people WHERE id = ?`, [theirs.id]);
    }
    bumpVote(row.id);
  }
  inPods(eventId, from, into);
}
/** Is each of them in another pod of the same vote? Its name, or null. */
export function votedApart(eventId, a, b) {
  for (const row of voteRows(eventId)) {
    if (row.state !== 'published') continue;
    const drafts = draftsOfVote(row, parse(row.pods, null)?.pods ?? []).map((d) => d.id);
    const count = db.get(`SELECT COUNT(DISTINCT person_id) AS n FROM event_entries WHERE person_id IN (?, ?) AND tournament_id IN (${drafts.map(() => '?').join(',') || 'NULL'})`, [a, b, ...drafts]).n;
    if (count > 1) return row.name || 'the cube vote';
  }
  return null;
}

// ---- The public page ------------------------------------------------------------------------

/** Can phones pick a name here, whether or not players report results? */
export const hasVotes = (eventId) => !!db.get(`SELECT 1 FROM event_votes v JOIN event_slots s ON s.id = v.slot_id WHERE s.event_id = ? AND v.state <> 'setup'`, [eventId]);

/**
 * What a phone gets to see of the votes: the choices, and once the pods are published which drafts they are.
 * Nothing about what others ranked or avoid, not even added up: with few voters, a total gives somebody away, and
 * while voting is on it would have people vote by what others did. Nor that there are pods before they're out.
 */
export function publicVotes(eventId) {
  return voteRows(eventId).filter((v) => v.state !== 'setup').map((row) => {
    const drafts = row.state === 'published' ? draftsOfVote(row, parse(row.pods, null)?.pods ?? []) : [];
    return {
      id: row.id, name: row.name ?? '', startsAt: row.starts_at, state: row.state, ...(row.state === 'open' && { self: !!row.self }),
      ...(row.state === 'published' ? { pods: drafts.map((d) => d.id), waiting: drafts.some((d) => d.phase === 'setup') } : { cubes: cubesOf(row.id).map((c) => ({ id: c.id, name: c.name })) }),
    };
  });
}
/** This phone's own: { [vote id]: { playing, ranks, avoids } }. */
export function ownVotes(eventId, person) {
  const mine = db.all(`SELECT p.vote_id, p.playing, p.ranks, p.avoids FROM event_vote_people p JOIN event_votes v ON v.id = p.vote_id JOIN event_slots s ON s.id = v.slot_id
    WHERE p.person_id = ? AND s.event_id = ? AND v.state <> 'setup'`, [person, eventId]);
  return Object.fromEntries(mine.map((v) => [v.vote_id, { playing: !!v.playing, ...rankingOf(v, db.all(`SELECT cube_id FROM event_vote_cubes WHERE vote_id = ?`, [v.vote_id]).map((c) => c.cube_id)) }]));
}

// ---- Backup ---------------------------------------------------------------------------------

export function votesForBackup(eventId) {
  return voteRows(eventId).map((row) => ({
    ref: row.ref, name: row.name, starts_at: row.starts_at, state: row.state, self: row.self, settings: parse(row.settings, {}), created_at: row.created_at,
    cubes: cubesOf(row.id).map(({ id, name, deck_id, tables, seats }) => ({ id, name, deck_id, tables, seats })),
    people: db.all(`SELECT person_id, playing, ranks, avoids FROM event_vote_people WHERE vote_id = ? ORDER BY id`, [row.id]).map((p) => ({ ...p, ranks: parse(p.ranks, []), avoids: parse(p.avoids, []) })),
    pods: parse(row.pods, null),
  }));
}

const key = (v) => (/^[\w-]{1,40}$/.test(String(v ?? '')) ? String(v) : null);
/**
 * Brings back the votes that aren't in the event any more. `person(id)` and `cube(name, deck)` turn what is in the
 * backup into what is here now. Whatever the file says goes through the same rules as what people send.
 */
export function restoreVotes(event, votes, { person, cube, deckIdMap, time, clean }) {
  for (const v of Array.isArray(votes) ? votes : []) {
    if (!key(v?.ref) || voteRows(event.id).some((x) => x.ref === v.ref)) continue;
    const state = ['setup', 'open', 'closed', 'published'].includes(v.state) ? v.state : 'closed';
    const slot = Number(db.run(`INSERT INTO event_slots (event_id, name, starts_at) VALUES (?, ?, ?)`, [event.id, clean(v.name, 60) || null, time(v.starts_at)]).lastInsertRowid);
    const id = Number(db.run(`INSERT INTO event_votes (slot_id, ref, state, self, settings, created_at) VALUES (?, ?, ?, ?, ?, COALESCE(?, datetime('now')))`,
      [slot, v.ref, state, v.self === 0 ? 0 : 1, JSON.stringify(cleanSettings(v.settings)), typeof v.created_at === 'string' ? v.created_at : null]).lastInsertRowid);
    const [cubes, people] = [new Map(), new Map()];
    for (const [i, c] of (Array.isArray(v.cubes) ? v.cubes.slice(0, 60) : []).entries()) {
      const now = cube(c?.name, deckIdMap.get(c?.deck_id) ?? null);
      const { tables, seats } = cleanChoice(c);
      db.run(`INSERT OR IGNORE INTO event_vote_cubes (vote_id, cube_id, position, tables, seats) VALUES (?, ?, ?, ?, ?)`, [id, now, i, tables, seats]);
      cubes.set(c?.id, now);
    }
    const here = [...new Set(cubes.values())];
    const list = (l, map) => (Array.isArray(l) ? l : []).map((x) => map.get(x)).filter((x) => x != null);
    for (const p of Array.isArray(v.people) ? v.people : []) {
      const now = person(p?.person_id)?.id;
      if (now == null) continue;
      people.set(p.person_id, now);
      const { ranks, avoids } = cleanRanking({ ranks: list(p.ranks, cubes), avoids: list(p.avoids, cubes) }, here);
      db.run(`INSERT OR IGNORE INTO event_vote_people (vote_id, person_id, playing, ranks, avoids) VALUES (?, ?, ?, ?, ?)`, [id, now, p.playing === 0 ? 0 : 1, JSON.stringify(ranks), JSON.stringify(avoids)]);
    }
    if (!v.pods || typeof v.pods !== 'object') continue;
    const s = v.pods;
    // What it was made from is written with the old ids
    const basis = Object.entries(s.basis?.people ?? {}).filter(([p]) => people.has(Number(p))).map(([p, k]) => {
      const [ranks, avoids] = String(k).split('/').map((x) => list(String(x).split(',').filter(Boolean).map(Number), cubes));
      return [people.get(Number(p)), `${(ranks ?? []).join()}/${(avoids ?? []).sort((a, b) => a - b).join()}`];
    });
    const choices = String(s.basis?.cubes ?? '').split(',').filter(Boolean).map((x) => x.split(':').map(Number)).map(([c, ...rest]) => [cubes.get(c) ?? 0, ...rest].join(':')).sort().join();
    const staging = cleanStaging({
      ...s, pods: (Array.isArray(s.pods) ? s.pods : []).map((p) => ({ ...p, cube: cubes.get(p?.cube), people: list(p?.people, people) })), kept: list(s.kept, people),
      limits: Object.fromEntries(Object.entries(s.limits ?? {}).map(([c, n]) => [cubes.get(Number(c)), n])), basis: { people: Object.fromEntries(basis), cubes: choices },
    }, { cubes: here, people: [...people.values()] });
    db.run(`UPDATE event_votes SET pods = ? WHERE id = ?`, [JSON.stringify(staging), id]);
  }
}
/** The slot of the vote that has this ref in an event, or null. */
export const slotOfVote = (eventId, ref) => voteRows(eventId).find((v) => v.ref === ref)?.slot_id ?? null;
export const newRef = () => crypto.randomBytes(9).toString('base64url');
