/**
 * Phase integration. Mounted at /api/phase. Everything but /status answers 404 when PHASE_URL
 * isn't set (src/utils/phaseConfig.js).
 *
 *   GET /status   { enabled: false } or { enabled: true, url, features: { simulations } }
 */
import express from 'express';
import { authenticate } from '../middleware/auth.js';
import { requirePhase } from '../middleware/requirePhase.js';
import { publicPhaseStatus } from '../utils/phaseConfig.js';

const router = express.Router();

router.get('/status', authenticate, (req, res) => res.json(publicPhaseStatus()));

router.use(requirePhase);

export default router;
