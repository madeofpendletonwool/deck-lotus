import express from 'express';
import { authenticate } from '../middleware/auth.js';
import {
  startPreview, getJob, getJobRows, commitImport, COLLECTION_FORMATS,
} from '../services/collectionImportService.js';
import { resolveDeckSource } from '../services/deckSourceService.js';
import { listCommanderPrecons, fetchCommanderPrecon } from '../services/preconService.js';
import { parseOwnershipMode } from '../utils/precons.js';
import { findCard, importDeck } from '../services/importService.js';
import { getDeckById } from '../services/deckService.js';
import { FORMATS } from '../../shared/formats.js';

const router = express.Router();

const handle = (fn, status = 200) => async (req, res, next) => {
  try {
    res.status(status).json(await fn(req));
  } catch (error) {
    if (error.code && error.statusCode) return res.status(error.statusCode).json({ error: error.message, code: error.code });
    next(error);
  }
};

/** GET /api/import/formats  Collection CSV formats the importer recognises */
router.get('/formats', authenticate, handle(() => ({
  formats: COLLECTION_FORMATS.map(({ id, label }) => ({ id, label })),
})));

/**
 * POST /api/import/collection/preview  { text, format?, fileName? }
 * Parse a collection CSV and start matching it. Poll the job for progress.
 */
router.post('/collection/preview', authenticate, handle((req) => startPreview(req.user.id, req.body || {}), 202));

/** GET /api/import/collection/jobs/:id  Progress and summary */
router.get('/collection/jobs/:id', authenticate, handle((req) => getJob(req.user.id, req.params.id)));

/** GET /api/import/collection/jobs/:id/rows?status=matched|ambiguous|unmatched|skipped|all&offset&limit&q */
router.get('/collection/jobs/:id/rows', authenticate, handle((req) => getJobRows(req.user.id, req.params.id, req.query)));

/**
 * POST /api/import/collection/jobs/:id/commit
 * { mode: 'merge'|'replace', picks: { line: printingId }, exclude: [line], includeAmbiguous, fillDecks }
 */
router.post('/collection/jobs/:id/commit', authenticate, handle((req) => commitImport(req.user.id, req.params.id, req.body || {})));

/**
 * POST /api/import/deck/resolve  { source: url or deck list }
 * Read a deck from Archidekt / Moxfield / MTGGoldfish / TappedOut or pasted text, without saving it.
 */
router.post('/deck/resolve', authenticate, handle(async (req) => {
  const deck = await resolveDeckSource(req.body?.source);
  const missing = [];
  for (const c of deck.cards) {
    if (!findCard(c.name, c.setCode, c.collectorNumber) && missing.length < 100) missing.push(c.name);
  }
  return { ...deck, missing, formatLabel: FORMATS.find((f) => f.id === deck.format)?.label || null };
}));

/**
 * POST /api/import/deck  { source, name?, format?, ownershipMode?, exactPrintings? }
 * Read a deck from a URL or text and save it as a new deck. ownershipMode is as for precons;
 * with exactPrintings only the exact printing and finish listed counts as owned.
 */
router.post('/deck', authenticate, handle(async (req) => {
  const ownershipMode = parseOwnershipMode(req.body?.ownershipMode);
  const deck = await resolveDeckSource(req.body?.source);
  const name = String(req.body?.name || deck.name || 'Imported deck').slice(0, 200);
  const format = req.body?.format !== undefined && req.body.format !== null ? String(req.body.format) : (deck.format || '');
  const result = importDeck(req.user.id, name, format, deck.cards, { ownershipMode, exactPrintings: req.body?.exactPrintings === true });
  return {
    deck: getDeckById(result.deckId, req.user.id),
    source: deck.source,
    imported: result.imported,
    notFound: result.notFound,
    missing: result.missing,
    addedToInventory: result.addedToInventory,
    proxied: result.proxied,
    warnings: deck.warnings,
  };
}, 201));

/**
 * GET /api/import/precons
 * List all official Commander precons from MTGJSON (https://mtgjson.com/api/v5/DeckList.json).
 */
router.get('/precons', authenticate, handle((req) => listCommanderPrecons({ refresh: req.query.refresh === '1' })));

/**
 * POST /api/import/precons/resolve  { file }
 * Download and parse a Commander precon decklist without saving it.
 */
router.post('/precons/resolve', authenticate, handle(async (req) => {
  const deck = await fetchCommanderPrecon(req.body?.file);
  const missing = [];
  for (const c of deck.cards) {
    if (!findCard(c.name, c.setCode, c.collectorNumber) && missing.length < 100) missing.push(c.name);
  }
  return { ...deck, missing, formatLabel: FORMATS.find((f) => f.id === deck.format)?.label || null };
}));

/**
 * POST /api/import/precons/import  { file, name?, format?, ownershipMode?, exactPrintings? }
 * Download a Commander precon and save it as a new deck.
 * ownershipMode: 'default' (claim free copies), 'owned' (add to inventory), or 'proxy' (mark all as proxies).
 */
router.post('/precons/import', authenticate, handle(async (req) => {
  const ownershipMode = parseOwnershipMode(req.body?.ownershipMode);
  const deck = await fetchCommanderPrecon(req.body?.file);
  const name = String(req.body?.name || deck.name || 'Commander Precon').slice(0, 200);
  const format = req.body?.format !== undefined && req.body.format !== null ? String(req.body.format) : (deck.format || 'commander');
  const result = importDeck(req.user.id, name, format, deck.cards, { ownershipMode, exactPrintings: req.body?.exactPrintings === true });
  return {
    deck: getDeckById(result.deckId, req.user.id),
    source: deck.source,
    imported: result.imported,
    notFound: result.notFound,
    missing: result.missing,
    addedToInventory: result.addedToInventory,
    proxied: result.proxied,
    warnings: deck.warnings,
  };
}, 201));

export default router;
