// Which way of opening a link gets a New York Times article into the NYT app, from Readout on the Home Screen?
// iOS doesn't say, and it differs by how the link is opened, so this page lets you try each on your phone.
// Round 1 (Dec 17): opening it as a link, in either window or through a page, went to Firefox (the default
// browser), and the NYT app's own link (nytimes://) and Safari's (x-safari-https://) did nothing. Round 2: is
// it the phone (Notes), or how Readout opens it (by script; another app's link), and does a Shortcut get through?
// Round 2 on the phone: from Notes (7) the article opens in the NYT app, so iOS is fine with NYT links and it's
// Readout's handoff to the default browser that skips the app. 12: the same Shortcut from the share sheet,
// which needs no app link from Readout at all.
(() => {
  const NYT = /^https:\/\/www\.nytimes\.com\/20\d\d\/[\w\-./%]+$/;     // an article: the year comes first in its address
  const box = document.getElementById("lt-tests"), about = document.getElementById("lt-article");
  const SHORTCUT = "Open in NYT";

  function row(n, title, what, act) {
    const li = document.createElement("li");
    const b = document.createElement("b"); b.textContent = `${n}. ${title}`;
    li.append(b);
    for (const t of [].concat(what)) { const p = document.createElement("p"); p.textContent = t; li.append(p); }
    li.append(act);
    return li;
  }
  const link = (label, attrs) => {
    const a = document.createElement("a"); a.className = "lt-go"; a.textContent = label;
    for (const [k, v] of Object.entries(attrs)) a.setAttribute(k, v);
    return a;
  };
  const button = (label, onclick) => {
    const a = document.createElement("button"); a.type = "button"; a.className = "lt-go"; a.textContent = label;
    a.addEventListener("click", onclick);
    return a;
  };

  function build(url, title) {
    about.textContent = title ? `The article: “${title}”` : "The article: the New York Times front page (no article was found in today’s news).";
    const copy = button("Copy the link", async (e) => {
      try { await navigator.clipboard.writeText(url); e.target.textContent = "Copied"; } catch { e.target.textContent = "Couldn’t copy"; }
    });
    const run = `shortcuts://run-shortcut?name=${encodeURIComponent(SHORTCUT)}&input=text&text=${encodeURIComponent(url)}`;
    box.replaceChildren(
      row(7, "In Notes, away from Readout", ["Copy the link, paste it into a note, and tap it there.",
        "If it opens the NYT app: your iPhone is fine with NYT links, and it’s only how Readout opens them. If it opens Firefox: press and hold the link in the note and choose “Open in NYTimes” (iOS remembers that), then try 1 below again."], copy),
      row(8, "Opened by Readout’s script", "The same link, opened the way Readout’s code opens a window rather than as a link you tap.",
        button("Try 8", () => window.open(url, "_blank"))),
      row(9, "Another app’s own link: Shortcuts", "Should open the Shortcuts app. If nothing happens, Readout can’t open any app by its own link, which would explain 3, 4 and 6.",
        link("Try 9", { href: "shortcuts://" })),
      row(10, "The NYT app’s own link, opened by script", "Like 4, but opened by Readout’s code. iOS may ask “Open in NYTimes?”",
        button("Try 10", () => window.open("nytimes://", "_blank"))),
      row(11, "Through a Shortcut you make once", [`Make it once, in the Shortcuts app: tap +, add the action “Open URLs”, tap its URL and choose Shortcut Input. Name the shortcut “${SHORTCUT}”. Then open its details (the ⓘ, or the name at the top) and turn on “Show in Share Sheet” (that’s for 12). Tap Done.`,
        "Then tap below: if 9 opened Shortcuts, this runs the shortcut, which hands the article to iOS the way Notes does."], link("Try 11", { href: run })),
      row(12, "The same Shortcut, from the share sheet", `Opens the share sheet with the article: choose “${SHORTCUT}” there (scroll the row of actions, or Edit Actions to put it near the top). Works even if 9 didn’t.`,
        button("Try 12", async (e) => {
          try { await navigator.share({ url }); } catch (err) { if (err?.name !== "AbortError") e.target.textContent = "This phone’s browser can’t share from here"; }
        })),
      row(1, "As Readout opens it now", "To try again after fixing it in Notes (7).", link("Try 1", { href: url, target: "_blank", rel: "noopener" })));
  }

  fetch("data/news.json").then((r) => r.json()).then((d) => {
    const it = (Array.isArray(d.items) ? d.items : []).find((i) => i && typeof i.link === "string" && NYT.test(i.link));
    if (it) build(it.link, typeof it.title === "string" ? it.title : "");
    else build("https://www.nytimes.com/", "");
  }).catch(() => build("https://www.nytimes.com/", ""));
})();
