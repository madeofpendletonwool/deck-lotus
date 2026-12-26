/**
 * New Deck: one dialog for every way to start a deck. Empty, from a pasted list, file or link, or
 * from an official Commander precon. The list part also adds cards in bulk to a deck that's
 * already open (openAddList).
 */
import api from '../services/api.js';
import { showToast } from '../utils/ui.js';
import { formatOptionsHtml } from '../utils/formatUi.js';
import { isCubeFormat, DEFAULT_CUBE_SETTINGS } from '../../../shared/formats.js';
import { mountPreconPicker } from './preconPicker.js';

const TABS = [['empty', 'Empty deck'], ['list', 'List or link'], ['precon', 'Commander precon']];
const BOARDS = [['commander', 'Commander'], ['mainboard', 'Main'], ['sideboard', 'Sideboard'], ['maybeboard', 'Maybeboard']];
const SITES = { archidekt: 'Archidekt', moxfield: 'Moxfield', mtggoldfish: 'MTGGoldfish', tappedout: 'TappedOut' };
const OWNERSHIP = [
  ['default', 'From my collection', 'Uses copies you own that no other deck has. The rest stay missing.'],
  ['owned', 'I own these', 'Adds every card to your collection and puts it in this deck.'],
  ['proxy', 'Proxies', 'Marks every card as a proxy. Your collection stays as it is.'],
];
const LIST_HINT = 'A list from Moxfield, Arena, MTGO, plain text or a CSV (CubeCobra too), or a link to a public deck on Archidekt, Moxfield, MTGGoldfish or TappedOut.';

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text ?? '';
  return div.innerHTML.replace(/"/g, '&quot;');
}

const cards = (n) => `${n} ${n === 1 ? 'card' : 'cards'}`;

const ownershipHtml = `
  <div class="form-group">
    <span class="nd-label" id="nd-own-label">Cards</span>
    <div class="seg nd-own" role="radiogroup" aria-labelledby="nd-own-label">
      ${OWNERSHIP.map(([id, label], i) => `<button type="button" class="seg-btn${i ? '' : ' active'}" role="radio" aria-checked="${!i}" data-own="${id}">${label}</button>`).join('')}
    </div>
    <p class="nd-hint" data-own-hint>${OWNERSHIP[0][2]}</p>
  </div>`;

const sourceHtml = `
  <div class="form-group">
    <div class="nd-source-head">
      <label for="nd-source">Deck list or link</label>
      <button type="button" class="btn btn-ghost btn-sm" data-act="file"><i class="ph ph-file-text"></i> Choose file</button>
      <input type="file" id="nd-file" accept=".txt,.csv,.dec,text/plain,text/csv" hidden>
    </div>
    <p class="nd-hint">${LIST_HINT}</p>
    <textarea id="nd-source" class="mono" rows="9" spellcheck="false" placeholder="1 Sol Ring (CMR) 472&#10;4 Counterspell [DMR]&#10;1 Lightning Bolt *F*&#10;&#10;Sideboard&#10;2 Blood Moon"></textarea>
  </div>`;

/** A dialog with a body and buttons. A click outside only closes it while there's nothing to lose. */
function openDialog(title, body, { submit, hasText }) {
  const overlay = document.createElement('div');
  overlay.className = 'modal';
  overlay.dataset.persist = ''; // ui.js would close it on any outside click
  overlay.innerHTML = `
    <form class="modal-content nd-dialog" role="dialog" aria-modal="true" aria-labelledby="nd-title" novalidate>
      <button type="button" class="modal-close" data-act="close" aria-label="Close">&times;</button>
      <h2 id="nd-title">${title}</h2>
      ${body}
      <p class="nd-error hidden" role="alert"></p>
      <div class="nd-actions">
        <button type="button" class="btn btn-ghost hidden" data-act="preview">Check the list</button>
        <span class="spacer"></span>
        <button type="button" class="btn btn-secondary" data-act="close">Cancel</button>
        <button type="submit" class="btn btn-primary" data-act="submit">${submit}</button>
      </div>
    </form>`;
  document.body.appendChild(overlay);
  const close = () => {
    overlay.remove();
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay && !hasText()) close(); });
  overlay.addEventListener('click', (e) => { if (e.target.closest('[data-act="close"]')) close(); });
  const error = overlay.querySelector('.nd-error');
  return {
    overlay,
    close,
    $: (sel) => overlay.querySelector(sel),
    fail(message) {
      error.textContent = message || '';
      error.classList.toggle('hidden', !message);
    },
    busy(on) {
      overlay.querySelectorAll('.nd-actions [data-act="submit"], .nd-actions [data-act="preview"]').forEach((b) => { b.disabled = on; });
    },
  };
}

/** Wire the ownership choice; returns a function giving the picked mode. */
function setupOwnership(root) {
  let mode = 'default';
  root.querySelectorAll('[data-own]').forEach((btn) => btn.addEventListener('click', () => {
    mode = btn.dataset.own;
    root.querySelectorAll('[data-own]').forEach((b) => {
      b.classList.toggle('active', b === btn);
      b.setAttribute('aria-checked', b === btn);
    });
    root.querySelector('[data-own-hint]').textContent = OWNERSHIP.find(([id]) => id === mode)[2];
  }));
  return () => mode;
}

/** Wire the list box: files by picker or drop, and a check that shows what the list reads as. */
function setupSource(dialog, onResolved = () => {}) {
  const box = dialog.$('#nd-source');
  const out = dialog.$('.nd-preview');
  const file = dialog.$('#nd-file');
  const load = async (f) => {
    if (!f) return;
    if (f.size > 500_000) {
      dialog.fail('That file is too big to be a deck list');
      return;
    }
    box.value = await f.text();
    const name = dialog.$('#nd-name');
    if (name && !name.value) name.value = f.name.replace(/\.[^.]+$/, '');
    out.innerHTML = '';
    dialog.fail('');
  };
  dialog.$('[data-act="file"]').addEventListener('click', () => file.click());
  file.addEventListener('change', () => { load(file.files[0]); file.value = ''; });
  box.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
  box.addEventListener('drop', (e) => {
    if (!e.dataTransfer.files.length) return;
    e.preventDefault();
    load(e.dataTransfer.files[0]);
  });
  box.addEventListener('input', () => { out.innerHTML = ''; dialog.fail(''); });
  dialog.$('[data-act="preview"]').addEventListener('click', async () => {
    const source = box.value.trim();
    if (!source) {
      dialog.fail('Paste a list or a link first');
      return;
    }
    dialog.busy(true);
    dialog.fail('');
    try {
      const deck = await api.resolveDeckSource(source);
      if (box.value.trim() !== source) return;
      renderPreview(out, deck);
      onResolved(deck);
    } catch (error) {
      dialog.fail(error.message);
    } finally {
      dialog.busy(false);
    }
  });
}

function missingHtml(names, total = names.length) {
  if (!total) return '';
  return `<p class="nc-notice"><i class="ph ph-warning"></i> ${cards(total)} not found here, left out: ${escapeHtml(names.slice(0, 15).join(', '))}${total > 15 ? '…' : ''}</p>`;
}

function renderPreview(out, deck) {
  const list = BOARDS.map(([id, label]) => {
    const rows = deck.cards.filter((c) => (c.isCommander ? 'commander' : c.boardType) === id);
    if (!rows.length) return '';
    return `<div class="imp-deck-board"><h4>${label} ${rows.reduce((n, c) => n + c.quantity, 0)}</h4>
      <ul>${rows.map((c) => `<li${deck.missing.includes(c.name) ? ' class="imp-missing"' : ''}>${c.quantity} ${escapeHtml(c.name)}${c.setCode ? ` <span class="imp-muted">${escapeHtml(c.setCode)}</span>` : ''}</li>`).join('')}</ul></div>`;
  }).join('');
  const from = SITES[deck.source];
  out.innerHTML = `
    ${from ? `<p class="nd-hint">${deck.name ? `<strong>${escapeHtml(deck.name)}</strong> from ` : 'From '}${from}</p>` : ''}
    ${(deck.warnings || []).map((w) => `<p class="nc-notice">${escapeHtml(w)}</p>`).join('')}
    ${missingHtml(deck.missing)}
    <div class="imp-deck-list">${list}</div>`;
}

/** Say how it went. Cards that weren't found get a list to read, not a toast that disappears. */
function finish(dialog, result, verb, go) {
  const details = [
    result.addedToInventory ? `${result.addedToInventory} added to your collection` : '',
    result.proxied ? `${result.proxied} marked as proxies` : '',
  ].filter(Boolean);
  const done = `${verb} ${cards(result.imported)}${details.length ? `, ${details.join(', ')}` : ''}`;
  if (!result.notFound) {
    dialog.close();
    showToast(done, 'success', 3500);
    go();
    return;
  }
  const form = dialog.$('form');
  form.innerHTML = `
    <h2>${done}</h2>
    <p>${result.notFound === 1 ? '1 line wasn\'t' : `${result.notFound} lines weren't`} found on this server:</p>
    <ul class="nd-missing">${result.missing.map((n) => `<li>${escapeHtml(n)}</li>`).join('')}${result.notFound > result.missing.length ? `<li>and ${result.notFound - result.missing.length} more</li>` : ''}</ul>
    <div class="nd-actions"><span class="spacer"></span><button type="button" class="btn btn-primary" data-act="close">Open the deck</button></div>`;
  form.querySelector('[data-act="close"]').focus();
  go();
}

const openDeck = (id) => window.dispatchEvent(new CustomEvent('navigate', { detail: { path: `/decks/${id}` } }));

/** The New Deck dialog, on one of its tabs: 'empty', 'list' or 'precon'. */
export function openNewDeck(startTab = 'empty') {
  let tab = startTab;
  let precon = null; // the picked precon's file
  let formatPicked = false;
  let preconRequest = 0;

  const dialog = openDialog('New deck', `
    <div class="seg nd-tabs" role="tablist" aria-label="Start from">
      ${TABS.map(([id, label]) => `<button type="button" class="seg-btn" role="tab" data-tab="${id}">${label}</button>`).join('')}
    </div>
    <div data-for="precon"><div class="nd-picker"></div></div>
    <div class="nd-row">
      <div class="form-group"><label for="nd-name">Name</label><input type="text" id="nd-name" maxlength="200" autocomplete="off"></div>
      <div class="form-group"><label for="nd-format">Format</label><select id="nd-format">${formatOptionsHtml({ noneLabel: 'No format' })}</select></div>
    </div>
    <div data-for="list">${sourceHtml}</div>
    <div data-for="list precon">
      ${ownershipHtml}
      <label class="checkbox-row"><input type="checkbox" id="nd-exact"> Only count the exact printing and finish as owned</label>
      <div class="nd-preview" aria-live="polite"></div>
    </div>`, { submit: 'Create deck', hasText: () => !!dialog.$('#nd-source')?.value.trim() });

  const { $, overlay } = dialog;
  const name = $('#nd-name');
  const format = $('#nd-format');
  const preview = $('.nd-preview');
  const ownership = setupOwnership(overlay);
  format.addEventListener('change', () => { formatPicked = true; });

  /** Fill in what the source says, without touching what the user typed or picked. */
  const suggest = (deck) => {
    if (!name.value.trim() || name.dataset.auto === name.value) {
      name.value = deck.name || '';
      name.dataset.auto = name.value;
    }
    if (!formatPicked) format.value = deck.format || '';
  };
  setupSource(dialog, suggest);

  const picker = mountPreconPicker($('.nd-picker'), {
    async onSelect(p) {
      const request = ++preconRequest;
      precon = p.file;
      dialog.fail('');
      suggest({ name: p.name, format: 'commander' });
      picker.setLoading(p.file);
      preview.innerHTML = '';
      try {
        const deck = await api.resolveCommanderPrecon(p.file);
        if (request === preconRequest && tab === 'precon') renderPreview(preview, deck);
      } catch (error) {
        if (request === preconRequest) dialog.fail(error.message);
      } finally {
        if (request === preconRequest) picker.setLoading(null);
      }
    },
  });

  const show = (next) => {
    tab = next;
    overlay.querySelectorAll('[data-tab]').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === tab);
      b.setAttribute('aria-selected', b.dataset.tab === tab);
    });
    overlay.querySelectorAll('[data-for]').forEach((el) => el.classList.toggle('hidden', !el.dataset.for.split(' ').includes(tab)));
    $('[data-act="preview"]').classList.toggle('hidden', tab !== 'list');
    name.placeholder = tab === 'empty' ? '' : 'Taken from the deck if left empty';
    preview.innerHTML = '';
    dialog.fail('');
    if (tab === 'precon') picker.ensureLoaded();
    (tab === 'list' ? $('#nd-source') : tab === 'precon' ? $('.precon-search-input') : name).focus();
  };
  overlay.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => show(b.dataset.tab)));
  show(tab);

  $('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const typed = name.value.trim();
    const source = $('#nd-source').value.trim();
    if (tab === 'empty' && !typed) {
      name.focus();
      return dialog.fail('Give the deck a name');
    }
    if (tab === 'list' && !source) return dialog.fail('Paste a list or a link first');
    if (tab === 'precon' && !precon) return dialog.fail('Pick a precon first');
    dialog.fail('');
    dialog.busy(true);
    try {
      if (tab === 'empty') {
        const { deck } = await api.createDeck(typed, format.value, '', isCubeFormat(format.value) ? { ...DEFAULT_CUBE_SETTINGS } : undefined);
        dialog.close();
        return openDeck(deck.id); // Empty, so go straight to adding cards
      }
      const options = {
        name: typed || undefined,
        // No format picked: the server uses the one the source has
        format: format.value || (formatPicked ? '' : undefined),
        ownershipMode: ownership(),
        exactPrintings: $('#nd-exact').checked,
      };
      const result = tab === 'list' ? await api.importDeckSource(source, options) : await api.importCommanderPrecon(precon, options);
      return finish(dialog, result, 'Imported', () => openDeck(result.deck.id));
    } catch (error) {
      dialog.busy(false);
      return dialog.fail(error.message);
    }
  });
}

/** Add a pasted list, file or linked deck to a deck that's open. onDone runs once cards are in. */
export function openAddList(deck, onDone) {
  const dialog = openDialog(`Add cards to ${escapeHtml(deck.name)}`, `
    ${sourceHtml}
    <div class="form-group"><label for="nd-board">Put them in</label>
      <select id="nd-board"><option value="">The boards the list says</option><option value="mainboard">Main</option><option value="sideboard">Sideboard</option><option value="maybeboard">Maybeboard</option></select></div>
    ${ownershipHtml}
    <div class="nd-preview" aria-live="polite"></div>`, { submit: 'Add cards', hasText: () => !!dialog.$('#nd-source')?.value.trim() });
  const { $, overlay } = dialog;
  const ownership = setupOwnership(overlay);
  setupSource(dialog);
  $('[data-act="preview"]').classList.remove('hidden');
  $('#nd-source').focus();

  $('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const source = $('#nd-source').value.trim();
    if (!source) return dialog.fail('Paste a list or a link first');
    dialog.fail('');
    dialog.busy(true);
    try {
      const result = await api.importIntoDeck(deck.id, source, { boardType: $('#nd-board').value || undefined, ownershipMode: ownership() });
      return finish(dialog, result, 'Added', onDone);
    } catch (error) {
      dialog.busy(false);
      return dialog.fail(error.message);
    }
  });
}
