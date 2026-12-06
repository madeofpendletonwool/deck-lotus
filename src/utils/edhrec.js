/**
 * EDHREC's JSON pages, without the network: page slugs for commanders, and reading commander
 * pages, average decks and the top commanders list into plain lists.
 *
 * See src/services/edhrecService.js for the endpoints and the shape of the data.
 */

/** EDHREC's slug for a card name: "Kinnan, Bonder Prodigy" → "kinnan-bonder-prodigy". */
export function slugify(name) {
  return String(name || '')
    .split(/\s*\/\/\s*/)[0] // A double-faced commander goes by its front face
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/['’"]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * The slug for a commander page. Partners share one page, their slugs joined in alphabetical
 * order: "kraum-ludevics-opus-tymna-the-weaver".
 */
export function commanderSlug(names) {
  const list = (Array.isArray(names) ? names : [names]).map(slugify).filter(Boolean);
  return [...new Set(list)].sort().join('-');
}

/** A commander or average-deck page named in an EDHREC link, or null. */
export function parseEdhrecUrl(text) {
  const m = String(text || '').trim().match(/^(?:https?:\/\/)?(?:www\.|json\.)?edhrec\.com\/(?:pages\/)?(commanders|average-decks)\/([a-z0-9-]+)(?:\/[a-z0-9-]+)*(?:\.json)?\/?(?:[?#].*)?$/i);
  if (!m) return null;
  return { kind: m[1].toLowerCase() === 'commanders' ? 'commander' : 'average', slug: m[2].toLowerCase() };
}

const ratio = (a, b) => (b > 0 ? Math.min(1, Math.max(0, a / b)) : 0);

/**
 * A commander page's recommendations: one entry per card,
 * { name, synergy, inclusion (0..1), decks, list } where `list` is the section it came from.
 * A card listed in several sections keeps the first; "New Cards" is read last since its counts
 * are the thinnest.
 */
export function parseCommanderPage(json) {
  const dict = json?.container?.json_dict || {};
  const lists = Array.isArray(dict.cardlists) ? dict.cardlists : [];
  const ordered = [...lists.filter((l) => l.tag !== 'newcards'), ...lists.filter((l) => l.tag === 'newcards')];
  const byName = new Map();
  for (const list of ordered) {
    for (const view of list.cardviews || []) {
      if (!view?.name || byName.has(view.name)) continue;
      byName.set(view.name, {
        name: view.name,
        synergy: Number(view.synergy) || 0,
        inclusion: ratio(Number(view.num_decks) || 0, Number(view.potential_decks) || 0),
        decks: Number(view.num_decks) || 0,
        list: list.header || list.tag || '',
      });
    }
  }
  const card = dict.card || {};
  return {
    commander: card.name || null,
    colorIdentity: Array.isArray(card.color_identity) ? card.color_identity : [],
    decks: Number(card.num_decks) || 0,
    cards: [...byName.values()],
  };
}

/**
 * An average deck: { commanders: [name], entries: [{ name, quantity, isCommander }] }.
 * `deck.cards` groups the list by card type; `commander_v2` names the commanders with counts.
 */
export function parseAverageDeck(json) {
  const deck = json?.deck || {};
  const commanders = (Array.isArray(deck.commander_v2) ? deck.commander_v2.map((c) => c[0]) : deck.commander || []).filter(Boolean);
  const entries = commanders.map((name) => ({ name, quantity: 1, isCommander: true }));
  const groups = deck.cards && typeof deck.cards === 'object' ? Object.values(deck.cards) : [];
  for (const group of groups) {
    for (const item of group || []) {
      const [name, qty] = Array.isArray(item) ? item : [item?.name, item?.quantity];
      if (!name) continue;
      entries.push({ name, quantity: Math.max(1, Number(qty) || 1), isCommander: false });
    }
  }
  return { commanders, entries };
}

/** The top commanders list: [{ name, slug, decks, rank }]. */
export function parseTopCommanders(json) {
  const lists = json?.container?.json_dict?.cardlists || [];
  const out = [];
  for (const list of lists) {
    for (const v of list.cardviews || []) {
      if (!v?.name) continue;
      const slug = v.sanitized || v.slug || String(v.url || '').split('/').pop() || slugify(v.name);
      out.push({ name: v.name, slug, decks: Number(v.num_decks) || 0, rank: Number(v.rank) || out.length + 1 });
    }
  }
  return out;
}

/** EDHREC's site page for a commander. */
export function commanderUrl(slug) {
  return `https://edhrec.com/commanders/${slug}`;
}

/** EDHREC's site page for a card. */
export function cardUrl(slug) {
  return `https://edhrec.com/cards/${slug}`;
}

/**
 * A card page (/pages/cards/<slug>.json): who plays it and what it's played with.
 * { name, decks, potentialDecks, inclusion, salt, similar: [name], commanders: [{ name, decks, inclusion }],
 *   playedWith: [{ name, lift, decks, inclusion, list }] }. playedWith is every card from the page's
 * card lists (Top Cards, High Lift Cards, then one per type), first listing kept, sorted by lift
 * (how much likelier the two are to share a deck than chance), then by decks.
 */
export function parseCardPage(json) {
  const dict = json?.container?.json_dict || {};
  const card = dict.card || {};
  const lists = Array.isArray(dict.cardlists) ? dict.cardlists : [];
  const commanders = [];
  const byName = new Map();
  for (const list of lists) {
    const tag = String(list.tag || '');
    for (const v of list.cardviews || []) {
      if (!v?.name) continue;
      if (/commanders$/.test(tag)) {
        if (!commanders.some((c) => c.name === v.name)) commanders.push({ name: v.name, decks: Number(v.num_decks) || 0, inclusion: ratio(Number(v.num_decks) || 0, Number(v.potential_decks) || 0) });
        continue;
      }
      if (tag === 'newcards' || byName.has(v.name)) continue;
      byName.set(v.name, {
        name: v.name,
        lift: Number(v.lift) || 0,
        decks: Number(v.num_decks) || 0,
        inclusion: ratio(Number(v.num_decks) || 0, Number(v.potential_decks) || 0),
        list: list.header || tag,
      });
    }
  }
  return {
    name: card.name || null,
    decks: Number(card.num_decks) || 0,
    potentialDecks: Number(card.potential_decks) || 0,
    inclusion: ratio(Number(card.num_decks) || 0, Number(card.potential_decks) || 0),
    salt: Number(card.salt) || null,
    similar: Array.isArray(json?.similar) ? json.similar.filter((s) => typeof s === 'string') : [],
    commanders,
    playedWith: [...byName.values()].sort((a, b) => b.lift - a.lift || b.decks - a.decks),
  };
}
