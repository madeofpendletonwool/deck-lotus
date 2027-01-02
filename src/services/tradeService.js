/**
 * The trade evaluator: two sides, "I give" and "I get", valued per provider and finish, with
 * warnings about what a trade does to your decks. Trades are saved as proposed; completing one
 * takes the give side out of the collection and adds the get side, then puts the new copies into
 * decks that were missing them.
 */
import db from '../db/connection.js';
import { BOARD_SQL } from '../db/ownership.js';
import { defaultPrintingOrderSql } from './pricingService.js';
import { parseDeckList } from './importService.js';
import { wantedCards } from './sellService.js';
import { tradeTotals, giveWarnings, PROVIDER_LABELS, USD_PROVIDERS } from '../../shared/exchange.js';
import {
  badRequest, chunked, ph, parseFinish, parseQuantity, findPrinting, removeOwnedCopies, addOwnedCopies,
  pricesFor, marketPrice, handOutFree,
} from './exchangeCommon.js';

const PROVIDERS = Object.keys(PROVIDER_LABELS);
const STATUSES = new Set(['proposed', 'done', 'cancelled']);
const MAX_ITEMS = 500;

function cleanItems(items) {
  if (!Array.isArray(items)) throw badRequest('items must be a list');
  if (items.length > MAX_ITEMS) throw badRequest(`At most ${MAX_ITEMS} cards in a trade`);
  return items.map((item) => {
    const printing = findPrinting(item);
    return {
      side: item.side === 'get' ? 'get' : 'give',
      printing,
      finish: parseFinish(item.finish),
      quantity: parseQuantity(item.quantity ?? 1),
    };
  });
}

/**
 * Value a list of items and work out its warnings: { items, totals }. Each item gets its printing,
 * prices per provider, and `warnings` (give side: decks that use the card, last copies; get side:
 * decks missing it, your shopping list).
 */
export function evaluateItems(userId, rawItems, provider = 'tcgplayer') {
  const items = rawItems.map((i) => (i.printing ? i : cleanItems([i])[0]));
  const prices = pricesFor(items.map((i) => i.printing.uuid));
  const cardIds = [...new Set(items.map((i) => i.printing.card_id))];

  // Per card: copies owned, lent, and which decks hold or miss it
  const owned = new Map();
  const lent = new Map();
  const decks = new Map();
  if (cardIds.length) {
    for (const r of chunked(cardIds, (c) => db.all(
      `SELECT p.card_id, SUM(op.quantity) AS n FROM owned_printings op JOIN printings p ON p.id = op.printing_id
       WHERE op.user_id = ? AND p.card_id IN (${ph(c)}) GROUP BY p.card_id`, [userId, ...c]))) owned.set(r.card_id, r.n);
    for (const r of chunked(cardIds, (c) => db.all(
      `SELECT p.card_id, SUM(l.quantity) AS n FROM card_loans l JOIN printings p ON p.uuid = l.printing_uuid
       WHERE l.user_id = ? AND l.returned_at IS NULL AND p.card_id IN (${ph(c)}) GROUP BY p.card_id`, [userId, ...c]))) lent.set(r.card_id, r.n);
    for (const r of chunked(cardIds, (c) => db.all(
      `SELECT p.card_id, d.id, d.name, SUM(dc.quantity) AS listed, SUM(dc.owned_quantity) AS held, SUM(dc.proxy_quantity) AS proxied
       FROM deck_cards dc JOIN decks d ON d.id = dc.deck_id JOIN printings p ON p.id = dc.printing_id
       WHERE d.user_id = ? AND p.card_id IN (${ph(c)}) AND ${BOARD_SQL} != 'maybeboard'
       GROUP BY p.card_id, d.id ORDER BY d.created_at, d.id`, [userId, ...c]))) {
      if (!decks.has(r.card_id)) decks.set(r.card_id, []);
      decks.get(r.card_id).push({ deck_id: r.id, name: r.name, held: r.held || 0, missing: Math.max(0, r.listed - (r.held || 0) - (r.proxied || 0)) });
    }
  }
  const wanted = items.some((i) => i.side === 'get') ? wantedCards(userId) : new Map();

  // Copies of a card given across several rows of the trade add up for the "last copy" check
  const giving = new Map();
  for (const i of items) if (i.side === 'give') giving.set(i.printing.card_id, (giving.get(i.printing.card_id) || 0) + i.quantity);

  const out = items.map((i) => {
    const cardId = i.printing.card_id;
    const cardDecks = decks.get(cardId) || [];
    let warnings;
    if (i.side === 'give') {
      warnings = giveWarnings({ name: i.printing.name, owned: owned.get(cardId) || 0, lent: lent.get(cardId) || 0, giving: giving.get(cardId), decks: cardDecks });
    } else {
      const short = cardDecks.filter((d) => d.missing > 0);
      warnings = short.map((d) => `Fills ${d.missing === 1 ? 'a missing slot' : `${d.missing} missing slots`} in ${d.name}`);
      if (!short.length && wanted.has(cardId)) warnings.push('On your shopping list');
      if (!short.length && (owned.get(cardId) || 0) > 0) warnings.push(`You already have ${owned.get(cardId)}`);
    }
    return {
      side: i.side,
      finish: i.finish,
      quantity: i.quantity,
      printing_id: i.printing.id,
      printing_uuid: i.printing.uuid,
      card_id: cardId,
      name: i.printing.name,
      set_code: i.printing.set_code,
      collector_number: i.printing.collector_number,
      rarity: i.printing.rarity,
      image_url: i.printing.image_url,
      prices: prices.get(i.printing.uuid) || {},
      owned: owned.get(cardId) || 0,
      warnings,
      good: i.side === 'get' && cardDecks.some((d) => d.missing > 0),
    };
  });
  return { items: out, totals: tradeTotals(out, PROVIDERS.includes(provider) ? provider : 'tcgplayer') };
}

/**
 * Turn pasted lines ("2 Lightning Bolt (M10) 146 *F*", "Sol Ring [CMR]", "Mana Crypt") into items
 * for one side. The printing is the set and number given, or the set, or the default printing.
 * Returns { items, unresolved: [line names] }.
 */
export function resolveLines(text, side = 'get') {
  if (typeof text !== 'string' || text.length > 100000) throw badRequest('Paste a list of cards');
  const entries = parseDeckList(text);
  if (entries.length > MAX_ITEMS) throw badRequest(`At most ${MAX_ITEMS} lines`);
  const byName = db.prepare(`SELECT id FROM cards WHERE name = ? COLLATE NOCASE LIMIT 1`);
  const byFace = db.prepare(`SELECT id FROM cards WHERE name LIKE ? || ' // %' COLLATE NOCASE LIMIT 1`);
  const exact = db.prepare(`SELECT id FROM printings WHERE card_id = ? AND set_code = ? AND collector_number = ? ORDER BY id LIMIT 1`);
  const inSet = db.prepare(`SELECT p.id FROM printings p WHERE p.card_id = ? AND p.set_code = ? ORDER BY ${defaultPrintingOrderSql()} LIMIT 1`);
  const fallback = db.prepare(`SELECT p.id FROM printings p WHERE p.card_id = ? ORDER BY ${defaultPrintingOrderSql()} LIMIT 1`);
  const items = [];
  const unresolved = [];
  for (const e of entries) {
    const card = byName.get(e.name) || byFace.get(e.name);
    if (!card) {
      unresolved.push(e.name);
      continue;
    }
    const set = e.setCode ? String(e.setCode).toUpperCase() : null;
    const printing = (set && e.collectorNumber && exact.get(card.id, set, String(e.collectorNumber)))
      || (set && inSet.get(card.id, set)) || fallback.get(card.id);
    if (!printing) {
      unresolved.push(e.name);
      continue;
    }
    items.push({ side: side === 'give' ? 'give' : 'get', printingId: printing.id, finish: e.isFoil ? 'foil' : 'nonfoil', quantity: Math.max(1, e.quantity || 1) });
  }
  return { items, unresolved };
}

/** Owned printings matching a name, with copies on hand, for the give side's "from my inventory" picker. */
export function searchOwned(userId, query) {
  const q = String(query || '').trim();
  if (q.length < 2) return [];
  return db.all(
    `SELECT p.id AS printing_id, p.uuid AS printing_uuid, p.card_id, c.name, p.set_code, p.collector_number, p.image_url,
            op.finish, op.quantity,
            op.quantity - COALESCE((SELECT SUM(l.quantity) FROM card_loans l WHERE l.user_id = ? AND l.returned_at IS NULL
              AND l.printing_uuid = p.uuid AND l.finish = op.finish), 0) AS on_hand
     FROM (SELECT printing_id, finish, SUM(quantity) AS quantity FROM owned_printings WHERE user_id = ? GROUP BY printing_id, finish) op
     JOIN printings p ON p.id = op.printing_id JOIN cards c ON c.id = p.card_id
     WHERE c.name LIKE ?
     ORDER BY CASE WHEN c.name LIKE ? THEN 0 ELSE 1 END, c.name, p.set_code, op.finish
     LIMIT 40`,
    [userId, userId, `%${q}%`, `${q}%`]
  );
}

// ---------------------------------------------------------------------------
// Saved trades
// ---------------------------------------------------------------------------

function tradeRow(userId, id) {
  const t = db.get(`SELECT * FROM trades WHERE id = ? AND user_id = ?`, [Number(id), userId]);
  if (!t) throw badRequest('Trade not found', 404);
  return t;
}

function storedItems(tradeId) {
  return db.all(`SELECT * FROM trade_items WHERE trade_id = ? ORDER BY side DESC, id`, [tradeId]);
}

/** One saved trade with its items valued now (and, once done, at the time it was done). */
export function getTrade(userId, id) {
  const t = tradeRow(userId, id);
  const stored = storedItems(t.id);
  const live = [];
  const missing = [];
  for (const s of stored) {
    try {
      live.push({ side: s.side, printing: findPrinting({ printingUuid: s.printing_uuid }), finish: s.finish, quantity: s.quantity, stored: s });
    } catch {
      missing.push({ side: s.side, name: s.card_name, finish: s.finish, quantity: s.quantity });
    }
  }
  const evaluated = evaluateItems(userId, live, t.provider);
  evaluated.items.forEach((item, i) => { item.unit_price = live[i].stored.unit_price; item.id = live[i].stored.id; });
  return { ...t, ...evaluated, missing };
}

/** Saved trades, newest first, with each side's value in the trade's provider. */
export function listTrades(userId) {
  const trades = db.all(`SELECT * FROM trades WHERE user_id = ? ORDER BY CASE status WHEN 'proposed' THEN 0 ELSE 1 END, updated_at DESC, id DESC`, [userId]);
  return trades.map((t) => {
    const { totals, items } = getTrade(userId, t.id);
    return {
      ...t,
      give: totals.give.byProvider[t.provider]?.total ?? 0,
      get: totals.get.byProvider[t.provider]?.total ?? 0,
      difference: totals.difference,
      percent: totals.percent,
      giveCards: items.filter((i) => i.side === 'give').reduce((n, i) => n + i.quantity, 0),
      getCards: items.filter((i) => i.side === 'get').reduce((n, i) => n + i.quantity, 0),
      preview: items.slice(0, 4).map((i) => i.name),
    };
  });
}

function writeItems(tradeId, items) {
  db.run(`DELETE FROM trade_items WHERE trade_id = ?`, [tradeId]);
  const insert = db.prepare(`INSERT INTO trade_items (trade_id, side, printing_uuid, card_name, finish, quantity) VALUES (?, ?, ?, ?, ?, ?)`);
  for (const i of items) insert.run(tradeId, i.side, i.printing.uuid, i.printing.name, i.finish, i.quantity);
}

const text = (v, max) => (v == null || v === '' ? null : String(v).trim().slice(0, max) || null);

/** Save a new proposed trade: { name?, counterparty?, provider?, notes?, items } */
export function createTrade(userId, body = {}) {
  const items = cleanItems(body.items || []);
  const provider = PROVIDERS.includes(body.provider) ? body.provider : 'tcgplayer';
  return db.transaction(() => {
    const info = db.run(
      `INSERT INTO trades (user_id, name, counterparty, provider, notes) VALUES (?, ?, ?, ?, ?)`,
      [userId, text(body.name, 80), text(body.counterparty, 60), provider, text(body.notes, 1000)]
    );
    writeItems(info.lastInsertRowid, items);
    return getTrade(userId, info.lastInsertRowid);
  });
}

/** Change a proposed trade (any field, or replace its items), or set its status to cancelled/proposed. */
export function updateTrade(userId, id, body = {}) {
  return db.transaction(() => {
    const t = tradeRow(userId, id);
    if (t.status === 'done' && ('items' in body || 'status' in body)) throw badRequest('A completed trade can only have its name and notes changed');
    const sets = [];
    const params = [];
    if ('name' in body) { sets.push('name = ?'); params.push(text(body.name, 80)); }
    if ('counterparty' in body) { sets.push('counterparty = ?'); params.push(text(body.counterparty, 60)); }
    if ('notes' in body) { sets.push('notes = ?'); params.push(text(body.notes, 1000)); }
    if ('provider' in body && PROVIDERS.includes(body.provider)) { sets.push('provider = ?'); params.push(body.provider); }
    if ('status' in body) {
      if (!STATUSES.has(body.status) || body.status === 'done') throw badRequest('Use complete to finish a trade');
      sets.push('status = ?');
      params.push(body.status);
    }
    sets.push('updated_at = CURRENT_TIMESTAMP');
    db.run(`UPDATE trades SET ${sets.join(', ')} WHERE id = ?`, [...params, t.id]);
    if ('items' in body) writeItems(t.id, cleanItems(body.items));
    return getTrade(userId, t.id);
  });
}

export function deleteTrade(userId, id) {
  const t = tradeRow(userId, id);
  db.run(`DELETE FROM trades WHERE id = ?`, [t.id]);
  return { deleted: true };
}

/**
 * Complete a trade: the give side leaves the collection (decks give up copies that are gone, newest
 * first), the get side is added, and new copies go into decks that were missing them, oldest first.
 * Each item's value at that moment is stored. Fails as a whole if you don't have a given copy on hand.
 */
export function completeTrade(userId, id) {
  return db.transaction(() => {
    const t = tradeRow(userId, id);
    if (t.status === 'done') throw badRequest('That trade is already done');
    const stored = storedItems(t.id);
    if (!stored.length) throw badRequest('The trade has no cards');
    const prices = pricesFor(stored.map((s) => s.printing_uuid));
    const setPrice = db.prepare(`UPDATE trade_items SET unit_price = ? WHERE id = ?`);
    const filled = [];
    // Give first, so a card on both sides (swapping printings) can't go short in between
    for (const s of [...stored].sort((a, b) => (a.side === 'give' ? 0 : 1) - (b.side === 'give' ? 0 : 1))) {
      const printing = findPrinting({ printingUuid: s.printing_uuid });
      const p = prices.get(s.printing_uuid);
      // The trade's own store first, then the others that use its currency
      const others = t.provider === 'cardmarket' ? [] : USD_PROVIDERS;
      setPrice.run(marketPrice(p?.[t.provider] ? { [t.provider]: p[t.provider] } : p, s.finish, [t.provider, ...others]), s.id);
      if (s.side === 'give') {
        removeOwnedCopies(userId, printing, s.finish, s.quantity);
      } else {
        addOwnedCopies(userId, printing, s.finish, s.quantity);
        // Proxied slots count too: a real copy replaces a proxy (migration 026's triggers)
        const short = db.all(
          `SELECT d.id, SUM(dc.quantity - dc.owned_quantity) AS missing
           FROM deck_cards dc JOIN decks d ON d.id = dc.deck_id JOIN printings p ON p.id = dc.printing_id
           WHERE d.user_id = ? AND p.card_id = ? AND ${BOARD_SQL} != 'maybeboard'
           GROUP BY d.id HAVING missing > 0 ORDER BY d.created_at, d.id`,
          [userId, printing.card_id]
        );
        for (const [deckId, n] of handOutFree(userId, printing.card_id, short.map((r) => [r.id, r.missing]))) {
          filled.push({ deck_id: deckId, card: printing.name, quantity: n });
        }
      }
    }
    db.run(`UPDATE trades SET status = 'done', completed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [t.id]);
    const names = new Map(filled.length ? chunked([...new Set(filled.map((f) => f.deck_id))], (c) => db.all(`SELECT id, name FROM decks WHERE id IN (${ph(c)})`, c)).map((d) => [d.id, d.name]) : []);
    return { trade: getTrade(userId, t.id), filled: filled.map((f) => ({ ...f, deck: names.get(f.deck_id) })) };
  });
}
