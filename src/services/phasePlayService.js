/**
 * "Play in Phase": opening a deck in Phase, and logging the games played with it.
 *
 * Phase as published ignores ?deckUrl= and only reads the decklist after the #, which fills in its
 * import dialog. The patched client (phase-web/) follows deckUrl instead, so the same link works for both.
 *
 *   1. createPlayLink: a signed address for one deck, good for an hour. Following it needs no sign-in.
 *   2. readLinkedDeck: Phase fetches the deck. With auto-logging on, it comes with a `resultsUrl`
 *      holding a token for that deck and the saved version that matches the list sent.
 *   3. logPhaseResult: Phase posts a finished game there, now or after days offline. client_ref
 *      keeps a repeat from being logged twice.
 */
import crypto from 'crypto';
import db from '../db/connection.js';
import { isCubeFormat } from '../../shared/formats.js';
import { fromPhaseFormat, phaseDecklist, phaseFormat } from '../../shared/phaseDeck.js';
import { getFeatures, setFeature } from './deckIntelService.js';
import { createGame, currentVersionId } from './playLogService.js';
import { feedDeck } from './phaseFeedService.js';
import { isDatabaseLocked } from './syncService.js';
import { phaseResultToGame } from '../utils/phaseResult.js';

const LINK_LIFETIME_MS = 60 * 60 * 1000;

const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const newToken = () => crypto.randomBytes(32).toString('base64url');

/** The user's write token, made the first time it's needed. */
function writeToken(userId) {
  const read = () => db.get(`SELECT token FROM phase_play WHERE user_id = ?`, [userId])?.token;
  if (!read()) db.run(`INSERT INTO phase_play (user_id, token) VALUES (?, ?) ON CONFLICT(user_id) DO NOTHING`, [userId, newToken()]);
  return read();
}

const autoLog = (userId) => getFeatures(userId).phase_auto_log;

export function getPlaySettings(userId) {
  const row = db.get(`SELECT last_result_at FROM phase_play WHERE user_id = ?`, [userId]);
  return { auto_log: autoLog(userId), last_result_at: row?.last_result_at ? `${row.last_result_at.replace(' ', 'T')}Z` : null };
}

export function setPlaySettings(userId, body = {}) {
  if (typeof body.auto_log !== 'boolean') throw fail(400, 'auto_log must be true or false');
  setFeature(userId, 'phase_auto_log', body.auto_log);
  return getPlaySettings(userId);
}

/** Replace the write token: links and results addresses handed out so far stop working. */
export function resetPlayToken(userId) {
  db.run(
    `INSERT INTO phase_play (user_id, token) VALUES (?, ?)
     ON CONFLICT(user_id) DO UPDATE SET token = excluded.token, created_at = CURRENT_TIMESTAMP`,
    [userId, newToken()]
  );
  return getPlaySettings(userId);
}

/** The deck as Phase takes it, or an error saying why it can't be played there. */
function playableDeck(deckId, userId) {
  const row = db.get(`SELECT format FROM decks WHERE id = ? AND user_id = ?`, [deckId, userId]);
  if (!row) throw fail(404, 'Deck not found');
  if (isCubeFormat(row.format)) throw fail(400, "A cube can't be played as a deck");
  const deck = feedDeck(userId, deckId); // named as in the feed, so both land on the same deck there
  if (!deck?.phase.main.length) throw fail(400, 'Add some cards first');
  const format = phaseFormat(deck.format);
  return { id: `deck-${deck.id}`, ...deck.phase, ...(format && { format }) };
}

// Signed with the write token, so resetting it also ends the links
const sign = (token, body) => crypto.createHmac('sha256', token).update(`deck-link:${body}`).digest('base64url');

// What a results address holds: good for logging games on this one deck, and nothing else
const resultsToken = (token, deckId) => crypto.createHmac('sha256', token).update(`deck-results:${Number(deckId)}`).digest('base64url');

/** { path, decklist }: where Phase fetches the deck, and the list for a client that can't. */
export function createPlayLink(deckId, userId, now = Date.now()) {
  const deck = playableDeck(deckId, userId);
  const body = `${Number(deckId)}.${Math.floor((now + LINK_LIFETIME_MS) / 1000).toString(36)}`;
  return {
    path: `/api/phase/play/${body}.${sign(writeToken(userId), body)}`,
    decklist: phaseDecklist(deck),
  };
}

/** The deck behind a play link, with where to send its results. */
export function readLinkedDeck(link, now = Date.now()) {
  const [, body, deckId, expires, signature] = /^((\d{1,15})\.([0-9a-z]{1,12}))\.([\w-]{43})$/.exec(String(link)) || [];
  const row = body && db.get(
    `SELECT p.token, p.user_id FROM decks d JOIN phase_play p ON p.user_id = d.user_id WHERE d.id = ?`, [Number(deckId)]
  );
  if (!row || !crypto.timingSafeEqual(Buffer.from(sign(row.token, body)), Buffer.from(signature))) throw fail(404, 'Not found');
  if (parseInt(expires, 36) * 1000 < now) throw fail(410, 'This link has expired. Open the deck from Deck Lotus again.');

  const deck = playableDeck(deckId, row.user_id);
  if (!autoLog(row.user_id)) return deck;
  // Saved now, because a result can arrive after the deck has changed again. Card data syncs hold
  // the write lock; then the version is worked out when the result comes in.
  const versionId = isDatabaseLocked() ? null : currentVersionId(Number(deckId), row.user_id);
  // Relative to the deck's own address: behind a proxy, only the browser knows the public one
  return { ...deck, resultsUrl: `/api/phase/results/${resultsToken(row.token, deckId)}/${deckId}${versionId ? `?version=${versionId}` : ''}` };
}

/** Colors of an opponent's commanders, from our card data. */
function commanderColors(names) {
  return names.map((name) => db.get(
    `SELECT color_identity FROM cards WHERE name = ? COLLATE NOCASE OR name LIKE ? ESCAPE '\\' LIMIT 1`,
    [name, `${name.replace(/[\\%_]/g, (c) => `\\${c}`)} // %`]
  )?.color_identity || '').join('');
}

/**
 * The user a results address belongs to, or a 403. Decks opened before 1.0 were given the write token
 * itself; those still work until it's reset, for games on their way.
 */
export function phaseResultUser(token, deckId) {
  const owner = db.get(`SELECT p.token, p.user_id FROM decks d JOIN phase_play p ON p.user_id = d.user_id WHERE d.id = ?`, [Number(deckId)]);
  const given = Buffer.from(String(token));
  const wanted = owner && Buffer.from(resultsToken(owner.token, deckId));
  if (wanted && given.length === wanted.length && crypto.timingSafeEqual(given, wanted)) return owner.user_id;
  const row = db.get(`SELECT user_id FROM phase_play WHERE token = ?`, [String(token)]);
  if (!row) throw fail(403, "This results address isn't valid any more. Open the deck from Deck Lotus again.");
  return row.user_id;
}

/** Log a finished game on one of the user's decks. { logged, game_id } */
export function logPhaseResult(userId, deckId, body, versionId = null) {
  const { commanders, digital, ...game } = phaseResultToGame(body);
  // Taken but not kept: an error would only make Phase send it again
  if (!autoLog(userId)) return { logged: false, reason: 'Auto-logging is off' };
  const deck = db.get(`SELECT id, format FROM decks WHERE id = ? AND user_id = ?`, [deckId, userId]);
  // A card data sync holds the write lock; Phase tries again
  if (isDatabaseLocked()) throw fail(503, 'Card data is updating, try again soon');
  // 410, not 404: Phase tries again after a 404, and this deck isn't coming back
  if (!deck) throw fail(410, 'That deck is gone');
  game.opponents = game.opponents.map((o, i) => ({ ...o, colors: commanderColors(commanders[i]) }));
  const version = versionId && db.get(`SELECT id FROM deck_versions WHERE id = ? AND deck_id = ?`, [versionId, deck.id]);
  // The version sent with the deck may have been deleted since; then the game has none, not a guess
  if (versionId) game.version_id = version?.id ?? null;
  game.format = fromPhaseFormat(game.format, deck.format);
  const saved = createGame(deck.id, userId, game, { digital });
  db.run(`UPDATE phase_play SET last_result_at = CURRENT_TIMESTAMP WHERE user_id = ?`, [userId]);
  return { logged: true, game_id: saved.id };
}

// ==== Restoring a backup =========================================================================

/** Write tokens as they are now. A full restore deletes every user first, and these with them. */
export const snapshotPlayTokens = () => db.all(
  `SELECT p.*, u.username FROM phase_play p JOIN users u ON u.id = p.user_id`
);

/** Put back the tokens of users who are still here, so results on their way still arrive. */
export function reinstatePlayTokens(rows) {
  const put = db.prepare(
    `INSERT INTO phase_play (user_id, token, created_at, last_result_at)
     SELECT id, ?, ?, ? FROM users WHERE id = ? AND username = ?
     ON CONFLICT DO NOTHING`
  );
  for (const r of rows) put.run(r.token, r.created_at, r.last_result_at, r.user_id, r.username);
}
