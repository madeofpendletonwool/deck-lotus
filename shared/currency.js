/**
 * Currencies of the amounts people type in: what they paid and what they sold for. Card prices are
 * never converted, but a cost has to be in the same currency as a value to say what was gained.
 *
 * `rates` are the European Central Bank's: units of each currency for one euro, { USD: 1.08, … }.
 */
export const CURRENCY_SYMBOLS = { USD: '$', EUR: '€', GBP: '£' };

/** Amounts from before their currency was recorded were shown as dollars. */
export const LEGACY_CURRENCY = 'USD';

/** An ISO code like "EUR", or null. */
export function parseCurrency(value) {
  const code = String(value ?? '').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : null;
}

/** "$1,234.50", "€3.00", "CHF 3.00"; "—" for no amount. */
export function formatMoneyIn(currency, amount, locale = undefined) {
  if (amount == null) return '—';
  const n = Number(amount).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${CURRENCY_SYMBOLS[currency] || `${currency} `}${n}`;
}

/** An amount in another currency, or null when there's no rate for one of the two. */
export function convert(amount, from, to, rates) {
  if (amount == null) return null;
  if (from === to) return Number(amount);
  const per = (c) => (c === 'EUR' ? 1 : Number(rates?.[c]) || null);
  const a = per(from);
  const b = per(to);
  return a && b ? (Number(amount) / a) * b : null;
}
