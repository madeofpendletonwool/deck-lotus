/**
 * The Tournament page (/tournament): a Swiss event for any draft, prerelease or casual night.
 * Setup, then three tabs: this round's matches, standings, and who sits where. The rules are in
 * shared/tournament.js; saving is in services/tournamentStore.js. The public page that players open is
 * its own small app in client/src/live.js, and the link to it is in tournamentShare.js.
 */
import { esc } from '../utils/escape.js';
import * as store from '../services/tournamentStore.js';
import { confirmDialog, showToast } from '../utils/ui.js';
import {
  MAX_PLAYERS, MAX_ROUNDS, RESULTS, SHORT_RESULTS, TOP_CUTS, pairsAcross, progress, sameScore, scoreOf, shuffled,
  suggestedRounds, table, timeLeft,
} from '../../../shared/tournament.js';
import { WARN_MS, idleDrawing, redraw, seatingHtml, showClock, standingsHtml } from './tournamentViews.js';
import { openShare } from './tournamentShare.js';
import '../styles/tournament.css';

const POLL_MS = 5000;
const TABS = [['round', 'Round', 'ph-sword'], ['standings', 'Standings', 'ph-ranking'], ['seating', 'Seating', 'ph-users-three']];

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const scoreText = (s) => (s[0] === s[1] ? `draw ${s[0]}-${s[1]}` : `${s[0]}-${s[1]}`);

let root = null;
let screen = 'open'; // 'open' | 'list'
let tab = 'round';
let shownRound = null; // null: the current one
let past = [];
let stale = false; // something changed while a field was being typed in
let whenIdle = null;
let ticker = null;
let lastLeft = null; // the clock at the previous tick, to notice it passing 5:00 and 0:00
let dragFrom = null;

const visible = () => !root.classList.contains('hidden');
const data = () => store.current()?.data;
const typing = () => root.contains(document.activeElement) && document.activeElement.matches('input, select');

export function setupTournament() {
  root = document.getElementById('tournament-page');
  whenIdle = idleDrawing(root);
  root.addEventListener('click', onClick);
  root.addEventListener('focusout', () => setTimeout(() => { if (stale && !typing()) whenIdle(render); }, 0));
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
  store.subscribe((reason, text) => {
    if (reason === 'hint') { showToast(text, 'info', 5000); return; }
    if (reason === 'gone') {
      showToast('This tournament was deleted', 'info');
      if (visible()) openPage();
      return;
    }
    if (reason === 'remote') lastLeft = null;
    if (!visible() || screen !== 'open') return;
    if (reason === 'saved' || reason === 'waiting') renderSaveState();
    else if (typing()) stale = true;
    else whenIdle(render);
  });
  const pull = () => { if (visible() && screen === 'open' && document.visibilityState === 'visible' && !typing()) store.pull(); };
  setInterval(pull, POLL_MS);
  document.addEventListener('visibilitychange', pull);
}

/** Unsaved work first, then whatever is still being played, then a blank one. */
async function openPage() {
  if (!store.current()) root.innerHTML = '<div class="grid-message"><div class="spinner"></div></div>';
  try {
    store.resumeUnsaved();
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

/** Change the tournament, and draw it again. */
function apply(op) {
  store.act(op);
  render();
}

// ---- Drawing --------------------------------------------------------------------------------

function render() {
  stale = false;
  if (screen === 'list') { root.innerHTML = listHtml(); return; }
  const t = data();
  if (!t) return;
  redraw(root, t.phase === 'setup' ? setupHtml(t) : playHtml(t));
  renderSaveState();
  tick();
  if (!ticker) ticker = setInterval(tick, 250);
}

function renderSaveState() {
  const el = root.querySelector('.tn-save');
  if (el) el.innerHTML = store.isWaiting() ? '<i class="ph ph-cloud-slash"></i> Not saved yet, kept on this device' : '';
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

const header = (title) => `<div class="page-header tn-header"><h2>${title}</h2><span class="tn-save" role="status"></span>
  <div class="tn-header-actions">
    <button type="button" class="btn ${store.current().shared ? 'btn-secondary' : 'btn-ghost'}" data-act="share"><i class="ph ph-qr-code btn-icon"></i> Share${store.current().shared ? '<span class="tn-on">on</span>' : ''}</button>
    <button type="button" class="btn btn-ghost" data-act="list"><i class="ph ph-list btn-icon"></i> All tournaments</button>
  </div></div>${problemsHtml()}`;

/** Changes the server turned down, because someone else got there first. Stays until it's been read. */
function problemsHtml() {
  const { problems } = store.current();
  return problems.length ? `<div class="tn-notice" role="alert"><strong>${problems.length === 1 ? "A change wasn't saved" : "Some changes weren't saved"}</strong>
    <ul>${problems.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>
    <button type="button" class="btn btn-secondary btn-sm" data-act="dismiss">OK, got it</button></div>` : '';
}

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
  return `${header(esc(t.name || 'New tournament'))}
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
  const panel = tab === 'standings' ? standingsHtml(t, { action: done ? null : dropButton }) : tab === 'seating' ? seatingHtml(t) : roundHtml(t, p);
  return `${header(esc(t.name || 'Tournament'))}
    <div class="tn-bar">
      <strong>${done ? 'Finished' : `Round ${p.current} / ${p.total}`}</strong>
      ${done ? '' : `<div class="tn-clock">
        <span class="tn-time" role="timer"></span>
        <button type="button" class="btn btn-secondary btn-sm" data-act="clock">${t.timer.endsAt != null ? 'Pause' : 'Start'}</button>
        <button type="button" class="tn-icon tn-min" data-act="less" aria-label="One minute less">−1</button>
        <button type="button" class="tn-icon tn-min" data-act="more" aria-label="One minute more">+1</button>
        <button type="button" class="tn-icon" data-act="clock-reset" aria-label="Reset the clock">Reset</button>
      </div>`}
    </div>
    <div class="tn-tabs" role="tablist">${TABS.map(([id, label, icon]) => `<button type="button" role="tab" data-act="tab" data-tab="${id}" aria-selected="${tab === id}" class="${tab === id ? 'active' : ''}"><i class="ph ${icon}"></i> ${label}</button>`).join('')}</div>
    <div role="tabpanel">${panel}</div>`;
}

const dropButton = (r) => `<button type="button" class="btn btn-ghost btn-sm" data-act="drop" data-id="${r.id}">${r.dropped ? 'Return' : 'Drop'}</button>`;

function roundHtml(t, p) {
  const round = Math.min(shownRound ?? p.current, p.current);
  const names = new Map(t.players.map((x) => [x.id, x.name]));
  const records = new Map(table(t).map((r) => [r.id, `${r.wins}-${r.losses}-${r.draws}`]));
  const done = t.phase === 'done';
  const same = (m, s) => !m.other && sameScore(scoreOf(m), s);
  const first = (id) => esc(names.get(id));
  const from = (m, by) => (by === 'a' ? first(m.seat_a) : by === 'b' ? first(m.seat_b) : by === 'both' ? 'Both players' : 'The organizer');
  const side = (m, id, won) => `<div class="tn-side ${won ? 'won' : ''}"><strong>${esc(names.get(id))}</strong><span>${records.get(id)}</span></div>`;
  const cards = t.matches.filter((m) => m.round === round).map((m) => {
    if (m.seat_b == null) return `<li class="tn-match bye">${side(m, m.seat_a, false)}<span class="tn-bye">Bye</span></li>`;
    const button = (s, label) => `<button type="button" class="${same(m, s) ? 'active' : ''}" data-act="result" data-a="${m.seat_a}" data-b="${m.seat_b}" data-score="${s.join(',')}" aria-pressed="${same(m, s)}" ${done ? 'disabled' : ''}>${label}</button>`;
    const claim = (score, by) => `<button type="button" class="btn btn-secondary btn-sm" data-act="result" data-a="${m.seat_a}" data-b="${m.seat_b}" data-score="${score.join(',')}" ${done ? 'disabled' : ''}>${from(m, by)}${by === 'both' ? ' say' : ' says'} ${scoreText(score)}</button>`;
    return `<li class="tn-match ${m.other ? 'disputed' : m.reported ? 'in' : ''}">
      <span class="tn-table">Table ${m.table}${!m.other && ['a', 'b', 'both'].includes(m.by) ? ` · ${m.by === 'both' ? 'both players agree' : `reported by ${from(m, m.by)}`}` : ''}</span>
      <div class="tn-players">${side(m, m.seat_a, m.reported && m.wins_a > m.wins_b)}<span class="tn-vs">vs</span>${side(m, m.seat_b, m.reported && m.wins_b > m.wins_a)}</div>
      ${m.other ? `<div class="tn-claims"><strong>The scores don't match. Which is right?</strong>${claim(scoreOf(m), m.by)}${claim(m.other.score, m.other.by)}</div>` : ''}
      <div class="tn-results" role="group" aria-label="Result, ${esc(names.get(m.seat_a))} first">${RESULTS.map((s) => button(s, `${s[0]}-${s[1]}`)).join('')}</div>
      <div class="tn-results short" role="group" aria-label="Unfinished match">${SHORT_RESULTS.map((s) => button(s, s[2] ? 'Draw' : `${s[0]}-${s[1]}`)).join('')}</div>
    </li>`;
  }).join('');
  const look = p.unsettled.filter((r) => r !== round).map((r) => `<button type="button" class="btn btn-secondary btn-sm" data-act="round" data-round="${r}">Settle round ${r}</button>`).join('');
  const steps = p.current > 1 ? `<div class="tn-steps">
      <button type="button" class="tn-icon" data-act="round" data-round="${round - 1}" ${round > 1 ? '' : 'disabled'} aria-label="Previous round"><i class="ph ph-caret-left"></i></button>
      <span>Round ${round}</span>
      <button type="button" class="tn-icon" data-act="round" data-round="${round + 1}" ${round < p.current ? '' : 'disabled'} aria-label="Next round"><i class="ph ph-caret-right"></i></button>
      ${round < p.current && !done ? '<small class="muted">Corrections change the standings, not pairings already made.</small>' : ''}
    </div>` : '';
  return `${look && !done ? `<div class="tn-notice"><strong>An earlier match needs a result</strong>${look}</div>` : ''}${steps}<ul class="tn-matches">${cards}</ul>${round === p.current ? roundActions(t, p) : ''}`;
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
    ${p.open ? `<span class="muted">${plural(p.open, 'result')} to come</span>` : ''}
    ${p.disputed ? `<span class="tn-warn">${plural(p.disputed, 'match', 'matches')} to settle</span>` : ''}</div>`;
}

// ---- Clock ----------------------------------------------------------------------------------

/** Runs while a tournament is open, on other pages too, so the call for time isn't missed. */
function tick() {
  const t = data();
  if (!t || t.phase !== 'playing') { lastLeft = null; return; }
  const left = timeLeft(t, store.now());
  const running = t.timer.endsAt != null;
  if (running && lastLeft != null) {
    if (lastLeft > 0 && left <= 0) alarm('Time! Finish the current turn.', 3);
    else if (lastLeft > WARN_MS && left <= WARN_MS) alarm('5 minutes left in the round', 1);
  }
  lastLeft = running ? left : null;
  const el = root.querySelector('.tn-time');
  if (el) showClock(el, t, store.now());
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

const order = (players) => apply({ type: 'order', players: players.map((p) => p.id) });

function movePlayer(from, to) {
  const players = [...data().players];
  if (from === to || !players[from] || to < 0 || to >= players.length) return;
  players.splice(to, 0, ...players.splice(from, 1));
  order(players);
}

function onSubmit(e) {
  if (e.target.dataset.form !== 'add') return;
  e.preventDefault();
  const t = data();
  const players = [];
  const full = () => t.players.length + players.length >= MAX_PLAYERS;
  const taken = new Set(t.players.map((p) => p.name.toLowerCase()));
  const skipped = [];
  for (const raw of e.target.elements.names.value.split(/[,;\n]/)) {
    const name = raw.replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!name) continue;
    if (taken.has(name.toLowerCase()) || full()) { skipped.push(name); continue; }
    taken.add(name.toLowerCase());
    // Not simply the next number: somebody else may be adding players too
    players.push({ id: 1000 + Math.floor(Math.random() * 1e9), name });
  }
  if (skipped.length) showToast(full() ? `${MAX_PLAYERS} players is the limit` : `Already playing: ${skipped.join(', ')}`, 'info');
  if (players.length) apply({ type: 'add', players });
  root.querySelector('.tn-add input').focus();
}

function onChange(e) {
  const { field, id } = e.target.dataset;
  const t = data();
  if (!field || !t) return;
  // Drawn again only when something else on the page depends on it: a redraw between leaving a
  // field and the click that left it would swallow the click
  const value = e.target.value.trim();
  const set = (settings) => store.act({ type: 'settings', ...settings });
  if (field === 'player') {
    const old = t.players.find((p) => p.id === Number(id));
    if (!value || t.players.some((p) => p !== old && p.name.toLowerCase() === value.toLowerCase())) {
      e.target.value = old.name;
      if (value) showToast(`Already playing: ${value}`, 'info');
      return;
    }
    store.act({ type: 'rename', player: old.id, name: value });
  } else if (field === 'name') set({ name: value });
  else if (field === 'timerMinutes') {
    const minutes = Math.min(600, Math.max(1, Math.round(Number(value)) || 50));
    e.target.value = minutes;
    set({ timerMinutes: minutes });
  } else if (field === 'acrossTable') set({ acrossTable: e.target.checked });
  else if (field === 'rounds') set({ rounds: value ? Number(value) : null });
  else if (field === 'topCut') set({ topCut: Number(value) });
}

async function onClick(e) {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  readyAudio();
  const { act } = btn.dataset;
  const t = data();
  const id = Number(btn.dataset.id);
  const { current } = t ? progress(t) : {};
  const clock = (action, ms) => { lastLeft = null; apply({ type: 'clock', round: current, action, ms }); };
  const newRound = (op) => { lastLeft = null; apply(op); shownRound = null; render(); };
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
      case 'remove': apply({ type: 'remove', player: id }); break;
      case 'shuffle': order(shuffled(t.players)); break;
      case 'start': case 'next': tab = 'round'; newRound({ type: 'round', round: current + 1 }); break;
      case 'extra': newRound({ type: 'round', round: current + 1, extra: true }); break;
      case 'undo': newRound({ type: 'undo', round: current }); break;
      case 'finish': apply({ type: 'finish', round: current }); tab = 'standings'; render(); break;
      case 'reopen': apply({ type: 'reopen' }); break;
      case 'share': await openShare({ onChange: () => { if (visible() && screen === 'open') whenIdle(render); } }); break;
      case 'dismiss': store.dismissProblems(); render(); break;
      case 'again': await store.start({ name: t.name, players: t.players.map((p) => p.name), create: true }); show('open'); break;
      case 'tab': tab = btn.dataset.tab; render(); break;
      case 'round': shownRound = Number(btn.dataset.round); render(); break;
      case 'result': {
        const round = Math.min(shownRound ?? Infinity, current);
        const [a, b] = [Number(btn.dataset.a), Number(btn.dataset.b)];
        const m = t.matches.find((x) => x.round === round && x.seat_a === a);
        const score = btn.getAttribute('aria-pressed') === 'true' ? null : btn.dataset.score.split(',').map(Number);
        apply({ type: 'result', round, a, b, score, was: scoreOf(m), saw: m.other?.score ?? null });
        break;
      }
      case 'drop': apply({ type: 'drop', player: id, dropped: !t.players.find((p) => p.id === id).dropped }); break;
      case 'clock': clock(t.timer.endsAt != null ? 'pause' : 'start'); break;
      case 'clock-reset': clock('reset'); break;
      case 'less': clock('adjust', -60000); break;
      case 'more': clock('adjust', 60000); break;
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
