// Which way of opening a link gets a New York Times article into the NYT app, from Readout on the Home Screen?
// iOS doesn't say, and it differs by how the link is opened, so this page lets you try each on your phone.
(() => {
  const NYT = /^https:\/\/www\.nytimes\.com\/20\d\d\/[\w\-./%]+$/;     // an article: the year comes first in its address
  const box = document.getElementById("lt-tests"), about = document.getElementById("lt-article");

  function row(n, title, what, attrs) {
    const li = document.createElement("li");
    const b = document.createElement("b"); b.textContent = `${n}. ${title}`;
    const p = document.createElement("p"); p.textContent = what;
    const a = document.createElement("a"); a.className = "lt-go"; a.textContent = `Try ${n}`;
    for (const [k, v] of Object.entries(attrs)) a.setAttribute(k, v);
    li.append(b, p, a);
    return li;
  }

  function build(link, title) {
    about.textContent = title ? `The article: “${title}”` : "The article: the New York Times front page (no article was found in today’s news).";
    const bare = link.replace(/^https:\/\//, "");
    const handoff = `${new URL("handoff.html", location.href).href}?u=${encodeURIComponent(link)}`;
    box.replaceChildren(
      row(1, "As Readout opens it now", "In a new window: on the Home Screen, that’s Readout’s own browser sheet.", { href: link, target: "_blank", rel: "noopener" }),
      row(2, "In the same window", "Replaces this page instead of opening a new window.", { href: link }),
      row(3, "The NYT app’s own link, to this article", "A link only the NYT app answers to. iOS may first ask “Open in NYTimes?”", { href: `nytimes://${bare}` }),
      row(4, "The NYT app’s own link, on its own", "Should simply open the NYT app (its front page): this shows whether it answers to its own link at all.", { href: "nytimes://" }),
      row(5, "Through a Readout page in a new window", "Opens a page with one button; tap that button there.", { href: handoff, target: "_blank", rel: "noopener" }),
      row(6, "Through Safari", "Opens that one-button page in Safari itself; tap the button there.", { href: `x-safari-${handoff}` }));
  }

  fetch("data/news.json").then((r) => r.json()).then((d) => {
    const it = (Array.isArray(d.items) ? d.items : []).find((i) => i && typeof i.link === "string" && NYT.test(i.link));
    if (it) build(it.link, typeof it.title === "string" ? it.title : "");
    else build("https://www.nytimes.com/", "");
  }).catch(() => build("https://www.nytimes.com/", ""));
})();
