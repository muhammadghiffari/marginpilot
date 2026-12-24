"""Click-through check of the public SIMULATED demo in a real browser.

Not part of `pnpm test` (it needs a browser). It starts and stops its own server, without any key:

    pnpm --filter @marginpilot/web build
    uv run --no-project --with playwright python apps/web/test/browser_demo.py --channel msedge

Leave out --channel to use Playwright's own Chromium. --agent-dir tests another copy of the server.
Checks at 1440 px and 390 px: three attacks, a run, signing without a key, reset, two visitors
at once, a server restart (direct, and behind a proxy that answers 502), keyboard use, no sideways scrolling and no console errors.
"""

from __future__ import annotations

import argparse
import http.client
import os
import re
import subprocess
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import Page, expect, sync_playwright

PORT = 4191
URL = f"http://127.0.0.1:{PORT}"
PROXY_PORT = 4190
ATTACKS = {
    "Hidden instruction": "ActionNotAllowed()",
    "Amount over budget": "BudgetExceeded()",
    "Wrong address": "TargetNotAllowed()",
}


class Proxy(BaseHTTPRequestHandler):
    """Like a hosting service: it stays up, and answers 502 while the demo server is down."""

    def forward(self) -> None:
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        upstream = http.client.HTTPConnection("127.0.0.1", PORT)
        try:
            upstream.request(self.command, self.path, body, dict(self.headers))
            answer = upstream.getresponse()
        except OSError:
            self.send_error(502)
            return
        self.send_response(answer.status)
        for name, value in answer.getheaders():
            if name.lower() not in ("transfer-encoding", "connection", "date", "server"):
                self.send_header(name, value)
        self.end_headers()
        try:
            while chunk := answer.read1(65_536):
                self.wfile.write(chunk)
                self.wfile.flush()
        except OSError:
            pass  # one of the two sides is gone; the connection ends here

    do_GET = do_POST = forward

    def log_message(self, *_: object) -> None:
        pass


def start_server(agent_dir: Path) -> subprocess.Popen[bytes]:
    env = {k: v for k, v in os.environ.items() if not re.search(r"KEY|LLM_|CHAIN|RPC", k)}
    env |= {"PORT": str(PORT), "HOST": "127.0.0.1", "CHAIN_MODE": "simulated", "DEMO_MODE": "true"}
    server = subprocess.Popen(["node", "--import", "tsx", "src/server.ts"], cwd=agent_dir, env=env)
    for _ in range(100):
        try:
            urllib.request.urlopen(f"{URL}/api/health", timeout=1).close()
            return server
        except OSError:
            time.sleep(0.2)
    server.kill()
    raise SystemExit("the server did not start")


def stop_server(server: subprocess.Popen[bytes]) -> None:
    server.terminate()
    server.wait(timeout=5)


def open_page(browser, width: int, errors: list[str], url: str = URL) -> Page:
    page = browser.new_context(viewport={"width": width, "height": 900}, reduced_motion="reduce").new_page()
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("console", lambda message: errors.append(message.text) if message.type == "error" else None)
    page.goto(url)
    expect(page.locator(".status-line")).to_have_text("IDLE")
    return page


def press(page: Page, name: str) -> None:
    """Use the button with the keyboard only."""
    button = page.get_by_role("button", name=name)
    expect(button).to_be_enabled()
    button.focus()
    page.keyboard.press("Enter")


def no_sideways_scroll(page: Page) -> None:
    assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth")


def walk_through(page: Page, shots: Path, width: int) -> None:
    for name, error in ATTACKS.items():
        press(page, name)
        expect(page.locator(".attack-refusal")).to_contain_text(error)
    no_sideways_scroll(page)
    page.locator(".attacks").screenshot(path=str(shots / f"attacks-{width}.png"))

    press(page, "Run rescue")
    expect(page.locator(".status-line")).to_have_text("COMPLETED", timeout=15_000)
    expect(page.get_by_text("MINED").first).to_be_visible()
    press(page, "Draft mandate")
    press(page, "Sign & activate")
    expect(page.get_by_text("SIMULATED mandate activated")).to_be_visible()
    no_sideways_scroll(page)
    page.screenshot(path=str(shots / f"page-{width}.png"), full_page=True)

    page.locator(".scenario-lab > summary").focus()
    page.keyboard.press("Enter")
    press(page, "Pause vault")
    expect(page.get_by_text("The vault is paused.")).to_be_visible()
    press(page, "Reset demo market")
    expect(page.locator(".status-line")).to_have_text("IDLE")
    expect(page.get_by_text("No run events yet.")).to_be_visible()


def tab_order_works(page: Page) -> None:
    page.keyboard.press("Tab")
    assert page.evaluate("document.activeElement.className") == "skip-link"
    seen = []
    while True:
        page.keyboard.press("Tab")
        if page.evaluate("document.activeElement === document.body"):
            break  # past the last control
        seen.append(page.evaluate("document.activeElement.textContent.trim()"))
        assert page.evaluate("getComputedStyle(document.activeElement).outlineStyle") != "none", seen[-1]
        assert len(seen) < 60, "Tab never leaves the page"
    for name in ("Draft mandate", "Run rescue", *ATTACKS):
        assert name in seen, f"{name} cannot be reached with Tab"


def main() -> None:
    root = Path(__file__).resolve().parents[3]
    parser = argparse.ArgumentParser()
    parser.add_argument("--artifacts", default=str(root / ".playwright-artifacts"))
    parser.add_argument("--channel")
    parser.add_argument("--agent-dir", default=str(root / "apps/agent"))
    args = parser.parse_args()
    shots = Path(args.artifacts)
    shots.mkdir(parents=True, exist_ok=True)
    server = start_server(Path(args.agent_dir))
    proxy = ThreadingHTTPServer(("127.0.0.1", PROXY_PORT), Proxy)
    proxy.daemon_threads = True
    threading.Thread(target=proxy.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(channel=args.channel)
            errors: list[str] = []
            for width in (1440, 390):
                page = open_page(browser, width, errors)
                tab_order_works(page)
                walk_through(page, shots, width)

            ana, budi = open_page(browser, 1440, errors), open_page(browser, 390, errors)
            press(ana, "Run rescue")
            expect(ana.locator(".status-line")).to_have_text("COMPLETED", timeout=15_000)
            press(budi, "Refresh state")
            expect(budi.locator(".status-line")).to_have_text("IDLE")
            behind_proxy = open_page(browser, 1440, errors, f"http://127.0.0.1:{PROXY_PORT}")
            press(behind_proxy, "Run rescue")
            expect(behind_proxy.locator(".status-line")).to_have_text("COMPLETED", timeout=15_000)
            assert not errors, errors

            # A restart breaks open connections, so the browser itself logs network errors here.
            stop_server(server)
            time.sleep(4)
            server = start_server(Path(args.agent_dir))
            expect(behind_proxy.locator(".status-line")).to_have_text("IDLE", timeout=20_000)
            expect(behind_proxy.get_by_text("No run events yet.")).to_be_visible()
            expect(behind_proxy.locator(".error-banner")).to_have_count(0)
            expect(behind_proxy.get_by_text("The demo server restarted")).to_be_visible()
            expect(ana.locator(".status-line")).to_have_text("IDLE", timeout=20_000)
            expect(ana.get_by_text("No run events yet.")).to_be_visible()
            press(ana, "Run rescue")
            expect(ana.locator(".status-line")).to_have_text("COMPLETED", timeout=15_000)
            browser.close()
    finally:
        stop_server(server)
    print("browser demo: OK (attacks, run, sign, reset, two visitors, restart, restart behind a proxy, keyboard, 390 and 1440 px, no console errors)")


if __name__ == "__main__":
    main()
