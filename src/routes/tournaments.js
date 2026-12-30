/**
 * Standalone Swiss tournaments. `data` is the tournament in the shape shared/tournament.js describes.
 * Change it with POST /:id/ops, whose operations are in shared/tournamentOps.js. Replacing the whole
 * of it with PUT needs the `rev` you read, and gets a 409 if it has changed since.
 *
 * The public page's link and the names players picked: /:id/share. Its data: routes/live.js.
 */
import express from 'express';
import { authenticate, sessionOnly } from '../middleware/auth.js';
import {
  changeTournament, listTournaments, getTournament, createTournament, saveTournament, deleteTournament,
} from '../services/tournamentService.js';
import { freeName, getShare, setShare } from '../services/tournamentLiveService.js';

const router = express.Router();

const handle = (fn, status = 200) => (req, res, next) => {
  try {
    res.status(status).json(fn(req.user.id, req));
  } catch (error) {
    next(error);
  }
};
const id = (req) => parseInt(req.params.id, 10);

router.get('/', authenticate, handle((userId) => listTournaments(userId)));
router.post('/', authenticate, handle((userId, req) => createTournament(userId, req.body), 201));
router.get('/:id', authenticate, handle((userId, req) => getTournament(userId, id(req))));
router.put('/:id', authenticate, handle((userId, req) => saveTournament(userId, id(req), req.body)));
router.delete('/:id', authenticate, handle((userId, req) => deleteTournament(userId, id(req))));
router.post('/:id/ops', authenticate, handle((userId, req) => changeTournament(userId, id(req), req.body)));

// The link lets anyone who has it report results, so an API key can't read or change it
router.get('/:id/share', authenticate, sessionOnly, handle((userId, req) => getShare(userId, id(req))));
router.put('/:id/share', authenticate, sessionOnly, handle((userId, req) => setShare(userId, id(req), req.body)));
router.delete('/:id/share/names/:player', authenticate, sessionOnly, handle((userId, req) => freeName(userId, id(req), Number(req.params.player))));

export default router;
