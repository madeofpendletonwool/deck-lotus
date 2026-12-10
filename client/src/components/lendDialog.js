/**
 * Lending: the "Lend" dialog for copies of one card (from inventory rows and the card detail
 * modal), and "Lend this deck" in the deck header.
 *
 * Lent copies stay in your collection but leave your decks: free copies are lent first, then the
 * newest deck gives its copy up, unless you pick the deck. That deck shows the card as missing,
 * tagged with who has it, and gets it back when the loan is returned.
 */
import api from '../services/api.js';
import exchangeApi from '../services/exchangeApi.js';
import { showToast } from '../utils/ui.js';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const finishLabel = (f) => (f === 'foil' ? 'Foil' : f === 'etched' ? 'Etched' : 'Nonfoil');

/** A small modal: resolves with the form's values on submit, or null when closed. */
export function formDialog({ title, body, submitText = 'Save', className = 'modal-sm', onOpen }) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'modal ex-dialog';
    overlay.innerHTML = `
      <form class="modal-content ${className}" novalidate>
        <button type="button" class="modal-close" data-close aria-label="Close">&times;</button>
        <h2>${title}</h2>
        <div class="ex-form">${body}</div>
        <p class="ex-form-error" role="alert" hidden></p>
        <div class="modal-footer">
          <button type="button" class="btn btn-ghost" data-close>Cancel</button>
          <button type="submit" class="btn btn-primary">${submitText}</button>
        </div>
      </form>`;
    document.body.appendChild(overlay);
    const form = overlay.querySelector('form');
    const done = (value) => {
      overlay.remove();
      document.removeEventListener('keydown', onKey);
      resolve(value);
    };
    const onKey = (e) => { if (e.key === 'Escape') done(null); };
    document.addEventListener('keydown', onKey);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay || e.target.closest('[data-close]')) done(null);
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const values = Object.fromEntries(new FormData(form).entries());
      const error = form.querySelector('.ex-form-error');
      const submit = form.querySelector('[type="submit"]');
      submit.disabled = true;
      try {
        const result = await (form._onSubmit ? form._onSubmit(values) : values);
        if (result === false) return;
        done(result ?? values);
      } catch (err) {
        error.textContent = err.message;
        error.hidden = false;
      } finally {
        submit.disabled = false;
      }
    });
    onOpen?.(form, done);
    form.querySelector('input:not([type="hidden"]), select')?.focus();
  });
}

let borrowerCache = null;
async function knownBorrowers() {
  if (borrowerCache) return borrowerCache;
  try {
    const { loans } = await exchangeApi.loans();
    borrowerCache = [...new Set(loans.map((l) => l.borrower))].slice(0, 30);
  } catch {
    borrowerCache = [];
  }
  return borrowerCache;
}

const borrowerField = (names) => `
  <label class="ex-field"><span>Lent to</span>
    <input name="borrower" required maxlength="60" placeholder="Who has it?" list="ex-borrowers" autocomplete="off">
    <datalist id="ex-borrowers">${names.map((n) => `<option value="${esc(n)}">`).join('')}</datalist>
  </label>`;
const dueField = () => `
  <label class="ex-field"><span>Due back <em class="muted">optional</em></span><input type="date" name="dueAt"></label>`;
const notesField = () => `
  <label class="ex-field ex-field-wide"><span>Notes <em class="muted">optional</em></span><input name="notes" maxlength="500" placeholder="For the league night"></label>`;

/**
 * Lend copies of a card. `card` needs { card_id, name }; `printingId` / `finish` preselect a copy.
 * Resolves to the new loan, or null.
 */
export async function openLendDialog(card, { printingId = null, finish = null } = {}) {
  let usage;
  try {
    usage = await api.getCardOwnershipAndUsage(card.card_id);
  } catch (err) {
    showToast(`Couldn't load your copies: ${err.message}`, 'error');
    return null;
  }
  const { loans } = await exchangeApi.loans({ status: 'active', card: card.card_id }).catch(() => ({ loans: [] }));
  // Copies on hand per printing and finish
  const lentOf = new Map();
  for (const l of loans) lentOf.set(`${l.printing_id}:${l.finish}`, (lentOf.get(`${l.printing_id}:${l.finish}`) || 0) + l.quantity);
  const copies = (usage.ownedPrintings || []).map((op) => ({ ...op, onHand: op.quantity - (lentOf.get(`${op.printing_id}:${op.finish}`) || 0) }))
    .filter((op) => op.onHand > 0);
  if (!copies.length) {
    showToast(loans.length ? `Every copy of ${card.name} is already lent out` : `You don't own ${card.name}`, 'info');
    return null;
  }
  const holding = (usage.deckUsage || []).filter((d) => d.held_quantity > 0);
  const pre = copies.find((c) => c.printing_id === printingId && (!finish || c.finish === finish)) || copies[0];
  const names = await knownBorrowers();

  const body = `
    <p class="ex-lead">${esc(card.name)}${loans.length ? ` · <span class="muted">${plural(loans.reduce((n, l) => n + l.quantity, 0), 'copy', 'copies')} already out</span>` : ''}</p>
    <label class="ex-field ex-field-wide"><span>Copy</span>
      <select name="copy">${copies.map((c) => `<option value="${c.printing_id}:${c.finish}" ${c === pre ? 'selected' : ''}>${esc(c.set_name || c.set_code)} #${esc(c.collector_number || '?')} · ${finishLabel(c.finish)} · ${c.onHand} on hand</option>`).join('')}</select>
    </label>
    <label class="ex-field ex-field-qty"><span>Copies</span><input type="number" name="quantity" min="1" max="${pre.onHand}" value="1" required></label>
    ${borrowerField(names)}
    ${dueField()}
    ${holding.length ? `
      <label class="ex-field ex-field-wide"><span>Take it out of</span>
        <select name="fromDeckId">
          <option value="">Free copies first, then the newest deck</option>
          ${holding.map((d) => `<option value="${d.id}">${esc(d.name)} (holds ${d.held_quantity})</option>`).join('')}
        </select>
      </label>` : ''}
    ${notesField()}
    <p class="ex-hint">Lent copies stay in your collection, but no deck can use them until they're back.</p>`;

  return formDialog({
    title: 'Lend',
    body,
    submitText: 'Lend',
    onOpen(form) {
      const select = form.querySelector('[name="copy"]');
      const qty = form.querySelector('[name="quantity"]');
      select.addEventListener('change', () => {
        const c = copies.find((x) => `${x.printing_id}:${x.finish}` === select.value);
        qty.max = c.onHand;
        if (Number(qty.value) > c.onHand) qty.value = c.onHand;
      });
      form._onSubmit = async (v) => {
        const [pid, fin] = v.copy.split(':');
        const loan = await exchangeApi.lend({
          printingId: Number(pid), finish: fin, quantity: Number(v.quantity), borrower: v.borrower,
          dueAt: v.dueAt || null, notes: v.notes || null, fromDeckId: v.fromDeckId || null,
        });
        borrowerCache = null;
        const from = loan.taken_from.map((t) => t.name).filter(Boolean);
        showToast(`Lent ${loan.quantity > 1 ? `${loan.quantity}× ` : ''}${card.name} to ${loan.borrower}${from.length ? `; taken out of ${from.join(', ')}` : ''}`, 'success', 3500);
        window.dispatchEvent(new CustomEvent('card-ownership-changed', { detail: { cardId: card.card_id, owned: true } }));
        window.dispatchEvent(new CustomEvent('loans-changed'));
        return loan;
      };
    },
  });
}

/** A small "Lend" button for list rows; the page wires clicks on [data-action="lend"]. */
export function lendButtonHtml(item) {
  if (!item || !(item.qty > 0)) return '';
  const lent = item.lent ? `<span class="ex-lent-badge" title="${plural(item.lent, 'copy', 'copies')} lent out">${item.lent} lent</span>` : '';
  return `${lent}<button type="button" class="ex-row-lend" data-action="lend" title="Lend ${esc(item.name)}" aria-label="Lend ${esc(item.name)}"><i class="ph ph-handshake"></i></button>`;
}

// ---------------------------------------------------------------------------
// "Lend this deck" in the deck header
// ---------------------------------------------------------------------------

const deckIdFromUrl = () => window.location.pathname.match(/^\/decks\/(\d+)/)?.[1] || null;

async function refreshDeckButton() {
  const btn = document.getElementById('lend-deck-btn-header');
  const deckId = deckIdFromUrl();
  if (!btn || !deckId) return;
  btn.dataset.deckId = deckId;
  try {
    const { deck } = await exchangeApi.loanSummary(deckId);
    if (deckIdFromUrl() !== deckId) return;
    const out = deck?.loans > 0;
    btn.classList.toggle('is-lent', out);
    btn.dataset.borrowers = out ? deck.borrowers.join(', ') : '';
    btn.querySelector('.btn-text').textContent = out ? `Lent to ${deck.borrowers.join(', ')}` : 'Lend';
    btn.title = out ? 'This deck is lent out. Click to mark it returned.' : 'Lend this deck to someone';
  } catch {
    /* the button just stays as it is */
  }
}

async function lendThisDeck(btn) {
  const deckId = btn.dataset.deckId || deckIdFromUrl();
  if (!deckId) return;
  if (btn.classList.contains('is-lent')) {
    const ok = await formDialog({
      title: 'Deck returned?',
      body: `<p class="ex-lead">Lent to ${esc(btn.dataset.borrowers)}. Marking it returned puts every copy back in this deck.</p>`,
      submitText: 'Mark returned',
    });
    if (!ok) return;
    try {
      const r = await exchangeApi.returnDeck(deckId);
      showToast(`Returned: ${plural(r.restored, 'copy', 'copies')} back in the deck`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  } else {
    const names = await knownBorrowers();
    const result = await formDialog({
      title: 'Lend this deck',
      body: `${borrowerField(names)}${dueField()}${notesField()}
        <p class="ex-hint">Every copy of yours in this deck is lent (mainboard and sideboard). They stay in your collection, and the deck shows them as missing until they're back.</p>`,
      submitText: 'Lend deck',
      onOpen(form) {
        form._onSubmit = (v) => exchangeApi.lendDeck(deckId, { borrower: v.borrower, dueAt: v.dueAt || null, notes: v.notes || null });
      },
    });
    if (!result) return;
    borrowerCache = null;
    showToast(`Lent ${plural(result.copies, 'copy', 'copies')} of ${plural(result.cards, 'card')}`, 'success');
  }
  window.dispatchEvent(new CustomEvent('deck-reload', { detail: { deckId } }));
  window.dispatchEvent(new CustomEvent('loans-changed'));
  refreshDeckButton();
}

export function setupLending() {
  document.getElementById('lend-deck-btn-header')?.addEventListener('click', (e) => lendThisDeck(e.currentTarget));
  window.addEventListener('open-deck', () => setTimeout(refreshDeckButton, 0));
  window.addEventListener('popstate', () => setTimeout(refreshDeckButton, 0));
  window.addEventListener('loans-changed', refreshDeckButton);
}
