/**
 * Calls the Deck Lotus API for one MCP request, as the user whose MCP token came with it.
 *
 * Every call carries the internal secret (proof it comes from this sidecar) and the user's MCP
 * token (who it is for). The secret comes from MCP_INTERNAL_SECRET, or from the file the API
 * writes beside its database, mounted read-only here (MCP_SECRET_FILE, default
 * /data/mcp-internal.secret). It is read lazily, so the sidecar can start before the API has
 * written it.
 */
import { readFileSync } from 'fs';
import { assertSafePath } from './path.js';

export const API_URL = (process.env.DECK_LOTUS_API_URL || 'http://deck-lotus:3000').replace(/\/+$/, '');
const SECRET_FILE = process.env.MCP_SECRET_FILE || '/data/mcp-internal.secret';
const TIMEOUT_MS = Number(process.env.MCP_API_TIMEOUT_MS) || 60_000;

let secret = String(process.env.MCP_INTERNAL_SECRET || '').trim() || null;

export function internalSecret() {
  if (secret) return secret;
  try {
    secret = readFileSync(SECRET_FILE, 'utf8').trim() || null;
  } catch {
    secret = null;
  }
  return secret;
}

/** An error whose message is fit to show the assistant as is. */
export class ApiError extends Error {
  constructor(message, status = 0, body = null) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

function friendly(status, body) {
  const msg = body?.error || body?.message || (typeof body === 'string' ? body.slice(0, 300) : '');
  if (status === 401) return `Not authorised: ${msg || 'the MCP token was not accepted'}. Check Settings → MCP server in Deck Lotus.`;
  if (status === 403) return msg || 'Not allowed with this MCP token.';
  if (status === 404) return msg || 'Not found.';
  if (status === 503) return msg || 'Deck Lotus is updating card data. Try again in a minute or two.';
  return msg || `Deck Lotus answered ${status}.`;
}

/**
 * One API call. path may include a query string; query is merged in.
 * @returns parsed JSON (or text)
 */
export async function apiRequest(token, method, path, { query, body, secret: overrideSecret, priceSource } = {}) {
  const key = overrideSecret ?? internalSecret();
  if (!key) {
    throw new ApiError('The MCP server cannot read the internal secret yet. Is the Deck Lotus API running and sharing its data volume?', 503);
  }
  const url = new URL(`${API_URL}${assertSafePath(path)}`);
  for (const [k, v] of Object.entries(query || {})) {
    if (v === undefined || v === null || v === '') continue;
    url.searchParams.set(k, Array.isArray(v) ? v.join(',') : String(v));
  }
  const headers = { Accept: 'application/json', 'X-MCP-Secret': key, 'User-Agent': 'deck-lotus-mcp' };
  if (token) headers['X-MCP-Token'] = token;
  if (priceSource) headers['X-Price-Source'] = priceSource;
  const init = { method, headers, signal: AbortSignal.timeout(TIMEOUT_MS) };
  if (body !== undefined && !['GET', 'HEAD'].includes(method)) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  let res;
  try {
    res = await fetch(url, init);
  } catch (error) {
    if (error.name === 'TimeoutError') throw new ApiError(`Deck Lotus took longer than ${TIMEOUT_MS / 1000}s to answer.`, 504);
    // Connection refused: the API is starting, which includes the first-boot card import
    throw new ApiError('Deck Lotus is not reachable. It may be starting up or still importing card data; try again in a few minutes.', 503);
  }
  const text = await res.text();
  let data = text;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    // A stale secret (the API regenerated it): read it again next time
    if (res.status === 401 && /internal secret/i.test(data?.error || '')) secret = String(process.env.MCP_INTERNAL_SECRET || '').trim() || null;
    throw new ApiError(friendly(res.status, data), res.status, data);
  }
  return data;
}

/**
 * apiRequest, timed: when calls is an array, each call adds { method, path, ms, status } to it
 * (path without its query string), for the per-request timing log in server.js.
 */
export async function timedApiRequest(calls, token, method, path, opts) {
  if (!calls) return apiRequest(token, method, path, opts);
  const started = performance.now();
  let status = 'ok';
  try {
    return await apiRequest(token, method, path, opts);
  } catch (error) {
    status = error.status || 'error';
    throw error;
  } finally {
    calls.push({ method, path: String(path ?? '').split('?')[0], ms: performance.now() - started, status });
  }
}

/**
 * A client bound to one token. calls (optional) collects the timing of every API call it makes;
 * priceSource is the account's, so prices come in the currency the instructions name.
 */
export function apiFor(token, calls = null, priceSource = undefined) {
  const call = (method, path, opts) => timedApiRequest(calls, token, method, path, { ...opts, priceSource });
  return {
    get: (path, query) => call('GET', path, { query }),
    post: (path, body, query) => call('POST', path, { body, query }),
    put: (path, body) => call('PUT', path, { body }),
    patch: (path, body) => call('PATCH', path, { body }),
    del: (path, query) => call('DELETE', path, { query }),
    request: (method, path, opts) => call(method, path, opts),
  };
}
