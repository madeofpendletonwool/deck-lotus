/**
 * The rating scale every deck health check uses: a value is compared with three thresholds and
 * comes out Strength, Adequate, Caution or Weakness, plus a 0-100 score that moves smoothly with
 * the value so two decks in the same band still differ.
 *
 *   points:  Weakness 0-35, Caution 35-65, Adequate 65-85, Strength 85-100
 *
 * A check is "more is better" (ramp count), "less is better" (tapped lands) or a target to sit
 * close to (land count, scored on the distance from it). Pure, no DOM.
 */

export const RATINGS = {
  strength: { id: 'strength', label: 'Strength', rank: 3 },
  adequate: { id: 'adequate', label: 'Adequate', rank: 2 },
  caution: { id: 'caution', label: 'Caution', rank: 1 },
  weakness: { id: 'weakness', label: 'Weakness', rank: 0 },
};

const BAND = { weakness: [0, 35], caution: [35, 65], adequate: [65, 85], strength: [85, 100] };

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const lerp = ([a, b], t) => a + (b - a) * clamp(t, 0, 1);

/**
 * Rate a value where more is better.
 * @param bands { strength, adequate, caution }: the least value that earns each rating
 * @returns {{ rating: string, points: number }}
 */
export function rateAtLeast(value, { strength, adequate, caution }) {
  const v = Number(value) || 0;
  if (v >= strength) {
    const over = strength > adequate ? (v - strength) / (strength - adequate) : 1;
    return { rating: 'strength', points: lerp(BAND.strength, over) };
  }
  if (v >= adequate) return { rating: 'adequate', points: lerp(BAND.adequate, (v - adequate) / (strength - adequate || 1)) };
  if (v >= caution) return { rating: 'caution', points: lerp(BAND.caution, (v - caution) / (adequate - caution || 1)) };
  return { rating: 'weakness', points: lerp(BAND.weakness, caution > 0 ? v / caution : 0) };
}

/**
 * Rate a value where less is better.
 * @param bands { strength, adequate, caution }: the most value that earns each rating
 * @param worst the value that scores 0 (default: twice the caution limit)
 */
export function rateAtMost(value, { strength, adequate, caution }, worst = caution * 2 || 1) {
  const v = Number(value) || 0;
  if (v <= strength) return { rating: 'strength', points: lerp(BAND.strength, strength > 0 ? 1 - v / strength : 1) };
  if (v <= adequate) return { rating: 'adequate', points: lerp(BAND.adequate, (adequate - v) / (adequate - strength || 1)) };
  if (v <= caution) return { rating: 'caution', points: lerp(BAND.caution, (caution - v) / (caution - adequate || 1)) };
  return { rating: 'weakness', points: lerp(BAND.weakness, (worst - v) / (worst - caution || 1)) };
}

/** Rate how close a value sits to a target: bands are the largest distance for each rating. */
export function rateNear(value, target, bands) {
  return rateAtMost(Math.abs((Number(value) || 0) - target), bands, bands.caution * 2);
}

/** Weighted mean of checks' points, skipping checks that don't apply. 0-100, rounded. */
export function weightedScore(checks) {
  let sum = 0;
  let weight = 0;
  for (const c of checks) {
    if (c.applies === false || c.points == null) continue;
    const w = c.weight ?? 1;
    sum += c.points * w;
    weight += w;
  }
  return weight ? Math.round(sum / weight) : null;
}

/** Each counted check's share of a weighted score, so the UI can show where a score comes from. */
export function scoreBreakdown(checks) {
  const counted = checks.filter((c) => c.applies !== false && c.points != null);
  const total = counted.reduce((s, c) => s + (c.weight ?? 1), 0) || 1;
  return counted.map((c) => ({
    id: c.id,
    label: c.label,
    weight: Math.round(((c.weight ?? 1) / total) * 1000) / 10, // percent of the score
    points: Math.round(c.points),
    rating: c.rating,
  }));
}

/** The label a 0-100 score reads as. */
export function scoreLabel(score) {
  if (score == null) return '—';
  if (score >= 85) return 'Excellent';
  if (score >= 70) return 'Good';
  if (score >= 50) return 'Fair';
  return 'Needs work';
}

/** A rating id to its label. */
export const ratingLabel = (id) => RATINGS[id]?.label || id;

/**
 * How finished a deck is, for scaling count targets: 1 from 95% of its size up (a deck a card or
 * two short is judged as finished), otherwise its share of the full size (at least 0.1).
 */
export function deckPace(deckSize, fullSize) {
  if (!fullSize) return 1;
  const ratio = deckSize / fullSize;
  return ratio >= 0.95 ? 1 : Math.max(0.1, ratio);
}
