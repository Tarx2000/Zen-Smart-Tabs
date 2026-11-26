import test from "node:test";
import assert from "node:assert/strict";
import {
  ATTR_DRAG_COLLAPSE,
  AUTO_EXPAND_DELAY_MS,
  computeEdgeScrollVelocity,
  computeSiblingShifts,
  findOutermostFolder,
  resolveTargetIndex,
  setupGroupDrag,
  teardownGroupDrag,
} from "../modules/group-drag.mjs";
import { nestGroupUnder, setupFolderSync, teardownFolderSync } from "../modules/folder-sync.mjs";

// Minimal DOM harness supporting classList, attributes, style, selector matching,
// getBoundingClientRect, insertBefore/before/after, and capture/bubble event dispatch.
const createDragDom = () => {
  const listeners = new Map();

  const makeStyle = () => {
    const props = new Map();
    return {
      setProperty(name, value, priority = "") {
        props.set(name, { value: String(value), priority: String(priority || "") });
      },
      getPropertyValue(name) {
        return props.get(name)?.value || "";
      },
      getPropertyPriority(name) {
        return props.get(name)?.priority || "";
      },
      removeProperty(name) {
        const prev = props.get(name)?.value || "";
        props.delete(name);
        return prev;
      },
      get transform() {
        return props.get("transform")?.value || "";
      },
      set transform(v) {
        if (!v) props.delete("transform");
        else props.set("transform", { value: String(v), priority: "" });
      },
      get visibility() {
        return props.get("visibility")?.value || "";
      },
      set visibility(v) {
        if (!v) props.delete("visibility");
        else props.set("visibility", { value: String(v), priority: "" });
      },
      _map: props,
    };
  };

  const matchesSingle = (el, sel) => {
    const s = sel.trim();
    if (!s) return false;
    const cleaned = s.replace(/^:scope\s*>\s*/, "");
    const parts = cleaned.match(/([a-zA-Z0-9_-]+|\.[a-zA-Z0-9_-]+|\[[^\]]+\])/g) || [];
    if (parts.length === 0) return false;
    for (const part of parts) {
      if (part.startsWith(".")) {
        if (!el.classList.contains(part.slice(1))) return false;
      } else if (part.startsWith("[")) {
        const inner = part.slice(1, -1);
        const eq = inner.indexOf("=");
        if (eq === -1) {
          if (!el.hasAttribute(inner)) return false;
        } else {
          const k = inner.slice(0, eq).trim();
          const v = inner.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
          if (el.getAttribute(k) !== v) return false;
        }
      } else {
        if (el.localName !== part.toLowerCase()) return false;
      }
    }
    return true;
  };

  const matchesSelector = (el, selector) =>
    String(selector || "")
      .split(",")
      .some((part) => matchesSingle(el, part));

  const setConnectedRecursive = (node, val) => {
    node.isConnected = val;
    for (const c of node.children) setConnectedRecursive(c, val);
  };

  const makeEl = (tag) => {
    const attrs = new Map();
    const classes = new Set();
    const style = makeStyle();
    const elListeners = new Map();

    const el = {
      nodeType: 1,
      localName: tag.toLowerCase(),
      tagName: tag.toUpperCase(),
      parentElement: null,
      children: [],
      isConnected: false,
      hidden: false,
      style,
      _rect: { left: 0, top: 0, width: 200, height: 36, right: 200, bottom: 36 },
      _computed: { display: "flex", visibility: "visible", colorScheme: "dark" },
      textContent: "",
      get id() {
        return attrs.get("id") || "";
      },
      set id(v) {
        attrs.set("id", String(v));
      },
      get nextSibling() {
        if (!el.parentElement) return null;
        const idx = el.parentElement.children.indexOf(el);
        return idx >= 0 ? el.parentElement.children[idx + 1] || null : null;
      },
      get className() {
        return [...classes].join(" ");
      },
      set className(v) {
        classes.clear();
        for (const c of String(v || "").split(/\s+/).filter(Boolean)) classes.add(c);
      },
      classList: {
        add(...cs) {
          for (const c of cs) classes.add(c);
        },
        remove(...cs) {
          for (const c of cs) classes.delete(c);
        },
        contains(c) {
          return classes.has(c);
        },
        toggle(c, force) {
          const next = force === undefined ? !classes.has(c) : Boolean(force);
          if (next) classes.add(c);
          else classes.delete(c);
          return next;
        },
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      hasAttribute(k) {
        return attrs.has(k);
      },
      removeAttribute(k) {
        attrs.delete(k);
      },
      toggleAttribute(k, force) {
        const next = force === undefined ? !attrs.has(k) : Boolean(force);
        if (next) attrs.set(k, "");
        else attrs.delete(k);
        return next;
      },
      appendChild(child) {
        if (child.parentElement) {
          const idx = child.parentElement.children.indexOf(child);
          if (idx !== -1) child.parentElement.children.splice(idx, 1);
        }
        child.parentElement = el;
        el.children.push(child);
        setConnectedRecursive(child, el.isConnected);
        return child;
      },
      insertBefore(child, ref) {
        if (child.parentElement) {
          const oldIdx = child.parentElement.children.indexOf(child);
          if (oldIdx !== -1) child.parentElement.children.splice(oldIdx, 1);
        }
        child.parentElement = el;
        if (!ref) {
          el.children.push(child);
        } else {
          const idx = el.children.indexOf(ref);
          if (idx === -1) el.children.push(child);
          else el.children.splice(idx, 0, child);
        }
        setConnectedRecursive(child, el.isConnected);
        return child;
      },
      before(node) {
        if (!el.parentElement) return;
        el.parentElement.insertBefore(node, el);
      },
      after(node) {
        if (!el.parentElement) return;
        el.parentElement.insertBefore(node, el.nextSibling);
      },
      remove() {
        if (!el.parentElement) return;
        const idx = el.parentElement.children.indexOf(el);
        if (idx !== -1) el.parentElement.children.splice(idx, 1);
        el.parentElement = null;
        setConnectedRecursive(el, false);
      },
      contains(other) {
        let cur = other;
        while (cur) {
          if (cur === el) return true;
          cur = cur.parentElement;
        }
        return false;
      },
      matches(sel) {
        return matchesSelector(el, sel);
      },
      closest(sel) {
        let cur = el;
        while (cur) {
          if (matchesSelector(cur, sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      querySelector(sel) {
        return el.querySelectorAll(sel)[0] || null;
      },
      querySelectorAll(sel) {
        const out = [];
        const directOnly = String(sel).trim().startsWith(":scope >");
        const walk = (node, depth) => {
          for (const c of node.children) {
            if (matchesSelector(c, sel)) out.push(c);
            if (!directOnly || depth === 0) {
              if (!directOnly) walk(c, depth + 1);
            }
          }
        };
        walk(el, 0);
        return out;
      },
      getBoundingClientRect() {
        return { ...el._rect };
      },
      cloneNode() {
        const clone = makeEl(el.localName);
        clone.className = el.className;
        clone.textContent = el.textContent;
        for (const [k, v] of attrs.entries()) clone.setAttribute(k, v);
        return clone;
      },
      addEventListener(type, fn) {
        if (!elListeners.has(type)) elListeners.set(type, new Set());
        elListeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        elListeners.get(type)?.delete(fn);
      },
    };
    return el;
  };

  const documentElement = makeEl("html");
  documentElement.isConnected = true;
  const head = makeEl("head");
  const body = makeEl("body");
  documentElement.appendChild(head);
  documentElement.appendChild(body);

  const doc = {
    documentElement,
    head,
    body,
    createElement: makeEl,
    createElementNS: (_ns, tag) => makeEl(tag),
    getElementById(id) {
      const walk = (node) => {
        if (node.id === id) return node;
        for (const c of node.children) {
          const hit = walk(c);
          if (hit) return hit;
        }
        return null;
      };
      return walk(documentElement);
    },
    querySelector: (sel) => documentElement.querySelector(sel),
    querySelectorAll: (sel) => documentElement.querySelectorAll(sel),
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      for (const fn of [...(listeners.get(event.type) || [])]) fn(event);
    },
  };

  return { doc, makeEl };
};

const makeFolder = (
  makeEl,
  {
    id = "",
    label,
    top,
    height = 36,
    headerHeight = 36,
    collapsed = true,
    tag = "tab-group",
    tabCount = 2,
    display = "flex",
    withSvg = true,
    onCollapseChange = null,
  },
) => {
  const group = makeEl(tag);
  if (id) group.id = id;
  group.setAttribute("label", label);
  group.label = label;
  let isCollapsed = Boolean(collapsed);
  if (isCollapsed) group.setAttribute("collapsed", "true");
  group.setAttribute("data-zao-tab-count", String(tabCount));

  const headerH = Math.min(height, headerHeight);
  const expandedHeight = Math.max(height, headerH);

  const header = makeEl("div");
  header.classList.add("tab-group-label-container");
  if (tag === "zen-folder") header.classList.add("zen-drop-target");
  header._rect = { left: 8, top, width: 220, height: headerH, right: 228, bottom: top + headerH };

  if (withSvg) {
    const iconWrap = makeEl("div");
    iconWrap.classList.add("tab-group-folder-icon");
    const svg = makeEl("svg");
    svg.setAttribute("state", isCollapsed ? "close" : "open");
    svg.setAttribute("active", "false");
    iconWrap.appendChild(svg);
    header.appendChild(iconWrap);
  }

  const labelEl = makeEl("label");
  labelEl.classList.add("tab-group-label");
  labelEl.textContent = label;
  labelEl.group = group;
  labelEl.pinned = tag === "zen-folder";
  labelEl.elementIndex = Math.round(top / 36);
  header.appendChild(labelEl);

  const container = makeEl("div");
  container.classList.add("tab-group-container");

  const syncRects = () => {
    const curHeight = isCollapsed ? headerH : expandedHeight;
    group._rect = display === "contents"
      ? { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }
      : { left: 8, top, width: 220, height: curHeight, right: 228, bottom: top + curHeight };
    container._rect = isCollapsed
      ? { left: 8, top: top + headerH, width: 220, height: 0, right: 228, bottom: top + headerH }
      : { left: 8, top: top + headerH, width: 220, height: Math.max(0, curHeight - headerH), right: 228, bottom: top + curHeight };
  };
  syncRects();

  Object.defineProperty(group, "collapsed", {
    get() {
      return isCollapsed;
    },
    set(val) {
      const next = Boolean(val);
      const changed = next !== isCollapsed;
      isCollapsed = next;
      if (isCollapsed) group.setAttribute("collapsed", "true");
      else group.removeAttribute("collapsed");
      syncRects();
      if (changed && typeof onCollapseChange === "function") {
        onCollapseChange(next, group);
      }
    },
    configurable: true,
    enumerable: true,
  });

  group._computed = {
    display,
    visibility: "visible",
    colorScheme: "dark",
    color: "rgb(240, 244, 248)",
    getPropertyValue: (p) => {
      if (p === "--tab-group-color" || p === "--atg-folder-tint") return "rgb(59, 130, 246)";
      if (p === "--zen-folder-front-bgcolor") return "rgb(96, 165, 250)";
      if (p === "--zen-folder-behind-bgcolor") return "rgb(37, 99, 235)";
      if (p === "--zen-folder-stroke") return "rgb(219, 234, 254)";
      if (p === "--border-radius-medium") return "14px";
      if (p === "--tab-text-color-selected") return "var(--tab-text-colorr)";
      if (p === "--tab-box-shadow-selected") return "none";
      return "";
    },
  };

  group.appendChild(header);
  group.appendChild(container);
  group.labelContainerElement = header;
  group.labelElement = labelEl;
  group.groupContainer = container;
  if (tag === "zen-folder") {
    group.isZenFolder = true;
    group.pinned = true;
  } else {
    group.pinned = false;
  }
  return { group, header, labelEl, container, syncRects };
};

const makeTab = (makeEl, { label, top, height = 36, group = null, pinned = false }) => {
  const tab = makeEl("tab");
  tab.setAttribute("label", label);
  tab.pinned = pinned;
  if (group) tab.group = group;
  tab._rect = { left: 8, top, width: 220, height, right: 228, bottom: top + height };
  return tab;
};

// ─── 1. Pure shift, target-index & outermost-folder math ─────────────────────

test("computeSiblingShifts: shifts siblings symmetrically up, down, and in foreign containers", () => {
  assert.deepEqual(
    computeSiblingShifts({ count: 5, originIndex: 1, targetIndex: 3, shiftHeight: 40 }),
    [0, 0, -40, -40, 0],
  );
  assert.deepEqual(
    computeSiblingShifts({ count: 5, originIndex: 3, targetIndex: 1, shiftHeight: 40 }),
    [0, 40, 40, 0, 0],
  );
  assert.deepEqual(
    computeSiblingShifts({ count: 4, originIndex: 2, targetIndex: 2, shiftHeight: 36 }),
    [0, 0, 0, 0],
  );
  assert.deepEqual(
    computeSiblingShifts({ count: 3, originIndex: -1, targetIndex: 1, shiftHeight: 36 }),
    [0, 36, 36],
  );
});

test("resolveTargetIndex: midpoint scanning, edge-reorder targeting, and drop-into suppression", () => {
  const items = [
    { el: { id: "a" }, midY: 18 },
    { el: { id: "dragged" }, midY: 54 },
    { el: { id: "b" }, midY: 90 },
    { el: { id: "c" }, midY: 126 },
  ];
  assert.equal(resolveTargetIndex({ items, originIndex: 1, clientY: 10 }), 0);
  assert.equal(resolveTargetIndex({ items, originIndex: 1, clientY: 50 }), 1);
  assert.equal(resolveTargetIndex({ items, originIndex: 1, clientY: 95 }), 2);
  assert.equal(resolveTargetIndex({ items, originIndex: 1, clientY: 140 }), 3);
  assert.equal(resolveTargetIndex({ items, originIndex: 1, clientY: 95, dropIntoTarget: true }), 1);
  assert.equal(
    resolveTargetIndex({ items, originIndex: 1, clientY: 110, edgeTarget: { el: items[3].el, before: true } }),
    2,
  );
  assert.equal(
    resolveTargetIndex({ items, originIndex: 1, clientY: 140, edgeTarget: { el: items[3].el, before: false } }),
    3,
  );
});

test("findOutermostFolder resolves nested tabs, labels, split-views, and sub-folders to top-level folder", () => {
  const { makeEl } = createDragDom();
  const strip = makeEl("div");
  const outer = makeFolder(makeEl, { id: "outer", label: "Outer", top: 0, height: 108, collapsed: false });
  const inner = makeFolder(makeEl, { id: "inner", label: "Inner", top: 36, height: 72, collapsed: false });
  const childTab = makeTab(makeEl, { label: "Nested Tab", top: 72, group: inner.group });
  const looseTab = makeTab(makeEl, { label: "Loose", top: 108 });
  const split = makeFolder(makeEl, { id: "split", label: "Split", top: 144, height: 36, collapsed: false });
  split.group.setAttribute("split-view-group", "true");
  const splitTab = makeTab(makeEl, { label: "Split Tab", top: 144, group: split.group });

  inner.container.appendChild(childTab);
  outer.container.appendChild(inner.group);
  split.container.appendChild(splitTab);
  strip.appendChild(outer.group);
  strip.appendChild(looseTab);
  strip.appendChild(split.group);

  assert.equal(findOutermostFolder(childTab), outer.group);
  assert.equal(findOutermostFolder(inner.labelEl), outer.group);
  assert.equal(findOutermostFolder(outer.labelEl), outer.group);
  assert.equal(findOutermostFolder(looseTab), null);
  assert.equal(findOutermostFolder(splitTab), null, "standalone split-view is not a folder");
});

// ─── 2. Visible active-glow preview, zero old-slot ghost, zero double-vision ─

test("folder drag preview: visible active-glow floating preview, 1x1 transparent OS drag image, zero old-slot ghost, sibling shift, and clean drop reset", () => {
  const { doc, makeEl } = createDragDom();
  const tabContainer = makeEl("div");
  const ws = makeEl("zen-workspace");
  const strip = makeEl("div");

  const tab0 = makeTab(makeEl, { label: "Tab 0", top: 0, height: 36 });
  const f1 = makeFolder(makeEl, { id: "f1", label: "Work", top: 36, height: 36, collapsed: true, tabCount: 4 });
  const tab2 = makeTab(makeEl, { label: "Tab 2", top: 72, height: 36 });
  const f3 = makeFolder(makeEl, { id: "f3", label: "Docs", top: 108, height: 36, collapsed: true, tabCount: 3 });

  strip.appendChild(tab0);
  strip.appendChild(f1.group);
  strip.appendChild(tab2);
  strip.appendChild(f3.group);
  ws.appendChild(strip);
  tabContainer.appendChild(ws);
  doc.body.appendChild(tabContainer);

  const outsideEl = makeEl("div");
  doc.body.appendChild(outsideEl);

  let nativeStartOptions = null;
  let indicatorPlacement = null;
  let dragImageCalls = [];
  let armLandingCalls = [];
  const tempDragParent = makeEl("div");
  doc.body.appendChild(tempDragParent);

  const service = {
    originalDragImageArgs: [],
    ZenDragAndDropService: {
      armDropLanding(val) {
        armLandingCalls.push(val);
      },
    },
    startTabDrag(_event, _tab, options) {
      nativeStartOptions = options;
      this._tempDragImageParent = tempDragParent;
      this.originalDragImageArgs = [tempDragParent, 10, 10];
    },
    handle_dragover() {},
    handle_drop() {},
    clearDragOverVisuals() {},
    _placeDropIndicator(pos) {
      indicatorPlacement = pos;
    },
  };
  tabContainer.tabDragAndDrop = service;

  class FakeMutationObserver {
    observe() {}
    disconnect() {}
  }

  const win = {
    document: doc,
    MutationObserver: FakeMutationObserver,
    gBrowser: { tabContainer },
    getComputedStyle: (el) => {
      // Simulate real browser CSS: [data-zao-dragging-folder="true"] makes visibility hidden!
      if (el?.getAttribute?.("data-zao-dragging-folder") === "true") {
        return { ...(el._computed || { display: "flex" }), visibility: "hidden" };
      }
      return el._computed || { display: "flex", visibility: "visible", getPropertyValue: () => "" };
    },
    addEventListener() {},
    removeEventListener() {},
  };

  setupGroupDrag(win);
  try {
    // 1. Start dragging collapsed folder f1 -> visible active-glow floating preview,
    // 1x1 transparent OS setDragImage (zero double-vision), old slot hidden (zero ghost).
    const dragData = {};
    f1.labelEl._dragData = dragData;
    service.startTabDrag(
      {
        clientY: 50,
        dataTransfer: {
          setDragImage(el, x, y) {
            dragImageCalls.push({ el, x, y });
          },
        },
      },
      f1.labelEl,
      {},
    );

    assert.equal(f1.group.getAttribute("data-zao-dragging-folder"), "true");
    assert.equal(nativeStartOptions?.armLanding, false, "Disarms Zen macOS drop landing visibility hide");
    assert.equal(tempDragParent.isConnected, false, "Removes stray Zen offscreen drag clone wrapper");
    assert.equal(dragImageCalls.length, 1, "Replaces OS drag image with 1x1 transparent canvas");
    assert.equal(dragImageCalls[0].el.localName, "canvas");
    assert.equal(dragImageCalls[0].el.width, 1);
    assert.equal(dragImageCalls[0].el.height, 1);
    assert.equal(armLandingCalls.at(-1), false);

    // Floating preview MUST exist, be visible, carry folder title + count + closed SVG + theme vars
    const preview = doc.querySelector(".zao-folder-drag-preview");
    assert.ok(preview, "Visible floating preview MUST be mounted while dragging a folder");
    assert.equal(preview.getAttribute("data-zao-animation"), "true");
    assert.equal(preview.style.getPropertyValue("opacity"), "1");
    assert.equal(preview.style.getPropertyValue("--zao-drag-accent"), "rgb(59, 130, 246)");
    assert.equal(preview.style.getPropertyValue("--zen-folder-front-bgcolor"), "rgb(96, 165, 250)");
    assert.equal(preview.style.getPropertyValue("--zao-drag-color"), "rgb(240, 244, 248)");
    assert.equal(preview.style.getPropertyValue("--tab-text-color-selected"), "", "Must not copy IACVT --tab-text-color-selected");
    assert.equal(preview.style.getPropertyValue("--tab-box-shadow-selected"), "", "Must not copy --tab-box-shadow-selected: none");
    assert.equal(preview.querySelector(".zao-folder-drag-preview-label")?.textContent, "Work");
    assert.equal(preview.querySelector(".zao-folder-drag-preview-count")?.textContent, "4");
    const previewSvg = preview.querySelector(".zao-folder-drag-preview-icon")?.querySelector("svg");
    assert.equal(previewSvg?.getAttribute("state"), "close");
    assert.equal(previewSvg?.getAttribute("active"), "false");
    assert.match(preview.style.getPropertyValue("transform"), /translate3d\(8px, 36px, 0\)/);

    const styleText = doc.getElementById("zao-group-drag-styles")?.textContent || "";
    assert.match(styleText, /\[data-zao-dragging-folder="true"\],\s*\[data-zao-dragging-folder="true"\]\s*>\s*\*\s*\{\s*visibility:\s*hidden\s*!important/);
    assert.match(styleText, /--tab-background-color-selected/);
    assert.match(styleText, /box-shadow:/);
    assert.equal(styleText.includes("--tab-text-color-selected"), false, "CSS must avoid Zen's IACVT --tab-text-color-selected typo");
    assert.equal(styleText.includes("--tab-box-shadow-selected"), false, "CSS must avoid --tab-box-shadow-selected: none in comma-separated box-shadow");
    assert.match(styleText, /--tab-dragover-transition/);

    const makeDragOver = (target, clientY) => ({
      type: "dragover",
      target,
      clientY,
      dataTransfer: {
        types: ["application/x-moz-tabbrowser-tab"],
        mozGetDataAt: () => f1.labelEl,
      },
    });

    // 2. Drag down past tab2 (midY = 90) -> preview tracks cursor 1:1 AND tab2 shifts UP by -36px
    const evDown = makeDragOver(tab2, 95);
    doc.dispatchEvent(evDown);
    service.handle_dragover(evDown);
    assert.match(preview.style.getPropertyValue("transform"), /translate3d\(8px, 81px, 0\)/);
    assert.equal(tab2.style.getPropertyValue("transform"), "translate3d(0, -36px, 0)");
    assert.equal(tab2.getAttribute("data-zao-drag-shift"), "true");
    assert.equal(tab0.style.getPropertyValue("transform"), "");
    assert.equal(f3.group.style.getPropertyValue("transform"), "");

    // Refreshing snapshots mid-drag (e.g. on scroll) must keep dragged folder originIndex intact
    // even when getComputedStyle(f1.group).visibility === "hidden"!
    win._zaoGroupDrag.invalidateDragCache();
    assert.equal(win._zaoGroupDrag.getActiveDrag().activeSnapshot.originIndex, 1);

    // 3. Hover center of f3 header (clientY = 126): folders NEVER nest into folders
    const evInto = makeDragOver(f3.labelEl, 126);
    doc.dispatchEvent(evInto);
    service.handle_dragover(evInto);
    assert.equal(f3.header.hasAttribute("data-zao-edge-reorder"), true);
    assert.equal(f3.header.classList.contains("zen-drop-target"), false);
    assert.equal(dragData.shouldDropIntoCollapsedTabGroup, false);
    assert.equal(dragData.shouldCreateGroupOnDrop, false);
    assert.equal(dragData.dropElement, f3.group);
    assert.equal(tab2.style.getPropertyValue("transform"), "translate3d(0, -36px, 0)");

    // 4. Hover bottom edge of f3 header (clientY = 142 -> reorder after f3) -> tab2 & f3 shift UP by -36px
    const evEdge = makeDragOver(f3.labelEl, 142);
    doc.dispatchEvent(evEdge);
    service.handle_dragover(evEdge);
    assert.equal(f3.header.hasAttribute("data-zao-edge-reorder"), true);
    assert.equal(dragData.dropElement, f3.group);
    assert.equal(dragData.dropBefore, false);
    assert.ok(indicatorPlacement, "Native drop indicator must still be placed on edge-reorder");
    assert.equal(tab2.style.getPropertyValue("transform"), "translate3d(0, -36px, 0)");
    assert.equal(f3.group.style.getPropertyValue("transform"), "translate3d(0, -36px, 0)");

    // 5. Drag UP past tab0 (clientY = 10 < midY 18) -> tab0 shifts DOWN by +36px, tab2 & f3 reset
    const evUp = makeDragOver(tab0, 10);
    doc.dispatchEvent(evUp);
    assert.equal(tab0.style.getPropertyValue("transform"), "translate3d(0, 36px, 0)");
    assert.equal(tab2.style.getPropertyValue("transform"), "");
    assert.equal(f3.group.style.getPropertyValue("transform"), "");

    // 6. dragleave to child inside tabContainer preserves shifts & full opacity
    doc.dispatchEvent({ type: "dragleave", target: tab0, relatedTarget: tab2 });
    assert.equal(tab0.style.getPropertyValue("transform"), "translate3d(0, 36px, 0)");
    assert.equal(preview.style.getPropertyValue("opacity"), "1");

    // 7. dragleave outside tabContainer but still in window relaxes shifts & keeps preview softly visible
    doc.dispatchEvent({ type: "dragleave", target: tab0, relatedTarget: outsideEl });
    assert.equal(tab0.style.getPropertyValue("transform"), "");
    assert.equal(preview.style.getPropertyValue("opacity"), "0.85");

    // 8. dragleave outside window completely (relatedTarget = null) fades preview out
    doc.dispatchEvent({ type: "dragleave", target: tab0, relatedTarget: null });
    assert.equal(preview.style.getPropertyValue("opacity"), "0");

    // 9. Drop cleans up everything immediately (no stuck transforms, preview removed, already-collapsed stays collapsed)
    doc.dispatchEvent({ type: "drop" });
    assert.equal(doc.querySelector(".zao-folder-drag-preview"), null);
    assert.equal(f1.group.hasAttribute("data-zao-dragging-folder"), false);
    assert.equal(f1.group.hasAttribute(ATTR_DRAG_COLLAPSE), false);
    assert.equal(f1.group.collapsed, true, "Already-collapsed folder stays collapsed after drop");
    assert.equal(tab0.hasAttribute("data-zao-drag-shift"), false);
    assert.equal(tab2.hasAttribute("data-zao-drag-shift"), false);
    assert.equal(f3.group.hasAttribute("data-zao-drag-shift"), false);
  } finally {
    teardownGroupDrag(win);
    assert.equal(doc.getElementById("zao-group-drag-styles"), null);
    assert.equal(win._zaoGroupDrag, undefined);
  }
});

// ─── 3. Auto-collapse expanded folder on drag start & auto-re-expand on drop/dragend ─

test("auto-collapse expanded folder (tab-group & zen-folder) on drag start, compact 36px shift, and auto-re-expand with double-fire & abort guards", () => {
  const { doc, makeEl } = createDragDom();
  const tabContainer = makeEl("div");
  const ws = makeEl("zen-workspace");
  const strip = makeEl("div");

  const collapseEvents = [];
  const expanded = makeFolder(makeEl, {
    id: "exp-1",
    label: "Research",
    top: 0,
    height: 108,
    headerHeight: 36,
    collapsed: false,
    tabCount: 3,
    onCollapseChange: (next, g) => {
      collapseEvents.push({ id: g.id, collapsed: next, hasDragCollapseAttr: g.hasAttribute(ATTR_DRAG_COLLAPSE) });
      // Update sibling positions when expanded folder collapses/expands (108px <-> 36px)
      const delta = next ? -72 : 72;
      contentsSibling.header._rect.top += delta;
      contentsSibling.header._rect.bottom += delta;
      zenFolder.group._rect.top += delta;
      zenFolder.group._rect.bottom += delta;
      zenFolder.header._rect.top += delta;
      zenFolder.header._rect.bottom += delta;
    },
  });
  const contentsSibling = makeFolder(makeEl, {
    id: "contents-sib",
    label: "NativeGroup",
    top: 108,
    height: 36,
    collapsed: true,
    display: "contents",
  });
  const zenFolder = makeFolder(makeEl, {
    id: "zen-exp",
    label: "ZenFolder",
    top: 144,
    height: 108,
    headerHeight: 36,
    collapsed: false,
    tag: "zen-folder",
  });
  const zenSibling = makeFolder(makeEl, {
    id: "zen-sib",
    label: "ZenSibling",
    top: 0,
    height: 108,
    headerHeight: 36,
    collapsed: false,
    tag: "zen-folder",
  });
  const zenMid = makeFolder(makeEl, {
    id: "zen-mid",
    label: "ZenMid",
    top: 108,
    height: 36,
    collapsed: true,
    tag: "zen-folder",
    display: "contents",
  });

  const pinnedStrip = makeEl("div");
  pinnedStrip.classList.add("zen-workspace-pinned-tabs-section");
  pinnedStrip.appendChild(zenSibling.group);
  pinnedStrip.appendChild(zenMid.group);
  pinnedStrip.appendChild(zenFolder.group);

  strip.appendChild(expanded.group);
  strip.appendChild(contentsSibling.group);
  ws.appendChild(pinnedStrip);
  ws.appendChild(strip);
  tabContainer.appendChild(ws);
  doc.body.appendChild(tabContainer);

  let shouldThrowStart = false;
  let dontAnimateSeenDuringZenCollapse = null;
  const gZenFolders = {
    _dontAnimateFolder: false,
    highlightGroupOnDragOver() {},
  };

  const service = {
    startTabDrag(_event, tab) {
      if (shouldThrowStart) throw new Error("aborted start");
      tab._dragData = { expandGroupOnDrop: true };
    },
    handle_dragover() {},
    handle_drop(_event) {
      // Simulate Zen's _landDragImageOnElements hiding header until dragend
      expanded.header.style.visibility = "hidden";
      this._landingElements = [expanded.header];
    },
  };
  tabContainer.tabDragAndDrop = service;

  class FakeMutationObserver {
    observe() {}
    disconnect() {}
  }

  const win = {
    document: doc,
    MutationObserver: FakeMutationObserver,
    gBrowser: { tabContainer },
    gZenFolders,
    gReduceMotion: false,
    getComputedStyle: (el) => el._computed || { display: "flex", visibility: "visible", getPropertyValue: () => "" },
    addEventListener() {},
    removeEventListener() {},
  };

  setupGroupDrag(win);
  try {
    // 1. Aborted nativeStart rolls back auto-collapse cleanly!
    shouldThrowStart = true;
    assert.throws(() => service.startTabDrag({ clientY: 16 }, expanded.labelEl, {}), /aborted start/);
    assert.equal(expanded.group.collapsed, false, "Aborted drag start restores expanded state");
    assert.equal(expanded.group.hasAttribute(ATTR_DRAG_COLLAPSE), false);
    assert.equal(expanded.group.hasAttribute("data-zao-dragging-folder"), false);
    assert.equal(doc.querySelector(".zao-folder-drag-preview"), null);
    shouldThrowStart = false;
    collapseEvents.length = 0;

    // 2. Normal start on expanded managed folder sets ATTR_DRAG_COLLAPSE BEFORE collapsing,
    // measures compact 36px shiftHeight, and clears Zen's expandGroupOnDrop to prevent races.
    service.startTabDrag({ clientY: 16 }, expanded.labelEl, {});
    assert.equal(expanded.group.getAttribute(ATTR_DRAG_COLLAPSE), "true");
    assert.equal(expanded.group.collapsed, true);
    assert.equal(collapseEvents[0].collapsed, true);
    assert.equal(collapseEvents[0].hasDragCollapseAttr, true, "ATTR_DRAG_COLLAPSE set BEFORE collapsed=true");
    assert.equal(expanded.labelEl._dragData.expandGroupOnDrop, false);
    assert.equal(win._zaoGroupDrag.getActiveDrag().shiftHeight, 36, "Collapsed shiftHeight is single-row 36px");

    // 3. Dragging down past display:contents sibling shifts siblings by compact -36px (NOT -108px!)
    doc.dispatchEvent({
      type: "dragover",
      target: contentsSibling.labelEl,
      clientY: 60,
      dataTransfer: { types: ["application/x-moz-tabbrowser-tab"], mozGetDataAt: () => expanded.labelEl },
    });
    assert.equal(contentsSibling.header.style.getPropertyValue("transform"), "translate3d(0, -36px, 0)");

    // 4. Drop cleans up ATTR_DRAG_COLLAPSE, clears Zen's landing visibility:hidden, and re-expands cleanly!
    service.handle_drop({
      target: contentsSibling.header,
      clientY: 50,
      dataTransfer: { types: ["application/x-moz-tabbrowser-tab"], mozGetDataAt: () => expanded.labelEl },
    });
    assert.equal(expanded.group.hasAttribute(ATTR_DRAG_COLLAPSE), false);
    assert.equal(expanded.group.collapsed, false, "Expanded folder automatically re-expands on drop");
    assert.equal(expanded.header.style.getPropertyValue("visibility"), "", "Clears Zen landing visibility:hidden");
    assert.equal(collapseEvents.at(-1).collapsed, false);
    assert.equal(collapseEvents.at(-1).hasDragCollapseAttr, false, "ATTR_DRAG_COLLAPSE removed BEFORE re-expand");

    // 5. Subsequent dragend after drop is a clean no-op (double-fire guard!)
    const eventsAfterDrop = collapseEvents.length;
    doc.dispatchEvent({ type: "dragend" });
    assert.equal(collapseEvents.length, eventsAfterDrop, "dragend after drop must not double-toggle collapsed");

    // 6. Expanded native zen-folder also auto-collapses synchronously (suppressing _dontAnimateFolder) and re-expands on teardown!
    const origDesc = Object.getOwnPropertyDescriptor(zenFolder.group, "collapsed");
    Object.defineProperty(zenFolder.group, "collapsed", {
      get: origDesc.get,
      set(v) {
        if (v) dontAnimateSeenDuringZenCollapse = gZenFolders._dontAnimateFolder;
        origDesc.set.call(this, v);
      },
      configurable: true,
    });
    win.gReduceMotion = true;
    service.startTabDrag({ clientY: 160 }, zenFolder.labelEl, {});
    assert.equal(dontAnimateSeenDuringZenCollapse, true, "Zen folder collapse suppresses slow async animation");
    assert.equal(gZenFolders._dontAnimateFolder, false, "Restores _dontAnimateFolder immediately");
    assert.equal(zenFolder.group.collapsed, true);
    assert.equal(zenFolder.group.getAttribute(ATTR_DRAG_COLLAPSE), "true");

    // Hovering top vs bottom half of same-section expanded zen-folder header under reduced motion
    doc.dispatchEvent({
      type: "dragover",
      target: zenSibling.labelEl,
      clientY: 20,
      dataTransfer: { types: ["application/x-moz-tabbrowser-tab"], mozGetDataAt: () => zenFolder.labelEl },
    });
    assert.equal(zenSibling.group.style.getPropertyValue("transform"), "");
    assert.equal(zenMid.header.style.getPropertyValue("transform"), "translate3d(0, 36px, 0)");

    doc.dispatchEvent({
      type: "dragover",
      target: zenSibling.labelEl,
      clientY: 10,
      dataTransfer: { types: ["application/x-moz-tabbrowser-tab"], mozGetDataAt: () => zenFolder.labelEl },
    });
    assert.equal(zenSibling.group.style.getPropertyValue("transform"), "translate3d(0, 36px, 0)");
    assert.equal(zenSibling.group.hasAttribute("data-zao-drag-shift"), false);

    // Teardown mid-drag cleanly removes transforms, dragging attr, drag-collapse attr, AND re-expands!
    teardownGroupDrag(win);
    assert.equal(zenSibling.group.style.getPropertyValue("transform"), "");
    assert.equal(zenFolder.group.hasAttribute("data-zao-dragging-folder"), false);
    assert.equal(zenFolder.group.hasAttribute(ATTR_DRAG_COLLAPSE), false);
    assert.equal(zenFolder.group.collapsed, false, "Teardown mid-drag re-expands auto-collapsed folder");
  } finally {
    teardownGroupDrag(win);
  }
});

// ─── 4. Folder-into-Folder 100% IMPOSSIBLE across EVERY layer, plus cross-section & shifted-gap guards ──

test("folder-into-folder is 100% impossible across dragover, handle_dragover, handle_drop (pre & post), cross-section pinned/unpinned, and folder-sync", () => {
  const { doc, makeEl } = createDragDom();
  const tabContainer = makeEl("div");
  const ws = makeEl("zen-workspace");
  ws.id = "ws-1";
  const pinnedStrip = makeEl("div");
  pinnedStrip.classList.add("zen-workspace-pinned-tabs-section");
  const strip = makeEl("div");
  strip.classList.add("zen-workspace-normal-tabs-section");
  ws.pinnedTabsContainer = pinnedStrip;
  ws.tabsContainer = strip;

  const zenDragged = makeFolder(makeEl, {
    id: "zen-dragged",
    label: "ZenDragged",
    top: 0,
    height: 36,
    collapsed: true,
    tag: "zen-folder",
  });
  const zenExpanded = makeFolder(makeEl, {
    id: "zen-expanded",
    label: "ZenFolder",
    top: 36,
    height: 108,
    headerHeight: 36,
    collapsed: false,
    tag: "zen-folder",
  });
  const childTabInZen = makeTab(makeEl, { label: "Inside ZenFolder", top: 72, height: 36, group: zenExpanded.group, pinned: true });
  zenExpanded.container.appendChild(childTabInZen);

  const dragged = makeFolder(makeEl, { id: "dragged-f", label: "Dragged", top: 180, height: 36, collapsed: true });
  const collapsedTarget = makeFolder(makeEl, { id: "collapsed-f", label: "Collapsed", top: 216, height: 36, collapsed: true });
  const expandedTarget = makeFolder(makeEl, { id: "expanded-f", label: "Expanded", top: 252, height: 108, headerHeight: 36, collapsed: false });
  const childTabInExpanded = makeTab(makeEl, { label: "Inside Expanded", top: 288, height: 36, group: expandedTarget.group });
  expandedTarget.container.appendChild(childTabInExpanded);

  pinnedStrip.appendChild(zenDragged.group);
  pinnedStrip.appendChild(zenExpanded.group);
  strip.appendChild(dragged.group);
  strip.appendChild(collapsedTarget.group);
  strip.appendChild(expandedTarget.group);
  ws.appendChild(pinnedStrip);
  ws.appendChild(strip);
  tabContainer.appendChild(ws);
  doc.body.appendChild(tabContainer);

  let highlightClears = 0;
  let clearVisualsCount = 0;
  let indicatorCalls = 0;
  let lastIndicator = null;
  let forceRogueNestTarget = null;
  let forceRogueDraggedNode = null;
  let nativeDropSawData = null;

  const service = {
    startTabDrag() {},
    clearDragOverVisuals() {
      clearVisualsCount++;
    },
    _placeDropIndicator(pos) {
      indicatorCalls++;
      lastIndicator = pos;
    },
    handle_dragover(event) {
      // Simulate Zen's native _animateTabMove aggressively trying to drop INSIDE the target folder!
      const d = event.dataTransfer.mozGetDataAt("application/x-moz-tabbrowser-tab", 0);
      if (d?._dragData) {
        d._dragData.shouldDropIntoCollapsedTabGroup = true;
        d._dragData.shouldCreateGroupOnDrop = true;
        d._dragData.dropElement = event._zenNativeDropEl || event.target;
        d._dragData.dropBefore = true;
      }
      tabContainer.setAttribute("movingtab-addToGroup", "true");
    },
    handle_drop(event) {
      const d = event.dataTransfer.mozGetDataAt("application/x-moz-tabbrowser-tab", 0);
      nativeDropSawData = d?._dragData ? { ...d._dragData } : null;
      if (forceRogueNestTarget && forceRogueDraggedNode) {
        forceRogueNestTarget.container.appendChild(forceRogueDraggedNode);
        forceRogueDraggedNode.setAttribute("data-atg-parent-id", forceRogueNestTarget.group.id);
      }
    },
  };
  tabContainer.tabDragAndDrop = service;

  class FakeMutationObserver {
    observe() {}
    disconnect() {}
  }

  const win = {
    document: doc,
    MutationObserver: FakeMutationObserver,
    gBrowser: {
      tabContainer,
      tabGroups: [zenDragged.group, zenExpanded.group, dragged.group, collapsedTarget.group, expandedTarget.group],
    },
    gZenWorkspaces: {
      activeWorkspace: "ws-1",
      activeWorkspaceStrip: strip,
      pinnedTabsContainer: pinnedStrip,
      workspaceElement: (id) => (id === "ws-1" ? ws : null),
    },
    gZenFolders: {
      highlightGroupOnDragOver(arg) {
        if (arg === null) highlightClears++;
      },
    },
    getComputedStyle: (el) => el._computed || { display: "flex", visibility: "visible", getPropertyValue: () => "" },
    addEventListener() {},
    removeEventListener() {},
  };

  setupGroupDrag(win);
  setupFolderSync(win);
  try {
    const dragData = {};
    dragged.labelEl._dragData = dragData;
    service.startTabDrag({ clientY: 198 }, dragged.labelEl, {});

    // 0. folder-sync nestGroupUnder refuses nesting while folder drag is active!
    assert.equal(nestGroupUnder(dragged.group, collapsedTarget.group, { win, save: false, sync: false }), false);

    // 1. Hovering same-section collapsed tab-group center -> rewritten to collapsedTarget.group, never drop-into
    const evCollapsed = {
      type: "dragover",
      target: collapsedTarget.labelEl,
      clientY: 234,
      dataTransfer: {
        types: ["application/x-moz-tabbrowser-tab"],
        mozGetDataAt: () => dragged.labelEl,
      },
    };
    doc.dispatchEvent(evCollapsed);
    service.handle_dragover(evCollapsed);
    assert.equal(collapsedTarget.header.classList.contains("zen-drop-target"), false);
    assert.equal(dragData.shouldDropIntoCollapsedTabGroup, false);
    assert.equal(dragData.shouldCreateGroupOnDrop, false);
    assert.equal(dragData.dropElement, collapsedTarget.group);
    assert.equal(tabContainer.hasAttribute("movingtab-addToGroup"), false);
    assert.ok(highlightClears > 0);

    // 2. Hovering a TAB inside a same-section EXPANDED tab-group -> rewritten to outer expandedTarget.group with dropBefore=false & indicator at folder bottom (360)!
    const evChildTab = {
      type: "dragover",
      target: childTabInExpanded,
      clientY: 300,
      dataTransfer: {
        types: ["application/x-moz-tabbrowser-tab"],
        mozGetDataAt: () => dragged.labelEl,
      },
    };
    doc.dispatchEvent(evChildTab);
    service.handle_dragover(evChildTab);
    assert.equal(dragData.dropElement, expandedTarget.group, "Child tab target rewritten to outer tab-group");
    assert.equal(dragData.dropBefore, false, "Dropping over child tab inside expanded folder places AFTER outer folder");
    assert.equal(lastIndicator?.top, 360, "Drop indicator sits below the ENTIRE expanded folder, never inside");

    // 3. Cross-section protection: dragging unpinned tab-group over pinned zen-folder header OR child tab
    // MUST clear data.dropElement = null, clear visuals, and NEVER draw a cross-section drop indicator!
    const prevIndicatorCalls = indicatorCalls;
    const prevClearCalls = clearVisualsCount;
    const evCrossZenHeader = {
      type: "dragover",
      target: zenExpanded.labelEl,
      clientY: 46,
      dataTransfer: {
        types: ["application/x-moz-tabbrowser-tab"],
        mozGetDataAt: () => dragged.labelEl,
      },
    };
    doc.dispatchEvent(evCrossZenHeader);
    service.handle_dragover(evCrossZenHeader);
    assert.equal(zenExpanded.header.classList.contains("zen-drop-target"), false, "zen-folder header loses zen-drop-target during folder drag");
    assert.equal(dragData.dropElement, null, "Cross-section tab-group over zen-folder clears dropElement to null");
    assert.equal(dragData.shouldDropIntoCollapsedTabGroup, false);
    assert.equal(dragData.shouldCreateGroupOnDrop, false);
    assert.ok(clearVisualsCount > prevClearCalls, "Cross-section dragover clears drop visuals");
    assert.equal(indicatorCalls, prevIndicatorCalls, "Cross-section dragover must NOT place a drop indicator");

    const evCrossZenChild = {
      type: "dragover",
      target: childTabInZen,
      clientY: 90,
      dataTransfer: {
        types: ["application/x-moz-tabbrowser-tab"],
        mozGetDataAt: () => dragged.labelEl,
      },
    };
    doc.dispatchEvent(evCrossZenChild);
    service.handle_dragover(evCrossZenChild);
    assert.equal(dragData.dropElement, null, "Cross-section tab-group over tab inside zen-folder clears dropElement to null");
    assert.equal(indicatorCalls, prevIndicatorCalls, "Still must NOT place indicator across sections");

    // 4. Even when event.target is strip padding, if Zen sets dropElement=childTabInExpanded, handle_dragover STILL rewrites it!
    const evStripPadding = {
      type: "dragover",
      target: strip,
      clientY: 300,
      _zenNativeDropEl: childTabInExpanded,
      dataTransfer: {
        types: ["application/x-moz-tabbrowser-tab"],
        mozGetDataAt: () => dragged.labelEl,
      },
    };
    service.handle_dragover(evStripPadding);
    assert.equal(dragData.dropElement, expandedTarget.group);
    assert.equal(dragData.dropBefore, false);

    // 5. Same-section pre-drop sanitization + post-drop safety net on handle_drop!
    dragData.shouldDropIntoCollapsedTabGroup = true;
    dragData.shouldCreateGroupOnDrop = true;
    dragData.dropElement = childTabInExpanded;
    dragData.dropBefore = true;
    forceRogueNestTarget = expandedTarget;
    forceRogueDraggedNode = dragged.group;

    service.handle_drop({
      target: childTabInExpanded,
      clientY: 300,
      dataTransfer: {
        types: ["application/x-moz-tabbrowser-tab"],
        mozGetDataAt: () => dragged.labelEl,
      },
    });

    assert.equal(nativeDropSawData.shouldDropIntoCollapsedTabGroup, false);
    assert.equal(nativeDropSawData.shouldCreateGroupOnDrop, false);
    assert.equal(nativeDropSawData.dropElement, expandedTarget.group);
    assert.equal(nativeDropSawData.dropBefore, false);
    assert.equal(dragged.group.parentElement, strip, "Dragged folder ejected out of target folder back to strip");
    assert.equal(expandedTarget.group.nextSibling, dragged.group, "Ejected right AFTER expandedTarget");
    assert.equal(dragged.group.hasAttribute("data-atg-parent-id"), false, "Cleared stale parent attr");
    assert.equal(zenExpanded.header.classList.contains("zen-drop-target"), true);

    // 6. Cross-section rogue post-drop safety net: unpinned tab-group forced into pinned zen-folder
    // MUST be ejected back to its OWN normal strip (NOT placed inside pinnedStrip next to zen-folder)!
    dragged.labelEl._dragData = {
      shouldDropIntoCollapsedTabGroup: true,
      dropElement: zenExpanded.labelEl,
      dropBefore: true,
    };
    service.startTabDrag({ clientY: 198 }, dragged.labelEl, {});
    forceRogueNestTarget = zenExpanded;
    forceRogueDraggedNode = dragged.group;
    service.handle_drop({
      target: zenExpanded.labelEl,
      clientY: 46,
      dataTransfer: {
        types: ["application/x-moz-tabbrowser-tab"],
        mozGetDataAt: () => dragged.labelEl,
      },
    });
    assert.equal(nativeDropSawData.dropElement, null, "Pre-drop clears cross-section dropElement to null");
    assert.equal(dragged.group.parentElement, strip, "Cross-section rogue nest ejected back to normal strip, NOT pinnedStrip");
    assert.equal(pinnedStrip.contains(dragged.group), false);

    // 7. Same-section zen-folder ↔ zen-folder anti-nesting + cross-section zen-folder → tab-group blocking!
    const zenData = {};
    zenDragged.labelEl._dragData = zenData;
    service.startTabDrag({ clientY: 18 }, zenDragged.labelEl, {});

    // 7a. Pinned zen-folder over child tab of another pinned zen-folder -> rewrites to outer zenExpanded!
    const evZenOnZenChild = {
      type: "dragover",
      target: childTabInZen,
      clientY: 90,
      dataTransfer: {
        types: ["application/x-moz-tabbrowser-tab"],
        mozGetDataAt: () => zenDragged.labelEl,
      },
    };
    doc.dispatchEvent(evZenOnZenChild);
    service.handle_dragover(evZenOnZenChild);
    assert.equal(zenData.dropElement, zenExpanded.group);
    assert.equal(zenData.dropBefore, false);
    assert.equal(lastIndicator?.top, 144, "Indicator sits cleanly at bottom of expanded zen-folder");

    // 7b. Pinned zen-folder over unpinned tab-group -> cross-section blocked (dropElement = null, no indicator)!
    const prevZenIndCalls = indicatorCalls;
    const evZenOnUnpinned = {
      type: "dragover",
      target: expandedTarget.labelEl,
      clientY: 260,
      dataTransfer: {
        types: ["application/x-moz-tabbrowser-tab"],
        mozGetDataAt: () => zenDragged.labelEl,
      },
    };
    doc.dispatchEvent(evZenOnUnpinned);
    service.handle_dragover(evZenOnUnpinned);
    assert.equal(zenData.dropElement, null, "Pinned zen-folder over unpinned tab-group sets dropElement = null");
    assert.equal(indicatorCalls, prevZenIndCalls);

    // 7c. Rogue post-drop nesting of pinned zen-folder inside unpinned tab-group ejects back to pinnedStrip!
    forceRogueNestTarget = expandedTarget;
    forceRogueDraggedNode = zenDragged.group;
    service.handle_drop({
      target: expandedTarget.labelEl,
      clientY: 260,
      dataTransfer: {
        types: ["application/x-moz-tabbrowser-tab"],
        mozGetDataAt: () => zenDragged.labelEl,
      },
    });
    assert.equal(zenDragged.group.parentElement, pinnedStrip, "Pinned zen-folder ejected back to pinnedStrip, NOT normal strip");
    assert.equal(strip.contains(zenDragged.group), false);

    // 7d. Rogue post-drop nesting of pinned zen-folder inside another pinned zen-folder ejects right BEFORE outer zen-folder!
    zenDragged.labelEl._dragData = { dropElement: zenExpanded.labelEl, dropBefore: true };
    service.startTabDrag({ clientY: 18 }, zenDragged.labelEl, {});
    forceRogueNestTarget = zenExpanded;
    forceRogueDraggedNode = zenDragged.group;
    service.handle_drop({
      target: zenExpanded.labelEl,
      clientY: 42, // top half of zenExpanded header (36..72) -> before
      dataTransfer: {
        types: ["application/x-moz-tabbrowser-tab"],
        mozGetDataAt: () => zenDragged.labelEl,
      },
    });
    assert.equal(zenDragged.group.parentElement, pinnedStrip);
    assert.equal(zenDragged.group.nextSibling, zenExpanded.group, "Same-section zen-folder ejected right BEFORE target zen-folder");
  } finally {
    teardownFolderSync(win);
    teardownGroupDrag(win);
  }
});

test("handle_drop computes placement BEFORE clearing sibling shifts so cursor in shifted gap never flips dropBefore", () => {
  const { doc, makeEl } = createDragDom();
  const tabContainer = makeEl("div");
  const ws = makeEl("zen-workspace");
  const strip = makeEl("div");

  // Folder A at 0..36, Folder B at 36..72
  const folderA = makeFolder(makeEl, { id: "fa", label: "A", top: 0, height: 36, collapsed: true });
  const folderB = makeFolder(makeEl, { id: "fb", label: "B", top: 36, height: 36, collapsed: true });
  strip.appendChild(folderA.group);
  strip.appendChild(folderB.group);
  ws.appendChild(strip);
  tabContainer.appendChild(ws);
  doc.body.appendChild(tabContainer);

  // Mirror real browser layout: live getBoundingClientRect reflects folderB's active translate3d Y shift!
  const withTransformOffset = (node, baseRect) => {
    const t = folderB.group.style.getPropertyValue("transform");
    const m = /translate3d\([^,]+,\s*(-?\d+)px/.exec(t);
    const dy = m ? Number(m[1]) : 0;
    return { ...baseRect, top: baseRect.top + dy, bottom: baseRect.bottom + dy };
  };
  folderB.group.getBoundingClientRect = () => withTransformOffset(folderB.group, folderB.group._rect);
  folderB.header.getBoundingClientRect = () => withTransformOffset(folderB.header, folderB.header._rect);

  let nativeDropPlacement = null;
  let bTransformDuringNativeDrop = null;
  const service = {
    startTabDrag() {},
    handle_dragover() {},
    handle_drop(event) {
      const d = event.dataTransfer.mozGetDataAt("application/x-moz-tabbrowser-tab", 0);
      nativeDropPlacement = { dropElement: d._dragData.dropElement, dropBefore: d._dragData.dropBefore };
      bTransformDuringNativeDrop = folderB.group.style.getPropertyValue("transform");
    },
  };
  tabContainer.tabDragAndDrop = service;

  class FakeMutationObserver {
    observe() {}
    disconnect() {}
  }

  const win = {
    document: doc,
    MutationObserver: FakeMutationObserver,
    gBrowser: { tabContainer },
    getComputedStyle: (el) => el._computed || { display: "flex", visibility: "visible", getPropertyValue: () => "" },
    addEventListener() {},
    removeEventListener() {},
  };

  setupGroupDrag(win);
  try {
    const dragData = {};
    folderA.labelEl._dragData = dragData;
    service.startTabDrag({ clientY: 18 }, folderA.labelEl, {});

    // Drag A down past B (mid 54) -> B shifts UP by -36px to visual rect 0..36 (mid 18),
    // leaving an open gap at 36..72!
    const evDown = {
      type: "dragover",
      target: folderB.labelEl,
      clientY: 60,
      dataTransfer: { types: ["application/x-moz-tabbrowser-tab"], mozGetDataAt: () => folderA.labelEl },
    };
    doc.dispatchEvent(evDown);
    service.handle_dragover(evDown);
    assert.equal(folderB.group.style.getPropertyValue("transform"), "translate3d(0, -36px, 0)");
    assert.equal(folderB.header.getBoundingClientRect().top, 0, "Shifted B sits visually at 0..36");

    // Now cursor rests inside the open gap at clientY = 45 (below shifted B 0..36,
    // yet ABOVE unshifted B's midpoint 54!). Releasing here MUST drop AFTER B (dropBefore === false)!
    dragData.dropElement = folderB.labelEl;
    service.handle_drop({
      target: folderB.labelEl,
      clientY: 45,
      dataTransfer: { types: ["application/x-moz-tabbrowser-tab"], mozGetDataAt: () => folderA.labelEl },
    });

    assert.equal(nativeDropPlacement.dropElement, folderB.group);
    assert.equal(
      nativeDropPlacement.dropBefore,
      false,
      "Release inside shifted gap (clientY=45) MUST stay dropBefore=false and never flip when transforms clear",
    );
    assert.equal(bTransformDuringNativeDrop, "", "Sibling transforms are still cleared before nativeDrop executes");
  } finally {
    teardownGroupDrag(win);
  }
});

// ─── 5. Split-view groups and sidebar copies are never hijacked ──────────────

test("folder drag preview: ignores split-view groups and sidebar copies", () => {
  const { doc, makeEl } = createDragDom();
  const tabContainer = makeEl("div");
  const ws = makeEl("zen-workspace");
  const split = makeFolder(makeEl, { label: "Split", top: 0, height: 36 });
  split.group.setAttribute("split-view-group", "true");
  const copy = makeFolder(makeEl, { label: "Copy", top: 36, height: 36 });
  copy.group.setAttribute("drag-image", "true");
  ws.appendChild(split.group);
  ws.appendChild(copy.group);
  tabContainer.appendChild(ws);
  doc.body.appendChild(tabContainer);

  const service = { startTabDrag() {}, handle_dragover() {}, handle_drop() {} };
  tabContainer.tabDragAndDrop = service;

  class FakeMutationObserver {
    observe() {}
    disconnect() {}
  }

  const win = {
    document: doc,
    MutationObserver: FakeMutationObserver,
    gBrowser: { tabContainer },
    addEventListener() {},
    removeEventListener() {},
  };

  setupGroupDrag(win);
  try {
    service.startTabDrag({ clientY: 12 }, split.labelEl, {});
    assert.equal(doc.querySelector(".zao-folder-drag-preview"), null);
    service.startTabDrag({ clientY: 48 }, copy.labelEl, {});
    assert.equal(doc.querySelector(".zao-folder-drag-preview"), null);
  } finally {
    teardownGroupDrag(win);
  }
});

// ─── 6. Post-nativeStart hiding, rename input ignore, live headerRect ────────

test("folder drag preview: hides slot only after nativeStart, ignores rename input drags, and reads live headerRect during shifts", () => {
  const { doc, makeEl } = createDragDom();
  const tabContainer = makeEl("div");
  const ws = makeEl("zen-workspace");
  const strip = makeEl("div");

  const f1 = makeFolder(makeEl, { label: "First", top: 0, height: 36, collapsed: true });
  const f2 = makeFolder(makeEl, { label: "Second", top: 36, height: 36, collapsed: true });

  const renameInput = makeEl("input");
  renameInput.classList.add("zao-folder-rename-input");
  f1.header.appendChild(renameInput);

  strip.appendChild(f1.group);
  strip.appendChild(f2.group);
  ws.appendChild(strip);
  tabContainer.appendChild(ws);
  doc.body.appendChild(tabContainer);

  let hiddenDuringNativeStart = null;
  let shouldThrow = false;
  const service = {
    startTabDrag() {
      hiddenDuringNativeStart = f1.group.hasAttribute("data-zao-dragging-folder");
      if (shouldThrow) throw new Error("aborted drag");
    },
    handle_dragover() {},
    handle_drop() {},
  };
  tabContainer.tabDragAndDrop = service;

  class FakeMutationObserver {
    observe() {}
    disconnect() {}
  }

  const win = {
    document: doc,
    MutationObserver: FakeMutationObserver,
    gBrowser: { tabContainer },
    getComputedStyle: (el) => el._computed || { display: "flex", visibility: "visible", getPropertyValue: () => "" },
    addEventListener() {},
    removeEventListener() {},
  };

  setupGroupDrag(win);
  try {
    // 1. Dragging text inside inline rename input must NOT start a folder drag
    service.startTabDrag({ clientY: 18 }, renameInput, {});
    assert.equal(doc.querySelector(".zao-folder-drag-preview"), null);
    assert.equal(f1.group.hasAttribute("data-zao-dragging-folder"), false);

    // 2. If nativeStart throws, activeDrag must not leak and folder must not be hidden
    shouldThrow = true;
    assert.throws(() => service.startTabDrag({ clientY: 18 }, f1.labelEl, {}), /aborted drag/);
    assert.equal(f1.group.hasAttribute("data-zao-dragging-folder"), false);
    assert.equal(doc.querySelector(".zao-folder-drag-preview"), null);
    shouldThrow = false;

    // 3. On normal start, folder is NOT hidden during nativeStart, then hidden + preview mounted after
    doc.dispatchEvent({ type: "dragstart", target: f1.labelEl, clientY: 18 });
    assert.equal(f1.group.hasAttribute("data-zao-dragging-folder"), false, "dragstart waits for nativeStart");
    service.startTabDrag({ clientY: 18 }, f1.labelEl, {});
    assert.equal(hiddenDuringNativeStart, false);
    assert.equal(f1.group.getAttribute("data-zao-dragging-folder"), "true");
    assert.ok(doc.querySelector(".zao-folder-drag-preview"));

    // 4. Live headerRect during active drag: simulate f2 visually shifted up to top=0
    f2.header._rect = { left: 8, top: 0, width: 220, height: 36, right: 228, bottom: 36 };
    doc.dispatchEvent({
      type: "dragover",
      target: f2.labelEl,
      clientY: 2,
      dataTransfer: { types: ["application/x-moz-tabbrowser-tab"], mozGetDataAt: () => f1.labelEl },
    });
    assert.equal(f2.header.hasAttribute("data-zao-edge-reorder"), true, "Edge reorder uses live shifted header rect");
    assert.equal(win._zaoGroupDrag.headerRects.has(f2.header), false, "Shifted rect must not be cached in headerRects");

    doc.dispatchEvent({ type: "dragend" });
  } finally {
    teardownGroupDrag(win);
  }
});

// ─── 7. Edge auto-scroll & 650 ms auto-expand hover timer ────────────────────

test("computeEdgeScrollVelocity scales smoothly at top/bottom edges and returns 0 in center", () => {
  assert.equal(computeEdgeScrollVelocity({ clientY: 150, containerTop: 0, containerBottom: 300 }), 0);
  const topFast = computeEdgeScrollVelocity({ clientY: 0, containerTop: 0, containerBottom: 300 });
  const topSlow = computeEdgeScrollVelocity({ clientY: 32, containerTop: 0, containerBottom: 300 });
  assert.ok(topFast < 0 && topSlow < 0 && topFast < topSlow, "closer to top edge scrolls upward faster");

  const botSlow = computeEdgeScrollVelocity({ clientY: 268, containerTop: 0, containerBottom: 300 });
  const botFast = computeEdgeScrollVelocity({ clientY: 300, containerTop: 0, containerBottom: 300 });
  assert.ok(botSlow > 0 && botFast > 0 && botFast > botSlow, "closer to bottom edge scrolls downward faster");

  assert.equal(computeEdgeScrollVelocity({ clientY: NaN, containerTop: 0, containerBottom: 300 }), 0);
});

test("folder drag edge auto-scroll advances scrollTop via rAF, refreshes rects, and stops on dragend", () => {
  const { doc, makeEl } = createDragDom();
  const tabContainer = makeEl("div");
  const ws = makeEl("zen-workspace");
  const strip = makeEl("div");

  strip.scrollTop = 0;
  strip.scrollHeight = 600;
  strip.clientHeight = 200;
  strip._rect = { left: 8, top: 0, width: 220, height: 200, right: 228, bottom: 200 };

  const f0 = makeFolder(makeEl, { label: "Source", top: 0, height: 36, collapsed: true });
  const tab1 = makeTab(makeEl, { label: "Tab 1", top: 36, height: 36 });
  const tab2 = makeTab(makeEl, { label: "Tab 2", top: 180, height: 36 });
  strip.appendChild(f0.group);
  strip.appendChild(tab1);
  strip.appendChild(tab2);
  ws.appendChild(strip);
  tabContainer.appendChild(ws);
  doc.body.appendChild(tabContainer);

  const service = { startTabDrag() {}, handle_dragover() {}, handle_drop() {} };
  tabContainer.tabDragAndDrop = service;

  class FakeMutationObserver {
    observe() {}
    disconnect() {}
  }

  let nextRafId = 1;
  const rafQueue = new Map();
  const win = {
    document: doc,
    MutationObserver: FakeMutationObserver,
    gBrowser: { tabContainer },
    getComputedStyle: (el) => el._computed || { display: "flex", visibility: "visible", getPropertyValue: () => "" },
    requestAnimationFrame: (cb) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id) => {
      rafQueue.delete(id);
    },
    addEventListener() {},
    removeEventListener() {},
  };

  setupGroupDrag(win);
  try {
    service.startTabDrag({ clientY: 18 }, f0.labelEl, {});

    doc.dispatchEvent({
      type: "dragover",
      target: tab2,
      clientY: 192,
      dataTransfer: { types: ["application/x-moz-tabbrowser-tab"], mozGetDataAt: () => f0.labelEl },
    });
    assert.equal(rafQueue.size, 1, "rAF loop scheduled when hovering bottom edge");

    const [rafId, cb] = [...rafQueue.entries()][0];
    rafQueue.delete(rafId);
    const prevScroll = strip.scrollTop;
    cb();
    assert.ok(strip.scrollTop > prevScroll, "scrollTop advances downward");
    const dy = strip.scrollTop - prevScroll;
    tab1._rect.top -= dy;
    tab1._rect.bottom -= dy;

    doc.dispatchEvent({
      type: "dragover",
      target: tab1,
      clientY: 100,
      dataTransfer: { types: ["application/x-moz-tabbrowser-tab"], mozGetDataAt: () => f0.labelEl },
    });
    assert.equal(rafQueue.size, 0, "moving out of edge zone cancels auto-scroll loop");

    doc.dispatchEvent({ type: "dragend" });
  } finally {
    teardownGroupDrag(win);
  }
});

test("normal tab drags still drop into folders & auto-expand after 650ms (never on folder-over-folder drag)", () => {
  const { doc, makeEl } = createDragDom();
  const tabContainer = makeEl("div");
  const ws = makeEl("zen-workspace");
  const strip = makeEl("div");

  const dragged = makeFolder(makeEl, { label: "Dragged", top: 0, height: 36, collapsed: true });
  const target = makeFolder(makeEl, { label: "Target", top: 36, height: 36, collapsed: true });
  const zenTarget = makeFolder(makeEl, { label: "Native", top: 72, height: 36, collapsed: true, tag: "zen-folder" });
  const plainTab = makeTab(makeEl, { label: "Loose Tab", top: 108, height: 36 });
  strip.appendChild(dragged.group);
  strip.appendChild(target.group);
  strip.appendChild(zenTarget.group);
  strip.appendChild(plainTab);
  ws.appendChild(strip);
  tabContainer.appendChild(ws);
  doc.body.appendChild(tabContainer);

  let tabStartOptions = null;
  let tabSetDragImageCalls = 0;
  let nativeTabDropData = null;
  const service = {
    startTabDrag(_event, _tab, options) {
      tabStartOptions = options;
    },
    handle_dragover() {},
    handle_drop(event) {
      const d = event.dataTransfer?.mozGetDataAt?.("application/x-moz-tabbrowser-tab", 0);
      nativeTabDropData = d?._dragData ? { ...d._dragData } : null;
    },
  };
  tabContainer.tabDragAndDrop = service;

  class FakeMutationObserver {
    observe() {}
    disconnect() {}
  }

  let nextTimerId = 1;
  const timers = new Map();
  const win = {
    document: doc,
    MutationObserver: FakeMutationObserver,
    gBrowser: { tabContainer },
    getComputedStyle: (el) => el._computed || { display: "flex", visibility: "visible", getPropertyValue: () => "" },
    setTimeout: (fn, ms) => {
      const id = nextTimerId++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout: (id) => {
      timers.delete(id);
    },
    addEventListener() {},
    removeEventListener() {},
  };

  setupGroupDrag(win);
  try {
    assert.equal(AUTO_EXPAND_DELAY_MS, 650);

    // 1. Folder-over-folder drag MUST NEVER arm auto-expand (no folder-in-folder nesting)
    service.startTabDrag({ clientY: 18 }, dragged.labelEl, {});
    doc.dispatchEvent({
      type: "dragover",
      target: target.labelEl,
      clientY: 54,
      dataTransfer: { types: ["application/x-moz-tabbrowser-tab"], mozGetDataAt: () => dragged.labelEl },
    });
    assert.equal(timers.size, 0, "dragging a folder over another folder must not auto-expand");
    doc.dispatchEvent({ type: "dragend" });

    // 2. Normal tab drag leaves startTabDrag & OS setDragImage completely untouched,
    // keeps zen-drop-target on center of collapsed folder, and arms 650ms auto-expand timer.
    plainTab._dragData = { shouldDropIntoCollapsedTabGroup: true, dropElement: target.labelEl };
    service.startTabDrag(
      {
        clientY: 120,
        dataTransfer: {
          setDragImage() {
            tabSetDragImageCalls++;
          },
        },
      },
      plainTab,
      { custom: true },
    );
    assert.deepEqual(tabStartOptions, { custom: true });
    assert.equal(tabSetDragImageCalls, 0, "Normal tab keeps native OS drag image");
    assert.equal(doc.querySelector(".zao-folder-drag-preview"), null);

    doc.dispatchEvent({
      type: "dragover",
      target: target.labelEl,
      clientY: 54,
      dataTransfer: { types: ["application/x-moz-tabbrowser-tab"], mozGetDataAt: () => plainTab },
    });
    assert.equal(target.header.classList.contains("zen-drop-target"), true);
    assert.equal(timers.size, 1);
    const [[firstTimerId, firstTimer]] = [...timers.entries()];
    assert.equal(firstTimer.ms, AUTO_EXPAND_DELAY_MS);

    doc.dispatchEvent({
      type: "dragover",
      target: target.labelEl,
      clientY: 55,
      dataTransfer: { types: ["application/x-moz-tabbrowser-tab"], mozGetDataAt: () => plainTab },
    });
    assert.equal(timers.has(firstTimerId), true, "repeated dragover on same folder keeps existing timer");

    // 3. Moving into top edge-reorder zone (clientY = 38) cancels the timer without expanding
    doc.dispatchEvent({
      type: "dragover",
      target: target.labelEl,
      clientY: 38,
      dataTransfer: { types: ["application/x-moz-tabbrowser-tab"], mozGetDataAt: () => plainTab },
    });
    assert.equal(timers.size, 0);
    assert.equal(target.group.collapsed, true);

    // 4. Re-entering center and letting 650ms elapse expands the collapsed folder cleanly
    doc.dispatchEvent({
      type: "dragover",
      target: target.labelEl,
      clientY: 54,
      dataTransfer: { types: ["application/x-moz-tabbrowser-tab"], mozGetDataAt: () => plainTab },
    });
    assert.equal(timers.size, 1);
    const [[expandId, expandEntry]] = [...timers.entries()];
    timers.delete(expandId);
    expandEntry.fn();
    assert.equal(target.group.collapsed, false);
    assert.equal(target.group.hasAttribute("collapsed"), false);

    // 5. Native zen-folder also auto-expands on tab drag, and dragleave cancels before timer fires
    doc.dispatchEvent({
      type: "dragover",
      target: zenTarget.labelEl,
      clientY: 90,
      dataTransfer: { types: ["application/x-moz-tabbrowser-tab"], mozGetDataAt: () => plainTab },
    });
    assert.equal(timers.size, 1);
    doc.dispatchEvent({ type: "dragleave", target: zenTarget.labelEl, relatedTarget: strip });
    assert.equal(timers.size, 0);
    assert.equal(zenTarget.group.collapsed, true);

    // 6. Normal tab drop preserves shouldDropIntoCollapsedTabGroup & cancels any armed timer
    doc.dispatchEvent({
      type: "dragover",
      target: zenTarget.labelEl,
      clientY: 90,
      dataTransfer: { types: ["application/x-moz-tabbrowser-tab"], mozGetDataAt: () => plainTab },
    });
    assert.equal(timers.size, 1);
    service.handle_drop({
      target: zenTarget.labelEl,
      clientY: 90,
      dataTransfer: { types: ["application/x-moz-tabbrowser-tab"], mozGetDataAt: () => plainTab },
    });
    assert.equal(nativeTabDropData.shouldDropIntoCollapsedTabGroup, true, "Normal tab drop-into-folder is NOT blocked");
    assert.equal(timers.size, 0, "handle_drop cancels pending auto-expand timer on normal tab drop");
  } finally {
    teardownGroupDrag(win);
  }
});
