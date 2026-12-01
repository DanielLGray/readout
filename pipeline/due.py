"""Should this scheduled run do its work?

GitHub sometimes delays scheduled runs or drops them when it's busy, so each update job has backup
times. A scheduled run whose data is already fresh skips the work; a run started by hand always
does it.

    python3 -m pipeline.due docs/data/news.json 5       # due when 5+ hours old; writes run=true|false to $GITHUB_OUTPUT
    python3 -m pipeline.due docs/data/feed.json daily@4 # due once a day: when the last run was before the latest 04:00 UTC
    python3 -m pipeline.due docs/data/explore.json 120/160 offpeak   # 120 hours on weekdays, 160 at weekends (Eastern),
                                                        # and a scheduled run only in NCBI's off-peak hours

GitHub has been starting scheduled runs 3 to 14 hours late, or not at all (since late August 2026), so
"daily" counts from the time the job is meant for, not from UTC midnight: a late run that lands just
after midnight no longer counts as the next day's, which then skipped (the papers once went 37 hours).
It also needs the data to be 12 hours old: a late run that lands just before that time still counts
for the day, so the day's own run doesn't redo the work an hour later (a simulation of months of
late and dropped runs, against these crons, found four to six such repeats per job in six months,
and none with this rule, with no data any older at worst).

GitHub can start a scheduled run hours late. The heavy PubMed jobs (trends, most important papers,
foundations) pass `offpeak`: a scheduled run that starts on a weekday between 5 AM and 9 PM Eastern
skips, as NCBI asks of large jobs, and a backup time inside the window does the work.
"""
from __future__ import annotations

import json
import os
import sys
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

ET = ZoneInfo("America/New_York")
DAILY_MIN_HOURS = 12


def off_peak(now: datetime | None = None) -> bool:
    """NCBI's off-peak hours for large E-utilities jobs: weekends, and 9 PM to 5 AM Eastern on weekdays."""
    t = (now or datetime.now(timezone.utc)).astimezone(ET)
    return t.weekday() >= 5 or t.hour >= 21 or t.hour < 5


def age_hours(path: str, now: datetime | None = None) -> float:
    """Hours since the data file was generated; infinite when it's missing or unreadable."""
    try:
        with open(path, encoding="utf-8") as f:
            g = json.load(f).get("generated", "")
        when = datetime.fromisoformat(str(g).replace("Z", "+00:00"))
    except (OSError, ValueError, AttributeError):
        return float("inf")
    if when.tzinfo is None:
        when = when.replace(tzinfo=timezone.utc)
    return ((now or datetime.now(timezone.utc)) - when).total_seconds() / 3600


def generated_day(path: str) -> str:
    try:
        with open(path, encoding="utf-8") as f:
            return str(json.load(f).get("generated", ""))[:10]
    except (OSError, ValueError, AttributeError):
        return ""


def is_due(path: str, max_hours, event: str, now: datetime | None = None) -> bool:
    if event != "schedule":
        return True
    now = now or datetime.now(timezone.utc)
    rule = str(max_hours)
    if rule == "daily":                          # not yet today (UTC): a run late last night doesn't skip today's
        return generated_day(path) != now.date().isoformat()
    if rule.startswith("daily@"):                # not since the latest HH:00 UTC, the time the job is meant for,
        anchor = now.replace(hour=int(rule[6:]) % 24, minute=0, second=0, microsecond=0)   # nor in the last 12 hours
        if anchor > now:
            anchor -= timedelta(days=1)
        age = age_hours(path, now)
        return age >= (now - anchor).total_seconds() / 3600 and age >= DAILY_MIN_HOURS
    if "/" in rule:                              # weekday hours / weekend hours (Eastern, like the off-peak rule)
        weekday, weekend = rule.split("/", 1)
        rule = weekend if now.astimezone(ET).weekday() >= 5 else weekday
    return age_hours(path, now) >= float(rule)


def main(argv: list[str]) -> int:
    path, max_hours = argv[1], argv[2]
    event = os.environ.get("GITHUB_EVENT_NAME", "")
    due = is_due(path, max_hours, event)
    age = age_hours(path)
    peak = due and event == "schedule" and "offpeak" in argv[3:] and not off_peak()
    print(f"{path}: {'missing' if age == float('inf') else f'{age:.1f} hours old'}; "
          + ("GitHub started this scheduled run in NCBI's peak hours (weekdays 5 AM to 9 PM Eastern), so it skips; a backup time does the work"
             if peak else "updating" if due else "already updated, so this backup run skips"))
    due = due and not peak
    out = os.environ.get("GITHUB_OUTPUT")
    if out:
        with open(out, "a", encoding="utf-8") as f:
            f.write(f"run={'true' if due else 'false'}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
