/**
 * Standalone tournaments. `data` is the tournament in the shape shared/tournament.js describes.
 * Change it with POST /:id/ops, whose operations are in shared/tournamentOps.js. Replacing the whole
 * of it with PUT needs the `rev` you read, and gets a 409 if it has changed since.
 *
 * `role` says who you are in it: 'owner', 'co' (co-organizer) or 'judge'. Who may do what is decided
 * in the services: accessTo in tournamentService.js, and the operations' own roles.
 *
 * A tournament can be a draft in an event, which is under /api/events. /:id/cube says which cube is played.
 *
 * The public page's link and the names players picked: /:id/share. Its data: routes/live.js. Helpers
 * and players' accounts: /:id/people, answered under /invitations. /link/:token is for players on the
 * public page who are signed in.
 */
import express from 'express';
import { authenticate, sessionOnly } from '../middleware/auth.js';
import {
  activityOf, changeCube, changeTournament, listTournaments, getTournament, createTournament, saveTournament, deleteTournament,
} from '../services/tournamentService.js';
import { tournamentShare } from '../services/tournamentLiveService.js';
import { forgetTournament, matchHistory, setPlayedDeck } from '../services/tournamentHistoryService.js';
import {
  answerInvitation, inTournament, linkFromPage, myInvitations, pageLink, unlinkFromPage,
} from '../services/tournamentPeopleService.js';

const router = express.Router();

const handle = (fn, status = 200) => (req, res, next) => {
  try {
    res.status(status).json(fn(req.user.id, req));
  } catch (error) {
    next(error);
  }
};
const id = (req) => parseInt(req.params.id, 10);
// Who else gets in is up to a person: an API key can't read or change it
const session = [authenticate, sessionOnly];

router.get('/', authenticate, handle((userId) => listTournaments(userId)));
router.post('/', authenticate, handle((userId, req) => createTournament(userId, req.body), 201));

// Your own matches, from tournaments where your account is linked to a player
router.get('/matches', authenticate, handle((userId) => matchHistory(userId)));
router.put('/matches/:key/deck', authenticate, handle((userId, req) => setPlayedDeck(userId, req.params.key, req.body)));
router.delete('/matches/:key', authenticate, handle((userId, req) => forgetTournament(userId, req.params.key)));

router.get('/invitations', ...session, handle((userId) => myInvitations(userId)));
router.post('/invitations/:id', ...session, handle((userId, req) => answerInvitation(userId, id(req), req.body)));

const secret = (req) => String(req.get('x-phone-secret') || '');
router.get('/link/:token', ...session, handle((userId, req) => pageLink(userId, req.params.token)));
router.put('/link/:token', ...session, handle((userId, req) => linkFromPage(userId, req.params.token, { player: req.body.player, secret: secret(req) })));
router.delete('/link/:token', ...session, handle((userId, req) => unlinkFromPage(userId, req.params.token)));

router.get('/:id', authenticate, handle((userId, req) => getTournament(userId, id(req))));
router.put('/:id', authenticate, handle((userId, req) => saveTournament(userId, id(req), req.body)));
router.delete('/:id', authenticate, handle((userId, req) => deleteTournament(userId, id(req))));
router.post('/:id/ops', authenticate, handle((userId, req) => changeTournament(userId, id(req), req.body)));
router.put('/:id/cube', authenticate, handle((userId, req) => changeCube(userId, id(req), req.body)));
router.get('/:id/activity', authenticate, handle((userId, req) => activityOf(userId, id(req), req.query.before)));

// The link lets anyone who has it report results
router.get('/:id/share', ...session, handle((userId, req) => tournamentShare.getShare(userId, id(req))));
router.put('/:id/share', ...session, handle((userId, req) => tournamentShare.setShare(userId, id(req), req.body)));
router.delete('/:id/share/names/:player', ...session, handle((userId, req) => tournamentShare.freeName(userId, id(req), Number(req.params.player))));

router.get('/:id/people', ...session, handle((userId, req) => inTournament.getPeople(userId, id(req))));
router.post('/:id/people', ...session, handle((userId, req) => inTournament.invite(userId, id(req), req.body)));
router.delete('/:id/people/me', ...session, handle((userId, req) => inTournament.leave(userId, id(req))));
router.put('/:id/people/:person', ...session, handle((userId, req) => inTournament.changeHelper(userId, id(req), Number(req.params.person), req.body)));
router.delete('/:id/people/:person', ...session, handle((userId, req) => inTournament.removePerson(userId, id(req), Number(req.params.person))));

export default router;
