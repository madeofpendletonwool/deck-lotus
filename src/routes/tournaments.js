/**
 * Standalone Swiss tournaments. `data` is the tournament in the shape shared/tournament.js
 * describes; send back the `rev` you read when saving, or get a 409 if it has changed since.
 */
import express from 'express';
import { authenticate } from '../middleware/auth.js';
import { listTournaments, getTournament, createTournament, saveTournament, deleteTournament } from '../services/tournamentService.js';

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

export default router;
