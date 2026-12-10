/**
 * Inventory → Locations: binders, boxes and deck boxes, with what's in each, plus "Bulk boxes
 * worth sorting" (copies in boxes worth more than your threshold, one click to move them to a
 * binder). Only reachable with storage locations turned on.
 */
import api from '../services/api.js';
import { showToast, confirmDialog } from '../utils/ui.js';
import { LOCATION_KINDS } from '../../../shared/copies.js';
import { loadCopyFeatures } from '../utils/copyFeatures.js';

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => `$${Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const req = (path, method = 'GET', body) => api.request(path, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
const KIND_ICON = { binder: 'ph-book-open', box: 'ph-archive-box', deck_box: 'ph-cube', other: 'ph-map-pin' };
const kindLabel = (k) => LOCATION_KINDS.find(([v]) => v === k)?.[1] || k;

let data = null;
let bulk = null;
let decks = [];

export function setupLocationsPage() {
  const body = document.getElementById('locations-body');
  if (!body) return;
  window.addEventListener('page:inventory-locations', load);
  document.getElementById('loc-add-btn').addEventListener('click', () => editLocation(null));
  body.addEventListener('click', onClick);
  body.addEventListener('change', (e) => {
    if (e.target.id === 'bulk-threshold') loadBulk(Number(e.target.value)).then(render);
    if (e.target.id === 'bulk-all') body.querySelectorAll('[data-bulk]').forEach((c) => { c.checked = e.target.checked; });
  });
}

async function load() {
  const body = document.getElementById('locations-body');
  body.innerHTML = '<div class="grid-message"><div class="spinner"></div></div>';
  try {
    const settings = await loadCopyFeatures();
    if (!settings.trackLocations) {
      body.innerHTML = '<div class="grid-message"><i class="ph ph-map-pin"></i><h3>Storage locations are off</h3><p>Turn on <strong>Track storage locations</strong> in <a href="/settings" data-nav>Settings → Features</a>.</p></div>';
      return;
    }
    [data, { decks }] = await Promise.all([req('/copies/locations'), api.getDecks()]);
    await loadBulk(null);
    render();
  } catch (error) {
    body.innerHTML = `<div class="grid-message"><i class="ph ph-warning"></i><h3>Couldn't load your locations</h3><p>${esc(error.message)}</p></div>`;
  }
}

async function loadBulk(min) {
  bulk = await req(`/copies/bulk-sorting${min != null && Number.isFinite(min) ? `?min=${min}` : ''}`);
}

function render() {
  const body = document.getElementById('locations-body');
  const { locations, unsorted } = data;
  const row = (l) => `
    <tr class="${l.parent_id ? 'loc-child' : ''}" data-loc="${l.id}">
      <td class="loc-name"><i class="ph ${KIND_ICON[l.kind] || 'ph-map-pin'}"></i>
        <span>${esc(l.name)}${l.notes ? `<span class="muted loc-notes">${esc(l.notes)}</span>` : ''}</span></td>
      <td>${kindLabel(l.kind)}${l.deck_id ? ` · <a href="/decks/${l.deck_id}" data-nav>${esc(l.deck_name)}</a>` : ''}</td>
      <td class="num">${l.cards.toLocaleString()}</td>
      <td class="num">${l.copies.toLocaleString()}${l.total && l.total.copies !== l.copies ? `<span class="muted"> (${l.total.copies.toLocaleString()} with inside)</span>` : ''}</td>
      <td class="num">${money(l.value)}${l.total && l.total.value !== l.value ? `<span class="muted"> (${money(l.total.value)})</span>` : ''}</td>
      <td class="loc-actions">
        <a class="icon-btn" href="/inventory" data-nav data-filter-loc="${l.id}" title="Show these cards in Inventory"><i class="ph ph-magnifying-glass"></i></a>
        ${l.parent_id ? '' : `<button type="button" class="icon-btn" data-act="up" title="Move up"><i class="ph ph-arrow-up"></i></button><button type="button" class="icon-btn" data-act="down" title="Move down"><i class="ph ph-arrow-down"></i></button>`}
        <button type="button" class="icon-btn" data-act="edit" title="Edit"><i class="ph ph-pencil-simple"></i></button>
        <button type="button" class="icon-btn" data-act="delete" title="Delete"><i class="ph ph-trash"></i></button>
      </td>
    </tr>`;
  const binders = bulk.binders;
  body.innerHTML = `
    ${locations.length ? `
      <div class="loc-table-wrap"><table class="loc-table loc-main">
        <thead><tr><th>Location</th><th>Kind</th><th class="num">Cards</th><th class="num">Copies</th><th class="num">Value</th><th></th></tr></thead>
        <tbody>${locations.map(row).join('')}
          <tr class="loc-unsorted"><td class="loc-name"><i class="ph ph-question"></i><span>Not put away</span></td><td class="muted">no location</td>
            <td class="num">${unsorted.cards.toLocaleString()}</td><td class="num">${unsorted.copies.toLocaleString()}</td><td class="num">${money(unsorted.value)}</td><td></td></tr>
        </tbody></table></div>`
    : `<div class="grid-message"><i class="ph ph-books"></i><h3>No locations yet</h3><p>Add your binders, boxes and deck boxes, then move cards into them from Inventory (Select → Move to location…) or a card's Edit copies.</p></div>`}

    <section class="loc-bulk">
      <div class="loc-bulk-head">
        <div><h3>Bulk boxes worth sorting</h3>
          <p class="muted">Copies in <strong>box</strong> locations worth at least
            $<input type="number" id="bulk-threshold" min="0" step="0.5" value="${bulk.threshold}" aria-label="Minimum value each"> each.</p></div>
        ${bulk.lines.length ? `<div class="loc-bulk-move">
          <select id="bulk-binder" class="filter-select" aria-label="Binder">${binders.length ? binders.map((b) => `<option value="${b.id}">${esc(b.label)}</option>`).join('') : '<option value="">Add a binder first</option>'}</select>
          <button type="button" class="btn btn-primary btn-sm" data-act="bulk-move" ${binders.length ? '' : 'disabled'}><i class="ph ph-arrow-right"></i> Move ticked to binder</button>
        </div>` : ''}
      </div>
      ${bulk.lines.length ? `<div class="loc-table-wrap"><table class="loc-table bulk-table">
        <thead><tr><th><input type="checkbox" id="bulk-all" checked aria-label="Tick all"></th><th>Card</th><th>Printing</th><th>Box</th><th class="num">Copies</th><th class="num">Each</th></tr></thead>
        <tbody>${bulk.lines.map((l) => `<tr>
          <td><input type="checkbox" data-bulk="${l.stack_id}" checked aria-label="Move ${esc(l.name)}"></td>
          <td>${esc(l.name)}</td>
          <td>${esc(l.set_code.toUpperCase())} #${esc(l.collector_number)}${l.finish !== 'nonfoil' ? ' <i class="ph-fill ph-sparkle"></i>' : ''}${l.condition !== 'NM' ? ` <span class="copy-badge copy-cond" data-cond="${l.condition}">${l.condition}</span>` : ''}</td>
          <td>${esc(l.location.label)}</td><td class="num">${l.quantity}</td><td class="num">${money(l.value_each)}</td></tr>`).join('')}</tbody>
      </table></div>` : `<p class="muted">${data.locations.some((l) => l.kind === 'box') ? 'Nothing in your boxes is worth that much.' : 'You have no box locations.'}</p>`}
    </section>`;
}

async function onClick(e) {
  const filterLink = e.target.closest('[data-filter-loc]');
  if (filterLink) {
    // Inventory reads this once on its next render
    sessionStorage.setItem('inventory:location-filter', filterLink.dataset.filterLoc);
    return; // the data-nav handler does the navigating
  }
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (!act) return;
  const id = Number(e.target.closest('[data-loc]')?.dataset.loc);
  const loc = data.locations.find((l) => l.id === id);
  try {
    if (act === 'edit') editLocation(loc);
    else if (act === 'delete') await deleteLocation(loc);
    else if (act === 'up' || act === 'down') {
      const tops = data.locations.filter((l) => !l.parent_id).map((l) => l.id);
      const i = tops.indexOf(id);
      const j = act === 'up' ? i - 1 : i + 1;
      if (j < 0 || j >= tops.length) return;
      [tops[i], tops[j]] = [tops[j], tops[i]];
      await req('/copies/locations/order', 'PUT', { ids: tops });
      await load();
    } else if (act === 'bulk-move') {
      const stackIds = [...document.querySelectorAll('[data-bulk]:checked')].map((c) => Number(c.dataset.bulk));
      const binder = Number(document.getElementById('bulk-binder').value);
      if (!stackIds.length || !binder) return;
      const { moved } = await req('/copies/move', 'POST', { stackIds, locationId: binder });
      showToast(`Moved ${moved} ${moved === 1 ? 'copy' : 'copies'} to the binder`, 'success');
      await load();
    }
  } catch (error) {
    showToast(error.message, 'error');
  }
}

async function deleteLocation(loc) {
  const others = data.locations.filter((l) => l.id !== loc.id);
  const ok = await confirmDialog({
    title: `Delete ${esc(loc.name)}?`,
    message: `${loc.copies ? `Its ${loc.copies.toLocaleString()} ${loc.copies === 1 ? 'copy stays' : 'copies stay'} in your collection, marked as not put away.` : 'Nothing is stored there.'}${data.locations.some((l) => l.parent_id === loc.id) ? ' Locations inside it move to the top level.' : ''}`,
    confirmText: 'Delete',
    danger: true,
  });
  if (!ok) return;
  await req(`/copies/locations/${loc.id}`, 'DELETE');
  showToast('Location deleted', 'success');
  if (others) await load();
}

function editLocation(loc) {
  const parents = data.locations.filter((l) => !l.parent_id && l.id !== loc?.id);
  const el = document.createElement('div');
  el.className = 'modal';
  el.innerHTML = `
    <div class="modal-content modal-sm">
      <button type="button" class="modal-close" aria-label="Close">&times;</button>
      <h2>${loc ? 'Edit location' : 'Add a location'}</h2>
      <form class="loc-form">
        <div class="form-group"><label for="loc-name">Name</label><input id="loc-name" required maxlength="80" value="${esc(loc?.name || '')}" placeholder="Binder 2, Page 14, Red bulk box…"></div>
        <div class="form-group"><label for="loc-kind">Kind</label><select id="loc-kind">${LOCATION_KINDS.map(([v, l]) => `<option value="${v}" ${(loc?.kind || 'binder') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div class="form-group"><label for="loc-parent">Inside</label><select id="loc-parent"><option value="">Nothing (top level)</option>${parents.map((p) => `<option value="${p.id}" ${loc?.parent_id === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div>
        <div class="form-group loc-deck-group"><label for="loc-deck">Holds the deck</label><select id="loc-deck"><option value="">No deck</option>${decks.map((d) => `<option value="${d.id}" ${loc?.deck_id === d.id ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select>
          <small class="muted">A deck box's cards go to its deck first on pull lists.</small></div>
        <div class="form-group"><label for="loc-notes">Notes</label><input id="loc-notes" maxlength="1000" value="${esc(loc?.notes || '')}"></div>
        <div class="modal-footer"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="submit" class="btn btn-primary">${loc ? 'Save' : 'Add'}</button></div>
      </form>
    </div>`;
  document.body.appendChild(el);
  const close = () => el.remove();
  el.addEventListener('click', (e) => { if (e.target === el || e.target.closest('.modal-close, [data-close]')) close(); });
  const kind = el.querySelector('#loc-kind');
  const deckGroup = el.querySelector('.loc-deck-group');
  const syncKind = () => deckGroup.classList.toggle('hidden', kind.value !== 'deck_box' && !el.querySelector('#loc-deck').value);
  kind.addEventListener('change', syncKind);
  syncKind();
  el.querySelector('#loc-name').focus();
  el.querySelector('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = {
      name: el.querySelector('#loc-name').value,
      kind: kind.value,
      parent_id: el.querySelector('#loc-parent').value || null,
      deck_id: el.querySelector('#loc-deck').value || null,
      notes: el.querySelector('#loc-notes').value || null,
    };
    try {
      if (loc) await req(`/copies/locations/${loc.id}`, 'PUT', body);
      else await req('/copies/locations', 'POST', body);
      close();
      await load();
    } catch (error) {
      showToast(error.message, 'error');
    }
  });
}
