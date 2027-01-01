// node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { INTERVALS, FAST_FROM, isFast, fastBySchedule, setFast, revisionQueue, addDays, buildSession, credit, applyMark, status, summary, seconds } from '../docs/js/schedule.js';

const DATA = JSON.parse(readFileSync(new URL('../docs/data/sentences.json', import.meta.url), 'utf8'));
const S = DATA.sentences;
const rng = (seed => () => (seed = (seed * 16807) % 2147483647) / 2147483647)(42);
const playsOf = queue => queue.reduce((m, id) => (m[id] = (m[id] || 0) + 1, m), {});

test('audio index: every file is whole frames at 6000 bytes a second', () => {
  assert.equal(DATA.bytesPerSecond, 6000);
  for (const s of S) assert.equal(s.bytes % 144, 0, s.id);
  assert.equal(new Set(S.map(s => s.id)).size, S.length);
});

test('addDays crosses month and year ends', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2027-02-27', 2), '2027-03-01');
});

test('first session: new sentences at the set rate, each heard at least twice, time filled', () => {
  const { queue, newIds, seconds: used } = buildSession(S, {}, '2027-01-01', 1200, 5, rng);
  assert.equal(newIds.length, 10);                       // 5 for each ten minutes
  assert.deepEqual(newIds, S.slice(0, 10).map(s => s.id)); // in file order
  const plays = playsOf(queue);
  for (const id of newIds) assert.ok(plays[id] >= 2, id);
  assert.deepEqual(Object.keys(plays).sort(), newIds.slice().sort());
  assert.ok(used <= 1200 && used > 1200 - 30, `filled ${used}`);
  for (let i = 1; i < queue.length; i++) assert.notEqual(queue[i], queue[i - 1]);
});

test('credit: one step a day, and the due date follows the intervals', () => {
  let p = credit({}, { a: 3 }, '2027-01-01');
  assert.deepEqual(p.a, { n: 1, last: '2027-01-01', due: '2027-01-02', plays: 3, dropped: false });
  p = credit(p, { a: 2 }, '2027-01-01');                 // same day again: no second step
  assert.equal(p.a.n, 1); assert.equal(p.a.plays, 5);
  p = credit(p, { a: 1 }, '2027-01-02');
  assert.equal(p.a.n, 2); assert.equal(p.a.due, '2027-01-03');
  p = credit(p, { a: 1 }, '2027-01-03');
  assert.equal(p.a.due, '2027-01-05');                   // third interval is two days
});

test('a sentence is heard after every gap, at full speed after the last two, then retires', () => {
  let p = {}, day = '2027-01-01'; const gaps = [], fast = [];
  for (let i = 0; i <= INTERVALS.length; i++) {
    fast.push(isFast(p.a)); const before = day;
    p = credit(p, { a: 1 }, day);
    if (i < INTERVALS.length) { assert.equal(status(p.a), 'active'); day = p.a.due; gaps.push((Date.parse(day) - Date.parse(before)) / 864e5); }
  }
  assert.deepEqual(gaps, [1, 1, 2, 3, 5, 8, 13, 21, 34, 55]);
  assert.equal(status(p.a), 'retired');
  assert.equal(FAST_FROM, 9);
  assert.deepEqual(fast, [false, false, false, false, false, false, false, false, false, true, true]);
});

test('second day: due sentences come back and new ones are added', () => {
  const d1 = buildSession(S, {}, '2027-01-01', 1200, 5, rng);
  const p = credit({}, playsOf(d1.queue), '2027-01-01');
  const d2 = buildSession(S, p, '2027-01-02', 1200, 5, rng);
  const heard = new Set(d2.queue);
  for (const id of d1.newIds) assert.ok(heard.has(id), `due sentence ${id} missing`);
  assert.equal(d2.newIds.length, 10);
  assert.ok(d2.newIds.every(id => !d1.newIds.includes(id)));
  assert.equal(summary(S, p, '2027-01-02').due, 10);
});

test('marks: drop removes, more brings back tomorrow, less moves on', () => {
  let p = credit({}, { a: 1, b: 1, c: 1 }, '2027-01-01');
  p.a = applyMark(p.a, 'drop', '2027-01-01');
  p.b = applyMark({ ...p.b, n: 4 }, 'more', '2027-01-01');
  p.c = applyMark(p.c, 'less', '2027-01-01');
  assert.equal(status(p.a), 'dropped');
  assert.equal(p.b.n, 2); assert.equal(p.b.due, '2027-01-02');
  assert.equal(p.c.n, 3); assert.equal(p.c.due, '2027-01-03');
  const fake = [{ id: 'a', bytes: 60000 }, { id: 'b', bytes: 60000 }, { id: 'c', bytes: 60000 }];
  const q = buildSession(fake, p, '2027-01-02', 600, 5, rng).queue;
  assert.ok(!q.includes('a'));
  assert.ok(q.includes('b'));
});

test('a short session never exceeds the time asked for', () => {
  for (const t of [300, 600, 1800, 2700]) {
    const { queue } = buildSession(S, {}, '2027-01-01', t, 5, rng);
    const byId = new Map(S.map(s => [s.id, s]));
    const total = queue.reduce((a, id) => a + seconds(byId.get(id)), 0);
    assert.ok(total <= t, `${t}: ${total}`);
  }
});

test('new sentences come only from the situations allowed; started ones still return', () => {
  const list = [
    { id: 'a1', situation: 'A', bytes: 60000 }, { id: 'a2', situation: 'A', bytes: 60000 },
    { id: 'b1', situation: 'B', bytes: 60000 }, { id: 'b2', situation: 'B', bytes: 60000 },
  ];
  const progress = { a1: { n: 1, last: '2027-01-01', due: '2027-01-02', plays: 2, dropped: false } };
  const plan = buildSession(list, progress, '2027-01-03', 600, 8, () => 0.5, s => s.situation === 'B');
  assert.deepEqual(plan.newIds.sort(), ['b1', 'b2']);
  assert.ok(plan.queue.includes('a1'), 'the started sentence from A is still reviewed');
  assert.ok(!plan.queue.includes('a2'), 'the unstarted sentence from A is left alone');
});

test('a full-speed sentence is planned by the length of its full-speed file', () => {
  const list = [{ id: 'a', situation: 'A', bytes: 60000, fast: 48000 }, { id: 'b', situation: 'A', bytes: 60000 }];
  const rec = n => ({ n, last: '2027-01-01', due: '2027-02-01', plays: n, dropped: false });
  const plan = buildSession(list, { a: rec(9), b: rec(9) }, '2027-02-01', 18, 8, () => 0.5);
  assert.deepEqual(plan.fast, ['a']);                    // b has no full-speed file, so it stays at the slow one
  assert.equal(plan.seconds, 18);                        // 8 s for a, 10 s for b
  assert.equal(seconds(list[0], true), 8);
});

test('hearing a sentence before it is due earns no step', () => {
  let p = credit({}, { a: 2 }, '2027-01-01');            // new: step 1, due on the 2nd
  p = credit(p, { a: 1 }, '2027-01-02');                 // due: step 2, due on the 3rd
  p = credit(p, { a: 1 }, '2027-01-03');                 // due: step 3, due on the 5th
  p = credit(p, { a: 3 }, '2027-01-04');                 // early: plays counted, nothing else
  assert.equal(p.a.n, 3); assert.equal(p.a.due, '2027-01-05'); assert.equal(p.a.plays, 7);
});

test('the 100% switch: full speed early, and back again, without touching the schedule', () => {
  const rec = { n: 3, last: '2027-01-03', due: '2027-01-05', plays: 6, dropped: false };
  assert.equal(isFast(rec), false);
  const on = setFast(rec, true);
  assert.deepEqual(on, { ...rec, fast: true });          // nothing else moves
  assert.equal(isFast(on), true); assert.equal(fastBySchedule(on), false);
  const off = setFast(on, false);
  assert.deepEqual(off, rec);                            // the field is removed, not set to false
  assert.equal('fast' in off, false);
  assert.equal(setFast(undefined, true), undefined);     // a sentence not yet started has no record to switch
  assert.equal(isFast({ ...rec, fast: false }), false);
  // The schedule's own full speed cannot be switched off.
  const late = { ...rec, n: FAST_FROM };
  assert.equal(fastBySchedule(late), true); assert.equal(isFast(setFast(late, false)), true);
});

test('a switched sentence keeps its switch through listening and marks', () => {
  let p = { a: setFast({ n: 2, last: '2027-01-02', due: '2027-01-03', plays: 4, dropped: false }, true) };
  p = credit(p, { a: 2 }, '2027-01-03');
  assert.equal(p.a.fast, true); assert.equal(p.a.n, 3); assert.equal(p.a.due, '2027-01-05');
  assert.equal(applyMark(p.a, 'more', '2027-01-03').fast, true);
  assert.equal(applyMark(p.a, 'less', '2027-01-03').fast, true);
  assert.equal(applyMark(p.a, 'drop', '2027-01-03').fast, true);
});

test('a switched sentence is planned from its full-speed file, by that file\'s length', () => {
  const list = [{ id: 'a', situation: 'A', bytes: 60000, fast: 48000 }, { id: 'b', situation: 'A', bytes: 60000, fast: 48000 }];
  const rec = { n: 2, last: '2027-01-02', due: '2027-01-03', plays: 4, dropped: false };
  const plan = buildSession(list, { a: setFast(rec, true), b: rec }, '2027-01-03', 18, 8, () => 0.5);
  assert.deepEqual(plan.fast, ['a']);
  assert.equal(plan.seconds, 18);                        // 8 s for a at full speed, 10 s for b
});

test('a revision plays the started sentences of one situation once each, and changes nothing', () => {
  const list = ['a1', 'a2', 'a3', 'a4', 'a5'].map(id => ({ id, situation: 'A', bytes: 60000 })).concat([{ id: 'b1', situation: 'B', bytes: 60000 }]);
  const rec = n => ({ n, last: '2027-01-02', due: '2027-01-03', plays: n, dropped: false });
  const progress = { a1: rec(1), a2: { ...rec(3), dropped: true }, a3: rec(INTERVALS.length + 1), a5: setFast(rec(2), true), b1: rec(1) };
  const before = JSON.stringify(progress);
  const q = revisionQueue(list, progress, 'A', () => 0.5);
  assert.deepEqual([...q].sort(), ['a1', 'a3', 'a5']);     // not the dropped one, not the one never started, not another situation's; the finished one is in
  assert.equal(JSON.stringify(progress), before);
  assert.deepEqual(revisionQueue(list, progress, 'C'), []);
  assert.deepEqual(revisionQueue(list, {}, 'A'), []);
  // With `all`: the one never started joins; the dropped one stays out; still nothing changes.
  assert.deepEqual([...revisionQueue(list, progress, 'A', () => 0.5, true)].sort(), ['a1', 'a3', 'a4', 'a5']);
  assert.equal(revisionQueue(list, {}, 'A', Math.random, true).length, 5);
  assert.equal(JSON.stringify(progress), before);
  // The order is random: over many draws every sentence turns up first.
  const firsts = new Set(); for (let i = 0; i < 200; i++) firsts.add(revisionQueue(list, progress, 'A')[0]);
  assert.equal(firsts.size, 3);
});
