/**
 * Backing up and restoring loans, sales, trades and the exchange settings. Copies are stored by
 * printing UUID, which survives card data re-imports, so rows go in as they are.
 *
 * A restore never deletes anything here. A row that's already present (same user, printing,
 * finish and timestamp) is skipped, so restoring the same backup twice doesn't duplicate it.
 */
import { parseCurrency } from '../../shared/currency.js';
import { getDb } from '../db/index.js';

const FINISHES = new Set(['nonfoil', 'foil', 'etched']);
const STATUSES = new Set(['proposed', 'done', 'cancelled']);

function tableExists(db, name) {
  return !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name);
}

export function exchangeForBackup(userIds) {
  const db = getDb();
  const empty = { card_loans: [], card_sales: [], trades: [], trade_items: [], exchange_settings: [] };
  if (!userIds.length || !tableExists(db, 'card_loans')) return empty;
  const list = userIds.map(() => '?').join(',');
  const trades = db.prepare(`SELECT * FROM trades WHERE user_id IN (${list}) ORDER BY id`).all(...userIds);
  const tradeIds = trades.map((t) => t.id);
  return {
    card_loans: db.prepare(`SELECT * FROM card_loans WHERE user_id IN (${list}) ORDER BY id`).all(...userIds),
    card_sales: db.prepare(`SELECT * FROM card_sales WHERE user_id IN (${list}) ORDER BY id`).all(...userIds),
    trades,
    trade_items: tradeIds.length
      ? db.prepare(`SELECT * FROM trade_items WHERE trade_id IN (${tradeIds.map(() => '?').join(',')}) ORDER BY id`).all(...tradeIds)
      : [],
    exchange_settings: db.prepare(`SELECT id AS user_id, sell_keep, share_spares FROM users WHERE id IN (${list})`).all(...userIds),
  };
}

const int = (v, min, max, dflt) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : dflt;
};
const str = (v, max) => (v == null || v === '' ? null : String(v).slice(0, max));
const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/**
 * Restore into this database. `userId` set: a scoped restore, every row goes to that user.
 * Otherwise rows go to their own user, if that user was restored. `deckIdMap` maps backup deck ids
 * to deck ids here. Returns { loans, sales, trades }.
 */
export function restoreExchange(data, { userId = null, restoredUserIds = [], deckIdMap = new Map() } = {}, errors = []) {
  const db = getDb();
  const counts = { loans: 0, sales: 0, trades: 0 };
  if (!data || !tableExists(db, 'card_loans')) return counts;
  const allowed = new Set(restoredUserIds);
  const target = (row) => (userId ? userId : allowed.has(row.user_id) ? row.user_id : null);
  const deck = (id) => (id == null ? null : deckIdMap.get(id) ?? null);

  const loanExists = db.prepare(`SELECT 1 FROM card_loans WHERE user_id = ? AND printing_uuid = ? AND finish = ? AND borrower = ? AND lent_at IS ?`);
  const insertLoan = db.prepare(`INSERT INTO card_loans (user_id, printing_uuid, finish, quantity, borrower, deck_id, taken_from, lent_at, due_at, returned_at, reminded_at, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP), ?, ?, ?, ?)`);
  for (const l of data.card_loans || []) {
    const uid = target(l);
    if (uid == null || !l.printing_uuid || !l.borrower) continue;
    try {
      const finish = FINISHES.has(l.finish) ? l.finish : 'nonfoil';
      if (loanExists.get(uid, l.printing_uuid, finish, String(l.borrower), l.lent_at ?? null)) continue;
      let taken = null;
      try {
        const parsed = JSON.parse(l.taken_from || '[]');
        const mapped = Array.isArray(parsed) ? parsed.map(([id, n]) => [deck(id), n]).filter(([id, n]) => id != null && n > 0) : [];
        taken = mapped.length ? JSON.stringify(mapped) : null;
      } catch { /* leave it empty */ }
      insertLoan.run(uid, String(l.printing_uuid), finish, int(l.quantity, 1, 9999, 1), str(l.borrower, 60), deck(l.deck_id), taken,
        l.lent_at ?? null, str(l.due_at, 10), l.returned_at ?? null, l.reminded_at ?? null, str(l.notes, 500));
      counts.loans++;
    } catch (e) {
      errors.push(`Loan: ${e.message}`);
    }
  }

  const saleExists = db.prepare(`SELECT 1 FROM card_sales WHERE user_id = ? AND printing_uuid = ? AND finish = ? AND quantity = ? AND sold_at IS ?`);
  const insertSale = db.prepare(`INSERT INTO card_sales (user_id, printing_uuid, card_name, finish, quantity, unit_price, market_price, currency, channel, sold_at, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP), ?)`);
  for (const s of data.card_sales || []) {
    const uid = target(s);
    if (uid == null || !s.printing_uuid) continue;
    try {
      const finish = FINISHES.has(s.finish) ? s.finish : 'nonfoil';
      const qty = int(s.quantity, 1, 9999, 1);
      if (saleExists.get(uid, s.printing_uuid, finish, qty, s.sold_at ?? null)) continue;
      insertSale.run(uid, String(s.printing_uuid), str(s.card_name, 200) || 'Card', finish, qty, num(s.unit_price), num(s.market_price), parseCurrency(s.currency),
        str(s.channel, 20), s.sold_at ?? null, str(s.notes, 500));
      counts.sales++;
    } catch (e) {
      errors.push(`Sale: ${e.message}`);
    }
  }

  const itemsByTrade = new Map();
  for (const i of data.trade_items || []) {
    if (!itemsByTrade.has(i.trade_id)) itemsByTrade.set(i.trade_id, []);
    itemsByTrade.get(i.trade_id).push(i);
  }
  const tradeExists = db.prepare(`SELECT 1 FROM trades WHERE user_id = ? AND created_at IS ? AND name IS ?`);
  const insertTrade = db.prepare(`INSERT INTO trades (user_id, name, counterparty, status, provider, notes, created_at, updated_at, completed_at)
    VALUES (?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP), COALESCE(?, CURRENT_TIMESTAMP), ?)`);
  const insertItem = db.prepare(`INSERT INTO trade_items (trade_id, side, printing_uuid, card_name, finish, quantity, unit_price) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  for (const t of data.trades || []) {
    const uid = target(t);
    if (uid == null) continue;
    try {
      if (tradeExists.get(uid, t.created_at ?? null, str(t.name, 80))) continue;
      db.transaction(() => {
        const info = insertTrade.run(uid, str(t.name, 80), str(t.counterparty, 60), STATUSES.has(t.status) ? t.status : 'proposed',
          str(t.provider, 20) || 'tcgplayer', str(t.notes, 1000), t.created_at ?? null, t.updated_at ?? null, t.completed_at ?? null);
        for (const i of itemsByTrade.get(t.id) || []) {
          if (!i.printing_uuid) continue;
          insertItem.run(info.lastInsertRowid, i.side === 'get' ? 'get' : 'give', String(i.printing_uuid), str(i.card_name, 200) || 'Card',
            FINISHES.has(i.finish) ? i.finish : 'nonfoil', int(i.quantity, 1, 9999, 1), num(i.unit_price));
        }
      })();
      counts.trades++;
    } catch (e) {
      errors.push(`Trade: ${e.message}`);
    }
  }

  const setSettings = db.prepare(`UPDATE users SET sell_keep = ?, share_spares = ? WHERE id = ?`);
  for (const s of data.exchange_settings || []) {
    const uid = target(s);
    if (uid == null) continue;
    setSettings.run(int(s.sell_keep, 0, 99, 0), s.share_spares ? 1 : 0, uid);
  }
  return counts;
}
