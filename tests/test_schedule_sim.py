"""Months of GitHub's scheduler at its recent worst (runs 3 to 14 hours late, about a third dropped), against
the real crons in .github/workflows and pipeline/due.py: no daily job does the same work twice within 12 hours,
the papers and the other daily jobs are rarely more than three days old, and no heavy PubMed job runs in NCBI's
peak hours."""
import random
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from pipeline import due

WF = Path(__file__).resolve().parent.parent / ".github" / "workflows"


def crons(name):
    lines = re.findall(r'cron:\s*"([^"]+)"', (WF / f"{name}.yml").read_text())
    rule = re.search(r"pipeline\.due docs/data/\w+\.json (\S+)( offpeak)?", (WF / f"{name}.yml").read_text())
    return lines, rule.group(1), bool(rule.group(2))


def field(spec, lo, hi):
    out = set()
    for part in spec.split(","):
        rng, _, step = part.partition("/")
        a, b = (lo, hi) if rng == "*" else (int(rng.split("-")[0]), int(rng.split("-")[-1]))
        out.update(range(a, b + 1, int(step or 1)))
    return out


def fires(lines, start, end):
    parsed = [(field(m, 0, 59), field(h, 0, 23), field(dom, 1, 31), field(dow, 0, 6), dom, dow) for m, h, dom, _, dow in (l.split() for l in lines)]
    t = start
    while t < end:
        for mins, hours, doms, dows, dom, dow in parsed:
            if t.hour in hours and (dom == "*" or t.day in doms) and (dow == "*" or (t.weekday() + 1) % 7 in dows):
                for m in sorted(mins):
                    yield t.replace(minute=m)
        t += timedelta(hours=1)


def simulate(name, seed, days=120, minutes=10):
    lines, rule, heavy = crons(name)
    rng = random.Random(seed)
    start = datetime(2026, 12, 1, tzinfo=timezone.utc)
    gen = start - timedelta(hours=2)
    ran, worst, busy, peak = [], 0.0, start, 0
    for f in sorted(fires(lines, start, start + timedelta(days=days))):
        if rng.random() < 0.3:
            continue                                            # dropped
        r = rng.random()
        s = max(busy, f + (timedelta(minutes=rng.uniform(0, 40)) if r < 0.35 else timedelta(hours=rng.uniform(1, 3)) if r < 0.55 else timedelta(hours=rng.uniform(3, 14))))
        worst = max(worst, (s - gen).total_seconds() / 3600)
        due.age_hours = lambda path, now=None: (now - gen).total_seconds() / 3600
        due.generated_day = lambda path: gen.date().isoformat()
        if due.is_due("x", rule, "schedule", s) and not (heavy and not due.off_peak(s)):
            peak += heavy and not due.off_peak(s)
            busy = s + timedelta(minutes=minutes)
            gen = busy
            ran.append(s)
    gaps = [(b - a).total_seconds() / 3600 for a, b in zip(ran, ran[1:])]
    return min(gaps or [99]), worst, peak


@pytest.fixture(autouse=True)
def _restore_due():
    keep = (due.age_hours, due.generated_day)
    yield
    due.age_hours, due.generated_day = keep


@pytest.mark.parametrize("name", ["feed", "watch", "radar", "horizon"])
def test_daily_jobs_never_redo_the_work_and_stay_fresh(name):
    results = [simulate(name, seed) for seed in range(12)]
    assert min(r[0] for r in results) >= 12, "two full runs within 12 hours"
    assert sorted(r[1] for r in results)[len(results) // 2] < 72, "the data often more than three days old"


@pytest.mark.parametrize("name", ["explore", "important", "library"])
def test_heavy_jobs_only_off_peak(name):
    assert all(simulate(name, seed, days=90, minutes=60)[2] == 0 for seed in range(6))
