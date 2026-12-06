/**
 * Deck health: scores, card evaluations, role searches and related cards. Mounted at /api/health.
 *
 *   GET /decks                         cached scores for every deck: { scores: { [deckId]: {...} }, pending }
 *   GET /decks/:id[?refresh=1]         the full report (shared/deckHealth.js analyzeDeck) + { cached, computed_at }
 *   GET /decks/:id/find?role=ramp      cards for a role: legal, in the deck's colors, ranked by EDHREC
 *        [&owned=all|owned|free][&limit=40][&maxMv=3]
 *   GET /decks/:id/cards/:cardId/related   EDHREC similar cards and cards played with it
 */
import express from 'express';
import { authenticate } from '../middleware/auth.js';
import { getDeckHealth, getHealthSummaries, findRoleCards, getRelatedCards } from '../services/deckHealthService.js';

const router = express.Router();

const handle = (fn) => async (req, res, next) => {
  try {
    res.json(await fn(req));
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ error: error.message });
    next(error);
  }
};

const truthy = (v) => ['1', 'true', 'yes', 'on'].includes(String(v || '').toLowerCase());

router.get('/decks', authenticate, handle((req) => getHealthSummaries(req.user.id)));

router.get('/decks/:id', authenticate, handle((req) => getDeckHealth(parseInt(req.params.id), req.user.id, { refresh: truthy(req.query.refresh) })));

router.get('/decks/:id/find', authenticate, handle((req) => findRoleCards(parseInt(req.params.id), req.user.id, String(req.query.role || ''), {
  limit: req.query.limit,
  owned: ['owned', 'free'].includes(req.query.owned) ? req.query.owned : 'all',
  maxMv: req.query.maxMv != null && req.query.maxMv !== '' ? Number(req.query.maxMv) : null,
})));

router.get('/decks/:id/cards/:cardId/related', authenticate, handle((req) => getRelatedCards(parseInt(req.params.id), req.user.id, parseInt(req.params.cardId))));

export default router;
