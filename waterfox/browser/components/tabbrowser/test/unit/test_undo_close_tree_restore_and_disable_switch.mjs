import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../../../..");
const TREE_TABS_STORE_PATH = path.join(
  REPO_ROOT,
  "waterfox/browser/components/tabbrowser/TreeTabsStore.sys.mjs"
);
const TREE_TABS_SERVICE_PATH = path.join(
  REPO_ROOT,
  "waterfox/browser/components/tabbrowser/TreeTabsService.sys.mjs"
);
const BROWSER_ADDONS_PATH = path.join(
  REPO_ROOT,
  "browser/base/content/browser-addons.js"
);
const UTILITY_OVERLAY_PATH = path.join(
  REPO_ROOT,
  "browser/base/content/utilityOverlay.js"
);

async function loadTreeTabsModules() {
  let uuidSeq = 1000;
  const prefs = new Map([
    ["browser.tabs.verticalTabs.tree.enabled", true],
    ["browser.tabs.verticalTabs.tree.autoExpandOnAttach", true],
    ["browser.tabs.verticalTabs.tree.maxDepth", -1],
  ]);

  const tabStore = new WeakMap();
  const winStore = new WeakMap();
  const getMap = (wm, obj) => {
    let m = wm.get(obj);
    if (!m) {
      m = new Map();
      wm.set(obj, m);
    }
    return m;
  };

  const TreeTabsMigration = {
    maybeMigrate() {},
    readTabKey: (tab, key) => getMap(tabStore, tab).get(key) ?? null,
    writeTabKey: (tab, key, val) => getMap(tabStore, tab).set(key, String(val)),
    deleteTabKey: (tab, key) => getMap(tabStore, tab).delete(key),
    readWindowEntry: (win, key) => ({
      value: getMap(winStore, win).get(key) ?? null,
      legacy: false,
    }),
    writeWindowKey: (win, key, val) => getMap(winStore, win).set(key, String(val)),
  };

  const observers = new Map();
  const Services = {
    prefs: {
      getBoolPref: (k, d = false) => (prefs.has(k) ? Boolean(prefs.get(k)) : d),
      getIntPref: (k, d = 0) => (prefs.has(k) ? Number(prefs.get(k)) : d),
      getStringPref: (k, d = "") => (prefs.has(k) ? String(prefs.get(k)) : d),
      addObserver() {},
      removeObserver() {},
    },
    obs: {
      addObserver(obs, topic) {
        if (!observers.has(topic)) observers.set(topic, new Set());
        observers.get(topic).add(obs);
      },
      removeObserver(obs, topic) {
        observers.get(topic)?.delete(obs);
      },
      notifyObservers(subject, topic, data) {
        for (const obs of observers.get(topic) || []) {
          obs.observe(subject, topic, data);
        }
      },
    },
    wm: {
      getEnumerator: () => [],
    },
    uuid: {
      generateUUID: () => ({ toString: () => `{uuid-${++uuidSeq}}` }),
    },
  };

  const SessionStore = {
    isTabRestoring: () => false,
    getClosedTabSummariesForWindow: () => [],
    getClosedTabDataForWindow: () => [],
    getClosedTabSummariesFromClosedWindows: () => [],
    getClosedTabDataFromClosedWindows: () => [],
  };

  const TabIsolation = {
    canShareTree: () => true,
  };

  const TreeTabsGroups = {
    isGroupTab: () => false,
    getReplacedParentCount: () => 0,
    cleanupNeedlessGroupTabs() {},
  };

  let TreeTabsService;
  let TreeTabsStore;

  const sandbox = {
    console,
    Services,
    ChromeUtils: {
      defineESModuleGetters(target, map) {
        for (const [prop, spec] of Object.entries(map)) {
          Object.defineProperty(target, prop, {
            enumerable: true,
            configurable: true,
            get() {
              if (spec.includes("TreeTabsService")) return TreeTabsService;
              if (spec.includes("TreeTabsStore")) return TreeTabsStore;
              if (spec.includes("TreeTabsMigration")) return TreeTabsMigration;
              if (spec.includes("TreeTabsGroups")) return TreeTabsGroups;
              if (spec.includes("TabIsolation")) return TabIsolation;
              if (spec.includes("SessionStore")) return SessionStore;
              return {};
            },
          });
        }
      },
    },
    setTimeout: (fn, _ms) => {
      // keep debounced timers manual unless explicitly invoked
      return { fn };
    },
    clearTimeout() {},
  };
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);

  const timerMod = new vm.SourceTextModule(
    `export const setTimeout = globalThis.setTimeout; export const clearTimeout = globalThis.clearTimeout;`,
    { context: ctx, identifier: "resource://gre/modules/Timer.sys.mjs" }
  );
  await timerMod.link(() => {
    throw new Error("unexpected");
  });
  await timerMod.evaluate();

  const loadMod = async (filePath, id) => {
    const src = fs.readFileSync(filePath, "utf8");
    const mod = new vm.SourceTextModule(src, { context: ctx, identifier: id });
    await mod.link(spec => {
      if (spec === "resource://gre/modules/Timer.sys.mjs") return timerMod;
      throw new Error(`unexpected import: ${spec}`);
    });
    await mod.evaluate();
    return mod.namespace;
  };

  const svcNs = await loadMod(
    TREE_TABS_SERVICE_PATH,
    "resource:///modules/TreeTabsService.sys.mjs"
  );
  const storeNs = await loadMod(
    TREE_TABS_STORE_PATH,
    "resource:///modules/TreeTabsStore.sys.mjs"
  );
  TreeTabsService = svcNs.TreeTabsService;
  TreeTabsStore = storeNs.TreeTabsStore;
  return { TreeTabsService, TreeTabsStore, TreeTabsMigration };
}

function makeWindow(labels) {
  const win = {
    closed: false,
    addEventListener() {},
    removeEventListener() {},
    moveLog: [],
  };
  const tabs = [];
  const reindex = () => {
    tabs.forEach((t, i) => {
      t._tPos = i;
    });
  };
  const makeTab = (label, idx) => ({
    label,
    linkedPanel: `panel-${label}`,
    pinned: false,
    closing: false,
    isConnected: true,
    documentGlobal: win,
    _tPos: idx,
    hasAttribute: () => false,
  });
  labels.forEach((l, i) => tabs.push(makeTab(l, i)));

  win.gBrowser = {
    tabs,
    tabContainer: { verticalMode: true, isQuietTabStrip: false },
    moveTabBefore(tab, target, opts) {
      win.moveLog.push({ op: "before", tab: tab.label, target: target.label, opts });
      const cur = tabs.indexOf(tab);
      if (cur !== -1) tabs.splice(cur, 1);
      const tgt = tabs.indexOf(target);
      tabs.splice(tgt, 0, tab);
      reindex();
    },
    moveTabAfter(tab, target, opts) {
      win.moveLog.push({ op: "after", tab: tab.label, target: target.label, opts });
      const cur = tabs.indexOf(tab);
      if (cur !== -1) tabs.splice(cur, 1);
      const tgt = tabs.indexOf(target);
      tabs.splice(tgt + 1, 0, tab);
      reindex();
    },
    _addTabAt(label, pos) {
      const t = makeTab(label, pos);
      const idx = Math.max(0, Math.min(pos, tabs.length));
      tabs.splice(idx, 0, t);
      reindex();
      return t;
    },
  };
  return { win, tabs };
}

for (const { strip, requested, veto, siblings, stale } of [
  { strip: "PAXB", requested: "AB" },
  { strip: "PABX", requested: "AB", stale: true },
  { strip: "PXAB", requested: "AB", stale: true },
  { strip: "PAXBY", requested: "AXB", veto: "X", stale: true },
  { strip: "PABXCDY", requested: "ABCD", siblings: true, stale: true },
]) {
  test(`Multi-close undo restores ${strip} after closing ${requested} (veto: ${veto || "none"})`, async () => {
    const { TreeTabsService: tree, TreeTabsStore: store } = await loadTreeTabsModules();
    const { win, tabs } = makeWindow([...strip]);
    const browser = win.gBrowser;
    browser.moveTabsBefore = (moving, anchor, opts) => {
      for (const tab of moving) {
        browser.moveTabBefore(tab, anchor, opts);
      }
    };
    browser.moveTabsAfter = (moving, anchor, opts) => {
      for (const tab of moving) {
        browser.moveTabAfter(tab, anchor, opts);
        anchor = tab;
      }
    };
    tree.init(win);
    const parent = tabs[0];
    if (siblings) {
      for (const tab of tabs.slice(1)) {
        tree.attachTab(tab, parent);
      }
    }
    const members = tabs.filter(tab => requested.includes(tab.label));
    const closed = members.filter(tab => tab.label !== veto);
    store.beginClosedTreeSet(win, members);
    for (const tab of closed) {
      tab.closing = true;
      tree.onTabClosed(tab);
      tabs.splice(tabs.indexOf(tab), 1);
    }
    const snapshot = store.finishClosedTreeSet(win);
    assert.equal(snapshot.entries.length, closed.length);

    // SessionStore may have already restored each tab in place, or at a stale position.
    const reopened = (stale ? closed.reverse() : closed).map(tab => {
      const index = stale ? tabs.length : strip.indexOf(tab.label);
      const restored = browser._addTabAt(tab.label, index);
      store._writeTabJSON(restored, "data-persistent-id", store.getTabGuid(tab));
      tree.onTabOpened(restored);
      return restored;
    });
    const first = reopened[0];
    store._trackClosedTreeSetRestore(win, first, store.getTabGuid(first), snapshot.id);
    store._restoreClosedTreeSet(win, store._pendingClosedTreeRestores.get(win));

    assert.equal(tabs.map(tab => tab.label).join(""), strip);
    const model = siblings ? tree.getChildren(parent) : tree.getRootTabs(win);
    assert.equal(Array.from(model, tab => tab.label).join(""), siblings ? strip.slice(1) : strip);
    assert.equal(browser.selectedTab, first);
    for (const move of win.moveLog) {
      assert.equal(move.opts.preserveTreeParents, true);
      assert.equal(move.opts.preserveGroupMembership, true);
    }
  });
}

test("Ctrl+Shift+T child restore repositions tab physically between surviving siblings with preserveTreeParents", async () => {
  const { TreeTabsService, TreeTabsStore } = await loadTreeTabsModules();
  const { win, tabs } = makeWindow(["R1", "C1", "C2", "C3", "R2", "X1", "X2"]);
  TreeTabsService.init(win);
  TreeTabsStore.initWindow(win);
  TreeTabsStore.clearRestoreGuard(win);

  const [R1, C1, C2, C3] = tabs;
  TreeTabsService.attachTab(C1, R1);
  TreeTabsService.attachTab(C2, R1);
  TreeTabsService.attachTab(C3, R1);
  TreeTabsStore.saveTabState(C2, { force: true });

  // Simulate closing C2, then reopening it via SessionStore at a stale index at the end of the strip (index 6)
  const savedAncestors = TreeTabsStore.loadTabState(C2);
  tabs.splice(tabs.indexOf(C2), 1);
  TreeTabsService.onTabClosed(C2);

  const reopened = win.gBrowser._addTabAt("C2-reopened", tabs.length);
  // Copy SessionStore extData onto reopened tab
  TreeTabsStore._writeTabJSON(reopened, "ancestors", savedAncestors.ancestors);
  TreeTabsStore._writeTabJSON(reopened, "insert-before", savedAncestors.insertBefore);
  TreeTabsStore._writeTabJSON(reopened, "insert-after", savedAncestors.insertAfter);
  TreeTabsStore._writeTabJSON(reopened, "data-persistent-id", savedAncestors.legacyUniqueId);

  TreeTabsStore.onTabRestoring(reopened);
  TreeTabsStore.onTabRestored(reopened);

  assert.equal(TreeTabsService.getParent(reopened), R1, "reattaches to original parent R1");
  assert.deepEqual(
    Array.from(TreeTabsService.getChildren(R1), t => t.label),
    ["C1", "C2-reopened", "C3"],
    "restores exact sibling order under R1"
  );
  assert.deepEqual(
    tabs.map(t => t.label),
    ["R1", "C1", "C2-reopened", "C3", "R2", "X1", "X2"],
    "moves reopened tab physically out of stale strip end back between C1 and C3"
  );
  assert.equal(win.moveLog.at(-1).opts?.preserveTreeParents, true);
});

test("Ctrl+Shift+T root restore moves tab out of another tree's subtree when stale SessionStore pos lands inside it", async () => {
  const { TreeTabsService, TreeTabsStore } = await loadTreeTabsModules();
  const { win, tabs } = makeWindow(["T1", "T1-a", "T1-b", "SoloRoot", "T2"]);
  TreeTabsService.init(win);
  TreeTabsStore.initWindow(win);
  TreeTabsStore.clearRestoreGuard(win);

  const [T1, T1a, T1b, SoloRoot] = tabs;
  TreeTabsService.attachTab(T1a, T1);
  TreeTabsService.attachTab(T1b, T1);
  TreeTabsStore.saveTabState(SoloRoot, { force: true });

  const saved = TreeTabsStore.loadTabState(SoloRoot);
  // Remove SoloRoot and also remove T2 so insertBefore is gone while insertAfter=T1 survives
  tabs.splice(tabs.indexOf(SoloRoot), 1);
  TreeTabsService.onTabClosed(SoloRoot);

  // Stale SessionStore pos drops the restored root right between T1-a and T1-b (inside T1's subtree!)
  const reopened = win.gBrowser._addTabAt("SoloRoot-reopened", 2);
  TreeTabsStore._writeTabJSON(reopened, "ancestors", saved.ancestors);
  TreeTabsStore._writeTabJSON(reopened, "insert-before", { id: "gone", uniqueId: "uuid-gone" });
  TreeTabsStore._writeTabJSON(reopened, "insert-after", saved.insertAfter);
  TreeTabsStore._writeTabJSON(reopened, "data-persistent-id", saved.legacyUniqueId);

  TreeTabsStore.onTabRestoring(reopened);
  TreeTabsStore.onTabRestored(reopened);

  assert.equal(TreeTabsService.getParent(reopened), null, "stays a root tab");
  assert.deepEqual(
    tabs.map(t => t.label),
    ["T1", "T1-a", "T1-b", "SoloRoot-reopened", "T2"],
    "moves restored root cleanly after T1's entire subtree instead of leaving it wedged inside T1"
  );
});

test("_findTabByReference does not fall back to raw strip index when explicit uniqueId is missing", async () => {
  const { TreeTabsService, TreeTabsStore } = await loadTreeTabsModules();
  const { win, tabs } = makeWindow(["A", "B", "C"]);
  TreeTabsService.init(win);
  TreeTabsStore.initWindow(win);
  TreeTabsStore.clearRestoreGuard(win);

  const hit = TreeTabsStore._findTabByReference(win, {
    id: 1,
    uniqueId: "uuid-already-closed-parent",
  });
  assert.equal(hit, null, "must not attach to unrelated tab at index 1 when GUID is absent");
  // Legacy numeric-only reference without uniqueId still works
  const legacyHit = TreeTabsStore._findTabByReference(win, { id: 1, uniqueId: null });
  assert.equal(legacyHit, tabs[1]);
});

test("BrowserAddonUI.openAddonsMgr honors browser.tabs.disableSwitchToTab >= 1 by bypassing EM-ping reuse", async () => {
  const src = fs.readFileSync(BROWSER_ADDONS_PATH, "utf8");
  const start = src.indexOf("  openAddonsMgr(");
  const end = src.indexOf("// We must declare `gUnifiedExtensions`", start);
  assert.ok(start !== -1 && end !== -1);
  const snippet = `const obj = {\n${src.slice(start, end)}\n; obj;`;

  let prefVal = 1;
  let pingCount = 0;
  let switchCalls = [];
  let loadedObserver = null;
  const fakeExistingTab = { id: "existing-addons" };
  const fakeEmWindow = {
    browsingContext: { topChromeWindow: null },
    gViewController: { currentViewId: "addons://list/extension" },
    docShell: { chromeEventHandler: {} },
    loadView() {},
    focus() {},
  };
  const fakeWin = {
    gBrowser: {
      selectedTab: null,
      currentURI: { spec: "https://example.com" },
      getTabForBrowser: () => fakeExistingTab,
    },
  };
  fakeEmWindow.browsingContext.topChromeWindow = fakeWin;

  const ctx = vm.createContext({
    window: fakeWin,
    gBrowser: fakeWin.gBrowser,
    isBlankPageURL: () => false,
    openTrustedLinkIn() {},
    switchToTabHavingURI(uri, openNew) {
      switchCalls.push({ uri, openNew });
      queueMicrotask(() => {
        loadedObserver?.({ loadView() {}, focus() {} }, "EM-loaded");
      });
      return false;
    },
    Services: {
      prefs: {
        getIntPref: (_k, d) => prefVal,
      },
      obs: {
        addObserver(fn, topic) {
          if (topic === "EM-pong") this._pong = fn;
          if (topic === "EM-loaded") loadedObserver = fn;
        },
        removeObserver(fn, topic) {
          if (topic === "EM-pong") this._pong = null;
          if (topic === "EM-loaded") loadedObserver = null;
        },
        notifyObservers(_s, topic) {
          if (topic === "EM-ping") {
            pingCount += 1;
            this._pong?.(fakeEmWindow);
          }
        },
      },
    },
  });
  const api = vm.runInContext(snippet, ctx, { filename: BROWSER_ADDONS_PATH });

  // Mode 1: skips EM-ping/EM-pong reuse and opens fresh via switchToTabHavingURI
  await api.openAddonsMgr();
  assert.equal(pingCount, 0, "disableSwitchToTab=1 must bypass EM-ping reuse");
  assert.equal(fakeWin.gBrowser.selectedTab, null, "must not jump to existing about:addons tab");
  assert.equal(switchCalls.length, 1);

  // Mode 0: still reuses existing about:addons tab via EM-ping/EM-pong
  prefVal = 0;
  await api.openAddonsMgr();
  assert.equal(pingCount, 1, "disableSwitchToTab=0 still pings existing addons tab");
  assert.equal(fakeWin.gBrowser.selectedTab, fakeExistingTab);
});

test("Preferences and the Add-ons sidebar only look up the alias in reuse mode", async () => {
  const src = fs.readFileSync(UTILITY_OVERLAY_PATH, "utf8");
  const start = src.indexOf("async function openPreferences(");
  const end = src.indexOf("function openTroubleshootingPage()", start);
  assert.ok(start !== -1 && end !== -1);
  const snippet = `${src.slice(start, end)}\nopenPreferences;`;

  let prefVal = 1;
  const calls = [];
  const win = {
    gBrowser: { selectedBrowser: { contentDocument: { readyState: "complete" }, contentWindow: { gotoPref() {} } } },
    switchToTabHavingURI(uri, openNew) {
      calls.push({ uri, openNew });
      return !openNew; // would hijack if about:settings probe ran!
    },
  };
  const ctx = vm.createContext({
    Services: {
      prefs: { getIntPref: () => prefVal },
      scriptSecurityManager: { getSystemPrincipal: () => ({}) },
      wm: { getMostRecentWindow: () => win },
    },
    BrowserWindowTracker: { getTopWindow: () => win },
    getTopWin: () => win,
    URLSearchParams,
    AppConstants: { BROWSER_CHROME_URL: "" },
    Cc: {},
    Ci: {},
  });
  const openPreferences = vm.runInContext(snippet, ctx, { filename: UTILITY_OVERLAY_PATH });
  const sidebarPath = path.join(REPO_ROOT, "toolkit/mozapps/extensions/content/aboutaddons-utils.mjs");
  const sidebar = fs.readFileSync(sidebarPath, "utf8");
  const sidebarStart = sidebar.indexOf("function openAboutSettingsInTab(");
  const sidebarEnd = sidebar.indexOf("\nexport ", sidebarStart);
  assert.ok(sidebarStart !== -1 && sidebarEnd > sidebarStart);
  ctx.window = { windowRoot: { window: win } };
  const openSidebar = vm.runInContext(
    sidebar.slice(sidebarStart, sidebarEnd) + "\nopenAboutSettingsInTab;",
    ctx, { filename: sidebarPath }
  );

  await openPreferences();
  assert.deepEqual(
    calls,
    [{ uri: "about:preferences", openNew: true }],
    "disableSwitchToTab=1 skips the about:settings aOpenNew=false reuse probe"
  );

  calls.length = 0;
  prefVal = 0;
  await openPreferences();
  assert.equal(calls[0].uri, "about:settings");
  assert.equal(calls[0].openNew, false);

  for (const mode of [0, 1, 2, -1, 3]) {
    prefVal = mode;
    for (const open of [openPreferences, openSidebar]) {
      calls.length = 0;
      await open();
      assert.deepEqual(calls, mode === 0
        ? [{ uri: "about:settings", openNew: false }]
        : [{ uri: "about:preferences", openNew: true }], `${open.name} mode ${mode}`);
    }
  }
});

test("WF-0011: tryManualRestore clears cached state.structure so later Ctrl+Shift+T never reverts tab to startup root/parent", async () => {
  const { TreeTabsService, TreeTabsStore, TreeTabsMigration } = await loadTreeTabsModules();
  const { win, tabs } = makeWindow(["StartupRoot", "Parent", "ExistingChild", "Tail"]);
  TreeTabsService.init(win);
  TreeTabsStore.initWindow(win);
  TreeTabsStore.clearRestoreGuard(win);

  const [startupRoot, parent, existingChild] = tabs;
  TreeTabsService.attachTab(existingChild, parent);
  for (const t of tabs) {
    TreeTabsStore.saveTabState(t, { force: true });
  }
  TreeTabsStore.saveWindowStructure(win);

  // Simulate controller-driven manual restore at startup (where startupRoot had parent: null)
  TreeTabsStore._manualRestoreCompleted.delete(win);
  assert.equal(TreeTabsStore.tryManualRestore(win), true);
  assert.equal(TreeTabsStore._getWindowState(win)?.structure, null, "state.structure cleared after tryManualRestore");

  // Later in session, user moves StartupRoot under Parent (as first child before ExistingChild) and closes it
  TreeTabsService.attachTab(startupRoot, parent, { insertBefore: existingChild });
  win.gBrowser.moveTabAfter(startupRoot, parent, { preserveTreeParents: true });
  TreeTabsStore.saveTabState(startupRoot, { force: true, closing: true });
  const closedExtData = {
    "treeTabs:ancestors": TreeTabsMigration.readTabKey(startupRoot, "ancestors"),
    "treeTabs:insert-before": TreeTabsMigration.readTabKey(startupRoot, "insert-before"),
    "treeTabs:insert-after": TreeTabsMigration.readTabKey(startupRoot, "insert-after"),
    "treeTabs:sibling-index": TreeTabsMigration.readTabKey(startupRoot, "sibling-index"),
    "treeTabs:data-persistent-id": TreeTabsMigration.readTabKey(startupRoot, "data-persistent-id"),
  };
  tabs.splice(tabs.indexOf(startupRoot), 1);
  tabs.forEach((t, i) => { t._tPos = i; });
  TreeTabsService.onTabClosed(startupRoot);

  // Collapse parent after closing child, then Ctrl+Shift+T revives synchronously before async SSTabRestored
  TreeTabsService.collapseSubtree(parent);
  const preInsertIdx = TreeTabsStore.resolveUndoCloseInsertIndex(
    win,
    { pinned: false, extData: closedExtData },
    tabs.length
  );
  assert.equal(preInsertIdx, tabs.indexOf(existingChild), "pre-insert index lands directly before ExistingChild");

  const revived = win.gBrowser._addTabAt("StartupRoot-revived", preInsertIdx);
  for (const [k, v] of Object.entries(closedExtData)) {
    if (v != null) TreeTabsMigration.writeTabKey(revived, k.replace(/^treeTabs:/, ""), v);
  }
  TreeTabsStore.onUndoCloseTabRestored(revived);

  assert.equal(TreeTabsService.getParent(revived), parent, "revives under live Parent instead of detaching to startup root");
  assert.deepEqual(
    Array.from(TreeTabsService.getChildren(parent), t => t.label),
    ["StartupRoot-revived", "ExistingChild"],
    "restores exact first-child sibling slot"
  );
  assert.equal(TreeTabsService.isCollapsed(parent), false, "auto-expands collapsed parent so revived tab is visible");

  // Later async IPC SSTabRestoring + SSTabRestored must be a clean no-op
  TreeTabsStore.onTabRestoring(revived);
  TreeTabsStore.onTabRestored(revived);
  assert.equal(TreeTabsService.getParent(revived), parent);
});

test("WF-0002 & ordinal siblingIndex: closing tab with live tree links saves even under _pendingWindowRestores and restores ordinal slot when neighbors closed", async () => {
  const { TreeTabsService, TreeTabsStore, TreeTabsMigration } = await loadTreeTabsModules();
  const { win, tabs } = makeWindow(["P", "OldFirst", "OldSecond", "Unrelated"]);
  TreeTabsService.init(win);
  TreeTabsStore.initWindow(win);

  const [P, oldFirst, oldSecond] = tabs;
  TreeTabsService.attachTab(oldFirst, P);
  TreeTabsService.attachTab(oldSecond, P);

  // Even if window was stuck in _pendingWindowRestores, closing save snapshots live tree links
  TreeTabsStore._pendingWindowRestores.add(win);
  TreeTabsStore.saveTabState(oldFirst, { force: true, closing: true });
  const savedFirst = TreeTabsStore.loadTabState(oldFirst);
  assert.equal(savedFirst.ancestors.length, 1, "closing save bypasses _pendingWindowRestores for live tree member");
  assert.equal(savedFirst.siblingIndex, 0, "persists ordinal siblingIndex=0");

  // Close BOTH OldFirst and OldSecond, then attach a brand-new child NewLater under P
  for (const gone of [oldFirst, oldSecond]) {
    tabs.splice(tabs.indexOf(gone), 1);
    TreeTabsService.onTabClosed(gone);
  }
  tabs.forEach((t, i) => { t._tPos = i; });
  const newLater = win.gBrowser._addTabAt("NewLater", 1);
  TreeTabsService.attachTab(newLater, P);
  TreeTabsStore._pendingWindowRestores.delete(win);
  TreeTabsStore.clearRestoreGuard(win);

  // Revive OldFirst when OldSecond (its saved insertBefore) is no longer open: siblingIndex=0 places it at head of P
  const closedExtData = {
    "treeTabs:ancestors": JSON.stringify(savedFirst.ancestors),
    "treeTabs:insert-before": JSON.stringify(savedFirst.insertBefore),
    "treeTabs:insert-after": JSON.stringify(savedFirst.insertAfter),
    "treeTabs:sibling-index": JSON.stringify(savedFirst.siblingIndex),
    "treeTabs:data-persistent-id": JSON.stringify(savedFirst.legacyUniqueId),
  };
  const idx = TreeTabsStore.resolveUndoCloseInsertIndex(win, { pinned: false, extData: closedExtData }, tabs.length);
  assert.equal(idx, P._tPos + 1, "siblingIndex=0 places directly below P ahead of NewLater");

  const revivedFirst = win.gBrowser._addTabAt("OldFirst-revived", tabs.length);
  for (const [k, v] of Object.entries(closedExtData)) {
    TreeTabsMigration.writeTabKey(revivedFirst, k.replace(/^treeTabs:/, ""), v);
  }
  TreeTabsStore.onUndoCloseTabRestored(revivedFirst);

  assert.equal(TreeTabsService.getParent(revivedFirst), P);
  assert.deepEqual(Array.from(TreeTabsService.getChildren(P), t => t.label), ["OldFirst-revived", "NewLater"]);
  assert.deepEqual(tabs.map(t => t.label), ["P", "OldFirst-revived", "NewLater", "Unrelated"]);
});

test("tabbrowser.js #moveTabNextTo and SessionStore.undoCloseTab contracts avoid tabContainer.insertBefore NotFoundError and select after tree restore", () => {
  const tabbrowserSrc = fs.readFileSync(
    path.join(REPO_ROOT, "browser/components/tabbrowser/content/tabbrowser.js"),
    "utf8"
  );
  assert.ok(
    tabbrowserSrc.includes("targetElement.before(element)"),
    "#moveTabNextTo uses ChildNode.before(element) so moving before a tab inside <tab-group> never throws NotFoundError"
  );
  assert.ok(
    tabbrowserSrc.includes("neighbor.before(element)"),
    "moveTabTo uses ChildNode.before(element) when moving backwards next to a grouped neighbor"
  );
  const ssSrc = fs.readFileSync(
    path.join(REPO_ROOT, "browser/components/sessionstore/SessionStore.sys.mjs"),
    "utf8"
  );
  const undoIdx = ssSrc.indexOf("undoCloseTab: function ssi_undoCloseTab");
  const undoSlice = ssSrc.slice(undoIdx, undoIdx + 6000);
  const restorePos = undoSlice.indexOf("this.restoreTab(tab, state");
  const treeRestorePos = undoSlice.indexOf("onUndoCloseTabRestored");
  const selectPos = undoSlice.indexOf("tabbrowser.selectedTab = tab;");
  assert.ok(
    restorePos > 0 && treeRestorePos > restorePos && selectPos > treeRestorePos,
    "SessionStore.undoCloseTab restores state and tree parentage synchronously BEFORE selecting the reopened tab"
  );
});
