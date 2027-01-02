/**
 * Backing up and restoring the want list. Cards go by name and printings by UUID, so a backup
 * restores after a card data re-import. A restore never removes wants; one that's already on the
 * list takes the backup's details.
 */
import { parseCurrency } from '../../shared/currency.js';
import { getDb } from '../db/index.js';
import { MAX_COPIES, MAX_WANTS } from '../utils/limits.js';

export function wantsForBackup(userIds) {
  if (!userIds.length) return [];
  return getDb().prepare(`
    SELECT w.user_id, w.kind, w.sealed_uuid, w.status, w.quantity, w.target_price, w.target_currency, w.source, w.notes,
           w.ordered_at, w.watch_id, w.created_at, w.updated_at, c.name AS card_name, p.uuid AS printing_uuid
    FROM want_list w
    LEFT JOIN cards c ON c.id = w.card_id
    LEFT JOIN printings p ON p.id = w.printing_id
    WHERE w.user_id IN (SELECT value FROM json_each(?))
    ORDER BY w.id
  `).all(JSON.stringify(userIds));
}

const text = (v) => (v == null || v === '' ? null : String(v).slice(0, 1000));

/** `watchIdMap`: backup price watch id -> the id it was restored under. */
export function restoreWants(data, { userId = null, restoredUserIds = [], watchIdMap = new Map() } = {}, errors = []) {
  const db = getDb();
  const card = db.prepare(`SELECT id FROM cards WHERE name = ? LIMIT 1`);
  const printing = db.prepare(`SELECT id, card_id FROM printings WHERE uuid = ? LIMIT 1`);
  const findCard = db.prepare(`SELECT id, watch_id FROM want_list WHERE user_id = ? AND card_id = ? AND IFNULL(printing_id, 0) = ?`);
  const findSealed = db.prepare(`SELECT id, watch_id FROM want_list WHERE user_id = ? AND sealed_uuid = ?`);
  const update = db.prepare(`UPDATE want_list SET status = ?, quantity = ?, target_price = ?, target_currency = ?, source = ?, notes = ?, ordered_at = ?, watch_id = ? WHERE id = ?`);
  const insert = db.prepare(`
    INSERT INTO want_list (user_id, kind, card_id, sealed_uuid, printing_id, status, quantity, target_price, target_currency, source, notes, ordered_at, watch_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')), COALESCE(?, datetime('now')))
  `);
  const dropWatch = db.prepare(`DELETE FROM price_watches WHERE id = ?`);

  const count = db.prepare(`SELECT COUNT(*) AS n FROM want_list WHERE user_id = ?`);
  let restored = 0;
  for (const w of Array.isArray(data?.want_list) ? data.want_list : []) {
    if (!w || typeof w !== 'object') continue;
    if (!restoredUserIds.includes(w.user_id)) continue;
    try {
      const uid = userId || w.user_id;
      const sealed = w.kind === 'sealed';
      const p = !sealed && w.printing_uuid ? printing.get(String(w.printing_uuid)) : null;
      const cardId = sealed ? null : p?.card_id ?? card.get(String(w.card_name ?? ''))?.id;
      if (!sealed && cardId == null) throw new Error('card not found in database');
      const target = Number(w.target_price) > 0 && Number.isFinite(Number(w.target_price)) ? Number(w.target_price) : null;
      const status = w.status === 'ordered' ? 'ordered' : 'wanted';
      const details = [status, Math.min(MAX_COPIES, Math.max(1, parseInt(w.quantity, 10) || 1)), target, target == null ? null : parseCurrency(w.target_currency), text(w.source), text(w.notes),
        status === 'ordered' ? text(w.ordered_at) : null];
      const watchId = watchIdMap.get(w.watch_id) ?? null;
      const existing = sealed ? findSealed.get(uid, String(w.sealed_uuid).slice(0, 100)) : findCard.get(uid, cardId, p?.id ?? 0);
      if (existing) {
        update.run(...details, watchId ?? existing.watch_id, existing.id);
        // One alert per want: the restored one takes over from the one it had
        if (watchId && existing.watch_id && existing.watch_id !== watchId) dropWatch.run(existing.watch_id);
      } else {
        if (count.get(uid).n >= MAX_WANTS) throw new Error('the want list is full');
        insert.run(uid, sealed ? 'sealed' : 'card', cardId, sealed ? String(w.sealed_uuid).slice(0, 100) : null, p?.id ?? null,
          ...details, watchId, text(w.created_at), text(w.updated_at));
      }
      restored++;
    } catch (e) {
      errors.push(`Want ${w.card_name || w.sealed_uuid}: ${e.message}`);
    }
  }
  return restored;
}
