/**
 * Small pure pieces of the deck intelligence features, so they can be tested without a database.
 */

/**
 * Where a card you don't have in a deck would come from: 'free' (a copy no deck holds), 'decks'
 * (all your copies are in other decks) or 'buy' (you own none).
 */
export function sourceOf({ owned = 0, free = 0 }) {
  if (free > 0) return 'free';
  if (owned > 0) return 'decks';
  return 'buy';
}

/**
 * The headline for a list measured against your collection (a shared/collection.js report built
 * with ownDeck false): copies you could fill from free copies, copies you'd take from other decks,
 * and copies to buy. Basic lands aren't in the report's cards; they're counted in `basics`.
 */
export function listHeadline(report) {
  const out = { copies: 0, owned: 0, free: 0, fromDecks: 0, missing: 0, cost: 0, unpriced: 0, basics: report?.summary?.basics || 0 };
  for (const c of report?.cards || []) {
    const fromFree = Math.min(c.need, c.free);
    const missing = Math.max(0, c.need - c.owned);
    const fromDecks = Math.max(0, c.need - fromFree - missing);
    out.copies += c.need;
    out.free += fromFree;
    out.fromDecks += fromDecks;
    out.owned += fromFree + fromDecks;
    out.missing += missing;
    if (missing) {
      const each = c.cheapest_each ?? c.price_each;
      if (each == null) out.unpriced += 1;
      else out.cost += missing * each;
    }
  }
  out.cost = Math.round(out.cost * 100) / 100;
  return out;
}

/**
 * How buildable a deck is from cards you can use without touching your other decks:
 * `ready` copies are in the deck already or free, out of `copies` (basics aside).
 * Works on a report built with ownDeck true (your deck) or false (a list you don't have yet).
 */
export function buildable(report, ownDeck) {
  let copies = 0;
  let ready = 0;
  let cost = 0;
  let missing = 0;
  for (const c of report?.cards || []) {
    copies += c.need;
    const have = ownDeck ? Math.min(c.need, c.in_deck + c.free) : Math.min(c.need, c.free);
    ready += have;
    const short = c.need - have;
    missing += short;
    const each = c.cheapest_each ?? c.price_each;
    if (short && each != null) cost += short * each;
  }
  return { copies, ready, missing, pct: copies ? Math.round((ready / copies) * 1000) / 10 : 0, cost: Math.round(cost * 100) / 100 };
}
