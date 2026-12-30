// Mana Pool API v1 integration
// Requires MANAPOOL_API_TOKEN and MANAPOOL_USER_EMAIL env vars
// Generate a token at: https://manapool.com/seller/settings/integrations

import db from '../db/connection.js';
import { DEFAULT_PRINTING_ORDER_SQL } from './pricingService.js';
import { buildCart } from '../utils/manaPoolCart.js';

const BASE_URL = 'https://manapool.com/api/v1';

// printings.finishes is a list like 'foil, nonfoil'; older data has none
const HAS_NONFOIL_SQL = `(p.finishes IS NULL OR p.finishes = '' OR p.finishes LIKE '%nonfoil%')`;

export function isConfigured() {
  return !!(process.env.MANAPOOL_API_TOKEN && process.env.MANAPOOL_USER_EMAIL);
}

function authHeaders() {
  return {
    'X-ManaPool-Email': process.env.MANAPOOL_USER_EMAIL,
    'X-ManaPool-Access-Token': process.env.MANAPOOL_API_TOKEN,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
}

async function api(path, options = {}) {
  const res = await fetch(`${BASE_URL}${path}`, { ...options, headers: authHeaders(), signal: AbortSignal.timeout(60_000) });
  if (!res.ok) {
    // Their message is about the owner's account, so it goes to the log and not to whoever asked
    const text = await res.text().catch(() => '');
    console.error(`Mana Pool ${path} answered ${res.status}: ${text.slice(0, 500)}`);
    throw Object.assign(new Error(`Mana Pool couldn't do that (it answered ${res.status}). Try again later.`), { statusCode: 502 });
  }
  return res.json();
}

const apiGet = (path) => api(path);
const apiPost = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body) });

// POST /card_info — body: { card_names: [...] }
// Response: { cards: [{ name, from_price_cents, quantity_available, ... }], not_found: [...] }
export async function getCardInfoBulk(names) {
  if (!isConfigured()) throw new Error('Mana Pool API token not configured (MANAPOOL_API_TOKEN missing)');
  if (!names?.length) return [];
  const res = await apiPost('/card_info', { card_names: names.slice(0, 100) });
  return Array.isArray(res) ? res : (res.cards ?? []);
}

// GET /prices/singles — no params, returns all in-stock singles
// Response: { meta: { as_of }, data: [{ name, scryfall_id, price_cents, price_cents_nm, price_cents_lp_plus, ... }] }
// All prices are in cents — divide by 100 for dollars.
// It's every card they have, so a run of price checks shares one download.
const PRICES_KEEP_MS = 10 * 60 * 1000;
let singles = null; // { at, prices: Promise }
async function getAllSinglePrices() {
  if (!isConfigured()) throw new Error('Mana Pool API token not configured (MANAPOOL_API_TOKEN missing)');
  if (!singles || Date.now() - singles.at > PRICES_KEEP_MS) {
    const entry = { at: Date.now(), prices: apiGet('/prices/singles').then((res) => (Array.isArray(res) ? res : (res.data ?? []))) };
    singles = entry;
    entry.prices.catch(() => { if (singles === entry) singles = null; });
    setTimeout(() => { if (singles === entry) singles = null; }, PRICES_KEEP_MS).unref();
  }
  return singles.prices;
}

// Returns the lowest available price (in dollars) for a card at a given condition.
// condition: 'nm' | 'lp' | 'mp' | 'hp' | 'dm' | 'any' | null
// Uses /prices/singles which has per-printing prices for all in-stock items.
// All prices from the API are in cents — divided by 100 here.
export async function getLowestPrice(cardName, condition = 'nm', scryfallId = null) {
  if (!isConfigured()) {
    throw new Error('Mana Pool API token not configured (MANAPOOL_API_TOKEN missing)');
  }

  const normalised = condition?.toLowerCase();
  const useNm = normalised === 'nm';
  const useLp = normalised === 'lp' || normalised === 'mp' || normalised === 'hp' || normalised === 'dm';
  // 'any' / null → use price_cents (cheapest available across all conditions)

  const listed = await getAllSinglePrices();
  // When a specific printing is selected, only check that exact printing by scryfall_id
  // to avoid picking up cheaper art cards or tokens with the same name.
  const matches = listed.filter(s => {
    if (!s.name || s.name.toLowerCase() !== cardName.toLowerCase()) return false;
    if (scryfallId) return s.scryfall_id === scryfallId;
    return true;
  });

  if (!matches.length) {
    // That printing isn't for sale: another printing's price would set off a false alert
    if (scryfallId) return null;
    // Fallback: POST /card_info gives from_price_cents (cheapest overall, any condition)
    const cards = await getCardInfoBulk([cardName]);
    const matching = cards.filter(c => c.name?.toLowerCase() === cardName.toLowerCase());
    const prices = matching.map(c => c.from_price_cents).filter(p => p > 0);
    if (!prices.length) return null;
    const low = Math.min(...prices) / 100;
    return { lowPrice: low, marketPrice: low, products: [cardName] };
  }

  // Pick the correct price field per condition, then find the minimum across all printings
  const prices = matches
    .map(s => {
      if (useNm) return s.price_cents_nm || s.price_cents;
      if (useLp) return s.price_cents_lp_plus || s.price_cents;
      return s.price_cents; // any condition
    })
    .filter(p => p > 0);

  if (!prices.length) return null;

  const low = Math.min(...prices) / 100;
  const lowestMatch = matches.find(s => {
    const p = useNm ? (s.price_cents_nm || s.price_cents) : useLp ? (s.price_cents_lp_plus || s.price_cents) : s.price_cents;
    return p === Math.min(...prices);
  });
  const market = lowestMatch?.price_market ? lowestMatch.price_market / 100 : low;

  return { lowPrice: low, marketPrice: market, products: [cardName] };
}

// Any printing of a card with this name, nonfoil paper ones first: { uuid, nonfoil }.
// Multi-face cards can be asked for by their front name.
function findPrinting(name) {
  return db.get(
    `SELECT p.uuid, ${HAS_NONFOIL_SQL} AS nonfoil
     FROM cards c JOIN printings p ON p.card_id = c.id
     WHERE c.name = ? OR c.name LIKE ? ESCAPE '\\'
     ORDER BY c.name = ? DESC, ${HAS_NONFOIL_SQL} DESC, ${DEFAULT_PRINTING_ORDER_SQL}
     LIMIT 1`,
    [name, `${name.replace(/[\\%_]/g, '\\$&')} // %`, name]
  );
}

// POST /buyer/optimizer — finds cheapest combination of sellers for a list of cards
// items: [{ name, quantity, condition?, foil?, uuid? }]
//   uuid pins that printing (MTGJSON uuid); otherwise any interchangeable printing may be picked
// model: 'lowest_price' | 'balanced' | 'fewest_packages' | 'gathered_shipping_only'
// Response: { cart: [{ inventory_id, quantity_selected }], totals: { subtotal_cents, shipping_cents, buyer_fee_cents, total_cents, seller_count },
//   unmatched: [names we have no card for, left out of the cart] }
export async function optimizeCart(items, model = 'lowest_price') {
  if (!isConfigured()) throw new Error('Mana Pool API token not configured (MANAPOOL_API_TOKEN missing)');
  if (!items?.length) throw new Error('No items provided');

  const { cart, unmatched } = buildCart(items, findPrinting);
  if (!cart.length) throw Object.assign(new Error(`No card data for ${unmatched.slice(0, 5).join(', ')}`), { statusCode: 400 });

  const result = await apiPost('/buyer/optimizer', { model, destination_country: 'US', cart });
  return { ...result, unmatched };
}

// POST /deck — validate a deck for a given format
// decklist: plain-text list, e.g. "1 Sol Ring\n1 Atraxa..."
// format: 'commander' | 'standard' | 'modern' | etc.
export async function validateDeck(decklist, format = 'commander') {
  if (!isConfigured()) throw new Error('Mana Pool API token not configured (MANAPOOL_API_TOKEN missing)');
  return apiPost('/deck', { decklist, format });
}
