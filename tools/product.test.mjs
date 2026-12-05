// The directory → product handoff, checked exhaustively over every slot pair and
// by seeded random URLs. History: "Render Together handoff before first paint",
// "Pass product slot through Together handoff", and inline boot scripts that the
// site's own CSP silently blocked in production.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { SLOTS } from "./site.mjs";
import { forAll } from "./property.mjs";

const source = readFileSync(new URL("../assets/scripts/product.js", import.meta.url), "utf8");

function run({ search = "", hash = "", defaultSlot = "top-left", readyState = "loading", scrollTop = 0 }) {
  const rootClasses = new Set();
  const classLog = [];
  const cells = SLOTS.map((slot) => ({ dataset: { productSlot: slot }, active: slot === defaultSlot }));
  const links = ["previous", "next"].map((name) => ({ href: `https://${name}.kaizosha.org/` }));
  const listeners = {};
  const scrolls = [];
  const frames = [];
  const history = [];
  const region = {
    scrollTop,
    scrollTo: (options) => scrolls.push(options),
    addEventListener: (type, fn) => (listeners[`region:${type}`] = fn),
  };
  const attributes = new Set();
  const main = {
    dataset: { defaultSlot, activeSlot: defaultSlot },
    toggleAttribute: (name, on) => (on ? attributes.add(name) : attributes.delete(name)),
    querySelector(selector) {
      if (selector === ".product-cell.is-active") return cells.find((cell) => cell.active);
      if (selector === ".product-scroll") return region;
      const slot = selector.match(/data-product-slot="([^"]*)"/)?.[1];
      return cells.find((cell) => cell.dataset.productSlot === slot) ?? null;
    },
    querySelectorAll: () => links,
  };
  const document = {
    readyState,
    documentElement: {
      classList: {
        add: (name) => (rootClasses.add(name), classLog.push(`+${name}`)),
        remove: (name) => (rootClasses.delete(name), classLog.push(`-${name}`)),
      },
    },
    querySelector: () => main,
    addEventListener: (type, fn) => (listeners[type] = fn),
  };
  const window = {
    location: { href: `https://hush.kaizosha.org/${search}${hash}` },
    history: { replaceState: (_state, _title, url) => history.push(url) },
    requestAnimationFrame: (fn) => frames.push(fn),
  };
  vm.runInNewContext(source, { window, document, URL, Number });
  const bootedBeforeReady = rootClasses.has("product-page-booting");
  listeners.DOMContentLoaded?.();
  frames.forEach((fn) => fn());
  return { cells, links, main, rootClasses, classLog, scrolls, history, bootedBeforeReady, region, listeners, attributes };
}

function assertHandoff(input) {
  const result = run(input);
  const params = new URLSearchParams(input.search);
  const requested = params.get("slot");
  const scroll = Number.parseFloat(params.get("scroll") ?? "");
  const handoff = params.has("slot") || params.has("scroll");
  const expectedSlot = SLOTS.includes(requested) ? requested : input.defaultSlot;
  const active = result.cells.find((cell) => cell.active);
  const context = JSON.stringify(input);

  assert.deepEqual(result.cells.map((cell) => cell.dataset.productSlot).sort(), [...SLOTS].sort(), `slots stay a permutation ${context}`);
  assert.equal(active.dataset.productSlot, expectedSlot, `active cell lands in the requested slot ${context}`);
  assert.equal(result.main.dataset.activeSlot, expectedSlot, `main mirrors the active slot ${context}`);
  for (const link of result.links) {
    const url = new URL(link.href);
    assert.equal(url.searchParams.get("slot"), expectedSlot, `ring links carry the slot ${context}`);
    assert.match(url.origin + url.pathname, /^https:\/\/(previous|next)\.kaizosha\.org\/$/);
  }
  assert.equal(result.rootClasses.size, 0, `the page is never left hidden ${context}`);
  assert.equal(result.bootedBeforeReady, handoff && input.readyState === "loading", `only a handoff hides first paint ${context}`);
  assert.equal(result.scrolls.length > 0, Number.isFinite(scroll) && scroll > 0, `scroll restores only for a positive offset ${context}`);
  assert.equal(result.history.length, handoff ? 1 : 0, `the address is cleaned exactly once ${context}`);
  if (handoff) {
    const cleaned = new URL(result.history[0], "https://hush.kaizosha.org");
    assert(!cleaned.searchParams.has("slot") && !cleaned.searchParams.has("scroll"));
    params.delete("slot");
    params.delete("scroll");
    assert.equal(cleaned.searchParams.toString(), params.toString(), `other parameters survive ${context}`);
    assert.equal(cleaned.hash, input.hash ?? "");
  }
}

test("every default slot × every requested slot resolves to one consistent layout", () => {
  for (const defaultSlot of SLOTS) {
    for (const requested of [...SLOTS, null, "", "center", "TOP-LEFT", "top-left ", '"]', "__proto__"]) {
      for (const scroll of [null, "", "0", "-4", "31.26", "abc", "Infinity", "1e3"]) {
        for (const readyState of ["loading", "interactive", "complete"]) {
          const params = new URLSearchParams();
          if (requested !== null) params.set("slot", requested);
          if (scroll !== null) params.set("scroll", scroll);
          const search = params.size ? `?${params}` : "";
          assertHandoff({ search, defaultSlot, readyState });
        }
      }
    }
  }
});

test("arbitrary query strings never break the layout or leave the page hidden", () => {
  forAll(2000, (rng) => {
    const params = new URLSearchParams();
    for (let count = rng.int(0, 4); count > 0; count--) {
      params.append(rng.pick(["slot", "scroll", "utm_source", "q", rng.string("abc", 4) || "x"]), rng.pick([...SLOTS, rng.string(), String(rng.int(-50, 5000) / 7)]));
    }
    assertHandoff({
      search: params.size ? `?${params}` : "",
      hash: rng.pick(["", "#about", "#privacy"]),
      defaultSlot: rng.pick(SLOTS),
      readyState: rng.pick(["loading", "complete"]),
    });
  });
});

test("the mark steps aside only while the reader has scrolled", () => {
  const result = run({});
  for (const [top, hidden] of [[0, false], [24, false], [25, true], [900, true], [3, false]]) {
    result.region.scrollTop = top;
    result.listeners["region:scroll"]();
    assert.equal(result.attributes.has("data-product-scrolled"), hidden);
  }
});
