# Thai Drills

A phone web app for Thai listening practice: recorded sentences, repeated on a schedule, for as long as you want to listen.

- `docs/` is the app, served by GitHub Pages.  Plain HTML, CSS and JavaScript; no build step.
- `sentences/*.tsv` is where sentences are written: id, situation, family, form (polite, everyday or you), Thai, English.  Row order is the order in which the app brings them in.  An id is never reused or changed, because listening progress is kept against it.
- `sentences/words.tsv` lists what `tools/check_sentences.py` accepts on top of the learner's own word lists: names, words he knows inside a longer phrase, and new words brought in on purpose, each with its English.  The app shows a new word under every sentence that uses it and lists a session's new words at the review.
- `tools/make_sentence_audio.py` makes `docs/data/sentences.json` and one MP3 for each sentence in `docs/audio/` from those files.
- `tests/`: `node --test tests/schedule.test.js` checks the schedule; `python3 tests/smoke.py` runs a whole session in Chrome.
- `mac/` runs on the Mac, not the phone: `drillsync.py` pulls this repository and the private data repository and writes a summary for the Helm app (`drills.json`, two lines of text, and `Drills.html`, a page with charts) to `~/Library/Application Support/Thai Drills/`.  `setup.command` installs the launch agent that runs it every 15 minutes.  The Mac needs only `mac/`, `docs/js/` and `docs/data/`: clone with `git clone --filter=blob:none --sparse`, then `git sparse-checkout set mac docs/js docs/data`.
- Bump `docs/version.js` for every app change: phones fetch the new version in the background and use it from the next launch.

## How It Works

1. `docs/js/schedule.js` chooses a session: sentences that are due, then new ones at a set rate, then repeats to fill the time.
2. `docs/js/app.js` joins that session's MP3s into one long clip and plays it, so the phone has nothing to do between sentences and can stay locked.
3. Where playback stopped tells the app what was heard.  A sentence earns one step on its schedule each day it is heard when new or due; the gaps between steps are 1, 1, 2, 3, 5, 8, 13, 21, 34 and 55 days, and it retires after the last.  Heard early, it earns nothing.  After the 34- and 55-day gaps it is played from `docs/audio/fast/`, with the Thai at full speed.
4. At the end of a session each sentence can be marked More often, Less often or Drop, and switched to 100%: it is then played from `docs/audio/fast/` from the next session on, wherever it is on the schedule, until the switch is pressed again.  The switch is the record's `fast` field and never moves the sentence along the schedule.
5. The Situations screen chooses which situations new sentences are started from.  Sentences already started keep returning whatever is ticked.  Its 100% switch sets or clears the `fast` field on every sentence of a situation that is started and still in rotation; sentences started later begin at 80%.
6. Revise a situation (from the home screen) plays one situation once through in a random order, at 80% or 100%: the sentences already started, finished ones included, or every sentence in it.  Dropped sentences are left out either way.  Nothing is recorded: the session is never saved on the phone, earns no steps and is not copied to the data repository.

Every MP3 is constant bit rate, 48 kbit/s at 24 kHz, with no tag, no Xing header and no bit reservoir.  That is what makes the files safe to join, and makes a file's length exactly its size divided by 6000.

This repository holds no progress data and no credentials.  Progress lives on the phone and is copied to a separate private repository.
