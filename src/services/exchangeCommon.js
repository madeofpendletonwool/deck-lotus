/**
 * Helpers shared by loans, the sell list and trades: finding printings, counting copies of one
 * (printing, finish), and taking copies out of or putting them into the collection.
 *
 * Every read of owned_printings is a SUM over rows, and removing copies walks the rows, so this
 * keeps working when one (printing, finish) is split into several rows (condition, language or
 * storage location stacks).
 */
import db from '../db/connection.js';
import { BOARD_SQL } from '../db/ownership.js';
import { releaseExcessCopies } from './ownershipService.js';
import { bulkAddToInventory } from './inventoryService.js';
import { FINISHES } from '../../shared/exchange.js';

export const badRequest = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
export const MAX_PARAMS = 900;

export function chunked(ids, run) {
  const out = [];
  for (let i = 0; i < ids.length; i += MAX_PARAMS) out.push(...run(ids.slice(i, i + MAX_PARAMS)));
  return out;
}
export const ph = (list) => list.map(() => '?').join(',');

export function parseFinish(value) {
  if (value == null || value === '') return 'nonfoil';
  if (!FINISHES.includes(value)) throw badRequest(`finish must be one of ${FINISHES.join(', ')}`);
  return value;
}

export function parseQuantity(value, label = 'quantity') {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 9999) throw badRequest(`${label} must be a whole number of copies`);
  return n;
}

/** A printing by id or UUID, with its card: { id, uuid, card_id, name, set_code, collector_number, ... }. */
export function findPrinting({ printingId, printingUuid }) {
  const row = printingUuid
    ? db.get(`SELECT p.id, p.uuid, p.card_id, p.set_code, p.collector_number, p.rarity, p.image_url, p.tcgplayer_product_id, c.name
              FROM printings p JOIN cards c ON c.id = p.card_id WHERE p.uuid = ?`, [String(printingUuid)])
    : db.get(`SELECT p.id, p.uuid, p.card_id, p.set_code, p.collector_number, p.rarity, p.image_url, p.tcgplayer_product_id, c.name
              FROM printings p JOIN cards c ON c.id = p.card_id WHERE p.id = ?`, [Number(printingId)]);
  if (!row) throw badRequest('Printing not found', 404);
  return row;
}

/** Copies of one printing in one finish the user owns. */
export function ownedOf(userId, printingId, finish) {
  return db.get(
    `SELECT COALESCE(SUM(quantity), 0) AS n FROM owned_printings WHERE user_id = ? AND printing_id = ? AND finish = ?`,
    [userId, printingId, finish]
  ).n;
}

/** Copies of one printing in one finish out on loan. */
export function lentOf(userId, printingUuid, finish, exceptLoanId = null) {
  return db.get(
    `SELECT COALESCE(SUM(quantity), 0) AS n FROM card_loans
     WHERE user_id = ? AND printing_uuid = ? AND finish = ? AND returned_at IS NULL${exceptLoanId ? ' AND id != ?' : ''}`,
    [userId, printingUuid, finish, ...(exceptLoanId ? [exceptLoanId] : [])]
  ).n;
}

/** Copies of one card each of the user's decks holds: Map deck_id → { name, held }. */
export function deckHoldings(userId, cardId) {
  const rows = db.all(
    `SELECT d.id, d.name, SUM(dc.owned_quantity) AS held
     FROM deck_cards dc JOIN decks d ON d.id = dc.deck_id JOIN printings p ON p.id = dc.printing_id
     WHERE d.user_id = ? AND p.card_id = ? AND ${BOARD_SQL} != 'maybeboard'
     GROUP BY d.id`,
    [userId, cardId]
  );
  return new Map(rows.map((r) => [r.id, { name: r.name, held: Number(r.held) || 0 }]));
}

/** Which decks lost copies between two deckHoldings snapshots: [[deck_id, copies], ...]. */
export function holdingsLost(before, after) {
  const out = [];
  for (const [id, b] of before) {
    const lost = b.held - (after.get(id)?.held || 0);
    if (lost > 0) out.push([id, lost]);
  }
  return out;
}

/**
 * Take copies of one (printing, finish) out of the collection, smallest rows first, and let decks
 * give back copies that are gone. Copies on loan can't be removed: they aren't here.
 */
export function removeOwnedCopies(userId, printing, finish, quantity) {
  const onHand = ownedOf(userId, printing.id, finish) - lentOf(userId, printing.uuid, finish);
  if (quantity > onHand) {
    throw badRequest(`You only have ${Math.max(0, onHand)} ${finish === 'nonfoil' ? '' : `${finish} `}${printing.name} (${printing.set_code}) on hand`);
  }
  let left = quantity;
  const rows = db.all(
    `SELECT id, quantity FROM owned_printings WHERE user_id = ? AND printing_id = ? AND finish = ? ORDER BY quantity, id`,
    [userId, printing.id, finish]
  );
  for (const r of rows) {
    if (!left) break;
    const take = Math.min(r.quantity, left);
    if (take === r.quantity) db.run(`DELETE FROM owned_printings WHERE id = ?`, [r.id]);
    else db.run(`UPDATE owned_printings SET quantity = quantity - ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [take, r.id]);
    left -= take;
  }
  // owned_cards is the card-level "do I own this" flag other queries still read
  const still = db.get(
    `SELECT 1 FROM owned_printings op JOIN printings p ON p.id = op.printing_id WHERE op.user_id = ? AND p.card_id = ? LIMIT 1`,
    [userId, printing.card_id]
  );
  if (!still) db.run(`DELETE FROM owned_cards WHERE user_id = ? AND card_id = ?`, [userId, printing.card_id]);
  releaseExcessCopies(userId, [printing.card_id]);
}

/** Add copies through the inventory's own bulk add, so new copies land wherever it puts them. */
export function addOwnedCopies(userId, printing, finish, quantity) {
  const result = bulkAddToInventory(userId, [{ printingId: printing.id, quantity, finish }]);
  if (result.failed) throw badRequest(result.errors[0]?.error || 'Could not add the copies');
}

/**
 * Put free copies of a card into the user's decks that are short of it, in the usual hand-out
 * order (oldest deck first, mainboard first). `preferDecks` [[deck_id, max], ...] go first, so a
 * returned loan refills the decks it was taken from. Returns [[deck_id, copies], ...].
 */
export function handOutFree(userId, cardId, preferDecks = []) {
  const rows = db.all(
    `SELECT dc.id, dc.deck_id, dc.quantity, dc.owned_quantity, dc.proxy_quantity
     FROM deck_cards dc JOIN decks d ON d.id = dc.deck_id JOIN printings p ON p.id = dc.printing_id
     WHERE d.user_id = ? AND p.card_id = ? AND ${BOARD_SQL} != 'maybeboard' AND dc.owned_quantity < dc.quantity
     ORDER BY d.created_at, d.id, CASE ${BOARD_SQL} WHEN 'mainboard' THEN 0 ELSE 1 END, dc.id`,
    [userId, cardId]
  );
  if (!rows.length) return [];
  const owned = db.get(
    `SELECT COALESCE(SUM(op.quantity), 0) AS n FROM owned_printings op JOIN printings p ON p.id = op.printing_id
     WHERE op.user_id = ? AND p.card_id = ?`, [userId, cardId]).n;
  const lent = db.get(
    `SELECT COALESCE(SUM(l.quantity), 0) AS n FROM card_loans l JOIN printings p ON p.uuid = l.printing_uuid
     WHERE l.user_id = ? AND p.card_id = ? AND l.returned_at IS NULL`, [userId, cardId]).n;
  const assigned = db.get(
    `SELECT COALESCE(SUM(dc.owned_quantity), 0) AS n FROM deck_cards dc JOIN decks d ON d.id = dc.deck_id JOIN printings p ON p.id = dc.printing_id
     WHERE d.user_id = ? AND p.card_id = ?`, [userId, cardId]).n;
  let free = Math.max(0, owned - lent - assigned);
  const given = new Map();
  const give = (row, max) => {
    const n = Math.min(free, max, row.quantity - row.owned_quantity);
    if (n <= 0) return 0;
    db.run(`UPDATE deck_cards SET owned_quantity = owned_quantity + ? WHERE id = ?`, [n, row.id]);
    row.owned_quantity += n;
    free -= n;
    given.set(row.deck_id, (given.get(row.deck_id) || 0) + n);
    return n;
  };
  for (const [deckId, max] of preferDecks) {
    let left = max;
    for (const r of rows.filter((x) => x.deck_id === deckId)) left -= give(r, left);
  }
  // Only decks the copies came from are refilled automatically; others keep using the
  // "claim free copies" button, as they do when copies are added any other way
  for (const id of given.keys()) db.run(`UPDATE decks SET updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [id]);
  return [...given];
}

/** Prices per provider and type for printing UUIDs: Map uuid → { provider: { normal, foil, etched } }. */
export function pricesFor(uuids) {
  const out = new Map();
  const list = [...new Set(uuids)].filter(Boolean);
  for (const r of chunked(list, (ids) => db.all(
    `SELECT printing_uuid, provider, price_type, price FROM prices WHERE printing_uuid IN (${ph(ids)})`, ids))) {
    if (!out.has(r.printing_uuid)) out.set(r.printing_uuid, {});
    const p = out.get(r.printing_uuid);
    p[r.provider] ??= {};
    p[r.provider][r.price_type] = r.price;
  }
  return out;
}

/** The market price (TCGplayer, then Card Kingdom, then Mana Pool) of one copy in a finish. */
export function marketPrice(prices, finish) {
  for (const provider of ['tcgplayer', 'cardkingdom', 'manapool']) {
    const p = prices?.[provider];
    if (!p) continue;
    const v = finish === 'foil' ? p.foil : finish === 'etched' ? p.etched ?? p.foil : p.normal;
    if (v != null) return v;
  }
  for (const provider of ['tcgplayer', 'cardkingdom', 'manapool']) {
    const p = prices?.[provider];
    const v = p?.normal ?? p?.foil ?? p?.etched;
    if (v != null) return v;
  }
  return null;
}
