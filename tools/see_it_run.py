"""Uses the page in Chrome the way a visitor would. Needs `npm run bench` and `npm run build` first.

    python tools/see_it_run.py                                         starts the live server (port 4064), checks the moving
                                                                        chart, stops the server, then checks the recorded page
    python tools/see_it_run.py https://lukascs.github.io/bullet-stream/  checks only the published, recorded page

Needs Playwright, an installed Chrome and Node. Takes the pictures in docs/. Exit code 1 when a check fails.
"""
import functools
import http.server
import pathlib
import socket
import subprocess
import sys
import threading
import time

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
PORT = 4064
NAMES = ["gRPC", "WebSocket + protobuf", "WebSocket + JSON", "REST + JSON"]
results = []


def check(name, good, detail=""):
    results.append(bool(good))
    print(("ok   " if good else "FAIL ") + name, detail)


def port_free():
    with socket.socket() as probe:
        return probe.connect_ex(("127.0.0.1", PORT)) != 0


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def number(text):
    """'43.1 kB' -> 43100.0"""
    value, unit = text.replace("/s", "").split()
    return float(value) * {"B": 1, "kB": 1e3, "MB": 1e6}[unit]


def bar_values(page, chart):
    return {bar.get_attribute("data-kind"): float(bar.get_attribute("data-value")) for bar in page.locator(f"#{chart} g.bar").all()}


def shared(page, prefix):
    """What holds on the live page and on the recorded one."""
    check(f"{prefix}: a legend names the four transports", page.locator("#legend li").count() == 4 and page.locator("#legend li").first.inner_text().startswith("gRPC"))
    down = bar_values(page, "down-chart")
    check(f"{prefix}: four bars down; JSON is at least 1.6 times protobuf on the same WebSocket", len(down) == 4 and down["ws-json"] > 1.6 * down["ws-proto"],
          ", ".join(f"{kind} {value:,.0f}" for kind, value in down.items()))
    labels = page.locator("#down-chart text.value").all_text_contents()
    check(f"{prefix}: every bar carries its value as text", len(labels) == 4 and all(abs(number(text) - value) <= value * 0.01 + 1 for text, value in zip(labels, down.values())), " | ".join(labels))
    geometry = page.evaluate("""() => [...document.querySelectorAll('#down-chart g.bar')].map((bar) => {
        const mark = bar.querySelector('.mark').getBoundingClientRect(), value = bar.querySelector('text.value').getBoundingClientRect(), name = bar.querySelector('text.name').getBoundingClientRect();
        const box = bar.closest('.card').getBoundingClientRect();
        return { thick: mark.height, valueAfterBar: value.left >= mark.right, nameBeforeBar: name.right <= mark.left, inside: value.right <= box.right && name.left >= box.left };
    })""")
    check(f"{prefix}: bars are thin, labels sit beside them and nothing is cut off",
          all(g["thick"] <= 24.5 and g["valueAfterBar"] and g["nameBeforeBar"] and g["inside"] for g in geometry), f"{geometry[0]['thick']:.1f} px thick")
    page.locator("#down-chart g.bar[data-kind=rest-json]").hover()
    tip = page.inner_text("#tip")
    check(f"{prefix}: pointing at a bar shows a tooltip with value and bytes per state", page.locator("#tip").is_visible() and "REST + JSON" in tip and "per state" in tip, tip.replace("\n", " | "))
    page.mouse.move(5, 5)
    page.locator("#up-chart g.bar[data-kind=grpc]").focus()
    check(f"{prefix}: the same tooltip comes with the keyboard", page.locator("#tip").is_visible() and "gRPC" in page.inner_text("#tip") and "per input" in page.inner_text("#tip"))
    page.locator("#up-chart g.bar[data-kind=grpc]").blur()
    rows = page.locator("#table tbody tr")
    check(f"{prefix}: the table holds all 12 measurements and marks the four that are charted", rows.count() == 12 and page.locator("#table tbody tr.shown").count() == 4)
    shown = page.get_attribute("body", "data-shown")
    cell = page.locator(f"#table tbody tr.shown").nth(2).locator("td").nth(1).inner_text()
    check(f"{prefix}: the chart and the table agree", abs(number(cell) - down["ws-json"]) <= down["ws-json"] * 0.01 + 1, f"{shown} bullets, WebSocket + JSON: table {cell}, bar {down['ws-json']:,.0f}")
    check(f"{prefix}: four findings, written from the numbers", page.locator("#found li").count() == 4 and "times the bytes of protobuf" in page.locator("#found li").first.inner_text(),
          page.locator("#found li").first.inner_text()[:110])
    lit = page.evaluate("(() => { const c = document.querySelector('#world'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] > 100) n += 1; return n; })()")
    check(f"{prefix}: the world is drawn", lit > 100, f"{lit} lit pixels")


def live_visit(p):
    browser = p.chromium.launch(channel="chrome", headless=True)
    page = browser.new_page(viewport={"width": 1280, "height": 1100})
    problems = []
    page.on("pageerror", lambda e: problems.append(str(e)))
    page.goto(f"http://127.0.0.1:{PORT}/")
    page.wait_for_selector("body[data-ready=true]")
    check("live: the page says the transports are running now", page.get_attribute("body", "data-mode") == "live" and page.locator("#live-card").is_visible())
    page.wait_for_function("Number(document.body.dataset.points) >= 4", timeout=20000)
    check("live: four lines are drawn, each with an end dot with a ring", page.locator("#live-chart path.line").count() == 4 and page.locator("#live-chart circle.dot").count() == 4)
    rows = page.locator("#live-table tbody tr")
    rates = [float(rows.nth(i).locator("td").nth(2).inner_text()) for i in range(4)]
    check("live: the table of the last second shows about 30 states a second for each", rows.count() == 4 and all(25 <= rate <= 35 for rate in rates), str(rates))
    box = page.locator("#live-chart .live-plot").bounding_box()
    page.mouse.move(box["x"] + box["width"] - 4, box["y"] + box["height"] / 2)
    tip = page.inner_text("#tip")
    check("live: the crosshair reads all four transports at once", page.locator("#tip").is_visible() and all(name in tip for name in NAMES) and page.locator("#live-chart .cross").count() == 1,
          tip.replace("\n", " | ")[:150])
    page.mouse.move(5, 5)
    page.locator("#live-chart .live-plot").focus()
    page.keyboard.press("ArrowLeft")
    check("live: the arrow keys move the crosshair", page.locator("#tip").is_visible() and "second" in page.inner_text("#tip .head"), page.inner_text("#tip .head"))
    page.keyboard.press("Tab")
    before = number(rows.nth(2).locator("td").nth(0).inner_text())
    page.screenshot(path=ROOT / "docs" / "live.png")
    page.locator("#bullet-choices label", has_text="1,000").click()
    page.wait_for_function("document.body.dataset.shown === '1000' && Number(document.body.dataset.points) >= 3", timeout=30000)
    after = number(rows.nth(2).locator("td").nth(0).inner_text())
    check("live: with 1,000 bullets the running servers send about ten times the bytes", 6 * before < after < 14 * before, f"WebSocket + JSON: {before:,.0f} -> {after:,.0f} bytes a second")
    shared(page, "live")
    page.screenshot(path=ROOT / "docs" / "live-1000.png", full_page=True)
    check("live: no script errors", not problems, "; ".join(problems))
    browser.close()


def recorded_visit(p, url, shots):
    browser = p.chromium.launch(channel="chrome", headless=True)
    page = browser.new_page(viewport={"width": 1280, "height": 1000})
    problems = []
    page.on("pageerror", lambda e: problems.append(str(e)))
    page.goto(url)
    page.wait_for_selector("body[data-ready=true]")
    check("recorded: the page says when the numbers were measured and hides the live chart",
          page.get_attribute("body", "data-mode") == "recorded" and "Recorded" in page.inner_text("#mode") and page.locator("#live-card").is_hidden(), page.inner_text("#mode")[:80])
    shared(page, "recorded")
    at_100 = bar_values(page, "down-chart")
    page.locator("#bullet-choices label", has_text="10").first.click()
    page.wait_for_function("document.body.dataset.shown === '10'")
    at_10 = bar_values(page, "down-chart")
    up_10 = bar_values(page, "up-chart")
    check("recorded: choosing 10 bullets redraws both charts", at_10["grpc"] < at_100["grpc"] / 4 and up_10["rest-json"] > 3 * up_10["ws-json"],
          f"gRPC down {at_100['grpc']:,.0f} -> {at_10['grpc']:,.0f}; up: REST {up_10['rest-json']:,.0f}, WebSocket + JSON {up_10['ws-json']:,.0f}")
    page.keyboard.press("ArrowRight")
    check("recorded: the choice works with the arrow keys", page.get_attribute("body", "data-shown") == "100")
    if shots:
        page.screenshot(path=ROOT / "docs" / "recorded.png", full_page=True)
    page.set_viewport_size({"width": 390, "height": 800})
    check("recorded: the page fits a phone", page.evaluate("document.documentElement.scrollWidth <= innerWidth"))
    check("recorded: no script errors", not problems, "; ".join(problems))
    browser.close()


def main():
    url = sys.argv[1] if len(sys.argv) > 1 else None
    if url:
        with sync_playwright() as p:
            recorded_visit(p, url, shots=False)
        print(sum(results), "of", len(results))
        return 0 if all(results) else 1

    check(f"port {PORT} is free before the start", port_free())
    server = subprocess.Popen(["node", "src/live.ts"], cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    static = None
    try:
        for _ in range(100):
            if not port_free() or server.poll() is not None:
                break
            time.sleep(0.1)
        check("`npm start` serves the page", not port_free() and server.poll() is None)
        with sync_playwright() as p:
            live_visit(p)
        server.terminate()
        server.wait(timeout=10)
        for _ in range(50):
            if port_free():
                break
            time.sleep(0.1)
        check(f"port {PORT} is free again after the server stopped", port_free())
        static = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(ROOT / "site")))
        threading.Thread(target=static.serve_forever, daemon=True).start()
        with sync_playwright() as p:
            recorded_visit(p, f"http://127.0.0.1:{static.server_address[1]}/", shots=True)
    finally:
        if server.poll() is None:
            server.kill()
        if static:
            static.shutdown()
    print(sum(results), "of", len(results))
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
