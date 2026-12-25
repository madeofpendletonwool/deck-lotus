/**
 * Play logs: the games played with a deck. Each game ties to the saved version that matches the
 * list played, so results can be read per version ("did the last change help?"). Statistics
 * are worked out from the raw games by shared/playStats.js, in the browser.
 */
import db from '../db/connection.js';
import { GAME_TAG_IDS, RESULTS } from '../../shared/playStats.js';
import { createDeckVersion, deckSnapshot, getDeckVersions } from './deckService.js';
import { sameList } from './deckHistoryService.js';
import { emit } from './eventBus.js';

const MAX_GAMES_PER_DECK = 5000;
const MAX_PLAYERS = 10;
const MAX_NAMES = 20; // MVP or underperforming cards on one game
const MAX_LIFE_LOG = 256 * 1024; // characters of a counter game's timeline
const SOURCES = ['manual', 'counter'];
/** Games from a digital client. Only its own endpoint logs these; people can't pick it. */
const DIGITAL_SOURCES = ['phase'];
const PAPER = `COALESCE(g.source, 'manual') NOT IN (${DIGITAL_SOURCES.map((s) => `'${s}'`).join(', ')})`;

const bad = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
/** Colors as WUBRG letters in WUBRG order (C for colorless), from "bw", "W,B" or ["B","W"]. */
const wubrg = (value) => {
  const s = String(value || '').toUpperCase();
  return [...'WUBRGC'].filter((c) => s.includes(c)).join('');
};

function ownedDeck(deckId, userId) {
  const deck = db.get(`SELECT id, name, format FROM decks WHERE id = ? AND user_id = ?`, [deckId, userId]);
  if (!deck) throw bad('Deck not found or access denied', 404);
  return deck;
}

const text = (value, max) => {
  const s = String(value ?? '').trim();
  return s ? s.slice(0, max) : null;
};
const int = (value, min, max) => {
  if (value === null || value === undefined || value === '') return null;
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : null;
};
const parseJson = (raw, fallback) => {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
};

/** "2026-12-03", "2026-12-03T19:30", an ISO time or nothing (now) as a UTC SQLite timestamp. */
function playedAt(value) {
  if (!value) return new Date().toISOString().slice(0, 19).replace('T', ' ');
  const s = String(value).trim();
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T12:00:00Z` : s);
  if (Number.isNaN(d.getTime())) throw bad('played_at is not a date');
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

function cleanNames(list) {
  if (list == null) return null;
  if (!Array.isArray(list)) throw bad('Card lists must be arrays of names');
  const seen = new Map();
  for (const n of list) {
    const name = text(n, 141);
    if (name && !seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), name);
  }
  return seen.size ? JSON.stringify([...seen.values()].slice(0, MAX_NAMES)) : null;
}

function cleanOpponents(list, players) {
  if (list == null) return null;
  if (!Array.isArray(list)) throw bad('opponents must be an array');
  const out = list.slice(0, MAX_PLAYERS - 1).map((o) => ({
    name: text(o?.name, 60) || '',
    deck: text(o?.deck, 141) || '',
    colors: wubrg(o?.colors),
  })).filter((o) => o.name || o.deck || o.colors);
  if (players && out.length > players - 1) out.length = players - 1;
  return out.length ? JSON.stringify(out) : null;
}

function cleanTags(list) {
  if (list == null) return null;
  if (!Array.isArray(list)) throw bad('tags must be an array');
  const tags = [...new Set(list.map((t) => String(t).trim().toLowerCase()))].filter((t) => GAME_TAG_IDS.has(t));
  return tags.length ? JSON.stringify(tags) : null;
}

function gameRow(g) {
  return {
    ...g,
    source: g.source || 'manual',
    has_life_log: !!g.has_life_log,
    vs_ai: g.vs_ai == null ? null : !!g.vs_ai,
    ...(g.life_log !== undefined ? { life_log: parseJson(g.life_log, null) } : {}),
    opponents: parseJson(g.opponents, []),
    tags: parseJson(g.tags, []),
    mvp_cards: parseJson(g.mvp_cards, []),
    weak_cards: parseJson(g.weak_cards, []),
  };
}

const GAME_COLUMNS = `g.id, g.deck_id, g.version_id, g.played_at, g.format, g.result, g.players, g.seat, g.opponents,
  g.mulligans, g.turns, g.how, g.tags, g.mvp_cards, g.weak_cards, g.notes, g.created_at, g.updated_at, v.name as version_name,
  g.source, g.duration_seconds, g.match_id, g.game_number, g.vs_ai, g.ai_difficulty, g.life_log IS NOT NULL as has_life_log`;

/** One game, with its life counter timeline. */
function getGame(gameId) {
  const g = db.get(`SELECT ${GAME_COLUMNS}, g.life_log FROM deck_games g LEFT JOIN deck_versions v ON v.id = g.version_id WHERE g.id = ?`, [gameId]);
  return g ? gameRow(g) : null;
}

export function getDeckGame(deckId, userId, gameId) {
  ownedDeck(deckId, userId);
  const g = getGame(gameId);
  if (!g || g.deck_id !== Number(deckId)) throw bad('Game not found', 404);
  return g;
}

/** A life counter timeline as stored: JSON text of an object or array, or null. */
function cleanLifeLog(value) {
  if (value == null || value === '') return null;
  let parsed = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value);
    } catch {
      throw bad('life_log must be JSON');
    }
  }
  if (typeof parsed !== 'object' || parsed === null) throw bad('life_log must be a JSON object or array');
  const json = JSON.stringify(parsed);
  if (json.length > MAX_LIFE_LOG) throw bad('life_log is too long');
  return json;
}

/** An id a client made up (match id, client_ref): letters, digits, - and _. */
const clientId = (value) => {
  const s = text(value, 64);
  if (s && !/^[A-Za-z0-9_-]+$/.test(s)) throw bad('Ids may only use letters, digits, - and _');
  return s;
};

/**
 * The saved version that holds the list as it is now: the newest one that matches exactly. If
 * none does and `autoVersion` is on, save one ("Played 3 Dec 2026") so the game ties to the list.
 * `label` replaces "Played".
 */
export function currentVersionId(deckId, userId, { autoVersion = true, when = null, label = 'Played' } = {}) {
  const snap = deckSnapshot(deckId);
  const match = getDeckVersions(deckId, userId).find((v) => sameList(v, snap));
  if (match) return match.id;
  if (!autoVersion || !snap.count) return null;
  const date = (when ? new Date(`${String(when).replace(' ', 'T')}Z`) : new Date()).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  return createDeckVersion(deckId, userId, `${label} ${date}`, 'auto').id;
}

/** Fields from a request body, cleaned. Only keys present in the body are returned. */
function fieldsFrom(body, deck, existing = null) {
  const f = {};
  if (body.result !== undefined || !existing) {
    if (!RESULTS.includes(body.result)) throw bad('result must be win, loss or draw');
    f.result = body.result;
  }
  if (body.players !== undefined || !existing) f.players = int(body.players, 2, MAX_PLAYERS) ?? 2;
  const players = f.players ?? existing?.players ?? 2;
  if (body.seat !== undefined) f.seat = int(body.seat, 1, players);
  if (body.format !== undefined || !existing) f.format = text(body.format, 40) ?? (existing ? null : deck.format || null);
  if (body.played_at !== undefined || !existing) f.played_at = playedAt(body.played_at);
  if (body.opponents !== undefined) f.opponents = cleanOpponents(body.opponents, players);
  if (body.mulligans !== undefined) f.mulligans = int(body.mulligans, 0, 7);
  if (body.turns !== undefined) f.turns = int(body.turns, 1, 99);
  if (body.how !== undefined) f.how = text(body.how, 500);
  if (body.tags !== undefined) f.tags = cleanTags(body.tags);
  if (body.mvp_cards !== undefined) f.mvp_cards = cleanNames(body.mvp_cards);
  if (body.weak_cards !== undefined) f.weak_cards = cleanNames(body.weak_cards);
  if (body.notes !== undefined) f.notes = text(body.notes, 4000);
  // Life counter fields: set when the game is logged (source can't be changed afterwards)
  if (!existing) {
    if (body.source !== undefined && body.source !== null && !SOURCES.includes(body.source)) throw bad(`source must be ${SOURCES.join(' or ')}`);
    f.source = body.source || 'manual';
    if (body.life_log !== undefined) f.life_log = cleanLifeLog(body.life_log);
    if (body.client_ref !== undefined) f.client_ref = clientId(body.client_ref);
  }
  if (body.duration_seconds !== undefined) f.duration_seconds = int(body.duration_seconds, 0, 7 * 86400);
  if (body.match_id !== undefined) f.match_id = clientId(body.match_id);
  if (body.game_number !== undefined) f.game_number = int(body.game_number, 1, 99);
  return f;
}

/** The columns a digital game has and a paper one doesn't. */
function digitalFields({ source, vs_ai: vsAi = null, ai_difficulty: difficulty = null }) {
  if (!DIGITAL_SOURCES.includes(source)) throw bad('Unknown digital source');
  return { source, vs_ai: vsAi == null ? null : (vsAi ? 1 : 0), ai_difficulty: text(difficulty, 60) };
}

const countDigital = (column, id) => db.get(`SELECT COUNT(*) as n FROM deck_games g WHERE g.${column} = ? AND NOT ${PAPER}`, [id]).n;

/** What a new game starts from: the last paper game's format and pod size, or the deck's format. */
export function gameDefaults(deckId, userId) {
  const deck = ownedDeck(deckId, userId);
  const last = db.get(`SELECT format, players FROM deck_games g WHERE deck_id = ? AND ${PAPER} ORDER BY played_at DESC, id DESC LIMIT 1`, [deckId])
    || db.get(`SELECT format, players FROM deck_games g WHERE user_id = ? AND ${PAPER} AND (format = ? OR ? = '') ORDER BY played_at DESC, id DESC LIMIT 1`, [userId, deck.format || '', deck.format || '']);
  const commander = /commander|brawl|oathbreaker|edh/i.test(deck.format || '');
  return {
    format: last?.format || deck.format || null,
    players: last?.players || (commander ? 4 : 2),
  };
}

/**
 * The deck's games, newest first. Paper games only unless `digital` is on, so clients that don't
 * know about digital games never mix them into a record; `digital` in the answer counts them.
 */
export function listGames(deckId, userId, { digital = false } = {}) {
  ownedDeck(deckId, userId);
  const games = db.all(
    `SELECT ${GAME_COLUMNS} FROM deck_games g LEFT JOIN deck_versions v ON v.id = g.version_id
     WHERE g.deck_id = ?${digital ? '' : ` AND ${PAPER}`} ORDER BY g.played_at DESC, g.id DESC`,
    [deckId]
  ).map(gameRow);
  return { games, digital: countDigital('deck_id', deckId), defaults: gameDefaults(deckId, userId), versions: getDeckVersions(deckId, userId).map(({ cards: _c, sideboard: _s, ...v }) => v) };
}

/**
 * Log a game. version_id: a version id, or omitted for "the list as it is now" (auto_version,
 * on unless false, saves a version when no saved one matches). `digital` marks a game a digital
 * client reported: { source, vs_ai, ai_difficulty }. It isn't read from the body, so only the
 * route that takes those reports can set it.
 */
export function createGame(deckId, userId, body = {}, { digital = null } = {}) {
  const deck = ownedDeck(deckId, userId);
  const f = { ...fieldsFrom(body, deck), ...(digital ? digitalFields(digital) : {}) };
  // Sent before (a retry after a lost response, or the offline queue): the first copy stands
  if (f.client_ref) {
    const seen = db.get(`SELECT id FROM deck_games WHERE user_id = ? AND client_ref = ?`, [userId, f.client_ref]);
    if (seen) return getGame(seen.id);
  }
  const { n } = db.get(`SELECT COUNT(*) as n FROM deck_games WHERE deck_id = ?`, [deckId]);
  if (n >= MAX_GAMES_PER_DECK) throw bad(`A deck keeps at most ${MAX_GAMES_PER_DECK} games`);
  const game = db.transaction(() => {
    let versionId = null;
    if (body.version_id != null && body.version_id !== '' && body.version_id !== 'current') {
      versionId = db.get(`SELECT id FROM deck_versions WHERE id = ? AND deck_id = ?`, [parseInt(body.version_id, 10), deckId])?.id;
      if (!versionId) throw bad('Version not found', 404);
    } else if (body.version_id !== null) {
      versionId = currentVersionId(deckId, userId, { autoVersion: body.auto_version !== false, when: f.played_at });
    }
    const cols = ['user_id', 'deck_id', 'version_id', ...Object.keys(f)];
    const info = db.run(
      `INSERT INTO deck_games (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
      [userId, deckId, versionId, ...Object.values(f)]
    );
    return getGame(Number(info.lastInsertRowid));
  });
  const opponents = Array.isArray(game.opponents) ? game.opponents : [];
  emit(userId, 'game.logged', {
    game_id: game.id,
    deck_id: Number(deckId),
    deck_name: deck.name,
    result: game.result,
    players: game.players ?? null,
    opponent: opponents.map((o) => o.deck || o.name).filter(Boolean).join(', ') || null,
    played_at: game.played_at,
    source: game.source,
  });
  return game;
}

export function updateGame(deckId, userId, gameId, body = {}) {
  const deck = ownedDeck(deckId, userId);
  const existing = db.get(`SELECT * FROM deck_games WHERE id = ? AND deck_id = ?`, [gameId, deckId]);
  if (!existing) throw bad('Game not found', 404);
  const f = fieldsFrom(body, deck, existing);
  if (body.version_id !== undefined) {
    if (body.version_id === null || body.version_id === '') f.version_id = null;
    else {
      const v = db.get(`SELECT id FROM deck_versions WHERE id = ? AND deck_id = ?`, [parseInt(body.version_id, 10), deckId]);
      if (!v) throw bad('Version not found', 404);
      f.version_id = v.id;
    }
  }
  // A smaller pod can't keep a seat or opponents it no longer has
  if (f.players != null && body.seat === undefined && existing.seat > f.players) f.seat = null;
  if (f.players != null && body.opponents === undefined && existing.opponents) f.opponents = cleanOpponents(parseJson(existing.opponents, []), f.players);
  const keys = Object.keys(f);
  if (keys.length) {
    db.run(
      `UPDATE deck_games SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [...Object.values(f), gameId]
    );
  }
  return getGame(gameId);
}

export function deleteGame(deckId, userId, gameId) {
  ownedDeck(deckId, userId);
  const info = db.run(`DELETE FROM deck_games WHERE id = ? AND deck_id = ?`, [gameId, deckId]);
  if (!info.changes) throw bad('Game not found', 404);
  return { ok: true };
}

/** Every game across the user's decks, with the decks, for the leaderboard and playgroup views. `digital` as in listGames. */
export function allGames(userId, { digital = false } = {}) {
  const decks = db.all(
    `SELECT d.id, d.name, d.format, d.created_at, d.updated_at,
       (SELECT p.image_url FROM deck_cards dc JOIN printings p ON dc.printing_id = p.id JOIN cards c ON p.card_id = c.id
        WHERE dc.deck_id = d.id AND COALESCE(dc.board_type, 'mainboard') = 'mainboard' AND p.image_url IS NOT NULL
        ORDER BY dc.is_commander DESC, CASE WHEN c.type_line LIKE '%Creature%' THEN 0 ELSE 1 END, c.cmc DESC, c.name LIMIT 1) as image_url
     FROM decks d WHERE d.user_id = ? ORDER BY d.name COLLATE NOCASE`,
    [userId]
  );
  const games = db.all(
    `SELECT ${GAME_COLUMNS} FROM deck_games g LEFT JOIN deck_versions v ON v.id = g.version_id
     WHERE g.user_id = ?${digital ? '' : ` AND ${PAPER}`} ORDER BY g.played_at DESC, g.id DESC`,
    [userId]
  ).map(gameRow);
  return { decks, games, digital: countDigital('user_id', userId) };
}

/**
 * Type-ahead for opponents: commanders (legendary creatures and cards that say they can be your
 * commander) matching what's typed, after the decks and players you've logged before.
 */
export function opponentSuggestions(userId, query = '', kind = 'deck') {
  const q = String(query || '').trim().toLowerCase();
  const seen = new Map();
  const games = db.all(`SELECT opponents FROM deck_games g WHERE user_id = ? AND ${PAPER} AND opponents IS NOT NULL ORDER BY played_at DESC LIMIT 2000`, [userId]);
  for (const g of games) {
    for (const o of parseJson(g.opponents, [])) {
      const value = kind === 'name' ? o.name : o.deck;
      if (!value || (q && !value.toLowerCase().includes(q))) continue;
      const key = value.toLowerCase();
      const prev = seen.get(key);
      if (prev) prev.count++;
      // A player comes with the deck they played most recently, so the counter can seat them with it
      else if (kind === 'name') seen.set(key, { value, colors: o.colors || '', deck: o.deck || '', count: 1, logged: true });
      else seen.set(key, { value, colors: o.colors || '', count: 1, logged: true });
    }
  }
  const out = [...seen.values()].sort((a, b) => b.count - a.count).slice(0, 8);
  if (kind === 'deck' && q.length >= 2) {
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const rows = db.all(
      `SELECT name, color_identity FROM cards
       WHERE name LIKE ? ESCAPE '\\'
         AND ((type_line LIKE '%Legendary%' AND (type_line LIKE '%Creature%' OR type_line LIKE '%Planeswalker%')) OR oracle_text LIKE '%can be your commander%')
       ORDER BY CASE WHEN lower(name) LIKE ? ESCAPE '\\' THEN 0 ELSE 1 END, edhrec_rank IS NULL, edhrec_rank
       LIMIT 12`,
      [like, `${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`]
    );
    for (const r of rows) {
      // A deck met before under a commander's name takes the card's colors if it has none
      const met = out.find((o) => o.value.toLowerCase() === r.name.toLowerCase());
      if (met) {
        if (!met.colors) met.colors = wubrg(r.color_identity);
        continue;
      }
      if (out.length >= 12) break;
      out.push({ value: r.name, colors: wubrg(r.color_identity), count: 0, logged: false });
    }
  }
  return { suggestions: out };
}

// ---- Backups ----

export function gamesForBackup(deckIds) {
  if (!deckIds.length) return { deck_games: [] };
  return { deck_games: db.all(`SELECT * FROM deck_games WHERE deck_id IN (${deckIds.map(() => '?').join(',')}) ORDER BY id`, deckIds) };
}

/**
 * Restore games for decks that came back from a backup, with deck and version ids remapped.
 * Decks that already have games of their own (restored over themselves) keep them, as with
 * cube events. A game whose version didn't come back keeps its result without a version.
 */
export function restoreGames(data, deckIdMap, versionIdMap = new Map(), errors = []) {
  const games = Array.isArray(data?.deck_games) ? data.deck_games : [];
  if (!games.length) return 0;
  const hasGames = db.prepare('SELECT 1 FROM deck_games WHERE deck_id = ? LIMIT 1');
  const skip = new Set([...deckIdMap.keys()].filter((id) => hasGames.get(deckIdMap.get(id))));
  const owner = db.prepare('SELECT user_id FROM decks WHERE id = ?');
  const insert = db.prepare(
    `INSERT INTO deck_games (user_id, deck_id, version_id, played_at, format, result, players, seat, opponents, mulligans, turns, how, tags, mvp_cards, weak_cards, notes,
       source, duration_seconds, life_log, match_id, game_number, client_ref, vs_ai, ai_difficulty, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP), COALESCE(?, CURRENT_TIMESTAMP))`
  );
  const refTaken = db.prepare('SELECT 1 FROM deck_games WHERE user_id = ? AND client_ref = ?');
  const safeId = (v) => {
    try {
      return clientId(v);
    } catch {
      return null;
    }
  };
  const asJson = (v, clean) => {
    try {
      return clean(typeof v === 'string' ? JSON.parse(v) : v);
    } catch {
      return null;
    }
  };
  let restored = 0;
  for (const g of games) {
    if (!deckIdMap.has(g.deck_id) || skip.has(g.deck_id)) continue;
    try {
      if (!RESULTS.includes(g.result)) throw new Error(`bad result ${g.result}`);
      const deckId = deckIdMap.get(g.deck_id);
      const players = int(g.players, 2, MAX_PLAYERS) ?? 2;
      const userId = owner.get(deckId).user_id;
      // The same game already here (a deck restored as a copy): keep its result, drop the ref
      let ref = safeId(g.client_ref);
      if (ref && refTaken.get(userId, ref)) ref = null;
      let lifeLog = null;
      try {
        lifeLog = cleanLifeLog(g.life_log);
      } catch {
        lifeLog = null;
      }
      insert.run(
        userId, deckId, g.version_id != null ? versionIdMap.get(g.version_id) ?? null : null,
        playedAt(g.played_at), text(g.format, 40), g.result, players, int(g.seat, 1, players),
        asJson(g.opponents, (v) => cleanOpponents(v, players)), int(g.mulligans, 0, 7), int(g.turns, 1, 99), text(g.how, 500),
        asJson(g.tags, cleanTags), asJson(g.mvp_cards, cleanNames), asJson(g.weak_cards, cleanNames), text(g.notes, 4000),
        [...SOURCES, ...DIGITAL_SOURCES].includes(g.source) ? g.source : 'manual', int(g.duration_seconds, 0, 7 * 86400), lifeLog, safeId(g.match_id), int(g.game_number, 1, 99), ref,
        g.vs_ai == null ? null : (g.vs_ai ? 1 : 0), text(g.ai_difficulty, 60),
        g.created_at ?? null, g.updated_at ?? null
      );
      restored++;
    } catch (err) {
      errors.push(`Game: ${err.message}`);
    }
  }
  return restored;
}
