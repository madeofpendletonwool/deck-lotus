/**
 * Helpers for official Commander preconstructed decks from MTGJSON v5:
 *   - Catalog: https://mtgjson.com/api/v5/DeckList.json
 *   - Deck:    https://mtgjson.com/api/v5/decks/<fileName>.json
 *
 * Pure functions only — network fetching, DB set-name lookup and caching live in
 * src/services/preconService.js.
 */

export const MTGJSON_DECK_LIST_URL = 'https://mtgjson.com/api/v5/DeckList.json';
export const MTGJSON_DECKS_BASE_URL = 'https://mtgjson.com/api/v5/decks';
export const MTGJSON_DECKS_PAGE_URL = 'https://mtgjson.com/downloads/all-decks/';

export const PRECON_OWNERSHIP_MODES = new Set(['default', 'owned', 'proxy']);

/** Validate and normalize an import ownership mode ('default' | 'owned' | 'proxy'). */
export function parseOwnershipMode(value) {
  if (value === undefined || value === null || value === '') return 'default';
  const mode = String(value).trim().toLowerCase();
  if (!PRECON_OWNERSHIP_MODES.has(mode)) {
    throw Object.assign(new Error("ownershipMode must be 'default', 'owned', or 'proxy'"), { statusCode: 400, code: 'invalid_ownership_mode' });
  }
  return mode;
}

const SAFE_FILENAME_RE = /^[A-Za-z0-9._-]+$/;

/** Match official Commander precon product types in MTGJSON DeckList.json (e.g. "Commander Deck"). */
export function isCommanderPreconType(type) {
  return /commander/i.test(String(type || ''));
}

function normalizeFileName(fileName) {
  const clean = String(fileName || '').trim().replace(/\.json$/i, '');
  if (!clean || !SAFE_FILENAME_RE.test(clean) || clean.includes('..')) {
    return null;
  }
  return clean;
}

/**
 * Filter and normalize MTGJSON's DeckList.json payload to official Commander precons.
 *
 * @param {{ data?: Array } | Array} payload
 * @param {Map<string, string> | Record<string, string> | null} setNamesByCode Optional map of set code -> full set name
 * @returns {{ precons: Array, sets: string[] }}
 */
export function parseMtgjsonDeckList(payload, setNamesByCode = null) {
  const entries = Array.isArray(payload) ? payload : payload?.data;
  if (!Array.isArray(entries)) return { precons: [], sets: [] };

  const lookupSetName = (code) => {
    if (!code || !setNamesByCode) return null;
    if (setNamesByCode instanceof Map) return setNamesByCode.get(code) || null;
    return setNamesByCode[code] || null;
  };

  const seen = new Set();
  const precons = [];
  for (const entry of entries) {
    if (!entry || !isCommanderPreconType(entry.type)) continue;
    const file = normalizeFileName(entry.fileName);
    if (!file || seen.has(file)) continue;
    seen.add(file);

    const code = entry.code ? String(entry.code).trim().toUpperCase() : '';
    const name = String(entry.name || file).trim();
    const set = lookupSetName(code) || code;
    const releaseDate = entry.releaseDate ? String(entry.releaseDate).trim() : null;

    precons.push({
      file,
      name,
      code,
      set,
      releaseDate,
      type: String(entry.type || 'Commander Deck').trim(),
      label: set ? `${name} (${set})` : name,
    });
  }

  // Newest precons first, then alphabetically by name
  precons.sort((a, b) => {
    const da = a.releaseDate || '';
    const db = b.releaseDate || '';
    if (da !== db) return db.localeCompare(da);
    return a.name.localeCompare(b.name) || a.set.localeCompare(b.set);
  });

  const sets = [...new Set(precons.map((p) => p.set).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b));

  return { precons, sets };
}

/** Build the MTGJSON individual deck JSON URL for a validated DeckList fileName. */
export function mtgjsonDeckUrl(fileName) {
  const clean = normalizeFileName(fileName);
  if (!clean) throw new Error('Invalid precon file name');
  return `${MTGJSON_DECKS_BASE_URL}/${encodeURIComponent(clean)}.json`;
}

const MTGJSON_BOARDS = [
  ['commander', { boardType: 'mainboard', isCommander: true }],
  ['mainBoard', { boardType: 'mainboard', isCommander: false }],
  ['sideBoard', { boardType: 'sideboard', isCommander: false }],
];

/**
 * Convert an MTGJSON individual deck JSON ({ meta, data: { name, code, commander, mainBoard, sideBoard } })
 * into Deck Lotus's card list shape:
 *   { quantity, name, setCode, collectorNumber, isFoil, isSideboard, isCommander, boardType, tags }.
 */
export function mtgjsonDeckToDeck(payload) {
  const data = payload?.data && typeof payload.data === 'object' ? payload.data : payload;
  const cards = [];

  for (const [boardKey, target] of MTGJSON_BOARDS) {
    const list = Array.isArray(data?.[boardKey]) ? data[boardKey] : [];
    const frontFaces = new Set();
    for (const entry of list) {
      if (entry?.name && entry.side === 'a') {
        frontFaces.add(`${entry.name}|${entry.setCode || ''}|${entry.number ?? ''}`);
      }
    }

    for (const entry of list) {
      if (!entry?.name) continue;
      // Guard against multi-face back-side duplicates when the front face is already listed
      if (entry.side && entry.side !== 'a') {
        const key = `${entry.name}|${entry.setCode || ''}|${entry.number ?? ''}`;
        if (frontFaces.has(key)) continue;
      }

      const quantity = Number(entry.count) > 0 ? Number(entry.count) : 1;
      const finish = entry.isEtched ? 'etched' : entry.isFoil ? 'foil' : 'nonfoil';
      cards.push({
        quantity,
        name: entry.name,
        setCode: entry.setCode ? String(entry.setCode).toUpperCase() : null,
        collectorNumber: entry.number != null && entry.number !== '' ? String(entry.number) : null,
        isFoil: finish !== 'nonfoil',
        finish,
        isSideboard: target.boardType === 'sideboard',
        isCommander: target.isCommander,
        boardType: target.boardType,
        tags: [],
      });
    }
  }

  return {
    name: data?.name ? String(data.name).trim() : null,
    code: data?.code ? String(data.code).trim().toUpperCase() : null,
    releaseDate: data?.releaseDate ? String(data.releaseDate).trim() : null,
    format: 'commander',
    cards,
  };
}

function formatCardLine(card) {
  const parts = [`${card.quantity || 1} ${card.name}`];
  if (card.setCode) {
    parts.push(`(${String(card.setCode).toUpperCase()})`);
    if (card.collectorNumber) parts.push(String(card.collectorNumber));
  }
  if (card.isFoil) parts.push('*F*');
  return parts.join(' ');
}

/**
 * Format a parsed card list into Moxfield-style text that importService.parseDeckList
 * reads back with boards, commanders, set codes, collector numbers and foil markers intact.
 */
export function formatDeckAsText(cards) {
  const sections = [
    ['Commander', []],
    ['Deck', []],
    ['Sideboard', []],
    ['Maybeboard', []],
  ];
  const bySection = Object.fromEntries(sections);

  for (const card of cards || []) {
    if (!card?.name || !(card.quantity > 0)) continue;
    if (card.isCommander) bySection.Commander.push(card);
    else if (card.boardType === 'sideboard' || card.isSideboard) bySection.Sideboard.push(card);
    else if (card.boardType === 'maybeboard') bySection.Maybeboard.push(card);
    else bySection.Deck.push(card);
  }

  return sections
    .filter(([, list]) => list.length > 0)
    .map(([heading, list]) => {
      const sorted = [...list].sort((a, b) => a.name.localeCompare(b.name));
      return `${heading}\n${sorted.map(formatCardLine).join('\n')}`;
    })
    .join('\n\n');
}
