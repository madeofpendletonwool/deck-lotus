/**
 * Deck health: scores a deck (power level, mana base, deck health, card evaluations; the logic is
 * in shared/deckHealth.js), caches the report per deck in deck_health, finds cards for a role the
 * deck is short of, and fetches "similar" and "played together" cards from EDHREC.
 *
 * External data, both optional (everything degrades to rules-text-only scoring):
 *   - EDHREC commander page (edhrecService.getCommanderPage): inclusion and synergy per card, for
 *     card evaluation, synergy and ranking "Find cards". Cached a week in intel_cache.
 *   - EDHREC card page (edhrecService.getCardPage): `similar` and the cards it's played with.
 *   - Commander Spellbook combos already synced locally (spellbookService): complete combos count
 *     as win conditions and toward power level.
 * Endpoints, response shapes and rate limits are documented in src/services/edhrecService.js and
 * src/services/spellbookService.js.
 */
import { createHash } from 'crypto';
import db from '../db/connection.js';
import { BOARD_SQL } from '../db/ownership.js';
import { ownedDeck, ownershipOf, printingsFor, resolveNames } from './deckIntelService.js';
import { getCommanderPage, getCardPage } from './edhrecService.js';
import { getComboStatus, matchCards, loadVariants } from './spellbookService.js';
import { nameKey, fitsColors } from '../utils/spellbook.js';
import { commanderSlug, commanderUrl, slugify, cardUrl } from '../utils/edhrec.js';
import { analyzeDeck, summarizeAnalysis } from '../../shared/deckHealth.js';
import { healthRoles, HEALTH_ROLES } from '../../shared/healthRoles.js';
import { resolveRules, isCubeFormat, isBasicLand } from '../../shared/formats.js';
import { deckIdentity, allowedIn, fitsIdentity } from '../../shared/collection.js';
import { hasBrackets } from '../../shared/brackets.js';
import { attachBrackets } from './bracketService.js';

const REPORT_VERSION = 3; // Bump when the report changes shape or scoring, so cached reports are redone
const POOL_LIMIT = 8000;
const badRequest = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });

/** A deck's cards with everything the scoring reads. */
function healthRows(deckId) {
  return db.all(
    `SELECT dc.id AS deck_card_id, dc.quantity, dc.is_sideboard, dc.is_commander, ${BOARD_SQL} AS board_type, dc.printing_id,
            p.card_id, p.image_url, c.name, c.type_line, c.mana_cost, c.cmc, c.color_identity, c.legalities,
            c.oracle_text, c.layout, c.edhrec_rank, c.power, c.toughness, c.keywords, c.subtypes
     FROM deck_cards dc
     JOIN printings p ON dc.printing_id = p.id
     JOIN cards c ON p.card_id = c.id
     WHERE dc.deck_id = ?`,
    [deckId]
  );
}

/** What the report depends on: the mainboard, the format and its settings. */
export function deckSignature(deck, rows) {
  const main = rows
    .filter((r) => r.board_type === 'mainboard')
    .map((r) => `${r.card_id}:${r.quantity}:${r.is_commander ? 1 : 0}`)
    .sort()
    .join('|');
  const settings = typeof deck.settings === 'string' ? deck.settings : JSON.stringify(deck.settings || {});
  // The bracket bounds the power score, so picking one by hand (or a new estimate) redoes the report
  const bracket = bracketFor(deck)?.bracket ?? '';
  return createHash('sha1').update(`v${REPORT_VERSION}#${deck.format || ''}#${settings}#${main}#b${bracket}`).digest('hex');
}

/** EDHREC data for a deck's commanders: { map, meta } (map null when there's none). */
async function edhrecFor(rules, rows, { network = true } = {}) {
  const commanders = rows.filter((r) => r.board_type === 'mainboard' && r.is_commander);
  if (!rules?.commander || !commanders.length) return { map: null, meta: null };
  const names = [...new Set(commanders.map((c) => c.name))];
  const slug = commanderSlug(names);
  const meta = { slug, url: commanderUrl(slug), names };
  try {
    const page = await getCommanderPage(slug, { cachedOnly: !network });
    if (page.skipped) return { map: null, meta: { ...meta, skipped: true } };
    if (page.notFound || !page.data) return { map: null, meta: { ...meta, error: 'EDHREC has no page for this commander yet' } };
    const map = new Map(page.data.cards.map((c) => [c.name, { synergy: c.synergy, inclusion: c.inclusion, list: c.list }]));
    // Double-faced cards: EDHREC names them by the full name, decks may use either
    for (const c of page.data.cards) if (c.name.includes(' // ')) map.set(c.name.split(' // ')[0], map.get(c.name));
    return { map, meta: { ...meta, decks: page.data.decks, stale: !!page.stale } };
  } catch (error) {
    return { map: null, meta: { ...meta, error: error.message } };
  }
}

/** Complete Commander Spellbook combos in the mainboard that fit the deck's colors. */
function combosFor(rows, rules, colors) {
  if (!getComboStatus().count) return [];
  const main = rows.filter((r) => r.board_type === 'mainboard');
  const have = new Map();
  const commanders = new Set();
  for (const r of main) {
    const key = nameKey(r.name);
    have.set(key, (have.get(key) || 0) + r.quantity);
    if (r.is_commander) commanders.add(key);
  }
  if (!have.size) return [];
  const match = matchCards(have, rules?.commander ? commanders : new Set());
  return [...loadVariants(match.included).values()]
    .filter((v) => !colors || fitsColors(v.identity, colors))
    .sort((a, b) => (b.popularity || 0) - (a.popularity || 0))
    .slice(0, 25)
    .map((v) => ({ id: v.id, cards: v.cards.map((c) => c.name), produces: (v.produces || []).slice?.(0, 3).join(', ') || null, bracket: v.bracket || null }));
}

/**
 * The deck's Commander bracket (the one picked by hand, else the estimate; see bracketService.js),
 * or null. Power level stays inside that bracket's band. A stale estimate is worked out again
 * locally, never over the network.
 */
function bracketFor(deck) {
  if (!deck?.id || !hasBrackets(deck.format)) return null;
  try {
    const holder = { id: deck.id, format: deck.format };
    attachBrackets(holder);
    return holder.bracket?.effective ? { bracket: holder.bracket.effective } : null;
  } catch (error) {
    console.error(`Bracket for deck ${deck.id} failed:`, error.message);
    return null;
  }
}

async function compute(deck, rows, { network = true } = {}) {
  const rules = resolveRules(deck.format, deck.settings);
  const ident = deckIdentity(rows, rules);
  const edhrec = await edhrecFor(rules, rows, { network });
  const combos = combosFor(rows, rules, ident.colors);
  const bracket = bracketFor(deck);
  return analyzeDeck(deck, rows, { edhrec: edhrec.map, edhrecMeta: edhrec.meta, combos, bracket, seed: 1 });
}

function store(deckId, signature, report) {
  const summary = summarizeAnalysis(report);
  db.run(
    `INSERT INTO deck_health (deck_id, signature, global_score, power_score, manabase_score, health_score, summary, report, computed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(deck_id) DO UPDATE SET signature = excluded.signature, global_score = excluded.global_score,
       power_score = excluded.power_score, manabase_score = excluded.manabase_score, health_score = excluded.health_score,
       summary = excluded.summary, report = excluded.report, computed_at = excluded.computed_at`,
    [deckId, signature, summary?.global ?? null, summary?.power ?? null, summary?.manabase ?? null, summary?.health ?? null,
      summary ? JSON.stringify(summary) : null, JSON.stringify(report)]
  );
}

/**
 * A deck's health report, from the cache when the deck hasn't changed. `refresh` recomputes.
 * Adds { cached, computed_at } to the report.
 */
export async function getDeckHealth(deckId, userId, { refresh = false } = {}) {
  const deck = ownedDeck(deckId, userId);
  if (isCubeFormat(deck.format)) return { version: REPORT_VERSION, applicable: false, reason: 'Cubes have their own insights.' };
  const rows = healthRows(deck.id);
  const signature = deckSignature(deck, rows);
  if (!refresh) {
    const row = db.get(`SELECT signature, report, computed_at FROM deck_health WHERE deck_id = ?`, [deck.id]);
    if (row && row.signature === signature) {
      try {
        const report = JSON.parse(row.report);
        // Scored in the background without EDHREC: worth one more try now that someone's looking
        if (!report?.edhrec?.skipped) return { ...report, cached: true, computed_at: row.computed_at };
      } catch {
        // Recompute below
      }
    }
  }
  const report = await compute(deck, rows, { network: true });
  store(deck.id, signature, report);
  return { ...report, cached: false, computed_at: new Date().toISOString().replace('T', ' ').slice(0, 19) };
}

const backgroundJobs = new Set();

/**
 * Scores for the deck list: { scores: { [deckId]: { global, power, powerTier, manabase, health,
 * stale, computed_at } } }. Decks never scored, or changed since, are scored in the background
 * (EDHREC from cache only, up to `limit` a call) and show up on the next load.
 */
export function getHealthSummaries(userId, { background = true, limit = 25 } = {}) {
  const rows = db.all(
    `SELECT d.id, d.format, d.updated_at, dh.summary, dh.computed_at,
            CASE WHEN dh.deck_id IS NULL THEN 1 WHEN d.updated_at > dh.computed_at THEN 1
                 -- A bracket picked by hand since bounds the power score differently
                 WHEN EXISTS (SELECT 1 FROM deck_brackets b WHERE b.deck_id = d.id AND b.chosen_at > dh.computed_at) THEN 1
                 ELSE 0 END AS stale
     FROM decks d LEFT JOIN deck_health dh ON dh.deck_id = d.id
     WHERE d.user_id = ?`,
    [userId]
  );
  const scores = {};
  const todo = [];
  for (const r of rows) {
    if (isCubeFormat(r.format)) continue;
    if (r.summary) {
      try {
        scores[r.id] = { ...JSON.parse(r.summary), stale: !!r.stale, computed_at: r.computed_at };
      } catch {
        // Rescored below
      }
    }
    if (r.stale) todo.push(r.id);
  }
  if (background && todo.length && !backgroundJobs.has(userId)) {
    backgroundJobs.add(userId);
    setImmediate(async () => {
      try {
        for (const id of todo.slice(0, limit)) {
          try {
            const deck = ownedDeck(id, userId);
            const deckRows = healthRows(id);
            if (!deckRows.length) continue;
            store(id, deckSignature(deck, deckRows), await compute(deck, deckRows, { network: false }));
          } catch (error) {
            console.error(`Deck health: scoring deck ${id} failed:`, error.message);
          }
        }
      } finally {
        backgroundJobs.delete(userId);
      }
    });
  }
  return { scores, pending: todo.length };
}

// ==== Find cards for a role ======================================================================

const roleCache = new Map(); // card_id → Set of health roles (card text doesn't change between imports)
function rolesOfCard(card) {
  let roles = roleCache.get(card.card_id);
  if (!roles) {
    roles = healthRoles(card);
    if (roleCache.size > 60000) roleCache.clear();
    roleCache.set(card.card_id, roles);
  }
  return roles;
}

const POOL_COLUMNS = `c.id AS card_id, c.name, c.type_line, c.mana_cost, c.cmc, c.color_identity, c.legalities, c.oracle_text,
  c.layout, c.edhrec_rank, c.power, c.toughness, c.keywords`;

/** The roles "Find cards" can search for: the health roles plus 'interaction' (any answer). */
export const FIND_ROLES = [...HEALTH_ROLES.map((r) => r.id), 'interaction'];
const ROLE_GROUPS = { interaction: ['removal', 'sweeper', 'counter', 'discard'] };

/**
 * Cards for a role the deck wants more of: legal in its format, inside its color identity, not
 * already in it. Ranked by EDHREC for this commander (inclusion + synergy) when there's a page,
 * then by EDHREC rank. Each marked with what you own.
 * Options: limit (default 40), owned ('all' | 'owned' | 'free'), maxMv.
 */
export async function findRoleCards(deckId, userId, role, { limit = 40, owned = 'all', maxMv = null } = {}) {
  if (!FIND_ROLES.includes(role)) throw badRequest(`Unknown role: ${role}`);
  const deck = ownedDeck(deckId, userId);
  const rules = resolveRules(deck.format, deck.settings);
  const rows = healthRows(deck.id);
  const ident = deckIdentity(rows, rules);
  const inDeck = new Set(rows.filter((r) => r.board_type !== 'maybeboard').map((r) => r.card_id));
  const wanted = ROLE_GROUPS[role] || [role];
  const edhrec = await edhrecFor(rules, rows, { network: true });

  const legality = rules?.legality ? rules.legality.replace(/[^a-z]/gi, '') : null;
  const pool = db.all(
    `SELECT ${POOL_COLUMNS} FROM cards c
     WHERE c.edhrec_rank IS NOT NULL
       AND COALESCE(c.layout, '') NOT IN ('reversible_card', 'art_series', 'token', 'double_faced_token', 'emblem')
       ${legality ? `AND json_extract(c.legalities, '$.${legality}') IN ('Legal', 'Restricted')` : ''}
     ORDER BY c.edhrec_rank LIMIT ${POOL_LIMIT}`
  );
  // EDHREC's picks for this commander, even past the rank cut-off
  if (edhrec.map) {
    const seen = new Set(pool.map((c) => c.name));
    const extra = resolveNames([...edhrec.map.keys()].filter((n) => !seen.has(n) && !n.includes(' // ')));
    for (const c of extra.values()) if (!seen.has(c.name)) pool.push(c);
  }

  const fits = (card) => !inDeck.has(card.card_id) && !isBasicLand(card) && allowedIn(card, rules) && fitsIdentity(card, ident.colors)
    && (maxMv == null || (Number(card.cmc) || 0) <= maxMv);
  let found = pool.filter((c) => fits(c) && wanted.some((r) => rolesOfCard(c).has(r)));
  const signal = (c) => edhrec.map?.get(c.name) || null;
  found.sort((a, b) => {
    const sa = signal(a);
    const sb = signal(b);
    if (!!sa !== !!sb) return sa ? -1 : 1;
    if (sa && sb) return (sb.inclusion + Math.max(0, sb.synergy)) - (sa.inclusion + Math.max(0, sa.synergy));
    return (a.edhrec_rank || 1e9) - (b.edhrec_rank || 1e9);
  });

  const ids = found.slice(0, 400).map((c) => c.card_id);
  const owners = ownershipOf(userId, ids);
  if (owned === 'owned') found = found.filter((c) => (owners.get(c.card_id)?.owned || 0) > 0);
  if (owned === 'free') found = found.filter((c) => (owners.get(c.card_id)?.free || 0) > 0);
  found = found.slice(0, Math.min(100, Math.max(1, Number(limit) || 40)));
  const printings = printingsFor(userId, found.map((c) => c.card_id));

  return {
    role,
    roles: wanted,
    colors: ident.colors,
    format: deck.format,
    legality: rules?.label || null,
    ranking: edhrec.map ? 'edhrec' : 'rank',
    edhrec: edhrec.meta,
    cards: found.map((c) => {
      const own = owners.get(c.card_id) || { owned: 0, free: 0, decks: [] };
      const pr = printings.get(c.card_id) || {};
      const sig = signal(c);
      return {
        card_id: c.card_id,
        name: c.name,
        type_line: c.type_line,
        mana_cost: c.mana_cost,
        cmc: c.cmc,
        edhrec_rank: c.edhrec_rank,
        synergy: sig?.synergy ?? null,
        inclusion: sig?.inclusion ?? null,
        roles: [...rolesOfCard(c)],
        owned: own.owned,
        free: own.free,
        decks: own.decks,
        price: pr.price ?? null,
        printing_id: pr.printing_id ?? null,
        image_url: pr.image_url ?? null,
      };
    }),
  };
}

// ==== Similar and played together ================================================================

/**
 * For one card: EDHREC's similar cards and the cards it's most played with, kept to what this deck
 * can play, each marked in-deck / owned and with this commander's EDHREC numbers when listed.
 */
export async function getRelatedCards(deckId, userId, cardId, { limit = 24 } = {}) {
  const deck = ownedDeck(deckId, userId);
  const card = db.get(`SELECT id AS card_id, name FROM cards WHERE id = ?`, [cardId]);
  if (!card) throw badRequest('Card not found', 404);
  const rules = resolveRules(deck.format, deck.settings);
  const rows = healthRows(deck.id);
  const ident = deckIdentity(rows, rules);
  const inDeck = new Set(rows.filter((r) => r.board_type !== 'maybeboard').map((r) => r.card_id));
  const slug = slugify(card.name);
  const out = { card: { ...card, url: cardUrl(slug) }, similar: [], playedWith: [], error: null };

  let page = null;
  try {
    const res = await getCardPage(slug);
    if (res.notFound || !res.data) out.error = 'EDHREC has no page for this card';
    else page = res.data;
  } catch (error) {
    out.error = error.message;
  }
  if (!page) return out;
  out.decks = page.decks;
  out.inclusion = page.inclusion;
  const edhrec = await edhrecFor(rules, rows, { network: false });

  const names = [...page.similar, ...page.playedWith.map((p) => p.name)];
  const local = resolveNames(names);
  const fits = (c) => c && allowedIn(c, rules) && fitsIdentity(c, ident.colors);
  const pick = (list, extra) => list.map((n) => (typeof n === 'string' ? { name: n } : n))
    .map((n) => ({ ...n, local: local.get(n.name) }))
    .filter((n) => fits(n.local) && !isBasicLand(n.local) && n.local.card_id !== card.card_id)
    .slice(0, limit)
    .map((n) => ({ ...extra(n), card: n.local }));
  const similar = pick(page.similar, () => ({}));
  const played = pick(page.playedWith, (n) => ({ lift: n.lift, inclusion: n.inclusion }));
  const ids = [...similar, ...played].map((x) => x.card.card_id);
  const owners = ownershipOf(userId, ids);
  const printings = printingsFor(userId, ids);
  const shape = (x) => {
    const c = x.card;
    const own = owners.get(c.card_id) || { owned: 0, free: 0 };
    const pr = printings.get(c.card_id) || {};
    const sig = edhrec.map?.get(c.name);
    return {
      card_id: c.card_id,
      name: c.name,
      type_line: c.type_line,
      mana_cost: c.mana_cost,
      cmc: c.cmc,
      in_deck: inDeck.has(c.card_id),
      owned: own.owned,
      free: own.free,
      lift: x.lift ?? null,
      inclusion: x.inclusion ?? null,
      commander_inclusion: sig?.inclusion ?? null,
      commander_synergy: sig?.synergy ?? null,
      price: pr.price ?? null,
      printing_id: pr.printing_id ?? null,
      image_url: pr.image_url ?? null,
    };
  };
  out.similar = similar.map(shape);
  out.playedWith = played.map(shape);
  return out;
}

