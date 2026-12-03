#!/usr/bin/env python3
"""systemd units for Readout at home.

    python3 units.py <app dir> <units dir> [--base /var/lib/readout] [--etc /etc/readout] [--lib /usr/local/lib/readout]
                     [--user readout] [--port 8780] [--timers-only]

Writes readout-web.service (the app and its API), readout-job@.service (a scheduled run: it checks
whether it's due, as the workflow does), readout-now@.service (a run you start: always runs),
readout-update.service/.timer (Readout's latest code, hourly), and readout-<job>.timer for each job
with a schedule: its workflow's cron lines, in UTC, as GitHub runs them. Prints "+name" for each timer
it wrote and "-name" for one it removed (a job that no longer has a schedule).

Installed by home/install.sh as /usr/local/lib/readout/units.py and run as root, by the installer and
by update.sh, so it reads the workflows as plain text and checks every cron field before using it.
Standard library only.
"""
from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

JOBS = ("news", "feed", "explore", "important", "library", "horizon", "radar", "watch", "roads")   # the jobs with a schedule
DOW = ("Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat")
TOKEN = re.compile(r"^(\*|\d{1,2}(?:-\d{1,2})?)(?:/(\d{1,2}))?$")


def field(spec: str, lo: int, hi: int) -> list[int] | None:
    """One cron field as the values it covers; None for every value ("*")."""
    if spec == "*":
        return None
    out: set[int] = set()
    for part in spec.split(","):
        m = TOKEN.match(part)
        if not m:
            raise ValueError(f"cron field {spec!r}: {part!r} isn't a number, range or step")
        rng, step = m[1], int(m[2] or 1)
        a, b = (lo, hi) if rng == "*" else (int(rng.split("-")[0]), int(rng.split("-")[-1]))
        if not (lo <= a <= b <= hi) or step < 1:
            raise ValueError(f"cron field {spec!r}: outside {lo}-{hi}")
        out.update(range(a, b + 1, step))
    vals = sorted(out)
    return None if vals == list(range(lo, hi + 1)) else vals


def on_calendar(cron: str) -> str:
    """A cron line (minute hour day month weekday, UTC) as a systemd OnCalendar= value."""
    parts = cron.split()
    if len(parts) != 5:
        raise ValueError(f"cron {cron!r}: needs five fields")
    m, h, dom, mon, dow = parts
    mins, hours = field(m, 0, 59), field(h, 0, 23)
    doms, mons, dows = field(dom, 1, 31), field(mon, 1, 12), field(dow, 0, 6)
    if doms is not None and dows is not None:
        raise ValueError(f"cron {cron!r}: both a day of the month and a weekday (cron means either; systemd, both)")
    j = lambda v: ",".join(map(str, v)) if v is not None else "*"
    days = ",".join(DOW[i] for i in dows) + " " if dows is not None else ""
    return f"{days}*-{j(mons)}-{j(doms)} {j(hours)}:{j(mins)}:00 UTC"


def crons(workflow: Path) -> list[str]:
    return re.findall(r'^\s*-\s*cron:\s*"([^"\n]+)"', workflow.read_text(encoding="utf-8"), re.M)


HARDEN = """NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
ReadWritePaths={base}
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectKernelLogs=yes
ProtectControlGroups=yes
ProtectClock=yes
ProtectHostname=yes
ProtectProc=invisible
RestrictNamespaces=yes
RestrictRealtime=yes
RestrictSUIDSGID=yes
LockPersonality=yes
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
SystemCallArchitectures=native
SystemCallFilter=@system-service
CapabilityBoundingSet=
UMask=0027"""

ENV = "Environment=HOME={base} READOUT_STATE={base}/state READOUT_KEYS={etc}/keys.env READOUT_PUSH_SETUP={base}/push-setup READOUT_PORT={port}"


def base_units(o) -> dict[str, str]:
    harden = HARDEN.format(base=o.base)
    env = ENV.format(base=o.base, etc=o.etc, port=o.port)
    job = lambda event, what: f"""[Unit]
Description=Readout: {what} %i
After=network-online.target time-sync.target
Wants=network-online.target

[Service]
Type=oneshot
User={o.user}
Group={o.user}
WorkingDirectory={o.base}/app
{env}
ExecStart={o.base}/venv/bin/python -m home.run %i --event {event}
TimeoutStartSec=3h
Nice=10
IOSchedulingClass=idle
{harden}
"""
    return {
        "readout-web.service": f"""[Unit]
Description=Readout: the app and its API, for Tailscale Serve (127.0.0.1:{o.port} only)
After=network.target

[Service]
User={o.user}
Group={o.user}
WorkingDirectory={o.base}/app
{env}
ExecStart={o.base}/venv/bin/python -m home.serve
Restart=on-failure
RestartSec=5
# a job you started from the phone keeps going when this restarts (an update)
KillMode=process
{harden}

[Install]
WantedBy=multi-user.target
""",
        "readout-job@.service": job("schedule", "scheduled run of"),
        "readout-now@.service": job("manual", "run of"),
        "readout-update.service": f"""[Unit]
Description=Readout: bring in its latest code from GitHub
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart={o.lib}/update.sh
""",
        "readout-update.timer": """[Unit]
Description=Readout: check for its latest code, hourly

[Timer]
OnCalendar=hourly
RandomizedDelaySec=15min
Persistent=true

[Install]
WantedBy=timers.target
""",
    }


def timer(job: str, cals: list[str]) -> str:
    lines = "\n".join(f"OnCalendar={c}" for c in cals)
    return f"""[Unit]
Description=Readout: {job} on its schedule (as its GitHub workflow, in UTC)

[Timer]
{lines}
Persistent=true
AccuracySec=1min
Unit=readout-job@{job}.service

[Install]
WantedBy=timers.target
"""


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("app", type=Path)
    ap.add_argument("units", type=Path)
    ap.add_argument("--base", default="/var/lib/readout")
    ap.add_argument("--etc", default="/etc/readout")
    ap.add_argument("--lib", default="/usr/local/lib/readout")
    ap.add_argument("--user", default="readout")
    ap.add_argument("--port", type=int, default=8780)
    ap.add_argument("--timers-only", action="store_true")
    o = ap.parse_args(argv)
    for v in (o.base, o.etc, o.lib):
        if not re.fullmatch(r"/[A-Za-z0-9._/-]+", v):
            ap.error(f"{v}: a plain absolute path, please")
    if not re.fullmatch(r"[a-z_][a-z0-9_-]{0,31}", o.user):
        ap.error("--user: a plain user name, please")
    o.units.mkdir(parents=True, exist_ok=True)
    if not o.timers_only:
        for name, text in base_units(o).items():
            (o.units / name).write_text(text, encoding="utf-8")
    want = {}
    for job in JOBS:
        wf = o.app / ".github" / "workflows" / f"{job}.yml"
        cals = [on_calendar(c) for c in crons(wf)] if wf.exists() else []
        if cals:
            want[f"readout-{job}.timer"] = timer(job, cals)
    for name, text in want.items():
        (o.units / name).write_text(text, encoding="utf-8")
        print(f"+{name}")
    for old in o.units.glob("readout-*.timer"):
        if old.name not in want and old.name != "readout-update.timer":
            old.unlink()
            print(f"-{old.name}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
