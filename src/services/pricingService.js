import db from '../db/connection.js';
import { BOARD_SQL } from '../db/ownership.js';
import { currentPriceSource } from '../utils/priceSource.js';

// SQL for a printing's prices, for queries that alias printings as p. The deck total, inventory,
// shopping and the printing picker all use these, so a printing has one price everywhere.
// They're functions because the stores depend on the request's price source (utils/priceSource.js):
// call them while building a query, and don't keep the text or the prices past the request.
/** `provider IN (...)` for the current source's stores. All of them use one currency. */
export const sourceProvidersSql = () => `provider IN (${currentPriceSource().providers.map((p) => `'${p}'`).join(', ')})`;
const priceSql = (priceType) => `(SELECT price FROM prices
  WHERE printing_uuid = p.uuid AND price_type = '${priceType}' AND ${sourceProvidersSql()}
  ORDER BY CASE provider ${currentPriceSource().providers.map((p, i) => `WHEN '${p}' THEN ${i}`).join(' ')} END
  LIMIT 1)`;
export const normalPriceSql = () => priceSql('normal');
export const foilPriceSql = () => priceSql('foil');
export const etchedPriceSql = () => priceSql('etched');

// A printing's value: its normal price, or for foil-only and etched-only printings, that finish.
export const printingPriceSql = () => `COALESCE(${normalPriceSql()}, ${foilPriceSql()}, ${etchedPriceSql()})`;

// What one owned copy is worth, for queries that alias owned_printings as op and printings as p:
// the price for the copy's finish. A printing with no price for that finish (an etched copy
// that only has a foil price, or older data without foil prices) falls back to the closest one,
// and ownedPriceEstimatedSql says so. A nonfoil copy uses printingPriceSql, which already
// covers foil-only printings.
export const ownedPriceSql = () => `(CASE op.finish
  WHEN 'foil' THEN COALESCE(${foilPriceSql()}, ${printingPriceSql()})
  WHEN 'etched' THEN COALESCE(${etchedPriceSql()}, ${foilPriceSql()}, ${printingPriceSql()})
  ELSE ${printingPriceSql()} END)`;
export const ownedPriceEstimatedSql = () => `(CASE op.finish
  WHEN 'foil' THEN ${foilPriceSql()} IS NULL
  WHEN 'etched' THEN ${etchedPriceSql()} IS NULL
  ELSE 0 END)`;

// ORDER BY for picking which printing a card gets when nobody chose one (queries alias printings
// as p): the cheapest one you could play in a real deck. Gold and silver borders and memorabilia
// sets are often cheapest but aren't legal, so they only win for cards with nothing else, like
// Un-cards. Unpriced paper comes next, and digital printings last.
const isNotTournamentPrintingSql = `(p.border_color IN ('gold', 'silver')
  OR (SELECT type FROM sets WHERE code = p.set_code) = 'memorabilia')`;
const isDigitalPrintingSql = `COALESCE((SELECT is_online_only FROM sets WHERE code = p.set_code), 0)`;
export const defaultPrintingOrderSql = () => `
  CASE
    WHEN ${printingPriceSql()} IS NULL THEN 2 + ${isDigitalPrintingSql}
    WHEN ${isNotTournamentPrintingSql} THEN 1
    ELSE 0
  END,
  ${printingPriceSql()},
  p.set_code, p.collector_number, p.id`;

// One copy of a deck row (deck_cards as dc, printings as p), on average: foil copies at the foil price.
export const deckRowPriceSql = () => `(CASE WHEN dc.foil_quantity <= 0 OR dc.quantity <= 0 THEN ${printingPriceSql()}
  WHEN dc.foil_quantity >= dc.quantity THEN COALESCE(${foilPriceSql()}, ${etchedPriceSql()}, ${printingPriceSql()})
  ELSE (${printingPriceSql()} * (dc.quantity - dc.foil_quantity)
    + COALESCE(${foilPriceSql()}, ${etchedPriceSql()}, ${printingPriceSql()}) * dc.foil_quantity) / dc.quantity END)`;

// Digital printings can't be bought, so they have no price. The card's cheapest paper price is
// a fair stand-in, and callers must show it as an estimate.
export const cheapestPrintingSql = () => `(SELECT MIN(pr.price)
  FROM printings alt JOIN prices pr ON pr.printing_uuid = alt.uuid
  WHERE alt.card_id = p.card_id AND pr.${sourceProvidersSql()})`;

/**
 * Get prices for a printing by UUID
 */
export function getPrintingPrices(uuid) {
  const prices = db.all(
    `SELECT provider, price_type, price, updated_at
     FROM prices
     WHERE printing_uuid = ?
     ORDER BY provider, price_type`,
    [uuid]
  );

  // Format as object for easier access
  const formatted = {};
  for (const p of prices) {
    if (!formatted[p.provider]) {
      formatted[p.provider] = {};
    }
    formatted[p.provider][p.price_type] = p.price;
  }

  return formatted;
}

/**
 * Get deck total price
 */
export function getDeckPrice(deckId) {
  const cards = db.all(
    `SELECT
      ${BOARD_SQL} as board_type,
      dc.id as deck_card_id,
      c.name,
      p.image_url,
      dc.quantity,
      ${deckRowPriceSql()} as printing_price,
      ${cheapestPrintingSql()} as cheapest_price
     FROM deck_cards dc
     JOIN printings p ON dc.printing_id = p.id
     JOIN cards c ON p.card_id = c.id
     WHERE dc.deck_id = ?`,
    [deckId]
  );

  const source = currentPriceSource();
  let total = 0;
  let unpricedCount = 0;
  let mostExpensive = null;
  const cardPrices = {};
  const boardPrices = {};
  const estimatedCards = [];
  let estimatedCount = 0;

  for (const card of cards) {
    const price = card.printing_price ?? card.cheapest_price;
    cardPrices[card.deck_card_id] = price ?? 0;
    // Maybeboard cards show their own price but stay out of the deck's total and its notes
    const counts = card.board_type !== 'maybeboard';

    if (price == null) {
      if (counts) unpricedCount += card.quantity;
      continue;
    }
    boardPrices[card.board_type] = (boardPrices[card.board_type] ?? 0) + price * card.quantity;
    if (card.printing_price == null) {
      estimatedCards.push(card.deck_card_id);
      if (counts) estimatedCount += card.quantity;
    }
    if (!counts) continue;
    total += price * card.quantity;
    if (!mostExpensive || price > mostExpensive.price) {
      mostExpensive = { name: card.name, price, imageUrl: card.image_url };
    }
  }

  return {
    total,
    provider: source.id,
    currency: source.currency,
    boardPrices,
    mostExpensive,
    cardPrices,
    estimatedCards,
    estimatedCount,
    unpricedCount,
  };
}

/**
 * Get prices for multiple printings
 */
export function getBulkPrices(uuids) {
  if (!uuids || uuids.length === 0) return {};

  const placeholders = uuids.map(() => '?').join(',');
  const prices = db.all(
    `SELECT printing_uuid, provider, price_type, price
     FROM prices
     WHERE printing_uuid IN (${placeholders})`,
    uuids
  );

  // Group by UUID
  const grouped = {};
  for (const p of prices) {
    if (!grouped[p.printing_uuid]) {
      grouped[p.printing_uuid] = {};
    }
    if (!grouped[p.printing_uuid][p.provider]) {
      grouped[p.printing_uuid][p.provider] = {};
    }
    grouped[p.printing_uuid][p.provider][p.price_type] = p.price;
  }

  return grouped;
}
