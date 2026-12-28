/**
 * A deck's Games view: log a game in a few taps, see how the deck does, and the games so far.
 *
 * Logging is built for a phone at the table: the pod size and opponents stick from the last
 * game, the result buttons save straight away, opponent decks are a type-ahead of commanders and
 * decks you've met before, and everything else waits under "More". Statistics come from
 * shared/playStats.js and carry Wilson intervals measured against par (25% in a four-player pod).
 */
import api from '../services/api.js';
import { showToast, confirmDialog, formatMana } from '../utils/ui.js';
import { deckPlayStats, GAME_TAGS, ordinal, parseTime, durationLabel } from '../../../shared/playStats.js';
import { recordLabel, isThin } from '../../../shared/winRates.js';
import { intervalCell } from '../utils/winRateUi.js';
import { formatLabel } from '../../../shared/formats.js';
import { gameKindSwitch, setGameKind, shownGames, sourceMark } from '../utils/gameKinds.js';
import { phaseEnabled } from '../utils/phase.js';

const COLORS = ['W', 'U', 'B', 'R', 'G'];
const COLOR_NAMES = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green' };
const TAG_LABEL = Object.fromEntries(GAME_TAGS.map((t) => [t.id, t.label]));
const RESULT_LABEL = { win: 'Win', loss: 'Loss', draw: 'Draw' };
const GAMES_SHOWN = 25;

function escapeHtml(text) {
  return String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const pct = (x, digits = 0) => (x == null ? '–' : `${(x * 100).toFixed(digits)}%`);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const pips = (colors) => (colors ? formatMana(colors.split('').map((c) => `{${c}}`).join('')) : '');
const dateLabel = (d) => (d ? d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '');

/** A local "YYYY-MM-DDTHH:MM" for a datetime-local input. */
function localInput(date = new Date()) {
  const d = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return d.toISOString().slice(0, 16);
}

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? { ...fallback, ...JSON.parse(raw) } : fallback;
  } catch {
    return fallback;
  }
}
function writeJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Remembered entries are only a convenience
  }
}

const blankExtras = () => ({ played_at: '', mulligans: null, turns: '', how: '', tags: [], mvp_cards: [], weak_cards: [], notes: '', version: 'current', format: null });

export class PlayLog {
  /**
   * @param host.container  element to render into
   * @param host.getDeck, host.getDeckId
   * @param host.onVersionsChanged  () => void, a game saved a version (History should reload)
   */
  constructor(host) {
    this.host = host;
    this.el = host.container;
    this.visible = false;
    this.data = null;
    this.deckId = null;
    this.form = null;
    this.editing = null; // game id being edited
    this.showAll = false;
    this.suggestSeq = 0;
    this.suggestTimer = null;
    this.suggestColors = new Map();
    this.saving = false;

    this.el.addEventListener('click', (e) => this.onClick(e));
    this.el.addEventListener('input', (e) => this.onInput(e));
    this.el.addEventListener('change', (e) => this.onChange(e));
    this.el.addEventListener('keydown', (e) => this.onKeydown(e));
  }

  reset() {
    this.data = null;
    this.deckId = null;
    this.form = null;
    this.editing = null;
    this.showAll = false;
  }

  show(visible) {
    this.visible = visible;
    if (visible) this.load();
  }

  refresh() {
    // Games don't change when cards do; the stats only need the version names, which reload on show
  }

  stickyKey() {
    return `playLog.sticky.${this.host.getDeckId()}`;
  }

  /** The quick-entry form: pod and opponents from the last game here (or the server's defaults). */
  freshForm() {
    const d = this.data?.defaults || {};
    const sticky = readJson(this.stickyKey(), {});
    const players = sticky.players || d.players || 2;
    const opponents = Array.from({ length: players - 1 }, (_, i) => ({ name: '', deck: '', colors: '', ...(sticky.opponents?.[i] || {}) }));
    return { players, seat: null, opponents, ...blankExtras(), format: d.format || this.host.getDeck()?.format || '' };
  }

  async load() {
    const deckId = this.host.getDeckId();
    if (!this.data || this.deckId !== deckId) this.el.innerHTML = '<div class="legality-loading">Loading games…</div>';
    try {
      const data = await api.getDeckGames(deckId, { digital: phaseEnabled() });
      if (String(deckId) !== String(this.host.getDeckId())) return;
      this.data = data;
      if (this.deckId !== deckId || !this.form) this.form = this.freshForm();
      this.deckId = deckId;
    } catch (error) {
      this.el.innerHTML = `<p class="an-note">Couldn't load games: ${escapeHtml(error.message)}</p>`;
      return;
    }
    this.render();
  }

  render() {
    if (!this.visible || !this.data) return;
    const games = shownGames(this.data.games);
    const stats = deckPlayStats(games, this.data.versions);
    this.el.innerHTML = `<div class="pl">
      ${this.renderEntry()}
      ${gameKindSwitch(this.data.games)}
      ${games.length ? this.renderStats(stats) : `<p class="an-note pl-empty">${this.data.games.length ? 'No games of this kind yet.' : 'No games logged yet. Tap Win or Loss above after your next game; everything else is optional.'}</p>`}
      ${games.length ? this.renderGames(games) : ''}
    </div>
    <datalist id="pl-deck-suggest"></datalist><datalist id="pl-name-suggest"></datalist><datalist id="pl-card-names">${this.cardNames().map((n) => `<option value="${escapeHtml(n)}">`).join('')}</datalist>`;
    this.loadNameSuggestions();
    this.suggestDecks('');
  }

  cardNames() {
    return [...new Set((this.host.getDeck()?.cards || []).filter((c) => c.board_type !== 'maybeboard').map((c) => c.name))].sort();
  }

  // ---- Quick entry ----

  renderEntry() {
    const f = this.form;
    const seg = (name, options, value) => `<div class="seg pl-seg" role="radiogroup">${options.map(([v, label]) => `<button type="button" class="seg-btn${String(v) === String(value) ? ' active' : ''}" data-pl-seg="${name}" data-value="${escapeHtml(v)}" role="radio" aria-checked="${String(v) === String(value)}">${label}</button>`).join('')}</div>`;
    const opponents = f.opponents.map((o, i) => `<div class="pl-opp">
        <input type="text" class="pl-opp-deck" data-pl-opp="${i}" data-field="deck" value="${escapeHtml(o.deck)}" list="pl-deck-suggest" placeholder="Opponent ${f.opponents.length > 1 ? i + 1 : ''} commander or deck" autocomplete="off" aria-label="Opponent ${i + 1} commander or deck">
        <input type="text" class="pl-opp-name" data-pl-opp="${i}" data-field="name" value="${escapeHtml(o.name)}" list="pl-name-suggest" placeholder="Player" autocomplete="off" aria-label="Opponent ${i + 1} player">
        <span class="pl-colors" role="group" aria-label="Opponent ${i + 1} colors">${COLORS.map((c) => `<button type="button" class="pl-color${o.colors.includes(c) ? ' on' : ''}" data-pl-color="${i}" data-color="${c}" aria-pressed="${o.colors.includes(c)}" title="${COLOR_NAMES[c]}">${formatMana(`{${c}}`)}</button>`).join('')}</span>
      </div>`).join('');
    const versions = this.data.versions || [];
    const tagButtons = GAME_TAGS.map((t) => `<button type="button" class="pl-tag${f.tags.includes(t.id) ? ' on' : ''}" data-pl-tag="${t.id}" aria-pressed="${f.tags.includes(t.id)}">${t.label}</button>`).join('');
    const cardList = (field, label) => `<div class="pl-cards"><span class="pl-label">${label}</span>
        <ul class="pl-card-chips">${f[field].map((n, i) => `<li>${escapeHtml(n)} <button type="button" class="icon-btn" data-pl-card-remove="${field}" data-index="${i}" aria-label="Remove ${escapeHtml(n)}"><i class="ph ph-x"></i></button></li>`).join('')}</ul>
        <input type="text" list="pl-card-names" data-pl-card-add="${field}" placeholder="Add a card, Enter" autocomplete="off" aria-label="${label}"></div>`;
    const editing = this.editing != null;
    return `<section class="an-section an-wide pl-entry${editing ? ' editing' : ''}">
      <h3>${editing ? 'Edit game' : 'Log a game'}${editing ? ' <button type="button" class="btn btn-ghost btn-sm" data-pl-cancel>Cancel</button>' : ` <a href="/table?deck=${encodeURIComponent(this.host.getDeckId())}" class="btn btn-ghost btn-sm pl-counter-link" data-nav-link title="Play with the life counter; the game logs itself"><i class="ph ph-heartbeat"></i> Life counter</a>`}</h3>
      <div class="pl-row"><span class="pl-label">Players</span>${seg('players', [2, 3, 4, 5, 6].map((n) => [n, n]), f.players)}</div>
      <div class="pl-row"><span class="pl-label">You went</span>${seg('seat', [['', '?'], ...Array.from({ length: f.players }, (_, i) => [i + 1, ordinal(i + 1)])], f.seat ?? '')}</div>
      <div class="pl-opps">${opponents}</div>
      <details class="pl-more" ${this.moreOpen ? 'open' : ''}>
        <summary>More: mulligans, turn, how it ended, MVPs, notes</summary>
        <div class="pl-more-grid">
          <label>When <input type="datetime-local" data-pl-field="played_at" value="${escapeHtml(f.played_at || localInput())}"></label>
          <label>Format <input type="text" data-pl-field="format" value="${escapeHtml(f.format || '')}" placeholder="${escapeHtml(formatLabel(this.host.getDeck()?.format || '') || 'Format')}"></label>
          <label>Turn it ended <input type="number" min="1" max="99" inputmode="numeric" data-pl-field="turns" value="${escapeHtml(f.turns ?? '')}"></label>
          <div class="pl-row"><span class="pl-label">Mulligans</span>${seg('mulligans', [['', '?'], [0, '0'], [1, '1'], [2, '2'], [3, '3+']], f.mulligans ?? '')}</div>
        </div>
        <div class="pl-row pl-tags"><span class="pl-label">How it ended</span>${tagButtons}</div>
        <input type="text" class="pl-how" data-pl-field="how" value="${escapeHtml(f.how)}" maxlength="500" placeholder="In a few words: “Atraxa proliferated poison on turn 9”">
        ${cardList('mvp_cards', 'MVP cards')}
        ${cardList('weak_cards', 'Underperformed')}
        <textarea data-pl-field="notes" rows="2" maxlength="4000" placeholder="Notes">${escapeHtml(f.notes)}</textarea>
        <label class="pl-version">List played <select data-pl-field="version">
          <option value="current" ${f.version === 'current' ? 'selected' : ''}>The deck as it is now (saves a version if it changed)</option>
          ${versions.map((v) => `<option value="${v.id}" ${String(f.version) === String(v.id) ? 'selected' : ''}>${escapeHtml(v.name)}</option>`).join('')}
          <option value="none" ${f.version === 'none' ? 'selected' : ''}>Don't tie to a version</option>
        </select></label>
      </details>
      <div class="pl-results">
        ${editing ? `<button type="button" class="btn btn-primary pl-result" data-pl-save><i class="ph ph-floppy-disk"></i> Save changes</button>
          ${seg('result', [['win', 'Win'], ['loss', 'Loss'], ['draw', 'Draw']], f.result)}` : `
        <button type="button" class="pl-result" data-pl-result="win" ${this.saving ? 'disabled' : ''}><i class="ph-fill ph-trophy"></i> Win</button>
        <button type="button" class="pl-result" data-pl-result="loss" ${this.saving ? 'disabled' : ''}><i class="ph ph-x-circle"></i> Loss</button>
        <button type="button" class="pl-result pl-draw" data-pl-result="draw" ${this.saving ? 'disabled' : ''}>Draw</button>`}
      </div>
    </section>`;
  }

  setPlayers(n) {
    const f = this.form;
    f.players = n;
    if (f.seat && f.seat > n) f.seat = null;
    const sticky = readJson(this.stickyKey(), {});
    while (f.opponents.length < n - 1) f.opponents.push({ name: '', deck: '', colors: '', ...(sticky.opponents?.[f.opponents.length] || {}) });
    f.opponents.length = n - 1;
  }

  body(result) {
    const f = this.form;
    const body = {
      result,
      players: f.players,
      seat: f.seat || null,
      opponents: f.opponents.filter((o) => o.name || o.deck || o.colors),
      format: f.format || null,
      mulligans: f.mulligans ?? null,
      turns: f.turns || null,
      how: f.how || null,
      tags: f.tags,
      mvp_cards: f.mvp_cards,
      weak_cards: f.weak_cards,
      notes: f.notes || null,
    };
    if (f.played_at) body.played_at = new Date(f.played_at).toISOString();
    if (f.version === 'none') body.version_id = null;
    else if (f.version !== 'current') body.version_id = f.version;
    return body;
  }

  async logGame(result) {
    if (this.saving) return;
    this.saving = true;
    const deckId = this.host.getDeckId();
    const versionsBefore = this.data.versions.length;
    try {
      const { game } = await api.createDeckGame(deckId, this.body(result));
      writeJson(this.stickyKey(), { players: this.form.players, opponents: this.form.opponents.map((o) => ({ ...o })) });
      showToast(`Logged a ${RESULT_LABEL[result].toLowerCase()}${game.version_name ? ` with “${game.version_name}”` : ''}`, 'success', 2000);
      // Pod and opponents stay for the next game; the rest starts over
      const keep = { players: this.form.players, opponents: this.form.opponents, format: this.form.format };
      this.form = { ...this.freshForm(), ...keep };
      this.moreOpen = false;
      await this.load();
      if (this.data.versions.length !== versionsBefore) this.host.onVersionsChanged?.();
    } catch (error) {
      showToast('Failed to log the game: ' + error.message, 'error');
    } finally {
      this.saving = false;
      this.render();
    }
  }

  async saveEdit() {
    try {
      await api.updateDeckGame(this.host.getDeckId(), this.editing, this.body(this.form.result));
      showToast('Game saved', 'success', 1500);
      this.editing = null;
      this.form = this.freshForm();
      await this.load();
    } catch (error) {
      showToast('Failed to save the game: ' + error.message, 'error');
    }
  }

  startEdit(game) {
    this.editing = game.id;
    const players = game.players || 2;
    const opponents = Array.from({ length: players - 1 }, (_, i) => ({ name: '', deck: '', colors: '', ...(game.opponents[i] || {}) }));
    const when = parseTime(game.played_at);
    this.form = {
      result: game.result,
      players,
      seat: game.seat,
      opponents,
      played_at: when ? localInput(when) : '',
      format: game.format || '',
      mulligans: game.mulligans,
      turns: game.turns ?? '',
      how: game.how || '',
      tags: [...game.tags],
      mvp_cards: [...game.mvp_cards],
      weak_cards: [...game.weak_cards],
      notes: game.notes || '',
      version: game.version_id == null ? 'none' : String(game.version_id),
    };
    this.moreOpen = true;
    this.render();
    this.el.querySelector('.pl-entry')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }

  // ---- Type-ahead ----

  async loadNameSuggestions() {
    if (this.names) return this.fillNames();
    try {
      const { suggestions } = await api.suggestOpponents('', 'name');
      this.names = suggestions.map((s) => s.value);
      this.fillNames();
    } catch {
      this.names = [];
    }
  }

  fillNames() {
    const list = this.el.querySelector('#pl-name-suggest');
    if (list) list.innerHTML = this.names.map((n) => `<option value="${escapeHtml(n)}">`).join('');
  }

  suggestDecks(q) {
    clearTimeout(this.suggestTimer);
    this.suggestTimer = setTimeout(async () => {
      const seq = ++this.suggestSeq;
      try {
        const { suggestions } = await api.suggestOpponents(q, 'deck');
        if (seq !== this.suggestSeq) return;
        for (const s of suggestions) if (s.colors) this.suggestColors.set(s.value.toLowerCase(), s.colors);
        const list = this.el.querySelector('#pl-deck-suggest');
        if (list) list.innerHTML = suggestions.map((s) => `<option value="${escapeHtml(s.value)}">${s.logged ? `met ${plural(s.count, 'time')}` : 'commander'}</option>`).join('');
      } catch {
        // Type-ahead is a convenience
      }
    }, 180);
  }

  // ---- Stats ----

  renderStats(s) {
    const o = s.overall;
    const multi = s.byPlayers.some((r) => r.key > 2);
    const cell = (r) => intervalCell(r, { lo: 0, hi: 1, par: r.par, unit: 'games', greyThin: true });
    const table = (title, note, rows, label) => (rows.length ? `<div class="an-sub"><h4>${title}</h4>${note ? `<p class="an-note">${note}</p>` : ''}
      <table class="an-table pl-table"><thead><tr><th>${label}</th><th class="num">Record</th><th>Win rate</th></tr></thead>
      <tbody>${rows.map((r) => `<tr class="${isThin(r) ? 'pl-thin' : ''}"><th scope="row">${r.labelHtml || escapeHtml(r.label)}</th><td class="num">${recordLabel(r)}</td>${cell(r)}</tr>`).join('')}</tbody></table></div>` : '');

    const v = s.verdict;
    let verdict = '';
    if (v) {
      const change = `${v.direction === 'same' ? 'about the same as' : v.direction === 'better' ? 'better than' : 'worse than'}`;
      verdict = `<p class="pl-verdict" data-dir="${v.clear ? v.direction : ''}"><strong>${escapeHtml(v.latest.label)}</strong> is doing ${change} <strong>${escapeHtml(v.previous.label)}</strong>: ${pct(v.latest.rate)} over ${plural(v.latest.games, 'game')} against ${pct(v.previous.rate)} over ${v.previous.games}. ${v.clear ? 'The intervals don’t overlap, so the change likely mattered.' : v.thin ? 'Too few games to tell yet.' : 'The intervals overlap, so it could be luck.'}</p>`;
    }
    const versionRows = s.byVersion.map((r) => ({ ...r, labelHtml: `${escapeHtml(r.label)}${r.created_at ? ` <span class="muted">${dateLabel(parseTime(r.created_at))}</span>` : ''}` }));
    const byOpponent = s.byOpponent.slice(0, 15);
    const colorRows = s.byColor.map((r) => ({ ...r, labelHtml: `${formatMana(`{${r.key}}`)} ${COLOR_NAMES[r.key]}` }));
    const tagList = (list) => (list.length ? list.map((t) => `<li>${escapeHtml(TAG_LABEL[t.tag] || t.tag)} <span class="muted">${t.count}</span></li>`).join('') : '<li class="muted">–</li>');
    const cardRank = (list, empty) => (list.length ? `<ol class="pl-rank">${list.slice(0, 8).map((c) => `<li>${escapeHtml(c.name)} <span class="muted">${plural(c.count, 'game')}${c.wins ? `, ${c.wins} won` : ''}</span></li>`).join('')}</ol>` : `<p class="an-note">${empty}</p>`);
    const m = s.mulligan;

    return `<section class="an-section an-wide pl-stats">
      <h3>How it's doing</h3>
      <div class="an-tiles">
        <div class="an-tile"><span class="an-tile-label">Record</span><span class="an-tile-value">${recordLabel(o)}</span><span class="an-tile-sub">${plural(s.games, 'game')}</span></div>
        <div class="an-tile ${o.verdict === 'above' ? 'pl-up' : o.verdict === 'below' ? 'pl-down' : ''}"><span class="an-tile-label">Win rate</span><span class="an-tile-value">${pct(o.rate)}</span><span class="an-tile-sub">95%: ${pct(o.low)}–${pct(o.high)} · par ${pct(o.par)}</span></div>
        <div class="an-tile"><span class="an-tile-label">Mulligans</span><span class="an-tile-value">${m.known ? pct(m.rate) : '–'}</span><span class="an-tile-sub">${m.known ? `of ${plural(m.known, 'game')} recorded` : 'not recorded yet'}</span></div>
        <div class="an-tile"><span class="an-tile-label">Games end</span><span class="an-tile-value">${s.turns.win ? `T${s.turns.win.toFixed(1)}` : '–'}</span><span class="an-tile-sub">average winning turn${s.turns.loss ? ` · losses T${s.turns.loss.toFixed(1)}` : ''}</span></div>
        ${s.length.games ? `<div class="an-tile"><span class="an-tile-label">Game length</span><span class="an-tile-value">${durationLabel(s.length.avg)}</span><span class="an-tile-sub">average of ${plural(s.length.games, 'timed game')}${s.length.win && s.length.loss ? ` · wins ${durationLabel(s.length.win)}, losses ${durationLabel(s.length.loss)}` : ''}</span></div>` : ''}
        ${s.matches.matches ? `<div class="an-tile"><span class="an-tile-label">Best of three</span><span class="an-tile-value">${s.matches.won}–${s.matches.lost}</span><span class="an-tile-sub">matches won–lost${s.matches.unfinished ? ` · ${s.matches.unfinished} unfinished` : ''}</span></div>` : ''}
      </div>
      ${s.fromCounter ? `<p class="an-note"><i class="ph ph-heartbeat lc-source"></i> ${plural(s.fromCounter, 'game')} logged by the <a href="/table" data-nav-link>life counter</a>, which records turn order, how each game ended and how long it took.</p>` : ''}
      <p class="an-note">The bar is the 95% interval and the tick is par: ${multi ? 'the chance of winning by luck alone, 1 in the number of players (25% in a four-player pod)' : '50%, a coin flip'}. A green rate's whole interval clears par; a red one sits under it. Grey rows have too few games to read anything into.</p>
      <div class="an-grid">
        <div class="an-sub an-wide"><h4>By version</h4>${verdict}
          <table class="an-table pl-table"><thead><tr><th>Version</th><th class="num">Record</th><th>Win rate</th></tr></thead>
          <tbody>${versionRows.map((r) => `<tr class="${isThin(r) ? 'pl-thin' : ''}"><th scope="row">${r.labelHtml}</th><td class="num">${recordLabel(r)}</td>${cell(r)}</tr>`).join('')}</tbody></table></div>
        ${table('Digital games', '', s.byDigital, 'Against')}
        ${table('Turn order', '', s.bySeat, 'Went')}
        ${table('Pod size', '', s.byPlayers, 'Players')}
        ${table('Against', 'Each opponent deck at the table counts the game once.', byOpponent, 'Opponent deck')}
        ${table('Against colors', 'Games where any opponent played the color.', colorRows, 'Color')}
        <div class="an-sub"><h4>Mulligans</h4>
          ${m.known ? `<table class="an-table pl-table"><thead><tr><th></th><th class="num">Record</th><th>Win rate</th></tr></thead><tbody>
            <tr class="${isThin(m.without) ? 'pl-thin' : ''}"><th scope="row">Kept seven</th><td class="num">${recordLabel(m.without)}</td>${cell(m.without)}</tr>
            <tr class="${isThin(m.after) ? 'pl-thin' : ''}"><th scope="row">After a mulligan</th><td class="num">${recordLabel(m.after)}</td>${cell(m.after)}</tr>
          </tbody></table>` : '<p class="an-note">Record mulligans under “More” to see how they cost you.</p>'}</div>
        <div class="an-sub"><h4>How games ended</h4>
          <div class="pl-tag-cols"><div><h5>Wins</h5><ul class="pl-tag-list">${tagList(s.winTags)}</ul></div><div><h5>Losses</h5><ul class="pl-tag-list">${tagList(s.lossTags)}</ul></div></div></div>
        <div class="an-sub"><h4>MVP cards</h4>${cardRank(s.mvp, 'None named yet.')}</div>
        <div class="an-sub"><h4>Underperformed</h4>${cardRank(s.weak, 'None named yet.')}</div>
      </div>
    </section>`;
  }

  // ---- Games ----

  renderGames(all) {
    const games = this.showAll ? all : all.slice(0, GAMES_SHOWN);
    const rows = games.map((g) => {
      const opp = (g.opponents || []).map((o) => `<span class="pl-opp-chip">${o.colors ? pips(o.colors) : ''} ${escapeHtml(o.deck || o.name)}${o.deck && o.name ? ` <span class="muted">(${escapeHtml(o.name)})</span>` : ''}</span>`).join('');
      return `<tr>
        <td class="muted pl-date">${dateLabel(parseTime(g.played_at))}</td>
        <td><span class="pl-badge" data-result="${g.result}">${RESULT_LABEL[g.result]}</span>${sourceMark(g)}</td>
        <td class="num">${g.seat ? `${ordinal(g.seat)} of ${g.players}` : `${g.players} players`}</td>
        <td class="pl-opps-cell">${opp || '<span class="muted">–</span>'}${(() => {
          const bits = [...g.tags.map((t) => escapeHtml(TAG_LABEL[t] || t)), g.turns ? `turn ${g.turns}` : '', g.duration_seconds ? durationLabel(g.duration_seconds) : '', g.match_id && g.game_number ? `game ${g.game_number} of a match` : ''].filter(Boolean);
          return bits.length ? `<div class="muted pl-game-tags">${bits.join(' · ')}</div>` : '';
        })()}</td>
        <td class="muted pl-ver">${escapeHtml(g.version_name || '')}</td>
        <td class="hist-actions">
          <button type="button" class="icon-btn" data-pl-edit="${g.id}" title="Edit" aria-label="Edit game"><i class="ph ph-pencil-simple"></i></button>
          <button type="button" class="icon-btn danger" data-pl-delete="${g.id}" title="Delete" aria-label="Delete game"><i class="ph ph-trash"></i></button>
        </td></tr>`;
    }).join('');
    return `<section class="an-section an-wide">
      <h3>Games <span class="muted">${all.length}</span></h3>
      <div class="table-scroll"><table class="an-table pl-games"><thead><tr><th>Date</th><th>Result</th><th class="num">Seat</th><th>Opponents</th><th>Version</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
      ${all.length > GAMES_SHOWN && !this.showAll ? `<button type="button" class="btn btn-ghost btn-sm" data-pl-more>Show all ${all.length} games</button>` : ''}
    </section>`;
  }

  // ---- Events ----

  async onClick(e) {
    const t = e.target.closest('button, summary');
    if (!t) return;
    const f = this.form;
    if (t.tagName === 'SUMMARY') {
      // Let <details> toggle, and remember it across re-renders
      setTimeout(() => { this.moreOpen = this.el.querySelector('.pl-more')?.open; }, 0);
      return;
    }
    if (t.dataset.gameKind) {
      setGameKind(t.dataset.gameKind);
      return this.render();
    }
    if (t.dataset.plResult) return this.logGame(t.dataset.plResult);
    if (t.matches('[data-pl-save]')) return this.saveEdit();
    if (t.matches('[data-pl-cancel]')) {
      this.editing = null;
      this.form = this.freshForm();
      return this.render();
    }
    if (t.dataset.plSeg) {
      const v = t.dataset.value;
      if (t.dataset.plSeg === 'players') this.setPlayers(Number(v));
      else if (t.dataset.plSeg === 'seat') f.seat = v ? Number(v) : null;
      else if (t.dataset.plSeg === 'mulligans') f.mulligans = v === '' ? null : Number(v);
      else if (t.dataset.plSeg === 'result') f.result = v;
      return this.render();
    }
    if (t.dataset.plColor != null) {
      const o = f.opponents[Number(t.dataset.plColor)];
      const c = t.dataset.color;
      o.colors = COLORS.filter((x) => (x === c ? !o.colors.includes(c) : o.colors.includes(x))).join('');
      t.classList.toggle('on', o.colors.includes(c));
      t.setAttribute('aria-pressed', String(o.colors.includes(c)));
      return;
    }
    if (t.dataset.plTag) {
      const id = t.dataset.plTag;
      f.tags = f.tags.includes(id) ? f.tags.filter((x) => x !== id) : [...f.tags, id];
      t.classList.toggle('on', f.tags.includes(id));
      t.setAttribute('aria-pressed', String(f.tags.includes(id)));
      return;
    }
    if (t.dataset.plCardRemove) {
      f[t.dataset.plCardRemove].splice(Number(t.dataset.index), 1);
      return this.render();
    }
    if (t.dataset.plEdit) {
      const game = this.data.games.find((g) => String(g.id) === t.dataset.plEdit);
      if (game) this.startEdit(game);
      return;
    }
    if (t.dataset.plDelete) {
      const ok = await confirmDialog({ title: 'Delete this game?', message: 'Its result leaves the stats.', confirmText: 'Delete', danger: true });
      if (!ok) return;
      try {
        await api.deleteDeckGame(this.host.getDeckId(), t.dataset.plDelete);
        if (String(this.editing) === t.dataset.plDelete) {
          this.editing = null;
          this.form = this.freshForm();
        }
        await this.load();
      } catch (error) {
        showToast('Delete failed: ' + error.message, 'error');
      }
      return;
    }
    if (t.matches('[data-pl-more]')) {
      this.showAll = true;
      this.render();
    }
  }

  onInput(e) {
    const t = e.target;
    const f = this.form;
    if (t.dataset.plOpp != null) {
      const o = f.opponents[Number(t.dataset.plOpp)];
      o[t.dataset.field] = t.value;
      if (t.dataset.field === 'deck') {
        // Picking a suggestion fills in its colors
        const colors = this.suggestColors.get(t.value.trim().toLowerCase());
        if (colors && !o.colors) {
          o.colors = colors;
          t.closest('.pl-opp').querySelectorAll('[data-pl-color]').forEach((b) => {
            b.classList.toggle('on', colors.includes(b.dataset.color));
            b.setAttribute('aria-pressed', String(colors.includes(b.dataset.color)));
          });
        }
        if (t.value.trim().length >= 2 || t.value === '') this.suggestDecks(t.value.trim());
      }
    } else if (t.dataset.plField && t.dataset.plField !== 'version') {
      f[t.dataset.plField] = t.value;
    }
  }

  onChange(e) {
    const t = e.target;
    if (t.dataset.plField === 'version') this.form.version = t.value;
    if (t.dataset.plCardAdd) this.addCard(t);
  }

  onKeydown(e) {
    if (e.key === 'Enter' && e.target.dataset?.plCardAdd) {
      e.preventDefault();
      this.addCard(e.target);
    }
  }

  addCard(input) {
    const name = input.value.trim();
    if (!name) return;
    const list = this.form[input.dataset.plCardAdd];
    if (!list.some((n) => n.toLowerCase() === name.toLowerCase())) list.push(name);
    const field = input.dataset.plCardAdd;
    this.render();
    this.el.querySelector(`[data-pl-card-add="${field}"]`)?.focus();
  }
}

