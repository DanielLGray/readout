"""What Readout has done on this computer: each job's latest run and how old its data is.

    python -m home.status            (the `readout status` command)
"""
from __future__ import annotations

import json
from datetime import datetime, timezone

from .jobs import JOBS
from .run import APP, is_running, read_state


def ago(iso: str | None) -> str:
    if not iso:
        return "never"
    try:
        s = (datetime.now(timezone.utc) - datetime.fromisoformat(iso.replace("Z", "+00:00"))).total_seconds()
    except ValueError:
        return iso
    return "just now" if s < 90 else f"{s / 60:.0f} min ago" if s < 5400 else f"{s / 3600:.0f} h ago" if s < 172800 else f"{s / 86400:.0f} days ago"


def main() -> int:
    print(f"{'Job':10} {'Data from':14} {'Last run':16} Result")
    for job, J in JOBS.items():
        gen = None
        if J.due:
            try:
                gen = json.loads((APP / J.due[0]).read_text(encoding="utf-8")).get("generated")
            except (OSError, ValueError):
                pass
        st = read_state(job) or {}
        if is_running(job):
            result = "running now"
        elif st:
            result = {"success": "worked", "failure": "FAILED", "skipped": "skipped"}.get(st.get("conclusion"), st.get("status", ""))
            if st.get("note"):
                result += f" ({st['note']})"
        else:
            result = "hasn't run here yet"
        print(f"{job:10} {ago(gen) if J.due else '':14} {ago(st.get('finished') or st.get('started')):16} {result}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
