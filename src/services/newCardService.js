/**
 * The new-card watch: after each card data sync, find the card names and sets that weren't here
 * before, and suggest the new cards that might fit each user's decks and cubes.
 *
 * Card ids change on every sync (the import clears and reloads card data), so new cards are found
 * by name (`card_first_seen`) and new sets by code (`seen_sets`).
 *
 * Spoilers: MTGJSON publishes cards from upcoming sets before release, as partial previews
 * (SetList.json marks them isPartialPreview; in December 2026 it listed 24 cards of NAU, out
 * 2027-02-05, and 12 of MDD, out 2027-04-09, both already in AllPrintings). So the watch sees
 * previewed cards as soon as the next sync after MTGJSON adds them, and they're marked as
 * previews here. Scryfall's /sets endpoint showed the same preview counts. Nothing is scraped;
 * cards shown only on social media or in articles before either source has them don't appear.
 */
import { currentPriceSource } from '../utils/priceSource.js';
import db from '../db/connection.js';
import { deckProfile, matchNewCards } from '../../shared/newCardFit.js';
import { defaultPrintingOrderSql, sourceProvidersSql } from './pricingService.js';
import { addCardToDeck, DECK_BOARDS } from './deckService.js';
import { sendNewCardsAlert, isConfigured as ntfyConfigured } from './notificationService.js';
import { emit } from './eventBus.js';

const DEFAULT_DAYS = 60;
const MAX_CARDS = 4000;
const MAX_PARAMS = 900;
const today = () => new Date().toISOString().slice(0, 10);
const nowIso = () => new Date().toISOString().replace('T', ' ').slice(0, 19);

// Layouts that aren't cards you put in a deck
const NOT_CARDS = `('token', 'double_faced_token', 'emblem', 'art_series', 'vanguard', 'scheme', 'planar', 'reversible_card')`;
// Has a printing you can hold
const PAPER_SQL = `EXISTS (SELECT 1 FROM printings pp JOIN sets ss ON ss.code = pp.set_code
  WHERE pp.card_id = c.id AND COALESCE(ss.is_online_only, 0) = 0 AND COALESCE(ss.type, '') NOT IN ('memorabilia', 'token'))`;

// ---- Detection ---------------------------------------------------------------------------------

/** Date what's here by first paper release, so a fresh install's first sync isn't all "new". */
function seedBaseline() {
  const d = today();
  db.run(`INSERT OR IGNORE INTO seen_sets (code, name, release_date, first_seen_at)
          SELECT code, name, release_date, MIN(COALESCE(release_date, ?), ?) FROM sets`, [d, d]);
  db.run(`INSERT OR IGNORE INTO card_first_seen (name, set_code, first_seen_at, baseline)
          SELECT c.name,
                 (SELECT p.set_code FROM printings p JOIN sets s ON s.code = p.set_code
                   WHERE p.card_id = c.id ORDER BY s.is_online_only, s.release_date, p.set_code LIMIT 1),
                 MIN(COALESCE((SELECT MIN(s.release_date) FROM printings p JOIN sets s ON s.code = p.set_code
                                WHERE p.card_id = c.id AND s.is_online_only = 0), ?), ?),
                 1
          FROM cards c`, [d, d]);
}

/**
 * Record the sets and card names that weren't here before. Safe to run any time; only the first
 * run on an empty watch (a fresh install) seeds a baseline instead of flagging everything.
 * @returns {{ baseline: boolean, sets: string[], cards: number, at: string }}
 */
export function detectNewCards() {
  const at = nowIso();
  const hasCards = db.get(`SELECT 1 FROM cards LIMIT 1`);
  if (!hasCards) return { baseline: false, sets: [], cards: 0, at };
  const empty = !db.get(`SELECT 1 FROM card_first_seen LIMIT 1`);
  if (empty) {
    db.transaction(seedBaseline);
    return { baseline: true, sets: [], cards: 0, at };
  }
  return db.transaction(() => {
    const sets = db.all(`SELECT code, name, release_date FROM sets WHERE code NOT IN (SELECT code FROM seen_sets)`);
    const addSet = db.prepare(`INSERT OR IGNORE INTO seen_sets (code, name, release_date, first_seen_at) VALUES (?, ?, ?, ?)`);
    for (const s of sets) addSet.run(s.code, s.name, s.release_date, at);
    const info = db.run(
      `INSERT OR IGNORE INTO card_first_seen (name, set_code, first_seen_at, baseline)
       SELECT c.name,
              (SELECT p.set_code FROM printings p JOIN sets s ON s.code = p.set_code
                WHERE p.card_id = c.id ORDER BY s.is_online_only, s.release_date DESC, p.set_code LIMIT 1),
              ?, 0
       FROM cards c
       WHERE NOT EXISTS (SELECT 1 FROM card_first_seen f WHERE f.name = c.name)`,
      [at]
    );
    return { baseline: false, sets: sets.map((s) => s.code), cards: info.changes, at };
  });
}

// ---- Settings ----------------------------------------------------------------------------------

export function getWatchSettings(userId) {
  const row = db.get(`SELECT enabled, notify, last_viewed_at FROM new_card_watch WHERE user_id = ?`, [userId]);
  return {
    enabled: row ? !!row.enabled : true,
    notify: row ? !!row.notify : false,
    lastViewedAt: row?.last_viewed_at || null,
    // Alerts go to the user's notification channels, or the server's ntfy topic
    canNotify: ntfyConfigured() || !!db.get(`SELECT 1 FROM notification_channels WHERE user_id = ? AND enabled = 1 LIMIT 1`, [userId]),
  };
}

export function saveWatchSettings(userId, { enabled, notify } = {}) {
  const current = getWatchSettings(userId);
  const next = {
    enabled: typeof enabled === 'boolean' ? enabled : current.enabled,
    notify: typeof notify === 'boolean' ? notify : current.notify,
  };
  db.run(
    `INSERT INTO new_card_watch (user_id, enabled, notify) VALUES (?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET enabled = excluded.enabled, notify = excluded.notify`,
    [userId, next.enabled ? 1 : 0, next.notify ? 1 : 0]
  );
  invalidate(userId);
  return getWatchSettings(userId);
}

export function markViewed(userId) {
  db.run(
    `INSERT INTO new_card_watch (user_id, last_viewed_at) VALUES (?, ?)
     ON CONFLICT(user_id) DO UPDATE SET last_viewed_at = excluded.last_viewed_at`,
    [userId, nowIso()]
  );
}

export function dismissCard(userId, name, dismissed = true) {
  if (dismissed) db.run(`INSERT OR IGNORE INTO new_card_dismissals (user_id, card_name) VALUES (?, ?)`, [userId, String(name)]);
  else db.run(`DELETE FROM new_card_dismissals WHERE user_id = ? AND card_name = ?`, [userId, String(name)]);
  invalidate(userId);
}

export function muteDeck(userId, deckId, muted = true) {
  const deck = db.get(`SELECT id FROM decks WHERE id = ? AND user_id = ?`, [deckId, userId]);
  if (!deck) throw Object.assign(new Error('Deck not found'), { statusCode: 404 });
  if (muted) db.run(`INSERT OR IGNORE INTO new_card_deck_mutes (deck_id) VALUES (?)`, [deckId]);
  else db.run(`DELETE FROM new_card_deck_mutes WHERE deck_id = ?`, [deckId]);
  invalidate(userId);
}

// ---- Matching ----------------------------------------------------------------------------------

const cache = new Map();
function invalidate(userId) {
  cache.delete(userId);
}

function cutoffFor(days) {
  const d = Math.max(1, Math.min(3650, Number(days) || DEFAULT_DAYS));
  return { days: d, cutoff: new Date(Date.now() - d * 86400000).toISOString().slice(0, 10) };
}

function newCardsSince(cutoff, userId) {
  return db.all(
    `SELECT c.id as card_id, c.name, c.mana_cost, c.cmc, c.colors, c.color_identity, c.type_line, c.oracle_text,
            c.power, c.toughness, c.keywords, c.subtypes, c.legalities, c.layout,
            f.first_seen_at, f.set_code, f.baseline, s.name as set_name, s.release_date,
            (SELECT p.image_url FROM printings p WHERE p.card_id = c.id AND p.set_code = f.set_code AND p.image_url IS NOT NULL ORDER BY p.is_promo, p.id LIMIT 1) as image_url,
            (SELECT MIN(pr.price) FROM printings p JOIN prices pr ON pr.printing_uuid = p.uuid
              WHERE p.card_id = c.id AND pr.${sourceProvidersSql()} AND pr.price_type = 'normal') as price
     FROM card_first_seen f
     JOIN cards c ON c.name = f.name
     LEFT JOIN sets s ON s.code = f.set_code
     WHERE f.first_seen_at >= ?
       AND COALESCE(c.layout, '') NOT IN ${NOT_CARDS}
       AND c.name NOT LIKE 'A-%'
       AND ${PAPER_SQL}
       AND NOT EXISTS (SELECT 1 FROM new_card_dismissals d WHERE d.user_id = ? AND d.card_name = c.name)
     ORDER BY f.first_seen_at DESC, c.name
     LIMIT ${MAX_CARDS}`,
    [cutoff, userId]
  );
}

function userProfiles(userId) {
  const decks = db.all(
    `SELECT d.id, d.name, d.format, d.settings, d.updated_at,
            EXISTS (SELECT 1 FROM new_card_deck_mutes m WHERE m.deck_id = d.id) as muted
     FROM decks d WHERE d.user_id = ? ORDER BY d.updated_at DESC`,
    [userId]
  );
  const live = decks.filter((d) => !d.muted);
  const rows = [];
  for (let i = 0; i < live.length; i += MAX_PARAMS) {
    const chunk = live.slice(i, i + MAX_PARAMS).map((d) => d.id);
    rows.push(...db.all(
      `SELECT dc.deck_id, dc.quantity, dc.is_commander, dc.is_sideboard,
              COALESCE(dc.board_type, CASE WHEN dc.is_sideboard = 1 THEN 'sideboard' ELSE 'mainboard' END) as board_type,
              c.name, c.type_line, c.oracle_text, c.subtypes, c.keywords, c.color_identity, c.legalities, c.layout
       FROM deck_cards dc JOIN printings p ON p.id = dc.printing_id JOIN cards c ON c.id = p.card_id
       WHERE dc.deck_id IN (${chunk.map(() => '?').join(',')})`,
      chunk
    ));
  }
  const byDeck = new Map(live.map((d) => [d.id, []]));
  for (const r of rows) byDeck.get(r.deck_id)?.push(r);
  const profiles = live.map((d) => deckProfile(d, byDeck.get(d.id))).filter((p) => p.size > 0);
  return { decks, profiles };
}

/**
 * New cards first seen in the last `days` days that might fit the user's decks, best first.
 */
export function getNewCards(userId, { days = DEFAULT_DAYS } = {}) {
  const { days: d, cutoff } = cutoffFor(days);
  const stamp = db.get(
    `SELECT (SELECT MAX(first_seen_at) FROM card_first_seen) as seen,
            (SELECT MAX(updated_at) || ':' || COUNT(*) FROM decks WHERE user_id = ?) as decks,
            (SELECT COUNT(*) FROM deck_cards dc JOIN decks d ON d.id = dc.deck_id WHERE d.user_id = ?) as cards`,
    [userId, userId]
  );
  const key = JSON.stringify([cutoff, stamp, currentPriceSource().id]);
  const hit = cache.get(userId);
  if (hit && hit.key === key) return hit.value;

  const cards = newCardsSince(cutoff, userId);
  const { decks, profiles } = userProfiles(userId);
  const matches = matchNewCards(cards, profiles);
  const d0 = today();
  const value = {
    days: d,
    since: cutoff,
    scanned: cards.length,
    decks: decks.map((x) => ({ id: x.id, name: x.name, format: x.format, muted: !!x.muted })),
    sets: db.all(
      `SELECT ss.code, ss.name, ss.release_date, ss.first_seen_at,
              (SELECT COUNT(*) FROM card_first_seen f WHERE f.set_code = ss.code AND f.baseline = 0) as new_cards
       FROM seen_sets ss WHERE ss.first_seen_at >= ? OR ss.release_date >= ?
       ORDER BY ss.release_date DESC LIMIT 30`,
      [cutoff, cutoff]
    ),
    cards: matches.map(({ card, fits }) => ({
      card_id: card.card_id,
      name: card.name,
      mana_cost: card.mana_cost,
      type_line: card.type_line,
      oracle_text: card.oracle_text,
      image_url: card.image_url,
      set_code: card.set_code,
      set_name: card.set_name,
      release_date: card.release_date,
      first_seen_at: card.first_seen_at,
      preview: !!card.release_date && card.release_date > d0,
      price: card.price,
      fits: fits.map((f) => ({ deck_id: f.deck_id, deck_name: f.deck_name, format: f.format, score: f.score, reasons: f.reasons, summary: f.summary })),
    })),
  };
  cache.set(userId, { key, value });
  return value;
}

/** The nav badge: fitting cards that arrived since the user last opened the page. */
export function getSummary(userId) {
  const settings = getWatchSettings(userId);
  if (!settings.enabled) return { enabled: false, count: 0 };
  const result = getNewCards(userId);
  const since = settings.lastViewedAt || result.since;
  const count = result.cards.filter((c) => String(c.first_seen_at) > since).length;
  return { enabled: true, count, lastViewedAt: settings.lastViewedAt };
}

/**
 * Add a new card to one of the user's decks (maybeboard or mainboard), in its cheapest playable
 * printing.
 */
export function addToDeck(userId, deckId, cardName, board = 'maybeboard') {
  if (!DECK_BOARDS.includes(board)) throw Object.assign(new Error('Unknown board'), { statusCode: 400 });
  const card = db.get(`SELECT id FROM cards WHERE name = ?`, [String(cardName)]);
  if (!card) throw Object.assign(new Error('Card not found'), { statusCode: 404 });
  const printing = db.get(`SELECT p.id FROM printings p WHERE p.card_id = ? ORDER BY ${defaultPrintingOrderSql()} LIMIT 1`, [card.id]);
  if (!printing) throw Object.assign(new Error('Card has no printings'), { statusCode: 404 });
  addCardToDeck(deckId, userId, printing.id, 1, board === 'sideboard', false, board);
  invalidate(userId);
  return { deckId, printingId: printing.id, board };
}

// ---- After a sync ------------------------------------------------------------------------------

/** Detect new cards, then tell users who asked for alerts how many may fit their decks. */
export async function runWatch({ notify = true } = {}) {
  const result = detectNewCards();
  cache.clear();
  if (result.cards || result.sets.length) {
    console.log(`✓ New-card watch: ${result.cards} new card(s), ${result.sets.length} new set(s)${result.sets.length ? ` (${result.sets.join(', ')})` : ''}`);
  }
  if (!notify || !result.cards) return result;

  const users = db.all(`SELECT u.id, u.username FROM users u JOIN new_card_watch w ON w.user_id = u.id WHERE w.enabled = 1 AND w.notify = 1`);
  for (const user of users) {
    try {
      const fresh = getNewCards(user.id).cards.filter((c) => String(c.first_seen_at) >= result.at);
      if (!fresh.length) continue;
      const byDeck = new Map();
      for (const c of fresh) {
        for (const f of c.fits) {
          if (!byDeck.has(f.deck_id)) byDeck.set(f.deck_id, { deck_id: f.deck_id, deck_name: f.deck_name, cards: [] });
          byDeck.get(f.deck_id).cards.push(c.name);
        }
      }
      const matches = [...byDeck.values()].sort((a, b) => b.cards.length - a.cards.length);
      const decks = matches.slice(0, 3).map((m) => m.deck_name);
      emit(user.id, 'newcards.fit_decks', { set_code: result.sets[0] || null, sets: result.sets, count: fresh.length, matches }, {
        fallback: () => sendNewCardsAlert({ username: user.username, count: fresh.length, decks, sets: result.sets }),
      });
    } catch (error) {
      console.error(`New-card alert for ${user.username} failed:`, error.message);
    }
  }
  return result;
}

// ---- Backup ------------------------------------------------------------------------------------

export function watchForBackup(userIds, deckIds) {
  const inJson = 'IN (SELECT value FROM json_each(?))';
  return {
    new_card_watch: userIds.length ? db.all(`SELECT user_id, enabled, notify, last_viewed_at FROM new_card_watch WHERE user_id ${inJson}`, [JSON.stringify(userIds)]) : [],
    new_card_dismissals: userIds.length ? db.all(`SELECT user_id, card_name, created_at FROM new_card_dismissals WHERE user_id ${inJson}`, [JSON.stringify(userIds)]) : [],
    new_card_deck_mutes: deckIds.length ? db.all(`SELECT deck_id, created_at FROM new_card_deck_mutes WHERE deck_id ${inJson}`, [JSON.stringify(deckIds)]) : [],
  };
}

/** Watch settings, dismissals and muted decks from a backup. Adds and updates, never deletes. */
export function restoreWatch(data, { userId = null, restoredUserIds = [], deckIdMap = new Map() } = {}, errors = []) {
  let restored = 0;
  const mine = (r) => restoredUserIds.includes(r.user_id);
  for (const r of (data.new_card_watch || []).filter(mine)) {
    try {
      db.run(
        `INSERT INTO new_card_watch (user_id, enabled, notify, last_viewed_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET enabled = excluded.enabled, notify = excluded.notify, last_viewed_at = excluded.last_viewed_at`,
        [userId || r.user_id, r.enabled ? 1 : 0, r.notify ? 1 : 0, r.last_viewed_at ?? null]
      );
      restored++;
    } catch (e) {
      errors.push(`New-card watch: ${e.message}`);
    }
  }
  for (const r of (data.new_card_dismissals || []).filter(mine)) {
    try {
      db.run(`INSERT OR IGNORE INTO new_card_dismissals (user_id, card_name, created_at) VALUES (?, ?, COALESCE(?, CURRENT_TIMESTAMP))`,
        [userId || r.user_id, String(r.card_name), r.created_at ?? null]);
      restored++;
    } catch (e) {
      errors.push(`New-card dismissal ${r.card_name}: ${e.message}`);
    }
  }
  for (const r of data.new_card_deck_mutes || []) {
    const deckId = deckIdMap.get(r.deck_id);
    if (!deckId) continue;
    try {
      db.run(`INSERT OR IGNORE INTO new_card_deck_mutes (deck_id, created_at) VALUES (?, COALESCE(?, CURRENT_TIMESTAMP))`, [deckId, r.created_at ?? null]);
      restored++;
    } catch (e) {
      errors.push(`Muted deck: ${e.message}`);
    }
  }
  cache.clear();
  return restored;
}
