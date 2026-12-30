/**
 * The parts of a tournament that the organizer's page and the public page both draw. All of it is
 * HTML text; names are typed by people, so everything goes through esc().
 */
import { esc } from '../utils/escape.js';
import { podsOf, table, timeLeft } from '../../../shared/tournament.js';

export const WARN_MS = 5 * 60000;
const pct = (x) => `${(x * 100).toFixed(1)}%`;

/** `action(row)` is a last cell for each player; `me` is the player to pick out. */
export function standingsHtml(t, { action = null, me = null } = {}) {
  const rows = table(t).map((r) => `<tr class="${t.topCut && r.rank <= t.topCut ? 'cut' : ''} ${t.topCut === r.rank ? 'cut-line' : ''} ${r.dropped ? 'dropped' : ''} ${r.id === me ? 'me' : ''}">
      <td class="num">${r.rank}</td><th scope="row">${esc(r.player)}${r.dropped ? ' <span class="muted">dropped</span>' : ''}</th>
      <td class="num"><strong>${r.points}</strong></td><td class="num">${r.wins}-${r.losses}-${r.draws}</td>
      <td class="num">${pct(r.oppMatchWinPct)}</td><td class="num">${pct(r.gameWinPct)}</td><td class="num">${pct(r.oppGameWinPct)}</td>
      ${action ? `<td class="act">${action(r)}</td>` : ''}</tr>`).join('');
  return `<div class="tn-scroll"><table class="tn-standings">
      <thead><tr><th class="num">#</th><th>Player</th><th class="num" title="Match points: 3 for a win, 1 for a draw">MP</th><th class="num" title="Wins, losses, draws">Record</th>
      <th class="num" title="Opponents' match-win percentage">OMW%</th><th class="num" title="Game-win percentage">GW%</th><th class="num" title="Opponents' game-win percentage">OGW%</th>${action ? '<th class="act"></th>' : ''}</tr></thead>
      <tbody>${rows}</tbody></table></div>
    <p class="an-note">Ties break on OMW%, then GW%, then OGW%. A dropped player isn't paired again; their results still count for everyone they played.</p>`;
}

/** Each pod as a table seen from above, with lines between round one opponents. */
export function seatingHtml(t, { me = null } = {}) {
  const first = t.matches.filter((m) => m.round === 1);
  const bye = first.find((m) => m.seat_b == null)?.seat_a;
  let seat = 0;
  const pods = podsOf(t.players);
  const drawn = pods.map((pod, i) => {
    const at = new Map(pod.map((p, j) => {
      const angle = (j / pod.length) * 2 * Math.PI - Math.PI / 2;
      return [p.id, { p, no: ++seat, x: 200 + 128 * Math.cos(angle), y: 150 + 92 * Math.sin(angle) }];
    }));
    const lines = first.filter((m) => at.has(m.seat_a) && at.has(m.seat_b)).map((m) => {
      const [a, b] = [at.get(m.seat_a), at.get(m.seat_b)];
      return `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"/>`;
    }).join('');
    const seats = [...at.values()].map(({ p, no, x, y }) => {
      const label = p.name.length > 14 ? `${p.name.slice(0, 13)}…` : p.name;
      return `<g class="${p.id === bye ? 'bye' : ''} ${p.id === me ? 'me' : ''}"><title>Seat ${no}: ${esc(p.name)}${p.id === bye ? ', bye in round 1' : ''}</title>
        <circle cx="${x}" cy="${y}" r="15"/><text class="no" x="${x}" y="${y + 4.5}">${no}</text>
        <text x="${x}" y="${y < 150 ? y - 22 : y + 31}">${esc(label)}${p.id === bye ? ' (bye)' : ''}</text></g>`;
    }).join('');
    return `<figure>${pods.length > 1 ? `<figcaption>Pod ${i + 1}</figcaption>` : ''}
      <svg viewBox="0 0 400 300" role="img" aria-label="Seats in order: ${esc(pod.map((p) => p.name).join(', '))}"><ellipse cx="200" cy="150" rx="128" ry="92"/>${lines}${seats}</svg></figure>`;
  }).join('');
  return `<div class="tn-pods">${drawn}</div><p class="an-note">Lines join round 1 opponents. Seat 1 is at the top, then clockwise.</p>`;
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

/** Replace what's inside `root`, keeping the keyboard focus on the same button. */
export function redraw(root, html) {
  const at = document.activeElement;
  const key = root.contains(at) && at.matches('button') ? JSON.stringify(at.dataset) : null;
  root.innerHTML = html;
  if (key) [...root.querySelectorAll('button')].find((b) => JSON.stringify(b.dataset) === key)?.focus({ preventScroll: true });
}
