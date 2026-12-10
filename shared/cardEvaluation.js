/**
 * Card evaluation: is each card in a deck pulling its weight? A rating with the reasons behind it.
 *
 *   Strong slot      score ≥ 70
 *   Earns its slot   score ≥ 45
 *   Worth reviewing  below 45
 *
 * Every card starts at 40 and gains or loses points, each with a reason shown to the user:
 *   - roles it fills (+10 each, at most two), +8 more when the deck is short of that role
 *   - EDHREC, for this commander: inclusion (+5 / +12 / +20 at 5% / 20% / 40% of decks) and
 *     synergy (+6 / +12 at +10% / +30%, −6 at −10% or less); −8 when the commander's page doesn't
 *     list it at all
 *   - without a commander page: EDHREC rank (+10 top 500, +5 top 3,000, −5 past 15,000)
 *   - mana value against what it does: +6 for a cheap card with a job, −10 for 6+ mana doing one
 *     thing, −10 for 5+ mana that isn't a threat and has no job
 *   - deck fit: +8 when it shares the deck's tribe, themes or keywords
 * Lands are rated on mana: colors made, entering tapped, utility.
 *
 * Deck Lotus's own weights. Pure, no DOM.
 */
import { splitDeck, isLandDrop, resolveSources } from './manaMath.js';
import { healthRoles, entersTapped, HEALTH_ROLE_LABELS } from './healthRoles.js';
import { castValue } from './manabaseHealth.js';
import { deckProfile, scoreCard } from './newCardFit.js';
import { isBasicLand } from './formats.js';
import { rulesText } from './cardRoles.js';

export const CARD_RATINGS = {
  strong: { id: 'strong', label: 'Strong slot', min: 70 },
  earns: { id: 'earns', label: 'Earns its slot', min: 45 },
  review: { id: 'review', label: 'Worth reviewing', min: -Infinity },
};

export function cardRating(score) {
  if (score >= CARD_RATINGS.strong.min) return CARD_RATINGS.strong;
  if (score >= CARD_RATINGS.earns.min) return CARD_RATINGS.earns;
  return CARD_RATINGS.review;
}

const ROLE_ORDER = ['ramp', 'draw', 'removal', 'sweeper', 'counter', 'tutor', 'protection', 'recursion', 'graveyard-hate', 'finisher', 'discard'];
const pctText = (v) => `${Math.round(v * 100)}%`;

/** Roles the deck is short of, and has plenty of, from the health checks. */
export function roleNeeds(healthChecks = []) {
  const short = new Set();
  const plenty = new Set();
  for (const c of healthChecks) {
    if (c.kind !== 'role' || c.applies === false) continue;
    for (const r of c.roles || [c.role]) {
      if (c.rating === 'weakness' || c.rating === 'caution') short.add(r);
      if (c.rating === 'strength' && c.value >= (c.targetValue || 0) * 1.5) plenty.add(r);
    }
  }
  return { short, plenty };
}

/**
 * Evaluate one card.
 * @param card   a deck card
 * @param ctx    { needs: roleNeeds(), edhrec: Map|null, edhrecAvailable, profile, colors, sources }
 */
export function evaluateCard(card, ctx = {}) {
  const reasons = [];
  const add = (points, text, kind) => reasons.push({ points, text, kind });
  let score = 40;

  if (card.is_commander) {
    return { score: null, rating: { id: 'commander', label: 'Commander' }, roles: [...healthRoles(card)].map((r) => HEALTH_ROLE_LABELS[r]), reasons: [{ points: 0, text: 'Your commander', kind: 'commander' }] };
  }

  if (isLandDrop(card) && !(ctx.isSpellFirst?.(card))) {
    const colors = (ctx.sources?.get(card)?.colors || []).filter((c) => (ctx.colors || []).includes(c));
    const tapped = entersTapped(card);
    const text = rulesText(card);
    const utility = /\{t\}[^.]*:(?![^.]*\badd\b)|\bsacrifice ~\b|\bcycling\b|\bchannel\b|\bmanland\b|\bbecomes? an? [^.]*creature\b/.test(text);
    if (isBasicLand(card)) {
      score = 55;
      add(0, `Basic land: makes ${colors.length ? colors.join('') : 'colorless mana'}`, 'land');
    } else {
      score = 45;
      if (colors.length >= 2) {
        score += 20 + Math.min(10, (colors.length - 2) * 5);
        add(20 + Math.min(10, (colors.length - 2) * 5), `Fixes: makes ${colors.join('')}`, 'land');
      } else if (colors.length === 1) add(0, `Makes ${colors[0]}`, 'land');
      else if ((ctx.colors || []).length) {
        score -= 15;
        add(-15, 'Makes none of your colors', 'land');
      }
      if (tapped) {
        score -= 10;
        add(-10, 'Always enters tapped', 'land');
      } else if (colors.length >= 2) {
        score += 5;
        add(5, 'Enters untapped', 'land');
      }
      if (utility) {
        score += 10;
        add(10, 'Does something besides make mana', 'land');
      }
    }
    if (ctx.edhrec) {
      const e = ctx.edhrec.get(card.name);
      if (e && e.inclusion >= 0.2) {
        score += 8;
        add(8, `In ${pctText(e.inclusion)} of this commander's decks on EDHREC`, 'edhrec');
      }
    }
    return finish(card, score, reasons, []);
  }

  const roles = healthRoles(card);
  const mv = castValue(card);
  const jobs = ROLE_ORDER.filter((r) => roles.has(r));
  const needs = ctx.needs || { short: new Set(), plenty: new Set() };
  jobs.slice(0, 2).forEach((r) => {
    score += 10;
    add(10, `Fills a role: ${HEALTH_ROLE_LABELS[r].toLowerCase()}`, 'role');
  });
  for (const r of jobs) {
    if (needs.short.has(r)) {
      score += 8;
      add(8, `The deck is short of ${HEALTH_ROLE_LABELS[r].toLowerCase()}`, 'need');
      break;
    }
  }

  // EDHREC
  if (ctx.edhrec) {
    const e = ctx.edhrec.get(card.name);
    if (e) {
      if (e.inclusion >= 0.4) { score += 20; add(20, `In ${pctText(e.inclusion)} of this commander's decks on EDHREC`, 'edhrec'); }
      else if (e.inclusion >= 0.2) { score += 12; add(12, `In ${pctText(e.inclusion)} of this commander's decks on EDHREC`, 'edhrec'); }
      else if (e.inclusion >= 0.05) { score += 5; add(5, `In ${pctText(e.inclusion)} of this commander's decks on EDHREC`, 'edhrec'); }
      else add(0, `In ${pctText(e.inclusion)} of this commander's decks on EDHREC`, 'edhrec');
      if (e.synergy >= 0.3) { score += 12; add(12, `High synergy with this commander (+${pctText(e.synergy)})`, 'edhrec'); }
      else if (e.synergy >= 0.1) { score += 6; add(6, `Synergy with this commander (+${pctText(e.synergy)})`, 'edhrec'); }
      else if (e.synergy <= -0.1) { score -= 6; add(-6, `Played less with this commander than elsewhere (${pctText(e.synergy)} synergy)`, 'edhrec'); }
    } else if (ctx.edhrecAvailable) {
      score -= 8;
      add(-8, 'Not among EDHREC\'s cards for this commander', 'edhrec');
    }
  } else if (card.edhrec_rank != null) {
    const rank = Number(card.edhrec_rank);
    if (rank <= 500) { score += 10; add(10, `A staple: EDHREC rank #${rank}`, 'rank'); }
    else if (rank <= 3000) { score += 5; add(5, `Widely played: EDHREC rank #${rank}`, 'rank'); }
    else if (rank > 15000) { score -= 5; add(-5, `Rarely played: EDHREC rank #${rank}`, 'rank'); }
  }

  // Mana value against what it does
  const threat = roles.has('threat') || roles.has('finisher');
  if (mv <= 2 && jobs.length) { score += 6; add(6, `Cheap for what it does (${mv} mana)`, 'cost'); }
  if (mv >= 6 && jobs.length <= 1 && !roles.has('finisher')) { score -= 10; add(-10, `${mv} mana for ${jobs.length ? 'one job' : 'no clear job'}`, 'cost'); }
  else if (mv >= 5 && !jobs.length && !threat) { score -= 10; add(-10, `${mv} mana and no clear job`, 'cost'); }
  if (!jobs.length && !threat && mv < 5) add(0, 'No role the checks count; may be part of the plan', 'role');

  // Fit with the deck
  if (ctx.profile) {
    const fit = scoreCard(card, ctx.profile);
    if (fit) {
      score += 8;
      add(8, `Fits the deck: ${fit.reasons.map((r) => r.label).join(', ')}`, 'fit');
    }
  }

  return finish(card, score, reasons, jobs);
}

function finish(card, score, reasons, jobs) {
  const s = Math.max(0, Math.min(100, Math.round(score)));
  return { score: s, rating: cardRating(s), roles: jobs.map((r) => HEALTH_ROLE_LABELS[r]), reasons };
}

/** Evaluate every mainboard card in a deck: [{ card_id, name, quantity, ...evaluation }]. */
export function evaluateDeckCards(cards, { healthChecks = [], edhrec = null, edhrecAvailable = false, colors = [], deck = null } = {}) {
  const { library, commanders } = splitDeck(cards);
  const profile = deck ? { ...deckProfile(deck, cards), names: new Set() } : null;
  const sources = resolveSources(library, { commanderColors: colors.length ? colors : null });
  const ctx = { needs: roleNeeds(healthChecks), edhrec, edhrecAvailable, profile, colors, sources, isSpellFirst: (c) => !/\bLand\b/.test(String(c.type_line || '').split(' // ')[0]) };
  const out = [];
  for (const card of [...commanders, ...library]) {
    const e = edhrec?.get(card.name);
    out.push({
      card_id: card.card_id ?? null,
      deck_card_id: card.deck_card_id ?? null,
      name: card.name,
      quantity: Number(card.quantity) || 1,
      is_commander: !!card.is_commander,
      edhrec: e ? { synergy: e.synergy, inclusion: e.inclusion } : null,
      ...evaluateCard(card, ctx),
    });
  }
  return out;
}
