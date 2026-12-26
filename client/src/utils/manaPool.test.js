import test from 'node:test';
import assert from 'node:assert/strict';
import { manaPoolUrl } from './manaPool.js';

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
