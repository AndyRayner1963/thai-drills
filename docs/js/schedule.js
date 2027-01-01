// The schedule: which sentences a session plays, and what a day's listening does to a sentence.
// Pure functions, no DOM and no storage, so they can be tested with node.
//
// A sentence's record: { n, last, due, plays, dropped, fast }
//   n       steps earned: days on which it was heard when new or due
//   last    the last such day (YYYY-MM-DD)
//   due     the day it is next due
//   plays   every play, for interest only
//   dropped true once Andy has marked it "Drop"
//   fast    true while Andy has the sentence switched to 100% speed; absent otherwise
// A sentence with no record is new.  It retires once it has been heard after the last gap: n > INTERVALS.length.
// It is played from its full-speed file, where there is one, from FAST_FROM listening days onwards, and before
// that whenever Andy has switched it to 100%.  Speed and spacing are separate: the switch never moves a sentence
// along the schedule.

/** Days until a sentence is due again after the nth day on which it was heard. */
export const INTERVALS = [1, 1, 2, 3, 5, 8, 13, 21, 34, 55];
/** A sentence already heard on this many days is played at 100% speed: the hearings after the 34- and 55-day gaps. */
export const FAST_FROM = 9;
/** Full speed because of where the sentence is on the schedule; Andy's switch cannot turn this off. */
export function fastBySchedule(rec) { return !!rec && rec.n >= FAST_FROM; }
export function isFast(rec) { return !!rec && (rec.n >= FAST_FROM || rec.fast === true); }
/** Andy's 100% switch for one sentence.  Returns a new record; the schedule is untouched.  A sentence with no record has none to switch. */
export function setFast(rec, on) {
  if (!rec) return rec;
  const { fast, ...rest } = rec;
  return on ? { ...rest, fast: true } : rest;
}
/** Every audio file is 48 kbit/s constant bit rate: 6000 bytes a second, exactly. */
export const BYTES_PER_SECOND = 6000;

export function addDays(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  const p = n => String(n).padStart(2, '0');
  return `${t.getUTCFullYear()}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())}`;
}

/** Length of a sentence's file; `fast` asks for the full-speed file, used if the sentence has one. */
export function seconds(sentence, fast = false) { return (fast && sentence.fast ? sentence.fast : sentence.bytes) / BYTES_PER_SECOND; }

/** new | active | retired | dropped */
export function status(rec) {
  if (!rec) return 'new';
  if (rec.dropped) return 'dropped';
  if (rec.n > INTERVALS.length) return 'retired';
  return 'active';
}

function dueAfter(n, today) { return addDays(today, INTERVALS[Math.min(Math.max(n, 1), INTERVALS.length) - 1]); }

export function summary(sentences, progress, today) {
  const s = { total: sentences.length, fresh: 0, active: 0, retired: 0, dropped: 0, due: 0 };
  for (const x of sentences) {
    const rec = progress[x.id]; const st = status(rec);
    if (st === 'new') s.fresh++; else s[st]++;
    if (st === 'active' && rec.due <= today) s.due++;
  }
  return s;
}

function shuffled(list, rng) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/**
 * Choose and order one session.
 *   1. Sentences that are due, oldest first, as far as the time allows.
 *   2. New sentences, in file order: `newPer10` for each ten minutes asked for.  Each is played twice in the
 *      first pass, a few sentences apart.
 *   3. If time is left: active sentences not yet due and not heard today, soonest due first.
 *   4. If time is still left: the same set again in a fresh random order, pass after pass, until the time is filled.
 * Returns { queue: [ids in play order], newIds, seconds, fast: [ids to play from the full-speed file] }.
 */
export function buildSession(sentences, progress, today, targetSeconds, newPer10, rng = Math.random, allowNew = null) {
  const sec = s => seconds(s, isFast(progress[s.id]));
  const order = new Map(sentences.map((s, i) => [s.id, i]));
  const byId = new Map(sentences.map(s => [s.id, s]));
  const active = sentences.filter(s => status(progress[s.id]) === 'active');
  const bySoonest = (a, b) => (progress[a.id].due < progress[b.id].due ? -1 : progress[a.id].due > progress[b.id].due ? 1 : order.get(a.id) - order.get(b.id));
  const due = active.filter(s => progress[s.id].due <= today).sort(bySoonest);
  const early = active.filter(s => progress[s.id].due > today && progress[s.id].last !== today).sort(bySoonest);
  // allowNew, when given, says which sentences may be started; ones already started come back regardless.
  const fresh = sentences.filter(s => status(progress[s.id]) === 'new' && (!allowNew || allowNew(s)));

  let used = 0;
  const reviews = [], news = [];
  for (const s of due) { if (used + sec(s) > targetSeconds) break; reviews.push(s); used += sec(s); }
  const maxNew = Math.max(1, Math.round(targetSeconds / 600 * newPer10));
  for (const s of fresh) {
    if (news.length >= maxNew || used + 2 * sec(s) > targetSeconds) break;
    news.push(s); used += 2 * sec(s);
  }
  for (const s of early) { if (used + sec(s) > targetSeconds) break; reviews.push(s); used += sec(s); }

  // First pass: a new sentence, two reviews, the new sentence again, and so on.
  const first = [];
  const pendingRepeat = [];
  let r = 0;
  // With no reviews to put between them, a new sentence's repeat waits for the next new one: N1 N2 N1 N3 N2 …
  for (const n of news) {
    first.push(n.id);
    let between = 0;
    for (; between < 2 && r < reviews.length; between++) first.push(reviews[r++].id);
    pendingRepeat.push(n.id);
    if (between > 0 || pendingRepeat.length > 1) first.push(pendingRepeat.shift());
  }
  while (pendingRepeat.length) { const id = pendingRepeat.shift(); if (first[first.length - 1] !== id) first.push(id); }
  while (r < reviews.length) first.push(reviews[r++].id);

  // Further passes over the same set, in a new order each time, until the time is filled.
  const queue = first.slice();
  const set = [...new Set(first)];
  let guard = 0;
  while (set.length && used < targetSeconds && guard++ < 50) {
    let added = false;
    for (const id of shuffled(set, rng)) {
      if (queue[queue.length - 1] === id) continue;
      const d = sec(byId.get(id));
      if (used + d > targetSeconds) continue;
      queue.push(id); used += d; added = true;
    }
    if (!added) break;
  }
  return { queue, newIds: news.map(s => s.id), seconds: used, fast: [...new Set(queue)].filter(id => isFast(progress[id]) && byId.get(id).fast) };
}

/**
 * Record a day's listening.  `plays` maps id -> times heard in the session.
 * A sentence moves one step along the schedule at most once a day, and only when it is new or due.  Returns a new progress object.
 */
export function credit(progress, plays, today) {
  const out = { ...progress };
  for (const [id, count] of Object.entries(plays)) {
    if (!count) continue;
    const old = out[id] || { n: 0, last: null, due: today, plays: 0, dropped: false };
    const rec = { ...old, plays: (old.plays || 0) + count };
    // A step is earned only on or after the day the sentence is due.  Heard early, as a filler, it keeps its date:
    // otherwise spare listening time would carry a sentence up the ladder a step a day and undo the spacing.
    if (rec.last !== today && (!out[id] || old.due <= today)) { rec.n = old.n + 1; rec.last = today; rec.due = dueAfter(rec.n, today); }
    out[id] = rec;
  }
  return out;
}

/**
 * Andy's mark at the end of a session: 'more' | 'less' | 'drop' | 'ok'.
 *   more  back two steps, and due again tomorrow
 *   less  forward two steps (it may retire)
 *   drop  never played again
 */
export function applyMark(rec, mark, today) {
  if (!rec || mark === 'ok') return rec;
  if (mark === 'drop') return { ...rec, dropped: true };
  if (mark === 'more') return { ...rec, n: Math.max(1, rec.n - 2), due: addDays(today, 1) };
  if (mark === 'less') { const n = Math.min(INTERVALS.length + 1, rec.n + 2); return { ...rec, n, due: dueAfter(n, today) }; }
  return rec;
}

/**
 * Revision of one situation: every sentence in it that has been started and not dropped, finished ones
 * included, once each in a random order.  With `all`, the sentences not yet started as well, for a run through
 * a whole situation; dropped ones stay out.  It reads the progress and changes nothing: a revision earns no
 * steps and leaves no record, so a sentence not yet started is still new afterwards.
 */
export function revisionQueue(sentences, progress, situation, rand = Math.random, all = false) {
  const ids = sentences.filter(s => s.situation === situation && (progress[s.id] ? !progress[s.id].dropped : all)).map(s => s.id);
  for (let i = ids.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [ids[i], ids[j]] = [ids[j], ids[i]]; }
  return ids;
}
