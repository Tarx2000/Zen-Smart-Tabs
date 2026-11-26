import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  ATTR_COLLAPSING,
  ATTR_DRAG_COLLAPSE,
  ATTR_FOLDER_ACTIVE,
  ATTR_FOLDER_LOOK,
  ATTR_HAS_SELECTED,
  animateFolderToggle,
  setupFolderEngine,
  teardownFolderEngine,
} from "../modules/folder-engine.mjs";

// ─── Minimal DOM & WAAPI Test Harness ────────────────────────────────────────

const createDeferred = () => {
  let resolveFn;
  const promise = new Promise((r) => { resolveFn = r; });
  return { promise, resolve: resolveFn };
};

const createMockElement = (
  tag,
  { id = "", className = "", attrs = {}, rectHeight = 0, scrollHeight = 0, computedStyle = null } = {},
) => {
  const attrMap = new Map(Object.entries(attrs));
  const children = [];
  const listeners = new Map();
  const styleMap = new Map();
  const animations = [];

  const el = {
    nodeType: 1,
    localName: tag.toLowerCase(),
    tagName: tag.toLowerCase(),
    id,
    className,
    isConnected: true,
    parentElement: null,
    children,
    scrollHeight,
    _rectHeight: rectHeight,
    _computedStyle: computedStyle,
    _animations: animations,
    value: "",
    textContent: "",
    hidden: false,
    classList: {
      _set: new Set(className ? className.split(/\s+/).filter(Boolean) : []),
      contains(c) { return this._set.has(c); },
      add(c) { this._set.add(c); el.className = [...this._set].join(" "); },
      remove(c) { this._set.delete(c); el.className = [...this._set].join(" "); },
      toggle(c, force) {
        const next = force === undefined ? !this._set.has(c) : Boolean(force);
        if (next) this._set.add(c);
        else this._set.delete(c);
        el.className = [...this._set].join(" ");
        return next;
      },
    },
    style: {
      set overflow(v) { styleMap.set("overflow", v); },
      get overflow() { return styleMap.get("overflow") || ""; },
      set overflowX(v) { styleMap.set("overflow-x", v); },
      get overflowX() { return styleMap.get("overflow-x") || ""; },
      set overflowY(v) { styleMap.set("overflow-y", v); },
      get overflowY() { return styleMap.get("overflow-y") || ""; },
      set height(v) { styleMap.set("height", v); },
      get height() { return styleMap.get("height") || ""; },
      set display(v) { styleMap.set("display", v); },
      get display() { return styleMap.get("display") || ""; },
      setProperty(k, v) { styleMap.set(k, v); },
      getPropertyValue(k) { return styleMap.get(k) || ""; },
      removeProperty(k) { styleMap.delete(k); },
    },
    getAttribute(name) { return attrMap.has(name) ? attrMap.get(name) : null; },
    setAttribute(name, value) { attrMap.set(name, String(value)); },
    removeAttribute(name) { attrMap.delete(name); },
    hasAttribute(name) { return attrMap.has(name); },
    toggleAttribute(name, force) {
      const next = force === undefined ? !attrMap.has(name) : Boolean(force);
      if (next) attrMap.set(name, "");
      else attrMap.delete(name);
      return next;
    },
    getBoundingClientRect() {
      return { width: 200, height: el._rectHeight, top: 0, left: 0, bottom: el._rectHeight, right: 200 };
    },
    animate(keyframes, options) {
      const d = createDeferred();
      const anim = {
        keyframes,
        options,
        cancelled: false,
        finished: d.promise,
        finishNow: () => d.resolve(),
        cancel() {
          this.cancelled = true;
          d.resolve();
        },
      };
      animations.push(anim);
      return anim;
    },
    cloneNode() {
      return createMockElement(tag, {
        id: el.id,
        className: el.className,
        attrs: Object.fromEntries(attrMap),
      });
    },
    appendChild(child) {
      if (child.parentElement) {
        const idx = child.parentElement.children.indexOf(child);
        if (idx !== -1) child.parentElement.children.splice(idx, 1);
      }
      child.parentElement = el;
      children.push(child);
      return child;
    },
    prepend(child) {
      if (child.parentElement) {
        const idx = child.parentElement.children.indexOf(child);
        if (idx !== -1) child.parentElement.children.splice(idx, 1);
      }
      child.parentElement = el;
      children.unshift(child);
      return child;
    },
    after(sibling) {
      if (!el.parentElement) return;
      const idx = el.parentElement.children.indexOf(el);
      sibling.parentElement = el.parentElement;
      el.parentElement.children.splice(idx + 1, 0, sibling);
    },
    remove() {
      if (!el.parentElement) return;
      const idx = el.parentElement.children.indexOf(el);
      if (idx !== -1) el.parentElement.children.splice(idx, 1);
      el.parentElement = null;
      el.isConnected = false;
    },
    focus() {},
    select() {},
    setSelectionRange() {},
    addEventListener(type, fn, capture = false) {
      const key = `${type}:${Boolean(capture)}`;
      if (!listeners.has(key)) listeners.set(key, []);
      listeners.get(key).push(fn);
    },
    removeEventListener(type, fn, capture = false) {
      const key = `${type}:${Boolean(capture)}`;
      const arr = listeners.get(key);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx !== -1) arr.splice(idx, 1);
    },
    dispatchEvent(event) {
      event.target = event.target || el;
      for (const capture of [true, false]) {
        const key = `${event.type}:${capture}`;
        for (const fn of [...(listeners.get(key) || [])]) {
          fn(event);
          if (event._immediateStopped) return !event.defaultPrevented;
        }
      }
      return !event.defaultPrevented;
    },
    matches(selector) {
      return selector.split(",").map((s) => s.trim()).some((part) => {
        if (part === ".tab-group-label-container") return el.className.split(/\s+/).includes("tab-group-label-container");
        if (part === ".tab-group-container") return el.className.split(/\s+/).includes("tab-group-container");
        if (part === ".tab-group-label") return el.className.split(/\s+/).includes("tab-group-label");
        if (part === ".zao-folder-rename-input") return el.className.split(/\s+/).includes("zao-folder-rename-input");
        if (part === ".tab-group-folder-icon") return el.className.split(/\s+/).includes("tab-group-folder-icon");
        if (part === ".zao-folder-tab-count") return el.className.split(/\s+/).includes("zao-folder-tab-count");
        if (part === "tab-group") return el.localName === "tab-group";
        if (part === "zen-folder") return el.localName === "zen-folder";
        if (part === "zen-library") return el.localName === "zen-library";
        if (part === "tab-group[collapsed]:not([split-view-group])") {
          return el.localName === "tab-group" && el.hasAttribute("collapsed") && !el.hasAttribute("split-view-group");
        }
        if (part === "tab-group:not([split-view-group])") {
          return el.localName === "tab-group" && !el.hasAttribute("split-view-group");
        }
        if (part === `tab-group[${ATTR_FOLDER_LOOK}]` || part === `[${ATTR_FOLDER_LOOK}]`) {
          return el.hasAttribute(ATTR_FOLDER_LOOK);
        }
        if (part === `tab[${ATTR_FOLDER_ACTIVE}]` || part === `[${ATTR_FOLDER_ACTIVE}]`) {
          return el.hasAttribute(ATTR_FOLDER_ACTIVE);
        }
        if (part === "tab[selected]") {
          return el.localName === "tab" && (el.selected || el.hasAttribute("selected"));
        }
        if (part === "tab") return el.localName === "tab";
        if (part === "svg") return el.localName === "svg";
        return false;
      });
    },
    closest(selector) {
      let cur = el;
      while (cur) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelectorAll(selector) {
      const results = [];
      if (selector.startsWith(":scope > ")) {
        const rest = selector.slice(":scope > ".length);
        const parts = rest.split(" > ");
        const walkChain = (nodes, depth) => {
          for (const node of nodes) {
            if (node.matches(parts[depth])) {
              if (depth === parts.length - 1) results.push(node);
              else walkChain(node.children, depth + 1);
            }
          }
        };
        walkChain(el.children, 0);
        return results;
      }
      const walk = (node) => {
        for (const c of node.children) {
          if (c.matches(selector)) results.push(c);
          walk(c);
        }
      };
      walk(el);
      return results;
    },
    querySelector(selector) {
      return el.querySelectorAll(selector)[0] || null;
    },
  };
  return el;
};

const createFolderFixture = ({ tabCount = 3, activeIndex = -1, extraGroupAttrs = {} } = {}) => {
  const group = createMockElement("tab-group", {
    id: "grp-1",
    attrs: { label: "Work", [ATTR_FOLDER_LOOK]: "true", ...extraGroupAttrs },
  });
  const header = createMockElement("div", { className: "tab-group-label-container" });
  const label = createMockElement("label", { className: "tab-group-label" });
  header.appendChild(label);
  group.appendChild(header);

  const container = createMockElement("div", {
    className: "tab-group-container",
    scrollHeight: tabCount * 36,
    rectHeight: tabCount * 36,
  });
  group.appendChild(container);

  const tabs = [];
  for (let i = 0; i < tabCount; i++) {
    const isActive = i === activeIndex;
    const tab = createMockElement("tab", {
      id: `tab-${i}`,
      attrs: isActive ? { selected: "true", [ATTR_FOLDER_ACTIVE]: "true" } : { "aria-hidden": "true" },
      rectHeight: 36,
    });
    if (isActive) tab.selected = true;
    container.appendChild(tab);
    tabs.push(tab);
  }
  return { group, header, label, container, tabs };
};

const createMockEvent = (type, target) => ({
  type,
  target,
  defaultPrevented: false,
  _stopped: false,
  _immediateStopped: false,
  screenX: 100,
  screenY: 120,
  preventDefault() { this.defaultPrevented = true; },
  stopPropagation() { this._stopped = true; },
  stopImmediatePropagation() { this._immediateStopped = true; },
});

/**
 * Strip `:where(...)` arguments (balanced parentheses) from a CSS selector so
 * we can assert the Zia (0,3,x) specificity contract statically.
 */
const stripWhereArgs = (selector) => {
  let out = "";
  let i = 0;
  while (i < selector.length) {
    if (selector.startsWith(":where(", i)) {
      i += ":where(".length;
      let depth = 1;
      while (i < selector.length && depth > 0) {
        if (selector[i] === "(") depth += 1;
        else if (selector[i] === ")") depth -= 1;
        i += 1;
      }
      continue;
    }
    out += selector[i];
    i += 1;
  }
  return out;
};

// ─── 1. CSS Contract & Zia Specificity Audit Tests ───────────────────────────

test("CSS collapse rules allow mid-collapse WAAPI, honor data-zao-drag-collapse, and preserve split-view, drag-image & Library guards", () => {
  const root = process.cwd();
  const userChrome = readFileSync(resolve(root, "userChrome.css"), "utf8");
  const folderCss = readFileSync(resolve(root, "styles/folder-engine.css"), "utf8");
  const libraryCss = readFileSync(resolve(root, "styles/folder-library.css"), "utf8");

  assert.ok(
    userChrome.includes(
      'tab-group[collapsed]:not([split-view-group]):not([drag-image]):not([data-zao-collapsing="true"]) tab[aria-hidden="true"]',
    ),
    "userChrome.css must guard tab[aria-hidden='true'] collapse rule with :not([data-zao-collapsing=\"true\"])",
  );
  assert.ok(
    userChrome.includes(
      'tab-group[collapsed]:not([split-view-group]):not([drag-image]):not([data-zao-collapsing="true"]) > .tab-group-container > :is(tab-group, zen-folder)',
    ),
    "userChrome.css must guard nested subfolder collapse rule with :not([data-zao-collapsing=\"true\"])",
  );
  assert.ok(
    folderCss.includes(
      '#tabbrowser-tabs tab-group[collapsed][data-zao-drag-collapse="true"]:not([split-view-group]):not([drag-image]) > .tab-group-container',
    ),
    "styles/folder-engine.css must immediately hide .tab-group-container during data-zao-drag-collapse",
  );
  assert.ok(
    folderCss.includes(
      '#tabbrowser-tabs tab-group[collapsed][data-zao-collapsing="true"]:not([data-zao-drag-collapse="true"]):not([split-view-group]):not([drag-image]) > .tab-group-container > tab:not([zen-empty-tab]):not([atg-folder-active]):not([selected])',
    ),
    "styles/folder-engine.css must keep direct child tabs visible during data-zao-collapsing unless drag-collapsed",
  );
  assert.ok(
    folderCss.includes(
      '#tabbrowser-tabs tab-group[collapsed]:not([data-zao-drag-collapse="true"]):not([split-view-group]) .tab-group-container tab[atg-folder-active]',
    ),
    "styles/folder-engine.css must hide active tabs during drag-collapse for compact single-row geometry",
  );
  assert.ok(
    folderCss.includes("user-select: none !important;"),
    "styles/folder-engine.css should prevent accidental label text selection during rapid toggling",
  );
  // Jitter-free GPU-composited tab-count pill cross-fade (no layout max-width/min-width/padding animation)
  assert.ok(
    folderCss.includes("opacity: 0;\n  transform: scale(0.82);") &&
      folderCss.includes("opacity: 1;\n  transform: scale(1);"),
    "styles/folder-engine.css must smoothly cross-fade and scale .zao-folder-tab-count",
  );
  const countBlock = folderCss.slice(
    folderCss.indexOf("/* ---- Q7 Jitter-free"),
    folderCss.indexOf("/* ---- Inline folder rename input"),
  );
  assert.ok(
    !countBlock.includes("max-width") && !countBlock.includes("padding 180ms"),
    ".zao-folder-tab-count must not animate layout-thrashing max-width/padding properties",
  );

  // Native Zen luminous glow tokens & squircle corner-shape (avoiding box-shadow IACVT)
  const concreteBaseShadow = "0 0.8px 1.5px 0px light-dark(rgba(0, 0, 0, 0.15), rgba(0, 0, 0, 0.05))";
  assert.ok(
    folderCss.includes("--tab-background-color-selected") &&
      folderCss.includes(concreteBaseShadow) &&
      folderCss.includes("corner-shape: superellipse(var(--zen-squircle-value, 1.3))"),
    "styles/folder-engine.css must use Zen's native selected surface, concrete base shadow & squircle corner-shape",
  );
  assert.ok(
    !folderCss.includes("var(--tab-box-shadow-selected") &&
      !libraryCss.includes("var(--tab-box-shadow-selected") &&
      !userChrome.includes("var(--tab-box-shadow-selected"),
    "comma-separated box-shadow lists must not use var(--tab-box-shadow-selected) (IACVT when 'none')",
  );
  assert.ok(
    libraryCss.includes(concreteBaseShadow) && userChrome.includes(concreteBaseShadow),
    "styles/folder-library.css and userChrome.css must use Zen's concrete base shadow in glow stacks",
  );
  assert.ok(
    !userChrome.includes(".zao-backup-btn:active"),
    "userChrome.css must not duplicate .zao-backup-btn:active press scale owned by settings-ui.css",
  );
  assert.ok(
    folderCss.includes("scale: var(--zen-active-tab-scale, 0.985);"),
    "styles/folder-engine.css must match Zen's native tab active press scale",
  );

  // Library shadow-DOM SVG icon + reduced-motion parity
  assert.ok(
    libraryCss.includes(".tab-group-folder-icon") &&
      libraryCss.includes('svg[state="open"] .back') &&
      libraryCss.includes('svg[active="true"] .dots') &&
      libraryCss.includes("@media (prefers-reduced-motion: reduce)"),
    "styles/folder-library.css must style 3D folder SVGs in Shadow DOM and respect prefers-reduced-motion",
  );

  // userChrome.css wand idle GPU optimization & color-strength [atg-folder-look] guard
  assert.ok(
    userChrome.includes("tab-group[data-zao-color-strength]:not([split-view-group]):not(.zao-minimal):not([atg-folder-look])"),
    "userChrome.css must not paint raw rectangular label fills over [atg-folder-look] headers",
  );
  assert.ok(
    !userChrome.includes("transform: translateY(12px)") && userChrome.includes("translate3d(0, 12px, 0)"),
    "userChrome.css toast & dialog animations should use GPU-composited translate3d",
  );
});

test("Zia (0,3,x) specificity contract: header block has zero #id and zero bare :root outside :where(...)", () => {
  const folderCss = readFileSync(resolve(process.cwd(), "styles/folder-engine.css"), "utf8");
  const start = folderCss.indexOf("tab-group[atg-folder-look]:not([split-view-group]) {");
  const end = folderCss.indexOf("/* ---- Nested subfolder visual indentation ---- */");
  assert.ok(start > 0 && end > start, "folder header CSS block must be present");

  const headerBlock = folderCss.slice(start, end);
  // Inspect every selector line (lines ending in `{` or `,`, excluding `@media` and comments).
  const selectorLines = headerBlock
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line &&
        !line.startsWith("/*") &&
        !line.startsWith("*") &&
        !line.startsWith("@") &&
        (line.endsWith("{") || line.endsWith(",")),
    );

  for (const line of selectorLines) {
    const cleaned = stripWhereArgs(line);
    assert.ok(
      !/#[a-zA-Z_-]/.test(cleaned),
      `Zia contract violation — #id outside :where() in header block: ${line}`,
    );
    assert.ok(
      !cleaned.includes(":root"),
      `Zia contract violation — :root outside :where() in header block: ${line}`,
    );
    assert.ok(
      !/:hover\b/.test(cleaned) && !/:active\b/.test(cleaned),
      `Zia contract violation — :hover/:active outside :where() inflates specificity to (0,4,x): ${line}`,
    );
  }
});

// ─── 2. Drag-Collapse Cooperation Contract Tests (@folder-drag) ──────────────

test("animateFolderToggle immediately cancels in-flight toggle and skips slow close WAAPI on data-zao-drag-collapse", async () => {
  const { group, container, tabs } = createFolderFixture({ tabCount: 3 });
  const win = { closed: false, setTimeout, clearTimeout };

  // Start an open animation mid-flight
  animateFolderToggle(win, group, false);
  const inFlightAnim = container._animations[0];
  assert.ok(inFlightAnim, "open animation should start");
  assert.equal(inFlightAnim.cancelled, false);
  assert.equal(container.style.overflowY, "clip");

  // @folder-drag marks data-zao-drag-collapse="true" and collapses synchronously
  group.setAttribute(ATTR_DRAG_COLLAPSE, "true");
  group.setAttribute("collapsed", "");
  animateFolderToggle(win, group, true);

  assert.equal(inFlightAnim.cancelled, true, "in-flight animation must be cancelled immediately");
  assert.equal(container._animations.length, 1, "no slow close WAAPI should launch during drag-collapse");
  assert.equal(group.hasAttribute(ATTR_COLLAPSING), false, "ATTR_COLLAPSING must be cleared immediately");
  assert.equal(container.style.overflowY, "", "inline overflow-y must be cleared immediately");
  assert.equal(container.style.overflowX, "", "inline overflow-x must be cleared immediately");
  assert.equal(container.style.height, "", "inline height must be cleared immediately");

  // On drop/dragend: @folder-drag removes data-zao-drag-collapse and expands -> smooth open WAAPI runs
  group.removeAttribute(ATTR_DRAG_COLLAPSE);
  group.removeAttribute("collapsed");
  animateFolderToggle(win, group, false);

  assert.equal(container._animations.length, 2, "smooth open WAAPI must run cleanly once drag-collapse is removed");
  assert.deepEqual(container._animations[1].keyframes, [{ height: "0px" }, { height: "108px" }]);
  assert.equal(tabs[0]._animations.length, 2);

  // Settle cleanly
  container._animations[1].finishNow();
  for (const t of tabs) for (const a of t._animations) a.finishNow();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(container.style.overflowY, "");
});

test("setupFolderEngine MutationObserver cooperates with data-zao-drag-collapse and ignores redundant collapsed writes", async () => {
  const docEl = createMockElement("window");
  const tabContainer = createMockElement("tabs", { id: "tabbrowser-tabs" });
  const { group, container, tabs } = createFolderFixture({ tabCount: 3, activeIndex: 0 });
  // Remove pre-set active attr so we verify drag-collapse does not mark ATTR_FOLDER_ACTIVE
  tabs[0].removeAttribute(ATTR_FOLDER_ACTIVE);
  tabContainer.appendChild(group);

  let observerCb = null;
  class CapturingMutationObserver {
    constructor(cb) { observerCb = cb; }
    observe() {}
    disconnect() {}
  }

  const mockDoc = {
    documentElement: docEl,
    body: tabContainer,
    createElement: (tag) => createMockElement(tag),
    createElementNS: (_ns, tag) => createMockElement(tag),
    getElementById: () => null,
    querySelector: (sel) => tabContainer.querySelector(sel),
  };

  const win = {
    closed: false,
    document: mockDoc,
    gBrowser: { tabContainer },
    MutationObserver: CapturingMutationObserver,
    setTimeout,
    clearTimeout,
  };

  setupFolderEngine(win);
  try {
    // 1. Drag-collapse on an expanded folder with an active tab -> skips WAAPI & skips ATTR_FOLDER_ACTIVE
    group.setAttribute(ATTR_DRAG_COLLAPSE, "true");
    group.setAttribute("collapsed", "");
    observerCb([
      { type: "attributes", attributeName: ATTR_DRAG_COLLAPSE, target: group },
      { type: "attributes", attributeName: "collapsed", target: group },
    ]);
    assert.equal(container._animations.length, 0, "drag-collapse must skip close WAAPI");
    assert.equal(group.hasAttribute(ATTR_COLLAPSING), false);
    assert.equal(tabs[0].hasAttribute(ATTR_FOLDER_ACTIVE), false, "drag-collapse must not keep active tab expanded");

    // 2. Drop/dragend removes data-zao-drag-collapse and expands -> smooth open animation runs!
    group.removeAttribute(ATTR_DRAG_COLLAPSE);
    group.removeAttribute("collapsed");
    observerCb([
      { type: "attributes", attributeName: ATTR_DRAG_COLLAPSE, target: group },
      { type: "attributes", attributeName: "collapsed", target: group },
    ]);
    assert.equal(container._animations.length, 1, "post-drop expand must run smooth open animation");

    // Finish open animation
    container._animations[0].finishNow();
    for (const t of tabs) for (const a of t._animations) a.finishNow();
    await new Promise((r) => setTimeout(r, 0));

    // 3. Normal user collapse -> runs close animation
    group.setAttribute("collapsed", "");
    observerCb([{ type: "attributes", attributeName: "collapsed", target: group }]);
    assert.equal(container._animations.length, 2, "normal collapse runs close WAAPI");
    assert.equal(tabs[0].getAttribute(ATTR_FOLDER_ACTIVE), "true");

    // Finish close animation
    container._animations[1].finishNow();
    for (const t of tabs) for (const a of t._animations) a.finishNow();
    await new Promise((r) => setTimeout(r, 0));

    // 4. Redundant collapsed attribute mutation when already collapsed -> NO phantom animation!
    group.setAttribute("collapsed", "true");
    observerCb([{ type: "attributes", attributeName: "collapsed", target: group }]);
    assert.equal(container._animations.length, 2, "redundant collapsed write must NOT trigger phantom animation");

    // 5. ATTR_HAS_SELECTED syncs on TabSelect
    assert.equal(group.getAttribute(ATTR_HAS_SELECTED), "true");
    tabs[0].selected = false;
    tabs[0].removeAttribute("selected");
    tabContainer.dispatchEvent(createMockEvent("TabSelect", tabs[1]));
    assert.equal(group.hasAttribute(ATTR_HAS_SELECTED), false);
  } finally {
    teardownFolderEngine(win);
  }
});

// ─── 3. Smooth Close & Margin-Accurate Height Measurement Tests ──────────────

test("animateFolderToggle runs smooth reverse-stagger close animation with overflow-y:clip and clean teardown", async () => {
  const { group, container, tabs } = createFolderFixture({ tabCount: 3, activeIndex: 0 });
  const win = { closed: false, setTimeout, clearTimeout };

  animateFolderToggle(win, group, true);

  assert.equal(group.getAttribute(ATTR_COLLAPSING), "true");
  assert.equal(container.style.overflowY, "clip", "uses overflow-y: clip so horizontal glows never clip");
  assert.equal(container.style.overflowX, "visible");
  assert.equal(container._animations.length, 1);
  assert.deepEqual(container._animations[0].keyframes, [
    { height: "108px" },
    { height: "36px" },
  ]);
  assert.equal(container._animations[0].options.fill, "forwards");

  // Active tab (index 0) must stay untouched; inactive tabs (1, 2) animate out with reverse stagger.
  assert.equal(tabs[0]._animations.length, 0);
  assert.equal(tabs[1]._animations.length, 1);
  assert.equal(tabs[2]._animations.length, 1);
  assert.ok(
    tabs[1]._animations[0].options.delay > tabs[2]._animations[0].options.delay,
    "bottom tab should tuck slightly before top tab (reverse stagger)",
  );
  // Every child animation must finish within container duration (zero frozen tail)
  for (const t of [tabs[1], tabs[2]]) {
    const opt = t._animations[0].options;
    assert.ok(opt.delay + opt.duration <= container._animations[0].options.duration);
  }

  // Settle all animations and verify clean teardown
  container._animations[0].finishNow();
  tabs[1]._animations[0].finishNow();
  tabs[2]._animations[0].finishNow();
  await new Promise((r) => setTimeout(r, 0));

  assert.equal(group.hasAttribute(ATTR_COLLAPSING), false);
  assert.equal(container.style.overflow, "");
  assert.equal(container.style.overflowX, "");
  assert.equal(container.style.overflowY, "");
  assert.equal(container.style.height, "");
  assert.equal(container._animations[0].cancelled, true);
  assert.equal(tabs[1]._animations[0].cancelled, true);
});

test("animateFolderToggle accounts for active tab margins & container padding to prevent end-of-collapse height jump", () => {
  const { group, container, tabs } = createFolderFixture({ tabCount: 3, activeIndex: 0 });
  // Total scrollHeight = 3*(36+4) + 6px padding = 126px; active tab = 36+4 + 6px padding = 46px
  container.scrollHeight = 126;
  container._computedStyle = { paddingTop: "2px", paddingBottom: "4px", getPropertyValue: () => "" };
  tabs[0]._computedStyle = { display: "flex", marginTop: "2px", marginBottom: "2px" };

  const win = {
    closed: false,
    setTimeout,
    clearTimeout,
    getComputedStyle: (el) => el._computedStyle || { display: "flex", marginTop: "0px", marginBottom: "0px", getPropertyValue: () => "" },
  };

  animateFolderToggle(win, group, true);
  assert.deepEqual(container._animations[0].keyframes, [
    { height: "126px" },
    { height: "46px" },
  ]);
  // Clean up timer
  container._animations[0].finishNow();
  tabs[1]._animations[0].finishNow();
  tabs[2]._animations[0].finishNow();
});

// ─── 4. Rapid Toggle Interruptibility & Visual Continuity Tests ──────────────

test("animateFolderToggle is fully interruptible across rapid open → close → open → close preserving child opacity/Y continuity", async () => {
  const { group, container, tabs } = createFolderFixture({ tabCount: 12 });
  // Simulate computed in-flight style when interrupted mid-close
  let simulatedChildOpacity = "0.55";
  let simulatedChildTransform = "matrix(1, 0, 0, 1, 0, -2.5)";
  const win = {
    closed: false,
    setTimeout,
    clearTimeout,
    getComputedStyle: (el) => {
      if (el.localName === "tab") {
        return {
          display: "flex",
          marginTop: "0px",
          marginBottom: "0px",
          opacity: simulatedChildOpacity,
          transform: simulatedChildTransform,
        };
      }
      return { paddingTop: "0px", paddingBottom: "0px", getPropertyValue: () => "" };
    },
  };

  // 1. Start closing from full height (432px) — all 12 tabs animate (no >8 pop-in flash)
  animateFolderToggle(win, group, true);
  assert.equal(group.getAttribute(ATTR_COLLAPSING), "true");
  const closeAnim1 = container._animations[0];
  assert.deepEqual(closeAnim1.keyframes, [{ height: "432px" }, { height: "0px" }]);
  assert.equal(tabs[11]._animations.length, 1, "tabs beyond index 8 must still animate cleanly");

  // 2. Interrupt mid-flight at 180px -> expand! Must continue from sampled opacity 0.55 & Y -2.5px
  container._rectHeight = 180;
  animateFolderToggle(win, group, false);
  assert.equal(closeAnim1.cancelled, true, "prior close animation must be cancelled");
  assert.equal(group.hasAttribute(ATTR_COLLAPSING), false, "ATTR_COLLAPSING must clear immediately on expand");
  const openAnim1 = container._animations[1];
  assert.deepEqual(openAnim1.keyframes, [{ height: "180px" }, { height: "432px" }]);
  assert.equal(openAnim1.options.fill, "both");
  assert.ok(openAnim1.options.duration < 245, "mid-flight interruption scales duration proportionally");
  assert.deepEqual(tabs[0]._animations[1].keyframes[0], {
    opacity: 0.55,
    transform: "translate3d(0, -2.5px, 0)",
  });

  // 3. Interrupt mid-expand with collapse! Verify ATTR_COLLAPSING is ALREADY set
  // BEFORE measuring container.getBoundingClientRect() and sampling child computed styles
  // so Gecko never flushes `display: none` onto inactive children during mid-flight sampling.
  container._rectHeight = 300;
  simulatedChildOpacity = "0.8";
  simulatedChildTransform = "matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -1, 0, 1)";
  group.setAttribute("collapsed", "");
  const collapsingAtRectRead = [];
  const collapsingAtChildSample = [];
  const origGetRect = container.getBoundingClientRect;
  container.getBoundingClientRect = function () {
    collapsingAtRectRead.push(group.getAttribute(ATTR_COLLAPSING));
    return origGetRect.call(this);
  };
  const origGetComputedStyle = win.getComputedStyle;
  win.getComputedStyle = (el) => {
    if (el.localName === "tab") {
      collapsingAtChildSample.push(group.getAttribute(ATTR_COLLAPSING));
    }
    return origGetComputedStyle(el);
  };

  animateFolderToggle(win, group, true);
  container.getBoundingClientRect = origGetRect;
  win.getComputedStyle = origGetComputedStyle;

  assert.equal(
    collapsingAtRectRead[0],
    "true",
    "ATTR_COLLAPSING must be 'true' BEFORE reading inFlightHeight when interrupting expand with collapse",
  );
  assert.ok(
    collapsingAtChildSample.length > 0 && collapsingAtChildSample.every((v) => v === "true"),
    "ATTR_COLLAPSING must be 'true' BEFORE sampling child opacity/transform when interrupting expand with collapse",
  );
  assert.equal(openAnim1.cancelled, true);
  assert.equal(group.getAttribute(ATTR_COLLAPSING), "true");
  const closeAnim2 = container._animations[2];
  assert.deepEqual(closeAnim2.keyframes, [{ height: "300px" }, { height: "0px" }]);
  assert.deepEqual(tabs[0]._animations[2].keyframes[0], {
    opacity: 0.8,
    transform: "translate3d(0, -1px, 0)",
  });

  // 4. Finish final close cleanly
  closeAnim2.finishNow();
  for (const t of tabs) {
    for (const a of t._animations) a.finishNow();
  }
  await new Promise((r) => setTimeout(r, 0));

  assert.equal(group.hasAttribute(ATTR_COLLAPSING), false);
  assert.equal(container.style.overflowY, "");
  assert.equal(container.style.height, "");
  assert.equal(tabs[0].getAttribute("aria-hidden"), "true");
});

// ─── 5. Reduced Motion, Hidden Workspace & Nested Folder Guard Tests ─────────

test("animateFolderToggle respects prefers-reduced-motion and guards split-view, drag-image, hidden workspace, collapsed parent & Library copies", () => {
  const { group, container } = createFolderFixture({ tabCount: 3 });

  // Reduced motion
  group.setAttribute(ATTR_COLLAPSING, "true");
  animateFolderToggle({ closed: false, gReduceMotion: true }, group, true);
  assert.equal(container._animations.length, 0);
  assert.equal(group.hasAttribute(ATTR_COLLAPSING), false);

  // Split-view group
  const split = createFolderFixture({ tabCount: 2, extraGroupAttrs: { "split-view-group": "true" } });
  animateFolderToggle({ closed: false }, split.group, true);
  assert.equal(split.container._animations.length, 0);

  // Drag image
  const drag = createFolderFixture({ tabCount: 2, extraGroupAttrs: { "drag-image": "true" } });
  animateFolderToggle({ closed: false }, drag.group, true);
  assert.equal(drag.container._animations.length, 0);

  // Inactive workspace hidden group
  const hiddenWs = createFolderFixture({ tabCount: 2, extraGroupAttrs: { "atg-ws-hidden": "true" } });
  animateFolderToggle({ closed: false }, hiddenWs.group, true);
  assert.equal(hiddenWs.container._animations.length, 0);

  // Nested folder inside an already-collapsed parent folder
  const parent = createFolderFixture({ tabCount: 0, extraGroupAttrs: { collapsed: "" } });
  const nested = createFolderFixture({ tabCount: 2 });
  parent.container.appendChild(nested.group);
  animateFolderToggle({ closed: false }, nested.group, true);
  assert.equal(nested.container._animations.length, 0);

  // Zen Library copy (descendant of <zen-library>)
  const zenLib = createMockElement("zen-library", { id: "zen-library" });
  const libCopy = createFolderFixture({ tabCount: 2 });
  zenLib.appendChild(libCopy.group);
  animateFolderToggle({ closed: false }, libCopy.group, true);
  assert.equal(libCopy.container._animations.length, 0);
});

// ─── 6. Fallback SVG Upgrade When zen-folder Defines ─────────────────────────

test("decorateGroup upgrades fallback SVG to native zen-folder.rawIcon once zen-folder defines", async () => {
  const docEl = createMockElement("window");
  const tabContainer = createMockElement("tabs", { id: "tabbrowser-tabs" });
  const { group, header } = createFolderFixture({ tabCount: 2 });
  tabContainer.appendChild(group);

  let definedResolve;
  const definedPromise = new Promise((r) => { definedResolve = r; });
  let nativeRawIcon = null;

  const mockDoc = {
    documentElement: docEl,
    body: tabContainer,
    createElement: (tag) => createMockElement(tag),
    createElementNS: (_ns, tag) => createMockElement(tag),
    getElementById: () => null,
    querySelector: (sel) => tabContainer.querySelector(sel),
  };

  class FakeMutationObserver {
    observe() {}
    disconnect() {}
  }

  const win = {
    closed: false,
    document: mockDoc,
    gBrowser: { tabContainer },
    MutationObserver: FakeMutationObserver,
    customElements: {
      get: (name) => (name === "zen-folder" && nativeRawIcon ? { rawIcon: nativeRawIcon } : undefined),
      whenDefined: () => definedPromise,
    },
    setTimeout,
    clearTimeout,
  };

  setupFolderEngine(win);
  try {
    const initialSvg = header.querySelector("svg");
    assert.ok(initialSvg, "fallback SVG should render immediately");
    assert.equal(initialSvg.getAttribute("data-zao-fallback-icon"), "true");

    // Simulate zen-folder registering with native rawIcon
    nativeRawIcon = createMockElement("svg", { attrs: { "data-native-zen-icon": "true" } });
    definedResolve();
    await new Promise((r) => setTimeout(r, 20));

    const upgradedSvg = header.querySelector("svg");
    assert.ok(upgradedSvg, "upgraded native SVG should exist");
    assert.equal(upgradedSvg.getAttribute("data-native-zen-icon"), "true");
    assert.equal(upgradedSvg.hasAttribute("data-zao-fallback-icon"), false);
  } finally {
    teardownFolderEngine(win);
  }
});

// ─── 7. Double-Click Rename Disabled + Context-Menu Rename Works ─────────────

test("double-click on folder header is suppressed (no inline rename), while Right-Click -> Rename works cleanly", () => {
  const docEl = createMockElement("window");
  const popupset = createMockElement("popupset", { id: "mainPopupSet" });
  const tabContainer = createMockElement("tabs", { id: "tabbrowser-tabs" });

  const { group, header, label } = createFolderFixture({ tabCount: 2 });
  group.label = "Work";
  tabContainer.appendChild(group);

  const zenFolder = createMockElement("zen-folder", { id: "zf-1" });
  const zfHeader = createMockElement("div", { className: "tab-group-label-container" });
  zenFolder.appendChild(zfHeader);
  tabContainer.appendChild(zenFolder);

  const splitGroup = createMockElement("tab-group", { id: "sg-1", attrs: { "split-view-group": "true" } });
  const sgHeader = createMockElement("div", { className: "tab-group-label-container" });
  splitGroup.appendChild(sgHeader);
  tabContainer.appendChild(splitGroup);

  const plainTab = createMockElement("tab", { id: "plain-tab" });
  tabContainer.appendChild(plainTab);

  const mockDoc = {
    documentElement: docEl,
    body: popupset,
    createElement: (tag) => createMockElement(tag),
    createElementNS: (_ns, tag) => createMockElement(tag),
    createXULElement: (tag) => {
      const el = createMockElement(tag);
      el.openPopupAtScreen = () => {};
      return el;
    },
    getElementById: (id) => (id === "mainPopupSet" ? popupset : null),
    querySelector: (sel) => tabContainer.querySelector(sel) || popupset.querySelector(sel),
  };

  class FakeMutationObserver {
    observe() {}
    disconnect() {}
  }

  const win = {
    closed: false,
    document: mockDoc,
    gBrowser: { tabContainer },
    MutationObserver: FakeMutationObserver,
    setTimeout,
    clearTimeout,
  };

  setupFolderEngine(win);
  try {
    // 1. Double-clicking a folder header label must be suppressed & must NOT open rename input
    const dblEvt = createMockEvent("dblclick", label);
    tabContainer.dispatchEvent(dblEvt);
    assert.equal(dblEvt.defaultPrevented, true, "dblclick on folder label must be prevented");
    assert.equal(dblEvt._stopped, true, "dblclick on folder label must stop propagation");
    assert.equal(dblEvt._immediateStopped, true, "dblclick on folder label must stop immediate propagation");
    assert.equal(docEl.hasAttribute("data-zao-renaming-folder"), false);
    assert.equal(header.querySelector(".zao-folder-rename-input"), null);

    // 2. Double-clicking a native zen-folder header must also be suppressed
    const zfDbl = createMockEvent("dblclick", zfHeader);
    tabContainer.dispatchEvent(zfDbl);
    assert.equal(zfDbl.defaultPrevented, true, "dblclick on zen-folder header must be prevented");

    // 3. Double-clicking a split-view header or a plain tab must NOT be suppressed
    const sgDbl = createMockEvent("dblclick", sgHeader);
    tabContainer.dispatchEvent(sgDbl);
    assert.equal(sgDbl.defaultPrevented, false);

    const tabDbl = createMockEvent("dblclick", plainTab);
    tabContainer.dispatchEvent(tabDbl);
    assert.equal(tabDbl.defaultPrevented, false);

    // 4. Right-Click -> Rename context menu MUST still trigger inline rename cleanly
    const ctxEvt = createMockEvent("contextmenu", header);
    tabContainer.dispatchEvent(ctxEvt);
    assert.equal(ctxEvt.defaultPrevented, true);

    const popup = popupset.children.find((c) => c.id === "zao-folder-context-menu");
    assert.ok(popup, "folder context menu should be created");
    const renameItem = popup.children.find((c) => c.id === "zao-folder-ctx-rename");
    assert.ok(renameItem, "Rename menuitem should exist");

    renameItem.dispatchEvent(createMockEvent("command", renameItem));
    assert.equal(docEl.getAttribute("data-zao-renaming-folder"), "true");

    const input = header.querySelector(".zao-folder-rename-input");
    assert.ok(input, "inline rename input should appear after Right-Click -> Rename");
    assert.equal(input.value, "Work");

    // 5. Double-clicking inside the active rename input (to select text) must NOT be prevented
    const inputDbl = createMockEvent("dblclick", input);
    tabContainer.dispatchEvent(inputDbl);
    assert.equal(inputDbl.defaultPrevented, false, "dblclick inside rename input should still select text");

    // 6. Pressing Enter commits the new name
    input.value = "Deep Work";
    input.dispatchEvent({ ...createMockEvent("keydown", input), key: "Enter" });
    assert.equal(group.label, "Deep Work");
    assert.equal(docEl.hasAttribute("data-zao-renaming-folder"), false);
  } finally {
    teardownFolderEngine(win);
  }
});
