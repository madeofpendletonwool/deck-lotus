import express from 'express';
import { authenticate } from '../middleware/auth.js';
import {
  listChannels,
  createChannel,
  updateChannel,
  deleteChannel,
  rotateSecret,
  getDeliveries,
  sendTest,
  privateTargetsAllowed,
  CHANNEL_KINDS,
} from '../services/notificationChannelService.js';
import { EVENT_TYPES } from '../../shared/notificationEvents.js';

const router = express.Router();

const handle = (fn) => async (req, res, next) => {
  try {
    res.json(await fn(req));
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/notifications/events
 * The event catalog: every type a channel can subscribe to, with an example payload
 */
router.get('/events', authenticate, handle(() => ({
  events: EVENT_TYPES,
  kinds: CHANNEL_KINDS,
  allowPrivateTargets: privateTargetsAllowed(),
})));

/** GET /api/notifications/channels */
router.get('/channels', authenticate, handle((req) => ({ channels: listChannels(req.user.id) })));

/**
 * POST /api/notifications/channels  { kind, name, config, event_types }
 * A webhook's signing secret comes back in this response only.
 */
router.post('/channels', authenticate, async (req, res, next) => {
  try {
    res.status(201).json(createChannel(req.user.id, req.body));
  } catch (error) {
    next(error);
  }
});

/** PUT /api/notifications/channels/:id  { name?, config?, event_types?, enabled? } */
router.put('/channels/:id', authenticate, handle((req) => ({ channel: updateChannel(req.user.id, req.params.id, req.body) })));

/** DELETE /api/notifications/channels/:id */
router.delete('/channels/:id', authenticate, handle((req) => {
  deleteChannel(req.user.id, req.params.id);
  return { message: 'Channel deleted' };
}));

/** POST /api/notifications/channels/:id/test  Send a test.ping now and report the result */
router.post('/channels/:id/test', authenticate, handle((req) => sendTest(req.user.id, req.params.id)));

/** POST /api/notifications/channels/:id/rotate-secret  New signing secret for a webhook (shown once) */
router.post('/channels/:id/rotate-secret', authenticate, handle((req) => rotateSecret(req.user.id, req.params.id)));

/** GET /api/notifications/channels/:id/deliveries  The last 50 deliveries */
router.get('/channels/:id/deliveries', authenticate, handle((req) => ({ deliveries: getDeliveries(req.user.id, req.params.id) })));

export default router;
