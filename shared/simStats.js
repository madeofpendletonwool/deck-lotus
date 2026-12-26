/**
 * Deck simulations: which games to play, and what their results do and don't say.
 *
 * A run has one or two arms: the deck, or two versions of it. Both arms play the same games: the
 * same seeds, seats and opponents. Results are { game, outcome, winner, first, turns, ms } where
 * outcome is 'win' (somebody won), 'draw', 'unfinished' (cut off) or 'crashed', and `winner` and
 * `first` (who started) are deck indexes (see planGames).
 */
import { getFormat, resolveRules } from './formats.js';
import { wilson } from './winRates.js';

export const SIM_DIFFICULTIES = [
  { id: 'Easy', label: 'Easy' },
  { id: 'Medium', label: 'Medium' },
];

/** Commander formats Phase has rules for, and the most players it seats in them. */
const COMMANDER_SIM = { commander: 4, predh: 4, paupercommander: 4, duel: 2, brawl: 2, standardbrawl: 2 };

/**
 * How a deck format is simulated: { format (the runner's name), commander, pods }, or null when
 * it can't be. `pods` says whether four-player games are possible.
 */
export function simFormat(formatId) {
  if (Object.hasOwn(COMMANDER_SIM, formatId)) {
    return { format: formatId === 'predh' ? 'commander' : formatId, commander: true, pods: COMMANDER_SIM[formatId] === 4 };
  }
  if (getFormat(formatId)?.group === 'Constructed') return { format: 'constructed', commander: false, pods: false };
  return null;
}

/** Why a deck can't be simulated, or null. `deck` is in Phase's shape (shared/phaseDeck.js). */
export function simProblem(deck, formatId) {
  const how = simFormat(formatId);
  if (!how) return formatId ? `Simulations don't cover ${getFormat(formatId)?.label || formatId} decks` : 'Pick a format for this deck first';
  const commanders = deck.commander?.length || 0;
  const size = deck.main.reduce((n, c) => n + c.count, 0) + commanders;
  if (how.commander && !commanders) return 'This deck has no commander';
  if (how.commander && commanders > 2) return 'This deck has more than two commanders';
  const need = resolveRules(formatId)?.deckSize || {};
  const least = need.exact || need.min || 0;
  if (size < least) return `This deck has ${size} of ${least} cards`;
  if (size > 250) return 'This deck is too big to simulate';
  return null;
}

/**
 * The second deck's cards in the first deck's order, with new cards in the places of the ones
 * they replaced. Shuffles depend on that order, so with one seed two versions of a deck draw the
 * same cards at the same time except where the lists differ, and a comparison is far less noisy.
 */
export function alignMain(base, next) {
  const left = new Map(next.map((e) => [e.name, e.count]));
  const slots = base.map((e) => {
    if (!left.has(e.name)) return { hole: e.count };
    const entry = { name: e.name, count: left.get(e.name) };
    left.delete(e.name);
    return entry;
  });
  for (const [name, count] of left) {
    const same = slots.findIndex((s) => s.hole === count);
    const at = same >= 0 ? same : slots.findIndex((s) => s.hole);
    if (at >= 0) slots[at] = { name, count };
    else slots.push({ name, count });
  }
  return slots.filter((s) => s.name);
}

/**
 * The games of a run. Decks are numbered arms first (0, or 0 and 1), then opponents. In a pod
 * every opponent is at the table; head to head they take turns. The deck changes seats as it
 * goes. Game numbers count rounds times arms, so arm = game % arms and round = floor(game / arms),
 * and both versions of a round sit next to each other: a run stopped early still compares evenly.
 */
export function planGames({ arms = 1, opponents, rounds, pod = false, seed }) {
  const games = [];
  const opponentDecks = Array.from({ length: opponents }, (_, i) => arms + i);
  for (let round = 0; round < rounds; round++) {
    const faced = pod ? opponentDecks : [opponentDecks[round % opponents]];
    const seat = (pod ? round : Math.floor(round / opponents)) % (faced.length + 1);
    for (let arm = 0; arm < arms; arm++) {
      games.push({ game: round * arms + arm, seed: seed + round, seat, table: [arm, ...faced] });
    }
  }
  return games;
}

const proportion = (wins, n) => {
  const { low, high } = wilson(wins, n);
  return { wins, n, rate: n ? wins / n : null, low, high };
};

/**
 * One arm's results. Win rates are out of the games somebody won: draws, games that were cut off
 * and crashed games are counted on their own. Turns are rounds of the table, so a four-player
 * game that ended on turn 32 took 8.
 */
export function summarizeArm(results, { arms = 1, arm = 0, players = 2 } = {}) {
  const mine = results.filter((r) => r.game % arms === arm);
  const won = mine.filter((r) => r.outcome === 'win');
  const wins = (list) => list.filter((r) => r.winner === arm).length;
  const count = (outcome) => mine.filter((r) => r.outcome === outcome).length;
  const started = won.filter((r) => r.first === arm);
  const followed = won.filter((r) => r.first !== arm);
  const lengths = mine.filter((r) => (r.outcome === 'win' || r.outcome === 'draw') && r.turns > 0).map((r) => r.turns / players);
  return {
    played: mine.length,
    ...proportion(wins(won), won.length),
    losses: won.length - wins(won),
    draws: count('draw'),
    unfinished: count('unfinished'),
    crashed: count('crashed'),
    avgTurns: lengths.length ? lengths.reduce((a, b) => a + b, 0) / lengths.length : null,
    onPlay: proportion(wins(started), started.length),
    onDraw: proportion(wins(followed), followed.length),
  };
}

/**
 * Per opponent deck. Head to head: the arm's record against each. In a pod: how many of the
 * games each opponent won, since they're all in every game.
 */
export function byOpponent(results, { arms = 1, arm = 0, opponents, pod = false }) {
  const won = results.filter((r) => r.game % arms === arm && r.outcome === 'win');
  return Array.from({ length: opponents }, (_, i) => {
    if (pod) return proportion(won.filter((r) => r.winner === arms + i).length, won.length);
    const against = won.filter((r) => Math.floor(r.game / arms) % opponents === i);
    return proportion(against.filter((r) => r.winner === arm).length, against.length);
  });
}

/** Two-sided exact McNemar test: how likely is a split of b and c, or a wider one, by luck? */
export function mcnemar(b, c) {
  const n = b + c;
  let term = 0.5 ** n;
  let tail = 0;
  for (let k = 0; k <= Math.min(b, c); k++) {
    tail += term;
    term *= (n - k) / (k + 1);
  }
  return Math.min(1, 2 * tail);
}

/**
 * Two versions of a deck over the same rounds. Only rounds that both versions finished count,
 * and only the ones they finished differently say which is better. `diff` is version B's win rate
 * minus version A's, with an Agresti–Min 95% interval for paired proportions.
 *
 * verdict: 'better' or 'worse' (B against A), 'unclear' (can't be told apart), or 'none' (no
 * round finished by both). It takes both the exact test and the interval to call a difference.
 */
export function compareArms(results) {
  const rounds = new Map();
  for (const r of results) {
    if (r.outcome !== 'win') continue;
    const round = Math.floor(r.game / 2);
    const arm = r.game % 2;
    if (!rounds.has(round)) rounds.set(round, []);
    rounds.get(round)[arm] = r.winner === arm;
  }
  const pairs = [...rounds.values()].filter((p) => p[0] !== undefined && p[1] !== undefined);
  const n = pairs.length;
  if (!n) return { pairs: 0, onlyA: 0, onlyB: 0, diff: null, low: -1, high: 1, p: 1, verdict: 'none' };
  const onlyA = pairs.filter(([a, b]) => a && !b).length;
  const onlyB = pairs.filter(([a, b]) => b && !a).length;
  const N = n + 2;
  const centre = (onlyB - onlyA) / N;
  const half = (1.96 * Math.sqrt(onlyA + onlyB + 1 - (onlyB - onlyA) ** 2 / N)) / N;
  const low = Math.max(-1, centre - half);
  const high = Math.min(1, centre + half);
  const p = mcnemar(onlyA, onlyB);
  const clear = p < 0.05 && (low > 0 || high < 0);
  return { pairs: n, onlyA, onlyB, diff: (onlyB - onlyA) / n, low, high, p, verdict: clear ? (onlyB > onlyA ? 'better' : 'worse') : 'unclear' };
}
