/**
 * The app drawer: every page, grouped, sliding in from the left. The top bar keeps a menu button,
 * the logo, four quick links and the user menu.
 *
 * On wide screens the drawer can be pinned open as a sidebar (remembered per browser). Links in
 * it are ordinary .nav-link anchors, so main.js navigates and marks the active page as before.
 */
const PIN_KEY = 'navDrawerPinned';
const wide = window.matchMedia('(min-width: 1200px)');

const drawer = () => document.getElementById('nav-drawer');
const scrim = () => document.getElementById('nav-scrim');
const menuBtn = () => document.getElementById('nav-menu-btn');

let open = false;
const pinPreferred = () => localStorage.getItem(PIN_KEY) === '1';
/** Pinned only counts when there's room for a sidebar. */
const pinned = () => pinPreferred() && wide.matches;

function apply() {
  const docked = pinned();
  const showing = docked || open;
  document.body.classList.toggle('nav-pinned', docked);
  document.body.classList.toggle('nav-open', open && !docked);
  drawer().toggleAttribute('inert', !showing);
  drawer().classList.toggle('is-open', showing);
  scrim().hidden = !(open && !docked);
  menuBtn().setAttribute('aria-expanded', String(showing));
  const pin = document.getElementById('nav-pin-btn');
  pin.setAttribute('aria-pressed', String(pinPreferred()));
  pin.title = pinPreferred() ? 'Let the menu slide away' : 'Keep the menu open';
}

function openDrawer() {
  open = true;
  apply();
  (drawer().querySelector('.nav-link.active') || drawer().querySelector('.nav-link'))?.focus({ preventScroll: true });
}

function closeDrawer({ focusButton = false } = {}) {
  if (!open) return;
  open = false;
  apply();
  if (focusButton) menuBtn().focus();
}

export function setupNavDrawer() {
  menuBtn().addEventListener('click', () => {
    if (pinned()) {
      // The button folds a pinned sidebar away
      localStorage.setItem(PIN_KEY, '0');
      apply();
    } else if (open) closeDrawer();
    else openDrawer();
  });
  document.getElementById('nav-close-btn').addEventListener('click', () => {
    if (pinned()) localStorage.setItem(PIN_KEY, '0');
    open = false;
    apply();
    menuBtn().focus();
  });
  document.getElementById('nav-pin-btn').addEventListener('click', () => {
    localStorage.setItem(PIN_KEY, pinPreferred() ? '0' : '1');
    open = false;
    apply();
  });
  scrim().addEventListener('click', () => closeDrawer());
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && open && !pinned()) closeDrawer({ focusButton: true });
  });
  // Picking a page closes the slide-over (main.js does the navigating)
  drawer().addEventListener('click', (e) => {
    if (e.target.closest('a.nav-link') && !pinned()) closeDrawer();
  });
  wide.addEventListener('change', apply);

  // The New cards count lives in the drawer; a dot on the menu button says there's something
  const badge = document.getElementById('new-cards-badge');
  const dot = document.getElementById('nav-menu-dot');
  if (badge && dot) {
    const sync = () => dot.classList.toggle('hidden', badge.classList.contains('hidden') || !badge.textContent.trim());
    new MutationObserver(sync).observe(badge, { attributes: true, attributeFilter: ['class'], childList: true, characterData: true, subtree: true });
    sync();
  }
  apply();
}
