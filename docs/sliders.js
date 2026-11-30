/* Readout: sliders, and what a change would do.
   Each slider shows its value and, while you drag, what the new value would do to your lists. That is
   worked out by building the lists again with the new value, from the cards on this phone now, the
   same way the feed builds them. Nothing is saved until you let go, and Undo puts it back.
   Loaded after tune.js; Tune, the Rate sheet, Reno & Tahoe and Coming up use it. */

const SL = { memoT: null, memo: new Map(), last: null, focus: null };     // last: the change just made, to show and undo

// lists as they would be with some settings changed: nothing saved, nothing remembered (no top-stories
// card or classic of the day, which keep track of what they showed)
function withTune(patch, fn) {
  const keep = T;
  T = { ...T, ...patch, topCard: false, brief: { ...(patch.brief || T.brief), classic: false } };
  try { return fn(); } finally { T = keep; }
}
// kind: "all" (Field), "world" or "papers"; the cards in order, with the area each paper counts under
function simList(patch, kind) {
  const stamp = `${S.feed?.generated}|${S.news?.generated}|${typeof clearedCount === "function" ? clearedCount() : 0}|${S.readSet?.size || 0}`;
  if (SL.memoT !== T || SL.stamp !== stamp) { SL.memoT = T; SL.stamp = stamp; SL.memo.clear(); }     // new settings or new cards: build again
  const key = `${kind}|${JSON.stringify(patch)}`;
  if (!SL.memo.has(key)) {
    const report = { capSrc: {} };
    const out = withTune(patch, () => {
      const list = filtered({ kind, system: "all", strong: false, topic: null }, report).filter((i) => !SPECIAL.has(i.type));
      return { list, areas: list.map((i) => (i.type === "paper" ? homeArea(i) : null)), report };
    });
    if (SL.memo.size > 60) SL.memo.clear();
    SL.memo.set(key, out);
  }
  return SL.memo.get(key);
}

// cards you see on a day you read, by kind (the last 14 days; days you didn't open the app don't count)
function readPace(days = 14) {
  const out = { days: 0, k: {} };
  for (let i = 0; i < days; i++) {
    const day = stats.days[localDay(daysAgo(i))];
    let any = 0;
    for (const [k, v] of Object.entries(day?.k || {})) { out.k[k] = (out.k[k] || 0) + (v[0] || 0); any += v[0] || 0; }
    if (any) out.days++;
  }
  if (out.days) for (const k of Object.keys(out.k)) out.k[k] /= out.days;
  return out;
}
// new cards a day, by kind, over the last week
function arrivals(days = 7) {
  const cut = Date.now() - days * 864e5, out = {};
  for (const p of S.feed?.items || []) if ((Date.parse(p.added || p.epub || "") || 0) >= cut) out.paper = (out.paper || 0) + 1;
  for (const n of S.news?.items || []) if ((Date.parse(n.date || "") || 0) >= cut) { const k = kindOf(n); out[k] = (out[k] || 0) + 1; }
  for (const k of Object.keys(out)) out[k] /= days;
  return out;
}
const about = (x) => (x >= 10 ? Math.round(x) : Math.round(x * 2) / 2).toLocaleString();
const fmtTurns = (v) => (v ? `${Number(v.toFixed(1))}×` : "Off");
const fmtDays = (v) => (v === 7 ? "1 week" : v === 14 ? "2 weeks" : v === 30 ? "1 month" : plural(v, "day"));
const fmtHours = (v) => (v < 24 ? plural(v, "hour") : v % 24 === 0 ? plural(v / 24, "day") : `${Number((v / 24).toFixed(1))} days`);
const textOf = (x) => [x].flat(3).map((n) => (n?.nodeType ? n.textContent : n ?? "")).join("");

// o: { id, label, sub, value, min, max, step, ladder (the values to step through, for uneven scales), ticks (labels
//      under the track), color, fmt(v), impact(v, moved) → [data line, statement] (text or nodes; either may be
//      null), commit(v) }. While you drag, impact runs about ten times a second with the value under your finger.
function slider(o) {
  const lad = o.ladder || null, step = o.step || 1;
  const toPos = (v) => (lad ? lad.reduce((bi, x, i) => (Math.abs(x - v) < Math.abs(lad[bi] - v) ? i : bi), 0) : v);
  const toVal = (p) => (lad ? lad[Math.round(p)] : Math.round(Math.round(p / step) * step * 1000) / 1000);
  const fmt = o.fmt || ((v) => String(v));
  const inp = el("input", { type: "range", class: "sl-in", min: lad ? 0 : o.min, max: lad ? lad.length - 1 : o.max, step: lad ? 1 : step,
    value: String(toPos(o.value)), "aria-label": o.label, "aria-valuetext": fmt(o.value) });
  const out = el("output", { class: "sl-val" });
  const data = el("p", { class: "sl-data" }), say = el("div", { class: "sl-say", "aria-live": "polite" });
  const box = el("div", { class: "sl", ...(o.id ? { id: `sl-${o.id}` } : {}), ...(o.color ? { style: `--sl-c:${o.color}` } : {}) },
    el("div", { class: "sl-head" }, el("span", { class: "sl-label" }, o.label), out),
    o.sub ? el("p", { class: "fine sl-sub" }, o.sub) : null,
    inp,
    o.ticks ? el("div", { class: "sl-ticks", "aria-hidden": "true" }, o.ticks.map((t) => el("span", {}, t))) : null,
    data, say);
  let cur = o.value, timer = 0, kb = false;
  const lines = ([a, b] = []) => {
    data.replaceChildren(...[a].flat(3).filter((x) => x != null && x !== ""));
    data.hidden = !data.childNodes.length;
    const done = !b && SL.last && o.id && SL.last.id === o.id && cur === o.value ? SL.last : null;   // the change you just made
    say.replaceChildren(...(b ? [b].flat(3) : done ? [done.say, " ", el("button", { class: "inline-link", onclick: () => { SL.last = null; done.undo(); } }, "Undo")] : []));
    say.hidden = !say.childNodes.length;
  };
  const paint = () => {
    const span = Number(inp.max) - Number(inp.min) || 1;
    inp.style.setProperty("--p", `${((Number(inp.value) - Number(inp.min)) / span) * 100}%`);
    out.textContent = fmt(cur);
    inp.setAttribute("aria-valuetext", fmt(cur));
    box.classList.toggle("sl-moved", cur !== o.value);
  };
  const work = () => { timer = 0; try { lines(o.impact ? o.impact(cur, cur !== o.value) : []); } catch (e) { console.warn(e); lines([]); } };
  inp.addEventListener("keydown", () => { kb = true; });
  inp.addEventListener("pointerdown", () => { kb = false; });
  inp.addEventListener("input", () => { cur = toVal(Number(inp.value)); paint(); if (!timer) timer = setTimeout(work, 90); });
  inp.addEventListener("change", () => {
    cur = toVal(Number(inp.value));
    clearTimeout(timer); timer = 0;
    if (cur === o.value) { paint(); work(); return; }
    let s = "";
    try { s = textOf(o.impact ? o.impact(cur, true)[1] : "").replace(/\bwould\b/g, "will").replace(/\(now /g, "(was "); } catch { s = ""; }
    const before = o.value;
    SL.last = o.id ? { id: o.id, say: s || `Now ${fmt(cur)}.`, undo: () => o.commit(before) } : null;
    if (kb && o.id) SL.focus = o.id;                 // arrow keys: stay on the slider after the page redraws
    o.commit(cur);
  });
  paint(); whenShown(box, work);          // the figures are worked out once the slider is on screen (a folded section waits until it opens)
  if (SL.focus && SL.focus === o.id) requestAnimationFrame(() => { if (inp.isConnected) { SL.focus = null; inp.focus({ preventScroll: true }); } });
  box.setValue = (v) => { cur = v; inp.value = String(toPos(v)); paint(); work(); };
  return box;
}

// work that only matters once something is on screen: now if it is, or when its folded section opens
function whenShown(node, fn) {
  node._shown = fn;
  node.classList.add("when-shown");
  requestAnimationFrame(() => runShown(node));
}
function runShown(node) {
  if (!node._shown || !node.isConnected || node.closest("details:not([open])")) return;
  const f = node._shown;
  node._shown = null;
  try { f(); } catch (e) { console.warn(e); }
}
const runShownIn = (root) => root.querySelectorAll(".when-shown").forEach(runShown);

// ── what a change would do ──────────────────────────────────────────────────────────────────────────

// share of a group's turns, with one kind's weight changed
function turnShare(k, v) {
  const g = kindGroup(k), ks = presentKinds().filter((x) => kindGroup(x) === g);
  const W = ks.reduce((a, x) => a + (x === k ? v : T.mix[x] ?? 1), 0);
  return W ? v / W : 0;
}
// a kind's turns in Field or World: its share, how many of the next 24 cards, and on a usual day
// draft(list): the section's own preview (the strip and the other kinds' shares) follows along
function mixImpact(k, draft) {
  const g = kindGroup(k), view = g === "field" ? "all" : "world", N = 24, name = kindLabel(k), G = GROUP_NAME[g];
  const lower = k === "paper" ? "papers" : `${name} cards`;
  return (v, moved) => {
    const base = simList({}, view).list, now = moved ? simList({ mix: { ...T.mix, [k]: v } }, view).list : base;
    if (draft) draft(now, k, v);
    const cnt = (l) => l.slice(0, N).filter((i) => itemKind(i) === k).length;
    const c = cnt(now), c0 = cnt(base), total = now.filter((i) => itemKind(i) === k).length;
    const dataLine = v ? `${Math.round(turnShare(k, v) * 100)}% of ${G}’s turns · ${c} of the next ${N} cards` : `Off: not in ${G}`;
    if (!moved) return [dataLine, null];
    const pace = readPace(), P = presentKinds().filter((x) => kindGroup(x) === g).reduce((a, x) => a + (pace.k[x] || 0), 0);
    const arr = arrivals()[k] || 0;
    if (!v) return [dataLine, `${name} would leave ${G} (now ${c0} of the next ${N} cards). Its chip still has every one.`];
    const seen = (P * c) / N;
    const day = pace.days >= 3 && P >= 5
      ? ` On a usual day you see about ${about(P)} ${G} cards: about ${about(seen)} would be ${lower} (now ${about((P * c0) / N)})${arr ? `, of about ${about(arr)} new a day` : ""}.`
        + (arr && seen > arr * 1.15 ? " That’s more than arrive, so older ones you haven’t seen fill in." : "") : "";
    const short = total < N && c >= total ? ` That’s all ${total} there are right now.` : "";
    return [dataLine, `${c} of the next ${N} ${G} cards would be ${lower} (now ${c0}).${short}${day}`];
  };
}
// an area's weight: how many of your next 25 papers count under it, and how many it holds
function areaImpact(a) {
  const N = 25, label = (areaList().find(([x]) => x === a)?.[1]?.label) || a;
  return (v, moved) => {
    const base = simList({}, "papers"), now = moved ? simList({ areas: { ...T.areas, [a]: v } }, "papers") : base;
    const cnt = (s) => s.areas.slice(0, N).filter((x) => x === a).length;
    const inFeed = (S.feed?.items || []).filter((p) => areasOf(p).includes(a)).length;
    const imp = Object.values(S.important?.papers || {}).filter((p) => areasOf(p).includes(a)).length;
    const c = cnt(now), c0 = cnt(base);
    const dataLine = v ? `${c} of your next ${N} papers · ${inFeed.toLocaleString()} in the feed` : `Off · ${inFeed.toLocaleString()} in the feed`;
    if (!moved) return [dataLine, null];
    if (!v) return [dataLine, `Off hides ${plural(inFeed, "paper")} in your feed${imp ? ` and ${imp} in Most important` : ""}, from Field, Papers and Today too (now ${c0} of your next ${N}).`];
    return [dataLine, `${label}: ${c} of your next ${N} papers (now ${c0}). Today’s picks and Field take turns the same way.`];
  };
}
// paper ranking: what changes in your top 10
function topStats(l) {
  const now = Date.now(), ages = l.map((p) => (now - (Date.parse(p.added || p.epub || "") || now)) / 864e5).sort((a, b) => a - b);
  const ns = l.map((p) => sampleN(p.sample)).filter(Boolean).sort((a, b) => a - b);
  return { ids: new Set(l.map((p) => p.pmid)), strong: l.filter((p) => (p.design?.strength || 0) >= 3).length,
    age: ages.length ? ages[Math.floor(ages.length / 2)] : 0, n: ns.length ? ns[Math.floor(ns.length / 2)] : 0,
    concl: l.filter((p) => p.conclusion?.kind === "structured").length, mine: l.filter((p) => T.fav.length && (p.systems || []).some((y) => T.fav.includes(y))).length,
    imp: l.filter((p) => typeof impactOf === "function" && impactOf(p) >= 0.67).length,
    route: l.filter((p) => typeof onRoute === "function" && onRoute(p)).length };
}
function rankImpact(key, preview) {
  return (v, moved) => {
    const patch = moved ? { order: "ranked", rank: { ...T.rank, [key]: v } } : { order: "ranked" };
    const top = simList(patch, "papers").list.slice(0, 10), base = simList({ order: "ranked" }, "papers").list.slice(0, 10);
    if (preview) preview(top, patch);
    const s = topStats(top), b = topStats(base);
    const what = {
      fresh: [`median ${about(s.age)} days old`, `median ${about(b.age)}`],
      evidence: [`${s.strong} trials, meta-analyses or guidelines`, `${b.strong}`],
      size: [s.n ? `median ${s.n.toLocaleString()} patients` : "few with a stated size", b.n ? `${b.n.toLocaleString()}` : "none stated"],
      concl: [`${s.concl} with a labeled conclusion`, `${b.concl}`],
      systems: [T.fav.length ? `${s.mine} in your organ systems` : "pick your systems below", `${b.mine}`],
      impact: [`${s.imp} highly cited or from journals in the top third`, `${b.imp}`],
      route: [typeof route === "object" && route ? `${s.route} on your route` : "no route yet", `${b.route}`],
    }[key];
    const dataLine = `Top 10: ${what[0]}`;
    if (!moved) return [dataLine, null];
    const changed = top.filter((p) => !b.ids.has(p.pmid)).length;
    const decay = key === "fresh" ? ` A week-old paper keeps ${Math.round(Math.pow(0.5, 7 / v) * 100)}% of its score (now ${Math.round(Math.pow(0.5, 7 / T.rank.fresh) * 100)}%).` : "";
    return [dataLine, `${changed ? `${changed} of your top 10 papers would change` : "Your top 10 would stay the same"}; ${what[0]} (now ${what[1]}).${decay}`];
  };
}
// the outlet limit in Field and World: what it holds back, and from whom
function capTally(patch) {
  const held = {}, shown = { n: 0 };
  for (const view of ["all", "world"]) {
    const s = simList(patch, view);
    for (const [k, n] of Object.entries(s.report.capSrc || {})) held[k] = (held[k] || 0) + n;
    shown.n += s.list.filter((i) => i.type === "news").length;
  }
  const n = Object.values(held).reduce((a, x) => a + x, 0);
  return { n, shown: shown.n, top: Object.entries(held).sort((a, b) => b[1] - a[1]).slice(0, 3) };
}
function capImpact(v, moved) {
  const t = capTally(moved ? { cap: v } : {}), b = moved ? capTally({}) : t;
  const dataLine = t.n ? `Holds back ${t.n.toLocaleString()} of ${(t.n + t.shown).toLocaleString()} stories in Field and World` : `Holds back none of ${t.shown.toLocaleString()} stories`;
  if (!moved) return [dataLine, null];
  const who = t.top.length ? `, most from ${orList(t.top.map(([s, n]) => `${srcName(s)} (${n})`)).replace(/ or ([^,]*)$/, " and $1")}` : "";
  return [dataLine, v
    ? `${plural(v, "story", "stories")} a day from one outlet would hold back ${t.n.toLocaleString()} (now ${b.n.toLocaleString()})${who}. They stay under their kind’s chip.`
    : `No limit: every story goes into Field and World (now ${b.n.toLocaleString()} are held back).`];
}
function dealsImpact(v, moved) {
  const n = (p) => simList(p, "world").list.filter((i) => i.kind === "deals").length;
  const c = n(moved ? { dealsDay: v } : {}), c0 = n({});
  const all = new Set((S.news?.items || []).filter((i) => kindOf(i) === "deals").map((i) => i.story || i.id)).size;
  const dataLine = `${c} deal ${c === 1 ? "card" : "cards"} in World now, of ${all} deals`;
  return [dataLine, moved ? (v ? `${c} deal cards across World (now ${c0}); the Deals chip keeps all ${all}.` : `None in World (now ${c0}); the Deals chip keeps all ${all}.`) : null];
}
function topPerImpact(v, moved) {
  const count = (per) => ["field", "world"].map((g) => { const l = topStoryLists(g); const p = per || (l.length > 2 ? 2 : 3); return l.reduce((a, [, x]) => a + Math.min(p, x.length), 0); });
  const [f, w] = count(v), [f0, w0] = count(T.topPer);
  return [`Field’s card: ${plural(f, "story", "stories")} · World’s: ${w}`, moved ? `Field’s card would hold ${f} (now ${f0}) and World’s ${w} (now ${w0}).` : null];
}
function topAgainImpact(v, moved) {
  const all = topStoryLists(null).flatMap(([, l]) => l), now = Date.now();
  const wait = (h) => all.filter((st) => (topSeen[storyKey(st)]?.t || 0) > now - h * 36e5).length;
  const c = wait(v), c0 = wait(T.topAgain);
  return [`${c} of today’s ${plural(all.length, "top story", "top stories")} you saw in the last ${fmtHours(v)}`,
    moved ? `A story you saw leads again after ${fmtHours(v)}: ${c} of today’s would wait behind ones you haven’t seen (now ${c0}).` : null];
}
// Today's parts: what's there to fill them
function todayPool() {
  const since = localDay(daysAgo(7));
  return (S.feed?.items || []).filter((p) => (p.added || "") >= since && (p.conclusion?.kind || "none") !== "none" && homeArea(p) && !hiddenByTaste(p)).length;
}
const todayImpact = {
  papers: (v, moved) => { const n = todayPool();
    return [`${Math.min(v, n)} a day, from ${plural(n, "new paper")} this week in your areas`, moved ? `Today would hold ${Math.min(v, n)} papers${n < v ? ` (only ${n} are new this week)` : ""}; Field and Papers still have every one.` : null]; },
  stories: (v, moved) => { const n = topStoryLists(null).reduce((a, [, l]) => a + l.length, 0);
    return [`${Math.min(v, n)} of ${plural(n, "story", "stories")} several outlets covered`, moved ? (v ? `Today would hold ${Math.min(v, n)} of them.` : "No stories in Today; Field and World still have them.") : null]; },
  review: (v, moved) => { const q = typeof reviewCount === "function" ? reviewCount() : 0;
    return [`${plural(q, "paper")} in the review queue`, moved ? (v ? `At ${v} a day, the queue is about ${plural(Math.ceil(q / v), "day")} of reviews.` : "Off: reviews wait until you turn them back on.") : null]; },
  hzDays: (v, moved) => { const n = typeof hzEvents === "function" ? hzEvents(v).length : 0, n0 = typeof hzEvents === "function" ? hzEvents(T.brief.hzDays).length : 0;
    return [`${plural(n, "event")} in the next ${fmtDays(v)}`, moved ? `The card would cover ${plural(n, "event")} (now ${n0}).` : null]; },
  watchRows: (v, moved) => { const wcut = localDay(daysAgo(7)), n = (S.watch?.events || []).filter((e) => (e.seen || e.date || "") >= wcut).length;
    return [`${Math.min(v, n)} of ${plural(n, "change")} this week`, moved ? `The Watch card would list ${Math.min(v, n)} (the rest are in Explore → Watch).` : null]; },
  local: (v, moved) => { const cut = Date.now() - 7 * 864e5, n = (S.news?.items || []).filter((i) => kindOf(i) === "local" && (Date.parse(i.date || "") || 0) >= cut).length;
    return [`${plural(n, "Reno & Tahoe story", "Reno & Tahoe stories")} this week`, moved ? (v ? `The card would show up to ${v} new ones.` : "Off: no Reno & Tahoe card in Today.") : null]; },
};
const TODAY_LADDER = { hzDays: [1, 2, 3, 4, 5, 6, 7, 10, 14, 21, 30] };
// one of Today's counts as a slider: key in T.brief, with its range
function todaySlider(key, label, min, max, sub) {
  const fmtv = key === "hzDays" ? fmtDays : (v) => (v ? String(v) : "Off");
  return slider({ id: `brief-${key}`, label, sub, value: T.brief[key] ?? min, min, max, ladder: TODAY_LADDER[key], fmt: fmtv,
    impact: todayImpact[key], commit: (v) => { setTune({ brief: { ...T.brief, [key]: v } }); rerender(); } });
}

// the weekly goal: what arrives, what's worth it, and what you've been reading
function goalImpact(v, moved) {
  const g = goalState(), cut = Date.now() - 7 * 864e5;
  const week = (S.feed?.items || []).filter((p) => (Date.parse(p.added || p.epub || "") || 0) >= cut && homeArea(p) && (p.conclusion?.kind || "none") !== "none");
  const good = week.filter((p) => impactOf(p) >= 0.67 || (p.design?.strength || 0) >= 3).length;
  const dataLine = `This week ${g.week} so far · your last 4 weeks: ${about(g.avg)} a week`;
  if (!moved) return [dataLine, null];
  if (!v) return [dataLine, "No goal: the Papers list won’t show a progress bar."];
  const perDay = v / 7;
  return [dataLine, `${v} a week is about ${about(perDay)} a day. ${plural(week.length, "new paper")} arrived in your areas in the last 7 days; ${good} of them are strong designs or from journals in the top third for citations.${g.avg && v > g.avg * 1.5 ? ` That’s well above your usual ${about(g.avg)}.` : ""}`];
}
function citedImpact(v, moved) {
  const pool = typeof citedPool === "function" ? citedPool() : [];
  const n = (S.feed?.items || []).length, shown = v ? Math.min(pool.length, Math.floor(n / v)) : 0;
  const top = pool[0];
  const dataLine = `${plural(pool.length, "highly cited paper")} you haven’t opened`;
  if (!moved) return [dataLine, null];
  return [dataLine, v ? `About ${shown} of them would come in among ${plural(n, "new paper")}${top ? `, starting with “${top.title.slice(0, 70)}${top.title.length > 70 ? "…" : ""}” (${topPct(top.impact.pct)})` : ""}.` : "None: Papers keeps to new papers. Most important still has them."];
}

// the reading plan: what's there this week to light it
function planImpact(kind) {
  return (v, moved) => {
    const p = planState(), cut = localDay(mondayOf());
    const week = (S.feed?.items || []).filter((x) => (x.added || "") >= cut && homeArea(x) && planKind(x) === kind);
    const pick = planPicks()[kind === "r" ? "review" : "study"];
    const got = kind === "r" ? p.r : p.s;
    const dataLine = `${got} read this week · ${plural(week.length, kind === "r" ? "review or guideline" : "primary study", kind === "r" ? "reviews or guidelines" : "primary studies")} new since Monday`;
    if (!moved) return [dataLine, null];
    if (!v) return [dataLine, "Off: no light for these, and Papers won’t put one first."];
    const mins = kind === "r" ? [30, 45] : [20, 30];
    return [dataLine, `${v} a week is about ${v * mins[0]}–${v * mins[1]} minutes.${pick ? ` Papers puts the best one you haven’t read first: “${pick.title.slice(0, 80)}${pick.title.length > 80 ? "…" : ""}”.` : ""}`];
  };
}
function flagsImpact(v, moved) {
  const p = planState(), n = p.toc.reduce((a, t) => a + t.n, 0);
  const dataLine = `${p.flags} flagged this month · ${plural(n, "paper")} in your tables of contents`;
  return [dataLine, moved ? (v ? `${v} of ${n} is about 1 in ${Math.max(1, Math.round(n / v))}.` : "Off: no Flagged light.") : null];
}
function worldImpact(which) {
  return (v, moved) => {
    const w = worldQuota(), kinds = presentKinds().filter((k) => kindGroup(k) === "world" && k !== "deals" && (T.mix[k] ?? 1) > 0);
    const mine = kinds.filter((k) => (which === "n") === WORLD_FOCUS.includes(k));
    const got = w ? w.rows.filter((r) => mine.includes(r.k)).reduce((a, r) => a + r.got, 0) : 0;
    const per = T.worldQuota.per === "week" ? "this week" : "today";
    const dataLine = `${orList(mine.map(kindLabel)).replace(/ or ([^,]*)$/, " and $1")} · ${got} read ${per}`;
    const other = which === "n" ? T.worldQuota.rest * (kinds.length - mine.length) : T.worldQuota.n * (kinds.length - mine.length);
    return [dataLine, moved ? (v ? `${v * mine.length + other} stories a ${T.worldQuota.per} in all: ${v} each here, ${which === "n" ? T.worldQuota.rest : T.worldQuota.n} each from the rest.` : `Off: no lights for ${which === "n" ? "national and markets" : "the rest"}.`) : null];
  };
}
