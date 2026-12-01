/* Readout — Decisions: what Readout noticed that needs your say, in one place (Tune → Decide).
   From your reading: kinds of news you open far more or far less than the rest, outlets you keep
   clearing or saving from, papers you clear as weak (the last 30 days on this phone). What Readout
   learned: strong leanings it picked up from what you opened, saved and rated, to keep as your
   own choice (it then never fades) or to forget. Needs attention: a news outlet the job hasn't
   been able to read for a day or more, or whose feed stopped bringing stories (30 days), a key
   that stopped working (the Guardian's, Alpha Vantage's, or the GitHub token that starts updates
   from this phone), and a saved paper retracted or flagged since (cites.js), which Today brings
   up right away.
   Nothing changes until you tap; Not now puts one off for a month. When something has waited a
   while and you haven't looked (a week, or what you choose), Today brings it up, and a dot on
   the Tune tab says something new is waiting. Loaded last. */
"use strict";

const DECIDE_AFTER = [[3, "3 days"], [7, "A week"], [14, "2 weeks"], [0, "Never"]];
let decideSeen = store.get("decideSeen", null);           // decision → when it first came up (ms)
if (!decideSeen || typeof decideSeen !== "object" || Array.isArray(decideSeen)) decideSeen = {};
const decidedAt = () => { const t = store.get("decidedAt", 0); return Number.isFinite(t) ? t : 0; };    // when you last looked (ms)

// strong learned leanings, not yet your own choice in Rate
function learnedDecisions() {
  const cut = localDay(daysAgo(30));
  return Object.entries(T.learned || {})
    .filter(([f, w]) => T.taste[f] == null && Math.abs(w) >= 1 && !(hintsOff[`lean:${f}`] >= cut))
    .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 5)
    .map(([f, w]) => {
      const [name, kind] = featureName(f);
      const up = w > 0;
      return { id: `lean:${f}`, group: "learned",
        text: `Readout learned that you ${up ? "lean toward" : "lean away from"} ${name} (${kind.toLowerCase()}), from what you ${up ? "opened, saved and liked" : "marked Less like this"}. Learned leanings fade; your own choice doesn’t.`,
        label: up ? "Keep it: More" : "Keep it: Less",
        apply: () => { setTaste(f, up ? 1 : -1); toast(`${name}: ${up ? "More" : "Less"}, as your own choice. Change it in Rate.`); },
        alt: ["Forget it", () => { const l = { ...T.learned }; delete l[f]; setTune({ learned: l }); toast(`Readout forgot what it learned about ${name}`); }] };
    });
}
// an outlet the news job can't read (a day or more), or whose feed stopped bringing stories, and a
// key that stopped working
const openNewsJob = () => { switchTab("tune"); setPane("you", "tune-job-news"); };
// what the last try said, in a few words: "the site answered 403", "its feed was empty"
function feedWhy(s) {
  const t = (s.tried || []).join(" ");
  const code = t.match(/HTTP (\d{3})|\b(\d{3}) from\b/);
  if (code) return ` (the site answered ${code[1] || code[2]})`;
  if (/no (?:matching )?stories/.test(t)) return " (its feed was empty)";
  return "";
}
function attentionDecisions() {
  const out = typeof retractDecisions === "function" ? retractDecisions() : [], cut = localDay(daysAgo(30));
  for (const s of S.news?.sources || []) {
    if (s.phone) continue;                                              // the Guardian: its own line below
    const since = Date.parse(s.failing_since || "");
    if (!s.ok && since && Date.now() - since >= 864e5) {
      out.push({ id: `feed:${s.name}:down`, group: "attention", stay: true,
        text: `The news job hasn’t been able to read ${srcName(s.name)} since ${fmtDate(s.failing_since.slice(0, 10))}${feedWhy(s)}. Its address may have changed, or the site may be turning the job away; its stories have stopped coming in.`,
        label: "See the outlets", apply: openNewsJob });
    } else if (s.ok && s.stale && s.newest) {
      out.push({ id: `feed:${s.name}:stale`, group: "attention", stay: true,
        text: `${srcName(s.name)}’s newest story is from ${fmtDate(s.newest.slice(0, 10))}. Its feed still answers but brings nothing new, so it may have moved.`,
        label: "See the outlets", apply: openNewsJob });
    }
  }
  const gh = typeof ghToken === "function" && ghToken() ? store.get("ghErr", null) : null;
  if (gh?.msg) {
    out.push({ id: "fix:github", group: "attention", stay: true,
      text: `Readout couldn’t start updates on GitHub (${fmtDate(new Date(gh.at).toISOString().slice(0, 10))}): ${gh.msg} Until then the news waits for GitHub’s own schedule, which runs hours late.`,
      label: "Open its settings", apply: () => { switchTab("tune"); setPane("you", "tune-token"); } });
  }
  const g = typeof guCache === "function" && store.get("guKey", "") ? guCache() : null;
  if (g?.err && (!g.at || g.errAt > g.at)) {
    out.push({ id: "fix:guardian", group: "attention", text: `The Guardian’s stories aren’t coming in: ${g.err}`,
      label: "Open its settings", apply: () => { switchTab("tune"); setPane("you", "tune-guardian"); }, stay: true });
  }
  const e = store.get("avKey", "") ? store.get("earn", null) : null;
  if (e?.err && (!e.at || e.errAt > e.at)) {
    out.push({ id: "fix:alphavantage", group: "attention", text: `Earnings dates aren’t coming in: ${e.err}`,
      label: "Open its settings", apply: () => { switchTab("tune"); setPane("feed", "tune-horizon"); }, stay: true });
  }
  return out.filter((d) => !(hintsOff[d.id] >= cut));
}
// everything waiting, each noted the day it first came up
function pendingDecisions() {
  const list = [...attentionDecisions(), ...readingHints(Infinity).map((h) => ({ ...h, group: "reading" })), ...learnedDecisions()];
  const now = Date.now();
  let changed = false;
  for (const d of list) if (!(decideSeen[d.id] > 0)) { decideSeen[d.id] = now; changed = true; }
  const live = new Set(list.map((d) => d.id));
  for (const k of Object.keys(decideSeen)) if (!live.has(k) && !(decideSeen[k] > now - 60 * 864e5)) { delete decideSeen[k]; changed = true; }
  if (changed) store.set("decideSeen", decideSeen);
  return list;
}
// new since you last looked: the dot on the Tune tab
const unseenDecisions = (list = pendingDecisions()) => list.filter((d) => decideSeen[d.id] > decidedAt());
function markDecided() { store.set("decidedAt", Date.now()); updateDecideDot(); }
function updateDecideDot() {
  const tab = document.querySelector('.tab[data-tab="tune"]');
  if (!tab) return;
  let n = 0;
  try { n = unseenDecisions().length; } catch { /* news or stats not in yet */ }
  tab.classList.toggle("has-dot", n > 0);
  tab.setAttribute("aria-label", n ? `Tune, ${plural(n, "decision")} waiting` : "Tune");
}

function decisionEl(d, done) {
  const notNow = () => { hintsOff[d.id] = localDay(); store.set("hintsOff", hintsOff); done(); };
  return el("div", { class: "hint" },
    el("p", {}, d.text),
    el("div", { class: "link-row", style: "margin:0" },
      d.link ? el("a", { class: "act", href: d.link[1], target: "_blank", rel: "noopener" }, d.link[0]) : null,
      el("button", { class: "act", onclick: () => { d.apply(); if (!d.stay) done(); } }, d.label),
      d.alt ? el("button", { class: "act", onclick: () => { d.alt[1](); done(); } }, d.alt[0]) : null,
      d.noLater ? null : el("button", { class: "act", onclick: notNow }, "Not now")));
}

// ── Tune → Decide ──────────────────────────────────────────────────────────
function decidePane() {
  const list = pendingDecisions();
  const last = decidedAt();
  markDecided();                                    // looking counts as going through them
  const done = () => { updateDecideDot(); rerender(); };
  const part = (group, title, sub) => {
    const l = list.filter((d) => d.group === group);
    return l.length ? el("section", { class: "sect", id: `tune-decide-${group}` }, el("h2", {}, title), sub ? el("p", { class: "sub" }, sub) : null,
      el("div", { class: "hints" }, l.map((d) => decisionEl(d, done)))) : null;
  };
  const after = T.decideAfter;
  return [
    el("section", { class: "sect", id: "tune-decide" }, el("h2", {}, "Decisions"),
      el("p", { class: "sub" }, list.length
        ? `${plural(list.length, "thing")} Readout noticed and would like your say on. Nothing changes until you tap; Not now puts one off for a month.`
        : "Nothing to decide right now. Readout looks at your last 30 days of reading each time you come here, and at what it has learned."),
      last && Date.now() - last > 36e5 ? el("p", { class: "fine" }, `You last looked ${ago(new Date(last).toISOString())}.`) : null),
    part("attention", "Needs attention"),
    part("reading", "From your reading", "The last 30 days on this phone."),
    part("learned", "What Readout learned", "From what you opened, saved and rated. Keep one as your own choice in Rate, or forget it."),
    el("section", { class: "sect", id: "tune-decide-when" },
      segPick("Bring them to Today after", DECIDE_AFTER, after, (v) => { setTune({ decideAfter: Number(v) }); rerender(); },
        after ? `When something has waited this long and you haven’t been here, Today shows it near the top. A dot on Tune means something new is waiting.`
          : "Today won’t show them; the dot on Tune still says when something new is waiting.")),
  ];
}

// ── Today: decisions you haven't looked at in a while ────────────────────
function decideCardItem() {
  const after = T.decideAfter;
  const list = pendingDecisions();
  if (!list.length) return null;
  if (list.some((d) => d.urgent)) return { type: "brief-decide", key: "brief:decide", sig: list.map((d) => d.id).join(","), list, last: decidedAt() };
  if (!after) return null;
  const cut = Date.now() - after * 864e5;
  const last = decidedAt();
  if (last > cut) return null;                                            // you looked recently
  if (!list.some((d) => decideSeen[d.id] <= cut)) return null;           // nothing has waited long enough
  return { type: "brief-decide", key: "brief:decide", sig: list.map((d) => d.id).join(","), list, last };
}
function decideCardEl(it) {
  const card = el("article", { class: "card brief-card decide-card", "data-key": "brief:decide" });
  const draw = () => {
    const list = pendingDecisions().sort((a, b) => (b.urgent ? 1 : 0) - (a.urgent ? 1 : 0));     // a retracted paper first
    if (!list.length) { card.replaceWith(el("div", { hidden: true })); updateDecideDot(); return; }
    card.replaceChildren(
      el("div", { class: "card-meta" }, el("span", { class: "card-journal" }, "Decisions"),
        el("span", {}, `${list.length} waiting${it.last ? ` · you last looked ${ago(new Date(it.last).toISOString())}` : ""}`)),
      el("div", { class: "hints" }, list.slice(0, 2).map((d) => decisionEl(d, () => { updateDecideDot(); draw(); }))),
      footEl(list.length > 2 ? el("span", {}, `${list.length - 2} more`) : null,
        txtBtn("All decisions", { onclick: () => { switchTab("tune"); setPane("decide"); } })));
  };
  draw();
  return card;
}
