import express from 'express';
import {
  getUserDecks,
  getDeckById,
  createDeck,
  updateDeck,
  deleteDeck,
  addCardToDeck,
  updateDeckCard,
  removeCardFromDeck,
  getDeckStats,
  createDeckShare,
  getDeckByShareToken,
  formatSharedDeckAsText,
  deleteDeckShare,
  importSharedDeck,
  checkDeckLegality,
  checkAllFormats,
  bulkUpdateDeckCards,
  getDeckHistory,
  getDeckVersions,
  createDeckVersion,
  deleteDeckVersion,
  getDeckTokens,
} from '../services/deckService.js';
import { getDeckPrice } from '../services/pricingService.js';
import {
  listEvents,
  createEvent,
  updateEvent,
  deleteEvent,
  addSeat,
  updateSeat,
  deleteSeat,
  pairRound,
  unpairRound,
  addMatch,
  updateMatch,
  deleteMatch,
  addPhoto,
  getPhotoFile,
  assignPhoto,
  deletePhoto,
} from '../services/cubeEventService.js';
import { parseDeckList, importDeck, addListToDeck } from '../services/importService.js';
import { resolveDeckSource } from '../services/deckSourceService.js';
import { parseOwnershipMode } from '../utils/precons.js';
import {
  analyzeDeckPrintings,
  analyzeSpecificSet,
  applyPrintingOptimization,
  getAvailableSets
} from '../services/printingOptimizerService.js';
import { getDeckCollection, getSharedDeckCollection, getBinderFits, getDeckSummaries } from '../services/collectionService.js';
import { getDeckCardOwnership, setDeckCardOwned, claimFreeForDeck, setDeckCardProxies, setDeckProxies, setDeckOwnership } from '../services/ownershipService.js';
import db from '../db/connection.js';
import { authenticate, optionalAuthenticate } from '../middleware/auth.js';
import { attachBrackets } from '../services/bracketService.js';

const router = express.Router();

/**
 * GET /api/decks
 * Get all decks for current user
 */
router.get('/', authenticate, (req, res, next) => {
  try {
    const decks = getUserDecks(req.user.id);
    res.json({ decks: attachBrackets(decks) });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/decks/collection-summary
 * For each deck, how much of it you own: { summaries: { [deckId]: { cards, ownedCards, missingCards, ... } } }.
 * Declared before /:id so it isn't read as a deck id.
 */
router.get('/collection-summary', authenticate, (req, res, next) => {
  try {
    res.json({ summaries: getDeckSummaries(req.user.id) });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/decks
 * Create new deck
 */
router.post('/', authenticate, (req, res, next) => {
  try {
    const { name, format, description, settings } = req.body;

    if (!name) {
      return res.status(400).json({ error: 'Deck name is required' });
    }

    const deck = createDeck(req.user.id, name, format, description, settings);
    res.status(201).json({ deck });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/decks/:id
 * Get deck by ID
 */
router.get('/:id', authenticate, (req, res, next) => {
  try {
    const deckId = parseInt(req.params.id);
    const deck = getDeckById(deckId, req.user.id);

    if (!deck) {
      return res.status(404).json({ error: 'Deck not found' });
    }

    res.json({ deck: attachBrackets(deck) });
  } catch (error) {
    next(error);
  }
});

/**
 * PUT /api/decks/:id
 * Update deck
 */
router.put('/:id', authenticate, (req, res, next) => {
  try {
    const deckId = parseInt(req.params.id);
    const { name, format, description, settings } = req.body;

    const deck = updateDeck(deckId, req.user.id, { name, format, description, settings });
    res.json({ deck });
  } catch (error) {
    next(error);
  }
});

/**
 * DELETE /api/decks/:id
 * Delete deck
 */
router.delete('/:id', authenticate, (req, res, next) => {
  try {
    const deckId = parseInt(req.params.id);
    const success = deleteDeck(deckId, req.user.id);

    if (!success) {
      return res.status(404).json({ error: 'Deck not found' });
    }

    res.json({ message: 'Deck deleted successfully' });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/decks/:id/stats
 * Get deck statistics
 */
router.get('/:id/stats', authenticate, (req, res, next) => {
  try {
    const deckId = parseInt(req.params.id);
    const stats = getDeckStats(deckId, req.user.id);

    if (!stats) {
      return res.status(404).json({ error: 'Deck not found' });
    }

    res.json(stats);
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/decks/:id/price
 * Get deck total price
 */
router.get('/:id/price', authenticate, (req, res, next) => {
  try {
    const deckId = parseInt(req.params.id);
    if (!db.get('SELECT 1 FROM decks WHERE id = ? AND user_id = ?', [deckId, req.user.id])) {
      return res.status(404).json({ error: 'Deck not found' });
    }
    const price = getDeckPrice(deckId);
    res.json(price);
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/decks/:id/cards
 * Add card to deck
 */
router.post('/:id/cards', authenticate, (req, res, next) => {
  try {
    const deckId = parseInt(req.params.id);
    const { printingId, quantity, isSideboard, isCommander, boardType } = req.body;

    if (!printingId) {
      return res.status(400).json({ error: 'printingId is required' });
    }

    const deck = addCardToDeck(
      deckId,
      req.user.id,
      printingId,
      quantity || 1,
      isSideboard || false,
      isCommander || false,
      boardType
    );

    res.json({ deck });
  } catch (error) {
    next(error);
  }
});

/**
 * PUT /api/decks/:id/cards/:cardId
 * Update card in deck
 */
router.put('/:id/cards/:cardId', authenticate, (req, res, next) => {
  try {
    const deckId = parseInt(req.params.id);
    const deckCardId = parseInt(req.params.cardId);
    const { quantity, isSideboard, isCommander, printingId, boardType, tags, colorCategory, notes, foilQuantity } = req.body;

    const deck = updateDeckCard(deckId, req.user.id, deckCardId, {
      quantity,
      isSideboard,
      isCommander,
      printingId,
      boardType,
      tags,
      colorCategory,
      notes,
      foilQuantity,
    });

    res.json({ deck });
  } catch (error) {
    next(error);
  }
});

/**
 * DELETE /api/decks/:id/cards/:cardId
 * Remove card from deck
 */
router.delete('/:id/cards/:cardId', authenticate, (req, res, next) => {
  try {
    const deckId = parseInt(req.params.id);
    const deckCardId = parseInt(req.params.cardId);

    const deck = removeCardFromDeck(deckId, req.user.id, deckCardId);

    res.json({ deck });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/decks/import
 * Import deck from text
 */
router.post('/import', authenticate, (req, res, next) => {
  try {
    const { name, format, deckList, ownershipMode, exactPrintings } = req.body;

    if (typeof name !== 'string' || typeof deckList !== 'string' || !name || !deckList) {
      return res.status(400).json({ error: 'Name and deck list are required' });
    }

    let mode = 'default';
    try {
      mode = parseOwnershipMode(ownershipMode);
    } catch (err) {
      return res.status(err.statusCode || 400).json({ error: err.message });
    }

    // Parse deck list
    const cardList = parseDeckList(deckList);

    if (cardList.length === 0) {
      return res.status(400).json({ error: 'No valid cards found in deck list' });
    }

    // Import deck
    const result = importDeck(req.user.id, name, format, cardList, { ownershipMode: mode, exactPrintings: exactPrintings === true });

    // Return the created deck
    const deck = getDeckById(result.deckId, req.user.id);

    res.status(201).json({
      deck,
      imported: result.imported,
      notFound: result.notFound,
      missing: result.missing,
      addedToInventory: result.addedToInventory,
      proxied: result.proxied,
      message: `Successfully imported ${result.imported} cards${result.notFound > 0 ? ` (${result.notFound} not found)` : ''}`
    });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/decks/:id/import  { source, boardType?, ownershipMode? }
 * Add a pasted list (or the deck at a link) to a deck you already have:
 * { deck, imported, notFound, missing, addedToInventory, proxied, warnings }.
 * boardType puts every card on that board; ownershipMode is as for new decks, for the added copies.
 */
router.post('/:id/import', authenticate, async (req, res, next) => {
  try {
    const { source, boardType } = req.body || {};
    if (boardType && !['mainboard', 'sideboard', 'maybeboard'].includes(boardType)) {
      return res.status(400).json({ error: "boardType must be 'mainboard', 'sideboard' or 'maybeboard'" });
    }
    const ownershipMode = parseOwnershipMode(req.body?.ownershipMode);
    const deckId = parseInt(req.params.id);
    const list = await resolveDeckSource(source);
    const result = addListToDeck(req.user.id, deckId, list.cards, { ownershipMode, boardType: boardType || undefined });
    return res.json({ deck: getDeckById(deckId, req.user.id), ...result, warnings: list.warnings });
  } catch (error) {
    return next(error);
  }
});

/**
 * POST /api/decks/:id/share
 * Create or get share link for deck
 */
router.post('/:id/share', authenticate, (req, res, next) => {
  try {
    const deckId = parseInt(req.params.id);
    const shareToken = createDeckShare(deckId, req.user.id);

    res.json({
      shareToken,
      shareUrl: `/share/${shareToken}`
    });
  } catch (error) {
    next(error);
  }
});

/**
 * DELETE /api/decks/:id/share
 * Delete/deactivate share link for deck
 */
router.delete('/:id/share', authenticate, (req, res, next) => {
  try {
    const deckId = parseInt(req.params.id);
    const success = deleteDeckShare(deckId, req.user.id);

    if (!success) {
      return res.status(404).json({ error: 'Share link not found' });
    }

    res.json({ message: 'Share link deleted successfully' });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/decks/share/:token
 * Get shared deck by token (public, no auth required)
 */
router.get('/share/:token', optionalAuthenticate, (req, res, next) => {
  try {
    const { token } = req.params;
    const deck = getDeckByShareToken(token);

    if (!deck) {
      return res.status(404).json({ error: 'Shared deck not found or no longer available' });
    }

    // Include user auth status for frontend to show appropriate buttons
    res.json({
      deck,
      isAuthenticated: !!req.user
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/decks/share/:token/export/text
 * Plain "quantity name" list of a shared deck (public, no auth required). Tools that import
 * from a URL can read this directly, the same way they read Scryfall's export/text endpoint.
 */
router.get('/share/:token/export/text', (req, res, next) => {
  try {
    const deck = getDeckByShareToken(req.params.token);

    if (!deck) {
      return res.status(404).type('text/plain').send('Shared deck not found or no longer available');
    }

    res.type('text/plain').send(formatSharedDeckAsText(deck));
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/decks/share/:token/import
 * Import a shared deck to user's collection
 */
router.post('/share/:token/import', authenticate, (req, res, next) => {
  try {
    const { token } = req.params;
    const deck = importSharedDeck(token, req.user.id);

    res.status(201).json({
      deck,
      message: 'Deck imported successfully'
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/decks/:id/versions
 * Saved versions of a cube, newest first, each with its card names and counts
 */
router.get('/:id/versions', authenticate, (req, res, next) => {
  try {
    res.json({ versions: getDeckVersions(parseInt(req.params.id), req.user.id) });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/decks/:id/versions  { name }
 * Save the main cube as it is now
 */
router.post('/:id/versions', authenticate, (req, res, next) => {
  try {
    res.status(201).json({ version: createDeckVersion(parseInt(req.params.id), req.user.id, req.body?.name) });
  } catch (error) {
    next(error);
  }
});

/**
 * DELETE /api/decks/:id/versions/:versionId
 */
router.delete('/:id/versions/:versionId', authenticate, (req, res, next) => {
  try {
    deleteDeckVersion(parseInt(req.params.id), req.user.id, parseInt(req.params.versionId));
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

// ---- Cube events: seats, decks, Swiss rounds and results ----

const ids = (req) => ({
  deckId: parseInt(req.params.id),
  eventId: parseInt(req.params.eventId),
  userId: req.user.id,
});
const handle = (fn) => (req, res, next) => {
  try {
    const out = fn(req, ids(req));
    res.json(out ?? { ok: true });
  } catch (error) {
    next(error);
  }
};

/** GET /api/decks/:id/events  every event with seats and matches, plus data for the cards named */
router.get('/:id/events', authenticate, handle((req, { deckId, userId }) => listEvents(deckId, userId)));
/** POST /api/decks/:id/events  { name, event_date, kind, rounds, best_of, notes, players | seats, matches } */
router.post('/:id/events', authenticate, handle((req, { deckId, userId }) => createEvent(deckId, userId, req.body)));
router.put('/:id/events/:eventId', authenticate, handle((req, { deckId, userId, eventId }) => updateEvent(deckId, userId, eventId, req.body)));
router.delete('/:id/events/:eventId', authenticate, handle((req, { deckId, userId, eventId }) => deleteEvent(deckId, userId, eventId)));
/** POST /api/decks/:id/events/:eventId/seats  { player, deckText | main/side, picks, built, lands_known, key_known } */
router.post('/:id/events/:eventId/seats', authenticate, handle((req, { deckId, userId, eventId }) => addSeat(deckId, userId, eventId, req.body)));
router.put('/:id/events/:eventId/seats/:seatId', authenticate, handle((req, { deckId, userId, eventId }) => updateSeat(deckId, userId, eventId, parseInt(req.params.seatId), req.body)));
router.delete('/:id/events/:eventId/seats/:seatId', authenticate, handle((req, { deckId, userId, eventId }) => deleteSeat(deckId, userId, eventId, parseInt(req.params.seatId))));
/** POST /api/decks/:id/events/:eventId/rounds  pair the next Swiss round */
router.post('/:id/events/:eventId/rounds', authenticate, handle((req, { deckId, userId, eventId }) => pairRound(deckId, userId, eventId)));
router.delete('/:id/events/:eventId/rounds/:round', authenticate, handle((req, { deckId, userId, eventId }) => unpairRound(deckId, userId, eventId, parseInt(req.params.round))));
/** POST /api/decks/:id/events/:eventId/matches  { round, seat_a, seat_b, wins_a, wins_b, draws } */
router.post('/:id/events/:eventId/matches', authenticate, handle((req, { deckId, userId, eventId }) => addMatch(deckId, userId, eventId, req.body)));
router.put('/:id/events/:eventId/matches/:matchId', authenticate, handle((req, { deckId, userId, eventId }) => updateMatch(deckId, userId, eventId, parseInt(req.params.matchId), req.body)));
router.delete('/:id/events/:eventId/matches/:matchId', authenticate, handle((req, { deckId, userId, eventId }) => deleteMatch(deckId, userId, eventId, parseInt(req.params.matchId))));
/** POST /api/decks/:id/events/:eventId/photos?seat=ID  body: the image itself (JPEG, PNG or WebP) */
router.post('/:id/events/:eventId/photos', authenticate, express.raw({ type: () => true, limit: '12mb' }), handle((req, { deckId, userId, eventId }) => {
  const seat = req.query.seat ? parseInt(req.query.seat) : null;
  return addPhoto(deckId, userId, eventId, Number.isFinite(seat) ? seat : null, req.body);
}));
router.get('/:id/events/:eventId/photos/:photoId', authenticate, (req, res, next) => {
  try {
    const { deckId, userId, eventId } = ids(req);
    const { file, mime } = getPhotoFile(deckId, userId, eventId, parseInt(req.params.photoId));
    res.type(mime).set('Cache-Control', 'private, no-cache').sendFile(file);
  } catch (error) {
    next(error);
  }
});
/** PUT /api/decks/:id/events/:eventId/photos/:photoId  { seat_id } (null to unassign) */
router.put('/:id/events/:eventId/photos/:photoId', authenticate, handle((req, { deckId, userId, eventId }) => assignPhoto(deckId, userId, eventId, parseInt(req.params.photoId), req.body?.seat_id == null || req.body.seat_id === '' ? null : parseInt(req.body.seat_id))));
router.delete('/:id/events/:eventId/photos/:photoId', authenticate, handle((req, { deckId, userId, eventId }) => deletePhoto(deckId, userId, eventId, parseInt(req.params.photoId))));

/**
 * GET /api/decks/:id/legality/:format
 * Check deck legality for a specific format
 */
/**
 * POST /api/decks/:id/cards/bulk
 * Change many cards at once: { ids, addTags, removeTags, colorCategory, boardType, foil, remove }
 */
router.post('/:id/cards/bulk', authenticate, (req, res, next) => {
  try {
    const deckId = parseInt(req.params.id);
    const { ids, addTags, removeTags, colorCategory, boardType, foil, remove } = req.body || {};
    const toList = (v) => (Array.isArray(v) ? v.map(String).filter(Boolean) : []);
    const deck = bulkUpdateDeckCards(deckId, req.user.id, (ids || []).map(Number).filter(Number.isInteger), {
      addTags: toList(addTags),
      removeTags: toList(removeTags),
      colorCategory,
      boardType,
      foil,
      remove: remove === true,
    });
    res.json({ deck });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/decks/share/:token/collection
 * How much of a shared deck the signed-in viewer already owns, and what the rest costs
 */
router.get('/share/:token/collection', authenticate, (req, res, next) => {
  try {
    const deck = getDeckByShareToken(req.params.token);
    if (!deck) {
      return res.status(404).json({ error: 'Shared deck not found or no longer available' });
    }
    res.json(getSharedDeckCollection(deck.id, req.user.id));
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/decks/:id/cards/:deckCardId/owned
 * Where this card's copies are: in this deck, free, or in which other decks
 */
router.get('/:id/cards/:deckCardId/owned', authenticate, (req, res, next) => {
  try {
    res.json(getDeckCardOwnership(req.user.id, parseInt(req.params.id), parseInt(req.params.deckCardId)));
  } catch (error) {
    next(error);
  }
});

/**
 * PUT /api/decks/:id/cards/:deckCardId/owned  { owned, takeFrom?: [deckId], addToCollection? }
 * Set how many of the row's copies come from your collection. Free copies are used first, then
 * copies moved out of the decks in takeFrom, then new copies added to the collection.
 */
router.put('/:id/cards/:deckCardId/owned', authenticate, (req, res, next) => {
  try {
    const { owned, takeFrom, addToCollection } = req.body || {};
    res.json(setDeckCardOwned(req.user.id, parseInt(req.params.id), parseInt(req.params.deckCardId), {
      owned,
      takeFrom: takeFrom || [],
      addToCollection: !!addToCollection,
    }));
  } catch (error) {
    next(error);
  }
});

/**
 * PUT /api/decks/:id/cards/:deckCardId/proxy  { proxied }
 * Set how many of the row's copies are proxies (never more than the copies it's short).
 */
router.put('/:id/cards/:deckCardId/proxy', authenticate, (req, res, next) => {
  try {
    res.json(setDeckCardProxies(req.user.id, parseInt(req.params.id), parseInt(req.params.deckCardId), (req.body || {}).proxied));
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/decks/:id/proxies  { mode: 'missing' | 'clear', deckCardIds?: [id] }
 * Proxy every missing copy of these rows, or take their proxies off: { changed, proxied, skippedFree }
 */
router.post('/:id/proxies', authenticate, (req, res, next) => {
  try {
    const { mode, deckCardIds } = req.body || {};
    res.json(setDeckProxies(req.user.id, parseInt(req.params.id), { mode, deckCardIds: deckCardIds ?? null }));
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/decks/:id/ownership  { as: 'owned' | 'proxy', replace?: boolean }
 * Mark the whole deck as yours (adding what you don't have to your collection) or as proxies:
 * { changed, added, claimed, proxied, released }. Without replace, only copies it's missing.
 */
router.post('/:id/ownership', authenticate, (req, res, next) => {
  try {
    const { as, replace } = req.body || {};
    res.json(setDeckOwnership(req.user.id, parseInt(req.params.id), { as, replace: replace === true }));
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/decks/:id/claim-free
 * Put copies you own that no deck is using into this deck wherever it's short: { claimed }
 */
router.post('/:id/claim-free', authenticate, (req, res, next) => {
  try {
    res.json(claimFreeForDeck(req.user.id, parseInt(req.params.id)));
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/decks/:id/collection
 * How much of the deck you own, what the rest costs, and which copies other decks also claim
 */
router.get('/:id/collection', authenticate, (req, res, next) => {
  try {
    const report = getDeckCollection(req.params.id, req.user.id);
    if (!report) {
      return res.status(404).json({ error: 'Deck not found' });
    }
    res.json(report);
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/decks/:id/collection/binder?q=&type=&free=1&sort=&colors=deck|any&offset=&limit=
 * Cards you own that fit the deck: its colors (commander identity), its format, not already in it
 */
router.get('/:id/collection/binder', authenticate, (req, res, next) => {
  try {
    const { q, type, free, sort, colors, offset, limit } = req.query;
    const result = getBinderFits(req.params.id, req.user.id, {
      q,
      type,
      freeOnly: free === '1' || free === 'true',
      sort,
      colors,
      offset: parseInt(offset, 10) || 0,
      limit: parseInt(limit, 10) || 60,
    });
    if (!result) {
      return res.status(404).json({ error: 'Deck not found' });
    }
    res.json(result);
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/decks/:id/history
 * What was added and removed, newest first (recorded for cubes)
 */
router.get('/:id/history', authenticate, (req, res, next) => {
  try {
    res.json({ changes: getDeckHistory(parseInt(req.params.id), req.user.id, req.query.limit) });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/decks/:id/legality
 * Legality in every format at once, for "where can I play this?"
 */
router.get('/:id/legality', authenticate, (req, res, next) => {
  try {
    res.json({ formats: checkAllFormats(parseInt(req.params.id), req.user.id) });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/decks/:id/tokens
 * The tokens the deck's cards make, each with the cards that make it
 */
router.get('/:id/tokens', authenticate, (req, res, next) => {
  try {
    const tokens = getDeckTokens(parseInt(req.params.id), req.user.id);
    if (!tokens) return res.status(404).json({ error: 'Deck not found' });
    res.json({ tokens });
  } catch (error) {
    next(error);
  }
});

router.get('/:id/legality/:format', authenticate, (req, res, next) => {
  try {
    const deckId = parseInt(req.params.id);
    const { format } = req.params;

    const result = checkDeckLegality(deckId, req.user.id, format);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/decks/:id/optimize-printings
 * Analyze deck and get printing optimization suggestions
 */
router.get('/:id/optimize-printings', authenticate, (req, res, next) => {
  try {
    const deckId = parseInt(req.params.id);
    const topN = parseInt(req.query.topN) || 5;
    const excludeCommander = req.query.excludeCommander === 'true';
    const onlyUnowned = req.query.onlyUnowned === 'true';

    const result = analyzeDeckPrintings(deckId, req.user.id, topN, excludeCommander, onlyUnowned);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/decks/:id/optimize-printings/sets
 * Get all available sets for the deck
 */
router.get('/:id/optimize-printings/sets', authenticate, (req, res, next) => {
  try {
    const deckId = parseInt(req.params.id);

    const sets = getAvailableSets(deckId, req.user.id, req.query.onlyUnowned === 'true');
    res.json({ sets });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/decks/:id/optimize-printings/analyze-set
 * Analyze a specific set for optimization
 */
router.post('/:id/optimize-printings/analyze-set', authenticate, (req, res, next) => {
  try {
    const deckId = parseInt(req.params.id);
    const { setCode, onlyUnowned = false } = req.body;

    if (!setCode) {
      return res.status(400).json({ error: 'setCode is required' });
    }

    const result = analyzeSpecificSet(deckId, req.user.id, setCode, !!onlyUnowned);

    if (!result) {
      return res.status(404).json({ error: 'No cards found for this set' });
    }

    res.json(result);
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/decks/:id/optimize-printings/apply
 * Apply printing optimization changes to deck
 */
router.post('/:id/optimize-printings/apply', authenticate, (req, res, next) => {
  try {
    const deckId = parseInt(req.params.id);
    const { changes } = req.body;

    if (!changes || !Array.isArray(changes) || changes.length === 0) {
      return res.status(400).json({ error: 'changes array is required' });
    }

    const result = applyPrintingOptimization(deckId, req.user.id, changes);

    res.json(result);
  } catch (error) {
    next(error);
  }
});

export default router;
