/**
 * EDHREC's JSON pages, cached in intel_cache.
 *
 * EDHREC has no public API; these are the unofficial JSON files its own site loads. They can
 * change shape or disappear without notice, so everything here degrades to "no data" (and the
 * stale cached copy is used when a refresh fails). Checked by calling them on 2026-12-03 with a
 * generic DeckLotus/1.0 User-Agent:
 *
 *   GET https://json.edhrec.com/pages/commanders/<slug>.json
 *     { header, container: { json_dict: { card: { name, color_identity, num_decks },
 *       cardlists: [{ header, tag, cardviews: [{ name, sanitized, synergy, lift, num_decks,
 *       potential_decks }] }] } } }. Lists: "Top Cards", "High Lift Cards" (some pages), "New Cards",
 *       then one per card type. Inclusion = num_decks / potential_decks. ~130 KB.
 *       Partners share a page: both slugs joined in alphabetical order.
 *   GET https://json.edhrec.com/pages/average-decks/<slug>.json
 *     { header, deck: { commander: [name], commander_v2: [[name, qty]], cards: { Artifact: [[name, qty]], ... } } }
 *   GET https://json.edhrec.com/pages/commanders/year.json   (also week.json, month.json)
 *     The top 100 commanders: container.json_dict.cardlists[0].cardviews [{ name, sanitized, num_decks, rank }].
 *     (/pages/commanders.json is 403.)
 *   GET https://json.edhrec.com/pages/cards/<slug>.json   (checked 2026-12-06, ~150 KB)
 *     { similar: [name], header, panels, container: { json_dict: { card: { name, num_decks,
 *       potential_decks, salt, color_identity, ... }, cardlists: [{ header, tag, cardviews: [{ name,
 *       sanitized, lift, num_decks, potential_decks }] }] } } }. Lists: New Commanders, Top
 *       Commanders, New Cards, Top Cards, then one per type. `similar` is EDHREC's "similar cards";
 *       the other lists are cards played alongside it, `lift` = how much likelier than chance.
 *       Used by the Health view's Find similar / Played together (parseCardPage).
 *   (/pages/tags/<theme>.json exists for deck themes like "ramp", but lists decks built around the
 *   theme, not cards that fill the role, so role searches rank by the commander page instead.)
 *   An unknown slug answers 403 AccessDenied (S3), not 404.
 *
 * No rate limit headers; CloudFront serves with max-age 1620. We cache for a week, ask one page at
 * a time with a short gap between requests, and only fetch what a person asked for.
 */
import db from '../db/connection.js';
import { parseCommanderPage, parseAverageDeck, parseTopCommanders, parseCardPage } from '../utils/edhrec.js';

const BASE = 'https://json.edhrec.com/pages';
const USER_AGENT = 'DeckLotus/1.0';
const TTL_MS = 7 * 24 * 60 * 60 * 1000;
const GAP_MS = 300;

let queue = Promise.resolve();
let lastRequest = 0;

/** One request at a time, GAP_MS apart. */
function throttled(fn) {
  const run = queue.then(async () => {
    const wait = lastRequest + GAP_MS - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    lastRequest = Date.now();
    return fn();
  });
  queue = run.catch(() => {});
  return run;
}

function cached(key) {
  const row = db.get(`SELECT json, fetched_at FROM intel_cache WHERE key = ?`, [key]);
  if (!row) return null;
  try {
    return { data: JSON.parse(row.json), age: Date.now() - Date.parse(`${row.fetched_at.replace(' ', 'T')}Z`) };
  } catch {
    return null;
  }
}

function store(key, data) {
  db.run(
    `INSERT INTO intel_cache (key, json, fetched_at) VALUES (?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(key) DO UPDATE SET json = excluded.json, fetched_at = excluded.fetched_at`,
    [key, JSON.stringify(data)]
  );
}

/**
 * A page's parsed data: { data, cached, stale } or { data: null, notFound } when EDHREC has no such
 * page. Throws only when the page can't be fetched and nothing is cached.
 */
async function getPage(path, parse, { cachedOnly = false } = {}) {
  const key = `edhrec:${path}`;
  const hit = cached(key);
  if (hit && hit.age < TTL_MS) return { data: hit.data, cached: true };
  // Background work (deck list scores) reads only what's already here
  if (cachedOnly) return hit ? { data: hit.data, cached: true, stale: true } : { data: null, skipped: true };
  try {
    const data = await throttled(async () => {
      const response = await fetch(`${BASE}/${path}.json`, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(20000),
      });
      if (response.status === 403 || response.status === 404) return { notFound: true };
      if (!response.ok) throw new Error(`EDHREC answered ${response.status}`);
      return { parsed: parse(await response.json()) };
    });
    if (data.notFound) {
      if (hit) return { data: hit.data, cached: true, stale: true };
      return { data: null, notFound: true };
    }
    store(key, data.parsed);
    return { data: data.parsed, cached: false };
  } catch (error) {
    if (hit) return { data: hit.data, cached: true, stale: true };
    throw new Error(`Couldn't reach EDHREC: ${error.message}`);
  }
}

/** A commander's recommendations (see parseCommanderPage). `cachedOnly` never goes to the network. */
export function getCommanderPage(slug, { cachedOnly = false } = {}) {
  return getPage(`commanders/${slug}`, parseCommanderPage, { cachedOnly });
}

/** A commander's average deck (see parseAverageDeck). */
export function getAverageDeck(slug) {
  return getPage(`average-decks/${slug}`, parseAverageDeck);
}

/** The most-built commanders of the past two years. */
export function getTopCommanders() {
  return getPage('commanders/year', parseTopCommanders);
}

/** A card's page: similar cards and what it's played with (see parseCardPage). */
export function getCardPage(slug) {
  return getPage(`cards/${slug}`, parseCardPage);
}
