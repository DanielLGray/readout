// Lints the app's scripts as the page loads them: joined in index.html's order (they share one global
// scope), then reports each problem at its own file and line. The service worker is checked on its own.
// Exits 1 on any error; warnings are listed but don't fail.  Run: npm ci --ignore-scripts && node run.mjs
import { ESLint } from "eslint";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const docs = new URL("../../docs/", import.meta.url);
const html = readFileSync(new URL("index.html", docs), "utf8");
const files = [...html.matchAll(/<script src="([a-z]+\.js)/g)].map((m) => m[1]);
if (!files.length) { console.error("No scripts found in docs/index.html"); process.exit(1); }

let bundle = "", line = 1;
const starts = [];
for (const f of files) {
  const text = readFileSync(new URL(f, docs), "utf8").replace(/\n?$/, "\n");
  starts.push([line, f]);
  bundle += text;
  line += text.split("\n").length - 1;
}
const where = (n) => { let at = starts[0]; for (const s of starts) if (s[0] <= n) at = s; return `docs/${at[1]}:${n - at[0] + 1}`; };

const eslint = new ESLint({ cwd: here });
const results = [
  ...(await eslint.lintText(bundle, { filePath: "bundle.js" })).map((r) => [r, where]),
  ...(await eslint.lintText(readFileSync(new URL("sw.js", docs), "utf8"), { filePath: "sw.js" })).map((r) => [r, (n) => `docs/sw.js:${n}`]),
];
let errors = 0, warnings = 0;
for (const [r, loc] of results) for (const m of r.messages) {
  if (m.severity === 2) errors++; else warnings++;
  console.log(`${loc(m.line || 1)}:${m.column || 1}  ${m.severity === 2 ? "error" : "warning"}  ${m.message}${m.ruleId ? ` (${m.ruleId})` : ""}`);
}
console.log(`${files.length} scripts and the service worker: ${errors} errors, ${warnings} warnings`);
process.exit(errors ? 1 : 0);
