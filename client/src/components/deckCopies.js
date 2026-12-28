/**
 * The deck's Ownership dialog: mark the whole deck as yours or as proxies, only count the exact
 * versions listed, and set foils for every card at once. Single cards use the toggles on their row.
 */
import api from '../services/api.js';
import { showToast } from '../utils/ui.js';
import { isBasicLand } from '../../../shared/formats.js';
import { finishesOf, foilCopies, freePool } from '../../../shared/finishes.js';

const n = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const copies = (count) => n(count, 'copy', 'copies');

/** What each choice would do, worked out from the deck as the page has it. */
function plan(rows, replace) {
  const free = new Map();
  const out = { total: 0, owned: 0, proxied: 0, claim: 0, add: 0, proxy: 0, release: 0 };
  for (const r of rows) {
    const pool = freePool(r);
    if (!free.has(pool)) free.set(pool, Math.max(0, Number(r.free_quantity) || 0));
    const owned = Math.min(r.quantity, r.owned_quantity || 0);
    const proxied = Math.min(r.quantity - owned, r.proxy_quantity || 0);
    out.total += r.quantity;
    out.owned += owned;
    out.proxied += proxied;
    const short = r.quantity - owned - (replace ? 0 : proxied);
    const claim = Math.min(short, free.get(pool));
    free.set(pool, free.get(pool) - claim);
    out.claim += claim;
    out.add += short - claim;
    if (isBasicLand(r)) continue;
    out.proxy += r.quantity - proxied - (replace ? 0 : owned);
    if (replace) out.release += owned;
  }
  return out;
}

export function openDeckCopies(deck, onChange) {
  const rows = deck.cards.filter((c) => c.board_type !== 'maybeboard');
  const settings = deck.settings || {};
  const foilable = rows.filter((c) => { const can = finishesOf(c.finishes); return can.foil && can.nonfoil; });
  const allFoil = foilable.length > 0 && foilable.every((c) => foilCopies(c) >= c.quantity);

  const overlay = document.createElement('div');
  overlay.className = 'modal';
  overlay.innerHTML = `
    <div class="modal-content modal-sm copies-dialog" role="dialog" aria-modal="true" aria-labelledby="copies-title">
      <button type="button" class="modal-close" data-act="close" aria-label="Close">&times;</button>
      <h2 id="copies-title">Ownership</h2>
      <p class="copies-now"></p>
      <h3>Mark the whole deck</h3>
      <div class="seg" role="radiogroup" aria-label="Which cards">
        <button type="button" class="seg-btn active" role="radio" aria-checked="true" data-replace="0">Only what's missing</button>
        <button type="button" class="seg-btn" role="radio" aria-checked="false" data-replace="1">Every card</button>
      </div>
      <div class="copies-choices">
        <button type="button" class="btn btn-secondary" data-as="owned"><i class="ph ph-check-circle"></i><span><strong>I own it</strong><small></small></span></button>
        <button type="button" class="btn btn-secondary" data-as="proxy"><i class="ph ph-printer"></i><span><strong>It's proxies</strong><small></small></span></button>
      </div>
      <h3>Versions</h3>
      <label class="checkbox-row"><input type="checkbox" id="copies-exact"${settings.exactPrintings ? ' checked' : ''}> Only count the exact printing and finish as owned</label>
      ${foilable.length ? `<label class="checkbox-row"><input type="checkbox" id="copies-foil"${allFoil ? ' checked' : ''}> Every card is foil, where the printing comes in foil</label>` : ''}
    </div>`;
  document.body.appendChild(overlay);

  let replace = false;
  const draw = () => {
    const p = plan(rows, replace);
    const missing = p.total - p.owned - p.proxied;
    overlay.querySelector('.copies-now').textContent = `${p.owned} of ${p.total} yours${p.proxied ? `, ${n(p.proxied, 'proxy', 'proxies')}` : ''}${missing ? `, ${missing} missing` : ''}.`;
    const owned = overlay.querySelector('[data-as="owned"]');
    const proxy = overlay.querySelector('[data-as="proxy"]');
    owned.querySelector('small').textContent = p.add || p.claim
      ? [p.claim && `uses ${copies(p.claim)} you have free`, p.add && `adds ${copies(p.add)} to your collection`].filter(Boolean).join(', ')
      : 'nothing to change';
    proxy.querySelector('small').textContent = p.proxy
      ? `${n(p.proxy, 'proxy', 'proxies')}, basic lands left alone${p.release ? `; ${copies(p.release)} of yours go back to your collection` : ''}`
      : 'nothing to change';
    owned.disabled = !(p.add || p.claim);
    proxy.disabled = !p.proxy;
    overlay.querySelectorAll('[data-replace]').forEach((b) => {
      const on = (b.dataset.replace === '1') === replace;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', on);
    });
  };
  draw();

  const close = () => {
    overlay.remove();
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);

  /** Run a change, then close and redraw the deck behind the dialog. */
  const run = async (work, message) => {
    overlay.querySelectorAll('button, input').forEach((el) => { el.disabled = true; });
    try {
      const result = await work();
      close();
      showToast(message(result), 'success', 3000);
      await onChange();
    } catch (error) {
      close();
      showToast(`Couldn't update the deck: ${error.message}`, 'error');
    }
  };

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay || e.target.closest('[data-act="close"]')) return close();
    const mode = e.target.closest('[data-replace]');
    if (mode) {
      replace = mode.dataset.replace === '1';
      return draw();
    }
    const as = e.target.closest('[data-as]')?.dataset.as;
    if (!as) return undefined;
    return run(() => api.setDeckOwnership(deck.id, { as, replace }), (r) => (as === 'owned'
      ? `Deck marked as owned${r.added ? `, ${copies(r.added)} added to your collection` : ''}`
      : `${n(r.proxied, 'copy', 'copies')} marked as proxies`));
  });
  overlay.querySelector('#copies-exact').addEventListener('change', (e) => {
    const { exactPrintings, ...rest } = settings;
    const on = e.target.checked;
    run(() => api.updateDeck(deck.id, { settings: on ? { ...rest, exactPrintings: true } : rest }),
      () => (on ? 'Only exact versions count as owned in this deck' : 'Any version counts as owned in this deck'));
  });
  overlay.querySelector('#copies-foil')?.addEventListener('change', (e) => {
    const on = e.target.checked;
    run(() => api.bulkUpdateDeckCards(deck.id, foilable.map((c) => c.deck_card_id), { foil: on }),
      () => (on ? 'Every card marked as foil' : 'Foils taken off'));
  });
  overlay.querySelector('.modal-close').focus();
}
