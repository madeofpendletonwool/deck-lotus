import express from 'express';
import {
  searchCards,
  getCardById,
  getCardByName,
  getCardPrintings,
  getPrintingByUuid,
  getRandomCards,
  getCardStats,
  getAllSubtypes,
  browseCards,
  toggleCardOwnership,
  getUserOwnedCards,
  getCardOwnershipStatus,
  getCardOwnedPrintings,
  setOwnedPrintingQuantity,
  parseFinish,
  getCardOwnershipAndUsage,
  resolveCardNames,
  variantCards,
  popularCommanders,
  commanderArt,
} from '../services/cardService.js';
import { parseDeckList } from '../services/importService.js';
import { authenticate } from '../middleware/auth.js';

const router = express.Router();

/** "a,b" as a list, without blanks and repeats. Each entry costs a condition in the search. */
const listOf = (value) => [...new Set(value ? value.split(',').filter(Boolean) : [])].slice(0, 100);

/**
 * GET /api/cards/browse
 * Browse cards with filters, sorting, and pagination
 */
router.get('/browse', authenticate, (req, res, next) => {
  try {
    const { name, colors, type, rarities, sort, seed, sets, subtypes, cmcMin, cmcMax, page = 1, limit = 50, onlyOwned } = req.query;
    const pageSize = Math.min(Math.max(parseInt(limit) || 50, 1), 200);
    const offset = (Math.max(parseInt(page) || 1, 1) - 1) * pageSize;

    const result = browseCards({
      name,
      colors: listOf(colors).slice(0, 10),
      type,
      rarities: listOf(rarities),
      sort: sort || 'random',
      seed: seed ? parseInt(seed) : null,
      sets: listOf(sets),
      subtypes: listOf(subtypes),
      cmcMin: cmcMin ? parseInt(cmcMin) : null,
      cmcMax: cmcMax ? parseInt(cmcMax) : null,
      onlyOwned: onlyOwned === 'true',
      userId: req.user.id,
      limit: pageSize,
      offset
    });

    res.json(result);
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/cards/search
 * Search cards by name (autocomplete)
 */
router.get('/search', authenticate, (req, res, next) => {
  try {
    const { q, limit, type } = req.query;

    if (!q || q.length < 2) {
      return res.json({ cards: [] });
    }

    const cards = searchCards(q, Math.min(parseInt(limit) || 20, 100), type || null);
    res.json({ cards });
  } catch (error) {
    next(error);
  }
});


/**
 * GET /api/cards/commanders/popular?limit=18
 * The most played commanders, for the life counter's picker: { cards: [{ name, colors, art_crop_url }] }
 */
router.get('/commanders/popular', authenticate, (req, res, next) => {
  try {
    res.set('Cache-Control', 'private, max-age=3600');
    res.json({ cards: popularCommanders(Math.min(36, Number(req.query.limit) || 18)) });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/cards/commander-art  { names: [string] } (up to 40)
 * Art and colors for commanders known by name: { cards: { [name]: { name, colors, art_crop_url } } }
 */
router.post('/commander-art', authenticate, (req, res, next) => {
  try {
    const names = Array.isArray(req.body?.names) ? req.body.names.filter((n) => typeof n === 'string').slice(0, 40) : [];
    res.json({ cards: commanderArt(names) });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/cards/variant/:kind
 * The plane deck (kind = planes: planes and phenomena) or scheme deck (kind = schemes) for
 * Planechase and Archenemy in the life counter: { cards: [{ id, name, type_line, oracle_text,
 * phenomenon, ongoing, event, image_url, large_image_url, art_crop_url }] }
 */
router.get('/variant/:kind', authenticate, (req, res, next) => {
  try {
    const { kind } = req.params;
    if (kind !== 'planes' && kind !== 'schemes') return res.status(404).json({ error: 'Unknown variant' });
    // Card data only changes with an MTGJSON update
    res.set('Cache-Control', 'private, max-age=3600');
    res.json({ cards: variantCards(kind) });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/cards/random
 * Get random cards
 */
router.get('/random', authenticate, (req, res, next) => {
  try {
    const { count } = req.query;
    const cards = getRandomCards(count ? parseInt(count) : 10);
    res.json({ cards });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/cards/stats
 * Get card statistics
 */
router.get('/stats', authenticate, (req, res, next) => {
  try {
    const stats = getCardStats();
    res.json(stats);
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/cards/subtypes
 * Get all unique subtypes
 */
router.get('/subtypes', authenticate, (req, res, next) => {
  try {
    const subtypes = getAllSubtypes();
    res.json({ subtypes });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/cards/:id
 * Get card by ID with all printings
 */
router.get('/:id', authenticate, (req, res, next) => {
  try {
    const cardId = parseInt(req.params.id);
    const card = getCardById(cardId);

    if (!card) {
      return res.status(404).json({ error: 'Card not found' });
    }

    res.json({ card });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/cards/:id/printings
 * Get all printings for a card
 */
router.get('/:id/printings', authenticate, (req, res, next) => {
  try {
    const cardId = parseInt(req.params.id);
    const printings = getCardPrintings(cardId);
    res.json({ printings });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/cards/resolve  { text } or { names: [name] }
 * Card data for a pasted list (any format the deck import reads, CubeCobra CSV included) or for
 * a list of names. Main cube only: sideboard and maybeboard sections are left out of a pasted list.
 */
router.post('/resolve', authenticate, (req, res, next) => {
  try {
    const { text, names } = req.body || {};
    let entries;
    if (typeof text === 'string') {
      if (text.length > 500000) return res.status(400).json({ error: 'That list is too long' });
      entries = parseDeckList(text).filter((c) => (c.boardType || 'mainboard') === 'mainboard');
    } else if (Array.isArray(names)) {
      entries = names.map((n) => (Array.isArray(n) ? { name: n[0], quantity: n[1] } : { name: n, quantity: 1 }));
    } else {
      return res.status(400).json({ error: 'Send text or names' });
    }
    if (entries.length > 5000) return res.status(400).json({ error: 'At most 5000 cards at once' });
    res.json(resolveCardNames(entries));
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/cards/name/:name
 * Get card by exact name
 */
router.get('/name/:name', authenticate, (req, res, next) => {
  try {
    const card = getCardByName(req.params.name);

    if (!card) {
      return res.status(404).json({ error: 'Card not found' });
    }

    res.json({ card });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/cards/printing/:uuid
 * Get specific printing by UUID
 */
router.get('/printing/:uuid', authenticate, (req, res, next) => {
  try {
    const printing = getPrintingByUuid(req.params.uuid);

    if (!printing) {
      return res.status(404).json({ error: 'Printing not found' });
    }

    res.json({ printing });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/cards/:id/owned
 * Toggle card ownership for the authenticated user
 */
router.post('/:id/owned', authenticate, (req, res, next) => {
  try {
    const cardId = parseInt(req.params.id);
    const userId = req.user.id;

    const result = toggleCardOwnership(userId, cardId);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/cards/owned
 * Get all owned cards for the authenticated user
 */
router.get('/owned/all', authenticate, (req, res, next) => {
  try {
    const userId = req.user.id;
    const ownedCards = getUserOwnedCards(userId);
    res.json({ ownedCards });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/cards/:id/owned
 * Check if a specific card is owned by the authenticated user
 */
router.get('/:id/owned', authenticate, (req, res, next) => {
  try {
    const cardId = parseInt(req.params.id);
    const userId = req.user.id;

    const status = getCardOwnershipStatus(userId, cardId);
    res.json(status);
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/cards/:id/ownership-usage
 * Get comprehensive ownership and deck usage info for a card
 */
router.get('/:id/ownership-usage', authenticate, (req, res, next) => {
  try {
    const cardId = parseInt(req.params.id);
    const userId = req.user.id;

    const data = getCardOwnershipAndUsage(userId, cardId);
    res.json(data);
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/cards/printings/:printingId/quantity
 * Set owned quantity for a specific printing
 */
router.post('/printings/:printingId/quantity', authenticate, (req, res, next) => {
  try {
    const printingId = parseInt(req.params.printingId);
    const userId = req.user.id;
    const { quantity } = req.body;

    if (quantity === undefined || quantity === null) {
      return res.status(400).json({ error: 'Quantity is required' });
    }

    const finish = parseFinish(req.body.finish);
    const result = setOwnedPrintingQuantity(userId, printingId, parseInt(quantity), finish);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

export default router;
