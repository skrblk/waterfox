import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";

import { TreeTabsUI } from "../../TreeTabsUI.sys.mjs";

const REPO_ROOT = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  "../../../../../../"
);

function buildErgonomicsHarness() {
  const svcSource = readFileSync(
    path.join(
      REPO_ROOT,
      "waterfox/browser/components/tabbrowser/TreeTabsService.sys.mjs"
    ),
    "utf8"
  ).replace(/^export const TreeTabsService/m, "const TreeTabsService");

  const storeSource = readFileSync(
    path.join(
      REPO_ROOT,
      "waterfox/browser/components/tabbrowser/TreeTabsStore.sys.mjs"
    ),
    "utf8"
  )
    .replace(
      /^import \{ clearTimeout, setTimeout \} from "resource:\/\/gre\/modules\/Timer\.sys\.mjs";$/m,
      ""
    )
    .replace(/^export const TreeTabsStore/m, "const TreeTabsStore");

  const scriptSrc = `
    const TreeTabsService = (() => {
      ${svcSource}
      return TreeTabsService;
    })();
    const TreeTabsStore = (() => {
      ${storeSource}
      return TreeTabsStore;
    })();
    globalThis.__result = { TreeTabsService, TreeTabsStore, notifyLog };
  `;

  const notifyLog = [];
  const windows = [];
  const prefs = new Map([
    ["browser.tabs.verticalTabs.tree.enabled", true],
    ["browser.tabs.verticalTabs.tree.autoAttach", true],
    ["browser.tabs.verticalTabs.tree.closeParentBehavior", 0],
    ["browser.tabs.verticalTabs.tree.closeParentBehavior.collapsed", -1],
  ]);

  const tabCustomValues = new WeakMap();
  const winCustomValues = new WeakMap();

  const SessionStore = {
    getCustomTabValue(tab, key) {
      return tabCustomValues.get(tab)?.get(key) || "";
    },
    setCustomTabValue(tab, key, value) {
      if (!tabCustomValues.has(tab)) {
        tabCustomValues.set(tab, new Map());
      }
      tabCustomValues.get(tab).set(key, String(value));
    },
    deleteCustomTabValue(tab, key) {
      tabCustomValues.get(tab)?.delete(key);
    },
    getCustomWindowValue(win, key) {
      return winCustomValues.get(win)?.get(key) || "";
    },
    setCustomWindowValue(win, key, value) {
      if (!winCustomValues.has(win)) {
        winCustomValues.set(win, new Map());
      }
      winCustomValues.get(win).set(key, String(value));
    },
    isTabRestoring() {
      return false;
    },
  };

  let uuidCounter = 1;
  const ctx = {
    console,
    setTimeout,
    clearTimeout,
    notifyLog,
    Services: {
      prefs: {
        getBoolPref: (k, d) => (prefs.has(k) ? prefs.get(k) : d),
        getIntPref: (k, d) => (prefs.has(k) ? prefs.get(k) : d),
        addObserver() {},
        removeObserver() {},
      },
      obs: {
        notifyObservers(subject, topic) {
          notifyLog.push({ topic, payload: subject?.wrappedJSObject ?? subject });
        },
        addObserver() {},
        removeObserver() {},
      },
      uuid: {
        generateUUID: () => ({ toString: () => `{guid-${uuidCounter++}}` }),
      },
      wm: {
        getEnumerator: () => windows,
      },
    },
    ChromeUtils: {
      defineESModuleGetters(target, map) {
        for (const key of Object.keys(map)) {
          Object.defineProperty(target, key, {
            configurable: true,
            get() {
              if (key === "SessionStore") {
                return SessionStore;
              }
              if (key === "TreeTabsService") {
                return ctx.__result?.TreeTabsService;
              }
              if (key === "TreeTabsStore") {
                return ctx.__result?.TreeTabsStore;
              }
              if (key === "TreeTabsMigration") {
                return {
                  maybeMigrate() {},
                  readTabKey(tab, k) {
                    return SessionStore.getCustomTabValue(tab, `treeTabs:${k}`) || null;
                  },
                  writeTabKey(tab, k, json) {
                    SessionStore.setCustomTabValue(tab, `treeTabs:${k}`, json);
                  },
                  deleteTabKey(tab, k) {
                    SessionStore.deleteCustomTabValue(tab, `treeTabs:${k}`);
                  },
                  readWindowEntry(win, k) {
                    return {
                      value: SessionStore.getCustomWindowValue(win, `treeTabs:${k}`) || null,
                      legacy: false,
                    };
                  },
                  writeWindowKey(win, k, json) {
                    SessionStore.setCustomWindowValue(win, `treeTabs:${k}`, json);
                  },
                };
              }
              if (key === "TabIsolation") {
                return { canShareTree: () => true };
              }
              if (key === "TreeTabsGroups") {
                return {
                  isGroupTab: () => false,
                  getReplacedParentCount: () => 0,
                  cleanupNeedlessGroupTabs() {},
                };
              }
              return null;
            },
          });
        }
      },
    },
  };

  vm.createContext(ctx);
  vm.runInContext(scriptSrc, ctx);

  function makeWindow() {
    const win = {
      gBrowser: {
        tabs: [],
        tabContainer: { verticalMode: true },
        moveTabTo(tab, { tabIndex }) {
          const tabs = win.gBrowser.tabs;
          const old = tabs.indexOf(tab);
          if (old >= 0) {
            tabs.splice(old, 1);
          }
          tabs.splice(tabIndex, 0, tab);
          tabs.forEach((t, i) => {
            t._tPos = i;
          });
        },
        moveTabsAfter(elements, anchor) {
          let target = anchor;
          const tabs = win.gBrowser.tabs;
          for (const el of elements) {
            const old = tabs.indexOf(el);
            if (old >= 0) {
              tabs.splice(old, 1);
            }
            const idx = tabs.indexOf(target) + 1;
            tabs.splice(idx, 0, el);
            target = el;
          }
          tabs.forEach((t, i) => {
            t._tPos = i;
          });
        },
      },
      addEventListener() {},
      removeEventListener() {},
    };
    windows.push(win);
    return win;
  }

  let panelId = 1;
  function makeTab(win, label, { pinned = false, workspaceHidden = false } = {}) {
    const attrs = new Map();
    if (workspaceHidden) {
      attrs.set("data-workspace-hidden", "true");
    }
    const tab = {
      label,
      pinned,
      closing: false,
      hidden: false,
      isConnected: true,
      linkedPanel: `panel-${panelId++}`,
      documentGlobal: win,
      group: null,
      splitview: null,
      _tPos: win.gBrowser.tabs.length,
      hasAttribute: name => attrs.has(name),
      getAttribute: name => attrs.get(name) ?? null,
      setAttribute: (name, value) => attrs.set(name, String(value)),
      removeAttribute: name => attrs.delete(name),
    };
    win.gBrowser.tabs.push(tab);
    return tab;
  }

  return {
    TreeTabsService: ctx.__result.TreeTabsService,
    TreeTabsStore: ctx.__result.TreeTabsStore,
    SessionStore,
    notifyLog,
    prefs,
    makeWindow,
    makeTab,
  };
}

function earlyTree(t) {
  const { TreeTabsService: T, TreeTabsStore: S, makeWindow, makeTab, SessionStore } =
    buildErgonomicsHarness();
  const win = makeWindow();
  T.init(win);
  S.initWindow(win);
  t.after(() => S.uninitWindow(win));
  const root = makeTab(win, "Root"), child = makeTab(win, "Child");
  T.onTabOpened(root);
  T.onTabOpened(child, { openerTab: root });
  T.attachTab(child, root);
  T.collapseSubtree(root);
  S.onTreeEvent("tree-tabs-structure-changed", { window: win });
  assert.ok(S.isRestorePending(win));
  assert.ok(S._dirtyRestoreWindows.has(win));
  assert.equal(S.loadWindowStructure(win), null);
  return { win, S, T, root, child, SessionStore };
}

test("quick exit saves a new folded tree while the startup guard is active", t => {
  const { win, S, child } = earlyTree(t);
  S.observe(null, "quit-application-granted");
  const saved = S.loadWindowStructure(win);
  assert.equal(saved?.[1]?.parent, 0);
  assert.equal(saved[0].collapsed, true);
  assert.ok(S.loadTabState(child).hasAncestorData);
  assert.equal(S._pendingSaves.has(win), false);
});

test("closing the window flushes a change still inside the save debounce", t => {
  const { win, S } = earlyTree(t);
  S.clearRestoreGuard(win);
  assert.ok(S._pendingSaves.has(win));
  S.handleEvent({ type: "SSWindowClosing", target: win });
  assert.equal(S.loadWindowStructure(win)?.[1]?.parent, 0);
  assert.equal(S._pendingSaves.has(win), false);
});

test("shutdown leaves unresolved or previously saved tree data alone", t => {
  for (const kind of ["session", "external", "undo", "closing", "tab", "order", "window"]) {
    const { win, S, child, SessionStore } = earlyTree(t);
    if (kind === "session") S._sessionRestoringWindows.add(win);
    if (kind === "external") S._pendingWindowRestores.add(win);
    if (kind === "undo") S._restoringClosedTreeSets.add(win);
    if (kind === "closing") S._activeClosedTreeSets.set(win, {});
    if (kind === "tab") SessionStore.setCustomTabValue(child, "treeTabs:ancestors", '["saved"]');
    if (kind === "order") SessionStore.setCustomTabValue(child, "treeTabs:insert-after", '"saved"');
    if (kind === "window") SessionStore.setCustomWindowValue(win, "treeTabs:tree-structure", '[{"parent":3}]');
    const before = S.loadWindowStructure(win);
    if (kind === "window") assert.equal(before?.[0]?.parent, 3);
    S.observe(null, "quit-application-granted");
    S.handleEvent({ type: "SSWindowClosing", target: win });
    assert.deepEqual(S.loadWindowStructure(win), before, kind);
    assert.equal(S.loadTabState(child).ancestors.join(), kind === "tab" ? "saved" : "", kind);
    if (kind === "order") assert.equal(S.loadTabState(child).insertAfter, "saved");
    S._restoringClosedTreeSets.delete(win);
    S._activeClosedTreeSets.delete(win);
  }
});

test("per-tab colors normalize, notify, persist in TreeTabsStore, and survive cross-window restore", () => {
  const { TreeTabsService, TreeTabsStore, notifyLog, makeWindow, makeTab } =
    buildErgonomicsHarness();
  const win1 = makeWindow();
  const win2 = makeWindow();
  TreeTabsService.init(win1);
  TreeTabsService.init(win2);

  const root = makeTab(win1, "Root");
  const child = makeTab(win1, "Child");
  TreeTabsService.onTabOpened(root);
  TreeTabsService.onTabOpened(child, { openerTab: root });
  TreeTabsService.attachTab(child, root);

  assert.equal(TreeTabsService.getTabColor(root), null);
  assert.equal(TreeTabsService.setTabColor(root, "not-a-color"), false);
  assert.equal(TreeTabsService.getTabColor(root), null);

  assert.equal(TreeTabsService.setTabColor(root, "  PURPLE "), true);
  assert.equal(TreeTabsService.getTabColor(root), "purple");
  assert.equal(TreeTabsService.setTabColor(child, "cyan"), true);
  assert.equal(TreeTabsService.getTabColor(child), "cyan");

  assert.ok(
    notifyLog.some(
      n =>
        n.topic === "tree-tabs-color-changed" &&
        n.payload.tab === root &&
        n.payload.color === "purple"
    )
  );

  // Persist into SessionStore via TreeTabsStore and reload.
  TreeTabsStore.saveTabState(root, { force: true });
  TreeTabsStore.saveTabState(child, { force: true });
  TreeTabsStore.saveWindowStructure(win1);

  assert.equal(TreeTabsStore.loadTabState(root).tabColor, "purple");
  assert.equal(TreeTabsStore.loadTabState(child).tabColor, "cyan");

  const storedStructure = TreeTabsStore.loadWindowStructure(win1);
  assert.equal(storedStructure[0].color, "purple");
  assert.equal(storedStructure[1].color, "cyan");

  // Restore color into a fresh tab from stored tabData / structure entry.
  const restoredTab = makeTab(win1, "Restored");
  TreeTabsService.onTabOpened(restoredTab);
  TreeTabsStore._restoreTabColor(restoredTab, { tabColor: "pink" }, null);
  assert.equal(TreeTabsService.getTabColor(restoredTab), "pink");
  TreeTabsStore._restoreTabColor(restoredTab, null, { color: "yellow" });
  assert.equal(TreeTabsService.getTabColor(restoredTab), "yellow");

  // Clear color removes persisted value cleanly.
  assert.equal(TreeTabsService.setTabColor(child, "clear"), true);
  assert.equal(TreeTabsService.getTabColor(child), null);
  TreeTabsStore.saveTabState(child, { force: true });
  assert.equal(TreeTabsStore.loadTabState(child).tabColor, null);

  // Cross-window snapshot & restore preserves color & sticky.
  TreeTabsService.setTabColor(child, "orange");
  TreeTabsService.setSticky(root, true);
  const state1 = TreeTabsService._getWindowState(win1);
  const snapshot = TreeTabsService._snapshotSubtree(state1, root);

  const adoptedRoot = makeTab(win2, "Root");
  const adoptedChild = makeTab(win2, "Child");
  const adoptedMap = new Map([
    [root, adoptedRoot],
    [child, adoptedChild],
  ]);
  TreeTabsService.restoreSubtreeSnapshot(snapshot, adoptedMap);
  assert.equal(TreeTabsService.getTabColor(adoptedRoot), "purple");
  assert.equal(TreeTabsService.getTabColor(adoptedChild), "orange");
  assert.equal(TreeTabsService.isSticky(adoptedRoot), true);
});

test("branch focus expands ancestor spine + target, filters siblings, and handles root close cleanly", () => {
  const { TreeTabsService, notifyLog, prefs, makeWindow, makeTab } =
    buildErgonomicsHarness();
  const win = makeWindow();
  TreeTabsService.init(win);

  const pinned = makeTab(win, "Pinned", { pinned: true });
  const a = makeTab(win, "A");
  const b = makeTab(win, "B");
  const b1 = makeTab(win, "B1");
  const b2 = makeTab(win, "B2");
  const c = makeTab(win, "C");
  for (const t of [pinned, a, b, b1, b2, c]) {
    TreeTabsService.onTabOpened(t);
  }
  TreeTabsService.attachTab(b, a);
  TreeTabsService.attachTab(b1, b);
  TreeTabsService.attachTab(b2, b);

  // Collapse A and B before focusing B.
  TreeTabsService.collapseSubtree(b);
  TreeTabsService.collapseSubtree(a);
  assert.equal(TreeTabsService.isCollapsed(a), true);
  assert.equal(TreeTabsService.isCollapsed(b), true);

  assert.equal(TreeTabsService.focusBranch(b), b);
  assert.equal(TreeTabsService.getFocusedBranchRoot(win), b);
  assert.equal(TreeTabsService.isCollapsed(a), false, "ancestor auto-expanded");
  assert.equal(TreeTabsService.isCollapsed(b), false, "focus root auto-expanded");

  // Pinned, ancestor spine (A), focus root (B), and descendants (B1, B2) stay visible.
  assert.equal(TreeTabsService.isTabInFocusedBranch(pinned), true);
  assert.equal(TreeTabsService.isTabInFocusedBranch(a), true);
  assert.equal(TreeTabsService.isTabInFocusedBranch(b), true);
  assert.equal(TreeTabsService.isTabInFocusedBranch(b1), true);
  assert.equal(TreeTabsService.isTabInFocusedBranch(b2), true);
  // Unrelated branch C is filtered out.
  assert.equal(TreeTabsService.isTabInFocusedBranch(c), false);

  // Closing focused root B under closeParentBehavior = 0 (not last child? B IS last child of A so let's add B_next first!)
  const bNext = makeTab(win, "BNext");
  TreeTabsService.onTabOpened(bNext);
  TreeTabsService.attachTab(bNext, a);
  assert.equal(TreeTabsService.isTabInFocusedBranch(bNext), false);

  // Under behavior = 0, B is not last child of A, so B1 is promoted and takes focus.
  prefs.set("browser.tabs.verticalTabs.tree.closeParentBehavior", 0);
  TreeTabsService.onTabClosed(b);
  assert.equal(TreeTabsService.getFocusedBranchRoot(win), b1);
  assert.equal(TreeTabsService.isTabInFocusedBranch(b2), true);
  assert.equal(TreeTabsService.isTabInFocusedBranch(c), false);

  // Closing B1 with behavior = 2 (close whole subtree) exits focus cleanly.
  prefs.set("browser.tabs.verticalTabs.tree.closeParentBehavior", 2);
  TreeTabsService.onTabClosed(b1);
  assert.equal(TreeTabsService.getFocusedBranchRoot(win), null);
  assert.equal(TreeTabsService.isTabInFocusedBranch(c), true);

  assert.ok(
    notifyLog.some(
      n => n.topic === "tree-tabs-focus-branch-changed" && n.payload.root === b
    )
  );
  assert.ok(
    notifyLog.some(
      n => n.topic === "tree-tabs-focus-branch-changed" && n.payload.root === null
    )
  );
});

function buildFocusHarness() {
  const { TreeTabsService: tree, TreeTabsStore: store, makeWindow, makeTab, prefs } =
    buildErgonomicsHarness();
  prefs.set("browser.tabs.verticalTabs.tree.autoAttach", 1);
  const win = makeWindow();
  tree.init(win);
  const frames = [];
  win.requestAnimationFrame = callback => frames.push(callback);
  const ui = TreeTabsUI.createController(win, {
    TreeTabsService: tree,
    TreeTabsStore: store,
  });
  Object.assign(ui, {
    _initialized: true,
    _tabContainer: win.gBrowser.tabContainer,
    _isEnabled: () => true,
    _isStickyActiveTabEnabled: () => false,
    _updateTab() {},
    _updateBranchMetadata() {},
    _updateFocusBanner() {},
    _scheduleStickyTabs() {},
    _scheduleViewportOutdentUpdate() {},
  });
  const tab = label => Object.assign(makeTab(win, label), { dataset: {} });
  const root = tab("Root");
  tree.onTabOpened(root);
  win.gBrowser.selectedTab = root;
  tree.focusBranch(root);
  return { win, tree, ui, tab, root, frames };
}

test("branch focus follows a split row when its panes swap", () => {
  const { win, tree, ui, tab, root } = buildFocusHarness();
  const second = tab("Second");
  const child = tab("Child");
  const other = tab("Unrelated");
  tree.onTabOpened(second);
  tree.onTabOpened(child, { opener: root });
  tree.onTabOpened(other);
  const attrs = new Set();
  const wrapper = {
    tabs: [root, second],
    hasAttribute: key => attrs.has(key),
    toggleAttribute: (key, on) => (on ? attrs.add(key) : attrs.delete(key)),
  };
  root.splitview = second.splitview = wrapper;
  ui._tabContainer.allSplitViews = [wrapper];
  ui._syncSplitViewTrees();
  wrapper.tabs = [second, root];
  win.gBrowser.tabs = [second, root, child, other];
  second._tPos = 0;
  root._tPos = 1;
  ui._syncSplitViewTrees();
  ui._updateHiddenTabs();

  assert.equal(tree.getFocusedBranchRoot(win), second);
  assert.equal(tree.getParent(child), second);
  for (const row of [wrapper, root, second, child]) {
    assert.ok(!row.hasAttribute("data-tree-focus-hidden"));
  }
  assert.ok(other.hasAttribute("data-tree-focus-hidden"));
});

test("branch focus filters background roots after TabOpen establishes tree placement", () => {
  const { tree, ui, tab, root, frames } = buildFocusHarness();
  const other = tab("Unrelated");
  const child = tab("Child");
  ui._handleTabOpen({ target: other });
  tree.onTabOpened(other, { treePlacement: "root-end", currentTab: root });
  ui._handleTabOpen({ target: child });
  tree.onTabOpened(child, { opener: root });
  for (const frame of frames.splice(0)) {
    frame();
  }
  assert.ok(other.hasAttribute("data-tree-focus-hidden"));
  assert.ok(!child.hasAttribute("data-tree-focus-hidden"));
});

test("collapseOtherBranches collapses sibling/cousin branches while preserving current branch and other workspaces", () => {
  const { TreeTabsService, makeWindow, makeTab } = buildErgonomicsHarness();
  const win = makeWindow();
  TreeTabsService.init(win);

  const a = makeTab(win, "A");
  const a1 = makeTab(win, "A1");
  const a1x = makeTab(win, "A1x");
  const b = makeTab(win, "B");
  const b1 = makeTab(win, "B1");
  const ws2 = makeTab(win, "WS2", { workspaceHidden: true });
  const ws2Child = makeTab(win, "WS2Child", { workspaceHidden: true });

  for (const t of [a, a1, a1x, b, b1, ws2, ws2Child]) {
    TreeTabsService.onTabOpened(t);
  }
  TreeTabsService.attachTab(a1, a);
  TreeTabsService.attachTab(a1x, a1);
  TreeTabsService.attachTab(b1, b);
  TreeTabsService.attachTab(ws2Child, ws2);

  const count = TreeTabsService.collapseOtherBranches(a1, {
    activeWorkspaceOnly: true,
  });
  assert.equal(count, 1);
  assert.equal(TreeTabsService.isCollapsed(b), true, "other active branch collapsed");
  assert.equal(TreeTabsService.isCollapsed(a), false, "ancestor stays expanded");
  assert.equal(TreeTabsService.isCollapsed(a1), false, "target branch stays expanded");
  assert.equal(
    TreeTabsService.isCollapsed(ws2),
    false,
    "hidden workspace branch untouched"
  );
});

test("reuniteSubtree preserves per-tab color and sticky flags when pulling separated descendants back", () => {
  const { TreeTabsService, makeWindow, makeTab } = buildErgonomicsHarness();
  const win = makeWindow();
  TreeTabsService.init(win);

  const a = makeTab(win, "A");
  const x = makeTab(win, "X");
  const b = makeTab(win, "B");
  for (const t of [a, x, b]) {
    TreeTabsService.onTabOpened(t);
  }
  TreeTabsService.attachTab(b, a);
  TreeTabsService.setTabColor(b, "green");
  TreeTabsService.setSticky(b, true);

  assert.equal(TreeTabsService.hasSeparatedDescendants(a), true);
  const res = TreeTabsService.reuniteSubtree(a);
  assert.equal(res.reunited, true);
  assert.equal(TreeTabsService.hasSeparatedDescendants(a), false);
  assert.deepEqual(
    win.gBrowser.tabs.map(t => t.label),
    ["A", "B", "X"]
  );
  assert.equal(TreeTabsService.getTabColor(b), "green");
  assert.equal(TreeTabsService.isSticky(b), true);
});
