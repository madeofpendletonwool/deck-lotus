/**
 * The collection view's data: the whole collection loaded once, then filtered and sorted in the
 * browser so a search over ten thousand cards answers as you type.
 */
import { colorsOf, isLand } from './cube.js';
import { compileQuery } from './cardQuery.js';
import { copyValue, costOf } from '../../../shared/copies.js';

const RARITY_RANK = { common: 0, uncommon: 1, rare: 2, mythic: 3, special: 4, bonus: 4 };

/**
 * Collection entries from /inventory/index. Each gets totals across its printings and the fields
 * the card filter language reads: set_codes (every set you have a copy from), qty, free, in_decks,
 * has_foil, and price (your most valuable copy).
 */
export function toItems(index) {
  const sets = index?.sets || {};
  // Present only when the user has a copy detail feature on: each printing then carries its stacks
  const copySettings = index?.copySettings || null;
  return (index?.cards || []).map((card) => {
    const printings = card.printings.map(([printing_id, set_code, collector_number, rarity, finish, quantity, price, image_url, stacks]) => ({
      printing_id,
      set_code,
      set_name: sets[set_code]?.[0] || String(set_code || '').toUpperCase(),
      release_date: sets[set_code]?.[1] || null,
      collector_number,
      rarity: rarity ? rarity.toLowerCase() : null,
      finish,
      quantity,
      price,
      image_url,
      stacks: Array.isArray(stacks) ? stacks.map(([id, q, condition, language, location_id, purchase_price, acquired_at, notes, purchase_currency, cost_each]) => ({
        id, quantity: q, condition, language, location_id, purchase_price, acquired_at, notes, purchase_currency, cost_each,
      })) : null,
    }));
    let qty = 0;
    let value = 0;
    let top = null;
    let hasFoil = false;
    let hasNonfoil = false;
    for (const p of printings) {
      qty += p.quantity;
      if (p.price != null) {
        // Played copies are worth less when conditions are tracked (an estimate)
        value += p.stacks && copySettings?.trackCondition
          ? p.stacks.reduce((n, st) => n + st.quantity * copyValue(p.price, st.condition, copySettings), 0)
          : p.quantity * p.price;
        if (top == null || p.price > top) top = p.price;
      }
      if (p.finish === 'nonfoil') hasNonfoil = true;
      else hasFoil = true;
    }
    // The server lists the printing you have most copies of first; it stands for the card.
    const primary = printings[0] || {};
    const rarity = printings.reduce((best, p) => ((RARITY_RANK[p.rarity] ?? -1) > (RARITY_RANK[best] ?? -1) ? p.rarity : best), primary.rarity || null);
    const inDecks = card.in_decks || 0;
    const lent = card.lent || 0; // copies out on loan: still yours, but not free
    const copies = copySettings ? stackDetails(printings, copySettings) : null;
    return {
      ...card,
      ...copies,
      key: String(card.card_id),
      printings,
      qty,
      value: Math.round(value * 100) / 100,
      price: top,
      in_decks: inDecks,
      lent,
      free: qty - inDecks - lent,
      has_foil: hasFoil,
      has_nonfoil: hasNonfoil,
      set_codes: [...new Set(printings.map((p) => String(p.set_code || '').toLowerCase()))],
      set_code: primary.set_code || '',
      set_name: primary.set_name || '',
      release_date: primary.release_date || '',
      collector_number: primary.collector_number || '',
      rarity,
      image_url: primary.image_url || null,
      added: card.added || '',
    };
  });
}

/**
 * Copy details rolled up for one card, when a copy feature is on: its stacks (with the printing
 * they belong to), which conditions, languages and locations it has copies in, and its cost basis
 * (copies with a purchase price only).
 */
function stackDetails(printings, settings) {
  const stacks = [];
  for (const p of printings) {
    for (const st of p.stacks || []) {
      stacks.push({ ...st, printing_id: p.printing_id, set_code: p.set_code, set_name: p.set_name, collector_number: p.collector_number,
        finish: p.finish, price: p.price, value_each: copyValue(p.price, st.condition, settings) });
    }
  }
  let cost = 0;
  let costValue = 0;
  let costCopies = 0;
  for (const st of stacks) {
    const each = costOf(st);
    if (each == null) continue;
    cost += st.quantity * each;
    costValue += st.quantity * (st.value_each || 0);
    costCopies += st.quantity;
  }
  return {
    stacks,
    conditions: [...new Set(stacks.map((st) => st.condition))],
    languages: [...new Set(stacks.map((st) => st.language))],
    location_ids: [...new Set(stacks.map((st) => st.location_id ?? null))],
    cost,
    cost_value: costValue,
    cost_converted: stacks.some((st) => st.purchase_price != null && st.cost_each !== undefined && st.cost_each !== st.purchase_price),
    cost_copies: costCopies,
    value_estimated: !!settings.trackCondition && stacks.some((st) => st.condition !== 'NM'),
  };
}

export const EMPTY_FILTERS = Object.freeze({
  query: '',
  colors: [],
  types: [],
  rarities: [],
  finish: 'all',
  availability: 'all',
  sets: [],
  // Copy details; only offered when those features are on
  conditions: [],
  languages: [],
  locations: [], // location ids, or 'none' for copies not put away anywhere
});

export function activeFilterCount(f) {
  return (f.query.trim() ? 1 : 0) + f.colors.length + f.types.length + f.rarities.length + f.sets.length
    + (f.finish !== 'all' ? 1 : 0) + (f.availability !== 'all' ? 1 : 0)
    + (f.conditions?.length || 0) + (f.languages?.length || 0) + (f.locations?.length || 0);
}

/**
 * Colors: every picked color must be on the card; M means two or more colors; C means colorless
 * and widens the pick to "these colors, or colorless".
 */
function colorTest(picked) {
  if (!picked.length) return null;
  const actual = picked.filter((c) => 'WUBRG'.includes(c));
  const multi = picked.includes('M');
  const colorless = picked.includes('C');
  return (item) => {
    const colors = colorsOf(item);
    if (colorless && colors.length === 0) return true;
    if (colorless && !actual.length && !multi) return false;
    return actual.every((c) => colors.includes(c)) && (!multi || colors.length > 1);
  };
}

const front = (item) => (item.type_line || '').split(' // ')[0];

export function filterItems(items, f) {
  const tests = [];
  if (f.query.trim()) tests.push(compileQuery(f.query));
  const color = colorTest(f.colors);
  if (color) tests.push(color);
  if (f.types.length) {
    const patterns = f.types.map((t) => new RegExp(`\\b${t}\\b`));
    tests.push((i) => patterns.some((re) => re.test(front(i))));
  }
  if (f.rarities.length) tests.push((i) => i.printings.some((p) => f.rarities.includes(p.rarity)));
  if (f.sets.length) tests.push((i) => i.set_codes.some((code) => f.sets.includes(code)));
  if (f.finish === 'foil') tests.push((i) => i.has_foil);
  if (f.finish === 'nonfoil') tests.push((i) => i.has_nonfoil);
  if (f.availability === 'free') tests.push((i) => i.free > 0);
  if (f.availability === 'indeck') tests.push((i) => i.in_decks > 0);
  if (f.availability === 'unused') tests.push((i) => i.in_decks === 0);
  if (f.availability === 'short') tests.push((i) => i.free < 0);
  // Copy details: a card matches when one of its stacks does
  if (f.conditions?.length) tests.push((i) => (i.conditions || []).some((c) => f.conditions.includes(c)));
  if (f.languages?.length) tests.push((i) => (i.languages || []).some((l) => f.languages.includes(l)));
  if (f.locations?.length) {
    const wanted = new Set(f.locations.map((l) => (l === 'none' ? null : Number(l))));
    tests.push((i) => (i.location_ids || []).some((l) => wanted.has(l)));
  }
  if (!tests.length) return items;
  return items.filter((i) => tests.every((t) => t(i)));
}

export const SORTS = [
  ['name', 'Name'],
  ['value', 'Total value'],
  ['price', 'Price each'],
  ['qty', 'Copies'],
  ['added', 'Recently added'],
  ['cmc', 'Mana value'],
  ['color', 'Color'],
  ['set', 'Set'],
];

function colorRank(item) {
  if (isLand(item)) return 7;
  const colors = colorsOf(item);
  if (colors.length > 1) return 5;
  if (colors.length === 0) return 6;
  return 'WUBRG'.indexOf(colors[0]);
}

const byName = (a, b) => a.name.localeCompare(b.name);
const num = (v) => String(v ?? '');

// Each sort's natural direction (A to Z, biggest first, newest first). Reversing flips only
// this key: ties still go A to Z, and unpriced cards stay at the end either way.
const COMPARE = {
  name: byName,
  value: (a, b) => b.value - a.value,
  price: (a, b) => (b.price ?? -1) - (a.price ?? -1),
  qty: (a, b) => b.qty - a.qty,
  added: (a, b) => b.added.localeCompare(a.added),
  cmc: (a, b) => (a.cmc || 0) - (b.cmc || 0),
  color: (a, b) => colorRank(a) - colorRank(b),
  set: (a, b) => (b.printings[0]?.release_date || '').localeCompare(a.printings[0]?.release_date || '')
    || a.set_name.localeCompare(b.set_name)
    || num(a.collector_number).localeCompare(num(b.collector_number), undefined, { numeric: true }),
};
const unpricedLast = (a, b) => (a.price == null) - (b.price == null);

export function sortItems(items, sort = 'name', { reverse = false } = {}) {
  const compare = COMPARE[sort] || COMPARE.name;
  const dir = reverse ? -1 : 1;
  return [...items].sort((a, b) =>
    (sort === 'price' ? unpricedLast(a, b) : 0) || dir * compare(a, b) || byName(a, b));
}

/** Sets you own cards from, with how many of the given cards have a copy from each. */
export function setFacets(items) {
  const counts = new Map();
  for (const item of items) {
    for (const p of item.printings) {
      const code = String(p.set_code || '').toLowerCase();
      if (!counts.has(code)) counts.set(code, { code, name: p.set_name, release_date: p.release_date, cards: new Set() });
      counts.get(code).cards.add(item.card_id);
    }
  }
  return [...counts.values()]
    .map((s) => ({ code: s.code, name: s.name, release_date: s.release_date, count: s.cards.size }))
    .sort((a, b) => (b.release_date || '').localeCompare(a.release_date || '') || a.name.localeCompare(b.name));
}

export function totals(items) {
  let copies = 0;
  let value = 0;
  let inDecks = 0;
  let free = 0;
  for (const i of items) {
    copies += i.qty;
    value += i.value;
    inDecks += Math.min(i.in_decks, i.qty);
    free += Math.max(i.free, 0);
  }
  return { cards: items.length, copies, value: Math.round(value * 100) / 100, inDecks, free };
}

/**
 * Group cards by where their copies are. A card with copies in two places shows in both, each time
 * counting only the copies kept there. `locations` is the index's list, in your order; copies not
 * put away anywhere come last. Same shape as groupItems.
 */
export function groupByLocation(items, locations = []) {
  const groups = new Map();
  const order = new Map(locations.map((l, i) => [l.id, i]));
  for (const item of items) {
    const per = new Map();
    for (const st of item.stacks || []) {
      const key = st.location_id != null && order.has(st.location_id) ? st.location_id : null;
      const g = per.get(key) || { copies: 0, value: 0 };
      g.copies += st.quantity;
      g.value += st.quantity * (st.value_each || 0);
      per.set(key, g);
    }
    for (const [key, g] of per) {
      if (!groups.has(key)) {
        const loc = locations.find((l) => l.id === key);
        groups.set(key, { key: key ?? 'none', label: loc ? loc.label || loc.name : 'Not put away', order: key == null ? Infinity : order.get(key), items: [], copies: 0, cost: 0 });
      }
      const group = groups.get(key);
      group.items.push(item);
      group.copies += g.copies;
      group.cost += g.value;
    }
  }
  return [...groups.values()]
    .sort((a, b) => a.order - b.order)
    .map((g) => ({ key: String(g.key), label: g.label, items: g.items, cards: g.items.length, copies: g.copies, cost: Math.round(g.cost * 100) / 100 }));
}

/** Cost basis over cards with copy details: { cost, value, gain, gainPct, copies }. */
export function costTotals(items) {
  let cost = 0;
  let value = 0;
  let copies = 0;
  for (const i of items) {
    cost += i.cost || 0;
    value += i.cost_value || 0;
    copies += i.cost_copies || 0;
  }
  const gain = value - cost;
  return {
    cost: Math.round(cost * 100) / 100,
    value: Math.round(value * 100) / 100,
    gain: Math.round(gain * 100) / 100,
    gainPct: cost > 0 ? Math.round((gain / cost) * 1000) / 10 : null,
    copies,
  };
}
