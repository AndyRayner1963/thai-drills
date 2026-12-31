# -*- coding: utf-8 -*-
"""
check_sentences.py — every word of every drill sentence must be one Andy already knows.

A word passes if it is in his two word lists or the course's COMMON set (through the Thai course's
pack_common.py), is a card or a declared word of a situation pack, or is listed in sentences/words.tsv
(kind "name": names of people, places, brands and dishes; kind "part": a word he knows only inside a
longer phrase, which must be found in a list phrase; kind "noted": allowed for the reason in its note;
kind "new": a word he does not know, brought in on purpose, with its English in the note.  The app shows a
new word and its English with every sentence that uses it.  A new word should be used at least twice).  The word lists are his own and stay out of this repository.

Run     PACK_WORK=<folder with known.json and paiboon.py> python3 tools/check_sentences.py <course tools/build folder> sentences/*.tsv
Prints  the words that do not pass, repeated Thai lines and repeated ids.  Exit code 1 if there are any.
"""
import collections, csv, os, re, sys

build = sys.argv[1]; files = sys.argv[2:]
sys.path.insert(0, build)
import pack_common as pc

def literal(path, name):
    m = re.search(r"^" + name + r" = (\{.*?\})\s*$", open(path, encoding="utf8").read(), re.S | re.M)
    return eval(m.group(1), {"_V2": []}) if m else set()
def cards(path):
    s = open(path, encoding="utf8").read(); i = s.index("V = ["); j = s.index("\n]", i)
    return {t for th, *_ in eval(s[i + 4:j + 2]) for t in th.split()}

allowed = set()
for f in sorted(os.listdir(build)):
    if re.fullmatch(r"content_s\d+\.py", f):
        p = os.path.join(build, f); allowed |= cards(p) | literal(p, "EXTRA")
here = os.path.dirname(os.path.abspath(__file__))
bad_part, new, known_new = [], {}, []
for r in csv.DictReader(open(os.path.join(here, "..", "sentences", "words.tsv"), encoding="utf8"), delimiter="\t"):
    allowed.add(r["word"])
    if r["kind"] == "part" and not pc.in_phrase(r["word"]): bad_part.append(r["word"])
    if r["kind"] == "noted" and not r["note"].strip(): bad_part.append(r["word"])
    if r["kind"] == "new":
        new[r["word"]] = 0
        if not r["note"].strip(): bad_part.append(r["word"])
        if pc.is_known(r["word"]): known_new.append(r["word"])

miss, thai, ids, n = collections.OrderedDict(), collections.Counter(), collections.Counter(), 0
for path in files:
    for r in csv.DictReader(open(path, encoding="utf8"), delimiter="\t"):
        n += 1; ids[r["id"]] += 1; thai[pc.show(r["thai"])] += 1
        assert r["form"] in ("polite", "everyday", "you"), r
        for t in pc.toks(r["thai"]):
            if t in new: new[t] += 1
            if not (pc.is_known(t) or t in allowed): miss.setdefault(t, r["id"])
dup_th = [k for k, v in thai.items() if v > 1]; dup_id = [k for k, v in ids.items() if v > 1]
print(f"{n} sentences; words not known: {list(miss.items())}")
for w in miss:                                   # where a missing word does occur in the lists, to help decide
    print("   ", w, [e for e in list(pc.entries) + list(pc.learning) if w in e][:5])
print(f"new words: {len(new)}; used fewer than twice: {[w for w, c in new.items() if c < 2]}; already known: {known_new}")
print("listed as part of a phrase but found in none, or without a note:", bad_part)
print("repeated Thai:", dup_th, "| repeated ids:", dup_id)
sys.exit(1 if miss or bad_part or dup_th or dup_id or known_new else 0)
