import test from 'node:test';
import assert from 'node:assert/strict';
import { buildProxyPdf, buildAlignmentPdf } from './printPdf.js';
import { encodePdfText } from './pdfWriter.js';
import { normalizeScryfallCard } from './printList.js';

const card = (id, name, faces = 1, type = 'Instant') => normalizeScryfallCard(faces > 1
  ? { id, name, layout: 'transform', set: 'tst', collector_number: '1', card_faces: Array.from({ length: faces }, (_, i) => ({ name: `${name} ${i}`, type_line: type, image_uris: { png: `${id}-${i}.png` } })) }
  : { id, name, layout: 'normal', set: 'tst', collector_number: '1', type_line: type, image_uris: { png: `${id}.png` } });

// A stand-in JPEG: the bytes only have to survive into the file
const fakeImage = async (ref) => ({ bytes: new TextEncoder().encode(`JPEG:${ref.url}`), width: 745, height: 1040 });

const asText = (chunks) => Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('latin1');

/** Check the cross-reference table points at every object it lists. */
function assertValidXref(pdf) {
  const start = Number(pdf.match(/startxref\n(\d+)\n%%EOF\n$/)[1]);
  assert.equal(pdf.slice(start, start + 4), 'xref');
  const [, count] = pdf.slice(start).match(/^xref\n0 (\d+)\n/);
  const rows = pdf.slice(start).split('\n').slice(2, 2 + Number(count));
  rows.forEach((row, id) => {
    if (id === 0 || row.endsWith('f ')) return;
    const offset = Number(row.slice(0, 10));
    assert.ok(pdf.startsWith(`${id} 0 obj\n`, offset), `object ${id} at ${offset}`);
  });
}

test('each distinct image is embedded once however many copies are printed', async () => {
  const queue = [{ card: card('bolt', 'Bolt'), qty: 4, faces: 'both' }, { card: card('opt', 'Opt'), qty: 1, faces: 'both' }];
  const result = await buildProxyPdf({ queue, settings: { duplex: false }, getImage: fakeImage });
  const pdf = asText(result.chunks);
  assert.equal((pdf.match(/\/Subtype \/Image/g) || []).length, 2);
  assert.equal((pdf.match(/\/Im1 Do/g) || []).length, 4);
  assert.equal(result.pages, 1);
  assert.equal(result.cards, 5);
  assertValidXref(pdf);
});

test('duplex writes front and back pages in turn', async () => {
  const queue = [{ card: card('dfc', 'Ranger', 2), qty: 10, faces: 'both' }];
  const result = await buildProxyPdf({ queue, settings: { duplex: true, paper: 'letter' }, getImage: fakeImage });
  assert.equal(result.sheets, 2);
  assert.equal(result.pages, 4);
  const pdf = asText(result.chunks);
  assert.match(pdf, /\/Count 4/);
  assertValidXref(pdf);
});

test('a failed image leaves a labelled placeholder and is reported', async () => {
  const queue = [{ card: card('ok', 'Fine'), qty: 1 }, { card: card('bad', 'Broken Card'), qty: 1 }];
  const getImage = async (ref) => {
    if (ref.url.startsWith('bad')) throw new Error('404');
    return fakeImage(ref);
  };
  const result = await buildProxyPdf({ queue, settings: {}, getImage });
  assert.deepEqual(result.failed, ['Broken Card']);
  assert.match(asText(result.chunks), /\(Broken Card\) Tj/);
});

test('the decklist page lists what was printed', async () => {
  const queue = [{ card: card('bolt', 'Lightning Bolt'), qty: 4 }, { card: card('f', 'Forest', 1, 'Basic Land — Forest'), qty: 9 }];
  const result = await buildProxyPdf({ queue, settings: { decklist: true, skipBasics: true }, getImage: fakeImage, title: 'Burn' });
  const pdf = asText(result.chunks);
  assert.equal(result.pages, 2);
  assert.ok(pdf.includes('(4 Lightning Bolt \\(TST\\) 1) Tj'));
  assert.doesNotMatch(pdf, /Forest/);
  assert.match(pdf, /\(Burn\) Tj/);
});

test('cancelling stops the build', async () => {
  const controller = new AbortController();
  controller.abort();
  const queue = [{ card: card('bolt', 'Bolt'), qty: 1 }];
  await assert.rejects(buildProxyPdf({ queue, settings: {}, getImage: fakeImage, signal: controller.signal }), { name: 'AbortError' });
});

test('the alignment sheet has a front and a back', () => {
  const { chunks } = buildAlignmentPdf({ paper: 'a4', duplex: true });
  const pdf = asText(chunks);
  assert.match(pdf, /\/Count 2/);
  assert.match(pdf, /\(Back 9\) Tj/);
  assertValidXref(pdf);
});

test('PDF text escapes brackets and folds characters Helvetica lacks', () => {
  assert.equal(encodePdfText('Bolt (2X2)'), 'Bolt \\(2X2\\)');
  assert.equal(encodePdfText('Lim-Dûl’s Vault'), 'Lim-D\xfbl\x92s Vault');
  assert.equal(encodePdfText('Ǽ'), '\xc6');
  assert.equal(encodePdfText('Ā'), 'A');
  assert.equal(encodePdfText('火'), '?');
});
