/* Readout — one card per story. Several outlets (and one outlet's several pieces) on the same
   news become one card: the headline that best sums up the coverage, and the others under
   "More on this". Stories are found by the words their headlines and summaries share, weighted
   by how rare each word is in the week's news (so "Trump" or "says" alone ties nothing together),
   among pieces published within three days of each other. Worked out once per news update.
   Tune → Feed → Feed mix → One card per story turns it off. */
const STORY = {
  days: 7,              // only the last week's news is grouped
  gapMs: 72 * 36e5,     // a story's pieces all fall within three days
  match: 0.2,           // how alike (cosine of the word weights) a piece and a story must be
  summary: 400,         // how much of each summary counts
};
const STORY_STOP = new Set(("a an the and or but nor of to in on at by for from with without into onto over under about after before " +
  "as is are was were be been being has have had do does did not no its it it's this that these those their there they them he she his her " +
  "we our you your i me my who whom whose what which when where why how than then so if also just only more most less least very " +
  "says said say saying tells told new news latest live update updates updated report reports reported week weeks day days today " +
  "yesterday tomorrow year years month months time times first last next one two three four five could would should will may might " +
  "can cannot must amid against among between during while since until up down out off back still now here around across " +
  "after-hours mr mrs ms dr people person way ways get gets got make makes made take takes took see sees seen go goes going come " +
  "comes came want wants know knows help helps need needs show shows use uses used look looks call calls called set sets " +
  "jan feb mar apr jun jul aug sep sept oct nov dec january february march april june july august september october november december " +
  "monday tuesday wednesday thursday friday saturday sunday morning evening night " +
  "quiz photo photos video videos podcast episode roundup explainer explained takeaway takeaways opinion analysis interview watch listen read").split(" "));
// adjectives of place count as the place: "Spanish voters" and "Spain's election" are about one country
const STORY_PLACE = { spanish: "spain", french: "france", german: "germany", british: "britain", english: "england", irish: "ireland",
  italian: "italy", portuguese: "portugal", dutch: "netherlands", belgian: "belgium", swiss: "switzerland", austrian: "austria",
  polish: "poland", hungarian: "hungary", czech: "czechia", greek: "greece", turkish: "turkey", russian: "russia", ukrainian: "ukraine",
  belarusian: "belarus", swedish: "sweden", norwegian: "norway", danish: "denmark", finnish: "finland", romanian: "romania",
  serbian: "serbia", israeli: "israel", palestinian: "palestine", iranian: "iran", iraqi: "iraq", syrian: "syria", lebanese: "lebanon",
  saudi: "saudi", egyptian: "egypt", chinese: "china", japanese: "japan", korean: "korea", taiwanese: "taiwan", indian: "india",
  pakistani: "pakistan", afghan: "afghanistan", australian: "australia", canadian: "canada", mexican: "mexico", brazilian: "brazil",
  argentine: "argentina", argentinian: "argentina", venezuelan: "venezuela", colombian: "colombia", cuban: "cuba", chilean: "chile",
  peruvian: "peru", nigerian: "nigeria", kenyan: "kenya", ethiopian: "ethiopia", sudanese: "sudan", african: "africa",
  european: "europe", american: "america", americans: "america" };
function storyWords(text) {
  return String(text || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[’']s\b/g, "").split(/[^a-z0-9]+/).filter(Boolean).map((w) => {
      if (STORY_PLACE[w]) return STORY_PLACE[w];
      if (w.length > 4 && /[^s]s$/.test(w) && !/(?:us|is|ss)$/.test(w)) {
        w = w.endsWith("ies") ? `${w.slice(0, -3)}y` : /(?:ch|sh|x|z)es$/.test(w) ? w.slice(0, -2) : w.slice(0, -1);
      }
      return STORY_PLACE[w] || w;
    }).filter((w) => w.length > 2 && !/^\d+$/.test(w) && !STORY_STOP.has(w));
}
// names: words written with a capital in the middle of a sentence (in summaries, and in headlines written
// in sentence case), most of the times they're written; a shared rare name is what ties pieces to one event
function storyNames(items) {
  const cap = new Map(), low = new Map();
  const count = (text) => {
    for (const sent of String(text || "").split(/[.!?:;]\s+|\n/)) {
      const words = sent.split(/\s+/).filter(Boolean);
      words.forEach((raw, i) => {
        const m = raw.match(/^[“"‘'(]*([A-Za-zÀ-ÿ][\w’'À-ÿ-]*)/);
        if (!m || i === 0) return;
        for (const w of storyWords(m[1])) (/^[A-ZÀ-Þ]/.test(m[1]) ? cap : low).set(w, ((/^[A-ZÀ-Þ]/.test(m[1]) ? cap : low).get(w) || 0) + 1);
      });
    }
  };
  for (const it of items) {
    const t = String(it.title || ""), ws = t.split(/\s+/).filter((w) => w.length > 3);
    if (ws.length && ws.filter((w) => /^[A-Z]/.test(w)).length / ws.length < 0.6) count(t);     // sentence-case headlines only
    count(String(it.summary || "").slice(0, STORY.summary));
  }
  const names = new Set();
  for (const [w, n] of cap) if (n >= 2 && n >= 3 * (low.get(w) || 0)) names.add(w);
  return names;
}
// a piece's words: the headline's count twice
function storyTerms(it) {
  const tf = new Map();
  for (const w of storyWords(it.title)) tf.set(w, (tf.get(w) || 0) + 2);
  for (const w of storyWords(String(it.summary || "").slice(0, STORY.summary))) tf.set(w, (tf.get(w) || 0) + 1);
  return tf;
}
const storyNorm = (v) => { let s = 0; for (const x of v.values()) s += x * x; return Math.sqrt(s) || 1; };
function storyCos(a, b) {
  const [s, l] = a.size < b.size ? [a, b] : [b, a];
  let dot = 0;
  for (const [k, x] of s) { const y = l.get(k); if (y) dot += x * y; }
  return dot / (storyNorm(a) * storyNorm(b));
}
// the week's news in stories: { of: id → story key, groups: key → [{ id, fit }], newest first }.
// `publisher` names the newsroom behind an outlet (NPR's feeds are one): one newsroom's pieces join
// only when they're nearly the same, so a series (a daily picture, a weekly roundup) stays apart.
function buildStories(items, now = Date.now(), publisher = (s) => s) {
  const cut = now - STORY.days * 864e5;
  const recent = items.filter((i) => i && i.kind !== "deals" && i.title && Date.parse(i.date) >= cut);
  const terms = recent.map(storyTerms);
  const df = new Map();
  for (const t of terms) for (const w of t.keys()) df.set(w, (df.get(w) || 0) + 1);
  const N = recent.length || 1;
  const names = storyNames(recent);
  const vec = terms.map((t) => {
    const v = new Map();
    for (const [w, n] of t) { const idf = Math.log(N / df.get(w)); if (idf > 0.7) v.set(w, n * idf); }    // in half the news or more: no help
    return v;
  });
  const when = recent.map((i) => Date.parse(i.date));
  const pub = recent.map((i) => publisher(i.source));
  // an anchor: a name that's rare this week (Spain, Sánchez, Nvidia; not Trump), or a word only a story's
  // pieces use; two pieces are one event when they share an anchor and two more telling words
  const anchor = (w) => (names.has(w) && df.get(w) <= Math.max(3, 0.02 * N)) || df.get(w) <= 2;
  // names more than one newsroom uses this week (a host's or writer's name is in only their own pieces)
  const wide = new Map();
  vec.forEach((v, k) => { for (const w of v.keys()) if (names.has(w)) (wide.get(w) || wide.set(w, new Set()).get(w)).add(pub[k]); });
  const posting = new Map();
  vec.forEach((v, k) => { for (const w of v.keys()) if (anchor(w)) (posting.get(w) || posting.set(w, []).get(w)).push(k); });
  const simMemo = new Map();
  const sim = (a, b) => {
    const key = a < b ? a * 1e5 + b : b * 1e5 + a;
    if (!simMemo.has(key)) simMemo.set(key, storyCos(vec[a], vec[b]));
    return simMemo.get(key);
  };
  const edges = [], tried = new Set();
  for (const ks of posting.values()) {
    if (ks.length > 40) continue;                  // not rare after all
    for (let x = 0; x < ks.length; x++) {
      for (let y = x + 1; y < ks.length; y++) {
        const a = ks[x], b = ks[y], key = a * 1e5 + b;
        if (tried.has(key)) continue;
        tried.add(key);
        if (Math.abs(when[a] - when[b]) > STORY.gapMs) continue;
        let n = 0, nm = 0;
        for (const w of vec[a].keys()) if (vec[b].has(w)) { n++; if (names.has(w) && anchor(w) && wide.get(w).size > 1) nm++; }
        const c = sim(a, b);
        // one newsroom's pieces: nearly the same, or two rare names in common (Pedro Sánchez), not a series;
        // within half a day, that's its running coverage of one event, and joins its story outright
        const own = pub[a] === pub[b], close = Math.abs(when[a] - when[b]) <= 12 * 36e5;
        if (n < 3) continue;
        if (!own ? c >= STORY.match : c >= 0.5 || (nm >= 2 && c >= (close ? 0.75 : 1) * STORY.match)) edges.push([c, a, b, own && nm >= 2 && close]);
      }
    }
  }
  // strongest ties first; two groups join when all their pieces fall within three days and, on
  // average, they're alike (so one loose tie can't chain unrelated news together)
  edges.sort((p, q) => q[0] - p[0]);
  const group = recent.map((_, k) => [k]), at = recent.map((_, k) => k);
  for (const [, a, b, sure] of edges) {
    const A = group[at[a]], B = group[at[b]];
    if (A === B) continue;
    const ts = [...A, ...B].map((k) => when[k]);
    if (Math.max(...ts) - Math.min(...ts) > STORY.gapMs) continue;
    let tot = 0;
    for (const i of A) for (const j of B) tot += sim(i, j);
    if (!sure && tot / (A.length * B.length) < STORY.match) continue;
    const [big, small] = A.length >= B.length ? [A, B] : [B, A];
    for (const k of small) { big.push(k); at[k] = at[big[0]]; }
    small.length = 0;
  }
  const of = new Map(), out = new Map();
  for (const g of group) {
    if (g.length < 2) continue;
    const key = `st:${g.map((k) => recent[k].id).sort()[0]}`;
    // each piece's likeness to the rest: the most typical one leads
    const fit = (k) => g.reduce((s, j) => s + (j === k ? 0 : sim(k, j)), 0) / (g.length - 1);
    out.set(key, g.slice().sort((a, b) => when[b] - when[a]).map((k) => ({ id: recent[k].id, fit: Math.round(fit(k) * 100) / 100 })));
    for (const k of g) of.set(recent[k].id, key);
  }
  return { of, groups: out };
}

// worked out once per news update (the Guardian's stories, from the phone, included)
let storyMemo = [undefined, null];
function storiesNow() {
  const news = S.news;
  if (storyMemo[0] === news) return storyMemo[1];
  const pubOf = new Map((news?.sources || []).map((s) => [s.name, s.group || s.name]));
  const st = Array.isArray(news?.items) ? buildStories(news.items, Date.now(), (s) => pubOf.get(s) || s) : { of: new Map(), groups: new Map() };
  storyMemo = [news, st];
  return st;
}
const byNewest = (a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0);
// one card per story: each story's pieces in `list` folded into one, the lead, at the place of the
// story's newest piece. The lead is, of the last day's pieces, one from the outlet you lean toward most
// (The New York Times, unless you've rated outlets), then the most typical; the rest ride along
// (`_more`). A story you swiped away stays away unless pieces came out after that day; one you hid
// in its sheet stays away for two weeks.
function foldStories(list, drop = () => {}) {
  const st = storiesNow();
  if (!st.groups.size) return list;
  const present = new Map();
  for (const it of list) { const k = st.of.get(it.id); if (k) (present.get(k) || present.set(k, []).get(k)).push(it); }
  const card = new Map();          // story → the card (null: the story is away), at its newest piece
  for (const [k, its] of present) {
    if (its.length < 2) continue;
    its.sort(byNewest);
    const fit = new Map(st.groups.get(k).map((x) => [x.id, x.fit]));
    const gone = its.map((i) => cleared[saveKey(i)]).filter((v) => typeof v === "string" && !v.startsWith("z:")).sort().pop();
    const cand = its.filter((i) => !isCleared(saveKey(i)) && (!gone || localDay(new Date(i.date)) > gone));
    if (!cand.length || topHidden[its[its.length - 1].id]) { card.set(k, null); continue; }
    const newest = Date.parse(cand[0].date);
    const lean = (i) => (typeof tasteW === "function" ? tasteW(`src:${i.source}`) : 0);    // an outlet you (or Readout) lean toward leads
    const lead = cand.filter((i) => newest - Date.parse(i.date) <= 24 * 36e5)
      .sort((a, b) => lean(b) - lean(a) || (fit.get(b.id) || 0) - (fit.get(a.id) || 0) || (b.summary || "").length - (a.summary || "").length)[0];
    card.set(k, { at: its[0].id, it: { ...lead, _more: its.filter((i) => i.id !== lead.id), _story: k } });
  }
  const out = [];
  for (const it of list) {
    const k = st.of.get(it.id);
    if (!k || !card.has(k)) { out.push(it); continue; }
    const c = card.get(k);
    if (c && c.at === it.id) out.push(c.it);
    else drop("story");
  }
  return out;
}
// "2 more on this: NPR, BBC": opens the story's sheet, every outlet's piece with its summary
function moreOnEl(it) {
  const more = it._more || [];
  if (!more.length) return null;
  const names = [...new Set(more.map((m) => srcName(m.source)))];
  const who = names.length > 3 ? `${names.slice(0, 3).join(", ")} +${names.length - 3}` : names.join(", ");
  return el("button", { class: "more-on", onclick: (e) => { e.stopPropagation(); openStoryOf(it); } },
    `${more.length} more on this: ${who}`);
}
function openStoryOf(it) {
  const all = [it, ...(it._more || [])].sort(byNewest);
  const pubOf = new Map((S.news?.sources || []).map((s) => [s.name, s.group || s.name]));
  const st = { title: it.title, date: all[0].date, sources: [...new Set(all.map((i) => i.source))].sort(),
    n: new Set(all.map((i) => pubOf.get(i.source) || i.source)).size, items: all.map((i) => i.id) };
  openStory(st, Object.fromEntries(all.map((i) => [i.id, i])));
}
