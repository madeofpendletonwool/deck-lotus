/**
 * The sell list: "what should I sell?". Spare copies are what you own minus what your decks and
 * cubes hold, minus loans, minus a keep-buffer (keep none, one, a playset, or any number). Sorted
 * by value, filtered by price, staple status and set, exported for TCGplayer or Card Kingdom, and
 * marked as sold (which takes the copies out and records the sale).
 */
import { formatMoneyIn } from '../../../shared/currency.js';
import { currencySymbol, inDollars } from '../utils/priceSource.js';
import exchangeApi from '../services/exchangeApi.js';
import { showToast } from '../utils/ui.js';
import { KEEP_PRESETS, PROVIDER_LABELS } from '../../../shared/exchange.js';
import { SELL_FORMATS, generateSellExport, spareItems, filterSpares } from '../utils/sellExport.js';
import { esc, formDialog } from './lendDialog.js';
import { money, plural, thumb, finishBadge } from './exchange.js';
import { showCardDetail } from './cardDetail.js';

const PREFS_KEY = 'exchange:sell';
const prefs = { minPrice: 0, staple: 'all', set: '', query: '', sort: 'value', ...JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') };
const savePrefs = () => localStorage.setItem(PREFS_KEY, JSON.stringify({ minPrice: prefs.minPrice, staple: prefs.staple, sort: prefs.sort }));

let data = null;
let selected = new Set();
let showSales = false;

function download(text, filename, mime) {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export async function renderSellList(body, { reload = true } = {}) {
  if (reload || !data) {
    data = await exchangeApi.spares();
    selected = new Set([...selected].filter((id) => data.cards.some((c) => c.card_id === id)));
  }
  const cards = filterSpares(data.cards, prefs);
  const copies = cards.reduce((n, c) => n + c.spare, 0);
  const value = cards.reduce((n, c) => n + c.value, 0);
  const sets = [...new Map(data.cards.flatMap((c) => c.copies.map((p) => [p.set_code, p.set_name || p.set_code]))).entries()]
    .sort((a, b) => String(a[1]).localeCompare(String(b[1])));
  const custom = !KEEP_PRESETS.includes(data.keep);

  body.innerHTML = `
    <div class="ex-toolbar ex-sell-toolbar">
      <div class="ex-keep" role="group" aria-label="Keep beyond what decks hold">
        <span class="ex-label">Keep</span>
        <div class="seg">${KEEP_PRESETS.map((k) => `<button type="button" class="seg-btn ${!custom && data.keep === k ? 'active' : ''}" data-keep="${k}" title="${k === 0 ? 'Sell every copy no deck holds' : k === 4 ? 'Keep a playset of every card' : `Keep ${k} of every card`}">${k === 4 ? 'Playset' : k}</button>`).join('')}</div>
        <input type="number" min="0" max="99" class="input-narrow ex-keep-custom ${custom ? 'is-active' : ''}" value="${custom ? data.keep : ''}" placeholder="#" aria-label="Custom number to keep" title="Keep this many of every card">
      </div>
      <input type="search" class="ex-search" placeholder="Search cards" value="${esc(prefs.query)}" aria-label="Search the sell list">
      <label class="ex-inline">Over ${currencySymbol()}<input type="number" min="0" step="0.5" class="input-narrow" data-pref="minPrice" value="${prefs.minPrice || ''}" placeholder="0"></label>
      <select data-pref="staple" aria-label="Format staples">
        <option value="all" ${prefs.staple === 'all' ? 'selected' : ''}>Staples and the rest</option>
        <option value="only" ${prefs.staple === 'only' ? 'selected' : ''}>Only staples</option>
        <option value="hide" ${prefs.staple === 'hide' ? 'selected' : ''}>No staples</option>
      </select>
      <select data-pref="set" aria-label="Set">
        <option value="">Every set</option>
        ${sets.map(([code, name]) => `<option value="${esc(code)}" ${prefs.set === code ? 'selected' : ''}>${esc(name)}</option>`).join('')}
      </select>
      <select data-pref="sort" aria-label="Sort">
        ${[['value', 'Total value'], ['price', 'Price each'], ['spare', 'Most spares'], ['name', 'Name']].map(([v, l]) => `<option value="${v}" ${prefs.sort === v ? 'selected' : ''}>${l}</option>`).join('')}
      </select>
    </div>
    <div class="ex-sell-summary">
      <span><strong>${plural(cards.length, 'card')}</strong> · ${plural(copies, 'spare copy', 'spare copies')} · <strong>${money(value)}</strong></span>
      <span class="muted" title="EDHREC rank ${data.stapleRank} or better">Staple: EDHREC top ${data.stapleRank}</span>
      <div class="ex-sell-actions">
        ${SELL_FORMATS.map((f) => `<button type="button" class="btn btn-ghost btn-sm" data-export="${f.id}" ${cards.length ? '' : 'disabled'}><i class="ph ph-download-simple"></i> ${f.label}</button>`).join('')}
        <button type="button" class="btn btn-primary btn-sm" data-act="sell-selected" ${selected.size ? '' : 'disabled'}><i class="ph ph-check"></i> Mark ${selected.size ? plural(selected.size, 'card') : 'selected'} sold</button>
      </div>
    </div>
    ${cards.length ? `<ul class="ex-sell-list">${cards.map(rowHtml).join('')}</ul>` : `
      <div class="grid-message"><i class="ph ph-check-circle"></i><h3>Nothing to sell${data.cards.length ? ' with these filters' : ''}</h3>
      <p>${data.cards.length ? 'Loosen the filters to see more.' : 'Every copy you own is in a deck, lent out, or inside your keep-buffer.'}</p></div>`}
    <section class="ex-sales">
      <button type="button" class="link-btn" data-act="toggle-sales"><i class="ph ${showSales ? 'ph-caret-down' : 'ph-caret-right'}"></i> Sales you've recorded</button>
      <div class="ex-sales-body">${showSales ? '<div class="ex-loading"><i class="ph ph-circle-notch"></i></div>' : ''}</div>
    </section>`;

  if (showSales) renderSales(body.querySelector('.ex-sales-body'));
  wire(body, cards);
}

function rowHtml(c) {
  const on = selected.has(c.card_id);
  return `
    <li class="ex-sell-row ${on ? 'is-selected' : ''}" data-card-row="${c.card_id}">
      <label class="ex-check"><input type="checkbox" data-select="${c.card_id}" ${on ? 'checked' : ''} aria-label="Select ${esc(c.name)}"></label>
      ${thumb(c.copies[0]?.image_url, c.name)}
      <div class="ex-sell-main">
        <div><button type="button" class="link-btn ex-loan-name" data-card="${c.card_id}">${esc(c.name)}</button>${c.staple ? ' <span class="ex-chip ex-chip-accent" title="EDHREC rank ' + c.edhrec_rank + '">Staple</span>' : ''}</div>
        <div class="ex-sell-copies">${c.copies.map((p) => `<span>${p.spare}× ${esc(p.set_code)} #${esc(p.collector_number || '?')}${finishBadge(p.finish)} <span class="muted">${money(p.price)}</span></span>`).join('')}</div>
        <div class="muted ex-sell-math">own ${c.owned}${c.held ? ` · decks hold ${c.held}` : ''}${c.lent ? ` · ${c.lent} lent` : ''}${data.keep ? ` · keep ${data.keep}` : ''} = ${c.spare} spare</div>
      </div>
      <div class="ex-sell-value">${money(c.value)}</div>
      <button type="button" class="btn btn-ghost btn-sm" data-sell="${c.card_id}">Sold…</button>
    </li>`;
}

function wire(body, cards) {
  const rerender = () => renderSellList(body, { reload: false });
  body.querySelector('.ex-keep .seg').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-keep]');
    if (b) await setKeep(body, Number(b.dataset.keep));
  });
  body.querySelector('.ex-keep-custom').addEventListener('change', (e) => {
    if (e.target.value !== '') setKeep(body, Number(e.target.value));
  });
  body.querySelector('.ex-search').addEventListener('input', (e) => {
    prefs.query = e.target.value;
    clearTimeout(wire.t);
    wire.t = setTimeout(() => {
      rerender().then(() => {
        const input = body.querySelector('.ex-search');
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      });
    }, 200);
  });
  body.querySelectorAll('[data-pref]').forEach((el) => el.addEventListener('change', () => {
    prefs[el.dataset.pref] = el.dataset.pref === 'minPrice' ? Number(el.value) || 0 : el.value;
    savePrefs();
    rerender();
  }));
  body.querySelectorAll('[data-export]').forEach((b) => b.addEventListener('click', () => {
    const f = SELL_FORMATS.find((x) => x.id === b.dataset.export);
    const items = spareItems(selected.size ? cards.filter((c) => selected.has(c.card_id)) : cards);
    download(generateSellExport(f.id, items, { dollars: inDollars() }), `deck-lotus-sell-list-${f.id}-${new Date().toISOString().slice(0, 10)}.${f.ext}`, f.mime);
    showToast(`Exported ${plural(items.reduce((n, i) => n + i.quantity, 0), 'copy', 'copies')}${selected.size ? ' (the selected cards)' : ''}`, 'success');
  }));
  const list = body.querySelector('.ex-sell-list');
  list?.addEventListener('change', (e) => {
    const box = e.target.closest('[data-select]');
    if (!box) return;
    const id = Number(box.dataset.select);
    if (box.checked) selected.add(id);
    else selected.delete(id);
    box.closest('.ex-sell-row').classList.toggle('is-selected', box.checked);
    const btn = body.querySelector('[data-act="sell-selected"]');
    btn.disabled = !selected.size;
    btn.innerHTML = `<i class="ph ph-check"></i> Mark ${selected.size ? plural(selected.size, 'card') : 'selected'} sold`;
  });
  list?.addEventListener('click', (e) => {
    const card = e.target.closest('[data-card]');
    if (card) return showCardDetail(Number(card.dataset.card));
    const sell = e.target.closest('[data-sell]');
    if (sell) markSold(body, cards.filter((c) => c.card_id === Number(sell.dataset.sell)));
  });
  body.querySelector('[data-act="sell-selected"]').addEventListener('click', () => markSold(body, cards.filter((c) => selected.has(c.card_id))));
  body.querySelector('[data-act="toggle-sales"]').addEventListener('click', () => {
    showSales = !showSales;
    rerender();
  });
}

async function setKeep(body, keep) {
  try {
    await exchangeApi.saveSettings({ sellKeep: keep });
    await renderSellList(body);
  } catch (err) {
    showToast(err.message, 'error');
  }
}

/** Ask for sale prices, then take the copies out and record the sale. */
async function markSold(body, cards) {
  const items = spareItems(cards);
  if (!items.length) return;
  const result = await formDialog({
    title: cards.length === 1 ? `Sold ${esc(cards[0].name)}` : `Mark ${plural(cards.length, 'card')} sold`,
    className: 'modal-md',
    body: `
      <p class="ex-hint">The copies leave your collection. Enter what each copy went for (prefilled with the market price) to keep a record for profit and loss; leave a price empty if you don't want to record it.</p>
      <div class="ex-sold-rows">${items.map((i, n) => `
        <div class="ex-sold-row">
          <span class="ex-sold-name">${esc(i.name)} <span class="muted">${esc(i.set_code)} #${esc(i.collector_number || '?')}</span>${finishBadge(i.finish)}</span>
          <label class="ex-inline">Copies <input type="number" class="input-narrow" name="q${n}" min="0" max="${i.quantity}" value="${i.quantity}"></label>
          <label class="ex-inline">${currencySymbol()} each <input type="number" class="input-narrow" name="p${n}" min="0" step="0.01" value="${i.price != null ? Number(i.price).toFixed(2) : ''}"></label>
        </div>`).join('')}</div>
      <label class="ex-field"><span>Sold through</span>
        <select name="channel">${['tcgplayer', 'cardkingdom', 'manapool', 'local', 'other'].map((c) => `<option value="${c}">${PROVIDER_LABELS[c] || (c === 'local' ? 'In person' : 'Other')}</option>`).join('')}</select>
      </label>
      <label class="ex-field ex-field-wide"><span>Notes <em class="muted">optional</em></span><input name="notes" maxlength="500"></label>`,
    submitText: 'Mark sold',
    onOpen(form) {
      form._onSubmit = (v) => {
        const sold = items.map((i, n) => ({ printingUuid: i.printing_uuid, finish: i.finish, quantity: Number(v[`q${n}`]) || 0, unitPrice: v[`p${n}`] === '' ? null : Number(v[`p${n}`]) }))
          .filter((i) => i.quantity > 0);
        if (!sold.length) throw new Error('Nothing to mark sold');
        return exchangeApi.markSold({ items: sold, channel: v.channel, notes: v.notes || null });
      };
    },
  });
  if (!result) return;
  showToast(`Sold ${plural(result.sold, 'copy', 'copies')}${result.total ? ` for ${money(result.total)}` : ''}`, 'success');
  for (const c of cards) selected.delete(c.card_id);
  for (const cardId of result.cardIds) window.dispatchEvent(new CustomEvent('card-ownership-changed', { detail: { cardId, owned: true } }));
  await renderSellList(body);
}

async function renderSales(el) {
  const { sales, totals } = await exchangeApi.sales();
  if (!sales.length) {
    el.innerHTML = '<p class="ex-empty">No sales recorded yet. Use "Sold…" on the list above.</p>';
    return;
  }
  el.innerHTML = `
    <p class="ex-sales-totals">${plural(totals.copies, 'copy', 'copies')} sold · <strong>${money(totals.revenue)}</strong> realized <span class="muted">(market value at the time ${money(totals.market)})</span></p>
    <table class="ex-table">
      <thead><tr><th>Card</th><th class="num">Copies</th><th class="num">Each</th><th class="num">Market</th><th>Through</th><th>Date</th><th></th></tr></thead>
      <tbody>${sales.map((s) => `
        <tr data-sale="${s.id}">
          <td>${esc(s.name)} <span class="muted">${esc(s.set_code || '')}</span>${finishBadge(s.finish)}</td>
          <td class="num">${s.quantity}</td>
          <td class="num">${formatMoneyIn(s.currency, s.unit_price)}</td>
          <td class="num muted">${formatMoneyIn(s.market_currency, s.market_price)}</td>
          <td>${esc(PROVIDER_LABELS[s.channel] || (s.channel === 'local' ? 'In person' : s.channel || ''))}</td>
          <td>${esc(String(s.sold_at).slice(0, 10))}</td>
          <td><button type="button" class="btn-icon" data-del-sale="${s.id}" title="Delete this record (the copies stay sold)" aria-label="Delete"><i class="ph ph-trash"></i></button></td>
        </tr>`).join('')}</tbody>
    </table>`;
  el.querySelector('table').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-del-sale]');
    if (!b) return;
    await exchangeApi.deleteSale(b.dataset.delSale);
    renderSales(el);
  });
}
