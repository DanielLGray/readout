/* Readout — Reno & Tahoe: local news from outlets whose terms allow it (the Sierra Nevada Ally, the
   Nevada Current's Reno-area and Tahoe stories, CalMatters' Tahoe and Truckee stories and High
   Country News' stories on the West around them; Renown Health's newsroom is a link), with where each story is (the news job tags Reno and the towns around it, or Lake
   Tahoe and Truckee, and keeps Tahoe to one story a day) and what it's about (topics, and opinion
   pieces). Tunable: each topic and each outlet (Hide, Less, Same, More, as in Rate), how often it takes
   a turn in World, and a card in Today. Loaded after jobset.js. */
"use strict";

// ── Today: new local stories since the card last showed ───────────────────
let localSeen = store.get("localSeen", null);
if (!localSeen || typeof localSeen !== "object" || Array.isArray(localSeen)) localSeen = {};
function localPool(days = 3) {
  const cut = Date.now() - days * 864e5;
  const mute = mutedRe();
  const mutedSrc = new Set(T.mutedSources || []);
  return (S.news?.items || []).filter((i) => i.kind === "local" && (Date.parse(i.date) || 0) >= cut
    && !mutedSrc.has(i.source) && !mutedHit(i, mute) && tasteOf({ ...i, type: "news" }) > -Infinity);
}
function localCardItem() {
  const n = T.brief.local;
  if (!n || !S.news) return null;
  const today = localDay();
  const fresh = localPool().filter((i) => !localSeen[i.id] || localSeen[i.id] === today)
    .map((i) => [tasteOf({ ...i, type: "news" }), i]).sort((a, b) => b[0] - a[0] || (a[1].date < b[1].date ? 1 : -1)).map((x) => x[1]);
  if (!fresh.length) return null;
  const items = fresh.slice(0, n);
  return { type: "brief-local", key: "brief:local", sig: items.map((i) => i.id).join(","), items, more: fresh.length - items.length };
}
function localCardEl(it) {
  const cats = Object.fromEntries((S.news?.local?.topics || []).map((c) => [c, catLabel(c)]));
  const card = el("article", { class: "card brief-card local-card", "data-key": "brief:local" },
    el("div", { class: "card-meta" }, el("span", { class: "card-journal" }, "Reno & Tahoe"), el("span", {}, plural(it.items.length, "new story", "new stories"))),
    el("ul", { class: "rows" }, it.items.map((i) => el("li", { class: "news-item" },
      el("a", { class: "w-row", href: safeUrl(i.link), target: "_blank", rel: "noopener", onclick: () => learnFrom({ ...i, type: "news" }, "open") },
        el("span", { class: "news-src" }, el("b", {}, srcName(i.source)), el("span", {}, agoShort(i.date)),
          (i.categories || []).filter((c) => cats[c]).slice(0, 2).map((c) => el("span", {}, cats[c]))),
        el("span", { class: "news-title" }, i.title))))),
    footEl(it.more > 0 ? el("span", {}, `${it.more} more`) : null,
      txtBtn("All Reno & Tahoe news", { onclick: () => { S.kind = "local"; S.topic = null; refreshFeed(); } })));
  const d = localDay();
  it.items.forEach((i) => { localSeen[i.id] ||= d; });
  const cut = localDay(daysAgo(60));
  for (const [k, v] of Object.entries(localSeen)) if (v < cut) delete localSeen[k];
  store.set("localSeen", localSeen);
  return card;
}

// ── Tune → Today ───────────────────────────────────────────────────────────
function localSection() {
  const N = S.news;
  if (!N?.kinds?.local) return null;
  const topics = (N.local?.topics || []).filter((c) => N.categories?.[c]);
  const outlets = (N.sources || []).filter((s) => s.kind === "local");
  const week = (N.items || []).filter((i) => i.kind === "local" && Date.now() - (Date.parse(i.date) || 0) < 7 * 864e5);
  const reno = week.filter((i) => i.place === "reno").length, tahoe = week.filter((i) => i.place === "tahoe").length;
  const redraw = () => rerender();
  return el("section", { class: "sect", id: "tune-local" }, el("h2", {}, "Reno & Tahoe"),
    el("p", { class: "sub" }, "Local news from outlets whose terms let Readout show it: the Sierra Nevada Ally (Reno), the Nevada Current’s stories about the Reno area and Tahoe, CalMatters’ Lake Tahoe and Truckee stories, and High Country News’ stories on Nevada and the water, wildfire and public lands around Reno and Tahoe (one a day at most). Tahoe is kept to one story a day. Each topic and each outlet can be hidden, moved down or moved up."),
    el("p", { class: "fine" }, `Last 7 days: ${plural(week.length, "story", "stories")}; ${reno} about Reno and the towns around it, ${tahoe} about Tahoe and Truckee, ${week.length - reno - tahoe} naming neither (statewide stories from Reno’s outlets).`),
    turnsSlider("local", { id: "local-turns", label: "Turns in World" }),
    todaySlider("local", "Stories on Today’s card", 0, 8, "New ones since the card last showed, best-rated first. Off turns the card off."),
    topics.length ? el("div", { class: "ctl" }, el("div", { class: "ctl-label" }, "Topics"),
      el("p", { class: "fine", style: "margin:2px 0 6px" }, "From each story’s headline and summary; a story can have several. Hide takes it out wherever it shows; Less and More move it."),
      el("section", { class: "fb-sect" }, topics.map((c) => rateRow(`cat:${c}`, redraw)))) : null,
    outlets.length ? el("div", { class: "ctl" }, el("div", { class: "ctl-label" }, "Outlets"),
      el("p", { class: "fine", style: "margin:2px 0 6px" }, "What you think of each, and how many of its stories a day Everything shows."),
      el("section", { class: "fb-sect" }, outlets.map((o) => [rateRow(`src:${o.name}`, redraw), outletRowEl(o, true)]))) : null,
    el("div", { class: "link-row" }, el("a", { class: "act", href: "https://www.renown.org/about/newsroom", target: "_blank", rel: "noopener" }, "Renown Health’s news releases")),
    el("p", { class: "fine" }, "Renown’s terms ask for written consent to reproduce its material, so Readout links to its newsroom rather than showing its headlines. Turn an outlet off, change the Tahoe limit or add place names: Tune → You → News → Change settings. Left out for their terms: This Is Reno, KUNR, Our Town Reno, Moonshine Ink, KTVN 2, the Nevada Sagebrush and the Tahoe Daily Tribune don’t say they allow it; Reno News & Review, KOLO 8 and The Nevada Independent don’t allow it; Carson Now covers only its readers’ own posts; the RGJ has no feed Readout may use. Pictures stay out: the outlets’ photo rights are separate."));
}
