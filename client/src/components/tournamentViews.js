/**
 * The parts of a tournament that the organizer's page and the public page both draw. All of it is
 * HTML text; names are typed by people, so everything goes through esc().
 */
import { esc } from '../utils/escape.js';
import { bracketOf } from '../../../shared/bracket.js';
import { isTeam, podSeats, podTeams, seatOf, teamName } from '../../../shared/teams.js';
import { placesOf, podsOf, roundName, scoreOf, table, timeLeft } from '../../../shared/tournament.js';

export const WARN_MS = 5 * 60000;
const pct = (x) => `${(x * 100).toFixed(1)}%`;

/** `action(row)` is a last cell for each player; `me` is the player to pick out. */
export function standingsHtml(t, { action = null, me = null } = {}) {
  const standing = table(t);
  const seeds = t.playoff?.seeds;
  // Whoever is in the playoff, once it has started: someone who dropped before it isn't
  const cut = (r) => (seeds ? seeds.includes(r.id) : r.rank <= t.topCut);
  const last = seeds ? Math.max(...standing.filter(cut).map((r) => r.rank)) : t.topCut;
  const lateFrom = new Map(t.players.filter((p) => p.late?.from > 1).map((p) => [p.id, p.late.from]));
  const rows = standing.map((r) => `<tr class="${cut(r) ? 'cut' : ''} ${last === r.rank ? 'cut-line' : ''} ${r.dropped ? 'dropped' : ''} ${r.id === me ? 'me' : ''}">
      <td class="num">${r.rank}</td><th scope="row">${esc(r.player)}${r.dropped ? ' <span class="muted">dropped</span>' : ''}${lateFrom.has(r.id) ? `<small>joined in round ${lateFrom.get(r.id)}</small>` : ''}</th>
      <td class="num"><strong>${r.points}</strong></td><td class="num">${r.wins}-${r.losses}-${r.draws}</td>
      <td class="num">${pct(r.oppMatchWinPct)}</td><td class="num">${pct(r.gameWinPct)}</td><td class="num">${pct(r.oppGameWinPct)}</td>
      ${action ? `<td class="act">${action(r)}</td>` : ''}</tr>`).join('');
  return `<div class="tn-scroll"><table class="tn-standings">
      <thead><tr><th class="num">#</th><th>Player</th><th class="num" title="Match points: 3 for a win, 1 for a draw">MP</th><th class="num" title="Wins, losses, draws">Record</th>
      <th class="num" title="Opponents' match-win percentage">OMW%</th><th class="num" title="Game-win percentage">GW%</th><th class="num" title="Opponents' game-win percentage">OGW%</th>${action ? '<th class="act"></th>' : ''}</tr></thead>
      <tbody>${rows}</tbody></table></div>
    <p class="an-note">Ties break on OMW%, then GW%, then OGW%. A dropped player isn't paired again; their results still count for everyone they played.${lateFrom.size ? " Rounds that a late player missed don't count in anybody else's tiebreaks." : ''}</p>`;
}

/** An event's standings over all its drafts. rows: see overallStandings. `left`: names of the drafts that don't count. */
export function overallHtml(rows, { me = null, left = [] } = {}) {
  const table = rows.some((r) => r.wins + r.losses + r.draws) ? `<div class="tn-scroll"><table class="tn-standings te-overall"><thead><tr><th class="num">#</th><th>Player</th><th class="num" title="Match points: 3 for a win, 1 for a draw">MP</th><th class="num" title="Wins, losses, draws">Record</th>
      <th class="num drafts">Drafts</th><th class="num" title="Match-win percentage">MW%</th><th class="num" title="Opponents' match-win percentage">OMW%</th><th class="num" title="Game-win percentage">GW%</th></tr></thead>
      <tbody>${rows.map((r) => `<tr class="${r.id === me ? 'me' : ''}"><td class="num">${r.rank}</td><th scope="row">${esc(r.name)}${r.gone ? ' <span class="muted">went home</span>' : ''}</th>
        <td class="num"><strong>${r.points}</strong></td><td class="num">${r.wins}-${r.losses}-${r.draws}</td><td class="num drafts">${r.drafts}</td>
        ${[r.matchWinPct, r.oppMatchWinPct, r.gameWinPct].map((x) => `<td class="num">${r.wins + r.losses + r.draws ? pct(x) : '-'}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : '<p class="muted">The overall standings start with the first result.</p>';
  return `${table}<div class="an-note te-rule"><p>3 points for every match won and 1 for a draw, over all drafts together. So whoever plays more can earn more.</p>
      <p>Level on points? Then the larger share of matches won (MW%) goes first, whoever played fewer. After that, how well their opponents did (OMW%), then the share of games won (GW%).</p>
      <p>Swiss rounds, single elimination and team drafts all count. A bye is a win. A playoff after Swiss rounds doesn't count, as only a few play in it.</p>
      ${left.length ? `<p>Left out by the organizer: ${left.map(esc).join(', ')}.</p>` : ''}</div>`;
}

/** Each pod as a table seen from above, with lines between round one opponents. */
export function seatingHtml(t, { me = null } = {}) {
  if (isTeam(t)) return teamSeatingHtml(t, me);
  const first = t.matches.filter((m) => m.round === 1);
  const bye = first.find((m) => m.seat_b == null)?.seat_a;
  let seat = 0;
  // Whoever came later wasn't at the draft
  const later = t.players.filter((p) => p.late);
  const pods = podsOf(t.players.filter((p) => !p.late), t.maxPodSize);
  const drawn = pods.map((pod, i) => {
    const seats = pod.map((p) => ({ name: p.name, no: ++seat, look: `${p.id === bye ? 'bye' : ''} ${p.id === me ? 'me' : ''}`, note: p.id === bye ? 'bye' : '' }));
    const pairs = first.map((m) => [m.seat_a, m.seat_b].map((id) => pod.findIndex((p) => p.id === id))).filter((pair) => !pair.includes(-1));
    return tableHtml(seats, pairs, pods.length > 1 ? `Pod ${i + 1}` : '');
  }).join('');
  return `<div class="tn-pods">${drawn}</div><p class="an-note">${first.length ? 'Lines join round 1 opponents. ' : ''}Seat 1 is at the top, then clockwise.${later.length ? ` Came later, without a seat: ${later.map((p) => esc(p.name)).join(', ')}.` : ''}</p>`;
}

/** A table from above. seats: [{ name, no, look: a class, note }], pairs: [[index, index]] who meet in round 1. */
function tableHtml(seats, pairs, caption) {
  const at = seats.map((s, i) => {
    const angle = (i / seats.length) * 2 * Math.PI - Math.PI / 2;
    return { ...s, x: 200 + 128 * Math.cos(angle), y: 150 + 92 * Math.sin(angle) };
  });
  const lines = pairs.map(([a, b]) => `<line x1="${at[a].x}" y1="${at[a].y}" x2="${at[b].x}" y2="${at[b].y}"/>`).join('');
  const drawn = at.map(({ name, no, look, note, x, y }) => {
    const label = name.length > 14 ? `${name.slice(0, 13)}…` : name;
    return `<g class="${look}"><title>Seat ${no}: ${esc(name)}${note ? `, ${note} in round 1` : ''}</title>
        <circle cx="${x}" cy="${y}" r="15"/><text class="no" x="${x}" y="${y + 4.5}">${no}</text>
        <text x="${x}" y="${y < 150 ? y - 22 : y + 31}">${esc(label)}${note ? ` (${note})` : ''}</text></g>`;
  }).join('');
  return `<figure>${caption ? `<figcaption>${caption}</figcaption>` : ''}
      <svg viewBox="0 0 400 300" role="img" aria-label="Seats in order: ${esc(seats.map((s) => s.name).join(', '))}"><ellipse cx="200" cy="150" rx="128" ry="92"/>${lines}${drawn}</svg></figure>`;
}

/** Team drafts: the teams alternate, and each seat shows who holds it now. */
function teamSeatingHtml(t, me) {
  const name = (id) => t.players.find((p) => p.id === id)?.name ?? 'free';
  const drawn = podTeams(t).map((teams, pod, all) => {
    const seats = podSeats(t, pod).map((id, i) => ({ name: name(id), no: i + 1, look: `${i % 2 ? 'second' : 'first'} ${id != null && id === me ? 'me' : ''}`, note: '' }));
    const caption = `${all.length > 1 ? `Pod ${pod + 1}: ` : ''}${teams.map((i) => `<span class="tn-dot ${i % 2 ? 'second' : 'first'}">${esc(teamName(t, i))}</span>`).join(' ')}`;
    return tableHtml(seats, [[0, 3], [1, 4], [2, 5]], caption);
  }).join('');
  const out = t.players.filter((p) => !seatOf(t, p.id));
  return `<div class="tn-pods">${drawn}</div><p class="an-note">Teams take turns around the table. Lines join round 1 opponents. Seat 1 is at the top, then clockwise.${out.length ? ` Not in a team: ${out.map((p) => esc(p.name)).join(', ')}.` : ''}</p>`;
}

const ordinal = (n) => `${n}${{ 1: 'st', 2: 'nd', 3: 'rd' }[n % 100 > 10 && n % 100 < 14 ? 0 : n % 10] || 'th'}`;
/** '3rd', or '5th to 8th' for players who share places. */
export const placeText = ({ from, to }) => (from === to ? ordinal(from) : `${ordinal(from)} to ${ordinal(to)}`);

/** The winner of the final, once there is one. */
export function championHtml(t) {
  const [final] = bracketOf(t).at(-1);
  if (final.winner == null) return '';
  const name = (id) => esc(t.players.find((p) => p.id === id).name);
  const rival = name(final.winner === final.a ? final.b : final.a);
  const score = scoreOf(final.match);
  return `<div class="tn-champion"><i class="ph ph-trophy"></i><div><strong>${name(final.winner)} wins the tournament</strong>
    <span>${final.walkover || !score ? `${rival} dropped out of the final` : `${Math.max(score[0], score[1])}-${Math.min(score[0], score[1])} against ${rival} in the final`}</span></div></div>`;
}

/**
 * The bracket: rounds side by side where there's room, and under each other on a phone, starting with
 * the one being played.
 */
export function bracketHtml(t, { me = null } = {}) {
  const rounds = bracketOf(t);
  const names = new Map(t.players.map((p) => [p.id, p.name]));
  const seedOf = new Map(t.playoff.seeds.map((id, i) => [id, i + 1]));
  const open = rounds.findIndex((r) => r.some((s) => s.winner == null));
  const now = open < 0 ? rounds.length - 1 : open;
  const side = (s, id, feeder, score) => {
    if (id === undefined) return `<div class="tn-tie-side unknown"><span class="seed"></span><span class="name">Winner at table ${feeder}</span></div>`;
    if (id === null) return '<div class="tn-tie-side unknown"><span class="seed"></span><span class="name">Bye</span></div>';
    const state = s.winner == null ? '' : s.winner === id ? 'won' : 'lost';
    return `<div class="tn-tie-side ${state} ${id === me ? 'me' : ''}"><span class="seed" title="Seed ${seedOf.get(id)}">${seedOf.get(id)}</span><span class="name">${esc(names.get(id))}</span><span class="score">${s.walkover && state === 'lost' ? 'left' : score ?? ''}</span></div>`;
  };
  const columns = rounds.map((slots, i) => {
    const ties = slots.map((s) => {
      const score = s.match && s.b != null && !s.match.other ? scoreOf(s.match) : null;
      const note = s.match?.other ? 'Score being settled' : s.winner == null ? `Table ${s.table}` : '';
      return `<li class="tn-tie ${s.b === null ? 'bye' : ''} ${s.match && s.winner == null ? 'live' : ''}"><div class="tn-tie-box">
        ${side(s, s.a, s.feeders[0], score?.[0])}${side(s, s.b, s.feeders[1], score?.[1])}${note ? `<small>${note}</small>` : ''}</div></li>`;
    }).join('');
    const byes = slots.filter((s) => s.b === null).map((s) => esc(names.get(s.a)));
    return `<section style="--order: ${i >= now ? i - now : rounds.length - 1 - i}"><h3>${roundName(t, slots[0].round)}</h3>
      ${byes.length ? `<p class="tn-byes">Straight to the next round: ${byes.join(', ')}</p>` : ''}<ol>${ties}</ol></section>`;
  }).join('');
  return `<div class="tn-bracket-room"><div class="tn-bracket ${rounds.length <= 3 ? 'narrow' : rounds.length === 4 ? 'middle' : rounds.length <= 6 ? 'wide' : ''}">${columns}</div></div>`;
}

/** Everyone's final place, or that they're still in it. `action(row)` is a last cell. */
export function placesHtml(t, { me = null, action = null } = {}) {
  const rows = placesOf(t).map((r) => `<tr class="${r.id === me ? 'me' : ''} ${r.from === 1 ? 'cut' : ''} ${r.dropped ? 'dropped' : ''}">
      <td class="num">${r.from == null ? '<span class="muted">still in</span>' : r.from === r.to ? r.from : `${r.from}-${r.to}`}</td>
      <th scope="row">${esc(r.name)}${r.dropped ? ' <span class="muted">dropped</span>' : ''}</th><td class="num">${r.seed ?? ''}</td>${action ? `<td class="act">${action(r)}</td>` : ''}</tr>`).join('');
  return `<table class="tn-standings tn-places"><thead><tr><th class="num">Place</th><th>Player</th><th class="num">Seed</th>${action ? '<th class="act"></th>' : ''}</tr></thead><tbody>${rows}</tbody></table>`;
}

/** Bring a clock up to date: the time in `el`, colored when it's nearly or past up. */
export function showClock(el, t, now) {
  const left = timeLeft(t, now);
  const secs = Math.abs(left > 0 ? Math.ceil(left / 1000) : Math.floor(left / 1000));
  const h = Math.floor(secs / 3600);
  const mm = String(Math.floor((secs % 3600) / 60)).padStart(2, '0');
  el.textContent = `${left < 0 && secs ? '+' : ''}${h ? `${h}:` : ''}${mm}:${String(secs % 60).padStart(2, '0')}`;
  el.classList.toggle('low', left <= WARN_MS && left > 0);
  el.classList.toggle('over', left <= 0);
}

/**
 * Pages here are drawn again whole, sometimes because of someone else's change. A tap that has begun
 * must land on the button it was meant for, so `whenIdle(draw)` waits for the finger to lift.
 */
export function idleDrawing(root) {
  let down = false;
  let later = null;
  const up = () => {
    down = false;
    // The click comes a moment after the finger lifts
    setTimeout(() => { if (!down && later) { const draw = later; later = null; draw(); } }, 60);
  };
  root.addEventListener('pointerdown', () => { down = true; });
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
  return (draw) => { if (down) later = draw; else draw(); };
}

/** Replace what's inside `root`, keeping the keyboard focus on the same button and an open menu open. */
export function redraw(root, html) {
  const at = document.activeElement;
  const key = root.contains(at) && at.matches('button') ? JSON.stringify(at.dataset) : null;
  const menus = () => [...root.querySelectorAll('details')].map((d) => [d.parentElement.className, d]);
  const open = menus().filter(([, d]) => d.open).map(([where]) => where);
  root.innerHTML = html;
  for (const [where, d] of menus()) if (open.includes(where)) d.open = true;
  if (key) [...root.querySelectorAll('button')].find((b) => JSON.stringify(b.dataset) === key)?.focus({ preventScroll: true });
}
