/** Building the cart Mana Pool's optimizer takes (POST /buyer/optimizer). */

const CONDITIONS = ['NM', 'LP', 'MP', 'HP', 'DMG'];

/** The conditions accepted for the one asked for: it and anything worse; none given means any. */
export function toConditionIds(condition) {
  const norm = condition?.toLowerCase();
  if (!norm || norm === 'any') return CONDITIONS;
  return CONDITIONS.slice({ nm: 0, lp: 1, mp: 2, hp: 3, dm: 4, dmg: 4 }[norm] ?? 0);
}

/**
 * Cart lines for [{ name, quantity, condition?, foil?, uuid? }]: { cart, unmatched }.
 *
 * Mana Pool ignores names when matching, so every line carries an id. `card_id` (the MTGJSON uuid
 * of any printing) lets it pick whichever interchangeable printing is cheapest; an item with its
 * own `uuid` is pinned to that printing with `mtgjson_id`. `findPrinting(name)` gives
 * { uuid, nonfoil } or nothing; names it doesn't know are returned in `unmatched`.
 */
export function buildCart(items, findPrinting) {
  const cart = [];
  const unmatched = [];
  for (const item of items) {
    const found = item.uuid ? null : findPrinting(String(item.name || ''));
    if (!item.uuid && !found) {
      unmatched.push(String(item.name || ''));
      continue;
    }
    // A card that never came out nonfoil can only be bought foil
    const finishes = item.foil ? ['FO', 'EF'] : found && !found.nonfoil ? ['NF', 'FO', 'EF'] : ['NF'];
    cart.push({
      type: 'mtg_single',
      name: item.name,
      ...(item.uuid ? { mtgjson_id: item.uuid } : { card_id: found.uuid }),
      quantity_requested: item.quantity ?? 1,
      language_ids: ['EN'],
      finish_ids: finishes,
      condition_ids: toConditionIds(item.condition),
    });
  }
  return { cart, unmatched };
}
