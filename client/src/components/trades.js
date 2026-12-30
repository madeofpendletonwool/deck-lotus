/**
 * The trade evaluator: "I give" and "I get", each with a running total per provider and finish,
 * the value difference, and warnings about your decks. Cards come from search, a pasted list, or
 * (give side) your own copies. Trades are saved as proposed; completing one updates the inventory.
 */
import { currentSource } from '../utils/priceSource.js';
import { CURRENCY_SYMBOLS, priceSource } from '../../../shared/priceSources.js';
import api from '../services/api.js';
import exchangeApi from '../services/exchangeApi.js';
import { showToast, confirmDialog } from '../utils/ui.js';
import { PROVIDER_LABELS, USD_PROVIDERS, priceForFinish } from '../../../shared/exchange.js';
import { esc, formDialog } from './lendDialog.js';
import { plural, thumb, finishBadge } from './exchange.js';
import { showCardDetail } from './cardDetail.js';

const PROVIDERS = [...USD_PROVIDERS, 'cardmarket'];
/** An amount in the currency of the store it's measured in, which each trade picks for itself. */
const moneyAt = (provider, n) => `${CURRENCY_SYMBOLS[priceSource(provider).currency]}${Number(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The trade being edited: { id, name, counterparty, provider, status, notes, items: [{ side, printingId, finish, quantity }] } */
let draft = null;
let evaluated = null;
let saved = [];
let dirty = false;

const blank = () => ({ id: null, name: '', counterparty: '', provider: currentSource().providers[0], status: 'proposed', notes: '', items: [] });

export async function renderTrades(body) {
  ({ trades: saved } = await exchangeApi.trades());
  if (!draft) draft = blank();
  body.innerHTML = `
    <div class="ex-trades">
      <aside class="ex-trade-list">
        <button type="button" class="btn btn-primary btn-sm" data-act="new"><i class="ph ph-plus"></i> New trade</button>
        <ul>${saved.map((t) => `
          <li><button type="button" class="ex-trade-item ${draft.id === t.id ? 'active' : ''}" data-open="${t.id}">
            <span class="ex-trade-item-name">${esc(t.name || (t.counterparty ? `With ${t.counterparty}` : `Trade ${t.id}`))}</span>
            <span class="ex-chip ${t.status === 'done' ? 'ex-chip-success' : t.status === 'cancelled' ? 'ex-chip-muted' : ''}">${t.status}</span>
            <span class="muted">${t.giveCards} out · ${t.getCards} in · <span class="${t.difference >= 0 ? 'ex-pos' : 'ex-neg'}">${t.difference >= 0 ? '+' : '−'}${moneyAt(t.provider, Math.abs(t.difference))}</span></span>
          </button></li>`).join('') || '<li class="muted ex-empty">No saved trades yet.</li>'}</ul>
      </aside>
      <section class="ex-trade-editor" aria-live="polite"></section>
    </div>`;
  body.querySelector('.ex-trade-list').addEventListener('click', async (e) => {
    if (e.target.closest('[data-act="new"]')) {
      if (dirty && !(await confirmDialog({ title: 'Discard changes?', message: 'This trade has unsaved changes.', confirmText: 'Discard', danger: true }))) return;
      draft = blank();
      evaluated = null;
      dirty = false;
      return renderTrades(body);
    }
    const open = e.target.closest('[data-open]');
    if (open) {
      if (dirty && !(await confirmDialog({ title: 'Discard changes?', message: 'This trade has unsaved changes.', confirmText: 'Discard', danger: true }))) return;
      await loadTrade(Number(open.dataset.open));
      renderTrades(body);
    }
  });
  await evaluate();
  renderEditor(body);
}

async function loadTrade(id) {
  const t = await exchangeApi.trade(id);
  draft = {
    id: t.id, name: t.name || '', counterparty: t.counterparty || '', provider: t.provider, status: t.status, notes: t.notes || '',
    items: t.items.map((i) => ({ side: i.side, printingId: i.printing_id, finish: i.finish, quantity: i.quantity })),
    missing: t.missing,
  };
  evaluated = t;
  dirty = false;
}

async function evaluate() {
  if (!draft.items.length) {
    evaluated = null;
    return;
  }
  evaluated = await exchangeApi.evaluate(draft.items, draft.provider);
}

function totalsTable(side) {
  if (!evaluated) return '';
  const t = evaluated.totals[side];
  return `<table class="ex-totals">${PROVIDERS.map((p) => {
    const v = t.byProvider[p];
    if (!v) return '';
    return `<tr class="${p === draft.provider ? 'is-current' : ''}"><th>${PROVIDER_LABELS[p]}</th><td class="num">${moneyAt(p, v.total)}</td><td class="muted">${v.unpriced ? `${v.unpriced} unpriced` : ''}${v.estimated ? ` ${v.estimated} est.` : ''}</td></tr>`;
  }).join('')}</table>`;
}

function itemRow(item, index) {
  const price = priceForFinish(item.prices?.[draft.provider], item.finish);
  const locked = draft.status === 'done';
  return `
    <li class="ex-trade-row" data-index="${index}">
      ${thumb(item.image_url, item.name)}
      <div class="ex-trade-row-main">
        <div><button type="button" class="link-btn ex-loan-name" data-card="${item.card_id}">${esc(item.name)}</button>${finishBadge(item.finish)}</div>
        <div class="ex-trade-row-controls">
          <select data-field="printing" data-card-id="${item.card_id}" aria-label="Printing" ${locked ? 'disabled' : ''}><option value="${item.printing_id}">${esc(item.set_code)} #${esc(item.collector_number || '?')}</option></select>
          <select data-field="finish" aria-label="Finish" ${locked ? 'disabled' : ''}>${['nonfoil', 'foil', 'etched'].map((f) => `<option value="${f}" ${item.finish === f ? 'selected' : ''}>${f === 'nonfoil' ? 'Nonfoil' : f === 'foil' ? 'Foil' : 'Etched'}</option>`).join('')}</select>
          <input type="number" min="1" max="999" class="input-narrow" data-field="quantity" value="${item.quantity}" aria-label="Copies" ${locked ? 'disabled' : ''}>
          <span class="ex-trade-price" title="${PROVIDER_LABELS[draft.provider]}${price.estimated ? ' (estimated from another finish)' : ''}">${price.price != null ? `${moneyAt(draft.provider, price.price * item.quantity)}${price.estimated ? '*' : ''}` : '<span class="muted">no price</span>'}</span>
          ${locked ? '' : `<button type="button" class="btn-icon" data-act="remove" title="Remove" aria-label="Remove"><i class="ph ph-x"></i></button>`}
        </div>
        ${item.warnings?.length ? `<ul class="ex-warnings ${item.side === 'get' && item.good ? 'is-good' : ''}">${item.warnings.map((w) => `<li><i class="ph ${item.side === 'get' ? 'ph-check-circle' : 'ph-warning'}"></i> ${esc(w)}</li>`).join('')}</ul>` : ''}
      </div>
    </li>`;
}

function sideHtml(side) {
  const items = (evaluated?.items || []).map((i, n) => [i, n]).filter(([i]) => i.side === side);
  const locked = draft.status === 'done';
  return `
    <section class="ex-side ex-side-${side}" data-side="${side}">
      <h3>${side === 'give' ? '<i class="ph ph-arrow-up-right"></i> I give' : '<i class="ph ph-arrow-down-left"></i> I get'} <span class="muted">${plural(items.reduce((n, [i]) => n + i.quantity, 0), 'card')}</span></h3>
      ${locked ? '' : `
        <div class="ex-add">
          <input type="search" class="ex-add-input" placeholder="${side === 'give' ? 'Add from your collection' : 'Search cards to add'}" aria-label="Add a card to ${side === 'give' ? 'give' : 'get'}" autocomplete="off">
          <button type="button" class="btn btn-ghost btn-sm" data-act="paste"><i class="ph ph-clipboard-text"></i> Paste</button>
          <div class="ex-add-results" hidden></div>
        </div>`}
      <ul class="ex-trade-rows">${items.map(([i, n]) => itemRow(i, n)).join('') || `<li class="ex-empty muted">${side === 'give' ? 'Nothing given yet.' : 'Nothing received yet.'}</li>`}</ul>
      ${totalsTable(side)}
    </section>`;
}

function renderEditor(body) {
  const el = body.querySelector('.ex-trade-editor');
  const t = evaluated?.totals;
  const diff = t?.difference ?? 0;
  const locked = draft.status === 'done';
  el.innerHTML = `
    <div class="ex-trade-head">
      <input class="ex-trade-name" data-meta="name" value="${esc(draft.name)}" placeholder="Untitled trade" aria-label="Trade name" maxlength="80">
      <input data-meta="counterparty" value="${esc(draft.counterparty)}" placeholder="Trading with" aria-label="Trading with" maxlength="60">
      <select data-meta="provider" aria-label="Value in">${PROVIDERS.map((p) => `<option value="${p}" ${draft.provider === p ? 'selected' : ''}>${PROVIDER_LABELS[p]} prices</option>`).join('')}</select>
      ${draft.id ? `<span class="ex-chip ${draft.status === 'done' ? 'ex-chip-success' : ''}">${draft.status}</span>` : ''}
    </div>
    ${draft.missing?.length ? `<p class="ex-hint">${plural(draft.missing.length, 'card')} in this trade no longer match a printing in the card data: ${draft.missing.map((m) => esc(m.name)).join(', ')}.</p>` : ''}
    <div class="ex-sides">${sideHtml('give')}${sideHtml('get')}</div>
    <div class="ex-trade-foot">
      <div class="ex-diff ${diff > 0 ? 'ex-pos' : diff < 0 ? 'ex-neg' : ''}">
        ${t ? `<span class="ex-diff-num">${diff >= 0 ? '+' : '−'}${moneyAt(draft.provider, Math.abs(diff))}</span>
          <span>${t.percent != null ? `${t.percent >= 0 ? '+' : ''}${t.percent}% · ` : ''}${diff > 0 ? 'you come out ahead' : diff < 0 ? 'you give more than you get' : 'even'} at ${PROVIDER_LABELS[draft.provider]}</span>`
          : '<span class="muted">Add cards to both sides to see the difference.</span>'}
      </div>
      <div class="ex-trade-buttons">
        ${draft.id ? `<button type="button" class="btn btn-ghost btn-sm" data-act="delete"><i class="ph ph-trash"></i> Delete</button>` : ''}
        ${draft.id && draft.status === 'proposed' ? `<button type="button" class="btn btn-ghost btn-sm" data-act="cancel">Cancel trade</button>` : ''}
        ${draft.status === 'cancelled' ? `<button type="button" class="btn btn-ghost btn-sm" data-act="reopen">Reopen</button>` : ''}
        ${!locked ? `<button type="button" class="btn btn-secondary btn-sm" data-act="save" ${draft.items.length ? '' : 'disabled'}><i class="ph ph-floppy-disk"></i> ${draft.id ? (dirty ? 'Save changes' : 'Saved') : 'Save as proposed'}</button>` : ''}
        ${!locked && draft.status !== 'cancelled' ? `<button type="button" class="btn btn-primary btn-sm" data-act="complete" ${draft.items.length ? '' : 'disabled'}><i class="ph ph-handshake"></i> Complete trade</button>` : ''}
      </div>
    </div>`;
  wireEditor(body, el);
}

async function changed(body) {
  dirty = true;
  try {
    await evaluate();
  } catch (err) {
    showToast(err.message, 'error');
  }
  renderEditor(body);
}

function wireEditor(body, el) {
  el.querySelectorAll('[data-meta]').forEach((input) => input.addEventListener('change', () => {
    draft[input.dataset.meta] = input.value;
    if (input.dataset.meta === 'provider') changed(body);
    else {
      dirty = true;
      const save = el.querySelector('[data-act="save"]');
      if (save && draft.id) save.innerHTML = '<i class="ph ph-floppy-disk"></i> Save changes';
    }
  }));

  // Rows: printing, finish, copies, remove
  el.querySelectorAll('.ex-trade-row').forEach((row) => {
    const item = draft.items[Number(row.dataset.index)];
    row.querySelector('[data-field="finish"]')?.addEventListener('change', (e) => { item.finish = e.target.value; changed(body); });
    row.querySelector('[data-field="quantity"]')?.addEventListener('change', (e) => { item.quantity = Math.max(1, Number(e.target.value) || 1); changed(body); });
    row.querySelector('[data-act="remove"]')?.addEventListener('click', () => { draft.items.splice(Number(row.dataset.index), 1); changed(body); });
    const printing = row.querySelector('[data-field="printing"]');
    printing?.addEventListener('focus', () => loadPrintings(printing), { once: true });
    printing?.addEventListener('mousedown', () => loadPrintings(printing), { once: true });
    printing?.addEventListener('change', () => { item.printingId = Number(printing.value); changed(body); });
  });
  el.addEventListener('click', (e) => {
    const card = e.target.closest('[data-card]');
    if (card) showCardDetail(Number(card.dataset.card));
  });

  el.querySelectorAll('.ex-side').forEach((sideEl) => wireAdd(body, sideEl, sideEl.dataset.side));

  const act = async (name, fn) => {
    const b = el.querySelector(`[data-act="${name}"]`);
    b?.addEventListener('click', async () => {
      try {
        await fn();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  };
  const payload = () => ({ name: draft.name, counterparty: draft.counterparty, provider: draft.provider, notes: draft.notes, items: draft.items });
  act('save', async () => {
    const t = draft.id ? await exchangeApi.updateTrade(draft.id, payload()) : await exchangeApi.createTrade(payload());
    await loadTrade(t.id);
    showToast('Trade saved', 'success', 1500);
    renderTrades(body);
  });
  act('complete', async () => {
    const give = draft.items.filter((i) => i.side === 'give').length;
    const get = draft.items.filter((i) => i.side === 'get').length;
    const ok = await confirmDialog({
      title: 'Complete this trade?',
      message: `${plural(give, 'card')} you give leave your collection (decks give them up if they hold them), and ${plural(get, 'card')} you get are added and put into decks that were missing them.`,
      confirmText: 'Complete trade',
    });
    if (!ok) return;
    const t = draft.id ? await exchangeApi.updateTrade(draft.id, payload()) : await exchangeApi.createTrade(payload());
    const result = await exchangeApi.completeTrade(t.id);
    await loadTrade(t.id);
    const filled = result.filled.map((f) => `${f.card} → ${f.deck}`);
    showToast(`Trade done${filled.length ? `. Filled: ${filled.slice(0, 3).join(', ')}${filled.length > 3 ? '…' : ''}` : ''}`, 'success', 5000);
    for (const i of result.trade.items) window.dispatchEvent(new CustomEvent('card-ownership-changed', { detail: { cardId: i.card_id, owned: true } }));
    renderTrades(body);
  });
  act('delete', async () => {
    if (!(await confirmDialog({ title: 'Delete this trade?', message: draft.status === 'done' ? 'Only the record goes; your collection stays as it is.' : 'The saved trade is deleted.', confirmText: 'Delete', danger: true }))) return;
    await exchangeApi.deleteTrade(draft.id);
    draft = blank();
    evaluated = null;
    dirty = false;
    renderTrades(body);
  });
  act('cancel', async () => {
    await exchangeApi.updateTrade(draft.id, { status: 'cancelled' });
    await loadTrade(draft.id);
    renderTrades(body);
  });
  act('reopen', async () => {
    await exchangeApi.updateTrade(draft.id, { status: 'proposed' });
    await loadTrade(draft.id);
    renderTrades(body);
  });
}

async function loadPrintings(select) {
  if (select.dataset.loaded) return;
  select.dataset.loaded = '1';
  try {
    const { printings } = await api.getCardPrintings(select.dataset.cardId);
    const current = select.value;
    const seen = new Set();
    select.innerHTML = printings.filter((p) => {
      const k = `${p.set_code}|${p.collector_number}`;
      if (seen.has(k) && String(p.id) !== current) return false;
      seen.add(k);
      return true;
    }).map((p) => `<option value="${p.id}" ${String(p.id) === current ? 'selected' : ''}>${esc(p.set_code)} #${esc(p.collector_number || '?')} · ${esc(p.set_name || '')}</option>`).join('');
  } catch {
    /* keep the one option */
  }
}

function wireAdd(body, sideEl, side) {
  const input = sideEl.querySelector('.ex-add-input');
  if (!input) return;
  const results = sideEl.querySelector('.ex-add-results');
  let found = [];
  const close = () => { results.hidden = true; };
  input.addEventListener('input', () => {
    clearTimeout(input._t);
    const q = input.value.trim();
    if (q.length < 2) return close();
    input._t = setTimeout(async () => {
      try {
        if (side === 'give') {
          found = (await exchangeApi.owned(q)).printings.filter((p) => p.on_hand > 0)
            .map((p) => ({ printingId: p.printing_id, finish: p.finish, label: `${p.name}`, sub: `${p.set_code} #${p.collector_number || '?'} · ${p.finish} · ${p.on_hand} on hand`, image: p.image_url }));
        } else {
          found = (await api.searchForInventoryAdd(q)).cards.filter((c) => c.cheapest_printing_id)
            .map((c) => ({ printingId: c.cheapest_printing_id, finish: 'nonfoil', label: c.name, sub: c.total_owned ? `you have ${c.total_owned}` : c.type_line || '', image: c.image_url }));
        }
        results.innerHTML = found.length
          ? found.map((f, n) => `<button type="button" class="ex-add-result" data-pick="${n}">${f.image ? `<img src="${esc(f.image.replace('/normal/', '/small/'))}" alt="" loading="lazy">` : ''}<span><strong>${esc(f.label)}</strong><span class="muted">${esc(f.sub)}</span></span></button>`).join('')
          : `<p class="muted ex-empty">${side === 'give' ? 'None of your copies match.' : 'No cards match.'}</p>`;
        results.hidden = false;
      } catch (err) {
        showToast(err.message, 'error');
      }
    }, 200);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') close();
    if (e.key === 'Enter' && found[0]) {
      e.preventDefault();
      results.querySelector('[data-pick="0"]')?.click();
    }
  });
  results.addEventListener('click', (e) => {
    const b = e.target.closest('[data-pick]');
    if (!b) return;
    const f = found[Number(b.dataset.pick)];
    const same = draft.items.find((i) => i.side === side && i.printingId === f.printingId && i.finish === f.finish);
    if (same) same.quantity += 1;
    else draft.items.push({ side, printingId: f.printingId, finish: f.finish, quantity: 1 });
    changed(body).then(() => body.querySelector(`.ex-side-${side} .ex-add-input`)?.focus());
  });
  sideEl.querySelector('[data-act="paste"]').addEventListener('click', async () => {
    const result = await formDialog({
      title: side === 'give' ? 'Paste cards you give' : 'Paste cards you get',
      className: 'modal-md',
      body: `<label class="ex-field ex-field-wide"><span>One card per line: "2 Lightning Bolt", "Sol Ring (CMR) 472 *F*", "Mana Crypt [EMA]"</span>
        <textarea name="text" rows="10" required></textarea></label>`,
      submitText: 'Add',
      onOpen(form) {
        form._onSubmit = (v) => exchangeApi.resolve(v.text, side);
      },
    });
    if (!result) return;
    draft.items.push(...result.items);
    if (result.unresolved.length) showToast(`Not found: ${result.unresolved.slice(0, 5).join(', ')}${result.unresolved.length > 5 ? '…' : ''}`, 'warning', 5000);
    changed(body);
  });
}
