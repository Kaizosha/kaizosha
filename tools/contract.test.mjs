// The site-family contract, plus proof that the checker notices each class of
// regression this project has actually shipped (see the mutation names).
import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SITES, parseHeaders, parseHtml, sitePresent, siteRoot, stampHtml, useWorkspace, violations } from "./site.mjs";
import { forAll, random } from "./property.mjs";

const realWorkspace = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const present = SITES.filter(sitePresent);

for (const site of present) {
  test(`${site.id} satisfies the site contract`, () => {
    assert.deepEqual(violations(site), []);
  });
}

// Each mutation reintroduces one real defect class into a scratch copy of the family.
const edit = (file, change) => (root) => {
  const path = join(root, file);
  const before = readFileSync(path, "utf8");
  const after = change(before);
  if (after === before) return false;
  writeFileSync(path, after);
  return true;
};
const MUTATIONS = {
  "product missing from the crawlable JSON-LD list": edit("index.html", (html) => html.replace(/"url": "https:\/\/skeleton\.kaizosha\.org\/",\s*"description"/, '"url": "https://kaizosha.org/", "description"')),
  "inline script the CSP will block": edit("index.html", (html) => html.replace("</head>", "<script>boot()</script></head>")),
  "inline style attribute": edit("index.html", (html) => html.replace("<main", '<main style="color:red"')),
  "inline event handler": edit("index.html", (html) => html.replace("<main", '<main onclick="go()"')),
  "third-party script": edit("index.html", (html) => html.replace("</head>", '<script src="https://cdn.example/x.js"></script></head>')),
  "stale immutable asset version": edit("index.html", (html) => html.replace(/\?v=[0-9a-f]{10}/, "?v=0000000000")),
  "unversioned immutable asset": edit("index.html", (html) => html.replace(/(markdown\.css)\?v=[0-9a-f]{10}/, "$1")),
  "shared stylesheet edited in place": edit("assets/styles/markdown.css", (css) => `${css}\n.home-main { margin: 0; }\n`),
  "off-palette color": edit("assets/styles/markdown.css", (css) => `${css}\n.home-main { color: #ff3b30; }\n`),
  "rule for markup that no longer exists": edit("assets/styles/markdown.css", (css) => `${css}\n.document-nav { display: none; }\n`),
  "web font": edit("assets/styles/markdown.css", (css) => `${css}\n@font-face { font-family: x; src: local(x); }\n`),
  "second h1": edit("index.html", (html) => html.replace("</main>", "<h1>Again</h1></main>")),
  "skip link without a target": edit("index.html", (html) => html.replace(/class="skip-link" href="#[^"]+"/, 'class="skip-link" href="#gone"')),
  "broken fragment link": edit("privacy.html", (html) => html.replace('href="#top"', 'href="#missing"')),
  "broken local link": edit("index.html", (html) => html.replace('href="/privacy"', 'href="/privcay"')),
  "duplicate id": edit("index.html", (html) => html.replace("</main>", '<span id="main-content"></span></main>')),
  "page missing from the sitemap": edit("sitemap.xml", (xml) => xml.replace(/<url>\s*<loc>[^<]+\/privacy<\/loc>[\s\S]*?<\/url>/, "")),
  "canonical on the wrong host": edit("privacy.html", (html) => html.replace(/rel="canonical" href="https:\/\/[^/]+/, 'rel="canonical" href="https://example.org')),
  "invalid structured data": edit("index.html", (html) => html.replace('"@context":', '"@context" ')),
  "translated resting mark": edit("index.html", (html) => html.replace('lang="ja">造<', 'lang="ko">조<')),
  "zoom disabled": edit("index.html", (html) => html.replace("initial-scale=1", "initial-scale=1, user-scalable=no")),
  "unreferenced published asset": (root) => writeFileSync(join(root, "assets/scripts/unused.js"), "// nothing loads this\n"),
  "permissive CSP": edit("_headers", (text) => text.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")),
  "cached web manifest": edit("_headers", (text) => text.replace(/(\/site\.webmanifest\n  Cache-Control: )[^\n]+/, "$1public, max-age=31536000")),
  "page that cannot use the back/forward cache": edit("_headers", (text) => text.replace(/(\n\/privacy\n  Cache-Control: )[^\n]+/, "$1no-store")),
  "traced icon glyphs": edit("icon.svg", (svg) => svg.replace("</svg>", '<path d="M0 0h1v1z"/></svg>')),
  "new tab without noopener": edit("index.html", (html) => html.replace(/rel="noopener noreferrer"/, 'rel="external"')),
};
const PRODUCT_MUTATIONS = {
  "ring link to the wrong neighbour": edit("index.html", (html) => html.replace(/(href=")https:\/\/\w+\.kaizosha\.org\/(" data-product-next)/, "$1https://kaizosha.org/$2")),
  "lead copy drifting from the directory": edit("index.html", (html) => html.replace(/(<p class="product-cell__description">\s*)(\S)/, "$1Now $2")),
  "misnumbered section": edit("index.html", (html) => html.replace(">02 / ", ">03 / ")),
  "two active cells": edit("index.html", (html) => html.replace('class="product-cell" data-product-slot', 'class="product-cell is-active" data-product-slot')),
  "deferred handoff script": edit("index.html", (html) => html.replace(/(product\.js\?v=[0-9a-f]+")>/, "$1 defer>")),
  "brand line outside the homepage": edit("index.html", (html) => html.replace("</main>", "<p>From Me Comes The Future</p></main>")),
};

function withScratchFamily(run) {
  const scratch = mkdtempSync(join(tmpdir(), "kaizosha-contract-"));
  try {
    for (const site of present) {
      cpSync(join(realWorkspace, site.dir, site.root), join(scratch, site.dir, site.root), {
        recursive: true,
        filter: (path) => !/\/(\.git|node_modules)(\/|$)/.test(path),
      });
    }
    useWorkspace(scratch);
    return run();
  } finally {
    useWorkspace(realWorkspace);
    rmSync(scratch, { recursive: true, force: true });
  }
}

test("every historical defect class is caught on every site it can occur on", { skip: present.length < SITES.length && "needs every sibling repository" }, () => {
  withScratchFamily(() => {
    const staticSites = present.filter((site) => site.kind !== "story");
    const cases = [
      ...staticSites.flatMap((site) => Object.entries(MUTATIONS).map(([name, mutate]) => ({ site, name, mutate }))),
      ...present.filter((site) => site.kind === "product").flatMap((site) => Object.entries(PRODUCT_MUTATIONS).map(([name, mutate]) => ({ site, name, mutate }))),
    ];
    const applied = new Map();
    for (const { site, name, mutate } of cases) {
      const root = siteRoot(site);
      const backup = mkdtempSync(join(tmpdir(), "kaizosha-site-"));
      cpSync(root, backup, { recursive: true });
      try {
        if (mutate(root) === false) continue;
        applied.set(name, (applied.get(name) ?? 0) + 1);
        assert.notEqual(violations(site).length, 0, `${site.id}: "${name}" went unnoticed`);
      } finally {
        rmSync(root, { recursive: true, force: true });
        cpSync(backup, root, { recursive: true });
        rmSync(backup, { recursive: true, force: true });
      }
      assert.deepEqual(violations(site), [], `${site.id}: restoring after "${name}" must pass again`);
    }
    for (const name of [...Object.keys(MUTATIONS), ...Object.keys(PRODUCT_MUTATIONS)]) {
      assert(applied.get(name) > 0, `"${name}" applied to no site, so it proves nothing`);
    }
  });
});

test("stamping is idempotent, touches only immutable paths, and keeps fragments", () => {
  forAll(500, (rng) => {
    const paths = ["/assets/styles/a.css", "/assets/scripts/b.js", "/icon.svg", "/privacy", "/", "/site.webmanifest"];
    const immutable = (path) => path.startsWith("/assets/") || path === "/icon.svg";
    const hashFor = (path) => (rng.bool() || immutable(path) ? `h${path.length}` : null);
    const stable = new Map(paths.map((path) => [path, hashFor(path)]));
    const lookup = (path) => stable.get(path) ?? null;
    const html = Array.from({ length: rng.int(1, 8) }, () => {
      const path = rng.pick(paths);
      const query = rng.pick(["", "?v=old", "?v=20260818-dynamic-grid", `?v=${stable.get(path) ?? "x"}`]);
      const fragment = rng.pick(["", "#top"]);
      return `<a ${rng.pick(["href", "src"])}="${path}${query}${fragment}">${rng.string("ab <>", 6)}</a>`;
    }).join("\n");
    const once = stampHtml(html, immutable, lookup);
    assert.equal(stampHtml(once, immutable, lookup), once);
    for (const [, , path, query = "", fragment = ""] of once.matchAll(/(href|src)="([^"?#]*)(\?[^"#]*)?(#[^"]*)?"/g)) {
      if (immutable(path) && stable.get(path)) assert.equal(query, `?v=${stable.get(path)}`);
      assert(fragment === "" || fragment === "#top");
    }
    const untouched = (text) => [...text.matchAll(/(?:href|src)="((?:\/privacy|\/|\/site\.webmanifest)(?:[?#][^"]*)?)"/g)].map((match) => match[1]);
    assert.deepEqual(untouched(once), untouched(html));
  });
});

test("the HTML model sees every attribute and nests text correctly", () => {
  forAll(300, (rng) => {
    const id = `n${rng.int(0, 999)}`;
    const value = rng.string("abc /?=&#.-", 10);
    const text = rng.string("abc ", 8);
    const [element] = parseHtml(`<!-- <a id="ghost"> --><section id="${id}" data-x='${value}' hidden><p>${text}</p><br></section>`);
    assert.deepEqual(element.attrs, { id, "data-x": value, hidden: "" });
    assert.equal(element.text.replace(/<[^>]+>/g, ""), text);
  });
});

test("_headers blocks parse into patterns and lower-cased header names", () => {
  const blocks = parseHeaders("/*\n  X-Frame-Options: DENY\n\n/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n");
  assert.deepEqual(blocks.map((block) => block.pattern), ["/*", "/assets/*"]);
  assert.equal(blocks[1].headers["cache-control"], "public, max-age=31536000, immutable");
});

test("the seeded generator is reproducible", () => {
  assert.deepEqual(Array.from({ length: 5 }, random(7).next), Array.from({ length: 5 }, random(7).next));
});
