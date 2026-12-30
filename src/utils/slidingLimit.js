/**
 * A small in-memory rate limit for the few routes that need no sign-in: at most `max` calls per key
 * in any `windowMs`. Resets with the server, which is fine for a self-hosted app.
 */
export function slidingLimit({ max, windowMs, maxKeys = 5000 }) {
  const calls = new Map();
  return (key, now = Date.now()) => {
    const recent = (calls.get(key) || []).filter((t) => t > now - windowMs);
    const allowed = recent.length < max;
    if (allowed) recent.push(now);
    // Re-inserting keeps the busiest keys at the end, so the ones dropped are the quietest
    calls.delete(key);
    calls.set(key, recent);
    if (calls.size > maxKeys) calls.delete(calls.keys().next().value);
    return allowed;
  };
}

/**
 * For guessable things: runs `check`, and after `max` failures (a 400 or 401) for a key makes it
 * wait out the window. An attempt counts before it is checked, so sending many at once doesn't get
 * past it. Success clears the count.
 */
export function attemptLimit({ max, windowMs, message, maxKeys = 10000 }) {
  const tries = new Map(); // key -> { n, until }
  return async (key, check) => {
    const now = Date.now();
    let entry = tries.get(key);
    if (!entry || entry.until <= now) entry = { n: 0, until: now + windowMs };
    if (entry.n >= max) throw Object.assign(new Error(message), { statusCode: 429 });
    entry.n++;
    if (entry.n === max) entry.until = now + windowMs; // the wait starts at the last try
    tries.delete(key);
    tries.set(key, entry);
    if (tries.size > maxKeys) tries.delete(tries.keys().next().value);
    try {
      const result = await check();
      tries.delete(key);
      return result;
    } catch (error) {
      if (![400, 401].includes(error.statusCode)) entry.n--;
      throw error;
    }
  };
}
