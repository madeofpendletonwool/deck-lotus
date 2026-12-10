import { test } from 'node:test';
import assert from 'node:assert/strict';
import { healthRoles, isProtection, isFinisher, isCantrip, entersTapped, countRoles } from './healthRoles.js';

const card = (name, type_line, oracle_text, extra = {}) => ({ name, type_line, oracle_text, mana_cost: extra.mana_cost || '', cmc: extra.cmc || 0, ...extra });

test('protection: hexproof, indestructible, phasing and boots', () => {
  assert.ok(isProtection(card('Heroic Intervention', 'Instant', 'Permanents you control gain hexproof and indestructible until end of turn.')));
  assert.ok(isProtection(card('Teferi\'s Protection', 'Instant', 'Until your next turn, your life total can\'t change and you gain protection from everything. All permanents you control phase out.')));
  assert.ok(isProtection(card('Swiftfoot Boots', 'Artifact — Equipment', 'Equipped creature has hexproof and haste.\nEquip {1}')));
  assert.ok(!isProtection(card('Slippery Bogle', 'Creature — Beast', 'Hexproof')));
});

test('finishers: win-the-game, team pumps, drains and big evasive creatures', () => {
  assert.ok(isFinisher(card('Thassa\'s Oracle', 'Creature — Merfolk Wizard', 'When Thassa\'s Oracle enters, look at the top X cards of your library... If X is greater than or equal to the number of cards in your library, you win the game.')));
  assert.ok(isFinisher(card('Craterhoof Behemoth', 'Creature — Beast', 'Haste\nWhen Craterhoof Behemoth enters, creatures you control gain trample and get +X/+X until end of turn.', { power: '5' })));
  assert.ok(isFinisher(card('Serra Angel big', 'Creature — Angel', 'Flying', { power: '5' })));
  assert.ok(!isFinisher(card('Grizzly Bears', 'Creature — Bear', '', { power: '2' })));
});

test('cantrips and tapped lands', () => {
  assert.ok(isCantrip(card('Opt', 'Instant', 'Scry 1.\nDraw a card.', { mana_cost: '{U}', cmc: 1 })));
  assert.ok(!isCantrip(card('Divination', 'Sorcery', 'Draw two cards.', { mana_cost: '{2}{U}', cmc: 3 })));
  assert.ok(entersTapped(card('Thornwood Falls', 'Land', 'Thornwood Falls enters tapped.\nWhen Thornwood Falls enters, you gain 1 life.\n{T}: Add {G} or {U}.')));
  assert.ok(!entersTapped(card('Breeding Pool', 'Land — Forest Island', 'As Breeding Pool enters, you may pay 2 life. If you don\'t, it enters tapped.')));
  assert.ok(!entersTapped(card('Hinterland Harbor', 'Land', 'Hinterland Harbor enters tapped unless you control a Forest or an Island.')));
  assert.ok(!entersTapped(card('Forest', 'Basic Land — Forest', '({T}: Add {G}.)')));
  // "unless" elsewhere on the card doesn't make it conditional
  assert.ok(entersTapped(card('Rupture Spire', 'Land', 'This land enters tapped.\nWhen this land enters, sacrifice it unless you pay {1}.\n{T}: Add one mana of any color.')));
});

test('healthRoles keeps lands out of spell roles and counts copies', () => {
  const wilds = card('Evolving Wilds', 'Land', '{T}, Sacrifice Evolving Wilds: Search your library for a basic land card, put it onto the battlefield tapped, then shuffle.');
  assert.equal(healthRoles(wilds).has('ramp'), false);
  const cultivate = card('Cultivate', 'Sorcery', 'Search your library for up to two basic land cards, reveal those cards, put one onto the battlefield tapped and the other into your hand, then shuffle.', { quantity: 1 });
  const swords = card('Swords to Plowshares', 'Instant', 'Exile target creature. Its controller gains life equal to its power.', { quantity: 2 });
  assert.ok(healthRoles(cultivate).has('ramp'));
  assert.ok(healthRoles(swords).has('removal'));
  const { counts, byRole } = countRoles([cultivate, swords, wilds]);
  assert.equal(counts.ramp, 1);
  assert.equal(counts.removal, 2);
  assert.deepEqual(byRole.get('removal').map((c) => c.name), ['Swords to Plowshares']);
});
