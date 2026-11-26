import test from "node:test";
import assert from "node:assert/strict";

import {
  captureUndoSnapshot,
  isWorkspaceContainerCompatible,
  moveWorkspaceUnit,
  restoreUndoSnapshot,
  snapshotWorkspaceUnits,
  workspaceUnitIsAtTarget,
} from "../modules/workspace-browser.mjs";
import { buildWorkspaceAnimationEntries, organizeWorkspaces } from "../modules/workspace-sort.mjs";
import {
  consolidateNewGroups,
  normalizeNameForDedupe,
} from "../modules/new-group-consolidation.mjs";

// ─── Minimal DOM helper for workspace-browser tests ──────────────────────────

const matchesPart = (el, sel) => {
  const s = sel.trim();
  if (!s) return false;
  if (s.startsWith("#")) return el.id === s.slice(1);
  if (s.startsWith(".")) return el.classList.has(s.slice(1));
  return el.localName === s.toLowerCase();
};

const createNode = (tag, attrs = {}) => {
  const map = new Map();
  const children = [];
  const node = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    localName: tag.toLowerCase(),
    id: "",
    isConnected: true,
    parentElement: null,
    get parentNode() { return this.parentElement; },
    children,
    classList: new Set(),
    pinned: false,
    isZenFolder: tag.toLowerCase() === "zen-folder",
    _collapsed: false,
    get collapsed() { return this._collapsed; },
    set collapsed(v) { this._collapsed = Boolean(v); },
    get tabs() { return this.querySelectorAll("tab"); },
    get nextSibling() {
      if (!this.parentElement) return null;
      const i = this.parentElement.children.indexOf(this);
      return i >= 0 ? this.parentElement.children[i + 1] || null : null;
    },
    getAttribute(k) { return k === "id" && this.id ? this.id : (map.has(k) ? map.get(k) : null); },
    setAttribute(k, v) { if (k === "id") this.id = String(v); map.set(k, String(v)); },
    removeAttribute(k) { if (k === "id") this.id = ""; map.delete(k); },
    hasAttribute(k) { return (k === "id" && Boolean(this.id)) || map.has(k); },
    appendChild(child) {
      if (child.parentElement) {
        const i = child.parentElement.children.indexOf(child);
        if (i >= 0) child.parentElement.children.splice(i, 1);
      }
      child.parentElement = this;
      child.isConnected = true;
      children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      if (child.parentElement) {
        const i = child.parentElement.children.indexOf(child);
        if (i >= 0) child.parentElement.children.splice(i, 1);
      }
      child.parentElement = this;
      child.isConnected = true;
      if (!ref) children.push(child);
      else {
        const i = children.indexOf(ref);
        if (i >= 0) children.splice(i, 0, child);
        else children.push(child);
      }
      return child;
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
      return String(selector || "").split(",").some((part) => matchesPart(this, part));
    },
    closest(selector) {
      let cur = this;
      while (cur) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelectorAll(selector) {
      const out = [];
      const walk = (n) => {
        for (const c of n.children) {
          if (c.matches(selector)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
    dispatchEvent() {},
  };

  for (const [k, v] of Object.entries(attrs)) {
    if (k === "id") node.id = v;
    else if (k === "class") v.split(/\s+/).filter(Boolean).forEach((c) => node.classList.add(c));
    else if (k === "pinned") node.pinned = Boolean(v);
    else if (k === "collapsed") node.collapsed = Boolean(v);
    else if (k === "url") node.linkedBrowser = { currentURI: { spec: v } };
    else node.setAttribute(k, v);
  }
  return node;
};

const createWorkspaceFixture = () => {
  const wsA = createNode("zen-workspace", { id: "ws-a" });
  wsA.pinnedTabsContainer = createNode("div");
  wsA.tabsContainer = createNode("div");
  wsA.appendChild(wsA.pinnedTabsContainer);
  wsA.appendChild(wsA.tabsContainer);
  wsA.checkPinsExistence = () => {};

  const wsB = createNode("zen-workspace", { id: "ws-b" });
  wsB.pinnedTabsContainer = createNode("div");
  wsB.tabsContainer = createNode("div");
  wsB.appendChild(wsB.pinnedTabsContainer);
  wsB.appendChild(wsB.tabsContainer);
  wsB.checkPinsExistence = () => {};

  const spaces = [
    { uuid: "ws-a", name: "Work", containerTabId: 2 },
    { uuid: "ws-b", name: "Personal", containerTabId: 0 },
  ];
  const byId = new Map([["ws-a", wsA], ["ws-b", wsB]]);

  const win = {
    CustomEvent: class CustomEvent { constructor(type) { this.type = type; } },
    gZenWorkspaces: {
      allStoredTabs: [],
      lastSelectedWorkspaceTabs: {},
      getWorkspaces: () => spaces,
      workspaceElement: (id) => byId.get(id) || null,
      moveTabToWorkspace: (tab, targetId) => {
        tab.setAttribute("zen-workspace-id", targetId);
        const dest = byId.get(targetId);
        (tab.pinned ? dest.pinnedTabsContainer : dest.tabsContainer).appendChild(tab);
      },
      updateTabsContainers: () => {},
    },
    gZenFolders: {
      changeFolderToSpace: (folder, targetId) => {
        folder.setAttribute("zen-workspace-id", targetId);
        for (const tab of folder.querySelectorAll("tab")) {
          tab.setAttribute("zen-workspace-id", targetId);
        }
      },
    },
    gBrowser: {
      tabs: [],
      tabContainer: { _invalidateCachedTabs: () => {} },
      zenHandleTabMove: (_node, fn) => fn(),
      TabStateFlusher: { flush: async () => {} },
    },
  };
  return { win, wsA, wsB };
};

// ─── 1. workspace-browser.mjs ────────────────────────────────────────────────

test("workspace-browser: nested split-view liveTabs, placeholder filtering, Glance skipped, pinned from source container", () => {
  const { win, wsA } = createWorkspaceFixture();

  // Group containing a nested tab-split-view-wrapper whose tabs are NOT in allStoredTabs
  // PLUS a zen-empty-tab placeholder (which must be filtered before liveTabs/workspace checks).
  const groupWithSplit = createNode("tab-group", { label: "Research", "zen-workspace-id": "ws-a", collapsed: true });
  const splitWrapper = createNode("tab-split-view-wrapper", { "zen-workspace-id": "ws-a" });
  const splitTab1 = createNode("tab", { label: "Split 1", "zen-workspace-id": "ws-a", url: "https://docs.rs/a", usercontextid: "2" });
  const splitTab2 = createNode("tab", { label: "Split 2", "zen-workspace-id": "ws-a", url: "https://docs.rs/b", usercontextid: "2" });
  splitWrapper.appendChild(splitTab1);
  splitWrapper.appendChild(splitTab2);
  const placeholder = createNode("tab", { label: "Empty", "zen-empty-tab": "true" }); // no zen-workspace-id!
  groupWithSplit.appendChild(splitWrapper);
  groupWithSplit.appendChild(placeholder);
  wsA.tabsContainer.appendChild(groupWithSplit);

  // Glance tab — must appear in skipped with skipReason: "glance"
  const glanceTab = createNode("tab", {
    label: "Quick Glance",
    "zen-workspace-id": "ws-a",
    "zen-glance-tab": "true",
    url: "https://news.ycombinator.com",
  });
  wsA.tabsContainer.appendChild(glanceTab);

  // Pinned container node without .pinned=true, and regular container node with stray .pinned=true
  const pinnedGroup = createNode("tab-group", { label: "PinnedGroup", "zen-workspace-id": "ws-a", pinned: false });
  const pinnedTab = createNode("tab", { label: "PinnedTab", "zen-workspace-id": "ws-a", url: "https://mail.example.com" });
  pinnedGroup.appendChild(pinnedTab);
  wsA.pinnedTabsContainer.appendChild(pinnedGroup);

  const regularStrayPin = createNode("tab", { label: "RegularTab", "zen-workspace-id": "ws-a", pinned: true, url: "https://github.com/a" });
  wsA.tabsContainer.appendChild(regularStrayPin);

  // Intentionally omit splitTab1 & splitTab2 from allStoredTabs to test nested split wrapper expansion.
  win.gZenWorkspaces.allStoredTabs = [glanceTab, pinnedTab, regularStrayPin];

  const snapshot = snapshotWorkspaceUnits(win, []);

  const splitUnit = snapshot.units.find((u) => u.name === "Research");
  assert.ok(splitUnit, "Group with nested split-view wrapper & placeholder must be captured");
  assert.equal(splitUnit.tabs.length, 2, "Placeholder filtered out and split tabs included via liveTabs");
  assert.equal(splitUnit._groups[0].collapsed, true);

  const glanceSkipped = snapshot.skipped.find((u) => u.name === "Quick Glance");
  assert.ok(glanceSkipped, "Glance tab must be recorded in skipped");
  assert.equal(glanceSkipped.skipReason, "glance");

  const pinnedUnit = snapshot.units.find((u) => u.name === "PinnedGroup");
  assert.equal(pinnedUnit.pinned, true, "pinned derived from pinnedTabsContainer containment");

  const regularUnit = snapshot.units.find((u) => u.name === "RegularTab");
  assert.equal(regularUnit.pinned, false, "Regular container overrides stray node.pinned");
});

test("workspace-browser: collapsed snapshot/restore, rollback on mid-move error, and captureUndoSnapshot/restoreUndoSnapshot", () => {
  const { win, wsA, wsB } = createWorkspaceFixture();

  const folder = createNode("zen-folder", { label: "Collapsed Folder", "zen-workspace-id": "ws-a", collapsed: true });
  const fTab = createNode("tab", { label: "Doc", "zen-workspace-id": "ws-a", url: "https://docs.example.com" });
  folder.appendChild(fTab);
  const anchorTab = createNode("tab", { label: "Anchor", "zen-workspace-id": "ws-a", url: "https://anchor.example.com" });
  wsA.tabsContainer.appendChild(folder);
  wsA.tabsContainer.appendChild(anchorTab);
  win.gZenWorkspaces.allStoredTabs = [fTab, anchorTab];

  // 1. Rollback test: simulate partial mutation then throw in changeFolderToSpace
  const snap1 = snapshotWorkspaceUnits(win, []);
  const folderUnit1 = snap1.units.find((u) => u.name === "Collapsed Folder");
  const origChangeFolder = win.gZenFolders.changeFolderToSpace;
  let shouldThrow = true;
  let folderApiCalls = 0;
  win.gZenFolders.changeFolderToSpace = (node, targetId, opts) => {
    folderApiCalls += 1;
    if (shouldThrow && targetId === "ws-b") {
      node.setAttribute("zen-workspace-id", targetId);
      fTab.setAttribute("zen-workspace-id", targetId);
      node.collapsed = false;
      throw new Error("Simulated folder transfer failure");
    }
    return origChangeFolder(node, targetId, opts);
  };

  assert.throws(() => moveWorkspaceUnit(win, folderUnit1, "ws-b"), /Simulated folder transfer failure/);
  assert.equal(folderApiCalls, 1, "Rollback must NOT re-call changeFolderToSpace when the forward call itself threw");
  assert.equal(folder.parentElement, wsA.tabsContainer, "Rollback restores DOM parent");
  assert.equal(folder.nextSibling, anchorTab, "Rollback restores exact sibling position");
  assert.equal(folder.getAttribute("zen-workspace-id"), "ws-a", "Rollback restores folder workspace ID");
  assert.equal(fTab.getAttribute("zen-workspace-id"), "ws-a", "Rollback restores tab workspace ID");
  assert.equal(folder.collapsed, true, "Rollback restores collapsed state");

  // 1b. Rollback test when forward changeFolderToSpace SUCCEEDS and a later step fails
  shouldThrow = false;
  folderApiCalls = 0;
  const rollbackTargets = [];
  win.gZenFolders.changeFolderToSpace = (node, targetId, opts) => {
    folderApiCalls += 1;
    rollbackTargets.push(targetId);
    return origChangeFolder(node, targetId, opts);
  };
  const origInsertBeforeB = wsB.tabsContainer.insertBefore.bind(wsB.tabsContainer);
  wsB.tabsContainer.insertBefore = () => { throw new Error("Simulated post-folder DOM append failure"); };
  const snap1b = snapshotWorkspaceUnits(win, []);
  const folderUnit1b = snap1b.units.find((u) => u.name === "Collapsed Folder");
  assert.throws(() => moveWorkspaceUnit(win, folderUnit1b, "ws-b"), /Simulated post-folder DOM append failure/);
  wsB.tabsContainer.insertBefore = origInsertBeforeB;
  assert.equal(folderApiCalls, 2, "Rollback invokes changeFolderToSpace back to origin when forward call succeeded");
  assert.deepEqual(rollbackTargets, ["ws-b", "ws-a"]);
  assert.equal(folder.parentElement, wsA.tabsContainer);
  assert.equal(folder.getAttribute("zen-workspace-id"), "ws-a");
  assert.equal(fTab.getAttribute("zen-workspace-id"), "ws-a");
  assert.equal(folder.collapsed, true);

  // 1c. Rollback does NOT re-call zenHandleTabMove when zenHandleTabMove itself threw before moving DOM
  const origHandleMove = win.gBrowser.zenHandleTabMove;
  let handleMoveCalls = 0;
  win.gBrowser.zenHandleTabMove = (node) => {
    handleMoveCalls += 1;
    throw new Error("Simulated zenHandleTabMove failure");
  };
  const snap1c = snapshotWorkspaceUnits(win, []);
  const folderUnit1c = snap1c.units.find((u) => u.name === "Collapsed Folder");
  assert.throws(() => moveWorkspaceUnit(win, folderUnit1c, "ws-b"), /Simulated zenHandleTabMove failure/);
  win.gBrowser.zenHandleTabMove = origHandleMove;
  assert.equal(handleMoveCalls, 1, "Rollback must NOT re-call zenHandleTabMove when node never left its original DOM slot");
  assert.equal(folder.parentElement, wsA.tabsContainer);
  assert.equal(folder.nextSibling, anchorTab);

  // 2. Successful move preserves collapsed even if native move expands it
  win.gZenFolders.changeFolderToSpace = (node, targetId, opts) => {
    node.collapsed = false; // Simulate native Zen auto-expanding on move
    return origChangeFolder(node, targetId, opts);
  };

  const snap2 = snapshotWorkspaceUnits(win, []);
  const folderUnit2 = snap2.units.find((u) => u.name === "Collapsed Folder");
  const tabUnit2 = snap2.units.find((u) => u.name === "Anchor");
  const undoSnapshot = captureUndoSnapshot(win, [
    { unit: folderUnit2, toWorkspaceId: "ws-b" },
    { unit: tabUnit2, toWorkspaceId: "ws-b" },
  ]);

  moveWorkspaceUnit(win, folderUnit2, "ws-b");
  moveWorkspaceUnit(win, tabUnit2, "ws-b");
  assert.equal(workspaceUnitIsAtTarget(win, folderUnit2, "ws-b"), true);
  assert.equal(folder.collapsed, true, "Collapsed state restored after move");

  // 3. 1-click Undo restores both units in reverse order back to ws-a with original order & collapse
  const restored = restoreUndoSnapshot(win, undoSnapshot);
  assert.equal(restored.restored, 2);
  assert.equal(restored.failed, 0);
  assert.equal(folder.parentElement, wsA.tabsContainer);
  assert.equal(anchorTab.parentElement, wsA.tabsContainer);
  assert.equal(wsA.tabsContainer.children[0], folder, "Original sibling order restored");
  assert.equal(wsA.tabsContainer.children[1], anchorTab);
  assert.equal(folder.collapsed, true, "Original collapsed state restored on undo");
  assert.equal(folder.getAttribute("zen-workspace-id"), "ws-a");
  assert.equal(anchorTab.getAttribute("zen-workspace-id"), "ws-a");
});

test("workspace-browser: isWorkspaceContainerCompatible enforces container-bound Spaces", () => {
  const workUnit = { workspaceId: "ws-work", userContextIds: [2] };
  const mixedUnit = { workspaceId: "ws-work", userContextIds: [2, 3] };

  assert.equal(isWorkspaceContainerCompatible(workUnit, { id: "ws-work", containerTabId: 99 }), true, "Origin Space always allowed");
  assert.equal(isWorkspaceContainerCompatible(workUnit, { id: "ws-open", containerTabId: 0 }), true, "Unpinned Space accepts any container");
  assert.equal(isWorkspaceContainerCompatible(workUnit, { id: "ws-work2", containerTabId: 2 }), true, "Matching container allowed");
  assert.equal(isWorkspaceContainerCompatible(workUnit, { id: "ws-bank", containerTabId: 5 }), false, "Mismatched container blocked");
  assert.equal(isWorkspaceContainerCompatible(mixedUnit, { id: "ws-work2", containerTabId: 2 }), false, "Mixed-container unit blocked");
  assert.equal(
    isWorkspaceContainerCompatible(workUnit, { id: "ws-bank", containerTabId: 5 }, { respectContainers: false }),
    true,
    "Disabled flag bypasses check",
  );
});

test("workspace-browser: split-view moves cleanly without dedicated gZenViewSplitter workspace method and calls optional sync if present", () => {
  const { win, wsA, wsB } = createWorkspaceFixture();
  // Real Zen exposes gZenViewSplitter without a dedicated workspace-change method.
  win.gZenViewSplitter = {};

  const splitGroup = createNode("tab-group", {
    label: "Dev Split",
    "split-view-group": "true",
    "zen-workspace-id": "ws-a",
  });
  const s1 = createNode("tab", { label: "Split A", "zen-workspace-id": "ws-a", url: "https://github.com/a" });
  const s2 = createNode("tab", { label: "Split B", "zen-workspace-id": "ws-a", url: "https://github.com/b" });
  splitGroup.appendChild(s1);
  splitGroup.appendChild(s2);
  wsA.tabsContainer.appendChild(splitGroup);
  win.gZenWorkspaces.allStoredTabs = [s1, s2];

  const snap1 = snapshotWorkspaceUnits(win, []);
  const splitUnit = snap1.units.find((u) => u.kind === "split-view");
  assert.ok(splitUnit, "Split view unit must be snapshotted");

  assert.doesNotThrow(() => moveWorkspaceUnit(win, splitUnit, "ws-b"));
  assert.equal(workspaceUnitIsAtTarget(win, splitUnit, "ws-b"), true);
  assert.equal(splitGroup.parentElement, wsB.tabsContainer);
  assert.equal(splitGroup.getAttribute("zen-workspace-id"), "ws-b");
  assert.equal(s1.getAttribute("zen-workspace-id"), "ws-b");
  assert.equal(s2.getAttribute("zen-workspace-id"), "ws-b");

  // When an optional gZenViewSplitter workspace sync method exists, invoke it safely.
  const synced = [];
  win.gZenViewSplitter = {
    moveSplitViewToWorkspace: (node, targetId) => synced.push({ node, targetId }),
  };
  const snap2 = snapshotWorkspaceUnits(win, []);
  const splitUnitBack = snap2.units.find((u) => u.kind === "split-view");
  moveWorkspaceUnit(win, splitUnitBack, "ws-a");
  assert.equal(synced.length, 1);
  assert.equal(synced[0].node, splitGroup);
  assert.equal(synced[0].targetId, "ws-a");
  assert.equal(splitGroup.parentElement, wsA.tabsContainer);
});

test("workspace-browser: whole-folder atomicity with nested subfolders, active loose tab survival on stale allStoredTabs, and visual metadata preservation", () => {
  const { win, wsA, wsB } = createWorkspaceFixture();

  // Helper to give a node a minimal CSSStyleDeclaration mock
  const attachStyle = (node, initial = {}) => {
    const vars = new Map(Object.entries(initial).map(([k, v]) => [k, Array.isArray(v) ? v : [v, ""]]));
    node.style = {
      getPropertyValue: (k) => (vars.has(k) ? vars.get(k)[0] : ""),
      getPropertyPriority: (k) => (vars.has(k) ? vars.get(k)[1] : ""),
      setProperty: (k, v, p = "") => { vars.set(k, [String(v), String(p || "")]); },
      removeProperty: (k) => { vars.delete(k); },
    };
  };

  // Top-level folder with custom color, emoji, color-strength, Zia folder-look, collapsed state,
  // placeholder tab, AND a nested child tab-group whose tabs are omitted from allStoredTabs!
  const outerFolder = createNode("tab-group", {
    label: "Antigravity Plugins",
    "zen-workspace-id": "ws-a",
    color: "purple",
    "data-zao-folder-emoji": "🚀",
    "data-zao-color-strength": "25",
    "atg-folder-look": "true",
    collapsed: true,
  });
  attachStyle(outerFolder, {
    "--tab-group-color": ["#7c5cff", "important"],
    "--zao-group-color-strength": ["25%", ""],
  });
  const directTab = createNode("tab", { label: "Plugin SDK", "zen-workspace-id": "ws-a", url: "https://docs.antigravity.dev/sdk" });
  const nestedSub = createNode("tab-group", { label: "Templates", "zen-workspace-id": "ws-a", collapsed: true });
  const nestedTab = createNode("tab", { label: "Starter Repo", "zen-workspace-id": "ws-a", url: "https://github.com/org/starter" });
  const hiddenPlaceholder = createNode("tab", { label: "", "zen-empty-tab": "true", "zen-workspace-id": "ws-a" });
  nestedSub.appendChild(nestedTab);
  outerFolder.appendChild(directTab);
  outerFolder.appendChild(nestedSub);
  outerFolder.appendChild(hiddenPlaceholder);
  wsA.tabsContainer.appendChild(outerFolder);

  // Active loose tab that is NOT yet in stale allStoredTabs, only in gBrowser.selectedTab / gBrowser.tabs!
  const activeLooseTab = createNode("tab", {
    label: "Active GitHub PR",
    "zen-workspace-id": "ws-a",
    url: "https://github.com/org/repo/pull/42",
  });
  wsA.tabsContainer.appendChild(activeLooseTab);

  // Unnamed folder carrying Zen's U+200B placeholder label
  const unnamedFolder = createNode("tab-group", { label: "\u200b", "zen-workspace-id": "ws-a" });
  const unnamedChild = createNode("tab", { label: "Amazon Cart", "zen-workspace-id": "ws-a", url: "https://amazon.de/gp/cart" });
  unnamedFolder.appendChild(unnamedChild);
  wsA.tabsContainer.appendChild(unnamedFolder);

  // Closing tab must be skipped at snapshot time
  const closingTab = createNode("tab", { label: "Closing", "zen-workspace-id": "ws-a", url: "https://example.com" });
  closingTab.closing = true;
  wsA.tabsContainer.appendChild(closingTab);

  // Simulate Zen's shallow allStoredTabs omitting nestedTab AND stale cache omitting activeLooseTab!
  win.gZenWorkspaces.allStoredTabs = [directTab, unnamedChild, closingTab];
  win.gBrowser.tabs = [directTab, activeLooseTab, unnamedChild, closingTab];
  win.gBrowser.selectedTab = activeLooseTab;

  const snap = snapshotWorkspaceUnits(win, []);

  // Must produce EXACTLY 3 atomic units: outerFolder (1 unit, never split!), activeLooseTab (1 unit), unnamedFolder (1 unit)
  assert.equal(snap.units.length, 3);
  const folderUnit = snap.units.find((u) => u.name === "Antigravity Plugins");
  assert.ok(folderUnit, "Top-level folder with nested subfolder must NOT be dropped");
  assert.equal(folderUnit.kind, "group");
  assert.equal(folderUnit.tabs.length, 2, "Whole folder captures both direct and nested tabs in ONE unit");
  assert.deepEqual(folderUnit.groupNames, ["Templates"]);
  assert.equal(snap.units.some((u) => u.name === "Plugin SDK" || u.name === "Starter Repo"), false, "Folder tabs must NEVER become separate units");

  const activeUnit = snap.units.find((u) => u.name === "Active GitHub PR");
  assert.ok(activeUnit, "Currently active loose tab must be captured even if allStoredTabs is stale");
  assert.equal(activeUnit.kind, "tab");

  const unnamedUnit = snap.units.find((u) => u.unnamed === true);
  assert.ok(unnamedUnit);
  assert.equal(unnamedUnit.name, "Unbenannt", "Zero-width U+200B label must be normalized");

  // Simulate Gecko connectedCallback dropping visual attrs/styles/collapsed during cross-Space move
  win.gBrowser.zenHandleTabMove = (_node, fn) => {
    fn();
    outerFolder.collapsed = false;
    nestedSub.collapsed = false;
    outerFolder.removeAttribute("color");
    outerFolder.removeAttribute("data-zao-folder-emoji");
    outerFolder.style.removeProperty("--tab-group-color");
  };

  const undoSnap = captureUndoSnapshot(win, [{ unit: folderUnit, toWorkspaceId: "ws-b" }]);
  moveWorkspaceUnit(win, folderUnit, "ws-b");

  // Entire folder tree moved atomically AND every visual attribute/style/collapsed state preserved!
  assert.equal(outerFolder.parentElement, wsB.tabsContainer);
  assert.equal(nestedSub.parentElement, outerFolder);
  assert.equal(directTab.parentElement, outerFolder);
  assert.equal(nestedTab.parentElement, nestedSub);
  assert.equal(outerFolder.getAttribute("zen-workspace-id"), "ws-b");
  assert.equal(nestedSub.getAttribute("zen-workspace-id"), "ws-b");
  assert.equal(directTab.getAttribute("zen-workspace-id"), "ws-b");
  assert.equal(nestedTab.getAttribute("zen-workspace-id"), "ws-b");
  assert.equal(hiddenPlaceholder.getAttribute("zen-workspace-id"), "ws-b", "Placeholder tab inside folder retagged too");
  assert.equal(outerFolder.collapsed, true, "Outer collapsed state preserved");
  assert.equal(nestedSub.collapsed, true, "Nested collapsed state preserved");
  assert.equal(outerFolder.getAttribute("color"), "purple", "Folder color preserved");
  assert.equal(outerFolder.getAttribute("data-zao-folder-emoji"), "🚀", "Folder emoji preserved");
  assert.equal(outerFolder.style.getPropertyValue("--tab-group-color"), "#7c5cff", "Inline hex CSS variable preserved");
  assert.equal(outerFolder.style.getPropertyPriority("--tab-group-color"), "important");

  // Undo restores folder back to ws-a with visual metadata intact
  const undoResult = restoreUndoSnapshot(win, undoSnap);
  assert.equal(undoResult.restored, 1);
  assert.equal(outerFolder.parentElement, wsA.tabsContainer);
  assert.equal(outerFolder.getAttribute("data-zao-folder-emoji"), "🚀");
  assert.equal(hiddenPlaceholder.getAttribute("zen-workspace-id"), "ws-a");
});

test("workspace-sort: organizeWorkspaces routes Allgemein folders & active loose tab to matching Spaces and preserves focus", async () => {
  const wsAllg = createNode("zen-workspace", { id: "ws-allg" });
  wsAllg.pinnedTabsContainer = createNode("div");
  wsAllg.tabsContainer = createNode("div");
  wsAllg.appendChild(wsAllg.pinnedTabsContainer);
  wsAllg.appendChild(wsAllg.tabsContainer);
  wsAllg.checkPinsExistence = () => {};

  const wsCode = createNode("zen-workspace", { id: "ws-code" });
  wsCode.pinnedTabsContainer = createNode("div");
  wsCode.tabsContainer = createNode("div");
  wsCode.appendChild(wsCode.pinnedTabsContainer);
  wsCode.appendChild(wsCode.tabsContainer);
  wsCode.checkPinsExistence = () => {};

  const wsShop = createNode("zen-workspace", { id: "ws-shop" });
  wsShop.pinnedTabsContainer = createNode("div");
  wsShop.tabsContainer = createNode("div");
  wsShop.appendChild(wsShop.pinnedTabsContainer);
  wsShop.appendChild(wsShop.tabsContainer);
  wsShop.checkPinsExistence = () => {};

  const spaces = [
    { uuid: "ws-allg", name: "Allgemein", containerTabId: 0 },
    { uuid: "ws-code", name: "Code", containerTabId: 0 },
    { uuid: "ws-shop", name: "Shopping", containerTabId: 0 },
  ];
  const byId = new Map([["ws-allg", wsAllg], ["ws-code", wsCode], ["ws-shop", wsShop]]);

  const pluginsFolder = createNode("tab-group", { label: "Antigravity Plugins", "zen-workspace-id": "ws-allg", collapsed: true });
  const pTab1 = createNode("tab", { label: "SDK Docs", "zen-workspace-id": "ws-allg", url: "https://docs.antigravity.dev" });
  const pTab2 = createNode("tab", { label: "GitHub Repo", "zen-workspace-id": "ws-allg", url: "https://github.com/org/plugins" });
  pluginsFolder.appendChild(pTab1);
  pluginsFolder.appendChild(pTab2);

  const activeLoose = createNode("tab", { label: "TypeScript Handbook", "zen-workspace-id": "ws-allg", url: "https://typescriptlang.org/docs" });
  const shopLoose = createNode("tab", { label: "Amazon Cart", "zen-workspace-id": "ws-allg", url: "https://amazon.de/gp/cart" });
  const weatherLoose = createNode("tab", { label: "Wetter Berlin", "zen-workspace-id": "ws-allg", url: "https://wetter.com/berlin" });

  wsAllg.tabsContainer.appendChild(pluginsFolder);
  wsAllg.tabsContainer.appendChild(activeLoose);
  wsAllg.tabsContainer.appendChild(shopLoose);
  wsAllg.tabsContainer.appendChild(weatherLoose);

  const workspaceSwitches = [];
  const doc = {
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
    documentElement: createNode("html"),
    createElementNS: (_ns, tag) => createNode(tag),
  };

  const win = {
    document: doc,
    gReduceMotion: true,
    closed: false,
    CustomEvent: class CustomEvent { constructor(type) { this.type = type; } },
    addEventListener() {},
    removeEventListener() {},
    setTimeout: (fn, ms) => {
      const id = setTimeout(fn, ms);
      id?.unref?.();
      return id;
    },
    clearTimeout,
    gZenWorkspaces: {
      activeWorkspace: "ws-allg",
      activeWorkspaceElement: wsAllg,
      allStoredTabs: [pTab1, pTab2, activeLoose, shopLoose, weatherLoose],
      lastSelectedWorkspaceTabs: {},
      getWorkspaces: () => spaces,
      workspaceElement: (id) => byId.get(id) || null,
      moveTabToWorkspace: (tab, targetId) => {
        tab.setAttribute("zen-workspace-id", targetId);
        byId.get(targetId).tabsContainer.appendChild(tab);
      },
      changeWorkspaceWithID: async (targetId) => {
        workspaceSwitches.push({
          targetId,
          preSeededLastSelected: win.gZenWorkspaces.lastSelectedWorkspaceTabs[targetId],
        });
        win.gZenWorkspaces.activeWorkspace = targetId;
        win.gZenWorkspaces.activeWorkspaceElement = byId.get(targetId);
      },
      updateTabsContainers: () => {},
    },
    gBrowser: {
      tabs: [pTab1, pTab2, activeLoose, shopLoose, weatherLoose],
      selectedTab: activeLoose,
      tabContainer: { _invalidateCachedTabs: () => {} },
      zenHandleTabMove: (_node, fn) => fn(),
      TabStateFlusher: { flush: async () => {} },
    },
    fetch: async (_url, init) => {
      const payload = JSON.parse(init.body);
      const answers = {};
      for (const [idx, u] of payload.state.units.entries()) {
        if (u.name === "Antigravity Plugins" || u.name === "TypeScript Handbook") {
          answers[`unit_${idx}`] = { choice: "ws-code", probabilities: { "ws-allg": 0.28, "ws-code": 0.66, "ws-shop": 0.06 } };
        } else if (u.name === "Amazon Cart") {
          answers[`unit_${idx}`] = { choice: "ws-shop", probabilities: { "ws-allg": 0.22, "ws-code": 0.05, "ws-shop": 0.73 } };
        } else {
          answers[`unit_${idx}`] = { choice: "ws-allg", probabilities: { "ws-allg": 0.80, "ws-code": 0.10, "ws-shop": 0.10 } };
        }
      }
      return new Response(JSON.stringify({ answers }), { status: 200 });
    },
  };

  const prevServices = globalThis.Services;
  globalThis.Services = {
    prefs: {
      PREF_STRING: "string",
      PREF_BOOL: "bool",
      prefHasUserValue: () => true,
      getPrefType: (name) => (name.includes("consent") || name.includes("respect") ? "bool" : "string"),
      getStringPref: (name, fallback = "") => {
        if (name.includes("api-key")) return "test-token";
        if (name.includes("strictness")) return "balanced";
        return fallback;
      },
      getBoolPref: (_name, fallback = true) => fallback,
    },
  };

  try {
    const run = await organizeWorkspaces(win);
    assert.equal(run.finished, true);
    assert.equal(run.errors.length, 0);
    assert.equal(run.moved, 3, "Whole folder + active Code tab + Shopping tab all move");
    assert.equal(run.kept, 1, "General weather tab stays in Allgemein");

    // Folder moved intact (never split)
    assert.equal(pluginsFolder.parentElement, wsCode.tabsContainer);
    assert.equal(pTab1.parentElement, pluginsFolder);
    assert.equal(pTab2.parentElement, pluginsFolder);
    assert.equal(pluginsFolder.collapsed, true);

    // Loose tabs routed accurately
    assert.equal(activeLoose.parentElement, wsCode.tabsContainer);
    assert.equal(shopLoose.parentElement, wsShop.tabsContainer);
    assert.equal(weatherLoose.parentElement, wsAllg.tabsContainer);

    // Active loose tab remained selected and target Space was pre-seeded + switched cleanly
    assert.equal(win.gBrowser.selectedTab, activeLoose);
    assert.equal(win.gZenWorkspaces.activeWorkspace, "ws-code");
    assert.equal(workspaceSwitches.length, 1);
    assert.equal(workspaceSwitches[0].targetId, "ws-code");
    assert.equal(workspaceSwitches[0].preSeededLastSelected, activeLoose);

    // Animation metadata handoff preserves backward-compatible + rich fields for sort-animation
    const spacesById = new Map(spaces.map((s) => [s.uuid, { id: s.uuid, name: s.name }]));
    const animEntries = buildWorkspaceAnimationEntries([
      {
        unit: { id: "u0", name: "Antigravity Plugins", kind: "group", workspaceId: "ws-allg", tabs: [{}, {}], _node: pluginsFolder },
        toWorkspaceId: "ws-code",
      },
      {
        unit: { id: "u1", name: "Amazon Cart", kind: "tab", workspaceId: "ws-allg", tabs: [{}], _node: shopLoose },
        toWorkspaceId: "ws-shop",
      },
    ], spacesById);
    assert.deepEqual(animEntries[0], {
      node: pluginsFolder,
      label: "Antigravity Plugins",
      fromWorkspaceId: "ws-allg",
      toWorkspaceId: "ws-code",
      sourceSpaceId: "ws-allg",
      targetSpaceId: "ws-code",
      sourceSpaceName: "Allgemein",
      targetSpaceName: "Code",
      isFolder: true,
      kind: "group",
      tabCount: 2,
    });
    assert.equal(animEntries[1].isFolder, false);
    assert.equal(animEntries[1].targetSpaceName, "Shopping");
    assert.equal(animEntries[1].tabCount, 1);
  } finally {
    if (win._zaoDoneTimer) clearTimeout(win._zaoDoneTimer);
    globalThis.Services = prevServices;
  }
});

// ─── 2. new-group-consolidation.mjs ──────────────────────────────────────────

test("new-group-consolidation: German umlauts Bücher vs Bächer, CJK/empty-norm guard, non-mutating clone, duplicate-key preservation", async () => {
  // German umlauts must stay distinct
  assert.notEqual(normalizeNameForDedupe("Bücher"), normalizeNameForDedupe("Bächer"));
  const umlautGroups = [
    { name: "Bücher", tabs: [{ title: "Roman" }] },
    { name: "Bächer", tabs: [{ title: "Fluss" }] },
  ];
  const umlautOut = await consolidateNewGroups(umlautGroups, null);
  assert.equal(umlautOut.length, 2, "Bücher and Bächer must never collapse");

  // CJK names preserve Unicode letters; symbol/emoji-only empty norms must never collapse into one bucket
  const intlInput = [
    { name: "開発", tabs: [{ id: 1 }] },
    { name: "買い物", tabs: [{ id: 2 }] },
    { name: "🚀", tabs: [{ id: 3 }] },
    { name: "🔥", tabs: [{ id: 4 }] },
  ];
  const intlOut = await consolidateNewGroups(intlInput, null);
  assert.equal(intlOut.length, 4, "Distinct CJK and emoji-only names must not merge");

  // Non-mutating clone guarantee
  const original = [
    { name: "Dev Tools", tabs: [{ id: 1 }] },
    { name: "Dev", tabs: [{ id: 2 }] },
  ];
  const snapshotBefore = JSON.stringify(original);
  const consolidated = await consolidateNewGroups(original, null);
  assert.equal(JSON.stringify(original), snapshotBefore, "Input array and group.tabs must never be mutated");
  assert.equal(consolidated.length, 1);
  assert.equal(consolidated[0].tabs.length, 2);

  // applyMergePlan duplicate-key preservation (case-colliding source groups both preserved)
  const caseDupInput = [
    { name: "Dev", tabs: [{ id: 1 }] },
    { name: "dev", tabs: [{ id: 2 }] },
    { name: "Docs", tabs: [{ id: 3 }] },
  ];
  const merged = await consolidateNewGroups(
    caseDupInput,
    async () => ({ Dev: "Engineering", Docs: "Documentation" }),
  );
  const eng = merged.find((g) => g.name === "Engineering");
  assert.ok(eng);
  assert.deepEqual(eng.tabs.map((t) => t.id), [1, 2], "Both case-colliding groups preserved in merge plan");
});
