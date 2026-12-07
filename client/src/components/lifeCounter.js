/**
 * The life counter (/table): a phone lying flat in the middle of the table, each player's panel
 * turned to face their seat. Tap a side of a panel for ±1, hold for ±10. Secondary counters,
 * commander damage and the Monarch live behind each panel's menu; dice, the turn tracker, the
 * clock, history and undo behind the hub in the middle.
 *
 * The rules are in shared/lifeCounter.js; this file draws them. The game is saved to
 * localStorage after every change, so a reload (or the screen going off) carries on where it
 * was, and the page works with no connection once loaded (public/table-sw.js caches it).
 *
 * When the game ends and the signed-in player picked one of their decks, a short sheet logs it
 * through POST /api/decks/:id/games, prefilled from the counter; offline, it's queued
 * (utils/gameQueue.js) and sent when the connection is back.
 */
import api from '../services/api.js';
import { showToast, formatMana } from '../utils/ui.js';
import * as LC from '../../../shared/lifeCounter.js';
import { GAME_TAGS, durationLabel, ordinal } from '../../../shared/playStats.js';
import { createGameQueue } from '../utils/gameQueue.js';
import '../styles/lifeCounter.css';

const TABLE_KEY = 'lifeCounter.table';
const SETUP_KEY = 'lifeCounter.setup';
const DECKS_KEY = 'lifeCounter.decks';
const LOGGED_KEY = 'lifeCounter.logged';
const HOLD_MS = 450;
const REPEAT_MS = 550;
const COLORS = ['W', 'U', 'B', 'R', 'G'];
const LIFE_CHOICES = [20, 25, 30, 40];
const TAG_LABEL = Object.fromEntries(GAME_TAGS.map((t) => [t.id, t.label]));
const OUT_LABEL = { life: 'Out of life', commander: 'Commander damage', poison: 'Poisoned', concede: 'Conceded', manual: 'Knocked out' };
const HOW_LABEL = { 'alt-win': 'Alternate win', concede: 'Concession', time: 'Time', other: 'Other', draw: 'Draw', life: 'Life', commander: 'Commander damage', poison: 'Poison' };

/** Secondary counters, in the order the player menu shows them. */
const COUNTERS = [
  { key: 'poison', label: 'Poison', icon: 'ph-flask' },
  { key: 'energy', label: 'Energy', icon: 'ph-lightning' },
  { key: 'experience', label: 'Experience', icon: 'ph-star' },
  { key: 'rad', label: 'Rad', icon: 'ph-radioactive' },
  { key: 'tax', label: 'Commander casts', icon: 'ph-coins', commander: true },
  { key: 'tax2', label: 'Partner casts', icon: 'ph-coins', partner: true },
  { key: 'storm', label: 'Storm', icon: 'ph-cloud-lightning' },
  { key: 'ring', label: 'Ring tempted', icon: 'ph-eye' },
];

const queue = createGameQueue({
  storage: localStorage,
  send: (entry) => api.createDeckGame(entry.deckId, entry.body),
});

let root = null;
let table = null; // { game, past } from shared/lifeCounter.js
let setup = null;
let overlay = null; // { kind, ... } the sheet that's open
let draft = null; // the end-of-game log form
let myDecks = null;
let nameSuggestions = [];
let deckSuggestColors = new Map();
let wakeLock = null;
let ticker = null;
let landscape = window.matchMedia('(orientation: landscape)');
let viewportMeta = null;
let flashTimers = new Map();
let chosen = null; // player just picked to go first, for a moment
let pendingDeck = null; // /table?deck=<id>: the deck to set the signed-in player up with

function escapeHtml(text) {
  return String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const pips = (colors) => (colors ? formatMana(colors.split('').map((c) => `{${c}}`).join('')) : '');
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
  const s = Math.max(0, Math.floor(Math.abs(ms) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return `${ms < 0 ? '−' : ''}${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${sec}`;
};
/** Scryfall's art crop for a card image URL from the database. */
const artCrop = (url) => (url ? url.replace(/\/(normal|large|small|png)\//, '/art_crop/').replace(/\.png(\?|$)/, '.jpg$1') : null);
/** A URL safe inside url('...') in a style attribute. */
const cssUrl = (url) => String(url).replace(/['"()\s\\]/g, (c) => `%${c.charCodeAt(0).toString(16).padStart(2, '0')}`);
/** Art for a commander or deck typed in by name (Scryfall finds the closest card; a miss shows no art). */
const artForName = (name) => {
  const first = String(name || '').split(/\s*(?:\/\/?|&|\+)\s*/)[0].trim();
  return first.length >= 3 ? `https://api.scryfall.com/cards/named?fuzzy=${encodeURIComponent(first)}&format=image&version=art_crop` : null;
};

// ── Setup ──────────────────────────────────────────────────────────────────────────────────

function defaultSetup() {
  return {
    format: 'commander',
    life: 40,
    count: 4,
    bestOf: 1,
    clock: 'off',
    clockMinutes: 25,
    rotate: true,
    randomFirst: true,
    players: Array.from({ length: LC.MAX_PLAYERS }, (_, i) => ({ name: '', color: LC.PLAYER_COLOR_KEYS[i], me: i === 0, deckId: null, deckName: '', colors: '', art: null, partner: false, deckFormat: null })),
  };
}

function loadSetup() {
  const saved = readJson(SETUP_KEY, null);
  const base = defaultSetup();
  if (!saved) return base;
  const players = base.players.map((p, i) => ({ ...p, ...(saved.players?.[i] || {}) }));
  return { ...base, ...saved, players };
}

function saveSetup() {
  writeJson(SETUP_KEY, setup);
}

function setFormat(format) {
  const preset = LC.PRESETS[format] || LC.PRESETS.custom;
  setup.format = format;
  if (format !== 'custom') setup.life = preset.startingLife;
  setup.count = preset.players;
  if (format === '2hg') setup.bestOf = 1;
}

async function loadMyDecks() {
  if (!api.token) return;
  myDecks = readJson(DECKS_KEY, null);
  try {
    const decks = await api.getDecks();
    const list = (Array.isArray(decks) ? decks : decks.decks || []).filter((d) => !/cube/i.test(d.format || ''));
    myDecks = list.map((d) => ({ id: d.id, name: d.name, format: d.format, image: d.preview_image || null }));
    writeJson(DECKS_KEY, myDecks);
  } catch {
    // Offline: the remembered list will do
  }
  if (pendingDeck && myDecks?.some((d) => String(d.id) === pendingDeck)) {
    const deckId = pendingDeck;
    pendingDeck = null;
    // Coming from a deck: that deck, with the pod size the format suggests
    const deck = myDecks.find((d) => String(d.id) === deckId);
    if (/commander|edh/i.test(deck.format || '') && setup.format !== 'commander') setFormat('commander');
    let me = setup.players.findIndex((p) => p.me);
    if (me < 0 || me >= setup.count) {
      me = 0;
      setup.players.forEach((p, k) => { p.me = k === 0; });
    }
    return pickMyDeck(me, deckId);
  }
  if (!table?.game || overlay?.kind === 'setup') render();
}

async function loadNameSuggestions() {
  if (!api.token) return;
  try {
    const { suggestions } = await api.suggestOpponents('', 'name');
    nameSuggestions = suggestions.map((s) => s.value);
    const list = root.querySelector('#lc-names');
    if (list) list.innerHTML = nameSuggestions.map((n) => `<option value="${escapeHtml(n)}">`).join('');
  } catch {
    // Type-ahead is a convenience
  }
}

let suggestTimer = null;
function suggestDecks(q) {
  if (!api.token) return;
  clearTimeout(suggestTimer);
  suggestTimer = setTimeout(async () => {
    try {
      const { suggestions } = await api.suggestOpponents(q, 'deck');
      for (const s of suggestions) if (s.colors) deckSuggestColors.set(s.value.toLowerCase(), s.colors);
      const list = root.querySelector('#lc-decks');
      if (list) list.innerHTML = suggestions.map((s) => `<option value="${escapeHtml(s.value)}">${s.logged ? 'met before' : 'commander'}</option>`).join('');
    } catch {
      // Type-ahead is a convenience
    }
  }, 180);
}

/** Pick one of my decks for a player: its name, colors, commander art and partners. */
async function pickMyDeck(i, deckId) {
  const p = setup.players[i];
  const deck = myDecks?.find((d) => String(d.id) === String(deckId));
  p.deckId = deck ? deck.id : null;
  p.deckName = deck?.name || '';
  p.deckFormat = deck?.format || null;
  p.art = artCrop(deck?.image);
  p.colors = '';
  p.partner = false;
  saveSetup();
  render();
  if (!deck) return;
  try {
    const { deck: full } = await api.getDeck(deck.id);
    const commanders = (full.cards || []).filter((c) => c.is_commander && (c.board_type || 'mainboard') === 'mainboard');
    const names = [...new Set(commanders.map((c) => c.name))];
    const identity = new Set();
    for (const c of commanders.length ? commanders : (full.cards || []).filter((x) => x.board_type !== 'maybeboard')) {
      for (const ch of String(c.color_identity || '').toUpperCase()) if (COLORS.includes(ch)) identity.add(ch);
    }
    if (p.deckId !== deck.id) return;
    p.colors = COLORS.filter((c) => identity.has(c)).join('');
    p.partner = names.length >= 2;
    const art = commanders.find((c) => c.image_url)?.image_url;
    if (art) p.art = artCrop(art);
    saveSetup();
    if (!table?.game || overlay?.kind === 'setup') render();
  } catch {
    // Offline: name and cover art are enough
  }
}

function renderSetup() {
  const s = setup;
  const preset = LC.PRESETS[s.format];
  const commander = preset.commanderDamageToLose > 0;
  const seg = (name, options, value) => `<div class="seg lc-seg" role="radiogroup">${options.map(([v, label]) => `<button type="button" class="seg-btn${String(v) === String(value) ? ' active' : ''}" data-lc-set="${name}" data-value="${escapeHtml(v)}" role="radio" aria-checked="${String(v) === String(value)}">${label}</button>`).join('')}</div>`;
  const teams = s.format === '2hg';
  const counts = teams ? [2, 3, 4] : [2, 3, 4, 5, 6, 7, 8];
  const signedIn = !!api.token;
  const players = s.players.slice(0, s.count).map((p, i) => {
    const deckField = p.me && signedIn && myDecks
      ? `<select data-lc-mydeck="${i}" aria-label="Your deck"><option value="">Your deck (to log the game)…</option>${myDecks.map((d) => `<option value="${d.id}" ${String(d.id) === String(p.deckId) ? 'selected' : ''}>${escapeHtml(d.name)}</option>`).join('')}</select>`
      : `<input type="text" data-lc-deck="${i}" value="${escapeHtml(p.deckName)}" list="lc-decks" placeholder="${commander ? 'Commander' : 'Deck'}" autocomplete="off" aria-label="Player ${i + 1} deck">`;
    return `<div class="lc-setup-player" style="--pc:${LC.PLAYER_COLORS[p.color]}">
      <button type="button" class="lc-swatch" data-lc-color="${i}" aria-label="Change color" title="Change color"></button>
      <input type="text" data-lc-name="${i}" value="${escapeHtml(p.name)}" list="lc-names" placeholder="${teams ? `Team ${i + 1}` : `Player ${i + 1}`}" autocomplete="off" aria-label="Player ${i + 1} name" maxlength="40">
      <label class="lc-me" title="This is me"><input type="radio" name="lc-me" data-lc-me="${i}" ${p.me ? 'checked' : ''}> Me</label>
      <div class="lc-setup-deck">${deckField}
        ${p.colors ? `<span class="lc-setup-pips">${pips(p.colors)}</span>` : ''}
        ${commander ? `<label class="lc-partner"><input type="checkbox" data-lc-partner="${i}" ${p.partner ? 'checked' : ''}> Partners</label>` : ''}
      </div>
    </div>`;
  }).join('');
  const saved = table?.game && !table.game.result;
  root.innerHTML = `<div class="lc-setup">
    ${saved ? `<div class="lc-resume"><span><i class="ph ph-play-circle"></i> A game is in progress (${table.game.players.map((p) => escapeHtml(p.name)).join(', ')}).</span><button type="button" class="btn btn-primary btn-sm" data-lc-resume>Back to the game</button></div>` : ''}
    <section class="an-section lc-setup-section">
      <h3>Format</h3>
      <div class="lc-setup-row">${seg('format', Object.entries(LC.PRESETS).map(([id, p]) => [id, p.label]), s.format)}</div>
      <div class="lc-setup-row"><span class="pl-label">Starting life</span>${seg('life', [...LIFE_CHOICES.map((n) => [n, n])], LIFE_CHOICES.includes(s.life) ? s.life : '')}
        <input type="number" class="lc-life-input" min="1" max="999" inputmode="numeric" data-lc-life-input value="${s.life}" aria-label="Starting life"></div>
      <div class="lc-setup-row"><span class="pl-label">${teams ? 'Teams' : 'Players'}</span>${seg('count', counts.map((n) => [n, n]), s.count)}</div>
      ${teams ? '<p class="an-note">Two-Headed Giant: each panel is a team sharing 30 life; 15 poison loses.</p>' : ''}
      <div class="lc-setup-row"><span class="pl-label">Match</span>${seg('bestOf', [[1, 'Single game'], [3, 'Best of three']], s.bestOf)}</div>
      <div class="lc-setup-row"><span class="pl-label">Clock</span>${seg('clock', [['off', 'Off'], ['turn', 'Turn timer'], ['chess', 'Chess clock']], s.clock)}
        ${s.clock === 'chess' ? `<label class="lc-inline">Minutes each <input type="number" min="1" max="180" inputmode="numeric" data-lc-minutes value="${s.clockMinutes}"></label>` : ''}</div>
      <div class="lc-setup-row lc-checks">
        <label><input type="checkbox" data-lc-check="rotate" ${s.rotate ? 'checked' : ''}> Turn panels to face each seat</label>
        <label><input type="checkbox" data-lc-check="randomFirst" ${s.randomFirst ? 'checked' : ''}> Pick who goes first at random</label>
      </div>
    </section>
    <section class="an-section lc-setup-section">
      <h3>${teams ? 'Teams' : 'Players'} <span class="muted">clockwise round the table</span></h3>
      ${signedIn ? '' : '<p class="an-note">Sign in to log games to your decks. The counter works without it.</p>'}
      <div class="lc-setup-players">${players}</div>
      <datalist id="lc-names">${nameSuggestions.map((n) => `<option value="${escapeHtml(n)}">`).join('')}</datalist><datalist id="lc-decks"></datalist>
    </section>
    <div class="lc-setup-go"><button type="button" class="btn btn-primary lc-start" data-lc-start><i class="ph-fill ph-play"></i> Start game</button></div>
  </div>`;
  suggestDecks('');
}

function onSetupClick(e) {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.dataset.lcSet) {
    const v = t.dataset.value;
    const name = t.dataset.lcSet;
    if (name === 'format') setFormat(v);
    else if (name === 'life') setup.life = Number(v);
    else if (name === 'count') setup.count = Number(v);
    else if (name === 'bestOf') setup.bestOf = Number(v);
    else if (name === 'clock') setup.clock = v;
    saveSetup();
    render();
    return;
  }
  if (t.dataset.lcColor != null) {
    const p = setup.players[Number(t.dataset.lcColor)];
    const keys = LC.PLAYER_COLOR_KEYS;
    p.color = keys[(keys.indexOf(p.color) + 1) % keys.length];
    saveSetup();
    t.closest('.lc-setup-player').style.setProperty('--pc', LC.PLAYER_COLORS[p.color]);
    return;
  }
  if (t.matches('[data-lc-resume]')) {
    overlay = null;
    render();
    return;
  }
  if (t.matches('[data-lc-start]')) startGame();
}

function onSetupInput(e) {
  const t = e.target;
  if (t.dataset.lcName != null) {
    setup.players[Number(t.dataset.lcName)].name = t.value;
    saveSetup();
  } else if (t.dataset.lcDeck != null) {
    const p = setup.players[Number(t.dataset.lcDeck)];
    p.deckName = t.value;
    p.deckId = null;
    const colors = deckSuggestColors.get(t.value.trim().toLowerCase());
    if (colors) p.colors = colors;
    if (!t.value.trim()) p.colors = '';
    saveSetup();
    if (t.value.trim().length >= 2 || t.value === '') suggestDecks(t.value.trim());
  } else if (t.matches('[data-lc-life-input]')) {
    const n = parseInt(t.value, 10);
    if (n > 0) {
      setup.life = Math.min(999, n);
      saveSetup();
    }
  } else if (t.matches('[data-lc-minutes]')) {
    const n = parseInt(t.value, 10);
    if (n > 0) {
      setup.clockMinutes = Math.min(180, n);
      saveSetup();
    }
  }
}

function onSetupChange(e) {
  const t = e.target;
  if (t.dataset.lcMe != null) {
    const i = Number(t.dataset.lcMe);
    setup.players.forEach((p, k) => {
      p.me = k === i;
    });
    saveSetup();
    render();
  } else if (t.dataset.lcMydeck != null) {
    pickMyDeck(Number(t.dataset.lcMydeck), t.value);
  } else if (t.dataset.lcPartner != null) {
    setup.players[Number(t.dataset.lcPartner)].partner = t.checked;
    saveSetup();
  } else if (t.dataset.lcCheck) {
    setup[t.dataset.lcCheck] = t.checked;
    saveSetup();
  } else if (t.dataset.lcDeck != null) {
    // Show the colors a suggestion brought, in place: re-rendering here would take the focus
    // from whichever field was tapped next
    const p = setup.players[Number(t.dataset.lcDeck)];
    const box = t.closest('.lc-setup-deck');
    let pipsEl = box.querySelector('.lc-setup-pips');
    if (p.colors && !pipsEl) {
      pipsEl = document.createElement('span');
      pipsEl.className = 'lc-setup-pips';
      t.after(pipsEl);
    }
    if (pipsEl) pipsEl.innerHTML = pips(p.colors);
  }
}

function startGame() {
  const now = Date.now();
  const players = setup.players.slice(0, setup.count).map((p, i) => {
    const deckName = (p.deckName || '').trim();
    const mine = p.me && p.deckId != null;
    return {
      name: p.name.trim() || (setup.format === '2hg' ? `Team ${i + 1}` : `Player ${i + 1}`),
      color: p.color,
      me: !!p.me,
      partner: !!p.partner,
      deck: deckName || mine ? { ...(mine ? { id: p.deckId } : {}), name: deckName, colors: p.colors || '' } : null,
      art: mine ? p.art : p.art || (deckName ? artForName(deckName) : null),
    };
  });
  const config = LC.configFor(setup.format, { startingLife: setup.life, bestOf: setup.bestOf });
  const game = LC.newGame({ config, players, clock: { mode: setup.clock, budgetMs: setup.clockMinutes * 60000 } }, { at: now });
  table = LC.newTable(game);
  table.rotate = setup.rotate;
  table.meta = { deckFormat: setup.players.find((p) => p.me)?.deckFormat || null };
  draft = null;
  overlay = null;
  if (setup.randomFirst) pickFirst();
  save();
  enterTable();
  render();
  fillOpponentColors();
}

/** Opponent decks typed in without picking a suggestion: look their colors up once. */
async function fillOpponentColors() {
  if (!api.token || !table) return;
  for (const p of table.game.players) {
    if (p.me || !p.deck?.name || p.deck.colors) continue;
    let colors = deckSuggestColors.get(p.deck.name.toLowerCase());
    if (!colors) {
      try {
        const { suggestions } = await api.suggestOpponents(p.deck.name, 'deck');
        colors = suggestions.find((s) => s.value.toLowerCase() === p.deck.name.toLowerCase())?.colors;
      } catch {
        return; // Offline: the log just won't have colors for them
      }
    }
    if (colors && table) {
      // Not an undo step: it's setup, not play
      const past = table.past;
      act({ type: 'player', p: p.id, patch: { deck: { name: p.deck.name, colors } } });
      table.past = past;
      save();
    }
  }
}

function pickFirst() {
  const p = LC.randomPlayer(table.game);
  if (!p) return;
  act({ type: 'first', p: p.id });
  chosen = p.id;
  setTimeout(() => {
    chosen = null;
    if (table) updateSeats();
  }, 2600);
}

// ── Saving and acting ──────────────────────────────────────────────────────────────────────

function save() {
  if (!table) return writeJson(TABLE_KEY, null);
  // Undo steps are kept, but not so many they fill storage
  writeJson(TABLE_KEY, { ...table, past: table.past.slice(-25) });
}

function act(action) {
  if (!table) return;
  const before = table.game;
  table = { ...LC.dispatch(table, { ...action, at: Date.now() }), rotate: table.rotate, meta: table.meta };
  if (table.game === before) return;
  save();
  afterChange(before);
}

function doUndo() {
  if (!table || !LC.canUndo(table)) return;
  const before = table.game;
  table = { ...LC.undo(table), rotate: table.rotate, meta: table.meta };
  save();
  afterChange(before);
}

function afterChange(before) {
  const ended = !before.result && table.game.result;
  const reopened = before.result && !table.game.result;
  if (ended) {
    draft = null;
    overlay = { kind: 'over' };
    navigator.vibrate?.(80);
  } else if (reopened && overlay?.kind === 'over') {
    overlay = null;
  }
  // Knock-outs change the panels' look; everything else is a text update
  const outs = (g) => g.players.map((p) => (p.out ? p.out.reason : '')).join();
  if (outs(before) !== outs(table.game) || ended || reopened || before.players.length !== table.game.players.length) render();
  else {
    updateSeats();
    renderOverlay();
  }
}

// ── The table ──────────────────────────────────────────────────────────────────────────────

function enterTable() {
  document.body.classList.add('lc-playing');
  if (!viewportMeta) {
    viewportMeta = document.querySelector('meta[name="viewport"]');
    viewportMeta.dataset.normal = viewportMeta.content;
  }
  viewportMeta.content = 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover';
  if (!wakeLock) requestWakeLock();
  if (!ticker) ticker = setInterval(tick, 1000);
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

function seatInfo(p, g) {
  const now = Date.now();
  const cfg = g.config;
  const active = g.active === p.id && !g.result;
  const badges = [];
  if (g.monarch === p.id) badges.push('<span class="lc-badge lc-flag" title="The Monarch"><i class="ph-fill ph-crown"></i></span>');
  if (g.initiative === p.id) badges.push('<span class="lc-badge lc-flag" title="The Initiative"><i class="ph-fill ph-castle-turret"></i></span>');
  if (p.blessing) badges.push('<span class="lc-badge" title="City\'s blessing"><i class="ph-fill ph-buildings"></i></span>');
  const worst = LC.worstCommanderDamage(p);
  if (cfg.commanderDamageToLose && worst) badges.push(`<span class="lc-badge${worst >= cfg.commanderDamageToLose - 5 ? ' lc-danger' : ''}" title="Most commander damage from one commander"><i class="ph-fill ph-sword"></i>${worst}</span>`);
  for (const c of COUNTERS) {
    const v = p.counters[c.key];
    if (!v) continue;
    const shown = c.key === 'tax' || c.key === 'tax2' ? `+${v * 2}` : v;
    badges.push(`<span class="lc-badge${c.key === 'poison' && v >= cfg.poisonToLose - 3 ? ' lc-danger' : ''}" title="${c.label}"><i class="ph-fill ${c.icon}"></i>${shown}</span>`);
  }
  let clock = '';
  if (g.clock.mode === 'chess') {
    const t = LC.clockTimes(g, now)[p.id];
    clock = `<span class="lc-clock${t.remaining < 0 ? ' lc-danger' : ''}${active && g.clock.since != null ? ' running' : ''}" data-clock="${p.id}">${clockLabel(t.remaining)}</span>`;
  } else if (g.clock.mode === 'turn' && active) {
    clock = `<span class="lc-clock running" data-clock="${p.id}">${clockLabel(LC.turnElapsed(g, now))}</span>`;
  }
  const last = [...g.log].reverse().find((e) => e.p === p.id && e.k === 'life');
  const delta = last && now - (g.startedAt + last.t) < LC.COALESCE_MS ? last.d : 0;
  const outBy = p.out?.by ? LC.playerById(g, p.out.by) : null;
  return `
    <div class="lc-top">
      <span class="lc-name">${escapeHtml(p.name)}${p.me ? ' <i class="ph-fill ph-user-circle" title="You"></i>' : ''}</span>
      <button type="button" class="lc-menu-btn" data-lc-player="${p.id}" aria-label="${escapeHtml(p.name)}: counters and more"><i class="ph ph-dots-three-outline"></i></button>
    </div>
    <div class="lc-mid">
      <span class="lc-life" aria-live="polite">${p.life}</span>
      <span class="lc-delta${delta ? ' on' : ''}">${delta > 0 ? `+${delta}` : delta < 0 ? `−${-delta}` : ''}</span>
    </div>
    <div class="lc-bottom">
      ${badges.join('')}
      ${p.deck?.name ? `<span class="lc-deckname">${p.deck.colors ? pips(p.deck.colors) : ''} ${escapeHtml(p.deck.name)}</span>` : ''}
    </div>
    ${active ? `<div class="lc-turn"><span>Turn ${g.turn}</span>${clock}<button type="button" class="lc-pass" data-lc-pass>End turn <i class="ph ph-arrow-bend-up-right"></i></button></div>` : clock ? `<div class="lc-turn lc-turn-idle">${clock}</div>` : ''}
    ${chosen === p.id ? '<div class="lc-chosen-tag"><i class="ph-fill ph-dice-five"></i> Goes first</div>' : ''}
    ${p.out ? `<div class="lc-out-cover"><strong>${OUT_LABEL[p.out.reason]}</strong>${outBy ? `<span>from ${escapeHtml(outBy.name)}</span>` : ''}<button type="button" class="lc-revive" data-lc-revive="${p.id}"><i class="ph ph-arrow-counter-clockwise"></i> Bring back</button></div>` : ''}`;
}

function renderTable() {
  const g = table.game;
  const layout = LC.seatLayout(g.players.length, { landscape: landscape.matches, rotate: table.rotate !== false });
  const seats = g.players.map((p, i) => {
    const c = layout.cells[i];
    return `<section class="lc-seat${p.out ? ' is-out' : ''}${g.active === p.id && !g.result ? ' is-active' : ''}" data-seat="${p.id}"
        style="grid-area:${c.row + 1} / ${c.col + 1} / span ${c.rowSpan} / span ${c.colSpan};--pc:${LC.PLAYER_COLORS[p.color]}">
      <div class="lc-face" data-rot="${c.rotate}">
        ${p.art ? `<div class="lc-art" style="background-image:url('${escapeHtml(cssUrl(p.art))}')"></div>` : ''}
        <button type="button" class="lc-zone lc-minus" data-lc-life="-1" data-p="${p.id}" aria-label="${escapeHtml(p.name)}: lose life"><span>−</span></button>
        <button type="button" class="lc-zone lc-plus" data-lc-life="1" data-p="${p.id}" aria-label="${escapeHtml(p.name)}: gain life"><span>+</span></button>
        <div class="lc-info" data-info="${p.id}">${seatInfo(p, g)}</div>
      </div>
    </section>`;
  }).join('');
  root.innerHTML = `<div class="lc-table${g.result ? ' is-over' : ''}" style="grid-template-rows:repeat(${layout.rows},1fr);grid-template-columns:repeat(${layout.cols},1fr)">
      ${seats}
      <div class="lc-hub">${hubHtml()}</div>
    </div>
    <div class="lc-overlay-host"></div>`;
  renderOverlay();
}

function hubHtml() {
  const g = table.game;
  return `<button type="button" class="lc-hub-btn" data-lc-undo aria-label="Undo" title="Undo" ${LC.canUndo(table) ? '' : 'disabled'}><i class="ph ph-arrow-counter-clockwise"></i></button>
    <button type="button" class="lc-hub-btn lc-hub-main" data-lc-menu aria-label="Table menu" title="Dice, turns, history and more">${g.turn ? `<span class="lc-hub-turn">T${g.turn}</span>` : '<i class="ph ph-list"></i>'}</button>
    ${g.dayNight ? `<button type="button" class="lc-hub-btn" data-lc-daynight aria-label="Day or night" title="${g.dayNight === 'day' ? 'Day' : 'Night'}"><i class="ph-fill ${g.dayNight === 'day' ? 'ph-sun' : 'ph-moon'}"></i></button>` : ''}`;
}

function updateSeats() {
  if (!table || !root.querySelector('.lc-table')) return;
  const g = table.game;
  for (const p of g.players) {
    const seat = root.querySelector(`[data-seat="${p.id}"]`);
    if (!seat) continue;
    seat.classList.toggle('is-active', g.active === p.id && !g.result);
    const info = seat.querySelector('.lc-info');
    info.innerHTML = seatInfo(p, g);
  }
  const hub = root.querySelector('.lc-hub');
  if (hub) hub.innerHTML = hubHtml();
}

/** Clear a life change's "−3" once the taps have settled. */
function flashDelta(pid) {
  clearTimeout(flashTimers.get(pid));
  flashTimers.set(pid, setTimeout(() => {
    const info = root.querySelector(`[data-info="${pid}"] .lc-delta`);
    if (info) info.classList.remove('on');
  }, LC.COALESCE_MS));
}

function tick() {
  if (!table || document.hidden) return;
  const g = table.game;
  const sb = root.querySelector('[data-lc-sb-clock]');
  if (sb && g.endedAt) sb.textContent = clockLabel(Date.now() - g.endedAt);
  if (g.clock.mode === 'off' || g.result) return;
  const now = Date.now();
  const times = LC.clockTimes(g, now);
  for (const el of root.querySelectorAll('[data-clock]')) {
    const id = el.dataset.clock;
    if (g.clock.mode === 'chess') {
      el.textContent = clockLabel(times[id].remaining);
      el.classList.toggle('lc-danger', times[id].remaining < 0);
    } else el.textContent = clockLabel(LC.turnElapsed(g, now));
  }
}

// ── Holding a life button ──────────────────────────────────────────────────────────────────

let hold = null;

function onPointerDown(e) {
  const zone = e.target.closest('[data-lc-life]');
  if (!zone || e.button > 0) return;
  e.preventDefault();
  const sign = Number(zone.dataset.lcLife);
  const pid = zone.dataset.p;
  zone.setPointerCapture?.(e.pointerId);
  zone.classList.add('pressed');
  const h = { zone, pid, sign, held: false, pointerId: e.pointerId };
  h.timer = setTimeout(function repeat() {
    h.held = true;
    lifeChange(pid, sign * 10);
    h.timer = setTimeout(repeat, REPEAT_MS);
  }, HOLD_MS);
  hold = h;
}

function endHold(e, cancelled = false) {
  if (!hold || (e && e.pointerId !== hold.pointerId)) return;
  clearTimeout(hold.timer);
  hold.zone.classList.remove('pressed');
  if (!hold.held && !cancelled) lifeChange(hold.pid, hold.sign);
  hold = null;
}

function lifeChange(pid, d) {
  act({ type: 'life', p: pid, d });
  flashDelta(pid);
  navigator.vibrate?.(Math.abs(d) >= 10 ? 25 : 8);
}

// ── Sheets ─────────────────────────────────────────────────────────────────────────────────

function rotationOf(pid) {
  if (!table || table.rotate === false) return 0;
  const i = LC.indexOf(table.game, pid);
  return LC.seatLayout(table.game.players.length, { landscape: landscape.matches }).cells[i]?.rotate || 0;
}

function sheet(content, { rot = 0, cls = '' } = {}) {
  return `<div class="lc-sheet ${cls}" data-lc-close-bg>
    <div class="lc-sheet-body" data-rot="${rot}"><div class="lc-sheet-inner">${content}</div></div>
  </div>`;
}

function stepper(label, value, attrs, { icon = '', sub = '' } = {}) {
  return `<div class="lc-step">
    <span class="lc-step-label">${icon ? `<i class="ph-fill ${icon}"></i>` : ''}${label}${sub ? ` <small>${sub}</small>` : ''}</span>
    <button type="button" class="lc-step-btn" ${attrs} data-d="-1" aria-label="${label} minus one">−</button>
    <span class="lc-step-value">${value}</span>
    <button type="button" class="lc-step-btn" ${attrs} data-d="1" aria-label="${label} plus one">+</button>
  </div>`;
}

function playerSheet(pid) {
  const g = table.game;
  const p = LC.playerById(g, pid);
  if (!p) return '';
  const cfg = g.config;
  const counters = COUNTERS.filter((c) => (!c.commander || cfg.commanderDamageToLose) && (!c.partner || p.partner)).map((c) => {
    const v = p.counters[c.key];
    const sub = c.key === 'tax' || c.key === 'tax2' ? `tax +${v * 2}` : c.key === 'poison' ? `of ${cfg.poisonToLose}` : '';
    return stepper(c.label, v, `data-lc-counter="${c.key}" data-p="${p.id}"`, { icon: c.icon, sub });
  }).join('');
  const cmd = cfg.commanderDamageToLose ? g.players.filter((o) => o.id !== p.id).flatMap((o) => {
    const rows = [stepper(`${escapeHtml(o.name)}${o.partner ? ' (1st)' : ''}`, LC.commanderDamage(p, o.id, 0), `data-lc-cmd="${o.id}" data-i="0" data-p="${p.id}"`, { sub: o.deck?.name ? escapeHtml(o.deck.name) : '' })];
    if (o.partner) rows.push(stepper(`${escapeHtml(o.name)} (2nd)`, LC.commanderDamage(p, o.id, 1), `data-lc-cmd="${o.id}" data-i="1" data-p="${p.id}"`));
    return rows;
  }).join('') : '';
  const toggle = (on, attrs, icon, label) => `<button type="button" class="lc-toggle${on ? ' on' : ''}" ${attrs} aria-pressed="${on}"><i class="ph-fill ${icon}"></i> ${label}</button>`;
  const editing = overlay.edit;
  return sheet(`
    <header class="lc-sheet-head" style="--pc:${LC.PLAYER_COLORS[p.color]}">
      <span class="lc-dot"></span><h3>${escapeHtml(p.name)}</h3><span class="lc-sheet-life">${p.life} life</span>
      <button type="button" class="lc-x" data-lc-close aria-label="Close"><i class="ph ph-x"></i></button>
    </header>
    ${editing ? `<div class="lc-edit">
        <label>Name <input type="text" data-lc-edit-name="${p.id}" value="${escapeHtml(p.name)}" maxlength="40"></label>
        <label>Deck <input type="text" data-lc-edit-deck="${p.id}" value="${escapeHtml(p.deck?.name || '')}" ${p.deck?.id != null ? 'disabled' : ''}></label>
        <div class="lc-swatches">${LC.PLAYER_COLOR_KEYS.map((k) => `<button type="button" class="lc-swatch${k === p.color ? ' on' : ''}" style="--pc:${LC.PLAYER_COLORS[k]}" data-lc-edit-color="${k}" data-p="${p.id}" aria-label="${k}"></button>`).join('')}</div>
        ${cfg.commanderDamageToLose ? `<label class="lc-inline"><input type="checkbox" data-lc-edit-partner="${p.id}" ${p.partner ? 'checked' : ''}> Partner commanders</label>` : ''}
      </div>` : ''}
    <div class="lc-toggles">
      ${toggle(g.monarch === p.id, `data-lc-flag="monarch" data-p="${p.id}"`, 'ph-crown', 'Monarch')}
      ${toggle(g.initiative === p.id, `data-lc-flag="initiative" data-p="${p.id}"`, 'ph-castle-turret', 'Initiative')}
      ${toggle(p.blessing, `data-lc-blessing="${p.id}"`, 'ph-buildings', "City's blessing")}
      ${g.active !== p.id && !p.out ? `<button type="button" class="lc-toggle" data-lc-active="${p.id}"><i class="ph-fill ph-hourglass-medium"></i> It's their turn</button>` : ''}
    </div>
    <div class="lc-steps">${counters}</div>
    ${cmd ? `<h4 class="lc-sheet-sub">Commander damage taken <small>${cfg.commanderDamageToLose} from one commander knocks out</small></h4><div class="lc-steps">${cmd}</div>` : ''}
    <div class="lc-sheet-actions">
      <button type="button" class="btn btn-ghost btn-sm" data-lc-edit="${p.id}"><i class="ph ph-pencil-simple"></i> ${editing ? 'Done editing' : 'Edit'}</button>
      ${p.out ? `<button type="button" class="btn btn-secondary btn-sm" data-lc-revive="${p.id}"><i class="ph ph-arrow-counter-clockwise"></i> Bring back</button>`
        : `<button type="button" class="btn btn-ghost btn-sm" data-lc-ko="${p.id}" data-reason="concede"><i class="ph ph-flag"></i> Concede</button>
           <button type="button" class="btn btn-ghost btn-sm" data-lc-ko="${p.id}" data-reason="manual"><i class="ph ph-skull"></i> Knock out</button>`}
    </div>`, { rot: rotationOf(pid), cls: 'lc-player-sheet' });
}

function menuSheet() {
  const g = table.game;
  const now = Date.now();
  const active = g.active ? LC.playerById(g, g.active) : null;
  const holder = (flag) => `<div class="lc-chips">${[['', 'Nobody'], ...LC.alivePlayers(g).map((p) => [p.id, escapeHtml(p.name)])].map(([id, name]) => `<button type="button" class="lc-chip${(g[flag] || '') === id ? ' on' : ''}" data-lc-holder="${flag}" data-p="${id}">${name}</button>`).join('')}</div>`;
  const roll = overlay.roll;
  const score = g.matchId ? LC.matchScore(g) : null;
  return sheet(`
    <header class="lc-sheet-head">
      <h3>${g.turn ? `Turn ${g.turn}${active ? ` · ${escapeHtml(active.name)}` : ''}` : 'Table'}</h3>
      <span class="lc-sheet-life">${clockLabel(now - g.startedAt)} played</span>
      <button type="button" class="lc-x" data-lc-close aria-label="Close"><i class="ph ph-x"></i></button>
    </header>
    ${score ? `<p class="lc-match-line">Game ${g.gameNumber} of 3 · ${g.players.map((p) => `${escapeHtml(p.name)} ${score.wins[p.id]}`).join(' – ')}</p>` : ''}
    <div class="lc-menu-grid">
      <button type="button" class="lc-tool" data-lc-tool="pass" ${g.result ? 'disabled' : ''}><i class="ph ph-arrow-bend-up-right"></i>Pass turn</button>
      <button type="button" class="lc-tool" data-lc-tool="first"><i class="ph-fill ph-shuffle"></i>Random first player</button>
      <button type="button" class="lc-tool" data-lc-tool="d6"><i class="ph-fill ph-dice-six"></i>Roll d6</button>
      <button type="button" class="lc-tool" data-lc-tool="d20"><i class="ph-fill ph-polygon"></i>Roll d20</button>
      <button type="button" class="lc-tool" data-lc-tool="coin"><i class="ph-fill ph-coin"></i>Flip a coin</button>
      <button type="button" class="lc-tool" data-lc-tool="player"><i class="ph-fill ph-user-focus"></i>Random player</button>
    </div>
    ${roll ? `<div class="lc-roll" aria-live="polite"><span>${escapeHtml(roll.label)}</span><strong>${escapeHtml(roll.value)}</strong></div>` : ''}
    <h4 class="lc-sheet-sub">The Monarch</h4>${holder('monarch')}
    <h4 class="lc-sheet-sub">The Initiative</h4>${holder('initiative')}
    <h4 class="lc-sheet-sub">Day and night</h4>
    <div class="lc-chips">${[['', 'Neither'], ['day', '<i class="ph-fill ph-sun"></i> Day'], ['night', '<i class="ph-fill ph-moon"></i> Night']].map(([v, l]) => `<button type="button" class="lc-chip${(g.dayNight || '') === v ? ' on' : ''}" data-lc-dn="${v}">${l}</button>`).join('')}</div>
    <h4 class="lc-sheet-sub">Clock</h4>
    <div class="lc-chips">${[['off', 'Off'], ['turn', 'Turn timer'], ['chess', 'Chess clock']].map(([v, l]) => `<button type="button" class="lc-chip${g.clock.mode === v ? ' on' : ''}" data-lc-clock="${v}">${l}</button>`).join('')}
      ${g.clock.mode !== 'off' ? `<button type="button" class="lc-chip" data-lc-clock-op="${g.clock.paused ? 'resume' : 'pause'}"><i class="ph-fill ${g.clock.paused ? 'ph-play' : 'ph-pause'}"></i> ${g.clock.paused ? 'Resume' : 'Pause'}</button>` : ''}</div>
    <div class="lc-menu-row">
      <button type="button" class="btn btn-secondary" data-lc-history><i class="ph ph-clock-counter-clockwise"></i> History</button>
      <button type="button" class="btn btn-secondary" data-lc-undo ${LC.canUndo(table) ? '' : 'disabled'}><i class="ph ph-arrow-counter-clockwise"></i> Undo</button>
      <button type="button" class="btn btn-secondary" data-lc-fullscreen><i class="ph ph-corners-out"></i> Full screen</button>
    </div>
    <div class="lc-menu-row">
      ${g.result ? '<button type="button" class="btn btn-primary" data-lc-show-over><i class="ph ph-flag-checkered"></i> Game over</button>' : '<button type="button" class="btn btn-primary" data-lc-end-open><i class="ph ph-flag-checkered"></i> End game…</button>'}
      <button type="button" class="btn btn-ghost" data-lc-new><i class="ph ph-plus"></i> New game</button>
      <button type="button" class="btn btn-ghost" data-lc-exit><i class="ph ph-sign-out"></i> Leave</button>
    </div>`, { cls: 'lc-menu-sheet' });
}

function endSheet() {
  const g = table.game;
  const how = overlay.how || 'other';
  return sheet(`
    <header class="lc-sheet-head"><h3>End the game</h3>
      <button type="button" class="lc-x" data-lc-close aria-label="Close"><i class="ph ph-x"></i></button></header>
    <p class="an-note">Who won? Players still in: ${LC.alivePlayers(g).length}. Knock-outs end the game by themselves; this is for everything else.</p>
    <h4 class="lc-sheet-sub">How</h4>
    <div class="lc-chips">${[['alt-win', 'Alternate win'], ['concede', 'Everyone else conceded'], ['time', 'Time'], ['other', 'Other']].map(([v, l]) => `<button type="button" class="lc-chip${how === v ? ' on' : ''}" data-lc-end-how="${v}">${l}</button>`).join('')}</div>
    <div class="lc-winners">${g.players.map((p) => `<button type="button" class="lc-winner" style="--pc:${LC.PLAYER_COLORS[p.color]}" data-lc-end-winner="${p.id}"><i class="ph-fill ph-trophy"></i> ${escapeHtml(p.name)} won${p.out ? ' <small>(was out)</small>' : ''}</button>`).join('')}
      <button type="button" class="lc-winner lc-draw" data-lc-end-winner=""><i class="ph ph-handshake"></i> Draw</button></div>`, { cls: 'lc-menu-sheet' });
}

function logLine(e, g) {
  const name = (id) => escapeHtml(LC.playerById(g, id)?.name || '');
  const signed = (d) => (d > 0 ? `+${d}` : `−${-d}`);
  const label = COUNTERS.find((c) => c.key === e.k)?.label;
  switch (e.k) {
    case 'life': return `<b>${name(e.p)}</b> ${signed(e.d)} life <span class="muted">→ ${e.v}</span>`;
    case 'cmd': return `<b>${name(e.p)}</b> ${signed(e.d)} commander damage from ${name(e.s)}${e.i ? ' (2nd)' : ''} <span class="muted">→ ${e.v}</span>`;
    case 'out': return `<b>${name(e.p)}</b> is out: ${OUT_LABEL[e.d] || e.d}`;
    case 'back': return `<b>${name(e.p)}</b> is back in`;
    case 'turn': return `Turn ${e.v}: <b>${name(e.p)}</b>`;
    case 'monarch': return e.p ? `<b>${name(e.p)}</b> became the Monarch` : 'Nobody is the Monarch';
    case 'initiative': return e.p ? `<b>${name(e.p)}</b> took the Initiative` : 'Nobody has the Initiative';
    case 'daynight': return e.d ? `It became ${e.d}` : 'Day and night ended';
    case 'blessing': return `<b>${name(e.p)}</b> ${e.v ? 'got' : 'lost'} the city's blessing`;
    case 'roll': return e.v === 2 ? `Coin: ${e.d === 0 ? 'heads' : 'tails'}` : e.v === 0 ? `Random player: ${name(`p${e.d}`)}` : `d${e.v}: ${e.d}`;
    case 'end': return `Game ended: ${HOW_LABEL[e.d] || e.d}${e.p ? `, ${name(e.p)} won` : ''}`;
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
      <button type="button" class="btn btn-secondary btn-sm" data-lc-undo ${LC.canUndo(table) ? '' : 'disabled'}><i class="ph ph-arrow-counter-clockwise"></i> Undo last</button>
      <button type="button" class="lc-x" data-lc-close aria-label="Close"><i class="ph ph-x"></i></button></header>
    ${rows ? `<ol class="lc-history">${rows}</ol>` : '<p class="an-note">Nothing has happened yet.</p>'}`, { cls: 'lc-menu-sheet' });
}

// ── Game over and logging ──────────────────────────────────────────────────────────────────

const loggedMap = () => readJson(LOGGED_KEY, {});
function markLogged(id, status) {
  const map = loggedMap();
  map[id] = status;
  const keys = Object.keys(map);
  for (const k of keys.slice(0, Math.max(0, keys.length - 60))) delete map[k];
  writeJson(LOGGED_KEY, map);
}

function canLog(g) {
  const me = LC.mePlayer(g);
  return !!(api.token && me?.deck?.id != null);
}

function makeDraft(g) {
  const s = LC.summarize(g, { format: table.meta?.deckFormat || undefined });
  return s ? { ...s, mulligans: null, mvp: '', notes: '' } : null;
}

function overSheet() {
  const g = table.game;
  const r = g.result;
  const winner = r.winner ? LC.playerById(g, r.winner) : null;
  const score = g.matchId ? LC.matchScore(g) : null;
  const me = LC.mePlayer(g);
  const status = loggedMap()[g.id];
  let log = '';
  if (canLog(g)) {
    if (!draft || draft.client_ref !== g.id) draft = makeDraft(g);
    const d = draft;
    if (status === 'sent' || status === 'queued') {
      log = `<div class="lc-logged"><i class="ph-fill ${status === 'sent' ? 'ph-check-circle' : 'ph-cloud-slash'}"></i> ${status === 'sent' ? `Logged to ${escapeHtml(me.deck.name)}.` : 'Saved on this device; it will be logged when you are back online.'}</div>`;
    } else if (status === 'skipped') {
      log = `<div class="lc-logged muted">Not logged. <button type="button" class="btn btn-ghost btn-sm" data-lc-unskip>Log it after all</button></div>`;
    } else {
      const seg = (field, options) => `<div class="seg lc-seg">${options.map(([v, l]) => `<button type="button" class="seg-btn${String(d[field] ?? '') === String(v) ? ' active' : ''}" data-lc-draft="${field}" data-value="${v}">${l}</button>`).join('')}</div>`;
      log = `<div class="lc-log">
        <h4 class="lc-sheet-sub">Log to <b>${escapeHtml(me.deck.name)}</b></h4>
        <div class="lc-log-row">${seg('result', [['win', 'Win'], ['loss', 'Loss'], ['draw', 'Draw']])}
          <span class="muted">${d.seat ? `${ordinal(d.seat)} of ${d.players}` : `${d.players} players`}${d.turns ? ` · turn ${d.turns}` : ''} · ${durationLabel(d.duration_seconds)}</span></div>
        <p class="lc-log-opps muted">vs ${d.opponents.map((o) => `${o.colors ? pips(o.colors) : ''} ${escapeHtml(o.deck || o.name)}${o.deck && o.name ? ` (${escapeHtml(o.name)})` : ''}`).join(', ') || '–'}</p>
        <input type="text" class="lc-log-how" data-lc-draft-text="how" value="${escapeHtml(d.how)}" maxlength="500" aria-label="How it ended">
        <div class="lc-chips">${GAME_TAGS.map((t) => `<button type="button" class="lc-chip lc-chip-sm${d.tags.includes(t.id) ? ' on' : ''}" data-lc-tag="${t.id}">${t.label}</button>`).join('')}</div>
        <details class="lc-log-more"><summary>Mulligans, MVP, notes</summary>
          <div class="lc-log-row"><span class="pl-label">Mulligans</span>${seg('mulligans', [['', '?'], [0, '0'], [1, '1'], [2, '2'], [3, '3+']])}</div>
          <input type="text" data-lc-draft-text="mvp" value="${escapeHtml(d.mvp)}" placeholder="MVP cards, comma separated" aria-label="MVP cards">
          <textarea data-lc-draft-text="notes" rows="2" maxlength="4000" placeholder="Notes" aria-label="Notes">${escapeHtml(d.notes)}</textarea>
        </details>
        <div class="lc-log-go">
          <button type="button" class="btn btn-primary lc-save" data-lc-save><i class="ph-fill ph-floppy-disk"></i> Save game</button>
          <button type="button" class="btn btn-ghost" data-lc-skip>Skip</button>
        </div>
      </div>`;
    }
  } else if (me && api.token) {
    log = '<p class="an-note">Pick your deck at the start of a game to log it to your play stats.</p>';
  }
  const headline = r.draw ? 'Draw' : winner ? `${escapeHtml(winner.name)} wins` : 'Game over';
  const sub = [HOW_LABEL[r.how] || '', g.turn ? `turn ${g.turn}` : '', durationLabel(LC.durationSeconds(g, Date.now()))].filter(Boolean).join(' · ');
  const matchLine = score ? `<p class="lc-match-line">${score.over ? (score.winner ? `<b>${escapeHtml(LC.playerById(g, score.winner).name)}</b> wins the match` : 'The match is over') : `Game ${g.gameNumber} of 3`} · ${g.players.map((p) => `${escapeHtml(p.name)} ${score.wins[p.id]}`).join(' – ')}</p>` : '';
  return sheet(`
    <header class="lc-over-head" style="--pc:${winner ? LC.PLAYER_COLORS[winner.color] : 'var(--text-muted)'}">
      <i class="ph-fill ${r.draw ? 'ph-handshake' : 'ph-trophy'}"></i>
      <div><h2>${headline}</h2><p>${escapeHtml(sub)}</p></div>
      <button type="button" class="lc-x" data-lc-close aria-label="Look at the table"><i class="ph ph-x"></i></button>
    </header>
    ${matchLine}
    <div class="lc-menu-row">
      <button type="button" class="btn btn-secondary" data-lc-undo ${LC.canUndo(table) ? '' : 'disabled'}><i class="ph ph-arrow-counter-clockwise"></i> Undo</button>
      <button type="button" class="btn btn-ghost" data-lc-reopen><i class="ph ph-play"></i> Keep playing</button>
    </div>
    ${log}
    <div class="lc-menu-row lc-over-next">
      ${score && !score.over ? `<button type="button" class="btn btn-primary" data-lc-sideboard><i class="ph ph-arrows-clockwise"></i> Game ${g.gameNumber + 1}</button>` : `<button type="button" class="btn btn-secondary" data-lc-rematch><i class="ph ph-arrows-clockwise"></i> ${score ? 'New match' : 'Rematch'}</button>`}
      <button type="button" class="btn btn-ghost" data-lc-new><i class="ph ph-plus"></i> New game</button>
      <button type="button" class="btn btn-ghost" data-lc-exit><i class="ph ph-sign-out"></i> Leave</button>
    </div>`, { cls: 'lc-over-sheet' });
}

function sideboardSheet() {
  const g = table.game;
  const score = LC.matchScore(g);
  const loser = g.players.length === 2 && g.result?.winner ? g.players.find((p) => p.id !== g.result.winner) : null;
  return sheet(`
    <header class="lc-sheet-head"><h3>Sideboarding</h3><span class="lc-sheet-life" data-lc-sb-clock>${clockLabel(Date.now() - (g.endedAt || Date.now()))}</span></header>
    <p class="lc-match-line">${g.players.map((p) => `${escapeHtml(p.name)} ${score.wins[p.id]}`).join(' – ')} · next: game ${g.gameNumber + 1} of 3</p>
    <p class="an-note">${loser ? `${escapeHtml(loser.name)} lost the last game, so they choose to play or draw. They're set to go first; change it from the menu once the game starts.` : 'Pick who goes first from the menu once the game starts.'}</p>
    <div class="lc-menu-row"><button type="button" class="btn btn-primary lc-start" data-lc-next><i class="ph-fill ph-play"></i> Start game ${g.gameNumber + 1}</button>
    <button type="button" class="btn btn-ghost" data-lc-show-over>Back</button></div>`, { cls: 'lc-menu-sheet' });
}

function renderOverlay() {
  const host = root.querySelector('.lc-overlay-host');
  if (!host) return;
  if (!overlay || !table) {
    host.innerHTML = '';
    return;
  }
  const html = { player: () => playerSheet(overlay.p), menu: menuSheet, end: endSheet, history: historySheet, over: overSheet, sideboard: sideboardSheet }[overlay.kind]?.();
  // Keep typing where it was when a sheet redraws under the cursor
  const focused = document.activeElement;
  const focusKey = focused && host.contains(focused) ? [...focused.attributes].find((a) => a.name.startsWith('data-lc-'))?.name : null;
  const focusVal = focusKey ? focused.getAttribute(focusKey) : null;
  const caret = focused?.selectionStart;
  const scroller = host.querySelector('.lc-sheet-inner');
  const scroll = scroller?.scrollTop || 0;
  host.innerHTML = html || '';
  const inner = host.querySelector('.lc-sheet-inner');
  if (inner) inner.scrollTop = scroll;
  if (focusKey) {
    const el = host.querySelector(`[${focusKey}="${CSS.escape(focusVal)}"]`);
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

async function saveGame() {
  const g = table.game;
  const me = LC.mePlayer(g);
  if (!draft || !me?.deck?.id) return;
  const body = { ...draft };
  body.mvp_cards = String(draft.mvp || '').split(',').map((s) => s.trim()).filter(Boolean);
  body.notes = draft.notes || null;
  body.mulligans = draft.mulligans === '' || draft.mulligans == null ? null : Number(draft.mulligans);
  delete body.mvp;
  const entry = { deckId: me.deck.id, body, label: me.deck.name };
  const btn = root.querySelector('[data-lc-save]');
  if (btn) btn.disabled = true;
  try {
    await api.createDeckGame(entry.deckId, body);
    markLogged(g.id, 'sent');
    showToast(`Logged a ${body.result} to ${me.deck.name}`, 'success', 2000);
  } catch (error) {
    if (!navigator.onLine || error?.name === 'TypeError' || /HTTP 5\d\d|updating/i.test(error?.message || '')) {
      queue.add(entry);
      markLogged(g.id, 'queued');
      showToast('Offline: the game is saved and will be logged when you are back online', 'info', 3500);
    } else {
      showToast(`Couldn't log the game: ${error.message}`, 'error');
      if (btn) btn.disabled = false;
      return;
    }
  }
  renderOverlay();
}

async function flushQueue() {
  if (!api.token || !queue.size() || !navigator.onLine) return;
  const { sent, failed } = await queue.flush();
  for (const e of sent) markLogged(e.body.client_ref, 'sent');
  if (sent.length) showToast(`Logged ${sent.length} game${sent.length === 1 ? '' : 's'} saved while offline`, 'success', 3000);
  for (const { entry, error } of failed) showToast(`Couldn't log a game to ${entry.label || 'a deck'}: ${error.message}`, 'error', 5000);
  if (overlay?.kind === 'over') renderOverlay();
}

// ── Events on the table ────────────────────────────────────────────────────────────────────

function closeOverlay() {
  overlay = null;
  renderOverlay();
}

function onTableClick(e) {
  const t = e.target.closest('button, [data-lc-close-bg]');
  if (!t) return;
  const g = table.game;
  if (t.matches('[data-lc-close-bg]')) {
    if (e.target === t && overlay?.kind !== 'sideboard') closeOverlay();
    return;
  }
  if (t.dataset.lcLife) {
    // Keyboard presses (pointer taps are handled on pointerup)
    if (e.detail === 0) lifeChange(t.dataset.p, Number(t.dataset.lcLife));
    return;
  }
  const d = Number(t.dataset.d || 0);
  if (t.matches('[data-lc-close]')) return closeOverlay();
  if (t.dataset.lcPlayer) {
    overlay = { kind: 'player', p: t.dataset.lcPlayer };
    return renderOverlay();
  }
  if (t.matches('[data-lc-menu]')) {
    overlay = { kind: 'menu' };
    return renderOverlay();
  }
  if (t.matches('[data-lc-undo]')) return doUndo();
  if (t.matches('[data-lc-pass]')) return act({ type: 'pass' });
  if (t.matches('[data-lc-daynight]')) return act({ type: 'daynight', value: g.dayNight === 'day' ? 'night' : 'day' });
  if (t.dataset.lcRevive) return act({ type: 'revive', p: t.dataset.lcRevive });
  if (t.dataset.lcCounter) return act({ type: 'counter', p: t.dataset.p, key: t.dataset.lcCounter, d });
  if (t.dataset.lcCmd) return act({ type: 'cmd', p: t.dataset.p, from: t.dataset.lcCmd, i: Number(t.dataset.i), d });
  if (t.dataset.lcFlag) return act({ type: t.dataset.lcFlag, p: g[t.dataset.lcFlag] === t.dataset.p ? null : t.dataset.p });
  if (t.dataset.lcBlessing) return act({ type: 'blessing', p: t.dataset.lcBlessing, on: !LC.playerById(g, t.dataset.lcBlessing).blessing });
  if (t.dataset.lcActive) {
    act({ type: 'active', p: t.dataset.lcActive });
    return closeOverlay();
  }
  if (t.dataset.lcKo) {
    act({ type: 'ko', p: t.dataset.lcKo, reason: t.dataset.reason });
    if (overlay?.kind === 'player') closeOverlay();
    return;
  }
  if (t.dataset.lcEdit) {
    overlay.edit = !overlay.edit;
    return renderOverlay();
  }
  if (t.dataset.lcEditColor) return act({ type: 'player', p: t.dataset.p, patch: { color: t.dataset.lcEditColor } });
  if (t.dataset.lcHolder) return act({ type: t.dataset.lcHolder, p: t.dataset.p || null });
  if (t.dataset.lcDn != null) return act({ type: 'daynight', value: t.dataset.lcDn || null });
  if (t.dataset.lcClock) return act({ type: 'clock', mode: t.dataset.lcClock });
  if (t.dataset.lcClockOp) return act({ type: 'clock', op: t.dataset.lcClockOp });
  if (t.dataset.lcTool) return tool(t.dataset.lcTool);
  if (t.matches('[data-lc-history]')) {
    overlay = { kind: 'history' };
    return renderOverlay();
  }
  if (t.matches('[data-lc-fullscreen]')) {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else document.documentElement.requestFullscreen?.().catch(() => {});
    return;
  }
  if (t.matches('[data-lc-end-open]')) {
    overlay = { kind: 'end', how: 'alt-win' };
    return renderOverlay();
  }
  if (t.dataset.lcEndHow) {
    overlay.how = t.dataset.lcEndHow;
    return renderOverlay();
  }
  if (t.dataset.lcEndWinner != null) return act({ type: 'end', winner: t.dataset.lcEndWinner || null, how: overlay.how });
  if (t.matches('[data-lc-show-over]')) {
    overlay = { kind: 'over' };
    return renderOverlay();
  }
  if (t.matches('[data-lc-reopen]')) {
    act({ type: 'reopen' });
    overlay = null;
    return render();
  }
  if (t.dataset.lcDraft) {
    draft[t.dataset.lcDraft] = t.dataset.value === '' ? (t.dataset.lcDraft === 'mulligans' ? null : '') : t.dataset.lcDraft === 'mulligans' ? Number(t.dataset.value) : t.dataset.value;
    return renderOverlay();
  }
  if (t.dataset.lcTag) {
    const id = t.dataset.lcTag;
    draft.tags = draft.tags.includes(id) ? draft.tags.filter((x) => x !== id) : [...draft.tags, id];
    return renderOverlay();
  }
  if (t.matches('[data-lc-save]')) return saveGame();
  if (t.matches('[data-lc-skip]')) {
    markLogged(g.id, 'skipped');
    return renderOverlay();
  }
  if (t.matches('[data-lc-unskip]')) {
    markLogged(g.id, '');
    return renderOverlay();
  }
  if (t.matches('[data-lc-sideboard]')) {
    overlay = { kind: 'sideboard' };
    return renderOverlay();
  }
  if (t.matches('[data-lc-next]')) {
    const next = LC.nextGame(g, { at: Date.now() });
    table = { ...LC.newTable(next), rotate: table.rotate, meta: table.meta };
    overlay = null;
    draft = null;
    save();
    return render();
  }
  if (t.matches('[data-lc-rematch]')) {
    table = { ...LC.newTable(LC.rematch(g, { at: Date.now() })), rotate: table.rotate, meta: table.meta };
    overlay = null;
    draft = null;
    if (setup.randomFirst) pickFirst();
    save();
    return render();
  }
  if (t.matches('[data-lc-new]')) {
    overlay = { kind: 'setup' };
    leaveTable();
    return render();
  }
  if (t.matches('[data-lc-exit]')) {
    leaveTable();
    if (api.token) window.dispatchEvent(new CustomEvent('navigate', { detail: { path: '/play' } }));
    else window.location.href = '/';
  }
}

function tool(kind) {
  const g = table.game;
  if (kind === 'pass') {
    act({ type: 'pass' });
    return closeOverlay();
  }
  if (kind === 'first') {
    pickFirst();
    return closeOverlay();
  }
  if (kind === 'd6' || kind === 'd20') {
    const sides = kind === 'd6' ? 6 : 20;
    const value = LC.rollDie(sides);
    overlay.roll = { label: `d${sides}`, value: String(value) };
    act({ type: 'roll', sides, value });
  } else if (kind === 'coin') {
    const side = LC.flipCoin();
    overlay.roll = { label: 'Coin', value: side === 'heads' ? 'Heads' : 'Tails' };
    act({ type: 'roll', sides: 2, value: side === 'heads' ? 0 : 1 });
  } else if (kind === 'player') {
    const p = LC.randomPlayer(g);
    if (!p) return;
    overlay.roll = { label: 'Random player', value: p.name };
    act({ type: 'roll', sides: 0, value: Number(p.id.replace(/\D/g, '')) });
  }
  renderOverlay();
}

function onTableInput(e) {
  const t = e.target;
  if (t.dataset.lcDraftText) draft[t.dataset.lcDraftText] = t.value;
}

function onTableChange(e) {
  const t = e.target;
  if (t.dataset.lcEditName) act({ type: 'player', p: t.dataset.lcEditName, patch: { name: t.value } });
  else if (t.dataset.lcEditDeck) {
    const p = LC.playerById(table.game, t.dataset.lcEditDeck);
    const name = t.value.trim();
    act({ type: 'player', p: p.id, patch: { deck: name ? { name, colors: p.deck?.colors || '' } : null, art: name ? artForName(name) : null } });
    render();
  } else if (t.dataset.lcEditPartner) act({ type: 'player', p: t.dataset.lcEditPartner, patch: { partner: t.checked } });
}

// ── Page ───────────────────────────────────────────────────────────────────────────────────

function render() {
  if (!root) return;
  const playing = table?.game && overlay?.kind !== 'setup';
  root.classList.toggle('lc-root-playing', !!playing);
  if (playing) {
    enterTable();
    renderTable();
  } else {
    leaveTable();
    renderSetup();
  }
}

function show() {
  if (!setup) setup = loadSetup();
  const params = new URLSearchParams(location.search);
  if (params.get('deck')) {
    pendingDeck = params.get('deck');
    history.replaceState(null, '', '/table');
    if (!table?.game || table.game.result) overlay = { kind: 'setup' };
  }
  if (!table) {
    const saved = readJson(TABLE_KEY, null);
    if (saved?.game?.v === 1) table = saved;
  }
  if (!table) overlay = { kind: 'setup' };
  else if (table.game.result && !overlay) overlay = { kind: 'over' };
  render();
  loadMyDecks();
  loadNameSuggestions();
  flushQueue();
  registerOfflineCache();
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
    }
  }).observe(page, { attributes: true, attributeFilter: ['class'] });

  root.addEventListener('pointerdown', onPointerDown);
  root.addEventListener('pointerup', (e) => endHold(e));
  root.addEventListener('pointercancel', (e) => endHold(e, true));
  root.addEventListener('lostpointercapture', (e) => endHold(e, true));
  root.addEventListener('contextmenu', (e) => {
    if (e.target.closest('.lc-table')) e.preventDefault();
  });
  root.addEventListener('click', (e) => {
    if (root.querySelector('.lc-setup')) onSetupClick(e);
    else if (table) onTableClick(e);
  });
  root.addEventListener('input', (e) => {
    if (root.querySelector('.lc-setup')) onSetupInput(e);
    else onTableInput(e);
  });
  root.addEventListener('change', (e) => {
    if (root.querySelector('.lc-setup')) onSetupChange(e);
    else onTableChange(e);
  });
  // iOS pinch zoom ignores user-scalable=no
  document.addEventListener('gesturestart', (e) => {
    if (document.body.classList.contains('lc-playing')) e.preventDefault();
  });
  landscape.addEventListener('change', () => {
    if (document.body.classList.contains('lc-playing')) render();
  });
  document.addEventListener('visibilitychange', () => {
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
