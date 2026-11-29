"""Roads job: Sierra chain controls from Caltrans → docs/data/roads.json (pipeline/roads.py), and the
Sierra snowpack from NRCS SNOTEL → docs/data/snow.json (pipeline/snow.py).

Runs every half hour from October to May. The roads file changes only when a chain control does (and
every few hours anyway, to show the job is alive); the snow file every six hours, so quiet days add
few commits.

    python -m pipeline.build_roads
"""
from __future__ import annotations

from datetime import datetime, timezone

from . import roads, snow
from .common import DATA, read_json, write_json
from .http import default_http, log


def main(http=None, now=None) -> int:
    http = http or default_http()
    now = now or datetime.now(timezone.utc)
    snow_main(http, now)
    path = DATA / "roads.json"
    old = read_json(path, None)
    try:
        controls = roads.parse_controls(http.get_json(roads.CC_D3, {}))
    except Exception as exc:                      # keep the last file; the app shows how old it is
        log(f"Caltrans chain controls: FAILED ({type(exc).__name__}: {exc})"[:300])
        return 0
    log(f"Caltrans chain controls: {len(controls)} signs with controls on {', '.join(roads.ROUTES)}")
    snap = roads.snapshot(controls, old if isinstance(old, dict) else None, now)
    if snap is None:
        log("  unchanged, and checked recently: nothing to write")
        return 0
    write_json(path, snap)
    return 0


def snow_main(http, now) -> None:
    """The snowpack, every six hours; a failure keeps the last file (the app hides it after three days)."""
    path = DATA / "snow.json"
    try:
        new = snow.update(http, read_json(path, None), now)
    except Exception as exc:
        log(f"NRCS SNOTEL snowpack: FAILED ({type(exc).__name__}: {exc})"[:300])
        return
    if new is None:
        log("NRCS SNOTEL snowpack: not due, or nothing read")
        return
    log("NRCS SNOTEL snowpack: " + ", ".join(f"{b['name']} {b['pct']}% of median ({b['n']} stations)" for b in new["basins"]))
    write_json(path, new)


if __name__ == "__main__":
    raise SystemExit(main())
