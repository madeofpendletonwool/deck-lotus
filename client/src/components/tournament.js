/**
 * The Tournament page (/tournament): Swiss rounds, a playoff after them, single elimination or a team
 * draft (tournamentTeams.js), for any draft, prerelease or casual night. Setup, then three tabs: this round's matches (with the bracket, once
 * there is one), standings, and who sits where. The rules are in shared/tournament.js; saving is in
 * services/tournamentStore.js. The public page that players open is
 * its own small app in client/src/live.js, and the link to it is in tournamentShare.js.
 *
 * The owner, co-organizers and judges all use this page: `store.can(<operation>)` says what to show.
 * /tournament/matches is this account's own match history (tournamentMatches.js), and /tournament/event/:id an
 * event (tournamentEvent.js), whose drafts are drawn here like any other tournament, and whose cube votes
 * are in cubeVote.js.
 */
import { esc } from '../utils/escape.js';
import * as store from '../services/tournamentStore.js';
import * as events from '../services/eventStore.js';
import { confirmDialog, showToast } from '../utils/ui.js';
import {
  MAX_ROUNDS, POD_SIZES, TOP_CUTS, hasClock, inBracket, pairsAcross, placesOf, podsOf, progress, roundName, scoreOf, shuffled, suggestedRounds, table, timeLeft, untimedOf, winnerOf,
} from '../../../shared/tournament.js';
import { holderOf, isDefaultName, isTeam, teamProblem } from '../../../shared/teams.js';
import {
  WARN_MS, bracketHtml, championHtml, idleDrawing, placesHtml, redraw, seatingHtml, showClock, standingsHtml,
} from './tournamentViews.js';
import { closeDialogs, openLatePlayer, openPlayoff, readNames, refreshDialog } from './tournamentDialogs.js';
import { forgetMatches, loadMatches, matchesHtml, pickDeck, searchMatches } from './tournamentMatches.js';
import { bracketTitle, matchHtml } from './tournamentMatch.js';
import { ROLE_NAMES, openActivity, openPeople } from './tournamentPeople.js';
import { openShare } from './tournamentShare.js';
import { arrange, bringBack, openLeaving, openMove, playerAction, podsHtml, teamListHtml, teamSetupHtml, toTeam } from './tournamentTeams.js';
import { pods, teamStandingsHtml } from './teamViews.js';
import {
  eventBarHtml, eventHtml, eventOfDraft, mayStart, notHere, onEventClick, onEventSubmit, openTab, pickHtml, placeHtml, shareEvent, timeText,
} from './tournamentEvent.js';
import { openCube, openDraft } from './eventDialogs.js';
import { onVoteClick, onVoteSubmit, voteById, voteHtml } from './cubeVote.js';
import '../styles/tournament.css';

const POLL_MS = 5000;
const INVITATIONS_MS = 20000;
const MATCHES = '/tournament/matches';
/** [id, label, icon] */
const tabsOf = (t) => [
  ['round', isTeam(t) ? 'Matches' : !t.playoff ? 'Round' : t.format === 'single' ? 'Bracket' : 'Playoff', 'ph-sword'],
  t.format === 'single' ? ['standings', 'Players', 'ph-users'] : ['standings', 'Standings', 'ph-ranking'],
  ['seating', 'Seating', 'ph-users-three'],
];

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

let root = null;
let screen = 'open'; // 'open' | 'list' | 'matches' | 'event'
let draftView = false; // in setup: show pod seating before starting round 1
let voteId = null; // on an event's screen: the cube vote that is open instead
let tab = 'round';
let shownRound = null; // null: the current one
const podRounds = new Map(); // the same for each pod of a team draft: its index -> a round
let past = [];
let myEvents = [];
let asked = []; // invitations waiting for an answer
let askedAt = 0;
let stale = false; // something changed while a field was being typed in
let whenIdle = null;
let ticker = null;
let lefts = new Map(); // each clock at the previous tick, to notice it passing 5:00 and 0:00: a tournament's id -> ms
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
  root.addEventListener('input', (e) => { if (e.target.matches('.mt-search')) searchMatches(e.target); });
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
  // The More menu: in sight when it opens, and closed by a tap anywhere else
  root.addEventListener('toggle', (e) => { if (e.target.open) e.target.querySelector('.tn-more-items')?.scrollIntoView({ block: 'nearest' }); }, true);
  document.addEventListener('click', (e) => {
    for (const menu of root.querySelectorAll('.tn-more[open]')) if (!menu.querySelector('summary').contains(e.target)) menu.open = false;
  });
  window.addEventListener('page:tournament', openPage);
  window.addEventListener('online', () => store.flush());
  store.subscribe((reason, text) => {
    if (reason === 'hint') { showToast(text, 'info', 5000); return; }
    if (reason === 'aside') { // a draft that isn't open was sent, or couldn't be
      if (visible() && (screen === 'event' || store.losses().length)) whenIdle(render);
      return;
    }
    if (reason === 'gone') {
      closeDialogs();
      if (store.losses().length) showList();
      else {
        showToast('This tournament was deleted', 'info');
        if (visible()) openPage();
      }
      return;
    }
    if (reason === 'role') {
      closeDialogs();
      showToast(`You're ${store.role() === 'co' ? 'a co-organizer' : 'a judge'} here now`, 'info', 5000);
      return;
    }
    if (reason === 'remote') lefts.clear();
    if (reason === 'remote') refreshDialog();
    if (!visible()) return;
    if (screen !== 'open') {
      if (store.losses().length) whenIdle(render);
      return;
    }
    if (reason === 'saved' || reason === 'waiting') renderSaveState();
    else if (typing()) stale = true;
    else whenIdle(render);
  });
  const pull = () => {
    if (!visible() || document.visibilityState !== 'visible' || typing()) return;
    if (screen === 'open') store.pull();
    if (events.current() && (screen === 'event' || eventOfDraft())) pullEvent();
  };
  setInterval(() => { pull(); askInvitations(); }, POLL_MS);
  document.addEventListener('visibilitychange', () => { pull(); askInvitations(); });
}

async function pullEvent() {
  const news = await events.pull();
  if (!news || !visible() || !['event', 'open'].includes(screen)) return;
  if (news === 'gone' && screen === 'event') {
    closeDialogs();
    showToast("You can't open this event any more", 'info', 5000);
    showList();
  } else if (typing()) stale = true;
  else whenIdle(render);
}

/** See whether anybody asked something new. */
async function askInvitations() {
  if (!visible() || document.visibilityState !== 'visible' || Date.now() - askedAt < INVITATIONS_MS) return;
  askedAt = Date.now();
  const next = await store.invitations().catch(() => null);
  if (!next || JSON.stringify(next) === JSON.stringify(asked)) return;
  asked = next;
  if (typing()) stale = true;
  else whenIdle(render);
}

/** What the address asks for: { matches, event, draft, vote, single: a tournament that isn't in an event }. */
function wanted() {
  const [, , what, id, draft, vote] = window.location.pathname.split('/');
  return { matches: what === 'matches', event: what === 'event' ? Number(id) : null, draft: Number(draft) || null, vote: draft === 'vote' ? Number(vote) : null, single: Number(what) || null };
}

/** Unsaved work first, then whatever is still being played, then a blank one. */
async function openPage() {
  if (!root.children.length || root.querySelector('.grid-message')) root.innerHTML = '<div class="grid-message"><div class="spinner"></div></div>';
  const want = wanted();
  try {
    store.resumeUnsaved();
    askedAt = Date.now();
    if (want.event) {
      store.invitations().then((next) => { asked = next; if (visible()) whenIdle(render); }).catch(() => {});
      await openEvent(want.event, want.draft, false, want.vote);
      return;
    }
    [past, asked, myEvents] = await Promise.all([store.list(), store.invitations().catch(() => []), events.list().catch(() => [])]);
    if (want.matches) { await loadMatches(); screen = 'matches'; render(); return; }
    if (store.losses().length && !store.current()) { screen = 'list'; render(); return; }
    if (want.single) {
      await store.load(want.single);
      if (store.current().event) await openEvent(store.current().event.id, want.single, true).catch(() => show('open', true));
      else show('open', true);
      return;
    }
    // Back on the page: the event that was open, on the same draft
    if (screen === 'event' && events.current()) { await openEvent(events.current().id, null, false, voteId); return; }
    if (eventOfDraft()) { setUrl(urlOfDraft(), true); store.pull(); }
    else if (!store.current()) {
      const going = past.find((t) => t.phase === 'playing') ?? past.find((t) => t.phase !== 'done');
      const event = going?.event?.open ? going.event.id : going?.phase === 'playing' ? null : myEvents.find((e) => !e.drafts)?.id;
      if (event) { await openEvent(event, null, true); return; }
      if (going) await store.load(going.id);
      // Someone who only ever played in other people's tournaments came for their matches
      else if (!past.length && !asked.length && (await loadMatches()).tournaments.length) { screen = 'matches'; render(); return; }
      else await store.start();
    } else store.pull();
  } catch (error) {
    const known = !error.status && !want.event && !want.matches && !store.current() && events.lastId();
    if (known) { await openEvent(known, null, true); return; }
    if (!store.current() || want.matches || want.event || want.single) {
      root.innerHTML = `<div class="grid-message"><i class="ph ph-wifi-slash"></i><h3>Couldn't load ${want.event ? 'the event' : 'tournaments'}</h3><p>${esc(error.message)}</p><button type="button" class="btn btn-secondary" data-act="retry">Try again</button>${want.event || want.single ? ' <button type="button" class="btn btn-ghost" data-act="list">All tournaments</button>' : ''}</div>`;
      return;
    }
  }
  screen = 'open';
  render();
}

/** The address follows between the tournaments, an event with its drafts, and My matches, so Back and a reload work. */
const setUrl = (path, instead = false) => {
  if (visible() && window.location.pathname !== path) window.history[instead ? 'replaceState' : 'pushState'](null, '', path);
};
const urlOfDraft = () => (eventOfDraft() ? `/tournament/event/${events.current().id}/${store.current().id}` : '/tournament');

/** An event's page, or one of its drafts or cube votes. */
async function openEvent(id = events.current().id, draft = null, instead = false, vote = null) {
  if (events.current()?.id !== id) await events.load(id);
  else pullEvent();
  const row = draft && events.current().drafts.find((d) => d.id === draft);
  if (row) await store.load(draft, row);
  else if (store.current()) await store.putAside();
  if (row) show('open', instead);
  else {
    screen = 'event';
    voteId = voteById(vote) && vote;
    setUrl(`/tournament/event/${id}${voteId ? `/vote/${voteId}` : ''}`, instead);
    render();
  }
}

async function showList() {
  [past, myEvents] = await Promise.all([store.list().catch(() => past), events.list().catch(() => myEvents)]);
  screen = 'list';
  setUrl('/tournament');
  if (visible()) render();
}

/** Change the tournament, and draw it again. */
function apply(op) {
  store.act(op);
  render();
}

/** The same for a change that can put someone else in a later match of the bracket, which may have been played. */
async function applyInBracket(op) {
  try {
    apply(op);
  } catch (error) {
    if (!error.redo) throw error;
    if (await confirmDialog({ title: 'Clear the later result too?', message: `${error.message}. This change puts someone else in that match, so it has to be played again.`, confirmText: 'Change and clear', danger: true })) {
      apply({ ...op, redo: true });
    }
  }
}

// ---- Drawing --------------------------------------------------------------------------------

function render() {
  stale = false;
  if (screen === 'event') {
    if (!events.current()) return;
    redraw(root, noticesHtml() + (voteId ? voteHtml(voteId) : eventHtml()));
    tick();
    if (!ticker) ticker = setInterval(tick, 250);
    return;
  }
  if (screen !== 'open') { redraw(root, listHtml()); return; }
  const t = data();
  if (!t) return;
  const setupView = store.can('settings')
    ? (draftView && t.format === 'swiss' && t.players.length >= 2 ? draftSeatingHtml(t) : setupHtml(t))
    : waitingHtml(t);
  redraw(root, noticesHtml() + eventBarHtml() + (t.phase === 'setup' ? setupView : playHtml(t)));
  renderSaveState();
  tick();
  if (!ticker) ticker = setInterval(tick, 250);
}

function renderSaveState() {
  const el = root.querySelector('.tn-save');
  if (el) el.innerHTML = store.isWaiting() ? '<i class="ph ph-cloud-slash"></i> Not saved yet, kept on this device' : '';
}

/** What waits for this person whichever screen they're on: questions, and work that couldn't be sent. */
function noticesHtml() {
  const lost = store.losses();
  return `${lost.length ? `<div class="tn-notice" role="alert">${lost.map((l) => `<strong>${esc(l.title)}</strong><p>${esc(l.why)}</p>
      ${l.changes.length ? `<p>${l.changes.length === 1 ? "This change wasn't sent. Tell the organizer:" : "These changes weren't sent. Tell the organizer:"}</p><ul>${l.changes.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>` : ''}`).join('')}
      <button type="button" class="btn btn-secondary btn-sm" data-act="dismiss-lost">OK, got it</button></div>` : ''}
    ${asked.map((q) => `<div class="tn-notice tn-asked" role="status">
      <strong>${q.role === 'player' ? `Are you ${esc(q.player)} in ${esc(q.tournament || 'a tournament')}?` : `Help with ${esc(q.tournament || 'a tournament')}?`}</strong>
      <p>${q.role === 'player' ? `${esc(q.from)} asks. If so, your matches there go into your match history, and ${esc(q.from)} sees your username beside your name.`
    : `${esc(q.from)} asks you to be a ${ROLE_NAMES[q.role].toLowerCase()}${q.event ? ' in all its drafts' : ''}. Your username shows beside the results you enter.`}</p>
      <div class="tn-answer"><button type="button" class="btn btn-primary btn-sm" data-act="accept" data-id="${q.id}">${q.role === 'player' ? "Yes, that's me" : 'Yes, help'}</button>
      <button type="button" class="btn btn-secondary btn-sm" data-act="decline" data-id="${q.id}">No</button></div></div>`).join('')}`;
}

/** Both lists: the tournaments, and this account's own matches. */
function listHtml() {
  const mine = screen === 'matches';
  const tab = (act, label, on) => `<button type="button" role="tab" data-act="${act}" aria-selected="${on}" class="${on ? 'active' : ''}">${label}</button>`;
  return `${noticesHtml()}<div class="page-header"><h2>Tournaments</h2><div class="tn-header-actions"><button type="button" class="btn btn-primary" data-act="new"><i class="ph ph-plus btn-icon"></i> New tournament</button>
      <button type="button" class="btn btn-ghost" data-act="new-event">New event</button></div></div>
    <div class="tn-tabs" role="tablist">${tab('list', 'All tournaments', !mine)}${tab('matches', 'My matches', mine)}</div>
    <div role="tabpanel">${mine ? matchesHtml() : pastHtml()}</div>`;
}

const dateOf = (t) => new Date(`${t.created_at.replace(' ', 'T')}Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
function eventRowHtml(e) {
  const state = e.on.length ? `On now: ${esc(e.on.map((n) => n || 'Draft').join(', '))}` : e.next ? `Next ${esc(timeText(e.next))}` : e.drafts && e.done === e.drafts ? 'Finished' : 'Nothing on now';
  return `<li class="tn-past"><button type="button" class="tn-past-open" data-act="open-event" data-id="${e.id}"><strong>${esc(e.name)}</strong> <em class="te-tag">Event</em>${e.role === 'owner' ? '' : `<span class="tn-shared">${ROLE_NAMES[e.role]} for ${esc(e.owner)}</span>`}
    <span>${dateOf(e)} · ${plural(e.drafts, 'draft')} · ${plural(e.players, 'player')} · ${state}</span></button></li>`;
}

/** Events and single tournaments, newest first. Drafts are listed on their event's page. */
function pastHtml() {
  const singles = past.filter((t) => !t.event?.open).map((t) => {
    const state = t.winner ? `Won by ${esc(t.winner)}` : t.phase === 'done' ? esc(t.stage ?? 'Finished') : t.phase === 'setup' ? 'Not started' : t.stage ? esc(t.stage) : `Round ${t.round} of ${t.rounds}`;
    const own = t.role === 'owner';
    return [t.created_at, `<li class="tn-past">
      <button type="button" class="tn-past-open" data-act="open" data-id="${t.id}"><strong>${esc(t.name || 'Tournament')}</strong>${own ? '' : `<span class="tn-shared">${ROLE_NAMES[t.role]} for ${esc(t.owner)}</span>`}<span>${t.event ? `${esc(t.event.name)} · ` : ''}${dateOf(t)} · ${plural(t.players, 'player')} · ${state}</span></button>
      ${own ? `<button type="button" class="btn btn-ghost btn-sm" data-act="delete" data-id="${t.id}" aria-label="Delete ${esc(t.name || 'tournament')}"><i class="ph ph-trash"></i></button>` : ''}
    </li>`];
  });
  const rows = [...singles, ...myEvents.map((e) => [e.created_at, eventRowHtml(e)])].sort(([a], [b]) => (a < b ? 1 : a > b ? -1 : 0)).map(([, html]) => html).join('');
  return rows ? `<ul class="tn-past-list">${rows}</ul>` : '<div class="grid-message"><i class="ph ph-ranking"></i><h3>No tournaments yet</h3></div>';
}

const button = (act, label, { look = 'ghost', off = false } = {}) => `<button type="button" class="btn btn-${look}" data-act="${act}" ${off ? 'disabled' : ''}>${label}</button>`;
const more = (items) => (items.some(Boolean) ? `<details class="tn-more"><summary class="btn btn-ghost">More</summary><div class="tn-more-items">${items.filter(Boolean).join('')}</div></details>` : '');

const header = (title) => {
  const { shared, id, event, cube } = store.current();
  const inEvent = !!eventOfDraft();
  const owner = store.role() === 'owner';
  const on = inEvent ? events.current().shared : shared;
  const organizes = store.can('settings');
  // A judge, phone in hand at a table, needs the scores and the clock first: their header is one row
  return `<div class="page-header tn-header ${organizes ? '' : 'compact'}"><h2>${title}${owner ? '' : ` <span class="tn-role">${ROLE_NAMES[store.role()]}</span>`}</h2><span class="tn-save" role="status"></span>
  <div class="tn-header-actions">
    ${organizes && (inEvent || !event || shared) ? `<button type="button" class="btn ${on ? 'btn-secondary' : 'btn-ghost'}" data-act="${inEvent ? 'share-event' : 'share'}"><i class="ph ph-qr-code btn-icon"></i> Share${on ? '<span class="tn-on">on</span>' : ''}</button>` : ''}
    ${organizes && !inEvent ? button('list', '<i class="ph ph-list btn-icon"></i> All tournaments') : ''}
    ${more([(!organizes || inEvent) && button('list', 'All tournaments'), organizes && inEvent && shared && button('share', "This draft's own link"), organizes && button('people', event ? 'Helpers for this draft' : 'Helpers and players'),
    organizes && !event && button('cube', cube ? `Cube: ${esc(cube.name)}` : 'Cube'), organizes && inEvent && `<button type="button" class="btn btn-ghost" data-act="edit-draft" data-id="${id}">Name, cube and time</button>`,
    owner && !event && button('move-in', 'Move into an event'), id && button('activity', 'Activity'), button('matches', 'My matches'), !owner && !inEvent && button('leave', 'Stop helping')])}
  </div></div>${problemsHtml()}`;
};

/** Changes the server turned down, because someone else got there first. Stays until it's been read. */
function problemsHtml() {
  const { problems } = store.current();
  return problems.length ? `<div class="tn-notice" role="alert"><strong>${problems.length === 1 ? "A change wasn't saved" : "Some changes weren't saved"}</strong>
    <ul>${problems.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>
    <button type="button" class="btn btn-secondary btn-sm" data-act="dismiss">OK, got it</button></div>` : '';
}

function setupHtml(t) {
  const n = t.players.length;
  const single = t.format === 'single';
  const team = isTeam(t);
  const problem = team && teamProblem(t);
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
  const podSizes = n >= 2 ? podsOf(t.players, t.maxPodSize).map((p) => p.length) : [];
  const podNote = podSizes.length > 1 ? ` · ${podSizes.length} pods (${podSizes.join(' + ')})` : '';
  return `${header(esc(t.name || 'New tournament'))}
    <div class="tn-setup">
      <section>
        <h3>Players <span class="muted">${n || ''}</span></h3>
        <form class="tn-add" data-form="add">
          <input type="text" name="names" placeholder="Add a player, or several with commas" autocomplete="off" enterkeyhint="done" aria-label="Players to add">
          <button type="submit" class="btn btn-secondary">Add</button>
        </form>
        ${pickHtml(t)}
        ${team && n ? teamSetupHtml(t) : n ? `<ol class="tn-seats">${seats}</ol>
          <button type="button" class="btn btn-ghost btn-sm" data-act="shuffle" ${n < 2 ? 'disabled' : ''}><i class="ph ph-shuffle"></i> Shuffle ${single ? 'order' : 'seats'}</button>
          ${single ? '<p class="an-note tn-order">The order is the seeding as well as the seats: number 1 is the top seed. Shuffle for a random bracket. Byes go to the top.</p>' : ''}`
    : `<p class="muted">${team ? 'Six for each pod: two teams of three.' : 'Add at least two. The order is the seating order for the draft.'}</p>`}
      </section>
      <section class="tn-options">
        <h3>Settings</h3>
        ${placeHtml()}
        <label><span>Name</span><input type="text" data-field="name" value="${esc(t.name)}" maxlength="80" placeholder="Friday draft"></label>
        <label><span>Format</span><select data-field="format"><option value="swiss">Swiss rounds</option><option value="single" ${single ? 'selected' : ''}>Single elimination</option><option value="team" ${team ? 'selected' : ''}>Team draft (3 against 3)</option></select></label>
        ${team ? "<p class=\"an-note\">Two teams of three to a pod. Three rounds, and everybody plays each opponent once. First to 5 match wins.</p>" : ''}
        ${single || team ? '' : `<label><span>Rounds</span><select data-field="rounds"><option value="">${auto} (suggested)</option>${roundOptions}</select></label>`}
        <label><span>Minutes per round</span><input type="number" data-field="timerMinutes" min="1" max="600" value="${t.timerMinutes}" inputmode="numeric"></label>
        ${single || team ? `<label class="tn-check"><input type="checkbox" data-field="untimed" ${untimedOf(t) ? 'checked' : ''}><span>No time limit${team ? '<small>Each pod moves on by itself. With a clock, everybody has the same one, and it waits for the last pod.</small>' : ''}</span></label>` : `
        <label><span>Playoff after the rounds</span><select data-field="topCut">${TOP_CUTS.map((c) => `<option value="${c}" ${t.topCut === c ? 'selected' : ''}>${c ? `Top ${c}` : 'None'}</option>`).join('')}</select></label>
        <label><span>Max pod size${podNote ? `<small class="muted">${podNote}</small>` : ''}</span><select data-field="maxPodSize"><option value="" ${t.maxPodSize == null ? 'selected' : ''}>Auto (up to 10)</option>${POD_SIZES.map((s) => `<option value="${s}" ${t.maxPodSize === s ? 'selected' : ''}>${s} players</option>`).join('')}</select></label>
        <label class="tn-check"><input type="checkbox" data-field="inPod" ${t.inPod ? 'checked' : ''}><span>Pair within pods only<small>Keep every round inside each draft pod instead of pairing across pods.</small></span></label>
        <label class="tn-check"><input type="checkbox" data-field="acrossTable" ${pairsAcross(t) ? 'checked' : ''}><span>Pair round 1 across the table<small>So nobody opens against who they passed to. Off: random.</small></span></label>
        ${pairsAcross(t) ? `<label><span>Round 1 bye (odd pod)</span><select data-field="round1Bye"><option value="last" ${t.round1Bye !== 'random' ? 'selected' : ''}>Last seat</option><option value="random" ${t.round1Bye === 'random' ? 'selected' : ''}>Random player</option></select></label>` : ''}`}
        ${single || team ? `<button type="button" class="btn btn-primary tn-start" data-act="start" ${n < 2 || problem ? 'disabled' : ''}>${single ? 'Start the bracket' : 'Start round 1'}</button>` : `
        <button type="button" class="btn btn-primary tn-start" data-act="draft-seating" ${n < 2 ? 'disabled' : ''}><i class="ph ph-users-three btn-icon"></i> Show draft seating</button>
        <button type="button" class="btn btn-secondary tn-start" data-act="start" ${n < 2 ? 'disabled' : ''}>Start round 1 directly</button>`}
        ${problem ? `<p class="tn-why" role="status">${esc(problem)}</p>` : ''}
      </section>
    </div>`;
}

/** Draft seating screen before round 1 starts: pods & seats ready to draft, with QR share and Start round 1. */
function draftSeatingHtml(t) {
  const pods = podsOf(t.players, t.maxPodSize);
  const summary = pods.length > 1
    ? `${pods.length} pods (${pods.map((p) => p.length).join(' + ')} players)`
    : `${t.players.length} players in 1 pod`;
  return `${header(esc(t.name || 'New tournament'))}
    <div class="tn-above" style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;justify-content:space-between;margin-bottom:14px;">
      <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">
        <button type="button" class="btn btn-ghost btn-sm" data-act="back-setup"><i class="ph ph-arrow-left btn-icon"></i> Edit setup</button>
        <button type="button" class="btn btn-secondary btn-sm" data-act="shuffle"><i class="ph ph-shuffle btn-icon"></i> Shuffle seats</button>
        <span class="muted">${summary}</span>
      </div>
      <button type="button" class="btn btn-primary" data-act="start"><i class="ph ph-play btn-icon"></i> Start round 1</button>
    </div>
    ${seatingHtml(t)}`;
}

/** Before round one, for a judge: who is there and what will be played. The settings are the organizer's. */
function waitingHtml(t) {
  const n = t.players.length;
  const single = t.format === 'single';
  const team = isTeam(t);
  const problem = team && teamProblem(t);
  const facts = [team ? 'Team draft, three rounds' : single ? 'Single elimination' : plural(t.rounds ?? suggestedRounds(n), 'Swiss round'), t.topCut && !single ? `top ${t.topCut} playoff` : null, (single || team) && untimedOf(t) ? 'no time limit' : `${t.timerMinutes} minutes a round`];
  return `${header(esc(t.name || 'Tournament'))}
    <p class="tn-facts">${facts.filter(Boolean).join(', ')}. The organizer can change this until play starts.</p>
    <form class="tn-add tn-waiting" data-form="add">
      <input type="text" class="tn-input" name="names" placeholder="Add a player" autocomplete="off" enterkeyhint="done" aria-label="Players to add">
      <button type="submit" class="btn btn-secondary">Add</button>
    </form>
    ${pickHtml(t)}
    ${team ? teamListHtml(t) : ''}
    ${n && !(team && t.teams.length) ? `<ol class="tn-seats">${t.players.map((p, i) => `<li class="tn-seat"><span class="tn-seat-no">${i + 1}</span><span class="tn-seated">${esc(p.name)}</span></li>`).join('')}</ol>` : n ? '' : '<p class="muted">No players yet.</p>'}
    ${problem ? `<p class="tn-why" role="status">${esc(problem)} The organizer makes the teams.</p>` : ''}
    <div class="tn-actions"><button type="button" class="btn btn-primary tn-start" data-act="start" ${n < 2 || problem ? 'disabled' : ''}>${single ? 'Start the bracket' : 'Start round 1'}</button></div>`;
}

function playHtml(t) {
  const p = progress(t);
  const done = t.phase === 'done';
  const clock = hasClock(t);
  const where = isTeam(t) && pods(t) > 1 && !clock ? `${pods(t)} pods` : t.playoff ? roundName(t, p.current) : `Round ${p.current} / ${p.total}`;
  const panel = tab === 'standings' ? playersHtml(t, done) : tab === 'seating' ? seatingHtml(t) : roundHtml(t, p);
  return `${header(esc(t.name || 'Tournament'))}
    <div class="tn-bar">
      <strong>${done ? 'Finished' : where}</strong>
      ${!clock ? '' : `<div class="tn-clock">
        <span class="tn-time" role="timer"></span>
        <button type="button" class="btn btn-secondary btn-sm" data-act="clock">${t.timer.endsAt != null ? 'Pause' : 'Start'}</button>
        <button type="button" class="tn-icon tn-min" data-act="less" aria-label="One minute less">−1</button>
        <button type="button" class="tn-icon tn-min" data-act="more" aria-label="One minute more">+1</button>
        <button type="button" class="tn-icon" data-act="clock-reset" aria-label="Reset the clock">Reset</button>
      </div>`}
    </div>
    <div class="tn-tabs" role="tablist">${tabsOf(t).map(([id, label, icon]) => `<button type="button" role="tab" data-act="tab" data-tab="${id}" aria-selected="${tab === id}" class="${tab === id ? 'active' : ''}"><i class="ph ${icon}"></i> ${label}</button>`).join('')}</div>
    <div role="tabpanel">${panel}</div>`;
}

function playersHtml(t, done) {
  if (isTeam(t)) return teamStandingsHtml(t, { action: done ? null : (r) => playerAction(t, r) });
  const single = t.format === 'single';
  // Once there's a bracket, only for those who can still win it, and anyone dropped by mistake
  const inIt = t.playoff && new Set(placesOf(t).filter((p) => p.seed && (p.from == null || p.dropped)).map((p) => p.id));
  const button = (act, r, label) => `<button type="button" class="btn btn-ghost btn-sm" data-act="${act}" data-id="${r.id}">${label}</button>`;
  const drop = (r) => {
    if (inIt && !inIt.has(r.id)) return '';
    const player = t.players.find((x) => x.id === r.id);
    const played = t.matches.some((m) => [m.seat_a, m.seat_b].includes(r.id));
    return player.late && !played ? button('remove', r, 'Remove') : button('drop', r, r.dropped ? 'Return' : 'Drop');
  };
  const action = done ? null : drop;
  return `${done || t.playoff ? '' : '<div class="tn-above"><button type="button" class="btn btn-secondary btn-sm" data-act="late"><i class="ph ph-user-plus btn-icon"></i> Add a late player</button></div>'}
    ${t.playoff && !single ? '<p class="an-note">The Swiss rounds. The playoff doesn\'t change these.</p>' : ''}
    ${single ? placesHtml(t, { action }) : standingsHtml(t, { action })}`;
}

function roundHtml(t, p) {
  if (isTeam(t)) return podsHtml(t, podRounds) + teamActions(t, p);
  const bracket = !!t.playoff;
  const newest = Math.max(...t.matches.map((m) => m.round));
  const round = Math.min(shownRound ?? p.current, newest);
  const atNow = round === p.current;
  const under = inBracket(t, round) ? new Map(t.playoff.seeds.map((id, i) => [id, `Seed ${i + 1}`]))
    : new Map(table(t).map((r) => [r.id, `${r.wins}-${r.losses}-${r.draws}`]));
  const done = t.phase === 'done';
  // Now, in the bracket: also matches of the next round that can start already
  const shown = t.matches.filter((m) => (bracket && atNow ? m.round >= round : m.round === round) && !(inBracket(t, m.round) && m.seat_b == null));
  const cards = (done && shownRound == null && bracket ? [] : shown).map((m) => matchHtml(t, m, { under, title: bracketTitle(t, m) })).join('');
  const look = p.unsettled.filter((r) => r !== round).map((r) => `<button type="button" class="btn btn-secondary btn-sm" data-act="round" data-round="${r}">Settle round ${r}</button>`).join('');
  const note = inBracket(t, round) ? "A corrected result puts the right player in the next match."
    : bracket ? "Corrections change the standings, not who is in the playoff." : 'Corrections change the standings, not pairings already made.';
  const steps = newest > 1 ? `<div class="tn-steps">
      <button type="button" class="tn-icon" data-act="round" data-round="${round - 1}" ${round > 1 ? '' : 'disabled'} aria-label="Previous round"><i class="ph ph-caret-left"></i></button>
      <span>${roundName(t, round)}</span>
      <button type="button" class="tn-icon" data-act="round" data-round="${round + 1}" ${round < newest ? '' : 'disabled'} aria-label="Next round"><i class="ph ph-caret-right"></i></button>
      ${round < p.current && !done ? `<small class="muted">${note}</small>` : ''}
    </div>` : '';
  return `${look && !done ? `<div class="tn-notice"><strong>An earlier match needs a result</strong>${look}</div>` : ''}${inBracket(t, round) ? championHtml(t) : ''}${steps}
    ${cards ? `<ul class="tn-matches">${cards}</ul>` : ''}${atNow ? roundActions(t, p) : ''}
    ${inBracket(t, round) ? `${winnerOf(t) != null && t.format !== 'single' ? `<h3 class="tn-part">Final places</h3>${placesHtml(t)}` : ''}<h3 class="tn-part">Bracket</h3>${bracketHtml(t)}` : ''}`;
}

const doneActions = (t) => `<div class="tn-actions">${store.role() === 'owner' || eventOfDraft()?.role === 'co' ? button('again', `New ${eventOfDraft() ? 'draft' : 'tournament'}, same ${isTeam(t) ? 'teams' : 'players'}`, { look: 'primary' }) : ''}
      ${store.can('finish') ? button('reopen', 'Reopen to correct a result') : '<span class="muted">Only the organizer can reopen it.</span>'}</div>`;
const OVER = '<span class="muted">All results are in. The organizer finishes the tournament.</span>';
const waitingFor = (p) => `${p.open ? `<span class="muted">${plural(p.open, 'result')} to come</span>` : ''}
    ${p.disputed ? `<span class="tn-warn">${plural(p.disputed, 'match', 'matches')} to settle</span>` : ''}`;
const clockChoice = (t) => store.can('settings') && button('untimed', untimedOf(t) ? 'Use the round clock' : 'Play without the clock');

/** All the matches are there from the start, so there are no rounds to start. */
function teamActions(t, p) {
  if (t.phase === 'done') return doneActions(t);
  const finish = store.can('finish') ? button('finish', 'Finish tournament', { look: 'primary', off: !p.canFinish }) : p.canFinish ? OVER : '';
  return `<div class="tn-actions">${finish}
    ${t.matches.some((m) => m.reported) ? '' : button('undo', 'Back to setup')}
    ${p.open ? button('leaving', 'A player is leaving') : ''}${more([p.open && clockChoice(t)])}${waitingFor(p)}</div>`;
}

function roundActions(t, p) {
  if (t.phase === 'done') return doneActions(t);
  const ends = store.can('finish');
  const over = OVER;
  const waiting = waitingFor(p);
  if (t.playoff) {
    const fresh = !t.matches.some((m) => inBracket(t, m.round) && m.seat_b != null && m.reported);
    return `<div class="tn-actions">${winnerOf(t) == null ? '' : ends ? button('finish', 'Finish tournament', { look: 'primary', off: !p.canFinish }) : p.canFinish ? over : ''}
      ${fresh ? button('undo', t.format === 'single' ? 'Back to setup' : 'Take the playoff back') : ''}
      ${winnerOf(t) == null ? more([clockChoice(t)]) : ''}${waiting}</div>`;
  }
  const fresh = !t.matches.some((m) => m.round === p.current && m.seat_b != null && m.reported);
  const last = p.current >= p.total;
  const cut = t.topCut ? `Start the top ${t.topCut} playoff` : 'Start a playoff';
  const main = !last ? button('next', `Pair round ${p.current + 1}`, { look: 'primary', off: !p.canPair })
    : t.topCut ? button('cut', cut, { look: 'primary', off: !p.canFinish }) + (p.canFinish && ends ? button('finish', 'Finish without a playoff') : '')
      : ends ? button('finish', 'Finish tournament', { look: 'primary', off: !p.canFinish }) : p.canFinish ? over : '';
  return `<div class="tn-actions">${main}
    ${fresh ? button('undo', p.current === 1 ? 'Back to setup' : 'Undo these pairings') : ''}
    ${more([
    button('late', 'Add a late player'),
    last && p.canFinish && p.current < MAX_ROUNDS && button('extra', 'Play another round'),
    p.canFinish && !(last && t.topCut) && button('cut', cut),
    ends && p.canFinish && !last && button('finish', 'Finish early'),
  ])}${waiting}</div>`;
}

// ---- Clock ----------------------------------------------------------------------------------

/** The clocks to watch: the open tournament's, or those of all drafts that are on: [{ id, name, t }]. */
function clocks() {
  const drafts = events.current() && (screen === 'event' || eventOfDraft()) ? events.drafts().map((d) => ({ id: d.id, name: `${d.data.name || 'Draft'}: `, t: d.data })) : [];
  const open = store.current();
  if (open && !drafts.some((d) => d.id === open.id)) drafts.push({ id: open.id, name: '', t: open.data });
  return drafts.filter(({ t }) => t.phase === 'playing' && hasClock(t));
}
/** Runs while a tournament is open, on other pages too, so the call for time isn't missed. */
function tick() {
  const all = clocks();
  const next = new Map();
  for (const { id, name, t } of all) {
    if (t.timer.endsAt == null) continue;
    const left = timeLeft(t, store.now());
    const last = lefts.get(id);
    if (last > 0 && left <= 0) alarm(`${name}Time! Finish the current turn.`, 3);
    else if (last > WARN_MS && left <= WARN_MS) alarm(`${name}5 minutes left in the round`, 1);
    next.set(id, left);
  }
  lefts = next;
  for (const el of root.querySelectorAll('[data-clock]')) {
    const clock = all.find((c) => c.id === Number(el.dataset.clock));
    if (clock) showClock(el, clock.t, store.now());
  }
  const el = root.querySelector('.tn-bar .tn-time');
  if (el && screen === 'open' && data()) showClock(el, data(), store.now());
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

/** New players, unless they turn out to be busy in another draft and it's not meant. */
async function addPlayers(players) {
  if (!players.length) return;
  if (data().phase === 'setup' || await mayStart(data(), players.map((p) => p.name))) apply({ type: 'add', players });
}

function onSubmit(e) {
  if (['people', 'vote-people'].includes(e.target.dataset.form)) {
    e.preventDefault();
    (e.target.dataset.form === 'people' ? onEventSubmit(e.target, render) : onVoteSubmit(e.target, voteId, render)).catch((error) => showToast(error.status ? error.message : 'No connection. Try again in a moment', 'error'));
    return;
  }
  if (e.target.dataset.form !== 'add') return;
  e.preventDefault();
  const t = data();
  const players = readNames(e.target.elements.names.value, t);
  addPlayers(players);
  root.querySelector('.tn-add input').focus();
}

function onChange(e) {
  if (e.target.dataset.deck) {
    pickDeck(e.target).then(render, (error) => { render(); showToast(error.message, 'error'); });
    return;
  }
  const { field, id } = e.target.dataset;
  const t = data();
  if (!field || !t) return;
  if (field === 'rival') {
    apply(arrange('rival', { from: Number(id), to: Number(e.target.value) }));
    return;
  }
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
  } else if (field === 'team') {
    try {
      store.act({ type: 'team', team: Number(id), name: value });
    } catch (error) {
      const { name } = t.teams.find((x) => x.id === Number(id)) ?? { name: '' };
      e.target.value = isDefaultName(name) ? '' : name;
      showToast(error.message, 'info');
    }
  } else if (field === 'name') set({ name: value });
  else if (field === 'timerMinutes') {
    const minutes = Math.min(600, Math.max(1, Math.round(Number(value)) || 50));
    e.target.value = minutes;
    set({ timerMinutes: minutes });
  } else if (field === 'acrossTable') {
    set({ acrossTable: e.target.checked });
    render();
  } else if (field === 'round1Bye') set({ round1Bye: value });
  else if (field === 'maxPodSize') {
    set({ maxPodSize: value ? Number(value) : null });
    render();
  } else if (field === 'inPod') set({ inPod: e.target.checked });
  else if (field === 'rounds') set({ rounds: value ? Number(value) : null });
  else if (field === 'untimed') set({ untimed: e.target.checked });
  else if (field === 'format') {
    set({ format: value });
    render();
  }
  else if (field === 'topCut') set({ topCut: Number(value) });
}

/** Whoever is in the teams now, for another draft. */
function sameTeams(t) {
  const name = (id) => t.players.find((p) => p.id === id).name;
  const teams = t.teams.map((x) => ({ name: x.name, players: x.seats.map((s) => name(holderOf(s))) }));
  return { teams, players: teams.flatMap((x) => x.players) };
}

async function onClick(e) {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  readyAudio();
  const { act } = btn.dataset;
  const t = data();
  const id = Number(btn.dataset.id);
  const { current } = t ? progress(t) : {};
  const clock = (action, ms) => { lefts.clear(); apply({ type: 'clock', round: current, action, ms }); };
  const newRound = (op) => { draftView = false; lefts.clear(); apply(op); shownRound = null; podRounds.clear(); render(); };
  try {
    if (await onEventClick(act, btn, { render, openDraft: (draft) => openEvent(events.current().id, draft), openEvent: () => openEvent(), showList, past: () => store.list() })) return;
    if (await onVoteClick(act, btn, voteId, { render, openEvent: () => openEvent(), share: () => shareEvent(render), openVote: (vote) => { openEvent(events.current().id, null, false, vote); window.scrollTo(0, 0); } })) return;
    switch (act) {
      case 'retry': openPage(); break;
      case 'draft-seating': draftView = true; render(); break;
      case 'back-setup': draftView = false; render(); break;
      case 'event': await openEvent(); break;
      case 'open-event': openTab('drafts'); await openEvent(id); break;
      case 'draft': await openEvent(events.current().id, id); break;
      case 'vote': await openEvent(events.current().id, null, false, id); window.scrollTo(0, 0); break;
      case 'cube': await openCube({ done: render }); break;
      case 'add-person': addPlayers(readNames(btn.dataset.name, t)); break;
      case 'add-free': addPlayers(readNames(notHere(t).filter((p) => !p.busy).map((p) => p.name).join('\n'), t)); break;
      case 'list':
        await store.save();
        if (eventOfDraft()) await store.putAside();
        await showList();
        break;
      case 'matches':
        await loadMatches();
        screen = 'matches';
        setUrl(MATCHES);
        render();
        break;
      case 'forget': await forgetMatches(btn.dataset.key); render(); break;
      case 'accept': case 'decline': {
        const { tournament, event } = await store.answer(id, act === 'accept');
        const { role, player } = asked.find((q) => q.id === id) ?? {};
        asked = asked.filter((q) => q.id !== id);
        if (event) await openEvent(event);
        else if (tournament) {
          await store.load(tournament);
          show('open');
        } else {
          if (act === 'accept' && role === 'player') showToast(`Linked to ${player}. See My matches`);
          if (screen === 'matches') await loadMatches();
          render();
        }
        break;
      }
      case 'dismiss-lost': store.dismissLosses(); render(); break;
      case 'people': await openPeople(); break;
      case 'activity': await openActivity(); break;
      case 'leave':
        if (!(await confirmDialog({ title: `Stop helping with ${t.name || 'this tournament'}?`, message: "You can't open it any more after this, unless its owner invites you again.", confirmText: 'Stop helping' }))) return;
        await store.leave();
        await showList();
        break;
      case 'open': await store.load(id); show('open'); break;
      case 'new': await store.start(); show('open'); break;
      case 'delete': {
        const row = past.find((x) => x.id === id);
        if (!(await confirmDialog({ title: `Delete ${row.name || 'this tournament'}?`, message: 'Its results and standings go with it. Players who linked their account keep their own matches.', confirmText: 'Delete', danger: true }))) return;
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
      case 'teams-random': case 'teams-listed': case 'teams-shuffle': apply(arrange(act)); break;
      case 'to-team': apply(toTeam(id, btn.dataset.team)); break;
      case 'move': openMove({ player: id, apply }); break;
      case 'leaving': openLeaving({ player: id || null, apply }); break;
      case 'back': apply(bringBack(t, id)); break;
      case 'pod-round': {
        const pod = Number(btn.dataset.pod);
        // The one that is on goes back to following the pod
        if (btn.getAttribute('aria-pressed') === 'true') podRounds.delete(pod);
        else podRounds.set(pod, Number(btn.dataset.round));
        render();
        break;
      }
      case 'late': openLatePlayer({
        names: notHere(t).map((p) => p.name),
        apply: async (op) => { if (await mayStart(data(), op.players.map((p) => p.name))) apply(op); },
      }); break;
      case 'cut': openPlayoff({ apply: (op) => { lefts.clear(); shownRound = null; apply(op); } }); break;
      case 'untimed': lefts.clear(); apply({ type: 'settings', untimed: !untimedOf(t) }); break;
      case 'shuffle': order(shuffled(t.players)); break;
      case 'start': case 'next':
        if (act === 'start' && !(await mayStart(t))) return;
        tab = 'round';
        newRound({ type: 'round', round: current + 1 });
        if (act === 'start') window.scrollTo(0, 0); // the button was at the end of a long list
        break;
      case 'extra': newRound({ type: 'round', round: current + 1, extra: true }); break;
      case 'undo': newRound({ type: 'undo', round: current }); break;
      case 'finish': apply({ type: 'finish', round: current }); shownRound = null; podRounds.clear(); tab = t.playoff || isTeam(t) ? 'round' : 'standings'; render(); break;
      case 'reopen': apply({ type: 'reopen' }); break;
      case 'share': await openShare({ onChange: () => { if (visible() && screen === 'open') whenIdle(render); } }); break;
      case 'dismiss': store.dismissProblems(); render(); break;
      case 'again':
        if (eventOfDraft()) {
          await openDraft({ like: events.drafts().find((d) => d.id === store.current().id), samePeople: true, done: (draft) => openEvent(events.current().id, draft) });
          break;
        }
        await store.start({
        ...(isTeam(t) ? sameTeams(t) : { players: t.players.map((p) => p.name) }), name: t.name, format: t.format, topCut: t.topCut, timerMinutes: t.timerMinutes, untimed: t.untimed, create: true,
      }); show('open'); break;
      case 'tab': tab = btn.dataset.tab; render(); break;
      case 'round':
        shownRound = Number(btn.dataset.round);
        if (shownRound === current) shownRound = null; // and follow along from here
        render();
        break;
      case 'result': {
        const round = Number(btn.dataset.round);
        const [a, b] = [Number(btn.dataset.a), Number(btn.dataset.b)];
        const m = t.matches.find((x) => x.round === round && x.seat_a === a);
        const score = btn.getAttribute('aria-pressed') === 'true' ? null : btn.dataset.score.split(',').map(Number);
        await applyInBracket({ type: 'result', round, a, b, score, was: scoreOf(m), saw: m.other?.score ?? null });
        break;
      }
      case 'drop': await applyInBracket({ type: 'drop', player: id, dropped: !t.players.find((p) => p.id === id).dropped }); break;
      case 'clock': clock(t.timer.endsAt != null ? 'pause' : 'start'); break;
      case 'clock-reset': clock('reset'); break;
      case 'less': clock('adjust', -60000); break;
      case 'more': clock('adjust', 60000); break;
      default:
    }
  } catch (error) {
    if (['accept', 'decline'].includes(act) && error.status) {
      asked = asked.filter((q) => q.id !== id); // taken back, or somebody else has that name now
      render();
    }
    showToast(error instanceof TypeError || error.name === 'TimeoutError' ? 'No connection. Try again in a moment' : error.message, 'error');
  }
}

function show(next, instead = false) {
  screen = next;
  setUrl(urlOfDraft(), instead);
  tab = data()?.phase === 'done' && !data().playoff && !isTeam(data()) ? 'standings' : 'round';
  shownRound = null;
  podRounds.clear();
  lefts.clear();
  render();
}
