/**
 * Phase integration. Mounted at /api/phase. Everything but /status answers 404 when PHASE_URL
 * isn't set (src/utils/phaseConfig.js).
 *
 *   GET /status   { enabled: false } or { enabled: true, url, features: { simulations } }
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
import { publicPhaseStatus } from '../utils/phaseConfig.js';
import { cancelSim, createSim, deleteSim, getSim, listSims, simOptions } from '../services/simService.js';

const router = express.Router();

router.get('/status', authenticate, (req, res) => res.json(publicPhaseStatus()));

router.use(requirePhase);

const handle = (fn, status = 200) => async (req, res, next) => {
  try {
    res.status(status).json((await fn(req, req.user.id)) ?? { ok: true });
  } catch (error) {
    next(error);
  }
};
const simUser = [requirePhaseSim, authenticate];
const deckId = (req) => parseInt(req.query.deckId, 10);
const id = (req) => parseInt(req.params.id, 10);

router.get('/sims', simUser, handle((req, userId) => ({ sims: listSims(deckId(req), userId) })));
router.get('/sims/options', simUser, handle((req, userId) => simOptions(deckId(req), userId)));
router.post('/sims', simUser, handle(async (req, userId) => ({ sim: await createSim(userId, req.body || {}) }), 201));
router.get('/sims/:id', simUser, handle((req, userId) => ({ sim: getSim(id(req), userId) })));
router.post('/sims/:id/cancel', simUser, handle((req, userId) => ({ sim: cancelSim(id(req), userId) })));
router.delete('/sims/:id', simUser, handle((req, userId) => deleteSim(id(req), userId)));

export default router;
