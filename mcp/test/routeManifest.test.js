/**
 * Every API route must be classified for MCP: exposed (read or full) or excluded with a reason.
 * A failure here usually means a new endpoint was added: add it to mcp/src/routeManifest.js.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { serverRoutes } from './serverRoutes.js';
import { ROUTES, EXCLUDED_PREFIXES, matchRoute, exclusionReason } from '../src/routeManifest.js';
import { MCP_READ_ONLY_POSTS } from '../../shared/mcp.js';

const routes = serverRoutes();
const classified = new Map(ROUTES.map(([key, access]) => [key, access]));
const underExcludedPrefix = (key) => EXCLUDED_PREFIXES.some((p) => key.split(' ')[1].startsWith(p.prefix));

test('found the API routes', () => {
  assert.ok(routes.size > 200, `only found ${routes.size}`);
});

test('every API route is classified for MCP', () => {
  const missing = [...routes].filter((key) => !classified.has(key) && !underExcludedPrefix(key));
  assert.deepEqual(missing, [], `Classify these in mcp/src/routeManifest.js (read, full or exclude):\n${missing.join('\n')}`);
});

test('every classified route still exists', () => {
  const stale = [...classified.keys()].filter((key) => !routes.has(key));
  assert.deepEqual(stale, [], `These routes are gone; remove them from mcp/src/routeManifest.js:\n${stale.join('\n')}`);
});

test('no route is listed twice', () => {
  assert.equal(classified.size, ROUTES.length);
});

test('access values are read, full or an exclusion with a reason', () => {
  for (const [key, access, description] of ROUTES) {
    if (typeof access === 'string') {
      assert.ok(['read', 'full'].includes(access), key);
      assert.ok(description && description.length > 5, `${key} needs a description`);
    } else {
      assert.ok(access?.exclude?.length > 5, `${key} needs an exclusion reason`);
    }
  }
});

test('GETs are never full-only, and read POSTs match the API allowlist', () => {
  for (const [key, access] of ROUTES) {
    const [method, path] = key.split(' ');
    if (method === 'GET') assert.notEqual(access, 'full', `${key}: a GET only reads, mark it read`);
    if (access === 'read' && method !== 'GET') {
      assert.ok(MCP_READ_ONLY_POSTS.includes(path), `${key} is read but not in MCP_READ_ONLY_POSTS (shared/mcp.js)`);
      assert.equal(method, 'POST', key);
    }
  }
  for (const path of MCP_READ_ONLY_POSTS) {
    assert.equal(classified.get(`POST ${path}`), 'read', `POST ${path} is in MCP_READ_ONLY_POSTS but not read in the manifest`);
  }
});

test('admin and account routes are never exposed', () => {
  for (const key of routes) {
    if (/ \/api\/(admin|auth|mcp)\//.test(key)) assert.ok(underExcludedPrefix(key), key);
  }
  assert.equal(matchRoute('GET', '/api/admin/users'), null);
  assert.match(exclusionReason('GET', '/api/admin/users'), /never/);
});

test('matchRoute prefers literal segments and ignores query strings', () => {
  assert.equal(matchRoute('GET', '/api/decks/collection-summary').path, '/api/decks/collection-summary');
  assert.equal(matchRoute('GET', '/api/decks/12').path, '/api/decks/:id');
  assert.equal(matchRoute('GET', '/api/cards/search?q=bolt').path, '/api/cards/search');
  assert.equal(matchRoute('DELETE', '/api/cards/search'), null);
  assert.equal(matchRoute('POST', '/api/price-monitoring/check-now'), null);
  assert.ok(exclusionReason('POST', '/api/price-monitoring/check-now'));
});
