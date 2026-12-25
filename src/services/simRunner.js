/**
 * Client for the simulation runner (phase-sim/server.js documents its API). Errors carry a
 * `statusCode`: 503 when the runner can't be reached, otherwise what it answered.
 */
import { phaseConfig } from '../utils/phaseConfig.js';

const TIMEOUT_MS = 10_000;
const INFO_MS = 15_000;
const FEEDS_MS = 10 * 60_000;

const fail = (message, statusCode) => Object.assign(new Error(message), { statusCode });

async function call(path, options = {}, again = !options.method) {
  const { simUrl, simToken } = phaseConfig();
  if (!simUrl) throw fail('Simulations are not set up', 503);
  let res;
  let body;
  try {
    res = await fetch(simUrl + path, {
      ...options,
      headers: { ...(simToken ? { Authorization: `Bearer ${simToken}` } : {}), ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    body = await res.json().catch(() => null);
  } catch {
    // Reads get a second try: a busy moment here can outlast the timeout with the runner fine
    if (again) return call(path, options, false);
    throw fail('The simulation runner isn’t answering. Check that phase-sim is running.', 503);
  }
  if (res.ok && body) return body;
  if (res.status === 401) throw fail('The simulation runner refused our token. PHASE_SIM_TOKEN must be the same on both sides.', 503);
  // A 404 without our JSON is some other server at that address
  if (res.status === 404 && body?.error === 'Not found') throw fail('The runner doesn’t have that job', 404);
  if ([400, 413, 429].includes(res.status) && body?.error) throw fail(body.error, res.status);
  throw fail(body?.error || `The simulation runner answered with an error (${res.status})`, 503);
}

const cached = (ms, load) => {
  let value;
  let at = 0;
  return async () => {
    if (!value || Date.now() - at > ms) {
      value = await load();
      at = Date.now();
    }
    return value;
  };
};

export const runnerInfo = cached(INFO_MS, () => call('/info'));
export const runnerFeeds = cached(FEEDS_MS, () => call('/feeds'));
export const submitJob = (job) => call('/jobs', { method: 'POST', body: JSON.stringify(job) });
export const readJob = (id, since) => call(`/jobs/${id}?since=${since}`);
export const cancelJob = (id) => call(`/jobs/${id}`, { method: 'DELETE' });
