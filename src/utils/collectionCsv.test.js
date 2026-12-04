import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import {
  parseCsv, parseCollectionCsv, detectCollectionFormat, parseCondition, parseLanguage, parseFinishValue, parsePrice,
} from './collectionCsv.js';

const fixture = (name) => readFileSync(new URL(`./fixtures/collections/${name}`, import.meta.url), 'utf8');
const pick = (row, keys) => Object.fromEntries(keys.map((k) => [k, row[k]]));

test('CSV parser handles quotes, doubled quotes, newlines in quotes and CRLF', () => {
  const rows = parseCsv('a,"b, c","say ""hi"""\r\n1,"two\nlines",3\r\n\r\n');
  assert.deepEqual(rows.map((r) => r.cells), [['a', 'b, c', 'say "hi"'], ['1', 'two\nlines', '3']]);
  assert.deepEqual(rows.map((r) => r.line), [1, 2]);
});

test('each real or documented export is detected from its header', () => {
  const expected = {
    'manabox.csv': 'manabox',
    'dragonshield.csv': 'dragonshield',
    'moxfield.csv': 'moxfield',
    'tcgplayer.csv': 'tcgplayer',
    'delver-lens.csv': 'delverlens',
    'deckbox.csv': 'deckbox',
    'archidekt.csv': 'archidekt',
    'collectr.csv': 'collectr',
  };
  for (const [file, id] of Object.entries(expected)) {
    assert.equal(parseCollectionCsv(fixture(file)).format.id, id, file);
  }
  assert.equal(detectCollectionFormat(['Quantity', 'Card', 'Set']).id, 'generic');
});

test('ManaBox: Scryfall id, Cardmarket grades, binder as location; lists and decks skipped', () => {
  const { rows, skipped } = parseCollectionCsv(fixture('manabox.csv'));
  assert.deepEqual(skipped.map((s) => s.line), [2, 6]);
  assert.match(skipped[0].reason, /list/);
  assert.deepEqual(pick(rows[0], ['name', 'setCode', 'collectorNumber', 'scryfallId', 'finish', 'condition', 'language', 'purchasePrice', 'currency', 'location']), {
    name: 'Jin-Gitaxias // The Great Synthesis', setCode: 'MOM', collectorNumber: '65', scryfallId: '41c83142-b948-4ee5-a486-41306d2bb411',
    finish: 'nonfoil', condition: 'nm', language: 'en', purchasePrice: 4.06, currency: 'USD', location: 'Test-2023-09-12',
  });
  assert.deepEqual(rows.map((r) => r.finish), ['nonfoil', 'nonfoil', 'foil', 'foil', 'etched', 'nonfoil']);
  // light_played is a step below NM/EX/GD on Cardmarket's scale; played is lower still
  assert.deepEqual(rows.map((r) => r.condition), ['nm', 'nm', 'nm', 'mp', 'nm', 'hp']);
});

test('Dragon Shield: sep line, line numbers from the file, camel-case grades, folders', () => {
  const { rows } = parseCollectionCsv(fixture('dragonshield.csv'));
  assert.equal(rows[0].line, 3);
  assert.deepEqual(pick(rows[0], ['name', 'setCode', 'collectorNumber', 'finish', 'language', 'purchasePrice', 'location']), {
    name: 'Academy Loremaster', setCode: 'PDMU', collectorNumber: '40s', finish: 'foil', language: 'de', purchasePrice: 0.45, location: 'Other',
  });
  assert.deepEqual(rows.map((r) => r.condition), ['nm', 'nm', 'nm', 'nm', 'mp', 'dm']);
});

test('Moxfield: Edition is the set code, foil column, Moxfield grade words', () => {
  const { rows } = parseCollectionCsv(fixture('moxfield.csv'));
  assert.deepEqual(rows.map((r) => r.setCode), ['MID', 'INR', 'OTJ', 'MID', 'MID', 'STA', 'M11']);
  assert.deepEqual(rows.map((r) => r.finish), ['nonfoil', 'nonfoil', 'foil', 'nonfoil', 'nonfoil', 'etched', 'nonfoil']);
  assert.deepEqual(rows.map((r) => r.condition), ['nm', 'nm', 'nm', 'lp', 'mp', 'nm', 'nm']);
  assert.equal(rows[6].language, 'ja');
});

test('Moxfield proxies are skipped', () => {
  const text = '"Count","Tradelist Count","Name","Edition","Condition","Language","Foil","Tags","Last Modified","Collector Number","Alter","Proxy","Purchase Price"\n"1","0","Sol Ring","cmr","Near Mint","English","","","2025-01-01","472","False","True",""\n';
  const { rows, skipped } = parseCollectionCsv(text);
  assert.equal(rows.length, 0);
  assert.equal(skipped[0].reason, 'Proxy');
});

test('TCGplayer: Simple Name over the decorated Name, set name and code', () => {
  const { rows } = parseCollectionCsv(fixture('tcgplayer.csv'));
  const anim = rows.find((r) => r.name.startsWith('Anim Pakal'));
  assert.equal(anim.name, 'Anim Pakal, Thousandth Moon');
  assert.equal(anim.setCode, 'LCI');
  assert.equal(anim.setName, 'The Lost Caverns of Ixalan');
  assert.equal(rows.find((r) => r.name === 'Another Chance').finish, 'foil');
});

test('Delver Lens: quoted cells, dollar prices, blank language stays unknown', () => {
  const { rows } = parseCollectionCsv(fixture('delver-lens.csv'));
  assert.deepEqual(pick(rows[0], ['name', 'setCode', 'collectorNumber', 'finish', 'quantity', 'purchasePrice', 'currency', 'language']), {
    name: 'Blasphemous Act', setCode: 'CMR', collectorNumber: '661', finish: 'foil', quantity: 1, purchasePrice: 13.94, currency: 'USD', language: null,
  });
  assert.equal(parseCollectionCsv('Name,QuantityX,Edition code\nSol Ring,2x,CMR\n').rows[0].quantity, 2);
});

test('Deckbox: Edition is the set name, Edition Code the code, My Price is not a purchase price', () => {
  const { rows } = parseCollectionCsv(fixture('deckbox.csv'));
  assert.deepEqual(pick(rows[0], ['name', 'setCode', 'setName', 'collectorNumber', 'quantity', 'purchasePrice', 'tags']), {
    name: 'Lightning Bolt', setCode: 'M10', setName: 'Magic 2010', collectorNumber: '146', quantity: 4, purchasePrice: null, tags: ['burn'],
  });
  assert.deepEqual(rows.map((r) => r.condition), ['nm', 'lp', 'mp', 'nm']);
  assert.equal(rows[1].finish, 'foil');
  assert.equal(rows[1].language, 'de');
});

test('Archidekt: finish words, NM/LP/MP grades, JP language code, etched', () => {
  const { rows } = parseCollectionCsv(fixture('archidekt.csv'));
  assert.deepEqual(rows.map((r) => [r.setCode, r.finish, r.condition, r.language]), [
    ['DMR', 'nonfoil', 'nm', 'en'], ['CMR', 'foil', 'lp', 'ja'], ['KHM', 'nonfoil', 'mp', 'en'], ['CMR', 'etched', 'nm', 'en'],
  ]);
});

test('Collectr: Magic singles only, set by name, cost paid', () => {
  const { rows, skipped } = parseCollectionCsv(fixture('collectr.csv'));
  assert.deepEqual(rows.map((r) => [r.name, r.setCode, r.setName, r.quantity, r.purchasePrice, r.finish]), [
    ['Counterspell', null, 'Dominaria Remastered', 2, 0.5, 'nonfoil'],
    ['Sol Ring', null, 'Commander Legends', 1, 4, 'foil'],
  ]);
  assert.deepEqual(skipped.map((s) => s.reason), ['Not a Magic card (Pokemon)', 'Sealed product, not a single card']);
});

test('a file without a name column is refused, zero quantities are skipped', () => {
  assert.match(parseCollectionCsv('Qty,Set\n1,CMR\n').error, /No card name column/);
  const { rows, skipped } = parseCollectionCsv('Name,Quantity\nSol Ring,0\nSol Ring,abc\nSol Ring,3\n');
  assert.equal(rows.length, 1);
  assert.equal(skipped.length, 2);
});

test('value parsers', () => {
  assert.equal(parseCondition('Near Mint Foil'), 'nm');
  assert.equal(parseCondition('Lightly Played'), 'lp');
  assert.equal(parseCondition('LightPlayed', 'cardmarket'), 'mp');
  assert.equal(parseCondition('Excellent', 'cardmarket'), 'lp');
  assert.equal(parseCondition(''), null);
  assert.equal(parseLanguage('zh_TW'), 'zht');
  assert.equal(parseLanguage('Traditional Chinese'), 'zht');
  assert.equal(parseLanguage('CS'), 'zhs');
  assert.equal(parseLanguage('Klingon'), null);
  assert.equal(parseFinishValue('Etched Foil'), 'etched');
  assert.equal(parseFinishValue('Surge Foil'), 'foil');
  assert.equal(parseFinishValue('false'), 'nonfoil');
  assert.equal(parsePrice('€1,50'), 1.5);
  assert.equal(parsePrice('$1,234.50'), 1234.5);
  assert.equal(parsePrice('1.234,50'), 1234.5);
  assert.equal(parsePrice(''), null);
});

test('semicolon files and a bare sep line are read', () => {
  assert.equal(parseCollectionCsv('Name;Quantity\nSol Ring;2\n').rows[0].quantity, 2);
  assert.equal(parseCollectionCsv('sep=;\nName;Quantity\nSol Ring;2\n').rows[0].line, 3);
});
