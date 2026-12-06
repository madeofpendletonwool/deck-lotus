/**
 * Commander brackets: a deck's estimate with its reasons, picking one by hand, and the card tags
 * behind the estimate. Mounted at /api/brackets. Deck JSON also carries a compact `bracket`
 * (see attachBrackets in bracketService.js).
 */
import express from 'express';
import { authenticate } from '../middleware/auth.js';
import { getDeckBracket, setDeckBracket, getTagStatus, syncBracketTags, setupBracketSchedule } from '../services/bracketService.js';
import { getFeatures, setFeature } from '../services/deckIntelService.js';

const router = express.Router();

// Weekly card tag refresh; registered here so the feature stays in one place
setupBracketSchedule();

const handle = (fn) => async (req, res, next) => {
  try {
    res.json(await fn(req));
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ error: error.message });
    next(error);
  }
};

const truthy = (v) => ['1', 'true', 'yes', 'on'].includes(String(v ?? '').toLowerCase());

/** GET /decks/:id[?refresh=1]: the estimate, every reason, what would move it, and the pick. */
router.get('/decks/:id', authenticate, handle((req) => getDeckBracket(parseInt(req.params.id), req.user.id, { refresh: truthy(req.query.refresh) })));

/** PUT /decks/:id { bracket: 1-5 | null }: pick a bracket by hand, or null to follow the estimate. */
router.put('/decks/:id', authenticate, handle((req) => ({ bracket: setDeckBracket(parseInt(req.params.id), req.user.id, req.body?.bracket ?? null) })));

/** Whether Commander Spellbook is asked for a second opinion (sends card names only). */
router.put('/settings', authenticate, handle((req) => {
  const features = setFeature(req.user.id, 'bracket_spellbook', !!req.body?.spellbook);
  return { spellbook: features.bracket_spellbook };
}));
router.get('/settings', authenticate, handle((req) => ({ spellbook: getFeatures(req.user.id).bracket_spellbook })));

/** Card tag status, and a refresh: admins any time, anyone else at most weekly. */
router.get('/tags', authenticate, handle(() => getTagStatus()));
router.post('/tags/sync', authenticate, handle(async (req) => {
  syncBracketTags({ force: !!req.user.is_admin });
  return getTagStatus();
}));

export default router;
