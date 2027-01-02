/**
 * Deck intelligence: combos in a deck, cube or collection (Commander Spellbook data, matched
 * locally), upgrade candidates for a deck (EDHREC for commanders, the card pool otherwise), and
 * building a deck from your collection. Every answer says which cards you already own and where
 * your copies are, which is what other tools can't tell you.
 *
 * Scoring upgrades happens in the browser (client/src/utils/upgrades.js), because it reuses the
 * rules-text role tagging the cube tools already have there.
 */
import { DEFAULT_PRICE_SOURCE } from '../../shared/priceSources.js';
import { currentPriceSource } from '../utils/priceSource.js';
import db from '../db/connection.js';
import { printingPriceSql, defaultPrintingOrderSql } from './pricingService.js';
import { resolveRules, isCubeFormat, isBasicLand, colorIdentityOf } from '../../shared/formats.js';
import { collectionReport, deckIdentity, claimsCopies, allowedIn, fitsIdentity } from '../../shared/collection.js';
import { BOARD_SQL } from '../db/ownership.js';
import { ensureComboData, getComboStatus, matchCards, loadVariants } from './spellbookService.js';
import { getCommanderPage, getAverageDeck, getTopCommanders } from './edhrecService.js';
import { parseDeckList, findCard, importDeck } from './importService.js';
import { getDeckByShareToken } from './deckService.js';
import { resolveDeckSource } from './deckSourceService.js';
import { parseDeckUrl } from '../utils/deckSources.js';
import { setDeckProxies } from './ownershipService.js';
import { nameKey, fitsColors, addedColors, spellbookFormat, variantUrl } from '../utils/spellbook.js';
import { commanderSlug, parseEdhrecUrl, slugify, commanderUrl } from '../utils/edhrec.js';
import { sourceOf, listHeadline, buildable } from '../utils/intel.js';

const MAX_PARAMS = 900;
const ALMOST_LIMIT = 300;
const COLLECTION_LIMIT = 600;
const CANDIDATE_LIMIT = 400;
const COLOR_ORDER = ['W', 'U', 'B', 'R', 'G'];

const badRequest = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });

function chunked(list, size = MAX_PARAMS) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

function allIn(ids, build) {
  const out = [];
  for (const part of chunked(ids)) {
    const [sql, params] = build(part.map(() => '?').join(','), part);
    out.push(...db.all(sql, params));
  }
  return out;
}

function parseSettings(value) {
  try {
    return value ? JSON.parse(value) : {};
  } catch {
    return {};
  }
}

export function ownedDeck(deckId, userId) {
  const deck = db.get(`SELECT id, name, format, settings FROM decks WHERE id = ? AND user_id = ?`, [deckId, userId]);
  if (!deck) throw badRequest('Deck not found', 404);
  return { ...deck, settings: parseSettings(deck.settings) };
}

/** A deck's cards with what these features need. */
function deckRows(deckId) {
  return db.all(
    `SELECT dc.id AS deck_card_id, dc.quantity, dc.owned_quantity, dc.proxy_quantity, dc.is_sideboard, dc.is_commander,
            ${BOARD_SQL} AS board_type, dc.printing_id,
            p.card_id, p.image_url, c.name, c.type_line, c.mana_cost, c.cmc, c.color_identity, c.legalities,
            c.oracle_text, c.layout, c.edhrec_rank, ${printingPriceSql()} AS price
     FROM deck_cards dc
     JOIN printings p ON dc.printing_id = p.id
     JOIN cards c ON p.card_id = c.id
     WHERE dc.deck_id = ?`,
    [deckId]
  );
}

const CARD_COLUMNS = `c.id AS card_id, c.name, c.type_line, c.mana_cost, c.cmc, c.color_identity, c.legalities, c.oracle_text, c.layout, c.edhrec_rank`;

/** Local cards for names from elsewhere (Spellbook, EDHREC): Map input name → card. */
export function resolveNames(names) {
  const wanted = [...new Set(names.filter(Boolean))];
  const out = new Map();
  for (const r of allIn(wanted, (ph, part) => [`SELECT ${CARD_COLUMNS} FROM cards c WHERE c.name IN (${ph})`, part])) out.set(r.name, r);
  const front = db.prepare(`SELECT ${CARD_COLUMNS} FROM cards c WHERE c.name LIKE ? ESCAPE '\\' ORDER BY c.edhrec_rank IS NULL, c.edhrec_rank LIMIT 1`);
  const nocase = db.prepare(`SELECT ${CARD_COLUMNS} FROM cards c WHERE c.name = ? COLLATE NOCASE LIMIT 1`);
  for (const name of wanted) {
    if (out.has(name)) continue;
    const clean = name.replace(/\s\/\s/g, ' // ');
    const escaped = clean.replace(/[\\%_]/g, (c) => `\\${c}`);
    const card = nocase.get(clean) || front.get(`${escaped} //%`);
    if (card) out.set(name, card);
  }
  return out;
}

/** The printing a card gets when added (the one you own most of, else the cheapest), its price and image. */
export function printingsFor(userId, cardIds) {
  const out = new Map();
  if (!cardIds.length) return out;
  const ownedBest = db.prepare(
    `SELECT op.printing_id, p.image_url FROM owned_printings op JOIN printings p ON p.id = op.printing_id
     WHERE op.user_id = ? AND p.card_id = ? AND op.quantity > 0 ORDER BY op.quantity DESC LIMIT 1`
  );
  const cheapest = db.prepare(
    `SELECT p.id AS printing_id, p.image_url, ${printingPriceSql()} AS price FROM printings p WHERE p.card_id = ?
     ORDER BY ${defaultPrintingOrderSql()} LIMIT 1`
  );
  const image = db.prepare(`SELECT image_url FROM printings WHERE card_id = ? AND image_url IS NOT NULL LIMIT 1`);
  for (const id of new Set(cardIds)) {
    const cheap = cheapest.get(id) || {};
    const own = userId ? ownedBest.get(userId, id) : null;
    out.set(id, {
      printing_id: own?.printing_id || cheap.printing_id || null,
      price: cheap.price ?? null,
      image_url: own?.image_url || cheap.image_url || image.get(id)?.image_url || null,
    });
  }
  return out;
}

/**
 * Where a user's copies of these cards are: Map card_id → { owned, free, decks: [{ deck_id, name, held }] }.
 * `free` is copies no deck holds.
 */
export function ownershipOf(userId, cardIds) {
  const ids = [...new Set(cardIds)];
  const out = new Map(ids.map((id) => [id, { owned: 0, free: 0, decks: [] }]));
  if (!ids.length) return out;
  for (const r of allIn(ids, (ph, part) => [
    `SELECT p.card_id, SUM(op.quantity) AS owned FROM owned_printings op JOIN printings p ON op.printing_id = p.id
     WHERE op.user_id = ? AND p.card_id IN (${ph}) GROUP BY p.card_id`, [userId, ...part],
  ])) out.get(r.card_id).owned = Math.max(0, Number(r.owned) || 0);
  for (const r of allIn(ids, (ph, part) => [
    `SELECT p.card_id, d.id AS deck_id, d.name, SUM(dc.owned_quantity) AS held
     FROM deck_cards dc JOIN decks d ON d.id = dc.deck_id JOIN printings p ON p.id = dc.printing_id
     WHERE d.user_id = ? AND p.card_id IN (${ph}) AND ${BOARD_SQL} != 'maybeboard' AND dc.owned_quantity > 0
     GROUP BY p.card_id, d.id ORDER BY d.name`, [userId, ...part],
  ])) out.get(r.card_id).decks.push({ deck_id: r.deck_id, name: r.name, held: r.held });
  for (const o of out.values()) o.free = Math.max(0, o.owned - o.decks.reduce((s, d) => s + d.held, 0));
  return out;
}

/** Copies listed and held per card in each of the user's decks, for shared/collection.js reports. */
function deckUsage(userId, cardIds, excludeDeckId = null) {
  if (!cardIds.length) return [];
  return allIn([...new Set(cardIds)], (ph, part) => [
    `SELECT d.id AS deck_id, d.name AS deck_name, d.format, p.card_id, SUM(dc.quantity) AS quantity, SUM(dc.owned_quantity) AS held
     FROM deck_cards dc JOIN decks d ON dc.deck_id = d.id JOIN printings p ON dc.printing_id = p.id
     WHERE d.user_id = ? AND ${BOARD_SQL} != 'maybeboard' AND p.card_id IN (${ph})${excludeDeckId != null ? ' AND d.id != ?' : ''}
     GROUP BY d.id, p.card_id`,
    [userId, ...part, ...(excludeDeckId != null ? [excludeDeckId] : [])],
  ]);
}

function ownedTotals(userId, cardIds) {
  if (!cardIds.length) return new Map();
  return new Map(allIn([...new Set(cardIds)], (ph, part) => [
    `SELECT p.card_id, SUM(op.quantity) AS owned FROM owned_printings op JOIN printings p ON op.printing_id = p.id
     WHERE op.user_id = ? AND p.card_id IN (${ph}) GROUP BY p.card_id`, [userId, ...part],
  ]).map((r) => [r.card_id, r.owned]));
}

/** A shared/collection.js report for a list of rows ({ card_id, quantity, board_type, ... }). */
function reportFor(userId, rows, { ownDeckId = null } = {}) {
  const ids = [...new Set(rows.filter(claimsCopies).map((r) => r.card_id))];
  const prices = printingsFor(null, ids);
  const cheapest = new Map(ids.map((id) => [id, prices.get(id)?.price ?? null]));
  return collectionReport({
    rows,
    owned: ownedTotals(userId, ids),
    otherDecks: deckUsage(userId, ids, ownDeckId),
    cheapest,
    ownDeck: ownDeckId != null,
  });
}

// ==== Features ===================================================================================

export const FEATURES = {
  deck_intel: { default: true },
  // Ask Commander Spellbook for a second bracket opinion (sends the deck's card names), so off unless turned on; see bracketService.js
  bracket_spellbook: { default: false },
  // Log games Phase reports (phasePlayService.js)
  phase_auto_log: { default: true },
};

export function getFeatures(userId) {
  const rows = db.all(`SELECT feature, enabled FROM user_features WHERE user_id = ?`, [userId]);
  const out = Object.fromEntries(Object.entries(FEATURES).map(([k, f]) => [k, f.default]));
  for (const r of rows) if (r.feature in FEATURES) out[r.feature] = !!r.enabled;
  return out;
}

export function setFeature(userId, feature, enabled) {
  if (!(feature in FEATURES)) throw badRequest('Unknown feature');
  db.run(
    `INSERT INTO user_features (user_id, feature, enabled, updated_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(user_id, feature) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at`,
    [userId, feature, enabled ? 1 : 0]
  );
  return getFeatures(userId);
}

/** user_features rows for a backup. */
export function featuresForBackup(userIds) {
  if (!userIds.length) return { user_features: [] };
  return { user_features: allIn(userIds, (ph, part) => [`SELECT user_id, feature, enabled, updated_at FROM user_features WHERE user_id IN (${ph})`, part]) };
}

/**
 * Bring back feature switches. Only for users the restore brought back (user ids are kept by an
 * admin restore); a scoped restore only writes its own user's rows. Never deletes anything.
 */
export function restoreFeatures(data, userIds, errors = []) {
  const allowed = new Set(userIds);
  const upsert = db.prepare(
    `INSERT INTO user_features (user_id, feature, enabled, updated_at) VALUES (?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP))
     ON CONFLICT(user_id, feature) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at`
  );
  let restored = 0;
  for (const row of data?.user_features || []) {
    if (!allowed.has(row.user_id) || !(row.feature in FEATURES)) continue;
    try {
      upsert.run(row.user_id, row.feature, row.enabled ? 1 : 0, row.updated_at ?? null);
      restored++;
    } catch (e) {
      errors.push(`Feature setting: ${e.message}`);
    }
  }
  return restored;
}

// ==== Combos =====================================================================================

export { getComboStatus };

function comboCards(variant, cardsByName, extra = () => ({})) {
  return variant.cards.map((c) => {
    const local = cardsByName.get(c.name);
    return {
      name: c.name,
      card_id: local?.card_id ?? null,
      type_line: local?.type_line ?? null,
      quantity: c.quantity,
      must_be_commander: c.mustBeCommander,
      zones: c.zones,
      state: c.state,
      ...extra(c, local),
    };
  });
}

function comboBase(v, { colors, legalKey }) {
  return {
    id: v.id,
    url: variantUrl(v.id),
    identity: v.identity,
    adds_colors: colors ? addedColors(v.identity, colors) : [],
    bracket: v.bracket,
    popularity: v.popularity,
    price: v.price,
    legal: legalKey ? v.legal.includes(legalKey) : null,
    produces: v.produces,
    description: v.description,
    prerequisites: [v.easy, v.notable].filter(Boolean).join('\n'),
    mana: v.mana,
    templates: v.templates,
  };
}

const byPopularity = (a, b) => (b.popularity || 0) - (a.popularity || 0) || a.id.localeCompare(b.id);

/**
 * Combos in one of the user's decks or cubes, and combos it is one card short of.
 * Options: identity (keep to the deck's colors; default on), legal (keep to combos legal in the
 * deck's format; default on). Cubes are matched on their main list, with neither filter.
 */
export function getDeckCombos(deckId, userId, { identity = true, legal = true } = {}) {
  const deck = ownedDeck(deckId, userId);
  const status = ensureComboData();
  const cube = isCubeFormat(deck.format);
  const rules = resolveRules(deck.format, deck.settings);
  const rows = deckRows(deck.id);
  const main = rows.filter((r) => r.board_type === 'mainboard');
  const maybe = new Set(rows.filter((r) => r.board_type === 'maybeboard').map((r) => nameKey(r.name)));
  const ident = deckIdentity(rows, cube ? null : rules);
  const colors = cube ? null : ident.colors;
  const legalKey = !cube && rules?.legality ? spellbookFormat(rules.legality) : null;

  const base = {
    status,
    deck: { id: deck.id, name: deck.name, format: deck.format, cube },
    colors,
    identitySource: cube ? 'cube' : ident.source,
    legality: legalKey ? { key: legalKey, label: rules.label } : null,
    filters: { identity: !!(identity && colors), legal: !!(legal && legalKey) },
    included: [],
    almost: [],
    almostTotal: 0,
  };
  if (!status.count || !main.length) return base;

  const have = new Map();
  const commanders = new Set();
  for (const r of main) {
    const key = nameKey(r.name);
    have.set(key, (have.get(key) || 0) + r.quantity);
    if (r.is_commander) commanders.add(key);
  }
  const match = matchCards(have, rules?.commander ? commanders : new Set());

  const keep = (v) => (!base.filters.identity || fitsColors(v.identity, colors)) && (!base.filters.legal || v.legal.includes(legalKey));
  const included = [...loadVariants(match.included).values()].filter(keep).sort(byPopularity);

  // One card away: the cheap filters first, then only the most popular get their details loaded
  const almostRows = new Map(match.almost.map((a) => [a.variant, a.missing]));
  const almostMeta = allIn([...almostRows.keys()], (ph, part) => [`SELECT vid, identity, legal, popularity FROM combo_variants WHERE vid IN (${ph})`, part])
    .map((r) => ({ ...r, legal: r.legal ? r.legal.split(',') : [] }))
    .filter(keep)
    .sort((a, b) => (b.popularity || 0) - (a.popularity || 0));
  base.almostTotal = almostMeta.length;
  const almost = [...loadVariants(almostMeta.slice(0, ALMOST_LIMIT).map((r) => r.vid)).values()].sort(byPopularity);

  // Local cards for every name shown, and where the missing ones are
  const names = [...included, ...almost].flatMap((v) => v.cards.map((c) => c.name));
  const cardsByName = resolveNames(names);
  const missingIds = [];
  for (const v of almost) {
    const name = v.cards.find((c) => c.key === almostRows.get(v.vid))?.name;
    const id = cardsByName.get(name)?.card_id;
    if (id) missingIds.push(id);
  }
  const owners = ownershipOf(userId, missingIds);
  const printings = printingsFor(userId, [...new Set([...cardsByName.values()].map((c) => c.card_id))]);
  const image = (local) => (local ? printings.get(local.card_id)?.image_url || null : null);

  base.included = included.map((v) => ({
    ...comboBase(v, { colors, legalKey }),
    cards: comboCards(v, cardsByName, (c, local) => ({ image_url: image(local), in_deck: true })),
  }));
  base.almost = almost.map((v) => {
    const missingKey = almostRows.get(v.vid);
    const cards = comboCards(v, cardsByName, (c, local) => ({ image_url: image(local), in_deck: c.key !== missingKey, missing: c.key === missingKey }));
    const gone = cards.find((c) => c.missing);
    const own = gone?.card_id ? owners.get(gone.card_id) : null;
    const pr = gone?.card_id ? printings.get(gone.card_id) : null;
    // A must-be-commander card that's in the deck but not as commander is "missing" too
    const inDeckNotCommander = gone && have.has(missingKey);
    const missing = gone && {
      name: gone.name,
      card_id: gone.card_id,
      owned: own?.owned || 0,
      free: own?.free || 0,
      decks: (own?.decks || []).filter((d) => d.deck_id !== deck.id),
      source: inDeckNotCommander ? 'commander' : sourceOf(own || {}),
      price: pr?.price ?? null,
      printing_id: pr?.printing_id ?? null,
      image_url: pr?.image_url ?? null,
      in_maybeboard: maybe.has(missingKey),
    };
    return { ...comboBase(v, { colors, legalKey }), cards, missing };
  });
  return base;
}

/**
 * Combos you can put together entirely from your collection: by default from copies no deck is
 * using, or with `includeDecks` from everything you own. Every card could be a commander here.
 */
export function getCollectionCombos(userId, { includeDecks = false } = {}) {
  const status = ensureComboData();
  const owned = db.all(
    `SELECT p.card_id, c.name, SUM(op.quantity) AS owned FROM owned_printings op
     JOIN printings p ON op.printing_id = p.id JOIN cards c ON c.id = p.card_id
     WHERE op.user_id = ? AND op.quantity > 0 GROUP BY p.card_id`,
    [userId]
  );
  const base = { status, includeDecks, cards: owned.length, included: [], total: 0 };
  if (!status.count || !owned.length) return base;
  const owners = ownershipOf(userId, owned.map((r) => r.card_id));
  const have = new Map();
  for (const r of owned) {
    const n = includeDecks ? r.owned : owners.get(r.card_id).free;
    if (n > 0) {
      const key = nameKey(r.name);
      have.set(key, (have.get(key) || 0) + n);
    }
  }
  base.usable = have.size;
  const match = matchCards(have, new Set(have.keys()));
  const meta = allIn(match.included, (ph, part) => [`SELECT vid, popularity FROM combo_variants WHERE vid IN (${ph})`, part])
    .sort((a, b) => (b.popularity || 0) - (a.popularity || 0));
  base.total = meta.length;
  const variants = [...loadVariants(meta.slice(0, COLLECTION_LIMIT).map((r) => r.vid)).values()].sort(byPopularity);
  const cardsByName = resolveNames(variants.flatMap((v) => v.cards.map((c) => c.name)));
  const printings = printingsFor(userId, [...new Set([...cardsByName.values()].map((c) => c.card_id))]);
  base.included = variants.map((v) => ({
    ...comboBase(v, { colors: null, legalKey: 'commander' }),
    cards: comboCards(v, cardsByName, (c, local) => {
      const own = local ? owners.get(local.card_id) : null;
      return { image_url: local ? printings.get(local.card_id)?.image_url : null, owned: own?.owned || 0, free: own?.free || 0, decks: own?.decks || [] };
    }),
  }));
  return base;
}

// ==== Upgrades ===================================================================================

/**
 * What could go into a deck, for the browser to score: { source, candidates, deckCards, ... }.
 * Commander decks with a commander use EDHREC's page for it (synergy and inclusion); other decks
 * use cards legal in the format, in the deck's colors, ranked by EDHREC rank.
 */
export async function getDeckUpgrades(deckId, userId) {
  const deck = ownedDeck(deckId, userId);
  if (isCubeFormat(deck.format)) throw badRequest('Upgrades are for decks; cubes have Insights');
  const rules = resolveRules(deck.format, deck.settings);
  const rows = deckRows(deck.id);
  const main = rows.filter((r) => r.board_type === 'mainboard');
  const ident = deckIdentity(rows, rules);
  const inDeck = new Set(main.map((r) => r.card_id));
  const commanders = main.filter((r) => r.is_commander);

  const out = {
    deck: { id: deck.id, name: deck.name, format: deck.format, label: rules?.label || null },
    deckSize: rules?.deckSize?.exact || rules?.deckSize?.min || 60,
    commander: rules?.commander,
    colors: ident.colors,
    identitySource: ident.source,
    source: 'local',
    edhrec: null,
    candidates: [],
    deckCards: [],
  };

  let edhrecCards = null;
  if (rules?.commander && commanders.length) {
    const names = [...new Set(commanders.map((c) => c.name))];
    const slug = commanderSlug(names);
    out.edhrec = { slug, url: commanderUrl(slug), names };
    try {
      const page = await getCommanderPage(slug);
      if (page.notFound) out.edhrec.error = 'EDHREC has no page for this commander yet';
      else {
        edhrecCards = page.data.cards;
        out.edhrec.decks = page.data.decks;
        out.edhrec.stale = !!page.stale;
        out.source = 'edhrec';
      }
    } catch (error) {
      out.edhrec.error = error.message;
    }
  }

  const fits = (card) => !isBasicLand(card) && allowedIn(card, rules) && fitsIdentity(card, ident.colors);
  let candidates = [];
  const signals = new Map(); // card_id → { synergy, inclusion, list }
  if (edhrecCards) {
    const local = resolveNames(edhrecCards.map((c) => c.name));
    for (const rec of edhrecCards) {
      const card = local.get(rec.name);
      if (!card) continue;
      signals.set(card.card_id, { synergy: rec.synergy, inclusion: rec.inclusion, list: rec.list });
      if (!inDeck.has(card.card_id) && fits(card)) candidates.push(card);
    }
  } else {
    // Cards legal here, in the deck's colors, most played first. Lands are left to the deck's
    // mana base; the popular ones are always on top and say little about this deck.
    const legality = rules?.legality ? rules.legality.replace(/[^a-z]/gi, '') : null;
    const pool = db.all(
      `SELECT ${CARD_COLUMNS} FROM cards c
       WHERE c.edhrec_rank IS NOT NULL
         AND COALESCE(c.layout, '') NOT IN ('reversible_card', 'art_series', 'token', 'double_faced_token', 'emblem')
         ${legality ? `AND json_extract(c.legalities, '$.${legality}') IN ('Legal', 'Restricted')` : ''}
       ORDER BY c.edhrec_rank LIMIT 4000`
    );
    for (const card of pool) {
      if (candidates.length >= CANDIDATE_LIMIT) break;
      if (!inDeck.has(card.card_id) && fits(card) && !/\bLand\b/.test(String(card.type_line).split(' // ')[0])) candidates.push(card);
    }
  }
  candidates = candidates.slice(0, CANDIDATE_LIMIT);

  const ids = candidates.map((c) => c.card_id);
  const owners = ownershipOf(userId, ids);
  const printings = printingsFor(userId, ids);
  out.candidates = candidates.map((c) => {
    const own = owners.get(c.card_id);
    const pr = printings.get(c.card_id) || {};
    const sig = signals.get(c.card_id);
    return {
      card_id: c.card_id,
      name: c.name,
      type_line: c.type_line,
      mana_cost: c.mana_cost,
      cmc: c.cmc,
      color_identity: c.color_identity,
      oracle_text: c.oracle_text,
      layout: c.layout,
      edhrec_rank: c.edhrec_rank,
      synergy: sig?.synergy ?? null,
      inclusion: sig?.inclusion ?? null,
      list: sig?.list ?? null,
      owned: own.owned,
      free: own.free,
      decks: own.decks,
      source: sourceOf(own),
      price: pr.price ?? null,
      printing_id: pr.printing_id ?? null,
      image_url: pr.image_url ?? null,
    };
  });
  out.deckCards = main.map((r) => {
    const sig = signals.get(r.card_id);
    return {
      deck_card_id: r.deck_card_id,
      card_id: r.card_id,
      name: r.name,
      quantity: r.quantity,
      is_commander: !!r.is_commander,
      type_line: r.type_line,
      mana_cost: r.mana_cost,
      oracle_text: r.oracle_text,
      layout: r.layout,
      edhrec_rank: r.edhrec_rank,
      image_url: r.image_url,
      price: r.price,
      synergy: sig ? sig.synergy : (edhrecCards ? null : undefined),
      inclusion: sig ? sig.inclusion : (edhrecCards ? 0 : undefined),
    };
  });
  return out;
}

// ==== Build from a list ==========================================================================

/**
 * Turns what someone pasted into a card list. Each resolver takes the trimmed text and returns
 * null (not mine) or a Promise of { source, title, format, entries }. Deck site links go through
 * the deck import's reader (deckSourceService); anything no resolver claims is read as a pasted list.
 */
export const LIST_RESOLVERS = [
  // A Deck Lotus share link, or a bare share token
  (text) => {
    const m = text.match(/^(?:https?:\/\/[^\s/]+)?\/share\/([A-Za-z0-9_-]{8,})\/?$/) || text.match(/^([a-f0-9]{16,})$/i);
    if (!m) return null;
    return (async () => {
      const deck = getDeckByShareToken(m[1]);
      if (!deck) throw badRequest('That share link doesn\'t work any more', 404);
      return {
        source: 'shared',
        title: deck.name,
        format: deck.format || '',
        entries: deck.cards.map((c) => ({ name: c.name, quantity: c.quantity, setCode: c.set_code, collectorNumber: c.collector_number, boardType: c.board_type, isCommander: !!c.is_commander })),
      };
    })();
  },
  // EDHREC commander or average-deck links both give the average deck
  (text) => {
    const page = parseEdhrecUrl(text);
    return page ? averageDeckList(page.slug) : null;
  },
  // Archidekt, Moxfield, MTGGoldfish and TappedOut links, read the way the deck import reads them
  // (sites that block automated reads answer with a message asking for the pasted list)
  (text) => {
    const source = parseDeckUrl(text);
    if (!source || source.site === 'unknown') return null;
    return (async () => {
      const deck = await resolveDeckSource(text);
      return {
        source: deck.source,
        title: deck.name || '',
        format: deck.format || '',
        entries: deck.cards.filter((c) => c.boardType !== 'maybeboard').map((c) => ({
          name: c.name, quantity: c.quantity, setCode: c.setCode, collectorNumber: c.collectorNumber,
          boardType: c.boardType || (c.isSideboard ? 'sideboard' : 'mainboard'), isCommander: !!c.isCommander,
        })),
      };
    })();
  },
];

async function averageDeckList(slug) {
  const result = await getAverageDeck(slug);
  if (result.notFound || !result.data?.entries?.length) throw badRequest('EDHREC has no average deck for that commander', 404);
  const names = result.data.commanders.join(' and ') || slug;
  return {
    source: 'edhrec',
    title: `${names} (EDHREC average)`,
    format: 'commander',
    entries: result.data.entries.map((e) => ({ ...e, boardType: 'mainboard' })),
    url: `https://edhrec.com/average-decks/${slug}`,
  };
}

/**
 * A list from { text } (pasted list or a link), { commander } (EDHREC's average deck for a
 * commander name) or { shareToken }.
 */
export async function resolveListSource({ text, commander, shareToken } = {}) {
  if (commander) return averageDeckList(commanderSlug(String(commander).split(/\s+(?:and|\+)\s+/)));
  const input = String(shareToken || text || '').trim();
  if (!input) throw badRequest('Paste a list or a link');
  if (input.length > 500000) throw badRequest('That list is too long');
  if (!input.includes('\n')) {
    for (const resolve of LIST_RESOLVERS) {
      const result = resolve(input);
      if (result) return result;
    }
    if (/^https?:\/\//i.test(input)) throw badRequest("Deck Lotus can't read lists from that site yet. Paste the list as text instead.");
  }
  const entries = parseDeckList(input).filter((e) => e.boardType !== 'maybeboard');
  if (!entries.length) throw badRequest('No cards found in that list');
  const hasCommander = entries.some((e) => e.isCommander);
  const count = entries.reduce((s, e) => s + (e.quantity || 1), 0);
  return { source: 'text', title: '', format: hasCommander || count === 100 ? 'commander' : '', entries };
}

/** Find each entry's card: [{ entry, card }] and the names that weren't found. */
function resolveEntries(entries) {
  const found = [];
  const unresolved = [];
  for (const entry of entries.slice(0, 1000)) {
    const card = findCard(String(entry.name || ''), entry.setCode || null, entry.collectorNumber || null);
    if (card) found.push({ entry, card });
    else unresolved.push(entry.name);
  }
  return { found, unresolved };
}

/** A list measured against the user's collection, plus the list itself for creating the deck. */
export async function analyzeList(userId, input) {
  const list = await resolveListSource(input);
  const { found, unresolved } = resolveEntries(list.entries);
  const ids = [...new Set(found.map((f) => f.card.id))];
  const details = new Map(allIn(ids, (ph, part) => [`SELECT ${CARD_COLUMNS} FROM cards c WHERE c.id IN (${ph})`, part]).map((c) => [c.card_id, c]));
  const images = printingsFor(userId, ids);
  const rows = found.map(({ entry, card }) => ({
    ...details.get(card.id),
    card_id: card.id,
    image_url: images.get(card.id)?.image_url || null,
    quantity: Math.max(1, Number(entry.quantity) || 1),
    board_type: entry.boardType || 'mainboard',
    is_commander: entry.isCommander ? 1 : 0,
    price: null,
  }));
  const report = reportFor(userId, rows);
  const owners = ownershipOf(userId, report.cards.map((c) => c.card_id));
  for (const c of report.cards) {
    c.where = owners.get(c.card_id)?.decks || [];
    c.printing_id = images.get(c.card_id)?.printing_id || null;
  }
  return {
    source: list.source,
    title: list.title,
    format: list.format,
    url: list.url || null,
    headline: listHeadline(report),
    report,
    unresolved,
    entries: found.map(({ entry, card }) => ({
      name: card.name,
      quantity: Math.max(1, Number(entry.quantity) || 1),
      setCode: entry.setCode || null,
      collectorNumber: entry.collectorNumber || null,
      boardType: entry.boardType || 'mainboard',
      isCommander: !!entry.isCommander,
    })),
  };
}

/**
 * Create the deck. Copies no deck is using go into it straight away (importDeck does that); copies
 * your other decks hold stay there. Missing copies show up on the shopping list (it reads every
 * deck), or with `missing: 'proxy'` are marked as proxies.
 */
export function createFromList(userId, { name, format = '', entries, missing = 'shop' } = {}) {
  const title = String(name || '').trim().slice(0, 120);
  if (!title) throw badRequest('Give the deck a name');
  if (!Array.isArray(entries) || !entries.length) throw badRequest('The list is empty');
  if (entries.length > 1000) throw badRequest('At most 1000 lines');
  const cards = entries.map((e) => ({
    name: String(e.name || ''),
    quantity: Math.max(1, Math.min(250, parseInt(e.quantity, 10) || 1)),
    setCode: e.setCode || null,
    collectorNumber: e.collectorNumber || null,
    boardType: ['mainboard', 'sideboard', 'maybeboard'].includes(e.boardType) ? e.boardType : 'mainboard',
    isSideboard: e.boardType === 'sideboard',
    isCommander: !!e.isCommander,
  })).filter((c) => c.name);
  const result = importDeck(userId, title, String(format || ''), cards);
  let proxied = 0;
  if (missing === 'proxy') proxied = setDeckProxies(userId, result.deckId, { mode: 'missing' }).proxied;
  const held = db.get(`SELECT COALESCE(SUM(owned_quantity), 0) AS n FROM deck_cards WHERE deck_id = ?`, [result.deckId]).n;
  return { deckId: Number(result.deckId), imported: result.imported, notFound: result.notFound, missing: result.missing, claimed: held, proxied };
}

// ==== What can I build? ==========================================================================

// Costs are part of the ranking, so each price source has its own. The default keeps the plain key.
const buildKey = (userId) => {
  const { id } = currentPriceSource();
  return id === DEFAULT_PRICE_SOURCE ? `build:${userId}` : `build:${userId}:${id}`;
};
const buildJobs = new Map(); // buildKey → { done, total, error }

function readBuildCache(userId) {
  const row = db.get(`SELECT json, fetched_at FROM intel_cache WHERE key = ?`, [buildKey(userId)]);
  if (!row) return null;
  try {
    return { ...JSON.parse(row.json), computedAt: `${row.fetched_at.replace(' ', 'T')}Z` };
  } catch {
    return null;
  }
}

/** The last "what can I build" ranking and whether a refresh is running. */
export function getBuildable(userId) {
  const job = buildJobs.get(buildKey(userId));
  return { result: readBuildCache(userId), job: job ? { ...job } : null };
}

function colorsOf(rows) {
  const set = new Set(rows.flatMap((r) => colorIdentityOf(r)));
  return COLOR_ORDER.filter((c) => set.has(c));
}

/** Your own decks, ranked by how much of each your deck and free copies already cover. */
function rankOwnDecks(userId) {
  const decks = db.all(`SELECT id, name, format FROM decks WHERE user_id = ?`, [userId]).filter((d) => !isCubeFormat(d.format));
  return decks.map((d) => {
    const rows = deckRows(d.id);
    const report = reportFor(userId, rows, { ownDeckId: d.id });
    const commanders = rows.filter((r) => r.is_commander && claimsCopies(r));
    return {
      kind: 'deck',
      deck_id: d.id,
      name: d.name,
      format: d.format,
      commanders: commanders.map((c) => c.name),
      image_url: (commanders[0] || rows[0])?.image_url || null,
      colors: colorsOf(commanders.length ? commanders : rows),
      ...buildable(report, true),
    };
  }).filter((d) => d.copies > 0);
}

/**
 * Rank your decks and EDHREC's most popular commanders (their average decks) by how much you
 * could build from copies no deck is using. Runs in the background; poll getBuildable.
 */
export function refreshBuildable(userId, { limit = 40 } = {}) {
  const key = buildKey(userId);
  if (buildJobs.has(key)) return getBuildable(userId);
  const count = Math.max(5, Math.min(100, Number(limit) || 40));
  const job = { done: 0, total: count + 1, error: null };
  buildJobs.set(key, job);
  (async () => {
    const decks = rankOwnDecks(userId);
    job.done = 1;
    const commanders = [];
    let edhrecError = null;
    try {
      const top = await getTopCommanders();
      const list = (top.data || []).slice(0, count);
      job.total = list.length + 1;
      for (const cmd of list) {
        try {
          const avg = await getAverageDeck(cmd.slug || slugify(cmd.name));
          if (avg.data?.entries?.length) {
            const local = resolveNames(avg.data.entries.map((e) => e.name));
            const rows = avg.data.entries.filter((e) => local.has(e.name)).map((e) => ({
              ...local.get(e.name), quantity: e.quantity, board_type: 'mainboard', is_commander: e.isCommander ? 1 : 0, price: null,
            }));
            const report = reportFor(userId, rows);
            const leaders = rows.filter((r) => r.is_commander);
            const image = leaders.length ? printingsFor(null, [leaders[0].card_id]).get(leaders[0].card_id)?.image_url : null;
            commanders.push({
              kind: 'edhrec',
              slug: cmd.slug,
              name: cmd.name,
              rank: cmd.rank,
              popularity: cmd.decks,
              commanders: avg.data.commanders,
              image_url: image || null,
              colors: colorsOf(leaders),
              url: `https://edhrec.com/average-decks/${cmd.slug}`,
              ...buildable(report, false),
            });
          }
        } catch (error) {
          edhrecError = error.message;
        }
        job.done += 1;
      }
    } catch (error) {
      edhrecError = error.message;
    }
    const sort = (a, b) => b.pct - a.pct || a.cost - b.cost;
    const result = { decks: decks.sort(sort), commanders: commanders.sort(sort), edhrecError };
    db.run(
      `INSERT INTO intel_cache (key, user_id, json, fetched_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(key) DO UPDATE SET json = excluded.json, fetched_at = excluded.fetched_at`,
      [buildKey(userId), userId, JSON.stringify(result)]
    );
  })()
    .catch((error) => {
      job.error = error.message;
      console.error('What-can-I-build refresh failed:', error.message);
    })
    .finally(() => {
      // Keep a failed job around briefly so the page can show why
      setTimeout(() => buildJobs.delete(key), job.error ? 30000 : 0);
    });
  return getBuildable(userId);
}
