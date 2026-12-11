#!/usr/bin/env node
// One tool for the Kaizōsha site family: sync the shared design core, stamp
// immutable asset URLs with content hashes, and check every site's contract.
//
//   node tools/site.mjs sync    copy shared files into the sibling site repos
//   node tools/site.mjs stamp   rewrite ?v= on immutable asset URLs
//   node tools/site.mjs check   report every contract violation (exit 1 if any)
//   node tools/site.mjs fix     sync, then stamp, then check
//
// Pass site ids after the command to limit it, e.g. `check hush sekai`.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SOURCE = resolve(dirname(fileURLToPath(import.meta.url)), "..");
let workspace = process.env.KAIZOSHA_WORKSPACE ?? resolve(SOURCE, "..");
/** Point every command at another checkout of the site family (used by tests). */
export const useWorkspace = (path) => (workspace = path);
export const SLOTS = ["top-left", "top-right", "bottom-left", "bottom-right"];
export const TONES = ["#101010", "#f4f4ef"];
export const GLYPHS = ["改", "造", "社"];
export const BRAND_LINE = "From Me Comes The Future";

const PRODUCT_SHARED = [
  "icon.svg",
  "icon.png",
  "assets/styles/brand.css",
  "assets/styles/markdown.css",
  "assets/styles/site-language.css",
  "assets/styles/document-frame.css",
  "assets/styles/product.css",
  "assets/scripts/site-language.js",
  "assets/scripts/site-motion.js",
  "assets/scripts/product.js",
  "tools/dev-server.py",
];
const product = (id, name, sequence) => ({
  id,
  name,
  sequence,
  kind: "product",
  dir: `${id}-web`,
  root: ".",
  origin: `https://${id}.kaizosha.org`,
  shared: Object.fromEntries(PRODUCT_SHARED.map((file) => [file, file])),
});

// Product order is the public PREV / NEXT ring and the directory sequence.
// 04 (Skeleton) is reserved for a product that has no site yet; 06 is the story.
export const SITES = [
  {
    id: "kaizosha",
    name: "Kaizōsha",
    kind: "company",
    dir: "kaizosha-web",
    root: ".",
    origin: "https://kaizosha.org",
    shared: {},
    // Published here only as the source the product sites copy from.
    sourceOnly: ["assets/styles/product.css", "assets/scripts/product.js"],
  },
  product("modscan", "ModScan", "01"),
  product("sekai", "Sekai", "02"),
  product("tlpinch", "TL;Pinch", "03"),
  product("together", "Together", "05"),
  product("hush", "Hush", "07"),
  product("morph", "Morph", "08"),
  {
    id: "i",
    name: "i",
    sequence: "06",
    kind: "story",
    dir: "i-web",
    root: "teaser",
    origin: "https://i.kaizosha.org",
    private: true, // repository is not public, so CI on the other sites runs without it
    shared: {
      "assets/styles/brand.css": "brand.css",
      "assets/styles/markdown.css": "markdown.css",
      "assets/styles/document-frame.css": "document-frame.css",
    },
  },
];

export const siteRoot = (site) => join(workspace, site.dir, site.root);
export const sitePresent = (site) => existsSync(join(siteRoot(site), "index.html"));
export const hashOf = (bytes) => createHash("sha256").update(bytes).digest("hex").slice(0, 10);

function walk(directory, out = []) {
  for (const name of readdirSync(directory)) {
    if (name.startsWith(".") || name === "node_modules") continue;
    const path = join(directory, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else out.push(path);
  }
  return out;
}

/** Every published text or media file of a site, as root-relative paths. */
export function siteFiles(site) {
  const root = siteRoot(site);
  return walk(root)
    .map((path) => path.slice(root.length + 1))
    .filter((path) => !path.startsWith("tools/") && !path.startsWith("tests/"));
}

// ---------------------------------------------------------------- HTML model

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
const TAG = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w-]*)((?:\s+[^\s=>\/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*\/?>/g;
const ATTR = /([^\s=>\/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;

/** A flat element list with attributes and text; enough structure for contract checks. */
export function parseHtml(html) {
  const elements = [];
  const stack = [];
  let match;
  let last = 0;
  TAG.lastIndex = 0;

  const addText = (end) => {
    const text = html.slice(last, end);
    for (const open of stack) open.text += text;
  };

  while ((match = TAG.exec(html))) {
    addText(match.index);
    last = TAG.lastIndex;
    if (!match[2]) continue;
    const tag = match[2].toLowerCase();

    if (match[1]) {
      const index = stack.map((open) => open.tag).lastIndexOf(tag);
      if (index !== -1) stack.length = index;
      continue;
    }

    const attrs = {};
    for (const attr of match[3].matchAll(ATTR)) {
      attrs[attr[1].toLowerCase()] = attr[2] ?? attr[3] ?? attr[4] ?? "";
    }
    const element = { tag, attrs, text: "", ancestors: stack.map((open) => open.tag) };
    elements.push(element);

    if (tag === "script" || tag === "style") {
      const close = html.indexOf(`</${tag}`, last);
      element.text = html.slice(last, close === -1 ? html.length : close);
      last = close === -1 ? html.length : html.indexOf(">", close) + 1;
      TAG.lastIndex = last;
    } else if (!VOID.has(tag)) {
      stack.push(element);
    }
  }

  return elements;
}

const clean = (text) => text.replace(/\s+/g, " ").trim();
const classes = (element) => (element.attrs.class ?? "").split(/\s+/).filter(Boolean);
const hasClass = (element, name) => classes(element).includes(name);

// ------------------------------------------------------------ _headers model

export function parseHeaders(text) {
  const blocks = [];
  for (const line of text.split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    if (/^\S/.test(line)) blocks.push({ pattern: line.trim(), headers: {} });
    else if (blocks.length) {
      const [name, ...value] = line.trim().split(":");
      blocks.at(-1).headers[name.toLowerCase()] = value.join(":").trim();
    }
  }
  return blocks;
}

const patternMatches = (pattern, path) =>
  new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`).test(path);

function headerModel(site) {
  const file = join(siteRoot(site), "_headers");
  const blocks = existsSync(file) ? parseHeaders(readFileSync(file, "utf8")) : [];
  const csp = {};
  const policy = blocks.find((block) => block.pattern === "/*")?.headers["content-security-policy"] ?? "";
  for (const directive of policy.split(";")) {
    const [name, ...sources] = directive.trim().split(/\s+/);
    if (name) csp[name] = sources;
  }
  const immutable = blocks
    .filter((block) => /immutable/.test(block.headers["cache-control"] ?? ""))
    .map((block) => block.pattern);
  return {
    blocks,
    csp,
    allows: (directive) => (csp[directive] ?? csp["default-src"] ?? ["'none'"]).includes("'self'"),
    isImmutable: (path) => immutable.some((pattern) => patternMatches(pattern, path)),
  };
}

// ------------------------------------------------------------------- stamping

const LOCAL_REF = /\b(href|src)="(\/[^"?#]*)(?:\?[^"#]*)?(#[^"]*)?"/g;

/** Rewrite every reference to an immutable-cached file so its URL names its content. */
export function stampHtml(html, isImmutable, hashFor) {
  return html.replace(LOCAL_REF, (whole, attr, path, fragment = "") => {
    if (!isImmutable(path)) return whole;
    const hash = hashFor(path);
    return hash ? `${attr}="${path}?v=${hash}${fragment}"` : whole;
  });
}

function stampedPages(site) {
  const root = siteRoot(site);
  const headers = headerModel(site);
  const hashFor = (path) => {
    const file = join(root, path);
    return existsSync(file) && statSync(file).isFile() ? hashOf(readFileSync(file)) : null;
  };
  return siteFiles(site)
    .filter((file) => file.endsWith(".html"))
    .map((file) => {
      const current = readFileSync(join(root, file), "utf8");
      return { file, current, stamped: stampHtml(current, headers.isImmutable, hashFor) };
    });
}

export function stamp(site) {
  const changed = [];
  for (const page of stampedPages(site)) {
    if (page.current === page.stamped) continue;
    writeFileSync(join(siteRoot(site), page.file), page.stamped);
    changed.push(page.file);
  }
  return changed;
}

// -------------------------------------------------------------------- syncing

export function sync(site) {
  const changed = [];
  for (const [from, to] of Object.entries(site.shared)) {
    const source = join(siteRoot(SITES[0]), from);
    const target = join(siteRoot(site), to);
    if (existsSync(target) && readFileSync(source).equals(readFileSync(target))) continue;
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(source, target);
    changed.push(to);
  }
  return changed;
}

// --------------------------------------------------------------------- checks

const routeOf = (file) => (file === "index.html" ? "/" : `/${file.replace(/\.html$/, "")}`);

function resolveLocal(root, path) {
  const target = join(root, decodeURIComponent(path));
  if (existsSync(target) && statSync(target).isFile()) return target;
  if (existsSync(target) && existsSync(join(target, "index.html"))) return join(target, "index.html");
  if (existsSync(`${target}.html`)) return `${target}.html`;
  return null;
}

/** Every way `site` currently breaks the family contract, as readable strings. */
export function violations(site, family = SITES.filter(sitePresent)) {
  const found = [];
  const fail = (where, message) => found.push(`${site.id}: ${where}: ${message}`);
  const root = siteRoot(site);
  const files = siteFiles(site);
  const headers = headerModel(site);
  const read = (file) => readFileSync(join(root, file), "utf8");
  const pages = files
    .filter((file) => file.endsWith(".html"))
    .map((file) => ({ file, html: read(file), elements: parseHtml(read(file)) }));
  const idsByFile = new Map(pages.map((page) => [page.file, new Set(page.elements.map((el) => el.attrs.id).filter(Boolean))]));

  // Shared design core: product sites never drift from the source of truth.
  for (const [from, to] of Object.entries(site.shared)) {
    const target = join(root, to);
    if (!existsSync(target)) fail(to, `missing shared file (run: node tools/site.mjs sync)`);
    else if (!readFileSync(join(siteRoot(SITES[0]), from)).equals(readFileSync(target))) {
      fail(to, `differs from kaizosha-web/${from} (run: node tools/site.mjs sync)`);
    }
  }

  // Immutable caching: a year-long cache is only safe when the URL names the content.
  for (const page of stampedPages(site)) {
    if (page.current !== page.stamped) fail(page.file, "stale or missing ?v= content hash (run: node tools/site.mjs stamp)");
  }

  const titles = new Map();
  const sitemapFile = join(root, "sitemap.xml");
  const sitemap = existsSync(sitemapFile)
    ? [...readFileSync(sitemapFile, "utf8").matchAll(/<loc>([^<]+)<\/loc>\s*(?:<lastmod>([^<]+)<\/lastmod>)?/g)].map((m) => ({ loc: m[1], lastmod: m[2] }))
    : null;
  const today = new Date().toISOString().slice(0, 10);

  for (const { file, html, elements } of pages) {
    const all = (tag) => elements.filter((el) => el.tag === tag);
    const ids = idsByFile.get(file);
    const meta = (key) => all("meta").find((el) => el.attrs.name === key || el.attrs.property === key)?.attrs.content;
    const route = routeOf(file);
    const url = `${site.origin}${route === "/" ? "/" : route}`;

    // Document skeleton.
    if (!/^<!doctype html>/i.test(html)) fail(file, "missing <!doctype html>");
    if (all("html")[0]?.attrs.lang !== "en") fail(file, '<html> must declare lang="en"');
    if (all("h1").length !== 1) fail(file, `expected exactly one <h1>, found ${all("h1").length}`);
    if (all("main").length !== 1) fail(file, `expected exactly one <main>, found ${all("main").length}`);
    if (/user-scalable\s*=\s*no|maximum-scale/.test(meta("viewport") ?? "")) fail(file, "viewport must not restrict zoom");
    if (meta("viewport") !== "width=device-width, initial-scale=1") fail(file, "missing standard viewport meta");
    if (meta("color-scheme") !== "light dark") fail(file, 'missing <meta name="color-scheme" content="light dark">');

    const title = clean(all("title")[0]?.text ?? "");
    if (!title) fail(file, "missing <title>");
    else if (titles.has(title)) fail(file, `title duplicates ${titles.get(title)}`);
    else titles.set(title, file);

    const skip = elements.find((el) => hasClass(el, "skip-link"));
    if (!skip) fail(file, "missing skip link");
    else if (!ids.has(skip.attrs.href?.slice(1))) fail(file, `skip link target ${skip.attrs.href} does not exist`);

    // Ids and the references that depend on them.
    const seen = new Set();
    for (const el of elements) {
      if (!el.attrs.id) continue;
      if (seen.has(el.attrs.id)) fail(file, `duplicate id "${el.attrs.id}"`);
      seen.add(el.attrs.id);
    }
    for (const el of elements) {
      for (const attr of ["aria-labelledby", "aria-describedby", "aria-controls"]) {
        for (const id of (el.attrs[attr] ?? "").split(/\s+/).filter(Boolean)) {
          if (!ids.has(id)) fail(file, `${attr}="${id}" has no matching element`);
        }
      }
      if (el.attrs.target === "_blank" && !/\bnoopener\b/.test(el.attrs.rel ?? "")) {
        fail(file, `target="_blank" link to ${el.attrs.href} needs rel="noopener"`);
      }
    }

    // Content Security Policy: markup may only use what _headers allows.
    for (const el of elements) {
      if ("style" in el.attrs) fail(file, `inline style attribute on <${el.tag}> is blocked by the CSP`);
      for (const name of Object.keys(el.attrs)) {
        if (/^on[a-z]+$/.test(name)) fail(file, `inline ${name} handler on <${el.tag}> is blocked by the CSP`);
      }
    }
    if (all("style").length) fail(file, "<style> element is blocked by the CSP");
    for (const script of all("script")) {
      const data = script.attrs.type === "application/ld+json";
      if (!script.attrs.src && !data) fail(file, "inline <script> is blocked by the CSP; move it to a file");
      if (script.attrs.src && !headers.allows("script-src")) fail(file, "scripts are not allowed by this site's CSP");
      if (data) {
        try {
          const json = JSON.parse(script.text);
          const graph = json["@graph"] ?? [json];
          const page = graph.find((node) => ["WebPage", "SoftwareApplication", "SoftwareSourceCode", "ContactPage", "CreativeWork"].includes(node["@type"]) && node.url);
          if (page && page.url !== url) fail(file, `JSON-LD url ${page.url} should be ${url}`);
          for (const node of graph) {
            if (node.dateModified && node.dateModified > today) fail(file, `JSON-LD dateModified ${node.dateModified} is in the future`);
          }
        } catch (error) {
          fail(file, `JSON-LD does not parse: ${error.message}`);
        }
      }
    }

    // Links and subresources: same-origin, present, and with real fragment targets.
    for (const el of elements) {
      const subresource = el.tag === "script" || el.tag === "img" || el.tag === "source" || el.tag === "video" ||
        (el.tag === "link" && /stylesheet|icon|manifest/.test(el.attrs.rel ?? ""));
      for (const attr of ["href", "src"]) {
        const value = el.attrs[attr];
        if (value === undefined) continue;
        if (/^(https?:)?\/\//.test(value)) {
          if (subresource) fail(file, `<${el.tag}> loads ${value}; subresources must be same-origin`);
          if (value.startsWith(`${site.origin}/`) && el.tag === "a" && site.kind !== "company") {
            fail(file, `link ${value} should be root-relative`);
          }
          continue;
        }
        if (/^(mailto|tel):/.test(value)) continue;
        const [pathAndQuery, fragment] = value.split("#");
        const path = pathAndQuery.split("?")[0];
        const targetFile = path === "" ? join(root, file) : resolveLocal(root, path.startsWith("/") ? path : join(dirname(file), path));
        if (!targetFile) {
          fail(file, `${attr}="${value}" does not resolve to a file`);
          continue;
        }
        const targetIds = idsByFile.get(targetFile.slice(root.length + 1));
        if (fragment && targetIds && !targetIds.has(fragment)) fail(file, `${attr}="${value}" points at a missing id`);
        if (el.tag === "a" && /\.html$/.test(path) ) fail(file, `link ${value} should use the extensionless route`);
      }
    }
    const image = meta("og:image");
    if (image) {
      if (!image.startsWith(`${site.origin}/`)) fail(file, `og:image must be an absolute ${site.origin} URL`);
      else if (!resolveLocal(root, new URL(image).pathname)) fail(file, `og:image ${image} does not exist`);
      if (meta("twitter:image") !== image) fail(file, "twitter:image must equal og:image");
    }

    // Routes, canonical URLs, and the sitemap describe the same set of pages.
    const indexable = !/noindex/.test(meta("robots") ?? "") && file !== "404.html";
    const canonical = all("link").find((el) => el.attrs.rel === "canonical")?.attrs.href;
    if (sitemap && indexable) {
      if (canonical !== url) fail(file, `canonical is ${canonical ?? "missing"}, expected ${url}`);
      if (meta("og:url") !== url) fail(file, `og:url is ${meta("og:url") ?? "missing"}, expected ${url}`);
      if (!meta("description")) fail(file, "missing meta description");
      if (!sitemap.some((entry) => entry.loc === url)) fail(file, `route ${route} is missing from sitemap.xml`);
      // Pages revalidate on every visit but stay storable, so back/forward is instant.
      const block = headers.blocks.find((entry) => entry.pattern === route);
      if (headers.blocks.some((entry) => entry.pattern === "/")) {
        if (!block) fail("_headers", `no cache block for route ${route}`);
        else if (!/max-age=0, must-revalidate/.test(block.headers["cache-control"] ?? "") || /no-store/.test(block.headers["cache-control"])) {
          fail("_headers", `route ${route} must use "public, max-age=0, must-revalidate"`);
        }
      }
      const redirects = join(root, "_redirects");
      if (route !== "/" && existsSync(redirects) && !readFileSync(redirects, "utf8").split("\n").includes(`${route}/ ${route} 301`)) {
        fail("_redirects", `missing "${route}/ ${route} 301"`);
      }
    }
    if (file === "404.html" && !/noindex/.test(meta("robots") ?? "")) fail(file, "the 404 page must be noindex");

    // The constructed mark is always the three static Japanese glyphs.
    const glyphs = elements.filter((el) => hasClass(el, "brand-lockup__glyph"));
    if (glyphs.length && (glyphs.length !== 3 || glyphs.some((el, index) => clean(el.text) !== GLYPHS[index] || el.attrs.lang !== "ja"))) {
      fail(file, `brand mark must be exactly ${GLYPHS.join(" ")} with lang="ja"`);
    }
    if (elements.some((el) => (el.tag === "img" || el.tag === "source") && /icon\.(svg|png)/.test(el.attrs.src ?? ""))) {
      fail(file, "icon files are for browsers and metadata, not visible page content");
    }
    if (html.includes(BRAND_LINE) && !(site.kind === "company" && file === "index.html")) {
      fail(file, `"${BRAND_LINE}" belongs only on the company homepage`);
    }
  }

  for (const entry of sitemap ?? []) {
    if (!entry.loc.startsWith(`${site.origin}/`)) fail("sitemap.xml", `${entry.loc} is outside ${site.origin}`);
    else if (!resolveLocal(root, new URL(entry.loc).pathname)) fail("sitemap.xml", `${entry.loc} has no page`);
    if (entry.lastmod && (!/^\d{4}-\d{2}-\d{2}$/.test(entry.lastmod) || entry.lastmod > today)) {
      fail("sitemap.xml", `lastmod ${entry.lastmod} for ${entry.loc} is not a past ISO date`);
    }
  }

  // Styles: two tones only, no remote loads, no rules for markup that no longer exists.
  const familyCorpus = family
    .flatMap((member) => siteFiles(member).filter((file) => /\.(html|js|mjs)$/.test(file)).map((file) => readFileSync(join(siteRoot(member), file), "utf8")))
    .join("\n");
  for (const file of files.filter((name) => name.endsWith(".css"))) {
    const css = read(file).replace(/\/\*[\s\S]*?\*\//g, "");
    for (const color of css.match(/#[0-9a-fA-F]{3,8}\b|\b(?:rgb|hsl)a?\(\s*\d[^)]*\)/g) ?? []) {
      if (!TONES.includes(color.toLowerCase())) fail(file, `color ${color} is outside the two-tone palette ${TONES.join(" / ")}`);
    }
    if (/@import|url\(\s*["']?(https?:)?\/\//.test(css)) fail(file, "stylesheets must not load remote resources");
    if (/@font-face/.test(css)) fail(file, "web fonts are not part of the design system");
    // Shared rules may serve any site, so judge dead rules only with the whole public family present.
    if (file.endsWith("story-entry.css") || !SITES.every((entry) => entry.private || family.includes(entry))) continue;
    for (const [, name] of css.matchAll(/\.(-?[_a-zA-Z][\w-]*)(?=[^{}]*\{)/g)) {
      if (!familyCorpus.includes(name)) fail(file, `.${name} matches no markup or script on any site`);
    }
  }

  // Every published asset is used; every script the pages load is plain same-origin code.
  const siteCorpus = files.filter((file) => /\.(html|css|js|webmanifest)$/.test(file)).map(read).join("\n");
  for (const file of files.filter((name) => name.startsWith("assets/") || [".css", ".js"].includes(extname(name)))) {
    if (site.sourceOnly?.includes(file)) continue;
    if (!siteCorpus.includes(file.split("/").at(-1))) fail(file, "is published but nothing references it");
  }

  // Icons stay live text on a transparent canvas.
  const iconFile = join(root, "icon.svg");
  if (existsSync(iconFile)) {
    const icon = readFileSync(iconFile, "utf8");
    if (!GLYPHS.every((glyph) => icon.includes(glyph)) || !icon.includes("<text")) fail("icon.svg", "glyphs must remain live <text>");
    if (/<path\b|<image\b/.test(icon)) fail("icon.svg", "must not contain traced paths or raster images");
  }
  const manifestFile = join(root, "site.webmanifest");
  if (existsSync(manifestFile)) {
    try {
      const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
      for (const icon of manifest.icons ?? []) {
        if (!resolveLocal(root, icon.src.split("?")[0])) fail("site.webmanifest", `icon ${icon.src} does not exist`);
      }
      if (!TONES.includes(manifest.background_color) || !TONES.includes(manifest.theme_color)) fail("site.webmanifest", "colors must be the two brand tones");
    } catch (error) {
      fail("site.webmanifest", `does not parse: ${error.message}`);
    }
    const block = headers.blocks.find((entry) => entry.pattern === "/site.webmanifest");
    if (!/no-store/.test(block?.headers["cache-control"] ?? "")) fail("_headers", "site.webmanifest must be no-store so installed apps stay current");
  }
  if (existsSync(join(root, "_headers"))) {
    const policy = headers.csp;
    for (const directive of ["default-src", "base-uri", "form-action", "frame-ancestors"]) {
      if (policy[directive]?.join(" ") !== "'none'") fail("_headers", `CSP ${directive} must be 'none'`);
    }
    for (const [directive, sources] of Object.entries(policy)) {
      if (sources.some((source) => /unsafe-inline|unsafe-eval|^\*$|^data:$/.test(source)) && !(directive === "img-src" && sources.join(" ") === "'self' data:")) {
        fail("_headers", `CSP ${directive} is too permissive: ${sources.join(" ")}`);
      }
    }
  }

  if (site.kind === "product") found.push(...productViolations(site, pages, family));
  if (site.kind === "company") found.push(...directoryViolations(site, pages, family));
  return [...new Set(found)];
}

/** A product site is one expanded directory cell, in ring order, matching the directory's copy. */
function productViolations(site, pages, family) {
  const found = [];
  const fail = (message) => found.push(`${site.id}: index.html: ${message}`);
  const { elements } = pages.find((page) => page.file === "index.html");
  const ring = SITES.filter((entry) => entry.kind === "product");
  const index = ring.indexOf(site);
  const previous = ring[(index + ring.length - 1) % ring.length];
  const next = ring[(index + 1) % ring.length];
  const main = elements.find((el) => el.tag === "main");
  const cells = elements.filter((el) => hasClass(el, "product-cell"));
  const active = cells.filter((el) => hasClass(el, "is-active"));
  const text = (name) => clean(elements.find((el) => hasClass(el, name))?.text ?? "");
  const href = (attr) => elements.find((el) => attr in el.attrs)?.attrs.href;

  if (cells.map((el) => el.attrs["data-product-slot"]).sort().join() !== [...SLOTS].sort().join()) fail("the four cells must occupy the four slots exactly once");
  if (active.length !== 1) fail("exactly one cell must be active");
  else if (active[0].attrs["data-product-slot"] !== main.attrs["data-default-slot"] || main.attrs["data-active-slot"] !== main.attrs["data-default-slot"]) {
    fail("data-default-slot, data-active-slot and the active cell's slot must agree");
  }
  if (main.attrs["data-active-product"] !== site.name) fail(`data-active-product must be ${site.name}`);
  if (href("data-product-previous") !== `${previous.origin}/`) fail(`PREV must open ${previous.origin}/`);
  if (href("data-product-next") !== `${next.origin}/`) fail(`NEXT must open ${next.origin}/`);
  if (text("product-cell__eyebrow") !== `product / ${site.sequence}`) fail(`eyebrow must read "product / ${site.sequence}"`);
  if (!text("home-statusbar__product").startsWith(`0${site.sequence} / ${site.name.toUpperCase()} / `)) fail(`status bar must start "0${site.sequence} / ${site.name.toUpperCase()} / "`);
  if (clean(main.attrs["data-file"] ?? "") !== `${site.name.toUpperCase()} / README.md`) fail(`data-file must be "${site.name.toUpperCase()} / README.md"`);
  if (!elements.some((el) => el.tag === "script" && /\/assets\/scripts\/product\.js/.test(el.attrs.src ?? "") && !("defer" in el.attrs) && el.ancestors.includes("head"))) {
    fail("product.js must be a blocking <head> script so a handoff never paints the default slot");
  }

  const indices = elements.filter((el) => hasClass(el, "product-section__index")).map((el) => clean(el.text));
  const sections = elements.filter((el) => hasClass(el, "product-section"));
  if (indices.length !== sections.length) fail("every product section needs a numbered index line");
  indices.forEach((label, position) => {
    const expected = String(position + 1).padStart(2, "0");
    if (!label.startsWith(`${expected} / `)) fail(`section index "${label}" should start "${expected} / "`);
  });
  const eof = `${String(sections.length + 1).padStart(3, "0")} / ${site.name.toUpperCase()} / EOF`;
  if (text("product-eof") !== eof) fail(`end marker must read "${eof}"`);

  const company = family.find((entry) => entry.kind === "company");
  const listing = company && directoryCatalog(company).find((entry) => entry.name === site.name);
  if (company && !listing) fail("is not listed in the company directory");
  if (listing) {
    if (listing.description !== text("product-cell__description")) fail("lead description differs from the company directory");
    if (listing.meta !== text("product-cell__meta")) fail("lead metadata line differs from the company directory");
    if (listing.sequence !== site.sequence) fail(`directory sequence ${listing.sequence} should be ${site.sequence}`);
    if (listing.url !== site.origin) fail(`directory links to ${listing.url}, expected ${site.origin}`);
  }
  return found;
}

/** The homepage's product records: four visible cells plus the inert template catalog. */
export function directoryCatalog(company) {
  const elements = parseHtml(readFileSync(join(siteRoot(company), "index.html"), "utf8"));
  const catalog = [];
  let cell = null;
  for (const el of elements) {
    if (hasClass(el, "product-cell")) catalog.push((cell = { sequence: el.attrs["data-product-sequence"] }));
    if (!cell) continue;
    if (hasClass(el, "product-cell__name")) Object.assign(cell, { name: clean(el.text), url: el.attrs.href });
    if (hasClass(el, "product-cell__eyebrow")) cell.sequence ??= clean(el.text).split("/ ")[1];
    if (hasClass(el, "product-cell__description")) cell.description = clean(el.text);
    if (hasClass(el, "product-cell__meta")) cell.meta = clean(el.text);
  }
  for (const el of elements.filter((entry) => "data-product-catalog-item" in entry.attrs)) {
    catalog.push({
      name: el.attrs["data-product-name"],
      sequence: el.attrs["data-product-sequence"],
      url: el.attrs["data-product-url"],
      description: el.attrs["data-product-description"],
      meta: el.attrs["data-product-meta"],
    });
  }
  return catalog;
}

function directoryViolations(site, pages, family) {
  const found = [];
  const fail = (message) => found.push(`${site.id}: index.html: ${message}`);
  const catalog = directoryCatalog(site);
  const listed = SITES.filter((entry) => entry.sequence);
  if (catalog.map((entry) => entry.sequence).sort().join() !== listed.map((entry) => entry.sequence).sort().join()) {
    fail(`directory sequences must be exactly ${listed.map((entry) => entry.sequence).join(", ")}`);
  }
  for (const entry of listed) {
    const record = catalog.find((item) => item.name === entry.name);
    if (!record) fail(`${entry.name} is missing from the directory`);
    else if (record.sequence !== entry.sequence || record.url !== entry.origin) fail(`${entry.name} must be ${entry.sequence} → ${entry.origin}`);
  }
  // Half the catalog lives in an inert <template>, so crawlers learn the full list from JSON-LD.
  const { elements } = pages.find((page) => page.file === "index.html");
  let structured = [];
  try {
    const data = JSON.parse(elements.find((el) => el.tag === "script" && el.attrs.type === "application/ld+json")?.text ?? "{}");
    structured = (data["@graph"] ?? []).find((node) => node["@type"] === "ItemList")?.itemListElement ?? [];
  } catch {}
  for (const entry of listed) {
    const record = catalog.find((item) => item.name === entry.name);
    const item = structured.find((node) => node.name === entry.name);
    if (!item) fail(`${entry.name} is missing from the JSON-LD product list`);
    else if (item.url !== `${entry.origin}/` || item.position !== Number(entry.sequence) || item.description !== record?.description) {
      fail(`JSON-LD product list entry for ${entry.name} must match the directory (position, url, description)`);
    }
  }
  if (structured.length !== listed.length) fail(`JSON-LD product list must have exactly ${listed.length} entries`);
  for (const record of catalog) {
    for (const field of ["name", "sequence", "url", "description", "meta"]) {
      if (!record[field]) fail(`directory record ${record.name ?? "?"} has no ${field}`);
    }
  }
  return found;
}

// ------------------------------------------------------------------------ CLI

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command = "check", ...ids] = process.argv.slice(2);
  const unknown = ids.filter((id) => !SITES.some((site) => site.id === id));
  if (unknown.length || !["sync", "stamp", "check", "fix"].includes(command)) {
    console.error("usage: node tools/site.mjs <sync|stamp|check|fix> [site ...]");
    process.exit(2);
  }
  const selected = SITES.filter((site) => (ids.length ? ids.includes(site.id) : true));
  const present = selected.filter(sitePresent);
  for (const site of selected.filter((entry) => !sitePresent(entry))) console.log(`skipped ${site.id}: ${site.dir} is not checked out`);

  if (command === "sync" || command === "fix") {
    for (const site of present) for (const file of sync(site)) console.log(`synced ${site.dir}/${join(site.root, file)}`);
  }
  if (command === "stamp" || command === "fix") {
    for (const site of present) for (const file of stamp(site)) console.log(`stamped ${site.dir}/${join(site.root, file)}`);
  }
  if (command === "check" || command === "fix") {
    const found = present.flatMap((site) => violations(site));
    for (const line of found) console.error(line);
    console.log(found.length ? `${found.length} violation(s)` : `${present.length} site(s) pass the contract`);
    process.exit(found.length ? 1 : 0);
  }
}
