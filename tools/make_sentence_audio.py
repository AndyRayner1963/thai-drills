# -*- coding: utf-8 -*-
"""
make_sentence_audio.py — one MP3 for each drill sentence, plus the index the app reads.

Each MP3 is: the Thai at 80% (clause by clause, with a clear pause between clauses), a pause to work out
the meaning, the English, then the Thai again and a closing gap.  The pauses are inside the file, so the
phone has no timing to do.

The files are plain constant-bit-rate MP3 frames (48 kbit/s, 24 kHz, mono, 144 bytes a frame, no ID3 tag,
no Xing header, no bit reservoir).  That lets the app join any number of them end to end into one long
clip, and makes a file's length exactly bytes / 6000 seconds.

Input   sentences/*.tsv: id, situation, family, form, thai, english.  The Thai is written with a space
        between words and | between clauses.  Row order is the order in which the app brings sentences in.
        sentences/words.tsv: a word of kind "new" there is one the learner does not know yet; each sentence
        that uses it carries the word and its English in the index ("nw"), for the app to show.
Output  <out>/audio/<id>.mp3, the same sentence with the Thai at full speed in <out>/audio/fast/<id>.mp3 (the app
        plays that one once a sentence is far up its schedule), and <out>/data/sentences.json
Run     python3 tools/make_sentence_audio.py <out folder> sentences/batch-01.tsv [more .tsv ...] [--budget 150]
Needs   pip install edge-tts, and ffmpeg.

A run can be stopped and repeated: voice clips are cached in ~/drill_audio_cache, and a finished MP3 is
made again only if its sentence has changed.  --budget N stops the run after about N seconds with the
message "run again"; the index is written only by the run that finishes everything.
"""
import asyncio, csv, hashlib, json, os, re, subprocess, sys, time

try:
    import edge_tts
except ImportError:
    sys.exit("edge-tts is not installed.  Run:  pip install edge-tts")

THAI, ENGLISH = "th-TH-NiwatNeural", "en-GB-SoniaNeural"
SLOW, NORMAL, HZ = "-20%", "+0%", 24000
RECIPE = "v1|0.2|0.6|2.5|0.8|1.8"          # change this when the layout of a file changes
CACHE = os.path.join(os.path.expanduser("~"), "drill_audio_cache")
START = time.time()

def join(seg):
    """Close up Thai words; keep a space either side of a Latin word or a number, and after ๆ."""
    out = ""
    for t in seg.split():
        latin = bool(re.search(r"[A-Za-z0-9]", t))
        if out and (latin or re.search(r"[A-Za-z0-9]$", out) or out.endswith("ๆ")): out += " "
        out += t
    return out
def clauses(thai): return [join(seg) for seg in thai.split("|") if seg.strip()]

def key(voice, rate, text):
    return hashlib.sha1(f"{voice}|{rate}|{text}".encode("utf-8")).hexdigest()[:20] + ".mp3"

async def fetch(text, voice, rate, sem, budget):
    fn = os.path.join(CACHE, key(voice, rate, text))
    if os.path.exists(fn): return True
    async with sem:
        for attempt in range(3):
            if time.time() - START > budget: return False
            try:
                await asyncio.wait_for(edge_tts.Communicate(text, voice, rate=rate).save(fn + ".part"), timeout=15)
                if os.path.getsize(fn + ".part") > 500:
                    os.replace(fn + ".part", fn); return True
            except Exception:
                pass
            await asyncio.sleep(1.0)
    print("no audio:", text[:40]); return False

def pcm(text, voice, rate):
    fn = os.path.join(CACHE, key(voice, rate, text))
    return subprocess.run(["ffmpeg", "-v", "error", "-i", fn, "-af",
        "silenceremove=start_periods=1:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_threshold=-45dB,areverse",
        "-f", "s16le", "-ac", "1", "-ar", str(HZ), "-"], capture_output=True, check=True).stdout

def gap(s): return b"\x00\x00" * int(HZ * s)
def secs(b): return len(b) / 2 / HZ

def encode(data, fn):
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "s16le", "-ar", str(HZ), "-ac", "1", "-i", "-",
                    "-codec:a", "libmp3lame", "-b:a", "48k", "-reservoir", "0",
                    "-write_xing", "0", "-id3v2_version", "0", "-write_id3v1", "0", fn], input=data, check=True)

async def main():
    args = sys.argv[1:]; budget = 1e9
    if "--budget" in args:
        i = args.index("--budget"); budget = float(args[i + 1]); del args[i:i + 2]
    out, files = args[0], args[1:]
    os.makedirs(os.path.join(out, "audio", "fast"), exist_ok=True); os.makedirs(os.path.join(out, "data"), exist_ok=True)
    os.makedirs(CACHE, exist_ok=True)
    here = os.path.dirname(os.path.abspath(__file__))
    new = {r["word"]: r["note"] for r in csv.DictReader(open(os.path.join(here, "..", "sentences", "words.tsv"), encoding="utf-8-sig"), delimiter="\t") if r["kind"] == "new"}
    items = []
    for path in files:
        for r in csv.DictReader(open(path, encoding="utf-8-sig"), delimiter="\t"):
            cl = clauses(r["thai"])
            items.append(dict(id=r["id"], situation=r["situation"], family=r["family"], form=r["form"],
                              th=" ".join(cl), en=r["english"].replace("  ", " "), _cl=cl))
            nw = [[w, new[w]] for w in dict.fromkeys(r["thai"].replace("|", " ").split()) if w in new]
            if nw: items[-1]["nw"] = nw
    assert len({i["id"] for i in items}) == len(items), "an id is used twice"

    sem = asyncio.Semaphore(4); jobs = []
    for it in items:
        jobs += [fetch(c, THAI, SLOW, sem, budget) for c in it["_cl"]] + [fetch(it["en"], ENGLISH, NORMAL, sem, budget)]
    for it in items:                       # the full-speed clips come after every slow one, so a short run still finishes the slow set
        jobs += [fetch(c, THAI, NORMAL, sem, budget) for c in it["_cl"]]
    res = await asyncio.gather(*jobs)
    if not all(res): sys.exit(f"{sum(res)} of {len(res)} clips ready; run again")

    made_fn = os.path.join(out, "audio", "made.json")
    made = json.load(open(made_fn)) if os.path.exists(made_fn) else {}
    done = 0
    def check(fn):
        b = os.path.getsize(fn); head = open(fn, "rb").read(2)
        assert b % 144 == 0 and head[0] == 0xFF and (head[1] & 0xE0) == 0xE0, (fn, b, head)
        return b
    for it in items:
        for rate, sub, field in ((SLOW, "", "bytes"), (NORMAL, "fast", "fast")):
            fn = os.path.join(out, "audio", sub, it["id"] + ".mp3")
            stamp = hashlib.sha1(f"{RECIPE}{'|fast' if sub else ''}|{THAI}|{ENGLISH}|{'|'.join(it['_cl'])}|{it['en']}".encode("utf-8")).hexdigest()
            k = it["id"] + ("/fast" if sub else "")
            if not (made.get(k) == stamp and os.path.exists(fn)):
                if time.time() - START > budget:
                    json.dump(made, open(made_fn, "w"))
                    sys.exit(f"{done} of {2 * len(items)} files ready; run again")
                thai = gap(0.6).join(pcm(c, THAI, rate) for c in it["_cl"])
                data = gap(0.2) + thai + gap(max(2.5, secs(thai))) + pcm(it["en"], ENGLISH, NORMAL) + gap(0.8) + thai + gap(1.8)
                encode(data, fn); made[k] = stamp
            it[field] = check(fn); done += 1
        it["voice"] = "niwat"; del it["_cl"]
    json.dump(made, open(made_fn, "w"))
    json.dump(dict(format=1, bytesPerSecond=6000, sentences=items),
              open(os.path.join(out, "data", "sentences.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    tot = sum(i["bytes"] for i in items)
    fast = sum(i["fast"] for i in items)
    print(f"{len(items)} sentences, {tot / 1e6:.1f} MB, {tot / 6000 / 60:.1f} minutes; at full speed {fast / 1e6:.1f} MB, {fast / 6000 / 60:.1f} minutes")

if __name__ == "__main__":
    asyncio.run(main())
