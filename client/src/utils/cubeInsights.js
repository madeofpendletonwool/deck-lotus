/**
 * Cube checks that need no play data: what each card does (roles and answers read from its rules
 * text), how much colored mana each color asks for, archetype support, near-duplicate cards, how
 * the cube has changed over time, and how it compares with another list.
 *
 * Pure, so it can be unit tested. Reading rules text is approximate on purpose: it is a starting
 * point the owner corrects with tags, not a rules engine.
 */
import {
  COLORS,
  COLOR_CATEGORIES,
  GUILDS,
  colorsOf,
  colorKey,
  colorCategoryOf,
  defaultColorCategory,
  frontType,
  isLand,
  tagsOf,
  manaValue,
  tokensMade,
  analyzeCube,
  cubeCards,
} from './cube.js';
import { parseManaCost, recommendedSources } from './manaMath.js';
import { rulesText, answersOf, detectRoles, roleForTag, ROLES, ANSWER_TARGETS } from '../../../shared/cardRoles.js';

const qtyOf = (card) => Math.max(0, Number(card.quantity ?? 1) || 0);
const sumQty = (list) => list.reduce((s, c) => s + qtyOf(c), 0);

// ---- Reading rules text ----------------------------------------------------------------------
// Role and answer detection lives in shared/cardRoles.js so the server can use it too (the
// new-card watch scores new cards against your decks). Re-exported here for existing callers.
export { rulesText, ANSWER_TARGETS, answersOf, ROLES, roleForTag, detectRoles } from '../../../shared/cardRoles.js';

/**
 * Roles after the owner's corrections: a tag naming a role ("removal") adds it, "not:removal"
 * or "-removal" takes it away.
 */
export function rolesOf(card) {
  const roles = detectRoles(card);
  for (const tag of tagsOf(card)) {
    const neg = String(tag).match(/^\s*(?:not:|-|!)\s*(.+)$/i);
    if (neg) {
      const role = roleForTag(neg[1]);
      if (role) roles.delete(role);
      continue;
    }
    const role = roleForTag(tag);
    if (role) roles.add(role);
  }
  return roles;
}

const COLOR_COLUMNS = ['W', 'U', 'B', 'R', 'G', 'M', 'H', 'C', 'L'];

/**
 * Roles and answers per color category, with the cards behind every count.
 * Gold and hybrid cards also count toward each of their colors in `byColor`, since a white deck
 * can play an Orzhov removal spell.
 */
export function analyzeRoles(cards) {
  const pool = cubeCards(cards);
  const cell = () => ({ count: 0, cards: [] });
  const roles = Object.fromEntries(ROLES.map((r) => [r.id, Object.fromEntries(COLOR_COLUMNS.map((c) => [c, cell()]))]));
  const answers = Object.fromEntries(ANSWER_TARGETS.map((t) => [t.id, Object.fromEntries(COLORS.map((c) => [c, { count: 0, instant: 0, cards: [] }]))]));
  const answerColorless = Object.fromEntries(ANSWER_TARGETS.map((t) => [t.id, { count: 0, instant: 0, cards: [] }]));
  const perColor = Object.fromEntries(COLORS.map((c) => [c, { cards: 0, threats: 0, answers: 0 }]));

  for (const card of pool) {
    const n = qtyOf(card);
    const category = colorCategoryOf(card);
    const cardRoles = rolesOf(card);
    for (const role of cardRoles) {
      roles[role][category].count += n;
      roles[role][category].cards.push(card);
    }
    const colors = category === 'L' ? [] : colorsOf(card);
    const cardAnswers = answersOf(card);
    // Tags can say a card is or isn't removal; follow them for the coverage grid too
    const answerish = ['removal', 'sweeper', 'counter', 'discard', 'graveyard-hate'].some((r) => cardRoles.has(r));
    const targets = new Map();
    if (answerish) {
      for (const a of cardAnswers) {
        const prev = targets.get(a.target);
        targets.set(a.target, prev || a.instant);
      }
    }
    for (const [target, instant] of targets) {
      const buckets = colors.length ? colors.map((c) => answers[target][c]) : [answerColorless[target]];
      for (const b of buckets) {
        b.count += n;
        if (instant) b.instant += n;
        b.cards.push(card);
      }
    }
    for (const c of colors) {
      perColor[c].cards += n;
      if (cardRoles.has('threat')) perColor[c].threats += n;
      if (answerish) perColor[c].answers += n;
    }
  }
  return { roles, answers, answerColorless, perColor };
}

// ---- Mana demand -----------------------------------------------------------------------------

/** How many sources of a color a card wants, in a 40-card deck with 17 lands, to cast on curve. */
export const LIMITED_DECK = { deckSize: 40, lands: 17 };

const sourceCache = new Map();
export function sourcesNeeded(need, turn) {
  const key = `${need}|${turn}`;
  if (!sourceCache.has(key)) {
    const n = recommendedSources({ ...LIMITED_DECK, need, turn: Math.min(turn, 12) });
    sourceCache.set(key, n ?? LIMITED_DECK.lands + 1);
  }
  return sourceCache.get(key);
}

/** Buckets for how committed to a color a card makes you. */
export const DEMAND_BUCKETS = [
  { id: 'splash', label: 'Splash', max: 6, note: '6 or fewer sources: a splash can cast it on curve' },
  { id: 'light', label: 'Light', max: 8, note: '7–8 sources: comfortable as the second color' },
  { id: 'main', label: 'Main color', max: 10, note: '9–10 sources: wants to be a main color' },
  { id: 'heavy', label: 'Heavy', max: Infinity, note: '11 or more: nearly mono-color' },
];
export function demandBucket(sources) {
  return DEMAND_BUCKETS.find((b) => sources <= b.max).id;
}

/**
 * For each color: how many sources its cards want (Karsten's 90% on curve, 40 cards, 17 lands).
 * Hybrid and Phyrexian symbols need no particular source, so they don't count.
 * Also the gold cards per pair that ask for a lot of both colors.
 */
export function analyzeManaDemand(cards) {
  const pool = cubeCards(cards).filter((c) => !isLand(c));
  const colors = Object.fromEntries(COLORS.map((c) => [c, {
    cards: 0,
    buckets: Object.fromEntries(DEMAND_BUCKETS.map((b) => [b.id, { count: 0, cards: [] }])),
    totalSources: 0,
    pips: { 1: 0, 2: 0, 3: 0 },
  }]));
  const pairs = Object.fromEntries(GUILDS.map((g) => [g.id, { gold: 0, hard: [] }]));

  for (const card of pool) {
    const n = qtyOf(card);
    const cost = parseManaCost(card.mana_cost);
    const turn = Math.max(1, cost.mv + (cost.x ? 1 : 0));
    const needs = {};
    for (const c of COLORS) {
      const pips = cost.pips[c];
      if (!pips) continue;
      const sources = sourcesNeeded(pips, turn);
      needs[c] = sources;
      const entry = colors[c];
      entry.cards += n;
      entry.totalSources += sources * n;
      entry.pips[Math.min(3, pips)] += n;
      const bucket = entry.buckets[demandBucket(sources)];
      bucket.count += n;
      bucket.cards.push({ card, sources, pips });
    }
    const colored = Object.keys(needs);
    if (colored.length === 2) {
      const pair = GUILDS.find((g) => colorKey(g.id.split('')) === colorKey(colored));
      if (pair) {
        const total = needs[colored[0]] + needs[colored[1]];
        pairs[pair.id].gold += n;
        // Both halves at "main color" or more can't share 17 lands without fixing
        if (total > LIMITED_DECK.lands) pairs[pair.id].hard.push({ card, needs, total });
      }
    }
  }
  for (const entry of Object.values(colors)) {
    entry.avgSources = entry.cards ? entry.totalSources / entry.cards : 0;
    entry.splashable = entry.cards ? entry.buckets.splash.count / entry.cards : 0;
    for (const b of Object.values(entry.buckets)) b.cards.sort((x, y) => y.sources - x.sources || x.card.name.localeCompare(y.card.name));
  }
  for (const p of Object.values(pairs)) p.hard.sort((x, y) => y.total - x.total);
  return { colors, pairs };
}

// ---- Archetypes ------------------------------------------------------------------------------

/** The ten pairs as a starting list, for cubes that haven't named their archetypes. */
export function defaultArchetypes() {
  return GUILDS.map((g) => ({ name: g.name, colors: g.id }));
}

/** Clean archetypes from settings: [{ name, colors }] with WUBRG-ordered colors. */
export function normalizeArchetypes(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  return list
    .map((a) => ({ name: String(a?.name || '').trim().slice(0, 40), colors: colorKey(String(a?.colors || '').toUpperCase().split('')) }))
    .filter((a) => a.name && !seen.has(a.name.toLowerCase()) && seen.add(a.name.toLowerCase()));
}

const ENABLER_TAGS = new Set(['enabler', 'enablers']);
const PAYOFF_TAGS = new Set(['payoff', 'payoffs']);

/**
 * Support for each archetype. A card belongs to an archetype when it carries a tag with the
 * archetype's name. "payoff" and "enabler" tags split them further.
 * Also lists gold cards that don't point at any archetype in their colors.
 */
export function analyzeArchetypes(cards, archetypes) {
  const pool = cubeCards(cards);
  const list = normalizeArchetypes(archetypes);
  const byName = new Map(list.map((a) => [a.name.toLowerCase(), a]));
  const results = list.map((a) => ({
    ...a,
    cards: [],
    count: 0,
    onColor: 0,
    offColor: [],
    creatures: 0,
    cheap: 0,
    payoffs: 0,
    enablers: 0,
    removalInColors: 0,
    goldInColors: 0,
  }));
  const resultOf = new Map(results.map((r) => [r.name.toLowerCase(), r]));
  const untaggedGold = [];
  const offPair = [];

  for (const card of pool) {
    const n = qtyOf(card);
    const tags = tagsOf(card).map((t) => t.toLowerCase());
    const cardColors = colorsOf(card);
    const archTags = tags.filter((t) => byName.has(t));
    const roles = rolesOf(card);
    for (const tag of archTags) {
      const r = resultOf.get(tag);
      const inColors = cardColors.every((c) => r.colors.includes(c));
      r.cards.push(card);
      r.count += n;
      if (inColors) r.onColor += n;
      else r.offColor.push(card);
      if (/\bCreature\b/.test(frontType(card))) r.creatures += n;
      if (!isLand(card) && manaValue(card) <= 2) r.cheap += n;
      if (tags.some((t) => PAYOFF_TAGS.has(t))) r.payoffs += n;
      if (tags.some((t) => ENABLER_TAGS.has(t))) r.enablers += n;
    }
    // Context: what the archetype's colors offer whether tagged or not
    for (const r of results) {
      if (!r.colors || isLand(card)) continue;
      const inColors = cardColors.length > 0 && cardColors.every((c) => r.colors.includes(c));
      if (!inColors) continue;
      if (roles.has('removal') || roles.has('sweeper')) r.removalInColors += n;
      if (cardColors.length >= 2 && colorKey(cardColors) === r.colors) r.goldInColors += n;
    }
    // Gold cards are signposts: they should point somewhere
    if (!isLand(card) && cardColors.length >= 2 && colorCategoryOf(card) !== 'H') {
      if (!archTags.length) untaggedGold.push(card);
      else if (!archTags.some((t) => cardColors.every((c) => byName.get(t).colors.includes(c)))) offPair.push(card);
    }
  }

  const counts = results.map((r) => r.count).sort((a, b) => a - b);
  const median = counts.length ? counts[Math.floor(counts.length / 2)] : 0;
  for (const r of results) r.thin = median > 0 && r.count < median * 0.6;
  return { archetypes: results, median, untaggedGold, offPair };
}

// ---- Near-duplicates -------------------------------------------------------------------------

const STOP = new Set(['a', 'an', 'the', 'of', 'to', 'and', 'or', 'it', 'its', 'you', 'your', 'that', 'this', 'on', 'in', 'is', 'for', 'with', 'from', 'as', 'at', 'by', 'be', 'if', 'may']);

function shingles(card) {
  const words = rulesText(card)
    .replace(/\{[^}]+\}/g, (s) => ` ${s.replace(/[{}]/g, '').replace(/^\d+$/, 'n')}sym `)
    .replace(/\b\d+\b/g, 'n')
    .replace(/[+-]n\/[+-]n/g, ' pt ')
    .split(/[^a-z~/]+/)
    .filter((w) => w && !STOP.has(w));
  const set = new Set();
  for (let i = 0; i < words.length - 1; i++) set.add(`${words[i]} ${words[i + 1]}`);
  if (words.length === 1) set.add(words[0]);
  return set;
}

/**
 * How alike two shingle sets are. Plain Jaccard, or most of the smaller card's text appearing in
 * the larger one (Duress inside Humiliate, which adds a rider), whichever is higher. The second
 * only counts for cards with enough text, or every cantrip would match every card that draws.
 */
function similarity(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  const [small, big] = a.size < b.size ? [a, b] : [b, a];
  for (const x of small) if (big.has(x)) inter++;
  const jaccard = inter / (a.size + b.size - inter);
  // Needs some plain overlap too, or groups chain through loosely related cards
  const contained = small.size >= 6 && jaccard >= 0.3 ? (inter / small.size) * 0.8 : 0;
  return Math.max(jaccard, contained);
}

/**
 * Groups of cards whose rules text says nearly the same thing (numbers and mana symbols aside),
 * like Duress and Humiliate, or Shock and Lightning Bolt. Same card type only. Lands and cards
 * with very little text are left out unless asked for, since cycles of lands always match.
 */
export function findNearDuplicates(cards, { threshold = 0.55, includeLands = false } = {}) {
  const pool = cubeCards(cards).filter((c) => includeLands || !isLand(c));
  const items = pool
    .map((card) => ({ card, sh: shingles(card), type: (frontType(card).match(/\b(Creature|Planeswalker|Instant|Sorcery|Artifact|Enchantment|Land|Battle)\b/g) || []).sort().join(' ') }))
    .filter((x) => x.sh.size >= 3);

  const parent = items.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const pairs = [];
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      if (items[i].type !== items[j].type) continue;
      const s = similarity(items[i].sh, items[j].sh);
      if (s >= threshold) {
        pairs.push({ a: i, b: j, s });
        parent[find(i)] = find(j);
      }
    }
  }
  const groups = new Map();
  for (const p of pairs) {
    const root = find(p.a);
    if (!groups.has(root)) groups.set(root, { members: new Set(), best: 0, pairs: [] });
    const g = groups.get(root);
    g.members.add(p.a).add(p.b);
    g.best = Math.max(g.best, p.s);
    g.pairs.push(p);
  }
  return [...groups.values()]
    .map((g) => ({
      cards: [...g.members].map((i) => items[i].card).sort((x, y) => manaValue(x) - manaValue(y) || x.name.localeCompare(y.name)),
      similarity: g.best,
      average: g.pairs.reduce((s, p) => s + p.s, 0) / g.pairs.length,
    }))
    .sort((x, y) => y.similarity - x.similarity || y.cards.length - x.cards.length);
}

// ---- Change over time ------------------------------------------------------------------------

/** SQLite timestamps are UTC with no zone marker. */
export function parseTimestamp(value) {
  if (!value) return null;
  if (value instanceof Date) return value;
  const s = String(value);
  return new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s.replace(' ', 'T')}Z`);
}

const monthKey = (date) => `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;

/**
 * Adds and cuts per color category, overall and per month, from the change history. A cut card's
 * category comes from its card data (or the hand-set category, if it's still in the cube).
 * churn = cuts ÷ the category's current size: how much of it has been swapped out.
 * Only the main cube counts; maybeboard moves are just consideration.
 * Limit to changes after a saved version with afterId (its last_change_id), or since a time.
 */
export function analyzeChurn(changes, cards, { since = null, afterId = null } = {}) {
  const pool = cubeCards(cards);
  const current = Object.fromEntries(COLOR_CATEGORIES.map((c) => [c.id, 0]));
  const categoryByName = new Map();
  for (const card of pool) {
    const cat = colorCategoryOf(card);
    current[cat] += qtyOf(card);
    categoryByName.set(card.name.toLowerCase(), cat);
  }
  const blank = () => Object.fromEntries(COLOR_CATEGORIES.map((c) => [c.id, { added: 0, cut: 0 }]));
  const totals = blank();
  const months = new Map();
  const sinceDate = since ? parseTimestamp(since) : null;
  let first = null;
  let last = null;
  let count = 0;

  for (const change of changes || []) {
    if ((change.board_type || 'mainboard') !== 'mainboard') continue;
    const when = parseTimestamp(change.created_at);
    if (!when || Number.isNaN(when.getTime())) continue;
    // A version's change id is exact; its timestamp only has whole seconds
    if (afterId != null && change.id != null) {
      if (change.id <= afterId) continue;
    } else if (sinceDate && when < sinceDate) continue;
    const cat = categoryByName.get(String(change.card_name).toLowerCase())
      || (change.type_line || change.colors || change.mana_cost ? defaultColorCategory(change) : 'C');
    const n = Number(change.quantity) || 1;
    const field = change.action === 'add' ? 'added' : 'cut';
    totals[cat][field] += n;
    const key = monthKey(when);
    if (!months.has(key)) months.set(key, blank());
    months.get(key)[cat][field] += n;
    if (!first || when < first) first = when;
    if (!last || when > last) last = when;
    count++;
  }
  const categories = COLOR_CATEGORIES.map((c) => ({
    id: c.id,
    label: c.label,
    current: current[c.id],
    added: totals[c.id].added,
    cut: totals[c.id].cut,
    churn: current[c.id] ? totals[c.id].cut / current[c.id] : 0,
  }));
  return {
    categories,
    months: [...months].sort((a, b) => a[0].localeCompare(b[0])).map(([month, byCat]) => ({ month, byCat })),
    first,
    last,
    count,
  };
}

// ---- Comparing lists -------------------------------------------------------------------------

/** Name key for matching across lists: front face, case and spacing ignored. */
export function nameKey(name) {
  return String(name || '').split(/\s+\/\/?\s+/)[0].trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Compare this cube with another list (a saved version, or someone else's cube).
 * Both are card rows with the usual fields; quantities count.
 */
export function compareCubes(ours, theirs) {
  const mine = cubeCards(ours);
  const other = cubeCards(theirs);
  const mapOf = (list) => {
    const m = new Map();
    for (const card of list) {
      const key = nameKey(card.name);
      const prev = m.get(key);
      if (prev) prev.quantity += qtyOf(card);
      else m.set(key, { card, quantity: qtyOf(card) });
    }
    return m;
  };
  const a = mapOf(mine);
  const b = mapOf(other);
  const onlyOurs = [];
  const onlyTheirs = [];
  let shared = 0;
  for (const [key, x] of a) {
    const y = b.get(key);
    const common = y ? Math.min(x.quantity, y.quantity) : 0;
    shared += common;
    if (x.quantity > common) onlyOurs.push({ ...x.card, quantity: x.quantity - common });
  }
  for (const [key, y] of b) {
    const x = a.get(key);
    const common = x ? Math.min(x.quantity, y.quantity) : 0;
    if (y.quantity > common) onlyTheirs.push({ ...y.card, quantity: y.quantity - common });
  }
  const shapeA = analyzeCube(mine);
  const shapeB = analyzeCube(other);
  const larger = Math.max(shapeA.total, shapeB.total) || 1;
  return {
    ours: shapeA,
    theirs: shapeB,
    shared,
    overlap: shared / larger,
    onlyOurs,
    onlyTheirs,
  };
}

/** A version's stored [[name, quantity]] pairs as rows compareCubes can read, given card data. */
export function versionRows(entries, cardsByName) {
  const rows = [];
  const missing = [];
  for (const [name, quantity] of entries || []) {
    const card = cardsByName.get(nameKey(name));
    if (card) rows.push({ ...card, quantity, board_type: 'mainboard' });
    else missing.push(name);
  }
  return { rows, missing };
}
