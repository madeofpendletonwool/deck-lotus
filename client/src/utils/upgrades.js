/**
 * Budget upgrades for a deck: score each candidate card, pair it with the deck card it would
 * replace, and fill a budget greedily.
 *
 *   score = signal × role need ÷ (1 + price)
 *
 * - signal: how much the card belongs. From EDHREC, inclusion (share of this commander's decks
 *   that play it) plus synergy when positive; without EDHREC, a curve over the card's EDHREC rank.
 * - role need: what the deck is short of. Roles come from rules text (the cube tools' tagging);
 *   a role below its target count weighs up to 2×, one at or over its target 0.6×.
 * - price: what it costs you. A copy no deck is using costs $0, and so does one in another deck
 *   when you allow taking from other decks. "÷ (1 + price)" rather than "÷ price" so a $0.10 card
 *   doesn't beat a $2 staple by twentyfold and free cards don't divide by zero.
 *
 * The swap partner is the weakest card in the deck sharing the candidate's main role (lowest
 * signal), never a commander or basic land, each deck card cut at most once. Pure, for testing.
 */
import { rolesOf } from './cubeInsights.js';
import { isLand } from './cube.js';

/** Targets per 100 cards; scaled to the deck's size. Roles without a target weigh 1×. */
export const ROLE_TARGETS = {
  commander: { ramp: 10, draw: 10, removal: 8, sweeper: 3, land: 36 },
  constructed: { ramp: 0, draw: 7, removal: 10, sweeper: 2, land: 40 },
};

/** Roles used here: the rules-text roles plus 'land'. */
export function cardRoles(card, detect = rolesOf) {
  const roles = new Set(isLand(card) ? ['land'] : detect(card));
  return roles;
}

const qty = (c) => Math.max(0, Number(c.quantity ?? 1) || 0);

/** Copies in the deck per role. */
export function roleCounts(deckCards, detect = rolesOf) {
  const counts = {};
  for (const c of deckCards) {
    for (const r of cardRoles(c, detect)) counts[r] = (counts[r] || 0) + qty(c);
  }
  return counts;
}

/** Targets for a deck: { role: copies }. */
export function roleTargets({ commander = false, deckSize = 100 } = {}) {
  const base = commander ? ROLE_TARGETS.commander : ROLE_TARGETS.constructed;
  const scale = (Number(deckSize) || 100) / 100;
  return Object.fromEntries(Object.entries(base).map(([r, n]) => [r, Math.round(n * scale)]));
}

/** How much the deck wants one more card of a role: 2× when it has none of a wanted role, 0.6× when full. */
export function needFor(role, counts, targets) {
  const target = targets[role];
  if (!target) return 1;
  const have = counts[role] || 0;
  if (have >= target) return 0.6;
  return 1 + (target - have) / target;
}

/** How much a card belongs in this deck, 0 and up. */
export function signalOf(card) {
  if (card.inclusion != null) return Number(card.inclusion) + Math.max(0, Number(card.synergy) || 0);
  if (card.edhrec_rank != null) return 1 / (1 + Number(card.edhrec_rank) / 1000);
  return 0.05;
}

/** What a candidate costs you, or null when it has no price and you'd have to buy it. */
export function costOf(card, { useDecks = false } = {}) {
  if (card.source === 'free') return 0;
  if (card.source === 'decks' && useDecks) return 0;
  return card.price == null ? null : Number(card.price);
}

const SOURCE_RANK = { free: 0, decks: 1, buy: 2 };

/**
 * Score and sort candidates. Options: deckCards, commander, deckSize, useDecks, ownedFirst,
 * role (only candidates with that role), detect (role detector, for tests).
 */
export function scoreCandidates(candidates, { deckCards = [], commander = false, deckSize = 100, useDecks = false, ownedFirst = true, role = '', detect = rolesOf } = {}) {
  const counts = roleCounts(deckCards, detect);
  const targets = roleTargets({ commander, deckSize });
  const scored = [];
  for (const c of candidates) {
    const roles = [...cardRoles(c, detect)];
    if (role && !roles.includes(role)) continue;
    const needs = roles.map((r) => [r, needFor(r, counts, targets)]).sort((a, b) => b[1] - a[1]);
    const [primary, need] = needs[0] || [null, 1];
    const cost = costOf(c, { useDecks });
    const signal = signalOf(c);
    const score = signal * need / (1 + (cost ?? 25));
    const owned = cost === 0;
    scored.push({ ...c, roles, primary: role || primary, need, signal, cost, score, owned });
  }
  scored.sort((a, b) => {
    if (ownedFirst && a.owned !== b.owned) return a.owned ? -1 : 1;
    if (ownedFirst && a.owned && b.owned && a.source !== b.source) return SOURCE_RANK[a.source] - SOURCE_RANK[b.source];
    return b.score - a.score || String(a.name).localeCompare(String(b.name));
  });
  return { scored, counts, targets };
}

const isBasic = (c) => /\bBasic\b/.test(c.type_line || '');

/**
 * Pair each candidate (in order) with the weakest unused deck card sharing its main role, falling
 * back to any role it has. Adds `cut` (the deck card) and `cutReason` ('role' | 'weakest' | null).
 */
export function pairCuts(scored, deckCards, { detect = rolesOf } = {}) {
  const pool = deckCards
    .filter((c) => !c.is_commander && !isBasic(c))
    .map((c) => ({ card: c, roles: cardRoles(c, detect), signal: signalOf(c) }))
    .sort((a, b) => a.signal - b.signal || String(a.card.name).localeCompare(String(b.card.name)));
  const used = new Set();
  return scored.map((cand) => {
    const free = pool.filter((p) => !used.has(p.card.deck_card_id ?? p.card.card_id));
    const land = cand.roles.includes('land');
    const pick = (list) => list.find((p) => p.signal < cand.signal);
    let match = pick(free.filter((p) => p.roles.has(cand.primary)));
    let reason = match ? 'role' : null;
    if (!match) match = pick(free.filter((p) => cand.roles.some((r) => p.roles.has(r))));
    if (match && !reason) reason = 'role';
    // Nothing in the same role is weaker: the weakest card of the same kind (land for land)
    if (!match) {
      match = pick(free.filter((p) => p.roles.has('land') === land));
      if (match) reason = 'weakest';
    }
    if (!match) return { ...cand, cut: null, cutReason: null };
    used.add(match.card.deck_card_id ?? match.card.card_id);
    return { ...cand, cut: match.card, cutReason: reason };
  });
}

/**
 * Pick suggestions in order while they fit the budget, at most `max` of them. Unpriced cards you'd
 * have to buy are skipped. Each row gets `picked` and `running` (the total after it, when picked).
 */
export function greedyFill(rows, { budget = 0, max = 10 } = {}) {
  let total = 0;
  let count = 0;
  const limit = Math.max(0, Number(budget) || 0);
  const out = rows.map((r) => {
    if (count >= max || r.cost == null || total + r.cost > limit + 1e-9) return { ...r, picked: false, running: null };
    total += r.cost;
    count += 1;
    return { ...r, picked: true, running: Math.round(total * 100) / 100 };
  });
  return { rows: out, total: Math.round(total * 100) / 100, count };
}

/** Everything at once, for the upgrades panel. */
export function planUpgrades(candidates, options = {}) {
  const { scored, counts, targets } = scoreCandidates(candidates, options);
  const paired = pairCuts(scored, options.deckCards || [], options);
  const filled = greedyFill(paired, { budget: options.budget, max: options.max ?? 10 });
  return { ...filled, counts, targets };
}
