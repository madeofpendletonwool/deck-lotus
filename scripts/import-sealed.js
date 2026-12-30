/**
 * Sealed product import, run by import-mtgjson.js as part of every sync. Kept in its own file so
 * it merges cleanly with other changes to the main import.
 *
 * Sources (checked December 2026, MTGJSON 5.3.0):
 * - AllPrintings.sqlite tables `sealedProducts` (4,374 rows), `setDecks` (3,164 precon decklists,
 *   cards by printing uuid) and `setBooster*` (sheets and weights for 208 sets, ~300k sheet rows).
 * - MTGJSON's AllPricesToday.json and AllPrices.json have NO sealed product prices (none of the
 *   4,374 sealed uuids appear in either), so prices come from Card Kingdom's public sealed price
 *   list instead: GET https://api.cardkingdom.com/api/sealed_pricelist (no auth, ~600 KB JSON,
 *   cached by Cloudflare for 5 minutes, refreshed by Card Kingdom a few times a day). Shape:
 *   { meta: { created_at, base_url }, data: [{ id, url, name, edition, price_retail: "249.99",
 *   qty_retail, price_buy: "150.00", qty_buying }] }. `id` is MTGJSON's identifiers.cardKingdomId,
 *   which matched 2,145 of the 2,653 sealed products that carry one. We fetch it once per sync.
 *   No rate limit is published; one request a day is well within reason.
 * - Cardmarket's public price guide (27 MB JSON, no auth, rebuilt every night), for euros:
 *   { createdAt, priceGuides: [{ idProduct, trend, avg, low, ... }] }. `idProduct` is MTGJSON's
 *   identifiers.mcmId. We read `trend`, once a day (price-history.js).
 *
 * Prices go into `sealed_prices`, the same (uuid, provider, price_type, price) shape as `prices`,
 * so a price-history snapshot can copy it the same way it copies card prices.
 */
import Database from 'better-sqlite3';

const CK_SEALED_URL = 'https://api.cardkingdom.com/api/sealed_pricelist';
const CARDMARKET_URL = process.env.CARDMARKET_PRICES_URL || 'https://downloads.s3.cardmarket.com/productCatalog/priceGuide/price_guide_1.json';
const FETCH_TIMEOUT_MS = 60 * 1000;

/** Card Kingdom's sealed prices, or null if they can't be fetched (the sync carries on without). */
export async function fetchSealedPriceList() {
  try {
    const res = await fetch(CK_SEALED_URL, {
      headers: { 'User-Agent': 'DeckLotus/1.0', Accept: 'application/json' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    if (!Array.isArray(body?.data)) throw new Error('unexpected response');
    return body.data;
  } catch (error) {
    console.log(`⚠️  Couldn't fetch sealed prices from Card Kingdom (${error.message}); keeping the old ones`);
    return null;
  }
}

/** Cardmarket's trend price per product id, or null if the guide can't be fetched. */
export async function fetchCardmarketPrices() {
  try {
    const res = await fetch(CARDMARKET_URL, { headers: { 'User-Agent': 'DeckLotus/1.0' }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const guide = (await res.json())?.priceGuides;
    if (!Array.isArray(guide)) throw new Error('unexpected response');
    return new Map(guide.filter((p) => p.trend > 0).map((p) => [String(p.idProduct), Number(p.trend)]));
  } catch (error) {
    console.log(`⚠️  Couldn't fetch sealed prices from Cardmarket (${error.message}); keeping the old ones`);
    return null;
  }
}

/** Replace Cardmarket's sealed prices. Returns how many products have one. */
export function importCardmarketSealed(targetDb, prices) {
  const products = targetDb.prepare('SELECT uuid, cardmarket_id FROM sealed_products WHERE cardmarket_id IS NOT NULL').all().filter((p) => prices.has(p.cardmarket_id));
  if (!products.length) return 0;
  targetDb.prepare(`DELETE FROM sealed_prices WHERE provider = 'cardmarket'`).run();
  const insert = targetDb.prepare(`INSERT OR REPLACE INTO sealed_prices (sealed_uuid, provider, price_type, price, updated_at) VALUES (?, 'cardmarket', 'normal', ?, datetime('now'))`);
  for (const p of products) insert.run(p.uuid, prices.get(p.cardmarket_id));
  return products.length;
}

const json = (value) => {
  if (value == null) return null;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
};

const hasTable = (db, name) => !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name);

/**
 * Replace the sealed catalog (products, precon decklists, booster sheets) from AllPrintings.sqlite,
 * and the sealed prices when `priceList` came through. Runs inside the sync's transaction.
 * Returns counts for the sync summary.
 */
export function importSealed(sourcePath, targetDb, priceList, cardmarketPrices = null) {
  const started = Date.now();
  const hasTables = hasTable(targetDb, 'sealed_products');
  if (!hasTables) return null; // migration 037 hasn't run on this database
  const src = new Database(sourcePath, { readonly: true });
  const counts = { sealedProducts: 0, sealedDecks: 0, sealedBoosters: 0, sealedPrices: null };
  try {
    if (hasTable(src, 'sealedProducts')) counts.sealedProducts = importProducts(src, targetDb);
    if (hasTable(src, 'setDecks')) counts.sealedDecks = importDecks(src, targetDb);
    if (hasTable(src, 'setBoosterSheets')) counts.sealedBoosters = importBoosters(src, targetDb);
  } finally {
    src.close();
  }
  if (priceList) counts.sealedPrices = importSealedPrices(targetDb, priceList);
  if (cardmarketPrices) counts.sealedCardmarketPrices = importCardmarketSealed(targetDb, cardmarketPrices);
  counts.sealedSeconds = Math.round((Date.now() - started) / 100) / 10;
  console.log(`✓ Imported ${counts.sealedProducts} sealed products, ${counts.sealedDecks} precon decklists, ${counts.sealedBoosters} booster types${counts.sealedPrices != null ? `, ${counts.sealedPrices} sealed prices` : ''} in ${counts.sealedSeconds}s`);
  return counts;
}

function importProducts(src, targetDb) {
  const rows = src.prepare(`
    SELECT uuid, setCode, name, category, subtype, releaseDate, cardCount, productSize,
           contents, identifiers, purchaseUrls
    FROM sealedProducts WHERE uuid IS NOT NULL AND name IS NOT NULL
  `).all();
  targetDb.prepare('DELETE FROM sealed_products').run();
  const insert = targetDb.prepare(`
    INSERT OR REPLACE INTO sealed_products (uuid, set_code, name, category, subtype, release_date,
      card_count, product_size, contents, tcgplayer_product_id, cardkingdom_id, cardmarket_id, purchase_urls)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const r of rows) {
    const ids = json(r.identifiers) || {};
    insert.run(
      r.uuid,
      r.setCode ? String(r.setCode).toUpperCase() : null,
      r.name,
      r.category,
      r.subtype,
      r.releaseDate,
      Number(r.cardCount) || null,
      Number(r.productSize) || null,
      r.contents || null,
      ids.tcgplayerProductId ? String(ids.tcgplayerProductId) : null,
      ids.cardKingdomId ? String(ids.cardKingdomId) : null,
      ids.mcmId ? String(ids.mcmId) : null,
      r.purchaseUrls || null
    );
  }
  return rows.length;
}

function importDecks(src, targetDb) {
  const rows = src.prepare(`
    SELECT setCode, name, type, releaseDate, sealedProductUuids, mainBoard, sideBoard, commander
    FROM setDecks WHERE name IS NOT NULL
  `).all();
  targetDb.prepare('DELETE FROM sealed_decks').run();
  const insert = targetDb.prepare(`
    INSERT INTO sealed_decks (set_code, name, type, release_date, product_uuids, cards) VALUES (?, ?, ?, ?, ?, ?)
  `);
  for (const r of rows) {
    // [[uuid, count, board, finish]] keeps the stored JSON small; boards follow deck_cards naming
    const cards = [];
    const add = (list, board) => {
      for (const c of json(list) || []) {
        if (!c?.uuid) continue;
        cards.push([c.uuid, Number(c.count) || 1, board, c.isEtched ? 'etched' : c.isFoil ? 'foil' : 'nonfoil']);
      }
    };
    add(r.commander, 'commander');
    add(r.mainBoard, 'mainboard');
    add(r.sideBoard, 'sideboard');
    const products = json(r.sealedProductUuids);
    insert.run(
      String(r.setCode).toUpperCase(),
      r.name,
      r.type,
      r.releaseDate,
      Array.isArray(products) && products.length ? JSON.stringify(products) : null,
      JSON.stringify(cards)
    );
  }
  return rows.length;
}

function importBoosters(src, targetDb) {
  const boosters = new Map();
  const keyOf = (r) => `${r.setCode}|${r.boosterName}`;
  const get = (r) => {
    const key = keyOf(r);
    if (!boosters.has(key)) boosters.set(key, { set: r.setCode, name: r.boosterName, configs: new Map(), sheets: {} });
    return boosters.get(key);
  };
  for (const r of src.prepare('SELECT setCode, boosterName, boosterIndex, boosterWeight FROM setBoosterContentWeights').iterate()) {
    get(r).configs.set(r.boosterIndex, { weight: Number(r.boosterWeight) || 0, sheets: {} });
  }
  for (const r of src.prepare('SELECT setCode, boosterName, boosterIndex, sheetName, sheetPicks FROM setBoosterContents').iterate()) {
    const config = get(r).configs.get(r.boosterIndex);
    if (config) config.sheets[r.sheetName] = Number(r.sheetPicks) || 0;
  }
  for (const r of src.prepare('SELECT setCode, boosterName, sheetName, sheetIsFoil, sheetTotalWeight FROM setBoosterSheets').iterate()) {
    get(r).sheets[r.sheetName] = { foil: r.sheetIsFoil === 1 || r.sheetIsFoil === 'True' || r.sheetIsFoil === true, total: Number(r.sheetTotalWeight) || 0, cards: [] };
  }
  for (const r of src.prepare('SELECT setCode, boosterName, sheetName, cardUuid, cardWeight FROM setBoosterSheetCards').iterate()) {
    const sheet = boosters.get(keyOf(r))?.sheets[r.sheetName];
    if (sheet) sheet.cards.push([r.cardUuid, Number(r.cardWeight) || 0]);
  }

  targetDb.prepare('DELETE FROM sealed_boosters').run();
  const insert = targetDb.prepare(`INSERT OR REPLACE INTO sealed_boosters (set_code, booster_name, configs, sheets) VALUES (?, ?, ?, ?)`);
  let count = 0;
  for (const b of boosters.values()) {
    const configs = [...b.configs.values()].filter((c) => c.weight > 0);
    if (!configs.length) continue;
    insert.run(String(b.set).toUpperCase(), b.name, JSON.stringify(configs), JSON.stringify(b.sheets));
    count++;
  }
  return count;
}

/** Card Kingdom retail (`normal`) and buylist prices, matched to products by cardKingdomId. */
function importSealedPrices(targetDb, priceList) {
  const byCk = new Map(targetDb.prepare('SELECT uuid, cardkingdom_id FROM sealed_products WHERE cardkingdom_id IS NOT NULL').all().map((r) => [r.cardkingdom_id, r.uuid]));
  targetDb.prepare(`DELETE FROM sealed_prices WHERE provider = 'cardkingdom'`).run();
  const insert = targetDb.prepare(`
    INSERT OR REPLACE INTO sealed_prices (sealed_uuid, provider, price_type, price, updated_at)
    VALUES (?, 'cardkingdom', ?, ?, datetime('now'))
  `);
  let count = 0;
  for (const item of priceList) {
    const uuid = byCk.get(String(item.id));
    if (!uuid) continue;
    const retail = parseFloat(item.price_retail);
    const buy = parseFloat(item.price_buy);
    if (retail > 0) {
      insert.run(uuid, 'normal', retail);
      count++;
    }
    if (buy > 0) insert.run(uuid, 'buylist', buy);
  }
  return count;
}
