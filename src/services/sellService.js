/**
 * The sell list ("what should I sell?"), recorded sales, the exchange settings, and matching spare
 * copies between users of the same instance.
 *
 * Spare copies of a card = owned − held by your decks and cubes − lent out − a keep-buffer (the
 * per-user `sell_keep` setting: keep 0, 1, a playset of 4, or any number). The arithmetic is
 * computeSpares in shared/exchange.js.
 */
import db from '../db/connection.js';
import { currentPriceSource } from '../utils/priceSource.js';
import { legacyCurrency, toCurrentCurrency } from './exchangeRateService.js';
import { ownedPriceSql } from './pricingService.js';
import { BOARD_SQL } from '../db/ownership.js';
import { getShoppingList } from './shoppingService.js';
import { computeSpares, parseKeep, matchWants } from '../../shared/exchange.js';
import { LEGACY_CURRENCY } from '../../shared/currency.js';
import {
  badRequest, chunked, ph, parseFinish, parseQuantity, findPrinting, removeOwnedCopies, pricesFor, marketPrice,
} from './exchangeCommon.js';

/** EDHREC rank at or under this counts as a format staple on the sell list. */
export const STAPLE_RANK = 1000;

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export function getExchangeSettings(userId) {
  const row = db.get(`SELECT sell_keep, share_spares FROM users WHERE id = ?`, [userId]);
  return { sellKeep: parseKeep(row?.sell_keep), shareSpares: !!row?.share_spares };
}

export function updateExchangeSettings(userId, body = {}) {
  if ('sellKeep' in body) db.run(`UPDATE users SET sell_keep = ? WHERE id = ?`, [parseKeep(body.sellKeep), userId]);
  if ('shareSpares' in body) db.run(`UPDATE users SET share_spares = ? WHERE id = ?`, [body.shareSpares ? 1 : 0, userId]);
  return getExchangeSettings(userId);
}

// ---------------------------------------------------------------------------
// Spares
// ---------------------------------------------------------------------------

/**
 * Every card the user has spare copies of, with the copies to sell (most valuable first).
 * cardIds limits it to those cards (for matching). keep overrides the saved keep-buffer.
 *
 * Returns { keep, cards: [{ card_id, name, type_line, edhrec_rank, staple, owned, lent, held,
 * spare, value, copies: [{ printing_id, printing_uuid, set_code, set_name, collector_number,
 * rarity, finish, quantity, lent, spare, price, image_url, tcgplayer_product_id }] }] }
 */
export function getSpares(userId, { cardIds = null, keep = null } = {}) {
  const buffer = keep == null ? getExchangeSettings(userId).sellKeep : parseKeep(keep);
  const only = cardIds ? [...new Set(cardIds.map(Number))].filter(Number.isInteger) : null;
  if (only && !only.length) return { keep: buffer, cards: [] };

  const ownedSql = (filter) => `
    SELECT p.card_id, p.id AS printing_id, p.uuid AS printing_uuid, p.set_code, p.collector_number, p.rarity,
           p.image_url, p.tcgplayer_product_id, s.name AS set_name, op.finish, op.quantity,
           ${ownedPriceSql()} AS price
    FROM (SELECT printing_id, finish, SUM(quantity) AS quantity FROM owned_printings
          WHERE user_id = ? GROUP BY printing_id, finish HAVING SUM(quantity) > 0) op
    JOIN printings p ON p.id = op.printing_id
    LEFT JOIN sets s ON s.code = p.set_code
    ${filter}`;
  const owned = only
    ? chunked(only, (c) => db.all(ownedSql(`WHERE p.card_id IN (${ph(c)})`), [userId, ...c]))
    : db.all(ownedSql(''), [userId]);
  if (!owned.length) return { keep: buffer, cards: [] };

  const lent = new Map(db.all(
    `SELECT printing_uuid || ':' || finish AS k, SUM(quantity) AS n FROM card_loans
     WHERE user_id = ? AND returned_at IS NULL GROUP BY printing_uuid, finish`, [userId]
  ).map((r) => [r.k, r.n]));
  const assigned = new Map(db.all(
    `SELECT p.card_id, SUM(dc.owned_quantity) AS held FROM deck_cards dc
     JOIN decks d ON d.id = dc.deck_id JOIN printings p ON p.id = dc.printing_id
     WHERE d.user_id = ? AND dc.owned_quantity > 0 AND ${BOARD_SQL} != 'maybeboard' GROUP BY p.card_id`, [userId]
  ).map((r) => [r.card_id, r.held]));

  const byCard = new Map();
  for (const r of owned) {
    if (!byCard.has(r.card_id)) byCard.set(r.card_id, []);
    byCard.get(r.card_id).push({ ...r, rarity: r.rarity ? r.rarity.toLowerCase() : null, lent: lent.get(`${r.printing_uuid}:${r.finish}`) || 0 });
  }

  const results = [];
  for (const [cardId, copies] of byCard) {
    const s = computeSpares(copies, { assigned: assigned.get(cardId) || 0, keep: buffer });
    if (!s.spare) continue;
    const spareCopies = s.copies.filter((c) => c.spare > 0).map(({ card_id, available, ...c }) => c);
    results.push({
      card_id: cardId, owned: s.owned, lent: s.lent, held: s.held, spare: s.spare,
      value: Math.round(spareCopies.reduce((n, c) => n + (c.price || 0) * c.spare, 0) * 100) / 100,
      copies: spareCopies,
    });
  }
  const ids = results.map((r) => r.card_id);
  const cards = new Map(chunked(ids, (c) => db.all(
    `SELECT id, name, type_line, mana_cost, colors, edhrec_rank FROM cards WHERE id IN (${ph(c)})`, c)).map((c) => [c.id, c]));
  for (const r of results) {
    const c = cards.get(r.card_id) || {};
    Object.assign(r, { name: c.name, type_line: c.type_line, mana_cost: c.mana_cost, colors: c.colors, edhrec_rank: c.edhrec_rank ?? null });
    r.staple = c.edhrec_rank != null && c.edhrec_rank <= STAPLE_RANK;
  }
  results.sort((a, b) => b.value - a.value || String(a.name).localeCompare(String(b.name)));
  return { keep: buffer, stapleRank: STAPLE_RANK, cards: results };
}

// ---------------------------------------------------------------------------
// Sales
// ---------------------------------------------------------------------------

const CHANNELS = new Set(['tcgplayer', 'cardkingdom', 'manapool', 'local', 'trade', 'other']);

/**
 * Mark copies as sold: they leave the collection (only copies on hand; lent ones can't be sold) and
 * each item is recorded in card_sales with the price it went for, when given, and the market price
 * at the time, both in the price source's currency. { items: [{ printingId | printingUuid, finish, quantity, unitPrice? }], channel?, notes? }
 */
export function markSold(userId, body = {}) {
  const items = Array.isArray(body.items) ? body.items : [];
  if (!items.length || items.length > 2000) throw badRequest('items must be a list of 1 to 2000 copies');
  const channel = CHANNELS.has(body.channel) ? body.channel : null;
  const notes = body.notes ? String(body.notes).slice(0, 500) : null;
  return db.transaction(() => {
    const resolved = items.map((item) => ({
      printing: findPrinting(item),
      finish: parseFinish(item.finish),
      quantity: parseQuantity(item.quantity ?? 1),
      unitPrice: item.unitPrice == null || item.unitPrice === '' ? null : Math.max(0, Number(item.unitPrice)),
    }));
    if (resolved.some((r) => r.unitPrice != null && !Number.isFinite(r.unitPrice))) throw badRequest('unitPrice must be a number');
    const prices = pricesFor(resolved.map((r) => r.printing.uuid));
    const insert = db.prepare(
      `INSERT INTO card_sales (user_id, printing_uuid, card_name, finish, quantity, unit_price, market_price, currency, channel, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    let copies = 0;
    let total = 0;
    for (const r of resolved) {
      removeOwnedCopies(userId, r.printing, r.finish, r.quantity);
      insert.run(userId, r.printing.uuid, r.printing.name, r.finish, r.quantity, r.unitPrice, marketPrice(prices.get(r.printing.uuid), r.finish), currentPriceSource().currency, channel, notes);
      copies += r.quantity;
      if (r.unitPrice != null) total += r.unitPrice * r.quantity;
    }
    return { sold: copies, total: Math.round(total * 100) / 100, cardIds: [...new Set(resolved.map((r) => r.printing.card_id))] };
  });
}

/** Recorded sales, newest first, with realized totals in the price source's currency:
 * { sales, totals: { copies, revenue, market } }. Each sale keeps its own currency; a market price from
 * before currencies were recorded is dollars, whatever the user says their own amounts were. */
export function listSales(userId, { limit = 500 } = {}) {
  const sales = db.all(
    `SELECT s.id, s.printing_uuid, s.card_name AS name, s.finish, s.quantity, s.unit_price, s.market_price, s.currency, s.channel,
            s.sold_at, s.notes, p.set_code, p.collector_number, p.image_url, p.card_id
     FROM card_sales s LEFT JOIN printings p ON p.id = (SELECT MIN(id) FROM printings WHERE uuid = s.printing_uuid)
     WHERE s.user_id = ? ORDER BY s.sold_at DESC, s.id DESC LIMIT ?`,
    [userId, Math.min(Math.max(Number(limit) || 500, 1), 5000)]
  );
  const legacy = legacyCurrency(userId);
  const toCurrent = toCurrentCurrency();
  for (const s of sales) {
    s.market_currency = s.currency || LEGACY_CURRENCY;
    s.currency ||= legacy;
  }
  const totals = sales.reduce((t, s) => {
    t.copies += s.quantity;
    if (s.unit_price != null) t.revenue += (toCurrent(s.unit_price, s.currency) ?? 0) * s.quantity;
    if (s.market_price != null) t.market += (toCurrent(s.market_price, s.market_currency) ?? 0) * s.quantity;
    return t;
  }, { copies: 0, revenue: 0, market: 0 });
  totals.revenue = Math.round(totals.revenue * 100) / 100;
  totals.market = Math.round(totals.market * 100) / 100;
  return { sales, totals };
}

/** Change the recorded price or notes of a sale. */
export function updateSale(userId, id, body = {}) {
  const sale = db.get(`SELECT id FROM card_sales WHERE id = ? AND user_id = ?`, [Number(id), userId]);
  if (!sale) throw badRequest('Sale not found', 404);
  if ('unitPrice' in body) {
    const v = body.unitPrice == null || body.unitPrice === '' ? null : Number(body.unitPrice);
    if (v != null && (!Number.isFinite(v) || v < 0)) throw badRequest('unitPrice must be a number');
    db.run(`UPDATE card_sales SET unit_price = ? WHERE id = ?`, [v, sale.id]);
  }
  if ('notes' in body) db.run(`UPDATE card_sales SET notes = ? WHERE id = ?`, [body.notes ? String(body.notes).slice(0, 500) : null, sale.id]);
  return { ok: true };
}

/** Delete a sale record. The copies stay sold; add them back in the inventory if that was a mistake. */
export function deleteSale(userId, id) {
  const info = db.run(`DELETE FROM card_sales WHERE id = ? AND user_id = ?`, [Number(id), userId]);
  if (!info.changes) throw badRequest('Sale not found', 404);
  return { deleted: true };
}

// ---------------------------------------------------------------------------
// Matching between users (opt-in)
// ---------------------------------------------------------------------------

/** Cards the user's decks want more copies of than they own (mainboards and sideboards): Map card_id → copies. */
export function wantedCards(userId) {
  const { cards } = getShoppingList(userId);
  const out = new Map();
  for (const c of cards) {
    const demand = c.decks.reduce((n, d) => n + d.main + d.side, 0);
    const need = demand - (c.owned || 0);
    if (need > 0) out.set(c.card_id, need);
  }
  return out;
}

function sharingUsers(exceptId) {
  return db.all(`SELECT id, username FROM users WHERE share_spares = 1 AND id != ?`, [exceptId]);
}

function cardInfo(ids) {
  return new Map(chunked(ids, (c) => db.all(
    `SELECT c.id, c.name, c.type_line, c.mana_cost,
            (SELECT image_url FROM printings WHERE card_id = c.id AND image_url IS NOT NULL ORDER BY id LIMIT 1) AS image_url
     FROM cards c WHERE c.id IN (${ph(c)})`, c)).map((c) => [c.id, c]));
}

/**
 * "Who has my wants" and "who wants my spares", over users who turned on sharing. Nothing but the
 * overlap is returned: never anyone's whole collection or deck list. It goes both ways: until you
 * share too, you only see how many people do.
 */
export function getMatches(userId) {
  const me = getExchangeSettings(userId);
  const others = sharingUsers(userId);
  if (!me.shareSpares) return { sharing: false, sharingUsers: others.length, theyHave: [], theyWant: [] };

  // Their spare copies of the cards I want
  const wants = wantedCards(userId);
  const offers = [];
  if (wants.size) {
    for (const u of others) {
      for (const c of getSpares(u.id, { cardIds: [...wants.keys()] }).cards) {
        offers.push({ user: u.username, card_id: c.card_id, spare: Math.min(c.spare, wants.get(c.card_id)) }); // no more than asked about
      }
    }
  }
  const haveMine = matchWants(wants, offers);

  // My spare copies of the cards they want
  const mine = new Map(getSpares(userId).cards.map((c) => [c.card_id, c.spare]));
  const theirWants = [];
  if (mine.size) {
    for (const u of others) {
      for (const [cardId, need] of wantedCards(u.id)) {
        if (mine.has(cardId)) theirWants.push({ user: u.username, card_id: cardId, spare: need });
      }
    }
  }
  const wantMine = matchWants(mine, theirWants).map((m) => ({ card_id: m.card_id, spare: m.wanted, wanted: m.available, users: m.offers.map((o) => ({ user: o.user, wants: o.spare })) }));

  const info = cardInfo([...new Set([...haveMine.map((m) => m.card_id), ...wantMine.map((m) => m.card_id)])]);
  const withCard = (m) => ({ ...m, ...(info.get(m.card_id) || {}), card_id: m.card_id });
  return {
    sharing: me.shareSpares,
    sharingUsers: others.length,
    theyHave: haveMine.map((m) => ({ ...withCard(m), offers: m.offers.map((o) => ({ user: o.user, spare: o.spare })) }))
      .sort((a, b) => String(a.name).localeCompare(String(b.name))),
    theyWant: wantMine.map(withCard).sort((a, b) => String(a.name).localeCompare(String(b.name))),
  };
}
