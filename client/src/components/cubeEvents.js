/**
 * The cube's Events view: records of real drafts with the cube, and what they say.
 *
 * Events: run a cube night (seats, Swiss pairings, results, standings) or enter one run
 * elsewhere (paste each player's deck, add matches by hand). Each seat carries data-quality
 * flags: only a pool, land count unreadable, key-card count unreadable.
 *
 * Results: color win rates done several ways (deck-level, weighted by how much of the color a
 * deck plays, with mirror matches left out, against the card-average figure most sites show),
 * win rate by colors played, lands and key-card count, color matchups, every card's record with
 * intervals and shrinkage, trophy decks, pick order, players' ratings, and a watch list.
 *
 * cubeTools owns the view switching; this module draws into #cube-view when Events is open.
 */
import { esc as escapeHtml } from '../utils/escape.js';
import api from '../services/api.js';
import { newTournament } from '../../../shared/tournament.js';
import { showToast, formatMana, confirmDialog } from '../utils/ui.js';
import { COLORS, COLOR_NAMES, tagsOf, cubeCards, manaValue } from '../utils/cube.js';
import {
  COLOR_THRESHOLDS,
  DEFAULT_PRIOR,
  buildRecords,
  colorWinRates,
  cardAverageByColor,
  recordBy,
  colorMatchups,
  cardStats,
  playerRatings,
  keyCardByEvent,
  topCards,
  filterEvents,
  suggestFlags,
  recordLabel,
  deckProfile,
} from '../utils/cubeEvents.js';
import { standings, roundStatus } from '../../../shared/swiss.js';
import { openEntry, isEntryOpen, dropEntry, renderEntry, afterRenderEntry, entryClick, entryInput, entryChange, entryKeydown } from './cubeEventEntry.js';
import { fillPhotos, uploadPhotos, forgetPhoto } from './eventPhotos.js';
import { intervalCell } from '../utils/winRateUi.js';

let host = null;
let tab = readPref('cubeEventsTab', 'events'); // 'events' | 'results'
let openEventId = null;
let editingSeat = null; // { id, player, deckText, picks, built, lands_known, key_known, dropped, flagsTouched, deckTouched }
let drill = null;
const drillData = new Map();
const store = { deckId: null, data: null, versions: [], loading: false, error: null };
const results = {
  threshold: Number(readPref('cubeEvThreshold', '2')) || 2,
  since: '',
  minDecks: Number(readPref('cubeEvMinDecks', '3')) || 3,
  search: '',
  sort: 'adjusted',
  sortDir: -1,
  includeBots: false,
  onlyInCube: false,
};

function readPref(key, fallback) {
  try {
    return localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}
function writePref(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Only a convenience
  }
}


const container = () => document.getElementById('cube-view');
const deck = () => host?.getDeck();
const pct = (x, digits = 0) => (x == null ? '–' : `${(x * 100).toFixed(digits)}%`);
const pips = (colors) => (colors.length ? formatMana(colors.map((c) => `{${c}}`).join('')) : '<span class="muted">Colorless</span>');
/**
 * The card whose count per deck is tracked (Ornithopter in 100 Ornithopters). Until the owner
 * sets one, it's the card the cube has most copies of, if that's at least five.
 */
function keyCard() {
  const set = deck()?.settings?.eventKeyCard;
  if (typeof set === 'string') return set.trim();
  const counts = new Map();
  for (const c of cubeCards(deck()?.cards || [])) {
    if (/^Basic\b/.test(c.type_line || '')) continue;
    counts.set(c.name, (counts.get(c.name) || 0) + (c.quantity ?? 1));
  }
  let best = '';
  let most = 4;
  for (const [name, n] of counts) if (n > most) { best = name; most = n; }
  return best;
}
const today = () => new Date().toISOString().slice(0, 10);
const listQty = (list) => list.reduce((s, [, q]) => s + q, 0);
const listToText = (list) => list.map(([n, q]) => `${q} ${n}`).join('\n');

/** An interval cell: the rate as a dot, its 95% interval as a bar, 50% marked. */
const interval = (r, options) => intervalCell(r, options);

function drillButton(key, label, payload) {
  drillData.set(key, payload);
  return `<button type="button" class="ins-drill${drill === key ? ' open' : ''}" data-ev-drill="${escapeHtml(key)}" aria-expanded="${drill === key}">${label}</button>`;
}

// ---- Setup ----------------------------------------------------------------------------------

/** hooks: getDeck, getDeckId, saveSettings(settings), isOpen() */
export function setupCubeEvents(hooks) {
  host = hooks;
  const el = container();
  el.addEventListener('click', (e) => {
    if (!host.isOpen()) return;
    if (isEntryOpen()) entryClick(e);
    else onClick(e);
  });
  el.addEventListener('change', (e) => {
    if (!host.isOpen()) return;
    if (isEntryOpen()) entryChange(e);
    else onChange(e);
  });
  el.addEventListener('keydown', (e) => {
    if (host.isOpen() && isEntryOpen()) entryKeydown(e);
  });
  el.addEventListener('mouseover', (e) => {
    if (!host.isOpen()) return;
    const target = e.target.closest('.ev-tile, .ev-deck-name');
    if (!target?.dataset.image) return;
    const preview = document.getElementById('card-preview');
    const img = document.getElementById('card-preview-img');
    if (!preview || !img) return;
    img.src = target.dataset.image.replace(/\/(small|normal)\//, '/large/');
    // In deck entry the photo is on the left: keep the preview off it
    const left = target.classList.contains('ev-tile') || target.getBoundingClientRect().left < window.innerWidth / 2;
    preview.style.left = left ? 'auto' : '20px';
    preview.style.right = left ? '20px' : 'auto';
    preview.classList.remove('hidden');
  });
  el.addEventListener('mouseout', (e) => {
    if (e.target.closest('.ev-tile, .ev-deck-name')) document.getElementById('card-preview')?.classList.add('hidden');
  });
  el.addEventListener('input', (e) => {
    if (!host.isOpen()) return;
    if (isEntryOpen()) {
      entryInput(e);
      return;
    }
    if (e.target.matches('[data-ev-search]')) {
      results.search = e.target.value;
      renderSoon();
    }
    if (editingSeat && e.target.matches('[data-ev-seat-field]')) {
      const field = e.target.dataset.evSeatField;
      editingSeat[field] = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
      if (field === 'deckText') editingSeat.deckTouched = true;
      if (['built', 'lands_known', 'key_known'].includes(field)) editingSeat.flagsTouched = true;
    }
  });
}

let renderTimer = null;
function renderSoon() {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(renderCubeEvents, 150);
}

let openDeckId = null;
/** A different deck was opened: forget the last one's records. */
export function resetCubeEvents() {
  const id = deck()?.id ?? null;
  if (id === openDeckId) return;
  openDeckId = id;
  openEventId = null;
  editingSeat = null;
  drill = null;
  dropEntry();
  store.deckId = null;
  store.data = null;
  store.error = null;
}

async function load(force = false) {
  const id = host.getDeckId();
  if (!id) return;
  if (!force && store.deckId === id && store.data) return;
  store.loading = true;
  try {
    const [data, versions] = await Promise.all([
      api.getCubeEvents(id),
      api.getDeckVersions(id).then((v) => v.versions || []).catch(() => []),
    ]);
    store.data = data;
    store.versions = versions;
    store.deckId = id;
    store.error = null;
  } catch (error) {
    store.error = error.message;
  } finally {
    store.loading = false;
  }
}

async function reload() {
  await load(true);
  renderCubeEvents();
}

/** Run a change against the server, then redraw from fresh records. */
async function act(fn, success) {
  try {
    const out = await fn();
    await reload();
    if (success) showToast(success, 'success');
    return out;
  } catch (error) {
    showToast(error.message, 'error', 5000);
    return null;
  }
}

export async function renderCubeEvents() {
  const el = container();
  const id = host.getDeckId();
  if (store.deckId !== id || !store.data) {
    if (!store.loading) {
      el.innerHTML = '<div class="ins"><p class="an-note">Loading events…</p></div>';
      await load();
      if (store.deckId === host.getDeckId()) renderCubeEvents();
    }
    return;
  }
  if (store.error) {
    el.innerHTML = `<div class="grid-message"><i class="ph ph-warning"></i><h3>Couldn't load events</h3><p>${escapeHtml(store.error)}</p></div>`;
    return;
  }
  drillData.clear();
  const tabs = `<div class="pt-tabs ins-tabs" role="tablist">
    ${[['events', 'Events', 'ph-calendar-dots'], ['results', 'Results', 'ph-chart-line']].map(([t, label, icon]) => `<button type="button" class="pt-tab${tab === t ? ' active' : ''}" data-ev-tab="${t}" role="tab" aria-selected="${tab === t}"><i class="ph ${icon}"></i> ${label}</button>`).join('')}
  </div>`;
  const event = openEventId != null ? store.data.events.find((e) => e.id === openEventId) : null;
  if (openEventId != null && !event) openEventId = null;
  let body;
  if (event && isEntryOpen()) body = renderEntry();
  else if (tab === 'results') body = renderResults();
  else body = event ? renderEvent(event) : renderEventList();

  const focused = document.activeElement && el.contains(document.activeElement) ? document.activeElement : null;
  const focusKey = focused?.getAttribute('data-ev-focus');
  const caret = focused && 'selectionStart' in focused ? focused.selectionStart : null;
  el.innerHTML = `<div class="ins ev">${tabs}${body}</div>`;
  if (event && isEntryOpen()) afterRenderEntry(el);
  else if (event) fillPhotos(el, id, event.id);
  if (focusKey) {
    const next = el.querySelector(`[data-ev-focus="${focusKey}"]`);
    next?.focus();
    if (next && caret != null && 'setSelectionRange' in next) {
      try {
        next.setSelectionRange(caret, caret);
      } catch {
        // Not a text field
      }
    }
  }
}

// ---- Event list -----------------------------------------------------------------------------

function eventSummary(event, cards) {
  const r = buildRecords([event], cards, { threshold: results.threshold });
  const trophies = r.decks.filter((d) => d.trophy);
  const status = roundStatus(event.matches);
  return { r, trophies, status };
}

function renderEventList() {
  const { events, cards } = store.data;
  const rows = [...events].reverse().map((e) => {
    const { r, trophies, status } = eventSummary(e, cards);
    const trophy = trophies.map((d) => `${escapeHtml(d.seat.player)} ${d.profile ? pips(d.profile.colors) : ''}`).join(', ');
    return `<tr>
      <td>${escapeHtml(e.event_date || '')}</td>
      <th scope="row"><button type="button" class="ev-link" data-ev-open="${e.id}">${escapeHtml(e.name)}</button>${e.source === 'bots' ? ' <span class="an-pill">bots</span>' : ''}${e.tournament ? ' <span class="an-pill">from a tournament</span>' : ''}</th>
      <td class="num ev-opt">${e.seats.length}</td>
      <td class="num ev-opt">${r.quality.built}</td>
      <td class="num ev-opt">${status.current}${e.rounds ? ` / ${e.rounds}` : ''}</td>
      <td class="num ev-opt">${r.quality.matches}${r.quality.unreported ? ` <span class="ins-stale" title="Matches without a result">+${r.quality.unreported}</span>` : ''}</td>
      <td>${trophy || '<span class="muted">–</span>'}</td>
    </tr>`;
  }).join('');

  return `
    <p class="an-note ins-lede">Record the drafts people play with this cube: who sat where, what they drafted and built, and how their matches went. Run the night here with Swiss pairings, or enter an event run elsewhere by pasting each player's deck and adding the results. The Results tab turns the records into color and card win rates.</p>
    <div class="an-grid">
      <section class="an-section an-wide">
        <h3>Run a draft now</h3>
        <p class="an-note">With a round clock, a page for the players' own phones, playoffs and team drafts. The players and results show up here by themselves, and you can add their decks here.</p>
        <button type="button" class="btn btn-primary" data-ev="tournament"><i class="ph ph-ranking btn-icon"></i> Start a tournament with this cube</button>
      </section>
      <section class="an-section an-wide">
        <h3>Record an event</h3>
        <div class="ev-new">
          <label>Name <input type="text" id="ev-new-name" maxlength="100" placeholder="Cube night #12" data-ev-focus="new-name"></label>
          <label>Date <input type="date" id="ev-new-date" value="${today()}"></label>
          <label>Kind <select id="ev-new-kind"><option value="draft">Draft</option><option value="sealed">Sealed</option><option value="other">Other</option></select></label>
          <label>Rounds <input type="number" id="ev-new-rounds" min="0" max="20" value="3"></label>
          <label>Best of <input type="number" id="ev-new-bestof" min="1" max="7" value="3"></label>
          <label class="ev-new-players">Players, one per line, in seat order
            <textarea id="ev-new-players" rows="4" placeholder="Andy&#10;Anthony&#10;…" data-ev-focus="new-players"></textarea></label>
          <button type="button" class="btn btn-primary" data-ev="create"><i class="ph ph-plus"></i> Create event</button>
        </div>
      </section>
      <section class="an-section an-wide">
        <h3>Events <span class="muted">${events.length}</span></h3>
        ${events.length ? `<table class="an-table ev-table">
          <thead><tr><th>Date</th><th>Event</th><th class="num ev-opt">Players</th><th class="num ev-opt">Decks</th><th class="num ev-opt">Rounds</th><th class="num ev-opt">Matches</th><th>Trophies</th></tr></thead>
          <tbody>${rows}</tbody></table>` : '<p class="an-note">No events yet.</p>'}
      </section>
    </div>`;
}

// ---- One event ------------------------------------------------------------------------------

function seatFlags(seat) {
  const flags = [];
  if (!seat.built) flags.push('<span class="an-diff" data-dir="under" title="Only the pool is known: left out of every result">Pool only</span>');
  else {
    if (!seat.lands_known) flags.push('<span class="an-diff" data-dir="over" title="Left out of the land count analysis">Lands unknown</span>');
    if (!seat.key_known && keyCard()) flags.push(`<span class="an-diff" data-dir="over" title="Left out of the ${escapeHtml(keyCard())} count analysis">${escapeHtml(keyCard())} unknown</span>`);
  }
  if (seat.dropped) flags.push('<span class="an-pill">Dropped</span>');
  return flags.join(' ');
}

/** Pairing the next round, and matches by hand. Not when a tournament does that. */
function renderRoundTools(event, status, canPair) {
  return `<div class="btn-row ev-round-actions">
          <button type="button" class="btn btn-primary btn-sm" data-ev="pair" ${canPair ? '' : 'disabled'}><i class="ph ph-shuffle"></i> Pair round ${status.next}</button>
          ${status.open ? `<span class="muted">${status.open} match${status.open === 1 ? '' : 'es'} to report</span>` : ''}
        </div>
        <details class="ev-manual">
          <summary>Add a match by hand</summary>
          <div class="ev-manual-row">
            <label>Round <input type="number" id="ev-man-round" min="1" max="20" value="${Math.max(1, status.current || 1)}"></label>
            <select id="ev-man-a" aria-label="Player">${event.seats.map((s) => `<option value="${s.id}">${escapeHtml(s.player)}</option>`).join('')}</select>
            <input type="number" id="ev-man-wa" min="0" max="${event.best_of}" value="2" aria-label="Their wins">
            <span>–</span>
            <input type="number" id="ev-man-wb" min="0" max="${event.best_of}" value="0" aria-label="Opponent's wins">
            <select id="ev-man-b" aria-label="Opponent"><option value="">Bye</option>${event.seats.map((s, i) => `<option value="${s.id}"${i === 1 ? ' selected' : ''}>${escapeHtml(s.player)}</option>`).join('')}</select>
            <button type="button" class="btn btn-ghost btn-sm" data-ev="add-match">Add</button>
          </div>
        </details>`;
}

const tournamentUrl = ({ id, event }) => (event ? `/tournament/event/${event}/${id}` : `/tournament/${id}`);

function renderEvent(event) {
  const { cards } = store.data;
  const table = standings(event.seats, event.matches);
  const byId = new Map(table.map((r) => [r.id, r]));
  const status = roundStatus(event.matches);
  const seatName = new Map(event.seats.map((s) => [s.id, s.player]));
  const key = keyCard();
  const { r } = eventSummary(event, cards);
  const trophyIds = new Set(r.decks.filter((d) => d.trophy).map((d) => d.seat.id));

  const photoCount = new Map();
  for (const p of event.photos) if (p.seat_id != null) photoCount.set(p.seat_id, (photoCount.get(p.seat_id) || 0) + 1);
  const loose = event.photos.filter((p) => p.seat_id == null);
  const entered = event.seats.filter((s) => s.main.length).length;
  const seatRows = event.seats.map((s) => {
    const profile = s.built && s.main.length ? deckProfile(s, cards, { threshold: results.threshold, keyCard: key }) : null;
    const st = byId.get(s.id);
    return `<tr${editingSeat?.id === s.id ? ' class="ev-editing"' : ''}>
      <td class="num ev-opt">${s.seat}</td>
      <th scope="row">${escapeHtml(s.player)}${trophyIds.has(s.id) ? ' <i class="ph-fill ph-trophy ev-trophy" title="Trophy"></i>' : ''}</th>
      <td>${profile ? pips(profile.colors) : ''}</td>
      <td class="num ev-opt">${listQty(s.main) || '–'}</td>
      <td class="num ev-opt">${listQty(s.side) || '–'}</td>
      <td class="num ev-opt">${profile && s.lands_known ? profile.lands : '–'}</td>
      ${key ? `<td class="num ev-opt">${profile && s.key_known ? profile.keyCount : '–'}</td>` : ''}
      <td class="num">${st ? recordLabel(st) : ''}</td>
      <td class="ev-opt">${seatFlags(s)}</td>
      <td class="ins-actions">
        <label class="btn btn-ghost btn-sm ev-cam" title="Take or add a photo of ${escapeHtml(s.player)}'s deck"><i class="ph ph-camera"></i>${photoCount.get(s.id) ? `<span class="ev-cam-n">${photoCount.get(s.id)}</span>` : ''}<input type="file" accept="image/*" capture="environment" data-ev-photo-seat="${s.id}" hidden></label>
        <button type="button" class="btn ${s.main.length ? 'btn-ghost' : 'btn-secondary'} btn-sm" data-ev-entry="${s.id}"><i class="ph ph-cards"></i><span class="ev-btn-text"> ${s.main.length ? 'Edit deck' : 'Enter deck'}</span></button>
        <button type="button" class="btn btn-ghost btn-sm ev-hide-sm" data-ev-seat-edit="${s.id}" title="Paste a list instead"><i class="ph ph-clipboard-text"></i></button>
        ${event.tournament ? '' : `<button type="button" class="btn btn-ghost btn-sm danger" data-ev-seat-remove="${s.id}" aria-label="Remove ${escapeHtml(s.player)}"><i class="ph ph-trash"></i></button>`}
      </td></tr>`;
  }).join('');

  const rounds = [];
  for (let round = 1; round <= status.current; round++) {
    const ms = event.matches.filter((m) => m.round === round);
    rounds.push(`<div class="ev-round">
      <h4>Round ${round}${!event.tournament && round === status.current && !ms.some((m) => m.reported && m.seat_b != null) ? ` <button type="button" class="btn btn-ghost btn-sm" data-ev="unpair" data-round="${round}" title="Take back this round's pairings">Take back</button>` : ''}</h4>
      <ul class="ev-matches">${ms.map((m) => renderMatch(m, seatName, event)).join('')}</ul>
    </div>`);
  }
  const fed = event.tournament; // its players and results come from there
  const canPair = !status.open && (!event.rounds || status.current < event.rounds) && event.seats.filter((s) => !s.dropped).length >= 2;

  const standingRows = table.map((s) => `<tr>
    <td class="num">${s.rank}</td><th scope="row">${escapeHtml(s.player)}${trophyIds.has(s.id) ? ' <i class="ph-fill ph-trophy ev-trophy"></i>' : ''}${s.dropped ? ' <span class="muted">(dropped)</span>' : ''}</th>
    <td class="num">${s.points}</td><td class="num">${recordLabel(s)}</td>
    <td class="num">${s.opponents.length ? pct(s.oppMatchWinPct, 1) : '–'}</td><td class="num">${s.played ? pct(s.gameWinPct, 1) : '–'}</td><td class="num">${s.opponents.length ? pct(s.oppGameWinPct, 1) : '–'}</td></tr>`).join('');

  return `
    <div class="ev-head">
      <button type="button" class="btn btn-ghost btn-sm" data-ev="back"><i class="ph ph-arrow-left"></i> All events</button>
      <input type="text" class="ev-name" value="${escapeHtml(event.name)}" maxlength="100" data-ev-event-field="name" aria-label="Event name">
      <input type="date" value="${escapeHtml(event.event_date || '')}" data-ev-event-field="event_date" aria-label="Date">
      <label>Kind <select data-ev-event-field="kind">${['draft', 'sealed', 'other'].map((k) => `<option value="${k}"${event.kind === k ? ' selected' : ''}>${k[0].toUpperCase() + k.slice(1)}</option>`).join('')}</select></label>
      ${fed ? '' : `<label>Rounds <input type="number" min="0" max="20" value="${event.rounds}" data-ev-event-field="rounds"></label>
      <label>Best of <input type="number" min="1" max="7" value="${event.best_of}" data-ev-event-field="best_of"></label>`}
      <span class="spacer"></span>
      <button type="button" class="btn btn-ghost btn-sm danger" data-ev="delete-event"><i class="ph ph-trash"></i> Delete event</button>
    </div>
    ${fed ? `<p class="an-note ev-fed">The players and results come from the tournament ${escapeHtml(fed.name || 'you ran')}, and change there. Decks, photos and notes are yours to add here. <a class="btn btn-secondary btn-sm" data-nav-link href="${tournamentUrl(fed)}">Open the tournament</a></p>` : ''}
    <div class="an-grid">
      <section class="an-section an-wide">
        <h3>Players and decks <span class="muted">${event.seats.length}</span></h3>
        <p class="an-note">Paste each player's deck (any list format; put the rest of their pool under a <code>Sideboard</code> line). Flags say what can be trusted: a seat with only its pool counts for nothing, and one whose lands${key ? ` or ${escapeHtml(key)}s` : ''} can't be counted is left out of that analysis only.${key ? '' : ' Set a key card on the Results tab to track how many copies decks run.'}</p>
        ${event.seats.length ? `<table class="an-table ev-table">
          <thead><tr><th class="num ev-opt">Seat</th><th>Player</th><th>Colors</th><th class="num ev-opt">Main</th><th class="num ev-opt">Side</th><th class="num ev-opt">Lands</th>${key ? `<th class="num ev-opt">${escapeHtml(key)}</th>` : ''}<th class="num">Record</th><th class="ev-opt">Flags</th><th></th></tr></thead>
          <tbody>${seatRows}</tbody></table>` : ''}
        ${editingSeat && event.seats.some((s) => s.id === editingSeat.id) ? renderSeatEditor(!!fed) : ''}
        <div class="ev-add-seat">
          ${fed ? '' : `<input type="text" id="ev-add-player" maxlength="60" placeholder="Add a player" data-ev-focus="add-player">
          <button type="button" class="btn btn-ghost btn-sm" data-ev="add-seat"><i class="ph ph-user-plus"></i> Add</button>`}
          <span class="spacer"></span>
          <label class="btn btn-ghost btn-sm" title="Several photos at once; match them to players afterwards"><i class="ph ph-images"></i> Add photos<input type="file" accept="image/*" multiple data-ev-photo-bulk hidden></label>
          ${event.seats.length && entered < event.seats.length ? `<button type="button" class="btn btn-primary btn-sm" data-ev="start-entry"><i class="ph ph-lightning"></i> Enter decks (${entered}/${event.seats.length})</button>` : ''}
        </div>
        ${loose.length ? renderPhotoTray(event, loose) : ''}
      </section>
      <section class="an-section">
        <h3>Rounds</h3>
        ${rounds.join('') || '<p class="an-note">No rounds yet. Round one pairs players across the table (seat 1 against the middle seat), so nobody plays a neighbour; later rounds pair by record without rematches.</p>'}
        ${fed ? '' : renderRoundTools(event, status, canPair)}
      </section>
      <section class="an-section">
        <h3>Standings</h3>
        ${table.length ? `<table class="an-table"><thead><tr><th class="num">#</th><th>Player</th><th class="num">Pts</th><th class="num">Record</th><th class="num" title="Opponents' match-win %">OMW</th><th class="num" title="Game-win %">GW</th><th class="num" title="Opponents' game-win %">OGW</th></tr></thead><tbody>${standingRows}</tbody></table>` : '<p class="an-note">Add players to start.</p>'}
      </section>
      <section class="an-section an-wide">
        <h3>Notes</h3>
        <textarea class="ev-notes" rows="3" maxlength="4000" data-ev-event-field="notes" placeholder="Anything worth remembering about this event">${escapeHtml(event.notes || '')}</textarea>
      </section>
    </div>`;
}

/** Photos not yet matched to a player: pick each one's player, or hand them out in seat order. */
function renderPhotoTray(event, loose) {
  const options = (selected) => `<option value="">Whose deck?</option>${event.seats.map((st) => `<option value="${st.id}"${selected === st.id ? ' selected' : ''}>${escapeHtml(st.player)}</option>`).join('')}`;
  const withoutPhoto = event.seats.filter((st) => !event.photos.some((p) => p.seat_id === st.id));
  return `<div class="ev-tray">
    <div class="ev-tray-head"><strong>Unassigned photos</strong> <span class="muted">${loose.length}</span>
      ${withoutPhoto.length ? `<button type="button" class="btn btn-ghost btn-sm" data-ev="assign-order" title="First photo to the first player without one, and so on">Hand out in seat order</button>` : ''}</div>
    <div class="ev-tray-list">${loose.map((p) => `<figure class="ev-tray-item">
      <img data-ev-photo="${p.id}" alt="Deck photo">
      <figcaption><select data-ev-photo-assign="${p.id}" aria-label="Whose deck">${options(null)}</select>
        <button type="button" class="btn btn-ghost btn-sm danger" data-ev-photo-delete="${p.id}" aria-label="Delete photo"><i class="ph ph-trash"></i></button></figcaption>
    </figure>`).join('')}</div>
  </div>`;
}

/** Open quick entry for a seat. */
function startEntry(seatId) {
  editingSeat = null;
  openEntry({
    deckId: host.getDeckId(),
    getEvent: () => currentEvent(),
    getDeck: () => deck(),
    getCard: (name) => store.data?.cards?.[name] || null,
    keyCard: keyCard(),
    reload: () => load(true),
    rerender: () => renderCubeEvents(),
    close: () => renderCubeEvents(),
  }, seatId);
  renderCubeEvents().then(() => document.querySelector('[data-en-query]')?.focus());
  container().scrollIntoView({ block: 'start' });
}

/** Result buttons for a best-of: 2–0, 2–1, 1–2, 0–2 for a best of three. */
function quickResults(bestOf) {
  const need = Math.ceil(bestOf / 2);
  const out = [];
  for (let l = 0; l < need; l++) out.push([need, l]);
  for (let l = need - 1; l >= 0; l--) out.push([l, need]);
  return out;
}

function renderMatch(m, seatName, event) {
  const a = escapeHtml(seatName.get(m.seat_a) || '?');
  if (event.tournament) {
    const score = m.seat_b == null ? 'bye' : !m.reported ? 'vs' : `${m.wins_a}–${m.wins_b}${m.draws ? `, ${m.draws} drawn` : ''}`;
    return `<li class="ev-match"><span class="ev-player ev-a">${a}</span><span class="${m.reported ? '' : 'muted'}">${score}</span>${m.seat_b == null ? '' : `<span class="ev-player ev-b">${escapeHtml(seatName.get(m.seat_b) || '?')}</span>`}</li>`;
  }
  if (m.seat_b == null) {
    return `<li class="ev-match"><span class="ev-player">${a}</span><span class="muted">bye</span>
      <button type="button" class="btn btn-ghost btn-sm" data-ev-match-remove="${m.id}" aria-label="Remove"><i class="ph ph-x"></i></button></li>`;
  }
  const b = escapeHtml(seatName.get(m.seat_b) || '?');
  const input = (field, value, label) => `<input type="number" min="0" max="${field === 'draws' ? 5 : event.best_of}" value="${m.reported ? value : ''}" placeholder="0" data-ev-score="${m.id}:${field}" data-ev-focus="score-${m.id}-${field}" aria-label="${label}">`;
  const winner = !m.reported ? '' : m.wins_a > m.wins_b ? 'a' : m.wins_b > m.wins_a ? 'b' : 'draw';
  return `<li class="ev-match${m.reported ? '' : ' ev-open'}" data-winner="${winner}">
    <span class="ev-player ev-a">${a}</span>
    ${input('wins_a', m.wins_a, `${a} wins`)}<span>–</span>${input('wins_b', m.wins_b, `${b} wins`)}
    <span class="ev-player ev-b">${b}</span>
    <label class="ev-draws" title="Drawn games">D ${input('draws', m.draws, 'Drawn games')}</label>
    <span class="ev-quick" role="group" aria-label="Result">${quickResults(event.best_of).map(([x, y]) => `<button type="button" data-ev-quick="${m.id}:${x}:${y}" aria-pressed="${m.reported && m.wins_a === x && m.wins_b === y && !m.draws}">${x}–${y}</button>`).join('')}</span>
    <button type="button" class="btn btn-ghost btn-sm" data-ev-match-remove="${m.id}" aria-label="Remove match"><i class="ph ph-x"></i></button>
  </li>`;
}

function renderSeatEditor(fed) {
  const s = editingSeat;
  const key = keyCard();
  return `<div class="ins-drill-panel ev-seat-editor" role="region" aria-label="Edit seat">
    <div class="ins-drill-head"><strong>Seat ${s.seat}</strong>
      <input type="text" value="${escapeHtml(s.player)}" maxlength="60" data-ev-seat-field="player" data-ev-focus="seat-player" aria-label="Player name" ${fed ? 'readonly title="Change the name in the tournament"' : ''}>
      <button type="button" class="btn btn-ghost btn-sm" data-ev="seat-cancel" aria-label="Close"><i class="ph ph-x"></i></button></div>
    <div class="ev-seat-grid">
      <label>Deck, then the rest of the pool under <code>Sideboard</code>
        <textarea rows="14" data-ev-seat-field="deckText" data-ev-focus="seat-deck" placeholder="1 Ornithopter&#10;1 Glimpse of Nature&#10;…&#10;&#10;Sideboard&#10;1 …">${escapeHtml(s.deckText)}</textarea></label>
      <label>Picks in order, one per line (optional)
        <textarea rows="14" data-ev-seat-field="picks" data-ev-focus="seat-picks" placeholder="Pick order, if you have it">${escapeHtml(s.picks)}</textarea></label>
    </div>
    <div class="ev-seat-flags">
      <label><input type="checkbox" data-ev-seat-field="built" ${s.built ? 'checked' : ''}> Built deck (not just a pool)</label>
      <label><input type="checkbox" data-ev-seat-field="lands_known" ${s.lands_known ? 'checked' : ''}> Land count is right</label>
      ${key ? `<label><input type="checkbox" data-ev-seat-field="key_known" ${s.key_known ? 'checked' : ''}> ${escapeHtml(key)} count is right</label>` : ''}
      ${fed ? '' : `<label><input type="checkbox" data-ev-seat-field="dropped" ${s.dropped ? 'checked' : ''}> Dropped</label>`}
      <span class="spacer"></span>
      <button type="button" class="btn btn-primary btn-sm" data-ev="seat-save"><i class="ph ph-floppy-disk"></i> Save</button>
    </div>
    <p class="an-note">Leave the flags alone and they're set from the list when you save: 44 or more cards with no basic lands reads as a pool, a deck with no lands as one photographed without them.</p>
  </div>`;
}

function openSeatEditor(event, seatId) {
  const s = event.seats.find((x) => x.id === seatId);
  if (!s) return;
  const deckText = [listToText(s.main), s.side.length ? `\nSideboard\n${listToText(s.side)}` : ''].join('');
  editingSeat = {
    id: s.id, seat: s.seat, player: s.player, deckText, picks: (s.picks || []).join('\n'),
    built: s.built, lands_known: s.lands_known, key_known: s.key_known, dropped: s.dropped,
    flagsTouched: false, deckTouched: false,
  };
}

async function saveSeat(event) {
  const s = editingSeat;
  const deckId = host.getDeckId();
  const body = { player: s.player, picks: s.picks, dropped: s.dropped };
  if (s.deckTouched) body.deckText = s.deckText;
  if (s.flagsTouched || !s.deckTouched) Object.assign(body, { built: s.built, lands_known: s.lands_known, key_known: s.key_known });
  try {
    const out = await api.updateEventSeat(deckId, event.id, s.id, body);
    await load(true);
    let note = 'Saved';
    // Flags follow the list unless they were set by hand
    if (s.deckTouched && !s.flagsTouched) {
      const fresh = store.data.events.find((e) => e.id === event.id)?.seats.find((x) => x.id === s.id);
      if (fresh) {
        const flags = suggestFlags(fresh.main, fresh.side, store.data.cards, keyCard());
        await api.updateEventSeat(deckId, event.id, s.id, flags);
        await load(true);
        const off = [!flags.built && 'pool only', flags.built && !flags.lands_known && 'lands unknown', flags.built && keyCard() && !flags.key_known && `${keyCard()} unknown`].filter(Boolean);
        if (off.length) note = `Saved, marked ${off.join(', ')}`;
      }
    }
    if (out?.missing?.length) showToast(`Not recognised: ${out.missing.slice(0, 6).join(', ')}${out.missing.length > 6 ? '…' : ''}`, 'warning', 6000);
    else showToast(note, 'success');
    editingSeat = null;
    renderCubeEvents();
  } catch (error) {
    showToast(error.message, 'error', 5000);
  }
}

// ---- Results --------------------------------------------------------------------------------

function selectedEvents() {
  let events = store.data.events;
  if (!results.includeBots) events = events.filter((e) => e.source !== 'bots');
  if (results.since.startsWith('last:')) {
    const n = Number(results.since.slice(5));
    events = events.slice(-n);
  } else if (results.since) {
    events = filterEvents(events, { since: results.since });
  }
  return events;
}

function renderResults() {
  const { events: all, cards } = store.data;
  if (!all.length) return '<div class="grid-message"><i class="ph ph-chart-line"></i><h3>No events yet</h3><p>Record an event on the Events tab and its results show up here.</p></div>';
  const events = selectedEvents();
  const key = keyCard();
  const opts = { threshold: results.threshold, keyCard: key };
  const records = buildRecords(events, cards, opts);
  const q = records.quality;

  const sinceOptions = [['', 'All events'], ['last:5', 'Last 5 events'], ['last:10', 'Last 10 events'], ['last:25', 'Last 25 events']];
  const versions = store.versions || [];
  for (const v of versions) sinceOptions.push([String(v.created_at).slice(0, 10), `Since version “${v.name}”`]);
  const controls = `<div class="ev-controls">
    <label>Events <select data-ev-opt="since">${sinceOptions.map(([v, l]) => `<option value="${escapeHtml(v)}"${results.since === v ? ' selected' : ''}>${escapeHtml(l)}</option>`).join('')}</select></label>
    <label title="How many nonland cards of a color a deck needs before it counts as that color">A deck is a color with <select data-ev-opt="threshold">${COLOR_THRESHOLDS.map((t) => `<option value="${t}"${results.threshold === t ? ' selected' : ''}>${t}+ card${t > 1 ? 's' : ''}</option>`).join('')}</select></label>
    <label title="The card whose count per deck is tracked, like Ornithopter in 100 Ornithopters">Key card <input type="text" value="${escapeHtml(key)}" maxlength="141" placeholder="e.g. Ornithopter" data-ev-opt="keyCard" list="ev-card-names"></label>
    <label><input type="checkbox" data-ev-opt="includeBots" ${results.includeBots ? 'checked' : ''}> Bot drafts</label>
  </div>`;

  const tiles = `<div class="an-tiles">
    <div class="an-tile"><span class="an-tile-label">Events</span><span class="an-tile-value">${q.events}</span></div>
    <div class="an-tile"><span class="an-tile-label">Decks used</span><span class="an-tile-value">${q.built} <small>of ${q.seats}</small></span><span class="an-tile-sub">${q.poolOnly} pool only, left out</span></div>
    <div class="an-tile"><span class="an-tile-label">Matches</span><span class="an-tile-value">${q.matches}</span><span class="an-tile-sub">${q.unreported ? `${q.unreported} without a result` : 'all reported'}${q.byes ? ` · ${q.byes} byes` : ''}</span></div>
    <div class="an-tile"><span class="an-tile-label">Land counts known</span><span class="an-tile-value">${q.landsKnown} <small>of ${q.built}</small></span></div>
    ${key ? `<div class="an-tile"><span class="an-tile-label">${escapeHtml(key)} counts known</span><span class="an-tile-value">${q.keyKnown} <small>of ${q.built}</small></span></div>` : ''}
  </div>`;

  if (!q.matches) {
    return `${controls}${tiles}<p class="an-note">No reported matches between two decks in these events yet.</p>`;
  }

  const rows = cardStats(records, { prior: DEFAULT_PRIOR, cards });
  const names = `<datalist id="ev-card-names">${Object.keys(cards).slice(0, 2000).map((n) => `<option value="${escapeHtml(n)}">`).join('')}</datalist>`;
  return `${controls}${names}${tiles}
    <div class="an-grid">
      ${renderColorSection(records, rows, cards)}
      ${renderMatchups(records)}
      ${renderBreakdowns(records, key)}
      ${renderTopLists(rows, cards)}
      ${renderCardTable(rows, cards)}
      ${renderPlayers(events)}
      ${key ? renderKeyByEvent(records, key) : ''}
    </div>`;
}

function renderColorSection(records, rows, cards) {
  const plain = colorWinRates(records, { mode: 'decks' });
  const plainNoMirror = colorWinRates(records, { mode: 'decks', excludeMirrors: true });
  const weighted = colorWinRates(records, { mode: 'weighted' });
  const weightedNoMirror = colorWinRates(records, { mode: 'weighted', excludeMirrors: true });
  const avg = cardAverageByColor(rows, cards);
  const body = COLORS.map((c) => `<tr>
    <th scope="row">${formatMana(`{${c}}`)} ${COLOR_NAMES[c]}</th>
    <td class="num">${plain[c].decks}</td>
    ${interval(plain[c])}${interval(plainNoMirror[c])}${interval(weighted[c])}${interval(weightedNoMirror[c])}
    <td class="num muted">${pct(avg[c], 1)}</td></tr>`).join('');
  return `<section class="an-section an-wide">
    <h3>Colors</h3>
    <p class="an-note">Match win rate of decks playing each color, four ways. <strong>Decks</strong> counts a match once for every color in the deck. <strong>Weighted</strong> counts it in proportion to how much of the deck is that color, so a splash barely moves it. <strong>No mirrors</strong> leaves a match out of a color when both decks play it, since those matches only pull a color towards 50%. The bar is the 95% interval: a color whose bar clears 50% is doing better than chance, one whose bar is all below is doing worse. The last column is the figure most sites show (each card's win rate averaged, every card equal), for comparison.</p>
    <table class="an-table ev-color-table">
      <thead><tr><th></th><th class="num">Decks</th><th>Decks</th><th>Decks, no mirrors</th><th>Weighted</th><th>Weighted, no mirrors</th><th class="num" title="Average of the color's card win rates, every card equal">Card average</th></tr></thead>
      <tbody>${body}</tbody></table>
  </section>`;
}

function renderMatchups(records) {
  const grid = colorMatchups(records);
  const rows = COLORS.map((r) => `<tr><th scope="row">${formatMana(`{${r}}`)} ${COLOR_NAMES[r]}</th>${COLORS.map((c) => {
    if (r === c) return '<td class="ev-heat" data-off="1"></td>';
    const cell = grid[r][c];
    if (!cell.n) return '<td class="ev-heat muted">–</td>';
    const level = Math.min(4, Math.round(Math.abs(cell.rate - 0.5) * 10));
    return `<td class="ev-heat" data-dir="${cell.rate >= 0.5 ? 'up' : 'down'}" data-level="${level}" title="${COLOR_NAMES[r]} against ${COLOR_NAMES[c]}: ${recordLabel(cell)} (${pct(cell.low)}–${pct(cell.high)})">${pct(cell.rate)}<small>${cell.n}</small></td>`;
  }).join('')}</tr>`).join('');
  return `<section class="an-section">
    <h3>Color against color</h3>
    <p class="an-note">How decks with the row color did against decks with the column color, counting only matches where the opponent doesn't share the row color and the row deck doesn't play the column color. Small numbers are matches.</p>
    <table class="an-table ev-heat-table"><thead><tr><th></th>${COLORS.map((c) => `<th class="num">${formatMana(`{${c}}`)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table>
  </section>`;
}

function breakdownTable(title, note, groups, label) {
  if (!groups.length) return `<div class="an-sub"><h4>${title}</h4><p class="an-note">Not enough data.</p></div>`;
  return `<div class="an-sub"><h4>${title}</h4>${note ? `<p class="an-note">${note}</p>` : ''}
    <table class="an-table"><thead><tr><th>${label}</th><th class="num">Decks</th><th class="num">Record</th><th>Win rate</th></tr></thead>
    <tbody>${groups.map((g) => `<tr><th scope="row">${g.key}</th><td class="num">${g.decks}</td><td class="num">${recordLabel(g)}</td>${interval(g)}</tr>`).join('')}</tbody></table></div>`;
}

function renderBreakdowns(records, key) {
  const byColors = recordBy(records, (d) => d.profile.nColors);
  const byLands = recordBy(records, (d) => (d.seat.lands_known ? d.profile.lands : null));
  const byKey = key ? recordBy(records, (d) => (d.seat.key_known ? d.profile.keyCount : null)) : [];
  return `<section class="an-section">
    <h3>What decks did</h3>
    ${breakdownTable('Colors played', `At ${results.threshold}+ nonland cards per color.`, byColors, 'Colors')}
    ${breakdownTable('Lands', 'Decks whose land count is known.', byLands, 'Lands')}
    ${key ? breakdownTable(`${escapeHtml(key)} count`, `Decks whose ${escapeHtml(key)} count is known.`, byKey, 'Copies') : ''}
  </section>`;
}

function cardChip(name, cards, value = '') {
  const card = cards[name] || {};
  return `<span class="pt-pool-card ins-chip" data-image="${escapeHtml(card.image_url || '')}" title="${escapeHtml(card.type_line || name)}"><span class="ins-chip-name">${escapeHtml(name)}</span>${value ? `<span class="ins-chip-val">${value}</span>` : `<span class="ins-chip-cost">${formatMana(String(card.mana_cost || '').split(' // ')[0])}</span>`}</span>`;
}

function renderTopLists(rows, cards) {
  const best = topCards(rows, { minDecks: results.minDecks, count: 10 });
  const worst = topCards(rows, { minDecks: results.minDecks, count: 10, worst: true });
  const cubeList = cubeCards(deck()?.cards || []);
  const watchNames = [...new Set(cubeList.filter((c) => tagsOf(c).some((t) => /^watch(list)?$/i.test(t))).map((c) => c.name))];
  const byName = new Map(rows.map((r) => [r.name, r]));
  const line = (r) => cardChip(r.name, cards, `${pct(r.adjusted)} · ${r.decks} deck${r.decks === 1 ? '' : 's'}`);
  const watch = watchNames.map((n) => {
    const r = byName.get(n);
    return r && r.n ? `<li>${cardChip(n, cards, `${recordLabel(r)} · ${pct(r.rate)} raw · ${pct(r.adjusted)} adj · ${r.trophies.length} 🏆`)}</li>` : `<li>${cardChip(n, cards, 'no games yet')}</li>`;
  }).join('');
  return `<section class="an-section">
    <h3>Top and bottom <label class="ins-since">min decks <input type="number" min="1" max="50" value="${results.minDecks}" data-ev-opt="minDecks" class="ev-small-num"></label></h3>
    <p class="an-note">Ranked by adjusted win rate: each card starts from ${DEFAULT_PRIOR} matches' worth of 50%, so a card that went 2–0 once doesn't top the list. Only cards main-decked at least ${results.minDecks} times.</p>
    <div class="ev-two">
      <div><h4>Best</h4><div class="ins-chips ins-chips-ranked">${best.map(line).join('') || '<p class="an-note">None yet.</p>'}</div></div>
      <div><h4>Worst</h4><div class="ins-chips ins-chips-ranked">${worst.map(line).join('') || '<p class="an-note">None yet.</p>'}</div></div>
    </div>
    <h4 class="an-sub">Watch list</h4>
    ${watch ? `<ul class="ev-watch">${watch}</ul>` : '<p class="an-note">Tag cards in the cube <code>watch</code> to follow them here.</p>'}
  </section>`;
}

const CARD_COLUMNS = [
  ['name', 'Card', false],
  ['decks', 'Decks', true],
  ['mainRate', 'Played', true],
  ['n', 'Record', true],
  ['rate', 'Win %', true],
  ['adjusted', 'Adjusted', true],
  ['trophies', 'Trophies', true],
  ['avgPick', 'Avg pick', true],
];

function renderCardTable(rows, cards) {
  const inCube = new Set(cubeCards(deck()?.cards || []).map((c) => c.name));
  const search = results.search.trim().toLowerCase();
  let list = rows.filter((r) => (!search || r.name.toLowerCase().includes(search)) && (!results.onlyInCube || inCube.has(r.name)));
  const sortKey = results.sort;
  const val = (r) => (sortKey === 'trophies' ? r.trophies.length : sortKey === 'name' ? r.name : r[sortKey]);
  list.sort((a, b) => {
    const x = val(a);
    const y = val(b);
    if (x == null && y == null) return a.name.localeCompare(b.name);
    if (x == null) return 1;
    if (y == null) return -1;
    if (typeof x === 'string') return x.localeCompare(y) * -results.sortDir;
    return (x - y) * results.sortDir || a.name.localeCompare(b.name);
  });
  const shown = list.slice(0, 300);
  const body = shown.map((r) => {
    const trophyKey = `trophy:${r.name}`;
    const drillOpen = drill === trophyKey;
    return `<tr>
      <th scope="row">${cardChip(r.name, cards)}${inCube.has(r.name) ? '' : ' <span class="an-pill" title="No longer in the cube">cut</span>'}</th>
      <td class="num">${r.decks}</td>
      <td class="num" title="${r.decks} main deck, ${r.sided} sideboard">${pct(r.mainRate)}</td>
      <td class="num">${r.n ? recordLabel(r) : '–'}</td>
      <td class="num">${pct(r.rate)}</td>
      ${interval({ ...r, rate: r.adjusted })}
      <td class="num">${r.trophies.length ? drillButton(trophyKey, `${r.trophies.length}`, { title: `Trophy decks with ${r.name}`, decks: r.trophies }) : '0'}</td>
      <td class="num" title="${r.pickCount ? `${r.pickCount} picks recorded, ${r.firstPicks} first picks` : 'No pick order recorded'}">${r.avgPick ? r.avgPick.toFixed(1) : '–'}</td>
    </tr>${drillOpen ? `<tr class="ev-drill-row"><td colspan="${CARD_COLUMNS.length}">${trophyPanel(drillData.get(trophyKey), cards)}</td></tr>` : ''}`;
  }).join('');
  return `<section class="an-section an-wide">
    <h3>Cards <span class="muted">${list.length}</span></h3>
    <p class="an-note">Every card that made a built deck or pool. <strong>Played</strong> is how often it made the main deck when someone had it. <strong>Adjusted</strong> is the win rate pulled towards 50% (bar: 95% interval of the raw rate). <strong>Avg pick</strong> is its pick within a pack, where pick order was recorded. Click a trophy count to see those decks.</p>
    <div class="ev-controls">
      <input type="search" value="${escapeHtml(results.search)}" placeholder="Find a card" data-ev-search data-ev-focus="card-search" aria-label="Find a card">
      <label><input type="checkbox" data-ev-opt="onlyInCube" ${results.onlyInCube ? 'checked' : ''}> Only cards in the cube now</label>
    </div>
    <div class="ev-scroll"><table class="an-table ev-card-table">
      <thead><tr>${CARD_COLUMNS.map(([k, label, num]) => `<th class="${num ? 'num' : ''}"><button type="button" class="ev-sort${results.sort === k ? ' active' : ''}" data-ev-sort="${k}">${label}${results.sort === k ? (results.sortDir < 0 ? ' ↓' : ' ↑') : ''}</button></th>`).join('')}</tr></thead>
      <tbody>${body}</tbody></table></div>
    ${list.length > shown.length ? `<p class="an-note">Showing ${shown.length} of ${list.length}. Search to narrow it down.</p>` : ''}
  </section>`;
}

function trophyPanel(data, cards) {
  if (!data) return '';
  return `<div class="ev-trophies">${data.decks.map((d) => `<div class="ev-trophy-deck">
    <div><strong>${escapeHtml(d.seat.player)}</strong> ${d.profile ? pips(d.profile.colors) : ''} <span class="muted">${escapeHtml(d.event.name)} · ${escapeHtml(d.event.event_date || '')} · ${recordLabel(d.record)}</span>
      <button type="button" class="btn btn-ghost btn-sm" data-ev-open="${d.event.id}" data-ev-open-seat="${d.seat.id}">Open</button></div>
    <div class="ins-chips">${[...d.seat.main].sort((a, b) => manaValue(cards[a[0]] || {}) - manaValue(cards[b[0]] || {})).map(([n, qn]) => cardChip(n, cards, qn > 1 ? `×${qn}` : '')).join('')}</div>
  </div>`).join('')}</div>`;
}

function renderPlayers(events) {
  const players = playerRatings(events);
  if (!players.length) return '';
  return `<section class="an-section">
    <h3>Players</h3>
    <p class="an-note">Elo ratings from 1500, in event order. Useful for reading a deck's record: a 3–0 by the strongest player at the table says less about the cards.</p>
    <table class="an-table"><thead><tr><th>Player</th><th class="num">Rating</th><th class="num">Events</th><th class="num">Record</th><th class="num">Win %</th><th class="num">🏆</th></tr></thead>
    <tbody>${players.slice(0, 60).map((p) => `<tr><th scope="row">${escapeHtml(p.name)}</th><td class="num">${Math.round(p.rating)}</td><td class="num">${p.events}</td><td class="num">${recordLabel(p)}</td><td class="num">${pct(p.rate)}</td><td class="num">${p.trophies || ''}</td></tr>`).join('')}</tbody></table>
  </section>`;
}

function renderKeyByEvent(records, key) {
  const list = keyCardByEvent(records, key);
  if (!list.length) return '';
  return `<section class="an-section">
    <h3>${escapeHtml(key)} per event</h3>
    <p class="an-note">How many copies went in main decks and sideboards, and how many decks had none left over (so wanted every copy they got). Only exact when every seat has a readable count.</p>
    <table class="an-table"><thead><tr><th>Event</th><th class="num">Main</th><th class="num">Side</th><th class="num">None spare</th><th></th></tr></thead>
    <tbody>${[...list].reverse().map((e) => `<tr><th scope="row">${escapeHtml(e.event.name)} <span class="muted">${escapeHtml(e.event.event_date || '')}</span></th><td class="num">${e.main}</td><td class="num">${e.side}</td><td class="num">${e.zeroSide} of ${e.decks}</td><td>${e.complete ? '' : '<span class="an-diff" data-dir="over">partial</span>'}</td></tr>`).join('')}</tbody></table>
  </section>`;
}

// ---- Events ---------------------------------------------------------------------------------

function currentEvent() {
  return store.data?.events.find((e) => e.id === openEventId) || null;
}

async function onClick(e) {
  const deckId = host.getDeckId();
  const t = e.target;

  const tabBtn = t.closest('[data-ev-tab]');
  if (tabBtn) {
    tab = tabBtn.dataset.evTab;
    writePref('cubeEventsTab', tab);
    renderCubeEvents();
    return;
  }

  if (t.closest('[data-ev="tournament"]')) {
    try {
      const made = await api.request('/tournaments', { method: 'POST', body: JSON.stringify({ data: newTournament(), cube: { deckId } }) });
      window.history.pushState(null, '', tournamentUrl({ id: made.id }));
      window.dispatchEvent(new PopStateEvent('popstate'));
    } catch (error) {
      showToast(error.message, 'error');
    }
    return;
  }

  const open = t.closest('[data-ev-open]');
  if (open) {
    openEventId = Number(open.dataset.evOpen);
    tab = 'events';
    editingSeat = null;
    if (open.dataset.evOpenSeat) openSeatEditor(currentEvent(), Number(open.dataset.evOpenSeat));
    renderCubeEvents();
    container().scrollIntoView({ block: 'start' });
    return;
  }

  const drillBtn = t.closest('[data-ev-drill]');
  if (drillBtn) {
    drill = drill === drillBtn.dataset.evDrill ? null : drillBtn.dataset.evDrill;
    renderCubeEvents();
    return;
  }

  const sortBtn = t.closest('[data-ev-sort]');
  if (sortBtn) {
    const k = sortBtn.dataset.evSort;
    if (results.sort === k) results.sortDir *= -1;
    else {
      results.sort = k;
      results.sortDir = k === 'name' || k === 'avgPick' ? 1 : -1;
    }
    renderCubeEvents();
    return;
  }

  const event = currentEvent();
  const seatEdit = t.closest('[data-ev-seat-edit]');
  if (seatEdit && event) {
    const id = Number(seatEdit.dataset.evSeatEdit);
    if (editingSeat?.id === id) editingSeat = null;
    else openSeatEditor(event, id);
    renderCubeEvents();
    return;
  }
  const seatRemove = t.closest('[data-ev-seat-remove]');
  if (seatRemove && event) {
    const seat = event.seats.find((s) => s.id === Number(seatRemove.dataset.evSeatRemove));
    if (!seat) return;
    const ok = await confirmDialog({ title: `Remove ${seat.player}?`, message: 'Their deck and matches go too.', confirmText: 'Remove', danger: true });
    if (ok) await act(() => api.deleteEventSeat(deckId, event.id, seat.id));
    return;
  }
  const matchRemove = t.closest('[data-ev-match-remove]');
  if (matchRemove && event) {
    await act(() => api.deleteEventMatch(deckId, event.id, Number(matchRemove.dataset.evMatchRemove)));
    return;
  }

  const entryBtn = t.closest('[data-ev-entry]');
  if (entryBtn && event) {
    startEntry(Number(entryBtn.dataset.evEntry));
    return;
  }
  const quick = t.closest('[data-ev-quick]');
  if (quick && event) {
    const [matchId, wa, wb] = quick.dataset.evQuick.split(':').map(Number);
    await act(() => api.updateEventMatch(deckId, event.id, matchId, { wins_a: wa, wins_b: wb, draws: 0 }));
    return;
  }
  const photoDelete = t.closest('[data-ev-photo-delete]');
  if (photoDelete && event) {
    const id = Number(photoDelete.dataset.evPhotoDelete);
    if (await confirmDialog({ title: 'Delete this photo?', confirmText: 'Delete', danger: true })) {
      await act(() => api.deleteEventPhoto(deckId, event.id, id));
      forgetPhoto(id);
    }
    return;
  }

  const action = t.closest('[data-ev]')?.dataset.ev;
  if (!action) return;
  switch (action) {
    case 'create': {
      const name = document.getElementById('ev-new-name').value.trim();
      if (!name) {
        showToast('Give the event a name', 'warning');
        document.getElementById('ev-new-name').focus();
        return;
      }
      const players = document.getElementById('ev-new-players').value.split('\n').map((p) => p.trim()).filter(Boolean);
      const out = await act(() => api.createCubeEvent(deckId, {
        name,
        event_date: document.getElementById('ev-new-date').value,
        kind: document.getElementById('ev-new-kind').value,
        rounds: document.getElementById('ev-new-rounds').value,
        best_of: document.getElementById('ev-new-bestof').value,
        players,
      }));
      if (out?.id) {
        openEventId = out.id;
        renderCubeEvents();
      }
      return;
    }
    case 'start-entry': {
      if (!event) return;
      const first = event.seats.find((x) => !x.main.length) || event.seats[0];
      if (first) startEntry(first.id);
      return;
    }
    case 'assign-order': {
      if (!event) return;
      const loose = event.photos.filter((p) => p.seat_id == null);
      const without = event.seats.filter((x) => !event.photos.some((p) => p.seat_id === x.id));
      await act(async () => {
        for (let i = 0; i < Math.min(loose.length, without.length); i++) await api.assignEventPhoto(deckId, event.id, loose[i].id, without[i].id);
      });
      return;
    }
    case 'back':
      openEventId = null;
      editingSeat = null;
      renderCubeEvents();
      return;
    case 'delete-event': {
      if (!event) return;
      const ok = await confirmDialog({ title: `Delete ${event.name}?`, message: 'Its seats, decks and results are deleted too.', confirmText: 'Delete', danger: true });
      if (!ok) return;
      openEventId = null;
      await act(() => api.deleteCubeEvent(deckId, event.id), 'Event deleted');
      return;
    }
    case 'add-seat': {
      const input = document.getElementById('ev-add-player');
      const player = input.value.trim();
      if (!player || !event) return;
      await act(() => api.addEventSeat(deckId, event.id, { player }));
      document.getElementById('ev-add-player')?.focus();
      return;
    }
    case 'seat-cancel':
      editingSeat = null;
      renderCubeEvents();
      return;
    case 'seat-save':
      if (event && editingSeat) await saveSeat(event);
      return;
    case 'pair':
      if (event) await act(() => api.pairEventRound(deckId, event.id));
      return;
    case 'unpair': {
      const round = Number(t.closest('[data-round]')?.dataset.round);
      if (event && round) await act(() => api.unpairEventRound(deckId, event.id, round));
      return;
    }
    case 'add-match': {
      if (!event) return;
      const b = document.getElementById('ev-man-b').value;
      await act(() => api.addEventMatch(deckId, event.id, {
        round: document.getElementById('ev-man-round').value,
        seat_a: document.getElementById('ev-man-a').value,
        seat_b: b || null,
        wins_a: document.getElementById('ev-man-wa').value,
        wins_b: document.getElementById('ev-man-wb').value,
      }), 'Match added');
      return;
    }
    default:
  }
}

async function onChange(e) {
  const deckId = host.getDeckId();
  const t = e.target;
  const event = currentEvent();

  if (t.matches('[data-ev-photo-seat], [data-ev-photo-bulk]') && event) {
    const files = [...(t.files || [])];
    if (!files.length) return;
    const seatId = t.dataset.evPhotoSeat ? Number(t.dataset.evPhotoSeat) : null;
    await uploadPhotos(deckId, event.id, files, seatId);
    await reload();
    return;
  }
  if (t.matches('[data-ev-photo-assign]') && event) {
    await act(() => api.assignEventPhoto(deckId, event.id, Number(t.dataset.evPhotoAssign), t.value ? Number(t.value) : null));
    return;
  }

  if (t.matches('[data-ev-event-field]') && event) {
    const field = t.dataset.evEventField;
    if (field === 'name' && !t.value.trim()) {
      t.value = event.name;
      return;
    }
    await act(() => api.updateCubeEvent(deckId, event.id, { [field]: t.value }));
    return;
  }

  if (t.matches('[data-ev-score]') && event) {
    const [matchId, field] = t.dataset.evScore.split(':');
    const match = event.matches.find((m) => m.id === Number(matchId));
    if (!match) return;
    // Entering one side's wins reports the match; the other side counts as 0 until it's filled in
    const row = t.closest('.ev-match');
    const read = (f) => Number(row.querySelector(`[data-ev-score="${matchId}:${f}"]`)?.value || 0);
    const body = { wins_a: read('wins_a'), wins_b: read('wins_b'), draws: read('draws') };
    if (field) await act(() => api.updateEventMatch(deckId, event.id, match.id, body));
    return;
  }

  if (t.matches('[data-ev-opt]')) {
    const opt = t.dataset.evOpt;
    if (opt === 'threshold') {
      results.threshold = Number(t.value) || 2;
      writePref('cubeEvThreshold', String(results.threshold));
    } else if (opt === 'minDecks') {
      results.minDecks = Math.max(1, Math.min(50, Number(t.value) || 1));
      writePref('cubeEvMinDecks', String(results.minDecks));
    } else if (opt === 'since') {
      results.since = t.value;
    } else if (opt === 'includeBots' || opt === 'onlyInCube') {
      results[opt] = t.checked;
    } else if (opt === 'keyCard') {
      const value = t.value.trim().slice(0, 141);
      try {
        // An empty value is kept: it means "track no key card", rather than the guessed one
        await host.saveSettings({ ...(deck().settings || {}), eventKeyCard: value });
      } catch (error) {
        showToast(error.message, 'error');
      }
    }
    renderCubeEvents();
  }
}

// ---- From the playtest draft ----------------------------------------------------------------

/**
 * Record a finished bot draft as an event: every seat's pool and pick order, no decks built.
 * Pools count for nothing on their own, but the picks feed the pick-order column (bot drafts
 * are left out of results unless asked for).
 */
export async function recordBotDraft(draft) {
  const deckId = host.getDeckId();
  const seats = draft.picks.map((picks, i) => ({
    player: i === 0 ? 'You' : `Bot ${i + 1}`,
    side: picks.map((c) => [c.name, 1]),
    picks: picks.map((c) => c.name),
    built: false,
  }));
  try {
    const out = await api.createCubeEvent(deckId, {
      name: `Bot draft ${new Date().toLocaleDateString()}`,
      event_date: today(),
      kind: 'draft',
      source: 'bots',
      rounds: 0,
      seats,
    });
    store.data = null;
    openEventId = out.id;
    tab = 'events';
    showToast('Recorded. Open Events to build your deck from the pool.', 'success', 4000);
    return out;
  } catch (error) {
    showToast(error.message, 'error');
    return null;
  }
}
