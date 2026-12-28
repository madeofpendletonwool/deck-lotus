/**
 * Official Commander precon catalog and decklist loader backed by MTGJSON v5:
 *   - https://mtgjson.com/api/v5/DeckList.json
 *   - https://mtgjson.com/api/v5/decks/<fileName>.json
 *
 * The catalog is cached in memory for 6 hours (and served stale if MTGJSON is temporarily
 * unreachable). Set names are enriched from Deck Lotus's local `sets` table when available,
 * falling back to the set code. Individual decks are cached for 30 minutes so a preview
 * followed by an import only downloads the deck once.
 */
import db from '../db/connection.js';
import { boardCounts } from '../utils/deckSources.js';
import {
  MTGJSON_DECK_LIST_URL,
  MTGJSON_DECKS_PAGE_URL,
  parseMtgjsonDeckList,
  mtgjsonDeckUrl,
  mtgjsonDeckToDeck,
  formatDeckAsText,
} from '../utils/precons.js';

const USER_AGENT = 'DeckLotus/1.0';
const TIMEOUT_MS = 15_000;
const CATALOG_CACHE_MS = 6 * 60 * 60 * 1000;
const DECK_CACHE_MS = 30 * 60 * 1000;

let catalogCache = null; // { at, precons, sets, byFile }
let catalogInFlight = null;
const deckCache = new Map(); // file -> { at, deck }

const fail = (message, statusCode = 400, code = undefined) => Object.assign(new Error(message), { statusCode, code });

async function fetchWithTimeout(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      redirect: 'follow',
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

function loadLocalSetNames() {
  try {
    const rows = db.all('SELECT code, name FROM sets');
    return new Map(rows.map((r) => [String(r.code || '').toUpperCase(), r.name]));
  } catch {
    return null;
  }
}

async function loadCatalogFromMtgjson() {
  let res;
  try {
    res = await fetchWithTimeout(MTGJSON_DECK_LIST_URL);
  } catch (err) {
    throw fail(
      `Couldn't reach MTGJSON to load Commander precons (${err.name === 'AbortError' ? 'timed out' : err.message}).`,
      502,
      'unreachable',
    );
  }

  if (!res.ok) {
    throw fail(`MTGJSON answered HTTP ${res.status} while loading Commander precons.`, 502, 'http_error');
  }

  let data;
  try {
    data = await res.json();
  } catch {
    throw fail('MTGJSON returned an unexpected response for Commander precons.', 502, 'bad_response');
  }

  const { precons, sets } = parseMtgjsonDeckList(data, loadLocalSetNames());
  const byFile = new Map(precons.map((p) => [p.file, p]));
  catalogCache = { at: Date.now(), precons, sets, byFile };
  return catalogCache;
}

/**
 * List all official Commander precons from MTGJSON.
 * Returns { precons, sets, source }.
 */
export async function listCommanderPrecons({ refresh = false } = {}) {
  if (!refresh && catalogCache && Date.now() - catalogCache.at < CATALOG_CACHE_MS) {
    return { precons: catalogCache.precons, sets: catalogCache.sets, source: MTGJSON_DECKS_PAGE_URL };
  }

  if (!catalogInFlight) {
    catalogInFlight = loadCatalogFromMtgjson().finally(() => {
      catalogInFlight = null;
    });
  }

  try {
    const fresh = await catalogInFlight;
    return { precons: fresh.precons, sets: fresh.sets, source: MTGJSON_DECKS_PAGE_URL };
  } catch (err) {
    if (catalogCache) {
      return { precons: catalogCache.precons, sets: catalogCache.sets, source: MTGJSON_DECKS_PAGE_URL };
    }
    throw err;
  }
}

/**
 * Fetch and parse one official Commander precon from MTGJSON by its catalog fileName.
 * Returns { source, file, name, code, set, releaseDate, url, format, cards, deckList, counts, warnings }.
 */
export async function fetchCommanderPrecon(fileName) {
  const requested = String(fileName || '').trim().replace(/\.json$/i, '');
  if (!requested) throw fail('Choose a Commander precon first', 400, 'missing_precon');

  if (!catalogCache || !catalogCache.byFile.has(requested)) {
    await listCommanderPrecons();
  }

  const entry = catalogCache?.byFile.get(requested);
  if (!entry) {
    throw fail('That Commander precon was not found in MTGJSON.', 404, 'not_found');
  }

  const cached = deckCache.get(entry.file);
  if (cached && Date.now() - cached.at < DECK_CACHE_MS) {
    return cached.deck;
  }

  const url = mtgjsonDeckUrl(entry.file);
  let res;
  try {
    res = await fetchWithTimeout(url);
  } catch (err) {
    throw fail(
      `Couldn't download "${entry.name}" from MTGJSON (${err.name === 'AbortError' ? 'timed out' : err.message}).`,
      502,
      'unreachable',
    );
  }

  if (res.status === 404) {
    throw fail(`Precon decklist "${entry.name}" was not found on MTGJSON.`, 404, 'not_found');
  }
  if (!res.ok) {
    throw fail(`MTGJSON answered HTTP ${res.status} while downloading "${entry.name}".`, 502, 'http_error');
  }

  let data;
  try {
    data = await res.json();
  } catch {
    throw fail(`Couldn't read the decklist JSON for "${entry.name}".`, 502, 'bad_response');
  }

  const parsed = mtgjsonDeckToDeck(data);
  if (!parsed.cards.length) {
    throw fail(`No cards found in precon "${entry.name}".`, 502, 'empty_deck');
  }

  const deck = {
    source: 'precon',
    file: entry.file,
    name: parsed.name || entry.name,
    code: entry.code || parsed.code,
    set: entry.set,
    releaseDate: parsed.releaseDate || entry.releaseDate,
    url,
    format: parsed.format || 'commander',
    cards: parsed.cards,
    deckList: formatDeckAsText(parsed.cards),
    counts: boardCounts(parsed.cards),
    warnings: [],
  };

  deckCache.set(entry.file, { at: Date.now(), deck });
  return deck;
}
