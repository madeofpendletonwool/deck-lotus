import { CURRENCY_SYMBOLS } from '../../../shared/currency.js';
import { DEFAULT_PRICE_SOURCE, isValidPriceSource, priceSource } from '../../../shared/priceSources.js';

// The account's setting is the source of truth. Every request names the source kept here and every
// price is shown in its currency, so the number and the symbol always belong together.
const CACHE_KEY = 'priceSource';
const stored = () => {
  try {
    return localStorage.getItem(CACHE_KEY);
  } catch {
    return null; // Private mode, blocked storage, or a test
  }
};

let current = priceSource(stored());

export const currentSource = () => current;
export const currencySymbol = () => CURRENCY_SYMBOLS[current.currency];
export const inDollars = () => current.currency === 'USD';

/** Use the account's source from here on. Pages that already loaded prices need a reload. */
export function usePriceSource(id) {
  const next = isValidPriceSource(id) ? id : DEFAULT_PRICE_SOURCE;
  current = priceSource(next);
  try {
    localStorage.setItem(CACHE_KEY, next);
  } catch {
    // Still applies until the page is closed
  }
  document.querySelectorAll('[data-currency]').forEach((el) => { el.textContent = currencySymbol(); });
}
