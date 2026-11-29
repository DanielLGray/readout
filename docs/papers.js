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
    return { id: g.id, name: g.name, items, sys: Object.keys(c).sort((a, b) => c[b] - c[a])[0] || "" };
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
    basics = groups.filter((g) => g.sys && g.sys === sys && g.id !== "start").flatMap((g) => g.items);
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
  return { type: "papers-head", key: "papers:head", sig: [g.goal, g.week, g.today, route?.id, r?.done, r?.next, T.order, T.cited].join("|") };
}
function papersHeadEl() {
  const g = goalState(), r = routeState();
  const next = r?.next ? paperById(r.next) : null;
  return el("article", { class: "card brief-card papers-head", "data-key": "papers:head" },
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
