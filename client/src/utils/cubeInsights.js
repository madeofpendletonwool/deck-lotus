/**
 * Cube checks that need no play data: what each card does (roles and answers read from its rules
 * text), how much colored mana each color asks for, archetype support, near-duplicate cards, how
 * the cube has changed over time, and how it compares with another list.
 *
 * Pure, so it can be unit tested. Reading rules text is approximate on purpose: it is a starting
 * point the owner corrects with tags, not a rules engine.
 */
import {
  COLORS,
  COLOR_CATEGORIES,
  GUILDS,
  colorsOf,
  colorKey,
  colorCategoryOf,
  defaultColorCategory,
  frontType,
  isLand,
  tagsOf,
  manaValue,
  tokensMade,
  analyzeCube,
  cubeCards,
} from './cube.js';
import { parseManaCost, recommendedSources, cardFaces } from './manaMath.js';

const qtyOf = (card) => Math.max(0, Number(card.quantity ?? 1) || 0);
const sumQty = (list) => list.reduce((s, c) => s + qtyOf(c), 0);

// ---- Reading rules text ----------------------------------------------------------------------

/** Rules text in lower case, both faces, reminder text gone and the card's own name as "~". */
export function rulesText(card) {
  let text = String(card.oracle_text || '').replace(/\([^)]*\)/g, '');
  const names = String(card.name || '').split(' // ').filter(Boolean);
  for (const name of names) {
    text = text.split(name).join('~');
    // "Tarmogoyf" and legendary short names ("Jace" for "Jace, the Mind Sculptor")
    const short = name.split(',')[0];
    if (short.length > 3 && short !== name) text = text.split(short).join('~');
  }
  return text.toLowerCase();
}

/** Sentences and ability lines, so one clause isn't read as part of another. */
function clauses(text) {
  return text.split(/\n|(?<=[.;])\s+|•/).map((s) => s.trim()).filter(Boolean);
}

/** What the card answers. */
export const ANSWER_TARGETS = [
  { id: 'creature', label: 'Creatures' },
  { id: 'artifact', label: 'Artifacts' },
  { id: 'enchantment', label: 'Enchantments' },
  { id: 'planeswalker', label: 'Planeswalkers' },
  { id: 'land', label: 'Lands' },
  { id: 'stack', label: 'Spells' },
  { id: 'hand', label: 'Hand' },
  { id: 'graveyard', label: 'Graveyards' },
];

const PERMANENT_KINDS = ['creature', 'artifact', 'enchantment', 'planeswalker', 'land'];

/**
 * The permanents an object phrase like "target artifact or enchantment" or "each nonland
 * permanent you don't control" covers. Null when it's about your own things or about cards.
 */
function classifyObject(phrase) {
  const p = ` ${phrase} `;
  if (/\byou control\b/.test(p) && !/\byou don't control\b|\bopponents? controls?\b/.test(p)) return null;
  if (/\bcards?\b/.test(p)) return null;
  const found = new Set();
  if (/\bnonland permanents?\b/.test(p)) ['creature', 'artifact', 'enchantment', 'planeswalker'].forEach((k) => found.add(k));
  else if (/\bpermanents?\b/.test(p)) PERMANENT_KINDS.forEach((k) => found.add(k));
  for (const kind of PERMANENT_KINDS) {
    if (new RegExp(`(?<!non)\\b${kind}s?\\b`).test(p)) found.add(kind);
  }
  if (/\btokens?\b/.test(p) && !found.size) found.add('creature');
  // "noncreature permanent", "nonartifact creature"
  for (const kind of PERMANENT_KINDS) {
    if (new RegExp(`\\bnon-?${kind}\\b`).test(p) && /\bpermanents?\b/.test(p)) found.delete(kind);
  }
  return found.size ? [...found] : null;
}

const COUNT = '(?:an?|one|two|three|four|five|x|any number of|up to (?:one|two|three|four|x)|another|\\d+)';

/**
 * Everything the card can answer: [{ target, kind, sweep, instant }].
 * kind is destroy, exile, damage, shrink, edict, bounce, tuck, fight, counter, discard or graveyard.
 */
export function answersOf(card) {
  const text = rulesText(card);
  if (!text) return [];
  const type = String(card.type_line || '');
  const instantCard = /\bInstant\b/.test(type) || /(^|\n)flash\b/.test(text);
  const out = [];
  const seen = new Set();
  const add = (targets, kind, sweep, line) => {
    const activated = /^[^"]*?:/.test(line) && /\{|sacrifice|discard|pay|exile|tap/.test(line.split(':')[0]) && !/activate only as a sorcery/.test(line);
    const instant = instantCard || activated;
    for (const target of targets) {
      const key = `${target}|${kind}|${sweep}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ target, kind, sweep, instant });
    }
  };

  for (const line of text.split('\n')) {
    for (const clause of clauses(line)) {
      let m;
      // Graveyard hate first, since "exile target card from a graveyard" is about cards
      if (/\bexile\b/.test(clause) && /(from (?:a|an opponent's|target player's|that player's|each opponent's|all|their) graveyards?|(?:target player's|each opponent's|an opponent's|all) graveyards?)/.test(clause)
        && !/from your graveyard/.test(clause)) {
        add(['graveyard'], 'graveyard', /\ball\b|\beach\b/.test(clause), line);
        continue;
      }
      // Destroy / exile
      if ((m = clause.match(new RegExp(`\\b(destroy|exile)s?\\s+(${COUNT}\\s+target|target|each|all)\\s+([^.;:]*?)(?=[.;:]|,? (?:and|then|unless|if|it|its|that|their|with|where|until)\\b|$)`)))) {
        const targets = classifyObject(m[3]);
        if (targets) add(targets, m[1], /each|all/.test(m[2]), line);
      }
      // Damage to creatures, planeswalkers or any target
      if ((m = clause.match(/deals? (?:\d+|x|that much|damage equal to [^.]*?|twice [^.]*?)\s*(?:damage )?(?:divided as you choose among [^.]*?|to)\s*(any target|any number of targets|one, two, or three targets|each creature[^.]*|each other creature[^.]*|each (?:non\w+ )?creature[^.]*|target (?:attacking |blocking |tapped |flying )*(?:creature or planeswalker|creature or player|creature|planeswalker)|up to (?:one|two|three) target[^.]*|another target creature)/))) {
        const what = m[1];
        const targets = /any target|targets/.test(what) ? ['creature', 'planeswalker'] : what.includes('planeswalker') && what.includes('creature') ? ['creature', 'planeswalker'] : what.includes('planeswalker') ? ['planeswalker'] : ['creature'];
        add(targets, 'damage', /\beach\b/.test(what), line);
      }
      // -X/-X
      if ((m = clause.match(/(target|each|all|up to one target)\s+([^.]*?)\s+gets?\s+-(?:\d+|x)\/-(?:\d+|x)/))) {
        if (/creature/.test(m[2]) && !/you control/.test(m[2]) || /each opponent|you don't control/.test(m[2])) add(['creature'], 'shrink', /each|all/.test(m[1]), line);
      }
      // Edicts
      if ((m = clause.match(/(?:target (?:player|opponent)|each (?:player|opponent)|each other player|that player|defending player)\s+sacrifices?\s+(?:an?|one|two|that many|x)?\s*([^.;]*?)(?=[.;]|\s+of their choice|,|$)/))) {
        const targets = classifyObject(m[1]);
        if (targets) add(targets, 'edict', /each/.test(clause.slice(0, m.index + 12)), line);
      }
      // Bounce and tuck
      if ((m = clause.match(new RegExp(`return\\s+(${COUNT}\\s+target|target|each|all)\\s+([^.;]*?)\\s+to\\s+(?:its|their)\\s+owners?'?\\s*(?:'s\\s+)?hands?`)))) {
        const targets = classifyObject(m[2]);
        if (targets) add(targets, 'bounce', /each|all/.test(m[1]), line);
      }
      if ((m = clause.match(/put\s+(target|each|all)\s+([^.;]*?)\s+on (?:the )?(?:top or )?(?:bottom|top) of (?:its|their) owners?'?\s*(?:'s\s+)?librar/))) {
        const targets = classifyObject(m[2]);
        if (targets) add(targets, 'tuck', /each|all/.test(m[1]), line);
      }
      if ((m = clause.match(/shuffles? (?:it|target [^.]*?) into (?:its|their) owners?'?\s*(?:'s\s+)?library/)) && /target/.test(clause)) {
        const obj = clause.match(/target ([^.,;]*?)(?=[.,;]|$)/);
        const targets = obj && classifyObject(obj[1]);
        if (targets) add(targets, 'tuck', false, line);
      }
      // Fight and "deals damage equal to its power to target creature" (bite)
      if (/\bfights?\s+(?:another |up to one )?target\b[^.]*creature|\bfights?\s+target\b/.test(clause) || /deals damage equal to its power to (?:target|another target|up to one target)[^.]*creature/.test(clause)) {
        add(['creature'], 'fight', false, line);
      }
      // Counterspells
      if (/\bcounter (?:target|up to one target|that|it|all)\b[^.]*?\b(spell|ability)\b/.test(clause) && !/counter on|counters on/.test(clause.match(/counter (?:target|up to one target|that|it|all)[^.]*/)[0])) {
        add(['stack'], 'counter', false, line);
      }
      // Discard and hand attack
      if (/\b(?:target (?:player|opponent)|each opponent|each player|that player)\s+(?:reveals[^.]*?hand[^.]*?|)discards?\b/.test(clause)
        || /look at target (?:player|opponent)'s hand[^.]*?(?:discard|exile)/.test(clause)
        || /target (?:player|opponent) reveals (?:their|his or her) hand\. you choose/.test(text)) {
        add(['hand'], 'discard', /each/.test(clause), line);
      }
    }
  }
  return out;
}

/** Roles a card can play. Detected from rules text, then corrected by tags. */
export const ROLES = [
  { id: 'removal', label: 'Removal', note: 'Kills, exiles, bounces or shrinks a permanent' },
  { id: 'sweeper', label: 'Sweeper', note: 'Hits every creature or permanent of a kind' },
  { id: 'counter', label: 'Counterspell', note: 'Counters a spell or ability' },
  { id: 'discard', label: 'Discard', note: 'Takes cards from an opponent\'s hand' },
  { id: 'graveyard-hate', label: 'Graveyard hate', note: 'Exiles an opponent\'s graveyard' },
  { id: 'draw', label: 'Card advantage', note: 'Draws two or more, draws repeatedly, or impulse-draws' },
  { id: 'ramp', label: 'Ramp', note: 'Makes mana or puts extra lands onto the battlefield (lands themselves left out)' },
  { id: 'tutor', label: 'Tutor', note: 'Searches the library for a nonland card' },
  { id: 'tokens', label: 'Token maker', note: 'Creates tokens' },
  { id: 'recursion', label: 'Recursion', note: 'Brings other cards back from the graveyard, or lets you cast them from it' },
  { id: 'sac-outlet', label: 'Sacrifice outlet', note: 'Lets you sacrifice permanents as a cost' },
  { id: 'reach', label: 'Reach', note: 'Damages a player directly' },
  { id: 'threat', label: 'Threat', note: 'Creatures, planeswalkers, vehicles, creature lands and win-the-game cards' },
];
const ROLE_BY_KEY = new Map(ROLES.flatMap((r) => [[r.id, r.id], [r.label.toLowerCase(), r.id]]));

/** The role id a tag names ("removal", "Card advantage"), or null. */
export function roleForTag(tag) {
  return ROLE_BY_KEY.get(String(tag).trim().toLowerCase()) || null;
}

export function detectRoles(card) {
  const roles = new Set();
  const text = rulesText(card);
  const type = frontType(card);
  const land = isLand(card);
  const answers = answersOf(card);

  for (const a of answers) {
    if (PERMANENT_KINDS.includes(a.target)) roles.add(a.sweep ? 'sweeper' : 'removal');
    if (a.target === 'stack') roles.add('counter');
    if (a.target === 'hand') roles.add('discard');
    if (a.target === 'graveyard') roles.add('graveyard-hate');
  }

  // Drawing again and again, not a one-shot like a land that sacrifices itself to draw
  const repeatable = (clause) => /whenever|at the beginning of (?:your|each)/.test(clause) || (/^[^:]*:/.test(clause) && !/sacrifice (?:~|this)/.test(clause.split(':')[0]));
  // Mana from a land face (the back of Shatterskull Smashing) isn't ramp
  const { front, back } = cardFaces(card);
  // A modal double-faced card's back type isn't always stored; a mana ability gives the land away
  const isLandFace = (f) => /\bLand\b/.test(f.type) || (f === back && !f.type && /\{t\}[^.]*: add |this land/i.test(f.text));
  const spellText = [front, back].filter((f) => f && !isLandFace(f)).map((f) => rulesText({ ...card, oracle_text: f.text })).join('\n');
  for (const clause of clauses(spellText)) {
    if (/\badd (?:\{|one mana|two mana|three mana|x mana|mana|an amount)/.test(clause) || /put (?:a|up to \w+) land cards? [^.]*onto the battlefield/.test(clause) || /play (?:an|two) additional lands?/.test(clause)
      || (/search your library for [^.]*\b(?:land|forest|plains|island|swamp|mountain)\b[^.]*cards?/.test(clause) && /onto the battlefield/.test(clause))) roles.add('ramp');
  }
  for (const clause of clauses(text)) {
    if (/\b(?:its controller|that player|each opponent|target opponent|target player|each player) (?:may )?draws?\b/.test(clause)) continue;
    if (/draws? (?:two|three|four|five|seven|x|that many|\d+) cards/.test(clause) || (/draws? (?:a|an additional) card/.test(clause) && repeatable(clause) && !/each player/.test(clause))) roles.add('draw');
    if (/exile the top (?:\w+ )?cards? of your library[^.]*\.?\s*(?:until|you may (?:play|cast))/.test(clause) || /exile the top [^.]*cards? of your library\. (?:until|you may play|you may cast)/.test(text)) roles.add('draw');
    if (/search your library for (?:an?|up to \w+|any number of) ([^.]*?)cards?/.test(clause)) {
      const what = clause.match(/search your library for (?:an?|up to \w+|any number of) ([^.]*?)cards?/)[1];
      if (!/\bland\b|\bforest\b|\bplains\b|\bisland\b|\bswamp\b|\bmountain\b/.test(what)) roles.add('tutor');
    }
    if ((/return [^.]*?cards? [^.]*?from (?:your|a|any|target player's) graveyards? (?:to|onto) (?:your hand|the battlefield|its owner's hand)/.test(clause) && !/return (?:this card|~) from/.test(clause))
      || /(?:cast|play) [^.]*from your graveyard/.test(clause)) roles.add('recursion');
    if (/(?:^|,\s*)sacrifice (?:an?(?:nother)?|one|two|x|any number of) (?:[^:.]*?)(?:creature|artifact|permanent|land|enchantment|token|food|clue|treasure)s?[^:.]*?:/.test(clause)) roles.add('sac-outlet');
    if (/deals? [^.]*?damage to (?:any target|each opponent|target player|target opponent|each player|that player|any number of targets|target player or planeswalker|defending player)/.test(clause) || /each opponent loses (?:\d+|x|that much) life/.test(clause)) roles.add('reach');
    if (/you win the game|loses the game/.test(clause)) roles.add('threat');
  }
  if (tokensMade(card).length) roles.add('tokens');
  if (/\b(Creature|Planeswalker|Battle)\b/.test(type) || /\bVehicle\b/.test(type) || (land && /becomes? an? [^.]*creature/.test(text))) roles.add('threat');
  return roles;
}

/**
 * Roles after the owner's corrections: a tag naming a role ("removal") adds it, "not:removal"
 * or "-removal" takes it away.
 */
export function rolesOf(card) {
  const roles = detectRoles(card);
  for (const tag of tagsOf(card)) {
    const neg = String(tag).match(/^\s*(?:not:|-|!)\s*(.+)$/i);
    if (neg) {
      const role = roleForTag(neg[1]);
      if (role) roles.delete(role);
      continue;
    }
    const role = roleForTag(tag);
    if (role) roles.add(role);
  }
  return roles;
}

const COLOR_COLUMNS = ['W', 'U', 'B', 'R', 'G', 'M', 'H', 'C', 'L'];

/**
 * Roles and answers per color category, with the cards behind every count.
 * Gold and hybrid cards also count toward each of their colors in `byColor`, since a white deck
 * can play an Orzhov removal spell.
 */
export function analyzeRoles(cards) {
  const pool = cubeCards(cards);
  const cell = () => ({ count: 0, cards: [] });
  const roles = Object.fromEntries(ROLES.map((r) => [r.id, Object.fromEntries(COLOR_COLUMNS.map((c) => [c, cell()]))]));
  const answers = Object.fromEntries(ANSWER_TARGETS.map((t) => [t.id, Object.fromEntries(COLORS.map((c) => [c, { count: 0, instant: 0, cards: [] }]))]));
  const answerColorless = Object.fromEntries(ANSWER_TARGETS.map((t) => [t.id, { count: 0, instant: 0, cards: [] }]));
  const perColor = Object.fromEntries(COLORS.map((c) => [c, { cards: 0, threats: 0, answers: 0 }]));

  for (const card of pool) {
    const n = qtyOf(card);
    const category = colorCategoryOf(card);
    const cardRoles = rolesOf(card);
    for (const role of cardRoles) {
      roles[role][category].count += n;
      roles[role][category].cards.push(card);
    }
    const colors = category === 'L' ? [] : colorsOf(card);
    const cardAnswers = answersOf(card);
    // Tags can say a card is or isn't removal; follow them for the coverage grid too
    const answerish = ['removal', 'sweeper', 'counter', 'discard', 'graveyard-hate'].some((r) => cardRoles.has(r));
    const targets = new Map();
    if (answerish) {
      for (const a of cardAnswers) {
        const prev = targets.get(a.target);
        targets.set(a.target, prev || a.instant);
      }
    }
    for (const [target, instant] of targets) {
      const buckets = colors.length ? colors.map((c) => answers[target][c]) : [answerColorless[target]];
      for (const b of buckets) {
        b.count += n;
        if (instant) b.instant += n;
        b.cards.push(card);
      }
    }
    for (const c of colors) {
      perColor[c].cards += n;
      if (cardRoles.has('threat')) perColor[c].threats += n;
      if (answerish) perColor[c].answers += n;
    }
  }
  return { roles, answers, answerColorless, perColor };
}

// ---- Mana demand -----------------------------------------------------------------------------

/** How many sources of a color a card wants, in a 40-card deck with 17 lands, to cast on curve. */
export const LIMITED_DECK = { deckSize: 40, lands: 17 };

const sourceCache = new Map();
export function sourcesNeeded(need, turn) {
  const key = `${need}|${turn}`;
  if (!sourceCache.has(key)) {
    const n = recommendedSources({ ...LIMITED_DECK, need, turn: Math.min(turn, 12) });
    sourceCache.set(key, n ?? LIMITED_DECK.lands + 1);
  }
  return sourceCache.get(key);
}

/** Buckets for how committed to a color a card makes you. */
export const DEMAND_BUCKETS = [
  { id: 'splash', label: 'Splash', max: 6, note: '6 or fewer sources: a splash can cast it on curve' },
  { id: 'light', label: 'Light', max: 8, note: '7–8 sources: comfortable as the second color' },
  { id: 'main', label: 'Main color', max: 10, note: '9–10 sources: wants to be a main color' },
  { id: 'heavy', label: 'Heavy', max: Infinity, note: '11 or more: nearly mono-color' },
];
export function demandBucket(sources) {
  return DEMAND_BUCKETS.find((b) => sources <= b.max).id;
}

/**
 * For each color: how many sources its cards want (Karsten's 90% on curve, 40 cards, 17 lands).
 * Hybrid and Phyrexian symbols need no particular source, so they don't count.
 * Also the gold cards per pair that ask for a lot of both colors.
 */
export function analyzeManaDemand(cards) {
  const pool = cubeCards(cards).filter((c) => !isLand(c));
  const colors = Object.fromEntries(COLORS.map((c) => [c, {
    cards: 0,
    buckets: Object.fromEntries(DEMAND_BUCKETS.map((b) => [b.id, { count: 0, cards: [] }])),
    totalSources: 0,
    pips: { 1: 0, 2: 0, 3: 0 },
  }]));
  const pairs = Object.fromEntries(GUILDS.map((g) => [g.id, { gold: 0, hard: [] }]));

  for (const card of pool) {
    const n = qtyOf(card);
    const cost = parseManaCost(card.mana_cost);
    const turn = Math.max(1, cost.mv + (cost.x ? 1 : 0));
    const needs = {};
    for (const c of COLORS) {
      const pips = cost.pips[c];
      if (!pips) continue;
      const sources = sourcesNeeded(pips, turn);
      needs[c] = sources;
      const entry = colors[c];
      entry.cards += n;
      entry.totalSources += sources * n;
      entry.pips[Math.min(3, pips)] += n;
      const bucket = entry.buckets[demandBucket(sources)];
      bucket.count += n;
      bucket.cards.push({ card, sources, pips });
    }
    const colored = Object.keys(needs);
    if (colored.length === 2) {
      const pair = GUILDS.find((g) => colorKey(g.id.split('')) === colorKey(colored));
      if (pair) {
        const total = needs[colored[0]] + needs[colored[1]];
        pairs[pair.id].gold += n;
        // Both halves at "main color" or more can't share 17 lands without fixing
        if (total > LIMITED_DECK.lands) pairs[pair.id].hard.push({ card, needs, total });
      }
    }
  }
  for (const entry of Object.values(colors)) {
    entry.avgSources = entry.cards ? entry.totalSources / entry.cards : 0;
    entry.splashable = entry.cards ? entry.buckets.splash.count / entry.cards : 0;
    for (const b of Object.values(entry.buckets)) b.cards.sort((x, y) => y.sources - x.sources || x.card.name.localeCompare(y.card.name));
  }
  for (const p of Object.values(pairs)) p.hard.sort((x, y) => y.total - x.total);
  return { colors, pairs };
}

// ---- Archetypes ------------------------------------------------------------------------------

/** The ten pairs as a starting list, for cubes that haven't named their archetypes. */
export function defaultArchetypes() {
  return GUILDS.map((g) => ({ name: g.name, colors: g.id }));
}

/** Clean archetypes from settings: [{ name, colors }] with WUBRG-ordered colors. */
export function normalizeArchetypes(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  return list
    .map((a) => ({ name: String(a?.name || '').trim().slice(0, 40), colors: colorKey(String(a?.colors || '').toUpperCase().split('')) }))
    .filter((a) => a.name && !seen.has(a.name.toLowerCase()) && seen.add(a.name.toLowerCase()));
}

const ENABLER_TAGS = new Set(['enabler', 'enablers']);
const PAYOFF_TAGS = new Set(['payoff', 'payoffs']);

/**
 * Support for each archetype. A card belongs to an archetype when it carries a tag with the
 * archetype's name. "payoff" and "enabler" tags split them further.
 * Also lists gold cards that don't point at any archetype in their colors.
 */
export function analyzeArchetypes(cards, archetypes) {
  const pool = cubeCards(cards);
  const list = normalizeArchetypes(archetypes);
  const byName = new Map(list.map((a) => [a.name.toLowerCase(), a]));
  const results = list.map((a) => ({
    ...a,
    cards: [],
    count: 0,
    onColor: 0,
    offColor: [],
    creatures: 0,
    cheap: 0,
    payoffs: 0,
    enablers: 0,
    removalInColors: 0,
    goldInColors: 0,
  }));
  const resultOf = new Map(results.map((r) => [r.name.toLowerCase(), r]));
  const untaggedGold = [];
  const offPair = [];

  for (const card of pool) {
    const n = qtyOf(card);
    const tags = tagsOf(card).map((t) => t.toLowerCase());
    const cardColors = colorsOf(card);
    const archTags = tags.filter((t) => byName.has(t));
    const roles = rolesOf(card);
    for (const tag of archTags) {
      const r = resultOf.get(tag);
      const inColors = cardColors.every((c) => r.colors.includes(c));
      r.cards.push(card);
      r.count += n;
      if (inColors) r.onColor += n;
      else r.offColor.push(card);
      if (/\bCreature\b/.test(frontType(card))) r.creatures += n;
      if (!isLand(card) && manaValue(card) <= 2) r.cheap += n;
      if (tags.some((t) => PAYOFF_TAGS.has(t))) r.payoffs += n;
      if (tags.some((t) => ENABLER_TAGS.has(t))) r.enablers += n;
    }
    // Context: what the archetype's colors offer whether tagged or not
    for (const r of results) {
      if (!r.colors || isLand(card)) continue;
      const inColors = cardColors.length > 0 && cardColors.every((c) => r.colors.includes(c));
      if (!inColors) continue;
      if (roles.has('removal') || roles.has('sweeper')) r.removalInColors += n;
      if (cardColors.length >= 2 && colorKey(cardColors) === r.colors) r.goldInColors += n;
    }
    // Gold cards are signposts: they should point somewhere
    if (!isLand(card) && cardColors.length >= 2 && colorCategoryOf(card) !== 'H') {
      if (!archTags.length) untaggedGold.push(card);
      else if (!archTags.some((t) => cardColors.every((c) => byName.get(t).colors.includes(c)))) offPair.push(card);
    }
  }

  const counts = results.map((r) => r.count).sort((a, b) => a - b);
  const median = counts.length ? counts[Math.floor(counts.length / 2)] : 0;
  for (const r of results) r.thin = median > 0 && r.count < median * 0.6;
  return { archetypes: results, median, untaggedGold, offPair };
}

// ---- Near-duplicates -------------------------------------------------------------------------

const STOP = new Set(['a', 'an', 'the', 'of', 'to', 'and', 'or', 'it', 'its', 'you', 'your', 'that', 'this', 'on', 'in', 'is', 'for', 'with', 'from', 'as', 'at', 'by', 'be', 'if', 'may']);

function shingles(card) {
  const words = rulesText(card)
    .replace(/\{[^}]+\}/g, (s) => ` ${s.replace(/[{}]/g, '').replace(/^\d+$/, 'n')}sym `)
    .replace(/\b\d+\b/g, 'n')
    .replace(/[+-]n\/[+-]n/g, ' pt ')
    .split(/[^a-z~/]+/)
    .filter((w) => w && !STOP.has(w));
  const set = new Set();
  for (let i = 0; i < words.length - 1; i++) set.add(`${words[i]} ${words[i + 1]}`);
  if (words.length === 1) set.add(words[0]);
  return set;
}

/**
 * How alike two shingle sets are. Plain Jaccard, or most of the smaller card's text appearing in
 * the larger one (Duress inside Humiliate, which adds a rider), whichever is higher. The second
 * only counts for cards with enough text, or every cantrip would match every card that draws.
 */
function similarity(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  const [small, big] = a.size < b.size ? [a, b] : [b, a];
  for (const x of small) if (big.has(x)) inter++;
  const jaccard = inter / (a.size + b.size - inter);
  // Needs some plain overlap too, or groups chain through loosely related cards
  const contained = small.size >= 6 && jaccard >= 0.3 ? (inter / small.size) * 0.8 : 0;
  return Math.max(jaccard, contained);
}

/**
 * Groups of cards whose rules text says nearly the same thing (numbers and mana symbols aside),
 * like Duress and Humiliate, or Shock and Lightning Bolt. Same card type only. Lands and cards
 * with very little text are left out unless asked for, since cycles of lands always match.
 */
export function findNearDuplicates(cards, { threshold = 0.55, includeLands = false } = {}) {
  const pool = cubeCards(cards).filter((c) => includeLands || !isLand(c));
  const items = pool
    .map((card) => ({ card, sh: shingles(card), type: (frontType(card).match(/\b(Creature|Planeswalker|Instant|Sorcery|Artifact|Enchantment|Land|Battle)\b/g) || []).sort().join(' ') }))
    .filter((x) => x.sh.size >= 3);

  const parent = items.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const pairs = [];
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      if (items[i].type !== items[j].type) continue;
      const s = similarity(items[i].sh, items[j].sh);
      if (s >= threshold) {
        pairs.push({ a: i, b: j, s });
        parent[find(i)] = find(j);
      }
    }
  }
  const groups = new Map();
  for (const p of pairs) {
    const root = find(p.a);
    if (!groups.has(root)) groups.set(root, { members: new Set(), best: 0, pairs: [] });
    const g = groups.get(root);
    g.members.add(p.a).add(p.b);
    g.best = Math.max(g.best, p.s);
    g.pairs.push(p);
  }
  return [...groups.values()]
    .map((g) => ({
      cards: [...g.members].map((i) => items[i].card).sort((x, y) => manaValue(x) - manaValue(y) || x.name.localeCompare(y.name)),
      similarity: g.best,
      average: g.pairs.reduce((s, p) => s + p.s, 0) / g.pairs.length,
    }))
    .sort((x, y) => y.similarity - x.similarity || y.cards.length - x.cards.length);
}

// ---- Change over time ------------------------------------------------------------------------

/** SQLite timestamps are UTC with no zone marker. */
export function parseTimestamp(value) {
  if (!value) return null;
  if (value instanceof Date) return value;
  const s = String(value);
  return new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s.replace(' ', 'T')}Z`);
}

const monthKey = (date) => `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;

/**
 * Adds and cuts per color category, overall and per month, from the change history. A cut card's
 * category comes from its card data (or the hand-set category, if it's still in the cube).
 * churn = cuts ÷ the category's current size: how much of it has been swapped out.
 * Only the main cube counts; maybeboard moves are just consideration.
 * Limit to changes after a saved version with afterId (its last_change_id), or since a time.
 */
export function analyzeChurn(changes, cards, { since = null, afterId = null } = {}) {
  const pool = cubeCards(cards);
  const current = Object.fromEntries(COLOR_CATEGORIES.map((c) => [c.id, 0]));
  const categoryByName = new Map();
  for (const card of pool) {
    const cat = colorCategoryOf(card);
    current[cat] += qtyOf(card);
    categoryByName.set(card.name.toLowerCase(), cat);
  }
  const blank = () => Object.fromEntries(COLOR_CATEGORIES.map((c) => [c.id, { added: 0, cut: 0 }]));
  const totals = blank();
  const months = new Map();
  const sinceDate = since ? parseTimestamp(since) : null;
  let first = null;
  let last = null;
  let count = 0;

  for (const change of changes || []) {
    if ((change.board_type || 'mainboard') !== 'mainboard') continue;
    const when = parseTimestamp(change.created_at);
    if (!when || Number.isNaN(when.getTime())) continue;
    // A version's change id is exact; its timestamp only has whole seconds
    if (afterId != null && change.id != null) {
      if (change.id <= afterId) continue;
    } else if (sinceDate && when < sinceDate) continue;
    const cat = categoryByName.get(String(change.card_name).toLowerCase())
      || (change.type_line || change.colors || change.mana_cost ? defaultColorCategory(change) : 'C');
    const n = Number(change.quantity) || 1;
    const field = change.action === 'add' ? 'added' : 'cut';
    totals[cat][field] += n;
    const key = monthKey(when);
    if (!months.has(key)) months.set(key, blank());
    months.get(key)[cat][field] += n;
    if (!first || when < first) first = when;
    if (!last || when > last) last = when;
    count++;
  }
  const categories = COLOR_CATEGORIES.map((c) => ({
    id: c.id,
    label: c.label,
    current: current[c.id],
    added: totals[c.id].added,
    cut: totals[c.id].cut,
    churn: current[c.id] ? totals[c.id].cut / current[c.id] : 0,
  }));
  return {
    categories,
    months: [...months].sort((a, b) => a[0].localeCompare(b[0])).map(([month, byCat]) => ({ month, byCat })),
    first,
    last,
    count,
  };
}

// ---- Comparing lists -------------------------------------------------------------------------

/** Name key for matching across lists: front face, case and spacing ignored. */
export function nameKey(name) {
  return String(name || '').split(/\s+\/\/?\s+/)[0].trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Compare this cube with another list (a saved version, or someone else's cube).
 * Both are card rows with the usual fields; quantities count.
 */
export function compareCubes(ours, theirs) {
  const mine = cubeCards(ours);
  const other = cubeCards(theirs);
  const mapOf = (list) => {
    const m = new Map();
    for (const card of list) {
      const key = nameKey(card.name);
      const prev = m.get(key);
      if (prev) prev.quantity += qtyOf(card);
      else m.set(key, { card, quantity: qtyOf(card) });
    }
    return m;
  };
  const a = mapOf(mine);
  const b = mapOf(other);
  const onlyOurs = [];
  const onlyTheirs = [];
  let shared = 0;
  for (const [key, x] of a) {
    const y = b.get(key);
    const common = y ? Math.min(x.quantity, y.quantity) : 0;
    shared += common;
    if (x.quantity > common) onlyOurs.push({ ...x.card, quantity: x.quantity - common });
  }
  for (const [key, y] of b) {
    const x = a.get(key);
    const common = x ? Math.min(x.quantity, y.quantity) : 0;
    if (y.quantity > common) onlyTheirs.push({ ...y.card, quantity: y.quantity - common });
  }
  const shapeA = analyzeCube(mine);
  const shapeB = analyzeCube(other);
  const larger = Math.max(shapeA.total, shapeB.total) || 1;
  return {
    ours: shapeA,
    theirs: shapeB,
    shared,
    overlap: shared / larger,
    onlyOurs,
    onlyTheirs,
  };
}

/** A version's stored [[name, quantity]] pairs as rows compareCubes can read, given card data. */
export function versionRows(entries, cardsByName) {
  const rows = [];
  const missing = [];
  for (const [name, quantity] of entries || []) {
    const card = cardsByName.get(nameKey(name));
    if (card) rows.push({ ...card, quantity, board_type: 'mainboard' });
    else missing.push(name);
  }
  return { rows, missing };
}
