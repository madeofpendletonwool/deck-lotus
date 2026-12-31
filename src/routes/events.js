/**
 * Events: several drafts with one list of players. A draft is a tournament: its matches, rounds and clock
 * are changed with POST /api/tournaments/:id/ops like any other. What is here is what the drafts share.
 *
 * `role` says who you are: 'owner', 'co' (co-organizer) or 'judge', in the event and in each of its drafts.
 * Changes answer with the whole event as it is now, and `v` is its version.
 */
import express from 'express';
import { authenticate, sessionOnly } from '../middleware/auth.js';
import {
  addDraft, addPlayers, changeDraft, changeEvent, changePlayer, createEvent, deleteEvent, eventActivity, getEvent, listEvents, mergePlayer, moveIn, moveOut, removePlayer,
} from '../services/eventService.js';
import { addVote, changeStaging, changeVote, changeVoter, deleteVote, moveSeat, publishPods, signUp, startPods, unpublishPods } from '../services/cubeVoteService.js';
import { eventShare } from '../services/tournamentLiveService.js';
import { inEvent } from '../services/tournamentPeopleService.js';

const router = express.Router();

const handle = (fn, status = 200) => (req, res, next) => {
  try {
    res.status(status).json(fn(req.user.id, req));
  } catch (error) {
    next(error);
  }
};
const number = (v) => parseInt(v, 10);
const id = (req) => number(req.params.id);
// Who else gets in is up to a person: an API key can't read or change it
const session = [authenticate, sessionOnly];

router.get('/', authenticate, handle((userId) => listEvents(userId)));
router.post('/', authenticate, handle((userId, req) => createEvent(userId, req.body), 201));
router.get('/:id', authenticate, handle((userId, req) => getEvent(userId, id(req), { v: req.query.v })));
router.put('/:id', authenticate, handle((userId, req) => changeEvent(userId, id(req), req.body)));
router.delete('/:id', authenticate, handle((userId, req) => deleteEvent(userId, id(req), { keepDrafts: req.query.drafts === 'keep' })));
router.get('/:id/activity', authenticate, handle((userId, req) => eventActivity(userId, id(req), req.query.before)));

router.post('/:id/players', authenticate, handle((userId, req) => addPlayers(userId, id(req), req.body)));
router.put('/:id/players/:player', authenticate, handle((userId, req) => changePlayer(userId, id(req), number(req.params.player), req.body)));
router.delete('/:id/players/:player', authenticate, handle((userId, req) => removePlayer(userId, id(req), number(req.params.player))));
router.post('/:id/players/:player/merge', authenticate, handle((userId, req) => mergePlayer(userId, id(req), number(req.params.player), req.body)));

router.post('/:id/drafts', authenticate, handle((userId, req) => addDraft(userId, id(req), req.body), 201));
router.put('/:id/drafts/:draft', authenticate, handle((userId, req) => changeDraft(userId, id(req), number(req.params.draft), req.body)));
router.post('/:id/drafts/:draft/in', authenticate, handle((userId, req) => moveIn(userId, id(req), number(req.params.draft), req.body)));
router.post('/:id/drafts/:draft/out', authenticate, handle((userId, req) => moveOut(userId, id(req), number(req.params.draft), req.body)));

// Players rank the cubes for a time slot, and pods are made by it
const vote = (req) => number(req.params.vote);
router.post('/:id/votes', authenticate, handle((userId, req) => addVote(userId, id(req), req.body), 201));
router.put('/:id/votes/:vote', authenticate, handle((userId, req) => changeVote(userId, id(req), vote(req), req.body)));
router.delete('/:id/votes/:vote', authenticate, handle((userId, req) => deleteVote(userId, id(req), vote(req))));
router.post('/:id/votes/:vote/people', authenticate, handle((userId, req) => signUp(userId, id(req), vote(req), req.body)));
router.put('/:id/votes/:vote/people/:player', authenticate, handle((userId, req) => changeVoter(userId, id(req), vote(req), number(req.params.player), req.body)));
router.post('/:id/votes/:vote/pods', authenticate, handle((userId, req) => changeStaging(userId, id(req), vote(req), req.body)));
router.post('/:id/votes/:vote/publish', authenticate, handle((userId, req) => publishPods(userId, id(req), vote(req), req.body)));
router.delete('/:id/votes/:vote/publish', authenticate, handle((userId, req) => unpublishPods(userId, id(req), vote(req))));
router.post('/:id/votes/:vote/seat', authenticate, handle((userId, req) => moveSeat(userId, id(req), vote(req), req.body)));
router.post('/:id/votes/:vote/start', authenticate, handle((userId, req) => startPods(userId, id(req), vote(req), req.body)));

// The link lets anyone who has it report results
router.get('/:id/share', ...session, handle((userId, req) => eventShare.getShare(userId, id(req))));
router.put('/:id/share', ...session, handle((userId, req) => eventShare.setShare(userId, id(req), req.body)));
router.delete('/:id/share/names/:player', ...session, handle((userId, req) => eventShare.freeName(userId, id(req), number(req.params.player))));

router.get('/:id/people', ...session, handle((userId, req) => inEvent.getPeople(userId, id(req))));
router.post('/:id/people', ...session, handle((userId, req) => inEvent.invite(userId, id(req), req.body)));
router.delete('/:id/people/me', ...session, handle((userId, req) => inEvent.leave(userId, id(req))));
router.put('/:id/people/:person', ...session, handle((userId, req) => inEvent.changeHelper(userId, id(req), number(req.params.person), req.body)));
router.delete('/:id/people/:person', ...session, handle((userId, req) => inEvent.removePerson(userId, id(req), number(req.params.person))));

export default router;
