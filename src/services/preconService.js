/**
 * Commander precon catalog and decklist loader backed by
 * https://github.com/Westly/CommanderPrecons (precon_json/).
 *
 * The catalog listing from the GitHub Contents API is cached in memory for an hour (and served
 * stale if GitHub is temporarily unreachable or rate-limited). Individual deck JSONs are fetched
 * from raw.githubusercontent.com (which is CDN-served and doesn't consume GitHub API quota) and
 * cached for 30 minutes so a preview followed by an import only fetches once.
 */
import { moxfieldToDeck, boardCounts } from '../utils/deckSources.js';
import {
  PRECON_LIST_URL,
  PRECON_REPO_URL,
  parsePreconCatalog,
  preconRawUrl,
  preconHtmlUrl,
  formatDeckAsText,
} from '../utils/precons.js';

const USER_AGENT = 'DeckLotus/1.0';
const TIMEOUT_MS = 15_000;
const CATALOG_CACHE_MS = 60 * 60 * 1000;
const DECK_CACHE_MS = 30 * 60 * 1000;

let catalogCache = null; // { at, precons, sets, byFile }
let catalogInFlight = null;
const deckCache = new Map(); // file -> { at, deck }

const fail = (message, statusCode = 400, code = undefined) => Object.assign(new Error(message), { statusCode, code });

async function fetchWithTimeout(url, accept, { sendGithubAuth = false } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const headers = { 'User-Agent': USER_AGENT, Accept: accept };
  if (sendGithubAuth && process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }
  try {
    return await fetch(url, { headers, redirect: 'follow', signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function loadCatalogFromGithub() {
  let res;
  try {
    res = await fetchWithTimeout(PRECON_LIST_URL, 'application/vnd.github+json', { sendGithubAuth: true });
  } catch (err) {
    throw fail(
      `Couldn't reach GitHub to load Commander precons (${err.name === 'AbortError' ? 'timed out' : err.message}).`,
      502,
      'unreachable',
    );
  }

  if (res.status === 403 || res.status === 429) {
    throw fail('GitHub rate limit reached while loading Commander precons. Try again in a few minutes.', 503, 'rate_limited');
  }
  if (!res.ok) {
    throw fail(`GitHub answered HTTP ${res.status} while loading Commander precons.`, 502, 'http_error');
  }

  let data;
  try {
    data = await res.json();
  } catch {
    throw fail('GitHub returned an unexpected response for Commander precons.', 502, 'bad_response');
  }

  const { precons, sets } = parsePreconCatalog(data);
  const byFile = new Map(precons.map((p) => [p.file, p]));
  catalogCache = { at: Date.now(), precons, sets, byFile };
  return catalogCache;
}

/**
 * List all available Commander precons from Westly/CommanderPrecons.
 * Returns { precons, sets, source }.
 */
export async function listCommanderPrecons({ refresh = false } = {}) {
  if (!refresh && catalogCache && Date.now() - catalogCache.at < CATALOG_CACHE_MS) {
    return { precons: catalogCache.precons, sets: catalogCache.sets, source: PRECON_REPO_URL };
  }

  if (!catalogInFlight) {
    catalogInFlight = loadCatalogFromGithub().finally(() => {
      catalogInFlight = null;
    });
  }

  try {
    const fresh = await catalogInFlight;
    return { precons: fresh.precons, sets: fresh.sets, source: PRECON_REPO_URL };
  } catch (err) {
    if (catalogCache) {
      return { precons: catalogCache.precons, sets: catalogCache.sets, source: PRECON_REPO_URL };
    }
    throw err;
  }
}

/**
 * Fetch and parse one Commander precon by its catalog filename.
 * Returns { source, file, name, fullName, set, url, format, cards, deckList, counts, warnings }.
 */
export async function fetchCommanderPrecon(fileName) {
  const requested = String(fileName || '').trim();
  if (!requested) throw fail('Choose a Commander precon first', 400, 'missing_precon');

  if (!catalogCache || !catalogCache.byFile.has(requested)) {
    await listCommanderPrecons();
  }

  const entry = catalogCache?.byFile.get(requested);
  if (!entry) {
    throw fail('That Commander precon was not found in Westly/CommanderPrecons.', 404, 'not_found');
  }

  const cached = deckCache.get(entry.file);
  if (cached && Date.now() - cached.at < DECK_CACHE_MS) {
    return cached.deck;
  }

  let res;
  try {
    res = await fetchWithTimeout(preconRawUrl(entry.file), 'application/json');
  } catch (err) {
    throw fail(
      `Couldn't download "${entry.name}" from GitHub (${err.name === 'AbortError' ? 'timed out' : err.message}).`,
      502,
      'unreachable',
    );
  }

  if (res.status === 404) {
    throw fail(`Precon decklist "${entry.name}" was not found on GitHub.`, 404, 'not_found');
  }
  if (!res.ok) {
    throw fail(`GitHub answered HTTP ${res.status} while downloading "${entry.name}".`, 502, 'http_error');
  }

  let data;
  try {
    data = await res.json();
  } catch {
    throw fail(`Couldn't read the decklist JSON for "${entry.name}".`, 502, 'bad_response');
  }

  const parsed = moxfieldToDeck(data);
  if (!parsed.cards.length) {
    throw fail(`No cards found in precon "${entry.name}".`, 502, 'empty_deck');
  }

  const warnings = parsed.skippedBoards?.length
    ? [`Left out boards Deck Lotus doesn't have: ${parsed.skippedBoards.join(', ')}`]
    : [];

  const deck = {
    source: 'precon',
    file: entry.file,
    name: entry.name,
    fullName: parsed.name || entry.label,
    set: entry.set,
    url: preconHtmlUrl(entry.file),
    format: parsed.format || 'commander',
    cards: parsed.cards,
    deckList: formatDeckAsText(parsed.cards),
    counts: boardCounts(parsed.cards),
    warnings,
  };

  deckCache.set(entry.file, { at: Date.now(), deck });
  return deck;
}
