import { GROUP_SELECTOR, groupHeader, isSidebarCopy } from "./sidebar-elements.mjs";
import { activeLibrarySection, animateLibraryChanges } from "./library-sort-animation.mjs";
import {
  animateSortElement,
  buildCrossSpaceFlightKeyframes,
  buildSpaceArrivalPulseKeyframes,
  computeCrossSpaceDuration,
  computeFlightDuration,
  computeStaggerStep,
  createPresentationScope,
  CROSS_SPACE_FLIGHT_MAX_MS,
  CROSS_SPACE_FLIGHT_MIN_MS,
  CROSS_SPACE_LIFT_MS,
  CROSS_SPACE_STAGGER_MS,
  EASE_OUT_EXPO,
  prefersReducedMotion,
  SETTLE_EASE,
  SPACE_PULSE_MS,
  SPRING_EASE,
} from "./sort-motion.mjs";
import { showToast } from "./ui-toast.mjs";
import { getLocale } from "./i18n.mjs";

const HTML = "http://www.w3.org/1999/xhtml";
const SVG = "http://www.w3.org/2000/svg";
const MAX_GHOSTS = 36;
const MAX_ARRIVALS = 18;
const MAX_SPACE_RINGS = 6;
const MAX_SPACE_PULSE_BEATS = 5;
const OFFSCREEN_EXIT_PX = 36;
const DEFAULT_BUDGET_MS = 3800;

const readBounds = (element) => {
  const rect = element.getBoundingClientRect();
  return {
    left: rect.left,
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
    width: rect.width,
    height: rect.height,
  };
};

const getCachedStyle = (win, element, styleCache) => {
  if (!styleCache) return win.getComputedStyle(element);
  if (styleCache.has(element)) return styleCache.get(element);
  const style = win.getComputedStyle(element);
  styleCache.set(element, style);
  return style;
};

const readPseudoStyle = (win, element, pseudo) => {
  if (!element || typeof win?.getComputedStyle !== "function") return null;
  try {
    return win.getComputedStyle(element, pseudo) || null;
  } catch {
    return null;
  }
};

const isTransparentColor = (color) => {
  if (!color || typeof color !== "string") return true;
  const trimmed = color.trim().toLowerCase();
  return !trimmed || trimmed === "transparent" || trimmed === "none" ||
    trimmed === "rgba(0, 0, 0, 0)" || /^rgba\([^)]*,\s*0(?:\.0+)?\s*\)$/.test(trimmed);
};

const isZeroRadius = (radius) => {
  if (!radius || typeof radius !== "string") return true;
  const trimmed = radius.trim();
  return !trimmed || /^0(?:px|%|rem|em)?(?:\s+0(?:px|%|rem|em)?)*$/.test(trimmed);
};

const currentNodeSpaceId = (node) =>
  node?.getAttribute?.("zen-workspace-id") || node?.closest?.("zen-workspace")?.id || "";

const resolveEntrySourceSpaceId = (entry) =>
  entry?.fromWorkspaceId || entry?.sourceSpaceId || currentNodeSpaceId(entry?.node);

const resolveEntryTargetSpaceId = (entry) =>
  entry?.toWorkspaceId || entry?.targetSpaceId || "";

const resolveEntryIsGroup = (entry) =>
  Boolean(
    entry?.isFolder ||
    entry?.isGroup ||
    entry?.kind === "folder" ||
    entry?.kind === "group" ||
    entry?.node?.matches?.(GROUP_SELECTOR),
  );

const isInActiveWorkspace = (win, element) => {
  const workspace = element.closest?.("zen-workspace");
  return !workspace || workspace.id === win.gZenWorkspaces?.activeWorkspace;
};

const visibleRect = (
  win,
  element,
  allowHidden = false,
  viewport = null,
  winWidth = win.innerWidth,
  winHeight = win.innerHeight,
  styleCache = null,
) => {
  if (!element?.isConnected || isSidebarCopy(element)) return null;
  // Hidden workspace strips can retain on-screen rectangles while clipping or
  // opacity hides them. They are background moves, never visible flight origins.
  if (!isInActiveWorkspace(win, element)) return null;
  const rect = readBounds(element);
  if (rect.width < 2 || rect.height < 2 || rect.bottom <= 0 || rect.top >= winHeight || rect.right <= 0 || rect.left >= winWidth) return null;
  const style = getCachedStyle(win, element, styleCache);
  if (style.display === "none" || (!allowHidden && style.visibility === "hidden")) return null;
  if (viewport && (rect.bottom <= viewport.top || rect.top >= viewport.bottom || rect.right <= viewport.left || rect.left >= viewport.right)) return null;
  return { left: rect.left, top: rect.top, width: rect.width, height: Math.min(rect.height, 48) };
};

const elementRect = (
  win,
  node,
  allowHidden = false,
  viewport = null,
  winWidth = win.innerWidth,
  winHeight = win.innerHeight,
  styleCache = null,
) => {
  let anchor = node.matches?.(GROUP_SELECTOR) ? groupHeader(node) : node;
  let rect = visibleRect(win, anchor, allowHidden, viewport, winWidth, winHeight, styleCache);
  let group = node.parentElement?.closest?.(GROUP_SELECTOR);
  while (!rect && group) {
    anchor = groupHeader(group);
    rect = visibleRect(win, anchor, allowHidden, viewport, winWidth, winHeight, styleCache);
    group = group.parentElement?.closest?.(GROUP_SELECTOR);
  }
  return rect;
};

/**
 * Unclipped layout rect for a same-space target whose node or ancestor group
 * is currently scrolled outside the sidebar viewport.
 */
const unclippedElementRect = (win, node, styleCache = null) => {
  if (!node?.isConnected || isSidebarCopy(node) || !isInActiveWorkspace(win, node)) return null;
  let anchor = node.matches?.(GROUP_SELECTOR) ? groupHeader(node) : node;
  let group = node.parentElement?.closest?.(GROUP_SELECTOR);
  while (anchor) {
    if (anchor.isConnected) {
      const style = getCachedStyle(win, anchor, styleCache);
      if (style.display !== "none") {
        const rect = readBounds(anchor);
        if (rect.width >= 2 && rect.height >= 2) return rect;
      }
    }
    if (!group) break;
    anchor = groupHeader(group);
    group = group.parentElement?.closest?.(GROUP_SELECTOR);
  }
  return null;
};

const createFallbackIconSvg = (doc, isGroup) => {
  const svg = doc.createElementNS(SVG, "svg");
  svg.setAttribute("class", `zao-ghost-icon ${isGroup ? "zao-ghost-icon-folder" : "zao-ghost-icon-tab"}`);
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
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

const createFolderChevronSvg = (doc) => {
  const svg = doc.createElementNS(SVG, "svg");
  svg.setAttribute("class", "zao-ghost-chevron");
  svg.setAttribute("viewBox", "0 0 12 12");
  svg.setAttribute("width", "11");
  svg.setAttribute("height", "11");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  Object.assign(svg.style, {
    marginLeft: "auto",
    opacity: "0.55",
    flex: "0 0 auto",
  });
  const path = doc.createElementNS(SVG, "path");
  path.setAttribute("d", "M4.5 2.75 7.75 6 4.5 9.25");
  svg.appendChild(path);
  return svg;
};

const createGhostIcon = (doc, entry) => {
  if (entry.image) {
    const img = doc.createElementNS(HTML, "img");
    img.className = "zao-ghost-icon";
    img.src = entry.image;
    img.alt = "";
    img.addEventListener("error", () => img.replaceWith(createFallbackIconSvg(doc, entry.isGroup)), { once: true });
    return img;
  }
  return createFallbackIconSvg(doc, entry.isGroup);
};

const readGroupAccent = (entry, nodeStyle, anchorStyle) => {
  const candidates = [
    entry?.accent,
    entry?.color,
    nodeStyle?.getPropertyValue?.("--zia-folder-swatch"),
    nodeStyle?.getPropertyValue?.("--atg-folder-tint"),
    nodeStyle?.getPropertyValue?.("--tab-group-color"),
    anchorStyle?.getPropertyValue?.("--tab-group-color"),
  ];
  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue;
    const trimmed = candidate.trim();
    if (trimmed && !isTransparentColor(trimmed)) return trimmed;
  }
  return "";
};

const captureEntryAppearance = (win, node, rect, styleCache = null, entry = null) => {
  const isGroup = resolveEntryIsGroup(entry || { node });
  if (!rect) return { isGroup };
  const anchor = isGroup ? groupHeader(node) : node;
  const style = getCachedStyle(win, anchor, styleCache);
  const nodeStyle = isGroup ? getCachedStyle(win, node, styleCache) : style;
  const labelEl = isGroup
    ? anchor.querySelector?.(".tab-group-label, label")
    : anchor.querySelector?.(".tab-label");
  const labelStyle = labelEl ? getCachedStyle(win, labelEl, styleCache) : style;
  const accent = isGroup ? readGroupAccent(entry, nodeStyle, style) : "";

  let backgroundColor = !isTransparentColor(style.backgroundColor) ? style.backgroundColor : "";
  let borderColor = !isTransparentColor(style.borderColor) ? style.borderColor : "";
  let borderRadius = !isZeroRadius(style.borderRadius) ? style.borderRadius : "";

  // Zia & Folder Engine paint tinted folder card surfaces on ::before pseudo-elements.
  if (isGroup && (!backgroundColor || !borderRadius || !borderColor)) {
    for (const candidateEl of [node, anchor]) {
      const pseudo = readPseudoStyle(win, candidateEl, "::before");
      if (!pseudo) continue;
      if (!backgroundColor && !isTransparentColor(pseudo.backgroundColor)) {
        backgroundColor = pseudo.backgroundColor;
      }
      if (!borderColor && !isTransparentColor(pseudo.borderColor)) {
        borderColor = pseudo.borderColor;
      }
      if (!borderRadius && !isZeroRadius(pseudo.borderRadius)) {
        borderRadius = pseudo.borderRadius;
      }
    }
  }

  return {
    image: !isGroup ? (node.image || "") : "",
    isGroup,
    compact: rect.width <= 52,
    color: labelStyle.color || style.color || "",
    font: labelStyle.font || style.font || "",
    fontWeight: labelStyle.fontWeight || style.fontWeight || "",
    borderRadius: borderRadius || style.borderRadius || "",
    backgroundColor,
    borderColor,
    accent,
  };
};

const isWorkspaceSwitcherButton = (el) => {
  if (!el?.isConnected || isSidebarCopy(el)) return false;
  if (el.matches?.("tab, tab-group, zen-folder, zen-workspace, tab-split-view-wrapper")) return false;
  if (el.closest?.("zen-workspace")) return false;
  return true;
};

/**
 * Resolve real Space icon buttons from Zen's `#zen-workspaces-button` strip
 * (`toolbarbutton[zen-workspace-id]`, `.zen-workspace-button[zen-workspace-id]`, etc.),
 * supporting horizontally scrolled icon strips, tooltip name matching, workspace
 * indicators, and compact single-strip fallback without false-targeting missing Spaces.
 */
const collectSpaceAnchors = (win, winWidth, winHeight, styleCache = null) => {
  const anchorsById = new Map();
  const anchorsByName = new Map();

  const iconsBar = win.gZenWorkspaces?.workspaceIcons ||
    win.document.getElementById?.("zen-workspaces-button") ||
    win.document.querySelector?.("#zen-workspaces-button") ||
    null;

  const iconsBarRect = iconsBar && iconsBar.getAttribute?.("dont-show") !== "true"
    ? visibleRect(win, iconsBar, false, null, winWidth, winHeight, styleCache)
    : null;

  let iconsBarButtonCount = 0;

  const readBaseOpacity = (el) => {
    const raw = Number.parseFloat(getCachedStyle(win, el, styleCache)?.opacity);
    return Number.isFinite(raw) ? Math.max(0.4, Math.min(1, raw)) : 1;
  };

  const registerButton = (element, inIconsBar) => {
    if (!isWorkspaceSwitcherButton(element)) return;
    const id = element.getAttribute("zen-workspace-id");
    if (!id) return;
    if (inIconsBar) iconsBarButtonCount++;
    if (anchorsById.has(id)) return;

    let rect = visibleRect(win, element, false, null, winWidth, winHeight, styleCache);
    let overflowed = false;

    if (inIconsBar && iconsBarRect) {
      const style = getCachedStyle(win, element, styleCache);
      if (style.display === "none" || style.visibility === "hidden") return;
      const raw = readBounds(element);
      if (raw.width < 2 || raw.height < 2) return;
      const barLeft = iconsBarRect.left;
      const barRight = iconsBarRect.left + iconsBarRect.width;
      const outsideBar = raw.right <= barLeft + 1 || raw.left >= barRight - 1;
      if (!rect || outsideBar) {
        overflowed = true;
        const clampedWidth = Math.min(Math.max(raw.width, 20), iconsBarRect.width);
        const clampedLeft = raw.left < barLeft
          ? barLeft
          : Math.max(barLeft, barRight - clampedWidth);
        rect = {
          left: clampedLeft,
          top: iconsBarRect.top,
          width: clampedWidth,
          height: iconsBarRect.height,
        };
      }
    }

    if (!rect) return;
    const anchor = {
      id,
      rect,
      element: overflowed && iconsBar ? iconsBar : element,
      iconElement: element.querySelector?.(".zen-workspace-icon") || null,
      baseOpacity: readBaseOpacity(overflowed && iconsBar ? iconsBar : element),
      overflowed,
      fallback: false,
      kind: "button",
    };
    anchorsById.set(id, anchor);

    const tooltip = (
      element.getAttribute("tooltiptext") ||
      element.getAttribute("aria-label") ||
      element.getAttribute("label") ||
      ""
    ).trim().toLowerCase();
    if (tooltip && !anchorsByName.has(tooltip)) {
      anchorsByName.set(tooltip, anchor);
    }
  };

  if (iconsBar?.isConnected) {
    const barCandidates = iconsBar.querySelectorAll?.(
      "toolbarbutton[zen-workspace-id], .zen-workspace-button[zen-workspace-id], [zen-workspace-id]",
    ) || [];
    for (const element of barCandidates) registerButton(element, true);
  }

  const docCandidates = win.document.querySelectorAll?.(
    "toolbarbutton[zen-workspace-id], .zen-workspace-button[zen-workspace-id]",
  ) || [];
  for (const element of docCandidates) {
    registerButton(element, Boolean(iconsBar?.contains?.(element)));
  }

  return (id, spaceName = "") => {
    if (id && anchorsById.has(id)) return anchorsById.get(id);

    const normalizedName = typeof spaceName === "string" ? spaceName.trim().toLowerCase() : "";
    if (normalizedName && anchorsByName.has(normalizedName)) {
      const matched = anchorsByName.get(normalizedName);
      if (id) anchorsById.set(id, matched);
      return matched;
    }

    if (id) {
      const indicator = win.gZenWorkspaces?.workspaceElement?.(id)?.indicator;
      const indicatorRect = indicator
        ? visibleRect(win, indicator, false, null, winWidth, winHeight, styleCache)
        : null;
      if (indicatorRect) {
        const anchor = {
          id,
          rect: indicatorRect,
          element: indicator,
          iconElement: null,
          baseOpacity: readBaseOpacity(indicator),
          overflowed: false,
          fallback: false,
          kind: "indicator",
        };
        anchorsById.set(id, anchor);
        return anchor;
      }
    }

    // Compact single-button Space strip fallback when individual workspace buttons aren't rendered.
    if (iconsBarRect && iconsBarButtonCount === 0) {
      return {
        id: id || "spaces-strip",
        rect: iconsBarRect,
        element: iconsBar,
        iconElement: null,
        baseOpacity: readBaseOpacity(iconsBar),
        overflowed: false,
        fallback: true,
        kind: "strip",
      };
    }

    if (id) anchorsById.set(id, null);
    return null;
  };
};

const sampleEvenly = (items, maxCount) => {
  if (items.length <= maxCount) return items;
  if (maxCount <= 1) return [items[0]];
  const out = [];
  for (let i = 0; i < maxCount; i++) {
    const idx = Math.round((i * (items.length - 1)) / (maxCount - 1));
    out.push(items[idx]);
  }
  return out;
};

const formatBackgroundSummary = (win, count, routes) => {
  const de = getLocale(win) === "de";
  const routeSuffix = routes.length ? `: ${routes.slice(0, 2).join(", ")}` : "";
  if (de) {
    return `${count} weitere Elemente${routeSuffix || " wurden einsortiert"}`;
  }
  return `${count} more ${count === 1 ? "item" : "items"}${routeSuffix || " sorted"}`;
};

const isDescendantOfAny = (node, ancestors) => {
  if (!ancestors.size) return false;
  let cur = node?.parentElement || null;
  while (cur) {
    if (ancestors.has(cur)) return true;
    cur = cur.parentElement;
  }
  return false;
};

/** Native mutations plus an observable, bounded multi-phase presentation. Never clone live tab elements. */
export const animateSidebarChanges = async (
  win,
  mutate,
  { entries, budget = DEFAULT_BUDGET_MS, signal, onBackgroundSummary } = {},
) => {
  const reducedMotion = prefersReducedMotion(win);
  const librarySection = activeLibrarySection(win);
  if (librarySection) {
    return animateLibraryChanges(win, librarySection, mutate, reducedMotion, entries, { signal });
  }

  const explicit = Boolean(entries);
  const activeSpaceId = win.gZenWorkspaces?.activeWorkspace;
  const activeSpaceEl = win.gZenWorkspaces?.activeWorkspaceElement;
  const scrollbox = activeSpaceEl?.closest?.("arrowscrollbox") || activeSpaceEl?.querySelector?.("arrowscrollbox") || null;

  const diagnostics = {
    startedAt: Date.now(),
    surface: "sidebar",
    reducedMotion,
    flyCount: 0,
    crossSpaceCount: 0,
    departureLiftMs: 0,
    crossSpaceFlightMs: 0,
    crossSpaceStaggerMs: 0,
    spacePulseCount: 0,
    arrivalCount: 0,
    layoutShiftCount: 0,
    offscreenExitCount: 0,
    backgroundCount: 0,
    cancelled: false,
    finished: false,
  };
  win.ZenTabSortingLastAnimation = diagnostics;

  // Short-circuit pre-mutation measurements cleanly when motion is reduced or already aborted.
  if (reducedMotion || win.closed || signal?.aborted) {
    try {
      return await mutate();
    } finally {
      diagnostics.cancelled = Boolean(signal?.aborted);
      diagnostics.finished = true;
      diagnostics.finishedAt = Date.now();
    }
  }

  // Read phase 1: batch ALL pre-mutation geometry & styles before ANY DOM write.
  const styleCache1 = new Map();
  const winWidth1 = win.innerWidth;
  const winHeight1 = win.innerHeight;
  const viewport1 = scrollbox ? readBounds(scrollbox) : null;

  const nodes = entries || [...(win.gBrowser?.tabs || [])]
    .filter((node) => node.getAttribute("zen-workspace-id") === activeSpaceId && !isSidebarCopy(node))
    .map((node) => ({ node, label: node.getAttribute("label") || "Tab" }));

  const before = nodes.map((entry) => {
    const rect = elementRect(win, entry.node, false, viewport1, winWidth1, winHeight1, styleCache1);
    const workspaceId = resolveEntrySourceSpaceId(entry);
    const targetSpaceId = resolveEntryTargetSpaceId(entry);
    return {
      ...entry,
      rect,
      parent: entry.node.parentElement,
      workspaceId,
      toWorkspaceId: targetSpaceId,
      targetSpaceId,
      ...captureEntryAppearance(win, entry.node, rect, styleCache1, entry),
    };
  });

  const existingGroups = new Set(activeSpaceEl?.querySelectorAll(GROUP_SELECTOR) || []);
  const layout = [...(activeSpaceEl?.querySelectorAll(`tab, ${GROUP_SELECTOR}`) || [])]
    .filter((node) => !isSidebarCopy(node))
    .map((node) => (node.matches(GROUP_SELECTOR) ? groupHeader(node) : node))
    .map((node) => ({ node, rect: visibleRect(win, node, false, viewport1, winWidth1, winHeight1, styleCache1) }))
    .filter(({ rect }) => rect);

  const hidden = new Set();
  const hide = (node) => {
    if (!node?.isConnected || hidden.has(node)) return;
    node.setAttribute("data-zao-in-flight", "true");
    hidden.add(node);
  };
  const unhide = (node) => {
    if (!node) return;
    node.removeAttribute("data-zao-in-flight");
    hidden.delete(node);
  };

  let unclippedLayer = null;
  let clippedLayer = null;
  let scope = null;
  const prepared = new Map();

  const createLayerNode = (extraClass = "") => {
    const layer = win.document.createElementNS(HTML, "div");
    layer.className = extraClass
      ? `zao-sort-animation-layer ${extraClass}`
      : "zao-sort-animation-layer";
    layer.setAttribute("data-zao-animation", "true");
    layer.setAttribute("aria-hidden", "true");
    return layer;
  };

  const ensureUnclippedLayer = (attachNow = true) => {
    if (!unclippedLayer) unclippedLayer = createLayerNode();
    if (attachNow && !unclippedLayer.isConnected) {
      win.document.documentElement.appendChild(unclippedLayer);
    }
    return unclippedLayer;
  };

  const ensureClippedLayer = (viewport, winW, winH, attachNow = true) => {
    if (!viewport) return ensureUnclippedLayer(attachNow);
    if (!clippedLayer) clippedLayer = createLayerNode("zao-sort-animation-layer-clipped");
    // Clip strictly to vertical scrollbox bounds with small horizontal breathing room for shadow.
    const top = Math.max(0, Math.round(viewport.top));
    const bottom = Math.max(0, Math.round(winH - viewport.bottom));
    const left = Math.max(0, Math.round(viewport.left - 8));
    const right = Math.max(0, Math.round(winW - viewport.right - 8));
    clippedLayer.style.clipPath = `inset(${top}px ${right}px ${bottom}px ${left}px)`;
    if (attachNow && !clippedLayer.isConnected) {
      win.document.documentElement.appendChild(clippedLayer);
    }
    return clippedLayer;
  };

  const attachLayers = () => {
    if (clippedLayer && !clippedLayer.isConnected) {
      win.document.documentElement.appendChild(clippedLayer);
    }
    if (unclippedLayer && !unclippedLayer.isConnected) {
      win.document.documentElement.appendChild(unclippedLayer);
    }
  };

  const createGhost = (entry, targetLayer) => {
    const ghost = win.document.createElementNS(HTML, "div");
    ghost.className = entry.compact ? "zao-sort-ghost zao-sort-ghost-compact" : "zao-sort-ghost";
    ghost.setAttribute("data-zao-kind", entry.isGroup ? "folder" : "tab");
    if (entry.isGroup && Number.isFinite(entry.tabCount) && entry.tabCount > 0) {
      ghost.setAttribute("data-zao-tab-count", String(Math.round(entry.tabCount)));
    }
    const ghostStyles = {
      left: `${entry.rect.left}px`,
      top: `${entry.rect.top}px`,
      width: `${entry.rect.width}px`,
      height: `${entry.rect.height}px`,
      ...(entry.color ? { color: entry.color } : {}),
      ...(entry.font ? { font: entry.font } : {}),
      ...(entry.fontWeight ? { fontWeight: entry.fontWeight } : {}),
      ...(entry.borderRadius ? { borderRadius: entry.borderRadius } : {}),
    };
    if (entry.backgroundColor) {
      ghostStyles.background = `color-mix(in srgb, ${entry.backgroundColor} 92%, var(--toolbar-bgcolor, Canvas))`;
    } else if (entry.isGroup && entry.accent) {
      ghostStyles.background =
        `color-mix(in srgb, ${entry.accent} 22%, color-mix(in srgb, var(--toolbar-bgcolor, Canvas) 88%, transparent))`;
    }
    if (entry.borderColor) {
      ghostStyles.borderColor = entry.borderColor;
    } else if (entry.isGroup && entry.accent) {
      ghostStyles.borderColor = `color-mix(in srgb, ${entry.accent} 44%, transparent)`;
    }
    Object.assign(ghost.style, ghostStyles);
    if (entry.accent) ghost.style.setProperty("--zao-flight-accent", entry.accent);
    ghost.append(createGhostIcon(win.document, entry));
    if (!entry.compact) {
      const label = win.document.createElementNS(HTML, "span");
      label.className = "zao-ghost-label";
      label.textContent = entry.label || entry.node.getAttribute("label") || entry.node.label || "Tab";
      ghost.append(label);
      if (entry.isGroup) ghost.append(createFolderChevronSvg(win.document));
    }
    targetLayer.appendChild(ghost);
    return ghost;
  };

  const createArrivalGlow = (targetLayer, rect, accent, { phase = "", borderRadius = "" } = {}) => {
    const glow = win.document.createElementNS(HTML, "div");
    glow.className = "zao-arrival-glow";
    if (phase) glow.setAttribute("data-zao-phase", phase);
    Object.assign(glow.style, {
      left: `${rect.left}px`,
      top: `${rect.top}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
      ...(borderRadius ? { borderRadius } : {}),
    });
    if (accent) glow.style.setProperty("--zao-flight-accent", accent);
    targetLayer.appendChild(glow);
    return glow;
  };

  const createSpacePulseRing = (targetLayer, rect, accent) => {
    const ring = win.document.createElementNS(HTML, "div");
    ring.className = "zao-arrival-glow";
    ring.setAttribute("data-zao-space-pulse", "true");
    const size = Math.max(rect.width, rect.height) + 8;
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    Object.assign(ring.style, {
      left: `${Math.round(cx - size / 2)}px`,
      top: `${Math.round(cy - size / 2)}px`,
      width: `${Math.round(size)}px`,
      height: `${Math.round(size)}px`,
      borderRadius: "999px",
      background: "color-mix(in srgb, var(--zao-flight-accent, var(--zen-primary-color, AccentColor)) 18%, transparent)",
      boxShadow: [
        "0 0 0 2px color-mix(in srgb, var(--zao-flight-accent, var(--zen-primary-color, AccentColor)) 78%, transparent)",
        "0 0 18px 2px color-mix(in srgb, var(--zao-flight-accent, var(--zen-primary-color, AccentColor)) 42%, transparent)",
      ].join(", "),
    });
    if (accent) ring.style.setProperty("--zao-flight-accent", accent);
    targetLayer.appendChild(ring);
    return ring;
  };

  try {
    if (explicit && !signal?.aborted) {
      before.forEach(({ node }) => hide(node));
      // Build visible stand-ins into detached layer(s), then attach once to minimize reflows.
      for (const entry of before.filter(({ rect }) => rect).slice(0, MAX_GHOSTS)) {
        const isCross = Boolean(entry.targetSpaceId && entry.targetSpaceId !== entry.workspaceId);
        const hostLayer = isCross
          ? ensureUnclippedLayer(false)
          : ensureClippedLayer(viewport1, winWidth1, winHeight1, false);
        prepared.set(entry.node, createGhost(entry, hostLayer));
      }
      attachLayers();
    }

    const result = await mutate();
    if (win.closed || signal?.aborted || prefersReducedMotion(win)) return result;

    // Read phase 2: batch ALL post-mutation geometry & styles before ANY DOM writes.
    const styleCache2 = new Map();
    const winWidth2 = win.innerWidth;
    const winHeight2 = win.innerHeight;
    const viewport2 = scrollbox?.isConnected ? readBounds(scrollbox) : null;

    const changed = before.filter(({ node, parent, workspaceId, targetSpaceId }) => {
      if (!node.isConnected) return false;
      const nowSpace = currentNodeSpaceId(node);
      return (node.parentElement !== parent || nowSpace !== workspaceId) &&
        (!targetSpaceId || nowSpace === targetSpaceId);
    });

    const changedSet = new Set(changed.map(({ node }) => node));
    const changedGroups = new Set(
      changed
        .filter(({ node, isGroup }) => isGroup || node.matches?.(GROUP_SELECTOR))
        .map(({ node }) => node),
    );

    const layoutShifts = [];
    for (const { node, rect } of layout) {
      if (changedSet.has(node) || isDescendantOfAny(node, changedGroups)) continue;
      const after = visibleRect(win, node, true, viewport2, winWidth2, winHeight2, styleCache2);
      if (!after || Math.abs(after.top - rect.top) + Math.abs(after.left - rect.left) < 1) continue;
      layoutShifts.push({ node, dx: rect.left - after.left, dy: rect.top - after.top });
    }

    const newGroupHeaders = [];
    for (const group of activeSpaceEl?.querySelectorAll(GROUP_SELECTOR) || []) {
      if (isSidebarCopy(group) || existingGroups.has(group) || changedSet.has(group)) continue;
      const header = groupHeader(group);
      if (visibleRect(win, header, true, viewport2, winWidth2, winHeight2, styleCache2)) {
        newGroupHeaders.push(header);
      }
    }

    if (!changed.length && !layoutShifts.length && !newGroupHeaders.length) return result;

    const resolveSpaceAnchor = collectSpaceAnchors(win, winWidth2, winHeight2, styleCache2);
    const spaceNames = new Map((win.gZenWorkspaces?.getWorkspaces?.() || []).map((space) => [space.uuid, space.name]));

    const visibleChanged = [];
    const incomingToActive = [];
    const backgroundEntries = [];

    for (const entry of changed) {
      if (isDescendantOfAny(entry.node, changedGroups)) continue;
      if (entry.rect) {
        if (visibleChanged.length < MAX_GHOSTS) visibleChanged.push(entry);
        else backgroundEntries.push(entry);
        continue;
      }
      const targetId = entry.targetSpaceId || currentNodeSpaceId(entry.node);
      if (activeSpaceId && entry.workspaceId !== activeSpaceId && targetId === activeSpaceId && incomingToActive.length < MAX_ARRIVALS) {
        const afterRect = elementRect(win, entry.node, true, viewport2, winWidth2, winHeight2, styleCache2);
        if (afterRect) {
          const arrivalAppearance = captureEntryAppearance(win, entry.node, afterRect, styleCache2, entry);
          const isContents = entry.isGroup && getCachedStyle(win, entry.node, styleCache2)?.display === "contents";
          incomingToActive.push({
            entry: { ...entry, ...arrivalAppearance },
            rect: afterRect,
            targetNode: isContents ? groupHeader(entry.node) : entry.node,
          });
          continue;
        }
      }
      backgroundEntries.push(entry);
    }

    const plannedMoves = [];
    const headerGlowMeta = new Map();

    const clipTop = viewport2 ? viewport2.top : 0;
    const clipBottom = viewport2 ? viewport2.bottom : winHeight2;

    for (const entry of visibleChanged) {
      const targetId = entry.targetSpaceId || currentNodeSpaceId(entry.node);
      const crossSpace = targetId !== entry.workspaceId;

      if (crossSpace) {
        const targetSpaceName = entry.targetSpaceName || spaceNames.get(targetId) || "";
        const anchor = resolveSpaceAnchor(targetId, targetSpaceName);
        if (!anchor) {
          backgroundEntries.push(entry);
          continue;
        }
        plannedMoves.push({
          entry,
          crossSpace: true,
          targetId,
          targetAnchor: anchor,
          target: anchor.rect,
          landingNode: null,
          destHeader: null,
          offscreenExit: null,
        });
        continue;
      }

      const directRect = visibleRect(win, entry.node, true, viewport2, winWidth2, winHeight2, styleCache2);
      const target = directRect || elementRect(win, entry.node, true, viewport2, winWidth2, winHeight2, styleCache2);
      if (target) {
        const destGroup = entry.node.parentElement?.closest?.(GROUP_SELECTOR) || null;
        const destHeader = destGroup ? groupHeader(destGroup) : null;
        if (destHeader && destGroup && !headerGlowMeta.has(destHeader)) {
          const headerRect = visibleRect(win, destHeader, true, viewport2, winWidth2, winHeight2, styleCache2);
          if (headerRect) {
            const accent = readGroupAccent(null, getCachedStyle(win, destGroup, styleCache2), null);
            headerGlowMeta.set(destHeader, { rect: headerRect, accent, arrivalDelay: Infinity });
          }
        }
        plannedMoves.push({
          entry,
          crossSpace: false,
          targetId,
          targetAnchor: null,
          target,
          landingNode: directRect ? entry.node : null,
          destHeader: destHeader && headerGlowMeta.has(destHeader) ? destHeader : null,
          offscreenExit: null,
        });
        continue;
      }

      // Smooth off-screen exit: visible tab moved into a scrolled-out destination in the same space.
      const rawTarget = unclippedElementRect(win, entry.node, styleCache2);
      if (rawTarget && (rawTarget.bottom <= clipTop || rawTarget.top >= clipBottom)) {
        const toTop = rawTarget.bottom <= clipTop;
        const exitTarget = {
          left: entry.rect.left,
          top: toTop ? clipTop - OFFSCREEN_EXIT_PX : clipBottom + OFFSCREEN_EXIT_PX,
          width: entry.rect.width,
          height: entry.rect.height,
        };
        plannedMoves.push({
          entry,
          crossSpace: false,
          targetId,
          targetAnchor: null,
          target: exitTarget,
          landingNode: null,
          destHeader: null,
          offscreenExit: toTop ? "top" : "bottom",
        });
        continue;
      }

      backgroundEntries.push(entry);
    }
    diagnostics.backgroundCount = backgroundEntries.length;

    let backgroundRoutes = [];
    let backgroundAnchor = null;
    if (diagnostics.backgroundCount > 0) {
      backgroundRoutes = [...new Set(backgroundEntries.map((entry) => {
        const toId = entry.targetSpaceId || currentNodeSpaceId(entry.node);
        if (!toId || toId === entry.workspaceId) return "";
        const fromName = entry.sourceSpaceName || spaceNames.get(entry.workspaceId) || "Space";
        const toName = entry.targetSpaceName || spaceNames.get(toId) || "Space";
        return `${fromName} → ${toName}`;
      }))].filter(Boolean);
      backgroundAnchor = visibleRect(win, activeSpaceEl?.indicator, false, null, winWidth2, winHeight2, styleCache2);
    }

    // Create presentation scope right after mutations settle so user scroll/click/abort
    // immediately cancels animations and cleans up all ghosts.
    scope = createPresentationScope(win, { container: scrollbox || activeSpaceEl || win.document, signal });
    if (scope.cancelled) {
      diagnostics.cancelled = true;
      return result;
    }

    // Write phase: clean up ANY prepared ghost or hidden node that will NOT fly
    // (including changed nodes that fell back to backgroundCount or exceeded MAX_GHOSTS).
    const plannedNodes = new Set(plannedMoves.map((move) => move.entry.node));
    const arrivalNodes = new Set(incomingToActive.map((item) => item.entry.node));
    for (const [node, ghost] of prepared) {
      if (!plannedNodes.has(node)) {
        ghost.remove();
        prepared.delete(node);
      }
    }
    for (const node of [...hidden]) {
      if (!plannedNodes.has(node) && !arrivalNodes.has(node)) unhide(node);
    }

    const tasks = [];
    const crossSpaceMoves = plannedMoves.filter((move) => move.crossSpace);
    const localMoves = plannedMoves.filter((move) => !move.crossSpace);
    const hasCrossSpace = crossSpaceMoves.length > 0;

    // Cross-space timing plan: unhurried and genuinely observable by default,
    // gracefully scaled when a caller passes an explicitly tight budget.
    const crossBudgetScale = budget >= 1100 ? 1 : Math.max(0.28, budget / 1100);
    const liftMs = hasCrossSpace
      ? Math.max(60, Math.round(CROSS_SPACE_LIFT_MS * crossBudgetScale))
      : 0;
    const pulseMs = hasCrossSpace
      ? Math.max(100, Math.round(SPACE_PULSE_MS * crossBudgetScale))
      : 0;
    const crossFlightMin = Math.max(140, Math.round(CROSS_SPACE_FLIGHT_MIN_MS * crossBudgetScale));
    const crossFlightMax = Math.max(200, Math.round(CROSS_SPACE_FLIGHT_MAX_MS * crossBudgetScale));
    const crossReserveTail = liftMs + Math.round((crossFlightMin + crossFlightMax) * 0.52) + Math.round(pulseMs * 0.85);
    const crossStaggerWindow = Math.min(1800, Math.max(0, budget - crossReserveTail));
    const crossStagger = computeStaggerStep(crossSpaceMoves.length, {
      ideal: Math.max(24, Math.round(CROSS_SPACE_STAGGER_MS * crossBudgetScale)),
      maxWindow: crossStaggerWindow,
    });

    if (hasCrossSpace) {
      diagnostics.departureLiftMs = liftMs;
      diagnostics.crossSpaceStaggerMs = Math.round(crossStagger);
    }

    // Source gap settle (FLIP): during cross-space departures, hold surviving siblings
    // calmly in place during the departure lift so ghosts lift clear before gaps glide shut.
    const gapDelay = hasCrossSpace
      ? Math.min(Math.round(liftMs * 0.85), Math.max(0, budget - 260))
      : 0;

    for (const shift of layoutShifts) {
      diagnostics.layoutShiftCount++;
      const dist = Math.hypot(shift.dx, shift.dy);
      const rawShiftDuration = hasCrossSpace
        ? computeFlightDuration(dist, { min: 340, max: 480, base: 290, scale: 9 })
        : computeFlightDuration(dist, { min: 300, max: 440, base: 250, scale: 9 });
      const shiftDuration = Math.min(rawShiftDuration, Math.max(120, budget - gapDelay));
      tasks.push(animateSortElement(win, shift.node, {
        transform: [`translate3d(${shift.dx}px, ${shift.dy}px, 0)`, "translate3d(0, 0, 0)"],
      }, { duration: shiftDuration, delay: gapDelay, easing: SETTLE_EASE, fill: "both" }, scope.interrupted, signal));
    }

    for (const header of newGroupHeaders) {
      tasks.push(animateSortElement(win, header, {
        opacity: [0, 1],
        transform: ["translate3d(0, -8px, 0) scale(0.96)", "translate3d(0, 0, 0) scale(1)"],
      }, { duration: Math.min(320, budget), easing: SETTLE_EASE, fill: "both" }, scope.interrupted, signal));
    }

    // Same-space timing plan: deliberate, silky cascade with lockstep crossfade.
    const localBaseDelay = (layoutShifts.length > 0 || newGroupHeaders.length > 0) ? 45 : 0;
    const localMaxStaggerWindow = Math.min(560, Math.max(0, budget - localBaseDelay - 360));
    const localStagger = computeStaggerStep(localMoves.length, {
      ideal: 48,
      maxWindow: localMaxStaggerWindow,
    });

    // Build any newly needed ghosts on detached layer(s) before attaching once.
    const preparedGhosts = [];
    for (const move of plannedMoves) {
      const { entry, crossSpace } = move;
      const hostLayer = crossSpace
        ? ensureUnclippedLayer(false)
        : ensureClippedLayer(viewport2, winWidth2, winHeight2, false);

      let ghost = prepared.get(entry.node);
      if (ghost) {
        if (ghost.parentElement !== hostLayer) hostLayer.appendChild(ghost);
      } else {
        ghost = createGhost(entry, hostLayer);
      }
      // Cross-space flights target the workspace icon's CENTER, so scale around center
      // rather than left-center (which would pull the shrinking ghost off-target).
      ghost.style.transformOrigin = crossSpace ? "center center" : "";
      preparedGhosts.push({ move, ghost });
    }
    attachLayers();

    const spaceArrivalMap = new Map();
    let crossIndex = 0;
    let localIndex = 0;

    for (const { move, ghost } of preparedGhosts) {
      const { entry, crossSpace, targetId, targetAnchor, target, landingNode, destHeader, offscreenExit } = move;

      if (crossSpace) {
        const dx = target.left + target.width / 2 - entry.rect.left - entry.rect.width / 2;
        const dy = target.top + target.height / 2 - entry.rect.top - entry.rect.height / 2;
        const dist = Math.hypot(dx, dy);
        const delay = Math.round(crossIndex * crossStagger);
        crossIndex++;

        const rawFlightMs = computeCrossSpaceDuration(dist, { min: crossFlightMin, max: crossFlightMax });
        const maxGhostTotal = Math.max(liftMs + 100, budget - delay - Math.round(pulseMs * 0.45));
        const flightMs = Math.max(100, Math.min(rawFlightMs, maxGhostTotal - liftMs));
        const totalDuration = liftMs + flightMs;
        const liftRatio = liftMs / totalDuration;
        const bowDirection = entry.rect.left < winWidth2 * 0.5 ? 1 : -1;

        hide(entry.node);
        diagnostics.flyCount++;
        diagnostics.crossSpaceCount++;
        if (flightMs > diagnostics.crossSpaceFlightMs) diagnostics.crossSpaceFlightMs = flightMs;

        // Phase 1: composited departure glow halo behind the ghost at the origin slot.
        const hostLayer = ensureUnclippedLayer();
        const departureHalo = createArrivalGlow(hostLayer, entry.rect, entry.accent, {
          phase: "departure",
          borderRadius: entry.borderRadius || "8px",
        });
        if (ghost.parentElement === hostLayer && typeof hostLayer.insertBefore === "function") {
          hostLayer.insertBefore(departureHalo, ghost);
        }
        tasks.push(
          animateSortElement(win, departureHalo, [
            { opacity: 0, transform: "scale(0.98)", offset: 0, easing: EASE_OUT_EXPO },
            { opacity: 0.92, transform: "scale(1.04)", offset: 0.55, easing: SETTLE_EASE },
            { opacity: 0, transform: "scale(1.06)", offset: 1 },
          ], { duration: Math.min(liftMs + 40, totalDuration), delay, fill: "both" }, scope.interrupted, signal)
            .finally(() => departureHalo.remove()),
        );

        // Phase 1 + Phase 2: unified luminous lift -> curved Bezier glide -> target Space dock.
        const keyframes = buildCrossSpaceFlightKeyframes({
          dx,
          dy,
          liftRatio,
          bowDirection,
        });
        tasks.push(
          animateSortElement(
            win,
            ghost,
            keyframes,
            { duration: totalDuration, delay, fill: "both" },
            scope.interrupted,
            signal,
          ).finally(() => {
            ghost.remove();
            unhide(entry.node);
          }),
        );

        // Record arrival beat for Phase 3 Target Space icon spring pulse + accent ring.
        const arrivalAt = Math.min(
          Math.max(0, budget - Math.min(pulseMs, 120)),
          Math.round(delay + totalDuration * 0.88),
        );
        const spaceKey = targetAnchor?.element || targetId;
        let arrivalGroup = spaceArrivalMap.get(spaceKey);
        if (!arrivalGroup) {
          arrivalGroup = { targetId, anchor: targetAnchor, arrivals: [] };
          spaceArrivalMap.set(spaceKey, arrivalGroup);
        }
        arrivalGroup.arrivals.push({ at: arrivalAt, accent: entry.accent || "" });
        continue;
      }

      // Same-space moves (local reorder / folder grouping / offscreen exit).
      const dx = target.left - entry.rect.left;
      const dy = target.top - entry.rect.top;
      const dist = Math.hypot(dx, dy);
      const delay = Math.round(localBaseDelay + localIndex * localStagger);
      localIndex++;
      const rawDuration = computeFlightDuration(
        dist,
        offscreenExit
          ? { min: 300, max: 440, base: 240, scale: 9 }
          : { min: 340, max: 520, base: 280, scale: 10 },
      );
      const remainingBudget = Math.max(120, budget - delay);
      const duration = Math.min(rawDuration, remainingBudget);

      if (offscreenExit) {
        unhide(entry.node);
        diagnostics.offscreenExitCount++;
        diagnostics.flyCount++;
        tasks.push(
          animateSortElement(win, ghost, [
            { transform: "translate3d(0, 0, 0) scale(1)", opacity: 1, offset: 0 },
            { opacity: 0.88, offset: 0.68 },
            { transform: `translate3d(${dx}px, ${dy}px, 0) scale(0.94)`, opacity: 0, offset: 1 },
          ], { duration, delay, easing: SETTLE_EASE, fill: "both" }, scope.interrupted, signal)
            .finally(() => ghost.remove()),
        );
        continue;
      }

      // Same-space elevated flight with subtle lift arc and lockstep landing crossfade.
      diagnostics.flyCount++;
      const scaleX = entry.rect.width > 0 ? Math.max(0.78, Math.min(1.18, target.width / entry.rect.width)) : 1;
      const scaleY = entry.rect.height > 0 ? Math.max(0.82, Math.min(1.15, target.height / entry.rect.height)) : 1;
      const midScaleX = Math.round(((1 + scaleX) * 0.5) * 1000) / 1000;
      const midScaleY = Math.round(((1 + scaleY) * 0.5) * 1000) / 1000;
      const arcNudge = dist > 40 ? Math.min(18, Math.max(6, dist * 0.05)) * (entry.rect.left < winWidth2 * 0.5 ? 1 : -1) : 0;

      if (landingNode) {
        // Start landing WAAPI with fill:"both" (opacity 0 from 0%..76%, crossfading to 1 at 100%)
        // and remove data-zao-in-flight immediately so the node is visible during the 76%-100% blend.
        const landingTask = animateSortElement(win, landingNode, [
          { opacity: 0, transform: "scale(0.97)", offset: 0 },
          { opacity: 0, transform: "scale(0.97)", offset: 0.76, easing: SETTLE_EASE },
          { opacity: 1, transform: "scale(1)", offset: 1 },
        ], { duration, delay, easing: SETTLE_EASE, fill: "both" }, scope.interrupted, signal);
        unhide(landingNode);
        tasks.push(landingTask);
      } else {
        hide(entry.node);
      }

      tasks.push(
        animateSortElement(win, ghost, [
          { transform: "translate3d(0, 0, 0) scale(1)", opacity: 1, offset: 0, easing: SPRING_EASE },
          {
            transform: `translate3d(${Math.round(dx * 0.45 + arcNudge)}px, ${Math.round(dy * 0.45)}px, 0) scale(${Math.round(midScaleX * 1.02 * 1000) / 1000}, ${Math.round(midScaleY * 1.02 * 1000) / 1000})`,
            opacity: 1,
            offset: 0.38,
            easing: SETTLE_EASE,
          },
          {
            transform: `translate3d(${dx}px, ${dy}px, 0) scale(${scaleX}, ${scaleY})`,
            opacity: 0.94,
            offset: 0.76,
            easing: SETTLE_EASE,
          },
          {
            transform: `translate3d(${dx}px, ${dy}px, 0) scale(${scaleX}, ${scaleY})`,
            opacity: 0,
            offset: 1,
          },
        ], { duration, delay, fill: "both" }, scope.interrupted, signal)
          .finally(() => {
            ghost.remove();
            if (!landingNode) unhide(entry.node);
          }),
      );

      if (destHeader) {
        const meta = headerGlowMeta.get(destHeader);
        if (meta) {
          const arrivalAt = Math.max(0, Math.round(delay + duration * 0.76));
          if (arrivalAt < meta.arrivalDelay) meta.arrivalDelay = arrivalAt;
        }
      }
    }

    // Phase 3a: Target Space icon spring arrival pulse + luminous expanding accent rings.
    if (spaceArrivalMap.size > 0) {
      const hostLayer = ensureUnclippedLayer();
      for (const { anchor, arrivals } of spaceArrivalMap.values()) {
        if (!anchor || !arrivals.length) continue;
        arrivals.sort((a, b) => a.at - b.at);

        if (anchor.element?.isConnected) {
          const firstAt = arrivals[0].at;
          const lastAt = arrivals[arrivals.length - 1].at;
          const spanEnd = Math.min(budget, Math.max(firstAt + pulseMs, lastAt + pulseMs));
          const pulseSpan = Math.max(120, spanEnd - firstAt);
          const sampledBeats = sampleEvenly(arrivals, MAX_SPACE_PULSE_BEATS);
          const beatOffsets = sampledBeats.map((beat) => (beat.at - firstAt) / pulseSpan);
          const pulseFrames = buildSpaceArrivalPulseKeyframes(beatOffsets, {
            baseOpacity: anchor.baseOpacity,
          });
          diagnostics.spacePulseCount++;
          tasks.push(
            animateSortElement(
              win,
              anchor.element,
              pulseFrames,
              { duration: pulseSpan, delay: firstAt, fill: "both" },
              scope.interrupted,
              signal,
            ),
          );
        }

        const ringArrivals = sampleEvenly(arrivals, MAX_SPACE_RINGS);
        for (const beat of ringArrivals) {
          const ringDuration = Math.min(pulseMs + 40, Math.max(120, budget - beat.at));
          const ring = createSpacePulseRing(hostLayer, anchor.rect, beat.accent);
          tasks.push(
            animateSortElement(win, ring, [
              { transform: "scale(0.62)", opacity: 0, offset: 0, easing: EASE_OUT_EXPO },
              { transform: "scale(1.18)", opacity: 0.95, offset: 0.34, easing: SETTLE_EASE },
              { transform: "scale(1.58)", opacity: 0, offset: 1 },
            ], { duration: ringDuration, delay: beat.at, fill: "both" }, scope.interrupted, signal)
              .finally(() => ring.remove()),
          );
        }
      }
    }

    // Phase 3b: Smoothly fade-in and settle items arriving into the active Space from other Spaces.
    if (incomingToActive.length > 0) {
      const arrivalLead = hasCrossSpace ? Math.min(140, Math.round(liftMs * 0.7)) : 0;
      const arrivalStagger = computeStaggerStep(incomingToActive.length, {
        ideal: 75,
        maxWindow: Math.min(600, Math.max(0, budget - arrivalLead - 360)),
      });
      const glowLayer = ensureClippedLayer(viewport2, winWidth2, winHeight2);
      for (const [idx, item] of incomingToActive.entries()) {
        const delay = Math.round(arrivalLead + idx * arrivalStagger);
        const duration = Math.min(440, Math.max(160, budget - delay));
        diagnostics.arrivalCount++;
        const settleTask = animateSortElement(win, item.targetNode, [
          { opacity: 0, transform: "translate3d(0, 14px, 0) scale(0.95)", offset: 0, easing: SPRING_EASE },
          { opacity: 0.94, transform: "translate3d(0, -1px, 0) scale(1.01)", offset: 0.72, easing: SETTLE_EASE },
          { opacity: 1, transform: "translate3d(0, 0, 0) scale(1)", offset: 1 },
        ], { duration, delay, fill: "both" }, scope.interrupted, signal);
        unhide(item.entry.node);
        tasks.push(settleTask);

        const arrivalGlow = createArrivalGlow(glowLayer, item.rect, item.entry.accent, {
          phase: "arrival",
          borderRadius: item.entry.borderRadius || "8px",
        });
        tasks.push(
          animateSortElement(win, arrivalGlow, [
            { opacity: 0, transform: "scale(0.97)", offset: 0, easing: EASE_OUT_EXPO },
            { opacity: 0.88, transform: "scale(1.01)", offset: 0.38, easing: SETTLE_EASE },
            { opacity: 0, transform: "scale(1.02)", offset: 1 },
          ], { duration: Math.min(340, duration), delay: Math.round(delay + duration * 0.25), fill: "both" }, scope.interrupted, signal)
            .finally(() => arrivalGlow.remove()),
        );
      }
    }

    // Subtle composited arrival glow on same-Space destination folder headers.
    for (const meta of headerGlowMeta.values()) {
      if (!Number.isFinite(meta.arrivalDelay)) continue;
      const glowDelay = Math.min(meta.arrivalDelay, Math.max(0, budget - 160));
      const glowDuration = Math.min(320, Math.max(140, budget - glowDelay));
      const hostLayer = ensureClippedLayer(viewport2, winWidth2, winHeight2);
      const glow = createArrivalGlow(hostLayer, meta.rect, meta.accent);
      tasks.push(
        animateSortElement(win, glow, {
          opacity: [0, 0.95, 0],
          transform: ["scale(0.985)", "scale(1)", "scale(1.008)"],
          offset: [0, 0.35, 1],
        }, { duration: glowDuration, delay: glowDelay, easing: SETTLE_EASE, fill: "both" }, scope.interrupted, signal)
          .finally(() => glow.remove()),
      );
    }

    // Route background-move summary cleanly via callback or toast (>=2200ms visible).
    if (diagnostics.backgroundCount > 0) {
      const summaryMessage = formatBackgroundSummary(win, diagnostics.backgroundCount, backgroundRoutes);
      if (typeof onBackgroundSummary === "function") {
        try {
          onBackgroundSummary({
            count: diagnostics.backgroundCount,
            routes: backgroundRoutes,
            message: summaryMessage,
          });
        } catch {}
      } else {
        let toasted = false;
        try {
          showToast(summaryMessage, { type: "info", duration: 2600, targetWindow: win });
          toasted = true;
        } catch {}
        if (!toasted) {
          const hostLayer = ensureUnclippedLayer();
          const label = win.document.createElementNS(HTML, "div");
          label.className = "zao-sort-background";
          label.textContent = summaryMessage;
          Object.assign(label.style, {
            left: `${backgroundAnchor?.left || 16}px`,
            top: `${backgroundAnchor?.top || 70}px`,
            maxWidth: `${Math.max(140, backgroundAnchor?.width || 240)}px`,
          });
          hostLayer.appendChild(label);
          tasks.push(
            animateSortElement(win, label, {
              transform: ["translate3d(0, 6px, 0)", "translate3d(0, 0, 0)", "translate3d(0, 0, 0)", "translate3d(0, -6px, 0)"],
              opacity: [0, 1, 1, 0],
              offset: [0, 0.08, 0.86, 1],
            }, { duration: 2400, easing: SETTLE_EASE, fill: "both" }, scope.interrupted, signal)
              .finally(() => label.remove()),
          );
        }
      }
    }

    await Promise.allSettled(tasks);
    diagnostics.cancelled = Boolean(scope?.cancelled);
    return result;
  } finally {
    scope?.dispose();
    for (const node of hidden) node.removeAttribute("data-zao-in-flight");
    hidden.clear();
    clippedLayer?.remove();
    unclippedLayer?.remove();
    diagnostics.finished = true;
    diagnostics.finishedAt = Date.now();
  }
};
