/**
 * The deck's Health view: four scores (global, power level, mana base, deck health), every check
 * behind them with its value, target, rating, source and the cards it counted, "Find cards" for a
 * role the deck is short of, and an evaluation of each card with Find similar / Played together.
 *
 * The scoring is shared/deckHealth.js, run on the server (GET /api/health/decks/:id) so scores can
 * be cached per deck and shown in the deck list.
 */
import { currencySymbol } from '../utils/priceSource.js';
import api from '../services/api.js';
import { formatMana, showToast } from '../utils/ui.js';
import { escapeHtml } from './combos.js';
import { ManaPackages } from './manaPackages.js';
import '../styles/health.css';

const RATING_ICON = { strength: 'ph-check-circle', adequate: 'ph-check', caution: 'ph-warning', weakness: 'ph-warning-octagon' };
const RATING_LABEL = { strength: 'Strength', adequate: 'Adequate', caution: 'Caution', weakness: 'Weakness' };
const CARD_RATING_ICON = { strong: 'ph-star', earns: 'ph-check', review: 'ph-magnifying-glass', commander: 'ph-crown' };
const money = (n) => (n == null ? '' : `${currencySymbol()}${Number(n).toFixed(2)}`);
const pct = (v) => `${Math.round((Number(v) || 0) * 100)}%`;
const band = (score) => (score == null ? 'none' : score >= 85 ? 'strength' : score >= 65 ? 'adequate' : score >= 35 ? 'caution' : 'weakness');

function ratingPill(rating, { small = false } = {}) {
  if (!rating) return '<span class="hl-pill" data-rating="none">n/a</span>';
  return `<span class="hl-pill${small ? ' hl-pill-sm' : ''}" data-rating="${rating}"><i class="ph-fill ${RATING_ICON[rating]}" aria-hidden="true"></i>${RATING_LABEL[rating]}</span>`;
}

function sourceHtml(source) {
  if (!source) return '';
  const urls = source.urls || (source.url ? [source.url] : []);
  const links = urls.map((u, i) => `<a href="${escapeHtml(u)}" target="_blank" rel="noopener">${urls.length > 1 ? `source ${i + 1}` : 'source'}</a>`).join(' · ');
  return `<p class="hl-source"><i class="ph ph-book-open-text" aria-hidden="true"></i> ${escapeHtml(source.label)}${links ? ` (${links})` : ''}</p>`;
}

export class DeckHealth {
  /**
   * @param host.container, host.getDeck, host.getDeckId
   * @param host.addCard (printingId, board) => Promise, host.reload () => Promise (refetch the deck)
   * @param host.showCard (card) => void, host.preview (src, e), host.hidePreview ()
   */
  constructor(host) {
    this.host = host;
    this.el = host.container;
    this.visible = false;
    this.data = null;
    this.key = null;
    this.error = null;
    this.cardFilter = 'all';
    this.finds = new Map(); // check id → { loading, data, error, owned }
    this.related = new Map(); // card_id → { kind, loading, data, error }
    this.open = new Set(); // expanded check / card ids, kept across re-renders
    this.packages = new ManaPackages({
      container: this.el,
      getDeckId: () => this.host.getDeckId(),
      reload: () => this.host.reload?.(),
      rerender: () => this.render(),
      currentChecks: () => this.data?.manabase?.checks || [],
      imageOf: (cardId) => this.imageOf(cardId),
      isOpen: (key) => this.open.has(key),
    });
    this.el.addEventListener('click', (e) => this.onClick(e));
    this.el.addEventListener('change', (e) => this.onChange(e));
    this.el.addEventListener('submit', (e) => this.packages.onSubmit(e));
    this.el.addEventListener('toggle', (e) => {
      const d = e.target.closest?.('details[data-open-key]');
      if (!d) return;
      if (d.open) this.open.add(d.dataset.openKey);
      else this.open.delete(d.dataset.openKey);
    }, true);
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
    if (visible) this.load();
  }

  refresh() {
    if (this.visible) this.load();
  }

  reset() {
    this.data = null;
    this.key = null;
    this.error = null;
    this.finds.clear();
    this.related.clear();
    this.open.clear();
    this.packages.reset();
  }

  deckKey() {
    const deck = this.host.getDeck();
    return `${this.host.getDeckId()}|${deck?.format}|${JSON.stringify(deck?.settings || {})}|${(deck?.cards || [])
      .filter((c) => (c.board_type || 'mainboard') === 'mainboard')
      .map((c) => `${c.card_id}:${c.quantity}:${c.is_commander ? 1 : 0}`).sort().join(',')}`;
  }

  async load(refresh = false) {
    const key = this.deckKey();
    if (!refresh && key === this.key && this.data) return this.render();
    this.key = key;
    this.loading = true;
    this.finds.clear();
    this.render();
    try {
      const data = await api.getDeckHealth(this.host.getDeckId(), { refresh });
      if (key !== this.key) return;
      this.data = data;
      this.error = null;
    } catch (err) {
      this.error = err.message;
    } finally {
      this.loading = false;
    }
    if (this.visible) this.render();
  }

  /** Image for a card id, from the deck the builder has loaded. */
  imageOf(cardId) {
    const card = (this.host.getDeck()?.cards || []).find((c) => c.card_id === cardId);
    return card?.image_url || '';
  }

  render() {
    if (!this.visible) return;
    const d = this.data;
    if (!d) {
      this.el.innerHTML = this.error
        ? `<div class="grid-message"><i class="ph ph-warning"></i><h3>Couldn't score this deck</h3><p>${escapeHtml(this.error)}</p></div>`
        : '<div class="grid-message"><i class="ph ph-spinner"></i><p>Scoring the deck…</p></div>';
      return;
    }
    if (!d.applicable) {
      this.el.innerHTML = `<div class="grid-message"><i class="ph ph-heartbeat"></i><h3>Nothing to score yet</h3><p>${escapeHtml(d.reason || '')}</p></div>`;
      return;
    }
    const hasPower = d.power && d.power.applicable !== false;
    this.el.innerHTML = `
      <div class="hl ${this.loading ? 'is-loading' : ''}">
        ${this.headHtml(d)}
        <div class="hl-scores">
          ${this.scoreTile('global', 'Overall', d.global.score, d.global.label, d.global.formula)}
          ${hasPower ? this.scoreTile('power', 'Power level', d.power.score, d.power.tier?.label, d.power.bracket ? `Bracket ${d.power.bracket.bracket}` : 'Casual → cEDH') : ''}
          ${this.scoreTile('manabase', 'Mana base', d.manabase.score, `${d.manabase.checks.filter((c) => c.rating === 'strength' || c.rating === 'adequate').length} of ${d.manabase.checks.filter((c) => c.applies !== false).length} checks pass`, '')}
          ${this.scoreTile('health', 'Deck health', d.health.score, `${d.health.checks.filter((c) => c.rating === 'weakness').length} weaknesses`, '')}
        </div>
        <div class="an-grid hl-grid">
          <section class="an-section" id="hl-health" aria-labelledby="hl-health-title">
            <div class="an-head"><h3 id="hl-health-title">Deck health <span class="hl-head-score" data-band="${band(d.health.score)}">${d.health.score ?? '—'}</span></h3></div>
            <p class="an-note">${d.commander ? 'What every Commander deck needs, counted from rules text.' : 'A 60-card deck\'s essentials, counted from rules text.'} Open a row for the cards counted and where the target comes from.${d.unfinished ? ` Targets are scaled to the ${d.deckSize} of ${d.fullSize} cards in so far.` : ''}</p>
            <div class="hl-checks">${d.health.checks.filter((c) => c.applies !== false).map((c) => this.checkHtml(c, 'health')).join('')}</div>
          </section>
          <section class="an-section" id="hl-manabase" aria-labelledby="hl-mana-title">
            <div class="an-head"><h3 id="hl-mana-title">Mana base <span class="hl-head-score" data-band="${band(d.manabase.score)}">${d.manabase.score ?? '—'}</span></h3>
              <button type="button" class="btn btn-ghost btn-xs" data-hl-jump="packages" title="Land packages for every budget, with their scores and prices"><i class="ph ph-package"></i> Packages</button></div>
            <p class="an-note">Lands, colors and how reliably the deck casts its spells. Probabilities are worked out exactly; the commander check simulates 10,000 games.</p>
            <div class="hl-checks">${d.manabase.checks.filter((c) => c.applies !== false).map((c) => this.checkHtml(c, 'manabase')).join('')}</div>
          </section>
          <section class="an-section an-wide" id="hl-packages" aria-labelledby="hl-packages-title">${this.packages.html()}</section>
          ${hasPower ? `<section class="an-section an-wide" id="hl-power" aria-labelledby="hl-power-title">${this.powerHtml(d)}</section>` : ''}
          <section class="an-section an-wide" id="hl-cards" aria-labelledby="hl-cards-title">${this.cardsHtml(d)}</section>
        </div>
      </div>`;
    // Packages take a few seconds to build: start once the report for this deck is in
    if (!this.loading && this.key) this.packages.load(this.key);
  }

  headHtml(d) {
    const edh = d.edhrec;
    let edhText = '';
    if (edh?.error) edhText = `EDHREC: ${escapeHtml(edh.error)}`;
    else if (edh?.skipped) edhText = 'EDHREC not loaded yet';
    else if (edh) edhText = `EDHREC data for <a href="${escapeHtml(edh.url)}" target="_blank" rel="noopener">${escapeHtml((edh.names || []).join(' and '))}</a>${edh.decks ? ` (${Number(edh.decks).toLocaleString()} decks)` : ''}${edh.stale ? ', cached copy' : ''}`;
    return `<div class="hl-bar">
      <span class="hl-bar-item"><i class="ph ph-cards" aria-hidden="true"></i> ${d.deckSize}${d.unfinished ? ` of ${d.fullSize}` : ''} cards${d.formatLabel ? ` · ${escapeHtml(d.formatLabel)}` : ''}</span>
      ${d.unfinished ? '<span class="hl-bar-item hl-bar-warn"><i class="ph ph-hourglass-medium" aria-hidden="true"></i> Unfinished: counts are judged on pace</span>' : ''}
      ${edhText ? `<span class="hl-bar-item"><i class="ph ph-chart-bar" aria-hidden="true"></i> ${edhText}</span>` : ''}
      ${d.combos?.length ? `<span class="hl-bar-item"><i class="ph ph-lightning" aria-hidden="true"></i> ${d.combos.length} ${d.combos.length === 1 ? 'combo' : 'combos'} (Commander Spellbook)</span>` : ''}
      <span class="hl-bar-spacer"></span>
      <span class="hl-bar-item muted" title="Scores are saved per deck and worked out again when the deck changes">${d.cached ? 'Saved' : 'Scored'} ${escapeHtml(String(d.computed_at || '').slice(0, 16))}</span>
      <button type="button" class="btn btn-ghost btn-sm" data-hl="refresh"${this.loading ? ' disabled' : ''}><i class="ph ph-arrows-clockwise"></i> Rescore</button>
    </div>`;
  }

  scoreTile(id, label, score, sub, formula) {
    const value = score == null ? '—' : score;
    return `<button type="button" class="hl-score" data-hl-jump="${id}" data-band="${band(score)}" style="--p:${score ?? 0}" title="${escapeHtml(formula || `Show where the ${label.toLowerCase()} score comes from`)}">
      <span class="hl-ring" aria-hidden="true"><span>${value}</span></span>
      <span class="hl-score-text">
        <span class="an-tile-label">${label}</span>
        <span class="hl-score-sub">${escapeHtml(sub || '')}</span>
        ${formula ? `<span class="hl-score-formula">${escapeHtml(formula)}</span>` : ''}
      </span>
    </button>`;
  }

  checkHtml(c, section) {
    const key = `${section}:${c.id}`;
    const find = this.finds.get(c.id);
    const canFind = c.find && (c.rating === 'weakness' || c.rating === 'caution' || find);
    const cards = (c.cards || []);
    const chips = cards.length
      ? `<div class="hl-chips">${cards.slice(0, 60).map((x) => `<span class="hl-chip"${x.card_id ? ` data-preview="${escapeHtml(this.imageOf(x.card_id))}"` : ''}>${x.quantity > 1 ? `${x.quantity}× ` : ''}${escapeHtml(x.name)}${x.detail ? ` <small>${escapeHtml(x.detail)}</small>` : ''}</span>`).join('')}${cards.length > 60 ? `<span class="hl-chip muted">+${cards.length - 60} more</span>` : ''}</div>`
      : '';
    return `<details class="hl-check" data-rating="${c.rating || 'none'}" data-open-key="${key}"${this.open.has(key) ? ' open' : ''}>
      <summary>
        ${ratingPill(c.rating, { small: true })}
        <span class="hl-check-label">${escapeHtml(c.label)}</span>
        <span class="hl-check-value">${escapeHtml(c.display)}</span>
        <span class="hl-check-target" title="${escapeHtml(`Target: ${c.target}. ${c.source?.label || ''}`)}">target ${escapeHtml(c.target)}</span>
        ${canFind ? `<button type="button" class="btn btn-ghost btn-xs hl-find-btn" data-hl-find="${escapeHtml(c.id)}" data-role="${escapeHtml(c.find)}" title="Cards that add ${escapeHtml(c.label.toLowerCase())}, legal here and in your colors"><i class="ph ph-magnifying-glass"></i> Find cards</button>` : '<span class="hl-find-slot"></span>'}
      </summary>
      <div class="hl-check-body">
        <p class="hl-note">${escapeHtml(c.note || '')}${c.hint ? ` <strong>${escapeHtml(c.hint)}</strong>` : ''}</p>
        ${this.extraHtml(c)}
        ${chips}
        ${sourceHtml(c.source)}
        ${find ? this.findHtml(c, find) : ''}
      </div>
    </details>`;
  }

  /** Charts and tables some checks carry. */
  extraHtml(c) {
    if (c.id === 'commander-cast' && c.commander?.byTurn) {
      const turns = c.commander.byTurn.slice(0, 8);
      return `<div class="hl-turns" role="img" aria-label="Chance to cast ${escapeHtml(c.commander.name)} by each turn">${turns.map((p, i) => `<span class="hl-turn${i + 1 === c.commander.turn ? ' is-curve' : ''}" title="Turn ${i + 1}: ${p}%"><span class="hl-turn-bar"><span style="height:${p}%"></span></span><small>T${i + 1}</small><small>${Math.round(p)}%</small></span>`).join('')}</div>`;
    }
    if (c.id === 'color-balance' && c.colors?.length) {
      return `<table class="an-table hl-mini"><thead><tr><th>Color</th><th class="num">Pips</th><th class="num">Share</th><th class="num">Sources</th><th class="num">Share</th></tr></thead><tbody>${c.colors.map((r) => `<tr><td>${formatMana(`{${r.color}}`)}</td><td class="num">${r.pips}</td><td class="num">${r.pipShare}%</td><td class="num">${r.sources}</td><td class="num">${r.sourceShare}%</td></tr>`).join('')}</tbody></table>`;
    }
    if (c.id === 'curve' && c.curve) {
      const max = Math.max(1, ...Object.values(c.curve));
      return `<div class="hl-curve" role="img" aria-label="Mana curve">${[0, 1, 2, 3, 4, 5, 6, 7].map((mv) => `<span class="hl-turn" title="${mv === 7 ? '7+' : mv} mana: ${c.curve[mv] || 0}"><span class="hl-turn-bar"><span style="height:${((c.curve[mv] || 0) / max) * 100}%"></span></span><small>${mv === 7 ? '7+' : mv}</small><small>${c.curve[mv] || 0}</small></span>`).join('')}</div>`;
    }
    return '';
  }

  findHtml(c, find) {
    const head = `<div class="hl-find-head"><strong>Cards for ${escapeHtml(c.label.toLowerCase())}</strong>
      <label class="hl-inline"><input type="checkbox" data-hl-owned="${escapeHtml(c.id)}"${find.owned ? ' checked' : ''}> Only cards I own</label>
      <button type="button" class="icon-btn" data-hl-find-close="${escapeHtml(c.id)}" aria-label="Close"><i class="ph ph-x"></i></button></div>`;
    if (find.loading) return `<div class="hl-find">${head}<p class="muted"><i class="ph ph-spinner"></i> Searching…</p></div>`;
    if (find.error) return `<div class="hl-find">${head}<p class="muted">${escapeHtml(find.error)}</p></div>`;
    const r = find.data;
    const ranking = r.ranking === 'edhrec' ? 'Ranked by EDHREC: how often this commander\'s decks play it, plus synergy.' : 'Ranked by how widely played each card is (EDHREC rank).';
    return `<div class="hl-find">${head}
      <p class="an-note">${ranking} Legal in ${escapeHtml(r.legality || 'this format')}${r.colors ? `, inside ${escapeHtml(r.colors.join('') || 'colorless')}` : ''}, not already in the deck.</p>
      ${r.cards.length ? `<ul class="hl-list">${r.cards.map((x) => this.candidateHtml(x)).join('')}</ul>` : '<p class="muted">Nothing found.</p>'}
    </div>`;
  }

  candidateHtml(x, { showLift = false } = {}) {
    const signal = showLift
      ? [x.lift ? `${x.lift.toFixed(2)}× lift` : null, x.commander_inclusion != null ? `${pct(x.commander_inclusion)} with your commander` : x.inclusion != null ? `${pct(x.inclusion)} of decks` : null].filter(Boolean).join(' · ')
      : x.inclusion != null
        ? `${pct(x.inclusion)} of decks${x.synergy ? ` · ${x.synergy > 0 ? '+' : ''}${pct(x.synergy)} syn.` : ''}`
        : x.edhrec_rank ? `rank #${x.edhrec_rank}` : '';
    const own = x.in_deck ? '<span class="hl-own is-in">In deck</span>'
      : x.free > 0 ? `<span class="hl-own is-free" title="Copies no deck is using">${x.free} free</span>`
        : x.owned > 0 ? `<span class="hl-own" title="You own copies, all in other decks">Own ${x.owned}</span>` : '<span></span>';
    return `<li class="hl-cand">
      <span class="hl-cand-name" data-preview="${escapeHtml(x.image_url || '')}">${escapeHtml(x.name)}</span>
      <span class="hl-cand-cost">${x.mana_cost ? formatMana(x.mana_cost) : ''}</span>
      <span class="hl-cand-signal">${escapeHtml(signal)}</span>
      ${own}
      <span class="hl-cand-price">${money(x.price)}</span>
      ${x.in_deck || !x.printing_id ? '<span></span>' : `<button type="button" class="btn btn-ghost btn-xs" data-hl-add="${x.printing_id}" data-name="${escapeHtml(x.name)}" title="Add to the main deck"><i class="ph ph-plus"></i> Add</button>`}
    </li>`;
  }

  powerHtml(d) {
    const p = d.power;
    const tiers = p.tiers || [];
    const strip = tiers.map((t, i) => {
      const next = tiers[i + 1]?.min ?? 100;
      return `<span class="hl-tier${p.tier?.id === t.id ? ' is-current' : ''}" style="flex:${next - t.min}">${escapeHtml(t.label)}</span>`;
    }).join('');
    const bracket = p.bracket
      ? `Commander bracket ${p.bracket.bracket} keeps this score between ${p.bracket.band[0]} and ${p.bracket.band[1]}${p.bracket.adjusted ? ` (the cards alone read ${p.raw})` : ''}.`
      : 'No Commander bracket estimate yet. When there is one, the score stays inside that bracket\'s range.';
    return `<div class="an-head"><h3 id="hl-power-title">Power level <span class="hl-head-score" data-band="${band(p.score)}">${p.score}</span> <span class="muted">${escapeHtml(p.tier?.label || '')}</span></h3></div>
      <div class="hl-tiers" role="img" aria-label="Power ${p.score} of 100, ${escapeHtml(p.tier?.label || '')}">${strip}<i class="hl-tier-mark" style="left:${p.score}%"></i></div>
      <p class="an-note">${escapeHtml(p.note || '')} ${escapeHtml(bracket)}</p>
      <div class="hl-checks">${p.components.map((c) => {
        const key = `power:${c.id}`;
        const cards = c.cards || [];
        return `<details class="hl-check hl-comp" data-open-key="${key}"${this.open.has(key) ? ' open' : ''}>
          <summary>
            <span class="hl-comp-bar" title="${c.points} of 100"><span style="width:${c.points}%" data-band="${band(c.points)}"></span></span>
            <span class="hl-check-label">${escapeHtml(c.label)} <small class="muted">${c.share}%</small></span>
            <span class="hl-check-value">${escapeHtml(c.display)}</span>
            <span class="hl-check-target">${c.points}/100</span>
          </summary>
          <div class="hl-check-body"><p class="hl-note">${escapeHtml(c.note)}</p>
            ${cards.length ? `<div class="hl-chips">${cards.slice(0, 40).map((x) => `<span class="hl-chip"${x.card_id ? ` data-preview="${escapeHtml(this.imageOf(x.card_id))}"` : ''}>${x.quantity > 1 ? `${x.quantity}× ` : ''}${escapeHtml(x.name)}${x.detail ? ` <small>${escapeHtml(x.detail)}</small>` : ''}</span>`).join('')}${cards.length > 40 ? `<span class="hl-chip muted">+${cards.length - 40} more</span>` : ''}</div>` : ''}
          </div>
        </details>`;
      }).join('')}</div>`;
  }

  cardsHtml(d) {
    const counts = { all: 0, strong: 0, earns: 0, review: 0 };
    for (const c of d.cards) {
      if (c.rating.id === 'commander') continue;
      counts.all++;
      counts[c.rating.id]++;
    }
    const filters = [['all', 'All'], ['strong', 'Strong slot'], ['earns', 'Earns its slot'], ['review', 'Worth reviewing']];
    const shown = d.cards.filter((c) => this.cardFilter === 'all' || c.rating.id === this.cardFilter || c.rating.id === 'commander')
      .sort((a, b) => (a.score ?? 101) - (b.score ?? 101) || a.name.localeCompare(b.name))
      .sort((a, b) => (b.is_commander ? 1 : 0) - (a.is_commander ? 1 : 0));
    return `<div class="an-head"><h3 id="hl-cards-title">Card evaluation</h3>
        <div class="seg" role="radiogroup">${filters.map(([id, label]) => `<button type="button" class="seg-btn${this.cardFilter === id ? ' active' : ''}" data-hl-filter="${id}" role="radio" aria-checked="${this.cardFilter === id}">${label} <small>${counts[id]}</small></button>`).join('')}</div></div>
      <p class="an-note">Each card starts at 40 and gains or loses points for the roles it fills (more when the deck is short of them), ${d.edhrec && !d.edhrec.error ? 'how often this commander\'s decks play it on EDHREC and its synergy' : 'how widely played it is (EDHREC rank)'}, its mana value against what it does, and whether it fits the deck's themes. 70+ is a strong slot, under 45 worth reviewing. Weakest first.</p>
      <div class="hl-cards">${shown.map((c) => this.cardRowHtml(c)).join('')}</div>`;
  }

  cardRowHtml(c) {
    const key = `card:${c.card_id}`;
    const top = c.reasons.filter((r) => r.points !== 0).sort((a, b) => Math.abs(b.points) - Math.abs(a.points))[0] || c.reasons[0];
    const rel = this.related.get(c.card_id);
    return `<details class="hl-card" data-card-rating="${c.rating.id}" data-open-key="${key}"${this.open.has(key) ? ' open' : ''}>
      <summary>
        <span class="hl-card-rating" data-card-rating="${c.rating.id}"><i class="ph-fill ${CARD_RATING_ICON[c.rating.id] || 'ph-circle'}" aria-hidden="true"></i> ${escapeHtml(c.rating.label)}</span>
        <span class="hl-card-score">${c.score ?? ''}</span>
        <span class="hl-card-name" data-preview="${escapeHtml(this.imageOf(c.card_id))}">${c.quantity > 1 ? `${c.quantity}× ` : ''}${escapeHtml(c.name)}</span>
        <span class="hl-card-roles">${c.roles.map((r) => `<span class="hl-role">${escapeHtml(r)}</span>`).join('')}</span>
        <span class="hl-card-reason">${top ? escapeHtml(top.text) : ''}</span>
      </summary>
      <div class="hl-card-body">
        <ul class="hl-reasons">${c.reasons.map((r) => `<li data-sign="${r.points > 0 ? 'up' : r.points < 0 ? 'down' : 'flat'}"><span class="hl-pts">${r.points > 0 ? `+${r.points}` : r.points < 0 ? r.points : '·'}</span> ${escapeHtml(r.text)}</li>`).join('')}</ul>
        <div class="hl-card-actions">
          <button type="button" class="btn btn-ghost btn-xs" data-hl-related="similar" data-card="${c.card_id}"><i class="ph ph-copy-simple"></i> Find similar</button>
          <button type="button" class="btn btn-ghost btn-xs" data-hl-related="played" data-card="${c.card_id}"><i class="ph ph-users-three"></i> Played together</button>
          ${c.card_id ? `<button type="button" class="btn btn-ghost btn-xs" data-hl-card="${c.card_id}"><i class="ph ph-info"></i> Details</button>` : ''}
        </div>
        ${rel ? this.relatedHtml(c, rel) : ''}
      </div>
    </details>`;
  }

  relatedHtml(c, rel) {
    const title = rel.kind === 'similar' ? `Similar to ${c.name}` : `Played with ${c.name}`;
    if (rel.loading) return `<div class="hl-find"><p class="muted"><i class="ph ph-spinner"></i> Asking EDHREC…</p></div>`;
    if (rel.error) return `<div class="hl-find"><p class="muted">${escapeHtml(rel.error)}</p></div>`;
    const list = rel.kind === 'similar' ? rel.data.similar : rel.data.playedWith;
    const note = rel.kind === 'similar'
      ? 'EDHREC\'s similar cards, kept to what this deck can play.'
      : 'Cards EDHREC sees in the same decks most often relative to chance (lift), kept to what this deck can play.';
    return `<div class="hl-find"><div class="hl-find-head"><strong>${escapeHtml(title)}</strong>
      <a href="${escapeHtml(rel.data.card?.url || '#')}" target="_blank" rel="noopener" class="muted">EDHREC</a>
      <button type="button" class="icon-btn" data-hl-related-close="${c.card_id}" aria-label="Close"><i class="ph ph-x"></i></button></div>
      <p class="an-note">${note}${rel.data.error ? ` ${escapeHtml(rel.data.error)}` : ''}</p>
      ${list?.length ? `<ul class="hl-list">${list.map((x) => this.candidateHtml(x, { showLift: true })).join('')}</ul>` : '<p class="muted">Nothing that fits this deck.</p>'}</div>`;
  }

  // ---- Events ----

  async runFind(checkId, role, owned = false) {
    this.finds.set(checkId, { loading: true, owned });
    this.open.add(`health:${checkId}`);
    this.open.add(`manabase:${checkId}`);
    this.render();
    try {
      const data = await api.findHealthCards(this.host.getDeckId(), role, { owned: owned ? 'owned' : 'all' });
      this.finds.set(checkId, { data, owned });
    } catch (err) {
      this.finds.set(checkId, { error: err.message, owned });
    }
    this.render();
  }

  async runRelated(cardId, kind) {
    const prev = this.related.get(cardId);
    if (prev?.data) {
      this.related.set(cardId, { ...prev, kind });
      return this.render();
    }
    this.related.set(cardId, { kind, loading: true });
    this.render();
    try {
      const data = await api.getHealthRelated(this.host.getDeckId(), cardId);
      this.related.set(cardId, { kind, data });
    } catch (err) {
      this.related.set(cardId, { kind, error: err.message });
    }
    this.render();
  }

  onClick(e) {
    if (this.packages.onClick(e)) return;
    const t = e.target.closest('button, [data-hl-jump]');
    if (!t) return;
    if (t.closest('summary') && t.matches('button')) e.preventDefault(); // buttons in a summary don't toggle it
    if (t.dataset.hl === 'refresh') return this.load(true);
    if (t.dataset.hlJump) {
      const target = this.el.querySelector(t.dataset.hlJump === 'global' ? '.hl-grid' : `#hl-${t.dataset.hlJump}`);
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    if (t.dataset.hlFind) return this.runFind(t.dataset.hlFind, t.dataset.role);
    if (t.dataset.hlFindClose) {
      this.finds.delete(t.dataset.hlFindClose);
      return this.render();
    }
    if (t.dataset.hlFilter) {
      this.cardFilter = t.dataset.hlFilter;
      return this.render();
    }
    if (t.dataset.hlRelated) return this.runRelated(Number(t.dataset.card), t.dataset.hlRelated);
    if (t.dataset.hlRelatedClose) {
      this.related.delete(Number(t.dataset.hlRelatedClose));
      return this.render();
    }
    if (t.dataset.hlCard) return this.host.showCard?.({ card_id: Number(t.dataset.hlCard) });
    if (t.dataset.hlAdd) {
      t.disabled = true;
      Promise.resolve(this.host.addCard?.(Number(t.dataset.hlAdd), 'mainboard'))
        .then(() => showToast(`Added ${t.dataset.name}`, 'success', 1500))
        .catch((err) => {
          t.disabled = false;
          showToast(`Couldn't add: ${err.message}`, 'error');
        });
    }
  }

  onChange(e) {
    if (this.packages.onChange(e)) return;
    const t = e.target;
    if (t.dataset.hlOwned) {
      const check = [...(this.data?.health.checks || []), ...(this.data?.manabase.checks || [])].find((c) => c.id === t.dataset.hlOwned);
      if (check) this.runFind(check.id, check.find, t.checked);
    }
  }
}
