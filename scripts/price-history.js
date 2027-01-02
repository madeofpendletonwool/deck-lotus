/**
 * Price history capture, run as a child process by src/services/priceHistoryService.js so the
 * server keeps answering while it works. Two modes:
 *
 *   node scripts/price-history.js backfill   MTGJSON AllPrices.json.gz: about 90 days of daily prices
 *   node scripts/price-history.js today      MTGJSON AllPricesToday.json.gz: today's prices
 *
 * MTGJSON files (checked 2026-12-03, sent with User-Agent DeckLotus/1.0, no auth, no documented
 * rate limit; both are regenerated daily around 06:15 UTC):
 *   https://mtgjson.com/api/v5/AllPrices.json.gz       151 MB gzip, 1.28 GB of JSON, 115,539 printings,
 *                                                      90 days (e.g. 2026-09-04 to 2026-12-03)
 *   https://mtgjson.com/api/v5/AllPricesToday.json.gz  5.7 MB gzip, one day
 * Shape: { meta: { date, version }, data: { <uuid>: { paper: { <provider>: { currency,
 *   retail: { normal|foil|etched: { 'YYYY-MM-DD': price } }, buylist: {...} } }, mtgo: {...} } } }
 * Providers seen in paper: tcgplayer, cardkingdom, manapool (USD) and cardmarket (EUR).
 *
 * Neither file touches the disk: the download is gunzipped and split into one entry per printing
 * as it streams (src/utils/jsonEntryStream.js), so memory stays around 150 MB.
 *
 * Progress goes to the parent with the same messages the card sync sends (src/utils/syncProgress.js).
 */
import https from 'https';
import { createGunzip } from 'zlib';
import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';
import { createEntrySplitter } from '../src/utils/jsonEntryStream.js';
import { createHistoryRecorder, recordMtgjsonEntry, applyRetention, PRICE_TYPES } from '../src/db/priceHistory.js';
import { dayFromDate, toCents, todayDay } from '../shared/priceHistory.js';
import { fetchCardmarketPrices, importCardmarketSealed } from './import-sealed.js';
import { getSettings } from '../src/services/settingsService.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = process.env.DATABASE_PATH || path.join(__dirname, '../data/deck-lotus.db');
const URLS = {
  backfill: process.env.MTGJSON_ALL_PRICES_URL || 'https://mtgjson.com/api/v5/AllPrices.json.gz',
  today: process.env.MTGJSON_TODAY_PRICES_URL || 'https://mtgjson.com/api/v5/AllPricesToday.json.gz',
};
const STALL_MS = 60_000;
const BATCH = 500; // printings per write transaction, so the server's own writes never wait long
const CURRENT_PROVIDERS = ['tcgplayer', 'cardmarket', 'cardkingdom', 'manapool'];

const mode = process.argv[2] === 'today' ? 'today' : 'backfill';
const report = (message) => {
  if (process.connected) process.send(message);
};

/** GET a URL as a stream, following redirects. Resolves with the response once headers arrive. */
function get(url, redirects = 5) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, { headers: { 'User-Agent': 'DeckLotus/1.0' } }, (response) => {
      if ([301, 302, 303, 307, 308].includes(response.statusCode) && redirects > 0) {
        response.resume();
        resolve(get(new URL(response.headers.location, url).toString(), redirects - 1));
        return;
      }
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error(`MTGJSON answered ${response.statusCode} for ${new URL(url).pathname}`));
        return;
      }
      resolve(response);
    });
    request.on('error', reject);
    request.setTimeout(STALL_MS, () => request.destroy(new Error('Download stalled: no data from MTGJSON for 60 seconds')));
  });
}

async function main() {
  const db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 15000');
  db.pragma('synchronous = NORMAL');

  const settings = getSettings().priceHistory || {};
  const scope = settings.scope === 'tracked' ? 'tracked' : 'all';
  const printingUuids = new Set(db.prepare('SELECT uuid FROM printings').pluck().all());
  const recorder = createHistoryRecorder(db, { source: mode, scope });

  // The daily capture also refreshes current prices, so the price shown matches the chart's last point
  const upsertPrice = db.prepare(`
    INSERT INTO prices (printing_uuid, provider, price_type, price, updated_at)
    VALUES (?, ?, ?, ?, datetime('now'))
    ON CONFLICT(printing_uuid, provider, price_type) DO UPDATE SET price = excluded.price, updated_at = excluded.updated_at
  `);
  const writeCurrent = (uuid, entry) => {
    for (const provider of CURRENT_PROVIDERS) {
      const retail = entry.paper?.[provider]?.retail;
      if (!retail) continue;
      for (const finish of PRICE_TYPES) {
        const byDate = retail[finish];
        if (!byDate) continue;
        const latest = Object.keys(byDate).sort().pop();
        if (latest && byDate[latest] > 0) upsertPrice.run(uuid, provider, finish, byDate[latest]);
      }
    }
  };

  let batch = [];
  let printings = 0;
  const flush = db.transaction((entries) => {
    for (const [uuid, entry] of entries) {
      recordMtgjsonEntry(recorder, uuid, entry, { dayFromDate, toCents });
      if (mode === 'today') writeCurrent(uuid, entry);
    }
  });
  const splitter = createEntrySplitter('data', (uuid, entry) => {
    if (!printingUuids.has(uuid)) return;
    batch.push([uuid, entry]);
    printings++;
    if (batch.length >= BATCH) {
      flush(batch);
      batch = [];
    }
  });

  report({ type: 'step', id: 'download' });
  const response = await get(URLS[mode]);
  const total = Number(response.headers['content-length']) || null;
  let received = 0;
  let lastReport = 0;
  response.on('data', (chunk) => {
    received += chunk.length;
    if (Date.now() - lastReport > 500) {
      lastReport = Date.now();
      report({ type: 'progress', done: received, total, unit: 'bytes', detail: `${printings.toLocaleString()} printings read` });
    }
  });
  const text = response.pipe(createGunzip());
  text.setEncoding('utf8');
  for await (const chunk of text) splitter.write(chunk);
  splitter.end();
  if (batch.length) flush(batch);
  const result = recorder.finish();

  // Cardmarket's sealed prices are a file of their own; Card Kingdom's come with the card data sync
  if (mode === 'today') {
    const prices = await fetchCardmarketPrices();
    if (prices) db.transaction(() => importCardmarketSealed(db, prices))();
  }

  report({ type: 'step', id: 'tidy' });
  const retentionDays = Number.isInteger(settings.retentionDays) ? settings.retentionDays : 730;
  const trimmed = applyRetention(db, retentionDays, todayDay());
  db.exec('ANALYZE price_series; ANALYZE price_points;');
  db.pragma('wal_checkpoint(TRUNCATE)');
  db.close();

  const summary = { mode, printings, series: result.series, points: result.points, days: result.days, trimmedPoints: trimmed.points };
  console.log(`✓ Price history ${mode}: ${JSON.stringify(summary)}`);
  report({ type: 'summary', summary });
  if (process.connected) process.send({ type: 'done' }, () => process.exit(0));
}

if (process.connected) process.on('disconnect', () => process.exit(1));

main().catch((error) => {
  console.error('Price history capture failed:', error.message);
  if (process.connected) process.send({ type: 'error', message: error.message }, () => process.exit(1));
  else process.exit(1);
});
