# -*- coding: utf-8 -*-
"""
make_sentence_audio.py — one MP3 for each drill sentence, plus the index the app reads.

Each MP3 is: the Thai at 80% (clause by clause, with a clear pause between clauses), a pause to work out
the meaning, the English, then the Thai again and a closing gap.  The pauses are inside the file, so the
phone has no timing to do.

The files are plain constant-bit-rate MP3 frames (48 kbit/s, 24 kHz, mono, 144 bytes a frame, no ID3 tag,
no Xing header, no bit reservoir).  That lets the app join any number of them end to end into one long
clip, and makes a file's length exactly bytes / 6000 seconds.

Input   voice scripts written by pack_common.py in the Thai course ("Pack S2 – Voice script.txt" and its
        English twin).  Only the [hear polite] and [hear everyday] sections are used.
Output  <out>/audio/<id>.mp3 and <out>/data/sentences.json
Run     python3 make_sentence_audio.py <out folder> <voice script> [<voice script> ...]
Needs   pip install edge-tts, and ffmpeg.  Clips are cached (same cache as make_drill_audio.py), so a run
        that stops early can be repeated.
"""
import asyncio, hashlib, json, os, re, subprocess, sys

try:
    import edge_tts
except ImportError:
    sys.exit("edge-tts is not installed.  Run:  pip install edge-tts")

THAI, ENGLISH = "th-TH-NiwatNeural", "en-GB-SoniaNeural"
SLOW, NORMAL, HZ = "-20%", "+0%", 24000
CACHE = os.path.join(os.path.expanduser("~"), "drill_audio_cache")

def parse(path):
    out, cur = [], None
    with open(path, encoding="utf-8-sig") as f:
        for line in f:
            line = line.strip()
            if not line: continue
            if line.startswith("#"):
                m = re.match(r"#\s*[A-Z]\.\s*\[(.+?)\]\s*(.*)", line)
                if m: cur = (m.group(1), m.group(2), []); out.append(cur)
                continue
            if cur: cur[2].append(line)
    return out

def key(voice, rate, text):
    return hashlib.sha1(f"{voice}|{rate}|{text}".encode("utf-8")).hexdigest()[:20] + ".mp3"

async def fetch(text, voice, rate, sem):
    fn = os.path.join(CACHE, key(voice, rate, text))
    if os.path.exists(fn): return True
    async with sem:
        for attempt in range(3):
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
    out, scripts = sys.argv[1], sys.argv[2:]
    os.makedirs(os.path.join(out, "audio"), exist_ok=True); os.makedirs(os.path.join(out, "data"), exist_ok=True)
    os.makedirs(CACHE, exist_ok=True)
    items = []
    for th_path in scripts:
        pack = re.match(r"Pack (\S+)", os.path.basename(th_path)).group(1)
        TH, EN = parse(th_path), parse(th_path[:-4] + " (English).txt")
        polite = {}
        for (tag, head, th), (_, _, en) in zip(TH, EN):
            if not tag.startswith("hear"): continue
            m = re.match(r"Move (\d+) – (.*)", head); move, title = int(m.group(1)), m.group(2)
            form = "polite" if tag == "hear polite" else "everyday"
            for i, (t, e) in enumerate(zip(th, en), 1):
                if form == "polite": polite[(move, i)] = t
                elif polite.get((move, i)) == t: continue          # same words in both forms: one item
                items.append(dict(id=f"{pack}-{move}{form[0]}{i:02d}", pack=pack, move=move, moveTitle=title,
                                  family=f"{pack}-{move}-{i:02d}", form=form, th=t, en=e))
    sem = asyncio.Semaphore(4); jobs = []
    for it in items:
        jobs += [fetch(c, THAI, SLOW, sem) for c in it["th"].split(" ")] + [fetch(it["en"], ENGLISH, NORMAL, sem)]
    res = await asyncio.gather(*jobs)
    if not all(res): sys.exit("some clips are missing; run again")
    for it in items:
        thai = gap(0.6).join(pcm(c, THAI, SLOW) for c in it["th"].split(" "))
        data = gap(0.2) + thai + gap(max(2.5, secs(thai))) + pcm(it["en"], ENGLISH, NORMAL) + gap(0.8) + thai + gap(1.8)
        fn = os.path.join(out, "audio", it["id"] + ".mp3")
        encode(data, fn)
        b = os.path.getsize(fn); head = open(fn, "rb").read(2)
        assert b % 144 == 0 and head[0] == 0xFF and (head[1] & 0xE0) == 0xE0, (fn, b, head)
        it["bytes"] = b; it["voice"] = "niwat"
    json.dump(dict(format=1, bytesPerSecond=6000, sentences=items),
              open(os.path.join(out, "data", "sentences.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    tot = sum(i["bytes"] for i in items)
    print(f"{len(items)} sentences, {tot / 1e6:.1f} MB, {tot / 6000 / 60:.1f} minutes")

if __name__ == "__main__":
    asyncio.run(main())
