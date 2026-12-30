/** What the organizer's page and the public page both show of a team draft: a pod's score, and the standings. */
import { esc } from '../utils/escape.js';
import {
  TEAM_ROUNDS, WINS_NEEDED, holderOf, podRound, podScore, playerTable, teamName, teamTable,
} from '../../../shared/teams.js';

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const pct = (x) => `${(x * 100).toFixed(1)}%`;
export const pods = (t) => t.teams.length / 2;
/** Who plays for a team now. */
export const members = (t, index) => t.teams[index].seats.map((s) => t.players.find((p) => p.id === holderOf(s)));

/** How a pod stands, in words. With one pod, its winner is the tournament's. */
export function podText(t, s) {
  const several = pods(t) > 1;
  if (s.winner != null) return `${teamName(t, s.winner)} wins${several ? ` pod ${s.pod + 1}` : t.phase === 'done' ? ' the tournament' : ''}`;
  if (s.drawn) return several ? `Pod ${s.pod + 1} is a draw` : "It's a draw";
  return `First to ${WINS_NEEDED}`;
}

/** The live score of one pod. `me`: the index of the team to pick out. */
export function scoreHtml(t, pod, { me = null } = {}) {
  const s = podScore(t, pod);
  const over = s.winner != null || s.drawn;
  const side = (i) => `<div class="tn-score-side ${s.winner === s.teams[i] ? 'won' : ''}"><span>${esc(teamName(t, s.teams[i]))}${me === s.teams[i] ? ' <small>your team</small>' : ''}</span><strong>${s.wins[i]}</strong></div>`;
  const rest = [
    s.draws ? `${plural(s.draws, 'match', 'matches')} drawn` : '', s.left ? `${s.left} ${over ? 'more ' : ''}to play` : '', s.disputed ? `${plural(s.disputed, 'match', 'matches')} to settle` : '',
  ].filter(Boolean).join(', ');
  return `<div class="tn-score ${over ? 'over' : ''}">
    ${pods(t) > 1 ? `<p class="tn-score-pod">Pod ${pod + 1}<span>${s.left ? `Round ${podRound(t, pod)} of ${TEAM_ROUNDS}` : 'All played'}</span></p>` : ''}
    <div class="tn-score-line">${side(0)}${side(1)}</div>
    <p class="tn-score-text">${over && s.winner != null ? '<i class="ph ph-trophy"></i> ' : ''}<strong>${esc(podText(t, s))}</strong>${rest ? `<span>${rest}</span>` : ''}</p></div>`;
}

export const RULES = `The first team to win ${WINS_NEEDED} matches takes the pod. If draws keep both below ${WINS_NEEDED}, the team with more wins takes it, and with as many wins each the pod is a draw.`;

/** Teams, then everybody's own record. `action(row)` is a last cell for each player. */
export function teamStandingsHtml(t, { me = null, action = null } = {}) {
  const mine = me && playerTable(t).find((r) => r.id === me)?.team;
  const several = pods(t) > 1;
  const said = { win: 'won', loss: 'lost', draw: 'draw' };
  const teams = teamTable(t).map((r) => `<tr class="${r.result === 'win' ? 'cut' : ''} ${r.team === mine ? 'me' : ''}">
      <td class="num">${r.rank}</td><th scope="row">${esc(teamName(t, r.team))}<small>${members(t, r.team).map((p) => esc(p.name)).join(', ')}</small></th>
      <td>${[several && r.pod + 1, said[r.result] ?? (several ? null : 'playing')].filter(Boolean).join(', ')}</td><td class="num"><strong>${r.wins}</strong>-${r.losses}-${r.draws}</td><td class="num">${pct(r.gameWinPct)}</td></tr>`).join('');
  const rows = playerTable(t).map((r) => {
    const note = r.replacedBy ? `${esc(r.replacedBy)} took their place` : r.dropped ? 'left' : '';
    return `<tr class="${r.holds && !r.dropped ? '' : 'dropped'} ${r.id === me ? 'me' : ''}"><th scope="row">${esc(r.name)}<small>${esc(teamName(t, r.team))}${note ? `, ${note}` : ''}</small></th>
      <td class="num"><strong>${r.wins}</strong>-${r.losses}-${r.draws}</td><td class="num">${pct(r.gameWinPct)}</td>${action ? `<td class="act">${action(r)}</td>` : ''}</tr>`;
  }).join('');
  const heads = '<th class="num" title="Matches won, lost and drawn">Matches</th><th class="num" title="Game-win percentage">GW%</th>';
  return `<table class="tn-standings tn-team-table"><thead><tr><th class="num">#</th><th>Team</th><th>Pod</th>${heads}</tr></thead><tbody>${teams}</tbody></table>
    <p class="an-note">${several ? 'Each pod has its own winner: teams in different pods never met. This compares them by pods won (a drawn one is half), then match wins, then games won. ' : ''}${RULES}</p>
    <h3 class="tn-part">Players</h3>
    <table class="tn-standings tn-team-table"><thead><tr><th>Player</th>${heads}${action ? '<th class="act"></th>' : ''}</tr></thead><tbody>${rows}</tbody></table>
    <p class="an-note">A match someone couldn't play because they left is a 2-0 win for the opponent.</p>`;
}
