/**
 * Deck history (compare and restore versions) and play logs. Mounted at /api, so the per-deck
 * routes sit beside the deck routes under /api/decks/:id.
 */
import express from 'express';
import { authenticate } from '../middleware/auth.js';
import { renameDeckVersion } from '../services/deckService.js';
import { compareDeckLists, restoreDeckVersion } from '../services/deckHistoryService.js';
import { listGames, createGame, updateGame, deleteGame, allGames, opponentSuggestions } from '../services/playLogService.js';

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

/** GET /api/decks/:id/games  games newest first, the defaults for a new one, and the deck's versions */
router.get('/decks/:id/games', authenticate, handle((req, { deckId, userId }) => listGames(deckId, userId)));
/** POST /api/decks/:id/games  { result, players, seat, opponents, ..., version_id?, auto_version? } */
router.post('/decks/:id/games', authenticate, handle((req, { deckId, userId }) => ({ game: createGame(deckId, userId, req.body || {}) }), 201));
router.put('/decks/:id/games/:gameId', authenticate, handle((req, { deckId, userId }) => ({ game: updateGame(deckId, userId, parseInt(req.params.gameId, 10), req.body || {}) })));
router.delete('/decks/:id/games/:gameId', authenticate, handle((req, { deckId, userId }) => deleteGame(deckId, userId, parseInt(req.params.gameId, 10))));

/** GET /api/play/games  every game and deck, for the leaderboard and playgroup */
router.get('/play/games', authenticate, handle((req, { userId }) => allGames(userId)));
/** GET /api/play/suggest?q=&kind=deck|name  opponent type-ahead */
router.get('/play/suggest', authenticate, handle((req, { userId }) => opponentSuggestions(userId, req.query.q, req.query.kind === 'name' ? 'name' : 'deck')));

export default router;
