/**
 * Mana base packages: for a deck and a budget tier, the land set that scores best on the mana base
 * health checks (shared/manabaseHealth.js evaluateManabase, the same score the Health view shows)
 * within that tier's price limits, with what it costs, what you'd have to buy, and what goes in and
 * out of the deck.
 *
 * Land pool. Lands are read from their types and rules text (classifyLand), not a hand list: what
 * colors they make for this deck, whether they enter tapped always / sometimes / never, and which
 * cycle they belong to (fetch, shock, original dual, check, pain, fast, slow, battle, surveil,
 * triome, filter, bounce, pathway, horizon, snarl, gain, scry, gate, rainbow...). The cycle is for
 * display and for the quality tie-break (LAND_CYCLES); the score comes from the scorer.
 * Only "fixers" go in the pool: lands whose every ability is about making mana (enters tapped
 * unless..., pay life, fetch, cycling, scry, gain 1 life, bounce a land). Lands that do something
 * else (creature lands, Cavern of Souls, Bojuka Bog, depletion and sacrifice lands, lands whose
 * mana has spending restrictions) are "special": never added, and kept when the deck already plays
 * them unless the user asks to swap them too. Mana rocks are left out: this is about lands.
 *
 * Tiers (PACKAGE_TIERS) cap the price of each land and the package's total. Defaults, in dollars:
 *
 *   tier        per land    total, Commander   total, 60-card
 *   Economy     $1          $25                $20
 *   Budget      $5          $80                $60
 *   Optimized   $20         $300               $250
 *   Premium     $75         $1,000             $800
 *   No limit    none        none               none
 *
 * Builder (searchPackage). Land count: the deck's current count, or Karsten's target from the
 * land-count check (a different count changes the deck's size; the panel says how many spells to
 * cut or add). Then greedily, one land (one copy) at a time: every distinct kind of candidate
 * (same colors for this deck, same tapped behavior, same land types and fetch targets: the scorer
 * can't tell those apart) is tried in place of a basic, the deck rescored, and the best gain kept,
 * until nothing gains. A second pass adds more good untapped lands in place of basics as long as
 * the score doesn't drop (No limit and Premium buy the best lands even past the point where the
 * score is maxed). The rest is basics, shared between the colors in proportion to their pips
 * (D'Hondt), using the basics the deck already plays (snow stays snow).
 * With "prefer lands I own", owned copies that no other deck holds (plus the ones this deck holds)
 * cost $0 against the budget and ignore the per-land cap.
 *
 * Pure, no DOM: the server feeds it the deck, the land pool with prices and ownership.
 */
import { manabaseHealth, evaluateManabase, withLandBase } from './manabaseHealth.js';
import { analyzeManaBase, splitDeck, isLandDrop, landFace, landProduction } from './manaMath.js';
import { isLand, rulesText, cardFaces } from './cardRoles.js';
import { entersTapped } from './healthRoles.js';
import { colorIdentityOf, isBasicLand } from './formats.js';
import { rateAtLeast } from './healthScale.js';

export const PACKAGE_TIERS = [
  { id: 'economy', label: 'Economy', perLand: 1, total: { commander: 25, constructed: 20 }, note: 'Bulk lands: guildgates, gain lands, tapped duals' },
  { id: 'budget', label: 'Budget', perLand: 5, total: { commander: 80, constructed: 60 }, note: 'Cheap untapped duals where they exist' },
  { id: 'optimized', label: 'Optimized', perLand: 20, total: { commander: 300, constructed: 250 }, note: 'Shocks, checks, pain and fast lands' },
  { id: 'premium', label: 'Premium', perLand: 75, total: { commander: 1000, constructed: 800 }, note: 'Fetches, shocks and the best untapped duals' },
  { id: 'nolimit', label: 'No limit', perLand: null, total: null, note: 'The best lands, whatever they cost' },
];
export const TIER_IDS = PACKAGE_TIERS.map((t) => t.id);

/**
 * Land cycles: label and a quality from 0 to 100 used to rank lands the scorer rates the same
 * (a shock and a check land both count as untapped duals there). Deck Lotus's own ordering.
 */
export const LAND_CYCLES = {
  basic: { label: 'Basic', quality: 60 },
  dual: { label: 'Original dual', quality: 100 },
  fetch: { label: 'Fetch land', quality: 95 },
  'basic-fetch': { label: 'Basic fetch', quality: 50 },
  shock: { label: 'Shock land', quality: 92 },
  rainbow: { label: 'Any color', quality: 84 },
  pathway: { label: 'Pathway', quality: 84 },
  check: { label: 'Check land', quality: 84 },
  snarl: { label: 'Snarl', quality: 82 },
  horizon: { label: 'Horizon land', quality: 82 },
  pain: { label: 'Pain land', quality: 80 },
  fast: { label: 'Fast land', quality: 78 },
  slow: { label: 'Slow land', quality: 78 },
  battle: { label: 'Battle land', quality: 76 },
  filter: { label: 'Filter land', quality: 76 },
  triome: { label: 'Triome', quality: 74 },
  surveil: { label: 'Surveil land', quality: 70 },
  'typed-tapped': { label: 'Typed tapped dual', quality: 60 },
  bounce: { label: 'Bounce land', quality: 62 },
  cycling: { label: 'Cycling dual', quality: 58 },
  thriving: { label: 'Thriving land', quality: 56 },
  tri: { label: 'Tapped tri-land', quality: 54 },
  scry: { label: 'Scry land', quality: 54 },
  gain: { label: 'Gain land', quality: 50 },
  gate: { label: 'Guildgate', quality: 46 },
  'untapped-dual': { label: 'Untapped dual', quality: 76 },
  crowd: { label: 'Multiplayer dual', quality: 82 },
  conditional: { label: 'Conditional dual', quality: 50 },
  'tapped-dual': { label: 'Tapped dual', quality: 48 },
  mono: { label: 'Mono-color', quality: 40 },
  colorless: { label: 'Colorless', quality: 20 },
  utility: { label: 'Utility land', quality: 30 },
};

/** "Enters tapped unless" conditions that hold most of the time: the land cycles players run. */
const KNOWN_UNTAPPED = [
  /you may pay 2 life/,
  /unless you control an? (?:plains|island|swamp|mountain|forest) or an? (?:plains|island|swamp|mountain|forest)/,
  /unless you control two or (?:fewer|more) other lands/,
  /unless you control two or more basic lands/,
  /you may reveal an? (?:plains|island|swamp|mountain|forest) or (?:an? )?(?:plains|island|swamp|mountain|forest) card/,
  /unless it's your first, second, or third turn/,
];

const BASIC_TYPES = { W: 'Plains', U: 'Island', B: 'Swamp', R: 'Mountain', G: 'Forest' };
const TYPE_COLOR = Object.fromEntries(Object.entries(BASIC_TYPES).map(([c, t]) => [t, c]));
const COLORS = ['W', 'U', 'B', 'R', 'G'];

const qtyOf = (c) => Math.max(0, Number(c.quantity ?? 1) || 0);
const round2 = (v) => Math.round(v * 100) / 100;
const isRealLand = (c) => isLand(c); // front face is a land; modal spell/lands stay with the spells

/**
 * Ability lines that are only about making mana. A land whose every line is one of these is a
 * "fixer"; anything else makes it special. Matched against rulesText(): lower case, reminder text
 * gone, the card's name as "~".
 */
const FIXING_LINES = [
  /^$/,
  /^\{t\}(?:, pay \d+ life)?: add [^.]*\.?$/,
  /^\{[wubrg]\/[wubrg]\}, \{t\}: add [^.]*\.?$/,
  /^~ enters(?: the battlefield)? tapped[^.]*\.?$/,
  /^\{t\}, remove a charge counter from ~: add one mana of any color\.?$/,
  /^activate only if you control an? (?:plains|island|swamp|mountain|forest)(?: or an? (?:plains|island|swamp|mountain|forest))?\.?$/,
  /^when ~ enters(?: the battlefield)?, sacrifice it unless you pay \{1\}\.?$/,
  /^\{4\}, \{t\}: scry 1\.?$/,
  /^as (?:~|it) enters(?: the battlefield)?, (?:you may pay \d life|you may reveal [^.]*|choose a color[^.]*)\.?$/,
  /^if you don't, (?:~|it) enters(?: the battlefield)? tapped\.?$/,
  /^when ~ enters(?: the battlefield)?, (?:return a land you control to its owner's hand|you gain 1 life|scry 1|surveil 1)\.?$/,
  /^(?:\{1\}, )?\{t\}(?:, pay \d life)?, sacrifice ~: search your library for [^.]*\.?$/,
  /^then if you control four or more lands, untap that land\.?$/,
  /^\{1\}, \{t\}, sacrifice ~: draw a card\.?$/,
  /^(?:basic land)?cycling \{[^}]+\}(?:\{[^}]+\})*$/,
  /^whenever ~ becomes tapped, it deals 1 damage to you\.?$/,
  /^~ deals \d damage to you\.?$/,
];

/** rulesText(), with current Oracle wording ("this land enters tapped") read like the old ("~ enters tapped"). */
function landText(card) {
  return rulesText(card).replace(/\bthis land\b/g, '~');
}

/** Is every ability on this land face about making mana? */
export function isFixingText(text) {
  const lines = String(text || '').toLowerCase().replace(/\bthis land\b/g, '~').split('\n').map((l) => l.trim()).filter(Boolean);
  // "{T}: Add {G}. ~ deals 1 damage to you." and multi-sentence lines: judge sentence by sentence
  return lines.every((line) => FIXING_LINES.some((re) => re.test(line))
    || line.split(/(?<=\.)\s+/).every((s) => FIXING_LINES.some((re) => re.test(s.trim()))));
}

/**
 * What a land does for colors.
 * @param card  { name, type_line, oracle_text, layout, color_identity }
 * @param ctx.colors  the deck's colors (['W','U'...]); ctx.commander: is it a Commander deck
 * @returns {{ cycle, label, quality, produces: string[], anyColor, fetch, fetchTypes, basicTypes,
 *   tapped: 'always'|'sometimes'|'never', special: boolean, basic: boolean }}
 *   produces: the deck's colors this land can make (fetches: what they can find; "any color": all)
 */
export function classifyLand(card, { colors = COLORS, commander = false } = {}) {
  const face = landFace(card) || { type: card.type_line || '', text: card.oracle_text || '' };
  const type = face.type || '';
  const prod = landProduction(face);
  const text = landText({ ...card, oracle_text: face.text });
  const basic = isBasicLand({ type_line: type });
  const basicTypes = Object.keys(TYPE_COLOR).filter((t) => new RegExp(`\\b${t}\\b`).test(type));
  const tapped = entersTapped(card) ? 'always' : /\benters(?: the battlefield)? tapped\b/.test(text) ? 'sometimes' : 'never';
  const deckColors = colors?.length ? colors : [];
  const commanderOnly = /commander's color identity/.test(text);
  const anyColor = prod.anyColor && !(commanderOnly && !commander);
  const fetchTypes = prod.fetchTypes || [];
  const fetch = fetchTypes.length > 0 || prod.fetchBasic;

  const made = new Set();
  for (const c of prod.colors) if (c !== 'C') made.add(c);
  if (anyColor) deckColors.forEach((c) => made.add(c));
  for (const t of fetchTypes) if (TYPE_COLOR[t]) made.add(TYPE_COLOR[t]);
  if (prod.fetchBasic) deckColors.forEach((c) => made.add(c));
  const produces = COLORS.filter((c) => made.has(c) && deckColors.includes(c));

  const { front, back } = cardFaces(card);
  // Pathways: a land on each face (the back's type isn't always stored; its mana ability shows it)
  const pathway = card.layout === 'modal_dfc' && /\bLand\b/.test(front.type) && !!back
    && (/\bLand\b/.test(back.type || '') || (!back.type && /\{T\}: Add \{[WUBRG]\}/.test(back.text)));
  const special = !basic && !(isFixingText(text) && (!pathway || isFixingText(landText({ ...card, oracle_text: back?.text || '' }))))
    || /\bspend this mana only\b|\bany color among\b/.test(text);
  // A land that enters tapped "unless ..." is only as good as the condition. The mana base checks
  // count every such land as untapped, so lands whose condition isn't one of the known cycles
  // (a player at 13 life, controlling a planeswalker) are marked as often tapped, and the package
  // search treats them as tapped.
  const knownCondition = KNOWN_UNTAPPED.some((re) => re.test(text)) || (commander && /two or more opponents/.test(text));
  // Fetches that put the land in tapped (Evolving Wilds) give their mana a turn late too
  const hiddenTapped = (tapped === 'sometimes' && !knownCondition) || (fetch && /onto the battlefield tapped|landcycling/.test(text));

  let cycle;
  if (basic) cycle = 'basic';
  else if (pathway) cycle = 'pathway';
  else if (fetch) cycle = fetchTypes.length >= 2 && /pay 1 life, sacrifice ~/.test(text) ? 'fetch' : prod.fetchBasic && /pay 1 life|\{t\}, sacrifice ~: search your library for a basic land card\. put it onto the battlefield, then/.test(text) ? 'fetch' : 'basic-fetch';
  else if (basicTypes.length >= 3) cycle = 'triome';
  else if (basicTypes.length === 2) {
    if (!text.trim()) cycle = 'dual';
    else if (/you may pay 2 life/.test(text)) cycle = 'shock';
    else if (/\bsurveil 1\b/.test(text)) cycle = 'surveil';
    else if (/two or more basic lands/.test(text)) cycle = 'battle';
    else if (/\bcycling\b/.test(text)) cycle = 'cycling';
    else cycle = tapped === 'always' ? 'typed-tapped' : hiddenTapped ? 'conditional' : 'untapped-dual';
  } else if (/\byou may reveal an? (?:plains|island|swamp|mountain|forest) or (?:an? )?(?:plains|island|swamp|mountain|forest) card from your hand\b/.test(text)) cycle = 'snarl';
  else if (/two or more opponents/.test(text) && produces.length >= 2) cycle = commander ? 'crowd' : 'conditional';
  else if (/unless you control an? (?:plains|island|swamp|mountain|forest) or an? /.test(text)) cycle = 'check';
  else if (/unless you control two or fewer other lands/.test(text)) cycle = 'fast';
  else if (/unless you control two or more other lands/.test(text)) cycle = 'slow';
  else if (/two or more basic lands/.test(text)) cycle = 'battle';
  else if (/return a land you control to its owner's hand/.test(text)) cycle = 'bounce';
  else if (/\{[wubrg]\/[wubrg]\}, \{t\}: add/.test(text)) cycle = 'filter';
  else if (/pay 1 life: add/.test(text) && /sacrifice ~: draw a card/.test(text)) cycle = 'horizon';
  else if (/\bchoose a color\b/.test(text)) cycle = 'thriving';
  else if (/\bGate\b/.test(type) && produces.length >= 2) cycle = 'gate';
  else if (anyColor) cycle = 'rainbow';
  else if (/deals 1 damage to you/.test(text) && produces.length >= 2) cycle = 'pain';
  else if (prod.colors.filter((c) => c !== 'C').length >= 3) cycle = 'tri';
  else if (/you gain 1 life/.test(text) && produces.length >= 2) cycle = 'gain';
  else if (/\bscry 1\b/.test(text) && produces.length >= 2) cycle = 'scry';
  else if (/\bcycling\b/.test(text) && prod.colors.length >= 2) cycle = 'cycling';
  else if (prod.colors.filter((c) => c !== 'C').length >= 2) cycle = tapped === 'always' ? 'tapped-dual' : hiddenTapped ? 'conditional' : 'untapped-dual';
  else if (special) cycle = 'utility';
  else if (prod.colors.some((c) => c !== 'C')) cycle = 'mono';
  else cycle = 'colorless';
  if (special && !basic && !['pathway'].includes(cycle) && cycle !== 'utility') cycle = 'utility';

  const info = LAND_CYCLES[cycle] || LAND_CYCLES.utility;
  let quality = info.quality;
  if ((tapped === 'always' || hiddenTapped) && quality > 62 && cycle !== 'triome') quality = 62;
  if (cycle === 'rainbow' && commanderOnly) quality = 98; // Command Tower
  else if (cycle === 'rainbow' && deckColors.length <= 2) quality = 60; // pain or conditions for what a dual does
  return { cycle, label: info.label, quality, produces, anyColor, fetch, fetchTypes, basicTypes, tapped, hiddenTapped, special, basic };
}

/** The deck's colors: the commanders' color identity, or the colors of its nonland cards. */
export function deckColors(cards, { commander } = {}) {
  const { library, commanders } = splitDeck(cards);
  const set = new Set();
  if (commander && commanders.length) commanders.forEach((c) => colorIdentityOf(c).forEach((k) => set.add(k)));
  else library.filter((c) => !isLandDrop(c)).forEach((c) => colorIdentityOf(c).forEach((k) => set.add(k)));
  return COLORS.filter((c) => set.has(c));
}

/** Tier limits with the user's overrides: { perLand, total } (null = no limit). */
export function tierLimits(tierId, { commander = true, overrides = null } = {}) {
  const tier = PACKAGE_TIERS.find((t) => t.id === tierId);
  if (!tier) throw new Error(`Unknown tier: ${tierId}`);
  const o = overrides?.[tierId] || {};
  const num = (v, d) => (v === null || v === '' || v === undefined ? d : Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : d);
  const base = { perLand: tier.perLand, total: tier.total ? tier.total[commander ? 'commander' : 'constructed'] : null };
  return { perLand: 'perLand' in o ? (o.perLand === null ? null : num(o.perLand, base.perLand)) : base.perLand, total: 'total' in o ? (o.total === null ? null : num(o.total, base.total)) : base.total };
}

/**
 * What the search maximises: the mana base score, unrounded, with the colored-costs check made
 * smooth. That check counts the spells that reach Karsten's 90%, so adding one dual often changes
 * nothing until several have gone in, and a greedy search stalls on the plateau. Here half the
 * check's points come from a smooth version where each spell earns (chance / 90%)^12 instead of
 * 0 or 1: the same at 90% and above, and rising towards it.
 * The bands are the check's own (shared/manabaseHealth.js, check 2).
 */
function searchScore(report, cards, freeMulligan) {
  let sum = 0;
  let weight = 0;
  for (const c of report.checks) {
    if (c.applies === false || c.points == null) continue;
    const w = c.weight ?? 1;
    // Half the check as scored, half smooth: the gradient to climb with, and the real payoff
    const points = c.id === 'colored-costs' ? (c.points + softColoredCosts(cards, freeMulligan)) / 2 : c.points;
    sum += points * w;
    weight += w;
  }
  return weight ? sum / weight : 0;
}

function softColoredCosts(cards, freeMulligan) {
  const mb = analyzeManaBase(cards, { onDraw: false, freeMulligan });
  const worst = new Map();
  for (const req of mb.requirements) {
    for (const c of req.cards) {
      const prev = worst.get(c.name);
      worst.set(c.name, { quantity: c.quantity, p: Math.min(prev?.p ?? 1, req.probability) });
    }
  }
  let total = 0;
  let credit = 0;
  for (const { quantity, p } of worst.values()) {
    total += quantity;
    credit += quantity * Math.min(1, p / 0.9) ** 12;
  }
  return rateAtLeast(total ? credit / total : 1, { strength: 0.95, adequate: 0.85, caution: 0.65 }).points;
}

/** The mana base score before rounding (shared/healthScale.js weightedScore). */
function rawScore(report) {
  let sum = 0;
  let weight = 0;
  for (const c of report.checks) {
    if (c.applies === false || c.points == null) continue;
    const w = c.weight ?? 1;
    sum += c.points * w;
    weight += w;
  }
  return weight ? sum / weight : null;
}

// A package has to beat the deck's lands by this much (unrounded) to be offered
export const MIN_GAIN = 1;

// What an often-tapped land costs the search, in score points: about what the tapped-lands check
// takes off for one land that always enters tapped
const HIDDEN_TAPPED_PENALTY = 0.35;

/** Colored pips of the deck's spells and commanders, per color. */
function pipDemand(cards) {
  const mb = analyzeManaBase(cards);
  const out = Object.fromEntries(COLORS.map((c) => [c, 0]));
  for (const row of mb.colors) if (row.color in out) out[row.color] = row.pips;
  return out;
}

/**
 * Split `count` basics between colors: D'Hondt on pip demand against the sources the other lands
 * already give, so each color's share of sources follows its share of pips.
 */
export function allocateBasics(count, { demand, sources = {}, colors }) {
  const out = Object.fromEntries(colors.map((c) => [c, 0]));
  if (count <= 0 || !colors.length) return out;
  const totalDemand = colors.reduce((s, c) => s + (demand[c] || 0), 0);
  const weight = (c) => (totalDemand ? (demand[c] || 0) / totalDemand : 1 / colors.length);
  for (let i = 0; i < count; i++) {
    let best = null;
    let bestValue = -Infinity;
    for (const c of colors) {
      if (!weight(c) && totalDemand) continue;
      const value = weight(c) / ((sources[c] || 0) + out[c] + 1);
      if (value > bestValue) {
        bestValue = value;
        best = c;
      }
    }
    if (!best) best = colors[0];
    out[best]++;
  }
  return out;
}

/**
 * Prepare a land pool for a deck: classify each candidate, keep fixers that make at least two of
 * the deck's colors (any color and fetches included), inside its colors.
 * @param pool  [{ card_id, name, type_line, oracle_text, layout, color_identity, price, usable }]
 *   usable: owned copies this deck could use (free + held by this deck)
 */
export function prepareLandPool(pool, { colors, commander }) {
  const out = [];
  const seen = new Set();
  for (const card of pool || []) {
    if (!card || seen.has(card.name) || isBasicLand(card) || !isRealLand(card)) continue;
    const info = classifyLand(card, { colors, commander });
    if (info.special || info.basic) continue;
    const identity = colorIdentityOf(card);
    if (identity.some((c) => !colors.includes(c))) continue;
    if (info.produces.length < 2) continue;
    // A fetch is worth it when it finds two of your colors
    if (info.fetch && !info.anyColor && info.fetchTypes.length && info.fetchTypes.filter((t) => colors.includes(TYPE_COLOR[t])).length < 2) continue;
    seen.add(card.name);
    out.push({ ...card, info });
  }
  return out;
}

/** What the scorer sees of a land: lands with the same signature score the same. */
function signature(c) {
  const i = c.info;
  return `${i.produces.join('')}|${i.tapped === 'always' ? 'T' : i.hiddenTapped ? 'H' : 'U'}|${i.basicTypes.join(',')}|${i.fetch ? `F${i.fetchTypes.join(',') || 'basic'}` : ''}|${i.anyColor ? 'A' : ''}`;
}

const landRow = (card, quantity) => ({
  card_id: card.card_id ?? null,
  name: card.name,
  type_line: card.type_line,
  oracle_text: card.oracle_text,
  layout: card.layout,
  mana_cost: card.mana_cost || '',
  cmc: card.cmc || 0,
  color_identity: card.color_identity,
  quantity,
});

/**
 * The deck's land drops split into what a package replaces and what it keeps.
 * @returns {{ swappable: [], kept: [], mdfc: [] }} deck rows
 */
export function splitDeckLands(cards, { colors, commander, swapUtility = false }) {
  const { library } = splitDeck(cards);
  const swappable = [];
  const kept = [];
  const mdfc = [];
  for (const c of library) {
    if (!isLandDrop(c)) continue;
    if (!isRealLand(c)) {
      mdfc.push(c);
      continue;
    }
    const info = classifyLand(c, { colors, commander });
    // Kept: lands that do something besides fixing (Bojuka Bog, creature lands) and nonbasics that
    // don't fix two of your colors (Ancient Tomb, Gaea's Cradle, a Desert): they're there on purpose
    const fixer = !info.special && (info.produces.length >= 2 || (colors.length <= 1 && info.produces.length >= 1 && info.cycle !== 'mono'));
    if (!swapUtility && !info.basic && !fixer && info.cycle !== 'pathway') kept.push({ ...c, info });
    else swappable.push({ ...c, info });
  }
  return { swappable, kept, mdfc };
}

/**
 * Build one package.
 *
 * @param ctx.cards    deck rows (mainboard and commanders) with card data and card_id
 * @param ctx.pool     prepareLandPool() output, each with price (per copy, null unknown) and usable
 * @param ctx.basics   Map color → basic land card ({ card_id, name, type_line, oracle_text, price, usable }), plus 'C' for Wastes
 * @param ctx.commander, ctx.fullSize, ctx.copies (1 for singleton), ctx.colors
 * @param ctx.landCount the number of real lands to build (kept lands included)
 * @param ctx.kept     deck lands the package keeps
 * @param ctx.limits   { perLand, total }
 * @param ctx.preferOwned  owned copies cost $0 and ignore the per-land cap
 * @param ctx.deckLands  Map name → { card, n }: the deck's swappable lands (basics included), as
 *                       candidates with info, price and usable
 * @param ctx.keepDeckLands copies the deck already plays cost $0 and ignore the per-land cap, so a
 *                       cheap tier never downgrades a land the deck has; churn is then kept down:
 *                       added lands go back to deck lands wherever the score holds
 * @param ctx.searchTrials commander simulation games per candidate while searching (default 200)
 * @param ctx.memo     Map shared between tiers: land set key → raw score
 */
export function searchPackage(ctx) {
  const { cards, pool, basics, commander, fullSize, colors, landCount, kept, limits, preferOwned, demand } = ctx;
  const copies = ctx.copies || 1;
  const searchTrials = ctx.searchTrials || 200;
  const memo = ctx.memo || new Map();
  const slots = Math.max(0, landCount - kept.reduce((s, c) => s + qtyOf(c), 0));

  const deckLands = ctx.deckLands || new Map();
  const keepDeckLands = !!ctx.keepDeckLands;
  const deckN = (name) => deckLands.get(name)?.n || 0;
  // Copies that cost nothing: ones the deck already plays, and (asked for) ones you own
  const freeCopies = (card) => Math.max(keepDeckLands ? deckN(card.name) : 0, preferOwned ? card.usable || 0 : 0);
  const costOf = (card, nth) => {
    if (nth < freeCopies(card)) return 0;
    return card.price ?? null;
  };
  const allowed = (card, nth) => {
    if (nth < freeCopies(card)) return true;
    const cost = costOf(card, nth);
    if (cost == null) return false;
    return limits.perLand == null || cost <= limits.perLand + 1e-9;
  };

  const basicColors = colors.length ? colors.filter((c) => basics.has(c)) : basics.has('C') ? ['C'] : [];
  const sourcesOf = (chosen) => {
    const s = {};
    for (const { card, n } of chosen.values()) for (const c of card.info.produces) s[c] = (s[c] || 0) + n;
    return s;
  };
  const basicsFor = (chosen, count) => {
    if (!basicColors.length) return [];
    const split = colors.length ? allocateBasics(count, { demand, sources: sourcesOf(chosen), colors: basicColors }) : { C: count };
    return Object.entries(split).filter(([, n]) => n > 0).map(([c, n]) => ({ card: basics.get(c), n }));
  };
  const landsFor = (chosen) => {
    const nonbasic = [...chosen.values()].reduce((s, x) => s + x.n, 0);
    const rows = [...kept.map((k) => landRow(k, qtyOf(k))), ...[...chosen.values()].map(({ card, n }) => landRow(card, n))];
    for (const { card, n } of basicsFor(chosen, slots - nonbasic)) rows.push(landRow(card, n));
    return rows;
  };
  const keyOf = (rows) => rows.map((r) => `${r.name}:${r.quantity}`).sort().join('|');
  const evalOpts = { commander, fullSize, seed: 1 };
  const score = (chosen) => {
    const rows = landsFor(chosen);
    const key = keyOf(rows);
    if (memo.has(key)) return memo.get(key);
    const report = evaluateManabase(cards, rows, { ...evalOpts, trials: searchTrials });
    const hidden = [...chosen.values()].reduce((n, x) => n + (x.card.info.hiddenTapped ? x.n : 0), 0);
    const s = searchScore(report, withLandBase(cards, rows), commander) - HIDDEN_TAPPED_PENALTY * hidden;
    memo.set(key, s);
    return s;
  };
  const spentOf = (chosen) => {
    let s = 0;
    for (const { card, n } of chosen.values()) for (let i = 0; i < n; i++) s += costOf(card, i) || 0;
    return s;
  };
  const basicSpend = (chosen) => basicsFor(chosen, slots - [...chosen.values()].reduce((s, x) => s + x.n, 0))
    .reduce((s, { card, n }) => s + Math.max(0, n - freeCopies(card)) * (card.price || 0), 0);

  const chosen = new Map(); // name → { card, n }
  let best = score(chosen);
  const used = () => [...chosen.values()].reduce((s, x) => s + x.n, 0);
  // Commander decks keep some basics (basic-land fetches, Path to Exile, nonbasic hate); 60-card decks may go all in
  const maxNonbasic = colors.length <= 1 ? 0 : commander ? Math.min(slots, 6 + 6 * (colors.length - 1)) : slots;

  /** Candidates by signature: the best-quality land in each (cheapest among near-equals) that still fits. */
  const shortlist = (budgetLeft, minQuality = 0) => {
    const groups = new Map();
    for (const card of pool) {
      const n = chosen.get(card.name)?.n || 0;
      if (n >= copies) continue;
      if (!allowed(card, n)) continue;
      const cost = costOf(card, n);
      if (budgetLeft != null && cost > budgetLeft + 1e-9) continue;
      if (card.info.quality < minQuality) continue;
      const sig = signature(card);
      const g = groups.get(sig) || [];
      g.push({ card, cost });
      groups.set(sig, g);
    }
    const reps = [];
    for (const g of groups.values()) {
      const top = Math.max(...g.map((x) => x.card.info.quality));
      const near = g.filter((x) => x.card.info.quality >= top - 8);
      near.sort((a, b) => a.cost - b.cost || b.card.info.quality - a.card.info.quality || (a.card.edhrec_rank || 1e9) - (b.card.edhrec_rank || 1e9));
      // Without a budget, the best land; with one, the cheapest of the near-best
      const pick = budgetLeft == null ? [...g].sort((a, b) => b.card.info.quality - a.card.info.quality || a.cost - b.cost || (a.card.edhrec_rank || 1e9) - (b.card.edhrec_rank || 1e9))[0] : near[0];
      reps.push(pick);
    }
    // Most promising first: colors the deck is short of, then quality
    const src = sourcesOf(chosen);
    const totalDemand = colors.reduce((s, c) => s + (demand[c] || 0), 0) || 1;
    const need = (c) => (demand[c] || 0) / totalDemand / ((src[c] || 0) + 1);
    const surrogate = (x) => x.card.info.quality + 200 * x.card.info.produces.reduce((s, c) => s + need(c), 0) - (x.card.info.tapped === 'always' ? 15 : 0);
    return reps.sort((a, b) => surrogate(b) - surrogate(a)).slice(0, ctx.shortlist || 8);
  };

  const budgetLeft = () => (limits.total == null ? null : limits.total - spentOf(chosen) - basicSpend(chosen));
  const add = (card) => {
    const prev = chosen.get(card.name);
    chosen.set(card.name, { card, n: (prev?.n || 0) + 1 });
  };
  const drop = (card) => {
    const prev = chosen.get(card.name);
    if (prev.n <= 1) chosen.delete(card.name);
    else chosen.set(card.name, { card, n: prev.n - 1 });
  };

  // Pass 1: whatever raises the score most. When no single land does (an odd basic count
  // unbalancing the colors, a colored cost one source short), look two lands ahead.
  const tryAdd = (list) => {
    list.forEach(add);
    const left = budgetLeft();
    const over = left != null && left < -1e-9;
    const tooMany = list.some((c) => (chosen.get(c.name)?.n || 0) > copies);
    const s = over || tooMany || used() > Math.min(slots, maxNonbasic) ? -Infinity : score(chosen);
    [...list].reverse().forEach(drop);
    return s;
  };
  while (used() < Math.min(slots, maxNonbasic)) {
    let pick = null;
    let pickScore = best;
    const options = shortlist(budgetLeft());
    for (const { card } of options) {
      const s = tryAdd([card]);
      if (s > pickScore + 0.01) {
        pickScore = s;
        pick = [card];
      }
    }
    if (!pick) {
      const top = options.slice(0, 5).map((o) => o.card);
      for (let i = 0; i < top.length; i++) {
        for (let j = i; j < top.length; j++) {
          if (i === j && copies < 2) continue;
          const s = tryAdd([top[i], top[j]]);
          if (s > pickScore + 0.01) {
            pickScore = s;
            pick = [top[i], top[j]];
          }
        }
      }
    }
    if (!pick) break;
    pick.forEach(add);
    best = pickScore;
  }

  // Pass 2: more good untapped lands in place of basics while the score holds. Not when keeping
  // the deck's lands: that swaps the deck's basics for no gain in score
  if (ctx.fillQuality != null && !keepDeckLands) {
    while (used() < Math.min(slots, maxNonbasic)) {
      let pick = null;
      let pickScore = -Infinity;
      for (const { card } of shortlist(budgetLeft(), ctx.fillQuality)) {
        if (card.info.tapped === 'always') continue;
        add(card);
        const left = budgetLeft();
        const s = left != null && left < -1e-9 ? -Infinity : score(chosen);
        drop(card);
        if (s >= best - 0.05 && s > pickScore) {
          pickScore = s;
          pick = card;
        }
      }
      if (!pick) break;
      add(pick);
      best = Math.max(best, pickScore);
    }
  }

  if (keepDeckLands && deckLands.size) best = reduceChurn();

  return { lands: landsFor(chosen), chosen, spent: spentOf(chosen) + basicSpend(chosen), searchScore: best };

  /**
   * Fewer swaps for the same score. The search builds from nothing, so it can pick a land the deck
   * doesn't play where one it does would do as well. In turn:
   *  1. an added land the scorer can't tell from a deck land the package dropped (same colors, same
   *     tapped status, same types) becomes that deck land: the score can't change;
   *  2. an added land becomes a dropped deck land of some of the same colors when the score holds;
   *  3. an added land goes, for a basic, when the score holds.
   * "Holds": no more than 0.05 lower each time and 0.3 in all, well under a rounded point.
   */
  function reduceChurn() {
    const extra = (name) => (chosen.get(name)?.n || 0) - deckN(name);
    const added = () => [...chosen.values()].filter((x) => extra(x.card.name) > 0);
    const deckNonbasic = [...deckLands.values()].filter((d) => !d.card.info.basic && d.card.info)
      .sort((a, b) => b.card.info.quality - a.card.info.quality);
    const spare = (d) => d.n - (chosen.get(d.card.name)?.n || 0);
    // A deck land's card for `chosen`: the pool's entry when there is one, so names stay one key
    const swapIn = (d) => chosen.get(d.card.name)?.card || d.card;

    // 1. Same signature: free
    for (const d of deckNonbasic) {
      while (spare(d) > 0) {
        const a = added().find((x) => signature(x.card) === signature(d.card));
        if (!a) break;
        drop(a.card);
        add(swapIn(d));
      }
    }
    let now = score(chosen);
    let drift = 0;
    let evals = 0;
    const MAX_EVALS = 160;
    const holds = (s) => s >= now - 0.05 && drift + Math.max(0, now - s) <= 0.3;
    const accept = (s) => {
      drift += Math.max(0, now - s);
      now = s;
    };
    const fits = () => {
      const left = budgetLeft();
      return left == null || left >= -1e-9;
    };

    // 2. Some colors in common, scored
    for (const d of deckNonbasic) {
      while (spare(d) > 0 && evals < MAX_EVALS) {
        const cands = added()
          .filter((x) => x.card.info.produces.some((c) => d.card.info.produces.includes(c)))
          .sort((a, b) => Math.abs(a.card.info.quality - d.card.info.quality) - Math.abs(b.card.info.quality - d.card.info.quality));
        let swapped = false;
        for (const a of cands) {
          if (evals >= MAX_EVALS) break;
          drop(a.card);
          add(swapIn(d));
          evals++;
          const s = fits() ? score(chosen) : -Infinity;
          if (holds(s)) {
            accept(s);
            swapped = true;
            break;
          }
          drop(swapIn(d));
          add(a.card);
        }
        if (!swapped) break;
      }
    }

    // 3. Back to a basic: only when the deck's own basics would fill the slot
    const deckBasics = [...deckLands.values()].filter((d) => d.card.info?.basic).reduce((s, d) => s + d.n, 0);
    const basicsNow = () => slots - used();
    for (const a of added().sort((x, y) => x.card.info.quality - y.card.info.quality)) {
      let n = extra(a.card.name);
      while (n > 0 && basicsNow() < deckBasics && evals < MAX_EVALS) {
        drop(a.card);
        evals++;
        const s = fits() ? score(chosen) : -Infinity;
        if (!holds(s)) {
          add(a.card);
          break;
        }
        accept(s);
        n--;
      }
    }
    return now;
  }
}

/**
 * Everything the Mana base packages panel shows for a deck.
 *
 * @param input.cards     deck rows (any boards) with card data, card_id, quantity, is_commander,
 *                        owned_quantity (copies this deck holds)
 * @param input.pool      candidate lands: [{ card_id, name, type_line, oracle_text, layout,
 *                        color_identity, edhrec_rank, price, usable }], already legal in the format
 * @param input.basics    [{ card_id, name, type_line, oracle_text, price, usable }]: the basics to use
 * @param input.commander, input.fullSize, input.copies (1 singleton, 4 otherwise)
 * @param input.options   { landCount: 'current' (default) | 'karsten', preferOwned, swapUtility, limits: { [tier]: { perLand, total } },
 *                          tiers: [ids], trials (final scoring, default 10000), searchTrials }
 */
export function buildManaPackages(input) {
  const options = input.options || {};
  const commander = !!input.commander;
  const main = (input.cards || []).filter((c) => (c.board_type || (c.is_sideboard ? 'sideboard' : 'mainboard')) === 'mainboard' && qtyOf(c) > 0);
  const colors = input.colors || deckColors(main, { commander });
  const fullSize = input.fullSize || (commander ? 99 : 60);
  const copies = input.copies || (commander ? 1 : 4);
  const trials = options.trials || 10000;
  const evalOpts = { commander, fullSize, seed: 1, trials };

  const current = manabaseHealth(main, evalOpts);
  const landCheck = current.checks.find((c) => c.id === 'land-count');
  const { swappable, kept, mdfc } = splitDeckLands(main, { colors, commander, swapUtility: !!options.swapUtility });
  const mdfcCount = mdfc.reduce((s, c) => s + qtyOf(c), 0);
  const currentReal = swappable.reduce((s, c) => s + qtyOf(c), 0) + kept.reduce((s, c) => s + qtyOf(c), 0);
  const karsten = landCheck?.targetValue != null ? Math.max(0, Math.round(landCheck.targetValue - 0.5 * mdfcCount)) : currentReal;
  const landCount = options.landCount === 'karsten' ? karsten : currentReal;

  const pool = prepareLandPool(input.pool, { colors, commander });
  // Basics by color: the deck's own basic for a color first (snow stays snow)
  const basics = new Map();
  for (const b of [...swappable.filter((c) => c.info.basic), ...(input.basics || [])]) {
    const prod = landProduction(landFace(b) || { type: b.type_line || '', text: b.oracle_text || '' });
    const color = prod.colors.find((c) => c !== 'C') || (prod.colors.includes('C') ? 'C' : null);
    if (!color || basics.has(color)) continue;
    const fromInput = (input.basics || []).find((x) => x.name === b.name);
    basics.set(color, { ...b, ...(fromInput || {}), card_id: b.card_id ?? fromInput?.card_id ?? null });
  }
  const demand = pipDemand(main);
  const memo = new Map();
  const tiers = (options.tiers?.length ? options.tiers : TIER_IDS).filter((id) => TIER_IDS.includes(id));

  const priceOf = new Map([...(input.pool || []), ...(input.basics || [])].map((c) => [c.name, c]));
  const currentByName = new Map();
  for (const c of [...swappable, ...kept]) currentByName.set(c.name, (currentByName.get(c.name) || 0) + qtyOf(c));

  const keepDeckLands = options.keepDeckLands !== false;
  // The deck's swappable lands as candidates: the pool's entry where there is one (price, owned
  // copies), else the deck row; basics included, so their copies are free too
  const deckLands = new Map();
  for (const c of swappable) {
    const prev = deckLands.get(c.name);
    if (prev) {
      prev.n += qtyOf(c);
      continue;
    }
    const fromPool = pool.find((p) => p.name === c.name);
    const basicCard = c.info.basic ? [...basics.values()].find((b) => b.name === c.name) : null;
    const card = fromPool || (basicCard ? { ...basicCard, info: c.info } : { ...c, usable: c.owned_quantity || 0 });
    deckLands.set(c.name, { card, n: qtyOf(c) });
  }

  const describe = (tierId, result, limits) => {
    const report = evaluateManabase(main, result.lands, evalOpts);
    const keptNames = new Set(kept.map((k) => k.name));
    const rows = new Map();
    for (const l of result.lands) {
      const prev = rows.get(l.name);
      rows.set(l.name, { ...l, quantity: (prev?.quantity || 0) + l.quantity });
    }
    let value = 0;
    let buy = 0;
    let budget = 0;
    let added = 0;
    let removed = 0;
    let ownedCopies = 0;
    const lands = [...rows.values()].map((l) => {
      const src = priceOf.get(l.name) || {};
      const deckRow = main.find((c) => c.name === l.name);
      const info = classifyLand({ ...l }, { colors, commander });
      const price = src.price ?? deckRow?.price ?? null;
      const usable = src.usable ?? 0;
      const have = currentByName.get(l.name) || 0;
      const isKept = keptNames.has(l.name);
      const own = Math.min(l.quantity, usable);
      // To buy: copies going in that you don't own. Copies the deck already plays aren't a cost of the change
      const toBuy = Math.max(0, l.quantity - Math.max(have, usable));
      if (!isKept) {
        value += (price || 0) * l.quantity;
        buy += (price || 0) * toBuy;
        const free = Math.max(keepDeckLands ? have : 0, options.preferOwned ? usable : 0);
        budget += (price || 0) * Math.max(0, l.quantity - free);
        ownedCopies += own;
      }
      if (l.quantity > have) added += l.quantity - have;
      return {
        card_id: l.card_id ?? src.card_id ?? deckRow?.card_id ?? null,
        name: l.name,
        quantity: l.quantity,
        change: l.quantity - have,
        status: isKept ? 'kept' : have === 0 ? 'in' : l.quantity === have ? 'same' : l.quantity > have ? 'more' : 'fewer',
        cycle: info.cycle,
        cycleLabel: info.label,
        tapped: info.tapped,
        produces: info.produces,
        basic: info.basic,
        price: price == null ? null : round2(price),
        inDeck: have,
        owned: own,
        buy: toBuy,
      };
    }).sort((a, b) => (a.status === 'kept') - (b.status === 'kept') || a.basic - b.basic || (b.price || 0) - (a.price || 0) || a.name.localeCompare(b.name));
    const out = [];
    for (const [name, have] of currentByName) {
      const now = rows.get(name)?.quantity || 0;
      if (now < have) {
        const deckRow = main.find((c) => c.name === name);
        out.push({ card_id: deckRow?.card_id ?? null, name, quantity: have - now, price: deckRow?.price ?? priceOf.get(name)?.price ?? null, basic: isBasicLand(deckRow || {}) });
        removed += have - now;
      }
    }
    out.sort((a, b) => a.basic - b.basic || a.name.localeCompare(b.name));
    const tapped = report.checks.find((c) => c.id === 'tapped-lands');
    return {
      id: tierId,
      label: PACKAGE_TIERS.find((t) => t.id === tierId).label,
      limits,
      landCount: result.lands.reduce((s, l) => s + l.quantity, 0),
      nonbasic: lands.filter((l) => !l.basic && l.status !== 'kept').reduce((s, l) => s + l.quantity, 0),
      score: report.score,
      rawScore: rawScore(report),
      delta: report.score != null && current.score != null ? report.score - current.score : null,
      checks: report.checks.filter((c) => c.applies !== false).map((c) => ({ id: c.id, label: c.label, display: c.display, rating: c.rating })),
      tappedCount: tapped ? Math.round((tapped.value || 0) * report.stats.lands) : 0,
      totals: { value: round2(value), buy: round2(buy), budget: round2(budget), owned: ownedCopies, added, removed },
      lands,
      out,
      changed: added + removed > 0,
      sameAs: null,
    };
  };

  const packages = [];
  for (const tierId of tiers) {
    const limits = tierLimits(tierId, { commander, overrides: options.limits });
    const result = searchPackage({
      cards: main, pool: pool.map((c) => c), basics, commander, fullSize, colors, copies, landCount, kept, limits,
      preferOwned: !!options.preferOwned, keepDeckLands, deckLands, demand, memo, searchTrials: options.searchTrials, shortlist: options.shortlistSize,
      fillQuality: tierId === 'nolimit' || tierId === 'premium' ? 80 : tierId === 'optimized' ? 76 : null,
    });
    packages.push({ pkg: describe(tierId, result, limits), result });
  }

  // A pricier tier never comes out worse than a cheaper one it could afford, nor busier for the same score
  for (let i = 1; i < packages.length; i++) {
    for (let j = 0; j < i; j++) {
      const hi = packages[i].pkg;
      const lo = packages[j].pkg;
      const fits = (hi.limits.total == null || lo.totals.budget <= hi.limits.total + 1e-9)
        && (hi.limits.perLand == null || lo.lands.every((l) => l.status === 'kept' || l.basic || (keepDeckLands && l.inDeck >= l.quantity) || (options.preferOwned && l.owned >= l.quantity) || (l.price ?? 0) <= hi.limits.perLand + 1e-9));
      const swaps = (p) => p.totals.added + p.totals.removed;
      const better = (lo.score ?? -1) > (hi.score ?? -1)
        // Same score: the one with fewer swaps, then the cheaper
        || (lo.score === hi.score && (swaps(lo) < swaps(hi) || (swaps(lo) === swaps(hi) && lo.totals.value < hi.totals.value - 0.005)));
      if (fits && better) {
        packages[i].pkg = { ...lo, id: hi.id, label: hi.label, limits: hi.limits, sameAs: lo.sameAs || lo.id };
      }
    }
  }

  // Swaps that don't raise the score by a point are noise: the tier keeps the deck's lands. Only at
  // the current land count; a different count is a change the user asked for.
  const currentRaw = rawScore(current);
  if (landCount === currentReal) {
    for (const p of packages) {
      if (p.pkg.changed && p.pkg.rawScore - currentRaw >= MIN_GAIN) continue;
      if (p.pkg.changed) p.pkg = describe(p.pkg.id, { lands: [...swappable, ...kept].map((c) => landRow(c, qtyOf(c))) }, p.pkg.limits);
      p.pkg.noImprovement = true;
      p.pkg.sameAs = null;
    }
  }

  return {
    colors,
    commander,
    fullSize,
    current: {
      score: current.score,
      rawScore: currentRaw,
      landCount: currentReal,
      mdfc: mdfcCount,
      karsten,
      karstenTarget: landCheck?.targetValue ?? null,
      lands: [...swappable, ...kept].map((c) => ({ card_id: c.card_id ?? null, name: c.name, quantity: qtyOf(c), cycle: c.info.cycle, cycleLabel: c.info.label, kept: kept.includes(c) })),
      kept: kept.map((c) => ({ card_id: c.card_id ?? null, name: c.name, quantity: qtyOf(c), cycleLabel: c.info.label })),
    },
    landCount,
    // Lands added or cut beyond the current count change the deck's size: cut or add that many spells
    sizeChange: landCount - currentReal,
    deckSize: main.reduce((s, c) => s + qtyOf(c), 0),
    options: { landCount: options.landCount === 'karsten' ? 'karsten' : 'current', preferOwned: !!options.preferOwned, swapUtility: !!options.swapUtility, keepDeckLands },
    poolSize: pool.length,
    evaluated: memo.size,
    packages: packages.map((p) => p.pkg),
  };
}

