/** The dialogs of a cube vote: setting it up, what somebody wants to play, and what to do with a player or a pod. */
import { esc } from '../utils/escape.js';
import * as events from '../services/eventStore.js';
import { showToast } from '../utils/ui.js';
import { field, formDialog, ownCubes, select, show, text, toField } from './eventDialogs.js';
import { foot, toggle } from './tournamentDialogs.js';
import { rankingHtml, tapAvoid, tapRank } from './rankViews.js';
import { MAX_CHOICES, MAX_SEATS, MAX_TABLES, choiceOf } from '../../../shared/cubeVote.js';

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const ordinal = (n) => `${n}${n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
export const nameOfVote = (v) => v.name || 'Cube vote';
/** What getting a cube means to someone, in a word or two. */
export const wordOf = (c) => ({ ranked: `${ordinal(c.place)} choice`, avoid: 'avoids it', unranked: 'not ranked', any: 'ranked nothing' })[c.kind];

/** `vote`: the one to change; null for a new one. `done(id)` gets the vote's id. */
export async function openVote({ vote = null, done }) {
  const event = events.current();
  const owner = event.role === 'owner';
  const own = owner ? await ownCubes() : [];
  const from = vote ?? event.votes.at(-1);
  const locked = vote?.state === 'published';
  // { key: what the select calls it, name, tables, seats }
  let cubes = (from?.cubes ?? []).map((c) => ({ key: `id:${c.id}`, name: c.name, tables: c.tables, seats: c.seats }));
  const listed = event.cubes.map((c) => [`id:${c.id}`, c.name]);
  const mine = own.filter((d) => !event.cubes.some((c) => c.deck === d.id)).map((d) => [`deck:${d.id}`, `${d.name} (yours)`]);
  const ref = Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => b.toString(16).padStart(2, '0')).join('');
  const count = Array.from({ length: MAX_TABLES }, (_, i) => [i + 1, i ? `${i + 1} tables` : '1 table']);
  const seats = Array.from({ length: MAX_SEATS - 1 }, (_, i) => MAX_SEATS - i).map((n) => [n, `${n} a table`]);
  const cubesHtml = () => `${cubes.length ? `<ul class="cv-choices">${cubes.map((c, i) => `<li><strong>${esc(c.name)}</strong><button type="button" class="btn btn-ghost btn-sm" data-do="drop" data-value="drop:${i}" aria-label="Remove ${esc(c.name)}">Remove</button>
        ${select(`tables${i}`, count, c.tables)}${select(`seats${i}`, seats, c.seats)}</li>`).join('')}</ul>` : ''}
    ${cubes.length < MAX_CHOICES ? select('add', [['', cubes.length ? 'Add another cube…' : 'Add a cube…'], ...[...listed, ...mine].filter(([key]) => !cubes.some((c) => c.key === key)), ['other', 'One that isn\'t in this list…']], '') : ''}
    <div class="tn-add cv-other" data-part="other" hidden><input type="text" class="tn-input" name="cubeName" maxlength="80" placeholder="Name of the cube" aria-label="Name of the cube"><button type="button" class="btn btn-secondary" data-do="named">Add</button></div>`;
  const people = event.players.filter((p) => !p.gone).length;
  const { settings } = from ?? { settings: { format: 'swiss', timerMinutes: 50, counts: true, feeds: true } };
  const draw = (form) => { form.querySelector('[data-part="cubes"]').innerHTML = cubesHtml(); };
  const read = (elements) => cubes.forEach((c, i) => { c.tables = Number(elements[`tables${i}`]?.value ?? c.tables); c.seats = Number(elements[`seats${i}`]?.value ?? c.seats); });
  const add = (key, name) => cubes.push({ key, name, tables: 1, seats: MAX_SEATS });
  const typed = (elements) => {
    const name = elements.cubeName?.value.trim();
    if (!name) return false;
    if (cubes.some((c) => c.name.toLowerCase() === name.toLowerCase())) throw new Error(`${name} is there already`);
    add(null, name);
    return true;
  };
  const form = formDialog({
    label: vote ? 'Change the cube vote' : 'New cube vote',
    html: `<h2>${vote ? 'Change the cube vote' : 'New cube vote'}</h2>
      ${vote ? '' : '<p class="muted">Players rank the cubes on their phones, and Deck Lotus makes the pods.</p>'}
      ${field('Name', text('name', vote?.name ?? '', 'maxlength="60" placeholder="Saturday morning"'))}
      ${locked ? '' : `<section><h3>Cubes to choose from</h3><p class="muted">With how many tables there can be of each, and how many players fit at one.</p><div class="cv-cubes" data-part="cubes">${cubesHtml()}</div></section>`}
      ${field('Starts', `<input type="datetime-local" class="tn-input" name="startsAt" value="${toField(vote?.startsAt)}">`, 'If you know already.')}
      ${vote || !people ? '' : toggle('everyone', false, `Sign up everyone on the list (${people})`, 'Off: whoever votes is signed up, and you can add others.')}
      ${locked ? '' : `<details class="cv-more"><summary class="btn btn-ghost">More settings</summary><div>
        ${toggle('self', vote?.self ?? true, "Players can add their own name", "If they aren't on the event's list yet.")}
        ${field('Format of the drafts', select('format', [['swiss', 'Swiss rounds'], ['single', 'Single elimination']], settings.format))}
        ${field('Minutes per round', `<input type="number" class="tn-input" name="timerMinutes" min="1" max="600" inputmode="numeric" value="${settings.timerMinutes}">`)}
        ${toggle('counts', settings.counts, 'Count them in the overall standings', 'You can change this for each draft later.')}
        ${owner ? toggle('feeds', settings.feeds, "Add the results to your cubes' Events", 'Only for the cubes that are yours.') : ''}</div></details>`}
      ${foot(vote ? 'Save' : 'Open voting')}`,
    sync: (elements, dialog) => {
      if (locked) return;
      read(elements);
      const chosen = elements.add?.value;
      if (chosen && chosen !== 'other') {
        add(chosen, [...listed, ...mine].find(([key]) => key === chosen)[1].replace(/ \(yours\)$/, ''));
        draw(dialog);
      }
      const other = dialog.querySelector('[data-part="other"]');
      if (chosen === 'other' && other.hidden) { show(dialog, 'other', true); elements.cubeName.focus(); }
    },
    submit: async (elements, what) => {
      if (!locked) read(elements);
      if (what === 'named' || what.startsWith('drop:')) {
        if (what === 'named' && !typed(elements)) { elements.cubeName.focus(); return 'stay'; }
        if (what !== 'named') cubes = cubes.filter((_, i) => i !== Number(what.slice(5)));
        draw(form);
        return 'stay';
      }
      const body = { name: elements.name.value.trim(), startsAt: elements.startsAt.value ? new Date(elements.startsAt.value).getTime() : null };
      if (!locked) {
        if (typed(elements)) draw(form);
        if (!cubes.length) throw new Error('Choose at least one cube');
        body.cubes = cubes.map(({ key, name, tables, seats: n }) => {
          const [kind, id] = key?.split(':') ?? [];
          return { cube: kind === 'id' ? { id: Number(id) } : kind === 'deck' ? { deckId: Number(id) } : { name }, tables, seats: n };
        });
        body.self = elements.self.checked;
        body.settings = { format: elements.format.value, timerMinutes: Number(elements.timerMinutes.value) || 50, counts: elements.counts.checked, ...(owner && { feeds: elements.feeds.checked }) };
      }
      if (vote) {
        await events.change(`/votes/${vote.id}`, 'PUT', body);
        return done(vote.id);
      }
      return done((await events.change('/votes', 'POST', { ...body, ref, open: true, everyone: !!elements.everyone?.checked })).vote);
    },
  });
}

/** What someone wants to play, entered for them. A judge sees no ranking that is there already, so starts with an empty one. */
export function openRanking({ vote, id, done }) {
  const person = events.person(id);
  const row = vote.people.find((p) => p.id === id);
  let choice = { ranks: row?.ranks ?? [], avoids: row?.avoids ?? [] };
  const list = () => rankingHtml(vote.cubes, choice, (what, cube) => `data-do="${what}" data-value="${what}:${cube}"`);
  const blind = row && !row.ranks && row.ranked;
  const form = formDialog({
    label: person.name,
    html: `<h2>${esc(person.name)}</h2><p class="muted">${blind ? 'They ranked the cubes already, and only the organizer can see how. What you save here replaces it.' : "Tap the cubes in the order they like them. Leave out what they don't mind either way."}</p>
      <div data-part="ranking">${list()}</div>
      ${row?.playing ? '<button type="button" class="btn btn-ghost" data-do="out">Not playing this time</button>' : ''}
      ${foot(row?.playing ? 'Save' : 'Save and sign up')}`,
    submit: async (elements, what) => {
      const [kind, cube] = what.split(':');
      if (cube) {
        choice = (kind === 'rank' ? tapRank : tapAvoid)(choice, Number(cube));
        form.querySelector('[data-part="ranking"]').innerHTML = list();
        return 'stay';
      }
      await events.change(`/votes/${vote.id}/people/${id}`, 'PUT', what === 'out' ? { playing: false } : { playing: true, ...choice });
      return done();
    },
  });
}

/** A player in the pods that are being made. `act(op)` changes the pods. */
export function openSeat({ vote, id, podName, act, done }) {
  const person = events.person(id);
  const row = vote.people.find((p) => p.id === id);
  const { pods, kept } = vote.staging;
  const at = pods.find((p) => p.people.includes(id));
  const gets = (who, pod) => choiceOf(who, pod.cube);
  const others = pods.filter((p) => p !== at);
  const sayRanking = row ? rankingText(vote, row) : '';
  const swaps = !at || !row?.playing ? [] : others.filter((p) => p.cube !== at.cube).flatMap((pod) => pod.people.map((x) => {
    const other = vote.people.find((p) => p.id === x && p.playing);
    if (!other) return null;
    const [mine, theirs, was] = [gets(row, pod), gets(other, at), gets(other, pod)];
    return { value: `${x}:${pod.id}`, cost: mine.cost + theirs.cost - was.cost, label: `${events.person(x).name}, pod ${pods.indexOf(pod) + 1} (${wordOf(mine)})`,
      text: `${person.name} goes to ${podName(pod)}: ${wordOf(mine)}. ${events.person(x).name} goes to ${podName(at)}: ${wordOf(theirs)}.` };
  })).filter(Boolean).sort((a, b) => a.cost - b.cost);
  formDialog({
    label: person.name,
    html: `<h2>${esc(person.name)}</h2><p>${at ? `${esc(podName(at))}: ${esc(row?.playing ? wordOf(gets(row, at)) : 'not playing any more')}.` : 'No table yet.'}</p><p class="muted">${esc(sayRanking)}</p>
      ${at && row?.playing ? toggle('keep', kept.includes(id), 'Keep at this cube', 'When pods are suggested again.') : ''}
      ${row?.playing && others.length ? `<section><h3>Move to</h3><div class="tn-choices">${others.map((p) => `<button type="button" class="btn btn-secondary cv-to" data-do="to" data-value="to:${p.id}"><span>${esc(podName(p))}</span><small>${plural(p.people.length, 'player')}, ${esc(wordOf(gets(row, p)))}</small></button>`).join('')}</div></section>` : ''}
      ${swaps.length ? `<section><h3>Or swap with</h3>${select('swap', [['', 'Choose someone…'], ...swaps.map((s) => [s.value, s.label])], '')}<p class="muted" data-part="why"></p></section>` : ''}
      <section class="cv-else">${row ? '<button type="button" class="btn btn-ghost" data-do="ranking">Change their ranking</button>' : ''}
      ${at ? '<button type="button" class="btn btn-ghost" data-do="to" data-value="none">Take out of the pod</button>' : ''}
      ${row?.playing ? '<button type="button" class="btn btn-ghost" data-do="out">Not playing this time</button>' : ''}</section>
      ${foot('Done')}`,
    sync: (elements, form) => { if (elements.swap) form.querySelector('[data-part="why"]').textContent = swaps.find((s) => s.value === elements.swap.value)?.text ?? ''; },
    submit: async (elements, what) => {
      const [kind, to] = what.split(':');
      if (kind === 'ranking') { openRanking({ vote, id, done }); return null; }
      if (kind === 'out') await events.change(`/votes/${vote.id}/people/${id}`, 'PUT', { playing: false });
      else if (kind === 'to') return act({ type: 'move', person: id, from: at?.id ?? null, to: Number(to) });
      else if (kind === 'none') return act({ type: 'move', person: id, from: at.id, to: null });
      else if (elements.swap?.value) {
        const [b, pod] = elements.swap.value.split(':').map(Number);
        return act({ type: 'swap', a: id, b, podA: at.id, podB: pod });
      } else if (elements.keep && elements.keep.checked !== kept.includes(id)) return act({ type: 'keep', person: id, on: elements.keep.checked });
      return done();
    },
  });
}
/** 'Ranked 1. Vintage, 2. Pauper. Avoids Legacy.' */
export function rankingText(vote, { ranks = [], avoids = [] }) {
  const name = (id) => vote.cubes.find((c) => c.id === id)?.name;
  return [ranks.length && `${ranks.map((c, i) => `${i + 1}. ${name(c)}`).join(', ')}.`, avoids.length && `Avoids ${avoids.map(name).join(', ')}.`].filter(Boolean).join(' ') || 'Ranked nothing, so any cube is fine.';
}

/** Another cube for a pod, or a new table. `fill`: ask whether to suggest again at once. */
export function openTable({ vote, pod = null, podName, act }) {
  const cubes = vote.cubes.filter((c) => c.id !== pod?.cube);
  const tables = (c) => vote.staging.pods.filter((p) => p.cube === c.id).length;
  const wants = (c) => vote.people.filter((p) => p.playing && p.ranks[0] === c.id).length;
  if (!cubes.length) { showToast('There is no other cube in this vote. Add one under More, Change the cubes', 'info', 5000); return; }
  formDialog({
    label: pod ? 'Another cube' : 'Add a table',
    html: `<h2>${pod ? `Another cube for ${esc(podName(pod))}` : 'Add a table'}</h2>
      <p class="muted">${pod ? 'The players stay where they are.' : 'Choose its cube. The pods are suggested again with it, around what you locked.'}</p>
      <ul class="tn-choice">${cubes.map((c) => `<li><button type="button" class="btn btn-secondary" data-do="cube" data-value="${c.id}"><strong>${esc(c.name)}</strong><span>${[plural(wants(c), 'first choice', 'first choices'), tables(c) && `${plural(tables(c), 'table')} now`].filter(Boolean).join(', ')}</span></button></li>`).join('')}</ul>
      <div class="tn-share-foot"><button type="button" class="btn btn-ghost" data-do="close">Cancel</button><span></span></div>`,
    submit: (elements, cube) => act(pod ? { type: 'cube', pod: pod.id, cube: Number(cube) } : { type: 'add', cube: Number(cube), fill: true }),
  });
}

/** A player once the pods are out. `pods`: [{ id: the draft's, title, cube, setup, people }] */
export function openPublished({ vote, id, pods, done }) {
  const person = events.person(id);
  const row = vote.people.find((p) => p.id === id);
  const at = pods.find((p) => p.people.includes(id));
  const to = at && !at.setup ? [] : pods.filter((p) => p.setup && p !== at);
  formDialog({
    label: person.name,
    html: `<h2>${esc(person.name)}</h2><p class="muted">${at ? `In ${esc(at.title)}.` : 'In no pod.'} ${at && !at.setup ? 'It has started, so open it to drop them.' : ''}</p>
      ${to.length ? `<section><h3>${at ? 'Move to' : 'Put in'}</h3><div class="tn-choices">${to.map((p) => `<button type="button" class="btn btn-secondary cv-to" data-do="to" data-value="${p.id}"><span>${esc(p.title)}</span><small>${esc(p.cube)}, ${plural(p.people.length, 'player')}${row?.ranks ? `, ${esc(wordOf(choiceOf(row, p.cubeId)))}` : ''}</small></button>`).join('')}</div></section>` : at?.setup === false ? '' : '<p>No other pod is still waiting to start.</p>'}
      ${at?.setup ? `<button type="button" class="btn btn-ghost" data-do="out">Didn't show up: take them out</button>` : ''}
      <div class="tn-share-foot"><button type="button" class="btn btn-ghost" data-do="close">Cancel</button><span></span></div>`,
    submit: async (elements, what) => {
      if (what === 'out') await events.change(`/votes/${vote.id}/people/${id}`, 'PUT', { playing: false });
      else await events.change(`/votes/${vote.id}/seat`, 'POST', { person: id, to: Number(what) });
      return done();
    },
  });
}
