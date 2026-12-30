/**
 * Budget upgrades for a deck: candidates from EDHREC (commander decks) or the format's card pool,
 * scored by fit × what the deck is short of ÷ price, cards you own first, each paired with the deck
 * card it would replace, filled greedily under a budget. Scoring is in utils/upgrades.js.
 */
import { currencySymbol } from '../utils/priceSource.js';
import api from '../services/api.js';
import { formatMana, showToast } from '../utils/ui.js';
import { planUpgrades } from '../utils/upgrades.js';
import { ROLES } from '../utils/cubeInsights.js';
import { escapeHtml } from './combos.js';

const money = (n) => (n == null ? '—' : `${currencySymbol()}${Number(n).toFixed(2)}`);
const ROLE_LABEL = { ...Object.fromEntries(ROLES.map((r) => [r.id, r.label])), land: 'Land' };
const PREFS_KEY = 'deckUpgrades.prefs';

function readPrefs() {
  try {
    return { budget: 25, max: 10, ownedFirst: true, useDecks: false, role: '', ...JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') };
  } catch {
    return { budget: 25, max: 10, ownedFirst: true, useDecks: false, role: '' };
  }
}

export class DeckUpgrades {
  /**
   * @param host.container, host.getDeckId, host.getDeck
   * @param host.apply  (rows, board, cut) => Promise: add rows' cards to `board`, cutting their partners when `cut`
   * @param host.showCard, host.preview, host.hidePreview
   */
  constructor(host) {
    this.host = host;
    this.el = host.container;
    this.visible = false;
    this.data = null;
    this.key = null;
    this.error = null;
    this.prefs = readPrefs();
    this.overrides = new Map(); // card_id → picked, set by hand
    this.el.addEventListener('click', (e) => this.onClick(e));
    this.el.addEventListener('change', (e) => this.onChange(e));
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
    this.overrides.clear();
  }

  savePrefs() {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(this.prefs));
    } catch {
      // Only a convenience
    }
  }

  deckKey() {
    const deck = this.host.getDeck();
    return `${this.host.getDeckId()}|${deck?.format}|${(deck?.cards || []).map((c) => `${c.card_id}:${c.quantity}:${c.board_type}:${c.is_commander ? 1 : 0}:${c.owned_quantity ?? ''}`).sort().join(',')}`;
  }

  async load() {
    const key = this.deckKey();
    if (key === this.key && this.data) return this.render();
    this.key = key;
    this.loading = true;
    this.render();
    try {
      const data = await api.getDeckUpgrades(this.host.getDeckId());
      if (key !== this.key) return;
      this.data = data;
      this.error = null;
      this.overrides.clear();
    } catch (err) {
      this.error = err.message;
    } finally {
      this.loading = false;
    }
    if (this.visible) this.render();
  }

  plan() {
    const d = this.data;
    const plan = planUpgrades(d.candidates, {
      deckCards: d.deckCards,
      commander: !!d.commander,
      deckSize: d.deckSize,
      useDecks: this.prefs.useDecks,
      ownedFirst: this.prefs.ownedFirst,
      role: this.prefs.role,
      budget: this.prefs.budget,
      max: this.prefs.max,
    });
    // Hand-picked rows override the greedy fill
    let total = 0;
    plan.rows = plan.rows.map((r) => {
      const picked = this.overrides.has(r.card_id) ? this.overrides.get(r.card_id) : r.picked;
      if (picked) total += r.cost ?? 0;
      return { ...r, picked, running: picked ? Math.round(total * 100) / 100 : null };
    });
    plan.total = Math.round(total * 100) / 100;
    plan.count = plan.rows.filter((r) => r.picked).length;
    return plan;
  }

  render() {
    if (!this.visible) return;
    const d = this.data;
    if (!d) {
      this.el.innerHTML = this.error
        ? `<div class="grid-message"><i class="ph ph-warning"></i><h3>Couldn't find upgrades</h3><p>${escapeHtml(this.error)}</p></div>`
        : '<div class="grid-message"><i class="ph ph-spinner"></i><p>Finding upgrades…</p></div>';
      return;
    }
    if (d.commander && d.identitySource === 'no-commander') {
      this.el.innerHTML = '<div class="grid-message"><i class="ph ph-crown"></i><h3>Choose a commander first</h3><p>Upgrades for commander decks come from EDHREC\'s page for your commander.</p></div>';
      return;
    }
    const p = this.prefs;
    const plan = this.plan();
    const source = d.source === 'edhrec'
      ? `From <a href="${escapeHtml(d.edhrec.url)}" target="_blank" rel="noopener">EDHREC's page for ${escapeHtml(d.edhrec.names.join(' and '))}</a> (${(d.edhrec.decks || 0).toLocaleString()} decks${d.edhrec.stale ? ', cached copy: EDHREC didn\'t answer' : ''}).`
      : `${d.edhrec?.error ? `${escapeHtml(d.edhrec.error)}, so these are ` : ''}Popular cards legal in ${escapeHtml(d.deck.label || 'this format')}${d.colors ? ' in the deck\'s colors' : ''}, by EDHREC rank.`;
    const targeted = Object.entries(plan.targets).filter(([, n]) => n > 0);
    const needs = targeted.map(([r, n]) => {
      const have = plan.counts[r] || 0;
      return `<span class="tag-chip${have < n ? ' up-short' : ''}" title="${have} in the deck, ${n} is typical">${ROLE_LABEL[r] || r} <strong>${have}</strong>/${n}</span>`;
    }).join('');
    const rows = plan.rows.slice(0, 80).map((r) => this.rowHtml(r)).join('');
    this.el.innerHTML = `
      <div class="up-controls">
        <label class="up-field">Budget <span class="up-money"><span>${currencySymbol()}</span><input type="number" min="0" step="1" value="${p.budget}" data-pref="budget" aria-label="Budget in dollars"></span></label>
        <label class="up-field">Swaps <input type="number" min="1" max="40" step="1" value="${p.max}" data-pref="max" aria-label="Most swaps"></label>
        <label class="up-field">Role
          <select data-pref="role"><option value="">Any role</option>${[...ROLES.map((r) => [r.id, r.label]), ['land', 'Land']].map(([v, l]) => `<option value="${v}"${p.role === v ? ' selected' : ''}>${l}</option>`).join('')}</select>
        </label>
        <label class="col-check"><input type="checkbox" data-pref="ownedFirst"${p.ownedFirst ? ' checked' : ''}> Owned first</label>
        <label class="col-check"><input type="checkbox" data-pref="useDecks"${p.useDecks ? ' checked' : ''}> Take copies from my other decks</label>
      </div>
      <p class="an-note">${source} Score = fit × what the deck is short of ÷ (1 + price). Copies no deck is using cost ${currencySymbol()}0. Each pick is paired with the weakest card in the deck that does the same job.</p>
      <div class="up-needs">${needs}</div>
      <div class="up-summary">
        <strong>${plan.count}</strong> picked · <strong>${money(plan.total)}</strong> of ${money(p.budget)}
        <span class="up-apply">
          <button type="button" class="btn btn-secondary btn-sm" data-apply="maybeboard"${plan.count ? '' : ' disabled'}><i class="ph ph-lightbulb"></i> Add to maybeboard</button>
          <button type="button" class="btn btn-primary btn-sm" data-apply="swap"${plan.count ? '' : ' disabled'}><i class="ph ph-arrows-left-right"></i> Swap into deck</button>
        </span>
      </div>
      <div class="col-table-wrap">
        <table class="an-table up-table">
          <thead><tr><th><span class="sr-only">Pick</span></th><th>Add</th><th>Role</th><th>Fit</th><th>Yours?</th><th>Cut</th><th class="num">Cost</th><th class="num">Total</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="8" class="muted">Nothing fits these settings.</td></tr>'}</tbody>
        </table>
      </div>
      ${plan.rows.length > 80 ? `<p class="muted">Best 80 of ${plan.rows.length} shown.</p>` : ''}`;
  }

  rowHtml(r) {
    const fit = r.inclusion != null
      ? `${Math.round(r.inclusion * 100)}%${r.synergy ? ` <span class="muted">${r.synergy > 0 ? '+' : ''}${Math.round(r.synergy * 100)}% syn.</span>` : ''}`
      : r.edhrec_rank != null ? `#${r.edhrec_rank.toLocaleString()}` : '—';
    let yours;
    if (r.source === 'free') yours = `<span class="cb-own"><i class="ph-fill ph-check-circle"></i> ${r.free} free</span>`;
    else if (r.source === 'decks') yours = `<span class="cb-own cb-own-deck" title="${escapeHtml(r.decks.map((d) => d.name).join(', '))}"><i class="ph-fill ph-arrows-left-right"></i> In ${escapeHtml(r.decks[0]?.name || 'a deck')}${r.decks.length > 1 ? ` +${r.decks.length - 1}` : ''}</span>`;
    else yours = `<span class="muted">${money(r.price)}</span>`;
    const cut = r.cut
      ? `<button type="button" class="link-btn" data-card="${r.cut.card_id}" data-preview="${escapeHtml(r.cut.image_url || '')}">${escapeHtml(r.cut.name)}</button>${r.cutReason === 'weakest' ? ' <span class="muted" title="Nothing weaker does the same job">weakest</span>' : ''}`
      : '<span class="muted">add only</span>';
    return `<tr class="${r.picked ? 'is-picked' : ''}">
      <td><input type="checkbox" data-pick="${r.card_id}"${r.picked ? ' checked' : ''}${r.cost == null ? ' disabled title="No price"' : ''} aria-label="Pick ${escapeHtml(r.name)}"></td>
      <th scope="row" class="col-name"><button type="button" class="link-btn" data-card="${r.card_id}" data-preview="${escapeHtml(r.image_url || '')}">${escapeHtml(r.name)}</button> <span class="col-cost">${formatMana(r.mana_cost || '')}</span></th>
      <td>${r.primary ? escapeHtml(ROLE_LABEL[r.primary] || r.primary) : '<span class="muted">—</span>'}</td>
      <td>${fit}</td>
      <td>${yours}</td>
      <td>${cut}</td>
      <td class="num">${r.cost == null ? '—' : money(r.cost)}</td>
      <td class="num">${r.running == null ? '' : money(r.running)}</td>
    </tr>`;
  }

  onChange(e) {
    const pref = e.target.dataset.pref;
    if (pref) {
      this.prefs[pref] = e.target.type === 'checkbox' ? e.target.checked : (pref === 'role' ? e.target.value : Math.max(0, Number(e.target.value) || 0));
      if (pref === 'max') this.prefs.max = Math.max(1, Math.min(40, this.prefs.max));
      this.overrides.clear();
      this.savePrefs();
      return this.render();
    }
    const pick = e.target.dataset.pick;
    if (pick) {
      this.overrides.set(Number(pick), e.target.checked);
      this.render();
    }
  }

  async onClick(e) {
    const apply = e.target.closest('[data-apply]');
    if (apply) {
      const rows = this.plan().rows.filter((r) => r.picked && r.printing_id);
      if (!rows.length) return;
      apply.disabled = true;
      try {
        const swap = apply.dataset.apply === 'swap';
        await this.host.apply(rows, swap ? 'mainboard' : 'maybeboard', swap);
        showToast(swap ? `Swapped in ${rows.length} card${rows.length === 1 ? '' : 's'}` : `Added ${rows.length} to the maybeboard`, 'success');
      } catch (err) {
        showToast(err.message, 'error');
        apply.disabled = false;
      }
      return;
    }
    const card = e.target.closest('[data-card]');
    if (card && card.dataset.card) this.host.showCard?.({ card_id: Number(card.dataset.card) });
  }
}
