/** The account's price source goes with every call, and the tools name its currency. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const seen = [];
const api = http.createServer((req, res) => { seen.push(req.headers['x-price-source']); res.end('{}'); });
await new Promise((done) => { api.listen(0, '127.0.0.1', done); });
after(() => api.close());
process.env.DECK_LOTUS_API_URL = `http://127.0.0.1:${api.address().port}`;
process.env.MCP_INTERNAL_SECRET = 'test-secret';
const { apiFor } = await import('../src/api.js');
const { registerTools } = await import('../src/tools.js');

test('calls name the account\'s source, and none when the server doesn\'t know it', async () => {
  const mine = apiFor('token', null, 'cardmarket');
  await mine.get('/api/shopping', { deckIds: 1 });
  await mine.request('POST', '/api/wants', { body: {} });
  await apiFor('token').get('/api/shopping');
  assert.deepEqual(seen, ['cardmarket', 'cardmarket', undefined]);
});

test('a price watch asks for the account\'s currency', () => {
  const describe = (currency) => {
    let config;
    registerTools({ registerTool: (name, c) => { if (name === 'add_price_watch') config = c; } }, { api: {}, scope: 'full', currency });
    return config.inputSchema.max_price.description;
  };
  assert.match(describe('EUR'), /\(EUR\)/);
  assert.match(describe(undefined), /\(USD\)/);
});
