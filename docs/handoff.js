// A page with one plain link to a New York Times article (from ?u=), for you to tap: iOS hands a tapped link
// to the app that claims it, where a link opened any other way may stay in the browser. Only nytimes.com
// articles: any other address leaves the link on the NYT front page.
(() => {
  const u = new URLSearchParams(location.search).get("u") || "";
  if (/^https:\/\/www\.nytimes\.com\/20\d\d\/[\w\-./%]+$/.test(u)) document.getElementById("go").href = u;
})();
