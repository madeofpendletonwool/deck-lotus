/**
 * "Play in Phase" on a deck's page, and the setting for logging the games played there. Only with
 * Phase configured (utils/phase.js).
 *
 * The link serves two clients. ?deckUrl= is read by the patched one (phase-web/): it fetches the deck,
 * selects it and reports the result. Phase as published ignores it and opens its import box with the
 * list after the #.
 */
import api from '../services/api.js';
import { phaseEnabled, phaseUrl } from '../utils/phase.js';
import { showToast, confirmDialog } from '../utils/ui.js';

const MAX_LIST = 8000; // Phase refuses longer ones

/** The address in Phase that opens a deck. */
export function phasePlayUrl(phase, origin, { path, decklist }) {
  // A page on https may not fetch from http, so there the list has to do
  const reachable = !(phase.startsWith('https:') && origin.startsWith('http:'));
  const query = reachable ? `?deckUrl=${encodeURIComponent(origin + path)}` : '';
  const hash = decklist.length <= MAX_LIST ? `#import=${encodeURIComponent(decklist)}` : '';
  return `${phase}/my-decks${query}${hash}`;
}

/** Open a deck in Phase, in a new tab. */
export async function playInPhase(deckId) {
  // Opened before asking the server: browsers only allow it straight after a click
  const tab = window.open('about:blank', '_blank');
  if (!tab) return showToast('Your browser blocked the new tab. Allow pop-ups for Deck Lotus and try again.', 'error');
  tab.opener = null;
  try {
    const link = await api.request(`/phase/decks/${deckId}/play`, { method: 'POST' });
    tab.location.replace(phasePlayUrl(phaseUrl(), window.location.origin, link));
  } catch (error) {
    tab.close();
    showToast(error.message, 'error');
  }
}

const host = () => document.getElementById('phase-play-section');

function draw({ auto_log: autoLog, last_result_at: last }) {
  host().innerHTML = `
    <h3>Games played in Phase</h3>
    <div class="feature-toggles"><label class="feature-toggle">
      <input type="checkbox" data-phase-auto-log${autoLog ? ' checked' : ''}>
      <span class="feature-toggle-text"><strong>Log them in Deck Lotus</strong>
      <span>Games started with Play in Phase are added to the deck's Games tab when they end. They stay out of your paper record. Needs the Deck Lotus build of Phase; see the README.</span></span>
    </label></div>
    <p class="an-note">${last ? `Last game logged ${new Date(last).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}.` : 'No games logged from Phase yet.'}</p>
    <button type="button" class="btn btn-ghost btn-sm" data-phase-play-reset>Disconnect decks opened so far</button>`;
}

async function load() {
  if (!phaseEnabled()) return host()?.replaceChildren();
  try {
    draw(await api.request('/phase/play/settings'));
  } catch {
    host().innerHTML = '<h3>Games played in Phase</h3><p>Couldn’t load this setting. Reload the page to try again.</p>';
  }
}

export function setupPhasePlay() {
  window.addEventListener('page:settings', load);
  host()?.addEventListener('change', async (e) => {
    if (!e.target.matches('[data-phase-auto-log]')) return;
    const next = e.target.checked;
    try {
      draw(await api.request('/phase/play/settings', { method: 'PUT', body: JSON.stringify({ auto_log: next }) }));
      showToast(next ? 'Games from Phase will be logged' : 'Games from Phase won’t be logged', 'success', 2000);
    } catch (error) {
      e.target.checked = !next;
      showToast(error.message, 'error');
    }
  });
  host()?.addEventListener('click', async (e) => {
    if (!e.target.closest('[data-phase-play-reset]')) return;
    const ok = await confirmDialog({
      title: 'Disconnect decks opened so far?',
      message: 'Copies of your decks already in Phase can’t log games any more, including results still on their way. Press Play in Phase on a deck to connect it again.',
      confirmText: 'Disconnect',
    });
    if (!ok) return;
    try {
      draw(await api.request('/phase/play/reset', { method: 'POST' }));
      showToast('Disconnected', 'success', 1500);
    } catch (error) {
      showToast(error.message, 'error');
    }
  });
}
