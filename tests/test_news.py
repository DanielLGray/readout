"""News parsing, story grouping and trends — offline."""
from datetime import datetime, timedelta, timezone
from pathlib import Path

import re
import pytest

from pipeline import build_news, news
from pipeline.http import Http, HttpError

FIX = Path(__file__).parent / "fixtures"
NOW = datetime(2026, 11, 23, 12, 0, tzinfo=timezone.utc)


def test_parse_rss_atom_sitemap():
    rss = news.parse_feed((FIX / "news_rss.xml").read_text(), "Wire", NOW)
    assert rss[0]["title"] == "CMS finalizes 2027 fee schedule cut for radiology"
    assert "utm_" not in rss[0]["link"]
    assert rss[0]["date"] == "2026-11-22T14:00:00Z"
    assert len(rss[0]["summary"]) <= 421 and not rss[0]["summary"].endswith("…")       # a usual-length summary stays whole
    assert "appeared first" not in rss[0]["summary"] and "&amp;" not in rss[0]["summary"]
    atom = news.parse_feed((FIX / "news_atom.xml").read_text(), "Biz", NOW)
    assert atom[0]["link"] == "https://example-business.test/news/fee-schedule-cut"
    sm = news.parse_feed((FIX / "news_sitemap.xml").read_text(), "Minnie", NOW)
    assert sm[0]["title"].startswith("CMS fee schedule final rule") and sm[0]["date"] == "2026-11-22T20:04:31Z"
    assert news.parse_feed("<html><body>Not a feed</body></html>", "X", NOW) == []


def test_categories():
    cfg = {"policy": {"label": "P", "words": ["CMS", "fee schedule"]},
           "deals": {"label": "D", "words": ["acquires"]},
           "ai": {"label": "A", "words": ["AI"]}}
    comp = news.compile_categories(cfg)
    assert news.categorize({"title": "CMS finalizes fee schedule", "summary": ""}, comp) == ["policy"]
    assert set(news.categorize({"title": "Vendor acquires AI startup", "summary": ""}, comp)) == {"deals", "ai"}
    assert news.categorize({"title": "Said the chair", "summary": ""}, comp) == []      # "ai" inside a word


@pytest.fixture()
def env(tmp_path, monkeypatch):
    monkeypatch.setattr(build_news, "DATA", tmp_path / "data")
    monkeypatch.setattr(build_news, "CACHE", tmp_path / "cache")
    monkeypatch.setattr(build_news, "load_yaml", lambda name: {
        "settings": {"keep_days": 120},
        "sources": [
            {"name": "Wire", "home": "https://example-wire.test", "urls": ["https://wire.test/broken", "https://wire.test/feed"]},
            {"name": "Biz", "home": "https://example-business.test", "urls": ["https://biz.test/atom"]},
            {"name": "Minnie", "home": "https://example-minnie.test", "urls": ["https://minnie.test/sitemap-google-news.xml"]},
            {"name": "Dead", "urls": ["https://dead.test/rss"]},
            {"name": "SciWire", "kind": "science", "max_per_day": 1, "home": "https://example-sci.test", "urls": ["https://sci.test/feed"]},
        ],
        "categories": {"policy": {"label": "Policy", "words": ["CMS", "Medicare", "fee schedule"]}},
        "society_mentions": r"\bCMS\b",
    })
    pages = {"https://wire.test/feed": (FIX / "news_rss.xml").read_text(),
             "https://biz.test/atom": (FIX / "news_atom.xml").read_text(),
             "https://minnie.test/sitemap-google-news.xml": (FIX / "news_sitemap.xml").read_text(),
             "https://sci.test/feed": (FIX / "news_atom.xml").read_text().replace("example-business", "example-sci")}
    def transport(method, url, params):
        return (200, pages[url]) if url in pages else (404, "not found")
    return Http(transport=transport, sleep=lambda s: None, retries=1)


def test_build_news(env):
    out = build_news.run(env, NOW)
    by = {s["name"]: s for s in out["sources"]}
    assert by["Wire"]["ok"] and by["Wire"]["url"] == "https://wire.test/feed"     # fell back to 2nd address
    tagged = [i for i in out["items"] if i.get("also")]
    assert tagged and all(i["also"] == ["societies"] and "CMS" in i["title"] + i.get("summary", "") for i in tagged)
    assert not by["Dead"]["ok"]
    sci = [i for i in out["items"] if i["kind"] == "science"]
    assert len(sci) == 2 and all(not i["categories"] for i in sci)   # 1 per day cap; 2 different days
    assert len(out["items"]) == 8
    assert out["items"] == sorted(out["items"], key=lambda i: i["date"], reverse=True)
    fee = [i for i in out["items"] if "fee schedule" in i["title"].lower() and i["kind"] == "industry"]
    assert all("policy" in i["categories"] for i in fee)
    # the fee-schedule story ran in three outlets: it leads the top stories
    top = out["top_stories"]["industry"][0]
    assert len(top["sources"]) == 3 and "fee schedule" in top["title"].lower()
    # no history yet: trending is ranked by coverage across outlets
    week = out["trending"]["industry"]["week"]
    assert week["basis"] == "coverage"
    terms = [t["term"].lower() for t in week["terms"]]
    assert any("fee schedule" in t for t in terms) and any("photon-counting" in t for t in terms)
    # second run: stable ids, no duplicates
    out2 = build_news.run(env, NOW)
    assert len(out2["items"]) == 8
    assert all("systems" in i for i in out2["items"])
    assert out2["top_stories"]["science"] == []        # one science outlet: nothing "covered by several"


def test_double_escaped_html_and_sister_sites():
    assert news.clean_text("&lt;p&gt;About 35% of beneficiaries&lt;/p&gt;") == "About 35% of beneficiaries"
    now = NOW
    a = {"id": "1", "title": "Older patients with MS may not need frequent MRI monitoring", "link": "a", "source": "AuntMinnie", "date": "2026-11-23T10:00:00Z", "summary": ""}
    b = dict(a, id="2", link="b", source="AuntMinnie Europe")
    groups = {"AuntMinnie": "am", "AuntMinnie Europe": "am"}
    assert news.top_stories([a, b], now, group_of=groups) == []       # same publisher: not "covered by 2"
    c = dict(a, id="3", link="c", source="Radiology Business", title="MRI monitoring may be unnecessary in older MS patients")
    assert len(news.top_stories([a, b, c], now, group_of=groups)) == 1


def test_trending_merges_halves_of_one_headline():
    arch = []
    for n, src in enumerate(["A", "B", "C"]):
        arch.append({"id": f"m{n}", "title": "US loses measles elimination status after 25 years", "source": src,
                     "date": "2026-11-22T10:00:00Z"})
    terms = [t["term"] for t in news.trending(arch, NOW, 7, 28)["terms"]]
    assert sum("measles" in t or "elimination" in t for t in terms) == 1, terms


def test_podcast_episodes_keep_audio():
    eps = news.parse_feed((FIX / "news_podcast.xml").read_text(), "Short", NOW)
    assert eps[0]["audio"].startswith("https://example-npr.test/audio/cats.mp3")
    assert eps[0]["duration"] == 13
    assert news._duration("754") == 13 and news._duration("1:02:03") == 62 and news._duration("") is None
    rss = news.parse_feed((FIX / "news_rss.xml").read_text(), "Wire", NOW)
    assert "audio" not in rss[0]


def test_promotional_posts_excluded(env, monkeypatch):
    base = build_news.load_yaml("news.yaml")
    cfg = dict(base, exclude="gift guide|\\bdeals\\b|fee schedule")
    monkeypatch.setattr(build_news, "load_yaml", lambda name: cfg)
    out = build_news.run(env, NOW)
    sci = [i for i in out["items"] if i["kind"] == "science"]
    ind = [i for i in out["items"] if i["kind"] == "industry"]
    assert all("fee schedule" not in i["title"].lower() for i in sci)      # filtered outside industry
    assert any("fee schedule" in i["title"].lower() for i in ind)          # industry untouched


def test_tuning_knobs_and_settings_block(env, monkeypatch):
    base = build_news.load_yaml("news.yaml")
    tuned = dict(base, settings={"keep_days": 120, "top_stories": {"min_outlets": 4, "days": 7},
                                 "trending": {"phrases": 1}})
    monkeypatch.setattr(build_news, "load_yaml", lambda name: tuned)
    out = build_news.run(env, NOW)
    assert out["top_stories"]["industry"] == []            # the fee story had 3 outlets, 4 now required
    assert len(out["trending"]["industry"]["week"]["terms"]) <= 1
    s = out["settings"]
    assert s["top_stories"]["min_outlets"] == 4 and s["outlets"] == 5 and s["trending"]["week"] == [7, 28]


def test_skip_https_upgrade_and_stale_outlets():
    feed = """<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>
      <item><title>A review of a novel</title><link>http://mag.test/non-fiction/review/</link><pubDate>Sun, 22 Nov 2026 10:00:00 GMT</pubDate></item>
      <item><title>A poem</title><link>http://mag.test/poetry/a-poem/</link><pubDate>Sun, 22 Nov 2026 11:00:00 GMT</pubDate></item>
      <item><title>Elsewhere</title><link>http://other.test/x</link><pubDate>Sun, 22 Nov 2026 12:00:00 GMT</pubDate></item>
    </channel></rss>"""
    old = feed.replace("2026", "2023")
    pages = {"https://www.mag.test/feed": feed, "https://old.test/feed": old}
    http = Http(transport=lambda m, u, p: (200, pages[u]) if u in pages else (404, ""), sleep=lambda s: None, retries=1)
    got, st = build_news.fetch_source(http, {"name": "Mag", "urls": ["https://www.mag.test/feed"], "skip": "/poetry/"}, NOW)
    links = sorted(i["link"] for i in got)
    assert links == ["https://mag.test/non-fiction/review/"]     # poem skipped; same-site link upgraded; other site dropped
    assert st["ok"] and not st["stale"] and st["offsite"] == 1
    _, st2 = build_news.fetch_source(http, {"name": "Old", "home": "https://mag.test", "urls": ["https://old.test/feed"]}, NOW)
    assert st2["ok"] and st2["stale"]
    assert "group" not in st and "prefer" not in st   # the app learns each outlet's newsroom (one card per story)
    _, stp = build_news.fetch_source(http, {"name": "Mag3", "prefer": 1, "urls": ["https://www.mag.test/feed"]}, NOW)
    assert stp["prefer"] == 1                   # the app leans toward it (The New York Times)
    _, st3 = build_news.fetch_source(http, {"name": "Mag2", "group": "mag", "urls": ["https://www.mag.test/feed"]}, NOW)
    assert st3["group"] == "mag"
    # an outlet kept to a few places: a quiet month for them isn't a feed that stopped
    mixed = feed.replace("A review of a novel", "A Reno review").replace("Sun, 22 Nov 2026 10", "Sun, 18 Oct 2026 10")
    pages["https://mixed.test/feed"] = mixed
    narrow = {"name": "Narrow", "home": "https://mag.test", "require": "Reno", "urls": ["https://mixed.test/feed"]}
    got4, st4 = build_news.fetch_source(http, narrow, NOW)
    assert len(got4) == 1 and st4["ok"] and not st4["stale"]
    _, st5 = build_news.fetch_source(http, dict(narrow, urls=["https://old.test/feed"]), NOW)
    assert st5["ok"] and st5["stale"] and st5["newest"].startswith("2023-11-22") and not st5["count"]   # nothing matches, and the feed itself is old


def test_trending_ignores_archived_promos(env, monkeypatch, tmp_path):
    import json
    arch = {f"g{i}": [f"2026-11-2{i % 3}T10:00:00Z", f"Gift guide {i}: best telescopes", f"Outlet{i % 4}", "science"] for i in range(8)}
    (tmp_path / "cache").mkdir(exist_ok=True)
    (tmp_path / "cache" / "news_archive.json").write_text(json.dumps(arch))
    base = build_news.load_yaml("news.yaml")
    monkeypatch.setattr(build_news, "load_yaml", lambda name: dict(base, exclude="gift guide"))
    out = build_news.run(env, NOW)
    terms = [t["term"].lower() for t in out["trending"]["science"]["week"]["terms"]]
    assert not any("gift" in t for t in terms)


def test_episodes_sharing_one_link_stay_separate():
    feed = """<?xml version="1.0"?><rss version="2.0"><channel><title>Show</title>""" + "".join(
        f"<item><title>Episode {i}</title><link>https://show.test/</link><pubDate>Sun, {15 + i} Nov 2026 10:00:00 GMT</pubDate>"
        f"<enclosure url='https://cdn.test/{i}.mp3' type='audio/mpeg'/></item>" for i in range(4)) + "</channel></rss>"
    got = news.parse_feed(feed, "Show", NOW)
    assert len({i["id"] for i in got}) == 4


def test_skip_rule_clears_stored_stories(env, monkeypatch):
    out = build_news.run(env, NOW)
    assert any(i["source"] == "Wire" for i in out["items"])
    base = build_news.load_yaml("news.yaml")
    srcs = [dict(s, skip=".") if s["name"] == "Wire" else s for s in base["sources"]]
    monkeypatch.setattr(build_news, "load_yaml", lambda name: dict(base, sources=srcs))
    out2 = build_news.run(env, NOW)
    assert not any(i["source"] == "Wire" for i in out2["items"])
    # an outlet taken off the list takes its stored stories with it
    assert any(i["source"] == "Biz" for i in out2["items"])
    monkeypatch.setattr(build_news, "load_yaml", lambda name: dict(base, sources=[s for s in srcs if s["name"] != "Biz"]))
    out3 = build_news.run(env, NOW)
    assert not any(i["source"] == "Biz" for i in out3["items"])


def test_top_stories_do_not_chain_unrelated_headlines():
    def it(i, src, title):
        return {"id": f"x{i}", "source": src, "title": title, "date": f"2026-11-2{i % 3}T10:00:00Z", "summary": ""}
    items = [it(1, "A", "First hormone therapy approved for early breast cancer in over 20 years"),
             it(2, "B", "FDA approves first hormone therapy for early breast cancer"),
             it(3, "C", "Can AI improve breast cancer diagnosis?"),
             it(4, "D", "HPV viral load may improve risk assessment for cervical cancer"),
             it(5, "E", "Game Awards 2026 nominees"), it(6, "F", "Xingyun Awards 2026 winners"),
             it(7, "G", "Voyager 1 reaches a historic milestone: one light-day from Earth"),
             it(8, "H", "Voyager 1 is now one 'light day' from Earth"),
             it(9, "I", "Voyager 1 is a full light-day away, and still going")]
    got = {st["title"][:20]: st["sources"] for st in news.top_stories(items, NOW)}
    assert len(got) == 2
    assert sorted(next(v for k, v in got.items() if "Voyager" in k)) == ["G", "H", "I"]
    assert sorted(next(v for k, v in got.items() if "hormone" in k.lower() or "FDA" in k)) == ["A", "B"]


def test_only_web_links_reach_the_app():
    feed = """<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>
      <item><title>Hostile</title><link>javascript:alert(1)</link><pubDate>Sun, 22 Nov 2026 10:00:00 GMT</pubDate></item>
      <item><title>Relative</title><link>/news/relative-story</link><pubDate>Sun, 22 Nov 2026 11:00:00 GMT</pubDate></item>
      <item><title>Odd audio</title><link>https://site.test/ep</link><pubDate>Sun, 22 Nov 2026 12:00:00 GMT</pubDate>
        <enclosure url="data:audio/mpeg;base64,AAAA" type="audio/mpeg"/></item>
    </channel></rss>"""
    http = Http(transport=lambda m, u, p: (200, feed), sleep=lambda s: None, retries=1)
    got, _ = build_news.fetch_source(http, {"name": "S", "urls": ["https://site.test/feed"]}, NOW)
    links = sorted(i["link"] for i in got)
    assert links == ["https://site.test/ep", "https://site.test/news/relative-story"]
    assert not any(i.get("audio") for i in got)


def test_google_news_titles_credit_the_publisher():
    feed = """<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>
      <item><title>ACR outlines 2027 fee schedule impact - Radiology Business</title><link>https://news.google.com/rss/articles/abc</link>
        <description>&lt;a href="x"&gt;ACR outlines 2027 fee schedule impact&lt;/a&gt;&amp;nbsp;&lt;font&gt;Radiology Business&lt;/font&gt;</description>
        <pubDate>Sun, 22 Nov 2026 10:00:00 GMT</pubDate></item>
    </channel></rss>"""
    http = Http(transport=lambda m, u, p: (200, feed), sleep=lambda s: None, retries=1)
    got, _ = build_news.fetch_source(http, {"name": "ACR", "kind": "societies", "google_news": True,
                                            "urls": ["https://news.google.com/rss/search?q=x"]}, NOW)
    assert got[0]["title"] == "ACR outlines 2027 fee schedule impact"
    assert got[0]["summary"] == "Reported by Radiology Business"


def test_summary_boilerplate():
    from pipeline.news import teaser
    assert teaser("<p>Galaxy survey results.</p>\n<p>The post <a href='x'>What Makes\nUp the Cosmos?</a> first appeared on <a>Quanta Magazine</a>.</p>") == \
        "Galaxy survey results."
    assert teaser("(MedPage Today) -- Weight loss may alter breast density.") == "Weight loss may alter breast density."
    assert teaser("Listen and subscribe on Apple Podcasts , Spotify , and all major podcast apps. In this episode we explore caves.") == \
        "In this episode we explore caves."
    assert teaser("Readers who listen to experts do better.") == "Readers who listen to experts do better."
    excerpt = " ".join(["The state's new housing rule would take effect next month."] * 6)            # ~350 characters
    assert teaser(excerpt) == excerpt                                                                     # an excerpt stays whole
    long = " ".join(["Lawmakers heard testimony on the water plan for the Truckee Meadows."] * 12)
    cut = teaser(long)
    assert cut.endswith("…") and len(cut) <= 421 and long.startswith(cut[:-1])                           # a whole article in the feed is cut


def test_hacked_feed_cannot_add_links_or_entity_tricks():
    from pipeline import news
    feed = """<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>
      <item><title>Real story</title><link>https://www.outlet.test/a</link><pubDate>Sun, 22 Nov 2026 10:00:00 GMT</pubDate></item>
      <item><title>Phishing</title><link>https://outlet-login.test/verify</link><pubDate>Sun, 22 Nov 2026 11:00:00 GMT</pubDate></item>
      <item><title>Partner page</title><link>https://partner.test/ep</link><pubDate>Sun, 22 Nov 2026 12:00:00 GMT</pubDate></item>
    </channel></rss>"""
    http = Http(transport=lambda m, u, p: (200, feed), sleep=lambda s: None, retries=1)
    got, st = build_news.fetch_source(http, {"name": "O", "home": "https://outlet.test", "link_domains": ["partner.test"],
                                             "urls": ["https://feeds.outlet.test/rss"]}, NOW)
    assert sorted(i["title"] for i in got) == ["Partner page", "Real story"] and st["offsite"] == 1
    assert news.site_of("https://news.bbc.co.uk/x") == "bbc.co.uk" and news.site_of("https://www.nature.com/a") == "nature.com"
    bomb = """<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;">]>
      <rss version="2.0"><channel><item><title>&lol2;</title><link>https://outlet.test/b</link></item></channel></rss>"""
    http2 = Http(transport=lambda m, u, p: (200, bomb), sleep=lambda s: None, retries=1)
    got2, st2 = build_news.fetch_source(http2, {"name": "O", "home": "https://outlet.test", "urls": ["https://outlet.test/rss"]}, NOW)
    assert got2 == [] and "entities" in st2["tried"][0]


def test_no_google_news_and_verbatim_outlets():
    from pipeline import news
    from pipeline.common import load_yaml
    cfg = load_yaml("news.yaml")
    urls = [u for s in cfg["sources"] for u in s.get("urls", [])]
    assert not any("news.google.com" in u for u in urls), "Google News terms allow personal use only"
    assert not any(s.get("google_news") for s in cfg["sources"])
    assert {s["name"] for s in cfg["sources"] if s.get("verbatim")} >= {"ScienceDaily", "ACR (via Medical Xpress)"}
    long = "A" + " word" * 120 + "."
    feed = f"""<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>
      <item><title>Headline kept as is</title><link>https://www.sciencedaily.com/releases/x.htm?utm_source=feed</link>
        <description>{long}</description><pubDate>Sun, 22 Nov 2026 10:00:00 GMT</pubDate></item></channel></rss>"""
    v = news.parse_feed(feed, "ScienceDaily", NOW, verbatim=True)[0]
    assert v["summary"] == long and v["link"].endswith("?utm_source=feed")
    t = news.parse_feed(feed, "Other", NOW)[0]
    assert len(t["summary"]) <= 421 and t["summary"].endswith("…") and "utm_source" not in t["link"]


def test_pubmed_contact_email(monkeypatch):
    from pipeline.pubmed import PubMed
    monkeypatch.delenv("NCBI_EMAIL", raising=False)
    assert "email" not in PubMed(None).base                       # no made-up address
    monkeypatch.setenv("NCBI_EMAIL", "doc@example.org")
    assert PubMed(None).base["email"] == "doc@example.org"


def test_trending_lists_outlet_names_and_counts_sister_sites_once():
    arch = [{"id": f"t{i}", "title": t, "source": s, "date": "2026-11-21T10:00:00Z"} for i, (t, s) in enumerate([
        ("Photon-counting CT reaches routine care", "Radiology Business"),
        ("Hospitals adopt photon-counting CT", "Cardiovascular Business"),
        ("Why photon-counting CT matters", "AuntMinnie"),
        ("Photon-counting CT gains ground", "AuntMinnie Europe")])]
    groups = {"Radiology Business": "innovate", "Cardiovascular Business": "innovate", "AuntMinnie": "am", "AuntMinnie Europe": "am"}
    out = news.trending(arch, NOW, 7, 28, group_of=groups)
    term = next(t for t in out["terms"] if "photon" in t["key"])
    assert term["sources"] == ["AuntMinnie", "AuntMinnie Europe", "Cardiovascular Business", "Radiology Business"]
    solo = news.trending(arch[:2], NOW, 7, 28, group_of=groups)       # one publisher's two sites: not a trend
    assert not any("photon" in t["key"] for t in solo["terms"])


WIKI = """<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Wikipedia featured articles feed</title>
<entry><id>https://en.wikipedia.org/wiki/Special:FeedItem/featured/20261124000000/en</id><title>November 24 Wikipedia featured article</title>
<link rel="alternate" type="text/html" href="https://en.wikipedia.org/wiki/Special:FeedItem/featured/20261124000000/en"/><updated>2026-11-24T00:00:00Z</updated>
<summary type="html">&lt;div&gt;&lt;div id="mp-tfa-img"&gt;&lt;a href="/wiki/File:Shark.jpg" title="Great white shark"&gt;&lt;img alt="" src="//x"/&gt;&lt;/a&gt;&lt;/div&gt;
&lt;p&gt;The &lt;b&gt;&lt;a href="/wiki/Great_white_shark" title="Great white shark"&gt;great white shark&lt;/a&gt;&lt;/b&gt; (&lt;i&gt;Carcharodon carcharias&lt;/i&gt;) is a large &lt;a href="/wiki/Mackerel_shark"&gt;mackerel shark&lt;/a&gt;, robustly built.&lt;/p&gt;&lt;/div&gt;</summary></entry>
<entry><id>x2</id><title>November 23 Wikipedia featured article</title><link href="https://en.wikipedia.org/wiki/Special:FeedItem/featured/2"/>
<updated>2026-11-23T00:00:00Z</updated><summary type="html">&lt;p&gt;No subject link here.&lt;/p&gt;</summary></entry></feed>"""


def test_wikipedia_daily_feeds_take_the_subject_as_headline():
    items = news.parse_feed(WIKI, "Wikipedia, today's featured article", datetime(2026, 11, 25, tzinfo=timezone.utc), style="wikipedia")
    assert len(items) == 1                                   # an entry without a subject link is skipped
    it = items[0]
    assert it["title"] == "great white shark" and it["link"] == "https://en.wikipedia.org/wiki/Great_white_shark"
    assert it["summary"].startswith("The great white shark (Carcharodon carcharias) is a large mackerel shark, robustly")
    assert news.site_of(it["link"]) == news.site_of("https://en.wikipedia.org")


def test_every_outlet_has_a_listed_kind():
    from pipeline.common import load_yaml
    cfg = load_yaml("news.yaml")
    kinds = set(cfg["kinds"])
    assert {"general", "business"} <= kinds and "light" not in kinds          # Light reading is gone
    by = {s["name"]: s for s in cfg["sources"]}
    assert by["New York Times Health"]["max_per_day"] > by["BBC Health"]["max_per_day"]          # more Times, less BBC
    assert by["New York Times Health"]["everything_per_day"] > by["BBC Health"]["everything_per_day"]
    assert not any("apnews.com" in u or "reuters.com" in u for s in cfg["sources"] for u in s["urls"])
    assert all(s.get("kind", "industry") in kinds for s in cfg["sources"])
    assert all("news.google.com" not in u for s in cfg["sources"] for u in s["urls"])
    keep = cfg["settings"]["kind_keep_days"]
    assert keep["general"] < cfg["settings"]["other_keep_days"] < keep["local"]


def test_one_picture_per_story_from_the_feed():
    rss = """<?xml version="1.0"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>t</title>
<item><title>BBC story</title><link>https://www.bbc.co.uk/news/articles/x</link><description>The verdict.</description>
<media:thumbnail width="240" height="135" url="https://ichef.bbci.co.uk/ace/standard/240/cpsprodpb/abc/live/1.jpg"/></item>
<item><title>Times story</title><link>https://www.nytimes.com/2026/11/24/a.html</link><description>Text</description>
<media:content height="1050" medium="image" url="https://static01.nyt.com/images/2026/11/24/a.jpg" width="1050"/></item>
<item><title>Inline picture</title><link>https://www.atlasobscura.com/x</link><description>&lt;img src="https://feeds.feedburner.com/~r/x/~4/abc" height="1" width="1"/&gt;&lt;img src="https://img.atlasobscura.com/a.jpg" width="600"/&gt; A tiny museum.</description></item>
<item><title>Not https</title><link>https://www.atlasobscura.com/y</link><description>&lt;img src="http://img.example.com/a.jpg"/&gt; Text.</description></item>
<item><title>No picture</title><link>https://www.npr.org/x</link><description>Just text.</description></item>
</channel></rss>"""
    got = {i["title"]: i.get("img") for i in news.parse_feed(rss, "X", datetime(2026, 11, 25, tzinfo=timezone.utc))}
    assert got["BBC story"] == "https://ichef.bbci.co.uk/ace/standard/800/cpsprodpb/abc/live/1.jpg"     # a sharper copy
    assert got["Times story"] == "https://static01.nyt.com/images/2026/11/24/a.jpg"
    assert got["Inline picture"] == "https://img.atlasobscura.com/a.jpg"                          # not the tracking pixel
    assert got["Not https"] is None and got["No picture"] is None
    wiki = news.parse_feed(WIKI.replace('&lt;img alt="" src="//x"/&gt;', '&lt;img alt="" src="//upload.wikimedia.org/a/250px-Shark.jpg" '
                                         'srcset="//upload.wikimedia.org/a/330px-Shark.jpg 1.5x, //upload.wikimedia.org/a/500px-Shark.jpg 2x" width="250" height="160" data-file-width="1200"/&gt;'),
                           "W", datetime(2026, 11, 25, tzinfo=timezone.utc), style="wikipedia")
    assert wiki[0]["img"] == "https://upload.wikimedia.org/a/960px-Shark.jpg"                  # a standard size the original can fill
    assert wiki[0]["title"] == "great white shark" and "<" not in wiki[0]["summary"]


def test_stored_stories_follow_an_outlet_to_its_new_kind(tmp_path, monkeypatch):
    now = datetime(2026, 11, 25, 12, tzinfo=timezone.utc)
    cfg = {"settings": {}, "kinds": {"science": "Science", "light": "Light reading"},
           "sources": [{"name": "Atlas Obscura", "kind": "light", "home": "https://www.atlasobscura.com", "urls": ["https://www.atlasobscura.com/feeds/latest"]}]}
    monkeypatch.setattr(build_news, "load_yaml", lambda name: cfg if name == "news.yaml" else {})
    monkeypatch.setattr(build_news, "DATA", tmp_path / "data")
    monkeypatch.setattr(build_news, "CACHE", tmp_path / "cache")
    (tmp_path / "data").mkdir(); (tmp_path / "cache").mkdir()
    old = {"items": [{"id": "a1", "title": "A tiny museum of paper clips", "link": "https://www.atlasobscura.com/places/clips",
                      "source": "Atlas Obscura", "kind": "science", "date": "2026-11-24T10:00:00Z", "summary": "Clips."}]}
    (tmp_path / "data" / "news.json").write_text(__import__("json").dumps(old))
    http = Http(transport=lambda m, u, p: (404, "gone"), sleep=lambda s: None, retries=0)
    out = build_news.run(http, now=now)
    assert [i["kind"] for i in out["items"]] == ["light"]


def test_pictures_are_phone_sized_and_show_art_is_dropped():
    from pipeline.news import resize_image as r
    assert r("https://npr.brightspotcdn.com/dims3/default/strip/false/crop/5712x4284+0+0/resize/5712x4284!/?url=x").endswith("/resize/800/?url=x")
    assert r("https://cdn.mos.cms.futurecdn.net/abc-1920-80.jpg").endswith("abc-970-80.jpg")
    assert r("https://cdn.mos.cms.futurecdn.net/abc-1920-80.png").endswith("abc-650-80.png")          # PNGs smaller still
    assert r("https://kffhealthnews.org/wp-content/uploads/2026/11/a.jpg") == "https://kffhealthnews.org/wp-content/uploads/2026/11/a.jpg?w=1024"
    assert r("https://www.nasa.gov/wp-content/uploads/x.jpg?w=2048") == "https://www.nasa.gov/wp-content/uploads/x.jpg?w=1024"
    assert r("https://www.statnews.com/wp-content/uploads/2026/11/a-1024x576.jpg").endswith("a-1024x576.jpg")
    u = "https://static01.nyt.com/images/2026/11/24/a.jpg"
    assert r(r(u)) == r(u) == u                                       # unchanged, and safe to apply twice
    eps = [{"title": f"Episode {k}", "img": "https://image.simplecastcdn.com/show-art.png"} for k in range(5)]
    eps[0]["img"] = "https://image.simplecastcdn.com/episode-0.png"
    build_news.drop_shared_images(eps)
    assert [e.get("img") for e in eps] == ["https://image.simplecastcdn.com/episode-0.png", None, None, None, None]


def test_business_news_keeps_its_deals():
    assert "business" in build_news.DEAL_KINDS and "industry" in build_news.DEAL_KINDS
    assert "light" not in build_news.DEAL_KINDS


def test_a_lowered_daily_limit_trims_stored_stories(tmp_path, monkeypatch):
    now = datetime(2026, 11, 25, 12, tzinfo=timezone.utc)
    cfg = {"settings": {}, "kinds": {"health": "Health"},
           "sources": [{"name": "BBC Health", "kind": "health", "max_per_day": 2, "home": "https://www.bbc.com",
                        "link_domains": ["bbc.co.uk"], "urls": ["https://feeds.bbci.co.uk/news/health/rss.xml"]}]}
    monkeypatch.setattr(build_news, "load_yaml", lambda name: cfg if name == "news.yaml" else {})
    monkeypatch.setattr(build_news, "DATA", tmp_path / "data")
    monkeypatch.setattr(build_news, "CACHE", tmp_path / "cache")
    (tmp_path / "data").mkdir(); (tmp_path / "cache").mkdir()
    old = {"items": [{"id": f"b{k}", "title": f"Health story number {k}", "link": f"https://www.bbc.co.uk/news/articles/{k}",
                      "source": "BBC Health", "kind": "health", "date": f"2026-11-24T{10 + k:02d}:00:00Z", "summary": "S."} for k in range(5)]}
    (tmp_path / "data" / "news.json").write_text(__import__("json").dumps(old))
    out = build_news.run(Http(transport=lambda m, u, p: (404, "gone"), sleep=lambda s: None, retries=0), now=now)
    assert sorted(i["id"] for i in out["items"]) == ["b3", "b4"]          # the newest two of that day


def test_death_notices_and_how_widely_they_were_covered():
    from pipeline import news as N
    assert N.is_obituary("Andy Taylor, Duran Duran’s ‘Live-Wire’ Guitarist, Dies at 65")
    assert N.is_obituary("Strobe Talbott, Journalist Who Joined Clinton’s State Department, Has Died")
    assert N.is_obituary("Andrew Ramage Has Died. He Found Receipts for the ‘World’s First Millionaire.’")
    assert N.is_obituary("Veteran Nigerian Nollywood actor Pete Edochie dies aged 79")
    assert N.is_obituary("Karen Lansdale (1952-2026)")
    assert N.is_obituary("A headline without the words", "https://www.nytimes.com/2026/11/24/arts/pierre-bellocq-dead.html")
    for t in ["The Penny Is Dead. Now It’s Official.", "Third patient has died in outbreak, officials say",
              "Early Sepsis Interventions Didn't Reduce Risk of Death", "Europe’s earliest farmers offered milk to their dead"]:
        assert not N.is_obituary(t), t
    assert N.obit_name("Veteran Nigerian Nollywood actor Pete Edochie dies aged 79") == ["Pete", "Edochie"]
    assert N.obit_name("Donald Hooton Sr., Who Crusaded Against Steroids in Sports, Has Died") == ["Donald", "Hooton"]
    group_of = {"New York Times": "nyt", "New York Times Business": "nyt"}
    heads = [
        {"date": "2026-11-26T10:00:00Z", "title": "Andy Taylor, Duran Duran’s ‘Live-Wire’ Guitarist, Dies at 65", "source": "New York Times"},
        {"date": "2026-11-26T11:00:00Z", "title": "Andy Taylor, guitarist of new wave icons Duran Duran, dies at 65", "source": "NPR News"},
        {"date": "2026-11-26T12:00:00Z", "title": "Remembering Andy Taylor’s riffs", "source": "New York Times Business"},   # same publisher
        {"date": "2026-11-20T12:00:00Z", "title": "Former President Jimmy Carter Dies at 100", "source": "New York Times"},
        {"date": "2026-11-20T13:00:00Z", "title": "Jimmy Carter, 39th U.S. president, dies at 100", "source": "NPR News"},
        {"date": "2026-11-20T14:00:00Z", "title": "Jimmy Carter: Former US president dies aged 100", "source": "BBC News"},
        {"date": "2026-11-20T15:00:00Z", "title": "Jimmy Carter, the 39th President, Has Died", "source": "Wall Street Journal"},
    ]
    items = [dict(h, id=str(k)) for k, h in enumerate(heads)]
    assert N.mark_obituaries(items, heads, group_of) == 6
    assert items[0]["obit"] == {"n": 2}                         # NYT and NPR: two publishers
    assert items[3]["obit"]["n"] == 4 and items[3]["obit"]["hi"]   # everyone, and high office
    assert "obit" not in items[2]


def test_bylines():
    feed = """<?xml version="1.0"?><rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>T</title>
    <item><title>One</title><link>https://a.test/1</link><dc:creator>By Jane Doe and John Roe</dc:creator></item>
    <item><title>Two</title><link>https://a.test/2</link><author>desk@a.test (Beth Mole)</author></item>
    <item><title>Three</title><link>https://a.test/3</link><dc:creator>Wire Staff</dc:creator></item>
    <item><title>Four</title><link>https://a.test/4</link></item></channel></rss>"""
    got = {i["title"]: i.get("by") for i in news.parse_feed(feed, "Wire", NOW)}
    assert got == {"One": ["Jane Doe", "John Roe"], "Two": ["Beth Mole"], "Three": None, "Four": None}
    assert news.byline({"author": "Ingrid Fadelli, Phys.org"}, "Phys.org") == ["Ingrid Fadelli"]
    assert news.byline({"author": "The Associated Press"}, "AP") == [] == news.byline({"author": "WNYC Studios"}, "Science Friday")
    assert news.byline({"authors": [{"name": f"Ann Person{c}"} for c in "abcd"]}, "X") == ["Ann Persona", "Ann Personb", "Ann Personc"]


def test_independent_sources():
    def it(i, source, title="Gut microbes tied to faster healing after knee surgery", summary="", via=""):
        x = {"id": f"s{i}", "title": title, "source": source, "date": "2026-11-22T10:00:00Z", "summary": summary, "link": f"https://x.test/{i}"}
        if via:
            x["via"] = via
        return x
    group_of = {"NPR News": "npr", "NPR Health": "npr", "Medical Xpress Radiology": "sciencex", "Phys.org": "sciencex"}
    releases = frozenset({"sciencex", "ScienceDaily"})
    release = "Researchers at the University of Somewhere found that patients whose gut bacteria were more varied healed faster after knee replacement surgery."
    items = [it(1, "ScienceDaily", summary=release), it(2, "Medical Xpress Radiology", summary=release + " More."),
             it(3, "NPR Health", "Your gut bacteria may speed healing after knee surgery"), it(4, "NPR News", "Knee surgery healing linked to gut microbes"),
             it(5, "STAT", "Microbiome diversity and knee surgery healing: a new study"),
             it(6, "Live Science", "Why gut microbes might help knees heal after surgery", via="The Conversation"),
             it(7, "The Conversation", "How gut microbes help knees heal after surgery")]
    lin = news.lineage(items, group_of, releases)
    by = {tuple(g["sources"]): g["why"] for g in lin}
    assert len(lin) == 4
    assert by[("Medical Xpress Radiology", "ScienceDaily")] == ["the same press release"]
    assert by[("NPR Health", "NPR News")] == ["one newsroom"]
    assert by[("Live Science", "The Conversation")] == ["republished from The Conversation"] and by[("STAT",)] == []
    # two wire copies under different mastheads are one story; the same words without the marker too
    wire = [it(1, "NPR News", "Senate passes the budget", via="Associated Press"), it(2, "BBC News", "US Senate passes budget bill", via="Associated Press"),
            it(3, "WSJ Markets", "Budget passes Senate; markets shrug")]
    assert len(news.lineage(wire, group_of)) == 2
    same = [it(1, "KFF Health News", summary="A long story about hospital prices " * 4), it(2, "CBS", summary="A long story about hospital prices " * 4)]
    assert news.lineage(same)[0]["why"] == ["the same text"]
    # top stories count independent sources: two copies of one release aren't two outlets
    stories = news.top_stories(items[:2], NOW, group_of=group_of, releases=releases)
    assert stories == []
    stories = news.top_stories(items, NOW, group_of=group_of, releases=releases)
    assert stories[0]["n"] == 4 and len(stories[0]["sources"]) == 7 and len(stories[0]["copies"]) == 3


def test_origin_in():
    assert news.origin_in({"author": "Associated Press"}, "") == "Associated Press"
    assert news.origin_in({}, "WASHINGTON (AP) — The Senate voted on Tuesday") == "Associated Press"
    assert news.origin_in({}, "<p>Text.</p><p>This article is republished from <a href='x'>The Conversation</a> under a Creative Commons license.</p>") == "The Conversation"
    assert news.origin_in({}, "This story was originally published by KFF Health News.") == "KFF Health News"
    assert news.origin_in({"author": "Jane Doe"}, "A plain summary about AP courses (AP Biology).") == ""


# ── Local, and one outlet's re-worded headlines ────────────────────────────
def test_local_places_topics_and_opinion():
    from pipeline.common import load_base
    L = news.compile_local(load_base("news.yaml")["local"])
    tag = lambda t, link="https://nevadacurrent.com/2026/11/20/x/": news.tag_local({"title": t, "summary": "", "link": link}, L)
    assert tag("Washoe County commissioners approve new homeless shelter budget") == (["nv_gov", "nv_housing"], "reno")
    cats, place = tag("Lombardo's veto hurts renters", "https://nevadacurrent.com/commentary/lombardo-veto/")
    assert "nv_opinion" in cats and place == ""                                         # statewide: no place
    assert tag("Incline Village crews clear snow from Tahoe roads")[1] == "tahoe"
    assert tag("Reno and Lake Tahoe share snowplows")[1] == "reno"                       # both: Reno first
    assert tag("Truckee Meadows water rates rise")[1] == "reno" and tag("Truckee council debates parking")[1] == "tahoe"
    assert tag("OPINION: A better way to fund schools")[0][-1] == "nv_opinion"
    assert tag("Commentary: Democrats swept Nevada. Now protect all workers.")[0][-1] == "nv_opinion"
    assert "nv_opinion" not in tag("Letter carriers rally in Reno")[0] and "nv_env" not in tag("US economy heats up on AI investment")[0]
    assert tag("Tennessee redraws its congressional maps")[1] == ""                      # another state's story
    assert "nv_culture" not in tag("Artificial intelligence and the article that started it")[0]   # whole words: not "art"
    assert tag("Decision sparks outrage in the capital")[1] == ""                        # "sparks" isn't the city


def test_reno_and_tahoe_outlets_in_the_config():
    from pipeline.common import load_base
    cfg = load_base("news.yaml")
    src = {s["name"]: s for s in cfg["sources"]}
    assert cfg["kinds"]["local"] == "Reno & Tahoe" and cfg["local"]["tahoe_per_day"] == 1 and set(cfg["local"]["places"]) == {"reno", "tahoe"}
    assert {n for n, s in src.items() if s.get("kind") == "local"} == {"Nevada Current", "Sierra Nevada Ally", "CalMatters", "High Country News"}
    assert not {"Nevada Public Radio", "Local News Matters", "Renown Health"} & set(src)     # Las Vegas and wine country out; Renown's terms need consent
    hcn = src["High Country News"]
    need, skip = re.compile(hcn["require"], re.I), re.compile(hcn["skip"], re.I)
    assert hcn["max_per_day"] == 1 and hcn["no_pictures"] and hcn["credit_writers"]             # the West, only what reaches Reno and Tahoe
    assert need.search("Drought on the Great Basin tests ranchers") and need.search("A Truckee River water deal")
    assert need.search("Nevada voters approve a ballot measure") and not need.search("Wolves return to Colorado")
    assert skip.search("Lake Mead hits a new low") and skip.search("southern Nevada solar farms")
    cur = re.compile(src["Nevada Current"]["require"], re.I)
    assert cur.search("Washoe County approves shelter budget") and cur.search("Sparks council weighs rent rules") and cur.search("Lake Tahoe clarity")
    assert not cur.search("Las Vegas casino workers strike") and not cur.search("Decision sparks outrage in Henderson")
    assert not cur.search("This story was originally published by Stateline")         # Stateline isn't the Tahoe town here
    cal = src["CalMatters"]
    need = re.compile(cal["require"], re.I)
    assert cal["place"] == "tahoe" and need.search("Lake Tahoe clarity fund shifts") and need.search("Truckee housing")
    assert not need.search("L.A. Unified superintendent resigns") and not need.search("Napa vintners brace for tariffs")


def test_world_outlets_stateline_and_the_conversations_sections():
    from pipeline.common import load_base
    cfg = load_base("news.yaml")
    src = {s["name"]: s for s in cfg["sources"]}
    st = src["Stateline"]
    conv = [src[n] for n in ("The Conversation", "The Conversation Politics", "The Conversation Economy")]
    assert "The Guardian" not in src                    # its site turns the news job away
    assert st["kind"] == "general" and st["credit_writers"] and st["no_pictures"] and st["group"] == src["Nevada Current"]["group"]
    assert [c["kind"] for c in conv] == ["health", "general", "business"] and all(c["credit_writers"] for c in conv)
    assert len({c["group"] for c in conv}) == 1
    # an article republished from The Conversation counts once with any of its sections
    group_of = {s["name"]: s.get("group", s["name"]) for s in cfg["sources"]}
    items = [{"id": "a", "title": "Why the Senate's filibuster fight matters", "source": "The Conversation Politics", "summary": ""},
             {"id": "b", "title": "What the filibuster fight means", "source": "NPR News", "summary": "", "via": "The Conversation"}]
    assert len(news.lineage(items, group_of)) == 1


def test_an_outlets_place_comes_first_and_tahoe_is_one_a_day(tmp_path, monkeypatch):
    now = datetime(2026, 11, 25, 12, tzinfo=timezone.utc)
    cfg = {"settings": {}, "kinds": {"local": "Reno & Tahoe"},
           "local": {"kinds": ["local"], "tahoe_per_day": 1, "places": {"reno": ["Reno"], "tahoe": ["Tahoe", "Truckee"]}, "topics": {}},
           "sources": [{"name": "Cal", "kind": "local", "place": "tahoe", "home": "https://calmatters.org", "urls": ["https://x.test/feed"]},
                       {"name": "Ally", "kind": "local", "home": "https://sierranevadaally.org", "urls": ["https://y.test/feed"]}]}
    monkeypatch.setattr(build_news, "load_yaml", lambda name: cfg if name == "news.yaml" else {})
    monkeypatch.setattr(build_news, "DATA", tmp_path / "data")
    monkeypatch.setattr(build_news, "CACHE", tmp_path / "cache")
    (tmp_path / "data").mkdir(); (tmp_path / "cache").mkdir()
    it = lambda i, src, t, d, s="S.": {"id": i, "title": t, "link": f"https://{'calmatters.org' if src == 'Cal' else 'sierranevadaally.org'}/2026/11/{i}/",
                                     "source": src, "kind": "local", "date": d, "summary": s}
    old = {"items": [it("c1", "Cal", "Reno firm buys a Tahoe marina", "2026-11-24T10:00:00Z"),            # the outlet's place: Tahoe
                     it("a1", "Ally", "Truckee crews ready snowplows", "2026-11-24T11:00:00Z", "A longer summary of the snowplow story."),
                     it("a2", "Ally", "Reno council approves budget", "2026-11-24T12:00:00Z"),
                     it("a3", "Ally", "Tahoe beaches close for the winter", "2026-11-23T12:00:00Z")]}
    (tmp_path / "data" / "news.json").write_text(__import__("json").dumps(old))
    out = build_news.run(Http(transport=lambda m, u, p: (404, "gone"), sleep=lambda s: None, retries=0), now=now)
    assert {i["id"]: i.get("place") for i in out["items"]} == {"a1": "tahoe", "a2": "reno", "a3": "tahoe"}   # one Tahoe story a day: the fuller


def test_near_duplicates_from_one_outlet():
    T = lambda i, t, src="BBC News", d="2026-11-26T10:00:00Z": {"id": i, "title": t, "source": src, "date": d}
    items = [T("a", "Zelensky criticises 'strange' Trump-Putin friendship in BBC interview", d="2026-11-26T22:06:20Z"),
             T("b", "Zelensky questions 'strange' Trump-Putin friendship in BBC interview", d="2026-11-26T22:49:27Z"),
             T("c", "Stocks rise as Fed signals rate cut ahead this week", "WSJ"),
             T("d", "Stocks fall as Fed signals rate cut ahead this week", "WSJ", "2026-11-26T11:00:00Z"),
             T("e", "Smith wins primary for Nevada governor in tight race", "NYT"),
             T("f", "Jones wins primary for Nevada governor in tight race", "NYT", "2026-11-26T11:00:00Z"),
             T("g", "Zelensky criticises 'strange' Trump-Putin friendship in BBC interview", "NPR News")]
    assert news.near_duplicates(items, {}) == {"a"}                     # the older; opposites, names and other outlets stay
    items.append(T("h", "Zelensky questions 'strange' Trump-Putin friendship in BBC interview", d="2026-11-29T10:00:00Z"))
    assert news.near_duplicates(items, {}) == {"a"}                     # three days apart: not merged


def test_filler_rules_in_the_config():
    from pipeline.common import load_base
    cfg = load_base("news.yaml")
    src = {s["name"]: s for s in cfg["sources"]}
    assert not {"Popular Science", "MedTech Dive", "Healthcare Dive"} & set(src)   # Light reading gone; the Dives' terms don't allow it
    nyt = re.compile(src["New York Times"]["skip"], re.I)
    assert nyt.search("https://www.nytimes.com/2026/11/26/dining/leftovers.html How to Use Your Leftovers")
    assert not nyt.search("https://www.nytimes.com/2026/11/26/us/storm-power.html Storm leaves half a million without power")
    assert re.compile(src["Space.com"]["skip"], re.I).search("x On this day in space! Nov. 26, 2011")


def test_link_only_outlets_keep_just_headline_byline_and_link():
    it = {"title": "State of Nevada: housing", "link": "https://knpr.org/x", "summary": "Long description", "img": "https://knpr.org/a.jpg",
          "audio": "https://knpr.org/a.mp3", "duration": 30, "by": ["Joe Schoenmann"]}
    assert build_news.headline_only(it) == {"title": "State of Nevada: housing", "link": "https://knpr.org/x", "summary": "", "by": ["Joe Schoenmann"]}
    from pipeline.common import load_base
    src = {s["name"]: s for s in load_base("news.yaml")["sources"]}
    assert "Renown Health" not in src and not src["CalMatters"].get("link_only")     # Renown is linked, not shown


def test_link_only_and_no_pictures_when_fetched():
    feed = """<?xml version="1.0"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>t</title>
      <item><title>Rundown: Lake Mead and CCSD</title><link>https://radio.test/ep1</link><pubDate>Sun, 22 Nov 2026 10:00:00 GMT</pubDate>
        <description>A long description of the episode, with what was said.</description>
        <media:content url="https://x.brightspotcdn.com/a.jpg" medium="image"/>
        <enclosure url="https://radio.test/a.mp3" type="audio/mpeg" length="1"/></item>
    </channel></rss>"""
    http = Http(transport=lambda m, u, p: (200, feed), sleep=lambda s: None, retries=1)
    plain, _ = build_news.fetch_source(http, {"name": "R", "urls": ["https://radio.test/feed"]}, NOW)
    assert plain[0]["summary"] and plain[0].get("img") and plain[0].get("audio")
    (lo,), _ = build_news.fetch_source(http, {"name": "R", "link_only": True, "urls": ["https://radio.test/feed"]}, NOW)
    assert lo["title"] == "Rundown: Lake Mead and CCSD" and lo["link"] == "https://radio.test/ep1"
    assert not lo["summary"] and not lo.get("img") and not lo.get("audio")
    (npic,), st = build_news.fetch_source(http, {"name": "R", "no_pictures": True, "urls": ["https://radio.test/feed"]}, NOW)
    assert npic["summary"] and not npic.get("img") and npic.get("audio")
    assert "credit" not in st
    _, st = build_news.fetch_source(http, {"name": "R", "credit_writers": True, "urls": ["https://radio.test/feed"]}, NOW)
    assert st["credit"] is True                     # the app shows this outlet's bylines
    from pipeline.common import load_base
    src = {s["name"]: s for s in load_base("news.yaml")["sources"]}
    assert src["CalMatters"]["no_pictures"] and not src["CalMatters"].get("link_only")
    credit = {n for n, s in src.items() if s.get("credit_writers")}
    assert {"The Conversation", "KFF Health News", "Nevada Current"} <= credit and "New York Times" not in credit


NEWSROOM = """<html><body><nav><a href="/about/newsroom/featured">Featured News</a><a href="/about/newsroom?pg=2">Next</a></nav>
<ul><li><a href="/about/newsroom/renown-health-becomes-first-in-northern-nevada-to-offer-car-t-cell-therapy"><img alt="">
<span>Renown Health Becomes First in Northern Nevada to Offer CAR T-Cell Therapy</span></a></li>
<li><a href="https://www.renown.org/about/newsroom/renown-announces-new-cancer-tower?utm_source=x">Read More About Renown Announces New Cancer Tower &amp; Expansion</a></li>
<li><a href="https://elsewhere.example/about/newsroom/not-ours-at-all-today">Someone Else's Story About Something Here</a></li>
<li><a href="/blog/measles">Measles Is Spreading Again: What to Know?</a></li>
<li><a href="/about/newsroom/renown-opens-roseview-cancer-tower"><img alt=""></a><h3>Renown Opens Roseview Cancer Tower</h3></li></ul>
<script>self.__next_f.push([1,"{\\"href\\":\\"/about/newsroom/renown-crisis-care-center-marks-one-year\\",\\"title\\":\\"x\\"}"])</script></body></html>"""


def test_listing_pages_give_headlines_links_and_their_own_dates():
    items = news.parse_listing(NEWSROOM, "https://www.renown.org/about/newsroom", "Renown Health", r"^/about/newsroom/[a-z0-9-]+/?$", NOW)
    scanned = news.parse_listing(NEWSROOM, "https://www.renown.org/about/newsroom", "Renown Health", r"^/about/newsroom/[a-z0-9-]+/?$", NOW,
                                 scan=r"/about/newsroom/[a-z0-9-]{8,}")
    assert {i["link"].split("/")[-1] for i in scanned} - {i["link"].split("/")[-1] for i in items} == {"renown-crisis-care-center-marks-one-year"}
    by = {i["link"].split("/")[-1]: i["title"] for i in items}
    assert by == {"featured": "Featured News",                     # a section: dropped once its page is read
                  "renown-health-becomes-first-in-northern-nevada-to-offer-car-t-cell-therapy": "Renown Health Becomes First in Northern Nevada to Offer CAR T-Cell Therapy",
                  "renown-announces-new-cancer-tower": "Renown Announces New Cancer Tower & Expansion",
                  "not-ours-at-all-today": "Someone Else's Story About Something Here",     # fetch_source drops other sites' links
                  "renown-opens-roseview-cancer-tower": ""}                     # a picture only: the page gives the headline
    assert news.page_title('<meta property="og:title" content="New Tower Opens Downtown | Renown Health"><h1> </h1>') == "New Tower Opens Downtown"
    assert news.page_title("<h1 class='x'>Renown <em>Opens</em> a Tower</h1>") == "Renown Opens a Tower"
    page = lambda body: f"<html><head>{body}</head><body><h1>T</h1><p>By Renown</p></body></html>"
    assert news.page_date(page('<meta property="article:published_time" content="2026-11-21T18:01:05Z">'), NOW).isoformat().startswith("2026-11-21T18:01")
    assert news.page_date(page('<script type="application/ld+json">{"datePublished": "2026-10-02T09:00:00-07:00"}</script>'), NOW).day == 2
    assert news.page_date("<h1>Title</h1><p>Published: <b>November 20, 2026</b></p>", NOW).date().isoformat() == "2026-11-20"
    assert news.page_date("<h1>Title</h1><p>No date here, and 2031 isn't one</p>", NOW) is None
    assert news.page_date('<meta name="date" content="2031-01-01"><h1>x</h1>', NOW) is None        # the future: not a publish date


def test_listing_source_reads_each_story_page_once():
    pages = {"https://www.renown.org/about/newsroom": NEWSROOM,
             "https://www.renown.org/about/newsroom/renown-health-becomes-first-in-northern-nevada-to-offer-car-t-cell-therapy":
                 '<meta property="article:published_time" content="2026-11-20T18:00:00Z"><h1>x</h1>',
             "https://www.renown.org/about/newsroom/renown-announces-new-cancer-tower": "<h1>x</h1><p>November 21, 2026</p>",
             "https://www.renown.org/about/newsroom/featured": "<h1>Featured News</h1>",
             "https://www.renown.org/about/newsroom/renown-opens-roseview-cancer-tower":
                 "<h1>Renown Opens the Roseview Cancer Tower Today</h1><p>Published: November 22, 2026</p>"}
    asked = []
    http = Http(transport=lambda m, u, p: (asked.append(u), (200, pages[u]) if u in pages else (404, ""))[1], sleep=lambda s: None, retries=1)
    src = {"name": "Renown Health", "kind": "local", "link_only": True, "style": "listing", "links": r"^/about/newsroom/[a-z0-9-]+/?$",
           "home": "https://www.renown.org", "urls": ["https://www.renown.org/about/newsroom"]}
    dated = {}
    got, st = build_news.fetch_source(http, src, NOW, dated)
    assert st["ok"] and sorted((i["date"][:10], i["title"]) for i in got) == [
        ("2026-11-20", "Renown Health Becomes First in Northern Nevada to Offer CAR T-Cell Therapy"),
        ("2026-11-21", "Renown Announces New Cancer Tower & Expansion"),
        ("2026-11-22", "Renown Opens the Roseview Cancer Tower Today")]       # a picture-only link: the page's headline
    assert all(i["summary"] == "" and "img" not in i for i in got)
    asked.clear()
    got2, _ = build_news.fetch_source(http, src, NOW, dated)
    assert asked == ["https://www.renown.org/about/newsroom"] and [i["date"] for i in got2] == [i["date"] for i in got]
    one = {}                                     # a page budget of one: the rest wait for the next run
    got3, _ = build_news.fetch_source(http, {**src, "pages_per_run": 1}, NOW, one)
    assert len(one) == 1 and len(got3) <= 1
    old = {k: v["d"] for k, v in dated.items()}  # dates kept before headlines were still count
    got4, _ = build_news.fetch_source(http, src, NOW, old)
    assert len(got4) == 2 and {i["title"] for i in got4} <= {i["title"] for i in got}


def test_listing_from_a_sitemap_takes_recently_changed_stories():
    sm = """<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
      <url><loc>https://www.renown.org/about/newsroom/old-release-from-last-year-here</loc><lastmod>2025-06-10T14:07:13Z</lastmod></url>
      <url><loc>https://www.renown.org/about/newsroom/renown-announces-roseview-cancer-tower</loc><lastmod>2026-11-20T18:00:00.000Z</lastmod></url>
      <url><loc>https://www.renown.org/blog/measles-again</loc><lastmod>2026-11-21T18:00:00Z</lastmod></url></urlset>"""
    got = news.parse_listing(sm, "https://www.renown.org/sitemap.xml", "Renown Health", r"^/about/newsroom/[a-z0-9-]+/?$", NOW)
    assert [i["link"].split("/")[-1] for i in got] == ["renown-announces-roseview-cancer-tower"] and got[0]["title"] == ""


def test_detex_turns_arxiv_latex_into_text_and_leaves_money_alone():
    assert news.detex(r"$\mathsf{AC}^0 \not\subseteq \mathsf{BQAC}^0/\mathsf{qpoly}$ via Pauli") == "AC⁰ ⊈ BQAC⁰/qpoly via Pauli"
    assert news.detex(r"luminosity in galaxies at $z\sim2$") == "luminosity in galaxies at z~2"
    assert news.detex(r"$H_2$ in \emph{situ}, $10^{-3}$ and $\mathcal{O}(n\log n)$") == "H₂ in situ, 10⁻³ and O(n log n)"
    assert news.detex("Should I put $400,000 of my $1 million into an annuity?") == "Should I put $400,000 of my $1 million into an annuity?"
    assert news.detex("No TeX here") == "No TeX here"


def test_nature_publishing_line_is_not_the_summary():
    s = "Nature, Published online: 27 November 2026; doi:10.1038/d41586-026-03800-x Wernicke’s area is known for processing spoken words."
    assert news.clean_text(s) == "Wernicke’s area is known for processing spoken words."


def test_summary_cleanup():
    from pipeline.news import clean_summary, clean_text
    # a link's text and its punctuation: the removed tag leaves no space between them
    assert clean_text("at Planet <a href='x'>Money</a> , and how") == "at Planet Money, and how"
    assert clean_text("the ongoing <a>El Niño</a> . It's") == "the ongoing El Niño. It's"
    assert clean_text("Version .NET 8 and 0.5 mm, he said ... then") == "Version .NET 8 and 0.5 mm, he said ... then"
    # a Drupal byline and a release's dateline go; a feed's "null" is no summary
    assert clean_summary("tim.hodson Wed, 11/04/2026 - 16:18 Nov. 2, 2026 — Neurophet and RapidAI have partnered") == "Neurophet and RapidAI have partnered"
    assert clean_summary("tim.hodson Mon, 11/02/2026 - 14:28 Nov.2, 2026 – SimonMed has") == "SimonMed has"
    assert clean_summary("null") == "" and clean_summary(" None ") == ""
    # titles keep a leading date
    assert clean_text("Jan. 6, 2021 — the day the Capitol was stormed") == "Jan. 6, 2021 — the day the Capitol was stormed"


def test_entity_check_reads_the_whole_document():
    import pytest
    from xml.etree import ElementTree as ET
    from pipeline.news import check_xml
    from pipeline.pubmed import parse_articles
    padded = "<?xml version='1.0'?><!--" + "x" * 300_000 + "-->" + '<!DOCTYPE r [<!ENTITY a "aaaa">]><r>&a;</r>'
    with pytest.raises(ValueError):
        check_xml(padded)
    with pytest.raises(ET.ParseError):
        parse_articles(padded.replace("<r>&a;</r>", "<PubmedArticleSet/>"))
    assert check_xml("<rss><channel><title>ok</title></channel></rss>")


def _rss(items):
    body = "".join(f"<item><title>{t}</title><link>{l}</link><pubDate>Sun, 22 Nov 2026 1{n}:00:00 GMT</pubDate>"
                   f"<description>About {t}.</description></item>" for n, (t, l) in enumerate(items))
    return f"<?xml version='1.0'?><rss version='2.0'><channel><title>x</title>{body}</channel></rss>"


def test_deals_need_two_independent_outlets(tmp_path, monkeypatch):
    monkeypatch.setattr(build_news, "DATA", tmp_path / "data")
    monkeypatch.setattr(build_news, "CACHE", tmp_path / "cache")
    shop = r"gift guide|\bdeals\b|\bon sale\b|% off|black friday|sponsored"
    monkeypatch.setattr(build_news, "load_yaml", lambda name: {
        "settings": {"keep_days": 120},
        "kinds": {"industry": "Industry news", "general": "U.S. & world news", "science": "Science", "deals": "Deals"},
        "exclude": shop,
        "deals": {"match": r"\bdeals? on\b|\bbest .{0,40}deals\b|\bon sale\b|% off|black friday|\bfare sale\b",
                  "never": "sponsored", "days": 10, "min_outlets": 2,
                  "links": [{"label": "REI deals", "url": "https://www.rei.com/h/deals"}, {"label": "Bad", "url": "javascript:alert(1)"}]},
        "sources": [
            {"name": "Daily", "kind": "general", "home": "https://daily.test", "urls": ["https://daily.test/feed"]},
            {"name": "Sky", "kind": "science", "home": "https://sky.test", "urls": ["https://sky.test/feed"]},
            {"name": "Trade", "kind": "business", "home": "https://trade.test", "urls": ["https://trade.test/feed"]},
        ],
    })
    pages = {
        "https://daily.test/feed": _rss([("Best Black Friday telescope deals on Celestron and Unistellar", "https://daily.test/a"),
                                         ("Southwest fare sale: one-way fares from $49 this week", "https://daily.test/b"),
                                         ("Leaders sign trade deals in Tokyo", "https://daily.test/c"),
                                         ("Sponsored: 30% off mattresses", "https://daily.test/d")]),
        "https://sky.test/feed": _rss([("Black Friday telescope deals: Celestron and Unistellar on sale", "https://sky.test/a"),
                                       ("Webb spots a new exoplanet", "https://sky.test/b")]),
        "https://trade.test/feed": _rss([("Retailers brace for Black Friday deals as shoppers pull back", "https://trade.test/a")]),
    }
    http = Http(transport=lambda m, u, p: (200, pages[u]) if u in pages else (404, ""), sleep=lambda s: None, retries=1)
    out = build_news.run(http, NOW)
    by = {i["title"]: i for i in out["items"]}
    # two outlets ran the telescope deal: Deals cards, one story between them
    a, b = by["Best Black Friday telescope deals on Celestron and Unistellar"], by["Black Friday telescope deals: Celestron and Unistellar on sale"]
    assert a["kind"] == b["kind"] == "deals" and a["story"] == b["story"]
    assert out["top_stories"]["deals"] and out["top_stories"]["deals"][0]["n"] == 2
    # one outlet's fare sale: not a card (yet); a trade deal and a sponsored post stay out as before
    assert "Southwest fare sale: one-way fares from $49 this week" not in by
    assert "Leaders sign trade deals in Tokyo" not in by and "Sponsored: 30% off mattresses" not in by
    # business news isn't read for deals; other news is untouched
    assert by["Retailers brace for Black Friday deals as shoppers pull back"]["kind"] == "business"
    assert by["Webb spots a new exoplanet"]["kind"] == "science" and "story" not in by["Webb spots a new exoplanet"]
    assert out["deals"]["links"] == [{"label": "REI deals", "url": "https://www.rei.com/h/deals"}]


def test_a_deal_counts_when_another_outlet_reports_it_as_news(tmp_path, monkeypatch):
    monkeypatch.setattr(build_news, "DATA", tmp_path / "data")
    monkeypatch.setattr(build_news, "CACHE", tmp_path / "cache")
    monkeypatch.setattr(build_news, "load_yaml", lambda name: {
        "settings": {"keep_days": 120},
        "kinds": {"general": "U.S. & world news", "deals": "Deals"},
        "exclude": r"\bon sale\b|% off|black friday",
        "deals": {"match": r"\bon sale\b|% off|\bfare sale\b", "days": 10, "min_outlets": 2},
        "sources": [
            {"name": "Daily", "kind": "general", "home": "https://daily.test", "urls": ["https://daily.test/feed"]},
            {"name": "Wire", "kind": "general", "home": "https://wire.test", "urls": ["https://wire.test/feed"]},
        ],
    })
    pages = {"https://daily.test/feed": _rss([("Southwest fare sale: one-way fares from $49 through February", "https://daily.test/a")]),
             "https://wire.test/feed": _rss([("Southwest cuts one-way fares to $49 through February", "https://wire.test/a")])}
    http = Http(transport=lambda m, u, p: (200, pages[u]) if u in pages else (404, ""), sleep=lambda s: None, retries=1)
    out = build_news.run(http, NOW)
    by = {i["title"]: i for i in out["items"]}
    deal = by["Southwest fare sale: one-way fares from $49 through February"]
    assert deal["kind"] == "deals" and deal["story"] == deal["id"]
    assert by["Southwest cuts one-way fares to $49 through February"]["kind"] == "general"      # the news stays news


def test_black_friday_alone_does_not_make_two_posts_one_deal():
    d = build_news.Deals({"deals": {"match": r"black friday(?: \S+){0,3} deals?", "days": 10, "min_outlets": 2}})
    now = NOW
    iso = lambda h: (now - timedelta(hours=h)).strftime("%Y-%m-%dT%H:%M:%SZ")
    items = [{"id": "a", "title": "The best Black Friday telescope deals", "source": "Sky Site", "date": iso(2), "kind": "deals"},
             {"id": "b", "title": "Black Friday drone deals worth grabbing", "source": "Gadget Site", "date": iso(3), "kind": "deals"},
             {"id": "c", "title": "Black Friday deals and sales hit a record, retailers say", "source": "Wire", "date": iso(4), "kind": "business"}]
    assert [i["id"] for i in d.keep(items, now, {}, frozenset())] == ["c"]


def test_meetings_carry_their_journals(monkeypatch):
    monkeypatch.setattr(build_news, "load_yaml", lambda name: {"meetings": [
        {"id": "rsna", "name": "RSNA", "start": "2026-11-29", "end": "2026-12-03", "match": "RSNA",
         "journals": ["Radiology", "Radiographics", 7]},
        {"id": "old", "name": "Old", "start": "2024-01-01", "end": "2024-01-02", "match": "Old"}]})
    got = build_news.load_meetings(NOW)
    assert [m["id"] for m in got] == ["rsna"] and got[0]["journals"] == ["Radiology", "Radiographics"]


def test_the_times_is_preferred_and_leads_top_stories():
    from pipeline.common import load_base
    src = {s["name"]: s for s in load_base("news.yaml")["sources"]}
    nyt = [src[n] for n in ("New York Times", "New York Times Business", "New York Times Health", "New York Times Science")]
    assert all(s.get("prefer") == 1 and s["everything_per_day"] >= 3 for s in nyt)
    assert not any(s.get("prefer") for n, s in src.items() if not n.startswith("New York Times"))
    T = lambda i, src, t, s: {"id": i, "title": t, "source": src, "date": "2026-11-22T10:00:00Z", "summary": s}
    items = [T("a", "BBC News", "Spain's conservatives win election as Sanchez loses power", "A long summary from the BBC about the vote and what comes next."),
             T("b", "New York Times", "Sanchez loses Spain election to conservatives", "Short.")]
    lead = lambda prefer: news.top_stories(items, NOW, prefer=prefer)[0]["title"]
    assert lead(None).startswith("Spain's") and lead({"New York Times": 1}).startswith("Sanchez")


def test_an_outlet_that_cant_be_read_carries_when_it_started(tmp_path, monkeypatch):
    cfg = {"settings": {}, "kinds": {"general": "U.S. & world news"},
           "sources": [{"name": "Gone", "kind": "general", "home": "https://gone.test", "urls": ["https://gone.test/feed"]}]}
    monkeypatch.setattr(build_news, "load_yaml", lambda name: cfg if name == "news.yaml" else {})
    monkeypatch.setattr(build_news, "DATA", tmp_path / "data")
    monkeypatch.setattr(build_news, "CACHE", tmp_path / "cache")
    (tmp_path / "data").mkdir(); (tmp_path / "cache").mkdir()
    http = Http(transport=lambda m, u, p: (404, "gone"), sleep=lambda s: None, retries=0)
    first = build_news.run(http, now=datetime(2026, 11, 28, 6, tzinfo=timezone.utc))
    assert first["sources"][0]["failing_since"] == "2026-11-28T06:00:00Z"
    later = build_news.run(http, now=datetime(2026, 11, 30, 6, tzinfo=timezone.utc))
    assert later["sources"][0]["failing_since"] == "2026-11-28T06:00:00Z"        # kept from the run it started
    ok = Http(transport=lambda m, u, p: (200, '<rss version="2.0"><channel><item><title>Back</title><link>https://gone.test/a</link>'
                                                 '<pubDate>Sun, 29 Nov 2026 10:00:00 GMT</pubDate></item></channel></rss>'), sleep=lambda s: None, retries=1)
    back = build_news.run(ok, now=datetime(2026, 11, 30, 12, tzinfo=timezone.utc))
    assert back["sources"][0]["ok"] and "failing_since" not in back["sources"][0]


def test_wsj_newsletter_digests_and_market_talk_roundups_are_dropped(tmp_path, monkeypatch):
    feed = """<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>
      <item><title>Americans Are More Exposed to the Stock Market Than Ever Before</title><link>https://www.wsj.com/finance/stocks/a-1</link>
        <pubDate>Sat, 28 Nov 2026 02:00:00 GMT</pubDate><description>A wave of investment in U.S. stock funds has continued.</description></item>
      <item><title>Americans Have More Riding on the Stock Market Than Ever</title><link>https://www.wsj.com/world/a-2</link>
        <pubDate>Sat, 28 Nov 2026 12:02:00 GMT</pubDate><description>Plus, a family feud as big as Texas hangs over Houston's NFL team.</description></item>
      <item><title>Energy &amp; Utilities Roundup: Market Talk</title><link>https://www.wsj.com/articles/energy-utilities-roundup-market-talk-3</link>
        <pubDate>Sat, 28 Nov 2026 13:00:00 GMT</pubDate><description>Find insight on oil futures and more.</description></item>
    </channel></rss>"""
    from pipeline.common import load_base
    srcs = {s["name"]: s for s in load_base("news.yaml")["sources"]}
    http = Http(transport=lambda m, u, p: (200, feed), sleep=lambda s: None, retries=1)
    for name in ("WSJ Markets", "WSJ Business", "Wall Street Journal"):
        got, _ = build_news.fetch_source(http, dict(srcs[name], urls=["https://feeds.test/wsj"], merge=False), NOW)
        assert [i["title"] for i in got] == ["Americans Are More Exposed to the Stock Market Than Ever Before"], name
    # and the ones stored before the rule are cleared on the next run
    cfg = {"settings": {}, "kinds": {"business": "Business"},
           "sources": [{"name": "WSJ Markets", "kind": "business", "home": "https://www.wsj.com", "skip_summary": "^Plus, ",
                        "urls": ["https://feeds.test/none"]}]}
    monkeypatch.setattr(build_news, "load_yaml", lambda n: cfg if n == "news.yaml" else {})
    monkeypatch.setattr(build_news, "DATA", tmp_path / "data")
    monkeypatch.setattr(build_news, "CACHE", tmp_path / "cache")
    (tmp_path / "data").mkdir(); (tmp_path / "cache").mkdir()
    old = {"items": [{"id": "d1", "title": "Digest", "link": "https://www.wsj.com/world/x", "source": "WSJ Markets", "kind": "business",
                      "date": "2026-11-22T12:00:00Z", "summary": "Plus, other news."},
                     {"id": "s1", "title": "Story", "link": "https://www.wsj.com/finance/y", "source": "WSJ Markets", "kind": "business",
                      "date": "2026-11-22T12:00:00Z", "summary": "What happened."}]}
    (tmp_path / "data" / "news.json").write_text(__import__("json").dumps(old))
    out = build_news.run(Http(transport=lambda m, u, p: (404, ""), sleep=lambda s: None, retries=0), NOW)
    assert [i["id"] for i in out["items"]] == ["s1"]


def test_newsletter_editions_and_roundups_are_dropped_but_their_stories_stay():
    from pipeline.common import load_base
    src = {s["name"]: s for s in load_base("news.yaml")["sources"]}
    def gone(name, link, title, summary=""):
        s = src[name]
        sk = re.compile(s["skip"], re.I) if s.get("skip") else None
        ss = re.compile(s["skip_summary"], re.I) if s.get("skip_summary") else None
        return bool((sk and sk.search(link + " " + title)) or (ss and ss.search(summary)))
    def letter(name, link, title, summary=""):
        what = link + " " + title + " \n" + summary
        return next((k for k, v in (src[name].get("newsletters") or {}).items() if re.search(v, what, re.I)), None)
    st = "https://www.statnews.com/2026/11/"
    for link, title, summary, which in [
            (st + "23/biotech-news-a-big-win-for-potential-dupixent-competitor-eczema-treatment/", "STAT+: A big win for a potential competitor", "", "The Readout"),
            (st + "30/health-news-why-its-so-hard-to-see-a-primary-care-doctor/", "Why it’s harder than ever to see a primary care doctor", "", "Morning Rounds"),
            (st + "24/alaskan-hospitals-using-ai-rsna-2026-peptides-health-tech/", "STAT+: Alaskan hospitals use AI", "In this edition of STAT Health Tech: …", "Health Tech"),
            (st + "30/rsna-in-30-seconds-ai-draft-reporting/", "STAT+: RSNA 2026: AI draft reporting", "Welcome to STAT's newsletter from RSNA", "Conference newsletter"),
            (st + "27/health-ai-conversation-starters-for-holidays-ai-prognosis/", "STAT+: Health AI conversation starters", "", "AI Prognosis")]:
        assert not gone("STAT", link, title, summary) and letter("STAT", link, title, summary) == which, title   # marked, then weighed
    assert gone("STAT", "https://www.statnews.com/pharmalot/2026/11/30/clinical-trials-trump/", "STAT+: Pharmalittle: We’re reading about trust in clinical trials")
    assert gone("STAT", st + "20/up-and-down-the-ladder-latest-comings-and-goings-jobs-2/", "STAT+: Up and down the ladder: The latest comings and goings")
    for link, title in [(st + "23/kymera-therapeutics-eczema-trial-success-potential-dupixent-rival/", "STAT+: Kymera reports eczema trial success"),
                        (st + "24/alaskan-hospitals-artificial-intelligence-bet-improve-stroke-care/", "How AI is offering new hope for stroke patients"),
                        ("https://www.statnews.com/pharmalot/2026/11/24/fda-cites-two-drugmakers/", "STAT+: FDA cites two drugmakers")]:
        assert not gone("STAT", link, title) and not letter("STAT", link, title), title       # the stories themselves are stories
    assert letter("Nature", "https://www.nature.com/articles/d1", "Daily briefing: A guide to the Riemann hypothesis") == "Daily briefing"
    assert gone("AuntMinnie", "https://www.auntminnie.com/x/week-in-review-rsna-2026", "Week in Review: RSNA 2026 | CT lowers mortality")
    assert gone("AuntMinnie Europe", "https://www.auntminnieeurope.com/y", "Week in Review: Theranostics access")
    assert not gone("AuntMinnie", "https://www.auntminnie.com/x/ct-lowers-mortality", "CT lowers mortality in long-term cancer survivors")
    assert gone("Nature", "https://www.nature.com/articles/d2", "Briefing Chat: Voyager 1 is now one light day from Earth")
    assert gone("MedPage Today", "https://www.medpagetoday.com/opinion/what-we-heard/123982", "What We Heard This Week")
    assert gone("MarketWatch", "https://www.marketwatch.com/story/x", "The warnings behind this week’s rally", "Also in Weekend Reads: Medicare tips")
    assert not gone("MarketWatch", "https://www.marketwatch.com/story/y", "Will stocks go up in December?", "What history shows.")
    assert gone("KFF Health News", "https://kffhealthnews.org/news/listen-kff-health-news-minute-2026/", "Listen to the Latest ‘KFF Health News Minute’")


def test_a_newsletter_shows_only_when_its_news_is_its_own():
    day = lambda d, h=12: f"2026-11-{d:02d}T{h:02d}:00:00Z"
    items = [
        {"id": "k", "source": "STAT", "date": day(23, 12), "title": "STAT+: Kymera Therapeutics reports mid-stage eczema trial success for would-be Dupixent rival",
         "summary": "Kymera Therapeutics announced on Monday that its experimental therapy effectively and safely treated eczema."},
        {"id": "kn", "source": "STAT", "date": day(23, 14), "newsletter": "The Readout", "title": "STAT+: A big win for a potential competitor for Dupixent eczema treatment",
         "summary": "Kymera Therapeutics has a shot at giving eczema patients Dupixent-like relief in a pill."},
        {"id": "a", "source": "STAT", "date": day(24, 9), "title": "How artificial intelligence is offering new hope for stroke patients in the Last Frontier",
         "summary": "In Alaska, a small network of hospitals is betting on AI tools to triage stroke patients."},
        {"id": "an", "source": "STAT", "date": day(24, 14), "newsletter": "Health Tech", "title": "STAT+: Alaskan hospitals use AI to improve stroke care, peptides go mainstream",
         "summary": "In this edition of STAT Health Tech: Alaskan hospitals using AI to improve stroke care."},
        {"id": "m", "source": "Science News", "date": day(24, 8), "title": "U.S. demand for menopause hormone therapy has more than doubled",
         "summary": "Prescriptions for menopause hormone therapy jumped after the FDA removed warnings."},
        {"id": "mn", "source": "STAT", "date": day(24, 14), "newsletter": "Morning Rounds", "title": "Menopause hormone therapy med popularity increases 141% compared to previous year",
         "summary": "In June 2026, 4.9M menopause hormone therapy medications were dispensed."},
        {"id": "pn", "source": "STAT", "date": day(30, 14), "newsletter": "The Readout", "title": "STAT+: Particle accelerator sales on the rise",
         "summary": "Ion Beam Applications is already making money on the radiopharma boom by selling the machines that make isotopes."},
        {"id": "x", "source": "New York Times", "date": day(30, 10), "title": "Black Friday deals and holiday sales are big money for retailers",
         "summary": "Shoppers spent more online than ever, retailers said."},
        {"id": "y", "source": "STAT", "date": day(30, 9), "title": "STAT+: BioNTech hires GSK's top oncology researcher", "summary": "BioNTech has hired GSK's top oncology researcher."},
    ]
    topics = ("budget vote senate", "wildfire evacuation county", "vaccine trial results", "chip export rules", "rail strike talks",
              "museum reopens downtown", "drought water rights", "bank merger approved", "school board recall", "satellite launch delayed")
    items += [{"id": f"f{n}", "source": f"Outlet {n % 7}", "date": day(20 + n % 10, 8 + n % 9),
               "title": f"{topics[n % 10].title()} {['Ohio', 'Texas', 'Maine', 'Utah', 'Iowa', 'Peru', 'Kenya'][n % 7]} {n}",
               "summary": f"Officials said {topics[(n + 3) % 10]} would follow."} for n in range(80)]      # a week of other news
    gone = news.newsletter_repeats(items, {"STAT": "STAT"})
    assert gone == {"kn", "an", "mn"}           # its own story, its own story, another outlet's: the particle accelerators stay


def test_feeds_are_asked_conditionally_and_retry_after_is_respected():
    sent = []
    def feed(method, url, extra, meta):
        sent.append(dict(extra))
        if extra.get("If-None-Match") == '"v1"':
            return 304, ""
        if url.endswith("/busy"):
            meta["retry-after"] = "7200"
            return 429, "slow down"
        meta.update({"etag": '"v1"', "last-modified": "Mon, 30 Nov 2026 10:00:00 GMT"})
        return 200, "<rss/>"
    http = Http(transport=lambda m, u, p: (500, ""), feed_transport=feed, sleep=lambda s: None, retries=3)
    code, text, meta = http.fetch_feed("https://a.test/feed")
    assert code == 200 and meta["etag"] == '"v1"' and sent[-1] == {}
    code, text, _ = http.fetch_feed("https://a.test/feed", {"etag": '"v1"', "modified": "Mon, 30 Nov 2026 10:00:00 GMT"})
    assert code == 304 and text == "" and sent[-1] == {"If-None-Match": '"v1"', "If-Modified-Since": "Mon, 30 Nov 2026 10:00:00 GMT"}
    n = len(sent)
    try:
        http.fetch_feed("https://a.test/busy")
        assert False
    except HttpError as e:
        assert e.retry_after == 7200 and len(sent) == n + 1        # asked to wait: not retried


def test_each_outlet_is_asked_as_often_as_it_posts(tmp_path, monkeypatch):
    import json
    now = datetime(2026, 11, 30, 20, tzinfo=timezone.utc)       # noon in Reno
    iso = lambda h: (now - timedelta(hours=h)).strftime("%Y-%m-%dT%H:%M:%SZ")
    rss = lambda name, ttl="": (f'<rss version="2.0"><channel>{ttl}<item><title>{name} news today</title><link>https://{name}.test/a</link>'
                                f'<pubDate>Mon, 30 Nov 2026 09:00:00 GMT</pubDate><description>x</description></item></channel></rss>')
    srcs = [{"name": n, "kind": "general", "home": f"https://{n}.test", "urls": [f"https://{n}.test/feed"]} for n in ("busy", "quiet", "slow", "waiting")]
    cfg = {"settings": {}, "kinds": {"general": "News"}, "sources": srcs}
    monkeypatch.setattr(build_news, "load_yaml", lambda n: cfg if n == "news.yaml" else {})
    monkeypatch.setattr(build_news, "DATA", tmp_path / "data")
    monkeypatch.setattr(build_news, "CACHE", tmp_path / "cache")
    monkeypatch.delenv("READOUT_ASK_ALL", raising=False)
    monkeypatch.setenv("GITHUB_EVENT_NAME", "workflow_dispatch")      # started from the phone: still only what's due
    (tmp_path / "data").mkdir(); (tmp_path / "cache").mkdir()
    busy_items = [{"id": f"b{k}", "title": f"Busy story {k}", "link": f"https://busy.test/{k}", "source": "busy", "kind": "general",
                   "date": iso(k * 3 + 2), "summary": "s"} for k in range(50)]          # about 8 a day
    def st(name, checked, **kw):
        return {"name": name, "ok": True, "count": 1, "newest": iso(30), "checked": iso(checked), "kind": "general",
                "sig": build_news.source_sig(next(s for s in srcs if s["name"] == name)), "url": f"https://{name}.test/feed", **kw}
    old = {"items": busy_items, "sources": [st("busy", 2, per_day=12, seen={"https://busy.test/feed": {"etag": '"b1"'}}), st("quiet", 1.5),
                                            st("slow", 13, hint=180), st("waiting", 20, retry_until=iso(-2))]}
    (tmp_path / "data" / "news.json").write_text(json.dumps(old))
    asked = []
    def feed(method, url, extra, meta):
        asked.append(url)
        if extra.get("If-None-Match") == '"b1"':
            return 304, ""
        return 200, rss(url.split("//")[1].split(".")[0], "<ttl>720</ttl>" if "slow" in url else "")
    http = Http(transport=lambda m, u, p: (500, ""), feed_transport=feed, sleep=lambda s: None, retries=0)
    out = build_news.run(http, now)
    st_ = {s["name"]: s for s in out["sources"]}
    assert sorted(asked) == ["https://busy.test/feed", "https://slow.test/feed"]     # quiet: 12 h; waiting: asked to wait
    assert st_["busy"]["unchanged"] and st_["busy"]["every"] == 2 and st_["busy"]["per_day"] == 12 and st_["busy"]["newest"] == iso(30)   # 304: nothing new, stories kept
    assert sum(1 for i in out["items"] if i["source"] == "busy") > 0
    assert st_["slow"]["hint"] == 720 and st_["slow"]["every"] == 12 and st_["slow"]["per_day"] == 1.0 and st_["slow"]["checked"] == iso(0)
    assert st_["quiet"]["checked"] == iso(1.5) and st_["waiting"]["retry_until"] == iso(-2)            # left alone
    # an outlet's settings changed: asked on the next run whatever its schedule
    srcs[1]["max_per_day"] = 2
    asked.clear()
    build_news.run(http, now + timedelta(minutes=5))
    assert "https://quiet.test/feed" in asked
    # a run started by hand asks everything not asked in the last 15 minutes (except one that asked us to wait)
    monkeypatch.setenv("READOUT_ASK_ALL", "true")
    asked.clear()
    build_news.run(http, now + timedelta(minutes=30))
    assert sorted(asked) == ["https://busy.test/feed", "https://quiet.test/feed", "https://slow.test/feed"]


def test_how_often_an_outlet_is_asked():
    ce = build_news.check_every
    assert [ce({}, r) for r in (20, 8, 3.5, 1.2, 0.4, 0.1, None)] == [2, 2, 2, 4, 6, 12, 12]   # every 2 hours at most
    assert ce({}, 12, 60) == 2 and ce({}, 12, 180) == 3            # the feed says it changes every 3 hours: no sooner
    assert ce({}, 1.8, 525600) == 4                                 # "yearly" from a feed posting twice a day: a default, ignored
    assert ce({}, 20, night=True) == 6 and ce({}, 0.1, night=True) == 12      # overnight, every 6 hours at most
    day = lambda h: datetime(2026, 12, 1, h, tzinfo=timezone.utc)
    assert not build_news.daytime(day(12)) and build_news.daytime(day(13)) and build_news.daytime(day(4)) and not build_news.daytime(day(5))   # 5 AM to 9 PM PST
    assert ce({}, 0.1, 2880) == 12 and ce({"every_hours": 4}, 20, 600) == 4
    assert build_news.feed_hint_minutes('<rss><channel><ttl>90</ttl><sy:updatePeriod>hourly</sy:updatePeriod>'
                                        '<sy:updateFrequency>2</sy:updateFrequency>', {"cache-control": "public, max-age=300"}) == 90



def test_overnight_the_busiest_wait_and_a_run_with_nothing_due_leaves_the_file(tmp_path, monkeypatch):
    import json
    night = datetime(2026, 12, 1, 10, tzinfo=timezone.utc)          # 2 AM in Reno
    iso = lambda h: (night - timedelta(hours=h)).strftime("%Y-%m-%dT%H:%M:%SZ")
    src = {"name": "busy", "kind": "general", "home": "https://busy.test", "urls": ["https://busy.test/feed"]}
    cfg = {"settings": {}, "kinds": {"general": "News"}, "sources": [src]}
    monkeypatch.setattr(build_news, "load_yaml", lambda n: cfg if n == "news.yaml" else {})
    monkeypatch.setattr(build_news, "DATA", tmp_path / "data")
    monkeypatch.setattr(build_news, "CACHE", tmp_path / "cache")
    monkeypatch.delenv("READOUT_ASK_ALL", raising=False)
    (tmp_path / "data").mkdir(); (tmp_path / "cache").mkdir()
    old = {"generated": iso(3), "config": build_news.source_sig(cfg),
           "items": [{"id": "a", "title": "A story", "link": "https://busy.test/a", "source": "busy", "kind": "general", "date": iso(5), "summary": "s"}],
           "sources": [{"name": "busy", "ok": True, "count": 1, "newest": iso(5), "checked": iso(3), "per_day": 20, "kind": "general",
                        "sig": build_news.source_sig(src), "url": "https://busy.test/feed"}]}
    (tmp_path / "data" / "news.json").write_text(json.dumps(old))
    asked = []
    http = Http(transport=lambda m, u, p: (500, ""), feed_transport=lambda m, u, h, meta: (asked.append(u), (304, ""))[1],
                sleep=lambda s: None, retries=1)
    out = build_news.run(http, night)
    assert asked == [] and out["generated"] == iso(3)              # 3 hours since its last check: overnight it waits for 6
    out = build_news.run(http, night + timedelta(hours=3))         # 5 AM: day again, and 6 hours since
    assert asked == ["https://busy.test/feed"] and out["generated"] != iso(3)


def test_a_working_feed_with_nothing_matching_does_not_try_the_backup_address():
    feed = ('<rss version="2.0"><channel><item><title>Wolves return to Colorado</title><link>https://hcn.test/a</link>'
            '<pubDate>Mon, 30 Nov 2026 09:00:00 GMT</pubDate></item></channel></rss>')
    asked = []
    http = Http(transport=lambda m, u, p: (asked.append(u), (200, feed))[1], sleep=lambda s: None, retries=1)
    got, st = build_news.fetch_source(http, {"name": "HCN", "require": "Reno", "home": "https://hcn.test",
                                             "urls": ["https://hcn.test/feed/", "https://hcn.test/feeds/rss/"]}, NOW)
    assert got == [] and st["ok"] and asked == ["https://hcn.test/feed/"]


GEAR_CFG = {"kinds": ["gear"], "topics": {
    "gear_keys": {"label": "Macropads & keypads", "words": ["macropad", "macro pad", "Stream Deck", "one-handed keypad"]},
    "gear_mice": {"label": "MMO & many-button mice", "words": ["MMO mouse", "Razer Naga", "side buttons"]},
    "gear_mics": {"label": "Microphones", "words": ["USB microphone", "Shure MV7"]},
    "gear_dictation": {"label": "Dictation", "words": ["dictation", "SpeechMike"]}}}


def test_gear_topics():
    G = news.compile_gear(GEAR_CFG)
    tag = lambda t, s="": news.tag_gear({"title": t, "summary": s}, G)
    assert tag("Razer Naga V2 Pro review: 19 programmable buttons for MMO players") == ["gear_mice"]
    assert tag("Elgato's Stream Deck XL gets new keys") == ["gear_keys"]
    assert tag("Building a macro-pad with knobs") == tag("Our favorite macropads") == ["gear_keys"]   # hyphen, plural
    assert tag("A one handed keypad from a Pico") == ["gear_keys"]                       # a hyphen in the word: optional
    assert tag("Shure MV7+ is the USB microphone to beat", "for dictation too") == ["gear_mics", "gear_dictation"]
    assert tag("Nvidia RTX 5090 Ti rumors") == tag("Faster dictionary lookups") == tag("The micro pad") == []
    need = re.compile(G["require"], re.I)                    # what a gear outlet keeps: any topic's words
    assert need.search("New SpeechMike") and need.search("eight side buttons") and not need.search("GPU prices fall")
    assert news.compile_gear({})["require"] == "" and news.compile_gear(None)["topics"] == {}


def test_gear_outlets_keep_only_their_topics(tmp_path, monkeypatch):
    """A gear outlet keeps only stories naming a gear topic; each shows the topics it names; news.json carries
    the topics' labels and order for the Gear chip's sub-chips."""
    feed = """<?xml version="1.0"?><rss version="2.0"><channel><title>HW</title>
      <item><title>Razer Naga V3 adds two more side buttons</title><link>https://hw.test/naga</link>
        <pubDate>Sun, 22 Nov 2026 10:00:00 GMT</pubDate><description>An MMO mouse for MMO players.</description></item>
      <item><title>Nvidia GPU prices fall again</title><link>https://hw.test/gpu</link>
        <pubDate>Sun, 22 Nov 2026 11:00:00 GMT</pubDate><description>Graphics cards are cheaper.</description></item>
      <item><title>Shure MV7 successor is a USB microphone for dictation and podcasts</title><link>https://hw.test/mv7</link>
        <pubDate>Sat, 21 Nov 2026 09:00:00 GMT</pubDate><description>New mic.</description></item>
    </channel></rss>"""
    cfg = {"settings": {"keep_days": 120, "kind_keep_days": {"gear": 120}},
           "kinds": {"industry": "Industry news", "gear": "Macropads, mice & mics"},
           "gear": GEAR_CFG,
           "sources": [{"name": "HW", "kind": "gear", "home": "https://hw.test", "urls": ["https://hw.test/feed"]}]}
    monkeypatch.setattr(build_news, "load_yaml", lambda name: cfg if name == "news.yaml" else {})
    monkeypatch.setattr(build_news, "DATA", tmp_path / "data")
    monkeypatch.setattr(build_news, "CACHE", tmp_path / "cache")
    http = Http(transport=lambda m, u, p: (200, feed) if u == "https://hw.test/feed" else (404, ""), sleep=lambda s: None, retries=1)
    out = build_news.run(http, NOW)
    got = {i["link"].rsplit("/", 1)[-1]: i for i in out["items"]}
    assert set(got) == {"naga", "mv7"}                                     # the GPU story isn't gear
    assert got["naga"]["kind"] == "gear" and got["naga"]["categories"] == ["gear_mice"]
    assert got["mv7"]["categories"] == ["gear_mics", "gear_dictation"]
    assert out["gear"] == {"kinds": ["gear"], "topics": ["gear_keys", "gear_mice", "gear_mics", "gear_dictation"]}
    assert out["categories"]["gear_mice"] == "MMO & many-button mice"
