/**
 * The life counter (/table): a phone lying flat in the middle of the table, each player's panel
 * turned to face their seat. Opening it puts you straight into a playable table: the last one
 * (same people, seats, commanders and format) with fresh life totals, you in your own seat with
 * the deck you came from. Everything is changed in place: tap a name for that player's sheet
 * (rename, commander, counters), tap the shield for commander damage, the hub in the middle for
 * dice, the clock and the table's settings. No setup screen.
 *
 * Tap a half of a panel for ±1, hold it for ±10. Changes coalesce: the floating "−3" settles into
 * the history column beside the total once the taps stop.
 *
 * The rules are in shared/lifeCounter.js; this file draws them. The table is saved to
 * localStorage after every change and the page works offline once loaded (public/table-sw.js).
 * When the game ends it is logged to the signed-in player's deck at once (POST
 * /api/decks/:id/games, queued offline by utils/gameQueue.js); the end screen offers details and
 * undo, never a required form.
 */
import api from '../services/api.js';
import { showToast } from '../utils/ui.js';
import * as LC from '../../../shared/lifeCounter.js';
import { GAME_TAGS, durationLabel } from '../../../shared/playStats.js';
import { createGameQueue } from '../utils/gameQueue.js';
import { icon } from './lifeCounterIcons.js';
import { lifeChart } from './lifeCounterChart.js';
import '../styles/lifeCounter.css';

const TABLE_KEY = 'lifeCounter.table';
const PREFS_KEY = 'lifeCounter.prefs';
const OLD_SETUP_KEY = 'lifeCounter.setup';
const DECKS_KEY = 'lifeCounter.decks';
const LOGGED_KEY = 'lifeCounter.logged';
const ME_KEY = 'lifeCounter.me';
const OPPONENTS_KEY = 'lifeCounter.opponents';
const POPULAR_KEY = 'lifeCounter.popular';
const SEEN_KEY = 'lifeCounter.seen';
const IDLE_MS = 5 * 60000; // unseen this long (a tab left open overnight): not game time
const CATALOG_KEY = (kind) => `lifeCounter.catalog.${kind}`;
const CATALOG_MAX_AGE = 7 * 86400000;
const HOLD_MS = 450;
const REPEAT_MS = 550;
const UNDO_CHIP_MS = 5000;
const ROLL_SHOW_MS = 3800;
const LIFE_CHOICES = [20, 25, 30, 40];
const OUT_LABEL = { life: 'Out of life', commander: 'Commander damage', poison: 'Poison', concede: 'Conceded', manual: 'Knocked out', time: 'Out of time' };
const HOW_LABEL = { 'alt-win': 'Alternate win', concede: 'Concession', time: 'Time', other: 'Other', draw: 'Draw', life: 'Life', commander: 'Commander damage', poison: 'Poison' };

/** Secondary counters, in the order the player sheet shows them. */
const COUNTERS = [
  { key: 'poison', label: 'Poison', icon: 'poison' },
  { key: 'energy', label: 'Energy', icon: 'energy' },
  { key: 'experience', label: 'Experience', icon: 'experience' },
  { key: 'rad', label: 'Rad', icon: 'rad' },
  { key: 'tax', label: 'Commander casts', icon: 'commander-tax', commander: true },
  { key: 'tax2', label: 'Partner casts', icon: 'commander-tax', partner: true },
  { key: 'storm', label: 'Storm', icon: 'storm' },
  { key: 'ring', label: 'Ring tempted', icon: 'ring' },
];
const COUNTER_BY_KEY = Object.fromEntries(COUNTERS.map((c) => [c.key, c]));

const DEFAULT_PREFS = {
  format: 'commander', life: 40, count: 4, bestOf: 1,
  clock: 'off', clockPreset: 'casual25', clockMinutes: 25, timeout: false,
  planechase: false, archenemy: false, rotate: true, randomFirst: true, lastDeckId: null,
};

const queue = createGameQueue({
  storage: localStorage,
  send: (entry) => api.createDeckGame(entry.deckId, entry.body),
});

const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const landscape = window.matchMedia('(orientation: landscape)');

let root = null;
let table = null; // { game, past, rotate, meta } (LC table plus the page's own bits)
let prefs = null;
let overlay = null; // the sheet that's open: { kind, ... }
let me = null; // { username } of the signed-in user
let myDecks = null;
let nameSuggestions = []; // [{ value, deck, colors }] players met before, most often first
let catalogs = { planes: null, schemes: null }; // Map id → card, once loaded
let wakeLock = null;
let ticker = null;
let viewportMeta = null;
let pendingDeck = null; // /table?deck=<id>
let cmdMode = null; // { target: playerId, which: { [sourceId]: 0 | 1 } } commander damage being entered
let swapMode = null; // { first: playerId | null }
let spin = null; // the first-player spin while it runs
let chosen = null; // { p, until } who was just picked to go first
const rollFx = new Map(); // playerId → { kind, value, at }
let hubRoll = null; // { kind, value, at } a roll that's nobody's in particular
const pend = new Map(); // playerId → timer: a life change still coalescing
let undoChipTimer = null;
let record = null; // { deckId, text } the end screen's record against these opponents
let suggestTimer = null;
let searchResults = null; // { q, cards, slot } commander search in the player sheet (slot 1: the partner)
let popular = []; // the most played commanders, for the picker before typing
let tableDecks = []; // [{ value, colors }] decks played against before, most often first
const cardInfo = new Map(); // lowercased card name → { colors, art } seen in a search or a pick
let spinAfterSheet = false; // pick a first player once the settings sheet closes
let swallowClick = false; // the tap that skipped the spin isn't also a tap on the table

const escapeHtml = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const readJson = (key, fallback) => {
  try {
    const v = JSON.parse(localStorage.getItem(key) || 'null');
    return v ?? fallback;
  } catch {
    return fallback;
  }
};
const writeJson = (key, value) => {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full or blocked: the game still plays, it just won't survive a reload
  }
};
const clockLabel = (ms) => {
  const s = Math.max(0, Math.ceil(Math.abs(ms) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return `${ms < 0 ? '−' : ''}${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${sec}`;
};
const signed = (d) => (d > 0 ? `+${d}` : `−${-d}`);
/** Scryfall's art crop for a card image URL from the database. */
const artCrop = (url) => (url ? url.replace(/\/(normal|large|small|png)\//, '/art_crop/').replace(/\.png(\?|$)/, '.jpg$1') : null);
/** A URL safe inside url('...') in a style attribute. */
const cssUrl = (url) => String(url).replace(/['"()\s\\]/g, (c) => `%${c.charCodeAt(0).toString(16).padStart(2, '0')}`);
/** Art set by earlier versions from Scryfall's API, which some browsers refuse as a background: looked up again. */
const staleArt = (url) => /api\.scryfall\.com/.test(String(url || ''));
/** WUBRG letters from any color list ('B, G, U, W', 'wubg', ['W']). */
const wubrg = (colors) => {
  const set = new Set(String(Array.isArray(colors) ? colors.join('') : colors || '').toUpperCase());
  return ['W', 'U', 'B', 'R', 'G'].filter((c) => set.has(c)).join('');
};
const vibrate = (ms) => {
  try {
    navigator.vibrate?.(ms);
  } catch {
    // Not allowed before a tap, or not supported
  }
};

// ── Preferences: what a new table starts from ────────────────────────────────────────────

function loadPrefs() {
  const saved = readJson(PREFS_KEY, null);
  if (saved) return { ...DEFAULT_PREFS, ...saved, clock: saved.clock === 'chess' ? 'chess' : 'off' };
  // The first version kept its settings with the setup screen
  const old = readJson(OLD_SETUP_KEY, null);
  if (!old) return { ...DEFAULT_PREFS };
  return {
    ...DEFAULT_PREFS,
    format: LC.PRESETS[old.format] ? old.format : 'commander',
    life: Number(old.life) || 40,
    count: Number(old.count) || 4,
    bestOf: old.bestOf === 3 ? 3 : 1,
    clock: old.clock === 'chess' ? 'chess' : 'off',
    clockMinutes: Number(old.clockMinutes) || 25,
    rotate: old.rotate !== false,
    randomFirst: old.randomFirst !== false,
  };
}
const savePrefs = () => writeJson(PREFS_KEY, prefs);

function clockSetup() {
  if (prefs.clock !== 'chess') return { mode: prefs.clock, budgetMs: prefs.clockMinutes * 60000 };
  const preset = LC.CLOCK_PRESETS[prefs.clockPreset];
  return {
    mode: 'chess',
    budgetMs: preset ? preset.budgetMs : prefs.clockMinutes * 60000,
    incrementMs: preset ? preset.incrementMs : 0,
    timeout: !!prefs.timeout,
  };
}

function configFromPrefs() {
  return LC.configFor(prefs.format, {
    startingLife: prefs.life,
    bestOf: prefs.format === '2hg' ? 1 : prefs.bestOf,
    planechase: prefs.planechase,
    archenemy: prefs.archenemy,
  });
}

// ── Building tables ──────────────────────────────────────────────────────────────────────

/** Card ids for a new plane or scheme deck (joke and event planes left out). */
function deckIds(kind) {
  const cat = catalogs[kind];
  if (!cat) return [];
  return [...cat.values()].filter((c) => !c.event).map((c) => c.id);
}

function playerSeed(p) {
  const { id, name, color, art, art2, deck, me: isMe, partner, archenemy } = p;
  return { id, name, color, art, art2, deck, me: isMe, partner, archenemy };
}

/** Players for a table of `count`, keeping who's there and adding fresh seats. */
function seatPlayers(players, count) {
  const list = [...players];
  // You keep your seat when the table gets smaller
  const mine = list.findIndex((p) => p.me);
  if (mine >= count) list.splice(count - 1, 0, list.splice(mine, 1)[0]);
  const out = list.slice(0, count).map(playerSeed);
  const used = new Set(out.map((p) => p.id));
  const colorsUsed = new Set(out.map((p) => p.color));
  for (let k = 1; out.length < count; k++) {
    const id = `p${k}`;
    if (used.has(id)) continue;
    used.add(id);
    const color = LC.PLAYER_COLOR_KEYS.find((c) => !colorsUsed.has(c)) || LC.PLAYER_COLOR_KEYS[k % 8];
    colorsUsed.add(color);
    out.push({ id, name: prefs.format === '2hg' ? `Team ${out.length + 1}` : `Player ${out.length + 1}`, color });
  }
  if (!out.some((p) => p.me)) out[0].me = true;
  return out;
}

function buildGame(players) {
  const config = configFromPrefs();
  const list = players.map((p) => ({ ...p, archenemy: config.archenemy ? !!p.archenemy : false }));
  if (config.archenemy && !list.some((p) => p.archenemy)) {
    // Someone other than you plays the archenemy unless you say otherwise
    (list.find((p) => !p.me) || list[0]).archenemy = true;
  }
  return LC.newGame({ config, players: list, clock: clockSetup(), planes: deckIds('planes'), schemes: deckIds('schemes') }, { at: Date.now() });
}

/** Start playing a game: fresh undo history, random first player if wanted. */
function startTable(game, { spinFirst = prefs.randomFirst } = {}) {
  table = { ...LC.newTable(game), rotate: prefs.rotate, meta: { deckFormat: table?.meta?.deckFormat || null } };
  overlay = null;
  cmdMode = null;
  swapMode = null;
  record = null;
  rollFx.clear();
  save();
  render();
  if (spinFirst && !game.firstPlayer) startSpin();
  fillOpponentColors();
  fillVariantDecks();
}

/** Nothing has happened yet but who goes first and dice: settings can change without losing anything. */
function pristine(g = table?.game) {
  return !!g && !g.result && !g.log.some((e) => !['first', 'turn', 'roll', 'swap', 'planar', 'plane'].includes(e.k));
}

/** A table of the same people with the settings as they are now (fresh life). */
function rebuild({ count = table.game.players.length, spinFirst } = {}) {
  startTable(buildGame(seatPlayers(table.game.players, count)), { spinFirst: spinFirst ?? (prefs.randomFirst && !table.game.firstPlayer) });
}

function newDefaultTable() {
  const players = seatPlayers([{ id: 'p1', name: me?.username || 'You', color: 'blue', me: true }], prefs.count);
  startTable(buildGame(players));
}

// ── Remote data ──────────────────────────────────────────────────────────────────────────

async function loadMe() {
  me = readJson(ME_KEY, null);
  try {
    const { user } = await api.getProfile();
    me = { username: user.username };
    writeJson(ME_KEY, me);
    // A default "You" seat takes the real name
    const mine = table && LC.mePlayer(table.game);
    if (mine && mine.name === 'You' && pristine()) {
      quietly({ type: 'player', p: mine.id, patch: { name: me.username } });
      updateSeats();
    }
  } catch {
    // Offline: the remembered name will do
  }
}

async function loadMyDecks() {
  myDecks = readJson(DECKS_KEY, null);
  try {
    const decks = await api.getDecks();
    const list = (Array.isArray(decks) ? decks : decks.decks || []).filter((d) => !/cube/i.test(d.format || ''));
    myDecks = list.map((d) => ({ id: d.id, name: d.name, format: d.format, image: d.preview_image || null }));
    writeJson(DECKS_KEY, myDecks);
  } catch {
    // Offline: the remembered list will do
  }
  if (overlay?.kind === 'player' || overlay?.kind === 'over') renderOverlay();
}

async function loadNameSuggestions() {
  try {
    const { suggestions } = await api.suggestOpponents('', 'name');
    nameSuggestions = suggestions.map((s) => ({ value: s.value, deck: s.deck || '', colors: s.colors || '' }));
    if (overlay?.kind === 'player') renderOverlay();
  } catch {
    // Suggestions are a convenience
  }
}

/** Commanders for the picker before anything is typed: the most played, and those met before. */
async function loadPickerSuggestions() {
  const saved = readJson(POPULAR_KEY, null);
  if (saved?.cards) popular = saved.cards;
  try {
    if (!saved || Date.now() - (saved.at || 0) > CATALOG_MAX_AGE) {
      const { cards } = await api.getPopularCommanders(18);
      popular = cards || [];
      writeJson(POPULAR_KEY, { at: Date.now(), cards: popular });
    }
    const { suggestions } = await api.suggestOpponents('', 'deck');
    tableDecks = suggestions.map((s) => ({ value: s.value, colors: s.colors || '' }));
  } catch {
    // Offline: what's remembered will do
  }
  for (const c of popular) cardInfo.set(c.name.toLowerCase(), { colors: c.colors, art: c.art_crop_url });
  if (overlay?.kind === 'player') renderSearchResults();
}

/** The commanders each opponent last sat down with, by name, so they come back with them. */
const opponentMemory = () => readJson(OPPONENTS_KEY, {});
const { placeholderName } = LC;

function rememberOpponent(pid) {
  const p = table && LC.playerById(table.game, pid);
  if (!p || p.me || !p.deck?.name || placeholderName(p.name)) return;
  const all = opponentMemory();
  all[p.name.toLowerCase()] = { deck: p.deck, art: p.art || null, art2: p.art2 || null, partner: !!p.partner, at: Date.now() };
  const keys = Object.keys(all).sort((a, b) => all[b].at - all[a].at);
  for (const k of keys.slice(80)) delete all[k];
  writeJson(OPPONENTS_KEY, all);
}

/** Seat a player with the commanders they had last time: remembered here, or from the play log. */
function recallOpponent(pid, { force = false } = {}) {
  const p = table && LC.playerById(table.game, pid);
  if (!p || p.me || (p.deck && !force) || placeholderName(p.name)) return false;
  const known = opponentMemory()[p.name.toLowerCase()];
  if (known?.deck?.name) {
    quietly({ type: 'player', p: pid, patch: { deck: known.deck, art: known.art, art2: known.art2 || null, partner: !!known.partner } });
    if (!known.art || staleArt(known.art) || (known.partner && !known.art2)) seatCommander(pid, null, { refresh: true });
    return true;
  }
  const met = nameSuggestions.find((x) => x.value.toLowerCase() === p.name.toLowerCase());
  if (met?.deck) {
    seatCommander(pid, met.deck, { colors: met.colors, slot: 0, single: true });
    return true;
  }
  return false;
}

/**
 * Art and colors for commanders known only by name, from our card data (POST /api/cards/commander-art).
 * Names already known or already asked about aren't asked again.
 */
const artAsked = new Map(); // lowercased name → the lookup (a promise), so callers share one request
async function resolveArt(names) {
  const list = [...new Set(names.filter(Boolean))];
  const known = (n) => !!cardInfo.get(n.toLowerCase())?.art;
  const want = list.filter((n) => !known(n) && !artAsked.has(n.toLowerCase()));
  if (want.length) {
    const lookup = api.getCommanderArt(want).then(({ cards }) => {
      for (const n of want) {
        const c = cards?.[n];
        if (!c?.art_crop_url) continue;
        cardInfo.set(n.toLowerCase(), { name: c.name, colors: c.colors, art: c.art_crop_url });
        cardInfo.set(c.name.toLowerCase(), { name: c.name, colors: c.colors, art: c.art_crop_url });
      }
    }).catch(() => {
      // Offline: ask again next time
      for (const n of want) artAsked.delete(n.toLowerCase());
    });
    for (const n of want) artAsked.set(n.toLowerCase(), lookup);
  }
  // Wait for this lookup and any already under way for these names
  const pending = list.filter((n) => !known(n)).map((n) => artAsked.get(n.toLowerCase())).filter(Boolean);
  if (!pending.length) return false;
  await Promise.all(pending);
  return list.some(known);
}

/** Give every seated opponent without art (or with art that won't show) their commanders' art. */
async function fillArt() {
  if (!table) return;
  const lacking = table.game.players.filter((p) => !p.me && p.deck?.name && (!p.art || staleArt(p.art) || staleArt(p.art2) || (p.partner && LC.commanderNames(p).length > 1 && !p.art2)));
  for (const p of lacking) seatCommander(p.id, null, { refresh: true });
  const mine = LC.mePlayer(table.game);
  if (mine?.deck?.id && (!mine.art || staleArt(mine.art)) && myDecks?.some((d) => String(d.id) === String(mine.deck.id))) seatMyDeck(mine.id, mine.deck.id);
}

/** Suggestion tiles without art get it once it's looked up. */
let tilesLacking = [];
function fillTileArt() {
  const names = tilesLacking;
  tilesLacking = [];
  if (names.length) resolveArt(names).then((found) => found && overlay?.kind === 'player' && renderSearchResults());
}

/** Plane or scheme cards: from storage, refreshed from the server now and then. */
async function loadCatalog(kind) {
  const saved = readJson(CATALOG_KEY(kind), null);
  if (saved?.cards) catalogs[kind] = new Map(saved.cards.map((c) => [c.id, c]));
  if (saved?.cards && Date.now() - (saved.at || 0) < CATALOG_MAX_AGE) return catalogs[kind];
  try {
    const { cards } = await api.getVariantCards(kind);
    const slim = cards.map(({ id, name, type_line, oracle_text, phenomenon, ongoing, event, image_url, art_crop_url }) => ({ id, name, type_line, oracle_text, phenomenon, ongoing, event, image_url, art_crop_url }));
    catalogs[kind] = new Map(slim.map((c) => [c.id, c]));
    writeJson(CATALOG_KEY(kind), { at: Date.now(), cards: slim });
  } catch {
    // Offline with nothing saved: the variant waits for a connection
  }
  return catalogs[kind];
}

/** A game started before its plane or scheme cards had loaded gets its deck once they have. */
async function fillVariantDecks() {
  const g = table?.game;
  if (!g) return;
  let changed = false;
  if (g.config.planechase) {
    changed = !catalogs.planes;
    await loadCatalog('planes');
    if (table?.game.planechase && !table.game.planechase.deck.length && catalogs.planes) {
      quietly({ type: 'deck', kind: 'planes', cards: LC.shuffle(deckIds('planes')) });
      changed = true;
    }
  }
  if (LC.archenemyOf(g)) {
    changed = changed || !catalogs.schemes;
    await loadCatalog('schemes');
    if (table?.game.schemes && !table.game.schemes.deck.length && catalogs.schemes) {
      quietly({ type: 'deck', kind: 'schemes', cards: LC.shuffle(deckIds('schemes')) });
      changed = true;
    }
  }
  if (changed && table) {
    updateSeats();
    renderOverlay();
  }
}

/** Opponent decks typed in without colors: look them up once. */
async function fillOpponentColors() {
  if (!table) return;
  for (const p of table.game.players) {
    if (p.me || !p.deck?.name || p.deck.colors) continue;
    try {
      const { suggestions } = await api.suggestOpponents(p.deck.name, 'deck');
      const colors = suggestions.find((s) => s.value.toLowerCase() === p.deck.name.toLowerCase())?.colors;
      if (colors && table) quietly({ type: 'player', p: p.id, patch: { deck: { ...p.deck, colors } } });
    } catch {
      return; // Offline: the panel keeps its neutral background
    }
  }
}

/** Set a player up with one of my decks: its name, commander colors, art and partners. */
async function seatMyDeck(pid, deckId) {
  const deck = myDecks?.find((d) => String(d.id) === String(deckId));
  if (!deck || !table) return;
  quietly({ type: 'player', p: pid, patch: { me: true, deck: { id: deck.id, name: deck.name, colors: '' }, art: artCrop(deck.image), partner: false } });
  table.meta = { ...table.meta, deckFormat: deck.format || null };
  prefs.lastDeckId = deck.id;
  savePrefs();
  render();
  try {
    const { deck: full } = await api.getDeck(deck.id);
    const commanders = (full.cards || []).filter((c) => c.is_commander && (c.board_type || 'mainboard') === 'mainboard');
    const names = [...new Set(commanders.map((c) => c.name))];
    const cards = commanders.length ? commanders : (full.cards || []).filter((x) => x.board_type !== 'maybeboard');
    const colors = wubrg(cards.map((c) => c.color_identity || '').join(''));
    const art = commanders.find((c) => c.image_url)?.image_url;
    const art2 = names.length >= 2 ? commanders.find((c) => c.name === names[1] && c.image_url)?.image_url : null;
    const p = table && LC.playerById(table.game, pid);
    if (!p || p.deck?.id !== deck.id) return;
    quietly({ type: 'player', p: pid, patch: {
      deck: { id: deck.id, name: deck.name, colors, ...(names.length ? { commanders: names.slice(0, 2) } : {}) },
      partner: names.length >= 2, art2: art2 ? artCrop(art2) : null, ...(art ? { art: artCrop(art) } : {}),
    } });
    render();
  } catch {
    // Offline: name and cover art are enough
  }
}

/**
 * Seat an opponent with a commander (or deck) by name; slot 1 is the partner. The panel takes the
 * card's art (the partner's on the other half) and the commanders' colors; the logged deck is the
 * commanders' names together. Art comes from what the pick carried, or is looked up by name in our
 * card data; the colors-only gradient is for names nothing matches. refresh: look the current
 * commanders up again (name null).
 */
async function seatCommander(pid, name, { colors = '', art = null, slot = 0, single = false, refresh = false } = {}) {
  const before = table && LC.playerById(table.game, pid);
  if (!before) return;
  let list;
  if (refresh) list = LC.commanderNames(before);
  else {
    const clean = String(name || '').trim();
    if (clean && (art || colors)) cardInfo.set(clean.toLowerCase(), { ...cardInfo.get(clean.toLowerCase()), ...(colors ? { colors } : {}), ...(art ? { art } : {}) });
    const names = single ? [] : LC.commanderNames(before);
    names[slot] = clean;
    if (slot === 0 && single) names.length = 1;
    list = (before.partner && !single ? names.slice(0, 2) : names.slice(0, 1)).filter(Boolean);
  }
  let applied = null;
  const apply = () => {
    const p = LC.playerById(table.game, pid);
    const infos = list.map((n) => cardInfo.get(n.toLowerCase()) || null);
    // "krenko" typed in becomes Krenko, Mob Boss; a deck's own name stays as it is
    const shown = list.map((n, i) => (infos[i]?.name && infos[i].name.toLowerCase().startsWith(n.toLowerCase()) ? infos[i].name : n));
    const keep = (i) => {
      const was = i ? p.art2 : p.art;
      return LC.commanderNames(p)[i] === shown[i] && !staleArt(was) ? was : null;
    };
    const patch = shown.length
      ? {
        deck: { name: shown.join(' & '), colors: wubrg(infos.map((x) => x?.colors || '').join('')) || (p.deck?.name === shown.join(' & ') ? p.deck.colors : ''), commanders: shown },
        art: infos[0]?.art || keep(0),
        art2: shown[1] ? infos[1]?.art || keep(1) : null,
      }
      : { deck: null, art: null, art2: null };
    if (single) patch.partner = false;
    quietly({ type: 'player', p: pid, patch });
    applied = shown.join('|');
    rememberOpponent(pid);
    render();
  };
  apply();
  if (!(await resolveArt(list))) return;
  const now = table && LC.playerById(table.game, pid);
  if (now && LC.commanderNames(now).join('|') === applied) apply();
}

function searchCommanders(q, slot = 0) {
  clearTimeout(suggestTimer);
  const query = q.trim();
  if (query.length < 2) {
    searchResults = null;
    return renderSearchResults();
  }
  suggestTimer = setTimeout(async () => {
    try {
      const { cards } = await api.searchCards(query, 12, 'Legendary');
      searchResults = { q: query, slot, cards: (cards || []).filter((c) => c.art_crop_url) };
    } catch {
      searchResults = { q: query, slot, cards: [], offline: true };
    }
    renderSearchResults();
  }, 200);
}

// ── Saving and acting ────────────────────────────────────────────────────────────────────

function save() {
  if (!table) return writeJson(TABLE_KEY, null);
  // Undo steps are kept, but not so many they fill storage
  writeJson(TABLE_KEY, { ...table, past: table.past.slice(-25) });
}

/** Apply an action the player made (an undo step). */
function act(action) {
  if (!table) return false;
  const before = table.game;
  table = { ...LC.dispatch(table, { ...action, at: Date.now() }), rotate: table.rotate, meta: table.meta };
  if (table.game === before) return false;
  save();
  afterChange(before, action);
  return true;
}

/** Apply a setup change (names, decks, variant decks) without an undo step. */
function quietly(action) {
  if (!table) return;
  const game = LC.reduce(table.game, { ...action, at: Date.now() });
  if (game === table.game) return;
  table = { ...table, game };
  save();
}

function doUndo() {
  if (!table || !LC.canUndo(table)) return;
  const before = table.game;
  table = { ...LC.undo(table), rotate: table.rotate, meta: table.meta };
  for (const t of pend.values()) clearTimeout(t);
  pend.clear();
  save();
  afterChange(before, { type: 'undo' });
}

function afterChange(before, action) {
  const g = table.game;
  const ended = !before.result && g.result;
  const reopened = before.result && !g.result;
  showUndoChip();
  // Commander damage that knocks its target out ends the entry: the knock-out shows
  if (cmdMode && LC.playerById(g, cmdMode.target)?.out) cmdMode = null;
  if (ended) {
    cmdMode = null;
    swapMode = null;
    overlay = null;
    record = null;
    vibrate([60, 40, 120]);
    autoLog();
    // Let the knock-out and the winner's moment play before the end screen comes up
    const id = g.id;
    setTimeout(() => {
      if (table?.game.id === id && table.game.result && !overlay) openSheet({ kind: 'over' });
    }, reduceMotion.matches ? 0 : 1500);
  } else if (reopened) {
    if (overlay?.kind === 'over' || overlay?.kind === 'sideboard') overlay = null;
    retractLog(before.id);
  }
  // Monarch and Initiative fly to their new holder
  for (const flag of ['monarch', 'initiative']) {
    if (g[flag] && g[flag] !== before[flag] && action.type !== 'undo') flyFlag(flag, before[flag], g[flag]);
  }
  // Seats moving, knock-outs and the end change the board; everything else updates in place
  const outs = (s) => s.players.map((p) => `${p.id}:${p.out ? p.out.reason : ''}`).join();
  if (outs(before) !== outs(g) || ended || reopened || action.type === 'swap' || before.players.length !== g.players.length) render();
  else {
    updateSeats();
    if (g.active !== before.active && !reduceMotion.matches) sweepTurn(g.active);
    renderOverlay();
  }
}

// ── The table ────────────────────────────────────────────────────────────────────────────

function enterTable() {
  document.body.classList.add('lc-playing');
  if (!viewportMeta) {
    viewportMeta = document.querySelector('meta[name="viewport"]');
    viewportMeta.dataset.normal = viewportMeta.content;
  }
  viewportMeta.content = 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover';
  if (!wakeLock) requestWakeLock();
  if (!ticker) ticker = setInterval(tick, 500);
}

function leaveTable() {
  document.body.classList.remove('lc-playing');
  if (viewportMeta) viewportMeta.content = viewportMeta.dataset.normal;
  releaseWakeLock();
  clearInterval(ticker);
  ticker = null;
}

async function requestWakeLock() {
  if (!('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener?.('release', () => {
      wakeLock = null;
    });
  } catch {
    // Not allowed (battery saver, no permission): the screen may sleep
  }
}

function releaseWakeLock() {
  wakeLock?.release?.().catch(() => {});
  wakeLock = null;
}

function rotationOf(pid) {
  if (!table || table.rotate === false) return 0;
  const i = LC.indexOf(table.game, pid);
  return LC.seatLayout(table.game.players.length, { landscape: landscape.matches }).cells[i]?.rotate || 0;
}

/** The panel's background: commander art under a scrim, or a muted gradient of the deck's colors. */
function backgroundStyle(p) {
  const tones = LC.identityTones(p.deck?.colors);
  const a = tones[0];
  const b = tones[tones.length - 1];
  const c = tones[Math.floor(tones.length / 2)];
  // Plain CSS: escaped where it goes into HTML (attr()), set as it is through the DOM (updateSeats)
  return `--t1:${a};--t2:${c};--t3:${b}${p.art ? `;--art:url('${cssUrl(p.art)}')` : ''}${p.art && p.art2 ? `;--art2:url('${cssUrl(p.art2)}')` : ''}`;
}

/** backgroundStyle for a style attribute written as HTML. */
function attr(css) {
  return escapeHtml(css);
}

function pill(content, attrs = '', cls = '') {
  return `<button type="button" class="lc-pill ${cls}" ${attrs}>${content}</button>`;
}

function leftPills(p, g) {
  const cfg = g.config;
  const out = [];
  if (cfg.commanderDamageToLose) {
    const worst = LC.worstCommanderDamage(p);
    out.push(pill(`${icon(worst ? 'commander-damage-filled' : 'commander-damage')}${worst ? `<b>${worst}</b>` : ''}`,
      `data-lc-cmd-mode="${p.id}" aria-label="Commander damage to ${escapeHtml(p.name)}"`, worst >= cfg.commanderDamageToLose - 5 ? 'is-danger' : ''));
  }
  for (const c of COUNTERS) {
    const v = p.counters[c.key];
    if (!v) continue;
    const shown = c.key === 'tax' || c.key === 'tax2' ? `+${v * 2}` : v;
    const danger = c.key === 'poison' && v >= cfg.poisonToLose - 3;
    out.push(pill(`${icon(c.key === 'poison' ? 'poison-filled' : c.icon)}<b>${shown}</b>`, `data-lc-player="${p.id}" aria-label="${c.label} ${v}"`, danger ? 'is-danger' : ''));
  }
  if (p.archenemy && g.schemes) {
    const n = g.schemes.ongoing.length;
    out.push(pill(`${icon('scheme')}${n ? `<b>${n}</b>` : ''}`, `data-lc-scheme aria-label="Schemes"`, 'is-scheme'));
  }
  return out.join('');
}

function rightPills(p, g) {
  const out = [];
  if (g.monarch === p.id) out.push(`<span class="lc-flag" data-flag="monarch" title="The Monarch">${icon('monarch-filled')}</span>`);
  if (g.initiative === p.id) out.push(`<span class="lc-flag" data-flag="initiative" title="The Initiative">${icon('initiative-filled')}</span>`);
  if (p.blessing) out.push(`<span class="lc-flag" title="City's blessing">${icon('city-blessing-filled')}</span>`);
  if (p.archenemy) out.push(`<span class="lc-flag lc-flag-arch" title="Archenemy">${icon('archenemy')}</span>`);
  return out.join('');
}

function clockPill(p, g) {
  const now = Date.now();
  const active = g.active === p.id && !g.result;
  if (LC.tracksTurns(g)) {
    const t = LC.clockTimes(g, now)[p.id];
    const low = t.remaining < 60000;
    return `<span class="lc-clock${low ? ' is-danger' : ''}${active && g.clock.since != null ? ' is-running' : ''}" data-clock="${p.id}">${icon(g.clock.incrementMs ? 'blitz' : 'chess-clock')}<b>${clockLabel(t.remaining)}</b></span>`;
  }
  return '';
}

function historyHtml(p, g) {
  let entries = LC.lifeHistory(g, p.id, 4);
  // The change still being tapped in floats by the number; it joins the column when it settles
  if (pend.has(p.id)) entries = entries.slice(0, -1);
  return entries.slice(-3).map((e) => `<li><s>${e.from}</s><em class="${e.d < 0 ? 'is-loss' : 'is-gain'}">${signed(e.d)}</em></li>`).join('');
}

function currentDelta(p, g) {
  if (!pend.has(p.id)) return 0;
  for (let j = g.log.length - 1; j >= Math.max(0, g.log.length - 8); j--) {
    const e = g.log[j];
    if (e.k === 'life' && e.p === p.id) return e.d;
  }
  return 0;
}

function nameBar(p, g) {
  const active = g.active === p.id && !g.result && !p.out;
  const names = LC.commanderNames(p);
  const cmdr = names.length > 1 ? names.map(shortName).join(' & ') : names[0] || '';
  return `<button type="button" class="lc-name" data-lc-player="${p.id}" aria-label="${escapeHtml(p.name)}${cmdr ? ` (${escapeHtml(cmdr)})` : ''}: name, deck and counters">
      ${p.me ? '<span class="lc-me-dot" aria-hidden="true"></span>' : ''}<span class="lc-name-text"><span>${escapeHtml(p.name)}</span>${cmdr ? `<small class="lc-name-cmdr">${escapeHtml(cmdr)}</small>` : ''}</span></button>${chooseHtml(p, g)}
    ${active ? `<button type="button" class="lc-pass" data-lc-pass aria-label="Stop ${escapeHtml(p.name)}'s clock and start the next player's">Pass</button>` : ''}`;
}

/** A seat nobody has chosen a commander (or, for me, a deck) for says so, facing that player. */
function chooseHtml(p, g) {
  if (g.result || p.out || swapMode || cmdMode) return '';
  let label = '';
  let ico = 'commander';
  if (p.me) {
    if (p.deck || !myDecks?.length) return '';
    label = 'Choose your deck';
    ico = 'deck';
  } else if (g.config.commanderDamageToLose) {
    const names = LC.commanderNames(p);
    if (!names.length) label = 'Choose commander';
    else if (p.partner && names.length < 2) {
      label = 'Choose partner';
      ico = 'partner';
    }
  }
  if (!label) return '';
  const slot = label === 'Choose partner' ? 1 : 0;
  const [verb, ...rest] = label.split(' ');
  return `<button type="button" class="lc-choose" data-lc-choose="${p.id}" data-slot="${slot}" aria-label="${label}">${icon(ico)}<span><span class="lc-choose-verb">${verb} </span>${rest.join(' ')}</span></button>`;
}

/** A commander's short name for tight spaces: "Thrasios" for "Thrasios, Triton Hero". */
const shortName = (name) => String(name || '').split(/,| \/\/ /)[0].trim();

function coverHtml(p, g) {
  const now = Date.now();
  if (swapMode) {
    return `<button type="button" class="lc-cover lc-swap${swapMode.first === p.id ? ' is-picked' : ''}" data-lc-swap-pick="${p.id}">
      ${icon('swap-seats')}<span>${swapMode.first === p.id ? 'Now tap the seat to swap with' : swapMode.first ? 'Swap here' : 'Tap a seat to move'}</span></button>`;
  }
  if (cmdMode && !g.result) {
    const target = LC.playerById(g, cmdMode.target);
    if (!target) return '';
    if (p.id === target.id) {
      return `<div class="lc-cover lc-cmd-self">${icon('commander-damage-filled')}<strong>Commander damage to you</strong>
        <span>Tap ± on the panel of the commander that hit you</span>
        <button type="button" class="lc-btn-light" data-lc-cmd-done>${icon('check')} Done</button></div>`;
    }
    const which = cmdMode.which?.[p.id] || 0;
    const dmg = LC.commanderDamage(target, p.id, which);
    const names = LC.commanderNames(p);
    const partnerChips = p.partner ? `<span class="lc-cmd-which">${[0, 1].map((i) => `<button type="button" class="lc-chip-dark${which === i ? ' is-on' : ''}" data-lc-cmd-which="${i}" data-p="${p.id}"><span>${escapeHtml(shortName(names[i]) || (i ? '2nd' : '1st'))}</span> <b>${LC.commanderDamage(target, p.id, i)}</b></button>`).join('')}</span>`
      : names[0] ? `<span class="lc-cmd-src">${escapeHtml(shortName(names[0]))}</span>` : '';
    return `<div class="lc-cover lc-cmd">
      <span class="lc-cmd-title">${icon('commander-damage')} to ${escapeHtml(target.name)}</span>
      <strong class="lc-cmd-num${dmg >= g.config.commanderDamageToLose - 5 ? ' is-danger' : ''}">${dmg}</strong>
      ${partnerChips}</div>`;
  }
  if (p.out) {
    // Undo only for the knock-out that just happened; earlier ones bring the player back instead
    const last = [...g.log].reverse().find((e) => e.k !== 'end');
    const lastIsMine = LC.canUndo(table) && last?.k === 'out' && last.p === p.id;
    const by = p.out.by ? LC.playerById(g, p.out.by) : null;
    return `<div class="lc-cover lc-ko">${icon('ko', 'lc-ko-icon')}<strong>${escapeHtml(LC.koLine(p))}</strong>
      <span>${OUT_LABEL[p.out.reason] || 'Out'}${by ? ` · ${escapeHtml(by.name)}` : ''}</span>
      ${lastIsMine ? `<button type="button" class="lc-btn-light" data-lc-undo>${icon('undo')} Undo</button>` : `<button type="button" class="lc-btn-light" data-lc-revive="${p.id}">${icon('undo')} Bring back</button>`}</div>`;
  }
  const winners = g.result ? g.result.winners || (g.result.winner ? [g.result.winner] : []) : [];
  if (winners.includes(p.id)) return `<div class="lc-cover lc-win"><strong>${icon('trophy')} ${winners.length > 1 ? 'Winners' : 'Winner'}</strong></div>`;
  const roll = rollFx.get(p.id);
  if (roll && now - roll.at < ROLL_SHOW_MS) return rollHtml(roll);
  if (chosen?.p === p.id && now < chosen.until) return `<div class="lc-cover lc-tag"><strong>${icon('first-player')} Goes first</strong></div>`;
  return '';
}

function rollHtml(roll) {
  const label = roll.kind === 'coin' ? (roll.value === 'heads' ? 'Heads' : 'Tails') : roll.value;
  return `<div class="lc-cover lc-rollfx lc-roll-${roll.kind}" aria-live="polite">
    <span class="lc-roll-die">${icon(roll.kind === 'coin' ? 'coin' : roll.kind)}</span>
    <strong class="lc-roll-value${roll.best ? ' is-best' : ''}">${escapeHtml(label)}</strong>${roll.best ? '<small>Highest</small>' : ''}</div>`;
}

function seatClasses(p, g) {
  const winners = g.result ? g.result.winners || (g.result.winner ? [g.result.winner] : []) : [];
  return [
    'lc-seat',
    p.out ? 'is-out' : '',
    g.active === p.id && !g.result && !p.out ? 'is-active' : '',
    winners.includes(p.id) ? 'is-winner' : '',
    p.art ? 'has-art' : '',
    p.art && p.art2 ? 'has-art2' : '',
    cmdMode?.target === p.id ? 'is-cmd-target' : '',
    cmdMode && cmdMode.target !== p.id && !g.result ? 'is-cmd-source' : '',
    spin?.at === p.id ? 'is-spin' : '',
    chosen?.p === p.id && Date.now() < chosen.until ? 'is-chosen' : '',
  ].filter(Boolean).join(' ');
}

function seatHtml(p, cell, g) {
  return `<section class="${seatClasses(p, g)}" data-seat="${p.id}" style="grid-area:${cell.row + 1} / ${cell.col + 1} / span ${cell.rowSpan} / span ${cell.colSpan};${attr(backgroundStyle(p))}">
    <div class="lc-face" data-rot="${cell.rotate}">
      <div class="lc-bg" aria-hidden="true"></div>
      <div class="lc-bg2" aria-hidden="true"></div>
      <button type="button" class="lc-zone lc-minus" data-lc-life="-1" data-p="${p.id}" aria-label="${escapeHtml(p.name)}: lose life"><span class="lc-glyph">${icon('minus')}</span></button>
      <button type="button" class="lc-zone lc-plus" data-lc-life="1" data-p="${p.id}" aria-label="${escapeHtml(p.name)}: gain life"><span class="lc-glyph">${icon('plus')}</span></button>
      <div class="lc-info">
        <div class="lc-pills lc-pills-l" data-part="left">${leftPills(p, g)}</div>
        <div class="lc-pills lc-pills-r" data-part="right">${rightPills(p, g)}</div>
        <div class="lc-top" data-part="clock">${clockPill(p, g)}</div>
        <div class="lc-center">
          <div class="lc-life"><span class="lc-num" aria-live="polite">${p.life}</span><span class="lc-delta" data-part="delta"></span></div>
          <ol class="lc-hist" data-part="hist" aria-label="Earlier totals">${historyHtml(p, g)}</ol>
        </div>
        <div class="lc-bottom" data-part="name">${nameBar(p, g)}</div>
      </div>
      <div class="lc-cover-host" data-part="cover">${coverHtml(p, g)}</div>
    </div>
    <div class="lc-flash" aria-hidden="true"></div>
  </section>`;
}

function hubHtml() {
  const g = table.game;
  const now = Date.now();
  const bits = [];
  bits.push(`<button type="button" class="lc-hub" data-lc-menu aria-label="Table menu: dice, players and settings">${icon('menu')}</button>`);
  if (g.matchId) {
    const score = LC.matchScore(g);
    bits.push(`<span class="lc-hub-pill lc-hub-score" title="Match score">${g.players.map((p) => score.wins[p.id]).join('–')}<small>G${g.gameNumber}</small></span>`);
  }
  if (g.dayNight) bits.push(`<button type="button" class="lc-hub-pill lc-hub-dn" data-lc-daynight aria-label="${g.dayNight === 'day' ? 'Day: make it night' : 'Night: make it day'}">${icon(g.dayNight === 'day' ? 'day-filled' : 'night-filled')}</button>`);
  const plane = g.planechase ? catalogs.planes?.get(LC.currentPlane(g)) : null;
  if (g.planechase) {
    bits.push(`<button type="button" class="lc-hub-plane" data-lc-plane aria-label="Planechase: ${escapeHtml(plane?.name || 'the plane deck')}"
      ${plane?.art_crop_url ? `style="--plane:url('${escapeHtml(cssUrl(plane.art_crop_url))}')"` : ''}>${icon('planechase')}<span>${escapeHtml(plane?.name || 'Planes')}</span></button>`);
  }
  const roll = hubRoll && now - hubRoll.at < ROLL_SHOW_MS ? hubRoll : null;
  return `<div class="lc-hub-row">${bits.join('')}</div>
    <button type="button" class="lc-hub-undo" data-lc-undo aria-label="Undo" ${LC.canUndo(table) ? '' : 'disabled'}>${icon('undo')}</button>
    ${roll ? `<div class="lc-hub-roll">${rollHtml(roll)}</div>` : ''}`;
}

function renderTable() {
  const g = table.game;
  const layout = LC.seatLayout(g.players.length, { landscape: landscape.matches, rotate: table.rotate !== false });
  const seats = g.players.map((p, i) => seatHtml(p, layout.cells[i], g)).join('');
  root.innerHTML = `<div class="lc-table${g.result ? ' is-over' : ''}${cmdMode ? ' is-cmd' : ''}${swapMode ? ' is-swap' : ''}" data-count="${g.players.length}"
      style="grid-template-rows:repeat(${layout.rows},1fr);grid-template-columns:repeat(${layout.cols},1fr)">
      ${seats}
      <div class="lc-hub-host">${hubHtml()}</div>
    </div>
    <div class="lc-overlay-host"></div>`;
  for (const p of g.players) {
    const delta = currentDelta(p, g);
    if (delta) setDelta(p.id, delta);
  }
  renderOverlay();
}

/** Write a part of a seat only when it changed (cheap re-renders while tapping). */
function setPart(seat, part, html) {
  const el = seat.querySelector(`[data-part="${part}"]`);
  if (el && el._html !== html) {
    el.innerHTML = html;
    el._html = html;
  }
}

function updateSeats() {
  if (!table || !root.querySelector('.lc-table')) return;
  const g = table.game;
  const tableEl = root.querySelector('.lc-table');
  tableEl.classList.toggle('is-cmd', !!cmdMode);
  tableEl.classList.toggle('is-swap', !!swapMode);
  for (const p of g.players) {
    const seat = root.querySelector(`[data-seat="${p.id}"]`);
    if (!seat) continue;
    seat.className = seatClasses(p, g);
    seat.setAttribute('style', `${seat.getAttribute('style').replace(/;--t1:.*$/, '')};${backgroundStyle(p)}`);
    const num = seat.querySelector('.lc-num');
    if (num.textContent !== String(p.life)) num.textContent = p.life;
    setPart(seat, 'left', leftPills(p, g));
    setPart(seat, 'right', rightPills(p, g));
    setPart(seat, 'clock', clockPill(p, g));
    setPart(seat, 'hist', historyHtml(p, g));
    setPart(seat, 'name', nameBar(p, g));
    setPart(seat, 'cover', coverHtml(p, g));
  }
  const hub = root.querySelector('.lc-hub-host');
  if (hub) {
    const chip = hub.querySelector('.lc-hub-undo')?.classList.contains('is-shown');
    hub.innerHTML = hubHtml();
    if (chip) hub.querySelector('.lc-hub-undo')?.classList.add('is-shown');
  }
}

function seatEl(pid) {
  return root.querySelector(`[data-seat="${pid}"]`);
}

// ── Motion ───────────────────────────────────────────────────────────────────────────────

const animate = (el, frames, opts) => (el && !reduceMotion.matches ? el.animate(frames, opts) : null);

function bump(pid, d) {
  const seat = seatEl(pid);
  if (!seat) return;
  animate(seat.querySelector('.lc-num'), [{ transform: `scale(${d < 0 ? 0.94 : 1.07})` }, { transform: 'scale(1)' }], { duration: 160, easing: 'cubic-bezier(.2,.8,.3,1)' });
  const flash = seat.querySelector('.lc-flash');
  if (!flash) return;
  flash.className = `lc-flash ${d < 0 ? 'is-loss' : 'is-gain'}`;
  flash.style.removeProperty('--from');
  animate(flash, [{ opacity: 1 }, { opacity: 0 }], { duration: 380, easing: 'ease-out' });
}

/** The floating "−3" while taps coalesce; it settles into the history column after. */
function setDelta(pid, d) {
  const el = seatEl(pid)?.querySelector('.lc-delta');
  if (!el) return;
  el.textContent = d ? signed(d) : '';
  el.className = `lc-delta${d ? ' is-on' : ''}${d < 0 ? ' is-loss' : ' is-gain'}`;
}

function holdDelta(pid) {
  clearTimeout(pend.get(pid));
  pend.set(pid, setTimeout(() => settleDelta(pid), LC.COALESCE_MS));
  setDelta(pid, currentDelta(LC.playerById(table.game, pid) || { id: pid }, table.game));
}

function settleDelta(pid) {
  const seat = seatEl(pid);
  const el = seat?.querySelector('.lc-delta');
  const done = () => {
    pend.delete(pid);
    setDelta(pid, 0);
    if (table) updateSeats();
    animate(seat?.querySelector('.lc-hist li:last-child'), [{ opacity: 0, transform: 'translateY(-40%)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: 'ease-out' });
  };
  const hist = seat?.querySelector('.lc-hist');
  if (!el || !hist || reduceMotion.matches) return done();
  const a = el.getBoundingClientRect();
  const b = hist.getBoundingClientRect();
  // Drift toward the history column (in the panel's turned frame the column is to the right)
  const anim = el.animate([{ transform: 'none', opacity: 1 }, { transform: `translate(${Math.min(60, Math.abs(b.left - a.left) / 3 || 30)}%, 60%) scale(.6)`, opacity: 0 }], { duration: 260, easing: 'ease-in' });
  anim.onfinish = done;
}

/** Commander damage flashes from the side of the table it came from. */
function flashFrom(targetId, sourceId) {
  const t = seatEl(targetId);
  const s = seatEl(sourceId);
  if (!t || !s) return;
  const a = t.getBoundingClientRect();
  const b = s.getBoundingClientRect();
  const angle = Math.atan2((b.top + b.height / 2) - (a.top + a.height / 2), (b.left + b.width / 2) - (a.left + a.width / 2)) * 180 / Math.PI + 90;
  const flash = t.querySelector('.lc-flash');
  flash.className = 'lc-flash is-hit';
  flash.style.setProperty('--from', `${angle.toFixed(0)}deg`);
  animate(flash, [{ opacity: 1 }, { opacity: 0 }], { duration: 520, easing: 'ease-out' });
}

function flyFlag(flag, fromId, toId) {
  if (reduceMotion.matches) return;
  const to = seatEl(toId);
  if (!to) return;
  const from = fromId ? seatEl(fromId) : root.querySelector('.lc-hub');
  if (!from) return;
  const a = from.getBoundingClientRect();
  const b = to.getBoundingClientRect();
  const el = document.createElement('div');
  el.className = 'lc-fly';
  el.innerHTML = icon(flag === 'monarch' ? 'monarch-filled' : 'initiative-filled');
  root.appendChild(el);
  const x0 = a.left + a.width / 2 - 24;
  const y0 = a.top + a.height / 2 - 24;
  const x1 = b.left + b.width / 2 - 24;
  const y1 = b.top + b.height / 2 - 24;
  const anim = el.animate([
    { transform: `translate(${x0}px, ${y0}px) scale(.6)`, opacity: 0 },
    { transform: `translate(${(x0 + x1) / 2}px, ${Math.min(y0, y1) - 30}px) scale(1.4)`, opacity: 1, offset: 0.5 },
    { transform: `translate(${x1}px, ${y1}px) scale(1)`, opacity: 0 },
  ], { duration: 650, easing: 'cubic-bezier(.4,0,.2,1)' });
  anim.onfinish = () => el.remove();
}

function sweepTurn(pid) {
  const seat = seatEl(pid);
  if (!seat) return;
  seat.classList.remove('is-sweep');
  void seat.offsetWidth;
  seat.classList.add('is-sweep');
}

function showUndoChip() {
  const chip = root.querySelector('.lc-hub-undo');
  if (!chip) return;
  chip.classList.add('is-shown');
  clearTimeout(undoChipTimer);
  undoChipTimer = setTimeout(() => root.querySelector('.lc-hub-undo')?.classList.remove('is-shown'), UNDO_CHIP_MS);
}

/** Pick who goes first: a highlight runs round the table and slows down (≤1.5 s; a tap skips it). */
function startSpin() {
  const g = table?.game;
  if (!g || g.result) return;
  const alive = LC.alivePlayers(g);
  const pick = LC.randomPlayer(g);
  if (!pick) return;
  if (reduceMotion.matches || alive.length < 2) return finishSpin(pick.id);
  const order = alive.map((p) => p.id);
  const steps = [];
  const start = Math.floor(Math.random() * order.length);
  // Enough steps to go round at least once and stop on the pick
  const extra = (order.indexOf(pick.id) - start + order.length) % order.length;
  const total = order.length + extra + 1;
  for (let k = 0; k < total; k++) steps.push(order[(start + k) % order.length]);
  let elapsed = 0;
  const delays = steps.map((_, k) => 45 + 190 * (k / Math.max(1, steps.length - 1)) ** 2.2);
  const scale = Math.min(1, 1400 / delays.reduce((a, b) => a + b, 0));
  spin = { at: steps[0], pick: pick.id, timers: [] };
  steps.forEach((id, k) => {
    spin.timers.push(setTimeout(() => {
      if (!spin) return;
      spin.at = id;
      for (const s of root.querySelectorAll('.lc-seat')) s.classList.toggle('is-spin', s.dataset.seat === id);
      if (k === steps.length - 1) finishSpin(pick.id);
    }, elapsed));
    elapsed += delays[k] * scale;
  });
}

function finishSpin(pid) {
  if (spin) for (const t of spin.timers) clearTimeout(t);
  spin = null;
  if (!table) return;
  act({ type: 'first', p: pid });
  // Picking a first player isn't something to offer undo for
  clearTimeout(undoChipTimer);
  root.querySelector('.lc-hub-undo')?.classList.remove('is-shown');
  chosen = { p: pid, until: Date.now() + 1800 };
  updateSeats();
  setTimeout(() => table && updateSeats(), 1900);
}

function roll(kind, pid = null) {
  const g = table.game;
  const value = kind === 'coin' ? LC.flipCoin() : LC.rollDie(kind === 'd6' ? 6 : 20);
  act({ type: 'roll', sides: kind === 'coin' ? 2 : kind === 'd6' ? 6 : 20, value: kind === 'coin' ? (value === 'heads' ? 0 : 1) : value });
  const who = pid || (g.active && !LC.playerById(g, g.active)?.out ? g.active : null);
  const fx = { kind, value, at: Date.now() };
  if (who) rollFx.set(who, fx);
  else hubRoll = fx;
  updateSeats();
  setTimeout(() => table && updateSeats(), ROLL_SHOW_MS + 50);
}

/** Everyone rolls a d20; the highest is marked (ties roll again in real life). */
function rollEveryone() {
  const at = Date.now();
  const alive = LC.alivePlayers(table.game);
  const results = alive.map((p) => ({ p, v: LC.rollDie(20) }));
  const best = Math.max(...results.map((r) => r.v));
  for (const r of results) rollFx.set(r.p.id, { kind: 'd20', value: r.v, at, best: r.v === best && results.filter((x) => x.v === best).length === 1 });
  act({ type: 'roll', sides: 20, value: best });
  updateSeats();
  setTimeout(() => table && updateSeats(), ROLL_SHOW_MS + 50);
}

function markSeen() {
  try {
    localStorage.setItem(SEEN_KEY, String(Date.now()));
  } catch {
    // Storage full: lengths may run long
  }
}

/** Coming back after a long time away: the game (and its clocks) didn't go on meanwhile. */
function catchUpIdle() {
  const g = table?.game;
  if (!g) return;
  const seen = Number(localStorage.getItem(SEEN_KEY) || 0);
  const gap = Date.now() - seen;
  markSeen();
  if (!g || g.result || !seen || gap < IDLE_MS || seen < g.startedAt) return;
  quietly({ type: 'idle', ms: gap });
  updateSeats();
}

function tick() {
  if (!table || document.hidden) return;
  markSeen();
  const g = table.game;
  const sb = root.querySelector('[data-lc-sb-clock]');
  if (sb && g.endedAt) sb.textContent = clockLabel(Date.now() - g.endedAt);
  if (g.clock.mode === 'off' || g.result) return;
  const now = Date.now();
  const times = LC.clockTimes(g, now);
  if (g.clock.mode === 'chess' && g.clock.timeout && g.active && times[g.active]?.remaining <= 0) {
    act({ type: 'timeout' });
    return;
  }
  for (const el of root.querySelectorAll('[data-clock] b')) {
    const id = el.parentElement.dataset.clock;
    if (!times[id]) continue;
    el.textContent = clockLabel(times[id].remaining);
    el.parentElement.classList.toggle('is-danger', times[id].remaining < 60000);
  }
}

// ── Holding a life button ────────────────────────────────────────────────────────────────

let hold = null;

function onPointerDown(e) {
  if (spin) {
    e.preventDefault();
    e.stopPropagation();
    swallowClick = true;
    setTimeout(() => { swallowClick = false; }, 450);
    finishSpin(spin.pick);
    return;
  }
  const zone = e.target.closest('[data-lc-life]');
  if (!zone || e.button > 0) return;
  e.preventDefault();
  const sign = Number(zone.dataset.lcLife);
  const pid = zone.dataset.p;
  zone.setPointerCapture?.(e.pointerId);
  zone.classList.add('is-pressed');
  const h = { zone, pid, sign, held: false, pointerId: e.pointerId };
  h.timer = setTimeout(function repeat() {
    h.held = true;
    change(pid, sign * 10);
    h.timer = setTimeout(repeat, REPEAT_MS);
  }, HOLD_MS);
  hold = h;
}

function endHold(e, cancelled = false) {
  if (!hold || (e && e.pointerId !== hold.pointerId)) return;
  clearTimeout(hold.timer);
  hold.zone.classList.remove('is-pressed');
  if (!hold.held && !cancelled) change(hold.pid, hold.sign);
  hold = null;
}

/** A tap on a panel: life, or commander damage while that's being entered. */
function change(pid, d) {
  const g = table.game;
  if (cmdMode && !g.result) {
    if (pid === cmdMode.target) return;
    const target = cmdMode.target;
    // Marked as coalescing before the redraw, so the history column leaves this change out
    const had = pend.has(target);
    if (!had) pend.set(target, null);
    if (act({ type: 'cmd', p: target, from: pid, i: cmdMode.which?.[pid] || 0, d })) {
      if (d > 0) flashFrom(target, pid);
      holdDelta(target);
      vibrate(10);
    } else if (!had) pend.delete(target);
    return;
  }
  const had = pend.has(pid);
  if (!had) pend.set(pid, null);
  if (act({ type: 'life', p: pid, d })) {
    bump(pid, d);
    holdDelta(pid);
    vibrate(Math.abs(d) >= 10 ? 25 : 8);
  } else if (!had) pend.delete(pid);
}

// ── Sheets ───────────────────────────────────────────────────────────────────────────────

function sheet(content, { rot = 0, cls = '' } = {}) {
  return `<div class="lc-sheet ${cls}" data-lc-close-bg>
    <div class="lc-sheet-body" data-rot="${rot}"><div class="lc-sheet-inner">${content}</div></div>
  </div>`;
}

const closeBtn = (label = 'Close') => `<button type="button" class="lc-x" data-lc-close aria-label="${label}">${icon('close')}</button>`;

function stepper(label, value, attrs, { ico = '', sub = '' } = {}) {
  return `<div class="lc-step">
    <span class="lc-step-label">${ico ? icon(ico) : ''}<span>${label}${sub ? ` <small>${sub}</small>` : ''}</span></span>
    <button type="button" class="lc-step-btn" ${attrs} data-d="-1" aria-label="${label} minus one">${icon('minus')}</button>
    <span class="lc-step-value">${value}</span>
    <button type="button" class="lc-step-btn" ${attrs} data-d="1" aria-label="${label} plus one">${icon('plus')}</button>
  </div>`;
}

const toggle = (on, attrs, ico, label) => `<button type="button" class="lc-toggle${on ? ' is-on' : ''}" ${attrs} aria-pressed="${on}">${icon(on ? `${ico}-filled` : ico) || icon(ico)}<span>${label}</span></button>`;
const chip = (on, attrs, label) => `<button type="button" class="lc-chip${on ? ' is-on' : ''}" ${attrs} aria-pressed="${on}">${label}</button>`;

const artTile = (pid, slot, { name, colors = '', art = null }, on = false) => {
  const img = art || cardInfo.get(name.toLowerCase())?.art || null;
  if (!img) tilesLacking.push(name);
  return `<button type="button" class="lc-art-pick${on ? ' is-on' : ''}" data-lc-pick-cmdr="${pid}" data-slot="${slot}" data-name="${escapeHtml(name)}" data-colors="${escapeHtml(colors)}" data-art="${escapeHtml(art || '')}">
    ${img ? `<img src="${escapeHtml(img)}" alt="" loading="lazy">` : `<span class="lc-deck-blank">${icon('commander')}</span>`}<span>${escapeHtml(name)}</span></button>`;
};

/** Before anything is typed: what this player had before, what's been played at your table, then the most played. */
function pickerSuggestions(p, slot) {
  const chosen = LC.commanderNames(p);
  const seen = new Set(chosen.map((n) => n.toLowerCase()));
  const take = (list, max) => {
    const out = [];
    for (const c of list) {
      const key = c.name.toLowerCase();
      if (!c.name || seen.has(key) || out.length >= max) continue;
      seen.add(key);
      out.push(c);
    }
    return out;
  };
  const known = opponentMemory()[p.name.toLowerCase()];
  const theirs = [];
  if (!placeholderName(p.name)) {
    if (known?.deck) {
      const names = known.deck.commanders || [known.deck.name];
      names.forEach((n, i) => theirs.push({ name: n, art: i ? known.art2 : known.art, colors: names.length === 1 ? known.deck.colors : cardInfo.get(n.toLowerCase())?.colors || '' }));
    }
    const met = nameSuggestions.find((x) => x.value.toLowerCase() === p.name.toLowerCase());
    if (met?.deck) theirs.push({ name: met.deck, colors: met.colors, art: cardInfo.get(met.deck.toLowerCase())?.art || null });
  }
  const sections = [];
  const current = chosen[slot] ? [{ name: chosen[slot], art: slot ? p.art2 : p.art, colors: cardInfo.get(chosen[slot].toLowerCase())?.colors || '' }] : [];
  const mine = take(theirs, 4);
  if (current.length || mine.length) sections.push([placeholderName(p.name) ? 'Chosen' : `${escapeHtml(p.name)} played`, current.map((c) => artTile(p.id, slot, c, true)).concat(mine.map((c) => artTile(p.id, slot, c))).join('')]);
  if (slot === 0) {
    const ours = take(tableDecks.map((d) => ({ name: d.value, colors: d.colors, art: cardInfo.get(d.value.toLowerCase())?.art || null })), 6);
    if (ours.length) sections.push(['At your table', ours.map((c) => artTile(p.id, slot, c)).join('')]);
    const top = take(popular.map((c) => ({ name: c.name, colors: c.colors, art: c.art_crop_url })), 12);
    if (top.length) sections.push(['Most played', top.map((c) => artTile(p.id, slot, c)).join('')]);
  }
  return sections.map(([title, tiles]) => `<h5 class="lc-pick-title">${title}</h5><div class="lc-art-grid">${tiles}</div>`).join('');
}

function searchResultsHtml(pid, slot = 0) {
  const p = LC.playerById(table.game, pid);
  if (!p) return '';
  if (!searchResults || searchResults.slot !== slot) return pickerSuggestions(p, slot);
  if (searchResults.offline) return '<p class="lc-note">No connection: type the name and press Enter to use it as it is.</p>';
  if (!searchResults.cards.length) return `<p class="lc-note">No commander called “${escapeHtml(searchResults.q)}”. Press Enter to use it as typed.</p>`;
  for (const c of searchResults.cards) cardInfo.set(c.name.toLowerCase(), { colors: wubrg(c.colors), art: c.art_crop_url });
  return `<div class="lc-art-grid">${searchResults.cards.map((c) => artTile(pid, slot, { name: c.name, colors: wubrg(c.colors), art: c.art_crop_url })).join('')}</div>`;
}

function renderSearchResults() {
  for (const box of root.querySelectorAll('[data-lc-results]')) box.innerHTML = searchResultsHtml(box.dataset.lcResults, Number(box.dataset.slot || 0));
  fillTileArt();
}

/** The commander picker at the top of an opponent's sheet: search, then suggestions; a second for partners. */
function commanderPicker(p, cfg) {
  const names = LC.commanderNames(p);
  const field = (slot) => `<div class="lc-search">${icon(slot ? 'partner' : 'commander')}
      <input type="search" class="lc-input" data-lc-cmdr-q="${p.id}" data-slot="${slot}" value="" placeholder="${escapeHtml(names[slot] || (slot ? 'Search for the partner…' : cfg.commanderDamageToLose ? 'Search for a commander…' : 'Search for a deck\'s card or type its name…'))}" autocomplete="off" enterkeyhint="done" aria-label="${slot ? 'Partner commander' : 'Commander'}">
      ${names[slot] ? `<button type="button" class="lc-search-clear" data-lc-clear-cmdr="${p.id}" data-slot="${slot}" aria-label="Clear">${icon('close')}</button>` : ''}</div>`;
  return `<section class="lc-picker">
    <h4 class="lc-sub">${cfg.commanderDamageToLose ? 'Commander' : 'Deck'} <small>its art becomes the panel</small>
      ${cfg.commanderDamageToLose ? chip(p.partner, `data-lc-partner="${p.id}"`, `${icon('partner')} Partners`) : ''}</h4>
    ${field(0)}
    ${p.partner ? `<h4 class="lc-sub">Partner <small>the second commander</small></h4>${field(1)}<div data-lc-results="${p.id}" data-slot="1">${searchResultsHtml(p.id, 1)}</div>` : ''}
    <div data-lc-results="${p.id}" data-slot="0">${searchResultsHtml(p.id, 0)}</div>
  </section>`;
}

function playerSheet(pid) {
  const g = table.game;
  const p = LC.playerById(g, pid);
  if (!p) return '';
  const cfg = g.config;
  const pNames = LC.commanderNames(p);
  const counters = COUNTERS.filter((c) => (!c.commander || cfg.commanderDamageToLose) && (!c.partner || p.partner)).map((c) => {
    const v = p.counters[c.key];
    const sub = c.key === 'tax' || c.key === 'tax2' ? `tax +${v * 2}` : c.key === 'poison' ? `of ${cfg.poisonToLose}`
      : c.key === 'storm' && v ? `<button type="button" class="lc-step-reset" data-lc-counter="storm" data-p="${p.id}" data-d="${-v}">Reset</button>` : '';
    const label = p.partner && (c.key === 'tax' || c.key === 'tax2') && pNames[c.key === 'tax' ? 0 : 1] ? `${escapeHtml(shortName(pNames[c.key === 'tax' ? 0 : 1]))} casts` : c.label;
    return stepper(label, v, `data-lc-counter="${c.key}" data-p="${p.id}"`, { ico: c.icon, sub });
  }).join('');
  const regulars = p.me ? [] : nameSuggestions.filter((s) => !g.players.some((o) => o.name.toLowerCase() === s.value.toLowerCase())).slice(0, 8);
  let deckBlock;
  if (p.me && myDecks?.length) {
    deckBlock = `<h4 class="lc-sub lc-sub-first">Your deck <small>logged when the game ends</small></h4>
      <div class="lc-deck-list">${myDecks.map((d) => `<button type="button" class="lc-deck-pick${p.deck?.id === d.id ? ' is-on' : ''}" data-lc-my-deck="${d.id}" data-p="${p.id}">
        ${d.image ? `<img src="${escapeHtml(artCrop(d.image))}" alt="" loading="lazy">` : `<span class="lc-deck-blank">${icon('deck')}</span>`}<span>${escapeHtml(d.name)}</span></button>`).join('')}</div>`;
  } else {
    deckBlock = commanderPicker(p, cfg);
  }
  const dice = ['d6', 'd20', 'coin'].map((k) => `<button type="button" class="lc-mini-tool" data-lc-roll="${k}" data-p="${p.id}" aria-label="Roll ${k === 'coin' ? 'a coin' : `a ${k}`} for ${escapeHtml(p.name)}">${icon(k)}</button>`).join('');
  return sheet(`
    <header class="lc-sheet-head lc-player-head" style="${attr(backgroundStyle(p))}">
      <input type="text" class="lc-name-input" data-lc-name-input="${p.id}" value="${escapeHtml(p.name)}" maxlength="40" aria-label="Name" enterkeyhint="done">
      <span class="lc-sheet-life">${p.life}</span>
      ${closeBtn()}
    </header>
    ${deckBlock}
    ${regulars.length ? `<h4 class="lc-sub">Who's this? <small>players you've met</small></h4><div class="lc-chips lc-regulars">${regulars.map((s) => `<button type="button" class="lc-chip" data-lc-regular="${escapeHtml(s.value)}" data-deck="${escapeHtml(s.deck)}" data-colors="${escapeHtml(s.colors)}" data-p="${p.id}">${icon('players')}<span>${escapeHtml(s.value)}${s.deck ? ` <small>${escapeHtml(s.deck)}</small>` : ''}</span></button>`).join('')}</div>` : ''}
    <div class="lc-chips lc-row">
      ${p.me ? '' : chip(false, `data-lc-make-me="${p.id}"`, `${icon('players')} This is me`)}
      ${p.me && cfg.commanderDamageToLose ? chip(p.partner, `data-lc-partner="${p.id}"`, `${icon('partner')} Partners`) : ''}
      ${p.art ? chip(false, `data-lc-no-art="${p.id}"`, `${icon('art')} Colors, no art`) : ''}
    </div>
    <h4 class="lc-sub">Counters</h4>
    <div class="lc-steps">${counters}</div>
    <div class="lc-toggles">
      ${toggle(g.monarch === p.id, `data-lc-flag="monarch" data-p="${p.id}"`, 'monarch', 'Monarch')}
      ${toggle(g.initiative === p.id, `data-lc-flag="initiative" data-p="${p.id}"`, 'initiative', 'Initiative')}
      ${toggle(p.blessing, `data-lc-blessing="${p.id}"`, 'city-blessing', "City's blessing")}
      ${p.out || g.result ? '' : LC.tracksTurns(g) ? (g.active === p.id ? '' : `<button type="button" class="lc-toggle" data-lc-active="${p.id}">${icon('play')}<span>Run their clock</span></button>`)
        : `<button type="button" class="lc-toggle${g.firstPlayer === p.id ? ' is-on' : ''}" data-lc-first="${p.id}" aria-pressed="${g.firstPlayer === p.id}">${icon('first-player')}<span>Went first</span></button>`}
      <span class="lc-dice">${dice}</span>
    </div>
    <div class="lc-sheet-actions">
      <button type="button" class="btn btn-ghost btn-sm" data-lc-swap-start="${p.id}">${icon('swap-seats')} Swap seat</button>
      ${p.out ? `<button type="button" class="btn btn-secondary btn-sm" data-lc-revive="${p.id}">${icon('undo')} Bring back</button>`
        : `<button type="button" class="btn btn-ghost btn-sm" data-lc-ko="${p.id}" data-reason="concede">${icon('concede')} Concede</button>
           <button type="button" class="btn btn-ghost btn-sm" data-lc-ko="${p.id}" data-reason="manual">${icon('ko')} Knock out</button>`}
    </div>`, { rot: rotationOf(pid), cls: 'lc-player-sheet' });
}

function toolButton(attrs, ico, label, disabled = false) {
  return `<button type="button" class="lc-tool" ${attrs} ${disabled ? 'disabled' : ''}>${icon(ico)}<span>${label}</span></button>`;
}

function menuSheet() {
  const g = table.game;
  const tab = overlay.tab || 'tools';
  const now = Date.now();
  const active = g.active ? LC.playerById(g, g.active) : null;
  const holder = (flag) => `<div class="lc-chips">${[['', 'Nobody'], ...LC.alivePlayers(g).map((p) => [p.id, escapeHtml(p.name)])].map(([id, name]) => chip((g[flag] || '') === id, `data-lc-holder="${flag}" data-p="${id}"`, name)).join('')}</div>`;
  const tabs = `<div class="lc-tabs" role="tablist">${[['tools', 'Tools'], ['table', 'Table']].map(([id, label]) => `<button type="button" role="tab" class="lc-tab${tab === id ? ' is-on' : ''}" data-lc-tab="${id}" aria-selected="${tab === id}">${label}</button>`).join('')}</div>`;
  let body;
  if (tab === 'tools') {
    body = `
      <div class="lc-menu-grid">
        ${toolButton('data-lc-undo', 'undo', 'Undo', !LC.canUndo(table))}
        ${LC.tracksTurns(g) ? toolButton('data-lc-tool="pass"', 'play', 'Pass the clock', !!g.result) : ''}
        ${toolButton('data-lc-tool="first"', 'first-player', 'Who goes first', !!g.result)}
        ${toolButton('data-lc-roll="d6"', 'd6', 'Roll d6')}
        ${toolButton('data-lc-roll="d20"', 'd20', 'Roll d20')}
        ${toolButton('data-lc-roll="coin"', 'coin', 'Flip a coin')}
        ${toolButton('data-lc-tool="everyone"', 'random', 'Everyone d20')}
        ${toolButton('data-lc-history', 'history', 'History')}
        ${g.planechase ? toolButton('data-lc-plane', 'planechase', 'Planes') : toolButton('data-lc-fullscreen', 'settings', 'Full screen')}
      </div>
      <h4 class="lc-sub">${icon('monarch')} The Monarch</h4>${holder('monarch')}
      <h4 class="lc-sub">${icon('initiative')} The Initiative</h4>${holder('initiative')}
      <h4 class="lc-sub">Day and night</h4>
      <div class="lc-chips">${[['', 'Neither'], ['day', `${icon('day')} Day`], ['night', `${icon('night')} Night`]].map(([v, l]) => chip((g.dayNight || '') === v, `data-lc-dn="${v}"`, l)).join('')}</div>
      ${g.clock.mode !== 'off' ? `<h4 class="lc-sub">Clock</h4><div class="lc-chips">
        ${chip(false, `data-lc-clock-op="${g.clock.paused ? 'resume' : 'pause'}"`, `${icon(g.clock.paused ? 'play' : 'pause')} ${g.clock.paused ? 'Resume' : 'Pause'}`)}
        ${chip(false, 'data-lc-clock-reset', `${icon('timer')} Reset times`)}</div>` : ''}
      <div class="lc-menu-row">
        ${g.result ? `<button type="button" class="btn btn-primary" data-lc-show-over>${icon('end-game')} Game over</button>` : `<button type="button" class="btn btn-primary" data-lc-end-open>${icon('end-game')} End game…</button>`}
        <button type="button" class="btn btn-secondary" data-lc-restart>${icon('redo')} New game</button>
        <button type="button" class="btn btn-ghost" data-lc-exit>Leave</button>
      </div>`;
  } else {
    const teams = prefs.format === '2hg';
    const counts = teams ? [2, 3, 4] : [2, 3, 4, 5, 6, 7, 8];
    const later = !pristine();
    const seg = (name, options, value) => `<div class="lc-chips">${options.map(([v, label]) => chip(String(v) === String(value), `data-lc-set="${name}" data-value="${escapeHtml(v)}"`, label)).join('')}</div>`;
    const arch = LC.archenemyOf(g);
    body = `
      ${later ? `<p class="lc-note lc-note-strong">${icon('history')} A game is under way: these apply to the next one. <button type="button" class="btn btn-secondary btn-sm" data-lc-restart>Start over now</button></p>` : ''}
      <h4 class="lc-sub">${icon('players')} ${teams ? 'Teams' : 'Players'}</h4>${seg('count', counts.map((n) => [n, n]), later ? prefs.count : g.players.length)}
      <div class="lc-chips lc-row">${chip(false, 'data-lc-swap-start=""', `${icon('swap-seats')} Swap seats`)}
        ${chip(table.rotate !== false, 'data-lc-check="rotate"', 'Turn panels to each seat')}
        ${chip(prefs.randomFirst, 'data-lc-check="randomFirst"', 'Random first player')}</div>
      <h4 class="lc-sub">Format</h4>${seg('format', Object.entries(LC.PRESETS).map(([id, p]) => [id, p.label]), prefs.format)}
      <h4 class="lc-sub">${icon('life')} Starting life</h4>
      <div class="lc-chips">${LIFE_CHOICES.map((n) => chip(prefs.life === n, `data-lc-set="life" data-value="${n}"`, n)).join('')}
        <input type="number" class="lc-input lc-input-num" min="1" max="999" inputmode="numeric" data-lc-life-input value="${prefs.life}" aria-label="Starting life"></div>
      ${teams ? '' : `<h4 class="lc-sub">Match</h4>${seg('bestOf', [[1, 'Single game'], [3, 'Best of three']], prefs.bestOf)}`}
      <h4 class="lc-sub">${icon('chess-clock')} Clock</h4>${seg('clock', [['off', 'Off'], ['chess', 'Chess clock']], prefs.clock)}
      ${prefs.clock === 'chess' ? `<div class="lc-chips lc-row">${Object.entries(LC.CLOCK_PRESETS).map(([id, c]) => chip(prefs.clockPreset === id, `data-lc-set="clockPreset" data-value="${id}"`, c.label)).join('')}</div>
        <div class="lc-chips lc-row">${chip(prefs.timeout, 'data-lc-check="timeout"', `${icon('ko')} Out of time knocks you out`)}</div>` : ''}
      <h4 class="lc-sub">Variants</h4>
      <div class="lc-chips">${chip(prefs.planechase, 'data-lc-check="planechase"', `${icon('planechase')} Planechase`)}
        ${chip(prefs.archenemy, 'data-lc-check="archenemy"', `${icon('archenemy')} Archenemy`)}</div>
      ${prefs.archenemy && !later ? `<p class="lc-note">The archenemy starts on ${LC.ARCHENEMY_LIFE} life with a scheme deck; everyone else is one team.</p>
        <div class="lc-chips">${g.players.map((p) => chip(arch?.id === p.id, `data-lc-archenemy="${p.id}"`, escapeHtml(p.name))).join('')}</div>` : ''}`;
  }
  return sheet(`
    <header class="lc-sheet-head">
      <h3>${g.turn ? `Turn ${g.turn}${active ? ` · ${escapeHtml(active.name)}` : ''}` : 'Table'}</h3>
      <span class="lc-sheet-life">${clockLabel(now - g.startedAt)}</span>
      ${closeBtn()}
    </header>${tabs}${body}`, { cls: 'lc-menu-sheet' });
}

function endSheet() {
  const g = table.game;
  const how = overlay.how || 'alt-win';
  return sheet(`
    <header class="lc-sheet-head"><h3>End the game</h3>${closeBtn()}</header>
    <p class="lc-note">Knock-outs end the game by themselves; this is for everything else.</p>
    <div class="lc-chips">${[['alt-win', 'Alternate win'], ['concede', 'Everyone else conceded'], ['time', 'Time'], ['other', 'Other']].map(([v, l]) => chip(how === v, `data-lc-end-how="${v}"`, l)).join('')}</div>
    <div class="lc-winners">${g.players.map((p) => `<button type="button" class="lc-winner" style="${attr(backgroundStyle(p))}" data-lc-end-winner="${p.id}">${icon('trophy')}<span>${escapeHtml(p.name)} won${p.out ? ' <small>(was out)</small>' : ''}</span></button>`).join('')}
      <button type="button" class="lc-winner lc-draw" data-lc-end-winner="">${icon('players')}<span>Draw</span></button></div>`, { cls: 'lc-menu-sheet' });
}

function logLine(e, g) {
  const name = (id) => escapeHtml(LC.playerById(g, id)?.name || '');
  const label = COUNTER_BY_KEY[e.k]?.label;
  const card = (kind, id) => escapeHtml(catalogs[kind]?.get(id)?.name || 'a card');
  switch (e.k) {
    case 'life': return `<b>${name(e.p)}</b> ${signed(e.d)} life <span class="muted">→ ${e.v}</span>`;
    case 'cmd': return `<b>${name(e.p)}</b> ${signed(e.d)} commander damage from ${name(e.s)}${e.i ? ' (2nd)' : ''} <span class="muted">→ ${e.v}</span>`;
    case 'out': return `<b>${name(e.p)}</b> is out: ${OUT_LABEL[e.d] || e.d}`;
    case 'back': return `<b>${name(e.p)}</b> is back in`;
    case 'first': return `<b>${name(e.p)}</b> goes first`;
    case 'turn': return `Turn ${e.v}: <b>${name(e.p)}</b>`;
    case 'monarch': return e.p ? `<b>${name(e.p)}</b> became the Monarch` : 'Nobody is the Monarch';
    case 'initiative': return e.p ? `<b>${name(e.p)}</b> took the Initiative` : 'Nobody has the Initiative';
    case 'daynight': return e.d ? `It became ${e.d}` : 'Day and night ended';
    case 'blessing': return `<b>${name(e.p)}</b> ${e.v ? 'got' : 'lost'} the city's blessing`;
    case 'roll': return e.v === 2 ? `Coin: ${e.d === 0 ? 'heads' : 'tails'}` : e.v === 0 ? `Random player: ${name(`p${e.d}`)}` : `d${e.v}: ${e.d}`;
    case 'end': return `Game ended: ${HOW_LABEL[e.d] || e.d}${e.p ? `, ${name(e.p)} won` : ''}`;
    case 'swap': return `<b>${name(e.p)}</b> and <b>${name(e.s)}</b> swapped seats`;
    case 'planar': return `Planar die: ${e.d}${e.v ? ` <span class="muted">(${e.v} mana)</span>` : ''}`;
    case 'plane': return `Planeswalked to <b>${card('planes', e.d)}</b>`;
    case 'scheme': return `<b>${name(e.p)}</b> set <b>${card('schemes', e.d)}</b> in motion`;
    case 'abandon': return `Abandoned <b>${card('schemes', e.d)}</b>`;
    default: return label ? `<b>${name(e.p)}</b> ${signed(e.d)} ${label.toLowerCase()} <span class="muted">→ ${e.v}</span>` : escapeHtml(e.k);
  }
}

function historySheet() {
  const g = table.game;
  const rows = [...g.log].reverse().slice(0, 300).map((e) => {
    const when = new Date(g.startedAt + e.t);
    return `<li><time>${when.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</time><span>${logLine(e, g)}</span></li>`;
  }).join('');
  return sheet(`
    <header class="lc-sheet-head"><h3>History</h3>
      <button type="button" class="btn btn-secondary btn-sm" data-lc-undo ${LC.canUndo(table) ? '' : 'disabled'}>${icon('undo')} Undo last</button>
      ${closeBtn()}</header>
    ${rows ? `<ol class="lc-history">${rows}</ol>` : '<p class="lc-note">Nothing has happened yet.</p>'}`, { cls: 'lc-menu-sheet' });
}

function planeSheet() {
  const g = table.game;
  const pc = g.planechase;
  const plane = catalogs.planes?.get(LC.currentPlane(g));
  const cost = LC.planarCost(g);
  const last = overlay.result;
  const face = last ? { planeswalk: ['planeswalk', 'Planeswalk!'], chaos: ['chaos', 'Chaos!'], blank: ['planar-die', 'Blank'] }[last] : null;
  return sheet(`
    <header class="lc-sheet-head"><h3>${icon('planechase')} ${escapeHtml(plane?.name || 'Planechase')}</h3>${closeBtn()}</header>
    ${!pc?.deck.length ? `<p class="lc-note">${catalogs.planes ? 'No planes to play with.' : 'The plane cards load once you are online.'}</p>` : `
    <div class="lc-card-view">
      ${plane?.image_url ? `<img class="lc-card-img${plane.phenomenon ? ' is-phenomenon' : ''}" src="${escapeHtml(plane.image_url)}" alt="${escapeHtml(plane.name)}">` : ''}
      <div class="lc-card-text"><p class="lc-type">${escapeHtml(plane?.type_line || '')}</p>
        <p class="lc-oracle">${escapeHtml(plane?.oracle_text || '').replace(/\n/g, '<br>')}</p>
        ${plane?.phenomenon ? '<p class="lc-note">A phenomenon: resolve it, then planeswalk on.</p>' : ''}</div>
    </div>
    ${face ? `<div class="lc-planar-result is-${last}" aria-live="polite">${icon(face[0])}<strong>${face[1]}</strong></div>` : ''}
    <div class="lc-menu-row">
      <button type="button" class="btn btn-primary lc-big" data-lc-planar>${icon('planar-die')} Roll the planar die <small>${cost ? `${cost} mana` : 'free'}</small></button>
      <button type="button" class="btn btn-secondary" data-lc-planeswalk>${icon('planeswalk')} Planeswalk</button>
      ${cost ? `<button type="button" class="btn btn-ghost" data-lc-planar-reset>${icon('redo')} New turn: free roll</button>` : ''}
    </div>
    <p class="lc-note">Plane ${pc.pos + 1} of ${pc.deck.length}. Each roll after the first in a turn costs one more mana.</p>`}`, { cls: 'lc-menu-sheet lc-plane-sheet', rot: g.active ? rotationOf(g.active) : 0 });
}

function schemeSheet() {
  const g = table.game;
  const arch = LC.archenemyOf(g);
  const sc = g.schemes;
  const current = catalogs.schemes?.get(LC.currentScheme(g));
  return sheet(`
    <header class="lc-sheet-head"><h3>${icon('scheme')} Schemes</h3>${closeBtn()}</header>
    ${!sc?.deck.length ? `<p class="lc-note">${catalogs.schemes ? 'No schemes to play with.' : 'The scheme cards load once you are online.'}</p>` : `
    ${current ? `<div class="lc-card-view">${current.image_url ? `<img class="lc-card-img lc-scheme-img" src="${escapeHtml(current.image_url)}" alt="${escapeHtml(current.name)}">` : ''}
      <div class="lc-card-text"><p class="lc-type">${escapeHtml(current.type_line)}</p><p class="lc-oracle">${escapeHtml(current.oracle_text).replace(/\n/g, '<br>')}</p></div></div>`
      : '<p class="lc-note">At the start of each of their turns the archenemy sets the top scheme in motion.</p>'}
    <div class="lc-menu-row"><button type="button" class="btn btn-primary lc-big" data-lc-scheme-next>${icon('scheme')} Set the next scheme in motion</button></div>
    ${sc.ongoing.length ? `<h4 class="lc-sub">Ongoing</h4><div class="lc-chips">${sc.ongoing.map((id) => chip(false, `data-lc-abandon="${id}"`, `${escapeHtml(catalogs.schemes?.get(id)?.name || 'Scheme')} · abandon`)).join('')}</div>` : ''}`}`,
  { cls: 'lc-menu-sheet', rot: arch ? rotationOf(arch.id) : 0 });
}

function confirmSheet() {
  return sheet(`<header class="lc-sheet-head"><h3>${escapeHtml(overlay.title)}</h3>${closeBtn('Cancel')}</header>
    <p class="lc-note">${escapeHtml(overlay.text)}</p>
    <div class="lc-menu-row"><button type="button" class="btn btn-primary" data-lc-confirm>${escapeHtml(overlay.yes)}</button>
      <button type="button" class="btn btn-ghost" data-lc-close>Keep playing</button></div>`, { cls: 'lc-menu-sheet' });
}

// ── Game over and logging ────────────────────────────────────────────────────────────────

const loggedMap = () => readJson(LOGGED_KEY, {});
const loggedOf = (id) => loggedMap()[id] || null;
function markLogged(id, entry) {
  const map = loggedMap();
  if (entry) map[id] = { ...(map[id] || {}), ...entry };
  else delete map[id];
  const keys = Object.keys(map);
  for (const k of keys.slice(0, Math.max(0, keys.length - 60))) delete map[k];
  writeJson(LOGGED_KEY, map);
}

/** Log a finished game to my deck straight away: no form. Offline, it waits in the queue. */
async function autoLog() {
  const g = table?.game;
  const mine = g && LC.mePlayer(g);
  if (!g?.result || !mine?.deck?.id) return renderOverlay();
  const status = loggedOf(g.id)?.status;
  if (status === 'sent' || status === 'queued' || status === 'sending' || status === 'undone') return renderOverlay();
  const body = LC.summarize(g, { format: table.meta?.deckFormat || undefined });
  if (!body) return renderOverlay();
  const deckId = mine.deck.id;
  markLogged(g.id, { status: 'sending', deckId, deck: mine.deck.name });
  renderOverlay();
  try {
    const { game } = await api.createDeckGame(deckId, body);
    markLogged(g.id, { status: 'sent', gameId: game?.id, deckId });
    prefs.lastDeckId = deckId;
    savePrefs();
  } catch (error) {
    if (!navigator.onLine || error?.name === 'TypeError' || /HTTP 5\d\d|updating|Failed to fetch/i.test(error?.message || '')) {
      queue.add({ deckId, body, label: mine.deck.name });
      markLogged(g.id, { status: 'queued', deckId });
    } else {
      markLogged(g.id, { status: 'error', message: error.message });
    }
  }
  if (table?.game.id === g.id) {
    renderOverlay();
    loadRecord();
  }
}

/** Take a logged game back (the game went on after all, or Undo on the end screen). */
async function retractLog(gameStateId, { undone = false } = {}) {
  const entry = loggedOf(gameStateId);
  if (!entry) return;
  if (entry.status === 'queued') queue.remove(gameStateId);
  if (entry.status === 'sent' && entry.gameId) {
    try {
      await api.deleteDeckGame(entry.deckId, entry.gameId);
    } catch (error) {
      if (!/not found/i.test(error?.message || '')) {
        showToast(`Couldn't take the logged game back: ${error.message}`, 'error', 4000);
        return;
      }
    }
  }
  markLogged(gameStateId, undone ? { status: 'undone', gameId: null } : null);
  if (!undone) showToast('The game goes on: its log is taken back', 'info', 2500);
  renderOverlay();
}

async function saveDetails() {
  const g = table.game;
  const entry = loggedOf(g.id);
  const d = overlay.details;
  if (!entry || !d) return;
  const patch = {
    how: d.how,
    tags: d.tags,
    mulligans: d.mulligans === '' || d.mulligans == null ? null : Number(d.mulligans),
    mvp_cards: String(d.mvp || '').split(',').map((s) => s.trim()).filter(Boolean),
    notes: d.notes || null,
  };
  if (d.result) patch.result = d.result;
  try {
    if (entry.status === 'queued') queue.update(g.id, patch);
    else await api.updateDeckGame(entry.deckId, entry.gameId, patch);
    overlay.details = null;
    overlay.saved = true;
    showToast('Details saved', 'success', 1500);
  } catch (error) {
    showToast(`Couldn't save the details: ${error.message}`, 'error');
  }
  renderOverlay();
}

/** My record with this deck against the people at this table, for the end screen. */
async function loadRecord() {
  const g = table?.game;
  const mine = g && LC.mePlayer(g);
  if (!mine?.deck?.id) return;
  try {
    const res = await api.getDeckGames(mine.deck.id);
    const games = Array.isArray(res) ? res : res.games || [];
    const rows = g.players.filter((p) => !LC.sameSide(g, p.id, mine.id) && !placeholderName(p.name)).map((p) => {
      const key = p.name.toLowerCase();
      let w = 0;
      let l = 0;
      for (const x of games) {
        const opps = Array.isArray(x.opponents) ? x.opponents : (() => { try { return JSON.parse(x.opponents || '[]'); } catch { return []; } })();
        if (!opps.some((o) => String(o.name || '').toLowerCase() === key)) continue;
        if (x.result === 'win') w++;
        else if (x.result === 'loss') l++;
      }
      return { name: p.name, w, l };
    }).filter((r) => r.w + r.l > 0);
    record = { deckId: mine.deck.id, rows };
    if (overlay?.kind === 'over') renderOverlay();
  } catch {
    // Offline: no record line
  }
}

function logCard(g) {
  const mine = LC.mePlayer(g);
  if (!mine) return '';
  if (!mine.deck?.id) {
    if (!myDecks?.length) return '';
    return `<div class="lc-logcard">
      <p class="lc-logcard-line">${icon('log')} Pick your deck to log this game:</p>
      <div class="lc-chips">${myDecks.slice(0, 12).map((d) => chip(false, `data-lc-log-deck="${d.id}" data-p="${mine.id}"`, escapeHtml(d.name))).join('')}</div></div>`;
  }
  const entry = loggedOf(g.id) || {};
  const deckName = escapeHtml(mine.deck.name);
  const deckLink = `<a href="/decks/${mine.deck.id}/games" data-nav-link>${deckName}</a>`;
  let line;
  let actions = '';
  switch (entry.status) {
    case 'sending': line = `${icon('log')} Logging to ${deckName}…`; break;
    case 'sent': line = `${icon('check')} Logged to ${deckLink}`; actions = 'details undo'; break;
    case 'queued': line = `${icon('log')} Saved offline: it logs to ${deckName} when you're back online`; actions = 'details undo'; break;
    case 'undone': line = `Not logged to ${deckName}.`; actions = 'relog'; break;
    case 'error': line = `Couldn't log to ${deckName}: ${escapeHtml(entry.message || 'error')}`; actions = 'retry'; break;
    default: line = `${icon('log')} Logging to ${deckName}…`;
  }
  const btns = [];
  if (actions.includes('details') && !overlay.details) btns.push(`<button type="button" class="btn btn-ghost btn-sm" data-lc-details>${icon('edit')} ${overlay.saved ? 'Edit details' : 'Add details'}</button>`);
  if (actions.includes('undo')) btns.push(`<button type="button" class="btn btn-ghost btn-sm" data-lc-unlog>${icon('undo')} Undo</button>`);
  if (actions.includes('relog') || actions.includes('retry')) btns.push(`<button type="button" class="btn btn-secondary btn-sm" data-lc-relog>${icon('log')} Log it</button>`);
  return `<div class="lc-logcard is-${entry.status || 'sending'}">
    <p class="lc-logcard-line">${line}</p>${btns.length ? `<div class="lc-logcard-actions">${btns.join('<span class="lc-dot-sep">·</span>')}</div>` : ''}
    ${overlay.details ? detailsForm(overlay.details) : ''}</div>`;
}

function detailsForm(d) {
  const seg = (field, options) => `<div class="lc-chips">${options.map(([v, l]) => chip(String(d[field] ?? '') === String(v), `data-lc-draft="${field}" data-value="${v}"`, l)).join('')}</div>`;
  return `<div class="lc-details">
    ${seg('result', [['win', 'Win'], ['loss', 'Loss'], ['draw', 'Draw']])}
    <input type="text" class="lc-input" data-lc-draft-text="how" value="${escapeHtml(d.how)}" maxlength="500" aria-label="How it ended">
    <div class="lc-chips">${GAME_TAGS.map((t) => `<button type="button" class="lc-chip lc-chip-sm${d.tags.includes(t.id) ? ' is-on' : ''}" data-lc-tag="${t.id}">${t.label}</button>`).join('')}</div>
    <div class="lc-row-inline"><span class="lc-label">Mulligans</span>${seg('mulligans', [['', '?'], [0, '0'], [1, '1'], [2, '2'], [3, '3+']])}</div>
    <input type="text" class="lc-input" data-lc-draft-text="mvp" value="${escapeHtml(d.mvp)}" placeholder="MVP cards, comma separated" aria-label="MVP cards">
    <textarea class="lc-input" data-lc-draft-text="notes" rows="2" maxlength="4000" placeholder="Notes" aria-label="Notes">${escapeHtml(d.notes)}</textarea>
    <div class="lc-menu-row"><button type="button" class="btn btn-primary" data-lc-details-save>${icon('check')} Save details</button>
      <button type="button" class="btn btn-ghost" data-lc-details-cancel>Cancel</button></div>
  </div>`;
}

function overSheet() {
  const g = table.game;
  const r = g.result;
  const winners = r.winners || (r.winner ? [r.winner] : []);
  const winner = r.winner ? LC.playerById(g, r.winner) : null;
  const arch = LC.archenemyOf(g);
  const score = g.matchId ? LC.matchScore(g) : null;
  const mine = LC.mePlayer(g);
  let headline;
  if (r.draw) headline = 'Draw';
  else if (arch && winners.length > 1) headline = `${escapeHtml(arch.name)} is beaten`;
  else headline = winner ? `${escapeHtml(winner.name)} wins` : 'Game over';
  const sub = [HOW_LABEL[r.how] || '', g.turn ? `turn ${g.turn}` : '', durationLabel(LC.durationSeconds(g, Date.now()))].filter(Boolean).join(' · ');
  const matchLine = score ? `<p class="lc-match-line">${score.over ? (score.winner ? `<b>${escapeHtml(LC.playerById(g, score.winner).name)}</b> takes the match` : 'The match is over') : `Game ${g.gameNumber} of 3`} · ${g.players.map((p) => `${escapeHtml(p.name)} ${score.wins[p.id]}`).join(' – ')}</p>` : '';
  const colors = g.players.map((p) => LC.PLAYER_COLORS[p.color]);
  const chart = lifeChart(LC.lifeLog(g), colors, { highlight: mine ? LC.indexOf(g, mine.id) : -1 });
  const legend = `<ul class="lc-legend">${g.players.map((p) => `<li style="--c:${LC.PLAYER_COLORS[p.color]}"><span class="lc-legend-dot"></span>${escapeHtml(p.name)} <b>${p.life}</b>${p.out ? ` <small>${escapeHtml(LC.koLine(p))}</small>` : ''}</li>`).join('')}</ul>`;
  const rec = record?.rows?.length && mine?.deck ? `<p class="lc-record">${icon('stats')} Your record with this deck: ${record.rows.map((x) => `<span>vs ${escapeHtml(x.name)} <b>${x.w}–${x.l}</b></span>`).join(' · ')}</p>` : '';
  const links = mine?.deck?.id ? `<div class="lc-links"><a href="/decks/${mine.deck.id}/games" data-nav-link>${icon('log')} This deck's games</a><a href="/play" data-nav-link>${icon('stats')} Play stats</a></div>` : '';
  const heroArt = winner?.art && !r.draw ? `--art:url('${cssUrl(winner.art)}');` : '';
  const next = score && !score.over
    ? `<button type="button" class="btn btn-primary lc-big" data-lc-sideboard>${icon('redo')} Game ${g.gameNumber + 1}</button>`
    : `<button type="button" class="btn btn-primary lc-big" data-lc-rematch>${icon('redo')} ${score ? 'New match' : 'Rematch'}</button>`;
  return sheet(`
    <header class="lc-over-hero" style="${attr(`${heroArt}${winner ? backgroundStyle(winner) : ''}`)}">
      <span class="lc-over-trophy">${icon(r.draw ? 'players' : 'trophy')}</span>
      <div><h2>${headline}</h2><p>${escapeHtml(sub)}</p></div>
      ${closeBtn('Look at the table')}
    </header>
    ${matchLine}
    ${logCard(g)}
    <div class="lc-chart-box">${chart}${legend}</div>
    ${rec}
    <div class="lc-menu-row lc-over-next">
      ${next}
      <button type="button" class="btn btn-secondary" data-lc-reopen>${icon('play')} Keep playing</button>
      <button type="button" class="btn btn-ghost" data-lc-exit>Leave</button>
    </div>
    ${links}`, { cls: 'lc-over-sheet' });
}

function sideboardSheet() {
  const g = table.game;
  const score = LC.matchScore(g);
  const loser = g.players.length === 2 && g.result?.winner ? g.players.find((p) => p.id !== g.result.winner) : null;
  return sheet(`
    <header class="lc-sheet-head"><h3>Sideboarding</h3><span class="lc-sheet-life" data-lc-sb-clock>${clockLabel(Date.now() - (g.endedAt || Date.now()))}</span></header>
    <p class="lc-match-line">${g.players.map((p) => `${escapeHtml(p.name)} ${score.wins[p.id]}`).join(' – ')} · next: game ${g.gameNumber + 1} of 3</p>
    <p class="lc-note">${loser ? `${escapeHtml(loser.name)} lost the last game, so they choose to play or draw. They're set to go first.` : 'Pick who goes first from the hub once the game starts.'}</p>
    <div class="lc-menu-row"><button type="button" class="btn btn-primary lc-big" data-lc-next>${icon('play')} Start game ${g.gameNumber + 1}</button>
    <button type="button" class="btn btn-ghost" data-lc-show-over>Back</button></div>`, { cls: 'lc-menu-sheet' });
}

function renderOverlay() {
  const host = root?.querySelector('.lc-overlay-host');
  if (!host) return;
  if (!overlay || !table) {
    host.innerHTML = '';
    host._kind = null;
    return;
  }
  const html = {
    player: () => playerSheet(overlay.p), menu: menuSheet, end: endSheet, history: historySheet, over: overSheet,
    sideboard: sideboardSheet, plane: planeSheet, scheme: schemeSheet, confirm: confirmSheet,
  }[overlay.kind]?.();
  // Keep typing where it was when a sheet redraws under the cursor
  const focused = document.activeElement;
  const focusKey = focused && host.contains(focused) ? [...focused.attributes].find((a) => a.name.startsWith('data-lc-'))?.name : null;
  const focusVal = focusKey ? focused.getAttribute(focusKey) : null;
  const caret = focused?.selectionStart;
  const scroll = host.querySelector('.lc-sheet-inner')?.scrollTop || 0;
  const fresh = host._kind !== overlay.kind;
  host.innerHTML = html || '';
  host._kind = overlay.kind;
  fillTileArt();
  const sheetEl = host.querySelector('.lc-sheet');
  if (sheetEl && fresh) sheetEl.classList.add('is-entering');
  const inner = host.querySelector('.lc-sheet-inner');
  if (inner) inner.scrollTop = scroll;
  if (focusKey) {
    const slotSel = focused.dataset.slot != null ? `[data-slot="${CSS.escape(focused.dataset.slot)}"]` : '';
    const el = host.querySelector(`[${focusKey}="${CSS.escape(focusVal)}"]${slotSel}`);
    if (el) {
      el.focus();
      try {
        if (caret != null) el.setSelectionRange(caret, caret);
      } catch {
        // Not a text field
      }
    }
  }
}

function openSheet(next) {
  const { focus = null, ...rest } = next;
  overlay = rest;
  searchResults = null;
  renderOverlay();
  if (focus != null) root.querySelector(`[data-lc-cmdr-q][data-slot="${focus}"]`)?.focus({ preventScroll: true });
}

function closeOverlay() {
  overlay = null;
  searchResults = null;
  renderOverlay();
  if (spinAfterSheet) {
    spinAfterSheet = false;
    if (pristine() && !table.game.firstPlayer) startSpin();
  }
}

// ── Events on the table ──────────────────────────────────────────────────────────────────

/** Change table settings: now if nothing has happened yet, otherwise for the next game. */
function setPref(name, value) {
  prefs[name] = value;
  if (name === 'format') {
    const preset = LC.PRESETS[value] || LC.PRESETS.custom;
    if (value !== 'custom') prefs.life = preset.startingLife;
    prefs.count = preset.players;
    if (value === '2hg') prefs.bestOf = 1;
  }
  savePrefs();
  if (pristine()) {
    const sheetOpen = overlay;
    rebuild({ count: name === 'count' || name === 'format' ? prefs.count : table.game.players.length, spinFirst: false });
    spinAfterSheet = prefs.randomFirst;
    if (sheetOpen) openSheet(sheetOpen);
  } else renderOverlay();
}

function onTableClick(e) {
  const t = e.target.closest('button, a, [data-lc-close-bg]');
  if (!t || t.tagName === 'A') {
    if (t?.matches('[data-nav-link]')) leaveTable();
    return;
  }
  const g = table.game;
  const ds = t.dataset;
  if (t.matches('[data-lc-close-bg]')) {
    if (e.target === t && overlay?.kind !== 'sideboard') closeOverlay();
    return;
  }
  if (ds.lcLife) {
    // Keyboard presses (pointer taps are handled on pointerup)
    if (e.detail === 0) change(ds.p, Number(ds.lcLife));
    return;
  }
  const d = Number(ds.d || 0);
  if (t.matches('[data-lc-close]')) return closeOverlay();
  if (ds.lcSwapPick) {
    if (!swapMode.first) swapMode.first = ds.lcSwapPick;
    else if (swapMode.first === ds.lcSwapPick) swapMode.first = null;
    else {
      const first = swapMode.first;
      swapMode = null;
      act({ type: 'swap', p: first, with: ds.lcSwapPick });
      return render();
    }
    return updateSeats();
  }
  if (ds.lcCmdMode) {
    cmdMode = cmdMode?.target === ds.lcCmdMode ? null : { target: ds.lcCmdMode, which: {} };
    return updateSeats();
  }
  if (t.matches('[data-lc-cmd-done]')) {
    cmdMode = null;
    return updateSeats();
  }
  if (ds.lcCmdWhich) {
    cmdMode.which[ds.p] = Number(ds.lcCmdWhich);
    return updateSeats();
  }
  if (ds.lcPlayer) {
    // An opponent without a commander yet: straight into the search
    const p = LC.playerById(g, ds.lcPlayer);
    const pick = p && !p.me && g.config.commanderDamageToLose && !p.deck && !g.result ? 0 : null;
    return openSheet({ kind: 'player', p: ds.lcPlayer, focus: pick });
  }
  if (ds.lcChoose) {
    const p = LC.playerById(g, ds.lcChoose);
    return openSheet({ kind: 'player', p: ds.lcChoose, focus: p?.me ? null : Number(ds.slot || 0) });
  }
  if (ds.lcClearCmdr) {
    // Clearing the first of two partners leaves the second as the commander
    seatCommander(ds.lcClearCmdr, '', { slot: Number(ds.slot || 0) });
    return;
  }
  if (t.matches('[data-lc-menu]')) return openSheet({ kind: 'menu', tab: overlay?.tab || 'tools' });
  if (ds.lcTab) {
    overlay.tab = ds.lcTab;
    return renderOverlay();
  }
  if (t.matches('[data-lc-undo]')) return doUndo();
  if (t.matches('[data-lc-pass]')) return act({ type: 'pass' });
  if (t.matches('[data-lc-daynight]')) return act({ type: 'daynight', value: g.dayNight === 'day' ? 'night' : 'day' });
  if (ds.lcRevive) return act({ type: 'revive', p: ds.lcRevive });
  if (ds.lcCounter) return act({ type: 'counter', p: ds.p, key: ds.lcCounter, d });
  if (ds.lcFlag) return act({ type: ds.lcFlag, p: g[ds.lcFlag] === ds.p ? null : ds.p });
  if (ds.lcBlessing) return act({ type: 'blessing', p: ds.lcBlessing, on: !LC.playerById(g, ds.lcBlessing).blessing });
  if (ds.lcFirst) return act({ type: 'first', p: ds.lcFirst });
  if (ds.lcActive) {
    act({ type: 'active', p: ds.lcActive });
    return closeOverlay();
  }
  if (ds.lcKo) {
    act({ type: 'ko', p: ds.lcKo, reason: ds.reason });
    if (overlay?.kind === 'player') closeOverlay();
    return;
  }
  if (ds.lcRoll) {
    closeOverlay();
    return roll(ds.lcRoll, ds.p || null);
  }
  if (ds.lcSwapStart !== undefined) {
    swapMode = { first: ds.lcSwapStart || null };
    cmdMode = null;
    closeOverlay();
    return updateSeats();
  }
  if (ds.lcMakeMe) {
    quietly({ type: 'player', p: ds.lcMakeMe, patch: { me: true } });
    render();
    return;
  }
  if (ds.lcPartner) {
    const p = LC.playerById(g, ds.lcPartner);
    if (p.me) {
      quietly({ type: 'player', p: p.id, patch: { partner: !p.partner } });
      return render();
    }
    if (p.partner) {
      // Back to one commander: the partner goes
      const first = LC.commanderNames(p)[0];
      if (first) seatCommander(p.id, first, { single: true });
      else quietly({ type: 'player', p: p.id, patch: { partner: false } });
      return render();
    }
    quietly({ type: 'player', p: p.id, patch: { partner: true } });
    render();
    root.querySelector('[data-lc-cmdr-q][data-slot="1"]')?.focus();
    return;
  }
  if (ds.lcNoArt) {
    quietly({ type: 'player', p: ds.lcNoArt, patch: { art: null } });
    return render();
  }
  if (ds.lcMyDeck) return seatMyDeck(ds.p, ds.lcMyDeck);
  if (ds.lcPickCmdr) {
    searchResults = null;
    const slot = Number(ds.slot || 0);
    const pid = ds.lcPickCmdr;
    seatCommander(pid, ds.name, { colors: ds.colors, art: ds.art || null, slot });
    const p = LC.playerById(table.game, pid);
    // One commander chosen: done. Partners: on to the second if it's still to choose
    if (p?.partner && LC.commanderNames(p).length < 2) root.querySelector('[data-lc-cmdr-q][data-slot="1"]')?.focus();
    else closeOverlay();
    return;
  }
  if (ds.lcRegular) {
    quietly({ type: 'player', p: ds.p, patch: { name: ds.lcRegular } });
    recallOpponent(ds.p, { force: true });
    return render();
  }
  if (ds.lcHolder) return act({ type: ds.lcHolder, p: ds.p || null });
  if (ds.lcDn != null) return act({ type: 'daynight', value: ds.lcDn || null });
  if (ds.lcClockOp) return act({ type: 'clock', op: ds.lcClockOp });
  if (t.matches('[data-lc-clock-reset]')) return act({ type: 'clock', mode: g.clock.mode, reset: true });
  if (ds.lcTool === 'pass') {
    act({ type: 'pass' });
    return closeOverlay();
  }
  if (ds.lcTool === 'first') {
    closeOverlay();
    return startSpin();
  }
  if (ds.lcTool === 'everyone') {
    closeOverlay();
    return rollEveryone();
  }
  if (t.matches('[data-lc-history]')) return openSheet({ kind: 'history' });
  if (t.matches('[data-lc-plane]')) return openSheet({ kind: 'plane' });
  if (t.matches('[data-lc-scheme]')) return openSheet({ kind: 'scheme' });
  if (t.matches('[data-lc-fullscreen]')) {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else document.documentElement.requestFullscreen?.().catch(() => {});
    return;
  }
  if (t.matches('[data-lc-planar]')) {
    const value = LC.rollPlanarDie();
    overlay.result = null;
    renderOverlay();
    const die = root.querySelector('[data-lc-planar]');
    const done = () => {
      act({ type: 'planar', value });
      if (overlay?.kind === 'plane') {
        overlay.result = value;
        renderOverlay();
      }
      vibrate(value === 'blank' ? 10 : [30, 30, 60]);
    };
    const anim = animate(die?.querySelector('.lc-ico'), [{ transform: 'rotate(0) scale(1)' }, { transform: 'rotate(540deg) scale(1.3)' }, { transform: 'rotate(720deg) scale(1)' }], { duration: 550, easing: 'ease-out' });
    if (anim) anim.onfinish = done;
    else done();
    return;
  }
  if (t.matches('[data-lc-planar-reset]')) {
    overlay.result = null;
    return act({ type: 'planar-reset' });
  }
  if (t.matches('[data-lc-planeswalk]')) {
    overlay.result = null;
    return act({ type: 'planeswalk' });
  }
  if (t.matches('[data-lc-scheme-next]')) {
    const next = catalogs.schemes?.get(g.schemes.deck[(g.schemes.pos + 1) % g.schemes.deck.length]);
    return act({ type: 'scheme', ongoing: !!next?.ongoing });
  }
  if (ds.lcAbandon) return act({ type: 'abandon', card: Number(ds.lcAbandon) });
  if (ds.lcSet) {
    const v = ds.value;
    return setPref(ds.lcSet, ['life', 'count', 'bestOf'].includes(ds.lcSet) ? Number(v) : v);
  }
  if (ds.lcCheck) {
    if (ds.lcCheck === 'rotate') {
      prefs.rotate = table.rotate === false;
      table.rotate = prefs.rotate;
      savePrefs();
      save();
      render();
      return;
    }
    return setPref(ds.lcCheck, !prefs[ds.lcCheck]);
  }
  if (ds.lcArchenemy) {
    const players = seatPlayers(g.players, g.players.length).map((p) => ({ ...p, archenemy: p.id === ds.lcArchenemy }));
    startTable(buildGame(players), { spinFirst: false });
    spinAfterSheet = prefs.randomFirst;
    return openSheet({ kind: 'menu', tab: 'table' });
  }
  if (t.matches('[data-lc-restart]')) {
    if (pristine() || g.result) return rebuild({ count: prefs.count, spinFirst: prefs.randomFirst });
    return openSheet({ kind: 'confirm', title: 'Start a new game?', text: 'Everyone goes back to their starting life. This game is not logged.', yes: 'New game', action: 'restart' });
  }
  if (t.matches('[data-lc-confirm]')) {
    const action = overlay.action;
    if (action === 'restart') return rebuild({ count: prefs.count, spinFirst: prefs.randomFirst });
    if (action === 'deck') {
      const deckId = overlay.deckId;
      rebuild({ count: g.players.length, spinFirst: prefs.randomFirst });
      const mine = LC.mePlayer(table.game);
      if (mine) seatMyDeck(mine.id, deckId);
    }
    return;
  }
  if (t.matches('[data-lc-end-open]')) return openSheet({ kind: 'end', how: 'alt-win' });
  if (ds.lcEndHow) {
    overlay.how = ds.lcEndHow;
    return renderOverlay();
  }
  if (ds.lcEndWinner != null) return act({ type: 'end', winner: ds.lcEndWinner || null, how: overlay.how });
  if (t.matches('[data-lc-show-over]')) return openSheet({ kind: 'over' });
  if (t.matches('[data-lc-reopen]')) {
    act({ type: 'reopen' });
    overlay = null;
    return render();
  }
  if (t.matches('[data-lc-details]')) {
    const s = LC.summarize(g, { format: table.meta?.deckFormat || undefined });
    overlay.details = { result: s?.result || '', how: s?.how || '', tags: s?.tags || [], mulligans: null, mvp: '', notes: '' };
    return renderOverlay();
  }
  if (t.matches('[data-lc-details-cancel]')) {
    overlay.details = null;
    return renderOverlay();
  }
  if (t.matches('[data-lc-details-save]')) return saveDetails();
  if (ds.lcDraft) {
    const field = ds.lcDraft;
    overlay.details[field] = ds.value === '' ? (field === 'mulligans' ? null : '') : field === 'mulligans' ? Number(ds.value) : ds.value;
    return renderOverlay();
  }
  if (ds.lcTag) {
    const tags = overlay.details.tags;
    overlay.details.tags = tags.includes(ds.lcTag) ? tags.filter((x) => x !== ds.lcTag) : [...tags, ds.lcTag];
    return renderOverlay();
  }
  if (t.matches('[data-lc-unlog]')) return retractLog(g.id, { undone: true });
  if (t.matches('[data-lc-relog]')) {
    markLogged(g.id, null);
    return autoLog();
  }
  if (ds.lcLogDeck) {
    seatMyDeck(ds.p, ds.lcLogDeck).then(() => autoLog());
    return;
  }
  if (t.matches('[data-lc-sideboard]')) return openSheet({ kind: 'sideboard' });
  if (t.matches('[data-lc-next]')) return startTable(LC.nextGame(g, { at: Date.now() }), { spinFirst: false });
  if (t.matches('[data-lc-rematch]')) return rebuild({ count: g.players.length, spinFirst: prefs.randomFirst });
  if (t.matches('[data-lc-exit]')) {
    leaveTable();
    window.dispatchEvent(new CustomEvent('navigate', { detail: { path: '/play' } }));
  }
}

function onTableInput(e) {
  const t = e.target;
  if (t.dataset.lcDraftText && overlay?.details) overlay.details[t.dataset.lcDraftText] = t.value;
  else if (t.dataset.lcCmdrQ) searchCommanders(t.value, Number(t.dataset.slot || 0));
  else if (t.matches('[data-lc-life-input]')) {
    const n = parseInt(t.value, 10);
    if (n > 0) {
      prefs.life = Math.min(999, n);
      savePrefs();
    }
  }
}

function onTableChange(e) {
  const t = e.target;
  if (t.dataset.lcNameInput) {
    quietly({ type: 'player', p: t.dataset.lcNameInput, patch: { name: t.value } });
    // Someone met before sits down with the commanders they had last time
    if (recallOpponent(t.dataset.lcNameInput)) render();
    else updateSeats();
  } else if (t.matches('[data-lc-life-input]')) {
    setPref('life', prefs.life);
  }
}

function onKeyDown(e) {
  // Enter in the commander search without picking a result: use the name as typed
  if (e.key === 'Enter' && e.target.dataset?.lcCmdrQ) {
    const p = LC.playerById(table.game, e.target.dataset.lcCmdrQ);
    const slot = Number(e.target.dataset.slot || 0);
    const typed = e.target.value.trim();
    if (p && typed && typed !== LC.commanderNames(p)[slot]) {
      e.preventDefault();
      const exact = searchResults?.slot === slot && searchResults.cards.find((c) => c.name.toLowerCase() === typed.toLowerCase());
      searchResults = null;
      seatCommander(p.id, exact ? exact.name : typed, { slot, ...(exact ? { colors: wubrg(exact.colors), art: exact.art_crop_url } : {}) });
      if (!(p.partner && slot === 0 && LC.commanderNames(LC.playerById(table.game, p.id)).length < 2)) return closeOverlay();
      root.querySelector('[data-lc-cmdr-q][data-slot="1"]')?.focus();
      return;
    }
  }
  if (e.key === 'Enter' && e.target.matches?.('.lc-name-input, [data-lc-cmdr-q]')) e.target.blur();
  if (e.key === 'Escape') {
    if (overlay) closeOverlay();
    else if (cmdMode || swapMode) {
      cmdMode = null;
      swapMode = null;
      updateSeats();
    }
  }
  if ((e.metaKey || e.ctrlKey) && e.key === 'z' && !e.target.matches?.('input, textarea')) {
    e.preventDefault();
    doUndo();
  }
}

// ── Page ─────────────────────────────────────────────────────────────────────────────────

function render() {
  if (!root || !table) return;
  root.classList.add('lc-root-playing');
  enterTable();
  renderTable();
}

function show() {
  if (!prefs) prefs = loadPrefs();
  const params = new URLSearchParams(location.search);
  if (params.get('deck')) {
    pendingDeck = params.get('deck');
    history.replaceState(null, '', '/table');
  }
  if (!table) {
    const saved = readJson(TABLE_KEY, null);
    if (saved?.game?.v === 1) table = { ...saved, game: LC.withoutTurns(saved.game), past: (saved.past || []).map(LC.withoutTurns) };
  }
  if (!table) {
    me = readJson(ME_KEY, null);
    newDefaultTable();
  } else if (table.game.result) {
    const score = table.game.matchId ? LC.matchScore(table.game) : null;
    const status = loggedOf(table.game.id)?.status;
    // A finished match game waits for the next game; anything else starts the same table fresh
    if (score && !score.over) overlay = { kind: 'over' };
    else if (!status && LC.mePlayer(table.game)?.deck?.id) {
      overlay = { kind: 'over' };
      autoLog();
    } else rebuild({ count: table.game.players.length, spinFirst: prefs.randomFirst });
  }
  catchUpIdle();
  render();
  loadMe();
  loadMyDecks().then(applyPendingDeck).then(fillArt);
  loadNameSuggestions();
  loadPickerSuggestions();
  fillVariantDecks();
  flushQueue();
  registerOfflineCache();
}

/** /table?deck=<id> ("Play" on a deck), or the last deck played when nobody has one yet. */
function applyPendingDeck() {
  if (!table || !myDecks) return;
  const mine = LC.mePlayer(table.game);
  if (!mine) return;
  const wanted = pendingDeck;
  pendingDeck = null;
  if (wanted) {
    if (String(mine.deck?.id) === String(wanted)) return;
    if (!myDecks.some((d) => String(d.id) === String(wanted))) return;
    if (pristine() || table.game.result) {
      const deck = myDecks.find((d) => String(d.id) === String(wanted));
      // Coming from a Commander deck to a 60-card table (or back) changes the format too
      const commander = /commander|edh/i.test(deck.format || '');
      if (commander !== (prefs.format === 'commander') && ['commander', 'constructed'].includes(prefs.format)) {
        prefs.format = commander ? 'commander' : 'constructed';
        prefs.life = LC.PRESETS[prefs.format].startingLife;
        prefs.count = LC.PRESETS[prefs.format].players;
        savePrefs();
        rebuild({ count: prefs.count });
      }
      seatMyDeck(LC.mePlayer(table.game).id, deck.id);
      return;
    }
    const deck = myDecks.find((d) => String(d.id) === String(wanted));
    openSheet({ kind: 'confirm', title: `Play ${deck.name}?`, text: 'A game is still going. Start a new one with this deck? The current game is not logged.', yes: 'New game with this deck', action: 'deck', deckId: deck.id });
    return;
  }
  if (mine.deck || !pristine()) return;
  if (prefs.lastDeckId && myDecks.some((d) => d.id === prefs.lastDeckId)) return seatMyDeck(mine.id, prefs.lastDeckId);
  // Nothing remembered on this device: the deck played most recently
  api.getAllGames().then(({ games }) => {
    const last = (games || []).find((x) => myDecks.some((d) => d.id === x.deck_id));
    const now = table && LC.mePlayer(table.game);
    if (last && now && !now.deck && pristine()) seatMyDeck(now.id, last.deck_id);
  }).catch(() => {});
}

async function flushQueue() {
  if (!api.token || !queue.size() || !navigator.onLine) return;
  const { sent, failed } = await queue.flush();
  for (const e of sent) markLogged(e.body.client_ref, { status: 'sent', deckId: e.deckId });
  if (sent.length) showToast(`Logged ${sent.length} game${sent.length === 1 ? '' : 's'} saved while offline`, 'success', 3000);
  for (const { entry, error } of failed) showToast(`Couldn't log a game to ${entry.label || 'a deck'}: ${error.message}`, 'error', 5000);
  if (overlay?.kind === 'over') renderOverlay();
}

function registerOfflineCache() {
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
  navigator.serviceWorker.register('/table-sw.js', { scope: '/table' }).catch(() => {});
}

export function setupLifeCounter() {
  root = document.getElementById('table-root');
  if (!root) return;
  let shown = false;
  window.addEventListener('page:table', () => {
    shown = true;
    show();
  });
  // Leaving the page puts the screen back to normal
  const page = document.getElementById('table-page');
  new MutationObserver(() => {
    if (page.classList.contains('hidden') && shown) {
      shown = false;
      leaveTable();
      root.classList.remove('lc-root-playing');
    }
  }).observe(page, { attributes: true, attributeFilter: ['class'] });

  root.addEventListener('pointerdown', onPointerDown, true);
  root.addEventListener('pointerup', (e) => endHold(e));
  root.addEventListener('pointercancel', (e) => endHold(e, true));
  root.addEventListener('lostpointercapture', (e) => endHold(e, true));
  root.addEventListener('contextmenu', (e) => {
    if (e.target.closest('.lc-table')) e.preventDefault();
  });
  root.addEventListener('click', (e) => {
    if (swallowClick) {
      swallowClick = false;
      e.preventDefault();
      return;
    }
    if (table) onTableClick(e);
  });
  root.addEventListener('input', onTableInput);
  root.addEventListener('change', onTableChange);
  root.addEventListener('keydown', onKeyDown);
  document.addEventListener('keydown', (e) => {
    if (document.body.classList.contains('lc-playing') && !root.contains(e.target)) onKeyDown(e);
  });
  // iOS pinch zoom ignores user-scalable=no
  document.addEventListener('gesturestart', (e) => {
    if (document.body.classList.contains('lc-playing')) e.preventDefault();
  });
  landscape.addEventListener('change', () => {
    if (document.body.classList.contains('lc-playing')) render();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && table) markSeen();
    else if (document.body.classList.contains('lc-playing')) catchUpIdle();
    if (document.visibilityState === 'visible' && document.body.classList.contains('lc-playing')) {
      requestWakeLock();
      updateSeats();
    }
  });
  window.addEventListener('online', flushQueue);
  setInterval(() => {
    if (queue.size()) flushQueue();
  }, 30000);
  // Something else (the deck page) may also want to send queued games
  if (navigator.onLine) setTimeout(flushQueue, 4000);
}
