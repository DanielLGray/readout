"""The Sierra snowpack near Reno from NRCS SNOTEL (USDA Natural Resources Conservation Service, public
domain): snow water equivalent at each station in the Lake Tahoe, Truckee and Carson basins against its
1991-2020 median for the date, and each basin's figure the way the NRCS adds it up (the sum of its
stations' water over the sum of their medians). Read by the roads job a few times a day, October to May.

The Air and Water Database REST API (wcc.sc.egov.usda.gov/awdbRestApi): the station list once, with
each station's watershed (HUC), then the last few days of daily values with the median for each."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Optional

AWDB = "https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1"
# basins by watershed code (HUC): Lake Tahoe, the Truckee below it, and the Carson
BASINS = [("Lake Tahoe", ("16050101",)), ("Truckee", ("16050102",)), ("Carson", ("160502",))]
STATES = ("CA", "NV")
EVERY_HOURS = 6                                    # NRCS posts daily; a few looks a day is plenty


def stations_url() -> str:
    trip = ",".join(f"*:{s}:SNTL" for s in STATES)
    return f"{AWDB}/stations?stationTriplets={trip}&elements=WTEQ&activeOnly=true&returnStationElements=false"


def pick_stations(data) -> list[dict]:
    """The SNOTEL stations in the basins above: [{trip, name, basin, elev}]."""
    out = []
    for s in data if isinstance(data, list) else []:
        if not isinstance(s, dict):
            continue
        trip, huc = str(s.get("stationTriplet") or ""), str(s.get("huc") or "")
        if not trip.endswith(":SNTL") or not huc.isdigit():
            continue
        basin = next((name for name, pre in BASINS if any(huc.startswith(p) for p in pre)), None)
        if not basin:
            continue
        try:
            elev = int(round(float(s.get("elevation"))))
        except (TypeError, ValueError):
            elev = None
        out.append({"trip": trip, "name": str(s.get("name") or trip)[:60], "basin": basin, "elev": elev})
    return out


def data_url(trips: list[str], now: datetime) -> str:
    begin, end = (now - timedelta(days=4)).date().isoformat(), now.date().isoformat()
    return (f"{AWDB}/data?stationTriplets={','.join(trips)}&elements=WTEQ&duration=DAILY"
            f"&beginDate={begin}&endDate={end}&centralTendencyType=MEDIAN&returnFlags=false")


def _num(v) -> Optional[float]:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if f == f and -1 < f < 1000 else None


def latest(data) -> dict:
    """trip → (date, water in inches, median in inches or None): each station's newest reading."""
    out = {}
    for st in data if isinstance(data, list) else []:
        if not isinstance(st, dict):
            continue
        trip = str(st.get("stationTriplet") or "")
        for series in st.get("data") or []:
            el = (series.get("stationElement") or {}) if isinstance(series, dict) else {}
            if el and str(el.get("elementCode") or "WTEQ") != "WTEQ":
                continue
            for v in reversed(series.get("values") or []):
                val = _num(v.get("value")) if isinstance(v, dict) else None
                if val is None:
                    continue
                med = _num(v.get("median", v.get("centralTendency")))
                out[trip] = (str(v.get("date") or "")[:10], max(val, 0.0), med)
                break
    return out


def summarize(stations: list[dict], values: dict, now: datetime) -> Optional[dict]:
    """→ {asof, basins: [{name, pct, swe, median, n, sites}]}; None when nothing was read."""
    basins, dates = [], []
    for name, _ in BASINS:
        sites = []
        for s in stations:
            got = values.get(s["trip"])
            if s["basin"] != name or not got or not got[0]:
                continue
            day, swe, med = got
            dates.append(day)
            sites.append({"name": s["name"], "swe": round(swe, 1), "median": round(med, 1) if med is not None else None,
                          **({"elev": s["elev"]} if s["elev"] else {})})
        if not sites:
            continue
        both = [x for x in sites if x["median"] is not None]
        tot, med = sum(x["swe"] for x in both), sum(x["median"] for x in both)
        sites.sort(key=lambda x: -(x.get("elev") or 0))
        basins.append({"name": name, "pct": round(100 * tot / med) if med > 0.05 else None,
                       "swe": round(tot / len(both), 1) if both else round(sum(x["swe"] for x in sites) / len(sites), 1),
                       "median": round(med / len(both), 1) if both else None, "n": len(sites), "sites": sites})
    if not basins:
        return None
    return {"checked": now.strftime("%Y-%m-%dT%H:%M:%SZ"), "asof": max(dates), "basins": basins,
            "source": "USDA NRCS SNOTEL (public domain)"}


def due(old, now: datetime) -> bool:
    try:
        at = datetime.fromisoformat(str((old or {}).get("checked", "")).replace("Z", "+00:00"))
    except ValueError:
        return True
    return now - at >= timedelta(hours=EVERY_HOURS) - timedelta(minutes=10)


def update(http, old, now: Optional[datetime] = None) -> Optional[dict]:
    """The new snow file, or None to keep the old one (not due, or NRCS didn't answer)."""
    now = now or datetime.now(timezone.utc)
    if not due(old, now):
        return None
    stations = pick_stations(http.get_json(stations_url(), {}))
    if not stations:
        raise ValueError("no SNOTEL stations in the Tahoe, Truckee and Carson basins")
    return summarize(stations, latest(http.get_json(data_url([s["trip"] for s in stations], now), {})), now)
