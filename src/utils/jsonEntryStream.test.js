import test from 'node:test';
import assert from 'node:assert/strict';
import { createEntrySplitter } from './jsonEntryStream.js';

const doc = {
  meta: { date: '2026-12-03', note: 'braces { in } strings "quoted"' },
  data: {
    'aaa-1': { paper: { tcgplayer: { retail: { normal: { '2026-12-01': 1.5, '2026-12-02': 1.75 } } } } },
    'bbb-2': { paper: {}, list: [1, { x: '}' }] },
    'c\\"q': { a: 'escaped \\ backslash' },
  },
  after: { ignored: true },
};

function split(text, chunkSize) {
  const seen = [];
  const splitter = createEntrySplitter('data', (key, value) => seen.push([key, value]));
  for (let i = 0; i < text.length; i += chunkSize) splitter.write(text.slice(i, i + chunkSize));
  splitter.end();
  return { seen, count: splitter.entries };
}

test('splits the target object into parsed entries, whatever the chunk size', () => {
  const text = JSON.stringify(doc);
  const expected = Object.entries(doc.data);
  for (const size of [1, 2, 7, 64, text.length]) {
    const { seen, count } = split(text, size);
    assert.deepEqual(seen, expected, `chunk size ${size}`);
    assert.equal(count, 3);
  }
});

test('ignores other top-level keys that look alike', () => {
  const text = JSON.stringify({ meta: { data: { nope: {} } }, data: { yes: { v: 1 } } });
  assert.deepEqual(split(text, 5).seen, [['yes', { v: 1 }]]);
});

test('a truncated document is an error', () => {
  const splitter = createEntrySplitter('data', () => {});
  splitter.write('{"data":{"a":{"b":1}');
  assert.throws(() => splitter.end(), /ended early/);
});

test('splits an array target too, keyed by index', () => {
  const cards = [{ name: 'A', list: [[1], { x: ']' }] }, { name: 'B }' }, { name: 'C' }];
  const text = JSON.stringify({ stats: { cards: 3 }, cards, after: [{ no: 1 }] });
  const pretty = JSON.stringify({ stats: [{ cards: 3 }], cards }, null, 2);
  for (const size of [1, 7, text.length]) {
    const seen = [];
    const splitter = createEntrySplitter('cards', (key, value) => seen.push([key, value]));
    for (const doc of size === 7 ? [pretty] : [text]) {
      for (let i = 0; i < doc.length; i += size) splitter.write(doc.slice(i, i + size));
    }
    splitter.end();
    assert.deepEqual(seen, cards.map((c, i) => [i, c]), `chunk size ${size}`);
  }
});
