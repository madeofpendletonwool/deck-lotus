/**
 * Deck health: does the deck have the parts a deck needs? Role counts (ramp, card draw, removal,
 * board wipes...), the mana curve and synergy, each rated Strength / Adequate / Caution /
 * Weakness against a target, with the cards counted. And analyzeDeck(), which puts the four
 * scores together:
 *
 *   Global      = ½ power + ¼ mana base + ¼ deck health      (Commander)
 *               = ½ mana base + ½ deck health                (other formats: no power score)
 *   Power       shared/powerLevel.js
 *   Mana base   shared/manabaseHealth.js
 *   Deck health this file
 *
 * Commander role targets, per 99 cards:
 *
 *   The Command Zone #658, "Commander Deckbuilding Template for the New Era" (2025-02-18):
 *     38 lands, 10 ramp, 12 card advantage, 12 targeted disruption, 6 mass disruption, ~30 plan
 *     cards. The episode page (edhrec.com/articles/the-command-zone-commander-deckbuilding-
 *     template-for-the-new-era-the-command-zone-658-mtg-edh-magic-gathering) lists the categories;
 *     the numbers were checked against summaries of the episode on 2026-12-06.
 *   Cooper Gottfried, "EDHREC Guide to Upgrading Your Commander Deck", EDHREC (2025-10-13),
 *     edhrec.com/guides/edhrec-guide-to-upgrading-your-commander-deck, fetched 2026-12-06:
 *     "Most decks need around 10 pieces of ramp" ("My personal bare minimum is seven"),
 *     "card advantage, which most decks need 12+ pieces of", "about 10 pieces of removal" (5-7 in
 *     aggressive decks), "at least two sweepers", "at least one" piece of graveyard hate.
 *
 * Tutors, counterspells, protection, recursion, win conditions, curve and synergy have no
 * published count; their thresholds are Deck Lotus's own and say so. 60-card decks get a reduced
 * set (curve, interaction, threats, card advantage, synergy), also Deck Lotus's own.
 *
 * Unfinished decks: count targets scale with how full the deck is (40 of 99 cards → 40% of the
 * target), so an unfinished deck reads as on pace or behind rather than failing everything.
 */
import { splitDeck, isLandDrop } from './manaMath.js';
import { countRoles, HEALTH_ROLES } from './healthRoles.js';
import { rateAtLeast, rateAtMost, weightedScore, scoreBreakdown, scoreLabel, deckPace } from './healthScale.js';
import { manabaseHealth, castValue } from './manabaseHealth.js';
import { powerLevel } from './powerLevel.js';
import { evaluateDeckCards } from './cardEvaluation.js';
import { deckProfile, scoreCard } from './newCardFit.js';
import { resolveRules, isCubeFormat, colorIdentityOf } from './formats.js';

export const COMMAND_ZONE_SOURCE = {
  label: 'The Command Zone #658, "Commander Deckbuilding Template for the New Era" (2025): 38 lands, 10 ramp, 12 card advantage, 12 targeted disruption, 6 mass disruption',
  url: 'https://edhrec.com/articles/the-command-zone-commander-deckbuilding-template-for-the-new-era-the-command-zone-658-mtg-edh-magic-gathering',
};
export const EDHREC_GUIDE_SOURCE = {
  label: 'Cooper Gottfried, "EDHREC Guide to Upgrading Your Commander Deck" (EDHREC, 2025): ~10 ramp (7 minimum), 12+ card advantage, ~10 removal, 2+ board wipes, 1+ graveyard hate',
  url: 'https://edhrec.com/guides/edhrec-guide-to-upgrading-your-commander-deck',
};
const both = (extra) => ({ label: `${EDHREC_GUIDE_SOURCE.label}; ${COMMAND_ZONE_SOURCE.label}${extra ? `. ${extra}` : ''}`, url: EDHREC_GUIDE_SOURCE.url, urls: [EDHREC_GUIDE_SOURCE.url, COMMAND_ZONE_SOURCE.url] });
const OWN = (why) => ({ label: `Deck Lotus target: ${why}`, url: null });

/**
 * Commander role checks. bands: least count for each rating per 99 cards. `find` is the role the
 * "Find cards" search uses.
 */
export const COMMANDER_ROLE_CHECKS = [
  { id: 'ramp', role: 'ramp', bands: { strength: 12, adequate: 10, caution: 7 }, weight: 1.5, source: both() },
  { id: 'draw', role: 'draw', bands: { strength: 15, adequate: 12, caution: 8 }, weight: 1.5, source: both() },
  { id: 'removal', role: 'removal', bands: { strength: 12, adequate: 10, caution: 6 }, weight: 1.5, source: both('The Command Zone\'s 12 targeted disruption also counts counterspells; they have their own check here') },
  { id: 'sweeper', role: 'sweeper', bands: { strength: 4, adequate: 2, caution: 1 }, weight: 1, source: both('The Command Zone\'s 6 "mass disruption" is broader than board wipes') },
  { id: 'tutor', role: 'tutor', bands: { strength: 4, adequate: 1, caution: 0 }, weight: 0.5, source: OWN('no published count; tutors are optional, so none is a Caution, not a Weakness') },
  { id: 'counter', role: 'counter', bands: { strength: 5, adequate: 2, caution: 0 }, weight: 0.5, source: OWN('no published count; only checked in blue decks'), needsColor: 'U' },
  { id: 'protection', role: 'protection', bands: { strength: 4, adequate: 2, caution: 0 }, weight: 0.75, source: OWN('no published count; a couple of ways to save your commander or board') },
  { id: 'recursion', role: 'recursion', bands: { strength: 4, adequate: 2, caution: 0 }, weight: 0.5, source: OWN('no published count') },
  { id: 'graveyard-hate', role: 'graveyard-hate', bands: { strength: 2, adequate: 1, caution: 1 }, weight: 0.5, source: { label: EDHREC_GUIDE_SOURCE.label, url: EDHREC_GUIDE_SOURCE.url } },
  { id: 'finisher', role: 'finisher', bands: { strength: 5, adequate: 3, caution: 1 }, weight: 1, source: OWN('no published count; three ways to close a game, combos included') },
];

/** 60-card checks: least count for each rating per 60 cards. */
export const CONSTRUCTED_ROLE_CHECKS = [
  { id: 'interaction', roles: ['removal', 'sweeper', 'counter', 'discard'], label: 'Interaction', bands: { strength: 12, adequate: 8, caution: 4 }, weight: 1.5, source: OWN('removal, sweepers, counterspells and discard; aggro decks run less on purpose') },
  { id: 'threat', role: 'threat', label: 'Threats', bands: { strength: 16, adequate: 12, caution: 8 }, weight: 1, source: OWN('creatures, planeswalkers and other things that win; control runs fewer on purpose') },
  { id: 'draw', role: 'draw', label: 'Card advantage', bands: { strength: 6, adequate: 3, caution: 0 }, weight: 0.5, source: OWN('repeatable or multi-card draw') },
];

const CURVE_BANDS = {
  commander: { strength: 3.0, adequate: 3.4, caution: 3.9, worst: 5 },
  constructed: { strength: 2.4, adequate: 2.9, caution: 3.4, worst: 4.5 },
};

const qtyOf = (c) => Math.max(0, Number(c.quantity ?? 1) || 0);
const sumQty = (cards) => cards.reduce((s, c) => s + qtyOf(c), 0);
const roleLabel = (id) => HEALTH_ROLES.find((r) => r.id === id)?.label || id;
const roleNote = (id) => HEALTH_ROLES.find((r) => r.id === id)?.note || '';
const fmt = (v) => (Math.abs(v - Math.round(v)) < 0.05 ? String(Math.round(v)) : v.toFixed(1));
const cardRef = (c, detail) => ({ name: c.name, quantity: qtyOf(c), card_id: c.card_id ?? null, ...(detail ? { detail } : {}) });

/**
 * Deck health checks.
 * @param cards deck cards (any boards; mainboard used)
 * @param options.commander  Commander-style deck
 * @param options.fullSize   library size when finished (99, 59, 60...)
 * @param options.colors     the deck's colors (for the counterspell check)
 * @param options.edhrec     Map card name → { synergy, inclusion } from the commander's EDHREC page
 * @param options.combos     [{ cards: [names] }] complete combos in the deck (count as win conditions)
 * @param options.deck       { name, format, settings } for the synergy profile
 */
export function deckHealth(cards, options = {}) {
  const { library, commanders } = splitDeck(cards);
  const commanderDeck = options.commander ?? commanders.length > 0;
  const fullSize = options.fullSize || (commanderDeck ? 99 : 60);
  const deckSize = sumQty(library);
  const pace = deckPace(deckSize, fullSize);
  const unfinished = pace < 0.95;
  const scale = (commanderDeck ? fullSize / 99 : fullSize / 60) * pace;
  const nonland = library.filter((c) => !isLandDrop(c));
  const { byRole, counts } = countRoles(nonland);
  const colors = options.colors || [];
  const scaleNote = unfinished ? ` Targets scaled to this unfinished deck (${deckSize} of ${fullSize} cards).` : '';
  const checks = [];

  const roleChecks = commanderDeck ? COMMANDER_ROLE_CHECKS : CONSTRUCTED_ROLE_CHECKS;
  for (const def of roleChecks) {
    const roles = def.roles || [def.role];
    const counted = new Map();
    for (const r of roles) for (const c of byRole.get(r) || []) counted.set(c, c);
    let value = sumQty([...counted.values()]);
    // Combos count as ways to win, but a pile of variants of one combo isn't ten win conditions
    const comboWins = def.id === 'finisher' ? Math.min(3, (options.combos || []).length) : 0;
    value += comboWins;
    const bands = Object.fromEntries(Object.entries(def.bands).map(([k, v]) => [k, v * scale]));
    const applies = !def.needsColor || colors.includes(def.needsColor);
    const label = def.label || roleLabel(def.role);
    checks.push({
      id: def.id,
      label,
      kind: 'role',
      role: def.role || null,
      roles,
      value,
      display: `${value} ${value === 1 ? 'card' : 'cards'}${comboWins ? ` (${comboWins} ${comboWins === 1 ? 'combo' : 'combos'})` : ''}`,
      target: `${fmt(bands.adequate)}${bands.strength > bands.adequate ? `-${fmt(bands.strength)}` : '+'}`,
      targetValue: bands.adequate,
      ...(applies ? rateAtLeast(value, bands) : { rating: null, points: null }),
      applies,
      weight: def.weight,
      note: `${def.roles ? def.roles.map(roleLabel).join(', ') : roleNote(def.role)}. Read from rules text, so check the list.${scaleNote}`,
      source: def.source,
      find: def.role || def.roles[0],
      cards: [...counted.values()].sort((a, b) => castValue(a) - castValue(b) || a.name.localeCompare(b.name)).map((c) => cardRef(c, `${castValue(c)} mana`))
        .concat(comboWins ? (options.combos || []).slice(0, comboWins).map((k) => ({ name: (k.cards || []).join(' + '), quantity: 1, combo: true, detail: 'combo' })) : []),
    });
  }

  // Mana curve
  {
    const n = sumQty(nonland);
    const avg = n ? nonland.reduce((s, c) => s + castValue(c) * qtyOf(c), 0) / n : 0;
    const b = commanderDeck ? CURVE_BANDS.commander : CURVE_BANDS.constructed;
    const heavy = nonland.filter((c) => castValue(c) >= (commanderDeck ? 6 : 5));
    const curve = {};
    for (const c of nonland) {
      const mv = Math.min(7, castValue(c));
      curve[mv] = (curve[mv] || 0) + qtyOf(c);
    }
    checks.push({
      id: 'curve',
      label: 'Mana curve',
      kind: 'curve',
      value: Math.round(avg * 100) / 100,
      display: `${avg.toFixed(2)} average mana value`,
      target: `≤ ${b.adequate.toFixed(1)}`,
      targetValue: b.adequate,
      ...(n ? rateAtMost(avg, b, b.worst) : { rating: null, points: null }),
      applies: n > 0,
      weight: 1,
      note: `Average mana value of the ${n} nonland cards${commanders.length ? ' (commander left out)' : ''}. Listed: the ${commanderDeck ? '6' : '5'}+ drops.`,
      source: OWN(commanderDeck ? 'most tuned Commander decks average 3.4 or less' : 'most 60-card decks average under 3'),
      curve,
      cards: heavy.sort((a, b2) => castValue(b2) - castValue(a)).map((c) => cardRef(c, `${castValue(c)} mana`)),
    });
  }

  // Synergy
  {
    const deck = options.deck || { name: 'this deck', format: null };
    const profile = deckProfile(deck, cards);
    const looseProfile = { ...profile, names: new Set() };
    const edhrec = options.edhrec || null;
    const fits = [];
    for (const c of nonland) {
      const e = edhrec?.get(c.name);
      const fit = scoreCard(c, looseProfile);
      if ((e && e.synergy >= 0.1) || fit) fits.push(cardRef(c, e && e.synergy >= 0.1 ? `EDHREC synergy +${Math.round(e.synergy * 100)}%` : fit.reasons.map((r) => r.label).join(', ')));
    }
    const n = sumQty(nonland);
    const share = n ? sumQty(fits) / n : 0;
    const themes = [...profile.tribes.map((t) => t.type), ...profile.themes.map((t) => t.label), ...profile.keywords.map((k) => k.name.toLowerCase())].slice(0, 5);
    checks.push({
      id: 'synergy',
      label: 'Synergy',
      kind: 'synergy',
      value: share,
      display: `${Math.round(share * 100)}% of nonland cards`,
      target: '≥ 35%',
      targetValue: 0.35,
      ...(n >= 10 ? rateAtLeast(share, { strength: 0.55, adequate: 0.35, caution: 0.2 }) : { rating: null, points: null }),
      applies: n >= 10,
      weight: 1,
      note: `Cards that share the deck's tribe, themes or keywords${themes.length ? ` (${themes.join(', ')})` : ''}${edhrec ? ', or that EDHREC rates +10% synergy or more with this commander' : ''}.`,
      source: OWN('a third of the deck working together is a deck with a plan'),
      themes,
      cards: fits,
    });
  }

  return {
    score: weightedScore(checks),
    checks,
    breakdown: scoreBreakdown(checks),
    stats: { deckSize, fullSize, unfinished, counts, commanders: commanders.map((c) => c.name) },
  };
}

/**
 * Everything the Health view shows, for one deck.
 *
 * @param deck   { id, name, format, settings }
 * @param cards  deck cards with card data (see manabaseHealth)
 * @param ctx.edhrec     Map card name → { synergy, inclusion } (the commander's EDHREC page), or null
 * @param ctx.edhrecMeta { slug, url, decks, error } for display
 * @param ctx.combos     complete combos in the deck: [{ id, cards: [names], produces, bracket }]
 * @param ctx.bracket    the deck's Commander bracket ({ bracket: 1-5 }, see bracketService.js), or null.
 *                       See powerLevel() for how it's used.
 * @param ctx.seed       commander simulation seed (default 1)
 */
export function analyzeDeck(deck, cards, ctx = {}) {
  const format = deck?.format || null;
  const settings = typeof deck?.settings === 'string' ? safeJson(deck.settings) : deck?.settings || {};
  if (isCubeFormat(format)) return { version: 1, applicable: false, reason: 'Cubes have their own insights.' };
  const rules = format ? resolveRules(format, settings) : null;
  const main = (cards || []).filter((c) => (c.board_type || (c.is_sideboard ? 'sideboard' : 'mainboard')) === 'mainboard');
  const { library, commanders } = splitDeck(main);
  const commander = rules ? !!rules.commander : commanders.length > 0;
  const size = rules?.deckSize?.exact || rules?.deckSize?.min || (commander ? 100 : 60);
  const fullSize = commander ? size - Math.max(1, commanders.length) : size;
  if (!sumQty(library) && !commanders.length) return { version: 1, applicable: false, reason: 'Add cards to the main deck to score it.' };

  const colors = commander && commanders.length
    ? [...new Set(commanders.flatMap(colorIdentityOf))]
    : [...new Set(library.filter((c) => !isLandDrop(c)).flatMap(colorIdentityOf))];
  const combos = ctx.combos || [];

  const manabase = manabaseHealth(main, { commander, fullSize, seed: ctx.seed || 1, trials: ctx.trials || 10000 });
  const health = deckHealth(main, { commander, fullSize, colors, edhrec: ctx.edhrec || null, combos, deck: { ...deck, settings } });
  const power = commander
    ? powerLevel(main, { combos, bracket: ctx.bracket || null, fullSize, edhrec: ctx.edhrec || null })
    : { applicable: false, reason: 'Power level is a Commander scale.' };

  const parts = power.applicable === false
    ? [{ id: 'manabase', label: 'Mana base', weight: 0.5, score: manabase.score }, { id: 'health', label: 'Deck health', weight: 0.5, score: health.score }]
    : [{ id: 'power', label: 'Power level', weight: 0.5, score: power.score }, { id: 'manabase', label: 'Mana base', weight: 0.25, score: manabase.score }, { id: 'health', label: 'Deck health', weight: 0.25, score: health.score }];
  const counted = parts.filter((p) => p.score != null);
  const w = counted.reduce((s, p) => s + p.weight, 0);
  const globalScore = w ? Math.round(counted.reduce((s, p) => s + p.score * p.weight, 0) / w) : null;

  const cardsOut = evaluateDeckCards(main, {
    healthChecks: health.checks,
    manabaseStats: manabase.stats,
    edhrec: ctx.edhrec || null,
    edhrecAvailable: !!ctx.edhrec,
    colors,
    commander,
    deck: { ...deck, settings },
  });

  return {
    version: 1,
    applicable: true,
    format,
    formatLabel: rules?.label || null,
    commander,
    commanders: commanders.map((c) => c.name),
    colors,
    deckSize: sumQty(library),
    fullSize,
    unfinished: manabase.stats.unfinished,
    global: {
      score: globalScore,
      label: scoreLabel(globalScore),
      formula: power.applicable === false ? '½ mana base + ½ deck health' : '½ power + ¼ mana base + ¼ deck health',
      parts,
    },
    power,
    manabase,
    health,
    cards: cardsOut,
    edhrec: ctx.edhrecMeta || null,
    combos: combos.map((c) => ({ id: c.id, cards: c.cards, produces: c.produces || null, bracket: c.bracket || null })),
    bracket: ctx.bracket || null,
  };
}

/** The four scores alone, for deck lists and caches. */
export function summarizeAnalysis(report) {
  if (!report?.applicable) return null;
  return {
    global: report.global.score,
    power: report.power.applicable === false ? null : report.power.score,
    powerTier: report.power.applicable === false ? null : report.power.tier?.label || null,
    manabase: report.manabase.score,
    health: report.health.score,
    unfinished: !!report.unfinished,
  };
}

function safeJson(value) {
  try {
    return JSON.parse(value) || {};
  } catch {
    return {};
  }
}
