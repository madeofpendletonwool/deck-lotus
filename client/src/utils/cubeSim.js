/**
 * Simulated drafts: many full drafts where every seat is a bot, to see what the cube's structure
 * produces. How often each color pair ends up with enough playables, how much fixing a seat gets,
 * how lopsided packs are, which cards bots take early or leave, and whether archetypes come
 * together.
 *
 * Structural only. The bots rank cards by EDHREC popularity and rarity and settle into two colors;
 * they know nothing about synergy or how strong a card is in this cube. So this says "the cube
 * makes it hard to end up in Simic", not "Simic is weak".
 *
 * Pure and steppable (runs a few drafts per call) so the page can show progress without freezing.
 */
import {
  COLORS,
  GUILDS,
  colorsOf,
  colorKey,
  colorCategoryOf,
  isLand,
  isFixing,
  producedColors,
  tagsOf,
  makePacks,
  botPick,
  colorCommitment,
  seededRandom,
  newSeed,
  cubeCards,
} from './cube.js';
import { normalizeArchetypes } from './cubeInsights.js';

/** A 40-card deck plays 23 spells. */
export const PLAYABLES_NEEDED = 23;
/** Archetype cards in a deck for the archetype to count as having come together. */
export const ARCHETYPE_CORE = 8;

const PAIR_IDS = GUILDS.map((g) => g.id);
const pairOf = (colors) => {
  const key = colorKey(colors);
  return PAIR_IDS.find((id) => colorKey(id.split('')) === key) || null;
};

/** The two colors a pool leans toward: what the bot was drafting. */
export function poolPair(picks) {
  const w = colorCommitment(picks);
  const top = COLORS.filter((c) => w[c] > 0).sort((a, b) => w[b] - w[a]).slice(0, 2);
  if (top.length < 2) {
    // A mono-color pool: pair it with its strongest other color, or white as a placeholder
    const rest = COLORS.filter((c) => !top.includes(c));
    top.push(rest[0]);
  }
  return pairOf(top);
}

/** Can a deck in `pair` play this card? Colorless always; hybrid if either half fits. */
export function castableIn(card, pair) {
  const colors = colorsOf(card);
  if (!colors.length) return true;
  if (colorCategoryOf(card) === 'H') return colors.some((c) => pair.includes(c));
  return colors.every((c) => pair.includes(c));
}

const cardKey = (card) => String(card.deck_card_id ?? card.name);

/**
 * A simulation that runs in steps. Call step(n) until done, then read result().
 * options: runs, seats, packsPerPlayer, packSize, seed, archetypes
 */
export function createSimulation(cards, options = {}) {
  const settings = {
    runs: 100,
    seats: 8,
    packsPerPlayer: 3,
    packSize: 15,
    seed: newSeed(),
    ...options,
  };
  const rng = seededRandom(settings.seed);
  const pool = cubeCards(cards);
  const archetypes = normalizeArchetypes(settings.archetypes).filter((a) => a.colors.length >= 1);
  const archetypeTags = archetypes.map((a) => a.name.toLowerCase());

  const byKey = new Map(pool.map((c) => [cardKey(c), c]));
  const cardStats = new Map(pool.map((c) => [cardKey(c), { seen: 0, picked: 0, pickSum: 0, played: 0, firstPicks: 0 }]));
  const pairStats = Object.fromEntries(PAIR_IDS.map((id) => [id, { seats: 0, playables: 0, colored: 0, decks: 0, fixing: 0 }]));
  const colorPicks = Object.fromEntries(COLORS.map((c) => [c, 0]));
  const colorPlayed = Object.fromEntries(COLORS.map((c) => [c, 0]));
  const packStats = {
    packs: 0,
    perColor: Object.fromEntries(COLORS.map((c) => [c, { total: 0, empty: 0 }])),
    noFixing: 0,
    fixingTotal: 0,
  };
  const archStats = archetypes.map((a) => ({ ...a, seats: 0, cards: 0, core: 0 }));
  let seatsTotal = 0;
  let playablesTotal = 0;
  let coloredTotal = 0;
  let decksTotal = 0;
  let fixingTotal = 0;
  let onPairFixingTotal = 0;
  let done = 0;
  let short = 0;
  let packSize = settings.packSize;

  // Card facts that don't change between drafts
  const facts = new Map(pool.map((c) => [cardKey(c), {
    land: isLand(c),
    fixing: isFixing(c),
    produced: isLand(c) || isFixing(c) ? producedColors(c) : [],
    colors: colorsOf(c),
    arch: tagsOf(c).map((t) => t.toLowerCase()).filter((t) => archetypeTags.includes(t)),
  }]));

  function runOne() {
    const dealt = makePacks(pool, settings, rng);
    short = dealt.short;
    packSize = dealt.packSize;
    if (!packSize) return;
    const { seats } = settings;
    const picks = Array.from({ length: seats }, () => []);

    for (const round of dealt.packs) {
      for (const pack of round) {
        packStats.packs++;
        let fixing = 0;
        const counts = Object.fromEntries(COLORS.map((c) => [c, 0]));
        for (const card of pack) {
          const f = facts.get(cardKey(card));
          cardStats.get(cardKey(card)).seen++;
          for (const c of f.colors) if (f.colors.length === 1) counts[c]++;
          if (f.fixing) fixing++;
        }
        for (const c of COLORS) {
          packStats.perColor[c].total += counts[c];
          if (!counts[c]) packStats.perColor[c].empty++;
        }
        packStats.fixingTotal += fixing;
        if (!fixing) packStats.noFixing++;
      }
    }

    for (let r = 0; r < dealt.packs.length; r++) {
      let current = dealt.packs[r].map((p) => [...p]);
      const left = r % 2 === 0;
      let pickInPack = 0;
      while (current[0].length) {
        pickInPack++;
        for (let seat = 0; seat < seats; seat++) {
          const pack = current[seat];
          if (!pack.length) continue;
          const i = botPick(pack, picks[seat], rng);
          const card = pack.splice(i, 1)[0];
          picks[seat].push(card);
          const s = cardStats.get(cardKey(card));
          s.picked++;
          s.pickSum += pickInPack;
          if (pickInPack === 1) s.firstPicks++;
        }
        current = current.map((_, seat) => current[left ? (seat - 1 + seats) % seats : (seat + 1) % seats]);
      }
    }

    for (const seatPicks of picks) {
      const pair = poolPair(seatPicks);
      let playables = 0;
      let colored = 0;
      let fixing = 0;
      let onPair = 0;
      const archCount = new Map();
      for (const card of seatPicks) {
        const key = cardKey(card);
        const f = facts.get(key);
        for (const c of f.colors) colorPicks[c] += 1 / f.colors.length;
        if (f.fixing) {
          fixing++;
          if (pair.split('').every((c) => f.produced.includes(c))) onPair++;
        }
        if (f.land) {
          // Utility lands that make no color, or one of the pair's, make the deck too
          if (!f.produced.length || pair.split('').some((c) => f.produced.includes(c))) cardStats.get(key).played++;
          continue;
        }
        if (castableIn(card, pair)) {
          playables++;
          if (f.colors.length) colored++;
          for (const c of f.colors) colorPlayed[c] += 1 / f.colors.length;
          cardStats.get(key).played++;
          for (const t of f.arch) archCount.set(t, (archCount.get(t) || 0) + 1);
        }
      }
      const p = pairStats[pair];
      p.seats++;
      p.playables += playables;
      p.colored += colored;
      p.fixing += onPair;
      if (playables >= PLAYABLES_NEEDED) p.decks++;
      seatsTotal++;
      playablesTotal += playables;
      coloredTotal += colored;
      if (playables >= PLAYABLES_NEEDED) decksTotal++;
      fixingTotal += fixing;
      onPairFixingTotal += onPair;
      for (const a of archStats) {
        // The archetype's colors fit the seat's pair (a two-color archetype must match it)
        if (!a.colors.split('').every((c) => pair.includes(c))) continue;
        const n = archCount.get(a.name.toLowerCase()) || 0;
        a.seats++;
        a.cards += n;
        if (n >= ARCHETYPE_CORE) a.core++;
      }
    }
  }

  return {
    settings,
    get done() {
      return done;
    },
    get finished() {
      return done >= settings.runs;
    },
    step(n = 5) {
      for (let i = 0; i < n && done < settings.runs; i++) {
        runOne();
        done++;
        if (!packSize) {
          done = settings.runs;
          break;
        }
      }
      return done;
    },
    result() {
      const drafts = done || 1;
      const seats = seatsTotal || 1;
      const cardsPerDraft = settings.seats * settings.packsPerPlayer * packSize;
      const cubeSize = pool.reduce((s, c) => s + (c.quantity ?? 1), 0);
      const colorTotal = COLORS.reduce((s, c) => s + colorPicks[c], 0) || 1;
      const playedTotal = COLORS.reduce((s, c) => s + colorPlayed[c], 0) || 1;
      const cubeColor = Object.fromEntries(COLORS.map((c) => [c, 0]));
      for (const card of pool) {
        const colors = colorsOf(card);
        for (const c of colors) cubeColor[c] += (card.quantity ?? 1) / colors.length;
      }
      const cubeColorTotal = COLORS.reduce((s, c) => s + cubeColor[c], 0) || 1;
      const cardsOut = [...cardStats].map(([key, s]) => ({
        card: byKey.get(key),
        seenRate: s.seen / drafts / ((byKey.get(key).quantity ?? 1) || 1),
        picked: s.picked,
        avgPick: s.picked ? s.pickSum / s.picked : null,
        playRate: s.picked ? s.played / s.picked : null,
        firstPickRate: s.seen ? s.firstPicks / s.seen : 0,
      }));
      return {
        drafts: done,
        settings,
        packSize,
        short,
        cubeSize,
        cardsPerDraft,
        seenShare: cubeSize ? Math.min(1, cardsPerDraft / cubeSize) : 0,
        avgPlayables: playablesTotal / seats,
        avgColored: coloredTotal / seats,
        deckRate: decksTotal / seats,
        avgFixing: fixingTotal / seats,
        avgOnPairFixing: onPairFixingTotal / seats,
        pairs: PAIR_IDS.map((id) => {
          const p = pairStats[id];
          return {
            id,
            name: GUILDS.find((g) => g.id === id).name,
            share: p.seats / seats,
            seats: p.seats,
            avgPlayables: p.seats ? p.playables / p.seats : 0,
            avgColored: p.seats ? p.colored / p.seats : 0,
            deckRate: p.seats ? p.decks / p.seats : 0,
            avgFixing: p.seats ? p.fixing / p.seats : 0,
          };
        }),
        colors: COLORS.map((c) => ({
          color: c,
          pickShare: colorPicks[c] / colorTotal,
          playedShare: colorPlayed[c] / playedTotal,
          // Of this color's picked cards, how many ended up castable in the drafter's pair
          playRate: colorPicks[c] ? colorPlayed[c] / colorPicks[c] : 0,
          cubeShare: cubeColor[c] / cubeColorTotal,
        })),
        packs: {
          count: packStats.packs,
          perColor: COLORS.map((c) => ({
            color: c,
            avg: packStats.packs ? packStats.perColor[c].total / packStats.packs : 0,
            emptyRate: packStats.packs ? packStats.perColor[c].empty / packStats.packs : 0,
          })),
          noFixingRate: packStats.packs ? packStats.noFixing / packStats.packs : 0,
          avgFixing: packStats.packs ? packStats.fixingTotal / packStats.packs : 0,
        },
        cards: cardsOut,
        archetypes: archStats.map((a) => ({
          name: a.name,
          colors: a.colors,
          seatShare: a.seats / seats,
          avgCards: a.seats ? a.cards / a.seats : 0,
          coreRate: a.seats ? a.core / a.seats : 0,
        })),
      };
    },
  };
}

/** Run a whole simulation at once (tests, small cubes). */
export function simulateDrafts(cards, options = {}) {
  const sim = createSimulation(cards, options);
  while (!sim.finished) sim.step(50);
  return sim.result();
}
