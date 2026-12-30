/**
 * /api/copies: copy details (condition, language, purchase price), storage locations, pull lists
 * and cost basis. Every feature here is optional per user (see GET/PUT /settings); the rest of the
 * app works the same with them off.
 */
import express from 'express';
import { authenticate } from '../middleware/auth.js';
import {
  getCopySettings, setCopySettings, locationsWithStats, createLocation, updateLocation, deleteLocation, reorderLocations,
  getCardStacks, updateStack, mergeStacks, moveToLocation, getPullList, getPutAwayList, getCostReport, getBulkWorthSorting,
} from '../services/copiesService.js';
import { getLegacyAmounts, setLegacyCurrency } from '../services/exchangeRateService.js';

const router = express.Router();

const handle = (fn) => (req, res, next) => {
  try {
    res.json(fn(req, req.user.id));
  } catch (error) {
    next(error);
  }
};

router.get('/settings', authenticate, handle((req, userId) => getCopySettings(userId)));
router.put('/settings', authenticate, handle((req, userId) => setCopySettings(userId, req.body || {})));

// Amounts from before their currency was recorded, and what the user says they are
router.get('/legacy-currency', authenticate, handle((req, userId) => getLegacyAmounts(userId)));
router.put('/legacy-currency', authenticate, handle((req, userId) => setLegacyCurrency(userId, req.body?.currency)));

router.get('/locations', authenticate, handle((req, userId) => locationsWithStats(userId)));
router.post('/locations', authenticate, handle((req, userId) => createLocation(userId, req.body || {})));
router.put('/locations/order', authenticate, handle((req, userId) => reorderLocations(userId, req.body?.ids)));
router.put('/locations/:id', authenticate, handle((req, userId) => updateLocation(userId, Number(req.params.id), req.body || {})));
router.delete('/locations/:id', authenticate, handle((req, userId) => deleteLocation(userId, Number(req.params.id), req.query.moveTo ?? null)));

router.get('/cards/:cardId/stacks', authenticate, handle((req, userId) => getCardStacks(userId, Number(req.params.cardId))));
router.patch('/stacks/:id', authenticate, handle((req, userId) => updateStack(userId, Number(req.params.id), req.body || {})));
router.post('/stacks/merge', authenticate, handle((req, userId) => mergeStacks(userId, req.body?.ids)));
router.post('/move', authenticate, handle((req, userId) => moveToLocation(userId, req.body || {})));

router.get('/decks/:deckId/pull-list', authenticate, handle((req, userId) => getPullList(userId, Number(req.params.deckId))));
router.get('/decks/:deckId/put-away', authenticate, handle((req, userId) => getPutAwayList(userId, Number(req.params.deckId))));

router.get('/report', authenticate, handle((req, userId) => getCostReport(userId)));
router.get('/bulk-sorting', authenticate, handle((req, userId) => getBulkWorthSorting(userId, req.query.min ?? null)));

export default router;
