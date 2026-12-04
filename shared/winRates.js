/**
 * Win rates that are honest about sample size. Shared by cube event analysis
 * (client/src/utils/cubeEvents.js) and deck play logs (shared/playStats.js).
 *
 * A record counts wins, losses and draws, possibly fractionally (a match can count towards a
 * color in proportion to how much of the deck is that color). Its score is wins plus half the
 * draws, and every rate comes with a Wilson 95% interval.
 */

const Z = 1.96;
export const DEFAULT_PRIOR = 10; // results' worth of 50% a shrunk rate starts from

/** Wilson score interval for a proportion; `n` may be fractional (weighted counts). */
export function wilson(successes, n, z = Z) {
  if (!n) return { low: 0, high: 1 };
  const p = successes / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

/** A win rate pulled towards `towards` (50% by default) by `prior` results' worth of evidence. */
export function shrink(score, n, prior = DEFAULT_PRIOR, towards = 0.5) {
  return (score + prior * towards) / (n + prior);
}

/** Score for one side: 1 for a win, 0.5 for a draw, 0 for a loss. */
export function outcomeScore(mine, theirs) {
  return mine > theirs ? 1 : mine < theirs ? 0 : 0.5;
}

export const emptyRecord = () => ({ wins: 0, losses: 0, draws: 0, n: 0, score: 0, gameWins: 0, gameLosses: 0 });

/** Add one result (score 1, 0.5 or 0) to a record, `weight` times; games is [won, lost] when known. */
export function addResult(rec, score, weight = 1, games = null) {
  rec.n += weight;
  rec.score += score * weight;
  if (score === 1) rec.wins += weight;
  else if (score === 0) rec.losses += weight;
  else rec.draws += weight;
  if (games) {
    rec.gameWins += games[0] * weight;
    rec.gameLosses += games[1] * weight;
  }
  return rec;
}

/** Rate and interval for a record; `adjusted` is the shrunk rate when a prior is given. */
export function finish(rec, prior = null) {
  const rate = rec.n ? rec.score / rec.n : null;
  const ci = wilson(rec.score, rec.n);
  return { ...rec, rate, low: ci.low, high: ci.high, adjusted: prior == null ? null : shrink(rec.score, rec.n, prior) };
}

/** "3–2" or "3–2–1" with draws. */
export const recordLabel = (r) => `${Math.round(r.wins)}–${Math.round(r.losses)}${r.draws ? `–${Math.round(r.draws)}` : ''}`;

/**
 * Too little data to read anything into: fewer than `minN` results, or an interval wider than
 * `maxWidth` (a 95% interval 50 points wide says almost nothing).
 */
export function isThin(r, { minN = 5, maxWidth = 0.5 } = {}) {
  return !r || !r.n || r.n < minN || r.high - r.low > maxWidth;
}
