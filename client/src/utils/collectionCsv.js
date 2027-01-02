/**
 * Collection CSV: export your inventory, and read CSVs from other tools into bulk add.
 *
 * Export has one row per printing and finish. With copy detail features on, it has one row per
 * stack instead, plus the columns for the features that are on (condition, language, location,
 * purchase price, acquired date). Import maps those columns when a file has them. Kept separate
 * from the deck importers on purpose.
 */
import { parseCurrency } from '../../../shared/currency.js';
import { parseCondition, parseLanguage, parseMoney, parseDate } from '../../../shared/copies.js';

function field(value) {
  const s = value == null ? '' : String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** CSV text of the given inventory items (from toItems). `locations`: the index's list. */
export function toCollectionCsv(items, settings = {}, locations = []) {
  const locName = new Map(locations.map((l) => [l.id, l.label || l.name]));
  const cols = ['Count', 'Name', 'Set', 'Collector Number', 'Finish'];
  if (settings.trackCondition) cols.push('Condition', 'Language');
  if (settings.trackLocations) cols.push('Location');
  if (settings.trackPurchasePrice) cols.push('Purchase Price', 'Purchase Price Currency', 'Acquired');
  const rows = [cols];
  for (const item of items) {
    for (const p of item.printings) {
      const base = [item.name, String(p.set_code || '').toUpperCase(), p.collector_number, p.finish];
      const stacks = p.stacks && (settings.trackCondition || settings.trackLocations || settings.trackPurchasePrice) ? p.stacks : [{ quantity: p.quantity }];
      for (const st of stacks) {
        const row = [st.quantity, ...base];
        if (settings.trackCondition) row.push(st.condition || 'NM', st.language || 'en');
        if (settings.trackLocations) row.push(st.location_id != null ? locName.get(st.location_id) || '' : '');
        if (settings.trackPurchasePrice) row.push(st.purchase_price != null ? st.purchase_price.toFixed(2) : '', st.purchase_currency || '', st.acquired_at || '');
        rows.push(row);
      }
    }
  }
  return rows.map((r) => r.map(field).join(',')).join('\n');
}

/** Split CSV text into rows of fields, honoring quotes and quoted newlines. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cur); rows.push(row); row = []; cur = '';
    } else cur += ch;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

const HEADERS = {
  quantity: ['count', 'quantity', 'qty', 'amount', 'copies'],
  name: ['name', 'card name', 'card', 'cardname'],
  set: ['set', 'set code', 'edition', 'set_code', 'edition code'],
  number: ['collector number', 'collector_number', 'card number', 'number', 'cn', 'collector #'],
  finish: ['finish', 'foil', 'printing', 'foil/etched'],
  condition: ['condition', 'cond'],
  language: ['language', 'lang'],
  price: ['purchase price', 'purchase_price', 'price paid', 'paid', 'cost', 'acquired price', 'buy price'],
  currency: ['purchase price currency', 'purchase_currency', 'currency'],
  acquired: ['acquired', 'acquired at', 'acquired_at', 'date acquired', 'purchase date', 'date added'],
  location: ['location', 'binder', 'storage'],
};

/** Does this text look like a collection CSV (a header row with a name column)? */
export function looksLikeCollectionCsv(text) {
  const first = String(text || '').split(/\r?\n/)[0] || '';
  if (!first.includes(',')) return false;
  const header = parseCsv(first)[0]?.map((h) => h.trim().toLowerCase()) || [];
  return header.some((h) => HEADERS.name.includes(h));
}

function finishOf(value) {
  const v = String(value || '').trim().toLowerCase();
  if (!v || v === 'false' || v === 'no' || v === 'normal' || v === 'nonfoil' || v === 'non-foil' || v === '0') return 'nonfoil';
  if (v.includes('etched')) return 'etched';
  return 'foil';
}

/**
 * Bulk add items from a collection CSV: { cardName, setCode, collectorNumber, quantity, finish,
 * condition, language, purchasePrice, purchaseCurrency, acquiredAt, location }. Copy detail fields appear only when
 * the file has them and they make sense; `location` is a name for the caller to match.
 */
export function parseCollectionCsv(text) {
  const rows = parseCsv(String(text || '').trim());
  if (rows.length < 2) return [];
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const col = Object.fromEntries(Object.entries(HEADERS).map(([key, names]) => [key, header.findIndex((h) => names.includes(h))]));
  if (col.name < 0) return [];
  const get = (r, key) => (col[key] >= 0 ? (r[col[key]] ?? '').trim() : '');
  const items = [];
  for (const r of rows.slice(1)) {
    const cardName = get(r, 'name');
    if (!cardName) continue;
    const item = { cardName, quantity: Math.max(1, parseInt(get(r, 'quantity'), 10) || 1), finish: finishOf(get(r, 'finish')) };
    const set = get(r, 'set');
    if (set) item.setCode = set.toLowerCase();
    const number = get(r, 'number');
    if (number) item.collectorNumber = number;
    const condition = parseCondition(get(r, 'condition'));
    if (condition) item.condition = condition;
    const language = parseLanguage(get(r, 'language'));
    if (language) item.language = language;
    const price = parseMoney(get(r, 'price'));
    if (price != null) item.purchasePrice = price;
    const currency = price != null && parseCurrency(get(r, 'currency'));
    if (currency) item.purchaseCurrency = currency;
    const acquired = parseDate(get(r, 'acquired'));
    if (acquired) item.acquiredAt = acquired;
    const location = get(r, 'location');
    if (location) item.location = location;
    items.push(item);
  }
  return items;
}
