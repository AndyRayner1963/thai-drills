// The one place the app version lives.  Bump it for every app change: the service worker caches the app
// files under this version, so a new value makes the phone fetch the new set and use it from the next launch.
// Loaded as a classic script by index.html and by sw.js (importScripts).
self.DRILLS_VERSION = '0.11.0';
