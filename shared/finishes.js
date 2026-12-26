/**
 * Foils in decks, and matching a deck to the exact versions you own.
 *
 * A deck row says how many of its copies are foil (`foil_quantity`); etched counts as foil. A
 * printing that only comes in one finish has no choice, whatever the row says.
 *
 * By default any printing of a card covers a deck row. A deck with the `exactPrintings` setting
 * only takes copies of the row's own printing and finish.
 */

/** Which finishes a printing comes in, from printings.finishes ("foil, nonfoil"). Unknown means either. */
export function finishesOf(finishes) {
  const list = String(finishes || '').toLowerCase().split(/[\s,]+/).filter(Boolean);
  if (!list.length) return { foil: true, nonfoil: true, etchedOnly: false };
  const etched = list.includes('etched');
  return { foil: list.includes('foil') || etched, nonfoil: list.includes('nonfoil'), etchedOnly: etched && !list.includes('foil') };
}

/** How many of a row's copies are foil: { quantity, foil_quantity, finishes }. */
export function foilCopies(row) {
  const quantity = Math.max(0, Number(row.quantity) || 0);
  const can = finishesOf(row.finishes);
  if (!can.nonfoil) return quantity;
  if (!can.foil) return 0;
  return Math.min(quantity, Math.max(0, Number(row.foil_quantity) || 0));
}

/**
 * How many copies each exact-version row of one card can hold.
 *
 * rows:  [{ id, version, quantity, foil_quantity, finishes, owned_quantity }] in hand-out order.
 *        `version` names the printing.
 * owned: Map version → { foil, nonfoil } copies in the collection
 * last:  a row id to work out last, so it gets what every other row leaves (for "how many more
 *        could this one take"). Without it, rows are served in order (for taking copies back).
 * Returns Map row id → copies it can hold, up to its quantity.
 */
export function exactCaps(rows, owned, { last = null } = {}) {
  const left = new Map([...owned].map(([v, n]) => [v, { foil: n.foil || 0, nonfoil: n.nonfoil || 0 }]));
  const ordered = last == null ? rows : [...rows.filter((r) => r.id !== last), ...rows.filter((r) => r.id === last)];
  const caps = new Map();
  for (const row of ordered) {
    const pool = left.get(row.version) || { foil: 0, nonfoil: 0 };
    const foil = foilCopies(row);
    const canFoil = Math.min(foil, pool.foil);
    const canNonfoil = Math.min(row.quantity - foil, pool.nonfoil);
    caps.set(row.id, canFoil + canNonfoil);
    // What it holds now is spoken for
    const held = Math.min(row.owned_quantity, canFoil + canNonfoil);
    const usedFoil = Math.min(held, canFoil);
    pool.foil -= usedFoil;
    pool.nonfoil -= held - usedFoil;
    left.set(row.version, pool);
  }
  return caps;
}

/**
 * What `free_quantity` on a deck row is shared with: the card's other rows, or nothing when the
 * deck matches exact versions (then it's already this row's own number).
 */
export const freePool = (row) => (row.exact ? `row:${row.deck_card_id}` : `card:${row.card_id}`);
