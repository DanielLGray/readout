"""The app in a real browser: every tab, every Tune section, the main sheets, Saved's search and tags.

Runs the app from docs/ (with whatever data is there) on a local server, in the Chrome already on the
machine (GitHub's runners have one; no browser is downloaded), with every request outside that server
blocked, as an iPhone-sized window. Skipped where Playwright or Chrome isn't available.
Set READOUT_CHROME to use another Chrome or Chromium.
"""
import functools
import http.server
import os
import shutil
import threading
from pathlib import Path

import pytest

if os.environ.get("READOUT_NEED_BROWSER"):
    import playwright.sync_api as sync_api                               # the Tests workflow: must be installed
else:
    sync_api = pytest.importorskip("playwright.sync_api")

DOCS = Path(__file__).resolve().parent.parent / "docs"
CHROME = os.environ.get("READOUT_CHROME") or next(
    (p for p in ("/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser",
                 shutil.which("google-chrome") or "", shutil.which("chromium") or "") if p and os.path.exists(p)), None)
if not CHROME and os.environ.get("READOUT_NEED_BROWSER"):           # the Tests workflow: a missing Chrome mustn't pass quietly
    raise RuntimeError("READOUT_NEED_BROWSER is set but no Chrome or Chromium was found (set READOUT_CHROME)")
pytestmark = pytest.mark.skipif(not CHROME, reason="no Chrome or Chromium on this machine")


class _Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


@pytest.fixture(scope="module")
def site():
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(_Quiet, directory=str(DOCS)))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_address[1]}/"
    srv.shutdown()


@pytest.fixture(scope="module")
def browser():
    with sync_api.sync_playwright() as p:
        b = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])
        yield b
        b.close()


@pytest.fixture()
def app(browser, site):
    """A fresh phone: empty storage, the app loaded, page errors collected (each test checks there were none)."""
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True, device_scale_factor=2)
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.route("**/*", lambda r: r.continue_() if r.request.url.startswith(site) else r.abort())
    page.goto(site, wait_until="networkidle")
    page.wait_for_function("typeof S === 'object' && !!S.feed && !!S.news", timeout=20000)
    page.errors = errors
    yield page
    ctx.close()
    assert not errors, f"page errors: {errors[:3]}"


def run(page, js, wait=400):
    out = page.evaluate(js)
    page.wait_for_timeout(wait)
    return out


def test_every_tab_renders(app):
    run(app, "switchTab('feed')")
    assert app.locator("#view-feed .card").count() > 0
    for tab in ("today", "world"):
        run(app, f"S.kind = '{tab}'; refreshFeed()")
        assert app.locator("#view-feed .card").count() > 0, tab
    run(app, "switchTab('explore')")
    assert app.locator("#view-explore").inner_text().strip()
    run(app, "switchTab('saved')")
    assert "Nothing saved yet" in app.locator("#view-saved").inner_text()
    run(app, "switchTab('tune')")
    assert app.locator("#view-tune .pane-seg [role=tab]").count() >= 4


def test_every_tune_section_renders(app):
    panes = run(app, "switchTab('tune'); TUNE_TABS.map(([k]) => k)")
    for k in panes:
        run(app, f"setPane('{k}'); document.querySelectorAll('#view-tune details').forEach((d) => d.open = true)", 300)
        assert app.locator("#view-tune .sect").count() > 0, k
        assert app.locator(f"#view-tune [role=tab][aria-selected=true]").count() == 1, k


def test_sheets_open(app):
    run(app, "openAbstract(S.feed.items.find((i) => i.pmid))")
    assert app.locator("#sheet.open #sheet-title").inner_text().strip()
    run(app, "closeSheet()", 200)
    word = run(app, "S.feed.items.find((i) => i.pmid).title.split(/\\W+/).find((w) => w.length > 6)")
    run(app, "openSearch()", 200)
    app.fill(".search-in", word)
    app.wait_for_timeout(400)
    assert app.locator(".search-out .search-hit").count() > 0
    run(app, "closeSheet(); openInfo()", 300)
    assert app.locator("#sheet.open").count() == 1


def test_saved_search_filters_and_tags(app):
    keys = run(app, """(() => {
      const ps = S.feed.items.filter((i) => i.pmid && i.systems?.length).slice(0, 3), n = S.news.items[0];
      ps.forEach((p, k) => { S.saved[p.pmid] = Object.assign({}, p, { savedAt: Date.now() - k * 40 * 864e5 }); });
      S.saved[saveKey(n)] = Object.assign({}, n, { savedAt: Date.now() });
      store.set('saved', S.saved); switchTab('saved');
      return { papers: ps.map((p) => p.pmid), news: saveKey(n), sys: svSysName(ps[0].systems[0]), title: ps[0].title };
    })()""")
    cards = lambda: app.locator("#view-saved .saved-list > article").count()  # noqa: E731
    assert cards() == 4
    assert app.locator(".sv-month").count() >= 2                     # grouped by the month saved
    # search: narrows, and marks the word
    word = max(keys["title"].split(), key=len).strip(".,:;()")
    app.fill(".sv-q", word)
    app.wait_for_timeout(400)
    assert 1 <= cards() < 4
    assert app.locator("#view-saved .paper-title mark").count() >= 1
    run(app, "showSaved('')")
    # a topic from the first paper's organ system
    run(app, f"svSet('topic', {keys['sys']!r})")
    assert keys["papers"][0] in app.locator("#view-saved .saved-list").inner_html()
    assert keys["news"] not in app.locator("#view-saved .saved-list").inner_html()
    run(app, "showSaved('')")
    # tags: added in the sheet, filtered, searchable, exported, renamed
    run(app, f"openTagSheet(S.saved[{keys['papers'][0]!r}])", 300)
    app.locator(".sv-tagsheet input").fill("teaching file, TAVR")
    app.keyboard.press("Enter")
    run(app, "closeSheet()", 300)
    assert run(app, f"S.saved[{keys['papers'][0]!r}].tags") == ["teaching file", "TAVR"]
    run(app, "svSet('tag', 'tavr')")
    assert cards() == 1
    run(app, "showSaved('')")
    app.fill(".sv-q", "#teaching")
    app.wait_for_timeout(400)
    assert cards() == 1
    assert "KW  - TAVR" in run(app, f"risOf(S.saved[{keys['papers'][0]!r}])")
    run(app, "renameTag('teaching file', 'Teaching')")
    assert run(app, f"S.saved[{keys['papers'][0]!r}].tags") == ["Teaching", "TAVR"]


SCREENS = {
    "feed": "switchTab('feed')",
    "saved": "switchTab('saved')",
    "abstract": "openAbstract(S.feed.items.find((i) => i.pmid))",
    "search": "openSearch()",
    "tags": "switchTab('saved'); openTagSheet(Object.values(S.saved)[0])",
    "note": "switchTab('saved'); document.querySelector('#view-saved .note-add')?.click()",
}


def test_controls_have_names_and_inputs_dont_zoom(app):
    """Every visible button, link and box says what it is (VoiceOver), and text boxes are 16px or more
    (smaller makes iOS zoom the page while you type)."""
    run(app, "(() => { const p = S.feed.items.find((i) => i.pmid); S.saved[p.pmid] = Object.assign({}, p, { savedAt: Date.now() }); store.set('saved', S.saved); })()")
    panes = run(app, "TUNE_TABS.map(([k]) => k)")
    screens = dict(SCREENS, **{f"tune-{k}": f"switchTab('tune'); setPane('{k}')" for k in panes})
    unnamed, small = {}, {}
    for name, js in screens.items():
        run(app, "closeSheet()", 150)
        run(app, js, 500)
        unnamed[name] = run(app, """[...document.querySelectorAll('.view:not([hidden]) :is(button, a[href], input, textarea, select), #sheet.open :is(button, a[href], input, textarea, select)')]
          .filter((x) => x.offsetParent && x.type !== 'hidden')
          .filter((x) => !((x.getAttribute('aria-label') || x.title || x.placeholder || x.textContent || '').trim() || x.labels?.length || x.getAttribute('aria-labelledby')))
          .map((x) => x.outerHTML.slice(0, 120))""")
        small[name] = run(app, """[...document.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]), textarea, select')]
          .filter((x) => x.offsetParent && parseFloat(getComputedStyle(x).fontSize) < 16).map((x) => x.className + ' ' + getComputedStyle(x).fontSize)""")
    assert not {k: v for k, v in unnamed.items() if v}, "controls without a name"
    assert not {k: v for k, v in small.items() if v}, "text boxes under 16px"
