/**
 * The print queue's data: reading a pasted list, turning Scryfall cards into queue entries, and
 * expanding the queue into the slots the sheets are made of. Pure, so it is unit tested.
 *
 * A pasted line can be any of:
 *   4 Lightning Bolt           4x Lightning Bolt (2X2) 117 *F*    Lightning Bolt [M10]
 *   Shark                      Chandra, Awakened Inferno Emblem   (tokens and emblems by name)
 *   Expansion // Explosion     Daybreak Ranger                    (split and double-faced cards)
 *   back / 3 back              the Magic card back
 *   set:eld  e:eld  eld        every card in a set (a bare code is tried as a card name first)
 *   search: t:goblin c:r       anything Scryfall search understands
 */

export const CARD_BACK = {
  id: 'card-back',
  kind: 'back',
  name: 'Card back',
  layout: 'normal',
  set: '',
  setName: 'Magic: The Gathering',
  number: '',
  typeLine: 'Card back',
  isBasic: false,
  imageStatus: 'highres_scan',
  faces: [{
    name: 'Card back',
    png: 'https://backs.scryfall.io/png/0/a/0aeebaf5-8c7d-4636-9e82-8c27447861f7.png',
    large: 'https://backs.scryfall.io/large/0/a/0aeebaf5-8c7d-4636-9e82-8c27447861f7.jpg',
    small: 'https://backs.scryfall.io/small/0/a/0aeebaf5-8c7d-4636-9e82-8c27447861f7.jpg',
  }],
};

const SECTION_HEADER = /^(sideboard|commander|deck|companion|maybeboard|maybe|considering|mainboard|main|tokens?)\b\s*:?\s*(\(\d+\))?$/i;

/** Read one pasted line. Returns null for blank lines, comments and section headers. */
export function parsePrintLine(raw) {
  let line = String(raw || '').trim();
  if (!line || line.startsWith('#') || line.startsWith('//') || SECTION_HEADER.test(line)) return null;

  const search = line.match(/^(?:search|q|scryfall)\s*:\s*(.+)$/i);
  if (search) return { kind: 'search', query: search[1].trim(), line };

  const setOnly = line.match(/^(?:set|e|s|edition)\s*:\s*([a-z0-9]{2,6})$/i);
  if (setOnly) return { kind: 'set', code: setOnly[1].toLowerCase(), line };

  let qty = 1;
  let hadQty = false;
  const qtyMatch = line.match(/^(\d+)\s*x?\s+(.+)$/i);
  if (qtyMatch) {
    qty = Math.max(1, Math.min(999, parseInt(qtyMatch[1], 10)));
    line = qtyMatch[2].trim();
    hadQty = true;
  }

  if (/^(card\s*)?back$/i.test(line)) return { kind: 'back', qty, line: raw.trim() };

  // Drop finish markers and Moxfield tags; a proxy is never foil
  line = line.replace(/\*[A-Z]\*/gi, '').replace(/\s#\S+/g, '').trim();

  let name = line;
  let set = null;
  let number = null;
  const mox = line.match(/^(.+?)\s*\(([a-z0-9]{2,6})\)\s*(\S+)?$/i);
  const bracket = line.match(/^(.+?)\s*\[([a-z0-9]{2,6})\]$/i);
  if (mox) {
    name = mox[1].trim();
    set = mox[2].toLowerCase();
    number = mox[3] || null;
  } else if (bracket) {
    name = bracket[1].trim();
    set = bracket[2].toLowerCase();
  }
  // Moxfield and some exports write "Front / Back"
  name = name.replace(/\s+\/\s+/g, ' // ').replace(/\s*\/\/\s*/g, ' // ');

  const maybeSet = !hadQty && !set && /^[a-z0-9]{2,6}$/i.test(name);
  return { kind: 'card', qty, name, set, number, maybeSet, line: String(raw).trim() };
}

/** Read a whole pasted list. */
export function parsePrintList(text) {
  return String(text || '').split(/\r?\n/).map(parsePrintLine).filter(Boolean);
}

/** The Scryfall /cards/collection identifier for a parsed card line. */
export function scryfallIdentifier(entry) {
  if (entry.scryfallId) return { id: entry.scryfallId };
  if (entry.set && entry.number) return { set: entry.set, collector_number: String(entry.number) };
  if (entry.set) return { name: entry.name, set: entry.set };
  return { name: entry.name };
}

const fold = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').trim();

/** Does a card Scryfall returned answer this identifier? The collection endpoint doesn't keep order. */
export function cardMatchesIdentifier(card, ident) {
  if (!card) return false;
  if (ident.id) return card.id === ident.id;
  if (ident.collector_number) {
    return fold(card.set) === fold(ident.set) && fold(card.collector_number) === fold(ident.collector_number);
  }
  if (ident.set && fold(card.set) !== fold(ident.set)) return false;
  const want = fold(ident.name);
  const names = [card.name, ...(card.card_faces || []).map((f) => f.name)].map(fold);
  return names.includes(want) || fold(card.name).startsWith(`${want} // `);
}

/** Pull a Scryfall id out of one of its image URLs. */
export function scryfallIdFromImageUrl(url) {
  const m = String(url || '').match(/\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(?:jpg|png|webp)/i);
  return m ? m[1].toLowerCase() : null;
}

const faceImages = (uris = {}) => ({
  png: uris.png || uris.large || uris.normal || null,
  large: uris.large || uris.normal || uris.png || null,
  normal: uris.normal || uris.large || uris.png || null,
  small: uris.small || uris.normal || uris.large || null,
});

export const isBasicType = (typeLine) => /\bbasic\b/i.test(typeLine || '') && /\bland\b/i.test(typeLine || '');

/**
 * Keep only what printing needs from a Scryfall card. Faces carry their own images when the
 * card is printed on two sides; split, flip and adventure cards are one image.
 */
export function normalizeScryfallCard(card) {
  const printedFaces = (card.card_faces || []).filter((f) => f.image_uris);
  const faces = printedFaces.length > 1
    ? printedFaces.map((f) => ({ name: f.name, ...faceImages(f.image_uris) }))
    : [{ name: card.name, ...faceImages(card.image_uris || card.card_faces?.[0]?.image_uris) }];
  const typeLine = card.type_line || card.card_faces?.map((f) => f.type_line).join(' // ') || '';
  return {
    id: card.id,
    kind: 'card',
    name: card.name,
    oracleId: card.oracle_id || card.card_faces?.[0]?.oracle_id || null,
    layout: card.layout,
    set: card.set,
    setName: card.set_name,
    number: card.collector_number,
    typeLine,
    isBasic: isBasicType(typeLine),
    imageStatus: card.image_status || null,
    printsUri: card.prints_search_uri || null,
    faces,
  };
}

/** The tokens and emblems a card makes, from Scryfall's all_parts. */
export function tokenPartsOf(card) {
  return (card.all_parts || []).filter((part) => part.id !== card.id
    && (part.component === 'token' || /^emblem\b/i.test(part.type_line || '')));
}

let uidCounter = 0;
export const nextUid = () => `q${Date.now().toString(36)}${(uidCounter++).toString(36)}`;

/** Two entries are the same print job when they are the same printing printed the same way. */
export const sameJob = (a, b) => a.card.id === b.card.id && (a.faces || 'both') === (b.faces || 'both');

/** Add entries to a queue, adding copies to an entry that is already there. Returns a new queue. */
export function mergeIntoQueue(queue, entries) {
  const next = queue.map((e) => ({ ...e }));
  for (const entry of entries) {
    const existing = next.find((e) => sameJob(e, entry));
    if (existing) existing.qty += entry.qty;
    else next.push({ uid: entry.uid || nextUid(), faces: 'both', ...entry });
  }
  return next;
}

export const isDoubleSided = (card) => (card?.faces?.length || 0) > 1;

/**
 * Which image of a face to print. PNG is Scryfall's full 745 × 1040 scan; large is a
 * 672 × 936 jpg that downloads faster.
 */
export function imageRef(card, faceIndex, quality) {
  const face = card.faces[faceIndex] || card.faces[0];
  const url = quality === 'large' ? face.large || face.png : face.png || face.large;
  return { key: `${url}`, url, thumb: face.small || face.normal || url, kind: card.kind || 'card', name: face.name, cardName: card.name };
}

/**
 * Expand the queue into slots, one per printed card position. Each slot has a front image and,
 * when printing double-sided, a back image (or null for a blank back).
 *
 *  - Not double-sided: a two-sided card printed with "both" takes two slots, front then back,
 *    so the faces can be cut out and sleeved together.
 *  - Double-sided: the second face goes on the back of the same slot. Single-faced cards get
 *    the chosen back: the Magic card back, a custom image, or nothing.
 *
 * @param {Array} queue entries { card, qty, faces: 'both'|'front'|'back' }
 * @param {object} settings print settings (duplex, backMode, quality, skipBasics)
 * @param {object} [backs] { custom: card } a custom back, when backMode is 'custom'
 */
export function expandSlots(queue, settings, backs = {}) {
  const quality = settings.quality;
  let defaultBack = null;
  if (settings.duplex) {
    if (settings.backMode === 'cardback') defaultBack = imageRef(CARD_BACK, 0, quality);
    else if (settings.backMode === 'custom' && backs.custom) defaultBack = imageRef(backs.custom, 0, quality);
  }

  const slots = [];
  for (const entry of queue) {
    const { card } = entry;
    if (!card || !(entry.qty > 0)) continue;
    if (settings.skipBasics && card.isBasic) continue;
    const twoSided = isDoubleSided(card);
    const mode = twoSided ? entry.faces || 'both' : 'front';
    for (let i = 0; i < entry.qty; i++) {
      if (settings.duplex) {
        if (mode === 'both') slots.push({ front: imageRef(card, 0, quality), back: imageRef(card, 1, quality), entry });
        else slots.push({ front: imageRef(card, mode === 'back' ? 1 : 0, quality), back: defaultBack, entry });
      } else if (mode === 'both') {
        slots.push({ front: imageRef(card, 0, quality), back: null, entry });
        slots.push({ front: imageRef(card, 1, quality), back: null, entry });
      } else {
        slots.push({ front: imageRef(card, mode === 'back' ? 1 : 0, quality), back: null, entry });
      }
    }
  }
  return slots;
}

/** Counts for the summary line. */
export function queueStats(queue, settings) {
  let copies = 0;
  let skipped = 0;
  let lowRes = 0;
  let twoSided = 0;
  for (const entry of queue) {
    if (settings.skipBasics && entry.card.isBasic) {
      skipped += entry.qty;
      continue;
    }
    copies += entry.qty;
    if (entry.card.imageStatus && entry.card.imageStatus !== 'highres_scan') lowRes += entry.qty;
    if (isDoubleSided(entry.card) && (entry.faces || 'both') === 'both') twoSided += entry.qty;
  }
  return { copies, skipped, lowRes, twoSided };
}

/** Lines for the decklist page: "4 Lightning Bolt (2X2) 117". */
export function decklistLines(queue, settings) {
  return queue
    .filter((e) => e.qty > 0 && e.card.kind !== 'back' && !(settings.skipBasics && e.card.isBasic))
    .map((e) => {
      const where = e.card.set ? ` (${e.card.set.toUpperCase()}) ${e.card.number || ''}`.trimEnd() : '';
      return `${e.qty} ${e.card.name}${where}`;
    });
}

/** Queue entries saved to localStorage; custom images are too big and stay in memory only. */
export function serializeQueue(queue) {
  return queue.filter((e) => e.card.kind !== 'custom').map(({ uid, qty, faces, card, source }) => ({ uid, qty, faces, card, source }));
}

export function deserializeQueue(value) {
  if (!Array.isArray(value)) return [];
  return value.filter((e) => e && e.card && Array.isArray(e.card.faces) && e.card.faces.length && e.qty > 0)
    .map((e) => ({ ...e, qty: Math.min(999, Math.floor(e.qty)), faces: ['front', 'back'].includes(e.faces) ? e.faces : 'both' }));
}
