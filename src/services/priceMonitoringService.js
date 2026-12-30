import cron from 'node-cron';
import { currentPriceSource } from '../utils/priceSource.js';
import { formatMoneyIn } from '../../shared/currency.js';
import { getDb } from '../db/connection.js';
import { getLowestPrice as manaPoolPrice, isConfigured as manaPoolConfigured } from './manaPoolService.js';
import { getLowestPrice as tcgPlayerPrice, isConfigured as tcgConfigured } from './tcgplayerService.js';
import { emit } from './eventBus.js';
import { BUYABLE_SQL } from './priceHistoryService.js';
import { isDatabaseLocked } from './syncService.js';

async function getLowestPrice(cardName, condition, scryfallId = null) {
  if (manaPoolConfigured()) return manaPoolPrice(cardName, condition, scryfallId);
  if (tcgConfigured()) return tcgPlayerPrice(cardName, condition);
  throw new Error('No price source configured — set MANAPOOL_API_TOKEN or TCGPlayer credentials');
}

/**
 * Cardmarket's price of the cheapest printing (or of the one watched), from the daily price data: it
 * has no live store to ask, and its trend price covers every condition and language.
 */
function cardmarketPrice(watch) {
  const read = (finishes) => getDb().prepare(`
    SELECT MIN(pr.price) AS p FROM printings p
    JOIN cards c ON c.id = p.card_id
    JOIN prices pr ON pr.printing_uuid = p.uuid AND pr.provider = 'cardmarket'
    LEFT JOIN sets s ON s.code = p.set_code
    WHERE pr.price > 0 AND pr.price_type IN (${finishes}) AND ${watch.scryfall_id ? 'p.scryfall_id = ?' : `c.name = ? AND ${BUYABLE_SQL}`}
  `).get(watch.scryfall_id || watch.card_name).p;
  return read(`'normal'`) ?? read(`'foil', 'etched'`);
}

// ── Watch CRUD ────────────────────────────────────────────────────────────────

export function getWatches(userId) {
  const db = getDb();
  return db.prepare(`
    SELECT w.*,
           (SELECT found_price FROM price_check_log WHERE watch_id = w.id ORDER BY checked_at DESC LIMIT 1) AS latest_price
    FROM price_watches w
    WHERE w.user_id = ?
    ORDER BY w.created_at DESC
  `).all(userId);
}

// 'price' watches check a live store price; 'pct' and 'new_low' are judged from price history
const MAX_WATCHES = 500;
export const RULE_TYPES = ['price', 'pct', 'new_low'];

function parseRule({ ruleType = 'price', pctChange, windowDays }) {
  if (!RULE_TYPES.includes(ruleType)) throw new Error('rule_type must be price, pct or new_low');
  if (ruleType === 'price') return { ruleType, pctChange: null, windowDays: null };
  const window = parseInt(windowDays, 10);
  if (!Number.isInteger(window) || window < 1 || window > 365) throw new Error('window_days must be between 1 and 365');
  if (ruleType === 'new_low') return { ruleType, pctChange: null, windowDays: window };
  const pct = parseFloat(pctChange);
  if (!Number.isFinite(pct) || pct === 0 || Math.abs(pct) > 1000) throw new Error('pct_change must be a non-zero percentage');
  return { ruleType, pctChange: pct, windowDays: window };
}

export function createWatch(userId, { cardName, maxPrice, condition = 'nm', notes, expiresAt, cardId, scryfallId, imageUrl, setCode, setName, ruleType, pctChange, windowDays, sealedUuid }) {
  if (typeof cardName !== 'string' || !cardName.trim() || cardName.length > 200) throw new Error('card_name is required');
  const { n } = getDb().prepare('SELECT COUNT(*) AS n FROM price_watches WHERE user_id = ?').get(userId);
  if (n >= MAX_WATCHES) throw Object.assign(new Error(`You can watch at most ${MAX_WATCHES} cards. Delete some first.`), { statusCode: 400 });
  const rule = parseRule({ ruleType: ruleType || 'price', pctChange, windowDays });

  const parsedMax = maxPrice != null && maxPrice !== '' ? parseFloat(maxPrice) : null;
  if (parsedMax !== null && (isNaN(parsedMax) || parsedMax <= 0)) {
    throw new Error('max_price must be a positive number');
  }

  const db = getDb();
  const result = db.prepare(`
    INSERT INTO price_watches (user_id, card_name, max_price, condition, notes, expires_at, card_id, scryfall_id, image_url, set_code, set_name, rule_type, pct_change, window_days, sealed_uuid, currency)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(userId, cardName.trim(), rule.ruleType === 'price' ? parsedMax : null, condition, notes || null, expiresAt || null,
    cardId || null, scryfallId || null, imageUrl || null, setCode || null, setName || null,
    rule.ruleType, rule.pctChange, rule.windowDays, sealedUuid || null,
    sealedUuid ? 'USD' : currentPriceSource().currency); // sealed prices are Card Kingdom's

  return db.prepare('SELECT * FROM price_watches WHERE id = ?').get(result.lastInsertRowid);
}

export function updateWatch(userId, watchId, updates) {
  const db = getDb();
  const watch = db.prepare('SELECT * FROM price_watches WHERE id = ? AND user_id = ?').get(watchId, userId);
  if (!watch) throw new Error('Watch not found');

  const fields = [];
  const values = [];

  if (updates.maxPrice !== undefined) {
    const v = updates.maxPrice != null && updates.maxPrice !== '' ? parseFloat(updates.maxPrice) : null;
    fields.push('max_price = ?');
    values.push(v);
  }
  if (updates.condition !== undefined) {
    fields.push('condition = ?');
    values.push(updates.condition);
  }
  if (updates.notes !== undefined) {
    fields.push('notes = ?');
    values.push(updates.notes);
  }
  if (updates.expiresAt !== undefined) {
    fields.push('expires_at = ?');
    values.push(updates.expiresAt);
  }
  if (updates.ruleType !== undefined && updates.ruleType !== null) {
    const rule = parseRule(updates);
    fields.push('rule_type = ?', 'pct_change = ?', 'window_days = ?');
    values.push(rule.ruleType, rule.pctChange, rule.windowDays);
  }
  if (updates.isActive !== undefined) {
    fields.push('is_active = ?');
    values.push(updates.isActive ? 1 : 0);
  }

  if (!fields.length) return watch;

  values.push(watchId, userId);
  db.prepare(`UPDATE price_watches SET ${fields.join(', ')} WHERE id = ? AND user_id = ?`).run(...values);
  return db.prepare('SELECT * FROM price_watches WHERE id = ?').get(watchId);
}

export function deleteWatch(userId, watchId) {
  const db = getDb();
  const result = db.prepare('DELETE FROM price_watches WHERE id = ? AND user_id = ?').run(watchId, userId);
  if (!result.changes) throw new Error('Watch not found');
}

export function getWatchHistory(userId, watchId, limit = 50) {
  const db = getDb();
  const watch = db.prepare('SELECT id FROM price_watches WHERE id = ? AND user_id = ?').get(watchId, userId);
  if (!watch) throw new Error('Watch not found');

  return db.prepare(`
    SELECT * FROM price_check_log WHERE watch_id = ? ORDER BY checked_at DESC LIMIT ?
  `).all(watchId, limit);
}

// ── Scheduled price checking ──────────────────────────────────────────────────

async function checkWatch(watch) {
  const db = getDb();

  try {
    let foundPrice;
    if (watch.sealed_uuid) {
      // Sealed products are judged from the Card Kingdom snapshot in sealed_prices (refreshed on
      // each MTGJSON sync), so no live store fetch and no API credentials needed.
      const row = db.prepare(`SELECT MIN(price) AS p FROM sealed_prices WHERE sealed_uuid = ? AND price_type = 'normal' AND provider = 'cardkingdom'`).get(watch.sealed_uuid);
      foundPrice = row?.p ?? null;
      if (foundPrice === null) {
        // No Card Kingdom snapshot for this product yet (not imported, or a re-import dropped it) —
        // skip this check. The watch stays active so it re-arms automatically once a price returns.
        return { id: watch.id, cardName: watch.card_name, foundPrice: null, notified: false };
      }
    } else if (watch.currency === 'EUR') {
      foundPrice = cardmarketPrice(watch);
    } else {
      const conditionArg = watch.condition === 'any' ? null : watch.condition;
      const result = await getLowestPrice(watch.card_name, conditionArg ?? 'nm', watch.scryfall_id || null);
      foundPrice = result?.lowPrice ?? null;
    }

    let notified = 0;

    if (foundPrice !== null) {
      if (watch.max_price !== null) {
        // Fixed-threshold mode: alert when price is at or below target
        notified = foundPrice <= watch.max_price ? 1 : 0;
      } else {
        // New-low mode: alert when price is strictly lower than any previous check
        const prevLog = db.prepare(
          `SELECT found_price FROM price_check_log
           WHERE watch_id = ? AND found_price IS NOT NULL
           ORDER BY checked_at DESC LIMIT 1`
        ).get(watch.id);

        if (prevLog && foundPrice < prevLog.found_price) {
          notified = 1;
        }
        // No previous price yet → just record, no alert
      }
    }

    db.prepare(`
      INSERT INTO price_check_log (watch_id, found_price, notified)
      VALUES (?, ?, ?)
    `).run(watch.id, foundPrice, notified);

    db.prepare(`
      UPDATE price_watches SET last_checked = datetime('now'), last_price = ? WHERE id = ?
    `).run(foundPrice, watch.id);

    if (notified) {
      const lastNotified = watch.last_notified ? new Date(watch.last_notified) : null;
      const hoursSinceLast = lastNotified ? (Date.now() - lastNotified.getTime()) / 3_600_000 : Infinity;

      if (hoursSinceLast > 24) {
        // Goes to the user's notification channels (and the global NTFY_TOPIC when they have none)
        emit(watch.user_id, 'price.watch_hit', {
          watch_id: watch.id,
          card_name: watch.card_name,
          condition: watch.condition,
          found_price: foundPrice,
          threshold: watch.max_price,
          mode: watch.max_price !== null ? 'threshold' : 'new_low',
          set_code: watch.set_code || null,
          scryfall_id: watch.scryfall_id || null,
          currency: watch.currency || 'USD',
        });

        db.prepare(`UPDATE price_watches SET last_notified = datetime('now') WHERE id = ?`).run(watch.id);
        console.log(`  ✓ Alert sent: ${watch.card_name} @ ${formatMoneyIn(watch.currency || 'USD', foundPrice)}`);
      }
    }

    return { id: watch.id, cardName: watch.card_name, foundPrice, notified: !!notified };
  } catch (err) {
    console.error(`  ✗ Failed to check "${watch.card_name}": ${err.message}`);
    return { id: watch.id, cardName: watch.card_name, error: err.message };
  }
}

const running = new Set(); // 'all' or a user id

/** Check every user's watches, or just one user's. A run that is already going isn't started twice. */
export async function runPriceChecks({ userId = null } = {}) {
  const key = userId ?? 'all';
  if (running.has(key)) {
    if (userId) throw Object.assign(new Error('Your prices are already being checked'), { statusCode: 409 });
    console.log('Skipping price checks: the last run is still going');
    return [];
  }
  running.add(key);
  try {
    return await checkPrices(userId);
  } finally {
    running.delete(key);
  }
}

async function checkPrices(userId) {
  if (isDatabaseLocked()) {
    console.log('Skipping price checks: card data is updating');
    return [];
  }

  const db = getDb();

  const watches = db.prepare(`
    SELECT * FROM price_watches
    WHERE is_active = 1
      AND (expires_at IS NULL OR expires_at > datetime('now'))
      AND COALESCE(rule_type, 'price') = 'price'
      ${userId ? 'AND user_id = ?' : ''}
    ORDER BY last_checked ASC NULLS FIRST
  `).all(...(userId ? [userId] : []));

  if (!watches.length) {
    console.log('Price monitor: no active watches');
    return [];
  }

  console.log(`\n💰 Checking prices for ${watches.length} watch(es)...`);

  const results = [];
  for (const watch of watches) {
    const r = await checkWatch(watch);
    results.push(r);
    // Be polite to the store API — but sealed and Cardmarket watches read local prices, so skip the delay.
    if (!watch.sealed_uuid && watch.currency !== 'EUR') await new Promise((resolve) => setTimeout(resolve, 1500));
  }

  // Expire watches whose deadline has passed
  db.prepare(`
    UPDATE price_watches SET is_active = 0
    WHERE is_active = 1 AND expires_at IS NOT NULL AND expires_at <= datetime('now')
  `).run();

  const hits = results.filter(r => r.notified).length;
  console.log(`✓ Price checks done — ${hits} alert(s) sent`);
  return results;
}

let activeScheduleJob = null;
let activeScheduleExpression = process.env.PRICE_CHECK_SCHEDULE || '0 */6 * * *';

export function getPriceCheckSchedule() {
  return activeScheduleExpression;
}

/** For schedules set in the app: no seconds, and at most every 15 minutes. PRICE_CHECK_SCHEDULE isn't limited. */
export function assertGentleSchedule(expression) {
  const fields = typeof expression === 'string' ? expression.trim().split(/\s+/) : [];
  const minute = fields[0] || '';
  const every = /^\*\/(\d+)$/.exec(minute);
  const ok = fields.length === 5 && (every ? Number(every[1]) >= 15 : /^\d+(,\d+){0,3}$/.test(minute));
  if (!ok) throw Object.assign(new Error('Use a five-part schedule that runs at most every 15 minutes, such as "0 */6 * * *"'), { statusCode: 400 });
}

export function setPriceCheckSchedule(expression) {
  if (!cron.validate(expression)) throw new Error(`Invalid cron expression: ${expression}`);
  const isReschedule = !!activeScheduleJob;
  if (activeScheduleJob) { activeScheduleJob.destroy(); activeScheduleJob = null; }
  activeScheduleExpression = expression;
  activeScheduleJob = cron.schedule(expression, async () => {
    console.log('\n⏰ Running scheduled price checks...');
    try { await runPriceChecks(); } catch (err) { console.error('Scheduled price check failed:', err.message); }
  });
  console.log(`✓ Price monitoring ${isReschedule ? 'rescheduled' : 'scheduled'} (${expression})`);
}

export function setupPriceMonitoringSchedule() {
  setPriceCheckSchedule(activeScheduleExpression);
}
