/**
 * Sealed product logic shared by the server and the browser: labels, price picking, booster
 * expected value, valuing and opening a product's contents, gain maths, and pull-list parsing.
 *
 * A product's `contents` is MTGJSON's object (https://mtgjson.com/data-models/sealed-product/):
 *   card:     [{ uuid, name, set, number, foil }]          specific cards
 *   deck:     [{ name, set }]                              a precon decklist (MTGJSON `decks`)
 *   pack:     [{ code, set }]                              one booster, by the set's booster type
 *   sealed:   [{ uuid, name, set, count }]                 other sealed products inside this one
 *   other:    [{ name }]                                   dice, sleeves, a deck box...
 *   variable: [{ configs: [{ ...contents, variable_config: [{ chance, weight }] }] }]
 *             one of several possible contents, such as which of two decks you got
 */

import { costOf } from './copies.js';

export const CATEGORY_LABELS = {
  booster_box: 'Booster box',
  booster_pack: 'Booster pack',
  booster_case: 'Booster case',
  bundle: 'Bundle',
  bundle_case: 'Bundle case',
  box_set: 'Box set',
  deck: 'Deck',
  deck_box: 'Deck display',
  multiple_decks: 'Multiple decks',
  subset: 'Subset',
  kit: 'Kit',
  limited_aid_tool: 'Limited aid',
  limited_aid_case: 'Limited aid case',
};

export const SUBTYPE_LABELS = {
  secret_lair: 'Secret Lair',
  secret_lair_bundle: 'Secret Lair bundle',
  commander: 'Commander',
  collector: 'Collector',
  play: 'Play',
  draft: 'Draft',
  set: 'Set',
  prerelease_kit: 'Prerelease',
  jumpstart: 'Jumpstart',
  theme: 'Theme',
  default: '',
  other: '',
};

export function categoryLabel(category) {
  if (!category) return 'Other';
  return CATEGORY_LABELS[category] || category.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

export function subtypeLabel(subtype) {
  if (!subtype) return '';
  if (subtype in SUBTYPE_LABELS) return SUBTYPE_LABELS[subtype];
  return subtype.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

/** The browse filter's groups: what people call these products, each a test on category/subtype. */
export const PRODUCT_KINDS = [
  { id: 'booster_box', label: 'Booster boxes', test: (p) => p.category === 'booster_box' },
  { id: 'booster_pack', label: 'Packs', test: (p) => p.category === 'booster_pack' },
  { id: 'commander', label: 'Commander decks', test: (p) => p.category === 'deck' && p.subtype === 'commander' },
  { id: 'deck', label: 'Other decks', test: (p) => (p.category === 'deck' && p.subtype !== 'commander') || p.category === 'multiple_decks' },
  { id: 'secret_lair', label: 'Secret Lair', test: (p) => /^secret_lair/.test(p.subtype || '') },
  { id: 'bundle', label: 'Bundles', test: (p) => p.category === 'bundle' || p.category === 'bundle_case' },
  { id: 'case', label: 'Cases', test: (p) => /_case$/.test(p.category || '') && p.category !== 'bundle_case' },
  { id: 'other', label: 'Other', test: (p) => !PRODUCT_KINDS.slice(0, 7).some((k) => k.test(p)) },
];

export function productKind(product) {
  return PRODUCT_KINDS.find((k) => k.test(product))?.id || 'other';
}

// Dollar providers in the order the rest of the app prefers them (see pricingService.js).
// Cardmarket is euros, so it's only read when it's the price source.
const USD_ORDER = ['tcgplayer', 'cardkingdom', 'manapool'];
const FINISH_ORDER = {
  nonfoil: ['normal', 'foil', 'etched'],
  foil: ['foil', 'etched', 'normal'],
  etched: ['etched', 'foil', 'normal'],
};

/**
 * One card's price from its price rows ({ provider, price_type, price }), for a finish.
 * The finish's own price wins; a missing one falls back like the rest of the app does.
 */
export function pickCardPrice(rows, finish = 'nonfoil', providers = USD_ORDER) {
  if (!rows?.length) return null;
  for (const type of FINISH_ORDER[finish] || FINISH_ORDER.nonfoil) {
    for (const provider of providers) {
      const row = rows.find((r) => r.provider === provider && r.price_type === type && r.price > 0);
      if (row) return Number(row.price);
    }
  }
  return null;
}

/** A sealed product's market price from its sealed_prices rows: retail first, by provider. */
export function pickSealedPrice(rows, providers = USD_ORDER) {
  if (!rows?.length) return null;
  for (const provider of providers) {
    const row = rows.find((r) => r.provider === provider && r.price_type === 'normal' && r.price > 0);
    if (row) return Number(row.price);
  }
  return null;
}

/**
 * Expected value of one booster, as an estimate.
 *
 * `booster` is { configs: [{ weight, sheets: { name: picks } }], sheets: { name: { foil, total,
 * cards: [[uuid, weight]] } } }, straight from MTGJSON: a pack is one of the configs (chosen by
 * weight), and each sheet in it gives `picks` cards, each card drawn with chance weight / total.
 * So a card's expected copies per pack is Σ over configs of P(config) · picks · weight / total,
 * and the pack's EV is the sum of expected copies × price.
 *
 * `priceOf(uuid, foil)` returns a price or null. Cards below `minPrice` count as worth nothing,
 * which is how people value bulk commons they'll never sell.
 */
export function boosterExpectedValue(booster, priceOf, { minPrice = 0, top = 10 } = {}) {
  const configs = booster?.configs || [];
  const sheets = booster?.sheets || {};
  const totalWeight = configs.reduce((sum, c) => sum + (Number(c.weight) || 0), 0);
  if (!totalWeight) return { ev: 0, sheets: [], top: [], cardsPerPack: 0, unpriced: 0, priced: 0 };

  const expectedPicks = new Map();
  for (const config of configs) {
    const p = (Number(config.weight) || 0) / totalWeight;
    for (const [name, picks] of Object.entries(config.sheets || {})) {
      expectedPicks.set(name, (expectedPicks.get(name) || 0) + p * picks);
    }
  }

  let ev = 0;
  let unpriced = 0;
  let priced = 0;
  const contributions = [];
  const sheetRows = [];
  for (const [name, picks] of expectedPicks) {
    const sheet = sheets[name];
    if (!sheet || !sheet.total) continue;
    let perPick = 0;
    for (const [uuid, weight] of sheet.cards || []) {
      const price = priceOf(uuid, !!sheet.foil);
      if (price == null) unpriced++;
      else priced++;
      const counted = price != null && price >= minPrice ? price : 0;
      const chance = weight / sheet.total;
      perPick += chance * counted;
      if (counted > 0) contributions.push({ uuid, foil: !!sheet.foil, sheet: name, price, copies: picks * chance, value: picks * chance * counted });
    }
    sheetRows.push({ name, foil: !!sheet.foil, picks, perPick, ev: picks * perPick, cards: (sheet.cards || []).length });
    ev += picks * perPick;
  }

  // The same card can sit on two sheets (a rare slot and the wildcard): combine it
  const byCard = new Map();
  for (const c of contributions) {
    const key = `${c.uuid}:${c.foil ? 'f' : 'n'}`;
    const prev = byCard.get(key);
    if (prev) {
      prev.copies += c.copies;
      prev.value += c.value;
    } else byCard.set(key, { ...c });
  }
  const topCards = [...byCard.values()].sort((a, b) => b.value - a.value).slice(0, top);
  sheetRows.sort((a, b) => b.ev - a.ev);
  const cardsPerPack = [...expectedPicks.values()].reduce((s, v) => s + v, 0);
  return { ev, sheets: sheetRows, top: topCards, cardsPerPack, unpriced, priced };
}

/**
 * Value of a product's contents if opened, walking nested sealed products.
 * `ctx` supplies the lookups: cardPrice(uuid, foil), deckValue(set, name), boosterEv(set, code)
 * and productContents(uuid). Each returns null when it doesn't know.
 * Returns { value, estimated (boosters or a random choice were involved), unknown: [labels] }.
 */
export function valueContents(contents, ctx, depth = 0) {
  const out = { value: 0, estimated: false, unknown: [] };
  if (!contents || depth > 6) return out;
  for (const card of contents.card || []) {
    const price = ctx.cardPrice(card.uuid, !!card.foil);
    if (price == null) out.unknown.push(card.name || 'a card');
    else out.value += price * (card.count || 1);
  }
  for (const deck of contents.deck || []) {
    const value = ctx.deckValue(deck.set, deck.name);
    if (value == null) out.unknown.push(deck.name);
    else out.value += value;
  }
  for (const pack of contents.pack || []) {
    const ev = ctx.boosterEv(pack.set, pack.code);
    if (ev == null) out.unknown.push(`${String(pack.set).toUpperCase()} ${pack.code} booster`);
    else {
      out.value += ev;
      out.estimated = true;
    }
  }
  for (const child of contents.sealed || []) {
    const inner = ctx.productContents(child.uuid);
    const count = Number(child.count) || 1;
    if (!inner) {
      out.unknown.push(child.name);
      continue;
    }
    const sub = valueContents(inner, ctx, depth + 1);
    out.value += sub.value * count;
    out.estimated ||= sub.estimated;
    out.unknown.push(...sub.unknown);
  }
  for (const variable of contents.variable || []) {
    const configs = variable.configs || [];
    const weights = configs.map((c) => Number(c.variable_config?.[0]?.weight) || 1);
    const total = weights.reduce((s, w) => s + w, 0);
    if (!total) continue;
    configs.forEach((config, i) => {
      const sub = valueContents(config, ctx, depth + 1);
      out.value += (sub.value * weights[i]) / total;
      out.unknown.push(...sub.unknown);
    });
    if (configs.length > 1) out.estimated = true;
  }
  out.unknown = [...new Set(out.unknown)];
  return out;
}

/**
 * What opening a product gives you, flattened through nested sealed products:
 * { cards: [{ uuid, foil, count }], decks: [{ set, name, count }], packs: [{ set, code, count }],
 *   sealed: [{ uuid, name, count }], other: [name], variables: [{ path, options }] }.
 * `choices` picks a config for each variable by its path ('0', '0.1', ...); the first by default.
 * With `keepSealed`, nested sealed products are listed rather than opened (unpacking a box).
 */
export function openContents(contents, { productContents = () => null, choices = {}, keepSealed = false } = {}) {
  const out = { cards: [], decks: [], packs: [], sealed: [], other: [], variables: [] };
  const walk = (c, mult, path, depth) => {
    if (!c || depth > 6) return;
    for (const card of c.card || []) out.cards.push({ uuid: card.uuid, name: card.name, foil: !!card.foil, count: mult * (card.count || 1) });
    for (const deck of c.deck || []) out.decks.push({ set: deck.set, name: deck.name, count: mult });
    for (const pack of c.pack || []) out.packs.push({ set: pack.set, code: pack.code, count: mult });
    for (const other of c.other || []) out.other.push(other.name);
    for (const child of c.sealed || []) {
      const count = mult * (Number(child.count) || 1);
      const inner = keepSealed ? null : productContents(child.uuid);
      if (inner) walk(inner, count, path, depth + 1);
      else out.sealed.push({ uuid: child.uuid, name: child.name, set: child.set, count });
    }
    (c.variable || []).forEach((variable, i) => {
      const key = path ? `${path}.${i}` : String(i);
      const configs = variable.configs || [];
      out.variables.push({ path: key, options: configs.map(describeConfig) });
      const pick = Math.min(configs.length - 1, Math.max(0, Number(choices[key]) || 0));
      if (configs[pick]) walk(configs[pick], mult, key, depth + 1);
    });
  };
  walk(contents, 1, '', 0);
  out.packs = mergeBy(out.packs, (p) => `${p.set}|${p.code}`);
  out.decks = mergeBy(out.decks, (d) => `${d.set}|${d.name}`);
  out.cards = mergeBy(out.cards, (c) => `${c.uuid}|${c.foil}`);
  out.sealed = mergeBy(out.sealed, (s) => s.uuid);
  return out;
}

function mergeBy(list, keyOf) {
  const map = new Map();
  for (const item of list) {
    const key = keyOf(item);
    const prev = map.get(key);
    if (prev) prev.count += item.count;
    else map.set(key, { ...item });
  }
  return [...map.values()];
}

/** A short label for one variable config, e.g. "White Deck A" or "2 packs". */
export function describeConfig(config) {
  const parts = [];
  for (const d of config.deck || []) parts.push(d.name);
  for (const s of config.sealed || []) parts.push(`${s.count > 1 ? `${s.count} × ` : ''}${s.name}`);
  for (const c of config.card || []) parts.push(c.name);
  if (config.pack?.length) parts.push(`${config.pack.length} ${config.pack.length === 1 ? 'pack' : 'packs'}`);
  for (const o of config.other || []) parts.push(o.name);
  return parts.join(', ') || 'Option';
}

/** Does opening this need the user to say what they pulled? (It has boosters in it.) */
export function needsPulls(opened) {
  return opened.packs.length > 0;
}

/**
 * Totals for owned lots: [{ quantity, purchase_price, cost_each?, unit_value }] (see costOf) where unit_value is the price
 * used (manual value or market). Lots without a cost don't count towards the gain, so a gift
 * doesn't look like pure profit; `uncosted` says how many were left out.
 */
export function sealedTotals(lots) {
  let value = 0;
  let cost = 0;
  let costedValue = 0;
  let items = 0;
  let uncosted = 0;
  let unpriced = 0;
  for (const lot of lots) {
    const qty = Number(lot.quantity) || 0;
    items += qty;
    const unit = lot.unit_value == null ? null : Number(lot.unit_value);
    if (unit == null) unpriced += qty;
    else value += unit * qty;
    if (costOf(lot) == null) uncosted += qty;
    else {
      cost += Number(costOf(lot)) * qty;
      costedValue += (unit ?? 0) * qty;
    }
  }
  const gain = costedValue - cost;
  return { items, value, cost, gain, gainPct: cost > 0 ? gain / cost : null, uncosted, unpriced };
}

/** One lot's gain: { gain, pct } or null when cost or value is unknown. */
export function lotGain(lot) {
  if (costOf(lot) == null || lot.unit_value == null) return null;
  const qty = Number(lot.quantity) || 0;
  const cost = Number(costOf(lot)) * qty;
  const gain = Number(lot.unit_value) * qty - cost;
  return { gain, pct: cost > 0 ? gain / cost : null };
}

/**
 * Parse a pasted list of pulls. One card per line: "2 Lightning Bolt", "2x Bolt (M11) 146",
 * "Sheoldred [DMU] *F*", "1 Island (DSK) 272 foil". Returns [{ quantity, name, set, number, foil }].
 */
export function parsePullList(text) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || /^(\/\/|#)/.test(line)) continue;
    let foil = false;
    if (/\*(f|foil|e|etched)\*\s*$/i.test(line) || /\s(foil|etched)\s*$/i.test(line)) {
      foil = true;
      line = line.replace(/\*(f|foil|e|etched)\*\s*$/i, '').replace(/\s(foil|etched)\s*$/i, '').trim();
    }
    let quantity = 1;
    const qty = line.match(/^(\d+)\s*x?\s+(.*)$/i);
    if (qty) {
      quantity = Math.max(1, Math.min(999, parseInt(qty[1], 10)));
      line = qty[2];
    }
    let set = null;
    let number = null;
    const setMatch = line.match(/^(.*?)\s*[([]([A-Za-z0-9]{2,6})[)\]]\s*(\S+)?\s*$/);
    if (setMatch) {
      line = setMatch[1];
      set = setMatch[2].toUpperCase();
      number = setMatch[3] || null;
    }
    const name = line.trim();
    if (name) out.push({ quantity, name, set, number, foil });
  }
  return out;
}
