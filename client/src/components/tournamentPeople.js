/**
 * Who else is in a tournament: its helpers and players' accounts, and the list of who changed what.
 * An invitation shows as waiting whether or not the username exists; see tournamentPeopleService.js.
 */
import { esc } from '../utils/escape.js';
import * as store from '../services/tournamentStore.js';
import { confirmDialog, showToast } from '../utils/ui.js';
import { openDialogs } from './tournamentDialogs.js';

export const ROLE_NAMES = { owner: 'Organizer', co: 'Co-organizer', judge: 'Judge', player: 'Player' };

/**
 * A dialog about something that changes while it's open. `load()` fetches it, `html(state)` draws it,
 * `act(what, el, state)` handles a [data-do] button, a changed select, or a form that was sent, and
 * may return the new state. What's being typed stays when it is drawn again.
 */
async function openLive({ label, load, html, act }) {
  let state = await load();
  const overlay = document.createElement('div');
  overlay.className = 'modal';
  overlay.innerHTML = `<div class="modal-content modal-sm tn-share tn-dialog" role="dialog" aria-label="${label}"></div>`;
  const box = overlay.firstChild;
  const draw = (clear = null) => {
    const typed = [...box.querySelectorAll('[name]')].filter((el) => el.name !== clear).map((el) => [el.name, el.value]);
    const { scrollTop } = box;
    const at = document.activeElement?.name;
    box.innerHTML = `${html(state)}<div class="tn-share-foot"><span></span><button type="button" class="btn btn-secondary" data-do="close">Done</button></div>`;
    for (const [name, value] of typed) {
      const el = box.querySelector(`[name="${name}"]`);
      if (el && (el.tagName !== 'SELECT' || [...el.options].some((o) => o.value === value))) el.value = value;
    }
    if (at) box.querySelector(`[name="${at}"]`)?.focus({ preventScroll: true });
    box.scrollTop = scrollTop;
  };
  const watch = setInterval(async () => {
    if (document.visibilityState !== 'visible') return;
    const before = state;
    const next = await load(state).catch(() => null);
    if (next && overlay.isConnected && state === before && JSON.stringify(next) !== JSON.stringify(state)) { state = next; draw(); }
  }, 5000);
  const close = () => {
    clearInterval(watch);
    openDialogs.delete(close);
    document.removeEventListener('keydown', onKey);
    overlay.remove();
  };
  const onKey = (e) => { if (e.key === 'Escape' && !document.querySelector('.confirm-dialog')) close(); };
  const run = async (what, el, clear) => {
    try {
      const next = await act(what, el, state);
      if (next) { state = next; draw(clear); }
    } catch (error) {
      if (overlay.isConnected) draw();
      showToast(error.status ? error.message : 'No connection. Try again in a moment', 'error');
    }
  };
  openDialogs.add(close);
  document.addEventListener('keydown', onKey);
  overlay.addEventListener('submit', (e) => {
    e.preventDefault();
    run(e.target.dataset.form, e.target, e.target.dataset.clear);
  });
  overlay.addEventListener('change', (e) => { if (e.target.dataset.do) run(e.target.dataset.do, e.target); });
  overlay.addEventListener('click', (e) => {
    const el = e.target.closest('button[data-do]');
    if (e.target === overlay || el?.dataset.do === 'close') close();
    else if (el) run(el.dataset.do, el);
  });
  document.body.appendChild(overlay);
  draw();
}

const roles = (picked, attributes) => `<select ${attributes}>${['judge', 'co'].map((r) => `<option value="${r}" ${r === picked ? 'selected' : ''}>${ROLE_NAMES[r]}</option>`).join('')}</select>`;

/** The open tournament's people, for openPeople. A draft's players are linked on its event's page. */
export const tournamentPeople = {
  word: 'tournament', role: () => store.role(), people: (...args) => store.people(...args), players: () => store.current().data.players,
  get draft() { return store.current().event; },
};

/** `of` says whose: { word, role(), people(method, body, path), players() -> [{ id, name }], draft: its event, if it's a draft }. */
export function openPeople(of = tournamentPeople) {
  let sent = null; // the invitation just sent: { form, name }
  const players = () => of.players();
  const { word, draft } = of;
  const note = (form) => (sent?.form === form ? `<p class="tn-sent" role="status">Sent. If ${esc(sent.name)} has an account here, it's waiting on their Tournament page. It counts once they accept.</p>` : '');
  return openLive({
    label: 'Helpers and players',
    load: () => of.people(),
    html: (state) => {
      const owner = of.role() === 'owner';
      const helpers = state.helpers.map((h) => `<li><span class="name">${esc(h.name)}${h.waiting ? '<small>hasn\'t accepted yet</small>' : ''}</span>
        ${owner ? `${roles(h.role, `data-do="role" data-id="${h.id}" aria-label="What ${esc(h.name)} may do"`)}<button type="button" class="btn btn-ghost btn-sm" data-do="remove" data-id="${h.id}">Remove</button>`
    : `<span class="muted">${ROLE_NAMES[h.role]}</span>`}</li>`).join('');
      const names = new Map(players().map((p) => [p.id, p.name]));
      const linked = state.players.filter((p) => names.has(p.player));
      const free = players().filter((p) => !linked.some((l) => l.player === p.id && !l.waiting));
      return `<h2>${draft ? 'Helpers for this draft' : 'Helpers and players'}</h2>
        ${draft ? `<p class="muted">Whoever helps with ${esc(draft.name)} helps here too. Someone you invite here can open this draft and nothing else.</p>` : ''}
        <section><h3>Helpers</h3>
          ${helpers ? `<ul class="tn-people">${helpers}</ul>` : `<p class="muted">${owner ? 'Nobody yet.' : 'None.'}</p>`}
          ${owner ? `<form class="tn-ask" data-form="helper" data-clear="helper">
            <input type="text" class="tn-input" name="helper" placeholder="Their username" aria-label="Username of the helper" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="60" required>
            ${roles('judge', 'class="tn-input" name="helper-role" aria-label="What they may do"')}<button type="submit" class="btn btn-primary">Invite</button></form>${note('helper')}` : ''}
          <p class="muted">A judge enters results, adds late players, drops players and runs the rounds and the clock. A co-organizer can do everything except delete the ${word} and choose helpers.${word === 'event' ? ' Both can do that in every draft.' : ''}</p>
        </section>
        ${draft ? '' : `<section><h3>Players' accounts</h3>
          <p class="muted">A player who links their Deck Lotus account keeps their matches in their own history. They can do it on the shared page, or you can ask them here.</p>
          ${linked.length ? `<ul class="tn-people">${linked.map((p) => `<li><span class="name">${esc(names.get(p.player))}<small>${p.waiting ? `asked ${esc(p.name)}, no answer yet` : `linked to ${esc(p.name)}`}</small></span>
            <button type="button" class="btn btn-ghost btn-sm" data-do="unlink" data-id="${p.id}">${p.waiting ? 'Take back' : 'Unlink'}</button></li>`).join('')}</ul>` : ''}
          ${free.length ? `<form class="tn-ask" data-form="player" data-clear="account">
            <select class="tn-input" name="player" aria-label="Player">${free.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select>
            <input type="text" class="tn-input" name="account" placeholder="Their username" aria-label="Username of the player" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="60" required>
            <button type="submit" class="btn btn-secondary">Ask</button></form>${note('player')}` : ''}
        </section>`}`;
    },
    act: async (what, el, state) => {
      const { id } = el.dataset;
      const person = [...state.helpers, ...state.players].find((p) => p.id === Number(id));
      switch (what) {
        case 'helper': case 'player': {
          const fields = el.elements;
          const name = fields[what === 'helper' ? 'helper' : 'account'].value.trim();
          const next = await of.people('POST', what === 'helper' ? { role: fields['helper-role'].value, name } : { role: 'player', player: Number(fields.player.value), name });
          const waits = next.helpers.concat(next.players).some((p) => p.waiting && p.name.toLowerCase() === name.replace(/^@/, '').toLowerCase());
          sent = waits ? { form: what, name } : null;
          return next;
        }
        case 'role': return of.people('PUT', { role: el.value }, `/${id}`);
        case 'remove':
          if (!person.waiting && !(await confirmDialog({
            title: `Remove ${person.name}?`, confirmText: 'Remove', danger: true,
            message: `They can't open this ${word} ${word === 'event' ? 'or its drafts ' : ''}any more, at once. What they entered stays. Changes they made offline and haven't sent yet are lost.`,
          }))) return null;
          sent = null;
          return of.people('DELETE', undefined, `/${id}`);
        case 'unlink': sent = null; return of.people('DELETE', undefined, `/${id}`);
        default: return null;
      }
    },
  });
}

/** `load(before)` fetches it: the open tournament's, or an event's with all its drafts. */
export function openActivity(fetchLines = store.activity) {
  const day = (at) => new Date(at).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
  const time = (at) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return openLive({
    label: 'Activity',
    // Once earlier lines are shown it stays as it is, so nothing moves while it's being read
    load: async (state) => (state?.lines.length > 50 ? state : fetchLines()),
    html: ({ lines, more }) => {
      let last = null;
      const rows = lines.map((l) => {
        const heading = day(l.at) === last ? '' : `<li class="day">${last = day(l.at)}</li>`;
        return `${heading}<li><time>${time(l.at)}</time><div><strong>${esc(l.who)}</strong> <span class="muted">${ROLE_NAMES[l.role]}${l.draft ? `, ${esc(l.draft)}` : ''}</span><p>${esc(l.text)}</p></div></li>`;
      }).join('');
      return `<h2>Activity</h2><p class="muted">Results, rounds, players and settings, newest first. Players can't see this.</p>
        ${rows ? `<ol class="tn-activity">${rows}</ol>` : '<p>Nothing has happened yet.</p>'}
        ${more ? '<button type="button" class="btn btn-secondary" data-do="earlier">Show earlier</button>' : ''}`;
    },
    act: async (what, el, state) => {
      if (what !== 'earlier') return null;
      const next = await fetchLines(state.lines.at(-1).id);
      return { lines: [...state.lines, ...next.lines], more: next.more };
    },
  });
}
