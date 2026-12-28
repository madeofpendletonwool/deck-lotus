import { phaseConfig } from '../utils/phaseConfig.js';

/** 404 when Phase isn't configured, so its routes look like they don't exist. */
export function requirePhase(req, res, next) {
  if (!phaseConfig().enabled) return res.status(404).json({ error: 'Not found' });
  next();
}

/** 404 unless the simulation runner is configured too. */
export function requirePhaseSim(req, res, next) {
  if (!phaseConfig().simUrl) return res.status(404).json({ error: 'Not found' });
  next();
}
