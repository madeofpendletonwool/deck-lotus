/**
 * Copies out on loan, for the per-deck ownership rules in ./ownership.js.
 *
 * Lent copies are still yours (they count as owned everywhere: inventory, value, set completion),
 * but they aren't on your shelf, so no deck can hold them. The rule is simple: the pool of copies
 * that decks are handed out from is owned − lent. Lending a copy shrinks the pool, and the usual
 * release order (newest deck first, sideboard before mainboard) takes it out of a deck when no free
 * copy covers it, unless the loan names a deck, which then gives it up first. The deck that gave it
 * up shows the copy as missing, tagged with who has it. Returning it grows the pool again, and the
 * loan service puts the copy back in the decks it came from.
 *
 * Takes any connection with `prepare()`, like ownership.js. Databases from before migration 032
 * have no card_loans table, and the sync script can run against those, so a missing table means
 * nothing is lent.
 */

const MAX_PARAMS = 900;

function hasLoansTable(conn) {
  try {
    return !!conn.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'card_loans'`).get();
  } catch {
    return false;
  }
}

/** Copies of each card the user has out on loan right now, as a Map card_id → copies. */
export function lentByCard(conn, userId, cardIds) {
  const out = new Map();
  if (!cardIds?.length || !hasLoansTable(conn)) return out;
  for (let i = 0; i < cardIds.length; i += MAX_PARAMS) {
    const ids = cardIds.slice(i, i + MAX_PARAMS);
    const rows = conn.prepare(
      `SELECT p.card_id, SUM(l.quantity) AS lent
       FROM card_loans l JOIN printings p ON p.uuid = l.printing_uuid
       WHERE l.user_id = ? AND l.returned_at IS NULL AND p.card_id IN (${ids.map(() => '?').join(',')})
       GROUP BY p.card_id`
    ).all(userId, ...ids);
    for (const r of rows) out.set(r.card_id, Math.max(0, Number(r.lent) || 0));
  }
  return out;
}
