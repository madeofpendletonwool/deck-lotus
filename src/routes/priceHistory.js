import express from 'express';
import { authenticate } from '../middleware/auth.js';
import { requireAdmin } from '../middleware/adminAuth.js';
import {
  getCardHistory, getCollectionValue, getDecksValue, getDeckTrend, getBuySignals, getMarketMovers,
  getHistoryStatus, startCapture,
} from '../services/priceHistoryService.js';

const router = express.Router();
const int = (value, fallback, min, max) => {
  const n = parseInt(value, 10);
  return Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

/** GET /api/price-history/card/:cardId: every printing's series, cheapest-copy line, reprint risk */
router.get('/card/:cardId', authenticate, (req, res, next) => {
  try {
    const history = getCardHistory(int(req.params.cardId, 0, 0, Number.MAX_SAFE_INTEGER));
    if (!history) return res.status(404).json({ error: 'Card not found' });
    res.json(history);
  } catch (error) {
    next(error);
  }
});

/** GET /api/price-history/collection?days=365: the value page for the signed-in user */
router.get('/collection', authenticate, (req, res, next) => {
  try {
    res.json(getCollectionValue(req.user.id, int(req.query.days, 365, 7, 3650)));
  } catch (error) {
    next(error);
  }
});

/** GET /api/price-history/decks?days=365: each deck's and cube's value over time */
router.get('/decks', authenticate, (req, res, next) => {
  try {
    res.json(getDecksValue(req.user.id, int(req.query.days, 365, 7, 3650)));
  } catch (error) {
    next(error);
  }
});

/** GET /api/price-history/deck/:deckId/trend: 90 days of this list at past prices */
router.get('/deck/:deckId/trend', authenticate, (req, res, next) => {
  try {
    const trend = getDeckTrend(req.user.id, int(req.params.deckId, 0, 0, Number.MAX_SAFE_INTEGER));
    if (!trend) return res.status(404).json({ error: 'Deck not found' });
    res.json(trend);
  } catch (error) {
    next(error);
  }
});

/** POST /api/price-history/signals { cardIds }: buy signals for a shopping list */
router.post('/signals', authenticate, (req, res, next) => {
  try {
    const ids = (Array.isArray(req.body.cardIds) ? req.body.cardIds : []).map(Number).filter(Number.isInteger).slice(0, 5000);
    res.json({ signals: getBuySignals(ids) });
  } catch (error) {
    next(error);
  }
});

/** GET /api/price-history/movers?window=7&by=cents|pct&format=commander&mine=1 */
router.get('/movers', authenticate, (req, res, next) => {
  try {
    res.json(getMarketMovers({
      window: int(req.query.window, 7, 1, 90),
      by: req.query.by === 'pct' ? 'pct' : 'cents',
      format: /^[a-z]+$/.test(req.query.format || '') ? req.query.format : null,
      mine: req.query.mine === '1',
      userId: req.user.id,
      limit: int(req.query.limit, 25, 1, 100),
    }));
  } catch (error) {
    next(error);
  }
});

/** GET /api/price-history/admin/status: coverage, size, settings, capture jobs */
router.get('/admin/status', authenticate, requireAdmin, (req, res, next) => {
  try {
    res.json(getHistoryStatus());
  } catch (error) {
    next(error);
  }
});

/** POST /api/price-history/admin/capture { mode: 'backfill'|'today' } */
router.post('/admin/capture', authenticate, requireAdmin, (req, res, next) => {
  try {
    res.status(202).json(startCapture(req.body.mode === 'today' ? 'today' : 'backfill'));
  } catch (error) {
    if (/already running|refreshing/.test(error.message)) return res.status(409).json({ error: error.message });
    next(error);
  }
});

export default router;
