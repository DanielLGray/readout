/* Readout — Local: news from Reno, Nevada and Napa & Sonoma, from outlets whose terms allow it, with
   where each story is (the news job tags Reno and northern Nevada, elsewhere in Nevada, or Napa and
   Sonoma; an outlet that covers only one area is put there) and what it's about (topics,
   and opinion pieces). Quality varies, so most of it is tunable: which stories, each topic and each
   outlet (Hide, Less, Same, More, as in Rate), how often it takes a turn in Everything, and a
   card in Today. Loaded after jobset.js. */
"use strict";

const LOCAL_SCOPES = [["reno", "Reno area"], ["nevada", "Nevada"], ["all", "Everything"]];
// a local story you'd want, by where it is (other kinds always pass): Napa & Sonoma by its switch,
// the rest by which stories you keep
function localInScope(i) {
  if (i.kind !== "local") return true;
  if (i.place === "wine") return T.local.wine !== false;
  if (T.local.scope === "all") return true;
  return T.local.scope === "nevada" ? !!i.place : i.place === "reno";
}

// ── Today: new local stories since the card last showed ───────────────────
let localSeen = store.get("localSeen", null);
if (!localSeen || typeof localSeen !== "object" || Array.isArray(localSeen)) localSeen = {};
function localPool(days = 3) {
  const cut = Date.now() - days * 864e5;
  const mute = mutedRe();
  const mutedSrc = new Set(T.mutedSources || []);
  return (S.news?.items || []).filter((i) => i.kind === "local" && (Date.parse(i.date) || 0) >= cut && localInScope(i)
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
    el("div", { class: "card-meta" }, el("span", { class: "card-journal" }, "Local"), el("span", {}, plural(it.items.length, "new story", "new stories"))),
    el("ul", { class: "rows" }, it.items.map((i) => el("li", { class: "news-item" },
      el("a", { class: "w-row", href: safeUrl(i.link), target: "_blank", rel: "noopener", onclick: () => learnFrom({ ...i, type: "news" }, "open") },
        el("span", { class: "news-src" }, el("b", {}, srcName(i.source)), el("span", {}, agoShort(i.date)),
          (i.categories || []).filter((c) => cats[c]).slice(0, 2).map((c) => el("span", {}, cats[c]))),
        el("span", { class: "news-title" }, i.title))))),
    footEl(it.more > 0 ? el("span", {}, `${it.more} more`) : null,
      txtBtn("All local news", { onclick: () => { S.kind = "local"; S.topic = null; refreshFeed(); } })));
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
  const at = (p) => week.filter((i) => i.place === p).length;
  const reno = at("reno"), nv = at("nevada"), wine = at("wine"), none = week.length - reno - nv - wine;
  const shown = week.filter(localInScope).length;
  const redraw = () => rerender();
  return el("section", { class: "sect", id: "tune-local" }, el("h2", {}, "Local"),
    el("p", { class: "sub" }, "News from outlets whose terms let Readout show it. Reno and Nevada: the Nevada Current, the Sierra Nevada Ally, High Country News’ and CalMatters’ stories about Nevada, Tahoe and the Sierra, Nevada Public Radio’s rundowns and Renown Health’s press releases (those two as headlines only). Napa and Sonoma: Local News Matters (Bay City News Foundation) and CalMatters’ stories there. They differ in focus and in how much opinion they run, so each topic and each outlet can be hidden, moved down or moved up."),
    el("p", { class: "fine" }, `Last 7 days: ${plural(week.length, "story", "stories")}; ${reno} about Reno and northern Nevada, ${nv} elsewhere in Nevada, ${wine} about Napa and Sonoma, ${none} naming none of them. With your choices, ${shown} show.`),
    segPick("Which Nevada stories", LOCAL_SCOPES, T.local.scope, (v) => { setTune({ local: { ...T.local, scope: v } }); rerender(); },
      "Reno area: stories naming Reno, Washoe, Tahoe, Carson City, the Truckee Meadows and nearby. Nevada: also Las Vegas and the rest of the state. Everything: also the outlets’ stories that name neither."),
    switchRow("Napa & Sonoma", T.local.wine !== false
      ? `${plural(wine, "wine country story", "wine country stories")} this week, shown with any choice above. Off would leave ${shown - wine}.`
      : `Off: ${plural(wine, "wine country story", "wine country stories")} this week stay out. On would add them to the ${shown}.`,
      T.local.wine !== false, (on) => { setTune({ local: { ...T.local, wine: on } }); rerender(); }),
    turnsSlider("local", { id: "local-turns", label: "Turns in World" }),
    todaySlider("local", "Stories on Today’s card", 0, 8, "New ones since the card last showed, best-rated first. Off turns the card off."),
    topics.length ? el("div", { class: "ctl" }, el("div", { class: "ctl-label" }, "Topics"),
      el("p", { class: "fine", style: "margin:2px 0 6px" }, "From each story’s headline and summary; a story can have several. Hide takes it out wherever it shows; Less and More move it."),
      el("section", { class: "fb-sect" }, topics.map((c) => rateRow(`cat:${c}`, redraw)))) : null,
    outlets.length ? el("div", { class: "ctl" }, el("div", { class: "ctl-label" }, "Outlets"),
      el("p", { class: "fine", style: "margin:2px 0 6px" }, "What you think of each, and how many of its stories a day Everything shows."),
      el("section", { class: "fb-sect" }, outlets.map((o) => [rateRow(`src:${o.name}`, redraw), outletRowEl(o, true)]))) : null,
    el("p", { class: "fine" }, "Turn an outlet off, change how many stories it keeps or add place names: Tune → You → News → Change settings. Left out for their terms: Reno News & Review, KOLO 8, UNR’s Nevada Today, The Nevada Independent and KQED don’t allow it; KUNR, This Is Reno, The Press Democrat and its sister papers, the Napa Valley Register and KRCB don’t say, and can be added once they do; the County of Sonoma’s press releases have no feed Readout can read. Pictures stay out: the outlets’ photo rights are separate."));
}
