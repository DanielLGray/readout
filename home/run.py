"""Run one Readout job on this computer, as its GitHub workflow does.

    python -m home.run <job> [--event schedule|manual] [--all] [--test] [--choices-file F] [--changes-file F] [--run-jobs]

- One run of a job at a time: a second start while one is running ends at once and says so.
- A scheduled run asks pipeline.due first, as the workflow does (a backup time skips once the data is
  fresh; the heavy PubMed jobs skip in NCBI's peak hours). A run you start always runs.
- Each step sees only the keys its workflow step sees (home/jobs.py), read from the keys file, and none
  of this computer's own environment.
- Only the job's own files (its ALLOW list) are saved, in the local git history, as the save job does.
- After a save, new alerts go out (news, papers, Watch) if notifications are set up; after Apply
  settings, the jobs whose settings changed run.
- Each run's state (running, done, worked or failed, its log) is kept for the phone (home/serve.py).
"""
from __future__ import annotations

import argparse
import fcntl
import json
import os
import re
import signal
import subprocess
import sys
import tempfile
import threading
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

from .jobs import AFTER_SETTINGS, JOBS, KEYS

APP = Path(__file__).resolve().parent.parent
STATE = Path(os.environ.get("READOUT_STATE", "/var/lib/readout/state"))
KEYS_FILE = Path(os.environ.get("READOUT_KEYS", "/etc/readout/keys.env"))
PUSH_FILE = Path(os.environ.get("READOUT_PUSH_SETUP", "/var/lib/readout/push-setup"))
TRACKED = ("docs/data", "cache", "config/overrides.json")       # what the jobs write (the save jobs' git add)
LOG_MAX = 256 * 1024                                            # the log kept for the phone: its last 256 KB
AUTHOR = {"GIT_AUTHOR_NAME": "Readout (home)", "GIT_AUTHOR_EMAIL": "readout@home.invalid",
          "GIT_COMMITTER_NAME": "Readout (home)", "GIT_COMMITTER_EMAIL": "readout@home.invalid"}


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def read_keys(path: Path | None = None) -> dict:
    """NAME=value lines (quotes optional; # comments); only the names Readout uses."""
    out = {}
    try:
        text = (path or KEYS_FILE).read_text(encoding="utf-8")
    except OSError:
        return out
    for line in text.splitlines():
        m = re.match(r"\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$", line)
        if not m or m[1] not in KEYS:
            continue
        v = m[2]
        if len(v) >= 2 and v[0] == v[-1] and v[0] in "'\"":
            v = v[1:-1]
        if v:
            out[m[1]] = v
    return out


def push_setup() -> str:
    try:
        return PUSH_FILE.read_text(encoding="utf-8").strip()
    except OSError:
        return ""


def state_path(job: str) -> Path:
    return STATE / f"{job}.json"


def write_state(job: str, st: dict) -> None:
    STATE.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=STATE, prefix=f".{job}.", suffix=".json")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(st, f)
    os.replace(tmp, state_path(job))


def read_state(job: str) -> dict | None:
    try:
        return json.loads(state_path(job).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


@contextmanager
def lock(name: str, wait: bool = False):
    """An exclusive lock on STATE/<name>.lock; yields False (and holds nothing) when it's taken and wait is off."""
    STATE.mkdir(parents=True, exist_ok=True)
    f = open(STATE / f"{name}.lock", "a+")
    try:
        try:
            fcntl.flock(f, fcntl.LOCK_EX | (0 if wait else fcntl.LOCK_NB))
        except BlockingIOError:
            yield False
            return
        yield True
    finally:
        f.close()


SMALL_MB = 1000         # under this much memory (a Raspberry Pi 3A+ or Zero 2 W has 512 MB), jobs take turns


def small_machine() -> bool:
    """Too little memory for jobs side by side? READOUT_ONE_AT_A_TIME=1 or 0 decides; otherwise /proc/meminfo."""
    forced = os.environ.get("READOUT_ONE_AT_A_TIME", "")
    if forced in ("0", "1"):
        return forced == "1"
    try:
        with open("/proc/meminfo", encoding="utf-8") as f:
            for line in f:
                if line.startswith("MemTotal:"):
                    return int(line.split()[1]) < SMALL_MB * 1024
    except (OSError, ValueError, IndexError):
        pass
    return False


@contextmanager
def turn(log: "Log"):
    """On a small machine, one job at a time: wait (as long as it takes) for the one running to finish. Elsewhere,
    nothing. The job's own time limit starts once it has its turn."""
    if not small_machine():
        yield
        return
    with lock("turns") as got:
        if got:
            yield
            return
    log.line("Waiting for another job to finish: with under 1 GB of memory, jobs here take turns")
    with lock("turns", wait=True):
        log.line("Its turn now")
        yield


def is_running(job: str) -> bool:
    with lock(job) as got:
        return not got


class Log:
    """The run's log: to STATE/<job>.log (for the phone) and to standard output (the system journal)."""

    def __init__(self, job: str):
        STATE.mkdir(parents=True, exist_ok=True)
        self.path = STATE / f"{job}.log"
        self.f = open(self.path, "w", encoding="utf-8", errors="replace")
        self.mu = threading.Lock()

    def write(self, text: str) -> None:
        with self.mu:
            self.f.write(text)
            self.f.flush()
            sys.stdout.write(text)
            sys.stdout.flush()

    def line(self, text: str) -> None:
        self.write(f"[{datetime.now(timezone.utc).strftime('%H:%M:%S')}] {text}\n")

    def close(self) -> None:
        self.f.close()
        try:                                                   # keep only the end of a long log
            if self.path.stat().st_size > LOG_MAX:
                data = self.path.read_bytes()[-LOG_MAX:]
                self.path.write_bytes(b"[...]\n" + data[data.find(b"\n") + 1:])
        except OSError:
            pass


def step_env(names: tuple, keys: dict, inputs: dict) -> dict:
    """A clean environment: what Python needs, and only the keys and inputs this step is meant to see."""
    env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": os.environ.get("HOME", str(STATE.parent)),
           "LANG": "C.UTF-8", "PYTHONUNBUFFERED": "1", "PYTHONDONTWRITEBYTECODE": "1"}
    for n in names:
        v = inputs.get(n, keys.get(n, ""))
        if v:
            env[n] = v
    return env


def run_step(module: str, env: dict, deadline: float, log: Log) -> int:
    left = deadline - time.monotonic()
    if left <= 0:
        log.line(f"{module}: no time left (the job's limit)")
        return 124
    log.line(f"python -m {module}")
    p = subprocess.Popen([sys.executable, "-m", module], cwd=APP, env=env, stdout=subprocess.PIPE,
                         stderr=subprocess.STDOUT, text=True, errors="replace", start_new_session=True)

    def pump() -> None:                              # its output as it goes, for the journal and the phone
        assert p.stdout is not None
        for out_line in p.stdout:
            log.write(out_line)

    reader = threading.Thread(target=pump, daemon=True)
    reader.start()
    try:                                             # the limit holds even for a step that hangs without a word
        code = p.wait(timeout=max(1, left))
    except subprocess.TimeoutExpired:
        log.line(f"{module}: stopped, over the job's time limit")
        try:
            os.killpg(p.pid, signal.SIGTERM)
            p.wait(timeout=20)
        except (ProcessLookupError, subprocess.TimeoutExpired):
            try:
                os.killpg(p.pid, signal.SIGKILL)
                p.wait(timeout=5)
            except (ProcessLookupError, subprocess.TimeoutExpired):
                pass
        code = 124
    reader.join(timeout=5)
    return code


def git(*args: str, check: bool = True) -> subprocess.CompletedProcess:
    return subprocess.run(["git", *args], cwd=APP, check=check, capture_output=True, text=True,
                          env={**os.environ, **AUTHOR, "GIT_TERMINAL_PROMPT": "0"})


def changed_paths() -> list[str]:
    """Files under what the jobs write that differ from the last save (new, changed or removed)."""
    out = git("status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames", "--", *TRACKED).stdout
    return [e[3:] for e in out.split("\0") if len(e) > 3]


def save(job: str, log: Log) -> int:
    """Save the job's own files (its ALLOW list) in the local history. Returns how many changed."""
    allow = re.compile(JOBS[job].allow)
    with lock("git", wait=True):
        mine = [p for p in changed_paths() if allow.fullmatch(p) and ".." not in p.split("/")]
        if not mine:
            log.line("No changes to save")
            return 0
        for i in range(0, len(mine), 200):
            git("add", "-A", "--", *mine[i:i + 200])
        if git("diff", "--cached", "--quiet", check=False).returncode == 0:
            log.line("No changes to save")
            return 0
        t = datetime.now(timezone.utc)
        git("commit", "--quiet", "--no-verify", "-m", JOBS[job].msg.format(date=t.strftime("%Y-%m-%d"), time=t.strftime("%H:%M")))
        log.line(f"Saved {len(mine)} file{'s' if len(mine) != 1 else ''}")
        return len(mine)


def spawn(job: str, *extra: str) -> None:
    """Start another job in the background (after a save: alerts; after settings: the jobs they're for)."""
    subprocess.Popen([sys.executable, "-m", "home.run", job, "--event", "manual", *extra], cwd=APP,
                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                     start_new_session=True, env={k: v for k, v in os.environ.items() if k.startswith(("READOUT_", "PATH", "HOME", "LANG"))})


def run_job(job: str, event: str = "manual", inputs: dict | None = None, run_jobs: bool = False) -> int:
    if job not in JOBS:
        print(f"No job called {job}. Jobs: {', '.join(JOBS)}", file=sys.stderr)
        return 2
    J = JOBS[job]
    inputs = dict(inputs or {})
    with lock(job) as got:
        if not got:
            print(f"{job} is already running")
            return 0
        started = now_iso()
        st = {"job": job, "id": int(time.time() * 1000), "status": "running", "conclusion": None, "event": event,
              "started": started, "finished": None, "note": "", "saved": 0}
        write_state(job, st)
        log = Log(job)
        code, note, saved = 0, "", 0
        try:
            if J.due and event == "schedule":
                from pipeline.due import age_hours, is_due, off_peak
                path = str(APP / J.due[0])
                due = is_due(path, J.due[1], "schedule")
                if due and "offpeak" in J.due[2:] and not off_peak():
                    note = "Skipped: NCBI's peak hours (weekdays 5 AM to 9 PM Eastern); a later time does the work"
                elif not due:
                    note = f"Skipped: already updated ({age_hours(path):.1f} hours ago)"
                if note:
                    log.line(note)
                    st.update(status="completed", conclusion="skipped", finished=now_iso(), note=note)
                    write_state(job, st)
                    return 0
            keys = read_keys()
            if job == "notify":
                inputs["PUSH_SETUP"] = push_setup()
                if not inputs["PUSH_SETUP"]:
                    note = "Notifications aren't set up on this computer: nothing to send"
                    log.line(note)
                    st.update(status="completed", conclusion="skipped", finished=now_iso(), note=note)
                    write_state(job, st)
                    return 0
            with turn(log):                            # a small machine: after the job before it
                deadline = time.monotonic() + J.timeout * 60
                out_file = None
                for module, names in J.steps:
                    env = step_env(names, keys, inputs)
                    if job == "settings":                  # the jobs whose settings changed come back this way
                        fd, out_file = tempfile.mkstemp(dir=STATE, prefix=".settings-out.")
                        os.close(fd)
                        env["GITHUB_OUTPUT"] = out_file
                    code = run_step(module, env, deadline, log)
                    if code:
                        note = f"{module} failed" + (" (over its time limit)" if code == 124 else f" (exit {code})")
                        break
                if not code:
                    saved = save(job, log)
                    if saved and J.notify and push_setup():
                        log.line("New alerts go out next")
                        spawn("notify")
                    if saved and job == "settings" and run_jobs and out_file:
                        m = re.search(r"^jobs=(.*)$", Path(out_file).read_text(encoding="utf-8"), re.M)
                        for j in (m[1].split() if m else []):
                            if j in AFTER_SETTINGS:
                                log.line(f"Starting {j}, for its new settings")
                                spawn(j)
                if out_file:
                    Path(out_file).unlink(missing_ok=True)
        except Exception as e:                         # noqa: BLE001 — any failure is the run's result, for the phone
            code, note = 1, f"{type(e).__name__}: {e}"
            log.line(note)
        finally:
            if st["status"] == "running":              # a skip has already said so
                st.update(status="completed", conclusion="failure" if code else "success", finished=now_iso(),
                          note=note or ("Saved" if saved else "No changes"), saved=saved)
                write_state(job, st)
            log.close()
        return 1 if code else 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="python -m home.run", description="Run one Readout job on this computer.")
    ap.add_argument("job", choices=sorted(JOBS))
    ap.add_argument("--event", choices=("schedule", "manual"), default="manual")
    ap.add_argument("--all", action="store_true", help="news: ask every outlet, whatever its schedule")
    ap.add_argument("--test", action="store_true", help="notify: send a test notification")
    ap.add_argument("--choices-file", help="notify: your alert choices, as the app sends them")
    ap.add_argument("--changes-file", help="settings: the changes, as the app sends them")
    ap.add_argument("--run-jobs", action="store_true", help="settings: then run the jobs whose settings changed")
    a = ap.parse_args(argv)
    inputs = {"READOUT_ASK_ALL": "true" if a.all else "false"}
    if a.test:
        inputs["NOTIFY_TEST"] = "true"
    for flag, name in ((a.choices_file, "CHOICES"), (a.changes_file, "CHANGES")):
        if flag:
            inputs[name] = Path(flag).read_text(encoding="utf-8").strip()
            Path(flag).unlink(missing_ok=True)       # a one-off hand-over from the web service
    return run_job(a.job, a.event, inputs, a.run_jobs)


if __name__ == "__main__":
    raise SystemExit(main())
