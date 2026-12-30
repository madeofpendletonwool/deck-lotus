/** Two things the organizer does once an event, each with a few choices: add a late player, start the playoff. */
import { esc } from '../utils/escape.js';
import * as store from '../services/tournamentStore.js';
import { showToast } from '../utils/ui.js';
import { MAX_PLAYERS, TOP_CUTS, fullyTied, progress, table } from '../../../shared/tournament.js';

/** The dialogs that are open, as what closes each. */
export const openDialogs = new Set();
/** The tournament they're about is gone, or no longer this account's to run. */
export const closeDialogs = () => [...openDialogs].forEach((close) => close());

let refresh = null;
/** Someone else changed the tournament: bring an open dialog up to date. */
export const refreshDialog = () => refresh?.();

/** Names typed with commas between them, as new players. Says which ones it leaves out. */
export function readNames(text, t) {
  const players = [];
  const taken = new Set(t.players.map((p) => p.name.toLowerCase()));
  const skipped = [];
  const full = () => t.players.length + players.length >= MAX_PLAYERS;
  for (const raw of text.split(/[,;\n]/)) {
    const name = raw.replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!name) continue;
    if (taken.has(name.toLowerCase()) || full()) { skipped.push(name); continue; }
    taken.add(name.toLowerCase());
    // Not simply the next number: somebody else may be adding players too
    players.push({ id: 1000 + Math.floor(Math.random() * 1e9), name });
  }
  if (skipped.length) showToast(full() ? `${MAX_PLAYERS} players is the limit` : `Already playing: ${skipped.join(', ')}`, 'info');
  return players;
}

/** `html()` draws it, `act(what, button)` handles a tap on [data-do]; it returns true to close. */
export function openDialog({ label, html, act, update = null }) {
  const overlay = document.createElement('div');
  overlay.className = 'modal';
  overlay.innerHTML = `<form class="modal-content modal-sm tn-share tn-dialog" role="dialog" aria-label="${label}"></form>`;
  const form = overlay.firstChild;
  const draw = () => {
    const at = form.scrollTop;
    const { names } = form.elements;
    const typed = names?.value;
    const focused = names && document.activeElement === names;
    form.innerHTML = html();
    // Someone else's change can redraw it while a name is being typed
    if (typed && form.elements.names) form.elements.names.value = typed;
    if (focused) form.elements.names?.focus();
    form.scrollTop = at;
  };
  const close = () => {
    document.removeEventListener('keydown', onKey);
    openDialogs.delete(close);
    overlay.remove();
    refresh = null;
  };
  openDialogs.add(close);
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const run = (what, el) => {
    if (what === 'close') { close(); return; }
    try {
      if (act(what, el, form)) close();
      else draw();
    } catch (error) {
      showToast(error.message, 'error');
    }
  };
  document.addEventListener('keydown', onKey);
  form.addEventListener('submit', (e) => { e.preventDefault(); run('submit', form); });
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) { close(); return; }
    const el = e.target.closest('button[data-do]');
    if (el) run(el.dataset.do, el);
  });
  form.redraw = draw;
  refresh = () => { if (update?.() === 'close') close(); else if (update) draw(); };
  document.body.appendChild(overlay);
  draw();
  return form;
}

export const toggle = (name, on, label, note) => `<label class="tn-share-switch"><span>${label}<small>${note}</small></span>
  <span class="toggle-switch"><input type="checkbox" name="${name}" ${on ? 'checked' : ''}><span class="toggle-slider"></span></span></label>`;
export const foot = (label, off = false) => `<div class="tn-share-foot"><button type="button" class="btn btn-ghost" data-do="close">Cancel</button>
  <button type="submit" class="btn btn-primary" ${off ? 'disabled' : ''}>${label}</button></div>`;

/** `names`: people at the event who aren't in this draft, to tap. */
export function openLatePlayer({ apply, names = [] }) {
  const t = store.current().data;
  const { current, open, total } = progress(t);
  const bye = t.matches.find((m) => m.round === current && m.seat_b == null)?.seat_a;
  const rival = t.players.find((p) => p.id === bye && !p.dropped);
  const rounds = (n) => (n === 1 ? 'the round' : `the ${n} rounds`);
  const missed = rival ? current - 1 : current;
  const form = openDialog({
    label: 'Add a late player',
    html: () => `<h2>Add a late player</h2>
      <input type="text" name="names" class="tn-input" placeholder="Name" autocomplete="off" enterkeyhint="done" aria-label="Name">
      ${names.length ? `<div class="te-names">${names.map((n) => `<button type="button" class="btn btn-secondary btn-sm" data-do="name" data-name="${esc(n)}">${esc(n)}</button>`).join('')}</div>` : ''}
      ${rival ? toggle('bye', open > 0, `Play ${esc(rival.name)} now`, `${esc(rival.name)} has a bye in round ${current}. Off: they join in the next round.`)
    : `<p>${current >= total ? `Round ${current} was the last one planned, so they only play if you add another.` : `They join in round ${current + 1}.`}</p>`}
      <div class="${missed ? '' : 'tn-if-waiting'}">${missed || rival ? toggle('losses', true, missed && !rival ? `Count ${rounds(missed)} they missed as ${missed === 1 ? 'a loss' : 'losses'}` : 'Count missed rounds as losses',
    "They get no points for a missed round either way. Nobody else's tiebreaks change.") : ''}</div>
      ${foot('Add player')}`,
    act: (what, el, { elements }) => {
      if (what === 'name') { elements.names.value = el.dataset.name; return false; }
      const players = readNames(elements.names.value, store.current().data);
      if (!players.length) { elements.names.focus(); throw new Error('Type a name first'); }
      apply({ type: 'add', players, losses: elements.losses?.checked ?? true, ...(elements.bye?.checked && { bye: { round: current, player: bye } }) });
      return true;
    },
  });
  form.elements.names.focus();
}

export function openPlayoff({ apply }) {
  const active = () => table(store.current().data).filter((r) => !r.dropped);
  const sizes = TOP_CUTS.filter(Boolean);
  const { topCut, untimed } = store.current().data;
  let size = topCut || sizes.filter((s) => s <= Math.max(2, active().length / 2)).at(-1);
  let timed = untimed === false;
  let instead = null; // tied for the last place, and picked by the organizer
  const { current } = progress(store.current().data);

  /** { seeds: rows, tied: rows who could be last as well } */
  const field = () => {
    const rows = active();
    const seeds = rows.slice(0, size);
    const rest = rows.slice(size);
    const tied = rest.filter((r) => fullyTied(r, seeds.at(-1)));
    const pick = tied.find((r) => r.id === instead);
    return { seeds: pick ? [...seeds.slice(0, -1), pick] : seeds, tied: pick ? [seeds.at(-1), ...tied.filter((r) => r !== pick)] : tied, next: rest[0], picked: !!pick };
  };
  openDialog({
    label: 'Start the playoff',
    update: () => (progress(store.current()?.data ?? { matches: [], players: [] }).current !== current || store.current().data.playoff ? 'close' : null),
    html: () => {
      const { seeds, tied, next } = field();
      const last = seeds.at(-1);
      const gone = table(store.current().data).filter((r) => r.dropped && r.rank < (last?.rank ?? 0));
      const byes = seeds.length > 2 ? 2 ** Math.ceil(Math.log2(seeds.length)) - seeds.length : 0;
      const row = (r, no, button) => `<li><span class="seed">${no}</span><span class="name">${esc(r.player)}<small>${r.points} points, ${r.wins}-${r.losses}-${r.draws}</small></span>${button}</li>`;
      return `<h2>Start the playoff</h2>
        <div class="tn-sizes" role="group" aria-label="Players in the playoff">${sizes.map((s, i) => `<button type="button" class="btn btn-sm ${s === size ? 'btn-primary' : 'btn-secondary'}" data-do="size" data-size="${s}" aria-pressed="${s === size}" ${i && active().length <= sizes[i - 1] && s !== size ? 'disabled' : ''}>Top ${s}</button>`).join('')}</div>
        <p class="muted">${seeds.length < size ? `Only ${seeds.length} players are left. ` : ''}${byes ? `The top ${byes === 1 ? 'seed goes' : `${byes} go`} straight to the next round. ` : ''}Someone can't stay? Drop them, and the next player moves up.</p>
        <ol class="tn-cut">${seeds.map((r, i) => row(r, i + 1, `<button type="button" class="btn btn-ghost btn-sm" data-do="drop" data-id="${r.id}">Drop</button>`)).join('')}
          ${gone.map((r) => row(r, '', `<button type="button" class="btn btn-ghost btn-sm" data-do="return" data-id="${r.id}">Return</button>`).replace('<li>', '<li class="dropped">')).join('')}</ol>
        ${tied.length ? `<div class="tn-notice"><strong>A tie for the last place</strong><p>${esc(last.player)} and ${tied.map((r) => esc(r.player)).join(', ')} are level on points and every tiebreaker. Flip a coin or decide yourself.</p>
          ${tied.slice(0, 4).map((r) => `<button type="button" class="btn btn-secondary btn-sm" data-do="instead" data-id="${r.id}">Take ${esc(r.player)}</button>`).join('')}</div>`
    : next && last && next.points === last.points ? `<p class="muted">${esc(next.player)} has as many points as ${esc(last.player)}, but lower tiebreakers.</p>` : ''}
        ${toggle('timed', timed, 'Use the round clock', `${store.current().data.timerMinutes} minutes for each round. Off: no time limit.`)}
        ${foot(`Start with ${seeds.length} players`, seeds.length < 2)}`;
    },
    act: (what, el, { elements }) => {
      timed = elements.timed.checked;
      if (what === 'size') { size = Number(el.dataset.size); instead = null; }
      if (what === 'drop' || what === 'return') apply({ type: 'drop', player: Number(el.dataset.id), dropped: what === 'drop' });
      if (what === 'instead') instead = Number(el.dataset.id);
      if (what !== 'submit') return false;
      const { seeds, picked } = field();
      apply({ type: 'playoff', round: current, size, untimed: !timed, ...(picked && { seeds: seeds.map((r) => r.id) }) });
      return true;
    },
  });
}
