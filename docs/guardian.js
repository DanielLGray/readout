/* Readout — The Guardian, with your Open Platform key.
   This phone asks the Guardian's Content API for its latest world and US news with your free
   developer key, and mixes the stories into World as one more outlet. The key and the stories stay
   on this phone: nothing goes to GitHub, and neither is in backups.
   The Open Platform's terms: for readers' personal, non-commercial use; the headline, byline and the
   Guardian's own summary as supplied, linked to the article, credited "Powered by The Guardian"; no
   copy kept longer than 24 hours, so a story leaves 24 hours after the phone fetched it unless a newer
   fetch brings it again. No pictures (the free key's are thumbnails with their own credits). */
const GU = {
  api: "https://content.guardianapis.com/search",
  name: "The Guardian",
  keepMs: 24 * 36e5,         // the terms' limit for keeping a copy
  everyMs: 36e5,             // ask again when the stories are an hour old, while the app is open (two calls; the key allows 500 a day)
  retryMs: 15 * 6e4,         // after a failure, wait this long
  days: 4,                   // World's other outlets keep their stories this long
  perDay: 4,                 // and add at most this many a day
};
const GU_KEY_RE = /^[A-Za-z0-9-]{16,64}$/;
const GU_SKIP_TONES = new Set(["tone/comment", "tone/editorials", "tone/letters"]);   // opinion
const GU_URL_RE = /^https:\/\/www\.theguardian\.com\/[^\s"'<>]{4,600}$/;

// what's on the phone, gone once it's 24 hours old
function guCache() {
  const c = store.get("guNews", null);
  if (!c || typeof c !== "object") return null;
  if (Array.isArray(c.items) && !(c.at > Date.now() - GU.keepMs)) {
    const kept = c.err ? { err: c.err, errAt: c.errAt } : null;
    store.set("guNews", kept);
    return kept;
  }
  return c;
}
function guId(url) {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < url.length; i++) {
    const c = url.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
    h2 = Math.imul(h2 + c, 2246822519) >>> 0;
  }
  return `gu-${h1.toString(36)}${h2.toString(36)}`;
}
// the Guardian's trail text as plain text (it may carry <strong> and the like)
function guText(html) {
  const s = String(html || "");
  if (!s) return "";
  const doc = new DOMParser().parseFromString(s, "text/html");
  return (doc.body.textContent || "").replace(/\s+/g, " ").trim();
}
// the API's results (newest first) as Readout stories: articles only, no opinion or live blogs,
// World's limits of days and stories a day
function guParse(results, now = Date.now()) {
  const out = [], perDay = {}, seen = new Set();
  const cut = now - GU.days * 864e5;
  for (const r of Array.isArray(results) ? results : []) {
    if (!r || r.type !== "article") continue;
    const url = String(r.webUrl || "");
    if (!GU_URL_RE.test(url) || /\/commentisfree\/|\/live\//.test(url) || seen.has(url)) continue;
    if ((Array.isArray(r.tags) ? r.tags : []).some((t) => GU_SKIP_TONES.has(t?.id))) continue;
    const t = Date.parse(r.webPublicationDate || "");
    const title = String(r.webTitle || "").trim();
    if (!isFinite(t) || t < cut || t > now + 36e5 || !title) continue;
    const date = new Date(t).toISOString().replace(/\.\d{3}Z$/, "Z");
    const day = date.slice(0, 10);
    perDay[day] = (perDay[day] || 0) + 1;
    if (perDay[day] > GU.perDay) continue;
    seen.add(url);
    const by = String(r.fields?.byline || "").replace(/\s+/g, " ").trim();
    out.push({ id: guId(url), title, link: url, source: GU.name, kind: "general", date,
      summary: guText(r.fields?.trailText), by: by ? [by] : [], categories: [], systems: [], gu: 1 });
  }
  return out;
}

// force: true (Update now) asks at once; "pull" (pulling the feed down) when they're 10+ minutes old
async function guRefresh(force) {
  const key = store.get("guKey", "");
  if (!key || !GU_KEY_RE.test(key) || guRefresh.busy) return;
  const c = guCache();
  const minAge = force === true ? 0 : force === "pull" ? 10 * 6e4 : GU.everyMs;
  if (c?.at && Date.now() - c.at < minAge) return;
  if (c?.errAt && Date.now() - c.errAt < (force === true ? 3e4 : GU.retryMs)) return;
  guRefresh.busy = true;
  try {
    const q = new URLSearchParams({ section: "world|us-news", "order-by": "newest", "page-size": "50",
      "show-fields": "trailText,byline", "show-tags": "tone", "api-key": key });
    const r = await fetch(`${GU.api}?${q}`, { cache: "no-store", referrerPolicy: "no-referrer", credentials: "omit" });
    if (r.status === 401 || r.status === 403) throw new Error("The Guardian didn’t accept the key. Check it and save it again.");
    if (r.status === 429) throw new Error("This key’s daily allowance is used up; it resets tomorrow.");
    if (!r.ok) throw new Error(`The Guardian answered ${r.status}. Readout will try again later.`);
    const res = (await r.json())?.response;
    if (res?.status !== "ok" || !Array.isArray(res.results)) throw new Error("The Guardian’s answer didn’t look right. Readout will try again later.");
    store.set("guNews", { at: Date.now(), items: guParse(res.results) });
  } catch (err) {
    const msg = err instanceof TypeError ? "Couldn’t reach the Guardian from this phone." : String(err?.message || err).slice(0, 300);
    store.set("guNews", { ...(guCache() || {}), err: msg, errAt: Date.now() });
  } finally {
    guRefresh.busy = false;
    guChanged();
  }
}

// S.news is the news job's file with the Guardian's stories mixed in (and taken out again when they
// expire), so everything that reads the news sees them as one more outlet
let guRemix = () => {};
(() => {
  let raw = S.news, mix = null, until = 0;
  const build = () => {
    const c = store.get("guKey", "") ? guCache() : null;
    const items = Array.isArray(c?.items) ? c.items : [];
    until = items.length ? c.at + GU.keepMs : 0;
    if (!raw || !Array.isArray(raw.items) || !items.length) return raw;
    const have = new Set(raw.items.map((i) => i.link));
    const add = items.filter((i) => !have.has(i.link));
    const status = { name: GU.name, home: "https://www.theguardian.com", ok: true, url: "Guardian Open Platform, from this phone",
      count: add.length, newest: add.reduce((m, i) => (i.date > m ? i.date : m), "") || null, tried: [], credit: true,
      stale: false, kind: "general", group: "guardian", phone: true };
    return { ...raw, items: [...raw.items, ...add].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)),
      sources: [...(raw.sources || []).filter((s) => s.name !== GU.name), status] };
  };
  mix = build();
  Object.defineProperty(S, "news", {
    configurable: true, enumerable: true,
    get() { if (until && Date.now() > until) mix = build(); return mix; },
    set(v) { raw = v; mix = build(); },
  });
  guRemix = () => { mix = build(); };
})();
function guChanged() {
  guRemix();
  S.exploreKey = null;
  if (typeof markNewsNew === "function") markNewsNew();
  if (S.tab === "feed" && typeof updateFeedQuietly === "function") updateFeedQuietly(Date.now() - (S.shownAt || 0));
  else S.feedDirty = true;
  if (S.tab === "tune" && typeof renderTune === "function") renderTune(true);
}

// the credit the terms ask for, on every Guardian card
const guCreditEl = (it) => (it?.gu ? el("p", { class: "gu-credit" }, "Powered by The Guardian") : null);

// ── Tune → You: the key ─────────────────────────────────────────────────
function guStateText() {
  const c = guCache();
  if (!store.get("guKey", "")) return [false, "Not set"];
  if (c?.err && (!c.at || c.errAt > c.at)) return [false, "Not working"];
  return [true, "On this phone"];
}
function guKeySection() {
  const key = store.get("guKey", ""), c = guCache();
  const n = Array.isArray(c?.items) ? c.items.length : 0;
  const input = el("input", { type: "password", class: "text-in", placeholder: "Paste your Open Platform key", "aria-label": "Guardian Open Platform key",
    autocomplete: "off", autocapitalize: "off", spellcheck: "false", enterkeyhint: "done" });
  const save = () => {
    const v = input.value.trim();
    if (!GU_KEY_RE.test(v)) { toast("That doesn’t look like an Open Platform key"); return; }
    store.set("guKey", v); store.set("guNews", null); toast("Key saved on this phone. Getting the Guardian’s stories…");
    guRefresh(true); rerender();
  };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); save(); } });
  const remove = () => {
    store.set("guKey", ""); store.set("guNews", null); guChanged();
    toast("Key removed. The Guardian’s stories are gone from this phone."); rerender();
  };
  return el("section", { class: "sect", id: "tune-guardian" }, el("h2", {}, "The Guardian"),
    el("p", { class: "sub" }, key
      ? "On. This phone gets the Guardian’s latest world and US news every couple of hours and adds it to U.S. & World, up to four stories a day, without opinion pieces or live blogs."
      : "Optional. With your free Open Platform developer key, this phone adds the Guardian’s world and US news to U.S. & World. The Guardian turns away the news job on GitHub, so the phone asks instead."),
    key ? [
      el("p", { class: "fine" }, "The key is saved on this phone only (not in backups) and sent only to content.guardianapis.com.",
        c?.at ? ` Last update ${ago(new Date(c.at).toISOString())}: ${plural(n, "story", "stories")}.` : "",
        c?.err && (!c.at || c.errAt > c.at) ? [" ", el("span", { class: "warn-text" }, c.err)] : ""),
      el("div", { class: "link-row" },
        el("button", { class: "act", onclick: () => { toast("Getting the Guardian’s stories…"); guRefresh(true); } }, "Update now"),
        el("button", { class: "act danger", onclick: remove }, "Remove key"))]
      : el("div", { class: "word-add" }, input, el("button", { class: "act", onclick: save }, "Save")),
    el("p", { class: "fine" }, "As the Open Platform’s terms ask: the headline, byline and the Guardian’s own summary as it supplies them, each linked to the article and marked “Powered by The Guardian”, for your personal, non-commercial use. Each story is kept on this phone for at most 24 hours after it was fetched. No pictures."));
}
