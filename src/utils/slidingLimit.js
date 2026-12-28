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
