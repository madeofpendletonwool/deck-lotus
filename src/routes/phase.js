/**
 * Phase integration. Mounted at /api/phase. Everything but /status answers 404 when PHASE_URL
 * isn't set (src/utils/phaseConfig.js).
 *
 *   GET /status   { enabled: false } or { enabled: true, url, features: { simulations } }
 *
 *   GET /feed                  { feed: null } or { feed: { path, created_at, last_read_at, decks, empty_decks, formats } }
 *   POST /feed                 make the private feed URL (or return the one there is)
 *   POST /feed/regenerate      replace it; the old URL stops working
 *   DELETE /feed               turn it off
 *
 *   GET /coverage              { status } about Phase's card support data
 *   POST /coverage/refresh     look for newer data now: { status }
 *   GET /coverage/decks        { status, decks: { [id]: { total, unsupported } } }, counting different cards
 *   GET /coverage/decks/:id    { status, check: { total, supported, cards: [{ name, unknown, gaps }] } | null }
 *
 * No sign-in, the token is the credential:
 *   GET /feed/:token[?format=commander]   a Phase Feed of the user's decks; 409 when there are none
 *   GET /feed/:token/decks/:id            one of them as a Phase FeedDeck
 */
import express from 'express';
import { authenticate } from '../middleware/auth.js';
import { requirePhase } from '../middleware/requirePhase.js';
import {
  getFeed, createFeed, regenerateFeed, revokeFeed, readFeed, readFeedDeck,
} from '../services/phaseFeedService.js';
import { coverageStatus, refreshCoverage, coverageForDecks, coverageForDeck } from '../services/phaseCoverageService.js';
import { publicPhaseStatus } from '../utils/phaseConfig.js';

const router = express.Router();

router.get('/status', authenticate, (req, res) => res.json(publicPhaseStatus()));

router.use(requirePhase);

const handle = (fn) => async (req, res, next) => {
  try {
    res.json(await fn(req, res));
  } catch (error) {
    if (error.statusCode) {
      // Phase shows a failed feed's status text and nothing else, so put the reason there
      if (error.statusCode !== 404) res.statusMessage = error.message.replace(/[^\x20-\x7e]/g, '');
      return res.status(error.statusCode).json({ error: error.message });
    }
    next(error);
  }
};

/** Private, and always read again: a refresh in Phase must see the latest edits. */
const noStore = (req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
};

router.get('/feed', authenticate, noStore, handle((req) => getFeed(req.user.id)));
router.post('/feed', authenticate, handle((req) => createFeed(req.user.id)));
router.post('/feed/regenerate', authenticate, handle((req) => regenerateFeed(req.user.id)));
router.delete('/feed', authenticate, handle((req) => revokeFeed(req.user.id)));

router.get('/coverage', authenticate, handle(() => ({ status: coverageStatus() })));
router.post('/coverage/refresh', authenticate, handle(async () => ({ status: await refreshCoverage() })));
router.get('/coverage/decks', authenticate, handle((req) => coverageForDecks(req.user.id)));
router.get('/coverage/decks/:id', authenticate, handle((req) => coverageForDeck(req.params.id, req.user.id)));

router.get('/feed/:token', noStore, handle((req) => readFeed(req.params.token, { format: req.query.format })));
router.get('/feed/:token/decks/:id', noStore, handle((req) => readFeedDeck(req.params.token, req.params.id)));

export default router;
