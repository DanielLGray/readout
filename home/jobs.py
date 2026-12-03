"""What each job runs, as its GitHub workflow does (.github/workflows/<name>.yml): the due check, the
steps with the keys each step may see, how long it may take, the files it may write, the note its save
gets, and whether new alerts go out after it. tests/test_home.py reads the workflows and checks every
value here against them, so a change to a workflow that isn't made here fails the tests."""
from __future__ import annotations

from dataclasses import dataclass, field

NCBI = ("NCBI_API_KEY", "NCBI_EMAIL")


@dataclass(frozen=True)
class Job:
    steps: tuple                      # (module, keys it may see) per step, in order
    allow: str                        # the files it may write (the save job's ALLOW)
    msg: str                          # the save's note; {date} and {time} are UTC
    timeout: int                      # minutes, for the whole job
    due: tuple | None = None          # (data file, rule[, "offpeak"]) for pipeline.due; None: always runs
    notify: bool = False              # new alerts go out after a save
    inputs: tuple = field(default=())  # what a run started from the phone may pass in


JOBS: dict[str, Job] = {
    "news": Job(
        steps=(("pipeline.build_news", ("READOUT_ASK_ALL",)),),
        allow=r"^(?:docs/data/news\.json|cache/news_archive\.json|cache/page_dates\.json)$",
        msg="News update {date} {time}", timeout=15, due=("docs/data/news.json", "0.75"), notify=True, inputs=("all",)),
    "feed": Job(
        steps=(("pipeline.build_feed", NCBI),),
        allow=r"^(?:docs/data/feed\.json|docs/data/abstracts/f[0-9]{2}\.json|docs/data/figs/PMC[0-9]{1,10}\.webp|cache/figures-feed\.json|cache/fulltext-feed\.json)$",
        msg="Feed update {date}", timeout=30, due=("docs/data/feed.json", "daily@4"), notify=True),
    "explore": Job(
        steps=(("pipeline.check_queries", NCBI), ("pipeline.build_explore", NCBI)),
        allow=r"^(?:docs/data/explore\.json|docs/data/abstracts/e[0-9]{2}\.json|cache/corpus\.json)$",
        msg="Trends update {date}", timeout=120, due=("docs/data/explore.json", "120/160", "offpeak")),
    "important": Job(
        steps=(("pipeline.build_important", NCBI),),
        allow=r"^(?:docs/data/important\.json|docs/data/abstracts/i[0-9]{2}\.json|docs/data/figs/PMC[0-9]{1,10}\.webp|cache/important_corpus\.json|cache/important_cites\.json|cache/figures-important\.json|cache/fulltext-important\.json)$",
        msg="Most important papers {date}", timeout=60, due=("docs/data/important.json", "120/160", "offpeak")),
    "library": Job(
        steps=(("pipeline.build_library", NCBI),),
        allow=r"^(?:docs/data/library\.json|docs/data/abstracts/l[0-9]{2}\.json|docs/data/figs/PMC[0-9]{1,10}\.webp|cache/figures-library\.json|cache/fulltext-library\.json)$",
        msg="Foundations and classics {date}", timeout=120, due=("docs/data/library.json", "480", "offpeak")),
    "horizon": Job(
        steps=(("pipeline.build_horizon", ("NCBI_EMAIL", "TMDB_TOKEN")),),
        allow=r"^(?:docs/data/horizon\.json|docs/data/horizon\.ics|docs/data/ics/[a-z0-9-]{1,80}\.ics)$",
        msg="Coming up {date}", timeout=10, due=("docs/data/horizon.json", "daily@11")),
    "radar": Job(
        steps=(("pipeline.build_radar", ("OPENALEX_API_KEY",)),),
        allow=r"^(?:docs/data/radar\.json|cache/radar_state\.json|cache/radar_archive\.json)$",
        msg="Radar {date}", timeout=15, due=("docs/data/radar.json", "daily@12")),
    "watch": Job(
        steps=(("pipeline.build_watch", ()),),
        allow=r"^(?:docs/data/watch\.json|cache/watch_state\.json)$",
        msg="Watch {date}", timeout=20, due=("docs/data/watch.json", "daily@13"), notify=True),
    "roads": Job(
        steps=(("pipeline.build_roads", ()),),
        allow=r"^docs/data/(?:roads|snow)\.json$",
        msg="Roads update {date} {time}", timeout=10),
    "notify": Job(
        steps=(("pipeline.notify", ("CHOICES", "NOTIFY_TEST", "PUSH_SETUP")),),
        allow=r"^(?:docs/data/notify\.json|cache/notified\.json|cache/alert-rules\.json)$",
        msg="Notifications {date}", timeout=10, inputs=("test", "choices")),
    "settings": Job(
        steps=(("pipeline.settings", ("CHANGES",)),),
        allow=r"^(?:docs/data/config\.json|config/overrides\.json)$",
        msg="Settings from the app {date}", timeout=10, inputs=("changes", "run_jobs")),
}
# the jobs Apply settings may start afterwards (the settings workflow's own list)
AFTER_SETTINGS = ("news", "watch", "radar", "horizon")
# the keys a job can be given, all from the keys file (home/README.md) but PUSH_SETUP, which the
# phone sends; and the inputs, which come with a run
KEYS = ("NCBI_EMAIL", "NCBI_API_KEY", "TMDB_TOKEN", "OPENALEX_API_KEY")
FROM_RUN = ("READOUT_ASK_ALL", "CHANGES", "CHOICES", "NOTIFY_TEST", "PUSH_SETUP")
