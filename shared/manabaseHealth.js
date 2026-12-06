/**
 * Mana base health: ten checks on a deck's lands and mana, each with its value, its target, a
 * rating and the cards it counted, and a 0-100 score from them.
 *
 *   1  Land count            against Frank Karsten's land-count regression (below)
 *   2  Colored costs         share of spells whose colored pips meet Karsten's 90% (exact, shared/manaMath.js)
 *   3  Color balance         each color's share of colored sources against its share of pips
 *   4  Commander on curve    seeded Monte Carlo: castable by the turn its mana value says (10,000 games)
 *   5  Mana acceleration     ramp costing 2 or less (Commander)
 *   6  Tapped lands          share of lands that always enter tapped
 *   7  Opening hand          a seven with 2-5 mana sources: lands and 0-1 mana ramp (exact hypergeometric)
 *   8  Land drops            four lands by turn four on the play, London mulligans (exact)
 *   9  Flood risk            seven or more lands in the first twelve cards (exact)
 *  10  Colorless lands       lands that make none of the deck's colors
 *
 * Land count target. Frank Karsten, "How Many Lands Do You Need in Your Deck? An Updated
 * Analysis", ChannelFireball (2022), regression on tournament and Commander lists:
 *     60 cards:  19.59 + 1.90 × average mana value − 0.28 × cheap card draw/ramp (+0.27 companion)
 *     99 cards:  31.42 + 3.13 × average mana value − 0.28 × cheap card draw/ramp
 * where average mana value is over nonland cards (double-faced cards by their front) and modal
 * double-faced lands count partially. The article (strategy.channelfireball.com/home/how-many-
 * lands-do-you-need-in-your-deck-an-updated-analysis) now answers 404; the coefficients were
 * checked against its indexed text and secondary write-ups on 2026-12-06. "Cheap" is read here as
 * mana value 2 or less. The 38-land, 99-card case gives 68.5% to hit four land drops by turn
 * four (check 8), which matches the Command Zone's "38 lands casts a four-drop commander on
 * curve two games in three" (episode 658, 2025-02-18).
 *
 * The other thresholds are Deck Lotus's own and say so in their `source`.
 *
 * evaluateManabase() is the entry point for "what if": pass a different set of lands and get the
 * same report, so a land package can be priced against the health it buys.
 */
import {
  analyzeManaBase,
  castProbability,
  hypergeometricAtLeast,
  splitDeck,
  isLandDrop,
  landFace,
  parseManaCost,
  resolveSources,
  expandLibrary,
  seededRandom,
  SOURCE_COLORS,
  COLOR_NAMES,
} from './manaMath.js';
import { cardFaces, isLand } from './cardRoles.js';
import { healthRoles, isCantrip, entersTapped } from './healthRoles.js';
import { rateAtLeast, rateAtMost, rateNear, weightedScore, scoreBreakdown, deckPace } from './healthScale.js';

export const KARSTEN_SOURCE = {
  label: 'Frank Karsten, "How Many Lands Do You Need in Your Deck? An Updated Analysis", ChannelFireball, 2022',
  url: 'https://strategy.channelfireball.com/home/how-many-lands-do-you-need-in-your-deck-an-updated-analysis',
};
export const KARSTEN_COLOR_SOURCE = {
  label: 'Frank Karsten\'s 90% castability target, computed exactly for this deck (Analysis tab)',
  url: null,
};
const OWN = (why) => ({ label: `Deck Lotus target: ${why}`, url: null });

const qtyOf = (c) => Math.max(0, Number(c.quantity ?? 1) || 0);
const sumQty = (cards) => cards.reduce((s, c) => s + qtyOf(c), 0);
const pct = (p, digits = 0) => `${(p * 100).toFixed(digits)}%`;
const round1 = (v) => Math.round(v * 10) / 10;
const cardList = (cards, extra = () => ({})) => cards.map((c) => ({ name: c.name, quantity: qtyOf(c), card_id: c.card_id ?? null, ...extra(c) }));

/** Mana value of the face you cast: the front half of split and adventure cards. */
export function castValue(card) {
  if (String(card.name || '').includes(' // ') && card.mana_cost) return parseManaCost(card.mana_cost).mv;
  return Math.floor(Number(card.cmc) || 0);
}

/** A modal double-faced card with a spell front and a land back: Karsten counts these partially. */
const isMdfcLand = (card) => isLandDrop(card) && !isLand(card);

/**
 * Karsten's land count for a library of `size` cards (99 or 60 regressions; other sizes scale the
 * 60-card one). Rounded to a tenth.
 */
export function karstenLands({ avgMv, cheap, size = 99 }) {
  const raw = size >= 90
    ? 31.42 + 3.13 * avgMv - 0.28 * cheap
    : (19.59 + 1.90 * avgMv - 0.28 * cheap) * (size / 60);
  const lo = size >= 90 ? 26 : Math.round(size * 0.27);
  const hi = size >= 90 ? 43 : Math.round(size * 0.47);
  return round1(Math.min(hi, Math.max(lo, raw)));
}

/** Mana a ramp permanent makes once it's out: { amount, any } (any: makes any of your colors). */
function rampOutput(card) {
  const { front } = cardFaces(card);
  const text = front.text;
  let amount = 0;
  let any = false;
  for (const sentence of text.split(/\n|\.\s/)) {
    if (!/\badd\b/i.test(sentence)) continue;
    const symbols = [...sentence.split(/\badd\b/i)[1].matchAll(/\{([WUBRGC])\}/g)].length;
    let n = symbols || (/\b(two|three) mana\b/i.test(sentence) ? (/three/i.test(sentence) ? 3 : 2) : 1);
    if (/\bor\b/.test(sentence) && symbols > 1 && !/\{[WUBRGC]\}\{[WUBRGC]\}/.test(sentence)) n = 1; // "{G} or {W}"
    amount = Math.max(amount, n);
    if (/any (?:one )?color|any type|chosen color|\{[WUBRG]\}/i.test(sentence)) any = true;
  }
  // Land ramp (Cultivate, Rampant Growth): one more land, of a color you need
  if (!amount && /search your library for [^.]*\b(?:land|forest|plains|island|swamp|mountain)\b/i.test(text)) return { amount: 1, any: true, land: true };
  if (!amount && /\bput (?:a|up to \w+) land cards? [^.]*onto the battlefield\b/i.test(text)) return { amount: 1, any: true, land: true };
  return { amount: Math.max(1, Math.min(amount || 1, 3)), any, land: false };
}

/**
 * Chance of being able to cast each commander by each turn, by simulation (seeded, so the same
 * deck always gets the same numbers).
 *
 * Model: on the play (no draw on turn one), London mulligan of hands with fewer than 2 or more than
 * 5 lands down to five cards (first one free in multiplayer), one land a turn (untapped first),
 * then ramp from hand cheapest first. Mana rocks, dorks and land ramp give their mana from the next
 * turn on. A commander is castable when total mana covers its mana value and each color's pips are
 * covered by sources of that color. Rituals and cost reducers are ignored.
 *
 * @returns {{ byTurn: Map<string, number[]>, trials: number }} per commander name, P(castable by turn t), t = 1..turns
 */
export function simulateCommanderCast(library, commanders, { trials = 10000, seed = 1, turns = 10, freeMulligan = true } = {}) {
  const deck = expandLibrary(library);
  const n = deck.length;
  const out = new Map(commanders.map((c) => [c.name, new Array(turns + 1).fill(0)]));
  if (!n || !commanders.length) return { byTurn: out, trials: 0 };

  const sources = resolveSources(library, { commanderColors: [...new Set(commanders.flatMap((c) => String(c.color_identity || '').match(/[WUBRG]/g) || []))] });
  const info = deck.map((card) => {
    if (isLandDrop(card)) {
      const colors = sources.get(card)?.colors || [];
      return { land: true, tapped: entersTapped(card), colors: new Set(colors), mv: 0 };
    }
    const ramp = healthRoles(card).has('ramp') && !/\b(?:Instant|Sorcery)\b/.test(cardFaces(card).front.type);
    return { land: false, ramp, mv: castValue(card), out: ramp ? rampOutput(card) : null };
  });
  const goals = commanders.map((c) => {
    const cost = parseManaCost(c.mana_cost);
    return { name: c.name, mv: cost.mv, pips: SOURCE_COLORS.filter((k) => cost.pips[k] > 0).map((k) => [k, cost.pips[k]]) };
  });

  const rng = seededRandom(seed);
  const order = Int32Array.from({ length: n }, (_, i) => i);
  const hand = Math.min(7, n);
  const shuffle = () => {
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const t = order[i];
      order[i] = order[j];
      order[j] = t;
    }
  };

  for (let t = 0; t < trials; t++) {
    // Opening hand with mulligans
    let inHand;
    let pos;
    let mulls = 0;
    for (;;) {
      shuffle();
      const seven = Array.from(order.subarray(0, hand));
      const lands = seven.filter((i) => info[i].land).length;
      const bottom = Math.max(0, mulls - (freeMulligan ? 1 : 0));
      const ok = lands >= 2 && lands <= 5;
      const nextBottom = Math.max(0, mulls + 1 - (freeMulligan ? 1 : 0));
      if (ok || hand - nextBottom < 5) {
        // Bottom the costliest spells, or lands when there are too many
        seven.sort((a, b) => (info[a].land - info[b].land) || (info[b].mv - info[a].mv));
        const keepLands = seven.filter((i) => info[i].land);
        const keepSpells = seven.filter((i) => !info[i].land);
        for (let k = 0; k < bottom; k++) {
          if (keepLands.length > Math.ceil((hand - bottom) / 2) || !keepSpells.length) keepLands.pop();
          else keepSpells.shift();
        }
        inHand = [...keepLands, ...keepSpells];
        pos = hand;
        break;
      }
      mulls++;
    }

    const battlefield = []; // lands: { colors, ready }
    const rocks = []; // { amount, any, ready }
    const castBy = goals.map(() => 0);
    let remaining = goals.length;
    for (let turn = 1; turn <= turns && remaining; turn++) {
      if (turn > 1 && pos < n) inHand.push(order[pos++]);
      // Land drop: untapped first
      let pick = -1;
      for (let h = 0; h < inHand.length; h++) {
        const c = info[inHand[h]];
        if (!c.land) continue;
        if (pick < 0 || (info[inHand[pick]].tapped && !c.tapped)) pick = h;
      }
      if (pick >= 0) {
        const c = info[inHand[pick]];
        battlefield.push({ colors: c.colors, ready: c.tapped ? turn + 1 : turn });
        inHand.splice(pick, 1);
      }
      const usableLands = battlefield.filter((l) => l.ready <= turn);
      const usableRocks = rocks.filter((r) => r.ready <= turn);
      const mana = usableLands.length + usableRocks.reduce((s, r) => s + r.amount, 0);
      const anyColor = usableRocks.filter((r) => r.any).length;
      // Commanders castable now
      goals.forEach((g, gi) => {
        if (castBy[gi] || mana < g.mv) return;
        let short = 0;
        for (const [color, need] of g.pips) {
          const have = usableLands.filter((l) => l.colors.has(color)).length;
          short += Math.max(0, need - have);
        }
        if (short <= anyColor) {
          castBy[gi] = turn;
          remaining--;
        }
      });
      // Ramp from hand, cheapest first, with what's left
      let left = mana;
      const ramps = inHand.map((idx, h) => ({ idx, h })).filter(({ idx }) => info[idx].ramp).sort((a, b) => info[a.idx].mv - info[b.idx].mv);
      const cast = new Set();
      for (const { idx, h } of ramps) {
        const c = info[idx];
        if (c.mv > left) break;
        left -= c.mv;
        cast.add(h);
        if (c.out.land) battlefield.push({ colors: new Set(SOURCE_COLORS), ready: turn + 1 });
        else rocks.push({ amount: c.out.amount, any: c.out.any, ready: turn + 1 });
      }
      if (cast.size) inHand = inHand.filter((_, h) => !cast.has(h));
    }
    goals.forEach((g, gi) => {
      if (!castBy[gi]) return;
      const arr = out.get(g.name);
      for (let k = castBy[gi]; k <= turns; k++) arr[k]++;
    });
  }
  for (const arr of out.values()) for (let k = 0; k < arr.length; k++) arr[k] /= trials;
  return { byTurn: out, trials };
}

/** The deck with its land drops swapped for `lands` (commanders and spells kept). */
export function withLandBase(cards, lands) {
  const keep = (cards || []).filter((c) => (c.board_type || 'mainboard') !== 'mainboard' || c.is_commander || !isLandDrop(c) || isMdfcLand(c));
  return [...keep, ...(lands || []).map((l) => ({ ...l, board_type: 'mainboard', is_commander: false, quantity: qtyOf(l) }))];
}

/**
 * Mana base health for a deck.
 *
 * @param cards deck cards: { name, quantity, board_type, is_commander, type_line, oracle_text,
 *   mana_cost, cmc, layout, color_identity, card_id }
 * @param options.commander  is it a Commander-style deck (default: any card is_commander)
 * @param options.fullSize   cards the library should have (99 for Commander, 60 otherwise)
 * @param options.lands      optional replacement land drops (see evaluateManabase)
 * @param options.seed, options.trials  for the commander simulation
 * @returns {{ score, checks, breakdown, stats }}
 */
export function manabaseHealth(cards, options = {}) {
  const deckCards = options.lands ? withLandBase(cards, options.lands) : cards || [];
  const { library, commanders } = splitDeck(deckCards);
  const commanderDeck = options.commander ?? commanders.length > 0;
  const fullSize = options.fullSize || (commanderDeck ? 99 : 60);
  const freeMulligan = options.freeMulligan ?? commanderDeck;
  const deckSize = sumQty(library);
  const pace = deckPace(deckSize, fullSize);
  const unfinished = pace < 0.95;

  const landCards = library.filter(isLandDrop);
  const spells = library.filter((c) => !isLandDrop(c));
  const mdfcs = library.filter(isMdfcLand);
  const landDrops = sumQty(landCards);
  const realLands = landDrops - sumQty(mdfcs);
  const landValue = realLands + 0.5 * sumQty(mdfcs);
  const spellCount = sumQty(spells) + sumQty(mdfcs);
  const mvCards = [...spells, ...mdfcs];
  const avgMv = spellCount ? mvCards.reduce((s, c) => s + castValue(c) * qtyOf(c), 0) / spellCount : 0;
  const cheapCards = spells.filter((c) => castValue(c) <= 2 && (isCantrip(c) || ['ramp', 'draw'].some((r) => healthRoles(c).has(r))));
  const cheap = sumQty(cheapCards);
  const rampCards = spells.filter((c) => healthRoles(c).has('ramp'));
  const cheapRamp = rampCards.filter((c) => castValue(c) <= 2);

  const mb = analyzeManaBase(deckCards, { onDraw: false, freeMulligan });
  const deckColors = commanderDeck && commanders.length
    ? SOURCE_COLORS.filter((c) => c !== 'C' && commanders.some((k) => String(k.color_identity || '').includes(c)))
    : SOURCE_COLORS.filter((c) => c !== 'C' && mb.colors.some((x) => x.color === c && x.pips > 0));

  const checks = [];
  const scaleNote = unfinished ? ` Scaled to this unfinished deck (${deckSize} of ${fullSize} cards).` : '';

  // 1 Land count
  {
    const full = karstenLands({ avgMv, cheap: unfinished && pace > 0 ? cheap / pace : cheap, size: fullSize });
    const target = round1(full * pace);
    const tol = fullSize >= 90 ? { strength: 1, adequate: 2, caution: 4 } : { strength: 0.75, adequate: 1.5, caution: 3 };
    const bands = Object.fromEntries(Object.entries(tol).map(([k, v]) => [k, Math.max(0.5, v * pace)]));
    const r = rateNear(landValue, target, bands);
    checks.push({
      id: 'land-count',
      label: 'Land count',
      value: landValue,
      display: `${landValue % 1 ? landValue.toFixed(1) : landValue} lands`,
      target: `${target.toFixed(1)} (±${bands.adequate % 1 ? bands.adequate.toFixed(1) : bands.adequate})`,
      targetValue: target,
      ...r,
      weight: 1.5,
      note: `Karsten's formula for ${fullSize >= 90 ? 99 : 60}-card decks with average mana value ${avgMv.toFixed(2)} and ${cheap} cheap draw or ramp spells (mana value 2 or less). Double-faced spell/lands count half.${scaleNote}`,
      hint: landValue < target ? `About ${Math.round(target - landValue)} more ${Math.round(target - landValue) === 1 ? 'land' : 'lands'} would hit the target.` : landValue > target + bands.adequate ? `About ${Math.round(landValue - target)} fewer lands would hit the target.` : null,
      source: KARSTEN_SOURCE,
      cards: cardList(landCards),
    });
  }

  // 2 Colored costs at Karsten's 90%
  {
    const failing = new Map();
    let total = 0;
    let ok = 0;
    const byCard = new Map();
    for (const req of mb.requirements) {
      for (const c of req.cards) {
        const prev = byCard.get(c.name) || { quantity: c.quantity, ok: true, worst: 1, card: c.card };
        prev.ok = prev.ok && req.ok;
        prev.worst = Math.min(prev.worst, req.probability);
        byCard.set(c.name, prev);
      }
    }
    for (const [name, v] of byCard) {
      total += v.quantity;
      if (v.ok) ok += v.quantity;
      else failing.set(name, v);
    }
    const value = total ? ok / total : 1;
    const applies = mb.canCompute && total > 0;
    checks.push({
      id: 'colored-costs',
      label: 'Colored costs on curve',
      value,
      display: applies ? `${pct(value)} of colored spells` : 'Nothing to check yet',
      target: '≥ 85% of spells at Karsten\'s 90%',
      ...(applies ? rateAtLeast(value, { strength: 0.95, adequate: 0.85, caution: 0.65 }) : { rating: null, points: null }),
      applies,
      weight: 2,
      note: 'For each spell, the exact chance of having enough sources of each of its colors by the turn its mana value says, given you hit your land drops, with London mulligans. A spell passes at 90%. Listed: spells that miss, with their chance.',
      source: KARSTEN_COLOR_SOURCE,
      cards: [...failing].sort((a, b) => a[1].worst - b[1].worst).map(([name, v]) => ({ name, quantity: v.quantity, card_id: v.card?.card_id ?? null, detail: pct(v.worst) })),
    });
  }

  // 3 Color balance
  {
    const colors = mb.colors.filter((c) => c.color !== 'C' && deckColors.includes(c.color));
    const totalPips = colors.reduce((s, c) => s + c.pips, 0);
    const totalSources = colors.reduce((s, c) => s + c.sources, 0);
    const rows = colors.map((c) => ({
      color: c.color,
      pipShare: totalPips ? c.pips / totalPips : 0,
      sourceShare: totalSources ? c.sources / totalSources : 0,
      sources: c.sources,
      pips: c.pips,
    }));
    const worst = rows.reduce((w, r) => (!w || r.pipShare - r.sourceShare > w.pipShare - w.sourceShare ? r : w), null);
    const gap = worst ? Math.max(0, worst.pipShare - worst.sourceShare) : 0;
    const applies = rows.filter((r) => r.pips > 0).length >= 2 && totalSources > 0;
    checks.push({
      id: 'color-balance',
      label: 'Color balance',
      value: gap,
      display: applies ? (gap > 0.005 ? `${COLOR_NAMES[worst.color]} ${pct(worst.pipShare)} of pips, ${pct(worst.sourceShare)} of sources` : 'Sources match pips') : 'One color',
      target: 'No color more than 10 points short',
      ...(applies ? rateAtMost(gap, { strength: 0.05, adequate: 0.1, caution: 0.18 }, 0.35) : { rating: null, points: null }),
      applies,
      weight: 1,
      note: 'Each color\'s share of the colored pips in your spells against its share of your colored sources (a dual counts for both colors).',
      source: OWN('a color 10 points short of its pip share is noticeable; 18 is a problem'),
      colors: rows.map((r) => ({ ...r, pipShare: round1(r.pipShare * 100), sourceShare: round1(r.sourceShare * 100) })),
      cards: [],
    });
  }

  // 4 Commander castable on curve
  if (commanderDeck) {
    const sim = commanders.length && deckSize >= 20
      ? simulateCommanderCast(library, commanders, { trials: options.trials || 10000, seed: options.seed || 1, freeMulligan })
      : null;
    let worst = null;
    for (const c of commanders) {
      const arr = sim?.byTurn.get(c.name);
      if (!arr) continue;
      const turn = Math.max(1, Math.min(10, parseManaCost(c.mana_cost).mv));
      const onCurve = arr[turn];
      const late = arr[Math.min(10, turn + 1)];
      if (!worst || onCurve < worst.onCurve) worst = { name: c.name, turn, onCurve, late, byTurn: arr.slice(1).map((p) => round1(p * 100)) };
    }
    const applies = !!worst;
    checks.push({
      id: 'commander-cast',
      label: 'Commander on curve',
      value: worst?.onCurve ?? null,
      display: applies ? `${pct(worst.onCurve)} by turn ${worst.turn} · ${pct(worst.late)} by turn ${worst.turn + 1}` : commanders.length ? 'Too few cards to simulate' : 'No commander set',
      target: '≥ 55% by its mana value turn',
      ...(applies ? rateAtLeast(worst.onCurve, { strength: 0.7, adequate: 0.55, caution: 0.4 }) : { rating: null, points: null }),
      applies,
      weight: 1.5,
      note: `${(sim?.trials || 10000).toLocaleString()} simulated games on the play: mulligan hands with fewer than 2 or more than 5 lands (first one free), play a land a turn (untapped first), cast ramp from hand; rocks and dorks help from the next turn. Castable when total mana covers the mana value and each color's pips are covered. Seeded, so the same list always gets the same number.`,
      source: OWN('the Command Zone\'s 38-land template gives a four-drop commander on curve about two games in three'),
      commander: worst,
      cards: cardList(commanders),
    });
  }

  // 5 Mana acceleration (Commander)
  if (commanderDeck) {
    const n = sumQty(cheapRamp);
    const bands = { strength: 7 * pace, adequate: 4 * pace, caution: 2 * pace };
    checks.push({
      id: 'acceleration',
      label: 'Mana acceleration',
      value: n,
      display: `${n} ramp ${n === 1 ? 'piece' : 'pieces'} at 2 mana or less`,
      target: `≥ ${Math.round(bands.adequate)}`,
      targetValue: bands.adequate,
      ...rateAtLeast(n, bands),
      weight: 1,
      note: `Cheap ramp gets you ahead of the table and casts your commander early. ${sumQty(rampCards)} ramp cards in all (see Deck health).${scaleNote}`,
      source: OWN('about 4 two-mana-or-less ramp pieces; most of the Command Zone\'s 10 ramp should be cheap'),
      cards: cardList(cheapRamp, (c) => ({ detail: `${castValue(c)} mana` })),
    });
  }

  // 6 Tapped lands
  {
    const tapped = landCards.filter(entersTapped);
    const n = sumQty(tapped);
    const share = landDrops ? n / landDrops : 0;
    checks.push({
      id: 'tapped-lands',
      label: 'Tapped lands',
      value: share,
      display: `${n} of ${landDrops} lands (${pct(share)})`,
      target: '≤ 12% of lands',
      ...(landDrops ? rateAtMost(share, { strength: 0.05, adequate: 0.12, caution: 0.2 }, 0.4) : { rating: null, points: null }),
      applies: landDrops > 0,
      weight: 0.75,
      note: 'Lands that always enter tapped. Shocks, checklands and others that are only sometimes tapped are not counted.',
      source: OWN('every tapped land costs a mana on the turn it comes down'),
      cards: cardList(tapped),
    });
  }

  const canOdds = deckSize >= 20 && landDrops > 0;
  // 7 Opening hand: lands, plus permanent ramp costing 0-1 (Sol Ring, mana dorks), which keep a hand too
  {
    const fast = spells.filter((c) => castValue(c) <= 1 && healthRoles(c).has('ramp') && !/\b(?:Instant|Sorcery)\b/.test(cardFaces(c).front.type));
    const mana = landDrops + sumQty(fast);
    const p = canOdds ? hypergeometricAtLeast(deckSize, mana, 7, 2) - hypergeometricAtLeast(deckSize, mana, 7, 6) : null;
    checks.push({
      id: 'opening-hand',
      label: 'Opening hand',
      value: p,
      display: canOdds ? `${pct(p)} of sevens have 2-5 mana sources` : 'Too few cards',
      target: '≥ 78%',
      ...(canOdds ? rateAtLeast(p, { strength: 0.84, adequate: 0.78, caution: 0.7 }) : { rating: null, points: null }),
      applies: canOdds,
      weight: 1,
      note: `Exact chance a seven-card hand from ${deckSize} cards has 2 to 5 mana sources, before any mulligan: ${landDrops} land drops${fast.length ? ` and ${sumQty(fast)} ramp permanents costing 0 or 1 (listed)` : ''}.`,
      source: OWN('a 38-land Commander deck keeps 82% of sevens and a 24-land 60-card deck 84%'),
      cards: cardList(fast, (c) => ({ detail: `${castValue(c)} mana` })),
    });
  }

  // 8 Land drops
  {
    const p = canOdds ? castProbability({ deckSize, lands: landDrops, sources: landDrops, need: 0, turn: 4, freeMulligan }).landDrops : null;
    checks.push({
      id: 'land-drops',
      label: 'Land drops',
      value: p,
      display: canOdds ? `${pct(p)} to hit four lands by turn four` : 'Too few cards',
      target: '≥ 62%',
      ...(canOdds ? rateAtLeast(p, { strength: 0.72, adequate: 0.62, caution: 0.5 }) : { rating: null, points: null }),
      applies: canOdds,
      weight: 1,
      note: `Exact chance of four land drops by turn four on the play with London mulligans (keep 2-5 lands in seven${freeMulligan ? ', first mulligan free' : ''}). Ramp is not counted here.`,
      source: OWN('68.5% is what 38 lands in 99 gives: the Command Zone\'s template'),
      cards: [],
    });
  }

  // 9 Flood risk
  {
    const p = canOdds ? hypergeometricAtLeast(deckSize, landDrops, Math.min(12, deckSize), 7) : null;
    checks.push({
      id: 'flood',
      label: 'Flood risk',
      value: p,
      display: canOdds ? `${pct(p)} to see 7+ lands in 12 cards` : 'Too few cards',
      target: '≤ 15%',
      ...(canOdds ? rateAtMost(p, { strength: 0.1, adequate: 0.15, caution: 0.22 }, 0.4) : { rating: null, points: null }),
      applies: canOdds,
      weight: 0.5,
      note: 'Exact chance that seven or more of your first twelve cards (turn six on the play) are lands. Card draw and land-matters cards soften this.',
      source: OWN('a 38-land Commander deck floods 12% of the time'),
      cards: [],
    });
  }

  // 10 Colorless lands
  {
    const map = resolveSources(library, { commanderColors: deckColors.length ? deckColors : null });
    const dead = landCards.filter((c) => !(map.get(c)?.colors || []).some((k) => deckColors.includes(k)));
    const n = sumQty(dead);
    const share = landDrops ? n / landDrops : 0;
    const applies = landDrops > 0 && deckColors.length > 0;
    checks.push({
      id: 'colorless-lands',
      label: 'Lands off your colors',
      value: share,
      display: `${n} of ${landDrops} lands`,
      target: '≤ 12% of lands',
      ...(applies ? rateAtMost(share, { strength: 0.05, adequate: 0.12, caution: 0.2 }, 0.4) : { rating: null, points: null }),
      applies,
      weight: 0.75,
      note: 'Lands that make none of your colors: utility lands and colorless lands. Each one is a land that can\'t pay a colored pip.',
      source: OWN('a few utility lands are fine; more than one in eight strains colored costs'),
      cards: cardList(dead),
    });
  }

  const score = weightedScore(checks);
  return {
    score,
    checks,
    breakdown: scoreBreakdown(checks),
    stats: {
      deckSize,
      fullSize,
      unfinished,
      lands: landDrops,
      mdfcLands: sumQty(mdfcs),
      avgMv: Math.round(avgMv * 100) / 100,
      cheapDrawRamp: cheap,
      colors: deckColors,
    },
  };
}

/**
 * Mana base health with a hypothetical set of lands, for land packages: same report as
 * manabaseHealth(), with the deck's land drops swapped for `lands` (each { name, quantity,
 * type_line, oracle_text, layout }). Double-faced spell/lands stay with the spells.
 */
export function evaluateManabase(cards, lands, options = {}) {
  return manabaseHealth(cards, { ...options, lands });
}
