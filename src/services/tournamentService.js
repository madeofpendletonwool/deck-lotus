/**
 * Storing standalone tournaments. The rules (pairings, standings, clock) are in shared/tournament.js.
 * Changes arrive as small operations (applyOps). Saving a whole tournament still works, for scripts and
 * for pages opened before operations existed. The public page is in tournamentLiveService.js.
 */
import crypto from 'crypto';
import db from '../db/connection.js';
import { cleanTournament, inBracket, progress, roundName, sameScore, scoreOf, winnerOf } from '../../shared/tournament.js';
import { applyOp } from '../../shared/tournamentOps.js';

const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const key = (v) => (/^[\w-]{1,64}$/.test(String(v ?? '')) ? String(v) : null);

const full = (row) => ({
  id: row.id, rev: row.rev, created_at: row.created_at, updated_at: row.updated_at, data: cleanTournament(JSON.parse(row.data)),
  shared: !!row.share_token, reporting: !!row.reporting,
  now: Date.now(), // the round clock runs on the server's time, not each device's
});

/** The tournament and who this user is in it. The one place that decides who may open or change it. */
export function accessTo(userId, id) {
  const row = db.get(`SELECT * FROM tournaments WHERE id = ? AND user_id = ?`, [id, userId]);
  if (!row) throw fail(404, 'Tournament not found');
  return { row, actor: { role: 'owner' } };
}
const rowOf = (userId, id) => accessTo(userId, id).row;

/** Store `data`, and let go of names picked for players who aren't in it. `writer` is for whole saves. */
function store(id, data, writer = null) {
  const json = JSON.stringify(data);
  db.run(`UPDATE tournaments SET data = ?, rev = rev + 1, writer = ?, updated_at = datetime('now') WHERE id = ?`, [json, writer, id]);
  db.run(`DELETE FROM tournament_seats WHERE tournament_id = ? AND player_id NOT IN (SELECT value ->> 'id' FROM json_each(?, '$.players'))`, [id, json]);
}

/**
 * Apply operations (shared/tournamentOps.js) to the tournament as it is now, all in one transaction.
 * One that was applied before is skipped, and one that no longer makes sense is refused without
 * stopping the rest. Returns [{ id, error }] in the order sent.
 */
export function applyOps(id, ops, actor) {
  if (!Array.isArray(ops) || !ops.length || ops.length > 200) throw fail(400, 'ops is required: a list of 1 to 200 operations');
  // Players send ids too: theirs can't collide with anyone else's
  const prefix = actor.role === 'player' ? `p${actor.player}:` : '';
  return db.transaction(() => {
    const before = db.get(`SELECT data FROM tournaments WHERE id = ?`, [id]).data;
    let data = cleanTournament(JSON.parse(before));
    const results = ops.map((op) => {
      const opId = prefix + (key(op?.id) || crypto.randomUUID());
      const done = db.get(`SELECT error FROM tournament_ops WHERE tournament_id = ? AND op_id = ?`, [id, opId]);
      if (done) return { id: op.id, error: done.error };
      let error = null;
      try {
        data = applyOp(data, op, actor);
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
  return { results, ...full(rowOf(userId, id)) };
}

/** Newest first, without the matches: enough for a list. */
export function listTournaments(userId) {
  return db.all(`SELECT * FROM tournaments WHERE user_id = ? ORDER BY created_at DESC, id DESC`, [userId]).map((row) => {
    const { data, now, ...rest } = full(row);
    const { current, total } = progress(data);
    const winner = winnerOf(data);
    return {
      ...rest, name: data.name, format: data.format, phase: data.phase, players: data.players.length, round: current, rounds: total,
      stage: inBracket(data) ? roundName(data, current) : null, // 'Semifinals'
      winner: data.players.find((p) => p.id === winner)?.name ?? null,
    };
  });
}

export const getTournament = (userId, id) => full(rowOf(userId, id));

/** `ref` names it on the browser's side: sending the same one again returns the one already made. */
export function createTournament(userId, { data, ref, writer } = {}) {
  const name = key(ref) || crypto.randomUUID();
  db.run(`INSERT INTO tournaments (user_id, ref, data, writer) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, ref) DO NOTHING`,
    [userId, name, JSON.stringify(cleanTournament(data)), key(writer)]);
  return full(db.get(`SELECT * FROM tournaments WHERE user_id = ? AND ref = ?`, [userId, name]));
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
  const { row, actor } = accessTo(userId, id);
  if (actor.role !== 'owner') throw fail(403, 'Only the owner can replace a whole tournament');
  if (row.rev !== Number(rev) && !(key(writer) && row.writer === key(writer))) {
    throw fail(409, 'This tournament was changed on another device');
  }
  const stored = cleanTournament(JSON.parse(row.data));
  // A page from before brackets would turn its matches into Swiss rounds
  if (stored.playoff && data.playoff === undefined) throw fail(409, 'This tournament has a bracket. Reload the page to change it');
  const next = cleanTournament(keepUnknown(data, stored));
  db.transaction(() => {
    store(row.id, next, key(writer));
    // An id used again for somebody else doesn't bring along the phone that held it
    for (const p of next.players) {
      const was = stored.players.find((x) => x.id === p.id);
      if (was && was.name !== p.name) db.run(`DELETE FROM tournament_seats WHERE tournament_id = ? AND player_id = ?`, [row.id, p.id]);
    }
  });
  return full(rowOf(userId, id));
}

export function deleteTournament(userId, id) {
  db.run(`DELETE FROM tournaments WHERE id = ?`, [rowOf(userId, id).id]);
  return { ok: true };
}

export function tournamentsForBackup(userIds) {
  if (!userIds.length) return [];
  const seats = db.prepare(`SELECT player_id, device FROM tournament_seats WHERE tournament_id = ?`);
  return db.all(`SELECT id, user_id, ref, data, share_token, reporting, created_at, updated_at FROM tournaments
    WHERE user_id IN (${userIds.map(() => '?').join(',')}) ORDER BY id`, userIds)
    .map(({ id, ...row }) => ({ ...row, seats: seats.all(id) }));
}

/**
 * Brings back tournaments that are gone. One that's still here is left as it is. A whole-server
 * restore also brings back the public link and the names phones picked; from a file somebody
 * uploads for themselves, they stay off, since the link could be another tournament's.
 */
export function restoreTournaments(rows, { userId = null, restoredUserIds = [] } = {}, errors = []) {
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
      for (const seat of made.changes && token && Array.isArray(row.seats) ? row.seats : []) {
        if (!data.players.some((p) => p.id === seat.player_id) || !/^[0-9a-f]{64}$/.test(seat.device)) continue;
        db.run(`INSERT OR IGNORE INTO tournament_seats (tournament_id, player_id, device) VALUES (?, ?, ?)`, [made.lastInsertRowid, seat.player_id, seat.device]);
      }
    } catch (e) {
      errors.push(`Tournament: ${e.message}`);
    }
  }
  return restored;
}
