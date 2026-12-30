/**
 * Where the prices on screen come from: a setting on each account, shared so the server can price
 * with it and the web client can show the matching currency.
 *
 * `providers` are tried in order until one has a price. A source never mixes currencies, so a card
 * its stores don't price has no price; nothing is converted.
 */
import { USD_PROVIDERS } from './priceHistory.js';

export const DEFAULT_PRICE_SOURCE = 'market';

/** The header the web client names its source in. Requests without it get the default, in dollars. */
export const PRICE_SOURCE_HEADER = 'X-Price-Source';

export const PRICE_SOURCES = [
  { id: 'market', label: 'US market', currency: 'USD', providers: USD_PROVIDERS, description: 'TCGplayer, then Card Kingdom, then Mana Pool. The default.' },
  { id: 'tcgplayer', label: 'TCGplayer', currency: 'USD', providers: ['tcgplayer'], description: 'US store, TCGplayer prices only.' },
  { id: 'cardkingdom', label: 'Card Kingdom', currency: 'USD', providers: ['cardkingdom'], description: 'US store, Card Kingdom prices only.' },
  { id: 'manapool', label: 'Mana Pool', currency: 'USD', providers: ['manapool'], description: 'US store, Mana Pool prices only.' },
  { id: 'cardmarket', label: 'Cardmarket', currency: 'EUR', providers: ['cardmarket'], description: 'Europe-wide prices in euros.' },
];

export const CURRENCY_SYMBOLS = { USD: '$', EUR: '€' };

const BY_ID = new Map(PRICE_SOURCES.map((s) => [s.id, s]));

export function isValidPriceSource(id) {
  return typeof id === 'string' && BY_ID.has(id);
}

/** The source for a stored id, which may be null or no longer exist. */
export function priceSource(id) {
  return BY_ID.get(id) || BY_ID.get(DEFAULT_PRICE_SOURCE);
}
