/**
 * Prices for the multi-vendor cart split, and each user's store costs.
 *
 * Prices are MTGJSON's daily retail prices per store (AllPricesToday.json, imported by the sync
 * into `prices`): tcgplayer, cardkingdom and manapool, in US dollars. Cardmarket is left out: its
 * prices are in euros and it doesn't ship singles to the US cheaply. TCGplayer's number is its
 * market price, not one seller's listing, so a real TCGplayer cart can come out a little different.
 *
 * The split itself (shared/cartSplit.js) runs in the browser, so changing a knob is instant; this
 * service sends, for each card, the cheapest acceptable printing at each store.
 */
import db from '../db/connection.js';
import { VENDOR_IDS, vendorConfig } from '../../shared/cartSplit.js';

const MAX_PARAMS = 900;
const MAX_CARDS = 3000;
const FINISH_TYPES = {
  nonfoil: ['normal'],
  foil: ['foil', 'etched'],
  any: ['normal', 'foil', 'etched'],
};
const FINISH_OF = { normal: 'nonfoil', foil: 'foil', etched: 'etched' };

/** The user's store costs, with the built-in estimates for stores they haven't changed. */
export function getVendorSettings(userId) {
  const rows = db.all(`SELECT vendor, enabled, shipping, free_at, fee FROM vendor_settings WHERE user_id = ?`, [userId]);
  const saved = {};
  for (const r of rows) {
    saved[r.vendor] = { enabled: !!r.enabled, shipping: r.shipping, freeAt: r.free_at, fee: r.fee };
  }
  return vendorConfig(saved);
}

const money = (value, { nullable = false } = {}) => {
  if (value === null || value === '' || value === undefined) return nullable ? null : 0;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 100000) throw Object.assign(new Error('Prices must be between $0 and $100,000'), { statusCode: 400 });
  return Math.round(n * 100) / 100;
};

/**
 * Save store costs. Each entry: { id, enabled, shipping, freeAt (null: never free), fee }.
 * `reset: true` goes back to the built-in estimates.
 */
export function saveVendorSettings(userId, { vendors = [], reset = false } = {}) {
  db.transaction(() => {
    if (reset) {
      db.run(`DELETE FROM vendor_settings WHERE user_id = ?`, [userId]);
      return;
    }
    for (const v of vendors) {
      if (!VENDOR_IDS.includes(v.id)) continue;
      db.run(
        `INSERT INTO vendor_settings (user_id, vendor, enabled, shipping, free_at, fee, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
         ON CONFLICT(user_id, vendor) DO UPDATE SET enabled = excluded.enabled, shipping = excluded.shipping,
           free_at = excluded.free_at, fee = excluded.fee, updated_at = CURRENT_TIMESTAMP`,
        [userId, v.id, v.enabled === false ? 0 : 1, money(v.shipping), money(v.freeAt, { nullable: true }), money(v.fee)]
      );
    }
  });
  return getVendorSettings(userId);
}

/**
 * The best offer at each store for each card.
 *
 * @param {Array} cards [{ card_id, qty, printing_ids }] — printing_ids are the printings your
 *   decks list, used when `printings` is 'listed'
 * @param {object} opts
 *   printings 'any' (cheapest printing you could play: no digital, gold or silver borders, or
 *             memorabilia, unless the card has nothing else) or 'listed' (only the listed ones)
 *   finish    'nonfoil' | 'foil' (foil or etched) | 'any'
 * @returns {{ items: [{ card_id, name, qty, offers: { [vendor]: offer } }] }}
 */
export function getOffers(cards, { printings = 'any', finish = 'nonfoil' } = {}) {
  const wanted = new Map();
  for (const c of (cards || []).slice(0, MAX_CARDS)) {
    const id = Number(c.card_id);
    const qty = Math.max(0, Math.min(999, Number(c.qty) || 0));
    if (!Number.isInteger(id) || !qty) continue;
    wanted.set(id, { qty, listed: new Set((c.printing_ids || []).map(Number)) });
  }
  const types = FINISH_TYPES[finish] || FINISH_TYPES.nonfoil;
  const exact = printings === 'listed';
  const ids = [...wanted.keys()];
  const rows = [];
  for (let i = 0; i < ids.length; i += MAX_PARAMS) {
    const chunk = ids.slice(i, i + MAX_PARAMS);
    rows.push(...db.all(
      `SELECT p.id as printing_id, p.card_id, c.name, p.set_code, p.collector_number, p.border_color,
              p.tcgplayer_url, p.cardkingdom_url, p.image_url,
              s.name as set_name, s.type as set_type, COALESCE(s.is_online_only, 0) as is_online_only,
              pr.provider, pr.price_type, pr.price
       FROM printings p
       JOIN cards c ON c.id = p.card_id
       JOIN prices pr ON pr.printing_uuid = p.uuid
       LEFT JOIN sets s ON s.code = p.set_code
       WHERE p.card_id IN (${chunk.map(() => '?').join(',')})
         AND pr.provider IN (${VENDOR_IDS.map(() => '?').join(',')})
         AND pr.price_type IN (${types.map(() => '?').join(',')})
         AND pr.price > 0`,
      [...chunk, ...VENDOR_IDS, ...types]
    ));
  }

  const byCard = new Map();
  for (const r of rows) {
    if (!byCard.has(r.card_id)) byCard.set(r.card_id, []);
    byCard.get(r.card_id).push(r);
  }
  const playable = (r) => !r.is_online_only && !['gold', 'silver'].includes(r.border_color) && r.set_type !== 'memorabilia';

  const items = [];
  for (const [cardId, want] of wanted) {
    let candidates = (byCard.get(cardId) || []).filter((r) => !r.is_online_only);
    if (exact) {
      candidates = candidates.filter((r) => want.listed.has(r.printing_id));
    } else if (candidates.some(playable)) {
      candidates = candidates.filter(playable);
    }
    const offers = {};
    for (const r of candidates) {
      const best = offers[r.provider];
      if (best && best.price <= r.price) continue;
      offers[r.provider] = {
        price: r.price,
        printing_id: r.printing_id,
        set_code: r.set_code,
        set_name: r.set_name || r.set_code,
        collector_number: r.collector_number,
        finish: FINISH_OF[r.price_type],
        image_url: r.image_url,
        // MTGJSON's referral redirects to the product page, where the store has one
        url: r.provider === 'tcgplayer' ? r.tcgplayer_url : r.provider === 'cardkingdom' ? r.cardkingdom_url : null,
      };
    }
    const name = byCard.get(cardId)?.[0]?.name ?? db.get(`SELECT name FROM cards WHERE id = ?`, [cardId])?.name ?? '';
    items.push({ card_id: cardId, key: String(cardId), name, qty: want.qty, offers });
  }
  return { items };
}

// ---- Backup ------------------------------------------------------------------------------------

export function vendorSettingsForBackup(userIds) {
  if (!userIds.length) return [];
  return db.all(
    `SELECT user_id, vendor, enabled, shipping, free_at, fee, updated_at FROM vendor_settings
     WHERE user_id IN (${userIds.map(() => '?').join(',')})`,
    userIds
  );
}

/** Store costs from a backup. Fills in or updates; never deletes anything. */
export function restoreVendorSettings(rows, { userId = null, restoredUserIds = [] } = {}, errors = []) {
  let restored = 0;
  const upsert = db.prepare(
    `INSERT INTO vendor_settings (user_id, vendor, enabled, shipping, free_at, fee, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP))
     ON CONFLICT(user_id, vendor) DO UPDATE SET enabled = excluded.enabled, shipping = excluded.shipping,
       free_at = excluded.free_at, fee = excluded.fee, updated_at = excluded.updated_at`
  );
  for (const r of rows || []) {
    if (!restoredUserIds.includes(r.user_id) || !VENDOR_IDS.includes(r.vendor)) continue;
    try {
      upsert.run(userId || r.user_id, r.vendor, r.enabled ? 1 : 0, r.shipping ?? null, r.free_at ?? null, r.fee ?? null, r.updated_at ?? null);
      restored++;
    } catch (e) {
      errors.push(`Vendor setting ${r.vendor}: ${e.message}`);
    }
  }
  return restored;
}
