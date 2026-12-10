import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { ALL_ENDPOINTS, curlFor, examplePath } from './apiCatalog.js';

const root = new URL('../../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');

/** Every route the server registers, as "METHOD /full/path". */
function serverRoutes() {
  const server = read('src/server.js');
  const files = new Map([...server.matchAll(/import (\w+) from '\.\/routes\/([\w-]+)\.js'/g)].map((m) => [m[1], m[2]]));
  const routes = new Set();
  for (const [, prefix, name] of server.matchAll(/app\.use\('([^']+)', (\w+)\)/g)) {
    if (!files.has(name)) continue;
    const src = read(`src/routes/${files.get(name)}.js`);
    for (const [, method, path] of src.matchAll(/router\.(get|post|put|delete)\('([^']+)'/g)) {
      routes.add(`${method.toUpperCase()} ${prefix}${path === '/' ? '' : path}`);
    }
  }
  return routes;
}

test('every documented endpoint is a real route', () => {
  const routes = serverRoutes();
  assert.ok(routes.size > 50, 'found the routes');
  for (const e of ALL_ENDPOINTS) {
    assert.ok(routes.has(`${e.method} ${e.path}`), `${e.method} ${e.path} is not registered`);
  }
});

test('every :param in a documented path has an example value', () => {
  for (const e of ALL_ENDPOINTS) assert.doesNotMatch(examplePath(e), /:\w+/, e.path);
});

test('curl examples carry the key header, method and JSON body', () => {
  const post = ALL_ENDPOINTS.find((e) => e.path === '/api/inventory/bulk-add');
  const cmd = curlFor(post, { baseUrl: 'https://mtg.example.com/', key: 'KEY' });
  assert.match(cmd, /^curl/);
  assert.match(cmd, /-X POST/);
  assert.match(cmd, /-H "X-API-Key: KEY"/);
  assert.match(cmd, /-d '\{"items":/);
  assert.match(cmd, /"https:\/\/mtg\.example\.com\/api\/inventory\/bulk-add"$/);
  const get = curlFor(ALL_ENDPOINTS.find((e) => e.path === '/api/cards/search'));
  assert.doesNotMatch(get, /-X GET/);
  assert.match(get, /\/api\/cards\/search\?q=lightning%20bolt&limit=10"$/);
});

test('single quotes in bodies are escaped for the shell', () => {
  const cmd = curlFor({ method: 'POST', path: '/x', body: { name: "Urza's Saga" } });
  assert.match(cmd, /Urza'\\''s Saga/);
});
