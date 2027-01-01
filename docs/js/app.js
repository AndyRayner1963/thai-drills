// Thai Drills: listening drills that know where you are up to.
//
// How a session works
//   1. schedule.js chooses the sentences and their order for the length asked for.
//   2. The MP3s for that order are fetched and joined, byte for byte, into ONE long clip.  Every file is
//      plain constant-bit-rate frames (see tools/make_sentence_audio.py), so the join is a valid MP3 and a
//      sentence's place in it is exactly its byte offset / 6000 seconds.
//   3. One <audio> element plays the clip.  The phone treats it like a podcast, so it should keep playing
//      with the screen locked: no script has to run to move from one sentence to the next.
//   4. Where playback has reached tells the app which sentences were heard.  Finish opens the review.
//
// A revision is the same clip and player for one situation, with a session marked `revise`.  Nothing about it is
// kept: it is never saved on the phone, earns no steps and leaves no session record.

import { buildSession, credit, applyMark, summary, status, isFast, fastBySchedule, setFast, revisionQueue, BYTES_PER_SECOND } from './schedule.js';
import { store } from './store.js';
import { getRepo, getFile, putFile } from './github.js';

const VERSION = self.DRILLS_VERSION || '0.0.0';
const LENGTHS = [10, 20, 30, 45];
const $app = document.getElementById('app');
const $toast = document.getElementById('toast');
const audio = new Audio();
audio.preload = 'auto';

const state = {
  screen: 'loading',      // loading | home | building | player | review | settings | situations | revise | error
  sentences: [], byId: new Map(),
  progress: store.progress(),
  settings: store.settings(),
  session: null,           // { id, date, queue, ends[], total, pos, startedAt, hiddenTicks, resumed }; a revision adds { revise: true, situation }
  blobUrl: null,
  marks: {},               // review screen: id -> more | ok | less | drop
  speeds: {},              // review screen: id -> true (100%) | false (80%), for the switches pressed
  sync: { state: 'idle', text: '' },
  error: '',
};

// ---------------------------------------------------------------- small helpers
function h(spec, attrs, ...kids) {
  const [tag, ...cls] = spec.split('.');
  const el = document.createElement(tag || 'div');
  if (cls.length) el.className = cls.join(' ');
  if (attrs && (attrs instanceof Node || typeof attrs !== 'object' || Array.isArray(attrs))) { kids.unshift(attrs); attrs = null; }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value' && 'value' in el) el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid);
  return el;
}
const pad = n => String(n).padStart(2, '0');
const clock = s => `${Math.floor(s / 60)}:${pad(Math.floor(s % 60))}`;
function today() { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function uuid() { return crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`; }
let toastTimer = null;
function toast(text) {
  $toast.textContent = text; $toast.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => $toast.classList.remove('show'), 3200);
}
function go(screen) { state.screen = screen; render(); }

// ---------------------------------------------------------------- the joined clip
async function fetchBytes(id, fast) {
  const path = fast ? `audio/fast/${id}.mp3` : `audio/${id}.mp3`;
  const res = await fetch(path);
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

/** Fetch each different file once, then lay the files end to end in queue order. */
async function buildClip(queue, fast, onProgress) {
  const unique = [...new Set(queue)];
  const files = new Map();
  let done = 0;
  const workers = Array.from({ length: 6 }, async () => {
    while (unique.length) {
      const id = unique.shift();
      files.set(id, await fetchBytes(id, fast.has(id)));
      onProgress(++done);
    }
  });
  await Promise.all(workers);
  const ends = []; let bytes = 0;
  const parts = queue.map(id => { const f = files.get(id); bytes += f.length; ends.push(bytes / BYTES_PER_SECOND); return f; });
  return { blob: new Blob(parts, { type: 'audio/mpeg' }), ends, total: bytes / BYTES_PER_SECOND };
}

function releaseClip() {
  audio.pause();
  if (state.blobUrl) { audio.removeAttribute('src'); audio.load(); URL.revokeObjectURL(state.blobUrl); state.blobUrl = null; }
}

/** Index of the sentence playing at time t, and how many are complete. */
function indexAt(ends, t) {
  let lo = 0, hi = ends.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (ends[mid] <= t + 0.05) lo = mid + 1; else hi = mid; }
  return lo;
}

// ---------------------------------------------------------------- session life
async function startSession(minutes) {
  store.saveSettings({ minutes }); state.settings = store.settings();
  const off = new Set(state.settings.off || []);
  const plan = buildSession(state.sentences, state.progress, today(), minutes * 60, state.settings.newPer10, Math.random, s => !off.has(s.situation));
  if (!plan.queue.length) { toast('Nothing to play: every sentence is retired or dropped.'); return; }
  state.session = { id: uuid(), date: today(), queue: plan.queue, newIds: plan.newIds, fast: plan.fast, ends: [], total: 0, pos: 0,
    startedAt: new Date().toISOString(), hiddenTicks: 0, resumed: 0 };
  await prepare(0);
}

async function prepare(seekTo) {
  const ses = state.session;
  state.building = { done: 0, of: new Set(ses.queue).size };
  go('building');
  try {
    const clip = await buildClip(ses.queue, new Set(ses.fast || []), done => { state.building.done = done; renderBuilding(); });
    ses.ends = clip.ends; ses.total = clip.total;
    releaseClip();
    state.blobUrl = URL.createObjectURL(clip.blob);
    audio.src = state.blobUrl;
    state.seekTo = seekTo;
    keep();
    nameClip();
    go('player');
  } catch (e) {
    if (ses.revise || !store.session()) state.session = null;      // a new session that never loaded; a saved one stays on offer
    state.error = `The audio could not be loaded (${e.message}).  Check the connection and try again.`;
    go('home');
  }
}

// A revision of one situation: the sentences already started (or all of them, by the choice on the Revise
// screen), once each, shuffled.  The session is held in memory only and a session in hand stays saved,
// untouched, for afterwards.
async function startRevision(situation) {
  const queue = revisionQueue(state.sentences, state.progress, situation, Math.random, !!state.settings.reviseAll);
  if (!queue.length) { toast('Nothing to revise there yet.'); return; }
  state.session = { id: 'revision', revise: true, situation, date: today(), queue, newIds: [], fast: state.settings.reviseFast ? queue : [],
    ends: [], total: 0, pos: 0, startedAt: new Date().toISOString(), hiddenTicks: 0, resumed: 0 };
  await prepare(0);
}
function endRevision() {
  releaseClip(); state.session = null;
  go('home');
  toast('Revision finished.  Nothing was recorded.');
}

/** Save the session in hand on the phone.  A revision is never saved. */
function keep() { if (state.session && !state.session.revise) store.saveSession(sessionForStore()); }
function nameClip() {
  if (!('mediaSession' in navigator)) return;
  const ses = state.session;
  try { navigator.mediaSession.metadata = new MediaMetadata({ title: 'Thai Drills', artist: ses && ses.revise ? `Revision · ${ses.situation}` : 'Listening session' }); } catch { /* optional */ }
}

function sessionForStore() {
  const s = state.session;
  return { id: s.id, date: s.date, queue: s.queue, newIds: s.newIds, fast: s.fast || [], pos: s.pos, total: s.total, startedAt: s.startedAt, hiddenTicks: s.hiddenTicks, resumed: s.resumed };
}

function notePosition() {
  const ses = state.session;
  if (!ses || state.screen !== 'player') return;
  const t = audio.currentTime || 0;
  if (t > ses.pos) ses.pos = t;
  if (document.hidden) ses.hiddenTicks++;
  if (!notePosition.last || Date.now() - notePosition.last > 4000) { notePosition.last = Date.now(); keep(); }
  renderPlayerLive();
}

function playsUpTo(ses, pos) {
  const ends = ses.ends.length ? ses.ends : endsFromIndex(ses.queue, ses.fast);
  const complete = indexAt(ends, pos);
  const plays = {};
  for (let i = 0; i < complete; i++) plays[ses.queue[i]] = (plays[ses.queue[i]] || 0) + 1;
  return { plays, complete };
}
function endsFromIndex(queue, fast) {
  const f = new Set(fast || []); let b = 0;
  return queue.map(id => { const s = state.byId.get(id); return (b += (f.has(id) && s.fast ? s.fast : s.bytes)) / BYTES_PER_SECOND; });
}

function finishSession() {
  const ses = state.session; if (!ses) return;
  audio.pause();
  if (ses.revise) return endRevision();
  if ((audio.currentTime || 0) > ses.pos) ses.pos = audio.currentTime;
  keep();
  state.marks = {}; state.speeds = {};
  go('review');
}

async function saveReview() {
  const ses = state.session;
  const { plays, complete } = playsUpTo(ses, ses.pos);
  const day = ses.date;
  let progress = credit(state.progress, plays, day);
  for (const [id, mark] of Object.entries(state.marks)) if (progress[id]) progress[id] = applyMark(progress[id], mark, day);
  for (const [id, on] of Object.entries(state.speeds)) if (progress[id]) progress[id] = setFast(progress[id], on);
  state.progress = progress; store.saveProgress(progress);
  const record = {
    format: 1, id: ses.id, date: day, startedAt: ses.startedAt, finishedAt: new Date().toISOString(),
    secondsPlanned: Math.round(ses.total), secondsHeard: Math.round(Math.min(ses.pos, ses.total)),
    sentencesComplete: complete, plays, newIds: ses.newIds || [],
    marks: Object.fromEntries(Object.entries(state.marks).filter(([, m]) => m !== 'ok')),
    test: { lockedUpdates: ses.hiddenTicks, resumed: ses.resumed, app: VERSION, agent: navigator.userAgent },
  };
  store.savePending([...store.pending(), record]);
  store.clearSession(); releaseClip(); state.session = null;
  go('home');
  toast('Saved on this phone.');
  syncNow();
}

// ---------------------------------------------------------------- copy to the private data repository
function cfg() { const s = state.settings; return { token: s.token, owner: s.owner, repo: s.repo }; }

// A change made outside a session (the 100% switch on the Situations screen) is copied a few seconds after the last press.
let syncTimer = null, syncAgain = false;
function syncSoon() { clearTimeout(syncTimer); syncTimer = setTimeout(syncNow, 4000); }

async function syncNow() {
  if (!state.settings.token) { state.sync = { state: 'notoken', text: '' }; renderStrip(); return; }
  if (state.sync.state === 'busy') { syncAgain = true; return; }
  state.sync = { state: 'busy', text: '' }; renderStrip();
  try {
    let pending = store.pending();
    while (pending.length) {
      const rec = pending[0];
      const path = `sessions/${rec.date.slice(0, 4)}/${rec.date}_${rec.id}.json`;
      const existing = await getFile(cfg(), path);
      if (!existing) await putFile(cfg(), path, JSON.stringify(rec, null, 1) + '\n', null, `Session ${rec.date}`);
      pending = pending.slice(1); store.savePending(pending);
    }
    const body = JSON.stringify({ format: 1, savedAt: new Date().toISOString(), progress: state.progress }, null, 1) + '\n';
    const old = await getFile(cfg(), 'progress.json');
    if (!old || old.text !== body) await putFile(cfg(), 'progress.json', body, old ? old.sha : null, `Progress ${today()}`);
    state.sync = { state: 'ok', text: '' };
  } catch (e) {
    const why = e.kind === 'offline' ? 'No connection' : e.kind === 'auth' ? 'GitHub refused the token' :
      (e.kind === 'notfound' || e.kind === 'forbidden') ? 'Data repository not found, or the token cannot write to it' : `GitHub error ${e.status || ''}`;
    state.sync = { state: e.kind === 'offline' ? 'offline' : 'bad', text: why };
  }
  renderStrip();
  if (syncAgain) { syncAgain = false; if (state.sync.state === 'ok') syncNow(); }
}

// ---------------------------------------------------------------- screens
function strip() {
  const waiting = store.pending().length;
  const s = state.sync;
  let cls = '', b = '', rest = '';
  if (!state.settings.token) { cls = waiting ? 'waiting' : ''; b = 'Not connected'; rest = waiting ? ` · ${waiting} session${waiting > 1 ? 's' : ''} on this phone only` : ' · progress stays on this phone'; }
  else if (s.state === 'busy') { b = 'Saving to GitHub…'; }
  else if (s.state === 'bad') { cls = 'bad'; b = s.text; rest = ' · progress is safe on this phone'; }
  else if (s.state === 'offline') { cls = 'waiting'; b = 'Offline'; rest = waiting ? ` · ${waiting} to upload` : ''; }
  else if (waiting) { cls = 'waiting'; b = `${waiting} to upload`; }
  else { cls = 'ok'; b = 'Saved to GitHub'; }
  return h('button.strip.' + (cls || 'plain'), { type: 'button', id: 'strip', onclick: () => (state.settings.token ? syncNow() : go('settings')) },
    h('span.left', h('span.dot'), h('b', b), rest), h('span.right', `v${VERSION}`));
}
function renderStrip() { const old = document.getElementById('strip'); if (old) old.replaceWith(strip()); }

function home() {
  const sum = summary(state.sentences, state.progress, today());
  const saved = (state.session && !state.session.revise ? state.session : null) || store.session();
  const kids = [];
  if (state.error) { kids.push(h('div.banner.bad', state.error)); state.error = ''; }
  if (saved && saved.queue && saved.queue.length) {
    kids.push(h('div.banner', `A session from ${saved.date} stopped at ${clock(saved.pos || 0)} of ${clock(saved.total || 0)}.`,
      h('div.btnrow',
        h('button.btn.primary', { type: 'button', 'data-action': 'resume', onclick: resumeSaved }, 'Carry on'),
        h('button.btn.secondary', { type: 'button', 'data-action': 'finish-saved', onclick: () => { state.session = { ...saved, ends: [], hiddenTicks: saved.hiddenTicks || 0, resumed: saved.resumed || 0 }; state.marks = {}; state.speeds = {}; go('review'); } }, 'Finish and review'))));
  }
  kids.push(h('div.stats',
    stat(sum.due, 'due today'), stat(sum.active, 'in rotation'), stat(sum.fresh, 'not started'), stat(sum.retired + sum.dropped, 'finished')));
  const sits = situationList();
  const on = sits.filter(x => x.on);
  const waiting = on.reduce((n, x) => n + x.fresh, 0);
  kids.push(h('button.btn.secondary.pickrow', { type: 'button', 'data-action': 'situations', onclick: () => go('situations') },
    h('span', on.length === sits.length ? `All ${sits.length} situations` : `${on.length} of ${sits.length} situations`),
    h('span.muted', `${waiting} not started  ›`)));
  kids.push(h('p.section-title', 'Session length'));
  kids.push(h('div.seg', LENGTHS.map(m => h('button' + (m === state.settings.minutes ? '.on' : ''), { type: 'button', 'data-minutes': m,
    onclick: () => { store.saveSettings({ minutes: m }); state.settings = store.settings(); render(); } }, `${m} min`))));
  kids.push(h('button.big', { type: 'button', 'data-action': 'build', disabled: !!(saved && saved.queue && saved.queue.length), onclick: () => startSession(state.settings.minutes) }, 'Build session'));
  kids.push(h('p.hint', waiting ? `Up to ${Math.round(state.settings.minutes / 10 * state.settings.newPer10)} new sentences, after any that are due.  Stop whenever you like: the app counts only what you heard.`
    : 'No new sentences are left in the ticked situations, so a session will be reviews only.  Tick more situations to start new ones.'));
  kids.push(h('button.btn.secondary.pickrow', { type: 'button', 'data-action': 'revise', onclick: () => go('revise') },
    h('span', 'Revise a situation'), h('span.muted', 'not recorded  ›')));
  return [
    h('header.head', h('div.titles', h('h1', 'Thai Drills'), h('p', `${sum.total} sentences`)),
      h('button.end', { type: 'button', 'data-action': 'settings', onclick: () => go('settings') }, 'Settings')),
    strip(),
    h('main.main.pad-bottom', kids),
  ];
}
// One entry for each situation, in the order of the sentence list: how many sentences, how many not yet
// started, and whether new sentences may come from it.
function situationList() {
  const off = new Set(state.settings.off || []);
  const map = new Map();
  for (const s of state.sentences) {
    if (!map.has(s.situation)) map.set(s.situation, { name: s.situation, no: s.id.slice(0, 2), total: 0, fresh: 0, on: !off.has(s.situation) });
    const x = map.get(s.situation); x.total += 1;
    if (!state.progress[s.id]) x.fresh += 1;
  }
  return [...map.values()].sort((a, b) => (a.no < b.no ? -1 : a.no > b.no ? 1 : 0));
}
function setOff(list) { store.saveSettings({ off: list }); state.settings = store.settings(); render(); }

// The 100% switch for a whole situation.  It covers the sentences already started and still in rotation; ones
// started later begin at 80%.  A sentence at full speed by the schedule stays there whatever is pressed.
function situationSpeed(name) {
  const live = state.sentences.filter(s => s.situation === name && status(state.progress[s.id]) === 'active');
  const mine = live.filter(s => !fastBySchedule(state.progress[s.id]));
  const fast = live.filter(s => isFast(state.progress[s.id])).length;
  return { fast, all: live.length > 0 && fast === live.length, mine };
}
function toggleSituationSpeed(name) {
  const sp = situationSpeed(name);
  if (!sp.mine.length) return;
  const progress = { ...state.progress };
  for (const s of sp.mine) progress[s.id] = setFast(progress[s.id], !sp.all);
  state.progress = progress; store.saveProgress(progress);
  render(); syncSoon();
}

function situations() {
  const sits = situationList();
  const off = new Set(state.settings.off || []);
  const rows = sits.map(x => {
    const sp = situationSpeed(x.name);
    return h('div.pick' + (x.on ? '.on' : ''), { 'data-situation': x.name },
      h('button.pickmain', { type: 'button', 'data-action': 'tick', 'aria-pressed': x.on ? 'true' : 'false',
        onclick: () => { if (off.has(x.name)) off.delete(x.name); else off.add(x.name); setOff([...off]); } },
        h('span.tick', x.on ? '✓' : ''),
        h('span.names', h('span.name', x.name),
          h('span.muted', `${x.total - x.fresh} of ${x.total} started` + (sp.fast ? `  ·  ${sp.all ? 'all' : sp.fast} at 100%` : '')))),
      h('button.speed' + (sp.all ? '.on' : sp.fast ? '.some' : ''), { type: 'button', 'data-action': 'speed', disabled: !sp.mine.length,
        'aria-pressed': sp.all ? 'true' : 'false', 'aria-label': `${x.name}: 100% speed`, onclick: () => toggleSituationSpeed(x.name) }, '100%'));
  });
  return [
    h('header.head.withback', h('button.back', { type: 'button', 'data-action': 'home', onclick: () => go('home') }, '‹ Back'), h('div.titles', h('h1', 'Situations'))),
    h('main.main.pad-bottom',
      h('p.hint', 'New sentences come only from the ticked situations.  A sentence you have already started keeps coming back until it is finished, ticked or not.'),
      h('p.hint', '100% plays the sentences you have started in a situation at full speed from the next session.  Press again to go back to 80%.'),
      h('div.btnrow',
        h('button.btn.secondary', { type: 'button', 'data-action': 'all', onclick: () => setOff([]) }, 'Tick all'),
        h('button.btn.secondary', { type: 'button', 'data-action': 'none', onclick: () => setOff(sits.map(x => x.name)) }, 'Untick all')),
      h('div.picks', rows)),
  ];
}

// Choose a situation to revise.  Each row says how many sentences it would play and for how long.
function revise() {
  const fast = !!state.settings.reviseFast, all = !!state.settings.reviseAll;
  const choose = patch => { store.saveSettings(patch); state.settings = store.settings(); render(); };
  const setFastAll = on => choose({ reviseFast: on });
  const rows = situationList().map(x => {
    const ids = revisionQueue(state.sentences, state.progress, x.name, () => 0, all);
    const secs = ids.reduce((n, id) => { const s = state.byId.get(id); return n + (fast && s.fast ? s.fast : s.bytes); }, 0) / BYTES_PER_SECOND;
    return h('div.pick' + (ids.length ? '.on' : ''), { 'data-situation': x.name },
      h('button.pickmain', { type: 'button', 'data-action': 'revise-start', disabled: !ids.length, onclick: () => startRevision(x.name) },
        h('span.names', h('span.name', x.name),
          h('span.muted', ids.length ? `${ids.length} sentence${ids.length > 1 ? 's' : ''}  ·  about ${Math.max(1, Math.round(secs / 60))} min` : 'none started yet')),
        ids.length ? h('span.chev', '▶') : null));
  });
  return [
    h('header.head.withback', h('button.back', { type: 'button', 'data-action': 'home', onclick: () => go('home') }, '‹ Back'), h('div.titles', h('h1', 'Revise'))),
    h('main.main.pad-bottom',
      h('p.hint', 'Plays one situation, once each in a random order: the sentences you have started, finished ones included, or all of them.  Nothing is recorded: no steps are earned, no session is saved, and a sentence you have not started stays not started.'),
      h('p.section-title', 'Sentences'),
      h('div.seg', h('button' + (all ? '' : '.on'), { type: 'button', 'data-revise-set': 'started', onclick: () => choose({ reviseAll: false }) }, 'Started'),
        h('button' + (all ? '.on' : ''), { type: 'button', 'data-revise-set': 'all', onclick: () => choose({ reviseAll: true }) }, 'All')),
      h('p.section-title', 'Speed'),
      h('div.seg', h('button' + (fast ? '' : '.on'), { type: 'button', 'data-revise-speed': '80', onclick: () => setFastAll(false) }, '80%'),
        h('button' + (fast ? '.on' : ''), { type: 'button', 'data-revise-speed': '100', onclick: () => setFastAll(true) }, '100%')),
      h('p.section-title', 'Situation'),
      h('div.picks', rows)),
  ];
}

function stat(n, label) { return h('div.stat', h('b', String(n)), h('span', label)); }

async function resumeSaved() {
  const saved = store.session(); if (!saved) return;
  state.session = { ...saved, ends: [], hiddenTicks: saved.hiddenTicks || 0, resumed: (saved.resumed || 0) + 1 };
  await prepare(Math.max(0, (saved.pos || 0) - 3));
}

function building() {
  return [
    h('header.head', h('div.titles', h('h1', 'Building'), h('p', 'Joining the sentences into one clip'))),
    h('main.main', h('div.card.center', h('progress', { id: 'buildbar', max: state.building.of, value: state.building.done }),
      h('p.hint', { id: 'buildtext' }, `${state.building.done} of ${state.building.of} files`))),
  ];
}
function renderBuilding() {
  const bar = document.getElementById('buildbar'), text = document.getElementById('buildtext');
  if (bar) bar.value = state.building.done;
  if (text) text.textContent = `${state.building.done} of ${state.building.of} files`;
}

function player() {
  const ses = state.session;
  const show = state.settings.showText;
  return [
    h('header.head', h('div.titles', h('h1', ses.revise ? 'Revision' : 'Session'), h('p', { id: 'count' }, '')),
      h('button.end', { type: 'button', 'data-action': 'finish', onclick: finishSession }, 'Finish')),
    h('main.main.pad-bottom',
      h('div.card.center',
        h('button.play', { type: 'button', id: 'play', 'data-action': 'play', 'aria-label': 'Play or pause', onclick: togglePlay }, '▶'),
        h('progress', { id: 'bar', max: Math.max(1, Math.round(ses.total)), value: 0 }),
        h('p.time', { id: 'time' }, `0:00 / ${clock(ses.total)}`)),
      h('div.card' + (show ? '' : '.hidden'), { id: 'textcard' }, h('p.thai', { id: 'th' }, ''), h('p.en', { id: 'en' }, ''), h('p.new', { id: 'nw' }, '')),
      h('button.btn.secondary', { type: 'button', 'data-action': 'text', onclick: () => { store.saveSettings({ showText: !state.settings.showText }); state.settings = store.settings(); render(); renderPlayerLive(); } }, show ? 'Hide the words' : 'Show the words'),
      h('div.btnrow',
        h('button.btn.secondary', { type: 'button', 'data-action': 'back', onclick: () => skip(-1) }, '◀ Sentence'),
        h('button.btn.secondary', { type: 'button', 'data-action': 'next', onclick: () => skip(1) }, 'Sentence ▶')),
      h('p.hint', ses.revise ? `Revising ${ses.situation}.  Nothing is recorded.  Press Finish when you have heard enough.`
        : 'Press play, lock the phone and listen.  When you stop, open the app and press Finish.')),
  ];
}

function togglePlay() {
  if (audio.paused) {
    const p = audio.play();
    if (p && p.catch) p.catch(e => toast(`Could not play: ${e.message}`));
  } else audio.pause();
}
function skip(dir) {
  // Forward: the start of the next sentence.  Back: the start of this one, or of the one before
  // if this one has only just begun.
  const ses = state.session; const t = audio.currentTime || 0;
  const i = indexAt(ses.ends, t);
  const startOf = k => (k > 0 ? ses.ends[k - 1] : 0);
  let target;
  if (dir > 0) target = i < ses.queue.length - 1 ? ses.ends[i] : undefined;
  else target = t - startOf(i) > 2 ? startOf(i) : startOf(Math.max(0, i - 1));
  if (target !== undefined) audio.currentTime = target;
}
function renderPlayerLive() {
  if (state.screen !== 'player') return;
  const ses = state.session; const t = audio.currentTime || 0;
  const i = Math.min(indexAt(ses.ends, t), ses.queue.length - 1);
  const s = state.byId.get(ses.queue[i]);
  const set = (id, text) => { const el = document.getElementById(id); if (el && el.textContent !== text) el.textContent = text; };
  set('count', `Sentence ${i + 1} of ${ses.queue.length}` + (ses.revise ? `  ·  ${ses.situation}` : ''));
  set('time', `${clock(t)} / ${clock(ses.total)}`);
  set('play', audio.paused ? '▶' : '❚❚');
  const bar = document.getElementById('bar'); if (bar) bar.value = Math.round(t);
  if (s) { set('th', s.th); set('en', s.en); set('nw', newWords(s)); }
}

// The words in a sentence that are new to the learner, with their English: "ครบ = complete · โอน = to transfer".
function newWords(s) { return (s.nw || []).map(([th, en]) => `${th} = ${en}`).join('  ·  '); }

function review() {
  const ses = state.session;
  const { plays, complete } = playsUpTo(ses, ses.pos);
  const ids = Object.keys(plays);
  const rows = ids.map(id => {
    const s = state.byId.get(id); const mark = state.marks[id] || 'ok';
    // The 100% switch: lit and fixed where the schedule already plays the sentence at full speed.
    const rec = state.progress[id]; const fixed = fastBySchedule(rec);
    const on = fixed || (id in state.speeds ? state.speeds[id] : !!(rec && rec.fast));
    return h('div.card.rev', { 'data-id': id },
      h('div.revtop', h('p.thai', s.th),
        h('button.speed' + (on ? '.on' : '') + (fixed ? '.fixed' : ''), { type: 'button', 'data-speed': on ? 'fast' : 'slow', disabled: fixed,
          'aria-pressed': on ? 'true' : 'false', 'aria-label': '100% speed', onclick: () => { state.speeds[id] = !on; render(); } }, '100%')),
      h('p.en', `${s.en}  ·  heard ${plays[id]}×${fixed ? '  ·  100% by schedule' : ''}`), s.nw ? h('p.new', newWords(s)) : null,
      h('div.seg.small', [['more', 'More often'], ['ok', 'OK'], ['less', 'Less often'], ['drop', 'Drop']].map(([m, label]) =>
        h('button' + (m === mark ? '.on' : ''), { type: 'button', 'data-mark': m, onclick: () => { state.marks[id] = m; render(); } }, label))));
  });
  const fresh = new Map();
  ids.forEach(id => (state.byId.get(id).nw || []).forEach(([th, en]) => fresh.set(th, en)));
  return [
    h('header.head', h('div.titles', h('h1', 'Review'), h('p', `${ids.length} sentences · ${clock(Math.min(ses.pos, ses.total || ses.pos))} heard`))),
    h('main.main',
      ids.length ? h('p.hint', 'Leave a sentence on OK, or say how often you want it.  Drop removes it for good.  100% plays it at full speed from the next session; press again to go back to 80%.') :
        h('div.banner', 'No sentence was heard to the end, so nothing will be recorded.'),
      fresh.size ? h('div.card.words', h('p.section-title', 'New words in this session'),
        [...fresh].map(([th, en]) => h('p.word', h('span.thai', th), h('span.en', en)))) : null,
      rows),
    h('footer.dock', h('button.big', { type: 'button', 'data-action': 'save-review', onclick: saveReview }, 'Save')),
  ];
}

function settings() {
  const s = state.settings;
  const tokenBox = s.token
    ? [h('p.row', 'Token saved, ending ', h('b.mono', s.token.slice(-4))),
       h('div.btnrow', h('button.btn.danger', { type: 'button', 'data-action': 'remove-token', onclick: () => { store.saveSettings({ token: '' }); state.settings = store.settings(); render(); } }, 'Remove token'),
         h('button.btn.secondary', { type: 'button', 'data-action': 'test', onclick: testConnection }, 'Test connection'))]
    : [h('label.lab', { for: 'token' }, 'Paste a token that can write to the data repository'),
       h('input.field.mono', { id: 'token', type: 'password', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', placeholder: 'github_pat_…' }),
       h('div.btnrow', h('button.btn.primary', { type: 'button', 'data-action': 'save-token', onclick: () => {
         const t = document.getElementById('token').value.trim(); if (!t) return;
         store.saveSettings({ token: t }); state.settings = store.settings(); render(); testConnection(); } }, 'Save token'))];
  const stepper = h('div.stepper',
    h('button.pm', { type: 'button', 'data-action': 'new-minus', onclick: () => setNew(-1) }, '−'),
    h('b', { id: 'newper' }, String(s.newPer10)),
    h('button.pm', { type: 'button', 'data-action': 'new-plus', onclick: () => setNew(1) }, '+'));
  return [
    h('header.head.withback', h('button.back', { type: 'button', 'data-action': 'home', onclick: () => go('home') }, '‹ Back'), h('div.titles', h('h1', 'Settings'))),
    h('main.main.pad-bottom',
      h('section.card', h('h2', 'New sentences for each ten minutes'), stepper,
        h('p.row', 'More means faster progress through the list and fewer repeats of each sentence in a session.')),
      h('section.card', h('h2', 'Data repository'),
        h('p.row', h('span.mono', `${s.owner}/${s.repo}`)),
        h('p.row', 'Progress and a record of each session are copied there, so that Claude can read them at a review.  The token stays on this phone and is sent only to api.github.com.'),
        tokenBox, h('p.row', { id: 'testresult' }, '')),
      h('section.card', h('h2', 'Start again'),
        h('p.row', 'Clears what this phone knows about every sentence.  Records already on GitHub are not touched.'),
        h('div.btnrow', h('button.btn.danger', { type: 'button', 'data-action': 'reset', onclick: () => {
          if (state.confirmReset) { store.resetProgress(); state.progress = {}; state.session = null; state.confirmReset = false; releaseClip(); toast('Progress cleared.'); go('home'); }
          else { state.confirmReset = true; render(); } } }, state.confirmReset ? 'Press again to clear everything' : 'Clear progress'))),
      h('p.hint', `Thai Drills ${VERSION}`)),
  ];
}
function setNew(d) {
  const n = Math.min(20, Math.max(2, state.settings.newPer10 + d));
  store.saveSettings({ newPer10: n }); state.settings = store.settings();
  const el = document.getElementById('newper'); if (el) el.textContent = String(n);
}
async function testConnection() {
  const out = () => document.getElementById('testresult');
  if (out()) out().textContent = 'Testing…';
  try { const r = await getRepo(cfg()); if (out()) out().textContent = r && r.permissions && r.permissions.push ? 'Connected: the token can write to the repository.' : 'Connected, but the token cannot write to the repository.'; syncNow(); }
  catch (e) { if (out()) out().textContent = e.kind === 'offline' ? 'No connection.' : e.kind === 'auth' ? 'GitHub refused the token.' : 'Repository not found, or the token cannot see it.'; }
}

function render() {
  const screens = { home, building, player, review, settings, situations, revise,
    loading: () => [h('main.main', h('p.hint', 'Loading…'))],
    error: () => [h('main.main', h('div.banner.bad', state.error))] };
  if (state.screen !== 'settings') state.confirmReset = false;
  // Drawing the same screen again (after a mark, a switch or a tick) must leave the list where it was scrolled to.
  const before = $app.dataset.screen === state.screen ? $app.querySelector('.main') : null;
  const top = before ? before.scrollTop : 0;
  $app.replaceChildren(...screens[state.screen]());
  $app.dataset.screen = state.screen;
  if (top) { const main = $app.querySelector('.main'); if (main) main.scrollTop = top; }
  if (state.screen === 'player') renderPlayerLive();
}

// ---------------------------------------------------------------- audio events
audio.addEventListener('loadedmetadata', () => {
  if (state.seekTo) { try { audio.currentTime = state.seekTo; } catch { /* stays at the start */ } state.seekTo = 0; }
  renderPlayerLive();
});
for (const ev of ['timeupdate', 'pause', 'play', 'ended', 'seeked']) audio.addEventListener(ev, notePosition);
audio.addEventListener('ended', () => { if (state.session) { state.session.pos = state.session.total; keep(); } });
audio.addEventListener('error', () => { if (state.screen === 'player') toast('The clip could not be played on this phone.'); });
document.addEventListener('visibilitychange', () => {
  if (!state.session || state.screen !== 'player') return;
  if ((audio.currentTime || 0) > state.session.pos) state.session.pos = audio.currentTime;
  keep();
  renderPlayerLive();
});
window.addEventListener('pagehide', () => { if (state.session && state.screen === 'player') { if ((audio.currentTime || 0) > state.session.pos) state.session.pos = audio.currentTime; keep(); } });
if ('mediaSession' in navigator) {
  try {
    navigator.mediaSession.metadata = new MediaMetadata({ title: 'Thai Drills', artist: 'Listening session' });
    navigator.mediaSession.setActionHandler('play', () => audio.play());
    navigator.mediaSession.setActionHandler('pause', () => audio.pause());
    navigator.mediaSession.setActionHandler('nexttrack', () => skip(1));
    navigator.mediaSession.setActionHandler('previoustrack', () => skip(-1));
  } catch { /* lock-screen buttons are optional */ }
}

// ---------------------------------------------------------------- start
async function registerWorker() {
  if (!('serviceWorker' in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' });
    // A new version takes over as soon as it has been fetched, so the next launch shows it.  The page
    // in hand keeps the files it loaded.
    const promote = w => { if (w && navigator.serviceWorker.controller) w.postMessage({ type: 'SKIP_WAITING' }); };
    promote(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      if (w) w.addEventListener('statechange', () => { if (w.state === 'installed') promote(w); });
    });
  } catch { /* the app works without it, online */ }
}

async function start() {
  render();
  registerWorker();
  try {
    const res = await fetch('data/sentences.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    state.sentences = data.sentences;
    state.byId = new Map(data.sentences.map(s => [s.id, s]));
  } catch (e) {
    state.error = `The sentence list could not be loaded (${e.message}).`;
    return go('error');
  }
  // A sentence removed from the list since a session was saved would break that session.
  const saved = store.session();
  if (saved && !saved.queue.every(id => state.byId.has(id))) store.clearSession();
  go('home');
  if (state.settings.token) syncNow();
}

// Exposed for the automated check only (tests/smoke.py).
self.__drills = { state, audio };
start();
