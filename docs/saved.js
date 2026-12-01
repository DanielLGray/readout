/* Saved (the tab): search, filters, and tags of your own.
   - Search: every word has to appear somewhere in the item: title, conclusion or summary, authors, journal or
     outlet, your teaching point, your tags, or its topics. Accents and a leading # don't matter.
   - Filters: what it's about (organ system, topic, a story's section), where it's from (journal or outlet),
     your tags, and when you saved it. Each choice shows how many items it leaves, given the other filters.
     Sorted by the date you saved them (newest or oldest first) or the date published; by date saved, the
     list is grouped by month.
   - Your tags: your own groupings ("teaching file", "TAVR talk"), kept with the saved item, so backups carry
     them, Search finds them and the RIS export hands them to Zotero as its tags.
   Topics come with each item. Papers saved from a list that doesn't carry them (Explore's), or before Readout
   kept them, get theirs from the other lists on this phone, kept with the saved copy once found. */

const SV_PAGE = 60;
const SV = { q: "", topic: "", source: "", tag: "", when: "", shown: SV_PAGE };
const SV_SORT = { saved: "Newest saved", old: "Oldest saved", pub: "Newest published" };
let svSort = SV_SORT[store.get("savedSort", "saved")] ? store.get("savedSort", "saved") : "saved";
const SV_SHOW = { paper: "Papers", news: "News", ft: "To read in full", practice: "Changed my practice" };

// ── your tags ──────────────────────────────────────────────────────────────
const TAG_LEN = 40, TAGS_MAX = 12;
const cleanTag = (s) => String(s ?? "").replace(/\s+/g, " ").trim().replace(/^#+\s*/, "").slice(0, TAG_LEN).trim();
function cleanTags(list) {
  const out = [], seen = new Set();
  for (const t of Array.isArray(list) ? list : []) {
    const v = cleanTag(t), k = fold(v);
    if (v && !seen.has(k) && out.length < TAGS_MAX) { seen.add(k); out.push(v); }
  }
  return out;
}
const tagsOf = (it) => { const t = S.saved[saveKey(it)]?.tags; return Array.isArray(t) ? t : []; };
// every tag in use, with how many saved items carry it, most used first
function allTags() {
  const m = new Map();
  for (const it of Object.values(S.saved)) for (const t of Array.isArray(it.tags) ? it.tags : []) {
    const k = fold(t);
    if (!m.has(k)) m.set(k, { name: t, n: 0 });
    m.get(k).n++;
  }
  return [...m.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
}
function setTags(it, list) {
  const k = saveKey(it);
  if (!S.saved[k]) return false;
  const used = new Map(allTags().map((t) => [fold(t.name), t.name]));      // one spelling per tag: the one already in use
  const v = cleanTags(list).map((t) => used.get(fold(t)) || t);
  const before = S.saved[k].tags;
  if (v.length) S.saved[k].tags = v; else delete S.saved[k].tags;
  S.notesV = (S.notesV || 0) + 1;                       // the main search reads tags too
  if (!store.set("saved", S.saved)) {
    if (before) S.saved[k].tags = before; else delete S.saved[k].tags;
    toast("Couldn’t save the tag: this phone’s storage is full.");
    return false;
  }
  return true;
}
// rename a tag on every item (to one already in use: they merge), or remove it ("")
function renameTag(from, to) {
  const f = fold(from), want = cleanTag(to);
  const other = allTags().find((t) => fold(t.name) === fold(want) && fold(t.name) !== f);     // merging: keep that tag's spelling
  const name = other ? other.name : want;
  const undo = [];
  for (const [k, it] of Object.entries(S.saved)) {
    if (!Array.isArray(it.tags) || !it.tags.some((t) => fold(t) === f)) continue;
    undo.push([k, it.tags]);
    const next = cleanTags(it.tags.map((t) => (fold(t) === f ? name : t)).filter(Boolean));
    if (next.length) it.tags = next; else delete it.tags;
  }
  if (!undo.length) return 0;
  S.notesV = (S.notesV || 0) + 1;
  if (fold(SV.tag) === f) SV.tag = name;
  store.set("saved", S.saved);
  if (!name) {
    toastAction(`Removed “${from}” from ${plural(undo.length, "item")}`, "Undo", () => {
      for (const [k, tags] of undo) if (S.saved[k]) S.saved[k].tags = tags;
      S.notesV++;
      store.set("saved", S.saved);
      if (S.tab === "saved") drawSaved();
    });
  } else toast(`Renamed on ${plural(undo.length, "item")}`);
  return undo.length;
}

// ── what an item is about, where it's from, when you saved it ─────────────
let svTopicMemo = { key: null, map: null }, svFilledKey = null;
function svPaperTopics() {                // PMID → organ systems and topics, from every paper list here
  const key = [S.feed?.generated, S.important?.generated, S.explore?.generated, S.library?.generated].join("|");
  if (svTopicMemo.key === key) return svTopicMemo.map;
  const m = new Map();
  const add = (pmid, sys, tps) => {
    if (!pmid) return;
    const x = m.get(String(pmid)) || { systems: [], topics: [] };
    for (const s of sys || []) if (s && !x.systems.includes(s)) x.systems.push(s);
    for (const t of tps || []) if (t && !x.topics.includes(t)) x.topics.push(t);
    m.set(String(pmid), x);
  };
  (S.feed?.items || []).forEach((p) => add(p.pmid, p.systems, p.topics));
  Object.values(S.important?.papers || {}).forEach((p) => add(p.pmid, p.systems));
  Object.values(S.library?.papers || {}).forEach((p) => add(p.pmid, p.systems));
  for (const tp of S.explore?.topics || []) for (const w of Object.values(tp.windows || {})) {
    for (const r of [...(w.top || []), ...(w.guidelines || [])]) add(typeof r === "string" ? r : r?.pmid, [tp.system], [tp.id]);
  }
  svTopicMemo = { key, map: m };
  return m;
}
function svBackfill() {
  const m = svPaperTopics();
  if (svFilledKey === svTopicMemo.key + "|" + Object.keys(S.saved).length) return;
  svFilledKey = svTopicMemo.key + "|" + Object.keys(S.saved).length;
  let changed = false;
  for (const it of Object.values(S.saved)) {
    if (!it?.pmid || it.systems?.length || it.topics?.length) continue;
    const x = m.get(String(it.pmid));
    if (!x || (!x.systems.length && !x.topics.length)) continue;
    it.systems = x.systems.slice(0, 6);
    if (x.topics.length) it.topics = x.topics.slice(0, 6);
    changed = true;
  }
  if (changed) store.set("saved", S.saved);
}
const svPretty = (k) => String(k || "").replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
const svSysName = (k) => S.feed?.systems?.[k] || S.important?.systems?.[k] || S.library?.systems?.[k] || svPretty(k);
function svTopics(it) {                   // labels, organ systems first
  const out = [];
  const push = (l) => { if (l && !out.some((x) => fold(x) === fold(l))) out.push(l); };
  for (const s of Array.isArray(it.systems) ? it.systems : []) push(svSysName(s));
  for (const t of Array.isArray(it.topics) ? it.topics : []) { const n = topicName(t); push(n === t ? svPretty(t) : n); }
  if (!it.pmid) {
    if (it.kind) push(S.news?.kinds?.[it.kind] || KIND_SHORT[it.kind] || svPretty(it.kind));
    for (const c of Array.isArray(it.categories) ? it.categories : []) push(S.news?.categories?.[c] || CAT_SHORT[c] || svPretty(c));
  }
  return out;
}
const svSource = (it) => (it.pmid ? String(it.journal || "").trim() : srcName(it.source)) || "Unknown";
const svDay = (it) => (Number(it.savedAt) > 0 ? localDay(new Date(Number(it.savedAt))) : "");
const svPub = (it) => String(it.epub || it.ppub || it.added || it.date || "").slice(0, 10);
function svWhenLabel(w) {
  if (w === "7") return "Last 7 days";
  if (w === "30") return "Last 30 days";
  if (w.startsWith("m:")) return fmtLong(w.slice(2));
  if (w.startsWith("d:")) return fmtDate(w.slice(2));
  return "";
}
function svWhenOk(day, w) {
  if (!w) return true;
  if (!day) return false;
  if (w === "7" || w === "30") return day >= localDay(daysAgo(Number(w) - 1));
  if (w.startsWith("m:")) return day.startsWith(w.slice(2));
  if (w.startsWith("d:")) return day === w.slice(2);
  return true;
}
const svWords = (q) => fold(q).split(/\s+/).map((w) => w.replace(/^#+/, "")).filter((w) => w.length > 1 || /\d/.test(w));
function svRow(it) {
  const topics = svTopics(it), tags = Array.isArray(it.tags) ? it.tags : [];
  const hay = fold([it.title, it.conclusion?.text, it.summary, it.authors, (it.cite?.au || []).join(" "), [].concat(it.by || []).join(" "),
    it.journal, it.journal_full, it.source, srcName(it.source), it.note, tags.join(" "), topics.join(" "),
    it.pmid ? `pmid ${it.pmid}` : "", it.doi].filter(Boolean).join(" "));
  return { it, topics, tags, src: svSource(it), day: svDay(it), hay };
}
function svFilters() {
  const show = S.savedFilter && SV_SHOW[S.savedFilter] ? S.savedFilter : "";
  return { show, topic: SV.topic, source: SV.source, tag: SV.tag, when: SV.when, words: svWords(SV.q) };
}
function svMatch(r, f, skip = "") {
  const it = r.it;
  if (skip !== "show" && f.show) {
    if (f.show === "paper" ? !it.pmid : f.show === "news" ? !!it.pmid : f.show === "ft" ? !it.toread : !it.practice) return false;
  }
  if (skip !== "topic" && f.topic && !r.topics.some((t) => fold(t) === fold(f.topic))) return false;
  if (skip !== "source" && f.source && r.src !== f.source) return false;
  if (skip !== "tag" && f.tag && !r.tags.some((t) => fold(t) === fold(f.tag))) return false;
  if (skip !== "when" && !svWhenOk(r.day, f.when)) return false;
  if (skip !== "q" && f.words.length && !f.words.every((w) => r.hay.includes(w))) return false;
  return true;
}
function svSorter(f) {
  const at = (r) => Number(r.it.savedAt) || 0;
  if (f.show === "ft" && svSort === "saved") return (a, b) => (a.it.toread < b.it.toread ? 1 : a.it.toread > b.it.toread ? -1 : at(b) - at(a));
  if (svSort === "old") return (a, b) => at(a) - at(b);
  if (svSort === "pub") return (a, b) => (svPub(a.it) < svPub(b.it) ? 1 : svPub(a.it) > svPub(b.it) ? -1 : at(b) - at(a));
  return (a, b) => at(b) - at(a);
}
const svActive = (f) => !!(f.show || f.topic || f.source || f.tag || f.when || f.words.length);

// ── the tab ────────────────────────────────────────────────────────────────
function renderSaved() {
  const view = $("#view-saved");
  if (!Object.keys(S.saved).length) {
    view.replaceChildren(el("section", { class: "empty", style: "height:100%" },
      el("h2", { text: "Nothing saved yet" }),
      el("p", { text: "Tap Save on any card to keep it here. Saved papers stay on this phone even after they leave the feed." })));
    return;
  }
  svBackfill();
  if (!view.querySelector(".sv-search")) view.replaceChildren(svSearchEl(), el("div", { class: "sv-body" }));
  drawSaved();
}
// open Saved showing one group (Papers, To read in full, Changed my practice), with no other filter
function showSaved(show = "") {
  Object.assign(SV, { q: "", topic: "", source: "", tag: "", when: "", shown: SV_PAGE });
  S.savedFilter = show;
  if (S.tab === "saved") drawSaved(true); else switchTab("saved");
  const v = $("#view-saved"); if (v) v.scrollTop = 0;
}
function svSet(kind, v) {
  SV[kind] = fold(SV[kind]) === fold(v) ? "" : v;
  SV.shown = SV_PAGE;
  drawSaved(true);
}
function svSearchEl() {
  const input = el("input", { type: "search", class: "text-in sv-q", placeholder: "Search saved: words, author, journal, #tag", "aria-label": "Search saved",
    autocapitalize: "off", autocomplete: "off", spellcheck: "false", enterkeyhint: "search", value: SV.q });
  let t;
  input.addEventListener("input", () => { clearTimeout(t); t = setTimeout(() => { SV.q = input.value; SV.shown = SV_PAGE; drawSaved(true); }, 150); });
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); input.blur(); } });
  return el("div", { class: "sv-search", role: "search" }, input);
}
const CARET = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>';
function drawSaved(toTop = false) {
  const view = $("#view-saved"), body = view.querySelector(".sv-body");
  if (!body || !Object.keys(S.saved).length) { renderSaved(); return; }
  const q = view.querySelector(".sv-q");
  if (q && q.value !== SV.q && document.activeElement !== q) q.value = SV.q;
  const rows = Object.values(S.saved).filter((it) => it && typeof it === "object").map(svRow);
  if (S.savedFilter && !SV_SHOW[S.savedFilter]) S.savedFilter = "";
  const f = svFilters();
  const shown = rows.filter((r) => svMatch(r, f)).sort(svSorter(f));
  const active = svActive(f);

  // what to show: everything, papers, news, flagged to read in full, changed my practice (counts given the other filters)
  const others = rows.filter((r) => svMatch(r, f, "show"));
  const nOf = (k) => others.filter((r) => svMatch(r, { ...f, show: k, topic: "", source: "", tag: "", when: "", words: [] })).length;
  const n = { paper: nOf("paper"), news: nOf("news"), ft: nOf("ft"), practice: nOf("practice") };
  const showChip = (k, label, count) => el("button", { class: "chip", "aria-pressed": String(f.show === k),
    onclick: () => { S.savedFilter = f.show === k ? "" : k; SV.shown = SV_PAGE; drawSaved(true); } }, `${label} ${count.toLocaleString()}`);
  const showRow = el("div", { class: "sv-row", role: "group", "aria-label": "Show" },
    el("button", { class: "chip", "aria-pressed": String(!f.show), onclick: () => { S.savedFilter = ""; SV.shown = SV_PAGE; drawSaved(true); } }, `All ${others.length.toLocaleString()}`),
    (n.paper && n.news) || f.show === "paper" || f.show === "news" ? [showChip("paper", "Papers", n.paper), showChip("news", "News", n.news)] : null,
    n.ft || f.show === "ft" ? showChip("ft", "To read in full", n.ft) : null,
    n.practice || f.show === "practice" ? showChip("practice", "Changed my practice", n.practice) : null);

  // filters: topic, source, your tags, date saved; and the order
  const facet = (kind, label, value) => el("button", { class: "chip sv-f", "aria-pressed": String(!!value), "aria-haspopup": "dialog",
    "aria-label": value ? `${label}: ${value}. Change or clear` : `Filter by ${label.toLowerCase()}`, onclick: () => svPick(kind) },
    el("span", { class: "sv-v" }, value ? `${label}: ${value}` : label), icon(CARET));
  const facetRow = el("div", { class: "sv-row", role: "group", "aria-label": "Filter and sort" },
    facet("topic", "Topic", SV.topic), facet("source", "Source", SV.source), facet("tag", "Tag", SV.tag ? `#${SV.tag}` : ""),
    facet("when", "Date saved", SV.when ? svWhenLabel(SV.when) : ""),
    el("button", { class: "chip sv-f", "aria-haspopup": "dialog", "aria-label": `Sort: ${SV_SORT[svSort]}. Change`, onclick: () => svPick("sort") },
      el("span", { class: "sv-v" }, SV_SORT[svSort]), icon(CARET)));

  const count = el("div", { class: "sv-count", "aria-live": "polite" },
    el("span", {}, active ? `${shown.length.toLocaleString()} of ${rows.length.toLocaleString()}` : plural(rows.length, "saved item")),
    active ? el("button", { class: "sv-clear", onclick: () => showSaved("") }, "Clear filters") : null);

  const items = shown.map((r) => r.it);
  const copy = () => copyText(items.map((i, k) => `${k + 1}. ${amaCitation(i)}`).join("\n"), `Copied ${plural(items.length, "reference")} (AMA style)`);
  const part = active && items.length < rows.length;
  const tools = el("div", { class: "saved-tools" },
    el("button", { class: "act", style: "padding:0 14px", onclick: copy, disabled: !items.length }, part ? `Copy ${items.length}` : "Copy list"),
    el("button", { class: "act", style: "padding:0 14px", onclick: () => exportRis(items), disabled: !items.length,
      "aria-label": `Export ${part ? `these ${items.length}` : "all"} for Zotero or EndNote (RIS file)` }, part ? `Export ${items.length} (RIS)` : "Export (RIS)"),
    el("button", { class: "act", style: "padding:0 14px", onclick: openReadingLog }, "Reading log"));

  const words = f.words;
  const byMonth = (svSort === "saved" || svSort === "old") && f.show !== "ft";
  const list = el("div", { class: "saved-list" });
  let month = null;
  for (const r of shown.slice(0, SV.shown)) {
    if (byMonth && r.day.slice(0, 7) !== month) {
      month = r.day.slice(0, 7);
      const inMonth = shown.filter((x) => x.day.slice(0, 7) === month).length;
      list.append(el("h3", { class: "sv-month" }, month ? fmtLong(month) : "Date not kept", el("span", {}, ` · ${inMonth}`)));
    }
    list.append(svCardEl(r, words));
  }
  const more = shown.length > SV.shown ? el("button", { class: "act more-btn", onclick: () => { SV.shown += SV_PAGE * 2; drawSaved(); } },
    `Show ${Math.min(SV_PAGE * 2, shown.length - SV.shown)} more`) : null;
  const none = !shown.length ? el("section", { class: "sv-none" },
    el("p", {}, f.words.length ? `Nothing saved matches “${SV.q.trim()}”${active && (f.show || f.topic || f.source || f.tag || f.when) ? " with these filters" : ""}.` : "Nothing saved matches these filters."),
    el("button", { class: "act", onclick: () => showSaved("") }, "Clear filters")) : null;

  const keep = view.scrollTop;
  body.replaceChildren(...[showRow, facetRow, count, tools, typeof citeSavedEl === "function" && !active ? citeSavedEl() : null, none, list, more].filter(Boolean));
  view.scrollTop = toTop ? 0 : keep;
}

// one saved item: its card, then the date you saved it, its topics and your tags (each a filter), then your teaching point
function svCardEl(r, words) {
  const i = r.it;
  const e = paperEl(i);
  if (words.length) { const h = e.querySelector(".paper-title"); if (h) h.replaceChildren(...marked(i.title, words)); }
  const line = typeof citeLineEl === "function" ? citeLineEl(i) : null;
  if (line) e.append(line);
  const note = noteEl(i);
  const on = (kind, v) => String(fold(SV[kind]) === fold(v));
  const when = r.day ? `Saved ${fmtDate(r.day).replace(`, ${new Date().getFullYear()}`, "")}` : "";
  e.append(
    // the day you saved it and what it's about, each a filter
    el("div", { class: "sv-line" },
      when ? el("button", { class: "sv-meta sv-date", "aria-pressed": on("when", `d:${r.day}`), "aria-label": `${when}. Show what you saved that day`,
        onclick: () => svSet("when", `d:${r.day}`) }, when) : null,
      r.topics.slice(0, 3).map((t) => el("button", { class: "sv-meta", "aria-pressed": on("topic", t), "aria-label": `Topic: ${t}. Show only this topic`,
        onclick: () => svSet("topic", t) }, t))),
    // your marks and tags
    el("div", { class: "saved-marks" },
      i.pmid ? practiceBtnEl(i, true, () => note._edit()) : null,
      i.toread ? el("button", { class: "practice-chip", "aria-pressed": "true", "aria-label": "Flagged to read in full (tap to unflag)", onclick: () => { setFlag(i, false); renderSaved(); } }, icon(ICONS.save), "To read in full") : null,
      r.tags.map((t) => el("button", { class: "sv-chip sv-tag", "aria-pressed": on("tag", t), "aria-label": `Your tag ${t}. Show only this tag`,
        onclick: () => svSet("tag", t) }, `#${t}`)),
      el("button", { class: "sv-chip sv-tag-add", "aria-label": r.tags.length ? "Edit its tags" : "Add a tag", onclick: () => openTagSheet(r.it) }, r.tags.length ? "Edit tags" : "+ Tag")),
    note);
  return e;
}

// ── picking a filter (a sheet) ─────────────────────────────────────────────
function svPick(kind) {
  if (kind === "sort") {
    openSheet(el("h2", { id: "sheet-title" }, "Sort"),
      el("div", { class: "sv-opts" }, el("ul", { class: "rows" }, Object.entries(SV_SORT).map(([k, label]) => el("li", {}, el("button", { class: "sv-opt", "aria-pressed": String(svSort === k),
        onclick: () => { svSort = k; store.set("savedSort", k); SV.shown = SV_PAGE; closeSheet(); drawSaved(true); } }, el("span", {}, label)))))),
      el("p", { class: "fine" }, "By date saved, the list is grouped by month."));
    return;
  }
  const rows = Object.values(S.saved).filter((it) => it && typeof it === "object").map(svRow);
  const f = svFilters();
  const base = rows.filter((r) => svMatch(r, f, kind));
  const tally = (vals) => { const m = new Map(); for (const v of vals) { const k = fold(v); const x = m.get(k) || { v, n: 0 }; x.n++; m.set(k, x); } return [...m.values()]; };
  const byN = (a, b) => b.n - a.n || a.v.localeCompare(b.v);
  let title, any, groups, hint = null;
  if (kind === "topic") {
    title = "Topic"; any = "Any topic";
    const sysL = new Set(), newsL = new Set();
    for (const r of base) {
      for (const s of Array.isArray(r.it.systems) ? r.it.systems : []) sysL.add(fold(svSysName(s)));
      if (!r.it.pmid) for (const t of r.topics) if (!(r.it.systems || []).some((s) => fold(svSysName(s)) === fold(t))) newsL.add(fold(t));
    }
    const all = tally(base.flatMap((r) => r.topics)).sort(byN);
    groups = [["Organ systems", all.filter((x) => sysL.has(fold(x.v)))],
      ["Topics", all.filter((x) => !sysL.has(fold(x.v)) && !newsL.has(fold(x.v)))],
      ["News sections", all.filter((x) => !sysL.has(fold(x.v)) && newsL.has(fold(x.v)))]];
    hint = "From the paper or story itself: its organ systems and topics, and a story’s section.";
  } else if (kind === "source") {
    title = "Source"; any = "Any journal or outlet";
    const pap = tally(base.filter((r) => r.it.pmid).map((r) => r.src)).sort(byN), nws = tally(base.filter((r) => !r.it.pmid).map((r) => r.src)).sort(byN);
    groups = [["Journals", pap], ["News outlets", nws]];
  } else if (kind === "tag") {
    title = "Your tags"; any = "Any tag";
    groups = [["", tally(base.flatMap((r) => r.tags)).sort(byN).map((x) => ({ ...x, label: `#${x.v}` }))]];
    if (!allTags().length) hint = "You haven’t tagged anything yet. Tap + Tag under a saved paper or story to group it your way: a teaching file, a talk, a case, a question.";
  } else {
    title = "Date saved"; any = "Any time";
    const days = base.map((r) => r.day).filter(Boolean);
    const near = [["7", "Last 7 days"], ["30", "Last 30 days"]].map(([v, label]) => ({ v, label, n: days.filter((d) => svWhenOk(d, v)).length }));
    const months = tally(days.map((d) => `m:${d.slice(0, 7)}`)).sort((a, b) => (a.v < b.v ? 1 : -1)).map((x) => ({ ...x, label: svWhenLabel(x.v) }));
    const cur = SV.when.startsWith("d:") ? [{ v: SV.when, label: `Saved ${svWhenLabel(SV.when)}`, n: days.filter((d) => svWhenOk(d, SV.when)).length }] : [];
    groups = [["", [...cur, ...near]], ["By month", months]];
  }
  groups = groups.filter(([, opts]) => opts.length);
  const total = groups.reduce((s, [, o]) => s + o.length, 0);
  const pick = (v) => { SV[kind] = v; SV.shown = SV_PAGE; closeSheet(); drawSaved(true); };
  const optEl = (o) => el("li", { "data-k": fold(o.label || o.v) }, el("button", { class: "sv-opt", "aria-pressed": String(!!SV[kind] && fold(SV[kind]) === fold(o.v)),
    onclick: () => pick(o.v) }, el("span", {}, o.label || o.v), el("span", { class: "sv-n" }, o.n.toLocaleString())));
  const list = el("div", { class: "sv-opts" },
    el("ul", { class: "rows" }, el("li", {}, el("button", { class: "sv-opt", "aria-pressed": String(!SV[kind]), onclick: () => pick("") },
      el("span", {}, any), el("span", { class: "sv-n" }, base.length.toLocaleString())))),
    groups.map(([label, opts]) => el("section", {}, label ? el("h3", { class: "sys-head" }, label) : null, el("ul", { class: "rows" }, opts.map(optEl)))));
  const find = total > 12 ? el("input", { type: "search", class: "text-in sv-find", placeholder: { source: "Find a journal or outlet", topic: "Find a topic", tag: "Find a tag", when: "Find a month" }[kind],
    "aria-label": "Find in this list", autocapitalize: "off", autocomplete: "off", enterkeyhint: "done" }) : null;
  if (find) {
    find.addEventListener("input", () => {
      const w = fold(find.value).trim();
      list.querySelectorAll("li[data-k]").forEach((li) => { li.hidden = !!w && !li.dataset.k.includes(w); });
      list.querySelectorAll("section").forEach((s) => { s.hidden = !s.querySelector("li[data-k]:not([hidden])"); });
    });
    find.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); find.blur(); } });
  }
  openSheet(el("h2", { id: "sheet-title" }, title), hint ? el("p", { class: "fine" }, hint) : null, find, list,
    kind === "tag" && allTags().length ? el("button", { class: "act wide sv-manage", onclick: openTagManager }, "Rename or remove tags") : null);
}

// ── tagging one item ───────────────────────────────────────────────────────
function openTagSheet(it) {
  if (!S.saved[saveKey(it)]) return;
  const box = el("div", { class: "sv-tagsheet" });
  const input = el("input", { type: "text", class: "text-in", placeholder: "New tag, like teaching file", "aria-label": "New tag",
    autocapitalize: "off", autocomplete: "off", enterkeyhint: "done", maxlength: "200" });
  const add = () => {
    const parts = input.value.split(/[,;]/).map(cleanTag).filter(Boolean);
    if (!parts.length) return false;
    const mine = tagsOf(it);
    if (cleanTags([...mine, ...parts]).length >= TAGS_MAX && mine.length + parts.length > TAGS_MAX) toast(`Up to ${TAGS_MAX} tags on one item`);
    if (setTags(it, [...mine, ...parts])) input.value = "";
    return true;
  };
  const draw = () => {
    const mine = tagsOf(it), have = new Set(mine.map(fold));
    const others = allTags().filter((t) => !have.has(fold(t.name)));
    box.replaceChildren(...[
      mine.length ? el("div", { class: "sv-chips", role: "group", "aria-label": "Its tags" }, mine.map((t) => el("button", { class: "sv-chip sv-tag", "aria-label": `Remove the tag ${t}`,
        onclick: () => { setTags(it, mine.filter((x) => x !== t)); draw(); } }, `#${t}`, el("span", { class: "sv-x", "aria-hidden": "true" }, "×"))))
        : el("p", { class: "fine" }, "No tags yet."),
      el("div", { class: "sv-add" }, input, el("button", { class: "act", style: "padding:0 18px", onclick: () => { add(); draw(); input.focus(); } }, "Add")),
      others.length ? el("section", {}, el("h3", { class: "sys-head" }, "Your other tags"),
        el("div", { class: "sv-chips" }, others.map((t) => el("button", { class: "sv-chip sv-tag-add", "aria-label": `Add the tag ${t.name}`,
          onclick: () => { setTags(it, [...tagsOf(it), t.name]); draw(); } }, `+ ${t.name}`)))) : null,
      el("p", { class: "fine" }, "Topic, journal or outlet, and the day you saved it are already filters in Saved. Tags are for your own groupings: a teaching file, a talk, a case, a question. Separate several with commas.")].filter(Boolean));
  };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); if (add()) draw(); input.focus(); } });
  draw();
  openSheet(DONE_TOP, el("h2", { id: "sheet-title" }, "Tags"), el("p", { class: "sheet-meta" }, el("span", {}, it.title)), box);
  S.onSheetClose = () => { add(); if (S.tab === "saved") drawSaved(); };
  if (!tagsOf(it).length) input.focus();
}

// ── renaming and removing tags everywhere ──────────────────────────────────
function openTagManager() {
  const box = el("div", {});
  const draw = () => {
    const tags = allTags();
    box.replaceChildren(tags.length ? el("ul", { class: "rows" }, tags.map((t) => {
      const input = el("input", { type: "text", class: "text-in", value: t.name, "aria-label": `Rename the tag ${t.name}`, autocapitalize: "off", autocomplete: "off", enterkeyhint: "done", maxlength: "60" });
      const commit = () => { const v = cleanTag(input.value); if (v && v !== t.name) { renameTag(t.name, v); draw(); } else input.value = t.name; };
      input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); input.blur(); } });
      input.addEventListener("change", commit);
      return el("li", { class: "sv-edit" }, input, el("span", { class: "sv-n" }, t.n.toLocaleString()),
        el("button", { class: "act", style: "padding:0 14px", "aria-label": `Remove the tag ${t.name} from ${plural(t.n, "item")}`, onclick: () => { renameTag(t.name, ""); draw(); } }, "Remove"));
    })) : el("p", { class: "fine" }, "No tags left."));
  };
  draw();
  openSheet(DONE_TOP, el("h2", { id: "sheet-title" }, "Rename or remove tags"),
    el("p", { class: "fine" }, "A new name changes the tag on every item that has it; renaming it to another tag’s name merges the two. Remove takes it off every item (with Undo)."), box);
  S.onSheetClose = () => { if (S.tab === "saved") drawSaved(); };
}
