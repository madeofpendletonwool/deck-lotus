/**
 * Reading collection exports from other apps into one normalized row shape. Pure: the matching
 * against card data and the writing happen in src/services/collectionImportService.js.
 *
 * Formats, and where each layout was confirmed (fixtures in src/utils/fixtures/collections/):
 *  - ManaBox: real export (StepKie/MtgCsvHelper sample, 2025). "Binder Name,Binder Type,Name,Set code,
 *    Set name,Collector number,Foil,Rarity,Quantity,ManaBox ID,Scryfall ID,Purchase price,Misprint,
 *    Altered,Condition,Language,Purchase price currency". Foil normal/foil/etched; Cardmarket grades
 *    (near_mint, excellent, good, light_played, played, poor); language codes (en, de, zh_CN).
 *    Binder Type is binder / list / deck. Lists are wish or trade lists and the same cards often
 *    sit in a binder too, so list and deck rows are skipped (and reported).
 *  - Dragon Shield: real export. A "sep=," line, then "Folder Name,Quantity,Trade Quantity,Card Name,
 *    Set Code,Set Name,Card Number,Condition,Printing,Language,Price Bought,Date Bought,AVG,LOW,TREND".
 *    Conditions NearMint/LightPlayed/Good/Excellent/Poor, Printing Normal/Foil (and treatments like
 *    "Etched Foil"), languages as English names.
 *  - Moxfield collection: real export. "Count","Tradelist Count","Name","Edition" (the set CODE),
 *    "Condition","Language","Foil" (blank/foil/etched),"Tags","Last Modified","Collector Number",
 *    "Alter","Proxy","Purchase Price". Conditions on TCGplayer's scale with Moxfield's words
 *    ("Good (Lightly Played)", "Played"). Proxy rows are skipped.
 *  - TCGplayer app: real export. "Quantity,Name,Simple Name,Set,Card Number,Set Code,Printing,
 *    Condition,Language,Rarity,Product ID,SKU" (the scanner adds External ID, Price, Price Each).
 *    "Name" carries variant text ("(Showcase)"), so "Simple Name" is read first. Some set codes are
 *    TCGplayer's own (LIST); those rows fall back to matching by name.
 *  - Delver Lens: real export (EchoMTG mtg-csv-reader sample). Columns are the user's choice;
 *    seen: "Name,Acquired Price,Language,Set Code,TCGPlayer Product ID,Number,Foil,Quantity",
 *    every cell quoted, Foil "Foil" or blank. Others write "QuantityX" ("2x"), "Edition code",
 *    "Collector's number".
 *  - Deckbox: header from two exporters that write Deckbox files (mtgban, MtgDesktopCompanion); no
 *    real export was available. "Count,Tradelist Count,Name,Edition (set NAME),Edition Code,Card
 *    Number,Condition,Language,Foil,Signed,Artist Proof,Altered Art,Misprint,Promo,Textless,
 *    Printing Id,Printing Note,Tags,My Price". My Price is an asking price, not a purchase price.
 *  - Archidekt collection: columns are the user's choice; layout from secondhand descriptions:
 *    "Quantity,Name,Finish,Condition,Date Added,Language,Purchase Price,Tags,Edition Name,
 *    Edition Code,Multiverse Id,Scryfall ID,Collector Number". Grades NM/LP/MP/HP/D, languages
 *    EN/JP/KR/CS (Simplified Chinese)/CT (Traditional).
 *  - Collectr: header from two converters (no real file available): "Portfolio Name,Category,Set
 *    (set NAME),Product Name,Card Number,Rarity,Variance,Grade,Card Condition,Average Cost Paid,
 *    Quantity,Date Added,Notes". Multi-game: rows whose Category isn't Magic, and sealed product,
 *    are skipped.
 *  - Anything else with a name column is read generically by common column names.
 *
 * Normalized row (the single mapping layer; collectionImportService writes only the fields the
 * database has columns for):
 *   { line, name, setCode, setName, collectorNumber, scryfallId, quantity,
 *     finish: 'nonfoil'|'foil'|'etched', condition: 'nm'|'lp'|'mp'|'hp'|'dm'|null,
 *     language: 'en'|'de'|…|'zhs'|'zht'|null, purchasePrice: number|null, currency, location, tags }
 */

const MAX_RECORDS = 200_000;

/** Parse CSV text into arrays of cells. Handles quotes, doubled quotes, newlines in quotes, CRLF. */
export function parseCsv(text, delimiter = ',', maxRows = Infinity) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  let line = 1;
  let rowLine = 1;
  const s = String(text ?? '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        if (ch === '\n') line++;
        field += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(field);
      rows.push({ cells: row, line: rowLine });
      if (rows.length > maxRows) break;
      row = [];
      field = '';
      line++;
      rowLine = line;
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push({ cells: row, line: rowLine });
  }
  return rows.filter((r) => r.cells.some((c) => c.trim() !== ''));
}

/** Header text compared blind to case, spaces and punctuation ("Collector's number" → collectorsnumber). */
export const squash = (value) => String(value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Where each field is read from, first non-blank wins. A format can override any list.
const FIELD_COLUMNS = {
  name: ['simplename', 'name', 'cardname', 'productname', 'card'],
  setCode: ['setcode', 'editioncode', 'expansioncode', 'scryfallsetcode'],
  setName: ['setname', 'editionname', 'expansionname', 'expansion'],
  setEither: ['set', 'edition'], // code or name, decided by the value
  collectorNumber: ['collectornumber', 'collectorsnumber', 'cardnumber', 'number', 'cn', 'collectorno', 'setnumber'],
  scryfallId: ['scryfallid', 'scryfalluuid'],
  quantity: ['quantity', 'count', 'qty', 'quantityx', 'amount'],
  finish: ['foil', 'finish', 'printing', 'variance', 'isfoil'],
  condition: ['condition', 'cardcondition'],
  language: ['language', 'lang'],
  purchasePrice: ['purchaseprice', 'pricebought', 'acquiredprice', 'averagecostpaid', 'pricepaid'],
  currency: ['purchasepricecurrency', 'currency'],
  location: ['bindername', 'foldername', 'portfolioname', 'location'],
  tags: ['tags', 'tag'],
  proxy: ['proxy'],
};

// Cardmarket's seven grades (ManaBox, Dragon Shield) onto the five TCGplayer-style grades Deck
// Lotus uses. Cardmarket grades run a step stricter, so Excellent and Good read as LP.
const CARDMARKET = { mint: 'nm', nearmint: 'nm', mt: 'nm', nm: 'nm', excellent: 'lp', ex: 'lp', good: 'lp', gd: 'lp', lightplayed: 'mp', lightlyplayed: 'mp', lp: 'mp', played: 'hp', pl: 'hp', poor: 'dm', po: 'dm' };
// TCGplayer's scale and the words Moxfield, Deckbox, Archidekt, TCGplayer and Collectr use for it
const TCG_SCALE = {
  mint: 'nm', nearmint: 'nm', nm: 'nm', m: 'nm',
  goodlightlyplayed: 'lp', lightlyplayed: 'lp', lightplayed: 'lp', lp: 'lp', slightlyplayed: 'lp', sp: 'lp', excellent: 'lp', good: 'lp',
  played: 'mp', moderatelyplayed: 'mp', mp: 'mp',
  heavilyplayed: 'hp', hp: 'hp', poor: 'dm',
  damaged: 'dm', dmg: 'dm', dm: 'dm', d: 'dm',
};

export function parseCondition(value, scale = 'tcg') {
  const v = squash(value).replace(/(foil|holofoil|etched|normal)$/, '');
  if (!v) return null;
  const table = scale === 'cardmarket' ? CARDMARKET : TCG_SCALE;
  return table[v] ?? null;
}

const LANGUAGES = {
  en: 'en', english: 'en',
  de: 'de', german: 'de', deutsch: 'de',
  fr: 'fr', french: 'fr', francais: 'fr',
  it: 'it', italian: 'it', italiano: 'it',
  es: 'es', sp: 'es', spanish: 'es', espanol: 'es',
  pt: 'pt', ptbr: 'pt', portuguese: 'pt', portuguesebrazil: 'pt', brazilianportuguese: 'pt',
  ja: 'ja', jp: 'ja', japanese: 'ja',
  ko: 'ko', kr: 'ko', korean: 'ko',
  ru: 'ru', russian: 'ru',
  zhs: 'zhs', zhcn: 'zhs', zhhans: 'zhs', cs: 'zhs', chinese: 'zhs', simplifiedchinese: 'zhs', chinesesimplified: 'zhs',
  zht: 'zht', zhtw: 'zht', zhhant: 'zht', ct: 'zht', traditionalchinese: 'zht', chinesetraditional: 'zht',
  he: 'he', hebrew: 'he', la: 'la', latin: 'la', grc: 'grc', ancientgreek: 'grc', ar: 'ar', arabic: 'ar',
  sa: 'sa', sanskrit: 'sa', ph: 'ph', phyrexian: 'ph', qya: 'qya', quenya: 'qya',
};

export function parseLanguage(value) {
  const v = squash(value);
  if (!v) return null;
  return LANGUAGES[v] ?? null;
}

export function parseFinishValue(value) {
  const v = squash(value);
  if (['', 'normal', 'nonfoil', 'notfoil', 'regular', 'false', '0', 'no', 'n', 'none'].includes(v)) return 'nonfoil';
  if (v.includes('etched')) return 'etched';
  if (['true', '1', 'yes', 'y', 'f', 'holo', 'premium'].includes(v) || v.includes('foil') || v.includes('holo')) return 'foil';
  return 'nonfoil';
}

/** "$1.50", "€0,25", "1.234,50" → a number; blank → null. */
export function parsePrice(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  let s = raw.replace(/[^0-9.,-]/g, '');
  if (!s) return null;
  s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  const n = parseFloat(s);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
}

function currencyOf(value) {
  const s = String(value ?? '');
  if (s.includes('€')) return 'EUR';
  if (s.includes('£')) return 'GBP';
  if (s.includes('$')) return 'USD';
  return null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SET_CODE = /^[A-Za-z0-9]{2,6}$/;
const truthy = (v) => /^(true|1|yes|y|proxy)$/i.test(String(v ?? '').trim());

// A format is detected when the header holds every column of one of its `detect` sets. Checked
// in order, most specific first.
export const COLLECTION_FORMATS = [
  { id: 'manabox', label: 'ManaBox', detect: [['manaboxid'], ['bindername', 'bindertype', 'setcode']], scale: 'cardmarket' },
  { id: 'dragonshield', label: 'Dragon Shield', detect: [['foldername', 'tradequantity', 'cardname']], scale: 'cardmarket' },
  { id: 'deckbox', label: 'Deckbox', detect: [['count', 'tradelistcount', 'edition', 'cardnumber'], ['alteredart', 'artistproof']], columns: { setCode: ['editioncode'], setName: ['edition'], purchasePrice: [] } },
  { id: 'moxfield', label: 'Moxfield', detect: [['count', 'tradelistcount', 'edition', 'collectornumber'], ['count', 'tradelistcount', 'edition', 'lastmodified']], columns: { setCode: ['edition'], setName: [] } },
  { id: 'tcgplayer', label: 'TCGplayer app', detect: [['simplename', 'productid'], ['simplename', 'setcode', 'printing']], columns: { setName: ['set'] } },
  { id: 'collectr', label: 'Collectr', detect: [['portfolioname', 'productname'], ['productname', 'averagecostpaid']], columns: { setName: ['set'], setCode: [] } },
  { id: 'archidekt', label: 'Archidekt', detect: [['editionname', 'editioncode'], ['finish', 'editioncode', 'dateadded']] },
  { id: 'delverlens', label: 'Delver Lens', detect: [['tcgplayerproductid', 'acquiredprice'], ['quantityx'], ['collectorsnumber', 'editioncode']] },
  { id: 'generic', label: 'Other CSV (columns by name)', detect: [] },
];

const FORMAT_BY_ID = new Map(COLLECTION_FORMATS.map((f) => [f.id, f]));

export function detectCollectionFormat(headers) {
  const have = new Set((headers || []).map(squash));
  for (const format of COLLECTION_FORMATS) {
    if (format.detect.some((set) => set.every((c) => have.has(c)))) return format;
  }
  return FORMAT_BY_ID.get('generic');
}

/** Read one row's cells (by squashed header) into the normalized shape, or { skip: reason }. */
export function mapCollectionRow(cells, format, line) {
  const read = (field) => {
    for (const key of (format.columns && format.columns[field]) || FIELD_COLUMNS[field]) {
      const v = cells.get(key);
      if (v != null && String(v).trim() !== '') return String(v).trim();
    }
    return undefined;
  };

  const name = read('name');
  const scryfallId = read('scryfallId');
  if (!name && !(scryfallId && UUID.test(scryfallId))) return { skip: 'No card name' };

  if (format.id === 'manabox') {
    const type = squash(cells.get('bindertype'));
    if (type === 'list') return { skip: 'ManaBox list (wish or trade list), not part of the collection' };
    if (type === 'deck') return { skip: 'ManaBox deck, not a binder' };
  }
  if (format.id === 'collectr') {
    const category = squash(cells.get('category'));
    if (category && !category.includes('magic')) return { skip: `Not a Magic card (${cells.get('category')})` };
    if (!read('collectorNumber') && !cells.get('rarity')) return { skip: 'Sealed product, not a single card' };
  }
  if (truthy(read('proxy')) || squash(read('condition')) === 'proxy') return { skip: 'Proxy' };

  let setCode = read('setCode');
  let setName = read('setName');
  const either = read('setEither');
  if (either && !setCode && !setName) {
    if (SET_CODE.test(either)) setCode = either;
    else setName = either;
  } else if (either && !setName && setCode && either !== setCode) {
    setName = either;
  }

  const rawQty = read('quantity');
  const quantity = rawQty === undefined ? 1 : parseInt(rawQty, 10);
  if (!Number.isFinite(quantity) || quantity < 1 || quantity > 9999) return { skip: `Quantity "${rawQty}" isn't a number from 1 to 9999` };

  const rawPrice = read('purchasePrice');
  const tags = read('tags');
  return {
    line,
    name: name || null,
    setCode: setCode ? setCode.toUpperCase() : null,
    setName: setName || null,
    collectorNumber: read('collectorNumber') || null,
    scryfallId: scryfallId && UUID.test(scryfallId) ? scryfallId.toLowerCase() : null,
    quantity,
    finish: parseFinishValue(read('finish')),
    condition: parseCondition(read('condition'), format.scale),
    language: parseLanguage(read('language')),
    purchasePrice: parsePrice(rawPrice),
    currency: (read('currency') || currencyOf(rawPrice) || null)?.toUpperCase?.() ?? null,
    location: read('location') || null,
    tags: tags ? tags.split(/[;,]/).map((t) => t.trim()).filter(Boolean).slice(0, 20) : [],
  };
}

/**
 * Parse a collection export. `formatId` forces a format; otherwise it's detected from the header.
 * Returns { format: { id, label }, headers, rows, skipped: [{ line, reason }] }.
 */
export function parseCollectionCsv(text, { formatId = null } = {}) {
  let body = String(text ?? '').replace(/^﻿/, '');
  let delimiter = ',';
  let offset = 0;
  // Excel's "sep=," line (Dragon Shield writes it quoted)
  const sep = body.match(/^"?sep=(.)"?\r?\n/i);
  if (sep) {
    delimiter = sep[1];
    body = body.slice(sep[0].length);
    offset = 1;
  } else {
    const first = body.split(/\r?\n/, 1)[0] || '';
    if (!first.includes(',') && first.includes(';')) delimiter = ';';
    else if (!first.includes(',') && first.includes('\t')) delimiter = '\t';
  }
  const records = parseCsv(body, delimiter, MAX_RECORDS);
  if (records.length > MAX_RECORDS) return { format: null, headers: [], rows: [], skipped: [], error: `At most ${MAX_RECORDS} lines per file` };
  if (!records.length) return { format: null, headers: [], rows: [], skipped: [], error: 'The file is empty' };
  const headers = records[0].cells.map((h) => h.trim());
  if (headers.length > 100) return { format: null, headers: [], rows: [], skipped: [], error: 'That file has too many columns to be a collection' };
  const keys = headers.map(squash);
  const format = (formatId && FORMAT_BY_ID.get(formatId)) || detectCollectionFormat(headers);
  const hasName = keys.some((k) => FIELD_COLUMNS.name.includes(k)) || keys.includes('scryfallid');
  if (!hasName) {
    return { format: { id: format.id, label: format.label }, headers, rows: [], skipped: [], error: 'No card name column found. Is this a collection CSV with a header row?' };
  }

  const rows = [];
  const skipped = [];
  for (const record of records.slice(1)) {
    const cells = new Map();
    keys.forEach((k, i) => {
      if (k && !cells.has(k)) cells.set(k, record.cells[i] ?? '');
    });
    const line = record.line + offset;
    const row = mapCollectionRow(cells, format, line);
    if (row.skip) skipped.push({ line, reason: row.skip, name: cells.get('name') || cells.get('cardname') || cells.get('productname') || '' });
    else rows.push(row);
  }
  return { format: { id: format.id, label: format.label }, headers, rows, skipped };
}
