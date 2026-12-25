/**
 * A deck's Simulate view: Phase's AI plays the deck against others on the simulation runner.
 * Pick opponents and how many games, watch it go, and read results that say how sure they are.
 * With two versions picked, both play the same games and the view says whether they differ.
 *
 * Only there when the server has a runner (phaseSimEnabled). The numbers come from the server,
 * worked out by shared/simStats.js.
 */
import api from '../services/api.js';
import { showToast, confirmDialog } from '../utils/ui.js';
import { intervalCell } from '../utils/winRateUi.js';
import { timeAgo } from './apiDocs.js';
import '../styles/sims.css';

const POLL_MS = 3000;
const ACTIVE = ['queued', 'running'];
const ROUND_CHOICES = [10, 20, 40, 100];
const STATE_LABEL = { queued: 'Waiting', running: 'Playing', done: 'Finished', failed: 'Failed', cancelled: 'Stopped' };

const escapeHtml = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (x) => (x == null ? '–' : `${Math.round(x * 100)}%`);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const points = (x) => `${Math.abs(Math.round(x * 100))} ${Math.abs(Math.round(x * 100)) === 1 ? 'point' : 'points'}`;

function duration(seconds) {
  if (seconds < 90) return 'about a minute';
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return `about ${minutes} minutes`;
  return `about ${Math.round(minutes / 6) / 10} hours`;
}

export class DeckSims {
  /**
   * @param host.container  element to render into
   * @param host.getDeckId
   */
  constructor(host) {
    this.host = host;
    this.el = host.container;
    this.visible = false;
    this.reset();
    this.el.addEventListener('click', (e) => this.onClick(e));
    this.el.addEventListener('change', (e) => this.onChange(e));
    this.el.addEventListener('input', (e) => {
      if (e.target.matches('[data-sim-search]')) this.filterOpponents(e.target.value);
    });
    // <details> don't bubble toggle; remember which runs are open across re-renders
    this.el.addEventListener('toggle', (e) => {
      const id = Number(e.target.dataset?.simRun);
      if (id) this.open[e.target.open ? 'add' : 'delete'](id);
    }, true);
  }

  reset() {
    clearTimeout(this.timer);
    this.deckId = null;
    this.options = null;
    this.sims = [];
    this.open = new Set();
    this.search = '';
    this.starting = false;
    this.form = { pod: true, compare: false, versions: ['', 'now'], opponents: [], rounds: 20, difficulty: 'Easy' };
  }

  show(visible) {
    this.visible = visible;
    clearTimeout(this.timer);
    if (visible) this.load();
  }

  refresh() {
    if (this.visible) this.load(); // The deck changed: its size and versions may have too
  }

  async load() {
    const deckId = this.host.getDeckId();
    if (this.deckId !== deckId) {
      this.reset();
      this.deckId = deckId;
      this.el.innerHTML = '<div class="legality-loading">Loading simulations…</div>';
    }
    try {
      const [options, { sims }] = await Promise.all([api.getSimOptions(deckId), api.getSims(deckId)]);
      if (deckId !== this.host.getDeckId()) return;
      this.options = options;
      this.setSims(sims);
      if (!options.pods) this.form.pod = false;
      const versions = options.versions.map((v) => String(v.id));
      if (!versions.includes(this.form.versions[0])) this.form.versions[0] = versions[0] || '';
      if (this.form.versions[1] !== 'now' && !versions.includes(this.form.versions[1])) this.form.versions[1] = 'now';
      const known = new Set(this.choices().map((c) => c.key));
      this.form.opponents = this.form.opponents.filter((k) => known.has(k));
    } catch (error) {
      this.el.innerHTML = `<p class="an-note">Couldn't load simulations: ${escapeHtml(error.message)}</p>`;
      return;
    }
    this.render();
  }

  setSims(sims) {
    this.sims = sims;
    if (sims.length && !this.open.size) this.open.add(sims[0].id);
    clearTimeout(this.timer);
    if (this.visible && sims.some((s) => ACTIVE.includes(s.state))) this.timer = setTimeout(() => this.poll(), POLL_MS);
  }

  /** Progress only redraws the runs, so the form being filled in is left alone. */
  async poll() {
    const deckId = this.deckId;
    if (!this.visible || deckId !== this.host.getDeckId()) return;
    try {
      const { sims } = await api.getSims(deckId);
      if (deckId !== this.deckId) return;
      this.setSims(sims);
      this.renderRuns();
    } catch {
      this.timer = setTimeout(() => this.poll(), POLL_MS * 3); // Offline for a moment
    }
  }

  /** Everything that can be picked as an opponent: { key, label, group, problem, body }. */
  choices() {
    const o = this.options;
    return [
      ...o.decks.map((d) => ({ key: `d${d.id}`, label: d.name, group: 'Your decks', problem: d.problem, body: { type: 'deck', id: d.id } })),
      ...o.feeds.flatMap((f) => f.decks.map((d) => ({ key: `f${f.id}/${d.name}`, label: d.name, group: f.name, problem: null, body: { type: 'feed', feed: f.id, name: d.name } }))),
    ];
  }

  maxOpponents() {
    return this.form.pod ? 3 : this.options.max_opponents;
  }

  render() {
    if (!this.visible || !this.options) return;
    this.el.innerHTML = `<div class="pl sim">
      ${this.renderForm()}
      <section class="an-section an-wide" id="sim-runs"></section>
    </div>`;
    this.filterOpponents(this.search);
    this.renderRuns();
  }

  // ---- The form ----

  renderForm() {
    const o = this.options;
    const f = this.form;
    const intro = `<p class="an-note">The computer plays your deck against others and counts who wins. It plays simply and makes mistakes, more so with combo and control decks, so use this to compare decks, not to learn your real win rate.</p>`;
    if (o.problem) return `<section class="an-section an-wide pl-entry"><h3>Simulate games</h3>${intro}<p class="sim-problem">${escapeHtml(o.problem)}.</p></section>`;
    if (!o.runner.ok) {
      return `<section class="an-section an-wide pl-entry"><h3>Simulate games</h3>${intro}
        <p class="sim-problem" role="alert">${escapeHtml(o.runner.message)}</p>
        <button type="button" class="btn btn-secondary btn-sm" data-sim-retry>Try again</button></section>`;
    }
    const seg = (name, options, value) => `<div class="seg pl-seg" role="radiogroup">${options.map(([v, label]) => `<button type="button" class="seg-btn${String(v) === String(value) ? ' active' : ''}" data-sim-seg="${name}" data-value="${escapeHtml(v)}" role="radio" aria-checked="${String(v) === String(value)}">${label}</button>`).join('')}</div>`;
    const versionOptions = (value) => [['now', 'Current list'], ...o.versions.map((v) => [String(v.id), v.name])]
      .map(([v, label]) => `<option value="${escapeHtml(v)}" ${v === value ? 'selected' : ''}>${escapeHtml(label)}</option>`).join('');
    const rounds = ROUND_CHOICES.filter((n) => n * (f.compare ? 2 : 1) <= o.runner.max_games);
    if (!rounds.includes(f.rounds)) f.rounds = rounds.at(-1) ?? o.min_rounds;
    const picked = f.opponents.map((k) => this.choices().find((c) => c.key === k)).filter(Boolean);
    return `<section class="an-section an-wide pl-entry">
      <h3>Simulate games</h3>${intro}
      <div class="pl-row"><span class="pl-label">Play</span>${seg('compare', [[false, 'This deck'], [true, 'Two versions']], f.compare)}</div>
      ${f.compare ? (o.versions.length ? `<div class="pl-row sim-versions"><span class="pl-label">Compare</span>
          <select data-sim-version="0" aria-label="First version">${versionOptions(f.versions[0])}</select><span class="muted">with</span>
          <select data-sim-version="1" aria-label="Second version">${versionOptions(f.versions[1])}</select></div>
          <p class="an-note">Both versions play the same games: same opponents, same seats, same shuffles.</p>`
    : '<p class="sim-problem">This deck has no saved versions yet. Save one before you change the deck, then compare.</p>') : ''}
      ${o.pods ? `<div class="pl-row"><span class="pl-label">Table</span>${seg('pod', [[true, 'Pod'], [false, 'One on one']], f.pod)}</div>` : ''}
      <div class="pl-row"><span class="pl-label">Skill</span>${seg('difficulty', o.difficulties.map((d) => [d.id, d.label]), f.difficulty)}</div>
      <div class="pl-row"><span class="pl-label">Games</span>${seg('rounds', rounds.map((n) => [n, n]), f.rounds)}${f.compare ? '<span class="muted sim-small">for each version</span>' : ''}</div>
      <div class="sim-opponents">
        <div class="pl-row"><span class="pl-label">Opponents</span><span class="muted sim-small">${f.pod ? 'Pick two or three. They all sit at the table.' : `Pick up to ${o.max_opponents}. They take turns.`}</span></div>
        <div class="sim-picked">${picked.map((c) => `<button type="button" class="pl-tag on" data-sim-pick="${escapeHtml(c.key)}" title="Remove">${escapeHtml(c.label)} <i class="ph ph-x"></i></button>`).join('')}</div>
        <input type="search" data-sim-search value="${escapeHtml(this.search)}" placeholder="Find a deck" aria-label="Find a deck" autocomplete="off">
        <div class="sim-list"></div>
      </div>
      <div class="sim-start">
        <button type="button" class="btn btn-primary" data-sim-start ${this.canStart() ? '' : 'disabled'}><i class="ph ph-play"></i> ${this.starting ? 'Starting…' : 'Start'}</button>
        <span class="muted sim-small">${escapeHtml(this.estimate())}</span>
      </div>
    </section>`;
  }

  canStart() {
    const f = this.form;
    if (this.starting || (f.compare && (!this.options.versions.length || f.versions[0] === f.versions[1]))) return false;
    return f.pod ? f.opponents.length >= 2 && f.opponents.length <= 3 : f.opponents.length >= 1;
  }

  estimate() {
    const o = this.options;
    const seconds = o.seconds_per_game?.[this.form.pod ? 'pod' : 'duel']?.[this.form.difficulty];
    if (!seconds) return '';
    const queue = o.runner.waiting ? `, after ${plural(o.runner.waiting, 'other run')}` : '';
    return `Takes ${duration(seconds * this.form.rounds * (this.form.compare ? 2 : 1))}${queue}. You can leave this page.`;
  }

  /** The opponent list, redrawn alone so the search box keeps its focus. */
  filterOpponents(search) {
    this.search = search;
    const list = this.el.querySelector('.sim-list');
    if (!list) return;
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    const groups = new Map();
    for (const c of this.choices()) {
      if (words.some((w) => !`${c.label} ${c.group}`.toLowerCase().includes(w))) continue;
      if (!groups.has(c.group)) groups.set(c.group, []);
      groups.get(c.group).push(c);
    }
    const full = this.form.opponents.length >= this.maxOpponents();
    list.innerHTML = [...groups].map(([group, choices]) => `<h5>${escapeHtml(group)}</h5><div class="sim-choices">${choices.map((c) => {
      const on = this.form.opponents.includes(c.key);
      return `<button type="button" class="pl-tag${on ? ' on' : ''}" data-sim-pick="${escapeHtml(c.key)}" aria-pressed="${on}" ${c.problem || (full && !on) ? 'disabled' : ''} ${c.problem ? `title="${escapeHtml(c.problem)}"` : ''}>${escapeHtml(c.label)}</button>`;
    }).join('')}</div>`).join('') || '<p class="an-note">No decks match.</p>';
  }

  // ---- Runs ----

  renderRuns() {
    const box = this.el.querySelector('#sim-runs');
    if (!box) return;
    box.innerHTML = this.sims.length ? `<h3>Runs <span class="muted">${this.sims.length}</span></h3>${this.sims.map((s) => this.renderRun(s)).join('')}`
      : '<p class="an-note">No simulations of this deck yet.</p>';
  }

  renderRun(s) {
    const active = ACTIVE.includes(s.state);
    const title = s.arms.length === 2 ? `${escapeHtml(s.arms[0].label)} and ${escapeHtml(s.arms[1].label)}` : escapeHtml(s.arms[0].label);
    const headline = s.compare ? '' : s.arms[0].n ? ` · won ${pct(s.arms[0].rate)}` : '';
    const progress = active ? `<div class="sim-progress"><div class="imp-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${s.total}" aria-valuenow="${s.played}"><span style="width:${(100 * s.played) / s.total}%"></span></div>
        <div class="pl-row"><span class="muted sim-small">${s.state === 'queued' ? 'Waiting for its turn' : `${s.played} of ${s.total} games played`}</span>
        <button type="button" class="btn btn-secondary btn-sm" data-sim-cancel="${s.id}">Stop</button></div></div>` : '';
    return `<details class="sim-run" data-sim-run="${s.id}" ${this.open.has(s.id) ? 'open' : ''}>
      <summary><span class="pl-badge" data-state="${s.state}">${STATE_LABEL[s.state]}</span>
        <span class="sim-title">${title}<span class="muted">${headline}</span></span>
        <span class="muted sim-small">${s.pod ? `${s.players}-player pod` : 'One on one'} · ${s.difficulty} · ${timeAgo(s.created_at)}</span></summary>
      ${progress}
      ${s.error ? `<p class="sim-problem">${escapeHtml(s.error)}</p>` : ''}
      ${s.state === 'cancelled' ? `<p class="an-note">Stopped after ${s.played} of ${plural(s.total, 'game')}.</p>` : ''}
      ${s.played ? this.renderResults(s) : ''}
      ${active ? '' : `<div class="sim-foot"><span class="muted sim-small">${s.phase_version ? `Phase ${escapeHtml(s.phase_version)}` : ''}</span><button type="button" class="btn btn-ghost btn-sm" data-sim-delete="${s.id}"><i class="ph ph-trash"></i> Delete</button></div>`}
    </details>`;
  }

  renderResults(s) {
    const par = 1 / s.players;
    const cell = (r) => intervalCell(r, { lo: 0, hi: 1, par, unit: 'games', greyThin: true });
    const row = (label, r) => `<tr><th scope="row">${label}</th>${cell(r)}</tr>`;
    const table = (title, note, rows) => `<div class="an-sub"><h4>${title}</h4>${note ? `<p class="an-note">${note}</p>` : ''}<div class="table-scroll"><table class="an-table pl-table"><tbody>${rows}</tbody></table></div></div>`;
    const arms = s.arms.map((a, i) => {
      const dir = ACTIVE.includes(s.state) ? '' : a.low > par ? 'pl-up' : a.high < par ? 'pl-down' : '';
      const odd = [a.draws && plural(a.draws, 'draw'), a.unfinished && `${a.unfinished} not finished`, a.crashed && `${a.crashed} crashed`].filter(Boolean);
      return `${s.arms.length === 2 ? `<h4 class="sim-arm">${escapeHtml(a.label)}</h4>` : ''}
        <div class="an-tiles">
          <div class="an-tile ${dir}"><span class="an-tile-label">Win rate</span><span class="an-tile-value">${pct(a.rate)}</span><span class="an-tile-sub">${a.n ? `likely ${pct(a.low)} to ${pct(a.high)} · an even deck wins ${pct(par)}` : 'no decided games yet'}</span></div>
          <div class="an-tile"><span class="an-tile-label">Won and lost</span><span class="an-tile-value">${a.wins}–${a.losses}</span><span class="an-tile-sub">${plural(a.played, 'game')} played</span></div>
          <div class="an-tile"><span class="an-tile-label">Not counted</span><span class="an-tile-value">${a.draws + a.unfinished + a.crashed}</span><span class="an-tile-sub">${odd.join(' · ') || 'draws, cut off or crashed'}</span></div>
          <div class="an-tile"><span class="an-tile-label">Game length</span><span class="an-tile-value">${a.avgTurns ? a.avgTurns.toFixed(1) : '–'}</span><span class="an-tile-sub">turns each, on average</span></div>
        </div>
        <div class="an-grid">
          ${table('Turn order', '', row('Went first', a.onPlay) + row(s.pod ? 'Went later' : 'Went second', a.onDraw))}
          ${table(s.pod ? 'Who else won' : 'Against', '', s.opponents.map((o, j) => row(`${escapeHtml(o.label)} <span class="muted">${escapeHtml(o.source)}</span>`, a.against[j])).join(''))}
        </div>${i < s.arms.length - 1 ? '<hr class="sim-rule">' : ''}`;
    }).join('');
    return `${ACTIVE.includes(s.state) ? '<p class="pl-verdict">Still playing. Quick games finish first, so these numbers will move.</p>' : s.compare ? this.renderCompare(s) : this.renderCaution(s)}${arms}${this.renderCards(s)}`;
  }

  renderCompare(s) {
    const c = s.compare;
    const [a, b] = s.arms.map((x) => `<strong>${escapeHtml(x.label)}</strong>`);
    if (c.verdict === 'none') return `<p class="pl-verdict">No game has been finished by both versions, so there is nothing to compare.</p>`;
    const range = `For ${b} the real difference is likely between ${c.low < 0 ? `${points(c.low)} worse` : `${points(c.low)} better`} and ${c.high > 0 ? `${points(c.high)} better` : `${points(c.high)} worse`}.`;
    const same = c.pairs - c.onlyA - c.onlyB;
    const detail = `Over ${plural(c.pairs, 'game')} both finished, ${same} came out the same, ${b} won ${c.onlyB} that ${a} lost, and ${a} won ${c.onlyA} that ${b} lost.`;
    if (c.verdict === 'unclear') {
      return `<p class="pl-verdict"><strong>No clear difference.</strong> ${detail} That could be luck. ${range} More games narrow it down.</p>`;
    }
    return `<p class="pl-verdict" data-dir="${c.verdict}">${b} did ${c.verdict} than ${a}, by ${points(c.diff)}. ${detail} ${range} This is how the computer plays them, which may not be how you do.</p>`;
  }

  renderCaution(s) {
    const [a] = s.arms;
    if (!a.n || a.high - a.low < 0.2) return '';
    const par = 1 / s.players;
    const says = a.low > par ? 'It looks better than an even deck here' : a.high < par ? 'It looks worse than an even deck here' : 'These games can’t tell it from an even deck';
    return `<p class="pl-verdict">${says}. With ${plural(a.n, 'decided game')} the real win rate could be anywhere from ${pct(a.low)} to ${pct(a.high)}.</p>`;
  }

  /** Cards the simulator can't play fully, by deck. */
  renderCards(s) {
    const decks = [...s.arms, ...s.opponents].filter((d) => d.cards && (d.cards.unknown.length || d.cards.partial.length));
    if (!decks.length) return '';
    const count = decks.reduce((n, d) => n + d.cards.unknown.length + d.cards.partial.length, 0);
    const names = (list) => list.map(escapeHtml).join(', ');
    return `<details class="sim-cards"><summary><i class="ph ph-warning"></i> ${plural(count, 'card')} Phase can’t play fully, which skews these results</summary>
      ${decks.map((d) => `<p><strong>${escapeHtml(d.label)}</strong>${d.cards.unknown.length ? `<br>Left out: ${names(d.cards.unknown)}` : ''}${d.cards.partial.length ? `<br>Missing some of their text: ${names(d.cards.partial)}` : ''}</p>`).join('')}</details>`;
  }

  // ---- Events ----

  onChange(e) {
    const side = e.target.dataset.simVersion;
    if (side == null) return;
    this.form.versions[Number(side)] = e.target.value;
    this.render();
  }

  async onClick(e) {
    const t = e.target.closest('button');
    if (!t) return;
    const f = this.form;
    if (t.dataset.simSeg) {
      const v = t.dataset.value;
      f[t.dataset.simSeg] = v === 'true' ? true : v === 'false' ? false : t.dataset.simSeg === 'rounds' ? Number(v) : v;
      f.opponents = f.opponents.slice(0, this.maxOpponents());
      this.render();
    } else if (t.dataset.simPick) {
      const key = t.dataset.simPick;
      f.opponents = f.opponents.includes(key) ? f.opponents.filter((k) => k !== key) : [...f.opponents, key].slice(0, this.maxOpponents());
      const scroll = this.el.querySelector('.sim-list')?.scrollTop || 0;
      this.render();
      this.el.querySelector('.sim-list').scrollTop = scroll;
    } else if (t.matches('[data-sim-retry]')) {
      t.disabled = true;
      this.load();
    } else if (t.matches('[data-sim-start]')) {
      this.start();
    } else if (t.dataset.simCancel) {
      t.disabled = true;
      await this.act(() => api.cancelSim(t.dataset.simCancel), 'Couldn’t stop it');
    } else if (t.dataset.simDelete) {
      if (await confirmDialog({ title: 'Delete this run?', message: 'Its results go with it.', confirmText: 'Delete', danger: true })) await this.act(() => api.deleteSim(t.dataset.simDelete), 'Couldn’t delete it');
    }
  }

  async act(fn, failed) {
    try {
      await fn();
      this.setSims((await api.getSims(this.deckId)).sims);
    } catch (error) {
      showToast(`${failed}: ${error.message}`, 'error');
    }
    this.renderRuns();
  }

  async start() {
    const f = this.form;
    const choices = this.choices();
    this.starting = true;
    this.render();
    try {
      const { sim } = await api.createSim({
        deckId: this.deckId,
        versions: f.compare ? f.versions : ['now'],
        opponents: f.opponents.map((k) => choices.find((c) => c.key === k).body),
        pod: f.pod,
        rounds: f.rounds,
        difficulty: f.difficulty,
      });
      this.open = new Set([sim.id]);
      this.setSims([sim, ...this.sims]);
    } catch (error) {
      showToast(error.message, 'error');
    } finally {
      this.starting = false;
      this.render();
    }
  }
}
