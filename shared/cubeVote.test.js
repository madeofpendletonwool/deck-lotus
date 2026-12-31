/** Rankings, the pods an organizer changes by hand, what went out of date, swaps worth making and the totals. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changePods, changesSince, cleanRanking, cleanStaging, ideasOf, problemsOf, seatsOf, suggest, summaryOf, totalsOf, withoutPod } from './cubeVote.js';

const cube = (id, tables = 1, seats = 10) => ({ id, name: `Cube ${id}`, tables, seats });
const person = (id, ranks = [], avoids = []) => ({ id, playing: true, ranks, avoids });
/** 16 people: 1 to 8 want cube 1, the others cube 2. */
const ctx16 = () => ({ cubes: [cube(1), cube(2), cube(3)], people: Array.from({ length: 16 }, (_, i) => person(i + 1, i < 8 ? [1, 2] : [2, 1])) });
const sorted = (l) => [...l].sort((a, b) => a - b);
const pod = (s, c) => s.pods.find((p) => p.cube === c);

test('a ranking is only of cubes there are, each once, and an avoid wins', () => {
  assert.deepEqual(cleanRanking({ ranks: [3, 1, 3, 9, 'x'], avoids: [1, 1, 2] }, [1, 2, 3]), { ranks: [3], avoids: [1, 2] });
  assert.deepEqual(cleanRanking(undefined, [1]), { ranks: [], avoids: [] });
});

test('suggested pods, moved, swapped and locked', () => {
  const ctx = ctx16();
  let s = suggest(null, ctx, 7);
  assert.deepEqual([sorted(pod(s, 1).people), sorted(pod(s, 2).people), s.pods.length], [[1, 2, 3, 4, 5, 6, 7, 8], [9, 10, 11, 12, 13, 14, 15, 16], 2]);
  assert.deepEqual([summaryOf(s, ctx).places.map((l) => l.length), changesSince(s, ctx), problemsOf(s, ctx)], [[16], null, []]);
  const [a, b] = [pod(s, 1).id, pod(s, 2).id];
  s = changePods(s, { type: 'move', person: 1, from: a, to: b }, ctx);
  assert.deepEqual([pod(s, 1).people.length, pod(s, 2).people.at(-1), seatsOf(s, ctx).get(1).place], [7, 1, 2]);
  assert.throws(() => changePods(s, { type: 'move', person: 1, from: a, to: b }, ctx), /somewhere else/, 'the same tap arriving twice');
  // Moving them back is a safe thing to suggest
  assert.deepEqual(ideasOf(s, ctx).map((i) => i.op), [{ type: 'move', person: 1, from: b, to: a }]);
  s = changePods(s, { type: 'swap', a: 2, b: 9, podA: a, podB: b }, ctx);
  assert.ok(pod(s, 1).people.includes(9) && pod(s, 2).people.includes(2));
  // One locked pod and one person who stays: the rest is done again around them
  s = changePods(s, { type: 'keep', person: 1, on: true }, ctx);
  const again = changePods(s, { type: 'suggest' }, ctx, { seed: 9 });
  assert.ok(pod(again, 2).people.includes(1) && pod(again, 1).people.includes(2) && pod(again, 2).people.includes(9));
  s = changePods(s, { type: 'lock', pod: a, on: true }, ctx);
  const locked = changePods(s, { type: 'suggest' }, ctx, { seed: 9 });
  assert.deepEqual([pod(locked, 1).people, pod(locked, 1).locked, pod(locked, 1).id], [pod(s, 1).people, true, a]);
  assert.deepEqual(withoutPod(locked, ctx), []);
});

test('tables added, taken away, and with another cube', () => {
  const ctx = ctx16();
  const s = suggest(null, ctx, 1);
  const more = changePods(s, { type: 'add', cube: 3 }, ctx);
  assert.deepEqual([more.pods.length, pod(more, 3).people], [3, []]);
  assert.throws(() => changePods(s, { type: 'add', cube: 99 }, ctx), /choices/);
  // Filled at once, the asked for table is played, though nobody ranked it
  const filled = changePods({ ...s, limits: { 1: 2 } }, { type: 'add', cube: 3, fill: true }, ctx);
  assert.ok(pod(filled, 3).people.length >= 4 && withoutPod(filled, ctx).length === 0);
  // Taken away: its players wait, and it doesn't come back by itself
  const less = changePods(s, { type: 'remove', pod: pod(s, 1).id }, ctx);
  assert.deepEqual([less.pods.length, withoutPod(less, ctx).length], [1, 8]);
  assert.ok(!pod(changePods(less, { type: 'suggest' }, ctx), 1));
  const other = changePods(s, { type: 'cube', pod: pod(s, 1).id, cube: 3 }, ctx);
  assert.deepEqual([pod(other, 3).people, pod(other, 1)], [pod(s, 1).people, undefined]);
  // Two kept at different tables of the same cube stay at their own
  const two = { cubes: [cube(1, 2)], people: Array.from({ length: 16 }, (_, i) => person(i + 1)) };
  let t = suggest(null, two, 1);
  const [x, y] = [t.pods[0].people[0], t.pods[1].people[0]];
  for (const id of [x, y]) t = changePods(t, { type: 'keep', person: id, on: true }, two);
  for (let seed = 1; seed < 20; seed++) {
    const next = changePods(t, { type: 'suggest' }, two, { seed });
    assert.ok(next.pods.find((p) => p.id === t.pods[0].id).people.includes(x) && next.pods.find((p) => p.id === t.pods[1].id).people.includes(y));
    assert.equal(new Set(next.pods.flatMap((p) => p.people)).size, 16);
  }
});

test('it says what is out of date, and leaves the pods alone', () => {
  const ctx = ctx16();
  const s = suggest(null, ctx, 1);
  const now = { ...ctx, people: [...ctx.people.slice(1), person(17, [2])] };
  now.people[0] = person(2, [3]);
  assert.deepEqual(changesSince(s, now), { joined: [17], left: [1], voted: [2], cubes: false });
  assert.equal(changesSince(s, { ...ctx, cubes: [cube(1, 2), cube(2), cube(3)] }).cubes, true);
  const fit = changePods(s, { type: 'fit' }, now);
  assert.deepEqual([changesSince(fit, now), withoutPod(fit, now), pod(fit, 1).people.includes(2)], [null, [], true]);
  assert.ok(!fit.pods.some((p) => p.people.includes(1)));
  // No room anywhere: they wait
  const full = { cubes: [cube(1, 1, 8)], people: ctx.people.slice(0, 9) };
  const eight = suggest(null, { ...full, people: full.people.slice(0, 8) }, 1);
  assert.deepEqual(withoutPod(changePods(eight, { type: 'fit' }, full), full), [9]);
  assert.match(problemsOf(eight, full)[0], /9 players are signed up, and the cubes seat 8 at most/);
});

test('swaps: nobody gets less, and an avoid is fixed for the least', () => {
  // 1 avoids where they are. 9 would mind least; 10 loves their own cube
  const ctx = { cubes: [cube(1), cube(2)], people: [person(1, [2], [1]), ...[2, 3, 4, 5, 6, 7, 8].map((i) => person(i, [1, 2])), person(9, [2, 1]), ...[10, 11, 12, 13, 14, 15, 16].map((i) => person(i, [2], [1]))] };
  const s = { seed: 1, pods: [{ id: 1, cube: 1, people: [1, 2, 3, 4, 5, 6, 7, 8] }, { id: 2, cube: 2, people: [9, 10, 11, 12, 13, 14, 15, 16] }], kept: [], limits: {}, basis: { people: {}, cubes: '' } };
  assert.deepEqual(summaryOf(s, ctx).avoid, [1]);
  const [idea, ...rest] = ideasOf(s, ctx);
  assert.deepEqual([idea.op, idea.fixes, rest.length], [{ type: 'swap', a: 1, b: 9, podA: 1, podB: 2 }, true, 0]);
  assert.deepEqual(summaryOf(changePods(s, idea.op, ctx), ctx).avoid, []);
  assert.deepEqual(ideasOf({ ...s, kept: [9], pods: s.pods }, ctx).map((i) => i.op.type === 'swap' && i.op.b), [], 'someone who stays is left alone');
  assert.deepEqual(ideasOf({ ...s, pods: s.pods.map((p) => ({ ...p, locked: true })) }, ctx), []);
});

test('totals count by place, and the score is an average', () => {
  const cubes = [cube(1), cube(2), cube(3)];
  const people = [person(1, [1, 2], [3]), person(2, [2]), person(3), { ...person(4, [3]), playing: false }];
  const { voters, rows } = totalsOf({ cubes, people });
  assert.equal(voters, 2, 'whoever ranked nothing or is not playing is left out');
  assert.deepEqual(rows.map((r) => [r.id, r.places, r.avoids, r.unranked, r.score]), [[2, [1, 1, 0], 0, 0, 4], [1, [1, 0, 0], 0, 1, 2.5], [3, [0, 0, 0], 1, 1, -1.5]]);
  assert.deepEqual(totalsOf({ cubes, people: [] }).rows.map((r) => r.score), [0, 0, 0]);
});

test('stored staging is only what makes sense', () => {
  const src = { seed: 'x', pods: [{ id: 1, cube: 1, people: [1, 1, 2, 99] }, { id: 1, cube: 2, people: [2, 3] }, { id: 3, cube: 77, people: [4] }, null], kept: [1, 4], limits: { 1: 3, 77: 2 }, basis: { people: { 1: '1/', 99: '' }, cubes: 'x' } };
  const s = cleanStaging(src, { cubes: [1, 2], people: [1, 2, 3, 4] });
  assert.deepEqual(s.pods.map((p) => [p.cube, p.people]), [[1, [1, 2]], [2, [3]]]);
  assert.notEqual(s.pods[0].id, s.pods[1].id);
  assert.deepEqual([s.kept, s.limits, s.basis.people], [[1], { 1: 3 }, { 1: '1/' }]);
  assert.equal(cleanStaging('no', { cubes: [], people: [] }), null);
});
