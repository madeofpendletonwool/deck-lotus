/**
 * Commander Brackets: a whole-deck bracket estimate, with every reason behind it.
 *
 * Pure: the server (src/services/bracketService.js) gathers the deck's cards, the combos in it and
 * the card tags (Game Changers, mass land denial, extra turns, tutors), and this works out the
 * bracket. The browser uses the labels and helpers too.
 *
 * The rules, from Wizards of the Coast (checked 2026-12-06):
 *   - Introducing Commander Brackets (Feb 2025), the per-bracket restrictions:
 *     https://magic.wizards.com/en/news/announcements/introducing-commander-brackets-beta
 *       Bracket 1 Exhibition: no Game Changers; no intentional two-card infinite combos, mass land
 *         denial or extra-turn cards.
 *       Bracket 2 Core: no Game Changers; no intentional two-card infinite combos or mass land
 *         denial; extra-turn cards only in low quantities, not chained in succession or looped.
 *       Bracket 3 Upgraded: up to three Game Changers; no intentional early-game two-card infinite
 *         combos; no mass land denial; extra turns as in Bracket 2.
 *       Brackets 4 Optimized and 5 cEDH: no restrictions beyond the banned list.
 *     Mass land denial there: cards that "destroy, exile, and bounce other lands, keep lands
 *     tapped, or change what mana is produced by four or more lands per player".
 *   - Update, April 22 2025 (no mass land denial "through Upgraded", no infinite combos at 2):
 *     https://magic.wizards.com/en/news/announcements/commander-brackets-beta-update-april-22-2025
 *   - Update, October 21 2025: tutor restrictions removed from the brackets entirely; each
 *     bracket gets a turn expectation (1: at least nine turns, 2: eight, 3: six, 4: four,
 *     5: any turn) that replaces the vague "early game"; ten cards left the Game Changers list:
 *     https://magic.wizards.com/en/news/announcements/commander-brackets-beta-update-october-21-2025
 *   - Update, February 9 2026: Farewell and Biorhythm became Game Changers; bracket changes paused:
 *     https://magic.wizards.com/en/news/announcements/commander-brackets-beta-update-february-9-2026
 *   - Game Changer limits (Brackets 1-2 none, 3 up to three, 4-5 unlimited):
 *     https://magic.wizards.com/en/formats/commander
 *
 * What the brackets can't see is intent ("intentional" combos, Bracket 1's theme over power, and
 * whether a list is built for the cEDH metagame), so the estimate never says 1 or 5 on its own:
 * it starts at 2 and only rules push it up. People pick 1 or 5 by hand.
 */

export const RULES_VERSION = '2026-02-09';
// Bump when the estimate's logic changes, so stored estimates are worked out again
export const ESTIMATE_VERSION = 1;

export const BRACKETS = [
  { n: 1, name: 'Exhibition', turns: 'Games are expected to last at least nine turns.' },
  { n: 2, name: 'Core', turns: 'Games are expected to last at least eight turns.' },
  { n: 3, name: 'Upgraded', turns: 'Games are expected to last at least six turns.' },
  { n: 4, name: 'Optimized', turns: 'Games are expected to last at least four turns.' },
  { n: 5, name: 'cEDH', turns: 'Games could end on any turn.' },
];

/** "Bracket 3 · Upgraded". */
export function bracketLabel(n, { short = false } = {}) {
  const b = BRACKETS.find((x) => x.n === Number(n));
  if (!b) return '';
  return short ? `${b.n} · ${b.name}` : `Bracket ${b.n} · ${b.name}`;
}

export function bracketName(n) {
  return BRACKETS.find((x) => x.n === Number(n))?.name || '';
}

/** Brackets are a Commander thing: other formats (Brawl, Oathbreaker, PDH, cubes) don't get one. */
export function hasBrackets(format) {
  return format === 'commander';
}

/** A valid hand-picked bracket (1-5), or null. */
export function parseBracket(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 5 ? n : null;
}

/** The bracket to show: the one picked by hand, else the suggestion. */
export function effectiveBracket({ chosen = null, suggested = null } = {}) {
  return parseBracket(chosen) ?? parseBracket(suggested);
}

/**
 * Commander Spellbook's tags, as its backend maps them to brackets (Variant.bracket in
 * spellbook/models/variant.py): R 4, S and P 3, O and C 2, E 1. B means a banned card.
 */
export const SPELLBOOK_TAGS = {
  R: { label: 'Ruthless', bracket: 4 },
  S: { label: 'Spicy', bracket: 3 },
  P: { label: 'Powerful', bracket: 3 },
  O: { label: 'Oddball', bracket: 2 },
  C: { label: 'Core', bracket: 2 },
  E: { label: 'Exhibition', bracket: 1 },
  B: { label: 'Banned', bracket: null },
};

/**
 * The Game Changers list as of the February 9 2026 update: 53 cards, the same as Scryfall's
 * `is:gamechanger` on 2026-12-06. Only used when neither the card data (MTGJSON isGameChanger)
 * nor a Scryfall sync has supplied the list.
 */
export const GAME_CHANGERS = [
  'Ad Nauseam', 'Ancient Tomb', 'Aura Shards', 'Biorhythm', "Bolas's Citadel", 'Braids, Cabal Minion',
  'Chrome Mox', 'Coalition Victory', 'Consecrated Sphinx', 'Crop Rotation', 'Cyclonic Rift', 'Demonic Tutor',
  'Drannith Magistrate', 'Enlightened Tutor', 'Farewell', 'Field of the Dead', 'Fierce Guardianship',
  'Force of Will', "Gaea's Cradle", 'Gamble', 'Gifts Ungiven', 'Glacial Chasm', 'Grand Arbiter Augustin IV',
  'Grim Monolith', 'Humility', 'Imperial Seal', 'Intuition', "Jeska's Will", "Lion's Eye Diamond", 'Mana Vault',
  "Mishra's Workshop", 'Mox Diamond', 'Mystical Tutor', 'Narset, Parter of Veils', 'Natural Order', 'Necropotence',
  'Notion Thief', 'Opposition Agent', 'Orcish Bowmasters', 'Panoptic Mirror', 'Rhystic Study', 'Seedborn Muse',
  "Serra's Sanctum", 'Smothering Tithe', 'Survival of the Fittest', "Teferi's Protection",
  "Tergrid, God of Fright // Tergrid's Lantern", "Thassa's Oracle", 'The One Ring', 'The Tabernacle at Pendrell Vale',
  'Underworld Breach', 'Vampiric Tutor', 'Worldly Tutor',
];

/**
 * Mass land denial and extra-turn cards: Scryfall's `otag:mass-land-denial` (106 cards) and
 * `otag:extra-turn` (54) on 2026-12-06, the tags Commander Spellbook's estimator reads too. Only
 * used when the server hasn't synced the tags; rules text patterns catch newer cards then.
 */
export const MASS_LAND_DENIAL = [
  'Acid Rain', 'Ajani Vengeant', 'Apocalypse', 'Armageddon', 'Avalanche', 'Back to Basics', 'Balancing Act',
  'Bearer of the Heavens', 'Bend or Break', 'Blood Moon', 'Boil', 'Boiling Seas', 'Boom // Bust', 'Break the Ice',
  'Burning Sands', 'Cataclysm', 'Catastrophe', 'Chaos Moon', 'Choke', 'Cleansing', 'Contamination', 'Conversion',
  'Curse of Marit Lage', 'Curse of the Cabal', 'Death Cloud', 'Decree of Annihilation', 'Desolation',
  'Desolation Angel', 'Destructive Flow', 'Devastating Dreams', 'Devastation', 'Dimensional Breach', 'Dovin Baan',
  'Drought', 'Earthlink', 'Epicenter', 'Equipoise', 'Exhaustion', 'Fall of the Thran', 'Flashfires',
  'Gideon, Champion of Justice', 'Gilt-Leaf Archdruid', 'Glaciers', 'Global Ruin', 'Harbinger of the Seas',
  'Hokori, Dust Drinker', 'Illusionary Terrain', 'Impending Disaster', 'Infernal Darkness', 'Jokulhaups',
  'Keldon Firebombers', 'Land Equilibrium', 'Liliana, Dreadhorde General', 'Liliana of the Veil',
  'Magus of the Balance', 'Magus of the Moon', 'Mana Breach', 'Mana Vortex', 'Mist of Stagnation',
  'Myojin of Infinite Rage', 'Naked Singularity', "Nature's Wrath", 'Obliterate', 'Omen of Fire', 'Overburden',
  'Pox Plague', 'Price of Glory', 'Quicksilver Fountain', 'Raiding Party', 'Ravages of War', "Razia's Purification",
  'Razing Snidd', 'Reality Twist', 'Realm Razer', 'Restore Balance', 'Rising Waters', 'Ritual of Subdual',
  'Ruination', 'Rumbling Crescendo', 'Shivan Harvest', 'Soulscour', 'Spelltithe Enforcer', 'Stasis', 'Static Orb',
  'Stench of Evil', 'Stoneshaker Shaman', 'Storm Cauldron', 'Sunder', 'Tainted Aether', 'Tectonic Break',
  'Temporal Distortion', "Thieves' Auction", 'Thoughts of Ruin', "Tsabo's Web", 'Tsunami', 'Volcanic Awakening',
  'Wake of Destruction', 'Whims of the Fates', 'Wildfire', 'Winter Moon', 'Winter Orb', "Winter's Night",
  'Worldfire', 'Worldpurge', 'Worldslayer', 'Zhao, the Moon Slayer',
];

export const EXTRA_TURNS = [
  "Alchemist's Gambit", "Alrund's Epiphany", 'Beacon of Tomorrows', 'Capture of Jingzhou', 'Chance for Glory',
  'Emrakul, the Promised End', 'Eon Frolicker', 'Expropriate', 'Final Fortune', "Gonti's Aether Heart",
  'H.M.S. Bounty, Unlikely Timeship', 'Ichormoon Gauntlet', 'Kang the Conqueror', "Karn's Temporal Sundering",
  'Last Chance', 'Lighthouse Chronologist', 'Lost Isle Calling', "Magistrate's Scepter", 'Magosi, the Waterveil',
  'Medomai the Ageless', 'Mu Yanling', 'Nexus of Fate', 'Notorious Throng', 'Part the Waterveil', 'Perch Protection',
  'Plea for Power', 'Ral Zarek', 'Regenerations Restored', 'Rise of the Eldrazi', 'Sage of Hours',
  'Savor the Moment', 'Search the City', 'Second Chance', 'Seedtime', 'Stitch in Time', 'Teferi, Master of Time',
  'Teferi, Timebender', 'Temporal Extortion', 'Temporal Manipulation', 'Temporal Mastery', 'Temporal Trespass',
  'The Legend of Kuruk // Avatar Kuruk', 'Time Sieve', 'Timesifter', 'Timestream Navigator', 'Time Stretch',
  'Time Warp', 'Twice Upon a Time // Unlikely Meeting', "Ugin's Nexus",
  'Ultimecia, Time Sorceress // Ultimecia, Omnipotent', 'Walk the Aeons', 'Wanderwine Prophets', "Warrior's Oath",
  'Wormfang Manta',
];

/**
 * Fast mana: cards that make more mana than they cost, or mana at no card cost, in the first turns.
 * Not a bracket rule by itself; Wizards' Bracket 4 text names it ("Game Changers that are likely to
 * be fast mana"), and it makes combos come together early. Sol Ring is in nearly every deck,
 * precons included, so it isn't counted.
 */
export const FAST_MANA = [
  'Mana Crypt', 'Mana Vault', 'Grim Monolith', 'Chrome Mox', 'Mox Diamond', 'Mox Opal', 'Mox Amber', 'Mox Tantalite',
  "Lion's Eye Diamond", 'Lotus Petal', 'Jeweled Lotus', 'Dark Ritual', 'Cabal Ritual', 'Rite of Flame',
  'Desperate Ritual', 'Pyretic Ritual', 'Seething Song', 'Culling the Weak', 'Simian Spirit Guide',
  'Elvish Spirit Guide', 'Ancient Tomb', 'City of Traitors', 'Gemstone Caverns', "Mishra's Workshop",
  'Springleaf Drum', 'Mox of Opalescence', 'Sol Talisman', 'Paradise Mantle', 'Wild Cantor', 'Spark Ritual',
  "Gaea's Cradle", 'Elves of Deep Shadow', 'Strike It Rich', 'Rain of Filth', 'Mana Geyser', 'Bubbling Muck',
];

/** The key a card name is compared on (same idea as src/utils/spellbook.js nameKey). */
export function cardKey(name) {
  return String(name || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/\s*\/\/?\s*/g, ' // ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The front face's key, so "Tergrid, God of Fright" matches "Tergrid, God of Fright // Tergrid's Lantern". */
export function frontCardKey(name) {
  return cardKey(String(name || '').split(/\s*\/\/?\s*/)[0]);
}

/** A Set of keys for names, with front faces too. */
export function keySet(names) {
  const out = new Set();
  for (const n of names || []) {
    out.add(cardKey(n));
    out.add(frontCardKey(n));
  }
  return out;
}

const has = (set, name) => !!set && (set.has(cardKey(name)) || set.has(frontCardKey(name)));

// Rules text fallbacks, used for a card only when the Scryfall tags aren't there
const EXTRA_TURN_TEXT = /\btakes? an extra turn after this one\b|\btake (?:an|that many|two) extra turns?\b/i;
const MLD_TEXT = /\b(?:destroy|exile|return) all (?:other )?lands\b|\beach player sacrifices (?:all|half|x|a number of) lands\b|\bdestroy all (?:artifacts, creatures, and )?lands\b|\bdestroy each land\b|\blands don't untap\b|\bnonbasic lands are (?:mountains|islands|swamps|forests|plains)\b|\blands? (?:tapped for mana )?(?:doesn't|don't) untap\b/i;
const TUTOR_TEXT = /\bsearch (?:your|their) library for (?:a|an|up to (?:one|two|three)|any number of|x)\b(?![^.]*\bbasic land\b)(?![^.]*\bland cards?\b)(?![^.]*\b(?:plains|island|swamp|mountain|forest)\b)/i;

/**
 * What a card counts as for the brackets. `tags` holds Sets of card keys from the tag sources
 * (gameChanger, massLandDenial, extraTurn, tutor); a missing Set means "no list, read the text".
 */
export function classifyCard(card, tags = {}) {
  const name = card.name || '';
  const text = String(card.oracle_text || '');
  const cmc = Number(card.cmc) || 0;
  const typeLine = String(card.type_line || '');
  const gameChanger = tags.gameChanger ? has(tags.gameChanger, name) : has(GAME_CHANGER_KEYS, name);
  const massLandDenial = tags.massLandDenial
    ? has(tags.massLandDenial, name)
    : has(MLD_KEYS, name) || MLD_TEXT.test(text);
  const extraTurn = tags.extraTurn ? has(tags.extraTurn, name) : has(EXTRA_TURN_KEYS, name) || EXTRA_TURN_TEXT.test(text);
  // Spellbook's definition: tutors costing three or less, not land tutors
  const tutor = tags.tutor
    ? has(tags.tutor, name)
    : cmc <= 3 && !/\bLand\b/.test(typeLine.split('//')[0]) && TUTOR_TEXT.test(text);
  const fastMana = has(FAST_MANA_KEYS, name);
  return { gameChanger, massLandDenial, extraTurn, tutor, fastMana, banned: bannedInCommander(card.legalities) };
}

/** Is a card banned in Commander, from its legalities (JSON text or an object)? */
export function bannedInCommander(legalities) {
  let l = legalities;
  if (typeof l === 'string') {
    try {
      l = JSON.parse(l);
    } catch {
      return false;
    }
  }
  return String(l?.commander || '').toLowerCase() === 'banned';
}

const GAME_CHANGER_KEYS = keySet(GAME_CHANGERS);
const MLD_KEYS = keySet(MASS_LAND_DENIAL);
const EXTRA_TURN_KEYS = keySet(EXTRA_TURNS);
const FAST_MANA_KEYS = keySet(FAST_MANA);

const INFINITE = /\binfinite\b|\bwin the game\b|\blose(?:s)? the game\b|\beach opponent loses\b/i;
const TURNS = /\bextra turn|\binfinite turns\b/i;

/**
 * One combo as the estimate reads it. Input: { id, cards: [names], templates: [names], produces:
 * [text], tag (Spellbook's bracket tag for the variant), commanderPieces (how many of its cards are
 * the deck's commanders), remote: { definitelyTwoCard, speed, relevant, borderlineRelevant,
 * extraTurn } when Commander Spellbook classified it for this deck }.
 */
export function classifyCombo(combo) {
  const pieces = (combo.cards || []).length + (combo.templates || []).length;
  const produces = (combo.produces || []).join(' · ');
  const remote = combo.remote || null;
  // The commander is always there, so like Spellbook a commander piece doesn't count toward "two cards"
  const twoCard = pieces - (Number(combo.commanderPieces) || 0) <= 2 || !!remote?.definitelyTwoCard;
  const infinite = INFINITE.test(produces) || !!(remote && (remote.relevant || remote.borderlineRelevant));
  // Early: what Spellbook calls Ruthless. For this deck, its classifier says definitely two cards
  // (no setup like counters to build up first) and speed 4+ (four mana or less to go off); without
  // that, the variant's own tag R says the same about the combo on its own.
  const early = remote ? remote.speed >= 4 && !!remote.definitelyTwoCard : combo.tag === 'R';
  const extraTurns = (remote && remote.extraTurn) || TURNS.test(produces);
  return { twoCard, infinite, early, extraTurns, pieces };
}

const list = (names, max = 8) => {
  const shown = names.slice(0, max).join(', ');
  return names.length > max ? `${shown} and ${names.length - max} more` : shown;
};
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The estimate.
 *
 * @param cards   [{ name, quantity, is_commander, oracle_text, type_line, cmc, is_game_changer? }]
 *                the main deck and commanders (no sideboard or maybeboard)
 * @param combos  [{ id, cards, templates, produces, tag, remote? }] combos the deck has every card of
 * @param tags    card tag Sets, see classifyCard
 * @param remote  { tag, cards: { gameChanger, massLandDenial, extraTurn, banned } (Sets of keys) } from
 *                Commander Spellbook's estimate, or null; its flags add to the local ones
 * @returns { suggested, reasons, notes, moveUp, moveDown, counts, cedhHint, spellbook }
 */
export function estimateBracket({ cards = [], combos = [], tags = {}, remote = null } = {}) {
  const found = { gameChanger: [], massLandDenial: [], extraTurn: [], tutor: [], fastMana: [], banned: [] };
  const seen = new Set();
  for (const card of cards) {
    const key = cardKey(card.name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const c = classifyCard(card, tags);
    for (const flag of ['gameChanger', 'massLandDenial', 'extraTurn', 'banned']) {
      if (remote?.cards?.[flag] && has(remote.cards[flag], card.name)) c[flag] = true;
    }
    for (const k of Object.keys(found)) if (c[k]) found[k].push(card.name);
  }
  for (const k of Object.keys(found)) found[k].sort((a, b) => a.localeCompare(b));

  const classified = combos.map((combo) => ({ combo, ...classifyCombo(combo) }));
  const twoCard = classified.filter((c) => c.twoCard && c.infinite);
  const early = twoCard.filter((c) => c.early);
  const late = twoCard.filter((c) => !c.early);
  const turnCombos = classified.filter((c) => c.extraTurns);

  const reasons = []; // { id, bracket, title, detail, cards, combos? }
  const notes = []; // Counted but not a bracket rule
  const gc = found.gameChanger.length;
  if (gc) {
    reasons.push({
      id: 'game-changers',
      bracket: gc > 3 ? 4 : 3,
      title: `${plural(gc, 'Game Changer')}: ${list(found.gameChanger)}`,
      detail: gc > 3
        ? 'Bracket 3 allows up to three Game Changers; more than that is Bracket 4.'
        : 'Brackets 1 and 2 allow no Game Changers; Bracket 3 allows up to three.',
      cards: found.gameChanger,
    });
  }
  if (found.massLandDenial.length) {
    reasons.push({
      id: 'mass-land-denial',
      bracket: 4,
      title: `Mass land denial: ${list(found.massLandDenial)}`,
      detail: 'No mass land denial through Bracket 3.',
      cards: found.massLandDenial,
    });
  }
  const turns = found.extraTurn.length;
  const chains = turns >= 3 || turnCombos.length > 0;
  if (turns || turnCombos.length) {
    const comboText = turnCombos.length
      ? ` Combos that take turns over and over: ${turnCombos.map((c) => c.combo.cards.join(' + ')).join('; ')}.`
      : '';
    reasons.push({
      id: 'extra-turns',
      bracket: chains ? 4 : 2,
      title: turns
        ? `${plural(turns, 'extra-turn card')}${chains ? ', enough to chain' : ''}: ${list(found.extraTurn)}`
        : 'Extra turns from a combo',
      detail: (chains
        ? 'Brackets 2 and 3 allow extra turns only in low quantities, not chained in succession or looped.'
        : 'Bracket 1 has no extra-turn cards; Brackets 2 and 3 allow a few, as long as they aren’t chained.') + comboText,
      cards: found.extraTurn,
      combos: turnCombos.map((c) => comboRef(c.combo)),
    });
  }

  // Tutors and fast mana aren't bracket rules any more, but a pile of both makes even a slow
  // two-card combo come up early, which is what "no early-game combos" is about
  const tutors = found.tutor.length;
  const fast = found.fastMana.length;
  const consistent = tutors >= 5 && fast >= 3;
  const promoted = consistent ? late : [];
  const earlyAll = [...early, ...promoted];
  const lateAll = late.filter((c) => !promoted.includes(c));
  if (earlyAll.length) {
    reasons.push({
      id: 'early-combos',
      bracket: 4,
      title: earlyAll.length === 1
        ? `Early 2-card combo: ${earlyAll[0].combo.cards.join(' + ')}`
        : `${earlyAll.length} early 2-card combos: ${earlyAll.slice(0, 4).map((c) => c.combo.cards.join(' + ')).join('; ')}${earlyAll.length > 4 ? '; …' : ''}`,
      detail: (early.length
        ? 'Cheap enough to win in the first few turns. Bracket 3 has no intentional early-game two-card infinite combos (it expects at least six turns).'
        : '') + (promoted.length
        ? `${early.length ? ' ' : ''}With ${plural(tutors, 'tutor')} and ${fast} fast mana the pieces show up early, so ${promoted.length === 1 ? 'this combo counts' : 'these combos count'} as early-game.`
        : ''),
      cards: [...new Set(earlyAll.flatMap((c) => c.combo.cards))],
      combos: earlyAll.map((c) => comboRef(c.combo)),
    });
  }
  if (lateAll.length) {
    reasons.push({
      id: 'two-card-combos',
      bracket: 3,
      title: lateAll.length === 1
        ? `2-card combo: ${lateAll[0].combo.cards.join(' + ')}`
        : `${lateAll.length} 2-card combos: ${lateAll.slice(0, 4).map((c) => c.combo.cards.join(' + ')).join('; ')}${lateAll.length > 4 ? '; …' : ''}`,
      detail: 'Brackets 1 and 2 have no intentional two-card infinite combos. Late-game ones are fine in Bracket 3. If one is there by accident, you can set the bracket by hand.',
      cards: [...new Set(lateAll.flatMap((c) => c.combo.cards))],
      combos: lateAll.map((c) => comboRef(c.combo)),
    });
  }
  if (tutors) {
    notes.push({
      id: 'tutors',
      title: `${plural(tutors, 'tutor')}: ${list(found.tutor)}`,
      detail: 'Wizards dropped tutor limits from the brackets in October 2025. They still make games play out the same way, so mention them in the pregame talk.',
      cards: found.tutor,
    });
  }
  if (fast) {
    notes.push({
      id: 'fast-mana',
      title: `${fast} fast mana: ${list(found.fastMana)}`,
      detail: 'Not a bracket rule by itself, but it speeds everything up; Bracket 4 is where it’s expected.',
      cards: found.fastMana,
    });
  }
  if (found.banned.length) {
    notes.push({
      id: 'banned',
      title: `Banned in Commander: ${list(found.banned)}`,
      detail: 'Not part of the bracket estimate. Bracket 1 is the place for stretching card legality, by agreement with the table.',
      cards: found.banned,
    });
  }
  const bigCombos = classified.filter((c) => c.infinite && !c.twoCard);
  if (bigCombos.length) {
    notes.push({
      id: 'bigger-combos',
      title: `${plural(bigCombos.length, 'combo')} of three or more cards`,
      detail: 'The brackets only restrict two-card combos.',
      cards: [],
      combos: bigCombos.slice(0, 10).map((c) => comboRef(c.combo)),
    });
  }

  reasons.sort((a, b) => b.bracket - a.bracket);
  const suggested = Math.max(2, ...reasons.map((r) => r.bracket));

  const counts = {
    gameChangers: gc,
    massLandDenial: found.massLandDenial.length,
    extraTurns: turns,
    twoCardCombos: twoCard.length,
    earlyCombos: earlyAll.length,
    tutors,
    fastMana: fast,
    combos: combos.length,
  };
  const cedhHint = suggested === 4 && earlyAll.length > 0 && tutors >= 5 && fast >= 5;
  const spellbook = remote?.tag ? { tag: remote.tag, ...SPELLBOOK_TAGS[remote.tag] } : null;
  return {
    suggested,
    reasons,
    notes,
    moveDown: moveDown(suggested, reasons),
    moveUp: moveUp(suggested, counts),
    counts,
    cedhHint,
    spellbook,
  };
}

function comboRef(combo) {
  return { id: combo.id, cards: combo.cards, templates: combo.templates || [], produces: (combo.produces || []).slice(0, 3) };
}

/** What would take the deck down a bracket: every reason that holds it where it is. */
export function moveDown(suggested, reasons) {
  if (suggested <= 2) {
    const turns = reasons.find((r) => r.id === 'extra-turns');
    return [
      turns ? `Cut the extra-turn cards (${list(turns.cards)}) for Bracket 1.` : null,
      'Bracket 1 (Exhibition) is about theme over power. Pick it by hand if that’s what this deck is for.',
    ].filter(Boolean);
  }
  const out = [];
  for (const r of reasons.filter((x) => x.bracket >= suggested)) {
    if (r.id === 'game-changers') {
      const keep = suggested === 4 ? 3 : 0;
      const cut = r.cards.length - keep;
      out.push(keep ? `Cut ${cut} Game Changer${cut === 1 ? '' : 's'} to get down to three.` : `Cut the Game Changer${cut === 1 ? '' : 's'}: ${list(r.cards)}.`);
    } else if (r.id === 'mass-land-denial') {
      out.push(`Cut the mass land denial: ${list(r.cards)}.`);
    } else if (r.id === 'extra-turns') {
      out.push(r.cards.length >= 3 ? `Keep extra-turn cards to two or fewer (now ${r.cards.length}) and drop any loops.` : 'Drop the combo that takes turns over and over.');
    } else if (r.id === 'early-combos') {
      out.push(`Break up the early combo${r.combos.length === 1 ? '' : 's'} (${r.combos.slice(0, 3).map((c) => c.cards.join(' + ')).join('; ')}), or cut tutors and fast mana so ${r.combos.length === 1 ? 'it' : 'they'} come${r.combos.length === 1 ? 's' : ''} up late.`);
    } else if (r.id === 'two-card-combos') {
      out.push(`Break up the 2-card combo${r.combos.length === 1 ? '' : 's'}: ${r.combos.slice(0, 3).map((c) => c.cards.join(' + ')).join('; ')}.`);
    }
  }
  return out;
}

/** What would push the deck up a bracket. */
export function moveUp(suggested, counts) {
  if (suggested >= 4) return ['Bracket 5 is cEDH: a list built for the cEDH metagame. Pick it by hand if that’s this deck.'];
  if (suggested === 3) {
    const out = [];
    out.push(counts.gameChangers ? `A ${ordinal(4)} Game Changer (it has ${counts.gameChangers}).` : 'Four or more Game Changers.');
    out.push('Any mass land denial.');
    out.push(counts.extraTurns ? `A ${ordinal(Math.max(3, counts.extraTurns + 1))} extra-turn card, or a way to loop them.` : 'Three or more extra-turn cards, or a way to loop them.');
    out.push(counts.twoCardCombos ? 'Making a 2-card combo cheap enough to win early, or adding tutors and fast mana to find it early.' : 'An early-game 2-card infinite combo.');
    return out;
  }
  return [
    'Any Game Changer.',
    'A 2-card infinite combo.',
    'Mass land denial, chained extra turns, an early 2-card combo, or four Game Changers would go straight to Bracket 4.',
  ];
}

function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

/**
 * A short, stable fingerprint of a string (FNV-1a, hex). Used to notice that a deck or the data
 * behind an estimate changed; not for anything secret.
 */
export function fingerprint(text) {
  let h = 0x811c9dc5;
  const s = String(text);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/** The fingerprint of a deck's list as far as the brackets care: names, copies, commanders. */
export function deckFingerprint(cards) {
  const lines = cards
    .map((c) => `${cardKey(c.name)}|${Number(c.quantity) || 1}|${c.is_commander ? 1 : 0}`)
    .sort();
  return fingerprint(lines.join('\n'));
}

/** Sorting decks by bracket: decks without one go last either way. */
export function compareBrackets(a, b, dir = 'desc') {
  const x = effectiveBracket(a || {});
  const y = effectiveBracket(b || {});
  if (x == null && y == null) return 0;
  if (x == null) return 1;
  if (y == null) return -1;
  return dir === 'asc' ? x - y : y - x;
}
