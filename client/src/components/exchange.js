/**
 * The Trade page (/exchange/...): trades, loans, the sell list, and matches with other users.
 * Each tab lives in its own module; this file holds the tab bar, the loans list and matches.
 */
import { currencySymbol } from '../utils/priceSource.js';
import exchangeApi from '../services/exchangeApi.js';
import { showToast, confirmDialog } from '../utils/ui.js';
import { loanStatus } from '../../../shared/exchange.js';
import { esc, formDialog } from './lendDialog.js';
import { renderSellList } from './sellList.js';
import { renderTrades } from './trades.js';
import { showCardDetail } from './cardDetail.js';

const TABS = [
  ['trades', 'Trades', 'ph-arrows-left-right'],
  ['loans', 'Loans', 'ph-handshake'],
  ['sell', 'Sell list', 'ph-currency-dollar'],
  ['matches', 'Matches', 'ph-users-three'],
];

export const money = (n) => (n == null ? '—' : `${currencySymbol()}${Number(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const small = (url) => (url ? url.replace('/normal/', '/small/') : '');
export const thumb = (url, name = '') => (url ? `<img class="ex-thumb" src="${esc(small(url))}" alt="${esc(name)}" loading="lazy">` : '<span class="ex-thumb ex-thumb-empty"></span>');
export const finishBadge = (f) => (f && f !== 'nonfoil' ? ` <span class="finish-badge finish-${f}">${f === 'etched' ? 'Etched' : 'Foil'}</span>` : '');
const today = () => new Date().toISOString().slice(0, 10);
const shortDate = (s) => (s ? new Date(`${String(s).slice(0, 10)}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '');

let current = 'trades';

function tabFromUrl() {
  const m = window.location.pathname.match(/^\/exchange\/([a-z]+)/);
  return TABS.some(([id]) => id === m?.[1]) ? m[1] : 'trades';
}

function renderShell() {
  const page = document.getElementById('exchange-page');
  if (!page.dataset.ready) {
    page.dataset.ready = '1';
    page.innerHTML = `
      <div class="page-header ex-header">
        <h2>Trade</h2>
        <nav class="seg ex-tabs" role="tablist" aria-label="Trade sections">
          ${TABS.map(([id, label, icon]) => `<a href="/exchange/${id}" class="seg-btn" data-ex-tab="${id}" role="tab"><i class="ph ${icon}"></i><span>${label}</span></a>`).join('')}
        </nav>
      </div>
      <div id="ex-body" class="ex-body"></div>`;
    page.querySelector('.ex-tabs').addEventListener('click', (e) => {
      const a = e.target.closest('[data-ex-tab]');
      if (!a || e.metaKey || e.ctrlKey) return;
      e.preventDefault();
      window.dispatchEvent(new CustomEvent('navigate', { detail: { path: a.getAttribute('href') } }));
    });
  }
  page.querySelectorAll('[data-ex-tab]').forEach((a) => {
    const on = a.dataset.exTab === current;
    a.classList.toggle('active', on);
    a.setAttribute('aria-selected', String(on));
  });
}

async function show() {
  current = tabFromUrl();
  renderShell();
  document.title = `${TABS.find(([id]) => id === current)[1]} · Deck Lotus`;
  const body = document.getElementById('ex-body');
  body.innerHTML = '<div class="ex-loading"><i class="ph ph-circle-notch"></i></div>';
  try {
    if (current === 'loans') await renderLoans(body);
    else if (current === 'sell') await renderSellList(body);
    else if (current === 'matches') await renderMatches(body);
    else await renderTrades(body);
  } catch (err) {
    body.innerHTML = `<div class="grid-message"><i class="ph ph-warning"></i><h3>Couldn't load this</h3><p>${esc(err.message)}</p></div>`;
  }
}

export function setupExchange() {
  window.addEventListener('page:exchange', show);
  window.addEventListener('loans-changed', () => {
    if (current === 'loans' && !document.getElementById('exchange-page')?.classList.contains('hidden')) show();
  });
}

// ---------------------------------------------------------------------------
// Loans
// ---------------------------------------------------------------------------

let loanFilter = 'active';

/** Loans made together by "Lend this deck" are shown as one group. */
function groupLoans(loans) {
  const groups = [];
  const byKey = new Map();
  for (const l of loans) {
    if (l.deck_id && l.deck_name) {
      const key = `${l.deck_id}|${l.lent_at}|${l.borrower}|${l.returned_at || ''}`;
      if (!byKey.has(key)) {
        const g = { deck: true, key, loans: [], ...l };
        byKey.set(key, g);
        groups.push(g);
      }
      byKey.get(key).loans.push(l);
    } else {
      groups.push({ deck: false, loans: [l], ...l });
    }
  }
  return groups;
}

function statusChip(l) {
  const s = loanStatus(l, today());
  if (s === 'returned') return `<span class="ex-chip ex-chip-muted">Returned ${shortDate(l.returned_at)}</span>`;
  if (s === 'overdue') return `<span class="ex-chip ex-chip-danger"><i class="ph-fill ph-warning"></i> Overdue since ${shortDate(l.due_at)}</span>`;
  return l.due_at ? `<span class="ex-chip">Due ${shortDate(l.due_at)}</span>` : '<span class="ex-chip ex-chip-muted">No due date</span>';
}

function loanRow(g) {
  const s = loanStatus(g, today());
  const copies = g.loans.reduce((n, l) => n + l.quantity, 0);
  const title = g.deck
    ? `<a href="/decks/${g.deck_id}" class="ex-loan-name" data-nav>${esc(g.deck_name)}</a> <span class="muted">deck · ${plural(new Set(g.loans.map((l) => l.card_id)).size, 'card')}, ${plural(copies, 'copy', 'copies')}</span>`
    : `<button type="button" class="link-btn ex-loan-name" data-card="${g.card_id}">${esc(g.name || 'Unknown card')}</button>${finishBadge(g.finish)} <span class="muted">${esc(g.set_code || '')} #${esc(g.collector_number || '?')}${g.quantity > 1 ? ` · ×${g.quantity}` : ''}</span>`;
  const from = !g.deck && g.taken_from?.length ? `<span class="muted">from ${g.taken_from.map((t) => esc(t.name || 'a deck')).join(', ')}</span>` : '';
  return `
    <li class="ex-loan ex-loan-${s}" data-loan="${g.id}" ${g.deck ? `data-deck-loan="${g.deck_id}"` : ''}>
      ${g.deck ? '<span class="ex-thumb ex-thumb-deck"><i class="ph ph-cards"></i></span>' : thumb(g.image_url, g.name)}
      <div class="ex-loan-main">
        <div class="ex-loan-title">${title}</div>
        <div class="ex-loan-meta"><span><i class="ph ph-user"></i> ${esc(g.borrower)}</span><span>Lent ${shortDate(g.lent_at)}</span>${statusChip(g)}${from}</div>
        ${g.notes ? `<div class="ex-loan-notes">${esc(g.notes)}</div>` : ''}
        ${g.deck ? `<details class="ex-loan-cards"><summary>Cards</summary><ul>${g.loans.map((l) => `<li>${l.quantity}× ${esc(l.name)}${finishBadge(l.finish)} <span class="muted">${esc(l.set_code)}</span></li>`).join('')}</ul></details>` : ''}
      </div>
      <div class="ex-loan-actions">
        ${s !== 'returned' ? `<button type="button" class="btn btn-primary btn-sm" data-act="return"><i class="ph ph-arrow-u-down-left"></i> Returned</button>` : ''}
        ${!g.deck ? `<button type="button" class="btn-icon" data-act="edit" title="Edit" aria-label="Edit"><i class="ph ph-pencil-simple"></i></button>` : ''}
        <button type="button" class="btn-icon" data-act="delete" title="Delete this record" aria-label="Delete"><i class="ph ph-trash"></i></button>
      </div>
    </li>`;
}

async function renderLoans(body) {
  const { loans } = await exchangeApi.loans();
  const groups = groupLoans(loans);
  const counts = {
    active: groups.filter((g) => !g.returned_at).length,
    overdue: groups.filter((g) => loanStatus(g, today()) === 'overdue').length,
    returned: groups.filter((g) => g.returned_at).length,
  };
  const shown = groups.filter((g) => (loanFilter === 'active' ? !g.returned_at
    : loanFilter === 'overdue' ? loanStatus(g, today()) === 'overdue'
      : loanFilter === 'returned' ? !!g.returned_at : true));
  const outCopies = loans.filter((l) => !l.returned_at).reduce((n, l) => n + l.quantity, 0);
  body.innerHTML = `
    <div class="ex-toolbar">
      <div class="seg" role="group" aria-label="Show loans">
        ${[['active', 'Out'], ['overdue', 'Overdue'], ['returned', 'Returned'], ['all', 'All']].map(([v, l]) => `<button type="button" class="seg-btn ${loanFilter === v ? 'active' : ''}" data-filter="${v}">${l}${v !== 'all' && counts[v] ? ` <span class="ex-count ${v === 'overdue' ? 'is-danger' : ''}">${counts[v]}</span>` : ''}</button>`).join('')}
      </div>
      <span class="page-header-meta">${outCopies ? `${plural(outCopies, 'copy', 'copies')} out` : 'Nothing lent out'}</span>
    </div>
    ${shown.length ? `<ul class="ex-loans">${shown.map(loanRow).join('')}</ul>` : `
      <div class="grid-message"><i class="ph ph-handshake"></i><h3>${loanFilter === 'returned' ? 'No returned loans yet' : 'Nothing lent out'}</h3>
      <p>Lend a card from its row in the Inventory or its detail window, or a whole deck from the deck's header. Lent copies stay in your collection but leave your decks until they're back.</p></div>`}`;

  body.querySelector('.ex-toolbar .seg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-filter]');
    if (!b) return;
    loanFilter = b.dataset.filter;
    renderLoans(body);
  });
  body.querySelector('.ex-loans')?.addEventListener('click', async (e) => {
    const nav = e.target.closest('[data-nav]');
    if (nav) {
      e.preventDefault();
      window.dispatchEvent(new CustomEvent('navigate', { detail: { path: nav.getAttribute('href') } }));
      return;
    }
    const card = e.target.closest('[data-card]');
    if (card) return showCardDetail(Number(card.dataset.card));
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    const li = e.target.closest('[data-loan]');
    const g = shown.find((x) => String(x.id) === li.dataset.loan);
    try {
      if (act === 'return') {
        let restored = 0;
        if (g.deck && !g.returned_at) {
          for (const l of g.loans) restored += (await exchangeApi.returnLoan(l.id)).restored.reduce((n, r) => n + r.quantity, 0);
        } else {
          restored = (await exchangeApi.returnLoan(g.id)).restored.reduce((n, r) => n + r.quantity, 0);
        }
        showToast(`Back from ${g.borrower}${restored ? `; ${plural(restored, 'copy', 'copies')} back in ${g.deck ? g.deck_name : 'your decks'}` : ''}`, 'success');
      } else if (act === 'delete') {
        const ok = await confirmDialog({ title: 'Delete this loan?', message: 'It disappears from the list as if it never happened. Use Returned when the cards came back.', confirmText: 'Delete', danger: true });
        if (!ok) return;
        for (const l of g.loans) await exchangeApi.deleteLoan(l.id);
      } else if (act === 'edit') {
        const saved = await formDialog({
          title: 'Edit loan',
          body: `
            <label class="ex-field"><span>Lent to</span><input name="borrower" required maxlength="60" value="${esc(g.borrower)}"></label>
            <label class="ex-field"><span>Due back</span><input type="date" name="dueAt" value="${esc(g.due_at || '')}"></label>
            ${!g.returned_at ? `<label class="ex-field ex-field-qty"><span>Copies</span><input type="number" name="quantity" min="1" value="${g.quantity}"></label>` : ''}
            <label class="ex-field ex-field-wide"><span>Notes</span><input name="notes" maxlength="500" value="${esc(g.notes || '')}"></label>`,
          onOpen(form) {
            form._onSubmit = (v) => exchangeApi.updateLoan(g.id, { borrower: v.borrower, dueAt: v.dueAt || null, notes: v.notes || null, ...(v.quantity ? { quantity: Number(v.quantity) } : {}) });
          },
        });
        if (!saved) return;
      }
      window.dispatchEvent(new CustomEvent('card-ownership-changed', { detail: { cardId: g.card_id, owned: true } }));
      window.dispatchEvent(new CustomEvent('loans-changed'));
      renderLoans(body);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

// ---------------------------------------------------------------------------
// Matches between users
// ---------------------------------------------------------------------------

function matchList(rows, kind, named) {
  if (!rows.length) {
    return `<p class="ex-empty">${kind === 'have' ? 'Nobody sharing has spare copies of the cards your decks are missing.' : 'Nobody sharing is missing the cards you have spare.'}</p>`;
  }
  return `<ul class="ex-matches">${rows.map((m) => {
    const people = kind === 'have'
      ? m.offers.map((o) => `<span class="ex-chip">${named ? esc(o.user) : 'Someone'} · ${o.spare} spare</span>`).join('')
      : m.users.map((u) => `<span class="ex-chip">${named ? esc(u.user) : 'Someone'} · wants ${u.wants}</span>`).join('');
    return `<li class="ex-match">
      ${thumb(m.image_url, m.name)}
      <div class="ex-match-main">
        <button type="button" class="link-btn ex-loan-name" data-card="${m.card_id}">${esc(m.name)}</button>
        <div class="muted">${kind === 'have' ? `You need ${m.wanted} · ${plural(m.available, 'copy', 'copies')} on offer` : `You have ${m.spare} spare`}</div>
        <div class="ex-match-people">${people}</div>
      </div>
    </li>`;
  }).join('')}</ul>`;
}

async function renderMatches(body) {
  const m = await exchangeApi.matches();
  body.innerHTML = `
    <section class="ex-panel ex-share-panel">
      <label class="ex-switch-row">
        <span class="toggle-switch"><input type="checkbox" id="ex-share-toggle" ${m.sharing ? 'checked' : ''}><span class="toggle-slider"></span></span>
        <span><strong>Show my spare copies to other users on this instance</strong><br>
        <span class="muted">Others see only the cards they're missing that you have spare (owned, minus what your decks hold, minus loans and your keep-buffer), and the cards you're missing that they have spare. Never your whole collection or your decks. Names are shown only between people who both share.</span></span>
      </label>
      <p class="muted">${m.sharingUsers ? `${plural(m.sharingUsers, 'other user')} ${m.sharingUsers === 1 ? 'shares' : 'share'} their spares.` : 'Nobody else on this instance shares their spares yet.'}</p>
    </section>
    ${!m.sharing ? `<p class="muted">Turn sharing on to see who has what you're missing, and who's missing what you have. It goes both ways.</p>` : `<div class="ex-columns">
      <section class="ex-panel"><h3><i class="ph ph-magnifying-glass"></i> Who has my wants</h3>${matchList(m.theyHave, 'have', m.sharing)}</section>
      <section class="ex-panel"><h3><i class="ph ph-hand-coins"></i> Who wants my spares</h3>${matchList(m.theyWant, 'want', m.sharing)}</section>
    </div>`}`;
  body.querySelector('#ex-share-toggle').addEventListener('change', async (e) => {
    try {
      await exchangeApi.saveSettings({ shareSpares: e.target.checked });
      showToast(e.target.checked ? 'Your spare copies are visible to other users' : 'Your spare copies are hidden', 'success');
      renderMatches(body);
    } catch (err) {
      showToast(err.message, 'error');
      e.target.checked = !e.target.checked;
    }
  });
  body.querySelector('.ex-columns')?.addEventListener('click', (e) => {
    const card = e.target.closest('[data-card]');
    if (card) showCardDetail(Number(card.dataset.card));
  });
}
