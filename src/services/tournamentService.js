/**
 * Storing standalone tournaments. The rules (pairings, standings, clock) are in shared/tournament.js.
 * Changes arrive as small operations (applyOps). Saving a whole tournament still works, for scripts and
 * for pages opened before operations existed. The public page is in tournamentLiveService.js.
 *
 * A tournament can be a draft in an event (eventService.js). It works the same, but the event's helpers have
 * their role in it, and its players are on the event's list (eventEntries.js).
 */
import crypto from 'crypto';
import db from '../db/connection.js';
import { cleanTournament, inBracket, progress, roundName, sameScore, scoreOf, winnerOf } from '../../shared/tournament.js';
import { HOST, applyOp } from '../../shared/tournamentOps.js';
import { isTeam, teamSummary } from '../../shared/teams.js';
import { describeChange } from '../../shared/tournamentLog.js';
import { keepHistory } from './tournamentHistoryService.js';
import { checkNames, syncEntries } from './eventEntries.js';
import { feedCube, letGo, setCube } from './cubeFeedService.js';

const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });
export const key = (v) => (/^[\w-]{1,64}$/.test(String(v ?? '')) ? String(v) : null);

export const full = (row, role) => ({
  id: row.id, rev: row.rev, created_at: row.created_at, updated_at: row.updated_at, data: cleanTournament(JSON.parse(row.data)),
  shared: !!row.share_token, reporting: !!row.reporting, role,
  event: row.event_id ? { id: row.event_id, name: row.event_name } : null,
  // `own`: one of the owner's own cubes, whose Events its results can go to. Which deck that is, only they are told
  cube: row.cube_id ? { id: row.cube_id, name: row.cube_name, own: !!row.cube_deck, feeds: !!row.feeds, recorded: row.cube_event_id != null, ...(role === 'owner' && row.cube_deck && { deck: row.cube_deck }) } : null,
  now: Date.now(), // the round clock runs on the server's time, not each device's
});

/**
 * Tournaments a user owns or helps with, with their `role` and the owner's name. Someone can help with an
 * event, or with one draft of it: the role that may do more counts. Being linked to a player isn't access.
 */
export const MINE = `SELECT t.*, o.username AS owner, e.name AS event_name, s.starts_at, c.name AS cube_name, c.deck_id AS cube_deck, q.id IS NOT NULL OR (t.user_id = $user AND t.event_id IS NOT NULL) AS in_event,
  CASE WHEN t.user_id = $user THEN 'owner' WHEN p.role = 'co' OR q.role = 'co' THEN 'co' ELSE 'judge' END AS role
  FROM tournaments t JOIN users o ON o.id = t.user_id
  LEFT JOIN events e ON e.id = t.event_id
  LEFT JOIN event_slots s ON s.id = t.slot_id
  LEFT JOIN tournament_cubes c ON c.id = t.cube_id
  LEFT JOIN tournament_people p ON p.tournament_id = t.id AND p.user_id = $user AND p.state = 'on' AND p.role IN ('co', 'judge')
  LEFT JOIN tournament_people q ON q.event_id = t.event_id AND q.user_id = $user AND q.state = 'on' AND q.role IN ('co', 'judge')
  WHERE (t.user_id = $user OR p.id IS NOT NULL OR q.id IS NOT NULL)`;

/**
 * The tournament and who this user is in it. The one place that decides who may open or change it.
 * `roles`: who may do what's being asked; anyone else in the tournament gets a 403.
 */
export function accessTo(userId, id, roles = null) {
  const row = db.get(`${MINE} AND t.id = $id`, { user: userId, id: Number.isInteger(id) ? id : 0 });
  if (!row) throw fail(404, 'Tournament not found');
  if (roles && !roles.includes(row.role)) throw fail(403, `Only the ${roles.length > 1 ? 'organizer' : 'owner of this tournament'} can do that`);
  const name = db.get(`SELECT username FROM users WHERE id = ?`, [userId]).username;
  return { row, actor: { role: row.role, userId, name } };
}
export const OWNER = ['owner'];
export { HOST };
const read = (userId, id) => {
  const { row, actor } = accessTo(userId, id);
  return full(row, actor.role);
};

// ---- Activity -------------------------------------------------------------------------------

const LOG_LINES = 1000; // per tournament
const LOG_REPEATS = 8; // by one player in one round, so a phone can't push everything else out

/** Note that `actor` did something: { name, role }. `of`: 'event_id' when it's about an event. */
export function note(id, actor, text, round = null, of = 'tournament_id') {
  if (actor.role === 'player') {
    const own = db.all(`SELECT id FROM tournament_log WHERE ${of} = ? AND role = 'player' AND who = ? AND round IS ? ORDER BY id DESC`, [id, actor.name, round]);
    if (own.length >= LOG_REPEATS) db.run(`DELETE FROM tournament_log WHERE id = ?`, [own[0].id]);
  }
  db.run(`INSERT INTO tournament_log (${of}, at, who, role, round, text) VALUES (?, ?, ?, ?, ?, ?)`, [id, Date.now(), actor.name, actor.role, round, text.slice(0, 300)]);
  db.run(`DELETE FROM tournament_log WHERE ${of} = ? AND id <= (SELECT id FROM tournament_log WHERE ${of} = ? ORDER BY id DESC LIMIT 1 OFFSET ?)`, [id, id, LOG_LINES]);
}

/** Newest first, a page at a time: { lines: [{ id, at, who, role, text }], more }. `before`: the last id seen. */
export function activityOf(userId, id, before = null) {
  const { row } = accessTo(userId, id);
  const lines = db.all(`SELECT id, at, who, role, text FROM tournament_log WHERE tournament_id = ? AND id < ? ORDER BY id DESC LIMIT 51`,
    [row.id, Number(before) > 0 ? Number(before) : Number.MAX_SAFE_INTEGER]);
  return { lines: lines.slice(0, 50), more: lines.length > 50 };
}

// ---- Changing -------------------------------------------------------------------------------

/**
 * Store `data`, and what follows from it: phones and accounts of players who aren't in it are let go, the
 * event's list and the cube's Events are brought up to date. `writer` is for whole saves, and `day` the
 * organizer's date.
 */
export function store(id, data, { writer = null, day = null } = {}) {
  const row = db.get(`SELECT id, event_id FROM tournaments WHERE id = ?`, [id]);
  const json = JSON.stringify(row.event_id ? syncEntries(row, data, store) : data);
  db.run(`UPDATE tournaments SET data = ?, rev = rev + 1, writer = ?, updated_at = datetime('now') WHERE id = ?`, [json, writer, id]);
  const gone = `tournament_id = ? AND player_id NOT IN (SELECT value ->> 'id' FROM json_each(?, '$.players'))`;
  db.run(`DELETE FROM tournament_seats WHERE ${gone}`, [id, json]);
  db.run(`DELETE FROM tournament_people WHERE role = 'player' AND ${gone}`, [id, json]);
  feedCube(id, day);
}

/**
 * Apply operations (shared/tournamentOps.js) to the tournament as it is now, all in one transaction.
 * One that was applied before is skipped, and one that no longer makes sense is refused without
 * stopping the rest. Returns [{ id, error }] in the order sent.
 */
export function applyOps(id, ops, actor) {
  if (!Array.isArray(ops) || !ops.length || ops.length > 200) throw fail(400, 'ops is required: a list of 1 to 200 operations');
  // Everyone makes up their own ids: they can't collide with anyone else's
  const prefix = actor.role === 'player' ? `p${actor.player}:` : actor.role === 'owner' ? '' : `u${actor.userId}:`;
  return db.transaction(() => {
    const row = db.get(`SELECT id, data, event_id FROM tournaments WHERE id = ?`, [id]);
    const before = row.data;
    let data = cleanTournament(JSON.parse(before));
    const results = ops.map((op) => {
      const opId = prefix + (key(op?.id) || crypto.randomUUID());
      const done = db.get(`SELECT error FROM tournament_ops WHERE tournament_id = ? AND op_id = ?`, [id, opId]);
      if (done) return { id: op.id, error: done.error };
      let error = null;
      try {
        const next = applyOp(data, op, actor);
        if (row.event_id) checkNames(row, data, next);
        if (JSON.stringify(next) !== JSON.stringify(data)) {
          const text = describeChange(data, next, op, actor);
          const who = actor.role === 'player' ? data.players.find((p) => p.id === actor.player).name : actor.name;
          if (text) note(id, { ...actor, name: who }, text, Number.isInteger(Number(op.round)) ? Number(op.round) : null);
        }
        data = next;
      } catch (e) {
        error = e.constructor === Error ? e.message : "That change couldn't be read";
      }
      db.run(`INSERT INTO tournament_ops (tournament_id, op_id, error) VALUES (?, ?, ?)`, [id, opId, error]);
      return { id: op?.id ?? null, error };
    });
    if (JSON.stringify(data) !== before) store(id, data, { day: ops.find((op) => op?.day)?.day });
    return results;
  });
}

/** `ops` from someone signed in: { results, ...the tournament as it is now }. */
export function changeTournament(userId, id, { ops } = {}) {
  const { row, actor } = accessTo(userId, id);
  const results = applyOps(row.id, ops, actor);
  return { results, ...read(userId, id) };
}

/** Your own and those you help with, newest first, without the matches: enough for a list. */
export function listTournaments(userId) {
  return db.all(`${MINE} ORDER BY t.created_at DESC, t.id DESC`, { user: userId }).map((row) => {
    const { data, now, ...rest } = full(row, row.role);
    if (row.role !== 'owner') rest.owner = row.owner;
    if (rest.event) rest.event.open = !!row.in_event; // or they only help with this one draft
    const { current, total } = progress(data);
    const winner = winnerOf(data);
    return {
      ...rest, name: data.name, format: data.format, phase: data.phase, players: data.players.length, round: current, rounds: total,
      stage: inBracket(data) ? roundName(data, current) : null, // 'Semifinals'
      winner: data.players.find((p) => p.id === winner)?.name ?? null,
      ...(isTeam(data) && teamSummary(data)), // the team that won, or the score
    };
  });
}

export const getTournament = read;

/**
 * `ref` names it on the browser's side: sending the same one again returns the one already made. `cube`:
 * what it's played with, { deckId } of your own or { name }.
 */
export function createTournament(userId, { data, ref, writer, cube } = {}) {
  const name = key(ref) || crypto.randomUUID();
  return db.transaction(() => {
    const made = db.run(`INSERT INTO tournaments (user_id, ref, data, writer) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, ref) DO NOTHING`,
      [userId, name, JSON.stringify(cleanTournament(data)), key(writer)]);
    const { id } = db.get(`SELECT id FROM tournaments WHERE user_id = ? AND ref = ?`, [userId, name]);
    if (made.changes && cube) {
      setCube(id, cube, { owner: true });
      feedCube(id);
    }
    return read(userId, id);
  });
}

/** What it's played with, and whether the results go to that cube's Events: { cube: see setCube, feeds }. */
export function changeCube(userId, id, { cube, feeds } = {}) {
  const { row, actor } = accessTo(userId, id, HOST);
  db.transaction(() => {
    if (cube !== undefined) setCube(row.id, cube, { owner: actor.role === 'owner' });
    if (typeof feeds === 'boolean') db.run(`UPDATE tournaments SET feeds = ? WHERE id = ?`, [feeds ? 1 : 0, row.id]);
    if (feeds === false) letGo(row, { keep: true });
    feedCube(row.id);
    db.run(`UPDATE tournaments SET rev = rev + 1 WHERE id = ?`, [row.id]);
  });
  return read(userId, id);
}

/** What an older page doesn't know to send back: who reported a score, that it's disputed, who came late. */
function keepUnknown(sent, stored) {
  const matches = (Array.isArray(sent.matches) ? sent.matches : []).map((m) => {
    if (!m || m.by !== undefined) return m;
    const was = stored.matches.find((x) => x.round === m.round && x.seat_a === m.seat_a && x.seat_b === m.seat_b);
    return was?.reported && m.reported && sameScore(scoreOf(was), scoreOf(m)) ? { ...m, by: was.by, other: was.other } : m;
  });
  const players = (Array.isArray(sent.players) ? sent.players : []).map((p) => (
    !p || p.late !== undefined ? p : { ...p, late: stored.players.find((x) => x.id === p.id)?.late ?? null }));
  const { format, untimed } = stored;
  return { format, untimed, ...sent, players, matches };
}

/**
 * Save over revision `rev`. If someone else changed it since, that's a 409. If the last save came from
 * this same `writer`, its answer just never arrived, and the new one follows on from it.
 */
export function saveTournament(userId, id, { data, rev, writer } = {}) {
  if (!data || typeof data !== 'object') throw fail(400, 'data is required');
  const { row, actor } = accessTo(userId, id, OWNER);
  // Pages that save like this don't know about the event's list
  if (row.event_id) throw fail(409, 'This tournament is part of an event. Reload the page to change it');
  if (row.rev !== Number(rev) && !(key(writer) && row.writer === key(writer))) {
    throw fail(409, 'This tournament was changed on another device');
  }
  const stored = cleanTournament(JSON.parse(row.data));
  // A page from before brackets would turn its matches into Swiss rounds
  if (stored.playoff && data.playoff === undefined) throw fail(409, 'This tournament has a bracket. Reload the page to change it');
  if (stored.teams && data.teams === undefined) throw fail(409, 'This is a team draft. Reload the page to change it');
  const next = cleanTournament(keepUnknown(data, stored));
  db.transaction(() => {
    store(row.id, next, { writer: key(writer) });
    if (JSON.stringify(next) !== JSON.stringify(stored)) note(row.id, actor, 'Saved the whole tournament');
    // An id used again for somebody else doesn't bring along the phone and account that had it
    for (const p of next.players) {
      const was = stored.players.find((x) => x.id === p.id);
      if (!was || was.name === p.name) continue;
      db.run(`DELETE FROM tournament_seats WHERE tournament_id = ? AND player_id = ?`, [row.id, p.id]);
      db.run(`DELETE FROM tournament_people WHERE tournament_id = ? AND player_id = ?`, [row.id, p.id]);
    }
  });
  return read(userId, id);
}

/**
 * For good, for everyone in it. Players with an account keep their own matches, and a cube its Events. A
 * co-organizer can take a draft out of an event again while it hasn't started.
 */
export function deleteTournament(userId, id) {
  const { row, actor } = accessTo(userId, id, HOST);
  const phase = JSON.parse(row.data).phase;
  if (actor.role !== 'owner' && !(row.in_event && phase === 'setup')) accessTo(userId, id, OWNER);
  db.transaction(() => {
    if (row.event_id) note(row.event_id, actor, `Deleted the draft ${JSON.parse(row.data).name || 'without a name'}`, null, 'event_id');
    dropTournament(row);
  });
  return { ok: true };
}
export function dropTournament(row) {
  keepHistory([row.id]);
  letGo(row, { keep: true });
  db.run(`DELETE FROM tournaments WHERE id = ?`, [row.id]);
  db.run(`DELETE FROM tournament_cubes WHERE id = ? AND event_id IS NULL`, [row.cube_id]);
  if (row.event_id) {
    db.run(`UPDATE events SET rev = rev + 1 WHERE id = ?`, [row.event_id]);
    db.run(`DELETE FROM event_slots WHERE id = ? AND NOT EXISTS (SELECT 1 FROM tournaments WHERE slot_id = event_slots.id) AND NOT EXISTS (SELECT 1 FROM event_votes WHERE slot_id = event_slots.id)`, [row.slot_id]);
  }
}

// ---- Backup ---------------------------------------------------------------------------------
// An event (eventService.js) and a tournament have the same phones, people and log; `key` says whose.

/** What someone's own export leaves out is who has access. */
export function attachedTo(key, id, whole) {
  return {
    seats: db.all(`SELECT player_id, device FROM tournament_seats WHERE ${key} = ?`, [id]),
    log: db.all(`SELECT at, who, role, round, text FROM tournament_log WHERE ${key} = ? ORDER BY id`, [id]),
    ...(whole && { people: db.all(`SELECT user_id, name, role, player_id, state, deck_id, created_at FROM tournament_people WHERE ${key} = ? ORDER BY id`, [id]) }),
  };
}

/** Brings those back for a new row. `player(id)`: who that is now, or null when they aren't in it. */
export function attach(key, id, row, { player, token, userId, restoredUserIds, deckIdMap }) {
  for (const seat of token && Array.isArray(row.seats) ? row.seats : []) {
    if (player(seat.player_id) == null || !/^[0-9a-f]{64}$/.test(seat.device)) continue;
    db.run(`INSERT OR IGNORE INTO tournament_seats (${key}, player_id, device) VALUES (?, ?, ?)`, [id, player(seat.player_id), seat.device]);
  }
  for (const p of !userId && Array.isArray(row.people) ? row.people : []) {
    const known = restoredUserIds.includes(p.user_id);
    if ((!known && !['asked', 'declined'].includes(p.state)) || (p.role === 'player' && player(p.player_id) == null)) continue;
    db.run(`INSERT OR IGNORE INTO tournament_people (${key}, user_id, name, role, player_id, state, deck_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))`,
      [id, known ? p.user_id : null, String(p.name).slice(0, 60), p.role, p.role === 'player' ? player(p.player_id) : null, p.state, deckIdMap.get(p.deck_id) ?? null, p.created_at ?? null]);
  }
  for (const l of Array.isArray(row.log) ? row.log.slice(-LOG_LINES) : []) {
    if (!l?.text || !['owner', 'co', 'judge', 'player'].includes(l.role)) continue;
    db.run(`INSERT INTO tournament_log (${key}, at, who, role, round, text) VALUES (?, ?, ?, ?, ?, ?)`,
      [id, Number(l.at) || 0, String(l.who).slice(0, 60), l.role, Number.isInteger(l.round) ? l.round : null, String(l.text).slice(0, 300)]);
  }
}

/** The public link, if this restore may bring it back: a file somebody uploads for themselves could say anything. */
export const tokenOf = (row, userId) => (!userId && /^[\w-]{22,64}$/.test(row.share_token ?? '')
  && !db.get(`SELECT 1 FROM tournaments WHERE share_token = $t UNION ALL SELECT 1 FROM events WHERE share_token = $t`, { t: row.share_token }) ? row.share_token : null);

/** `whole`: the server's own backup, which also holds who has access. Someone's own export doesn't. */
export function tournamentsForBackup(userIds, { whole = true } = {}) {
  if (!userIds.length) return [];
  return db.all(`SELECT t.id, t.user_id, t.ref, t.data, t.share_token, t.reporting, t.created_at, t.updated_at, t.event_id, t.counts, t.feeds, t.cube_event_id, s.starts_at, v.ref AS vote_ref,
      c.name AS cube_name, c.deck_id AS cube_deck_id
    FROM tournaments t LEFT JOIN event_slots s ON s.id = t.slot_id LEFT JOIN event_votes v ON v.slot_id = s.id LEFT JOIN tournament_cubes c ON c.id = t.cube_id
    WHERE t.user_id IN (${userIds.map(() => '?').join(',')}) ORDER BY t.id`, userIds)
    .map(({ id, ...row }) => ({
      ...row, ...attachedTo('tournament_id', id, whole),
      entries: db.all(`SELECT player_id, person_id, deck_id FROM event_entries WHERE tournament_id = ?`, [id]).map((e) => (whole ? e : { ...e, deck_id: undefined })),
      cube_seats: db.all(`SELECT player_id, seat_id FROM tournament_cube_seats WHERE tournament_id = ?`, [id]),
    }));
}

/**
 * Brings back tournaments that are gone. One that's still here is left as it is. A whole-server
 * restore also brings back the public link, the names phones picked, the helpers and the players'
 * accounts; from a file somebody uploads for themselves, they stay off: it could say anything.
 *
 * `events`: the events of the same backup, see eventService.restoreEvents. `cubeEvents`: { events, seats },
 * the new ids of cubes' records.
 */
export function restoreTournaments(rows, { userId = null, restoredUserIds = [], deckIdMap = new Map(), events = new Map(), cubeEvents = { events: new Map(), seats: new Map() } } = {}, errors = []) {
  let restored = 0;
  for (const row of rows || []) {
    if (!restoredUserIds.includes(row.user_id) || !key(row.ref)) continue;
    const owner = userId || row.user_id;
    try {
      let data = cleanTournament(typeof row.data === 'string' ? JSON.parse(row.data) : row.data);
      const token = tokenOf(row, userId);
      restored += db.transaction(() => {
        const made = db.run(`INSERT INTO tournaments (user_id, ref, data, share_token, reporting, feeds, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')), COALESCE(?, datetime('now'))) ON CONFLICT(user_id, ref) DO NOTHING`,
        [owner, row.ref, JSON.stringify(data), token, token && row.reporting ? 1 : 0, row.feeds === 0 ? 0 : 1, row.created_at ?? null, row.updated_at ?? null]);
        const deck = deckIdMap.get(row.cube_deck_id) ?? null;
        if (!made.changes) {
          reconnect(owner, row, deck, cubeEvents);
          return 0;
        }
        const id = Number(made.lastInsertRowid);
        const event = events.get(row.event_id);
        if (event) {
          const names = new Map();
          for (const e of Array.isArray(row.entries) ? row.entries : []) {
            const person = event.person(e.person_id);
            if (!person || !data.players.some((p) => p.id === e.player_id)) continue;
            const { changes } = db.run(`INSERT OR IGNORE INTO event_entries (tournament_id, player_id, person_id, deck_id) VALUES (?, ?, ?, ?)`, [id, e.player_id, person.id, userId ? null : deckIdMap.get(e.deck_id) ?? null]);
            if (changes) names.set(e.player_id, person.name);
          }
          data = { ...data, players: data.players.map((p) => ({ ...p, name: names.get(p.id) ?? p.name })) };
          db.run(`UPDATE tournaments SET event_id = ?, slot_id = ?, counts = ? WHERE id = ?`, [event.id, event.slot(row.starts_at, row.vote_ref), row.counts === 0 ? 0 : 1, id]);
        }
        if (row.cube_name) {
          const cube = event ? event.cube(row.cube_name, deck)
            : Number(db.run(`INSERT INTO tournament_cubes (user_id, name, deck_id) VALUES (?, ?, ?)`, [owner, String(row.cube_name).slice(0, 80), deck]).lastInsertRowid);
          db.run(`UPDATE tournaments SET cube_id = ? WHERE id = ?`, [cube, id]);
        }
        recordedAs(id, row, cubeEvents);
        if (event) {
          store(id, data);
          db.run(`UPDATE tournaments SET updated_at = COALESCE(?, updated_at) WHERE id = ?`, [row.updated_at ?? null, id]);
        }
        attach('tournament_id', id, row, { player: (p) => (data.players.some((x) => x.id === p) ? p : null), token, userId, restoredUserIds, deckIdMap });
        return 1;
      });
    } catch (e) {
      errors.push(`Tournament: ${e.message}`);
    }
  }
  return restored;
}

/** The record its results went to, by its new id. When that isn't there, no second one is made. */
function recordedAs(id, row, { events, seats }) {
  if (row.cube_event_id == null) return;
  const record = events.get(row.cube_event_id);
  if (!record || db.get(`SELECT 1 FROM tournaments WHERE cube_event_id = ?`, [record])) {
    db.run(`UPDATE tournaments SET feeds = 0 WHERE id = ?`, [id]);
    return;
  }
  db.run(`UPDATE tournaments SET cube_event_id = ? WHERE id = ?`, [record, id]);
  for (const s of Array.isArray(row.cube_seats) ? row.cube_seats : []) {
    if (seats.has(s.seat_id)) db.run(`INSERT OR IGNORE INTO tournament_cube_seats (tournament_id, player_id, seat_id) VALUES (?, ?, ?)`, [id, s.player_id, seats.get(s.seat_id)]);
  }
}

/** Restoring over your decks gives them new ids, which a tournament that is still here lost. */
function reconnect(owner, row, deck, cubeEvents) {
  const here = db.get(`SELECT t.id, t.cube_event_id, c.id AS cube, c.name, c.deck_id FROM tournaments t JOIN tournament_cubes c ON c.id = t.cube_id WHERE t.user_id = ? AND t.ref = ?`, [owner, row.ref]);
  if (!deck || !here || here.name !== row.cube_name || (here.deck_id && here.deck_id !== deck)) return;
  db.run(`UPDATE tournament_cubes SET deck_id = ? WHERE id = ?`, [deck, here.cube]);
  if (here.cube_event_id != null) return;
  recordedAs(here.id, row, cubeEvents);
  feedCube(here.id);
}
