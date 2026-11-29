/* Readout: the Papers section.
   - A weekly goal: the Papers list opens with how many papers you've read this week (opened, reviewed or marked
     as changing your practice; counted on this phone), against the pace for the day.
   - Best first: a paper's score counts its impact: how often it's cited against papers from the same quarter
     (NIH iCite), or, while it's too new for citations, how its journal's papers usually do.
   - Highly cited papers you haven't opened, from Most important, come in among the new ones.
   - A check-in on each paper's page: more or fewer like it, and whether it was new to you, which can start a route.
   - Reading routes: one topic, in order: Foundations (the basics), its guidelines, its most-cited papers, and
     the best new ones. From a Foundations group, an Explore topic or an organ system.
   Loaded after study.js; app.js, learn.js and tune.js call into it. */

// ── the weekly goal ─────────────────────────────────────────────────────────
const READ_ACTS = new Set(["open", "review", "practice", "listen"]);
const mondayOf = (d = new Date()) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
function papersRead(from, to = "9999") {
  const s = new Set();
  for (const [d, p, a] of readLog.events) if (d >= from && d < to && READ_ACTS.has(a)) s.add(p);
  return s;
}
function goalState() {
  const mon = mondayOf(), from = localDay(mon), today = localDay();
  const dayIdx = Math.round((Date.parse(`${today}T12:00:00`) - Date.parse(`${from}T12:00:00`)) / 864e5);     // 0 Monday … 6 Sunday
  const goal = T.goal || 0, week = papersRead(from).size;
  const weeks = [1, 2, 3, 4].map((i) => papersRead(localDay(addDays(mon, -7 * i)), localDay(addDays(mon, -7 * (i - 1)))).size);
  return { goal, week, today: papersRead(today).size, due: goal ? Math.ceil((goal * (dayIdx + 1)) / 7) : 0, dayIdx, weeks,
    avg: weeks.reduce((a, x) => a + x, 0) / 4, left: Math.max(0, goal - week) };
}
function paceText(g) {
  if (!g.goal) return "";
  if (g.week >= g.goal) return "Goal met";
  if (g.week >= g.due) return "On pace";
  return `${g.due - g.week} behind pace`;
}
// a bar with a tick where today's pace is
function goalBar(g) {
  const pct = g.goal ? Math.min(100, Math.round((g.week / g.goal) * 100)) : 0, due = g.goal ? Math.min(100, Math.round((g.due / g.goal) * 100)) : 0;
  return el("span", { class: "progress goal-bar" + (g.goal && g.week >= g.goal ? " met" : ""), role: "img",
    "aria-label": `${g.week} of ${g.goal} papers this week; ${paceText(g).toLowerCase()}` },
    el("i", { style: `width:${pct}%` }), g.goal && g.week < g.goal ? el("b", { class: "pace-tick", style: `left:${due}%` }) : null);
}

// ── impact ──────────────────────────────────────────────────────────────────
let jrMemo = [null, null];
// how papers from a journal usually rank for citations (the Most important job's table: last three years)
function journalPct(j) {
  const st = S.important?.stats?.journals;
  if (jrMemo[0] !== st) jrMemo = [st, new Map((st || []).filter((x) => Array.isArray(x)).map(([n, p]) => [n, p]))];
  return jrMemo[1].get(j) ?? null;
}
// 0–1: cited more than this share of papers from the same quarter in its area; for a paper too new to have
// citations, its journal's usual share; for a classic, its Relative Citation Ratio (10 or more counts fully)
function impactOf(p) {
  const m = p?.impact;
  if (m && m.age >= 4 && m.pct != null) return m.pct / 100;
  const rcr = p?.cites?.rcr ?? p?.metrics?.rcr;
  if (rcr != null && (p.cites?.n || p.metrics?.cites || 0) >= 20) return Math.min(1, Math.log10(1 + rcr) / Math.log10(11));
  const jp = m?.jpct ?? journalPct(p?.journal);
  return jp == null ? 0.4 : jp / 100;
}
function impactWord(p) {
  const m = p?.impact;
  if (m && m.age >= 4 && m.pct != null) return `${topPct(m.pct)} for citations`;
  const jp = m?.jpct ?? journalPct(p?.journal);
  return jp == null ? "" : `its journal’s papers usually rank in the ${topPct(jp)}`;
}

// ── highly cited papers you haven't opened, among the new ones ──────────────
function citedPool(system = "all", onlyArea = null, mute = null) {
  const opened = new Set(Object.keys(readLog.papers || {}));
  const feedIds = new Set((S.feed?.items || []).map((p) => String(p.pmid)));
  return Object.values(S.important?.papers || {})
    .filter((p) => p.impact && (T.impReviews || p.impact.kind === "research") && p.impact.age >= 4
      && !opened.has(String(p.pmid)) && !feedIds.has(String(p.pmid)) && !isCleared(saveKey(p))
      && homeArea(p, onlyArea) && (system === "all" || (p.systems || []).includes(system))
      && !(mute && mutedHit(p, mute)) && !hiddenByTaste(p))
    .sort((a, b) => (b.impact.score || 0) - (a.impact.score || 0) || b.impact.pct - a.impact.pct);
}
function mixCited(papers, system, onlyArea, mute) {
  const n = T.cited;
  if (!n || !papers.length) return papers;
  const pool = citedPool(system, onlyArea, mute).slice(0, Math.ceil(papers.length / n));
  if (!pool.length) return papers;
  const out = [];
  papers.forEach((p, i) => { out.push(p); if ((i + 1) % n === 0 && pool.length) out.push({ ...pool.shift(), type: "paper", _cited: true }); });
  return out;
}

// ── reading routes ──────────────────────────────────────────────────────────
// route: { id, label, sys, made, steps: [{ name, items: [pmid] }], done: { pmid: day | "no" } }
function cleanRoute(r) {
  if (!r || typeof r !== "object" || typeof r.id !== "string" || !Array.isArray(r.steps)) return null;
  const ids = (l) => (Array.isArray(l) ? l.map(String).filter((x) => /^\d{1,9}$/.test(x)).slice(0, 12) : []);
  const steps = r.steps.filter((s) => s && typeof s.name === "string").map((s) => ({ name: s.name.slice(0, 40), items: ids(s.items) })).filter((s) => s.items.length).slice(0, 6);
  if (!steps.length) return null;
  const done = Object.fromEntries(Object.entries(r.done && typeof r.done === "object" ? r.done : {})
    .filter(([k, v]) => /^\d{1,9}$/.test(k) && typeof v === "string" && v.length <= 10));
  return { id: r.id.slice(0, 60), label: String(r.label || "").slice(0, 80), sys: typeof r.sys === "string" ? r.sys.slice(0, 40) : "", tp: typeof r.tp === "string" ? r.tp.slice(0, 40) : "",
    made: /^\d{4}-\d{2}-\d{2}$/.test(r.made || "") ? r.made : localDay(), steps, done };
}
let route = cleanRoute(store.get("route", null));
let known = store.get("known", null);              // topics you said you know well: routes on them skip the basics
if (!known || typeof known !== "object" || Array.isArray(known)) known = {};
let checkins = store.get("checkin", null);         // pmid → { m: more −1/0/1, l: "new" | "ok" | "know", d }
if (!checkins || typeof checkins !== "object" || Array.isArray(checkins)) checkins = {};
const saveRoute = () => { store.set("route", route); S.feedDirty = true; };

const routeIds = () => (route ? route.steps.flatMap((s) => s.items) : []);
function routeDone(p) {
  if (!route) return false;
  const v = route.done[p];
  if (v === "no") return false;
  if (v) return true;
  if (fdRead[p]) return true;
  return readLog.events.some((e) => e[1] === p && READ_ACTS.has(e[2]) && e[0] >= route.made);
}
function routeState() {
  if (!route) return null;
  const all = routeIds().filter((p) => paperById(p));
  const done = all.filter(routeDone).length;
  return { all, done, total: all.length, next: all.find((p) => !routeDone(p)) || null };
}
// a paper about your route's topic (its Explore topic, or its organ system)
function onRoute(p) {
  if (!route || !p) return false;
  if (route.tp) return (p.topics || []).includes(route.tp) || routeIds().includes(String(p.pmid));
  return !!route.sys && (p.systems || []).includes(route.sys);
}
function routeTouch(it) {
  if (!route || !it?.pmid) return;
  const p = String(it.pmid);
  if (routeIds().includes(p) && route.done[p] !== "no" && !route.done[p]) { route.done[p] = localDay(); saveRoute(); }
}
function setRouteDone(p, on) { if (!route) return; route.done[p] = on ? localDay() : "no"; saveRoute(); }

// Foundations groups, each with the organ system most of its papers are about
function fdGroups() {
  const L = S.library, F = L?.foundations;
  if (!F?.groups) return [];
  return F.groups.map((g) => {
    const items = g.items.filter((p) => L.papers[p]);
    const c = {};
    items.forEach((p) => (L.papers[p].systems || []).forEach((y) => { c[y] = (c[y] || 0) + 1; }));
    return { id: g.id, name: g.name, part: g.part || "", items, sys: Object.keys(c).sort((a, b) => c[b] - c[a])[0] || "" };
  });
}
const sysName = (y) => S.feed?.systems?.[y] || S.important?.systems?.[y] || y;
const topicOf = (id) => S.explore?.topics?.find((t) => t.id === id) || (S.feed?.topics?.[id] ? { id, name: S.feed.topics[id].name, system: S.feed.topics[id].system || "" } : null);
// what a route would hold, without starting it. id: fd:<group>, tp:<topic> or sys:<system>
function buildRoute(id) {
  const [kind, key] = [id.slice(0, id.indexOf(":")), id.slice(id.indexOf(":") + 1)];
  const L = S.library, E = S.explore, groups = fdGroups();
  const taken = new Set(), pick = (list, n) => list.map(String).filter((p) => !taken.has(p) && paperById(p)).slice(0, n).map((p) => (taken.add(p), p));
  let label = "", sys = "", tp = "", basics = [];
  if (kind === "fd") {
    const g = groups.find((x) => x.id === key);
    if (!g) return null;
    label = g.name; sys = g.sys; basics = g.items;
  } else if (kind === "tp") {
    const t = topicOf(key);
    if (!t) return null;
    label = t.name; tp = key; sys = t.system || (S.feed?.items || []).find((p) => (p.topics || []).includes(key))?.systems?.[0] || "";
    const words = t.name.split(/[^A-Za-z0-9-]+/).filter((w) => w.length >= 3 && !/^(and|the|for|with|imaging|diagnosis|assessment|disease|cancer|therapy|PET|CT|MRI)$/i.test(w));
    const hits = (g) => g.items.filter((p) => words.some((w) => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i").test(`${L.papers[p]?.title || ""} ${fdMeta(p)?.label || ""}`))).length;
    basics = groups.filter((g) => g.id !== "start" && (hits(g) || (g.sys && g.sys === sys))).sort((a, b) => hits(b) - hits(a)).flatMap((g) => g.items);
  } else if (kind === "sys") {
    label = sysName(key); sys = key;
    basics = groups.filter((g) => g.sys === key && g.id !== "start").flatMap((g) => g.items);
  } else return null;
  const skip = known[`tp:${tp}`] || known[`sys:${sys}`];
  const steps = [];
  if (!skip) steps.push({ name: "The basics", items: pick(basics, kind === "fd" ? 8 : 4) });
  if (tp && E?.topics) {
    const t = E.topics.find((x) => x.id === tp), w = t?.windows || {};
    const gl = [...new Set(["5", "2", "1"].flatMap((k) => w[k]?.guidelines || []))].filter((p) => E.papers[p])
      .sort((a, b) => (E.papers[b].epub || E.papers[b].ppub || "").localeCompare(E.papers[a].epub || E.papers[a].ppub || ""));
    steps.push({ name: "Guidelines", items: pick(gl, 3) });
    const top = [...new Set(["5", "2", "1"].flatMap((k) => w[k]?.top || []))].filter((p) => E.papers[p])
      .sort((a, b) => (E.papers[b].metrics?.cites || 0) - (E.papers[a].metrics?.cites || 0));
    steps.push({ name: "Most cited", items: pick(top, 4) });
  } else if (sys) {
    const classics = Object.values(L?.classics || {}).flat().filter((p) => (L.papers[p]?.systems || []).includes(sys))
      .sort((a, b) => (L.papers[b].cites?.n || 0) - (L.papers[a].cites?.n || 0));
    steps.push({ name: "Classics", items: pick(classics, 2) });
    const imp = Object.values(S.important?.papers || {}).filter((p) => (p.systems || []).includes(sys) && p.impact?.kind === "research")
      .sort((a, b) => (b.impact.score || 0) - (a.impact.score || 0)).map((p) => p.pmid);
    steps.push({ name: "Most cited", items: pick(imp, 4) });
  }
  const now = Date.now();
  const fresh = (S.feed?.items || []).filter((p) => (tp ? (p.topics || []).includes(tp) : (p.systems || []).includes(sys)) && (p.conclusion?.kind || "none") !== "none")
    .map((p) => [p.pmid, paperScore(p, now).score]).sort((a, b) => b[1] - a[1]).map((x) => x[0]);
  steps.push({ name: "New this month", items: pick(fresh, 3) });
  return cleanRoute({ id, label, sys, tp, made: localDay(), steps: steps.filter((s) => s.items.length), done: {} });
}
function startRoute(id) {
  const r = buildRoute(id);
  if (!r) { toast("Not enough papers for that route yet"); return null; }
  const was = route;
  route = r; saveRoute();
  const n = r.steps.reduce((a, s) => a + s.items.length, 0);
  if (was) toastAction(`Route: ${r.label}, ${plural(n, "paper")}`, "Undo", () => { route = was; saveRoute(); refreshAfterRoute(); });
  else toast(`Route: ${r.label}, ${plural(n, "paper")}`);
  refreshAfterRoute();
  return r;
}
function stopRoute() { const was = route; route = null; saveRoute(); toastAction("Route stopped", "Undo", () => { route = was; saveRoute(); refreshAfterRoute(); }); refreshAfterRoute(); }
function refreshAfterRoute() {
  if (S.overlay === "route") drawRoute();
  if (S.tab === "tune" && typeof rerender === "function") rerender();
  if (typeof updateFeedQuietly === "function") updateFeedQuietly(1e9);
}
// what a route option holds right now (for the chooser)
function routeOptions() {
  const fd = fdGroups().map((g) => ({ id: `fd:${g.id}`, label: g.name, sys: g.sys, n: g.items.length, read: g.items.filter((p) => fdRead[p]).length }));
  const seen = new Set();
  const tps = [...(S.explore?.topics || []), ...Object.entries(S.feed?.topics || {}).map(([id, t]) => ({ id, name: t.name, system: t.system }))]
    .filter((t) => t?.id && !seen.has(t.id) && seen.add(t.id))
    .map((t) => ({ id: `tp:${t.id}`, label: t.name, sys: t.system || "", n: (S.feed?.items || []).filter((p) => (p.topics || []).includes(t.id)).length }));
  return { fd, tps };
}

// ── the Papers list's first card: this week, and your route ────────────────
function papersHeadItem() {
  const g = goalState(), r = routeState();
  return { type: "papers-head", key: "papers:head", sig: [g.goal, g.week, g.today, route?.id, r?.done, r?.next, T.order, T.cited, lightsSig()].join("|") };
}
function papersHeadEl() {
  const g = goalState(), r = routeState(), p = planState();
  const next = r?.next ? paperById(r.next) : null;
  const wants = [p.P.review && p.r < p.P.review ? `a review (30–45 min)` : null, p.P.studies && p.s < p.P.studies ? `${plural(p.P.studies - p.s, "study", "studies")} (20–30 min each)` : null].filter(Boolean);
  return el("article", { class: "card brief-card papers-head" + (p.lit ? " all-lit" : ""), "data-key": "papers:head" },
    !p.any ? null : el("div", { class: "ph-plan" },
      el("div", { class: "ph-row" }, el("b", {}, "This week"), el("span", {}, p.lit ? "Every light on" : wants.length ? `Still to read: ${wants.join(" and ")}` : "Papers done; the month’s TOCs are left")),
      lightsEl(planLightGroups(p), { label: "This week’s reading", all: p.lit }),
      el("div", { class: "toc-line" }, el("span", { class: "ph-step" }, "Tables of contents"),
        p.toc.map((t) => el("button", { class: "toc-chip" + (t.done ? " done" : ""), onclick: () => openToc(t.j) }, `${t.done ? "✓ " : ""}${jrShort(t.j)}`)))),
    g.goal ? el("div", { class: "ph-goal" },
      el("div", { class: "ph-row" }, el("b", {}, "This week"), el("span", {}, `${g.week} of ${plural(g.goal, "paper")}${g.today ? ` · ${g.today} today` : ""}`),
        el("span", { class: "ph-pace" + (g.week >= g.due ? " ok" : "") }, paceText(g))),
      goalBar(g)) : null,
    r ? el("div", { class: "ph-route" },
      el("div", { class: "ph-row" }, el("b", {}, "Route"), el("button", { class: "ph-link", onclick: openRoute }, route.label), el("span", {}, `${r.done} of ${r.total}`)),
      progressEl(r.done, r.total),
      next ? el("button", { class: "ph-next", onclick: () => openAbstract({ ...next, type: "paper" }) },
        el("span", { class: "ph-step" }, `Next · ${route.steps.find((s) => s.items.includes(r.next))?.name || ""}`), el("span", { class: "clamp2" }, fdMeta(r.next)?.label || next.title))
        : el("p", { class: "fine" }, "Route done. Choose another, or keep this one to look back on."))
      : el("p", { class: "ph-none" }, "A reading route takes one topic in order: the basics from Foundations, its guidelines, its most-cited papers, then the best new ones."),
    el("div", { class: "ph-acts" },
      el("div", { class: "seg ph-order", role: "group", "aria-label": "Order", style: "grid-template-columns:1fr 1fr" },
        [["ranked", "Best first"], ["newest", "Newest"]].map(([v, l]) => el("button", { "aria-pressed": String(T.order === v),
          onclick: () => { setTune({ order: v }); refreshFeed(); } }, l))),
      el("button", { class: "act", onclick: r ? openRoute : openRoutePicker }, r ? "Route" : "Choose a route")));
}
// Today: the next paper on your route, in Foundations' place
function routeNextItem() {
  const r = routeState();
  return r?.next ? { type: "route-next", key: "route:next", sig: `${route.id}|${r.next}|${r.done}`, r } : null;
}
function routeNextEl(it) {
  const r = it.r, c = paperById(r.next), step = route.steps.find((s) => s.items.includes(r.next))?.name || "";
  if (!c) return el("article", { class: "card brief-card" });
  return el("article", { class: "card brief-card fd-card route-card", "data-key": "route:next" },
    el("div", { class: "card-meta" }, el("span", { class: "card-journal" }, "Your route"), el("span", {}, `${route.label} · ${r.done} of ${r.total}`),
      el("span", { class: "meta-cats" }, step)),
    progressEl(r.done, r.total),
    el("div", { class: "concl" }, el("div", { class: "concl-inner" },
      el("h2", { class: "fd-label" }, fdMeta(r.next)?.label || c.title),
      fdMeta(r.next)?.why ? el("p", { class: "fd-why-big" }, fdMeta(r.next).why) : null)),
    footEl(el("span", {}, [c.journal, (c.epub || c.ppub || "").slice(0, 4), impactWord(c)].filter(Boolean).join(" · ")),
      txtBtn("Route", { "aria-label": "Your whole route", onclick: openRoute }),
      icBtn(ICONS.abstract, "Abstract", { onclick: () => openAbstract({ ...c, type: "paper" }) }),
      icBtn(ICONS.check, "Mark as read", { onclick: () => { setRouteDone(r.next, true); updateFeedQuietly(1e9); } })));
}

// ── the route page, and choosing one ────────────────────────────────────────
function openRoute() {
  if (!route) { openRoutePicker(); return; }
  if (typeof closeSheet === "function" && $("#sheet")?.classList.contains("open")) closeSheet();
  $("#topic-title").textContent = route.label;
  S.overlay = "route";
  drawRoute();
  const ov = $("#topic");
  if (!ov.classList.contains("open")) topicOpener = document.activeElement;
  ov.classList.add("open");
  ov.setAttribute("aria-hidden", "false");
  setInert();
  $("#topic-back").focus({ preventScroll: true });
}
function drawRoute() {
  const body = $("#topic-body");
  if (!route) { body.replaceChildren(el("p", { class: "nothing" }, "No route. Choose one from Papers.")); return; }
  const st = routeState(), keep = body.scrollTop;
  const row = (p) => {
    const c = paperById(p);
    if (!c) return null;
    const done = routeDone(p), m = fdMeta(p);
    const year = (c.epub || c.ppub || "").slice(0, 4) || c.cites?.year || c.metrics?.year || "";
    const cites = c.cites?.n || c.metrics?.cites || c.impact?.cites;
    return el("li", { class: "fd-row" + (done ? " read" : "") + (p === st.next ? " next" : "") },
      el("button", { class: "fd-check", role: "checkbox", "aria-checked": String(done), "aria-label": `${m?.label || c.title}: ${done ? "read" : "not read yet"}`,
        onclick: () => { setRouteDone(p, !done); drawRoute(); } }, done ? icon(ICONS.check) : null),
      el("button", { class: "fd-open", onclick: () => openAbstract({ ...c, type: "paper" }) },
        el("b", {}, m?.label || c.title),
        m?.why ? el("span", { class: "fd-why" }, m.why) : null,
        el("span", { class: "fd-src" }, [c.journal, year, cites ? `${Number(cites).toLocaleString()} citations` : null, (c.design?.strength || 0) >= 3 ? designOf(c) : null].filter(Boolean).join(" · "))));
  };
  body.replaceChildren(el("div", { class: "fd-page" },
    el("p", { class: "lede small" }, `One topic in order: ${route.steps.map((s) => s.name.toLowerCase()).join(", then ")}. Opening a paper counts it as read; tap the circle to change that.`),
    el("div", { class: "fd-total" }, el("b", {}, `${st.done} of ${st.total} read`), progressEl(st.done, st.total)),
    route.steps.map((s) => {
      const items = s.items.filter((p) => paperById(p));
      return el("section", { class: "sect" },
        el("h2", {}, s.name, el("span", { class: "fd-count" }, `${items.filter(routeDone).length} of ${items.length}`)),
        el("ul", { class: "rows fd-list" }, items.map(row)));
    }),
    el("div", { class: "link-row" },
      el("button", { class: "act", onclick: () => { startRoute(route.id); } }, "Refresh the new papers"),
      el("button", { class: "act", onclick: () => { closeTopic(); openRoutePicker(); } }, "Choose another"),
      el("button", { class: "act", onclick: () => { stopRoute(); closeTopic(); } }, "Stop this route")),
    el("p", { class: "fine" }, "The basics come from Foundations; guidelines and most-cited papers from Explore’s topics and Most important (NIH iCite); new ones from your feed, best first. Your route stays on this phone.")));
  body.scrollTop = keep;
}
function openRoutePicker(focusSys = null) {
  const { fd, tps } = routeOptions();
  const bySys = {};
  tps.forEach((t) => { (bySys[t.sys || "other"] ||= []).push(t); });
  const pickBtn = (o, sub) => el("button", { class: "rt-pick" + (route?.id === o.id ? " on" : ""), onclick: () => { closeSheet(); startRoute(o.id); } },
    el("b", {}, o.label), el("span", {}, sub));
  const order = Object.keys(bySys).sort((a, b) => (a === focusSys ? -1 : b === focusSys ? 1 : sysName(a).localeCompare(sysName(b))));
  openSheet(
    el("h2", { id: "sheet-title" }, "Choose a reading route"),
    el("p", { class: "sub" }, "Each route takes one topic in order: the basics, guidelines, the most-cited papers, then the best new ones. Papers on your route also move up in Best first."),
    fd.length ? [el("div", { class: "ctl-label" }, "From Foundations"),
      el("div", { class: "rt-grid" }, fd.map((o) => pickBtn(o, `${o.read} of ${o.n} basics read`)))] : null,
    order.map((y) => [el("div", { class: "ctl-label" }, y === "other" ? "Other topics" : sysName(y)),
      el("div", { class: "rt-grid" }, bySys[y].map((o) => pickBtn(o, o.n ? `${plural(o.n, "new paper")}` : "Guidelines and most cited")))]));
}

// ── the check-in on a paper's page ──────────────────────────────────────────
function paperRouteId(it) {
  const tp = (it.topics || []).find((t) => topicOf(t));
  return tp ? `tp:${tp}` : (it.systems || [])[0] ? `sys:${it.systems[0]}` : null;
}
function routeLabelOf(id) { if (!id) return ""; const [k, v] = [id.slice(0, id.indexOf(":")), id.slice(id.indexOf(":") + 1)]; return k === "tp" ? topicOf(v)?.name || v : k === "sys" ? sysName(v) : fdGroups().find((g) => g.id === v)?.name || v; }
function setCheckin(it, patch) {
  const k = String(it.pmid);
  checkins[k] = { ...(checkins[k] || {}), ...patch, d: localDay() };
  const keys = Object.keys(checkins);
  if (keys.length > 1500) keys.slice(0, keys.length - 1500).forEach((x) => delete checkins[x]);
  store.set("checkin", checkins);
}
function checkinEl(it) {
  if (!it?.pmid || isNewsItem(it)) return null;
  const box = el("section", { class: "checkin", "aria-label": "Your take on this paper" });
  const rid = paperRouteId(it), rlabel = routeLabelOf(rid);
  const draw = (said = "") => {
    const c = checkins[String(it.pmid)] || {}, r = T.reacts[saveKey(it)] || 0;
    const seg = (label, opts, cur, pick) => el("div", { class: "ci-row" }, el("span", { class: "ci-q" }, label),
      el("div", { class: "seg", role: "group", "aria-label": label, style: `grid-template-columns:repeat(${opts.length},1fr)` },
        opts.map(([v, l]) => el("button", { "aria-pressed": String(cur === v), onclick: () => pick(v) }, l))));
    const rank = { tp: 0, jr: 1, ds: 2, sys: 3 };
    const feats = featuresOf(it).filter((f) => /^(tp|sys|jr|ds):/.test(f)).sort((a, b) => rank[a.split(":")[0]] - rank[b.split(":")[0]]).slice(0, 3).map((f) => featureName(f)[0]);
    const onIt = route && rid && route.id === rid;
    box.replaceChildren(...[
      el("h3", {}, "Your take"),
      seg("More papers like this?", [[-1, "Fewer"], [0, "Same"], [1, "More"]], r, (v) => {
        if (v !== r) react(it, v || r);       // Same takes back what you said
        setCheckin(it, { m: v });
        draw(v ? `Papers like this one (${feats.join("; ")}) will move ${v > 0 ? "up" : "down"} from your next refresh.` : "Back to how it was.");
      }),
      seg("This paper was", [["new", "New to me"], ["ok", "About right"], ["know", "Known to me"]], c.l, (v) => {
        setCheckin(it, { l: v });
        if (v === "know" && rid) { known[rid] = localDay(); store.set("known", known); }
        if (v !== "know" && rid && known[rid]) { delete known[rid]; store.set("known", known); }
        draw(v === "new" ? (rid ? `A route on ${rlabel} starts with the basics, then the guidelines and the most-cited papers.` : "")
          : v === "know" ? (rid ? `Routes on ${rlabel} will skip the basics.` : "Noted.") : "Noted.");
      }),
      said ? el("p", { class: "ci-said" }, said) : null,
      rid && !onIt && (c.l === "new" || route == null) ? el("div", { class: "ci-route" },
        el("button", { class: "act", onclick: () => { const done = startRoute(rid); if (done) draw(`You’re on the ${done.label} route.`); } },
          route ? `Switch your route to ${rlabel}` : `Start a route on ${rlabel}`),
        el("button", { class: "inline-link", onclick: () => openRoutePicker((it.systems || [])[0]) }, "Other routes")) : null,
      onIt ? el("p", { class: "fine" }, `On your ${route.label} route: ${routeState().done} of ${routeState().total} read. `,
        el("button", { class: "inline-link", onclick: openRoute }, "See the route")) : null].filter(Boolean));
  };
  draw();
  return box;
}

// ── a high-yield week ───────────────────────────────────────────────────────
// Instead of a count: one review or updated guideline a week (30–45 minutes), one or two primary
// studies (20–30 minutes), and each month the tables of contents of a few journals scanned, with
// two to four papers flagged to read in full. Lights at the top of Today and Papers come on as you go.
const PLAN_TITLE = /\b(consensus|guidelines?|white paper|appropriateness criteria|practice parameter|lexicon|position (paper|statement)|expert recommendations|\w+-RADS,? (v|version) ?\d[\d.]*|reporting and data system,? version)\b/i;
const PRIMARY_DESIGN = /Prospective|Retrospective|Randomized|Meta-analysis|Systematic review|Secondary/;
// r: a review, guideline or reporting system (a practice-changer); p: a primary study; "": neither
function planKind(p) {
  if (!p || !p.pmid) return "";
  const badges = (p.design?.badges || []).map((b) => b.label), pt = (p.pub_types || []).join("|");
  if (badges.includes("Case report") || /Editorial|Letter|Comment|News|Erratum/.test(pt)) return "";
  if (badges.includes("Review") || badges.includes("Guideline / consensus")) return "r";
  if (badges.some((b) => PRIMARY_DESIGN.test(b))) return "p";
  if (p.journal === "Radiographics" || PLAN_TITLE.test(p.title || "")) return "r";
  return p.conclusion?.kind === "structured" ? "p" : "";
}
const readKind = (p) => readLog.papers?.[p]?.[3] || planKind(paperById(p)) || "";
let tocDone = store.get("tocDone", null);           // "2026-11|Radiology" → the day you finished scanning it
if (!tocDone || typeof tocDone !== "object" || Array.isArray(tocDone)) tocDone = {};
const JR_SHORT = { "AJR Am J Roentgenol": "AJR", "Abdom Radiol (NY)": "Abdominal Radiology", Radiographics: "RadioGraphics", "J Nucl Med": "JNM", "Eur J Nucl Med Mol Imaging": "EJNMMI",
  "J Cardiovasc Comput Tomogr": "JCCT", "JACC Cardiovasc Imaging": "JACC Imaging", "Eur Radiol": "European Radiology" };
const jrShort = (j) => JR_SHORT[j] || j;
const thisMonth = () => localDay().slice(0, 7);
const tocPapers = (j, ym = thisMonth()) => (S.feed?.items || []).filter((p) => p.journal === j && (p.added || "").startsWith(ym))
  .sort((a, b) => (a.added || "").localeCompare(b.added || ""));
let planMemo = { key: "" }, planVer = 0;
function planState() {
  const key = [readLog.events.length, planVer, localDay(), S.feed?.generated, Object.keys(S.saved).length].join("|");
  if (planMemo.t === T && planMemo.key === key) return planMemo.v;
  planMemo = { t: T, key, v: planStateNow() };
  return planMemo.v;
}
function planStateNow() {
  const P = T.plan, mon = localDay(mondayOf()), ym = thisMonth();
  let r = 0, s = 0;
  for (const p of papersRead(mon)) { const k = readKind(p); if (k === "r") r++; else if (k === "p") s++; }
  const toc = P.toc.map((j) => ({ j, done: !!tocDone[`${ym}|${j}`], n: tocPapers(j, ym).length }));
  const flags = Object.values(S.saved).filter((i) => typeof i.toread === "string" && i.toread.startsWith(ym)).length;
  const any = !!(P.review || P.studies || P.flags || toc.length);
  return { P, r, s, toc, flags, ym, any, lit: any && (!P.review || r >= P.review) && (!P.studies || s >= P.studies) && toc.every((t) => t.done) && (!P.flags || flags >= P.flags) };
}
// World: each kind's stories read (opened or listened to) today, or this week
let wqMemo = {};
function worldQuota() {
  const key = `${S.statsVer || 0}|${localDay()}`;
  if (wqMemo.t === T && wqMemo.news === S.news && wqMemo.key === key) return wqMemo.v;
  wqMemo = { t: T, news: S.news, key, v: worldQuotaNow() };
  return wqMemo.v;
}
function worldQuotaNow() {
  const q = T.worldQuota;
  if ((!q?.n && !q?.rest) || !S.news) return null;
  const days = [];
  const first = q.per === "week" ? mondayOf() : new Date();
  for (let d = new Date(first.getFullYear(), first.getMonth(), first.getDate()); localDay(d) <= localDay(); d = addDays(d, 1)) days.push(localDay(d));
  const kinds = presentKinds().filter((k) => kindGroup(k) === "world" && k !== "deals" && (T.mix[k] ?? 1) > 0)
    .sort((a, b) => (WORLD_FOCUS.includes(b) ? 1 : 0) - (WORLD_FOCUS.includes(a) ? 1 : 0));        // national and markets first
  const rows = kinds.map((k) => {
    const of = WORLD_FOCUS.includes(k) ? q.n : q.rest || 0;
    const got = days.reduce((a, d) => a + (stats.days[d]?.k?.[k]?.[0] || 0), 0);       // a story counts once you've read its card: scrolled past it, or opened it
    return { k, of, focus: WORLD_FOCUS.includes(k), got: Math.min(of, got), need: Math.max(0, of - got) };
  }).filter((r) => r.of > 0);
  return { n: q.n, rest: q.rest, per: q.per, rows, lit: rows.length > 0 && rows.every((r) => !r.need) };
}
const lightsSig = () => { const p = planState(), w = worldQuota(); return [p.r, p.s, p.flags, p.toc.filter((t) => t.done).length, w ? w.rows.map((r) => r.got).join("") : ""].join(","); };

// a row of lights: [{ label, on, of, open }]; a group whose lights are all on is lit
function lightsEl(groups, { label, all } = {}) {
  return el("div", { class: "lights" + (all ? " all-lit" : ""), role: "group", "aria-label": label || "Your reading" },
    groups.filter((g) => g.of > 0).map((g) => el(g.open ? "button" : "span", { class: "lt" + (g.on >= g.of ? " lit" : ""), ...(g.open ? { onclick: g.open } : {}),
      "aria-label": `${g.label}: ${g.on} of ${g.of}${g.on >= g.of ? ", done" : ""}` },
      el("span", { class: "lt-dots", "aria-hidden": "true" }, Array.from({ length: g.of }, (_, i) => el("i", { class: i < g.on ? "on" : "" }))),
      el("span", { class: "lt-l" }, g.label))));
}
function planLightGroups(p = planState()) {
  const goPapers = () => { closeSheet(); if (S.tab !== "feed") switchTab("feed"); S.kind = "papers"; refreshFeed(); };
  return [
    { label: "Review", on: Math.min(p.r, p.P.review), of: p.P.review, open: goPapers },
    { label: "Studies", on: Math.min(p.s, p.P.studies), of: p.P.studies, open: goPapers },
    { label: "TOCs", on: p.toc.filter((t) => t.done).length, of: p.toc.length, open: () => openToc(p.toc.find((t) => !t.done)?.j || p.toc[0]?.j) },
    { label: "Flagged", on: Math.min(p.flags, p.P.flags), of: p.P.flags, open: () => openToc(p.toc.find((t) => !t.done)?.j || p.toc[0]?.j) },
  ];
}
function worldLightGroups(w = worldQuota()) {
  if (!w) return [];
  const go = (k) => () => { closeSheet(); if (S.tab !== "feed") switchTab("feed"); S.kind = k; refreshFeed(); };
  return w.rows.map((r) => ({ label: kindLabel(r.k), on: r.got, of: r.of, open: go(r.k) }));
}
function coverLightsEl() {
  const p = planState(), w = worldQuota();
  if (!p.any && !w) return null;
  return el("div", { class: "cover-lights" },
    p.any ? el("div", { class: "cl-row" }, el("span", { class: "cl-h" }, "This week"), lightsEl(planLightGroups(p), { label: "This week’s papers", all: p.lit })) : null,
    w ? el("div", { class: "cl-row" }, el("span", { class: "cl-h" }, w.per === "week" ? "World, this week" : "World today"), lightsEl(worldLightGroups(w), { label: "World", all: w.lit })) : null);
}
// the cards that show lights redraw in place (same element, so nothing else moves) when a count changes
let lightsWas = "";
function refreshLights(force = false) {
  const sig = lightsSig();
  if (!force && sig === lightsWas) return;
  lightsWas = sig;
  const swap = (sel, make) => document.querySelectorAll(sel).forEach((card) => {
    const fresh = make();
    if (!fresh) return;
    card.classList.toggle("all-lit", fresh.classList.contains("all-lit"));     // keep the classes the feed gave the card
    card.replaceChildren(...fresh.childNodes);
  });
  swap('#view-feed .card[data-key="world:head"]', () => (worldQuota() ? worldHeadEl() : null));
  swap('#view-feed .card[data-key="papers:head"]', () => papersHeadEl());
  document.querySelectorAll("#view-feed .cover-lights").forEach((n) => { const f = coverLightsEl(); if (f) n.replaceWith(f); else n.remove(); });
  if (S.overlay === "toc" && $("#topic")?.classList.contains("open")) drawToc();
  paintFloater();
}
// a light that just came on says so (once)
let litSaid = store.get("litSaid", null);
if (!litSaid || typeof litSaid !== "object") litSaid = {};
let lightsT = 0;
function lightCheck(it, type = "open") {
  clearTimeout(lightsT); lightsT = setTimeout(() => refreshLights(), 120);      // a burst of cards scrolled past redraws the lights once
  const say = (key, msg) => { if (litSaid[key]) return; litSaid = Object.fromEntries(Object.entries(litSaid).filter(([, d]) => d >= localDay(daysAgo(40)))); litSaid[key] = localDay(); store.set("litSaid", litSaid); toast(msg); };
  if (it.pmid) {
    const p = planState(), k = planKind(it), wk = localDay(mondayOf());
    if (p.lit) say(`plan:${wk}:all`, "All this week’s reading lights are on");
    else if (k === "r" && p.P.review && p.r >= p.P.review) say(`plan:${wk}:r`, "Review light on for this week");
    else if (k === "p" && p.P.studies && p.s >= p.P.studies) say(`plan:${wk}:p`, "Study lights on for this week");
    return;
  }
  const w = worldQuota(), k = it.kind || kindOf(it);
  const row = w?.rows.find((r) => r.k === k);
  if (!row || row.need) return;
  const stamp = w.per === "week" ? localDay(mondayOf()) : localDay();
  if (w.lit) say(`world:${stamp}:all`, `All World lights on${w.per === "week" ? " this week" : " today"}`);
  else if (type !== "seen") say(`world:${stamp}:${k}`, `${kindLabel(k)} lit · ${w.rows.filter((r) => r.need).length} to go`);     // while you scroll, the floater shows it
}

// the picks that would light the plan: the best review and the best primary study you haven't opened
const DIAG_RE = /\b(sensitivity|specificity|diagnostic (accuracy|performance)|AUC|area under|interobserver|inter-reader|pitfalls?|false[- ]positive|false[- ]negative)\b/i;
function planPicks(system = "all") {
  const opened = new Set(Object.keys(readLog.papers || {})), now = Date.now();
  const pool = (S.feed?.items || []).filter((p) => !opened.has(String(p.pmid)) && homeArea(p) && !hiddenByTaste(p) && !isCleared(saveKey(p))
    && (system === "all" || (p.systems || []).includes(system)) && (p.conclusion?.kind || "none") !== "none");
  const best = (k, bonus) => pool.filter((p) => planKind(p) === k).map((p) => [p, paperScore(p, now).score * (bonus(p) ? 1.25 : 1)]).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  return { review: best("r", (p) => /RADS|lexicon|guideline|consensus|update/i.test(p.title || "")), study: best("p", (p) => DIAG_RE.test(`${p.title} ${p.conclusion?.text || ""}`)) };
}
function planFront(papers, system) {
  const p = planState(), picks = planPicks(system), front = [];
  if (p.P.review && p.r < p.P.review && picks.review) front.push({ ...picks.review, type: "paper", _plan: "review" });
  if (p.P.studies && p.s < p.P.studies && picks.study) front.push({ ...picks.study, type: "paper", _plan: "study" });
  if (!front.length) return papers;
  const ids = new Set(front.map((x) => String(x.pmid)));
  return [...front, ...papers.filter((x) => x.type !== "paper" || !ids.has(String(x.pmid)))];
}
// World: the lights, then the next unread stories of each kind that isn't lit yet, taking turns
function worldFront(mixed) {
  const w = worldQuota();
  if (!w) return [null, [], mixed];
  const head = { type: "world-head", key: "world:head", sig: w.rows.map((r) => r.got).join("") };
  const want = w.rows.filter((r) => r.need), front = [], used = new Set();
  const seen = (i) => !!S.readSet?.has(listKey(i));
  for (let round = 0; round < Math.max(...w.rows.map((r) => r.of), 0); round++) {
    for (const r of want) {
      if (round >= r.need) continue;
      const i = mixed.find((x) => x.type === "news" && x.kind === r.k && !used.has(x) && !seen(x));
      if (i) { used.add(i); front.push({ ...i, _quota: r.k }); }
    }
  }
  return [head, front, mixed.filter((x) => !used.has(x))];
}
function worldHeadEl() {
  const w = worldQuota();
  if (!w) return el("article", { class: "card brief-card" });
  const left = w.rows.filter((r) => r.need);
  const mk = typeof hzEvents === "function" && T.horizon.kinds.markets !== false ? hzEvents(14).filter((e) => e.kind === "markets").slice(0, 3) : [];
  const when = (e) => { const d = hzStart(e), days = dayDiff(d); return days <= 0 ? "today" : days === 1 ? "tomorrow" : days < 7 ? d.toLocaleDateString("en-US", { weekday: "short" }) : d.toLocaleDateString("en-US", { month: "short", day: "numeric" }); };
  return el("article", { class: "card brief-card world-head" + (w.lit ? " all-lit" : ""), "data-key": "world:head" },
    el("div", { class: "ph-row" }, el("b", {}, w.per === "week" ? "World this week" : "World today"),
      el("span", {}, w.lit ? "Every light on" : `National and markets first · ${left.reduce((a, r) => a + r.need, 0)} to go`)),
    lightsEl(worldLightGroups(w), { label: "World", all: w.lit }),
    mk.length ? el("button", { class: "wh-mk", onclick: () => (typeof openHorizon === "function" ? openHorizon() : null) },
      el("span", { class: "ph-step" }, "Markets ahead"), el("span", {}, mk.map((e) => `${e.title} ${when(e)}`).join(" · "))) : null);
}

// ── a month's tables of contents ────────────────────────────────────────────
function openToc(j) {
  if (!j) { toast("Choose journals in Tune → Feed → Papers"); return; }
  if ($("#sheet")?.classList.contains("open")) closeSheet();
  S.tocJ = j;
  $("#topic-title").textContent = `${jrShort(j)}, ${new Date().toLocaleDateString("en-US", { month: "long" })}`;
  S.overlay = "toc";
  drawToc();
  const ov = $("#topic");
  if (!ov.classList.contains("open")) topicOpener = document.activeElement;
  ov.classList.add("open");
  ov.setAttribute("aria-hidden", "false");
  setInert();
  $("#topic-back").focus({ preventScroll: true });
}
function setFlag(it, on) {
  const k = String(it.pmid);
  if (on && !S.saved[k]) toggleSave({ ...it, type: "paper" });
  if (!S.saved[k]) return false;
  if (on) S.saved[k].toread = localDay(); else delete S.saved[k].toread;      // (ft is the paper's full-text link)
  planVer++;
  if (!store.set("saved", S.saved)) { toast("Couldn’t flag it: this phone’s storage is full."); return false; }
  setTimeout(() => refreshLights(), 0);
  const n = planState().flags, want = T.plan.flags;
  toast(on ? `Flagged to read in full · ${n} this month${want ? ` of ${want}` : ""}` : "No longer flagged");
  S.feedDirty = true;
  return true;
}
function drawToc() {
  const j = S.tocJ, body = $("#topic-body"), ym = thisMonth(), keep = body.scrollTop;
  const list = tocPapers(j, ym), st = planState(), done = !!tocDone[`${ym}|${j}`];
  const row = (p) => {
    const k = String(p.pmid), flagged = !!S.saved[k]?.toread, kind = planKind(p);
    return el("li", { class: "toc-row" },
      el("button", { class: "toc-open", onclick: () => openAbstract({ ...p, type: "paper" }) },
        el("b", {}, p.title),
        el("span", { class: "fd-src" }, [kind === "r" ? "Review or guideline" : designOf(p), p.sample ? `n = ${p.sample}` : null, fmtDate(p.added)].filter(Boolean).join(" · "))),
      figSrc(p.fig) && T.pictures ? el("button", { class: "toc-fig", "aria-label": `${p.fig.n || "Figure"}`, onclick: () => openFigure(p) },
        el("img", { src: figSrc(p.fig), alt: "", loading: "lazy" })) : null,
      el("button", { class: "toc-flag" + (flagged ? " on" : ""), "aria-pressed": String(flagged), "aria-label": flagged ? "Flagged to read in full" : "Flag to read in full",
        onclick: () => { if (setFlag(p, !flagged)) drawToc(); } }, icon(ICONS.save), flagged ? "Flagged" : "Flag"));
  };
  body.replaceChildren(el("div", { class: "fd-page" },
    el("p", { class: "lede small" }, "Scan the titles, then the abstract and key figure of any that catch you. Flag two to four a month to read in full."),
    el("div", { class: "chips wrap toc-jr" }, st.toc.map((t) => el("button", { class: "chip", "aria-pressed": String(t.j === j), onclick: () => { S.tocJ = t.j; $("#topic-title").textContent = `${jrShort(t.j)}, ${new Date().toLocaleDateString("en-US", { month: "long" })}`; drawToc(); } },
      `${t.done ? "✓ " : ""}${jrShort(t.j)} ${t.n}`))),
    el("p", { class: "fine" }, `${plural(st.flags, "paper")} flagged this month${T.plan.flags ? ` (the plan asks for ${T.plan.flags} to 4)` : ""}. Scrolling to the end counts as scanning it.`),
    list.length ? el("div", { class: "toc-prog" + (done ? " done" : "") }, el("span", { class: "toc-prog-n" }, done ? "Scanned" : `${tocSeen(j)} of ${list.length} scanned`),
      el("span", { class: "progress" }, el("i", { style: `width:${done ? 100 : Math.round((tocSeen(j) / list.length) * 100)}%` }))) : null,
    list.length ? el("ul", { class: "rows toc-list" }, list.map(row)) : el("p", { class: "nothing" }, `No ${jrShort(j)} papers in your feed this month yet.`),
    el("div", { class: "link-row" }, el("button", { class: "act" + (done ? " on" : ""), "aria-pressed": String(done), onclick: () => setScanned(j, !done) },
      done ? "Scanned ✓" : "Done scanning")),
    el("p", { class: "fine" }, "Papers PubMed added this month from the journal, from your feed. Flagged papers are saved, under To read in full in Saved.")));
  body.scrollTop = keep;
  setTimeout(tocScrolled, 0);
}

// ── the floater ─────────────────────────────────────────────────────────────
// Scroll down World or Today and the weather strip gives way to a row of squares, one for each
// card you mean to get through (World: your share of each kind; Today: each card in the stack).
// A square lights once you've scrolled past its card. When they're all lit, the row folds into a
// thin red band; back at the top, the weather returns.
let passed = store.get("passed", null);
if (!passed || typeof passed !== "object" || !Array.isArray(passed.k)) passed = { d: "", k: [] };
const FL = { on: false, sig: "", saveT: 0 };
const todayKeys = () => (S.list || []).filter((i) => !["brief-cover", "brief-end"].includes(i.type)).map(listKey);
function floaterModel() {
  if (!T.floater || S.tab !== "feed") return null;
  if (S.kind === "world") {
    const w = worldQuota();
    return w?.rows.length ? { label: w.per === "week" ? "World this week" : "World today", groups: w.rows.map((r) => ({ name: kindLabel(r.k), lit: Array.from({ length: r.of }, (_, i) => i < r.got) })) } : null;
  }
  if (S.kind === "papers") {
    const groups = planLightGroups().filter((g) => g.of > 0);
    return groups.length ? { label: "This week", groups: groups.map((g) => ({ name: g.label, lit: Array.from({ length: g.of }, (_, i) => i < g.on) })) } : null;
  }
  if (S.kind === "today") {
    const keys = todayKeys(), done = new Set(passed.d === localDay() ? passed.k : []);
    return keys.length ? { label: "Today", groups: [{ name: "cards", lit: keys.map((k) => done.has(k)) }] } : null;
  }
  return null;
}
function paintFloater() {
  const box = $("#floater"), view = $("#view-feed"), head = $(".head");
  if (!box || !view || !head) return;
  const m = floaterModel();
  const down = view.scrollTop > (FL.on ? 24 : 72);         // a little give, so it doesn't flicker at the edge
  const on = !!m && down && S.tab === "feed";
  if (on) {
    const all = m.groups.every((g) => g.lit.every(Boolean)), n = m.groups.reduce((a, g) => a + g.lit.filter(Boolean).length, 0), of = m.groups.reduce((a, g) => a + g.lit.length, 0);
    const sig = `${all}|${m.groups.map((g) => g.lit.map(Number).join("")).join(",")}`;
    if (sig !== FL.sig) {
      FL.sig = sig;
      box.classList.toggle("done", all);
      box.setAttribute("aria-label", all ? `${m.label}: every card read. Back to the top.` : `${m.label}: ${n} of ${of} read. Back to the top.`);
      box.replaceChildren(...(all ? [] : [el("span", { class: "fl-l" }, m.label),
        el("span", { class: "fl-sq", "aria-hidden": "true" }, m.groups.map((g) => el("span", { class: "fl-g" + (g.lit.every(Boolean) ? " lit" : ""), title: g.name },
          g.lit.map((x) => el("i", { class: x ? "on" : "" }))))),
        el("span", { class: "fl-n" }, `${n}/${of}`)]));
    }
  }
  if (on === FL.on) return;
  const h0 = head.offsetHeight;                // the swap can change the header's height: keep the cards where they were
  FL.on = on; box.hidden = !on; head.classList.toggle("floating", on);
  if (!on) FL.sig = "";
  const dh = head.offsetHeight - h0;
  if (dh && view.scrollTop > 0) view.scrollTop = Math.max(0, view.scrollTop + dh);
}
// cards scrolled past: a World story counts as read; Today remembers which cards you got through
function notePassed() {
  const view = $("#view-feed");
  if (!view || S.tab !== "feed" || !T.floater || !["world", "today", "papers"].includes(S.kind)) return;
  const top = view.getBoundingClientRect().top + 2;
  let changed = false;
  if (passed.d !== localDay()) passed = { d: localDay(), k: [] };
  for (const c of feedCards()) {
    if (c._passed || c.getBoundingClientRect().bottom > top) continue;
    c._passed = true;
    const it = c._it;
    if (S.kind === "today") {
      const k = listKey(it);
      if (!passed.k.includes(k)) { passed.k.push(k); changed = true; }
    }
    if (!SPECIAL.has(it.type)) bump("seen", it);
  }
  if (changed) refreshLights();
  if (changed) { clearTimeout(FL.saveT); FL.saveT = setTimeout(() => store.set("passed", { d: passed.d, k: passed.k.slice(-300) }), 600); }
}
(function floaterInit() {
  const view = document.getElementById("view-feed"), box = document.getElementById("floater");
  if (!view || !box) return;
  let raf = 0;
  view.addEventListener("scroll", () => { raf ||= requestAnimationFrame(() => { raf = 0; notePassed(); paintFloater(); }); }, { passive: true });
  box.addEventListener("click", () => view.scrollTo({ top: 0, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }));
})();

// a table of contents counts as scanned once you've scrolled through to its last paper (and stayed a moment)
const TOC = { seen: {}, off: {}, endT: 0, raf: 0 };       // off: scans you took back by hand (scrolling won't redo them this session)
const tocSeen = (j) => (TOC.seen[`${thisMonth()}|${j}`] || new Set()).size;
function setScanned(j, on, auto = false) {
  const key = `${thisMonth()}|${j}`;
  if (!on) { delete TOC.seen[key]; TOC.off[key] = true; } else if (!auto) delete TOC.off[key];
  if (on) tocDone[key] = localDay(); else delete tocDone[key];
  planVer++;
  for (const k of Object.keys(tocDone)) if (k.slice(0, 7) < localDay(daysAgo(400)).slice(0, 7)) delete tocDone[k];
  store.set("tocDone", tocDone); S.feedDirty = true;
  const p = planState();
  if (on) toast(p.toc.every((t) => t.done) ? "Every table of contents scanned this month" : `${jrShort(j)} ${auto ? "scanned to the end" : "scanned"} · ${p.toc.filter((t) => !t.done).length} to go`);
  refreshLights(true);
}
function tocScrolled() {
  const body = $("#topic-body");
  if (S.overlay !== "toc" || !body || !$("#topic")?.classList.contains("open")) return;
  const j = S.tocJ, key = `${thisMonth()}|${j}`, rows = [...body.querySelectorAll(".toc-row")];
  if (!rows.length || tocDone[key] || TOC.off[key]) return;
  const seen = TOC.seen[key] ||= new Set();
  const bottom = body.getBoundingClientRect().bottom;
  rows.forEach((r, i) => { if (r.getBoundingClientRect().bottom <= bottom) seen.add(i); });
  const n = body.querySelector(".toc-prog-n"), bar = body.querySelector(".toc-prog .progress i");
  if (n) n.textContent = `${seen.size} of ${rows.length} scanned`;
  if (bar) bar.style.width = `${Math.round((seen.size / rows.length) * 100)}%`;
  clearTimeout(TOC.endT);
  if (seen.has(rows.length - 1)) TOC.endT = setTimeout(() => {      // at the end, and still there a moment later
    if (S.overlay === "toc" && S.tocJ === j && $("#topic")?.classList.contains("open") && !tocDone[key]) { setScanned(j, true, true); }
  }, 1200);
}
(function tocInit() {
  const body = document.getElementById("topic-body");
  body?.addEventListener("scroll", () => { TOC.raf ||= requestAnimationFrame(() => { TOC.raf = 0; tocScrolled(); }); }, { passive: true });
})();
