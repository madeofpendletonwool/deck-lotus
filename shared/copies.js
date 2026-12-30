/**
 * Copy details: condition, language, purchase price and where each copy is kept.
 *
 * A row of owned_printings is a "stack": identical copies (printing, finish, condition, language)
 * in one place. Ownership everywhere else in the app is still counted per card, by adding up stacks,
 * so these details never change how many copies you own or which deck holds them.
 *
 * All three features are optional, per user, and off by default. Shared by the server and client.
 */

export const CONDITIONS = ['NM', 'LP', 'MP', 'HP', 'DMG'];
export const CONDITION_LABELS = {
  NM: 'Near Mint',
  LP: 'Lightly Played',
  MP: 'Moderately Played',
  HP: 'Heavily Played',
  DMG: 'Damaged',
};
export const DEFAULT_CONDITION = 'NM';

// What a played copy is worth next to a near mint one. Prices from MTGJSON are near mint prices,
// so anything else is an estimate.
export const DEFAULT_CONDITION_MULTIPLIERS = Object.freeze({ NM: 1, LP: 0.85, MP: 0.7, HP: 0.5, DMG: 0.3 });

// Scryfall's language codes, for the languages MTGJSON's foreign data has (card_foreign_data
// stores the names on the right). English isn't in the foreign data; it's the default.
export const LANGUAGES = [
  ['en', 'English'],
  ['es', 'Spanish'],
  ['fr', 'French'],
  ['de', 'German'],
  ['it', 'Italian'],
  ['pt', 'Portuguese (Brazil)'],
  ['ja', 'Japanese'],
  ['ko', 'Korean'],
  ['ru', 'Russian'],
  ['zhs', 'Chinese Simplified'],
  ['zht', 'Chinese Traditional'],
  ['ph', 'Phyrexian'],
];
export const DEFAULT_LANGUAGE = 'en';
const LANGUAGE_CODES = new Set(LANGUAGES.map(([code]) => code));
export const languageName = (code) => LANGUAGES.find(([c]) => c === code)?.[1] || String(code || '').toUpperCase();

export const LOCATION_KINDS = [
  ['binder', 'Binder'],
  ['box', 'Box'],
  ['deck_box', 'Deck box'],
  ['other', 'Other'],
];
const KIND_SET = new Set(LOCATION_KINDS.map(([k]) => k));
export const isLocationKind = (kind) => KIND_SET.has(kind);

export const DEFAULT_BULK_THRESHOLD = 2;

export const DEFAULT_COPY_SETTINGS = Object.freeze({
  trackCondition: false,
  trackPurchasePrice: false,
  trackLocations: false,
  conditionMultipliers: DEFAULT_CONDITION_MULTIPLIERS,
  bulkThreshold: DEFAULT_BULK_THRESHOLD,
});

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

/** Settings from storage or a request, with anything missing or out of range set to the default. */
export function normalizeCopySettings(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const multipliers = { ...DEFAULT_CONDITION_MULTIPLIERS };
  for (const c of CONDITIONS) {
    const v = Number(src.conditionMultipliers?.[c]);
    if (src.conditionMultipliers?.[c] != null && Number.isFinite(v)) multipliers[c] = clamp(Math.round(v * 100) / 100, 0, 1);
  }
  multipliers.NM = 1;
  const threshold = Number(src.bulkThreshold);
  return {
    trackCondition: src.trackCondition === true,
    trackPurchasePrice: src.trackPurchasePrice === true,
    trackLocations: src.trackLocations === true,
    conditionMultipliers: multipliers,
    bulkThreshold: src.bulkThreshold != null && Number.isFinite(threshold) ? clamp(threshold, 0, 10000) : DEFAULT_BULK_THRESHOLD,
  };
}

export const anyCopyFeature = (s) => !!(s && (s.trackCondition || s.trackPurchasePrice || s.trackLocations));

// ---------------------------------------------------------------------------
// Reading values people type or import
// ---------------------------------------------------------------------------

const CONDITION_WORDS = {
  NM: ['nm', 'm', 'mint', 'near mint', 'nearmint', 'near_mint', 'nm/m', 'nm-m'],
  LP: ['lp', 'sp', 'ex', 'excellent', 'lightly played', 'slightly played', 'lightlyplayed', 'lightly_played'],
  MP: ['mp', 'pl', 'gd', 'good', 'played', 'moderately played', 'moderatelyplayed', 'moderately_played'],
  HP: ['hp', 'heavily played', 'heavilyplayed', 'heavily_played'],
  DMG: ['dmg', 'd', 'po', 'poor', 'damaged'],
};
const CONDITION_LOOKUP = new Map(Object.entries(CONDITION_WORDS).flatMap(([c, words]) => words.map((w) => [w, c])));

/** A condition from a code or the words stores use ("Lightly Played", "SP", "EX"); null if unknown. */
export function parseCondition(value) {
  if (value == null) return null;
  const key = String(value).trim().toLowerCase();
  if (!key) return null;
  return CONDITION_LOOKUP.get(key) || null;
}

/** A language code from a code ("ja") or a name ("Japanese"); null if unknown. */
export function parseLanguage(value) {
  if (value == null) return null;
  const key = String(value).trim().toLowerCase();
  if (!key) return null;
  if (LANGUAGE_CODES.has(key)) return key;
  const byName = LANGUAGES.find(([, name]) => name.toLowerCase() === key);
  if (byName) return byName[0];
  // Common spellings that aren't the MTGJSON names
  const aliases = { jp: 'ja', japanese: 'ja', portuguese: 'pt', 'chinese': 'zhs', 'simplified chinese': 'zhs', 'traditional chinese': 'zht', kr: 'ko', cn: 'zhs', tw: 'zht', english: 'en' };
  return aliases[key] || null;
}

/** "$1.50", "1.5", "1,50" → 1.5; blank or nonsense → null. Negative prices aren't prices. */
export function parseMoney(value) {
  if (value == null) return null;
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? Math.round(value * 100) / 100 : null;
  let s = String(value).trim().replace(/[$€£\s]/g, '');
  if (!s) return null;
  if (/^\d+,\d{1,2}$/.test(s)) s = s.replace(',', '.');
  s = s.replace(/,/g, '');
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
}

/** A YYYY-MM-DD date, or null. */
export function parseDate(value) {
  if (value == null || value === '') return null;
  const m = String(value).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const d = new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : `${m[1]}-${m[2]}-${m[3]}`;
}

// ---------------------------------------------------------------------------
// Stacks
// ---------------------------------------------------------------------------

/**
 * The per-copy price of two stacks put together. Copies without a price don't drag the average
 * down to zero: the result averages the copies that have one, and stays null if none do.
 */
export function mergedPrice(qtyA, priceA, qtyB, priceB) {
  const parts = [[qtyA, priceA], [qtyB, priceB]].filter(([q, p]) => p != null && Number(q) > 0);
  if (!parts.length) return priceA ?? priceB ?? null;
  const copies = parts.reduce((n, [q]) => n + Number(q), 0);
  const total = parts.reduce((n, [q, p]) => n + Number(q) * Number(p), 0);
  return Math.round((total / copies) * 10000) / 10000;
}

/** The default stack: near mint, English, not put away anywhere. */
export const isDefaultStack = (s) => (s.condition || DEFAULT_CONDITION) === DEFAULT_CONDITION
  && (s.language || DEFAULT_LANGUAGE) === DEFAULT_LANGUAGE && s.location_id == null;

/**
 * Which stacks lose copies when a printing's count goes down without saying which copies
 * (the card detail's +/−, the scanner, a restore): the default stack first, then other copies that
 * aren't put away anywhere, then the most recently added stacks. Returns [{ id, take }].
 */
export function pickRemovals(stacks, count) {
  const order = [...stacks].sort((a, b) =>
    (isDefaultStack(b) - isDefaultStack(a))
    || ((a.location_id == null ? 0 : 1) - (b.location_id == null ? 0 : 1))
    || (b.id - a.id));
  const out = [];
  let left = Math.max(0, count);
  for (const s of order) {
    if (left <= 0) break;
    const take = Math.min(left, Math.max(0, s.quantity));
    if (take) out.push({ id: s.id, take });
    left -= take;
  }
  return out;
}

/** What one copy is worth, allowing for its condition when that's tracked. */
export function copyValue(price, condition, settings) {
  if (price == null) return null;
  if (!settings?.trackCondition) return price;
  const m = settings.conditionMultipliers?.[condition] ?? DEFAULT_CONDITION_MULTIPLIERS[condition] ?? 1;
  return price * m;
}

// ---------------------------------------------------------------------------
// Which physical copies a deck holds
// ---------------------------------------------------------------------------

/**
 * Per-deck ownership says how many copies of a card each deck holds, not which ones. For a pull
 * list we need actual stacks, so hand them out the same way copies are: rows in hand-out order
 * (oldest deck first, mainboard first). Each row takes, in turn:
 *   1. copies in a location linked to its own deck (its deck box), its own printing first;
 *   2. then copies not in any deck's box, its own printing first, then its finish (nonfoil first),
 *      then by location order;
 *   3. then, as a last resort, copies in another deck's box.
 * The first pass runs over every row before the second starts, so a deck box's copies go to
 * that deck even when an older deck also wants the card.
 *
 * rows:   [{ id, deck_id, printing_id, owned_quantity }] for one card, in hand-out order
 * stacks: [{ id, printing_id, finish, quantity, location_id, location_order }] for the same card
 * deckOfLocation: Map location_id → deck_id for locations linked to a deck
 * Returns Map row id → [{ stack_id, quantity }].
 */
export function assignStacks(rows, stacks, deckOfLocation = new Map()) {
  const left = new Map(stacks.map((s) => [s.id, Math.max(0, Number(s.quantity) || 0)]));
  const need = new Map(rows.map((r) => [r.id, Math.max(0, Number(r.owned_quantity) || 0)]));
  const out = new Map(rows.map((r) => [r.id, []]));
  const deckOf = (s) => (s.location_id == null ? null : deckOfLocation.get(s.location_id) ?? null);

  const take = (row, candidates) => {
    for (const s of candidates) {
      const want = need.get(row.id);
      if (!want) return;
      const have = left.get(s.id);
      if (!have) continue;
      const n = Math.min(want, have);
      left.set(s.id, have - n);
      need.set(row.id, want - n);
      const list = out.get(row.id);
      const existing = list.find((p) => p.stack_id === s.id);
      if (existing) existing.quantity += n;
      else list.push({ stack_id: s.id, quantity: n });
    }
  };
  const preference = (row) => (a, b) =>
    ((a.printing_id === row.printing_id ? 0 : 1) - (b.printing_id === row.printing_id ? 0 : 1))
    || ((a.finish === 'nonfoil' ? 0 : 1) - (b.finish === 'nonfoil' ? 0 : 1))
    || ((a.location_order ?? Infinity) - (b.location_order ?? Infinity))
    || (a.id - b.id);

  for (const row of rows) {
    take(row, stacks.filter((s) => deckOf(s) === row.deck_id).sort(preference(row)));
  }
  for (const row of rows) {
    take(row, stacks.filter((s) => deckOf(s) == null).sort(preference(row)));
  }
  for (const row of rows) {
    take(row, stacks.filter((s) => deckOf(s) != null && deckOf(s) !== row.deck_id).sort(preference(row)));
  }
  return out;
}

/**
 * Where a copy coming out of a dismantled deck should go: the location that already holds the
 * most copies of the same printing, else of the same card, else of the same set. Deck boxes don't
 * count as homes. `homes` = { byPrinting, byCard, bySet }: each a Map key → Map location_id → copies.
 * Returns a location id or null.
 */
export function suggestHome({ printing_id, card_id, set_code }, homes) {
  for (const [map, key] of [[homes.byPrinting, printing_id], [homes.byCard, card_id], [homes.bySet, set_code]]) {
    const counts = map?.get(key);
    if (!counts?.size) continue;
    let best = null;
    for (const [loc, n] of counts) if (best == null || n > best[1] || (n === best[1] && loc < best[0])) best = [loc, n];
    if (best) return best[0];
  }
  return null;
}

const numeric = (a, b) => String(a ?? '').localeCompare(String(b ?? ''), undefined, { numeric: true });

/**
 * Sort pull list lines the way you walk a shelf: by location (in your order, unsorted copies last),
 * then set, then collector number.
 */
export function sortPullLines(lines) {
  return [...lines].sort((a, b) =>
    ((a.location_order ?? Infinity) - (b.location_order ?? Infinity))
    || String(a.set_code || '').localeCompare(String(b.set_code || ''))
    || numeric(a.collector_number, b.collector_number)
    || String(a.name || '').localeCompare(String(b.name || '')));
}

/** Pull list lines grouped by location, in walking order: [{ location_id, lines }]. */
export function groupByLocation(lines) {
  const groups = [];
  for (const line of sortPullLines(lines)) {
    const last = groups[groups.length - 1];
    if (last && last.location_id === (line.location_id ?? null)) last.lines.push(line);
    else groups.push({ location_id: line.location_id ?? null, lines: [line] });
  }
  return groups;
}

// ---------------------------------------------------------------------------
// Cost basis
// ---------------------------------------------------------------------------

const round2 = (n) => Math.round(n * 100) / 100;

/**
 * What each copy of a stack cost, in the currency its value is in. The server works that out as
 * cost_each (null when there's no exchange rate); without it, the purchase price is taken as is.
 */
export const costOf = (s) => (s.cost_each === undefined ? s.purchase_price : s.cost_each) ?? null;

/**
 * Cost against today's value, for stacks [{ quantity, purchase_price, cost_each?, value_each }]. Only copies
 * with a purchase price count toward cost, value and gain, so a half-logged collection still
 * gives honest numbers for the half you logged.
 */
export function costSummary(stacks) {
  let cost = 0;
  let value = 0;
  let priced = 0;
  let unpriced = 0;
  for (const s of stacks) {
    const q = Number(s.quantity) || 0;
    if (costOf(s) == null) {
      unpriced += q;
      continue;
    }
    priced += q;
    cost += q * Number(costOf(s));
    value += q * (Number(s.value_each) || 0);
  }
  const gain = value - cost;
  return {
    cost: round2(cost),
    value: round2(value),
    gain: round2(gain),
    gainPct: cost > 0 ? Math.round((gain / cost) * 1000) / 10 : null,
    pricedCopies: priced,
    unpricedCopies: unpriced,
  };
}

/** The positions that gained and lost the most: { best, worst }, each up to `n` stacks. */
export function positions(stacks, n = 5) {
  const withGain = stacks
    .filter((s) => costOf(s) != null && s.value_each != null && Number(s.quantity) > 0)
    .map((s) => {
      const cost = Number(s.quantity) * Number(costOf(s));
      const value = Number(s.quantity) * Number(s.value_each);
      return { ...s, cost: round2(cost), value: round2(value), gain: round2(value - cost), gainPct: cost > 0 ? Math.round(((value - cost) / cost) * 1000) / 10 : null };
    });
  const best = [...withGain].filter((s) => s.gain > 0).sort((a, b) => b.gain - a.gain).slice(0, n);
  const worst = [...withGain].filter((s) => s.gain < 0).sort((a, b) => a.gain - b.gain).slice(0, n);
  return { best, worst };
}

/**
 * Money spent per group, for stacks with a purchase price. `keyOf` names the group; stacks it
 * returns null for are skipped. Sorted by key. [{ key, spent, copies }]
 */
export function spendingBy(stacks, keyOf) {
  const groups = new Map();
  for (const s of stacks) {
    if (costOf(s) == null) continue;
    const key = keyOf(s);
    if (key == null) continue;
    const g = groups.get(key) || { key, spent: 0, copies: 0 };
    g.spent += Number(s.quantity) * Number(costOf(s));
    g.copies += Number(s.quantity);
    groups.set(key, g);
  }
  return [...groups.values()].map((g) => ({ ...g, spent: round2(g.spent) })).sort((a, b) => String(a.key).localeCompare(String(b.key)));
}

/** The month a stack was bought: its acquired date, or when it was added. "YYYY-MM" or null. */
export const monthOf = (s) => {
  const d = s.acquired_at || s.created_at;
  return d && /^\d{4}-\d{2}/.test(d) ? String(d).slice(0, 7) : null;
};
