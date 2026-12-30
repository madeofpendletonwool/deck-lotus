/**
 * resolveDeckSource(textOrUrl): a deck from a URL (Archidekt, Moxfield, MTGGoldfish, TappedOut)
 * or from pasted text in any format the deck import reads. Used by the import page and meant
 * for "build from my collection" too.
 *
 * Endpoints, response shapes and what was confirmed are in the header of src/utils/deckSources.js.
 * Requests send User-Agent DeckLotus/1.0 and nothing else about the user. Archidekt publishes no
 * rate limit and sent no rate-limit headers; requests to any one site are spaced at least a
 * second apart, and a fetched deck is kept for five minutes so a preview followed by an import
 * costs one request. A blocked or unreachable site gives a clear error asking for the export
 * text instead.
 */
import { parseDeckList } from './importService.js';
import { fetchText } from '../utils/boundedFetch.js';
import { parseDeckUrl, deckApiUrl, archidektToDeck, moxfieldToDeck, boardCounts, looksBlocked } from '../utils/deckSources.js';

const USER_AGENT = 'DeckLotus/1.0';
const TIMEOUT_MS = 15_000;
const MIN_GAP_MS = 1000;
const CACHE_MS = 5 * 60 * 1000;

const cache = new Map(); // url -> { at, deck }
const lastRequest = new Map(); // site -> time

const fail = (message, statusCode = 400, code = undefined) => Object.assign(new Error(message), { statusCode, code });

const PASTE_HINT = {
  moxfield: 'In Moxfield, open the deck, choose More → Export, copy the list and paste it here.',
  mtggoldfish: 'On MTGGoldfish, use the deck’s Download → Text option (or copy the list) and paste it here.',
  tappedout: 'On TappedOut, open the deck’s Export menu, copy the text list and paste it here.',
  archidekt: 'In Archidekt, open the deck’s Export menu, copy the text list and paste it here.',
};

// One request at a time to each site, at least MIN_GAP_MS apart
const queues = new Map(); // site -> the last request's promise
function politeFetch(site, url, accept) {
  const turn = (queues.get(site) || Promise.resolve()).then(async () => {
    const wait = (lastRequest.get(site) || 0) + MIN_GAP_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastRequest.set(site, Date.now());
    return fetchText(url, { headers: { 'User-Agent': USER_AGENT, Accept: accept }, timeoutMs: TIMEOUT_MS });
  });
  queues.set(site, turn.catch(() => {}));
  return turn;
}

const SITE_LABELS = { archidekt: 'Archidekt', moxfield: 'Moxfield', mtggoldfish: 'MTGGoldfish', tappedout: 'TappedOut' };

async function fetchDeck(source) {
  const url = deckApiUrl(source);
  const site = SITE_LABELS[source.site] || source.site;
  const cached = cache.get(url);
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.deck;

  const json = source.site === 'archidekt' || source.site === 'moxfield';
  let res;
  try {
    res = await politeFetch(source.site, url, json ? 'application/json' : 'text/plain');
  } catch (err) {
    throw fail(`Couldn't reach ${site} (${err.name === 'TimeoutError' ? 'timed out' : err.message}). ${PASTE_HINT[source.site] || ''}`, 502, 'unreachable');
  }
  const { contentType, body } = res;
  if (looksBlocked(res.status, contentType, body)) {
    throw fail(`${site} blocked the request (bot protection). ${PASTE_HINT[source.site] || ''}`, 502, 'blocked');
  }
  if (res.status === 404) throw fail('That deck was not found. Is it private or deleted?', 404, 'not_found');
  if (!res.ok) throw fail(`${site} answered HTTP ${res.status}. ${PASTE_HINT[source.site] || ''}`, 502, 'http_error');

  let deck;
  if (json) {
    let data;
    try {
      data = JSON.parse(body);
    } catch {
      throw fail(`${site} sent something that isn't a deck. ${PASTE_HINT[source.site] || ''}`, 502, 'bad_response');
    }
    deck = source.site === 'archidekt' ? archidektToDeck(data) : moxfieldToDeck(data);
  } else {
    if (/<html/i.test(body.slice(0, 500))) throw fail(`${site} sent a web page, not a deck list. ${PASTE_HINT[source.site] || ''}`, 502, 'blocked');
    deck = { name: null, format: null, cards: parseDeckList(body) };
  }
  cache.set(url, { at: Date.now(), deck });
  if (cache.size > 200) cache.delete(cache.keys().next().value);
  return deck;
}

/**
 * A deck from a URL or pasted text. Returns { source, url, name, format, cards, counts, warnings }.
 * Throws with statusCode and a code ('blocked', 'unreachable', 'not_found', ...) when a URL
 * can't be read.
 */
export async function resolveDeckSource(textOrUrl) {
  const input = String(textOrUrl ?? '').trim();
  if (!input) throw fail('Paste a deck URL or a deck list');
  if (input.length > 500_000) throw fail('That list is too long');

  const source = parseDeckUrl(input);
  if (source && source.site === 'unknown') {
    throw fail('Deck links from Archidekt, Moxfield, MTGGoldfish and TappedOut are supported. For other sites, paste the deck list.');
  }
  const warnings = [];
  let deck;
  if (source) {
    deck = await fetchDeck(source);
    if (deck.skippedBoards?.length) warnings.push(`Left out boards Deck Lotus doesn't have: ${deck.skippedBoards.join(', ')}`);
  } else {
    // A CubeCobra export is a cube, whoever pastes it
    const cube = /color category/i.test(input.split('\n')[0]);
    deck = { name: null, format: cube ? 'cube' : null, cards: parseDeckList(input) };
  }
  if (!deck.cards.length) throw fail('No cards found in that deck');
  return {
    source: source ? source.site : 'text',
    url: source ? source.url : null,
    name: deck.name,
    format: deck.format,
    cards: deck.cards,
    counts: boardCounts(deck.cards),
    warnings,
  };
}
