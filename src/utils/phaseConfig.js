/**
 * Phase (https://github.com/phase-rs/phase) is an optional, self-hosted Magic client and rules
 * engine. Everything Deck Lotus does with it is switched on by environment variables, and stays
 * invisible without them:
 *
 *   PHASE_URL         where your browser opens Phase. The master switch: unset means no Phase anywhere.
 *   PHASE_SERVER_URL  the phase-server Deck Lotus can reach, for its version and health. Optional.
 *   PHASE_SIM_URL     the simulation runner Deck Lotus can reach. Unset hides only simulations.
 *   PHASE_SIM_TOKEN   shared secret sent to the runner as a bearer token.
 *   PHASE_COVERAGE_URL  Phase's card support report (coverage-data.json). Defaults to the published
 *                     one; set it to use the report of a Phase you built yourself.
 *
 * Read on each call, so tests can pass their own env.
 */

const COVERAGE_URL = 'https://data.phase-rs.dev/coverage-data.json';

/** An http(s) address without its trailing slash, or null when unset or not an address. */
export function cleanUrl(value) {
  const s = String(value ?? '').trim();
  if (!s) return null;
  try {
    const url = new URL(s);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

export function phaseConfig(env = process.env) {
  const url = cleanUrl(env.PHASE_URL);
  const enabled = !!url;
  const simUrl = enabled ? cleanUrl(env.PHASE_SIM_URL) : null;
  return {
    enabled,
    url,
    serverUrl: enabled ? cleanUrl(env.PHASE_SERVER_URL) : null,
    coverageUrl: enabled ? cleanUrl(env.PHASE_COVERAGE_URL) || COVERAGE_URL : null,
    simUrl,
    simToken: simUrl ? String(env.PHASE_SIM_TOKEN ?? '').trim() || null : null,
  };
}

/** What the browser may know: which features to show, never internal addresses or the token. */
export function publicPhaseStatus(config = phaseConfig()) {
  if (!config.enabled) return { enabled: false };
  return { enabled: true, url: config.url, features: { simulations: !!config.simUrl } };
}

/** Names of variables that are set but unusable, for a startup warning. */
export function phaseConfigProblems(env = process.env) {
  const problems = ['PHASE_URL', 'PHASE_SERVER_URL', 'PHASE_SIM_URL', 'PHASE_COVERAGE_URL']
    .filter((name) => String(env[name] ?? '').trim() && !cleanUrl(env[name]))
    .map((name) => `${name} is not an http(s) address, so it is ignored`);
  if (!cleanUrl(env.PHASE_URL) && (cleanUrl(env.PHASE_SIM_URL) || cleanUrl(env.PHASE_SERVER_URL))) {
    problems.push('PHASE_URL is not set, so every Phase feature stays off');
  }
  return problems;
}
