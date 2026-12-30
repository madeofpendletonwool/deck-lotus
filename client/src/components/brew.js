/**
 * The Brew page: decks you could build from your collection.
 *   - From a list: paste a list, a share link, or ask for EDHREC's average deck for a commander;
 *     see what you own (free, or in other decks) and what the rest costs; create the deck with
 *     your free copies already in it, the rest on the shopping list or proxied
 *   - What can I build: EDHREC's most popular commanders and your own decks, ranked by how much
 *     your free copies already cover
 *   - Combos in my collection: combos you can put together from cards you own
 */
import { currencySymbol } from '../utils/priceSource.js';
import api from '../services/api.js';
import { formatMana, showToast } from '../utils/ui.js';
import { fillFormatSelect } from '../utils/formatUi.js';
import { comboHtml, comboStatusHtml, filterCombos, bracketChips, escapeHtml } from './combos.js';

const money = (n) => (n == null ? '—' : `${currencySymbol()}${Number(n).toFixed(2)}`);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const TABS = [['list', 'From a list', 'ph-list-plus'], ['buildable', 'What can I build?', 'ph-ranking'], ['combos', 'Combos in my collection', 'ph-lightning']];

const state = {
  tab: 'list',
  source: 'text', // 'text' | 'commander' | 'share'
  input: { text: '', commander: '', share: '' },
  analysis: null,
  analyzing: false,
  filter: 'all',
  buildable: null,
  buildPoll: null,
  combos: null,
  combosDecks: false,
  combosQ: '',
  combosBrackets: new Set(),
  combosShown: 30,
  combosPoll: null,
};

let root = null;

function seg(name, options, value) {
  return `<div class="seg" role="radiogroup">${options.map(([v, label]) => `<button type="button" class="seg-btn${String(v) === String(value) ? ' active' : ''}" data-seg="${name}" data-value="${escapeHtml(v)}" role="radio" aria-checked="${String(v) === String(value)}">${label}</button>`).join('')}</div>`;
}

export function setupBrew() {
  root = document.getElementById('brew-content');
  if (!root) return;
  root.addEventListener('click', onClick);
  root.addEventListener('input', onInput);
  root.addEventListener('change', onChange);
  window.addEventListener('page:brew', () => render());
}

function render() {
  root.innerHTML = `
    <nav class="cube-bar brew-tabs" aria-label="Brew">
      <div class="cube-view-tabs" role="tablist">
        ${TABS.map(([id, label, icon]) => `<button class="deck-view-btn${state.tab === id ? ' active' : ''}" data-tab="${id}" role="tab" aria-selected="${state.tab === id}"><i class="ph ${icon}"></i> ${label}</button>`).join('')}
      </div>
    </nav>
    <div class="brew-body" data-body></div>`;
  renderBody();
}

function renderBody() {
  const body = root.querySelector('[data-body]');
  if (!body) return;
  if (state.tab === 'list') body.innerHTML = listTabHtml();
  else if (state.tab === 'buildable') {
    body.innerHTML = buildableHtml();
    if (!state.buildable) loadBuildable();
  } else {
    body.innerHTML = combosHtml();
    if (!state.combos) loadCombos();
  }
  if (state.tab === 'list' && state.analysis) {
    const select = body.querySelector('[data-create-format]');
    if (select) fillFormatSelect(select, { selected: state.analysis.format || '', noneLabel: 'No format' });
  }
}

// ==== From a list ===============================================================================

function listTabHtml() {
  const src = state.source;
  const input = src === 'text'
    ? `<textarea class="brew-text" data-input="text" rows="10" placeholder="Paste a deck list (1 Sol Ring, Moxfield or Arena exports, CSV), or a Deck Lotus share link or an EDHREC link">${escapeHtml(state.input.text)}</textarea>`
    : src === 'commander'
      ? `<input type="text" class="col-search brew-line" data-input="commander" placeholder="Commander name, e.g. Kinnan, Bonder Prodigy (partners: Tymna the Weaver and Kraum, Ludevic's Opus)" value="${escapeHtml(state.input.commander)}">`
      : `<input type="text" class="col-search brew-line" data-input="share" placeholder="${escapeHtml(window.location.origin)}/share/…" value="${escapeHtml(state.input.share)}">`;
  return `
    <section class="settings-section brew-source">
      <div class="an-head"><h3>What do you want to build?</h3>
        ${seg('brew-source', [['text', 'Paste a list'], ['commander', 'EDHREC average deck'], ['share', 'Shared deck']], src)}
      </div>
      ${input}
      <div class="brew-go">
        <button type="button" class="btn btn-primary" data-action="analyze"${state.analyzing ? ' disabled' : ''}><i class="ph ${state.analyzing ? 'ph-spinner' : 'ph-magnifying-glass'}"></i> Check against my collection</button>
      </div>
    </section>
    <div data-analysis>${analysisHtml()}</div>`;
}

function analysisHtml() {
  const a = state.analysis;
  if (!a) return '';
  if (a.error) return `<p class="cb-error"><i class="ph ph-warning"></i> ${escapeHtml(a.error)}</p>`;
  const h = a.headline;
  const cards = a.report.cards;
  const pct = h.copies ? Math.round((h.owned / h.copies) * 100) : 0;
  const counts = { all: cards.length, free: 0, decks: 0, buy: 0 };
  const kind = (c) => (c.missing > 0 ? 'buy' : c.free >= c.need ? 'free' : 'decks');
  for (const c of cards) counts[kind(c)] += 1;
  const shown = cards.filter((c) => state.filter === 'all' || kind(c) === state.filter)
    .sort((x, y) => ['buy', 'decks', 'free'].indexOf(kind(x)) - ['buy', 'decks', 'free'].indexOf(kind(y)) || String(x.name).localeCompare(String(y.name)));
  const rows = shown.map((c) => {
    const k = kind(c);
    const pill = k === 'free'
      ? `<span class="col-pill" data-status="owned"><i class="ph-fill ph-check-circle"></i> Free</span>`
      : k === 'decks'
        ? `<span class="col-pill" data-status="shared"><i class="ph-fill ph-arrows-left-right"></i> In a deck</span>`
        : `<span class="col-pill" data-status="missing"><i class="ph-fill ph-x-circle"></i> ${c.owned ? 'Short' : 'Missing'}</span>`;
    const where = c.where?.length ? c.where.map((d) => `<a class="col-deck" href="/decks/${d.deck_id}" data-deck-link="${d.deck_id}">${escapeHtml(d.name)} <span class="muted">holds ${d.held}</span></a>`).join('') : '<span class="muted">—</span>';
    const missing = Math.max(0, c.need - c.owned);
    const each = c.cheapest_each ?? c.price_each;
    return `<tr>
      <td>${pill}</td>
      <th scope="row" class="col-name"><span data-preview="${escapeHtml(c.image_url || '')}">${escapeHtml(c.name)}</span>${c.is_commander ? ' <span class="col-tag">Commander</span>' : ''}</th>
      <td class="col-cost">${formatMana(c.mana_cost || '')}</td>
      <td class="num">${c.need}</td>
      <td class="num">${c.owned}${c.free ? ` <span class="muted">(${c.free} free)</span>` : ''}</td>
      <td class="col-others">${where}</td>
      <td class="num">${missing ? `${missing} · ${each == null ? 'unpriced' : money(missing * each)}` : '<span class="muted">—</span>'}</td>
    </tr>`;
  }).join('');
  const defaultName = a.title || 'New deck';
  return `
    <div class="an-tiles">
      <div class="an-tile"><span class="an-tile-label">You own</span><span class="an-tile-value">${h.owned}<small> / ${h.copies}</small></span>
        <span class="col-meter" role="img" aria-label="${pct}% owned"><span style="width:${pct}%"></span></span>
        <span class="an-tile-sub">${h.free} free, ${h.fromDecks} in other decks${h.basics ? `; ${h.basics} basic lands not counted` : ''}</span></div>
      <div class="an-tile"><span class="an-tile-label">To buy</span><span class="an-tile-value">${money(h.cost)}</span><span class="an-tile-sub">${plural(h.missing, 'copy', 'copies')} at the cheapest printing${h.unpriced ? `, ${h.unpriced} unpriced` : ''}</span></div>
      <div class="an-tile"><span class="an-tile-label">From</span><span class="an-tile-value brew-src">${a.source === 'edhrec' ? 'EDHREC' : a.source === 'shared' ? 'Shared deck' : 'Your list'}</span><span class="an-tile-sub">${a.url ? `<a href="${escapeHtml(a.url)}" target="_blank" rel="noopener">${escapeHtml(a.title)}</a>` : escapeHtml(a.title || `${a.entries.length} lines`)}</span></div>
    </div>
    ${a.unresolved.length ? `<p class="cb-error"><i class="ph ph-warning"></i> Not found, left out: ${a.unresolved.slice(0, 20).map(escapeHtml).join(', ')}${a.unresolved.length > 20 ? ` and ${a.unresolved.length - 20} more` : ''}</p>` : ''}
    <section class="settings-section brew-create">
      <div class="an-head"><h3>Create the deck</h3></div>
      <div class="up-controls">
        <label class="up-field brew-name">Name <input type="text" data-create-name value="${escapeHtml(defaultName)}"></label>
        <label class="up-field">Format <select data-create-format></select></label>
        <div class="up-field">Missing cards ${seg('brew-missing', [['shop', 'Shopping list'], ['proxy', 'Proxy them']], state.missing || 'shop')}</div>
        <button type="button" class="btn btn-primary" data-action="create"><i class="ph ph-plus"></i> Create deck</button>
      </div>
      <p class="an-note">Your ${plural(h.free, 'free copy', 'free copies')} go straight into the new deck. Copies your other decks hold stay where they are (the deck's Collection view lets you move them). Missing cards appear on the Shopping page, or are marked as proxies ("Proxy them" also proxies copies your other decks hold, so the new deck is playable straight away).</p>
    </section>
    <section class="an-section">
      <div class="an-head"><h3>Cards</h3>${seg('brew-filter', [['all', `All ${counts.all}`], ['free', `Free ${counts.free}`], ['decks', `In other decks ${counts.decks}`], ['buy', `To buy ${counts.buy}`]], state.filter)}
        <button type="button" class="btn btn-ghost btn-sm" data-action="copy-missing"${h.missing ? '' : ' disabled'}><i class="ph ph-copy"></i> Copy missing list</button></div>
      <div class="col-table-wrap"><table class="an-table col-table">
        <thead><tr><th>Status</th><th>Card</th><th>Cost</th><th class="num">Need</th><th class="num">Own</th><th>Held by</th><th class="num">To buy</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="7" class="muted">Nothing here.</td></tr>'}</tbody>
      </table></div>
    </section>`;
}

async function analyze(body) {
  state.analyzing = true;
  state.filter = 'all';
  renderBody();
  try {
    state.analysis = await api.analyzeBuildList(body);
  } catch (err) {
    state.analysis = { error: err.message };
  } finally {
    state.analyzing = false;
  }
  if (state.tab === 'list') renderBody();
}

async function createDeck() {
  const a = state.analysis;
  const name = root.querySelector('[data-create-name]')?.value.trim();
  const format = root.querySelector('[data-create-format]')?.value || '';
  if (!name) return showToast('Give the deck a name', 'warning');
  try {
    const result = await api.createDeckFromList({ name, format, entries: a.entries, missing: state.missing || 'shop' });
    showToast(`Created ${name}: ${plural(result.claimed, 'copy', 'copies')} of yours put in${result.proxied ? `, ${result.proxied} proxied` : ''}`, 'success', 4000);
    window.dispatchEvent(new CustomEvent('navigate', { detail: { path: `/decks/${result.deckId}/collection` } }));
  } catch (err) {
    showToast(err.message, 'error');
  }
}

// ==== What can I build? =========================================================================

function tileHtml(t) {
  const link = t.kind === 'deck' ? `/decks/${t.deck_id}/collection` : null;
  return `<li class="brew-tile">
    <button type="button" class="brew-tile-main" ${link ? `data-path="${link}"` : `data-avg="${escapeHtml(t.slug)}"`} title="${t.kind === 'deck' ? 'Open the deck against your collection' : 'Check this average deck against your collection'}">
      ${t.image_url ? `<img src="${escapeHtml(t.image_url.replace('/normal/', '/small/'))}" alt="" loading="lazy">` : '<span class="brew-noimg"><i class="ph ph-cards"></i></span>'}
      <span class="brew-tile-body">
        <span class="brew-tile-name">${escapeHtml(t.name)}</span>
        <span class="brew-tile-colors">${(t.colors || []).map((c) => formatMana(`{${c}}`)).join('') || formatMana('{C}')}${t.rank ? ` <span class="muted">#${t.rank}</span>` : ''}</span>
        <span class="col-meter" role="img" aria-label="${t.pct}% ready"><span style="width:${Math.min(100, t.pct)}%"></span></span>
        <span class="brew-tile-sub"><strong>${Math.round(t.pct)}%</strong> ready · ${t.ready}/${t.copies} · ${t.missing ? `${money(t.cost)} to finish` : 'nothing to buy'}</span>
      </span>
    </button>
  </li>`;
}

function buildableHtml() {
  const b = state.buildable;
  const job = b?.job;
  const r = b?.result;
  const head = `<div class="an-head"><h3>What can I build from cards no deck is using?</h3>
    <span class="brew-refresh">
      <label class="up-field">Commanders <select data-build-limit>${[20, 40, 100].map((n) => `<option value="${n}"${(state.buildLimit || 40) === n ? ' selected' : ''}>Top ${n}</option>`).join('')}</select></label>
      <button type="button" class="btn btn-primary btn-sm" data-action="build-refresh"${job && !job.error ? ' disabled' : ''}><i class="ph ${job && !job.error ? 'ph-spinner' : 'ph-arrows-clockwise'}"></i> ${r ? 'Refresh' : 'Work it out'}</button>
    </span></div>
    <p class="an-note">EDHREC's most popular commanders of the past two years (their average decks) and your own decks, ranked by how many copies you already have free (or, for your decks, in the deck). Basic lands aren't counted. ${r?.computedAt ? `Worked out ${new Date(r.computedAt).toLocaleString()}.` : ''}${job && !job.error ? ` Working… ${job.done} of ${job.total}.` : ''}${job?.error ? ` <span class="cb-error">${escapeHtml(job.error)}</span>` : ''}</p>`;
  if (!b) return `${head}<p class="muted"><i class="ph ph-spinner"></i> Loading…</p>`;
  if (!r) return `${head}<p class="muted">${job ? 'Fetching average decks from EDHREC; the first run takes a minute.' : 'Nothing worked out yet.'}</p>`;
  return `${head}
    ${r.edhrecError ? `<p class="cb-error"><i class="ph ph-warning"></i> ${escapeHtml(r.edhrecError)}</p>` : ''}
    <section class="an-section"><h3>Popular commanders <span class="muted">${r.commanders.length}</span></h3>
      ${r.commanders.length ? `<ul class="brew-tiles">${r.commanders.map(tileHtml).join('')}</ul>` : '<p class="muted">None.</p>'}</section>
    <section class="an-section"><h3>Your decks <span class="muted">${r.decks.length}</span></h3>
      ${r.decks.length ? `<ul class="brew-tiles">${r.decks.map(tileHtml).join('')}</ul>` : '<p class="muted">No decks yet.</p>'}</section>`;
}

async function loadBuildable() {
  clearTimeout(state.buildPoll);
  try {
    state.buildable = await api.getBuildable();
  } catch (err) {
    state.buildable = { result: null, job: { error: err.message } };
  }
  if (state.tab !== 'buildable') return;
  renderBody();
  if (state.buildable.job && !state.buildable.job.error) state.buildPoll = setTimeout(loadBuildable, 1500);
}

// ==== Combos in my collection ===================================================================

function combosHtml() {
  const c = state.combos;
  const head = `<div class="an-head"><h3>Combos you can put together</h3>
    ${seg('brew-combo-decks', [['0', 'From free copies'], ['1', 'From everything I own']], state.combosDecks ? '1' : '0')}</div>`;
  if (!c) return `${head}<p class="muted"><i class="ph ph-spinner"></i> Matching your collection…</p>`;
  if (c.error) return `${head}<p class="cb-error">${escapeHtml(c.error)}</p>`;
  if (!c.status.count) return `${head}<p>${comboStatusHtml(c.status)}</p>`;
  const list = filterCombos(c.included, { brackets: state.combosBrackets, q: state.combosQ });
  return `${head}
    <p class="an-note">${comboStatusHtml(c.status)} ${c.total.toLocaleString()} combos from ${(c.usable || 0).toLocaleString()} of the ${c.cards.toLocaleString()} cards you own${c.total > c.included.length ? ` (the ${c.included.length} most popular shown)` : ''}. ${state.combosDecks ? 'Cards in your decks count; they\'re marked.' : 'Only copies no deck is using.'}</p>
    <div class="cb-toolbar"><input type="search" class="col-search" data-combo-search placeholder="Search cards or results" value="${escapeHtml(state.combosQ)}" aria-label="Search combos"></div>
    ${bracketChips(c.included, state.combosBrackets)}
    <div class="cb-list">${list.slice(0, state.combosShown).map((x) => comboHtml(x)).join('') || '<p class="muted">None.</p>'}</div>
    ${list.length > state.combosShown ? `<div class="col-more"><button type="button" class="btn btn-secondary btn-sm" data-action="combos-more">Show more <span class="muted">${state.combosShown} of ${list.length}</span></button></div>` : ''}`;
}

async function loadCombos() {
  clearTimeout(state.combosPoll);
  try {
    state.combos = await api.getCollectionCombos(state.combosDecks);
  } catch (err) {
    state.combos = { error: err.message };
  }
  if (state.tab !== 'combos') return;
  renderBody();
  if (state.combos.status?.syncing) state.combosPoll = setTimeout(loadCombos, 3000);
}

// ==== Events ====================================================================================

async function onClick(e) {
  const tab = e.target.closest('[data-tab]');
  if (tab) {
    state.tab = tab.dataset.tab;
    return render();
  }
  const segBtn = e.target.closest('[data-seg]');
  if (segBtn) {
    const v = segBtn.dataset.value;
    if (segBtn.dataset.seg === 'brew-source') state.source = v;
    if (segBtn.dataset.seg === 'brew-filter') state.filter = v;
    if (segBtn.dataset.seg === 'brew-missing') state.missing = v;
    if (segBtn.dataset.seg === 'brew-combo-decks') {
      state.combosDecks = v === '1';
      state.combos = null;
    }
    if (segBtn.dataset.seg === 'brew-missing') {
      // Keep what's typed in the create form
      root.querySelectorAll('[data-seg="brew-missing"]').forEach((b) => b.classList.toggle('active', b === segBtn));
      return;
    }
    return renderBody();
  }
  const action = e.target.closest('[data-action]')?.dataset.action;
  if (action === 'analyze') {
    const value = state.input[state.source].trim();
    if (!value) return showToast('Paste a list or a name first', 'warning');
    return analyze(state.source === 'commander' ? { commander: value } : state.source === 'share' ? { shareToken: value } : { text: value });
  }
  if (action === 'create') return createDeck();
  if (action === 'copy-missing') {
    const lines = state.analysis.report.cards.filter((c) => c.need > c.owned).map((c) => `${c.need - c.owned} ${c.name}`);
    await navigator.clipboard?.writeText(lines.join('\n'));
    return showToast(`Copied ${plural(lines.length, 'line')}`, 'success', 1500);
  }
  if (action === 'build-refresh') {
    try {
      state.buildable = await api.refreshBuildable(state.buildLimit || 40);
    } catch (err) {
      showToast(err.message, 'error');
    }
    return loadBuildable();
  }
  if (action === 'combos-more') {
    state.combosShown += 60;
    return renderBody();
  }
  const avg = e.target.closest('[data-avg]');
  if (avg) {
    state.tab = 'list';
    state.source = 'text';
    state.input.text = `https://edhrec.com/average-decks/${avg.dataset.avg}`;
    render();
    return analyze({ text: state.input.text });
  }
  const path = e.target.closest('[data-path]')?.dataset.path || e.target.closest('[data-deck-link]')?.getAttribute('href');
  if (path && !(e.metaKey || e.ctrlKey || e.shiftKey)) {
    e.preventDefault();
    window.dispatchEvent(new CustomEvent('navigate', { detail: { path } }));
    return;
  }
  const bracket = e.target.closest('[data-bracket]');
  if (bracket) {
    const id = bracket.dataset.bracket;
    if (state.combosBrackets.has(id)) state.combosBrackets.delete(id);
    else state.combosBrackets.add(id);
    renderBody();
  }
}

function onInput(e) {
  const key = e.target.dataset.input;
  if (key) state.input[key] = e.target.value;
  if (e.target.matches('[data-combo-search]')) {
    state.combosQ = e.target.value;
    clearTimeout(state.searchTimer);
    state.searchTimer = setTimeout(() => {
      renderBody();
      const box = root.querySelector('[data-combo-search]');
      box?.focus();
      box?.setSelectionRange(box.value.length, box.value.length);
    }, 250);
  }
}

function onChange(e) {
  if (e.target.matches('[data-build-limit]')) state.buildLimit = Number(e.target.value);
}
