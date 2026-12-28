/**
 * Deck history (compare and restore versions) and play logs. Mounted at /api, so the per-deck
 * routes sit beside the deck routes under /api/decks/:id.
 *
 * POST /api/decks/:id/games body (everything but result is optional):
 *   result            'win' | 'loss' | 'draw'
 *   players           int 2–10, people at the table
 *   seat              int, 1-based turn order
 *   opponents         [{ name, deck, colors }]  colors as WUBRG letters
 *   format, played_at (ISO or YYYY-MM-DD), mulligans (0–7), turns (1–99), how (text), tags ([GAME_TAGS id]),
 *   mvp_cards, weak_cards ([card name]), notes, version_id (id | null; omitted = the list as it is now)
 * Life counter fields (migration 041; web /table and the Android app send them, older clients don't):
 *   source            'manual' (default) | 'counter'
 *   duration_seconds  int, start of the game to the end
 *   life_log          JSON object: the counter's timeline, shape in shared/lifeCounter.js (lifeLog)
 *   match_id          string [A-Za-z0-9_-]{1,64}: games of one best-of-three share it
 *   game_number       int 1–99 within the match
 *   client_ref        string [A-Za-z0-9_-]{1,64}: the counter's id for the game. Sending the same
 *                     client_ref again returns the game already logged instead of a second copy.
 * Games Phase reports (routes/phase.js) have source 'phase', vs_ai (true, false, null = unknown) and
 * ai_difficulty. They are left out of every list unless it is asked for with ?games=all.
 * Games come back with source, duration_seconds, match_id, game_number and has_life_log; the
 * timeline itself only from GET /api/decks/:id/games/:gameId.
 */
import express from 'express';
import { authenticate } from '../middleware/auth.js';
import { renameDeckVersion } from '../services/deckService.js';
import { compareDeckLists, restoreDeckVersion } from '../services/deckHistoryService.js';
import { listGames, getDeckGame, createGame, updateGame, deleteGame, allGames, opponentSuggestions } from '../services/playLogService.js';

const router = express.Router();

const handle = (fn, status = 200) => (req, res, next) => {
  try {
    const deckId = parseInt(req.params.id, 10);
    res.status(status).json(fn(req, { deckId, userId: req.user.id }) ?? { ok: true });
  } catch (error) {
    next(error);
  }
};

/** GET /api/decks/:id/versions/compare?from=<version id|now>&to=<version id|now> */
router.get('/decks/:id/versions/compare', authenticate, handle((req, { deckId, userId }) => compareDeckLists(deckId, userId, req.query.from, req.query.to || 'now')));
/** PUT /api/decks/:id/versions/:versionId  { name } */
router.put('/decks/:id/versions/:versionId', authenticate, handle((req, { deckId, userId }) => ({ version: renameDeckVersion(deckId, userId, parseInt(req.params.versionId, 10), req.body?.name) })));
/** POST /api/decks/:id/versions/:versionId/restore  saves the list first, then makes the deck match the version */
router.post('/decks/:id/versions/:versionId/restore', authenticate, handle((req, { deckId, userId }) => restoreDeckVersion(deckId, userId, parseInt(req.params.versionId, 10))));

/** GET /api/decks/:id/games[?games=all]  paper games (all: digital ones too) newest first, the defaults for a new one, and the deck's versions */
router.get('/decks/:id/games', authenticate, handle((req, { deckId, userId }) => listGames(deckId, userId, { digital: req.query.games === 'all' })));
/** POST /api/decks/:id/games  { result, players, seat, opponents, ..., version_id?, auto_version? } */
router.post('/decks/:id/games', authenticate, handle((req, { deckId, userId }) => ({ game: createGame(deckId, userId, req.body || {}) }), 201));
/** GET /api/decks/:id/games/:gameId  one game, with its life counter timeline (life_log) */
router.get('/decks/:id/games/:gameId', authenticate, handle((req, { deckId, userId }) => ({ game: getDeckGame(deckId, userId, parseInt(req.params.gameId, 10)) })));
router.put('/decks/:id/games/:gameId', authenticate, handle((req, { deckId, userId }) => ({ game: updateGame(deckId, userId, parseInt(req.params.gameId, 10), req.body || {}) })));
router.delete('/decks/:id/games/:gameId', authenticate, handle((req, { deckId, userId }) => deleteGame(deckId, userId, parseInt(req.params.gameId, 10))));

/** GET /api/play/games[?games=all]  every paper game (all: digital ones too) and deck, for the leaderboard and playgroup */
router.get('/play/games', authenticate, handle((req, { userId }) => allGames(userId, { digital: req.query.games === 'all' })));
/** GET /api/play/suggest?q=&kind=deck|name  opponent type-ahead */
router.get('/play/suggest', authenticate, handle((req, { userId }) => opponentSuggestions(userId, req.query.q, req.query.kind === 'name' ? 'name' : 'deck')));

export default router;
