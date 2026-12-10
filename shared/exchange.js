/**
 * The arithmetic behind loans, the sell list, trades and set completion. Pure functions, shared by
 * the server and the browser, so the numbers are the same everywhere and can be tested.
 *
 * Copies are counted per card for deck purposes (a deck holds "a Lightning Bolt", any printing),
 * but are lent, sold and traded per (printing, finish), because that's what you physically hand over.
 */

export const FINISHES = ['nonfoil', 'foil', 'etched'];
export const USD_PROVIDERS = ['tcgplayer', 'cardkingdom', 'manapool'];
export const PROVIDER_LABELS = { tcgplayer: 'TCGplayer', cardkingdom: 'Card Kingdom', manapool: 'Mana Pool', cardmarket: 'Cardmarket' };

/** Keep-buffer presets for the sell list: keep none, one, or a playset beyond what decks hold. */
export const KEEP_PRESETS = [0, 1, 4];
export const MAX_KEEP = 99;

/** A keep-buffer from user input: a whole number 0..99, anything else is 0. */
export function parseKeep(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.min(MAX_KEEP, Math.max(0, Math.floor(n)));
}

/**
 * Spare copies of one card, and which copies they are.
 *
 * spare = copies you have on hand (owned − lent) − copies your decks and cubes hold − keep
 *
 * Decks hold "a copy of the card", not a particular printing, so the spare copies are taken from
 * the most valuable printings first: the sell list is about money, and the cheap copies are just as
 * good in a deck. Lent copies are a particular printing and finish, so they come off that one.
 *
 * @param {Array<{quantity:number, lent?:number, price?:number|null}>} copies one entry per (printing, finish)
 * @param {{assigned?:number, keep?:number}} opts assigned: copies your decks hold
 * @returns {{owned:number, lent:number, onHand:number, held:number, keep:number, spare:number,
 *   copies: Array<object & {available:number, spare:number}>}} copies in the order spares come from
 */
export function computeSpares(copies, { assigned = 0, keep = 0 } = {}) {
  let owned = 0;
  let lent = 0;
  const list = (copies || []).map((c) => {
    const quantity = Math.max(0, Number(c.quantity) || 0);
    const out = Math.min(quantity, Math.max(0, Number(c.lent) || 0));
    owned += quantity;
    lent += out;
    return { ...c, available: quantity - out, spare: 0 };
  });
  const onHand = owned - lent;
  const held = Math.min(onHand, Math.max(0, Number(assigned) || 0));
  const kept = Math.max(0, Number(keep) || 0);
  let spare = Math.max(0, onHand - held - kept);
  const total = spare;
  const order = [...list].sort((a, b) => (b.price ?? -1) - (a.price ?? -1));
  for (const c of order) {
    if (!spare) break;
    c.spare = Math.min(c.available, spare);
    spare -= c.spare;
  }
  return { owned, lent, onHand, held, keep: kept, spare: total, copies: order };
}

/** A price for one finish from { normal, foil, etched }: { price, estimated }. Foil falls back to normal. */
export function priceForFinish(prices, finish = 'nonfoil') {
  if (!prices) return { price: null, estimated: false };
  const want = finish === 'foil' ? prices.foil : finish === 'etched' ? prices.etched ?? prices.foil : prices.normal;
  if (want != null) return { price: want, estimated: false };
  // A foil-only printing has no normal price; a foil with no foil price is worth at least the normal one
  const fallback = prices.normal ?? prices.foil ?? prices.etched ?? null;
  return { price: fallback, estimated: fallback != null };
}

const round2 = (n) => Math.round(n * 100) / 100;

/**
 * Totals for each side of a trade, per provider.
 *
 * @param {Array<{side:'give'|'get', quantity:number, finish:string, prices:Record<string,{normal?,foil?,etched?}>}>} items
 * @param {string} provider the provider the difference is measured in
 * @returns {{ give, get, difference, percent, provider }} where give/get are
 *   { copies, byProvider: { [provider]: { total, unpriced, estimated } } }. difference is get − give
 *   (positive: you come out ahead), percent is that over the give side's total.
 */
export function tradeTotals(items, provider = 'tcgplayer') {
  const providers = new Set([provider, ...USD_PROVIDERS]);
  for (const item of items || []) for (const p of Object.keys(item.prices || {})) providers.add(p);
  const side = () => ({ copies: 0, byProvider: Object.fromEntries([...providers].map((p) => [p, { total: 0, unpriced: 0, estimated: 0 }])) });
  const out = { give: side(), get: side() };
  for (const item of items || []) {
    const s = out[item.side === 'get' ? 'get' : 'give'];
    const qty = Math.max(0, Number(item.quantity) || 0);
    s.copies += qty;
    for (const p of providers) {
      const { price, estimated } = priceForFinish(item.prices?.[p], item.finish);
      const t = s.byProvider[p];
      if (price == null) t.unpriced += qty;
      else {
        t.total += price * qty;
        if (estimated) t.estimated += qty;
      }
    }
  }
  for (const s of [out.give, out.get]) for (const t of Object.values(s.byProvider)) t.total = round2(t.total);
  const give = out.give.byProvider[provider].total;
  const get = out.get.byProvider[provider].total;
  const difference = round2(get - give);
  const percent = give > 0 ? Math.round((difference / give) * 1000) / 10 : null;
  return { ...out, difference, percent, provider };
}

/**
 * The warnings for a card on the give side of a trade.
 * @param {{owned:number, lent?:number, giving:number, decks: Array<{name:string, held:number}>}} c
 * @returns {string[]}
 */
export function giveWarnings({ name, owned = 0, lent = 0, giving = 0, decks = [] }) {
  const out = [];
  const using = decks.filter((d) => d.held > 0);
  if (using.length) {
    out.push(`${name} is used by ${using.length} of your decks (${using.map((d) => d.name).join(', ')})`);
  }
  const onHand = Math.max(0, owned - lent);
  if (giving > onHand) out.push(`You only have ${onHand} on hand${lent ? ` (${lent} lent out)` : ''}`);
  else if (giving > 0 && onHand - giving === 0) out.push(onHand === 1 ? 'This is your last copy' : 'These are your last copies');
  return out;
}

/** Whether a loan is out, overdue (past its due date) or back. `today` is YYYY-MM-DD. */
export function loanStatus(loan, today = new Date().toISOString().slice(0, 10)) {
  if (loan.returned_at) return 'returned';
  if (loan.due_at && String(loan.due_at).slice(0, 10) < today) return 'overdue';
  return 'out';
}

/**
 * A collector number in a set's main run: plain digits from 1 to the set's base size. Variants
 * ("123a", "★", "S12") and numbers past the base size (showcase, borderless, box toppers) aren't.
 * The SQL in setCompletionService.js applies the same rule.
 */
export function isMainSetNumber(number, baseSize) {
  const s = String(number ?? '');
  if (!/^\d+$/.test(s)) return false;
  const n = Number(s);
  return n >= 1 && (!baseSize || n <= baseSize);
}

export const RARITIES = ['common', 'uncommon', 'rare', 'mythic', 'special', 'bonus'];

/**
 * Completion numbers for one set from its slots (one per collector number).
 * @param {Array<{rarity:string, owned:boolean, price?:number|null}>} slots price: the cheapest
 *   price to buy that slot, for the missing ones
 * @returns {{ total, owned, percent, byRarity: {[rarity]: {total, owned}}, missing, costToComplete,
 *   unpriced, mostValuableMissing }}
 */
export function completionSummary(slots) {
  const byRarity = {};
  let owned = 0;
  let cost = 0;
  let unpriced = 0;
  let top = null;
  for (const s of slots || []) {
    const r = String(s.rarity || 'common').toLowerCase();
    byRarity[r] ??= { total: 0, owned: 0 };
    byRarity[r].total += 1;
    if (s.owned) {
      owned += 1;
      byRarity[r].owned += 1;
      continue;
    }
    if (s.price == null) unpriced += 1;
    else {
      cost += s.price;
      if (!top || s.price > top.price) top = s;
    }
  }
  const total = (slots || []).length;
  return {
    total,
    owned,
    percent: completionPercent(owned, total),
    byRarity,
    missing: total - owned,
    costToComplete: round2(cost),
    unpriced,
    mostValuableMissing: top,
  };
}

/** owned / total as a percentage with one decimal; 100 only when nothing is missing. */
export function completionPercent(owned, total) {
  if (!total) return 0;
  const pct = Math.floor((owned / total) * 1000) / 10;
  return owned < total ? Math.min(pct, 99.9) : 100;
}

/**
 * Which missing slots to put on the shopping list.
 * @param {Array} slots
 * @param {{rarities?: string[], maxPrice?: number|null}} filter
 */
export function pickMissing(slots, { rarities = null, maxPrice = null } = {}) {
  const only = rarities?.length ? new Set(rarities) : null;
  return (slots || []).filter((s) => !s.owned
    && (!only || only.has(String(s.rarity || '').toLowerCase()))
    && (maxPrice == null || (s.price != null && s.price <= maxPrice)));
}

/**
 * Who has what I want / who wants my spares, across users who opted in.
 * @param {Map<number, number>} wants card_id → copies wanted
 * @param {Array<{user:string, card_id:number, spare:number}>} offers
 * @returns {Array<{card_id, wanted, offers: Array<{user, spare}>, available}>} cards someone can supply
 */
export function matchWants(wants, offers) {
  const byCard = new Map();
  for (const o of offers || []) {
    if (!wants.has(o.card_id) || !(o.spare > 0)) continue;
    if (!byCard.has(o.card_id)) byCard.set(o.card_id, { card_id: o.card_id, wanted: wants.get(o.card_id), offers: [], available: 0 });
    const m = byCard.get(o.card_id);
    m.offers.push({ user: o.user, spare: o.spare });
    m.available += o.spare;
  }
  for (const m of byCard.values()) m.offers.sort((a, b) => b.spare - a.spare || String(a.user).localeCompare(String(b.user)));
  return [...byCard.values()];
}
