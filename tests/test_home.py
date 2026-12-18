"""Readout at home (home/): the job table against the workflows, the timers, the runner, the web service,
and the app in home mode. Everything that runs a job does it in a throwaway copy of the app (its own git
history), never in this repository."""
from __future__ import annotations

import json
import os
import re
import shutil
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from home import jobs as J  # noqa: E402
from home import run as R  # noqa: E402
from home import units as U  # noqa: E402

WF = ROOT / ".github" / "workflows"
GIT_ENV = {"GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@t"}


# ── the job table mirrors the workflows ────────────────────────────────────

def workflow(name: str) -> dict:
    w = yaml.safe_load((WF / f"{name}.yml").read_text())
    jobs = w["jobs"]
    build = next(j for k, j in jobs.items() if k != "save" and "steps" in j)
    steps = [s for s in build["steps"] if "run" in s]
    due = next((s["run"].split()[3:] for s in steps if "pipeline.due" in s["run"]), None)
    runs = [(re.search(r"python -m (\S+)", s["run"])[1], tuple(sorted((s.get("env") or {}).keys())))
            for s in steps if re.match(r"python -m pipeline\.", s["run"].strip())]
    save = jobs["save"]["steps"]
    allow = next(s["env"]["ALLOW"] for s in save if "ALLOW" in (s.get("env") or {}))
    msg = re.search(r'git commit -m "([^"]+)"', next(s["run"] for s in save if "git commit" in s.get("run", "")))[1]
    msg = msg.replace("$(date -u +%F\\ %H:%M)", "{date} {time}").replace("$(date -u +%F)", "{date}")
    notify = any(str(j.get("uses", "")).endswith("notify.yml") for j in jobs.values())
    return {"due": tuple(due) if due else None, "steps": runs, "allow": allow, "msg": msg, "timeout": build.get("timeout-minutes"), "notify": notify}


@pytest.mark.parametrize("name", sorted(J.JOBS))
def test_job_table_matches_its_workflow(name):
    w, j = workflow(name), J.JOBS[name]
    assert j.due == w["due"]
    assert [(m, tuple(sorted(k))) for m, k in j.steps] == w["steps"]
    assert j.allow == w["allow"]
    assert j.msg == w["msg"]
    assert j.timeout == w["timeout"]
    assert j.notify == w["notify"]


def test_every_scheduled_workflow_has_a_home_job():
    scheduled = {p.stem for p in WF.glob("*.yml") if U.crons(p)} - {"codeql"}
    assert scheduled <= set(J.JOBS)
    assert set(U.JOBS) == scheduled
    named = set(re.findall(r"\b([a-z]+)\)\s*gh workflow run", (WF / "settings.yml").read_text()) or ["news", "watch", "radar", "horizon"])
    assert set(J.AFTER_SETTINGS) == {"news", "watch", "radar", "horizon"} and named


# ── timers ─────────────────────────────────────────────────────────────────

def test_cron_to_on_calendar():
    assert U.on_calendar("23 1-23/2 * * *") == "*-*-* 1,3,5,7,9,11,13,15,17,19,21,23:23:00 UTC"
    assert U.on_calendar("43 4 * * 1") == "Mon *-*-* 4:43:00 UTC"
    assert U.on_calendar("13 4,16 5-10 * *") == "*-*-5,6,7,8,9,10 4,16:13:00 UTC"
    assert U.on_calendar("11,41 * * 10-12,1-5 *") == "*-1,2,3,4,5,10,11,12-* *:11,41:00 UTC"
    for bad in ("61 * * * *", "* * * *", "1 2 3 4 5 6", "*/0 * * * *", "1;rm * * * *", "1 2 3 * 1", "1 2\n3 * * *"):
        with pytest.raises(ValueError):
            U.on_calendar(bad)


def test_timers_carry_every_cron_and_the_units_are_valid(tmp_path):
    out = subprocess.run([sys.executable, str(ROOT / "home" / "units.py"), str(ROOT), str(tmp_path)], capture_output=True, text=True, check=True).stdout
    assert {line[1:] for line in out.split()} == {f"readout-{j}.timer" for j in U.JOBS}
    for job in U.JOBS:
        text = (tmp_path / f"readout-{job}.timer").read_text()
        cals = re.findall(r"^OnCalendar=(.+)$", text, re.M)
        assert cals == [U.on_calendar(c) for c in U.crons(WF / f"{job}.yml")]
        assert f"Unit=readout-job@{job}.service" in text and "Persistent=true" in text
    web = (tmp_path / "readout-web.service").read_text()
    for must in ("User=readout", "ProtectSystem=strict", "ProtectHome=yes", "ReadWritePaths=/var/lib/readout", "NoNewPrivileges=yes", "-m home.serve"):
        assert must in web
    assert "--event schedule" in (tmp_path / "readout-job@.service").read_text()
    assert "--event manual" in (tmp_path / "readout-now@.service").read_text()
    if shutil.which("systemd-analyze"):
        for job in U.JOBS:
            for c in re.findall(r"^OnCalendar=(.+)$", (tmp_path / f"readout-{job}.timer").read_text(), re.M):
                assert subprocess.run(["systemd-analyze", "calendar", c], capture_output=True).returncode == 0, c


def test_units_refuse_odd_paths(tmp_path):
    for args in (["--base", "/var/lib/x\nExecStart=/bin/sh"], ["--user", "root; rm"], ["--base", "relative"]):
        r = subprocess.run([sys.executable, str(ROOT / "home" / "units.py"), str(ROOT), str(tmp_path), *args], capture_output=True, text=True)
        assert r.returncode != 0


def test_installer_needs_a_64_bit_system(tmp_path):
    """A 32-bit Raspberry Pi OS would have to compile Pillow, PyYAML and cffi: the installer says so first."""
    stub = tmp_path / "dpkg"
    stub.write_text("#!/bin/sh\necho armhf\n")
    stub.chmod(0o755)
    r = subprocess.run(["bash", str(ROOT / "home" / "install.sh")], env={"PATH": f"{tmp_path}:/usr/bin:/bin"}, capture_output=True, text=True)
    assert r.returncode == 1 and "64-bit" in r.stderr and "Raspberry Pi OS Lite (64-bit)" in r.stderr
    if os.geteuid() != 0:                             # past the check, it asks for sudo (as root it would install)
        stub.write_text("#!/bin/sh\necho arm64\n")
        r = subprocess.run(["bash", str(ROOT / "home" / "install.sh")], env={"PATH": f"{tmp_path}:/usr/bin:/bin"}, capture_output=True, text=True)
        assert r.returncode == 1 and "sudo" in r.stderr


@pytest.mark.parametrize("script, first", [("install.sh", "dpkg"), ("drive.sh", "id")])
def test_script_cut_short_runs_nothing(tmp_path, script, first):
    """curl ... | sudo bash runs a script as it arrives: one cut off anywhere before its last line must run
    nothing at all (everything is in main(), called on the last line)."""
    text = (ROOT / "home" / script).read_bytes()
    assert text.rstrip().endswith(b'\nmain "$@"')
    marker = tmp_path / "ran"
    stub = tmp_path / first                           # its first outside command: note it, then stop safely
    stub.write_text(f"#!/bin/sh\ntouch {marker}\n" + ("echo armhf\n" if first == "dpkg" else "echo 1000\n"))
    stub.chmod(0o755)
    env = {"PATH": f"{tmp_path}:/usr/bin:/bin"}
    last = text.rstrip().rindex(b"\n") + 1
    cuts = sorted({i + 1 for i, c in enumerate(text[:last]) if c == 10} | set(range(1, last, 61)))
    for cut in cuts:
        r = subprocess.run(["bash"], input=text[:cut], env=env, capture_output=True, cwd=tmp_path)
        assert not marker.exists() and r.stdout == b"", f"cut at byte {cut} ran: {text[max(0, cut - 60):cut]!r}"
    r = subprocess.run(["bash"], input=text, env=env, capture_output=True, cwd=tmp_path)
    assert marker.exists() and r.returncode == 1 and b"Stopped" in r.stderr     # whole, it does run


# ── a throwaway copy of the app ────────────────────────────────────────────

FAKE = '''import json, os, pathlib, sys, time
mode = pathlib.Path("fake-mode").read_text().strip() if pathlib.Path("fake-mode").exists() else ""
pathlib.Path("docs/data/fake-env.json").write_text(json.dumps(sorted(os.environ)))
if mode == "sleep":
    time.sleep(30)
if mode == "fail":
    print("failing on purpose"); sys.exit(3)
pathlib.Path("docs/data/fake.json").write_text(json.dumps({"generated": "2099-01-01T00:00:00Z", "n": time.time()}))
pathlib.Path("cache/not-mine.json").write_text("{}")
print("fake job done")
'''
STUB_NEWS = '''"""A stand-in for the news job in the test copy: brings news.json up to date without the network."""
import json, pathlib
from datetime import datetime, timezone
p = pathlib.Path("docs/data/news.json")
d = json.loads(p.read_text())
d["generated"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
d["_stub"] = True
p.write_text(json.dumps(d))
print("news (stand-in) done")
'''


@pytest.fixture(scope="module")
def copy_app(tmp_path_factory):
    app = tmp_path_factory.mktemp("app")
    for d in ("home", "pipeline", "config", "docs", ".github"):
        shutil.copytree(ROOT / d, app / d, ignore=shutil.ignore_patterns("__pycache__"))
    (app / "cache").mkdir(exist_ok=True)
    for f in (ROOT / "cache").glob("*.json") if (ROOT / "cache").exists() else []:
        shutil.copy(f, app / "cache" / f.name)
    (app / "fakejob.py").write_text(FAKE)
    (app / "pipeline" / "build_news.py").write_text(STUB_NEWS)
    env = {**os.environ, **GIT_ENV}
    for cmd in (["git", "init", "-q", "-b", "home"], ["git", "add", "-A"], ["git", "commit", "-qm", "copy"]):
        subprocess.run(cmd, cwd=app, check=True, env=env, capture_output=True)
    state = app.parent / "state"
    keys = app.parent / "keys.env"
    keys.write_text("# test\nNCBI_EMAIL=me@example.org\nTMDB_TOKEN='tmdb-secret'\nNOT_A_KEY=x\n")
    return app, state, keys, app.parent / "push-setup"


@pytest.fixture()
def runner(copy_app, monkeypatch):
    app, state, keys, push = copy_app
    monkeypatch.setattr(R, "APP", app)
    monkeypatch.setattr(R, "STATE", state)
    monkeypatch.setattr(R, "KEYS_FILE", keys)
    monkeypatch.setattr(R, "PUSH_FILE", push)
    monkeypatch.chdir(app)
    monkeypatch.setitem(J.JOBS, "fake", J.Job(steps=(("fakejob", ("NCBI_EMAIL",)),), allow=r"^docs/data/fake(?:-env)?\.json$",
                                               msg="Fake {date}", timeout=1))
    (app / "fake-mode").unlink(missing_ok=True)
    return app


def git_out(app, *args):
    return subprocess.run(["git", *args], cwd=app, capture_output=True, text=True, check=True).stdout


def test_keys_file():
    p = Path(os.environ.get("TMPDIR", "/tmp")) / f"readout-keys-{os.getpid()}"
    p.write_text("NCBI_EMAIL = a@b.c\nNCBI_API_KEY=\"k1\"\n# TMDB_TOKEN=x\nOTHER=y\nOPENALEX_API_KEY=\n")
    try:
        assert R.read_keys(p) == {"NCBI_EMAIL": "a@b.c", "NCBI_API_KEY": "k1"}
    finally:
        p.unlink()


def test_runner_saves_only_its_files_and_gives_only_its_keys(runner, monkeypatch):
    monkeypatch.setenv("OUTSIDE_SECRET", "x")
    assert R.run_job("fake") == 0
    st = R.read_state("fake")
    assert st["conclusion"] == "success" and st["saved"] >= 1
    assert git_out(runner, "log", "-1", "--format=%s").startswith("Fake 20")
    saved = git_out(runner, "show", "--name-only", "--format=", "HEAD").split()
    assert "docs/data/fake.json" in saved and "cache/not-mine.json" not in saved
    assert "cache/not-mine.json" in git_out(runner, "status", "--porcelain")      # left alone, not saved
    env = json.loads((runner / "docs/data/fake-env.json").read_text())
    assert "NCBI_EMAIL" in env and "TMDB_TOKEN" not in env and "OUTSIDE_SECRET" not in env and "NOT_A_KEY" not in env
    assert "fake job done" in (R.STATE / "fake.log").read_text()


def test_runner_skips_a_scheduled_run_when_fresh(runner, monkeypatch):
    monkeypatch.setitem(J.JOBS, "fake", J.Job(steps=(("fakejob", ()),), allow=r"^docs/data/fake\.json$", msg="Fake {date}", timeout=1,
                                               due=("docs/data/fake.json", "24")))
    (runner / "docs/data/fake.json").write_text(json.dumps({"generated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}))
    assert R.run_job("fake", event="schedule") == 0
    assert R.read_state("fake")["conclusion"] == "skipped"
    assert R.run_job("fake", event="manual") == 0                   # one you start always runs
    assert R.read_state("fake")["conclusion"] == "success"


def test_runner_one_at_a_time(runner):
    before = R.read_state("fake")
    with R.lock("fake") as got:
        assert got
        assert R.is_running("fake")
        assert R.run_job("fake") == 0
    assert R.read_state("fake") == before                           # the second start changed nothing
    assert not R.is_running("fake")


def test_runner_takes_turns_on_a_small_machine(runner, monkeypatch):
    """Under 1 GB of memory (a Pi 3A+), a job waits for the one running, says so, then runs; elsewhere it doesn't wait."""
    import threading
    monkeypatch.setenv("READOUT_ONE_AT_A_TIME", "1")
    done = []
    with R.lock("turns") as got:                                    # another job has the turn
        assert got
        t = threading.Thread(target=lambda: done.append(R.run_job("fake")))
        t.start()
        time.sleep(1.5)
        assert not done and "take turns" in (R.STATE / "fake.log").read_text()
        assert R.read_state("fake")["status"] == "running"          # the phone sees it started
    t.join(30)
    assert done == [0] and R.read_state("fake")["conclusion"] == "success"
    assert "Its turn now" in (R.STATE / "fake.log").read_text()
    monkeypatch.setenv("READOUT_ONE_AT_A_TIME", "0")
    with R.lock("turns"):
        assert R.run_job("fake") == 0                              # a bigger machine: no waiting
    monkeypatch.delenv("READOUT_ONE_AT_A_TIME")
    assert R.small_machine() == (int(open("/proc/meminfo").read().split("MemTotal:")[1].split()[0]) < R.SMALL_MB * 1024)


def test_runner_failure_and_time_limit(runner, monkeypatch):
    (runner / "fake-mode").write_text("fail")
    assert R.run_job("fake") == 1
    st = R.read_state("fake")
    assert st["conclusion"] == "failure" and "exit 3" in st["note"] and st["saved"] == 0
    monkeypatch.setitem(J.JOBS, "fake", J.Job(steps=(("fakejob", ()),), allow=r"^docs/data/fake\.json$", msg="Fake {date}", timeout=0.03))
    (runner / "fake-mode").write_text("sleep")
    t = time.time()
    assert R.run_job("fake") == 1
    assert time.time() - t < 15
    assert "time limit" in R.read_state("fake")["note"]


# ── the web service ────────────────────────────────────────────────────────

def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.fixture(scope="module")
def server(copy_app):
    app, state, keys, push = copy_app
    port = free_port()
    env = {"PATH": os.environ.get("PATH", ""), "HOME": str(app.parent), "READOUT_PORT": str(port), "READOUT_STATE": str(state),
           "READOUT_KEYS": str(keys), "READOUT_PUSH_SETUP": str(push), **GIT_ENV}
    p = subprocess.Popen([sys.executable, "-m", "home.serve"], cwd=app, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    base = f"http://127.0.0.1:{port}"
    for _ in range(100):
        try:
            urllib.request.urlopen(base + "/api/home", timeout=1)
            break
        except OSError:
            time.sleep(0.1)
    yield base, app, state, push
    p.terminate()
    p.wait(timeout=10)


def call(url, method="GET", body=None, headers=None):
    data = json.dumps(body).encode() if isinstance(body, (dict, list)) else body
    req = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return r.status, r.headers, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.headers, e.read()


APP_HEADERS = {"X-Readout": "1", "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin"}


def test_serves_the_app_and_nothing_else(server):
    base = server[0]
    code, h, _ = call(base + "/")
    assert code == 200
    code, h, _ = call(base + "/sw.js")
    assert code == 200 and h["Content-Type"].startswith("text/javascript")
    code, h, _ = call(base + "/data/news.json")
    assert code == 200 and h["Cache-Control"] == "no-cache" and h["X-Content-Type-Options"] == "nosniff"
    code, h, _ = call(base + "/manifest.webmanifest")
    assert code == 200 and h["Content-Type"].startswith("application/manifest+json")
    for bad in ("/../home/run.py", "/%2e%2e/home/run.py", "/.git/config", "/data/", "/..%2f..%2fetc/passwd"):
        assert call(base + bad)[0] == 404, bad


def test_api_home_and_runs(server):
    base = server[0]
    code, _, body = call(base + "/api/home")
    d = json.loads(body)
    assert code == 200 and d["home"] is True and d["keys"] == {"NCBI_EMAIL": True, "NCBI_API_KEY": False, "TMDB_TOKEN": True, "OPENALEX_API_KEY": False}
    assert set(json.loads(call(base + "/api/runs")[2])) == set(J.JOBS)
    assert call(base + "/api/runs/nope")[0] == 404
    assert call(base + "/api/log/rm%20-rf")[0] == 404


def test_api_refuses_requests_not_from_the_app(server):
    base = server[0]
    url = base + "/api/run/roads"
    assert call(url, "POST", {}, {"Content-Type": "application/json"})[0] == 403                          # no X-Readout
    assert call(url, "POST", b"a=1", {"X-Readout": "1", "Content-Type": "application/x-www-form-urlencoded"})[0] == 403
    assert call(url, "POST", {}, {**APP_HEADERS, "Sec-Fetch-Site": "cross-site"})[0] == 403
    assert call(url, "POST", {}, {"X-Readout": "1", "Content-Type": "application/json", "Origin": "https://evil.example"})[0] == 403
    assert call(base + "/api/run/rm", "POST", {}, APP_HEADERS)[0] == 404
    assert call(base + "/api/run/settings", "POST", {}, APP_HEADERS)[0] == 404       # settings come with their changes
    assert call(url, "OPTIONS")[0] == 405 and call(url, "PUT", {}, APP_HEADERS)[0] == 405
    assert call(base + "/api/push-setup", "DELETE")[0] == 403
    assert call(url, "POST", b"x" * (70 * 1024), APP_HEADERS)[0] == 400


def wait_done(base, job, after=0, limit=60):
    for _ in range(limit * 10):
        st = json.loads(call(f"{base}/api/runs/{job}")[2]) or {}
        if st.get("id", 0) > after and st.get("status") == "completed":
            return st
        time.sleep(0.1)
    raise AssertionError(f"{job} didn't finish")


def test_start_jobs_settings_and_notifications(server):
    base, app, state, push = server
    push.unlink(missing_ok=True)
    code, _, body = call(base + "/api/run/notify", "POST", {"test": True}, APP_HEADERS)
    assert code == 202 and json.loads(body)["started"] is True
    assert wait_done(base, "notify")["conclusion"] == "skipped"                       # no setup here yet
    assert call(base + "/api/run/notify", "POST", {"test": True}, APP_HEADERS)[0] == 429   # a second tap
    # Apply settings: checked and saved by the real settings job, in the copy's own history
    code, _, body = call(base + "/api/settings", "POST", {"changes": json.dumps({"news": {}}), "run_jobs": False}, APP_HEADERS)
    assert code == 202
    st = wait_done(base, "settings")
    assert st["conclusion"] == "success", st
    assert "Settings from the app" in git_out(app, "log", "-3", "--format=%s")
    assert call(base + "/api/settings", "POST", {"changes": ""}, APP_HEADERS)[0] == 400
    # a notification setup: checked with the notify job's own rules, kept only for the readout user
    good = {"v": 1, "sub": {"endpoint": "https://web.push.apple.com/QK" + "a" * 60, "keys": {"p256dh": "B" * 87, "auth": "c" * 22}}, "key": "d" * 43, "groups": ["watch"]}
    assert call(base + "/api/push-setup", "POST", {"setup": json.dumps({**good, "sub": {**good["sub"], "endpoint": "https://evil.example/x"}})}, APP_HEADERS)[0] == 400
    assert call(base + "/api/push-setup", "POST", {"setup": "not json"}, APP_HEADERS)[0] == 400
    assert call(base + "/api/push-setup", "POST", {"setup": json.dumps(good)}, APP_HEADERS)[0] == 200
    assert push.exists() and (push.stat().st_mode & 0o777) == 0o600
    assert json.loads(call(base + "/api/home")[2])["push"] is True
    assert call(base + "/api/push-setup", "DELETE", None, {"X-Readout": "1", "Sec-Fetch-Site": "same-origin"})[0] == 200
    assert not push.exists()


# ── the app, in home mode ──────────────────────────────────────────────────

CHROME = os.environ.get("READOUT_CHROME") or next(
    (p for p in ("/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", shutil.which("google-chrome") or "", shutil.which("chromium") or "")
     if p and os.path.exists(p)), None)


@pytest.mark.skipif(not CHROME, reason="no Chrome or Chromium on this machine")
def test_app_in_home_mode(server):
    sync_api = pytest.importorskip("playwright.sync_api")
    base, app, state, push = server
    good = {"v": 1, "sub": {"endpoint": "https://web.push.apple.com/QK" + "a" * 60, "keys": {"p256dh": "B" * 87, "auth": "c" * 22}}, "key": "d" * 43, "groups": []}
    with sync_api.sync_playwright() as p:
        b = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])
        ctx = b.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.route("**/*", lambda r: r.continue_() if r.request.url.startswith(base) else r.abort())
        page.goto(base + "/", wait_until="networkidle")
        page.wait_for_function("typeof HOME === 'object' && HOME.on === true && !!HOME.info", timeout=20000)
        assert page.evaluate("store.get('homeMode') === true && canRun() && runsWhere() === 'your computer'")
        # Tune → You: the computer, not the token
        page.evaluate("switchTab('tune'); setPane('you', 'tune-token'); document.querySelectorAll('#view-tune details').forEach((d) => d.open = true)")
        page.wait_for_timeout(500)
        text = page.evaluate("document.querySelector('#view-tune').textContent")
        assert "Runs on your computer" in text and "sudo readout keys" in text and "github_pat_" not in text
        # Run now: alerts with no setup on the computer: skipped, and Tune says so
        page.evaluate("runJob('notify', { test: true })")
        page.wait_for_function("latestRun('notify.yml').then((r) => r && r.status === 'completed')", timeout=20000)
        assert page.evaluate("latestRun('notify.yml').then((r) => r.conclusion)") == "skipped"
        # Update now: the news job on the computer (a stand-in here), then its fresh copy
        before = page.evaluate("S.news.generated")
        data = page.evaluate("updateNewsNow().then((d) => d && { gen: d.generated, stub: d._stub })")
        assert data and data["stub"] is True and data["gen"] > before
        # notifications: the setup goes to the computer, checked there
        page.evaluate(f"(async () => {{ pushState = {{ setup: {json.dumps(json.dumps(good))}, at: localDay(), groups: [] }}; await sendSetupHome(); }})()")
        assert push.exists() and json.loads(push.read_text())["key"] == "d" * 43
        assert page.evaluate("fetch('api/home').then((r) => r.json()).then((j) => j.push)") is True
        page.evaluate("pushOff()")
        page.wait_for_timeout(800)
        assert not push.exists()
        # the service worker leaves the API alone (always the computer's own answer)
        assert "/api/" in (ROOT / "docs" / "sw.js").read_text()
        ctx.close()
        b.close()
    assert not errors, errors[:3]
