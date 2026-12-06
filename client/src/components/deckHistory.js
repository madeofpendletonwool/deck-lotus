/**
 * A deck's History view: saved versions (save, rename, restore, delete), a diff between any two
 * lists (a version or the deck now) and a timeline of edit sessions from the change log.
 *
 * The diff follows the cube "Changes & versions" layout: tiles up top, then adds and cuts grouped
 * by card type, then what the change does to the curve, colors, price and mana base.
 */
import api from '../services/api.js';
import { showToast, confirmDialog, formatMana, popover } from '../utils/ui.js';
import { groupSessions, diffLists } from '../utils/deckDiff.js';
import { CMC_BUCKETS, COLOR_NAMES } from '../utils/cube.js';
import { parseTime } from '../../../shared/playStats.js';

const TYPE_LABELS = {
  Creature: 'Creatures', Planeswalker: 'Planeswalkers', Battle: 'Battles', Instant: 'Instants', Sorcery: 'Sorceries',
  Artifact: 'Artifacts', Enchantment: 'Enchantments', Land: 'Lands', Other: 'Other',
};
const KIND_LABELS = { auto: 'Auto, from a game', restore: 'Before a restore', package: 'Before a mana base package' };
const SESSIONS_SHOWN = 15;

function escapeHtml(text) {
  return String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const money = (n) => `$${(Number(n) || 0).toFixed(2)}`;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const smallImage = (url) => (url ? url.replace('/normal/', '/small/') : '');
const dateLabel = (d) => (d ? d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '');
const timeLabel = (d) => (d ? d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : '');
const todayName = () => new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

function delta(x, y, fmt = (v) => String(Math.round(v)), { invert = false } = {}) {
  const d = y - x;
  if (Math.abs(d) < 1e-9) return '<td class="num muted">–</td>';
  const good = invert ? d < 0 : d > 0;
  return `<td class="num ${good ? 'ins-add' : 'ins-cut'}">${d > 0 ? '+' : '−'}${fmt(Math.abs(d))}</td>`;
}

/** Ask for a version name next to a button and save it. Used by the deck header too. */
export function promptSaveVersion(anchor, deckId, onSaved) {
  const form = document.createElement('form');
  form.className = 'hist-save-pop';
  form.innerHTML = `<label>Save this list as
      <input type="text" maxlength="80" placeholder="e.g. ${escapeHtml(todayName())} or Tournament list" aria-label="Version name"></label>
    <button type="submit" class="btn btn-primary btn-sm"><i class="ph ph-floppy-disk"></i> Save version</button>`;
  const pop = popover(anchor, form, { align: 'right' });
  const input = form.querySelector('input');
  input.focus();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = input.value.trim() || todayName();
    try {
      const { version } = await api.createDeckVersion(deckId, name);
      pop.close();
      showToast(`Saved version “${version.name}”`, 'success', 1800);
      onSaved?.(version);
    } catch (error) {
      showToast('Failed to save version: ' + error.message, 'error');
    }
  });
}

export class DeckHistory {
  /**
   * @param host.container  element to render into
   * @param host.getDeck, host.getDeckId
   * @param host.reload     () => Promise, reloads the deck after a restore
   * @param host.preview, host.hidePreview, host.showCard  hover preview and card detail
   */
  constructor(host) {
    this.host = host;
    this.el = host.container;
    this.visible = false;
    this.reset();
    this.el.addEventListener('click', (e) => this.onClick(e));
    this.el.addEventListener('change', (e) => this.onChange(e));
    this.el.addEventListener('mouseover', (e) => {
      const chip = e.target.closest?.('[data-preview]');
      if (chip && chip.dataset.preview) this.host.preview?.(chip.dataset.preview, e);
    });
    this.el.addEventListener('mouseout', (e) => {
      if (e.target.closest?.('[data-preview]')) this.host.hidePreview?.();
    });
  }

  reset() {
    this.deckId = null;
    this.changes = null;
    this.versions = null;
    this.loadedKey = null;
    this.compare = { from: null, to: 'now', result: null, loading: false, sides: null };
    this.showAll = false;
  }

  show(visible) {
    this.visible = visible;
    if (visible) this.load();
  }

  /** The deck changed (an edit, or a restore): reload if on screen. */
  refresh() {
    if (this.visible) this.load();
  }

  key() {
    const d = this.host.getDeck();
    return `${d?.id}|${(d?.cards || []).map((c) => `${c.deck_card_id}:${c.quantity}:${c.board_type}:${c.is_commander ? 1 : 0}`).join(',')}`;
  }

  async load(force = false) {
    const key = this.key();
    if (!force && key === this.loadedKey && this.changes) return this.render();
    this.loadedKey = key;
    if (!this.changes) this.el.innerHTML = '<div class="legality-loading">Loading history…</div>';
    const deckId = this.host.getDeckId();
    try {
      const [h, v] = await Promise.all([api.getDeckHistory(deckId, 20000), api.getDeckVersions(deckId)]);
      if (String(deckId) !== String(this.host.getDeckId())) return;
      this.deckId = deckId;
      this.changes = h.changes || [];
      this.versions = v.versions || [];
      if (this.compare.from && this.compare.result) await this.runCompare(false);
    } catch (error) {
      this.el.innerHTML = `<p class="an-note">Couldn't load the history: ${escapeHtml(error.message)}</p>`;
      return;
    }
    this.render();
  }

  render() {
    if (!this.visible || !this.changes) return;
    const sessions = groupSessions(this.changes);
    this.el.innerHTML = `<div class="hist">
      ${this.renderVersions()}
      ${this.renderCompare()}
      ${this.renderTimeline(sessions)}
    </div>`;
  }

  // ---- Versions ----

  renderVersions() {
    const versions = this.versions || [];
    const rows = versions.map((v) => {
      const when = parseTime(v.created_at);
      const kind = KIND_LABELS[v.kind] ? `<span class="hist-kind" data-kind="${v.kind}">${KIND_LABELS[v.kind]}</span>` : '';
      return `<tr>
        <th scope="row"><span class="hist-vname">${escapeHtml(v.name)}</span> ${kind}</th>
        <td class="muted hist-when">${dateLabel(when)}</td>
        <td class="num">${v.card_count}</td>
        <td class="hist-actions">
          <button type="button" class="btn btn-ghost btn-sm" data-hist-compare="${v.id}" title="What changed since this version"><i class="ph ph-arrows-left-right"></i><span class="btn-text"> Diff</span></button>
          <button type="button" class="btn btn-ghost btn-sm" data-hist-restore="${v.id}" title="Make the deck match this version"><i class="ph ph-clock-counter-clockwise"></i><span class="btn-text"> Restore</span></button>
          <button type="button" class="icon-btn" data-hist-rename="${v.id}" title="Rename" aria-label="Rename ${escapeHtml(v.name)}"><i class="ph ph-pencil-simple"></i></button>
          <button type="button" class="icon-btn danger" data-hist-delete="${v.id}" title="Delete" aria-label="Delete ${escapeHtml(v.name)}"><i class="ph ph-trash"></i></button>
        </td></tr>`;
    }).join('');
    return `<section class="an-section an-wide">
      <h3>Versions <span class="muted">${versions.length}</span>
        <button type="button" class="btn btn-primary btn-sm hist-save-btn" data-hist-save><i class="ph ph-floppy-disk"></i> Save version</button></h3>
      <p class="an-note">A named snapshot of the main deck, sideboard and commanders, like “Pre-Bloomburrow” or “Tournament list”. Logging a game saves one automatically when the list has changed, so every result ties to the list you played.</p>
      ${versions.length ? `<div class="table-scroll"><table class="an-table hist-versions"><thead><tr><th>Name</th><th>Saved</th><th class="num">Cards</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : '<p class="an-note">No saved versions yet.</p>'}
    </section>`;
  }

  // ---- Diff ----

  renderCompare() {
    const versions = this.versions || [];
    if (!versions.length) return '';
    const c = this.compare;
    const from = c.from ?? String(versions[0].id);
    const options = (selected, withNow) => `${withNow ? `<option value="now" ${selected === 'now' ? 'selected' : ''}>Now</option>` : ''}${versions.map((v) => `<option value="${v.id}" ${String(selected) === String(v.id) ? 'selected' : ''}>${escapeHtml(v.name)} · ${dateLabel(parseTime(v.created_at))}</option>`).join('')}`;
    const picker = `<div class="hist-pick">
      <label>From <select data-hist-from>${options(from, true)}</select></label>
      <i class="ph ph-arrow-right" aria-hidden="true"></i>
      <label>To <select data-hist-to>${options(c.to, true)}</select></label>
      <button type="button" class="btn btn-primary btn-sm" data-hist-run ${c.loading ? 'disabled' : ''}><i class="ph ph-arrows-left-right"></i> ${c.loading ? 'Comparing…' : 'Compare'}</button>
    </div>`;
    return `<section class="an-section an-wide" id="hist-diff">
      <h3>Compare</h3>
      ${picker}
      ${c.result ? this.renderDiff(c.result, c.sides) : '<p class="an-note">Pick two lists to see what was added and cut, and what that did to the curve, colors, price and mana base.</p>'}
    </section>`;
  }

  async runCompare(render = true) {
    const versions = this.versions || [];
    const from = this.compare.from ?? (versions[0] ? String(versions[0].id) : null);
    if (!from) return;
    this.compare.from = from;
    this.compare.loading = true;
    if (render) this.render();
    try {
      const sides = await api.compareDeckVersions(this.host.getDeckId(), from, this.compare.to || 'now');
      this.compare.sides = sides;
      this.compare.result = diffLists(sides.from.cards, sides.to.cards);
    } catch (error) {
      showToast('Compare failed: ' + error.message, 'error');
      this.compare.result = null;
    } finally {
      this.compare.loading = false;
    }
    if (render) {
      this.render();
      this.el.querySelector('#hist-diff')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }

  chip(row, sign) {
    const c = row.card;
    const img = smallImage(c.image_url);
    return `<li class="hist-chip" data-dir="${sign > 0 ? 'add' : 'remove'}"${img ? ` data-preview="${escapeHtml(c.image_url)}"` : ''}>
      <span class="hist-sign">${sign > 0 ? '+' : '−'}${row.quantity}</span>
      <span class="hist-name">${escapeHtml(row.name)}</span>
      <span class="hist-cost">${c.mana_cost ? formatMana(c.mana_cost.split(' // ')[0]) : ''}</span>
      ${c.price != null ? `<span class="hist-price muted">${money(c.price * row.quantity)}</span>` : ''}
    </li>`;
  }

  renderDiff(d, sides) {
    const fromName = escapeHtml(sides.from.name);
    const toName = escapeHtml(sides.to.name);
    if (d.same) return `<p class="an-note">${fromName} and ${toName} are the same list.</p>`;
    const missing = [...sides.from.missing, ...sides.to.missing];
    const priceDiff = d.to.price - d.from.price;
    const tiles = `<div class="an-tiles">
      <div class="an-tile"><span class="an-tile-label">Main deck</span><span class="an-tile-value"><span class="ins-add">+${d.added}</span> <span class="ins-cut">−${d.cut}</span></span><span class="an-tile-sub">${d.from.count} → ${d.to.count} cards</span></div>
      <div class="an-tile"><span class="an-tile-label">Price</span><span class="an-tile-value ${priceDiff > 0 ? 'ins-cut' : 'ins-add'}">${priceDiff >= 0 ? '+' : '−'}${money(Math.abs(priceDiff))}</span><span class="an-tile-sub">${money(d.from.price)} → ${money(d.to.price)}, cheapest printings now</span></div>
      <div class="an-tile"><span class="an-tile-label">Avg. mana value</span><span class="an-tile-value">${d.to.avgMv.toFixed(2)}</span><span class="an-tile-sub">was ${d.from.avgMv.toFixed(2)}</span></div>
      <div class="an-tile"><span class="an-tile-label">Lands</span><span class="an-tile-value">${d.to.lands}</span><span class="an-tile-sub">was ${d.from.lands}</span></div>
    </div>`;
    const commander = d.commanders.from.join() !== d.commanders.to.join()
      ? `<p class="an-note"><strong>Commander:</strong> ${escapeHtml(d.commanders.from.join(' & ') || 'none')} → ${escapeHtml(d.commanders.to.join(' & ') || 'none')}</p>` : '';

    const groups = d.byType.map((g) => `<div class="hist-group">
        <h5>${TYPE_LABELS[g.type]} <span class="muted">${g.adds.length ? `<span class="ins-add">+${g.adds.reduce((s, r) => s + r.quantity, 0)}</span>` : ''} ${g.cuts.length ? `<span class="ins-cut">−${g.cuts.reduce((s, r) => s + r.quantity, 0)}</span>` : ''}</span></h5>
        <ul class="hist-chips">${g.adds.map((r) => this.chip(r, 1)).join('')}${g.cuts.map((r) => this.chip(r, -1)).join('')}</ul>
      </div>`).join('');
    const side = d.sideboard.adds.length || d.sideboard.cuts.length ? `<div class="hist-group">
        <h5>Sideboard</h5>
        <ul class="hist-chips">${d.sideboard.adds.map((r) => this.chip(r, 1)).join('')}${d.sideboard.cuts.map((r) => this.chip(r, -1)).join('')}</ul>
      </div>` : '';

    const curveRows = CMC_BUCKETS.filter((b) => d.from.curve[b] || d.to.curve[b]).map((b) => `<tr><th scope="row">${b}</th><td class="num">${d.from.curve[b]}</td><td class="num">${d.to.curve[b]}</td>${delta(d.from.curve[b], d.to.curve[b])}</tr>`).join('');
    const colorRows = ['W', 'U', 'B', 'R', 'G', 'C'].filter((c) => d.from.colors[c] || d.to.colors[c]).map((c) => `<tr><th scope="row">${formatMana(`{${c}}`)} ${c === 'C' ? 'Colorless' : COLOR_NAMES[c]}</th><td class="num">${d.from.colors[c]}</td><td class="num">${d.to.colors[c]}</td>${delta(d.from.colors[c], d.to.colors[c])}</tr>`).join('');

    let mana = '';
    if (d.mana) {
      const m = d.mana;
      const rows = m.colors.map((c) => {
        const need = c.needTo;
        const short = need != null && c.to < need;
        return `<tr><th scope="row">${formatMana(`{${c.color}}`)}</th><td class="num">${c.from}</td><td class="num">${c.to}</td>${delta(c.from, c.to)}
          <td class="num ${short ? 'ins-cut' : 'muted'}">${need ?? '–'}${short ? ' <i class="ph ph-warning" title="Fewer sources than the spells need"></i>' : ''}</td></tr>`;
      }).join('');
      mana = `<div class="an-sub"><h4>Mana base</h4>
        <p class="an-note">Colored sources (lands, fetches resolved) before and after, against what the most demanding spell of each color needs for a 90% chance to cast it on curve. Spells short of sources: ${m.shortFrom} → <strong>${m.shortTo}</strong>.</p>
        <table class="an-table"><thead><tr><th></th><th class="num">${fromName}</th><th class="num">${toName}</th><th class="num">Δ</th><th class="num">Needs</th></tr></thead>
        <tbody><tr><th scope="row">Lands</th><td class="num">${m.lands.from}</td><td class="num">${m.lands.to}</td>${delta(m.lands.from, m.lands.to)}<td></td></tr>${rows}</tbody></table></div>`;
    }

    return `${tiles}${commander}
      ${missing.length ? `<p class="an-note">Couldn't find card data for ${escapeHtml(missing.slice(0, 10).join(', '))}${missing.length > 10 ? '…' : ''}.</p>` : ''}
      <p class="an-note">${fromName} → ${toName}. Hover a card to see it.</p>
      <div class="hist-groups">${groups}${side}</div>
      <div class="an-grid hist-shape">
        <div class="an-sub"><h4>Curve</h4><table class="an-table"><thead><tr><th>MV</th><th class="num">${fromName}</th><th class="num">${toName}</th><th class="num">Δ</th></tr></thead><tbody>${curveRows}</tbody></table></div>
        <div class="an-sub"><h4>Colors</h4><p class="an-note">Nonland cards of each color.</p><table class="an-table"><thead><tr><th></th><th class="num">${fromName}</th><th class="num">${toName}</th><th class="num">Δ</th></tr></thead><tbody>${colorRows}</tbody></table></div>
        ${mana}
      </div>`;
  }

  // ---- Timeline ----

  renderTimeline(sessions) {
    if (!sessions.length) {
      return `<section class="an-section an-wide"><h3>Timeline</h3><p class="an-note">No changes recorded yet. From now on every card you add or cut is kept here, grouped into editing sessions.</p></section>`;
    }
    // Versions sit in the timeline where they were saved
    const versionsByTime = (this.versions || []).map((v) => ({ v, when: parseTime(v.created_at) })).filter((x) => x.when);
    const shown = this.showAll ? sessions : sessions.slice(0, SESSIONS_SHOWN);
    const items = [];
    let vi = 0;
    const sortedV = versionsByTime.sort((a, b) => b.when - a.when);
    for (const s of shown) {
      while (vi < sortedV.length && sortedV[vi].when >= s.end) {
        items.push(this.versionMarker(sortedV[vi].v));
        vi++;
      }
      items.push(this.sessionItem(s));
    }
    if (this.showAll) while (vi < sortedV.length) items.push(this.versionMarker(sortedV[vi++].v));
    return `<section class="an-section an-wide">
      <h3>Timeline <span class="muted">${plural(sessions.length, 'session')}</span></h3>
      <p class="an-note">Changes within an hour of each other are one session, netted: a card added and cut again in one sitting doesn't show.</p>
      <ol class="hist-timeline">${items.join('')}</ol>
      ${sessions.length > SESSIONS_SHOWN && !this.showAll ? `<button type="button" class="btn btn-ghost btn-sm" data-hist-more>Show all ${sessions.length} sessions</button>` : ''}
    </section>`;
  }

  versionMarker(v) {
    return `<li class="hist-marker"><i class="ph-fill ph-bookmark-simple"></i> <strong>${escapeHtml(v.name)}</strong> <span class="muted">saved ${dateLabel(parseTime(v.created_at))} ${timeLabel(parseTime(v.created_at))}</span></li>`;
  }

  sessionItem(s) {
    const range = dateLabel(s.start) === dateLabel(s.end) ? `${dateLabel(s.start)}, ${timeLabel(s.start)}${s.end - s.start > 60000 ? `–${timeLabel(s.end)}` : ''}` : `${dateLabel(s.start)} – ${dateLabel(s.end)}`;
    const rows = s.net.map((r) => `<li class="hist-chip" data-dir="${r.delta > 0 ? 'add' : 'remove'}">
        <span class="hist-sign">${r.delta > 0 ? '+' : '−'}${Math.abs(r.delta)}</span>
        <span class="hist-name">${escapeHtml(r.name)}</span>
        ${r.board !== 'mainboard' ? `<span class="hist-board muted">${r.board === 'sideboard' ? 'side' : 'maybe'}</span>` : ''}
      </li>`).join('');
    return `<li class="hist-session">
      <div class="hist-session-head"><strong>${range}</strong>
        <span class="hist-net"><span class="ins-add">+${s.added}</span> <span class="ins-cut">−${s.removed}</span></span>
        ${s.count !== s.net.length ? `<span class="muted">${plural(s.count, 'change')}</span>` : ''}</div>
      ${rows ? `<ul class="hist-chips">${rows}</ul>` : '<p class="an-note">Nothing changed overall.</p>'}
    </li>`;
  }

  // ---- Events ----

  async onClick(e) {
    const t = e.target.closest('button');
    if (!t) return;
    const deckId = this.host.getDeckId();
    if (t.matches('[data-hist-save]')) {
      promptSaveVersion(t, deckId, (version) => {
        this.versions = [version, ...(this.versions || [])];
        this.render();
      });
    } else if (t.matches('[data-hist-run]')) {
      this.runCompare();
    } else if (t.dataset.histCompare) {
      this.compare.from = t.dataset.histCompare;
      this.compare.to = 'now';
      this.runCompare();
    } else if (t.dataset.histRestore) {
      const v = this.versions.find((x) => String(x.id) === t.dataset.histRestore);
      const ok = await confirmDialog({
        title: `Restore “${escapeHtml(v?.name)}”?`,
        message: `The main deck${v?.sideboard_known ? ', sideboard and commanders' : ''} will match this version. Your current list is saved as a version first, and every add and cut goes in the history, so you can undo it.`,
        confirmText: 'Restore',
        icon: 'ph-clock-counter-clockwise',
      });
      if (!ok) return;
      try {
        const result = await api.restoreDeckVersion(deckId, v.id);
        if (!result.changed) showToast('The deck already matches that version', 'success', 2000);
        else showToast(`Restored “${v.name}”: ${plural(result.changed, 'card')} changed. The list before is saved as “${result.saved?.name}”.`, 'success', 4000);
        if (result.missing?.length) showToast(`Couldn't find ${result.missing.join(', ')}`, 'warning', 5000);
        this.compare.result = null;
        await this.host.reload();
        await this.load(true);
      } catch (error) {
        showToast('Restore failed: ' + error.message, 'error');
      }
    } else if (t.dataset.histRename) {
      const v = this.versions.find((x) => String(x.id) === t.dataset.histRename);
      const form = document.createElement('form');
      form.className = 'hist-save-pop';
      form.innerHTML = `<label>Rename <input type="text" maxlength="80" value="${escapeHtml(v.name)}"></label><button class="btn btn-primary btn-sm" type="submit">Save</button>`;
      const pop = popover(t, form, { align: 'right' });
      form.querySelector('input').select();
      form.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        try {
          const { version } = await api.renameDeckVersion(deckId, v.id, form.querySelector('input').value);
          pop.close();
          this.versions = this.versions.map((x) => (x.id === version.id ? version : x));
          this.render();
        } catch (error) {
          showToast('Rename failed: ' + error.message, 'error');
        }
      });
    } else if (t.dataset.histDelete) {
      const v = this.versions.find((x) => String(x.id) === t.dataset.histDelete);
      const ok = await confirmDialog({ title: `Delete “${escapeHtml(v.name)}”?`, message: 'Games logged against it keep their results, without a version.', confirmText: 'Delete', danger: true });
      if (!ok) return;
      try {
        await api.deleteDeckVersion(deckId, v.id);
        this.versions = this.versions.filter((x) => x.id !== v.id);
        if ([this.compare.from, this.compare.to].includes(String(v.id))) this.compare = { from: null, to: 'now', result: null, loading: false, sides: null };
        this.render();
      } catch (error) {
        showToast('Delete failed: ' + error.message, 'error');
      }
    } else if (t.matches('[data-hist-more]')) {
      this.showAll = true;
      this.render();
    }
  }

  onChange(e) {
    if (e.target.matches('[data-hist-from]')) this.compare.from = e.target.value;
    else if (e.target.matches('[data-hist-to]')) this.compare.to = e.target.value;
    else return;
    this.runCompare();
  }
}

