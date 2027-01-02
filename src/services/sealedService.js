/**
 * Sealed product: the catalog from MTGJSON (see scripts/import-sealed.js for the sources), the
 * user's owned lots, opening products into the collection and decks, and expected value.
 *
 * Prices: sealed prices are Card Kingdom retail in dollars or Cardmarket's trend in euros
 * (sealed_prices), because MTGJSON has none. A lot can carry a manual value, which wins. Card prices
 * for decklists and EV follow the user's price source. What was paid keeps its currency and is
 * converted to compare it.
 *
 * Product images come from TCGplayer's public image CDN by product id
 * (https://tcgplayer-cdn.tcgplayer.com/product/<id>_200w.jpg, checked December 2026, no auth);
 * the browser loads them directly and falls back to an icon when one is missing.
 */
import db from '../db/connection.js';
import {
  pickCardPrice, pickSealedPrice, boosterExpectedValue, valueContents, openContents,
  sealedTotals, parsePullList, productKind, PRODUCT_KINDS, categoryLabel, needsPulls,
} from '../../shared/sealed.js';
import { claimFreeCopiesForDeck, releaseExcessCopies } from './ownershipService.js';
import { defaultPrintingOrderSql } from './pricingService.js';
import { currentPriceSource } from '../utils/priceSource.js';
import { legacyCurrency, toCurrentCurrency } from './exchangeRateService.js';
import { LEGACY_CURRENCY, parseCurrency } from '../../shared/currency.js';
import { addToStack } from '../db/stacks.js';

const bad = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const parse = (text, fallback = null) => {
  if (text == null) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
};
const money = (v) => {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 10_000_000) throw bad('Prices must be a positive number');
  return Math.round(n * 100) / 100;
};
const text = (v, max = 200) => {
  if (v === undefined) return undefined;
  const s = String(v ?? '').trim().slice(0, max);
  return s || null;
};
const isoDate = (v) => {
  if (v === undefined) return undefined;
  if (!v) return null;
  const s = String(v).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw bad('Dates must look like 2026-12-03');
  return s;
};
const imageFor = (p) => (p.tcgplayer_product_id ? `https://tcgplayer-cdn.tcgplayer.com/product/${p.tcgplayer_product_id}_200w.jpg` : null);

// ---------------------------------------------------------------------------
// Prices and lookups
// ---------------------------------------------------------------------------

const PRICE_ROWS_SQL = `SELECT provider, price_type, price FROM prices WHERE printing_uuid = ?`;

function cardPriceLookup() {
  const stmt = db.prepare(PRICE_ROWS_SQL);
  const cache = new Map();
  const { providers } = currentPriceSource();
  return (uuid, finish = 'nonfoil') => {
    const key = `${uuid}|${finish}`;
    if (!cache.has(key)) cache.set(key, pickCardPrice(stmt.all(uuid), finish, providers));
    return cache.get(key);
  };
}

/** Which stores' sealed prices to read: only Card Kingdom's are known in dollars, whatever the US store. */
const sealedProviders = () => (currentPriceSource().currency === 'EUR' ? ['cardmarket'] : ['tcgplayer', 'cardkingdom', 'manapool']);

function sealedPriceRows(uuid) {
  return db.all(`SELECT provider, price_type, price, updated_at FROM sealed_prices WHERE sealed_uuid = ?`, [uuid]);
}

function marketPrice(uuid) {
  return pickSealedPrice(sealedPriceRows(uuid), sealedProviders());
}

function productRow(uuid) {
  return db.get(`SELECT * FROM sealed_products WHERE uuid = ?`, [uuid]);
}

function deckRow(set, name) {
  return db.get(`SELECT * FROM sealed_decks WHERE set_code = ? AND name = ? LIMIT 1`, [String(set).toUpperCase(), name]);
}

// Booster EV is the same for every box of a set, so keep it for a while. Prices only change at a sync.
const EV_TTL_MS = 15 * 60 * 1000;
const evCache = new Map();

function boosterEv(set, code, minPrice = 0) {
  const key = `${String(set).toUpperCase()}|${code}|${minPrice}|${currentPriceSource().id}`;
  const hit = evCache.get(key);
  if (hit && Date.now() - hit.at < EV_TTL_MS) return hit.result;
  const row = db.get(`SELECT configs, sheets FROM sealed_boosters WHERE set_code = ? AND booster_name = ?`, [String(set).toUpperCase(), code]);
  let result = null;
  if (row) {
    const price = cardPriceLookup();
    result = boosterExpectedValue({ configs: parse(row.configs, []), sheets: parse(row.sheets, {}) }, (uuid, foil) => price(uuid, foil ? 'foil' : 'nonfoil'), { minPrice, top: 12 });
  }
  evCache.set(key, { at: Date.now(), result });
  if (evCache.size > 500) evCache.delete(evCache.keys().next().value);
  return result;
}

/** The lookups shared/sealed.js needs to value contents. */
function valuationContext(minPrice = 0) {
  const price = cardPriceLookup();
  const deckValues = new Map();
  return {
    cardPrice: (uuid, foil) => price(uuid, foil ? 'foil' : 'nonfoil'),
    deckValue: (set, name) => {
      const key = `${set}|${name}`;
      if (!deckValues.has(key)) {
        const deck = deckRow(set, name);
        deckValues.set(key, deck ? parse(deck.cards, []).reduce((sum, [uuid, count, , finish]) => sum + (price(uuid, finish) ?? 0) * count, 0) : null);
      }
      return deckValues.get(key);
    },
    boosterEv: (set, code) => boosterEv(set, code, minPrice)?.ev ?? null,
    productContents: (uuid) => parse(productRow(uuid)?.contents, null),
  };
}

function contentsValue(product, minPrice = 0) {
  return valueContents(parse(product.contents, {}), valuationContext(minPrice));
}

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------

export function catalogStatus() {
  const row = db.get(`SELECT COUNT(*) AS products, (SELECT COUNT(*) FROM sealed_prices) AS prices FROM sealed_products`);
  return { products: row.products, prices: row.prices };
}

/** Sets that have sealed products, newest first, for the browse filter. */
export function sealedSets() {
  return db.all(`
    SELECT sp.set_code AS code, COALESCE(s.name, sp.set_code) AS name, MAX(COALESCE(s.release_date, sp.release_date)) AS release_date, COUNT(*) AS products
    FROM sealed_products sp LEFT JOIN sets s ON s.code = sp.set_code
    GROUP BY sp.set_code ORDER BY release_date DESC, name
  `);
}

const SORTS = {
  release: 'COALESCE(sp.release_date, \'\') DESC, sp.name',
  name: 'sp.name COLLATE NOCASE',
  price: 'price IS NULL, price DESC, sp.name',
  price_asc: 'price IS NULL, price ASC, sp.name',
};

/** Search the catalog: { q, set, kind, sort, limit, offset }. */
export function searchProducts(userId, { q = '', set = '', kind = '', sort = 'release', limit = 60, offset = 0, priced = false } = {}) {
  const where = [];
  const params = [];
  for (const word of String(q).trim().split(/\s+/).filter(Boolean).slice(0, 8)) {
    where.push(`(sp.name LIKE ? ESCAPE '\\' OR sp.set_code = ?)`);
    params.push(`%${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%`, word.toUpperCase());
  }
  if (set) {
    where.push('sp.set_code = ?');
    params.push(String(set).toUpperCase());
  }
  if (priced) where.push('price IS NOT NULL');
  const kindDef = PRODUCT_KINDS.find((k) => k.id === kind);
  const rows = db.all(`
    SELECT sp.uuid, sp.set_code, sp.name, sp.category, sp.subtype, sp.release_date, sp.card_count, sp.tcgplayer_product_id,
      COALESCE(s.name, sp.set_code) AS set_name,
      (SELECT price FROM sealed_prices WHERE sealed_uuid = sp.uuid AND price_type = 'normal' AND provider IN (${sealedProviders().map((p) => `'${p}'`).join(', ')}) ORDER BY CASE provider WHEN 'tcgplayer' THEN 0 WHEN 'cardkingdom' THEN 1 ELSE 2 END LIMIT 1) AS price,
      (SELECT COALESCE(SUM(quantity), 0) FROM owned_sealed WHERE user_id = ? AND sealed_uuid = sp.uuid) AS owned
    FROM sealed_products sp LEFT JOIN sets s ON s.code = sp.set_code
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY ${SORTS[sort] || SORTS.release}
  `, [userId, ...params]);
  // Kinds are defined in JS (shared with the browser), so filter here; the catalog is ~4k rows
  const filtered = kindDef ? rows.filter((r) => kindDef.test(r)) : rows;
  const lim = Math.max(1, Math.min(200, Number(limit) || 60));
  const off = Math.max(0, Number(offset) || 0);
  return {
    total: filtered.length,
    products: filtered.slice(off, off + lim).map((r) => ({ ...r, kind: productKind(r), image_url: imageFor(r) })),
  };
}

function printingInfo(uuid) {
  return db.get(`
    SELECT p.id AS printing_id, p.uuid, p.card_id, p.set_code, p.collector_number, p.rarity, p.image_url, c.name, c.type_line, c.mana_cost
    FROM printings p JOIN cards c ON c.id = p.card_id WHERE p.uuid = ?`, [uuid]);
}

/** A precon decklist with card data and prices. */
function resolveDeck(set, name) {
  const deck = deckRow(set, name);
  if (!deck) return { set, name, missing: true, cards: [], value: null };
  const price = cardPriceLookup();
  const cards = [];
  let value = 0;
  for (const [uuid, count, board, finish] of parse(deck.cards, [])) {
    const info = printingInfo(uuid);
    const each = price(uuid, finish);
    value += (each ?? 0) * count;
    cards.push({ uuid, count, board, finish, price: each, ...(info || { name: 'Unknown card', missing: true }) });
  }
  const BOARD_ORDER = { commander: 0, mainboard: 1, sideboard: 2 };
  cards.sort((a, b) => BOARD_ORDER[a.board] - BOARD_ORDER[b.board] || (b.price ?? 0) - (a.price ?? 0));
  return { set: deck.set_code, name: deck.name, type: deck.type, release_date: deck.release_date, cards, value, count: cards.reduce((s, c) => s + c.count, 0) };
}

/** A booster's EV with names and images on its best pulls. */
function resolveBooster(set, code, minPrice) {
  const ev = boosterEv(set, code, minPrice);
  if (!ev) return { set: String(set).toUpperCase(), code, missing: true };
  return {
    set: String(set).toUpperCase(),
    code,
    ev: ev.ev,
    cardsPerPack: ev.cardsPerPack,
    unpriced: ev.unpriced,
    priced: ev.priced,
    sheets: ev.sheets,
    top: ev.top.map((t) => ({ ...t, ...(printingInfo(t.uuid) || {}) })),
  };
}

function resolveContents(contents, minPrice, depth = 0) {
  if (!contents || depth > 3) return null;
  const price = cardPriceLookup();
  return {
    cards: (contents.card || []).map((c) => ({ ...c, price: price(c.uuid, c.foil ? 'foil' : 'nonfoil'), ...(printingInfo(c.uuid) || {}), name: c.name })),
    decks: (contents.deck || []).map((d) => resolveDeck(d.set, d.name)),
    packs: (contents.pack || []).map((p) => resolveBooster(p.set, p.code, minPrice)),
    sealed: (contents.sealed || []).map((s) => {
      const child = productRow(s.uuid);
      return { uuid: s.uuid, name: s.name, count: Number(s.count) || 1, known: !!child, price: marketPrice(s.uuid), image_url: child ? imageFor(child) : null };
    }),
    other: (contents.other || []).map((o) => o.name),
    variable: (contents.variable || []).map((v) => ({
      options: (v.configs || []).map((config) => ({ weight: Number(config.variable_config?.[0]?.weight) || 1, contents: resolveContents(config, minPrice, depth + 1) })),
    })),
  };
}

function lotsFor(userId, uuid = null) {
  const legacy = legacyCurrency(userId);
  const toCurrent = toCurrentCurrency();
  return db.all(`
    SELECT os.*, sp.name, sp.set_code, sp.category, sp.subtype, sp.release_date, sp.tcgplayer_product_id, sp.contents IS NOT NULL AS has_contents,
      COALESCE(s.name, sp.set_code) AS set_name
    FROM owned_sealed os
    LEFT JOIN sealed_products sp ON sp.uuid = os.sealed_uuid
    LEFT JOIN sets s ON s.code = sp.set_code
    WHERE os.user_id = ? ${uuid ? 'AND os.sealed_uuid = ?' : ''}
    ORDER BY os.created_at, os.id
  `, uuid ? [userId, uuid] : [userId]).map((lot) => {
    const market = marketPrice(lot.sealed_uuid);
    const currency = lot.currency || legacy;
    return {
      ...lot,
      currency,
      cost_each: toCurrent(lot.purchase_price, currency),
      name: lot.name || 'Product no longer in card data',
      kind: lot.category ? productKind(lot) : 'other',
      image_url: imageFor(lot),
      market_price: market,
      unit_value: lot.manual_value == null ? market : toCurrent(lot.manual_value, currency),
    };
  });
}

/** Everything about one product: prices, what's inside, what it's worth opened, your lots. */
export function getProduct(userId, uuid, { minPrice = 0 } = {}) {
  const product = productRow(uuid);
  if (!product) throw bad('Product not found', 404);
  const contents = parse(product.contents, {});
  const providers = sealedProviders();
  const priceRows = sealedPriceRows(uuid).filter((r) => providers.includes(r.provider));
  const value = contentsValue(product, minPrice);
  const urls = parse(product.purchase_urls, {}) || {};
  const ck = db.get(`SELECT 1 FROM sealed_prices WHERE sealed_uuid = ? AND provider = 'cardkingdom'`, [uuid]);
  return {
    product: {
      uuid: product.uuid,
      name: product.name,
      set_code: product.set_code,
      set_name: db.get(`SELECT name FROM sets WHERE code = ?`, [product.set_code])?.name || product.set_code,
      category: product.category,
      category_label: categoryLabel(product.category),
      subtype: product.subtype,
      kind: productKind(product),
      release_date: product.release_date,
      card_count: product.card_count,
      image_url: imageFor(product),
      tcgplayer_url: urls.tcgplayer || null,
      cardkingdom: !!ck,
    },
    price: pickSealedPrice(priceRows, providers),
    buylist: priceRows.find((r) => r.price_type === 'buylist')?.price ?? null,
    price_updated_at: priceRows[0]?.updated_at ?? null,
    contents: resolveContents(contents, minPrice),
    opened_value: value,
    lots: lotsFor(userId, uuid),
    openings: db.all(`SELECT id, opened_at, cost, market_value, expected_value, pulls_value, currency, deck_id FROM sealed_openings WHERE user_id = ? AND sealed_uuid = ? ORDER BY opened_at DESC`, [userId, uuid]).map(openingAmounts(userId)),
  };
}

// ---------------------------------------------------------------------------
// Owned lots
// ---------------------------------------------------------------------------

export function getOwned(userId) {
  const lots = lotsFor(userId);
  return { lots, totals: sealedTotals(lots), include_in_value: !!getIncludeSealed(userId) };
}

export function sealedSummary(userId) {
  const { totals, include_in_value } = getOwned(userId);
  return { ...totals, include_in_value };
}

function ownedLot(userId, lotId) {
  const lot = db.get(`SELECT * FROM owned_sealed WHERE id = ? AND user_id = ?`, [lotId, userId]);
  if (!lot) throw bad('Not in your sealed collection', 404);
  return lot;
}

function quantityOf(v) {
  const n = parseInt(v, 10);
  if (!Number.isInteger(n) || n < 1 || n > 10000) throw bad('Quantity must be between 1 and 10000');
  return n;
}

/** The currency of a lot's amounts, or undefined when the request doesn't say. */
function currencyOf(value) {
  if (value == null || value === '') return undefined;
  const code = parseCurrency(value);
  if (!code) throw bad('currency must be a currency code, like EUR');
  return code;
}

export function addOwned(userId, body = {}) {
  const uuid = String(body.uuid || '');
  if (!productRow(uuid)) throw bad('Product not found', 404);
  const info = db.run(`
    INSERT INTO owned_sealed (user_id, sealed_uuid, quantity, purchase_price, acquired_at, condition_note, location_note, manual_value, currency)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  [userId, uuid, quantityOf(body.quantity ?? 1), money(body.purchasePrice) ?? null, isoDate(body.acquiredAt) ?? null,
    text(body.condition) ?? null, text(body.location) ?? null, money(body.manualValue) ?? null, currencyOf(body.currency) || currentPriceSource().currency]);
  return lotsFor(userId).find((l) => l.id === Number(info.lastInsertRowid));
}

export function updateOwned(userId, lotId, body = {}) {
  ownedLot(userId, lotId);
  const fields = {
    quantity: body.quantity === undefined ? undefined : quantityOf(body.quantity),
    purchase_price: money(body.purchasePrice),
    acquired_at: isoDate(body.acquiredAt),
    condition_note: text(body.condition),
    location_note: text(body.location),
    manual_value: money(body.manualValue),
    currency: currencyOf(body.currency),
  };
  const set = Object.entries(fields).filter(([, v]) => v !== undefined);
  if (set.length) {
    db.run(`UPDATE owned_sealed SET ${set.map(([k]) => `${k} = ?`).join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ?`,
      [...set.map(([, v]) => v), lotId, userId]);
  }
  return lotsFor(userId).find((l) => l.id === Number(lotId));
}

export function deleteOwned(userId, lotId) {
  ownedLot(userId, lotId);
  db.run(`DELETE FROM owned_sealed WHERE id = ? AND user_id = ?`, [lotId, userId]);
  return { success: true };
}

function takeOne(lot) {
  if (lot.quantity > 1) db.run(`UPDATE owned_sealed SET quantity = quantity - 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [lot.id]);
  else db.run(`DELETE FROM owned_sealed WHERE id = ?`, [lot.id]);
}

// ---------------------------------------------------------------------------
// Opening
// ---------------------------------------------------------------------------

const printingByUuid = (uuid) => db.get(`SELECT id, card_id, uuid FROM printings WHERE uuid = ?`, [uuid]);

/** Find the printing a pulled card most likely is: the given set and number, else the product's sets. */
function resolvePull(entry, preferredSets) {
  const card = db.get(`SELECT id, name FROM cards WHERE name = ? COLLATE NOCASE`, [entry.name])
    || db.get(`SELECT id, name FROM cards WHERE name LIKE ? ESCAPE '\\' ORDER BY length(name) LIMIT 1`, [`${entry.name.replace(/[\\%_]/g, (c) => `\\${c}`)} //%`]);
  if (!card) return null;
  const sets = entry.set ? [entry.set] : preferredSets;
  for (const set of sets) {
    const printing = entry.number
      ? db.get(`SELECT p.id, p.uuid, p.card_id FROM printings p WHERE p.card_id = ? AND p.set_code = ? AND p.collector_number = ? LIMIT 1`, [card.id, set, entry.number])
      : null;
    const inSet = printing || db.get(`SELECT p.id, p.uuid, p.card_id FROM printings p WHERE p.card_id = ? AND p.set_code = ? ORDER BY CAST(p.collector_number AS INTEGER), p.collector_number LIMIT 1`, [card.id, set]);
    if (inSet) return { ...inSet, name: card.name };
  }
  const fallback = db.get(`SELECT p.id, p.uuid, p.card_id FROM printings p WHERE p.card_id = ? ORDER BY ${defaultPrintingOrderSql()} LIMIT 1`, [card.id]);
  return fallback ? { ...fallback, name: card.name } : null;
}

/** What opening (or unpacking) a lot would do, without doing it. */
function planOpening(userId, lotId, { choices = {}, pulls = '', mode = 'open' } = {}) {
  const lot = ownedLot(userId, lotId);
  const product = productRow(lot.sealed_uuid);
  if (!product) throw bad('This product is no longer in the card data, so it can\'t be opened here');
  const contents = parse(product.contents, {});
  const productContents = (uuid) => parse(productRow(uuid)?.contents, null);

  if (mode === 'unpack') {
    const opened = openContents(contents, { keepSealed: true, choices });
    if (!opened.sealed.length) throw bad('There are no sealed products inside this one to unpack');
    return { lot, product, mode, sealed: opened.sealed.map((s) => ({ ...s, known: !!productRow(s.uuid), price: marketPrice(s.uuid) })) };
  }

  const opened = openContents(contents, { productContents, choices });
  const cards = new Map(); // uuid|finish → { uuid, finish, count, source }
  const addCard = (uuid, finish, count, source) => {
    const key = `${uuid}|${finish}`;
    const prev = cards.get(key);
    if (prev) prev.count += count;
    else cards.set(key, { uuid, finish, count, source });
  };
  for (const c of opened.cards) addCard(c.uuid, c.foil ? 'foil' : 'nonfoil', c.count, 'contents');
  const decks = opened.decks.map((d) => {
    const row = deckRow(d.set, d.name);
    const list = row ? parse(row.cards, []) : [];
    for (const [uuid, count, , finish] of list) addCard(uuid, finish, count * d.count, 'deck');
    return { set: d.set, name: d.name, type: row?.type || null, count: d.count, found: !!row, cards: list.reduce((s, [, n]) => s + n, 0) };
  });

  const preferredSets = [...new Set([product.set_code, ...opened.packs.map((p) => String(p.set).toUpperCase())].filter(Boolean))];
  const parsed = parsePullList(pulls);
  const unresolved = [];
  for (const entry of parsed) {
    const printing = resolvePull(entry, preferredSets);
    if (!printing) unresolved.push(entry.name);
    else addCard(printing.uuid, entry.foil ? 'foil' : 'nonfoil', entry.quantity, 'pull');
  }

  const price = cardPriceLookup();
  const list = [...cards.values()].map((c) => ({ ...c, price: price(c.uuid, c.finish), ...(printingInfo(c.uuid) || { missing: true }) }));
  return {
    lot,
    product,
    mode,
    opened,
    decks,
    cards: list,
    unresolved,
    needsPulls: needsPulls(opened),
    packs: opened.packs.map((p) => ({ ...p, set: String(p.set).toUpperCase() })),
    stillSealed: opened.sealed.map((s) => ({ ...s, known: !!productRow(s.uuid) })),
    pullCount: parsed.reduce((s, e) => s + e.quantity, 0),
  };
}

function previewOf(plan) {
  if (plan.mode === 'unpack') return { mode: 'unpack', name: plan.product.name, sealed: plan.sealed };
  const value = plan.cards.reduce((s, c) => s + (c.price ?? 0) * c.count, 0);
  return {
    mode: 'open',
    name: plan.product.name,
    canUnpack: openContents(parse(plan.product.contents, {}), { keepSealed: true }).sealed.length > 0,
    decks: plan.decks,
    packs: plan.packs,
    other: plan.opened.other,
    variables: plan.opened.variables,
    stillSealed: plan.stillSealed,
    needsPulls: plan.needsPulls,
    cards: plan.cards.map(({ uuid, finish, count, source, price, name, image_url, set_code, collector_number, missing }) => ({ uuid, finish, count, source, price, name, image_url, set_code, collector_number, missing: !!missing })),
    cardCount: plan.cards.reduce((s, c) => s + c.count, 0),
    value,
    unresolved: plan.unresolved,
    pullCount: plan.pullCount,
  };
}

export function previewOpening(userId, lotId, options) {
  return previewOf(planOpening(userId, lotId, options));
}

/** Opened cards land on the default stack (near mint, English, no location), dated today. */
function addOwnedCopies(userId, printing, quantity, finish) {
  addToStack(db, { userId, printingId: printing.id, finish, quantity, acquiredAt: new Date().toISOString().slice(0, 10) });
  db.run(`INSERT INTO owned_cards (user_id, card_id, quantity) VALUES (?, ?, 1) ON CONFLICT(user_id, card_id) DO UPDATE SET quantity = 1`, [userId, printing.card_id]);
}

/** Make a deck from a precon decklist; the cards just opened fill it. */
function createDeckFromList(userId, deckName, setCode, list) {
  const commander = list.some(([, , board]) => board === 'commander');
  const deckId = Number(db.run(`INSERT INTO decks (user_id, name, format, description) VALUES (?, ?, ?, ?)`,
    [userId, deckName.slice(0, 100), commander ? 'commander' : null, `Opened from a sealed ${setCode} precon`]).lastInsertRowid);
  const rows = new Map();
  for (const [uuid, count, board, finish] of list) {
    const printing = printingByUuid(uuid);
    if (!printing) continue;
    const isSide = board === 'sideboard' ? 1 : 0;
    const foil = finish && finish !== 'nonfoil' ? count : 0;
    const key = `${printing.id}|${isSide}`;
    const prev = rows.get(key);
    if (prev) {
      prev.count += count;
      prev.foil += foil;
      prev.commander ||= board === 'commander';
    } else rows.set(key, { printing, count, foil, isSide, commander: board === 'commander' });
  }
  for (const r of rows.values()) {
    db.run(`INSERT INTO deck_cards (deck_id, printing_id, quantity, is_sideboard, is_commander, board_type, foil_quantity) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [deckId, r.printing.id, r.count, r.isSide, r.commander ? 1 : 0, r.isSide ? 'sideboard' : 'mainboard', r.foil]);
  }
  claimFreeCopiesForDeck(userId, deckId);
  return deckId;
}

/**
 * Open one item of a lot: its cards (decklists, fixed cards and the pulls you typed) go into your
 * collection, one item leaves the lot, and the opening is logged with its cost, sealed price and
 * expected value so they can be compared with what came out. Optionally make a deck from the
 * precon's list. mode 'unpack' instead turns e.g. a booster box into 36 sealed packs, splitting
 * the cost by their prices.
 */
export function openLot(userId, lotId, { choices = {}, pulls = '', mode = 'open', createDeck = false, deckName = '', notes = '' } = {}) {
  const plan = planOpening(userId, lotId, { choices, pulls, mode });
  const { lot, product } = plan;

  if (mode === 'unpack') {
    return db.transaction(() => {
      const prices = plan.sealed.map((s) => (s.price ?? 0) * s.count);
      const total = prices.reduce((a, b) => a + b, 0);
      const items = plan.sealed.reduce((a, s) => a + s.count, 0);
      for (const [i, s] of plan.sealed.entries()) {
        if (!s.known) continue;
        // Cost shared by market price, or evenly when the pieces have no prices
        const share = lot.purchase_price == null ? null
          : total > 0 ? (lot.purchase_price * prices[i]) / total / s.count : lot.purchase_price / items;
        db.run(`INSERT INTO owned_sealed (user_id, sealed_uuid, quantity, purchase_price, acquired_at, location_note, currency) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [userId, s.uuid, s.count, share == null ? null : Math.round(share * 100) / 100, lot.acquired_at, lot.location_note, lot.currency]);
      }
      takeOne(lot);
      return { mode: 'unpack', unpacked: plan.sealed.filter((s) => s.known) };
    });
  }

  if (plan.unresolved.length) throw bad(`Couldn't find: ${plan.unresolved.slice(0, 5).join(', ')}${plan.unresolved.length > 5 ? '…' : ''}`);

  const expected = valueContents(parse(product.contents, {}), valuationContext());
  return db.transaction(() => {
    let added = 0;
    const touched = new Set();
    const pullRows = [];
    for (const c of plan.cards) {
      const printing = printingByUuid(c.uuid);
      if (!printing) continue;
      addOwnedCopies(userId, printing, c.count, c.finish);
      touched.add(printing.card_id);
      pullRows.push([c.uuid, c.finish, c.count]);
      added += c.count;
    }
    // Anything inside that stays sealed (a promo pack, a nested product) joins your sealed collection
    for (const s of plan.stillSealed) {
      if (s.known) db.run(`INSERT INTO owned_sealed (user_id, sealed_uuid, quantity, acquired_at, location_note) VALUES (?, ?, ?, ?, ?)`, [userId, s.uuid, s.count, lot.acquired_at, lot.location_note]);
    }
    let deckId = null;
    if (createDeck && plan.decks.length) {
      const first = plan.decks.find((d) => d.found);
      if (first) {
        const row = deckRow(first.set, first.name);
        deckId = createDeckFromList(userId, text(deckName, 100) || first.name, row.set_code, parse(row.cards, []));
      }
    }
    const pullsValue = plan.cards.reduce((s, c) => s + (c.price ?? 0) * c.count, 0);
    const opening = db.run(`
      INSERT INTO sealed_openings (user_id, sealed_uuid, product_name, cost, market_value, expected_value, pulls, pulls_value, deck_id, notes, currency)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [userId, product.uuid, product.name, toCurrentCurrency()(lot.purchase_price, lot.currency || legacyCurrency(userId)), marketPrice(product.uuid), expected.value,
      plan.needsPulls && !plan.pullCount && !plan.decks.length && !plan.opened.cards.length ? null : JSON.stringify(pullRows),
      pullsValue, deckId, text(notes, 1000) ?? null, currentPriceSource().currency]);
    takeOne(lot);
    releaseExcessCopies(userId, [...touched]);
    return { mode: 'open', opening_id: Number(opening.lastInsertRowid), added, deck_id: deckId, value: pullsValue };
  });
}

/**
 * An opening's amounts in the price source's currency, `converted` when they were recorded in another.
 * Before currencies were recorded, the values were dollars and the cost whatever the user typed.
 */
function openingAmounts(userId) {
  const legacy = legacyCurrency(userId);
  const toCurrent = toCurrentCurrency();
  const { currency } = currentPriceSource();
  return ({ currency: recorded, ...o }) => {
    const values = recorded || LEGACY_CURRENCY;
    return {
      ...o,
      cost: toCurrent(o.cost, recorded || legacy),
      market_value: toCurrent(o.market_value, values),
      expected_value: toCurrent(o.expected_value, values),
      pulls_value: toCurrent(o.pulls_value, values),
      converted: values !== currency || (o.cost != null && (recorded || legacy) !== currency),
    };
  };
}

/** Opened products, with what the pulls are worth now as well as when opened. */
export function getOpenings(userId) {
  const price = cardPriceLookup();
  return db.all(`
    SELECT so.*, sp.set_code, sp.category, sp.subtype, sp.tcgplayer_product_id, d.name AS deck_name
    FROM sealed_openings so
    LEFT JOIN sealed_products sp ON sp.uuid = so.sealed_uuid
    LEFT JOIN decks d ON d.id = so.deck_id
    WHERE so.user_id = ? ORDER BY so.opened_at DESC, so.id DESC
  `, [userId]).map(openingAmounts(userId)).map((o) => {
    const pulls = parse(o.pulls, null);
    const current = pulls ? pulls.reduce((s, [uuid, finish, count]) => s + (price(uuid, finish) ?? 0) * count, 0) : null;
    const best = pulls
      ? pulls.map(([uuid, finish, count]) => ({ uuid, finish, count, price: price(uuid, finish) })).filter((p) => p.price).sort((a, b) => b.price - a.price).slice(0, 3)
        .map((p) => ({ ...p, name: printingInfo(p.uuid)?.name }))
      : [];
    return {
      id: o.id, sealed_uuid: o.sealed_uuid, product_name: o.product_name, opened_at: o.opened_at, set_code: o.set_code,
      kind: o.category ? productKind(o) : 'other', image_url: imageFor(o), cost: o.cost, market_value: o.market_value,
      expected_value: o.expected_value, pulls_value: o.pulls_value, current_value: current, converted: o.converted, logged: !!pulls,
      card_count: pulls ? pulls.reduce((s, p) => s + p[2], 0) : 0, best, deck_id: o.deck_id, deck_name: o.deck_name, notes: o.notes,
    };
  });
}

export function deleteOpening(userId, id) {
  const info = db.run(`DELETE FROM sealed_openings WHERE id = ? AND user_id = ?`, [id, userId]);
  if (!info.changes) throw bad('Opening not found', 404);
  return { success: true };
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export function getIncludeSealed(userId) {
  return db.get(`SELECT include_sealed_value FROM users WHERE id = ?`, [userId])?.include_sealed_value ? 1 : 0;
}

export function setIncludeSealed(userId, include) {
  db.run(`UPDATE users SET include_sealed_value = ? WHERE id = ?`, [include ? 1 : 0, userId]);
  return { include_in_value: !!include };
}

// ---------------------------------------------------------------------------
// Backup and restore (called from backupService). Products are referenced by MTGJSON uuid,
// which is stable across syncs, so rows restore as they were. A restore merges: a lot or opening
// already present (same user, product and created/opened time) is updated, never duplicated,
// and nothing that isn't in the backup is deleted.
// ---------------------------------------------------------------------------

export function sealedForBackup(userIds) {
  if (!userIds.length) return { owned_sealed: [], sealed_openings: [], sealed_settings: [] };
  const list = userIds.map(() => '?').join(',');
  return {
    owned_sealed: db.all(`SELECT * FROM owned_sealed WHERE user_id IN (${list}) ORDER BY id`, userIds),
    sealed_openings: db.all(`SELECT * FROM sealed_openings WHERE user_id IN (${list}) ORDER BY id`, userIds),
    sealed_settings: db.all(`SELECT id AS user_id, include_sealed_value FROM users WHERE id IN (${list})`, userIds),
  };
}

/**
 * Restore sealed rows for the users being restored. `userId` set means a scoped restore into that
 * account. `deckIdMap` maps backup deck ids to restored ones, for openings that made a deck.
 */
export function restoreSealed(data, { restoredUserIds, userId = null, deckIdMap = new Map() }, errors = []) {
  const counts = { owned_sealed: 0, sealed_openings: 0 };
  const wanted = new Set(restoredUserIds);
  const target = (row) => userId || row.user_id;
  const userExists = db.prepare(`SELECT 1 FROM users WHERE id = ?`);

  for (const s of data?.sealed_settings || []) {
    if (wanted.has(s.user_id) && userExists.get(target(s))) setIncludeSealed(target(s), !!s.include_sealed_value);
  }

  const findLot = db.prepare(`SELECT id FROM owned_sealed WHERE user_id = ? AND sealed_uuid = ? AND created_at IS ?`);
  for (const lot of data?.owned_sealed || []) {
    if (!wanted.has(lot.user_id)) continue;
    try {
      const uid = target(lot);
      const qty = quantityOf(lot.quantity);
      const values = [qty, money(lot.purchase_price) ?? null, isoDate(lot.acquired_at) ?? null, text(lot.condition_note) ?? null,
        text(lot.location_note) ?? null, money(lot.manual_value) ?? null, parseCurrency(lot.currency)];
      const existing = findLot.get(uid, String(lot.sealed_uuid), lot.created_at ?? null);
      if (existing) {
        db.run(`UPDATE owned_sealed SET quantity = ?, purchase_price = ?, acquired_at = ?, condition_note = ?, location_note = ?, manual_value = ?, currency = ?, updated_at = COALESCE(?, CURRENT_TIMESTAMP) WHERE id = ?`,
          [...values, lot.updated_at ?? null, existing.id]);
      } else {
        db.run(`INSERT INTO owned_sealed (user_id, sealed_uuid, quantity, purchase_price, acquired_at, condition_note, location_note, manual_value, currency, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP), COALESCE(?, CURRENT_TIMESTAMP))`,
        [uid, String(lot.sealed_uuid), ...values, lot.created_at ?? null, lot.updated_at ?? null]);
      }
      counts.owned_sealed++;
    } catch (e) {
      errors.push(`Sealed product ${lot.sealed_uuid}: ${e.message}`);
    }
  }

  const findOpening = db.prepare(`SELECT id FROM sealed_openings WHERE user_id = ? AND sealed_uuid = ? AND opened_at IS ?`);
  const num = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Number(v));
  for (const o of data?.sealed_openings || []) {
    if (!wanted.has(o.user_id)) continue;
    try {
      const uid = target(o);
      if (findOpening.get(uid, String(o.sealed_uuid), o.opened_at ?? null)) continue;
      const pulls = typeof o.pulls === 'string' ? parse(o.pulls, null) : o.pulls;
      const deckId = o.deck_id != null && deckIdMap.has(o.deck_id) ? deckIdMap.get(o.deck_id) : null;
      db.run(`INSERT INTO sealed_openings (user_id, sealed_uuid, product_name, opened_at, cost, market_value, expected_value, pulls, pulls_value, deck_id, notes, currency)
        VALUES (?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP), ?, ?, ?, ?, ?, ?, ?, ?)`,
      [uid, String(o.sealed_uuid), text(o.product_name) || 'Sealed product', o.opened_at ?? null, num(o.cost), num(o.market_value),
        num(o.expected_value), Array.isArray(pulls) ? JSON.stringify(pulls) : null, num(o.pulls_value), deckId, text(o.notes, 1000) ?? null, parseCurrency(o.currency)]);
      counts.sealed_openings++;
    } catch (e) {
      errors.push(`Sealed opening ${o.product_name}: ${e.message}`);
    }
  }
  return counts;
}
