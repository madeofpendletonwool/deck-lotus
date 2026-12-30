/**
 * Exchange rates, only for comparing what somebody paid in one currency with a value in another.
 *
 * Source: the European Central Bank's daily reference rates (no key; updated around 16:00 CET on
 * working days). Nothing about the server or its users is sent. EXCHANGE_RATES_URL points somewhere
 * else, and "off" never asks; amounts in another currency are then left out of totals.
 */
import cron from 'node-cron';
import db from '../db/connection.js';
import { convert, LEGACY_CURRENCY, parseCurrency } from '../../shared/currency.js';
import { currentPriceSource } from '../utils/priceSource.js';

const URL = process.env.EXCHANGE_RATES_URL || 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';
const TIMEOUT_MS = 15_000;

/** { day, rates } from the ECB's XML, or null when it isn't that. */
export function parseRates(xml) {
  const day = /time=['"](\d{4}-\d{2}-\d{2})['"]/.exec(xml)?.[1];
  const rates = {};
  for (const [, code, rate] of String(xml).matchAll(/currency=['"]([A-Z]{3})['"]\s+rate=['"]([\d.]+)['"]/g)) {
    if (Number(rate) > 0) rates[code] = Number(rate);
  }
  return day && rates.USD ? { day, rates } : null;
}

/** The latest rates: { day, rates }; both empty before the first download. */
export function latestRates() {
  const row = db.get('SELECT day, rates FROM exchange_rates WHERE id = 1');
  return row ? { day: row.day, rates: JSON.parse(row.rates) } : { day: null, rates: {} };
}

export function saveRates({ day, rates }) {
  db.run(
    `INSERT INTO exchange_rates (id, day, rates) VALUES (1, ?, ?)
     ON CONFLICT(id) DO UPDATE SET day = excluded.day, rates = excluded.rates, fetched_at = CURRENT_TIMESTAMP`,
    [day, JSON.stringify(rates)]
  );
}

export async function refreshRates() {
  if (URL === 'off') return false;
  try {
    const res = await fetch(URL, { headers: { 'User-Agent': 'DeckLotus/1.0' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const parsed = res.ok ? parseRates(await res.text()) : null;
    if (!parsed) throw new Error(res.ok ? 'not the expected format' : `HTTP ${res.status}`);
    saveRates(parsed);
    return true;
  } catch (error) {
    console.warn('Exchange rates not updated, keeping the last ones:', error.message);
    return false;
  }
}

export function setupExchangeRates() {
  if (URL === 'off') return;
  const fresh = db.get(`SELECT 1 FROM exchange_rates WHERE fetched_at > datetime('now', '-20 hours')`);
  if (!fresh) refreshRates();
  cron.schedule('30 17 * * *', refreshRates);
}

/** The currency of a user's amounts that have none recorded: their answer, else dollars. */
export function legacyCurrency(userId) {
  return db.get('SELECT legacy_currency FROM users WHERE id = ?', [userId])?.legacy_currency || LEGACY_CURRENCY;
}

/** A converter into the current price source's currency: (amount, currency) → amount, or null without a rate. */
export function toCurrentCurrency() {
  const { currency } = currentPriceSource();
  const { rates } = latestRates();
  return (amount, from) => convert(amount, from, currency, rates);
}

/** What the app knows about a user's amounts without a currency: { copies, sales, sealed, legacyCurrency }. */
export function getLegacyAmounts(userId) {
  return {
    copies: db.get(`SELECT COALESCE(SUM(quantity), 0) AS n FROM owned_printings WHERE user_id = ? AND purchase_price IS NOT NULL AND purchase_currency IS NULL`, [userId]).n,
    sales: db.get(`SELECT COALESCE(SUM(quantity), 0) AS n FROM card_sales WHERE user_id = ? AND unit_price IS NOT NULL AND currency IS NULL`, [userId]).n,
    sealed: db.get(`SELECT (SELECT COALESCE(SUM(quantity), 0) FROM owned_sealed WHERE user_id = ? AND currency IS NULL AND COALESCE(purchase_price, manual_value) IS NOT NULL)
      + (SELECT COUNT(*) FROM sealed_openings WHERE user_id = ? AND currency IS NULL AND cost IS NOT NULL) AS n`, [userId, userId]).n,
    legacyCurrency: db.get('SELECT legacy_currency FROM users WHERE id = ?', [userId])?.legacy_currency ?? null,
  };
}

/** Say which currency those amounts are in. The amounts themselves stay as they are. */
export function setLegacyCurrency(userId, value) {
  const code = parseCurrency(value);
  if (!['USD', 'EUR'].includes(code)) throw Object.assign(new Error('currency must be USD or EUR'), { statusCode: 400 });
  db.run('UPDATE users SET legacy_currency = ? WHERE id = ?', [code, userId]);
  return getLegacyAmounts(userId);
}
