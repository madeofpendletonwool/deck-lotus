/**
 * "My matches": what an account played in the tournaments where it's linked to a player. It is worked
 * out from the tournaments themselves, so corrections count, and turning a public link off changes
 * nothing. When a tournament is deleted, each linked player keeps a copy of their own matches.
 */
import db from '../db/connection.js';
import { cleanTournament } from '../../shared/tournament.js';
import { PLAYED, cleanHistory, historyOf, recordOf } from '../../shared/tournamentHistory.js';

const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });

/** Accounts linked to a player, each with its tournament. */
const LINKS = `SELECT p.id, p.user_id, p.player_id, p.deck_id, t.data, t.ref || ':' || t.created_at || ':' || p.player_id AS ref, t.created_at
  FROM tournament_people p JOIN tournaments t ON t.id = p.tournament_id WHERE p.role = 'player' AND p.state = 'on' AND p.user_id IS NOT NULL`;
const historyFrom = (link) => historyOf(cleanTournament(JSON.parse(link.data)), link.player_id, link.created_at);

/** { record, tournaments: [{ key, ...history, deck: { id, name } | null, deleted }] }, newest first. */
export function matchHistory(userId) {
  const links = db.all(`${LINKS} AND p.user_id = ? ORDER BY p.id DESC`, [userId]);
  const here = new Set(links.map((l) => l.ref));
  const kept = db.all(`SELECT * FROM tournament_history WHERE user_id = ? ORDER BY id DESC`, [userId]).filter((h) => !here.has(h.ref));
  const decks = new Map(db.all(`SELECT id, name FROM decks WHERE user_id = ?`, [userId]).map((d) => [d.id, d]));
  const tournaments = [
    ...links.map((l) => ({ key: `p${l.id}`, ...historyFrom(l), deck: decks.get(l.deck_id) ?? null, deleted: false })),
    ...kept.map((h) => ({ key: `h${h.id}`, ...JSON.parse(h.data), deck: decks.get(h.deck_id) ?? null, deleted: true })),
  ].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  return { record: recordOf(tournaments.flatMap((t) => t.matches)), tournaments };
}

/** The link or the kept copy that `key` names, if it's this user's. */
function entryOf(userId, key) {
  const [, kind, id] = /^([ph])(\d{1,15})$/.exec(key) ?? [];
  const row = kind && db.get(kind === 'p' ? `${LINKS} AND p.id = ? AND p.user_id = ?` : `SELECT * FROM tournament_history WHERE id = ? AND user_id = ?`, [Number(id), userId]);
  if (!row) throw fail(404, "That tournament isn't in your match history");
  return { row, table: kind === 'p' ? 'tournament_people' : 'tournament_history' };
}

/** Note which of your decks you played, or null for none. Nobody else sees it. */
export function setPlayedDeck(userId, key, { deckId } = {}) {
  const { row, table } = entryOf(userId, key);
  if (deckId != null && !db.get(`SELECT 1 FROM decks WHERE id = ? AND user_id = ?`, [Number(deckId), userId])) throw fail(404, 'Deck not found');
  db.run(`UPDATE ${table} SET deck_id = ? WHERE id = ?`, [deckId == null ? null : Number(deckId), row.id]);
  return matchHistory(userId);
}

/** Take a tournament out of your history: the link goes, and any copy. The tournament doesn't change. */
export function forgetTournament(userId, key) {
  const { row, table } = entryOf(userId, key);
  db.run(`DELETE FROM ${table} WHERE id = ?`, [row.id]);
  dropCopy(userId, row.ref);
  return matchHistory(userId);
}
const dropCopy = (userId, ref) => db.run(`DELETE FROM tournament_history WHERE user_id = ? AND ref = ?`, [userId, ref]);

/** Before a link is undone: a copy from a restored backup would otherwise take its place. */
export function dropCopyOf(linkId) {
  const link = db.get(`${LINKS} AND p.id = ?`, [linkId]);
  if (link) dropCopy(link.user_id, link.ref);
}

const add = (userId, ref, history, deckId) => db.run(`INSERT INTO tournament_history (user_id, ref, data, deck_id) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, ref) DO NOTHING`,
  [userId, ref, JSON.stringify(history), deckId]).changes;

/** What a player keeps: the matches that were decided, if any was played. */
function copyOf(link) {
  const history = historyFrom(link);
  const matches = history.matches.filter((m) => m.result && m.result !== 'disputed');
  return matches.some((m) => PLAYED.includes(m.result)) ? { ...history, matches } : null;
}

/** These tournaments are about to be deleted: give each linked player a copy of their own matches. */
export function keepHistory(tournamentIds) {
  for (const id of tournamentIds) {
    for (const link of db.all(`${LINKS} AND t.id = ?`, [id])) {
      const copy = copyOf(link);
      dropCopy(link.user_id, link.ref);
      if (copy) add(link.user_id, link.ref, copy, link.deck_id);
    }
  }
}

/**
 * The copies. Someone's own export (not `whole`) also gets one for each tournament they're linked to
 * now: the link itself is in the server's backup only, since it isn't theirs to give.
 */
export function historyForBackup(userIds, { whole }) {
  if (!userIds.length) return [];
  const some = `IN (${userIds.map(() => '?').join(',')})`;
  const kept = db.all(`SELECT user_id, ref, data, deck_id FROM tournament_history WHERE user_id ${some}`, userIds);
  if (whole) return kept;
  const links = db.all(`${LINKS} AND p.user_id ${some}`, userIds);
  const here = new Set(links.map((l) => l.ref));
  return [...kept.filter((h) => !here.has(h.ref)), ...links.map((l) => ({ user_id: l.user_id, ref: l.ref, data: copyOf(l), deck_id: l.deck_id })).filter((l) => l.data)];
}

export function restoreHistory(rows, { userId = null, restoredUserIds = [], deckIdMap = new Map() } = {}, errors = []) {
  let restored = 0;
  for (const row of Array.isArray(rows) ? rows : []) {
    const ref = String(row?.ref ?? '').slice(0, 150);
    if (!restoredUserIds.includes(row?.user_id) || !ref) continue;
    try {
      const history = cleanHistory(typeof row.data === 'string' ? JSON.parse(row.data) : row.data);
      const owner = userId || row.user_id;
      const deck = deckIdMap.get(row.deck_id) ?? null;
      if (history) restored += add(owner, ref, history, deck);
      // Restoring over your decks gives them new ids, which a link that is still here lost
      const link = deck && db.get(`SELECT id FROM (${LINKS}) WHERE user_id = ? AND ref = ? AND deck_id IS NULL`, [owner, ref]);
      if (link) db.run(`UPDATE tournament_people SET deck_id = ? WHERE id = ?`, [deck, link.id]);
    } catch (e) {
      errors.push(`Match history: ${e.message}`);
    }
  }
  return restored;
}
