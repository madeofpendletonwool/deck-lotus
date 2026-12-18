import express from 'express';
import { authenticate } from '../middleware/auth.js';
import {
  listWants,
  addWant,
  updateWant,
  transitionWant,
  removeWant,
} from '../services/wantService.js';

const router = express.Router();

// A unique-index collision (a concurrent duplicate add, or repointing a want onto a printing
// another want already covers) should be a 409, not a 500.
const isConstraint = (err) => String((err && err.code) || '').startsWith('SQLITE_CONSTRAINT');

/**
 * GET /api/wants?status=wanted|ordered|received
 * The want list. Omit status for every stage.
 */
router.get('/', authenticate, (req, res, next) => {
  try {
    const status = req.query.status;
    if (status && !['wanted', 'ordered', 'received'].includes(status)) {
      return res.status(400).json({ error: 'status must be wanted, ordered or received' });
    }
    res.json(listWants(req.user.id, { status }));
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/wants  { card_id, printing_id?, quantity?, target_price?, source?, notes? }
 * Add a card to the want list (or re-want one already there).
 */
router.post('/', authenticate, (req, res, next) => {
  try {
    const b = req.body || {};
    const want = addWant(req.user.id, {
      cardId: b.card_id ?? null,
      sealedUuid: b.sealed_uuid ?? null,
      printingId: b.printing_id ?? null,
      quantity: b.quantity,
      targetPrice: b.target_price ?? null,
      source: b.source ?? null,
      notes: b.notes ?? null,
      status: b.status ?? 'wanted',
    });
    res.status(201).json(want);
  } catch (err) {
    if (isConstraint(err)) return res.status(409).json({ error: 'That want already exists.' });
    next(err);
  }
});

/**
 * PATCH /api/wants/:id  { quantity?, target_price?, source?, notes?, printing_id? }
 */
router.patch('/:id', authenticate, (req, res, next) => {
  try {
    const b = req.body || {};
    const want = updateWant(req.user.id, parseInt(req.params.id, 10), {
      quantity: b.quantity,
      targetPrice: b.target_price,
      source: b.source,
      notes: b.notes,
      printingId: b.printing_id,
    });
    res.json(want);
  } catch (err) {
    if (isConstraint(err)) return res.status(409).json({ error: 'Another want already covers that printing.' });
    next(err);
  }
});

/**
 * POST /api/wants/:id/transition  { status, printing_id?, quantity? }
 * Move the want along the pipeline: wanted -> ordered -> received.
 * `received` adds the copies to the collection and removes the want.
 */
router.post('/:id/transition', authenticate, (req, res, next) => {
  try {
    const b = req.body || {};
    const result = transitionWant(req.user.id, parseInt(req.params.id, 10), b.status, {
      printingId: b.printing_id ?? null,
      quantity: b.quantity ?? null,
      finish: b.finish ?? 'nonfoil',
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

/**
 * DELETE /api/wants/:id
 */
router.delete('/:id', authenticate, (req, res, next) => {
  try {
    res.json(removeWant(req.user.id, parseInt(req.params.id, 10)));
  } catch (err) {
    next(err);
  }
});

export default router;
