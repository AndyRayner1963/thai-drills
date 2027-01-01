// Everything the phone remembers, in localStorage under one prefix.
//   progress   id -> record (see schedule.js)
//   settings   { token, owner, repo, newPer10, showText, minutes, off, reviseFast, reviseAll }   off: situations not to
//              start new sentences from; reviseFast: a revision plays at 100%; reviseAll: it includes sentences not yet started
//   session    the session in hand, so a closed app can pick it up again
//   pending    finished sessions not yet copied to the data repository

const PREFIX = 'thai-drills.';
const DEFAULTS = { token: '', owner: 'AndyRayner1963', repo: 'thai-drills-data', newPer10: 8, showText: false, minutes: 20, off: [], reviseFast: false, reviseAll: false };

function read(key, fallback) {
  try { const v = localStorage.getItem(PREFIX + key); return v === null ? fallback : JSON.parse(v); } catch { return fallback; }
}
function write(key, value) {
  try { localStorage.setItem(PREFIX + key, JSON.stringify(value)); return true; } catch { return false; }
}

export const store = {
  progress: () => read('progress', {}),
  saveProgress: p => write('progress', p),
  settings: () => ({ ...DEFAULTS, ...read('settings', {}) }),
  saveSettings: patch => write('settings', { ...store.settings(), ...patch }),
  session: () => read('session', null),
  saveSession: s => write('session', s),
  clearSession: () => { try { localStorage.removeItem(PREFIX + 'session'); } catch { /* nothing to clear */ } },
  pending: () => read('pending', []),
  savePending: list => write('pending', list),
  resetProgress: () => { write('progress', {}); store.clearSession(); },
};
