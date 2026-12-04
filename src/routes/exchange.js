/**
 * /api/exchange: loans, the sell list and sales, trades, matching with other users, exchange
 * settings, and set completion.
 */
import express from 'express';
import { authenticate } from '../middleware/auth.js';
import {
  listLoans, createLoan, lendDeck, returnLoan, returnDeckLoans, updateLoan, deleteLoan, loanSummary,
} from '../services/loanService.js';
import {
  getExchangeSettings, updateExchangeSettings, getSpares, markSold, listSales, updateSale, deleteSale, getMatches,
} from '../services/sellService.js';
import {
  evaluateItems, resolveLines, searchOwned, listTrades, getTrade, createTrade, updateTrade, deleteTrade, completeTrade,
} from '../services/tradeService.js';
import { getSetsCompletion, getSetCompletion, addMissingToShopping } from '../services/setCompletionService.js';

const router = express.Router();
router.use(authenticate);

/** Wrap a handler: run it, send its result as JSON, pass errors on. */
const send = (fn) => (req, res, next) => {
  try {
    res.json(fn(req));
  } catch (error) {
    next(error);
  }
};

// Settings
router.get('/settings', send((req) => getExchangeSettings(req.user.id)));
router.put('/settings', send((req) => updateExchangeSettings(req.user.id, req.body)));

// Loans
router.get('/loans', send((req) => ({ loans: listLoans(req.user.id, { status: req.query.status, cardId: req.query.card }) })));
router.get('/loans/summary', send((req) => loanSummary(req.user.id, req.query.deck)));
router.post('/loans', send((req) => createLoan(req.user.id, req.body)));
router.post('/loans/deck/:deckId', send((req) => lendDeck(req.user.id, Number(req.params.deckId), req.body)));
router.post('/loans/deck/:deckId/return', send((req) => returnDeckLoans(req.user.id, Number(req.params.deckId))));
router.post('/loans/:id/return', send((req) => returnLoan(req.user.id, req.params.id)));
router.patch('/loans/:id', send((req) => updateLoan(req.user.id, req.params.id, req.body)));
router.delete('/loans/:id', send((req) => deleteLoan(req.user.id, req.params.id)));

// Sell list and sales
router.get('/spares', send((req) => getSpares(req.user.id, { keep: req.query.keep ?? null })));
router.post('/sales', send((req) => markSold(req.user.id, req.body)));
router.get('/sales', send((req) => listSales(req.user.id, { limit: req.query.limit })));
router.patch('/sales/:id', send((req) => updateSale(req.user.id, req.params.id, req.body)));
router.delete('/sales/:id', send((req) => deleteSale(req.user.id, req.params.id)));

// Matching between users who opted in
router.get('/matches', send((req) => getMatches(req.user.id)));

// Trades
router.post('/trades/evaluate', send((req) => evaluateItems(req.user.id, Array.isArray(req.body.items) ? req.body.items : [], req.body.provider)));
router.post('/trades/resolve', send((req) => resolveLines(req.body.text, req.body.side)));
router.get('/owned', send((req) => ({ printings: searchOwned(req.user.id, req.query.q) })));
router.get('/trades', send((req) => ({ trades: listTrades(req.user.id) })));
router.post('/trades', send((req) => createTrade(req.user.id, req.body)));
router.get('/trades/:id', send((req) => getTrade(req.user.id, req.params.id)));
router.patch('/trades/:id', send((req) => updateTrade(req.user.id, req.params.id, req.body)));
router.delete('/trades/:id', send((req) => deleteTrade(req.user.id, req.params.id)));
router.post('/trades/:id/complete', send((req) => completeTrade(req.user.id, req.params.id)));

// Set completion
router.get('/sets', send((req) => getSetsCompletion(req.user.id, req.query)));
router.get('/sets/:code', send((req) => getSetCompletion(req.user.id, req.params.code, req.query)));
router.post('/sets/:code/shopping', send((req) => addMissingToShopping(req.user.id, req.params.code, req.body)));

export default router;
