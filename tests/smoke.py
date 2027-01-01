# -*- coding: utf-8 -*-
"""End-to-end check in desktop Chrome: build a session, play the joined clip, finish, mark, save.
Usage: python3 tests/smoke.py [screenshot folder]      (needs: pip install playwright, and Google Chrome)
It cannot show what an iPhone does with the screen locked; only the phone can."""
import functools, http.server, json, os, sys, threading
from playwright.sync_api import sync_playwright

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "docs")
SHOTS = sys.argv[1] if len(sys.argv) > 1 else None

class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass

srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=ROOT))
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f"http://127.0.0.1:{srv.server_address[1]}/"

def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True); page.screenshot(path=os.path.join(SHOTS, name + ".png"))

with sync_playwright() as p:
    browser = p.chromium.launch(channel="chrome", headless=True, args=["--autoplay-policy=no-user-gesture-required"])
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, service_workers="block")
    page = ctx.new_page()
    errors = []
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(URL)
    page.wait_for_selector('[data-action="build"]')
    assert page.inner_text("h1") == "Thai Drills"
    shot(page, "1-home")

    page.click('[data-minutes="10"]')
    page.click('[data-action="build"]')
    page.wait_for_selector('[data-action="play"]', timeout=30000)
    ses = page.evaluate("() => ({n: __drills.state.session.queue.length, total: __drills.state.session.total, ends: __drills.state.session.ends})")
    assert 570 < ses["total"] <= 600, ses["total"]
    page.click('[data-action="play"]')
    page.wait_for_function("() => __drills.audio.currentTime > 1.5 && !__drills.audio.paused", timeout=15000)
    dur = page.evaluate("() => __drills.audio.duration")
    assert abs(dur - ses["total"]) < 1.5, (dur, ses["total"])           # the joined clip is as long as its parts
    shot(page, "2-player")
    page.click('[data-action="text"]')
    assert page.inner_text("#th").strip()
    shot(page, "3-player-words")

    # Jump to the middle of the fourth sentence and let it play on: three sentences are then complete.
    target = (ses["ends"][2] + ses["ends"][3]) / 2
    page.evaluate("t => { __drills.audio.currentTime = t; }", target)
    page.wait_for_function("t => __drills.audio.currentTime > t + 1", arg=target, timeout=15000)
    assert "Sentence 4 of" in page.inner_text("#count")
    page.click('[data-action="finish"]')
    page.wait_for_selector('[data-action="save-review"]')
    rows = page.query_selector_all(".rev")
    heard = page.evaluate("() => __drills.state.session.queue.slice(0, 3)")
    assert len(rows) == len(set(heard)), (len(rows), heard)
    page.click(f'.rev[data-id="{heard[0]}"] [data-mark="drop"]')
    # The 100% switch: on for one sentence; pressed on and off again for another, which stays at 80%.
    slow, quick = list(dict.fromkeys(heard))
    page.click(f'.rev[data-id="{quick}"] .speed')
    assert page.get_attribute(f'.rev[data-id="{quick}"] .speed', "aria-pressed") == "true"
    page.click(f'.rev[data-id="{slow}"] .speed'); page.click(f'.rev[data-id="{slow}"] .speed')
    shot(page, "4-review")
    page.click('[data-action="save-review"]')
    page.wait_for_selector('[data-action="build"]')
    prog = json.loads(page.evaluate("() => localStorage.getItem('thai-drills.progress')"))
    pend = json.loads(page.evaluate("() => localStorage.getItem('thai-drills.pending')"))
    assert prog[heard[0]]["dropped"] is True and prog[heard[0]]["n"] == 1
    assert prog[quick].get("fast") is True and prog[quick]["n"] == 1, prog[quick]     # switched, and no further along the schedule
    assert "fast" not in prog[slow]
    assert set(prog) == set(heard) and len(pend) == 1 and pend[0]["sentencesComplete"] == 3
    assert page.evaluate("() => localStorage.getItem('thai-drills.session')") is None
    shot(page, "5-home-after")

    # A session interrupted by closing the app is offered again.
    page.click('[data-action="build"]')
    page.wait_for_selector('[data-action="play"]', timeout=30000)
    page.click('[data-action="play"]')
    page.wait_for_function("() => __drills.audio.currentTime > 2", timeout=15000)
    page.evaluate("() => { __drills.audio.currentTime = 100; }")
    page.wait_for_function("() => __drills.audio.currentTime > 101", timeout=15000)
    page.reload()
    page.wait_for_selector('[data-action="resume"]')
    page.click('[data-action="resume"]')
    page.wait_for_selector('[data-action="play"]', timeout=30000)
    page.click('[data-action="play"]')
    page.wait_for_function("() => __drills.audio.currentTime > 95", timeout=15000)

    page.click('[data-action="finish"]'); page.wait_for_selector('[data-action="save-review"]'); page.click('[data-action="save-review"]')
    page.wait_for_selector('[data-action="settings"]'); page.click('[data-action="settings"]')
    page.wait_for_selector('[data-action="save-token"]')
    shot(page, "6-settings")

    # A switched sentence that is due is fetched from audio/fast/, and the others from audio/.
    page.click('[data-action="home"]'); page.wait_for_selector('[data-action="build"]')
    page.evaluate("""ids => { const p = JSON.parse(localStorage.getItem('thai-drills.progress'));
        for (const id of ids) { p[id].last = '2000-01-01'; p[id].due = '2000-01-02'; }
        localStorage.setItem('thai-drills.progress', JSON.stringify(p)); }""", [quick])
    page.reload(); page.wait_for_selector('[data-action="build"]')
    fetched = []
    page.on("request", lambda r: fetched.append(r.url.split("/", 3)[3]) if "/audio/" in r.url else None)
    page.click('[data-minutes="10"]'); page.click('[data-action="build"]')
    page.wait_for_selector('[data-action="play"]', timeout=30000)
    plan = page.evaluate("() => ({queue: __drills.state.session.queue, fast: __drills.state.session.fast, total: __drills.state.session.total})")
    assert plan["fast"] == [quick] and quick in plan["queue"], plan["fast"]
    assert f"audio/fast/{quick}.mp3" in fetched and f"audio/{quick}.mp3" not in fetched, fetched[:8]
    assert len(fetched) > 1 and [f for f in fetched if f.startswith("audio/fast/")] == [f"audio/fast/{quick}.mp3"], fetched[:8]
    page.click('[data-action="play"]')
    page.wait_for_function("() => __drills.audio.currentTime > 1 && !__drills.audio.paused", timeout=15000)
    assert abs(page.evaluate("() => __drills.audio.duration") - plan["total"]) < 1.5                  # the clip with a full-speed file is still exact
    page.evaluate("t => { __drills.audio.currentTime = t; }", plan["total"] - 3)
    page.wait_for_function("t => __drills.audio.currentTime > t || __drills.audio.ended", arg=plan["total"] - 1.5, timeout=15000)
    page.click('[data-action="finish"]'); page.wait_for_selector('[data-action="save-review"]')
    assert page.get_attribute(f'.rev[data-id="{quick}"] .speed', "aria-pressed") == "true"          # the review shows the switch as it stands
    # Pressing a button far down a long review must not throw the list back to the top.
    last = list(dict.fromkeys(plan["queue"]))[-1]
    page.eval_on_selector(f'.rev[data-id="{last}"]', "el => el.scrollIntoView()")
    down = page.evaluate("() => document.querySelector('.main').scrollTop")
    assert down > 400, down
    page.click(f'.rev[data-id="{last}"] [data-mark="more"]'); page.click(f'.rev[data-id="{last}"] .speed')
    assert abs(page.evaluate("() => document.querySelector('.main').scrollTop") - down) < 2
    assert page.get_attribute(f'.rev[data-id="{last}"] .speed', "aria-pressed") == "true"
    page.click(f'.rev[data-id="{last}"] .speed'); page.click(f'.rev[data-id="{last}"] [data-mark="ok"]')
    assert page.get_attribute(f'.rev[data-id="{plan["queue"][0]}"] .speed', "aria-pressed") == "false"
    page.click('[data-action="save-review"]'); page.wait_for_selector('[data-action="build"]')

    # The 100% switch for a whole situation: every started sentence still in rotation, and back again.
    page.click('[data-action="situations"]'); page.wait_for_selector('.pick')
    first = page.evaluate("() => __drills.state.sentences[0].situation")
    first_no = page.evaluate("() => __drills.state.sentences[0].id.slice(0, 3)")
    row = f'.pick[data-situation="{first}"]'
    def live_fast():
        return page.evaluate("""name => { const st = __drills.state; const p = JSON.parse(localStorage.getItem('thai-drills.progress'));
            const live = st.sentences.filter(s => s.situation === name && p[s.id] && !p[s.id].dropped);
            return [live.length, live.filter(s => p[s.id].fast === true).length, Object.keys(p).length]; }""", first)
    n_live, n_fast, n_all = live_fast()
    assert n_live >= 2 and 0 < n_fast < n_live, (n_live, n_fast)
    assert page.get_attribute(f'{row} .speed', "aria-pressed") == "false" and "at 100%" in page.inner_text(row)
    page.click(f'{row} .speed')
    assert live_fast() == [n_live, n_live, n_all] and page.get_attribute(f'{row} .speed', "aria-pressed") == "true" and "all at 100%" in page.inner_text(row)
    shot(page, "7-situations-fast")
    page.click(f'{row} .speed')
    assert live_fast() == [n_live, 0, n_all] and "at 100%" not in page.inner_text(row)
    ticked = page.get_attribute(f'{row} .pickmain', "aria-pressed")
    page.click(f'{row} .pickmain')                                                                    # the tick still works beside the switch
    assert page.get_attribute(f'{row} .pickmain', "aria-pressed") != ticked
    page.click(f'{row} .pickmain')
    other = page.query_selector_all('.pick .speed')[-1]
    assert other.is_disabled()                                                                        # nothing started there: nothing to switch
    bottom = page.query_selector_all('.pick .pickmain')[-1]
    bottom.scroll_into_view_if_needed()
    down = page.evaluate("() => document.querySelector('.main').scrollTop")
    assert down > 400, down
    bottom.click()                                                                                    # a tick far down the list leaves it where it was
    assert abs(page.evaluate("() => document.querySelector('.main').scrollTop") - down) < 2
    page.query_selector_all('.pick .pickmain')[-1].click()

    # Revise a situation: the started sentences of one situation, once each, and nothing at all recorded.
    page.click('[data-action="home"]'); page.wait_for_selector('[data-action="build"]')
    snapshot = lambda: page.evaluate("() => ['progress', 'pending', 'session'].map(k => localStorage.getItem('thai-drills.' + k))")
    before = snapshot()
    prog = json.loads(before[0])
    want = sorted(i for i, r in prog.items() if i.startswith(first_no) and not r["dropped"])
    all_first = page.evaluate("name => __drills.state.sentences.filter(s => s.situation === name).map(s => s.id)", first)
    assert slow not in want and quick in want and len(want) >= 3, want
    page.click('[data-action="revise"]'); page.wait_for_selector('[data-revise-speed="80"]')
    row = f'.pick[data-situation="{first}"]'
    assert f"{len(want)} sentences" in page.inner_text(row)
    assert page.query_selector_all('.pick .pickmain')[-1].is_disabled()                              # nothing started there
    shot(page, "8-revise")
    fetched.clear()
    page.click(f'{row} .pickmain'); page.wait_for_selector('[data-action="play"]', timeout=30000)
    ses = page.evaluate("() => ({revise: __drills.state.session.revise, queue: __drills.state.session.queue, fast: __drills.state.session.fast, total: __drills.state.session.total})")
    assert ses["revise"] is True and sorted(ses["queue"]) == want and ses["fast"] == [], ses
    assert not [f for f in fetched if f.startswith("audio/fast/")], fetched[:6]                       # 80% files, whatever the switches say
    assert "Revision" in page.inner_text("header") and "Nothing is recorded" in page.inner_text("main")
    page.click('[data-action="play"]')
    page.wait_for_function("() => __drills.audio.currentTime > 1 && !__drills.audio.paused", timeout=15000)
    assert abs(page.evaluate("() => __drills.audio.duration") - ses["total"]) < 1.5
    page.evaluate("t => { __drills.audio.currentTime = t; }", ses["total"] - 2)
    page.wait_for_function("() => __drills.audio.ended", timeout=15000)
    page.wait_for_timeout(4500)                                                                       # past the player's own save interval
    shot(page, "9-revision-player")
    assert snapshot() == before                                                                       # heard to the end: still nothing saved
    page.click('[data-action="finish"]'); page.wait_for_selector('[data-action="build"]')
    assert snapshot() == before and page.evaluate("() => __drills.state.session") is None
    assert page.is_enabled('[data-action="build"]')
    # At 100%, and a second time in another order.
    page.click('[data-action="revise"]'); page.click('[data-revise-speed="100"]')
    fetched.clear(); orders = set()
    for _ in range(6):
        page.click(f'{row} .pickmain'); page.wait_for_selector('[data-action="play"]', timeout=30000)
        q = page.evaluate("() => __drills.state.session.queue"); orders.add(tuple(q))
        assert sorted(q) == want and sorted(page.evaluate("() => __drills.state.session.fast")) == want
        page.click('[data-action="finish"]'); page.wait_for_selector('[data-action="build"]')
        page.click('[data-action="revise"]'); page.wait_for_selector('[data-revise-speed="100"]')
    assert len(orders) > 1, orders
    assert fetched and all(f.startswith("audio/fast/") for f in fetched), fetched[:6]
    page.click('[data-revise-speed="80"]')
    # All: a situation with nothing started can be played through, and its sentences are still not started afterwards.
    page.click('[data-revise-set="all"]')
    last_row = page.query_selector_all('.pick')[-1]; last_name = last_row.get_attribute("data-situation")
    assert "60 sentences" in last_row.inner_text() and not last_row.query_selector('.pickmain').is_disabled()
    assert f"{len(want) + sum(1 for s in all_first if s not in prog)} sentences" in page.inner_text(row)      # started and not started; the dropped one stays out
    last_row.query_selector('.pickmain').click(); page.wait_for_selector('[data-action="play"]', timeout=60000)
    q = page.evaluate("() => __drills.state.session.queue")
    assert len(q) == 60 and len(set(q)) == 60 and not any(i in prog for i in q)
    page.click('[data-action="play"]')
    page.wait_for_function("() => __drills.audio.currentTime > 1 && !__drills.audio.paused", timeout=15000)
    page.evaluate("() => { __drills.audio.currentTime = __drills.state.session.total - 2; }")
    page.wait_for_function("() => __drills.audio.ended", timeout=15000)
    page.click('[data-action="finish"]'); page.wait_for_selector('[data-action="build"]')
    assert snapshot() == before
    page.click('[data-action="revise"]'); page.click('[data-revise-set="started"]')
    assert page.query_selector_all('.pick .pickmain')[-1].is_disabled()
    page.click('[data-action="home"]'); page.wait_for_selector('[data-action="build"]')
    base = snapshot()
    assert base[:2] == before[:2]

    # A session in hand is left exactly as it was by a revision.
    page.click('[data-action="build"]'); page.wait_for_selector('[data-action="play"]', timeout=30000)
    page.click('[data-action="play"]')
    page.wait_for_function("() => __drills.audio.currentTime > 2", timeout=15000)
    page.click('[data-action="play"]')
    page.reload(); page.wait_for_selector('[data-action="resume"]')
    held = snapshot(); assert held[2] is not None
    page.click('[data-action="revise"]'); page.click(f'{row} .pickmain'); page.wait_for_selector('[data-action="play"]', timeout=30000)
    page.click('[data-action="play"]')
    page.wait_for_function("() => __drills.audio.currentTime > 1", timeout=15000)
    page.wait_for_timeout(4500)
    page.click('[data-action="finish"]'); page.wait_for_selector('[data-action="resume"]')
    assert snapshot() == held
    assert not errors, errors
    browser.close()
srv.shutdown()
print("smoke test passed")
