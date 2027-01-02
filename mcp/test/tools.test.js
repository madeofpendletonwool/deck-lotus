/** What the tools send to the API, and what they do when it says no. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerTools } from '../src/tools.js';

/** Call a tool against a fake API; answer(method, path, query or body) gives each answer. Defaults are filled in as the SDK would. */
async function run(name, args, answer) {
  const tools = {};
  const calls = [];
  const call = async (method, path, data) => { calls.push({ method, path, data }); return answer(method, path, data); };
  const api = {
    get: (path, query) => call('GET', path, query),
    post: (path, body) => call('POST', path, body),
    request: (method, path, { body } = {}) => call(method, path, body),
  };
  registerTools({ registerTool: (n, config, handler) => { tools[n] = { config, handler }; } }, { api, scope: 'full' });
  const filled = Object.fromEntries(Object.entries(tools[name].config.inputSchema).map(([key, schema]) => [key, schema.parse(args[key])]));
  const result = await tools[name].handler(filled);
  return { calls, result, text: result.content[0].text };
}

test('search_collection asks for free and in-deck cards in the API\'s own words', async () => {
  for (const [asked, sent] of [[undefined, 'all'], ['free', 'available'], ['in-decks', 'in_decks']]) {
    const { calls } = await run('search_collection', { availability: asked }, () => ({ cards: [] }));
    assert.equal(calls[0].data.availability, sent);
  }
});

test('search_collection only offers finishes the API can filter by', async () => {
  await assert.rejects(run('search_collection', { finish: 'etched' }, () => ({ cards: [] })));
});

test('search_cards finds a name in another language when no English name matches', async () => {
  const bolt = { id: 7, name: 'Lightning Bolt' };
  const answer = (method, path) => (path === '/api/cards/search' ? { cards: [bolt] } : { cards: [], total: 0 });
  const { calls, text } = await run('search_cards', { name: 'Blitzschlag' }, answer);
  assert.deepEqual(calls.map((c) => c.path), ['/api/cards/browse', '/api/cards/search']);
  assert.deepEqual(JSON.parse(text), { total: 1, page: 1, cards: [bolt] });
});

test('search_cards pages through names in another language', async () => {
  const matches = [1, 2, 3].map((id) => ({ id, name: `Card ${id}` }));
  const answer = (method, path) => (path === '/api/cards/search' ? { cards: matches } : { cards: [], total: 0 });
  const { text } = await run('search_cards', { name: 'Karte', limit: 2, page: 2 }, answer);
  assert.deepEqual(JSON.parse(text), { total: 3, page: 2, cards: [matches[2]] });
});

test('search_cards never drops a filter to find something, and asks once when English names match', async () => {
  const filtered = await run('search_cards', { name: 'Blitzschlag', colors: ['U'] }, () => ({ cards: [], total: 0 }));
  assert.equal(filtered.calls.length, 1);
  const english = await run('search_cards', { name: 'Bolt' }, () => ({ cards: [{ id: 7, name: 'Lightning Bolt' }], total: 1 }));
  assert.equal(english.calls.length, 1);
});

const deck = { id: 1, name: 'Deck', cards: [{ deck_card_id: 5, card_id: 9, name: 'Sol Ring', quantity: 1, board_type: 'mainboard' }] };
const cut = { deck_id: 1, changes: [{ action: 'remove', row_id: 5 }], dry_run: false };

test('edit_deck changes nothing when it can\'t save a version first', async () => {
  const { calls, result, text } = await run('edit_deck', cut, (method) => {
    if (method === 'POST') throw new Error('A deck keeps at most 100 saved versions. Delete an old one first.');
    return { deck };
  });
  assert.equal(result.isError, true);
  assert.match(text, /Nothing was changed.*at most 100/);
  assert.deepEqual(calls.map((c) => c.method), ['GET', 'POST']);
});

test('edit_deck saves the version, then edits, and names the version', async () => {
  const { calls, result, text } = await run('edit_deck', cut, (method) => (method === 'POST' ? { version: { id: 3, name: 'Before an MCP edit (1 change)' } } : { deck }));
  assert.ok(!result.isError);
  assert.match(text, /saved version "Before an MCP edit \(1 change\)" first/);
  assert.deepEqual(calls.map((c) => c.method), ['GET', 'POST', 'DELETE', 'GET']);
});
