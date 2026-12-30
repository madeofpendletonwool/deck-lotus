/**
 * Writing owned copies. Since migration 031 a row of owned_printings is a "stack": identical copies
 * (printing, finish, condition, language) in one place. Everything that adds, removes or sets owned
 * copies goes through here, so the stack key is honored in one spot.
 *
 * Callers that don't know about copy details (the Android scanner, the card detail's +/−, decks
 * adding to the collection, older backups) get the default stack: near mint, English, nowhere.
 *
 * Takes a connection with `prepare()` (better-sqlite3 or the app's DbAdapter), like ownership.js.
 */
import { convert, LEGACY_CURRENCY } from '../../shared/currency.js';
import { DEFAULT_CONDITION, DEFAULT_LANGUAGE, mergedPrice, pickRemovals } from '../../shared/copies.js';

const KEY_SQL = `user_id = ? AND printing_id = ? AND finish = ? AND condition = ? AND language = ? AND IFNULL(location_id, 0) = IFNULL(?, 0)`;

const keyOf = (s) => [s.userId, s.printingId, s.finish || 'nonfoil', s.condition || DEFAULT_CONDITION, s.language || DEFAULT_LANGUAGE, s.locationId ?? null];

/** The stack with this key, or undefined. */
export function findStack(conn, key) {
  return conn.prepare(`SELECT * FROM owned_printings WHERE ${KEY_SQL}`).get(...keyOf(key));
}

/**
 * The price of copies joining a stack: { price, currency, note }. Two currencies are averaged at the
 * latest exchange rate, in the stack's. With no rate to do that, the stack keeps its price and the
 * other one goes into the notes, so it isn't lost.
 */
export function joinedPrice(conn, userId, stack, quantity, price, currency) {
  if (price == null) return { price: stack.purchase_price, currency: stack.purchase_currency, note: null };
  if (stack.purchase_price == null) return { price, currency, note: null };
  const legacy = () => conn.prepare('SELECT legacy_currency FROM users WHERE id = ?').get(userId)?.legacy_currency || LEGACY_CURRENCY;
  const from = currency || legacy();
  const to = stack.purchase_currency || legacy();
  const row = from === to ? null : conn.prepare('SELECT rates FROM exchange_rates WHERE id = 1').get();
  const same = convert(price, from, to, row ? JSON.parse(row.rates) : {});
  if (same == null) return { price: stack.purchase_price, currency: stack.purchase_currency, note: `${quantity} bought at ${from} ${Number(price).toFixed(2)} each` };
  return { price: mergedPrice(stack.quantity, stack.purchase_price, quantity, same), currency: stack.purchase_currency || currency, note: null };
}

/**
 * Add copies to the stack with this key, creating it if needed. A purchase price is averaged with
 * the stack's (mergedPrice); acquired date and notes are kept if the stack has them already.
 * Returns the stack id.
 */
export function addToStack(conn, { userId, printingId, finish = 'nonfoil', condition = DEFAULT_CONDITION, language = DEFAULT_LANGUAGE,
  locationId = null, quantity, purchasePrice = null, purchaseCurrency = null, acquiredAt = null, notes = null }) {
  const qty = Math.max(0, Math.trunc(Number(quantity) || 0));
  const key = { userId, printingId, finish, condition, language, locationId };
  const existing = findStack(conn, key);
  if (existing) {
    if (!qty) return existing.id;
    const paid = joinedPrice(conn, userId, existing, qty, purchasePrice, purchaseCurrency);
    const allNotes = [existing.notes || notes, paid.note].filter(Boolean).join('; ') || null;
    conn.prepare(
      `UPDATE owned_printings SET quantity = quantity + ?, purchase_price = ?, purchase_currency = ?, acquired_at = COALESCE(acquired_at, ?),
         notes = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`
    ).run(qty, paid.price, paid.currency, acquiredAt, allNotes, existing.id);
    return existing.id;
  }
  if (!qty) return null;
  const info = conn.prepare(
    `INSERT INTO owned_printings (user_id, printing_id, quantity, finish, condition, language, location_id, purchase_price, purchase_currency, acquired_at, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(...keyOf(key).slice(0, 2), qty, ...keyOf(key).slice(2), purchasePrice, purchasePrice == null ? null : purchaseCurrency, acquiredAt, notes);
  return Number(info.lastInsertRowid);
}

/** Every stack of one printing in one finish. */
export function stacksOf(conn, userId, printingId, finish) {
  return conn.prepare(`SELECT * FROM owned_printings WHERE user_id = ? AND printing_id = ? AND finish = ? ORDER BY id`)
    .all(userId, printingId, finish);
}

/** Copies of one printing in one finish, across its stacks. */
export function printingTotal(conn, userId, printingId, finish) {
  return Number(conn.prepare(`SELECT COALESCE(SUM(quantity), 0) AS n FROM owned_printings WHERE user_id = ? AND printing_id = ? AND finish = ?`)
    .get(userId, printingId, finish).n);
}

/** Take `count` copies of a printing and finish away, in pickRemovals order. Returns copies removed. */
export function removeCopies(conn, userId, printingId, finish, count) {
  let removed = 0;
  const lower = conn.prepare(`UPDATE owned_printings SET quantity = quantity - ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`);
  const drop = conn.prepare(`DELETE FROM owned_printings WHERE id = ?`);
  for (const { id, take } of pickRemovals(stacksOf(conn, userId, printingId, finish), count)) {
    const stack = conn.prepare(`SELECT quantity FROM owned_printings WHERE id = ?`).get(id);
    if (stack.quantity - take <= 0) drop.run(id);
    else lower.run(take, id);
    removed += take;
  }
  return removed;
}

/**
 * Set how many copies of a printing in one finish you own, whatever stacks they're in. More copies
 * go on the default stack; fewer come off in pickRemovals order. 0 removes every stack.
 * With a single default stack this is exactly the old one-row-per-printing behavior.
 */
export function setPrintingTotal(conn, userId, printingId, finish, quantity) {
  const target = Math.max(0, Math.trunc(Number(quantity) || 0));
  if (target === 0) {
    conn.prepare(`DELETE FROM owned_printings WHERE user_id = ? AND printing_id = ? AND finish = ?`).run(userId, printingId, finish);
    return 0;
  }
  const have = printingTotal(conn, userId, printingId, finish);
  if (target > have) addToStack(conn, { userId, printingId, finish, quantity: target - have });
  else if (target < have) removeCopies(conn, userId, printingId, finish, have - target);
  return target;
}

/**
 * Move `quantity` copies (default: all) out of one stack into the stack with the changed key
 * fields, merging if it exists. `changes` may set condition, language, locationId, purchasePrice,
 * purchaseCurrency, acquiredAt, notes. Returns the id of the stack the copies ended up in.
 */
export function moveFromStack(conn, stack, changes = {}, quantity = stack.quantity) {
  const qty = Math.min(stack.quantity, Math.max(0, Math.trunc(Number(quantity) || 0)));
  if (!qty) return stack.id;
  const has = (k) => Object.prototype.hasOwnProperty.call(changes, k);
  const target = {
    userId: stack.user_id,
    printingId: stack.printing_id,
    finish: stack.finish,
    condition: has('condition') ? changes.condition : stack.condition,
    language: has('language') ? changes.language : stack.language,
    locationId: has('locationId') ? changes.locationId : stack.location_id,
  };
  const price = has('purchasePrice') ? changes.purchasePrice : stack.purchase_price;
  const currency = price == null ? null : has('purchaseCurrency') ? changes.purchaseCurrency : stack.purchase_currency;
  const acquiredAt = has('acquiredAt') ? changes.acquiredAt : stack.acquired_at;
  const notes = has('notes') ? changes.notes : stack.notes;
  const existing = findStack(conn, target);

  if (existing && existing.id === stack.id) {
    // Same key: only the details change, for the whole stack
    conn.prepare(`UPDATE owned_printings SET purchase_price = ?, purchase_currency = ?, acquired_at = ?, notes = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
      .run(price, currency, acquiredAt, notes, stack.id);
    return stack.id;
  }
  if (qty === stack.quantity && !existing) {
    // The whole stack changes key: update in place so it keeps its id
    conn.prepare(
      `UPDATE owned_printings SET condition = ?, language = ?, location_id = ?, purchase_price = ?, purchase_currency = ?, acquired_at = ?, notes = ?,
         updated_at = CURRENT_TIMESTAMP WHERE id = ?`
    ).run(target.condition, target.language, target.locationId, price, currency, acquiredAt, notes, stack.id);
    return stack.id;
  }
  if (qty === stack.quantity) conn.prepare(`DELETE FROM owned_printings WHERE id = ?`).run(stack.id);
  else conn.prepare(`UPDATE owned_printings SET quantity = quantity - ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(qty, stack.id);
  return addToStack(conn, { ...target, quantity: qty, purchasePrice: price, purchaseCurrency: currency, acquiredAt, notes });
}
