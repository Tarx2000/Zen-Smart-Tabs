// Header edge targeting follows Advanced Tab Groups (MIT, 12th-devs).
// See THIRD_PARTY_NOTICES.md. Native Zen owns all final moves; this module adds
// header-edge targeting, pixel-faithful in-place real-element folder dragging
// (preserving the exact resting Zia/Zen card with zero old-slot ghost & zero OS
// double-vision), auto-collapse/re-expand for expanded folders, smooth inline
// !important sibling shifts with midpoint hysteresis, a smooth Zen-style drop
// fade-in & landing settle WAAPI, and a multi-layer shield making folder-into-
// folder nesting impossible while keeping normal tab-into-folder drops & 650ms
// auto-expand intact.
import { groupHeader, isSidebarCopy } from "./sidebar-elements.mjs";
import { prefersReducedMotion } from "./sort-motion.mjs";
import { relocateFolderOutside } from "./folder-sync.mjs";

const HTML_NS = "http://www.w3.org/1999/xhtml";
const STYLE_ID = "zao-group-drag-styles";
const ATTR_DRAGGING_FOLDER = "data-zao-dragging-folder";
const ATTR_DRAG_SHIFT = "data-zao-drag-shift";
const ATTR_EDGE_REORDER = "data-zao-edge-reorder";
export const ATTR_DRAG_COLLAPSE = "data-zao-drag-collapse";
export const AUTO_EXPAND_DELAY_MS = 650;
export const SIBLING_SHIFT_TRANSITION = "transform 100ms ease-out";
export const DEFAULT_MIDPOINT_HYSTERESIS_PX = 5;
export const LANDING_SETTLE_DURATION_MS = 180;
export const LANDING_SETTLE_EASING = "cubic-bezier(0.2, 0.8, 0.2, 1)";
export const ZIA_LANDING_ANIM_ID = "zia-land";
const DRAG_LIFT_SCALE = 1;
const DRAG_LIFT_FILTER = "drop-shadow(0 8px 18px rgba(0, 0, 0, 0.26)) drop-shadow(0 2px 5px rgba(0, 0, 0, 0.14))";
const DRAG_OPACITY_TRANSITION = "opacity 110ms ease";
const LANDING_SETTLE_START_OPACITY = 0.72;
const TAB_DRAG_TYPES = ["application/x-moz-tabbrowser-tab", "application/x-moz-tab", "text/tab"];
const SIBLING_TAGS = new Set(["tab", "tab-group", "zen-folder", "tab-split-view-wrapper"]);

const DRAG_STYLES_CSS = `
[${ATTR_DRAG_SHIFT}="true"] {
  transition: transform 100ms ease-out !important;
}
[${ATTR_DRAGGING_FOLDER}="true"],
[${ATTR_DRAGGING_FOLDER}="true"] > .tab-group-label-container {
  pointer-events: none !important;
}
[${ATTR_DRAGGING_FOLDER}="true"] > .tab-group-container,
[${ATTR_DRAGGING_FOLDER}="true"] > .tab-group-overflow-count-container {
  display: none !important;
}
/* zen-workspace is natively position:absolute with width: calc(100% + padding * 2).
   NEVER override its position to relative (doing so widens every tab past the right edge
   and causes horizontal overflow). Keep only z-index on zen-workspace. */
:root:has([${ATTR_DRAGGING_FOLDER}="true"]) zen-workspace:has([${ATTR_DRAGGING_FOLDER}="true"]) {
  z-index: 50 !important;
}
:root:has([${ATTR_DRAGGING_FOLDER}="true"]) :is(.zen-workspace-pinned-tabs-section, .zen-workspace-normal-tabs-section):has([${ATTR_DRAGGING_FOLDER}="true"]) {
  position: relative;
  z-index: 50 !important;
}
#tabbrowser-tabs tab-group:not([split-view-group])[zia-shift] {
  position: relative !important;
  transform: translateY(var(--zia-drag-y)) !important;
  transition: transform 100ms ease-out !important;
  z-index: 1 !important;
}
#tabbrowser-tabs tab-group:not([split-view-group])[zia-landing] {
  transition: none !important;
  visibility: visible !important;
}
@media (prefers-reduced-motion: reduce) {
  [${ATTR_DRAG_SHIFT}="true"],
  [${ATTR_DRAGGING_FOLDER}="true"],
  #tabbrowser-tabs tab-group:not([split-view-group])[zia-shift] {
    transition: none !important;
  }
}
`;

const tagOf = (el) => (el?.localName || el?.tagName || "").toLowerCase();

const setStyleProp = (el, prop, value, priority = "") => {
  if (!el?.style) return;
  if (typeof el.style.setProperty === "function") {
    el.style.setProperty(prop, value, priority);
  } else {
    el.style[prop] = value;
  }
};

const removeStyleProp = (el, prop) => {
  if (!el?.style) return;
  if (typeof el.style.removeProperty === "function") {
    el.style.removeProperty(prop);
  } else {
    delete el.style[prop];
  }
};

const getStyleProp = (el, prop) => {
  if (!el?.style) return "";
  if (typeof el.style.getPropertyValue === "function") {
    return el.style.getPropertyValue(prop) || "";
  }
  return el.style[prop] || "";
};

const getStylePriority = (el, prop) => {
  if (!el?.style || typeof el.style.getPropertyPriority !== "function") return "";
  return el.style.getPropertyPriority(prop) || "";
};

const createHtmlEl = (doc, tag) =>
  typeof doc.createElementNS === "function" ? doc.createElementNS(HTML_NS, tag) : doc.createElement(tag);

const isFolderElement = (el) => {
  if (!el || isSidebarCopy(el)) return false;
  const tag = tagOf(el);
  if (tag !== "tab-group" && tag !== "zen-folder") return false;
  if (el.hasAttribute?.("split-view-group")) return false;
  return true;
};

const isFolderPinned = (el) =>
  Boolean(el?.isZenFolder || tagOf(el) === "zen-folder" || el?.pinned || el?.labelElement?.pinned);

/**
 * Walk DOM ancestors (and logical `.group` links) to locate the top-level
 * non-split-view folder (`tab-group` or `zen-folder`) owning `node`, or null.
 */
export const findOutermostFolder = (node) => {
  let cur = node;
  let outer = null;
  const visited = new Set();
  while (cur && !visited.has(cur)) {
    visited.add(cur);
    if (isFolderElement(cur)) {
      outer = cur;
    }
    const next = cur.parentElement || (cur.group && cur.group !== cur ? cur.group : null);
    cur = next;
  }
  return outer;
};

/**
 * Pure helper: compute per-sibling vertical translate offsets (in px) for a live folder drag.
 *
 * @param {object} params
 * @param {number} params.count        Total visible sibling items in the target container.
 * @param {number} params.originIndex  Index of the dragged folder in container, or -1 if foreign.
 * @param {number} params.targetIndex  Live drop index (0..count-1 if same container, 0..count if foreign).
 * @param {number} params.shiftHeight  Vertical shift distance in px (> 0).
 * @returns {number[]} Array of length `count` with Y offsets in px.
 */
export const computeSiblingShifts = ({ count, originIndex, targetIndex, shiftHeight }) => {
  const offsets = new Array(Math.max(0, count)).fill(0);
  if (count <= 0 || !Number.isFinite(shiftHeight) || shiftHeight <= 0) return offsets;
  if (targetIndex == null || targetIndex < 0) return offsets;

  if (originIndex >= 0 && originIndex < count) {
    const clampedTarget = Math.max(0, Math.min(count - 1, targetIndex));
    if (clampedTarget > originIndex) {
      for (let i = originIndex + 1; i <= clampedTarget; i++) {
        offsets[i] = -shiftHeight;
      }
    } else if (clampedTarget < originIndex) {
      for (let i = clampedTarget; i < originIndex; i++) {
        offsets[i] = shiftHeight;
      }
    }
  } else {
    const clampedTarget = Math.max(0, Math.min(count, targetIndex));
    for (let i = clampedTarget; i < count; i++) {
      offsets[i] = shiftHeight;
    }
  }
  return offsets;
};

/**
 * Pure helper: resolve live drop index from baseline (untransformed) sibling rects,
 * with optional midpoint hysteresis around `prevTargetIndex` to prevent jitter/popping.
 *
 * @param {object} params
 * @param {Array<{el: object, midY: number, splitY?: number}>} params.items
 * @param {number} params.originIndex
 * @param {number} params.clientY
 * @param {{el: object, before: boolean}|null} [params.edgeTarget]
 * @param {boolean} [params.dropIntoTarget]
 * @param {number|null} [params.prevTargetIndex]
 * @param {number} [params.hysteresisPx=0]
 * @returns {number}
 */
export const resolveTargetIndex = ({
  items,
  originIndex,
  clientY,
  edgeTarget = null,
  dropIntoTarget = false,
  prevTargetIndex = null,
  hysteresisPx = 0,
}) => {
  if (!Array.isArray(items) || items.length === 0) return -1;
  if (dropIntoTarget) return originIndex;

  if (edgeTarget?.el) {
    const k = items.findIndex((item) => item.el === edgeTarget.el);
    if (k !== -1) {
      if (originIndex >= 0) {
        if (k === originIndex) return originIndex;
        if (edgeTarget.before) return k > originIndex ? k - 1 : k;
        return k > originIndex ? k : k + 1;
      }
      return edgeTarget.before ? k : k + 1;
    }
  }

  if (!Number.isFinite(clientY)) return originIndex;

  const sameContainer = originIndex >= 0;
  const maxSlot = sameContainer ? items.length - 1 : items.length;
  const h = Number.isFinite(hysteresisPx) && hysteresisPx > 0 ? hysteresisPx : 0;
  const hasPrev =
    h > 0 &&
    Number.isInteger(prevTargetIndex) &&
    prevTargetIndex >= 0 &&
    prevTargetIndex <= maxSlot;

  let dest = 0;
  let siblingIdx = 0;
  for (let i = 0; i < items.length; i++) {
    if (sameContainer && i === originIndex) continue;
    const splitY = Number.isFinite(items[i].splitY) ? items[i].splitY : items[i].midY;
    const threshold = hasPrev
      ? (siblingIdx < prevTargetIndex ? splitY - h : splitY + h)
      : splitY;
    if (clientY >= threshold) dest++;
    siblingIdx++;
  }
  return Math.max(0, Math.min(maxSlot, dest));
};

/**
 * Pure helper: map the authoritative live visual gap `(items, originIndex, targetIndex)`
 * directly to a WYSIWYG Zen drop placement (`dropElement`, `dropBefore`, `animDropElementIndex`,
 * and `anchorItem`) so drops land in the exact open slot shown to the user even when
 * Zen's native `_animateTabMove` miscalculates shifted sibling coordinates.
 *
 * @param {object} params
 * @param {Array<{el: object, top?: number, bottom?: number, left?: number, width?: number}>} params.items
 * @param {number} params.originIndex
 * @param {number} params.targetIndex
 * @returns {{dropElement: object|null, dropBefore: boolean|undefined, animDropElementIndex: number|undefined, anchorItem: object|null}}
 */
export const resolveDropPlacementFromSlot = ({ items, originIndex, targetIndex } = {}) => {
  if (!Array.isArray(items) || items.length === 0 || !Number.isInteger(targetIndex) || targetIndex < 0) {
    return { dropElement: null, dropBefore: undefined, animDropElementIndex: undefined, anchorItem: null };
  }

  const hasOrigin = Number.isInteger(originIndex) && originIndex >= 0 && originIndex < items.length;
  if (hasOrigin && targetIndex === originIndex) {
    return { dropElement: null, dropBefore: undefined, animDropElementIndex: undefined, anchorItem: null };
  }

  const siblings = hasOrigin ? items.filter((_, i) => i !== originIndex) : items;
  if (siblings.length === 0) {
    return { dropElement: null, dropBefore: undefined, animDropElementIndex: undefined, anchorItem: null };
  }

  let anchorItem;
  let dropBefore;
  if (targetIndex < siblings.length) {
    anchorItem = siblings[targetIndex];
    dropBefore = true;
  } else {
    anchorItem = siblings[siblings.length - 1];
    dropBefore = false;
  }

  const dropElement = anchorItem?.el || null;
  const baseIdx = dropElement?.labelElement?.elementIndex ?? dropElement?.elementIndex;
  const animDropElementIndex = Number.isInteger(baseIdx)
    ? baseIdx + (dropBefore ? 0 : 1)
    : undefined;

  return { dropElement, dropBefore, animDropElementIndex, anchorItem };
};

/**
 * Pure helper: compute smooth vertical edge auto-scroll velocity (px/frame).
 *
 * @param {object} params
 * @param {number} params.clientY
 * @param {number} params.containerTop
 * @param {number} params.containerBottom
 * @param {number} [params.edgeZone=40]
 * @param {number} [params.maxSpeed=14]
 * @returns {number} Negative to scroll up, positive to scroll down, 0 inside center.
 */
export const computeEdgeScrollVelocity = ({
  clientY,
  containerTop,
  containerBottom,
  edgeZone = 40,
  maxSpeed = 14,
} = {}) => {
  if (!Number.isFinite(clientY) || !Number.isFinite(containerTop) || !Number.isFinite(containerBottom)) {
    return 0;
  }
  const height = containerBottom - containerTop;
  if (height <= 0 || edgeZone <= 0 || maxSpeed <= 0) return 0;
  const zone = Math.min(edgeZone, height / 3);
  if (zone <= 0) return 0;

  if (clientY < containerTop + zone && clientY >= containerTop - 24) {
    const ratio = Math.min(1, (containerTop + zone - clientY) / zone);
    return -Math.max(1, Math.round(maxSpeed * ratio));
  }
  if (clientY > containerBottom - zone && clientY <= containerBottom + 24) {
    const ratio = Math.min(1, (clientY - (containerBottom - zone)) / zone);
    return Math.max(1, Math.round(maxSpeed * ratio));
  }
  return 0;
};

/**
 * Pure helper: compute the real vertical row pitch (card height + vertical gap/margin)
 * from adjacent compact items in a snapshot so shifted siblings land pixel-exact
 * without overlapping or snapping on drop (matching Zia's row-pitch measurement).
 *
 * @param {Array<{top: number, height: number}>} items
 * @param {number} originIndex
 * @param {number} fallbackHeight
 * @returns {number}
 */
export const computeRowPitch = (items, originIndex, fallbackHeight) => {
  const base = Number.isFinite(fallbackHeight) && fallbackHeight >= 24 ? Math.round(fallbackHeight) : 36;
  if (!Array.isArray(items) || items.length < 2) return base;
  const fits = (gap) => Number.isFinite(gap) && gap >= base && gap <= base * 1.65;

  let best = Infinity;
  if (Number.isInteger(originIndex) && originIndex >= 0 && originIndex < items.length) {
    const mine = items[originIndex];
    if (originIndex + 1 < items.length) {
      const gap = items[originIndex + 1].top - mine.top;
      if (fits(gap) && gap < best) best = gap;
    }
    if (originIndex - 1 >= 0) {
      const prev = items[originIndex - 1];
      const gap = mine.top - prev.top;
      if (fits(gap) && gap < best) best = gap;
    }
  }
  if (best === Infinity) {
    for (let i = 1; i < items.length; i++) {
      const gap = items[i].top - items[i - 1].top;
      if (fits(gap) && gap < best) best = gap;
    }
  }
  return best < Infinity ? Math.round(best) : base;
};

export const setupGroupDrag = (win = globalThis.window) => {
  if (win._zaoGroupDrag) return;
  const doc = win.document;
  const headers = new Map();
  const headerRects = new Map();
  let cachedThreshold = null;
  let edgeHeader = null;
  let edgeHeaderHadDropTarget = false;
  let styleEl = null;
  let blankDragImageEl = null;

  // Live real-element folder drag, sibling-shift, landing settle, edge auto-scroll,
  // and tab-only auto-expand hover state.
  let activeDrag = null;
  let lastHandledDragEvent = null;
  let autoExpandTimer = null;
  let autoExpandGroup = null;
  let suppressNativeDropTransition = false;
  const activeLandingAnims = new Map();

  const setTimer = (cb, ms) => (typeof win.setTimeout === "function" ? win.setTimeout(cb, ms) : setTimeout(cb, ms));
  const clearTimer = (id) => (typeof win.clearTimeout === "function" ? win.clearTimeout(id) : clearTimeout(id));
  const reqRaf = (cb) =>
    typeof win.requestAnimationFrame === "function"
      ? win.requestAnimationFrame(cb)
      : setTimer(() => cb(Date.now()), 16);
  const cancelRaf = (id) =>
    typeof win.cancelAnimationFrame === "function" ? win.cancelAnimationFrame(id) : clearTimer(id);

  const ensureStyles = () => {
    if (styleEl?.isConnected) return;
    const existing = doc.getElementById?.(STYLE_ID);
    if (existing) {
      styleEl = existing;
      return;
    }
    const host = doc.head || doc.documentElement || doc.body;
    if (!host?.appendChild) return;
    const el = createHtmlEl(doc, "style");
    el.id = STYLE_ID;
    el.textContent = DRAG_STYLES_CSS;
    host.appendChild(el);
    styleEl = el;
  };

  /**
   * Reusable 1x1 transparent canvas so we suppress the broken/duplicate OS
   * drag image while our crisp active-glow floating preview tracks the cursor 1:1.
   */
  const getBlankDragImage = () => {
    if (blankDragImageEl) return blankDragImageEl;
    const canvas = createHtmlEl(doc, "canvas");
    if (canvas) {
      canvas.width = 1;
      canvas.height = 1;
      setStyleProp(canvas, "width", "1px");
      setStyleProp(canvas, "height", "1px");
      setStyleProp(canvas, "opacity", "0");
      setStyleProp(canvas, "pointer-events", "none");
      blankDragImageEl = canvas;
    }
    return blankDragImageEl;
  };

  const suppressNativeOsDragImage = (serviceInstance, event) => {
    const dt = event?.dataTransfer;
    const blank = getBlankDragImage();
    if (!blank) return;
    if (typeof dt?.setDragImage === "function") {
      try {
        dt.setDragImage(blank, 0, 0);
      } catch {}
    }
    if (serviceInstance) {
      try {
        serviceInstance._tempDragImageParent?.remove?.();
        delete serviceInstance._tempDragImageParent;
      } catch {}
      if (Array.isArray(serviceInstance.originalDragImageArgs)) {
        serviceInstance.originalDragImageArgs = [blank, 0, 0];
      }
      serviceInstance._dropLandingArmed = false;
      try {
        serviceInstance.ZenDragAndDropService?.armDropLanding?.(false);
      } catch {}
    }
  };

  const managed = (group) =>
    group?.localName === "tab-group" &&
    !group.hasAttribute("split-view-group") &&
    !group.isZenFolder &&
    !isSidebarCopy(group) &&
    Boolean(group.closest("zen-workspace"));

  const isDraggableFolder = (group) => {
    if (!isFolderElement(group)) return false;
    return Boolean(group.closest?.("zen-workspace"));
  };

  const resolveDraggedFolder = (candidate) => {
    if (!candidate) return null;
    const candidateTag = tagOf(candidate);
    if (
      candidateTag === "input" ||
      candidateTag === "textarea" ||
      candidate.closest?.("input, textarea, [contenteditable]")
    ) {
      return null;
    }
    if (isDraggableFolder(candidate)) return candidate;
    const isLabelHit =
      candidate.classList?.contains?.("tab-group-label") ||
      candidate.classList?.contains?.("tab-group-label-container") ||
      Boolean(candidate.closest?.(".tab-group-label-container"));
    if (!isLabelHit) return null;
    const group = candidate.group || candidate.closest?.("tab-group, zen-folder") || null;
    return isDraggableFolder(group) ? group : null;
  };

  const getDraggedFromEvent = (event) => {
    try {
      const dt = event?.dataTransfer;
      if (!dt || typeof dt.mozGetDataAt !== "function") return null;
      const types = [...(dt.types || [])];
      const type = types.find(
        (value) => value === "application/x-moz-tabbrowser-tab" || value === "application/x-moz-tab",
      );
      if (!type) return null;
      return dt.mozGetDataAt(type, 0) || null;
    } catch {
      return null;
    }
  };

  const isDraggedFolderPayload = (dragged) => {
    if (activeDrag) return true;
    if (!dragged) return false;
    if (isFolderElement(dragged)) return true;
    if (
      dragged.classList?.contains?.("tab-group-label") ||
      dragged.classList?.contains?.("tab-group-label-container")
    ) {
      const group = dragged.group || dragged.closest?.("tab-group, zen-folder");
      return isFolderElement(group);
    }
    return false;
  };

  const getDraggedFolderNode = (dragged) => {
    if (activeDrag?.folder) return activeDrag.folder;
    if (!dragged) return null;
    if (isFolderElement(dragged)) return dragged;
    const group = dragged.group || dragged.closest?.("tab-group, zen-folder");
    return isFolderElement(group) ? group : null;
  };

  const getHeaderRect = (header) => {
    if (!header) return null;
    // During an active folder drag, siblings shift via translate3d; read live
    // visual bounds without caching so edge-reorder & drop indicators stay exact.
    if (activeDrag) return header.getBoundingClientRect?.() || null;
    const cached = headerRects.get(header);
    if (cached) return cached;
    const rect = header.getBoundingClientRect?.();
    if (rect) headerRects.set(header, rect);
    return rect || null;
  };

  const getEdgeThreshold = () => {
    if (cachedThreshold != null) return cachedThreshold;
    try {
      const services = win.Services || globalThis.Services;
      cachedThreshold = Math.min(
        0.45,
        Math.max(0.05, (services?.prefs?.getIntPref("zen.tabs.folder-dragover-threshold-percent", 20) ?? 20) / 100),
      );
    } catch {
      cachedThreshold = 0.2;
    }
    return cachedThreshold;
  };

  const isVisibleSiblingItem = (el, draggedFolder = null) => {
    if (!el || isSidebarCopy(el)) return false;
    const tag = tagOf(el);
    if (!SIBLING_TAGS.has(tag)) return false;
    if (el.hidden) return false;
    if (el.hasAttribute?.("zen-empty-tab") || el.hasAttribute?.("atg-ws-hidden")) return false;
    const computed = win.getComputedStyle?.(el);
    if (computed?.display === "none") return false;
    // Keep the dragged folder in snapshots even while its old slot has visibility:hidden.
    if (el !== draggedFolder && computed?.visibility === "hidden") return false;
    return true;
  };

  const collectVisibleBoxTargets = (el, out = []) => {
    if (!el) return out;
    const computed = win.getComputedStyle?.(el);
    if (computed?.display === "none") return out;
    if (computed?.display === "contents") {
      for (const child of el.children || []) {
        collectVisibleBoxTargets(child, out);
      }
      return out;
    }
    out.push(el);
    return out;
  };

  const getTransformTargets = (el, isContents) => {
    if (!isContents) return [el];
    const targets = [];
    for (const child of el.children || []) {
      collectVisibleBoxTargets(child, targets);
    }
    if (targets.length === 0) {
      const header = groupHeader(el);
      if (header && header !== el) targets.push(header);
    }
    return targets;
  };

  const measureElementBounds = (el, activeShift = 0, activeScale = 1) => {
    if (!el || typeof el.getBoundingClientRect !== "function") return null;
    const computed = win.getComputedStyle?.(el);
    if (computed?.display === "none") return null;

    let rect = el.getBoundingClientRect();
    let isContents = computed?.display === "contents";

    // display:contents tab-groups report a 0x0 box; measure their visible header + container instead.
    if (isContents || (rect.width < 2 && rect.height < 2)) {
      const header = groupHeader(el);
      const headerRect = header && header !== el ? header.getBoundingClientRect?.() : null;
      if (headerRect && headerRect.height >= 2) {
        let top = headerRect.top;
        let bottom = headerRect.bottom;
        let left = headerRect.left;
        let right = headerRect.right;
        const container = el.querySelector?.(":scope > .tab-group-container");
        if (container && !el.collapsed && !el.hasAttribute?.("collapsed")) {
          const cRect = container.getBoundingClientRect?.();
          if (cRect && cRect.height >= 2) {
            top = Math.min(top, cRect.top);
            bottom = Math.max(bottom, cRect.bottom);
            left = Math.min(left, cRect.left);
            right = Math.max(right, cRect.right);
          }
        }
        rect = {
          top,
          bottom,
          left,
          right,
          width: right - left,
          height: bottom - top,
        };
        isContents = true;
      }
    }

    if (!rect || rect.height < 2) return null;
    const scaleOffsetY =
      Number.isFinite(activeScale) && activeScale > 1
        ? ((activeScale - 1) * (rect.height / activeScale)) / 2
        : 0;
    const top = rect.top + scaleOffsetY - activeShift;
    const bottom = rect.bottom - scaleOffsetY - activeShift;
    const midY = (top + bottom) / 2;

    // For expanded folders, use the untransformed header midpoint as `splitY` so
    // crossing the header top/bottom half shifts cleanly without waiting to reach
    // halfway through a tall list of child tabs.
    let splitY = midY;
    if (isFolderElement(el) && !el.collapsed && !el.hasAttribute?.("collapsed")) {
      const header = groupHeader(el);
      const hRect = header && header !== el ? header.getBoundingClientRect?.() : null;
      if (hRect && hRect.height >= 2) {
        const hMid = hRect.top + scaleOffsetY - activeShift + hRect.height / 2;
        if (Number.isFinite(hMid)) {
          splitY = Math.max(top, Math.min(bottom, hMid));
        }
      }
    }

    return {
      top,
      bottom,
      left: rect.left,
      right: rect.right,
      width: rect.width,
      height: bottom - top,
      midY,
      splitY,
      isContents,
    };
  };

  /**
   * Monotonic before/after decision for reordering a dragged folder around an
   * outer folder (collapsed OR expanded) without ever nesting inside it.
   * Above the target folder's header midpoint -> before; at or below -> after
   * the entire target folder (including all of its child tabs when expanded).
   */
  const getFolderReorderPlacement = (outerFolder, event, fallbackBefore = false) => {
    const header = groupHeader(outerFolder);
    const headerRect = getHeaderRect(header);
    const outerBounds = measureElementBounds(outerFolder, 0) || headerRect || outerFolder.getBoundingClientRect?.();
    let before = Boolean(fallbackBefore);
    if (Number.isFinite(event?.clientY)) {
      const splitRect = headerRect?.height >= 2 ? headerRect : outerBounds;
      if (splitRect?.height) {
        before = event.clientY < splitRect.top + splitRect.height / 2;
      }
    }
    return { before, bounds: outerBounds || headerRect || null };
  };

  const isEssentialsTarget = (node) =>
    Boolean(
      node?.hasAttribute?.("zen-essential") ||
      node?.closest?.("#zen-essentials, .zen-essentials-container"),
    );

  const isCrossSectionNode = (draggedPinned, node) => {
    if (!node) return false;
    if (isEssentialsTarget(node)) return true;
    const outer = findOutermostFolder(node);
    if (outer) return isFolderPinned(outer) !== draggedPinned;
    const tab = tagOf(node) === "tab" ? node : node.closest?.("tab") || null;
    if (tab && typeof tab.pinned === "boolean") {
      return Boolean(tab.pinned) !== draggedPinned;
    }
    if (!draggedPinned && node.closest?.(".zen-workspace-pinned-tabs-section")) return true;
    if (draggedPinned && node.closest?.(".zen-workspace-normal-tabs-section")) return true;
    return false;
  };

  /**
   * Enforce the hard anti-nesting & pinned-section compatibility invariant on
   * Zen's `_dragData` in both `handle_dragover` and `handle_drop` (and as
   * standalone fallback when `activeDrag` is inactive).
   */
  const sanitizeFolderDropData = (data, draggedFolder, event) => {
    if (!data || !draggedFolder) return null;
    data.shouldDropIntoCollapsedTabGroup = false;
    data.shouldCreateGroupOnDrop = false;
    data.expandGroupOnDrop = false;

    const draggedPinned = isFolderPinned(draggedFolder);

    if (isEssentialsTarget(event?.target) || isEssentialsTarget(data.dropElement)) {
      data.dropElement = null;
      data.dropBefore = undefined;
      return { outerFolder: null, crossSectionBlocked: true, before: false, bounds: null };
    }

    if (event?.target && isCrossSectionNode(draggedPinned, event.target)) {
      const targetOuter = findOutermostFolder(event.target);
      data.dropElement = null;
      data.dropBefore = undefined;
      return { outerFolder: targetOuter, crossSectionBlocked: true, before: false, bounds: null };
    }

    let outerFolder = data.dropElement ? findOutermostFolder(data.dropElement) : null;
    if (!outerFolder && event?.target) {
      outerFolder = findOutermostFolder(event.target);
    }

    if (!outerFolder || outerFolder === draggedFolder || draggedFolder.contains?.(outerFolder)) {
      // Also guard cross-section drops onto a non-folder tab (e.g. zen-folder over unpinned tab).
      const dropEl = data.dropElement;
      if (dropEl && isCrossSectionNode(draggedPinned, dropEl)) {
        data.dropElement = null;
        data.dropBefore = undefined;
        return { outerFolder: null, crossSectionBlocked: true, before: false, bounds: null };
      }
      return null;
    }

    // Zen zen-folders live in the pinned section (pinned=true) while tab-groups live in the
    // unpinned section (pinned=false). Never cross-target across sections.
    if (isFolderPinned(outerFolder) !== draggedPinned) {
      data.dropElement = null;
      data.dropBefore = undefined;
      return { outerFolder, crossSectionBlocked: true, before: false, bounds: null };
    }

    const { before, bounds } = getFolderReorderPlacement(outerFolder, event, data.dropBefore);
    data.dropElement = outerFolder;
    data.dropBefore = before;
    const baseIdx = outerFolder.labelElement?.elementIndex ?? outerFolder.elementIndex;
    if (Number.isInteger(baseIdx)) {
      data.animDropElementIndex = baseIdx + (before ? 0 : 1);
    }
    return { outerFolder, crossSectionBlocked: false, before, bounds };
  };

  const syncDropDataFromSlot = (data, snapshot, targetIndex) => {
    const placement = resolveDropPlacementFromSlot({
      items: snapshot?.items,
      originIndex: snapshot?.originIndex ?? -1,
      targetIndex,
    });
    if (data) {
      data.shouldDropIntoCollapsedTabGroup = false;
      data.shouldCreateGroupOnDrop = false;
      data.expandGroupOnDrop = false;
      data.dropElement = placement.dropElement;
      data.dropBefore = placement.dropBefore;
      if (Number.isInteger(placement.animDropElementIndex)) {
        data.animDropElementIndex = placement.animDropElementIndex;
      }
    }
    let indicatorPos = null;
    const anchor = placement.anchorItem;
    if (placement.dropElement && anchor && Number.isFinite(anchor.top) && Number.isFinite(anchor.bottom) && anchor.height >= 2) {
      indicatorPos = {
        left: (anchor.left || 0) + 2,
        width: Math.max(0, (anchor.width || 0) - 4),
        top: placement.dropBefore ? anchor.top : anchor.bottom,
      };
    }
    return { ...placement, indicatorPos };
  };

  const snapshotContainer = (container, draggedFolder, prevShifted, activeSession = null) => {
    if (!container?.children) return { container, items: [], originIndex: -1, baseScrollTop: 0 };
    const items = [];
    let originIndex = -1;
    for (const child of container.children) {
      if (!isVisibleSiblingItem(child, draggedFolder)) continue;
      // Subtract any active shift we previously applied to recover true baseline coordinates.
      let activeShift = 0;
      let activeScale = 1;
      if (child === draggedFolder && activeSession?.folder === draggedFolder) {
        activeShift = activeSession.dragTranslateY || 0;
        activeScale = activeSession.dragScale || 1;
      } else {
        const tracked = prevShifted?.get(child);
        activeShift = tracked?.dy || 0;
        if (!activeShift && prevShifted) {
          const header = groupHeader(child);
          activeShift = prevShifted.get(header)?.dy || 0;
        }
      }
      const bounds = measureElementBounds(child, activeShift, activeScale);
      if (!bounds) continue;
      if (child === draggedFolder) originIndex = items.length;
      items.push({ el: child, ...bounds });
    }
    const sc = activeSession?.scrollContainer || findScrollContainer(container);
    return { container, items, originIndex, baseScrollTop: sc ? sc.scrollTop || 0 : 0 };
  };

  const restoreStyleProp = (node, prop, value, priority = "") => {
    if (value) {
      setStyleProp(node, prop, value, priority);
    } else {
      removeStyleProp(node, prop);
    }
  };

  const restoreShiftedNode = (node, saved, { immediate = true } = {}) => {
    if (!node || !saved) return;
    if (immediate) {
      node.removeAttribute?.(ATTR_DRAG_SHIFT);
      restoreStyleProp(node, "transition", saved.prevTransition, saved.prevTransitionPriority);
      restoreStyleProp(node, "will-change", saved.prevWillChange, saved.prevWillChangePriority);
      restoreStyleProp(node, "position", saved.prevPosition, saved.prevPositionPriority);
      restoreStyleProp(node, "z-index", saved.prevZIndex, saved.prevZIndexPriority);
    }
    restoreStyleProp(node, "transform", saved.prevTransform, saved.prevTransformPriority);
    if (!immediate) {
      node.removeAttribute?.(ATTR_DRAG_SHIFT);
      restoreStyleProp(node, "transition", saved.prevTransition, saved.prevTransitionPriority);
      restoreStyleProp(node, "will-change", saved.prevWillChange, saved.prevWillChangePriority);
      restoreStyleProp(node, "position", saved.prevPosition, saved.prevPositionPriority);
      restoreStyleProp(node, "z-index", saved.prevZIndex, saved.prevZIndexPriority);
    }
  };

  const clearShiftedNodes = (shiftedNodes, { immediate = true } = {}) => {
    if (!shiftedNodes || shiftedNodes.size === 0) return;
    for (const [node, saved] of shiftedNodes) {
      restoreShiftedNode(node, saved, { immediate });
    }
    shiftedNodes.clear();
  };

  const ensureSiblingEntry = (session, node, reduced) => {
    let entry = session.shiftedNodes.get(node);
    if (!entry) {
      const computed = win.getComputedStyle?.(node);
      entry = {
        dy: 0,
        prevTransform: getStyleProp(node, "transform"),
        prevTransformPriority: getStylePriority(node, "transform"),
        prevTransition: getStyleProp(node, "transition"),
        prevTransitionPriority: getStylePriority(node, "transition"),
        prevWillChange: getStyleProp(node, "will-change"),
        prevWillChangePriority: getStylePriority(node, "will-change"),
        prevPosition: getStyleProp(node, "position"),
        prevPositionPriority: getStylePriority(node, "position"),
        prevZIndex: getStyleProp(node, "z-index"),
        prevZIndexPriority: getStylePriority(node, "z-index"),
        armedTransition: false,
      };
      session.shiftedNodes.set(node, entry);
      if (!computed?.position || computed.position === "static") {
        setStyleProp(node, "position", "relative", "important");
      }
      setStyleProp(node, "z-index", "1", "important");
      // Pre-place every sibling at numeric 0px transform (matching Zia's place(node, 0, false))
      // so Gecko stays on a single compositor layer and interpolates 0px <-> ±pitch cleanly.
      setStyleProp(node, "transform", "translate3d(0, 0px, 0)", "important");
    }
    if (!reduced) {
      node.setAttribute?.(ATTR_DRAG_SHIFT, "true");
      // Set inline !important transition once (and only repair if cleared to ""), NEVER
      // string-comparing against SIBLING_SHIFT_TRANSITION: Gecko CSSOM serializes `100ms`
      // as `0.1s`, so a string compare would re-write `transition` every frame and abort slides!
      if (!entry.armedTransition || !getStyleProp(node, "transition")) {
        setStyleProp(node, "transition", SIBLING_SHIFT_TRANSITION, "important");
        entry.armedTransition = true;
      }
    } else {
      node.removeAttribute?.(ATTR_DRAG_SHIFT);
      if (entry.armedTransition || getStyleProp(node, "transition") !== "none") {
        setStyleProp(node, "transition", "none", "important");
        entry.armedTransition = false;
      }
    }
    return entry;
  };

  const armSiblingTransitions = (session, snapshot) => {
    if (!session || !snapshot?.items?.length) return;
    const reduced = prefersReducedMotion(win);
    if (reduced) return;
    for (const item of snapshot.items) {
      if (item.el === session.folder) continue;
      for (const node of getTransformTargets(item.el, item.isContents)) {
        ensureSiblingEntry(session, node, false);
      }
    }
    // Commit starting numeric 0px transform before any shift fires so Gecko interpolates frame 1 cleanly.
    snapshot.container?.getBoundingClientRect?.();
  };

  const applySiblingOffsets = (session, snapshot, offsets) => {
    const reduced = prefersReducedMotion(win);
    const nextTouched = new Set();

    for (let i = 0; i < snapshot.items.length; i++) {
      const item = snapshot.items[i];
      if (item.el === session.folder) continue;
      const dy = offsets[i] || 0;
      const targets = getTransformTargets(item.el, item.isContents);

      for (const node of targets) {
        nextTouched.add(node);
        const entry = ensureSiblingEntry(session, node, reduced);
        // Never compare against serialized `getStyleProp(node, "transform")`: Gecko turns
        // `translate3d(0, -40px, 0)` into `translate3d(0px, -40px, 0px)`, causing 120Hz rewrites.
        // Only write when `dy` genuinely changes or something wiped inline `transform` to "".
        if (entry.dy !== dy || !getStyleProp(node, "transform")) {
          entry.dy = dy;
          setStyleProp(node, "transform", `translate3d(0, ${Math.round(dy)}px, 0)`, "important");
        }
      }
    }

    // Reset any nodes from a previously hovered container that are no longer part of this snapshot.
    for (const [node, saved] of [...session.shiftedNodes]) {
      if (nextTouched.has(node)) continue;
      restoreShiftedNode(node, saved, { immediate: true });
      session.shiftedNodes.delete(node);
    }
  };

  const ensureActiveDragTransforms = (session) => {
    if (!session) return;
    const reduced = prefersReducedMotion(win);
    for (const [node, entry] of session.shiftedNodes) {
      if (!reduced && !getStyleProp(node, "transition")) {
        setStyleProp(node, "transition", SIBLING_SHIFT_TRANSITION, "important");
        entry.armedTransition = true;
      }
      if (!getStyleProp(node, "transform")) {
        setStyleProp(node, "transform", `translate3d(0, ${Math.round(entry.dy || 0)}px, 0)`, "important");
      }
    }
  };

  const DRAG_TARGET_STYLE_PROPS = [
    "transform",
    "transition",
    "position",
    "z-index",
    "pointer-events",
    "will-change",
    "opacity",
    "filter",
  ];

  const resolveDragTarget = (folder, header, folderIsContents) =>
    folderIsContents && header && header !== folder ? header : folder;

  const applyDraggedVisuals = (session) => {
    const target = session?.dragTarget;
    if (!target || session.savedDragStyles) return;
    const saved = new Map();
    for (const prop of DRAG_TARGET_STYLE_PROPS) {
      saved.set(prop, {
        value: getStyleProp(target, prop),
        priority: getStylePriority(target, prop),
      });
    }
    session.savedDragStyles = saved;
    session.dragStylesRestored = false;

    const reduced = prefersReducedMotion(win);
    const computed = win.getComputedStyle?.(target);
    // Keep transform at 0ms for instant 1:1 cursor tracking; only fade opacity smoothly.
    setStyleProp(target, "transition", reduced ? "none" : DRAG_OPACITY_TRANSITION, "important");
    setStyleProp(target, "pointer-events", "none", "important");
    if (!computed?.position || computed.position === "static") {
      setStyleProp(target, "position", "relative", "important");
    }
    setStyleProp(target, "z-index", "2147483640", "important");
    setStyleProp(target, "will-change", "transform, opacity");
    const existingFilter =
      computed?.filter && computed.filter !== "none" ? `${computed.filter} ` : "";
    setStyleProp(target, "filter", `${existingFilter}${DRAG_LIFT_FILTER}`, "important");
    setStyleProp(target, "opacity", "1", "important");
  };

  const restoreDraggedVisuals = (session) => {
    if (!session || session.dragStylesRestored || !session.savedDragStyles) return;
    session.dragStylesRestored = true;
    const target = session.dragTarget;
    if (!target) return;
    for (const [prop, prev] of session.savedDragStyles) {
      restoreStyleProp(target, prop, prev.value, prev.priority);
    }
  };

  const positionDraggedFolder = (session, clientY, opacity = "1") => {
    const target = session?.dragTarget;
    if (!target || !Number.isFinite(clientY)) return;
    if (!session.scrollContainer || !session.scrollContainer.isConnected) {
      const sc = findScrollContainer(session.originContainer);
      if (sc) {
        session.scrollContainer = sc;
        session.originScrollTop = sc.scrollTop || 0;
      }
    }
    const sc = session.scrollContainer;
    const scrollDelta = sc ? (sc.scrollTop || 0) - session.originScrollTop : 0;
    const currentBaselineTop = session.originBaselineTop - scrollDelta;
    let visualTop = clientY - session.grabOffsetY;

    // When the strip is actively scrollable, keep the translated card inside the
    // visible scroll viewport so overflow-y:auto never clips it or expands scrollHeight.
    if (sc && sc.scrollHeight > sc.clientHeight + 1 && typeof sc.getBoundingClientRect === "function") {
      const scRect = sc.getBoundingClientRect();
      const minTop = scRect.top;
      const maxTop = Math.max(minTop, scRect.bottom - session.headerHeight);
      visualTop = Math.max(minTop, Math.min(maxTop, visualTop));
    }

    const dy = Math.round(visualTop - currentBaselineTop);
    const reduced = prefersReducedMotion(win);
    const scaleVal = reduced ? 1 : DRAG_LIFT_SCALE;
    session.lastScrollDelta = scrollDelta;
    session.dragTranslateY = dy;
    session.dragScale = scaleVal;
    session.lastVisualTop = currentBaselineTop + dy;
    const scalePart = scaleVal !== 1 ? ` scale(${scaleVal})` : "";
    setStyleProp(target, "transform", `translate3d(0, ${dy}px, 0)${scalePart}`, "important");
    setStyleProp(target, "opacity", opacity, "important");
  };

  const cancelLandingAnimation = (folder) => {
    if (!folder) return;
    const header = groupHeader(folder);
    const targets = header && header !== folder ? [folder, header] : [folder];
    for (const node of targets) {
      node.removeAttribute?.("zia-landing");
      const anim = activeLandingAnims.get(node);
      if (!anim) continue;
      activeLandingAnims.delete(node);
      try {
        anim.cancel?.();
      } catch {}
    }
  };

  const cancelAllLandingAnimations = () => {
    for (const [node, anim] of activeLandingAnims) {
      node?.removeAttribute?.("zia-landing");
      try {
        anim.cancel?.();
      } catch {}
    }
    activeLandingAnims.clear();
  };

  /**
   * Zia-compatible fade-in & smooth landing glide on the dragged folder box after drop/end.
   * Sets `zia-landing="true"` and `anim.id = "zia-land"` so Zia's post-drop `settle()`/`wipe()`
   * loop explicitly preserves this glide instead of canceling it on frame 1.
   */
  const playDropLandingSettle = (folder, { deltaY = 0, isContents = null } = {}) => {
    if (!folder?.isConnected || prefersReducedMotion(win)) return null;
    cancelLandingAnimation(folder);
    const header = groupHeader(folder);
    const folderIsContents =
      typeof isContents === "boolean"
        ? isContents
        : win.getComputedStyle?.(folder)?.display === "contents";
    const settleTarget = resolveDragTarget(folder, header, folderIsContents);
    if (!settleTarget || typeof settleTarget.animate !== "function") return null;
    const dy = Number.isFinite(deltaY) ? Math.round(deltaY) : 0;
    settleTarget.setAttribute?.("zia-landing", "true");
    try {
      const startScalePart = DRAG_LIFT_SCALE !== 1 ? ` scale(${DRAG_LIFT_SCALE})` : "";
      const endScalePart = DRAG_LIFT_SCALE !== 1 ? " scale(1)" : "";
      const anim = settleTarget.animate(
        [
          {
            opacity: LANDING_SETTLE_START_OPACITY,
            transform: `translate3d(0, ${dy}px, 0)${startScalePart}`,
          },
          {
            opacity: 1,
            transform: `translate3d(0, 0, 0)${endScalePart}`,
          },
        ],
        {
          duration: LANDING_SETTLE_DURATION_MS,
          easing: LANDING_SETTLE_EASING,
          fill: "none",
        },
      );
      if (anim) {
        try {
          anim.id = ZIA_LANDING_ANIM_ID;
        } catch {}
        activeLandingAnims.set(settleTarget, anim);
        const cleanup = () => {
          if (activeLandingAnims.get(settleTarget) === anim) {
            activeLandingAnims.delete(settleTarget);
            settleTarget.removeAttribute?.("zia-landing");
          }
        };
        anim.finished?.then?.(cleanup, cleanup);
      } else {
        settleTarget.removeAttribute?.("zia-landing");
      }
      return anim || null;
    } catch {
      settleTarget.removeAttribute?.("zia-landing");
      return null;
    }
  };

  const collapseFolderForDrag = (folder) => {
    const wasExpanded = Boolean(folder && !folder.collapsed && !folder.hasAttribute?.("collapsed"));
    if (!wasExpanded) return false;
    // Shared contract with folder-engine.mjs: skip slow close WAAPI so single-row
    // geometry is ready synchronously before measuring shiftHeight & originSnapshot.
    folder.setAttribute?.(ATTR_DRAG_COLLAPSE, "true");
    folder.removeAttribute?.("data-zao-collapsing");
    const zenFolders = folder.isZenFolder ? win.gZenFolders : null;
    const prevDontAnimate = zenFolders?._dontAnimateFolder;
    if (zenFolders) zenFolders._dontAnimateFolder = true;
    try {
      folder.collapsed = true;
      if (!folder.hasAttribute?.("collapsed")) {
        folder.setAttribute?.("collapsed", "true");
      }
    } catch {
      folder.setAttribute?.("collapsed", "true");
    } finally {
      if (zenFolders) zenFolders._dontAnimateFolder = prevDontAnimate;
    }
    return true;
  };

  const restoreFolderAfterDrag = (folder, wasExpanded) => {
    if (!folder) return;
    folder.removeAttribute?.(ATTR_DRAG_COLLAPSE);
    if (!wasExpanded || !folder.isConnected) return;
    try {
      if (folder.collapsed || folder.hasAttribute?.("collapsed")) {
        folder.collapsed = false;
      }
      if (folder.hasAttribute?.("collapsed")) {
        folder.removeAttribute("collapsed");
      }
    } catch {
      folder.removeAttribute?.("collapsed");
    }
  };

  const clearZenLandingVisibility = (serviceInstance, folder) => {
    if (!folder) return;
    const header = groupHeader(folder);
    const nodes = header && header !== folder ? [folder, header] : [folder];
    for (const node of nodes) {
      if (getStyleProp(node, "visibility") === "hidden") {
        removeStyleProp(node, "visibility");
      }
    }
    if (Array.isArray(serviceInstance?._landingElements)) {
      serviceInstance._landingElements = serviceInstance._landingElements.filter((el) => !nodes.includes(el));
    }
  };

  const cancelAutoExpand = () => {
    if (autoExpandTimer != null) {
      clearTimer(autoExpandTimer);
      autoExpandTimer = null;
    }
    autoExpandGroup = null;
  };

  const updateAutoExpandHover = (header, group, isEdgeReorder, draggingFolder = false) => {
    // Only auto-expand collapsed folders when dragging a tab — folders never drop into folders.
    if (activeDrag || draggingFolder) {
      cancelAutoExpand();
      return;
    }
    const isCollapsed = Boolean(group && (group.collapsed || group.hasAttribute?.("collapsed")));
    const dropIntoReady = Boolean(
      header && (header.classList?.contains?.("zen-drop-target") || tagOf(group) === "zen-folder"),
    );
    const eligible = Boolean(
      group &&
      isDraggableFolder(group) &&
      isCollapsed &&
      !isEdgeReorder &&
      dropIntoReady,
    );
    if (!eligible) {
      cancelAutoExpand();
      return;
    }
    if (autoExpandGroup === group) return;
    cancelAutoExpand();
    autoExpandGroup = group;
    autoExpandTimer = setTimer(() => {
      const targetGroup = autoExpandGroup;
      autoExpandTimer = null;
      autoExpandGroup = null;
      if (!targetGroup?.isConnected) return;
      const stillCollapsed = Boolean(targetGroup.collapsed || targetGroup.hasAttribute?.("collapsed"));
      if (!stillCollapsed) return;
      targetGroup.collapsed = false;
      if (targetGroup.hasAttribute?.("collapsed")) {
        targetGroup.removeAttribute("collapsed");
      }
      invalidateDragCache();
    }, AUTO_EXPAND_DELAY_MS);
  };

  const findScrollContainer = (startEl) => {
    const candidates = [];
    let cur = startEl;
    while (cur && cur !== doc.documentElement) {
      candidates.push(cur);
      if (cur === tabContainer) break;
      cur = cur.parentElement;
    }
    if (tabContainer?.arrowScrollbox?.scrollbox) candidates.push(tabContainer.arrowScrollbox.scrollbox);
    if (tabContainer?.arrowScrollbox) candidates.push(tabContainer.arrowScrollbox);
    if (tabContainer && !candidates.includes(tabContainer)) candidates.push(tabContainer);

    for (const el of candidates) {
      if (
        typeof el?.scrollTop === "number" &&
        typeof el?.scrollHeight === "number" &&
        typeof el?.clientHeight === "number" &&
        el.scrollHeight > el.clientHeight + 1 &&
        typeof el.getBoundingClientRect === "function"
      ) {
        return el;
      }
    }
    return null;
  };

  const stopAutoScroll = (session = activeDrag) => {
    if (!session) return;
    if (session.autoScrollRaf != null) {
      cancelRaf(session.autoScrollRaf);
      session.autoScrollRaf = null;
    }
    session.autoScrollTarget = null;
    session.autoScrollVelocity = 0;
  };

  const updateAutoScroll = (session, container, clientY) => {
    if (!session) return;
    if (Number.isFinite(clientY)) session.lastClientY = clientY;
    const sc = findScrollContainer(container);
    if (!sc || !Number.isFinite(session.lastClientY)) {
      stopAutoScroll(session);
      return;
    }
    const rect = sc.getBoundingClientRect();
    const velocity = computeEdgeScrollVelocity({
      clientY: session.lastClientY,
      containerTop: rect.top,
      containerBottom: rect.bottom,
    });
    const maxScroll = Math.max(0, sc.scrollHeight - sc.clientHeight);
    const canScroll = velocity < 0 ? sc.scrollTop > 0 : velocity > 0 ? sc.scrollTop < maxScroll : false;
    if (!canScroll || velocity === 0) {
      stopAutoScroll(session);
      return;
    }

    session.autoScrollTarget = sc;
    session.autoScrollVelocity = velocity;
    if (session.autoScrollRaf != null) return;

    const step = () => {
      if (activeDrag !== session || !session.autoScrollTarget || !session.autoScrollVelocity) {
        stopAutoScroll(session);
        return;
      }
      const targetEl = session.autoScrollTarget;
      const limit = Math.max(0, targetEl.scrollHeight - targetEl.clientHeight);
      const prev = targetEl.scrollTop;
      const next = Math.max(0, Math.min(limit, prev + session.autoScrollVelocity));
      if (next === prev) {
        stopAutoScroll(session);
        return;
      }
      targetEl.scrollTop = next;
      if (Number.isFinite(session.lastClientY)) {
        positionDraggedFolder(session, session.lastClientY, "1");
      }
      refreshActiveDragSnapshots({ fromScroll: true });
      const snapshot = session.activeSnapshot;
      if (snapshot && Number.isFinite(session.lastClientY)) {
        const targetIndex = resolveTargetIndex({
          items: snapshot.items,
          originIndex: snapshot.originIndex,
          clientY: session.lastClientY,
          prevTargetIndex: session.lastTargetIndex,
          hysteresisPx: DEFAULT_MIDPOINT_HYSTERESIS_PX,
        });
        if (targetIndex !== session.lastTargetIndex) {
          session.lastTargetIndex = targetIndex;
          const offsets = computeSiblingShifts({
            count: snapshot.items.length,
            originIndex: snapshot.originIndex,
            targetIndex,
            shiftHeight: session.shiftHeight,
          });
          applySiblingOffsets(session, snapshot, offsets);
        }
      }
      if (activeDrag === session && session.autoScrollVelocity !== 0) {
        session.autoScrollRaf = reqRaf(step);
      } else {
        session.autoScrollRaf = null;
      }
    };
    session.autoScrollRaf = reqRaf(step);
  };

  const endFolderDrag = ({ immediate = true, animateLanding = false, releaseVisualTop = null } = {}) => {
    cancelAutoExpand();
    if (!activeDrag) return;
    const session = activeDrag;
    stopAutoScroll(session);
    activeDrag = null;
    lastHandledDragEvent = null;

    const effectiveReleaseTop = Number.isFinite(releaseVisualTop)
      ? releaseVisualTop
      : Number.isFinite(session.lastVisualTop)
        ? session.lastVisualTop
        : session.dragTarget?.getBoundingClientRect?.()?.top;

    clearShiftedNodes(session.shiftedNodes, { immediate });
    restoreDraggedVisuals(session);
    session.folder?.removeAttribute?.(ATTR_DRAGGING_FOLDER);
    clearZenLandingVisibility(service, session.folder);
    if (service && session.savedDontAnimate !== undefined) {
      service._dontAnimateTabMove = session.savedDontAnimate;
    }

    const settleTarget = resolveDragTarget(
      session.folder,
      groupHeader(session.folder),
      session.folderIsContents,
    );
    const landedRect = animateLanding ? settleTarget?.getBoundingClientRect?.() : null;
    const rawDeltaY =
      animateLanding && Number.isFinite(effectiveReleaseTop) && Number.isFinite(landedRect?.top)
        ? effectiveReleaseTop - landedRect.top
        : 0;
    const maxTravel = session.wasExpanded ? 120 : 600;
    const landingDeltaY = Math.max(-maxTravel, Math.min(maxTravel, Math.round(rawDeltaY)));

    if (!session.reexpanded) {
      session.reexpanded = true;
      restoreFolderAfterDrag(session.folder, session.wasExpanded);
    }

    if (animateLanding && session.folder?.isConnected) {
      playDropLandingSettle(session.folder, {
        deltaY: landingDeltaY,
        isContents: session.folderIsContents,
      });
    }
  };

  const beginFolderDrag = (folder, event, { wasExpanded = null } = {}) => {
    if (!isDraggableFolder(folder)) return;
    if (activeDrag?.folder === folder) return;
    endFolderDrag({ immediate: true, animateLanding: false });
    cancelLandingAnimation(folder);
    ensureStyles();

    // Auto-collapse expanded folders immediately (if not already collapsed by start wrapper).
    const collapsedHere = wasExpanded === null ? collapseFolderForDrag(folder) : Boolean(wasExpanded);

    // Hide any child container first so single-row geometry is measured cleanly before snapshotting.
    folder.setAttribute?.(ATTR_DRAGGING_FOLDER, "true");

    const header = groupHeader(folder);
    const headerRect = header?.getBoundingClientRect?.() || folder.getBoundingClientRect?.() || {
      left: 0,
      top: 0,
      width: 200,
      height: 36,
    };
    const folderBounds = measureElementBounds(folder, 0) || {
      top: headerRect.top,
      bottom: headerRect.bottom,
      left: headerRect.left,
      right: headerRect.right,
      width: headerRect.width,
      height: headerRect.height || 36,
      midY: headerRect.top + (headerRect.height || 36) / 2,
      splitY: headerRect.top + (headerRect.height || 36) / 2,
      isContents: false,
    };

    const dragTarget = resolveDragTarget(folder, header, folderBounds.isContents);
    const dragTargetRect =
      dragTarget && dragTarget !== header
        ? dragTarget.getBoundingClientRect?.() || headerRect
        : headerRect;

    const originContainer = folder.parentElement;
    const headerHeight = Math.max(24, Math.round(headerRect.height || folderBounds.height || 36));
    const originBaselineTop = Number.isFinite(dragTargetRect?.top) ? dragTargetRect.top : headerRect.top || 0;
    const rawStartY =
      Number.isFinite(event?.clientY) && !(event?.clientX === 0 && event?.clientY === 0) && event.clientY !== 0
        ? event.clientY
        : Number.isFinite(event?.screenY) && event.screenY > 0 && Number.isFinite(win.mozInnerScreenY)
          ? event.screenY - win.mozInnerScreenY
          : null;
    const grabOffsetY =
      rawStartY !== null
        ? Math.max(0, Math.min(headerHeight, rawStartY - originBaselineTop))
        : headerHeight / 2;

    const scrollContainer = findScrollContainer(originContainer);
    const originScrollTop = scrollContainer ? scrollContainer.scrollTop || 0 : 0;

    // Snapshot baseline sibling bounds BEFORE lifting/translating dragTarget, then derive
    // real row pitch (card height + vertical gap) matching Zia so siblings never overlap or snap.
    const originSnapshot = snapshotContainer(originContainer, folder, null, null);
    const shiftHeight = computeRowPitch(originSnapshot.items, originSnapshot.originIndex, headerHeight);
    let savedDontAnimate;
    if (service) {
      savedDontAnimate = service._dontAnimateTabMove;
      service._dontAnimateTabMove = true;
    }

    activeDrag = {
      folder,
      header,
      dragTarget,
      folderIsContents: Boolean(folderBounds.isContents),
      wasExpanded: collapsedHere,
      reexpanded: false,
      originContainer,
      snapshots: new Map(originContainer ? [[originContainer, originSnapshot]] : []),
      activeSnapshot: originSnapshot,
      shiftHeight,
      headerHeight,
      originBaselineTop,
      grabOffsetY,
      scrollContainer,
      originScrollTop,
      lastScrollDelta: 0,
      dragTranslateY: 0,
      dragScale: 1,
      lastVisualTop: originBaselineTop,
      savedDragStyles: null,
      dragStylesRestored: false,
      savedDontAnimate,
      shiftedNodes: new Map(),
      lastTargetIndex: originSnapshot.originIndex,
      lastContainer: originContainer,
      leftStrip: false,
      sawDragOver: false,
      autoScrollRaf: null,
      autoScrollTarget: null,
      autoScrollVelocity: 0,
      lastClientY: Number.isFinite(event?.clientY) ? event.clientY : null,
    };

    // Pre-arm inline !important transitions + numeric 0px transforms on siblings BEFORE any
    // shift changes so even the very first sibling slide glides smoothly with zero first-frame pop.
    armSiblingTransitions(activeDrag, originSnapshot);
    applyDraggedVisuals(activeDrag);

    if (Number.isFinite(event?.clientY)) {
      positionDraggedFolder(activeDrag, event.clientY, "1");
    }
  };

  const refreshActiveDragSnapshots = ({ fromScroll = false } = {}) => {
    if (!activeDrag) return;
    if (activeDrag.scrollContainer?.isConnected && Number.isFinite(activeDrag.lastClientY)) {
      const scrollDelta = (activeDrag.scrollContainer.scrollTop || 0) - activeDrag.originScrollTop;
      if (scrollDelta !== activeDrag.lastScrollDelta) {
        const curOpacity = getStyleProp(activeDrag.dragTarget, "opacity") || "1";
        positionDraggedFolder(activeDrag, activeDrag.lastClientY, curOpacity);
      }
    }
    if (fromScroll) {
      // Shift cached baseline coordinates purely by scrollTop delta rather than re-reading
      // live getBoundingClientRect() on mid-transition siblings (which corrupts midY by ±25px!).
      const sc = activeDrag.scrollContainer;
      const curScrollTop = sc?.isConnected ? sc.scrollTop || 0 : 0;
      for (const snapshot of activeDrag.snapshots.values()) {
        const delta = curScrollTop - (snapshot.baseScrollTop || 0);
        if (!delta) continue;
        snapshot.baseScrollTop = curScrollTop;
        for (const item of snapshot.items) {
          item.top -= delta;
          item.bottom -= delta;
          item.midY -= delta;
          if (Number.isFinite(item.splitY)) item.splitY -= delta;
        }
      }
      return;
    }
    const refreshed = new Map();
    for (const container of activeDrag.snapshots.keys()) {
      if (!container?.isConnected) continue;
      refreshed.set(container, snapshotContainer(container, activeDrag.folder, activeDrag.shiftedNodes, activeDrag));
    }
    activeDrag.snapshots = refreshed;
    if (activeDrag.lastContainer && refreshed.has(activeDrag.lastContainer)) {
      activeDrag.activeSnapshot = refreshed.get(activeDrag.lastContainer);
    }
  };

  const resolveHoverContainer = (target, session) => {
    if (!target || !session) return session?.originContainer || null;
    // Never shift items inside the folder being dragged or descend into nested folders.
    if (session.folder?.contains?.(target)) return session.originContainer;
    if (session.originContainer?.contains?.(target)) return session.originContainer;

    const draggedPinned = isFolderPinned(session.folder);
    const outerFolder = findOutermostFolder(target);
    if (outerFolder && outerFolder !== session.folder && !session.folder.contains?.(outerFolder)) {
      if (isFolderPinned(outerFolder) !== draggedPinned) return session.originContainer;
      return outerFolder.parentElement || session.originContainer;
    }
    const hoveredTab = target.closest?.("tab");
    if (hoveredTab && !session.folder.contains?.(hoveredTab)) {
      if (typeof hoveredTab.pinned === "boolean" && Boolean(hoveredTab.pinned) !== draggedPinned) {
        return session.originContainer;
      }
      return hoveredTab.parentElement || session.originContainer;
    }
    return session.originContainer;
  };

  const containsComposed = (ancestor, node) => {
    if (!ancestor || !node) return false;
    if (ancestor === node) return true;
    if (typeof ancestor.contains === "function" && ancestor.contains(node)) return true;
    let cur = node;
    const visited = new Set();
    while (cur && !visited.has(cur)) {
      visited.add(cur);
      if (cur === ancestor) return true;
      const parent = cur.parentElement || cur.parentNode || cur.host || cur.getRootNode?.()?.host || null;
      cur = parent !== cur ? parent : null;
    }
    return false;
  };

  const getPointerCoords = (event) => {
    const hasNonZeroClient =
      Number.isFinite(event?.clientY) && !(event?.clientX === 0 && event?.clientY === 0);
    if (hasNonZeroClient) {
      return {
        x: Number.isFinite(event?.clientX) ? event.clientX : null,
        y: event.clientY,
      };
    }
    if (
      Number.isFinite(event?.screenY) &&
      event.screenY > 0 &&
      Number.isFinite(win.mozInnerScreenY)
    ) {
      return {
        x:
          Number.isFinite(event?.screenX) && Number.isFinite(win.mozInnerScreenX)
            ? event.screenX - win.mozInnerScreenX
            : null,
        y: event.screenY - win.mozInnerScreenY,
      };
    }
    return { x: null, y: null };
  };

  const getSidebarRect = () => {
    const toolbox = doc.getElementById?.("navigator-toolbox");
    const tRect = toolbox?.getBoundingClientRect?.();
    if (tRect && tRect.width > 0) return tRect;
    const cRect = tabContainer?.getBoundingClientRect?.();
    if (cRect && cRect.width > 0) return cRect;
    return null;
  };

  const isPointInRect = (rect, x, y, padX = 8, padY = 8) => {
    if (!rect || rect.width <= 0) return false;
    if (Number.isFinite(x) && (x < rect.left - padX || x > rect.right + padX)) return false;
    if (Number.isFinite(y) && rect.height > 0 && (y < rect.top - padY || y > rect.bottom + padY)) return false;
    return Number.isFinite(x) || Number.isFinite(y);
  };

  const updateFolderDragPreview = (event) => {
    if (!activeDrag) return;
    if (event && event === lastHandledDragEvent) return;
    if (event) lastHandledDragEvent = event;

    const pointer = getPointerCoords(event);
    // Ignore macOS bogus (0, 0) dragover events instead of feeding clientY=0 into resolveTargetIndex!
    if (pointer.y === null) return;

    positionDraggedFolder(activeDrag, pointer.y, "1");

    const target = event?.target;
    const draggedPinned = isFolderPinned(activeDrag.folder);
    const sidebarRect = getSidebarRect();
    // Match Zia's geometric sidebar bounds check when available so 4px gaps & arrowscrollbox
    // Shadow DOM nodes inside the sidebar NEVER trigger false outsideStrip resets to 0px!
    const outsideStrip =
      sidebarRect && Number.isFinite(pointer.x)
        ? pointer.x < sidebarRect.left - 8 || pointer.x > sidebarRect.right + 8
        : Boolean(target && tabContainer && !containsComposed(tabContainer, target));
    if (outsideStrip || (target && isCrossSectionNode(draggedPinned, target))) {
      stopAutoScroll(activeDrag);
      if (activeDrag.activeSnapshot) {
        const zeros = new Array(activeDrag.activeSnapshot.items.length).fill(0);
        applySiblingOffsets(activeDrag, activeDrag.activeSnapshot, zeros);
        activeDrag.lastTargetIndex = activeDrag.activeSnapshot.originIndex;
      }
      activeDrag.leftStrip = true;
      return;
    }

    const container = resolveHoverContainer(target, activeDrag);
    if (!container) return;

    activeDrag.leftStrip = false;
    activeDrag.sawDragOver = true;
    updateAutoScroll(activeDrag, container, pointer.y);

    let snapshot = activeDrag.snapshots.get(container);
    if (!snapshot) {
      snapshot = snapshotContainer(container, activeDrag.folder, activeDrag.shiftedNodes, activeDrag);
      activeDrag.snapshots.set(container, snapshot);
      armSiblingTransitions(activeDrag, snapshot);
    }
    activeDrag.activeSnapshot = snapshot;

    // Resolve drop slot strictly from baseline untransformed `splitY` + midpoint
    // hysteresis (never live shifted rects) so siblings slide smoothly without
    // oscillating when event.target flips between a shifted folder and the gap.
    const sameContainer = container === activeDrag.lastContainer;
    const targetIndex = resolveTargetIndex({
      items: snapshot.items,
      originIndex: snapshot.originIndex,
      clientY: pointer.y,
      prevTargetIndex: sameContainer ? activeDrag.lastTargetIndex : null,
      hysteresisPx: DEFAULT_MIDPOINT_HYSTERESIS_PX,
      dropIntoTarget: false,
    });

    if (targetIndex === activeDrag.lastTargetIndex && sameContainer) {
      ensureActiveDragTransforms(activeDrag);
      return;
    }
    activeDrag.lastTargetIndex = targetIndex;
    activeDrag.lastContainer = container;

    const offsets = computeSiblingShifts({
      count: snapshot.items.length,
      originIndex: snapshot.originIndex,
      targetIndex,
      shiftHeight: activeDrag.shiftHeight,
    });
    applySiblingOffsets(activeDrag, snapshot, offsets);
  };

  const invalidateDragCache = () => {
    headerRects.clear();
    cachedThreshold = null;
    refreshActiveDragSnapshots({ fromScroll: false });
  };

  const onStripScroll = () => {
    headerRects.clear();
    refreshActiveDragSnapshots({ fromScroll: true });
  };

  const isZiaActive = () =>
    Boolean(doc.documentElement?.getAttribute?.("data-zao-zia") === "true");

  const isZiaDrivingZenFolder = (folder) =>
    Boolean(
      folder &&
      (tagOf(folder) === "zen-folder" || folder.isZenFolder) &&
      doc.documentElement?.hasAttribute?.("zia-dragging-tab"),
    );

  const service = win.gBrowser.tabContainer.tabDragAndDrop;
  const nativeStart = service?.startTabDrag;
  const start = function (event, tab, options = {}, ...rest) {
    invalidateDragCache();
    const draggedFolder = resolveDraggedFolder(tab);

    if (!draggedFolder) {
      return nativeStart.call(this, event, tab, options, ...rest);
    }

    // If Zia's own drag engine already claimed this native zen-folder (zia-dragging-tab),
    // yield visual transforms to Zia so both engines never fight; keep anti-nesting active.
    if (isZiaDrivingZenFolder(draggedFolder)) {
      return nativeStart.call(this, event, tab, options, ...rest);
    }

    cancelLandingAnimation(draggedFolder);

    // Collapse expanded folders synchronously BEFORE nativeStart & measurements
    // so both native Zen and our sibling-shift preview treat it as a compact row.
    const wasExpanded = collapseFolderForDrag(draggedFolder);

    let result;
    try {
      // Disarm Zen's macOS landing hide (our live real-element drag + landing WAAPI own tracking).
      result = nativeStart.call(this, event, tab, { ...options, armLanding: false }, ...rest);
    } catch (err) {
      restoreFolderAfterDrag(draggedFolder, wasExpanded);
      throw err;
    }

    // Prevent Zen's native dragover/drop from fighting our auto-collapse/re-expand.
    if (tab?._dragData) {
      tab._dragData.expandGroupOnDrop = false;
    }

    // Replace Zen's OS drag image with a 1x1 transparent canvas so ONLY the real
    // lifted folder card moves with the cursor (zero OS double-vision).
    suppressNativeOsDragImage(this, event);

    // Begin in-place real-element drag & live sibling shifts AFTER nativeStart succeeds.
    beginFolderDrag(draggedFolder, event, { wasExpanded });
    return result;
  };
  if (nativeStart) service.startTabDrag = start;

  const nativeOver = service?.handle_dragover;
  const over = function (event, ...args) {
    const result = nativeOver.call(this, event, ...args);
    const dragged = getDraggedFromEvent(event);
    const draggingFolder = isDraggedFolderPayload(dragged);
    const draggedFolder = draggingFolder ? getDraggedFolderNode(dragged) : null;

    if (draggingFolder) {
      const data = dragged?._dragData;
      const draggedPinned = isFolderPinned(draggedFolder);
      const targetCrossSection = Boolean(event?.target && isCrossSectionNode(draggedPinned, event.target));

      if (activeDrag) {
        if (event && event === lastHandledDragEvent) {
          // Document capture already applied shifts for this event; just ensure nativeOver didn't clear them.
          ensureActiveDragTransforms(activeDrag);
        } else {
          updateFolderDragPreview(event);
        }
      }

      try {
        // Never allow native folder-hover lid highlights or drop-into attributes during folder drags.
        win.gZenFolders?.highlightGroupOnDragOver?.(null);
        win.gBrowser.tabContainer.removeAttribute("movingtab-addToGroup");
        win.gBrowser.tabContainer.removeAttribute("movingtab-group");

        const hasLiveSlot = Boolean(
          !targetCrossSection &&
          activeDrag &&
          !activeDrag.leftStrip &&
          activeDrag.sawDragOver &&
          activeDrag.activeSnapshot?.items?.length &&
          activeDrag.lastTargetIndex >= 0,
        );

        if (targetCrossSection) {
          if (data) {
            data.dropElement = null;
            data.dropBefore = undefined;
            data.shouldDropIntoCollapsedTabGroup = false;
            data.shouldCreateGroupOnDrop = false;
            data.expandGroupOnDrop = false;
          }
          this.clearDragOverVisuals?.();
        } else if (hasLiveSlot) {
          const slotPlacement = syncDropDataFromSlot(data, activeDrag.activeSnapshot, activeDrag.lastTargetIndex);
          this.clearDragOverVisuals?.();
          if (!isZiaActive() && slotPlacement.dropElement && slotPlacement.indicatorPos) {
            this._placeDropIndicator?.(slotPlacement.indicatorPos);
          }
        } else {
          const sanitized = sanitizeFolderDropData(data, draggedFolder, event);
          if (sanitized) {
            this.clearDragOverVisuals?.();
            if (!sanitized.crossSectionBlocked && sanitized.bounds?.height) {
              this._placeDropIndicator?.({
                left: sanitized.bounds.left + 2,
                width: Math.max(0, sanitized.bounds.width - 4),
                top: sanitized.before ? sanitized.bounds.top : sanitized.bounds.bottom,
              });
            }
          }
        }
      } catch {
        /* Older Zen versions retain their own native targeting. */
      }
      return result;
    }

    // Normal tab drag: preserve edge-reorder on managed tab-group headers while
    // leaving center drop-into-folder completely untouched.
    const edgeHeaderTarget = event.target?.closest?.(`.tab-group-label-container[${ATTR_EDGE_REORDER}]`);
    if (!this._splitDropReady && managed(edgeHeaderTarget?.closest?.("tab-group"))) {
      try {
        const data = dragged?._dragData;
        const moving = dragged?.group || dragged;
        const group = edgeHeaderTarget.closest("tab-group");
        if (
          data &&
          group &&
          moving !== group &&
          !moving?.contains?.(group) &&
          Boolean(dragged.pinned) === Boolean(group.labelElement?.pinned ?? group.pinned)
        ) {
          const rect = getHeaderRect(groupHeader(group)) || group.getBoundingClientRect?.();
          if (rect?.height) {
            const before = event.clientY < rect.top + rect.height / 2;
            data.dropElement = group;
            data.dropBefore = before;
            data.animDropElementIndex = (group.labelElement?.elementIndex ?? 0) + (before ? 0 : 1);
            data.shouldCreateGroupOnDrop = false;
            data.shouldDropIntoCollapsedTabGroup = false;
            this.clearDragOverVisuals?.();
            if (!isZiaActive()) {
              this._placeDropIndicator?.({
                left: rect.left + 2,
                width: Math.max(0, rect.width - 4),
                top: before ? rect.top : rect.bottom,
              });
            }
            win.gBrowser.tabContainer.removeAttribute("movingtab-addToGroup");
          }
        }
      } catch {
        /* Older Zen versions retain their own native targeting. */
      }
    }
    return result;
  };
  if (nativeOver) service.handle_dragover = over;

  const nativeDropTransition = service?.handle_drop_transition;
  const dropTransition = function (...args) {
    if (suppressNativeDropTransition) return;
    return nativeDropTransition.call(this, ...args);
  };
  if (nativeDropTransition) service.handle_drop_transition = dropTransition;

  const nativeDrop = service?.handle_drop;
  const drop = function (event, ...args) {
    const dragged = getDraggedFromEvent(event);
    const draggingFolder = isDraggedFolderPayload(dragged);
    const draggedFolder = draggingFolder ? getDraggedFolderNode(dragged) : null;
    const originContainerBeforeDrop = activeDrag?.originContainer || draggedFolder?.parentElement || null;

    let intendedOuterFolder = null;
    let intendedDropBefore = false;
    let releaseVisualTop = null;

    if (draggingFolder && draggedFolder) {
      // Compute placement BEFORE clearing sibling shifts so live WYSIWYG gap / shifted
      // rects match where the user released the mouse (prevents drop flip & Zen shift drift!).
      const data = dragged?._dragData;
      const draggedPinned = isFolderPinned(draggedFolder);
      const targetCrossSection = Boolean(event?.target && isCrossSectionNode(draggedPinned, event.target));
      const hasLiveSlot = Boolean(
        !targetCrossSection &&
        activeDrag &&
        !activeDrag.leftStrip &&
        activeDrag.sawDragOver &&
        activeDrag.activeSnapshot?.items?.length &&
        activeDrag.lastTargetIndex >= 0,
      );

      if (targetCrossSection) {
        if (data) {
          data.dropElement = null;
          data.dropBefore = undefined;
          data.shouldDropIntoCollapsedTabGroup = false;
          data.shouldCreateGroupOnDrop = false;
          data.expandGroupOnDrop = false;
        }
      } else if (hasLiveSlot) {
        const slotPlacement = syncDropDataFromSlot(data, activeDrag.activeSnapshot, activeDrag.lastTargetIndex);
        intendedOuterFolder = slotPlacement.dropElement ? findOutermostFolder(slotPlacement.dropElement) : null;
        intendedDropBefore = Boolean(slotPlacement.dropBefore);
      } else if (data) {
        const sanitized = sanitizeFolderDropData(data, draggedFolder, event);
        if (sanitized && !sanitized.crossSectionBlocked) {
          intendedOuterFolder = sanitized.outerFolder;
          intendedDropBefore = sanitized.before;
        } else if (!sanitized?.crossSectionBlocked) {
          intendedOuterFolder = findOutermostFolder(data.dropElement) || findOutermostFolder(event?.target);
          intendedDropBefore = Boolean(data.dropBefore);
        }
      } else if (event?.target) {
        const targetOuter = findOutermostFolder(event.target);
        if (
          targetOuter &&
          targetOuter !== draggedFolder &&
          isFolderPinned(targetOuter) === draggedPinned
        ) {
          intendedOuterFolder = targetOuter;
          intendedDropBefore = getFolderReorderPlacement(targetOuter, event, false).before;
        }
      }

      if (activeDrag) {
        releaseVisualTop = Number.isFinite(activeDrag.lastVisualTop)
          ? activeDrag.lastVisualTop
          : activeDrag.dragTarget?.getBoundingClientRect?.()?.top ?? null;
        // Clear sibling shifts & dragged inline lift transform before nativeDrop performs DOM moves.
        clearShiftedNodes(activeDrag.shiftedNodes, { immediate: true });
        restoreDraggedVisuals(activeDrag);
      }
    }

    let result;
    let dropSucceeded = false;
    const prevSuppress = suppressNativeDropTransition;
    if (draggingFolder) suppressNativeDropTransition = true;
    try {
      result = nativeDrop.call(this, event, ...args);
      dropSucceeded = true;
      if (draggingFolder && draggedFolder?.isConnected) {
        // Post-drop hard safety net: if nativeDrop STILL nested the dragged folder
        // inside any outer tab-group or zen-folder, immediately eject it cleanly
        // (next to same-section outer folder, or back to its own valid root container
        // if landed inside a cross-section pinned/unpinned outer folder).
        const landedOuter = findOutermostFolder(draggedFolder.parentElement);
        if (landedOuter && landedOuter !== draggedFolder && !draggedFolder.contains?.(landedOuter)) {
          const crossSection = isFolderPinned(draggedFolder) !== isFolderPinned(landedOuter);
          const before =
            intendedOuterFolder === landedOuter
              ? intendedDropBefore
              : getFolderReorderPlacement(landedOuter, event, intendedDropBefore).before;
          relocateFolderOutside(draggedFolder, landedOuter, {
            win,
            before,
            crossSection,
            fallbackContainer: originContainerBeforeDrop,
          });
        } else {
          draggedFolder.removeAttribute?.("data-atg-parent-id");
          draggedFolder.removeAttribute?.("data-zao-parent-id");
        }
        clearZenLandingVisibility(this, draggedFolder);
      }
    } finally {
      suppressNativeDropTransition = prevSuppress;
      onDragEndOrDrop({ animateLanding: draggingFolder && dropSucceeded, releaseVisualTop });
    }
    return result;
  };
  if (nativeDrop) service.handle_drop = drop;

  const prepare = (root) => {
    const groups = root.matches?.("tab-group") ? [root] : root.querySelectorAll?.("tab-group") || [];
    for (const group of groups) {
      if (!managed(group)) continue;
      const header = group.labelContainerElement || group.querySelector(":scope > .tab-group-label-container");
      if (!header || headers.has(header)) continue;
      headers.set(header, header.classList.contains("zen-drop-target"));
      header.classList.add("zen-drop-target");
    }
  };

  const pruneNode = (root) => {
    if (!root || root.nodeType !== 1) return;
    if (headers.has(root)) {
      headers.delete(root);
      headerRects.delete(root);
    }
    const nested = root.querySelectorAll?.(".tab-group-label-container");
    if (nested) {
      for (const header of nested) {
        headers.delete(header);
        headerRects.delete(header);
      }
    }
  };

  const restore = () => {
    if (edgeHeader?.isConnected && edgeHeaderHadDropTarget) {
      edgeHeader.classList.add("zen-drop-target");
    }
    edgeHeader?.removeAttribute(ATTR_EDGE_REORDER);
    edgeHeader = null;
    edgeHeaderHadDropTarget = false;
  };

  const tabContainer = win.gBrowser.tabContainer;

  const onDragLeave = (event) => {
    const related = event.relatedTarget;
    if (!edgeHeader?.contains?.(related)) {
      restore();
    }
    if (autoExpandGroup && !autoExpandGroup.contains?.(related)) {
      cancelAutoExpand();
    }
    if (activeDrag) {
      if (related && containsComposed(tabContainer, related)) {
        return;
      }
      // Gecko frequently fires inner-boundary / Shadow-DOM dragleave with relatedTarget=null
      // while crossing 4px gaps between folders. Ignore it whenever pointer coords are still
      // inside the sidebar rect so siblings never snap back to 0px mid-drag!
      if (!related) {
        const pointer = getPointerCoords(event);
        const sidebarRect = getSidebarRect();
        if (sidebarRect && isPointInRect(sidebarRect, pointer.x, pointer.y)) {
          return;
        }
      }
      stopAutoScroll(activeDrag);
      cancelAutoExpand();
      if (activeDrag.activeSnapshot) {
        const zeros = new Array(activeDrag.activeSnapshot.items.length).fill(0);
        applySiblingOffsets(activeDrag, activeDrag.activeSnapshot, zeros);
      }
      activeDrag.lastTargetIndex = activeDrag.activeSnapshot?.originIndex ?? -1;
      activeDrag.leftStrip = true;
      const stillInsideWindow = Boolean(related && containsComposed(doc.documentElement, related));
      if (activeDrag.dragTarget) {
        setStyleProp(activeDrag.dragTarget, "opacity", stillInsideWindow ? "0.85" : "0", "important");
      }
    }
  };

  const onDragEndOrDrop = ({ animateLanding = true, releaseVisualTop = null } = {}) => {
    cancelAutoExpand();
    restore();
    endFolderDrag({ immediate: true, animateLanding, releaseVisualTop });
    invalidateDragCache();
  };

  const onDropOrEndEvent = () => {
    const releaseVisualTop = activeDrag?.lastVisualTop ?? null;
    onDragEndOrDrop({ animateLanding: Boolean(activeDrag), releaseVisualTop });
  };

  const onDragStart = (event) => {
    invalidateDragCache();
    if (!nativeStart) {
      const draggedFolder = resolveDraggedFolder(event?.target);
      if (draggedFolder) {
        suppressNativeOsDragImage(null, event);
        beginFolderDrag(draggedFolder, event);
      }
    }
  };

  const onDragOver = (event) => {
    const types = [...(event.dataTransfer?.types || [])];
    const hasTabPayload = types.some((type) => TAB_DRAG_TYPES.includes(type));
    const dragged = hasTabPayload ? getDraggedFromEvent(event) : null;
    const draggingFolder = Boolean(activeDrag || isDraggedFolderPayload(dragged));
    if (!hasTabPayload && !draggingFolder) return;

    const header = event.target?.closest?.(".tab-group-label-container");
    const hoverFolder = header?.closest?.("tab-group, zen-folder") || null;

    if (draggingFolder) {
      const draggedFolder = getDraggedFolderNode(dragged);
      if (
        header &&
        hoverFolder &&
        isDraggableFolder(hoverFolder) &&
        hoverFolder !== draggedFolder &&
        !draggedFolder?.contains?.(hoverFolder)
      ) {
        if (edgeHeader && edgeHeader !== header) restore();
        if (edgeHeader !== header) {
          edgeHeaderHadDropTarget = header.classList.contains("zen-drop-target");
        }
        // Folders NEVER drop into any folder (neither tab-group nor zen-folder).
        header.classList.toggle("zen-drop-target", false);
        header.toggleAttribute(ATTR_EDGE_REORDER, true);
        edgeHeader = header;
      } else if (edgeHeader && !edgeHeader.contains?.(event.target)) {
        restore();
      }
    } else if (hasTabPayload) {
      const group = header?.closest?.("tab-group");
      if (!managed(group)) {
        restore();
      } else {
        if (edgeHeader && edgeHeader !== header) restore();
        const rect = getHeaderRect(header);
        if (rect?.height) {
          const threshold = getEdgeThreshold();
          const overlap = (event.clientY - rect.top) / rect.height;
          const count = group.childGroupsAndTabs?.length || 0;
          const edge = overlap < threshold || (overlap > 1 - threshold && (group.collapsed || count < 2));
          if (edge && edgeHeader !== header) {
            edgeHeaderHadDropTarget = true;
          }
          header.classList.toggle("zen-drop-target", !edge);
          header.toggleAttribute(ATTR_EDGE_REORDER, edge);
          edgeHeader = edge ? header : null;
          if (!edge) edgeHeaderHadDropTarget = false;
        }
      }
    }

    updateAutoExpandHover(header, hoverFolder, Boolean(header?.hasAttribute?.(ATTR_EDGE_REORDER)), draggingFolder);

    if (activeDrag) {
      updateFolderDragPreview(event);
    }
    // No preventDefault or stopPropagation: Zen decides.
  };

  const observer = new win.MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (node.nodeType === 1 && !isSidebarCopy(node)) prepare(node);
      }
      for (const node of mutation.removedNodes) {
        if (node.nodeType === 1) pruneNode(node);
      }
    }
  });

  prepare(doc);
  observer.observe(tabContainer, { childList: true, subtree: true });
  doc.addEventListener("dragstart", onDragStart, true);
  doc.addEventListener("dragover", onDragOver, true);
  doc.addEventListener("dragleave", onDragLeave, true);
  // Listen to drop in bubble phase so service.handle_drop runs first (preserving
  // activeDrag for pre/post-drop anti-nesting guards and re-expanding at the new slot).
  doc.addEventListener("drop", onDropOrEndEvent, false);
  doc.addEventListener("dragend", onDropOrEndEvent, true);
  tabContainer.addEventListener("scroll", onStripScroll, { capture: true, passive: true });
  win.addEventListener("resize", invalidateDragCache, { passive: true });

  win._zaoGroupDrag = {
    headers,
    headerRects,
    observer,
    tabContainer,
    onDragStart,
    onDragOver,
    onDragLeave,
    onDragEndOrDrop,
    onDropOrEndEvent,
    onStripScroll,
    invalidateDragCache,
    restore,
    endFolderDrag,
    cancelAllLandingAnimations,
    getStyleEl: () => styleEl,
    getActiveDrag: () => activeDrag,
    getActiveLandingAnims: () => activeLandingAnims,
    service,
    nativeStart,
    start,
    nativeOver,
    over,
    nativeDrop,
    drop,
    nativeDropTransition,
    dropTransition,
  };
};

export const teardownGroupDrag = (win = globalThis.window) => {
  const state = win?._zaoGroupDrag;
  if (!state) return;
  state.endFolderDrag?.({ immediate: true, animateLanding: false });
  state.cancelAllLandingAnimations?.();
  state.restore();
  state.invalidateDragCache();
  state.observer.disconnect();
  win.document.removeEventListener("dragstart", state.onDragStart, true);
  win.document.removeEventListener("dragover", state.onDragOver, true);
  win.document.removeEventListener("dragleave", state.onDragLeave, true);
  win.document.removeEventListener("drop", state.onDropOrEndEvent, false);
  win.document.removeEventListener("dragend", state.onDropOrEndEvent, true);
  state.tabContainer?.removeEventListener("scroll", state.onStripScroll || state.invalidateDragCache, true);
  win.removeEventListener("resize", state.invalidateDragCache);
  const styleEl = state.getStyleEl?.() || win.document.getElementById?.(STYLE_ID);
  try {
    styleEl?.remove?.();
  } catch {}
  for (const [header, originallyTarget] of state.headers) {
    if (!originallyTarget) header.classList.remove("zen-drop-target");
  }
  if (state.service?.startTabDrag === state.start) state.service.startTabDrag = state.nativeStart;
  if (state.service?.handle_dragover === state.over) state.service.handle_dragover = state.nativeOver;
  if (state.service?.handle_drop === state.drop) state.service.handle_drop = state.nativeDrop;
  if (state.service?.handle_drop_transition === state.dropTransition) {
    state.service.handle_drop_transition = state.nativeDropTransition;
  }
  delete win._zaoGroupDrag;
};
