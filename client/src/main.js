import '@phosphor-icons/web/regular';
import '@phosphor-icons/web/fill';
import { claimBrowser } from './utils/session.js';
import api from './services/api.js';
import { setupAuth } from './components/auth.js';
import { setupDecks } from './components/decks.js';
import { setupDeckBuilder } from './components/deckBuilder.js';
import { setupCards } from './components/cards.js';
import { setupSettings } from './components/settings.js';
import { setupShopping } from './components/shopping.js';
import { setupPrint } from './components/print.js';
import { setupInventory } from './components/inventory.js';
import { setupSharedDeck, loadSharedDeck } from './components/sharedDeck.js';
import { setupPriceMonitoring } from './components/priceMonitoring.js';
import { setupPlayPage } from './components/playPage.js';
import { setupSealed } from './components/sealed.js';
import { setupUserMenu } from './components/userMenu.js';
import { setupNavDrawer } from './components/navDrawer.js';
import { loadCopyFeatures } from './utils/copyFeatures.js';
import { loadPhaseStatus } from './utils/phase.js';
import { setupPhaseSettings } from './components/phaseSettings.js';
import { setupNotifications } from './components/notifications.js';
import { setupApiDocs } from './components/apiDocs.js';
import { setupImporter } from './components/importer.js';
import { setupBrew } from './components/brew.js';
import { setupIntelSettings, loadIntelFeatures } from './components/intelSettings.js';
import { setupCartSplit } from './components/cartSplit.js';
import { setupNewCards, refreshNewCardsBadge } from './components/newCards.js';
import { setupExchange } from './components/exchange.js';
import { setupSetCompletion } from './components/setCompletion.js';
import { setupLending } from './components/lendDialog.js';
import { setupExchangeSettings } from './components/exchangeSettings.js';
import { setupValuePage } from './components/valuePage.js';
import { setupCopyDetails } from './components/copyDetails.js';
import { setupLifeCounter } from './components/lifeCounter.js';
import { setupTournament } from './components/tournament.js';
import { showLoading, hideLoading, showToast } from './utils/ui.js';
import { usePriceSource } from './utils/priceSource.js';

const PAGE_TITLES = {
  decks: 'My Decks',
  cards: 'Browse Cards',
  shopping: 'Shopping',
  inventory: 'Inventory',
  sealed: 'Sealed',
  print: 'Print proxies',
  brew: 'Brew',
  'price-monitoring': 'Price Watch',
  'new-cards': 'New cards',
  sets: 'Sets',
  exchange: 'Trade',
  settings: 'Settings',
  import: 'Import',
  'api-docs': 'API',
  play: 'Play stats',
  value: 'Collection value',
  'inventory-locations': 'Storage locations',
  'pull-list': 'Pull list',
  table: 'Life counter',
  tournament: 'Tournament',
};

// Pages that live under another nav entry light up their parent's
const NAV_PARENT = { value: 'inventory', 'inventory-locations': 'inventory', sealed: 'inventory', 'api-docs': 'settings' };

/** Work out what a URL points at. Anything unrecognized lands on the deck list. */
function parseRoute(pathname) {
  const deck = pathname.match(/^\/decks\/(\d+)(?:\/(analysis|playtest|collection|history|games|simulate|combos|upgrades|health))?\/?$/);
  if (deck) return { page: 'decks', deckId: deck[1], view: deck[2] || 'build' };

  if (/^\/settings\/api\/?$/.test(pathname)) return { page: 'api-docs', deckId: null };
  // Pages with their own sub-paths: /sets/DMU, /exchange/loans
  const sub = pathname.match(/^\/(sets|exchange)\/[^/]+\/?$/);
  if (sub) return { page: sub[1], deckId: null };
  if (/^\/inventory\/value\/?$/.test(pathname)) return { page: 'value', deckId: null };
  if (/^\/tournament\/(\d+|matches|event\/\d+(\/(vote\/)?\d+)?)\/?$/.test(pathname)) return { page: 'tournament', deckId: null };
  if (/^\/inventory\/locations\/?$/.test(pathname)) return { page: 'inventory-locations', deckId: null };

  const page = pathname.replace(/^\/|\/$/g, '');
  return { page: PAGE_TITLES[page] ? page : 'decks', deckId: null };
}

class App {
  constructor() {
    this.currentPage = 'decks';
    this.init();
  }

  async init() {
    // Setup navigation and components first (before async auth check)
    // This ensures event listeners are registered before any events are dispatched
    this.setupNavigation();
    setupNavDrawer();
    this.setupComponents();

    // Check if this is a shared deck URL
    const path = window.location.pathname;
    if (path.startsWith('/share/')) {
      const token = path.split('/share/')[1];
      await loadSharedDeck(token);
      return;
    }

    // Check if user is already logged in
    if (api.token) {
      try {
        showLoading();
        const { user } = await api.getProfile();
        await this.showApp(user);
      } catch (error) {
        // No connection at the table: a stored session still opens the life counter (the page
        // is cached by public/table-sw.js); games it logs wait until the connection is back
        if (error instanceof TypeError && /^\/table\/?$/.test(path)) {
          this.showOfflineTable();
        } else {
          api.logout();
          this.showAuthPage();
        }
      } finally {
        hideLoading();
      }
    } else {
      this.showAuthPage();
    }
  }

  showOfflineTable() {
    document.getElementById('auth-page').classList.add('hidden');
    this.showPage('table');
    const retry = () => {
      window.removeEventListener('online', retry);
      api.getProfile().then(({ user }) => this.showApp(user)).catch(() => window.addEventListener('online', retry));
    };
    window.addEventListener('online', retry);
  }

  showAuthPage() {
    this.hideAllPages();
    document.getElementById('auth-page').classList.remove('hidden');
    document.getElementById('navbar').classList.add('hidden');
    document.title = 'Deck Lotus';
  }

  async showApp(user) {
    usePriceSource(user.price_source); // Before anything asks for a price
    // Someone else was here before: their data is cleared, and the reload drops what pages hold in memory
    if (claimBrowser(user.id)) return window.location.reload();

    // "Login to Import" on a shared deck sends people here; take them back to that deck.
    const pendingShare = localStorage.getItem('pendingShareImport');
    if (pendingShare) {
      localStorage.removeItem('pendingShareImport');
      window.location.href = `/share/${pendingShare}`;
      return;
    }

    document.getElementById('auth-page').classList.add('hidden');
    document.getElementById('navbar').classList.remove('hidden');
    await setupUserMenu();
    await Promise.all([loadIntelFeatures(), loadPhaseStatus()]);
    loadCopyFeatures(); // Shows the drawer's Locations entry when storage locations are on
    refreshNewCardsBadge();
    this.route();
  }

  /** Change the URL and show what it points at. */
  navigate(path, { replace = false } = {}) {
    if (path !== window.location.pathname) {
      window.history[replace ? 'replaceState' : 'pushState'](null, '', path);
    }
    this.route();
  }

  /** Show whatever the current URL points at. */
  route() {
    const { page, deckId, view } = parseRoute(window.location.pathname);
    if (deckId) {
      this.setActiveNav(page);
      document.title = 'Deck Lotus';
      window.dispatchEvent(new CustomEvent('open-deck', { detail: { deckId, view } }));
    } else {
      this.showPage(page);
    }
  }

  hideAllPages() {
    document.querySelectorAll('.page').forEach(page => {
      if (page.id !== 'auth-page') {
        page.classList.add('hidden');
      }
    });
  }

  /**
   * Light up the page's nav links. The drawer has entries for sub-pages (Value, Locations,
   * Sealed); the quick links in the top bar and pages without their own entry light up the parent.
   */
  setActiveNav(pageName) {
    const parent = NAV_PARENT[pageName] || pageName;
    const inDrawer = !!document.querySelector(`#nav-drawer .nav-link[data-page="${pageName}"]`);
    document.querySelectorAll('.nav-link').forEach(link => {
      const target = link.closest('#nav-drawer') && inDrawer ? pageName : parent;
      const isActive = link.dataset.page === target;
      link.classList.toggle('active', isActive);
      if (isActive) {
        link.setAttribute('aria-current', 'page');
      } else {
        link.removeAttribute('aria-current');
      }
    });
  }

  showPage(pageName) {
    this.currentPage = pageName;

    // Hide all pages
    this.hideAllPages();

    // Show selected page
    const page = document.getElementById(`${pageName}-page`);
    if (page) {
      page.classList.remove('hidden');
    }

    this.setActiveNav(pageName);
    document.title = `${PAGE_TITLES[pageName]} · Deck Lotus`;
    window.scrollTo(0, 0);

    // Trigger page-specific logic
    window.dispatchEvent(new CustomEvent(`page:${pageName}`));
  }

  setupNavigation() {
    document.querySelectorAll('.nav-link').forEach(link => {
      link.addEventListener('click', (e) => {
        // Let the browser handle open-in-new-tab and friends.
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        this.navigate(link.getAttribute('href'));
      });
    });

    window.addEventListener('popstate', () => {
      if (api.token) this.route();
    });

    // In-page links to app routes (e.g. Play stats on My Decks) navigate without a reload
    document.addEventListener('click', (e) => {
      const link = e.target.closest?.('a[data-nav-link]');
      if (!link || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
      e.preventDefault();
      this.navigate(link.getAttribute('href'));
    });

    window.addEventListener('navigate', (e) => {
      this.navigate(e.detail.path, e.detail);
    });

    window.addEventListener('auth:expired', () => {
      // Don't pull a game in progress out from under the table
      if (this.currentPage === 'table') {
        showToast('Signed out: sign in again to log games', 'warning', 5000);
        return;
      }
      this.showAuthPage();
      showToast('Your session expired. Please log in again.', 'warning', 5000);
    });
  }

  setupComponents() {
    setupAuth(async (user) => {
      await this.showApp(user);
    });
    setupDecks();
    setupDeckBuilder();
    setupCards();
    setupShopping();
    setupPrint();
    setupInventory();
    setupSettings();
    setupPriceMonitoring();
    setupSealed();
    setupValuePage();
    setupSharedDeck();
    setupNotifications();
    setupApiDocs();
    setupImporter();
    setupPlayPage();
    setupBrew();
    setupIntelSettings();
    setupCartSplit();
    setupNewCards();
    setupExchange();
    setupSetCompletion();
    setupLending();
    setupExchangeSettings();
    setupCopyDetails();
    setupLifeCounter();
    setupTournament();
    setupPhaseSettings();
  }
}

// Start the app
new App();
