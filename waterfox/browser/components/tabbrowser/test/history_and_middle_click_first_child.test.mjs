import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const REPO_ROOT = new URL("../../../../../", import.meta.url);
const readRepo = rel => readFile(new URL(rel, REPO_ROOT), "utf8");

const [
  treeServiceSrc,
  tabbrowserSrc,
  uriLoadingSrc,
  placesUIUtilsSrc,
  browserPlacesSrc,
  controllerSrc,
  sidebarHistorySrc,
  helpersSrc,
  tabListViewSrc,
  historyTreeMenuSrc,
  liveBookmarksSrc,
  feedsSidebarSrc,
  browserCommandsSrc,
  featuresPrefsSrc,
  treeTabsPrefsSrc,
] = await Promise.all([
  readRepo("waterfox/browser/components/tabbrowser/TreeTabsService.sys.mjs"),
  readRepo("browser/components/tabbrowser/content/tabbrowser.js"),
  readRepo("browser/modules/URILoadingHelper.sys.mjs"),
  readRepo("browser/components/places/PlacesUIUtils.sys.mjs"),
  readRepo("browser/base/content/browser-places.js"),
  readRepo("browser/components/places/content/controller.js"),
  readRepo("browser/components/sidebar/sidebar-history.mjs"),
  readRepo("browser/components/firefoxview/helpers.mjs"),
  readRepo("browser/components/syncedtabs/TabListView.sys.mjs"),
  readRepo("browser/components/sessionstore/HistoryTreeMenu.sys.mjs"),
  readRepo("waterfox/browser/components/feeds/LiveBookmarksUI.sys.mjs"),
  readRepo("waterfox/browser/components/feeds/content/sidebar.mjs"),
  readRepo("browser/base/content/browser-commands.js"),
  readRepo("waterfox/browser/app/profile/03-features.js"),
  readRepo("waterfox/browser/app/profile/05-treetabs.js"),
]);

function loadTreePlacementHarness() {
  const start = treeServiceSrc.indexOf(
    "_applyTriggerPlacement(state, tab, anchor, mode, window, attachOptions = {}) {"
  );
  const end = treeServiceSrc.indexOf("onTabOpened(tab, info = {}) {");
  assert.ok(start > 0 && end > start, "Expected TreeTabsService placement slice");
  const slice = treeServiceSrc.slice(start, end);
  const ctx = vm.createContext({
    PREF_AUTO_ATTACH_DUPLICATED: "dup",
    PREF_AUTO_ATTACH_CONTEXT_NEW_TAB: "ctx",
    PREF_AUTO_ATTACH_OPENED_FROM_EXTERNAL: "ext",
    PREF_AUTO_ATTACH_OPENED_WITH_OWNER: "own",
    PREF_AUTO_ATTACH_NEW_TAB_COMMAND: "new",
    PREF_AUTO_ATTACH_SAME_SITE_ORPHAN: "same",
    PREF_AUTO_ATTACH_OTHER: "other",
    getIntPref: (_p, fallback) => fallback,
  });
  return vm.runInContext(
    `({
      isActive: () => true,
      _getWindowForTab: () => ({}),
      _getSameSiteBase: () => null,
      getParent: () => null,
      _getStateForTab: () => ({ state: null }),
      getSubtreeEndAnchor: tab => tab._subtreeEnd || tab,
      childrenByParent: new Map(),
      detached: [],
      attachTab(tab, parent, options = {}) {
        let list = this.childrenByParent.get(parent);
        if (!list) {
          list = [];
          this.childrenByParent.set(parent, list);
        }
        const existing = list.indexOf(tab);
        if (existing !== -1) list.splice(existing, 1);
        const idx = typeof options.index === "number" ? options.index : list.length;
        list.splice(idx, 0, tab);
      },
      detachTab(tab) {
        this.detached.push(tab);
      },
      ${slice}
    })`,
    ctx
  );
}

function loadPlacesOpenHarness({
  loadBookmarksInTabs = false,
  loadBookmarksInBackground = false,
  loadHistoryInTabs = true,
  loadHistoryInBackground = false,
  middleClickOpenAsFirstChild = true,
  selectedTab = { id: "selected", isEmpty: false },
} = {}) {
  const openStart = placesUIUtilsSrc.indexOf(
    "openNodeWithEvent: function PUIU_openNodeWithEvent(aNode, aEvent) {"
  );
  const openEnd = placesUIUtilsSrc.indexOf("isURILike(aNode) {");
  assert.ok(openStart > 0 && openEnd > openStart, "Expected PlacesUIUtils open slice");

  const ctxStart = placesUIUtilsSrc.indexOf("placesContextShowing(event) {");
  const ctxEnd = placesUIUtilsSrc.indexOf("placesContextHiding(event) {");
  assert.ok(ctxStart > 0 && ctxEnd > ctxStart, "Expected placesContextShowing slice");

  const opened = [];
  const browserWindow = {
    gBrowser: { selectedTab },
    openTrustedLinkIn(uri, where, params) {
      opened.push({ uri, where, params });
    },
  };
  const ctx = vm.createContext({
    lazy: {
      BrowserUtils: {
        getRootEvent: ev => ev?.sourceEvent || ev,
        whereToOpenLink(ev) {
          const root = ev?.sourceEvent || ev;
          if (root?.shiftKey && root?.button === 1) return "tabshifted";
          if (root?.button === 1) return "tab";
          if (root?.shiftKey) return "window";
          return "current";
        },
      },
      PlacesUtils: {
        nodeIsBookmark: node => Boolean(node?.isBookmark),
      },
      PrivateBrowsingUtils: {
        isWindowPrivate: () => false,
      },
      WebNavigationManager: {
        setRecentTabTransitionData: () => {},
      },
    },
    getBrowserWindow: () => browserWindow,
  });
  const PlacesUIUtils = vm.runInContext(
    `const PlacesUIUtils = {
      loadBookmarksInTabs: ${JSON.stringify(loadBookmarksInTabs)},
      loadBookmarksInBackground: ${JSON.stringify(loadBookmarksInBackground)},
      loadHistoryInTabs: ${JSON.stringify(loadHistoryInTabs)},
      loadHistoryInBackground: ${JSON.stringify(loadHistoryInBackground)},
      middleClickOpenAsFirstChild: ${JSON.stringify(middleClickOpenAsFirstChild)},
      openInTabClosesMenu: true,
      lastContextMenuTriggerNode: null,
      checkURLSecurity: () => true,
      isURILike: node => Boolean(node?.uri),
      markPageAsFollowedBookmark: () => {},
      markPageAsTyped: () => {},
      getViewForNode: trigger => trigger?._mockView || null,
      managedPlacesContextShowing: () => {},
      ${placesUIUtilsSrc.slice(openStart, openEnd)}
      ${placesUIUtilsSrc.slice(ctxStart, ctxEnd)}
    };
    PlacesUIUtils;`,
    ctx
  );
  return { PlacesUIUtils, browserWindow, opened };
}

test("TreeTabsService first-child placement inserts at index 0 and pushes existing children down", () => {
  const svc = loadTreePlacementHarness();
  const child1 = { id: "c1", _tPos: 3 };
  const child2 = { id: "c2", _tPos: 4 };
  const parent = { id: "parent", _tPos: 2, pinned: false, _subtreeEnd: child2 };
  const pinned = { id: "pinned", _tPos: 0, pinned: true };
  svc.childrenByParent.set(parent, [child1, child2]);

  // First middle-click -> mode 1, strip anchor is parent (immediately after parent, before child1)
  const info1 = { treePlacement: "first-child", anchor: parent, currentTab: parent };
  const resolved1 = svc._resolveTriggerPolicy(info1, {});
  assert.equal(resolved1.mode, 1);
  assert.equal(resolved1.anchor, parent);
  assert.equal(svc.getTriggerStripAnchor(null, parent, info1), parent);

  const new1 = { id: "new1" };
  svc._applyTriggerPlacement({}, new1, resolved1.anchor, resolved1.mode, {});
  assert.deepEqual(
    svc.childrenByParent.get(parent).map(t => t.id),
    ["new1", "c1", "c2"]
  );

  // Second middle-click -> ALWAYS the first child, pushing new1, c1, c2 down
  const new2 = { id: "new2" };
  svc._applyTriggerPlacement({}, new2, resolved1.anchor, resolved1.mode, {});
  assert.deepEqual(
    svc.childrenByParent.get(parent).map(t => t.id),
    ["new2", "new1", "c1", "c2"]
  );

  // Pinned parent safely falls back to root-end (mode 0, anchor null)
  const resolvedPinned = svc._resolveTriggerPolicy(
    { treePlacement: "first-child", anchor: pinned, currentTab: pinned },
    {}
  );
  assert.equal(resolvedPinned.mode, 0);
  assert.equal(resolvedPinned.anchor, null);
  assert.equal(
    svc.getTriggerStripAnchor(null, pinned, { treePlacement: "first-child", anchor: pinned }),
    null
  );
});

test("PlacesUIUtils opens history entries in a new tab by default, and middle-clicks as first child", () => {
  const activeTab = { id: "active-tab", isEmpty: false };
  const { PlacesUIUtils, browserWindow, opened } = loadPlacesOpenHarness({
    selectedTab: activeTab,
  });

  const historyNode = { uri: "https://example.test/history-item", isBookmark: false };
  const bookmarkNode = { uri: "https://example.test/bookmark-item", isBookmark: true };
  const jsNode = { uri: "javascript:void(0)", isBookmark: false };

  // 1. Left-click history item on non-empty tab -> opens in new foreground tab (not clobbering focused tab)
  PlacesUIUtils.openNodeWithEvent(historyNode, {
    button: 0,
    target: { documentGlobal: browserWindow },
  });
  assert.equal(opened.length, 1);
  assert.equal(opened[0].where, "tab");
  assert.equal(opened[0].params.inBackground, false);
  assert.equal(opened[0].params.treePlacement, undefined);

  // 2. Left-click bookmark when loadBookmarksInTabs=false stays "current"
  PlacesUIUtils.openNodeWithEvent(bookmarkNode, {
    button: 0,
    target: { documentGlobal: browserWindow },
  });
  assert.equal(opened[1].where, "current");
  assert.equal(opened[1].params.treePlacement, undefined);

  // 3. Left-click javascript: URL stays "current"
  PlacesUIUtils.openNodeWithEvent(jsNode, {
    button: 0,
    target: { documentGlobal: browserWindow },
  });
  assert.equal(opened[2].where, "current");

  // 4. Middle-click bookmark (e.g. bookmarks bar) -> opens as first child of activeTab
  PlacesUIUtils.openNodeWithEvent(bookmarkNode, {
    button: 1,
    target: { documentGlobal: browserWindow },
  });
  assert.equal(opened[3].where, "tab");
  assert.equal(opened[3].params.treePlacement, "first-child");
  assert.equal(opened[3].params.treeAnchorTab, activeTab);

  // 5. Middle-click history entry via wrapped menu command event -> opens as first child of activeTab
  PlacesUIUtils.openNodeWithEvent(historyNode, {
    sourceEvent: { button: 1, shiftKey: true },
    target: { documentGlobal: browserWindow },
  });
  assert.equal(opened[4].where, "tabshifted");
  assert.equal(opened[4].params.treePlacement, "first-child");
  assert.equal(opened[4].params.treeAnchorTab, activeTab);
});

test("PlacesUIUtils reuses empty blank tab only on left-click, never on explicit middle-click", () => {
  const emptyTab = { id: "blank-tab", isEmpty: true };
  const { PlacesUIUtils, browserWindow, opened } = loadPlacesOpenHarness({
    selectedTab: emptyTab,
  });
  const historyNode = { uri: "https://example.test/from-history", isBookmark: false };

  // Left-click on untouched blank tab reuses it
  PlacesUIUtils.openNodeWithEvent(historyNode, {
    button: 0,
    target: { documentGlobal: browserWindow },
  });
  assert.equal(opened[0].where, "current");

  // Explicit middle-click still opens a new first-child tab
  PlacesUIUtils.openNodeWithEvent(historyNode, {
    button: 1,
    target: { documentGlobal: browserWindow },
  });
  assert.equal(opened[1].where, "tab");
  assert.equal(opened[1].params.treePlacement, "first-child");
  assert.equal(opened[1].params.treeAnchorTab, emptyTab);
});

test("PlacesUIUtils.placesContextShowing bolds Open in New Tab for history items when loadHistoryInTabs=true", () => {
  const { PlacesUIUtils } = loadPlacesOpenHarness({
    loadBookmarksInTabs: false,
    loadHistoryInTabs: true,
  });

  function makeMenuItem() {
    const attrs = new Map();
    return {
      setAttribute: (k, v) => attrs.set(k, v),
      removeAttribute: k => attrs.delete(k),
      getAttribute: k => attrs.get(k) ?? null,
    };
  }
  const openItem = makeMenuItem();
  const openTabItem = makeMenuItem();
  const ownerDocument = {
    getElementById(id) {
      if (id === "placesContext_open") return openItem;
      if (id === "placesContext_open:newtab") return openTabItem;
      return null;
    },
  };
  const makePopup = node => ({
    id: "placesContext",
    ownerDocument,
    triggerNode: {
      _placesNode: node,
      closest: () => null,
      _mockView: {
        selectedNode: node,
        buildContextMenu: () => true,
      },
    },
  });

  // History node -> Open in New Tab is bold default
  PlacesUIUtils.placesContextShowing({
    target: makePopup({ uri: "https://example.test/h", isBookmark: false }),
    preventDefault: () => {},
  });
  assert.equal(openTabItem.getAttribute("default"), "true");
  assert.equal(openItem.getAttribute("default"), null);

  // Bookmark node (with loadBookmarksInTabs=false) -> Open is bold default
  PlacesUIUtils.placesContextShowing({
    target: makePopup({ uri: "https://example.test/b", isBookmark: true }),
    preventDefault: () => {},
  });
  assert.equal(openItem.getAttribute("default"), "true");
  assert.equal(openTabItem.getAttribute("default"), null);
});

test("URILoadingHelper.openUILink defaults middle-click chrome opens to first-child and forwards treePlacement to addTab", () => {
  assert.match(uriLoadingSrc, /treePlacement:\s*params\.treePlacement/);
  assert.match(uriLoadingSrc, /treeAnchorTab:\s*params\.treeAnchorTab\s*\|\|\s*null/);

  const start = uriLoadingSrc.indexOf("openUILink(");
  const end = uriLoadingSrc.indexOf("/* openTrustedLinkIn will attempt");
  assert.ok(start > 0 && end > start, "Expected openUILink slice");

  const calls = [];
  let prefValue = true;
  const ctx = vm.createContext({
    calls,
    BrowserUtils: {
      getRootEvent: ev => ev,
      whereToOpenLink: ev => (ev?.button === 1 ? "tab" : "current"),
    },
    Services: {
      prefs: {
        getBoolPref: (name, fallback) =>
          name === "browser.tabs.verticalTabs.tree.middleClickOpenAsFirstChild"
            ? prefValue
            : fallback,
      },
    },
  });
  const helper = vm.runInContext(
    `({
      openLinkIn(win, url, where, params) {
        calls.push({ win, url, where, params });
      },
      ${uriLoadingSrc.slice(start, end)}
    })`,
    ctx
  );
  const focused = { id: "focused-tab" };
  const win = { gBrowser: { selectedTab: focused } };
  const principal = { isSystemPrincipal: true };

  helper.openUILink(win, "https://example.test/link", { button: 1 }, { triggeringPrincipal: principal });
  assert.equal(calls[0].where, "tab");
  assert.equal(calls[0].params.treePlacement, "first-child");
  assert.equal(calls[0].params.treeAnchorTab, focused);

  helper.openUILink(win, "https://example.test/link", { button: 0 }, { triggeringPrincipal: principal });
  assert.equal(calls[1].where, "current");
  assert.equal(calls[1].params.treePlacement, undefined);

  prefValue = false;
  helper.openUILink(win, "https://example.test/link", { button: 1 }, { triggeringPrincipal: principal });
  assert.equal(calls[2].where, "tab");
  assert.equal(calls[2].params.treePlacement, undefined);
});

test("HistoryMenu._onCommand, FirefoxView/Sidebar navigateToLink, and all other chrome middle-click surfaces wire loadHistoryInTabs + first-child", () => {
  // Default profile prefs
  assert.match(featuresPrefsSrc, /pref\("browser\.tabs\.loadHistoryInTabs",\s*true\);/);
  assert.match(featuresPrefsSrc, /pref\("browser\.tabs\.loadHistoryInBackground",\s*false\);/);
  assert.match(
    treeTabsPrefsSrc,
    /pref\("browser\.tabs\.verticalTabs\.tree\.middleClickOpenAsFirstChild",\s*true\);/
  );

  // HistoryMenu._onCommand in browser-places.js
  assert.match(browserPlacesSrc, /PlacesUIUtils\.loadHistoryInTabs/);
  assert.match(browserPlacesSrc, /PlacesUIUtils\.middleClickOpenAsFirstChild/);
  assert.match(browserPlacesSrc, /treePlacement:\s*"first-child"/);

  // Revamped Sidebar History panel
  assert.match(
    sidebarHistorySrc,
    /navigateToLink\(e,\s*e\.originalTarget\.url,\s*\{\s*forceNewTab:\s*lazy\.PlacesUIUtils\.loadHistoryInTabs,?\s*\}\)/
  );

  // FirefoxView / Revamped Sidebars (Bookmarks, History, Synced Tabs) shared navigateToLink
  assert.match(helpersSrc, /const isMiddleClick = originalEvent\?\.button === 1;/);
  assert.match(helpersSrc, /middleClickOpenAsFirstChild/);
  assert.match(helpersSrc, /treePlacement:\s*"first-child"/);

  // Places controller context menu keeps Open visible for history items
  assert.match(controllerSrc, /PlacesUIUtils\.loadHistoryInTabs/);

  // Classic Synced Tabs sidebar
  assert.match(tabListViewSrc, /middleClickOpenAsFirstChild/);
  assert.match(tabListViewSrc, /treePlacement:\s*"first-child"/);

  // Waterfox HistoryTreeMenu, Feeds sidebar, LiveBookmarksUI, Back/Forward/Reload commands
  assert.match(historyTreeMenuSrc, /treePlacement:\s*"first-child"/);
  assert.match(liveBookmarksSrc, /treePlacement:\s*"first-child"/);
  assert.match(feedsSidebarSrc, /treePlacement:\s*"first-child"/);
  assert.match(browserCommandsSrc, /_duplicateForEvent/);
  assert.match(browserCommandsSrc, /treePlacement:\s*"first-child"/);
  assert.match(tabbrowserSrc, /aOptions\?\.delta \?\? 0/);
});
