/**
 * Sell list exports.
 *
 * Card Kingdom ("Cards to Sell" CSV import, cardkingdom.com/static/csvImport, checked 2026-12):
 *   the first four columns are Title, Edition, Foil, Quantity. Foil takes 1/0, true/false or yes/no;
 *   other columns are ignored; up to 500 unique titles or 5,000 cards per upload. Edition is matched
 *   by name, so a set name Card Kingdom spells differently leaves that card unidentified, and the
 *   tool asks you to match columns when it can't tell them apart.
 *
 * TCGplayer seller inventory: TCGplayer's help pages refused automated fetches (403), so the layout
 * below is the Seller Portal pricing export's, as other tools document it (Mana Pool reads
 * "TCGplayer Id", "Total Quantity" and "TCG Marketplace Price" from it). Two caveats: the portal's
 * "TCGplayer Id" is a SKU id (product + condition + printing), and Deck Lotus only knows MTGJSON's
 * product id, so the id column holds the product id; and imports land in Staged Inventory, where
 * anything unmatched can be fixed before going live. Condition is assumed Near Mint.
 *
 * Plain text is one "qty Name (SET) number" line per printing, with *F* / *E* for foil and etched,
 * which Deck Lotus, Moxfield and most list tools read back.
 */

export const SELL_FORMATS = [
  { id: 'tcgplayer', label: 'TCGplayer CSV', ext: 'csv', mime: 'text/csv' },
  { id: 'cardkingdom', label: 'Card Kingdom CSV', ext: 'csv', mime: 'text/csv' },
  { id: 'text', label: 'Plain text', ext: 'txt', mime: 'text/plain' },
];

/** One CSV field, quoted when it needs to be. */
export function csvField(value) {
  const s = value == null ? '' : String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const csvRow = (fields) => fields.map(csvField).join(',');
const price = (n) => (n == null ? '' : Number(n).toFixed(2));
const RARITY = { common: 'C', uncommon: 'U', rare: 'R', mythic: 'M', special: 'S', bonus: 'S' };

export const TCGPLAYER_HEADER = ['TCGplayer Id', 'Product Line', 'Set Name', 'Product Name', 'Title', 'Number', 'Rarity', 'Condition',
  'TCG Market Price', 'TCG Direct Low', 'TCG Low Price With Shipping', 'TCG Low Price', 'Total Quantity', 'Add to Quantity',
  'TCG Marketplace Price', 'Photo URL'];

/**
 * @param {Array<{name, set_code, set_name, collector_number, rarity, finish, quantity, price, tcgplayer_product_id}>} items
 */
export function tcgplayerCsv(items, { dollars = true } = {}) {
  // TCGplayer reads prices as dollars, so euros are left out rather than passed off as them
  const usd = (n) => (dollars ? price(n) : '');
  const lines = [csvRow(TCGPLAYER_HEADER)];
  for (const i of items) {
    const foil = i.finish && i.finish !== 'nonfoil';
    lines.push(csvRow([
      i.tcgplayer_product_id ?? '', 'Magic', i.set_name || i.set_code, i.name, '', i.collector_number ?? '',
      RARITY[String(i.rarity || '').toLowerCase()] || '', foil ? 'Near Mint Foil' : 'Near Mint',
      usd(i.price), '', '', '', '', i.quantity, usd(i.price), '',
    ]));
  }
  return `${lines.join('\n')}\n`;
}

export function cardKingdomCsv(items) {
  const lines = [csvRow(['Title', 'Edition', 'Foil', 'Quantity'])];
  // Card Kingdom takes one line per title/edition/foil; merge printings that collapse together
  const merged = new Map();
  for (const i of items) {
    const foil = i.finish && i.finish !== 'nonfoil' ? 1 : 0;
    const key = `${i.name}|${i.set_name || i.set_code}|${foil}`;
    const m = merged.get(key) || { title: i.name, edition: i.set_name || i.set_code, foil, quantity: 0 };
    m.quantity += Number(i.quantity) || 0;
    merged.set(key, m);
  }
  for (const m of merged.values()) lines.push(csvRow([m.title, m.edition, m.foil, m.quantity]));
  return `${lines.join('\n')}\n`;
}

export function plainText(items) {
  return items.map((i) => {
    const mark = i.finish === 'foil' ? ' *F*' : i.finish === 'etched' ? ' *E*' : '';
    return `${i.quantity} ${i.name} (${String(i.set_code || '').toUpperCase()}) ${i.collector_number ?? ''}`.trimEnd() + mark;
  }).join('\n') + (items.length ? '\n' : '');
}

export function generateSellExport(format, items, options) {
  if (format === 'tcgplayer') return tcgplayerCsv(items, options);
  if (format === 'cardkingdom') return cardKingdomCsv(items);
  return plainText(items);
}

/** The spare copies of sell-list cards as export items, one per printing and finish. */
export function spareItems(cards) {
  return cards.flatMap((c) => (c.copies || []).filter((p) => p.spare > 0).map((p) => ({
    name: c.name,
    set_code: p.set_code,
    set_name: p.set_name,
    collector_number: p.collector_number,
    rarity: p.rarity,
    finish: p.finish,
    quantity: p.spare,
    price: p.price,
    tcgplayer_product_id: p.tcgplayer_product_id,
    printing_uuid: p.printing_uuid,
  })));
}

/**
 * Filter and sort the sell list.
 * @param {Array} cards from /exchange/spares
 * @param {{ minPrice?: number, staple?: 'all'|'only'|'hide', set?: string, query?: string, sort?: 'value'|'price'|'name'|'spare' }} f
 */
export function filterSpares(cards, { minPrice = 0, staple = 'all', set = '', query = '', sort = 'value' } = {}) {
  const q = query.trim().toLowerCase();
  const min = Number(minPrice) || 0;
  const out = [];
  for (const c of cards) {
    if (staple === 'only' && !c.staple) continue;
    if (staple === 'hide' && c.staple) continue;
    if (q && !String(c.name || '').toLowerCase().includes(q)) continue;
    const copies = c.copies.filter((p) => (!set || p.set_code === set) && (p.price ?? 0) >= min);
    if (!copies.length) continue;
    const spare = copies.reduce((n, p) => n + p.spare, 0);
    const value = Math.round(copies.reduce((n, p) => n + (p.price || 0) * p.spare, 0) * 100) / 100;
    const top = copies.reduce((m, p) => Math.max(m, p.price || 0), 0);
    out.push({ ...c, copies, spare, value, top });
  }
  const by = {
    value: (a, b) => b.value - a.value,
    price: (a, b) => b.top - a.top,
    spare: (a, b) => b.spare - a.spare,
    name: () => 0,
  }[sort] || ((a, b) => b.value - a.value);
  return out.sort((a, b) => by(a, b) || String(a.name).localeCompare(String(b.name)));
}
