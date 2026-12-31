# Thai Drills

A phone web app for Thai listening practice: recorded sentences, repeated on a schedule, for as long as you want to listen.

- `docs/` is the app, served by GitHub Pages.  Plain HTML, CSS and JavaScript; no build step.
- `docs/data/sentences.json` is the sentence list and `docs/audio/` holds one MP3 for each sentence.
- `tools/make_sentence_audio.py` makes both from the voice scripts of the Thai course.
- `tests/`: `node --test tests/schedule.test.js` checks the schedule; `python3 tests/smoke.py` runs a whole session in Chrome.
- Bump `docs/version.js` for every app change: phones fetch the new version in the background and use it from the next launch.

## How It Works

1. `docs/js/schedule.js` chooses a session: sentences that are due, then new ones at a set rate, then repeats to fill the time.
2. `docs/js/app.js` joins that session's MP3s into one long clip and plays it, so the phone has nothing to do between sentences and can stay locked.
3. Where playback stopped tells the app what was heard.  A sentence moves one step along its schedule for each day it is heard, and retires after eight.
4. At the end of a session each sentence can be marked More often, Less often or Drop.

Every MP3 is constant bit rate, 48 kbit/s at 24 kHz, with no tag, no Xing header and no bit reservoir.  That is what makes the files safe to join, and makes a file's length exactly its size divided by 6000.

This repository holds no progress data and no credentials.  Progress lives on the phone and is copied to a separate private repository.
