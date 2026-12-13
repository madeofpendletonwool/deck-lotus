import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parsePreconFilename,
  parsePreconCatalog,
  preconRawUrl,
  formatDeckAsText,
} from './precons.js';

test('parsePreconFilename extracts deck name and set label cleanly', () => {
  assert.deepEqual(
    parsePreconFilename('Abzan Armor (Tarkir Dragonstorm Commander Precon Decklist).json'),
    {
      file: 'Abzan Armor (Tarkir Dragonstorm Commander Precon Decklist).json',
      name: 'Abzan Armor',
      set: 'Tarkir Dragonstorm Commander',
      label: 'Abzan Armor (Tarkir Dragonstorm Commander)',
    },
  );

  // Handles double spaces and "Decklist" without "Precon"
  assert.deepEqual(
    parsePreconFilename('Blood Rites  (The Lost Caverns of Ixalan Commander Precon Decklist).json'),
    {
      file: 'Blood Rites  (The Lost Caverns of Ixalan Commander Precon Decklist).json',
      name: 'Blood Rites',
      set: 'The Lost Caverns of Ixalan Commander',
      label: 'Blood Rites (The Lost Caverns of Ixalan Commander)',
    },
  );

  assert.deepEqual(
    parsePreconFilename('Multiverse Reforged (Reality Fracture Commander Decklist).json'),
    {
      file: 'Multiverse Reforged (Reality Fracture Commander Decklist).json',
      name: 'Multiverse Reforged',
      set: 'Reality Fracture Commander',
      label: 'Multiverse Reforged (Reality Fracture Commander)',
    },
  );
});

test('parsePreconCatalog filters non-json/dirs and returns sorted precons and sets', () => {
  const { precons, sets } = parsePreconCatalog([
    { type: 'dir', name: 'nested' },
    { type: 'file', name: 'README.md', sha: '0' },
    { type: 'file', name: 'Wretched Ranks (Foundations Commander Precon Decklist).json', sha: 'a' },
    { type: 'file', name: 'Abzan Armor (Tarkir Dragonstorm Commander Precon Decklist).json', sha: 'b' },
    { type: 'file', name: '../escape.json', sha: 'c' },
  ]);

  assert.deepEqual(precons.map((p) => p.name), ['Abzan Armor', 'Wretched Ranks']);
  assert.deepEqual(sets, ['Foundations Commander', 'Tarkir Dragonstorm Commander']);
});

test('preconRawUrl encodes special characters and rejects traversal', () => {
  assert.equal(
    preconRawUrl("Scions & Spellcraft (Final Fantasy Commander Precon Decklist).json"),
    'https://raw.githubusercontent.com/Westly/CommanderPrecons/main/precon_json/Scions%20%26%20Spellcraft%20(Final%20Fantasy%20Commander%20Precon%20Decklist).json',
  );
  assert.throws(() => preconRawUrl('../secret.json'));
  assert.throws(() => preconRawUrl('sub/deck.json'));
  assert.throws(() => preconRawUrl('deck.csv'));
});

test('formatDeckAsText outputs Moxfield sections with set codes, collector numbers and foil markers', () => {
  const text = formatDeckAsText([
    { quantity: 1, name: 'Sol Ring', setCode: 'TDC', collectorNumber: '106', isFoil: false, isCommander: false, boardType: 'mainboard' },
    { quantity: 1, name: 'Felothar the Steadfast', setCode: 'TDC', collectorNumber: '4', isFoil: true, isCommander: true, boardType: 'mainboard' },
    { quantity: 1, name: 'Arcane Signet', setCode: 'TDC', collectorNumber: '105', isFoil: false, isCommander: false, boardType: 'mainboard' },
    { quantity: 1, name: 'Lurrus of the Dream-Den', setCode: 'IKO', collectorNumber: '226', isFoil: false, isCommander: false, boardType: 'sideboard' },
  ]);

  assert.equal(
    text,
    [
      'Commander',
      '1 Felothar the Steadfast (TDC) 4 *F*',
      '',
      'Deck',
      '1 Arcane Signet (TDC) 105',
      '1 Sol Ring (TDC) 106',
      '',
      'Sideboard',
      '1 Lurrus of the Dream-Den (IKO) 226',
    ].join('\n'),
  );
});
