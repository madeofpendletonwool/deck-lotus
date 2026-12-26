import test from 'node:test';
import assert from 'node:assert/strict';
import { manaPoolUrl, manaPoolListUrl, optimizedListUrl } from './manaPool.js';

test('links to the printing, or the card without one', () => {
  assert.equal(manaPoolUrl('Path to Exile', '2X2', '23'), 'https://manapool.com/card/2x2/23/path-to-exile');
  assert.equal(manaPoolUrl('Path to Exile'), 'https://manapool.com/card/path-to-exile');
});

test('writes names and numbers as Mana Pool does', () => {
  assert.equal(manaPoolUrl("Praetor's Grasp"), 'https://manapool.com/card/praetors-grasp');
  assert.equal(manaPoolUrl('Lim-Dûl the Necromancer', 'PLST', 'TSP-114'), 'https://manapool.com/card/plst/TSP-114/lim-dul-the-necromancer');
  assert.equal(manaPoolUrl('Delver of Secrets // Insectile Aberration', 'ISD', '51'), 'https://manapool.com/card/isd/51/delver-of-secrets-insectile-aberration');
  assert.equal(manaPoolUrl('A Display of My Dark Power', 'OARC', '8★'), 'https://manapool.com/card/oarc/8%E2%98%85/a-display-of-my-dark-power');
});

const listIn = (url) => Buffer.from(new URL(url).searchParams.get('deck'), 'base64url').toString();

test('puts a list in the Mass Entry address', () => {
  const url = manaPoolListUrl("2 Lim-Dûl's Vault\n1 Sol Ring");
  assert.match(url, /^https:\/\/manapool\.com\/add-deck\?deck=[\w-]+$/);
  assert.equal(listIn(url), "2 Lim-Dûl's Vault\n1 Sol Ring");
  assert.equal(manaPoolListUrl('x'.repeat(40_000)), 'https://manapool.com/add-deck');
});

test('an optimized cart asks for the same cards, less the ones left out', () => {
  assert.equal(listIn(optimizedListUrl([{ name: 'Delver of Secrets // Insectile Aberration', quantity: 4 }, { name: 'Nope', quantity: 1 }], ['Nope'])), '4 Delver of Secrets');
  const exact = optimizedListUrl([{ name: 'Path to Exile', quantity: 1, set: '2x2', number: '23', foil: true }]);
  assert.equal(listIn(exact), '1 Path to Exile [2X2] 23 *F*');
  assert.equal(new URL(exact).searchParams.get('samePrintings'), '1');
});
