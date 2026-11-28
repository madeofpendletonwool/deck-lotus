import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeLayout, slotRect, backRect, mirrorAxis, bleedReach, cropMarks, mirrorLines, paginate, normalizeSettings,
} from './printLayout.js';

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);

test('nine cards fit on Letter and A4, even with a 3 mm gap', () => {
  for (const paper of ['letter', 'a4']) {
    for (const gap of [0, 0.2, 3]) {
      const layout = computeLayout({ paper, gap });
      assert.equal(layout.orientation, 'portrait');
      assert.equal(layout.cols, 3, `${paper} ${gap}`);
      assert.equal(layout.rows, 3, `${paper} ${gap}`);
    }
  }
});

test('a big sheet fits more, and auto orientation picks the way round that fits most', () => {
  assert.equal(computeLayout({ paper: 'a3', orientation: 'portrait' }).perPage, 16);
  assert.equal(computeLayout({ paper: 'a3' }).orientation, 'landscape');
  assert.equal(computeLayout({ paper: 'a3' }).perPage, 18);
  assert.equal(computeLayout({ paper: 'letter', orientation: 'landscape' }).perPage, 8);
  assert.equal(computeLayout({ paper: 'letter', orientation: 'auto' }).orientation, 'portrait');
});

test('the grid is centred on the page', () => {
  const layout = computeLayout({ paper: 'a4', gap: 0 });
  close(layout.originX, (210 - 189) / 2);
  close(layout.originY, (297 - 264) / 2);
  const last = slotRect(layout, 8);
  close(layout.pageW - (last.x + last.w), layout.originX);
});

test('card size can be scaled for printers that print small', () => {
  const layout = computeLayout({ paper: 'a4', scale: 102, gap: 0 });
  close(layout.cardW, 63 * 1.02);
  assert.equal(layout.perPage, 9);
});

test('turning a portrait sheet on its long edge mirrors left and right', () => {
  const layout = computeLayout({ paper: 'letter', gap: 0.2 });
  assert.equal(mirrorAxis(layout, 'long'), 'x');
  assert.equal(mirrorAxis(layout, 'short'), 'y');
  const first = slotRect(layout, 0); // top left
  const third = slotRect(layout, 2); // top right
  const back = backRect(layout, first, { flipEdge: 'long' });
  close(back.x, third.x);
  close(back.y, first.y);
});

test('turning on the short edge mirrors top and bottom', () => {
  const layout = computeLayout({ paper: 'letter', gap: 0.2 });
  const back = backRect(layout, slotRect(layout, 0), { flipEdge: 'short' });
  const bottomLeft = slotRect(layout, 6);
  close(back.x, bottomLeft.x);
  close(back.y, bottomLeft.y);
});

test('on a landscape sheet the long edge is horizontal', () => {
  const layout = computeLayout({ paper: 'letter', orientation: 'landscape' });
  assert.equal(mirrorAxis(layout, 'long'), 'y');
  assert.equal(mirrorAxis(layout, 'short'), 'x');
});

test('the back offset moves every back', () => {
  const layout = computeLayout({ paper: 'a4' });
  const plain = backRect(layout, slotRect(layout, 4));
  const moved = backRect(layout, slotRect(layout, 4), { offsetX: 1.5, offsetY: -0.5 });
  close(moved.x - plain.x, 1.5);
  close(moved.y - plain.y, -0.5);
});

test('bleed never reaches past the middle of the gap', () => {
  const tight = computeLayout({ gap: 0.2 });
  assert.equal(bleedReach(tight, { bleed: true, bleedMm: 1.5 }), 0.1);
  const roomy = computeLayout({ gap: 3 });
  assert.equal(bleedReach(roomy, { bleed: true, bleedMm: 1.5 }), 1.5);
  assert.equal(bleedReach(roomy, { bleed: false }), 0);
  assert.equal(bleedReach(computeLayout({ gap: 0 }), { bleed: true }), 0);
});

test('crop marks line up with card edges and stay in the margin', () => {
  const layout = computeLayout({ paper: 'a4', gap: 0 });
  const marks = cropMarks(layout, 9);
  // 4 distinct vertical edges top and bottom, 4 horizontal edges left and right
  assert.equal(marks.length, 16);
  for (const m of marks) {
    for (const v of [m.y1, m.y2]) assert.ok(v >= 0 && v <= layout.pageH);
    for (const v of [m.x1, m.x2]) assert.ok(v >= 0 && v <= layout.pageW);
    const vertical = m.x1 === m.x2;
    if (vertical) assert.ok(m.y2 <= layout.originY || m.y1 >= layout.originY + layout.gridH);
    else assert.ok(m.x2 <= layout.originX || m.x1 >= layout.originX + layout.gridW);
  }
  // A gap doubles the edges
  assert.equal(cropMarks(computeLayout({ paper: 'a4', gap: 3 }), 9).length, 24);
});

test('a part-filled page only marks the cards it has', () => {
  const layout = computeLayout({ paper: 'a4', gap: 0 });
  const marks = cropMarks(layout, 2);
  const xs = new Set(marks.filter((m) => m.x1 === m.x2).map((m) => m.x1));
  assert.equal(xs.size, 3);
});

test('mirrored marks land on the mirrored edges', () => {
  const layout = computeLayout({ paper: 'a4', gap: 0 });
  const marks = cropMarks(layout, 9);
  const back = mirrorLines(layout, marks, { flipEdge: 'long' });
  // A full symmetric grid mirrors onto itself
  const key = (l) => [l.x1, l.y1, l.x2, l.y2].map((v) => v.toFixed(3)).sort().join();
  assert.deepEqual(new Set(back.map(key)), new Set(marks.map(key)));
});

test('duplex puts a back page after every front page, each back behind its front', () => {
  const slots = Array.from({ length: 11 }, (_, i) => ({ front: { url: `f${i}` }, back: i % 2 ? { url: `b${i}` } : null }));
  const { layout, pages } = paginate(slots, { duplex: true, paper: 'letter' });
  assert.deepEqual(pages.map((p) => p.side), ['front', 'back', 'front', 'back']);
  const firstBack = pages[1].cards.find((c) => c.image.url === 'b1');
  const itsFront = pages[0].cards.find((c) => c.image.url === 'f1');
  close(firstBack.rect.x, layout.pageW - itsFront.rect.x - itsFront.rect.w);
  // Blank backs leave their slot empty
  assert.equal(pages[1].cards.length, 4);
  assert.equal(pages[3].cards.length, 1);
});

test('without duplex there are only front pages', () => {
  const slots = Array.from({ length: 10 }, (_, i) => ({ front: { url: `f${i}` }, back: { url: 'x' } }));
  const { pages } = paginate(slots, { duplex: false });
  assert.deepEqual(pages.map((p) => p.side), ['front', 'front']);
});

test('bad saved settings fall back to something printable', () => {
  const s = normalizeSettings({ paper: 'napkin', gap: 'wide', scale: 5000, flipEdge: 'sideways' });
  assert.equal(s.paper, 'letter');
  assert.equal(s.gap, 0.2);
  assert.equal(s.scale, 120);
  assert.equal(s.flipEdge, 'long');
});
