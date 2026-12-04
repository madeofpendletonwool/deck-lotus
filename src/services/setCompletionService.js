/**
 * Set completion: how much of each set you own.
 *
 * A set is counted in slots, one per collector number (a double-faced card has a printings row per
 * face with the same number, so faces are merged). Options:
 *   scope  'main'  only the main run: plain collector numbers 1..base_set_size (isMainSetNumber in
 *                  shared/exchange.js is the same rule)
 *          'all'   every printing variant in the set (showcase, borderless, promos numbered in it)
 *   finish 'any' | 'nonfoil' | 'foil' (foil includes etched). With a finish, a slot only counts if
 *                  the printing comes in that finish, and only copies in that finish own it.
 *   match  'printing'  you own this set's printing of the card
 *          'card'      you own the card in any printing
 *
 * The overview for every set is one grouped query over all printings, not one per set.
 */
import db from '../db/connection.js';
import { OWNED_PRICE_SQL } from './pricingService.js';
import { completionSummary, completionPercent, pickMissing, RARITIES } from '../../shared/exchange.js';
import { badRequest } from './exchangeCommon.js';

const USD = `provider IN ('tcgplayer', 'cardkingdom', 'manapool')`;

export function parseOptions(q = {}) {
  return {
    scope: q.scope === 'all' ? 'all' : 'main',
    finish: ['nonfoil', 'foil'].includes(q.finish) ? q.finish : 'any',
    match: q.match === 'card' ? 'card' : 'printing',
  };
}

const finishesSql = `(',' || REPLACE(COALESCE(p.finishes, 'nonfoil'), ' ', '') || ',')`;

/** SQL pieces for the options: owned-copy filter, slot filter. */
function pieces({ scope, finish }) {
  const ownedFinish = finish === 'nonfoil' ? `AND op.finish = 'nonfoil'` : finish === 'foil' ? `AND op.finish IN ('foil', 'etched')` : '';
  const slot = [];
  if (scope === 'main') {
    slot.push(`p.collector_number NOT GLOB '*[^0-9]*' AND p.collector_number != ''
      AND CAST(p.collector_number AS INTEGER) BETWEEN 1 AND COALESCE(NULLIF(s.base_set_size, 0), 1000000)`);
  }
  if (finish === 'nonfoil') slot.push(`${finishesSql} LIKE '%,nonfoil,%'`);
  if (finish === 'foil') slot.push(`(${finishesSql} LIKE '%,foil,%' OR ${finishesSql} LIKE '%,etched,%')`);
  return { ownedFinish, slotWhere: slot.length ? `AND ${slot.join(' AND ')}` : '' };
}

/**
 * Completion for every set: [{ code, name, type, release_date, keyrune_code, total, owned, percent,
 * byRarity, value }], plus how long the query took.
 */
export function getSetsCompletion(userId, query = {}) {
  const opts = parseOptions(query);
  const { ownedFinish, slotWhere } = pieces(opts);
  const ownedCol = opts.match === 'card' ? 'oc.card_id' : 'o.printing_id';
  const started = process.hrtime.bigint();
  const rows = db.all(`
    WITH owned AS (
      SELECT op.printing_id FROM owned_printings op
      WHERE op.user_id = ? ${ownedFinish} GROUP BY op.printing_id HAVING SUM(op.quantity) > 0
    ),
    owned_cards AS (
      SELECT DISTINCT p.card_id FROM owned o JOIN printings p ON p.id = o.printing_id
    ),
    slots AS (
      SELECT p.set_code, p.collector_number, MAX(LOWER(COALESCE(p.rarity, 'common'))) AS rarity,
             MAX(${ownedCol} IS NOT NULL) AS own
      FROM printings p
      JOIN sets s ON s.code = p.set_code
      ${opts.match === 'card' ? 'LEFT JOIN owned_cards oc ON oc.card_id = p.card_id' : 'LEFT JOIN owned o ON o.printing_id = p.id'}
      WHERE 1 = 1 ${slotWhere}
      GROUP BY p.set_code, p.collector_number
    )
    SELECT set_code, COUNT(*) AS total, SUM(own) AS owned,
      ${RARITIES.map((r) => `SUM(rarity = '${r}') AS t_${r}, SUM(rarity = '${r}' AND own) AS o_${r}`).join(', ')}
    FROM slots GROUP BY set_code`, [userId]);

  // What your copies from each set are worth (only sets you have copies from)
  const values = new Map(db.all(`
    SELECT p.set_code, SUM(op.quantity * COALESCE(${OWNED_PRICE_SQL}, 0)) AS value, SUM(op.quantity) AS copies
    FROM owned_printings op JOIN printings p ON p.id = op.printing_id
    WHERE op.user_id = ? GROUP BY p.set_code`, [userId]).map((r) => [r.set_code, r]));
  const sets = new Map(db.all(`SELECT code, name, type, release_date, keyrune_code, base_set_size, is_online_only FROM sets`).map((s) => [s.code, s]));
  const ms = Number(process.hrtime.bigint() - started) / 1e6;

  const out = [];
  for (const r of rows) {
    const s = sets.get(r.set_code);
    if (!s) continue;
    const byRarity = {};
    for (const rar of RARITIES) if (r[`t_${rar}`]) byRarity[rar] = { total: r[`t_${rar}`], owned: r[`o_${rar}`] || 0 };
    const v = values.get(r.set_code);
    out.push({
      code: s.code, name: s.name, type: s.type, release_date: s.release_date, keyrune_code: s.keyrune_code,
      online_only: !!s.is_online_only, total: r.total, owned: r.owned || 0, percent: completionPercent(r.owned || 0, r.total),
      byRarity, value: v ? Math.round(v.value * 100) / 100 : 0, copies: v?.copies || 0,
    });
  }
  out.sort((a, b) => String(b.release_date || '').localeCompare(String(a.release_date || '')) || a.name.localeCompare(b.name));
  return { options: opts, sets: out, ms: Math.round(ms) };
}

/**
 * One set's slots, for the grid: [{ printing_id, card_id, name, collector_number, rarity, image_url,
 * owned (bool), copies (yours of this printing), price (cheapest to buy, for missing slots) }] and its
 * summary (completionSummary) plus the value of your copies from the set.
 */
export function getSetCompletion(userId, code, query = {}) {
  const opts = parseOptions(query);
  const set = db.get(`SELECT code, name, type, release_date, keyrune_code, base_set_size, total_set_size FROM sets WHERE code = ? COLLATE NOCASE`, [code]);
  if (!set) throw badRequest('Set not found', 404);
  const { ownedFinish, slotWhere } = pieces(opts);

  const rows = db.all(`
    WITH owned AS (
      SELECT op.printing_id, SUM(op.quantity) AS q FROM owned_printings op
      WHERE op.user_id = ? ${ownedFinish} GROUP BY op.printing_id HAVING SUM(op.quantity) > 0
    )
    SELECT p.collector_number, MIN(p.id) AS printing_id, MIN(p.card_id) AS card_id,
           MAX(LOWER(COALESCE(p.rarity, 'common'))) AS rarity, MAX(p.image_url) AS image_url,
           COALESCE(SUM(o.q), 0) AS copies, GROUP_CONCAT(p.uuid) AS uuids, MAX(p.finishes) AS finishes
    FROM printings p JOIN sets s ON s.code = p.set_code
    LEFT JOIN owned o ON o.printing_id = p.id
    WHERE p.set_code = ? ${slotWhere}
    GROUP BY p.collector_number`, [userId, set.code]);

  const cardIds = [...new Set(rows.map((r) => r.card_id))];
  const names = new Map();
  const ownedCards = new Map();
  if (cardIds.length) {
    const marks = cardIds.map(() => '?').join(',');
    for (const c of db.all(`SELECT id, name, type_line, mana_cost FROM cards WHERE id IN (${marks})`, cardIds)) names.set(c.id, c);
    for (const r of db.all(`
      SELECT p.card_id, SUM(op.quantity) AS q FROM owned_printings op JOIN printings p ON p.id = op.printing_id
      WHERE op.user_id = ? ${ownedFinish} AND p.card_id IN (${marks}) GROUP BY p.card_id`, [userId, ...cardIds])) ownedCards.set(r.card_id, r.q);
  }

  const priceType = opts.finish === 'foil' ? `('foil', 'etched')` : `('normal')`;
  const slotPrice = db.prepare(`SELECT MIN(price) AS price FROM prices WHERE printing_uuid IN (SELECT value FROM json_each(?)) AND ${USD} AND price_type IN ${priceType}`);
  const anyPriceSlot = db.prepare(`SELECT MIN(price) AS price FROM prices WHERE printing_uuid IN (SELECT value FROM json_each(?)) AND ${USD}`);
  const cardPrice = db.prepare(`SELECT MIN(pr.price) AS price FROM printings p JOIN prices pr ON pr.printing_uuid = p.uuid
    WHERE p.card_id = ? AND pr.${USD} AND pr.price_type IN ${priceType}`);

  const slots = rows.map((r) => {
    const owned = opts.match === 'card' ? (ownedCards.get(r.card_id) || 0) > 0 : r.copies > 0;
    const uuids = JSON.stringify(String(r.uuids || '').split(',').filter(Boolean));
    // The cheapest provider's price for this slot; a printing with no price in the finish asked
    // for falls back to its other prices. 'card' mode buys the cheapest printing of the card.
    let price = opts.match === 'card' ? cardPrice.get(r.card_id)?.price : slotPrice.get(uuids)?.price;
    if (price == null) price = anyPriceSlot.get(uuids)?.price ?? null;
    const c = names.get(r.card_id) || {};
    return {
      printing_id: r.printing_id, card_id: r.card_id, name: c.name, type_line: c.type_line, mana_cost: c.mana_cost,
      collector_number: r.collector_number, rarity: r.rarity, image_url: r.image_url,
      owned, copies: r.copies, card_copies: ownedCards.get(r.card_id) || 0, price,
    };
  }).sort((a, b) => (parseInt(a.collector_number, 10) || 1e9) - (parseInt(b.collector_number, 10) || 1e9)
    || String(a.collector_number).localeCompare(String(b.collector_number), undefined, { numeric: true }));

  const value = db.get(`
    SELECT COALESCE(SUM(op.quantity * COALESCE(${OWNED_PRICE_SQL}, 0)), 0) AS value
    FROM owned_printings op JOIN printings p ON p.id = op.printing_id
    WHERE op.user_id = ? AND p.set_code = ?`, [userId, set.code]).value;
  const summary = completionSummary(slots);
  return { set, options: opts, slots, summary: { ...summary, value: Math.round(value * 100) / 100 } };
}

/**
 * Put a set's missing cards on the shopping list. The shopping list is built from decks, so this
 * keeps a deck per set ("Dominaria United · set completion", marked in its settings) and adds each
 * missing card to its mainboard as that set's printing. That deck then shows on the Shopping page
 * and in the binder planner like any other. { rarities?, maxPrice?, scope, finish, match }
 * Returns { deck: { id, name }, added, skipped }.
 */
export function addMissingToShopping(userId, code, body = {}) {
  const { set, slots } = getSetCompletion(userId, code, body);
  const maxPrice = body.maxPrice == null || body.maxPrice === '' ? null : Number(body.maxPrice);
  if (maxPrice != null && !Number.isFinite(maxPrice)) throw badRequest('maxPrice must be a number');
  const picked = pickMissing(slots, { rarities: Array.isArray(body.rarities) ? body.rarities : null, maxPrice });
  if (!picked.length) return { deck: null, added: 0, skipped: 0 };

  return db.transaction(() => {
    const marker = `"setCompletion":"${set.code}"`;
    let deck = db.get(`SELECT id, name FROM decks WHERE user_id = ? AND settings LIKE ?`, [userId, `%${marker}%`]);
    if (!deck) {
      const name = `${set.name} · set completion`;
      const info = db.run(
        `INSERT INTO decks (user_id, name, format, description, settings) VALUES (?, ?, NULL, ?, ?)`,
        [userId, name, `Cards missing from ${set.name} (${set.code}), added from the Sets page.`, JSON.stringify({ setCompletion: set.code })]
      );
      deck = { id: Number(info.lastInsertRowid), name };
    }
    const inDeck = new Set(db.all(
      `SELECT p.card_id FROM deck_cards dc JOIN printings p ON p.id = dc.printing_id WHERE dc.deck_id = ?`, [deck.id]
    ).map((r) => r.card_id));
    // New rows hold no copies: they're cards you don't have (in this set), and copies you own in
    // other printings stay where they are.
    const insert = db.prepare(`INSERT INTO deck_cards (deck_id, printing_id, quantity, board_type) VALUES (?, ?, 1, 'mainboard')`);
    let added = 0;
    for (const s of picked) {
      if (inDeck.has(s.card_id)) continue;
      insert.run(deck.id, s.printing_id);
      inDeck.add(s.card_id);
      added++;
    }
    db.run(`UPDATE decks SET updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [deck.id]);
    return { deck, added, skipped: picked.length - added };
  });
}
