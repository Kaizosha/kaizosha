// Real-browser checks, served with each site's own _headers so the CSP is live.
// Skipped when Playwright is not installed: `npm i --no-save playwright`.
// History: "Fix responsive page bounds", "Fix compact mobile logo spacing",
// "Keep document footer links visible and readable", flashes of the wrong theme.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { SITES, TONES, parseHeaders, siteFiles, sitePresent, siteRoot } from "./site.mjs";
import { forAll } from "./property.mjs";

let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)("playwright"));
} catch {
  // Playwright is optional locally; CI installs it.
}

const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json" };
const VIEWPORTS = [[320, 720], [390, 844], [1024, 768], [1440, 900]];
const rgb = (hex) => `rgb(${[1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)).join(", ")})`;

function serve(site) {
  const root = siteRoot(site);
  const headers = parseHeaders(readFileSync(join(root, "_headers"), "utf8")).find((block) => block.pattern === "/*").headers;
  const csp = headers["content-security-policy"].replace("upgrade-insecure-requests", "").trim();
  const server = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    const candidates = [join(root, path), join(root, `${path}.html`), join(root, path, "index.html")];
    const file = candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile());
    response.writeHead(file ? 200 : 404, { "content-type": TYPES[file ? extname(file) : ".html"] ?? "application/octet-stream", "content-security-policy": csp });
    response.end(readFileSync(file ?? join(root, "404.html")));
  });
  servers.add(server);
  return new Promise((ready) => server.listen(0, "127.0.0.1", () => ready({ origin: `http://127.0.0.1:${server.address().port}`, close: () => closeServer(server) })));
}

// A failed assertion must not leave a listener behind, or the test process never exits.
const servers = new Set();
const closeServer = (server) => (servers.delete(server), server.closeAllConnections(), server.close());
const closeEverything = async (browser) => {
  await browser.close();
  for (const server of [...servers]) closeServer(server);
};

async function inspect(browser, url, { width, height, colorScheme = "dark", javaScriptEnabled = true, reducedMotion = "no-preference" }) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, javaScriptEnabled, reducedMotion });
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (error) => problems.push(String(error)));
  page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
  // The language service lives on another origin; answer it locally so the picker stays quiet.
  await context.route(/^https:\/\//, (route) => route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*" }, body: "" }));
  await page.goto(url, { waitUntil: "load" });
  const facts = await page.evaluate(() => {
    const visible = (element) => {
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return box.width > 0 && box.height > 0 && style.visibility !== "hidden" && Number(style.opacity) > 0;
    };
    const scroller = document.querySelector(".product-scroll, .document-scroll, .i-story-scroll") ?? document.scrollingElement;
    return {
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      innerOverflow: scroller.scrollWidth - scroller.clientWidth,
      heading: visible(document.querySelector("h1")) || document.querySelector("h1").classList.contains("u-screen-reader"),
      bodyVisible: getComputedStyle(document.body).visibility === "visible",
      surface: getComputedStyle(document.body).backgroundColor,
      ink: getComputedStyle(document.body).color,
      smallTargets: [...document.querySelectorAll("a, button, select")]
        .filter((element) => visible(element) && element.closest(".home-toolbar, .home-statusbar, .product-cell__actions, .product-section__action, .product-section__actions, .product-link-grid, form"))
        .map((element) => ({ label: element.textContent.trim().slice(0, 30), ...JSON.parse(JSON.stringify(element.getBoundingClientRect())) }))
        .filter((box) => box.width < 24 || box.height < 24)
        .map((box) => `${box.label} ${Math.round(box.width)}×${Math.round(box.height)}`),
      // A label squeezed to a column of single letters is taller than three of its own lines.
      crushedLabels: [...document.querySelectorAll(".entry-head > span:first-of-type, .entry-sub > span:first-of-type")]
        .filter((label) => label.textContent.trim().length < 40 && label.getBoundingClientRect().height > 3.5 * Number.parseFloat(getComputedStyle(label).lineHeight))
        .map((label) => label.textContent.trim()),
    };
  });
  await context.close();
  return { ...facts, problems };
}

test("every page holds its layout, theme, CSP and targets in a real browser", { skip: !chromium && "playwright is not installed" }, async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  try {
    for (const site of SITES.filter(sitePresent)) {
      const server = await serve(site);
      const routes = [...siteFiles(site).filter((file) => file.endsWith(".html")).map((file) => (file === "index.html" ? "/" : `/${file.replace(/\.html$/, "")}`)), "/no-such-page"];
      for (const route of routes) {
        const where = `${site.id}${route}`;
        for (const [width, height] of VIEWPORTS) {
          const colorScheme = width % 3 ? "dark" : "light";
          const facts = await inspect(browser, server.origin + route, { width, height, colorScheme });
          assert.equal(facts.overflow <= 0, true, `${where} overflows the viewport by ${facts.overflow}px at ${width}px`);
          assert.equal(facts.innerOverflow <= 0, true, `${where} scroll pane overflows sideways by ${facts.innerOverflow}px at ${width}px`);
          assert.deepEqual(facts.problems.filter((text) => !/status of 404/.test(text)), [], `${where} logs errors at ${width}px`);
          assert(facts.heading && facts.bodyVisible, `${where} hides its heading at ${width}px`);
          assert.deepEqual(facts.smallTargets, [], `${where} has controls under 24px at ${width}px`);
          assert.deepEqual(facts.crushedLabels, [], `${where} squeezes a row label into a vertical strip at ${width}px`);
          const [surface, ink] = colorScheme === "dark" ? TONES : [...TONES].reverse();
          assert.deepEqual([facts.surface, facts.ink], [rgb(surface), rgb(ink)], `${where} must follow the ${colorScheme} system theme`);
        }
        const plain = await inspect(browser, server.origin + route, { width: 390, height: 844, javaScriptEnabled: false, reducedMotion: "reduce" });
        assert(plain.heading && plain.bodyVisible && plain.overflow <= 0, `${where} must read without JavaScript`);
      }
      server.close();
    }
  } finally {
    await closeEverything(browser);
  }
});

test("product pages never overflow at any width, in any handoff slot", { skip: !chromium && "playwright is not installed" }, async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const cases = [];
  forAll(24, (rng) => cases.push({ site: rng.pick(SITES.filter((site) => site.kind === "product" && sitePresent(site))), width: rng.int(320, 1920), height: rng.int(300, 1200), slot: rng.pick(["top-left", "top-right", "bottom-left", "bottom-right"]), scroll: rng.int(0, 400) }));
  try {
    for (const { site, width, height, slot, scroll } of cases) {
      const server = await serve(site);
      const facts = await inspect(browser, `${server.origin}/?slot=${slot}&scroll=${scroll}`, { width, height });
      server.close();
      assert.equal(facts.overflow <= 0 && facts.innerOverflow <= 0 && facts.bodyVisible, true, `${site.id} ${width}×${height} slot=${slot}: ${JSON.stringify(facts)}`);
      assert.deepEqual(facts.problems, []);
    }
  } finally {
    await closeEverything(browser);
  }
});
