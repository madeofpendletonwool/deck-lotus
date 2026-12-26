/**
 * Decks in the shape Phase reads (its FeedDeck / Feed types, client/src/types/feed.ts). Used by
 * the deck feed and by the simulation runner, whose command line tools read the same files.
 */

/** Phase indexes cards by face, so "Fire // Ice" and "Delver of Secrets // ..." go by the front. */
export const phaseCardName = (name) => String(name ?? '').split(' // ')[0].trim();

// Deck Lotus format ids and Phase's names for the same formats. Phase's Brawl is the 60-card
// Standard one. Formats it doesn't have (Penny Dreadful, Canadian Highlander...) aren't here, nor
// is Oathbreaker: a feed has no way to say which card is the signature spell.
const PHASE_FORMATS = {
  standard: 'standard',
  pioneer: 'pioneer',
  modern: 'modern',
  premodern: 'premodern',
  legacy: 'legacy',
  vintage: 'vintage',
  pauper: 'pauper',
  timeless: 'timeless',
  historic: 'historic',
  commander: 'commander',
  duel: 'duelcommander',
  paupercommander: 'paupercommander',
  brawl: 'historicbrawl',
  standardbrawl: 'brawl',
};

/** What Phase calls a Deck Lotus format, or null when it has no such format. */
export const phaseFormat = (format) => (Object.hasOwn(PHASE_FORMATS, format ?? '') ? PHASE_FORMATS[format] : null);

const list = (value) => {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return [];
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed;
  } catch { /* not JSON: "W,U" or "WU" */ }
  return value.split('');
};

/** The WUBRG letters found in a color list, JSON array or string, in WUBRG order. */
const wubrg = (values) => {
  const seen = new Set(values.flatMap(list).map((c) => String(c).trim().toUpperCase()));
  return [...'WUBRG'].filter((c) => seen.has(c));
};

function entries(cards) {
  const counts = new Map();
  for (const card of cards) {
    const name = phaseCardName(card.name);
    const count = Number(card.quantity) || 0;
    if (name && count > 0) counts.set(name, (counts.get(name) || 0) + count);
  }
  return [...counts].map(([name, count]) => ({ count, name }));
}

/**
 * Deck names Phase can tell apart, by deck id. It files decks under their names, so a second "Burn"
 * becomes "Burn (2)": pass decks oldest first and names don't move when decks are added. It also
 * takes a card in the main deck for the commander when the deck is called the same and has none, so
 * a 60-card "Delver of Secrets" becomes "Delver of Secrets deck".
 */
export function phaseDeckNames(decks) {
  const names = new Map();
  const taken = new Set(decks.map((d) => String(d.name)));
  const used = new Set();
  for (const deck of decks) {
    const { name: base, main, commander } = toPhaseDeck(deck);
    let name = base;
    if (!commander && main.some((c) => c.name === base)) name = `${base} deck`;
    // A made-up name steps around the names other decks were given by hand
    const wanted = name;
    for (let n = 2; used.has(name) || (name !== base && taken.has(name)); n++) name = `${wanted} (${n})`;
    used.add(name);
    names.set(deck.id, name);
  }
  return names;
}

/**
 * One deck with its cards (deckService.getDeckById) as a Phase feed deck. The maybeboard is left
 * out. Commanders are listed only under `commander`, as plain names, which every Phase reader takes.
 */
export function toPhaseDeck(deck) {
  const cards = deck.cards || [];
  const board = (c) => c.board_type || (c.is_sideboard ? 'sideboard' : 'mainboard');
  const main = cards.filter((c) => board(c) === 'mainboard');
  const commanders = main.filter((c) => c.is_commander);
  const commander = [...new Set(commanders.map((c) => phaseCardName(c.name)))];
  const out = {
    name: String(deck.name || 'Untitled deck'),
    colors: wubrg((commanders.length ? commanders : main).map((c) => c.color_identity)),
    main: entries(main.filter((c) => !c.is_commander)),
    sideboard: entries(cards.filter((c) => board(c) === 'sideboard')),
  };
  if (commander.length) out.commander = commander;
  return out;
}

/** A whole feed. `updated` is an ISO time; `version` must be a number and rises with it. */
export function toPhaseFeed({ id, name, description, format, updated, decks }) {
  const when = new Date(updated ?? Date.now());
  return {
    id,
    name,
    ...(description ? { description } : {}),
    icon: 'D',
    ...(format ? { format } : {}),
    version: Math.floor(when.getTime() / 1000),
    updated: when.toISOString(),
    decks,
  };
}

/** Our id for a format Phase played: the deck's own when it was sent as that, else the one of that name. */
export function fromPhaseFormat(name, deckFormat) {
  const played = String(name || '').toLowerCase();
  if (!played) return deckFormat || null;
  if (phaseFormat(deckFormat) === played) return deckFormat;
  return Object.keys(PHASE_FORMATS).find((id) => PHASE_FORMATS[id] === played) || played;
}

/** A Phase deck as the text its import box reads. */
export function phaseDecklist({ commander, main, sideboard }) {
  const lines = (cards) => cards.map((c) => `${c.count} ${c.name}`);
  return [
    ...(commander?.length ? ['Commander', ...commander.map((name) => `1 ${name}`), ''] : []),
    'Deck', ...lines(main),
    ...(sideboard?.length ? ['', 'Sideboard', ...lines(sideboard)] : []),
  ].join('\n');
}
