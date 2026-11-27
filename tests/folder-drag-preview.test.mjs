import test from "node:test";
import assert from "node:assert/strict";
import {
  ATTR_DRAG_COLLAPSE,
  AUTO_EXPAND_DELAY_MS,
  DEFAULT_MIDPOINT_HYSTERESIS_PX,
  LANDING_SETTLE_DURATION_MS,
  LANDING_SETTLE_EASING,
  SIBLING_SHIFT_TRANSITION,
  ZIA_LANDING_ANIM_ID,
  computeEdgeScrollVelocity,
  computeRowPitch,
  computeSiblingShifts,
  findOutermostFolder,
  resolveDropPlacementFromSlot,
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
      _animations: [],
      animate(keyframes, options) {
        let resolveFinished;
        const finished = new Promise((res) => {
          resolveFinished = res;
        });
        const anim = {
          keyframes,
          options,
          cancelled: false,
          completed: false,
          finished,
          cancel() {
            this.cancelled = true;
            resolveFinished();
          },
          finish() {
            this.completed = true;
            resolveFinished();
          },
        };
        el._animations.push(anim);
        return anim;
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

test("resolveTargetIndex: midpoint scanning, splitY, midpoint hysteresis, edge-reorder targeting, and drop-into suppression", () => {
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

  // Hysteresis deadband prevents midpoint jitter/ping-ponging around midY = 90
  assert.equal(
    resolveTargetIndex({ items, originIndex: 1, clientY: 93, prevTargetIndex: 1, hysteresisPx: 5 }),
    1,
    "Moving down: must cross midY + hysteresis (95) before advancing",
  );
  assert.equal(
    resolveTargetIndex({ items, originIndex: 1, clientY: 95, prevTargetIndex: 1, hysteresisPx: 5 }),
    2,
    "Crossing midY + hysteresis advances cleanly to slot 2",
  );
  assert.equal(
    resolveTargetIndex({ items, originIndex: 1, clientY: 87, prevTargetIndex: 2, hysteresisPx: 5 }),
    2,
    "Wiggling slightly back above midY stays rock-solid at slot 2 until midY - hysteresis (85)",
  );
  assert.equal(
    resolveTargetIndex({ items, originIndex: 1, clientY: 84, prevTargetIndex: 2, hysteresisPx: 5 }),
    1,
    "Retreating below midY - hysteresis cleanly returns to slot 1",
  );

  // Expanded folder `splitY` uses header midpoint rather than full container midpoint
  const expandedItems = [
    { el: { id: "exp" }, midY: 54, splitY: 18 },
    { el: { id: "mid" }, midY: 126, splitY: 126 },
    { el: { id: "dragged" }, midY: 162, splitY: 162 },
  ];
  assert.equal(
    resolveTargetIndex({ items: expandedItems, originIndex: 2, clientY: 20, prevTargetIndex: 2, hysteresisPx: 5 }),
    1,
  );
  assert.equal(
    resolveTargetIndex({ items: expandedItems, originIndex: 2, clientY: 10, prevTargetIndex: 1, hysteresisPx: 5 }),
    0,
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

// ─── 2. Pixel-faithful real-element drag, inline !important shifts, landing settle ─

test("folder drag: translates real folder element in place (exact Zia/Zen design, zero fake box, zero OS double-image), slides siblings smoothly with inline !important transition, and plays drop fade-in settle", () => {
  const { doc, makeEl } = createDragDom();
  const tabContainer = makeEl("div");
  const ws = makeEl("zen-workspace");
  const strip = makeEl("div");

  const tab0 = makeTab(makeEl, { label: "Tab 0", top: 0, height: 36 });
  const f1 = makeFolder(makeEl, { id: "f1", label: "Hermes Agent Tools", top: 36, height: 36, collapsed: true, tabCount: 5 });
  const tab2 = makeTab(makeEl, { label: "Tab 2", top: 72, height: 36 });
  const f3 = makeFolder(makeEl, { id: "f3", label: "Docs", top: 108, height: 36, collapsed: true, tabCount: 3 });

  // Simulate pre-existing inline styles on sibling & dragged folder that must be restored cleanly
  tab2.style.setProperty("transition", "opacity 120ms ease", "");
  f1.group.style.setProperty("z-index", "1", "");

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
    getComputedStyle: (el) => el._computed || { display: "flex", visibility: "visible", position: "static", getPropertyValue: () => "" },
    addEventListener() {},
    removeEventListener() {},
  };

  setupGroupDrag(win);
  try {
    // 1. Start dragging collapsed folder f1 -> real folder element lifts in place (ZERO synthetic preview!),
    // 1x1 transparent OS setDragImage (zero double-vision), real header stays visible (exact Zia/Zen card).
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

    // NO synthetic .zao-folder-drag-preview box exists — the real card itself translates!
    assert.equal(doc.querySelector(".zao-folder-drag-preview"), null, "No foreign synthetic preview box may be created");
    assert.equal(f1.group.style.getPropertyValue("opacity"), "1");
    assert.equal(f1.group.style.getPropertyValue("z-index"), "2147483640");
    assert.equal(f1.group.style.getPropertyPriority("z-index"), "important");
    assert.equal(f1.group.style.getPropertyValue("pointer-events"), "none");
    assert.equal(f1.group.style.getPropertyPriority("pointer-events"), "important");
    assert.equal(f1.group.style.getPropertyValue("transition"), "opacity 110ms ease");
    assert.equal(f1.group.style.getPropertyPriority("transition"), "important");
    assert.match(f1.group.style.getPropertyValue("filter"), /drop-shadow\(/);
    assert.equal(f1.group.style.getPropertyValue("transform"), "translate3d(0, 0px, 0)");
    assert.equal(f1.group.style.getPropertyPriority("transform"), "important");
    assert.equal(f1.labelEl.textContent, "Hermes Agent Tools", "Original label stays completely untouched");

    // Sibling inline !important transitions are pre-armed at drag start (beats Zia (0,4,x) !important!)
    assert.equal(tab2.style.getPropertyValue("transition"), SIBLING_SHIFT_TRANSITION);
    assert.equal(tab2.style.getPropertyPriority("transition"), "important");
    assert.equal(f3.group.style.getPropertyValue("transition"), SIBLING_SHIFT_TRANSITION);
    assert.equal(f3.group.style.getPropertyPriority("transition"), "important");

    const styleText = doc.getElementById("zao-group-drag-styles")?.textContent || "";
    assert.equal(styleText.includes("visibility: hidden"), false, "Must NEVER hide the real dragged folder header");
    assert.equal(styleText.includes("zao-folder-drag-preview"), false, "No synthetic preview CSS rules");
    assert.match(styleText, /\[data-zao-dragging-folder="true"\]\s*>\s*\.tab-group-container/);

    const makeDragOver = (target, clientY) => ({
      type: "dragover",
      target,
      clientY,
      dataTransfer: {
        types: ["application/x-moz-tabbrowser-tab"],
        mozGetDataAt: () => f1.labelEl,
      },
    });

    // 2. Drag down past tab2 (midY = 90, threshold = 95) -> real folder tracks cursor 1:1 (dy = +45px) AND tab2 shifts UP by -36px
    const evDown = makeDragOver(tab2, 95);
    doc.dispatchEvent(evDown);
    service.handle_dragover(evDown);
    assert.equal(f1.group.style.getPropertyValue("transform"), "translate3d(0, 45px, 0)");
    assert.equal(tab2.style.getPropertyValue("transform"), "translate3d(0, -36px, 0)");
    assert.equal(tab2.style.getPropertyPriority("transform"), "important");
    assert.equal(tab2.style.getPropertyValue("transition"), SIBLING_SHIFT_TRANSITION);
    assert.equal(tab2.style.getPropertyPriority("transition"), "important");
    assert.equal(tab2.getAttribute("data-zao-drag-shift"), "true");
    assert.equal(tab0.style.getPropertyValue("transform"), "translate3d(0, 0px, 0)");
    assert.equal(f3.group.style.getPropertyValue("transform"), "translate3d(0, 0px, 0)");

    // Refreshing snapshots mid-drag (e.g. on scroll) keeps dragged folder originIndex intact!
    win._zaoGroupDrag.invalidateDragCache();
    assert.equal(win._zaoGroupDrag.getActiveDrag().activeSnapshot.originIndex, 1);

    // 3. Hover center of f3 header (clientY = 126 < 126 + 5 hysteresis): folders NEVER nest into folders,
    // hysteresis keeps f3 unshifted, AND dropBefore stays true (WYSIWYG consistency with gap BEFORE f3!)
    const evInto = makeDragOver(f3.labelEl, 126);
    doc.dispatchEvent(evInto);
    service.handle_dragover(evInto);
    assert.equal(f3.header.hasAttribute("data-zao-edge-reorder"), true);
    assert.equal(f3.header.classList.contains("zen-drop-target"), false);
    assert.equal(dragData.shouldDropIntoCollapsedTabGroup, false);
    assert.equal(dragData.shouldCreateGroupOnDrop, false);
    assert.equal(dragData.dropElement, f3.group);
    assert.equal(dragData.dropBefore, true, "Inside hysteresis band where f3 has not shifted, dropBefore MUST stay true");
    assert.equal(tab2.style.getPropertyValue("transform"), "translate3d(0, -36px, 0)");
    assert.equal(f3.group.style.getPropertyValue("transform"), "translate3d(0, 0px, 0)");

    // 4. Hover bottom edge of f3 header (clientY = 142 >= 131 -> reorder after f3) -> tab2 & f3 shift UP by -36px
    const evEdge = makeDragOver(f3.labelEl, 142);
    doc.dispatchEvent(evEdge);
    service.handle_dragover(evEdge);
    assert.equal(f3.header.hasAttribute("data-zao-edge-reorder"), true);
    assert.equal(dragData.dropElement, f3.group);
    assert.equal(dragData.dropBefore, false);
    assert.ok(indicatorPlacement, "Native drop indicator must still be placed on edge-reorder");
    assert.equal(tab2.style.getPropertyValue("transform"), "translate3d(0, -36px, 0)");
    assert.equal(f3.group.style.getPropertyValue("transform"), "translate3d(0, -36px, 0)");

    // 5. Drag UP past tab0 (clientY = 10 < 18 - 5) -> tab0 shifts DOWN by +36px, tab2 & f3 glide back to numeric 0px
    const evUp = makeDragOver(tab0, 10);
    doc.dispatchEvent(evUp);
    assert.equal(tab0.style.getPropertyValue("transform"), "translate3d(0, 36px, 0)");
    assert.equal(tab2.style.getPropertyValue("transform"), "translate3d(0, 0px, 0)");
    assert.equal(tab2.style.getPropertyValue("transition"), SIBLING_SHIFT_TRANSITION, "Transition stays armed while sliding back to 0");
    assert.equal(f3.group.style.getPropertyValue("transform"), "translate3d(0, 0px, 0)");

    // 6. dragleave to child inside tabContainer preserves shifts & full opacity
    doc.dispatchEvent({ type: "dragleave", target: tab0, relatedTarget: tab2 });
    assert.equal(tab0.style.getPropertyValue("transform"), "translate3d(0, 36px, 0)");
    assert.equal(f1.group.style.getPropertyValue("opacity"), "1");

    // 7. dragleave outside tabContainer but still in window relaxes shifts to numeric 0px & softly dims dragged card
    doc.dispatchEvent({ type: "dragleave", target: tab0, relatedTarget: outsideEl });
    assert.equal(tab0.style.getPropertyValue("transform"), "translate3d(0, 0px, 0)");
    assert.equal(f1.group.style.getPropertyValue("opacity"), "0.85");

    // 8. dragleave outside window completely (relatedTarget = null) fades dragged card out
    doc.dispatchEvent({ type: "dragleave", target: tab0, relatedTarget: null });
    assert.equal(f1.group.style.getPropertyValue("opacity"), "0");

    // 9. Drop restores ALL inline drag/shift styles & runs smooth Zen-style fade-in + landing settle WAAPI!
    doc.dispatchEvent({ type: "drop" });
    assert.equal(f1.group.hasAttribute("data-zao-dragging-folder"), false);
    assert.equal(f1.group.hasAttribute(ATTR_DRAG_COLLAPSE), false);
    assert.equal(f1.group.collapsed, true, "Already-collapsed folder stays collapsed after drop");
    assert.equal(f1.group.style.getPropertyValue("transform"), "");
    assert.equal(f1.group.style.getPropertyValue("filter"), "");
    assert.equal(f1.group.style.getPropertyValue("pointer-events"), "");
    assert.equal(f1.group.style.getPropertyValue("opacity"), "");
    assert.equal(f1.group.style.getPropertyValue("z-index"), "1", "Restores original inline z-index cleanly");
    assert.equal(tab0.hasAttribute("data-zao-drag-shift"), false);
    assert.equal(tab0.style.getPropertyValue("transition"), "");
    assert.equal(tab2.hasAttribute("data-zao-drag-shift"), false);
    assert.equal(tab2.style.getPropertyValue("transition"), "opacity 120ms ease", "Restores original inline transition cleanly");
    assert.equal(tab2.style.getPropertyPriority("transition"), "");
    assert.equal(f3.group.hasAttribute("data-zao-drag-shift"), false);
    assert.equal(f3.group.style.getPropertyValue("transition"), "");

    // Smooth drop fade-in & landing settle WAAPI played on real folder box (so Zia tab-group card & header settle together)
    assert.equal(f1.group._animations.length, 1, "Drop runs smooth fade-in & landing settle WAAPI on folder box");
    const landing = f1.group._animations[0];
    assert.equal(landing.keyframes[0].opacity, 0.72);
    assert.equal(landing.keyframes[1].opacity, 1);
    assert.equal(landing.id, ZIA_LANDING_ANIM_ID);
    assert.match(landing.keyframes[0].transform, /translate3d\(0, -?\d+px, 0\)/);
    assert.equal(landing.keyframes[1].transform, "translate3d(0, 0, 0)");
    assert.equal(landing.options.duration, LANDING_SETTLE_DURATION_MS);
    assert.equal(landing.options.easing, LANDING_SETTLE_EASING);
    assert.equal(landing.options.fill, "none");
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
    assert.equal(zenSibling.group.style.getPropertyValue("transform"), "translate3d(0, 0px, 0)");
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

    // 1. Hovering same-section collapsed tab-group center (clientY = 234, inside 5px hysteresis band):
    // collapsedTarget has NOT shifted yet, so WYSIWYG keeps origin no-op (dropElement = null) & never drop-into;
    // pushing past midpoint+hysteresis (clientY = 240) shifts collapsedTarget UP and targets the open gap before expandedTarget!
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
    assert.equal(dragData.dropElement, null, "Unshifted origin slot in hysteresis band stays no-op (WYSIWYG)");
    assert.equal(tabContainer.hasAttribute("movingtab-addToGroup"), false);
    assert.ok(highlightClears > 0);

    const evPastCollapsed = {
      type: "dragover",
      target: collapsedTarget.labelEl,
      clientY: 240,
      dataTransfer: {
        types: ["application/x-moz-tabbrowser-tab"],
        mozGetDataAt: () => dragged.labelEl,
      },
    };
    doc.dispatchEvent(evPastCollapsed);
    service.handle_dragover(evPastCollapsed);
    assert.equal(collapsedTarget.group.style.getPropertyValue("transform"), "translate3d(0, -36px, 0)");
    assert.equal(dragData.shouldDropIntoCollapsedTabGroup, false);
    assert.equal(dragData.shouldCreateGroupOnDrop, false);
    assert.equal(dragData.dropElement, expandedTarget.group, "WYSIWYG targets gap right after collapsedTarget / before expandedTarget");
    assert.equal(dragData.dropBefore, true);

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

    // 3. On normal start, folder is NOT marked dragging during nativeStart, then real element lifts after
    doc.dispatchEvent({ type: "dragstart", target: f1.labelEl, clientY: 18 });
    assert.equal(f1.group.hasAttribute("data-zao-dragging-folder"), false, "dragstart waits for nativeStart");
    service.startTabDrag({ clientY: 18 }, f1.labelEl, {});
    assert.equal(hiddenDuringNativeStart, false);
    assert.equal(f1.group.getAttribute("data-zao-dragging-folder"), "true");
    assert.equal(doc.querySelector(".zao-folder-drag-preview"), null);
    assert.match(f1.group.style.getPropertyValue("transform"), /translate3d\(0, 0px, 0\)/);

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

// ─── 8. display:contents real-header drag, inline transition save/restore, hysteresis & landing settle ─

test("display:contents folder translates real header (preserving Zia/Zen DOM), resists midpoint ping-ponging, and restores inline styles + priorities", () => {
  const { doc, makeEl } = createDragDom();
  const tabContainer = makeEl("div");
  const ws = makeEl("zen-workspace");
  const strip = makeEl("div");

  // Both folders use display:contents (matching native Firefox/Zen tab-group CSS!)
  const fA = makeFolder(makeEl, {
    id: "fa-contents",
    label: "Hermes Agent Tools",
    top: 0,
    height: 36,
    collapsed: true,
    display: "contents",
  });
  const fB = makeFolder(makeEl, {
    id: "fb-contents",
    label: "Antigravity Plugins",
    top: 36,
    height: 36,
    collapsed: true,
    display: "contents",
  });
  const fC = makeFolder(makeEl, {
    id: "fc-contents",
    label: "Google AI Promos",
    top: 72,
    height: 36,
    collapsed: true,
    display: "contents",
  });

  // Pre-existing inline styles & priorities (including Zia-like !important transition on sibling header)
  fA.header.style.setProperty("filter", "brightness(1.02)", "");
  fB.header.style.setProperty("transition", "background-color 180ms ease", "important");
  fB.header.style.setProperty("will-change", "opacity", "");

  strip.appendChild(fA.group);
  strip.appendChild(fB.group);
  strip.appendChild(fC.group);
  ws.appendChild(strip);
  tabContainer.appendChild(ws);
  doc.body.appendChild(tabContainer);

  // Mirror real browser: live getBoundingClientRect reflects translate3d on fB.header
  const getHeaderRectWithShift = (header) => {
    const t = header.style.getPropertyValue("transform");
    const m = /translate3d\([^,]+,\s*(-?\d+)px/.exec(t);
    const dy = m ? Number(m[1]) : 0;
    return { ...header._rect, top: header._rect.top + dy, bottom: header._rect.bottom + dy };
  };
  fB.header.getBoundingClientRect = () => getHeaderRectWithShift(fB.header);

  // Track transform writes on fB.header to ensure unchanged targetIndex never resets/interrupts CSS transition
  let fBTransformWrites = 0;
  const origSetProp = fB.header.style.setProperty.bind(fB.header.style);
  const origRemoveProp = fB.header.style.removeProperty.bind(fB.header.style);
  fB.header.style.setProperty = (prop, val, prio) => {
    if (prop === "transform") fBTransformWrites++;
    return origSetProp(prop, val, prio);
  };
  fB.header.style.removeProperty = (prop) => {
    if (prop === "transform") fBTransformWrites++;
    return origRemoveProp(prop);
  };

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
    getComputedStyle: (el) => {
      if (el === fA.header) {
        return { display: "flex", visibility: "visible", position: "relative", filter: "brightness(1.02)", getPropertyValue: () => "" };
      }
      return el._computed || { display: "flex", visibility: "visible", position: "relative", getPropertyValue: () => "" };
    },
    addEventListener() {},
    removeEventListener() {},
  };

  setupGroupDrag(win);
  try {
    service.startTabDrag({ clientY: 18 }, fA.labelEl, {});

    // 1. display:contents folder translates fA.header directly (NOT 0x0 fA.group!)
    assert.equal(win._zaoGroupDrag.getActiveDrag().dragTarget, fA.header);
    assert.equal(fA.group.style.getPropertyValue("transform"), "");
    assert.equal(fA.header.style.getPropertyValue("transform"), "translate3d(0, 0px, 0)");
    assert.equal(fA.header.style.getPropertyValue("z-index"), "2147483640");
    assert.match(fA.header.style.getPropertyValue("filter"), /^brightness\(1\.02\) drop-shadow\(/);

    // 2. Sibling fB.header inline !important transition overrides pre-existing transition cleanly
    assert.equal(fB.header.style.getPropertyValue("transition"), SIBLING_SHIFT_TRANSITION);
    assert.equal(fB.header.style.getPropertyPriority("transition"), "important");

    const mkOver = (target, clientY) => ({
      type: "dragover",
      target,
      clientY,
      dataTransfer: { types: ["application/x-moz-tabbrowser-tab"], mozGetDataAt: () => fA.labelEl },
    });

    // 3. Drag past fB midpoint + hysteresis (54 + 5 = 59) -> fB shifts UP -36px cleanly (1 transform write!)
    fBTransformWrites = 0;
    doc.dispatchEvent(mkOver(fB.labelEl, 60));
    assert.equal(fB.header.style.getPropertyValue("transform"), "translate3d(0, -36px, 0)");
    assert.equal(fBTransformWrites, 1);

    // 4. Cursor remains in vacant gap (event.target flips from fB to strip!) and wiggles near midpoint 54 (52, 56, 50)
    // -> NO ping-ponging, ZERO redundant transform writes, fB stays rock-solid at -36px!
    doc.dispatchEvent(mkOver(strip, 56));
    doc.dispatchEvent(mkOver(strip, 52));
    doc.dispatchEvent(mkOver(fB.labelEl, 50));
    assert.equal(fB.header.style.getPropertyValue("transform"), "translate3d(0, -36px, 0)");
    assert.equal(fBTransformWrites, 1, "Repeated dragover inside hysteresis band must never reset/rewrite transform");

    // 5. Drop cleans up and restores EVERY original inline property + priority on both dragged & sibling headers!
    doc.dispatchEvent({ type: "drop" });
    assert.equal(fA.header.style.getPropertyValue("filter"), "brightness(1.02)");
    assert.equal(fA.header.style.getPropertyPriority("filter"), "");
    assert.equal(fA.header.style.getPropertyValue("transform"), "");
    assert.equal(fA.header.style.getPropertyValue("z-index"), "");
    assert.equal(fB.header.style.getPropertyValue("transition"), "background-color 180ms ease");
    assert.equal(fB.header.style.getPropertyPriority("transition"), "important");
    assert.equal(fB.header.style.getPropertyValue("will-change"), "opacity");
    assert.equal(fB.header.style.getPropertyValue("transform"), "");
    assert.equal(fA.header._animations.length, 1, "display:contents folder runs landing settle WAAPI on real header box");
    assert.equal(fA.group._animations.length, 0, "display:contents wrapper is never WAAPI-animated");
    assert.equal(DEFAULT_MIDPOINT_HYSTERESIS_PX, 5);
  } finally {
    teardownGroupDrag(win);
  }
});

test("drop fade-in & landing settle: coordinates with auto-re-expand, suppresses Zen handle_drop_transition only for folder drops, cancels on immediate re-drag/teardown, and respects prefers-reduced-motion", () => {
  const { doc, makeEl } = createDragDom();
  const tabContainer = makeEl("div");
  const ws = makeEl("zen-workspace");
  const strip = makeEl("div");

  const expFolder = makeFolder(makeEl, {
    id: "exp-land",
    label: "Expanded Folder",
    top: 0,
    height: 108,
    headerHeight: 36,
    collapsed: false,
  });
  const sibFolder = makeFolder(makeEl, {
    id: "sib-land",
    label: "Sibling Folder",
    top: 108,
    height: 36,
    collapsed: true,
  });
  const looseTab = makeTab(makeEl, { label: "Loose Tab", top: 144, height: 36 });

  strip.appendChild(expFolder.group);
  strip.appendChild(sibFolder.group);
  strip.appendChild(looseTab);
  ws.appendChild(strip);
  tabContainer.appendChild(ws);
  doc.body.appendChild(tabContainer);

  let nativeDropTransitionCalls = 0;
  let dragTargetTransformDuringNativeDrop = null;

  const service = {
    startTabDrag() {},
    handle_dragover() {},
    handle_drop_transition() {
      nativeDropTransitionCalls++;
    },
    handle_drop(event) {
      dragTargetTransformDuringNativeDrop = expFolder.group.style.getPropertyValue("transform");
      this.handle_drop_transition();
      // Simulate moving expFolder to y = 36 (below sibFolder)
      const d = event.dataTransfer?.mozGetDataAt?.("application/x-moz-tabbrowser-tab", 0);
      if (d === expFolder.labelEl) {
        expFolder.header._rect = { left: 8, top: 36, width: 220, height: 36, right: 228, bottom: 72 };
        expFolder.group._rect = { left: 8, top: 36, width: 220, height: 36, right: 228, bottom: 72 };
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
    gBrowser: { tabContainer },
    gReduceMotion: false,
    getComputedStyle: (el) => el._computed || { display: "flex", visibility: "visible", getPropertyValue: () => "" },
    addEventListener() {},
    removeEventListener() {},
  };

  setupGroupDrag(win);
  try {
    // 1. Drag expanded folder down to clientY = 70 (visualTop = 52), then drop at new slot top = 36 -> deltaY = +16px
    expFolder.labelEl._dragData = {};
    service.startTabDrag({ clientY: 18 }, expFolder.labelEl, {});
    assert.equal(expFolder.group.collapsed, true);

    doc.dispatchEvent({
      type: "dragover",
      target: sibFolder.labelEl,
      clientY: 70,
      dataTransfer: { types: ["application/x-moz-tabbrowser-tab"], mozGetDataAt: () => expFolder.labelEl },
    });

    service.handle_drop({
      target: sibFolder.labelEl,
      clientY: 70,
      dataTransfer: { types: ["application/x-moz-tabbrowser-tab"], mozGetDataAt: () => expFolder.labelEl },
    });

    assert.equal(dragTargetTransformDuringNativeDrop, "", "Dragged transform cleared before nativeDrop DOM move");
    assert.equal(nativeDropTransitionCalls, 0, "Zen native handle_drop_transition is suppressed during folder drop");
    assert.equal(expFolder.group.collapsed, false, "Expanded folder auto-re-expands cleanly on drop");
    assert.equal(expFolder.group.hasAttribute(ATTR_DRAG_COLLAPSE), false);
    assert.equal(expFolder.group._animations.length, 1, "Landing fade-in + settle plays on non-contents folder box (keeping Zia card + header unified)");
    const anim1 = expFolder.group._animations[0];
    assert.equal(anim1.id, ZIA_LANDING_ANIM_ID, "Landing glide sets anim.id = 'zia-land' so Zia's wipe() loop never kills it");
    assert.equal(expFolder.group.getAttribute("zia-landing"), "true", "Sets zia-landing='true' so Zia's [zia-settling] never zeroes transform mid-glide");
    assert.equal(anim1.keyframes[0].opacity, 0.72);
    assert.equal(anim1.keyframes[0].transform, "translate3d(0, 16px, 0)");
    assert.equal(anim1.keyframes[1].opacity, 1);
    assert.equal(anim1.keyframes[1].transform, "translate3d(0, 0, 0)");
    assert.equal(anim1.options.duration, LANDING_SETTLE_DURATION_MS);
    assert.equal(anim1.options.easing, LANDING_SETTLE_EASING);
    assert.equal(anim1.options.fill, "none");

    // 2. Immediately starting a new drag cancels the in-flight landing animation before measuring baseline!
    service.startTabDrag({ clientY: 54 }, expFolder.labelEl, {});
    assert.equal(anim1.cancelled, true, "Re-dragging immediately cancels in-flight landing settle WAAPI");
    assert.equal(expFolder.group.hasAttribute("zia-landing"), false, "Canceling landing clears zia-landing cleanly");

    // 3. Drop under prefers-reduced-motion: reduce skips landing WAAPI completely
    win.gReduceMotion = true;
    service.handle_drop({
      target: sibFolder.labelEl,
      clientY: 54,
      dataTransfer: { types: ["application/x-moz-tabbrowser-tab"], mozGetDataAt: () => expFolder.labelEl },
    });
    assert.equal(expFolder.group._animations.length, 1, "No landing WAAPI started under prefers-reduced-motion");

    // 4. Normal tab drop STILL runs native service.handle_drop_transition untouched!
    win.gReduceMotion = false;
    looseTab._dragData = {};
    service.handle_drop({
      target: sibFolder.labelEl,
      clientY: 120,
      dataTransfer: { types: ["application/x-moz-tabbrowser-tab"], mozGetDataAt: () => looseTab },
    });
    assert.equal(nativeDropTransitionCalls, 1, "Normal tab drop keeps Zen handle_drop_transition intact");

    // 5. Teardown cancels any in-flight landing animation and restores handle_drop_transition
    service.startTabDrag({ clientY: 54 }, expFolder.labelEl, {});
    doc.dispatchEvent({ type: "drop" });
    const anim2 = expFolder.group._animations.at(-1);
    assert.equal(anim2.cancelled, false);
    teardownGroupDrag(win);
    assert.equal(anim2.cancelled, true, "teardownGroupDrag cancels active landing animation cleanly");
    assert.equal(service.handle_drop_transition.name, "handle_drop_transition");
  } finally {
    teardownGroupDrag(win);
  }
});

test("edge auto-scroll keeps translated real dragged folder aligned with cursor and clamped inside scroll viewport", () => {
  const { doc, makeEl } = createDragDom();
  const tabContainer = makeEl("div");
  const ws = makeEl("zen-workspace");
  const strip = makeEl("div");

  strip.scrollTop = 0;
  strip.scrollHeight = 600;
  strip.clientHeight = 200;
  strip._rect = { left: 8, top: 0, width: 220, height: 200, right: 228, bottom: 200 };

  const f0 = makeFolder(makeEl, { id: "scroll-f0", label: "Top Folder", top: 0, height: 36, collapsed: true });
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

    // Drag to bottom edge (clientY = 196 -> desiredVisualTop = 178, clamped to 200 - 36 = 164!)
    doc.dispatchEvent({
      type: "dragover",
      target: tab2,
      clientY: 196,
      dataTransfer: { types: ["application/x-moz-tabbrowser-tab"], mozGetDataAt: () => f0.labelEl },
    });
    assert.equal(f0.group.style.getPropertyValue("transform"), "translate3d(0, 164px, 0)", "Clamped cleanly inside scroll viewport");

    // Auto-scroll rAF advances scrollTop -> dragTarget compensates scrollDelta so visualTop stays glued at 164!
    const [rafId, cb] = [...rafQueue.entries()][0];
    rafQueue.delete(rafId);
    cb();
    const scrolled = strip.scrollTop;
    assert.ok(scrolled > 0);
    assert.equal(
      f0.group.style.getPropertyValue("transform"),
      `translate3d(0, ${164 + scrolled}px, 0)`,
      "Auto-scroll advances translate3d by scrollDelta so real card stays glued under cursor",
    );

    doc.dispatchEvent({ type: "dragend" });
  } finally {
    teardownGroupDrag(win);
  }
});

// ─── 9. WYSIWYG drop-slot targeting against Zen shifted-rect corruption ──────

test("resolveDropPlacementFromSlot maps visual gap slots cleanly to Zen dropElement/dropBefore/animDropElementIndex", () => {
  const t0 = { id: "t0", elementIndex: 0 };
  const f1 = { id: "f1", labelElement: { elementIndex: 1 } };
  const t2 = { id: "t2", elementIndex: 2 };
  const f3 = { id: "f3", labelElement: { elementIndex: 3 } };
  const items = [
    { el: t0, top: 0, bottom: 36, left: 8, width: 220, height: 36 },
    { el: f1, top: 36, bottom: 72, left: 8, width: 220, height: 36 },
    { el: t2, top: 72, bottom: 108, left: 8, width: 220, height: 36 },
    { el: f3, top: 108, bottom: 144, left: 8, width: 220, height: 36 },
  ];

  // Origin slot -> clean no-op
  assert.deepEqual(
    resolveDropPlacementFromSlot({ items, originIndex: 1, targetIndex: 1 }),
    { dropElement: null, dropBefore: undefined, animDropElementIndex: undefined, anchorItem: null },
  );

  // Slot 0 -> before t0
  const s0 = resolveDropPlacementFromSlot({ items, originIndex: 1, targetIndex: 0 });
  assert.equal(s0.dropElement, t0);
  assert.equal(s0.dropBefore, true);
  assert.equal(s0.animDropElementIndex, 0);

  // Slot 2 -> before f3 (gap between shifted t2 and unshifted f3)
  const s2 = resolveDropPlacementFromSlot({ items, originIndex: 1, targetIndex: 2 });
  assert.equal(s2.dropElement, f3);
  assert.equal(s2.dropBefore, true);
  assert.equal(s2.animDropElementIndex, 3);

  // Slot 3 -> after f3 (past last sibling)
  const s3 = resolveDropPlacementFromSlot({ items, originIndex: 1, targetIndex: 3 });
  assert.equal(s3.dropElement, f3);
  assert.equal(s3.dropBefore, false);
  assert.equal(s3.animDropElementIndex, 4);

  // Foreign container (originIndex = -1)
  const foreignEnd = resolveDropPlacementFromSlot({ items: [items[0], items[2]], originIndex: -1, targetIndex: 2 });
  assert.equal(foreignEnd.dropElement, t2);
  assert.equal(foreignEnd.dropBefore, false);
  assert.equal(foreignEnd.animDropElementIndex, 3);
});

test("WYSIWYG drop targeting: overrides Zen shifted-rect corruption in vacated strip gap, over loose tabs, inside hysteresis band, at origin slot, and blocks #zen-essentials", () => {
  const { doc, makeEl } = createDragDom();
  const tabContainer = makeEl("div");
  const essentials = makeEl("div");
  essentials.id = "zen-essentials";
  const essentialTab = makeTab(makeEl, { label: "Essential", top: 0, height: 36, pinned: true });
  essentialTab.setAttribute("zen-essential", "true");
  essentials.appendChild(essentialTab);

  const ws = makeEl("zen-workspace");
  const strip = makeEl("div");
  strip.classList.add("zen-workspace-normal-tabs-section");

  const tab0 = makeTab(makeEl, { label: "Tab 0", top: 0, height: 36 });
  tab0.elementIndex = 0;
  const f1 = makeFolder(makeEl, { id: "wy-f1", label: "Dragged Folder", top: 36, height: 36, collapsed: true });
  f1.labelEl.elementIndex = 1;
  const tab2 = makeTab(makeEl, { label: "Tab 2", top: 72, height: 36 });
  tab2.elementIndex = 2;
  const f3 = makeFolder(makeEl, { id: "wy-f3", label: "Sibling Folder", top: 108, height: 36, collapsed: true });
  f3.labelEl.elementIndex = 3;
  const lastTab = makeTab(makeEl, { label: "Last Tab", top: 144, height: 36 });
  lastTab.elementIndex = 4;

  strip.appendChild(tab0);
  strip.appendChild(f1.group);
  strip.appendChild(tab2);
  strip.appendChild(f3.group);
  strip.appendChild(lastTab);
  ws.appendChild(strip);
  tabContainer.appendChild(essentials);
  tabContainer.appendChild(ws);
  doc.body.appendChild(tabContainer);

  const outsideEl = makeEl("div");
  doc.body.appendChild(outsideEl);

  let indicatorCalls = [];
  let clearVisualsCalls = 0;
  let nativeDropSaw = null;

  const service = {
    startTabDrag() {},
    clearDragOverVisuals() {
      clearVisualsCalls++;
    },
    _placeDropIndicator(pos) {
      indicatorCalls.push(pos);
    },
    handle_dragover(event) {
      // Simulate real Zen _animateTabMove getting confused by our shifted siblings:
      // it corrupts dropElement to lastTab (or a bogus tab with shouldDropIntoCollapsedTabGroup=true)!
      const d = event.dataTransfer.mozGetDataAt("application/x-moz-tabbrowser-tab", 0);
      if (d?._dragData) {
        d._dragData.dropElement = lastTab;
        d._dragData.dropBefore = false;
        d._dragData.animDropElementIndex = 5;
        d._dragData.shouldDropIntoCollapsedTabGroup = true;
        d._dragData.shouldCreateGroupOnDrop = true;
      }
    },
    handle_drop(event) {
      const d = event.dataTransfer.mozGetDataAt("application/x-moz-tabbrowser-tab", 0);
      nativeDropSaw = d?._dragData ? { ...d._dragData } : null;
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
    f1.labelEl._dragData = dragData;
    service.startTabDrag({ clientY: 50 }, f1.labelEl, {});

    const mkOver = (target, clientY) => ({
      type: "dragover",
      target,
      clientY,
      dataTransfer: { types: ["application/x-moz-tabbrowser-tab"], mozGetDataAt: () => f1.labelEl },
    });

    // 1. Drag over loose tab2 past midpoint+hysteresis (clientY = 96 -> slot 2: gap between tab2 & f3).
    // Even though Zen nativeOver corrupted dropElement to lastTab, WYSIWYG sync sets before f3!
    const evOverTab = mkOver(tab2, 96);
    doc.dispatchEvent(evOverTab);
    service.handle_dragover(evOverTab);
    assert.equal(dragData.dropElement, f3.group, "Overrides Zen corrupted lastTab with exact slot anchor f3");
    assert.equal(dragData.dropBefore, true);
    assert.equal(dragData.animDropElementIndex, 3);
    assert.equal(dragData.shouldDropIntoCollapsedTabGroup, false);
    assert.equal(dragData.shouldCreateGroupOnDrop, false);
    assert.equal(indicatorCalls.at(-1)?.top, 108, "Drop indicator aligns cleanly at top of unshifted f3 (gap boundary)");

    // 2. Cursor sits inside the vacated strip gap (event.target === strip!) inside f3's hysteresis band (clientY = 128 < 131).
    // f3 is STILL unshifted, so dropElement MUST stay f3 with dropBefore=true (never jumping to lastTab or flipping to false!).
    const evInGap = mkOver(strip, 128);
    doc.dispatchEvent(evInGap);
    service.handle_dragover(evInGap);
    assert.equal(f3.group.style.getPropertyValue("transform"), "translate3d(0, 0px, 0)", "f3 stays at 0px in hysteresis band");
    assert.equal(dragData.dropElement, f3.group);
    assert.equal(dragData.dropBefore, true, "Hysteresis band & dropBefore stay 100% consistent");

    // 3. Hover #zen-essentials -> blocked completely (dropElement = null, shifts relax, no indicator!)
    const indCountBeforeEss = indicatorCalls.length;
    const clearBeforeEss = clearVisualsCalls;
    const evEss = mkOver(essentialTab, 12);
    doc.dispatchEvent(evEss);
    service.handle_dragover(evEss);
    assert.equal(dragData.dropElement, null, "#zen-essentials hover blocks dropElement");
    assert.equal(dragData.dropBefore, undefined);
    assert.equal(tab2.style.getPropertyValue("transform"), "translate3d(0, 0px, 0)", "Cross-section hover relaxes sibling shifts to 0px");
    assert.ok(clearVisualsCalls > clearBeforeEss);
    assert.equal(indicatorCalls.length, indCountBeforeEss, "No drop indicator drawn over #zen-essentials");

    // 4. Return to strip and drag back to origin slot (clientY = 50 -> targetIndex = 1 === originIndex) -> clean no-op!
    const indCountBeforeOrigin = indicatorCalls.length;
    const evOrigin = mkOver(strip, 50);
    doc.dispatchEvent(evOrigin);
    service.handle_dragover(evOrigin);
    assert.equal(dragData.dropElement, null, "Origin slot sets dropElement = null (no-op) overriding Zen lastTab");
    assert.equal(dragData.dropBefore, undefined);
    assert.equal(indicatorCalls.length, indCountBeforeOrigin, "No drop indicator at origin slot");

    // 5. Drag back into slot 2 (between shifted tab2 and unshifted f3), then corrupt dropElement right before drop
    // (simulating stale Zen _dragData in vacated strip gap!) -> handle_drop lands WYSIWYG before f3!
    const evGapAgain = mkOver(strip, 98);
    doc.dispatchEvent(evGapAgain);
    service.handle_dragover(evGapAgain);
    dragData.dropElement = lastTab;
    dragData.dropBefore = false;
    dragData.shouldDropIntoCollapsedTabGroup = true;

    service.handle_drop({
      target: strip,
      clientY: 98,
      dataTransfer: { types: ["application/x-moz-tabbrowser-tab"], mozGetDataAt: () => f1.labelEl },
    });
    assert.equal(nativeDropSaw.dropElement, f3.group, "handle_drop lands in exact WYSIWYG slot despite stale Zen dropElement");
    assert.equal(nativeDropSaw.dropBefore, true);
    assert.equal(nativeDropSaw.animDropElementIndex, 3);
    assert.equal(nativeDropSaw.shouldDropIntoCollapsedTabGroup, false);

    // 6. Drag, move to slot 2, then dragleave outside tabContainer -> leftStrip prevents stale slot on drop,
    // and standalone sanitizeFolderDropData fallback still sanitizes if activeDrag is absent!
    const dragData2 = {};
    f1.labelEl._dragData = dragData2;
    service.startTabDrag({ clientY: 50 }, f1.labelEl, {});
    const evMove = mkOver(tab2, 98);
    doc.dispatchEvent(evMove);
    service.handle_dragover(evMove);
    doc.dispatchEvent({ type: "dragleave", target: tab2, relatedTarget: outsideEl });
    assert.equal(win._zaoGroupDrag.getActiveDrag().leftStrip, true);
    dragData2.dropElement = f3.labelEl;
    dragData2.dropBefore = true;
    service.handle_drop({
      target: outsideEl,
      clientY: 20,
      dataTransfer: { types: ["application/x-moz-tabbrowser-tab"], mozGetDataAt: () => f1.labelEl },
    });
    assert.equal(nativeDropSaw.dropElement, f3.group, "After dragleave outside strip, falls back cleanly to sanitizeFolderDropData");
    assert.equal(nativeDropSaw.shouldDropIntoCollapsedTabGroup, false);
  } finally {
    teardownGroupDrag(win);
  }
});

test("Zia drag parity: real row pitch (card + gap), scroll-delta baseline stability without mid-transition rect corruption, Zia CSS parity, and zen-folder yield under zia-dragging-tab", () => {
  // 1. Real row pitch includes Zia's vertical card gap (34px card + 6px gap = 40px)
  assert.equal(
    computeRowPitch(
      [
        { top: 100, height: 34 },
        { top: 140, height: 34 },
        { top: 180, height: 34 },
      ],
      0,
      34,
    ),
    40,
  );
  assert.equal(computeRowPitch([{ top: 0, height: 36 }], 0, 36), 36);

  const { doc, makeEl } = createDragDom();
  doc.documentElement.setAttribute("data-zao-zia", "true");
  const tabContainer = makeEl("div");
  const ws = makeEl("zen-workspace");
  const strip = makeEl("div");
  strip.scrollTop = 0;
  strip.scrollHeight = 600;
  strip.clientHeight = 200;
  strip._rect = { left: 8, top: 0, width: 220, height: 200, right: 228, bottom: 200 };

  // 34px tall Zia cards spaced 40px apart (6px vertical margin)
  const f1 = makeFolder(makeEl, { id: "z1", label: "Hermes", top: 0, height: 34, headerHeight: 34, collapsed: true });
  const f2 = makeFolder(makeEl, { id: "z2", label: "Plugins", top: 40, height: 34, headerHeight: 34, collapsed: true });
  const f3 = makeFolder(makeEl, { id: "z3", label: "Promos", top: 80, height: 34, headerHeight: 34, collapsed: true });
  const zf = makeFolder(makeEl, { id: "zf", label: "Native", top: 120, height: 34, headerHeight: 34, collapsed: true, tag: "zen-folder" });
  strip.appendChild(f1.group);
  strip.appendChild(f2.group);
  strip.appendChild(f3.group);
  strip.appendChild(zf.group);
  ws.appendChild(strip);
  tabContainer.appendChild(ws);
  doc.body.appendChild(tabContainer);

  let indicatorCalls = 0;
  const service = {
    _dontAnimateTabMove: false,
    startTabDrag() {},
    handle_dragover() {},
    handle_drop() {},
    clearDragOverVisuals() {},
    _placeDropIndicator() {
      indicatorCalls++;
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
    getComputedStyle: (el) => el._computed || { display: "flex", visibility: "visible", position: "static", getPropertyValue: () => "" },
    addEventListener() {},
    removeEventListener() {},
  };

  setupGroupDrag(win);
  try {
    f1.labelEl._dragData = {};
    service.startTabDrag({ clientY: 17 }, f1.labelEl, {});
    assert.equal(service._dontAnimateTabMove, true, "Suppresses Zen native _animateTabMove during folder drag");
    assert.equal(win._zaoGroupDrag.getActiveDrag().shiftHeight, 40, "Shift distance matches full 40px Zia row pitch (34px card + 6px gap)");

    const styleText = doc.getElementById("zao-group-drag-styles")?.textContent || "";
    assert.match(styleText, /tab-group:not\(\[split-view-group\]\)\[zia-shift\]/, "Includes Zia [zia-shift] tab-group CSS fix");
    assert.match(styleText, /transition:\s*transform 100ms ease-out !important/, "Uses Zia's exact 100ms ease-out glide");
    assert.match(styleText, /tab-group:not\(\[split-view-group\]\)\[zia-landing\]/, "Includes Zia [zia-landing] CSS guard");

    // Drag past f2 -> f2 shifts up by full -40px pitch, and Zia mode hides Zen's blue drop indicator bar
    const ev1 = {
      type: "dragover",
      target: f2.labelEl,
      clientY: 64,
      dataTransfer: { types: ["application/x-moz-tabbrowser-tab"], mozGetDataAt: () => f1.labelEl },
    };
    doc.dispatchEvent(ev1);
    service.handle_dragover(ev1);
    assert.equal(f2.group.style.getPropertyValue("transform"), "translate3d(0, -40px, 0)");
    assert.equal(indicatorCalls, 0, "Under Zia, sliding gap itself is the indicator (no blue drop bar)");

    // Simulate mid-transition visual rect on f2 (-12px instead of target -40px!) when scroll advances +10px:
    // onStripScroll MUST shift cached baseline purely by scrollDelta (-10px -> top=30, midY=47) instead of
    // re-reading mid-transition getBoundingClientRect() and corrupting midY!
    f2.group._rect.top = 40 - 12 - 10;
    f2.group._rect.bottom = 74 - 12 - 10;
    strip.scrollTop = 10;
    win._zaoGroupDrag.onStripScroll();
    const f2Snap = win._zaoGroupDrag.getActiveDrag().activeSnapshot.items[1];
    assert.equal(f2Snap.top, 30, "Scroll shifts baseline top purely by scrollDelta (zero mid-transition rect corruption)");
    assert.equal(f2Snap.midY, 47);

    doc.dispatchEvent({ type: "dragend" });
    assert.equal(service._dontAnimateTabMove, false, "Restores _dontAnimateTabMove cleanly on dragend");

    // macOS dragstart with clientY: 0 falls back to headerHeight / 2 (17px) instead of clamping to 0
    f2.labelEl._dragData = {};
    service.startTabDrag({ clientX: 0, clientY: 0 }, f2.labelEl, {});
    assert.equal(win._zaoGroupDrag.getActiveDrag().grabOffsetY, 17, "clientY: 0 dragstart falls back to header midpoint");
    doc.dispatchEvent({ type: "dragend" });

    // When Zia already owns a native zen-folder drag (zia-dragging-tab), group-drag yields visual control
    doc.documentElement.setAttribute("zia-dragging-tab", "true");
    service.startTabDrag({ clientY: 137 }, zf.labelEl, {});
    assert.equal(win._zaoGroupDrag.getActiveDrag(), null, "Yields visual transforms when Zia actively drives a native zen-folder");
    doc.documentElement.removeAttribute("zia-dragging-tab");
  } finally {
    teardownGroupDrag(win);
  }
});

test("v1.17.2 regressions: zen-workspace never gets position:relative, Gecko CSSOM serialization causes zero transition/transform thrash, macOS (0,0) dragover & inner-gap dragleave never reset shifts", () => {
  const { doc, makeEl } = createDragDom();
  const toolbox = makeEl("toolbox");
  toolbox.id = "navigator-toolbox";
  toolbox._rect = { left: 0, top: 0, width: 240, height: 600, right: 240, bottom: 600 };

  const tabContainer = makeEl("div");
  tabContainer._rect = { left: 0, top: 0, width: 240, height: 600, right: 240, bottom: 600 };
  const ws = makeEl("zen-workspace");
  const strip = makeEl("div");

  const f0 = makeFolder(makeEl, { id: "g0", label: "One", top: 0, height: 34, headerHeight: 34, collapsed: true });
  const f1 = makeFolder(makeEl, { id: "g1", label: "Two", top: 40, height: 34, headerHeight: 34, collapsed: true });
  const f2 = makeFolder(makeEl, { id: "g2", label: "Three", top: 80, height: 34, headerHeight: 34, collapsed: true });

  // Simulate Gecko CSSOM serialization: `100ms` -> `0.1s`, `translate3d(0, -40px, 0)` -> `translate3d(0px, -40px, 0px)`
  let f1TransitionWrites = 0;
  let f1TransformWrites = 0;
  const origSet = f1.group.style.setProperty.bind(f1.group.style);
  const origGet = f1.group.style.getPropertyValue.bind(f1.group.style);
  f1.group.style.setProperty = (prop, val, prio) => {
    if (prop === "transition") f1TransitionWrites++;
    if (prop === "transform") f1TransformWrites++;
    return origSet(prop, val, prio);
  };
  f1.group.style.getPropertyValue = (prop) => {
    const raw = origGet(prop);
    if (prop === "transition" && raw === "transform 100ms ease-out") return "transform 0.1s ease-out";
    if (prop === "transform" && raw.startsWith("translate3d(0, ")) {
      return raw.replace("translate3d(0, ", "translate3d(0px, ").replace(", 0)", ", 0px)");
    }
    return raw;
  };

  strip.appendChild(f0.group);
  strip.appendChild(f1.group);
  strip.appendChild(f2.group);
  ws.appendChild(strip);
  tabContainer.appendChild(ws);
  toolbox.appendChild(tabContainer);
  doc.body.appendChild(toolbox);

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
    getComputedStyle: () => ({ display: "flex", visibility: "visible", position: "relative", getPropertyValue: () => "" }),
    addEventListener() {},
    removeEventListener() {},
  };

  setupGroupDrag(win);
  try {
    f0.labelEl._dragData = {};
    service.startTabDrag({ clientX: 80, clientY: 17 }, f0.labelEl, {});

    // 1. CSS MUST NOT put `position: relative` on `zen-workspace` (which is natively position:absolute!)
    const styleText = (doc.getElementById("zao-group-drag-styles")?.textContent || "").replace(/\/\*[\s\S]*?\*\//g, "");
    const wsBlock = styleText.match(/(?:^|\n)[^{]*\bzen-workspace(?!-)[^{]*\{[^}]*\}/);
    assert.ok(wsBlock, "Includes dedicated zen-workspace z-index rule");
    assert.equal(
      /position\s*:/.test(wsBlock[0]),
      false,
      "zen-workspace must NEVER be overridden to position:relative (causes right-edge width overflow)",
    );
    assert.match(wsBlock[0], /z-index:\s*50 !important;/);

    // 2. Drag past f1 -> shifts f1 once, then repeated dragovers with Gecko CSSOM serialization do ZERO rewrites!
    f1TransitionWrites = 0;
    f1TransformWrites = 0;
    for (let i = 0; i < 5; i++) {
      const ev = {
        type: "dragover",
        target: f1.labelEl,
        clientX: 100,
        clientY: 64 + i,
        dataTransfer: { types: ["application/x-moz-tabbrowser-tab"], mozGetDataAt: () => f0.labelEl },
      };
      doc.dispatchEvent(ev);
      service.handle_dragover(ev);
    }
    assert.equal(f1TransformWrites, 1, "Gecko serialized translate3d(0px, -40px, 0px) must trigger ZERO redundant transform writes");
    assert.equal(f1TransitionWrites, 0, "Gecko serialized 'transform 0.1s ease-out' must trigger ZERO redundant transition writes");

    // 3. macOS bogus (clientX: 0, clientY: 0) dragover MUST NOT jump targetIndex back to 0!
    const bogusEv = {
      type: "dragover",
      target: f1.labelEl,
      clientX: 0,
      clientY: 0,
      dataTransfer: { types: ["application/x-moz-tabbrowser-tab"], mozGetDataAt: () => f0.labelEl },
    };
    doc.dispatchEvent(bogusEv);
    service.handle_dragover(bogusEv);
    assert.equal(win._zaoGroupDrag.getActiveDrag().lastTargetIndex, 1, "Bogus (0,0) dragover must preserve current targetIndex");
    assert.equal(f1TransformWrites, 1, "Bogus (0,0) dragover must NOT touch sibling transforms");

    // 4. Shadow-DOM gap target (not directly inside tabContainer.contains, but pointer inside #navigator-toolbox) keeps shifts!
    const shadowGap = { localName: "slot", host: tabContainer };
    const gapEv = {
      type: "dragover",
      target: shadowGap,
      clientX: 100,
      clientY: 66,
      dataTransfer: { types: ["application/x-moz-tabbrowser-tab"], mozGetDataAt: () => f0.labelEl },
    };
    doc.dispatchEvent(gapEv);
    service.handle_dragover(gapEv);
    assert.equal(win._zaoGroupDrag.getActiveDrag().leftStrip, false, "Shadow DOM gap inside sidebar must NOT mark leftStrip=true");
    assert.equal(f1TransformWrites, 1);

    // 5. Spurious Gecko inner-boundary dragleave with relatedTarget=null while pointer is inside sidebar rect MUST NOT reset shifts!
    doc.dispatchEvent({ type: "dragleave", target: f1.labelEl, relatedTarget: null, clientX: 100, clientY: 66 });
    assert.equal(win._zaoGroupDrag.getActiveDrag().leftStrip, false, "In-sidebar dragleave(null) must be ignored");
    assert.equal(f0.group.style.getPropertyValue("opacity"), "1", "Dragged card must NOT flash opacity:0 on inner gap dragleave");
    assert.equal(f1TransformWrites, 1);

    doc.dispatchEvent({ type: "dragend" });
  } finally {
    teardownGroupDrag(win);
  }
});
