/**
 * Turning decks from other sites into Deck Lotus card lists. Pure: fetching happens in
 * src/services/deckSourceService.js. The card list shape is the one importService.importDeck
 * takes: { quantity, name, setCode, collectorNumber, isFoil, isSideboard, isCommander, boardType, tags }.
 *
 * Archidekt: GET https://archidekt.com/api/decks/<id>/ (verified Dec 2026, public, JSON, no key).
 *   { id, name, deckFormat (number), categories: [{ name, includedInDeck, isPremier }],
 *     cards: [{ quantity, modifier: 'Normal'|'Foil'|'Etched', categories: [names], companion,
 *               card: { collectorNumber, uid (Scryfall id), edition: { editioncode },
 *                       oracleCard: { name } } }] }
 *   A card's board comes from its categories: the premier category (Commander) is the command
 *   zone, "Sideboard" the sideboard, and any category with includedInDeck false (Maybeboard,
 *   or one the user made) the maybeboard. Other categories become tags.
 *   deckFormat numbers checked against the format of the most-viewed decks listed for each.
 *
 * Moxfield: GET https://api2.moxfield.com/v3/decks/all/<publicId>. Cloudflare refused every
 *   request from this server in Dec 2026 (403 challenge page), so the shape below comes from
 *   open-source clients of that endpoint: { name, format, boards: { mainboard, sideboard,
 *   maybeboard, commanders, companions, signatureSpells, ... : { count, cards: { <id>: {
 *   quantity, finish: 'nonFoil'|'foil'|'etched', card: { name, set, cn, scryfall_id } } } } } }.
 *   When the request is blocked the user is asked to paste Moxfield's text export instead.
 *
 * MTGGoldfish (/deck/download/<id>) and TappedOut (?fmt=txt) serve plain-text lists, but both
 *   were behind Cloudflare challenges for this server too; the same paste fallback applies.
 */
import { FORMATS } from '../../shared/formats.js';

const FORMAT_IDS = new Set(FORMATS.map((f) => f.id));

/** What a pasted string points at: { site, id, url } for a known deck URL, or null. */
export function parseDeckUrl(input) {
  const raw = String(input || '').trim();
  if (!/^https?:\/\/\S+$/i.test(raw)) return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^www\./, '').toLowerCase();
  let m;
  if (host === 'archidekt.com' && (m = url.pathname.match(/^\/(?:api\/)?decks\/(\d+)/))) {
    return { site: 'archidekt', id: m[1], url: `https://archidekt.com/decks/${m[1]}` };
  }
  if (host === 'moxfield.com' && (m = url.pathname.match(/^\/decks\/([\w-]+)/))) {
    return { site: 'moxfield', id: m[1], url: `https://moxfield.com/decks/${m[1]}` };
  }
  if (host === 'mtggoldfish.com' && (m = url.pathname.match(/^\/deck\/(?:download\/)?(\d+)/))) {
    return { site: 'mtggoldfish', id: m[1], url: `https://www.mtggoldfish.com/deck/${m[1]}` };
  }
  if (host === 'tappedout.net' && (m = url.pathname.match(/^\/mtg-decks\/([\w-]+)/))) {
    return { site: 'tappedout', id: m[1], url: `https://tappedout.net/mtg-decks/${m[1]}/` };
  }
  return { site: 'unknown', id: null, url: raw };
}

/** Where to fetch each site's deck from. */
export function deckApiUrl(source) {
  switch (source.site) {
    case 'archidekt': return `https://archidekt.com/api/decks/${source.id}/`;
    case 'moxfield': return `https://api2.moxfield.com/v3/decks/all/${source.id}`;
    case 'mtggoldfish': return `https://www.mtggoldfish.com/deck/download/${source.id}`;
    case 'tappedout': return `https://tappedout.net/mtg-decks/${source.id}/?fmt=txt`;
    default: return null;
  }
}

// Archidekt's deckFormat numbers
export const ARCHIDEKT_FORMATS = {
  1: 'standard', 2: 'modern', 3: 'commander', 4: 'legacy', 5: 'vintage', 6: 'pauper',
  13: 'brawl', 14: 'oathbreaker', 15: 'pioneer', 16: 'historic', 17: 'paupercommander',
};

const BOARD_CATEGORIES = new Set(['commander', 'sideboard', 'maybeboard', 'considering']);
const TYPE_CATEGORIES = new Set(['creature', 'instant', 'sorcery', 'artifact', 'enchantment', 'land', 'planeswalker', 'battle', 'kindred', 'tribal']);

/** An Archidekt deck (API JSON) as { name, format, cards }. */
export function archidektToDeck(json) {
  const meta = new Map((json?.categories || []).map((c) => [c.name, c]));
  const cards = [];
  for (const entry of json?.cards || []) {
    const name = entry?.card?.oracleCard?.name;
    if (!name || !(entry.quantity > 0)) continue;
    const cats = entry.categories || [];
    const lower = cats.map((c) => String(c).toLowerCase());
    let boardType = 'mainboard';
    let isCommander = false;
    if (cats.some((c) => meta.get(c)?.isPremier) || lower.includes('commander')) {
      isCommander = true;
    } else if (lower.includes('sideboard') || entry.companion) {
      boardType = 'sideboard';
    } else if (cats.some((c) => meta.get(c)?.includedInDeck === false) || lower.includes('maybeboard')) {
      boardType = 'maybeboard';
    }
    const modifier = String(entry.modifier || '').toLowerCase();
    cards.push({
      quantity: entry.quantity,
      name,
      setCode: entry.card.edition?.editioncode ? String(entry.card.edition.editioncode).toUpperCase() : null,
      collectorNumber: entry.card.collectorNumber || null,
      isFoil: modifier === 'foil' || modifier === 'etched',
      isSideboard: boardType === 'sideboard',
      isCommander,
      boardType,
      tags: cats.filter((c) => !BOARD_CATEGORIES.has(c.toLowerCase()) && !TYPE_CATEGORIES.has(c.toLowerCase()) && meta.get(c)?.includedInDeck !== false),
    });
  }
  const format = ARCHIDEKT_FORMATS[json?.deckFormat] || null;
  return { name: json?.name || null, format, cards };
}

const MOXFIELD_BOARDS = {
  mainboard: { boardType: 'mainboard' },
  commanders: { boardType: 'mainboard', isCommander: true },
  companions: { boardType: 'sideboard' },
  sideboard: { boardType: 'sideboard' },
  maybeboard: { boardType: 'maybeboard' },
  signatureSpells: { boardType: 'mainboard' },
};

const MOXFIELD_V2_BOARD_KEYS = [
  'mainboard',
  'commanders',
  'companions',
  'sideboard',
  'maybeboard',
  'signatureSpells',
  'attractions',
  'stickers',
  'contraptions',
  'planes',
  'schemes',
];

const MOXFIELD_FORMAT_ALIASES = {
  commanderPrecons: 'commander',
};

/**
 * A Moxfield deck (v3 API JSON with `boards`, or v2 JSON with top-level `mainboard`/`commanders`/...)
 * as { name, format, cards, skippedBoards }. Boards Deck Lotus lacks are left out.
 */
export function moxfieldToDeck(json) {
  const cards = [];
  const skipped = [];
  const hasV3Boards = json?.boards && typeof json.boards === 'object';
  const boardEntries = hasV3Boards
    ? Object.entries(json.boards).map(([name, board]) => [name, board?.cards])
    : MOXFIELD_V2_BOARD_KEYS
        .filter((name) => json?.[name] && typeof json[name] === 'object' && !Array.isArray(json[name]))
        .map((name) => [name, json[name]]);

  for (const [boardName, cardMap] of boardEntries) {
    const target = MOXFIELD_BOARDS[boardName];
    const entries = Object.values(cardMap || {});
    if (!target) {
      if (entries.length) skipped.push(boardName);
      continue;
    }
    for (const entry of entries) {
      const card = entry?.card;
      if (!card?.name || !(entry.quantity > 0)) continue;
      cards.push({
        quantity: entry.quantity,
        name: card.name,
        setCode: card.set ? String(card.set).toUpperCase() : null,
        collectorNumber: card.cn || null,
        isFoil: entry.finish === 'foil' || entry.finish === 'etched' || entry.isFoil === true,
        isSideboard: target.boardType === 'sideboard',
        isCommander: !!target.isCommander,
        boardType: target.boardType,
        tags: [],
      });
    }
  }
  const rawFormat = MOXFIELD_FORMAT_ALIASES[json?.format] || json?.format;
  const format = FORMAT_IDS.has(rawFormat) ? rawFormat : null;
  return { name: json?.name || null, format, cards, skippedBoards: skipped };
}

/** Totals per board, for the preview. */
export function boardCounts(cards) {
  const counts = { commander: 0, mainboard: 0, sideboard: 0, maybeboard: 0 };
  for (const c of cards) {
    const key = c.isCommander ? 'commander' : (c.boardType || 'mainboard');
    counts[key] = (counts[key] || 0) + (c.quantity || 0);
  }
  return counts;
}

/** Does a response look like a bot-protection page rather than the deck? */
export function looksBlocked(status, contentType, body) {
  if (status === 403 || status === 429 || status === 503) {
    return /text\/html/i.test(contentType || '') || /cloudflare|just a moment|attention required/i.test(String(body || '').slice(0, 3000));
  }
  return false;
}
