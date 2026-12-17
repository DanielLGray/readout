/* Readout — Today's brief, guess the result, the classic of the day, Foundations, meetings,
   pictures, and what you've told Readout you like. Loaded after app.js, before tune.js. */
"use strict";

// ── what you like ──────────────────────────────────────────────────────────
// A card has features: its organ systems, topics, journal, kind of study, outlet and subjects
// (AI, children…). You can rate each one (taste: hide, less, more); 👍 and 👎 nudge every feature
// of the card a little (learned). The feed adds them up: more-liked cards rise, less-liked sink.
const FLAVORS = {
  ai: ["AI, deep learning and radiomics", /\b(artificial intelligence|deep[- ]learning|machine[- ]learning|radiomics?|radiomic\w*|neural networks?|convolutional|large language models?|LLMs?|ChatGPT|GPT-4\w*|foundation models?|transformer-based)\b/i],
  peds: ["Children", /\b(child|children|childhood|pediatric|paediatric|infants?|neonat\w*|newborns?|adolescen\w*)\b/i],
  tech: ["Technique and physics", /\b(phantoms?|pulse sequences?|image reconstruction|reconstruction algorithms?|image quality|dose reduction|k-space|artifacts?|artefacts?|denois\w*|compressed sensing|acquisition time)\b/i],
  lab: ["Animal and lab studies", /\b(mice|mouse|murine|rats|porcine|swine|rabbits?|canine|xenografts?|in vitro|preclinical)\b/i],
  therapy: ["Radionuclide therapy", /\b(theranostic\w*|radioligand therap\w*|PRRT|177Lu|Lu-177|lutetium|radioemboli[sz]ation|SIRT|radioiodine therap\w*|radium-223|225Ac|actinium)\b/i],
  ir: ["Biopsy, ablation and procedures", /\b(ablation|emboli[sz]ation|TACE|TIPS|biops(?:y|ies)|percutaneous|interventional)\b/i],
  practice: ["Practice, policy and training", /\b(workforce|burnout|reimbursement|Medicare|residents?|residency|trainees?|workflow|turnaround|cost-effectiveness|health policy|staffing|survey)\b/i],
  covid: ["COVID-19", /\b(COVID|SARS-CoV-2)\b/i],
};
const DESIGN_NAMES = { "Randomized trial": "Randomized trials", "Meta-analysis": "Meta-analyses", "Systematic review": "Systematic reviews",
  "Review": "Reviews", "Case report": "Case reports", "Guideline / consensus": "Guidelines and consensus statements",
  "Prospective": "Prospective studies", "Retrospective": "Retrospective studies", "Secondary analysis": "Secondary analyses",
  "Prospective + retrospective data": "Studies with prospective and retrospective data" };
const HIDE = -2;
const isNewsItem = (it) => it.type === "news" || (!it.pmid && !!it.source);
// outlets Readout leans toward until you choose otherwise (config/news.yaml prefer:, The New York Times):
// as if you'd picked More for them in Rate; your own choice there, Same included, replaces it
let prefMemo = [undefined, new Map()];
function outletPrefs() {
  const src = S.news?.sources;
  if (prefMemo[0] === src) return prefMemo[1];
  const m = new Map((src || []).filter((s) => typeof s.prefer === "number" && s.prefer).map((s) => [`src:${s.name}`, Math.max(-2, Math.min(2, s.prefer))]));
  prefMemo = [src, m];
  return m;
}
const hasTaste = () => Object.keys(T.taste).length > 0 || Object.keys(T.learned).length > 0;
const hasNewsTaste = () => hasTaste() || outletPrefs().size > 0;          // news: the default leans count too
const tasteW = (f) => (T.taste[f] != null ? T.taste[f] : T.learned[f] || outletPrefs().get(f) || 0);
function designOf(it) {
  return (it.design?.badges || []).filter((b) => b.strength > 0).sort((a, b) => b.strength - a.strength)[0]?.label || null;
}
function featuresOf(it) {
  if (it.type === "watch") return typeof wFeatures === "function" ? wFeatures(it.ev) : [];      // a Watch change: its own features (watch.js)
  const f = [];
  if (isNewsItem(it)) {
    if (it.source) f.push(`src:${it.source}`);
    (it.systems || []).forEach((y) => f.push(`sys:${y}`));         // the same organ systems as papers
    (it.categories || []).forEach((c) => f.push(`cat:${c}`));      // industry news: FDA & safety, AI, business…
  } else {
    (it.systems || []).forEach((y) => f.push(`sys:${y}`));
    (it.topics || []).forEach((t) => f.push(`tp:${t}`));
    if (it.journal) f.push(`jr:${it.journal}`);
    const d = designOf(it);
    if (d) f.push(`ds:${d}`);
  }
  const text = `${it.title || ""} ${it.conclusion?.text || it.summary || ""}`;
  for (const [k, [, re]] of Object.entries(FLAVORS)) if (re.test(text)) f.push(`fl:${k}`);
  return f;
}
// Bylines: a story's writers (from the outlet's feed) or a paper's listed authors. Only what you
// choose for them in Rate counts; 👍, 👎 and what you open don't teach names (there are too many).
function bylinesOf(it) {
  if (isNewsItem(it) && !bylineShown(it)) return [];        // writers you don't see don't count either
  const list = isNewsItem(it) ? it.by : it.cite?.au;
  return (Array.isArray(list) ? list : []).filter((x) => typeof x === "string" && x && x.length <= 80).slice(0, 3);
}
const byFeatures = (it) => bylinesOf(it).map((n) => `by:${n}`);
let byMemo = [null, false];
const byTasteOn = () => (byMemo[0] === T.taste ? byMemo[1] : (byMemo = [T.taste, Object.keys(T.taste).some((k) => k.startsWith("by:"))])[1]);
// −Infinity: hidden. Otherwise the sum, kept within ±3.
function tasteOf(it) {
  if (!(isNewsItem(it) ? hasNewsTaste() : hasTaste())) return 0;
  let s = 0;
  for (const f of byTasteOn() ? featuresOf(it).concat(byFeatures(it)) : featuresOf(it)) {
    if (T.taste[f] === HIDE) return -Infinity;
    s += tasteW(f);
  }
  return Math.max(-3, Math.min(3, s));
}
const hiddenByTaste = (it) => hasTaste() && tasteOf(it) === -Infinity;
// newest first, with each card moved up or down by its taste (unit: how far one point moves it)
function byTaste(list, timeOf, unit) {
  return list.map((x, i) => [timeOf(x) + (x._t || 0) * unit, i, x]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).map((r) => r[2]);
}
function featureName(f) {
  const [k, v] = [f.slice(0, f.indexOf(":")), f.slice(f.indexOf(":") + 1)];
  switch (k) {
    case "sys": return [S.feed?.systems?.[v] || S.important?.systems?.[v] || v, "Organ system"];
    case "tp": return [topicName(v), "Topic"];
    case "jr": return [v, "Journal"];
    case "ds": return [DESIGN_NAMES[v] || v, "Kind of study"];
    case "fl": return [FLAVORS[v]?.[0] || v, "Subject"];
    case "src": return [srcName(v), "Outlet"];
    case "cat": return [catLabel(v) || v, "News category"];
    case "by": return [v, "Byline"];
    case "wk": return [WATCH_KINDS[v] || v, "Watch section"];
    case "wt": return [S.watch?.topics?.[v] || v, "Watch topic"];
    case "wc": return [W_CHANGE[v] || v, "Kind of change"];
    case "wp": return [wCodeName(v), "Device type"];
    case "wa": return ["AI software", "Kind of device"];
    case "wo": return [v, "Company or sponsor"];
    case "wph": return [v, "Trial phase"];
    default: return [v, k];
  }
}
// Same clears your choice; if 👍/👎 taught Readout a leaning for it, Same also overrides that (stored as 0)
function setTaste(f, v) {
  const taste = { ...T.taste };
  if (v || T.learned[f] || outletPrefs().has(f)) taste[f] = v; else delete taste[f];     // Same over a default lean: kept, so it stays Same
  setTune({ taste });
}
const tastePressed = (f, x) => (T.taste[f] != null ? T.taste[f] === x : !T.learned[f] && x === (outletPrefs().get(f) || 0));
function react(it, dir) {
  const key = saveKey(it);
  const was = T.reacts[key] || 0;
  const now = was === dir ? 0 : dir;
  const learned = { ...T.learned };
  for (const f of featuresOf(it)) {
    const v = Math.round(((learned[f] || 0) + 0.5 * (now - was)) * 20) / 20;
    const c = Math.max(-1.5, Math.min(1.5, v));
    if (c) learned[f] = c; else delete learned[f];
  }
  const reacts = { ...T.reacts };
  delete reacts[key];
  if (now) reacts[key] = now;
  const keys = Object.keys(reacts);
  if (keys.length > 600) keys.slice(0, keys.length - 600).forEach((k) => delete reacts[k]);
  setTune({ learned, reacts });
  return now;
}
// What you open, save or listen to teaches a little too (a tenth, or a quarter for a save, of a
// More like this), once per card. Nothing you skip or clear counts against anything: only Less like
// this and Not for me do. Tune → Feed → What you like can turn this off.
const NUDGE = { open: 0.1, listen: 0.1, save: 0.25 };
let taught = store.get("taught", null);
if (!taught || typeof taught !== "object" || Array.isArray(taught)) taught = {};
function learnFrom(it, type) {
  if (!T.learnImplicit || !NUDGE[type] || !it || SPECIAL.has(it.type)) return;
  const key = saveKey(it);
  if ((T.reacts[key] || 0) < 0 || (taught[key] || "").includes(type[0])) return;     // you said less like this; or already counted
  const learned = { ...T.learned };
  for (const f of featuresOf(it)) {
    const v = Math.max(-1.5, Math.min(1.5, Math.round(((learned[f] || 0) + NUDGE[type] * (T.learnRate || 1)) * 20) / 20));
    if (v) learned[f] = v; else delete learned[f];
  }
  taught[key] = (taught[key] || "") + type[0];
  const keys = Object.keys(taught);
  if (keys.length > 1500) keys.slice(0, keys.length - 1500).forEach((k) => delete taught[k]);
  store.set("taught", taught);
  T = { ...T, learned };                 // not setTune: the feed you're reading stays put; this counts from the next fresh start
  store.set("tune", T);
}
// Learned leanings fade (they halve over about four months, or what Tune → Feed → What you like says), so an
// old phase or a one-off rating doesn't steer the feed for good. Your own choices in Rate don't fade.
(function fadeLearned() {
  const today = localDay();
  if (!T.learnedAt || !T.fade) { if (T.learnedAt !== today) { T = { ...T, learnedAt: today }; store.set("tune", T); } return; }
  const days = Math.round((Date.parse(`${today}T12:00:00`) - Date.parse(`${T.learnedAt}T12:00:00`)) / 864e5);
  if (!(days >= 7)) return;
  const k = Math.pow(0.5, days / T.fade);
  const learned = {};
  for (const [f, v] of Object.entries(T.learned)) { const x = Math.round(v * k * 20) / 20; if (x) learned[f] = x; }
  T = { ...T, learned, learnedAt: today };
  store.set("tune", T);
})();
function reactBtn(it) {
  const r = T.reacts[saveKey(it)] || 0;
  const label = r > 0 ? "Rated: liked" : r < 0 ? "Rated: less like this" : "Rate";
  return el("button", { class: "act ic react", "aria-pressed": String(!!r), "aria-label": `${label}. Tell Readout what you think of this`, title: label,
    onclick: () => openFeedback(it) }, icon(r < 0 ? ICONS.down : r > 0 ? ICONS.reacted : ICONS.react));
}
// candidate words and phrases from a headline or title, for following or muting
const STOP = new Set(("a an and are as at be by for from has have how in into is it its of on or our the their this to was were what when which who why with without versus vs using use used study studies patients patient based new after before between during among than via does can may "
  + "one two three four five first second year years month months day days week weeks assessing assessment evaluating evaluation evaluate comparing comparison compared analysis analyses association associated outcome outcomes "
  + "result results clinical imaging multicenter multicentre retrospective prospective single center centre cohort review systematic diagnostic performance accuracy role value impact effect effects predicting prediction predictive "
  + "prognostic early late progress current adult adults case cases report series trial randomized model models approach method methods novel towards toward insights update experience real-world "
  + "change changes significance significant longitudinal factors features patterns characteristics findings detection identification management response levels measurement measurements "
  + "might could would should will been being ever also just more most many much some such very said says say according about over under than then there these those they them his her she he we you your "
  + "researchers scientists experts officials people found finds find shows show showed suggests suggest suggested reveals revealed thanks identified recorded reported reports here now still even really "
  + "provide provides provided improve improves improved reduce reduces reduced increase increases increased demonstrate demonstrates demonstrated achieve achieves achieved "
  + "across within superior inferior compared higher lower better worse similar overall respectively but yet not nor amid above below deserve deserves").split(" "));
// prose (a summary or a conclusion): pairs of two plain nouns or names, not "detecting appendicular"
function phrasesOf(title, prose = false) {
  const words = String(title || "").replace(/[“”"’‘()[\]:;,.?!]/g, " ").split(/\s+/).filter(Boolean);
  const out = [];
  const ok = (w) => w.length > 2 && !STOP.has(w.toLowerCase()) && !/^\d+$/.test(w);
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (ok(w) && (/[A-Z]{2,}|-|\d/.test(w) || w.length >= 9)) out.push(w);       // acronyms, hyphenated terms, long words
    const plain = (x) => !prose || !/(?:ing|ed|ly)$/i.test(x);
    if (i + 1 < words.length && ok(w) && ok(words[i + 1]) && plain(w) && plain(words[i + 1])) out.push(`${w} ${words[i + 1]}`.toLowerCase());
  }
  const seen = new Set();
  return out.filter((p) => { const k = p.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 10);
}

// one thing about a card, with Hide, Less, Same and More (the Rate sheets for cards, Watch and alerts)
function rateRow(f, redraw) {
  const [name, kind] = featureName(f);
  const lw = T.learned[f] || 0;
  return el("div", { class: "fb-row" },
    el("div", { class: "fb-name" }, el("b", {}, name), el("span", {}, kind),
      T.taste[f] == null && lw ? el("span", { class: "fb-learned" }, lw > 0 ? "leaning more" : "leaning less") : null),
    el("div", { class: "seg fb-seg", role: "group", "aria-label": name },
      [[HIDE, "Hide"], [-1, "Less"], [0, "Same"], [1, "More"]].map(([x, l]) => el("button", { "aria-pressed": String(tastePressed(f, x)),
        onclick: () => { setTaste(f, x); if (x === HIDE) toast(`${name} hidden. Undo here or in Tune → Feed → What you like.`); redraw(); } }, l))));
}
function openFeedback(it, picked = null) {
  const news = isNewsItem(it);
  const key = saveKey(it);
  const r = T.reacts[key] || 0;
  let changed = false;
  const redraw = (p = picked) => { changed = true; draw(p); };
  const draw = (p) => {
    picked = p;
    const feats = featuresOf(it);
    const order = ["sys", "tp", "jr", "ds", "src", "fl"];
    feats.sort((a, b) => order.indexOf(a.split(":")[0]) - order.indexOf(b.split(":")[0]));
    const row = (f) => rateRow(f, redraw);
    const area = !news ? homeArea(it) : null;
    const kind = news ? kindOf(it) : null;
    const followed = (T.follow || []).filter((w) => wordRe([w])?.test(`${it.title} ${shownText(it)}`));
    const muted = (T.mutedWords || []).filter((w) => mutedHit(it, wordRe([w])));
    const taken = new Set(followed.concat(muted).map((x) => x.toLowerCase()));
    const fresh = (list) => list.filter((w) => !taken.has(w.toLowerCase()) && taken.add(w.toLowerCase()));
    const phrases = fresh(phrasesOf(it.title));
    const textPhrases = fresh(phrasesOf(shownText(it), true)).slice(0, 8);
    const wordChip = (w) => el("button", { class: "chip" + (picked === w ? " chip-topic" : ""), onclick: () => draw(picked === w ? null : w) }, w);
    const bylines = byFeatures(it);
    refillSheet(DONE_TOP,
      el("h2", { id: "sheet-title" }, "What do you think?"),
      el("p", { class: "sheet-meta fb-title" }, el("span", {}, it.title)),
      el("div", { class: "fb-quick" },
        el("button", { class: "act", "aria-pressed": String(r > 0 || T.reacts[key] > 0), onclick: () => {
          const now = react(it, 1); toast(now ? "Got it: a little more like this" : "Taken back"); redraw();
        } }, icon(ICONS.react), "More like this"),
        el("button", { class: "act", "aria-pressed": String(r < 0 || T.reacts[key] < 0), onclick: () => {
          const now = react(it, -1); toast(now ? "Got it: a little less like this" : "Taken back"); redraw();
        } }, icon(ICONS.down), "Less like this")),
      el("p", { class: "fine" }, `These nudge everything below${bylines.length ? (isNewsItem(it) ? " but the byline" : " but the authors") : ""} a little. To be exact, choose what should change:`),
      el("section", { class: "fb-sect" }, feats.map(row),
        area ? el("div", { class: "fb-slide" }, areaSlider(area, { label: `Area: ${(areaList().find(([a]) => a === area)?.[1]?.label) || area}` }, { redraw })) : null,
        kind ? el("div", { class: "fb-slide" }, turnsSlider(kind, { id: `rate-${kind}`, label: `${newsKinds()[kind] || kind}: turns per round in ${GROUP_NAME[kindGroup(kind)]}`, redraw })) : null),
      bylines.length ? el("section", { class: "fb-sect fb-by" },
        el("div", { class: "ctl-label" }, isNewsItem(it) ? "Byline" : "Authors"),
        el("p", { class: "fine", style: "margin-top:2px" }, isNewsItem(it)
          ? "Hide a writer’s stories, or move them up or down. Only what you choose here counts for names."
          : "The first listed authors. Hide their papers, or move them up or down; only what you choose here counts for names."),
        bylines.map(row)) : null,
      subjectOffer(it, redraw),
      el("div", { class: "ctl-label" }, "Words"),
      el("p", { class: "fine", style: "margin-top:2px" }, `Tap one to follow it (its own chip) or mute it (gone everywhere${T.muteIn === "title" ? ", when it’s in a headline" : ""}), or type your own.`),
      el("div", { class: "chips wrap" },
        followed.map((w) => el("button", { class: "chip", "aria-pressed": "true", onclick: () => { setTune({ follow: T.follow.filter((x) => x !== w) }); redraw(); } }, `Following ${w}  ✕`)),
        muted.map((w) => el("button", { class: "chip", "aria-pressed": "true", onclick: () => { setTune({ mutedWords: T.mutedWords.filter((x) => x !== w) }); redraw(); } }, `Muted ${w}  ✕`)),
        phrases.map(wordChip),
        el("button", { class: "chip chip-own" + (picked === OWN_WORD ? " chip-topic" : ""), "aria-expanded": String(picked === OWN_WORD),
          onclick: () => draw(picked === OWN_WORD ? null : OWN_WORD) }, "＋ Your own")),
      picked && !textPhrases.includes(picked) ? wordPicker(picked === OWN_WORD ? "" : picked, () => redraw(null)) : null,
      textPhrases.length ? el("div", { class: "fb-from" },
        el("div", { class: "ctl-label" }, isNewsItem(it) ? "From the summary" : "From the conclusion"),
        el("div", { class: "chips wrap" }, textPhrases.map(wordChip)),
        picked && textPhrases.includes(picked) ? wordPicker(picked, () => redraw(null)) : null,
        T.muteIn === "title" ? el("p", { class: "fine" }, "Muted words match headlines only (Tune → Feed → Mute), so muting one of these hides only cards with it in the headline.") : null) : null,
      el("p", { class: "fine" }, "Changes apply at once, on this phone. Everything you’ve told Readout is in Tune → Feed → What you like, where you can change or undo it."),
      el("div", { class: "link-row" },
        el("button", { class: "act", onclick: closeSheet }, "Done"),
        el("button", { class: "act", onclick: () => { closeSheet(); switchTab("tune"); setPane("interests", "tune-taste"); } }, "See all")));
    S.onSheetClose = () => {
      document.querySelectorAll(`[data-key="${CSS.escape(key)}"] .act.react`).forEach((b) => b.replaceWith(reactBtn(it)));
      if (!changed) return;
      if (S.tab === "feed") refreshFeed(currentKey(true), currentIdx());
    };
  };
  draw(picked);
  if (!$("#sheet").classList.contains("open")) openSheet();
}
// a word or phrase to follow or mute: a chip from the title to edit (say, "PSMA PET/CT" down to
// "PSMA"), or your own. Shows how many cards it matches right now.
const OWN_WORD = "\u0000own";
function wordPicker(start, done) {
  const input = el("input", { type: "text", class: "text-in", value: start, maxlength: "60", placeholder: "A word or phrase, like PSMA",
    "aria-label": "Word or phrase to follow or mute", autocapitalize: "off", autocomplete: "off", spellcheck: "false", enterkeyhint: "done" });
  const note = el("p", { class: "fine fb-word-note" });
  const count = () => {
    const w = input.value.trim(), r = w ? wordRe([w]) : null;
    if (!r) { note.textContent = "Whole words, so AI doesn’t catch “air”; end one with * for any ending, like radiomic*."; return; }
    const n = (S.feed?.items || []).filter((p) => r.test(`${p.title} ${p.conclusion?.text || ""}`)).length
      + (S.news?.items || []).filter((x) => r.test(`${x.title} ${x.summary || ""}`)).length;
    note.textContent = `In ${plural(n, "card")} right now.`;
  };
  const add = (kind) => {
    const w = input.value.trim().replace(/\s+/g, " ");
    if (!w || !wordRe([w])) { input.focus(); return; }
    const k = kind === "follow" ? "follow" : "mutedWords";
    if (!(T[k] || []).some((x) => x.toLowerCase() === w.toLowerCase())) setTune({ [k]: [...(T[k] || []), w] });
    toast(kind === "follow" ? `Following “${w}”: it has its own chip` : `Muted “${w}” everywhere`);
    done();
  };
  input.addEventListener("input", count);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); input.blur(); } });
  count();
  if (!start) requestAnimationFrame(() => input.focus({ preventScroll: true }));
  return el("div", { class: "fb-word" },
    el("div", { class: "word-add two" }, input,
      el("button", { class: "act", onclick: () => add("follow") }, "Follow"),
      el("button", { class: "act", onclick: () => add("mute") }, "Mute")),
    note);
}

// ── why this card ──────────────────────────────────────────────────────────
// What put a card here: the list it's in, words you follow, what you've rated (chosen or learned),
// its area or kind of news, and for papers what the score counts. A line on the card (Tune →
// Reading can turn it off); tap it for the whole account.
function whyParts(it) {
  const out = [];
  const news = isNewsItem(it);
  const kindNow = S.kind;
  if (it._plan) out.push({ s: it._plan === "review" ? "This week’s practice-changer" : "A study for this week",
    l: it._plan === "review" ? "Your reading plan asks for one review or updated guideline a week (30–45 minutes); this is the best one you haven’t read. Tune → Feed → Papers." : "Your reading plan asks for one or two primary studies a week (20–30 minutes): read for the methods, the sensitivity and specificity trade-offs and the pitfalls. Tune → Feed → Papers." });
  if (it._quota) out.push({ s: "For your lights", l: `World asks for ${T.worldQuota.n} each from U.S. & World and Business and ${T.worldQuota.rest} from each other kind a ${T.worldQuota.per}; ${kindLabel(it._quota)} isn’t lit yet, so its next stories come first. Tune → Feed → Papers.` });
  if (it._cited) out.push({ s: "Highly cited", l: `${it.impact?.pct != null ? `${topPct(it.impact.pct)[0].toUpperCase()}${topPct(it.impact.pct).slice(1)} for citations among papers from the same quarter, ` : ""}and you haven’t opened it. In Papers, one of these comes after every ${T.cited} new papers (Tune → Feed → Papers).` });
  if (!isNewsItem(it) && typeof onRoute === "function" && onRoute(it)) out.push({ s: "On your route", l: `About ${route.label}, the route you’re on: Best first moves it up (Tune → Feed → Paper order → Your route).` });
  if (it.classic) out.push({ s: "Classic of the day", l: "A highly cited paper at least five years old from one of your areas, one a day; areas you weight more come round more often." });
  else if (it._wide) out.push({ s: "Outside your areas", l: "One paper a day from the big general journals your area searches wouldn’t find, chosen weekly for early citations and study design." });
  else if (kindNow === "today" && !news) out.push({ s: "Today’s pick", l: `One of today’s ${T.brief.papers} best new papers for your areas: its score, times your ratings, times 1.6 if it has a word you follow. Papers an earlier Today showed don’t come back.` });
  else if (kindNow === "important" && it.impact) out.push({ s: it.impact.age >= 4 ? `${topPct(it.impact.pct)} for citations` : "New, in a well-cited journal",
    l: "Most important ranks papers by citations against others from the same quarter in your areas (NIH iCite), refreshed every Tuesday." });
  else if (kindNow === "following") out.push({ s: "Following list", l: "The Following chip lists every paper and story with a word you follow, newest first." });
  const fw = (T.follow || []).filter((w) => wordRe([w])?.test(`${it.title} ${shownText(it)}`));
  if (fw.length) out.push({ s: `Follows “${fw[0]}”`, l: `It has ${fw.map((w) => `“${w}”`).join(", ")}, which you follow.` });
  const rated = featuresOf(it).concat(byFeatures(it)).map((f) => [f, tasteW(f)]).filter(([, w]) => w).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
  for (const [f, w] of rated.slice(0, 4)) {
    const [name, kind] = featureName(f);
    out.push({ s: `${name} ${w > 0 ? "↑" : "↓"}`, w, f,
      l: `${kind}: ${name}. ${T.taste[f] != null ? `You chose ${w > 0 ? "More" : "Less"} in Rate` : !T.learned[f] && outletPrefs().has(f) ? "Readout leans toward it until you choose otherwise in Rate" : `Learned from what you rated, opened and saved (${w > 0 ? "+" : ""}${w})`}.` });
  }
  if (!news) {
    const a = homeArea(it);
    if (a) {
      const label = (areaList().find(([k]) => k === a)?.[1]?.label) || areaShort(a);
      out.push({ s: areaShort(a), l: `Your ${label} area, set to ${areaWord(T.areas[a] ?? 2)}${Number.isInteger(T.areas[a] ?? 2) ? "" : ` (${T.areas[a]})`}. In Field and Papers the areas take turns by these settings.` });
    }
    const d = designOf(it);
    if (d && (it.design?.strength || 0) >= 3) out.push({ s: d, l: `${d}: a strong study design, which counts for more in the score.` });
  } else {
    const k = it.kind || kindOf(it);
    const label = newsKinds()[k] || "News";
    out.push({ s: label, l: `${label}, from ${srcName(it.source)}. In ${GROUP_NAME[kindGroup(k)]} it gets ${plural(T.mix[k] ?? 1, "turn")} per round${T.cap && k !== "industry" ? `, and at most ${T.cap} a day from one outlet` : ""}.` });
    const many = topStoryLists(null, true).some(([, l]) => l.some((st) => (st.items || []).includes(it.id)));
    if (many) out.push({ s: "Several outlets", l: "Other outlets covered this story too: it’s in Top stories." });
  }
  if (isRead(it)) out.push({ s: "Seen", l: "You’ve seen it before, so it comes after cards you haven’t (Tune → Feed → Feed mix → Cards you’ve seen go to the end)." });
  return out;
}
// the why, in the card's top line: for a story its section leads (and is part of the why); the
// rest follows and wraps. Tap for the whole account.
// a card's own outlet or journal, when you've rated it (or Readout learned it): an arrow on its name, once,
// instead of the name again in the why line
const ownFeature = (it) => (isNewsItem(it) ? (it.source ? `src:${it.source}` : null) : it.journal ? `jr:${it.journal}` : null);
function leanEl(it) {
  const f = T.why ? ownFeature(it) : null, w = f ? tasteW(f) : 0;
  return w ? el("span", { class: "lean" + (w > 0 ? " up" : " down"), title: w > 0 ? (T.taste[f] == null && !T.learned[f] ? "Readout leans toward it" : "You lean toward it") : "You lean away from it",
    "aria-label": w > 0 ? ", which you lean toward" : ", which you lean away from" }, w > 0 ? " ↑" : " ↓") : null;
}
function whyInline(it, lead = null, kind = null) {
  const leadEl = lead ? el("span", { class: "kind-label", "data-kind": kind || "" }, lead) : null;
  if (!T.why || !it || SPECIAL.has(it.type)) return leadEl;
  const shown = new Set([lead, it.classic ? "Classic of the day" : null, it._wide ? "Outside your areas" : null]);   // already on the card
  const own = ownFeature(it);                // the outlet or journal you rated: its arrow is on its name (leanEl)
  const parts = whyParts(it).filter((p) => !shown.has(p.s) && p.s !== "Today’s pick" && !(own && p.f === own));      // in the sheet, not on the card
  if (!parts.length && !lead) return null;
  return el("button", { class: "why-in", "aria-label": `Why this card: ${[lead, ...parts.map((p) => p.s)].filter(Boolean).join(", ")}. Tap for more.`, onclick: () => openWhy(it) },
    leadEl || el("span", { class: "why-k" }, "Why"),
    parts.length ? el("span", { class: "why-t" }, `${lead ? " · " : " "}${parts.slice(0, 3).map((p) => p.s).join(" · ")}`) : null);
}
function openWhy(it) {
  const news = isNewsItem(it);
  const parts = whyParts(it);
  const sc = news ? null : paperScore(it);
  const t = tasteOf(it);
  const n2 = (x) => (Math.round(x * 100) / 100).toString();
  const row = (k, v, note) => [el("dt", {}, k), el("dd", {}, v, note ? el("span", { class: "fine" }, ` ${note}`) : null)];
  openSheet(
    el("h2", { id: "sheet-title" }, "Why this card"),
    el("p", { class: "sheet-meta fb-title" }, el("span", {}, it.title)),
    el("ul", { class: "why-list" }, parts.map((p) => el("li", {}, el("b", {}, p.s), el("span", {}, p.l)))),
    sc ? el("div", {}, el("div", { class: "ctl-label" }, "The paper’s score"),
      el("dl", { class: "facts small why-score" },
        row("Freshness", `× ${n2(sc.fresh)}`, `halves every ${plural(T.rank.fresh, "day")}`),
        row("Evidence", `+ ${n2(sc.parts.evidence)}`), row("Study size", `+ ${n2(sc.parts.size)}`),
        row("Labeled conclusion", `+ ${n2(sc.parts.concl)}`), row("Your organ systems", `+ ${n2(sc.parts.systems)}`),
        row("Your ratings", t ? `× ${n2(Math.pow(1.5, t))}` : "none", t ? `(${t > 0 ? "+" : ""}${n2(t)})` : null),
        row("Score", n2(sc.score * Math.pow(1.5, t)))),
      el("p", { class: "fine" }, T.order === "ranked" || S.kind === "today"
        ? "Freshness × (1 + the rest), then your ratings. Weights are in Tune → Feed → Paper order."
        : "Papers is set to newest first, so the score doesn’t order this list (Tune → Feed → Paper order); Today still uses it.")) : null,
    !news || t ? el("p", { class: "fine" }, t === -Infinity ? "" : t ? `Your ratings add up to ${t > 0 ? "+" : ""}${n2(t)} for this card (kept within ±3): ${news ? "news moves up or down a few hours per point" : "each point moves a paper about a day in Newest first"}.` : "") : null,
    el("div", { class: "link-row" },
      el("button", { class: "act", onclick: () => openFeedback(it) }, icon(ICONS.react), "Rate"),
      el("button", { class: "act", onclick: () => { closeSheet(); switchTab("tune"); setPane("interests", "tune-taste"); } }, "Tune")));
}

// ── pictures ───────────────────────────────────────────────────────────────
const figSrc = (fig) => (fig && /^figs\/PMC\d{1,10}\.webp$/.test(String(fig.src || "")) ? `data/${fig.src}` : null);
function figureEl(it) {
  if (!T.pictures || !figSrc(it.fig)) return null;
  const btn = el("button", { class: "fig", "aria-label": `${it.fig.n || "Figure"} from the paper. Opens with its caption.`, onclick: () => openFigure(it) });
  const img = el("img", { src: figSrc(it.fig), alt: "", loading: "lazy", decoding: "async", width: it.fig.w, height: it.fig.h });
  img.addEventListener("error", () => { const card = btn.closest(".card"); btn.remove(); card?.classList.remove("has-fig"); if (card) fitCard(card); }, { once: true });
  btn.append(img, el("span", { class: "fig-credit" }, `${it.fig.n || "Figure"} · ${it.fig.lic}`));
  return btn;
}
function openFigure(it) {
  const f = it.fig;
  if (!figSrc(f)) return;
  const year = (it.epub || it.ppub || it.added || "").slice(0, 4);
  const au = it.cite?.au?.length ? `${it.cite.au[0]}${it.cite.au.length > 1 || it.cite.etal ? " et al" : ""}` : (it.authors || "").replace(/,.*$/, " et al");
  openSheet(
    el("h2", { id: "sheet-title" }, f.n || "Figure"),
    el("a", { class: "fig-full", href: figSrc(f), target: "_blank", rel: "noopener", "aria-label": "Open the picture on its own, to zoom" },
      el("img", { src: figSrc(f), alt: f.cap ? `${f.n}: ${f.cap.slice(0, 200)}` : `${f.n} from the paper`, width: f.w, height: f.h })),
    f.cap ? el("p", { class: "fig-cap" }, f.cap) : null,
    el("p", { class: "fine" }, `From ${au ? `${au}, ` : ""}“${it.title}” ${it.journal}${year ? `, ${year}` : ""}. Licensed under `,
      el("a", { href: safeUrl(f.lu), target: "_blank", rel: "noopener" }, f.lic), ". Resized for this app; the article has the original."),
    el("div", { class: "link-row" },
      el("button", { class: "act", onclick: () => openAbstract(it) }, "Abstract"),
      pmcUrl(it.pmcid) ? el("a", { class: "act", href: pmcUrl(it.pmcid), target: "_blank", rel: "noopener" }, "Full article") : null,
      el("a", { class: "act", href: figSrc(f), target: "_blank", rel: "noopener" }, "Zoom")));
}

// ── the classic of the day ─────────────────────────────────────────────────
function citesText(it) {
  const c = it.cites || {};
  if (!c.n) return "";
  return `${it.classic ? "Classic: " : ""}cited ${plural(c.n, "time")}${c.cpy ? `, about ${Math.round(c.cpy).toLocaleString()} a year` : ""}${c.rcr != null ? `; Relative Citation Ratio ${c.rcr}` : ""}. Source: NIH iCite.`;
}
function classicLine(it) {
  const c = it.cites || {};
  return el("div", { class: "impact" }, el("b", {}, `${c.year || (it.epub || it.ppub || "").slice(0, 4)}`),
    c.n ? ` · cited ${plural(c.n, "time")}` : null, c.cpy ? `, about ${Math.round(c.cpy).toLocaleString()} a year` : null);
}
function classicToday() {
  const L = S.library;
  if (!L?.classics || !L.papers) return null;
  const d = localDay();
  const cd = store.get("classicDay", null);
  const card = (p) => ({ ...L.papers[p], type: "paper", classic: true });
  if (cd?.d === d && L.papers[cd.pmid] && !hiddenByTaste(L.papers[cd.pmid])) return card(cd.pmid);
  const areas = Object.entries(L.classics).filter(([a, ids]) => (T.areas[a] ?? 2) > 0 && ids?.length);
  if (!areas.length) return null;
  const n = Math.floor(Date.parse(`${d}T12:00:00`) / 864e5);
  const wheel = areas.flatMap(([a]) => Array(Math.max(1, Math.round(T.areas[a] ?? 2))).fill(a));         // areas you weight more come round more often
  const area = wheel[n % wheel.length];
  let hist = store.get("classicHist", {});
  if (!hist || typeof hist !== "object") hist = {};
  const ids = L.classics[area].filter((p) => L.papers[p] && !hiddenByTaste(L.papers[p]));
  let pool = ids.filter((p) => !hist[p]);
  if (!pool.length) {                                   // every one shown: start the area again
    ids.forEach((p) => delete hist[p]);
    pool = ids;
  }
  if (!pool.length) return null;
  const pick = pool[n % Math.min(pool.length, 8)];      // the best few, in a different order each round
  hist[pick] = d;
  store.set("classicHist", hist);
  store.set("classicDay", { d, pmid: pick });
  return card(pick);
}

// ── Alerts: rare, pinned at the top of Everything and Today for a week ─────
// FDA actions on radiopharmaceuticals and imaging agents and guideline changes (news job: two
// outlets or a primary source), and new guidelines straight from PubMed (papers job).
function activeAlerts() {
  const cut = Date.now() - ((T.alertDays || 7) + 0.5) * 864e5;
  const seen = new Set();
  return [...(S.feed?.alerts || []), ...(S.news?.alerts || []), ...(typeof watchAlerts === "function" ? watchAlerts() : [])]
    .filter((a) => a?.id && a.title && !seen.has(a.id) && seen.add(a.id) && T.alerts?.[a.group] !== false && Date.parse(a.date) >= cut
      && !(typeof alertMuted === "function" && alertMuted(a)))
    .sort((a, b) => (a.date < b.date ? 1 : -1));
}
function alertCards() {
  const live = activeAlerts().filter((a) => !isCleared(`alert:${a.id}`));
  const rules = new Set(), shown = [];
  for (const a of live) {                      // at most two (Tune → Today → Alerts), and not two of one kind unless you say so
    if (shown.length >= T.alertMax) break;
    if (rules.has(a.rule) && !T.alertTwo) continue;
    rules.add(a.rule);
    shown.push(a);
  }
  const more = live.length - shown.length;
  return shown.map((a, i) => {
    const m = i === shown.length - 1 ? more : 0;
    return { type: "alert", key: `alert:${a.id}`, sig: `${a.id}|${(a.sources || []).length}|${m}`, a, more: m };
  });
}
const outletsText = (s = []) => { s = s.map(srcName); return s.length <= 2 ? s.join(" and ") : `${s.slice(0, 2).join(", ")} and ${plural(s.length - 2, "more outlet")}`; };
// a guideline carries the day PubMed listed it, not a time: count whole days, not hours since midnight UTC
function alertWhen(a) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(a.date || "")) return agoShort(a.date);
  const [y, m, d] = a.date.split("-").map(Number);
  const days = Math.round((Date.parse(`${localDay()}T12:00:00`) - new Date(y, m - 1, d, 12).getTime()) / 864e5);
  return days <= 0 ? "today" : `${days} d`;
}
function alertSrc(a) {
  if (a.via === "watch") return [a.ev.what, typeof wSub === "function" ? wSub(a.ev) : a.ev.sub].filter(Boolean).join(" · ");
  if (a.via === "pubmed") return `${a.journal} · from PubMed`;
  const n = indepOf(a);
  return outletsText(a.sources) + (n < (a.sources || []).length ? ` (${n} independent)` : "");
}
function alertOpen(a) {
  if (a.via === "watch") { openWatchEvent(a.ev); return; }
  if (a.via === "pubmed") {
    const p = (S.feed?.items || []).find((x) => x.pmid === a.pmid) || a.card;
    if (p) openAbstract({ ...p, type: "paper" });
    return;
  }
  const byId = Object.fromEntries((S.news?.items || []).map((i) => [i.id, i]));
  const items = (a.items || []).filter((id) => byId[id]);
  if (items.length > 1) openStory({ title: a.title, sources: a.sources, date: a.updated || a.date, items }, byId);
  else { const u = safeUrl(a.link || byId[items[0]]?.link || ""); if (u && u !== "#") window.open(u, "_blank", "noopener"); }
}
function alertCardEl(it) {
  const a = it.a;
  const what = a.via === "watch" ? (WATCH_KINDS[a.ev.kind] || "Watch") : a.via === "pubmed" ? "New guideline" : a.rule === "fda" ? "FDA action" : "Guideline change";
  const src = alertSrc(a);
  return el("article", { class: "card brief-card alert-card", "data-key": it.key, "data-group": a.group },
    el("div", { class: "card-meta" }, el("span", { class: "card-journal alert-label" }, a.label), el("span", {}, what),
      el("span", { class: "spacer" }), el("span", {}, alertWhen(a))),
    el("h2", { class: "card-title" }, el("a", { class: "head-link", href: a.via === "pubmed" ? pubmedUrl(a.pmid) : safeUrl(a.link || ""),
      onclick: (e) => { e.preventDefault(); alertOpen(a); } }, a.title)),
    src.length > 72 || it.more ? el("p", { class: "alert-src" }, src) : null,
    footEl(src.length > 72 || it.more ? null : el("span", {}, src),                    // short: beside the buttons
      it.more ? txtBtn(`${it.more} more`, { "aria-label": `${plural(it.more, "more alert")} this week`, onclick: openAlerts }) : null,
      icBtn(a.via === "watch" || a.via === "pubmed" ? ICONS.abstract : ICONS.read,
        a.via === "watch" ? "Details" : a.via === "pubmed" ? "Abstract" : (a.items || []).length > 1 ? `All ${a.sources.length} outlets` : "Read", { onclick: () => alertOpen(a) }),
      icBtn(ICONS.react, "Rate alerts like this", { onclick: () => rateAlert(a) }),
      icBtn(ICONS.close, "Dismiss", { onclick: (e) => clearCard(e.currentTarget.closest(".card"), it) })));
}
function openAlerts() {
  const all = activeAlerts();
  openSheet(
    el("h2", { id: "sheet-title" }, "This week’s alerts"),
    el("p", { class: "sheet-meta" }, el("span", {}, "FDA actions on imaging agents, radiopharmaceuticals and heart valves, guideline changes, Phase 3 trial results and final federal rules. Each stays a week.")),
    all.length ? el("ul", { class: "rows" }, all.map((a) => el("li", { class: "news-item" },
      el("button", { class: "alert-row", onclick: () => alertOpen(a) },
        el("span", { class: "news-src" }, el("b", {}, a.label), el("span", {}, alertWhen(a)), isCleared(`alert:${a.id}`) ? el("span", {}, "dismissed") : null),
        el("span", { class: "news-title" }, a.title),
        el("span", { class: "alert-src" }, alertSrc(a))))))
      : el("p", { class: "fine" }, "None this week. Most weeks have none: they’re meant to be rare."),
    el("p", { class: "fine" }, "Tap Rate on an alert to hide alerts like it, or choose which kinds in Tune → Today → Alerts."));
}

// ── Outside your areas: one paper a day from the big general journals ─────
// The weekly Most important job keeps the recent papers in NEJM, Lancet, JAMA, BMJ and the like
// that your area searches didn't find, ranked by early citations and design. Each shows once.
function wideToday() {
  const I = S.important;
  if (!I?.wide?.length || !I.papers) return null;
  const d = localDay();
  const mute = mutedRe();
  const ok = (p) => I.papers[p] && !hiddenByTaste({ ...I.papers[p], type: "paper" }) && !isCleared(p) && !mutedHit(I.papers[p], mute);
  const card = (p) => ({ ...I.papers[p], type: "paper", _wide: true });
  const wd = store.get("wideDay", null);
  if (wd?.d === d) return I.papers[wd.pmid] && ok(wd.pmid) ? card(wd.pmid) : null;    // one a day: clearing it doesn't bring another
  let hist = store.get("wideHist", {});
  if (!hist || typeof hist !== "object" || Array.isArray(hist)) hist = {};
  const cut = localDay(daysAgo(365));
  for (const [p, day] of Object.entries(hist)) if (typeof day !== "string" || day < cut) delete hist[p];
  const pick = I.wide.find((p) => ok(p) && !hist[p] && !S.saved[p]);
  if (!pick) return null;                     // all shown: next week's list brings new ones
  hist[pick] = d;
  store.set("wideHist", hist);
  store.set("wideDay", { d, pmid: pick });
  return card(pick);
}
function wideLine(it) {
  const w = it.wide || {};
  const age = Math.max(1, Math.round(w.age || 1));
  return el("div", { class: "impact" }, el("b", {}, w.cites ? `Cited ${plural(w.cites, "time")}` : "Just out"),
    ` in ${plural(age, "month")}`, w.clin ? `, ${w.clin} by clinical papers` : null, " · NIH iCite");
}

// ── Foundations ────────────────────────────────────────────────────────────
let fdRead = store.get("fdRead", null);
if (!fdRead || typeof fdRead !== "object" || Array.isArray(fdRead)) fdRead = {};
const fdMeta = (pmid) => S.library?.foundations?.meta?.[pmid] || null;
const fdGroupName = (g) => S.library?.foundations?.groups?.find((x) => x.id === g)?.name || g;
// the parts (body imaging, then nuclear medicine, then cardiac CT), and the part a paper is in
const fdParts = () => (S.library?.foundations?.parts || []).filter((p) => S.library.foundations.groups.some((g) => g.part === p.id));
const fdPartName = (pmid) => { const g = S.library?.foundations?.groups?.find((x) => x.items.includes(pmid)); return fdParts().length > 1 ? fdParts().find((p) => p.id === g?.part)?.name || "" : ""; };
function fdState() {
  const F = S.library?.foundations;
  if (!F?.groups?.length) return null;
  const all = F.groups.flatMap((g) => g.items).filter((p) => S.library.papers[p]);
  const read = all.filter((p) => fdRead[p]).length;
  const next = all.find((p) => !fdRead[p]) || null;
  return { all, read, next, total: all.length };
}
function setRead(pmid, on) {
  if (on) fdRead[pmid] = localDay(); else delete fdRead[pmid];
  store.set("fdRead", fdRead);
  const st = fdState();
  if (on && st) toast(st.read === st.total ? "Foundations complete. Well done." : `${st.read} of ${st.total} read`);
}
function fdReadBtn(pmid) {
  const b = el("button", { class: "act", "aria-pressed": String(!!fdRead[pmid]), onclick: () => {
    setRead(pmid, !fdRead[pmid]);
    b.setAttribute("aria-pressed", String(!!fdRead[pmid]));
    b.replaceChildren(icon(ICONS.check), fdRead[pmid] ? "Read" : "Mark read");
    if (S.overlay === "fd") drawFoundations();
  } }, icon(ICONS.check), fdRead[pmid] ? "Read" : "Mark read");
  return b;
}
function progressEl(read, total) {
  return el("span", { class: "progress", role: "img", "aria-label": `${read} of ${total} read` },
    el("i", { style: `width:${total ? Math.round((read / total) * 100) : 0}%` }));
}
function fdEntryEl() {
  const st = fdState();
  if (!st) return null;
  const F = S.library.foundations;
  const next = st.next ? fdMeta(st.next) : null;
  return el("button", { class: "fd-entry", onclick: openFoundations },
    el("span", { class: "fd-entry-h" }, el("b", {}, F.title || "Foundations"), el("span", {}, `${st.read} of ${st.total} read`)),
    progressEl(st.read, st.total),
    el("span", { class: "fd-entry-next" }, next ? `Next: ${next.label}${fdPartName(st.next) ? ` · ${fdPartName(st.next)}` : ""}` : "All read. Revisit any of them."));
}
function openFoundations() {
  $("#topic-title").textContent = S.library?.foundations?.title || "Foundations";
  S.overlay = "fd";
  drawFoundations();
  const ov = $("#topic");
  if (!ov.classList.contains("open")) topicOpener = document.activeElement;
  ov.classList.add("open");
  ov.setAttribute("aria-hidden", "false");
  setInert();
  $("#topic-back").focus({ preventScroll: true });
}
function drawFoundations() {
  const L = S.library, F = L?.foundations, st = fdState();
  const body = $("#topic-body");
  if (!F || !st) { body.replaceChildren(el("p", { class: "nothing" }, "Foundations arrive with the next monthly update.")); return; }
  const keep = body.scrollTop;
  const rowEl = (p) => {
    const c = L.papers[p], m = F.meta[p] || {};
    const read = !!fdRead[p];
    const year = (c.epub || c.ppub || "").slice(0, 4) || c.cites?.year || "";
    return el("li", { class: "fd-row" + (read ? " read" : "") },
      el("button", { class: "fd-check", role: "checkbox", "aria-checked": String(read), "aria-label": `${m.label}: ${read ? "read" : "not read yet"}`,
        onclick: () => { setRead(p, !read); drawFoundations(); } }, read ? icon(ICONS.check) : null),
      el("button", { class: "fd-open", onclick: () => openAbstract({ ...c, type: "paper" }) },
        el("b", {}, m.label || c.title),
        el("span", { class: "fd-why" }, m.why || ""),
        el("span", { class: "fd-src" }, [c.journal, year, c.cites?.n ? `${c.cites.n.toLocaleString()} citations` : null].filter(Boolean).join(" · "))));
  };
  body.replaceChildren(el("div", { class: "fd-page" },
    el("p", { class: "lede small" }, F.about || ""),
    el("div", { class: "fd-total" }, el("b", {}, `${st.read} of ${st.total} read`), progressEl(st.read, st.total)),
    (fdParts().length > 1 ? fdParts() : [{ id: null }]).map((part) => {
      const gs = F.groups.filter((g) => part.id == null || g.part === part.id);
      const all = gs.flatMap((g) => g.items.filter((p) => L.papers[p])), read = all.filter((p) => fdRead[p]).length;
      return [part.id != null ? el("div", { class: "fd-part" }, el("h2", {}, part.name, el("span", { class: "fd-count" }, `${read} of ${all.length}`)), progressEl(read, all.length)) : null,
        gs.map((g) => {
          const items = g.items.filter((p) => L.papers[p]);
          const done = items.filter((p) => fdRead[p]).length;
          return el("section", { class: "sect" },
            el("h2", {}, g.name, el("span", { class: "fd-count" }, `${done} of ${items.length}`)),
            el("ul", { class: "rows fd-list" }, items.map(rowEl)));
        })];
    }),
    el("p", { class: "fine" }, "Chosen for how often they’re cited and used in practice (NIH iCite). Tap one for its abstract and links; tap the circle to mark it read. Progress stays on this phone. The list lives in config/foundations.yaml on GitHub.")));
  body.scrollTop = keep;
}

// ── weather: from the National Weather Service (NOAA) ──────────────────────
// The phone asks api.weather.gov itself (public domain, no key, open to web pages), keeps the last
// forecast for when it's offline, and shows today and tomorrow under the chips: for Reno (home, which
// Near Reno always is), or another U.S. place you pick from the arrow on the strip.
const WX = { place: "Reno, NV", short: "Reno", grid: "REV/45,106", lat: 39.5296, lon: -119.8138 };
const NWS_FC = /^https:\/\/api\.weather\.gov\/gridpoints\/[A-Z]{3}\/\d+,\d+\/forecast$/;
const WX_HOME = { name: WX.place, short: WX.short, lat: WX.lat, lon: WX.lon, url: `https://api.weather.gov/gridpoints/${WX.grid}/forecast` };
// the place you picked, and the last few, are kept on this phone only (not in backups or settings)
const wxPlaceOk = (d) => d && typeof d.name === "string" && Number.isFinite(d.lat) && Number.isFinite(d.lon) && Math.abs(d.lat) <= 90
  && Math.abs(d.lon) <= 180 && NWS_FC.test(d.url || "");
const wxPlaceClean = (d) => ({ name: d.name.slice(0, 60), short: String(d.short || d.name).slice(0, 28), lat: d.lat, lon: d.lon, url: d.url });
let wxAway = wxPlaceOk(store.get("wxLoc", null)) ? wxPlaceClean(store.get("wxLoc", null)) : null;      // null: home
const wxHere = () => wxAway || WX_HOME;
const wxPage = (p = wxHere()) => `https://forecast.weather.gov/MapClick.php?lat=${p.lat}&lon=${p.lon}`;
let wxData = store.get("wx", null);
if (!wxData || typeof wxData !== "object" || !Array.isArray(wxData.periods)) wxData = null;
const wxFresh = () => !!wxData && (wxData.url || WX_HOME.url) === wxHere().url;       // a forecast for the place shown
let wxBusy = false;
async function wxRefresh(maxAgeMin = 30) {
  if (!T.weather || wxBusy) { renderWx(); return; }
  if (wxFresh() && wxData?.at && Date.now() - wxData.at < maxAgeMin * 60e3) { renderWx(); return; }
  wxBusy = true;
  if (!wxFresh()) renderWx();                      // a new place: say it's coming
  const url = wxHere().url;
  try {
    const r = await fetch(url, { headers: { Accept: "application/geo+json" }, cache: "no-cache", referrerPolicy: "no-referrer" });
    if (!r.ok) throw new Error(`NWS ${r.status}`);
    const d = await r.json();
    const iso = (v) => (typeof v === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$/.test(v) ? v : null);
    const periods = (d?.properties?.periods || []).slice(0, 8).map((p) => ({
      n: String(p.name || "").slice(0, 40), s: iso(p.startTime), e: iso(p.endTime), day: !!p.isDaytime,
      t: Number.isFinite(p.temperature) ? Math.round(p.temperature) : null, sf: String(p.shortForecast || "").slice(0, 90),
      pop: Number.isFinite(p.probabilityOfPrecipitation?.value) ? p.probabilityOfPrecipitation.value : null,
      df: String(p.detailedForecast || "").slice(0, 500) })).filter((p) => p.s && p.e && p.t != null);
    if (!periods.length) throw new Error("no forecast");
    if (url !== wxHere().url) return;              // you picked another place meanwhile
    wxData = { at: Date.now(), url, up: String(d.properties.updateTime || d.properties.generatedAt || "").slice(0, 30), periods };
    store.set("wx", wxData);
  } catch { /* offline or the NWS busy: keep the last forecast */ }
  finally { wxBusy = false; }
  renderWx();
}
// the forecast's own clock (Reno time): a date string for "now", from the periods' UTC offset
function wxDate(offset, plusDays = 0) {
  const m = /^([+-])(\d\d):(\d\d)$/.exec(offset || "");
  const mins = m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
  return new Date(Date.now() + mins * 60e3 + plusDays * 864e5).toISOString().slice(0, 10);
}
function wxDays() {
  const left = (wxFresh() ? wxData.periods : []).filter((p) => Date.parse(p.e) > Date.now());
  if (!left.length) return null;
  const off = left[0].s.slice(19), today = wxDate(off), tom = wxDate(off, 1);
  const day = (d) => left.find((p) => p.day && p.s.slice(0, 10) === d);
  const night = (d) => left.find((p) => !p.day && p.s.slice(0, 10) === d && Number(p.s.slice(11, 13)) >= 12);
  const dow = new Date(`${tom}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
  return [{ label: "Today", hi: day(today), lo: night(today) }, { label: dow, hi: day(tom), lo: night(tom) }]
    .filter((x) => x.hi || x.lo);
}
const WX_ICONS = {
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6"/>',
  moon: '<path d="M19.5 14.5A7.5 7.5 0 0 1 9.5 4.5a7.5 7.5 0 1 0 10 10z"/>',
  cloud: '<path d="M7 18.5h10.2a3.8 3.8 0 0 0 .4-7.6 5.6 5.6 0 0 0-10.9-1.3A4.5 4.5 0 0 0 7 18.5z"/>',
  partly: '<path d="M8 3.5v1.6M3.5 8h1.6M4.9 4.9l1.1 1.1M11.1 4.9 10 6"/><path d="M5.6 10.6A3 3 0 1 1 10.4 7"/><path d="M9 19.5h8.6a3.2 3.2 0 0 0 .3-6.4 4.7 4.7 0 0 0-9.1-1A3.7 3.7 0 0 0 9 19.5z"/>',
  partlyNight: '<path d="M10.8 4.6A4 4 0 0 0 5.4 10a4 4 0 0 0 5.4-5.4z"/><path d="M9 19.5h8.6a3.2 3.2 0 0 0 .3-6.4 4.7 4.7 0 0 0-9.1-1A3.7 3.7 0 0 0 9 19.5z"/>',
  rain: '<path d="M7 14.5h10.2a3.6 3.6 0 0 0 .4-7.2 5.4 5.4 0 0 0-10.5-1.2A4.2 4.2 0 0 0 7 14.5z"/><path d="M8.5 17.5l-1 2.5M12.5 17.5l-1 2.5M16.5 17.5l-1 2.5"/>',
  snow: '<path d="M7 14.5h10.2a3.6 3.6 0 0 0 .4-7.2 5.4 5.4 0 0 0-10.5-1.2A4.2 4.2 0 0 0 7 14.5z"/><path d="M8 18.5h.01M12 20h.01M16 18.5h.01M10 21.5h.01M14 21.5h.01"/>',
  storm: '<path d="M7 14.5h10.2a3.6 3.6 0 0 0 .4-7.2 5.4 5.4 0 0 0-10.5-1.2A4.2 4.2 0 0 0 7 14.5z"/><path d="M12.5 15.5l-2 3.5h3l-2 3.5"/>',
  fog: '<path d="M4 9h16M6 13h12M4 17h16"/>',
  wind: '<path d="M3 9h11a2.5 2.5 0 1 0-2.5-2.5M3 13h15a2.5 2.5 0 1 1-2.5 2.5M3 17h8"/>',
};
function wxKind(sf, day) {
  const s = String(sf || "").toLowerCase();
  if (/thunder|t-storm/.test(s)) return "storm";
  if (/snow|flurr|sleet|blizzard|freezing|ice/.test(s)) return "snow";
  if (/rain|shower|drizzle/.test(s)) return "rain";
  if (/fog|haze|smoke|dust/.test(s)) return "fog";
  if (/mostly cloudy|^cloudy|overcast/.test(s)) return "cloud";
  if (/partly|mostly sunny|mostly clear/.test(s)) return day ? "partly" : "partlyNight";
  if (/sunny|clear|fair/.test(s)) return day ? "sun" : "moon";
  if (/wind|breezy|blustery|gust/.test(s)) return "wind";
  return "cloud";
}
const wxIcon = (p) => {
  const k = wxKind(p.sf, p.day);
  return icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" class="wx-i wx-${k}">${WX_ICONS[k]}</svg>`);
};
function renderWx() {
  const box = $("#wx");
  if (!box) return;
  const days = T.weather && S.tab === "feed" ? wxDays() : null;
  const was = !box.hidden;
  const here = wxHere();
  if (!T.weather || S.tab !== "feed") { box.hidden = true; box.replaceChildren(); }
  else {
    const rain = (x) => Math.max(x.hi?.pop ?? 0, x.lo?.pop ?? 0);
    const air = typeof airNow === "function" ? airNow() : null;
    box.hidden = false;
    // the forecast (and the air) opens the forecast; the arrow picks the place, and names it when it isn't home
    // what VoiceOver says starts with what's on screen (Voice Control finds it by those words): "Tonight" for a
    // day with only its night left, and the words shown while there's no forecast
    const dayName = (x) => (x.hi ? x.label : x.label === "Today" ? "Tonight" : x.label);
    const wait = wxBusy ? "Getting the forecast…" : "No forecast yet";
    box.replaceChildren(el("button", { class: "wx-main", onclick: openWx,
      "aria-label": (days?.length ? days.map((x) => `${dayName(x)}: ${[x.hi ? `high ${x.hi.t}°, ${x.hi.sf}` : "", x.lo ? `low ${x.lo.t}°` : ""].filter(Boolean).join(", ")}`).join("; ") : wait)
        + `${air ? `; air quality index ${air.aqi}, ${aqiCat(air.aqi)[1]}` : ""}. ${here.name}. Opens the forecast.` },
      days?.length ? days.map((x) => el("span", { class: "wx-day" }, wxIcon(x.hi || x.lo),
        el("b", {}, dayName(x)),
        x.hi ? el("span", { class: "wx-hi" }, `${x.hi.t}°`) : null,
        x.lo ? el("span", { class: "wx-lo" }, `${x.hi ? "/ " : ""}${x.lo.t}°`) : null,
        rain(x) >= 30 ? el("span", { class: "wx-pop" }, `${rain(x)}%`) : null))
        : el("span", { class: "wx-wait" }, wait),
      air ? aqiChip(air.aqi, true) : null),
    el("button", { class: "wx-loc" + (wxAway ? " away" : ""), onclick: openWxPlace, "aria-label": `Weather for ${here.name}. Change the place.`, title: here.name },
      icon(ICONS.locate), wxAway ? el("span", {}, here.short) : null));
    fitWx(box.firstChild);
  }
  if (was !== !box.hidden) requestAnimationFrame(fitAll);
}
// a narrow screen, or a place's name beside the arrow: tighter spacing, then tomorrow without its low, then no
// rain chance, so the air reading always shows
function fitWx(main) {
  if (!main?.clientWidth) return;
  main.classList.remove("tight", "tighter", "tightest");
  for (const c of ["tight", "tighter", "tightest"]) if (main.scrollWidth > main.clientWidth + 1) main.classList.add(c);
}
function openWx() {
  const here = wxHere();
  const left = (wxFresh() ? wxData.periods : []).filter((p) => Date.parse(p.e) > Date.now()).slice(0, 5);
  const fetched = wxFresh() && wxData?.at ? ago(new Date(wxData.at).toISOString()) : "";
  openSheet(
    el("h2", { id: "sheet-title" }, `${here.name} weather`),
    el("ul", { class: "rows wx-list" }, left.map((p) => el("li", { class: "row wx-row" },
      el("div", { class: "wx-row-h" }, wxIcon(p), el("b", {}, p.n), el("span", { class: p.day ? "wx-hi" : "wx-lo" }, `${p.day ? "High" : "Low"} ${p.t}°`),
        p.pop >= 10 ? el("span", { class: "wx-pop" }, `${p.pop}% chance of rain or snow`) : null),
      el("p", {}, p.df || p.sf)))),
    typeof airLine === "function" ? airLine() : null,
    wxTextRows(),
    el("p", { class: "fine" }, `National Weather Service forecast for ${here.name}${wxFresh() && wxData?.up ? `, issued ${new Date(wxData.up).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" })}` : ""}${fetched ? `; checked ${fetched}` : ""}.`),
    el("div", { class: "link-row" },
      el("a", { class: "act", href: wxPage(), target: "_blank", rel: "noopener" }, "Full forecast at weather.gov"),
      el("button", { class: "act", onclick: () => { closeSheet(); openWxPlace(); } }, icon(ICONS.locate), "Change place"),
      el("button", { class: "act", onclick: () => { closeSheet(); switchTab("tune"); setPane("reading", "tune-weather"); } }, "Weather settings")));
}

// ── the forecasters' own words: NWS text products, a tap away in the weather sheet ──
// From the office that makes the forecast shown: the Area Forecast Discussion (AFD: the reasoning behind
// the forecast and how sure the forecasters are), the Hazardous Weather Outlook (HWO: hazards over the next
// seven days, before any warning) and the Fire Weather Planning Forecast (FWF: its discussion and
// headlines). For Reno's office also the Lake Recreation Forecast (REC: Lake Tahoe and Pyramid Lake at lake
// level) and the airport's Daily Climate Report (CLI RNO: yesterday against normal and record). All public
// domain. The phone asks api.weather.gov when the weather sheet opens; only the office's or station's code
// goes with it. The last copies are kept on this phone for offline (not in backups).
const WX_PROD = { AFD: "Forecast discussion", HWO: "Hazards this week", REC: "Lake Tahoe & Pyramid Lake", FWF: "Fire weather",
  CLI: "Yesterday at Reno airport" };
const wxOffice = (p = wxHere()) => (/\/gridpoints\/([A-Z]{3})\//.exec(p.url || "") || [])[1] || "REV";
let wxText = store.get("wxText", null);
if (!wxText || typeof wxText !== "object" || Array.isArray(wxText)) wxText = {};
const wxTextBusy = {};
function wxTextGet(type, where, maxAgeMin = 30) {
  const key = `${type}:${where}`, have = wxText[key];
  if (have && Date.now() - have.at < maxAgeMin * 60e3) return Promise.resolve(have);
  if (wxTextBusy[key]) return wxTextBusy[key];
  const opt = { headers: { Accept: "application/ld+json" }, cache: "no-cache", referrerPolicy: "no-referrer" };
  const save = () => {
    const keep = Object.entries(wxText).sort((a, b) => b[1].at - a[1].at).slice(0, 10);
    wxText = Object.fromEntries(keep);
    store.set("wxText", wxText);
  };
  return (wxTextBusy[key] = (async () => {
    try {
      const r = await fetch(`https://api.weather.gov/products/types/${type}/locations/${where}`, opt);
      if (!r.ok) throw new Error(`NWS ${r.status}`);
      const top = ((await r.json())?.["@graph"] || [])[0] || {};
      const id = String(top.id || "");
      if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) throw new Error("none");
      if (have && have.id === id) { have.at = Date.now(); save(); return have; }      // nothing newer
      const r2 = await fetch(`https://api.weather.gov/products/${id}`, opt);
      if (!r2.ok) throw new Error(`NWS ${r2.status}`);
      const p = await r2.json();
      const text = String(p?.productText || "").replace(/\r/g, "").slice(0, 40000);
      if (!text.trim()) throw new Error("empty");
      wxText[key] = { at: Date.now(), id, issued: String(p.issuanceTime || top.issuanceTime || "").slice(0, 30), text };
      save();
      return wxText[key];
    } catch { return have ? { ...have, stale: true } : null; }
    finally { delete wxTextBusy[key]; }
  })());
}
// NWS text runs in wrapped lines; bullets start with * or -. → paragraphs and bullet lists
function wxBlocks(lines) {
  const out = [];
  let cur = null;
  for (const raw of [...lines, ""]) {
    const line = raw.trimEnd();
    if (!line.trim()) { cur = null; continue; }
    const m = /^\s*[*-]\s+(.*)$/.exec(line);
    if (m) {
      if (!cur || cur.t !== "ul") { cur = { t: "ul", items: [] }; out.push(cur); }
      cur.items.push(m[1].trim());
    } else if (cur?.t === "ul") cur.items[cur.items.length - 1] += ` ${line.trim()}`;     // a bullet runs to the blank line
    else if (cur?.t === "p") cur.text += ` ${line.trim()}`;
    else { cur = { t: "p", text: line.trim() }; out.push(cur); }
  }
  // a forecaster's initials or name closing a section ("JCM", "-McKellar", "Brong/Hohmann")
  return out.filter((b) => !(b.t === "p" && /^-?[A-Za-z]{2,15}(?:\s*\/\s*[A-Za-z]{2,15})*$/.test(b.text)));
}
const WX_CASE = /\b(?:am|pm|[pmce][sd]t|nws|i-80|us-50|sr-\d+)\b/gi;
function wxSentence(s) {
  if (/[a-z]/.test(s)) return s;                                  // already mixed case
  const t = s.toLowerCase().replace(WX_CASE, (w) => w.toUpperCase())
    .replace(/\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december|lake tahoe|pyramid lake|tahoe|reno|sierra|nevada|california|mono|lassen|plumas|alpine|washoe|carson|truckee|mineral|lyon|douglas|churchill|pershing)\b/g,
      (w) => w.replace(/\b\w/g, (c) => c.toUpperCase()));
  return t.charAt(0).toUpperCase() + t.slice(1);
}
const wxHead = (h) => (/watches|warnings|advisories/i.test(h) ? "Watches, warnings and advisories"
  : wxSentence(h.replace(/\s*\/\s*/g, ", ")).replace(/^\w/, (c) => c.toUpperCase()));
const WX_ZONE_LINE = /^[A-Z]{2}Z\d{3}.*-\s*$/;
const WX_TIME_LINE = /^\d{3,4} [AP]M [A-Z]{3} /;
// a product's ".HEADING..." sections, up to its zone-by-zone part (the fire weather tables)
function wxSections(lines) {
  const sections = [];
  let sec = null;
  for (const line of lines) {
    if (WX_ZONE_LINE.test(line.trim())) break;
    const h = /^\.([A-Z][A-Z0-9 /&,'()-]{1,60}?)\.\.\.\s*(.*)$/.exec(line);
    if (h) {
      const rest = h[2].trim();
      // ".SHORT TERM...(Tonight through Wednesday)" and ".DAY ONE...Today and Tonight."
      const sub = /^\((.{2,60})\)$/.exec(rest) || (/^DAYS? /.test(h[1]) && rest.length < 60 && /\.$/.test(rest) ? [rest, rest.slice(0, -1)] : null);
      sec = { head: wxHead(h[1].trim()) + (sub ? ` (${sub[1]})` : ""), raw: rest && !sub ? [rest] : [] };
      sections.push(sec);
      continue;
    }
    if (/^&&\s*$/.test(line)) { sec = null; continue; }
    if (sec) sec.raw.push(line.replace(/\b[A-Z]{2}Z\d{3}(?:[->]\d{3})*\.?/g, "").replace(/^([A-Z]{2})\.\.\./, "$1: ").replace(/\s+$/, ""));
  }
  return sections.map((s) => ({ head: s.head, blocks: wxBlocks(s.raw) })).filter((s) => s.blocks.length);
}
// "...LAKE WIND ADVISORY IN EFFECT..." headlines at the start of a piece of text
function wxHeadlines(text) {
  const out = [];
  let body = String(text || "").replace(/\s+/g, " ").trim();
  while (body.startsWith("...")) {
    const end = body.indexOf("...", 3);
    if (end < 0) break;
    out.push(wxSentence(body.slice(3, end).trim()));
    body = body.slice(end + 3).trim();
  }
  return out;
}
// a discussion (AFD, or the fire weather forecast's opening) → { office, when, heads, sections }
function afdParse(text) {
  const t = String(text || "").split(/^\$\$\s*$/m)[0];
  const office = (/^National Weather Service (.+)$/m.exec(t) || [])[1]?.trim() || "";
  const when = (/^National Weather Service .+\n(\d{3,4} [AP]M [A-Z]{3} .+)$/m.exec(t) || [])[1]?.trim() || "";
  const lines = t.split("\n");
  const start = Math.max(0, lines.findIndex((l) => l.trim() === when) + 1);
  const rest = lines.slice(start);
  const first = rest.findIndex((l) => /^\.[A-Z]/.test(l) || WX_ZONE_LINE.test(l.trim()));
  const heads = wxHeadlines(rest.slice(0, first < 0 ? rest.length : first).join(" "));
  return { office, when, heads, sections: wxSections(rest) };
}
// the Hazardous Weather Outlook → { office, when, parts: [{ area, sections }] }, one part per group of zones
function hwoParse(text) {
  const t = String(text || "");
  const office = (/^National Weather Service (.+)$/m.exec(t) || [])[1]?.trim() || "";
  const when = (/^National Weather Service .+\n(\d{3,4} [AP]M [A-Z]{3} .+)$/m.exec(t) || [])[1]?.trim() || "";
  const parts = [];
  for (const seg of t.split(/^\$\$\s*$/m)) {
    const lines = seg.split("\n");
    const z = lines.findIndex((l) => WX_ZONE_LINE.test(l.trim()));
    if (z < 0) continue;
    const at = lines.findIndex((l, i) => i > z && WX_TIME_LINE.test(l.trim()));
    const body = lines.slice(at > 0 ? at + 1 : z + 1);
    const area = (/This Hazardous Weather Outlook is for (.+?)\.(?:\s|$)/i.exec(body.join(" ").replace(/\s+/g, " ")) || [])[1] || "";
    const sections = wxSections(body).filter((s) => !(/^Spotter/i.test(s.head)
      && s.blocks.every((b) => /not (?:expected|anticipated|requested|needed)/i.test(b.text || ""))));
    const sig = JSON.stringify(sections);
    if (sections.length && !parts.some((p) => JSON.stringify(p.sections) === sig)) parts.push({ area: wxSentence(area).replace(/^\w/, (c) => c.toUpperCase()), sections });
  }
  return { office, when, parts };
}
const WX_NONE = /no hazardous weather is (?:expected|anticipated)/i;
// the first hazard the outlook names, for the row: [when, what], or null when it names none
function hwoFirst(h) {
  for (const p of h.parts) for (const s of p.sections) {
    if (/^Spotter/i.test(s.head)) continue;
    const b = s.blocks.find((x) => !WX_NONE.test(x.t === "ul" ? x.items.join(" ") : x.text));
    if (b) return [s.head.replace(/^Days? (?:one|two through seven)\s*/i, "").replace(/^\((.*)\)$/, "$1"), b.t === "ul" ? b.items.join(" ") : b.text];
  }
  return null;
}
// the Lake Recreation Forecast → { note, lakes: [{ name, heads, periods: [{ n, t }], level }] }
function recParse(text) {
  const segs = String(text || "").split(/^\$\$\s*$/m);
  const lakes = [];
  const note = (/(Wave height forecasts[\s\S]*?)(?:\n\s*\n|$)/.exec(String(text || "")) || [])[1]?.replace(/\s+/g, " ").trim() || "";
  for (const seg of segs) {
    const lines = seg.split("\n");
    const z = lines.findIndex((l) => WX_ZONE_LINE.test(l.trim()));
    if (z < 0) continue;
    const name = (lines.slice(z + 1).find((l) => l.trim()) || "").trim().replace(/-$/, "").replace(/\s+at Lake Level$/i, "");
    const timeAt = lines.findIndex((l, i) => i > z + 1 && WX_TIME_LINE.test(l.trim()));
    let body = lines.slice(timeAt > 0 ? timeAt + 1 : z + 2).join(" ").replace(/\s+/g, " ").trim();
    const heads = wxHeadlines(body);
    while (body.startsWith("...")) { const end = body.indexOf("...", 3); if (end < 0) break; body = body.slice(end + 3).trim(); }
    let level = "";
    body = body.replace(/Lake Level for (.+?)\.{2,}\s*([\d.,]+)\s*feet\.?/i, (m, at, ft) => { level = `${ft} feet at ${at.trim().replace(/^.*?\bat\s+/i, "")}`; return ""; });
    const parts = body.split(/\.([A-Z][A-Z ]{2,30}?)\.\.\./).slice(1);
    const periods = [];
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const t = parts[i + 1].trim().replace(/\bWave Heights\b/g, "Wave heights");
      if (t) periods.push({ n: wxSentence(parts[i].trim()), t });
    }
    if (name && (periods.length || heads.length)) lakes.push({ name, heads, periods, level });
  }
  return { note, lakes };
}
// the Daily Climate Report (CLI) → yesterday's temperatures and precipitation against normal and record,
// today's normals and records, and sunrise and sunset. Columns are read as tokens: after the observed
// value (and its time), five values are record, year, normal, departure and last year; three are normal,
// departure and last year.
function cliParse(text) {
  const t = String(text || "").replace(/\r/g, "");
  const lines = t.split("\n");
  const title = /\.\.\.THE (.+?) CLIMATE SUMMARY FOR (.+?)\.\.\./.exec(t.replace(/\s+/g, " "));
  const num = (x) => (x == null || /^(?:MM|M)$/.test(x) ? null : x === "T" ? "T" : x.replace(/R$/, ""));
  const block = (head) => {
    const i = lines.findIndex((l) => l.trim().startsWith(head));
    if (i < 0) return [];
    const out = [];
    for (const l of lines.slice(i + 1)) { if (!l.trim() || /^[A-Z][A-Z ]+\(/.test(l.trim())) break; out.push(l); }
    return out;
  };
  const row = (blk, label) => {
    const l = blk.find((x) => new RegExp(`^\\s*${label}\\s`).test(x));
    if (!l) return null;
    const tok = l.trim().slice(label.length).trim().split(/\s+/);
    const obs = tok.shift();
    let time = "";
    if (tok[0] === "MM" && tok.length >= 6) tok.shift();            // no time for it
    if (/^\d{3,4}$/.test(tok[0] || "") && /^[AP]M$/.test(tok[1] || "")) { const [hm, ap] = tok.splice(0, 2); time = `${hm.slice(0, -2)}:${hm.slice(-2)} ${ap}`; }
    else if (/^\d{1,2}:\d\d$/.test(tok[0] || "") && /^[AP]M$/.test(tok[1] || "")) time = tok.splice(0, 2).join(" ");
    const r = { obs: num(obs), rec: /R$/.test(obs || ""), time };
    if (tok.length >= 5) Object.assign(r, { record: num(tok[0]), year: num(tok[1]), normal: num(tok[2]) });
    else if (tok.length >= 3) r.normal = num(tok[0]);
    return r.obs == null ? null : r;
  };
  const temp = block("TEMPERATURE (F)"), prec = block("PRECIPITATION (IN)"), snow = block("SNOWFALL (IN)");
  const sinceLabel = (label) => label.replace(/^SINCE ([A-Z])([A-Z]{2}) (\d{1,2})$/, (m, a, b, d) => `Since ${a}${b.toLowerCase()} ${d}`);
  const since = prec.map((l) => /^\s*(SINCE [A-Z]{3} \d{1,2})\s/.exec(l)?.[1]).filter(Boolean)
    .map((label) => ({ label: sinceLabel(label), ...row(prec, label) }))
    .filter((x) => x.obs != null);
  const norm = (label) => {
    const m = new RegExp(`${label} TEMPERATURE \\(F\\)\\s+(-?\\d+|MM)\\s+(-?\\d+|MM)\\s+(\\d{4}|MM)`).exec(t);
    return m ? { normal: num(m[1]), record: num(m[2]), year: num(m[3]) } : null;
  };
  const sun = [...t.matchAll(/^([A-Z]+ \d{1,2} \d{4})\.{2,}SUNRISE\s+(\d{1,2}:?\d\d [AP]M) [A-Z]{3}\s+SUNSET\s+(\d{1,2}:?\d\d [AP]M)/gm)]
    .map((m) => ({ day: wxSentence(m[1]).replace(/ \d{4}$/, ""), rise: m[2].replace(/^(\d{1,2})(\d\d) /, "$1:$2 "), set: m[3].replace(/^(\d{1,2})(\d\d) /, "$1:$2 ") }));
  return {
    place: title ? wxSentence(title[1]).replace(/ (Nv|Ca)$/i, (m) => m.toUpperCase()) : "",
    day: title ? wxSentence(title[2]).replace(/ \d{4}$/, "") : "",
    hi: row(temp, "MAXIMUM"), lo: row(temp, "MINIMUM"),
    prec: row(prec, "YESTERDAY"), mtd: row(prec, "MONTH TO DATE"), since,
    snow: row(snow, "YESTERDAY"), snowSince: (snow.map((l) => /^\s*(SINCE [A-Z]{3} \d{1,2})\s/.exec(l)?.[1]).filter(Boolean)
      .map((label) => ({ label: sinceLabel(label), ...row(snow, label) }))[0]) || null,
    today: { hi: norm("MAXIMUM"), lo: norm("MINIMUM") }, sun };
}
const deg = (v) => (v == null ? "" : `${String(v).replace(/^-/, "−")}°`);
const inch = (v) => (v == null ? "" : v === "T" ? "a trace" : `${v} in`);
const wxProdUrl = (type, office) => `https://forecast.weather.gov/product.php?site=${office}&issuedby=${type === "CLI" ? "RNO" : office}&product=${type}`;
const wxWhen = (d) => (d?.issued && !Number.isNaN(Date.parse(d.issued))
  ? new Date(d.issued).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" }) : "");
const clip = (s, n = 260) => (s.length > n ? `${s.slice(0, n - 3).replace(/\s+\S*$/, "")}…` : s);

// ── the Sierra snowpack (the roads job's copy of NRCS SNOTEL, October to May) ──
let wxSnow = null, wxSnowAt = 0;
function wxSnowGet() {
  if (wxSnow && Date.now() - wxSnowAt < 30 * 60e3) return Promise.resolve(wxSnow);
  return fetch("data/snow.json", { cache: "no-cache" }).then((r) => (r.ok ? r.json() : null))
    .then((d) => { if (d && Array.isArray(d.basins) && d.basins.length) { wxSnow = d; wxSnowAt = Date.now(); } return wxSnow; })
    .catch(() => wxSnow);
}
// fresh enough to show: from the last three days
const wxSnowFresh = (d) => !!d && Date.now() - (Date.parse(`${d.asof || ""}T12:00:00Z`) || 0) < 3.5 * 864e5;
const snowPct = (b) => (b.pct == null ? "" : `${b.pct}% of median`);

// the weather sheet's rows: the why behind the forecast, hazards ahead, the lakes, fire weather, yesterday,
// the snowpack and a strong-storm aurora; each opens its whole product
function wxTextRows() {
  const office = wxOffice(), reno = office === "REV";
  const rows = [];
  const mk = (key, label, idle, open) => {
    const title = el("span", { class: "news-title" }, idle), src = el("span", {}, "");
    const btn = el("button", { class: "w-row", onclick: open }, el("span", { class: "news-src" }, el("b", {}, label), src), title);
    rows.push(btn);
    return { title, src, btn, set: (kids, s = "") => { title.replaceChildren(...kids.filter((k) => k != null && k !== "")); src.textContent = s; } };
  };
  const adv = (s) => el("span", { class: "wx-adv" }, s);
  const afd = mk("AFD", WX_PROD.AFD, "Why the forecast says what it does, in the forecasters’ words.", () => openWxText("AFD", office));
  const hwo = mk("HWO", WX_PROD.HWO, "Hazards the forecasters see coming over the next seven days.", () => openWxText("HWO", office));
  // a strong geomagnetic storm in Coming up's sky forecast (NOAA's Kp): Reno only, and only then
  const aur = reno && typeof hzEvents === "function" ? hzEvents(3).find((e) => String(e.id || "").startsWith("aurora-")) : null;
  if (aur) {
    const r = mk("AUR", "Aurora possible", "", () => openHzEvent(aur));
    r.set([adv(`${new Date(`${aur.start}T12:00:00`).toLocaleDateString("en-US", { weekday: "long" })} night: `), aur.sub || ""], "NOAA space weather");
  }
  const rec = reno ? mk("REC", WX_PROD.REC, "Winds, waves and the lake level.", () => openWxText("REC", office)) : null;
  const fwf = mk("FWF", WX_PROD.FWF, "Humidity, wind and the chance of fires spreading, for the region.", () => openWxText("FWF", office));
  const cli = reno ? mk("CLI", WX_PROD.CLI, "High and low against normal and record, and the water year’s rain and snow.", () => openWxText("CLI", "RNO")) : null;
  const snow = reno ? mk("SNOW", "Sierra snowpack", "", () => openWxSnow()) : null;
  if (snow) snow.btn.hidden = true;
  const fill = {
    AFD: (d) => {
      const a = afdParse(d.text), b = a.sections[0]?.blocks[0];
      const line = b ? (b.t === "ul" ? b.items.slice(0, 2).join(" ") : b.text) : "";
      afd.set([line ? clip(line) : null], [a.office ? `NWS ${a.office}` : "", wxWhen(d)].filter(Boolean).join(", "));
    },
    HWO: (d) => {
      const h = hwoParse(d.text), f = hwoFirst(h);
      hwo.set(f ? [adv(`${f[0] ? `${f[0]}: ` : ""}`), clip(f[1], 220)] : ["No hazardous weather expected in the next seven days."], wxWhen(d));
    },
    REC: (d) => {
      const r = recParse(d.text);
      const ad = r.lakes.flatMap((l) => l.heads.map((h) => `${l.name}: ${h}`));
      const waves = r.lakes.map((l) => { const w = (/Wave heights? ([^.]+)/i.exec(l.periods[0]?.t || "") || [])[1]; return w ? `${l.name.replace(/^Lake /, "")} ${w.toLowerCase()}` : ""; }).filter(Boolean);
      const say = waves.length ? `Waves ${(r.lakes[0]?.periods[0]?.n || "today").toLowerCase()}: ${waves.join("; ")}.` : "";
      rec.set([ad.length ? adv(`${ad[0]}.`) : null, ad.length && say ? " " : null, say || (ad.length ? null : "Winds, waves and the lake level.")], wxWhen(d));
    },
    FWF: (d) => {
      const a = afdParse(d.text), b = a.sections.find((s) => /discussion/i.test(s.head))?.blocks[0] || a.sections[0]?.blocks[0];
      const line = b ? (b.t === "ul" ? b.items.join(" ") : b.text) : "";
      const red = a.heads.find((h) => /red flag|fire weather watch|critical/i.test(h));
      fwf.set([red ? adv(`${red}.`) : null, red && line ? " " : null, line ? clip((/^[^.]+\./.exec(line) || [line])[0], 200) : null], wxWhen(d));
    },
    CLI: (d) => {
      const c = cliParse(d.text);
      if (!c.hi && !c.lo) return;
      const nh = c.hi?.normal, nl = c.lo?.normal, wy = c.since[0];
      cli.set([c.hi?.rec || c.lo?.rec ? adv("A record. ") : null,
        `High ${deg(c.hi?.obs)}, low ${deg(c.lo?.obs)}${nh != null && nl != null ? ` (normal ${deg(nh)} and ${deg(nl)})` : ""}.`,
        wy ? ` ${wy.label}: ${inch(wy.obs)}${wy.normal != null ? ` of ${inch(wy.normal)} normal` : ""}.` : null], c.day);
    },
  };
  const want = [["AFD", office], ["HWO", office], ...(reno ? [["REC", office], ["CLI", "RNO"]] : []), ["FWF", office]];
  for (const [type, where] of want) if (wxText[`${type}:${where}`]) fill[type](wxText[`${type}:${where}`]);
  // after the sheet is in the page, so the rows can be filled when the answers come
  setTimeout(() => {
    for (const [type, where] of want) wxTextGet(type, where).then((d) => d && fill[type](d));
    if (snow) wxSnowGet().then((d) => {
      if (!wxSnowFresh(d)) return;
      snow.btn.hidden = false;
      const withPct = d.basins.filter((b) => b.pct != null), bare = d.basins.filter((b) => b.pct == null);
      const list = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}` : xs[0] || "");
      snow.set([[withPct.length ? `${list(withPct.map((b) => `${b.name} ${b.pct}%`))} of median` : "",
        bare.length ? `${list(bare.map((b) => `${b.name} ${b.swe} in`))} of water in the snow` : ""].filter(Boolean).join("; ") + "."],
      `NRCS, ${new Date(`${d.asof}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`);
    });
  }, 0);
  return el("div", { class: "wx-texts" }, rows);
}
let wxTextOpen = 0;
const WX_ABOUT = {
  AFD: "The forecasters’ reasoning behind the forecast and how sure they are, written twice a day (about 3 AM and 3 PM) and when things change. National Weather Service, public domain.",
  HWO: "What the forecasters expect could turn hazardous over the next seven days, ahead of any watch or warning: winter storms, wind, heat, thunderstorms, smoke. National Weather Service, public domain.",
  REC: "Lake Tahoe and Pyramid Lake at lake level, for boaters: winds, wave heights and lake wind advisories. Issued about 3 AM and 3 PM by NWS Reno. Public domain.",
  FWF: "The fire weather forecasters’ outlook for the region: humidity, wind, dryness and thunderstorms, and any Red Flag Warning. Issued about 7:30 AM, and 3:30 PM in fire season. The zone-by-zone tables are on weather.gov. Public domain.",
  CLI: "The National Weather Service’s daily climate report for the Reno-Tahoe airport, issued after midnight for the day before. Normals are 1991–2020. Public domain.",
};
function openWxText(type, where = wxOffice()) {
  const token = ++wxTextOpen;
  const office = type === "CLI" ? "REV" : where;
  const body = el("div", { class: "wx-prod", "aria-live": "polite" });
  const meta = el("p", { class: "sheet-meta" });
  const metaSet = (...xs) => meta.replaceChildren(...xs.filter(Boolean).map((x) => el("span", {}, x)));
  const secs = (sections, openAll = false) => sections.map((s, i) => el("details", { class: "wx-sec", ...(i === 0 || openAll ? { open: true } : {}) },
    el("summary", {}, s.head),
    s.blocks.map((b) => (b.t === "ul" ? el("ul", {}, b.items.map((x) => el("li", {}, x))) : el("p", {}, b.text)))));
  const raw = (d) => el("details", { class: "wx-sec" }, el("summary", {}, "The whole report"), el("pre", { class: "wx-raw" }, d.text));
  const draw = (d) => {
    if (token !== wxTextOpen || !body.isConnected) return;
    if (!d) { body.replaceChildren(el("p", {}, "Couldn’t reach the National Weather Service. It’s also on weather.gov.")); return; }
    const stale = d.stale ? "the last copy on this phone" : "";
    let kids = [];
    if (type === "AFD" || type === "FWF") {
      const a = afdParse(d.text);
      metaSet(a.office ? `NWS ${a.office}` : "", a.when || wxWhen(d), stale);
      kids = [...a.heads.map((h) => el("p", { class: "wx-adv" }, h)), ...(a.sections.length ? secs(a.sections) : [raw(d)])];
    } else if (type === "HWO") {
      const h = hwoParse(d.text);
      metaSet(h.office ? `NWS ${h.office}` : "", h.when || wxWhen(d), stale);
      kids = h.parts.length ? h.parts.flatMap((p) => [h.parts.length > 1 && p.area ? el("h3", {}, p.area) : null, ...secs(p.sections, true)]) : [raw(d)];
    } else if (type === "REC") {
      const r = recParse(d.text);
      metaSet(wxWhen(d) ? `Issued ${wxWhen(d)}` : "", stale);
      kids = r.lakes.length ? r.lakes.map((l) => el("section", { class: "wx-lake" },
        el("h3", {}, l.name),
        l.heads.map((x) => el("p", { class: "wx-adv" }, x)),
        el("ul", { class: "rows" }, l.periods.map((p) => el("li", { class: "wx-per" }, el("b", {}, p.n), " ", p.t))),
        l.level ? el("p", { class: "wx-lvl" }, `Lake level: ${l.level}.`) : null)) : [raw(d)];
      if (r.note) kids.push(el("p", { class: "fine" }, r.note));
    } else if (type === "CLI") {
      const c = cliParse(d.text);
      metaSet(c.place ? `${c.place}` : "Reno-Tahoe airport", c.day ? `for ${c.day}` : "", stale);
      const t = (label, x) => (x ? el("li", { class: "wx-per" }, el("b", {}, label), " ", `${deg(x.obs)}${x.time ? ` at ${x.time}` : ""}`,
        x.rec ? el("span", { class: "wx-adv" }, " (a record)") : null,
        [x.normal != null ? `normal ${deg(x.normal)}` : "", x.record != null ? `record ${deg(x.record)}${x.year ? ` in ${x.year}` : ""}` : ""].filter(Boolean).length
          ? el("span", { class: "wx-norm" }, `; ${[x.normal != null ? `normal ${deg(x.normal)}` : "", x.record != null ? `record ${deg(x.record)}${x.year ? ` in ${x.year}` : ""}` : ""].filter(Boolean).join(", ")}`) : null) : null);
      const p = (label, x) => (x && x.obs != null ? el("li", { class: "wx-per" }, el("b", {}, label), " ", inch(x.obs),
        x.normal != null ? el("span", { class: "wx-norm" }, `; normal ${inch(x.normal)}`) : null) : null);
      const tn = c.today;
      kids = (c.hi || c.lo || c.prec) ? [
        el("h3", {}, "Temperature"), el("ul", { class: "rows" }, t("High", c.hi), t("Low", c.lo)),
        el("h3", {}, "Rain and snow (water)"), el("ul", { class: "rows" }, p("That day", c.prec), p("This month", c.mtd), c.since.map((x) => p(x.label, x))),
        c.snow && (Number(c.snow.obs) > 0 || Number(c.snowSince?.obs) > 0) ? [el("h3", {}, "Snowfall"),
          el("ul", { class: "rows" }, p("That day", c.snow), c.snowSince ? p(c.snowSince.label, c.snowSince) : null)] : null,
        tn.hi || tn.lo ? [el("h3", {}, "Today"), el("ul", { class: "rows" },
          tn.hi ? el("li", { class: "wx-per" }, el("b", {}, "Normal high"), ` ${deg(tn.hi.normal)}`, el("span", { class: "wx-norm" }, `; record ${deg(tn.hi.record)}${tn.hi.year ? ` in ${tn.hi.year}` : ""}`)) : null,
          tn.lo ? el("li", { class: "wx-per" }, el("b", {}, "Normal low"), ` ${deg(tn.lo.normal)}`, el("span", { class: "wx-norm" }, `; record ${deg(tn.lo.record)}${tn.lo.year ? ` in ${tn.lo.year}` : ""}`)) : null,
          c.sun[0] ? el("li", { class: "wx-per" }, el("b", {}, "Sun"), ` up ${c.sun[0].rise}, down ${c.sun[0].set}`) : null)] : null,
        raw(d)].flat().filter(Boolean) : [raw(d)];
    }
    body.replaceChildren(...kids.filter(Boolean));
  };
  openSheet(
    el("h2", { id: "sheet-title" }, WX_PROD[type]),
    meta,
    body,
    el("p", { class: "fine" }, WX_ABOUT[type]),
    el("div", { class: "link-row" },
      el("button", { class: "act", onclick: openWx }, "Back to the forecast"),
      el("a", { class: "act", href: wxProdUrl(type, office), target: "_blank", rel: "noopener" }, "On weather.gov")));
  const have = wxText[`${type}:${where}`];
  if (have) draw(have);
  else body.replaceChildren(el("p", { class: "fine" }, "Getting it from the National Weather Service…"));
  wxTextGet(type, where).then(draw);
}
// the snowpack by basin, and each station
function openWxSnow() {
  const d = wxSnow;
  if (!d) return;
  const asof = new Date(`${d.asof}T12:00:00`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
  openSheet(
    el("h2", { id: "sheet-title" }, "Sierra snowpack"),
    el("p", { class: "sheet-meta" }, el("span", {}, `As of ${asof}`), el("span", {}, "NRCS SNOTEL")),
    el("div", { class: "wx-prod" }, d.basins.map((b) => el("section", { class: "wx-lake" },
      el("h3", {}, `${b.name}: ${snowPct(b) || "no median yet"}`),
      el("p", { class: "wx-lvl" }, `${b.swe} in of water in the snow on average${b.median != null ? `, against a median of ${b.median} in for the date` : " (no median for the date yet: the season’s first snow)"}, across ${plural(b.n, "station")}.`),
      el("ul", { class: "rows" }, (b.sites || []).map((s) => el("li", { class: "wx-per" }, el("b", {}, s.name), ` ${s.swe} in`,
        el("span", { class: "wx-norm" }, s.median > 0 ? `; ${Math.round((100 * s.swe) / s.median)}% of its median` : s.elev ? `; ${s.elev.toLocaleString()} ft` : ""))))))),
    el("p", { class: "fine" }, "Snow water equivalent: how much water the snowpack holds, measured daily at SNOTEL stations of the USDA Natural Resources Conservation Service, against each station’s 1991–2020 median for the date. A basin’s figure adds up its stations, the way the NRCS reports it. The roads job copies it a few times a day, October to May. Public domain."),
    el("div", { class: "link-row" },
      el("button", { class: "act", onclick: openWx }, "Back to the forecast"),
      el("a", { class: "act", href: "https://nwcc-apps.sc.egov.usda.gov/imap/", target: "_blank", rel: "noopener" }, "NRCS snow map")));
}

// ── the place: home, one you used lately, your phone's location, or a U.S. city you search for ──
// Your location and searches go out rounded to about a kilometer: to the NWS (api.weather.gov/points) for
// the place's forecast, and a search to Open-Meteo's geocoding (GeoNames places, CC BY 4.0). Nothing else.
const GEO_URL = "https://geocoding-api.open-meteo.com/v1/search";
const round2 = (x) => Math.round(x * 100) / 100;
async function wxPlaceAt(lat, lon, name = "") {
  lat = round2(lat); lon = round2(lon);
  const r = await fetch(`https://api.weather.gov/points/${lat},${lon}`, { headers: { Accept: "application/geo+json" }, cache: "no-cache", referrerPolicy: "no-referrer" });
  if (!r.ok) throw new Error(r.status === 404 ? "outside" : `NWS ${r.status}`);
  const p = (await r.json())?.properties || {};
  const url = String(p.forecast || "");
  if (!NWS_FC.test(url)) throw new Error("outside");
  const rel = p.relativeLocation?.properties || {};
  const city = String(name || rel.city || "").slice(0, 40), st = String(rel.state || "").slice(0, 2);
  return wxPlaceClean({ name: city ? `${city}${st ? `, ${st}` : ""}` : `${lat}, ${lon}`, short: city || `${lat}, ${lon}`, lat, lon, url });
}
function wxSetPlace(p) {
  const home = !p || p.url === WX_HOME.url;
  wxAway = home ? null : wxPlaceClean(p);
  store.set("wxLoc", wxAway);
  if (wxAway) {
    const recent = (store.get("wxRecent", []) || []).filter((x) => wxPlaceOk(x) && x.url !== wxAway.url);
    store.set("wxRecent", [wxAway, ...recent].slice(0, 4));
  }
  if (typeof airMoved === "function") airMoved();
  closeSheet();
  toast(home ? `Weather for ${WX.place}` : `Weather for ${wxAway.name}`);
  renderWx();
  wxRefresh(0);
}
function openWxPlace() {
  const here = wxHere();
  const recent = (store.get("wxRecent", []) || []).filter(wxPlaceOk).map(wxPlaceClean);
  const results = el("ul", { class: "rows wx-places" });
  const note = el("p", { class: "fine", role: "status" });
  const row = (p, sub) => el("li", { class: "news-item" }, el("button", { class: "w-row", "aria-pressed": String(p.url === here.url),
    onclick: async (e) => {
      if (p.url) { wxSetPlace(p); return; }
      const b = e.currentTarget; b.disabled = true; note.textContent = `Finding the forecast for ${p.name}…`;
      try { wxSetPlace(await wxPlaceAt(p.lat, p.lon, p.city)); }
      catch (err) { b.disabled = false; note.textContent = err.message === "outside" ? "The National Weather Service covers U.S. places only." : "Couldn’t reach the National Weather Service. Try again in a moment."; }
    } },
  el("span", { class: "news-title" }, p.name), sub ? el("span", { class: "fine" }, sub) : null));
  let timer = 0, seq = 0;
  const search = (q) => {
    clearTimeout(timer);
    q = q.trim().slice(0, 60);
    if (q.length < 2) { results.replaceChildren(); note.textContent = ""; return; }
    timer = setTimeout(async () => {
      const mine = ++seq;
      try {
        const u = new URLSearchParams({ name: q, count: "8", language: "en", format: "json", countryCode: "US" });
        const r = await fetch(`${GEO_URL}?${u}`, { cache: "no-cache", referrerPolicy: "no-referrer" });
        if (!r.ok) throw new Error("geo");
        const d = await r.json();
        if (mine !== seq) return;
        const hits = (Array.isArray(d?.results) ? d.results : []).filter((x) => Number.isFinite(x?.latitude) && Number.isFinite(x?.longitude) && typeof x.name === "string")
          .slice(0, 6).map((x) => ({ city: x.name.slice(0, 40), name: [x.name, x.admin1].filter((v) => typeof v === "string" && v).join(", ").slice(0, 60),
            lat: x.latitude, lon: x.longitude, sub: typeof x.admin2 === "string" ? x.admin2.slice(0, 40) : "" }));
        results.replaceChildren(...hits.map((h) => row(h, h.sub)));
        note.textContent = hits.length ? "" : "No U.S. place by that name.";
      } catch { if (mine === seq) note.textContent = "Couldn’t search just now. Try again in a moment."; }
    }, 350);
  };
  const locate = el("button", { class: "act", onclick: () => {
    if (!navigator.geolocation) { note.textContent = "This browser can’t share its location."; return; }
    locate.disabled = true; note.textContent = "Finding where you are…";
    navigator.geolocation.getCurrentPosition(async (pos) => {
      try { wxSetPlace(await wxPlaceAt(pos.coords.latitude, pos.coords.longitude)); }
      catch (err) { locate.disabled = false; note.textContent = err.message === "outside" ? "The National Weather Service covers U.S. places only." : "Couldn’t reach the National Weather Service. Try again in a moment."; }
    }, () => { locate.disabled = false; note.textContent = "Location is off for Readout. You can search for the place instead."; },
    { enableHighAccuracy: false, maximumAge: 30 * 60e3, timeout: 15000 });
  } }, icon(ICONS.locate), "Use my location");
  openSheet(
    el("h2", { id: "sheet-title" }, "Weather for"),
    el("ul", { class: "rows wx-places" }, row(WX_HOME, "Home"), recent.filter((p) => p.url !== WX_HOME.url).map((p) => row(p, null))),
    el("div", { class: "link-row" }, locate),
    el("label", { class: "ctl-label wx-q-label", for: "wx-q" }, "Search for a U.S. city"),
    el("input", { id: "wx-q", class: "text-in wide", type: "search", autocomplete: "off", enterkeyhint: "search", placeholder: "City name",
      oninput: (e) => search(e.target.value) }),
    note, results,
    el("p", { class: "fine" }, "Near Reno stays about Reno. The place is kept on this phone only. Your location goes out rounded to about a kilometer, to the National Weather Service; searches go to Open-Meteo (places from GeoNames, CC BY 4.0)."));
}

// ── meetings ───────────────────────────────────────────────────────────────
const dayNo = (iso) => Math.floor(Date.parse(`${String(iso).slice(0, 10)}T12:00:00`) / 864e5);
const meetingOn = (m) => T.meetings[m.id] ?? !m.off;
function meetingPhase(m) {
  const t = dayNo(localDay()), s = dayNo(m.start), e = dayNo(m.end);
  if (t < s) return { phase: "before", days: s - t };
  if (t <= e) return { phase: "on", day: t - s + 1, of: e - s + 1 };
  return { phase: "after", days: t - e };
}
function meetingChips() {
  return (S.news?.meetings || []).filter((m) => {
    if (!meetingOn(m)) return false;
    const p = meetingPhase(m);
    return (p.phase === "before" && p.days <= 7) || p.phase === "on" || (p.phase === "after" && p.days <= 7);
  });
}
function meetingStories(id, mute = mutedRe()) {
  const mutedSrc = new Set(T.mutedSources || []);
  return (S.news?.items || []).filter((n) => (n.meetings || []).includes(id) && !mutedSrc.has(n.source)
    && !mutedHit(n, mute) && !hiddenByTaste({ ...n, type: "news" }))
    .map((n) => ({ ...n, type: "news", kind: kindOf(n) }));
}
// papers from your areas in the meeting's own journals (config/meetings.yaml → journals), from a week before it
// to a week after: what the society published around it
function meetingPapers(m, mute = mutedRe()) {
  const js = new Set(m?.journals || []);
  if (!js.size) return [];
  const from = localDay(new Date(dayNo(m.start) * 864e5 - 7 * 864e5)), to = localDay(new Date(dayNo(m.end) * 864e5 + 7 * 864e5));
  return (S.feed?.items || []).filter((p) => js.has(p.journal) && homeArea(p) && !mutedHit(p, mute) && !hiddenByTaste({ ...p, type: "paper" })
      && (p.added || p.epub || "") >= from && (p.added || p.epub || "") <= to)
    .map((p) => ({ ...p, type: "paper" })).sort((a, b) => paperScore(b) - paperScore(a));
}
// the meeting's chip: its stories and its journals' papers, taking turns
function meetingList(id, mute) {
  const m = (S.news?.meetings || []).find((x) => x.id === id);
  const papers = meetingPapers(m, mute), stories = meetingStories(id, mute);
  return papers.length ? interleave({ paper: papers, news: stories }, { paper: 1, news: 1 }) : stories;
}
// Today, for a week after a meeting: what it brought, in one card
function meetingDigestItems() {
  return (S.news?.meetings || []).filter((m) => {
    if (!meetingOn(m)) return false;
    const p = meetingPhase(m);
    return p.phase === "after" && p.days >= 1 && p.days <= 7 && !(typeof isCleared === "function" && isCleared(`meeting:${m.id}:digest`));
  }).map((m) => {
    const stories = meetingStories(m.id), papers = meetingPapers(m);
    const tagged = new Set(stories.map((s) => s.id));
    const tops = Object.values(S.news?.top_stories || {}).flat().filter((st) => st.items?.some((i) => tagged.has(i)))
      .sort((a, b) => (b.n || b.sources?.length || 0) - (a.n || a.sources?.length || 0)).slice(0, 3);
    return { type: "brief-meeting", key: `meeting:${m.id}:digest`, sig: `${stories.length}|${papers.length}`, m, stories, papers, tops };
  }).filter((x) => x.stories.length || x.papers.length);
}
function meetingDigestEl(it) {
  const { m, stories, papers, tops } = it;
  const byId = Object.fromEntries((S.news?.items || []).map((i) => [i.id, i]));
  return el("article", { class: "card brief-card meet-card", "data-key": it.key },
    el("div", { class: "card-meta" }, el("span", { class: "card-journal" }, m.name), el("span", {}, "in review")),
    el("p", { class: "meet-sum" }, [stories.length ? plural(stories.length, "story", "stories") : null,
      papers.length ? `${plural(papers.length, "paper")} from your areas in ${m.name.replace(/\s*\d{4}$/, "")}’s journals` : null].filter(Boolean).join(" · ")),
    tops.length ? el("ul", { class: "rows" }, tops.map((st) => el("li", { class: "news-item" }, el("button", { class: "w-row", onclick: () => openStory(st, byId) },
      el("span", { class: "news-src" }, el("b", {}, coverageText(st))), el("span", { class: "news-title" }, st.title)))))
      : stories.length ? el("ul", { class: "rows" }, [...stories].sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 3).map((n) => el("li", { class: "news-item" },
        el("a", { class: "w-row", href: safeUrl(n.link), target: "_blank", rel: "noopener", onclick: () => bump("open", n) },
          el("span", { class: "news-src" }, el("b", {}, srcName(n.source)), el("span", {}, agoShort(n.date))), el("span", { class: "news-title" }, n.title))))) : null,
    papers.length ? el("ul", { class: "rows" }, papers.slice(0, 2).map((p) => el("li", { class: "news-item" }, el("button", { class: "w-row", onclick: () => openAbstract(p) },
      el("span", { class: "news-src" }, el("b", {}, p.journal), el("span", {}, metaDate(p.epub || p.added))), el("span", { class: "news-title" }, p.title))))) : null,
    footEl(null, txtBtn(`All of ${m.name}`, { onclick: () => { S.kind = `meeting:${m.id}`; S.topic = null; refreshFeed(); } }),
      icBtn(ICONS.close, "Dismiss", { onclick: (e) => clearCard(e.currentTarget.closest(".card"), it) })));
}
function fmtRange(a, b) {
  const [ya, ma, da] = a.split("-").map(Number), [yb, mb, db] = b.split("-").map(Number);
  if (ma === mb && ya === yb) return `${MON[ma - 1]} ${da}–${db}`;
  return `${MON[ma - 1]} ${da} – ${MON[mb - 1]} ${db}`;
}
function whenText(m) {
  const p = meetingPhase(m);
  if (p.phase === "on") return `on now, day ${p.day} of ${p.of}`;
  if (p.phase === "after") return `ended ${p.days === 1 ? "yesterday" : `${p.days} days ago`}`;
  if (p.days === 0) return "starts today";
  if (p.days === 1) return "starts tomorrow";
  if (p.days < 7) return `starts ${["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][new Date(`${m.start}T12:00`).getDay()]}`;
  if (p.days < 21) return `starts in ${p.days} days`;
  if (p.days < 63) return `starts in ${Math.round(p.days / 7)} weeks`;
  return `starts in ${Math.round(p.days / 30.4)} months`;
}
function bannerMeeting() {
  let gone = store.get("meetingsClosed", {});
  if (!gone || typeof gone !== "object") gone = {};
  const last = Object.values(gone).filter((d) => typeof d === "string").sort().pop();
  if (last && dayNo(localDay()) - dayNo(last) < 3) return null;       // you just closed one: the next waits a few days
  return (S.news?.meetings || []).find((m) => {
    if (!meetingOn(m) || gone[m.id]) return false;
    const p = meetingPhase(m);
    return (p.phase === "before" && p.days <= 122) || p.phase === "on";       // four months ahead, through the last day
  }) || null;
}
function closeBanner(m) {
  const gone = store.get("meetingsClosed", {}) || {};
  gone[m.id] = localDay();
  store.set("meetingsClosed", gone);
  renderBanner();
  toast(`${m.name} banner closed. Turn meetings on or off in Tune → Today → Meetings.`);
}
function renderBanner() {
  renderWx();
  const b = $("#banner");
  if (!b) return;
  const m = S.tab === "feed" ? bannerMeeting() : null;
  const was = !b.hidden;
  if (!m) {
    b.hidden = true;
    b.replaceChildren();
  } else {
    const n = meetingStories(m.id).length;
    const place = (m.place || "").split(",").pop().trim();
    b.hidden = false;
    b.replaceChildren(
      el("button", { class: "banner-main", onclick: () => openMeeting(m) },
        el("b", {}, m.name), el("span", {}, ` ${whenText(m)}`),
        el("span", { class: "banner-sub" }, [fmtRange(m.start, m.end), place, n ? plural(n, "story", "stories") : null].filter(Boolean).join(" · "))),
      el("button", { class: "icon-btn", "aria-label": `Close the ${m.name} banner`, onclick: () => closeBanner(m) }, icon(ICONS.close)));
  }
  if (was !== !b.hidden) requestAnimationFrame(fitAll);
}
function openMeeting(m) {
  if (!m) return;
  const stories = meetingStories(m.id);
  const chip = meetingChips().some((x) => x.id === m.id);
  const longDate = (iso) => new Date(`${iso}T12:00`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  openSheet(
    el("h2", { id: "sheet-title" }, m.name),
    m.full ? el("p", { class: "sheet-meta" }, el("span", {}, m.full)) : null,
    el("dl", { class: "facts" },
      el("dt", {}, "When"), el("dd", {}, `${longDate(m.start)} to ${longDate(m.end)}`),
      m.place ? [el("dt", {}, "Where"), el("dd", {}, m.place)] : null,
      el("dt", {}, "Stories"), el("dd", {}, stories.length ? `${plural(stories.length, "story", "stories")} so far` : "None yet"),
      (m.journals || []).length ? [el("dt", {}, "Papers"), el("dd", {}, `${plural(meetingPapers(m).length, "paper")} from your areas in ${m.journals.join(", ")}, a week either side`)] : null),
    el("p", { class: "fine" }, chip ? "A chip for the meeting is in the feed now, with every story that mentions it and the papers from its journals; a week after it ends, Today sums it up."
      : "A week before it opens, a chip in the feed gathers every story that mentions it and the papers its society’s journals publish around it."),
    el("div", { class: "link-row" },
      chip ? el("button", { class: "act", onclick: () => { closeSheet(); S.kind = `meeting:${m.id}`; S.topic = null; refreshFeed(); } }, "Show the coverage") : null,
      /^https:\/\//.test(m.url || "") ? el("a", { class: "act", href: m.url, target: "_blank", rel: "noopener" }, "Meeting website") : null,
      el("button", { class: "act", onclick: () => { closeSheet(); closeBanner(m); } }, "Close the banner"),
      el("button", { class: "act", onclick: () => { closeSheet(); switchTab("tune"); setPane("interests", "tune-meetings"); } }, "Meeting settings")));
}

// ── guess the result ───────────────────────────────────────────────────────
let QUIZ = store.get("quiz", null);
if (!QUIZ || typeof QUIZ !== "object" || typeof QUIZ.by !== "object") QUIZ = { by: {}, days: {} };
const quizTotals = (days = null) => {
  const t = { r: 0, p: 0, w: 0 };
  const cut = days ? localDay(daysAgo(days - 1)) : "";
  for (const [d, v] of Object.entries(QUIZ.days || {})) if (d >= cut) ["r", "p", "w"].forEach((k, i) => { t[k] += v[i] || 0; });
  return t;
};
function recordGuess(pmid, how) {
  if (QUIZ.by[pmid]) return;
  QUIZ.by[pmid] = how;
  if (typeof reviewEnroll === "function") reviewEnroll(pmid, "guess", how);      // study.js: a miss comes back in 3, 10 and 30 days
  const d = localDay();
  const v = QUIZ.days[d] || (QUIZ.days[d] = [0, 0, 0]);
  v[{ r: 0, p: 1, w: 2 }[how]]++;
  const keys = Object.keys(QUIZ.by);
  if (keys.length > 800) keys.slice(0, keys.length - 800).forEach((k) => delete QUIZ.by[k]);
  const no = Object.keys(QUIZ.no || {});
  if (no.length > 400) no.slice(0, no.length - 400).forEach((k) => delete QUIZ.no[k]);
  const cut = localDay(daysAgo(365));
  for (const k of Object.keys(QUIZ.days)) if (k < cut) delete QUIZ.days[k];
  store.set("quiz", QUIZ);
}
const guessable = (p) => p.conclusion?.kind === "structured" && !!(p.abs || p.sections) && !QUIZ.by[p.pmid] && !QUIZ.no?.[p.pmid];
function guessCardEl(it) {
  if (QUIZ.by[it.pmid] && !it._review) return paperCardEl(it);
  const inner = el("div", { class: "concl-inner" }, el("p", { class: "guess-wait" }, "Loading the question…"));
  const box = el("div", { class: "concl guess-box" }, inner);
  const reveal = el("button", { class: "reveal", onclick: () => doReveal() },
    el("b", {}, "What did they find?"), el("span", {}, "Guess, then tap for the conclusion"));
  const card = el("article", { class: "card guess-card", "data-pmid": it.pmid, "data-key": it.pmid, "data-sys": paperSystems(it)[0] },
    el("div", { class: "card-meta" },
      el("span", { class: "card-journal" }, it.journal, leanEl(it)),
      el("span", {}, metaDate(it.epub || it.added)),
      el("span", { class: "spacer" }),
      el("span", { class: "lang guess-tag" }, it._review ? `Review ${it._review.step + 1} of ${it._review.of}` : "Guess the result")),
    el("h2", { class: "card-title clamp" }, it.title),
    box, reveal, actionsEl(it, true, evidenceEl(it.design, false, it.sample)));
  const plain = (unfit) => {               // no question or methods to show: the ordinary card
    if (it._review) {                      // a review still works from the title alone
      inner.replaceChildren(el("p", { class: "guess-text" }, el("span", { class: "runin" }, "From memory"), "What did this study find? The abstract has no labeled question or methods to show first."));
      return;
    }
    if (unfit) { QUIZ.no = { ...(QUIZ.no || {}), [it.pmid]: 1 }; store.set("quiz", QUIZ); }     // and never chosen to guess again
    if (!card.isConnected) return;
    const c = paperCardEl(it);
    c._it = it;
    c.append(clearBtn(it));
    card.replaceWith(c);
    gridRO?.observe(c);
    seenObserver?.observe(c);
    requestAnimationFrame(() => fitCard(c));
  };
  sectionsOf(it).then((secs) => {
    const q = secs.find((s) => s.cat === "OBJECTIVE") || secs.find((s) => /purpose|objective|aim|question|hypothes/i.test(s.label))
      || secs.find((s) => s.cat === "BACKGROUND" || /^(background|introduction|context)/i.test(s.label));
    const m = secs.find((s) => s.cat === "METHODS") || secs.find((s) => /method|design|materials|patients|participants|population/i.test(s.label));
    if (!q && !m) { plain(true); return; }
    const qLabel = q && (q.cat === "BACKGROUND" || /^(background|introduction|context)/i.test(q.label)) ? "Background" : "The question";
    Object.assign(card, { _q: q, _m: m, _qLabel: qLabel, _reveal: doReveal });
    inner.replaceChildren(
      q ? el("p", { class: "guess-text", "data-part": "q" }, el("span", { class: "runin" }, qLabel), q.text) : null,
      m ? el("p", { class: "guess-text small", "data-part": "m" }, el("span", { class: "runin" }, "How they did it"), m.text) : null);
    requestAnimationFrame(() => fitGuess(card));
  }).catch(() => plain(false));
  function doReveal() {
    const c = it.conclusion;
    card.classList.add("revealed");
    inner.replaceChildren(el("div", { class: "concl-label" }, conclLabel(c)), el("p", { class: `concl-text ${lenClass(c.text)}` }, c.text));
    const done = (how) => {
      if (it._review) {                      // a review moves its own schedule, not your guessing score
        ask.replaceChildren(el("p", { class: "guess-score" }, { r: "Remembered.", p: "Partly.", w: "Worth another look." }[how], ` ${reviewDone(it.pmid, how)}`));
        return;
      }
      recordGuess(it.pmid, how);
      const t = quizTotals();
      ask.replaceChildren(el("p", { class: "guess-score" }, { r: "You called it.", p: "Close.", w: "A surprise, then." }[how],
        ` ${t.r} right${t.p ? `, ${t.p} close` : ""} of ${t.r + t.p + t.w} so far.`));
    };
    const ask = el("div", { class: "guess-ask" }, el("span", {}, it._review ? "Did you remember it?" : "Did you call it?"),
      [["r", "Yes"], ["p", "Partly"], ["w", "No"]].map(([k, l]) => el("button", { class: "act", onclick: () => done(k) }, l)));
    reveal.replaceWith(ask);
    requestAnimationFrame(() => fitCard(card));
  }
  return card;
}
// The question and methods in full whenever they fit. If not: smaller type (methods first), then
// fewer lines of the methods, then of the question, with the full text a tap away.
function fitGuess(card) {
  const box = card.querySelector(".guess-box"), inner = box?.querySelector(".concl-inner");
  const q = inner?.querySelector('.guess-text[data-part="q"]'), m = inner?.querySelector('.guess-text[data-part="m"]');
  if (!box?.clientHeight || !(q || m)) return;
  const clamp = (p, n) => { p.style.webkitLineClamp = n; p.style.lineClamp = n; };
  inner.querySelector(".more-note")?.remove();
  for (const p of [q, m]) if (p) { clamp(p, "none"); p.classList.remove("tight"); p.hidden = false; }
  const title = card.querySelector(".card-title");
  title?.classList.add("clamp");
  if (isFlow()) {                    // compact: the question up to five lines, the methods three, the rest a tap away
    if (q) clamp(q, "5");
    if (m) clamp(m, "3");
    if ([q, m].some((p) => p && p.scrollHeight > p.clientHeight + 1))
      inner.append(el("button", { class: "concl-label more-note", onclick: () => openGuessText(card) }, "Full question and methods"));
    return;
  }
  const over = () => inner.scrollHeight > box.clientHeight + 1;
  if (!over()) {                                            // room to spare: the whole title too, if it fits
    if (title && title.scrollHeight > title.clientHeight + 1) { title.classList.remove("clamp"); if (over()) title.classList.add("clamp"); }
    return;
  }
  for (const p of [m, q]) if (p && over()) p.classList.add("tight");
  if (!over()) return;
  inner.append(el("button", { class: "concl-label more-note", onclick: () => openGuessText(card) }, "Full question and methods"));
  // the question is what you guess from: the methods give way first, all the way, before it's shortened
  const fitLines = (p) => {
    const lh = parseFloat(getComputedStyle(p).lineHeight) || 22;
    clamp(p, String(Math.max(2, Math.floor((p.offsetHeight - (inner.scrollHeight - box.clientHeight)) / lh))));
    for (let n = 0; n < 12 && over() && Number(p.style.webkitLineClamp) > 2; n++) clamp(p, String(Number(p.style.webkitLineClamp) - 1));
  };
  if (m && over()) fitLines(m);
  if (m && q && over()) m.hidden = true;
  if (q && over()) fitLines(q);
}
// the whole question and methods, still without the answer
function openGuessText(card) {
  const { _q: q, _m: m } = card;
  openSheet(
    el("h2", { id: "sheet-title" }, card.querySelector(".card-title")?.textContent || "The study"),
    q ? [el("div", { class: "concl-label" }, card._qLabel || "The question"), el("p", { class: "guess-full" }, q.text)] : null,
    m ? [el("div", { class: "concl-label" }, "How they did it"), el("p", { class: "guess-full small" }, m.text)] : null,
    el("p", { class: "fine" }, "Make your guess, then see what they found."),
    el("div", { class: "link-row" }, el("button", { class: "act", onclick: () => { closeSheet(); card._reveal?.(); } }, "What did they find?")));
}

// ── Today ──────────────────────────────────────────────────────────────────
// A short stack each morning: the best new papers for your areas (a couple to guess), the
// day's big stories, the classic of the day and your next Foundations paper, then the end.
function briefPlan() {
  const d = localDay();
  const N = T.brief.papers;
  let plan = store.get("brief", null);
  const items = S.feed?.items || [];
  const byId = new Map(items.map((p) => [p.pmid, p]));
  if (!plan || typeof plan !== "object" || plan.d !== d) {
    let hist = store.get("briefHist", {});            // papers earlier briefs showed: not again
    if (!hist || typeof hist !== "object") hist = {};
    if (plan?.d && Array.isArray(plan.papers)) plan.papers.forEach((p) => { hist[p] = plan.d; });
    const cut = localDay(daysAgo(45));
    for (const [k, v] of Object.entries(hist)) if (v < cut) delete hist[k];
    store.set("briefHist", hist);
    plan = { d, papers: [], guess: [], stories: null, gen: null };
  }
  const hist = store.get("briefHist", {}) || {};
  plan.papers = plan.papers.filter((p) => byId.has(p) && !hiddenByTaste(byId.get(p))).slice(0, N);
  if (plan.papers.length < N && (plan.gen !== S.feed?.generated || plan.n !== N)) {    // new papers since, or a longer brief: top it up
    const since = localDay(daysAgo(7));
    const now = Date.now();
    const re = followRe();
    const pool = items.filter((p) => !plan.papers.includes(p.pmid) && !hist[p.pmid] && (p.added || "") >= since
      && (p.conclusion?.kind || "none") !== "none" && homeArea(p) && !(seenRecent[p.pmid] && seenRecent[p.pmid] < d))
      .map((p) => ({ p, t: tasteOf(p) })).filter((x) => x.t > -1.5)
      .map((x) => ({ ...x, s: paperScore(x.p, now).score * Math.pow(1.7, x.t) * (re && followHit(x.p, re) ? 1.6 : 1) }))
      .sort((a, b) => b.s - a.s);
    const queues = {};
    for (const x of pool) (queues[homeArea(x.p)] = queues[homeArea(x.p)] || []).push(x.p);
    const sys = {};
    for (const p of plan.papers) { const y = (byId.get(p).systems || [])[0]; if (y) sys[y] = (sys[y] || 0) + 1; }
    for (const p of (Object.keys(queues).length > 1 ? interleave(queues, T.areas) : pool.map((x) => x.p))) {
      if (plan.papers.length >= N) break;
      const y = (p.systems || [])[0];
      if (y && (sys[y] || 0) >= 2) continue;            // no more than two from one organ system
      if (y) sys[y] = (sys[y] || 0) + 1;
      plan.papers.push(p.pmid);
    }
    plan.gen = S.feed?.generated || null;
  }
  plan.n = N;
  // guess the result: two papers a day (one when the brief is short)
  const want = T.guess === "off" ? 0 : plan.papers.length >= 4 ? 2 : plan.papers.length ? 1 : 0;
  plan.guess = (plan.guess || []).filter((p) => plan.papers.includes(p)).slice(0, want);
  for (const p of plan.papers) {
    if (plan.guess.length >= want) break;
    if (!plan.guess.includes(p) && plan.papers.indexOf(p) > 0 && guessable(byId.get(p))) plan.guess.push(p);
  }
  if ((!plan.stories || plan.sn !== T.brief.stories) && S.news) { plan.stories = pickStories(T.brief.stories); plan.sn = T.brief.stories; }
  delete plan.light;                         // Something lighter is gone
  store.set("brief", plan);
  return plan;
}
function pickStories(n) {
  if (!n) return [];
  const newsById = new Map((S.news?.items || []).map((i) => [i.id, i]));
  const mutedSrc = new Set(T.mutedSources || []);
  const tops = topStoryLists(null).flatMap(([label, list, k]) => ((T.mix[k] ?? 1) > 0 ? list.map((st) => ({ st, k, label })) : []))
    .filter(({ st }) => !hiddenByTaste({ type: "news", source: st.sources[0], title: st.title }))
    .map((x) => { const lead = newsById.get(x.st.items?.[0]); return { ...x, t: lead ? Math.max(-2, tasteOf({ ...lead, type: "news" })) : 0 }; })
    .sort((a, b) => (indepOf(b.st) + b.t) - (indepOf(a.st) + a.t) || (a.st.date < b.st.date ? 1 : -1));
  const out = [];
  for (const pass of [1, 2]) {               // one story per kind first, so one busy kind can't take every slot
    for (const { st, label } of tops) {
      if (out.length >= n) break;
      if (out.some((o) => o.title === st.title) || (pass === 1 && out.some((o) => o.label === label))) continue;
      out.push({ title: st.title, items: st.items, sources: st.sources, n: indepOf(st), copies: st.copies, date: st.date, label });
    }
  }
  if (out.length < n) {                      // a quiet week: the newest industry stories instead
    const newest = (S.news?.items || []).filter((i) => kindOf(i) === "industry" && !mutedSrc.has(i.source) && !hiddenByTaste({ ...i, type: "news" }) && !obitHidden(i))
      .slice(0, 12).filter((i) => !out.some((o) => o.items.includes(i.id)));
    for (const i of newest.slice(0, n - out.length)) out.push({ title: i.title, items: [i.id], sources: [i.source], date: i.date, label: newsKinds().industry || "Industry news" });
  }
  return out;
}
function briefList() {
  if (!S.feed && !S.news) return [];
  const plan = briefPlan();
  const byId = new Map((S.feed?.items || []).map((p) => [p.pmid, p]));
  const papers = plan.papers.map((p) => ({ ...byId.get(p), type: "paper", _guess: plan.guess.includes(p) }));
  const classic = T.brief.classic ? classicToday() : null;
  const wide = T.brief.wide ? wideToday() : null;
  const rn = T.brief.foundations && typeof routeNextItem === "function" ? routeNextItem() : null;      // a route you're on takes Foundations' place
  const fd = T.brief.foundations && !rn ? fdState() : null;
  const stories = (plan.stories || []).filter((s) => s.items?.length && !topHidden[storyKey(s)]);
  const reviews = typeof reviewDue === "function" ? reviewDue(new Set([...plan.papers, classic?.pmid, wide?.pmid].filter(Boolean).map(String))) : [];
  const sig = [plan.papers.join(","), plan.guess.join(","), stories.length, classic?.pmid, wide?.pmid, fd?.read, fd?.next, reviews.length,
    typeof lightsSig === "function" ? lightsSig() : ""].join("|");
  const out = [...alertCards(), { type: "brief-cover", key: "brief:cover", sig, plan, classic, wide, fd, stories, reviews: reviews.length }];
  const soon = T.brief.horizon && typeof hzEvents === "function" ? hzEvents(T.brief.hzDays || 7) : [];
  const rd = typeof radarCardItem === "function" ? radarCardItem() : null;
  const wt = typeof watchCardItem === "function" ? watchCardItem() : null;
  const lc = typeof localCardItem === "function" ? localCardItem() : null;
  const nc = typeof nearCardItem === "function" ? nearCardItem() : null;
  const dc = typeof decideCardItem === "function" ? decideCardItem() : null;       // decisions you haven't looked at in a while
  const ct = typeof citeCardItem === "function" ? citeCardItem() : null;
  const wk = typeof weekCardItem === "function" ? weekCardItem() : null;
  if (nc && !T.brief.order) out.push(nc);       // Near Reno right after the cover
  if (dc && !T.brief.order) out.push(dc);       // then decisions waiting
  out.push(...meetingDigestItems());             // a meeting that just ended: what it brought
  if (wk) out.push(wk);
  const storiesCard = { type: "brief-stories", key: "brief:stories", sig: stories.map((s) => s.title).join("|"), stories };
  if (T.brief.order) {                       // your order: each part whole, one after another
    const parts = { near: nc ? [nc] : [], decide: dc ? [dc] : [], horizon: soon.length ? [{ type: "brief-horizon", key: "brief:horizon", sig: soon.map((e) => e.id).join(","), events: soon }] : [],
      radar: rd ? [rd] : [], watch: wt ? [wt] : [], local: lc ? [lc] : [], cites: ct ? [ct] : [], papers, review: reviews, stories: stories.length ? [storiesCard] : [],
      classic: classic ? [classic] : [], wide: wide ? [wide] : [],
      foundations: rn ? [rn] : fd?.next ? [{ type: "fd-next", key: "fd:next", sig: `${fd.next}|${fd.read}`, fd }] : [] };
    const missing = Object.keys(BRIEF_PARTS).filter((k) => !T.brief.order.includes(k));
    const first = (k) => k === "near" || k === "decide";
    const order = [...missing.filter(first), ...T.brief.order, ...missing.filter((k) => !first(k))];   // a new part: quakes and decisions first, the rest last
    order.forEach((k) => out.push(...(parts[k] || [])));
    out.push({ type: "brief-end", key: "brief:end", sig, plan });
    return out;
  }
  // the usual order: the papers, with the other parts spread between them
  const cards = [stories.length ? storiesCard : null, ...reviews,
    soon.length ? { type: "brief-horizon", key: "brief:horizon", sig: soon.map((e) => e.id).join(","), events: soon } : null,
    rd, classic, wt, lc, wide, ct].filter(Boolean);
  if (!papers.length) out.push(...cards);
  else {
    const after = papers.map(() => []);
    cards.forEach((c, i) => after[Math.min(papers.length - 1, Math.floor((i * papers.length) / cards.length))].push(c));
    papers.forEach((p, i) => out.push(p, ...after[i]));
  }
  if (rn) out.push(rn);
  else if (fd?.next) out.push({ type: "fd-next", key: "fd:next", sig: `${fd.next}|${fd.read}`, fd });
  out.push({ type: "brief-end", key: "brief:end", sig, plan });
  return out;
}
function briefCardEl(it) {
  if (it.type === "alert") return alertCardEl(it);
  if (it.type === "deals-head") return dealsHeadEl();
  if (it.type === "brief-horizon") return hzCardEl(it);
  if (it.type === "brief-radar") return radarCardEl(it);
  if (it.type === "brief-watch") return watchCardEl(it);
  if (it.type === "brief-local") return localCardEl(it);
  if (it.type === "brief-near") return nearCardEl(it);
  if (it.type === "brief-decide") return decideCardEl(it);
  if (it.type === "brief-week") return weekCardEl(it);
  if (it.type === "brief-cites") return citeCardEl(it);
  if (it.type === "brief-cover") return briefCoverEl(it);
  if (it.type === "brief-stories") return briefStoriesEl(it);
  if (it.type === "fd-next") return fdNextEl(it);
  if (it.type === "route-next") return routeNextEl(it);
  if (it.type === "papers-head") return papersHeadEl(it);
  if (it.type === "world-head") return worldHeadEl(it);
  if (it.type === "brief-meeting") return meetingDigestEl(it);
  return briefEndEl(it);
}
// the Deals chip's first card: sales and flights ahead (Coming up), and the deal pages, which Readout only links to
function dealsHeadEl() {
  const evs = typeof hzEvents === "function" ? hzEvents(150).filter((e) => e.kind === "sales" || e.kind === "flights").slice(0, 5) : [];
  const links = (S.news?.deals?.links || []).filter((l) => typeof l?.label === "string" && /^https:\/\/[^\s"'<>]{4,300}$/.test(l.url || "")).slice(0, 12);
  const min = S.news?.deals?.min_outlets || 2;
  return el("article", { class: "card brief-card deals-card", "data-key": "deals:head" },
    el("div", { class: "card-meta" }, el("span", { class: "card-journal" }, "Deals"), el("span", {}, "sales and flights from Reno ahead")),
    evs.length ? el("ol", { class: "hz-list" }, evs.map((e) => hzRowEl(e))) : el("p", { class: "nothing" }, "No sales or new flights from Reno in the next five months."),
    links.length ? el("div", { class: "deal-links" }, links.map((l) => el("a", { class: "chip", href: l.url, target: "_blank", rel: "noopener",
      ...(l.note ? { title: l.note } : {}) }, l.label))) : null,
    el("p", { class: "fine", style: "margin:0" }, (S.news?.items || []).some((i) => i.kind === "deals")
      ? `Below: deals ${min} or more independent outlets reported, one card each. The links open each store’s own site.`
      : `No deal has ${min} or more independent outlets reporting it this week; one shows up here when it does. The links open each store’s own site.`));
}
function briefCoverEl(it) {
  const now = new Date();
  const n = it.plan.papers.length, g = it.plan.guess.length;
  const parts = [n ? plural(n, "paper") : null, it.stories.length ? plural(it.stories.length, "story", "stories") : null].filter(Boolean);
  const mins = Math.max(2, Math.round(n * 1.2 + it.stories.length * 0.6 + (it.classic ? 1.5 : 0) + (it.wide ? 1.5 : 0) + (it.fd?.next ? 1 : 0)));
  const m = bannerMeeting() ? null : meetingChips()[0];          // the banner already says it
  return el("article", { class: "card brief-card brief-cover", "data-key": "brief:cover" },
    el("div", { class: "brief-date" },
      el("span", { class: "brief-day" }, now.toLocaleDateString("en-US", { weekday: "long" })),
      el("span", { class: "brief-md" }, now.toLocaleDateString("en-US", { month: "long", day: "numeric" }))),
    el("p", { class: "brief-lede" }, parts.length ? [parts.join(" · "), el("span", { class: "brief-min" }, `${mins} min`)] : "Nothing new in your areas yet",
      g ? el("span", { class: "lang guess-tag" }, `${g} to guess`) : null,
      it.reviews ? el("span", { class: "lang guess-tag" }, `${it.reviews} to review`) : null,
      m ? el("span", { class: "brief-meet" }, `${m.name} ${whenText(m)}`) : null),
    typeof coverLightsEl === "function" ? coverLightsEl() : null,
    el("p", { class: "fine brief-swipe swipe-hint" }, n || it.stories.length ? "Swipe up to start." : "Swipe up for the rest."));
}
function briefStoriesEl(it) {
  const byId = Object.fromEntries((S.news?.items || []).map((i) => [i.id, i]));
  return el("article", { class: "card brief-card top-card", "data-key": "brief:stories" },
    el("div", { class: "card-meta" }, el("span", { class: "card-journal" }, it.stories.length === 1 ? "Today’s story" : "Today’s stories"),
      el("span", {}, "most covered")),
    el("div", { class: "top-lists" }, el("ol", { class: "top-list brief-stories" }, it.stories.map((st) => {
      const first = byId[st.items[0]];
      return el("li", { class: "top-li" }, el("button", { class: "top-open", onclick: () => openStory(st, byId) },
        el("span", { class: "top-meta" }, `${st.label} · ${st.sources.length > 1 ? coverageText(st) : st.sources[0]}`),
        el("span", { class: "top-title" }, st.title),
        first?.summary ? el("span", { class: "news-teaser clamp2" }, first.summary) : null), storyX(st));
    }))));
}
function fdNextEl(it) {
  const L = S.library, p = it.fd.next, c = L.papers[p], m = fdMeta(p) || {};
  return el("article", { class: "card brief-card fd-card", "data-key": "fd:next" },
    el("div", { class: "card-meta" }, el("span", { class: "card-journal" }, "Foundations"), el("span", {}, `${it.fd.read} of ${it.fd.total} read`),
      el("span", { class: "meta-cats" }, `Next: ${fdPartName(p) ? `${fdPartName(p)} · ` : ""}${fdGroupName(m.group)}`)),
    progressEl(it.fd.read, it.fd.total),
    el("div", { class: "concl" }, el("div", { class: "concl-inner" },
      el("h2", { class: "fd-label" }, m.label || c.title),
      el("p", { class: "fd-why-big" }, m.why || ""))),
    footEl(el("span", {}, [c.journal, (c.epub || c.ppub || "").slice(0, 4), c.cites?.n ? `${c.cites.n.toLocaleString()} citations` : null].filter(Boolean).join(" · ")),
      txtBtn("All", { "aria-label": "All Foundations papers", onclick: openFoundations }),
      icBtn(ICONS.abstract, "Abstract", { onclick: () => openAbstract({ ...c, type: "paper" }) }),
      icBtn(ICONS.check, "Mark as read", { onclick: () => { setRead(p, true); updateFeedQuietly(1e9); } })));
}
function briefEndEl(it) {
  const seen = new Set(seenToday.d === localDay() ? seenToday.seen || [] : []);
  const read = it.plan.papers.filter((p) => seen.has(p)).length;
  const q = quizTotals(1);
  const tried = q.r + q.p + q.w;
  return el("article", { class: "card brief-card brief-end", "data-key": "brief:end" },
    el("div", { class: "brief-end-in" },
      el("span", { class: "brief-check" }, icon(ICONS.check)),
      el("h2", {}, "You’re caught up"),
      el("p", {}, it.plan.papers.length ? `${read} of ${plural(it.plan.papers.length, "paper")} read` : "Nothing new in your areas today",
        tried ? ` · called ${q.r}${q.p ? ` (nearly ${q.p})` : ""} of ${tried}` : ""),
      el("div", { class: "link-row", style: "justify-content:center" },
        el("button", { class: "act", onclick: () => { S.kind = "all"; S.topic = null; refreshFeed(); } }, "Keep reading: Field"),
        fdState() ? el("button", { class: "act", onclick: openFoundations }, "Foundations") : null),
      typeof pendingDecisions === "function" && pendingDecisions().length ? el("p", { class: "fine" }, `${plural(pendingDecisions().length, "decision")} waiting. `,
        el("button", { class: "inline-link", onclick: () => { switchTab("tune"); setPane("decide"); } }, "Decide")) : null));
}
