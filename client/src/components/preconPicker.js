/**
 * Reusable Commander Precon picker backed by https://github.com/Westly/CommanderPrecons.
 * Used in both the Import Deck modal (/decks) and the Import page (/import#deck).
 */
import api from '../services/api.js';

let cachedCatalog = null;
let catalogPromise = null;

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text ?? '';
  return div.innerHTML;
}

async function loadCatalog({ refresh = false } = {}) {
  if (!refresh && cachedCatalog) return cachedCatalog;
  if (!catalogPromise || refresh) {
    catalogPromise = api.getCommanderPrecons({ refresh })
      .then((data) => {
        cachedCatalog = data;
        return data;
      })
      .finally(() => {
        catalogPromise = null;
      });
  }
  return catalogPromise;
}

/**
 * Mount a searchable, set-filterable Commander Precon picker inside `container`.
 *
 * @param {HTMLElement} container
 * @param {{ onSelect: (precon: { file: string, name: string, set: string, label: string }) => void }} options
 * @returns {{ ensureLoaded: () => Promise<void>, resetSelection: () => void, setLoading: (file: string|null) => void }}
 */
export function mountPreconPicker(container, { onSelect }) {
  let query = '';
  let selectedSet = '';
  let selectedFile = null;
  let loadingFile = null;
  let catalog = cachedCatalog;
  let loadError = null;
  let isFetching = false;

  container.innerHTML = `
    <div class="precon-picker">
      <div class="precon-toolbar">
        <div class="precon-search">
          <i class="ph ph-magnifying-glass"></i>
          <input type="search" class="form-control precon-search-input" placeholder="Search Commander precons…" autocomplete="off" spellcheck="false" aria-label="Search Commander precons" />
        </div>
        <select class="form-control precon-set-select" aria-label="Filter by Commander set">
          <option value="">All sets</option>
        </select>
      </div>
      <div class="precon-meta">
        <span class="precon-count imp-muted"></span>
        <a class="precon-source imp-muted" href="https://github.com/Westly/CommanderPrecons" target="_blank" rel="noopener">Westly/CommanderPrecons</a>
      </div>
      <div class="precon-list" role="listbox" aria-label="Available Commander precons"></div>
    </div>
  `;

  const searchInput = container.querySelector('.precon-search-input');
  const setSelect = container.querySelector('.precon-set-select');
  const countEl = container.querySelector('.precon-count');
  const listEl = container.querySelector('.precon-list');

  function populateSets() {
    const sets = catalog?.sets || [];
    const current = selectedSet;
    setSelect.innerHTML = `<option value="">All sets (${sets.length})</option>`
      + sets.map((s) => `<option value="${escapeHtml(s)}"${s === current ? ' selected' : ''}>${escapeHtml(s)}</option>`).join('');
    if (current && !sets.includes(current)) {
      selectedSet = '';
      setSelect.value = '';
    }
  }

  function filteredPrecons() {
    const precons = catalog?.precons || [];
    const q = query.trim().toLowerCase();
    return precons.filter((p) => {
      if (selectedSet && p.set !== selectedSet) return false;
      if (!q) return true;
      return p.name.toLowerCase().includes(q) || p.set.toLowerCase().includes(q);
    });
  }

  function renderList() {
    if (isFetching && !catalog) {
      countEl.textContent = 'Loading precons…';
      listEl.innerHTML = '<div class="precon-empty imp-muted"><i class="ph ph-spinner"></i> Loading Commander precons from GitHub…</div>';
      return;
    }
    if (loadError && !catalog) {
      countEl.textContent = '';
      listEl.innerHTML = `
        <div class="precon-empty">
          <p class="nc-notice imp-error">${escapeHtml(loadError)}</p>
          <button type="button" class="btn btn-secondary btn-sm precon-retry-btn">Try again</button>
        </div>`;
      listEl.querySelector('.precon-retry-btn')?.addEventListener('click', () => ensureLoaded({ refresh: true }));
      return;
    }

    const total = catalog?.precons?.length || 0;
    const shown = filteredPrecons();
    countEl.textContent = shown.length === total
      ? `${total} precons`
      : `${shown.length} of ${total} precons`;

    if (!shown.length) {
      listEl.innerHTML = '<div class="precon-empty imp-muted">No Commander precons match that filter.</div>';
      return;
    }

    listEl.innerHTML = shown.map((p) => {
      const active = p.file === selectedFile;
      const busy = p.file === loadingFile;
      return `
        <button type="button" class="precon-item${active ? ' active' : ''}${busy ? ' is-loading' : ''}" data-file="${escapeHtml(p.file)}" role="option" aria-selected="${active}">
          <span class="precon-item-name">${escapeHtml(p.name)}</span>
          <span class="precon-item-set">${escapeHtml(p.set)}</span>
          ${busy ? '<i class="ph ph-spinner precon-item-icon"></i>' : active ? '<i class="ph ph-check precon-item-icon"></i>' : ''}
        </button>`;
    }).join('');
  }

  async function ensureLoaded({ refresh = false } = {}) {
    if (catalog && !refresh) {
      populateSets();
      renderList();
      return;
    }
    isFetching = true;
    loadError = null;
    renderList();
    try {
      catalog = await loadCatalog({ refresh });
      populateSets();
    } catch (err) {
      loadError = err.message || 'Could not load Commander precons.';
    } finally {
      isFetching = false;
      renderList();
    }
  }

  searchInput.addEventListener('input', (e) => {
    query = e.target.value;
    renderList();
  });

  setSelect.addEventListener('change', (e) => {
    selectedSet = e.target.value;
    renderList();
  });

  listEl.addEventListener('click', (e) => {
    const btn = e.target.closest('.precon-item');
    if (!btn || !catalog) return;
    const file = btn.dataset.file;
    const precon = catalog.precons.find((p) => p.file === file);
    if (!precon) return;
    selectedFile = precon.file;
    renderList();
    onSelect(precon);
  });

  if (catalog) {
    populateSets();
    renderList();
  }

  return {
    ensureLoaded,
    resetSelection() {
      selectedFile = null;
      loadingFile = null;
      query = '';
      selectedSet = '';
      searchInput.value = '';
      if (setSelect) setSelect.value = '';
      if (catalog) renderList();
    },
    setLoading(file) {
      loadingFile = file;
      if (catalog) renderList();
    },
  };
}
