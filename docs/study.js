// ── study: spaced review, teaching points on saved items, and exports ──────
// All of it stays on this phone (and in backups), like the rest of your reading.

// ── spaced review ──────────────────────────────────────────────────────────
// A paper you save, or guess wrong or only partly, comes back to Today as a guess card after 3, 10 and 30 days:
// the study's question and methods first (or only its title, when PubMed's abstract has no labeled parts), then
// the authors' own conclusion, word for word. "No" starts it again at 3 days; after the 30-day one it's done.
// Swiping one away brings it back in 3 days. A guess left more than 45 days overdue is let go.
const REVIEW_STEPS = [3, 10, 30];
let review = store.get("review", null);
if (!review || typeof review !== "object" || Array.isArray(review)) review = {};
const dayIn = (n) => localDay(daysAgo(-n));
function reviewSave() {
  const keys = Object.keys(review);
  if (keys.length > 600) keys.sort((a, b) => (review[a].due < review[b].due ? 1 : -1)).slice(600).forEach((k) => delete review[k]);
  store.set("review", review);
}
function reviewEnroll(pmid, from, how = null) {
  if (!pmid || !/^\d{1,9}$/.test(String(pmid)) || review[pmid]) return;
  if (from === "guess" && how === "r") return;           // one you called: no need to drill it
  review[pmid] = { s: 0, due: dayIn(REVIEW_STEPS[0]), from: from === "guess" ? "guess" : "save" };
  reviewSave();
}
function reviewDrop(pmid) { if (review[pmid]) { delete review[pmid]; reviewSave(); } }
// the first time: the papers already saved or guessed on join, two a day from tomorrow, oldest first
(() => {
  if (store.get("reviewInit", "")) return;
  const saved = Object.values(S.saved || {}).filter((p) => p.pmid).sort((a, b) => (a.savedAt || 0) - (b.savedAt || 0)).map((p) => [String(p.pmid), "save"]);
  const guessed = Object.entries(QUIZ?.by || {}).filter(([, how]) => how !== "r").map(([p]) => [p, "guess"]);
  let i = 0;
  for (const [pmid, from] of saved.concat(guessed)) {
    if (review[pmid] || !/^\d{1,9}$/.test(pmid)) continue;
    review[pmid] = { s: 0, due: dayIn(1 + Math.floor(i++ / 2)), from };
  }
  reviewSave();
  store.set("reviewInit", localDay());
})();
// v2 of the queue: guesses you called right leave it (they joined in the first version), unless reviewed already
(() => {
  if (store.get("reviewV", 0) >= 2) return;
  for (const [p, r] of Object.entries(review)) if (r.from === "guess" && r.s === 0 && QUIZ?.by?.[p] === "r") delete review[p];
  reviewSave();
  store.set("reviewV", 2);
})();
// a review swiped away comes back in 3 days, at the same step; Undo puts it back
function reviewSnooze(pmid) {
  const r = review[pmid];
  if (!r) return null;
  const was = r.due;
  r.due = dayIn(3);
  reviewSave();
  return { was, when: new Date(`${r.due}T12:00`).toLocaleDateString("en-US", { weekday: "long" }) };
}
function reviewUnsnooze(pmid, was) { if (review[pmid] && was) { review[pmid].due = was; reviewSave(); } }
// a paper by its PMID, wherever this phone has it
function paperById(pmid) {
  const k = String(pmid);
  if (S.saved[k]) return S.saved[k];
  if (S.reviewIdx?.f !== S.feed) S.reviewIdx = { f: S.feed, m: new Map((S.feed?.items || []).map((p) => [String(p.pmid), p])) };
  return S.reviewIdx.m.get(k) || S.important?.papers?.[k] || S.library?.papers?.[k] || S.explore?.papers?.[k] || null;
}
// today's reviews: the most overdue first, as many as you chose (Tune → Today), never one already on today's list
function reviewDue(skip = new Set()) {
  const n = T.brief.review ?? 2;
  if (!n) return [];
  const today = localDay(), out = [];
  let changed = false;
  for (const [pmid, r] of Object.entries(review).sort((a, b) => (a[1].due < b[1].due ? -1 : 1))) {
    if (r.due > today || out.length >= n) break;
    const p = paperById(pmid);
    const allLoaded = !!(S.feed && S.important && S.library && S.explore);
    const late = dayNo(today) - dayNo(r.due);
    if ((!p && allLoaded) || (p && !p.conclusion?.text) || (r.from === "guess" && late > 45)) { delete review[pmid]; changed = true; continue; }
    if (!p || skip.has(pmid)) continue;                  // still loading, or already on today's list
    out.push({ ...p, pmid: String(p.pmid), type: "paper", _guess: true, _review: { step: r.s, of: REVIEW_STEPS.length } });
  }
  if (changed) reviewSave();
  return out;
}
function reviewDone(pmid, how) {
  const r = review[pmid];
  if (!r) return "";
  if (how === "w") { r.s = 0; r.due = dayIn(REVIEW_STEPS[0]); reviewSave(); return `Back in ${REVIEW_STEPS[0]} days.`; }
  r.s += 1;
  if (r.s >= REVIEW_STEPS.length) { delete review[pmid]; reviewSave(); logRead("review", paperById(pmid)); return "That was its last review."; }
  r.due = dayIn(REVIEW_STEPS[r.s]);
  reviewSave();
  logRead("review", paperById(pmid));
  return `Next review in ${REVIEW_STEPS[r.s]} days.`;
}
const reviewCount = () => Object.keys(review).length;

// ── teaching points: one line in your own words on a saved paper or story ──
// Kept with the saved item, so backups carry it; search finds it; the exports include it.
const noteOf = (it) => (S.saved[saveKey(it)]?.note || "");
function setNote(it, text) {
  const k = saveKey(it);
  if (!S.saved[k]) return false;
  const v = String(text || "").replace(/\s+/g, " ").trim().slice(0, 280);
  if (v) S.saved[k].note = v; else delete S.saved[k].note;
  S.notesV = (S.notesV || 0) + 1;
  if (!store.set("saved", S.saved)) { toast("Couldn’t save the note: this phone’s storage is full."); return false; }
  return true;
}
// the note line under a saved item: the note (tap to change it), or a quiet "Add a teaching point"
function noteEl(it, { edit: startEdit = false, prompt = "" } = {}) {
  const box = el("div", { class: "note-box" });
  const show = () => {
    const n = noteOf(it);
    box.replaceChildren(n
      ? el("button", { class: "note-text", "aria-label": `Teaching point: ${n}. Tap to change it.`, onclick: edit }, el("span", { class: "note-k" }, "Teaching point"), n)
      : el("button", { class: "note-add", onclick: edit }, "+ Add a teaching point"));
  };
  const edit = () => {
    const input = el("textarea", { class: "text-in note-in", rows: "2", maxlength: "280", placeholder: prompt || (practiceOf(it) ? "What will you do differently?" : "In your own words: what to remember"),
      "aria-label": "Teaching point", enterkeyhint: "done" });
    input.value = noteOf(it);
    const done = () => { if (setNote(it, input.value)) { if (input.value.trim()) toast("Teaching point saved"); } show(); };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); input.blur(); } if (e.key === "Escape") show(); });
    input.addEventListener("blur", done, { once: true });
    box.replaceChildren(input);
    input.focus();
  };
  box._edit = edit;
  if (startEdit) requestAnimationFrame(edit); else show();
  return box;
}

// ── a reading log: the papers you opened, saved or reviewed, by day ─────────
// For your own records (self-reported CME, a teaching file): kept for 400 days, from when this started.
// Kept small (this phone's storage is shared): each event is [day, PMID, what], and each paper's title,
// journal and DOI are kept once.
const LOG_ACT = { open: "Opened", save: "Saved", listen: "Listened", review: "Reviewed", practice: "Changed practice" };
function logLoad(d) {
  const day = /^\d{4}-\d{2}-\d{2}$/, pm = /^\d{1,9}$/, str = (v, n) => String(v || "").slice(0, n);
  const out = { v: 2, papers: {}, events: [] };
  if (Array.isArray(d)) {                     // the first version: an object per event
    for (const x of d) {
      if (!x || !day.test(x.d || "") || !pm.test(x.p || "") || !LOG_ACT[x.a]) continue;
      out.events.push([x.d, x.p, x.a]);
      out.papers[x.p] ||= [str(x.t, 200), str(x.j, 80), str(x.doi, 100)];
    }
  } else if (d && typeof d === "object" && Array.isArray(d.events)) {
    out.events = d.events.filter((e) => Array.isArray(e) && day.test(e[0] || "") && pm.test(e[1] || "") && LOG_ACT[e[2]]).map((e) => [e[0], e[1], e[2]]);
    for (const [p, v] of Object.entries(d.papers || {})) if (pm.test(p) && Array.isArray(v)) out.papers[p] = [str(v[0], 200), str(v[1], 80), str(v[2], 100), ["r", "p"].includes(v[3]) ? v[3] : ""];
  }
  return out;
}
let readLog = logLoad(store.get("readLog", null));
function logSave() {
  const cut = localDay(daysAgo(400));
  readLog.events = readLog.events.filter((e) => e[0] >= cut).slice(-6000);
  const used = new Set(readLog.events.map((e) => e[1]));
  for (const p of Object.keys(readLog.papers)) if (!used.has(p)) delete readLog.papers[p];
  store.set("readLog", readLog);
}
function logRead(type, it) {
  if (!it?.pmid || !LOG_ACT[type]) return;
  const d = localDay(), pmid = String(it.pmid);
  if (readLog.events.some((e) => e[0] === d && e[1] === pmid && e[2] === type)) return;
  readLog.events.push([d, pmid, type]);
  readLog.papers[pmid] = [String(it.title || "").slice(0, 200), String(it.journal || "").slice(0, 80), String(it.doi || "").slice(0, 100),
    typeof planKind === "function" ? planKind(it) : ""];          // r: a review or practice-changer, p: a primary study (the reading plan)
  logSave();
}
// merge a backup's log into this one (either version)
function logMerge(d) {
  const add = logLoad(d), have = new Set(readLog.events.map((e) => e.join("|")));
  for (const e of add.events) if (!have.has(e.join("|"))) { readLog.events.push(e); readLog.papers[e[1]] ||= add.papers[e[1]] || ["", "", ""]; }
  readLog.events.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  logSave();
}

// ── exports ────────────────────────────────────────────────────────────────
// a file to the share sheet (Files, Mail, Zotero) when the phone can, else a download
async function shareFile(name, text, type, title) {
  const blob = new Blob([text], { type });
  try {
    const f = new File([blob], name, { type });
    if (navigator.canShare?.({ files: [f] })) { await navigator.share({ files: [f], title }); return; }
  } catch (e) { if (e?.name === "AbortError") return; }
  const a = el("a", { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast(`${title} saved to Downloads`);
}
// RIS: what Zotero, EndNote, Mendeley and Papers import. One record per saved item, with your teaching point;
// your tags go in as keywords, which Zotero makes its tags.
const risTags = (it) => (Array.isArray(it.tags) ? it.tags.map((t) => risLine("KW", t)).join("") : "");
const risLine = (tag, v) => (v ? `${tag}  - ${String(v).replace(/[\r\n]+/g, " ").trim()}\r\n` : "");
function risOf(it) {
  if (!it.pmid) {
    const d = String(it.date || "").slice(0, 10);
    return "TY  - NEWS\r\n" + risLine("TI", it.title) + risLine("T2", it.source) + risLine("PY", d.slice(0, 4)) + risLine("DA", d.replace(/-/g, "/"))
      + risLine("UR", safeUrl(it.link)) + risTags(it) + risLine("N1", it.note) + "ER  - \r\n";
  }
  const c = it.cite || {};
  const au = c.au?.length ? c.au : String(it.authors || "").replace(/,?\s*et al\.?$/, "").split(/,\s*/).filter(Boolean);
  const [sp, ep] = String(c.pg ? (typeof fullPages === "function" ? fullPages(c.pg) : c.pg) : "").split("-");
  const date = String(it.ppub || it.epub || it.added || "").slice(0, 10);
  return "TY  - JOUR\r\n" + risLine("TI", String(it.title || "").replace(/\.$/, "")) + au.map((a) => risLine("AU", a)).join("") + risLine("KW", it.practice ? "Changed my practice" : "") + risTags(it)
    + risLine("JO", it.journal_full || it.journal) + risLine("J2", it.journal) + risLine("PY", date.slice(0, 4)) + risLine("DA", date.replace(/-/g, "/"))
    + risLine("VL", c.vol) + risLine("IS", c.iss) + risLine("SP", sp) + risLine("EP", ep)
    + risLine("DO", it.doi) + risLine("AN", `PMID: ${it.pmid}`) + risLine("UR", pubmedUrl(it.pmid))
    + risLine("AB", it.conclusion?.text ? `Authors' conclusion: ${it.conclusion.text}` : "") + risLine("N1", it.note) + "ER  - \r\n";
}
function exportRis(list = null) {              // what Saved shows (its search and filters), or everything
  const items = Array.isArray(list) ? list : Object.values(S.saved).sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
  if (!items.length) { toast(list ? "Nothing to export" : "Nothing saved yet"); return; }
  shareFile(`readout-saved-${localDay()}.ris`, items.map(risOf).join("\r\n"), "text/plain", "Saved papers (RIS)");     // text/plain: the share sheet takes it everywhere; Zotero goes by the .ris name and contents
}
// the reading log for one month, as a spreadsheet (CSV)
const csvCell = (v) => { const s = String(v ?? ""); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
function exportLog(month) {
  const rows = readLog.events.filter((e) => e[0].startsWith(month)).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  if (!rows.length) { toast("Nothing logged that month"); return; }
  const byPaper = new Map();
  for (const [d, p, a] of rows) {                // one line per paper per day: what you did with it
    const k = `${d}|${p}`, [t, j, doi] = readLog.papers[p] || ["", "", ""];
    const r = byPaper.get(k) || { d, p, t, j, doi, acts: [] };
    if (!r.acts.includes(LOG_ACT[a])) r.acts.push(LOG_ACT[a]);
    byPaper.set(k, r);
  }
  const head = ["Date", "Title", "Journal", "PMID", "DOI", "What you did", "Teaching point", "PubMed link"];
  const body = [...byPaper.values()].map((r) => [r.d, r.t, r.j, r.p, r.doi, r.acts.join(", "), S.saved[r.p]?.note || "", pubmedUrl(r.p)]);
  shareFile(`readout-reading-log-${month}.csv`, [head, ...body].map((r) => r.map(csvCell).join(",")).join("\r\n"), "text/csv", "Reading log");
}
function openReadingLog() {
  const months = {};
  readLog.events.forEach(([d, p]) => { (months[d.slice(0, 7)] ||= new Set()).add(p); });
  const list = Object.keys(months).sort().reverse();
  const name = (m) => new Date(`${m}-15T12:00:00`).toLocaleDateString("en-US", { month: "long", year: "numeric" });
  openSheet(
    el("h2", { id: "sheet-title" }, "Reading log"),
    el("p", { class: "sheet-meta" }, el("span", {}, "The papers you opened, saved or reviewed, by day, as a spreadsheet: for your own records, such as self-reported CME or a teaching file.")),
    list.length ? el("ul", { class: "rows" }, list.map((m) => el("li", { class: "row" }, el("button", { class: "row-static", onclick: () => exportLog(m) },
      el("span", { class: "row-name" }, name(m)), el("span", { class: "row-fig" }, plural(months[m].size, "paper")), el("span", { class: "row-sub" }, "Export CSV")))))
      : el("p", { class: "nothing" }, "Nothing yet. Papers you open, save or review from now on are logged here."),
    el("p", { class: "fine" }, "Kept on this phone for 400 days, and in backups. Readout doesn’t time your reading, so the log has no minutes; add those yourself if a report asks for them."));
}

// ── reference shelf: the systems and guidance you use at the workstation ──
// Links only: each opens its owner's page or the published paper (no content is copied or fetched). The
// guideline alerts (Tune → Today → Alerts) watch PubMed for new versions of these: Fleischner, SNMMI/EANM,
// SCCT, ACR white papers and the reporting systems. The newest of those show at the top here for a month.
const ACR_CTR = "https://www.acr.org/Clinical-Resources/Clinical-Tools-and-Reference";
const REF_SHELF = [
  ["Body", [
    ["LI-RADS", "CT/MRI, US and CEUS liver observations in patients at risk for HCC (ACR)", `${ACR_CTR}/Reporting-and-Data-Systems/LI-RADS`],
    ["O-RADS", "Ovarian-adnexal lesions on US and MRI (ACR)", `${ACR_CTR}/Reporting-and-Data-Systems/O-RADS`],
    ["Bosniak v2019", "Cystic renal masses at CT and MRI (Radiology 2019)", "https://doi.org/10.1148/radiol.2019182646"],
    ["Incidental findings", "ACR white papers: liver, pancreas, adrenal, kidney, adnexa, thyroid and more", `${ACR_CTR}/Incidental-Findings`],
    ["All ACR RADS", "PI-RADS, TI-RADS, Lung-RADS, BI-RADS, CAD-RADS and the rest", `${ACR_CTR}/Reporting-and-Data-Systems`],
    ["Appropriateness Criteria", "Which exam, for which clinical scenario (ACR)", `${ACR_CTR}/Appropriateness-Criteria`],
    ["Manual on Contrast Media", "Reactions, kidney function, metformin, pregnancy (ACR, PDF)", "https://www.acr.org/-/media/ACR/Files/Clinical-Resources/Contrast_Media.pdf"]]],
  ["Chest", [
    ["Fleischner 2017", "Incidental pulmonary nodules on CT (Radiology 2017)", "https://doi.org/10.1148/radiol.2017161659"]]],
  ["Cardiac CT", [
    ["SCCT TAVI/TAVR CT", "Expert consensus on CT before TAVR (JCCT 2019)", "https://doi.org/10.1016/j.jcct.2018.11.008"],
    ["CAD-RADS 2.0", "Coronary CTA reporting, with plaque burden and modifiers (JCCT 2022)", "https://doi.org/10.1016/j.jcct.2022.07.002"]]],
  ["Nuclear medicine", [
    ["SNMMI procedure standards", "How each study is done, with EANM where joint", "https://snmmi.org/Web/Clinical-Practice/Procedure-Standards/Procedure-Standards.aspx"],
    ["Procedure standards in JNM", "The newest SNMMI/EANM standards as published", "https://jnm.snmjournals.org/content/by/section/Procedure%20Standard"],
    ["Therapy guidelines", "Radiopharmaceutical therapy guidance collected by SNMMI", "https://sites.snmmi.org/Therapy/SNMMI-THERAPY/Therapy_Guidelines.aspx"]]],
];
const REF_RULES = new Set(["fleischner", "snmmi", "scct", "acr", "reporting"]);
// the guideline alerts from those societies in the last 30 days, newest first (from the papers job's alerts)
function refNews() {
  const cut = localDay(daysAgo(30));
  return (S.feed?.alerts || []).filter((a) => a?.via === "pubmed" && REF_RULES.has(a.rule) && (a.date || "") >= cut && a.title)
    .sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 5);
}
function refEntryEl() {
  const n = refNews().length;
  return el("button", { class: "fd-entry ref-entry", onclick: openReference },
    el("span", { class: "fd-entry-h" }, el("b", {}, "Reference"), el("span", {}, n ? `${plural(n, "new guideline")} this month` : `${REF_SHELF.reduce((a, [, l]) => a + l.length, 0)} links`)),
    el("span", { class: "fd-entry-next" }, "LI-RADS, O-RADS, Bosniak, incidental findings, Fleischner, SNMMI standards, SCCT TAVR CT, CAD-RADS"));
}
function openReference() {
  const fresh = refNews();
  openSheet(
    el("h2", { id: "sheet-title" }, "Reference"),
    fresh.length ? el("section", {}, el("div", { class: "ctl-label" }, "New lately"),
      el("ul", { class: "rows" }, fresh.map((a) => el("li", { class: "news-item" }, el("button", { class: "w-row", onclick: () => { closeSheet(); alertOpen(a); } },
        el("span", { class: "news-src" }, el("b", {}, a.label), el("span", {}, fmtDate(a.date))), el("span", { class: "news-title" }, a.title)))))) : null,
    REF_SHELF.map(([group, list]) => el("section", {}, el("div", { class: "ctl-label" }, group),
      el("ul", { class: "rows" }, list.map(([name, what, url]) => el("li", { class: "news-item" },
        el("a", { class: "w-row", href: url, target: "_blank", rel: "noopener" },
          el("span", { class: "news-title" }, name), el("span", { class: "fine" }, what))))))),
    el("p", { class: "fine" }, "Links to each owner’s own page or the published paper. When PubMed lists a new version of one of these, it shows here and as an alert (Tune → Today → Alerts → Societies)."));
}

// ── changed my practice ────────────────────────────────────────────────────
// The honest measure of whether reading pays off: a paper that changed how you read, protocol or report.
// Marking one saves it (with its review schedule), asks what you'll do differently (its teaching point), and
// counts it: Tune → You → Your reading, Your week, the reading log and the exports. Kept with the saved paper.
const practiceOf = (it) => (it?.pmid ? S.saved[String(it.pmid)]?.practice || "" : "");
function setPractice(it, on) {
  if (!it?.pmid) return false;
  const k = String(it.pmid);
  if (on && !S.saved[k]) toggleSave({ ...it, type: "paper" });       // saving it first (and its reviews)
  if (!S.saved[k]) return false;
  if (on) S.saved[k].practice = localDay(); else delete S.saved[k].practice;
  if (!store.set("saved", S.saved)) { toast("Couldn’t mark it: this phone’s storage is full."); return false; }
  if (on) logRead("practice", S.saved[k]);
  document.querySelectorAll(`.act.save-btn[data-save="${CSS.escape(k)}"]`).forEach((b) => setSaveBtn(b, true));
  document.querySelectorAll(`.practice-btn[data-pmid="${CSS.escape(k)}"]`).forEach((b) => setPracticeBtn(b, on));
  toast(on ? "Changed your practice: saved, with a line on what you’ll do differently" : "No longer marked as changing your practice");
  S.feedDirty = true;
  return true;
}
function setPracticeBtn(b, on) {
  b.setAttribute("aria-pressed", String(on));
  b.title = on ? "Changed my practice (tap to unmark)" : "Changed my practice";
}
// the button: a tile in the abstract's bar, or a chip under a saved paper; marking opens its teaching point
function practiceBtnEl(it, chip = false, onNote = null) {
  const b = el("button", { class: (chip ? "practice-chip" : "act") + " practice-btn", "data-pmid": String(it.pmid), "aria-label": "Changed my practice",
    onclick: () => {
      const on = !practiceOf(it);
      if (!setPractice(it, on)) return;
      if (on && !noteOf(it) && onNote) onNote();
    } }, icon(ICONS.practice), chip ? "Changed my practice" : "Changed practice");
  setPracticeBtn(b, !!practiceOf(it));
  return b;
}
// papers that changed your practice, newest first
const practiceList = (sinceDay = "") => Object.values(S.saved).filter((p) => p.pmid && p.practice && p.practice >= sinceDay)
  .sort((a, b) => (a.practice < b.practice ? 1 : -1));
function practiceSection() {
  const month = practiceList(localDay(daysAgo(30))), all = practiceList();
  return el("section", { class: "sect", id: "tune-practice" }, el("h2", {}, "Changed your practice"),
    all.length ? el("p", { class: "lede" }, `${plural(month.length, "paper")} in the last 30 days`, all.length > month.length ? `, ${all.length} in all` : "", ".")
      : el("p", { class: "sub" }, "When a paper changes how you read, protocol or report, open its abstract and tap Changed practice. It’s saved with a line on what you’ll do differently, and counted here: the best sign that the reading is paying off."),
    all.length ? el("ul", { class: "rows" }, all.slice(0, 6).map((p) => el("li", { class: "news-item" }, el("button", { class: "w-row", onclick: () => openAbstract(p) },
      el("span", { class: "news-src" }, el("b", {}, p.journal), el("span", {}, fmtDate(p.practice))), el("span", { class: "news-title" }, p.title),
      p.note ? el("span", { class: "fine" }, p.note) : null)))) : null,
    all.length > 6 ? el("div", { class: "link-row" }, el("button", { class: "act", onclick: () => showSaved("practice") }, `All ${all.length} in Saved`)) : null);
}
