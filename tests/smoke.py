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
    shot(page, "4-review")
    page.click('[data-action="save-review"]')
    page.wait_for_selector('[data-action="build"]')
    prog = json.loads(page.evaluate("() => localStorage.getItem('thai-drills.progress')"))
    pend = json.loads(page.evaluate("() => localStorage.getItem('thai-drills.pending')"))
    assert prog[heard[0]]["dropped"] is True and prog[heard[0]]["n"] == 1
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
    assert not errors, errors
    browser.close()
srv.shutdown()
print("smoke test passed")
