import express from 'express';
import { authenticate } from '../middleware/auth.js';
import { slidingLimit } from '../utils/slidingLimit.js';
import { isConfigured, optimizeCart, validateDeck, getCardInfoBulk } from '../services/manaPoolService.js';

const router = express.Router();

// These spend the server owner's Mana Pool account, so sizes are checked and calls are counted
const MAX_ITEMS = 3000;
const MODELS = ['lowest_price', 'balanced', 'fewest_packages', 'gathered_shipping_only'];
const calls = slidingLimit({ max: 30, windowMs: 5 * 60 * 1000 });
function limitCalls(req, res, next) {
  if (!calls(req.user.id)) return res.status(429).json({ error: 'Too many Mana Pool requests. Try again in a few minutes.' });
  next();
}

router.get('/status', authenticate, (req, res) => {
  res.json({ configured: isConfigured() });
});

// Proxy to POST /buyer/optimizer
// Body: { items: [{ name, quantity, condition?, foil?, uuid? }], model? }
router.post('/optimize', authenticate, limitCalls, async (req, res, next) => {
  try {
    const { items, model } = req.body;
    if (!Array.isArray(items) || !items.length) return res.status(400).json({ error: 'items array is required' });
    if (items.length > MAX_ITEMS) return res.status(400).json({ error: `At most ${MAX_ITEMS} cards at once` });
    if (items.some((i) => typeof i?.name !== 'string' || i.name.length > 200)) return res.status(400).json({ error: 'Each item needs a card name' });
    if (model && !MODELS.includes(model)) return res.status(400).json({ error: `model must be one of ${MODELS.join(', ')}` });
    const result = await optimizeCart(items, model || 'lowest_price');
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// Proxy to POST /deck
// Body: { decklist, format? }
router.post('/validate-deck', authenticate, limitCalls, async (req, res, next) => {
  try {
    const { decklist, format } = req.body;
    if (typeof decklist !== 'string' || !decklist || decklist.length > 100_000 || !/^[\w -]{0,40}$/.test(format || '')) return res.status(400).json({ error: 'decklist is required' });
    const result = await validateDeck(decklist, format || 'commander');
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// Proxy to POST /card_info
// Body: { names: string[] }
router.post('/card-info', authenticate, limitCalls, async (req, res, next) => {
  try {
    const { names } = req.body;
    if (!Array.isArray(names) || !names.length || names.some((n) => typeof n !== 'string')) return res.status(400).json({ error: 'names array is required' });
    const result = await getCardInfoBulk(names);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

export default router;
