/**
 * Storing standalone tournaments. The rules (pairings, standings, clock) are in shared/tournament.js.
 * Changes arrive as small operations (applyOps). Saving a whole tournament still works, for scripts and
 * for pages opened before operations existed. The public page is in tournamentLiveService.js.
 */
import crypto from 'crypto';
import db from '../db/connection.js';
import { cleanTournament, inBracket, progress, roundName, sameScore, scoreOf, winnerOf } from '../../shared/tournament.js';
import { HOST, applyOp } from '../../shared/tournamentOps.js';
import { isTeam, teamSummary } from '../../shared/teams.js';
import { describeChange } from '../../shared/tournamentLog.js';
import { keepHistory } from './tournamentHistoryService.js';

const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const key = (v) => (/^[\w-]{1,64}$/.test(String(v ?? '')) ? String(v) : null);

const full = (row, role) => ({
  id: row.id, rev: row.rev, created_at: row.created_at, updated_at: row.updated_at, data: cleanTournament(JSON.parse(row.data)),
  shared: !!row.share_token, reporting: !!row.reporting, role,
  now: Date.now(), // the round clock runs on the server's time, not each device's
});

/** Tournaments a user owns or helps with, with their `role` and the owner's name. Being linked to a player isn't access. */
const MINE = `SELECT t.*, CASE WHEN t.user_id = $user THEN 'owner' ELSE p.role END AS role, o.username AS owner
  FROM tournaments t JOIN users o ON o.id = t.user_id
  LEFT JOIN tournament_people p ON p.tournament_id = t.id AND p.user_id = $user AND p.state = 'on' AND p.role IN ('co', 'judge')
  WHERE (t.user_id = $user OR p.id IS NOT NULL)`;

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

/** Note that `actor` did something: { name, role }. */
export function note(id, actor, text, round = null) {
  if (actor.role === 'player') {
    const own = db.all(`SELECT id FROM tournament_log WHERE tournament_id = ? AND role = 'player' AND who = ? AND round IS ? ORDER BY id DESC`, [id, actor.name, round]);
    if (own.length >= LOG_REPEATS) db.run(`DELETE FROM tournament_log WHERE id = ?`, [own[0].id]);
  }
  db.run(`INSERT INTO tournament_log (tournament_id, at, who, role, round, text) VALUES (?, ?, ?, ?, ?, ?)`, [id, Date.now(), actor.name, actor.role, round, text.slice(0, 300)]);
  db.run(`DELETE FROM tournament_log WHERE tournament_id = ? AND id <= (SELECT id FROM tournament_log WHERE tournament_id = ? ORDER BY id DESC LIMIT 1 OFFSET ?)`, [id, id, LOG_LINES]);
}

/** Newest first, a page at a time: { lines: [{ id, at, who, role, text }], more }. `before`: the last id seen. */
export function activityOf(userId, id, before = null) {
  const { row } = accessTo(userId, id);
  const lines = db.all(`SELECT id, at, who, role, text FROM tournament_log WHERE tournament_id = ? AND id < ? ORDER BY id DESC LIMIT 51`,
    [row.id, Number(before) > 0 ? Number(before) : Number.MAX_SAFE_INTEGER]);
  return { lines: lines.slice(0, 50), more: lines.length > 50 };
}

// ---- Changing -------------------------------------------------------------------------------

/** Store `data`, and let go of phones and accounts of players who aren't in it. `writer` is for whole saves. */
function store(id, data, writer = null) {
  const json = JSON.stringify(data);
  db.run(`UPDATE tournaments SET data = ?, rev = rev + 1, writer = ?, updated_at = datetime('now') WHERE id = ?`, [json, writer, id]);
  const gone = `tournament_id = ? AND player_id NOT IN (SELECT value ->> 'id' FROM json_each(?, '$.players'))`;
  db.run(`DELETE FROM tournament_seats WHERE ${gone}`, [id, json]);
  db.run(`DELETE FROM tournament_people WHERE role = 'player' AND ${gone}`, [id, json]);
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
    const before = db.get(`SELECT data FROM tournaments WHERE id = ?`, [id]).data;
    let data = cleanTournament(JSON.parse(before));
    const results = ops.map((op) => {
      const opId = prefix + (key(op?.id) || crypto.randomUUID());
      const done = db.get(`SELECT error FROM tournament_ops WHERE tournament_id = ? AND op_id = ?`, [id, opId]);
      if (done) return { id: op.id, error: done.error };
      let error = null;
      try {
        const next = applyOp(data, op, actor);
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
    if (JSON.stringify(data) !== before) store(id, data);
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

/** `ref` names it on the browser's side: sending the same one again returns the one already made. */
export function createTournament(userId, { data, ref, writer } = {}) {
  const name = key(ref) || crypto.randomUUID();
  db.run(`INSERT INTO tournaments (user_id, ref, data, writer) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, ref) DO NOTHING`,
    [userId, name, JSON.stringify(cleanTournament(data)), key(writer)]);
  return full(db.get(`SELECT * FROM tournaments WHERE user_id = ? AND ref = ?`, [userId, name]), 'owner');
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
  if (row.rev !== Number(rev) && !(key(writer) && row.writer === key(writer))) {
    throw fail(409, 'This tournament was changed on another device');
  }
  const stored = cleanTournament(JSON.parse(row.data));
  // A page from before brackets would turn its matches into Swiss rounds
  if (stored.playoff && data.playoff === undefined) throw fail(409, 'This tournament has a bracket. Reload the page to change it');
  if (stored.teams && data.teams === undefined) throw fail(409, 'This is a team draft. Reload the page to change it');
  const next = cleanTournament(keepUnknown(data, stored));
  db.transaction(() => {
    store(row.id, next, key(writer));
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

/** For good, for everyone in it. Players with an account keep their own matches. */
export function deleteTournament(userId, id) {
  const { row } = accessTo(userId, id, OWNER);
  db.transaction(() => {
    keepHistory([row.id]);
    db.run(`DELETE FROM tournaments WHERE id = ?`, [row.id]);
  });
  return { ok: true };
}

// ---- Backup ---------------------------------------------------------------------------------

/** `whole`: the server's own backup, which also holds who has access. Someone's own export doesn't. */
export function tournamentsForBackup(userIds, { whole = true } = {}) {
  if (!userIds.length) return [];
  const seats = db.prepare(`SELECT player_id, device FROM tournament_seats WHERE tournament_id = ?`);
  const people = db.prepare(`SELECT user_id, name, role, player_id, state, deck_id, created_at FROM tournament_people WHERE tournament_id = ? ORDER BY id`);
  const log = db.prepare(`SELECT at, who, role, round, text FROM tournament_log WHERE tournament_id = ? ORDER BY id`);
  return db.all(`SELECT id, user_id, ref, data, share_token, reporting, created_at, updated_at FROM tournaments
    WHERE user_id IN (${userIds.map(() => '?').join(',')}) ORDER BY id`, userIds)
    .map(({ id, ...row }) => ({ ...row, seats: seats.all(id), log: log.all(id), ...(whole && { people: people.all(id) }) }));
}

/**
 * Brings back tournaments that are gone. One that's still here is left as it is. A whole-server
 * restore also brings back the public link, the names phones picked, the helpers and the players'
 * accounts; from a file somebody uploads for themselves, they stay off: it could say anything.
 */
export function restoreTournaments(rows, { userId = null, restoredUserIds = [], deckIdMap = new Map() } = {}, errors = []) {
  let restored = 0;
  for (const row of rows || []) {
    if (!restoredUserIds.includes(row.user_id) || !key(row.ref)) continue;
    try {
      const data = cleanTournament(typeof row.data === 'string' ? JSON.parse(row.data) : row.data);
      const token = !userId && /^[\w-]{22,64}$/.test(row.share_token ?? '')
        && !db.get(`SELECT 1 FROM tournaments WHERE share_token = ?`, [row.share_token]) ? row.share_token : null;
      const made = db.run(`INSERT INTO tournaments (user_id, ref, data, share_token, reporting, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, COALESCE(?, datetime('now')), COALESCE(?, datetime('now'))) ON CONFLICT(user_id, ref) DO NOTHING`,
      [userId || row.user_id, row.ref, JSON.stringify(data), token, token && row.reporting ? 1 : 0, row.created_at ?? null, row.updated_at ?? null]);
      restored += made.changes;
      if (!made.changes) continue;
      const id = made.lastInsertRowid;
      const has = (player) => data.players.some((p) => p.id === player);
      for (const seat of token && Array.isArray(row.seats) ? row.seats : []) {
        if (!has(seat.player_id) || !/^[0-9a-f]{64}$/.test(seat.device)) continue;
        db.run(`INSERT OR IGNORE INTO tournament_seats (tournament_id, player_id, device) VALUES (?, ?, ?)`, [id, seat.player_id, seat.device]);
      }
      for (const p of !userId && Array.isArray(row.people) ? row.people : []) {
        const known = restoredUserIds.includes(p.user_id);
        if ((!known && !['asked', 'declined'].includes(p.state)) || (p.role === 'player' && !has(p.player_id))) continue;
        db.run(`INSERT OR IGNORE INTO tournament_people (tournament_id, user_id, name, role, player_id, state, deck_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))`,
          [id, known ? p.user_id : null, String(p.name).slice(0, 60), p.role, p.role === 'player' ? p.player_id : null, p.state, deckIdMap.get(p.deck_id) ?? null, p.created_at ?? null]);
      }
      for (const l of Array.isArray(row.log) ? row.log.slice(-LOG_LINES) : []) {
        if (!l?.text || !['owner', 'co', 'judge', 'player'].includes(l.role)) continue;
        db.run(`INSERT INTO tournament_log (tournament_id, at, who, role, round, text) VALUES (?, ?, ?, ?, ?, ?)`,
          [id, Number(l.at) || 0, String(l.who).slice(0, 60), l.role, Number.isInteger(l.round) ? l.round : null, String(l.text).slice(0, 300)]);
      }
    } catch (e) {
      errors.push(`Tournament: ${e.message}`);
    }
  }
  return restored;
}
