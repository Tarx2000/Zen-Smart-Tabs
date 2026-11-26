import { GROUP_SELECTOR, groupHeader } from "./sidebar-elements.mjs";
import {
  animateSortElement,
  computeCrossSpaceDuration,
  computeFlightDuration,
  computeStaggerStep,
  createPresentationScope,
  EASE_OUT_EXPO,
  prefersReducedMotion,
  SETTLE_EASE,
  SPRING_EASE,
} from "./sort-motion.mjs";

const HTML = "http://www.w3.org/1999/xhtml";
const SVG = "http://www.w3.org/2000/svg";
const MAX_PRESENTATIONS = 24;
const LIBRARY_FLIGHT_MIN_MS = 480;
const LIBRARY_FLIGHT_MAX_MS = 640;
const LIBRARY_FLIGHT_STAGGER_MS = 80;

export const activeLibrarySection = (win) => {
  const library = win.document.querySelector("zen-library");
  if (!library?.constructor.isLibrarySlightlyOpen || library.activeTab !== "spaces") return null;
  const section = library.querySelector("zen-library-spaces-section");
  return section?.isConnected && typeof section.refreshStripsNow === "function" &&
    typeof section.realElementFor === "function" ? section : null;
};

const isTransparentColor = (color) => {
  if (!color) return true;
  const trimmed = color.trim().toLowerCase();
  return trimmed === "transparent" || trimmed === "rgba(0, 0, 0, 0)" || /^rgba\([^)]*,\s*0(?:\.0+)?\s*\)$/.test(trimmed);
};

/**
 * Measure visible Library rows with zero per-tab layout thrashing:
 * `.zen-library-space-body` rects and `.zen-library-space` computed styles are
 * read ONCE per space card instead of once per tab.
 */
const libraryRows = (win, section, captureAppearance = false) => {
  const winWidth = win.innerWidth;
  const winHeight = win.innerHeight;
  const cardCache = new Map();

  const getCardInfo = (card) => {
    if (!card) return { space: undefined, viewport: null, background: "" };
    if (cardCache.has(card)) return cardCache.get(card);
    const body = card.querySelector?.(".zen-library-space-body");
    const viewport = body?.getBoundingClientRect?.() || null;
    const background = captureAppearance ? (win.getComputedStyle(card).backgroundColor || "") : "";
    const info = { space: card.dataset?.uuid, viewport, background };
    cardCache.set(card, info);
    return info;
  };

  return [...section.querySelectorAll(`.zen-library-space-tabs :is(tab, ${GROUP_SELECTOR})`)]
    .flatMap((copy) => {
      const real = section.realElementFor(copy);
      if (!real || real.hasAttribute("zen-empty-tab")) return [];
      const isGroup = copy.matches(GROUP_SELECTOR);
      const node = isGroup ? groupHeader(copy) : copy;
      const bounds = node.getBoundingClientRect();
      const card = copy.closest(".zen-library-space");
      const { space, viewport, background } = getCardInfo(card);
      const style = win.getComputedStyle(node);
      const visible = bounds.width > 2 && bounds.height > 2 && bounds.bottom > 0 && bounds.top < winHeight &&
        bounds.right > 0 && bounds.left < winWidth &&
        (!viewport || (bounds.bottom > viewport.top && bounds.top < viewport.bottom &&
          bounds.right > viewport.left && bounds.left < viewport.right)) &&
        style.visibility !== "hidden" && style.display !== "none";
      const row = {
        real,
        node,
        visible,
        space,
        rect: { left: bounds.left, top: bounds.top, width: bounds.width, height: Math.min(bounds.height, 44) },
      };
      if (captureAppearance && visible) {
        const accent = isGroup ? win.getComputedStyle(copy).getPropertyValue("--tab-group-color").trim() : "";
        row.appearance = {
          color: style.color,
          background: isTransparentColor(background) ? "" : background,
          font: style.font,
          label: real.label || real.getAttribute("label") || "Tab",
          group: isGroup,
          image: real.image || "",
          accent,
        };
      }
      return [row];
    });
};

// A layer of ordinary HTML, never cloned tab/group/browser elements. It doesn't
// hide originals or Library copies. Refreshing native strips cannot retain a
// hidden state, cancel its movement or transfer an event listener to live data.
const createDetachedLayer = (win) => {
  const layer = win.document.createElementNS(HTML, "div");
  layer.className = "zao-library-animation-layer";
  layer.setAttribute("data-zao-animation", "true");
  layer.setAttribute("aria-hidden", "true");
  return layer;
};

const createFlightSvgIcon = (doc, isGroup) => {
  const svg = doc.createElementNS(SVG, "svg");
  svg.setAttribute("class", isGroup ? "zao-flight-folder" : "zao-flight-tab");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", isGroup ? "var(--zao-flight-accent, currentColor)" : "currentColor");
  svg.setAttribute("stroke-width", "1.4");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  const path = doc.createElementNS(SVG, "path");
  path.setAttribute(
    "d",
    isGroup
      ? "M1.75 4.25A1.25 1.25 0 0 1 3 3h3.1l1.4 1.5H13a1.25 1.25 0 0 1 1.25 1.25v6A1.25 1.25 0 0 1 13 13H3a1.25 1.25 0 0 1-1.25-1.25z"
      : "M4 2.25h5.25L12.5 5.5v8.25a1 1 0 0 1-1 1h-7.5a1 1 0 0 1-1-1V3.25a1 1 0 0 1 1-1z M9 2.5v3.25h3.25",
  );
  svg.appendChild(path);
  return svg;
};

const createPresentation = (win, layer, row) => {
  const ghost = win.document.createElementNS(HTML, "div");
  ghost.className = "zao-library-flight";
  const { rect, appearance } = row;
  Object.assign(ghost.style, {
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    width: `${rect.width}px`,
    height: `${Math.max(24, rect.height)}px`,
    color: appearance.color,
    font: appearance.font,
  });
  // Only override frosted CSS fill when the space card has a non-transparent surface.
  if (appearance.background) {
    ghost.style.backgroundColor = `color-mix(in srgb, ${appearance.background} 92%, var(--toolbar-bgcolor, Canvas))`;
  }
  if (appearance.group && appearance.accent) ghost.style.setProperty("--zao-flight-accent", appearance.accent);

  let icon;
  if (appearance.image) {
    icon = win.document.createElementNS(HTML, "img");
    icon.className = appearance.group ? "zao-flight-folder" : "zao-flight-tab";
    icon.src = appearance.image;
    icon.alt = "";
    icon.addEventListener("error", () => icon.replaceWith(createFlightSvgIcon(win.document, appearance.group)), { once: true });
  } else {
    icon = createFlightSvgIcon(win.document, appearance.group);
  }
  const label = win.document.createElementNS(HTML, "span");
  label.textContent = appearance.label;
  ghost.append(icon, label);
  layer.appendChild(ghost);
  return ghost;
};

export const animateLibraryChanges = async (
  win,
  section,
  mutate,
  reducedMotion = prefersReducedMotion(win),
  entries,
  { signal } = {},
) => {
  const isReduced = Boolean(reducedMotion || prefersReducedMotion(win));
  const diagnostics = {
    startedAt: Date.now(),
    surface: "library",
    reducedMotion: isReduced,
    flyCount: 0,
    flipCount: 0,
    backgroundCount: 0,
    entranceCount: 0,
    nativeRefresh: false,
    cancelled: false,
    presentationFailed: false,
    finished: false,
  };
  win.ZenTabSortingLastAnimation = diagnostics;

  let before = new Map();
  try {
    if (!isReduced && !signal?.aborted) {
      before = new Map(libraryRows(win, section, true).map((row) => [row.real, row]));
    }
  } catch {
    diagnostics.presentationFailed = true;
  }

  let layer = null;
  let scope = null;
  let refreshedOnce = false;

  const refreshStripsOnce = () => {
    if (refreshedOnce || win.closed || !section.isConnected) return;
    refreshedOnce = true;
    try {
      section.refreshStripsNow();
      diagnostics.nativeRefresh = true;
    } catch {
      /* Rebuild from surviving native data even after partial failure. */
    }
  };

  try {
    let result;
    try {
      result = await mutate();
    } finally {
      refreshStripsOnce();
    }

    if (isReduced || win.closed || signal?.aborted || diagnostics.presentationFailed) {
      diagnostics.cancelled = Boolean(signal?.aborted);
      return result;
    }

    try {
      if (activeLibrarySection(win) !== section) return result;
      const after = libraryRows(win, section);
      const afterMap = new Map(after.map((row) => [row.real, row]));
      const units = entries?.map((entry) => entry.node) ||
        after.filter((row) => !row.real.matches(GROUP_SELECTOR)).map((row) => row.real);

      // Atomic folder/group moves get one header flight, never a flight per child.
      const flights = units.flatMap((real) => {
        const origin = before.get(real);
        const target = afterMap.get(real);
        return origin?.visible && target?.visible && origin.space !== target.space && origin.appearance
          ? [{ real, origin, target }]
          : [];
      }).slice(0, MAX_PRESENTATIONS);

      const covered = (real) => flights.some((flight) => flight.real === real || flight.real.contains(real));

      // Intra-space FLIP animations when rows stay in the same Library card but shift position.
      const intraSpaceFlips = after.flatMap((row) => {
        if (!row.visible || covered(row.real)) return [];
        const origin = before.get(row.real);
        if (!origin?.visible || origin.space !== row.space) return [];
        const dx = origin.rect.left - row.rect.left;
        const dy = origin.rect.top - row.rect.top;
        if (Math.abs(dx) + Math.abs(dy) < 1) return [];
        return [{ row, dx, dy }];
      }).slice(0, MAX_PRESENTATIONS);

      const incoming = after.filter((row) => row.visible && !covered(row.real) &&
        (!before.has(row.real) || before.get(row.real).space !== row.space)).slice(0, MAX_PRESENTATIONS);
      diagnostics.backgroundCount = after.filter((row) => !covered(row.real) &&
        (!before.has(row.real) || before.get(row.real).space !== row.space)).length - incoming.length;

      scope = createPresentationScope(win, {
        container: section,
        signal,
        checkActive: () => activeLibrarySection(win) === section,
        scrollThreshold: 0,
      });
      if (scope.cancelled) {
        diagnostics.cancelled = true;
        return result;
      }

      const tasks = [];

      for (const { row, dx, dy } of intraSpaceFlips) {
        diagnostics.flipCount++;
        const duration = computeFlightDuration(Math.hypot(dx, dy), { min: 300, max: 440, base: 250, scale: 9 });
        tasks.push(animateSortElement(win, row.node, {
          transform: [`translate3d(${dx}px, ${dy}px, 0)`, "translate3d(0, 0, 0)"],
        }, { duration, easing: SETTLE_EASE, fill: "both" }, scope.interrupted, signal));
      }

      const incomingStagger = computeStaggerStep(incoming.length, { ideal: 45, maxWindow: 280 });
      for (const [idx, row] of incoming.entries()) {
        diagnostics.entranceCount++;
        const delay = Math.round(idx * incomingStagger);
        tasks.push(animateSortElement(win, row.node, {
          transform: ["translate3d(0, 8px, 0)", "translate3d(0, 0, 0)"],
          opacity: [0.65, 1],
        }, { duration: 320, delay, easing: SETTLE_EASE, fill: "both" }, scope.interrupted, signal));
      }

      if (flights.length) {
        // Batch all flight ghosts inside the detached layer, then append ONCE.
        layer = createDetachedLayer(win);
        const flightEntries = flights.map((flight) => ({
          flight,
          ghost: createPresentation(win, layer, flight.origin),
        }));
        win.document.documentElement.appendChild(layer);

        const flightStagger = computeStaggerStep(flights.length, {
          ideal: LIBRARY_FLIGHT_STAGGER_MS,
          maxWindow: 480,
        });

        for (const [index, { flight, ghost }] of flightEntries.entries()) {
          const dx = flight.target.rect.left - flight.origin.rect.left;
          const dy = flight.target.rect.top - flight.origin.rect.top;
          const dist = Math.hypot(dx, dy);
          const scale = flight.origin.rect.width > 0
            ? Math.max(0.75, Math.min(1.25, flight.target.rect.width / flight.origin.rect.width))
            : 1;
          const midScale = Math.round(((1 + scale) * 0.5) * 1000) / 1000;
          const arcLift = Math.min(28, Math.max(12, dist * 0.08));
          const midX = Math.round(dx * 0.42);
          const midY = Math.round(dy * 0.36 - arcLift);
          const duration = computeCrossSpaceDuration(dist, {
            min: LIBRARY_FLIGHT_MIN_MS,
            max: LIBRARY_FLIGHT_MAX_MS,
          });
          const delay = Math.round(index * flightStagger);
          diagnostics.flyCount++;

          // Deliberate arched flight: lift with SPRING_EASE, glide across cards with SETTLE_EASE,
          // then crossfade cleanly into the destination copy.
          tasks.push(animateSortElement(win, ghost, [
            { transform: "translate3d(0, 0, 0) scale(1)", opacity: 0.96, offset: 0, easing: SPRING_EASE },
            {
              transform: `translate3d(${midX}px, ${midY}px, 0) scale(${midScale}, 1.035)`,
              opacity: 1,
              offset: 0.36,
              easing: SETTLE_EASE,
            },
            {
              transform: `translate3d(${dx}px, ${dy}px, 0) scale(${scale}, 1)`,
              opacity: 0.96,
              offset: 0.78,
              easing: SETTLE_EASE,
            },
            {
              transform: `translate3d(${dx}px, ${dy}px, 0) scale(${scale}, 1)`,
              opacity: 0,
              offset: 1,
            },
          ], { duration, delay, fill: "both" }, scope.interrupted, signal)
            .finally(() => ghost.remove()));

          tasks.push(animateSortElement(win, flight.target.node, [
            { opacity: 0, transform: "scale(0.97)", offset: 0 },
            { opacity: 0, transform: "scale(0.97)", offset: 0.78, easing: SETTLE_EASE },
            { opacity: 1, transform: "scale(1)", offset: 1 },
          ], { duration, delay, easing: SETTLE_EASE, fill: "both" }, scope.interrupted, signal));

          // Subtle arrival glow on destination row inside the detached Library layer.
          const glow = win.document.createElementNS(HTML, "div");
          glow.className = "zao-arrival-glow";
          glow.setAttribute("data-zao-library-arrival", "true");
          Object.assign(glow.style, {
            left: `${flight.target.rect.left}px`,
            top: `${flight.target.rect.top}px`,
            width: `${flight.target.rect.width}px`,
            height: `${Math.max(24, flight.target.rect.height)}px`,
          });
          if (flight.origin.appearance?.accent) {
            glow.style.setProperty("--zao-flight-accent", flight.origin.appearance.accent);
          }
          layer.appendChild(glow);
          tasks.push(animateSortElement(win, glow, [
            { opacity: 0, transform: "scale(0.98)", offset: 0, easing: EASE_OUT_EXPO },
            { opacity: 0.9, transform: "scale(1.01)", offset: 0.38, easing: SETTLE_EASE },
            { opacity: 0, transform: "scale(1.02)", offset: 1 },
          ], {
            duration: 280,
            delay: Math.round(delay + duration * 0.74),
            fill: "both",
          }, scope.interrupted, signal)
            .finally(() => glow.remove()));
        }
      }

      await Promise.allSettled(tasks);
      diagnostics.cancelled = scope.cancelled;
      return result;
    } catch {
      // Never replay mutate() to recover a presentation error. Native data is
      // already committed; finish successfully without a visual effect.
      diagnostics.presentationFailed = true;
      return result;
    }
  } finally {
    scope?.dispose();
    layer?.remove();
    diagnostics.finished = true;
    diagnostics.finishedAt = Date.now();
  }
};
