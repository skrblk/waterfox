import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";

const REPO_ROOT = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  "../../../../../../"
);

function extractMethod(source, start) {
  const marker = "\n    " + start;
  const i = source.indexOf(marker);
  const j = source.indexOf("\n    }", i + 1);
  if (i < 0 || j < 0 || source.lastIndexOf(marker) !== i) {
    throw new Error(`Could not locate method ${start}`);
  }
  return source.slice(i + 1, j + 6);
}

function buildHarness({ autoAttachOpenedWithOwner = -1, admits = () => true } = {}) {
  const svcSource = readFileSync(
    path.join(REPO_ROOT, "waterfox/browser/components/tabbrowser/TreeTabsService.sys.mjs"),
    "utf8"
  ).replace(/^export const TreeTabsService/m, "const TreeTabsService");
  const uiSource = readFileSync(
    path.join(REPO_ROOT, "waterfox/browser/components/tabbrowser/TreeTabsUI.sys.mjs"),
    "utf8"
  );
  const tbSource = readFileSync(
    path.join(REPO_ROOT, "browser/components/tabbrowser/content/tabbrowser.js"),
    "utf8"
  );
  const tabSource = readFileSync(
    path.join(REPO_ROOT, "browser/components/tabbrowser/content/tab.js"),
    "utf8"
  );
  const tabsSource = readFileSync(
    path.join(REPO_ROOT, "browser/components/tabbrowser/content/tabs.js"),
    "utf8"
  );

  const scriptSrc = [
    svcSource,
    "const tree = TreeTabsService; lazy.TreeTabsService = tree;",
    "const isTab = t => t instanceof Tab;",
    "const isTabGroup = t => !!t?.wrapper;",
    "const isSplitViewWrapper = t => !!t?.isSplitView;",
    "const FirefoxViewHandler = { tab: null };",
    "const TabBarVisibility = { update() {} };",
    "const isBlankPageURL = () => false;",
    "const UI = {",
    "  _tabContainer: null,",
    "  _deferTreeRender: () => false,",
    "  _isStickyActiveTabEnabled: () => false,",
    "  _getLogicalTreeTab: t => t,",
    "  _scheduleStickyTabs() {},",
    extractMethod(uiSource, "_updateHiddenTabs()"),
    "};",
    "class Browser {",
    "  #lastRelatedTabMap = new Map();",
    "  pinnedTabCount = 0;",
    "  TreeTabsService = tree;",
    "  TabMetrics = { METRIC_SOURCE: { UNKNOWN: 'unknown' } };",
    "  TabGroupPolicy = { admits: (g, u) => globalThis.__admits(g, u) };",
    "  isTab(t) { return isTab(t); }",
    "  isTabGroup(t) { return isTabGroup(t); }",
    "  isTabGroupLabel(t) { return !!t?.isGroupLabel; }",
    "  isSplitViewWrapper(t) { return isSplitViewWrapper(t); }",
    "  _updateTabsAfterInsert() { this.tabs.forEach((t, i) => { t._tPos = i; }); }",
    "  #handleTabMove(el, fn) { fn(); this._updateTabsAfterInsert(); }",
    "  #elementIndexToTabIndex(i) { return i; }",
    "  insert(t, info) { this.#insertTabAtIndex(t, info); }",
    "  moveTabsAfter(elements, anchor) {",
    "    let target = anchor;",
    "    for (const el of elements) {",
    "      const items = isSplitViewWrapper(el) ? el.tabs : [el];",
    "      for (const tab of items) {",
    "        const idx = this.tabs.indexOf(tab);",
    "        if (idx >= 0) this.tabs.splice(idx, 1);",
    "      }",
    "      const anchorEnd = isSplitViewWrapper(target) ? target.tabs.at(-1) : target;",
    "      const afterIdx = this.tabs.indexOf(anchorEnd) + 1;",
    "      this.tabs.splice(afterIdx, 0, ...items);",
    "      target = items.at(-1);",
    "    }",
    "    this._updateTabsAfterInsert();",
    "  }",
    extractMethod(tbSource, "#insertTabAtIndex("),
    extractMethod(tbSource, "moveTabTo("),
    "}",
    "class Strip {",
    "  #dragAndDropElements = null;",
    "  #mustUpdateTabMinHeight = false;",
    "  verticalMode = true;",
    "  pinnedTabsContainer = { children: [] };",
    "  _invalidateCachedTabs() { this.#dragAndDropElements = null; }",
    "  _invalidateCachedVisibleTabs() { this._invalidateCachedTabs(); }",
    "  #updateTabMinHeight() {}",
    extractMethod(tabsSource, "get dragAndDropElements()"),
    extractMethod(tabsSource, "insertBefore(tab, node)"),
    "}",
    "class Element { get hidden() { return !!this.nativeHidden; } }",
    "class Tab extends Element {",
    "  #elementIndex;",
    "  pinned = false; isConnected = true; closing = false; group = null; dataset = {}; splitview = null;",
    "  _attrs = new Map();",
    "  constructor(name) {",
    "    super();",
    "    this.name = name;",
    "    this.documentGlobal = window;",
    "    this.container = window.gBrowser.tabContainer;",
    "  }",
    "  hasAttribute(name) {",
    "    if (name === 'data-tree-hidden') return this.dataset.treeHidden === 'true';",
    "    return this._attrs.has(name);",
    "  }",
    "  getAttribute(name) { return this._attrs.get(name) ?? null; }",
    "  setAttribute(name, v) { this._attrs.set(name, String(v)); }",
    "  removeAttribute(name) {",
    "    if (name === 'data-tree-hidden') delete this.dataset.treeHidden;",
    "    this._attrs.delete(name);",
    "  }",
    "  closest(name) { return name === 'tab-group' && !this.group?.noncontiguous ? this.group : null; }",
    "  initialize() {}",
    "  before(tab) {",
    "    if (this.group && !this.group.noncontiguous && !tab.wrapper) {",
    "      tab.group = this.group;",
    "      this.group.tabs.splice(this.group.tabs.indexOf(this), 0, tab);",
    "    }",
    "    const tabs = window.gBrowser.tabs;",
    "    const existing = tabs.indexOf(tab);",
    "    if (existing >= 0) tabs.splice(existing, 1);",
    "    tabs.splice(tabs.indexOf(this), 0, tab);",
    "  }",
    "  after(tab) {",
    "    if (this.group && !this.group.noncontiguous && !tab.wrapper) {",
    "      tab.group = this.group;",
    "      this.group.tabs.splice(this.group.tabs.indexOf(this) + 1, 0, tab);",
    "    }",
    "    const tabs = window.gBrowser.tabs;",
    "    const existing = tabs.indexOf(tab);",
    "    if (existing >= 0) tabs.splice(existing, 1);",
    "    tabs.splice(tabs.indexOf(this) + 1, 0, tab);",
    "  }",
    extractMethod(tabSource, "get visible()"),
    ["get hidden()", "get isOpen()", "get elementIndex()", "set elementIndex("]
      .map(s => extractMethod(tabSource, s))
      .join("\n"),
    "}",
    "function makeGroup(id, members, { noncontiguous = false, collapsed = false } = {}) {",
    "  const g = {",
    "    id, wrapper: true, visible: true, collapsed, noncontiguous,",
    "    labelElement: { isGroupLabel: true, closest(n) { return n === 'tab-group' && !g.noncontiguous ? g : null; } },",
    "    tabs: [...members],",
    "    get subtreeTabs() { return [...this.tabs]; },",
    "    get subtreeGroups() { return [this]; },",
    "    get tabsAndSplitViews() { return [...this.tabs]; },",
    "    isTabVisibleInGroup(t) { return !this.collapsed; },",
    "    get nextElementSibling() {",
    "      const last = this.tabs.at(-1);",
    "      return last ? window.gBrowser.tabs[last._tPos + 1] || null : null;",
    "    },",
    "    _addLogicalTabs(ts) {",
    "      for (const t of ts) { if (!this.tabs.includes(t)) this.tabs.push(t); t.group = this; }",
    "    },",
    "    appendChild(t) {",
    "      const tabs = window.gBrowser.tabs;",
    "      const existing = tabs.indexOf(t);",
    "      if (existing >= 0) tabs.splice(existing, 1);",
    "      const last = this.tabs.at(-1);",
    "      tabs.splice(last ? tabs.indexOf(last) + 1 : tabs.length, 0, t);",
    "      if (!this.tabs.includes(t)) this.tabs.push(t);",
    "      t.group = this;",
    "    },",
    "    before(t) {",
    "      const tabs = window.gBrowser.tabs;",
    "      const existing = tabs.indexOf(t);",
    "      if (existing >= 0) tabs.splice(existing, 1);",
    "      tabs.splice(tabs.indexOf(this.tabs[0]), 0, t);",
    "    },",
    "    after(t) {",
    "      const tabs = window.gBrowser.tabs;",
    "      const existing = tabs.indexOf(t);",
    "      if (existing >= 0) tabs.splice(existing, 1);",
    "      tabs.splice(tabs.indexOf(this.tabs.at(-1)) + 1, 0, t);",
    "    },",
    "  };",
    "  g.labelElement.group = g;",
    "  for (const t of g.tabs) t.group = g;",
    "  return g;",
    "}",
    "({ tree, UI, Browser, Strip, Tab, makeGroup })",
  ].join("\n");

  const windowObj = {};
  const ctx = vm.createContext({
    window: windowObj,
    lazy: {},
    __admits: admits,
    SessionStore: { setCustomTabValue() {}, getCustomTabValue: () => "" },
    Services: {
      prefs: {
        getBoolPref(key, fb) {
          if (key.endsWith(".tree.enabled")) return true;
          return fb;
        },
        getIntPref(key, fb) {
          if (key === "browser.tabs.verticalTabs.tree.autoAttach.openedWithOwner") {
            return autoAttachOpenedWithOwner;
          }
          return fb;
        },
      },
      obs: { notifyObservers() {} },
    },
    ChromeUtils: {
      defineESModuleGetters(o) {
        o.TabIsolation = { canShareTree: () => true };
        o.TreeTabsStore = {};
        o.TreeTabsGroups = {};
      },
    },
  });

  const env = new vm.Script(scriptSrc, { filename: "tree-placement-harness.js" }).runInContext(ctx);
  const browser = (windowObj.gBrowser = new env.Browser());
  const strip = (env.UI._tabContainer = browser.tabContainer = new env.Strip());
  const end = {
    before(t) {
      const idx = browser.tabs.indexOf(t);
      if (idx >= 0) browser.tabs.splice(idx, 1);
      browser.tabs.push(t);
    },
  };
  const groups = [];
  strip.arrowScrollbox = {
    get children() {
      const nodes = [];
      const seenGroups = new Set();
      for (const t of browser.tabs) {
        if (t.group && !t.group.noncontiguous) {
          if (!seenGroups.has(t.group)) {
            seenGroups.add(t.group);
            nodes.push(t.group);
          }
          continue;
        }
        nodes.push(t);
      }
      return [...nodes, end];
    },
    lastChild: end,
  };
  browser.tabs = [];
  return { ...env, window: windowObj, browser, strip, groups };
}

function openFrom(h, opener, name, { url = `https://example.test/${name}`, ...extra } = {}) {
  const t = new h.Tab(name);
  t.openerTab = opener;
  h.browser.insert(t, { openerTab: opener, uriString: url, ...extra });
  const insertedOrder = h.browser.tabs.map(x => x.name).join(" ");
  h.tree.onTabOpened(t, { opener, currentTab: opener, url });
  h.UI._updateHiddenTabs();
  assert.equal(h.browser.tabs.map(x => x.name).join(" "), insertedOrder, "No corrective move after TabOpen");
  return t;
}

test("folded branches, nested folds, and mode=1 first-child under collapsed parent never jump to strip end", () => {
  const h = buildHarness();
  const [a, b, e, x, y] = ["A", "B", "E", "X", "Y"].map(n => new h.Tab(n));
  h.browser.tabs = [a, b, e, x, y];
  h.browser.selectedTab = a;
  h.browser._updateTabsAfterInsert();
  h.tree.init(h.window);
  assert.ok(h.tree.attachTab(b, a));
  assert.ok(h.tree.attachTab(e, b));

  // Nested fold on B: E is folded (!E.visible), A stays expanded.
  h.tree.collapseSubtree(b);
  h.UI._updateHiddenTabs();
  assert.equal(e.visible, false);
  const c = openFrom(h, a, "C");
  const d = openFrom(h, a, "D");
  assert.equal(h.browser.tabs.map(t => t.name).join(" "), "A B E C D X Y");
  assert.equal(h.tree.getChildren(a).map(t => t.name).join(" "), "B C D");
  assert.equal(h.tree.isCollapsed(b), true);

  // Explicit mode=1 (first child) under collapsed parent A places before folded B.
  const h1 = buildHarness({ autoAttachOpenedWithOwner: 1 });
  const [a1, b1, x1, y1] = ["A", "B", "X", "Y"].map(n => new h1.Tab(n));
  h1.browser.tabs = [a1, b1, x1, y1];
  h1.browser.selectedTab = a1;
  h1.browser._updateTabsAfterInsert();
  h1.tree.init(h1.window);
  assert.ok(h1.tree.attachTab(b1, a1));
  h1.tree.collapseSubtree(a1);
  h1.UI._updateHiddenTabs();
  openFrom(h1, a1, "C");
  assert.equal(h1.browser.tabs.map(t => t.name).join(" "), "A C B X Y");
  assert.equal(h1.tree.getChildren(a1).map(t => t.name).join(" "), "C B");
  assert.ok(c && d);
});

test("non-blocking native groups unwrap in place on interior ungrouped, policy-rejected, and cross-group opens while keeping outer edges contiguous", () => {
  // 1. Cross-group: A in G1=[A F], child B->C in G2=[B C X Y], Z outside.
  const h = buildHarness();
  const [a, f, b, c, x, y, z] = ["A", "F", "B", "C", "X", "Y", "Z"].map(n => new h.Tab(n));
  h.browser.tabs = [a, f, b, c, x, y, z];
  h.browser.selectedTab = a;
  h.browser._updateTabsAfterInsert();
  h.tree.init(h.window);
  assert.ok(h.tree.attachTab(f, a));
  assert.ok(h.tree.attachTab(b, a));
  assert.ok(h.tree.attachTab(c, b));
  const g1 = h.makeGroup("g1", [a, f], { noncontiguous: false });
  const g2 = h.makeGroup("g2", [b, c, x, y], { noncontiguous: false });

  const n = openFrom(h, a, "N");
  assert.equal(h.browser.tabs.map(t => t.name).join(" "), "A F B C N X Y Z");
  assert.equal(n.group, g1, "N inherits opener A's group G1");
  assert.equal(g1.noncontiguous, true, "G1 unwraps to span cleanly without yanking N backward");
  assert.equal(g2.noncontiguous, true, "G2 unwraps in place so it does not block G1");
  assert.deepEqual(Array.from(g2.tabs, t => t.name), ["B", "C", "X", "Y"]);
  assert.equal(h.tree.getChildren(a).map(t => t.name).join(" "), "F B N");

  // 2. Policy-rejected URL inside contiguous group [A F B C X Y] Z unwraps in place instead of skipping X Y.
  const hp = buildHarness({ admits: (_g, u) => !u.includes("blocked") });
  const [pa, pf, pb, pc, px, py, pz] = ["A", "F", "B", "C", "X", "Y", "Z"].map(n => new hp.Tab(n));
  hp.browser.tabs = [pa, pf, pb, pc, px, py, pz];
  hp.browser.selectedTab = pa;
  hp.browser._updateTabsAfterInsert();
  hp.tree.init(hp.window);
  assert.ok(hp.tree.attachTab(pf, pa));
  assert.ok(hp.tree.attachTab(pb, pa));
  assert.ok(hp.tree.attachTab(pc, pb));
  const pg = hp.makeGroup("pg", [pa, pf, pb, pc, px, py], { noncontiguous: false });
  const pn = openFrom(hp, pa, "N", { url: "https://blocked.example/page" });
  assert.equal(hp.browser.tabs.map(t => t.name).join(" "), "A F B C N X Y Z");
  assert.equal(pn.group, null);
  assert.equal(pn._rejectedByGroupPolicy, true);
  assert.equal(pg.noncontiguous, true);

  // 3. Outer edge: A [B C] X Y Z does NOT unnecessarily unwrap [B C].
  const ho = buildHarness();
  const [oa, ob, oc, ox, oy] = ["A", "B", "C", "X", "Y"].map(n => new ho.Tab(n));
  ho.browser.tabs = [oa, ob, oc, ox, oy];
  ho.browser.selectedTab = oa;
  ho.browser._updateTabsAfterInsert();
  ho.tree.init(ho.window);
  assert.ok(ho.tree.attachTab(ob, oa));
  assert.ok(ho.tree.attachTab(oc, ob));
  const og = ho.makeGroup("og", [ob, oc], { noncontiguous: false });
  const on = openFrom(ho, oa, "N");
  assert.equal(ho.browser.tabs.map(t => t.name).join(" "), "A B C N X Y");
  assert.equal(on.group, null);
  assert.equal(og.noncontiguous, false, "Outer-edge insertion preserves contiguity");
});

test("pre-existing gaps stay local on new opens, reuniteSubtree repairs on demand, and forceUngrouped moveTabTo unwraps interior groups", () => {
  const h = buildHarness();
  const [a, f, x, y, b, z] = ["A", "F", "X", "Y", "B", "Z"].map(n => new h.Tab(n));
  h.browser.tabs = [a, f, x, y, b, z];
  h.browser.selectedTab = a;
  h.browser._updateTabsAfterInsert();
  h.tree.init(h.window);
  assert.ok(h.tree.attachTab(f, a));
  assert.ok(h.tree.attachTab(b, a));
  assert.equal(h.tree.hasSeparatedDescendants(a), true);

  // New children stay local next to A F instead of inheriting B's gap across X Y.
  openFrom(h, a, "N");
  openFrom(h, a, "M");
  assert.equal(h.browser.tabs.map(t => t.name).join(" "), "A F N M X Y B Z");
  assert.equal(h.tree.getChildren(a).map(t => t.name).join(" "), "F N M B");

  // On-demand reuniteSubtree gathers separated B back under A in tree pre-order.
  const res = h.tree.reuniteSubtree(a);
  assert.equal(res.reunited, true);
  assert.equal(h.browser.tabs.map(t => t.name).join(" "), "A F N M B X Y Z");
  assert.equal(h.tree.hasSeparatedDescendants(a), false);

  // forceUngrouped moveTabTo into interior of a contiguous group unwraps it in place.
  const hm = buildHarness();
  const [m1, m2, m3, m4] = ["U", "G1", "G2", "G3"].map(n => new hm.Tab(n));
  hm.browser.tabs = [m1, m2, m3, m4];
  hm.browser._updateTabsAfterInsert();
  const mg = hm.makeGroup("mg", [m2, m3, m4], { noncontiguous: false });
  hm.browser.moveTabTo(m1, { tabIndex: 2, forceUngrouped: true });
  assert.equal(mg.noncontiguous, true);
  assert.equal(m1.group, null);
  assert.equal(hm.browser.tabs.map(t => t.name).join(" "), "G1 G2 U G3");
});
