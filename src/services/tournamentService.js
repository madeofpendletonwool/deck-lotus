/**
 * Storing standalone tournaments. The rules (pairings, standings, clock) are in
 * shared/tournament.js and run in the browser; the server tidies and keeps what it's sent.
 */
import crypto from 'crypto';
import db from '../db/connection.js';
import { cleanTournament, progress, roundsOf, table } from '../../shared/tournament.js';

const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const key = (v) => (/^[\w-]{1,64}$/.test(String(v ?? '')) ? String(v) : null);

const full = (row) => ({
  id: row.id, rev: row.rev, created_at: row.created_at, updated_at: row.updated_at, data: cleanTournament(JSON.parse(row.data)),
});

function rowOf(userId, id) {
  const row = db.get(`SELECT * FROM tournaments WHERE id = ? AND user_id = ?`, [id, userId]);
  if (!row) throw fail(404, 'Tournament not found');
  return row;
}

/** Newest first, without the matches: enough for a list. */
export function listTournaments(userId) {
  return db.all(`SELECT * FROM tournaments WHERE user_id = ? ORDER BY created_at DESC, id DESC`, [userId]).map((row) => {
    const { data, ...rest } = full(row);
    return {
      ...rest, name: data.name, phase: data.phase, players: data.players.length, round: progress(data).current, rounds: roundsOf(data),
      winner: data.phase === 'done' ? table(data)[0]?.player ?? null : null,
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

/**
 * Save over revision `rev`. If someone else saved since, that's a 409. If the last save came from
 * this same `writer`, its answer just never arrived, and the new one follows on from it.
 */
export function saveTournament(userId, id, { data, rev, writer } = {}) {
  if (!data || typeof data !== 'object') throw fail(400, 'data is required');
  const row = rowOf(userId, id);
  if (row.rev !== Number(rev) && !(key(writer) && row.writer === key(writer))) {
    throw fail(409, 'This tournament was changed on another device');
  }
  db.run(`UPDATE tournaments SET data = ?, rev = rev + 1, writer = ?, updated_at = datetime('now') WHERE id = ?`,
    [JSON.stringify(cleanTournament(data)), key(writer), row.id]);
  return full(rowOf(userId, id));
}

export function deleteTournament(userId, id) {
  db.run(`DELETE FROM tournaments WHERE id = ?`, [rowOf(userId, id).id]);
  return { ok: true };
}

export function tournamentsForBackup(userIds) {
  if (!userIds.length) return [];
  return db.all(`SELECT user_id, ref, data, created_at, updated_at FROM tournaments WHERE user_id IN (${userIds.map(() => '?').join(',')}) ORDER BY id`, userIds);
}

/** Brings back tournaments that are gone. One that's still here is left as it is. */
export function restoreTournaments(rows, { userId = null, restoredUserIds = [] } = {}, errors = []) {
  let restored = 0;
  for (const row of rows || []) {
    if (!restoredUserIds.includes(row.user_id) || !key(row.ref)) continue;
    try {
      const data = typeof row.data === 'string' ? JSON.parse(row.data) : row.data;
      restored += db.run(`INSERT INTO tournaments (user_id, ref, data, created_at, updated_at)
        VALUES (?, ?, ?, COALESCE(?, datetime('now')), COALESCE(?, datetime('now'))) ON CONFLICT(user_id, ref) DO NOTHING`,
      [userId || row.user_id, row.ref, JSON.stringify(cleanTournament(data)), row.created_at ?? null, row.updated_at ?? null]).changes;
    } catch (e) {
      errors.push(`Tournament: ${e.message}`);
    }
  }
  return restored;
}
