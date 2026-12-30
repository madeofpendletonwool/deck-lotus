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
 *
 * Play in Phase (src/services/phasePlayService.js):
 *   POST /decks/:id/play       { path, decklist }: an address for the deck, good for an hour
 *   GET /play/settings         { auto_log, last_result_at }
 *   PUT /play/settings         { auto_log }
 *   POST /play/reset           a new results token; decks opened earlier can't report games any more
 *
 * No sign-in, the link or token is the credential:
 *   GET /play/:link                                the deck, with its resultsUrl when auto-logging is on
 *   POST /results/:token/:deckId[?version=<id>]    log a finished game on that deck, once per game id
 *
 * Simulations, which also need PHASE_SIM_URL (404 otherwise):
 *   GET    /sims?deckId=          a deck's runs, newest first, with their statistics
 *   GET    /sims/options?deckId=  versions, opponents and limits for a new run
 *   POST   /sims                  start one (see createSim in services/simService.js)
 *   GET    /sims/:id              one run; poll it for progress
 *   POST   /sims/:id/cancel       stop it and keep the games played so far
 *   DELETE /sims/:id
 */
import express from 'express';
import { authenticate } from '../middleware/auth.js';
import { requirePhase, requirePhaseSim } from '../middleware/requirePhase.js';
import {
  getFeed, createFeed, regenerateFeed, revokeFeed, readFeed, readFeedDeck,
} from '../services/phaseFeedService.js';
import {
  createPlayLink, getPlaySettings, setPlaySettings, resetPlayToken, readLinkedDeck, phaseResultUser, logPhaseResult,
} from '../services/phasePlayService.js';
import { clientKey } from '../utils/clientKey.js';
import { slidingLimit } from '../utils/slidingLimit.js';
import { coverageStatus, refreshCoverage, coverageForDecks, coverageForDeck } from '../services/phaseCoverageService.js';
import { publicPhaseStatus } from '../utils/phaseConfig.js';
import { cancelSim, createSim, deleteSim, getSim, listSims, simOptions } from '../services/simService.js';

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

router.post('/decks/:id/play', authenticate, handle((req) => createPlayLink(Number(req.params.id), req.user.id)));
router.get('/play/settings', authenticate, noStore, handle((req) => getPlaySettings(req.user.id)));
router.put('/play/settings', authenticate, handle((req) => setPlaySettings(req.user.id, req.body)));
router.post('/play/reset', authenticate, handle((req) => resetPlayToken(req.user.id)));

router.get('/play/:link', noStore, handle((req) => readLinkedDeck(req.params.link)));

// Games take minutes, so 60 in ten minutes is a backlog arriving at once, not play. Phase keeps what
// it couldn't send and tries again later.
const resultLimit = slidingLimit({ max: 60, windowMs: 10 * 60 * 1000 });
const badTokenLimit = slidingLimit({ max: 60, windowMs: 60 * 1000 });
const tooMany = () => Object.assign(new Error('Too many results at once, try again later'), { statusCode: 429 });

router.post('/results/:token/:deckId', noStore, handle((req) => {
  let userId;
  try {
    userId = phaseResultUser(req.params.token, req.params.deckId);
  } catch (error) {
    if (!badTokenLimit(clientKey(req))) throw tooMany();
    throw error;
  }
  if (!resultLimit(userId)) throw tooMany();
  return logPhaseResult(userId, Number(req.params.deckId), req.body, Number(req.query.version) || null);
}));

const simHandle = (fn, status = 200) => async (req, res, next) => {
  try {
    res.status(status).json((await fn(req, req.user.id)) ?? { ok: true });
  } catch (error) {
    next(error);
  }
};
const simUser = [requirePhaseSim, authenticate];
const deckId = (req) => parseInt(req.query.deckId, 10);
const id = (req) => parseInt(req.params.id, 10);

router.get('/sims', simUser, simHandle((req, userId) => ({ sims: listSims(deckId(req), userId) })));
router.get('/sims/options', simUser, simHandle((req, userId) => simOptions(deckId(req), userId)));
router.post('/sims', simUser, simHandle(async (req, userId) => ({ sim: await createSim(userId, req.body || {}) }), 201));
router.get('/sims/:id', simUser, simHandle((req, userId) => ({ sim: getSim(id(req), userId) })));
router.post('/sims/:id/cancel', simUser, simHandle((req, userId) => ({ sim: cancelSim(id(req), userId) })));
router.delete('/sims/:id', simUser, simHandle((req, userId) => deleteSim(id(req), userId)));

export default router;
