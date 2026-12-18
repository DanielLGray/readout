/* Readout — Tune tab: what you read, the rules that build the feed, and how the update jobs are doing.
   Feed rules live on this phone (localStorage); the update jobs' settings live in config/*.yaml on GitHub. */
"use strict";

const REPO = location.hostname.endsWith("github.io")
  ? `${location.hostname.split(".")[0]}/${location.pathname.split("/")[1] || "readout"}`
  : "DanielLGray/readout";
const GH = `https://github.com/${REPO}`;

// Readout at home (home/README.md): served by your own computer, which runs the jobs itself. Then Update now,
// Run now, Apply settings and notifications go to it (its API, at the same address) instead of GitHub, and
// no token is needed. Remembered, so the app knows where it is when it opens offline.
const HOME = { on: store.get("homeMode", false) === true, info: null };
HOME.ready = (async () => {
  try {
    const r = await fetch("api/home", { cache: "no-store" });
    const j = r.ok && (r.headers.get("Content-Type") || "").startsWith("application/json") ? await r.json() : null;
    HOME.on = j?.home === true;
    HOME.info = HOME.on ? j : null;
    store.set("homeMode", HOME.on);
    if (HOME.on && typeof S === "object" && S.tab === "tune") rerender();
  } catch { /* offline: where it was last time */ }
  return HOME.on;
})();
const canRun = () => HOME.on || !!ghToken();
const runsWhere = () => (HOME.on ? "your computer" : "GitHub");
async function homeApi(path, body = null, method = body ? "POST" : "GET") {
  const r = await fetch(`api/${path}`, { method, cache: "no-store", referrerPolicy: "no-referrer",
    headers: method === "GET" ? {} : { "X-Readout": "1", "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => null);
  if (r.ok || r.status === 409 || r.status === 429) return j;          // already running, or just started: follow it
  throw new Error(j?.error || `Your computer answered ${r.status}. Try again in a minute.`);
}
// a run as the computer tells it, in the shape GitHub's come in
const homeRun = (st, key) => (st?.id ? { id: st.id, status: st.status === "running" ? "in_progress" : "completed", conclusion: st.conclusion,
  created_at: st.started, updated_at: st.finished || st.started, html_url: `api/log/${key}`, note: st.note || "" } : null);
const TU = { pane: store.get("tunePane", "reading"), span: "30", armed: null, wordDraft: "", ruleEdit: null };

const KIND_COLOR = { paper: "var(--ink)", industry: "var(--h3)", societies: "var(--k-soc)", health: "var(--h2)", science: "var(--h4)",
  general: "var(--k-gen)", local: "var(--k-local)", business: "var(--k-biz)", sff: "var(--h5)", deals: "var(--k-deal)" };
const kindColor = (k) => KIND_COLOR[k] || "var(--muted)";
const kindLabel = (k) => (k === "paper" ? "Papers" : newsKinds()[k] || k);
const pctOf = (n, d) => (d ? Math.round((n / d) * 100) : 0);

// ── small controls ─────────────────────────────────────────────────────────
function tsec(title, sub, ...kids) {
  return el("section", { class: "sect" }, el("h2", {}, title), sub ? el("p", { class: "sub" }, sub) : null, ...kids);
}
function segPick(label, opts, value, onpick, note) {
  return el("div", { class: "ctl" },
    label ? el("div", { class: "ctl-label" }, label) : null,
    el("div", { class: "seg", role: "group", "aria-label": label || "Choose", style: `grid-template-columns:repeat(${opts.length},1fr)` },
      opts.map(([v, l]) => el("button", { "aria-pressed": String(String(v) === String(value)), onclick: () => onpick(v) }, l))),
    note ? el("p", { class: "fine" }, note) : null);
}
function switchRow(label, sub, on, onchange) {
  return el("div", { class: "switch-row" },
    el("div", {}, el("div", { class: "ctl-label", style: "margin:0" }, label), sub ? el("p", { class: "fine", style: "margin:2px 0 0" }, sub) : null),
    el("button", { class: "switch", role: "switch", "aria-checked": String(!!on), "aria-label": label, onclick: () => onchange(!on) }));
}
// a number with − and +: o { min, max, step, unit, empty (what null means, e.g. "No limit": − from it gives max, + past max gives it) }
function numStep(value, o, onChange, label) {
  const step = o.step || 1;
  if ((o.max - o.min) / step > 40) {             // a wide range: type the number (empty: what null means)
    const inp = el("input", { type: "number", class: "num-in", min: o.min, max: o.max, step, inputmode: step < 1 ? "decimal" : "numeric",
      value: value == null ? "" : value, placeholder: o.empty || String(o.min), "aria-label": label });
    const commit = () => {
      const t = inp.value.trim();
      if (!t) { if (o.empty && value != null) onChange(null); else inp.value = value ?? ""; return; }
      let v = Number(t);
      if (!isFinite(v)) { inp.value = value ?? ""; return; }
      v = Math.min(o.max, Math.max(o.min, Math.round(v / step) * step));
      v = Math.round(v * 1000) / 1000;
      if (v !== value) onChange(v); else inp.value = v;
    };
    inp.addEventListener("change", commit);
    inp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); inp.blur(); } });
    return el("label", { class: "num-wrap" }, inp, o.unit && value != null ? el("span", { class: "fine" }, o.unit) : null);
  }
  const fix = (v) => Math.round(v * 1000) / 1000;
  const dec = step < 1 ? (String(step).split(".")[1] || "").length : 0;
  const show = value == null ? o.empty || "—" : `${String(Number(Number(value).toFixed(dec)))}${o.unit ? ` ${o.unit}` : ""}`;
  return el("div", { class: "stepper wide", role: "group", "aria-label": label },
    el("button", { "aria-label": `Less: ${label}`, disabled: value == null ? !o.empty : value - step < o.min - 1e-9,
      onclick: () => onChange(value == null ? o.max : fix(Math.max(o.min, value - step))) }, "−"),
    el("output", {}, show),
    el("button", { "aria-label": `More: ${label}`, disabled: value == null || (value + step > o.max + 1e-9 && !o.empty),
      onclick: () => onChange(value + step > o.max + 1e-9 ? null : fix(value + step)) }, "+"));
}
function stepRow(label, sub, value, o, onChange) {
  return el("div", { class: "switch-row" },
    el("div", {}, el("div", { class: "ctl-label", style: "margin:0" }, label), sub ? el("p", { class: "fine", style: "margin:2px 0 0" }, sub) : null),
    numStep(value, o, onChange, label));
}
// the finer controls, folded away under each section
const ADV_OPEN = new Set();
function advanced(id, ...kids) {
  return el("details", { class: "outlets adv", ...(ADV_OPEN.has(id) ? { open: true } : {}),
    ontoggle: (e) => { if (e.currentTarget.open) ADV_OPEN.add(id); else ADV_OPEN.delete(id); } },
    el("summary", {}, "Advanced"), kids);
}
function swatch(k) { return el("span", { class: "sw" + (k === "sff" ? " round" : ""), style: `background:${kindColor(k)}` }); }
function hbar(frac, color) {
  const w = Math.max(frac > 0 ? 2 : 0, Math.round(Math.min(1, frac) * 100));
  return el("span", { class: "hbar" }, el("i", { style: `width:${w}%;background:${color}` }));
}
function stack(parts) {          // [[count, color, label]]
  const total = parts.reduce((a, p) => a + p[0], 0) || 1;
  return el("div", { class: "stack", role: "img", "aria-label": parts.map((p) => `${p[2]} ${pctOf(p[0], total)}%`).join(", ") },
    parts.filter((p) => p[0]).map((p) => el("i", { style: `flex-grow:${p[0]};background:${p[1]}` })));
}
function legend(parts) {
  const total = parts.reduce((a, p) => a + p[0], 0) || 1;
  return el("ul", { class: "legend" }, parts.map(([n, color, label, k]) => el("li", {},
    k ? swatch(k) : el("span", { class: "sw", style: `background:${color}` }), el("span", {}, label),
    el("b", {}, n.toLocaleString()), el("span", { class: "lg-pct" }, `${pctOf(n, total)}%`))));
}
function dayBars(values, labels, opts = {}) {      // values: [[back, front]]
  const n = values.length, w = 340, h = opts.h || 64, gap = n > 14 ? 2 : 6;
  const bw = (w - gap * (n - 1)) / n;
  const max = Math.max(1, ...values.map((v) => v[0]));
  const svg = svgEl("svg", { viewBox: `0 0 ${w} ${h}`, width: "100%", height: h, preserveAspectRatio: "none", class: "daybars", "aria-hidden": "true" });
  values.forEach(([a, b], i) => {
    const x = i * (bw + gap);
    const ha = Math.max(a ? 2 : 1, (a / max) * h), hb = (b / max) * h;
    const r1 = svgEl("rect", { x, y: h - ha, width: bw, height: ha, rx: 1.5 }); r1.style.fill = "var(--h0)"; svg.append(r1);
    if (b) { const r2 = svgEl("rect", { x, y: h - hb, width: bw, height: Math.max(2, hb), rx: 1.5 }); r2.style.fill = opts.front || "var(--h3)"; svg.append(r2); }
  });
  return el("div", { class: "chart" }, svg,
    labels ? el("div", { class: "chart-years" }, labels.map((l) => el("span", {}, l))) : null);
}
function twoTap(id, label, confirmLabel, action) {
  const armed = TU.armed === id;
  return el("button", { class: "act wide" + (armed ? " danger" : ""), onclick: () => {
    if (!armed) { TU.armed = id; renderTune(true); setTimeout(() => { if (TU.armed === id) { TU.armed = null; renderTune(true); } }, 4000); return; }
    TU.armed = null; action();
  } }, armed ? confirmLabel : label);
}
function linkBtn(href, label) { return el("a", { class: "act", href, target: "_blank", rel: "noopener" }, label); }

// ── tabs: Quick, then Feed, Today and You, each a list of folded sections ──
const TUNE_TABS = [["quick", "Quick"], ["feed", "Feed"], ["today", "Today"], ["you", "You"], ["decide", "Decide"]];
const OLD_PANE = { reading: "quick", interests: "feed", algorithms: "feed", pipeline: "you" };
// every section: [id, tab, title, words to find it by]
const TUNE_INDEX = [
  ["tune-papers", "feed", "Papers", "goal week progress papers a week highly cited route reading path foundations"],
  ["tune-areas", "feed", "Areas", "nuclear medicine body cardiac ct general radiology weight more less off"],
  ["tune-follow", "feed", "Following", "follow words chip tag"],
  ["tune-taste", "feed", "What you like", "ratings rate more less hide journals outlets writers authors learned fade"],
  ["tune-topics", "feed", "Topic filters", "hide subject unless valves exceptions"],
  ["tune-mute", "feed", "Mute", "mute words outlets headlines block"],
  ["tune-x-feed-mix", "feed", "Feed mix", "turns kinds news everything outlet limit per day death notices obituaries top stories card seen swipe cleared oldest age one card per story duplicates same story more on this"],
  ["tune-x-paper-order", "feed", "Paper order", "best first ranked newest score impact citations journal evidence freshness study size route"],
  ["tune-important", "feed", "Most important papers", "reviews meta-analyses guidelines citations"],
  ["tune-x-filter-chips", "feed", "Filter chips", "organ system chips"],
  ["tune-hidden", "feed", "What your filters hid", "hidden undo report kept out"],
  ["tune-trends", "feed", "Explore trend rules", "breakout rising cooling trends"],
  ["tune-x-change-what-readout-fetches", "feed", "Change what Readout fetches", "journals searches news outlets topics github config"],
  ["tune-x-start-over", "feed", "Start over", "reset defaults"],
  ["tune-today", "today", "Today", "open the app on start papers stories classic outside foundations week guess result order watch card"],
  ["tune-display", "today", "Display", "text size font cards compact one per screen paged layout pictures images figures bylines writers why this card weather"],
  ["tune-alerts", "today", "Alerts", "pinned fda uspstf cancer society guidelines notifications push phone citing retracted retraction expression of concern saved papers"],
  ["tune-horizon", "today", "Coming up", "events calendar earnings stocks alpha vantage fed movies night sky moon meteors aurora"],
  ["tune-radar", "today", "Radar", "emerging early developments fusion quantum robots"],
  ["tune-watch", "today", "Watch", "trials fda devices drugs shortages rules follow trial"],
  ["tune-local", "today", "Reno & Tahoe", "local news reno tahoe truckee sparks washoe"],
  ["tune-near", "today", "Near Reno", "quakes earthquakes fires smoke roads chains snow tahoe air quality aqi weather alerts"],
  ["tune-meetings", "today", "Meetings", "rsna snmmi conference banner chip"],
  ["tune-stats", "you", "Your reading", "stats history opened read clear"],
  ["tune-practice", "you", "Changed your practice", "practice changed outcome teaching point reading pays off"],
  ["tune-x-your-feed-right-now", "you", "Your feed right now", "cards held back kinds"],
  ["tune-library", "you", "Library access", "ezproxy openathens institution full text"],
  ["tune-backup", "you", "Back up and restore", "backup restore export new phone"],
  ["tune-setup", "you", "Set up", "github notifications push secrets"],
  ["tune-token", "you", "Start updates from this phone", "github token run jobs"],
  ["tune-guardian", "you", "The Guardian", "guardian open platform key world news uk"],
  ["tune-job-news", "you", "News job", "news outlets feeds working not updating broken stale"],
  ["tune-decide", "decide", "Decisions", "decide decisions suggestions notifications inbox waiting learned leanings keep forget mix turns today"],
];
// anchors inside a section: which one to open
const TUNE_INNER = { "tune-weather": "tune-display", "tune-text": "tune-display", "tune-layout": "tune-display", "tune-hints": null };
const tuneTab = (id) => (id === "tune-hints" ? "decide" : TUNE_INDEX.find((x) => x[0] === (TUNE_INNER[id] || id))?.[1]);
// every section starts folded: on coming to Tune and on changing tabs, so the list is short enough to find
// what you need; one stays open while you work in it (a redraw keeps it), and opening another folds the rest
TU.open = new Set();
try { localStorage.removeItem("readout.tuneOpen"); } catch { /* private mode */ }
function foldAll() {
  TU.open.clear(); ADV_OPEN.clear(); TU.openKind = null; TU.moreOpen = false;
  try { outletOpen.clear(); } catch { /* not drawn yet */ }
  if (typeof jobOpen === "object") jobOpen.clear();
}
function setPane(p, anchor) {
  const tab = (anchor && tuneTab(anchor)) || OLD_PANE[p] || p;
  TU.pane = TUNE_TABS.some(([k]) => k === tab) ? tab : "quick";
  store.set("tunePane", TU.pane);
  foldAll();
  const sect = anchor ? (anchor in TUNE_INNER ? TUNE_INNER[anchor] : anchor) : null;
  if (sect) TU.open.add(`${TU.pane}:${sect}`);
  renderTune();
  if (anchor) requestAnimationFrame(() => document.getElementById(anchor)?.scrollIntoView({ block: "start" }));
}
// a short line beside each folded section: how it's set now
const onCount = (o, keys) => keys.filter((k) => o[k] !== false).length;
const TUNE_SUM = {
  "tune-areas": () => areaList().map(([a, i]) => `${(i.label || a).split(/[ &]/)[0]} ${areaWord(T.areas[a] ?? 2)}`).join(" · "),
  "tune-follow": () => (T.follow.length ? T.follow.slice(0, 3).join(", ") + (T.follow.length > 3 ? ` +${T.follow.length - 3}` : "") : "None"),
  "tune-taste": () => plural(Object.keys(T.taste).filter((f) => T.taste[f]).length, "rating"),
  "tune-topics": () => ((T.rules || []).length ? (T.rules || []).map(ruleName).join(", ") : "None"),
  "tune-mute": () => `${plural((T.mutedWords || []).length, "word")}, ${plural((T.mutedSources || []).length, "outlet")}`,
  "tune-x-feed-mix": () => `${presentKinds().filter((k) => (T.mix[k] ?? 1) > 0).length} kinds on`,
  "tune-x-paper-order": () => (T.order === "ranked" ? "Best first" : "Newest first"),
  "tune-papers": () => { const p = planState(); return [`${p.r + p.s} of ${T.plan.review + T.plan.studies} this week`, `${p.toc.filter((t) => t.done).length} of ${p.toc.length} TOCs`, typeof route === "object" && route ? `route: ${route.label}` : null].filter(Boolean).join(" · "); },
  "tune-important": () => (T.impReviews ? "With reviews" : "Research only"),
  "tune-x-filter-chips": () => `${Object.keys(S.feed?.systems || {}).filter((k) => !T.hiddenSystems.includes(k)).length} shown`,
  "tune-hidden": () => `${hiddenReport(7).hidden} this week`,
  "tune-trends": () => (T.trend ? "Yours" : "As they came"),
  "tune-today": () => `${plural(T.brief.papers, "paper")}, ${plural(T.brief.stories, "story", "stories")} · opens on ${{ today: "Today", all: "Field", world: "World", papers: "Papers", important: "Most important" }[T.startOn] || "Today"}`,
  "tune-display": () => [{ 0.9: "Small", 1: "Default", 1.12: "Large", 1.25: "Larger" }[T.textSize] || "Default", WIDE.matches ? "" : T.cardLayout === "paged" ? "one per screen" : "compact",
    T.pictures ? "pictures" : "no pictures"].filter(Boolean).join(" · "),
  "tune-alerts": () => `${onCount(T.alerts, Object.keys(ALERT_GROUPS))} of ${Object.keys(ALERT_GROUPS).length} kinds`,
  "tune-horizon": () => `${onCount(T.horizon.kinds, Object.keys(HZ_KINDS))} of ${Object.keys(HZ_KINDS).length} kinds`,
  "tune-radar": () => ({ early: "Early", two: "2+ sources", three: "3+ sources" }[T.radar.level] || T.radar.level),
  "tune-watch": () => `${onCount(T.watch.kinds, Object.keys(WATCH_KINDS))} of ${Object.keys(WATCH_KINDS).length} kinds`,
  "tune-local": () => (T.brief.local ? `${T.brief.local} on Today’s card` : "No card in Today"),
  "tune-near": () => ["alerts", "roads", "air", "quakes", "fires"].filter((k) => T.near[k]).map((k) => ({ alerts: "alerts", roads: "roads", air: "air", quakes: "quakes", fires: "fires" }[k])).join(", ") || "Off",
  "tune-meetings": () => `${(S.news?.meetings || []).filter((m) => meetingOn(m)).length} on`,
  "tune-practice": () => (typeof practiceList === "function" ? `${practiceList(localDay(daysAgo(30))).length} this month` : ""),
  "tune-stats": () => { const a = statsFor(7); let n = 0; Object.values(a.k).forEach((v) => { n += v[0] || 0; }); return `${plural(n, "card")} this week`; },
  "tune-library": () => (T.library ? "Set" : "Not set"),
  "tune-backup": () => plural(Object.keys(S.saved).length, "saved item"),
  // the update jobs: when each last brought something
  "tune-job-papers": () => (S.feed?.generated ? `updated ${ago(S.feed.generated)}` : ""),
  "tune-job-most-important-papers": () => (S.important?.generated ? `updated ${ago(S.important.generated)}` : ""),
  "tune-job-news": () => (S.news?.generated ? `updated ${ago(S.news.generated)}` : ""),
  "tune-job-trends": () => (S.explore?.generated ? `updated ${ago(S.explore.generated)}` : ""),
  "tune-job-foundations-and-classics": () => (S.library?.generated ? `updated ${ago(S.library.generated)}` : ""),
  "tune-job-coming-up": () => (S.horizon?.generated ? `updated ${ago(S.horizon.generated)}` : ""),
  "tune-job-radar": () => (S.radar?.generated ? `updated ${ago(S.radar.generated)}` : ""),
  "tune-job-watch": () => (S.watch?.generated ? `updated ${ago(S.watch.generated)}` : ""),
  "tune-job-roads": () => (typeof near === "object" && near.ccAsOf ? `copy from ${ago(new Date(near.ccAsOf).toISOString())}` : ""),
};
// A short Tune: up front, the sections most people change (TUNE_CORE) and any you've opened in the last 60
// days; the rest wait under More, which opens by itself when you go to one of them (search, a link).
const TUNE_CORE = new Set(["tune-papers", "tune-areas", "tune-follow", "tune-taste", "tune-mute", "tune-x-feed-mix", "tune-today", "tune-display",
  "tune-alerts", "tune-horizon", "tune-stats", "tune-practice", "tune-backup",
  "tune-nyt"]);                                       // (up front while its test is new: see nytAppSection)
let tuneUsed = store.get("tuneUsed", null);
if (!tuneUsed || typeof tuneUsed !== "object" || Array.isArray(tuneUsed)) tuneUsed = {};
const tuneUp = (id) => TUNE_CORE.has(id) || (typeof tuneUsed[id] === "string" && tuneUsed[id] >= localDay(daysAgo(60)));
function tuneMark(id) {
  const cut = localDay(daysAgo(60));
  for (const [k, d] of Object.entries(tuneUsed)) if (typeof d !== "string" || d < cut) delete tuneUsed[k];
  tuneUsed[id] = localDay();
  store.set("tuneUsed", tuneUsed);
}
function moreFold(nodes) {
  const front = [], more = [];
  let jobs = false;                                   // You: the update jobs are a group of their own, all under More
  for (const n of nodes) {
    if (n instanceof Element && n.matches("h3.tune-group")) jobs = true;
    const fold = n instanceof Element && n.matches("details.tfold");
    (jobs ? !(fold && tuneUp(n.id)) : fold && !tuneUp(n.id)) ? more.push(n) : front.push(n);
  }
  if (!more.length) return front;
  const names = more.filter((n) => n.matches?.("details.tfold")).map((n) => n.querySelector(".tf-title")?.textContent).filter(Boolean);
  const open = TU.moreOpen || more.some((n) => n.open);
  return front.concat(el("details", { class: "tmore", ...(open ? { open: true } : {}), ontoggle: (e) => { TU.moreOpen = e.currentTarget.open; } },
    el("summary", {}, el("span", { class: "tf-title" }, "More settings"), el("span", { class: "tf-sum" }, names.slice(0, 3).join(", ") + (names.length > 3 ? ` +${names.length - 3}` : ""))),
    more));
}
// each section folded to one line; tap to open (one at a time: see foldOthers)
function foldSection(node) {
  if (!(node instanceof Element) || !node.matches("section.sect")) return node;
  const h = node.querySelector(":scope > h2");
  if (!h) return node;
  const title = h.textContent;
  const id = node.id || `tune-${node.classList.contains("job") ? "job" : "x"}-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;
  const key = `${TU.pane}:${id}`;
  let sum = "";
  try { sum = TUNE_SUM[id]?.() || ""; } catch { sum = ""; }
  node.removeAttribute("id");
  h.remove();
  return el("details", { class: "tfold", id, ...(TU.open.has(key) ? { open: true } : {}),
    ontoggle: (e) => {
      const d = e.currentTarget, tapped = TU.tapped === key;
      TU.tapped = null;
      if (d.open) { TU.open.add(key); runShownIn(d); foldOthers(d); if (tapped) { showOpened(d); tuneMark(id); } } else TU.open.delete(key);
    } },
    el("summary", { onclick: () => { TU.tapped = key; } }, el("span", { class: "tf-title" }, title), el("span", { class: "tf-sum" }, sum)), node);
}
// opening a section folds the one that was open, keeping the one you tapped where it was on the screen
function foldOthers(d) {
  const others = [...document.querySelectorAll("#view-tune details.tfold[open]")].filter((x) => x !== d);
  if (!others.length) return;
  const view = $("#view-tune"), sum = d.querySelector(":scope > summary"), y = sum.getBoundingClientRect().top;
  others.forEach((x) => { x.open = false; TU.open.delete(`${TU.pane}:${x.id}`); });
  const dy = sum.getBoundingClientRect().top - y;
  if (dy) view.scrollTop += dy;
}
// a section you open low on the screen comes up, so what it holds is in view
function showOpened(d) {
  if (!d.isConnected) return;
  const view = $("#view-tune"), r = d.getBoundingClientRect(), v = view.getBoundingClientRect();
  if (r.bottom > v.bottom - 8 && r.top > v.top + v.height * 0.3) d.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}
// find a setting: type a word, tap where it is
function tuneSearchEl() {
  const input = el("input", { type: "search", class: "text-in", placeholder: "Find a setting", "aria-label": "Find a setting",
    value: TU.q || "", autocapitalize: "off", autocomplete: "off", spellcheck: "false", enterkeyhint: "search" });
  const hits = el("ul", { class: "rows tune-hits" });
  const tabName = Object.fromEntries(TUNE_TABS);
  const draw = () => {
    TU.q = input.value;
    const words = input.value.trim().toLowerCase().split(/\s+/).filter((w) => w.length > 1);
    const found = words.length ? TUNE_INDEX.filter(([, , t, kw]) => words.every((w) => `${t} ${kw}`.toLowerCase().includes(w))).slice(0, 8) : [];
    hits.replaceChildren(...found.map(([id, tab, title]) => el("li", { class: "row" }, el("button", { class: "row-static tune-hit",
      onclick: () => { TU.q = ""; setPane(tab, id); } }, el("span", { class: "row-name" }, title), el("span", { class: "fine" }, tabName[tab])))));
    if (words.length && !found.length) hits.append(el("li", { class: "fine" }, "No setting by that name. Try another word."));
  };
  input.addEventListener("input", draw);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); hits.querySelector("button")?.click(); } });
  draw();
  return el("div", { class: "tune-search" }, input, hits);
}
function renderTune(keepScroll) {
  const view = $("#view-tune");
  if (!keepScroll && typeof SL === "object") SL.last = null;        // a change's note and Undo last until you leave Tune
  const top = view.scrollTop;
  if (OLD_PANE[TU.pane]) TU.pane = OLD_PANE[TU.pane];
  const panes = { quick: quickPane, feed: feedPane, today: todayPane, you: youPane, decide: typeof decidePane === "function" ? decidePane : quickPane };
  if (!panes[TU.pane]) TU.pane = "quick";
  let body;
  try { body = [panes[TU.pane]()].flat(3).filter(Boolean); if (TU.pane !== "quick" && TU.pane !== "decide") body = moreFold(body.map(foldSection)); } catch (err) {
    body = el("section", { class: "sect" }, el("h2", {}, "This page didn’t draw"),
      el("p", { class: "sub" }, `${err?.message || err}. Resetting the feed rules usually fixes it; your saved items stay.`),
      el("div", { class: "link-row" }, el("button", { class: "act wide", onclick: () => {
        store.set("tune", {}); T = loadTune(); S.feedDirty = true; S.exploreKey = null; renderTune();
      } }, "Reset feed rules")));
  }
  view.replaceChildren(el("div", { class: "tune" },
    el("div", { class: "seg pane-seg", role: "tablist", "aria-label": "Tune sections" },
      TUNE_TABS.map(([k, l]) => {
        const n = k === "decide" && typeof pendingDecisions === "function" ? pendingDecisions().length : 0;      // how many are waiting
        return el("button", { role: "tab", "aria-selected": String(TU.pane === k), onclick: () => setPane(k),
          "aria-label": n ? `${l}, ${n} waiting` : l }, l, n ? el("span", { class: "pane-n" }, String(n)) : null);
      })),
    tuneSearchEl(),
    body));
  view.scrollTop = keepScroll ? top : 0;
  if (typeof updateDecideDot === "function") updateDecideDot();
}
const rerender = () => renderTune(true);
// a folded explanation (two lines) opens to its full length when tapped, and closes again
document.addEventListener("click", (e) => {
  const f = e.target.closest?.("#view-tune .switch-row .fine, #view-tune .sect > .sub, #view-tune .ctl > .fine");
  if (!f || e.target.closest("a, button, input, select")) return;
  if (f.classList.contains("full") || f.scrollHeight > f.clientHeight + 2) f.classList.toggle("full");
});

// ── the tabs ───────────────────────────────────────────────────────────────
// Quick: what you change most, on one screen
function quickPane() {
  return [hintsSection(),
    el("section", { class: "sect quick", id: "tune-quick" },
      segPick("Text size", [[0.9, "Small"], [1, "Default"], [1.12, "Large"], [1.25, "Larger"]], T.textSize, (v) => {
        setTune({ textSize: Number(v) }); applyTextSize(); requestAnimationFrame(fitAll); rerender();
      }),
      segPick("Open the app on", [["today", "Today"], ["all", "Field"], ["papers", "Papers"], ["important", "Important"]], T.startOn,
        (v) => { setTune({ startOn: v }); rerender(); }),
      el("div", { class: "ctl-label" }, "Areas"),
      areaList().map(([a, info]) => areaSlider(a, info)),
      todaySlider("papers", "Papers in Today", 1, 12),
      wordBox("follow"),
      wordBox("mute"),
      switchRow("Top stories card", null, T.topCard, (on) => { setTune({ topCard: on }); rerender(); }),
      switchRow("Pictures", null, T.pictures, (on) => { setTune({ pictures: on }); rerender(); }),
      switchRow("Weather", null, T.weather, (on) => { setTune({ weather: on }); if (on) wxRefresh(0); else renderWx(); rerender(); }),
      switchRow("Why this card", null, T.why, (on) => { setTune({ why: on }); rerender(); })),
    el("p", { class: "fine" }, "Everything else is under Feed (what goes in it), Today (Today’s cards, alerts, display) and You (your reading, backup, updates), or type above.")];
}
// follow or mute a word, in one line, with what's there
function wordBox(kind) {
  const follow = kind === "follow", list = follow ? T.follow : T.mutedWords || [];
  const input = el("input", { type: "text", class: "text-in", placeholder: follow ? "Follow a word, like TAVR" : "Mute a word", "aria-label": follow ? "Word to follow" : "Word to mute",
    autocapitalize: "off", autocomplete: "off", enterkeyhint: "done" });
  const add = () => {
    const w = input.value.trim().replace(/\s+/g, " ");
    if (!w || !wordRe([w]) || list.some((x) => x.toLowerCase() === w.toLowerCase())) { input.value = ""; return; }
    setTune(follow ? { follow: [...T.follow, w] } : { mutedWords: [...(T.mutedWords || []), w] });
    toast(follow ? `Following “${w}”` : `Muted “${w}”`); rerender();
  };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); add(); } });
  return el("div", { class: "q-words" },
    el("div", { class: "word-add" }, input, el("button", { class: "act", onclick: add }, follow ? "Follow" : "Mute")),
    list.length ? el("div", { class: "chips wrap" }, list.map((w) => el("button", { class: "chip", "aria-pressed": "true", "aria-label": `${follow ? "Stop following" : "Unmute"} ${w}`,
      onclick: () => { setTune(follow ? { follow: T.follow.filter((x) => x !== w) } : { mutedWords: T.mutedWords.filter((x) => x !== w) }); rerender(); } }, `${w}  ✕`))) : null);
}
function setArea(a, v, redraw = rerender) {
  const next = { ...T.areas, [a]: Number(v) };
  if (!areaList().some(([k]) => (next[k] ?? 2) > 0)) { toast("Keep at least one area on"); redraw(); return; }
  setTune({ areas: next }); if (S.area === a && !v) S.area = "all"; redraw();
}
// Feed: what goes into it
function feedPane() {
  return [papersSection(), areasSection(), followSection(), tasteSection(), topicFilterSection(), muteSection(), mixSection(), orderSection(),
    importantSection(), chipsSection(), hiddenSection(), trendSection(), fetchSection(), resetSection()];
}
// Today: Today's cards and what feeds them, alerts, and how cards look
function todayPane() {
  return [todaySection(), displaySection(), alertsSection(),
    typeof horizonSection === "function" ? horizonSection() : null, typeof radarSection === "function" ? radarSection() : null,
    typeof watchSection === "function" ? watchSection() : null, typeof localSection === "function" ? localSection() : null,
    typeof nearSection === "function" ? nearSection() : null, meetingsSection()];
}
// You: your reading, your copy, and the jobs that build Readout
function youPane() {
  return [statsSection(), typeof practiceSection === "function" ? practiceSection() : null, feedNowSection(), librarySection(), nytAppSection(), backupSection(), pipelinePane()];
}

// ── reading comfort, library access, your data ─────────────────────────────
function librarySection() {
  const input = el("input", { type: "url", class: "text-in wide", placeholder: "https://login.ezproxy.yourlibrary.org/login?url=",
    "aria-label": "Library link prefix", value: T.library || "", autocapitalize: "off", autocomplete: "off", inputmode: "url", enterkeyhint: "done" });
  const save = () => {
    const v = input.value.trim();
    if (v && !/^https?:\/\/\S{4,300}$/i.test(v)) { toast("That doesn’t look like a web address. It should start with https://"); return; }
    setTune({ library: v }); toast(v ? "Journal links now go through your library" : "Library link removed"); rerender();
  };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); save(); } });
  const sample = (S.feed?.items || []).find((i) => doiUrl(i.doi));
  return el("section", { class: "sect", id: "tune-library" }, el("h2", {}, "Library access"),
    el("p", { class: "sub" }, "Paste the link your hospital or university library gives for reading journals off campus (often called EZproxy or OpenAthens; the library’s website or help desk has it). Journal buttons then open articles through it, with your institution’s subscriptions."),
    input,
    el("p", { class: "fine" }, "Examples: https://login.ezproxy.yourlibrary.org/login?url=   or   https://go.openathens.net/redirector/yourhospital.org?url=   Put {url} where the article address goes if your library’s link needs it in the middle."),
    el("div", { class: "link-row" },
      el("button", { class: "act", onclick: save }, "Save"),
      T.library ? el("button", { class: "act", onclick: () => { input.value = ""; save(); } }, "Remove") : null,
      T.library && sample ? el("a", { class: "act", href: libraryUrl(doiUrl(sample.doi)), target: "_blank", rel: "noopener" }, "Try it") : null));
}

// New York Times links in the NYT app: iOS decides, and how Readout opens a link changes its answer, so for now
// a page that tries six ways on the phone (linktest.html); the one that works becomes how NYT links open
function nytAppSection() {
  return el("section", { class: "sect", id: "tune-nyt" }, el("h2", {}, "New York Times in its app"),
    el("p", { class: "sub" }, "Whether a New York Times link opens the NYT app is up to iOS, and its answer depends on how the link is opened. This test tries six ways on your phone; the one that works will become how Readout opens NYT articles."),
    el("div", { class: "link-row" }, el("a", { class: "act", href: "linktest.html?r=2" }, "Run the test")));
}

function backupSection() {
  const n = Object.keys(S.saved).length;
  const file = el("input", { type: "file", accept: ".json,application/json", hidden: true,
    onchange: (e) => { restoreFrom(e.target.files?.[0]); e.target.value = ""; } });
  return el("section", { class: "sect", id: "tune-backup" }, el("h2", {}, "Back up and restore"),
    el("p", { class: "sub" }, `Your ${plural(n, "saved item")}, settings, ratings, cleared cards, Foundations progress and reading history live only on this phone. Keep a copy in Files or iCloud Drive; restore it after deleting the app or on a new phone.`),
    el("div", { class: "link-row" },
      el("button", { class: "act", onclick: backupNow }, "Back up"),
      el("button", { class: "act", onclick: () => file.click() }, "Restore from a backup"), file),
    el("p", { class: "fine" }, "Restoring adds the backup’s saved items to what’s here (nothing here is removed) and brings back its settings."));
}

async function backupNow() {
  const data = { app: "readout", version: 1, exported: new Date().toISOString(),
    saved: S.saved, tune: store.get("tune", {}), stats, pos: store.get("pos", {}), fdRead, quiz: QUIZ, cleared, whyTally,
    review: typeof review === "object" ? review : {}, readLog: typeof readLog === "object" ? readLog : null,
    route: typeof route === "object" ? route : null, checkin: typeof checkins === "object" ? checkins : {}, known: typeof known === "object" ? known : {},
    tocDone: typeof tocDone === "object" ? tocDone : {} };
  const name = `readout-backup-${localDay()}.json`;
  const blob = new Blob([JSON.stringify(data)], { type: "application/json" });
  try {
    const f = new File([blob], name, { type: "application/json" });
    if (navigator.canShare?.({ files: [f] })) { await navigator.share({ files: [f], title: "Readout backup" }); return; }
  } catch (e) { if (e?.name === "AbortError") return; }     // closed the share sheet
  const a = el("a", { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast("Backup saved to Downloads");
}

async function restoreFrom(file) {
  if (!file) return;
  let d = null;
  try { d = JSON.parse(await file.text()); } catch { /* not JSON */ }
  if (!d || d.app !== "readout" || !d.saved || typeof d.saved !== "object") { toast("That file isn’t a Readout backup."); return; }
  // only well-formed items: a paper with a PMID, or a story with a web link
  const ok = (v) => v && typeof v === "object" && typeof v.title === "string"
    && ((v.pmid && /^\d{1,9}$/.test(String(v.pmid))) || (typeof v.link === "string" && /^https?:\/\//i.test(v.link)));
  let added = 0;
  for (const [k, v] of Object.entries(d.saved)) {
    if (!ok(v)) continue;
    if (!S.saved[k]) { S.saved[k] = v; if (v.tags) { const t = cleanTags(v.tags); if (t.length) v.tags = t; else delete v.tags; } added++; }
    else if (Array.isArray(v.tags) && v.tags.length) {      // already here: your tags from both copies
      const t = cleanTags([...(S.saved[k].tags || []), ...v.tags]);
      if (t.length) S.saved[k].tags = t;
    }
  }
  S.notesV = (S.notesV || 0) + 1;
  if (d.tune && typeof d.tune === "object") { store.set("tune", d.tune); T = loadTune(); applyTextSize(); }
  if (d.stats?.days && typeof d.stats.days === "object") {
    for (const [day, v] of Object.entries(d.stats.days)) if (!stats.days[day] && v && typeof v === "object") stats.days[day] = v;
    saveStats();
  }
  if (d.pos && typeof d.pos === "object") store.set("pos", { ...d.pos, ...(store.get("pos", {}) || {}) });
  if (d.fdRead && typeof d.fdRead === "object") {          // Foundations progress: read in either copy counts
    for (const [k, v] of Object.entries(d.fdRead)) if (/^\d{1,9}$/.test(k) && typeof v === "string" && !fdRead[k]) fdRead[k] = v.slice(0, 10);
    store.set("fdRead", fdRead);
  }
  if (typeof cleanRoute === "function") {                // Papers: the route (this phone's wins), check-ins and topics you know
    if (!route && d.route) { route = cleanRoute(d.route); store.set("route", route); }
    if (d.checkin && typeof d.checkin === "object") { for (const [k, v] of Object.entries(d.checkin)) if (/^\d{1,9}$/.test(k) && v && typeof v === "object" && !checkins[k]) checkins[k] = { m: [-1, 0, 1].includes(v.m) ? v.m : 0, l: ["new", "ok", "know"].includes(v.l) ? v.l : undefined, d: String(v.d || "").slice(0, 10) }; store.set("checkin", checkins); }
    if (d.tocDone && typeof d.tocDone === "object") { for (const [k, v] of Object.entries(d.tocDone)) if (/^\d{4}-\d{2}\|.{1,80}$/.test(k) && typeof v === "string") tocDone[k] = v.slice(0, 10); store.set("tocDone", tocDone); }
    if (d.known && typeof d.known === "object") { for (const [k, v] of Object.entries(d.known)) if (/^(tp|sys|fd):[\w-]{1,40}$/.test(k) && typeof v === "string") known[k] = v.slice(0, 10); store.set("known", known); }
  }
  if (d.review && typeof d.review === "object" && typeof review === "object") {     // reviews: this phone's schedule wins where both have one
    for (const [k, v] of Object.entries(d.review)) {
      if (/^\d{1,9}$/.test(k) && !review[k] && v && Number.isInteger(v.s) && v.s >= 0 && v.s < 3 && /^\d{4}-\d{2}-\d{2}$/.test(v.due || "")) review[k] = { s: v.s, due: v.due, from: v.from === "guess" ? "guess" : "save" };
    }
    reviewSave();
  }
  if (d.readLog && typeof d.readLog === "object" && typeof logMerge === "function") logMerge(d.readLog);
  if (d.quiz?.by && typeof d.quiz.by === "object") {
    for (const [k, v] of Object.entries(d.quiz.by)) if (["r", "p", "w"].includes(v) && !QUIZ.by[k]) QUIZ.by[k] = v;
    for (const [k, v] of Object.entries(d.quiz.days || {})) if (Array.isArray(v) && !QUIZ.days[k]) QUIZ.days[k] = v.slice(0, 3).map((n) => Math.max(0, Number(n) || 0));
    store.set("quiz", QUIZ);
  }
  if (d.cleared && typeof d.cleared === "object") {        // cards you cleared stay cleared (and snoozed ones snoozed)
    for (const [k, v] of Object.entries(d.cleared)) {
      if (typeof k === "string" && k.length < 80 && typeof v === "string" && /^(?:z:)?\d{4}-\d{2}-\d{2}$/.test(v) && !cleared[k]) cleared[k] = v;
    }
    setCleared("", false);                                  // saves, and drops anything past its 90 days
  }
  if (d.whyTally && typeof d.whyTally === "object") {      // the larger count of each, so restoring your own backup doesn't double it
    for (const k of Object.keys(WHY)) { const n = Math.floor(Number(d.whyTally[k]) || 0); if (n > (whyTally[k] || 0)) whyTally[k] = Math.min(n, 1e6); }
    store.set("whyTally", whyTally);
  }
  toast(store.set("saved", S.saved) ? `Restored ${plural(added, "saved item")} and your settings`
    : "Couldn’t restore everything: Readout’s storage on this phone is full.");
  S.feedDirty = true; S.exploreKey = null; renderTune(true);
}

// ── Today, guess the result, pictures ──────────────────────────────────────
function todaySection() {
  const b = T.brief;
  const setB = (k, v) => { setTune({ brief: { ...T.brief, [k]: v } }); rerender(); };
  const q = quizTotals(30), tried = q.r + q.p + q.w;
  return el("section", { class: "sect", id: "tune-today" }, el("h2", {}, "Today"),
    el("p", { class: "sub" }, "A short stack each morning: the best new papers for your areas, the day’s big stories, the classic of the day, one paper from outside your areas and your next Foundations paper, then “You’re caught up.”"),
    segPick("Open the app on", [["today", "Today"], ["all", "Field"], ["papers", "Papers"], ["important", "Most important"]], T.startOn,
      (v) => { setTune({ startOn: v }); rerender(); }),
    todaySlider("papers", "New papers in Today", 1, 12),
    todaySlider("stories", "Stories in Today", 0, 8),
    todaySlider("review", "Reviews in Today", 0, 5, "Papers you saved, or guessed wrong or only partly, come back as guess cards after 3, 10 and 30 days; “No” starts one again at 3 days."),
    switchRow("Classic of the day", "A highly cited paper at least five years old from your areas: in Today, and a few cards into Field.", b.classic, (on) => setB("classic", on)),
    switchRow("Outside your areas", "One paper a day from NEJM, The Lancet, JAMA, BMJ and other big general journals that your areas wouldn’t find: recent, and already being cited. Chosen weekly with the Most important lists.", b.wide, (on) => setB("wide", on)),
    switchRow("Next Foundations paper", "Your next unread paper from the reading path in Explore.", b.foundations, (on) => setB("foundations", on)),
    switchRow("Coming up", `The next ${b.hzDays} days of events you follow: earnings, the Fed, tax dates and sales, meetings, launches, awards and movie releases. Choose which in Tune → Today → Coming up.`, b.horizon, (on) => setB("horizon", on)),
    b.horizon ? todaySlider("hzDays", "Coming up covers", 1, 30) : null,
    advanced("today",
      todaySlider("watchRows", "Changes on the Watch card", 1, 12),
      todayOrderEl()),
    segPick("Your week, as a card", WEEK_DAYS, b.week, (v) => setB("week", Number(v)),
      "A summary of the last seven days on that day: alerts, Watch changes, the Radar, papers passing citation milestones, the biggest stories and your reading. Explore → Your week has it any day."),
    segPick("Guess the result", [["off", "Off"], ["brief", "In Today"], ["all", "Everywhere"]], T.guess,
      (v) => { setTune({ guess: v }); rerender(); },
      "The card shows the question and the methods; the authors’ conclusion appears when you tap. In Today: two papers a day. Everywhere: also about one paper in six in Papers and Field."),
    tried ? el("p", { class: "fine" }, `Last 30 days: you called ${q.r} of ${plural(tried, "result")}${q.p ? `, and nearly ${q.p} more` : ""}.`) : null,
    null);
}
// how cards look: text size, layout, pictures, bylines, the why line, the weather strip
function displaySection() {
  return el("section", { class: "sect", id: "tune-display" }, el("h2", {}, "Display"),
    el("div", { id: "tune-text" }, segPick("Text size", [[0.9, "Small"], [1, "Default"], [1.12, "Large"], [1.25, "Larger"]], T.textSize, (v) => {
      setTune({ textSize: Number(v) }); applyTextSize(); requestAnimationFrame(fitAll); rerender();
    }, "For conclusions, headlines and abstracts.")),
    WIDE.matches ? null : el("div", { id: "tune-layout" }, segPick("Cards", [["compact", "Compact"], ["paged", "One per screen"]], T.cardLayout, (v) => {
      setTune({ cardLayout: v }); S.feedDirty = true; rerender();
    }, "Compact: each card as tall as what it holds. One per screen: swipe card by card. iPads and computers always show compact columns.")),
    el("div", { id: "tune-weather" }, switchRow("Weather", "Today’s and tomorrow’s forecast and the air quality under the chips, from the National Weather Service and the CAMS model. The arrow at its right picks the place.", T.weather,
      (on) => { setTune({ weather: on }); if (on) wxRefresh(0); else renderWx(); rerender(); })),
    switchRow("Scroll lights", "Scrolling down World, Today or Papers, lights take the weather’s place: World’s stories and Today’s cards light as you scroll past them, Papers shows the week’s plan. When they’re all lit they fold into a thin red band.", T.floater,
      (on) => { setTune({ floater: on }); paintFloater(); rerender(); }),
    switchRow("Pictures", "Open-access paper figures (credited) and the outlets’ own pictures. Off: less data.", T.pictures,
      (on) => { setTune({ pictures: on }); rerender(); }),
    switchRow("Every byline", "Off: writers named only where an outlet’s terms ask for it (KFF Health News, The Conversation, Stateline, Nevada Current, Sierra Nevada Ally, CalMatters, HCN).", T.allBylines,
      (on) => { setTune({ allBylines: on }); rerender(); }),
    switchRow("Why this card", "What put each card there, in its top line; tap it for the whole account.", T.why,
      (on) => { setTune({ why: on }); rerender(); }));
}

// the order of Today's parts: up and down, and the parts that have a switch
function todayOrderEl() {
  const order = T.brief.order || Object.keys(BRIEF_PARTS);
  const missing = Object.keys(BRIEF_PARTS).filter((k) => !order.includes(k));
  const full = [...missing.filter((k) => k === "near"), ...order, ...missing.filter((k) => k !== "near")];   // as Today puts them
  const move = (i, d) => { const o = full.slice(); [o[i], o[i + d]] = [o[i + d], o[i]]; setTune({ brief: { ...T.brief, order: o } }); rerender(); };
  const onOf = { horizon: "horizon", radar: "radar", watch: "watch", classic: "classic", wide: "wide", foundations: "foundations" };
  const offNote = (k) => (k === "near" && !["quakes", "fires", "alerts", "roads", "air"].some((x) => T.near[x]) ? "off" : k === "cites" && !T.citeAlerts ? "off" : k === "stories" && !T.brief.stories ? "none" : onOf[k] && !T.brief[onOf[k]] ? "off" : "");
  return el("div", { class: "ctl" }, el("div", { class: "ctl-label" }, "Order"),
    el("p", { class: "fine", style: "margin:2px 0 6px" }, T.brief.order ? "Each part comes whole, in this order, after the alerts and the cover."
      : "The usual order spreads the stories, the classic and the outside paper between the papers. Move any part to set your own."),
    el("ul", { class: "rows" }, full.map((k, i) => el("li", { class: "row ord-row" },
      el("span", { class: "row-name" }, BRIEF_PARTS[k], offNote(k) ? el("span", { class: "fine" }, ` · ${offNote(k)}`) : null),
      el("div", { class: "ord-btns" },
        el("button", { class: "act", "aria-label": `Move ${BRIEF_PARTS[k]} up`, disabled: i === 0, onclick: () => move(i, -1) }, "↑"),
        el("button", { class: "act", "aria-label": `Move ${BRIEF_PARTS[k]} down`, disabled: i === full.length - 1, onclick: () => move(i, 1) }, "↓"))))),
    T.brief.order ? el("button", { class: "fb-forget", onclick: () => { setTune({ brief: { ...T.brief, order: null } }); rerender(); } }, "Back to the usual order") : null);
}

// ── your reading ───────────────────────────────────────────────────────────
function statsSection() {
  const days = Number(TU.span);
  const agg = statsFor(days);
  const kinds = ["paper", ...Object.keys(newsKinds())];
  const sum = [0, 0, 0, 0];
  kinds.forEach((k) => (agg.k[k] || [0, 0, 0, 0]).forEach((n, i) => { sum[i] += n; }));
  const [seen, opened, saved, listened] = sum;
  const out = [segPick(null, [["7", "Last 7 days"], ["30", "Last 30 days"]], TU.span, (v) => { TU.span = v; rerender(); })];
  if (!seen && !opened) {
    out.push(el("div", {}, el("p", { class: "sub" }, "Nothing counted yet. Scroll the feed for a while and come back. A card counts as read once it stays on screen for about a second; opening an abstract, article or PubMed page counts as opened.")));
  } else {
    out.push(el("p", { class: "lede" },
      `You read ${plural(seen, "card")} and opened ${opened.toLocaleString()}`, seen ? ` (${pctOf(opened, seen)}%)` : "", ". ",
      saved || listened ? `${saved ? `Saved ${saved}` : ""}${saved && listened ? ", listened to " : listened ? "Listened to " : ""}${listened ? plural(listened, "episode") : ""}.` : ""));
    const labels = days === 7
      ? agg.daily.map((d) => "SMTWTFS"[new Date(d.d + "T12:00").getDay()])
      : [fmtDate(agg.daily[0].d), "today"];
    out.push(dayBars(agg.daily.map((d) => [d.seen, d.open]), labels),
      el("p", { class: "fine", style: "margin-top:2px" }, el("span", { class: "key", style: "background:var(--h0)" }), " read  ",
        el("span", { class: "key", style: "background:var(--h3)" }, ""), " opened"));

    // by kind: what you open (or save, or listen to) of what you're shown, and what you skip; − and + change
    // the kind's turns in Field or World right here, so what you don't read can go
    const rows = kinds.filter((k) => agg.k[k]).map((k) => {
      const [s = 0, o = 0, sv = 0, l = 0, c = 0] = agg.k[k];
      const used = Math.min(s, o + sv + l);
      return { k, s, used, sv, c, rate: s ? used / s : 0 };
    }).sort((x, y) => y.rate - x.rate);
    const maxRate = Math.max(0.01, ...rows.map((r) => r.rate));
    out.push(tsec("Opened and skipped, by kind", `What you opened, saved or listened to, of what you were shown. Drag to change each kind’s turns in Field or World.`,
      el("ul", { class: "rows" }, rows.map((r) => {
        return el("li", { class: "row use-row" }, el("div", { class: "row-static" },
          el("span", { class: "row-name" }, swatch(r.k), kindLabel(r.k)),
          el("span", { class: "row-fig" }, r.s ? `${pctOf(r.used, r.s)}%` : "—"),
          el("span", { class: "row-sub" }, hbar(r.rate / maxRate, kindColor(r.k)),
            el("span", {}, `${r.used} of ${r.s}${r.sv ? ` · ${r.sv} saved` : ""}${r.s - r.used ? ` · ${r.s - r.used} skipped` : ""}`))),
          turnsSlider(r.k, { id: `use-${r.k}`, label: `Turns in ${GROUP_NAME[kindGroup(r.k)]}` }));
      }))));

    const srcs = Object.entries(agg.s).filter(([, v]) => v[1]).sort((a, b) => b[1][1] - a[1][1] || b[1][0] - a[1][0]).slice(0, 6);
    if (srcs.length) {
      out.push(tsec("Opened most", "Journals and outlets.",
        el("ul", { class: "rows" }, srcs.map(([name, v]) => el("li", { class: "row" }, el("div", { class: "row-static" },
          el("span", { class: "row-name" }, name), el("span", { class: "row-fig" }, String(v[1])),
          el("span", { class: "row-sub" }, `${plural(v[0], "card")} read${v[2] ? `, ${v[2]} saved` : ""}`)))))));
    }
    const sys = S.feed?.systems || {};
    const ys = Object.keys(sys).filter((y) => agg.y[y]).sort((a, b) => agg.y[b][0] - agg.y[a][0]);
    if (ys.length) {
      const maxS = Math.max(...ys.map((y) => agg.y[y][0]));
      out.push(tsec("Papers by organ system", "Papers read, and how many you opened.",
        el("div", { class: "ladder" }, ys.map((y) => el("div", { class: "rung" },
          el("span", {}, sys[y]), el("b", {}, `${agg.y[y][1]} of ${agg.y[y][0]}`), hbar(agg.y[y][0] / maxS, "var(--faint)"))))));
    }
  }
  out.push(el("p", { class: "fine" }, "Counted on this phone only, never sent anywhere. History older than 120 days is dropped."),
    el("div", { class: "link-row" }, twoTap("clear", "Clear reading history", "Tap again to clear", () => {
      stats = { days: {} }; seenToday = { d: "" }; saveStats(); toast("Reading history cleared"); rerender();
    })));
  return el("section", { class: "sect", id: "tune-stats" }, el("h2", {}, "Your reading"), out);
}

// Suggestions from your reading (the last 30 days): each says what it noticed and offers one change.
// Nothing changes until you tap; Not now hides one for a month.
let hintsOff = store.get("hintsOff", null);
if (!hintsOff || typeof hintsOff !== "object" || Array.isArray(hintsOff)) hintsOff = {};
function readingHints(limit = 3) {
  const agg = statsFor(30);
  const cut = localDay(daysAgo(30));
  const off = (id) => hintsOff[id] && hintsOff[id] >= cut;
  const out = [];
  const kinds = ["paper", ...Object.keys(newsKinds())];
  let seen = 0, opened = 0;
  kinds.forEach((k) => { const v = agg.k[k] || []; seen += v[0] || 0; opened += (v[1] || 0) + (v[2] || 0) + (v[3] || 0); });
  // kinds you open far more, or far less, than the rest of the feed
  if (opened && seen >= 30) {
    const avg = opened / seen;
    for (const k of kinds.filter((x) => x !== "paper")) {
      const v = agg.k[k] || [];
      const s = v[0] || 0, o = (v[1] || 0) + (v[2] || 0) + (v[3] || 0), w = T.mix[k] ?? 1, name = kindLabel(k);
      if (s >= 12 && o / s >= 1.6 * avg && w < 4) {
        out.push({ id: `more:${k}`, text: `You open ${name} ${(o / s / avg).toFixed(1)}× as often as the rest of the feed.`,
          label: `Give ${name} more turns`, apply: () => { setTune({ mix: { ...T.mix, [k]: w + 1 } }); toast(`${kindLabel(k)}: ${w + 1} turns per round`); } });
      } else if (s >= 25 && o / s <= 0.35 * avg && w > 0) {
        out.push({ id: `less:${k}`, text: `You open ${pctOf(o, s)}% of ${name} cards, well below your average of ${pctOf(opened, seen)}%.`,
          label: w - 1 ? `Fewer ${name}` : `Take ${name} out of ${GROUP_NAME[kindGroup(k)]}`,
          apply: () => { setTune({ mix: { ...T.mix, [k]: w - 1 } }); toast(w - 1 ? `${kindLabel(k)}: ${w - 1} turn per round` : `${kindLabel(k)} left ${GROUP_NAME[kindGroup(k)]}`); } });
      }
    }
  }
  const outlets = new Set((S.news?.sources || []).map((x) => x.name));
  const muted = new Set(T.mutedSources || []);
  for (const [name, v] of Object.entries(agg.s)) {
    const [, o = 0, sv = 0, l = 0, c = 0] = v;
    const f = outlets.has(name) ? `src:${name}` : `jr:${name}`;
    // an outlet you keep clearing and never open
    if (outlets.has(name) && !muted.has(name) && c >= 6 && !o && !sv && !l && T.taste[f] == null) {
      out.push({ id: `drop:${name}`, text: `You cleared ${c} stories from ${name} this month and opened none.`,
        label: `Less from ${name}`, apply: () => { setTaste(f, -1); toast(`Less from ${name}. Undo in Tune → Feed → What you like.`); } });
    }
    // a journal or outlet you save from often
    if (sv >= 3 && (T.taste[f] ?? 0) < 1 && tasteW(f) < 1) {
      out.push({ id: `keep:${name}`, text: `You saved ${sv} ${outlets.has(name) ? "stories" : "papers"} from ${name} this month.`,
        label: `More from ${name}`, apply: () => { setTaste(f, 1); toast(`More from ${name}. Undo in Tune → Feed → What you like.`); } });
    }
  }
  if ((whyTally.weak || 0) >= 5 && T.order !== "ranked") {
    out.push({ id: "rank", text: `You’ve cleared ${whyTally.weak} papers as weak studies.`,
      label: "Put stronger evidence first", apply: () => { setTune({ order: "ranked" }); toast("Papers ranked: evidence, size and freshness"); } });
  }
  return out.filter((h) => !off(h.id)).slice(0, limit);
}
// Quick: a line when decisions are waiting (they live in Tune → Decide, decide.js)
function hintsSection() {
  const n = typeof pendingDecisions === "function" ? pendingDecisions().length : 0;
  if (!n) return null;
  return el("section", { class: "sect", id: "tune-hints" },
    el("div", { class: "link-row", style: "margin:0;align-items:center;justify-content:space-between" },
      el("span", {}, `${plural(n, "decision")} waiting`),
      el("button", { class: "act", onclick: () => setPane("decide") }, "Decide")));
}

function feedNowSection() {
  const R = {};
  const list = ["all", "world"].flatMap((kind) => filtered({ kind, system: "all", strong: false, topic: null }, R).filter((i) => i.type !== "top" && !SPECIAL.has(i.type)));
  const by = {};
  list.forEach((i) => { const k = i.type === "paper" ? "paper" : i.kind; by[k] = (by[k] || 0) + 1; });
  const parts = ["paper", ...Object.keys(newsKinds())].filter((k) => by[k]).map((k) => [by[k], kindColor(k), kindLabel(k), k]);
  const left = [
    R.capped ? `${R.capped.toLocaleString()} held back by the per-outlet limit` : null,
    R.off ? `${R.off.toLocaleString()} from kinds you turned off` : null,
    R.muted ? `${R.muted.toLocaleString()} muted` : null,
    R.pending ? `${R.pending.toLocaleString()} papers waiting for an abstract` : null,
    R.areaOff ? `${R.areaOff.toLocaleString()} papers from areas you turned off` : null,
    R.dupes ? `${R.dupes.toLocaleString()} repeat headlines` : null,
    R.story ? `${plural(R.story, "story", "stories")} folded into another piece’s card on the same news` : null,
    R.obits ? `${plural(R.obits, "death notice")} few outlets ran` : null,
  ].filter(Boolean);
  return tsec("Your feed right now", `Field and World have ${plural(list.length, "card")}, going back ${S.feed?.settings?.keep_days || 180} days for papers.`,
    stack(parts), legend(parts),
    left.length ? el("p", { class: "fine" }, `Left out of Field and World: ${left.join("; ")}. Each kind’s chip still shows its full list.`) : null,
    el("div", { class: "link-row" }, el("button", { class: "act", onclick: () => setPane("algorithms") }, "Change the mix"),
      el("button", { class: "act", onclick: () => setPane("algorithms", "tune-hidden") }, "What your filters hid")));
}

// ── interests ──────────────────────────────────────────────────────────────
const FOLLOW_IDEAS = ["TAVR", "PSMA", "FAPI", "theranostics", "LI-RADS", "CAD-RADS", "photon-counting", "appropriateness criteria", "amyloid", "incidental"];
// Papers: your weekly goal, highly cited papers among the new ones, and your reading route
function papersSection() {
  const st = typeof routeState === "function" ? routeState() : null;
  const setPlan = (k, v) => { setTune({ plan: { ...T.plan, [k]: v } }); rerender(); };
  const jrs = Object.entries((S.feed?.items || []).reduce((o, p) => ((o[p.journal] = (o[p.journal] || 0) + 1), o), {})).sort((a, b) => b[1] - a[1]).map(([j]) => j);
  const tocOpts = [...new Set([...T.plan.toc, ...jrs.slice(0, 16)])];
  return el("section", { class: "sect", id: "tune-papers" }, el("h2", {}, "Papers"),
    el("p", { class: "sub" }, "A high-yield week instead of a count: lights at the top of Today, Papers and World come on as you go. A paper counts as read when you open it, review it or mark it as changing your practice."),
    slider({ id: "plan-review", label: "Reviews or practice-changers a week", sub: "A comprehensive review or updated guideline, like a RadioGraphics article or a new RADS version: 30–45 minutes.",
      value: T.plan.review, min: 0, max: 3, fmt: (v) => (v ? String(v) : "Off"), impact: planImpact("r"), commit: (v) => setPlan("review", v) }),
    slider({ id: "plan-studies", label: "Primary studies a week", sub: "Original research in your areas, read for the methods, the sensitivity and specificity trade-offs and the pitfalls: 20–30 minutes each.",
      value: T.plan.studies, min: 0, max: 5, fmt: (v) => (v ? String(v) : "Off"), impact: planImpact("p"), commit: (v) => setPlan("studies", v) }),
    el("div", { class: "ctl" }, el("div", { class: "ctl-label" }, "Tables of contents to scan each month"),
      el("p", { class: "fine", style: "margin:2px 0 6px" }, "Read the titles, and the abstract and key figure of any that catch you."),
      el("div", { class: "chips wrap" }, tocOpts.map((j) => el("button", { class: "chip", "aria-pressed": String(T.plan.toc.includes(j)),
        onclick: () => setPlan("toc", T.plan.toc.includes(j) ? T.plan.toc.filter((x) => x !== j) : [...T.plan.toc, j].slice(0, 8)) }, jrShort(j))))),
    slider({ id: "plan-flags", label: "Papers to flag each month", sub: "From the tables of contents, to read in full (the plan asks for 2 to 4).",
      value: T.plan.flags, min: 0, max: 6, fmt: (v) => (v ? String(v) : "Off"), impact: flagsImpact, commit: (v) => setPlan("flags", v) }),
    slider({ id: "world-quota", label: "World: national and markets", sub: "Stories each from U.S. & World and Business. Lights at the top of World and Today; stories from kinds still dark come first.",
      value: T.worldQuota.n, min: 0, max: 5, fmt: (v) => (v ? `${v} each a ${T.worldQuota.per}` : "Off"), impact: worldImpact("n"),
      commit: (v) => { setTune({ worldQuota: { ...T.worldQuota, n: v } }); rerender(); } }),
    slider({ id: "world-rest", label: "World: everything else", sub: "Stories each from Science, Reno & Tahoe and Sci-fi.",
      value: T.worldQuota.rest, min: 0, max: 3, fmt: (v) => (v ? `${v} each a ${T.worldQuota.per}` : "Off"), impact: worldImpact("rest"),
      commit: (v) => { setTune({ worldQuota: { ...T.worldQuota, rest: v } }); rerender(); } }),
    T.worldQuota.n || T.worldQuota.rest ? segPick(null, [["day", "Each day"], ["week", "Each week"]], T.worldQuota.per, (v) => { setTune({ worldQuota: { ...T.worldQuota, per: v } }); rerender(); }) : null,
    slider({ id: "goal", label: "A count of papers a week (optional)", value: T.goal, min: 0, max: 60, fmt: (v) => (v ? `${v} a week` : "None"), impact: goalImpact,
      commit: (v) => { setTune({ goal: v }); rerender(); } }),
    slider({ id: "cited", label: "Highly cited papers in Papers", sub: "Papers from Most important you haven’t opened, best first.", value: T.cited,
      ladder: [0, 3, 4, 5, 6, 8, 10, 15, 20], fmt: (v) => (v ? `1 after every ${v}` : "None"), impact: citedImpact,
      commit: (v) => { setTune({ cited: v }); rerender(); } }),
    el("div", { class: "switch-row" },
      el("div", {}, el("div", { class: "ctl-label", style: "margin:0" }, st ? `Route: ${route.label}` : "Reading route"),
        el("p", { class: "fine", style: "margin:2px 0 0" }, st ? `${st.done} of ${st.total} read. ${st.next ? `Next: ${(fdMeta(st.next)?.label || paperById(st.next)?.title || "").slice(0, 90)}` : "All read."}`
          : "One topic in order: the basics from Foundations, its guidelines, its most-cited papers, then the best new ones.")),
      el("button", { class: "act", onclick: st ? openRoute : () => openRoutePicker() }, st ? "Open" : "Choose")));
}
// an area's weight, 0 (off) to 3 (more), as a slider with what it does to your next papers
function areaSlider(a, info, { redraw, sub } = {}) {
  return slider({ id: `area-${a}`, label: info?.label || a, sub, value: T.areas[a] ?? 2, min: 0, max: 3, step: 0.1,
    ticks: ["Off", "Less", "Normal", "More"], fmt: (v) => (v ? `${areaWord(v)} · ${v.toFixed(1)}` : "Off"), impact: areaImpact(a),
    commit: (v) => setArea(a, v, redraw) });
}
function areasSection() {
  return el("section", { class: "sect", id: "tune-areas" }, el("h2", {}, "Areas"),
      el("p", { class: "sub" }, "How much of your feed each area gets. Off hides it everywhere: Field, Papers, Today and Most important."),
      areaList().map(([a, info]) => areaSlider(a, info, { sub: info.about })));
}
function followSection() {
  const re = followRe();
  const count = (term) => {
    const r = wordRe([term]);
    if (!r) return 0;
    return (S.feed?.items || []).filter((p) => r.test(`${p.title} ${p.conclusion?.text || ""}`)).length
      + (S.news?.items || []).filter((n) => r.test(`${n.title} ${n.summary || ""}`)).length;
  };
  const input = el("input", { type: "text", class: "text-in", placeholder: "A word or phrase, like TAVR", "aria-label": "Word to follow",
    value: TU.followDraft || "", autocapitalize: "off", autocomplete: "off", enterkeyhint: "done" });
  const add = (w0) => {
    const w = (w0 ?? input.value).trim();
    TU.followDraft = "";
    if (!w || T.follow.some((x) => x.toLowerCase() === w.toLowerCase())) { input.value = ""; return; }
    setTune({ follow: [...T.follow, w] }); toast(`Following “${w}”`); rerender();
  };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); add(); } });
  input.addEventListener("input", () => { TU.followDraft = input.value; });
  return el("section", { class: "sect", id: "tune-follow" }, el("h2", {}, "Following"),
      el("p", { class: "sub" }, "Papers and news that mention these get a Following chip of their own and a tag on the card. Whole words; end one with * for any ending, like radiolog*."),
      el("div", { class: "word-add" }, input, el("button", { class: "act", onclick: () => add() }, "Follow")),
      T.follow.length ? el("div", { class: "chips wrap" }, T.follow.map((w) => el("button", { class: "chip", "aria-pressed": "true", "aria-label": `Stop following ${w}`,
        onclick: () => { setTune({ follow: T.follow.filter((x) => x !== w) }); rerender(); } }, `${w} · ${count(w)}  ✕`))) : null,
      el("div", { class: "ctl-label" }, "Ideas"),
      el("div", { class: "chips wrap" }, FOLLOW_IDEAS.filter((w) => !T.follow.some((x) => x.toLowerCase() === w.toLowerCase()))
        .map((w) => el("button", { class: "chip", onclick: () => add(w) }, `+ ${w}`))),
      re ? el("p", { class: "fine" }, `${plural(followingList(null).length, "item")} match right now.`) : null);
}
function chipsSection() {
  const systems = S.feed?.systems || {};
  return el("section", { class: "sect" }, el("h2", {}, "Filter chips"),
      el("p", { class: "sub" }, "Which organ-system chips appear at the top of the feed."),
      el("div", { class: "chips wrap" }, Object.entries(systems).map(([k, label]) => el("button", { class: "chip", "aria-pressed": String(!T.hiddenSystems.includes(k)),
        onclick: () => { setTune({ hiddenSystems: T.hiddenSystems.includes(k) ? T.hiddenSystems.filter((x) => x !== k) : [...T.hiddenSystems, k] }); rerender(); } }, label))));
}
function fetchSection() {
  return el("section", { class: "sect" }, el("h2", {}, "Change what Readout fetches"),
      el("p", { class: "sub" }, "The areas’ journals and searches, the news outlets and the Explore topics live in files on GitHub. Edit one there and the next update uses it."),
      settingsList([
        ...areaList().map(([a, info]) => `${info.label || a}: ${(info.streams || []).length || "—"} PubMed searches; papers stay ${info.keep_days || 180} days.`),
        `${(S.news?.sources || []).length} news outlets; ${(S.explore?.topics || []).length} Explore topics.`,
      ]),
      el("div", { class: "link-row" },
        linkBtn(`${GH}/edit/main/config/feeds.yaml`, "Areas and journals"),
        linkBtn(`${GH}/edit/main/config/news.yaml`, "News outlets"),
        linkBtn(`${GH}/edit/main/config/topics.yaml`, "Explore topics")));
}

// what you've told Readout you like (learn.js), every rating in one place
const FEATURE_ORDER = ["sys", "tp", "jr", "ds", "src", "fl", "cat", "by", "wk", "wt", "wc", "wp", "wa", "wo", "wph"];
const byFeature = (a, b) => FEATURE_ORDER.indexOf(a.split(":")[0]) - FEATURE_ORDER.indexOf(b.split(":")[0])
  || featureName(a)[0].localeCompare(featureName(b)[0]);
function tasteRow(f, extra) {
  const [name, kind] = featureName(f);
  const v = T.taste[f];
  const lw = T.learned[f] || 0;
  return el("div", { class: "fb-row" + (v === 0 ? " pinned" : "") },
    el("div", { class: "fb-name" }, el("b", {}, name), el("span", {}, kind),
      v == null && lw ? el("span", { class: "fb-learned" }, lw > 0 ? "leaning more" : "leaning less") : null),
    el("div", { class: "seg fb-seg", role: "group", "aria-label": name },
      [[HIDE, "Hide"], [-1, "Less"], [0, "Same"], [1, "More"]].map(([x, l]) => el("button", { "aria-pressed": String(tastePressed(f, x)),
        onclick: () => { setTaste(f, x); rerender(); } }, l))),
    extra || null);
}
function tasteSection() {
  const rated = Object.keys(T.taste).sort(byFeature);
  const learned = Object.keys(T.learned).filter((f) => T.taste[f] == null).sort((a, b) => Math.abs(T.learned[b]) - Math.abs(T.learned[a])).slice(0, 30);
  const nReacts = Object.keys(T.reacts).length;
  const forget = (f) => el("button", { class: "fb-forget", onclick: () => {
    const l = { ...T.learned }; delete l[f]; setTune({ learned: l }); rerender();
  } }, "Forget what Readout learned");
  const subjects = Object.keys(FLAVORS).map((k) => `fl:${k}`).filter((f) => T.taste[f] == null);
  return el("section", { class: "sect", id: "tune-taste" }, el("h2", {}, "What you like"),
    el("p", { class: "sub" }, "Tap Rate on any card to say what you think of its organ system, topic, journal, kind of study, outlet, subject, writer or authors. More moves those cards up, Less moves them down, Hide takes them out of every list."),
    rated.length ? el("div", { class: "taste-list" }, el("div", { class: "ctl-label" }, `You chose (${rated.length})`), rated.map((f) => tasteRow(f)))
      : el("p", { class: "nothing" }, "Nothing rated yet."),
    learned.length ? el("div", { class: "taste-list" }, el("div", { class: "ctl-label" }, "Learned from what you rated, opened and saved"),
      el("p", { class: "fine", style: "margin:2px 0 8px" }, "More like this, Less like this and Not for me nudge these; opening, saving or listening nudges them a little toward more. Choose one to make it exact."),
      learned.map((f) => tasteRow(f, forget(f)))) : null,
    segPick("Learn from what you open and save", [["off", "Off"], [1, "A little"], [2, "More"]], T.learnImplicit ? T.learnRate : "off",
      (v) => { setTune(v === "off" ? { learnImplicit: false } : { learnImplicit: true, learnRate: Number(v) }); rerender(); },
      "Each card you open, save or listen to nudges its organ system, topic, journal, outlet and subjects toward more: a tenth of a More like this (a quarter for a save), or twice that. Nothing you skip or clear counts against anything; only Less like this and Not for me do. Names in bylines are never learned."),
    segPick("What Readout learned fades", [[30, "In a month"], [120, "In 4 months"], [365, "In a year"], [0, "Never"]], T.fade,
      (v) => { setTune({ fade: Number(v) }); rerender(); },
      "How long until a learned leaning is down by half, so an old phase or a one-off rating doesn’t steer the feed for good. Your own choices above never fade."),
    el("details", { class: "outlets" },
      el("summary", {}, "Subjects you can rate", el("span", { class: "fine" }, `${subjects.length}`)),
      el("p", { class: "fine", style: "margin:0 0 6px" }, "Found by words in the title and conclusion, in papers and news alike."),
      el("div", { class: "taste-list" }, subjects.map((f) => tasteRow(f)))),
    rated.length || nReacts || learned.length ? el("div", { class: "link-row" },
      rated.length ? twoTap("tasteClear", "Clear your choices", "Tap again to clear", () => { setTune({ taste: {} }); toast("Choices cleared"); rerender(); }) : null,
      nReacts || learned.length ? twoTap("learnClear", "Forget everything learned", "Tap again to forget", () => { setTune({ learned: {}, reacts: {} }); taught = {}; store.set("taught", taught); toast("Readout forgot what it learned"); rerender(); }) : null) : null);
}

function meetingsSection() {
  const ms = S.news?.meetings || [];
  const gone = store.get("meetingsClosed", {}) || {};
  return el("section", { class: "sect", id: "tune-meetings" }, el("h2", {}, "Meetings"),
    el("p", { class: "sub" }, "Four months ahead, a banner under the chips counts down to each meeting that’s on; ✕ closes it. From a week before until a week after, a chip gathers the news that mentions it."),
    ms.length ? ms.map((m) => {
      const on = meetingOn(m);
      return el("div", {},
        switchRow(m.name, `${fmtRange(m.start, m.end)}, ${m.start.slice(0, 4)}${m.place ? `, ${m.place}` : ""}. ${whenText(m)[0].toUpperCase()}${whenText(m).slice(1)}.`, on,
          (v) => { setTune({ meetings: { ...T.meetings, [m.id]: v } }); renderBanner(); rerender(); }),
        on && gone[m.id] ? el("button", { class: "fb-forget", onclick: () => {
          delete gone[m.id]; store.set("meetingsClosed", gone); renderBanner(); rerender();
        } }, "Show its banner again") : null);
    }) : el("p", { class: "nothing" }, "The meeting list arrives with the next news update."),
    el("div", { class: "link-row" }, linkBtn(`${GH}/edit/main/config/meetings.yaml`, "Edit the meeting list")));
}

// ── feed rules ─────────────────────────────────────────────────────────────
function presentKinds() {
  const ks = [];
  if (S.feed?.items?.length) ks.push("paper");
  const counts = {};
  (S.news?.items || []).forEach((i) => { counts[kindOf(i)] = (counts[kindOf(i)] || 0) + 1; });
  Object.keys(newsKinds()).forEach((k) => { if (counts[k]) ks.push(k); });
  return ks;
}

function alertsSection() {
  const n = activeAlerts().length;
  return el("section", { class: "sect", id: "tune-alerts" }, el("h2", {}, "Alerts"),
    el("p", { class: "sub" }, "Rare, and pinned at the top of Field and Today for a while (a week, unless you change it below). A news story counts only when two independent sources carry it (copies of one press release or wire story count once), or the FDA or a society says it itself; new guidelines also come straight from PubMed."),
    Object.entries(ALERT_GROUPS).map(([k, [name, what]]) => switchRow(name, what, T.alerts[k] !== false,
      (on) => { setTune({ alerts: { ...T.alerts, [k]: on } }); S.feedDirty = true; rerender(); })),
    el("div", { class: "link-row" }, el("button", { class: "act", onclick: openAlerts }, n ? `This week’s alerts (${n})` : "This week’s alerts")),
    advanced("alerts",
      stepRow("Pinned for", "How long an alert stays at the top.", T.alertDays, { min: 1, max: 14, unit: T.alertDays === 1 ? "day" : "days" },
        (v) => { setTune({ alertDays: v }); rerender(); }),
      stepRow("At the top at once", "The rest are under “more”. 0 keeps them off the top; This week’s alerts still lists them.", T.alertMax, { min: 0, max: 6 },
        (v) => { setTune({ alertMax: v }); rerender(); }),
      switchRow("Two of one kind", "Off: one alert per kind at the top (two FDA actions: the newest, and “1 more”).", T.alertTwo,
        (on) => { setTune({ alertTwo: on }); rerender(); }),
      el("p", { class: "fine" }, "How big a story must be to be an alert (independent sources, which agents and societies count, which trial results) is in Tune → You → News and Watch → Change settings.")),
    typeof pushSectionEl === "function" ? pushSectionEl() : null,
    typeof citeSettingEl === "function" ? citeSettingEl() : null);
}

// ── what your filters hid ──────────────────────────────────────────────────
// Each paper and story from the last week that a filter kept out of Everything, under the first
// filter that caught it, so a mute or rating that hides too much is easy to see and undo.
// what your filters kept out (the same for a while: Tune asks several times as it draws)
let hidMemo = { key: null, days: {} };
function hiddenReport(days = 7) {
  const key = [T, S.news?.generated, S.feed?.generated, S.watch?.generated, localDay(), clearedCount()].map((x) => (typeof x === "object" ? (x === T ? "T" : "") : x)).join("|");
  if (hidMemo.key !== key || hidMemo.t !== T) hidMemo = { key, t: T, days: {} };
  return (hidMemo.days[days] ||= hiddenReportNow(days));
}
function hiddenReportNow(days = 7) {
  const cut = Date.now() - days * 864e5;
  const groups = new Map();
  const add = (key, label, kind, it, undo) => {
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { key, label, kind, undo, items: [] }));
    g.items.push(it);
  };
  const words = (T.mutedWords || []).map((w) => [w, wordRe([w])]).filter(([, re]) => re);
  const mutedSrc = new Set(T.mutedSources || []);
  const taste = hasTaste();
  const papers = (S.feed?.items || []).filter((p) => (Date.parse(p.added || p.epub || "") || 0) >= cut).map((p) => ({ ...p, type: "paper" }));
  const news = (S.news?.items || []).filter((n) => (Date.parse(n.date || "") || 0) >= cut).map((n) => ({ ...n, type: "news", kind: kindOf(n) }));
  let total = 0;
  for (const it of papers.concat(news)) {
    total++;
    const isNews = it.type === "news";
    if (isNews && mutedSrc.has(it.source)) {
      add(`src:${it.source}`, `Muted outlet: ${it.source}`, "outlet", it, () => setTune({ mutedSources: T.mutedSources.filter((n) => n !== it.source) }));
      continue;
    }
    const w = words.find(([, re]) => mutedHit(it, re));
    if (w) { add(`w:${w[0]}`, `Muted “${w[0]}”`, "word", it, () => setTune({ mutedWords: T.mutedWords.filter((x) => x !== w[0]) })); continue; }
    const rh = ruleHit(it);
    if (rh) { add(`r:${ruleKey(rh.r)}`, `Topic filter: ${ruleName(rh.r)}`, "topic", it, () => removeRule(rh.r)); continue; }
    if (taste && tasteOf(it) === -Infinity) {
      const f = featuresOf(it).concat(byFeatures(it)).find((x) => T.taste[x] === HIDE);
      if (f) {
        const [name, kind] = featureName(f);
        add(`t:${f}`, `Hidden ${kind.toLowerCase()}: ${name}`, "rating", it, () => setTaste(f, 0));
        continue;
      }
    }
    if (isNews && tooOld(it)) { add(`age:${it.kind}`, `${kindLabel(it.kind)} older than ${plural(T.maxAge[it.kind], "day")}`, "kind", it, () => { const m = { ...T.maxAge }; delete m[it.kind]; setTune({ maxAge: m }); }); continue; }
    if (isNews && obitHidden(it)) { add("obits", T.obits === "none" ? "Death notices (all)" : "Death notices few outlets ran", "obit", it, () => setTune({ obits: "all" })); continue; }
    if (!isNews && !homeArea(it)) { add("area", "Papers from areas you turned off", "area", it, null); continue; }
    if (!isNews && T.hidePending && (it.conclusion?.kind || "none") === "none") { add("pending", "Papers waiting for an abstract", "pending", it, () => setTune({ hidePending: false })); continue; }
    if (isNews && (T.mix[it.kind] ?? 1) <= 0) add(`kind:${it.kind}`, `${kindLabel(it.kind)}, turned off in ${GROUP_NAME[kindGroup(it.kind)]}`, "kind", it, () => setTune({ mix: { ...T.mix, [it.kind]: 1 } }));
  }
  // Watch: changes hidden by a word or a rating (followed trials always show)
  const wcut = localDay(daysAgo(days));
  for (const e of typeof wFeatures === "function" ? S.watch?.events || [] : []) {
    if (!e?.id || !e.title || (e.seen || e.date || "") < wcut || wFollowing(e.nct)) continue;
    total++;
    const it = wItem(e);
    const wr = !wWordMuted(e) && ruleHit(it);
    if (wr) { add(`r:${ruleKey(wr.r)}`, `Topic filter: ${ruleName(wr.r)}`, "topic", it, () => removeRule(wr.r)); continue; }
    if (wMuted(e)) {
      const w = T.watch.mute.find((x) => wordRe([x])?.test(wName(e)));
      add(`ww:${w}`, `Hidden from Watch: “${w}”`, "word", it, () => setTune({ watch: { ...T.watch, mute: T.watch.mute.filter((x) => x !== w) } }));
      continue;
    }
    if (taste && wTaste(e) === -Infinity) {
      const f = wFeatures(e).find((x) => T.taste[x] === HIDE);
      if (f) { const [name, kind] = featureName(f); add(`t:${f}`, `Hidden ${kind.toLowerCase()}: ${name}`, "rating", it, () => setTaste(f, 0)); }
    }
  }
  const list = [...groups.values()].sort((a, b) => b.items.length - a.items.length);
  list.forEach((g) => { g.lot = (g.kind === "word" || g.kind === "rating" || g.kind === "outlet" || g.kind === "topic") && (g.items.length >= 25 || g.items.length >= total * 0.05); });
  return { list, total, hidden: list.reduce((a, g) => a + g.items.length, 0), days };
}
const UNDO_LABEL = { topic: "Remove the filter", word: "Unmute", outlet: "Unmute", rating: "Show again", obit: "Show all", pending: "Show them", kind: "Turn back on" };
function openHidden(g) {
  const day = (it) => (it.type === "watch" ? String(it.date || "").slice(0, 10) : dayOf(it));
  const row = (it) => el("li", { class: "news-item" }, el("button", { class: "w-row",
    onclick: () => (it.type === "watch" ? openWatchEvent(it.ev) : it.type === "paper" ? openAbstract(it) : window.open(safeUrl(it.link), "_blank", "noopener")) },
    el("span", { class: "news-src" }, el("b", {}, it.type === "watch" ? WATCH_SHORT[it.ev.kind] || "Watch" : it.type === "paper" ? it.journal : srcName(it.source)), el("span", {}, fmtDate(day(it)))),
    el("span", { class: "news-title" }, it.title)));
  openSheet(
    el("h2", { id: "sheet-title" }, g.label),
    el("p", { class: "sheet-meta" }, el("span", {}, `${plural(g.items.length, g.items[0]?.type === "watch" ? "Watch change" : "card")} kept out in the last 7 days`)),
    g.lot ? el("p", { class: "fine warn-text" }, "That’s a lot for one filter: check the list for cards you’d have wanted.") : null,
    el("ul", { class: "rows" }, g.items.sort((a, b) => (day(a) < day(b) ? 1 : -1)).slice(0, 100).map(row)),
    g.items.length > 100 ? el("p", { class: "fine" }, `And ${g.items.length - 100} more.`) : null,
    el("div", { class: "link-row" },
      g.undo ? el("button", { class: "act", onclick: () => { g.undo(); closeSheet(); toast("Done: they’re back"); if (S.tab === "tune") rerender(); } }, UNDO_LABEL[g.kind] || "Undo")
        : el("button", { class: "act", onclick: () => { closeSheet(); setPane("interests", "tune-areas"); } }, "Areas")));
}
function hiddenSection() {
  const r = hiddenReport(7);
  return el("section", { class: "sect", id: "tune-hidden" }, el("h2", {}, "What your filters hid"),
    el("p", { class: "sub" }, r.hidden ? `In the last 7 days your filters kept ${plural(r.hidden, "item")} of ${r.total.toLocaleString()} out of Everything and Watch. Each counts under the first filter that caught it. Kind chips and search still show papers and stories.`
      : "Nothing in the last 7 days. Topic filters, mutes, ratings set to Hide, death notices and areas you turn off show here with what they kept out."),
    r.list.length ? el("ul", { class: "rows" }, r.list.map((g) => el("li", { class: "row hid-row" },
      el("button", { class: "hid-b", onclick: () => openHidden(g) },
        el("span", { class: "row-name" }, g.label, g.lot ? el("span", { class: "w-major" }, "hides a lot") : null),
        el("span", { class: "hid-n" }, String(g.items.length)))))) : null);
}

function resetSection() {
  return el("section", { class: "sect" }, el("h2", {}, "Start over"),
      el("p", { class: "sub" }, "Puts areas, following, the mix, paper order, mutes and trend rules back to how they came. Your reading history, saved items, ratings and reading settings stay."),
      el("div", { class: "link-row" }, twoTap("reset", "Reset feed rules", "Tap again to reset", () => {
        const keep = { mutedSources: [], mutedWords: [], rules: RULE_DEFAULTS };
        const mine = Object.fromEntries(["textSize", "library", "startOn", "brief", "guess", "pictures", "allBylines", "meetings", "taste", "learned", "reacts", "learnedAt", "learnImplicit", "learnRate", "fade"].map((k) => [k, T[k]]));
        T = { ...TUNE_DEFAULTS, ...keep, ...mine }; store.set("tune", T); S.feedDirty = true; S.exploreKey = null;
        toast("Feed rules reset"); rerender();
      })));
}

function importantSection() {
  const I = S.important;
  return el("section", { class: "sect", id: "tune-important" }, el("h2", {}, "Most important papers"),
    el("p", { class: "sub" }, I
      ? `Ranked weekly from ${I.stats.checked.toLocaleString()} papers in your journals over the last ${I.settings.years} years, by citations against papers of the same age.`
      : "Ranked weekly by citations against papers of the same age. Not built yet."),
    switchRow("Include reviews, meta-analyses and guidelines", "Off: original research only.", T.impReviews,
      (on) => { setTune({ impReviews: on }); rerender(); }));
}

// how old a story of each kind can be, anywhere in the feed
function ageEl(ks) {
  return el("div", { class: "ctl" }, el("div", { class: "ctl-label" }, "Oldest story shown"),
    el("p", { class: "fine", style: "margin:2px 0 6px" }, "Per kind of news, in every list. Past 60 days, it’s whatever the job keeps."),
    ks.filter((k) => k !== "paper").map((k) => stepRow(kindLabel(k), null, T.maxAge[k] ?? null, { min: 1, max: 60, unit: (T.maxAge[k] ?? 0) === 1 ? "day" : "days", empty: "Any age" },
      (v) => { const m = { ...T.maxAge }; if (v == null) delete m[k]; else m[k] = v; setTune({ maxAge: m }); rerender(); })));
}
// one outlet: its stories a day in Everything (your number, or the usual), and Hide/Less/Same/More (as in Rate)
function outletRowEl(x, capOnly = false) {
  const setCap = (name, v) => { const c = { ...T.capBy }; if (v == null) delete c[name]; else c[name] = v; setTune({ capBy: c }); rerender(); };
  const own = T.capBy[x.name];
  const usual = x.kind === "industry" && !T.cap ? null : T.cap ? outletLimit(x.name) : null;
  const tw = T.taste[`src:${x.name}`] ?? 0;
  return el("div", { class: "ol-row" + (capOnly ? " cap-only" : "") + (own != null || (!capOnly && tw) ? " changed" : "") },
    el("div", { class: "ol-name" }, capOnly ? el("span", { class: "fine" }, "In the feed a day") : el("b", {}, x.name),
      el("span", { class: "fine" }, own != null ? `your number${usual != null ? ` (usually ${usual})` : ""}` : usual == null ? "no limit" : `usually ${usual} a day`)),
    numStep(own ?? usual ?? null, { min: 0, max: 20, empty: "No limit", unit: "a day" }, (v) => setCap(x.name, v), `${x.name}, stories a day`),
    capOnly ? null : el("select", { class: "ol-taste", "aria-label": `What you think of ${x.name}`, onchange: (e) => { setTaste(`src:${x.name}`, Number(e.currentTarget.value)); rerender(); } },
      [[HIDE, "Hide"], [-1, "Less"], [0, "Same"], [1, "More"]].map(([v, l]) => el("option", { value: v, ...(tw === v ? { selected: true } : {}) }, l))),
    own != null ? el("button", { class: "inline-link", onclick: () => setCap(x.name, null) }, "Usual") : null);
}
// each outlet: stories a day in Everything, and what you think of it (the same as Rate)
let outletOpen = new Set();
function outletsEl() {
  const sources = (S.news?.sources || []).filter((x) => x.name);
  if (!sources.length) return null;
  const byKind = {};
  sources.forEach((x) => { (byKind[x.kind || "industry"] ||= []).push(x); });
  return el("div", { class: "ctl" }, el("div", { class: "ctl-label" }, "Each outlet"),
    el("p", { class: "fine", style: "margin:2px 0 6px" }, "Stories a day in Field or World (0 keeps it to its own chip), and Hide, Less, Same or More, as in Rate. What the job fetches is in Tune → You → News → Change settings."),
    Object.keys(newsKinds()).filter((k) => byKind[k]).map((k) => el("details", { class: "outlets", ...(outletOpen.has(k) ? { open: true } : {}),
      ontoggle: (e) => { if (e.currentTarget.open) outletOpen.add(k); else outletOpen.delete(k); } },
      el("summary", {}, swatch(k), kindLabel(k), el("span", { class: "fine" }, String(byKind[k].length))),
      byKind[k].map((x) => outletRowEl(x)))));
}
// a kind's turns per round in Field or World, as a slider; draft: the section's preview follows along
function setTurns(k, v, redraw = rerender) {
  const next = { ...T.mix, [k]: v }, g = kindGroup(k);
  if (!presentKinds().some((x) => kindGroup(x) === g && (next[x] ?? 1) > 0)) { toast(`Keep at least one kind in ${GROUP_NAME[g]}`); redraw(); return; }
  setTune({ mix: next }); redraw();
}
function turnsSlider(k, { draft, label, redraw = rerender, id } = {}) {
  return slider({ id: id || `mix-${k}`, label: label || el("span", { class: "row-name" }, swatch(k), kindLabel(k)), value: T.mix[k] ?? 1, min: 0, max: 6, step: 0.1,
    color: kindColor(k), fmt: fmtTurns, impact: mixImpact(k, draft), commit: (v) => setTurns(k, v, redraw) });
}
function mixSection() {
  const ks = presentKinds();
  const live = { strip: {}, data: {}, ready: false };
  const paintStrip = (g, list) => {
    const seq = list.slice(0, 24).map(itemKind);
    live.strip[g]?.replaceChildren(...seq.map((k) => el("i", { class: k === "sff" ? "round" : "", style: `background:${kindColor(k)}` })));
    live.strip[g]?.setAttribute("aria-label", `Next 24 cards in ${GROUP_NAME[g]}: ${seq.map(kindLabel).join(", ")}`);
  };
  // while you drag one kind, the strip and the other kinds' figures show the draft
  const draft = (list, k, v) => {
    if (!live.ready) return;
    const g = kindGroup(k);
    paintStrip(g, list);
    for (const x of ks.filter((y) => kindGroup(y) === g && y !== k)) {
      const w = T.mix[x] ?? 1, W = ks.filter((y) => kindGroup(y) === g).reduce((a, y) => a + (y === k ? v : T.mix[y] ?? 1), 0);
      const c = list.slice(0, 24).filter((i) => itemKind(i) === x).length;
      if (live.data[x]) live.data[x].textContent = w ? `${W ? Math.round((w / W) * 100) : 0}% of ${GROUP_NAME[g]}’s turns · ${c} of the next 24 cards` : `Off: not in ${GROUP_NAME[g]}`;
    }
  };
  const groups = ["field", "world"].map((g) => {
    live.strip[g] = el("div", { class: "strip", role: "img" });
    return [el("div", { class: "ctl-label", style: "margin-top:14px" }, GROUP_NAME[g]),
      el("p", { class: "fine", style: "margin:4px 0 4px" }, `The next 24 cards in ${GROUP_NAME[g]}`), live.strip[g],
      ks.filter((k) => kindGroup(k) === g).map((k) => { const s = turnsSlider(k, { draft }); live.data[k] = s.querySelector(".sl-data"); return s; })];
  });
  whenShown(live.strip.field, () => { ["field", "world"].forEach((g) => paintStrip(g, simList({}, g === "field" ? "all" : "world").list)); });
  live.ready = true;
  return tsec("Feed mix", "Field (papers and news about your work) and World (everything else) take turns by kind. Drag to set each kind’s turns per round; the strip and the figures show the result before you let go.",
    groups,
    "deals" in newsKinds() ? slider({ id: "deals", label: "Deals in World", sub: "Only deals two or more independent outlets reported, one card each. The Deals chip has them all.",
      value: T.dealsDay, min: 0, max: 5, fmt: (v) => (v ? `${v} a day` : "None"), impact: dealsImpact,
      commit: (v) => { setTune({ dealsDay: v }); rerender(); } }) : null,
    slider({ id: "cap", label: "Most stories from one outlet a day", sub: "Keeps busy outlets from flooding Field and World. Industry news is never limited.",
      value: T.cap, ladder: [1, 2, 3, 4, 5, 6, 8, 10, 0], fmt: (v) => (v ? `${v} a day` : "No limit"), impact: capImpact,
      commit: (v) => { setTune({ cap: v }); rerender(); } }),
    segPick("Death notices", [["wide", "Widely covered"], ["all", "All"], ["none", "None"]], T.obits,
      (v) => { setTune({ obits: v }); S.feedDirty = true; rerender(); },
      `Widely covered: at least ${OBIT_MIN} news organizations reported the death within 3 days, or the person held high office (a president, prime minister, pope or chief justice). Industry and society news always keep theirs.`),
    switchRow("One card per story", "When several outlets (or one outlet several times) cover the same news within three days, you get one card: the piece that best sums it up, with the others a tap away under “more on this”.", T.oneStory,
      (on) => { setTune({ oneStory: on }); S.feedDirty = true; rerender(); }),
    switchRow("Top stories card", "Opens the feed with stories that several outlets covered this week.", T.topCard,
      (on) => { setTune({ topCard: on }); rerender(); }),
    T.topCard ? slider({ id: "topPer", label: "Top stories per kind", sub: "Auto: 3, or 2 each when the card has three kinds of news or more.",
      value: T.topPer, ladder: [0, 1, 2, 3, 4, 5, 6, 8], fmt: (v) => (v ? String(v) : "Auto"), impact: topPerImpact,
      commit: (v) => { setTune({ topPer: v }); S.topPick = null; rerender(); } }) : null,
    T.topCard ? slider({ id: "topAgain", label: "A top story you’ve seen leads again after", sub: "Until then, ones you haven’t been shown come first; one that two more outlets picked up since comes back sooner.",
      value: T.topAgain, ladder: [6, 12, 18, 24, 36, 48, 72, 96, 120, 168], fmt: fmtHours, impact: topAgainImpact,
      commit: (v) => { setTune({ topAgain: v }); S.topPick = null; rerender(); } }) : null,
    advanced("mix", ageEl(ks), outletsEl()),
    switchRow("Cards you’ve seen go to the end", "Each list starts with what you haven’t seen; the rest follow, marked Seen. Takes effect when a list starts fresh: opening the app, a chip, or a refresh.", T.readLast,
      (on) => { setTune({ readLast: on }); rerender(); }),
    switchRow("Swipe cards sideways", "Left saves a card; right clears it, and the next one takes its place.", T.swipe,
      (on) => { setTune({ swipe: on }); rerender(); }),
    clearedCount() ? el("div", { class: "switch-row" },
      el("div", {}, el("div", { class: "ctl-label", style: "margin:0" }, `${plural(clearedCount(), "card")} cleared`),
        el("p", { class: "fine", style: "margin:2px 0 0" }, "Cleared cards stay out of every list for 90 days; Not now brings one back after 3.")),
      el("button", { class: "act", onclick: () => { cleared = {}; store.set("cleared", cleared); S.feedDirty = true; toast("Cleared cards are back"); rerender(); } }, "Bring back")) : null,
    whyLine());
}
// the reasons you gave when clearing (Why? in the toast after a clear)
function whyLine() {
  const parts = [["know", "already known"], ["notme", "not for me"], ["weak", "weak study", "weak studies"], ["later", "put off for later"]]
    .filter(([k]) => whyTally[k]).map(([k, one, many]) => `${whyTally[k]} ${whyTally[k] > 1 && many ? many : one}`);
  if (!parts.length) return null;
  return el("div", { class: "switch-row" },
    el("div", {}, el("div", { class: "ctl-label", style: "margin:0" }, "Why you cleared cards"),
      el("p", { class: "fine", style: "margin:2px 0 0" }, `${parts.join(", ")}. Only “Not for me” teaches the feed.`)),
    twoTap("whyClear", "Reset", "Tap again", () => { whyTally = {}; store.set("whyTally", whyTally); toast("Tally reset"); rerender(); }));
}

function orderSection() {
  const papers = S.feed?.items || [];
  const pending = papers.filter((p) => (p.conclusion?.kind || "none") === "none").length;
  const setRank = (k, v) => { setTune({ rank: { ...T.rank, [k]: Number(v) } }); rerender(); };
  const prev = T.order === "ranked" ? rankPreview() : null;
  const weight = (k, label, sub) => slider({ id: `rank-${k}`, label, sub, value: T.rank[k], min: 0, max: 3, step: 0.1,
    fmt: (v) => (v ? v.toFixed(1) : "Off"), impact: rankImpact(k, prev?.update), commit: (v) => setRank(k, v) });
  const kids = [
    segPick(null, [["ranked", "Best first"], ["newest", "Newest first"]], T.order, (v) => { setTune({ order: v }); rerender(); }),
  ];
  if (T.order === "ranked") {
    const sys = S.feed?.systems || {};
    kids.push(
      el("p", { class: "fine" }, "Score = freshness × (1 + impact + evidence + study size + labeled conclusion + your systems + your route). Each part runs from 0 to 1, times the weight you set."),
      slider({ id: "rank-fresh", label: "Freshness", sub: "A paper’s score halves after this long.", value: T.rank.fresh,
        ladder: [1, 2, 3, 4, 5, 7, 10, 14, 21, 30, 45, 60, 90], fmt: fmtDays, impact: rankImpact("fresh", prev?.update), commit: (v) => setRank("fresh", v) }),
      weight("impact", "Impact", "How often it’s cited against papers from the same quarter (NIH iCite); for a paper too new for citations, how its journal’s papers usually do."),
      weight("evidence", "Evidence strength", "Meta-analyses, trials and guidelines count most."),
      weight("size", "Study size", "Read from the abstract; 10,000 or more counts fully."),
      weight("concl", "Labeled conclusion", "Favors abstracts that state a conclusion."),
      weight("systems", "Your organ systems"),
      weight("route", "Your route", typeof route === "object" && route ? `Papers about ${route.label}, the route you’re on.` : "Papers about the topic of a reading route you start (Papers → Choose a route)."),
      el("div", { class: "chips wrap" }, Object.entries(sys).map(([k, label]) => el("button", { class: "chip", "aria-pressed": String(T.fav.includes(k)),
        onclick: () => { setTune({ fav: T.fav.includes(k) ? T.fav.filter((x) => x !== k) : [...T.fav, k] }); rerender(); } }, label))),
      T.fav.length ? null : el("p", { class: "fine" }, "Pick the systems you want lifted."),
      prev);
  } else {
    kids.push(el("p", { class: "fine" }, "Papers appear in the order PubMed adds them, newest first."));
  }
  kids.push(switchRow("Hide papers without an abstract yet", `${plural(pending, "paper")} right now. PubMed usually adds the abstract within days.`,
    T.hidePending, (on) => { setTune({ hidePending: on }); rerender(); }));
  return tsec("Paper order", null, ...kids);
}
// the top of Papers with these settings; update(list, patch) redraws it while a slider moves
function rankPreview() {
  const names = { impact: "impact", evidence: "evidence", size: "size", concl: "conclusion", systems: "your systems", route: "your route" };
  const head = el("div", { class: "ctl-label" }, "Top of your feed with these settings"), ol = el("ol", { class: "rows plain" });
  const box = el("div", { class: "preview" }, head, ol);
  const draw = (top, patch = {}) => withTune(patch, () => {
    const now = Date.now();
    head.textContent = Object.keys(patch).length && patch.rank && JSON.stringify(patch.rank) !== JSON.stringify(T.rank) ? "Top of your feed with this change" : "Top of your feed with these settings";
    ol.replaceChildren(...top.slice(0, 5).map((p) => {
      const sc = paperScore(p, now);
      return el("li", { class: "row" }, el("button", { class: "row-static", onclick: () => openAbstract(p) },
        el("span", { class: "row-name clamp2" }, p.title),
        el("span", { class: "row-fig" }, sc.score.toFixed(2)),
        el("span", { class: "row-sub wrap" },
          el("span", {}, `${p.journal}, ${fmtDate(p.added || p.epub)}`),
          el("span", { class: "factor" }, `fresh ${Math.round(sc.fresh * 100)}%`),
          Object.entries(sc.parts).filter(([, v]) => v > 0.005).map(([k, v]) => el("span", { class: "factor" }, `${names[k]} +${v.toFixed(2)}`)))));
    }));
  });
  draw(simList({ order: "ranked" }, "papers").list);
  box.update = draw;
  return box;
}

// ── topic filters: a subject hidden everywhere unless it mentions what you choose (filters.js) ──
function topicFilterSection() {
  const rules = T.rules || [];
  const hidN = Object.fromEntries(hiddenReport(7).list.map((g) => [g.key, g]));
  const editing = TU.ruleEdit;             // "new", a filter's key, or null
  const free = Object.keys(SUBJECTS).find((k) => !rules.some((r) => r.s === k)) || "";
  const done = () => { TU.ruleEdit = null; rerender(); };
  return el("section", { class: "sect", id: "tune-topics" }, el("h2", {}, "Topic filters"),
    el("p", { class: "sub" }, "Hide a subject in papers, news or both, unless it mentions something you want. Each subject is the words, abbreviations and device names used for it (Heart valves catches TAVR and MitraClip). A card is about it when its title names it, or its text does twice; a journal or outlet’s name counts as a mention."),
    rules.length ? el("ul", { class: "rows" }, rules.map((r) => {
      const k = ruleKey(r), g = hidN[`r:${k}`];
      if (editing === k) return el("li", { class: "row rule-edit" }, ruleForm(r, { onSave: (n) => { putRule(n, r); done(); }, onCancel: done }));
      const { hid } = ruleReach(r), by = (t) => hid.filter((x) => x.type === t).length;
      const split = [[by("paper"), "paper"], [by("news"), "story", "stories"], [by("watch"), "Watch change"]]
        .filter(([n], i) => n || (r.on === "papers" ? i === 0 : r.on === "news" ? i > 0 : true)).map(([n, one, many]) => plural(n, one, many));
      return el("li", { class: "row hid-row rule-row" },
        el("button", { class: "hid-b", onclick: () => (g ? openHidden(g) : toast("Nothing hidden in the last 7 days")) },
          el("span", { class: "row-name" }, el("b", {}, ruleName(r)), el("span", { class: "row-sub" }, ruleUnless(r)),
            el("span", { class: "row-sub rule-split" }, `7 days: ${split.join(" · ")}`)),
          el("span", { class: "hid-n" }, String(g ? g.items.length : 0))),
        el("div", { class: "rule-btns" },
          el("button", { class: "act", onclick: () => { TU.ruleEdit = k; rerender(); } }, "Edit"),
          el("button", { class: "act", onclick: () => { removeRule(r); toast(`Filter off: ${ruleName(r)}`); rerender(); } }, "Remove")));
    })) : null,
    rules.length ? el("p", { class: "fine" }, "The number is what each kept out of your lists in the last 7 days; tap one to see them.") : null,
    editing === "new"
      ? ruleForm({ s: free }, { onSave: (r) => { putRule(r); toast(`Filter on: ${ruleName(r)}`); done(); }, onCancel: done })
      : el("div", { class: "link-row" }, el("button", { class: "act", onclick: () => { TU.ruleEdit = "new"; rerender(); } }, "Add a filter")));
}

function muteSection() {
  const words = T.mutedWords || [];
  const input = el("input", { type: "text", class: "text-in", placeholder: "A word or phrase", "aria-label": "Word to mute",
    value: TU.wordDraft, autocapitalize: "off", autocomplete: "off", enterkeyhint: "done" });
  const add = () => {
    const w = input.value.trim();
    TU.wordDraft = "";
    if (!w || words.some((x) => x.toLowerCase() === w.toLowerCase())) { input.value = ""; return; }
    setTune({ mutedWords: [...words, w] }); toast(`Muted “${w}”`); rerender();
  };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); add(); } });
  input.addEventListener("input", () => { TU.wordDraft = input.value; });
  const muted = new Set(T.mutedSources || []);
  const counts = {};
  (S.news?.items || []).forEach((i) => { counts[i.source] = (counts[i.source] || 0) + 1; });
  const sources = S.news?.sources || [];
  const hidN = Object.fromEntries(hiddenReport(7).list.map((g) => [g.key, g.items.length]));
  return el("section", { class: "sect", id: "tune-mute" }, el("h2", {}, "Mute"),
    el("p", { class: "sub" }, "Hide words or whole outlets everywhere in the feed. Whole words, so AI doesn’t hide “air”; end one with * for any ending. To hide a writer or an author, tap Rate on one of their cards."),
    el("div", { class: "word-add" }, input, el("button", { class: "act", onclick: add }, "Mute")),
    words.length ? el("div", { class: "chips wrap" }, words.map((w) => {
      const n = (hidN[`w:${w}`] || 0);
      return el("button", { class: "chip", "aria-pressed": "true", "aria-label": `Unmute ${w} (hid ${n} this week)`,
        onclick: () => { setTune({ mutedWords: words.filter((x) => x !== w) }); rerender(); } }, `${w} · ${n}  ✕`);
    })) : null,
    words.length ? el("p", { class: "fine" }, "The number is how many cards each kept out in the last 7 days. See them in What your filters hid, above.") : null,
    segPick("Muted words match", [["title", "Headlines"], ["text", "Headlines and text"]], T.muteIn,
      (v) => { setTune({ muteIn: v }); rerender(); },
      "Text: what a card shows under its headline, a paper’s conclusion or a story’s summary. Words match from the start, so “Marvel” also hides “Marvel’s”."),
    Object.entries(newsKinds()).map(([k, label]) => {
      const list = sources.filter((x) => (x.kind || "industry") === k);
      if (!list.length) return null;
      const off = list.filter((x) => muted.has(x.name)).length;
      return el("details", { class: "outlets", open: TU.openKind === k },
        el("summary", { onclick: (e) => { TU.openKind = e.currentTarget.parentElement.open ? null : k; } },
          swatch(k), el("span", {}, label), el("span", { class: "fine", style: "margin:0" }, `${list.length} outlets${off ? `, ${off} muted` : ""}`)),
        list.map((x) => switchRow(x.name, `${plural(counts[x.name] || 0, "story", "stories")} now${x.ok ? "" : " · feed not working"}`, !muted.has(x.name), (on) => {
          setTune({ mutedSources: on ? T.mutedSources.filter((n) => n !== x.name) : [...T.mutedSources, x.name] }); rerender();
        })));
    }));
}

function trendSection() {
  const r = trendRules();
  const b = r.base;
  const cur = T.trend || {};
  const setR = (k, v) => {
    const next = { ...cur, [k]: Number(v) };
    const same = (next.breakout ?? b.breakout) === b.breakout && (next.rising ?? b.rising) === b.rising
      && (next.cooling ?? b.cooling) === b.cooling && (next.minScale ?? 1) === 1;
    setTune({ trend: same ? null : next }); rerender();
  };
  const x = S.explore;
  const yrs = { 1: "1-year", 2: "2-year", 5: "5-year" }[S.win];
  let live = null;
  if (x?.topics) {
    const L = trendLists(x, S.win);
    live = el("p", { class: "lede small" }, `With these rules, the ${yrs} window has ${plural(L.breakouts.length, "breakout")}, ${L.rising.length} rising and ${L.cooling.length} cooling.`);
  }
  const pctTxt = (g) => `${g > 0 ? "+" : "−"}${Math.round(Math.abs(g) * 100)}%`;
  const bTxt = (g) => (g === 1 ? "doubled" : g === 2 ? "tripled" : pctTxt(g));
  return el("section", { class: "sect", id: "tune-trends" }, el("h2", {}, "Explore trend rules"),
    el("p", { class: "sub" }, "How much a topic’s share of imaging research must change to land in Breakouts, Rising or Cooling."),
    live,
    segPick("Breakout", [[0.5, "+50%"], [1, "Doubled"], [2, "Tripled"]], r.breakout, (v) => setR("breakout", v)),
    segPick("Rising", [[0.1, "+10%"], [0.15, "+15%"], [0.25, "+25%"], [0.5, "+50%"]], r.rising, (v) => setR("rising", v)),
    segPick("Cooling", [[-0.1, "−10%"], [-0.15, "−15%"], [-0.25, "−25%"]], r.cooling, (v) => setR("cooling", v)),
    segPick("Papers a topic needs first", [[0.5, "Fewer"], [1, "Standard"], [2, "More"]], cur.minScale ?? 1, (v) => setR("minScale", v),
      `${r.min[1]}, ${r.min[2]} and ${r.min[5]} papers for the 1-, 2- and 5-year windows. Small topics swing wildly, so this keeps noise out.`),
    el("p", { class: "fine" }, `The weekly job’s own rules are ${bTxt(b.breakout)}, ${pctTxt(b.rising)} and ${pctTxt(b.cooling)}${r.custom ? "; yours apply on this phone only" : ""}. `,
      el("a", { href: `${GH}/edit/main/config/topics.yaml`, target: "_blank", rel: "noopener" }, "Change them on GitHub"), "."));
}

// ── updates: the jobs that build the data ──────────────────────────────────
const JOBS = {
  feed: { wf: "feed.yml", cfg: "feeds.yaml", every: 30, title: "Papers", sub: "PubMed, every night (with backup times if GitHub skips one)" },
  news: { wf: "news.yml", cfg: "news.yaml", every: 7, title: "News", sub: "Outlet feeds, every 2 hours for busy outlets from 5 AM to 9 PM Pacific, up to twice a day for quiet ones" },
  explore: { wf: "explore.yml", cfg: "topics.yaml", every: 8 * 24, title: "Trends", sub: "PubMed, iCite and ClinicalTrials.gov, every Monday" },
  important: { wf: "important.yml", cfg: "feeds.yaml", every: 8 * 24, title: "Most important papers", sub: "PubMed and NIH iCite, every Tuesday" },
  library: { wf: "library.yml", cfg: "foundations.yaml", every: 32 * 24, title: "Foundations and classics", sub: "PubMed and NIH iCite, on the 3rd of each month" },
  horizon: { wf: "horizon.yml", cfg: "horizon.yaml", every: 30, title: "Coming up", sub: "Fed, BLS, BEA, Federal Register (FDA) and launch calendars, every morning" },
  radar: { wf: "radar.yml", cfg: "radar.yaml", every: 30, title: "Radar", sub: "Research news, arXiv preprints and OpenAlex research counts, every day" },
  watch: { wf: "watch.yml", cfg: "watch.yaml", every: 30, title: "Watch", sub: "ClinicalTrials.gov, openFDA and the Federal Register, every morning" },
  roads: { wf: "roads.yml", cfg: "", every: 7, title: "Roads", sub: "Caltrans chain controls, every half hour October to May (GitHub often runs it later)" },
  notify: { wf: "notify.yml", cfg: "", every: 24 * 30, title: "Notifications", sub: "New alerts to your phone, after each news, papers and watch update" },
  settings: { wf: "settings.yml", cfg: "", every: 24 * 365, title: "Settings", sub: "Job settings sent from this phone, checked and saved" },
};
async function loadRuns() {
  if (S.runs && Date.now() - S.runs.at < (HOME.on ? 30e3 : 10 * 60 * 1000)) return;
  S.runs = { at: Date.now(), wf: {} };
  if (HOME.on) {
    try {
      const all = await homeApi("runs");
      for (const [k, j] of Object.entries(JOBS)) S.runs.wf[j.wf] = homeRun(all?.[k], k);
    } catch { /* the computer isn't answering: show what the data files say */ }
    if (S.tab === "tune" && TU.pane === "you") rerender();
    return;
  }
  await Promise.all(Object.values(JOBS).map(async (j) => {
    try {
      const r = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${j.wf}/runs?per_page=1`, { headers: { Accept: "application/vnd.github+json" } });
      if (r.ok) S.runs.wf[j.wf] = (await r.json()).workflow_runs?.[0] || null;
    } catch { /* offline or rate-limited: show what the data files say */ }
  }));
  if (S.tab === "tune" && TU.pane === "you") rerender();
}

function jobStatus(key, generated) {
  const j = JOBS[key];
  const run = S.runs?.wf?.[j.wf];
  const hours = generated ? (Date.now() - new Date(generated).getTime()) / 36e5 : Infinity;
  const late = hours > j.every;
  const bits = [el("span", { class: late ? "warn-text" : "" }, generated ? `Data from ${ago(generated)}${late ? ", later than expected" : ""}` : "Not built yet")];
  if (run) {
    const when = ago(run.updated_at || run.created_at);
    if (run.status !== "completed") bits.push(el("span", {}, `Running now (started ${ago(run.created_at)})`));
    else if (run.conclusion === "success") bits.push(el("span", {}, `Last run worked, ${when}`));
    else if (run.conclusion === "skipped") bits.push(el("span", {}, `Last run skipped, ${when}${run.note ? `: ${run.note.replace(/^Skipped: /, "")}` : ""}`));
    else bits.push(el("a", { class: "warn-text", href: HOME.on ? run.html_url : /^https:\/\/github\.com\//.test(run.html_url || "") ? run.html_url : GH, target: "_blank", rel: "noopener" }, `Last run ${run.conclusion === "cancelled" ? "was cancelled" : "failed"}, ${when}. See the log`));
  }
  return el("p", { class: "status" }, bits);
}
function settingsList(rows) {
  const r = rows.filter(Boolean);
  return r.length ? el("ul", { class: "settings-list" }, r.map((t) => el("li", {}, t)))
    : el("p", { class: "fine" }, "Settings show here after the next update.");
}
function jobLinks(key, editLabel) {
  const j = JOBS[key];
  const run = canRun()
    ? el("button", { class: "act", onclick: async (e) => {
        const b = e.currentTarget;
        b.disabled = true;
        try {
          // a second tap, or a run already under way: don't queue another (it would only redo the same work)
          // (GitHub takes a few seconds to list a new run, so a start in the last minute counts too)
          const started = (jobLinks.started ||= {});
          const last = await latestRun(j.wf).catch(() => null);
          if ((last && last.status !== "completed") || Date.now() - (started[key] || 0) < 60e3) {
            toast(`${j.title}: already running on ${runsWhere()}. Results in a few minutes.`); return;
          }
          await runJob(key); started[key] = Date.now();
          toast(`${j.title}: started on ${runsWhere()}. Results in a few minutes.`); S.runs = null; setTimeout(loadRuns, 4000);
        }
        catch (err) { toast(err.message); }
        finally { b.disabled = false; }
      } }, "Run now")
    : linkBtn(`${GH}/actions/workflows/${j.wf}`, "Run now");
  return el("div", { class: "link-row" }, linkBtn(j.cfg ? `${GH}/edit/main/config/${j.cfg}` : `${GH}/blob/main/.github/workflows/${j.wf}`, editLabel), run);
}

// ── set up: the keys and settings Readout can use, and which are in place ──
function setupSection() {
  const f = S.feed?.settings || {};
  const mv = S.horizon?.sources?.movies;
  const earn = store.get("earn", null);
  const secret = `${GH}/settings/secrets/actions/new`;
  const state = (ok, text) => el("span", { class: "setup-state" + (ok === true ? " on" : ok === false ? " off" : "") }, text);
  const row = (title, st, what, how, ...btns) => el("div", { class: "setup-row" },
    el("div", { class: "setup-h" }, el("b", {}, title), st),
    el("p", { class: "fine", style: "margin:2px 0 0" }, what),
    how ? el("p", { class: "fine", style: "margin:4px 0 0" }, how) : null,
    btns.length ? el("div", { class: "link-row", style: "margin-top:8px" }, btns) : null);
  const ext = (href, label) => (HOME.on && href === secret ? null : el("a", { class: "act", href, target: "_blank", rel: "noopener" }, label));
  return el("section", { class: "sect", id: "tune-setup" }, el("h2", {}, "Set up"),
    el("p", { class: "sub" }, HOME.on ? "Everything Readout can use. The first four are kept on your computer: in a terminal there, run sudo readout keys, which asks for each by the name shown. The last three stay on this phone."
      : "Everything Readout can use. The first four are secrets on GitHub (Settings → Secrets and variables → Actions → New repository secret: type the name exactly as shown, paste the value). The last three stay on this phone."),
    row("Contact email (NCBI_EMAIL)",
      f.ncbi_contact === true ? state(true, "Set") : f.ncbi_contact === false ? state(false, "Not set") : state(null, "Shows after the next papers update"),
      "Your email address. PubMed asks automated tools to include one so NCBI can contact you instead of blocking the job. The Coming up job sends it to the Bureau of Labor Statistics too.",
      "Name: NCBI_EMAIL. Value: your email address.", ext(secret, "Add on GitHub")),
    row("PubMed API key (NCBI_API_KEY), optional",
      f.ncbi_key === true ? state(true, "Set") : f.ncbi_key === false ? state(false, "Not set") : state(null, "Shows after the next papers update"),
      "Lets the papers jobs ask PubMed 10 times a second instead of 3, so they finish faster. Free with an NCBI account.",
      "Sign in at NCBI, open Account settings, and under API Key Management choose Create an API Key. Name: NCBI_API_KEY.",
      ext("https://account.ncbi.nlm.nih.gov/settings/", "Get a key"), ext(secret, "Add on GitHub")),
    row("Movie releases (TMDB_TOKEN)",
      mv?.via === "tmdb" && mv.ok ? state(true, "Working") : mv?.via === "tmdb" || (mv && !mv.ok) ? state(false, "TMDB refused it") : state(false, "Not set"),
      "Sci-fi and fantasy release dates from TMDB, checked every day and linked to IMDb. Free for personal, non-commercial use.",
      "Make a free TMDB account, then Settings → API → Create (choose Developer, personal use). Copy the API Read Access Token (or the API key). Name: TMDB_TOKEN. Then run Coming up below, or wait for tomorrow’s update.",
      ext("https://www.themoviedb.org/settings/api", "Get a token"), ext(secret, "Add on GitHub")),
    row("Research counts (OPENALEX_API_KEY)",
      S.radar?.settings?.openalex_key ? ((S.radar.sources || []).find((x) => x.name === "OpenAlex")?.ok === false ? state(false, "OpenAlex refused it") : state(true, "Set"))
        : S.radar ? state(false, "Not set") : state(null, "Shows after the first Radar update"),
      "Lets the Radar track research momentum for every topic each week, and tell a new field from an old one that’s in the news. Without it, a couple of topics refresh a day. Free; the data is open (CC0).",
      "Make a free account at openalex.org, then copy your key from openalex.org/settings/api. Name: OPENALEX_API_KEY. Then run Radar below, or wait for tomorrow’s update.",
      ext("https://openalex.org/settings/api", "Get a key"), ext(secret, "Add on GitHub")),
    row("Earnings dates (Alpha Vantage key)",
      store.get("avKey", "") ? (earn?.err && (!earn.at || earn.errAt > earn.at) ? state(false, "Not working") : state(true, "On this phone")) : state(false, "Not set"),
      "Exact earnings dates for the companies you watch, fetched by this phone once a day.",
      null, el("button", { class: "act", onclick: () => setPane("today", "tune-horizon") }, "Add it in Coming up")),
    typeof guKeySection === "function" ? row("The Guardian (Open Platform key)", state(...guStateText()),
      "The Guardian’s world and US news in U.S. & World, fetched by this phone every couple of hours. Free for personal, non-commercial use.",
      null, el("button", { class: "act", onclick: () => document.getElementById("tune-guardian")?.scrollIntoView({ block: "start" }) }, "Set it up below")) : null,
    HOME.on ? row("Your computer", state(true, "Runs the jobs"),
      "Readout comes from your own computer, which runs the jobs; pull-to-refresh and Run now start them there.",
      null, el("button", { class: "act", onclick: () => document.getElementById("tune-token")?.scrollIntoView({ block: "start" }) }, "See it below"))
      : row("GitHub token, optional",
        ghToken() ? state(true, "On this phone") : state(null, "Not set"),
        "Lets pull-to-refresh update the news on GitHub, and Run now start any job from here.",
        null, el("button", { class: "act", onclick: () => document.getElementById("tune-token")?.scrollIntoView({ block: "start" }) }, "Set it up below")));
}

// ── starting the update jobs from this phone (optional) ────────────────────
// A fine-grained GitHub token that can only run this repository's jobs. It's kept on this phone
// (not in Tune's settings, so not in backups) and sent only to api.github.com.
const GH_API = `https://api.github.com/repos/${REPO}`;
const TOKEN_RE = /^(?:github_pat_|ghp_)[A-Za-z0-9_]{20,255}$/;
function ghToken() {
  const t = store.get("ghToken", "");
  return typeof t === "string" && TOKEN_RE.test(t) ? t : "";
}
function ghFetch(path, opts = {}, token = ghToken()) {
  return fetch(`${GH_API}${path}`, { ...opts, cache: "no-store", referrerPolicy: "no-referrer",
    headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28",
      ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(opts.headers || {}) } });
}
const ghProblem = (status) => (status === 401 ? "GitHub refused the token: it may have expired or been mistyped. Add a new one in Tune → You."
  : status === 403 || status === 404 ? "The token can’t run this repository’s jobs. It needs Actions: Read and write, for the readout repository."
  : `GitHub answered ${status}. Try again in a minute.`);
async function runJob(key, inputs = {}) {
  if (HOME.on) { await homeApi(`run/${key}`, inputs); return; }
  const r = await ghFetch(`/actions/workflows/${JOBS[key].wf}/dispatches`,
    { method: "POST", body: JSON.stringify({ ref: "main" }), headers: { "Content-Type": "application/json" } });
  if (r.status !== 204 && r.status !== 200) throw new Error(ghProblem(r.status));
}
async function latestRun(wf) {
  if (HOME.on) {
    const key = Object.keys(JOBS).find((k) => JOBS[k].wf === wf);
    return homeRun(await homeApi(`runs/${key}`), key);
  }
  const r = await ghFetch(`/actions/workflows/${wf}/runs?per_page=1`);
  if (!r.ok) throw new Error(ghProblem(r.status));
  return (await r.json()).workflow_runs?.[0] || null;
}
const pause = (ms) => new Promise((res) => setTimeout(res, ms));

// Run the news job now and bring back what it wrote. Resolves with the new news.json (read from the
// repository, so there's no wait for the website to rebuild), or null if it's still going.
let newsRun = null;
function updateNewsNow() {
  if (newsRun) return newsRun;                              // one at a time
  newsRun = (async () => {
    const asked = Date.now();
    let before = await latestRun(JOBS.news.wf);
    let run = before && before.status !== "completed" ? before : null;   // one under way already: follow it
    if (!run) await runJob("news");
    const until = Date.now() + 6 * 60e3;
    while (Date.now() < until) {
      await pause(run ? 6000 : 3500);
      const r = await latestRun(JOBS.news.wf).catch(() => null);
      if (r && (r.id === run?.id || (r.id !== before?.id && Date.parse(r.created_at) >= asked - 15e3))) run = r;
      if (run?.status === "completed") break;
    }
    if (run?.status !== "completed") return null;
    if (run.conclusion === "skipped") return null;
    if (run.conclusion !== "success") throw new Error(`The news job ${run.conclusion === "cancelled" ? "was cancelled" : "failed"} on ${runsWhere()}. Its log is in Tune → You.`);
    const r = HOME.on ? await fetch("data/news.json", { cache: "no-store" })      // the computer's own copy, just written
      : await ghFetch("/contents/docs/data/news.json?ref=main", { headers: { Accept: "application/vnd.github.raw+json" } });
    if (!r.ok) throw new Error(HOME.on ? `Your computer answered ${r.status}.` : ghProblem(r.status));
    const text = await r.text();
    const data = tidyData("data/news.json", JSON.parse(text));
    if (!data?.generated || !Array.isArray(data.items)) throw new Error("The new news file didn’t look right; the next update will bring it.");
    try {                                                    // where the app looks first, so a restart sees it too
      await (await caches.open(DATA_CACHE)).put("data/news.json", new Response(text, { headers: { "Content-Type": "application/json" } }));
    } catch { /* storage full or unavailable: it's in memory for now */ }
    return data;
  })().finally(() => { newsRun = null; });
  return newsRun;
}

// When the news is due: 2 hours old from 5 AM to 9 PM Pacific, 6 overnight (the news job's own rule for
// the busiest outlets, so a run started here asks only the outlets that are due)
function newsDueMs(now = new Date()) {
  const h = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", hourCycle: "h23" }).format(now)) % 24;
  return (h >= 5 && h < 21 ? 2 : 6) * 36e5;
}
const newsAge = () => (S.news?.generated ? Date.now() - Date.parse(S.news.generated) : Infinity);

// pulling the feed down: with a token, also update the news, when it's due
function newsOnPull() {
  if (!canRun() || S.newsUpdating) return false;
  const age = newsAge();
  if (age < newsDueMs()) {
    toast(`The news was updated ${ago(S.news.generated)}; outlets are asked every 2 hours at most.`);
    return false;
  }
  return startNewsUpdate(true);
}
// GitHub has been starting scheduled jobs hours late, or not at all (since late August 2026), so with a
// token this phone asks for the news update itself when you open Readout and the news is due; at most
// once every 30 minutes, and quietly (a note only when it brings new stories)
function newsAuto() {
  if (!canRun() || S.newsUpdating || !S.news?.generated || T.newsAuto === false || !navigator.onLine) return false;
  if (newsAge() < newsDueMs()) return false;
  const last = store.get("newsAutoAt", 0);
  if (Number.isFinite(last) && Date.now() - last < 30 * 60e3) return false;
  store.set("newsAutoAt", Date.now());
  return startNewsUpdate(false);
}
// The jobs have several backup times, but GitHub sometimes drops a whole day of them: with a token,
// opening Readout starts a daily job whose data is more than a day and a half old, and the weekly and
// monthly PubMed jobs (trends, most important papers, foundations) when they're days late, those only in
// NCBI's off-peak hours, with time to finish in them (a weeknight from 9 PM to 3 AM Eastern, 6 PM to
// midnight Pacific, or a weekend). Each at most every 6 hours, quietly; not when GitHub's own run is
// queued or running (it would only queue a second, full run behind it), nor when one finished in the
// last half hour (the site is rebuilding). The site shows the result after its next rebuild.
const LATE_JOBS = { watch: 36, radar: 36, horizon: 36, feed: 36, explore: [216, "offpeak"], important: [216, "offpeak"], library: [960, "offpeak"] };
function ncbiQuiet(now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", hour: "numeric", hourCycle: "h23" })
    .formatToParts(now).map((x) => [x.type, x.value]));
  const h = Number(p.hour) % 24;
  return p.weekday === "Sat" || p.weekday === "Sun" || h >= 21 || h < 3;
}
function lateAuto() {
  if (!canRun() || T.newsAuto === false || !navigator.onLine) return;
  for (const [key, rule] of Object.entries(LATE_JOBS)) {
    const [hours, offpeak] = Array.isArray(rule) ? rule : [rule, ""];
    const g = S[key]?.generated;
    if (!g || Date.now() - Date.parse(g) < hours * 36e5) continue;
    if (offpeak && !ncbiQuiet()) continue;
    const last = Number(store.get(`kick:${key}`, 0)) || 0;
    if (Date.now() - last < 6 * 36e5) continue;
    store.set(`kick:${key}`, Date.now());
    latestRun(JOBS[key].wf).then((last) => {
      if (last && (last.status !== "completed" || Date.now() - Date.parse(last.updated_at || last.created_at) < 30 * 60e3)) return;
      return runJob(key);
    }).then(ghOk, ghFailed);
  }
}
// a token GitHub refuses: shown in Decide (Needs attention), since these updates are quiet
function ghFailed(err) {
  const msg = String(err?.message || err || "");
  if (/token/i.test(msg)) store.set("ghErr", { msg, at: Date.now() });
}
function ghOk() { if (store.get("ghErr", null)) store.set("ghErr", null); }
function startNewsUpdate(loud) {
  S.newsUpdating = true;
  updateHeadNote();
  if (loud) toast("Updating the news on GitHub. About 2 minutes; keep reading.");
  updateNewsNow().then((data) => {
    ghOk();
    if (!data) { if (loud) toast("The news update is taking longer than usual. It will appear on its own."); return; }
    const wasIds = new Set((S.news?.items || []).map((i) => i.id));
    if (S.news?.generated && data.generated <= S.news.generated) { if (loud) toast("News is up to date."); return; }
    S.news = data;
    S.exploreKey = null;
    markNewsNew();
    const fresh = data.items.filter((i) => !wasIds.has(i.id)).length;
    if (S.tab === "feed") updateFeedQuietly(Date.now() - (S.shownAt || 0)); else S.feedDirty = true;
    renderBanner();
    if (fresh || loud) toast(fresh ? `News updated: ${plural(fresh, "new story", "new stories")}` : "News updated. Nothing new since the last update.");
  }).catch((err) => { ghFailed(err); if (loud) toast(err.message || "The news update didn’t finish."); })
    .finally(() => { S.newsUpdating = false; updateHeadNote(); });
  return true;
}

// at home: what the computer says about itself, instead of the token
function homeSection() {
  const i = HOME.info || {};
  const keys = i.keys ? Object.entries(i.keys).filter(([, on]) => !on).map(([k]) => k) : [];
  return el("section", { class: "sect", id: "tune-token" }, el("h2", {}, "Runs on your computer"),
    el("p", { class: "sub" }, `Readout comes from ${i.name ? `“${i.name}”` : "your own computer"}, which runs every job on its schedule, on time. `
      + "Opening Readout or pulling the feed down also updates the news when it’s due, and Run now starts any job there at once. No GitHub token needed."),
    switchRow("Update the news when I open Readout", "Quietly, when it’s due, at most every 30 minutes; a note shows only when it brings new stories.",
      T.newsAuto !== false, (on) => { setTune({ newsAuto: on }); if (on) newsAuto(); rerender(); }),
    el("ul", { class: "settings-list" },
      el("li", {}, i.version?.date ? `Readout’s code from ${fmtDate(i.version.date.slice(0, 10))} (${i.version.commit}). The computer brings in updates from GitHub every hour.`
        : "The computer brings in Readout’s updates from GitHub every hour."),
      el("li", {}, i.push ? "Notifications: set up on the computer." : "Notifications: not set up yet (Tune → Today → Alerts)."),
      keys.length ? el("li", {}, `Not set on the computer: ${keys.join(", ")}. In a terminal there: sudo readout keys.`) : null,
      el("li", {}, "In a terminal on the computer: readout status, readout run news, readout log news (readout help for the rest).")),
    el("div", { class: "link-row" }, linkBtn("api/log/news", "The news job’s last log")));
}

function tokenSection() {
  const has = !!ghToken();
  const input = el("input", { type: "password", class: "text-in wide", placeholder: "github_pat_…", "aria-label": "GitHub token",
    autocomplete: "off", autocapitalize: "off", spellcheck: "false", enterkeyhint: "done" });
  const save = async () => {
    const t = input.value.trim();
    if (!TOKEN_RE.test(t)) { toast("That doesn’t look like a GitHub token. Fine-grained tokens start with github_pat_."); return; }
    store.set("ghErr", null);
    // a classic token (ghp_) reaches every repository you have: only a fine-grained one can be limited to this one's jobs
    if (!t.startsWith("github_pat_")) { toast("That’s a classic token, which can reach all your repositories. Make a fine-grained one (github_pat_…) with the steps above."); return; }
    const r = await ghFetch(`/actions/workflows/${JOBS.news.wf}`, {}, t).catch(() => null);
    if (!r) { toast("Couldn’t reach GitHub. Try again when you’re online."); return; }
    if (!r.ok) { toast(ghProblem(r.status)); return; }
    store.set("ghToken", t);
    input.value = "";
    toast("Saved. Pull the feed down to update the news.");
    rerender();
  };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); save(); } });
  return el("section", { class: "sect", id: "tune-token" }, el("h2", {}, "Start updates from this phone"),
    el("p", { class: "sub" }, has
      ? "On. When the news is due (2 hours old from 5 AM to 9 PM Pacific, 6 overnight), opening Readout or pulling the feed down asks GitHub to update it (about 2 minutes), since GitHub’s own schedule often runs hours late. Run now starts a job directly."
      : "Optional. With a GitHub token, opening Readout or pulling the feed down asks GitHub to update the news when it’s due (GitHub’s own schedule often runs hours late), and Run now starts a job directly. Without one, you see what the last scheduled update brought."),
    has ? switchRow("Update the news when I open Readout", "Quietly, when it’s due, at most every 30 minutes; a note shows only when it brings new stories. Also starts Watch, Radar, Coming up or the papers when GitHub has skipped a whole day of them, and Trends, Most important or Foundations when they’re days late (only in PubMed’s quiet hours).",
      T.newsAuto !== false, (on) => { setTune({ newsAuto: on }); if (on) newsAuto(); rerender(); }) : null,
    has && ghToken().startsWith("ghp_") ? el("p", { class: "warn" }, "This is a classic token, which can reach every repository you have, not just this one’s jobs. Make a fine-grained token with the steps below, then remove this one here and on GitHub.") : null,
    has && !ghToken().startsWith("ghp_") ? null : [
      el("ol", { class: "settings-list" },
        el("li", {}, "On github.com, open Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token (the button below goes there)."),
        el("li", {}, "Repository access: Only select repositories → readout."),
        el("li", {}, "Repository permissions: Actions → Read and write. Nothing else."),
        el("li", {}, "Expiration: up to a year. Generate it, copy it, and paste it here.")),
      el("div", { class: "word-add", style: "margin-top:12px" }, input, el("button", { class: "act", onclick: save }, "Save"))],
    el("p", { class: "fine" }, "The token is kept only on this phone: it isn’t part of your settings or backups, and it’s sent only to GitHub. A fine-grained token made this way can start, stop and read this repository’s jobs, nothing else; delete it on GitHub any time."),
    el("div", { class: "link-row" },
      has ? twoTap("token", "Remove the token", "Tap again to remove", () => { store.set("ghToken", ""); toast("Token removed from this phone"); rerender(); }) : null,
      linkBtn("https://github.com/settings/personal-access-tokens/new", has ? "Manage tokens on GitHub" : "Make a token on GitHub")));
}

function pipelinePane() {
  loadRuns();
  return [
    el("h3", { class: "tune-group" }, "Update jobs"),
    el("p", { class: "fine", style: "margin:2px 0 0" }, `The jobs on ${runsWhere()} that build what you read. Change settings, in News, Watch, Radar and Coming up, applies at the next run.`),
    typeof jobPendingTop === "function" ? jobPendingTop() : null,
    setupSection(), HOME.on ? homeSection() : tokenSection(), typeof guKeySection === "function" ? guKeySection() : null, papersJob(), importantJob(), newsJob(), exploreJob(), libraryJob(), horizonJob(), radarJob(), watchJob(), roadsJob(),
    el("p", { class: "fine" }, HOME.on ? "Edit opens the settings file on GitHub; the computer brings the change in within the hour. Run now starts the job on the computer."
      : ghToken() ? "Edit opens the settings file on GitHub. Run now starts the job on GitHub from here." : "Edit opens the settings file on GitHub. Sign in, tap the pencil, change a value and commit. Run now opens the job; tap Run workflow to start it instead of waiting."),
  ];
}

function papersJob() {
  const f = S.feed;
  const items = f?.items || [];
  const st = f?.settings || {};
  const daysBack = 14;
  const perDay = Array.from({ length: daysBack }, (_, i) => {
    const d = localDay(daysAgo(daysBack - 1 - i));
    return [items.filter((p) => p.added === d).length, 0];
  });
  const week = perDay.slice(-7).reduce((a, v) => a + v[0], 0);
  const ck = { structured: 0, closing: 0, opening: 0, none: 0 };
  items.forEach((p) => { ck[p.conclusion?.kind || "none"] = (ck[p.conclusion?.kind || "none"] || 0) + 1; });
  const ev = [0, 0, 0, 0, 0];
  items.forEach((p) => { ev[Math.min(4, p.design?.strength || 0)]++; });
  const evMax = Math.max(1, ...ev);
  const streams = f?.streams || {};
  const journals = {};
  items.forEach((p) => { journals[p.journal] = (journals[p.journal] || 0) + 1; });
  const topJ = Object.entries(journals).sort((a, b) => b[1] - a[1]).slice(0, 5);
  const concl = [[ck.structured, "var(--ink)", "Labeled conclusion"], [ck.closing, "var(--muted)", "Last lines of the abstract"],
    [ck.opening, "var(--faint)", "Opening of a review"], [ck.none, "var(--h0)", "Abstract not out yet"]];
  return el("section", { class: "sect job" }, el("h2", {}, JOBS.feed.title), el("p", { class: "sub" }, JOBS.feed.sub),
    jobStatus("feed", f?.generated),
    !items.length ? el("p", { class: "nothing" }, "No papers yet.") : [
      el("dl", { class: "facts" },
        el("dt", {}, "Cards in the feed"), el("dd", {}, items.length.toLocaleString()),
        el("dt", {}, "Added in the last 7 days"), el("dd", {}, week.toLocaleString())),
      f?.settings && f.settings.ncbi_contact === false ? el("p", { class: "fine warn-text" },
        "PubMed requests go out without a contact email. Add your email as the NCBI_EMAIL secret on GitHub (Settings → Secrets and variables → Actions), so NCBI can reach you instead of blocking the job if something goes wrong.") : null,
      f?.failed_streams?.length ? el("p", { class: "fine warn-text" },
        `Last run couldn’t search ${f.failed_streams.map((s) => f.streams?.[s] || s).join(", ")}; those papers will catch up on the next run. If this repeats, the search wording in config/feeds.yaml needs a look.`) : null,
      dayBars(perDay, [fmtDate(localDay(daysAgo(daysBack - 1))), "today"], { h: 48 }),
      el("div", { class: "ctl-label" }, "What the big text on each card is"),
      stack(concl), legend(concl),
      el("div", { class: "ctl-label" }, "Evidence strength"),
      el("div", { class: "ev-bars" }, ev.map((n, i) => el("div", {},
        el("span", { class: "evb" }, el("i", { style: `height:${Math.max(n ? 4 : 0, Math.round((n / evMax) * 100))}%;background:var(--h${i ? i + (i === 4 ? 1 : 0) : 0})` })),
        el("b", {}, String(n)), el("span", {}, ["None", "1", "2", "3", "4"][i])))),
      el("p", { class: "fine" }, "0 means the design isn’t stated; 4 is a meta-analysis, randomized trial or guideline."),
      el("div", { class: "ctl-label" }, "Where they come from"),
      el("dl", { class: "facts" }, Object.entries(streams).map(([k, name]) => [el("dt", {}, name),
        el("dd", {}, items.filter((p) => (p.streams || []).includes(k)).length.toLocaleString())])),
      el("div", { class: "ctl-label" }, "Busiest journals"),
      el("dl", { class: "facts" }, topJ.map(([j, n]) => [el("dt", {}, j), el("dd", {}, String(n))])),
    ],
    el("div", { class: "ctl-label" }, "Settings in config/feeds.yaml"),
    settingsList(st.keep_days ? [
      `Searches ${st.journals} radiology, ${st.nm_journals} nuclear medicine and ${st.general_journals} high-impact journals.`,
      `Each run re-checks the last ${st.recheck_days} days, since abstracts often reach PubMed late.`,
      `Cards stay ${st.keep_days} days, ${st.max_items.toLocaleString()} at most.`,
      `${st.topics} Explore topics tag the cards.`,
    ] : []),
    jobLinks("feed", "Edit journals and settings"));
}

function newsJob() {
  const n = S.news;
  const items = n?.items || [];
  const st = n?.settings || {};
  const sources = n?.sources || [];
  const okN = sources.filter((x) => x.ok && !x.stale).length;
  const stale = sources.filter((x) => x.ok && x.stale);
  const counts = {};
  items.forEach((i) => { counts[i.source] = (counts[i.source] || 0) + 1; });
  const byKind = {};
  items.forEach((i) => { byKind[kindOf(i)] = (byKind[kindOf(i)] || 0) + 1; });
  const parts = Object.keys(newsKinds()).filter((k) => byKind[k]).map((k) => [byKind[k], kindColor(k), kindLabel(k), k]);
  const failing = sources.filter((x) => !x.ok);
  const ts = st.top_stories, tr = st.trending;
  return el("section", { class: "sect job" }, el("h2", {}, JOBS.news.title), el("p", { class: "sub" }, JOBS.news.sub),
    jobStatus("news", n?.generated),
    !items.length ? el("p", { class: "nothing" }, "No stories yet.") : [
      el("dl", { class: "facts" },
        el("dt", {}, "Stories"), el("dd", {}, items.length.toLocaleString()),
        el("dt", {}, "Outlets working"), el("dd", { class: failing.length || stale.length ? "warn-text" : "" }, `${okN} of ${sources.length}`),
        el("dt", {}, "Podcast episodes"), el("dd", {}, String(items.filter((i) => i.audio).length))),
      stack(parts), legend(parts),
      failing.length ? el("div", {}, el("div", { class: "ctl-label warn-text" }, "Not working"),
        el("ul", { class: "settings-list" }, failing.map((x) => el("li", {}, el("b", {}, x.name),
          x.failing_since ? ` (since ${fmtDate(String(x.failing_since).slice(0, 10))})` : "", ": ", (x.tried || [])[0] || "no feed answered")))) : null,
      stale.length ? el("div", {}, el("div", { class: "ctl-label warn-text" }, "Not updating"),
        el("ul", { class: "settings-list" }, stale.map((x) => el("li", {}, el("b", {}, x.name), `: newest story is from ${fmtDate(x.newest.slice(0, 10))}. The outlet may have moved its feed.`)))) : null,
      sources.some((x) => x.offsite) ? el("div", {}, el("div", { class: "ctl-label warn-text" }, "Links to other sites dropped"),
        el("p", { class: "fine" }, "Stories that pointed away from the outlet’s own site, which can mean a hacked feed. If one keeps showing up for an outlet you trust, add the site to its link_domains in config/news.yaml."),
        el("ul", { class: "settings-list" }, sources.filter((x) => x.offsite).map((x) => el("li", {}, el("b", {}, x.name), `: ${plural(x.offsite, "link")} in the last update`)))) : null,
      el("details", { class: "outlets" }, el("summary", {}, el("span", {}, "Every outlet"), el("span", { class: "fine", style: "margin:0" }, "stories now, newest, how often asked")),
        el("dl", { class: "facts small" }, sources.slice().sort((a, b) => (counts[b.name] || 0) - (counts[a.name] || 0)).map((x) => [
          el("dt", {}, swatch(x.kind || "industry"), x.name),
          el("dd", { class: x.ok && !x.stale ? "" : "warn-text" }, !x.ok ? "not working" : x.stale ? "not updating" : `${counts[x.name] || 0} · ${x.newest ? agoShort(x.newest) : "—"}${
            x.every ? ` · every ${x.every} h` : ""}`)]))),
    ],
    el("div", { class: "ctl-label" }, "Settings in config/news.yaml"),
    settingsList(st.keep_days ? [
      `${st.outlets} outlets. Industry stories stay ${st.keep_days} days; other news ${st.other_keep_days} days.`,
      ts ? `Top stories: at least ${ts.min_outlets} publishers in ${ts.days} days, with headlines sharing ${Math.round(ts.match * 100)}% of their key words.` : null,
      tr ? `Trending: the last ${tr.week[0]} days against the ${tr.week[1]} before, and the last ${tr.month[0]} against the ${tr.month[1]} before; ${tr.phrases} phrases per kind.` : null,
      st.check_hours ? `Each outlet is asked as often as it posts: every ${st.check_hours[0]} hours for the busiest${st.check_day ? ` from ${st.check_day[0]} AM to ${st.check_day[1] - 12} PM Pacific (every ${st.check_night} hours overnight)` : ""}, up to every ${st.check_hours[1]} hours for the quietest, and never more often than its feed says it changes. Feeds are asked conditionally, so one that hasn’t changed sends nothing back.` : null,
      st.promo_filter ? "Gift guides, deals and sponsored posts are skipped outside industry news." : null,
      `Headlines are kept ${Math.round(st.archive_days / 365 * 10) / 10} years for trend lines.`,
    ] : []),
    typeof jobSettingsEl === "function" ? jobSettingsEl("news") : null,
    jobLinks("news", "Edit outlets and settings"));
}

// the roads job: Caltrans chain controls, copied for phones that can't ask Caltrans directly (near.js)
function roadsJob() {
  const via = typeof near === "object" ? near.ccVia : "";
  return el("section", { class: "sect job" }, el("h2", {}, JOBS.roads.title), el("p", { class: "sub" }, JOBS.roads.sub),
    via === "readout" && near.ccAsOf ? jobStatus("roads", new Date(near.ccAsOf).toISOString()) : null,
    el("p", { class: "fine" }, via === "caltrans" ? "This phone reads Caltrans directly, so it doesn’t need this copy."
      : via === "readout" ? "This phone reads the job’s copy, because Caltrans’s feed didn’t answer it directly. The copy changes only when a chain control does, and every 6 hours anyway. With the GitHub token on this phone, Readout starts the job itself when the copy is over 45 minutes old during chain controls."
        : "Chain controls are read October to May, when Sierra roads & snow is on (Tune → Today → Near Reno)."),
    jobLinks("roads", "See the job"));
}
function horizonJob() {
  const H = S.horizon;
  const names = { fed: "Federal Reserve", bls: "BLS (jobs, CPI)", bea: "BEA (GDP, PCE)", fda: "FDA panels", launches: "Launches",
    markets: "Market holidays", seasons: "Earnings seasons (estimated)", meetings: "Your meetings", dates: "Dates checked by hand",
    money: "Personal finance", culture: "Culture & awards", movies: "Sci-fi & fantasy movies", sky: "Night sky (Moon, meteors, eclipses)",
    aurora: "Aurora (NOAA forecast)" };
  return el("section", { class: "sect job" }, el("h2", {}, JOBS.horizon.title), el("p", { class: "sub" }, JOBS.horizon.sub),
    jobStatus("horizon", H?.generated),
    !H ? el("p", { class: "nothing" }, "Not built yet.") : el("dl", { class: "facts small" },
      Object.entries(H.sources || {}).map(([k, v]) => [el("dt", {}, names[k] || k),
        el("dd", { class: v.ok || v.fallback ? "" : "warn-text" }, v.fallback ? "published schedule"
          : v.ok ? String(v.n) : "couldn’t read; last run’s dates kept")])),
    H?.sources?.bls?.fallback ? el("p", { class: "fine" }, "BLS turns away GitHub’s servers even with a contact email, so the jobs and CPI dates come from BLS’s published schedule, copied into the config (through December 2027).") : null,
    el("p", { class: "fine" }, "Earnings dates don’t come through this job: your phone gets them from Alpha Vantage with your key (Tune → Today → Coming up)."),
    typeof jobSettingsEl === "function" ? jobSettingsEl("horizon") : null,
    jobLinks("horizon", "Edit dates and filters"));
}
function radarJob() {
  const R = S.radar;
  return el("section", { class: "sect job" }, el("h2", {}, JOBS.radar.title), el("p", { class: "sub" }, JOBS.radar.sub),
    jobStatus("radar", R?.generated),
    !R ? el("p", { class: "nothing" }, "Not built yet.") : el("dl", { class: "facts small" },
      (R.sources || []).map((x) => [el("dt", {}, x.name), el("dd", { class: x.ok ? "" : "warn-text" }, x.ok ? (x.count != null ? String(x.count) : "read") : "couldn’t read")]),
      el("dt", {}, "Topics"), el("dd", {}, String((R.topics || []).length))),
    typeof jobSettingsEl === "function" ? jobSettingsEl("radar") : null,
    jobLinks("radar", "Edit topics and sources"));
}
function watchJob() {
  const W = S.watch;
  return el("section", { class: "sect job" }, el("h2", {}, JOBS.watch.title), el("p", { class: "sub" }, JOBS.watch.sub),
    jobStatus("watch", W?.generated),
    !W ? el("p", { class: "nothing" }, "Not built yet.") : el("dl", { class: "facts small" },
      (W.sources || []).map((x) => [el("dt", {}, x.name), el("dd", { class: x.ok ? "" : "warn-text" }, x.ok ? `${x.count} new` : "couldn’t read; kept the last run’s")]),
      el("dt", {}, "Changes kept"), el("dd", {}, String((W.events || []).length)),
      el("dt", {}, "Trials under way"), el("dd", {}, String(W.tracked || 0))),
    typeof jobSettingsEl === "function" ? jobSettingsEl("watch") : null,
    jobLinks("watch", "Edit topics and rules"));
}
function libraryJob() {
  const L = S.library;
  const F = L?.foundations;
  const nFd = (F?.groups || []).reduce((a, g) => a + g.items.length, 0);
  const cl = L?.classics || {};
  const papers = Object.values(L?.papers || {});
  const withFig = [S.feed?.items || [], Object.values(S.important?.papers || {}), papers]
    .map((l) => [l.filter((p) => p.fig).length, l.length]);
  const set = L?.settings || {};
  return el("section", { class: "sect job" }, el("h2", {}, JOBS.library.title), el("p", { class: "sub" }, JOBS.library.sub),
    jobStatus("library", L?.generated),
    !L ? el("p", { class: "nothing" }, "Not built yet.") : el("dl", { class: "facts" },
      el("dt", {}, "Foundations papers"), el("dd", {}, `${nFd} in ${(F?.groups || []).length} groups`),
      el("dt", {}, "Classics to choose from"), el("dd", {}, Object.entries(cl).map(([a, ids]) => `${areaShort(a)} ${ids.length}`).join(", ") || "none")),
    el("div", { class: "ctl-label" }, "Pictures (PMC Open Access, Creative Commons only)"),
    el("dl", { class: "facts small" },
      el("dt", {}, "Feed"), el("dd", {}, `${withFig[0][0]} of ${withFig[0][1]} papers`),
      el("dt", {}, "Most important"), el("dd", {}, `${withFig[1][0]} of ${withFig[1][1]}`),
      el("dt", {}, "Foundations and classics"), el("dd", {}, `${withFig[2][0]} of ${withFig[2][1]}`)),
    el("p", { class: "fine" }, "Most papers aren’t open access, or have only charts and flowcharts; those get no picture. New figures are fetched by the papers job each morning."),
    el("div", { class: "ctl-label" }, "Settings in config/foundations.yaml"),
    settingsList(set.from_year ? [
      `Classics: papers from ${set.from_year} that are at least ${set.min_age_years} years old, the ${set.per_area} most cited per year since publication in each area, at most ${set.per_year} from any one year.`,
      "Foundations: each entry’s pinned PMID, or the most-cited paper its search finds.",
    ] : []),
    jobLinks("library", "Edit the reading path"));
}

function importantJob() {
  const I = S.important;
  const st = I?.stats || {}, set = I?.settings || {};
  const sizes = (w) => {                // per area since areas came in; one list before
    const v = I?.windows?.[w] || {};
    return String(v.research ? v.research.length : new Set(Object.values(v).flatMap((x) => x.research || [])).size);
  };
  return el("section", { class: "sect job" }, el("h2", {}, JOBS.important.title), el("p", { class: "sub" }, JOBS.important.sub),
    jobStatus("important", I?.generated),
    !I ? el("p", { class: "nothing" }, "Not built yet.") : [
      el("dl", { class: "facts" },
        el("dt", {}, "Papers checked"), el("dd", {}, (st.checked || 0).toLocaleString()),
        el("dt", {}, "Original research"), el("dd", {}, (st.research || 0).toLocaleString()),
        el("dt", {}, "Reviews and guidelines"), el("dd", {}, (st.other || 0).toLocaleString()),
        el("dt", {}, "Left out (case reports, editorials…)"), el("dd", {}, (st.skipped || 0).toLocaleString()),
        el("dt", {}, "Cited at least once"), el("dd", {}, `${Math.round(100 * (st.with_citations || 0) / Math.max(1, st.kept || 1))}%`),
        el("dt", {}, "Papers in New, 1 year, 3 years"), el("dd", {}, `${sizes("6m")}, ${sizes("1y")}, ${sizes("3y")}`)),
      (st.journals || []).length ? [el("div", { class: "ctl-label" }, "Journals by citation record"),
        el("p", { class: "fine", style: "margin-top:2px" }, "Average percentile of their papers that are 1 to 3 years old; new papers borrow it."),
        el("dl", { class: "facts small" }, st.journals.slice(0, 10).map(([j, p, n]) => [el("dt", {}, j), el("dd", {}, `${Math.round(p)} · ${n.toLocaleString()} papers`)]))] : null,
    ],
    el("div", { class: "ctl-label" }, "Settings in config/feeds.yaml (important:)"),
    settingsList(set.years ? [
      `Looks back ${set.years} years over the same journals and filters as the feed.`,
      `Keeps ${set.per_window["6m"]} new, ${set.per_window["1y"]} one-year and ${set.per_window["3y"]} three-year papers; ${set.other_per_window} reviews and guidelines per list.`,
      `The 1- and 3-year lists skip papers younger than ${set.min_age_months} months.`,
    ] : []),
    jobLinks("important", "Edit settings"));
}

function exploreJob() {
  const x = S.explore;
  const st = x?.settings || {};
  const papers = Object.values(x?.papers || {});
  const withAbs = papers.filter((p) => p.abs || (p.sections || []).length).length;
  const notes = Object.keys(x?.query_notes || {});
  const stale = (x?.topics || []).filter((t) => t.stale);
  const mp = st.min_papers || x?.min_recent;
  return el("section", { class: "sect job" }, el("h2", {}, JOBS.explore.title), el("p", { class: "sub" }, JOBS.explore.sub),
    jobStatus("explore", x?.generated),
    !x ? el("p", { class: "nothing" }, "Not built yet.") : [
      el("dl", { class: "facts" },
        el("dt", {}, "Topics"), el("dd", {}, String(x.topics.length)),
        el("dt", {}, "Key papers with abstracts"), el("dd", {}, `${withAbs} of ${papers.length}`),
        el("dt", {}, "Topics kept from last week"), el("dd", { class: stale.length ? "warn-text" : "" }, String(stale.length)),
        el("dt", {}, "Searches that found nothing"), el("dd", {}, String(notes.length))),
      notes.length ? el("details", { class: "outlets" }, el("summary", {}, el("span", {}, "Which searches"),
        el("span", { class: "fine", style: "margin:0" }, "often guideline searches for young topics")),
        el("ul", { class: "settings-list small" }, notes.map((q) => el("li", {}, q.length >= 160 ? q + "…" : q)))) : null,
    ],
    el("div", { class: "ctl-label" }, "Settings in config/topics.yaml"),
    settingsList(st.breakout != null ? [
      `Breakout: share up ${st.breakout === 1 ? "2×" : `${Math.round(st.breakout * 100)}%`} or more. Rising: up ${Math.round(st.rising * 100)}%. Cooling: down ${Math.round(-st.cooling * 100)}%.`,
      mp ? `A topic needs ${mp[1]}, ${mp[2]} and ${mp[5]} papers in the 1-, 2- and 5-year windows before it can trend.` : null,
      `${st.influential} topics under Most influential; ${st.title_phrases} phrases under New in titles.`,
      T.trend ? "You’ve changed these rules on this phone (Feed rules)." : null,
    ] : []),
    jobLinks("explore", "Edit topics and rules"));
}
