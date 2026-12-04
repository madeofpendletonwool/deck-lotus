/**
 * Matching normalized collection rows (src/utils/collectionCsv.js) to printings, and grouping
 * them for writing. Pure: the card index is passed in (collectionImportService builds it from
 * the database), so the rules are unit tested with a small hand-made index.
 *
 * Index shape:
 *   byName      Map normalized name (full name, and each face of a double-faced card) -> card id
 *   byCard      Map card id -> [{ id, cardId, set, cn }] one entry per physical printing
 *   bySetNumber Map "SET|cn" -> [{ id, cardId, set, cn }] one entry per card
 *   byScryfall  Map scryfall id -> { id, cardId, set, cn }
 *   setCodes    Set of upper-case set codes; setByName Map lower-case set name -> code;
 *   setNames    Map code -> set name
 *   orderPrintings(cardId) -> the card's printings, default printing first (optional)
 */

export const MAX_CANDIDATES = 60;

export const normalizeName = (name) => String(name ?? '')
  .toLowerCase()
  .replace(/[‘’]/g, "'")
  .replace(/\s+\/\/?\s+/g, ' // ')
  .replace(/\s+/g, ' ')
  .trim();

export const normalizeNumber = (cn) => String(cn ?? '').trim().toLowerCase().replace(/^0+(?=\d)/, '');

/** The card id for a name, trying it as written and then without a "(Showcase)" / "[Version 2]" tail. */
export function cardIdForName(name, idx) {
  const key = normalizeName(name);
  return idx.byName.get(key) ?? idx.byName.get(key.replace(/\s*[([][^)\]]*[)\]]\s*$/, ''));
}

/**
 * Set codes and names other apps use for sets MTGJSON files under another code. TCGplayer calls
 * The List "LIST" / "The List Reprints" with the same "C16-177" style numbers MTGJSON's PLST uses,
 * and files Promo Pack cards under "PP<set>" where MTGJSON has them in "P<set>" numbered "38p".
 */
const SET_CODE_ALIASES = { LIST: 'PLST' };
const SET_NAME_ALIASES = { 'the list reprints': 'PLST' };

/** The set code a row means, from its code or its set name. Null when the set is unknown. */
export function resolveSet(row, idx) {
  const code = row.setCode ? String(row.setCode).toUpperCase() : null;
  if (code && idx.setCodes.has(code)) return code;
  if (row.setName) {
    const name = row.setName.toLowerCase();
    const byName = idx.setByName.get(name) ?? SET_NAME_ALIASES[name];
    if (byName && idx.setCodes.has(byName)) return byName;
  }
  if (code && SET_CODE_ALIASES[code] && idx.setCodes.has(SET_CODE_ALIASES[code])) return SET_CODE_ALIASES[code];
  if (code && /^PP[A-Z0-9]{3,}$/.test(code) && idx.setCodes.has(code.slice(1))) return code.slice(1);
  // A "code" that is really a set name
  if (row.setCode && idx.setByName.has(row.setCode.toLowerCase())) return idx.setByName.get(row.setCode.toLowerCase());
  return null;
}

const candidateView = (p, idx) => ({ id: p.id, set: p.set, set_name: idx.setNames.get(p.set) || p.set, cn: p.cn });

/**
 * Match one row. Returns { status: 'matched' | 'ambiguous' | 'unmatched', printingId, cardId,
 * via?, note?, candidates? }. Ambiguous rows carry a preselected printingId.
 */
export function matchRow(row, idx) {
  if (row.scryfallId) {
    const hit = idx.byScryfall.get(row.scryfallId);
    if (hit) return { status: 'matched', printingId: hit.id, cardId: hit.cardId, via: 'scryfall' };
  }
  const cardId = row.name ? cardIdForName(row.name, idx) : undefined;
  const set = resolveSet(row, idx);
  const cn = row.collectorNumber ? normalizeNumber(row.collectorNumber) : null;

  if (cardId) {
    const printings = idx.byCard.get(cardId) || [];
    if (set) {
      const inSet = printings.filter((p) => p.set === set);
      if (cn) {
        // Promo printings carry a letter MTGJSON adds ("38p" promo pack, "38s" prerelease)
        const exact = inSet.find((p) => normalizeNumber(p.cn) === cn)
          ?? (/^\d+$/.test(cn) && set.startsWith('P') ? inSet.find((p) => normalizeNumber(p.cn) === `${cn}p`) : undefined);
        if (exact) return { status: 'matched', printingId: exact.id, cardId, via: 'set+number' };
      }
      if (inSet.length === 1 && !cn) return { status: 'matched', printingId: inSet[0].id, cardId, via: 'set' };
      if (inSet.length) {
        return {
          status: 'ambiguous',
          printingId: inSet[0].id,
          cardId,
          candidates: inSet.slice(0, MAX_CANDIDATES).map((p) => candidateView(p, idx)),
          note: cn ? `No #${row.collectorNumber} in ${set}` : `${inSet.length} printings in ${set}`,
        };
      }
    }
    if (printings.length === 1) return { status: 'matched', printingId: printings[0].id, cardId, via: 'name' };
    const ordered = idx.orderPrintings ? idx.orderPrintings(cardId) : printings;
    return {
      status: 'ambiguous',
      printingId: ordered[0]?.id ?? null,
      cardId,
      candidates: ordered.slice(0, MAX_CANDIDATES).map((p) => candidateView(p, idx)),
      note: set ? `Not printed in ${set}` : (row.setCode || row.setName) ? `Unknown set ${row.setCode || row.setName}` : 'No set given',
    };
  }

  // The name didn't match (a foreign-language name, a typo): try the set and number
  if (set && cn) {
    const atNumber = idx.bySetNumber.get(`${set}|${cn}`) || [];
    if (atNumber.length === 1) {
      return { status: 'matched', printingId: atNumber[0].id, cardId: atNumber[0].cardId, via: 'set+number', note: 'Matched by set and number; the name differs' };
    }
  }
  return { status: 'unmatched', printingId: null, cardId: null, note: row.name ? 'No card with this name' : 'No name' };
}

/**
 * The one place that maps a normalized import row onto owned_printings columns beyond
 * printing/finish/quantity. Each field lists the column names it may be stored under and how to
 * turn the row into that column's value. Only columns that exist in the database are written,
 * so this keeps working as copy-detail columns (condition, language, purchase price, location)
 * are added. Update the names here if those columns land under other names.
 */
export const COPY_DETAIL_COLUMNS = {
  condition: { columns: ['condition'], value: (row) => row.condition },
  language: { columns: ['language'], value: (row) => row.language },
  purchasePrice: { columns: ['purchase_price', 'price_paid'], value: (row) => row.purchasePrice },
  purchaseCurrency: { columns: ['purchase_currency'], value: (row) => (row.purchasePrice != null ? row.currency : null) },
  location: { columns: ['location', 'storage_location'], value: (row) => row.location },
};

/** Which detail columns a table with these columns has: [{ field, column, value }]. */
export function detailColumns(existing) {
  const have = new Set(existing);
  const out = [];
  for (const [field, spec] of Object.entries(COPY_DETAIL_COLUMNS)) {
    const column = spec.columns.find((c) => have.has(c));
    if (column) out.push({ field, column, value: spec.value });
  }
  return out;
}

/**
 * Sum rows that land on the same owned row: same printing, finish and copy details.
 * Returns [{ printingId, cardId, finish, quantity, details (values in detail-column order) }].
 */
export function groupForWrite(rows, details) {
  const groups = new Map();
  for (const r of rows) {
    const values = details.map((d) => d.value(r) ?? null);
    const key = `${r.printingId}|${r.finish}|${JSON.stringify(values)}`;
    const g = groups.get(key);
    if (g) g.quantity += r.quantity;
    else groups.set(key, { printingId: r.printingId, cardId: r.cardId, finish: r.finish, quantity: r.quantity, details: values });
  }
  return [...groups.values()];
}
