/**
 * Ranking cubes by tapping them in order, on a player's phone (live.js) and in the organizer's dialog for someone
 * without one (voteDialogs.js). A choice is { ranks: [cube ids, best first], avoids: [cube ids] }.
 */
import { esc } from '../utils/escape.js';

/** Tapped: it's the next one in the ranking, or not in it any more. */
export const tapRank = ({ ranks, avoids }, id) => ({ ranks: ranks.includes(id) ? ranks.filter((c) => c !== id) : [...ranks, id], avoids: avoids.filter((c) => c !== id) });
export const tapAvoid = ({ ranks, avoids }, id) => ({ ranks: ranks.filter((c) => c !== id), avoids: avoids.includes(id) ? avoids.filter((c) => c !== id) : [...avoids, id] });

/** `attrs(what, id)` makes the attributes of a button: 'rank' or 'avoid'. The rows stay where they are, so nothing moves from under a finger. */
export function rankingHtml(cubes, { ranks, avoids }, attrs) {
  return `<ul class="rk-list">${cubes.map((c) => {
    const [at, no] = [ranks.indexOf(c.id) + 1, avoids.includes(c.id)];
    return `<li class="${at ? 'ranked' : no ? 'avoided' : ''}">
      <button type="button" class="rk-cube" ${attrs('rank', c.id)} aria-pressed="${at > 0}" aria-label="${esc(c.name)}${at ? `, number ${at}` : no ? ', avoid' : ''}"><span class="rk-no">${at || ''}</span><strong>${esc(c.name)}</strong></button>
      <button type="button" class="btn btn-sm rk-avoid ${no ? 'on' : 'btn-ghost'}" ${attrs('avoid', c.id)} aria-pressed="${no}" aria-label="Avoid ${esc(c.name)}">Avoid</button></li>`;
  }).join('')}</ul>`;
}
