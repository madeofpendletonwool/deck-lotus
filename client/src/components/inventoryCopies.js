/**
 * Inventory's copy detail pieces: condition/language/location chips and filters, the stack
 * editor (split, merge, change condition or language, move, price), "Move to location…", the
 * copy fields on the add forms, and the collection CSV export. Nothing here renders unless the
 * index came back with copySettings, which only happens when a copy feature is on.
 */
import { CURRENCY_SYMBOLS, formatMoneyIn } from '../../../shared/currency.js';
import { currencySymbol, currentSource } from '../utils/priceSource.js';
import { esc } from '../utils/escape.js';
import api from '../services/api.js';
import { showToast } from '../utils/ui.js';
import { CONDITIONS, CONDITION_LABELS, LANGUAGES, languageName } from '../../../shared/copies.js';
import { costTotals } from '../utils/inventory.js';
import { toCollectionCsv } from '../utils/collectionCsv.js';

const money = (n) => `${currencySymbol()}${Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const req = (path, method = 'GET', body) => api.request(path, { method, ...(body ? { body: JSON.stringify(body) } : {}) });

const locLabel = (locations, id) => (id == null ? null : locations.find((l) => l.id === id)?.label || null);

// ---------------------------------------------------------------------------
// Stats, chips and badges
// ---------------------------------------------------------------------------

/** Cost basis tiles for the stats row (purchase prices on). */
export function costTilesHtml(items, settings, tile) {
  if (!settings?.trackPurchasePrice) return '';
  const t = costTotals(items);
  if (!t.copies) return tile('Cost basis', '—', 'no purchase prices yet');
  const sign = t.gain >= 0 ? '+' : '−';
  return `${tile('Cost basis', money(t.cost), `${t.copies.toLocaleString()} priced ${t.copies === 1 ? 'copy' : 'copies'}${items.some((i) => i.cost_converted) ? ', converted' : ''}`)}
    <div class="inv-stat ${t.gain >= 0 ? 'is-gain' : 'is-loss'}"><span class="inv-stat-label">Unrealized</span>
      <span class="inv-stat-value">${sign}${money(Math.abs(t.gain))}</span>
      <span class="inv-stat-sub">${t.gainPct != null ? `${sign}${Math.abs(t.gainPct)}% on ${money(t.value)} now` : ''}</span></div>`;
}

/** Filter chips for condition, language and location. `chip` is the inventory's chip builder. */
export function copyFacetsHtml(settings, filters, locations, items, chip) {
  if (!settings) return '';
  let html = '';
  if (settings.trackCondition) {
    const langs = new Set(items.flatMap((i) => i.languages || []));
    html += `<div class="inv-facet-group" role="group" aria-label="Condition">
      ${CONDITIONS.map((c) => chip('condition', c, c, filters.conditions.includes(c), CONDITION_LABELS[c])).join('')}
    </div>`;
    if (langs.size > 1 || filters.languages.length) {
      html += `<div class="inv-facet-group" role="group" aria-label="Language">
        ${LANGUAGES.filter(([code]) => langs.has(code) || filters.languages.includes(code)).map(([code, name]) => chip('language', code, code.toUpperCase(), filters.languages.includes(code), name)).join('')}
      </div>`;
    }
  }
  if (settings.trackLocations) {
    html += `<div class="inv-facet-group" role="group" aria-label="Location">
      ${locations.map((l) => chip('location', String(l.id), `<i class="ph ${l.kind === 'binder' ? 'ph-book-open' : l.kind === 'deck_box' ? 'ph-cube' : 'ph-archive-box'}"></i>${esc(l.label)}`, filters.locations.includes(String(l.id)))).join('')}
      ${chip('location', 'none', 'Not put away', filters.locations.includes('none'), 'Copies with no location')}
    </div>`;
  }
  return html;
}

/** Small chips on a tile or row: conditions other than NM, languages other than English, where. */
export function stackBadgesHtml(item, settings, locations) {
  if (!settings || !item.stacks) return '';
  const parts = [];
  if (settings.trackCondition) {
    for (const c of item.conditions.filter((x) => x !== 'NM')) parts.push(`<span class="copy-badge copy-cond" data-cond="${c}" title="${CONDITION_LABELS[c]}">${c}</span>`);
    for (const l of item.languages.filter((x) => x !== 'en')) parts.push(`<span class="copy-badge" title="${esc(languageName(l))}">${esc(l.toUpperCase())}</span>`);
  }
  if (settings.trackLocations) {
    const named = item.location_ids.filter((id) => id != null).map((id) => locLabel(locations, id)).filter(Boolean);
    if (named.length) parts.push(`<span class="copy-badge copy-loc" title="${esc(named.join(', '))}"><i class="ph ph-map-pin"></i>${esc(named[0])}${named.length > 1 ? ` +${named.length - 1}` : ''}</span>`);
  }
  if (settings.trackPurchasePrice && item.cost_copies) {
    parts.push(`<span class="copy-badge copy-cost" title="Paid for ${item.cost_copies} priced ${item.cost_copies === 1 ? 'copy' : 'copies'}${item.cost_converted ? ", converted at today's exchange rate" : ''}">paid ${item.cost_converted ? '≈ ' : ''}${money(item.cost)}</span>`);
  }
  return parts.length ? `<span class="copy-badges">${parts.join('')}</span>` : '';
}

/** The expanded rows under a card in the table: one per stack. */
export function stackRowsHtml(item, settings, locations, colspan) {
  return `<tr class="inv-stack-row"><td colspan="${colspan}">
    <table class="stack-table">
      <thead><tr><th>Printing</th><th class="num">Copies</th>${settings.trackCondition ? '<th>Cond.</th><th>Lang.</th>' : ''}
        ${settings.trackLocations ? '<th>Location</th>' : ''}${settings.trackPurchasePrice ? '<th class="num">Paid</th>' : ''}<th class="num">Worth</th></tr></thead>
      <tbody>${item.stacks.map((st) => `<tr>
        <td>${esc(String(st.set_code).toUpperCase())} #${esc(st.collector_number)}${st.finish !== 'nonfoil' ? ` <i class="ph-fill ph-sparkle" title="${st.finish}"></i>` : ''}</td>
        <td class="num">${st.quantity}</td>
        ${settings.trackCondition ? `<td><span class="copy-badge copy-cond" data-cond="${st.condition}">${st.condition}</span></td><td>${esc(st.language.toUpperCase())}</td>` : ''}
        ${settings.trackLocations ? `<td>${esc(locLabel(locations, st.location_id) || '—')}</td>` : ''}
        ${settings.trackPurchasePrice ? `<td class="num">${st.purchase_price != null ? formatMoneyIn(st.purchase_currency, st.purchase_price) : '—'}</td>` : ''}
        <td class="num">${st.value_each != null ? money(st.value_each) : '—'}${settings.trackCondition && st.condition !== 'NM' ? '<span class="muted" title="Estimated from the near mint price"> est.</span>' : ''}</td>
      </tr>`).join('')}</tbody>
    </table>
    <button type="button" class="btn btn-sm btn-secondary" data-action="stacks"><i class="ph ph-pencil-simple"></i> Edit copies</button>
  </td></tr>`;
}

// ---------------------------------------------------------------------------
// Copy fields on the add forms
// ---------------------------------------------------------------------------

/** Dollars, euros, and whatever an import brought. */
const currencyOptions = (value) => options([...new Set(['USD', 'EUR', value])].map((c) => [c, CURRENCY_SYMBOLS[c] || c]), value);
const options = (list, value) => list.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(value ?? '') ? 'selected' : ''}>${esc(l)}</option>`).join('');
const locationOptions = (locations, value, none = 'Not put away') => options([['', none], ...locations.map((l) => [l.id, l.label])], value);

/** Inputs for the copy details of cards being added (only the features that are on). */
export function copyFieldsHtml(settings, locations, { compact = false } = {}) {
  if (!settings) return '';
  const f = [];
  if (settings.trackCondition) {
    f.push(`<label><span>Condition</span><select data-copy="condition">${options(CONDITIONS.map((c) => [c, compact ? c : `${c} · ${CONDITION_LABELS[c]}`]), 'NM')}</select></label>`);
    f.push(`<label><span>Language</span><select data-copy="language">${options(LANGUAGES, 'en')}</select></label>`);
  }
  if (settings.trackLocations) f.push(`<label><span>Location</span><select data-copy="locationId">${locationOptions(locations, '')}</select></label>`);
  if (settings.trackPurchasePrice) {
    f.push(`<label><span>Paid each</span><input type="text" inputmode="decimal" data-copy="purchasePrice" placeholder="${currencySymbol()}0.00"></label>`);
    if (!compact) f.push(`<label><span>Acquired</span><input type="date" data-copy="acquiredAt"></label>`);
  }
  return f.length ? `<div class="copy-fields${compact ? ' is-compact' : ''}">${f.join('')}</div>` : '';
}

/** The values typed into copyFieldsHtml, ready to send with bulk add items. */
export function readCopyFields(container) {
  const out = {};
  container?.querySelectorAll('[data-copy]').forEach((el) => {
    if (el.value !== '') out[el.dataset.copy] = el.value;
  });
  return out;
}

// ---------------------------------------------------------------------------
// Stack editor
// ---------------------------------------------------------------------------

function modal(html, cls = 'modal-lg') {
  const el = document.createElement('div');
  el.className = 'modal';
  el.innerHTML = `<div class="modal-content ${cls}"><button type="button" class="modal-close" aria-label="Close">&times;</button>${html}</div>`;
  document.body.appendChild(el);
  const close = () => {
    el.remove();
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  el.addEventListener('click', (e) => {
    if (e.target === el || e.target.closest('.modal-close, [data-close]')) close();
  });
  return { el, close };
}

/**
 * Edit a card's copies: change a stack's details, split some copies off into another stack
 * (another location, condition or language), merge stacks, or change how many there are.
 * `onChange` runs after anything is saved.
 */
export async function openStacksEditor(cardId, name, onChange = () => {}) {
  const { el, close } = modal(`<h2>${esc(name || 'Copies')}</h2><p class="modal-lede">Each line is a stack of identical copies kept together.</p><div class="stack-editor"><div class="spinner"></div></div>`);
  const body = el.querySelector('.stack-editor');
  let data;
  const load = async () => {
    data = await req(`/copies/cards/${cardId}/stacks`);
    const loc = (await req('/copies/locations')).locations;
    draw(loc);
  };
  const draw = (locations) => {
    const s = data.settings;
    if (!data.stacks.length) {
      body.innerHTML = '<p class="muted">No copies left.</p>';
      return;
    }
    body.innerHTML = data.stacks.map((st) => `
      <div class="stack-card" data-stack="${st.id}">
        <div class="stack-head">
          <label class="stack-pick"><input type="checkbox" data-merge="${st.id}" aria-label="Select to merge"></label>
          <strong>${esc(st.set_code.toUpperCase())} #${esc(st.collector_number)}</strong>${st.finish !== 'nonfoil' ? ` <span class="copy-badge">${st.finish}</span>` : ''}
          <span class="muted">${st.value_each != null ? `${money(st.value_each)} each` : 'no price'}</span>
          <label class="stack-qty"><span>Copies</span><input type="number" min="0" step="1" value="${st.quantity}" data-field="quantity"></label>
        </div>
        <div class="copy-fields">
          ${s.trackCondition ? `<label><span>Condition</span><select data-field="condition">${options(CONDITIONS.map((c) => [c, `${c} · ${CONDITION_LABELS[c]}`]), st.condition)}</select></label>
            <label><span>Language</span><select data-field="language">${options(LANGUAGES, st.language)}</select></label>` : ''}
          ${s.trackLocations ? `<label><span>Location</span><select data-field="locationId">${locationOptions(locations, st.location_id)}</select></label>` : ''}
          ${s.trackPurchasePrice ? `<label><span>Paid each</span><span class="paid-input"><input type="text" inputmode="decimal" data-field="purchasePrice" value="${st.purchase_price != null ? st.purchase_price : ''}" placeholder="0.00"><select data-field="purchaseCurrency" aria-label="Currency">${currencyOptions(st.purchase_currency || currentSource().currency)}</select></span></label>
            <label><span>Acquired</span><input type="date" data-field="acquiredAt" value="${esc(st.acquired_at || '')}"></label>` : ''}
          <label class="stack-notes"><span>Notes</span><input type="text" data-field="notes" value="${esc(st.notes || '')}" maxlength="500"></label>
        </div>
        <div class="stack-actions">
          ${st.quantity > 1 ? `<label class="stack-split" title="Change fewer than all to split them off into their own stack">Change <input type="number" min="1" max="${st.quantity}" value="${st.quantity}" data-field="count"> of these ${st.quantity}</label>` : ''}
          <button type="button" class="btn btn-sm btn-primary" data-act="save">Save</button>
        </div>
      </div>`).join('') + `
      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" data-act="merge" title="Put the ticked stacks together, in the first one's place and condition">Merge selected</button>
        <button type="button" class="btn btn-ghost" data-close>Done</button>
      </div>`;
  };
  body.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    try {
      if (act === 'save') {
        const card = e.target.closest('[data-stack]');
        const st = data.stacks.find((x) => x.id === Number(card.dataset.stack));
        const get = (f) => card.querySelector(`[data-field="${f}"]`);
        const qty = Number(get('quantity').value);
        if (qty !== st.quantity) {
          await req(`/copies/stacks/${st.id}`, 'PATCH', { quantity: qty });
        } else {
          const change = {};
          for (const f of ['condition', 'language', 'locationId', 'purchasePrice', 'purchaseCurrency', 'acquiredAt', 'notes']) {
            const input = get(f);
            if (input) change[f] = input.value === '' ? null : input.value;
          }
          if (get('count')) change.count = Number(get('count').value);
          await req(`/copies/stacks/${st.id}`, 'PATCH', change);
        }
        showToast('Saved', 'success');
      } else if (act === 'merge') {
        const ids = [...body.querySelectorAll('[data-merge]:checked')].map((c) => Number(c.dataset.merge));
        if (ids.length < 2) {
          showToast('Tick two or more stacks of the same printing to merge them', 'warning');
          return;
        }
        await req('/copies/stacks/merge', 'POST', { ids });
        showToast('Merged', 'success');
      }
      await load();
      onChange();
    } catch (error) {
      showToast(error.message, 'error');
    }
  });
  try {
    await load();
  } catch (error) {
    body.innerHTML = `<p class="muted">${esc(error.message)}</p>`;
  }
  return { close };
}

/** "Move to location…" for selected cards: every copy of each goes to one location. */
export async function openMoveToLocation(cardIds, onDone = () => {}) {
  const { locations } = await req('/copies/locations');
  const { el, close } = modal(`
    <h2>Move ${cardIds.length.toLocaleString()} ${cardIds.length === 1 ? 'card' : 'cards'}</h2>
    <p class="modal-lede">Every copy of each card goes to one place. Stacks already there are merged.</p>
    <div class="form-group"><label for="move-loc-select">Location</label>
      <select id="move-loc-select" class="filter-select" style="width:100%">${locationOptions(locations, '', 'Not put away anywhere')}</select></div>
    ${locations.length ? '' : '<p class="muted">You have no locations yet. Add some on the Locations page.</p>'}
    <div class="modal-footer"><button type="button" class="btn btn-ghost" data-close>Cancel</button>
      <button type="button" class="btn btn-primary" data-act="move">Move</button></div>`, 'modal-sm');
  el.querySelector('[data-act="move"]').addEventListener('click', async (e) => {
    e.target.disabled = true;
    try {
      const value = el.querySelector('#move-loc-select').value;
      const { moved } = await req('/copies/move', 'POST', { cardIds, locationId: value === '' ? null : Number(value) });
      showToast(`Moved ${moved.toLocaleString()} ${moved === 1 ? 'copy' : 'copies'}`, 'success');
      close();
      onDone();
    } catch (error) {
      e.target.disabled = false;
      showToast(error.message, 'error');
    }
  });
}

/** Download the shown cards as a collection CSV. */
export function downloadCollectionCsv(items, settings, locations) {
  const csv = toCollectionCsv(items, settings || {}, locations || []);
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `deck-lotus-collection-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
