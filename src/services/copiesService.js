/**
 * Copy details (condition, language, purchase price), storage locations and pull lists.
 *
 * All optional and per user: users.track_condition / track_purchase_price / track_locations, off by
 * default. Turning one off hides it in the app but never deletes what was recorded. The rules for
 * stacks and for picking which copies a deck holds are in shared/copies.js and src/db/stacks.js.
 */
import db from '../db/connection.js';
import { BOARD_SQL, holdingRows, releaseExcess } from '../db/ownership.js';
import { joinedPrice, moveFromStack } from '../db/stacks.js';
import { currentPriceSource } from '../utils/priceSource.js';
import { getLegacyAmounts, legacyCurrency, latestRates, toCurrentCurrency } from './exchangeRateService.js';
import { parseCurrency } from '../../shared/currency.js';
import { ownedPriceSql } from './pricingService.js';
import {
  CONDITIONS, LANGUAGES, normalizeCopySettings, isLocationKind, parseCondition, parseLanguage, parseMoney, parseDate,
  copyValue, assignStacks, suggestHome, groupByLocation, costSummary, positions, spendingBy, monthOf, costOf,
} from '../../shared/copies.js';

const badRequest = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const LANGUAGE_CODES = new Set(LANGUAGES.map(([c]) => c));
const MAX_PARAMS = 900;

function inChunks(ids, fn) {
  const out = [];
  for (let i = 0; i < ids.length; i += MAX_PARAMS) {
    const chunk = ids.slice(i, i + MAX_PARAMS);
    out.push(...fn(chunk.map(() => '?').join(','), chunk));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export function getCopySettings(userId) {
  const row = db.get(
    `SELECT track_condition, track_purchase_price, track_locations, copy_settings FROM users WHERE id = ?`,
    [userId]
  );
  if (!row) return normalizeCopySettings({});
  let extra = {};
  try {
    extra = row.copy_settings ? JSON.parse(row.copy_settings) : {};
  } catch {
    extra = {};
  }
  return normalizeCopySettings({
    ...extra,
    trackCondition: row.track_condition === 1,
    trackPurchasePrice: row.track_purchase_price === 1,
    trackLocations: row.track_locations === 1,
  });
}

/** Save a partial settings patch; anything not in it stays as it was. */
export function setCopySettings(userId, patch = {}) {
  const current = getCopySettings(userId);
  const next = normalizeCopySettings({
    ...current,
    ...patch,
    conditionMultipliers: { ...current.conditionMultipliers, ...(patch.conditionMultipliers || {}) },
  });
  db.run(
    `UPDATE users SET track_condition = ?, track_purchase_price = ?, track_locations = ?, copy_settings = ? WHERE id = ?`,
    [next.trackCondition ? 1 : 0, next.trackPurchasePrice ? 1 : 0, next.trackLocations ? 1 : 0,
      JSON.stringify({ conditionMultipliers: next.conditionMultipliers, bulkThreshold: next.bulkThreshold }), userId]
  );
  return next;
}

// ---------------------------------------------------------------------------
// Locations
// ---------------------------------------------------------------------------

/**
 * The user's locations in display order: top-level ones by sort_order then name, each followed by
 * its children. `order` is that position, which pull lists walk in.
 */
export function listLocations(userId) {
  const rows = db.all(
    `SELECT l.id, l.name, l.kind, l.parent_id, l.deck_id, d.name AS deck_name, l.sort_order, l.notes
     FROM storage_locations l LEFT JOIN decks d ON d.id = l.deck_id
     WHERE l.user_id = ? ORDER BY l.sort_order, l.name COLLATE NOCASE, l.id`,
    [userId]
  );
  const ids = new Set(rows.map((r) => r.id));
  const top = rows.filter((r) => r.parent_id == null || !ids.has(r.parent_id));
  const out = [];
  for (const parent of top) {
    out.push({ ...parent, parent_id: null, parent_name: null });
    for (const child of rows.filter((r) => r.parent_id === parent.id)) out.push({ ...child, parent_name: parent.name });
  }
  return out.map((l, order) => ({ ...l, order, label: l.parent_name ? `${l.parent_name} › ${l.name}` : l.name }));
}

function ownLocation(userId, id) {
  const loc = db.get(`SELECT * FROM storage_locations WHERE id = ? AND user_id = ?`, [id, userId]);
  if (!loc) throw badRequest('Location not found', 404);
  return loc;
}

function locationFields(userId, body, existing = null) {
  const out = {};
  if (body.name !== undefined || !existing) {
    const name = String(body.name ?? '').trim().slice(0, 80);
    if (!name) throw badRequest('A location needs a name');
    out.name = name;
  }
  if (body.kind !== undefined) {
    if (!isLocationKind(body.kind)) throw badRequest('kind must be binder, box, deck_box or other');
    out.kind = body.kind;
  }
  if (body.parent_id !== undefined) {
    const parentId = body.parent_id === null || body.parent_id === '' ? null : Number(body.parent_id);
    if (parentId != null) {
      const parent = ownLocation(userId, parentId);
      if (parent.parent_id != null) throw badRequest('Locations nest one level deep: pick a top-level location as the parent');
      if (existing && parent.id === existing.id) throw badRequest("A location can't hold itself");
      if (existing && db.get(`SELECT 1 FROM storage_locations WHERE parent_id = ?`, [existing.id])) {
        throw badRequest('This location holds others, so it has to stay at the top level');
      }
    }
    out.parent_id = parentId;
  }
  if (body.deck_id !== undefined) {
    const deckId = body.deck_id === null || body.deck_id === '' ? null : Number(body.deck_id);
    if (deckId != null && !db.get(`SELECT 1 FROM decks WHERE id = ? AND user_id = ?`, [deckId, userId])) throw badRequest('Deck not found', 404);
    out.deck_id = deckId;
  }
  if (body.sort_order !== undefined) out.sort_order = Math.trunc(Number(body.sort_order) || 0);
  if (body.notes !== undefined) out.notes = body.notes ? String(body.notes).slice(0, 1000) : null;
  return out;
}

export function createLocation(userId, body = {}) {
  const f = locationFields(userId, body);
  const max = db.get(`SELECT COALESCE(MAX(sort_order), -1) AS m FROM storage_locations WHERE user_id = ?`, [userId]).m;
  const info = db.run(
    `INSERT INTO storage_locations (user_id, name, kind, parent_id, deck_id, sort_order, notes) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [userId, f.name, f.kind || 'binder', f.parent_id ?? null, f.deck_id ?? null, f.sort_order ?? max + 1, f.notes ?? null]
  );
  return listLocations(userId).find((l) => l.id === Number(info.lastInsertRowid));
}

export function updateLocation(userId, id, body = {}) {
  const existing = ownLocation(userId, id);
  const f = locationFields(userId, body, existing);
  const keys = Object.keys(f);
  if (keys.length) {
    db.run(
      `UPDATE storage_locations SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [...keys.map((k) => f[k]), id]
    );
  }
  return listLocations(userId).find((l) => l.id === Number(id));
}

/** Set the order of locations: ids in the order wanted (children keep their parent). */
export function reorderLocations(userId, ids = []) {
  if (!Array.isArray(ids)) throw badRequest('ids must be a list');
  const set = db.prepare(`UPDATE storage_locations SET sort_order = ? WHERE id = ? AND user_id = ?`);
  db.transaction(() => ids.forEach((id, i) => set.run(i, Number(id), userId)));
  return listLocations(userId);
}

/**
 * Delete a location. Its copies move to `moveTo` (another location, or null: not put away
 * anywhere), merging with stacks already there; its child locations move up to the top level.
 */
export function deleteLocation(userId, id, moveTo = null) {
  ownLocation(userId, id);
  const target = moveTo == null || moveTo === '' ? null : Number(moveTo);
  if (target != null) {
    if (target === Number(id)) throw badRequest("Pick a different location for the copies");
    ownLocation(userId, target);
  }
  return db.transaction(() => {
    const stacks = db.all(`SELECT * FROM owned_printings WHERE user_id = ? AND location_id = ?`, [userId, id]);
    let moved = 0;
    for (const s of stacks) {
      moveFromStack(db, s, { locationId: target });
      moved += s.quantity;
    }
    db.run(`UPDATE storage_locations SET parent_id = NULL WHERE parent_id = ? AND user_id = ?`, [id, userId]);
    db.run(`DELETE FROM storage_locations WHERE id = ? AND user_id = ?`, [id, userId]);
    return { deleted: true, moved };
  });
}

/** Every stack the user owns with its card, printing, price and condition-aware value. */
function allStacks(userId, settings, { cardIds = null } = {}) {
  const base = `SELECT op.id, op.printing_id, op.finish, op.quantity, op.condition, op.language, op.location_id,
            op.purchase_price, op.purchase_currency, op.acquired_at, op.notes, op.created_at,
            p.card_id, p.set_code, p.collector_number, p.image_url, c.name, s.name AS set_name,
            ${ownedPriceSql()} AS price
     FROM owned_printings op
     JOIN printings p ON op.printing_id = p.id
     JOIN cards c ON c.id = p.card_id
     LEFT JOIN sets s ON s.code = p.set_code
     WHERE op.user_id = ? AND op.quantity > 0`;
  const rows = cardIds
    ? inChunks(cardIds, (ph, ids) => db.all(`${base} AND p.card_id IN (${ph})`, [userId, ...ids]))
    : db.all(base, [userId]);
  const legacy = legacyCurrency(userId);
  const toCurrent = toCurrentCurrency();
  return rows.map((r) => {
    const currency = r.purchase_price == null ? null : r.purchase_currency || legacy;
    return { ...r, purchase_currency: currency, cost_each: toCurrent(r.purchase_price, currency), value_each: copyValue(r.price, r.condition, settings) };
  });
}

/** Locations with what's in them: { locations: [... cards, copies, value, cost], unsorted }. */
export function locationsWithStats(userId) {
  const settings = getCopySettings(userId);
  const locations = listLocations(userId);
  const stats = new Map();
  const blank = () => ({ copies: 0, value: 0, cost: 0, cards: new Set() });
  for (const s of allStacks(userId, settings)) {
    const key = s.location_id ?? 0;
    if (!stats.has(key)) stats.set(key, blank());
    const st = stats.get(key);
    st.copies += s.quantity;
    st.value += s.quantity * (s.value_each || 0);
    if (costOf(s) != null) st.cost += s.quantity * costOf(s);
    st.cards.add(s.card_id);
  }
  const ids = new Set(locations.map((l) => l.id));
  // Copies pointing at a location that no longer exists count as not put away
  for (const [key, st] of [...stats]) {
    if (key !== 0 && !ids.has(key)) {
      const un = stats.get(0) || blank();
      un.copies += st.copies; un.value += st.value; un.cost += st.cost; st.cards.forEach((c) => un.cards.add(c));
      stats.set(0, un);
      stats.delete(key);
    }
  }
  const view = (st) => ({ copies: st?.copies || 0, cards: st?.cards.size || 0, value: Math.round((st?.value || 0) * 100) / 100, cost: Math.round((st?.cost || 0) * 100) / 100 });
  const out = locations.map((l) => ({ ...l, ...view(stats.get(l.id)) }));
  // A parent's totals include its children's
  for (const l of out) {
    if (l.parent_id != null) continue;
    const kids = out.filter((k) => k.parent_id === l.id);
    l.total = {
      copies: l.copies + kids.reduce((n, k) => n + k.copies, 0),
      value: Math.round((l.value + kids.reduce((n, k) => n + k.value, 0)) * 100) / 100,
    };
  }
  return { locations: out, unsorted: view(stats.get(0)), settings };
}

// ---------------------------------------------------------------------------
// Stacks
// ---------------------------------------------------------------------------

/**
 * Copy details from a request or an import row. Unknown values are ignored rather than refused, so
 * an import with one odd condition still adds the card (on the default stack). Returns only the
 * fields that were given: { condition, language, locationId, purchasePrice, purchaseCurrency,
 * acquiredAt, notes }. A price without a currency is in the price source's.
 */
export function copyDetailsFrom(item = {}, locationIds = null) {
  const out = {};
  const condition = parseCondition(item.condition);
  if (condition) out.condition = condition;
  const language = parseLanguage(item.language);
  if (language) out.language = language;
  const loc = item.locationId ?? item.location_id;
  if (loc != null && loc !== '' && (!locationIds || locationIds.has(Number(loc)))) out.locationId = Number(loc);
  const price = parseMoney(item.purchasePrice ?? item.purchase_price);
  if (price != null) {
    out.purchasePrice = price;
    out.purchaseCurrency = parseCurrency(item.purchaseCurrency ?? item.purchase_currency) || currentPriceSource().currency;
  }
  const acquired = parseDate(item.acquiredAt ?? item.acquired_at);
  if (acquired) out.acquiredAt = acquired;
  if (item.notes) out.notes = String(item.notes).slice(0, 500);
  return out;
}

/** Every stack of one card, with its printing, price and location. */
export function getCardStacks(userId, cardId) {
  const settings = getCopySettings(userId);
  const locations = new Map(listLocations(userId).map((l) => [l.id, l]));
  const stacks = allStacks(userId, settings, { cardIds: [Number(cardId)] })
    .map((s) => ({ ...s, location: s.location_id != null ? locations.get(s.location_id)?.label ?? null : null }))
    .sort((a, b) => a.set_code.localeCompare(b.set_code) || String(a.collector_number).localeCompare(String(b.collector_number), undefined, { numeric: true }) || a.id - b.id);
  return { stacks, settings };
}

function ownStack(userId, id) {
  const s = db.get(`SELECT * FROM owned_printings WHERE id = ? AND user_id = ?`, [Number(id), userId]);
  if (!s) throw badRequest('Those copies are no longer in your collection', 404);
  return s;
}

/** Validated stack changes from a request: { condition, language, locationId, purchasePrice, purchaseCurrency, acquiredAt, notes }. */
function stackChanges(userId, body, stack) {
  const out = {};
  if (body.condition !== undefined) {
    if (!CONDITIONS.includes(body.condition)) throw badRequest(`condition must be one of ${CONDITIONS.join(', ')}`);
    out.condition = body.condition;
  }
  if (body.language !== undefined) {
    if (!LANGUAGE_CODES.has(body.language)) throw badRequest('Unknown language');
    out.language = body.language;
  }
  const loc = body.locationId !== undefined ? body.locationId : body.location_id;
  if (loc !== undefined) {
    out.locationId = loc === null || loc === '' ? null : Number(loc);
    if (out.locationId != null) ownLocation(userId, out.locationId);
  }
  const price = body.purchasePrice !== undefined ? body.purchasePrice : body.purchase_price;
  if (price !== undefined) {
    if (price === null || price === '') out.purchasePrice = null;
    else {
      const p = parseMoney(price);
      if (p == null) throw badRequest('purchasePrice must be a price, like 1.50');
      out.purchasePrice = p;
      // A client that doesn't know about currencies sends the old price back unchanged
      if (p !== stack.purchase_price) out.purchaseCurrency = currentPriceSource().currency;
    }
  }
  const currency = body.purchaseCurrency !== undefined ? body.purchaseCurrency : body.purchase_currency;
  if (currency !== undefined && currency !== null) {
    out.purchaseCurrency = parseCurrency(currency);
    if (!out.purchaseCurrency) throw badRequest('purchaseCurrency must be a currency code, like EUR');
  }
  const acquired = body.acquiredAt !== undefined ? body.acquiredAt : body.acquired_at;
  if (acquired !== undefined) {
    if (acquired === null || acquired === '') out.acquiredAt = null;
    else {
      const d = parseDate(acquired);
      if (!d) throw badRequest('acquiredAt must be a date (YYYY-MM-DD)');
      out.acquiredAt = d;
    }
  }
  if (body.notes !== undefined) out.notes = body.notes ? String(body.notes).slice(0, 500) : null;
  return out;
}

/**
 * Change some or all copies of a stack. `count` (default: the whole stack) copies get the changes;
 * when that's fewer than the stack has, they split off into their own stack ("move 2 of these 4 to
 * Binder 2"), merging with a stack that already has that key. `quantity` sets the stack's size
 * instead (copies leave the collection, so decks give back what's gone).
 */
export function updateStack(userId, stackId, body = {}) {
  return db.transaction(() => {
    const stack = ownStack(userId, stackId);
    if (body.quantity !== undefined) {
      const q = Number(body.quantity);
      if (!Number.isInteger(q) || q < 0) throw badRequest('quantity must be a whole number');
      if (q === 0) db.run(`DELETE FROM owned_printings WHERE id = ?`, [stack.id]);
      else db.run(`UPDATE owned_printings SET quantity = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [q, stack.id]);
      const cardId = db.get(`SELECT card_id FROM printings WHERE id = ?`, [stack.printing_id]).card_id;
      releaseExcess(db, userId, [cardId]);
      return { id: q ? stack.id : null };
    }
    const count = body.count == null ? stack.quantity : Number(body.count);
    if (!Number.isInteger(count) || count < 1 || count > stack.quantity) throw badRequest(`count must be between 1 and ${stack.quantity}`);
    const id = moveFromStack(db, stack, stackChanges(userId, body, stack), count);
    return { id };
  });
}

/** Put several stacks of one printing and finish together, in the first one's place and condition. */
export function mergeStacks(userId, ids = []) {
  if (!Array.isArray(ids) || ids.length < 2) throw badRequest('Pick at least two stacks to merge');
  return db.transaction(() => {
    const stacks = ids.map((id) => ownStack(userId, id));
    const [target] = stacks;
    for (const s of stacks.slice(1)) {
      if (s.printing_id !== target.printing_id || s.finish !== target.finish) throw badRequest('Only copies of the same printing and finish can be merged');
    }
    for (const s of stacks.slice(1)) {
      if (s.id === target.id) continue;
      moveFromStack(db, s, { condition: target.condition, language: target.language, locationId: target.location_id });
    }
    return { id: target.id };
  });
}

/** Move whole stacks, or every copy of some cards, to a location (null: not put away anywhere). */
export function moveToLocation(userId, { cardIds = [], stackIds = [], locationId = null } = {}) {
  const target = locationId == null || locationId === '' ? null : Number(locationId);
  if (target != null) ownLocation(userId, target);
  return db.transaction(() => {
    const stacks = [];
    for (const id of stackIds || []) stacks.push(ownStack(userId, id));
    const cards = (cardIds || []).map(Number).filter(Number.isInteger);
    if (cards.length) {
      stacks.push(...inChunks(cards, (ph, chunk) => db.all(
        `SELECT op.* FROM owned_printings op JOIN printings p ON p.id = op.printing_id WHERE op.user_id = ? AND p.card_id IN (${ph})`,
        [userId, ...chunk]
      )));
    }
    let moved = 0;
    const done = new Set();
    for (const s of stacks) {
      if (done.has(s.id)) continue;
      done.add(s.id);
      const fresh = db.get(`SELECT * FROM owned_printings WHERE id = ?`, [s.id]);
      if (!fresh || fresh.location_id === target) continue;
      moveFromStack(db, fresh, { locationId: target });
      moved += fresh.quantity;
    }
    return { moved };
  });
}

// ---------------------------------------------------------------------------
// Which copies are in which deck
// ---------------------------------------------------------------------------

/**
 * Hand the user's stacks out to deck rows for these cards (see assignStacks). Returns
 * { rows, stacks: Map id → stack, pieces: Map row id → [{ stack_id, quantity }], locations }.
 */
function assignmentsFor(userId, cardIds, settings) {
  const locations = listLocations(userId);
  const locById = new Map(locations.map((l) => [l.id, l]));
  const deckOfLocation = new Map(locations.filter((l) => l.deck_id != null).map((l) => [l.id, l.deck_id]));
  const rows = holdingRows(db, userId, cardIds).filter((r) => r.owned_quantity > 0);
  const stacks = allStacks(userId, settings, { cardIds }).map((s) => ({
    ...s,
    location_id: s.location_id != null && locById.has(s.location_id) ? s.location_id : null,
  })).map((s) => ({ ...s, location_order: s.location_id != null ? locById.get(s.location_id).order : null }));
  const pieces = new Map();
  const rowsByCard = new Map();
  for (const r of rows) {
    if (!rowsByCard.has(r.card_id)) rowsByCard.set(r.card_id, []);
    rowsByCard.get(r.card_id).push(r);
  }
  const stacksByCard = new Map();
  for (const s of stacks) {
    if (!stacksByCard.has(s.card_id)) stacksByCard.set(s.card_id, []);
    stacksByCard.get(s.card_id).push(s);
  }
  for (const [cardId, cardRows] of rowsByCard) {
    for (const [rowId, list] of assignStacks(cardRows, stacksByCard.get(cardId) || [], deckOfLocation)) pieces.set(rowId, list);
  }
  return { rows, stacks: new Map(stacks.map((s) => [s.id, s])), pieces, locations, locById, deckOfLocation };
}

function deckFor(userId, deckId) {
  const deck = db.get(`SELECT id, name, format FROM decks WHERE id = ? AND user_id = ?`, [deckId, userId]);
  if (!deck) throw badRequest('Deck not found', 404);
  return deck;
}

function deckRows(deckId) {
  return db.all(
    `SELECT dc.id, dc.quantity, dc.owned_quantity, dc.proxy_quantity, dc.printing_id, p.card_id, p.set_code, p.collector_number,
            c.name, ${BOARD_SQL} AS board_type
     FROM deck_cards dc JOIN printings p ON p.id = dc.printing_id JOIN cards c ON c.id = p.card_id
     WHERE dc.deck_id = ? AND ${BOARD_SQL} != 'maybeboard'`,
    [deckId]
  );
}

function lineFor(piece, stack, row, loc, extra = {}) {
  return {
    stack_id: stack.id,
    card_id: stack.card_id,
    name: stack.name,
    quantity: piece.quantity,
    set_code: stack.set_code,
    set_name: stack.set_name,
    collector_number: stack.collector_number,
    finish: stack.finish,
    condition: stack.condition,
    language: stack.language,
    image_url: stack.image_url,
    board: row.board_type,
    // The deck lists a different printing than the copy you'll pull
    listed: stack.printing_id !== row.printing_id ? { set_code: row.set_code, collector_number: row.collector_number } : null,
    location_id: loc?.id ?? null,
    location_order: loc?.order ?? null,
    ...extra,
  };
}

const locationView = (l) => (l ? { id: l.id, name: l.name, label: l.label, kind: l.kind, deck_id: l.deck_id } : null);

/**
 * What to pull for a deck: the copies it holds (per-deck ownership), where each one is, grouped by
 * location in walking order. Copies already in this deck's own deck box come first, as "already
 * there". Also lists what the deck is short of and its proxies, so the list is the whole deck.
 */
export function getPullList(userId, deckId) {
  const deck = deckFor(userId, deckId);
  const settings = getCopySettings(userId);
  const rows = deckRows(deck.id);
  const cardIds = [...new Set(rows.map((r) => r.card_id))];
  const a = assignmentsFor(userId, cardIds, settings);
  const lines = [];
  for (const row of rows) {
    for (const piece of a.pieces.get(row.id) || []) {
      const stack = a.stacks.get(piece.stack_id);
      const loc = stack.location_id != null ? a.locById.get(stack.location_id) : null;
      lines.push(lineFor(piece, stack, row, loc, { in_deck_box: loc?.deck_id === deck.id }));
    }
  }
  const groups = groupByLocation(lines).map((g) => ({ location: locationView(a.locById.get(g.location_id)), lines: g.lines }));
  // This deck's own box first: those cards are already where they belong
  groups.sort((x, y) => (y.location?.deck_id === deck.id) - (x.location?.deck_id === deck.id));
  const missing = rows
    .map((r) => ({ name: r.name, card_id: r.card_id, set_code: r.set_code, collector_number: r.collector_number, board: r.board_type,
      proxies: Math.min(r.proxy_quantity, Math.max(0, r.quantity - r.owned_quantity)),
      short: Math.max(0, r.quantity - r.owned_quantity - r.proxy_quantity) }))
    .filter((m) => m.short > 0 || m.proxies > 0)
    .sort((x, y) => x.name.localeCompare(y.name));
  return {
    deck,
    groups,
    missing,
    totals: {
      copies: lines.reduce((n, l) => n + l.quantity, 0),
      listed: rows.reduce((n, r) => n + r.quantity, 0),
      proxies: missing.reduce((n, m) => n + m.proxies, 0),
      short: missing.reduce((n, m) => n + m.short, 0),
    },
  };
}

/**
 * Where each of a deck's copies goes when it's taken apart. A copy whose stack lives in a binder
 * or box goes back there. A copy with no home (in this deck's box, or not put away anywhere) gets
 * a suggestion: where you keep the same printing, else the same card, else that set.
 */
export function getPutAwayList(userId, deckId) {
  const deck = deckFor(userId, deckId);
  const settings = getCopySettings(userId);
  const rows = deckRows(deck.id);
  const cardIds = [...new Set(rows.map((r) => r.card_id))];
  const a = assignmentsFor(userId, cardIds, settings);

  // Homes: every stack the user has in a real (non deck box) location
  const homes = { byPrinting: new Map(), byCard: new Map(), bySet: new Map() };
  const bump = (map, key, loc, n) => {
    if (!map.has(key)) map.set(key, new Map());
    map.get(key).set(loc, (map.get(key).get(loc) || 0) + n);
  };
  const isHome = (loc) => loc && loc.kind !== 'deck_box' && loc.deck_id == null;
  for (const s of db.all(
    `SELECT op.location_id, op.printing_id, op.quantity, p.card_id, p.set_code FROM owned_printings op JOIN printings p ON p.id = op.printing_id
     WHERE op.user_id = ? AND op.location_id IS NOT NULL`, [userId]
  )) {
    if (!isHome(a.locById.get(s.location_id))) continue;
    bump(homes.byPrinting, s.printing_id, s.location_id, s.quantity);
    bump(homes.byCard, s.card_id, s.location_id, s.quantity);
    bump(homes.bySet, s.set_code, s.location_id, s.quantity);
  }

  const lines = [];
  for (const row of rows) {
    for (const piece of a.pieces.get(row.id) || []) {
      const stack = a.stacks.get(piece.stack_id);
      const from = stack.location_id != null ? a.locById.get(stack.location_id) : null;
      let dest = isHome(from) ? from : null;
      let suggested = false;
      if (!dest) {
        const id = suggestHome(stack, homes);
        dest = id != null ? a.locById.get(id) : null;
        suggested = !!dest;
      }
      lines.push(lineFor(piece, stack, row, dest, { suggested, from: locationView(from) }));
    }
  }
  return {
    deck,
    groups: groupByLocation(lines).map((g) => ({ location: locationView(a.locById.get(g.location_id)), lines: g.lines })),
    totals: { copies: lines.reduce((n, l) => n + l.quantity, 0), homeless: lines.filter((l) => l.location_id == null).reduce((n, l) => n + l.quantity, 0) },
  };
}

// ---------------------------------------------------------------------------
// Cost basis and the bulk boxes
// ---------------------------------------------------------------------------

/**
 * Cost basis against today's value: totals, the best and worst positions, and spending by month,
 * by deck (the cost of the copies each deck holds) and by set.
 */
export function getCostReport(userId) {
  const settings = getCopySettings(userId);
  const stacks = allStacks(userId, settings);
  const summary = costSummary(stacks);
  const foreign = (test) => stacks.reduce((n, s) => n + (s.purchase_price != null && s.purchase_currency !== currentPriceSource().currency && test(s) ? s.quantity : 0), 0);
  const totalValue = Math.round(stacks.reduce((n, s) => n + s.quantity * (s.value_each || 0), 0) * 100) / 100;
  const { best, worst } = positions(stacks, 8);
  const slim = (p) => ({ stack_id: p.id, card_id: p.card_id, name: p.name, set_code: p.set_code, finish: p.finish, condition: p.condition,
    quantity: p.quantity, purchase_price: p.purchase_price, purchase_currency: p.purchase_currency, cost_each: p.cost_each, value_each: p.value_each, cost: p.cost, value: p.value, gain: p.gain, gainPct: p.gainPct });

  // By deck: which stacks each deck's copies come from
  const priced = stacks.filter((s) => costOf(s) != null);
  const pricedCards = [...new Set(priced.map((s) => s.card_id))];
  const byDeck = new Map();
  if (pricedCards.length) {
    const a = assignmentsFor(userId, pricedCards, settings);
    for (const row of a.rows) {
      for (const piece of a.pieces.get(row.id) || []) {
        const stack = a.stacks.get(piece.stack_id);
        if (costOf(stack) == null) continue;
        const d = byDeck.get(row.deck_id) || { deck_id: row.deck_id, key: row.deck_name, spent: 0, copies: 0 };
        d.spent += piece.quantity * costOf(stack);
        d.copies += piece.quantity;
        byDeck.set(row.deck_id, d);
      }
    }
  }
  const setNames = new Map(stacks.map((s) => [s.set_code, s.set_name]));
  return {
    settings,
    currency: currentPriceSource().currency,
    // Copies bought in another currency: counted at this day's rate, or left out if there is none
    exchange: { day: latestRates().day, converted: foreign((s) => s.cost_each != null), missing: foreign((s) => s.cost_each == null) },
    legacy: getLegacyAmounts(userId),
    summary: { ...summary, totalValue },
    best: best.map(slim),
    worst: worst.map(slim),
    byMonth: spendingBy(stacks, monthOf),
    byDeck: [...byDeck.values()].map((d) => ({ ...d, spent: Math.round(d.spent * 100) / 100 })).sort((x, y) => y.spent - x.spent),
    bySet: spendingBy(stacks, (s) => s.set_code).map((g) => ({ ...g, name: setNames.get(g.key) || g.key.toUpperCase() })).sort((x, y) => y.spent - x.spent),
  };
}

/** Copies in box-type locations worth at least `min` each (default: the user's bulk threshold). */
export function getBulkWorthSorting(userId, min = null) {
  const settings = getCopySettings(userId);
  const threshold = min != null && Number.isFinite(Number(min)) ? Number(min) : settings.bulkThreshold;
  const locations = listLocations(userId);
  const boxes = new Map(locations.filter((l) => l.kind === 'box').map((l) => [l.id, l]));
  const stacks = boxes.size ? allStacks(userId, settings).filter((s) => boxes.has(s.location_id) && (s.value_each ?? 0) >= threshold) : [];
  return {
    threshold,
    binders: locations.filter((l) => l.kind === 'binder'),
    lines: stacks
      .map((s) => ({ stack_id: s.id, card_id: s.card_id, name: s.name, set_code: s.set_code, collector_number: s.collector_number, finish: s.finish,
        condition: s.condition, quantity: s.quantity, value_each: Math.round(s.value_each * 100) / 100, image_url: s.image_url,
        location: locationView(boxes.get(s.location_id)) }))
      .sort((a, b) => b.value_each - a.value_each || a.name.localeCompare(b.name)),
  };
}

// ---------------------------------------------------------------------------
// Backups
// ---------------------------------------------------------------------------

/** Locations and copy settings for a backup of these users. */
export function copiesForBackup(userIds) {
  if (!userIds.length) return { storage_locations: [], copy_settings: [] };
  const list = userIds.map(() => '?').join(',');
  return {
    storage_locations: db.all(
      `SELECT id, user_id, name, kind, parent_id, deck_id, sort_order, notes, created_at, updated_at
       FROM storage_locations WHERE user_id IN (${list}) ORDER BY id`, userIds
    ),
    copy_settings: db.all(
      `SELECT id AS user_id, track_condition, track_purchase_price, track_locations, copy_settings, legacy_currency
       FROM users WHERE id IN (${list})`, userIds
    ),
  };
}

/**
 * Restore locations and copy settings, before owned printings so stacks can point at locations.
 * A location that already exists for the user (same name, same parent) is reused rather than
 * duplicated, so restoring a backup over itself changes nothing. Nothing is ever deleted here.
 * `targetUser(oldUserId)` gives the user id in this database. Returns Map backup id → id here.
 */
export function restoreLocations(data, restoredUserIds, targetUser, errors = []) {
  const map = new Map();
  for (const s of data?.copy_settings || []) {
    if (!restoredUserIds.includes(s.user_id)) continue;
    let extra = {};
    try { extra = s.copy_settings ? JSON.parse(s.copy_settings) : {}; } catch { extra = {}; }
    setCopySettings(targetUser(s.user_id), { ...extra, trackCondition: s.track_condition === 1, trackPurchasePrice: s.track_purchase_price === 1, trackLocations: s.track_locations === 1 });
    const legacy = parseCurrency(s.legacy_currency);
    if (legacy) db.run('UPDATE users SET legacy_currency = ? WHERE id = ?', [legacy, targetUser(s.user_id)]);
  }
  const rows = (data?.storage_locations || []).filter((l) => restoredUserIds.includes(l.user_id));
  const find = db.prepare(`SELECT id FROM storage_locations WHERE user_id = ? AND name = ? AND IFNULL(parent_id, 0) = IFNULL(?, 0)`);
  const insert = db.prepare(
    `INSERT INTO storage_locations (user_id, name, kind, parent_id, sort_order, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP), COALESCE(?, CURRENT_TIMESTAMP))`
  );
  // Parents first, so children can point at them
  const ordered = [...rows.filter((l) => l.parent_id == null), ...rows.filter((l) => l.parent_id != null)];
  for (const l of ordered) {
    try {
      const userId = targetUser(l.user_id);
      const parentId = l.parent_id != null ? map.get(l.parent_id) ?? null : null;
      const name = String(l.name || 'Location').slice(0, 80);
      const existing = find.get(userId, name, parentId);
      if (existing) {
        map.set(l.id, existing.id);
        continue;
      }
      const info = insert.run(userId, name, isLocationKind(l.kind) ? l.kind : 'other', parentId, Number(l.sort_order) || 0, l.notes ?? null, l.created_at ?? null, l.updated_at ?? null);
      map.set(l.id, Number(info.lastInsertRowid));
    } catch (e) {
      errors.push(`Location ${l.name}: ${e.message}`);
    }
  }
  return map;
}

/** After decks are restored: link deck boxes to the restored decks. */
export function linkRestoredLocations(data, locationIdMap, deckIdMap) {
  const set = db.prepare(`UPDATE storage_locations SET deck_id = ? WHERE id = ? AND deck_id IS NULL`);
  for (const l of data?.storage_locations || []) {
    if (l.deck_id == null || !locationIdMap.has(l.id) || !deckIdMap.has(l.deck_id)) continue;
    set.run(deckIdMap.get(l.deck_id), locationIdMap.get(l.id));
  }
}

/**
 * Restore one owned stack: the stack with the backup's key (printing, finish, condition, language,
 * location) gets the backup's quantity and details, as a restored row always has. Backups from
 * before copy details have none of those fields, so they land on the default stack, exactly as
 * they restored before.
 *
 * Two backup rows can land on one stack (stacks restored into a server whose locations didn't map,
 * or a stacked backup with its details stripped): `seen` holds the stacks this restore already
 * set, and later rows add to them instead of overwriting, so no copies are lost.
 */
export function restoreStack(userId, printingId, owned, locationIdMap, seen = new Set()) {
  const condition = CONDITIONS.includes(owned.condition) ? owned.condition : 'NM';
  const language = LANGUAGE_CODES.has(owned.language) ? owned.language : 'en';
  const locationId = owned.location_id != null ? locationIdMap.get(owned.location_id) ?? null : null;
  const finish = ['nonfoil', 'foil', 'etched'].includes(owned.finish) ? owned.finish : 'nonfoil';
  const price = owned.purchase_price != null ? parseMoney(owned.purchase_price) : null;
  const currency = price == null ? null : parseCurrency(owned.purchase_currency);
  const acquired = parseDate(owned.acquired_at);
  const notes = owned.notes ? String(owned.notes).slice(0, 500) : null;
  const existing = db.get(
    `SELECT id FROM owned_printings WHERE user_id = ? AND printing_id = ? AND finish = ? AND condition = ? AND language = ? AND IFNULL(location_id, 0) = IFNULL(?, 0)`,
    [userId, printingId, finish, condition, language, locationId]
  );
  if (existing && seen.has(existing.id)) {
    const cur = db.get(`SELECT quantity, purchase_price, purchase_currency, notes FROM owned_printings WHERE id = ?`, [existing.id]);
    const paid = joinedPrice(db, userId, cur, owned.quantity, price, currency);
    db.run(
      `UPDATE owned_printings SET quantity = quantity + ?, purchase_price = ?, purchase_currency = ?, acquired_at = COALESCE(acquired_at, ?), notes = ? WHERE id = ?`,
      [owned.quantity, paid.price, paid.currency, acquired, [cur.notes || notes, paid.note].filter(Boolean).join('; ') || null, existing.id]
    );
  } else if (existing) {
    db.run(
      `UPDATE owned_printings SET quantity = ?, purchase_currency = CASE WHEN ? IS NULL THEN purchase_currency ELSE ? END,
         purchase_price = COALESCE(?, purchase_price), acquired_at = COALESCE(?, acquired_at),
         notes = COALESCE(?, notes), updated_at = COALESCE(?, CURRENT_TIMESTAMP) WHERE id = ?`,
      [owned.quantity, price, currency, price, acquired, notes, owned.updated_at ?? null, existing.id]
    );
    seen.add(existing.id);
  } else {
    seen.add(Number(db.run(
      `INSERT INTO owned_printings (user_id, printing_id, quantity, finish, condition, language, location_id, purchase_price, purchase_currency, acquired_at, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP), COALESCE(?, CURRENT_TIMESTAMP))`,
      [userId, printingId, owned.quantity, finish, condition, language, locationId, price, currency, acquired, notes, owned.created_at ?? null, owned.updated_at ?? null]
    ).lastInsertRowid));
  }
}
