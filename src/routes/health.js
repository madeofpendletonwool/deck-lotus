/**
 * Deck health: scores, card evaluations, role searches and related cards. Mounted at /api/health.
 *
 *   GET /decks                         cached scores for every deck: { scores: { [deckId]: {...} }, pending }
 *   GET /decks/:id[?refresh=1]         the full report (shared/deckHealth.js analyzeDeck) + { cached, computed_at }
 *   GET /decks/:id/find?role=ramp      cards for a role: legal, in the deck's colors, ranked by EDHREC
 *        [&owned=all|owned|free][&limit=40][&maxMv=3]
 *   GET /decks/:id/cards/:cardId/related   EDHREC similar cards and cards played with it
 *   GET /decks/:id/mana-packages       land packages per budget tier (shared/manaPackages.js)
 *        [?landCount=current|karsten][&preferOwned=1][&swapUtility=1][&limits={"budget":{"perLand":5,"total":80}}]
 *   POST /decks/:id/mana-packages/apply   { tier, signature, landCount, preferOwned, swapUtility, limits }
 *        saves a deck version, then swaps the lands: { changed, added, removed, version, package, missing }
 */
import express from 'express';
import { authenticate } from '../middleware/auth.js';
import { getDeckHealth, getHealthSummaries, findRoleCards, getRelatedCards } from '../services/deckHealthService.js';
import { getManaPackages, applyManaPackage } from '../services/manaPackageService.js';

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

router.get('/decks/:id/mana-packages', authenticate, handle((req) => getManaPackages(parseInt(req.params.id), req.user.id, req.query)));

router.post('/decks/:id/mana-packages/apply', authenticate, handle((req) => applyManaPackage(parseInt(req.params.id), req.user.id, req.body || {})));

export default router;
