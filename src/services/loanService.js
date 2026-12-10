/**
 * Lending copies to people: one card, or a whole deck.
 *
 * How lending meets per-deck ownership (src/db/ownership.js, src/db/loans.js): a lent copy still
 * counts as owned, but it's unavailable, so it comes out of the pool decks are handed copies from.
 *   - Lending from the inventory uses free copies first. When there aren't enough, the newest deck
 *     gives its copy up (sideboard first), exactly as if the collection had shrunk, unless you name
 *     a deck to take it from.
 *   - "Lend this deck" lends every copy the deck holds and takes them out of that deck.
 * Either way the loan remembers which decks gave copies up (taken_from). Those decks show the copies
 * as missing, tagged "lent to Jake", and when the loan comes back the copies go straight back into
 * them. Copies that were free when lent come back free.
 */
import cron from 'node-cron';
import db from '../db/connection.js';
import { BOARD_SQL } from '../db/ownership.js';
import { releaseExcessCopies } from './ownershipService.js';
import { sendLoanReminder } from './notificationService.js';
import { emit } from './eventBus.js';
import { loanStatus } from '../../shared/exchange.js';
import {
  badRequest, chunked, ph, parseFinish, parseQuantity, findPrinting, ownedOf, lentOf,
  deckHoldings, holdingsLost, handOutFree,
} from './exchangeCommon.js';

const today = () => new Date().toISOString().slice(0, 10);

function cleanText(value, max, label) {
  const s = String(value ?? '').trim().slice(0, max);
  if (!s && label) throw badRequest(`${label} is required`);
  return s || null;
}

function cleanDate(value) {
  if (value == null || value === '') return null;
  const s = String(value).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw badRequest('due date must be YYYY-MM-DD');
  return s;
}

const parseTaken = (text) => {
  try {
    const v = JSON.parse(text || '[]');
    return Array.isArray(v) ? v.filter((e) => Array.isArray(e) && Number.isInteger(e[0]) && e[1] > 0) : [];
  } catch {
    return [];
  }
};

const LOAN_SELECT = `
  SELECT l.id, l.printing_uuid, l.finish, l.quantity, l.borrower, l.deck_id, l.taken_from, l.lent_at, l.due_at,
         l.returned_at, l.notes, d.name AS deck_name,
         p.id AS printing_id, p.card_id, p.set_code, p.collector_number, p.image_url, c.name
  FROM card_loans l
  LEFT JOIN printings p ON p.id = (SELECT MIN(id) FROM printings WHERE uuid = l.printing_uuid)
  LEFT JOIN cards c ON c.id = p.card_id
  LEFT JOIN decks d ON d.id = l.deck_id`;

function shape(row, deckNames = new Map()) {
  const taken = parseTaken(row.taken_from);
  return {
    ...row,
    taken_from: taken.map(([id, n]) => ({ deck_id: id, name: deckNames.get(id) || null, quantity: n })),
    status: loanStatus(row, today()),
  };
}

function deckNamesFor(rows) {
  const ids = [...new Set(rows.flatMap((r) => parseTaken(r.taken_from).map((e) => e[0])))];
  if (!ids.length) return new Map();
  return new Map(chunked(ids, (c) => db.all(`SELECT id, name FROM decks WHERE id IN (${ph(c)})`, c)).map((d) => [d.id, d.name]));
}

/** The user's loans: status 'active' (out or overdue), 'returned', or 'all'. Newest first. */
export function listLoans(userId, { status = 'all', cardId = null } = {}) {
  const where = ['l.user_id = ?'];
  const params = [userId];
  if (status === 'active') where.push('l.returned_at IS NULL');
  if (status === 'returned') where.push('l.returned_at IS NOT NULL');
  if (cardId) {
    where.push('p.card_id = ?');
    params.push(Number(cardId));
  }
  const rows = db.all(`${LOAN_SELECT} WHERE ${where.join(' AND ')}
    ORDER BY l.returned_at IS NOT NULL, COALESCE(l.returned_at, '') DESC, l.due_at IS NULL, l.due_at, l.lent_at DESC, l.id DESC`, params);
  const names = deckNamesFor(rows);
  return rows.map((r) => shape(r, names));
}

function getLoan(userId, id) {
  const row = db.get(`${LOAN_SELECT} WHERE l.id = ? AND l.user_id = ?`, [Number(id), userId]);
  if (!row) throw badRequest('Loan not found', 404);
  return shape(row, deckNamesFor([row]));
}

/** Take up to `count` held copies of a card out of one deck, sideboard first. Returns copies taken. */
function takeFromDeck(userId, deckId, cardId, count) {
  const rows = db.all(
    `SELECT dc.id, dc.owned_quantity FROM deck_cards dc JOIN decks d ON d.id = dc.deck_id JOIN printings p ON p.id = dc.printing_id
     WHERE d.id = ? AND d.user_id = ? AND p.card_id = ? AND dc.owned_quantity > 0 AND ${BOARD_SQL} != 'maybeboard'
     ORDER BY CASE ${BOARD_SQL} WHEN 'sideboard' THEN 0 ELSE 1 END, dc.id DESC`,
    [deckId, userId, cardId]
  );
  let left = count;
  for (const r of rows) {
    if (!left) break;
    const n = Math.min(left, r.owned_quantity);
    db.run(`UPDATE deck_cards SET owned_quantity = owned_quantity - ? WHERE id = ?`, [n, r.id]);
    left -= n;
  }
  return count - left;
}

function touchDecks(ids) {
  for (const id of new Set(ids)) db.run(`UPDATE decks SET updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [id]);
}

/**
 * Lend copies of one printing in one finish: { printingId | printingUuid, finish, quantity, borrower,
 * dueAt?, notes?, fromDeckId? }. fromDeckId takes the copies out of that deck first; otherwise free
 * copies go first and then the newest decks give theirs up.
 */
export function createLoan(userId, body = {}) {
  const finish = parseFinish(body.finish);
  const quantity = parseQuantity(body.quantity ?? 1);
  const borrower = cleanText(body.borrower, 60, 'Borrower');
  const dueAt = cleanDate(body.dueAt);
  const notes = cleanText(body.notes, 500);
  const fromDeckId = body.fromDeckId == null || body.fromDeckId === '' ? null : Number(body.fromDeckId);

  return db.transaction(() => {
    const printing = findPrinting(body);
    const onHand = ownedOf(userId, printing.id, finish) - lentOf(userId, printing.uuid, finish);
    if (quantity > onHand) {
      throw badRequest(`You have ${Math.max(0, onHand)} ${finish === 'nonfoil' ? '' : `${finish} `}cop${onHand === 1 ? 'y' : 'ies'} of that printing on hand`);
    }
    if (fromDeckId != null && !db.get(`SELECT 1 FROM decks WHERE id = ? AND user_id = ?`, [fromDeckId, userId])) {
      throw badRequest('Deck not found', 404);
    }
    const before = deckHoldings(userId, printing.card_id);
    if (fromDeckId != null) takeFromDeck(userId, fromDeckId, printing.card_id, quantity);
    const info = db.run(
      `INSERT INTO card_loans (user_id, printing_uuid, finish, quantity, borrower, due_at, notes) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [userId, printing.uuid, finish, quantity, borrower, dueAt, notes]
    );
    // The pool just shrank; decks give back what it no longer covers
    releaseExcessCopies(userId, [printing.card_id]);
    const lost = holdingsLost(before, deckHoldings(userId, printing.card_id));
    if (lost.length) {
      db.run(`UPDATE card_loans SET taken_from = ? WHERE id = ?`, [JSON.stringify(lost), info.lastInsertRowid]);
      touchDecks(lost.map((e) => e[0]));
    }
    return getLoan(userId, info.lastInsertRowid);
  });
}

/**
 * Lend every copy a deck holds (main and side): { borrower, dueAt?, notes? }. Each card's copies are
 * lent from the printing the deck lists when you own it, then your other printings, nonfoil first.
 * Returns { loans, copies, cards }.
 */
export function lendDeck(userId, deckId, body = {}) {
  const borrower = cleanText(body.borrower, 60, 'Borrower');
  const dueAt = cleanDate(body.dueAt);
  const notes = cleanText(body.notes, 500);
  const deck = db.get(`SELECT id, name FROM decks WHERE id = ? AND user_id = ?`, [deckId, userId]);
  if (!deck) throw badRequest('Deck not found', 404);

  return db.transaction(() => {
    const rows = db.all(
      `SELECT dc.id, dc.printing_id, dc.owned_quantity, p.card_id FROM deck_cards dc JOIN printings p ON p.id = dc.printing_id
       WHERE dc.deck_id = ? AND dc.owned_quantity > 0 AND ${BOARD_SQL} != 'maybeboard'
       ORDER BY CASE ${BOARD_SQL} WHEN 'mainboard' THEN 0 ELSE 1 END, dc.id`,
      [deck.id]
    );
    if (!rows.length) throw badRequest("None of your copies are in this deck, so there's nothing to lend");
    const insert = db.prepare(
      `INSERT INTO card_loans (user_id, printing_uuid, finish, quantity, borrower, deck_id, taken_from, due_at, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    // Copies available per (printing, finish), shared across rows of the same card
    const owned = new Map();
    const ownedRows = (cardId) => {
      if (!owned.has(cardId)) {
        owned.set(cardId, db.all(
          `SELECT op.printing_id, p.uuid, op.finish, SUM(op.quantity) AS quantity
           FROM owned_printings op JOIN printings p ON p.id = op.printing_id
           WHERE op.user_id = ? AND p.card_id = ? GROUP BY op.printing_id, op.finish`,
          [userId, cardId]
        ).map((r) => ({ ...r, available: r.quantity - lentOf(userId, r.uuid, r.finish) })));
      }
      return owned.get(cardId);
    };
    let loans = 0;
    let copies = 0;
    const cards = new Set();
    for (const row of rows) {
      let left = row.owned_quantity;
      const options = ownedRows(row.card_id).filter((o) => o.available > 0).sort((a, b) =>
        (b.printing_id === row.printing_id) - (a.printing_id === row.printing_id)
        || (a.finish === 'nonfoil' ? 0 : 1) - (b.finish === 'nonfoil' ? 0 : 1)
        || b.available - a.available);
      for (const o of options) {
        if (!left) break;
        const n = Math.min(left, o.available);
        insert.run(userId, o.uuid, o.finish, n, borrower, deck.id, JSON.stringify([[deck.id, n]]), dueAt, notes);
        o.available -= n;
        left -= n;
        loans += 1;
        copies += n;
      }
      const lent = row.owned_quantity - left;
      db.run(`UPDATE deck_cards SET owned_quantity = owned_quantity - ? WHERE id = ?`, [lent, row.id]);
      cards.add(row.card_id);
    }
    releaseExcessCopies(userId, [...cards]);
    touchDecks([deck.id]);
    return { loans, copies, cards: cards.size, deck: { id: deck.id, name: deck.name } };
  });
}

/** Mark a loan returned. Its copies go back into the decks they were taken from, as far as they fit. */
export function returnLoan(userId, id) {
  return db.transaction(() => {
    const loan = getLoan(userId, id);
    if (loan.returned_at) return { loan, restored: [] };
    db.run(`UPDATE card_loans SET returned_at = CURRENT_TIMESTAMP WHERE id = ?`, [loan.id]);
    const restored = loan.card_id
      ? handOutFree(userId, loan.card_id, loan.taken_from.map((t) => [t.deck_id, t.quantity]))
      : [];
    return { loan: getLoan(userId, id), restored: restored.map(([deckId, n]) => ({ deck_id: deckId, quantity: n })) };
  });
}

/** Every open loan of a deck's lend-out comes back. */
export function returnDeckLoans(userId, deckId) {
  const ids = db.all(`SELECT id FROM card_loans WHERE user_id = ? AND deck_id = ? AND returned_at IS NULL`, [userId, deckId]).map((r) => r.id);
  let copies = 0;
  for (const id of ids) copies += returnLoan(userId, id).restored.reduce((n, r) => n + r.quantity, 0);
  return { returned: ids.length, restored: copies };
}

/** Change a loan's borrower, due date, notes or (while out) quantity. */
export function updateLoan(userId, id, body = {}) {
  return db.transaction(() => {
    const loan = getLoan(userId, id);
    const sets = [];
    const params = [];
    if ('borrower' in body) { sets.push('borrower = ?'); params.push(cleanText(body.borrower, 60, 'Borrower')); }
    if ('dueAt' in body) { sets.push('due_at = ?', 'reminded_at = NULL'); params.push(cleanDate(body.dueAt)); }
    if ('notes' in body) { sets.push('notes = ?'); params.push(cleanText(body.notes, 500)); }
    if ('quantity' in body && !loan.returned_at) {
      const quantity = parseQuantity(body.quantity);
      if (quantity > loan.quantity) {
        const onHand = ownedOf(userId, loan.printing_id, loan.finish) - lentOf(userId, loan.printing_uuid, loan.finish);
        if (quantity - loan.quantity > onHand) throw badRequest(`Only ${onHand} more on hand`);
      }
      sets.push('quantity = ?');
      params.push(quantity);
    }
    if (sets.length) db.run(`UPDATE card_loans SET ${sets.join(', ')} WHERE id = ?`, [...params, loan.id]);
    if (loan.card_id) releaseExcessCopies(userId, [loan.card_id]);
    return getLoan(userId, id);
  });
}

/** Forget a loan entirely (entered by mistake). An open one's copies become available again. */
export function deleteLoan(userId, id) {
  return db.transaction(() => {
    const loan = getLoan(userId, id);
    db.run(`DELETE FROM card_loans WHERE id = ?`, [loan.id]);
    if (!loan.returned_at && loan.card_id) handOutFree(userId, loan.card_id, loan.taken_from.map((t) => [t.deck_id, t.quantity]));
    return { deleted: true };
  });
}

/**
 * Mark the rows of a deck (from getDeckById) with the user's open loans of their cards:
 * lent_quantity (copies of the card out on loan) and, on rows short of copies, lent_to: who has
 * them ("Jake", "Jake, Amy"). Loans taken from this deck are listed first.
 */
export function annotateLoans(userId, deckId, cards) {
  if (!cards.length) return cards;
  let rows;
  try {
    const ids = [...new Set(cards.map((c) => c.card_id))];
    rows = chunked(ids, (c) => db.all(
      `SELECT p.card_id, l.borrower, l.quantity, l.deck_id, l.taken_from
       FROM card_loans l JOIN printings p ON p.uuid = l.printing_uuid
       WHERE l.user_id = ? AND l.returned_at IS NULL AND p.card_id IN (${ph(c)})`,
      [userId, ...c]
    ));
  } catch {
    return cards; // before migration 032
  }
  if (!rows.length) return cards;
  const byCard = new Map();
  for (const r of rows) {
    const fromHere = r.deck_id === deckId || parseTaken(r.taken_from).some((e) => e[0] === deckId);
    if (!byCard.has(r.card_id)) byCard.set(r.card_id, { lent: 0, here: [], other: [] });
    const e = byCard.get(r.card_id);
    e.lent += r.quantity;
    (fromHere ? e.here : e.other).push(r.borrower);
  }
  return cards.map((card) => {
    const e = byCard.get(card.card_id);
    if (!e) return card;
    const short = card.board_type !== 'maybeboard' && (card.owned_quantity || 0) + (card.proxy_quantity || 0) < card.quantity;
    const who = [...new Set([...e.here, ...e.other])];
    return { ...card, lent_quantity: e.lent, ...(short && who.length ? { lent_to: who.join(', '), lent_from_here: e.here.length > 0 } : {}) };
  });
}

/** Counts for the nav and the deck header: { out, overdue, deckLoans } */
export function loanSummary(userId, deckId = null) {
  const rows = db.all(`SELECT due_at, deck_id, borrower FROM card_loans WHERE user_id = ? AND returned_at IS NULL`, [userId]);
  const t = today();
  const deckRows = deckId ? rows.filter((r) => r.deck_id === Number(deckId)) : [];
  return {
    out: rows.length,
    overdue: rows.filter((r) => loanStatus(r, t) === 'overdue').length,
    deck: deckId ? { loans: deckRows.length, borrowers: [...new Set(deckRows.map((r) => r.borrower))] } : null,
  };
}

/**
 * Raise loan.overdue once per loan that has gone past its due date (to the lender's notification
 * channels, or the server-wide ntfy topic when they have none). Returns how many were raised. Each
 * loan is marked as reminded either way, so adding a channel later doesn't replay old loans.
 */
export async function remindOverdueLoans() {
  const due = db.all(
    `${LOAN_SELECT.replace('SELECT l.id', 'SELECT u.username, u.id AS user_id, l.id')} JOIN users u ON u.id = l.user_id
     WHERE l.returned_at IS NULL AND l.reminded_at IS NULL AND l.due_at IS NOT NULL AND l.due_at < ?`,
    [today()]
  );
  let sent = 0;
  for (const loan of due) {
    try {
      emit(loan.user_id, 'loan.overdue', {
        loan_id: loan.id,
        borrower: loan.borrower,
        cards: loan.quantity,
        card_name: loan.name || null,
        due: loan.due_at,
        deck_name: loan.deck_name || null,
      }, {
        fallback: () => sendLoanReminder({
          cardName: loan.name || 'A card',
          quantity: loan.quantity,
          borrower: loan.borrower,
          dueAt: loan.due_at,
          deckName: loan.deck_name,
          username: loan.username,
        }),
      });
      sent++;
      db.run(`UPDATE card_loans SET reminded_at = CURRENT_TIMESTAMP WHERE id = ?`, [loan.id]);
    } catch (error) {
      console.error(`Loan reminder ${loan.id} failed:`, error.message);
    }
  }
  return sent;
}

let reminderJob = null;
/** Check for overdue loans every morning at 9, and once shortly after start-up. */
export function setupLoanReminders() {
  if (reminderJob) return;
  reminderJob = cron.schedule('0 9 * * *', () => {
    remindOverdueLoans().catch((e) => console.error('Loan reminders failed:', e.message));
  });
  setTimeout(() => remindOverdueLoans().catch((e) => console.error('Loan reminders failed:', e.message)), 30000).unref?.();
}
