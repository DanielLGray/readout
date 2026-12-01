"""Backup scheduled runs skip when the data is already fresh."""
import json
from datetime import datetime, timezone

from pipeline.due import age_hours, is_due

NOW = datetime(2026, 11, 25, 6, 47, tzinfo=timezone.utc)


def _data(tmp_path, generated):
    p = tmp_path / "x.json"
    p.write_text(json.dumps({"generated": generated}))
    return str(p)


def test_hours_rule(tmp_path):
    fresh = _data(tmp_path, "2026-11-25T04:20:00Z")
    assert round(age_hours(fresh, NOW), 2) == 2.45
    assert not is_due(fresh, "5", "schedule", NOW)
    assert is_due(_data(tmp_path, "2026-11-24T22:00:00Z"), "5", "schedule", NOW)
    assert is_due(fresh, "5", "workflow_dispatch", NOW)                 # a run by hand always works
    assert is_due(str(tmp_path / "missing.json"), "5", "schedule", NOW)


def test_daily_rule(tmp_path):
    assert not is_due(_data(tmp_path, "2026-11-25T04:20:00Z"), "daily", "schedule", NOW)     # done today
    assert not is_due(_data(tmp_path, "2026-11-25T00:47:00Z"), "daily", "schedule", NOW)     # a manual run after midnight
    assert is_due(_data(tmp_path, "2026-11-24T23:30:00Z"), "daily", "schedule", NOW)         # late yesterday: still due


def test_heavy_jobs_wait_for_off_peak(tmp_path, monkeypatch, capsys):
    from datetime import datetime, timezone
    from pipeline import due
    assert due.off_peak(datetime(2026, 11, 24, 3, 0, tzinfo=timezone.utc))          # Mon 10 PM Eastern
    assert not due.off_peak(datetime(2026, 11, 24, 16, 17, tzinfo=timezone.utc))     # Tue 11:17 AM Eastern: the late run
    assert due.off_peak(datetime(2026, 11, 28, 16, 0, tzinfo=timezone.utc))         # a Saturday
    out = tmp_path / "out.txt"
    monkeypatch.setenv("GITHUB_OUTPUT", str(out))
    monkeypatch.setattr(due, "off_peak", lambda now=None: False)
    for event, want in (("schedule", "run=false"), ("workflow_dispatch", "run=true")):
        monkeypatch.setenv("GITHUB_EVENT_NAME", event)
        out.write_text("")
        due.main(["due", str(tmp_path / "missing.json"), "120", "offpeak"])
        assert out.read_text().strip() == want
    monkeypatch.setenv("GITHUB_EVENT_NAME", "schedule")
    out.write_text("")
    due.main(["due", str(tmp_path / "missing.json"), "120"])                          # jobs without offpeak run any time
    assert out.read_text().strip() == "run=true"


def test_daily_from_the_time_the_job_is_meant_for(tmp_path):
    feed = lambda g: _data(tmp_path, g)
    at = lambda s: datetime.fromisoformat(s.replace("Z", "+00:00"))
    # the papers (04:00 UTC): yesterday's run, started 22 hours late, landed at 02:34 UTC; today's must still run
    # (once that copy is 12 hours old: not at 13:29, at the 19:47 backup)
    assert not is_due(feed("2026-11-29T02:34:00Z"), "daily@4", "schedule", at("2026-11-29T13:29:00Z"))
    assert is_due(feed("2026-11-29T02:34:00Z"), "daily@4", "schedule", at("2026-11-29T19:47:00Z"))
    assert not is_due(feed("2026-11-29T13:29:00Z"), "daily@4", "schedule", at("2026-11-29T18:16:00Z"))    # done for this day
    assert not is_due(feed("2026-11-29T13:29:00Z"), "daily@4", "schedule", at("2026-11-30T03:59:00Z"))    # not yet tomorrow's time
    assert is_due(feed("2026-11-29T13:29:00Z"), "daily@4", "schedule", at("2026-11-30T04:01:00Z"))
    assert is_due(str(tmp_path / "missing.json"), "daily@4", "schedule", at("2026-11-30T04:01:00Z"))


def test_daily_doesnt_redo_a_late_run_an_hour_later(tmp_path):
    at = lambda s: datetime.fromisoformat(s.replace("Z", "+00:00"))
    # Watch (13:00 UTC): yesterday's backup landed at 12:30 today; today's 13:41 run would redo it an hour later
    d = _data(tmp_path, "2026-12-01T12:30:00Z")
    assert not is_due(d, "daily@13", "schedule", at("2026-12-01T13:41:00Z"))
    assert not is_due(d, "daily@13", "schedule", at("2026-12-01T23:41:00Z"))       # 11 hours: still counts
    assert is_due(d, "daily@13", "schedule", at("2026-12-02T05:11:00Z"))           # the next backup does the day's
    assert is_due(d, "daily@13", "workflow_dispatch", at("2026-12-01T13:41:00Z"))  # by hand: always


def test_weekday_and_weekend_hours(tmp_path):
    d = _data(tmp_path, "2026-11-24T04:00:00Z")                                     # a Tuesday
    sat = datetime(2026, 11, 28, 20, 0, tzinfo=timezone.utc)                       # 112 hours later, a Saturday
    mon = datetime(2026, 11, 30, 0, 0, tzinfo=timezone.utc)                        # 140 hours later: Sunday evening Eastern
    tue = datetime(2026, 12, 1, 0, 0, tzinfo=timezone.utc)                         # 164 hours later: Monday evening Eastern
    assert not is_due(d, "120/160", "schedule", sat) and not is_due(d, "120/160", "schedule", mon)
    assert is_due(d, "120/160", "schedule", tue)
