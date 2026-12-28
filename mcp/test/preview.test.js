/**
 * "Preview changes before saving" (Settings → MCP server): on, write tools default to dry_run;
 * off, they act at once, but deleting or replacing data still needs confirm: true.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerTools } from '../src/tools.js';

/** The tools registerTools would publish, without a real McpServer. */
function toolsFor({ scope = 'full', preview, api = {} } = {}) {
  const tools = {};
  const server = { registerTool: (name, config, handler) => { tools[name] = { config, handler }; } };
  registerTools(server, { api, scope, ...(preview === undefined ? {} : { preview }) });
  return tools;
}

const WRITES = ['create_deck', 'edit_deck', 'apply_mana_package', 'move_cards', 'add_price_watch', 'call_api'];

test('preview on (and by default): write tools default to dry_run: true', () => {
  for (const tools of [toolsFor(), toolsFor({ preview: true })]) {
    for (const name of WRITES) {
      assert.equal(tools[name].config.inputSchema.dry_run.parse(undefined), true, name);
    }
    assert.match(tools.edit_deck.config.description, /dry_run \(default\)/);
  }
});

test('preview off: write tools default to dry_run: false and say so', () => {
  const tools = toolsFor({ preview: false });
  for (const name of WRITES) {
    assert.equal(tools[name].config.inputSchema.dry_run.parse(undefined), false, name);
    assert.doesNotMatch(tools[name].config.description, /dry_run \(default\)|default to dry_run/, name);
  }
  assert.equal(tools.edit_deck.config.inputSchema.dry_run.parse(true), true, 'a dry run can still be asked for');
});

test('preview off: call_api still refuses a delete without confirm', async () => {
  const called = [];
  const tools = toolsFor({ preview: false, api: { request: (...args) => { called.push(args); return { ok: true }; } } });
  const result = await tools.call_api.handler({ method: 'DELETE', path: '/api/decks/12', dry_run: false, confirm: false });
  assert.equal(result.isError, true);
  assert.match(JSON.stringify(result.content), /confirm: true/);
  assert.equal(called.length, 0);
});

test('read-only tokens get no write tools whatever the preview setting', () => {
  const tools = toolsFor({ scope: 'read', preview: false });
  for (const name of WRITES.filter((n) => n !== 'call_api')) assert.equal(tools[name], undefined, name);
});
