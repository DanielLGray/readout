"""News job: pull radiology industry & business headlines → docs/data/news.json

    python -m pipeline.build_news
"""
from __future__ import annotations

import hashlib
import json
import os
import re
from collections import Counter
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo
from typing import Optional
from urllib.parse import urljoin, urlparse

from . import alerts, news
from .abstracts import compile_systems, tag_systems
from .common import CACHE, DATA, load_yaml, now_iso, read_json, write_json
from .http import Http, HttpError, log


def news_http() -> Http:
    # outlets are separate hosts; be polite but don't spend minutes retrying a blocked feed
    return Http(intervals={}, retries=2)


STALE_DAYS = 30
DEAL_KINDS = ("industry", "business")     # where "deal" means an acquisition, not a sale: no shopping filter
MEETING_BEFORE, MEETING_AFTER = 45, 14      # days around a meeting when stories that mention it are tagged


def load_meetings(now: datetime) -> list[dict]:
    """Meetings from config/meetings.yaml that haven't long ended, each with its compiled pattern."""
    try:
        cfg = load_yaml("meetings.yaml") or {}
    except FileNotFoundError:
        return []
    out = []
    for m in cfg.get("meetings") or []:
        try:
            start, end = date.fromisoformat(str(m["start"])), date.fromisoformat(str(m["end"]))
            pat = re.compile(m["match"]) if m.get("match") else None
        except (KeyError, ValueError, re.error) as exc:
            log(f"  meeting {m.get('id')!r} skipped: {exc}")
            continue
        if end < now.date() - timedelta(days=MEETING_AFTER) or start > now.date() + timedelta(days=400):
            continue
        out.append({"id": str(m["id"]), "name": m.get("name", m["id"]), "full": m.get("full", ""), "start": start.isoformat(),
                    "end": end.isoformat(), "place": m.get("place", ""), "url": m.get("url", ""),
                    "off": bool(m.get("muted")), "_re": pat,
                    "journals": [str(j)[:80] for j in (m.get("journals") or []) if isinstance(j, str)][:12]})
    return sorted(out, key=lambda m: m["start"])


def tag_meetings(it: dict, meetings: list[dict]) -> None:
    it.pop("meetings", None)
    text = f"{it['title']} {it.get('summary', '')}"
    day = it["date"][:10]
    for m in meetings:
        lo = (date.fromisoformat(m["start"]) - timedelta(days=MEETING_BEFORE)).isoformat()
        hi = (date.fromisoformat(m["end"]) + timedelta(days=MEETING_AFTER)).isoformat()
        if m["_re"] and lo <= day <= hi and m["_re"].search(text):
            it.setdefault("meetings", []).append(m["id"])


def drop_shared_images(items: list[dict]) -> None:
    """A picture on most of an outlet's stories is its logo or a podcast's show art, not the story's."""
    imgs = Counter(i["img"] for i in items if i.get("img"))
    if not imgs or len(items) < 3:
        return
    common, n = imgs.most_common(1)[0]
    if n >= 3 and n > len(items) / 3:
        for i in items:
            if i.get("img") == common:
                del i["img"]


def feed_hint_minutes(text: str, meta: dict) -> float:
    """How often the feed says it changes, in minutes: RSS <ttl>, the syndication module's
    updatePeriod / updateFrequency, and HTTP Cache-Control max-age. The longest wins (0 when none)."""
    head = (text or "")[:30000]
    mins = []
    m = re.search(r"<ttl>\s*(\d{1,6})\s*</ttl>", head, re.I)
    if m:
        mins.append(float(m.group(1)))
    p = re.search(r"<sy:updatePeriod>\s*(hourly|daily|weekly|monthly|yearly)\s*<", head, re.I)
    if p:
        f = re.search(r"<sy:updateFrequency>\s*(\d{1,4})\s*<", head, re.I)
        per = {"hourly": 60, "daily": 1440, "weekly": 10080, "monthly": 43200, "yearly": 525600}[p.group(1).lower()]
        mins.append(per / max(1, int(f.group(1)) if f else 1))
    cc = re.search(r"max-age=(\d+)", str(meta.get("cache-control", "")))
    if cc:
        mins.append(int(cc.group(1)) / 60)
    return max(mins) if mins else 0.0


def fetch_source(http: Http, src: dict, now: datetime, dated: Optional[dict] = None,
                 prev: Optional[dict] = None) -> "tuple[list[dict], dict]":
    """Try the outlet's addresses in order; the first that returns stories wins
    (or, with merge: true, every address that works is used).
    dated: link → date for style: listing (a newsroom page without a feed), kept between runs so each
    story's own page is read once.
    prev: the outlet's status from the last run. Its feeds are asked conditionally with the ETag and
    Last-Modified they sent then (status "seen"); one that hasn't changed answers 304, sends nothing,
    and keeps last run's details (its stories stay in the file)."""
    dated = {} if dated is None else dated
    prev = prev if isinstance(prev, dict) else {}
    seen_before = prev.get("seen") if isinstance(prev.get("seen"), dict) else {}
    seen: dict = {}
    unchanged: list = []
    hints: list = []
    posted: list = []                              # every story's date in the feeds, before any filter: how busy the outlet is
    status = {"name": src["name"], "home": src.get("home", ""), "ok": False, "url": None, "count": 0,
              "newest": None, "tried": []}
    if src.get("credit_writers"):              # its license or terms ask that writers be credited: the app shows bylines
        status["credit"] = True
    if src.get("group"):                       # sister outlets: the app's one-card-per-story keeps a newsroom's series apart
        status["group"] = str(src["group"])
    if isinstance(src.get("prefer"), (int, float)) and src["prefer"]:
        status["prefer"] = src["prefer"]       # the app leans toward it (The New York Times), as if you'd picked More in Rate
    need = re.compile(src["require"], re.I) if src.get("require") else None
    skip = re.compile(src["skip"], re.I) if src.get("skip") else None     # e.g. a magazine's poetry section
    # skip_summary: by what the summary says (a newsletter's digest: one story's headline, "Plus, …" the rest)
    skip_sum = re.compile(src["skip_summary"], re.I) if src.get("skip_summary") else None
    # newsletters: name → pattern (address, headline, then the summary) for the outlet's newsletter editions;
    # each is marked, and kept only if no story of the week already has its news (news.newsletter_repeats)
    letters = [(str(k), re.compile(v, re.I)) for k, v in (src.get("newsletters") or {}).items() if isinstance(v, str) and v]
    found: dict[str, dict] = {}
    used = []
    feed_newest = ""                               # the feed's newest story, matching or not
    for url in src.get("urls", []):
        try:
            if src.get("style") == "listing" or not hasattr(http, "fetch_feed"):   # a newsroom page, read as it is
                text = http.request("GET", url, {}, expect_json=False)
            else:
                code, text, meta = http.fetch_feed(url, seen_before.get(url))
                if code == 304:                    # unchanged since last time: nothing sent, nothing new
                    status["ok"] = True
                    unchanged.append(url)
                    seen[url] = seen_before.get(url) or {}
                    if not src.get("merge"):
                        break
                    continue
                seen[url] = {k: str(meta[h]) for k, h in (("etag", "etag"), ("modified", "last-modified")) if meta.get(h)}
                hints.append(feed_hint_minutes(text, meta))
            if src.get("style") == "listing":
                items = news.parse_listing(text, url, src["name"], str(src.get("links") or "."), now, str(src.get("scan") or ""),
                                           int(src.get("recent_days", 45)))
            else:
                items = news.parse_feed(text, src["name"], now, verbatim=bool(src.get("verbatim")), style=str(src.get("style") or ""))
        except (HttpError, Exception) as exc:      # bad address, block, or unreadable feed: try the next
            status["tried"].append(f"{url} → {type(exc).__name__}: {str(exc)[:80]}")
            wait = getattr(exc, "retry_after", None)
            if wait:                               # it asked us to come back later: the job leaves it until then
                status["retry_until"] = news._utc(now + timedelta(seconds=min(float(wait), 7 * 86400)))
            continue
        answered = bool(items)                     # this address gave a feed with stories in it
        if items:
            status["ok"] = True                    # the feed works, even if nothing passes the filter today
            feed_newest = max([feed_newest] + [i["date"] for i in items if isinstance(i.get("date"), str)])
            posted += [i["date"] for i in items if isinstance(i.get("date"), str)]
        host = (urlparse(url).hostname or "").removeprefix("www.")
        safe = []
        sites = news.link_sites(src)
        for i in items:                            # web links only ("javascript:" never reaches the app)
            i["link"] = urljoin(url, i["link"])
            if urlparse(i["link"]).scheme not in ("http", "https"):
                continue
            # and only to the outlet's own site (or partners it names): a hacked feed can't
            # slip in a link to somewhere else
            if news.site_of(i["link"]) not in sites:
                status["offsite"] = status.get("offsite", 0) + 1
                continue
            if i.get("audio"):                     # episodes play over https only, so they can't be altered on the way
                a = urljoin(url, i["audio"])
                scheme = urlparse(a).scheme
                if scheme == "http":
                    a = "https:" + a[5:]
                if scheme in ("http", "https"):
                    i["audio"] = a
                else:
                    del i["audio"]
            safe.append(i)
        items = safe
        for i in ([] if src.get("verbatim") else items):    # same site, fetched over https: link over https too
            u = urlparse(i["link"])
            if url.startswith("https:") and u.scheme == "http" and (u.hostname or "").removeprefix("www.") == host:
                i["link"] = "https:" + i["link"][5:]
        if skip:
            items = [i for i in items if not skip.search(i["link"] + " " + i["title"])]
        if skip_sum:
            items = [i for i in items if not skip_sum.search(i.get("summary", ""))]
        for i in items:
            what = i["link"] + " " + i["title"] + " \n" + i.get("summary", "")
            name = next((k for k, p in letters if p.search(what)), None)
            if name:
                i["newsletter"] = name
        if src.get("google_news") or "news.google.com" in url:   # "Headline - Publisher": keep the headline, credit the publisher
            for i in items:
                m = re.match(r"^(.*\S)\s+[-–]\s+([^-–]{2,60})$", i["title"])
                if m:
                    i["title"], i["summary"] = m.group(1), f"Reported by {m.group(2).strip()}"
                elif i.get("summary", "").lower().startswith(i["title"].lower()[:40]):
                    i["summary"] = ""
        if need:
            items = [i for i in items if need.search(i["title"] + " " + i.get("summary", ""))]
        if src.get("style") == "listing":
            items = date_listing(http, items, dated, int(src.get("pages_per_run", 12)), now)
        if not items:
            status["tried"].append(f"{url} → no {'matching ' if need else ''}stories")
            if answered and not src.get("merge"):  # it works, nothing passed the filter today: no need for the backup address
                break
            continue
        used.append(url)
        for i in items:
            key = i["title"].lower()
            if key not in found or len(i.get("summary", "")) > len(found[key].get("summary", "")):
                found[key] = i
        if not src.get("merge"):
            break
    cap = src.get("max_per_day")
    if cap and found:                              # busy outlets: keep the newest few per day
        by_day: dict[str, list] = {}
        for i in sorted(found.values(), key=lambda i: i["date"], reverse=True):
            by_day.setdefault(i["date"][:10], []).append(i)
        found = {i["title"].lower(): i for day in by_day.values() for i in day[:int(cap)]}
    if seen:
        status["seen"] = seen
    week = sorted(d for d in set(posted) if news._utc(now - timedelta(days=7)) <= d <= news._utc(now + timedelta(hours=1)))
    if week:                                       # stories a day: those of the last week over the time they span (a feed
        span = (now - (news.parse_date(week[0]) or now)).total_seconds() / 3600     # holding only its newest 20 still counts right)
        status["per_day"] = round(len(week) * 24 / max(span, 24), 1)
    elif posted:
        status["per_day"] = 0.0
    elif unchanged and isinstance(prev.get("per_day"), (int, float)):
        status["per_day"] = prev["per_day"]
    hint = max(hints) if hints else (prev.get("hint") if unchanged and isinstance(prev.get("hint"), (int, float)) else 0)
    if hint:
        status["hint"] = round(float(hint), 1)
    if found:
        got = list(found.values())
        for i in got:
            if src.get("link_only"):
                headline_only(i)
            elif src.get("no_pictures"):           # photos it may not let others show (wire photos)
                i.pop("img", None)
        newest = max(i["date"] for i in got)
        if unchanged and isinstance(prev.get("newest"), str):
            newest = max(newest, prev["newest"])
        status.update(ok=True, url=" + ".join(used + unchanged), count=len(got), newest=newest)
    elif unchanged:                                # every feed unchanged: last run's details still hold
        status.update(ok=True, url=prev.get("url") or " + ".join(unchanged), count=prev.get("count", 0),
                      newest=prev.get("newest"), unchanged=True)
        feed_newest = max(feed_newest, prev.get("newest") or "")
    elif status["ok"]:
        status["url"] = "works; no matching stories right now"
    if status["ok"]:
        # answers, but nothing new in a month: the outlet probably moved its feed. Judged on the feed's
        # own newest story, so an outlet kept to a few places or topics isn't flagged for a quiet month
        latest = max(status.get("newest") or "", feed_newest)
        if latest and latest < news._utc(now - timedelta(days=int(src.get("stale_days", STALE_DAYS)))):
            status["stale"] = True
            status["newest"] = status.get("newest") or latest
        elif "newest" in status and status.get("count"):
            status["stale"] = False
    return list(found.values()), status


def date_listing(http: Http, items: list[dict], dated: dict, budget: int, now: datetime) -> list[dict]:
    """Each story from a newsroom page gets the date its own page gives (read once, then kept in
    `dated` with the page's headline); one that can't be read waits for the next run. A page without
    a date: first seen. A link that held only a picture or a few words takes the page's headline;
    under five words it's a section of the site, not a story."""
    out = []
    for i in items:
        seen = dated.get(i["link"])
        if isinstance(seen, str):              # kept before headlines were
            seen = {"d": seen, "t": ""}
        if not isinstance(seen, dict):
            if budget <= 0:
                continue
            budget -= 1
            try:
                page = http.request("GET", i["link"], {}, expect_json=False)
            except Exception:                  # its page didn't answer: try again next run
                continue
            seen = {"d": news._utc(news.page_date(page, now) or now), "t": news.page_title(page)}
        dated[i["link"]] = seen
        title = i["title"] if len(i["title"].split()) >= 5 else seen.get("t") or ""
        if len(title.split()) < 5:
            continue
        i["title"], i["date"] = title, seen["d"]
        out.append(i)
    return out


def headline_only(item: dict) -> dict:
    """For an outlet that allows links with credit but not its content shown here (link_only: true in
    config/news.yaml): the headline, the byline and the link, nothing else (no summary, picture or audio)."""
    item["summary"] = ""
    for k in ("img", "audio", "duration", "fig"):
        item.pop(k, None)
    return item


SHOP_WORDS = re.compile(r"\b(?:black friday|cyber monday|prime day|labor day|memorial day|presidents'? day|holidays?|deals?|sales?|"
                        r"discount(?:s|ed)?|cheaper|cheapest|lowest|prices?|priced|best|buy|shop(?:ping|pers?)?|gifts?|guide|"
                        r"coupons?|promo|codes?|off|now|today|ever|save|savings)\b|\d+%", re.I)


class Deals:
    """Shopping posts: out of their own kind's cards (config `exclude`), but a Deals card when two or more
    independent outlets ran the same deal (config `deals`). Industry and business news aren't read for them."""

    def __init__(self, cfg: dict):
        d = cfg.get("deals") or {}
        self.re = re.compile(d["match"], re.I) if d.get("match") else None
        self.never = re.compile(d["never"], re.I) if d.get("never") else None
        self.days = int(d.get("days", 10))
        self.min_outlets = max(2, int(d.get("min_outlets", 2)))
        self.links = [{k: str(v)[:200] for k, v in (link or {}).items() if k in ("label", "url", "note")}
                      for link in d.get("links") or [] if isinstance(link, dict)
                      and re.match(r"^https://[^\s\"'<>]{4,300}$", str(link.get("url", ""))) and link.get("label")][:12]

    def hit(self, title: str, kind: str) -> bool:
        return bool(self.re and kind not in DEAL_KINDS and self.re.search(title or "")
                    and not (self.never and self.never.search(title or "")))

    def keep(self, items: list[dict], now: datetime, group_of: dict, releases: frozenset) -> list[dict]:
        """Every other story as it was; a deal only when enough independent outlets ran it: other outlets'
        shopping posts or their news (a fare sale one outlet lists and another reports both count). Each deal
        kept carries its story's key (story: its first headline's id), so the app shows one card per deal."""
        for it in items:
            it.pop("story", None)
        deals = [i for i in items if i.get("kind") == "deals"]
        if not deals:
            return items
        cutoff = news._utc(now - timedelta(days=self.days))
        # Matched on what's on offer: every Black Friday headline shares "Black Friday deals", which says
        # nothing about whether two outlets mean the same telescope or the same fare sale.
        bare = lambda i: {**i, "title": SHOP_WORDS.sub(" ", i["title"])}
        deals_b = [bare(d) for d in deals]
        words = [news._words(d["title"]) for d in deals_b]
        recent = [bare(i) for i in items if i.get("kind") not in ("deals", "industry") and i["date"] >= cutoff
                  and any(len(news._words(SHOP_WORDS.sub(" ", i["title"])) & w) >= 2 for w in words)]   # only headlines that could be the same deal
        is_deal = {d["id"] for d in deals}
        stories = [st for st in news.top_stories(deals_b + recent, now, days=self.days, limit=5000, group_of=group_of,
                                                 min_outlets=self.min_outlets, releases=releases)
                   if any(i in is_deal for i in st["items"])]
        key = {}
        for st in stories:
            own = [i for i in st["items"] if i in is_deal]
            for i in own:
                key[i] = own[-1]
        for it in deals:
            if it["id"] in key:
                it["story"] = key[it["id"]]
        log(f"Deals: {len(deals)} shopping posts from {len({i['source'] for i in deals})} outlets; "
            f"{len({key[k] for k in key})} reported by {self.min_outlets}+ independent outlets")
        for i in sorted(deals, key=lambda i: i["date"], reverse=True)[:40]:          # what was weighed, for tuning `match`
            log(f"    {'kept ' if i['id'] in key else '     '}{i['date'][:10]} {i['source']}: {i['title'][:110]}")
        return [i for i in items if i.get("kind") != "deals" or i["id"] in key]


# How often each outlet is asked: as often as it posts, from every 2 hours to twice a day, and never more
# often than its feed says it changes (RSS ttl, updatePeriod, Cache-Control). The busiest are asked every
# 2 hours only from 5 AM to 9 PM Pacific; overnight nothing is asked more often than every 6 hours. A feed
# that hasn't changed answers 304 and sends nothing (fetch_source). The job runs every 2 hours; an outlet
# that isn't due is left alone, and a run with nothing due leaves the file as it is.
CHECK_HOURS = (2, 12)
DAY_HOURS = (5, 21)                # Pacific: when the busiest outlets are asked every 2 hours
NIGHT_HOURS = 6                    # overnight, nothing more often than this
FAILING_HOURS = 4                  # an outlet that isn't answering is tried again after this long at most
PACIFIC = ZoneInfo("America/Los_Angeles")


def daytime(now: datetime) -> bool:
    return DAY_HOURS[0] <= now.astimezone(PACIFIC).hour < DAY_HOURS[1]


def check_every(src: dict, per_day: Optional[float], hint_min: float = 0.0, night: bool = False) -> float:
    """Hours between checks of an outlet: from how many stories a day its feeds carry (3+ every 2 hours,
    1+ every 4, one every few days every 6, fewer twice a day), never more often than its feed says it
    changes, unless its own stories show the feed is far off (one that says "yearly" while posting
    twice a day has kept its software's default). Overnight (Pacific), at least every 6 hours.
    every_hours in the config sets it outright (overnight too)."""
    if isinstance(src.get("every_hours"), (int, float)) and src["every_hours"] > 0:
        return float(src["every_hours"])
    rate = float(per_day) if isinstance(per_day, (int, float)) else 0.0
    base = 2.0 if rate >= 3 else 4.0 if rate >= 1 else 6.0 if rate >= 0.3 else float(CHECK_HOURS[1])
    gap = 1440 / max(rate, 0.1)                    # minutes between its stories, on average
    if hint_min and hint_min <= max(60.0, 4 * gap):   # wrong only when it's far off
        base = max(base, min(float(CHECK_HOURS[1]), hint_min / 60))
    return max(base, float(NIGHT_HOURS)) if night else base


def source_sig(src: dict) -> str:
    """A short fingerprint of an outlet's settings: when they change, it's checked on the next run."""
    return hashlib.sha1(json.dumps(src, sort_keys=True, default=str).encode()).hexdigest()[:10]


def check_due(src: dict, prev: Optional[dict], every: float, now: datetime, manual: bool) -> "tuple[bool, str]":
    # every: hours for this run (check_every with night=not daytime(now))
    """Whether to ask an outlet on this run, and why not. A run asked to ask everything (manual) asks every
    outlet not asked in the last 15 minutes; an outlet that asked us to wait (Retry-After) is left until then."""
    if not isinstance(prev, dict) or not prev.get("checked"):
        return True, ""
    if prev.get("sig") != source_sig(src):
        return True, ""
    until = news.parse_date(str(prev.get("retry_until") or ""))
    if until and until > now:
        return False, f"asked to wait until {prev['retry_until']}"
    last = news.parse_date(str(prev["checked"]))
    if not last:
        return True, ""
    age = (now - last).total_seconds() / 3600
    need = 0.25 if manual else (min(every, FAILING_HOURS) if not prev.get("ok") else every) - 0.25   # cron runs drift a little
    return (age >= need), f"checked {age:.1f} h ago, every {every:g} h"


def run(http: Optional[Http] = None, now: Optional[datetime] = None) -> dict:
    cfg = load_yaml("news.yaml")
    settings = cfg.get("settings", {})
    http = http or news_http()
    now = now or datetime.now(timezone.utc)
    path = DATA / "news.json"
    old = read_json(path, {}) or {}
    items = {i["id"]: i for i in old.get("items", [])}
    compiled = news.compile_categories(cfg.get("categories", {}))
    local = news.compile_local(cfg.get("local"))
    gear = news.compile_gear(cfg.get("gear"))
    if gear["require"]:                        # gear outlets keep only stories naming a gear topic (unless they set their own)
        for src in cfg.get("sources") or []:
            if src.get("kind") in gear["kinds"] and not src.get("require"):
                src["require"] = gear["require"]
    systems = compile_systems((load_yaml("feeds.yaml") or {}).get("systems", {}))

    statuses = []
    junk = re.compile(cfg["exclude"], re.I) if cfg.get("exclude") else None
    deals = Deals(cfg)
    dpath = CACHE / "page_dates.json"
    dated = read_json(dpath, {}) or {}
    was = {s.get("name"): s for s in old.get("sources", []) if isinstance(s, dict)}
    # a run started by hand asks only what's due, like a scheduled one (the phone starts most runs, since
    # GitHub's schedule runs hours late); "all" (READOUT_ASK_ALL) asks everything not asked in 15 minutes
    manual = os.environ.get("READOUT_ASK_ALL", "") == "true"
    week = news._utc(now - timedelta(days=7))
    recent = Counter(i["source"] for i in items.values() if str(i.get("date", "")) >= week)
    asked = 0
    for src in cfg.get("sources", []):
        prev = was.get(src["name"])
        # how busy it is: from its feeds last time, or (before that was known) the stories kept from it this week
        rate = lambda st: st.get("per_day") if isinstance((st or {}).get("per_day"), (int, float)) else recent[src["name"]] / 7
        every = check_every(src, rate(prev or {}), (prev or {}).get("hint") or 0, night=not daytime(now))
        due, why = check_due(src, prev, every, now, manual)
        if not due:                            # not due yet: last run's details stand, and its stories stay
            status = dict(prev)
            status["kind"] = src.get("kind", "industry")
            statuses.append(status)
            log(f"  {src['name']}: not due ({why})")
            continue
        asked += 1
        got, status = fetch_source(http, src, now, dated, prev)
        status.update(checked=news._utc(now), sig=source_sig(src), every=check_every(src, rate(status), status.get("hint") or 0))
        if not status["ok"]:                   # since when no address has answered (the app flags it after a day)
            since = (was.get(src["name"]) or {}).get("failing_since")
            status["failing_since"] = since if isinstance(since, str) and since[:2] == "20" else news._utc(now)
        if junk and src.get("kind", "industry") not in DEAL_KINDS:    # shopping / promotional posts: a deal may yet be one
            got = [i for i in got if not junk.search(i["title"]) or deals.hit(i["title"], src.get("kind", "industry"))]
        drop_shared_images(got)
        status["kind"] = src.get("kind", "industry")
        if isinstance(src.get("everything_per_day"), int):
            status["feed_cap"] = max(0, src["everything_per_day"])     # how many a day Everything shows
        statuses.append(status)
        log(f"  {src['name']}: " + ("unchanged since last time (304)" if status.get("unchanged") else f"{status['count']} stories")
            + (f" via {status['url']}" if status["ok"] and not status.get("unchanged") else "" if status["ok"] else " — no working feed")
            + f"; next in {status['every']:g} h")
        for it in got:
            prev = items.get(it["id"])
            if prev:                       # keep the first date we saw; refresh text
                it["date"] = min(prev["date"], it["date"])
            it["kind"] = src.get("kind", "industry")
            items[it["id"]] = it

    log(f"Asked {asked} of {len(cfg.get('sources', []))} outlets; the rest weren't due")
    if not asked and not manual and old.get("items") and old.get("config") == source_sig(cfg):
        log("Nothing was due this run: the news file stays as it is")
        return old
    # an outlet's skip/require rules also clear out stories stored before the rule existed
    if dated:                                  # newsroom pages' dates: the newest 600 links
        when = lambda v: v.get("d", "") if isinstance(v, dict) else str(v)
        write_json(dpath, dict(sorted(dated.items(), key=lambda kv: when(kv[1]), reverse=True)[:600]), compact=False)
    rules = {src["name"]: (re.compile(src["skip"], re.I) if src.get("skip") else None,
                           # headline-only outlets keep no summary, so their require was checked on arrival
                           re.compile(src["require"], re.I) if src.get("require") and not src.get("link_only") else None,
                           re.compile(src["skip_summary"], re.I) if src.get("skip_summary") else None)
             for src in cfg.get("sources", [])}
    sites = {src["name"]: news.link_sites(src) for src in cfg.get("sources", [])}
    def allowed(it):
        if it["source"] not in sites:
            return False                       # outlet taken off the list: its stories go with it
        if news.site_of(it["link"]) not in sites[it["source"]]:
            return False                       # stored before the outlet's links were checked
        skip, need, skip_sum = rules.get(it["source"], (None, None, None))
        return not (skip and skip.search(it["link"] + " " + it["title"])) and \
            not (need and not need.search(it["title"] + " " + it.get("summary", ""))) and \
            not (skip_sum and skip_sum.search(it.get("summary", "")))
    items = {k: v for k, v in items.items() if allowed(v)}
    # an outlet's daily limit applies to stories stored before it was lowered, too
    caps = {src["name"]: int(src["max_per_day"]) for src in cfg.get("sources", []) if src.get("max_per_day")}
    per_day: dict[tuple, list] = {}
    for it in items.values():
        if it["source"] in caps:
            per_day.setdefault((it["source"], it["date"][:10]), []).append(it)
    for (name, _), lst in per_day.items():
        if len(lst) > caps[name]:
            for it in sorted(lst, key=lambda i: i["date"], reverse=True)[caps[name]:]:
                items.pop(it["id"], None)
    mentions = re.compile(cfg["society_mentions"]) if cfg.get("society_mentions") else None
    meetings = load_meetings(now)
    kind_of = {src["name"]: src.get("kind", "industry") for src in cfg.get("sources", [])}
    by_source: dict[str, list] = {}
    for it in items.values():
        by_source.setdefault(it["source"], []).append(it)
    for lst in by_source.values():             # stored stories too: logos and show art out, phone-sized pictures
        drop_shared_images(lst)
    link_only = {src["name"] for src in cfg.get("sources", []) if src.get("link_only")}
    no_pictures = {src["name"] for src in cfg.get("sources", []) if src.get("no_pictures")}
    place_of = {src["name"]: str(src["place"]) for src in cfg.get("sources", []) if src.get("place") in news.LOCAL_PLACES}
    for it in items.values():                  # every run, so word-list changes reach stored stories too
        it["kind"] = kind_of.get(it["source"], it.get("kind", "industry"))     # an outlet moved to another kind
        if deals.hit(it["title"], it["kind"]):
            it["kind"] = "deals"                 # a shopping post: a Deals card if other outlets ran it too
        if it["source"] in link_only:
            headline_only(it)
        elif it["source"] in no_pictures:
            it.pop("img", None)
        if it.get("img") and it.get("audio") and "brightspotcdn.com" not in it["img"]:
            del it["img"]
        if it.get("img"):
            it["img"] = news.resize_image(it["img"])
        tag_meetings(it, meetings)
        it.pop("also", None)
        if mentions and it.get("kind", "industry") in ("industry", "health") and \
                mentions.search(it["title"] + " " + it.get("summary", "")):
            it["also"] = ["societies"]         # an industry story about ACR, SNMMI, RSNA…: under societies too
        if it.get("summary"):                  # and summary clean-up changes (already a teaser: just tidy it)
            it["summary"] = news.clean_text(it["summary"])
        it["categories"] = news.categorize(it, compiled) if it.get("kind", "industry") == "industry" else []
        if it.get("kind") in gear["kinds"]:    # Gear: the topics it names (macropads, mice, microphones, dictation)
            it["categories"] = news.tag_gear(it, gear)
        it.pop("place", None)
        if it.get("kind") in local["kinds"]:   # Local: its topics, and where it is (an outlet's place: first)
            it["categories"], place = news.tag_local(it, local)
            place = place_of.get(it["source"]) or place
            if place:
                it["place"] = place
        it["systems"] = tag_systems({"title": it["title"], "sections": [{"text": it.get("summary", "")}]}, systems)
    # Tahoe: a few stories, not a stream (config local: tahoe_per_day; the fullest summary, then the newest)
    per = (cfg.get("local") or {}).get("tahoe_per_day")
    if isinstance(per, int) and per >= 0:
        days: dict[str, list] = {}
        for it in items.values():
            if it.get("place") == "tahoe":
                days.setdefault(it["date"][:10], []).append(it)
        for lst in days.values():
            for it in sorted(lst, key=lambda i: (len(i.get("summary") or ""), i["date"]), reverse=True)[per:]:
                items.pop(it["id"], None)

    # one copy per headline per publisher (sister sites syndicate): keep the one with a summary
    group_of = {src["name"]: src.get("group", src["name"]) for src in cfg.get("sources", [])}
    prefer = {src["name"]: src["prefer"] for src in cfg.get("sources", []) if isinstance(src.get("prefer"), (int, float))}
    releases = frozenset(cfg.get("releases") or [])          # copies of one press release count once
    best: dict[tuple, dict] = {}
    for it in sorted(items.values(), key=lambda i: i["date"]):
        key = (group_of.get(it["source"], it["source"]), it["title"].lower())
        if key not in best or len(it.get("summary", "")) > len(best[key].get("summary", "")):
            best[key] = it
    unique = sorted(best.values(), key=lambda i: i["date"], reverse=True)
    again = news.near_duplicates(unique, group_of)             # one outlet's re-worded headline for the same story
    unique = [i for i in unique if i["id"] not in again]
    repeats = news.newsletter_repeats(unique, group_of)        # a newsletter leading with a story already in the list
    unique = [i for i in unique if i["id"] not in repeats]

    kinds = list((cfg.get("kinds") or {"industry": "Industry news", "science": "Science & health"}).keys())
    other_days = int(settings.get("other_keep_days", settings.get("science_keep_days", 30)))
    cut_industry = news._utc(now - timedelta(days=int(settings.get("keep_days", 120))))
    cut_other = news._utc(now - timedelta(days=other_days))
    cut_kind = {k: news._utc(now - timedelta(days=int(d))) for k, d in (settings.get("kind_keep_days") or {}).items()}
    cut_for = lambda k: cut_kind.get(k) or (cut_industry if k == "industry" else cut_other)
    kept = [i for i in unique
            if i["date"] >= cut_for(i.get("kind", "industry"))
            and not (junk and i.get("kind", "industry") not in DEAL_KINDS + ("deals",) and junk.search(i["title"]))]
    kept = deals.keep(kept, now, group_of, releases)[: int(settings.get("max_items", 4000))]

    # titles-only archive for trends, kept longer than the tab
    apath = CACHE / "news_archive.json"
    archive = read_json(apath, {}) or {}
    for i in kept:
        archive[i["id"]] = [i["date"], i["title"], i["source"], i.get("kind", "industry")]
    acut = news._utc(now - timedelta(days=int(settings.get("archive_days", 730))))
    listed = {src["name"] for src in cfg.get("sources", [])}
    archive = {k: v for k, v in archive.items() if v[0] >= acut and v[2] in listed}   # removed outlets' titles go too
    for v in archive.values():                 # and an outlet that moved kind takes its old titles along
        if len(v) > 3:
            v[3] = kind_of.get(v[2], v[3])
        else:
            v.append(kind_of.get(v[2], "industry"))
    write_json(apath, archive, compact=False)
    arch = [{"id": k, "date": v[0], "title": v[1], "source": v[2], "kind": v[3] if len(v) > 3 else "industry"}
            for k, v in archive.items()]
    if junk:                                   # headlines saved before the promo filter existed
        arch = [a for a in arch if a["kind"] in DEAL_KINDS or not junk.search(a["title"])]

    obits = news.mark_obituaries(kept, arch + [{"date": i["date"], "title": i["title"], "source": i["source"]} for i in kept], group_of)

    ts = settings.get("top_stories") or {}
    top_cfg = {"days": int(ts.get("days", 7)), "limit": int(ts.get("per_kind", 8)),
               "min_outlets": int(ts.get("min_outlets", 2)), "match": float(ts.get("match", 0.5))}
    tr = settings.get("trending") or {}
    spans = {"week": [int(x) for x in tr.get("week", [7, 28])], "month": [int(x) for x in tr.get("month", [30, 90])]}
    n_terms = int(tr.get("phrases", 12))
    out = {
        "generated": now_iso(),
        "config": source_sig(cfg),             # the settings this was built with: a run with nothing due rebuilds when they change
        "settings": {
            "keep_days": int(settings.get("keep_days", 120)), "other_keep_days": other_days,
            "max_items": int(settings.get("max_items", 4000)), "archive_days": int(settings.get("archive_days", 730)),
            "outlets": len(cfg.get("sources", [])), "promo_filter": bool(junk), "check_hours": list(CHECK_HOURS), "check_day": list(DAY_HOURS), "check_night": NIGHT_HOURS,
            "top_stories": {"days": top_cfg["days"], "per_kind": top_cfg["limit"],
                            "min_outlets": top_cfg["min_outlets"], "match": top_cfg["match"]},
            "trending": {"week": spans["week"], "month": spans["month"], "phrases": n_terms},
        },
        "sources": statuses,
        "categories": {**{k: v["label"] for k, v in cfg.get("categories", {}).items()},
                       **{k: v["label"] for k, v in ((cfg.get("local") or {}).get("topics") or {}).items()},
                       **({"nv_opinion": "Opinion & commentary"} if (cfg.get("local") or {}).get("opinion") else {}),
                       **gear["labels"]},
        "local": {"kinds": sorted(local["kinds"]), "topics": list(((cfg.get("local") or {}).get("topics") or {}).keys())
                  + (["nv_opinion"] if (cfg.get("local") or {}).get("opinion") else [])},
        "gear": {"kinds": sorted(gear["kinds"]), "topics": list(gear["labels"])},
        "kinds": cfg.get("kinds") or {"industry": "Industry news", "science": "Science & health"},
        "deals": {"days": deals.days, "min_outlets": deals.min_outlets, "links": deals.links},
        "meetings": [{k: v for k, v in m.items() if not k.startswith("_")} for m in meetings],
        "top_stories": {k: news.top_stories([i for i in kept if i.get("kind", "industry") == k], now,
                                            group_of=group_of, releases=releases, prefer=prefer, **top_cfg)
                        for k in kinds},
        "trending": {k: {span: news.trending([a for a in arch if a["kind"] == k], now, d, p,
                                             top_n=n_terms, group_of=group_of)
                         for span, (d, p) in spans.items()}
                     for k in kinds},
        "items": kept,
    }
    try:
        out["alerts"] = alerts.news_alerts(kept, cfg, now, group_of, releases)
    except Exception as exc:          # alerts are a bonus; the news still goes out
        log(f"Alerts: failed ({exc})")
        out["alerts"] = []
    write_json(path, out)
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        rows = ["| outlet | stories | newest | address used / problems |", "|---|---|---|---|"]
        for st in statuses:
            detail = (("NOT UPDATING: " if st.get("stale") else "") + st["url"]) if st["ok"] else "; ".join(st["tried"])[:300]
            rows.append(f"| {st['name']} | {st['count']} | {(st['newest'] or '')[:10]} | {detail} |")
        with open(summary, "a", encoding="utf-8") as f:
            f.write("### Readout news feeds\n\n" + "\n".join(rows) + "\n")
    ok = sum(1 for s in statuses if s["ok"] and not s.get("stale"))
    log(f"News: {len(kept)} stories from {ok}/{len(statuses)} outlets, "
        f"{sum(len(v) for v in out['top_stories'].values())} top stories, {len(out['alerts'])} alerts, {obits} death notices")
    return out


if __name__ == "__main__":
    run()
