/**
 * The Tournament page (/tournament): a Swiss event for any draft, prerelease or casual night.
 * Setup, then three tabs: this round's matches, standings, and who sits where. The rules are in
 * shared/tournament.js; saving is in services/tournamentStore.js.
 */
import * as store from '../services/tournamentStore.js';
import { confirmDialog, showToast } from '../utils/ui.js';
import {
  MAX_PLAYERS, MAX_ROUNDS, RESULTS, SHORT_RESULTS, TOP_CUTS, adjustTimer, pairsAcross, pauseTimer, podsOf, progress, resetTimer,
  roundsOf, setResult, shuffled, startRound, startTimer, suggestedRounds, table, timeLeft, undoRound,
} from '../../../shared/tournament.js';
import '../styles/tournament.css';

const POLL_MS = 10000;
const WARN_MS = 5 * 60000;
const TABS = [['round', 'Round', 'ph-sword'], ['standings', 'Standings', 'ph-ranking'], ['seating', 'Seating', 'ph-users-three']];

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (x) => `${(x * 100).toFixed(1)}%`;
const plural = (n, one) => `${n} ${n === 1 ? one : `${one}s`}`;

let root = null;
let screen = 'open'; // 'open' | 'list'
let tab = 'round';
let shownRound = null; // null: the current one
let past = [];
let waiting = false; // the last save didn't get through
let ticker = null;
let lastLeft = null; // the clock at the previous tick, to notice it passing 5:00 and 0:00
let dragFrom = null;

const visible = () => !root.classList.contains('hidden');
const data = () => store.current()?.data;

export function setupTournament() {
  root = document.getElementById('tournament-page');
  root.addEventListener('click', onClick);
  root.addEventListener('change', onChange);
  root.addEventListener('submit', onSubmit);
  root.addEventListener('dragstart', (e) => {
    const row = e.target.closest?.('[data-seat]');
    if (!row) return;
    dragFrom = Number(row.dataset.seat);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', '');
  });
  root.addEventListener('dragover', (e) => {
    if (dragFrom != null && e.target.closest('[data-seat]')) e.preventDefault();
  });
  root.addEventListener('drop', (e) => {
    const row = e.target.closest('[data-seat]');
    if (row && dragFrom != null) {
      e.preventDefault();
      movePlayer(dragFrom, Number(row.dataset.seat));
    }
  });
  root.addEventListener('dragend', () => { dragFrom = null; });
  window.addEventListener('page:tournament', openPage);
  window.addEventListener('online', () => store.save());
  store.subscribe((reason) => {
    waiting = reason === 'waiting';
    if (reason === 'conflict') showToast('Changed on another device: showing the latest', 'warning', 5000);
    if (reason === 'gone') {
      showToast('This tournament was deleted', 'info');
      if (visible()) openPage();
      return;
    }
    if (reason === 'conflict' || reason === 'remote') lastLeft = null;
    if (!visible()) return;
    if (reason === 'saved' || reason === 'waiting') renderSaveState();
    else render();
  });
  setInterval(() => {
    const typing = root.contains(document.activeElement) && document.activeElement.matches('input, select');
    if (visible() && screen === 'open' && document.visibilityState === 'visible' && !typing) store.pull();
  }, POLL_MS);
}

/** Unsaved work first, then whatever is still being played, then a blank one. */
async function openPage() {
  if (!store.current()) root.innerHTML = '<div class="grid-message"><div class="spinner"></div></div>';
  try {
    if (!store.current()) store.resumeUnsaved();
    past = await store.list();
    if (!store.current()) {
      const going = past.find((t) => t.phase !== 'done');
      if (going) await store.load(going.id);
      else await store.start();
    } else store.pull();
  } catch (error) {
    if (!store.current()) {
      root.innerHTML = `<div class="grid-message"><i class="ph ph-wifi-slash"></i><h3>Couldn't load tournaments</h3><p>${esc(error.message)}</p><button type="button" class="btn btn-secondary" data-act="retry">Try again</button></div>`;
      return;
    }
  }
  screen = 'open';
  render();
}

function change(next, { redraw = true } = {}) {
  store.change(next);
  if (redraw) render();
}

// ---- Drawing --------------------------------------------------------------------------------

function render() {
  if (screen === 'list') { root.innerHTML = listHtml(); return; }
  const t = data();
  if (!t) return;
  root.innerHTML = t.phase === 'setup' ? setupHtml(t) : playHtml(t);
  renderSaveState();
  tick();
  if (!ticker) ticker = setInterval(tick, 250);
}

function renderSaveState() {
  const el = root.querySelector('.tn-save');
  if (el) el.innerHTML = waiting ? '<i class="ph ph-cloud-slash"></i> Not saved yet, kept on this device' : '';
}

function listHtml() {
  const rows = past.map((t) => {
    const state = t.phase === 'done' ? (t.winner ? `Won by ${esc(t.winner)}` : 'Finished') : t.phase === 'setup' ? 'Not started' : `Round ${t.round} of ${t.rounds}`;
    const date = new Date(`${t.created_at.replace(' ', 'T')}Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    return `<li class="tn-past">
      <button type="button" class="tn-past-open" data-act="open" data-id="${t.id}"><strong>${esc(t.name || 'Tournament')}</strong><span>${date} · ${plural(t.players, 'player')} · ${state}</span></button>
      <button type="button" class="btn btn-ghost btn-sm" data-act="delete" data-id="${t.id}" aria-label="Delete ${esc(t.name || 'tournament')}"><i class="ph ph-trash"></i></button>
    </li>`;
  }).join('');
  return `<div class="page-header"><h2>Tournaments</h2><button type="button" class="btn btn-primary" data-act="new"><i class="ph ph-plus btn-icon"></i> New tournament</button></div>
    ${rows ? `<ul class="tn-past-list">${rows}</ul>` : '<div class="grid-message"><i class="ph ph-ranking"></i><h3>No tournaments yet</h3></div>'}`;
}

const header = (title) => `<div class="page-header"><h2>${title}</h2><span class="tn-save" role="status"></span>
  <button type="button" class="btn btn-ghost" data-act="list"><i class="ph ph-list btn-icon"></i> All tournaments</button></div>`;

function setupHtml(t) {
  const n = t.players.length;
  const auto = suggestedRounds(n);
  const seats = t.players.map((p, i) => `<li class="tn-seat" data-seat="${i}">
      <span class="tn-grip" draggable="true" title="Drag to another seat"><i class="ph ph-dots-six-vertical"></i></span>
      <span class="tn-seat-no">${i + 1}</span>
      <input type="text" class="tn-name" data-field="player" data-id="${p.id}" value="${esc(p.name)}" maxlength="40" aria-label="Player in seat ${i + 1}">
      <button type="button" class="tn-icon" data-act="up" data-i="${i}" ${i ? '' : 'disabled'} aria-label="Move ${esc(p.name)} up"><i class="ph ph-caret-up"></i></button>
      <button type="button" class="tn-icon" data-act="down" data-i="${i}" ${i < n - 1 ? '' : 'disabled'} aria-label="Move ${esc(p.name)} down"><i class="ph ph-caret-down"></i></button>
      <button type="button" class="tn-icon" data-act="remove" data-id="${p.id}" aria-label="Remove ${esc(p.name)}"><i class="ph ph-x"></i></button>
    </li>`).join('');
  const roundOptions = Array.from({ length: MAX_ROUNDS }, (_, i) => i + 1).map((r) => `<option value="${r}" ${t.rounds === r ? 'selected' : ''}>${r}</option>`).join('');
  return `${header('New tournament')}
    <div class="tn-setup">
      <section>
        <h3>Players <span class="muted">${n || ''}</span></h3>
        <form class="tn-add" data-form="add">
          <input type="text" name="names" placeholder="Add a player, or several with commas" autocomplete="off" enterkeyhint="done" aria-label="Players to add">
          <button type="submit" class="btn btn-secondary">Add</button>
        </form>
        ${n ? `<ol class="tn-seats">${seats}</ol>
          <button type="button" class="btn btn-ghost btn-sm" data-act="shuffle" ${n < 2 ? 'disabled' : ''}><i class="ph ph-shuffle"></i> Shuffle seats</button>`
    : '<p class="muted">Add at least two. The order is the seating order for the draft.</p>'}
      </section>
      <section class="tn-options">
        <h3>Settings</h3>
        <label><span>Name</span><input type="text" data-field="name" value="${esc(t.name)}" maxlength="80" placeholder="Friday draft"></label>
        <label><span>Rounds</span><select data-field="rounds"><option value="">${auto} (suggested)</option>${roundOptions}</select></label>
        <label><span>Minutes per round</span><input type="number" data-field="timerMinutes" min="1" max="600" value="${t.timerMinutes}" inputmode="numeric"></label>
        <label><span>Highlight a top cut</span><select data-field="topCut">${TOP_CUTS.map((c) => `<option value="${c}" ${t.topCut === c ? 'selected' : ''}>${c ? `Top ${c}` : 'None'}</option>`).join('')}</select></label>
        <label class="tn-check"><input type="checkbox" data-field="acrossTable" ${pairsAcross(t) ? 'checked' : ''}><span>Pair round 1 across the table<small>So nobody opens against who they passed to. Off: random.</small></span></label>
        <button type="button" class="btn btn-primary tn-start" data-act="start" ${n < 2 ? 'disabled' : ''}>Start round 1</button>
      </section>
    </div>`;
}

function playHtml(t) {
  const p = progress(t);
  const done = t.phase === 'done';
  const panel = tab === 'standings' ? standingsHtml(t) : tab === 'seating' ? seatingHtml(t) : roundHtml(t, p);
  return `${header(esc(t.name || 'Tournament'))}
    <div class="tn-bar">
      <strong>${done ? 'Finished' : `Round ${p.current} / ${p.total}`}</strong>
      ${done ? '' : `<div class="tn-clock">
        <span class="tn-time" role="timer"></span>
        <button type="button" class="tn-icon" data-act="clock" aria-label="Start or pause the clock"><i class="ph ph-play"></i></button>
        <button type="button" class="tn-icon tn-min" data-act="less" aria-label="One minute less">−1</button>
        <button type="button" class="tn-icon tn-min" data-act="more" aria-label="One minute more">+1</button>
        <button type="button" class="tn-icon" data-act="clock-reset" aria-label="Reset the clock"><i class="ph ph-arrow-counter-clockwise"></i></button>
      </div>`}
    </div>
    <div class="tn-tabs" role="tablist">${TABS.map(([id, label, icon]) => `<button type="button" role="tab" data-act="tab" data-tab="${id}" aria-selected="${tab === id}" class="${tab === id ? 'active' : ''}"><i class="ph ${icon}"></i> ${label}</button>`).join('')}</div>
    <div role="tabpanel">${panel}</div>`;
}

function roundHtml(t, p) {
  const round = Math.min(shownRound ?? p.current, p.current);
  const names = new Map(t.players.map((x) => [x.id, x.name]));
  const records = new Map(table(t).map((r) => [r.id, `${r.wins}-${r.losses}-${r.draws}`]));
  const done = t.phase === 'done';
  const same = (m, s) => m.reported && m.wins_a === s[0] && m.wins_b === s[1] && m.draws === s[2];
  const side = (m, id, won) => `<div class="tn-side ${won ? 'won' : ''}"><strong>${esc(names.get(id))}</strong><span>${records.get(id)}</span></div>`;
  const cards = t.matches.filter((m) => m.round === round).map((m) => {
    if (m.seat_b == null) return `<li class="tn-match bye">${side(m, m.seat_a, false)}<span class="tn-bye">Bye</span></li>`;
    const button = (s, label) => `<button type="button" class="${same(m, s) ? 'active' : ''}" data-act="result" data-a="${m.seat_a}" data-score="${s.join(',')}" aria-pressed="${same(m, s)}" ${done ? 'disabled' : ''}>${label}</button>`;
    return `<li class="tn-match ${m.reported ? 'in' : ''}">
      <span class="tn-table">Table ${m.table}</span>
      <div class="tn-players">${side(m, m.seat_a, m.reported && m.wins_a > m.wins_b)}<span class="tn-vs">vs</span>${side(m, m.seat_b, m.reported && m.wins_b > m.wins_a)}</div>
      <div class="tn-results" role="group" aria-label="Result, ${esc(names.get(m.seat_a))} first">${RESULTS.map((s) => button(s, `${s[0]}-${s[1]}`)).join('')}</div>
      <div class="tn-results short" role="group" aria-label="Unfinished match">${SHORT_RESULTS.map((s) => button(s, s[2] ? 'Draw' : `${s[0]}-${s[1]}`)).join('')}</div>
    </li>`;
  }).join('');
  const steps = p.current > 1 ? `<div class="tn-steps">
      <button type="button" class="tn-icon" data-act="round" data-round="${round - 1}" ${round > 1 ? '' : 'disabled'} aria-label="Previous round"><i class="ph ph-caret-left"></i></button>
      <span>Round ${round}</span>
      <button type="button" class="tn-icon" data-act="round" data-round="${round + 1}" ${round < p.current ? '' : 'disabled'} aria-label="Next round"><i class="ph ph-caret-right"></i></button>
      ${round < p.current && !done ? '<small class="muted">Corrections change the standings, not pairings already made.</small>' : ''}
    </div>` : '';
  return `${steps}<ul class="tn-matches">${cards}</ul>${round === p.current ? roundActions(t, p) : ''}`;
}

function roundActions(t, p) {
  if (t.phase === 'done') {
    return `<div class="tn-actions"><button type="button" class="btn btn-primary" data-act="again">New tournament, same players</button>
      <button type="button" class="btn btn-ghost" data-act="reopen">Reopen to correct a result</button></div>`;
  }
  const fresh = !t.matches.some((m) => m.round === p.current && m.seat_b != null && m.reported);
  const last = p.current >= p.total;
  const main = last
    ? `<button type="button" class="btn btn-primary" data-act="finish" ${p.canFinish ? '' : 'disabled'}>Finish tournament</button>
       <button type="button" class="btn btn-ghost" data-act="extra" ${p.canFinish && p.current < MAX_ROUNDS ? '' : 'disabled'}>Play another round</button>`
    : `<button type="button" class="btn btn-primary" data-act="next" ${p.canPair ? '' : 'disabled'}>Pair round ${p.current + 1}</button>
       ${p.canFinish ? '<button type="button" class="btn btn-ghost" data-act="finish">Finish early</button>' : ''}`;
  return `<div class="tn-actions">${main}
    ${fresh ? `<button type="button" class="btn btn-ghost" data-act="undo">${p.current === 1 ? 'Back to setup' : 'Undo these pairings'}</button>` : ''}
    ${p.open ? `<span class="muted">${plural(p.open, 'result')} to come</span>` : ''}</div>`;
}

function standingsHtml(t) {
  const rows = table(t).map((r) => `<tr class="${t.topCut && r.rank <= t.topCut ? 'cut' : ''} ${t.topCut === r.rank ? 'cut-line' : ''} ${r.dropped ? 'dropped' : ''}">
      <td class="num">${r.rank}</td><th scope="row">${esc(r.player)}${r.dropped ? ' <span class="muted">dropped</span>' : ''}</th>
      <td class="num"><strong>${r.points}</strong></td><td class="num">${r.wins}-${r.losses}-${r.draws}</td>
      <td class="num">${pct(r.oppMatchWinPct)}</td><td class="num">${pct(r.gameWinPct)}</td><td class="num">${pct(r.oppGameWinPct)}</td>
      <td>${t.phase === 'done' ? '' : `<button type="button" class="btn btn-ghost btn-sm" data-act="drop" data-id="${r.id}">${r.dropped ? 'Return' : 'Drop'}</button>`}</td></tr>`).join('');
  return `<div class="tn-scroll"><table class="tn-standings">
      <thead><tr><th class="num">#</th><th>Player</th><th class="num" title="Match points: 3 for a win, 1 for a draw">MP</th><th class="num" title="Wins, losses, draws">Record</th>
      <th class="num" title="Opponents' match-win percentage">OMW%</th><th class="num" title="Game-win percentage">GW%</th><th class="num" title="Opponents' game-win percentage">OGW%</th><th></th></tr></thead>
      <tbody>${rows}</tbody></table></div>
    <p class="an-note">Ties break on OMW%, then GW%, then OGW%. A dropped player isn't paired again; their results still count for everyone they played.</p>`;
}

/** Each pod as a table seen from above, with lines between round one opponents. */
function seatingHtml(t) {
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
      return `<g class="${p.id === bye ? 'bye' : ''}"><title>Seat ${no}: ${esc(p.name)}${p.id === bye ? ', bye in round 1' : ''}</title>
        <circle cx="${x}" cy="${y}" r="15"/><text class="no" x="${x}" y="${y + 4.5}">${no}</text>
        <text x="${x}" y="${y < 150 ? y - 22 : y + 31}">${esc(label)}${p.id === bye ? ' (bye)' : ''}</text></g>`;
    }).join('');
    return `<figure>${pods.length > 1 ? `<figcaption>Pod ${i + 1}</figcaption>` : ''}
      <svg viewBox="0 0 400 300" role="img" aria-label="Seats in order: ${esc(pod.map((p) => p.name).join(', '))}"><ellipse cx="200" cy="150" rx="128" ry="92"/>${lines}${seats}</svg></figure>`;
  }).join('');
  return `<div class="tn-pods">${drawn}</div><p class="an-note">Lines join round 1 opponents. Seat 1 is at the top, then clockwise.</p>`;
}

// ---- Clock ----------------------------------------------------------------------------------

/** Runs while a tournament is open, on other pages too, so the call for time isn't missed. */
function tick() {
  const t = data();
  if (!t || t.phase !== 'playing') { lastLeft = null; return; }
  const left = timeLeft(t);
  const running = t.timer.endsAt != null;
  if (running && lastLeft != null) {
    if (lastLeft > 0 && left <= 0) alarm('Time! Finish the current turn.', 3);
    else if (lastLeft > WARN_MS && left <= WARN_MS) alarm('5 minutes left in the round', 1);
  }
  lastLeft = running ? left : null;
  const el = root.querySelector('.tn-time');
  if (!el) return;
  const secs = Math.abs(left > 0 ? Math.ceil(left / 1000) : Math.floor(left / 1000));
  const h = Math.floor(secs / 3600);
  const mm = String(Math.floor((secs % 3600) / 60)).padStart(2, '0');
  el.textContent = `${left < 0 && secs ? '+' : ''}${h ? `${h}:` : ''}${mm}:${String(secs % 60).padStart(2, '0')}`;
  el.classList.toggle('low', left <= WARN_MS && left > 0);
  el.classList.toggle('over', left <= 0);
  const icon = root.querySelector('[data-act="clock"] i');
  if (icon) icon.className = `ph ${running ? 'ph-pause' : 'ph-play'}`;
}

let audio = null;
/** Browsers only allow sound after a tap, so any tap here gets it ready. */
function readyAudio() {
  try {
    audio ||= new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
  } catch {
    // No sound; the toast and the clock's color still say it
  }
}
function alarm(message, times) {
  showToast(message, 'warning', 5000);
  navigator.vibrate?.(Array(times).fill([300, 150]).flat());
  if (!audio) return;
  for (let i = 0; i < times * 2; i++) {
    const at = audio.currentTime + i * 0.35;
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.frequency.value = i % 2 ? 660 : 880;
    gain.gain.setValueAtTime(0.25, at);
    gain.gain.exponentialRampToValueAtTime(0.001, at + 0.3);
    osc.connect(gain).connect(audio.destination);
    osc.start(at);
    osc.stop(at + 0.3);
  }
}

// ---- Input ----------------------------------------------------------------------------------

function movePlayer(from, to) {
  const players = [...data().players];
  if (from === to || !players[from] || to < 0 || to >= players.length) return;
  players.splice(to, 0, ...players.splice(from, 1));
  change({ ...data(), players });
}

function onSubmit(e) {
  if (e.target.dataset.form !== 'add') return;
  e.preventDefault();
  const t = data();
  const players = [...t.players];
  const taken = new Set(players.map((p) => p.name.toLowerCase()));
  const skipped = [];
  for (const raw of e.target.elements.names.value.split(/[,;\n]/)) {
    const name = raw.replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!name) continue;
    if (taken.has(name.toLowerCase()) || players.length >= MAX_PLAYERS) { skipped.push(name); continue; }
    taken.add(name.toLowerCase());
    players.push({ id: players.reduce((m, p) => Math.max(m, p.id), 0) + 1, name, dropped: false });
  }
  if (skipped.length) showToast(players.length >= MAX_PLAYERS ? `${MAX_PLAYERS} players is the limit` : `Already playing: ${skipped.join(', ')}`, 'info');
  if (players.length > t.players.length) change({ ...t, players });
  root.querySelector('.tn-add input').focus();
}

function onChange(e) {
  const { field, id } = e.target.dataset;
  const t = data();
  if (!field || !t) return;
  // Drawn again only when something else on the page depends on it: a redraw between leaving a
  // field and the click that left it would swallow the click
  const value = e.target.value.trim();
  if (field === 'player') {
    const old = t.players.find((p) => p.id === Number(id));
    if (!value || t.players.some((p) => p !== old && p.name.toLowerCase() === value.toLowerCase())) {
      e.target.value = old.name;
      if (value) showToast(`Already playing: ${value}`, 'info');
      return;
    }
    change({ ...t, players: t.players.map((p) => (p === old ? { ...p, name: value } : p)) }, { redraw: false });
  } else if (field === 'name') change({ ...t, name: value }, { redraw: false });
  else if (field === 'timerMinutes') {
    const minutes = Math.min(600, Math.max(1, Math.round(Number(value)) || 50));
    e.target.value = minutes;
    change({ ...t, timerMinutes: minutes }, { redraw: false });
  } else if (field === 'acrossTable') change({ ...t, acrossTable: e.target.checked }, { redraw: false });
  else if (field === 'rounds') change({ ...t, rounds: value ? Number(value) : null }, { redraw: false });
  else if (field === 'topCut') change({ ...t, topCut: Number(value) }, { redraw: false });
}

async function onClick(e) {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  readyAudio();
  const { act } = btn.dataset;
  const t = data();
  const id = Number(btn.dataset.id);
  const clock = (next) => { lastLeft = null; change(next); };
  try {
    switch (act) {
      case 'retry': openPage(); break;
      case 'list':
        await store.save();
        past = await store.list();
        screen = 'list';
        render();
        break;
      case 'open': await store.load(id); show('open'); break;
      case 'new': await store.start(); show('open'); break;
      case 'delete': {
        const row = past.find((x) => x.id === id);
        if (!(await confirmDialog({ title: `Delete ${row.name || 'this tournament'}?`, message: 'Its results and standings go with it.', confirmText: 'Delete', danger: true }))) return;
        await store.remove(id);
        past = past.filter((x) => x.id !== id);
        render();
        break;
      }
      case 'up': case 'down': {
        const i = Number(btn.dataset.i);
        movePlayer(i, act === 'up' ? i - 1 : i + 1);
        break;
      }
      case 'remove': change({ ...t, players: t.players.filter((p) => p.id !== id) }); break;
      case 'shuffle': change({ ...t, players: shuffled(t.players) }); break;
      case 'start': case 'next': shownRound = null; tab = 'round'; clock(startRound(t)); break;
      case 'extra': shownRound = null; clock(startRound({ ...t, rounds: roundsOf(t) + 1 })); break;
      case 'undo': shownRound = null; clock(undoRound(t)); break;
      case 'finish': tab = 'standings'; clock({ ...t, phase: 'done', timer: { endsAt: null, leftMs: null } }); break;
      case 'reopen': change({ ...t, phase: 'playing' }); break;
      case 'again': await store.start({ name: t.name, players: t.players.map((p) => p.name) }); change(data()); show('open'); break;
      case 'tab': tab = btn.dataset.tab; render(); break;
      case 'round': shownRound = Number(btn.dataset.round); render(); break;
      case 'result': {
        const round = Math.min(shownRound ?? Infinity, progress(t).current);
        const score = btn.getAttribute('aria-pressed') === 'true' ? null : btn.dataset.score.split(',').map(Number);
        change(setResult(t, round, Number(btn.dataset.a), score));
        break;
      }
      case 'drop': change({ ...t, players: t.players.map((p) => (p.id === id ? { ...p, dropped: !p.dropped } : p)) }); break;
      case 'clock': clock(t.timer.endsAt != null ? pauseTimer(t) : startTimer(t)); break;
      case 'clock-reset': clock(resetTimer(t)); break;
      case 'less': clock(adjustTimer(t, -60000)); break;
      case 'more': clock(adjustTimer(t, 60000)); break;
      default:
    }
  } catch (error) {
    showToast(error.message, 'error');
  }
}

function show(next) {
  screen = next;
  tab = data()?.phase === 'done' ? 'standings' : 'round';
  shownRound = null;
  lastLeft = null;
  render();
}
