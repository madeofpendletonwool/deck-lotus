/**
 * Carrying the want list across a card data sync. A sync deletes and re-creates every card and
 * printing with new ids, which would cascade the wants away, so they're lifted out first by card
 * name and printing UUID and put back afterwards. Both take a connection: the import script runs
 * in its own process.
 */

const tableExists = (conn) =>
  !!conn.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'want_list'`).get();

/**
 * Take every card want out of the table and return them. They have to go before the printings do:
 * clearing printing_id on a want for one printing can collide with an "any printing" want for the
 * same card, which fails the whole sync. Sealed wants are keyed by MTGJSON uuid and stay put.
 */
export function takeCardWants(conn) {
  if (!tableExists(conn)) return [];
  const rows = conn.prepare(`
    SELECT w.*, c.name AS card_name, p.uuid AS printing_uuid
    FROM want_list w
    JOIN cards c ON c.id = w.card_id
    LEFT JOIN printings p ON p.id = w.printing_id
    WHERE w.kind = 'card'
    ORDER BY w.id
  `).all();
  conn.prepare(`DELETE FROM want_list WHERE kind = 'card'`).run();
  return rows;
}

/**
 * Put them back with their own ids. A want whose printing is gone becomes "any printing"; if that
 * is already on the list, its copies join that want. A want whose card is gone is dropped along
 * with its price alert. Returns { restored, lost }.
 */
export function putCardWants(conn, rows) {
  const card = conn.prepare(`SELECT id FROM cards WHERE name = ? LIMIT 1`);
  const printing = conn.prepare(`SELECT id, card_id FROM printings WHERE uuid = ? LIMIT 1`);
  const same = conn.prepare(`SELECT id FROM want_list WHERE user_id = ? AND card_id = ? AND IFNULL(printing_id, 0) = ?`);
  const join = conn.prepare(`UPDATE want_list SET quantity = MIN(9999, quantity + ?) WHERE id = ?`);
  const dropWatch = conn.prepare(`DELETE FROM price_watches WHERE id = ? AND user_id = ?`);
  const insert = conn.prepare(`
    INSERT INTO want_list (id, user_id, kind, card_id, printing_id, status, quantity, target_price, target_currency, source, notes,
                           ordered_at, received_at, watch_id, created_at, updated_at)
    VALUES (?, ?, 'card', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const result = { restored: 0, lost: 0 };
  // Wants that keep their printing go first, so one that lost its own joins them, not the reverse
  const placed = rows.map((row) => ({ row, p: row.printing_uuid ? printing.get(row.printing_uuid) : null }));
  placed.sort((a, b) => Number(!!b.p || !b.row.printing_uuid) - Number(!!a.p || !a.row.printing_uuid));
  for (const { row, p } of placed) {
    const cardId = p?.card_id ?? card.get(row.card_name)?.id;
    if (cardId == null) {
      if (row.watch_id) dropWatch.run(row.watch_id, row.user_id);
      result.lost++;
      continue;
    }
    const existing = same.get(row.user_id, cardId, p?.id ?? 0);
    if (existing) {
      join.run(row.quantity, existing.id);
      if (row.watch_id) dropWatch.run(row.watch_id, row.user_id);
    } else {
      insert.run(row.id, row.user_id, cardId, p?.id ?? null, row.status, row.quantity, row.target_price, row.target_currency, row.source, row.notes,
        row.ordered_at, row.received_at, row.watch_id, row.created_at, row.updated_at);
    }
    result.restored++;
  }
  return result;
}
