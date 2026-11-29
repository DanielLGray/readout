from datetime import datetime, timedelta, timezone

from pipeline import build_roads, roads
from pipeline.common import read_json
from pipeline.http import Http


def _cc(route, status, desc, place="Truckee", d="West", pm="20.1", service="true"):
    return {"cc": {"index": f"3-NEV-{route}-{pm}", "location": {"district": "3", "locationName": f"near {place}", "nearbyPlace": place,
                                                              "direction": d, "route": route, "postmile": pm},
                   "inService": service, "statusData": {"statusTimestamp": {"statusDate": "2026-11-27", "statusTime": "14:05:00"},
                                                       "status": status, "statusDescription": desc}}}


FEED = {"data": [
    _cc("I-80", "R-2", "Chains are required on all vehicles except four wheel drive vehicles with snow tires on all four wheels.", pm="25.7"),
    _cc("I-80", "R-0", "No chain controls are in effect at this time.", place="Colfax", pm="3.0"),
    _cc("US-50", "R-1", "Chains are required on all vehicles except passenger vehicles and light-duty trucks with snow tires.", place="Echo Summit", d="East"),
    _cc("SR-49", "R-2", "Chains required", place="Sierra City"),                  # not a road we watch
    _cc("I-80", "R-3", "Chains required on all vehicles", place="Kingvale", service="false"),     # out of service
    {"cc": None}, "junk",
]}


def test_parse_keeps_active_controls_on_our_routes():
    got = roads.parse_controls(FEED)
    assert [(c["r"], c["s"], c["near"], c["dir"]) for c in got] == [("I-80", "R-2", "Truckee", "West"), ("US-50", "R-1", "Echo Summit", "East")]
    assert got[0]["t"] == "2026-11-27T14:05:00" and got[0]["pm"] == 25.7 and got[0]["d"].startswith("Chains are required")
    assert roads.parse_controls({"data": "x"}) == [] and roads.parse_controls(None) == []


def test_snapshot_writes_on_change_or_every_few_hours():
    now = datetime(2026, 11, 27, 22, tzinfo=timezone.utc)
    c = roads.parse_controls(FEED)
    first = roads.snapshot(c, None, now)
    assert first["checked"] == "2026-11-27T22:00:00Z" and first["controls"] == c
    assert roads.snapshot(c, first, now + timedelta(hours=2)) is None                  # same, and recent
    assert roads.snapshot(c, first, now + timedelta(hours=7))["checked"] == "2026-11-28T05:00:00Z"
    assert roads.snapshot(c[:1], first, now + timedelta(minutes=30)) is not None        # a change goes at once


def test_job_writes_the_file_and_keeps_it_when_caltrans_fails(tmp_path, monkeypatch):
    import json
    monkeypatch.setattr(build_roads, "DATA", tmp_path)
    http = Http(transport=lambda m, u, p: (200, json.dumps(FEED)), sleep=lambda s: None, retries=1)
    now = datetime(2026, 11, 27, 22, tzinfo=timezone.utc)
    assert build_roads.main(http, now) == 0
    saved = read_json(tmp_path / "roads.json")
    assert len(saved["controls"]) == 2 and saved["source"].startswith("Caltrans")
    bad = Http(transport=lambda m, u, p: (503, "busy"), sleep=lambda s: None, retries=1)
    assert build_roads.main(bad, now + timedelta(hours=8)) == 0
    assert read_json(tmp_path / "roads.json") == saved


# ── the Sierra snowpack (NRCS SNOTEL) ──────────────────────────────────────
STATIONS = [
    {"stationTriplet": "809:CA:SNTL", "name": "Tahoe City Cross", "huc": "160501010203", "elevation": 6750.0},
    {"stationTriplet": "652:NV:SNTL", "name": "Mt Rose Ski Area", "huc": "160501020101", "elevation": 8801},
    {"stationTriplet": "462:CA:SNTL", "name": "Ebbetts Pass", "huc": "160502010102", "elevation": 8765},
    {"stationTriplet": "1000:CA:SNTL", "name": "Somewhere Else", "huc": "180201250101", "elevation": 5000},
    {"stationTriplet": "2000:NV:SCAN", "name": "Not SNOTEL", "huc": "160501020101"},
]
DATA_ = [
    {"stationTriplet": "809:CA:SNTL", "data": [{"stationElement": {"elementCode": "WTEQ"}, "values": [
        {"date": "2026-11-27", "value": 1.0, "median": 1.5}, {"date": "2026-11-28", "value": 1.2, "median": 1.6}, {"date": "2026-11-29", "value": None}]}]},
    {"stationTriplet": "652:NV:SNTL", "data": [{"stationElement": {"elementCode": "WTEQ"}, "values": [
        {"date": "2026-11-28", "value": 3.0, "median": 2.4}]}]},
    {"stationTriplet": "462:CA:SNTL", "data": [{"stationElement": {"elementCode": "WTEQ"}, "values": [
        {"date": "2026-11-28", "value": -0.1, "median": 0.0}]}]},
]


def test_snowpack_stations_values_and_basins():
    from pipeline import snow
    st = snow.pick_stations(STATIONS)
    assert [(s["name"], s["basin"]) for s in st] == [("Tahoe City Cross", "Lake Tahoe"), ("Mt Rose Ski Area", "Truckee"), ("Ebbetts Pass", "Carson")]
    vals = snow.latest(DATA_)
    assert vals["809:CA:SNTL"] == ("2026-11-28", 1.2, 1.6) and vals["462:CA:SNTL"][1] == 0.0   # newest real reading; no negative water
    now = datetime(2026, 11, 29, 14, tzinfo=timezone.utc)
    s = snow.summarize(st, vals, now)
    b = {x["name"]: x for x in s["basins"]}
    assert s["asof"] == "2026-11-28" and b["Lake Tahoe"]["pct"] == 75 and b["Truckee"]["pct"] == 125
    assert b["Carson"]["pct"] is None and b["Carson"]["n"] == 1             # a zero median: no percentage
    assert "beginDate=2026-11-25" in snow.data_url(["809:CA:SNTL"], now) and "centralTendencyType=MEDIAN" in snow.data_url([], now)
    assert snow.pick_stations({"error": "x"}) == [] and snow.latest(None) == {}


def test_snowpack_every_six_hours_and_kept_on_failure(tmp_path, monkeypatch):
    import json
    from pipeline import snow
    monkeypatch.setattr(build_roads, "DATA", tmp_path)
    def transport(m, u, p):
        if "/stations?" in u:
            return 200, json.dumps(STATIONS)
        if "/data?" in u:
            return 200, json.dumps(DATA_)
        return 200, json.dumps(FEED)
    now = datetime(2026, 11, 29, 14, tzinfo=timezone.utc)
    build_roads.main(Http(transport=transport, sleep=lambda s: None, retries=1), now)
    first = read_json(tmp_path / "snow.json")
    assert first["asof"] == "2026-11-28" and len(first["basins"]) == 3 and first["source"].startswith("USDA NRCS")
    assert snow.update(None, first, now + timedelta(hours=2)) is None                           # not due: nothing asked
    bad = Http(transport=lambda m, u, p: (503, "busy") if "awdb" in u else (200, json.dumps(FEED)), sleep=lambda s: None, retries=1)
    build_roads.main(bad, now + timedelta(hours=7))
    assert read_json(tmp_path / "snow.json") == first                                           # NRCS down: the last file stays
