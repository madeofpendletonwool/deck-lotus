/**
 * What the organizer decides about an event, each in a dialog: a draft and its cube and time, a player, a tournament
 * that moves in or out. All of it needs a connection, so nothing closes before the server has said yes.
 */
import { esc } from '../utils/escape.js';
import api from '../services/api.js';
import * as store from '../services/tournamentStore.js';
import * as events from '../services/eventStore.js';
import { showToast } from '../utils/ui.js';
import { foot, openDialogs, toggle } from './tournamentDialogs.js';
import { busyElsewhere, proposeMatches } from '../../../shared/event.js';
import { listNames } from '../../../shared/teams.js';

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const nameOfDraft = (d) => d.data.name || 'Draft';

/**
 * A form that stays as it is while it's open. `sync(elements, form)` follows what is chosen, `submit(elements, what)`
 * sends it (`what`: the button's data-do, or 'submit'); it closes unless that says 'stay' or fails.
 */
export function formDialog({ label, html, sync = null, submit }) {
  const overlay = document.createElement('div');
  overlay.className = 'modal';
  overlay.innerHTML = `<form class="modal-content modal-sm tn-share tn-dialog" role="dialog" aria-label="${esc(label)}">${html}</form>`;
  const form = overlay.firstChild;
  const close = () => {
    document.removeEventListener('keydown', onKey);
    openDialogs.delete(close);
    overlay.remove();
  };
  const onKey = (e) => { if (e.key === 'Escape' && !document.querySelector('.confirm-dialog')) close(); };
  const run = async (what) => {
    const buttons = [...form.querySelectorAll('button:not(:disabled)')];
    buttons.forEach((b) => { b.disabled = true; });
    try {
      if (await submit(form.elements, what) !== 'stay') close();
    } catch (error) {
      showToast(error.status || error.name === 'Error' ? error.message : 'No connection. Try again in a moment', 'error');
    }
    buttons.forEach((b) => { b.disabled = false; });
    if (form.isConnected) sync?.(form.elements, form);
  };
  openDialogs.add(close);
  document.addEventListener('keydown', onKey);
  form.addEventListener('submit', (e) => { e.preventDefault(); run('submit'); });
  form.addEventListener('change', () => sync?.(form.elements, form));
  overlay.addEventListener('click', (e) => {
    const what = e.target === overlay ? 'close' : e.target.closest('button[data-do]')?.dataset.do;
    if (what === 'close') close();
    else if (what) run(e.target.closest('button[data-do]').dataset.value ?? what);
  });
  document.body.appendChild(overlay);
  sync?.(form.elements, form);
  return form;
}

export const field = (label, control, note = '') => `<label class="tn-field"><span>${label}</span>${control}${note ? `<small>${note}</small>` : ''}</label>`;
export const text = (name, value, rest = '') => `<input type="text" class="tn-input" name="${name}" value="${esc(value)}" autocomplete="off" ${rest}>`;
export const select = (name, options, chosen) => `<select class="tn-input" name="${name}">${options.map(([value, label]) => `<option value="${esc(value)}" ${String(value) === String(chosen) ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select>`;
export const show = (form, name, on) => { const el = form.querySelector(`[data-part="${name}"]`); if (el) el.hidden = !on; };

// ---- Cubes ----------------------------------------------------------------------------------

export const ownCubes = () => api.getDecks().then((r) => (r.decks ?? r).filter((d) => d.format === 'cube')).catch(() => []);

/** The cube fields: the event's cubes, this account's own (only the owner of what is played may use those), or any name. */
function cubeFields({ cube, listed, own }) {
  const mine = own.filter((d) => !listed.some((c) => c.deck === d.id));
  const options = [['', 'None'], ...listed.map((c) => [`id:${c.id}`, c.name]), ...mine.map((d) => [`deck:${d.id}`, `${d.name} (yours)`]), ['other', 'Another cube…']];
  const chosen = !cube ? '' : listed.some((c) => c.id === cube.id) ? `id:${cube.id}` : cube.deck ? `deck:${cube.deck}` : 'other';
  return `${field('Cube', select('cube', options, chosen))}
    <div data-part="other">${field('Its name', text('cubeName', chosen === 'other' ? cube.name : '', 'maxlength="80" placeholder="Zoe\'s vintage cube"'))}</div>
    <div data-part="feeds">${toggle('feeds', cube?.feeds ?? true, "Add the results to this cube's Events", 'Players and matches, for its win rates. Add deck lists there whenever you like.')}</div>`;
}
const isOwn = (value, listed) => value.startsWith('deck:') || !!listed.find((c) => `id:${c.id}` === value)?.own;
function syncCube(elements, form, listed) {
  show(form, 'other', elements.cube.value === 'other');
  show(form, 'feeds', isOwn(elements.cube.value, listed));
}
function readCube({ cube, cubeName, feeds }, listed) {
  const [kind, id] = cube.value.split(':');
  if (cube.value === 'other' && !cubeName.value.trim()) { cubeName.focus(); throw new Error('Type the name of the cube'); }
  return { cube: !kind ? null : kind === 'id' ? { id: Number(id) } : kind === 'deck' ? { deckId: Number(id) } : { name: cubeName.value.trim() }, ...(isOwn(cube.value, listed) && { feeds: feeds.checked }) };
}

/** The cube of a tournament that isn't in an event. */
export async function openCube({ done }) {
  const { cube, role } = store.current();
  const own = role && role !== 'owner' ? [] : await ownCubes();
  const listed = cube && !cube.deck ? [cube] : [];
  formDialog({
    label: 'Cube',
    html: `<h2>Cube</h2><p class="muted">What is being drafted, if it's a cube.</p>${cubeFields({ cube, listed, own })}${foot('Save')}`,
    sync: (elements, form) => syncCube(elements, form, listed),
    submit: async (elements) => { await store.setCube(readCube(elements, listed)); done(); },
  });
}

// ---- Drafts ---------------------------------------------------------------------------------

/** 2026-06-05T19:30, as a datetime field has it. */
export const toField = (ms) => (ms ? new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '');
const FORMATS = [['swiss', 'Swiss rounds'], ['single', 'Single elimination'], ['team', 'Team draft (3 against 3)']];

/** `draft`: the one to change. `like`: the one to make another of. Neither: a new one. `done(id)` gets the draft's id. */
export async function openDraft({ draft = null, like = null, samePeople = false, done }) {
  const event = events.current();
  const from = draft ?? like;
  const own = event.role === 'owner' ? await ownCubes() : [];
  const all = events.drafts();
  const busy = busyElsewhere(all, draft?.id);
  const here = event.players.filter((p) => !p.gone);
  const free = here.filter((p) => !busy.has(p.id));
  /** Who can be put in at once: [value, label, people] */
  const groups = [
    ['none', 'Pick them next', []],
    ...(here.length ? [['all', `Everyone (${here.length})`, here.map((p) => p.id)]] : []),
    ...(busy.size && free.length ? [['free', `Everyone who isn't playing now (${free.length})`, free.map((p) => p.id)]] : []),
    ...all.filter((d) => d.data.players.length).map((d) => {
      const people = d.data.players.map((p) => d.who[p.id]).filter((id) => here.some((p) => p.id === id));
      return [`d${d.id}`, `The same as ${nameOfDraft(d)} (${people.length})`, people];
    }),
  ];
  const ref = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
  const title = draft ? 'Edit the draft' : like ? `Another one like ${esc(nameOfDraft(like))}` : 'New draft';
  formDialog({
    label: draft ? 'Edit the draft' : 'New draft',
    html: `<h2>${title}</h2>
      ${field('Name', text('name', draft?.data.name ?? (like ? '' : `Draft ${event.drafts.length + 1}`), `maxlength="80" placeholder="${esc(like ? nameOfDraft(like) : 'Saturday morning')}"`))}
      ${cubeFields({ cube: from?.cube, listed: event.cubes, own })}
      ${field('Starts', `<input type="datetime-local" class="tn-input" name="startsAt" value="${toField(draft?.startsAt)}">`, 'If you know already. It shows on the schedule.')}
      ${draft ? '' : `${field('Format', select('format', FORMATS, from?.data.format ?? 'swiss'))}
        ${field('Players', select('people', groups.map(([value, label]) => [value, label]), samePeople ? `d${like.id}` : 'none'))}
        <p class="tn-why" data-part="busy" role="status"></p>`}
      ${toggle('counts', from?.counts ?? true, 'Count it in the overall standings', 'Off: it stays on the schedule, but earns no points there.')}
      ${foot(draft ? 'Save' : 'Add the draft')}`,
    sync: (elements, form) => {
      syncCube(elements, form, event.cubes);
      if (draft) return;
      const playing = (groups.find(([value]) => value === elements.people.value)?.[2] ?? []).filter((id) => busy.has(id)).map((id) => events.person(id).name);
      show(form, 'busy', playing.length);
      form.querySelector('[data-part="busy"]').textContent = playing.length ? `${someNames(playing)} ${playing.length === 1 ? 'is' : 'are'} still playing in another draft.` : '';
    },
    submit: async (elements) => {
      const at = elements.startsAt.value ? new Date(elements.startsAt.value).getTime() : null;
      const body = { name: elements.name.value.trim(), startsAt: at, counts: elements.counts.checked, day: new Date().toLocaleDateString('sv'), ...readCube(elements, event.cubes) };
      if (draft) {
        await events.change(`/drafts/${draft.id}`, 'PUT', body);
        done(draft.id);
        return;
      }
      if (!body.name && like) body.name = nameOfDraft(like);
      const people = groups.find(([value]) => value === elements.people.value)[2];
      done((await events.change('/drafts', 'POST', { ...body, ref, format: elements.format.value, people, ...(like && { like: like.id }) })).draft);
    },
  });
}
/** 'Ann, Bob and 4 others' */
export const someNames = (names) => (names.length > 4 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} others` : listNames(names));

/** `leaving` is the draft. Its own link and helpers decide what changes for others, so say it here. */
export function openMoveOut({ draft, done }) {
  const inIt = new Set(Object.values(draft.who));
  const elsewhere = new Set(events.current().drafts.filter((d) => d.id !== draft.id).flatMap((d) => Object.values(d.who)));
  const only = [...inIt].filter((id) => !elsewhere.has(id)).map((id) => events.person(id)?.name).filter(Boolean);
  formDialog({
    label: 'Move out of the event',
    html: `<h2>Move ${esc(nameOfDraft(draft))} out?</h2>
      <p>It becomes a tournament of its own, with all its matches and its activity.</p>
      <ul class="tn-effects"><li>Its results leave the overall standings.</li>
        <li>The event's helpers can't open it any more.</li>
        <li>${draft.shared ? 'Its own link goes on working, for the phones that picked a name here too.' : "The event's link stops showing it. You can turn on a link of its own afterwards."}</li>
        <li>Accounts stay linked, so it stays in players' match histories.</li></ul>
      ${only.length ? toggle('forget', false, `Take ${plural(only.length, 'player')} off the event's list`, `In no other draft: ${esc(someNames(only))}.`) : ''}
      ${foot('Move it out')}`,
    submit: async (elements) => { await events.change(`/drafts/${draft.id}/out`, 'POST', { forget: !!elements.forget?.checked }); done(); },
  });
}

/** Choose what moves where: `rows` are { id, name, note }. `create` adds a field for a new event. */
export function openChoice({ title, note = '', rows, create = false, pick }) {
  formDialog({
    label: title,
    html: `<h2>${title}</h2>${note ? `<p class="muted">${note}</p>` : ''}
      ${rows.length ? `<ul class="tn-choice">${rows.map((r) => `<li><button type="button" class="btn btn-secondary" data-do="pick" data-value="${r.id}"><strong>${esc(r.name)}</strong><span>${esc(r.note)}</span></button></li>`).join('')}</ul>` : ''}
      ${create ? field(rows.length ? 'Or a new event' : 'Name of the event', text('name', '', 'maxlength="80" placeholder="Spring cube weekend"')) : ''}
      <div class="tn-share-foot"><button type="button" class="btn btn-ghost" data-do="close">Cancel</button>${create ? '<button type="submit" class="btn btn-primary">Next</button>' : '<span></span>'}</div>`,
    submit: async (elements, what) => {
      if (what !== 'submit') return pick({ id: Number(what) });
      const name = elements.name?.value.trim();
      if (!name) { elements.name?.focus(); throw new Error('Give the event a name'); }
      return pick({ name });
    },
  });
}

/** `tournament`: { id, name, data }, stored and with nothing unsent. The open event is where it goes. */
export async function openMoveIn({ tournament, done }) {
  const event = events.current();
  const { players } = tournament.data;
  const [link, its, helpers] = await Promise.all([store.ask(`/tournaments/${tournament.id}/share`), store.ask(`/tournaments/${tournament.id}/people`), events.people()]);
  const rows = proposeMatches(players, event.players).sort((x, y) => (y.maybe != null) - (x.maybe != null));
  const on = (list) => list.helpers.filter((h) => !h.waiting);
  const [gain, stay, asked] = [on(helpers), on(its).filter((h) => !on(helpers).some((x) => x.name === h.name)), helpers.helpers.filter((h) => h.waiting)];
  const linked = its.players.filter((p) => !p.waiting).length;
  const names = (list) => esc(listNames(list.map((h) => h.name)));
  const effects = [
    'All its matches, its clock and its activity come along, and it goes on where it is.',
    link.token && "Its own link keeps working and shows this draft only. The event's link shows all of them.",
    link.picked.length && `${plural(link.picked.length, 'phone')} that picked a name ${link.picked.length === 1 ? 'keeps' : 'keep'} it, for the whole event.`,
    linked && `${plural(linked, 'linked account')} ${linked === 1 ? 'is' : 'are'} linked for all drafts of the event.`,
    gain.length ? `<strong>${names(gain)} ${gain.length === 1 ? 'helps' : 'help'} with the event, so ${gain.length === 1 ? 'gets' : 'they get'} into this tournament too</strong>, with the same role.` : 'Nobody else gets access to it: the event has no other helpers.',
    asked.length && `${names(asked)} ${asked.length === 1 ? 'was' : 'were'} asked to help with the event, and ${asked.length === 1 ? 'gets' : 'get'} in on saying yes.`,
    stay.length && `${names(stay)} ${stay.length === 1 ? 'helps' : 'help'} with this tournament and ${stay.length === 1 ? 'goes' : 'go'} on doing so, in this draft only.`,
  ].filter(Boolean);
  const people = [...event.players].sort((a, b) => a.name.localeCompare(b.name));
  formDialog({
    label: 'Move into the event',
    html: `<h2>Move ${esc(tournament.name || 'this tournament')} into ${esc(event.name)}</h2>
      <ul class="tn-effects">${effects.map((e) => `<li>${e}</li>`).join('')}</ul>
      ${people.length && rows.length ? `<section><h3>Who is who?</h3><p class="muted">The same name is the same person. Correct it if that's wrong. You can also do it later, on the Players tab.</p>
        <ul class="tn-who">${rows.map((r) => `<li ${r.maybe != null ? 'class="maybe"' : ''}><label><span>${esc(r.name)}${r.maybe != null ? `<small>Is this ${esc(events.person(r.maybe).name)}?</small>` : ''}</span>
          ${select(`who${r.player}`, [['', 'Someone new'], ...people.map((p) => [p.id, p.name])], r.person ?? '')}</label></li>`).join('')}</ul></section>` : ''}
      ${toggle('counts', true, 'Count it in the overall standings', 'You can change this later.')}
      ${foot('Move it in')}`,
    submit: async (elements) => {
      const who = players.map((p) => ({ player: p.id, person: Number(elements[`who${p.id}`]?.value) || null }));
      await events.change(`/drafts/${tournament.id}/in`, 'POST', { who, counts: elements.counts.checked, helpers: gain.map((h) => h.id) });
      done(tournament.id);
    },
  });
}

// ---- Players and the event itself -----------------------------------------------------------

export function openPlayer({ person, done }) {
  const all = events.drafts();
  const mine = all.filter((d) => Object.values(d.who).includes(person.id));
  const at = (phase) => mine.filter((d) => d.data.phase === phase).map(nameOfDraft);
  const [playing, waiting, started] = [busyElsewhere(all).get(person.id), at('setup'), mine.some((d) => d.data.phase !== 'setup')];
  const others = events.current().players.filter((p) => p.id !== person.id).sort((a, b) => a.name.localeCompare(b.name));
  const leaving = [playing && `They're dropped from ${esc(nameOfDraft(playing))}.`, waiting.length && `They're taken out of ${esc(someNames(waiting))}.`].filter(Boolean).join(' ');
  formDialog({
    label: person.name,
    html: `<h2>${esc(person.name)}</h2>
      ${field('Name', text('name', person.name, 'maxlength="40"'), 'Changes in every draft.')}
      ${toggle('gone', person.gone, 'Went home', `${leaving || 'They stay in the standings.'} Coming back? Turn it off, and add them to a draft.`)}
      ${others.length ? field('On the list twice?', select('into', [['', 'No'], ...others.map((p) => [p.id, `Same person as ${p.name}`])], ''), 'The other one takes over the drafts, phone and account.') : ''}
      ${started ? '' : '<button type="button" class="btn btn-ghost" data-do="remove">Remove from the event</button>'}
      ${foot('Save')}`,
    submit: async (elements, what) => {
      const path = `/players/${person.id}`;
      if (what === 'remove') await events.change(path, 'DELETE');
      else if (elements.into?.value) await events.change(`${path}/merge`, 'POST', { into: Number(elements.into.value) });
      else await events.change(path, 'PUT', { name: elements.name.value, ...(elements.gone.checked !== person.gone && { gone: elements.gone.checked }) });
      done();
    },
  });
}

export function openName({ title, name = '', label, save }) {
  formDialog({
    label: title,
    html: `<h2>${title}</h2>${name ? '' : '<p class="muted">Several drafts with one list of players, one link for their phones, and overall standings. For a single draft, a tournament is all you need.</p>'}
      ${field('Name', text('name', name, 'maxlength="80" placeholder="Spring cube weekend"'))}${foot(label)}`,
    submit: async ({ name: input }) => {
      if (!input.value.trim()) { input.focus(); throw new Error('Give the event a name'); }
      await save(input.value.trim());
    },
  }).elements.name.focus();
}

export function openDeleteEvent({ event, done }) {
  formDialog({
    label: 'Delete the event',
    html: `<h2>Delete ${esc(event.name)}?</h2><p>Its link, its list of players and the overall standings go, for good. Players who linked their account keep their own matches, and your cubes keep their Events.</p>
      ${event.drafts ? toggle('keep', true, `Keep its ${event.drafts === 1 ? 'draft' : `${event.drafts} drafts`}`, 'As single tournaments, under All tournaments. Off: they are deleted too.') : ''}
      <div class="tn-share-foot"><button type="button" class="btn btn-ghost" data-do="close">Cancel</button><button type="submit" class="btn btn-danger">Delete the event</button></div>`,
    submit: async (elements) => { await events.remove(event.id, !!elements.keep?.checked); done(); },
  });
}
