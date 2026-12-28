/**
 * The Play page (/play): every deck's record side by side, which decks are gathering dust, and
 * the people you play against. Games are logged on each deck's Games tab.
 */
import api from '../services/api.js';
import { showToast, formatMana } from '../utils/ui.js';
import { leaderboard, playgroup, DUSTY_DAYS, parseTime, ordinal } from '../../../shared/playStats.js';
import { recordLabel, isThin } from '../../../shared/winRates.js';
import { intervalCell } from '../utils/winRateUi.js';
import { isCubeFormat, formatLabel } from '../../../shared/formats.js';
import { gameKindSwitch, setGameKind, shownGames, sourceMark } from '../utils/gameKinds.js';
import { phaseEnabled } from '../utils/phase.js';

const SORTS = [
  ['rating', 'Best (sample-adjusted)'],
  ['games', 'Most played'],
  ['last', 'Last played'],
  ['stale', 'Longest unplayed'],
  ['name', 'Name'],
];
const RESULT_LABEL = { win: 'Win', loss: 'Loss', draw: 'Draw' };

function escapeHtml(text) {
  return String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const pct = (x) => (x == null ? '–' : `${Math.round(x * 100)}%`);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const dateLabel = (d) => (d ? d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '');
const smallImage = (url) => (url ? url.replace('/normal/', '/small/') : '');
const pips = (colors) => (colors ? formatMana(colors.split('').map((c) => `{${c}}`).join('')) : '');

const state = { data: null, show: 'all', sort: 'rating', loading: false };
let root = null;

export function setupPlayPage() {
  root = document.getElementById('play-content');
  try {
    Object.assign(state, JSON.parse(localStorage.getItem('playPage') || '{}'), { data: null, loading: false });
  } catch {
    // Remembered view settings are only a convenience
  }
  window.addEventListener('page:play', load);
  root.addEventListener('click', onClick);
  root.addEventListener('change', onChange);
}

async function load() {
  state.loading = true;
  if (!state.data) root.innerHTML = '<div class="legality-loading">Loading games…</div>';
  try {
    state.data = await api.getAllGames({ digital: phaseEnabled() });
  } catch (error) {
    showToast('Failed to load games: ' + error.message, 'error');
    root.innerHTML = `<p class="an-note">Couldn't load games: ${escapeHtml(error.message)}</p>`;
    return;
  } finally {
    state.loading = false;
  }
  render();
}

function remember() {
  try {
    localStorage.setItem('playPage', JSON.stringify({ show: state.show, sort: state.sort }));
  } catch {
    // ignore
  }
}

function sortRows(rows) {
  const by = {
    games: (a, b) => b.games - a.games,
    last: (a, b) => (b.lastPlayed?.getTime() ?? 0) - (a.lastPlayed?.getTime() ?? 0),
    stale: (a, b) => (b.daysSince ?? -1) - (a.daysSince ?? -1),
    name: (a, b) => a.deck.name.localeCompare(b.deck.name),
  }[state.sort] || (() => 0);
  // Par-relative for "best": a 30% deck in four-player pods beats a 45% deck in duels. Unplayed decks last.
  const overPar = (r) => (r.games ? r.adjusted - r.par : -Infinity);
  if (state.sort === 'rating') return rows.sort((a, b) => overPar(b) - overPar(a) || b.games - a.games || a.deck.name.localeCompare(b.deck.name));
  return rows.sort((a, b) => by(a, b) || a.deck.name.localeCompare(b.deck.name));
}

function render() {
  const { decks } = state.data;
  const games = shownGames(state.data.games);
  const decksOnly = decks.filter((d) => !isCubeFormat(d.format));
  const rows = leaderboard(decksOnly, games);
  const counts = { all: rows.length, played: rows.filter((r) => !r.unlogged).length, dusty: rows.filter((r) => r.dusty).length, unlogged: rows.filter((r) => r.unlogged).length };
  const shown = sortRows(rows.filter((r) => (state.show === 'played' ? !r.unlogged : state.show === 'dusty' ? r.dusty : state.show === 'unlogged' ? r.unlogged : true)));
  const people = playgroup(games);
  const recent = games.slice(0, 10);
  const deckName = new Map(decks.map((d) => [d.id, d.name]));

  const filter = `<div class="decks-filter" role="tablist" aria-label="Show">
    ${[['all', 'All'], ['played', 'Played'], ['dusty', `Dusty`], ['unlogged', 'No games']].map(([id, label]) => `<button type="button" class="decks-filter-btn${state.show === id ? ' active' : ''}" data-play-show="${id}">${label} <span class="muted">${counts[id]}</span></button>`).join('')}
  </div>`;
  const sort = `<select class="decks-select" data-play-sort aria-label="Sort">${SORTS.map(([id, label]) => `<option value="${id}" ${state.sort === id ? 'selected' : ''}>${label}</option>`).join('')}</select>`;

  const lbRows = shown.map((r) => `<tr class="${r.games && isThin(r) ? 'pl-thin' : ''}">
      <th scope="row"><a href="/decks/${r.deck.id}/games" class="play-deck" data-play-deck="${r.deck.id}">
        ${r.deck.image_url ? `<img src="${escapeHtml(smallImage(r.deck.image_url))}" alt="" loading="lazy">` : '<span class="play-thumb"></span>'}
        <span><span class="play-deck-name">${escapeHtml(r.deck.name)}</span><span class="muted play-deck-format">${escapeHtml(formatLabel(r.deck.format))}</span></span></a></th>
      <td class="num">${r.games || '–'}</td>
      <td class="num">${r.games ? recordLabel(r) : ''}</td>
      ${r.games ? intervalCell(r, { lo: 0, hi: 1, par: r.par, unit: 'games', greyThin: true }) : '<td class="ev-int muted">–</td>'}
      <td class="muted">${r.lastPlayed ? `${dateLabel(r.lastPlayed)}<br><small>${r.daysSince === 0 ? 'today' : `${plural(r.daysSince, 'day')} ago`}</small>` : ''}</td>
      <td>${r.dusty ? `<span class="play-dusty" title="No game logged in ${DUSTY_DAYS} days"><i class="ph ph-hourglass-low"></i> Dusty</span>` : r.unlogged ? '<span class="muted">No games</span>' : ''}</td>
    </tr>`).join('');

  const peopleRows = people.slice(0, 30).map((p) => `<tr class="${isThin(p) ? 'pl-thin' : ''}">
      <th scope="row">${escapeHtml(p.name)}</th>
      <td class="num">${p.games}</td>
      <td class="num">${recordLabel(p)}</td>
      ${intervalCell(p, { lo: 0, hi: 1, par: p.par, unit: 'games', greyThin: true })}
      <td class="play-their-decks">${p.decks.slice(0, 3).map((d) => `${escapeHtml(d.name)} <span class="muted">${d.count}</span>`).join(', ') || '<span class="muted">–</span>'}</td>
      <td class="muted">${dateLabel(p.lastMet)}</td>
    </tr>`).join('');

  const recentRows = recent.map((g) => `<li><span class="pl-badge" data-result="${g.result}">${RESULT_LABEL[g.result]}</span>${sourceMark(g)}
      <a href="/decks/${g.deck_id}/games" data-play-deck="${g.deck_id}">${escapeHtml(deckName.get(g.deck_id) || 'Deck')}</a>
      <span class="muted">${dateLabel(parseTime(g.played_at))} · ${g.seat ? `${ordinal(g.seat)} of ${g.players}` : `${g.players} players`}</span>
      ${(g.opponents || []).length ? `<span class="muted">vs ${g.opponents.map((o) => `${pips(o.colors)} ${escapeHtml(o.deck || o.name)}`).join(', ')}</span>` : ''}</li>`).join('');

  root.innerHTML = `
    ${gameKindSwitch(state.data.games)}
    ${state.data.games.length ? '' : `<div class="grid-message"><i class="ph ph-trophy"></i><h3>No games logged yet</h3><p>Open a deck and use its Games tab to log a result. It takes a couple of taps.</p></div>`}
    <section class="an-section an-wide">
      <h3>My decks <span class="muted">${plural(games.length, 'game')}</span></h3>
      <div class="play-controls">${filter}${sort}</div>
      <p class="an-note">“Best” ranks by win rate over par (a quarter in four-player pods, half in duels), pulled towards par for decks with few games so a 2–0 deck doesn't top the list. Dusty decks haven't had a game logged in ${DUSTY_DAYS} days: candidates to take apart.</p>
      ${shown.length ? `<div class="table-scroll"><table class="an-table play-board"><thead><tr><th>Deck</th><th class="num">Games</th><th class="num">Record</th><th>Win rate</th><th>Last played</th><th></th></tr></thead><tbody>${lbRows}</tbody></table></div>` : '<p class="an-note">No decks here.</p>'}
    </section>
    ${people.length ? `<section class="an-section an-wide">
      <h3>Playgroup <span class="muted">${people.length}</span></h3>
      <p class="an-note">The people you've logged at the table, most met first, and your record in games with them there.</p>
      <div class="table-scroll"><table class="an-table play-people"><thead><tr><th>Player</th><th class="num">Games</th><th class="num">Your record</th><th>Your win rate</th><th>Their decks</th><th>Last met</th></tr></thead><tbody>${peopleRows}</tbody></table></div>
    </section>` : ''}
    ${recent.length ? `<section class="an-section an-wide"><h3>Recent games</h3><ul class="play-recent">${recentRows}</ul></section>` : ''}`;
}

function onClick(e) {
  const link = e.target.closest('[data-play-deck]');
  if (link) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    window.dispatchEvent(new CustomEvent('navigate', { detail: { path: link.getAttribute('href') } }));
    return;
  }
  const kind = e.target.closest('[data-game-kind]');
  if (kind) {
    setGameKind(kind.dataset.gameKind);
    render();
    return;
  }
  const show = e.target.closest('[data-play-show]');
  if (show) {
    state.show = show.dataset.playShow;
    remember();
    render();
  }
}

function onChange(e) {
  if (e.target.matches('[data-play-sort]')) {
    state.sort = e.target.value;
    remember();
    render();
  }
}
