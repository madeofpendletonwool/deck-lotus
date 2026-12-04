/**
 * Combo data from Commander Spellbook, kept in the local database and matched locally.
 *
 * Endpoints (checked by calling them on 2026-12-03, with a generic DeckLotus/1.0 User-Agent):
 *   - GET https://json.commanderspellbook.com/variants.json.gz   ← what we use
 *     The bulk export: 33 MB gzipped, ~760 MB of JSON, ~126,000 variants. Shape:
 *       { timestamp, version, variants: [{ id, status, uses: [{ card: { name, ... }, quantity,
 *         zoneLocations, mustBeCommander, battlefieldCardState, ... }], requires: [{ template:
 *         { name } , zoneLocations }], produces: [{ feature: { name } }], identity: "UB",
 *         manaNeeded, easyPrerequisites, notablePrerequisites, description, popularity,
 *         bracketTag: E|C|O|P|S|R|B, legalities: { commander: true, ... }, prices: { tcgplayer } }] }
 *     Served from S3/CloudFront with an ETag and Last-Modified, regenerated several times a day.
 *     No rate limit headers; we fetch it at most once a day (weekly on a schedule), and send the
 *     ETag so an unchanged file isn't downloaded again.
 *   - POST https://backend.commanderspellbook.com/find-my-combos  { main: [{card}], commanders: [{card}] }
 *     returns { results: { identity, included, almostIncluded, almostIncludedByAddingColors, ... } }.
 *     Simpler, but `main` is capped at 600 cards by its schema (/schema/), which rules out matching
 *     a whole collection, and every lookup would send the deck list off the server. Not used.
 *
 * Why bulk: Deck Lotus is self-hosted. With the variants stored locally, combo checks work offline,
 * cost nothing per deck, never send anyone's deck or collection anywhere, and can match a
 * collection of any size exactly (combos you can assemble from cards no deck is using). The price
 * is ~60 MB of database (step text is stored deflated) and a ~10-30 second sync, which only
 * happens once someone opens a combo view, then weekly.
 *
 * Variants that need a "template" card (any sacrifice outlet, say) are matched on their named
 * cards only and show the template as a requirement, as Spellbook's own deck checker does.
 */
import { Readable, PassThrough, pipeline } from 'stream';
import { createGunzip, deflateSync, inflateSync } from 'zlib';
import cron from 'node-cron';
import db, { getDb } from '../db/connection.js';
import { VariantSplitter, compactVariant, coverVariants, splitCoverage } from '../utils/spellbook.js';
import { isDatabaseLocked } from './syncService.js';

const BULK_URL = 'https://json.commanderspellbook.com/variants.json.gz';
const USER_AGENT = 'DeckLotus/1.0';
const META_KEY = 'spellbook:meta';
const MIN_SYNC_GAP_MS = 24 * 60 * 60 * 1000; // At most one download a day unless forced
const BATCH = 2000;
const MAX_PARAMS = 900;

let syncing = null; // The running sync's promise
let progress = null; // { variants } while syncing
let lastError = null;

function readMeta() {
  const row = db.get(`SELECT json FROM intel_cache WHERE key = ?`, [META_KEY]);
  try {
    return row ? JSON.parse(row.json) : {};
  } catch {
    return {};
  }
}

function writeMeta(meta) {
  db.run(
    `INSERT INTO intel_cache (key, json, fetched_at) VALUES (?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(key) DO UPDATE SET json = excluded.json, fetched_at = excluded.fetched_at`,
    [META_KEY, JSON.stringify(meta)]
  );
}

/** How many variants are stored, when they were fetched, and whether a sync is running. */
export function getComboStatus() {
  const meta = readMeta();
  const count = db.get(`SELECT COUNT(*) AS n FROM combo_variants`)?.n || 0;
  return {
    count,
    syncedAt: meta.syncedAt || null,
    dataTimestamp: meta.timestamp || null,
    version: meta.version || null,
    syncing: !!syncing,
    progress: progress ? progress.variants : null,
    error: lastError,
  };
}

const TABLES_SQL = (suffix) => `
  CREATE TABLE combo_variants${suffix} (
    vid INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    card_count INTEGER NOT NULL,
    identity TEXT,
    legal TEXT,
    bracket TEXT,
    popularity INTEGER,
    price REAL,
    names TEXT NOT NULL,
    results TEXT,
    details BLOB
  );
  CREATE TABLE combo_variant_cards${suffix} (
    variant INTEGER NOT NULL,
    card_key TEXT NOT NULL,
    quantity INTEGER NOT NULL DEFAULT 1,
    must_be_commander INTEGER NOT NULL DEFAULT 0
  );`;

/**
 * Download the bulk export and replace the stored variants. New rows go into side tables, so the
 * old data keeps answering until the swap at the end. Resolves to the status.
 */
export function syncCombos({ force = false } = {}) {
  if (syncing) return syncing;
  const meta = readMeta();
  if (!force && meta.checkedAt && Date.now() - Date.parse(meta.checkedAt) < MIN_SYNC_GAP_MS && getComboStatus().count > 0) {
    return Promise.resolve(getComboStatus());
  }
  lastError = null;
  syncing = runSync(meta)
    .catch((error) => {
      lastError = error.message || String(error);
      console.error('Combo sync failed:', lastError);
      try {
        db.exec(`DROP TABLE IF EXISTS combo_variant_cards_next; DROP TABLE IF EXISTS combo_variants_next;`);
      } catch {
        // Left for the next sync to drop
      }
    })
    .finally(() => {
      syncing = null;
      progress = null;
    })
    .then(() => getComboStatus());
  return syncing;
}

async function runSync(meta) {
  if (isDatabaseLocked()) throw new Error('Card data is updating; try the combo download again in a minute');
  const have = db.get(`SELECT COUNT(*) AS n FROM combo_variants`)?.n || 0;
  const headers = { 'User-Agent': USER_AGENT, Accept: 'application/json' };
  if (have && meta.etag) headers['If-None-Match'] = meta.etag;

  const response = await fetch(BULK_URL, { headers, signal: AbortSignal.timeout(10 * 60 * 1000) });
  const checkedAt = new Date().toISOString();
  if (response.status === 304) {
    writeMeta({ ...meta, checkedAt });
    return;
  }
  if (!response.ok) throw new Error(`Commander Spellbook answered ${response.status}`);

  console.log('Downloading combo data from Commander Spellbook...');
  progress = { variants: 0 };
  db.exec(`DROP TABLE IF EXISTS combo_variant_cards_next; DROP TABLE IF EXISTS combo_variants_next; ${TABLES_SQL('_next')}`);
  const insertVariant = db.prepare(
    `INSERT OR IGNORE INTO combo_variants_next (id, card_count, identity, legal, bracket, popularity, price, names, results, details)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insertCard = db.prepare(`INSERT INTO combo_variant_cards_next (variant, card_key, quantity, must_be_commander) VALUES (?, ?, ?, ?)`);
  // The adapter's transaction() runs at once; batches need a reusable transaction function
  const writeBatch = getDb().transaction((batch) => {
    for (const v of batch) {
      const info = insertVariant.run(
        v.id, v.card_count, v.identity, v.legal.join(','), v.bracket, v.popularity, v.price,
        JSON.stringify(v.cards.map((c) => c.name)), v.produces.join(' · '), deflateSync(JSON.stringify(v.details))
      );
      if (!info.changes) continue;
      for (const c of v.cards) insertCard.run(info.lastInsertRowid, c.key, c.quantity, c.mustBeCommander ? 1 : 0);
    }
  });

  const splitter = new VariantSplitter();
  const stream = textStream(response.body);
  let batch = [];
  for await (const text of stream) {
    for (const raw of splitter.push(text)) {
      if (raw.status && raw.status !== 'OK' && raw.status !== 'E') continue;
      const v = compactVariant(raw);
      if (v.card_count) batch.push(v);
    }
    if (batch.length >= BATCH) {
      writeBatch(batch);
      progress.variants += batch.length;
      batch = [];
      await new Promise((resolve) => setImmediate(resolve)); // Let requests in between batches
    }
  }
  if (batch.length) writeBatch(batch);
  progress.variants += batch.length;
  if (splitter.state !== 'done') throw new Error('The combo download ended early');
  const count = db.get(`SELECT COUNT(*) AS n FROM combo_variants_next`).n;
  if (count < 1000) throw new Error(`Only ${count} combos in the download; keeping the old data`);

  getDb().transaction(() => {
    db.exec(`
      DROP TABLE IF EXISTS combo_variant_cards;
      DROP TABLE IF EXISTS combo_variants;
      ALTER TABLE combo_variants_next RENAME TO combo_variants;
      ALTER TABLE combo_variant_cards_next RENAME TO combo_variant_cards;
      CREATE INDEX IF NOT EXISTS idx_combo_variant_cards_key ON combo_variant_cards(card_key);
      CREATE INDEX IF NOT EXISTS idx_combo_variant_cards_variant ON combo_variant_cards(variant);
    `);
    writeMeta({
      etag: response.headers.get('etag'),
      lastModified: response.headers.get('last-modified'),
      timestamp: splitter.header.timestamp || null,
      version: splitter.header.version || null,
      syncedAt: checkedAt,
      checkedAt,
    });
  })();
  console.log(`✓ Stored ${count} combos from Commander Spellbook`);
}

/**
 * The download as text. fetch() already undoes `Content-Encoding: gzip` (which the CDN sends for
 * this file); a file served as plain gzip bytes is gunzipped here. Errors from either end surface
 * in the loop reading it, instead of as an unhandled stream error.
 */
function textStream(body) {
  const out = new PassThrough();
  const source = Readable.fromWeb(body);
  let started = false;
  source.once('data', (first) => {
    started = true;
    const gzipped = first[0] === 0x1f && first[1] === 0x8b;
    const rest = gzipped ? createGunzip() : new PassThrough();
    rest.write(first);
    pipeline(source, rest, out, (error) => {
      if (error) out.destroy(error);
    });
  });
  source.once('error', (error) => {
    if (!started) out.destroy(error);
  });
  source.once('end', () => {
    if (!started) out.end();
  });
  out.setEncoding('utf8');
  return out;
}

/** Start a download in the background when there is no combo data yet. Returns the status. */
export function ensureComboData() {
  const status = getComboStatus();
  if (!status.count && !status.syncing && !status.error) syncCombos();
  return getComboStatus();
}

/** Weekly refresh, Mondays at 4 AM, once someone has used combos (there's data to refresh). */
export function setupComboSchedule() {
  cron.schedule('0 4 * * 1', () => {
    if (getComboStatus().count) syncCombos();
  });
}

function chunked(list, size = MAX_PARAMS) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/**
 * Variants a card list has all of (`included`) and is one card short of (`almost`).
 * @param have        Map card key → copies
 * @param commanders  Set of card keys that are commanders
 */
export function matchCards(have, commanders = new Set()) {
  const keys = [...have.keys()];
  if (!keys.length) return { included: [], almost: [] };
  // Every variant that uses at least one of the cards
  const vids = new Set();
  for (const part of chunked(keys)) {
    for (const r of db.all(`SELECT DISTINCT variant FROM combo_variant_cards WHERE card_key IN (${part.map(() => '?').join(',')})`, part)) vids.add(r.variant);
  }
  if (!vids.size) return { included: [], almost: [] };
  // Then every card of those variants
  const rows = [];
  for (const part of chunked([...vids])) {
    rows.push(...db.all(`SELECT variant, card_key, quantity, must_be_commander FROM combo_variant_cards WHERE variant IN (${part.map(() => '?').join(',')})`, part));
  }
  return splitCoverage(coverVariants(rows, have, commanders));
}

/** Stored variants by vid, details inflated, with each card's key: Map vid → variant. */
export function loadVariants(vids) {
  const out = new Map();
  const ids = [...new Set(vids)];
  for (const part of chunked(ids)) {
    const ph = part.map(() => '?').join(',');
    const rows = db.all(`SELECT * FROM combo_variants WHERE vid IN (${ph})`, part);
    const cards = db.all(`SELECT variant, card_key, quantity, must_be_commander FROM combo_variant_cards WHERE variant IN (${ph}) ORDER BY rowid`, part);
    const byVariant = new Map();
    for (const c of cards) {
      if (!byVariant.has(c.variant)) byVariant.set(c.variant, []);
      byVariant.get(c.variant).push(c);
    }
    for (const r of rows) {
      let details = {};
      try {
        details = r.details ? JSON.parse(inflateSync(r.details).toString('utf8')) : {};
      } catch {
        details = {};
      }
      const names = JSON.parse(r.names);
      const keyed = byVariant.get(r.vid) || [];
      out.set(r.vid, {
        vid: r.vid,
        id: r.id,
        identity: r.identity,
        legal: r.legal ? r.legal.split(',') : [],
        bracket: r.bracket,
        popularity: r.popularity,
        price: r.price,
        produces: r.results ? r.results.split(' · ') : [],
        cards: names.map((name, i) => ({
          name,
          key: keyed[i]?.card_key,
          quantity: keyed[i]?.quantity || 1,
          mustBeCommander: !!keyed[i]?.must_be_commander,
          zones: details.zones?.[name]?.zones || [],
          state: details.zones?.[name]?.state || '',
        })),
        description: details.description || '',
        easy: details.easy || '',
        notable: details.notable || '',
        mana: details.mana || '',
        templates: details.templates || [],
      });
    }
  }
  return out;
}
