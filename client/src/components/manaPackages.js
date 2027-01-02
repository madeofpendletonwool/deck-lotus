/**
 * Mana base packages, in the deck's Health view: for each budget tier (Economy → No limit) the land
 * set that scores best on the mana base checks within the tier's price limits, with its price,
 * what you'd buy, its predicted mana base score, and the lands going in and out. One click swaps
 * the deck's lands to a package, after saving the deck as a version so it can be undone.
 *
 * Built on the server (GET /api/health/decks/:id/mana-packages, shared/manaPackages.js). Options
 * and the user's own tier budgets are kept in localStorage.
 */
import { currencySymbol, inDollars } from '../utils/priceSource.js';
import api from '../services/api.js';
import { showToast, confirmDialog } from '../utils/ui.js';
import { escapeHtml } from './combos.js';
import '../styles/manaPackages.css';

const OPTIONS_KEY = 'deckLotus.manaPackages.options';
const LIMITS_KEY = 'deckLotus.manaPackages.limits';
const COLOR_NAMES = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green' };
const money = (n) => (n == null ? '—' : `${currencySymbol()}${Number(n) >= 100 ? Math.round(Number(n)).toLocaleString() : Number(n).toFixed(2)}`);
const band = (score) => (score == null ? 'none' : score >= 85 ? 'strength' : score >= 65 ? 'adequate' : score >= 35 ? 'caution' : 'weakness');
const RATING_LABEL = { strength: 'Strength', adequate: 'Adequate', caution: 'Caution', weakness: 'Weakness' };
const RATING_RANK = { weakness: 0, caution: 1, adequate: 2, strength: 3 };

function readJson(key, fallback) {
  try {
    const v = JSON.parse(localStorage.getItem(key) || 'null');
    return v && typeof v === 'object' ? v : fallback;
  } catch {
    return fallback;
  }
}

export class ManaPackages {
  /**
   * @param host.getDeckId, host.reload () => Promise (refetch the deck after applying),
   * @param host.rerender () => void, host.currentChecks () => mana base checks from the Health report
   * @param host.imageOf (cardId) => image url, for previews
   */
  constructor(host) {
    this.host = host;
    this.options = { landCount: 'current', preferOwned: false, swapUtility: false, keepDeckLands: true, ...readJson(OPTIONS_KEY, {}) };
    this.limits = readJson(LIMITS_KEY, {});
    this.data = null;
    this.error = null;
    this.loading = false;
    this.key = null;
    this.selected = null;
    this.editing = false;
    this.applying = false;
    this.applied = null; // { deckId, version, label } after an apply, for Undo
  }

  reset() {
    this.data = null;
    this.error = null;
    this.key = null;
    this.selected = null;
    this.applied = null;
  }

  query() {
    const q = new URLSearchParams();
    q.set('landCount', this.options.landCount);
    if (this.options.preferOwned) q.set('preferOwned', '1');
    if (this.options.swapUtility) q.set('swapUtility', '1');
    if (!this.options.keepDeckLands) q.set('keepDeckLands', '0');
    if (Object.keys(this.limits).length) q.set('limits', JSON.stringify(this.limits));
    return q.toString();
  }

  /** Load for the deck as it is (deckKey from the Health view), unless already loaded. */
  async load(deckKey, { force = false } = {}) {
    const key = `${deckKey}#${this.query()}`;
    if (!force && key === this.key && (this.data || this.loading)) return;
    this.key = key;
    this.loading = true;
    this.error = null;
    this.host.rerender();
    try {
      const data = await api.getManaPackages(this.host.getDeckId(), this.query());
      if (key !== this.key) return;
      this.data = data;
      if (!data.packages?.some((p) => p.id === this.selected)) this.selected = this.defaultTier(data);
    } catch (err) {
      if (key !== this.key) return;
      this.error = err.message;
    } finally {
      if (key === this.key) this.loading = false;
    }
    this.host.rerender();
  }

  /** The cheapest tier that reaches the best score on offer. */
  defaultTier(data) {
    const packs = data?.packages || [];
    const best = Math.max(...packs.map((p) => p.score ?? -1));
    return (packs.find((p) => p.score === best && p.changed) || packs[0])?.id || null;
  }

  // ---- Rendering ----

  html() {
    const d = this.data;
    const head = `<div class="an-head"><h3 id="hl-packages-title">Mana base packages</h3>${this.optionsHtml()}</div>`;
    const banner = this.applied && this.applied.deckId === this.host.getDeckId()
      ? `<div class="mp-banner" role="status"><i class="ph-fill ph-check-circle" aria-hidden="true"></i>
          <span>Applied the ${escapeHtml(this.applied.label)} mana base. The deck as it was is saved as “${escapeHtml(this.applied.version.name)}”.</span>
          <button type="button" class="btn btn-ghost btn-xs" data-mp="undo"${this.applying ? ' disabled' : ''}><i class="ph ph-arrow-counter-clockwise"></i> Undo</button>
          <button type="button" class="icon-btn" data-mp="dismiss" aria-label="Dismiss"><i class="ph ph-x"></i></button></div>`
      : '';
    if (d && d.applicable === false) {
      return `${head}${banner}<p class="an-note">${escapeHtml(d.reason || 'Not available for this deck.')}</p>`;
    }
    const intro = '<p class="an-note">For each budget, the lands that score best on the mana base checks above, chosen by trying lands one at a time and rescoring the deck. Lands that do something besides fixing (utility and creature lands, Ancient Tomb, Gaea\'s Cradle) stay. Prices are each land\'s cheapest printing. A tier only swaps lands when that raises the score by a point or more.</p>';
    if (!d) {
      const msg = this.error
        ? `<p class="mp-msg"><i class="ph ph-warning"></i> Couldn't build packages: ${escapeHtml(this.error)} <button type="button" class="btn btn-ghost btn-xs" data-mp="retry">Try again</button></p>`
        : '<p class="mp-msg"><i class="ph ph-spinner mp-spin"></i> Building packages: trying lands against the mana base checks…</p>';
      return `${head}${banner}${intro}${this.editing ? this.limitsHtml() : ''}${msg}`;
    }
    const sel = d.packages.find((p) => p.id === this.selected) || d.packages[0];
    return `${head}${banner}${intro}
      ${this.editing ? this.limitsHtml() : ''}
      ${this.summaryHtml(d)}
      <div class="mp-tiers${this.loading ? ' is-loading' : ''}" role="radiogroup" aria-label="Budget tiers">${d.packages.map((p) => this.tierHtml(p, d, p.id === sel?.id)).join('')}</div>
      ${sel ? this.detailHtml(sel, d) : ''}`;
  }

  optionsHtml() {
    const o = this.options;
    const d = this.data;
    const karsten = d?.current?.karsten;
    const current = d?.current?.landCount;
    return `<div class="mp-options">
      <div class="seg seg-sm" role="radiogroup" aria-label="Land count">
        <button type="button" class="seg-btn${o.landCount === 'current' ? ' active' : ''}" data-mp-count="current" role="radio" aria-checked="${o.landCount === 'current'}" title="Keep the deck's land count">Current${current != null ? ` <small>${current}</small>` : ''}</button>
        <button type="button" class="seg-btn${o.landCount === 'karsten' ? ' active' : ''}" data-mp-count="karsten" role="radio" aria-checked="${o.landCount === 'karsten'}" title="Frank Karsten's land count for this deck's curve">Karsten${karsten != null ? ` <small>${karsten}</small>` : ''}</button>
      </div>
      <label class="hl-inline"><input type="checkbox" data-mp-opt="preferOwned"${o.preferOwned ? ' checked' : ''}> Prefer lands I own</label>
      <label class="hl-inline" title="Lands the deck already plays cost nothing toward a tier's budget, so a cheaper tier never trades one down"><input type="checkbox" data-mp-opt="keepDeckLands"${o.keepDeckLands ? ' checked' : ''}> Deck lands are free</label>
      <label class="hl-inline" title="Also replace utility lands, creature lands and other lands that don't fix two colors"><input type="checkbox" data-mp-opt="swapUtility"${o.swapUtility ? ' checked' : ''}> Swap utility lands too</label>
      <button type="button" class="btn btn-ghost btn-xs" data-mp="limits" aria-expanded="${this.editing}"><i class="ph ph-sliders-horizontal"></i> Budgets</button>
    </div>`;
  }

  limitsHtml() {
    const tiers = this.data?.tiers || [];
    if (!tiers.length) return '';
    const val = (id, k, def) => {
      const v = this.limits[id]?.[k];
      return v === undefined ? (def ?? '') : v === null ? '' : v;
    };
    return `<form class="mp-limits" data-mp-form="limits">
      <p class="an-note">Price ceilings in ${inDollars() ? 'dollars' : 'euros'}. Leave a box empty for no limit. Lands you own count as ${currencySymbol()}0 when “Prefer lands I own” is on.</p>
      <div class="mp-limits-grid">
        <span></span><span class="muted">Per land</span><span class="muted">Total</span>
        ${tiers.filter((t) => t.id !== 'nolimit').map((t) => `
          <label for="mp-${t.id}-per">${escapeHtml(t.label)}</label>
          <input id="mp-${t.id}-per" class="input input-sm" type="number" min="0" step="0.5" inputmode="decimal" name="${t.id}.perLand" value="${escapeHtml(val(t.id, 'perLand', t.defaults.perLand))}" placeholder="none">
          <input class="input input-sm" type="number" min="0" step="5" inputmode="decimal" name="${t.id}.total" value="${escapeHtml(val(t.id, 'total', t.defaults.total))}" placeholder="none" aria-label="${escapeHtml(t.label)} total">`).join('')}
      </div>
      <div class="mp-limits-actions">
        <button type="submit" class="btn btn-primary btn-xs">Rebuild</button>
        <button type="button" class="btn btn-ghost btn-xs" data-mp="limits-reset">Defaults</button>
      </div>
    </form>`;
  }

  summaryHtml(d) {
    const parts = [`${d.current.landCount} lands now`, `mana base ${d.current.score ?? '—'}`];
    if (d.current.mdfc) parts.push(`${d.current.mdfc} spell/land ${d.current.mdfc === 1 ? 'card stays' : 'cards stay'}`);
    if (d.current.kept?.length) parts.push(`keeping ${d.current.kept.map((k) => escapeHtml(k.name)).join(', ')}`);
    const size = d.sizeChange
      ? `<p class="mp-warn"><i class="ph ph-warning" aria-hidden="true"></i> Karsten's count is ${d.landCount} lands: ${d.sizeChange > 0 ? `${d.sizeChange} more` : `${-d.sizeChange} fewer`} than now. Applying takes the deck from ${d.deckSize} to ${d.deckSize + d.sizeChange} cards, so ${d.sizeChange > 0 ? `cut ${d.sizeChange} ${d.sizeChange === 1 ? 'spell' : 'spells'}` : `add ${-d.sizeChange} ${d.sizeChange === -1 ? 'spell' : 'spells'}`} afterwards.</p>`
      : d.current.karsten !== d.current.landCount && this.options.landCount === 'current'
        ? `<p class="an-note">Karsten's formula suggests ${d.current.karsten} lands for this curve (${d.current.karstenTarget ?? d.current.karsten}). Pick “Karsten” to build at that count.</p>`
        : '';
    return `<p class="mp-summary">${parts.join(' · ')}${d.colors?.length ? ` · ${d.colors.map((c) => `<i class="ms ms-${c.toLowerCase()} ms-cost" title="${COLOR_NAMES[c]}"></i>`).join('')}` : ''}</p>${size}`;
  }

  tierHtml(p, d, selected) {
    const lim = p.limits || {};
    const limit = lim.perLand == null && lim.total == null ? 'No price limit'
      : [lim.perLand != null ? `≤ ${money(lim.perLand)}/land` : null, lim.total != null ? `${money(lim.total)} total` : null].filter(Boolean).join(' · ');
    const delta = p.delta == null ? '' : p.delta > 0 ? `+${p.delta}` : p.delta < 0 ? `${p.delta}` : '±0';
    const swaps = p.totals.added;
    return `<button type="button" class="mp-tier${selected ? ' is-selected' : ''}" data-mp-tier="${p.id}" role="radio" aria-checked="${selected}">
      <span class="mp-tier-name">${escapeHtml(p.label)}</span>
      <span class="mp-tier-limit">${escapeHtml(limit)}</span>
      <span class="mp-tier-score" data-band="${band(p.score)}"><b>${p.score ?? '—'}</b><small data-sign="${p.delta > 0 ? 'up' : p.delta < 0 ? 'down' : 'flat'}">${delta}</small></span>
      <span class="mp-tier-price">${money(p.totals.value)}${p.totals.buy < p.totals.value - 0.005 ? ` <small>buy ${money(p.totals.buy)}</small>` : ''}</span>
      <span class="mp-tier-meta">${p.changed ? `${swaps} ${swaps === 1 ? 'swap' : 'swaps'} · ${p.nonbasic} nonbasic` : p.noImprovement ? 'No improvement' : 'No change'}${p.sameAs ? ` · same as ${escapeHtml(d.packages.find((x) => x.id === p.sameAs)?.label || p.sameAs)}` : ''}</span>
    </button>`;
  }

  detailHtml(p, d) {
    const inRows = p.lands.filter((l) => l.change > 0);
    const stay = p.lands.filter((l) => l.change <= 0);
    const current = this.host.currentChecks?.() || [];
    const moved = p.checks.map((c) => {
      const before = current.find((x) => x.id === c.id);
      if (!before || before.rating === c.rating) return null;
      const up = (RATING_RANK[c.rating] ?? 0) > (RATING_RANK[before.rating] ?? 0);
      return `<span class="mp-move" data-sign="${up ? 'up' : 'down'}" title="${escapeHtml(c.display)}"><i class="ph ${up ? 'ph-arrow-up' : 'ph-arrow-down'}" aria-hidden="true"></i> ${escapeHtml(c.label)}: ${RATING_LABEL[before.rating] || '—'} → ${RATING_LABEL[c.rating] || '—'}</span>`;
    }).filter(Boolean);
    const row = (l, sign) => {
      const img = this.host.imageOf?.(l.card_id) || '';
      const change = sign === 'out' ? `−${l.quantity}` : l.change > 0 ? `+${l.change}` : l.status === 'kept' ? 'kept' : l.change < 0 ? `${l.change}` : '=';
      const qty = sign === 'out' ? '' : l.quantity > 1 ? `${l.quantity}× ` : '';
      const own = sign === 'out' ? '' : l.owned > 0 ? `<span class="hl-own is-free" title="Copies you own that this deck can use">own ${l.owned}</span>` : '';
      const tapped = l.tapped === 'always' ? '<i class="ph ph-hourglass-medium mp-tapped" title="Enters tapped" aria-label="Enters tapped"></i>' : '';
      return `<li class="mp-land" data-change="${sign === 'out' ? 'out' : l.change > 0 ? 'in' : l.status === 'kept' ? 'kept' : 'same'}">
        <span class="mp-change">${change}</span>
        <span class="mp-land-name"${img ? ` data-preview="${escapeHtml(img)}"` : ''}>${qty}${escapeHtml(l.name)} ${tapped}</span>
        <span class="mp-land-kind">${escapeHtml(l.cycleLabel || (l.basic ? 'Basic' : ''))}</span>
        ${own || '<span></span>'}
        <span class="mp-land-price">${l.price != null ? money(l.price) : ''}</span>
      </li>`;
    };
    const outRows = p.out.map((o) => ({ ...o, cycleLabel: o.basic ? 'Basic' : '' }));
    const canApply = p.changed && !this.applying;
    return `<div class="mp-detail" aria-live="polite">
      <div class="mp-detail-head">
        <div><strong>${escapeHtml(p.label)}</strong> <span class="muted">${p.landCount} lands · ${p.tappedCount} tapped · ${money(p.totals.value)}${p.totals.owned ? ` · ${p.totals.owned} owned` : ''} · buy ${money(p.totals.buy)}</span></div>
        ${p.changed ? `<button type="button" class="btn btn-primary btn-sm" data-mp="apply"${canApply ? '' : ' disabled'}>${this.applying ? '<i class="ph ph-spinner mp-spin"></i> Applying…' : `<i class="ph ph-swap"></i> Use this mana base`}</button>` : ''}
      </div>
      ${moved.length ? `<div class="mp-moves">${moved.join('')}</div>` : ''}
      ${p.changed ? '' : `<p class="mp-none"><i class="ph ph-check-circle" aria-hidden="true"></i> ${p.noImprovement
        ? `No improvement: your mana base already scores ${d.current.score}. Nothing within ${p.limits?.perLand == null && p.limits?.total == null ? 'any budget' : 'this budget'} raises it by a point.`
        : 'This is already the deck\'s mana base.'}</p>`}
      ${p.changed ? `<div class="mp-cols">
        <section aria-label="Lands coming in"><h4>In <small>${p.totals.added}</small></h4>${inRows.length ? `<ul class="mp-lands">${inRows.map((l) => row(l, 'in')).join('')}</ul>` : '<p class="muted">Nothing new.</p>'}</section>
        <section aria-label="Lands going out"><h4>Out <small>${p.totals.removed}</small></h4>${outRows.length ? `<ul class="mp-lands">${outRows.map((l) => row(l, 'out')).join('')}</ul>` : '<p class="muted">Nothing goes.</p>'}</section>
      </div>` : ''}
      <details class="mp-stay" data-open-key="mp:stay"${this.host.isOpen?.('mp:stay') ? ' open' : ''}><summary>${p.changed ? 'The whole package' : 'The deck\'s lands'}: ${p.landCount} lands</summary><ul class="mp-lands">${[...inRows, ...stay].map((l) => row(l, 'all')).join('')}</ul></details>
    </div>`;
  }

  // ---- Events (delegated from the Health view) ----

  /** Returns true when the event was ours. */
  onClick(e) {
    const t = e.target.closest('[data-mp], [data-mp-tier], [data-mp-count]');
    if (!t || !this.host.container.contains(t)) return false;
    if (t.dataset.mpTier) {
      this.selected = t.dataset.mpTier;
      this.host.rerender();
      return true;
    }
    if (t.dataset.mpCount) {
      if (this.options.landCount !== t.dataset.mpCount) {
        this.options.landCount = t.dataset.mpCount;
        this.saveOptions();
        this.reload();
      }
      return true;
    }
    const act = t.dataset.mp;
    if (act === 'retry') this.reload();
    else if (act === 'limits') {
      this.editing = !this.editing;
      this.host.rerender();
    } else if (act === 'limits-reset') {
      this.limits = {};
      localStorage.removeItem(LIMITS_KEY);
      this.editing = false;
      this.reload();
    } else if (act === 'apply') this.apply();
    else if (act === 'undo') this.undo();
    else if (act === 'dismiss') {
      this.applied = null;
      this.host.rerender();
    } else return false;
    return true;
  }

  onChange(e) {
    const t = e.target;
    if (!t.dataset?.mpOpt) return false;
    this.options[t.dataset.mpOpt] = t.checked;
    this.saveOptions();
    this.reload();
    return true;
  }

  onSubmit(e) {
    const form = e.target.closest?.('[data-mp-form="limits"]');
    if (!form) return false;
    e.preventDefault();
    const next = {};
    const defaults = Object.fromEntries((this.data?.tiers || []).map((t) => [t.id, t.defaults]));
    for (const input of form.querySelectorAll('input[name]')) {
      const [id, k] = input.name.split('.');
      const raw = input.value.trim();
      const value = raw === '' ? null : Math.max(0, Number(raw));
      if (raw !== '' && !Number.isFinite(value)) continue;
      if (defaults[id] && defaults[id][k] === value) continue; // unchanged from the default
      next[id] = { ...(next[id] || {}), [k]: value };
    }
    this.limits = next;
    if (Object.keys(next).length) localStorage.setItem(LIMITS_KEY, JSON.stringify(next));
    else localStorage.removeItem(LIMITS_KEY);
    this.editing = false;
    this.reload();
    return true;
  }

  saveOptions() {
    localStorage.setItem(OPTIONS_KEY, JSON.stringify(this.options));
  }

  reload() {
    const deckKey = (this.key || '').split('#')[0];
    this.data = this.data ? { ...this.data } : null; // keep showing the last result while rebuilding
    this.load(deckKey, { force: true });
  }

  async apply() {
    const p = this.data?.packages.find((x) => x.id === this.selected);
    if (!p || !p.changed) return;
    const sizeNote = this.data.sizeChange
      ? ` The deck goes ${this.data.sizeChange > 0 ? 'up' : 'down'} by ${Math.abs(this.data.sizeChange)} ${Math.abs(this.data.sizeChange) === 1 ? 'card' : 'cards'}.`
      : '';
    const ok = await confirmDialog({
      title: `Use the ${p.label} mana base?`,
      message: `${p.totals.removed} ${p.totals.removed === 1 ? 'land goes' : 'lands go'} out and ${p.totals.added} ${p.totals.added === 1 ? 'comes' : 'come'} in${p.totals.buy > 0 ? ` (${money(p.totals.buy)} to buy)` : ''}.${sizeNote} The deck is saved as a version first, so you can undo this.`,
      confirmText: 'Swap lands',
      icon: 'ph-swap',
    });
    if (!ok) return;
    this.applying = true;
    this.host.rerender();
    try {
      const deckId = this.host.getDeckId();
      const res = await api.applyManaPackage(deckId, { tier: p.id, signature: this.data.signature, ...this.options, limits: this.limits });
      this.applied = res.version ? { deckId, version: res.version, label: p.label } : null;
      showToast(res.changed ? `Swapped ${res.removed} lands out and ${res.added} in` : 'Nothing to change', 'success', 2500);
      if (res.missing?.length) showToast(`Couldn't add: ${res.missing.join(', ')}`, 'warning', 5000);
      this.data = null;
      this.key = null;
      await this.host.reload?.();
    } catch (err) {
      showToast(`Couldn't apply: ${err.message}`, 'error', 5000);
      if (/changed/.test(err.message)) this.reload();
    } finally {
      this.applying = false;
      this.host.rerender();
    }
  }

  async undo() {
    const a = this.applied;
    if (!a) return;
    this.applying = true;
    this.host.rerender();
    try {
      await api.restoreDeckVersion(a.deckId, a.version.id);
      this.applied = null;
      this.data = null;
      this.key = null;
      showToast('Lands restored', 'success', 2000);
      await this.host.reload?.();
    } catch (err) {
      showToast(`Couldn't undo: ${err.message}`, 'error', 5000);
    } finally {
      this.applying = false;
      this.host.rerender();
    }
  }
}
