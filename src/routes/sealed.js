import express from 'express';
import { authenticate } from '../middleware/auth.js';
import {
  catalogStatus, sealedSets, searchProducts, getProduct, getOwned, sealedSummary, addOwned, updateOwned,
  deleteOwned, previewOpening, openLot, getOpenings, deleteOpening, setIncludeSealed,
} from '../services/sealedService.js';

const router = express.Router();
router.use(authenticate);

const handle = (fn) => (req, res, next) => {
  try {
    res.json(fn(req));
  } catch (error) {
    next(error);
  }
};
const minPrice = (req) => Math.max(0, Math.min(100, Number(req.query.min) || 0));
const choicesOf = (raw) => {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
};

/** GET /api/sealed/status: is the catalog loaded? */
router.get('/status', handle(() => catalogStatus()));

/** GET /api/sealed/sets: sets that have sealed products */
router.get('/sets', handle(() => ({ sets: sealedSets() })));

/** GET /api/sealed/products?q=&set=&kind=&sort=&limit=&offset= */
router.get('/products', handle((req) => searchProducts(req.user.id, {
  q: req.query.q, set: req.query.set, kind: req.query.kind, sort: req.query.sort,
  limit: req.query.limit, offset: req.query.offset, priced: req.query.priced === '1',
})));

/** GET /api/sealed/products/:uuid?min=1: contents, prices, expected value and your lots */
router.get('/products/:uuid', handle((req) => getProduct(req.user.id, req.params.uuid, { minPrice: minPrice(req) })));

/** GET /api/sealed/owned: your lots with value, cost and gain, plus totals */
router.get('/owned', handle((req) => getOwned(req.user.id)));

/** GET /api/sealed/summary: totals only, and whether they count towards collection value */
router.get('/summary', handle((req) => sealedSummary(req.user.id)));

/** PUT /api/sealed/settings { includeInValue } */
router.put('/settings', handle((req) => setIncludeSealed(req.user.id, !!req.body.includeInValue)));

/** POST /api/sealed/owned { uuid, quantity, purchasePrice, acquiredAt, condition, location, manualValue } */
router.post('/owned', handle((req) => addOwned(req.user.id, req.body)));

/** PUT /api/sealed/owned/:id with any of the fields above */
router.put('/owned/:id', handle((req) => updateOwned(req.user.id, Number(req.params.id), req.body)));

router.delete('/owned/:id', handle((req) => deleteOwned(req.user.id, Number(req.params.id))));

/** POST /api/sealed/owned/:id/preview { mode, choices, pulls }: what opening would do */
router.post('/owned/:id/preview', handle((req) => previewOpening(req.user.id, Number(req.params.id), {
  mode: req.body.mode === 'unpack' ? 'unpack' : 'open', choices: choicesOf(req.body.choices), pulls: String(req.body.pulls || '').slice(0, 100000),
})));

/** POST /api/sealed/owned/:id/open { mode, choices, pulls, createDeck, deckName, notes } */
router.post('/owned/:id/open', handle((req) => openLot(req.user.id, Number(req.params.id), {
  mode: req.body.mode === 'unpack' ? 'unpack' : 'open', choices: choicesOf(req.body.choices), pulls: String(req.body.pulls || '').slice(0, 100000),
  createDeck: !!req.body.createDeck, deckName: req.body.deckName, notes: req.body.notes,
})));

/** GET /api/sealed/openings: what you opened, its cost and EV against what came out */
router.get('/openings', handle((req) => ({ openings: getOpenings(req.user.id) })));

router.delete('/openings/:id', handle((req) => deleteOpening(req.user.id, Number(req.params.id))));

export default router;
