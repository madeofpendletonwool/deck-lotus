/**
 * Moving owned copies in and out of decks. The rules are in src/db/ownership.js.
 */
import db from '../db/connection.js';
import { isBasicLand } from '../../shared/formats.js';
import { finishesOf, foilCopies } from '../../shared/finishes.js';
import { addToStack } from '../db/stacks.js';
import { BOARD_SQL, EXACT_DECK_SQL, claimFree, copiesOf, exactCap, fillDeck, releaseExcess, releaseExcessForAll } from '../db/ownership.js';

export { copiesOf };

const badRequest = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });

/** Give back copies the collection no longer has, for these cards (null: every card). */
export function releaseExcessCopies(userId, cardIds = null) {
  return releaseExcess(db, userId, cardIds);
}

export function releaseExcessCopiesForAll() {
  return releaseExcessForAll(db);
}

/** Put free copies into a deck row, up to `max` more. Inside the caller's transaction is fine. */
export function claimFreeCopies(userId, deckCardId, max = Infinity) {
  return claimFree(db, userId, deckCardId, max);
}

/**
 * After a deck's printings, foils or exact-version setting changed: copies that no longer match go
 * back to the collection, and rows take free ones that do.
 */
export function rematchDeck(userId, deckId) {
  const cardIds = db.all(`SELECT DISTINCT p.card_id FROM deck_cards dc JOIN printings p ON p.id = dc.printing_id WHERE dc.deck_id = ?`, [deckId]).map((r) => r.card_id);
  releaseExcess(db, userId, cardIds);
  return fillDeck(db, userId, deckId);
}

/** Free copies an exact-version deck's rows could take, as a Map card_id → copies. Null for other decks. */
export function exactFreeByCard(userId, deckId) {
  if (!isExactDeck(deckId)) return null;
  const out = new Map();
  for (const row of db.all(
    `SELECT dc.id, dc.quantity, dc.owned_quantity, p.card_id, 1 AS exact FROM deck_cards dc JOIN printings p ON p.id = dc.printing_id
     WHERE dc.deck_id = ? AND ${BOARD_SQL} != 'maybeboard' AND dc.owned_quantity < dc.quantity`, [deckId]
  )) {
    const n = Math.min(row.quantity - row.owned_quantity, freeFor(userId, row));
    if (n > 0) out.set(row.card_id, (out.get(row.card_id) || 0) + n);
  }
  return out;
}

export function isExactDeck(deckId) {
  return !!db.get(`SELECT ${EXACT_DECK_SQL} AS exact FROM decks d WHERE d.id = ?`, [deckId])?.exact;
}

/** Fill every row of a deck from free copies, for a deck that was just created or imported. */
export function claimFreeCopiesForDeck(userId, deckId) {
  return fillDeck(db, userId, deckId);
}

function rowFor(userId, deckId, deckCardId) {
  return db.get(
    `SELECT dc.id, dc.quantity, dc.owned_quantity, dc.proxy_quantity, dc.foil_quantity, dc.printing_id, p.card_id, p.set_code, p.collector_number, p.finishes, c.name,
            ${EXACT_DECK_SQL} AS exact, ${BOARD_SQL} AS board_type
     FROM deck_cards dc
     JOIN decks d ON d.id = dc.deck_id
     JOIN printings p ON p.id = dc.printing_id
     JOIN cards c ON c.id = p.card_id
     WHERE dc.id = ? AND dc.deck_id = ? AND d.user_id = ?`,
    [deckCardId, deckId, userId]
  );
}

/** Copies you own of the row's own printing, by finish: { foil, nonfoil }. Etched counts as foil. */
function versionOwned(userId, row) {
  const n = db.get(
    `SELECT COALESCE(SUM(CASE WHEN op.finish = 'nonfoil' THEN op.quantity END), 0) AS nonfoil,
            COALESCE(SUM(CASE WHEN op.finish != 'nonfoil' THEN op.quantity END), 0) AS foil
     FROM owned_printings op JOIN printings p ON p.id = op.printing_id
     WHERE op.user_id = ? AND p.card_id = ? AND p.set_code = ? AND p.collector_number IS ?`,
    [userId, row.card_id, row.set_code, row.collector_number]
  );
  return { foil: n.foil, nonfoil: n.nonfoil };
}

/** Free copies (in no deck) this row could take. */
function freeFor(userId, row, free = copiesOf(db, userId, row.card_id).free) {
  if (!row.exact) return free;
  return Math.max(0, Math.min(free, exactCap(db, userId, row.card_id, row.id) - row.owned_quantity));
}

/** Where this card's copies are, from the point of view of one deck. */
function ownershipView(userId, deckId, row) {
  const copies = copiesOf(db, userId, row.card_id);
  return {
    deck_card_id: row.id,
    card_id: row.card_id,
    name: row.name,
    quantity: row.quantity,
    owned_quantity: row.owned_quantity,
    proxy_quantity: row.proxy_quantity,
    collection_quantity: copies.owned,
    free_quantity: freeFor(userId, row, copies.free),
    // The deck only takes this exact printing and finish
    exact: row.exact ? 1 : 0,
    elsewhere: copies.decks.filter((d) => d.deck_id !== Number(deckId) && d.held > 0),
  };
}

export function getDeckCardOwnership(userId, deckId, deckCardId) {
  const row = rowFor(userId, deckId, deckCardId);
  if (!row) throw badRequest('Card not found in that deck', 404);
  return ownershipView(userId, deckId, row);
}

/** Add copies of a deck row's card to the collection, in the version the row asks for. */
function addDeckCopies(userId, row, count) {
  // Foils until you own as many as the row lists, then nonfoil
  const foil = Math.min(count, Math.max(0, foilCopies(row) - versionOwned(userId, row).foil));
  addToStack(db, { userId, printingId: row.printing_id, finish: finishesOf(row.finishes).etchedOnly ? 'etched' : 'foil', quantity: foil });
  addToStack(db, { userId, printingId: row.printing_id, quantity: count - foil });
  db.run(
    `INSERT INTO owned_cards (user_id, card_id, quantity) VALUES (?, ?, 1)
     ON CONFLICT(user_id, card_id) DO UPDATE SET quantity = 1`,
    [userId, row.card_id]
  );
}

/**
 * Set how many of a deck row's copies come from your collection.
 *
 * Going up, copies come from: free copies first, then the decks in `takeFrom` (in that order),
 * then, when `addToCollection` is set, new copies of the row's printing added to your collection.
 * Whatever can't be covered is reported as `short`. Going down, copies go back to the collection
 * as free copies. They are never removed from it.
 */
export function setDeckCardOwned(userId, deckId, deckCardId, { owned, takeFrom = [], addToCollection = false } = {}) {
  const wanted = Number(owned);
  if (!Number.isInteger(wanted) || wanted < 0) throw badRequest('owned must be a whole number of copies');
  if (!Array.isArray(takeFrom)) throw badRequest('takeFrom must be a list of deck ids');

  return db.transaction(() => {
    const row = rowFor(userId, deckId, deckCardId);
    if (!row) throw badRequest('Card not found in that deck', 404);
    if (row.board_type === 'maybeboard') throw badRequest("Maybeboard cards don't hold copies; move it to the mainboard or sideboard first");

    const target = Math.min(wanted, row.quantity);
    let have = row.owned_quantity;
    const moved = [];
    let added = 0;

    if (target <= have) {
      have = target;
    } else {
      have += Math.min(target - have, freeFor(userId, row));

      for (const fromId of takeFrom.map(Number)) {
        if (have >= target) break;
        if (!Number.isInteger(fromId) || fromId === Number(deckId)) continue;
        // Their sideboard gives copies up before their mainboard
        const rows = db.all(
          `SELECT dc.id, dc.owned_quantity, d.name AS deck_name FROM deck_cards dc
           JOIN decks d ON d.id = dc.deck_id JOIN printings p ON p.id = dc.printing_id
           WHERE d.id = ? AND d.user_id = ? AND p.card_id = ? AND dc.owned_quantity > 0
           ORDER BY CASE ${BOARD_SQL} WHEN 'sideboard' THEN 0 ELSE 1 END, dc.id DESC`,
          [fromId, userId, row.card_id]
        );
        let took = 0;
        for (const r of rows) {
          if (have >= target) break;
          let take = Math.min(r.owned_quantity, target - have);
          db.run(`UPDATE deck_cards SET owned_quantity = owned_quantity - ? WHERE id = ?`, [take, r.id]);
          if (row.exact) {
            // Their copies may be another version: only take what this deck can use
            const usable = Math.max(0, Math.min(take, exactCap(db, userId, row.card_id, row.id) - have));
            if (usable < take) db.run(`UPDATE deck_cards SET owned_quantity = owned_quantity + ? WHERE id = ?`, [take - usable, r.id]);
            take = usable;
          }
          have += take;
          took += take;
        }
        if (took) {
          moved.push({ deck_id: fromId, name: rows[0].deck_name, quantity: took });
          db.run(`UPDATE decks SET updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [fromId]);
        }
      }

      if (addToCollection && have < target) {
        added = target - have;
        addDeckCopies(userId, row, added);
        have = target;
      }
    }

    db.run(`UPDATE deck_cards SET owned_quantity = ? WHERE id = ?`, [have, row.id]);
    db.run(`UPDATE decks SET updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [deckId]);
    // Real copies push proxies out (migration 026's triggers), so read the row back
    const view = ownershipView(userId, deckId, rowFor(userId, deckId, deckCardId));
    return { ...view, short: Math.max(0, Math.min(wanted, row.quantity) - have), moved, added };
  });
}

/**
 * Fill a deck from your free copies wherever it's short: { claimed }.
 */
export function claimFreeForDeck(userId, deckId) {
  const deck = db.get(`SELECT id FROM decks WHERE id = ? AND user_id = ?`, [deckId, userId]);
  if (!deck) throw badRequest('Deck not found', 404);
  return db.transaction(() => {
    const claimed = claimFreeCopiesForDeck(userId, deckId);
    if (claimed) db.run(`UPDATE decks SET updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [deckId]);
    return { claimed };
  });
}

/**
 * Set how many of a deck row's copies are proxies. Proxies only fill the copies your collection
 * doesn't: the count is capped at quantity − owned copies in the row (the triggers enforce it).
 */
export function setDeckCardProxies(userId, deckId, deckCardId, proxied) {
  const wanted = Number(proxied);
  if (!Number.isInteger(wanted) || wanted < 0) throw badRequest('proxied must be a whole number of copies');
  return db.transaction(() => {
    const row = rowFor(userId, deckId, deckCardId);
    if (!row) throw badRequest('Card not found in that deck', 404);
    if (row.board_type === 'maybeboard') throw badRequest("Maybeboard cards can't be proxied; move it to the mainboard or sideboard first");
    db.run(`UPDATE deck_cards SET proxy_quantity = ? WHERE id = ?`, [wanted, row.id]);
    db.run(`UPDATE decks SET updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [deckId]);
    return ownershipView(userId, deckId, rowFor(userId, deckId, deckCardId));
  });
}

/**
 * Proxy, or stop proxying, many rows of a deck at once: { changed, proxied, skippedFree }.
 *
 * `mode` 'missing' proxies the copies each row is short. Copies your free (in no deck) copies
 * could cover aren't proxied; those are counted in `skippedFree` so the page can point at them.
 * Basic lands are left alone: nobody proxies a Mountain, and they aren't counted anywhere.
 * `mode` 'clear' takes the proxies off. `deckCardIds` limits it to those rows (default: all).
 */
export function setDeckProxies(userId, deckId, { mode, deckCardIds = null } = {}) {
  if (mode !== 'missing' && mode !== 'clear') throw badRequest("mode must be 'missing' or 'clear'");
  if (deckCardIds != null && !Array.isArray(deckCardIds)) throw badRequest('deckCardIds must be a list');
  const deck = db.get(`SELECT id FROM decks WHERE id = ? AND user_id = ?`, [deckId, userId]);
  if (!deck) throw badRequest('Deck not found', 404);
  const only = deckCardIds ? new Set(deckCardIds.map(Number)) : null;

  return db.transaction(() => {
    const rows = db.all(
      `SELECT dc.id, dc.quantity, dc.owned_quantity, dc.proxy_quantity, p.card_id, c.type_line, ${EXACT_DECK_SQL} AS exact
       FROM deck_cards dc JOIN decks d ON d.id = dc.deck_id JOIN printings p ON p.id = dc.printing_id JOIN cards c ON c.id = p.card_id
       WHERE dc.deck_id = ? AND ${BOARD_SQL} != 'maybeboard'
       ORDER BY CASE ${BOARD_SQL} WHEN 'mainboard' THEN 0 ELSE 1 END, dc.id`,
      [deckId]
    ).filter((r) => !only || only.has(r.id));

    const set = db.prepare(`UPDATE deck_cards SET proxy_quantity = ? WHERE id = ?`);
    const free = new Map();
    let changed = 0;
    let proxied = 0;
    let skippedFree = 0;
    for (const r of rows) {
      let target = 0;
      if (mode === 'missing') {
        if (isBasicLand(r)) continue;
        const short = Math.max(0, r.quantity - r.owned_quantity);
        if (!free.has(r.card_id)) free.set(r.card_id, copiesOf(db, userId, r.card_id).free);
        const fromFree = Math.min(short, freeFor(userId, r, free.get(r.card_id)));
        free.set(r.card_id, free.get(r.card_id) - fromFree);
        skippedFree += fromFree;
        target = short - fromFree;
      }
      if (target === r.proxy_quantity) continue;
      set.run(target, r.id);
      changed += 1;
      proxied += target - r.proxy_quantity;
    }
    if (changed) db.run(`UPDATE decks SET updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [deckId]);
    return { changed, proxied, skippedFree };
  });
}

/**
 * Mark a whole deck as yours or as proxies: { changed, added, claimed, proxied, released }.
 *
 * `as` 'owned': every copy comes from your collection. Free copies you already own go in first and
 * the rest are added to it, in the deck's printings and finishes. Your other decks keep theirs.
 * `as` 'proxy': the copies are proxies. Basic lands are left alone, as in setDeckProxies.
 * `replace` false only fills what's missing. True also changes rows already set the other way:
 * proxies become real copies, or real copies go back to your collection.
 */
export function setDeckOwnership(userId, deckId, { as, replace = false } = {}) {
  if (as !== 'owned' && as !== 'proxy') throw badRequest("as must be 'owned' or 'proxy'");
  if (!db.get(`SELECT id FROM decks WHERE id = ? AND user_id = ?`, [deckId, userId])) throw badRequest('Deck not found', 404);

  return db.transaction(() => {
    const rows = db.all(
      `SELECT dc.id, dc.quantity, dc.owned_quantity, dc.proxy_quantity, dc.foil_quantity, dc.printing_id, p.card_id, p.set_code, p.collector_number,
              p.finishes, c.type_line, ${EXACT_DECK_SQL} AS exact
       FROM deck_cards dc JOIN decks d ON d.id = dc.deck_id JOIN printings p ON p.id = dc.printing_id JOIN cards c ON c.id = p.card_id
       WHERE dc.deck_id = ? AND ${BOARD_SQL} != 'maybeboard'
       ORDER BY CASE ${BOARD_SQL} WHEN 'mainboard' THEN 0 ELSE 1 END, dc.id`,
      [deckId]
    );
    const out = { changed: 0, added: 0, claimed: 0, proxied: 0, released: 0 };
    const set = db.prepare(`UPDATE deck_cards SET owned_quantity = ?, proxy_quantity = ? WHERE id = ?`);
    for (const row of rows) {
      const { quantity, owned_quantity: owned, proxy_quantity: proxies } = row;
      let nextOwned = owned;
      let nextProxies = proxies;
      if (as === 'proxy') {
        if (isBasicLand(row)) continue;
        if (replace) nextOwned = 0;
        nextProxies = quantity - nextOwned;
      } else {
        if (replace) nextProxies = 0;
        const short = Math.max(0, quantity - owned - nextProxies);
        const claimed = Math.min(short, freeFor(userId, row));
        if (short > claimed) addDeckCopies(userId, row, short - claimed);
        nextOwned = owned + short;
        out.claimed += claimed;
        out.added += short - claimed;
      }
      if (nextOwned === owned && nextProxies === proxies) continue;
      set.run(nextOwned, nextProxies, row.id);
      out.changed += 1;
      out.proxied += Math.max(0, nextProxies - proxies);
      out.released += Math.max(0, owned - nextOwned);
    }
    if (out.changed) db.run(`UPDATE decks SET updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [deckId]);
    return out;
  });
}

/**
 * Where each of the user's decks stands, basic lands and maybeboards aside, as a Map deck_id →
 * { ready: 'owned' | 'proxy' | 'mixed' | null, missing }. Decks with no copies set at all are left out.
 */
export function deckReadiness(userId) {
  const rows = db.all(
    `SELECT dc.deck_id, SUM(dc.quantity) AS total, SUM(dc.owned_quantity) AS owned, SUM(dc.proxy_quantity) AS proxied
     FROM deck_cards dc JOIN decks d ON d.id = dc.deck_id JOIN printings p ON p.id = dc.printing_id JOIN cards c ON c.id = p.card_id
     WHERE d.user_id = ? AND ${BOARD_SQL} != 'maybeboard' AND COALESCE(c.type_line, '') NOT LIKE '%Basic%Land%'
     GROUP BY dc.deck_id HAVING owned + proxied > 0`,
    [userId]
  );
  return new Map(rows.map((r) => {
    const missing = Math.max(0, r.total - r.owned - r.proxied);
    return [r.deck_id, { missing, ready: missing ? null : !r.proxied ? 'owned' : !r.owned ? 'proxy' : 'mixed' }];
  }));
}
