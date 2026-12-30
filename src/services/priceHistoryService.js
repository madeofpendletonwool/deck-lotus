/**
 * Price history: capture jobs, the queries behind the charts, value snapshots and move watches.
 *
 * Capture runs in a child process (scripts/price-history.js) like the card sync, so a 90-day
 * backfill (about 40 seconds of parsing 1.3 GB of JSON) never stalls the server. The data model
 * is described in shared/priceHistory.js; the writer is src/db/priceHistory.js.
 */
import { currentPriceSource, withPriceSource } from '../utils/priceSource.js';
import { DEFAULT_PRICE_SOURCE, PRICE_SOURCES, isValidPriceSource } from '../../shared/priceSources.js';
import { fork } from 'child_process';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import cron from 'node-cron';
import { getDb } from '../db/connection.js';
import { BOARD_SQL } from '../db/ownership.js';
import { ownedPriceSql, getDeckPrice } from './pricingService.js';
import { getSettings, updateSettings } from './settingsService.js';
import { isSyncRunning, onSyncFinished } from './syncService.js';
import { sendPriceMoveAlert } from './notificationService.js';
import { emit } from './eventBus.js';
import { createSyncRun, applySyncMessage, finishSyncRun, syncPercent } from '../utils/syncProgress.js';
import {
  PROVIDER_CODES, PROVIDER_NAMES, FINISH_NAMES, todayDay, densify, pickSeries, cheapestDaily, sumDaily, buySignal,
  evaluateMoveRule, topMovers, reprintRisk, changeOver, dateFromDay,
} from '../../shared/priceHistory.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = join(__dirname, '../../scripts/price-history.js');
const DATA_DIR = process.env.DATA_PATH || join(__dirname, '../../data');
const JOBS_FILE = join(DATA_DIR, 'price-history-jobs.json');
const MAX_PARAMS = 900;
const DEFAULT_RETENTION_DAYS = 730;
const VALUE_GRACE_DAYS = 7;

const JOB_STEPS = {
  backfill: [
    { id: 'download', label: 'Downloading and reading 90 days of prices', expectedMs: 60_000 },
    { id: 'tidy', label: 'Tidying up', expectedMs: 3_000 },
  ],
  today: [
    { id: 'download', label: "Downloading and reading today's prices", expectedMs: 12_000 },
    { id: 'tidy', label: 'Tidying up', expectedMs: 3_000 },
  ],
};

// ---------------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------------

export function historySettings() {
  const s = getSettings().priceHistory || {};
  return {
    scope: s.scope === 'tracked' ? 'tracked' : 'all',
    retentionDays: Number.isInteger(s.retentionDays) ? s.retentionDays : DEFAULT_RETENTION_DAYS,
    dailyCapture: s.dailyCapture !== false,
    backfilledAt: s.backfilledAt || null,
  };
}

// ---------------------------------------------------------------------------------------------
// Capture jobs
// ---------------------------------------------------------------------------------------------

let currentJob = null;
let lastJobs = readJobs();

function readJobs() {
  try {
    return JSON.parse(fs.readFileSync(JOBS_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function saveJobs() {
  try {
    fs.writeFileSync(JOBS_FILE, JSON.stringify(lastJobs), 'utf8');
  } catch (error) {
    console.error('Could not save price history job result:', error.message);
  }
}

const withLive = (run) => (run ? { ...run, percent: syncPercent(run), elapsedMs: (run.finishedAt ?? Date.now()) - run.startedAt } : null);

/** Start a capture: 'backfill' (90 days) or 'today'. Returns at once; poll getHistoryStatus. */
export function startCapture(mode) {
  if (!JOB_STEPS[mode]) throw new Error('Unknown capture');
  if (currentJob) throw new Error('A price history capture is already running');
  if (isSyncRunning()) throw new Error('Card data is refreshing. Try again when it finishes.');

  const run = { ...createSyncRun(Date.now(), JOB_STEPS[mode]), mode };
  currentJob = run;
  const child = fork(SCRIPT_PATH, [mode], { env: process.env });
  let finished = false;
  const finish = (outcome) => {
    if (finished) return;
    finished = true;
    finishSyncRun(run, outcome);
    lastJobs[mode] = run;
    currentJob = null;
    saveJobs();
    console.log(outcome.succeeded ? `✓ Price history ${mode} finished` : `✗ Price history ${mode} failed: ${run.error}`);
    if (outcome.succeeded) {
      if (mode === 'backfill') updateSettings({ priceHistory: { backfilledAt: new Date().toISOString() } });
      afterCapture().catch((error) => console.error('After-capture tasks failed:', error.message));
    }
  };
  child.on('message', (message) => applySyncMessage(run, message));
  child.on('error', (error) => finish({ succeeded: false, error: error.message }));
  child.on('exit', (code, signal) => finish(code === 0
    ? { succeeded: true }
    : { succeeded: false, error: `The capture stopped unexpectedly (${signal ?? `exit code ${code}`})` }));
  return getHistoryStatus();
}

/** Value snapshots and move watches, after any new prices arrive. */
export async function afterCapture() {
  writeAllSnapshots();
  await evaluateMoveWatches();
}

export function setupPriceHistory() {
  onSyncFinished((run) => {
    if (run.status === 'succeeded') return afterCapture();
  });
  // MTGJSON publishes the day's prices around 06:15 UTC
  const schedule = process.env.PRICE_HISTORY_SCHEDULE || '30 7 * * *';
  cron.schedule(schedule, () => {
    if (!historySettings().dailyCapture) return;
    try {
      startCapture('today');
    } catch (error) {
      console.log(`Skipping daily price capture: ${error.message}`);
    }
  }, { timezone: 'UTC' });
  console.log(`✓ Daily price history capture scheduled (${schedule} UTC)`);
}

// ---------------------------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------------------------

/** The days we have, from the capture log. Cardmarket's start later on servers from before it was recorded. */
export function coverage() {
  const { currency } = currentPriceSource();
  const from = currency === 'USD' ? 0 : firstEuroDay();
  if (from == null) return { firstDay: null, lastDay: null, days: 0 };
  const row = getDb().prepare(`SELECT MIN(day) AS first, MAX(day) AS last, COUNT(*) AS days FROM price_history_days WHERE day >= ?`).get(from);
  return { firstDay: row.first ?? null, lastDay: row.last ?? null, days: row.days || 0 };
}

let euroStart = null; // { key, day }; finding it reads every series, so once per capture

function firstEuroDay() {
  const db = getDb();
  const key = db.prepare(`SELECT MAX(captured_at) || '/' || COUNT(*) AS k FROM price_history_days`).get().k;
  if (euroStart?.key !== key) {
    euroStart = { key, day: db.prepare(`SELECT MIN(first_day) AS d FROM price_series WHERE provider = ${PROVIDER_CODES.cardmarket}`).get().d };
  }
  return euroStart.day;
}

/** Somebody uses Cardmarket, but its history is short: this server took its 90 days before it was recorded. */
function missingEuroHistory() {
  if (!getDb().prepare(`SELECT 1 FROM users WHERE price_source = 'cardmarket' LIMIT 1`).get()) return false;
  const first = firstEuroDay();
  return first == null || first > todayDay() - 30;
}

/** Row count from ANALYZE's statistics when present, since COUNT(*) walks millions of rows. */
function approxRows(table) {
  const db = getDb();
  try {
    const stat = db.prepare(`SELECT stat FROM sqlite_stat1 WHERE tbl = ? LIMIT 1`).get(table);
    if (stat) return Number(String(stat.stat).split(' ')[0]);
  } catch {
    // No sqlite_stat1 yet
  }
  return db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
}

export function getHistoryStatus() {
  const cover = withPriceSource(DEFAULT_PRICE_SOURCE, coverage);
  const settings = historySettings();
  let sizeBytes = null;
  try {
    const db = getDb();
    const pages = db.prepare(`SELECT SUM(pgsize) AS bytes FROM dbstat WHERE name IN ('price_points', 'price_series', 'sqlite_autoindex_price_series_1')`).get();
    sizeBytes = pages?.bytes ?? null;
  } catch {
    // dbstat isn't compiled into every SQLite build
  }
  return {
    running: currentJob ? withLive(currentJob) : null,
    last: { backfill: withLive(lastJobs.backfill) || null, today: withLive(lastJobs.today) || null },
    coverage: { ...cover, firstDate: cover.firstDay != null ? dateFromDay(cover.firstDay) : null, lastDate: cover.lastDay != null ? dateFromDay(cover.lastDay) : null },
    series: approxRows('price_series'),
    points: approxRows('price_points'),
    sizeBytes,
    settings,
    // Offer the backfill until it has run once, as long as there's less than a month of history
    offerEuroBackfill: missingEuroHistory(),
    offerBackfill: !settings.backfilledAt && !lastJobs.backfill?.status?.startsWith('succ') && cover.days < 30,
  };
}

// ---------------------------------------------------------------------------------------------
// Reading series
// ---------------------------------------------------------------------------------------------

function inChunks(list, fn) {
  const out = [];
  for (let i = 0; i < list.length; i += MAX_PARAMS) out.push(...fn(list.slice(i, i + MAX_PARAMS)));
  return out;
}
const marks = (list) => list.map(() => '?').join(',');

/** Series for printings: Map uuid -> [{ id, provider, finish, firstDay, lastDay, lastCents }]. */
export function seriesFor(uuids) {
  const db = getDb();
  const map = new Map();
  const rows = inChunks([...new Set(uuids)], (chunk) => db.prepare(
    `SELECT id, printing_uuid, provider, finish, first_day, last_day, last_cents FROM price_series WHERE printing_uuid IN (${marks(chunk)})`
  ).all(...chunk));
  for (const r of rows) {
    if (!map.has(r.printing_uuid)) map.set(r.printing_uuid, []);
    map.get(r.printing_uuid).push({
      id: r.id, provider: PROVIDER_NAMES[r.provider], finish: FINISH_NAMES[r.finish],
      firstDay: r.first_day, lastDay: r.last_day, lastCents: r.last_cents,
    });
  }
  return map;
}

/**
 * Points for series from `fromDay` on, plus the last point before it so the first day has a value.
 * Map series id -> [[day, cents], ...] sorted.
 */
export function pointsFor(seriesIds, fromDay = -Infinity) {
  const db = getDb();
  const map = new Map();
  const from = Number.isFinite(fromDay) ? fromDay : -1e9;
  const rows = inChunks([...new Set(seriesIds)], (chunk) => db.prepare(`
    SELECT series_id, day, cents FROM price_points WHERE series_id IN (${marks(chunk)}) AND day >= ?
    UNION ALL
    SELECT series_id, MAX(day) AS day, cents FROM price_points WHERE series_id IN (${marks(chunk)}) AND day < ? GROUP BY series_id
  `).raw().all(...chunk, from, ...chunk, from));
  for (const [id, day, cents] of rows) {
    if (!map.has(id)) map.set(id, []);
    map.get(id).push([day, cents]);
  }
  for (const points of map.values()) points.sort((a, b) => a[0] - b[0]);
  return map;
}

/** The window charts end on: the last captured day (today, once today's prices are in). */
function windowEnd() {
  return coverage().lastDay ?? todayDay();
}

/**
 * Daily values for holdings [{ uuid, finish, ... }] over [from, to]: each gets `daily` from the
 * series that prices it (pickSeries), or all nulls when there's none.
 */
function attachDaily(holdings, from, to) {
  const series = seriesFor(holdings.map((h) => h.uuid));
  // Prefer series still being priced at the end of the window: a store that stopped listing a
  // printing would otherwise value it at nothing, where current prices fall back to another store
  const { providers } = currentPriceSource();
  const picked = holdings.map((h) => {
    const all = series.get(h.uuid) || [];
    const alive = all.filter((s) => s.lastDay >= to - VALUE_GRACE_DAYS);
    return pickSeries(alive.length ? alive : all, h.finish || 'normal', providers);
  });
  const points = pointsFor(picked.filter(Boolean).map((s) => s.id), from);
  holdings.forEach((h, i) => {
    const s = picked[i];
    // A price missing for a day or two (MTGJSON skips some) keeps its last value for a week,
    // so totals don't dip on gaps
    h.daily = s ? densify(points.get(s.id) || [], from, to, s.lastDay + VALUE_GRACE_DAYS) : new Array(to - from + 1).fill(null);
  });
  return holdings;
}

const toLine = (values, from) => values.map((cents, i) => [from + i, cents]);

// Printings that can be bought and played: no digital, gold or silver borders, or memorabilia
export const BUYABLE_SQL = `COALESCE(s.is_online_only, 0) = 0 AND COALESCE(p.border_color, '') NOT IN ('gold', 'silver') AND COALESCE(s.type, '') != 'memorabilia'`;

/** Per card, the cheapest buyable copy's price per day over [from, to]. Map card_id -> daily. */
export function cheapestByCard(cardIds, from, to) {
  const db = getDb();
  const rows = inChunks([...new Set(cardIds)], (chunk) => db.prepare(`
    SELECT p.card_id, p.uuid FROM printings p LEFT JOIN sets s ON s.code = p.set_code
    WHERE p.card_id IN (${marks(chunk)}) AND ${BUYABLE_SQL}
  `).all(...chunk));
  attachDaily(rows, from, to);
  const byCard = new Map();
  for (const r of rows) {
    if (!byCard.has(r.card_id)) byCard.set(r.card_id, []);
    byCard.get(r.card_id).push(r.daily);
  }
  const out = new Map();
  for (const [cardId, arrays] of byCard) out.set(cardId, cheapestDaily(arrays));
  return out;
}

// ---------------------------------------------------------------------------------------------
// Card detail
// ---------------------------------------------------------------------------------------------

/** Every printing's series in the price source's currency, the cheapest-copy line, and reprint risk. */
export function getCardHistory(cardId) {
  const db = getDb();
  const card = db.prepare(`SELECT id, name, is_reserved FROM cards WHERE id = ?`).get(cardId);
  if (!card) return null;
  const printings = db.prepare(`
    SELECT p.id AS printing_id, p.uuid, p.set_code, p.collector_number, s.name AS set_name, s.release_date,
           COALESCE(s.is_online_only, 0) AS online, COALESCE(s.type, '') AS set_type, p.border_color
    FROM printings p LEFT JOIN sets s ON s.code = p.set_code
    WHERE p.card_id = ?
  `).all(cardId);
  const { providers, currency } = currentPriceSource();
  const sameCurrency = new Set(PRICE_SOURCES.filter((s) => s.currency === currency).flatMap((s) => s.providers));
  const series = seriesFor(printings.map((p) => p.uuid));
  for (const [uuid, list] of series) series.set(uuid, list.filter((s) => sameCurrency.has(s.provider)));
  const allSeries = [...series.values()].flat();
  const points = pointsFor(allSeries.map((s) => s.id));
  const end = windowEnd();
  const from = end - 89;

  const out = printings.map((p) => ({
    printing_id: p.printing_id,
    uuid: p.uuid,
    set_code: p.set_code,
    set_name: p.set_name,
    collector_number: p.collector_number,
    release_date: p.release_date,
    series: (series.get(p.uuid) || []).map((s) => ({
      provider: s.provider, finish: s.finish, lastDay: s.lastDay, points: points.get(s.id) || [],
    })),
  }));

  const buyable = printings.filter((p) => !p.online && !['gold', 'silver'].includes(p.border_color) && p.set_type !== 'memorabilia');
  const daily = cheapestDaily(buyable.map((p) => {
    const s = pickSeries(series.get(p.uuid) || [], 'normal', providers);
    return s ? densify(points.get(s.id) || [], from, end, s.lastDay) : [];
  }).filter((a) => a.length));

  const paper = printings.filter((p) => !p.online && p.release_date)
    .map((p) => ({ setName: p.set_name || p.set_code, releaseDate: p.release_date }));
  const risk = reprintRisk({ printings: paper, isReserved: !!card.is_reserved, daily, today: todayDay(), currency });

  return { cardId: card.id, today: end, coverage: coverage(), printings: out, cheapest: { from, values: daily }, reprint: risk };
}

// ---------------------------------------------------------------------------------------------
// Collection and decks
// ---------------------------------------------------------------------------------------------

function collectionHoldings(userId) {
  return getDb().prepare(`
    SELECT op.printing_id, op.finish, SUM(op.quantity) AS quantity, p.uuid, p.set_code, p.collector_number, p.rarity, p.image_url,
           c.id AS card_id, c.name, c.colors, s.name AS set_name
    FROM owned_printings op
    JOIN printings p ON p.id = op.printing_id
    JOIN cards c ON c.id = p.card_id
    LEFT JOIN sets s ON s.code = p.set_code
    WHERE op.user_id = ? AND op.quantity > 0
    GROUP BY op.printing_id, op.finish
  `).all(userId);
}

const colorGroup = (colors) => {
  const list = String(colors || '').split(',').map((c) => c.trim()).filter(Boolean);
  if (list.length > 1) return 'Multicolor';
  return { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green' }[list[0]] || 'Colorless';
};

function breakdown(holdings, keyOf, last) {
  const groups = new Map();
  for (const h of holdings) {
    const key = keyOf(h);
    const g = groups.get(key) || { key, now: 0, then: 0, copies: 0 };
    const now = h.daily[last];
    const then = h.daily[last - 30];
    if (now != null) g.now += now * h.quantity;
    if (then != null) g.then += then * h.quantity;
    g.copies += h.quantity;
    groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) => b.now - a.now);
}

/**
 * The value page: actual value snapshots, today's collection at past prices, movers and
 * breakdowns. `days` is the chart window.
 */
export function getCollectionValue(userId, days = 365) {
  ensureTodaySnapshot(userId);
  const end = windowEnd();
  const from = end - Math.max(7, Math.min(days, 3650)) + 1;
  const holdings = attachDaily(collectionHoldings(userId), from, end);
  const length = end - from + 1;
  const total = sumDaily(holdings, length);
  const last = length - 1;

  const snapshots = getDb().prepare(`
    SELECT day, value_cents, nonfoil_cents, foil_cents, card_count FROM collection_value_snapshots
    WHERE user_id = ? AND source = ? AND day >= ? ORDER BY day
  `).all(userId, currentPriceSource().id, from);

  const movers = {};
  for (const window of [7, 30]) {
    const byCents = topMovers(holdings, window, { limit: 8 });
    const byPct = topMovers(holdings, window, { by: 'pct', limit: 8 });
    movers[window] = { cents: byCents, pct: byPct };
  }

  return {
    from,
    to: end,
    coverage: coverage(),
    historical: toLine(total.values, from),
    priced: total.priced[last] || 0,
    copies: holdings.reduce((n, h) => n + h.quantity, 0),
    snapshots,
    movers,
    bySet: breakdown(holdings, (h) => h.set_name || h.set_code, last).slice(0, 25),
    byColor: breakdown(holdings, (h) => colorGroup(h.colors), last),
    byRarity: breakdown(holdings, (h) => (h.rarity || 'other').toLowerCase(), last),
  };
}

/** Deck lists as holdings (maybeboard left out, like the deck's price total). */
function deckHoldings(userId, deckId = null) {
  return getDb().prepare(`
    SELECT dc.deck_id, dc.quantity, p.uuid, 'normal' AS finish
    FROM deck_cards dc
    JOIN decks d ON d.id = dc.deck_id
    JOIN printings p ON p.id = dc.printing_id
    WHERE d.user_id = ? AND ${BOARD_SQL} != 'maybeboard' ${deckId != null ? 'AND d.id = ?' : ''}
  `).all(...(deckId != null ? [userId, deckId] : [userId]));
}

/** Each deck's value over time, both ways. */
export function getDecksValue(userId, days = 365) {
  const db = getDb();
  const end = windowEnd();
  const from = end - Math.max(7, Math.min(days, 3650)) + 1;
  const length = end - from + 1;
  const decks = db.prepare(`SELECT id, name, format FROM decks WHERE user_id = ? ORDER BY updated_at DESC`).all(userId);
  const holdings = attachDaily(deckHoldings(userId), from, end);
  const byDeck = new Map();
  for (const h of holdings) {
    if (!byDeck.has(h.deck_id)) byDeck.set(h.deck_id, []);
    byDeck.get(h.deck_id).push(h);
  }
  const snaps = db.prepare(`
    SELECT s.deck_id, s.day, s.value_cents FROM deck_value_snapshots s JOIN decks d ON d.id = s.deck_id
    WHERE d.user_id = ? AND s.source = ? AND s.day >= ? ORDER BY s.day
  `).all(userId, currentPriceSource().id, from);
  return {
    from,
    to: end,
    decks: decks.map((d) => {
      const values = sumDaily(byDeck.get(d.id) || [], length).values;
      return {
        id: d.id,
        name: d.name,
        format: d.format,
        historical: toLine(values, from),
        change30: changeOver(values, 30),
        snapshots: snaps.filter((s) => s.deck_id === d.id).map((s) => [s.day, s.value_cents]),
      };
    }),
  };
}

/** The deck header's sparkline: this list at the last 90 days' prices. */
export function getDeckTrend(userId, deckId) {
  const db = getDb();
  if (!db.prepare(`SELECT 1 FROM decks WHERE id = ? AND user_id = ?`).get(deckId, userId)) return null;
  const end = windowEnd();
  const from = end - 89;
  const holdings = attachDaily(deckHoldings(userId, deckId), from, end);
  const values = sumDaily(holdings, 90).values;
  const known = holdings.length ? values : [];
  return { from, to: end, values: known, change30: changeOver(known, 30), change7: changeOver(known, 7) };
}

// ---------------------------------------------------------------------------------------------
// Snapshots
// ---------------------------------------------------------------------------------------------

/**
 * What a user's collection and each of their decks is worth today, at a price source's current prices.
 */
export function writeSnapshots(userId, day = todayDay(), source = DEFAULT_PRICE_SOURCE) {
  return withPriceSource(source, () => snapshotValues(userId, day));
}

function snapshotValues(userId, day) {
  const db = getDb();
  const source = currentPriceSource().id;
  const value = db.prepare(`
    SELECT
      COALESCE(SUM(op.quantity * COALESCE(${ownedPriceSql()}, 0)), 0) AS total,
      COALESCE(SUM(CASE WHEN op.finish = 'nonfoil' THEN op.quantity * COALESCE(${ownedPriceSql()}, 0) ELSE 0 END), 0) AS nonfoil,
      COALESCE(SUM(op.quantity), 0) AS copies
    FROM owned_printings op JOIN printings p ON p.id = op.printing_id
    WHERE op.user_id = ?
  `).get(userId);
  const cents = (dollars) => Math.round((dollars || 0) * 100);
  db.prepare(`
    INSERT INTO collection_value_snapshots (user_id, day, source, value_cents, nonfoil_cents, foil_cents, card_count)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, source, day) DO UPDATE SET value_cents = excluded.value_cents, nonfoil_cents = excluded.nonfoil_cents,
      foil_cents = excluded.foil_cents, card_count = excluded.card_count
  `).run(userId, day, source, cents(value.total), cents(value.nonfoil), cents(value.total) - cents(value.nonfoil), value.copies);

  const upsertDeck = db.prepare(`
    INSERT INTO deck_value_snapshots (deck_id, day, source, value_cents, card_count) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(deck_id, source, day) DO UPDATE SET value_cents = excluded.value_cents, card_count = excluded.card_count
  `);
  const countCards = db.prepare(`SELECT COALESCE(SUM(dc.quantity), 0) AS n FROM deck_cards dc WHERE dc.deck_id = ? AND ${BOARD_SQL} != 'maybeboard'`);
  for (const deck of db.prepare(`SELECT id FROM decks WHERE user_id = ?`).all(userId)) {
    upsertDeck.run(deck.id, day, source, cents(getDeckPrice(deck.id).total), countCards.get(deck.id).n);
  }
}

/** Everyone's snapshots: at US market prices, so that history has no gaps, and at the source they use. */
export function writeAllSnapshots() {
  const db = getDb();
  const day = todayDay();
  const users = db.prepare(`SELECT id, price_source FROM users`).all();
  // One user's data going wrong mustn't cost everyone else theirs
  for (const u of users) {
    try {
      const own = isValidPriceSource(u.price_source) ? u.price_source : DEFAULT_PRICE_SOURCE;
      db.transaction(() => {
        for (const source of new Set([DEFAULT_PRICE_SOURCE, own])) writeSnapshots(u.id, day, source);
      })();
    } catch (error) {
      console.error(`Value snapshot for user ${u.id} failed:`, error.message);
    }
  }
  return users.length;
}

function ensureTodaySnapshot(userId) {
  const db = getDb();
  const source = currentPriceSource().id;
  if (!db.prepare(`SELECT 1 FROM collection_value_snapshots WHERE user_id = ? AND source = ? AND day = ?`).get(userId, source, todayDay())) {
    try {
      db.transaction(() => writeSnapshots(userId, todayDay(), source))();
    } catch (error) {
      // A sync holding the write lock: the chart still works from history
      console.warn('Could not write value snapshot:', error.message);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Buy signals and movers
// ---------------------------------------------------------------------------------------------

/** Buy signals per card from its cheapest copy over the last 90 days. */
export function getBuySignals(cardIds) {
  const end = windowEnd();
  const from = end - 89;
  const out = {};
  for (const [cardId, daily] of cheapestByCard(cardIds, from, end)) {
    const signal = buySignal(daily);
    if (signal) out[cardId] = signal;
  }
  return out;
}

const moversCache = new Map();

/**
 * Biggest movers across the market: nonfoil prices of the source's first store (TCGplayer for the
 * US market, the most complete series), at least 1 dollar or euro at one end. Optionally only cards legal in a format, or in the user's decks.
 */
export function getMarketMovers({ window = 7, format = null, userId = null, mine = false, by = 'cents', limit = 25 } = {}) {
  const db = getDb();
  const end = windowEnd();
  const provider = PROVIDER_CODES[currentPriceSource().providers[0]];
  const key = `${window}:${end}:${provider}`;
  let candidates = moversCache.get(key);
  if (!candidates) {
    candidates = db.prepare(`
      SELECT s.printing_uuid AS uuid, s.last_cents AS now,
             (SELECT cents FROM price_points pp WHERE pp.series_id = s.id AND pp.day <= ? ORDER BY pp.day DESC LIMIT 1) AS prev
      FROM price_series s
      WHERE s.provider = ? AND s.finish = 0 AND s.last_day >= ? AND s.first_day <= ?
    `).all(end - window, provider, end - 1, end - window)
      .filter((r) => r.prev && r.now !== r.prev && Math.max(r.now, r.prev) >= 100)
      .map((r) => ({ ...r, cents: r.now - r.prev, pct: ((r.now - r.prev) / r.prev) * 100 }));
    if (moversCache.size >= 6) moversCache.clear(); // a few windows and stores for the current day
    moversCache.set(key, candidates);
  }

  let mineCards = null;
  if (mine && userId) {
    mineCards = new Set(db.prepare(`
      SELECT DISTINCT p.card_id FROM deck_cards dc JOIN decks d ON d.id = dc.deck_id JOIN printings p ON p.id = dc.printing_id WHERE d.user_id = ?
    `).pluck().all(userId));
  }
  const info = db.prepare(`
    SELECT p.id AS printing_id, p.set_code, p.collector_number, p.image_url, c.id AS card_id, c.name, c.legalities, s.name AS set_name
    FROM printings p JOIN cards c ON c.id = p.card_id LEFT JOIN sets s ON s.code = p.set_code WHERE p.uuid = ?
  `);
  const metric = by === 'pct' ? (r) => r.pct : (r) => r.cents;
  const pick = (list) => {
    const out = [];
    const seen = new Set();
    for (const r of list) {
      if (out.length >= limit) break;
      const card = info.get(r.uuid);
      if (!card) continue;
      if (mineCards && !mineCards.has(card.card_id)) continue;
      if (format) {
        let legal = null;
        try {
          legal = JSON.parse(card.legalities || '{}')[format];
        } catch {
          legal = null;
        }
        if (legal !== 'Legal' && legal !== 'Restricted') continue;
      }
      const dedupe = `${card.set_code}|${card.collector_number}`; // faces of one card share a printing
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
      const { legalities, ...rest } = card;
      out.push({ ...rest, from: r.prev, to: r.now, cents: r.cents, pct: r.pct });
    }
    return out;
  };
  const sorted = [...candidates].sort((a, b) => metric(b) - metric(a));
  return {
    from: end - window,
    to: end,
    gainers: pick(sorted.filter((r) => r.cents > 0)),
    losers: pick(sorted.filter((r) => r.cents < 0).reverse()),
  };
}

// ---------------------------------------------------------------------------------------------
// Move watches
// ---------------------------------------------------------------------------------------------

/** Check every active percent-move and new-low watch against price history. */
export async function evaluateMoveWatches() {
  const db = getDb();
  const watches = db.prepare(`
    SELECT w.*, (SELECT id FROM cards WHERE name = w.card_name LIMIT 1) AS resolved_card_id
    FROM price_watches w
    WHERE w.is_active = 1 AND w.rule_type IN ('pct', 'new_low')
      AND (w.expires_at IS NULL OR w.expires_at > datetime('now'))
  `).all();
  const results = watches.map((w) => withPriceSource(w.currency === 'EUR' ? 'cardmarket' : DEFAULT_PRICE_SOURCE, () => evaluateMoveWatch(w))).filter(Boolean);
  if (watches.length) console.log(`✓ Checked ${results.length} price move watch(es), ${results.filter((r) => r.hit).length} hit`);
  return results;
}

function evaluateMoveWatch(watch) {
  const db = getDb();
  const end = windowEnd();
  const window = watch.window_days || 7;
  const from = end - window;
  let daily = null;
  if (watch.scryfall_id) {
    const rows = db.prepare(`SELECT uuid FROM printings WHERE scryfall_id = ?`).all(watch.scryfall_id).map((r) => ({ uuid: r.uuid, finish: 'normal' }));
    if (rows.length) daily = cheapestDaily(attachDaily(rows, from, end).map((r) => r.daily));
  }
  if (!daily && watch.resolved_card_id) daily = cheapestByCard([watch.resolved_card_id], from, end).get(watch.resolved_card_id);
  const rule = { type: watch.rule_type, pct: watch.pct_change, windowDays: window };
  const result = daily ? evaluateMoveRule(rule, daily) : null;
  if (!result) return null;

  db.prepare(`INSERT INTO price_check_log (watch_id, found_price, notified) VALUES (?, ?, ?)`).run(watch.id, result.latest / 100, result.hit ? 1 : 0);
  db.prepare(`UPDATE price_watches SET last_checked = datetime('now'), last_price = ? WHERE id = ?`).run(result.latest / 100, watch.id);
  const hoursSince = watch.last_notified ? (Date.now() - new Date(`${watch.last_notified}Z`).getTime()) / 3_600_000 : Infinity;
  if (result.hit && hoursSince > 24) {
    emit(watch.user_id, 'price.pct_move', {
      watch_id: watch.id,
      card_name: watch.card_name,
      from_price: result.reference != null ? result.reference / 100 : null,
      to_price: result.latest / 100,
      pct: result.pct != null ? Math.round(result.pct * 10) / 10 : null,
      rule: rule.type,
      window_days: rule.windowDays,
      currency: watch.currency || 'USD',
    }, { fallback: () => sendPriceMoveAlert({ cardName: watch.card_name, rule, result, currency: watch.currency }) });
    db.prepare(`UPDATE price_watches SET last_notified = datetime('now') WHERE id = ?`).run(watch.id);
  }
  return { id: watch.id, cardName: watch.card_name, ...result };
}

