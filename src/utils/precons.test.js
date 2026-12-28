import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isCommanderPreconType,
  parseOwnershipMode,
  parseMtgjsonDeckList,
  mtgjsonDeckUrl,
  mtgjsonDeckToDeck,
  formatDeckAsText,
} from './precons.js';

test('parseOwnershipMode accepts default, owned, and proxy and rejects invalid values', () => {
  assert.equal(parseOwnershipMode(undefined), 'default');
  assert.equal(parseOwnershipMode(''), 'default');
  assert.equal(parseOwnershipMode('default'), 'default');
  assert.equal(parseOwnershipMode('owned'), 'owned');
  assert.equal(parseOwnershipMode('PROXY'), 'proxy');
  assert.throws(() => parseOwnershipMode('invalid'), { statusCode: 400 });
});

test('isCommanderPreconType matches Commander deck types only', () => {
  assert.equal(isCommanderPreconType('Commander Deck'), true);
  assert.equal(isCommanderPreconType('MTGO Commander Deck'), true);
  assert.equal(isCommanderPreconType('Commander'), true);
  assert.equal(isCommanderPreconType('Challenger Deck'), false);
  assert.equal(isCommanderPreconType('Brawl Deck'), false);
  assert.equal(isCommanderPreconType(''), false);
});

test('parseMtgjsonDeckList filters Commander decks, resolves set names, and sorts newest first', () => {
  const payload = {
    meta: { date: '2025-04-11', version: '5.2.2' },
    data: [
      { code: 'C18', fileName: 'AdaptiveEnchantment_C18', name: 'Adaptive Enchantment', releaseDate: '2018-08-10', type: 'Commander Deck' },
      { code: 'Q06', fileName: 'DimirControl_Q06', name: 'Dimir Control', releaseDate: '2022-04-01', type: 'Challenger Deck' },
      { code: 'TDC', fileName: 'AbzanArmor_TDC', name: 'Abzan Armor', releaseDate: '2025-04-11', type: 'Commander Deck' },
      { code: 'TDC', fileName: 'SultaiArisen_TDC', name: 'Sultai Arisen', releaseDate: '2025-04-11', type: 'Commander Deck' },
      { code: 'BAD', fileName: '../escape', name: 'Bad Deck', releaseDate: '2025-01-01', type: 'Commander Deck' },
    ],
  };
  const setNames = new Map([
    ['TDC', 'Tarkir: Dragonstorm Commander'],
    ['C18', 'Commander 2018'],
  ]);

  const { precons, sets } = parseMtgjsonDeckList(payload, setNames);
  assert.deepEqual(precons.map((p) => [p.name, p.set, p.releaseDate]), [
    ['Abzan Armor', 'Tarkir: Dragonstorm Commander', '2025-04-11'],
    ['Sultai Arisen', 'Tarkir: Dragonstorm Commander', '2025-04-11'],
    ['Adaptive Enchantment', 'Commander 2018', '2018-08-10'],
  ]);
  assert.deepEqual(sets, ['Commander 2018', 'Tarkir: Dragonstorm Commander']);
});

test('parseMtgjsonDeckList falls back to set code when set name is unknown', () => {
  const { precons, sets } = parseMtgjsonDeckList([
    { code: 'BLC', fileName: 'AnimatedArmy_BLC', name: 'Animated Army', releaseDate: '2024-08-02', type: 'Commander Deck' },
  ]);
  assert.equal(precons[0].set, 'BLC');
  assert.deepEqual(sets, ['BLC']);
});

test('mtgjsonDeckUrl builds valid MTGJSON deck URLs and rejects traversal', () => {
  assert.equal(
    mtgjsonDeckUrl('AbzanArmor_TDC'),
    'https://mtgjson.com/api/v5/decks/AbzanArmor_TDC.json',
  );
  assert.equal(
    mtgjsonDeckUrl('AbzanArmor_TDC.json'),
    'https://mtgjson.com/api/v5/decks/AbzanArmor_TDC.json',
  );
  assert.throws(() => mtgjsonDeckUrl('../secret'));
  assert.throws(() => mtgjsonDeckUrl('sub/deck'));
  assert.throws(() => mtgjsonDeckUrl(''));
});

test('mtgjsonDeckToDeck parses commander, mainBoard, sideBoard, ignores displayCommander/tokens, and deduplicates DFC back faces', () => {
  const deck = mtgjsonDeckToDeck({
    meta: { date: '2025-04-11', version: '5.2.2' },
    data: {
      code: 'TDC',
      name: 'Abzan Armor',
      type: 'Commander Deck',
      releaseDate: '2025-04-11',
      commander: [
        { name: 'Felothar the Steadfast', count: 1, setCode: 'tdc', number: '4', isFoil: true },
      ],
      displayCommander: [
        { name: 'Felothar the Steadfast', count: 1, setCode: 'tdc', number: '4', isEtched: true },
      ],
      mainBoard: [
        { name: 'Command Tower', count: 1, setCode: 'tdc', number: '107', isFoil: false },
        { name: 'Swamp', count: 6, setCode: 'tdc', number: '280', isFoil: false },
        { name: 'Bala Ged Recovery // Bala Ged Sanctuary', count: 1, setCode: 'znr', number: '180', side: 'a', isFoil: false },
        { name: 'Bala Ged Recovery // Bala Ged Sanctuary', count: 1, setCode: 'znr', number: '180', side: 'b', isFoil: false },
      ],
      sideBoard: [
        { name: 'Lurrus of the Dream-Den', count: 1, setCode: 'iko', number: '226', isEtched: true },
      ],
      tokens: [
        { name: 'Spirit', count: 2, setCode: 'ttdc', number: '1' },
      ],
    },
  });

  assert.equal(deck.name, 'Abzan Armor');
  assert.equal(deck.code, 'TDC');
  assert.equal(deck.format, 'commander');
  assert.deepEqual(
    deck.cards.map((c) => [c.name, c.quantity, c.boardType, c.isCommander, c.isFoil, c.finish, c.setCode, c.collectorNumber]),
    [
      ['Felothar the Steadfast', 1, 'mainboard', true, true, 'foil', 'TDC', '4'],
      ['Command Tower', 1, 'mainboard', false, false, 'nonfoil', 'TDC', '107'],
      ['Swamp', 6, 'mainboard', false, false, 'nonfoil', 'TDC', '280'],
      ['Bala Ged Recovery // Bala Ged Sanctuary', 1, 'mainboard', false, false, 'nonfoil', 'ZNR', '180'],
      ['Lurrus of the Dream-Den', 1, 'sideboard', false, true, 'etched', 'IKO', '226'],
    ],
  );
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
