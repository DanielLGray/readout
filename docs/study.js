// ── study: spaced review, teaching points on saved items, and exports ──────
// All of it stays on this phone (and in backups), like the rest of your reading.

// ── spaced review ──────────────────────────────────────────────────────────
// A paper you save, or guess on, comes back to Today as a guess card after 3, 10 and 30 days: the study's
// question and methods first (or only its title, when PubMed's abstract has no labeled parts), then the
// authors' own conclusion, word for word. "No" starts it again at 3 days; after the 30-day one it's done.
const REVIEW_STEPS = [3, 10, 30];
let review = store.get("review", null);
if (!review || typeof review !== "object" || Array.isArray(review)) review = {};
const dayIn = (n) => localDay(daysAgo(-n));
function reviewSave() {
  const keys = Object.keys(review);
  if (keys.length > 600) keys.sort((a, b) => (review[a].due < review[b].due ? 1 : -1)).slice(600).forEach((k) => delete review[k]);
  store.set("review", review);
}
function reviewEnroll(pmid, from) {
  if (!pmid || !/^\d{1,9}$/.test(String(pmid)) || review[pmid]) return;
  review[pmid] = { s: 0, due: dayIn(REVIEW_STEPS[0]), from: from === "guess" ? "guess" : "save" };
  reviewSave();
}
function reviewDrop(pmid) { if (review[pmid]) { delete review[pmid]; reviewSave(); } }
// the first time: the papers already saved or guessed on join, two a day from tomorrow, oldest first
(() => {
  if (store.get("reviewInit", "")) return;
  const saved = Object.values(S.saved || {}).filter((p) => p.pmid).sort((a, b) => (a.savedAt || 0) - (b.savedAt || 0)).map((p) => [String(p.pmid), "save"]);
  const guessed = Object.keys(QUIZ?.by || {}).map((p) => [p, "guess"]);
  let i = 0;
  for (const [pmid, from] of saved.concat(guessed)) {
    if (review[pmid] || !/^\d{1,9}$/.test(pmid)) continue;
    review[pmid] = { s: 0, due: dayIn(1 + Math.floor(i++ / 2)), from };
  }
  reviewSave();
  store.set("reviewInit", localDay());
})();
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
    if (!p?.conclusion?.text || (typeof isCleared === "function" && isCleared(pmid))) { delete review[pmid]; changed = true; continue; }   // nothing to review it with
    if (skip.has(pmid)) continue;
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
function noteEl(it) {
  const box = el("div", { class: "note-box" });
  const show = () => {
    const n = noteOf(it);
    box.replaceChildren(n
      ? el("button", { class: "note-text", "aria-label": `Teaching point: ${n}. Tap to change it.`, onclick: edit }, el("span", { class: "note-k" }, "Teaching point"), n)
      : el("button", { class: "note-add", onclick: edit }, "+ Add a teaching point"));
  };
  const edit = () => {
    const input = el("textarea", { class: "text-in note-in", rows: "2", maxlength: "280", placeholder: "In your own words: what to remember",
      "aria-label": "Teaching point", enterkeyhint: "done" });
    input.value = noteOf(it);
    const done = () => { if (setNote(it, input.value)) { if (input.value.trim()) toast("Teaching point saved"); } show(); };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); input.blur(); } if (e.key === "Escape") show(); });
    input.addEventListener("blur", done, { once: true });
    box.replaceChildren(input);
    input.focus();
  };
  show();
  return box;
}

// ── a reading log: the papers you opened, saved or reviewed, by day ─────────
// For your own records (self-reported CME, a teaching file): kept for 400 days, from when this started.
let readLog = store.get("readLog", null);
if (!Array.isArray(readLog)) readLog = [];
const LOG_ACT = { open: "Opened", save: "Saved", listen: "Listened", review: "Reviewed" };
function logRead(type, it) {
  if (!it?.pmid || !LOG_ACT[type]) return;
  const d = localDay(), pmid = String(it.pmid);
  if (readLog.some((x) => x.d === d && x.p === pmid && x.a === type)) return;
  readLog.push({ d, p: pmid, a: type, t: String(it.title || "").slice(0, 300), j: String(it.journal || "").slice(0, 120), doi: String(it.doi || "").slice(0, 120) });
  const cut = localDay(daysAgo(400));
  readLog = readLog.filter((x) => x.d >= cut).slice(-5000);
  store.set("readLog", readLog);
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
// RIS: what Zotero, EndNote, Mendeley and Papers import. One record per saved item, with your teaching point.
const risLine = (tag, v) => (v ? `${tag}  - ${String(v).replace(/[\r\n]+/g, " ").trim()}\r\n` : "");
function risOf(it) {
  if (!it.pmid) {
    const d = String(it.date || "").slice(0, 10);
    return "TY  - NEWS\r\n" + risLine("TI", it.title) + risLine("T2", it.source) + risLine("PY", d.slice(0, 4)) + risLine("DA", d.replace(/-/g, "/"))
      + risLine("UR", safeUrl(it.link)) + risLine("N1", it.note) + "ER  - \r\n";
  }
  const c = it.cite || {};
  const au = c.au?.length ? c.au : String(it.authors || "").replace(/,?\s*et al\.?$/, "").split(/,\s*/).filter(Boolean);
  const [sp, ep] = String(c.pg ? (typeof fullPages === "function" ? fullPages(c.pg) : c.pg) : "").split("-");
  const date = String(it.ppub || it.epub || it.added || "").slice(0, 10);
  return "TY  - JOUR\r\n" + risLine("TI", String(it.title || "").replace(/\.$/, "")) + au.map((a) => risLine("AU", a)).join("")
    + risLine("JO", it.journal_full || it.journal) + risLine("J2", it.journal) + risLine("PY", date.slice(0, 4)) + risLine("DA", date.replace(/-/g, "/"))
    + risLine("VL", c.vol) + risLine("IS", c.iss) + risLine("SP", sp) + risLine("EP", ep)
    + risLine("DO", it.doi) + risLine("AN", `PMID: ${it.pmid}`) + risLine("UR", pubmedUrl(it.pmid))
    + risLine("AB", it.conclusion?.text ? `Authors' conclusion: ${it.conclusion.text}` : "") + risLine("N1", it.note) + "ER  - \r\n";
}
function exportRis() {
  const items = Object.values(S.saved).sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
  if (!items.length) { toast("Nothing saved yet"); return; }
  shareFile(`readout-saved-${localDay()}.ris`, items.map(risOf).join("\r\n"), "application/x-research-info-systems", "Saved papers (RIS)");
}
// the reading log for one month, as a spreadsheet (CSV)
const csvCell = (v) => { const s = String(v ?? ""); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
function exportLog(month) {
  const rows = readLog.filter((x) => x.d.startsWith(month)).sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));
  if (!rows.length) { toast("Nothing logged that month"); return; }
  const byPaper = new Map();
  for (const x of rows) {                        // one line per paper per day: what you did with it
    const k = `${x.d}|${x.p}`;
    const r = byPaper.get(k) || { ...x, acts: [] };
    if (!r.acts.includes(LOG_ACT[x.a])) r.acts.push(LOG_ACT[x.a]);
    byPaper.set(k, r);
  }
  const head = ["Date", "Title", "Journal", "PMID", "DOI", "What you did", "Teaching point", "PubMed link"];
  const body = [...byPaper.values()].map((r) => [r.d, r.t, r.j, r.p, r.doi, r.acts.join(", "), S.saved[r.p]?.note || "", pubmedUrl(r.p)]);
  shareFile(`readout-reading-log-${month}.csv`, [head, ...body].map((r) => r.map(csvCell).join(",")).join("\r\n"), "text/csv", "Reading log");
}
function openReadingLog() {
  const months = {};
  readLog.forEach((x) => { const m = x.d.slice(0, 7); (months[m] ||= new Set()).add(x.p); });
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
