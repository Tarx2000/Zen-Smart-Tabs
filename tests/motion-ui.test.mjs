import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  animateOverlay,
  animateSortElement,
  cancelOverlayAnimation,
  computeFlightDuration,
  createPresentationScope,
  EASE_IN_EXIT,
  EASE_OUT_EXPO,
  prefersReducedMotion,
  SETTLE_EASE,
  SPRING_EASE,
} from "../modules/sort-motion.mjs";
import { animateSidebarChanges } from "../modules/sort-animation.mjs";
import { animateLibraryChanges } from "../modules/library-sort-animation.mjs";
import { showPreviewModal } from "../modules/preview-modal.mjs";
import {
  closeMoveToFolderPopover,
  openMoveToFolderPopover,
} from "../modules/move-to-folder.mjs";
import { showToast } from "../modules/ui-toast.mjs";
import {
  buildBackupRestoreSection,
  buildRulesEditor,
  teardownRulesPrefObserver,
} from "../modules/widget.mjs";
import { setupGroupDrag, teardownGroupDrag } from "../modules/group-drag.mjs";
import {
  fetchZenColorsFromBrowser,
  openColorPopover,
  updateSwatchAppearance,
} from "../modules/color-picker.mjs";
import { CONFIG, HEX_BY_NAME, HTML_NS, PRESET_COLORS } from "../modules/config.mjs";

// ─── Minimal DOM helper for motion / UI tests ────────────────────────────────

const createDom = ({ withAnimate = false, resolveAnimImmediately = true } = {}) => {
  const createClassList = (el) => {
    const set = new Set();
    return {
      add: (...names) => names.forEach((n) => set.add(n)),
      remove: (...names) => names.forEach((n) => set.delete(n)),
      contains: (name) => set.has(name),
      toggle: (name, force) => {
        const next = force === undefined ? !set.has(name) : Boolean(force);
        if (next) set.add(name);
        else set.delete(name);
        return next;
      },
      _set: set,
      _setFromString: (str) => {
        set.clear();
        for (const token of String(str || "").split(/\s+/).filter(Boolean)) set.add(token);
      },
    };
  };

  const matchesAtom = (el, rawAtom) => {
    const s = rawAtom.trim();
    if (!s) return false;
    // Support simple :not(...) negation suffix
    const notMatch = s.match(/^(.*):not\(([^)]+)\)$/);
    if (notMatch) {
      const [, base, negated] = notMatch;
      return (!base || matchesAtom(el, base)) && !matchesAtom(el, negated);
    }
    // Support compound tag/class/id/attr tokens like `tab-group[zen-workspace-id]` or `toolbarbutton[zen-workspace-id]`
    const tokens = s.match(/(?:#[^.#[\s]+|\.[^.#[\s]+|\[[^\]]+\]|^[a-zA-Z0-9_-]+)/g);
    if (!tokens || tokens.join("") !== s) return false;
    for (const token of tokens) {
      if (token.startsWith("#")) {
        if (el.id !== token.slice(1)) return false;
      } else if (token.startsWith(".")) {
        if (!el.classList.contains(token.slice(1))) return false;
      } else if (token.startsWith("[")) {
        const inner = token.slice(1, -1);
        const eq = inner.indexOf("=");
        if (eq === -1) {
          if (!el.hasAttribute(inner)) return false;
        } else {
          const k = inner.slice(0, eq).trim();
          const v = inner.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
          if (el.getAttribute(k) !== v) return false;
        }
      } else if (el.localName !== token.toLowerCase()) {
        return false;
      }
    }
    return true;
  };

  const splitTopLevelCommas = (selector) => {
    const parts = [];
    let depth = 0;
    let start = 0;
    const str = String(selector || "");
    for (let i = 0; i < str.length; i++) {
      if (str[i] === "(") depth++;
      else if (str[i] === ")" && depth > 0) depth--;
      else if (str[i] === "," && depth === 0) {
        parts.push(str.slice(start, i));
        start = i + 1;
      }
    }
    parts.push(str.slice(start));
    return parts;
  };

  const matchesSingle = (el, sel) => {
    const trimmed = String(sel || "").trim();
    if (!trimmed) return false;
    // Handle `.parent :is(a, b)` descendant selector used in library-sort-animation
    const isMatch = trimmed.match(/^(.*)\s+:is\((.+)\)$/);
    if (isMatch) {
      const [, ancestorSel, innerList] = isMatch;
      const matchesInner = splitTopLevelCommas(innerList).some((part) => matchesAtom(el, part));
      if (!matchesInner) return false;
      let cur = el.parentElement;
      while (cur) {
        if (matchesAtom(cur, ancestorSel)) return true;
        cur = cur.parentElement;
      }
      return false;
    }
    return matchesAtom(el, trimmed);
  };

  const docListeners = new Map();
  let activeElement = null;
  const animationsLog = [];

  let doc;

  const makeEl = (tag, ns = HTML_NS) => {
    const attrs = new Map();
    const children = [];
    const listeners = new Map();
    const styleMap = new Map();
    const el = {
      nodeType: 1,
      namespaceURI: ns,
      tagName: tag.toUpperCase(),
      localName: tag.toLowerCase(),
      id: "",
      title: "",
      type: "",
      value: "",
      textContent: "",
      hidden: false,
      disabled: false,
      scrollTop: 0,
      scrollLeft: 0,
      offsetHeight: 30,
      isConnected: false,
      parentElement: null,
      get ownerDocument() { return doc; },
      get parentNode() { return this.parentElement; },
      children,
      dataset: {},
      style: {
        cssText: "",
        background: "",
        backgroundColor: "",
        display: "",
        left: "",
        top: "",
        width: "",
        height: "",
        pointerEvents: "",
        transformOrigin: "",
        clipPath: "",
        setProperty: (k, v) => styleMap.set(k, String(v)),
        getPropertyValue: (k) => styleMap.get(k) || "",
        getPropertyPriority: () => "",
        removeProperty: (k) => { styleMap.delete(k); },
      },
      _rect: { left: 0, top: 0, width: 100, height: 30, right: 100, bottom: 30 },
      getBoundingClientRect() { return this._rect; },
      focused: false,
      focus() {
        this.focused = true;
        activeElement = this;
      },
      select() {},
      open: false,
      showModal() { this.open = true; this.setAttribute("open", ""); },
      close() { this.open = false; this.removeAttribute("open"); },
      get firstChild() { return children[0] || null; },
      get className() { return [...this.classList._set].join(" "); },
      set className(v) { this.classList._setFromString(v); },
      getAttribute(k) { return k === "id" && this.id ? this.id : (attrs.has(k) ? attrs.get(k) : null); },
      setAttribute(k, v) { if (k === "id") this.id = String(v); attrs.set(k, String(v)); },
      removeAttribute(k) { if (k === "id") this.id = ""; attrs.delete(k); },
      hasAttribute(k) { return (k === "id" && Boolean(this.id)) || attrs.has(k); },
      toggleAttribute(k, force) {
        const next = force === undefined ? !this.hasAttribute(k) : Boolean(force);
        if (next) this.setAttribute(k, "");
        else this.removeAttribute(k);
        return next;
      },
      appendChild(child) {
        const attach = (node) => {
          if (node.parentElement) {
            const i = node.parentElement.children.indexOf(node);
            if (i >= 0) node.parentElement.children.splice(i, 1);
          }
          node.parentElement = this;
          const setConn = (n, val) => {
            n.isConnected = val;
            for (const c of n.children || []) setConn(c, val);
          };
          setConn(node, this.isConnected);
          children.push(node);
        };
        if (child.nodeType === 11) {
          for (const item of [...child.children]) attach(item);
          child.children.length = 0;
          return child;
        }
        attach(child);
        return child;
      },
      append(...nodes) {
        for (const n of nodes) this.appendChild(n);
      },
      replaceChildren(...nodes) {
        for (const c of [...children]) c.remove();
        for (const n of nodes) this.appendChild(n);
      },
      replaceWith(nextNode) {
        const parent = this.parentElement;
        if (!parent) return;
        const idx = parent.children.indexOf(this);
        if (idx < 0) return;
        if (nextNode.parentElement) {
          const oldIdx = nextNode.parentElement.children.indexOf(nextNode);
          if (oldIdx >= 0) nextNode.parentElement.children.splice(oldIdx, 1);
        }
        nextNode.parentElement = parent;
        nextNode.isConnected = parent.isConnected;
        parent.children.splice(idx, 1, nextNode);
        this.parentElement = null;
        this.isConnected = false;
      },
      insertBefore(child, ref) {
        if (child.parentElement) {
          const i = child.parentElement.children.indexOf(child);
          if (i >= 0) child.parentElement.children.splice(i, 1);
        }
        child.parentElement = this;
        child.isConnected = this.isConnected;
        const idx = ref ? children.indexOf(ref) : -1;
        if (idx >= 0) children.splice(idx, 0, child);
        else children.push(child);
        return child;
      },
      remove() {
        const setConn = (n, val) => {
          n.isConnected = val;
          for (const c of n.children || []) setConn(c, val);
        };
        if (this.parentElement) {
          const i = this.parentElement.children.indexOf(this);
          if (i >= 0) this.parentElement.children.splice(i, 1);
          this.parentElement = null;
        }
        setConn(this, false);
      },
      contains(other) {
        let cur = other;
        while (cur) {
          if (cur === this) return true;
          cur = cur.parentElement;
        }
        return false;
      },
      matches(selector) {
        return splitTopLevelCommas(selector).some((part) => matchesSingle(this, part));
      },
      closest(selector) {
        let cur = this;
        while (cur) {
          if (cur.nodeType === 1 && cur.matches(selector)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      querySelectorAll(selector) {
        const out = [];
        const walk = (n) => {
          for (const c of n.children || []) {
            if (c.matches?.(selector)) out.push(c);
            walk(c);
          }
        };
        walk(this);
        return out;
      },
      querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
      dispatchEvent(event) {
        const ev = { stopPropagation() {}, preventDefault() {}, target: this, ...event };
        for (const fn of [...(listeners.get(ev.type) || [])]) fn(ev);
      },
      click() { this.dispatchEvent({ type: "click" }); },
    };
    if (withAnimate) {
      el.animate = (frames, options = {}) => {
        let resolveFinished;
        const finished = resolveAnimImmediately
          ? Promise.resolve()
          : new Promise((res) => { resolveFinished = res; });
        const record = {
          node: el,
          frames,
          options,
          cancelled: false,
          cancelledWhileConnected: null,
          finish() { resolveFinished?.(); },
          cancel() {
            this.cancelled = true;
            this.cancelledWhileConnected = el.isConnected;
            resolveFinished?.();
          },
          finished,
        };
        animationsLog.push(record);
        return record;
      };
    }
    el.classList = createClassList(el);
    return el;
  };

  const body = makeEl("body");
  body.isConnected = true;
  const documentElement = makeEl("html");
  documentElement.isConnected = true;
  documentElement.appendChild(body);

  doc = {
    body,
    documentElement,
    defaultView: null,
    get activeElement() { return activeElement; },
    set activeElement(el) { activeElement = el; },
    createElementNS: (ns, tag) => makeEl(tag, ns),
    createElement: (tag) => makeEl(tag, HTML_NS),
    createDocumentFragment: () => ({
      nodeType: 11,
      children: [],
      appendChild(c) { this.children.push(c); return c; },
    }),
    getElementById: (id) => documentElement.querySelector(`#${id}`),
    querySelector: (sel) => documentElement.querySelector(sel),
    querySelectorAll: (sel) => documentElement.querySelectorAll(sel),
    addEventListener: (type, fn) => {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => docListeners.get(type)?.delete(fn),
    dispatchEvent: (event) => {
      const ev = { stopPropagation() {}, preventDefault() {}, ...event };
      for (const fn of [...(docListeners.get(ev.type) || [])]) fn(ev);
    },
    _listeners: docListeners,
  };

  return { doc, makeEl, animationsLog };
};

// ─── 1. sort-motion.mjs ──────────────────────────────────────────────────────

test("sort-motion: prefersReducedMotion, computeFlightDuration, createPresentationScope scroll threshold & abort cancel", async () => {
  assert.equal(prefersReducedMotion({ gReduceMotion: true }), true);
  assert.equal(prefersReducedMotion({ matchMedia: () => ({ matches: true }) }), true);
  assert.equal(prefersReducedMotion({ gReduceMotion: false, matchMedia: () => ({ matches: false }) }), false);

  // computeFlightDuration clamping & monotonicity
  assert.equal(computeFlightDuration(0), 210);
  assert.equal(computeFlightDuration(-50), 210);
  assert.equal(computeFlightDuration(Number.NaN), 210);
  assert.ok(computeFlightDuration(400) > computeFlightDuration(25));
  assert.equal(computeFlightDuration(100000), 420);

  // createPresentationScope scroll-threshold (<= 4px ignored, > 4px cancels)
  const winListeners = new Map();
  const containerListeners = new Map();
  let rafId = 0;
  const cancelledRafs = [];
  const innerScrollbox = { scrollTop: 50, scrollLeft: 0 };
  const container = {
    scrollTop: 100,
    scrollLeft: 0,
    scrollbox: innerScrollbox,
    addEventListener: (t, fn) => containerListeners.set(t, fn),
    removeEventListener: (t) => containerListeners.delete(t),
  };
  const win = {
    closed: false,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener: (t, fn) => winListeners.set(t, fn),
    removeEventListener: (t) => winListeners.delete(t),
    requestAnimationFrame: () => ++rafId,
    cancelAnimationFrame: (id) => cancelledRafs.push(id),
  };

  const scope = createPresentationScope(win, { container, scrollThreshold: 4 });
  assert.equal(scope.cancelled, false);
  // Sub-threshold scroll (3px) on container AND inner XUL scrollbox does NOT cancel
  container.scrollTop = 103;
  containerListeners.get("scroll")({ target: container });
  innerScrollbox.scrollTop = 53;
  containerListeners.get("scroll")({ target: innerScrollbox });
  assert.equal(scope.cancelled, false, "Sub-4px scroll on container or inner scrollbox must not abort choreography");

  // Above-threshold scroll (10px) cancels immediately and stops rAF right away
  container.scrollTop = 110;
  containerListeners.get("scroll")({ target: container });
  assert.equal(scope.cancelled, true, "Scroll > 4px must cancel scope");
  assert.equal(cancelledRafs.length, 1, "cancel() must immediately cancel pending requestAnimationFrame");
  await scope.interrupted;
  scope.dispose();
  assert.equal(containerListeners.size, 0);

  // Pre-aborted / reduced-motion scope attaches ZERO listeners
  let attachedWhileAborted = 0;
  const spyWin = {
    closed: false,
    gReduceMotion: true,
    addEventListener: () => { attachedWhileAborted++; },
    removeEventListener() {},
    requestAnimationFrame: () => { attachedWhileAborted++; return 1; },
  };
  const reducedScope = createPresentationScope(spyWin, { container });
  assert.equal(reducedScope.cancelled, true);
  assert.equal(attachedWhileAborted, 0, "Pre-cancelled reduced-motion scope must not attach listeners or rAF");
  await reducedScope.interrupted;
  reducedScope.dispose();

  // AbortSignal cancellation
  const controller = new AbortController();
  const scope2 = createPresentationScope(win, { container, signal: controller.signal });
  assert.equal(scope2.cancelled, false);
  controller.abort();
  assert.equal(scope2.cancelled, true);
  await scope2.interrupted;
  scope2.dispose();

  // animateSortElement cancels WAAPI animation on abort & skips when reduced motion is enabled
  let animCalls = 0;
  let animCancelled = false;
  const fakeNode = {
    animate: () => {
      animCalls++;
      return {
        finished: new Promise(() => {}),
        cancel: () => { animCancelled = true; },
      };
    },
  };
  await animateSortElement({ gReduceMotion: true }, fakeNode, [{ opacity: 0 }, { opacity: 1 }], { duration: 200 });
  assert.equal(animCalls, 0, "animateSortElement must skip WAAPI under prefersReducedMotion");

  const animController = new AbortController();
  const p = animateSortElement(win, fakeNode, [{ opacity: 0 }, { opacity: 1 }], { duration: 500 }, null, animController.signal);
  animController.abort();
  await p;
  assert.equal(animCancelled, true);

  // Overlapping animateSortElement on same node cancels previous animation first
  const cancelledIds = [];
  let seq = 0;
  const overlapNode = {
    animate: () => {
      const id = ++seq;
      let finish;
      return {
        finished: new Promise((res) => { finish = res; }),
        cancel: () => { cancelledIds.push(id); finish(); },
      };
    },
  };
  const first = animateSortElement(win, overlapNode, [{ opacity: 0 }, { opacity: 1 }], { duration: 500 });
  const c2 = new AbortController();
  const second = animateSortElement(win, overlapNode, [{ opacity: 0 }, { opacity: 1 }], { duration: 500 }, null, c2.signal);
  assert.ok(cancelledIds.includes(1), "Second animation on same node must cancel prior active animation");
  c2.abort();
  await Promise.all([first, second]);
});

test("sort-motion: animateOverlay supports keepFinalFrame, rapid re-entry cancel, and reduced-motion bypass", async () => {
  const { makeEl, animationsLog } = createDom({ withAnimate: true, resolveAnimImmediately: false });
  const node = makeEl("div");
  const win = { closed: false, matchMedia: () => ({ matches: false }) };

  // Reduced motion short-circuits without calling node.animate
  await animateOverlay({ gReduceMotion: true }, node, [{ opacity: 0 }, { opacity: 1 }], { duration: 150 });
  assert.equal(animationsLog.length, 0);

  // Rapid re-entry cancels prior overlay animation cleanly
  const p1 = animateOverlay(win, node, [{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: EASE_OUT_EXPO });
  assert.equal(animationsLog.length, 1);
  const p2 = animateOverlay(win, node, [{ opacity: 1 }, { opacity: 0 }], {
    duration: 120,
    easing: EASE_IN_EXIT,
    keepFinalFrame: true,
  });
  assert.equal(animationsLog[0].cancelled, true, "Rapid re-entry must cancel previous overlay animation");
  assert.equal(animationsLog[1].options.fill, "forwards");

  animationsLog[1].finish();
  await Promise.all([p1, p2]);
  assert.equal(animationsLog[1].cancelled, false, "keepFinalFrame must hold final frame until caller removes node");
  cancelOverlayAnimation(node);
  assert.equal(animationsLog[1].cancelled, true, "cancelOverlayAnimation clears retained forwards animation");
});

// ─── 2. sort-animation.mjs & library-sort-animation.mjs ──────────────────────

test("sort-animation: cross-space center transformOrigin, unused prepared ghost cleanup, in-place shifts, and budget stagger", async () => {
  const { doc, makeEl, animationsLog } = createDom({ withAnimate: true, resolveAnimImmediately: true });

  const ws1 = makeEl("zen-workspace");
  ws1.id = "ws-1";
  const strip = makeEl("div");
  ws1.appendChild(strip);

  const tabA = makeEl("tab");
  tabA.setAttribute("zen-workspace-id", "ws-1");
  tabA.setAttribute("label", "Cross Tab");
  tabA._rect = { left: 10, top: 40, width: 220, height: 34, right: 230, bottom: 74 };

  const tabB = makeEl("tab");
  tabB.setAttribute("zen-workspace-id", "ws-1");
  tabB.setAttribute("label", "Background Fallback Tab");
  tabB._rect = { left: 10, top: 80, width: 220, height: 34, right: 230, bottom: 114 };

  const tabSibling = makeEl("tab");
  tabSibling.setAttribute("zen-workspace-id", "ws-1");
  tabSibling.setAttribute("label", "Surviving Sibling");
  tabSibling._rect = { left: 10, top: 120, width: 220, height: 34, right: 230, bottom: 154 };

  strip.append(tabA, tabB, tabSibling);

  // Target workspace icon for ws-2 (present) — ws-3 intentionally has NO anchor -> background fallback
  const ws2Btn = makeEl("toolbarbutton");
  ws2Btn.setAttribute("zen-workspace-id", "ws-2");
  ws2Btn._rect = { left: 20, top: 560, width: 28, height: 28, right: 48, bottom: 588 };
  doc.body.append(ws1, ws2Btn);

  const win = {
    document: doc,
    innerWidth: 1000,
    innerHeight: 700,
    closed: false,
    gReduceMotion: false,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    getComputedStyle: () => ({
      display: "flex",
      visibility: "visible",
      color: "rgb(255,255,255)",
      font: "13px sans-serif",
      borderRadius: "8px",
      getPropertyValue: () => "",
    }),
    gBrowser: { tabs: [tabA, tabB, tabSibling] },
    gZenWorkspaces: {
      activeWorkspace: "ws-1",
      activeWorkspaceElement: ws1,
      getWorkspaces: () => [{ uuid: "ws-1", name: "Work" }, { uuid: "ws-2", name: "Play" }, { uuid: "ws-3", name: "Archive" }],
      workspaceElement: () => null,
    },
    addEventListener() {},
    removeEventListener() {},
    setTimeout,
    clearTimeout,
  };

  let bgSummary = null;
  await animateSidebarChanges(
    win,
    () => {
      tabA.setAttribute("zen-workspace-id", "ws-2");
      tabB.setAttribute("zen-workspace-id", "ws-3"); // no ws-3 anchor -> backgroundCount
      tabSibling._rect = { left: 10, top: 40, width: 220, height: 34, right: 230, bottom: 74 };
      return "ok";
    },
    {
      entries: [
        { node: tabA, label: "Cross Tab", fromWorkspaceId: "ws-1", toWorkspaceId: "ws-2" },
        { node: tabB, label: "Background Fallback Tab", fromWorkspaceId: "ws-1", toWorkspaceId: "ws-3" },
      ],
      budget: 500,
      onBackgroundSummary: (summary) => { bgSummary = summary; },
    },
  );

  assert.equal(win.ZenTabSortingLastAnimation.flyCount, 1);
  assert.equal(win.ZenTabSortingLastAnimation.backgroundCount, 1);
  assert.equal(win.ZenTabSortingLastAnimation.layoutShiftCount, 1);
  assert.ok(bgSummary && bgSummary.count === 1);

  // Verify cross-space ghost scaled around center center (not left center)
  const crossGhostAnim = animationsLog.find((a) => a.node.classList.contains("zao-sort-ghost"));
  assert.ok(crossGhostAnim, "Cross-space ghost animation must have run");
  assert.equal(crossGhostAnim.node.style.transformOrigin, "center center", "Cross-space ghost must scale around center center");

  // Verify tabB (which fell back to backgroundCount) has NO leaked data-zao-in-flight attribute
  assert.equal(tabB.hasAttribute("data-zao-in-flight"), false);
  assert.equal(doc.querySelector(".zao-sort-animation-layer"), null, "All animation layers cleaned up");

  // Pure in-place layout shift (no parent/workspace change) still animates smoothly
  animationsLog.length = 0;
  await animateSidebarChanges(
    win,
    () => {
      tabSibling._rect = { left: 10, top: 90, width: 220, height: 34, right: 230, bottom: 124 };
    },
    { budget: 400 },
  );
  assert.equal(win.ZenTabSortingLastAnimation.layoutShiftCount, 1, "Pure in-place reorder must still animate FLIP shift");
  assert.equal(animationsLog.length, 1);
  assert.equal(animationsLog[0].options.easing, SETTLE_EASE);

  // Reduced motion short-circuits without creating any ghosts or animations
  animationsLog.length = 0;
  win.gReduceMotion = true;
  await animateSidebarChanges(win, () => {
    tabSibling._rect = { left: 10, top: 40, width: 220, height: 34, right: 230, bottom: 74 };
  });
  assert.equal(animationsLog.length, 0);
  assert.equal(win.ZenTabSortingLastAnimation.reducedMotion, true);
});

test("library-sort-animation: batched layer insert, even wave stagger, and e2e opacity 0.65 contract", async () => {
  const { doc, makeEl, animationsLog } = createDom({ withAnimate: true, resolveAnimImmediately: true });

  const library = makeEl("zen-library");
  library.constructor = { isLibrarySlightlyOpen: true };
  library.activeTab = "spaces";

  const section = makeEl("zen-library-spaces-section");
  const card1 = makeEl("div");
  card1.classList.add("zen-library-space");
  card1.dataset.uuid = "s1";
  const body1 = makeEl("div");
  body1.classList.add("zen-library-space-body");
  body1._rect = { left: 0, top: 0, width: 300, height: 500, right: 300, bottom: 500 };
  const tabs1 = makeEl("div");
  tabs1.classList.add("zen-library-space-tabs");
  body1.appendChild(tabs1);
  card1.appendChild(body1);

  const card2 = makeEl("div");
  card2.classList.add("zen-library-space");
  card2.dataset.uuid = "s2";
  const body2 = makeEl("div");
  body2.classList.add("zen-library-space-body");
  body2._rect = { left: 320, top: 0, width: 300, height: 500, right: 620, bottom: 500 };
  const tabs2 = makeEl("div");
  tabs2.classList.add("zen-library-space-tabs");
  body2.appendChild(tabs2);
  card2.appendChild(body2);

  section.append(card1, card2);
  library.appendChild(section);
  doc.body.appendChild(library);

  const realToCopy = new Map();
  const copyToReal = new WeakMap();
  const makeRealTab = (label) => {
    const real = makeEl("tab");
    real.label = label;
    real.setAttribute("label", label);
    return real;
  };
  const mountCopy = (container, real, rect) => {
    const copy = makeEl("tab");
    copy._rect = rect;
    container.appendChild(copy);
    realToCopy.set(real, copy);
    copyToReal.set(copy, real);
    return copy;
  };

  const r1 = makeRealTab("Flight 1");
  const r2 = makeRealTab("Flight 2");
  const rIncoming = makeRealTab("Incoming Tab");
  mountCopy(tabs1, r1, { left: 10, top: 20, width: 260, height: 32, right: 270, bottom: 52 });
  mountCopy(tabs1, r2, { left: 10, top: 60, width: 260, height: 32, right: 270, bottom: 92 });

  let refreshCount = 0;
  section.realElementFor = (copy) => copyToReal.get(copy) || null;
  section.refreshStripsNow = () => {
    refreshCount++;
  };

  let layerAppendCalls = 0;
  const origAppend = doc.documentElement.appendChild.bind(doc.documentElement);
  doc.documentElement.appendChild = (node) => {
    if (node.classList?.contains("zao-library-animation-layer")) layerAppendCalls++;
    return origAppend(node);
  };

  const win = {
    document: doc,
    innerWidth: 1000,
    innerHeight: 700,
    closed: false,
    gReduceMotion: false,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    getComputedStyle: () => ({
      display: "flex",
      visibility: "visible",
      color: "rgb(255,255,255)",
      backgroundColor: "rgb(30,30,30)",
      font: "13px sans-serif",
      getPropertyValue: () => "",
    }),
    addEventListener() {},
    removeEventListener() {},
    setTimeout,
    clearTimeout,
  };

  await animateLibraryChanges(win, section, () => {
    realToCopy.get(r1).remove();
    realToCopy.get(r2).remove();
    mountCopy(tabs2, r1, { left: 330, top: 20, width: 260, height: 32, right: 590, bottom: 52 });
    mountCopy(tabs2, r2, { left: 330, top: 60, width: 260, height: 32, right: 590, bottom: 92 });
    mountCopy(tabs2, rIncoming, { left: 330, top: 100, width: 260, height: 32, right: 590, bottom: 132 });
  }, false, [{ node: r1 }, { node: r2 }]);

  assert.equal(refreshCount, 1);
  assert.equal(layerAppendCalls, 1, "All flight ghosts must be appended inside one single detached layer insert");
  assert.equal(win.ZenTabSortingLastAnimation.flyCount, 2);
  assert.equal(win.ZenTabSortingLastAnimation.entranceCount, 1);

  const incomingAnim = animationsLog.find((a) => a.node === realToCopy.get(rIncoming));
  assert.ok(incomingAnim, "Incoming library row must animate");
  assert.deepEqual(incomingAnim.frames.opacity, [0.65, 1], "Preserve e2e-library opacity: 0.65 contract");
  assert.equal(incomingAnim.options.fill, "both");

  const ghostAnims = animationsLog.filter((a) => a.node.classList.contains("zao-library-flight"));
  assert.equal(ghostAnims.length, 2);
  assert.equal(ghostAnims[0].frames[0].easing, SPRING_EASE);
  assert.equal(ghostAnims[0].frames[1].easing, SETTLE_EASE);
  assert.ok(ghostAnims[1].options.delay > ghostAnims[0].options.delay, "Flights must stagger smoothly");
});

// ─── 3. ui-toast.mjs ─────────────────────────────────────────────────────────

test("ui-toast: createElementNS, { update, dismiss }, action button, max-3 cap, hover/focus pause, stack FLIP & unload cleanup", () => {
  const { doc, animationsLog } = createDom({ withAnimate: true, resolveAnimImmediately: true });
  const timers = new Map();
  const winListeners = new Map();
  let nextTimerId = 1;
  const win = {
    document: doc,
    closed: false,
    gReduceMotion: false,
    matchMedia: () => ({ matches: false }),
    addEventListener: (t, fn) => {
      if (!winListeners.has(t)) winListeners.set(t, new Set());
      winListeners.get(t).add(fn);
    },
    removeEventListener: (t, fn) => winListeners.get(t)?.delete(fn),
    setTimeout: (fn, ms) => {
      const id = nextTimerId++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
  };

  // Show toast with action button and verify HTML_NS + SVG_NS creation
  let actionClicked = 0;
  const h1 = showToast("Sorting...", {
    type: "info",
    duration: 5000,
    targetWindow: win,
    action: { label: "Undo", keepOpen: true, onClick: () => { actionClicked += 1; } },
  });

  const container = doc.getElementById("zao-toast-container");
  assert.ok(container);
  assert.equal(container.namespaceURI, HTML_NS);
  const toastEl = container.children[0];
  assert.equal(toastEl.namespaceURI, HTML_NS);
  assert.equal(toastEl.querySelector("svg").namespaceURI, "http://www.w3.org/2000/svg");
  assert.equal(toastEl.getAttribute("role"), "status");

  // Action click with keepOpen: true keeps toast open
  toastEl.querySelector(".zao-toast-action").click();
  assert.equal(actionClicked, 1);
  assert.equal(toastEl.classList.contains("zao-toast-dismissing"), false);

  // Keyboard focusin pauses auto-dismiss; update({ duration }) respects pause
  toastEl.dispatchEvent({ type: "focusin" });
  assert.equal(timers.size, 0, "focusin pauses auto-dismiss timer");
  h1.update("Failed!", { type: "error", action: null, duration: 4000 });
  assert.equal(timers.size, 0, "update({ duration }) must not restart timer while toast has keyboard focus");
  assert.equal(toastEl.querySelector(".zao-toast-message").textContent, "Failed!");
  assert.equal(toastEl.getAttribute("role"), "alert");
  assert.equal(toastEl.querySelector(".zao-toast-action"), null);
  toastEl.dispatchEvent({ type: "focusout", relatedTarget: null });
  assert.equal(timers.size, 1, "focusout resumes bounded auto-dismiss timer");

  // Hover-timer leak guard: mouseenter clears timer, dismiss + mouseleave does NOT leak a new timer
  toastEl.dispatchEvent({ type: "mouseenter" });
  assert.equal(timers.size, 0, "mouseenter pauses auto-dismiss timer");
  h1.dismiss();
  const timersAfterDismiss = timers.size; // only exit animation timer
  toastEl.dispatchEvent({ type: "mouseleave" });
  assert.equal(timers.size, timersAfterDismiss, "mouseleave after dismiss must not schedule a new timer");

  // Flush exit timer to remove toast & empty container (and detach unload listener)
  for (const { fn } of [...timers.values()]) fn();
  timers.clear();
  assert.equal(doc.getElementById("zao-toast-container"), null);
  assert.equal(winListeners.get("unload")?.size || 0, 0, "Unload listener detached when container empties");

  // Reduced-motion uses shorter exit delay (130ms vs 220ms)
  win.gReduceMotion = true;
  const rmHandle = showToast("Quick", { duration: 0, targetWindow: win });
  rmHandle.dismiss();
  const exitDelay = [...timers.values()][0]?.ms;
  assert.equal(exitDelay, 130, "Reduced motion uses 130ms exit timer");
  for (const { fn } of [...timers.values()]) fn();
  timers.clear();
  win.gReduceMotion = false;

  // Stack FLIP on dismiss & max-3 cap
  const tOne = showToast("One", { duration: 0, targetWindow: win });
  const c2 = doc.getElementById("zao-toast-container");
  c2.children[0]._rect = { left: 0, top: 100, width: 200, height: 40, right: 200, bottom: 140 };
  showToast("Two", { duration: 0, targetWindow: win });
  c2.children[1]._rect = { left: 0, top: 148, width: 200, height: 40, right: 200, bottom: 188 };
  // Simulate sibling shifting up when first toast removes
  const secondToast = c2.children[1];
  const origRemove = c2.children[0].remove.bind(c2.children[0]);
  c2.children[0].remove = () => {
    origRemove();
    secondToast._rect = { left: 0, top: 100, width: 200, height: 40, right: 200, bottom: 140 };
  };
  animationsLog.length = 0;
  tOne.dismiss();
  for (const { fn } of [...timers.values()]) fn();
  timers.clear();
  assert.ok(
    animationsLog.some((a) => a.node === secondToast && a.frames.transform[0] === "translate3d(0, 48px, 0)"),
    "Surviving toast must smoothly FLIP into vacated slot",
  );

  // Max-3 cap: creating 3 more (4 total) dismisses the oldest active toast
  showToast("Three", { duration: 0, targetWindow: win });
  showToast("Four", { duration: 0, targetWindow: win });
  showToast("Five", { duration: 0, targetWindow: win });
  assert.equal(c2.children[0].classList.contains("zao-toast-dismissing"), true, "Oldest toast marked dismissing on 4th toast");
  const activeCount = c2.children.filter((el) => !el.classList.contains("zao-toast-dismissing")).length;
  assert.equal(activeCount, 3, "At most 3 active toasts simultaneously");

  // Window unload immediately clears all toasts and timers with zero leaks
  for (const fn of [...(winListeners.get("unload") || [])]) fn();
  assert.equal(doc.getElementById("zao-toast-container"), null, "Window unload removes toast container cleanly");
  assert.equal(timers.size, 0, "Window unload clears all pending toast timers");
});

// ─── 4. preview-modal.mjs ────────────────────────────────────────────────────

test("preview-modal: GPU exit animation + backdrop fade without flash, backdrop drag guard, focus restore & Ctrl+Enter", async () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;

  const { doc, makeEl, animationsLog } = createDom({ withAnimate: true, resolveAnimImmediately: false });
  const win = {
    document: doc,
    closed: false,
    gReduceMotion: false,
    matchMedia: () => ({ matches: false }),
    addEventListener() {},
    removeEventListener() {},
    setTimeout,
    clearTimeout,
  };
  doc.defaultView = win;
  globalThis.document = doc;
  globalThis.window = win;

  const triggerBtn = makeEl("button");
  doc.body.appendChild(triggerBtn);
  triggerBtn.focus();

  const plan = {
    assignedToExisting: [],
    newGroups: [{ name: "Dev", tabs: [{ hostname: "github.com", title: "PR" }] }],
    skipped: [],
  };

  try {
    const promise = showPreviewModal({ plan });
    const dialog = doc.querySelector("dialog.zao-preview-dialog");
    assert.ok(dialog && dialog.open);

    // Drag starting inside dialog and releasing on backdrop must NOT close modal
    const groupBlock = dialog.querySelector(".zao-preview-group");
    dialog.dispatchEvent({ type: "pointerdown", target: groupBlock });
    dialog.dispatchEvent({ type: "click", target: dialog });
    assert.equal(dialog.hasAttribute("data-zao-closing"), false, "Drag-release onto backdrop must not dismiss modal");

    // Ctrl+Enter quick-apply triggers smooth GPU exit animation (dialog + ::backdrop)
    dialog.dispatchEvent({ type: "keydown", key: "Enter", ctrlKey: true, target: dialog });
    assert.equal(dialog.getAttribute("data-zao-closing"), "true");
    assert.equal(dialog.style.pointerEvents, "none");
    assert.equal(dialog.isConnected, true, "Dialog stays connected while exit animation runs");

    const backdropAnim = animationsLog.find((a) => a.options?.pseudoElement === "::backdrop");
    const dialogAnim = animationsLog.find((a) => a.node === dialog && !a.options?.pseudoElement);
    assert.ok(backdropAnim, "Backdrop fade-out WAAPI animation must launch");
    assert.ok(dialogAnim, "Dialog exit WAAPI animation must launch");
    assert.equal(dialogAnim.options.fill, "forwards");

    dialogAnim.finish();
    const result = await promise;
    assert.equal(result?.newGroups?.length, 1);
    assert.equal(dialog.isConnected, false, "Dialog removed after exit animation");
    assert.equal(dialogAnim.cancelledWhileConnected, false, "Dialog removed BEFORE cancelling forwards animation (zero flash)");
    assert.equal(doc.activeElement, triggerBtn, "Focus restored to previous activeElement on close");

    // Reduced motion closes synchronously without calling animate()
    animationsLog.length = 0;
    win.gReduceMotion = true;
    const rmPromise = showPreviewModal({ plan });
    const rmDialog = doc.querySelector("dialog.zao-preview-dialog");
    rmDialog.dispatchEvent({ type: "cancel" });
    assert.equal(rmDialog.isConnected, false, "Reduced-motion close removes dialog immediately");
    assert.equal(animationsLog.length, 0);
    assert.equal(await rmPromise, null);
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});

// ─── 5. move-to-folder.mjs ───────────────────────────────────────────────────

test("move-to-folder: smooth GPU exit, rapid re-open interruptibility, ARIA combobox, Home/End, anchor flip & hover guard", async () => {
  const { doc, makeEl, animationsLog } = createDom({ withAnimate: true, resolveAnimImmediately: false });

  const ws = makeEl("zen-workspace");
  ws.id = "ws-1";
  const g1 = makeEl("tab-group");
  g1.id = "g1";
  g1.setAttribute("label", "Alpha");
  g1.setAttribute("zen-workspace-id", "ws-1");
  const g2 = makeEl("tab-group");
  g2.id = "g2";
  g2.setAttribute("label", "Beta");
  g2.setAttribute("zen-workspace-id", "ws-1");
  const tab = makeEl("tab");
  tab.setAttribute("zen-workspace-id", "ws-1");
  // Place anchor near right edge so popover flips left
  tab._rect = { left: 820, top: 80, width: 160, height: 32, right: 980, bottom: 112 };
  ws.append(g1, g2, tab);
  doc.body.appendChild(ws);

  const prevFocus = makeEl("button");
  doc.body.appendChild(prevFocus);
  prevFocus.focus();

  const win = {
    document: doc,
    innerWidth: 1000,
    innerHeight: 700,
    closed: false,
    gReduceMotion: false,
    matchMedia: () => ({ matches: false }),
    gZenWorkspaces: { activeWorkspace: "ws-1", workspaceElement: () => ws },
    addEventListener() {},
    removeEventListener() {},
    setTimeout,
    clearTimeout,
  };
  doc.defaultView = win;

  // Open popover -> verify ARIA combobox, immediate focus, hidden create-row display:none, and left-flip transformOrigin
  const h1 = openMoveToFolderPopover(win, tab, tab);
  assert.ok(h1);
  const search = h1.pop.querySelector(".zao-mf-search");
  const list = h1.pop.querySelector(".zao-mf-list");
  const createRow = h1.pop.querySelector(".zao-mf-create-row");
  assert.equal(doc.activeElement, search, "Search input focused synchronously");
  assert.equal(search.getAttribute("role"), "combobox");
  assert.equal(search.getAttribute("aria-controls"), list.id);
  assert.ok(search.getAttribute("aria-activedescendant"));
  assert.equal(createRow.style.display, "none", "Create row starts hidden with display:none");
  assert.equal(h1.pop.style.transformOrigin, "top right", "Right-edge anchor flips left with top-right origin");

  // Home / End keyboard navigation & stationary-cursor mouseenter protection
  search.dispatchEvent({ type: "keydown", key: "End" });
  const options = h1.pop.querySelectorAll(".zao-mf-item");
  assert.equal(options.at(-1).classList.contains("zao-mf-item-active"), true, "End jumps to last option");
  // Record pointer position via mousemove, then navigate with Home and fire stationary mouseenter
  list.dispatchEvent({ type: "mousemove", clientX: 50, clientY: 50 });
  search.dispatchEvent({ type: "keydown", key: "Home" });
  assert.equal(options[0].classList.contains("zao-mf-item-active"), true, "Home jumps to first option");
  options[1].dispatchEvent({ type: "mouseenter", clientX: 50, clientY: 50 });
  assert.equal(options[0].classList.contains("zao-mf-item-active"), true, "Stationary cursor must not hijack keyboard selection");

  // Escape starts smooth GPU exit animation and restores focus
  search.dispatchEvent({ type: "keydown", key: "Escape" });
  assert.equal(h1.pop.getAttribute("data-zao-closing"), "true");
  assert.equal(h1.pop.style.pointerEvents, "none");
  assert.equal(doc.activeElement, prevFocus, "Escape restores focus to previously focused element");
  assert.equal(h1.pop.isConnected, true, "Popover remains connected while animating out");

  // Rapid re-open mid-exit immediately removes the closing popover with zero overlap
  const h2 = openMoveToFolderPopover(win, tab, tab);
  assert.equal(h1.pop.isConnected, false, "Rapid re-open must flush closing popover immediately");
  assert.equal(doc.querySelectorAll(".zao-move-folder-popover").length, 1, "Exactly one popover in DOM");

  // Normal animated exit completes and removes node BEFORE cancelling forwards animation
  animationsLog.length = 0;
  h2.close();
  const exitAnim = animationsLog.find((a) => a.node === h2.pop);
  assert.ok(exitAnim);
  assert.equal(exitAnim.options.fill, "forwards");
  exitAnim.finish();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(h2.pop.isConnected, false);
  assert.equal(exitAnim.cancelledWhileConnected, false, "Popover removed BEFORE animation cancel (zero flash)");

  // Reduced-motion close removes synchronously without animating
  win.gReduceMotion = true;
  animationsLog.length = 0;
  const h3 = openMoveToFolderPopover(win, tab, tab);
  closeMoveToFolderPopover(win);
  assert.equal(h3.pop.isConnected, false);
  assert.equal(animationsLog.length, 0);
});

// ─── 6. widget.mjs (rules FLIP reorder, dragleave, export timer & import cancel) ─

test("widget: Alt+Up/Down FLIP animation, dragleave cleanup, Export rapid double-click label fix & Import cancel cleanup", async () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevServices = globalThis.Services;
  const prevChromeUtils = globalThis.ChromeUtils;
  const prevNavigator = globalThis.navigator;

  const { doc, makeEl, animationsLog } = createDom({ withAnimate: true, resolveAnimImmediately: true });
  const win = {
    document: doc,
    closed: false,
    gReduceMotion: false,
    matchMedia: () => ({ matches: false }),
  };
  doc.defaultView = win;
  globalThis.document = doc;
  globalThis.window = win;

  const prefStore = new Map();
  globalThis.Services = {
    prefs: {
      getStringPref: (k, d = "") => (prefStore.has(k) ? prefStore.get(k) : d),
      setStringPref: (k, v) => prefStore.set(k, String(v)),
      addObserver() {},
      removeObserver() {},
    },
  };

  try {
    const rules = [
      { name: "Work", domains: ["github.com"] },
      { name: "Media", domains: ["youtube.com"] },
    ];
    const editor = buildRulesEditor(rules);
    doc.body.appendChild(editor);

    // Give each row distinct geometry before Alt+Down reorder and update on re-render
    const rowsBefore = editor.querySelectorAll(".zao-row");
    rowsBefore[0]._rect = { left: 0, top: 40, width: 400, height: 36, right: 400, bottom: 76 };
    rowsBefore[1]._rect = { left: 0, top: 80, width: 400, height: 36, right: 400, bottom: 116 };

    // Intercept appendChild so new rows receive their swapped vertical positions
    const origAppend = editor.appendChild.bind(editor);
    let renderedRowIdx = 0;
    editor.appendChild = (child) => {
      if (child.classList?.contains("zao-row")) {
        const y = 40 + renderedRowIdx * 40;
        child._rect = { left: 0, top: y, width: 400, height: 36, right: 400, bottom: y + 36 };
        renderedRowIdx++;
      }
      return origAppend(child);
    };

    // dragover sets indicator; dragleave outside clears it cleanly
    editor.dispatchEvent({
      type: "dragover",
      clientY: 45,
      dataTransfer: { types: ["text/zao-rule-idx"], dropEffect: "" },
    });
    assert.ok(editor.querySelector(".zao-row-drop-before, .zao-row-drop-after"));
    const outside = makeEl("div");
    editor.dispatchEvent({ type: "dragleave", relatedTarget: outside });
    assert.equal(editor.querySelector(".zao-row-drop-before, .zao-row-drop-after"), null, "dragleave outside clears drop indicators");

    // Keyboard Alt+Down swaps rows and triggers smooth FLIP WAAPI animations
    animationsLog.length = 0;
    rowsBefore[0].dispatchEvent({ type: "keydown", altKey: true, key: "ArrowDown" });
    assert.equal(rules[0].name, "Media");
    assert.equal(rules[1].name, "Work");
    assert.equal(animationsLog.length, 2, "Both swapped rows animate with FLIP");
    assert.equal(animationsLog[0].options.easing, SETTLE_EASE);

    // Backup & Restore: rapid double-click Export restores idle label "Export" (not "Copied!")
    Object.defineProperty(globalThis, "navigator", {
      value: { clipboard: { writeText: async () => {} } },
      configurable: true,
    });
    globalThis.ChromeUtils = {
      importESModule: () => { throw new Error("unavailable in node"); },
    };

    const backup = buildBackupRestoreSection();
    doc.body.appendChild(backup);
    const [exportBtn, importBtn] = backup.querySelectorAll(".zao-backup-btn");

    const origSetTimeout = globalThis.setTimeout;
    const origClearTimeout = globalThis.clearTimeout;
    const scheduled = new Map();
    let tid = 1;
    globalThis.setTimeout = (fn, ms) => {
      const id = tid++;
      scheduled.set(id, { fn, ms });
      return id;
    };
    globalThis.clearTimeout = (id) => scheduled.delete(id);

    try {
      exportBtn.click();
      await new Promise((r) => origSetTimeout(r, 0));
      assert.equal(exportBtn.textContent, "Copied!");
      exportBtn.click();
      await new Promise((r) => origSetTimeout(r, 0));
      assert.equal(exportBtn.textContent, "Copied!");
      // Flush all pending export timers
      for (const { fn } of [...scheduled.values()]) fn();
      scheduled.clear();
      assert.equal(exportBtn.textContent, "Export", "Rapid double-click Export must always restore 'Export'");
    } finally {
      globalThis.setTimeout = origSetTimeout;
      globalThis.clearTimeout = origClearTimeout;
    }

    // Import picker 'cancel' event removes hidden <input type="file"> from documentElement
    importBtn.click();
    const picker = doc.querySelector(".zao-import-picker");
    assert.ok(picker && picker.isConnected);
    picker.dispatchEvent({ type: "cancel" });
    assert.equal(picker.isConnected, false, "Cancelling OS file picker must remove hidden input");
  } finally {
    teardownRulesPrefObserver();
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.Services = prevServices;
    globalThis.ChromeUtils = prevChromeUtils;
    Object.defineProperty(globalThis, "navigator", { value: prevNavigator, configurable: true });
  }
});

// ─── 7. styles/settings-ui.css contracts ─────────────────────────────────────

test("settings-ui.css: [hidden] flex guards, Zen focus rings, tactile press states, disclosures, and full reduced-motion guard", () => {
  const css = readFileSync(resolve(process.cwd(), "styles/settings-ui.css"), "utf8");

  // Every flex/inline-flex element toggled via `.hidden = true` must have `[hidden] { display: none !important }`
  for (const selector of [
    ".zao-provider-badge[hidden]",
    ".zao-ollama-tools[hidden]",
    ".zao-ollama-progress[hidden]",
    ".zao-provider-field-row[hidden]",
    ".zao-get-key-link[hidden]",
    ".zao-consent-notice[hidden]",
    ".zao-model-dropdown[hidden]",
    ".zao-reset-confirm[hidden]",
    ".zao-backup-confirm[hidden]",
  ]) {
    assert.ok(css.includes(selector), `settings-ui.css must guard ${selector}`);
  }

  // Disclosure reveal animation, focus rings, tactile :active scale, and disabled button styling
  assert.ok(css.includes("@keyframes zao-settings-reveal"));
  assert.ok(css.includes(".zao-provider-drawer[open] > .zao-drawer-body"));
  assert.ok(css.includes(".zao-fine-tuning-details[open] > .zao-details-content"));
  assert.ok(css.includes(":focus-visible"));
  assert.ok(css.includes("--zen-active-tab-scale"));
  assert.ok(css.includes(".zao-settings-layout .zao-backup-btn:disabled"));

  // Reduced-motion block must neutralize animations, transitions, and transforms
  const rmIdx = css.indexOf("@media (prefers-reduced-motion: reduce)");
  assert.ok(rmIdx > 0, "settings-ui.css must include @media (prefers-reduced-motion: reduce)");
  const rmBlock = css.slice(rmIdx);
  assert.ok(rmBlock.includes("animation: none !important;"));
  assert.ok(rmBlock.includes("transition: none !important;"));
  assert.ok(rmBlock.includes("transform: none !important;"));
  assert.ok(rmBlock.includes(".zao-provider-drawer[open] > .zao-drawer-body"));
  assert.ok(rmBlock.includes(".zao-model-fav-btn"));
  assert.ok(rmBlock.includes(".zao-swatch"));
});

// ─── 8. group-drag.mjs ───────────────────────────────────────────────────────

test("group-drag: dragleave child-target guard and edge-reorder activation/cleanup", () => {
  const { doc, makeEl } = createDom();
  const ws = makeEl("zen-workspace");
  const group = makeEl("tab-group");
  group.setAttribute("label", "Work");
  const header = makeEl("div");
  header.classList.add("tab-group-label-container");
  header._rect = { left: 0, top: 100, width: 200, height: 30, right: 200, bottom: 130 };
  const labelChild = makeEl("span");
  labelChild.classList.add("tab-group-label");
  header.appendChild(labelChild);
  group.appendChild(header);
  group.labelContainerElement = header;
  ws.appendChild(group);
  doc.body.appendChild(ws);

  const outsideEl = makeEl("div");
  doc.body.appendChild(outsideEl);

  const tabContainer = makeEl("div");
  tabContainer.tabDragAndDrop = {};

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
    assert.equal(header.classList.contains("zen-drop-target"), true);

    // Drag over top edge (clientY=102 -> overlap = 2/30 = 0.067 < 0.20) activates edge reorder
    doc.dispatchEvent({
      type: "dragover",
      target: labelChild,
      clientY: 102,
      dataTransfer: { types: ["application/x-moz-tabbrowser-tab"] },
    });
    assert.equal(header.hasAttribute("data-zao-edge-reorder"), true);
    assert.equal(header.classList.contains("zen-drop-target"), false);

    // dragleave moving into a child inside edgeHeader must NOT clear edge-reorder
    doc.dispatchEvent({ type: "dragleave", target: header, relatedTarget: labelChild });
    assert.equal(header.hasAttribute("data-zao-edge-reorder"), true, "dragleave to child element preserves edge reorder");

    // dragleave moving outside edgeHeader clears edge-reorder and restores zen-drop-target
    doc.dispatchEvent({ type: "dragleave", target: header, relatedTarget: outsideEl });
    assert.equal(header.hasAttribute("data-zao-edge-reorder"), false, "dragleave outside clears edge reorder");
    assert.equal(header.classList.contains("zen-drop-target"), true);
  } finally {
    teardownGroupDrag(win);
    assert.equal(win._zaoGroupDrag, undefined);
  }
});

// ─── 9. color-picker.mjs ─────────────────────────────────────────────────────

test("color-picker: batched probes, viewport right-edge clamp, keyboard Enter/Escape, and Reset swatch", async () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevServices = globalThis.Services;

  const { doc, makeEl } = createDom();

  // Batched probes in a single DocumentFragment append
  let rootAppendCalls = 0;
  const origAppend = doc.documentElement.appendChild.bind(doc.documentElement);
  doc.documentElement.appendChild = (node) => {
    rootAppendCalls += 1;
    return origAppend(node);
  };
  const browserWin = {
    document: doc,
    getComputedStyle: (probe) => ({
      backgroundColor: probe.style.cssText.includes("blue") ? "rgb(10, 20, 200)" : "rgb(0, 0, 0)",
    }),
  };
  globalThis.Services = { wm: { getMostRecentWindow: () => browserWin } };
  const prevBlue = HEX_BY_NAME.get("blue");

  fetchZenColorsFromBrowser();
  assert.equal(rootAppendCalls, 1, "All 9 color probes appended in a single batched DocumentFragment");
  assert.equal(HEX_BY_NAME.get("blue"), "rgb(10, 20, 200)");
  assert.equal(doc.documentElement.children.length, 1, "All probe nodes removed after measurement");
  HEX_BY_NAME.set("blue", prevBlue);

  // Popover viewport right-edge clamp, Reset swatch, and Enter/Escape keyboard handling
  globalThis.document = doc;
  globalThis.window = {
    innerWidth: 300,
    innerHeight: 400,
    addEventListener() {},
    removeEventListener() {},
  };

  try {
    const rule = { name: "Work", domains: ["github.com"], color: "blue" };
    const swatch = makeEl("button");
    swatch._rect = { left: 260, top: 200, width: 24, height: 24, right: 284, bottom: 224 };
    doc.body.appendChild(swatch);
    updateSwatchAppearance(swatch, rule.color);
    assert.equal(swatch.classList.contains("zao-swatch-empty"), false);

    let changes = 0;
    openColorPopover(rule, swatch, () => { changes += 1; });

    const pop = doc.querySelector(".zao-color-popover");
    assert.ok(pop);
    // Default mock rect width=100, innerWidth=300, gap=8 -> maxLeft = 300 - 100 - 8 = 192
    assert.equal(pop.style.left, "192px", "Popover clamped inside viewport right edge");
    assert.equal(pop.querySelectorAll(".zao-preset").length, PRESET_COLORS.length + 1, "Reset swatch + all presets rendered");

    // Click Reset swatch
    const resetBtn = pop.querySelector(".zao-preset-reset");
    resetBtn.click();
    assert.equal(rule.color, undefined, "Reset swatch clears rule.color");
    assert.equal(changes, 1);
    assert.equal(swatch.classList.contains("zao-swatch-empty"), true);
    assert.equal(resetBtn.getAttribute("aria-pressed"), "true");

    // Keyboard Enter on hex input closes popover
    const hexInput = pop.querySelector(".zao-color-hex");
    hexInput.value = "#12ab34";
    hexInput.dispatchEvent({ type: "input" });
    assert.equal(rule.color, "#12ab34");
    hexInput.dispatchEvent({ type: "keydown", key: "Enter" });
    assert.equal(pop.isConnected, false, "Enter on hex input closes popover");

    // Reopen and press Escape on document -> closes popover & restores focus to swatch
    openColorPopover(rule, swatch, () => {});
    const pop2 = doc.querySelector(".zao-color-popover");
    await new Promise((r) => setTimeout(r, 10)); // wait for attachTimer=0
    doc.dispatchEvent({ type: "keydown", key: "Escape" });
    assert.equal(pop2.isConnected, false, "Escape closes popover");
    assert.equal(swatch.focused, true, "Escape returns focus to swatch");
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.Services = prevServices;
  }
});
