#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Thai Drills on the Mac: fetch the listening records and summarise them for Helm.

What it does, each time it runs (a launch agent runs it every 15 minutes; see setup.command):
  1. `git pull` in the two clones: this repository (for the sentence list and the schedule) and the private
     data repository the phone writes to.
  2. Reads progress.json and sessions/ from the data clone.
  3. Writes, outside iCloud so that two Macs never write the same file:
       ~/Library/Application Support/Thai Drills/drills.json   two lines of text for Helm, and the numbers
       ~/Library/Application Support/Thai Drills/Drills.html   the same as a page with charts

The schedule (the gaps, and when a sentence goes to full speed) is read from docs/js/schedule.js at run
time, never copied here.  Python 3.9, standard library only: it runs on the Mac's own /usr/bin/python3.

Usage: drillsync.py [--app DIR] [--data DIR] [--out DIR] [--no-pull] [--today YYYY-MM-DD]
"""
import argparse, datetime, html, json, os, re, subprocess, sys, tempfile

HOME = os.path.expanduser("~")
DEFAULT_APP = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_DATA = os.path.join(HOME, "thai-drills-data")
DEFAULT_OUT = os.path.join(HOME, "Library", "Application Support", "Thai Drills")
LONG_GAP_DAYS = 21          # "how many sentences have reached the 21-day gap": the measure Helm shows
SPARK_DAYS = 14             # the bar in Helm's line
CHART_DAYS = 30             # the chart on the page
BARS = "▁▂▃▄▅▆▇█"           # ▁ is a day with no listening; the rest scale to the busiest day
MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]


# ------------------------------------------------------------------ reading
def pull(repo):
    """git pull --ff-only.  Returns '' on success, else one line saying why not."""
    if not os.path.isdir(os.path.join(repo, ".git")):
        return "no clone at %s" % repo
    env = dict(os.environ, GIT_TERMINAL_PROMPT="0")
    try:
        r = subprocess.run(["git", "-C", repo, "pull", "--ff-only", "--quiet"], capture_output=True, text=True, timeout=90, env=env)
    except Exception as e:                      # no git, or the pull hung
        return "git pull failed in %s: %s" % (os.path.basename(repo), e)
    if r.returncode == 0:
        return ""
    lines = (r.stderr or r.stdout).strip().splitlines()
    return "git pull failed in %s: %s" % (os.path.basename(repo), lines[-1] if lines else "exit %d" % r.returncode)


def read_schedule(app):
    """INTERVALS and FAST_FROM from the app's own schedule.js."""
    path = os.path.join(app, "docs", "js", "schedule.js")
    text = open(path, encoding="utf-8").read()
    m = re.search(r"export const INTERVALS\s*=\s*\[([^\]]+)\]", text)
    f = re.search(r"export const FAST_FROM\s*=\s*(\d+)", text)
    if not m or not f:
        raise SystemExit("drillsync: could not read INTERVALS and FAST_FROM from %s" % path)
    return [int(x) for x in m.group(1).split(",") if x.strip()], int(f.group(1))


def read_json(path, fallback):
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return fallback


def read_sessions(data):
    out = []
    root = os.path.join(data, "sessions")
    for folder, _dirs, files in os.walk(root):
        for name in files:
            if not name.endswith(".json"):
                continue
            s = read_json(os.path.join(folder, name), None)
            if isinstance(s, dict) and re.match(r"^\d{4}-\d{2}-\d{2}$", str(s.get("date", ""))):
                out.append(s)
    return sorted(out, key=lambda s: (s["date"], str(s.get("startedAt", ""))))


# ------------------------------------------------------------------ the summary
def status(rec, steps):
    """new | active | retired | dropped, as schedule.js has it."""
    if not rec:
        return "new"
    if rec.get("dropped"):
        return "dropped"
    if int(rec.get("n", 0)) > steps:
        return "retired"
    return "active"


def day_text(iso):
    d = datetime.date.fromisoformat(iso)
    return "%d %s" % (d.day, MONTHS[d.month - 1])


def minutes_text(seconds):
    m = int(round(seconds / 60.0))
    return "%d h %02d min" % (m // 60, m % 60) if m >= 60 else "%d min" % m


def spark(values):
    top = max(values) if values else 0
    if top <= 0:
        return BARS[0] * len(values)
    return "".join(BARS[0] if v <= 0 else BARS[max(1, min(len(BARS) - 1, int(round(v / top * (len(BARS) - 1)))))] for v in values)


def summarise(sentences, progress, sessions, intervals, fast_from, today):
    steps = len(intervals)
    long_step = next((i + 1 for i, gap in enumerate(intervals) if gap >= LONG_GAP_DAYS), steps + 1)
    long_gap = intervals[long_step - 1] if long_step <= steps else LONG_GAP_DAYS
    known = {s["id"]: s for s in sentences}
    recs = {i: r for i, r in progress.items() if i in known and isinstance(r, dict)}

    counts = {"total": len(sentences), "started": len(recs), "active": 0, "retired": 0, "dropped": 0, "long": 0, "due": 0, "fast": 0}
    by_step = [0] * (steps + 1)                 # index n: sentences in rotation with n steps earned (1..steps)
    sits = {}
    for s in sentences:
        x = sits.setdefault(s["situation"], {"name": s["situation"], "no": s["id"][:2], "total": 0, "started": 0, "active": 0, "finished": 0, "fast": 0})
        x["total"] += 1
        rec = recs.get(s["id"])
        st = status(rec, steps)
        if st == "new":
            continue
        n = int(rec.get("n", 0))
        x["started"] += 1
        counts[st] += 1
        if n >= long_step:
            counts["long"] += 1
        if st == "active":
            x["active"] += 1
            by_step[min(max(n, 1), steps)] += 1
            if str(rec.get("due", "")) <= today:
                counts["due"] += 1
            if n >= fast_from or rec.get("fast") is True:      # isFast in schedule.js
                counts["fast"] += 1
                x["fast"] += 1
        else:
            x["finished"] += 1
    counts["finished"] = counts["retired"] + counts["dropped"]

    per_day = {}
    for s in sessions:
        per_day[s["date"]] = per_day.get(s["date"], 0) + max(0, int(s.get("secondsHeard") or 0))
    t = datetime.date.fromisoformat(today)
    def window(days):
        return [(str(t - datetime.timedelta(days=k)), per_day.get(str(t - datetime.timedelta(days=k)), 0)) for k in range(days - 1, -1, -1)]
    last14 = window(SPARK_DAYS)
    last_session = sessions[-1]["date"] if sessions else None

    if not recs and not sessions:
        line1 = "nothing copied from the phone yet"
        line2 = "no sessions copied yet"
    else:
        line1 = "%s of %s started · %s in rotation · %s finished · %s at the %d-day gap or beyond" % (
            format(counts["started"], ","), format(counts["total"], ","), format(counts["active"], ","),
            format(counts["finished"], ","), format(counts["long"], ","), long_gap)
        line2 = "%s · %s · %s" % (spark([v for _d, v in last14]), minutes_text(sum(v for _d, v in last14)),
                                  "last session %s" % day_text(last_session) if last_session else "no sessions copied yet")
    return {
        "sentences": line1,
        "last %d days" % SPARK_DAYS: line2,
        "today": today,
        "lastSession": last_session,
        "counts": counts,
        "longGapDays": long_gap,
        "bySteps": [{"step": n, "gapDays": intervals[n - 1], "fullSpeed": n >= fast_from, "sentences": by_step[n]} for n in range(1, steps + 1)],
        "days": [{"date": d, "seconds": v} for d, v in window(CHART_DAYS)],
        "situations": sorted(sits.values(), key=lambda x: x["no"]),
        "sessions": len(sessions),
    }


# ------------------------------------------------------------------ the page
PAGE = """<!doctype html>
<html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Thai Drills</title>
<style>
:root{color-scheme:light;--page:#f9f9f9;--surface:#ffffff;--ink:#191919;--ink2:#666666;--grid:#e7e7e7;--axis:#c2c2c2;--series:#257de0;--track:#cce3fd;--ring:rgba(11,11,11,.10)}
@media (prefers-color-scheme:dark){:root{color-scheme:dark;--page:#0b0b0b;--surface:#191919;--ink:#efefef;--ink2:#9c9c9c;--grid:#303030;--axis:#474747;--series:#338ced;--track:#0e3d7e;--ring:rgba(255,255,255,.10)}}
*{box-sizing:border-box}body{margin:0;background:var(--page);color:var(--ink);font:15px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;padding:24px 16px}
.wrap{max-width:1000px;margin:0 auto}h1{font-size:22px;margin:0 0 2px}h2{font-size:15px;font-weight:600;margin:0 0 2px}
.sub{color:var(--ink2);font-size:13px;margin:0 0 18px}.cap{color:var(--ink2);font-size:12.5px;margin:0 0 10px}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-bottom:14px}
.tile,.card{background:var(--surface);border:1px solid var(--ring);border-radius:10px}
.tile{padding:12px 14px}.tile b{display:block;font-size:22px;font-weight:600;white-space:nowrap}.tile span{color:var(--ink2);font-size:12.5px}
.card{padding:16px 18px;margin-bottom:14px}.card svg{display:block;width:100%;height:auto;overflow:visible}
svg text{font:12px system-ui,-apple-system,"Segoe UI",sans-serif;fill:var(--ink2);font-variant-numeric:tabular-nums}
svg text.val{fill:var(--ink)}svg .grid{stroke:var(--grid);stroke-width:1}svg .axis{stroke:var(--axis);stroke-width:1}
svg .mark{fill:var(--series)}svg .hit{fill:transparent}svg g.m:hover .mark,svg g.m:focus .mark{opacity:.75}svg g.m{outline:none}
details{margin-top:10px}summary{color:var(--ink2);font-size:12.5px;cursor:pointer}
table{border-collapse:collapse;width:100%;margin-top:8px;font-size:13.5px}th,td{padding:6px 10px;text-align:left;border-bottom:1px solid var(--grid)}
th{font-size:12px;color:var(--ink2);font-weight:600}td.num,th.num{text-align:right;font-variant-numeric:tabular-nums}
.meter{display:inline-block;width:120px;height:8px;border-radius:4px;background:var(--track);overflow:hidden;vertical-align:middle;margin-right:8px}
.meter i{display:block;height:100%;background:var(--series);border-radius:4px}
#tip{position:fixed;pointer-events:none;background:var(--ink);color:var(--surface);border-radius:6px;padding:5px 8px;font-size:12.5px;display:none;z-index:5;white-space:nowrap}
#tip b{font-weight:600}.note{color:var(--ink2);font-size:12px;margin-top:14px}
</style></head><body><div class="wrap">
<h1>Thai Drills</h1>
<p class="sub">@SUB@</p>
@BODY@
<p class="note">@NOTE@</p>
</div><div id="tip"></div>
<script>
(function(){var tip=document.getElementById('tip');
function show(e){var g=e.currentTarget;tip.textContent='';var b=document.createElement('b');b.textContent=g.getAttribute('data-v');
 tip.appendChild(b);tip.appendChild(document.createTextNode('  '+g.getAttribute('data-l')));tip.style.display='block';
 var r=g.getBoundingClientRect();var x=(e.clientX||r.left+r.width/2)+12,y=(e.clientY||r.top)-34;
 tip.style.left=Math.max(4,Math.min(x,window.innerWidth-tip.offsetWidth-4))+'px';tip.style.top=Math.max(4,y)+'px';}
function hide(){tip.style.display='none';}
document.querySelectorAll('g.m').forEach(function(g){g.addEventListener('pointermove',show);g.addEventListener('pointerleave',hide);
 g.addEventListener('focus',show);g.addEventListener('blur',hide);});})();
</script></body></html>
"""


def nice_ceiling(v):
    for step in (4, 8, 12, 20, 40, 60, 80, 120, 160, 240, 320, 480):        # each divides into four clean ticks
        if v <= step:
            return step
    return int((v // 60 + 1) * 60)


def column_path(x, y, w, h, r=4):
    """A column with a rounded top and a square foot on the baseline."""
    r = min(r, h, w / 2.0)
    return "M%.1f %.1fV%.1fQ%.1f %.1f %.1f %.1fH%.1fQ%.1f %.1f %.1f %.1fV%.1fZ" % (x, y + h, y + r, x, y, x + r, y, x + w - r, x + w, y, x + w, y + r, y + h)


def bar_path(x, y, w, h, r=4):
    """A bar with a rounded right end and a square foot on the baseline."""
    r = min(r, w, h / 2.0)
    return "M%.1f %.1fH%.1fQ%.1f %.1f %.1f %.1fV%.1fQ%.1f %.1f %.1f %.1fH%.1fZ" % (x, y, x + w - r, x + w, y, x + w, y + r, y + h - r, x + w, y + h, x + w - r, y + h, x)


def minutes_chart(days):
    W, H, L, R, T, B = 960, 250, 40, 12, 14, 28
    mins = [d["seconds"] / 60.0 for d in days]
    top = nice_ceiling(max(mins + [1]))
    pw, ph = W - L - R, H - T - B
    slot = pw / float(len(days)); bw = min(16.0, slot - 4)
    out = ['<svg viewBox="0 0 %d %d" role="img" aria-label="Minutes listened on each of the last %d days">' % (W, H, len(days))]
    for k in range(0, 5):
        v = top * k / 4.0; y = T + ph - ph * k / 4.0
        out.append('<line class="%s" x1="%d" x2="%d" y1="%.1f" y2="%.1f"/>' % ("axis" if k == 0 else "grid", L, W - R, y, y))
        out.append('<text x="%d" y="%.1f" text-anchor="end">%s</text>' % (L - 8, y + 4, ("%g" % v)))
    best = max(range(len(days)), key=lambda i: mins[i]) if max(mins) > 0 else None
    for i, d in enumerate(days):
        x = L + slot * i + (slot - bw) / 2.0
        h = ph * mins[i] / top
        label = day_text(d["date"])
        out.append('<g class="m" tabindex="0" data-v="%s" data-l="%s">' % (html.escape(minutes_text(d["seconds"]), True), html.escape(label, True)))
        out.append('<rect class="hit" x="%.1f" y="%d" width="%.1f" height="%d"/>' % (L + slot * i, T, slot, ph))
        if h > 0:
            out.append('<path class="mark" d="%s"/>' % column_path(x, T + ph - max(h, 2), bw, max(h, 2)))
        out.append("</g>")
        if i == best:
            out.append('<text class="val" x="%.1f" y="%.1f" text-anchor="middle">%d</text>' % (x + bw / 2.0, T + ph - h - 5, round(mins[i])))
        if i % 5 == (len(days) - 1) % 5:
            out.append('<text x="%.1f" y="%d" text-anchor="middle">%s</text>' % (x + bw / 2.0, H - 8, html.escape(label)))
    out.append("</svg>")
    return "".join(out)


def steps_chart(summary):
    rows = [("Step %d · %d-day gap%s" % (s["step"], s["gapDays"], " · 100%" if s["fullSpeed"] else ""), s["sentences"]) for s in summary["bySteps"]]
    rows.append(("Finished", summary["counts"]["retired"]))
    rows.append(("Dropped", summary["counts"]["dropped"]))
    W, L, R, rh, bh = 960, 190, 60, 26, 14
    H = rh * len(rows) + 8
    top = max([v for _l, v in rows] + [1])
    pw = W - L - R
    out = ['<svg viewBox="0 0 %d %d" role="img" aria-label="Sentences on each step of the schedule">' % (W, H)]
    out.append('<line class="axis" x1="%d" x2="%d" y1="0" y2="%d"/>' % (L, L, H - 6))
    for i, (label, v) in enumerate(rows):
        y = rh * i + 2
        w = pw * v / float(top)
        out.append('<text x="%d" y="%.1f" text-anchor="end">%s</text>' % (L - 10, y + bh / 2.0 + 4, html.escape(label)))
        out.append('<g class="m" tabindex="0" data-v="%s" data-l="%s">' % (format(v, ","), html.escape(label, True)))
        out.append('<rect class="hit" x="%d" y="%d" width="%d" height="%d"/>' % (L, y - 4, pw + R, rh))
        if v > 0:
            out.append('<path class="mark" d="%s"/>' % bar_path(L, y, max(w, 2), bh))
        out.append("</g>")
        out.append('<text class="val" x="%.1f" y="%.1f">%s</text>' % (L + w + 8, y + bh / 2.0 + 4, format(v, ",")))
    out.append("</svg>")
    return "".join(out)


def render_page(summary, notes):
    c = summary["counts"]
    esc = html.escape
    def tile(value, label):
        return '<div class="tile"><b>%s</b><span>%s</span></div>' % (esc(str(value)), esc(label))
    if not c["started"] and not summary["sessions"]:
        body = '<div class="card"><h2>Nothing Copied from the Phone Yet</h2><p class="cap">The app copies progress here once a token is saved in its Settings and a session has been finished.</p></div>'
    else:
        last14 = summary["days"][-SPARK_DAYS:]
        tiles = "".join([
            tile("%s / %s" % (format(c["started"], ","), format(c["total"], ",")), "sentences started"),
            tile(format(c["active"], ","), "in rotation"),
            tile(format(c["due"], ","), "due today"),
            tile(format(c["long"], ","), "at the %d-day gap or beyond" % summary["longGapDays"]),
            tile(format(c["finished"], ","), "finished"),
            tile(minutes_text(sum(d["seconds"] for d in last14)), "listened, last %d days" % SPARK_DAYS),
        ])
        day_rows = "".join("<tr><td>%s</td><td class=\"num\">%d</td></tr>" % (esc(day_text(d["date"])), round(d["seconds"] / 60.0)) for d in reversed(summary["days"]))
        step_rows = "".join("<tr><td>Step %d</td><td class=\"num\">%d</td><td>%s</td><td class=\"num\">%s</td></tr>" % (
            s["step"], s["gapDays"], "100%" if s["fullSpeed"] else "80%, or 100% where switched", format(s["sentences"], ",")) for s in summary["bySteps"])
        sit_rows = "".join(
            "<tr><td>%s</td><td><span class=\"meter\"><i style=\"width:%.1f%%\"></i></span>%d of %d</td><td class=\"num\">%d</td><td class=\"num\">%d</td><td class=\"num\">%d</td></tr>" % (
                esc(x["name"]), 100.0 * x["started"] / x["total"] if x["total"] else 0, x["started"], x["total"], x["active"], x["fast"], x["finished"])
            for x in summary["situations"])
        body = (
            '<div class="tiles">%s</div>' % tiles
            + '<div class="card"><h2>Minutes Listened Each Day</h2><p class="cap">The last %d days, from the session records.</p>%s'
              '<details><summary>Table</summary><table><thead><tr><th>Day</th><th class="num">Minutes</th></tr></thead><tbody>%s</tbody></table></details></div>'
              % (CHART_DAYS, minutes_chart(summary["days"]), day_rows)
            + '<div class="card"><h2>Sentences on Each Step</h2><p class="cap">A sentence earns a step each day it is heard when new or due, then waits out the gap shown.</p>%s'
              '<details><summary>Table</summary><table><thead><tr><th>Step</th><th class="num">Gap, days</th><th>Speed</th><th class="num">Sentences</th></tr></thead><tbody>%s'
              '<tr><td>Finished</td><td class="num"></td><td></td><td class="num">%s</td></tr><tr><td>Dropped</td><td class="num"></td><td></td><td class="num">%s</td></tr></tbody></table></details></div>'
              % (steps_chart(summary), step_rows, format(c["retired"], ","), format(c["dropped"], ","))
            + '<div class="card"><h2>Situations</h2><table><thead><tr><th>Situation</th><th>Started</th><th class="num">In rotation</th><th class="num">At 100%%</th><th class="num">Finished</th></tr></thead><tbody>%s</tbody></table></div>'
              % sit_rows
        )
    sub = "Listening progress from the phone · %s" % esc(" · ".join(notes))
    note = "Written by mac/drillsync.py in the thai-drills repository from the private data repository.  Helm's Thai page shows the headline figures as text."
    return PAGE.replace("@SUB@", sub).replace("@BODY@", body).replace("@NOTE@", esc(note))


# ------------------------------------------------------------------ writing
def write_if_changed(path, text):
    try:
        with open(path, encoding="utf-8") as fh:
            if fh.read() == text:
                return False
    except OSError:
        pass
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), prefix=".tmp-")
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(text)
    os.replace(tmp, path)
    return True


def stamp_text(iso):
    """'2027-01-01T18:02:11.000Z' -> '1 Jan 18:02' in this Mac's time zone."""
    try:
        d = datetime.datetime.fromisoformat(str(iso).replace("Z", "+00:00")).astimezone()
        return "%d %s %02d:%02d" % (d.day, MONTHS[d.month - 1], d.hour, d.minute)
    except ValueError:
        return str(iso)


def main():
    ap = argparse.ArgumentParser(description="Summarise the Thai Drills listening records for Helm.")
    ap.add_argument("--app", default=DEFAULT_APP); ap.add_argument("--data", default=DEFAULT_DATA); ap.add_argument("--out", default=DEFAULT_OUT)
    ap.add_argument("--no-pull", action="store_true"); ap.add_argument("--today", default=None)
    a = ap.parse_args()
    now = datetime.datetime.now().astimezone().replace(microsecond=0)
    today = a.today or str(now.date())
    os.makedirs(a.out, exist_ok=True)
    out_json = os.path.join(a.out, "drills.json")
    before = read_json(out_json, {})

    problems = [] if a.no_pull else [p for p in (pull(a.app), pull(a.data)) if p]
    pulled = before.get("pulled") if problems else now.isoformat()

    intervals, fast_from = read_schedule(a.app)
    sentences = read_json(os.path.join(a.app, "docs", "data", "sentences.json"), {}).get("sentences") or []
    if not sentences:
        raise SystemExit("drillsync: no sentence list at %s" % os.path.join(a.app, "docs", "data", "sentences.json"))
    saved = read_json(os.path.join(a.data, "progress.json"), {})
    progress = saved.get("progress") if isinstance(saved.get("progress"), dict) else {}
    sessions = read_sessions(a.data)

    summary = summarise(sentences, progress, sessions, intervals, fast_from, today)
    summary["savedAt"] = saved.get("savedAt")
    summary["pulled"] = pulled
    notes = []
    notes.append("phone last saved %s" % stamp_text(saved["savedAt"]) if saved.get("savedAt") else "nothing saved by the phone yet")
    notes.append("fetched from GitHub %s" % stamp_text(pulled) if pulled else "not yet fetched from GitHub")
    changed = {k: v for k, v in summary.items() if k != "pulled"} != {k: v for k, v in before.items() if k != "pulled"}
    write_if_changed(out_json, json.dumps(summary, ensure_ascii=False, indent=1) + "\n")
    write_if_changed(os.path.join(a.out, "Drills.html"), render_page(summary, notes))

    c = summary["counts"]
    line = "%s  %d started, %d sessions%s%s" % (now.strftime("%Y-%m-%d %H:%M"), c["started"], summary["sessions"],
                                               "" if changed else "  (no change)", "".join("  ! " + p for p in problems))
    if changed or problems or sys.stdout.isatty():      # the agent's log keeps only changes and failures
        print(line)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
