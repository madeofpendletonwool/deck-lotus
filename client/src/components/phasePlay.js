/**
 * "Play in Phase" on a deck's page. Only with Phase configured (utils/phase.js).
 *
 * The link serves two clients. ?deckUrl= is read by the patched one (phase-web/): it fetches the deck,
 * selects it and reports the result. Phase as published ignores it and opens its import box with the
 * list after the #.
 */
import api from '../services/api.js';
import { phaseUrl } from '../utils/phase.js';
import { showToast } from '../utils/ui.js';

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
