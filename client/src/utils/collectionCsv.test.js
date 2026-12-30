import test from 'node:test';
import assert from 'node:assert/strict';
import { toCollectionCsv, parseCollectionCsv, looksLikeCollectionCsv, parseCsv } from './collectionCsv.js';

const item = {
  name: 'Fire // Ice',
  printings: [{
    set_code: 'mh2', collector_number: '290', finish: 'foil', quantity: 3,
    stacks: [
      { quantity: 2, condition: 'NM', language: 'en', location_id: 4, purchase_price: 1.5, purchase_currency: 'EUR', acquired_at: '2026-10-01' },
      { quantity: 1, condition: 'LP', language: 'ja', location_id: null, purchase_price: null, acquired_at: null },
    ],
  }],
};

test('export with features off is one row per printing and finish', () => {
  assert.equal(toCollectionCsv([item], {}), 'Count,Name,Set,Collector Number,Finish\n3,Fire // Ice,MH2,290,foil');
});

test('export with features on is one row per stack, with their columns', () => {
  const csv = toCollectionCsv([item], { trackCondition: true, trackLocations: true, trackPurchasePrice: true }, [{ id: 4, label: 'Binder, red' }]);
  assert.equal(csv, [
    'Count,Name,Set,Collector Number,Finish,Condition,Language,Location,Purchase Price,Purchase Price Currency,Acquired',
    '2,Fire // Ice,MH2,290,foil,NM,en,"Binder, red",1.50,EUR,2026-10-01',
    '1,Fire // Ice,MH2,290,foil,LP,ja,,,,',
  ].join('\n'));
});

test('import reads our export back', () => {
  const csv = toCollectionCsv([item], { trackCondition: true, trackLocations: true, trackPurchasePrice: true }, [{ id: 4, label: 'Binder, red' }]);
  assert.ok(looksLikeCollectionCsv(csv));
  assert.deepEqual(parseCollectionCsv(csv), [
    { cardName: 'Fire // Ice', quantity: 2, finish: 'foil', setCode: 'mh2', collectorNumber: '290', condition: 'NM', language: 'en', purchasePrice: 1.5, purchaseCurrency: 'EUR', acquiredAt: '2026-10-01', location: 'Binder, red' },
    { cardName: 'Fire // Ice', quantity: 1, finish: 'foil', setCode: 'mh2', collectorNumber: '290', condition: 'LP', language: 'ja' },
  ]);
});

test('import maps other tools\' column names and wording', () => {
  const csv = 'Quantity,Card Name,Edition,Foil,Condition,Language,Price Paid\n'
    + '4,Lightning Bolt,M11,false,Lightly Played,Japanese,$0.75\n'
    + '1,Sol Ring,CMR,foil,graded,Klingon,\n';
  assert.deepEqual(parseCollectionCsv(csv), [
    { cardName: 'Lightning Bolt', quantity: 4, finish: 'nonfoil', setCode: 'm11', condition: 'LP', language: 'ja', purchasePrice: 0.75 },
    { cardName: 'Sol Ring', quantity: 1, finish: 'foil', setCode: 'cmr' },
  ]);
});

test('plain decklists are not collection CSVs', () => {
  assert.equal(looksLikeCollectionCsv('4 Lightning Bolt\n2 Counterspell'), false);
  assert.deepEqual(parseCsv('a,"b ""c""\nd",e\n\n1,2,3'), [['a', 'b "c"\nd', 'e'], ['1', '2', '3']]);
});
