/**
 * Want list and purchase pipeline: wanted -> ordered -> received.
 *
 * A want is a card (optionally a specific printing) you're after. It may be a card you already
 * own — wanting another copy or a better printing is normal — so nothing here filters on
 * ownership. Moving a want to `received` adds the copies to the collection and drops the row;
 * the pipeline is a to-do list, not a history log.
 *
 * Price alerts reuse the existing price-watch engine (priceMonitoringService): when a want is
 * created with a target price we open a linked price_watch and remember its id. Ordering mutes
 * the alert (you already bought it); receiving removes it. The linkage lives in watch_id.
 */
import { currentPriceSource } from '../utils/priceSource.js';
import db from '../db/connection.js';
import { printingPriceSql, defaultPrintingOrderSql } from './pricingService.js';
import { addOwnedCopies } from './exchangeCommon.js';
import { addOwned as addOwnedSealed } from './sealedService.js';
import { createWatch, updateWatch, deleteWatch } from './priceMonitoringService.js';

import { copiesOf, MAX_WANTS } from '../utils/limits.js';

const STATUSES = ['wanted', 'ordered', 'received'];

// Printings for these cards, best-first; the first row per card is its default printing, chosen
// exactly like the shopping list does so "any printing" wants show the copy you'd actually buy.
function defaultPrintingsByCard(cardIds) {
  if (!cardIds.length) return new Map();
  const rows = db.all(
    `SELECT p.id, p.card_id, p.set_code, p.collector_number, p.rarity, p.image_url,
            s.name AS set_name, s.release_date,
            ${printingPriceSql()} AS price
     FROM printings p
     LEFT JOIN sets s ON s.code = p.set_code
     WHERE p.card_id IN (SELECT value FROM json_each(?))
     ORDER BY ${defaultPrintingOrderSql()}`,
    [JSON.stringify(cardIds)],
  );
  const byCard = new Map();
  for (const r of rows) if (!byCard.has(r.card_id)) byCard.set(r.card_id, r);
  return byCard;
}

const baseSelect = () => `
  SELECT w.id, w.user_id, w.kind, w.card_id, w.sealed_uuid, w.printing_id, w.status, w.quantity, w.target_price, w.target_currency,
         w.source, w.notes, w.ordered_at, w.received_at, w.watch_id, w.created_at, w.updated_at,
         c.name, c.mana_cost, c.cmc, c.colors, c.color_identity, c.type_line, c.layout,
         c.power, c.toughness,
         p.id AS linked_printing_id, p.set_code, p.collector_number, p.rarity, p.image_url,
         s.name AS set_name, s.release_date,
         ${printingPriceSql()} AS price,
         (SELECT COALESCE(SUM(op.quantity), 0)
            FROM owned_printings op JOIN printings op_p ON op.printing_id = op_p.id
           WHERE op.user_id = w.user_id AND op_p.card_id = w.card_id) AS owned
  FROM want_list w
  JOIN cards c ON c.id = w.card_id
  LEFT JOIN printings p ON p.id = w.printing_id
  LEFT JOIN sets s ON s.code = p.set_code
`;

// Sealed wants: name + image + cheapest normal sealed price from the catalog; owned from owned_sealed.
// Image mirrors sealedService's imageFor (a TCGplayer CDN url from the product id), so the Want tab
// shows the same thumbnail as the Sealed page.
const SEALED_SELECT = `
  SELECT w.id, w.user_id, w.kind, w.card_id, w.sealed_uuid, w.printing_id, w.status, w.quantity, w.target_price, w.target_currency,
         w.source, w.notes, w.ordered_at, w.received_at, w.watch_id, w.created_at, w.updated_at,
         COALESCE(sp.name, '(sealed product removed)') AS name, sp.set_code, sp.category, sp.subtype, sp.release_date,
         CASE WHEN sp.tcgplayer_product_id IS NOT NULL
              THEN 'https://tcgplayer-cdn.tcgplayer.com/product/' || sp.tcgplayer_product_id || '_200w.jpg'
              ELSE NULL END AS image_url,
         (SELECT MIN(p.price) FROM sealed_prices p
            WHERE p.sealed_uuid = w.sealed_uuid AND p.price_type = 'normal' AND p.provider = 'cardkingdom') AS price,
         (SELECT COALESCE(SUM(os.quantity), 0) FROM owned_sealed os
            WHERE os.user_id = w.user_id AND os.sealed_uuid = w.sealed_uuid) AS owned
  FROM want_list w
  LEFT JOIN sealed_products sp ON sp.uuid = w.sealed_uuid
`;

function mapCardWant(r, defaults) {
  const d = r.linked_printing_id ? null : defaults.get(r.card_id);
  return {
    id: r.id, user_id: r.user_id, kind: 'card', card_id: r.card_id, sealed_uuid: null, printing_id: r.printing_id,
    status: r.status, quantity: r.quantity, target_price: r.target_price, target_currency: r.target_price == null ? null : r.target_currency || 'USD', source: r.source, notes: r.notes,
    ordered_at: r.ordered_at, received_at: r.received_at, watch_id: r.watch_id,
    created_at: r.created_at, updated_at: r.updated_at,
    name: r.name, mana_cost: r.mana_cost, cmc: r.cmc, colors: r.colors, color_identity: r.color_identity,
    type_line: r.type_line, layout: r.layout, power: r.power, toughness: r.toughness, owned: r.owned,
    // The printing shown/bought: the one picked, or the card's default when "any printing".
    display_printing: r.linked_printing_id
      ? { id: r.linked_printing_id, set_code: r.set_code, collector_number: r.collector_number, rarity: r.rarity, image_url: r.image_url, set_name: r.set_name, release_date: r.release_date, price: r.price }
      : (d ? { id: d.id, set_code: d.set_code, collector_number: d.collector_number, rarity: d.rarity, image_url: d.image_url, set_name: d.set_name, release_date: d.release_date, price: d.price } : null),
  };
}

function mapSealedWant(r) {
  return {
    id: r.id, user_id: r.user_id, kind: 'sealed', card_id: null, sealed_uuid: r.sealed_uuid, printing_id: null,
    status: r.status, quantity: r.quantity, target_price: r.target_price, target_currency: r.target_price == null ? null : r.target_currency || 'USD', source: r.source, notes: r.notes,
    ordered_at: r.ordered_at, received_at: r.received_at, watch_id: r.watch_id,
    created_at: r.created_at, updated_at: r.updated_at,
    name: r.name, category: r.category, subtype: r.subtype, set_code: r.set_code, release_date: r.release_date,
    mana_cost: null, owned: r.owned,
    // Reuse display_printing so the Want tab renders sealed rows like card rows.
    display_printing: { id: null, set_code: r.set_code, collector_number: null, rarity: r.category, image_url: r.image_url, set_name: r.name, release_date: r.release_date, price: r.price },
  };
}

/**
 * The want list — cards and sealed, newest first. Pass `status` for one pipeline stage; omit for all.
 * Card wants without a specific printing are filled in with the card's default printing so the UI
 * has an image, set and price to show.
 */
export function listWants(userId, { status } = {}) {
  const cardSql = status
    ? `${baseSelect()} WHERE w.user_id = ? AND w.status = ? AND w.kind = 'card' ORDER BY w.created_at DESC`
    : `${baseSelect()} WHERE w.user_id = ? AND w.kind = 'card' ORDER BY w.created_at DESC`;
  const cardRows = db.all(cardSql, status ? [userId, status] : [userId]);
  const needDefault = cardRows.filter((r) => !r.linked_printing_id).map((r) => r.card_id);
  const defaults = defaultPrintingsByCard([...new Set(needDefault)]);
  const cards = cardRows.map((r) => mapCardWant(r, defaults));

  const sealedSql = status
    ? `${SEALED_SELECT} WHERE w.user_id = ? AND w.status = ? AND w.kind = 'sealed' ORDER BY w.created_at DESC`
    : `${SEALED_SELECT} WHERE w.user_id = ? AND w.kind = 'sealed' ORDER BY w.created_at DESC`;
  const sealed = db.all(sealedSql, status ? [userId, status] : [userId]).map(mapSealedWant);

  return [...cards, ...sealed].sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
}

export function getWant(userId, id) {
  const meta = db.get(`SELECT kind FROM want_list WHERE id = ? AND user_id = ?`, [id, userId]);
  if (!meta) return null;
  if (meta.kind === 'sealed') {
    const r = db.get(`${SEALED_SELECT} WHERE w.user_id = ? AND w.id = ?`, [userId, id]);
    return r ? mapSealedWant(r) : null;
  }
  const r = db.get(`${baseSelect()} WHERE w.user_id = ? AND w.id = ?`, [userId, id]);
  if (!r) return null;
  return mapCardWant(r, r.linked_printing_id ? new Map() : defaultPrintingsByCard([r.card_id]));
}

function cardExists(cardId) {
  return !!db.get(`SELECT 1 FROM cards WHERE id = ?`, [cardId]);
}

function productExists(uuid) {
  return !!db.get(`SELECT 1 FROM sealed_products WHERE uuid = ?`, [String(uuid)]);
}

function printingBelongsToCard(printingId, cardId) {
  const row = db.get(`SELECT card_id FROM printings WHERE id = ?`, [printingId]);
  return row && row.card_id === cardId;
}

/**
 * Put a card or sealed product on the list. If it's already there (same card and printing, or same
 * product) that want is updated instead, changing only what's given: tapping the heart on something
 * already ordered must not reset its count, drop its target or take it back out of the ordered pile.
 */
export function addWant(userId, { cardId = null, sealedUuid = null, printingId = null, quantity, targetPrice = null, source = null, notes = null, status = null }) {
  if (cardId == null && sealedUuid == null) throw badRequest('card_id or sealed_uuid is required');
  if (cardId != null && sealedUuid != null) throw badRequest('a want is either a card or a sealed product, not both');
  if (status != null && !['wanted', 'ordered'].includes(status)) throw badRequest('status must be wanted or ordered');
  const sealed = sealedUuid != null;
  cardId = idOf(cardId, 'card_id');
  printingId = idOf(printingId, 'printing_id');
  if (sealed) {
    if (typeof sealedUuid !== 'string') throw badRequest('sealed_uuid must be text');
    if (!productExists(sealedUuid)) throw notFound('Sealed product not found');
  } else {
    if (!cardExists(cardId)) throw notFound('Card not found');
    if (printingId != null && !printingBelongsToCard(printingId, cardId)) throw badRequest('That printing is not of this card');
  }
  const qty = quantity != null ? copiesOf(quantity) : null;
  const target = targetOf(targetPrice);
  const currency = targetCurrency(sealed);
  source = textOf(source, 'source');
  notes = textOf(notes, 'notes');

  return db.transaction(() => {
    const existing = sealed
      ? db.get(`SELECT id FROM want_list WHERE user_id = ? AND sealed_uuid = ?`, [userId, sealedUuid])
      : db.get(`SELECT id FROM want_list WHERE user_id = ? AND card_id = ? AND IFNULL(printing_id, 0) = ?`, [userId, cardId, printingId ?? 0]);
    let id = existing?.id;
    if (id) {
      db.run(
        `UPDATE want_list SET quantity = COALESCE(?, quantity), target_currency = CASE WHEN ? IS NULL THEN target_currency ELSE ? END,
                target_price = COALESCE(?, target_price),
                source = COALESCE(?, source), notes = COALESCE(?, notes), status = COALESCE(?, status),
                ordered_at = CASE COALESCE(?, status) WHEN 'ordered' THEN COALESCE(ordered_at, datetime('now')) END,
                updated_at = datetime('now') WHERE id = ?`,
        [qty, target, currency, target, source, notes, status, status, id],
      );
    } else {
      const { n } = db.get(`SELECT COUNT(*) AS n FROM want_list WHERE user_id = ?`, [userId]);
      if (n >= MAX_WANTS) throw badRequest(`Your want list can hold at most ${MAX_WANTS} entries. Remove some first.`);
      id = Number(db.run(
        `INSERT INTO want_list (user_id, kind, card_id, sealed_uuid, printing_id, quantity, target_price, target_currency, source, notes, status, ordered_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CASE ? WHEN 'ordered' THEN datetime('now') END)`,
        [userId, sealed ? 'sealed' : 'card', cardId, sealedUuid, sealed ? null : printingId, qty ?? 1, target, target == null ? null : currency, source, notes, status || 'wanted', status],
      ).lastInsertRowid);
    }
    syncWatchForTarget(userId, getWant(userId, id));
    return getWant(userId, id);
  });
}

export function updateWant(userId, id, updates) {
  const want = getWant(userId, id);
  if (!want) throw notFound('Want not found');

  const fields = [];
  const params = [];
  const set = (col, val) => { fields.push(`${col} = ?`); params.push(val); };

  if (updates.quantity != null) set('quantity', copiesOf(updates.quantity));
  if (updates.targetPrice !== undefined) {
    set('target_price', targetOf(updates.targetPrice));
    set('target_currency', targetCurrency(want.kind === 'sealed'));
  }
  if (updates.source !== undefined) set('source', textOf(updates.source, 'source'));
  if (updates.notes !== undefined) set('notes', textOf(updates.notes, 'notes'));
  if (updates.printingId !== undefined) {
    const pid = idOf(updates.printingId || null, 'printing_id');
    if (pid != null && !printingBelongsToCard(pid, want.card_id)) throw badRequest('That printing is not of this card');
    set('printing_id', pid);
  }

  if (fields.length) {
    params.push(id, userId);
    db.run(`UPDATE want_list SET ${fields.join(', ')}, updated_at = datetime('now') WHERE id = ? AND user_id = ?`, params);
  }
  const fresh = getWant(userId, id);
  if (updates.targetPrice !== undefined) syncWatchForTarget(userId, fresh);
  // If the printing changed, point the linked alert at the new printing.
  if (updates.printingId !== undefined && fresh.watch_id) {
    const pr = watchPrinting(fresh);
    db.run(`UPDATE price_watches SET scryfall_id = ?, set_code = ?, set_name = ?, image_url = ? WHERE id = ? AND user_id = ?`,
      [pr?.scryfall_id ?? null, pr?.set_code ?? null, pr?.set_name ?? null, pr?.image_url ?? null, fresh.watch_id, userId]);
  }
  return getWant(userId, id);
}

/**
 * Move a want along the pipeline: wanted -> ordered -> received.
 *  - ordered: stamps ordered_at and mutes the price alert (you already bought it).
 *  - received: adds `quantity` copies to the collection (printing/finish/quantity adjustable by
 *    the confirm dialog), then removes the want and its watch. When fewer arrive than were
 *    ordered, the want stays with what's still to come (`remaining`).
 *  - failed: the order fell through (a fake, wrong card) — add nothing, put it back on the want
 *    list and re-arm the alert so you can try again.
 * Going back to wanted is allowed (received/failed drop the row or reset it).
 */
export function transitionWant(userId, id, toStatus, { printingId = null, quantity = null, finish = null } = {}) {
  if (![...STATUSES, 'failed'].includes(toStatus)) throw badRequest('status must be wanted, ordered, received or failed');
  const want = getWant(userId, id);
  if (!want) throw notFound('Want not found');

  if (toStatus === 'ordered') {
    db.run(`UPDATE want_list SET status = 'ordered', ordered_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND user_id = ?`, [id, userId]);
    if (want.watch_id) { try { updateWatch(userId, want.watch_id, { isActive: false }); } catch { /* watch may be gone */ } }
    return getWant(userId, id);
  }

  if (toStatus === 'wanted') {
    db.run(`UPDATE want_list SET status = 'wanted', ordered_at = NULL, updated_at = datetime('now') WHERE id = ? AND user_id = ?`, [id, userId]);
    if (want.watch_id) { try { updateWatch(userId, want.watch_id, { isActive: true }); } catch { /* ignore */ } }
    return getWant(userId, id);
  }

  if (toStatus === 'failed') {
    db.run(`UPDATE want_list SET status = 'wanted', ordered_at = NULL, updated_at = datetime('now') WHERE id = ? AND user_id = ?`, [id, userId]);
    if (want.watch_id) { try { updateWatch(userId, want.watch_id, { isActive: true }); } catch { /* ignore */ } }
    return { id, status: 'wanted', failed: true };
  }

  // received: add the item to the collection and drop the row + its watch in one transaction.
  const qty = quantity != null ? copiesOf(quantity) : want.quantity;
  printingId = idOf(printingId, 'printing_id');
  const remaining = Math.max(0, want.quantity - qty);
  const settle = () => {
    if (remaining) {
      db.run(`UPDATE want_list SET quantity = ?, updated_at = datetime('now') WHERE id = ? AND user_id = ?`, [remaining, id, userId]);
      return;
    }
    db.run(`DELETE FROM want_list WHERE id = ? AND user_id = ?`, [id, userId]);
    if (want.watch_id) db.run(`DELETE FROM price_watches WHERE id = ? AND user_id = ?`, [want.watch_id, userId]);
  };
  if (want.kind === 'sealed') {
    db.transaction(() => {
      addOwnedSealed(userId, { uuid: want.sealed_uuid, quantity: qty });
      settle();
    });
    return { id, status: 'received', added: qty, remaining, kind: 'sealed' };
  }
  // card: validate the printing and finish, then add the copies and settle the want together.
  if (printingId != null && !printingBelongsToCard(printingId, want.card_id)) throw badRequest('That printing is not of this card');
  const addPrintingId = printingId || want.printing_id || defaultPrintingId(want.card_id);
  if (!addPrintingId) throw notFound('No printing available to add for this card');
  const finishes = finishesOfPrinting(addPrintingId);
  if (finish != null && !finishes.includes(finish)) throw badRequest(`That printing doesn't come in ${finish}`);
  const fin = finish ?? finishes[0];
  db.transaction(() => {
    addOwnedCopies(userId, { id: addPrintingId }, fin, qty);
    settle();
  });
  return { id, status: 'received', added: qty, remaining, card_id: want.card_id, printing_id: addPrintingId, finish: fin };
}

// What a printing comes in, nonfoil first. Unknown means anything goes.
function finishesOfPrinting(printingId) {
  const listed = String(db.get(`SELECT finishes FROM printings WHERE id = ?`, [printingId])?.finishes || '').toLowerCase().split(/[\s,]+/);
  const known = ['nonfoil', 'foil', 'etched'].filter((f) => listed.includes(f));
  return known.length ? known : ['nonfoil', 'foil', 'etched'];
}

export function removeWant(userId, id) {
  const want = getWant(userId, id);
  if (!want) throw notFound('Want not found');
  // Drop the row and its linked watch together so a failure can't leave an orphan alerting watch.
  db.transaction(() => {
    db.run(`DELETE FROM want_list WHERE id = ? AND user_id = ?`, [id, userId]);
    if (want.watch_id) db.run(`DELETE FROM price_watches WHERE id = ? AND user_id = ?`, [want.watch_id, userId]);
  });
  return { id, removed: true };
}

// The card's default printing id, chosen like the shopping list.
function defaultPrintingId(cardId) {
  const row = db.get(
    `SELECT p.id FROM printings p WHERE p.card_id = ? ORDER BY ${defaultPrintingOrderSql()} LIMIT 1`,
    [cardId],
  );
  return row?.id || null;
}

// Keep a want's linked price watch in step with its target price: create one when a target is
// set, drop it when cleared, update the threshold when changed (re-arming only if still wanted).
// An alert keeps the currency it was made in, so a target in another one gets a new alert.
function syncWatchForTarget(userId, want) {
  if (want.target_price != null && want.watch_id) {
    const watch = db.get(`SELECT currency FROM price_watches WHERE id = ?`, [want.watch_id]);
    if (watch && (watch.currency || 'USD') !== want.target_currency) {
      deleteWatch(userId, want.watch_id);
      linkWatch(want);
      return;
    }
  }
  if (want.target_price != null && !want.watch_id) { linkWatch(want); return; }
  if (want.target_price == null && want.watch_id) {
    try { deleteWatch(userId, want.watch_id); } catch { /* ignore */ }
    db.run(`UPDATE want_list SET watch_id = NULL WHERE id = ? AND user_id = ?`, [want.id, userId]);
    return;
  }
  if (want.target_price != null && want.watch_id) {
    try { updateWatch(userId, want.watch_id, { maxPrice: want.target_price, isActive: want.status === 'wanted' }); } catch { /* ignore */ }
  }
}

// The printing a want's alert should follow, or null for any printing (and for sealed products).
function watchPrinting(want) {
  if (want.kind === 'sealed' || !want.printing_id) return null;
  return db.get(
    `SELECT p.scryfall_id, p.set_code, p.image_url, s.name AS set_name
     FROM printings p LEFT JOIN sets s ON s.code = p.set_code WHERE p.id = ?`, [want.printing_id]);
}

// Open a linked price watch for a want with a target price and remember its id. Reuses the
// existing watch engine (rule_type 'price', max_price = target) so alerts + history + notifications
// all come for free.
function linkWatch(want) {
  const isSealed = want.kind === 'sealed';
  const name = isSealed
    ? db.get(`SELECT name FROM sealed_products WHERE uuid = ?`, [want.sealed_uuid])?.name
    : db.get(`SELECT name FROM cards WHERE id = ?`, [want.card_id])?.name;
  const printing = watchPrinting(want);
  try {
    const watch = createWatch(want.user_id, {
      cardName: name || (isSealed ? `sealed ${want.sealed_uuid}` : `card ${want.card_id}`),
      maxPrice: want.target_price,
      cardId: isSealed ? null : want.card_id,
      sealedUuid: isSealed ? want.sealed_uuid : null,
      // Without the Scryfall id the watch would go off on the cheapest printing instead of this one
      scryfallId: printing?.scryfall_id || null,
      setCode: printing?.set_code || null,
      setName: printing?.set_name || null,
      imageUrl: printing?.image_url || null,
      notes: 'Want list',
    });
    db.run(`UPDATE want_list SET watch_id = ? WHERE id = ? AND user_id = ?`, [watch.id, want.id, want.user_id]);
    // A want that is already ordered should not start alerting again.
    if (want.status && want.status !== 'wanted') { try { updateWatch(want.user_id, watch.id, { isActive: false }); } catch { /* ignore */ } }
  } catch (e) {
    // A watch is a bonus, not a requirement: the want still exists without it.
    console.warn(`Want ${want.id}: could not open price watch — ${e.message}`);
  }
}

/** A row id from a request ("5" is fine), null, or a 400. */
function idOf(value, name) {
  if (value == null) return null;
  const n = typeof value === 'string' && value.trim() ? Number(value) : value;
  if (!Number.isSafeInteger(n) || n < 1) throw badRequest(`${name} must be a number`);
  return n;
}

/** A new target is in the price source's currency; sealed prices are in dollars. */
const targetCurrency = (sealed) => (sealed ? 'USD' : currentPriceSource().currency);

function targetOf(value) {
  if (value == null || value === '') return null;
  const n = typeof value === 'string' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) throw badRequest('target_price must be a positive number');
  return n;
}

function textOf(value, name) {
  if (value == null) return null;
  if (typeof value !== 'string' || value.length > 1000) throw badRequest(`${name} must be text of at most 1000 characters`);
  return value;
}

function badRequest(message) { const e = new Error(message); e.statusCode = 400; return e; }
function notFound(message) { const e = new Error(message); e.statusCode = 404; return e; }
