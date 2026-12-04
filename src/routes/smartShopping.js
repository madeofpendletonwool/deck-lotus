import express from 'express';
import { authenticate } from '../middleware/auth.js';
import { requireAdmin } from '../middleware/adminAuth.js';
import { getVendorSettings, saveVendorSettings, getOffers } from '../services/cartSplitService.js';
import {
  getNewCards,
  getSummary,
  getWatchSettings,
  saveWatchSettings,
  markViewed,
  dismissCard,
  muteDeck,
  addToDeck,
  runWatch,
} from '../services/newCardService.js';

/**
 * Smart shopping: the multi-vendor cart split (/api/cart-split) and the new-card watch
 * (/api/new-cards). Both routers live here so server.js gains one import.
 */
export const cartSplitRouter = express.Router();
export const newCardsRouter = express.Router();

const wrap = (fn) => async (req, res, next) => {
  try {
    res.json(await fn(req, res));
  } catch (error) {
    next(error);
  }
};

// ---- Cart split ----

/** GET /api/cart-split/vendors: the user's store costs, defaults filled in */
cartSplitRouter.get('/vendors', authenticate, wrap((req) => ({ vendors: getVendorSettings(req.user.id) })));

/** PUT /api/cart-split/vendors { vendors: [{ id, enabled, shipping, freeAt, fee }] } or { reset: true } */
cartSplitRouter.put('/vendors', authenticate, wrap((req) => ({ vendors: saveVendorSettings(req.user.id, req.body) })));

/**
 * POST /api/cart-split/offers { cards: [{ card_id, qty, printing_ids }], printings, finish }
 * The cheapest acceptable printing per card at each store, plus the user's store costs.
 */
cartSplitRouter.post('/offers', authenticate, wrap((req) => {
  const { cards, printings, finish } = req.body;
  if (!Array.isArray(cards)) throw Object.assign(new Error('cards array is required'), { statusCode: 400 });
  return { ...getOffers(cards, { printings, finish }), vendors: getVendorSettings(req.user.id) };
}));

// ---- New-card watch ----

/** GET /api/new-cards?days=60 */
newCardsRouter.get('/', authenticate, wrap((req) => getNewCards(req.user.id, { days: req.query.days })));

/** GET /api/new-cards/summary: count for the nav badge */
newCardsRouter.get('/summary', authenticate, wrap((req) => getSummary(req.user.id)));

newCardsRouter.get('/settings', authenticate, wrap((req) => getWatchSettings(req.user.id)));
newCardsRouter.put('/settings', authenticate, wrap((req) => saveWatchSettings(req.user.id, req.body)));

/** POST /api/new-cards/viewed: clears the badge */
newCardsRouter.post('/viewed', authenticate, wrap((req) => {
  markViewed(req.user.id);
  return { ok: true };
}));

/** POST /api/new-cards/dismiss { name, dismissed = true } */
newCardsRouter.post('/dismiss', authenticate, wrap((req) => {
  if (!req.body.name) throw Object.assign(new Error('name is required'), { statusCode: 400 });
  dismissCard(req.user.id, req.body.name, req.body.dismissed !== false);
  return { ok: true };
}));

/** POST /api/new-cards/mute { deckId, muted = true }: don't suggest cards for this deck */
newCardsRouter.post('/mute', authenticate, wrap((req) => {
  muteDeck(req.user.id, Number(req.body.deckId), req.body.muted !== false);
  return { ok: true };
}));

/** POST /api/new-cards/add { deckId, name, board = 'maybeboard' } */
newCardsRouter.post('/add', authenticate, wrap((req) => {
  const { deckId, name, board } = req.body;
  return addToDeck(req.user.id, Number(deckId), name, board || 'maybeboard');
}));

/** POST /api/new-cards/detect: admins can re-run detection without a sync */
newCardsRouter.post('/detect', authenticate, requireAdmin, wrap(() => runWatch({ notify: false })));
