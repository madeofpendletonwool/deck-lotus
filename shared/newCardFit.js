/**
 * Which of your decks a new card might fit, and why.
 *
 * A deck gets a profile from what's in it: its tribe (a creature type it plays a lot of, or one
 * its commander names), the keywords it leans on, its themes (counters, tokens, artifacts...)
 * and the roles its cards play. A new card fits when it's allowed in the deck (format legality,
 * color identity for commander, the deck's colors otherwise) and shares something specific with
 * it. Shared roles alone ("it's removal") don't count, since every deck wants removal; they only
 * strengthen a card that already shares a tribe, keyword or theme.
 *
 * Pure, so it's unit tested and could run in the client too.
 */
import { detectRoles, frontType, isLand } from './cardRoles.js';
import { resolveRules, isCubeFormat, isBasicLand } from './formats.js';
import { deckIdentity, allowedIn, fitsIdentity } from './collection.js';

// A tribe or a theme is reason enough on its own; a keyword needs something else with it
const WEIGHTS = { tribe: 5, keyword: 2, theme: 3, role: 1 };
const MIN_SCORE = 3;
const MIN_SCORE_CUBE = 4;

/** Rules-text themes a deck can be built around. */
export const THEMES = [
  { id: 'counters', label: '+1/+1 counters', re: /\+1\/\+1 counters?/i },
  // Creature tokens: Treasure, Food and Clue makers are everywhere and aren't a tokens deck
  { id: 'tokens', label: 'tokens', re: /\bcreates? [^.]*\bcreature tokens?\b|\bcreature tokens? you control\b|\btokens? you control get\b/i },
  { id: 'sacrifice', label: 'sacrifice', re: /\bsacrifices? (?:a|an|another|one or more)\b|whenever [^.]*\bdies\b/i },
  { id: 'graveyard', label: 'graveyard', re: /\bfrom your graveyard\b|\bmills?\b|\bcards? in your graveyard\b/i },
  { id: 'lifegain', label: 'lifegain', re: /\bwhenever you gain life\b|\byou gain \d+ life\b|\blifelink\b/i },
  { id: 'artifacts', label: 'artifacts', re: /\bartifacts? (?:you control|spells?)\b|\bwhenever (?:an|another) artifact\b/i, type: /\bArtifact\b/ },
  { id: 'enchantments', label: 'enchantments', re: /\benchantments? (?:you control|spells?)\b|\bwhenever (?:an|another) enchantment\b|\bconstellation\b/i, type: /\bEnchantment\b/ },
  { id: 'equipment', label: 'equipment', re: /\bequip(?:ped)?\b|\bequipment\b/i },
  { id: 'spells', label: 'instants and sorceries', re: /\binstant (?:or|and) sorcery\b|\bnoncreature spells?\b|\bmagecraft\b|\bprowess\b/i },
  { id: 'landfall', label: 'landfall', re: /\blandfall\b|\bwhenever a land (?:you control )?enters\b/i },
  { id: 'proliferate', label: 'proliferate', re: /\bproliferate\b|\bcounters? on (?:target|each)\b/i },
  { id: 'draw', label: 'card draw payoffs', re: /\bwhenever you draw\b|\bsecond card each turn\b/i },
];

// Keywords too common or too incidental to call a theme
const IGNORED_KEYWORDS = new Set(['Enchant', 'Scry', 'Transform', 'Mill', 'Equip', 'Surveil']);

// Creature types so common they're incidental unless the deck really leans on them
const COMMON_TYPES = new Set(['Human', 'Wizard', 'Warrior', 'Soldier', 'Cleric', 'Shaman', 'Rogue', 'Knight', 'Scout', 'Advisor', 'Druid', 'Monk', 'Berserker', 'Artificer', 'Construct']);

const listOf = (value) => (Array.isArray(value) ? value : String(value || '').split(/,\s*/)).map((s) => s.trim()).filter(Boolean);
const qtyOf = (c) => Math.max(1, Number(c.quantity) || 1);
const boardOf = (c) => c.board_type || (c.is_sideboard ? 'sideboard' : 'mainboard');
const textOf = (c) => String(c.oracle_text || '');
const isCreatureish = (c) => /\b(Creature|Kindred|Tribal)\b/.test(frontType(c));
const plural = (type) => (/(?:s|sh|ch|x)$/.test(type) ? `${type}es` : /f$/.test(type) ? `${type.slice(0, -1)}ves` : `${type}s`);
const mentions = (text, type) => new RegExp(`\\b(?:${type}|${plural(type)})\\b`).test(text);

/**
 * What a deck is about, from its cards: [{ name, type_line, oracle_text, subtypes, keywords,
 * color_identity, legalities, is_commander, board_type, quantity }]. Maybeboards are left out.
 */
export function deckProfile(deck, cards) {
  const main = (cards || []).filter((c) => boardOf(c) !== 'maybeboard');
  const settings = typeof deck.settings === 'string' ? safeJson(deck.settings) : deck.settings || {};
  const rules = deck.format ? resolveRules(deck.format, settings || {}) : null;
  const isCube = isCubeFormat(deck.format);
  // A commander deck goes by its commander's identity. Without one marked, or for other formats,
  // the deck's colors are those of its nonland mainboard: lands like triomes and sideboard
  // splashes would otherwise make most decks look five-color.
  let identity = deckIdentity(main, rules);
  if (!rules?.commander || !identity.colors) {
    const core = main.filter((c) => boardOf(c) === 'mainboard' && !isLand(c) && !c.is_commander);
    identity = deckIdentity(core.length ? core : main, null);
  }
  const spells = main.filter((c) => !isBasicLand(c));
  const nonland = spells.filter((c) => !isLand(c));
  const nonlandCount = nonland.reduce((n, c) => n + qtyOf(c), 0);
  const commanders = main.filter((c) => c.is_commander);
  const commanderText = commanders.map(textOf).join('\n');

  // Tribes: creature types the deck plays many of, or that its commander names
  const creatures = nonland.filter(isCreatureish);
  const creatureCount = creatures.reduce((n, c) => n + qtyOf(c), 0);
  const typeCounts = new Map();
  for (const c of creatures) {
    for (const t of listOf(c.subtypes)) typeCounts.set(t, (typeCounts.get(t) || 0) + qtyOf(c));
  }
  // Cards that care about a type count toward it too ("Goblins you control")
  for (const c of nonland) {
    for (const t of typeCounts.keys()) {
      if (!listOf(c.subtypes).includes(t) && mentions(textOf(c), t)) typeCounts.set(t, typeCounts.get(t) + qtyOf(c));
    }
  }
  const tribes = [];
  for (const [type, count] of typeCounts) {
    const fromCommander = commanderText && mentions(commanderText, type);
    const share = creatureCount ? count / creatureCount : 0;
    const enough = COMMON_TYPES.has(type) ? count >= 8 && share >= 0.5 : count >= Math.max(5, Math.ceil(creatureCount * 0.3));
    if ((fromCommander && count >= 3) || (enough && !isCube)) tribes.push({ type, count, fromCommander: !!fromCommander });
  }
  tribes.sort((a, b) => b.fromCommander - a.fromCommander || b.count - a.count);

  // Keywords and themes need a real share of the deck to count
  const themeMin = Math.max(isCube ? 8 : 4, Math.ceil(nonlandCount * (isCube ? 0.06 : 0.1)));
  const keywordCounts = new Map();
  for (const c of nonland) {
    for (const k of listOf(c.keywords)) {
      if (!IGNORED_KEYWORDS.has(k)) keywordCounts.set(k, (keywordCounts.get(k) || 0) + qtyOf(c));
    }
  }
  const keywords = [...keywordCounts]
    .filter(([k, n]) => n >= themeMin || (commanderText && new RegExp(`\\b${escapeRe(k)}\\b`, 'i').test(commanderText) && n >= 2))
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);

  const themes = [];
  for (const theme of THEMES) {
    let count = 0;
    let payoffs = 0;
    for (const c of nonland) {
      if (themeMatches(theme, c)) count += qtyOf(c);
      if (theme.re.test(textOf(c))) payoffs += qtyOf(c);
    }
    const named = commanderText && theme.re.test(commanderText);
    // Type themes need cards that care, not just a pile of mana rocks
    if (theme.type && payoffs < 3 && !named) continue;
    if (count >= themeMin || (named && count >= 2)) themes.push({ id: theme.id, label: theme.label, count, fromCommander: !!named });
  }
  themes.sort((a, b) => b.fromCommander - a.fromCommander || b.count - a.count);

  const roles = new Map();
  for (const c of nonland) {
    for (const r of detectRoles(c)) roles.set(r, (roles.get(r) || 0) + qtyOf(c));
  }

  return {
    id: deck.id,
    name: deck.name,
    format: deck.format || null,
    isCube,
    rules,
    colors: isCube ? null : identity.colors,
    commander: rules?.commander ? identity.names : [],
    names: new Set((cards || []).map((c) => c.name)),
    tribes,
    keywords,
    themes,
    roles,
    size: nonlandCount,
  };
}

/** A card pays off a theme (its text) or, for type themes like artifacts, simply is one. */
function themeMatches(theme, card) {
  return theme.re.test(textOf(card)) || (!!theme.type && theme.type.test(frontType(card)));
}

function safeJson(value) {
  try {
    return JSON.parse(value);
  } catch {
    return {};
  }
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Does a new card fit a deck? Null when it doesn't; otherwise { score, reasons, summary }.
 * reasons: [{ kind: 'tribe' | 'keyword' | 'theme' | 'role', label }]
 */
export function scoreCard(card, profile) {
  if (!card || profile.names.has(card.name) || isBasicLand(card)) return null;
  if (profile.rules && !allowedIn(card, profile.rules)) return null;
  if (profile.colors && !fitsIdentity(card, profile.colors)) return null;
  // A colorless-identity deck with no colors yet takes anything; an empty deck has no profile
  if (!profile.size) return null;

  const reasons = [];
  let score = 0;
  let specific = false;
  const text = textOf(card);
  const subtypes = listOf(card.subtypes);
  const changeling = /\bchangeling\b/i.test(listOf(card.keywords).join(' ')) || /is every creature type/i.test(text);

  for (const tribe of profile.tribes) {
    const isOne = (isCreatureish(card) && (subtypes.includes(tribe.type) || changeling)) || mentions(text, tribe.type);
    if (!isOne) continue;
    reasons.push({ kind: 'tribe', label: tribe.type });
    score += WEIGHTS.tribe;
    specific = true;
    break; // one tribe is reason enough
  }

  const cardKeywords = new Set(listOf(card.keywords));
  let kw = 0;
  for (const k of profile.keywords) {
    if (kw >= 2) break;
    if (!cardKeywords.has(k.name)) continue;
    reasons.push({ kind: 'keyword', label: k.name.toLowerCase() });
    score += WEIGHTS.keyword;
    specific = true;
    kw++;
  }

  let th = 0;
  for (const t of profile.themes) {
    if (th >= 2) break;
    const theme = THEMES.find((x) => x.id === t.id);
    if (!theme || !themeMatches(theme, card)) continue;
    reasons.push({ kind: 'theme', label: theme.label });
    score += WEIGHTS.theme;
    specific = true;
    th++;
  }

  if (!specific) return null;

  // Roles the deck already leans on, best supported first
  const restated = new Set(reasons.filter((r) => r.kind === 'theme').map((r) => ROLE_FOR_THEME[THEMES.find((t) => t.label === r.label)?.id]));
  const cardRoles = [...detectRoles(card)].filter((r) => r !== 'threat' && !restated.has(r) && (profile.roles.get(r) || 0) >= 3);
  cardRoles.sort((a, b) => (profile.roles.get(b) || 0) - (profile.roles.get(a) || 0));
  if (cardRoles.length) {
    reasons.push({ kind: 'role', label: ROLE_LABELS[cardRoles[0]] || cardRoles[0] });
    score += WEIGHTS.role;
  }

  if (score < (profile.isCube ? MIN_SCORE_CUBE : MIN_SCORE)) return null;
  return { score, reasons, summary: fitSummary(reasons, profile) };
}

// Roles that say the same thing as a theme, so a reason isn't listed twice
const ROLE_FOR_THEME = { tokens: 'tokens', sacrifice: 'sac-outlet', graveyard: 'recursion' };

const ROLE_LABELS = {
  removal: 'removal', sweeper: 'sweeper', counter: 'counterspell', discard: 'discard', 'graveyard-hate': 'graveyard hate',
  draw: 'card advantage', ramp: 'ramp', tutor: 'tutor', tokens: 'token maker', recursion: 'recursion',
  'sac-outlet': 'sacrifice outlet', reach: 'reach',
};

/** "Goblin, haste: fits Krenko Goblins (tribal Goblins)" */
export function fitSummary(reasons, profile) {
  const words = reasons.map((r) => r.label);
  const tribe = reasons.find((r) => r.kind === 'tribe');
  const lead = words.length ? `${words[0].charAt(0).toUpperCase()}${words[0].slice(1)}${words.length > 1 ? `, ${words.slice(1).join(', ')}` : ''}` : '';
  return `${lead}: fits ${profile.name}${tribe ? ` (tribal ${plural(tribe.label)})` : ''}`;
}

/** Score cards against decks. Returns cards that fit at least one, best fits first. */
export function matchNewCards(cards, profiles, { perDeck = 15 } = {}) {
  const byCard = new Map();
  for (const profile of profiles) {
    const fits = [];
    for (const card of cards) {
      const fit = scoreCard(card, profile);
      if (fit) fits.push({ card, fit });
    }
    // Keep each deck's best few, so one broad cube can't bury the list
    fits.sort((a, b) => b.fit.score - a.fit.score || String(a.card.name).localeCompare(String(b.card.name)));
    for (const { card, fit } of fits.slice(0, perDeck)) {
      if (!byCard.has(card.name)) byCard.set(card.name, { card, fits: [] });
      byCard.get(card.name).fits.push({ deck_id: profile.id, deck_name: profile.name, format: profile.format, ...fit });
    }
  }
  const out = [...byCard.values()];
  for (const entry of out) entry.fits.sort((a, b) => b.score - a.score);
  out.sort((a, b) => b.fits[0].score - a.fits[0].score || b.fits.length - a.fits.length || String(a.card.name).localeCompare(String(b.card.name)));
  return out;
}

