/**
 * The Import page (/import): collections from other apps (CSV) and decks by link or pasted list.
 *
 * Collection: choose or paste a file → the server matches it in the background (progress bar) →
 * preview by status (matched / ambiguous / unmatched / skipped), pick printings for ambiguous
 * rows, untick rows to leave out → merge or replace → result.
 * Deck: paste a link or list → preview boards and cards not found → create the deck.
 */
import api from '../services/api.js';
import { showToast, confirmDialog } from '../utils/ui.js';
import { formatOptionsHtml } from '../utils/formatUi.js';
import { dryRun } from '../utils/importPlan.js';
import { mountPreconPicker } from './preconPicker.js';

const PAGE_SIZE = 100;

const HOW_TO = [
  ['ManaBox', 'Collection → ⋯ → Export → CSV. Binders are imported; lists and decks are left out.'],
  ['Dragon Shield', 'MTG Card Manager → All folders → Export → CSV.'],
  ['Moxfield', 'Collection → More → Export → CSV.'],
  ['TCGplayer app', 'Collection → ⋯ → Export to CSV.'],
  ['Delver Lens', 'Export → CSV (any columns with a card name; set code and number help).'],
  ['Deckbox', 'Inventory → Export → CSV.'],
  ['Archidekt', 'Collection → Export → CSV (include Scryfall ID or Edition Code).'],
  ['Collectr', 'Portfolio → Export CSV. Magic singles only; other games and sealed product are skipped.'],
];

const FINISH_LABEL = { nonfoil: '', foil: 'Foil', etched: 'Etched' };

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text ?? '';
  return div.innerHTML;
}

const state = {
  formats: null,
  job: null,
  status: 'ambiguous',
  offset: 0,
  query: '',
  picks: new Map(), // line -> printingId (user's choice for an ambiguous row)
  pickedQty: new Map(), // line -> quantity of picked rows
  excluded: new Map(), // line -> { quantity, status }
  mode: 'merge',
  includeAmbiguous: true,
  fillDecks: true,
  poll: null,
};

// ── Collection ───────────────────────────────────────────────────────────────

function renderCollectionStart() {
  const root = document.getElementById('import-collection');
  root.innerHTML = `
    <div class="imp-grid">
      <section class="imp-card">
        <h3>Import a collection</h3>
        <p class="imp-muted">Bring your cards in from another app. Nothing is saved until you've checked the preview.</p>
        <label class="imp-drop" id="imp-drop">
          <input type="file" id="imp-file" accept=".csv,.txt,text/csv" hidden />
          <i class="ph ph-file-csv"></i>
          <span><strong>Choose a CSV file</strong> or drop it here</span>
          <span class="imp-muted" id="imp-file-name"></span>
        </label>
        <details class="imp-paste">
          <summary>Or paste the CSV text</summary>
          <div class="form-group"><textarea id="imp-text" class="mono" rows="6" spellcheck="false" placeholder="Name,Set code,Collector number,Quantity&#10;Sol Ring,CMR,472,1"></textarea></div>
        </details>
        <div class="imp-row">
          <label for="imp-format" class="imp-muted">Format</label>
          <select id="imp-format" class="form-control">
            <option value="">Detect from the header</option>
            ${(state.formats || []).map((f) => `<option value="${f.id}">${escapeHtml(f.label)}</option>`).join('')}
          </select>
          <button id="imp-preview-btn" class="btn btn-primary" disabled><i class="ph ph-magnifying-glass"></i> Preview</button>
        </div>
      </section>
      <aside class="imp-card imp-help">
        <h4>Where to find the export</h4>
        <dl>${HOW_TO.map(([app, how]) => `<dt>${app}</dt><dd>${escapeHtml(how)}</dd>`).join('')}</dl>
        <p class="imp-muted">Any other CSV works too if it has a card name column; set code, collector number, foil, condition and language are read when present.</p>
      </aside>
    </div>`;

  let fileText = null;
  let fileName = null;
  const btn = root.querySelector('#imp-preview-btn');
  const text = root.querySelector('#imp-text');
  const refresh = () => { btn.disabled = !(fileText || text.value.trim()); };
  const takeFile = (file) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      fileText = String(reader.result);
      fileName = file.name;
      root.querySelector('#imp-file-name').textContent = `${file.name} · ${(file.size / 1024).toFixed(0)} KB`;
      refresh();
    };
    reader.readAsText(file);
  };
  root.querySelector('#imp-file').addEventListener('change', (e) => takeFile(e.target.files[0]));
  const drop = root.querySelector('#imp-drop');
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('is-over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('is-over'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('is-over');
    takeFile(e.dataTransfer.files[0]);
  });
  text.addEventListener('input', refresh);
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      const job = await api.startCollectionImport(fileText || text.value, { format: root.querySelector('#imp-format').value || null, fileName });
      startJob(job);
    } catch (error) {
      showToast(error.message, 'error', 6000);
      btn.disabled = false;
    }
  });
}

function startJob(job) {
  Object.assign(state, { job, status: 'ambiguous', offset: 0, query: '', mode: 'merge', includeAmbiguous: true, fillDecks: true });
  state.picks.clear();
  state.pickedQty.clear();
  state.excluded.clear();
  renderProgress();
  clearInterval(state.poll);
  state.poll = setInterval(async () => {
    try {
      state.job = await api.getCollectionImport(state.job.id);
      if (state.job.status === 'matching') return renderProgress();
      clearInterval(state.poll);
      if (state.job.status === 'failed') {
        showToast(`Matching failed: ${state.job.error}`, 'error', 6000);
        return renderCollectionStart();
      }
      if (!state.job.summary.ambiguous) state.status = state.job.summary.unmatched ? 'unmatched' : 'matched';
      renderPreview();
    } catch (error) {
      clearInterval(state.poll);
      showToast(error.message, 'error');
    }
  }, 400);
}

function renderProgress() {
  const { job } = state;
  document.getElementById('import-collection').innerHTML = `
    <section class="imp-card imp-progress" aria-live="polite">
      <h3>Matching ${job.total.toLocaleString()} rows${job.fileName ? ` from ${escapeHtml(job.fileName)}` : ''}</h3>
      <p class="imp-muted">${escapeHtml(job.format?.label || '')} · ${escapeHtml(job.phase)}</p>
      <div class="imp-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${job.percent}"><span style="width:${job.percent}%"></span></div>
      <p class="imp-muted">${job.done.toLocaleString()} of ${job.total.toLocaleString()}</p>
    </section>`;
}

function plan() {
  return dryRun({
    summary: state.job.summary,
    current: state.job.current,
    mode: state.mode,
    includeAmbiguous: state.includeAmbiguous,
    excluded: state.excluded,
    picked: state.pickedQty,
  });
}

function renderPlan() {
  const p = plan();
  const el = document.getElementById('imp-plan');
  if (!el) return;
  el.innerHTML = state.mode === 'replace'
    ? `Replace your collection: <strong>${p.before.toLocaleString()}</strong> copies out, <strong>${p.copies.toLocaleString()}</strong> copies from ${p.rows.toLocaleString()} rows in. A backup is saved first.`
    : `Add <strong>${p.copies.toLocaleString()}</strong> copies from ${p.rows.toLocaleString()} rows. Your collection goes from ${p.before.toLocaleString()} to <strong>${p.after.toLocaleString()}</strong> copies.`;
  const btn = document.getElementById('imp-commit-btn');
  btn.disabled = p.rows === 0 && state.mode === 'merge';
  btn.innerHTML = `<i class="ph ph-check"></i> ${state.mode === 'replace' ? 'Replace collection' : `Import ${p.copies.toLocaleString()} copies`}`;
}

function renderPreview() {
  const { job } = state;
  const s = job.summary;
  const tile = (status, label, n, extra = '') => `
    <button class="imp-tile imp-${status}${state.status === status ? ' active' : ''}" data-status="${status}" aria-pressed="${state.status === status}">
      <span class="imp-tile-n">${n.toLocaleString()}</span><span class="imp-tile-label">${label}</span>${extra}
    </button>`;
  document.getElementById('import-collection').innerHTML = `
    <section class="imp-card">
      <div class="imp-head">
        <div>
          <h3>${escapeHtml(job.fileName || 'Pasted CSV')}</h3>
          <p class="imp-muted">Read as <strong>${escapeHtml(job.format?.label || 'CSV')}</strong> · ${s.rows.toLocaleString()} rows, ${s.copies.toLocaleString()} copies matched or close
            · you have ${job.current.copies.toLocaleString()} copies now</p>
        </div>
        <button class="btn btn-ghost btn-sm" id="imp-restart"><i class="ph ph-arrow-counter-clockwise"></i> Start over</button>
      </div>
      <div class="imp-tiles">
        ${tile('matched', 'Matched', s.matched)}
        ${tile('ambiguous', 'Pick printing', s.ambiguous)}
        ${tile('unmatched', 'Not found', s.unmatched)}
        ${tile('skipped', 'Skipped', s.skipped)}
      </div>
    </section>
    <section class="imp-card">
      <div class="imp-tools">
        <input type="search" id="imp-search" class="form-control" placeholder="Filter by name" value="${escapeHtml(state.query)}" aria-label="Filter rows by name" />
        <span class="imp-muted" id="imp-page-info"></span>
      </div>
      <div id="imp-rows" class="imp-rows"></div>
      <div class="imp-pager" id="imp-pager"></div>
    </section>
    <section class="imp-card imp-commit">
      <div class="imp-options">
        <div class="seg" role="radiogroup" aria-label="Import mode">
          <button class="seg-btn${state.mode === 'merge' ? ' active' : ''}" data-mode="merge" role="radio" aria-checked="${state.mode === 'merge'}">Merge into collection</button>
          <button class="seg-btn${state.mode === 'replace' ? ' active' : ''}" data-mode="replace" role="radio" aria-checked="${state.mode === 'replace'}">Replace collection</button>
        </div>
        <label class="nc-check"><input type="checkbox" id="imp-include-amb" ${state.includeAmbiguous ? 'checked' : ''} /> Import "pick printing" rows with the preselected printing</label>
        <label class="nc-check"><input type="checkbox" id="imp-fill" ${state.fillDecks ? 'checked' : ''} /> Hand new copies to decks that are missing them</label>
      </div>
      <p id="imp-plan" class="imp-plan"></p>
      <div class="btn-row"><span class="spacer"></span><button class="btn btn-primary" id="imp-commit-btn"></button></div>
    </section>`;

  const root = document.getElementById('import-collection');
  root.querySelectorAll('[data-status]').forEach((b) => b.addEventListener('click', () => {
    state.status = b.dataset.status;
    state.offset = 0;
    renderPreview();
  }));
  let timer;
  root.querySelector('#imp-search').addEventListener('input', (e) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      state.query = e.target.value;
      state.offset = 0;
      loadRows();
    }, 250);
  });
  root.querySelector('#imp-restart').addEventListener('click', renderCollectionStart);
  root.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => {
    state.mode = b.dataset.mode;
    root.querySelectorAll('[data-mode]').forEach((x) => {
      x.classList.toggle('active', x === b);
      x.setAttribute('aria-checked', x === b);
    });
    renderPlan();
  }));
  root.querySelector('#imp-include-amb').addEventListener('change', (e) => { state.includeAmbiguous = e.target.checked; renderPlan(); });
  root.querySelector('#imp-fill').addEventListener('change', (e) => { state.fillDecks = e.target.checked; });
  root.querySelector('#imp-commit-btn').addEventListener('click', commit);
  renderPlan();
  loadRows();
}

function printingText(p) {
  return p ? `${p.set} #${p.cn ?? '?'}${p.set_name && p.set_name !== p.set ? ` · ${p.set_name}` : ''}` : '';
}

function rowHtml(r) {
  if (state.status === 'skipped') {
    return `<div class="imp-row-item imp-skipped"><span class="imp-line">${r.line}</span><span class="imp-name">${escapeHtml(r.name || '(no name)')}</span><span class="imp-note">${escapeHtml(r.reason)}</span></div>`;
  }
  const fromFile = [r.setCode || r.setName, r.collectorNumber && `#${r.collectorNumber}`].filter(Boolean).join(' ');
  const details = [FINISH_LABEL[r.finish], r.condition?.toUpperCase(), r.language && r.language !== 'en' ? r.language.toUpperCase() : '', r.purchasePrice != null ? `$${r.purchasePrice.toFixed(2)}` : '', r.location]
    .filter(Boolean).map((d) => `<span class="imp-chip">${escapeHtml(d)}</span>`).join('');
  const chosen = state.picks.get(r.line) ?? r.printingId;
  let target = '';
  if (r.status === 'ambiguous') {
    target = `<select class="form-control imp-pick" data-line="${r.line}" data-qty="${r.quantity}" aria-label="Printing for ${escapeHtml(r.name)}">
      ${r.candidates.map((c) => `<option value="${c.id}"${c.id === chosen ? ' selected' : ''}>${escapeHtml(printingText(c))}</option>`).join('')}
    </select>`;
  } else if (r.status === 'matched') {
    target = `<span class="imp-match"><i class="ph ph-check-circle"></i> ${escapeHtml(r.cardName && r.cardName !== r.name ? `${r.cardName} · ` : '')}${escapeHtml(printingText(r.printing))}</span>`;
  }
  const included = !state.excluded.has(r.line);
  return `
    <div class="imp-row-item imp-${r.status}${included ? '' : ' is-excluded'}">
      ${r.status !== 'unmatched' ? `<input type="checkbox" class="imp-include" data-line="${r.line}" data-qty="${r.quantity}" data-status="${r.status}" ${included ? 'checked' : ''} aria-label="Import ${escapeHtml(r.name)}" />` : '<span class="imp-include-spacer"></span>'}
      <span class="imp-qty">${r.quantity}×</span>
      <div class="imp-name-cell">
        <span class="imp-name">${escapeHtml(r.name)}</span>
        <span class="imp-muted">${escapeHtml(fromFile)} · line ${r.line}</span>
      </div>
      <div class="imp-details">${details}</div>
      <div class="imp-target">${target}${r.note ? `<span class="imp-note">${escapeHtml(r.note)}</span>` : ''}</div>
    </div>`;
}

async function loadRows() {
  const list = document.getElementById('imp-rows');
  if (!list) return;
  try {
    const { total, rows } = await api.getCollectionImportRows(state.job.id, { status: state.status, offset: state.offset, limit: PAGE_SIZE, q: state.query });
    list.innerHTML = rows.length ? rows.map(rowHtml).join('') : '<p class="imp-muted imp-empty">Nothing here.</p>';
    document.getElementById('imp-page-info').textContent = total ? `${state.offset + 1}–${Math.min(state.offset + PAGE_SIZE, total)} of ${total.toLocaleString()}` : '';
    const pager = document.getElementById('imp-pager');
    pager.innerHTML = total > PAGE_SIZE ? `
      <button class="btn btn-ghost btn-sm" data-page="-1" ${state.offset === 0 ? 'disabled' : ''}><i class="ph ph-caret-left"></i> Previous</button>
      <button class="btn btn-ghost btn-sm" data-page="1" ${state.offset + PAGE_SIZE >= total ? 'disabled' : ''}>Next <i class="ph ph-caret-right"></i></button>` : '';
    pager.querySelectorAll('[data-page]').forEach((b) => b.addEventListener('click', () => {
      state.offset = Math.max(0, state.offset + Number(b.dataset.page) * PAGE_SIZE);
      loadRows();
    }));
    list.querySelectorAll('.imp-pick').forEach((sel) => sel.addEventListener('change', () => {
      const line = Number(sel.dataset.line);
      state.picks.set(line, Number(sel.value));
      state.pickedQty.set(line, Number(sel.dataset.qty));
      renderPlan();
    }));
    list.querySelectorAll('.imp-include').forEach((cb) => cb.addEventListener('change', () => {
      const line = Number(cb.dataset.line);
      if (cb.checked) state.excluded.delete(line);
      else state.excluded.set(line, { quantity: Number(cb.dataset.qty), status: cb.dataset.status });
      cb.closest('.imp-row-item').classList.toggle('is-excluded', !cb.checked);
      renderPlan();
    }));
  } catch (error) {
    list.innerHTML = `<p class="nc-notice">${escapeHtml(error.message)}</p>`;
  }
}

async function commit() {
  if (state.mode === 'replace') {
    const ok = await confirmDialog({
      title: 'Replace your whole collection?',
      message: `Every card you own now (${state.job.current.copies.toLocaleString()} copies) is removed and replaced by this file. A backup of your data is saved on the server first.`,
      confirmText: 'Replace collection',
      danger: true,
    });
    if (!ok) return;
  }
  const btn = document.getElementById('imp-commit-btn');
  btn.disabled = true;
  btn.innerHTML = '<i class="ph ph-spinner"></i> Importing…';
  try {
    const result = await api.commitCollectionImport(state.job.id, {
      mode: state.mode,
      picks: Object.fromEntries(state.picks),
      exclude: [...state.excluded.keys()],
      includeAmbiguous: state.includeAmbiguous,
      fillDecks: state.fillDecks,
    });
    renderDone(result);
  } catch (error) {
    showToast(error.message, 'error', 6000);
    renderPlan();
  }
}

function renderDone(r) {
  document.getElementById('import-collection').innerHTML = `
    <section class="imp-card imp-done">
      <i class="ph ph-check-circle imp-done-icon"></i>
      <h3>${r.mode === 'replace' ? 'Collection replaced' : 'Cards added'}</h3>
      <p><strong>${r.copies.toLocaleString()}</strong> copies of ${r.cards.toLocaleString()} cards. Your collection now has
        <strong>${r.after.copies.toLocaleString()}</strong> copies (${r.after.cards.toLocaleString()} cards).</p>
      <ul class="imp-muted">
        ${r.filled ? `<li>${r.filled} copies went into decks that were missing them.</li>` : ''}
        ${r.released ? `<li>${r.released} copies decks no longer have were released.</li>` : ''}
        ${r.unmatched ? `<li>${r.unmatched} rows weren't found and were left out.</li>` : ''}
        ${r.skipped ? `<li>${r.skipped} rows were skipped (lists, proxies, other games).</li>` : ''}
        ${r.backupFile ? `<li>Backup saved as <code>${escapeHtml(r.backupFile)}</code>.</li>` : ''}
        ${r.locationsUsed ? `<li>Copies went into ${r.locationsUsed} storage location${r.locationsUsed === 1 ? '' : 's'} by name (Inventory → Locations, with locations turned on in Settings).</li>` : ''}
      </ul>
      <div class="btn-row">
        <a href="/inventory" class="btn btn-primary" data-nav>Open inventory</a>
        <button class="btn btn-ghost" id="imp-again">Import another file</button>
      </div>
    </section>`;
  document.getElementById('imp-again').addEventListener('click', renderCollectionStart);
}

// ── Deck ─────────────────────────────────────────────────────────────────────

const SOURCE_LABELS = {
  archidekt: 'Archidekt',
  moxfield: 'Moxfield',
  mtggoldfish: 'MTGGoldfish',
  tappedout: 'TappedOut',
  precon: 'Commander Precon',
};

const PRECON_OWNERSHIP_HINTS = {
  default: 'Claims free copies already in your inventory; missing cards stay unowned.',
  owned: 'Adds all cards from this precon to your inventory and assigns them to this deck.',
  proxy: 'Marks all cards in this deck as proxies without adding them to your inventory.',
};

let deckPreconReqSeq = 0;

function renderDeckPreview(out, deck, onCreate) {
  const boards = [['commander', 'Commander'], ['mainboard', 'Main'], ['sideboard', 'Sideboard'], ['maybeboard', 'Maybe']]
    .filter(([k]) => deck.counts[k]).map(([k, label]) => `<span class="imp-chip">${label} ${deck.counts[k]}</span>`).join('');
  const byBoard = (key) => deck.cards.filter((c) => (c.isCommander ? 'commander' : c.boardType) === key);
  const list = ['commander', 'mainboard', 'sideboard', 'maybeboard'].map((k) => {
    const cards = byBoard(k);
    if (!cards.length) return '';
    return `<div class="imp-deck-board"><h4>${{ commander: 'Commander', mainboard: 'Main', sideboard: 'Sideboard', maybeboard: 'Maybeboard' }[k]}</h4>
      <ul>${cards.map((c) => `<li${deck.missing.includes(c.name) ? ' class="imp-missing"' : ''}>${c.quantity} ${escapeHtml(c.name)}${c.setCode ? ` <span class="imp-muted">${escapeHtml(c.setCode)}</span>` : ''}</li>`).join('')}</ul></div>`;
  }).join('');
  const sourceLine = deck.source === 'text'
    ? 'Pasted list'
    : `From <strong>${escapeHtml(SOURCE_LABELS[deck.source] || deck.source)}</strong>${deck.set ? ` · ${escapeHtml(deck.set)}` : ''}`;
  const showOwnership = deck.source === 'precon';
  let ownershipMode = 'default';

  out.innerHTML = `
    <div class="imp-deck-preview">
      <div class="imp-row">
        <div class="form-group imp-grow"><label for="imp-deck-name">Deck name</label>
          <input id="imp-deck-name" value="${escapeHtml(deck.name || '')}" placeholder="Imported deck" /></div>
        <div class="form-group"><label for="imp-deck-format">Format</label>
          <select id="imp-deck-format">${formatOptionsHtml({ selected: deck.format || '' })}</select></div>
      </div>
      <p>${sourceLine} · ${boards}</p>
      ${deck.warnings.map((w) => `<p class="nc-notice">${escapeHtml(w)}</p>`).join('')}
      ${deck.missing.length ? `<p class="nc-notice"><i class="ph ph-warning"></i> ${deck.missing.length} card${deck.missing.length === 1 ? '' : 's'} not found on this server: ${escapeHtml(deck.missing.slice(0, 10).join(', '))}${deck.missing.length > 10 ? '…' : ''}. They'll be left out.</p>` : ''}
      <div class="imp-deck-list">${list}</div>
      ${showOwnership ? `
        <div class="precon-ownership">
          <span class="precon-ownership-label">Deck cards</span>
          <div id="imp-precon-ownership" class="seg" role="radiogroup" aria-label="Precon card ownership">
            <button type="button" class="seg-btn active" data-ownership="default" role="radio" aria-checked="true">From collection</button>
            <button type="button" class="seg-btn" data-ownership="owned" role="radio" aria-checked="false">I own this deck</button>
            <button type="button" class="seg-btn" data-ownership="proxy" role="radio" aria-checked="false">Proxied deck</button>
          </div>
          <p id="imp-precon-ownership-hint" class="imp-muted">${escapeHtml(PRECON_OWNERSHIP_HINTS.default)}</p>
        </div>` : ''}
      <div class="btn-row"><span class="spacer"></span><button id="imp-deck-create" class="btn btn-primary"><i class="ph ph-plus"></i> Create deck</button></div>
    </div>`;

  if (showOwnership) {
    const hintEl = out.querySelector('#imp-precon-ownership-hint');
    out.querySelectorAll('#imp-precon-ownership [data-ownership]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ownershipMode = btn.dataset.ownership;
        out.querySelectorAll('#imp-precon-ownership [data-ownership]').forEach((b) => {
          const active = b === btn;
          b.classList.toggle('active', active);
          b.setAttribute('aria-checked', active);
        });
        if (hintEl) hintEl.textContent = PRECON_OWNERSHIP_HINTS[ownershipMode] || '';
      });
    });
  }

  document.getElementById('imp-deck-create').addEventListener('click', async (e) => {
    const createBtn = e.currentTarget;
    createBtn.disabled = true;
    try {
      const result = await onCreate({
        name: document.getElementById('imp-deck-name').value.trim() || undefined,
        format: document.getElementById('imp-deck-format').value,
        ...(showOwnership ? { ownershipMode } : {}),
      });
      const details = [
        result.addedToInventory ? `${result.addedToInventory} added to inventory` : '',
        result.proxied ? `${result.proxied} marked as proxies` : '',
        result.notFound ? `${result.notFound} not found` : '',
      ].filter(Boolean);
      showToast(`Imported ${result.imported} cards${details.length ? ` (${details.join(', ')})` : ''}`, 'success');
      window.dispatchEvent(new CustomEvent('navigate', { detail: { path: `/decks/${result.deck.id}` } }));
    } catch (error) {
      showToast(error.message, 'error', 6000);
      createBtn.disabled = false;
    }
  });
}

function renderDeckStart(prefill = '') {
  const root = document.getElementById('import-deck');
  root.innerHTML = `
    <section class="imp-card">
      <div class="imp-head">
        <h3>Import a deck</h3>
        <div class="seg imp-deck-mode" role="tablist" aria-label="Deck import source">
          <button type="button" class="seg-btn active" data-deck-mode="source" role="tab" aria-selected="true">Link or list</button>
          <button type="button" class="seg-btn" data-deck-mode="precon" role="tab" aria-selected="false">Commander Precon</button>
        </div>
      </div>
      <div id="imp-deck-source-panel">
        <p class="imp-muted">Paste a link to a public deck on Archidekt, Moxfield, MTGGoldfish or TappedOut, or paste the deck list itself
          (Arena, MTGO, Moxfield text or CSV).</p>
        <div class="form-group"><textarea id="imp-deck-source" class="mono" rows="6" spellcheck="false" placeholder="https://archidekt.com/decks/123456/my-deck&#10;&#10;or&#10;&#10;1 Sol Ring (CMR) 472&#10;1 Arcane Signet">${escapeHtml(prefill)}</textarea></div>
        <div class="btn-row"><span class="spacer"></span><button id="imp-deck-resolve" class="btn btn-primary"><i class="ph ph-magnifying-glass"></i> Preview</button></div>
      </div>
      <div id="imp-deck-precon-panel" class="hidden">
        <p class="imp-muted">Choose any official Commander precon from MTGJSON to load its decklist.</p>
        <div id="imp-deck-precon-picker"></div>
      </div>
      <div id="imp-deck-result"></div>
    </section>`;

  const sourcePanel = root.querySelector('#imp-deck-source-panel');
  const preconPanel = root.querySelector('#imp-deck-precon-panel');
  const resultEl = root.querySelector('#imp-deck-result');

  const picker = mountPreconPicker(root.querySelector('#imp-deck-precon-picker'), {
    async onSelect(precon) {
      const reqId = ++deckPreconReqSeq;
      picker.setLoading(precon.file);
      resultEl.innerHTML = `<p class="imp-muted">Loading ${escapeHtml(precon.name)}…</p>`;
      try {
        const deck = await api.resolveCommanderPrecon(precon.file);
        if (reqId !== deckPreconReqSeq) return;
        renderDeckPreview(resultEl, deck, (opts) => api.importCommanderPrecon(precon.file, opts));
      } catch (error) {
        if (reqId !== deckPreconReqSeq) return;
        resultEl.innerHTML = `<div class="nc-notice imp-error" role="alert"><i class="ph ph-warning"></i> ${escapeHtml(error.message)}</div>`;
      } finally {
        if (reqId === deckPreconReqSeq) picker.setLoading(null);
      }
    },
  });

  root.querySelectorAll('[data-deck-mode]').forEach((btn) => btn.addEventListener('click', () => {
    const mode = btn.dataset.deckMode;
    root.querySelectorAll('[data-deck-mode]').forEach((b) => {
      const active = b === btn;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', active);
    });
    sourcePanel.classList.toggle('hidden', mode !== 'source');
    preconPanel.classList.toggle('hidden', mode !== 'precon');
    resultEl.innerHTML = '';
    if (mode === 'precon') picker.ensureLoaded();
  }));

  root.querySelector('#imp-deck-resolve').addEventListener('click', resolveDeck);
}

async function resolveDeck() {
  const source = document.getElementById('imp-deck-source').value.trim();
  const out = document.getElementById('imp-deck-result');
  if (!source) return;
  const btn = document.getElementById('imp-deck-resolve');
  btn.disabled = true;
  out.innerHTML = '<p class="imp-muted">Reading the deck…</p>';
  try {
    const deck = await api.resolveDeckSource(source);
    renderDeckPreview(out, deck, (opts) => api.importDeckSource(source, opts));
  } catch (error) {
    out.innerHTML = `<div class="nc-notice imp-error" role="alert"><i class="ph ph-warning"></i> ${escapeHtml(error.message)}</div>`;
  } finally {
    btn.disabled = false;
  }
}

// ── Page ─────────────────────────────────────────────────────────────────────

function showTab(tab) {
  document.querySelectorAll('#import-tabs [data-tab]').forEach((b) => {
    const on = b.dataset.tab === tab;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on);
  });
  document.getElementById('import-collection').classList.toggle('hidden', tab !== 'collection');
  document.getElementById('import-deck').classList.toggle('hidden', tab !== 'deck');
}

export function setupImporter() {
  const page = document.getElementById('import-page');
  if (!page) return;
  document.querySelectorAll('#import-tabs [data-tab]').forEach((b) => b.addEventListener('click', () => {
    showTab(b.dataset.tab);
    history.replaceState(null, '', b.dataset.tab === 'deck' ? '/import#deck' : '/import');
  }));
  window.addEventListener('page:import', async () => {
    if (!state.formats) {
      try {
        state.formats = (await api.getImportFormats()).formats;
      } catch {
        state.formats = [];
      }
    }
    showTab(window.location.hash === '#deck' ? 'deck' : 'collection');
    if (!state.job || state.job.status === 'done') renderCollectionStart();
    if (!document.getElementById('imp-deck-source')) renderDeckStart();
  });
  // In-app links to and from the page without a full reload
  document.addEventListener('click', (e) => {
    const link = e.target.closest('#inventory-import-btn, #import-deck-link-btn, #import-page a[data-nav]');
    if (!link || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    const href = link.getAttribute('href');
    const [path, hash] = href.split('#');
    window.history.pushState(null, '', href);
    window.dispatchEvent(new CustomEvent('navigate', { detail: { path } }));
    if (hash) showTab(hash);
  });
}
