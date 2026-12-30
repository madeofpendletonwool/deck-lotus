import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claimBrowser, forgetPersonalData } from './session.js';
import { esc } from './escape.js';

function storage(data) {
  const map = new Map(Object.entries(data));
  return {
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    all: () => Object.fromEntries(map),
  };
}

test('the next person gets none of the last one\'s data, and waiting games come back with their owner', () => {
  const s = storage({ 'lifeCounter.queue': '[1]', 'lifeCounter.table': 'x', 'pull-list:4:deck': '[]', printQueue: '[]', 'inventory:prefs': 'kept' });
  assert.equal(claimBrowser(1, s), false); // the first time: it's theirs
  assert.equal(claimBrowser(1, s), false);
  assert.equal(claimBrowser(2, s), true);
  assert.deepEqual(s.all(), { dataOwner: '2', 'lifeCounter.queue:1': '[1]', 'inventory:prefs': 'kept' });
  assert.equal(claimBrowser(1, s), true);
  assert.equal(s.getItem('lifeCounter.queue'), '[1]');
});

test('signing out keeps games still waiting to be logged', () => {
  const s = storage({ 'lifeCounter.queue': '[1]', 'lifeCounter.me': 'x' });
  forgetPersonalData(s);
  assert.deepEqual(s.all(), { 'lifeCounter.queue': '[1]' });
});

test('esc covers text and quoted attributes', () => {
  assert.equal(esc(`<a href="x" title='y'>&`), '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;');
  assert.equal(esc(null), '');
});
