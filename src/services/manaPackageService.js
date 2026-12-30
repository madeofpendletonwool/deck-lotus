/**
 * Mana base packages for a deck (the logic is shared/manaPackages.js): gathers the deck, the lands
 * it could play (legal in its format, priced at each card's default printing, with the copies you
 * own that this deck could use), builds a package per budget tier, and applies one to the deck.
 *
 * No external services: prices are the local MTGJSON prices (pricingService's USD providers, so a
 * land costs the same here as in the deck total and shopping).
 *
 * Applying a package saves the deck as a version first (kind 'package'), then removes and adds
 * lands in one transaction, logging each change. Restoring that version undoes it.
 */
import { currentPriceSource } from '../utils/priceSource.js';
import { Worker } from 'worker_threads';
import db from '../db/connection.js';
import { BOARD_SQL, ownedTotals, holdingRows } from '../db/ownership.js';
import { printingPriceSql, defaultPrintingOrderSql } from './pricingService.js';
import { ownedDeck } from './deckIntelService.js';
import { deckSignature } from './deckHealthService.js';
import { createDeckVersion } from './deckService.js';
import { claimFreeCopies } from './ownershipService.js';
import { resolveRules, isCubeFormat } from '../../shared/formats.js';
import { buildManaPackages, prepareLandPool, deckColors, TIER_IDS, PACKAGE_TIERS, tierLimits } from '../../shared/manaPackages.js';
import { splitDeck } from '../../shared/manaMath.js';

const bad = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const BASIC_NAMES = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest', 'Wastes'];
const PRICE_TTL = 6 * 60 * 60 * 1000; // prices change with the daily import
const RESULT_TTL = 2 * 60 * 1000;

/** The deck's rows, as the Health view reads them, plus the copies each row holds and its price. */
function deckRows(deckId) {
  return db.all(
    `SELECT dc.id AS deck_card_id, dc.quantity, dc.is_sideboard, dc.is_commander, ${BOARD_SQL} AS board_type, dc.printing_id,
            p.card_id, p.image_url, c.name, c.type_line, c.mana_cost, c.cmc, c.color_identity, c.legalities,
            c.oracle_text, c.layout, c.edhrec_rank, c.power, c.toughness, c.keywords, c.subtypes,
            dc.owned_quantity, ${printingPriceSql()} AS price
     FROM deck_cards dc
     JOIN printings p ON dc.printing_id = p.id
     JOIN cards c ON p.card_id = c.id
     WHERE dc.deck_id = ?`,
    [deckId]
  ).map((r) => ({ ...r, name: sameNameFaces(r) }));
}

/** A reversible printing ("Command Tower // Command Tower") is the same card as its front: match lands by that name. */
function sameNameFaces(row) {
  const [front, back] = (row.name || '').split(' // ');
  return back && front === back ? front : row.name;
}

/** Format facts the builder needs, or { applicable: false, reason }. */
function deckRules(deck, rows) {
  if (isCubeFormat(deck.format)) return { applicable: false, reason: 'Cubes don\'t get mana base packages.' };
  const rules = deck.format ? resolveRules(deck.format, deck.settings) : null;
  if (rules?.group === 'Limited') return { applicable: false, reason: 'Limited decks play the lands in their pool.' };
  const main = rows.filter((r) => r.board_type === 'mainboard');
  const { library, commanders } = splitDeck(main);
  const commander = rules ? !!rules.commander : commanders.length > 0;
  if (commander && !commanders.length) return { applicable: false, reason: 'Set a commander first: packages follow its color identity.' };
  if (library.length < 5) return { applicable: false, reason: 'Add more cards to the main deck first.' };
  const size = rules?.deckSize?.exact || rules?.deckSize?.min || (commander ? 100 : 60);
  const fullSize = commander ? size - Math.max(1, commanders.length) : size;
  const copies = rules?.copies ?? 4;
  const legality = (rules?.legality || 'vintage').replace(/[^a-z]/gi, '');
  return { applicable: true, rules, commander, fullSize, copies, legality, label: rules?.label || 'No format' };
}

// ---- Prices ---------------------------------------------------------------------------------

const priceCache = new Map(); // price source:card_id → { price, printing_id, at }

/** Default (cheapest playable) printing and its price for each card, cached for a few hours. */
function cheapestPrintings(cardIds) {
  const out = new Map();
  const now = Date.now();
  const source = currentPriceSource().id;
  const stmt = db.prepare(
    `SELECT p.id AS printing_id, ${printingPriceSql()} AS price FROM printings p WHERE p.card_id = ?
     ORDER BY ${defaultPrintingOrderSql()} LIMIT 1`
  );
  for (const id of new Set(cardIds)) {
    let hit = priceCache.get(`${source}:${id}`);
    if (!hit || now - hit.at > PRICE_TTL) {
      const row = stmt.get(id) || {};
      hit = { price: row.price ?? null, printing_id: row.printing_id ?? null, at: now };
      if (priceCache.size > 20000) priceCache.clear();
      priceCache.set(`${source}:${id}`, hit);
    }
    out.set(id, hit);
  }
  return out;
}

// ---- Ownership ------------------------------------------------------------------------------

/**
 * Copies of each card this deck could use: what you own (less loans), less what your other decks
 * hold. Copies this deck already holds count, since they stay where they are.
 */
function usableCopies(userId, deckId, cardIds) {
  const ids = [...new Set(cardIds)];
  const owned = ownedTotals(db, userId, ids);
  const elsewhere = new Map();
  for (const r of holdingRows(db, userId, ids)) {
    if (r.deck_id === deckId) continue;
    elsewhere.set(r.card_id, (elsewhere.get(r.card_id) || 0) + (r.owned_quantity || 0));
  }
  return new Map(ids.map((id) => [id, Math.max(0, (owned.get(id) || 0) - (elsewhere.get(id) || 0))]));
}

// ---- Building -------------------------------------------------------------------------------

/** Lands legal in the format, before color and price filters. */
function landCandidates(legality) {
  return db.all(
    `SELECT c.id AS card_id, c.name, c.type_line, c.oracle_text, c.layout, c.color_identity, c.legalities, c.mana_cost, c.cmc, c.edhrec_rank
     FROM cards c
     WHERE c.type_line LIKE '%Land%' AND c.type_line NOT LIKE 'Basic%'
       AND COALESCE(c.layout, '') NOT IN ('token', 'double_faced_token', 'art_series', 'reversible_card', 'emblem')
       AND (json_extract(c.legalities, '$.${legality}') IN ('Legal', 'Restricted')
         -- Some cards have no legality data: take them when they have a real paper printing
         OR (c.legalities IS NULL AND EXISTS (SELECT 1 FROM printings p JOIN sets s ON s.code = p.set_code
           WHERE p.card_id = c.id AND COALESCE(s.type, '') NOT IN ('funny', 'memorabilia', 'token') AND COALESCE(s.is_online_only, 0) = 0
             AND COALESCE(p.border_color, '') NOT IN ('gold', 'silver'))))`
  );
}

function basicCards() {
  return db.all(
    `SELECT c.id AS card_id, c.name, c.type_line, c.oracle_text, c.layout, c.color_identity, c.mana_cost, c.cmc
     FROM cards c WHERE c.name IN (${BASIC_NAMES.map(() => '?').join(',')}) AND c.type_line LIKE 'Basic%'`,
    BASIC_NAMES
  );
}

/** Parse and clamp the options the client sends. */
export function packageOptions(raw = {}) {
  const truthy = (v) => v === true || ['1', 'true', 'yes', 'on'].includes(String(v ?? '').toLowerCase());
  let limits = raw.limits;
  if (typeof limits === 'string') {
    try {
      limits = JSON.parse(limits);
    } catch {
      limits = null;
    }
  }
  const clean = {};
  if (limits && typeof limits === 'object') {
    for (const id of TIER_IDS) {
      const l = limits[id];
      if (!l || typeof l !== 'object') continue;
      clean[id] = {};
      for (const k of ['perLand', 'total']) {
        if (!(k in l)) continue;
        if (l[k] === null || l[k] === '') clean[id][k] = null;
        else if (Number.isFinite(Number(l[k])) && Number(l[k]) >= 0) clean[id][k] = Math.min(100000, Number(l[k]));
      }
    }
  }
  return {
    landCount: raw.landCount === 'karsten' ? 'karsten' : 'current',
    preferOwned: truthy(raw.preferOwned),
    swapUtility: truthy(raw.swapUtility),
    // On unless turned off: lands the deck already plays are free toward a tier's budget
    keepDeckLands: raw.keepDeckLands == null || raw.keepDeckLands === '' ? true : truthy(raw.keepDeckLands),
    limits: clean,
  };
}

/** Run the builder in a worker thread; inline if a worker can't start. */
function runBuild(input) {
  return new Promise((resolve, reject) => {
    let worker;
    try {
      worker = new Worker(new URL('../workers/manaPackageWorker.js', import.meta.url), { workerData: input });
    } catch {
      try {
        resolve(buildManaPackages(input));
      } catch (error) {
        reject(error);
      }
      return;
    }
    worker.once('message', (msg) => (msg.error ? reject(new Error(msg.error)) : resolve(msg.result)));
    worker.once('error', reject);
    worker.once('exit', (code) => {
      if (code !== 0) reject(new Error(`Mana package worker stopped (${code})`));
    });
  });
}

function compute(deck, rows, userId, rulesInfo, options, tiers = null) {
  const main = rows.filter((r) => r.board_type === 'mainboard');
  const colors = deckColors(main, { commander: rulesInfo.commander });
  // Classify first, price only the lands that could go in
  const pool = prepareLandPool(landCandidates(rulesInfo.legality), { colors, commander: rulesInfo.commander });
  const basics = basicCards();
  const deckLandIds = main.map((r) => r.card_id);
  const ids = [...pool.map((c) => c.card_id), ...basics.map((b) => b.card_id), ...deckLandIds];
  const prices = cheapestPrintings([...pool.map((c) => c.card_id), ...basics.map((b) => b.card_id)]);
  const usable = usableCopies(userId, deck.id, ids);
  const withData = (c) => ({ ...c, price: prices.get(c.card_id)?.price ?? null, usable: usable.get(c.card_id) || 0, info: undefined });

  return runBuild({
    cards: main.map((r) => ({ ...r, usable: usable.get(r.card_id) || 0 })),
    pool: pool.map(withData),
    basics: basics.map(withData),
    commander: rulesInfo.commander,
    fullSize: rulesInfo.fullSize,
    copies: rulesInfo.copies,
    colors,
    options: { ...options, tiers: tiers || TIER_IDS },
  });
}

const resultCache = new Map(); // key → { at, result }

/**
 * Packages for every tier: { applicable, signature, format, tiers, current, packages, ... }.
 * Options: landCount ('current' | 'karsten'), preferOwned, swapUtility, keepDeckLands (default on), limits ({ [tier]: { perLand, total } }).
 */
export async function getManaPackages(deckId, userId, rawOptions = {}) {
  const deck = ownedDeck(deckId, userId);
  const rows = deckRows(deck.id);
  const info = deckRules(deck, rows);
  const tiers = PACKAGE_TIERS.map((t) => ({ id: t.id, label: t.label, note: t.note, defaults: tierLimits(t.id, { commander: !!info.commander }) }));
  if (!info.applicable) return { applicable: false, reason: info.reason, tiers };
  const options = packageOptions(rawOptions);
  const signature = deckSignature(deck, rows);
  // Copies you own change what's free: fold the collection's last change into the key
  const stamp = db.get(`SELECT COUNT(*) AS n, COALESCE(SUM(quantity), 0) AS q FROM owned_printings WHERE user_id = ?`, [userId]);
  const key = `${userId}|${deck.id}|${signature}|${JSON.stringify(options)}|${stamp.n}:${stamp.q}|${currentPriceSource().id}`;
  const hit = resultCache.get(key);
  let result;
  if (hit && Date.now() - hit.at < RESULT_TTL) result = hit.result;
  else {
    const started = Date.now();
    result = await compute(deck, rows, userId, info, options);
    result.ms = Date.now() - started;
    if (resultCache.size > 50) resultCache.clear();
    resultCache.set(key, { at: Date.now(), result });
  }
  return { applicable: true, signature, format: info.label, tiers, ...result };
}

// ---- Applying -------------------------------------------------------------------------------

/** A printing for a new land row: one you own with copies to spare, else the default printing. */
function pickPrinting(userId, deckId, cardId, preferOwned) {
  const notInDeck = `p.id NOT IN (SELECT printing_id FROM deck_cards WHERE deck_id = ? AND is_sideboard = 0)`;
  if (preferOwned) {
    const own = db.get(
      `SELECT op.printing_id AS id FROM owned_printings op JOIN printings p ON p.id = op.printing_id
       WHERE op.user_id = ? AND p.card_id = ? AND op.quantity > 0 AND ${notInDeck}
       GROUP BY op.printing_id ORDER BY SUM(op.quantity) DESC LIMIT 1`,
      [userId, cardId, deckId]
    );
    if (own) return own.id;
  }
  return db.get(
    `SELECT p.id FROM printings p WHERE p.card_id = ? AND ${notInDeck} ORDER BY ${defaultPrintingOrderSql()} LIMIT 1`,
    [cardId, deckId]
  )?.id;
}

/**
 * Swap the deck's lands for a tier's package. `signature` (from getManaPackages) guards against
 * a deck that changed since the packages were shown. The deck is saved as a version first, so
 * restoring that version undoes this.
 * @returns {{ changed, added, removed, version, package, missing }}
 */
export async function applyManaPackage(deckId, userId, body = {}) {
  const deck = ownedDeck(deckId, userId);
  const tier = String(body.tier || '');
  if (!TIER_IDS.includes(tier)) throw bad(`Unknown tier: ${tier}`);
  const rows = deckRows(deck.id);
  const info = deckRules(deck, rows);
  if (!info.applicable) throw bad(info.reason);
  if (body.signature && body.signature !== deckSignature(deck, rows)) {
    throw bad('The deck changed since these packages were built. Look at them again before applying.', 409);
  }
  const options = packageOptions(body);
  const result = await compute(deck, rows, userId, info, options, [tier]);
  // The deck may have changed while the package was built
  if (deckSignature(deck, deckRows(deck.id)) !== deckSignature(deck, rows)) throw bad('The deck changed while the package was built. Try again.', 409);
  const pkg = result.packages[0];
  if (!pkg?.changed) return { changed: 0, added: 0, removed: 0, version: null, package: pkg, missing: [] };

  const log = db.prepare(`INSERT INTO deck_changes (deck_id, action, card_name, quantity, board_type) VALUES (?, ?, ?, ?, ?)`);
  const missing = [];
  let added = 0;
  let removed = 0;
  let version = null;
  db.transaction(() => {
    version = createDeckVersion(deck.id, userId, `Before the ${pkg.label} mana base`, 'package');
    const landRows = (name) => db.all(
      `SELECT dc.id, dc.quantity FROM deck_cards dc JOIN printings p ON p.id = dc.printing_id JOIN cards c ON c.id = p.card_id
       WHERE dc.deck_id = ? AND ${BOARD_SQL} = 'mainboard' AND dc.is_commander = 0 AND (c.name = ? OR c.name = ?) ORDER BY dc.id`,
      [deck.id, name, `${name} // ${name}`]
    );
    // Out first: newest rows of a card go first
    for (const o of pkg.out) {
      let extra = o.quantity;
      for (const r of landRows(o.name).reverse()) {
        if (extra <= 0) break;
        const take = Math.min(extra, r.quantity);
        if (take === r.quantity) db.run(`DELETE FROM deck_cards WHERE id = ?`, [r.id]);
        else db.run(`UPDATE deck_cards SET quantity = quantity - ? WHERE id = ?`, [take, r.id]);
        extra -= take;
        removed += take;
      }
      log.run(deck.id, 'remove', o.name, o.quantity - extra, 'mainboard');
    }
    for (const l of pkg.lands) {
      if (l.change <= 0) continue;
      let rowId = landRows(l.name)[0]?.id;
      if (rowId) db.run(`UPDATE deck_cards SET quantity = quantity + ? WHERE id = ?`, [l.change, rowId]);
      else {
        const cardId = l.card_id ?? db.get(`SELECT id FROM cards WHERE name = ?`, [l.name])?.id;
        const printingId = cardId ? pickPrinting(userId, deck.id, cardId, options.preferOwned || l.owned > 0) : null;
        if (!printingId) {
          missing.push(l.name);
          continue;
        }
        rowId = Number(db.run(
          `INSERT INTO deck_cards (deck_id, printing_id, quantity, is_sideboard, is_commander, board_type) VALUES (?, ?, ?, 0, 0, 'mainboard')`,
          [deck.id, printingId, l.change]
        ).lastInsertRowid);
      }
      claimFreeCopies(userId, rowId, l.change);
      log.run(deck.id, 'add', l.name, l.change, 'mainboard');
      added += l.change;
    }
    db.run(`UPDATE decks SET updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [deck.id]);
  });
  resultCache.clear();
  return { changed: added + removed, added, removed, version, package: pkg, missing };
}

