// Product sites: place the expanded cell in the quadrant the directory handed off from.
// Loaded as a blocking head script so a handoff visit never paints the default layout.
(() => {
  "use strict";

  const SLOTS = ["top-left", "top-right", "bottom-left", "bottom-right"];
  const root = document.documentElement;
  const url = new URL(window.location.href);
  const requestedSlot = url.searchParams.get("slot");
  const requestedScroll = Number.parseFloat(url.searchParams.get("scroll") ?? "");
  const isHandoff = url.searchParams.has("slot") || url.searchParams.has("scroll");

  if (isHandoff) {
    root.classList.add("product-page-booting");
  }

  const apply = () => {
    const main = document.querySelector(".home-main[data-default-slot]");

    if (!main) {
      return;
    }

    const activeCell = main.querySelector(".product-cell.is-active");
    const currentSlot = activeCell?.dataset.productSlot;

    if (SLOTS.includes(requestedSlot) && SLOTS.includes(currentSlot)) {
      const displaced = main.querySelector(
        `.product-cell[data-product-slot="${requestedSlot}"]`,
      );

      if (displaced && displaced !== activeCell) {
        displaced.dataset.productSlot = currentSlot;
        activeCell.dataset.productSlot = requestedSlot;
      }

      main.dataset.activeSlot = activeCell.dataset.productSlot;
    }

    const activeSlot = main.dataset.activeSlot;

    main
      .querySelectorAll("[data-product-previous], [data-product-next]")
      .forEach((link) => {
        const destination = new URL(link.href);

        destination.searchParams.set("slot", activeSlot);
        link.href = destination.href;
      });

    const scrollRegion = main.querySelector(".product-scroll");

    // On narrow screens the mark floats over the copy; step it aside once reading starts.
    scrollRegion?.addEventListener(
      "scroll",
      () => main.toggleAttribute("data-product-scrolled", scrollRegion.scrollTop > 24),
      { passive: true },
    );

    if (scrollRegion && Number.isFinite(requestedScroll) && requestedScroll > 0) {
      const restoreScroll = () => {
        scrollRegion.scrollTo({ top: requestedScroll, behavior: "instant" });
      };

      restoreScroll();
      window.requestAnimationFrame(restoreScroll);
    }

    if (isHandoff) {
      url.searchParams.delete("slot");
      url.searchParams.delete("scroll");
      window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    }
  };

  const boot = () => {
    try {
      apply();
    } finally {
      root.classList.remove("product-page-booting");
    }
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
})();
