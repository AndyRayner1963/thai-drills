// node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { INTERVALS, addDays, buildSession, credit, applyMark, status, summary, seconds } from '../docs/js/schedule.js';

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

test('a sentence retires after it has been heard on eight days', () => {
  let p = {}, day = '2027-01-01';
  for (let i = 0; i < INTERVALS.length; i++) { p = credit(p, { a: 1 }, day); day = p.a.due; }
  assert.equal(status(p.a), 'retired');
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
