/**
 * Power level for a Commander deck: a 0-100 score from casual to cEDH, built from six parts that
 * each show their value and the cards behind it.
 *
 *   Card quality  20%  how played the cards are: EDHREC rank, 1 at rank 1 down to 0 at rank 25,000
 *                      (log scale), averaged over every card but basics and commanders; a mean of
 *                      0.2 scores 0 and 0.5 scores full (EDHREC's average decks sit near 0.42)
 *   Speed         20%  average mana value (1.8 → full, 4.2 → none) 60%, fast mana (ramp costing
 *                      0-1) 40%, eight pieces for full
 *   Tutors        15%  eight for full
 *   Combos        20%  complete Commander Spellbook combos, by Spellbook's own bracket tag:
 *                      each combo is a chance to win (Ruthless/Banned 0.9, Spicy 0.7, Powerful 0.5,
 *                      Core/Oddball 0.1, Exhibition 0.03), combined as 1 − Π(1 − chance)
 *   Interaction   15%  removal, counterspells and sweepers costing 2 or less; ten for full
 *   Commander     10%  its mana value (cheap is fast), whether it draws, ramps, tutors or removes,
 *                      and whether it's part of a combo
 *
 * Tiers: Casual < 35 ≤ Focused < 55 ≤ Optimized < 72 ≤ High power < 85 ≤ cEDH. Calibrated on 40 EDHREC
 * average decks (median 39, Focused) and real lists: a precon, casual brews, a bracket-4 list and a
 * cEDH list.
 *
 * Bracket hook: the Commander bracket estimate (shared/brackets.js, being built on
 * feature/deck-bracket) can be passed as `bracket` ({ bracket: 1-5 } or a number). The score is
 * then kept inside that bracket's band (BRACKET_BANDS), since the bracket reads things this score
 * can't (game changers, mass land denial, extra turns) and the two shouldn't contradict. Without it
 * the score stands alone.
 *
 * Deck Lotus's own model, calibrated on real lists (a precon, casual brews, optimized lists and
 * cEDH lists); it is a reading of the list, not a tournament result.
 */
import { splitDeck, isLandDrop } from './manaMath.js';
import { healthRoles } from './healthRoles.js';
import { castValue } from './manabaseHealth.js';
import { isBasicLand } from './formats.js';
import { deckPace } from './healthScale.js';

export const POWER_TIERS = [
  { id: 'casual', label: 'Casual', min: 0 },
  { id: 'focused', label: 'Focused', min: 35 },
  { id: 'optimized', label: 'Optimized', min: 55 },
  { id: 'high', label: 'High power', min: 72 },
  { id: 'cedh', label: 'cEDH', min: 85 },
];

/** Where each Commander bracket's decks can score. */
export const BRACKET_BANDS = { 1: [0, 35], 2: [10, 55], 3: [30, 75], 4: [50, 92], 5: [80, 100] };

/** How likely a combo is to end games, by Commander Spellbook's bracket tag (see BRACKET_TAGS in src/utils/spellbook.js). */
export const COMBO_TAG_WEIGHT = { R: 0.9, B: 0.9, S: 0.7, P: 0.5, O: 0.1, C: 0.1, E: 0.03 };

const WEIGHTS = { quality: 0.2, speed: 0.2, tutors: 0.15, combos: 0.2, interaction: 0.15, commander: 0.1 };
const RANK_FLOOR = 25000;

const TAG_LABEL = { E: 'Exhibition', C: 'Core', O: 'Oddball', P: 'Powerful', S: 'Spicy', R: 'Ruthless', B: 'Banned' };
const qtyOf = (c) => Math.max(0, Number(c.quantity ?? 1) || 0);
const sumQty = (cards) => cards.reduce((s, c) => s + qtyOf(c), 0);
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const ref = (c, detail) => ({ name: c.name, quantity: qtyOf(c), card_id: c.card_id ?? null, ...(detail != null ? { detail } : {}) });

/** One card's quality from its EDHREC rank: 1 at rank 1, 0 at rank 25,000 or unranked. */
export function rankQuality(rank) {
  const r = Number(rank);
  if (!r || r < 1) return 0;
  return clamp01(1 - Math.log10(r) / Math.log10(RANK_FLOOR));
}

export function tierFor(score) {
  let tier = POWER_TIERS[0];
  for (const t of POWER_TIERS) if (score >= t.min) tier = t;
  return tier;
}

/** Keep a score inside a bracket's band. Returns { score, bracket, band } or the score unchanged. */
export function applyBracket(score, bracket) {
  const n = Number(typeof bracket === 'object' && bracket ? bracket.bracket : bracket);
  const band = BRACKET_BANDS[n];
  if (!band) return { score, bracket: null, band: null };
  return { score: Math.min(band[1], Math.max(band[0], score)), bracket: n, band };
}

/**
 * @param cards  deck cards (mainboard), with edhrec_rank
 * @param options.combos   complete combos: [{ cards: [names] }]
 * @param options.bracket  bracket estimate, see above
 * @param options.fullSize library size when finished (99)
 */
export function powerLevel(cards, { combos = [], bracket = null, fullSize = 99 } = {}) {
  const { library, commanders } = splitDeck(cards);
  const deckSize = sumQty(library);
  const pace = deckPace(deckSize, fullSize);
  const nonland = library.filter((c) => !isLandDrop(c));
  const roles = new Map(nonland.map((c) => [c, healthRoles(c)]));
  const components = [];

  // Card quality
  {
    const rated = library.filter((c) => !isBasicLand(c));
    const n = sumQty(rated);
    const mean = n ? rated.reduce((s, c) => s + rankQuality(c.edhrec_rank) * qtyOf(c), 0) / n : 0;
    const points = clamp01((mean - 0.2) / (0.5 - 0.2)) * 100;
    const staples = rated.filter((c) => Number(c.edhrec_rank) > 0 && Number(c.edhrec_rank) <= 300).sort((a, b) => a.edhrec_rank - b.edhrec_rank);
    components.push({
      id: 'quality',
      label: 'Card quality',
      points,
      weight: WEIGHTS.quality,
      display: `${staples.length} top-300 staples · quality ${Math.round(mean * 100)}/100`,
      note: 'How widely played each card is, from its EDHREC rank on a log scale (rank 1 = 100, rank 25,000 or unranked = 0), averaged over everything but basics and commanders. Listed: cards in EDHREC\'s top 300.',
      cards: staples.map((c) => ref(c, `#${c.edhrec_rank}`)),
    });
  }

  // Speed
  {
    const n = sumQty(nonland);
    const avg = n ? nonland.reduce((s, c) => s + castValue(c) * qtyOf(c), 0) / n : 0;
    const fast = nonland.filter((c) => roles.get(c).has('ramp') && castValue(c) <= 1);
    const fastN = sumQty(fast);
    const curve = n ? clamp01((4.2 - avg) / (4.2 - 1.8)) : 0;
    const points = (0.6 * curve + 0.4 * clamp01(fastN / pace / 8)) * 100;
    components.push({
      id: 'speed',
      label: 'Speed',
      points,
      weight: WEIGHTS.speed,
      display: `${avg.toFixed(2)} average mana value · ${fastN} fast mana`,
      note: 'Average mana value of nonland cards (1.8 or less is fastest, 4.2 or more slowest) and fast mana: ramp costing 0 or 1.',
      cards: fast.map((c) => ref(c, `${castValue(c)} mana`)),
    });
  }

  // Tutors
  {
    const tutors = nonland.filter((c) => roles.get(c).has('tutor'));
    const n = sumQty(tutors);
    components.push({
      id: 'tutors',
      label: 'Tutors',
      points: clamp01(n / pace / 8) * 100,
      weight: WEIGHTS.tutors,
      display: `${n} ${n === 1 ? 'tutor' : 'tutors'}`,
      note: 'Cards that search for a nonland card. Eight or more scores full.',
      cards: tutors.map((c) => ref(c, `${castValue(c)} mana`)),
    });
  }

  // Combos
  {
    const list = combos || [];
    const weightOf = (c) => COMBO_TAG_WEIGHT[c.bracket] ?? 0.3;
    const miss = list.reduce((p, c) => p * (1 - weightOf(c)), 1);
    const strong = list.filter((c) => weightOf(c) >= 0.5);
    components.push({
      id: 'combos',
      label: 'Combos',
      points: (1 - miss) * 100,
      weight: WEIGHTS.combos,
      display: list.length ? `${list.length} ${list.length === 1 ? 'combo' : 'combos'}${strong.length ? `, ${strong.length} powerful or ruthless` : ''}` : 'No combos found',
      note: 'Complete combos from Commander Spellbook in this list, weighed by Spellbook\'s bracket tag (Ruthless 0.9, Spicy 0.7, Powerful 0.5, Core 0.1, Exhibition 0.03) and combined as 1 − Π(1 − weight).',
      cards: [...list].sort((a, b) => weightOf(b) - weightOf(a)).map((c) => ({ name: (c.cards || []).join(' + '), quantity: 1, combo: true, detail: [TAG_LABEL[c.bracket], c.produces].filter(Boolean).join(' · ') || null })),
    });
  }

  // Interaction
  {
    const cheap = nonland.filter((c) => castValue(c) <= 2 && ['removal', 'counter', 'sweeper'].some((r) => roles.get(c).has(r)));
    const n = sumQty(cheap);
    components.push({
      id: 'interaction',
      label: 'Cheap interaction',
      points: clamp01(n / pace / 10) * 100,
      weight: WEIGHTS.interaction,
      display: `${n} at 2 mana or less`,
      note: 'Removal, counterspells and sweepers costing 2 or less. Ten or more scores full.',
      cards: cheap.map((c) => ref(c, `${castValue(c)} mana`)),
    });
  }

  // Commander
  {
    const inCombo = new Set((combos || []).flatMap((c) => c.cards || []));
    let best = 0;
    const notes = [];
    for (const c of commanders) {
      const mv = castValue(c);
      const mvScore = mv <= 2 ? 1 : mv <= 3 ? 0.85 : mv <= 4 ? 0.65 : mv <= 5 ? 0.45 : 0.25;
      const r = healthRoles(c);
      const engine = ['draw', 'ramp', 'tutor', 'removal', 'counter'].filter((x) => r.has(x));
      const combo = inCombo.has(c.name) || [...inCombo].some((n) => n.split(' // ')[0] === c.name.split(' // ')[0]);
      const s = 0.5 * mvScore + 0.25 * (engine.length ? 1 : 0) + 0.25 * (combo ? 1 : 0);
      if (s > best) best = s;
      notes.push(`${c.name}: ${mv} mana${engine.length ? `, ${engine.join('/')}` : ''}${combo ? ', combo piece' : ''}`);
    }
    components.push({
      id: 'commander',
      label: 'Commander',
      points: best * 100,
      weight: WEIGHTS.commander,
      display: commanders.length ? notes.join(' · ') : 'No commander set',
      note: 'A cheap commander comes down early (half). One that draws, ramps, tutors or removes is an engine (a quarter). One in a combo wins games (a quarter).',
      cards: commanders.map((c) => ref(c)),
    });
  }

  const raw = Math.round(components.reduce((s, c) => s + c.points * c.weight, 0));
  const bracketed = applyBracket(raw, bracket);
  const score = Math.round(bracketed.score);
  for (const c of components) {
    c.points = Math.round(c.points);
    c.share = Math.round(c.weight * 100);
  }
  return {
    applicable: true,
    score,
    raw,
    tier: tierFor(score),
    tiers: POWER_TIERS,
    components,
    bracket: bracketed.bracket ? { bracket: bracketed.bracket, band: bracketed.band, adjusted: score !== raw } : null,
    note: 'Deck Lotus\'s model: card quality 20%, speed 20%, tutors 15%, combos 20%, cheap interaction 15%, commander 10%.',
  };
}
