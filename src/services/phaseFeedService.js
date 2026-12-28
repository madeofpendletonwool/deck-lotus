/**
 * The private deck feed a Phase client subscribes to. A random token in the URL is the only
 * credential, because Phase fetches feeds with a plain cross-origin GET and can't send a header.
 *
 * What Phase does with a feed (client/src/services/feedService.ts), and what that means here:
 *   - It stores each deck under its name, so names must be unique and stay put between refreshes.
 *   - A feed's `format` applies to every deck in it. With one set, the play screen lists the decks
 *     under that format. Without one, it hides them behind "Show all decks" until picked, because
 *     it doesn't check a whole feed for legality. A mixed feed can't name a format, so
 *     ?format=commander gives a feed of just those decks, and people can add one per format.
 *   - It refuses a feed with no decks, which is why that case is an error with a reason.
 */
import crypto from 'crypto';
import db from '../db/connection.js';
import { formatLabel, isCubeFormat } from '../../shared/formats.js';
import { phaseDeckNames, phaseFormat, toPhaseDeck, toPhaseFeed } from '../../shared/phaseDeck.js';
import { isDatabaseLocked } from './syncService.js';

const newToken = () => crypto.randomBytes(32).toString('base64url');
const isoTime = (sqlTime) => (sqlTime ? new Date(`${String(sqlTime).replace(' ', 'T')}Z`).toISOString() : null);
const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });

/** One of a user's decks as the feed has it, or null when it isn't there or has no cards. */
export function feedDeck(userId, deckId) {
  return loadDecks(userId).find((d) => d.id === Number(deckId) && usable(d)) || null;
}

/** A user's decks that aren't cubes, with only what a feed needs, oldest first, and named for Phase. */
function loadDecks(userId) {
  const decks = db.all(`SELECT id, name, format, updated_at FROM decks WHERE user_id = ? ORDER BY id`, [userId])
    .filter((d) => !isCubeFormat(d.format))
    .map((d) => ({ ...d, cards: [] }));
  const byId = new Map(decks.map((d) => [d.id, d]));
  const cards = db.all(
    `SELECT dc.deck_id, dc.quantity, dc.is_sideboard, dc.board_type, dc.is_commander, c.name, c.color_identity
     FROM deck_cards dc
     JOIN decks d ON d.id = dc.deck_id
     JOIN printings p ON p.id = dc.printing_id
     JOIN cards c ON c.id = p.card_id
     WHERE d.user_id = ?
     ORDER BY c.cmc, c.name`,
    [userId]
  );
  for (const card of cards) byId.get(card.deck_id)?.cards.push(card);
  // Before any filtering, so a deck has the same name in every feed and on its own
  const names = phaseDeckNames(decks);
  return decks.map((deck) => ({ ...deck, phase: toPhaseDeck({ ...deck, name: names.get(deck.id) }) }));
}

const usable = (deck) => deck.phase.main.length > 0 || (deck.phase.commander?.length ?? 0) > 0;

const feedRow = (userId) => db.get(`SELECT * FROM phase_feeds WHERE user_id = ?`, [userId]);

function describe(row) {
  if (!row) return { feed: null };
  const decks = loadDecks(row.user_id);
  const ready = decks.filter(usable);
  const perFormat = new Map();
  for (const d of ready) if (phaseFormat(d.format)) perFormat.set(d.format, (perFormat.get(d.format) || 0) + 1);
  return {
    feed: {
      path: `/api/phase/feed/${row.token}`,
      created_at: isoTime(row.created_at),
      last_read_at: isoTime(row.last_read_at),
      decks: ready.length,
      empty_decks: decks.length - ready.length,
      // Formats that can have a feed of their own (?format=id), most decks first
      formats: [...perFormat].map(([id, count]) => ({ id, label: formatLabel(id), decks: count }))
        .sort((a, b) => b.decks - a.decks || a.label.localeCompare(b.label)),
    },
  };
}

export const getFeed = (userId) => describe(feedRow(userId));

/** Make the feed URL, or return the one there is. */
export function createFeed(userId) {
  db.run(`INSERT INTO phase_feeds (user_id, token) VALUES (?, ?) ON CONFLICT(user_id) DO NOTHING`, [userId, newToken()]);
  return getFeed(userId);
}

/** A new URL; the old one stops working at once. */
export function regenerateFeed(userId) {
  db.run(
    `INSERT INTO phase_feeds (user_id, token) VALUES (?, ?)
     ON CONFLICT(user_id) DO UPDATE SET token = excluded.token, created_at = CURRENT_TIMESTAMP, last_read_at = NULL`,
    [userId, newToken()]
  );
  return getFeed(userId);
}

export function revokeFeed(userId) {
  db.run(`DELETE FROM phase_feeds WHERE user_id = ?`, [userId]);
  return { feed: null };
}

function feedByToken(token) {
  const row = db.get(
    `SELECT f.*, u.username FROM phase_feeds f JOIN users u ON u.id = f.user_id WHERE f.token = ?`,
    [String(token)]
  );
  if (!row) throw fail(404, 'Not found');
  // "Last read" is a convenience, so it never waits for a card data sync's write lock
  if (!isDatabaseLocked()) {
    db.run(`UPDATE phase_feeds SET last_read_at = CURRENT_TIMESTAMP WHERE user_id = ?`, [row.user_id]);
  }
  return row;
}

/** The feed for a token. `format` keeps one format's decks and labels the feed with it. */
export function readFeed(token, { format } = {}) {
  const row = feedByToken(token);
  const only = String(format ?? '').trim().toLowerCase();
  if (only && !phaseFormat(only)) throw fail(400, 'Phase has no such format');
  const decks = loadDecks(row.user_id).filter((d) => usable(d) && (!only || d.format === only));
  if (!decks.length) throw fail(409, only ? `No ${formatLabel(only)} decks with cards yet` : 'No decks with cards yet');

  // Phase shows the id as the feed's title. The suffix changes with the token, so a feed added
  // after regenerating is told apart from the dead one.
  const owner = row.username.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'user';
  const suffix = crypto.createHash('sha256').update(row.token).digest('hex').slice(0, 6);
  return toPhaseFeed({
    id: ['deck-lotus', owner, only, suffix].filter(Boolean).join('-'),
    name: only ? `Deck Lotus ${formatLabel(only)}` : 'Deck Lotus',
    description: `${row.username}'s decks`,
    format: phaseFormat(only) ?? undefined,
    updated: isoTime(decks.map((d) => d.updated_at).filter(Boolean).sort().at(-1)) ?? undefined,
    decks: decks.map((d) => d.phase),
  });
}

/** One deck of a feed, named as it is there. */
export function readFeedDeck(token, deckId) {
  const row = feedByToken(token);
  const deck = loadDecks(row.user_id).find((d) => d.id === Number(deckId));
  if (!deck || !usable(deck)) throw fail(404, 'Not found');
  return deck.phase;
}

// ==== Restoring a backup =========================================================================

/** Feeds as they are now. A full restore deletes every user first, which takes the feeds along. */
export const snapshotFeeds = () => db.all(
  `SELECT f.*, u.username FROM phase_feeds f JOIN users u ON u.id = f.user_id`
);

/** Put back the feeds of users who are still here after a restore, so their URLs keep working. */
export function reinstateFeeds(feeds) {
  const put = db.prepare(
    `INSERT INTO phase_feeds (user_id, token, created_at, last_read_at)
     SELECT id, ?, ?, ? FROM users WHERE id = ? AND username = ?
     ON CONFLICT DO NOTHING`
  );
  for (const f of feeds) put.run(f.token, f.created_at, f.last_read_at, f.user_id, f.username);
}
