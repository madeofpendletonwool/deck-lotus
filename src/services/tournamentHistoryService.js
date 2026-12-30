/**
 * "My matches": what an account played in the tournaments where it's linked to a player. It is worked
 * out from the tournaments themselves, so corrections count, and turning a public link off changes
 * nothing. When a tournament is deleted, each linked player keeps a copy of their own matches.
 */
import db from '../db/connection.js';
import { cleanTournament } from '../../shared/tournament.js';
import { PLAYED, cleanHistory, historyOf, recordOf } from '../../shared/tournamentHistory.js';

const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });

/**
 * Accounts linked to a player, each with its tournament. A link in an event counts for every draft there that
 * the player is in, and the deck is noted for each of those. `key` names one of these to its account.
 */
const LINKS = `(SELECT 'p' || p.id AS key, p.id AS link, p.user_id, p.player_id, p.deck_id, t.id AS tournament_id, t.data, t.ref || ':' || t.created_at || ':' || p.player_id AS ref, t.created_at, e.name AS event, 0 AS shared
    FROM tournament_people p JOIN tournaments t ON t.id = p.tournament_id LEFT JOIN events e ON e.id = t.event_id
    WHERE p.role = 'player' AND p.state = 'on' AND p.user_id IS NOT NULL
  UNION ALL SELECT 'e' || p.id || '-' || t.id, p.id, p.user_id, n.player_id, n.deck_id, t.id, t.data, t.ref || ':' || t.created_at || ':' || n.player_id, t.created_at, e.name, 1
    FROM tournament_people p JOIN events e ON e.id = p.event_id JOIN event_entries n ON n.person_id = p.player_id JOIN tournaments t ON t.id = n.tournament_id
    WHERE p.role = 'player' AND p.state = 'on' AND p.user_id IS NOT NULL)`;
const linksOf = (userId) => db.all(`SELECT * FROM ${LINKS} WHERE user_id = ? ORDER BY tournament_id DESC, link DESC`, [userId]);
function historyFrom(link) {
  const history = historyOf(cleanTournament(JSON.parse(link.data)), link.player_id, link.created_at);
  return history && { ...history, event: link.event };
}

/**
 * { record, tournaments: [{ key, ...history, deck: { id, name } | null, deleted, shared }] }, newest first.
 * `shared`: the link is the event's, so it goes for all of its drafts.
 */
export function matchHistory(userId) {
  const links = linksOf(userId);
  const here = new Set(links.map((l) => l.ref));
  const kept = db.all(`SELECT * FROM tournament_history WHERE user_id = ? ORDER BY id DESC`, [userId]).filter((h) => !here.has(h.ref));
  const decks = new Map(db.all(`SELECT id, name FROM decks WHERE user_id = ?`, [userId]).map((d) => [d.id, d]));
  const tournaments = [
    ...links.map((l) => ({ key: l.key, ...historyFrom(l), deck: decks.get(l.deck_id) ?? null, deleted: false, shared: !!l.shared })),
    ...kept.map((h) => ({ key: `h${h.id}`, ...JSON.parse(h.data), deck: decks.get(h.deck_id) ?? null, deleted: true })),
  ].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  return { record: recordOf(tournaments.flatMap((t) => t.matches)), tournaments };
}

/** The link or the kept copy that `key` names, if it's this user's. */
function entryOf(userId, key) {
  const kept = /^h(\d{1,15})$/.exec(key);
  const row = kept ? db.get(`SELECT * FROM tournament_history WHERE id = ? AND user_id = ?`, [Number(kept[1]), userId])
    : db.get(`SELECT * FROM ${LINKS} WHERE key = ? AND user_id = ?`, [String(key), userId]);
  if (!row) throw fail(404, "That tournament isn't in your match history");
  return row;
}

/** Note which of your decks you played, or null for none. Nobody else sees it. */
export function setPlayedDeck(userId, key, { deckId } = {}) {
  const row = entryOf(userId, key);
  if (deckId != null && !db.get(`SELECT 1 FROM decks WHERE id = ? AND user_id = ?`, [Number(deckId), userId])) throw fail(404, 'Deck not found');
  noteDeck(row, deckId == null ? null : Number(deckId));
  return matchHistory(userId);
}
function noteDeck(row, deck) {
  if (!row.link) db.run(`UPDATE tournament_history SET deck_id = ? WHERE id = ?`, [deck, row.id]);
  else if (row.shared) db.run(`UPDATE event_entries SET deck_id = ? WHERE tournament_id = ? AND player_id = ?`, [deck, row.tournament_id, row.player_id]);
  else db.run(`UPDATE tournament_people SET deck_id = ? WHERE id = ?`, [deck, row.link]);
}

/** Take a tournament out of your history: the link goes, and any copy. The tournament doesn't change. */
export function forgetTournament(userId, key) {
  const row = entryOf(userId, key);
  if (row.link) {
    dropCopyOf(row.link);
    db.run(`DELETE FROM tournament_people WHERE id = ?`, [row.link]);
  } else {
    db.run(`DELETE FROM tournament_history WHERE id = ?`, [row.id]);
    dropCopy(userId, row.ref);
  }
  return matchHistory(userId);
}
const dropCopy = (userId, ref) => db.run(`DELETE FROM tournament_history WHERE user_id = ? AND ref = ?`, [userId, ref]);

/** Before a link is undone: a copy from a restored backup would otherwise take its place, and the decks they played are theirs. */
export function dropCopyOf(linkId) {
  for (const link of db.all(`SELECT * FROM ${LINKS} WHERE link = ?`, [linkId])) {
    dropCopy(link.user_id, link.ref);
    if (link.shared) noteDeck(link, null);
  }
}

const add = (userId, ref, history, deckId) => db.run(`INSERT INTO tournament_history (user_id, ref, data, deck_id) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, ref) DO NOTHING`,
  [userId, ref, JSON.stringify(history), deckId]).changes;

/** What a player keeps: the matches that were decided, if any was played. */
function copyOf(link) {
  const history = historyFrom(link);
  if (!history) return null;
  const matches = history.matches.filter((m) => m.result && m.result !== 'disputed');
  return matches.some((m) => PLAYED.includes(m.result)) ? { ...history, matches } : null;
}

/** These tournaments are about to be deleted: give each linked player a copy of their own matches. */
export function keepHistory(tournamentIds) {
  for (const id of tournamentIds) {
    for (const link of db.all(`SELECT * FROM ${LINKS} WHERE tournament_id = ?`, [id])) {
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
  const links = db.all(`SELECT * FROM ${LINKS} WHERE user_id ${some}`, userIds);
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
      const link = deck && db.get(`SELECT * FROM ${LINKS} WHERE user_id = ? AND ref = ? AND deck_id IS NULL`, [owner, ref]);
      if (link) noteDeck(link, deck);
    } catch (e) {
      errors.push(`Match history: ${e.message}`);
    }
  }
  return restored;
}
