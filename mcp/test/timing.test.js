import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeRpc, formatTiming, slowThreshold, timingEnabled } from '../src/timing.js';
import { timedApiRequest } from '../src/api.js';

test('describeRpc names the method, the tool, and batches', () => {
  assert.equal(describeRpc({ jsonrpc: '2.0', method: 'tools/list', id: 1 }), 'tools/list');
  assert.equal(describeRpc({ method: 'tools/call', params: { name: 'edit_deck' } }), 'tools/call edit_deck');
  assert.equal(describeRpc([{ method: 'initialize' }, { method: 'notifications/initialized' }]), 'batch[initialize, notifications/initialized]');
  assert.equal(describeRpc(undefined), '?');
});

test('formatTiming splits the total into auth, api and the rest', () => {
  const line = formatTiming({
    rpc: 'tools/call get_deck', user: 'alice', totalMs: 412, authMs: 7,
    calls: [{ method: 'GET', path: '/api/decks/3', ms: 300, status: 'ok' }, { method: 'GET', path: '/api/decks/3/stats', ms: 95, status: 404 }],
  });
  assert.equal(line, 'mcp tools/call get_deck user=alice 412ms (auth 7ms, api 2 calls 395ms, mcp 10ms) | GET /api/decks/3 300ms, GET /api/decks/3/stats 95ms [404]');
});

test('formatTiming flags slow requests, HTTP errors and long call lists', () => {
  const calls = Array.from({ length: 10 }, (_, i) => ({ method: 'GET', path: `/api/cards/${i}`, ms: 10, status: 'ok' }));
  const line = formatTiming({ rpc: 'tools/call check_decklist', totalMs: 2500, authMs: 5, calls, status: 500 });
  assert.match(line, /^SLOW mcp tools\/call check_decklist 2500ms/);
  assert.match(line, / http=500 /);
  assert.match(line, /\+2 more$/);
  assert.equal(formatTiming({ rpc: 'tools/list', totalMs: 3, authMs: 2 }), 'mcp tools/list 3ms (auth 2ms, mcp 1ms)');
});

test('timing can be turned off and the slow threshold set', () => {
  assert.equal(timingEnabled({}), true);
  assert.equal(timingEnabled({ MCP_TIMING_LOG: 'off' }), false);
  assert.equal(timingEnabled({ MCP_TIMING_LOG: 'false' }), false);
  assert.equal(slowThreshold({}), 2000);
  assert.equal(slowThreshold({ MCP_SLOW_MS: '500' }), 500);
  assert.equal(slowThreshold({ MCP_SLOW_MS: 'x' }), 2000);
});

test('timedApiRequest records a failed call with its status, query string dropped', async () => {
  const calls = [];
  await assert.rejects(timedApiRequest(calls, 'tok', 'GET', '/api/../x?q=1', { secret: 'test' }));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/api/../x');
  assert.equal(calls[0].status, 'error');
});
