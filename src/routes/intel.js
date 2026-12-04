/**
 * Deck intelligence: combos, upgrade candidates, building decks from your collection, and the
 * feature switch for all of it. Mounted at /api/intel.
 */
import express from 'express';
import { authenticate } from '../middleware/auth.js';
import {
  getComboStatus,
  getDeckCombos,
  getCollectionCombos,
  getDeckUpgrades,
  analyzeList,
  createFromList,
  getBuildable,
  refreshBuildable,
  getFeatures,
  setFeature,
} from '../services/deckIntelService.js';
import { syncCombos, setupComboSchedule } from '../services/spellbookService.js';

const router = express.Router();

// Weekly combo refresh; registered here so the feature stays in one place
setupComboSchedule();

const flag = (value, fallback = true) => (value == null || value === '' ? fallback : !['0', 'false', 'no', 'off'].includes(String(value).toLowerCase()));

/** Wrap a handler that returns (or resolves to) the JSON body. */
const handle = (fn) => async (req, res, next) => {
  try {
    res.json(await fn(req));
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ error: error.message });
    next(error);
  }
};

router.get('/features', authenticate, handle((req) => ({ features: getFeatures(req.user.id) })));
router.put('/features/:feature', authenticate, handle((req) => ({ features: setFeature(req.user.id, req.params.feature, !!req.body?.enabled) })));

/** Combo data status, and a download: anyone can ask (at most once a day), admins any time. */
router.get('/combos/status', authenticate, handle((req) => getComboStatus()));
router.post('/combos/sync', authenticate, handle(async (req) => {
  syncCombos({ force: !!req.user.is_admin });
  return getComboStatus();
}));

router.get('/combos/collection', authenticate, handle((req) => getCollectionCombos(req.user.id, { includeDecks: flag(req.query.decks, false) })));

router.get('/decks/:id/combos', authenticate, handle((req) => getDeckCombos(parseInt(req.params.id), req.user.id, {
  identity: flag(req.query.identity),
  legal: flag(req.query.legal),
})));

router.get('/decks/:id/upgrades', authenticate, handle((req) => getDeckUpgrades(parseInt(req.params.id), req.user.id)));

/** POST { text } | { commander } | { shareToken }: the list against your collection. */
router.post('/build/analyze', authenticate, handle((req) => analyzeList(req.user.id, req.body || {})));
/** POST { name, format, entries, missing: 'shop' | 'proxy' }: create the deck. */
router.post('/build/create', authenticate, handle((req) => createFromList(req.user.id, req.body || {})));

router.get('/buildable', authenticate, handle((req) => getBuildable(req.user.id)));
router.post('/buildable/refresh', authenticate, handle((req) => refreshBuildable(req.user.id, { limit: req.body?.limit })));

export default router;
