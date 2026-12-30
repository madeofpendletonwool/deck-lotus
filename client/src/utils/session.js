/**
 * What this browser keeps about the person using it. Preferences (layouts, sort orders) stay;
 * their game, players, print queue and shopping ticks don't pass to the next person who signs in.
 */
import { QUEUE_KEY } from './gameQueue.js';

const OWNER_KEY = 'dataOwner';
const PERSONAL = [
  /^lifeCounter\.(table|setup|decks|logged|me|opponents|seen)$/, /^print(Queue|Title|CustomBack)$/,
  /^shopping:checked/, /^pull-list:/,
];

export function forgetPersonalData(storage = localStorage) {
  const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i));
  for (const key of keys) if (PERSONAL.some((p) => p.test(key))) storage.removeItem(key);
}

/**
 * Someone signed in. If the last person here was somebody else, clear what they left (games waiting
 * to be logged are set aside until they're back) and return true: the page needs a reload.
 */
export function claimBrowser(userId, storage = localStorage) {
  const last = storage.getItem(OWNER_KEY);
  storage.setItem(OWNER_KEY, String(userId));
  if (!last || last === String(userId)) return false;
  const waiting = storage.getItem(QUEUE_KEY);
  if (waiting) storage.setItem(`${QUEUE_KEY}:${last}`, waiting);
  const mine = storage.getItem(`${QUEUE_KEY}:${userId}`);
  if (mine) storage.setItem(QUEUE_KEY, mine);
  else storage.removeItem(QUEUE_KEY);
  storage.removeItem(`${QUEUE_KEY}:${userId}`);
  forgetPersonalData(storage);
  return true;
}
