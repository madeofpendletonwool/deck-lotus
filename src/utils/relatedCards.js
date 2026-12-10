/**
 * Related cards from MTGJSON. A card's `relatedCards` holds names for `spellbook` and
 * `reverseRelated`, but token uuids (rows of MTGJSON's `tokens` table) for `tokens`. Deck Lotus
 * doesn't import tokens as cards, so the import stores a token by its name instead.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True for an MTGJSON uuid, which is what older imports stored for tokens. */
export function isUuid(value) {
  return UUID.test(String(value ?? ''));
}

/**
 * The related_cards rows for one card: [card_name, related_name, relation_type]. Token uuids
 * become names through `tokenNames` (uuid → name); ones it doesn't know are dropped. `seen`
 * (shared across cards) drops rows already made, since a card appears once per printing.
 */
export function relatedRows(cardName, related, tokenNames = new Map(), seen = new Set()) {
  const out = [];
  if (!related || typeof related !== 'object') return out;
  for (const [relation, values] of Object.entries(related)) {
    if (!Array.isArray(values)) continue;
    for (const value of values) {
      const name = isUuid(value) ? tokenNames.get(value) : value;
      if (!name) continue;
      const key = `${cardName}\u0000${relation}\u0000${name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push([cardName, name, relation]);
    }
  }
  return out;
}

/**
 * The tokens a deck's cards make: rows of { token, maker } → [{ name, makers: [card names] }],
 * by token name.
 */
export function groupDeckTokens(rows) {
  const byName = new Map();
  for (const { token, maker } of rows) {
    if (!token || isUuid(token)) continue;
    if (!byName.has(token)) byName.set(token, new Set());
    byName.get(token).add(maker);
  }
  return [...byName.entries()]
    .map(([name, makers]) => ({ name, makers: [...makers].sort((a, b) => a.localeCompare(b)) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
