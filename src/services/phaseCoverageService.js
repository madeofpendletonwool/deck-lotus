/**
 * Which cards Phase's engine supports, kept in SQLite for the "Can I play this in Phase?" check.
 *
 * Source, checked December 2026: https://data.phase-rs.dev/coverage-data.json. No key, no stated
 * limit, 69 MB of JSON (6 MB gzipped), an ETag that answers 304, republished on every Phase
 * release and main build. It's read as a stream and only names and gaps are kept, about 2 MB.
 * One conditional request a day, and only when Phase is configured. Nothing is sent about you.
 *
 * The report belongs to one version of Phase's card data, named by `card_data_hash`. A self-hosted
 * Phase serves the hash of its own at /card-data.provenance.json, so when PHASE_URL can be reached
 * from here we can say whether the two match.
 */
import db from '../db/connection.js';
import { isCubeFormat } from '../../shared/formats.js';
import { checkDeck, compactGaps, faceKey } from '../../shared/phaseCoverage.js';
import { createEntrySplitter } from '../utils/jsonEntryStream.js';
import { phaseConfig } from '../utils/phaseConfig.js';
import { isDatabaseLocked } from './syncService.js';

const HEADERS = { 'User-Agent': 'DeckLotus/1.0' };
const STALL_MS = 60 * 1000;
const CHECK_EVERY_MS = 24 * 60 * 60 * 1000;
const TICK_MS = 60 * 60 * 1000;
const MIN_CARDS = 1000; // Fewer means the report changed shape; keep what we have

let running = null;
let lastError = null; // of an attempt that couldn't be saved

const state = () => db.get(`SELECT * FROM phase_coverage_state WHERE id = 1`) || {};
const toMs = (sqlTime) => (sqlTime ? Date.parse(`${String(sqlTime).replace(' ', 'T')}Z`) : 0);
const iso = (sqlTime) => (sqlTime ? new Date(toMs(sqlTime)).toISOString() : null);
const sqlTime = (value) => {
  const date = new Date(value ?? NaN);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 19).replace('T', ' ');
};

function saveState(fields) {
  const keys = Object.keys(fields);
  db.run(
    `INSERT INTO phase_coverage_state (id, ${keys.join(', ')}) VALUES (1, ${keys.map(() => '?').join(', ')})
     ON CONFLICT(id) DO UPDATE SET ${keys.map((k) => `${k} = excluded.${k}`).join(', ')}`,
    Object.values(fields)
  );
}

/** Stream the report into [name, gaps JSON or null] rows. */
async function download(url, etag) {
  const abort = new AbortController();
  let timer;
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => abort.abort(new Error('No answer for 60 seconds')), STALL_MS);
  };
  alive();
  try {
    const response = await fetch(url, { headers: { ...HEADERS, ...(etag ? { 'If-None-Match': etag } : {}) }, signal: abort.signal });
    if (response.status === 304) return null;
    if (!response.ok) throw new Error(`The card support data answered ${response.status}`);

    const faces = new Map();
    const splitter = createEntrySplitter('cards', (index, card) => {
      const key = faceKey(card?.card_name);
      if (!key) return;
      const gaps = compactGaps(card);
      // Some names appear twice (Fire is on two cards); one that works is enough
      if (!faces.has(key) || !gaps) faces.set(key, gaps && JSON.stringify(gaps));
    });
    // The hash sits after the cards, at the very end
    let tail = '';
    const decoder = new TextDecoder();
    for await (const bytes of response.body) {
      alive();
      const chunk = decoder.decode(bytes, { stream: true });
      splitter.write(chunk);
      tail = (tail + chunk).slice(-4096);
    }
    splitter.end();
    if (faces.size < MIN_CARDS) throw new Error('The card support data has a shape Deck Lotus doesn’t know');
    return {
      faces,
      etag: response.headers.get('etag'),
      publishedAt: sqlTime(response.headers.get('last-modified')),
      hash: /"card_data_hash"\s*:\s*"([0-9a-f]+)"/.exec(tail)?.[1] ?? null,
    };
  } finally {
    clearTimeout(timer);
  }
}

/** The hash of the card data the configured Phase serves, or null when it can't be read from here. */
async function installedHash(phaseUrl) {
  try {
    const response = await fetch(`${phaseUrl}/card-data.provenance.json`, { headers: HEADERS, signal: AbortSignal.timeout(5000) });
    const hash = response.ok ? (await response.json())?.card_data_sha256 : null;
    return typeof hash === 'string' ? hash.slice(0, 16) : null;
  } catch {
    return null;
  }
}

const store = db.db.transaction((report) => {
  db.run(`DELETE FROM phase_coverage`);
  const insert = db.prepare(`INSERT INTO phase_coverage (name, gaps) VALUES (?, ?)`);
  let supported = 0;
  for (const [name, gaps] of report.faces) {
    insert.run(name, gaps);
    if (!gaps) supported++;
  }
  saveState({
    etag: report.etag, published_at: report.publishedAt, card_data_hash: report.hash, total: report.faces.size, supported,
  });
});

async function check() {
  const { url, coverageUrl } = phaseConfig();
  const before = state();
  try {
    const [report, installed] = await Promise.all([
      download(coverageUrl, before.total ? before.etag : null),
      installedHash(url),
    ]);
    if (isDatabaseLocked()) throw new Error('Card data is updating. This runs again within the hour.');
    if (report) store(report);
    saveState({ installed_hash: installed, checked_at: sqlTime(Date.now()), error: null });
    lastError = null;
    if (report) console.log(`✓ Phase card support updated (${report.faces.size} card faces)`);
  } catch (error) {
    lastError = error.cause?.code ? `${error.message} (${error.cause.code})` : error.message;
    console.warn(`Phase card support not updated: ${lastError}`);
    // A failed check keeps the data there is
    if (!isDatabaseLocked()) saveState({ error: lastError });
  }
}

/** Look for newer data now. Never throws: the outcome is in the status. */
export async function refreshCoverage() {
  if (phaseConfig().enabled) {
    running ??= check().finally(() => {
      running = null;
    });
    await running;
  }
  return coverageStatus();
}

export function coverageStatus() {
  const s = state();
  const known = s.card_data_hash && s.installed_hash;
  return {
    ready: !!s.total,
    updating: !!running,
    total: s.total ?? 0,
    supported: s.supported ?? 0,
    published_at: iso(s.published_at),
    checked_at: iso(s.checked_at),
    error: lastError ?? s.error ?? null,
    // Whether your Phase has the same card data: 'same', 'different' or 'unknown'
    installed: !known ? 'unknown' : s.card_data_hash === s.installed_hash ? 'same' : 'different',
  };
}

/** Check for new data daily, and hourly after a failure. Does nothing without Phase. */
export function setupPhaseCoverage() {
  if (!phaseConfig().enabled) return;
  const tick = () => {
    const s = state();
    if (!s.total || s.error || Date.now() - toMs(s.checked_at) >= CHECK_EVERY_MS) refreshCoverage();
  };
  setTimeout(tick, 5000).unref();
  setInterval(tick, TICK_MS).unref();
}

// ==== Decks ======================================================================================

function makeLookup() {
  const find = db.prepare(`SELECT gaps FROM phase_coverage WHERE name = ?`);
  const seen = new Map();
  return (key) => {
    if (!seen.has(key)) {
      const row = find.get(key);
      seen.set(key, row ? row.gaps && JSON.parse(row.gaps) : undefined);
    }
    return seen.get(key);
  };
}

const DECK_CARDS_SQL = `
  SELECT dc.deck_id, d.format, c.name,
         COALESCE(dc.board_type, CASE WHEN dc.is_sideboard = 1 THEN 'sideboard' ELSE 'mainboard' END) AS board_type
  FROM deck_cards dc
  JOIN decks d ON d.id = dc.deck_id
  JOIN printings p ON p.id = dc.printing_id
  JOIN cards c ON c.id = p.card_id
  WHERE d.user_id = ?`;

/** Per deck, how many different cards Phase doesn't fully support. Cubes are left out. */
export function coverageForDecks(userId) {
  const status = coverageStatus();
  if (!status.ready) return { status, decks: {} };
  const decks = new Map();
  for (const row of db.all(DECK_CARDS_SQL, [userId])) {
    if (isCubeFormat(row.format)) continue;
    if (!decks.has(row.deck_id)) decks.set(row.deck_id, []);
    decks.get(row.deck_id).push(row);
  }
  const lookup = makeLookup();
  return {
    status,
    decks: Object.fromEntries([...decks].map(([id, cards]) => {
      const { total, supported } = checkDeck(cards, lookup);
      return [id, { total, unsupported: total - supported }];
    })),
  };
}

/** One deck's check with the cards and reasons. `check` is null for cubes and before any data. */
export function coverageForDeck(deckId, userId) {
  const deck = db.get(`SELECT id, format FROM decks WHERE id = ? AND user_id = ?`, [deckId, userId]);
  if (!deck) throw Object.assign(new Error('Deck not found'), { statusCode: 404 });
  const status = coverageStatus();
  if (!status.ready || isCubeFormat(deck.format)) return { status, check: null };
  return { status, check: checkDeck(db.all(`${DECK_CARDS_SQL} AND d.id = ?`, [userId, deck.id]), makeLookup()) };
}
