/**
 * Wires up the optional copy detail features: Settings → Features, the Locations and Collection
 * value pages under Inventory, and a deck's pull list. One setup call from main.js.
 */
import '../styles/copies.css';
import { setupCopySettings } from './copySettings.js';
import { setupLocationsPage } from './locations.js';
import { setupValuePage } from './collectionValue.js';
import { setupPullList } from './pullList.js';
import { loadCopyFeatures, copyFeatures } from '../utils/copyFeatures.js';

export function setupCopyDetails() {
  setupCopySettings();
  setupLocationsPage();
  setupValuePage();
  setupPullList();

  // Links on these pages move within the app instead of reloading it
  document.addEventListener('click', (e) => {
    const link = e.target.closest('a[data-nav]');
    if (!link || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    window.dispatchEvent(new CustomEvent('navigate', { detail: { path: link.getAttribute('href') } }));
  });

  // The sub-pages of Inventory keep Inventory lit in the nav
  for (const page of ['inventory-locations', 'inventory-value']) {
    window.addEventListener(`page:${page}`, () => {
      document.querySelectorAll('.nav-link').forEach((l) => l.classList.toggle('active', l.dataset.page === 'inventory'));
    });
  }

  // The deck header's Pull list button shows only with locations on
  const pullBtn = document.getElementById('pull-list-btn-header');
  const showPull = () => pullBtn?.classList.toggle('hidden', !copyFeatures().trackLocations);
  window.addEventListener('open-deck', () => loadCopyFeatures().then(showPull));
  window.addEventListener('copy-features:change', showPull);
  pullBtn?.addEventListener('click', () => {
    const deckId = window.location.pathname.match(/^\/decks\/(\d+)/)?.[1];
    if (deckId) window.dispatchEvent(new CustomEvent('navigate', { detail: { path: `/pull-list?deck=${deckId}` } }));
  });
}
