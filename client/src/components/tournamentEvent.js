/**
 * An event on the Tournament page (/tournament/event/:id): which drafts are on, next and finished, the overall
 * standings, and everybody who is there. A tap on a draft opens it on the page tournament.js draws, with a way back and
 * to the other drafts that are on. The rules are in shared/event.js.
 */
import { esc } from '../utils/escape.js';
import * as store from '../services/tournamentStore.js';
import * as events from '../services/eventStore.js';
import { confirmDialog, showToast } from '../utils/ui.js';
import { busyElsewhere, nameKey, overallStandings, scheduleOf } from '../../../shared/event.js';
import { hasClock, progress, roundName, winnerOf } from '../../../shared/tournament.js';
import { isTeam } from '../../../shared/teams.js';
import { nameOfDraft, openChoice, openDeleteEvent, openDraft, openMoveIn, openMoveOut, openName, openPlayer, someNames } from './eventDialogs.js';
import { ROLE_NAMES, openActivity, openPeople } from './tournamentPeople.js';
import { openShare } from './tournamentShare.js';
import { overallHtml } from './tournamentViews.js';
import { votesHtml } from './cubeVote.js';
import { pods } from './teamViews.js';

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const HOST = ['owner', 'co'];
export const hosts = () => HOST.includes(events.current()?.role);
let tab = 'drafts';
export const openTab = (name) => { tab = name; };

/** The event the open tournament is a draft of, if this account is in all of it. */
export const eventOfDraft = () => {
  const event = events.current();
  return event && store.current()?.event?.id === event.id ? event : null;
};

const eventLink = {
  word: 'event', share: (...args) => events.share(...args), info: () => events.current(),
  get scan() { return events.current().votes?.some((v) => v.state === 'open') ? 'Scan to choose your cubes' : undefined; },
  get note() { return events.current().drafts.length > 1 || store.current() ? '<p class="muted">One code for all its drafts.</p>' : ''; },
};
export const shareEvent = (onChange) => openShare({ onChange, of: eventLink });

// ---- Drawing --------------------------------------------------------------------------------

/** 'today 19:30', 'Saturday 10:00' or 'Mar 4, 10:00' */
export function timeText(ms) {
  const at = new Date(ms);
  const time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const days = Math.round((new Date(at).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86400000);
  if (days === 0) return `today ${time}`;
  return `${days > 0 && days < 7 ? at.toLocaleDateString([], { weekday: 'long' }) : at.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
}

/** Where a draft is, in a few words. */
export function stateText(t) {
  if (t.phase === 'setup') return t.players.length ? `${plural(t.players.length, 'player')}, not started` : 'No players yet';
  if (t.phase === 'done') return winnerOf(t) != null ? `Won by ${t.players.find((p) => p.id === winnerOf(t)).name}` : 'Finished';
  const p = progress(t);
  if (isTeam(t)) return pods(t) > 1 ? `${pods(t)} pods` : `Round ${p.current} of ${p.total}`;
  return t.playoff ? roundName(t, p.current) : `Round ${p.current} of ${p.total}`;
}
const todoText = (t) => {
  if (t.phase !== 'playing') return '';
  const p = progress(t);
  return [p.disputed && `${plural(p.disputed, 'match', 'matches')} to settle`, p.open ? `${plural(p.open, 'result')} to come` : !p.disputed && 'all results are in'].filter(Boolean).join(', ');
};
const FORMAT = { swiss: 'Swiss', single: 'Single elimination', team: 'Team draft' };

function draftHtml(d) {
  const t = d.data;
  const host = hosts();
  const owner = events.current().role === 'owner';
  const item = (act, label) => `<button type="button" class="btn btn-ghost" data-act="${act}" data-id="${d.id}">${label}</button>`;
  const disputed = t.phase === 'playing' && progress(t).disputed;
  const flags = [d.unsent && '<span class="tn-warn">Not sent yet, kept on this device</span>', d.problems?.length && "<span class=\"tn-warn\">A change wasn't saved. Open it to see which</span>", !d.counts && '<span>Not in the overall standings</span>'].filter(Boolean).join('');
  return `<li class="te-draft ${t.phase}">
    <button type="button" class="te-open" data-act="draft" data-id="${d.id}">
      <strong>${esc(nameOfDraft(d))}</strong>
      <span class="te-facts">${[d.cube && esc(d.cube.name), FORMAT[t.format], t.phase !== 'setup' && plural(t.players.length, 'player')].filter(Boolean).join(' · ')}</span>
      <span class="te-state">${t.phase === 'setup' && d.startsAt ? `<b>${esc(timeText(d.startsAt))}</b> ` : ''}<b>${esc(stateText(t))}</b>${todoText(t) ? ` <span class="${disputed ? 'tn-warn' : ''}">${todoText(t)}</span>` : ''}
        ${t.phase === 'playing' && hasClock(t) ? `<span class="tn-time" data-clock="${d.id}" role="timer"></span>` : ''}</span>
      ${flags ? `<span class="te-flags">${flags}</span>` : ''}
    </button>
    ${host ? `<details class="tn-more"><summary class="btn btn-ghost btn-sm">More</summary><div class="tn-more-items">
      ${item('edit-draft', 'Name, cube and time')}${item('like-draft', 'Make another like it')}${owner ? item('out-draft', 'Move out of the event') : ''}${owner || t.phase === 'setup' ? item('delete-draft', 'Delete') : ''}</div></details>` : ''}</li>`;
}

function draftsHtml() {
  const { now, next, later, done } = scheduleOf(events.drafts());
  const part = (title, list) => (list.length ? `<section class="te-part"><h3>${title}</h3><ul class="te-drafts">${list.map(draftHtml).join('')}</ul></section>` : '');
  const owner = events.current().role === 'owner';
  const add = hosts() ? `<div class="tn-above te-add"><button type="button" class="btn ${now.length || next.length ? 'btn-secondary' : 'btn-primary'}" data-act="new-draft"><i class="ph ph-plus btn-icon"></i> New draft</button>
    <button type="button" class="btn btn-ghost" data-act="new-vote">Cube vote</button>
    ${owner ? '<button type="button" class="btn btn-ghost" data-act="bring-in">Bring in a tournament</button>' : ''}</div>` : '';
  if (!events.current().drafts.length) {
    if (events.current().votes?.length) return votesHtml() + add + votesHtml(true);
    return `${add}<p class="muted">${hosts() ? 'No drafts yet. Add one now, or put the players on the list first: then each draft picks from it.' : 'No drafts yet. The organizer adds them.'}</p>`;
  }
  return votesHtml() + part('On now', now) + part(next.some((d) => d.startsAt) ? 'Next' : 'Not started', next) + part('Later', later) + add + part('Finished', done) + votesHtml(true);
}

function peopleHtml() {
  const event = events.current();
  const drafts = events.drafts();
  const busy = busyElsewhere(drafts);
  const rows = [...event.players].sort((a, b) => a.gone - b.gone || a.name.localeCompare(b.name)).map((p) => {
    const its = drafts.filter((d) => Object.values(d.who).includes(p.id));
    const note = p.gone ? 'went home' : busy.has(p.id) ? `playing in ${esc(nameOfDraft(busy.get(p.id)))}` : its.length ? `${plural(its.length, 'draft')}` : 'in no draft yet';
    return `<li class="${p.gone ? 'gone' : ''}"><span class="name">${esc(p.name)}<small>${note}</small></span>${hosts() ? `<button type="button" class="btn btn-ghost btn-sm" data-act="person" data-id="${p.id}">Edit</button>` : ''}</li>`;
  }).join('');
  return `<form class="tn-add tn-waiting" data-form="people"><input type="text" class="tn-input" name="names" placeholder="Add a player, or several with commas" autocomplete="off" enterkeyhint="done" aria-label="Players to add">
      <button type="submit" class="btn btn-secondary">Add</button></form>
    ${rows ? `<ul class="tn-people te-people">${rows}</ul><p class="an-note">Two people with the same name? Add a letter or a nickname, so everyone can tell which one is meant.</p>`
    : '<p class="muted">Nobody yet. Everyone who plays in one of the drafts comes on this list, once.</p>'}`;
}

function overall() {
  const drafts = events.drafts();
  return overallHtml(overallStandings(drafts, events.current().players), { left: drafts.filter((d) => !d.counts).map(nameOfDraft) });
}

export function eventHtml() {
  const event = events.current();
  const owner = event.role === 'owner';
  const host = hosts();
  const item = (act, label) => `<button type="button" class="btn btn-ghost" data-act="${act}">${label}</button>`;
  return `<div class="page-header tn-header ${host ? '' : 'compact'}"><h2>${esc(event.name)}${owner ? '' : ` <span class="tn-role">${ROLE_NAMES[event.role]}</span>`}</h2>
      <span class="tn-save" role="status">${events.isOffline() ? '<i class="ph ph-cloud-slash"></i> No connection. You can go on entering results' : ''}</span>
      <div class="tn-header-actions">
        ${host ? `<button type="button" class="btn ${event.shared ? 'btn-secondary' : 'btn-ghost'}" data-act="share-event"><i class="ph ph-qr-code btn-icon"></i> Share${event.shared ? '<span class="tn-on">on</span>' : ''}</button>
        <button type="button" class="btn btn-ghost" data-act="list"><i class="ph ph-list btn-icon"></i> All tournaments</button>` : ''}
        <details class="tn-more"><summary class="btn btn-ghost">More</summary><div class="tn-more-items">
          ${host ? item('event-people', 'Helpers and players') + item('rename-event', 'Rename the event') : item('list', 'All tournaments')}${item('event-activity', 'Activity')}${item('matches', 'My matches')}${owner ? item('delete-event', 'Delete the event') : item('leave-event', 'Stop helping')}</div></details>
      </div></div>
    <div class="tn-tabs" role="tablist">${[['drafts', 'Drafts', 'ph-cards-three'], ['standings', 'Overall', 'ph-ranking'], ['people', `Players${event.players.length ? ` (${event.players.length})` : ''}`, 'ph-users']]
    .map(([id, label, icon]) => `<button type="button" role="tab" data-act="event-tab" data-tab="${id}" aria-selected="${tab === id}" class="${tab === id ? 'active' : ''}"><i class="ph ${icon}"></i> ${label}</button>`).join('')}</div>
    <div role="tabpanel">${tab === 'standings' ? overall() : tab === 'people' ? peopleHtml() : draftsHtml()}</div>`;
}

/** Above a draft: back to its event, and to the others that are on. */
export function eventBarHtml() {
  const event = eventOfDraft();
  if (!event) {
    const only = store.current()?.event;
    return only ? `<nav class="te-bar"><span class="muted">Part of ${esc(only.name)}</span></nav>` : '';
  }
  const others = scheduleOf(events.drafts()).now.filter((d) => d.id !== store.current().id);
  return `<nav class="te-bar" aria-label="Event"><button type="button" class="btn btn-secondary btn-sm" data-act="event"><i class="ph ph-caret-left"></i> ${esc(event.name)}</button>
    ${others.map((d) => `<button type="button" class="btn btn-ghost btn-sm" data-act="draft" data-id="${d.id}">${esc(nameOfDraft(d))}</button>`).join('')}</nav>`;
}

const draftRow = () => events.current().drafts.find((d) => d.id === store.current().id);
/** People at the event who aren't in this draft: [{ id, name, busy: the draft they are playing in }] */
export function notHere(t) {
  if (!eventOfDraft()) return [];
  const busy = busyElsewhere(events.drafts(), store.current().id);
  const names = new Set(t.players.map((p) => nameKey(p.name)));
  return events.current().players.filter((p) => !p.gone && !names.has(nameKey(p.name))).map((p) => ({ ...p, busy: busy.get(p.id) })).sort((a, b) => !!a.busy - !!b.busy || a.name.localeCompare(b.name));
}
/** In a draft's setup: the rest of the event's list, to tap. */
export function pickHtml(t) {
  const people = notHere(t);
  if (!people.length) return '';
  const free = people.filter((p) => !p.busy);
  return `<div class="te-pick"><h4>From the event's list${free.length > 1 ? ` <button type="button" class="btn btn-ghost btn-sm" data-act="add-free">Add ${free.length === people.length ? 'all' : 'the free'} ${free.length}</button>` : ''}</h4>
    <div class="te-names">${people.map((p) => `<button type="button" class="btn btn-secondary btn-sm" data-act="add-person" data-name="${esc(p.name)}">${esc(p.name)}${p.busy ? `<small>playing in ${esc(nameOfDraft(p.busy))}</small>` : ''}</button>`).join('')}</div></div>`;
}
/** In setup: what a draft has besides its own settings, or the cube of a single tournament. */
export function placeHtml() {
  const { cube, event } = store.current();
  const row = eventOfDraft() && draftRow();
  if (!row && !cube) return '';
  const facts = [cube && `Cube: ${esc(cube.name)}`, row?.startsAt && `Starts ${esc(timeText(row.startsAt))}`, cube?.own && cube.feeds && "Results go to the cube's Events", row && !row.counts && 'Not in the overall standings'].filter(Boolean);
  return `<div class="te-place"><p>${facts.join('<br>') || 'No cube or start time set'}</p><button type="button" class="btn btn-secondary btn-sm" data-act="${row ? 'edit-draft' : 'cube'}" ${row ? `data-id="${row.id}"` : ''}>${row || !event ? 'Change' : 'Change the cube'}</button></div>`;
}

/** Asks before somebody is put in two drafts that are both on. True to go on. */
export async function mayStart(t, names = t.players.filter((p) => !p.dropped).map((p) => p.name)) {
  if (!eventOfDraft()) return true;
  const busy = busyElsewhere(events.drafts(), store.current().id);
  const keys = new Set(names.map(nameKey));
  const twice = events.current().players.filter((p) => busy.has(p.id) && keys.has(nameKey(p.name)));
  if (!twice.length) return true;
  const where = [...new Set(twice.map((p) => nameOfDraft(busy.get(p.id))))];
  return confirmDialog({
    title: `${twice.length === 1 ? `${twice[0].name} is` : `${twice.length} players are`} still playing`,
    message: `${twice.length === 1 ? 'They still have' : `${someNames(twice.map((p) => p.name))} still have`} matches to play in ${someNames(where)}, and can't be at two tables at once.`,
    confirmText: 'Go on anyway',
  });
}

// ---- Input ----------------------------------------------------------------------------------

/** Handles a button of the event's page. `page`: { render, openDraft(id), openEvent(id), showList, past() }. False if it isn't one. */
export async function onEventClick(act, btn, page) {
  const id = Number(btn.dataset.id);
  const draft = events.current() && events.drafts().find((d) => d.id === id);
  const { render } = page;
  switch (act) {
    case 'event-tab': tab = btn.dataset.tab; render(); return true;
    case 'share-event': await shareEvent(render); return true;
    case 'event-people':
      await openPeople({ word: 'event', role: () => events.current().role, people: (...args) => events.people(...args), players: () => events.current().players, draft: null });
      return true;
    case 'event-activity': await openActivity(events.activity); return true;
    case 'new-event': openName({ title: 'New event', label: 'Create the event', save: async (name) => { await events.create({ name }); tab = 'drafts'; page.openEvent(); } }); return true;
    case 'rename-event': openName({ title: 'Rename the event', name: events.current().name, label: 'Rename', save: async (name) => { await events.change('', 'PUT', { name }); render(); } }); return true;
    case 'delete-event': openDeleteEvent({ event: { ...events.current(), drafts: events.current().drafts.length }, done: page.showList }); return true;
    case 'leave-event':
      if (events.drafts().some((d) => d.unsent)) throw new Error('Some changes are still waiting to be sent. Try again when you have a connection');
      if (await confirmDialog({ title: `Stop helping with ${events.current().name}?`, message: "You can't open it or its drafts any more after this, unless its owner invites you again.", confirmText: 'Stop helping' })) {
        await events.leave();
        await page.showList();
      }
      return true;
    case 'new-draft': await openDraft({ done: page.openDraft }); return true;
    case 'like-draft': await openDraft({ like: draft, samePeople: true, done: page.openDraft }); return true;
    case 'edit-draft': await openDraft({ draft, done: async () => { await store.pull(); render(); } }); return true;
    case 'out-draft': openMoveOut({ draft, done: () => { showToast(`${nameOfDraft(draft)} is a tournament of its own now`); render(); } }); return true;
    case 'delete-draft':
      if (await confirmDialog({ title: `Delete ${nameOfDraft(draft)}?`, message: `${draft.data.phase === 'setup' ? 'It has no results yet.' : 'Its results go with it, also from the overall standings.'} Players who linked their account keep their own matches.`, confirmText: 'Delete', danger: true })) {
        await store.remove(id);
        await events.load(events.current().id);
        render();
      }
      return true;
    case 'person': openPlayer({ person: events.person(id), done: render }); return true;
    case 'bring-in': {
      const rows = (await page.past()).filter((t) => t.role === 'owner' && !t.event).map((t) => ({ id: t.id, name: t.name || 'Tournament', note: `${plural(t.players, 'player')}, ${new Date(`${t.created_at.replace(' ', 'T')}Z`).toLocaleDateString([], { month: 'short', day: 'numeric' })}` }));
      if (!rows.length) { showToast('You have no single tournaments to bring in', 'info'); return true; }
      openChoice({
        title: 'Bring in a tournament', note: 'It can be running, or finished long ago.', rows,
        pick: async (picked) => {
          const row = await store.ask(`/tournaments/${picked.id}`);
          await openMoveIn({ tournament: { id: row.id, name: row.data.name, data: row.data }, done: render });
        },
      });
      return true;
    }
    case 'move-in': {
      const tournament = { id: await store.stored(), name: store.current().data.name, data: store.current().data };
      const rows = (await events.list()).filter((e) => e.role === 'owner').map((e) => ({ id: e.id, name: e.name, note: `${plural(e.drafts, 'draft')}, ${plural(e.players, 'player')}` }));
      openChoice({
        title: 'Move into an event', note: 'An event holds several drafts, with one list of players, one link and overall standings.', rows, create: true,
        pick: async (picked) => {
          if (picked.name) await events.create(picked);
          else await events.load(picked.id);
          await openMoveIn({ tournament, done: async () => { await store.pull(); render(); } });
        },
      });
      return true;
    }
    default: return false;
  }
}

export async function onEventSubmit(form, render) {
  const names = form.elements.names.value.split(/[,;\n]/).map((n) => n.trim()).filter(Boolean);
  if (!names.length) return;
  const { skipped } = await events.change('/players', 'POST', { names });
  form.elements.names.value = '';
  if (skipped.length) showToast(`Already on the list: ${skipped.join(', ')}`, 'info');
  render();
  document.querySelector('#tournament-page [name="names"]')?.focus();
}
