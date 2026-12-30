/**
 * Commander bracket per deck: the user's pick, and an estimate worked out from the list with every
 * reason behind it. The rules themselves are in shared/brackets.js (with their Wizards sources).
 *
 * Inputs, and the endpoints behind them (all checked by calling them on 2026-12-06, with a generic
 * `DeckLotus/1.0` User-Agent; nothing about the user is sent anywhere but the card list below):
 *
 *   Game Changers, in order of preference:
 *     1. cards.is_game_changer, from MTGJSON's `isGameChanger` card field (AllPrintings, version
 *        5.3.0+20261205 has it: e.g. LEA Demonic Tutor `"isGameChanger": true`). Filled by the card
 *        import (scripts/import-mtgjson.js), so it updates with the card data.
 *     2. Scryfall's `is:gamechanger` (53 cards on 2026-12-06), from the tag sync below.
 *     3. The list built into shared/brackets.js (the February 9 2026 update, 53 cards).
 *
 *   Card tags: GET https://api.scryfall.com/cards/search?q=<query>&unique=cards&order=name
 *     → { object: "list", total_cards, has_more, next_page, data: [{ name, oracle_id, game_changer,
 *         ... }] }, 175 cards a page; `next_page` is a ready URL for the next one. Queries:
 *         is:gamechanger                                      53 cards
 *         otag:mass-land-denial                               106
 *         otag:extra-turn                                     54
 *         otag:tutor -otag:tutor-land -otag:tutor-seek cmc<=3 ~260 (2 pages)
 *     The same tags Commander Spellbook's own estimator reads (its tasks/scryfall.py: mass land
 *     denial and extra turns from the oracle tags, tutors as cheap non-land tutors). Scryfall asks
 *     for 50-100 ms between requests (about 10 a second) and a User-Agent and Accept header; a 429
 *     means slow down. Responses are cached for hours (cache-control: max-age=57600). We fetch the
 *     five or so pages at most once a week, 150 ms apart. Without them, shared/brackets.js falls
 *     back to its built-in lists (the same queries, saved 2026-12-06) and rules text patterns.
 *
 *   Combos: the Commander Spellbook variants stored locally (spellbookService.js), matched against
 *     the deck. Each variant's `bracketTag` (R/S/P/O/C/E/B) says how fast it is on its own: R
 *     (Ruthless) for a two-card combo is cheap enough to win early.
 *
 *   Commander Spellbook's estimator (a second opinion, and a per-deck combo classification):
 *     POST https://backend.commanderspellbook.com/estimate-bracket/
 *       body { commanders: [{ card, quantity }], main: [{ card, quantity }] }  (main ≤ 600 entries,
 *       commanders ≤ 12, per its OpenAPI schema at /schema/; plain-text deck lists work too)
 *     → { bracketTag: "R"|"S"|"P"|"O"|"C"|"E"|"B",
 *         cards: [{ card: { id, name, oracleId, typeLine, ... }, quantity, banned, gameChanger,
 *                   massLandDenial, extraTurn }],
 *         combos: [{ combo: { id, uses: [{ card: { name } , mustBeCommander, ... }], requires:
 *                    [{ template: { name } }], produces: [{ feature: { name } }], bracketTag, ... },
 *                    relevant, borderlineRelevant, arguablyTwoCard, definitelyTwoCard, speed (1-5:
 *                    5 needs no mana, 4 four or less), massLandDenial, extraTurn, lock, skipTurns,
 *                    controlAllOpponents, controlSomeOpponents }] }
 *     The tag maps to a bracket as Spellbook's Variant.bracket does: R 4, S/P 3, O/C 2, E 1,
 *     B banned. Its API notes ask for "sparse, unauthenticated requests ... 80 requests per
 *     minute should be a safe rate", a named User-Agent, and handling 429. No rate-limit headers
 *     are sent. We call it only when an estimate is stale and someone is looking at the deck, at
 *     most one call a second, and back off for a minute (or Retry-After) after a 429. It sends the
 *     deck's card names and nothing else; it is off unless the user turns on the per-user switch (bracket_spellbook).
 *     When it's off or unreachable, the local estimate stands on its own.
 *
 * Staleness: triggers on deck_cards (migration 038b) mark a deck's row stale the moment its list
 * changes. Each stored estimate also keeps a fingerprint of the list (names, copies, commanders)
 * and of the data (Game Changers from the card import, the tag sync, the combo sync, the rules and
 * estimator versions); when either no longer matches, the row is marked stale too. Stale rows are
 * worked out again the next time the deck or the deck list is viewed. A tag sync marks every
 * estimate stale at once.
 */
import cron from 'node-cron';
import db from '../db/connection.js';
import {
  estimateBracket, hasBrackets, deckFingerprint, fingerprint, keySet, cardKey, parseBracket, effectiveBracket,
  bracketLabel, RULES_VERSION, ESTIMATE_VERSION, GAME_CHANGERS, SPELLBOOK_TAGS,
} from '../../shared/brackets.js';
import { getComboStatus, ensureComboData, matchCards, loadVariants } from './spellbookService.js';
import { getFeatures } from './deckIntelService.js';
import { nameKey } from '../utils/spellbook.js';
import { BOARD_SQL } from '../db/ownership.js';

const USER_AGENT = 'DeckLotus/1.0';
const TAGS_META = 'brackets:tags';
const SCRYFALL = 'https://api.scryfall.com/cards/search';
const SPELLBOOK_ESTIMATE = 'https://backend.commanderspellbook.com/estimate-bracket/';
const TAG_QUERIES = {
  game_changer: 'is:gamechanger',
  mass_land_denial: 'otag:mass-land-denial',
  extra_turn: 'otag:extra-turn',
  tutor: 'otag:tutor -otag:tutor-land -otag:tutor-seek cmc<=3',
};
const TAG_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const TAG_RETRY_MS = 60 * 60 * 1000; // After a failed sync, wait an hour before trying again
const SCRYFALL_GAP_MS = 150;
const SPELLBOOK_GAP_MS = 1000;
const SPELLBOOK_TIMEOUT_MS = 12000;
const REMOTE_RETRY_MS = 60 * 60 * 1000; // A local-only estimate asks Spellbook again after an hour
const LIST_RECOMPUTE_LIMIT = 40; // Stale estimates worked out per deck-list request
const MAX_PARAMS = 900;

const badRequest = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function chunked(list, size = MAX_PARAMS) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

function readJson(key) {
  const row = db.get(`SELECT json FROM intel_cache WHERE key = ?`, [key]);
  try {
    return row ? JSON.parse(row.json) : {};
  } catch {
    return {};
  }
}

function writeJson(key, value) {
  db.run(
    `INSERT INTO intel_cache (key, json, fetched_at) VALUES (?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(key) DO UPDATE SET json = excluded.json, fetched_at = excluded.fetched_at`,
    [key, JSON.stringify(value)]
  );
}

// ==== Card tags (Scryfall) =======================================================================

let tagSync = null;

/** When the tags were synced, how many of each, and whether a sync is running. */
export function getTagStatus() {
  const meta = readJson(TAGS_META);
  return {
    syncedAt: meta.syncedAt || null,
    counts: meta.counts || {},
    error: meta.error || null,
    syncing: !!tagSync,
  };
}

async function scryfallAll(query) {
  const names = [];
  let url = `${SCRYFALL}?${new URLSearchParams({ q: query, unique: 'cards', order: 'name' })}`;
  for (let page = 0; url && page < 20; page++) {
    if (page) await sleep(SCRYFALL_GAP_MS);
    const response = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(20000),
    });
    if (response.status === 404) break; // "no cards found"
    if (!response.ok) throw new Error(`Scryfall answered ${response.status} for ${query}`);
    const body = await response.json();
    for (const c of body.data || []) if (c.name) names.push(c.name);
    url = body.has_more && String(body.next_page).startsWith('https://api.scryfall.com/') ? body.next_page : null;
  }
  return names;
}

/**
 * Fetch the card tags from Scryfall and replace the stored ones. Keeps the old ones if anything
 * fails or a list comes back suspiciously short. Resolves to the status.
 */
export function syncBracketTags({ force = false } = {}) {
  if (tagSync) return tagSync;
  const meta = readJson(TAGS_META);
  if (!force && meta.syncedAt && Date.now() - Date.parse(meta.syncedAt) < TAG_MAX_AGE_MS) return Promise.resolve(getTagStatus());
  tagSync = (async () => {
    const lists = {};
    for (const [tag, query] of Object.entries(TAG_QUERIES)) {
      lists[tag] = await scryfallAll(query);
      await sleep(SCRYFALL_GAP_MS);
    }
    if (lists.game_changer.length < 20 || lists.mass_land_denial.length < 20 || lists.extra_turn.length < 10) {
      throw new Error('Scryfall returned too few tagged cards; keeping the old lists');
    }
    const insert = db.prepare(`INSERT OR IGNORE INTO bracket_card_tags (tag, card_key, name) VALUES (?, ?, ?)`);
    const syncedAt = new Date().toISOString();
    db.transaction(() => {
      db.run(`DELETE FROM bracket_card_tags`);
      for (const [tag, names] of Object.entries(lists)) for (const name of names) insert.run(tag, cardKey(name), name);
      writeJson(TAGS_META, { syncedAt, attemptedAt: syncedAt, counts: Object.fromEntries(Object.entries(lists).map(([k, v]) => [k, v.length])) });
    });
    invalidateTags();
    markAllStale();
    console.log(`✓ Synced Commander bracket card tags (${lists.game_changer.length} Game Changers)`);
  })()
    .catch((error) => {
      console.error('Bracket tag sync failed:', error.message);
      writeJson(TAGS_META, { ...readJson(TAGS_META), error: error.message, attemptedAt: new Date().toISOString() });
    })
    .finally(() => {
      tagSync = null;
    })
    .then(() => getTagStatus());
  return tagSync;
}

/** Start a tag sync in the background when there are none, or they're a week old. */
function ensureTags() {
  if (tagSync) return;
  const meta = readJson(TAGS_META);
  const fresh = meta.syncedAt && Date.now() - Date.parse(meta.syncedAt) < TAG_MAX_AGE_MS;
  const recentlyTried = meta.attemptedAt && Date.now() - Date.parse(meta.attemptedAt) < TAG_RETRY_MS;
  if (!fresh && !recentlyTried) syncBracketTags({ force: true });
}

/** Weekly tag refresh, Tuesdays at 4:30 AM. */
export function setupBracketSchedule() {
  cron.schedule('30 4 * * 2', () => syncBracketTags());
}

let tagCache = null; // { at, tags, sources, sig }

function invalidateTags() {
  tagCache = null;
}

/**
 * The tag Sets for shared/brackets.js, where each came from, and a fingerprint of all of it.
 * Cached for a minute; a sync clears it.
 */
function loadTags() {
  if (tagCache && Date.now() - tagCache.at < 60000) return tagCache;
  const stored = new Map();
  for (const r of db.all(`SELECT tag, name FROM bracket_card_tags`)) {
    if (!stored.has(r.tag)) stored.set(r.tag, []);
    stored.get(r.tag).push(r.name);
  }
  let gcNames = [];
  let gcSource = 'built-in';
  try {
    gcNames = db.all(`SELECT name FROM cards WHERE is_game_changer = 1`).map((r) => r.name);
  } catch {
    gcNames = []; // Before migration 038
  }
  if (gcNames.length) gcSource = 'mtgjson';
  else if (stored.get('game_changer')?.length) {
    gcNames = stored.get('game_changer');
    gcSource = 'scryfall';
  } else gcNames = GAME_CHANGERS;
  gcNames = [...new Set(gcNames)].sort();

  const meta = readJson(TAGS_META);
  const tags = { gameChanger: keySet(gcNames) };
  if (stored.get('mass_land_denial')?.length) tags.massLandDenial = keySet(stored.get('mass_land_denial'));
  if (stored.get('extra_turn')?.length) tags.extraTurn = keySet(stored.get('extra_turn'));
  if (stored.get('tutor')?.length) tags.tutor = keySet(stored.get('tutor'));
  const combos = getComboStatus();
  const sources = {
    gameChangers: { source: gcSource, count: gcNames.length },
    tags: { source: tags.massLandDenial ? 'scryfall' : 'built-in', syncedAt: meta.syncedAt || null },
    combos: { count: combos.count, syncedAt: combos.syncedAt || null },
  };
  const sig = fingerprint([RULES_VERSION, ESTIMATE_VERSION, gcNames.join('|'), meta.syncedAt || '', combos.syncedAt || '', combos.count].join('\n'));
  tagCache = { at: Date.now(), tags, sources, sig, gcNames };
  return tagCache;
}

/** Mark every stored estimate stale (the data behind them changed). */
export function markAllStale() {
  db.run(`UPDATE deck_brackets SET stale = 1 WHERE stale = 0`);
}

// ==== Commander Spellbook's estimator ============================================================

let spellbookQueue = Promise.resolve();
let lastSpellbookCall = 0;
let spellbookBlockedUntil = 0;

/**
 * Ask Commander Spellbook for its estimate. Resolves to { tag, cards, combos } or { error }.
 * Calls are queued one at a time, at least a second apart.
 */
function askSpellbook(rows) {
  const run = async () => {
    if (Date.now() < spellbookBlockedUntil) return { error: 'Commander Spellbook asked us to slow down; trying again later' };
    const wait = lastSpellbookCall + SPELLBOOK_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastSpellbookCall = Date.now();
    const commanders = [];
    const main = [];
    for (const r of rows) (r.is_commander ? commanders : main).push({ card: r.name, quantity: Math.max(1, Number(r.quantity) || 1) });
    try {
      const response = await fetch(SPELLBOOK_ESTIMATE, {
        method: 'POST',
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ commanders: commanders.slice(0, 12), main: main.slice(0, 600) }),
        signal: AbortSignal.timeout(SPELLBOOK_TIMEOUT_MS),
      });
      if (response.status === 429) {
        const after = Number(response.headers.get('retry-after'));
        spellbookBlockedUntil = Date.now() + (Number.isFinite(after) && after > 0 ? after * 1000 : 60000);
        return { error: 'Commander Spellbook is rate limiting us; using the local estimate' };
      }
      if (!response.ok) return { error: `Commander Spellbook answered ${response.status}` };
      return readSpellbook(await response.json());
    } catch (error) {
      return { error: error.name === 'TimeoutError' ? 'Commander Spellbook didn’t answer in time' : `Couldn’t reach Commander Spellbook (${error.message})` };
    }
  };
  const next = spellbookQueue.then(run, run);
  spellbookQueue = next.catch(() => {});
  return next;
}

/** The parts of Spellbook's answer the estimate uses. */
export function readSpellbook(body) {
  if (!body || !body.bracketTag) return { error: 'Commander Spellbook sent an answer we couldn’t read' };
  const flagged = { gameChanger: [], massLandDenial: [], extraTurn: [], banned: [] };
  for (const c of body.cards || []) {
    for (const flag of Object.keys(flagged)) if (c[flag] && c.card?.name) flagged[flag].push(c.card.name);
  }
  const combos = (body.combos || []).map((c) => ({
    id: String(c.combo?.id || ''),
    cards: (c.combo?.uses || []).map((u) => u.card?.name).filter(Boolean),
    templates: (c.combo?.requires || []).map((r) => r.template?.name).filter(Boolean),
    produces: (c.combo?.produces || []).map((p) => p.feature?.name).filter(Boolean),
    tag: c.combo?.bracketTag || null,
    remote: {
      relevant: !!c.relevant,
      borderlineRelevant: !!c.borderlineRelevant,
      arguablyTwoCard: !!c.arguablyTwoCard,
      definitelyTwoCard: !!c.definitelyTwoCard,
      speed: Number(c.speed) || 0,
      extraTurn: !!c.extraTurn,
      massLandDenial: !!c.massLandDenial,
    },
  })).filter((c) => c.id);
  return {
    tag: SPELLBOOK_TAGS[body.bracketTag] ? body.bracketTag : null,
    cards: Object.fromEntries(Object.entries(flagged).map(([k, v]) => [k, keySet(v)])),
    flagged,
    combos,
  };
}

// ==== Working it out =============================================================================

function ownedDeck(deckId, userId) {
  const deck = db.get(`SELECT id, name, format FROM decks WHERE id = ? AND user_id = ?`, [deckId, userId]);
  if (!deck) throw badRequest('Deck not found', 404);
  return deck;
}

/** The main deck and commanders, one row per deck_cards row. */
function deckRows(deckIds) {
  const out = new Map(deckIds.map((id) => [id, []]));
  for (const part of chunked(deckIds)) {
    const rows = db.all(
      `SELECT dc.deck_id, dc.quantity, dc.is_commander, c.name, c.oracle_text, c.type_line, c.cmc, c.legalities
       FROM deck_cards dc JOIN printings p ON p.id = dc.printing_id JOIN cards c ON c.id = p.card_id
       WHERE dc.deck_id IN (${part.map(() => '?').join(',')}) AND (${BOARD_SQL} = 'mainboard' OR dc.is_commander = 1)`,
      part
    );
    for (const r of rows) out.get(r.deck_id).push(r);
  }
  return out;
}

/** Combos the deck has every card of, from the local Spellbook data, in the shape shared/brackets.js reads. */
function localCombos(rows) {
  if (!getComboStatus().count || !rows.length) return [];
  const have = new Map();
  const commanders = new Set();
  for (const r of rows) {
    const key = nameKey(r.name);
    have.set(key, (have.get(key) || 0) + (Number(r.quantity) || 1));
    if (r.is_commander) commanders.add(key);
  }
  const match = matchCards(have, commanders);
  if (!match.included.length) return [];
  const commanderKeys = new Set([...commanders]);
  return [...loadVariants(match.included).values()].map((v) => ({
    id: v.id,
    cards: v.cards.map((c) => c.name),
    templates: v.templates.map((t) => t.name),
    produces: v.produces,
    tag: v.bracket,
    commanderPieces: v.cards.filter((c) => commanderKeys.has(c.key)).length,
  }));
}

/** Local combos with Spellbook's classification laid over them, plus any it found that we didn't. */
function mergeCombos(local, remote) {
  if (!remote?.combos?.length) return local;
  const byId = new Map(remote.combos.map((c) => [c.id, c]));
  const out = local.map((c) => (byId.has(c.id) ? { ...c, remote: byId.get(c.id).remote } : c));
  const known = new Set(local.map((c) => c.id));
  for (const c of remote.combos) if (!known.has(c.id)) out.push(c);
  return out;
}

function storedRow(deckId) {
  return db.get(`SELECT * FROM deck_brackets WHERE deck_id = ?`, [deckId]);
}

function parseDetails(row) {
  try {
    return row?.details ? JSON.parse(row.details) : null;
  } catch {
    return null;
  }
}

/**
 * Work out a deck's estimate and store it. `remote` asks Commander Spellbook too.
 * Returns the stored row.
 */
async function computeAndStore(deckId, rows, { remote = false } = {}) {
  const loaded = loadTags();
  const deckSig = deckFingerprint(rows);
  let spellbook = null;
  if (remote && rows.length) spellbook = await askSpellbook(rows);
  const usable = spellbook && !spellbook.error ? spellbook : null;
  const combos = mergeCombos(localCombos(rows), usable);
  const result = estimateBracket({ cards: rows, combos, tags: loaded.tags, remote: usable });
  const details = {
    ...result,
    sources: loaded.sources,
    spellbook: usable
      ? { ...result.spellbook, askedAt: new Date().toISOString() }
      : spellbook?.error ? { error: spellbook.error, askedAt: new Date().toISOString() } : null,
  };
  db.run(
    `INSERT INTO deck_brackets (deck_id, suggested, spellbook_tag, source, details, deck_sig, data_sig, stale, computed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, CURRENT_TIMESTAMP)
     ON CONFLICT(deck_id) DO UPDATE SET suggested = excluded.suggested, spellbook_tag = excluded.spellbook_tag,
       source = excluded.source, details = excluded.details, deck_sig = excluded.deck_sig, data_sig = excluded.data_sig,
       stale = 0, computed_at = excluded.computed_at`,
    [deckId, result.suggested, usable?.tag || null, usable ? 'spellbook' : 'local', JSON.stringify(details), deckSig, loaded.sig]
  );
  return storedRow(deckId);
}

/** Is a stored row out of date for this list and the current data? Marks it stale if so. */
function isStale(row, rows, dataSig) {
  if (!row || row.suggested == null) return true;
  const stale = !!row.stale || row.deck_sig !== deckFingerprint(rows) || row.data_sig !== dataSig;
  if (stale && !row.stale) db.run(`UPDATE deck_brackets SET stale = 1 WHERE deck_id = ?`, [row.deck_id]);
  return stale;
}

/** The compact form that goes into deck JSON: { chosen, suggested, effective, label, stale }. */
function compact(row) {
  const chosen = parseBracket(row?.chosen);
  const suggested = parseBracket(row?.suggested);
  const effective = effectiveBracket({ chosen, suggested });
  return { chosen, suggested, effective, label: effective ? bracketLabel(effective) : null, stale: !!row?.stale || suggested == null };
}

function remoteWanted(userId) {
  try {
    return getFeatures(userId).bracket_spellbook === true;
  } catch {
    return false;
  }
}

/**
 * Everything about a deck's bracket, worked out again first if it's stale (or `refresh`).
 * Non-Commander decks get { applicable: false }.
 */
export async function getDeckBracket(deckId, userId, { refresh = false } = {}) {
  const deck = ownedDeck(deckId, userId);
  if (!hasBrackets(deck.format)) return { applicable: false, deck_id: deck.id, format: deck.format };
  ensureTags();
  const comboStatus = ensureComboData();
  const rows = deckRows([deck.id]).get(deck.id);
  const loaded = loadTags();
  let row = storedRow(deck.id);
  const remote = remoteWanted(userId);
  const details = parseDetails(row);
  const askAgain = remote && row?.source !== 'spellbook'
    && (!details?.spellbook?.askedAt || Date.now() - Date.parse(details.spellbook.askedAt) > REMOTE_RETRY_MS);
  if (refresh || isStale(row, rows, loaded.sig) || askAgain) {
    row = await computeAndStore(deck.id, rows, { remote });
  }
  const d = parseDetails(row) || {};
  return {
    applicable: true,
    deck_id: deck.id,
    ...compact(row),
    computed_at: row.computed_at,
    source: row.source,
    reasons: d.reasons || [],
    notes: d.notes || [],
    moveUp: d.moveUp || [],
    moveDown: d.moveDown || [],
    counts: d.counts || {},
    cedhHint: !!d.cedhHint,
    spellbook: d.spellbook || null,
    spellbookEnabled: remote,
    sources: { ...(d.sources || loaded.sources), tagSync: getTagStatus(), comboSync: { syncing: comboStatus.syncing, count: comboStatus.count } },
    cardCount: rows.reduce((s, r) => s + (Number(r.quantity) || 1), 0),
  };
}

/** Pick a bracket by hand (1-5), or null to go back to the suggestion. */
export function setDeckBracket(deckId, userId, value) {
  const deck = ownedDeck(deckId, userId);
  if (!hasBrackets(deck.format)) throw badRequest('Brackets are for Commander decks');
  const chosen = value == null || value === '' ? null : parseBracket(value);
  if (value != null && value !== '' && chosen == null) throw badRequest('A bracket is a whole number from 1 to 5');
  db.run(
    `INSERT INTO deck_brackets (deck_id, chosen, chosen_at) VALUES (?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(deck_id) DO UPDATE SET chosen = excluded.chosen, chosen_at = excluded.chosen_at`,
    [deck.id, chosen]
  );
  return compact(storedRow(deck.id));
}

/**
 * `bracket` for deck JSON (GET /api/decks, /api/decks/:id): additive, null for decks that
 * aren't Commander. Stale estimates are worked out again locally (no network), a limited number
 * per call, so the list stays quick; the rest say stale: true until they're next looked at.
 */
export function attachBrackets(decks) {
  const list = Array.isArray(decks) ? decks : [decks];
  const commander = list.filter((d) => d && hasBrackets(d.format));
  for (const d of list) if (d) d.bracket = null;
  if (!commander.length) return decks;
  const ids = commander.map((d) => d.id);
  const rows = new Map();
  for (const part of chunked(ids)) {
    for (const r of db.all(`SELECT * FROM deck_brackets WHERE deck_id IN (${part.map(() => '?').join(',')})`, part)) rows.set(r.deck_id, r);
  }
  let loaded;
  try {
    loaded = loadTags();
  } catch {
    loaded = null; // Card data mid-sync: report what's stored
  }
  const cards = deckRows(ids);
  let budget = LIST_RECOMPUTE_LIMIT;
  for (const d of commander) {
    let row = rows.get(d.id);
    const deckCards = cards.get(d.id) || [];
    if (loaded && isStale(row, deckCards, loaded.sig)) {
      if (budget > 0) {
        budget--;
        try {
          row = computeLocally(d.id, deckCards, loaded);
        } catch (error) {
          console.error(`Bracket estimate for deck ${d.id} failed:`, error.message);
        }
      } else if (row) row.stale = 1;
    }
    d.bracket = compact(row);
  }
  return decks;
}

/** The synchronous local-only estimate, for the deck list. */
function computeLocally(deckId, rows, loaded) {
  const existing = storedRow(deckId);
  const prior = parseDetails(existing);
  const result = estimateBracket({ cards: rows, combos: localCombos(rows), tags: loaded.tags });
  // Keep the last Spellbook answer's timestamp so the detail view knows when to ask again
  const details = { ...result, sources: loaded.sources, spellbook: prior?.spellbook?.error ? prior.spellbook : null };
  db.run(
    `INSERT INTO deck_brackets (deck_id, suggested, spellbook_tag, source, details, deck_sig, data_sig, stale, computed_at)
     VALUES (?, ?, NULL, 'local', ?, ?, ?, 0, CURRENT_TIMESTAMP)
     ON CONFLICT(deck_id) DO UPDATE SET suggested = excluded.suggested, spellbook_tag = NULL, source = 'local',
       details = excluded.details, deck_sig = excluded.deck_sig, data_sig = excluded.data_sig, stale = 0,
       computed_at = excluded.computed_at`,
    [deckId, result.suggested, JSON.stringify(details), deckFingerprint(rows), loaded.sig]
  );
  return storedRow(deckId);
}

// ==== Backup =====================================================================================

/** Hand-picked brackets for a backup. The estimates are a cache and are left out. */
export function bracketsForBackup(deckIds) {
  const out = [];
  for (const part of chunked(deckIds || [])) {
    out.push(...db.all(
      `SELECT deck_id, chosen, chosen_at FROM deck_brackets WHERE chosen IS NOT NULL AND deck_id IN (${part.map(() => '?').join(',')})`,
      part
    ));
  }
  return { deck_brackets: out };
}

/**
 * Bring back hand-picked brackets for the decks a restore brought back (`deckIdMap`: backup deck
 * id → deck id here). Sets a pick; never clears one, never deletes a row.
 */
export function restoreBrackets(data, deckIdMap, errors = []) {
  const upsert = db.prepare(
    `INSERT INTO deck_brackets (deck_id, chosen, chosen_at) VALUES (?, ?, COALESCE(?, CURRENT_TIMESTAMP))
     ON CONFLICT(deck_id) DO UPDATE SET chosen = excluded.chosen, chosen_at = excluded.chosen_at`
  );
  let restored = 0;
  for (const row of data?.deck_brackets || []) {
    const deckId = deckIdMap.get(row.deck_id);
    const chosen = parseBracket(row.chosen);
    if (deckId == null || chosen == null) continue;
    try {
      upsert.run(deckId, chosen, row.chosen_at ?? null);
      restored++;
    } catch (e) {
      errors.push(`Deck bracket: ${e.message}`);
    }
  }
  return restored;
}
