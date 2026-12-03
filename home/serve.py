"""Readout's web service at home: the app (docs/) and a small API for the phone, on 127.0.0.1 only.
Tailscale Serve puts it on an HTTPS address that only your own devices can open (home/README.md).

    python -m home.serve            (READOUT_PORT, default 8780)

The API (JSON). Anything that changes something is a POST or DELETE that has to carry X-Readout: 1 and,
for a POST, Content-Type: application/json, and come from the app's own page (Sec-Fetch-Site or Origin):
a web page elsewhere can't make your phone start a job here. Nothing here sends CORS headers.

  GET    /api/home            this computer: its name, Readout's version, which keys are set, notifications
  GET    /api/runs            every job's latest run
  GET    /api/runs/<job>      one job's latest run
  GET    /api/log/<job>       its log, as text
  POST   /api/run/<job>       start it now: {"all": true} for the news, {"test": true} or {"choices": "…"} for alerts
  POST   /api/settings        {"changes": "…", "run_jobs": true}: Apply settings, as the app sends them
  POST   /api/push-setup      {"setup": "…"}: this phone's notification setup (kept only on this computer)
  DELETE /api/push-setup      notifications off
"""
from __future__ import annotations

import json
import os
import re
import socket
import subprocess
import sys
import tempfile
import threading
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

from .jobs import JOBS, KEYS
from .run import APP, PUSH_FILE, STATE, is_running, push_setup, read_keys, read_state

DOCS = APP / "docs"
PORT = int(os.environ.get("READOUT_PORT", "8780"))
BODY_MAX = 64 * 1024
LONG_CACHE = ("/data/figs/", "/fonts/", "/icons/")     # never change once written
TYPES = {".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json", ".webmanifest": "application/manifest+json",
         ".webp": "image/webp", ".woff2": "font/woff2", ".ics": "text/calendar; charset=utf-8", ".svg": "image/svg+xml",
         ".css": "text/css", ".html": "text/html; charset=utf-8", ".png": "image/png", ".txt": "text/plain; charset=utf-8"}
_started: dict[str, float] = {}
_lock = threading.Lock()
_version: dict = {"at": 0.0, "v": None}


def version() -> dict:
    """The code's latest change here (not the data saves), for Tune."""
    if time.time() - _version["at"] < 60 and _version["v"]:
        return _version["v"]
    try:
        out = subprocess.run(["git", "log", "-1", "--format=%h %cI", "--", ".", ":!docs/data", ":!cache", ":!config/overrides.json"],
                             cwd=APP, capture_output=True, text=True, timeout=10).stdout.split()
        v = {"commit": out[0], "date": out[1]} if len(out) == 2 else None
    except (OSError, subprocess.SubprocessError):
        v = None
    _version.update(at=time.time(), v=v)
    return v


def run_view(job: str) -> dict | None:
    st = read_state(job)
    if st and st.get("status") == "running" and not is_running(job):      # the computer restarted mid-run
        st = {**st, "status": "completed", "conclusion": "failure", "note": "Stopped before it finished (did the computer restart?)"}
    return st


def spawn(job: str, *extra: str) -> None:
    env = {k: v for k, v in os.environ.items() if k.startswith("READOUT_") or k in ("PATH", "HOME", "LANG")}
    subprocess.Popen([sys.executable, "-m", "home.run", job, "--event", "manual", *extra], cwd=APP, env=env,
                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)


def handoff(text: str) -> str:
    """A one-off file for the runner (it reads and deletes it): settings changes or alert choices."""
    STATE.mkdir(parents=True, exist_ok=True)
    fd, path = tempfile.mkstemp(dir=STATE, prefix=".in-")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(text)
    return path


def start(job: str, *extra: str) -> tuple[int, dict]:
    with _lock:
        if is_running(job):
            return 409, {"running": True, "run": run_view(job)}
        if time.time() - _started.get(job, 0) < 15:
            return 429, {"error": "Just started; give it a moment."}
        _started[job] = time.time()
        before = (read_state(job) or {}).get("id", 0)
        spawn(job, *extra)
    for _ in range(30):                                  # until the run shows, so the app's next look finds it
        st = read_state(job) or {}
        if st.get("id", 0) > before:
            return 202, {"started": True, "run": st}
        time.sleep(0.1)
    return 202, {"started": True, "run": None}


class Handler(SimpleHTTPRequestHandler):
    server_version = "Readout"
    sys_version = ""
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, **TYPES}

    # ── answers ──
    def send_json(self, code: int, obj) -> None:
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def end_headers(self) -> None:
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        if not self.path.startswith("/api/") and "Cache-Control" not in "".join(map(str, getattr(self, "_headers_buffer", []))):
            path = urlsplit(self.path).path
            self.send_header("Cache-Control", "public, max-age=604800" if path.startswith(LONG_CACHE) else "no-cache")
        super().end_headers()

    def log_message(self, fmt: str, *args) -> None:       # the journal gets problems, not every file
        if args and str(args[1] if len(args) > 1 else "").startswith(("4", "5")):
            super().log_message(fmt, *args)

    # ── the app's files ──
    def translate_path(self, path: str) -> str:
        p = super().translate_path(path)
        real = os.path.realpath(p)
        if not (real == str(DOCS) or real.startswith(str(DOCS) + os.sep)) or any(s.startswith(".") for s in urlsplit(path).path.split("/") if s):
            return str(DOCS / "__missing__")                # outside docs/, or a hidden file
        return p

    def list_directory(self, path):                        # no listings
        self.send_error(404)
        return None

    # ── the API ──
    def trusted(self) -> bool:
        if self.headers.get("X-Readout") != "1":
            return False
        if self.command == "POST" and self.headers.get("Content-Type", "").split(";")[0].strip().lower() != "application/json":
            return False
        site = self.headers.get("Sec-Fetch-Site")
        if site:
            return site in ("same-origin", "none")
        origin = self.headers.get("Origin")
        if not origin:
            return True                                   # not a browser (curl here): only this computer and your devices reach it
        hosts = {self.headers.get("Host", ""), self.headers.get("X-Forwarded-Host", "")} - {""}
        return urlsplit(origin).netloc in hosts

    def body(self) -> dict | None:
        try:
            n = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            return None
        if n <= 0 or n > BODY_MAX:
            return None
        try:
            d = json.loads(self.rfile.read(n))
        except (ValueError, UnicodeDecodeError):
            return None
        return d if isinstance(d, dict) else None

    def do_GET(self) -> None:
        path = urlsplit(self.path).path
        if not path.startswith("/api/"):
            return super().do_GET()
        if path == "/api/home":
            keys = read_keys()
            return self.send_json(200, {"home": True, "name": socket.gethostname(), "version": version(),
                                        "keys": {k: k in keys for k in KEYS}, "push": bool(push_setup()), "jobs": list(JOBS)})
        if path == "/api/runs":
            return self.send_json(200, {j: run_view(j) for j in JOBS})
        m = re.fullmatch(r"/api/(runs|log)/([a-z]+)", path)
        if m and m[2] in JOBS:
            if m[1] == "runs":
                return self.send_json(200, run_view(m[2]))
            try:
                text = (STATE / f"{m[2]}.log").read_bytes()
            except OSError:
                text = b"No log yet: this job hasn't run on this computer."
            self.send_response(200)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Content-Length", str(len(text)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(text)
            return None
        return self.send_json(404, {"error": "Not found"})

    def do_HEAD(self) -> None:
        if urlsplit(self.path).path.startswith("/api/"):
            return self.send_json(405, {"error": "Not allowed"})
        return super().do_HEAD()

    def do_POST(self) -> None:
        path = urlsplit(self.path).path
        if not self.trusted():
            return self.send_json(403, {"error": "Only the Readout app can do that."})
        d = self.body()
        if d is None:
            return self.send_json(400, {"error": "That didn't look like the app's request."})
        m = re.fullmatch(r"/api/run/([a-z]+)", path)
        if m and m[1] in JOBS and m[1] != "settings":
            job, extra = m[1], []
            if job == "news" and d.get("all") is True:
                extra.append("--all")
            if job == "notify":
                if d.get("test") is True:
                    extra.append("--test")
                ch = d.get("choices")
                if isinstance(ch, str) and ch.strip():
                    if len(ch) > 32 * 1024:
                        return self.send_json(400, {"error": "Those choices are too long."})
                    extra += ["--choices-file", handoff(ch)]
            return self.send_json(*start(job, *extra))
        if path == "/api/settings":
            ch = d.get("changes")
            if not isinstance(ch, str) or not ch.strip():
                return self.send_json(400, {"error": "No changes came with it."})
            extra = ["--changes-file", handoff(ch)] + (["--run-jobs"] if d.get("run_jobs") is True else [])
            return self.send_json(*start("settings", *extra))
        if path == "/api/push-setup":
            s = d.get("setup")
            if not isinstance(s, str) or len(s) > 16 * 1024:
                return self.send_json(400, {"error": "That isn't a notification setup from this app."})
            from pipeline.notify import SetupError, parse_setup     # the notify job's own check, before keeping it
            try:
                parse_setup(s)
            except SetupError as e:
                return self.send_json(400, {"error": f"That notification setup won't work: {e}."})
            PUSH_FILE.parent.mkdir(parents=True, exist_ok=True)
            fd, tmp = tempfile.mkstemp(dir=PUSH_FILE.parent, prefix=".push-")
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                f.write(s.strip())
            os.chmod(tmp, 0o600)
            os.replace(tmp, PUSH_FILE)
            return self.send_json(200, {"ok": True})
        return self.send_json(404, {"error": "Not found"})

    def do_DELETE(self) -> None:
        if not self.trusted():
            return self.send_json(403, {"error": "Only the Readout app can do that."})
        if urlsplit(self.path).path == "/api/push-setup":
            PUSH_FILE.unlink(missing_ok=True)
            return self.send_json(200, {"ok": True})
        return self.send_json(404, {"error": "Not found"})

    def do_PUT(self) -> None:
        self.send_json(405, {"error": "Not allowed"})

    do_PATCH = do_OPTIONS = do_PUT


def make_server(port: int = PORT) -> ThreadingHTTPServer:
    srv = ThreadingHTTPServer(("127.0.0.1", port), partial(Handler, directory=str(DOCS)))
    srv.daemon_threads = True
    return srv


def main() -> int:
    srv = make_server()
    print(f"Readout on http://127.0.0.1:{srv.server_address[1]}/ (Tailscale Serve puts it on your devices)", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
