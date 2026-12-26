import api from '../services/api.js';
import { showLoading, hideLoading, showToast, confirmDialog } from '../utils/ui.js';
import { formatOptionsHtml, fillFormatSelect } from '../utils/formatUi.js';
import { formatLabel, isCubeFormat, CUBE_CARD_POOLS, DEFAULT_CUBE_SETTINGS } from '../../../shared/formats.js';
import { filterDecks, formatsInUse, DECK_SORTS } from '../utils/deckList.js';
import { bracketTag } from './deckBracket.js';
import { loadPhaseTags, phaseTag } from './phaseCoverage.js';
import { BRACKETS } from '../../../shared/brackets.js';
import { mountPreconPicker } from './preconPicker.js';

let decks = [];
let kindFilter = 'all';
let deckSort = 'updated';
let formatFilter = '';
let deckQuery = '';
let bracketFilter = ''; // Commander bracket: '' any, '1'-'5', 'none'
try {
  kindFilter = localStorage.getItem('decksKindFilter') || 'all';
  deckSort = localStorage.getItem('decksSort') || 'updated';
} catch {
  // Remembering the filter is only a convenience
}

export function setupDecks() {
  const newDeckBtn = document.getElementById('new-deck-btn');
  const importDeckBtn = document.getElementById('import-deck-btn');

  newDeckBtn.addEventListener('click', () => {
    showNewDeckModal();
  });

  importDeckBtn.addEventListener('click', () => {
    showImportModal();
  });

  document.getElementById('new-cube-btn').addEventListener('click', showNewCubeModal);

  document.querySelectorAll('.decks-filter-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.kind === kindFilter);
    btn.addEventListener('click', () => {
      kindFilter = btn.dataset.kind;
      try {
        localStorage.setItem('decksKindFilter', kindFilter);
      } catch {
        // see above
      }
      document.querySelectorAll('.decks-filter-btn').forEach((b) => b.classList.toggle('active', b === btn));
      renderDecks();
    });
  });

  const sortSelect = document.getElementById('decks-sort');
  sortSelect.innerHTML = DECK_SORTS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
  sortSelect.value = DECK_SORTS.some(([v]) => v === deckSort) ? deckSort : 'updated';
  sortSelect.addEventListener('change', () => {
    deckSort = sortSelect.value;
    try {
      localStorage.setItem('decksSort', deckSort);
    } catch {
      // see above
    }
    renderDecks();
  });
  // The format filter isn't remembered: coming back to a page that hides most decks is confusing
  document.getElementById('decks-format').addEventListener('change', (e) => {
    formatFilter = e.target.value;
    renderDecks();
  });
  setupBracketFilter();
  document.getElementById('decks-search').addEventListener('input', (e) => {
    deckQuery = e.target.value;
    renderDecks();
  });

  fillFormatSelect(document.getElementById('import-deck-format'), { noneLabel: 'No format' });

  // Load decks when page is shown
  window.addEventListener('page:decks', loadDecks);
}

/** The Commander bracket filter, next to the format filter. Shown when there are Commander decks. */
function setupBracketFilter() {
  const select = document.createElement('select');
  select.id = 'decks-bracket';
  select.className = 'decks-select hidden';
  select.setAttribute('aria-label', 'Commander bracket');
  select.innerHTML = `<option value="">All brackets</option>${BRACKETS.map((b) => `<option value="${b.n}">Bracket ${b.n} · ${b.name}</option>`).join('')}<option value="none">No bracket yet</option>`;
  select.addEventListener('change', () => {
    bracketFilter = select.value;
    renderDecks();
  });
  document.getElementById('decks-format').insertAdjacentElement('afterend', select);
}

function renderBracketFilter() {
  const select = document.getElementById('decks-bracket');
  if (!select) return;
  const any = decks.some((d) => d.bracket != null);
  if (!any) bracketFilter = '';
  select.value = bracketFilter;
  select.classList.toggle('hidden', !any);
}

function showNewCubeModal() {
  const modal = document.getElementById('modal');
  const modalBody = document.getElementById('modal-body');
  const sizes = [[180, 'Small (180)'], [360, 'Standard (360)'], [450, 'Large (450)'], [540, 'Large (540)'], [720, 'Huge (720)']];

  modalBody.innerHTML = `
    <h2>New cube</h2>
    <form id="new-cube-form" style="margin-top: 1.5rem;">
      <div class="form-group">
        <label for="new-cube-name">Name</label>
        <input type="text" id="new-cube-name" required autofocus placeholder="My vintage cube">
      </div>
      <div class="form-row">
        <div class="form-group">
          <label for="new-cube-size">Target size</label>
          <select id="new-cube-size">${sizes.map(([n, label]) => `<option value="${n}" ${n === 360 ? 'selected' : ''}>${label}</option>`).join('')}</select>
        </div>
        <div class="form-group">
          <label for="new-cube-pool">Card pool</label>
          <select id="new-cube-pool">${CUBE_CARD_POOLS.map((p) => `<option value="${p.id}">${p.label}</option>`).join('')}</select>
        </div>
      </div>
      <label class="checkbox-row"><input type="checkbox" id="new-cube-singleton" checked> Singleton</label>
      <p class="modal-lede">Draft settings (players, packs, pack size) default to 8 × 3 × 15 and can be changed any time in Cube settings. To bring over a cube from CubeCobra, use Import Deck with its CSV export.</p>
      <div style="display: flex; gap: 0.5rem; margin-top: 1.5rem;">
        <button type="submit" class="btn btn-primary" style="flex: 1;">Create Cube</button>
        <button type="button" class="btn btn-secondary" data-close>Cancel</button>
      </div>
    </form>
  `;
  modal.classList.remove('hidden');

  document.getElementById('new-cube-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('new-cube-name').value.trim();
    const settings = {
      ...DEFAULT_CUBE_SETTINGS,
      targetSize: Number(document.getElementById('new-cube-size').value),
      cardPool: document.getElementById('new-cube-pool').value,
      singleton: document.getElementById('new-cube-singleton').checked,
    };
    try {
      modal.classList.add('hidden');
      const result = await api.createDeck(name, 'cube', '', settings);
      if (result.deck?.id) openDeckBuilder(result.deck.id);
      else await loadDecks();
    } catch (error) {
      showToast('Failed to create cube: ' + error.message, 'error');
    }
  });
}

function showNewDeckModal() {
  const modal = document.getElementById('modal');
  const modalBody = document.getElementById('modal-body');

  modalBody.innerHTML = `
    <h2>Create New Deck</h2>
    <form id="new-deck-form" style="margin-top: 1.5rem;">
      <div class="form-group">
        <label for="new-deck-name">Deck Name</label>
        <input type="text" id="new-deck-name" required autofocus>
      </div>
      <div class="form-group">
        <label for="new-deck-format">Format (Optional)</label>
        <select id="new-deck-format">${formatOptionsHtml({ noneLabel: 'No format', includeCube: false })}</select>
      </div>
      <div style="display: flex; gap: 0.5rem; margin-top: 1.5rem;">
        <button type="submit" class="btn btn-primary" style="flex: 1;">Create Deck</button>
        <button type="button" class="btn btn-secondary" id="cancel-new-deck">Cancel</button>
      </div>
    </form>
  `;

  modal.classList.remove('hidden');

  // Handle form submission
  document.getElementById('new-deck-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('new-deck-name').value;
    const format = document.getElementById('new-deck-format').value;

    try {
      modal.classList.add('hidden');
      const result = await api.createDeck(name, format, '');
      if (result.deck?.id) {
        openDeckBuilder(result.deck.id); // A new deck is empty, so go straight to adding cards
      } else {
        await loadDecks();
      }
    } catch (error) {
      showToast('Failed to create deck: ' + error.message, 'error');
    }
  });

  // Handle cancel
  document.getElementById('cancel-new-deck').addEventListener('click', () => {
    modal.classList.add('hidden');
  });
}

async function loadDecks() {
  const decksList = document.getElementById('decks-list');
  decksList.classList.add('is-loading');
  try {
    const result = await api.getDecks();
    decks = result.decks;
    renderDecks();
    loadHealthScores();
    loadPhaseTags().then((any) => any && renderDecks());
  } catch (error) {
    showToast('Failed to load decks: ' + error.message, 'error');
  } finally {
    decksList.classList.remove('is-loading');
  }
}

// Cached deck health scores (GET /api/health/decks). Decks not scored yet are scored in the
// background on the server and show up on the next visit.
let healthScores = {};
async function loadHealthScores() {
  try {
    healthScores = (await api.getHealthScores()).scores || {};
    renderDecks();
  } catch {
    // Scores are extra; the list works without them
  }
}

function healthBadge(deckId) {
  const s = healthScores[deckId];
  if (!s || s.global == null) return '';
  const band = s.global >= 85 ? 'strength' : s.global >= 65 ? 'adequate' : s.global >= 35 ? 'caution' : 'weakness';
  const parts = [s.power != null ? `power ${s.power}${s.powerTier ? ` (${s.powerTier})` : ''}` : null, `mana base ${s.manabase}`, `deck health ${s.health}`].filter(Boolean);
  return `<span class="deck-health-badge${s.stale ? ' is-stale' : ''}" data-band="${band}" title="Health ${s.global}: ${parts.join(', ')}${s.stale ? '. Deck changed since; open Health to rescore' : ''}"><i class="ph ph-heartbeat"></i>${s.global}</span>`;
}

/** Is the deck ready to play in paper? Shown once some of its copies are marked as yours or proxies. */
function readyBadge(deck) {
  if (deck.missing_count == null) return '';
  const [label, icon, title] = {
    owned: ['Owned', 'ph-fill ph-check-circle', 'Every card is in this deck from your collection'],
    proxy: ['Proxies', 'ph-fill ph-printer', 'Every card is a proxy'],
    mixed: ['Owned + proxies', 'ph-fill ph-circle-half', 'Every card is yours or a proxy'],
  }[deck.ready] || [`${deck.missing_count} missing`, 'ph ph-circle-half', 'Cards that are neither yours nor proxies'];
  return `<span class="deck-ready-badge" data-ready="${deck.ready || 'missing'}" title="${title}. Basic lands aren't counted."><i class="${icon}"></i>${label}</span>`;
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text ?? '';
  return div.innerHTML;
}

/** Only the formats your decks use, with All first. Hidden when every deck has the same one. */
function renderFormatFilter() {
  const select = document.getElementById('decks-format');
  const formats = formatsInUse(decks)
    .map((f) => [f, f === 'none' ? 'No format' : formatLabel(f)])
    .sort((a, b) => a[1].localeCompare(b[1]));
  if (formatFilter && !formats.some(([f]) => f === formatFilter)) formatFilter = '';
  select.innerHTML = `<option value="">All formats</option>${formats.map(([f, l]) => `<option value="${escapeHtml(f)}">${escapeHtml(l)}</option>`).join('')}`;
  select.value = formatFilter;
  select.classList.toggle('hidden', formats.length < 2);
}

function renderDecks() {
  const decksList = document.getElementById('decks-list');

  renderFormatFilter();
  renderBracketFilter();
  const shown = filterDecks(decks, { kind: kindFilter, format: formatFilter, query: deckQuery, sort: deckSort, formatLabel, bracket: bracketFilter });
  document.getElementById('decks-filter')?.classList.toggle('hidden', !decks.some((d) => isCubeFormat(d.format)) && kindFilter === 'all');

  if (shown.length === 0 && decks.length && (formatFilter || bracketFilter || deckQuery.trim())) {
    decksList.innerHTML = `
      <div class="grid-message">
        <i class="ph ph-magnifying-glass"></i>
        <h3>No matches</h3>
        <p>Nothing here matches that search or filter.</p>
      </div>
    `;
    return;
  }

  if (shown.length === 0) {
    const cubes = kindFilter === 'cubes';
    decksList.innerHTML = `
      <div class="grid-message">
        <i class="ph ${cubes ? 'ph-cube' : 'ph-cards'}"></i>
        <h3>${cubes ? 'No cubes yet' : 'No decks yet'}</h3>
        <p>${cubes ? 'Start one with New Cube, or import a CubeCobra CSV.' : 'Create one from scratch, or import a list from another site.'}</p>
      </div>
    `;
    return;
  }

  decksList.innerHTML = shown.map(deck => {
    const art = deck.preview_image ? deck.preview_image.replace('/normal/', '/art_crop/') : null;
    const cube = isCubeFormat(deck.format);
    const sideboard = !cube && deck.sideboard_count ? ` + ${deck.sideboard_count} side` : '';
    let target = null;
    try {
      target = cube ? JSON.parse(deck.settings || '{}').targetSize : null;
    } catch {
      target = null;
    }

    return `
      <article class="deck-card" data-deck-id="${deck.id}">
        <a class="deck-card-link" href="/decks/${deck.id}">
          <div class="deck-card-art">
            ${art ? `<img src="${art}" alt="" loading="lazy" decoding="async" onerror="this.remove()">` : '<i class="ph ph-cards"></i>'}
          </div>
          <div class="deck-card-body">
            <h3>${escapeHtml(deck.name)}</h3>
            <div class="deck-card-stats">
              ${deck.format ? `<span class="deck-format">${cube ? '<i class="ph ph-cube"></i> ' : ''}${escapeHtml(formatLabel(deck.format))}</span>` : ''}
              ${bracketTag(deck.bracket)}
              <span>${deck.mainboard_count || 0}${target ? ` / ${target}` : ''} cards${sideboard}</span>
              ${cube ? '' : healthBadge(deck.id)}
              ${phaseTag(deck.id)}
              ${readyBadge(deck)}
              ${deck.total_price > 0 ? `<span class="deck-card-value" title="Estimated value">$${Number(deck.total_price).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>` : ''}
            </div>
          </div>
        </a>
        ${cube ? '' : `<a class="deck-card-play" href="/table?deck=${deck.id}" data-nav-link title="Play: open the life counter with this deck" aria-label="Play ${escapeHtml(deck.name)}"><i class="ph-fill ph-play"></i></a>`}
        <button class="icon-btn btn-delete" data-deck-id="${deck.id}" title="Delete ${cube ? 'cube' : 'deck'}" aria-label="Delete ${escapeHtml(deck.name)}">
          <i class="ph ph-trash"></i>
        </button>
      </article>
    `;
  }).join('');

  decksList.querySelectorAll('.btn-delete').forEach(btn => {
    btn.addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: 'Delete deck?',
        message: 'This permanently deletes the deck and its contents.',
        confirmText: 'Delete',
        danger: true,
      });
      if (ok) {
        try {
          await api.deleteDeck(btn.dataset.deckId);
          await loadDecks();
          showToast('Deck deleted', 'success');
        } catch (error) {
          showToast('Failed to delete deck: ' + error.message, 'error');
        }
      }
    });
  });

  decksList.querySelectorAll('.deck-card-link').forEach(link => {
    link.addEventListener('click', (e) => {
      // Let the browser handle open-in-new-tab and friends.
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
      e.preventDefault();
      openDeckBuilder(link.closest('.deck-card').dataset.deckId);
    });
  });
}

function openDeckBuilder(deckId) {
  window.dispatchEvent(new CustomEvent('navigate', { detail: { path: `/decks/${deckId}` } }));
}

let importPreconPicker = null;
let importModalMode = 'list';
let importPreconOwnership = 'default';
let preconRequestSeq = 0;

const OWNERSHIP_HINTS = {
  default: 'Claims free copies already in your inventory; missing cards stay unowned.',
  owned: 'Adds all cards from this precon to your inventory and assigns them to this deck.',
  proxy: 'Marks all cards in this deck as proxies without adding them to your inventory.',
};

function setImportPreconOwnership(mode) {
  importPreconOwnership = OWNERSHIP_HINTS[mode] ? mode : 'default';
  document.querySelectorAll('#import-precon-ownership [data-ownership]').forEach((btn) => {
    const active = btn.dataset.ownership === importPreconOwnership;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-checked', active);
  });
  const hint = document.getElementById('import-precon-ownership-hint');
  if (hint) hint.textContent = OWNERSHIP_HINTS[importPreconOwnership];
}

function setImportModalMode(mode) {
  importModalMode = mode;
  const modeWrap = document.getElementById('import-modal-mode');
  const preconSection = document.getElementById('import-precon-section');
  const listHint = document.getElementById('import-deck-list-hint');
  modeWrap?.querySelectorAll('[data-import-mode]').forEach((btn) => {
    const active = btn.dataset.importMode === mode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', active);
  });
  preconSection?.classList.toggle('hidden', mode !== 'precon');
  if (listHint) {
    listHint.textContent = mode === 'precon'
      ? 'Select a Commander Precon above to load its decklist here. You can still edit the name or cards before importing.'
      : 'Supports Moxfield, Arena, MTGO, plain text, and CSV (including CubeCobra cube exports, with tags and color categories)';
  }
  if (mode === 'precon') {
    importPreconPicker?.ensureLoaded();
  }
}

function renderPreconStatus(el, html, kind = '') {
  if (!el) return;
  if (!html) {
    el.innerHTML = '';
    el.className = 'precon-status hidden';
    return;
  }
  el.innerHTML = html;
  el.className = `precon-status${kind ? ` is-${kind}` : ''}`;
}

function showImportModal() {
  const modal = document.getElementById('import-deck-modal');
  const statusEl = document.getElementById('import-precon-status');
  const submitBtn = document.getElementById('import-deck-submit');
  modal.classList.remove('hidden');

  if (!importPreconPicker) {
    const pickerHost = document.getElementById('import-precon-picker');
    if (pickerHost) {
      importPreconPicker = mountPreconPicker(pickerHost, {
        async onSelect(precon) {
          const reqId = ++preconRequestSeq;
          importPreconPicker.setLoading(precon.file);
          if (submitBtn) submitBtn.disabled = true;
          renderPreconStatus(statusEl, `<i class="ph ph-spinner"></i> Loading <strong>${escapeHtml(precon.name)}</strong>…`);
          try {
            const deck = await api.resolveCommanderPrecon(precon.file);
            if (reqId !== preconRequestSeq) return;
            document.getElementById('import-deck-name').value = deck.name || precon.name;
            document.getElementById('import-deck-format').value = deck.format || 'commander';
            document.getElementById('import-deck-list').value = deck.deckList || '';
            const countParts = [
              deck.counts?.commander ? `${deck.counts.commander} Commander` : '',
              deck.counts?.mainboard ? `${deck.counts.mainboard} Main` : '',
              deck.counts?.sideboard ? `${deck.counts.sideboard} Sideboard` : '',
            ].filter(Boolean).join(', ');
            const missingNote = deck.missing?.length
              ? ` <span class="precon-status-warn">· ${deck.missing.length} card${deck.missing.length === 1 ? '' : 's'} not in local database</span>`
              : '';
            renderPreconStatus(
              statusEl,
              `<i class="ph ph-check-circle"></i> Loaded <strong>${escapeHtml(deck.name)}</strong>${countParts ? ` (${escapeHtml(countParts)})` : ''}${missingNote}`,
              'ready',
            );
          } catch (error) {
            if (reqId !== preconRequestSeq) return;
            renderPreconStatus(statusEl, `<i class="ph ph-warning"></i> ${escapeHtml(error.message)}`, 'error');
            showToast('Failed to load precon: ' + error.message, 'error');
          } finally {
            if (reqId === preconRequestSeq) {
              importPreconPicker.setLoading(null);
              if (submitBtn) submitBtn.disabled = false;
            }
          }
        },
      });
    }

    document.querySelectorAll('#import-modal-mode [data-import-mode]').forEach((btn) => {
      btn.addEventListener('click', () => setImportModalMode(btn.dataset.importMode));
    });
    document.querySelectorAll('#import-precon-ownership [data-ownership]').forEach((btn) => {
      btn.addEventListener('click', () => setImportPreconOwnership(btn.dataset.ownership));
    });
  }

  // Clear form & reset mode
  preconRequestSeq++;
  importPreconPicker?.resetSelection();
  renderPreconStatus(statusEl, '');
  if (submitBtn) submitBtn.disabled = false;
  setImportModalMode('list');
  setImportPreconOwnership('default');
  document.getElementById('import-deck-name').value = '';
  document.getElementById('import-deck-format').value = '';
  document.getElementById('import-deck-list').value = '';

  // Handle close
  document.getElementById('import-modal-close').onclick = () => {
    modal.classList.add('hidden');
  };

  document.getElementById('cancel-import').onclick = () => {
    modal.classList.add('hidden');
  };

  // Handle form submission
  const form = document.getElementById('import-deck-form');
  form.onsubmit = async (e) => {
    e.preventDefault();

    const name = document.getElementById('import-deck-name').value;
    let format = document.getElementById('import-deck-format').value;
    const deckList = document.getElementById('import-deck-list').value;
    // A CubeCobra export is a cube even if no format was picked
    if (!format && /color category/i.test(deckList.split('\n')[0] || '')) format = 'cube';

    try {
      showLoading();
      modal.classList.add('hidden');

      const ownershipMode = importModalMode === 'precon' ? importPreconOwnership : 'default';
      const result = await api.importDeck(name, format, deckList, { ownershipMode });

      hideLoading();
      const extra = result.addedToInventory
        ? ` (${result.addedToInventory} added to inventory)`
        : result.proxied
          ? ` (${result.proxied} marked as proxies)`
          : '';
      showToast(`Successfully imported ${result.imported} cards${extra}!`, 'success', 3500);

      if (result.deck?.id) {
        openDeckBuilder(result.deck.id);
      } else {
        await loadDecks();
      }
    } catch (error) {
      hideLoading();
      modal.classList.remove('hidden');
      showToast('Failed to import deck: ' + error.message, 'error');
    }
  };
}
