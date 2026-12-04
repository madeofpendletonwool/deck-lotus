/**
 * Combos (Commander Spellbook data, matched on the server):
 *   - a deck's or cube's view: combos it has, and combos one card away, split by whether you own
 *     the missing card (and where your copy is) or would have to buy it
 *   - combo cards shared with the collection-wide list on the Brew page
 */
import api from '../services/api.js';
import { showToast } from '../utils/ui.js';

export function escapeHtml(text) {
  return String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const money = (n) => (n == null ? '—' : `$${Number(n).toFixed(2)}`);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const smallImage = (url) => (url ? url.replace('/normal/', '/small/') : '');

export const BRACKETS = [
  ['E', 'Exhibition'], ['C', 'Core'], ['O', 'Oddball'], ['P', 'Powerful'], ['S', 'Spicy'], ['R', 'Ruthless'], ['B', 'Banned'],
];
const BRACKET_LABEL = Object.fromEntries(BRACKETS);
const ZONE = { H: 'hand', B: 'battlefield', G: 'graveyard', E: 'exile', L: 'library', C: 'command zone' };
const PAGE = 20;

function seg(name, options, value) {
  return `<div class="seg" role="radiogroup">${options.map(([v, label]) => `<button type="button" class="seg-btn${String(v) === String(value) ? ' active' : ''}" data-seg="${name}" data-value="${escapeHtml(v)}" role="radio" aria-checked="${String(v) === String(value)}">${label}</button>`).join('')}</div>`;
}

/** The combo data line: how many combos, from when, and whether a download is running. */
export function comboStatusHtml(status) {
  if (!status) return '';
  if (status.syncing) return `<span class="muted"><i class="ph ph-spinner"></i> Downloading combos from Commander Spellbook${status.progress ? ` (${status.progress.toLocaleString()} so far)` : ''}…</span>`;
  if (status.error && !status.count) return `<span class="cb-error"><i class="ph ph-warning"></i> Couldn't download combo data: ${escapeHtml(status.error)}</span> <button type="button" class="btn btn-ghost btn-sm" data-action="sync">Try again</button>`;
  if (!status.count) return '<span class="muted">No combo data yet.</span> <button type="button" class="btn btn-ghost btn-sm" data-action="sync">Download</button>';
  const when = status.syncedAt ? new Date(status.syncedAt).toLocaleDateString() : 'unknown';
  return `<span class="muted">${status.count.toLocaleString()} combos from <a href="https://commanderspellbook.com" target="_blank" rel="noopener">Commander Spellbook</a>, updated ${when}.</span>`;
}

function cardChip(c) {
  const cls = c.missing ? ' is-missing' : '';
  const where = c.decks?.length && !c.free ? ` title="In ${escapeHtml(c.decks.map((d) => d.name).join(', '))}"` : '';
  return `<li class="cb-card${cls}"${where}>
    <button type="button" class="cb-card-img" data-card="${c.card_id ?? ''}" data-preview="${escapeHtml(c.image_url || '')}" aria-label="${escapeHtml(c.name)}">
      ${c.image_url ? `<img src="${escapeHtml(smallImage(c.image_url))}" alt="" loading="lazy">` : `<span class="cb-noimg">${escapeHtml(c.name)}</span>`}
    </button>
    <span class="cb-card-name">${c.quantity > 1 ? `${c.quantity}× ` : ''}${escapeHtml(c.name)}${c.must_be_commander ? ' <span class="col-tag">Commander</span>' : ''}</span>
    ${c.missing ? '<span class="cb-flag">Missing</span>' : c.decks && !c.free && c.owned ? '<span class="cb-flag cb-flag-deck">In a deck</span>' : ''}
  </li>`;
}

/** One combo: its cards, what it does, and the steps behind a disclosure. */
export function comboHtml(combo, { extra = '' } = {}) {
  const zones = combo.cards
    .filter((c) => c.zones?.length && !(c.zones.length === 1 && c.zones[0] === 'H'))
    .map((c) => `${escapeHtml(c.name)}: ${c.zones.map((z) => ZONE[z] || z).join(' or ')}${c.state ? ` (${escapeHtml(c.state)})` : ''}`);
  const prereq = [
    ...combo.templates.map((t) => `Also needs: ${escapeHtml(t.name)}`),
    ...zones.map((z) => `Starts with ${z}`),
    ...String(combo.prerequisites || '').split('\n').filter(Boolean).map(escapeHtml),
  ];
  const steps = String(combo.description || '').split('\n').filter(Boolean);
  return `<article class="cb-combo">
    <ul class="cb-cards">${combo.cards.map(cardChip).join('')}</ul>
    <div class="cb-body">
      <div class="cb-produces">${combo.produces.slice(0, 6).map((p) => `<span class="tag-chip">${escapeHtml(p)}</span>`).join('')}${combo.produces.length > 6 ? `<span class="muted">+${combo.produces.length - 6}</span>` : ''}</div>
      <div class="cb-meta muted">
        ${combo.bracket ? `<span title="Commander Spellbook bracket tag">${escapeHtml(BRACKET_LABEL[combo.bracket] || combo.bracket)}</span>` : ''}
        ${combo.mana ? `<span>Mana: ${escapeHtml(combo.mana)}</span>` : ''}
        ${combo.adds_colors?.length ? `<span class="cb-adds">Adds ${combo.adds_colors.join('')}</span>` : ''}
        ${combo.legal === false ? '<span class="cb-adds">Not legal in this format</span>' : ''}
        <span>${(combo.popularity || 0).toLocaleString()} decks</span>
        <a href="${escapeHtml(combo.url)}" target="_blank" rel="noopener">Spellbook <i class="ph ph-arrow-square-out"></i></a>
      </div>
      ${extra}
      <details class="cb-steps"><summary>Steps${prereq.length ? ' and prerequisites' : ''}</summary>
        ${prereq.length ? `<ul class="cb-prereq">${prereq.map((p) => `<li>${p}</li>`).join('')}</ul>` : ''}
        <ol>${steps.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ol>
      </details>
    </div>
  </article>`;
}

/** Filter combos by bracket tag and a text search over cards and results. */
export function filterCombos(list, { brackets = null, q = '' } = {}) {
  const needle = q.trim().toLowerCase();
  return list.filter((c) => {
    if (brackets && brackets.size && !brackets.has(c.bracket || '')) return false;
    if (!needle) return true;
    return c.cards.some((k) => k.name.toLowerCase().includes(needle)) || c.produces.some((p) => p.toLowerCase().includes(needle));
  });
}

export function bracketChips(list, selected) {
  const counts = {};
  for (const c of list) counts[c.bracket || ''] = (counts[c.bracket || ''] || 0) + 1;
  return `<div class="cb-brackets" role="group" aria-label="Bracket tags">${BRACKETS.filter(([id]) => counts[id]).map(([id, label]) => `<button type="button" class="tag-chip${selected.has(id) ? ' active' : ''}" data-bracket="${id}" aria-pressed="${selected.has(id)}">${label} <span class="muted">${counts[id]}</span></button>`).join('')}</div>`;
}

export class DeckCombos {
  /**
   * @param host.container   element to render into
   * @param host.getDeckId   () => deck id
   * @param host.getDeck     () => deck (for the change key)
   * @param host.addCard     (printingId, board) => Promise; optional
   * @param host.showCard, host.preview, host.hidePreview
   */
  constructor(host) {
    this.host = host;
    this.el = host.container;
    this.visible = false;
    this.data = null;
    this.key = null;
    this.error = null;
    this.filters = { identity: true, legal: true };
    this.brackets = new Set();
    this.q = '';
    this.shown = { included: PAGE, own: PAGE, buy: PAGE };
    this.poll = null;
    this.el.addEventListener('click', (e) => this.onClick(e));
    this.el.addEventListener('input', (e) => {
      if (e.target.matches('[data-cb-search]')) {
        this.q = e.target.value;
        clearTimeout(this.searchTimer);
        this.searchTimer = setTimeout(() => this.renderLists(), 150);
      }
    });
    this.el.addEventListener('mouseover', (e) => {
      const t = e.target.closest?.('[data-preview]');
      if (t && t.dataset.preview) this.host.preview?.(t.dataset.preview, e);
    });
    this.el.addEventListener('mouseout', (e) => {
      if (e.target.closest?.('[data-preview]')) this.host.hidePreview?.();
    });
  }

  show(visible) {
    this.visible = visible;
    if (!visible) {
      clearTimeout(this.poll);
      return;
    }
    this.key = null;
    this.load();
  }

  refresh() {
    if (this.visible) this.load();
  }

  reset() {
    this.data = null;
    this.key = null;
    this.brackets = new Set();
    this.q = '';
    this.shown = { included: PAGE, own: PAGE, buy: PAGE };
  }

  deckKey() {
    const deck = this.host.getDeck();
    return `${this.host.getDeckId()}|${deck?.format}|${(deck?.cards || []).map((c) => `${c.card_id}:${c.quantity}:${c.board_type}:${c.is_commander ? 1 : 0}`).sort().join(',')}|${this.filters.identity}|${this.filters.legal}`;
  }

  async load(force = false) {
    const key = this.deckKey();
    if (!force && key === this.key && this.data) return this.render();
    this.key = key;
    if (!this.data) this.render();
    try {
      const data = await api.getDeckCombos(this.host.getDeckId(), this.filters);
      if (key !== this.key) return;
      this.data = data;
      this.error = null;
    } catch (err) {
      this.error = err.message;
    }
    if (!this.visible) return;
    this.render();
    // The first visit starts the download; check back until the data is in
    clearTimeout(this.poll);
    if (this.data?.status?.syncing) this.poll = setTimeout(() => this.load(true), 3000);
  }

  render() {
    if (!this.visible) return;
    const d = this.data;
    if (!d) {
      this.el.innerHTML = this.error
        ? `<div class="grid-message"><i class="ph ph-warning"></i><h3>Couldn't check combos</h3><p>${escapeHtml(this.error)}</p></div>`
        : '<div class="grid-message"><i class="ph ph-spinner"></i><p>Looking for combos…</p></div>';
      return;
    }
    const cube = d.deck.cube;
    const what = cube ? 'cube' : 'deck';
    if (!d.status.count) {
      this.el.innerHTML = `<div class="grid-message"><i class="ph ph-lightning"></i><h3>Combos</h3><p>${comboStatusHtml(d.status)}</p>
        <p class="muted">Combo data comes from Commander Spellbook: one download (about 33 MB), stored here and refreshed weekly. Your decks never leave this server.</p></div>`;
      return;
    }
    const own = d.almost.filter((c) => c.missing && c.missing.source !== 'buy');
    const buy = d.almost.filter((c) => !c.missing || c.missing.source === 'buy');
    const filterSegs = [
      d.colors ? seg('cb-identity', [['1', `${d.identitySource === 'commander' ? "Commander's" : "Deck's"} colors`], ['0', 'Any colors']], this.filters.identity ? '1' : '0') : '',
      d.legality ? seg('cb-legal', [['1', `Legal in ${escapeHtml(d.legality.label)}`], ['0', 'Any format']], this.filters.legal ? '1' : '0') : '',
    ].join('');
    this.el.innerHTML = `
      <div class="an-tiles">
        <div class="an-tile"><span class="an-tile-label">In this ${what}</span><span class="an-tile-value">${d.included.length}</span><span class="an-tile-sub">${d.included.length ? 'combos you can assemble' : 'no complete combos'}</span></div>
        <div class="an-tile cb-tile-own"><span class="an-tile-label">One away, you own it</span><span class="an-tile-value">${own.length}</span><span class="an-tile-sub">the missing card is in your collection</span></div>
        <div class="an-tile"><span class="an-tile-label">One away, to buy</span><span class="an-tile-value">${buy.length}</span><span class="an-tile-sub">${d.almostTotal > d.almost.length ? `most popular ${d.almost.length} of ${d.almostTotal} shown` : 'cards you don\'t own'}</span></div>
      </div>
      <div class="cb-toolbar">
        ${filterSegs}
        <input type="search" class="col-search" data-cb-search placeholder="Search cards or results (e.g. infinite mana)" value="${escapeHtml(this.q)}" aria-label="Search combos">
        <button type="button" class="btn btn-ghost btn-sm" data-action="reload" title="Check again"><i class="ph ph-arrows-clockwise"></i></button>
      </div>
      <div data-cb-brackets></div>
      <p class="an-note">${comboStatusHtml(d.status)} ${d.colors ? `Colors: ${d.colors.length ? d.colors.join('') : 'colorless'}.` : ''} Combos are matched on the ${cube ? 'cube list' : 'main deck and commanders'}; cards a combo needs "any of" (a sacrifice outlet, say) are listed as requirements, not checked.</p>
      <div data-cb-lists></div>`;
    this.renderLists();
  }

  renderLists() {
    const d = this.data;
    const box = this.el.querySelector('[data-cb-lists]');
    if (!d || !box) return;
    const all = [...d.included, ...d.almost];
    this.el.querySelector('[data-cb-brackets]').innerHTML = bracketChips(all, this.brackets);
    const f = { brackets: this.brackets, q: this.q };
    const included = filterCombos(d.included, f);
    const almost = filterCombos(d.almost, f);
    const own = almost.filter((c) => c.missing && c.missing.source !== 'buy');
    const buy = almost.filter((c) => !c.missing || c.missing.source === 'buy').sort((a, b) => (a.missing?.price ?? 1e9) - (b.missing?.price ?? 1e9) || b.popularity - a.popularity);
    const what = d.deck.cube ? 'cube' : 'deck';
    const section = (id, title, list, note, extra = () => '') => `
      <section class="an-section cb-section" data-section="${id}">
        <div class="an-head"><h3>${title} <span class="muted">${list.length}</span></h3></div>
        ${note ? `<p class="an-note">${note}</p>` : ''}
        ${list.length ? `<div class="cb-list">${list.slice(0, this.shown[id]).map((c) => comboHtml(c, { extra: extra(c) })).join('')}</div>` : '<p class="muted">None.</p>'}
        ${list.length > this.shown[id] ? `<div class="col-more"><button type="button" class="btn btn-secondary btn-sm" data-more="${id}">Show more <span class="muted">${this.shown[id]} of ${list.length}</span></button></div>` : ''}
      </section>`;
    box.innerHTML = [
      section('included', `Combos in this ${what}`, included, ''),
      section('own', 'One card away: you own the missing card', own, 'Free copies are in no deck; others are in one of your decks now.', (c) => this.missingHtml(c)),
      section('buy', "One card away: you'd need to buy it", buy, 'Cheapest first.', (c) => this.missingHtml(c)),
    ].join('');
  }

  missingHtml(combo) {
    const m = combo.missing;
    if (!m) return '';
    let where;
    if (m.source === 'free') where = `<span class="cb-own"><i class="ph-fill ph-check-circle"></i> You have ${plural(m.free, 'free copy', 'free copies')}</span>`;
    else if (m.source === 'decks') where = `<span class="cb-own cb-own-deck"><i class="ph-fill ph-arrows-left-right"></i> Yours, in ${m.decks.map((d) => `<a href="/decks/${d.deck_id}" data-deck-link="${d.deck_id}">${escapeHtml(d.name)}</a>`).join(', ')}</span>`;
    else if (m.source === 'commander') where = '<span class="cb-own cb-own-deck"><i class="ph ph-crown"></i> In the deck, but it has to be the commander</span>';
    else where = `<span class="cb-buy"><i class="ph ph-shopping-cart"></i> Buy ${escapeHtml(m.name)}: ${money(m.price)}</span>`;
    const canAdd = this.host.addCard && m.printing_id && m.source !== 'commander';
    return `<div class="cb-missing">
      <span>Missing <strong>${escapeHtml(m.name)}</strong></span> ${where}${m.in_maybeboard ? ' <span class="col-tag">In maybeboard</span>' : ''}
      ${canAdd ? `<span class="cb-actions"><button type="button" class="btn btn-secondary btn-sm" data-add="${m.printing_id}" data-board="mainboard"><i class="ph ph-plus"></i> Add</button>${this.data.deck.cube ? '' : `<button type="button" class="btn btn-ghost btn-sm" data-add="${m.printing_id}" data-board="maybeboard">Maybeboard</button>`}</span>` : ''}
    </div>`;
  }

  async onClick(e) {
    const segBtn = e.target.closest('[data-seg]');
    if (segBtn) {
      const on = segBtn.dataset.value === '1';
      if (segBtn.dataset.seg === 'cb-identity') this.filters.identity = on;
      if (segBtn.dataset.seg === 'cb-legal') this.filters.legal = on;
      return this.load();
    }
    const bracket = e.target.closest('[data-bracket]');
    if (bracket) {
      const id = bracket.dataset.bracket;
      if (this.brackets.has(id)) this.brackets.delete(id);
      else this.brackets.add(id);
      return this.renderLists();
    }
    const more = e.target.closest('[data-more]');
    if (more) {
      this.shown[more.dataset.more] += PAGE * 2;
      return this.renderLists();
    }
    const action = e.target.closest('[data-action]')?.dataset.action;
    if (action === 'reload') return this.load(true);
    if (action === 'sync') {
      try {
        await api.syncCombos();
      } catch (err) {
        showToast(err.message, 'error');
      }
      return this.load(true);
    }
    const add = e.target.closest('[data-add]');
    if (add && this.host.addCard) {
      add.disabled = true;
      try {
        await this.host.addCard(Number(add.dataset.add), add.dataset.board);
        showToast(add.dataset.board === 'maybeboard' ? 'Added to the maybeboard' : 'Added to the deck', 'success', 1500);
      } catch (err) {
        showToast(err.message, 'error');
        add.disabled = false;
      }
      return;
    }
    const deckLink = e.target.closest('[data-deck-link]');
    if (deckLink && !(e.metaKey || e.ctrlKey || e.shiftKey)) {
      e.preventDefault();
      window.dispatchEvent(new CustomEvent('navigate', { detail: { path: deckLink.getAttribute('href') } }));
      return;
    }
    const card = e.target.closest('[data-card]');
    if (card && card.dataset.card) this.host.showCard?.({ card_id: Number(card.dataset.card) });
  }
}
