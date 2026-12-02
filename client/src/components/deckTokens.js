/**
 * The tokens and emblems a deck or cube needs, from Scryfall's card links (exact, with images),
 * shown in the shared modal. Lists which cards make each one and can send them all to the print
 * queue. Maybeboard cards are left out, since they aren't in the deck.
 */
import { showToast } from '../utils/ui.js';
import { fetchDeckTokens } from '../services/scryfall.js';

const cache = new Map(); // deck signature -> result

function escapeHtml(text) {
  return String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const boardOf = (card) => card.board_type || (card.is_sideboard ? 'sideboard' : 'mainboard');

export async function openDeckTokens(deck) {
  const rows = (deck?.cards || []).filter((c) => boardOf(c) !== 'maybeboard');
  if (!rows.length) {
    showToast('Add some cards first', 'warning');
    return;
  }
  const modal = document.getElementById('modal');
  const body = document.getElementById('modal-body');
  const signature = `${deck.id}|${rows.map((c) => c.image_url || c.name).sort().join('|')}`;
  body.innerHTML = `<div class="deck-tokens"><h2>Tokens and emblems</h2><div class="legality-loading">Looking up ${rows.length} cards on Scryfall…</div></div>`;
  modal.classList.remove('hidden');

  let result = cache.get(signature);
  if (!result) {
    try {
      result = await fetchDeckTokens(rows);
      cache.set(signature, result);
    } catch (error) {
      body.innerHTML = `<div class="deck-tokens"><h2>Tokens and emblems</h2><p class="an-note">Couldn't reach Scryfall: ${escapeHtml(error.message)}</p></div>`;
      return;
    }
  }
  // The person may have closed the modal or opened another deck meanwhile
  if (modal.classList.contains('hidden') || !body.querySelector('.deck-tokens')) return;

  const { tokens, missed } = result;
  const emblems = tokens.filter((t) => /\bemblem\b/i.test(t.token.typeLine));
  const grid = tokens.map(({ token, makers }) => `<figure class="deck-token">
      <img src="${escapeHtml(token.faces[0].normal || '')}" alt="${escapeHtml(token.name)}" loading="lazy" decoding="async">
      <figcaption>
        <strong>${escapeHtml(token.name)}</strong>
        <span class="muted">${escapeHtml(token.typeLine)}</span>
        <span class="deck-token-makers" title="${escapeHtml(makers.join(', '))}">${makers.length} card${makers.length === 1 ? '' : 's'}: ${escapeHtml(makers.slice(0, 4).join(', '))}${makers.length > 4 ? '…' : ''}</span>
      </figcaption>
    </figure>`).join('');

  body.innerHTML = `<div class="deck-tokens">
    <div class="deck-tokens-head">
      <h2>Tokens and emblems <span class="muted">${tokens.length}</span></h2>
      ${tokens.length ? '<button type="button" class="btn btn-primary btn-sm" data-tokens-print><i class="ph ph-printer"></i> Print all</button>' : ''}
    </div>
    <p class="an-note">What the ${escapeHtml(deck.format === 'cube' ? 'cube' : 'deck')}'s cards make, from Scryfall's card links${emblems.length ? `, ${emblems.length} of them emblems` : ''}. Maybeboard cards are left out.${missed.length ? ` ${missed.length} card${missed.length === 1 ? '' : 's'} couldn't be found on Scryfall: ${escapeHtml(missed.slice(0, 8).join(', '))}${missed.length > 8 ? '…' : ''}.` : ''}</p>
    ${tokens.length ? `<div class="deck-token-grid">${grid}</div>` : '<div class="grid-message"><i class="ph ph-circles-four"></i><h3>No tokens</h3><p>Nothing here makes tokens or emblems.</p></div>'}
  </div>`;

  body.querySelector('[data-tokens-print]')?.addEventListener('click', () => {
    modal.classList.add('hidden');
    window.dispatchEvent(new CustomEvent('navigate', { detail: { path: '/print' } }));
    window.dispatchEvent(new CustomEvent('print:tokens', { detail: { tokens: tokens.map((t) => t.token) } }));
  });
}
