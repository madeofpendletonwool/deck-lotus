/**
 * Helpers for entering a player's deck from a photo: finding a cube card from a few typed
 * letters, reading a count in front of it, and knowing which cards other seats already hold.
 */

const words = (s) => String(s || '').toLowerCase().replace(/[’']/g, '').split(/[^a-z0-9]+/).filter(Boolean);

/** "3 orni" -> { quantity: 3, query: 'orni' }; "orni" -> quantity 1. */
export function parseEntryQuery(text) {
  const m = String(text || '').trim().match(/^(\d{1,2})\s*x?\s+(.*)$/i);
  return m ? { quantity: Math.max(1, Number(m[1])), query: m[2].trim() } : { quantity: 1, query: String(text || '').trim() };
}

/**
 * Cards whose name matches a query, best first. Every typed word must start a word of the name
 * ("glim nat" finds Glimpse of Nature); failing that, the letters may appear anywhere in it.
 * Names starting with the query rank first, then shorter names.
 */
export function searchCards(cards, query, limit = 8) {
  const q = words(query);
  if (!q.length) return [];
  const scored = [];
  for (const card of cards) {
    const nameWords = words(card.name);
    const joined = nameWords.join(' ');
    let score = -1;
    if (q.every((w) => nameWords.some((nw) => nw.startsWith(w)))) {
      score = joined.startsWith(q.join(' ')) ? 3 : nameWords[0].startsWith(q[0]) ? 2 : 1;
    } else if (joined.replace(/ /g, '').includes(q.join(''))) {
      score = 0;
    }
    if (score >= 0) scored.push({ card, score });
  }
  scored.sort((a, b) => b.score - a.score || a.card.name.length - b.card.name.length || a.card.name.localeCompare(b.card.name));
  return scored.slice(0, limit).map((s) => s.card);
}

/**
 * Cards other seats at this event already hold, as name -> [players], counting only copies
 * beyond what the cube has: in a singleton cube, a card one player has can't be in another's
 * deck. Basic lands and cards the cube has many of (the key card) are never "taken".
 * cubeQty: name -> copies in the cube.
 */
export function takenByOthers(event, seatId, cubeQty) {
  const held = new Map(); // name -> { copies, players }
  for (const seat of event.seats || []) {
    if (seat.id === seatId) continue;
    for (const [name, q] of [...(seat.main || []), ...(seat.side || [])]) {
      if (!held.has(name)) held.set(name, { copies: 0, players: [] });
      const h = held.get(name);
      h.copies += q;
      if (!h.players.includes(seat.player)) h.players.push(seat.player);
    }
  }
  const taken = new Map();
  for (const [name, h] of held) {
    const inCube = cubeQty.get(name);
    if (!inCube) continue; // basics and anything from outside the cube
    if (h.copies >= inCube) taken.set(name, h.players);
  }
  return taken;
}

/** A map of name -> quantity as the [[name, qty]] list the server stores, sorted by name. */
export function mapToList(map) {
  return [...map].filter(([, q]) => q > 0).sort((a, b) => a[0].localeCompare(b[0]));
}
