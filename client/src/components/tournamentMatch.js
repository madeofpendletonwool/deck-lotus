/** One match on the organizer's page: who plays, the buttons for its result, and two scores that disagree. */
import { esc } from '../utils/escape.js';
import { RESULTS, SHORT_RESULTS, inBracket, matchName, sameScore, scoreOf } from '../../../shared/tournament.js';
import { isTeam, walkover } from '../../../shared/teams.js';

const scoreText = (s) => (s[0] === s[1] ? `draw ${s[0]}-${s[1]}` : `${s[0]}-${s[1]}`);

/** `under`: a record for below each player's name, by id, and `teams`: their team before it. `title`: before the table's number. */
export function matchHtml(t, m, { under, teams, title = '' }) {
  const name = (id) => esc(t.players.find((p) => p.id === id).name);
  const side = (id, won) => `<div class="tn-side ${won ? 'won' : ''}"><strong>${name(id)}</strong><span>${teams ? `${esc(teams.get(id))}, ` : ''}<span class="tn-record">${esc(under.get(id) ?? '')}</span></span></div>`;
  if (m.seat_b == null) return `<li class="tn-match bye">${side(m.seat_a, false)}<span class="tn-bye">Bye</span></li>`;
  const done = t.phase === 'done';
  const bracket = inBracket(t, m.round);
  const from = (by) => (by === 'a' ? name(m.seat_a) : by === 'b' ? name(m.seat_b) : by === 'both' ? 'Both players' : 'The organizer');
  // Two people running it gave different scores: the one that came last counts for now
  const claimant = (by, latest) => (m.by === 'staff' && m.other.by === 'staff' ? `The ${latest ? 'last' : 'first'} one entered was` : `${from(by)}${by === 'both' ? ' say' : ' says'}`);
  const fields = (s) => `data-act="result" data-round="${m.round}" data-a="${m.seat_a}" data-b="${m.seat_b}" data-score="${s.join(',')}" ${done ? 'disabled' : ''}`;
  const button = (s, label) => {
    const on = !m.other && sameScore(scoreOf(m), s);
    return `<button type="button" class="${on ? 'active' : ''}" ${fields(s)} aria-pressed="${on}">${label}</button>`;
  };
  const claim = (score, by, latest) => `<button type="button" class="btn btn-secondary btn-sm" ${fields(score)}><span>${claimant(by, latest)} <span class="tn-record">${scoreText(score)}</span></span></button>`;
  const scores = (list) => list.filter((s) => !bracket || s[0] !== s[1]);

  // Someone left: who gets it, unless a result is entered
  const gone = (bracket || isTeam(t)) && !m.reported ? [m.seat_a, m.seat_b].filter((id) => t.players.find((p) => p.id === id).dropped) : [];
  const stays = name(gone[0] === m.seat_a ? m.seat_b : m.seat_a);
  let left = '';
  if (gone.length && isTeam(t)) left = walkover(t, m) === 'none' ? 'Both players left, so nobody gets this win.' : `${name(gone[0])} left, so it's a 2-0 win for ${stays}.`;
  else if (gone.length === 1) left = `${name(gone[0])} dropped out, so ${stays} goes through.`;
  return `<li class="tn-match ${m.other ? 'disputed' : m.reported || left ? 'in' : ''}">
      <span class="tn-table">${title ? `${title} · ` : ''}Table ${m.table}${!m.other && ['a', 'b', 'both'].includes(m.by) ? ` · ${m.by === 'both' ? 'both players agree' : `reported by ${from(m.by)}`}` : ''}</span>
      <div class="tn-players">${side(m.seat_a, m.reported && m.wins_a > m.wins_b)}<span class="tn-vs">vs</span>${side(m.seat_b, m.reported && m.wins_b > m.wins_a)}</div>
      ${m.other ? `<div class="tn-claims"><strong>The scores don't match. Which is right?</strong>${claim(scoreOf(m), m.by, true)}${claim(m.other.score, m.other.by, false)}</div>` : ''}
      ${left ? `<p class="tn-left">${left}</p>` : ''}
      <div class="tn-results" role="group" aria-label="Result, ${name(m.seat_a)} first">${scores(RESULTS).map((s) => button(s, `${s[0]}-${s[1]}`)).join('')}</div>
      <div class="tn-results short" role="group" aria-label="Unfinished match">${scores(SHORT_RESULTS).map((s) => button(s, s[2] ? 'Draw' : `${s[0]}-${s[1]}`)).join('')}</div>
    </li>`;
}
/** What a match is called in the bracket, where matches of two rounds can be open at once. */
export const bracketTitle = (t, m) => (inBracket(t, m.round) ? matchName(t, m.round) : '');
