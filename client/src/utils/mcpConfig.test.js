import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mcpUrl, mcpSnippets, TOKEN_PLACEHOLDER } from './mcpConfig.js';

test('the sidecar URL wins, else this host on port 3001', () => {
  assert.equal(mcpUrl({ publicUrl: 'https://mtg.example.com/mcp' }), 'https://mtg.example.com/mcp');
  assert.equal(mcpUrl(null, { protocol: 'https:', hostname: 'mtg.local' }), 'https://mtg.local:3001/mcp');
  assert.equal(mcpUrl({ publicUrl: null }, { protocol: 'http:', hostname: '192.168.1.5' }), 'http://192.168.1.5:3001/mcp');
});

test('snippets carry the URL and token', () => {
  const snippets = mcpSnippets('https://mtg.example.com/mcp', 'dlmcp_abc');
  assert.equal(snippets.length, 3);
  for (const s of snippets) {
    assert.match(s.text, /https:\/\/mtg\.example\.com\/mcp/);
    assert.match(s.text, /Bearer dlmcp_abc/);
  }
  const json = JSON.parse(snippets.find((s) => s.id === 'http-json').text);
  assert.equal(json.mcpServers['deck-lotus'].headers.Authorization, 'Bearer dlmcp_abc');
});

test('without a token the snippets show a placeholder', () => {
  for (const s of mcpSnippets('http://x:3001/mcp')) assert.ok(s.text.includes(TOKEN_PLACEHOLDER));
});
