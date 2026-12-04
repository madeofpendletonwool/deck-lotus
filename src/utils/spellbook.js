/**
 * Commander Spellbook data, without the network or the database: reading the bulk export a piece
 * at a time, shrinking each variant to what Deck Lotus keeps, and matching a card list against
 * variants (which combos a deck has, and which it is one card away from).
 *
 * See src/services/spellbookService.js for the endpoints and the shape of the data.
 */

const COLOR_ORDER = ['W', 'U', 'B', 'R', 'G'];

/**
 * The key a card name is matched on: lower case, accents gone, punctuation and spacing evened out.
 * "Lim-Dûl's Vault" and "lim-dul's vault" are the same card. Both faces stay in the key, since
 * Spellbook and MTGJSON both name double-faced cards "Front // Back".
 */
export function nameKey(name) {
  return String(name || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/\s*\/\/?\s*/g, ' // ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The front face's key, for lists that name only the front of a double-faced card. */
export function frontKey(name) {
  return nameKey(String(name || '').split(/\s*\/\/?\s*/)[0]);
}

/**
 * Splits Commander Spellbook's variants.json into one variant object at a time, so the 700+ MB
 * file never has to be held in memory. Feed it text with push(); each call returns the variants
 * completed by that text. The file is { "timestamp", "version", "variants": [ {...}, ... ] }; the
 * top-level fields before the list are kept in `header`.
 */
export class VariantSplitter {
  constructor() {
    this.state = 'head'; // 'head' | 'list' | 'done'
    this.head = '';
    this.depth = 0;
    this.inString = false;
    this.escaped = false;
    this.parts = [];
    this.header = {};
  }

  push(text) {
    const out = [];
    let i = 0;
    if (this.state === 'head') {
      this.head += text;
      const m = this.head.match(/"variants"\s*:\s*\[/);
      if (!m) {
        // Keep enough to spot the marker across a chunk boundary; the header is small
        if (this.head.length > 1e6) this.head = this.head.slice(-1000);
        return out;
      }
      const before = this.head.slice(0, m.index);
      for (const [, key, value] of before.matchAll(/"(timestamp|version)"\s*:\s*"([^"]*)"/g)) this.header[key] = value;
      text = this.head.slice(m.index + m[0].length);
      this.head = '';
      this.state = 'list';
    }
    if (this.state === 'done') return out;

    let start = this.depth > 0 ? 0 : -1;
    for (; i < text.length; i++) {
      const c = text[i];
      if (this.inString) {
        if (this.escaped) this.escaped = false;
        else if (c === '\\') this.escaped = true;
        else if (c === '"') this.inString = false;
        continue;
      }
      if (c === '"') {
        this.inString = true;
      } else if (c === '{') {
        if (this.depth === 0) {
          start = i;
          this.parts = [];
        }
        this.depth++;
      } else if (c === '}') {
        this.depth--;
        if (this.depth === 0) {
          this.parts.push(text.slice(start, i + 1));
          out.push(JSON.parse(this.parts.join('')));
          this.parts = [];
          start = -1;
        }
      } else if (c === ']' && this.depth === 0) {
        this.state = 'done';
        break;
      }
    }
    if (this.depth > 0 && start >= 0) this.parts.push(text.slice(start));
    return out;
  }
}

/** Spellbook's "UBR" identity as a list of colors. Colorless is "C" or empty. */
export function identityColors(identity) {
  const set = new Set(String(identity || '').toUpperCase().split(''));
  return COLOR_ORDER.filter((c) => set.has(c));
}

/**
 * The part of a variant Deck Lotus keeps. `details` holds what is only shown, never searched.
 */
export function compactVariant(v) {
  const cards = (v.uses || []).map((u) => ({
    name: u.card?.name || '',
    key: nameKey(u.card?.name),
    quantity: Math.max(1, Number(u.quantity) || 1),
    mustBeCommander: !!u.mustBeCommander,
    zones: u.zoneLocations || [],
    state: [u.battlefieldCardState, u.graveyardCardState, u.exileCardState, u.libraryCardState].filter(Boolean).join(' '),
  })).filter((c) => c.key);
  const legal = Object.entries(v.legalities || {}).filter(([, ok]) => ok).map(([k]) => k);
  const produces = (v.produces || []).map((p) => p.feature?.name).filter(Boolean);
  const price = Number(v.prices?.tcgplayer);
  return {
    id: String(v.id),
    cards,
    card_count: cards.length,
    identity: String(v.identity || 'C'),
    legal,
    bracket: v.bracketTag || null,
    popularity: Number(v.popularity) || 0,
    price: Number.isFinite(price) && price > 0 ? price : null,
    produces,
    details: {
      description: v.description || '',
      easy: v.easyPrerequisites || '',
      notable: v.notablePrerequisites || '',
      mana: v.manaNeeded || '',
      templates: (v.requires || []).map((r) => ({ name: r.template?.name || '', zones: r.zoneLocations || [] })).filter((t) => t.name),
      zones: Object.fromEntries(cards.map((c) => [c.name, { zones: c.zones, state: c.state }])),
      notes: v.notes || '',
    },
  };
}

/**
 * How much of each variant a card list covers.
 *
 * @param rows       [{ variant, card_key, quantity, must_be_commander }] for the variants to check:
 *                   every card of each, not only the ones in the list
 * @param have       Map card key → copies the list has
 * @param commanders Set of card keys that are the list's commanders (for "must be commander" cards)
 * @returns Map variant → { total, matched, missing: [card key] }
 */
export function coverVariants(rows, have, commanders = new Set()) {
  const out = new Map();
  for (const r of rows) {
    let entry = out.get(r.variant);
    if (!entry) {
      entry = { total: 0, matched: 0, missing: [] };
      out.set(r.variant, entry);
    }
    entry.total += 1;
    const enough = (have.get(r.card_key) || 0) >= (Number(r.quantity) || 1);
    const placed = !r.must_be_commander || commanders.has(r.card_key);
    if (enough && placed) entry.matched += 1;
    else entry.missing.push(r.card_key);
  }
  return out;
}

/** Variants a list has every card of, and the ones it is missing exactly one card of. */
export function splitCoverage(coverage) {
  const included = [];
  const almost = [];
  for (const [variant, c] of coverage) {
    if (c.matched === c.total) included.push(variant);
    // Missing one card of a one-card combo isn't "almost": the list has nothing to do with it
    else if (c.total - c.matched === 1 && c.matched > 0) almost.push({ variant, missing: c.missing[0] });
  }
  return { included, almost };
}

/** Does a combo fit inside a color identity? `colors` null means anything goes. */
export function fitsColors(identity, colors) {
  if (!colors) return true;
  const allowed = new Set(colors);
  return identityColors(identity).every((c) => allowed.has(c));
}

/** The colors a combo would add to a deck. */
export function addedColors(identity, colors) {
  const have = new Set(colors || []);
  return identityColors(identity).filter((c) => !have.has(c));
}

// Deck Lotus format legality keys (MTGJSON's) → Spellbook's legality keys
const LEGALITY_KEYS = {
  commander: 'commander',
  oathbreaker: 'oathbreaker',
  brawl: 'brawl',
  standardbrawl: 'standardBrawl',
  paupercommander: 'pauperCommander',
  predh: 'predh',
  legacy: 'legacy',
  vintage: 'vintage',
  modern: 'modern',
  pioneer: 'pioneer',
  standard: 'standard',
  pauper: 'pauper',
  premodern: 'premodern',
  alchemy: 'alchemy',
};

/** Spellbook's legality key for a format's legality key, or null when Spellbook doesn't track it. */
export function spellbookFormat(legality) {
  return LEGALITY_KEYS[legality] || null;
}

/** Spellbook's bracket tags, in the order its site lists them. */
export const BRACKET_TAGS = [
  { id: 'E', label: 'Exhibition' },
  { id: 'C', label: 'Core' },
  { id: 'O', label: 'Oddball' },
  { id: 'P', label: 'Powerful' },
  { id: 'S', label: 'Spicy' },
  { id: 'R', label: 'Ruthless' },
  { id: 'B', label: 'Banned' },
];

/** The link to a variant on Commander Spellbook's site. */
export function variantUrl(id) {
  return `https://commanderspellbook.com/combo/${encodeURIComponent(id)}/`;
}
