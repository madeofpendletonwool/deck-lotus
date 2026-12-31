/**
 * The public page's data, of a tournament or of an event with its drafts. No sign-in: the token in the address is the credential, and a
 * phone that picked a name sends its own secret in X-Phone-Secret.
 *
 *   GET    /:token?v=       the tournament, or { same: true } when `v` is still the latest version
 *   PUT    /:token/me       { player }: pick a name for this phone
 *   DELETE /:token/me       let go of it
 *   POST   /:token/results  { id, round, opponent, score: [mine, theirs, draws], draft: in an event }
 *   POST   /:token/names    { name }: put a name on an event's list and pick it, while a cube vote lets players do that
 *   PUT    /:token/votes/:vote  { op, playing, ranks: [cube ids, best first], avoids: [cube ids] }: this phone's own ranking
 */
import express from 'express';
import { joinByName, letGoOfName, pickName, readLive, reportResult, voteOnCubes } from '../services/tournamentLiveService.js';
import { clientKey } from '../utils/clientKey.js';
import { slidingLimit } from '../utils/slidingLimit.js';

const router = express.Router();

// A whole venue shares one address, and without TRUST_PROXY everybody does. So guessing at tokens is
// limited by address, and use of a real one by the tournament. When a link is turned off, a whole room
// of phones asks for it once more: that has to fit.
const guesses = slidingLimit({ max: 300, windowMs: 60 * 1000 });
const reads = slidingLimit({ max: 1500, windowMs: 10 * 1000 });
const writes = slidingLimit({ max: 1000, windowMs: 60 * 1000 }); // a full room ranking cubes, a few changes each
const newNames = slidingLimit({ max: 100, windowMs: 60 * 1000 });
const phoneWrites = slidingLimit({ max: 30, windowMs: 60 * 1000 });

/** `limit`: a further limit for this link. */
const handle = (fn, write = false, limit = null) => (req, res) => {
  const { token } = req.params;
  const secret = String(req.get('x-phone-secret') || '');
  const refuse = (error) => {
    if (!error.statusCode) console.error('Live tournament:', error.stack);
    // `gone` tells the page the link itself is off, and not just some proxy's 404
    res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'Something went wrong on the server', ...(error.gone && { gone: true }) });
  };
  const slowDown = () => {
    res.set('Retry-After', '10');
    refuse(Object.assign(new Error('Too many requests. Try again in a moment'), { statusCode: 429 }));
  };
  try {
    const page = readLive(token, { v: req.query.v, secret }); // throws when the link is off
    if (write ? !writes(token) || !phoneWrites(secret) || (limit && !limit(token)) : !reads(token)) return slowDown();
    res.json(write ? fn(token, { ...req.body, ...(req.params.vote && { vote: req.params.vote }), secret, v: req.query.v }) : page);
  } catch (error) {
    if (error.gone && !guesses(clientKey(req))) return slowDown();
    refuse(error);
  }
};

router.get('/:token', handle());
router.put('/:token/me', handle(pickName, true));
router.delete('/:token/me', handle(letGoOfName, true));
router.post('/:token/results', handle(reportResult, true));
router.post('/:token/names', handle(joinByName, true, newNames));
router.put('/:token/votes/:vote', handle(voteOnCubes, true));

export default router;
