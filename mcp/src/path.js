/**
 * Guard for every path the sidecar sends to the API.
 *
 * routeManifest.js decides what an assistant may call by reading the path as written, but fetch
 * then normalises it: "\" becomes "/" and "." / ".." segments (also as %2e) are resolved. So
 * "/api/decks/1/cards/x\..\..\..\auth\api-keys\5" looks like a deck row and arrives as
 * /api/auth/api-keys/5. Rejecting anything that would change on the way keeps the manifest's
 * answer and the route the API sees the same.
 */

/** The path without its query string, or throws when it isn't a plain /api/ path. */
export function assertSafePath(path) {
  const raw = String(path ?? '').trim();
  if (!raw.startsWith('/api/')) throw new Error('path must start with /api/');
  // eslint-disable-next-line no-control-regex
  if (/[\\#\u0000-\u001f\u007f]/.test(raw.split('?')[0])) throw new Error('path cannot contain backslashes, # or control characters');
  for (const segment of raw.split('?')[0].split('/').slice(1)) {
    let decoded;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      throw new Error('path has a malformed % escape');
    }
    // An encoded / (%2F, as in "Fire // Ice") stays inside its segment, so it is fine
    if (decoded === '.' || decoded === '..') throw new Error('path cannot contain . or .. segments');
  }
  return raw;
}
