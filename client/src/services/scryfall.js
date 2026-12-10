/**
 * Scryfall, called straight from the browser for printing. Its API and image hosts send
 * Access-Control-Allow-Origin: *, and it covers what the local database doesn't: tokens,
 * emblems, every face's image, and image quality flags.
 *
 * Scryfall asks for 50–100 ms between requests and answers 429 when pushed, so every call
 * goes through one paced queue and a 429 is retried after a pause.
 */

import {
  parsePrintList, scryfallIdentifier, cardMatchesIdentifier, normalizeScryfallCard, tokenPartsOf, CARD_BACK, scryfallIdFromImageUrl,
} from '../utils/printList.js';

const API = 'https://api.scryfall.com';
const SPACING_MS = 110;
const COLLECTION_BATCH = 75;

let lastRequest = 0;
let chain = Promise.resolve();

const wait = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => {
    clearTimeout(t);
    reject(new DOMException('Cancelled', 'AbortError'));
  }, { once: true });
});

/** One paced request. Resolves to parsed JSON, or null for a 404. */
function request(url, { method = 'GET', body, signal } = {}) {
  const run = async () => {
    for (let attempt = 0; ; attempt++) {
      const gap = lastRequest + SPACING_MS - Date.now();
      if (gap > 0) await wait(gap, signal);
      lastRequest = Date.now();
      const res = await fetch(url.startsWith('http') ? url : `${API}${url}`, {
        method,
        signal,
        headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (res.status === 429 && attempt < 4) {
        await wait(1000 * (attempt + 1), signal);
        continue;
      }
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`Scryfall answered ${res.status}`);
      return res.json();
    }
  };
  const result = chain.then(run, run);
  chain = result.catch(() => {});
  return result;
}

/**
 * Look cards up in batches. Returns the cards in the order asked, null where none matched.
 * @param {object[]} identifiers Scryfall identifiers ({id}, {name}, {name, set}, {set, collector_number})
 */
export async function fetchCollection(identifiers, { signal, onProgress } = {}) {
  const results = new Array(identifiers.length).fill(null);
  for (let start = 0; start < identifiers.length; start += COLLECTION_BATCH) {
    const batch = identifiers.slice(start, start + COLLECTION_BATCH);
    const data = await request('/cards/collection', { method: 'POST', body: { identifiers: batch }, signal });
    const found = data?.data || [];
    batch.forEach((ident, i) => {
      results[start + i] = found.find((card) => cardMatchesIdentifier(card, ident)) || null;
    });
    onProgress?.(Math.min(identifiers.length, start + COLLECTION_BATCH), identifiers.length);
  }
  return results;
}

export const fetchNamed = (name, { fuzzy = false, set = null, signal } = {}) => request(
  `/cards/named?${fuzzy ? 'fuzzy' : 'exact'}=${encodeURIComponent(name)}${set ? `&set=${encodeURIComponent(set)}` : ''}`,
  { signal },
);

export const fetchSet = (code, { signal } = {}) => request(`/sets/${encodeURIComponent(code)}`, { signal });

/** Every card a search finds, following pages, up to `max`. */
export async function searchAll(query, { unique = 'cards', order = 'set', max = 600, signal, onProgress } = {}) {
  const cards = [];
  let url = `/cards/search?q=${encodeURIComponent(query)}&unique=${unique}&order=${order}`;
  let total = null;
  while (url && cards.length < max) {
    const page = await request(url, { signal });
    if (!page) break;
    total = page.total_cards ?? total;
    cards.push(...(page.data || []));
    onProgress?.(cards.length, total);
    url = page.has_more ? page.next_page : null;
  }
  return { cards: cards.slice(0, max), total: total ?? cards.length };
}

/** All printings of a card, newest first, for the art picker. */
export async function fetchPrints(card, { signal } = {}) {
  const query = card.oracleId ? `oracleid:${card.oracleId} include:extras` : `!"${card.name}" include:extras`;
  const { cards } = await searchAll(query, { unique: 'prints', order: 'released', max: 400, signal });
  // Some printings have no scan yet; there is nothing to print from those
  return cards.map(normalizeScryfallCard).filter((c) => c.faces[0].png);
}

/**
 * Turn pasted text into queue entries. Lines Scryfall can't place come back in `notFound`.
 * @returns {Promise<{ entries: object[], notFound: string[], notes: string[] }>}
 */
export async function resolvePrintList(text, { signal, onProgress } = {}) {
  const lines = parsePrintList(text);
  const entries = [];
  const notFound = [];
  const notes = [];
  const say = (message) => onProgress?.(message);

  const cardLines = lines.filter((l) => l.kind === 'card');
  if (cardLines.length) {
    say(`Looking up ${cardLines.length} ${cardLines.length === 1 ? 'card' : 'cards'}…`);
    const found = await fetchCollection(cardLines.map(scryfallIdentifier), { signal });
    for (const [i, line] of cardLines.entries()) {
      let card = found[i];
      // The collection lookup misses joined split names and loose spellings
      if (!card && line.name.includes(' // ')) card = await fetchNamed(line.name, { set: line.set, signal });
      if (!card && line.set && line.number) card = await fetchNamed(line.name, { set: line.set, signal });
      // A bare "eld" that isn't a card is a set; check before a fuzzy match turns it into one
      if (!card && line.maybeSet) {
        const set = await fetchSet(line.name, { signal });
        if (set) {
          lines.push({ kind: 'set', code: set.code, line: line.line });
          continue;
        }
      }
      if (!card) card = await fetchNamed(line.name, { fuzzy: true, signal });
      if (card) entries.push({ card: normalizeScryfallCard(card), qty: line.qty, source: 'list' });
      else notFound.push(line.line);
    }
  }

  for (const line of lines) {
    if (line.kind === 'back') entries.push({ card: CARD_BACK, qty: line.qty, source: 'list' });
    if (line.kind === 'set' || line.kind === 'search') {
      const query = line.kind === 'set' ? `e:${line.code}` : line.query;
      say(line.kind === 'set' ? `Fetching every card in ${line.code.toUpperCase()}…` : `Searching Scryfall for ${query}…`);
      const { cards, total } = await searchAll(query, {
        unique: line.kind === 'set' ? 'prints' : 'cards',
        signal,
        onProgress: (n, of) => say(`Fetched ${n}${of ? ` of ${of}` : ''} cards…`),
      });
      if (!cards.length) notFound.push(line.line);
      if (total > cards.length) notes.push(`${line.line}: added the first ${cards.length} of ${total} cards.`);
      for (const card of cards) entries.push({ card: normalizeScryfallCard(card), qty: 1, source: 'list' });
    }
  }
  return { entries, notFound, notes };
}

/**
 * The tokens and emblems a set of cards make, each once. `cards` are raw Scryfall cards (with
 * all_parts) or ids to look up.
 */
export async function fetchTokensFor(cardsOrIds, { signal } = {}) {
  let cards = cardsOrIds.filter((c) => typeof c === 'object' && c);
  const ids = cardsOrIds.filter((c) => typeof c === 'string');
  if (ids.length) cards = cards.concat((await fetchCollection(ids.map((id) => ({ id })), { signal })).filter(Boolean));

  const partIds = new Map();
  for (const card of cards) {
    for (const part of tokenPartsOf(card)) {
      if (!partIds.has(part.name)) partIds.set(part.name, part.id);
    }
  }
  if (!partIds.size) return [];
  const tokens = await fetchCollection([...partIds.values()].map((id) => ({ id })), { signal });
  return tokens.filter(Boolean).map(normalizeScryfallCard);
}

/**
 * Every token and emblem a deck's cards make, each once, with the cards that make it.
 * Deck rows are found by the Scryfall id in their image URL, or by name.
 * @returns {Promise<{ tokens: { token: object, makers: string[] }[], missed: string[] }>}
 */
export async function fetchDeckTokens(rows, { signal } = {}) {
  const seen = new Set();
  const idents = [];
  for (const row of rows) {
    const id = scryfallIdFromImageUrl(row.image_url);
    const key = id || row.name;
    if (seen.has(key)) continue;
    seen.add(key);
    idents.push({ row, ident: id ? { id } : { name: String(row.name).split(' // ')[0] } });
  }
  const found = await fetchCollection(idents.map((x) => x.ident), { signal });
  const missed = idents.filter((_, i) => !found[i]).map((x) => x.row.name);

  const parts = new Map(); // token name -> { id, makers }
  for (const card of found.filter(Boolean)) {
    for (const part of tokenPartsOf(card)) {
      if (!parts.has(part.name)) parts.set(part.name, { id: part.id, makers: new Set() });
      parts.get(part.name).makers.add(card.name);
    }
  }
  if (!parts.size) return { tokens: [], missed };
  const entries = [...parts.values()];
  const tokens = await fetchCollection(entries.map((p) => ({ id: p.id })), { signal });
  return {
    tokens: tokens
      .map((t, i) => (t ? { token: normalizeScryfallCard(t), makers: [...entries[i].makers].sort() } : null))
      .filter(Boolean)
      .sort((a, b) => b.makers.length - a.makers.length || a.token.name.localeCompare(b.token.name)),
    missed,
  };
}
