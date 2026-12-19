import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";

const REPO_ROOT = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  "../../../../../../"
);

const DRAG_DROP_SRC = readFileSync(
  path.join(REPO_ROOT, "browser/components/tabbrowser/content/drag-and-drop.js"),
  "utf8"
);
const TREE_UI_SRC = readFileSync(
  path.join(REPO_ROOT, "waterfox/browser/components/tabbrowser/TreeTabsUI.sys.mjs"),
  "utf8"
);
const TREE_SVC_SRC = readFileSync(
  path.join(REPO_ROOT, "waterfox/browser/components/tabbrowser/TreeTabsService.sys.mjs"),
  "utf8"
);
const TREE_CSS_SRC = readFileSync(
  path.join(REPO_ROOT, "waterfox/browser/themes/waterfox/chrome/tree-tabs.css"),
  "utf8"
);
const TABS_CSS_SRC = readFileSync(
  path.join(REPO_ROOT, "browser/themes/shared/tabbrowser/tabs.css"),
  "utf8"
);

function createMockElement(tagName, { id = "", classes = [], rect = null, styles = {} } = {}) {
  const attrs = new Map();
  const classSet = new Set(classes);
  const styleStore = new Map(Object.entries(styles));
  const styleWrites = [];
  const attrWrites = [];
  const listeners = new Map();

  const styleProxy = new Proxy(
    {
      setProperty(k, v) {
        styleWrites.push({ prop: k, value: String(v) });
        styleStore.set(k, String(v));
      },
      removeProperty(k) {
        styleWrites.push({ prop: k, value: "" });
        styleStore.delete(k);
      },
      getPropertyValue(k) {
        return styleStore.get(k) || "";
      },
    },
    {
      get(target, prop) {
        if (prop in target) {
          return target[prop];
        }
        return styleStore.get(String(prop)) || "";
      },
      set(target, prop, value) {
        const key = String(prop);
        styleWrites.push({ prop: key, value: String(value) });
        if (value === "" || value == null) {
          styleStore.delete(key);
        } else {
          styleStore.set(key, String(value));
        }
        return true;
      },
    }
  );

  const toAttrName = dataKey =>
    "data-" + dataKey.replace(/[A-Z]/g, m => "-" + m.toLowerCase());

  const dataset = new Proxy(
    {},
    {
      get(_, prop) {
        return attrs.get(toAttrName(String(prop)));
      },
      set(_, prop, value) {
        el.setAttribute(toAttrName(String(prop)), String(value));
        return true;
      },
      deleteProperty(_, prop) {
        el.removeAttribute(toAttrName(String(prop)));
        return true;
      },
    }
  );

  const el = {
    tagName,
    localName: tagName.toLowerCase(),
    id,
    isConnected: true,
    hidden: false,
    parentNode: null,
    parentElement: null,
    children: [],
    offsetParent: null,
    _rect: rect || { left: 0, top: 0, right: 344, bottom: 42, width: 344, height: 42, x: 0, y: 0 },
    _computedStyle: {
      marginTop: "0px",
      marginBottom: "0px",
      marginLeft: "0px",
      marginInline: "0px",
      borderTopWidth: "0px",
      borderLeftWidth: "0px",
      direction: "ltr",
      transform: "none",
      backgroundColor: "#3b82f6",
      color: "#ffffff",
      fontWeight: "600",
      fontSize: "12px",
      fontFamily: "sans-serif",
    },
    _styleWrites: styleWrites,
    _attrWrites: attrWrites,
    _rectReads: 0,
    style: styleProxy,
    dataset,
    classList: {
      contains: c => classSet.has(c),
      add: c => classSet.add(c),
      remove: c => classSet.delete(c),
    },
    matches(sel) {
      if (sel === "tab-split-view-wrapper") {
        return this.localName === "tab-split-view-wrapper";
      }
      if (sel.startsWith(".")) {
        return classSet.has(sel.slice(1));
      }
      return this.localName === sel.toLowerCase();
    },
    closest(sel) {
      let cur = this;
      while (cur) {
        if (cur.matches(sel)) {
          return cur;
        }
        cur = cur.parentNode;
      }
      return null;
    },
    contains(node) {
      let cur = node;
      while (cur) {
        if (cur === this) {
          return true;
        }
        cur = cur.parentNode;
      }
      return false;
    },
    appendChild(child) {
      child.parentNode = this;
      child.parentElement = this;
      this.children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
      }
      child.parentNode = null;
      child.parentElement = null;
    },
    get firstChild() {
      return this.children[0] || null;
    },
    get firstElementChild() {
      return this.children[0] || null;
    },
    hasAttribute(name) {
      return attrs.has(name);
    },
    getAttribute(name) {
      return attrs.has(name) ? attrs.get(name) : null;
    },
    setAttribute(name, value = "") {
      attrWrites.push({ name, value: String(value) });
      attrs.set(name, String(value));
    },
    removeAttribute(name) {
      attrWrites.push({ name, value: null });
      attrs.delete(name);
    },
    toggleAttribute(name, force) {
      const want = force === undefined ? !attrs.has(name) : Boolean(force);
      if (want) {
        this.setAttribute(name, "");
      } else {
        this.removeAttribute(name);
      }
      return want;
    },
    getBoundingClientRect() {
      this._rectReads++;
      return { ...this._rect };
    },
    querySelector(sel) {
      if (sel === ".tab-drop-indicator") {
        return this._tabDropIndicator || null;
      }
      return null;
    },
    getElementsByClassName() {
      return [];
    },
    getElementsByTagName() {
      return [];
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) {
        listeners.set(type, new Set());
      }
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      for (const fn of listeners.get(ev.type) || []) {
        if (typeof fn === "function") {
          fn(ev);
        } else if (fn?.handleEvent) {
          fn.handleEvent(ev);
        }
      }
    },
  };
  return el;
}

function buildTestHarness({
  verticalTabsTop = 62,
  workspaceBarHeight = 31,
  focusBannerHeight = 0,
  tabHeight = 42,
  tabMarginBlock = -1,
  stationaryStrip = false,
  maxVisualIndentLevel = -1,
  stickyActiveTab = true,
  canDropLink = false,
} = {}) {
  const prefs = new Map([
    ["browser.tabs.verticalTabs.tree.enabled", true],
    ["browser.tabs.verticalTabs.tree.indentPx", 16],
    ["browser.tabs.verticalTabs.tree.insertDroppedTabsAt", 1],
    ["browser.tabs.verticalTabs.tree.moveSoloTabOnDropParentToDescendant", true],
    ["browser.tabs.verticalTabs.tree.drag.stationaryStrip", stationaryStrip],
    ["browser.tabs.verticalTabs.tree.maxVisualIndentLevel", maxVisualIndentLevel],
    ["browser.tabs.verticalTabs.tree.sticky.activeTab", stickyActiveTab],
    ["browser.tabs.verticalTabs.tree.autoCollapse.onSelect", false],
    ["browser.tabs.dragDrop.moveOverThresholdPercent", 80],
    ["browser.tabs.dragDrop.createGroup.delayMS", 240],
    ["browser.tabs.dragDrop.createGroup.enabled", false],
    ["browser.tabs.dragDrop.expandGroup.delayMS", 350],
    ["browser.tabs.dragDrop.selectTab.delayMS", 350],
    ["browser.tabs.dragDrop.pinInteractionCue.delayMS", 500],
    ["browser.nova.enabled", false],
  ]);

  const counters = {
    scrollPositionReads: 0,
    querySelectorAllCalls: 0,
    getComputedStyleCalls: 0,
    getBoundingClientRectCalls: 0,
    pageThumbsCaptures: 0,
    tabsGetterCalls: 0,
    rafCallbacks: [],
    nextRafId: 1,
    timers: [],
    nextTimerId: 1,
    moves: [],
    groupAdds: [],
  };

  const tabContainerTop = verticalTabsTop + workspaceBarHeight + focusBannerHeight;
  const verticalTabsBox = createMockElement("box", {
    id: "vertical-tabs",
    rect: { left: 0, top: verticalTabsTop, right: 344, bottom: 1314, width: 344, height: 1252, x: 0, y: verticalTabsTop },
  });
  const navToolbox = createMockElement("toolbox", { id: "navigator-toolbox" });
  const navBar = createMockElement("toolbar", { id: "nav-bar" });
  navToolbox.appendChild(navBar);

  const pinnedScrollbox = createMockElement("scrollbox", {
    rect: { left: 0, top: tabContainerTop, right: 344, bottom: tabContainerTop, width: 344, height: 0, x: 0, y: tabContainerTop },
  });
  const pinnedContainer = createMockElement("hbox", {
    id: "pinned-tabs-container",
    rect: { left: 0, top: tabContainerTop, right: 344, bottom: tabContainerTop, width: 344, height: 0, x: 0, y: tabContainerTop },
  });
  pinnedContainer.scrollbox = pinnedScrollbox;
  Object.defineProperty(pinnedContainer, "scrollPosition", {
    get() {
      counters.scrollPositionReads++;
      return this._scrollPos || 0;
    },
    set(v) {
      this._scrollPos = v;
    },
  });

  const arrowScrollInner = createMockElement("scrollbox", {
    rect: { left: 0, top: tabContainerTop, right: 344, bottom: 1314, width: 344, height: 1314 - tabContainerTop, x: 0, y: tabContainerTop },
  });
  const arrowScrollbox = createMockElement("arrowscrollbox", {
    id: "tabbrowser-arrowscrollbox",
    rect: { left: 0, top: tabContainerTop, right: 344, bottom: 1314, width: 344, height: 1314 - tabContainerTop, x: 0, y: tabContainerTop },
  });
  arrowScrollbox.scrollbox = arrowScrollInner;
  arrowScrollbox._scrollPos = 0;
  Object.defineProperty(arrowScrollbox, "scrollPosition", {
    get() {
      counters.scrollPositionReads++;
      return this._scrollPos;
    },
    set(v) {
      this._scrollPos = v;
    },
  });

  const periphery = createMockElement("hbox", {
    id: "tabbrowser-arrowscrollbox-periphery",
    rect: { left: 0, top: 1280, right: 344, bottom: 1314, width: 344, height: 34, x: 0, y: 1280 },
  });
  const pinnedDropIndicator = createMockElement("hbox", { id: "pinned-drop-indicator" });
  const dragToPinPromoCard = createMockElement("hbox", { id: "drag-to-pin-promo-card" });
  dragToPinPromoCard.shouldRender = false;
  const tabDropIndicator = createMockElement("hbox", { classes: ["tab-drop-indicator"] });
  tabDropIndicator.clientHeight = 2;
  tabDropIndicator.clientWidth = 344;

  const tabContainer = createMockElement("tabs", {
    id: "tabbrowser-tabs",
    rect: { left: 0, top: tabContainerTop, right: 344, bottom: 1314, width: 344, height: 1314 - tabContainerTop, x: 0, y: tabContainerTop },
  });
  tabContainer.verticalMode = true;
  tabContainer.overflowing = true;
  tabContainer.pinnedTabsContainer = pinnedContainer;
  tabContainer.arrowScrollbox = arrowScrollbox;
  tabContainer._tabDropIndicator = tabDropIndicator;
  tabContainer.isContainerVerticalPinnedGrid = t => Boolean(t?.pinned && tabContainer._pinnedGrid);
  tabContainer._invalidateCachedTabs = () => {};
  tabContainer._invalidateCachedVisibleTabs = () => {};
  tabContainer._notifyBackgroundTab = () => {};
  verticalTabsBox.appendChild(tabContainer);

  const elementsById = new Map([
    ["vertical-tabs", verticalTabsBox],
    ["navigator-toolbox", navToolbox],
    ["nav-bar", navBar],
    ["tabbrowser-tabs", tabContainer],
    ["tabbrowser-arrowscrollbox", arrowScrollbox],
    ["tabbrowser-arrowscrollbox-periphery", periphery],
    ["pinned-tabs-container", pinnedContainer],
    ["pinned-drop-indicator", pinnedDropIndicator],
    ["drag-to-pin-promo-card", dragToPinPromoCard],
  ]);

  const allTabs = [];
  const allGroups = [];
  const allDnd = [];
  const virtualGroupTabs = new Set();

  const docEl = createMockElement("window");
  docEl.setAttribute("windowtype", "navigator:browser");
  const document = {
    documentElement: docEl,
    getElementById: id => elementsById.get(id) || null,
    querySelector(sel) {
      if (sel === "[dragover-groupTarget]") {
        counters.querySelectorAllCalls++;
      }
      return null;
    },
    createElementNS(ns, tag) {
      const el = createMockElement(tag);
      if (tag === "canvas") {
        el.width = 0;
        el.height = 0;
        el.getContext = () => ({
          clearRect() {},
          save() {},
          scale() {},
          beginPath() {},
          roundRect() {},
          rect() {},
          fill() {},
          stroke() {},
          fillRect() {},
          fillText() {},
          restore() {},
        });
      }
      return el;
    },
    createXULElement: tag => createMockElement(tag),
    getElementsByClassName: () => [],
    getElementsByTagName: () => [],
  };

  const window = {
    document,
    devicePixelRatio: 1,
    screenX: 0,
    screenY: 0,
    outerWidth: 1600,
    outerHeight: 1400,
    isChromeWindow: true,
    RTL_UI: false,
    gReduceMotion: true,
    gMultiProcessBrowser: true,
    gFissionBrowser: true,
    Event: { CAPTURING_PHASE: 1, AT_TARGET: 2, BUBBLING_PHASE: 3 },
    SidebarController: {
      updatePinnedTabsHeightOnResize() {},
    },
    windowUtils: {
      getBoundsWithoutFlushing(el) {
        if (!el) {
          return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 };
        }
        const shift = el._dragTargetShift || 0;
        const r = el._rect;
        return {
          left: r.left,
          top: r.top + shift,
          right: r.right,
          bottom: r.bottom + shift,
          width: r.width,
          height: r.height,
          x: r.left,
          y: r.top + shift,
        };
      },
    },
    getComputedStyle(el) {
      counters.getComputedStyleCalls++;
      return el?._computedStyle || {
        marginTop: "0px",
        marginBottom: "0px",
        marginLeft: "0px",
        marginInline: "0px",
        borderTopWidth: "0px",
        borderLeftWidth: "0px",
        direction: "ltr",
        transform: "none",
      };
    },
    requestAnimationFrame(cb) {
      const id = counters.nextRafId++;
      counters.rafCallbacks.push({ id, cb, canceled: false });
      return id;
    },
    cancelAnimationFrame(id) {
      const entry = counters.rafCallbacks.find(x => x.id === id);
      if (entry) {
        entry.canceled = true;
      }
    },
    setTimeout(cb, delay) {
      const id = counters.nextTimerId++;
      counters.timers.push({ id, cb, delay, canceled: false });
      return id;
    },
    clearTimeout(id) {
      const entry = counters.timers.find(x => x.id === id);
      if (entry) {
        entry.canceled = true;
      }
    },
    promiseDocumentFlushed: cb => Promise.resolve(cb()),
    addEventListener() {},
    removeEventListener() {},
    DOMMatrixReadOnly: class {
      constructor() {
        this.m42 = 0;
      }
    },
  };
  document.documentGlobal = window;
  document.defaultView = window;
  tabContainer.documentGlobal = window;
  tabContainer.ownerDocument = document;

  const gBrowser = {
    _tabGroupsEnabled: true,
    tabContainer,
    pinnedTabCount: 0,
    selectedTab: null,
    selectedElements: [],
    get selectedTabs() {
      return this.selectedElements;
    },
    tabGroupMenu: { nextUnusedColor: "blue" },
    TabMetrics: {
      METRIC_SOURCE: { DRAG_AND_DROP: "dnd" },
      userTriggeredContext: src => ({ src }),
    },
    get tabs() {
      counters.tabsGetterCalls++;
      return allTabs;
    },
    get tabGroups() {
      return allGroups;
    },
    isTab: el => Boolean(el?.classList?.contains("tabbrowser-tab")),
    isTabGroup: el => el?.localName === "tab-group",
    isTabGroupLabel: el => Boolean(el?.classList?.contains("tab-group-label")),
    isSplitViewWrapper: el => el?.localName === "tab-split-view-wrapper",
    _updatePositions() {
      allTabs.forEach((t, i) => {
        t._tPos = i;
      });
      allDnd.forEach((el, i) => {
        el.elementIndex = i;
      });
    },
    moveTabsBefore(items, target) {
      counters.moves.push({ op: "before", items: [...items], target });
      const flat = items.flatMap(it => (it.tabs ? it.tabs : [it]));
      const targetTab = gBrowser.isTabGroup(target)
        ? target.tabs[0]
        : target?.tabs?.[0] || target;
      const targetPhysicalGroup =
        !gBrowser.isTabGroup(target) &&
        targetTab?.group &&
        !targetTab.group.noncontiguous
          ? targetTab.group
          : null;
      for (const t of flat) {
        const idx = allTabs.indexOf(t);
        if (idx >= 0) {
          allTabs.splice(idx, 1);
        }
        if (targetPhysicalGroup) {
          if (t.group && t.group !== targetPhysicalGroup) {
            t.group._removeTab(t);
          }
          if (!targetPhysicalGroup.tabs.includes(t)) {
            targetPhysicalGroup._insertTab(t, targetTab);
          }
        }
      }
      const pos = targetTab ? allTabs.indexOf(targetTab) : allTabs.length;
      allTabs.splice(pos < 0 ? allTabs.length : pos, 0, ...flat);
      this._updatePositions();
    },
    moveTabsAfter(items, target) {
      counters.moves.push({ op: "after", items: [...items], target });
      const flat = items.flatMap(it => (it.tabs ? it.tabs : [it]));
      const targetTab = gBrowser.isTabGroup(target)
        ? target.tabs.at(-1)
        : target?.tabs?.at(-1) || target;
      const targetPhysicalGroup =
        !gBrowser.isTabGroup(target) &&
        targetTab?.group &&
        !targetTab.group.noncontiguous
          ? targetTab.group
          : null;
      for (const t of flat) {
        const idx = allTabs.indexOf(t);
        if (idx >= 0) {
          allTabs.splice(idx, 1);
        }
        if (targetPhysicalGroup && !targetPhysicalGroup.tabs.includes(t)) {
          targetPhysicalGroup._appendTab(t);
        }
      }
      const pos = targetTab ? allTabs.indexOf(targetTab) + 1 : allTabs.length;
      allTabs.splice(pos, 0, ...flat);
      this._updatePositions();
    },
    moveTabBefore(el, target, metrics) {
      return this.moveTabsBefore([el], target, metrics);
    },
    moveTabAfter(el, target, metrics) {
      return this.moveTabsAfter([el], target, metrics);
    },
    adoptTab(tab, { elementIndex } = {}) {
      const adopted = createTab({ label: `adopted:${tab.label}`, y: 0 });
      adopted._adoptedFrom = tab;
      return adopted;
    },
  };
  Object.defineProperty(tabContainer, "dragAndDropElements", {
    get: () => allDnd,
  });
  Object.defineProperty(tabContainer, "visibleTabs", {
    get: () => allTabs.filter(t => t.visible),
  });
  window.gBrowser = gBrowser;

  const Services = {
    prefs: {
      getBoolPref: (k, d = false) => (prefs.has(k) ? Boolean(prefs.get(k)) : d),
      getIntPref: (k, d = 0) => (prefs.has(k) ? Number(prefs.get(k)) : d),
      addObserver() {},
      removeObserver() {},
    },
    obs: {
      notifyObservers() {},
      addObserver() {},
      removeObserver() {},
    },
    droppedLinkHandler: {
      canDropLink: () => canDropLink,
    },
  };

  const sandbox = {
    window,
    document,
    gBrowser,
    gNavToolbox: navToolbox,
    Services,
    AppConstants: { platform: "linux" },
    PrivateBrowsingUtils: { isWindowPrivate: () => false },
    MousePosTracker: { removeListener() {}, addListener() {} },
    PageThumbs: {
      captureToCanvas() {
        counters.pageThumbsCaptures++;
        return Promise.resolve();
      },
    },
    Glean: { browserUiInteraction: { allTabsPanelDragstartTabEventCount: { add() {} } } },
    TAB_DROP_TYPE: "application/x-moz-tabbrowser-tab",
    RTL_UI: false,
    gReduceMotion: true,
    gMultiProcessBrowser: true,
    gFissionBrowser: true,
    setTimeout: window.setTimeout,
    clearTimeout: window.clearTimeout,
    requestAnimationFrame: window.requestAnimationFrame,
    cancelAnimationFrame: window.cancelAnimationFrame,
    ChromeUtils: {
      defineESModuleGetters() {},
      defineLazyGetter() {},
    },
    console,
    Map,
    Set,
    WeakSet,
    WeakMap,
    Array,
    Object,
    Number,
    String,
    Boolean,
    Math,
    Date,
    Promise,
    Error,
    parseFloat,
    isNaN,
    CustomEvent: class {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
  };
  Object.defineProperty(sandbox, "RTL_UI", {
    get: () => window.RTL_UI,
    set: v => {
      window.RTL_UI = v;
    },
  });
  Object.defineProperty(sandbox, "gReduceMotion", {
    get: () => window.gReduceMotion,
    set: v => {
      window.gReduceMotion = v;
    },
  });

  vm.createContext(sandbox);
  vm.runInContext(
    "(() => {\n" +
      TREE_SVC_SRC
        .replace(/ChromeUtils\.defineESModuleGetters\([\s\S]*?\);\n/, "")
        .replace(
          /^export const TreeTabsService/m,
          "lazy.TabIsolation = { canShareTree: () => true }; globalThis.TreeTabsService"
        ) +
      "\n})();",
    sandbox
  );
  gBrowser.TreeTabsService = sandbox.TreeTabsService;
  sandbox.TreeTabsService.init(window);

  // Load real TreeTabsUI.sys.mjs factory and wire lazy getters to our harness.
  const uiWrapped =
    "(() => {\n" +
    TREE_UI_SRC
      .replace(/ChromeUtils\.defineESModuleGetters\([\s\S]*?\);\n/, "")
      .replace(
        /export const TreeTabsUI[\s\S]*$/,
        "globalThis.__uiLazy = lazy; globalThis.__createTreeTabsController = createTreeTabsController;\n"
      ) +
    "\n})();";
  vm.runInContext(uiWrapped, sandbox);
  sandbox.__uiLazy.TreeTabsService = sandbox.TreeTabsService;
  sandbox.__uiLazy.TreeTabsGroups = {
    isGroupTab: tab => virtualGroupTabs.has(tab),
  };

  // Load real drag-and-drop.js.
  vm.runInContext(DRAG_DROP_SRC, sandbox);

  const dnd = new window.TabDragAndDrop(tabContainer);
  dnd.init();
  tabContainer.tabDragAndDrop = dnd;

  const uiController = sandbox.__createTreeTabsController(window);
  uiController._tabContainer = tabContainer;
  uiController._verticalTabsBox = verticalTabsBox;
  uiController._initialized = true;
  uiController._lastObservedBoxWidth = 344;
  uiController._stickyRows = new Set();
  uiController._stickyEntries = [];
  uiController._ownsTab = t => Boolean(t && t.documentGlobal === window);

  const TreeTabsDnD = window.TreeTabsDnD;

  let cursorY = tabContainerTop;
  const pitch = tabHeight + tabMarginBlock * 2;

  function createTab({
    label = "tab",
    pinned = false,
    pending = false,
    y = null,
    height = tabHeight,
    marginTop = tabMarginBlock,
    marginBottom = tabMarginBlock,
    virtualGroup = false,
    parent = null,
  } = {}) {
    const top = y !== null ? y : cursorY;
    if (y === null) {
      cursorY = top + height + marginTop + marginBottom;
    }
    const tab = createMockElement("tab", {
      classes: ["tabbrowser-tab"],
      rect: { left: 0, top, right: 344, bottom: top + height, width: 344, height, x: 0, y: top },
    });
    tab.label = label;
    tab.pinned = pinned;
    tab.closing = false;
    tab.visible = true;
    tab.selected = false;
    tab.multiselected = false;
    tab.group = null;
    tab.splitview = null;
    tab.container = tabContainer;
    tab.ownerDocument = document;
    tab.documentGlobal = window;
    tab.offsetParent = verticalTabsBox;
    tab.linkedPanel = pending ? null : `panel-${label}`;
    tab.linkedBrowser = { currentURI: { spec: `https://example.com/${label}` } };
    if (pending) {
      tab.setAttribute("pending", "true");
    }
    tab._computedStyle.marginTop = `${marginTop}px`;
    tab._computedStyle.marginBottom = `${marginBottom}px`;
    const origGBCR = tab.getBoundingClientRect.bind(tab);
    tab.getBoundingClientRect = () => {
      counters.getBoundingClientRectCalls++;
      return origGBCR();
    };
    arrowScrollbox.appendChild(tab);
    allTabs.push(tab);
    allDnd.push(tab);
    if (virtualGroup) {
      virtualGroupTabs.add(tab);
    }
    sandbox.TreeTabsService.onTabOpened(tab);
    if (parent) {
      sandbox.TreeTabsService.attachTab(tab, parent);
    }
    gBrowser._updatePositions();
    return tab;
  }

  function createGroup({
    label = "Group",
    color = "blue",
    noncontiguous = false,
    collapsed = false,
    hasActiveTab = false,
    members = [],
    headerY = null,
    headerHeight = collapsed ? 24 : 30.7,
    headerMarginTop = 6.67,
  } = {}) {
    const top = headerY !== null ? headerY : cursorY + headerMarginTop;
    if (headerY === null) {
      cursorY = top + headerHeight;
    }
    const group = createMockElement("tab-group");
    group.id = `group-${allGroups.length + 1}`;
    group.label = label;
    group.color = color;
    group.noncontiguous = noncontiguous;
    group.collapsed = collapsed;
    group.hasActiveTab = hasActiveTab;
    group.documentGlobal = window;
    group.ownerDocument = document;
    group.descendantGroups = [];
    group.tabs = [...members];

    const labelContainer = createMockElement("vbox", {
      classes: ["tab-group-label-container"],
      rect: { left: 0, top, right: 344, bottom: top + headerHeight, width: 344, height: headerHeight, x: 0, y: top },
    });
    labelContainer.offsetParent = verticalTabsBox;
    labelContainer._computedStyle.marginTop = `${headerMarginTop}px`;
    labelContainer._computedStyle.marginBottom = "0px";

    const hoverHighlight = createMockElement("hbox", {
      classes: ["tab-group-label-hover-highlight"],
      rect: { left: 4, top, right: 60, bottom: top + 24, width: 56, height: 24, x: 4, y: top },
    });
    const labelEl = createMockElement("label", {
      classes: ["tab-group-label"],
      rect: { left: 4, top, right: 58, bottom: top + 24, width: 54, height: 24, x: 4, y: top },
    });
    labelEl.group = group;
    labelEl.container = tabContainer;
    labelEl.ownerDocument = document;
    labelEl.documentGlobal = window;
    labelEl.pinned = false;

    hoverHighlight.appendChild(labelEl);
    labelContainer.appendChild(hoverHighlight);
    group.appendChild(labelContainer);
    arrowScrollbox.appendChild(group);

    group.labelContainerElement = labelContainer;
    group.labelElement = labelEl;
    Object.defineProperty(group, "tabsAndSplitViews", {
      get: () => [...new Set(group.tabs.map(t => t.splitview || t))],
    });
    group._insertTab = (t, beforeTab) => {
      t.group = group;
      const i = beforeTab ? group.tabs.indexOf(beforeTab) : 0;
      group.tabs.splice(i < 0 ? group.tabs.length : i, 0, t);
    };
    group._appendTab = t => {
      t.group = group;
      if (!group.tabs.includes(t)) {
        group.tabs.push(t);
      }
    };
    group._removeTab = t => {
      const i = group.tabs.indexOf(t);
      if (i >= 0) {
        group.tabs.splice(i, 1);
      }
      if (t.group === group) {
        t.group = null;
      }
    };
    group.addTabs = (items, metrics) => {
      counters.groupAdds.push({ group, items: [...items], metrics });
      for (const item of items) {
        const tabs = item.tabs || [item];
        for (const t of tabs) {
          if (t.group && t.group !== group) {
            t.group._removeTab(t);
          }
          t.group = group;
          if (!group.tabs.includes(t)) {
            group.tabs.push(t);
          }
        }
      }
      group.tabs.sort((a, b) => a._tPos - b._tPos);
    };

    for (const m of members) {
      m.group = group;
      if (collapsed && !(hasActiveTab && m.selected)) {
        m.visible = false;
      }
    }

    // Insert labelEl into allDnd right before its first member (or at end).
    const firstMemberIdx = members.length
      ? allDnd.indexOf(members[0].splitview || members[0])
      : -1;
    if (firstMemberIdx >= 0) {
      allDnd.splice(firstMemberIdx, 0, labelEl);
    } else {
      allDnd.push(labelEl);
    }
    allGroups.push(group);
    gBrowser._updatePositions();
    return group;
  }

  function createSplitView(tabA, tabB) {
    const wrapper = createMockElement("tab-split-view-wrapper", {
      rect: { ...tabA._rect },
    });
    wrapper.tabs = [tabA, tabB];
    wrapper.pinned = false;
    wrapper.visible = true;
    wrapper.container = tabContainer;
    wrapper.ownerDocument = document;
    wrapper.documentGlobal = window;
    wrapper.offsetParent = verticalTabsBox;
    wrapper._computedStyle.marginTop = `${tabMarginBlock}px`;
    wrapper._computedStyle.marginBottom = `${tabMarginBlock}px`;
    tabA.splitview = wrapper;
    tabB.splitview = wrapper;
    const idxA = allDnd.indexOf(tabA);
    const idxB = allDnd.indexOf(tabB);
    if (idxB >= 0) {
      allDnd.splice(idxB, 1);
    }
    if (idxA >= 0) {
      allDnd.splice(idxA, 1, wrapper);
    }
    gBrowser._updatePositions();
    return wrapper;
  }

  function makeDataTransfer(draggedTab = null, { externalLink = false } = {}) {
    const items = [];
    if (draggedTab) {
      const m = new Map();
      m.set(sandbox.TAB_DROP_TYPE, draggedTab);
      items.push(m);
    }
    return {
      dropEffect: draggedTab ? "move" : "link",
      effectAllowed: "all",
      mozCursor: "",
      get types() {
        if (items.length) {
          return [...items[0].keys()];
        }
        return externalLink ? ["text/uri-list"] : [];
      },
      get mozItemCount() {
        return items.length;
      },
      mozTypesAt: i => (items[i] ? [...items[i].keys()] : []),
      mozGetDataAt: (type, i) => items[i]?.get(type) ?? null,
      mozSetDataAt(type, val, i) {
        while (items.length <= i) {
          items.push(new Map());
        }
        items[i].set(type, val);
        if (type === sandbox.TAB_DROP_TYPE) {
          this.dropEffect = "move";
        }
      },
      addElement() {},
      setDragImage() {},
      updateDragImage() {},
    };
  }

  function makeDragEvent(type, { target, clientX = 100, clientY = 100, dataTransfer, isTrusted = true, shiftKey = false, altKey = false, ctrlKey = false } = {}) {
    return {
      type,
      target: target || tabContainer,
      originalTarget: target || tabContainer,
      clientX,
      clientY,
      screenX: clientX,
      screenY: clientY,
      dataTransfer,
      isTrusted,
      shiftKey,
      altKey,
      ctrlKey,
      metaKey: false,
      eventPhase: 2,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
    };
  }

  function flushNextRaf() {
    const pending = counters.rafCallbacks.filter(x => !x.canceled);
    counters.rafCallbacks = [];
    for (const entry of pending) {
      entry.cb();
    }
  }

  return {
    prefs,
    counters,
    window,
    document,
    gBrowser,
    tabContainer,
    verticalTabsBox,
    navToolbox,
    navBar,
    arrowScrollbox,
    pinnedContainer,
    periphery,
    tabDropIndicator,
    dnd,
    uiController,
    TreeTabsDnD,
    TreeTabsService: sandbox.TreeTabsService,
    allTabs,
    allGroups,
    allDnd,
    pitch,
    createTab,
    createGroup,
    createSplitView,
    makeDataTransfer,
    makeDragEvent,
    flushNextRaf,
    setCursorY: y => {
      cursorY = y;
    },
    getCursorY: () => cursorY,
  };
}

test("Part A1: vertical dragtarget Y-origin aligns to <= 1px with workspace bar, focus banner, negative marginTop, and group header margin", () => {
  for (const focusBannerHeight of [0, 30]) {
    const h = buildTestHarness({
      verticalTabsTop: 62,
      workspaceBarHeight: 31,
      focusBannerHeight,
      tabHeight: 42,
      tabMarginBlock: -1,
    });
    const t0 = h.createTab({ label: "t0" });
    const t1 = h.createTab({ label: "t1" });
    const dt = h.makeDataTransfer();
    h.dnd.startTabDrag(
      h.makeDragEvent("dragstart", { target: t0, clientY: t0._rect.top + 21, dataTransfer: dt }),
      t0
    );
    h.dnd._updateTabStylesOnDrag(t0, "move");

    const topCss = parseFloat(t0.style.top);
    const renderedBorderBoxTop =
      h.verticalTabsBox._rect.top + topCss + parseFloat(t0._computedStyle.marginTop);
    assert.ok(
      Math.abs(renderedBorderBoxTop - t0._rect.top) <= 1,
      `focusBanner=${focusBannerHeight}: expected ${t0._rect.top}, got ${renderedBorderBoxTop}`
    );
    assert.equal(t0._dragData.initialDraggedRect.pitch, 40, "pitch accounts for -1px top/bottom margins");

    // Placeholder marginBlockStart keeps t1 in place with 1 single write (no t1.style.top).
    assert.equal(parseFloat(t1.style.marginBlockStart), 39, "marginTop(-1) + pitch(40) = 39px");
    assert.equal(t1.style.top, "", "vertical non-grid does not write el.style.top");

    // Group label container (marginTop = 6.67px) also aligns to 0px error.
    h.dnd.finishAnimateTabMove();
    h.dnd._resetTabsAfterDrop();
    assert.equal(t1.style.marginBlockStart, "", "reset clears placeholder marginBlockStart");

    const grp = h.createGroup({ label: "G", noncontiguous: true, headerMarginTop: 6.67 });
    const gdt = h.makeDataTransfer();
    h.dnd.startTabDrag(
      h.makeDragEvent("dragstart", {
        target: grp.labelElement,
        clientY: grp.labelContainerElement._rect.top + 15,
        dataTransfer: gdt,
      }),
      grp.labelElement
    );
    h.dnd._updateTabStylesOnDrag(grp.labelElement, "move");
    const labelTopCss = parseFloat(grp.labelContainerElement.style.top);
    const renderedLabelTop =
      h.verticalTabsBox._rect.top +
      labelTopCss +
      parseFloat(grp.labelContainerElement._computedStyle.marginTop);
    assert.ok(
      Math.abs(renderedLabelTop - grp.labelContainerElement._rect.top) <= 0.01,
      `group header border-box top exact: expected ${grp.labelContainerElement._rect.top}, got ${renderedLabelTop}`
    );
  }
});

test("Part A1: _animateTabMove recenter guard checks translate against startBound/endBound", () => {
  const h = buildTestHarness();
  const t0 = h.createTab({ label: "t0" });
  const t1 = h.createTab({ label: "t1" });
  const t2 = h.createTab({ label: "t2" });
  const dt = h.makeDataTransfer();
  h.dnd.startTabDrag(
    h.makeDragEvent("dragstart", { target: t1, clientY: t1._rect.top + 21, dataTransfer: dt }),
    t1
  );
  h.dnd._updateTabStylesOnDrag(t1, "move");
  // Simulate grab start offset far from actual pointer so pointer is outside tab bounds,
  // while translate is strictly inside (startBound, endBound).
  t1._dragData.clientY = t1._rect.top + 100;
  h.dnd._animateTabMove(
    h.makeDragEvent("dragover", { target: t2, clientY: t2._rect.top + 20, dataTransfer: dt })
  );
  // Recentered tab should cover pointerPos = t2.top + 20.
  const tabStart = t1._dragData.initialDraggedRect.top + t1._dragData.translatePos;
  const tabEnd = tabStart + t1._dragData.initialDraggedRect.height;
  assert.ok(
    t2._rect.top + 20 >= tabStart && t2._rect.top + 20 <= tabEnd,
    `expected recentered tab [${tabStart}, ${tabEnd}] to contain pointer ${t2._rect.top + 20}`
  );
  assert.ok(t0 && t2);
});

test("Part A2: _getDragTarget resolves full-width .tab-group-label-container and cross-window hides duplicate .tab-drop-indicator", () => {
  const h = buildTestHarness();
  const m0 = h.createTab({ label: "m0" });
  const grp = h.createGroup({ label: "Short", members: [m0], noncontiguous: true, headerY: 93 });

  // Right-side empty area of 344px container (clientX=300, well right of 54px pill).
  const evRight = h.makeDragEvent("dragover", {
    target: grp.labelContainerElement,
    clientX: 300,
    clientY: grp.labelContainerElement._rect.top + 16,
  });
  assert.equal(
    h.dnd._getDragTarget(evRight, { findClosestTarget: true }),
    grp.labelElement,
    "full-width .tab-group-label-container resolves to labelElement"
  );
  assert.equal(
    h.dnd._getDragTarget(evRight, { findClosestTarget: false }),
    null,
    "findClosestTarget:false does not start dragging group from empty header space"
  );
  assert.equal(
    h.dnd._getDragTarget(evRight, { ignoreSides: true, findClosestTarget: true }),
    grp.labelElement,
    "expanded header bottom 80% passes ignoreSides:true"
  );
  const evTop10 = h.makeDragEvent("dragover", {
    target: grp.labelContainerElement,
    clientX: 300,
    clientY: grp.labelContainerElement._rect.top + 2,
  });
  assert.equal(
    h.dnd._getDragTarget(evTop10, { ignoreSides: true, findClosestTarget: true }),
    null,
    "top 20% of group header returns null with ignoreSides:true"
  );

  // Cross-window vertical tree drag hides native .tab-drop-indicator.
  const foreignTab = createMockElement("tab", { classes: ["tabbrowser-tab"] });
  foreignTab.ownerDocument = { documentElement: { getAttribute: () => "navigator:browser" } };
  foreignTab.documentGlobal = {
    isChromeWindow: true,
    gMultiProcessBrowser: true,
    gFissionBrowser: true,
  };
  foreignTab.pinned = false;
  foreignTab._dragData = { movingTabs: [foreignTab], fromTabList: false };
  const cwDt = h.makeDataTransfer(foreignTab);
  h.tabDropIndicator.hidden = false;
  h.dnd.handle_dragover(
    h.makeDragEvent("dragover", {
      target: grp.labelContainerElement,
      clientX: 300,
      clientY: grp.labelContainerElement._rect.top + 16,
      dataTransfer: cwDt,
    })
  );
  assert.equal(h.tabDropIndicator.hidden, true, "duplicate .tab-drop-indicator stays hidden");
  assert.equal(
    grp.labelContainerElement.getAttribute("data-tree-drop-target"),
    "group",
    "TreeTabsUI renders unified group target highlight on cross-window drag"
  );
  assert.equal(
    grp.labelElement.hasAttribute("dragover-groupTarget"),
    true,
    "group label gets native dragover-groupTarget highlight on cross-window drag"
  );
});

test("Part A3+A4: contiguous & noncontiguous expanded/collapsed native group zones + 1:1 WYSIWYG indicators + contiguity preservation", () => {
  for (const noncontiguous of [false, true]) {
    const h = buildTestHarness();
    const prevTab = h.createTab({ label: "prev" });
    const headerTop = h.getCursorY() + 6.67;
    h.setCursorY(headerTop + 30.7);
    const g0 = h.createTab({ label: "g0" });
    const g1 = h.createTab({ label: "g1" });
    const grp = h.createGroup({
      label: "G",
      color: "purple",
      noncontiguous,
      collapsed: false,
      members: [g0, g1],
      headerY: headerTop,
      headerHeight: 30.7,
    });
    const nextTab = h.createTab({ label: "next" });
    const moving = h.createTab({ label: "moving" });
    const movingChild = h.createTab({ label: "movingChild", parent: moving });

    const startDrag = () => {
      const dt = h.makeDataTransfer();
      h.dnd.startTabDrag(
        h.makeDragEvent("dragstart", { target: moving, clientY: moving._rect.top + 21, dataTransfer: dt }),
        moving
      );
      h.dnd._updateTabStylesOnDrag(moving, "move");
      return dt;
    };

    const dragOverAt = (dt, y, target = h.tabContainer) => {
      const ev = h.makeDragEvent("dragover", {
        target,
        clientX: 120,
        clientY: y,
        dataTransfer: dt,
        isTrusted: false,
      });
      h.dnd.handle_dragover(ev);
      return ev;
    };

    // 1. Expanded header top 20% -> BEFORE group (outside G), line ABOVE header.
    let dt = startDrag();
    dragOverAt(dt, headerTop + 3, grp.labelContainerElement);
    assert.equal(moving._dragData.targetGroup, null, `noncontiguous=${noncontiguous}: top 20% outside group`);
    assert.equal(
      grp.labelContainerElement.getAttribute("data-tree-drop-position"),
      "before",
      "neutral drop line above group header"
    );
    assert.equal(grp.labelContainerElement.hasAttribute("data-tree-drop-in-group"), false);
    assert.equal(grp.labelContainerElement.hasAttribute("data-tree-drop-target"), false);

    // 2. Expanded header bottom 80% -> INTO group immediately + chip highlight + line BELOW header on g0.
    dragOverAt(dt, headerTop + 18, grp.labelContainerElement);
    assert.equal(moving._dragData.targetGroup, grp, `noncontiguous=${noncontiguous}: header 80% into group`);
    assert.equal(grp.labelContainerElement.getAttribute("data-tree-drop-target"), "group");
    assert.equal(grp.labelElement.hasAttribute("dragover-groupTarget"), true);
    assert.equal(g0.getAttribute("data-tree-drop-position"), "before", "slot line below header at top of g0");
    assert.equal(g0.getAttribute("data-tree-drop-in-group"), "true", "group-colored bar inside group");
    assert.equal(prevTab.hasAttribute("data-tree-drop-position"), false, "never paints line above header on prevTab");

    // 3. Top 25% of g0 -> INTO group before g0, line on g0 before (never above header!).
    dragOverAt(dt, g0._rect.top + 4, g0);
    assert.equal(moving._dragData.targetGroup, grp);
    assert.equal(g0.getAttribute("data-tree-drop-position"), "before");
    assert.equal(g0.getAttribute("data-tree-drop-in-group"), "true");
    assert.equal(prevTab.hasAttribute("data-tree-drop-position"), false);

    // 4. Between g0 and g1 -> INTO group, line on g0 after (using current visual Y).
    dragOverAt(dt, g1._rect.top + (g1._dragTargetShift || 0) + 4, g1);
    assert.equal(moving._dragData.targetGroup, grp);
    assert.equal(g0.getAttribute("data-tree-drop-position"), "after");
    assert.equal(g0.getAttribute("data-tree-drop-in-group"), "true");

    // 5. Middle 50% of g0 -> tree child of g0 AND INTO group G.
    dragOverAt(dt, g0._rect.top + (g0._dragTargetShift || 0) + 21, g0);
    assert.equal(moving._dragData.targetGroup, grp);
    assert.equal(g0.getAttribute("data-tree-drop-target"), "child");

    // 6. Bottom 25% of g1 (g_last) -> INTO group after g1.
    dragOverAt(dt, g1._rect.bottom + (g1._dragTargetShift || 0) - 3, g1);
    assert.equal(moving._dragData.targetGroup, grp);
    assert.equal(g1.getAttribute("data-tree-drop-position"), "after");
    assert.equal(g1.getAttribute("data-tree-drop-in-group"), "true");

    // 7. Top 25% of nextTab (outside G) -> OUTSIDE G, line on nextTab before (neutral).
    dragOverAt(dt, nextTab._rect.top + (nextTab._dragTargetShift || 0) + 4, nextTab);
    assert.equal(moving._dragData.targetGroup, null);
    assert.equal(nextTab.getAttribute("data-tree-drop-position"), "before");
    assert.equal(nextTab.hasAttribute("data-tree-drop-in-group"), false);

    // 8. Actually drop onto top 25% of g0 -> both moving AND movingChild join G,
    //    and contiguous group preserves noncontiguous === false!
    const dropEv = dragOverAt(dt, g0._rect.top + (g0._dragTargetShift || 0) + 4, g0);
    h.dnd.handle_drop(
      h.makeDragEvent("drop", {
        target: g0,
        clientX: 120,
        clientY: dropEv.clientY,
        dataTransfer: dt,
        isTrusted: false,
      })
    );
    assert.equal(moving.group, grp, `noncontiguous=${noncontiguous}: moving joined G`);
    assert.equal(movingChild.group, grp, `noncontiguous=${noncontiguous}: subtree descendant joined G`);
    assert.equal(
      grp.noncontiguous,
      noncontiguous,
      `noncontiguous=${noncontiguous}: contiguity preserved on start-of-group drop`
    );

    // 9. Collapsed header zones (top 20% before, middle 60% into immediately, bottom 20% after).
    const h2 = buildTestHarness();
    h2.createTab({ label: "before" });
    const cHeaderTop = h2.getCursorY() + 6.67;
    h2.setCursorY(cHeaderTop + 24);
    const cm0 = h2.createTab({ label: "cm0", y: cHeaderTop + 24 });
    const cGrp = h2.createGroup({
      label: "Collapsed",
      color: "green",
      noncontiguous,
      collapsed: true,
      hasActiveTab: false,
      members: [cm0],
      headerY: cHeaderTop,
      headerHeight: 24,
    });
    const cMoving = h2.createTab({ label: "cMoving", y: cHeaderTop + 30 });
    const cDt = h2.makeDataTransfer();
    h2.dnd.startTabDrag(
      h2.makeDragEvent("dragstart", { target: cMoving, clientY: cMoving._rect.top + 21, dataTransfer: cDt }),
      cMoving
    );
    h2.dnd._updateTabStylesOnDrag(cMoving, "move");

    // Top 20%
    h2.dnd.handle_dragover(
      h2.makeDragEvent("dragover", {
        target: cGrp.labelContainerElement,
        clientY: cHeaderTop + 2,
        dataTransfer: cDt,
        isTrusted: false,
      })
    );
    assert.equal(cMoving._dragData.shouldDropIntoCollapsedTabGroup, false);
    assert.equal(cGrp.labelContainerElement.getAttribute("data-tree-drop-position"), "before");

    // Bottom 20% (!hasActiveTab)
    h2.dnd.handle_dragover(
      h2.makeDragEvent("dragover", {
        target: cGrp.labelContainerElement,
        clientY: cHeaderTop + 22,
        dataTransfer: cDt,
        isTrusted: false,
      })
    );
    assert.equal(cMoving._dragData.shouldDropIntoCollapsedTabGroup, false);
    assert.equal(cGrp.labelContainerElement.getAttribute("data-tree-drop-position"), "after");

    // Middle 60% -> INTO immediately (zero 240ms delay!)
    h2.dnd.handle_dragover(
      h2.makeDragEvent("dragover", {
        target: cGrp.labelContainerElement,
        clientY: cHeaderTop + 12,
        dataTransfer: cDt,
        isTrusted: false,
      })
    );
    assert.equal(cMoving._dragData.shouldDropIntoCollapsedTabGroup, true, "immediate into-group without 240ms delay");
    assert.equal(cGrp.labelContainerElement.getAttribute("data-tree-drop-target"), "group");
    assert.equal(cGrp.labelElement.hasAttribute("dragover-groupTarget"), true);
    assert.equal(cGrp.labelContainerElement.hasAttribute("data-tree-drop-position"), false);

    // Drop immediately -> joins collapsed group!
    h2.dnd.handle_drop(
      h2.makeDragEvent("drop", {
        target: cGrp.labelContainerElement,
        clientY: cHeaderTop + 12,
        dataTransfer: cDt,
        isTrusted: false,
      })
    );
    assert.equal(cMoving.group, cGrp, `noncontiguous=${noncontiguous}: immediate collapsed drop joins group`);

    // Bottom 20% WITH hasActiveTab -> INTO group immediately
    cGrp.hasActiveTab = true;
    const cMoving2 = h2.createTab({ label: "cMoving2", y: cHeaderTop + 80 });
    const cDt2 = h2.makeDataTransfer();
    h2.dnd.startTabDrag(
      h2.makeDragEvent("dragstart", { target: cMoving2, clientY: cMoving2._rect.top + 21, dataTransfer: cDt2 }),
      cMoving2
    );
    h2.dnd._updateTabStylesOnDrag(cMoving2, "move");
    h2.dnd.handle_dragover(
      h2.makeDragEvent("dragover", {
        target: cGrp.labelContainerElement,
        clientY: cHeaderTop + 22,
        dataTransfer: cDt2,
        isTrusted: false,
      })
    );
    assert.equal(cMoving2._dragData.shouldDropIntoCollapsedTabGroup, true, "hasActiveTab bottom 20% drops into group");
  }
});

test("Part A3: downward-shifted noncontiguous header beats unshifted prevTab AND opened-gap falls back to base bounds", () => {
  const h = buildTestHarness();
  const moving = h.createTab({ label: "moving" });
  const prevTab = h.createTab({ label: "prevTab" });
  const headerTop = h.getCursorY() + 6.67;
  h.setCursorY(headerTop + 30.7);
  const g0 = h.createTab({ label: "g0" });
  const grp = h.createGroup({
    label: "Scattered",
    noncontiguous: true,
    members: [g0],
    headerY: headerTop,
    headerHeight: 30.7,
  });

  const dt = h.makeDataTransfer();
  h.dnd.startTabDrag(
    h.makeDragEvent("dragstart", { target: moving, clientY: moving._rect.top + 21, dataTransfer: dt }),
    moving
  );
  h.dnd._updateTabStylesOnDrag(moving, "move");
  // First drag past g0 so prevTab & grp.labelContainerElement shift UP by -40px.
  h.dnd.handle_dragover(
    h.makeDragEvent("dragover", {
      target: g0,
      clientY: g0._rect.bottom - 2,
      dataTransfer: dt,
      isTrusted: false,
    })
  );
  assert.equal(grp.labelContainerElement._dragTargetShift, -40, "header shifted up by -40px onto prevTab's base rect");
  // Now point dead-center on visually shifted group header (baseTop - 40 + 15.35).
  const shiftedHeaderCenterY = headerTop - 40 + 15.35;
  h.dnd.handle_dragover(
    h.makeDragEvent("dragover", {
      target: grp.labelContainerElement,
      clientY: shiftedHeaderCenterY,
      dataTransfer: dt,
      isTrusted: false,
    })
  );
  assert.equal(
    moving._dragData.targetGroup,
    grp,
    "visual-first hit hits shifted group header instead of unshifted prevTab"
  );
  assert.equal(prevTab.hasAttribute("data-tree-drop-target"), false, "prevTab does not hijack group header");

  // Opened-gap fallback (preserves test_middle_drop_does_not_use_stale_translated_bounds):
  const h2 = buildTestHarness();
  const target = h2.createTab({ label: "target" });
  const moving2 = h2.createTab({ label: "moving2" });
  const dt2 = h2.makeDataTransfer();
  h2.dnd.startTabDrag(
    h2.makeDragEvent("dragstart", { target: moving2, clientY: moving2._rect.top + 21, dataTransfer: dt2 }),
    moving2
  );
  h2.dnd._updateTabStylesOnDrag(moving2, "move");
  // Hover before target -> target shifts DOWN +40px, opening gap at target._rect.
  h2.dnd.handle_dragover(
    h2.makeDragEvent("dragover", {
      target,
      clientY: target._rect.top + 1,
      dataTransfer: dt2,
      isTrusted: false,
    })
  );
  assert.equal(target._dragTargetShift, 40, "target shifted down +40px");
  // Now point at target's original center (inside the opened gap).
  h2.dnd.handle_dragover(
    h2.makeDragEvent("dragover", {
      target,
      clientY: target._rect.top + 21,
      dataTransfer: dt2,
      isTrusted: false,
    })
  );
  assert.equal(target.getAttribute("data-tree-drop-target"), "child", "opened gap falls back to base bounds and attaches");
});

test("Part A3+A4: virtual group-tab 18%/64%/18% zones, sticky-row anchor avoidance, split-view anchoring, maxVisualIndentLevel clamp, and external link group highlight", () => {
  const h = buildTestHarness({ maxVisualIndentLevel: 1, canDropLink: true });
  const vGroup = h.createTab({ label: "VGroup", virtualGroup: true });
  const normal = h.createTab({ label: "normal" });
  const stickyTop = h.createTab({ label: "stickyTop" });
  stickyTop.setAttribute("data-tree-stuck", "top");
  h.uiController._stickyRows.add(stickyTop);
  const afterSticky = h.createTab({ label: "afterSticky" });
  const splitA = h.createTab({ label: "splitA" });
  const splitB = h.createTab({ label: "splitB", y: splitA._rect.top });
  const splitWrapper = h.createSplitView(splitA, splitB);
  const deepRoot = h.createTab({ label: "deepRoot" });
  const deep1 = h.createTab({ label: "deep1", parent: deepRoot });
  const deep2 = h.createTab({ label: "deep2", parent: deep1 });
  const deep3 = h.createTab({ label: "deep3", parent: deep2 });
  const moving = h.createTab({ label: "moving" });

  const dt = h.makeDataTransfer();
  h.dnd.startTabDrag(
    h.makeDragEvent("dragstart", { target: moving, clientY: moving._rect.top + 21, dataTransfer: dt }),
    moving
  );
  h.dnd._updateTabStylesOnDrag(moving, "move");

  // Virtual group tab: 20% from top attaches as child (inside 18%..82%), whereas normal tab 20% is slot!
  h.dnd.handle_dragover(
    h.makeDragEvent("dragover", {
      target: vGroup,
      clientY: vGroup._rect.top + vGroup._rect.height * 0.2,
      dataTransfer: dt,
      isTrusted: false,
    })
  );
  assert.equal(vGroup.getAttribute("data-tree-drop-target"), "child", "virtual group 20% attaches");

  h.dnd.handle_dragover(
    h.makeDragEvent("dragover", {
      target: vGroup,
      clientY: vGroup._rect.top + vGroup._rect.height * 0.1,
      dataTransfer: dt,
      isTrusted: false,
    })
  );
  assert.equal(vGroup.getAttribute("data-tree-drop-position"), "before", "virtual group 10% reorders before");

  h.dnd.handle_dragover(
    h.makeDragEvent("dragover", {
      target: normal,
      clientY: normal._rect.top + normal._rect.height * 0.2,
      dataTransfer: dt,
      isTrusted: false,
    })
  );
  assert.equal(normal.hasAttribute("data-tree-drop-target"), false, "normal tab 20% is edge reorder slot");

  // Sticky prev stuck at top: dropping at top edge of afterSticky anchors on afterSticky ("before"), NOT stuck stickyTop!
  h.dnd.handle_dragover(
    h.makeDragEvent("dragover", {
      target: afterSticky,
      clientY: afterSticky._rect.top + (afterSticky._dragTargetShift || 0) + 3,
      dataTransfer: dt,
      isTrusted: false,
    })
  );
  assert.equal(afterSticky.getAttribute("data-tree-drop-position"), "before", "avoids anchoring on top-stuck prev");
  assert.equal(stickyTop.hasAttribute("data-tree-drop-position"), false);

  // Split-view row: slot anchors on tab-split-view-wrapper, not inner pane.
  h.dnd.handle_dragover(
    h.makeDragEvent("dragover", {
      target: splitWrapper,
      clientY: splitWrapper._rect.bottom + (splitWrapper._dragTargetShift || 0) - 2,
      dataTransfer: dt,
      isTrusted: false,
    })
  );
  assert.equal(splitWrapper.getAttribute("data-tree-drop-position"), "after", "anchors on splitview wrapper");
  assert.equal(splitA.hasAttribute("data-tree-drop-position"), false);

  // maxVisualIndentLevel = 1 clamps --tree-drop-level to 1 even at logical depth 3.
  h.dnd.handle_dragover(
    h.makeDragEvent("dragover", {
      target: deep3,
      clientY: deep3._rect.top + (deep3._dragTargetShift || 0) + 3,
      dataTransfer: dt,
      isTrusted: false,
    })
  );
  assert.equal(deep2.style.getPropertyValue("--tree-drop-level"), "1", "clamped to maxVisualIndentLevel=1");
  assert.equal(
    h.verticalTabsBox.hasAttribute("data-tree-has-drop-slot"),
    false,
    "never sets data-tree-has-drop-slot on #vertical-tabs"
  );
  assert.equal(deep2.getAttribute("data-tree-drop-target"), "child", "keeps data-tree-drop-target='child'");
  assert.equal(deep2.getAttribute("data-tree-drop-slot-muted"), "true", "sets muted attr directly on target tab");

  // External link drag over group header highlights chip + slot line below header.
  h.dnd.finishAnimateTabMove();
  h.dnd._resetTabsAfterDrop();
  const extHeaderTop = h.getCursorY() + 6.67;
  h.setCursorY(extHeaderTop + 30.7);
  const extMember = h.createTab({ label: "extMember" });
  const extGrp = h.createGroup({
    label: "ExtGroup",
    members: [extMember],
    noncontiguous: true,
    headerY: extHeaderTop,
    headerHeight: 30.7,
  });
  const extDt = h.makeDataTransfer(null, { externalLink: true });
  h.dnd.handle_dragover(
    h.makeDragEvent("dragover", {
      target: extGrp.labelContainerElement,
      clientY: extHeaderTop + 18,
      dataTransfer: extDt,
      isTrusted: false,
    })
  );
  assert.equal(extGrp.labelContainerElement.getAttribute("data-tree-drop-target"), "group");
  assert.equal(extGrp.labelElement.hasAttribute("dragover-groupTarget"), true);
  assert.equal(extMember.getAttribute("data-tree-drop-position"), "before");
  assert.equal(extMember.getAttribute("data-tree-drop-in-group"), "true");
});

test("Part A3: partial-membership multiselect adds ungrouped selected tab to group on group-header drop", () => {
  const h = buildTestHarness();
  const headerTop = h.getCursorY() + 6.67;
  h.setCursorY(headerTop + 30.7);
  const g0 = h.createTab({ label: "g0" });
  const grp = h.createGroup({
    label: "Partial",
    noncontiguous: true,
    collapsed: true,
    members: [g0],
    headerY: headerTop,
    headerHeight: 24,
  });
  const ungrouped = h.createTab({ label: "ungrouped" });
  g0.multiselected = true;
  ungrouped.multiselected = true;
  h.gBrowser.selectedElements = [g0, ungrouped];

  const dt = h.makeDataTransfer();
  h.dnd.startTabDrag(
    h.makeDragEvent("dragstart", { target: g0, clientY: g0._rect.top + 21, dataTransfer: dt }),
    g0
  );
  h.dnd._updateTabStylesOnDrag(g0, "move");
  h.dnd.handle_dragover(
    h.makeDragEvent("dragover", {
      target: grp.labelContainerElement,
      clientY: headerTop + 12,
      dataTransfer: dt,
      isTrusted: false,
    })
  );
  h.dnd.handle_drop(
    h.makeDragEvent("drop", {
      target: grp.labelContainerElement,
      clientY: headerTop + 12,
      dataTransfer: dt,
      isTrusted: false,
    })
  );
  assert.equal(ungrouped.group, grp, "ungrouped multiselected peer joins group even when draggedTab was already in group");
});

test("Part B: 1,000-tab strip perf invariants (0 maxWidth/transition/reflows, 1 placeholder, delta transforms, cached binary search, rAF flush on drop, fast TabSelect)", () => {
  const h = buildTestHarness({ stickyActiveTab: true });
  const N = 1000;
  for (let i = 0; i < N; i++) {
    h.createTab({ label: `tab-${i}`, pending: i === 500 });
  }
  const dragged = h.allTabs[500];
  const nextSibling = h.allTabs[501];

  // Clear setup counts.
  h.counters.getBoundingClientRectCalls = 0;
  h.counters.pageThumbsCaptures = 0;
  h.counters.querySelectorAllCalls = 0;

  const dt = h.makeDataTransfer();
  h.dnd.startTabDrag(
    h.makeDragEvent("dragstart", { target: dragged, clientY: dragged._rect.top + 21, dataTransfer: dt }),
    dragged
  );
  assert.equal(h.counters.getBoundingClientRectCalls, 0, "startTabDrag causes 0 getBoundingClientRect reflows");
  assert.equal(h.counters.pageThumbsCaptures, 0, "pending tab skips PageThumbs.captureToCanvas IPC readback");
  assert.equal(h.navToolbox.hasAttribute("movingtab"), false, "vertical mode does not taint #navigator-toolbox");
  assert.equal(h.navBar.hasAttribute("movingtab"), true, "vertical mode toggles movingtab only on #nav-bar");

  // Clear inline write logs across all 1,000 tabs before _updateTabStylesOnDrag.
  for (const t of h.allTabs) {
    t._styleWrites.length = 0;
  }
  h.dnd._updateTabStylesOnDrag(dragged, "move");

  let maxWidthWrites = 0;
  let transitionWrites = 0;
  let topWritesOnNonMoving = 0;
  let placeholderWrites = 0;
  for (const t of h.allTabs) {
    for (const w of t._styleWrites) {
      if (w.prop === "maxWidth") maxWidthWrites++;
      if (w.prop === "transition") transitionWrites++;
      if (w.prop === "top" && t !== dragged) topWritesOnNonMoving++;
      if (w.prop === "marginBlockStart") placeholderWrites++;
    }
  }
  assert.equal(maxWidthWrites, 0, "0 maxWidth writes in vertical mode");
  assert.equal(transitionWrites, 0, "0 transition writes in vertical mode");
  assert.equal(topWritesOnNonMoving, 0, "0 el.style.top writes on non-moving tabs");
  assert.equal(placeholderWrites, 1, "exactly 1 placeholder marginBlockStart write");
  assert.equal(parseFloat(nextSibling.style.marginBlockStart), 39);

  // First dragover populates cache; subsequent dragovers do 0 scrollPosition/querySelector/getComputedStyle reads.
  h.dnd.handle_dragover(
    h.makeDragEvent("dragover", {
      target: h.allTabs[502],
      clientY: h.allTabs[502]._rect.top + 4,
      dataTransfer: dt,
      isTrusted: false,
    })
  );

  h.counters.scrollPositionReads = 0;
  h.counters.querySelectorAllCalls = 0;
  h.counters.getComputedStyleCalls = 0;
  h.counters.tabsGetterCalls = 0;
  for (const t of h.allTabs) {
    t._styleWrites.length = 0;
  }

  // Sweep across 10 consecutive rows (untrusted synchronous to measure exact per-frame cost).
  const t0 = performance.now();
  for (let row = 503; row <= 512; row++) {
    const target = h.allTabs[row];
    h.dnd.handle_dragover(
      h.makeDragEvent("dragover", {
        target,
        clientY: target._rect.top + 4,
        dataTransfer: dt,
        isTrusted: false,
      })
    );
  }
  const elapsedMs = performance.now() - t0;

  assert.equal(h.counters.scrollPositionReads, 0, "0 scrollPosition reads during steady-state dragover");
  assert.equal(h.counters.querySelectorAllCalls, 0, "0 document.querySelector('[dragover-groupTarget]') scans");
  assert.equal(h.counters.getComputedStyleCalls, 0, "0 getComputedStyle calls during dragover");
  assert.equal(h.counters.tabsGetterCalls, 0, "0 gBrowser.tabs full-strip scans during steady-state dragover");
  assert.equal(h.verticalTabsBox.hasAttribute("data-tree-has-drop-slot"), false, "0 #vertical-tabs attribute thrashing");

  let transformWritesOnNonMoving = 0;
  for (const t of h.allTabs) {
    if (t === dragged) continue;
    for (const w of t._styleWrites) {
      if (w.prop === "transform") transformWritesOnNonMoving++;
    }
  }
  assert.ok(
    transformWritesOnNonMoving <= 15,
    `delta-only transform updates expected <= 15 writes across 10 rows (got ${transformWritesOnNonMoving}, vs 10,000 previously)`
  );
  assert.ok(elapsedMs < 50, `10 dragovers on 1,000 tabs took ${elapsedMs.toFixed(2)}ms`);

  // Verify rAF coalescing for rapid trusted events + immediate flush on drop!
  const beforeCalls = h.allTabs[520]._styleWrites.length;
  // Leading edge runs immediately and schedules cooldown rAF.
  h.dnd.handle_dragover(
    h.makeDragEvent("dragover", {
      target: h.allTabs[515],
      clientY: h.allTabs[515]._rect.top + 21,
      dataTransfer: dt,
      isTrusted: true,
    })
  );
  assert.equal(h.allTabs[515].getAttribute("data-tree-drop-target"), "child", "leading edge ran synchronously");
  // Next 3 rapid trusted dragover events within same frame are coalesced (deferred to rAF).
  for (const idx of [516, 517, 518]) {
    const ev = h.makeDragEvent("dragover", {
      target: h.allTabs[idx],
      clientY: h.allTabs[idx]._rect.top + 21,
      dataTransfer: dt,
      isTrusted: true,
    });
    h.dnd.handle_dragover(ev);
    assert.equal(ev.defaultPrevented, true, "preventDefault stays synchronous on coalesced dragover");
  }
  const target518 = h.allTabs[518];
  // 518 hasn't applied yet because rAF hasn't ticked.
  assert.equal(target518.hasAttribute("data-tree-drop-target"), false, "intra-frame dragover coalesced");
  // Drop immediately WITHOUT ticking rAF -> handle_drop MUST flush pending 518 coordinates synchronously!
  h.dnd.handle_drop(
    h.makeDragEvent("drop", {
      target: target518,
      clientY: target518._rect.top + 21,
      dataTransfer: dt,
      isTrusted: true,
    })
  );
  assert.equal(
    h.TreeTabsService.getParent(dragged)?.label,
    target518.label,
    "drop synchronously flushed pending coalesced dragover and attached to final target tab-518"
  );
  assert.equal(h.navBar.hasAttribute("movingtab"), false, "navBar movingtab cleared after drop");
  assert.equal(nextSibling.style.marginBlockStart, "", "placeholder marginBlockStart cleared after drop");
  assert.ok(beforeCalls >= 0);

  // Verify _handleTabSelect with sticky.activeTab=true avoids scanning all 1,000 tabs in _updateHiddenTabs().
  let fullScanCalls = 0;
  const origUpdateHidden = h.uiController._updateHiddenTabs;
  h.uiController._updateHiddenTabs = () => {
    fullScanCalls++;
    return origUpdateHidden.call(h.uiController);
  };
  const parentTab = h.allTabs[10];
  const hiddenChild = h.allTabs[11];
  h.TreeTabsService.attachTab(hiddenChild, parentTab);
  h.TreeTabsService.collapseSubtree(parentTab);
  hiddenChild.dataset.treeHidden = "true";

  // Select hiddenChild -> becomes visible because sticky.activeTab=true, with 0 full-strip scans!
  h.uiController._handleTabSelect({
    target: hiddenChild,
    detail: { previousTab: h.allTabs[0] },
    isTrusted: false,
  });
  assert.equal(fullScanCalls, 0, "_handleTabSelect does not run full 1,000-tab _updateHiddenTabs scan");
  assert.equal(hiddenChild.dataset.treeHidden, undefined, "active tab inside collapsed parent is unhidden");

  // Select another tab -> hiddenChild re-hides cleanly with 0 full-strip scans!
  h.uiController._handleTabSelect({
    target: h.allTabs[20],
    detail: { previousTab: hiddenChild },
    isTrusted: false,
  });
  assert.equal(fullScanCalls, 0, "still 0 full-strip scans on TabSelect");
  assert.equal(hiddenChild.dataset.treeHidden, "true", "previously active collapsed descendant re-hides");
});

test("CSS safety contracts: ::before on group headers, no data-tree-has-drop-slot/backdrop-filter, scoped 50ms transition, contain: style", () => {
  assert.equal(
    TREE_CSS_SRC.includes("data-tree-has-drop-slot"),
    false,
    "tree-tabs.css must not use #vertical-tabs[data-tree-has-drop-slot]"
  );
  assert.equal(
    TREE_CSS_SRC.includes("backdrop-filter"),
    false,
    "tree-tabs.css removes backdrop-filter from parent whisper pill"
  );
  assert.match(
    TREE_CSS_SRC,
    /\.tab-group-label-container\[data-tree-drop-position\]::before/,
    "group header drop lines use ::before (never ::after)"
  );
  assert.equal(
    /\.tab-group-label-container\[data-tree-drop-position[^\]]*\]::after/.test(TREE_CSS_SRC),
    false,
    "group header drop lines must NEVER clobber ::after vertical group lines"
  );
  assert.match(
    TREE_CSS_SRC,
    /:is\(\.tabbrowser-tab, tab-split-view-wrapper\)\[data-tree-drop-position\]/,
    "split-view rows share drop-position styling"
  );
  assert.match(
    TREE_CSS_SRC,
    /\.tab-group-label-container\[data-tree-drop-target="group"\]/,
    "group header chip highlight rule present"
  );
  assert.match(
    TREE_CSS_SRC,
    /\[data-tree-drop-in-group="true"\]::after/,
    "in-group drop line color rule present"
  );

  assert.match(TABS_CSS_SRC, /#nav-bar\[movingtab\]/, "tabs.css matches #nav-bar[movingtab]");
  assert.equal(
    /#tabbrowser-tabs\[movingtab\] &\s*\{\s*transition:/.test(TABS_CSS_SRC),
    false,
    "50ms .tab-background transition must not apply to all 865 tabs under [movingtab]"
  );
  assert.match(
    TABS_CSS_SRC,
    /#tabbrowser-tabs\[movingtab\] &\[dragover-groupTarget\]/,
    "50ms .tab-background transition scoped to dragover-groupTarget/dragtarget"
  );
  assert.match(
    TABS_CSS_SRC,
    /&::part\(scrollbox\)\s*\{\s*contain:\s*style;/,
    "vertical scrollbox uses contain: style (not contain: layout)"
  );
});

test("Part A3+A4 edge cases: sole-tab self-drop, past-strip-end outside group, noncontiguous interior drops, cross-window drop parity, horizontal indent cache key, swap, and passive scroll", () => {
  // 1. Sole-tab contiguous group self-drop on expanded header (edge='after') preserves dropElement===G.tabs[0], dropBefore===true.
  {
    const h = buildTestHarness();
    h.createTab({ label: "before" });
    const headerTop = h.getCursorY() + 6.67;
    h.setCursorY(headerTop + 30.7);
    const sole = h.createTab({ label: "sole" });
    const grp = h.createGroup({
      label: "Sole",
      noncontiguous: false,
      collapsed: false,
      members: [sole],
      headerY: headerTop,
      headerHeight: 30.7,
    });
    h.createTab({ label: "after" });

    const dt = h.makeDataTransfer();
    h.dnd.startTabDrag(
      h.makeDragEvent("dragstart", { target: sole, clientY: sole._rect.top + 21, dataTransfer: dt }),
      sole
    );
    h.dnd._updateTabStylesOnDrag(sole, "move");
    h.dnd.handle_dragover(
      h.makeDragEvent("dragover", {
        target: grp.labelElement,
        clientY: headerTop + 29,
        dataTransfer: dt,
        isTrusted: false,
      })
    );
    assert.equal(sole._dragData.dropElement, grp.tabs[0], "sole-tab self-drop targets G.tabs[0]");
    assert.equal(sole._dragData.dropBefore, true, "sole-tab self-drop sets dropBefore=true");
    h.dnd.handle_drop(
      h.makeDragEvent("drop", {
        target: grp.labelElement,
        clientY: headerTop + 29,
        dataTransfer: dt,
        isTrusted: false,
      })
    );
    assert.equal(sole.group, grp, "sole tab stays grouped after self-drop");
    assert.equal(grp.noncontiguous, false, "sole group stays contiguous");
  }

  // 2. Noncontiguous interior drops (between g0/g1, middle 50% child of g0, bottom 25% of g_last,
  //    top 25% of nextTab outside, and past strip end outside trailing group).
  const runNoncontiguousDrop = (pickTarget, expectedInGroup, expectedParentLabel = null) => {
    const h = buildTestHarness();
    const headerTop = h.getCursorY() + 6.67;
    h.setCursorY(headerTop + 30.7);
    const g0 = h.createTab({ label: "g0" });
    const g1 = h.createTab({ label: "g1" });
    const grp = h.createGroup({
      label: "NC",
      noncontiguous: true,
      collapsed: false,
      members: [g0, g1],
      headerY: headerTop,
      headerHeight: 30.7,
    });
    const nextTab = pickTarget === "past-end" ? null : h.createTab({ label: "next" });
    const moving = h.createTab({ label: "moving" });
    const movingChild = h.createTab({ label: "movingChild", parent: moving });
    const dt = h.makeDataTransfer();
    h.dnd.startTabDrag(
      h.makeDragEvent("dragstart", { target: moving, clientY: moving._rect.top + 21, dataTransfer: dt }),
      moving
    );
    h.dnd._updateTabStylesOnDrag(moving, "move");

    let y;
    let tgt;
    if (pickTarget === "between") {
      y = g1._rect.top + 4;
      tgt = g1;
    } else if (pickTarget === "middle") {
      y = g0._rect.top + 21;
      tgt = g0;
    } else if (pickTarget === "bottom-last") {
      y = g1._rect.bottom - 3;
      tgt = g1;
    } else if (pickTarget === "next-top") {
      y = nextTab._rect.top + 4;
      tgt = nextTab;
    } else if (pickTarget === "past-end") {
      y = g1._rect.bottom + 80;
      tgt = h.tabContainer;
    }
    h.dnd.handle_dragover(
      h.makeDragEvent("dragover", { target: tgt, clientY: y, dataTransfer: dt, isTrusted: false })
    );
    h.dnd.handle_drop(
      h.makeDragEvent("drop", { target: tgt, clientY: y, dataTransfer: dt, isTrusted: false })
    );
    assert.equal(moving.group, expectedInGroup ? grp : null, `${pickTarget}: moving group`);
    assert.equal(movingChild.group, expectedInGroup ? grp : null, `${pickTarget}: child group`);
    if (expectedParentLabel) {
      assert.equal(h.TreeTabsService.getParent(moving)?.label, expectedParentLabel);
    }
  };
  runNoncontiguousDrop("between", true);
  runNoncontiguousDrop("middle", true, "g0");
  runNoncontiguousDrop("bottom-last", true);
  runNoncontiguousDrop("next-top", false);
  runNoncontiguousDrop("past-end", false);

  // 3. Cross-window handle_drop aligns targetGroup with unified classifier (top 20% outside vs bottom 80% inside).
  {
    const h = buildTestHarness();
    const headerTop = h.getCursorY() + 6.67;
    h.setCursorY(headerTop + 30.7);
    const g0 = h.createTab({ label: "g0" });
    const grp = h.createGroup({
      label: "CW",
      noncontiguous: true,
      members: [g0],
      headerY: headerTop,
      headerHeight: 30.7,
    });
    const makeForeign = name => {
      const f = createMockElement("tab", { classes: ["tabbrowser-tab"] });
      f.label = name;
      f.ownerDocument = {
        documentElement: { getAttribute: () => "navigator:browser" },
        getElementById: id => h.document.getElementById(id),
        getElementsByClassName: () => [],
        documentGlobal: h.window,
        defaultView: h.window,
      };
      f.documentGlobal = {
        isChromeWindow: true,
        gMultiProcessBrowser: true,
        gFissionBrowser: true,
        gBrowser: { TreeTabsService: h.TreeTabsService },
      };
      f.container = {
        tabDragAndDrop: { finishMoveTogetherSelectedTabs() {} },
      };
      f.pinned = false;
      f._dragData = { movingTabs: [f], fromTabList: false };
      return f;
    };

    const fBefore = makeForeign("fBefore");
    h.dnd.handle_drop(
      h.makeDragEvent("drop", {
        target: grp.labelContainerElement,
        clientX: 250,
        clientY: headerTop + 2,
        dataTransfer: h.makeDataTransfer(fBefore),
        isTrusted: false,
      })
    );
    assert.equal(h.counters.groupAdds.length, 0, "cross-window top 20% header drop stays outside group");

    const fInto = makeForeign("fInto");
    h.dnd.handle_drop(
      h.makeDragEvent("drop", {
        target: grp.labelContainerElement,
        clientX: 250,
        clientY: headerTop + 18,
        dataTransfer: h.makeDataTransfer(fInto),
        isTrusted: false,
      })
    );
    assert.equal(h.counters.groupAdds.length, 1, "cross-window bottom 80% header drop joins group");
    assert.equal(h.counters.groupAdds[0].group, grp);
  }

  // 4. Horizontal indent gesture (same clientY, changing clientX) updates --tree-drop-level.
  {
    const h = buildTestHarness();
    const t0 = h.createTab({ label: "t0" });
    const t1 = h.createTab({ label: "t1" });
    const moving = h.createTab({ label: "moving" });
    const dt = h.makeDataTransfer();
    h.dnd.startTabDrag(
      h.makeDragEvent("dragstart", { target: moving, clientX: 100, clientY: moving._rect.top + 21, dataTransfer: dt }),
      moving
    );
    h.dnd._updateTabStylesOnDrag(moving, "move");
    const gapY = t1._rect.top + 3;
    h.dnd.handle_dragover(
      h.makeDragEvent("dragover", { target: t1, clientX: 100, clientY: gapY, dataTransfer: dt, isTrusted: false })
    );
    assert.equal(t0.style.getPropertyValue("--tree-drop-level"), "0");
    // Move right by +24px (> 1 indent step of 16px) at identical clientY.
    h.dnd.handle_dragover(
      h.makeDragEvent("dragover", { target: t1, clientX: 124, clientY: gapY, dataTransfer: dt, isTrusted: false })
    );
    assert.equal(t0.style.getPropertyValue("--tree-drop-level"), "1", "horizontal drag step updates --tree-drop-level at same clientY");
  }

  // 5. Parent-to-descendant swap previews "swap" and executes cleanly.
  {
    const h = buildTestHarness();
    const parent = h.createTab({ label: "parent" });
    const child = h.createTab({ label: "child", parent });
    const dt = h.makeDataTransfer();
    h.dnd.startTabDrag(
      h.makeDragEvent("dragstart", { target: parent, clientY: parent._rect.top + 21, dataTransfer: dt }),
      parent
    );
    h.dnd._updateTabStylesOnDrag(parent, "move");
    h.dnd.handle_dragover(
      h.makeDragEvent("dragover", { target: child, clientY: child._rect.top + 21, dataTransfer: dt, isTrusted: false })
    );
    assert.equal(child.getAttribute("data-tree-drop-target"), "swap");
    h.dnd.handle_drop(
      h.makeDragEvent("drop", { target: child, clientY: child._rect.top + 21, dataTransfer: dt, isTrusted: false })
    );
    assert.equal(h.TreeTabsService.getParent(parent)?.label, "child", "parent swapped under descendant");
  }

  // 6. Passive scroll listener updates scrollDelta without reading scrollPosition on steady-state dragover.
  {
    const h = buildTestHarness();
    const tabs = [];
    for (let i = 0; i < 10; i++) {
      tabs.push(h.createTab({ label: `s-${i}` }));
    }
    const moving = tabs[9];
    const dt = h.makeDataTransfer();
    h.dnd.startTabDrag(
      h.makeDragEvent("dragstart", { target: moving, clientY: moving._rect.top + 21, dataTransfer: dt }),
      moving
    );
    h.dnd._updateTabStylesOnDrag(moving, "move");
    // Prime baseClientRects at scrollPos = 0.
    h.dnd.handle_dragover(
      h.makeDragEvent("dragover", { target: tabs[0], clientY: tabs[0]._rect.top + 21, dataTransfer: dt, isTrusted: false })
    );
    // Simulate user scrolling down by 80px (2 rows): tab[2] now sits visually at tabs[0]._rect.top!
    h.arrowScrollbox._scrollPos = 80;
    h.arrowScrollbox.scrollbox.dispatchEvent({ type: "scroll" });
    h.counters.scrollPositionReads = 0;
    h.dnd.handle_dragover(
      h.makeDragEvent("dragover", { target: tabs[2], clientY: tabs[0]._rect.top + 21, dataTransfer: dt, isTrusted: false })
    );
    assert.equal(h.counters.scrollPositionReads, 0, "0 scrollPosition reads after passive scroll update");
    assert.equal(tabs[2].getAttribute("data-tree-drop-target"), "child", "hit-test accurately accounts for scrollDelta=80");
  }
});

test("Verifier regressions: disconnected DataTransfer on rAF/drop flush, dragged tab-group header transform persistence, and sticky TabSelect child-group visibility", () => {
  // 1. Disconnected DataTransfer after dragover returns (real Gecko protected DataTransfer).
  {
    const h = buildTestHarness();
    const t0 = h.createTab({ label: "t0" });
    const t1 = h.createTab({ label: "t1" });
    const t2 = h.createTab({ label: "t2" });
    const t3 = h.createTab({ label: "t3" });
    const dt = h.makeDataTransfer();
    h.dnd.startTabDrag(
      h.makeDragEvent("dragstart", { target: t0, clientY: t0._rect.top + 21, dataTransfer: dt }),
      t0
    );
    h.dnd._updateTabStylesOnDrag(t0, "move");

    let protectedDt = false;
    const origGet = dt.mozGetDataAt.bind(dt);
    const origTypes = dt.mozTypesAt.bind(dt);
    dt.mozGetDataAt = (...a) => {
      if (protectedDt) {
        throw new Error("DataTransfer is protected outside event dispatch");
      }
      return origGet(...a);
    };
    dt.mozTypesAt = (...a) => {
      if (protectedDt) {
        throw new Error("DataTransfer is protected outside event dispatch");
      }
      return origTypes(...a);
    };

    // Leading edge runs synchronously while DT is live and schedules rAF.
    h.dnd.handle_dragover(
      h.makeDragEvent("dragover", { target: t1, clientY: t1._rect.top + 21, dataTransfer: dt, isTrusted: true })
    );
    assert.equal(t1.getAttribute("data-tree-drop-target"), "child");

    // Coalesced dragover over t2 while DT is live; then DT becomes protected before rAF fires!
    h.dnd.handle_dragover(
      h.makeDragEvent("dragover", { target: t2, clientY: t2._rect.top + 21, dataTransfer: dt, isTrusted: true })
    );
    protectedDt = true;
    h.flushNextRaf();
    assert.equal(
      t2.getAttribute("data-tree-drop-target"),
      "child",
      "rAF flush succeeds via _draggedTab even when DataTransfer throws after dispatch"
    );
    assert.equal(t0._dragData.dropElement, t2);

    // Next coalesced dragover over t3 (live during dispatch), then drop arrives with a
    // fresh drop DataTransfer while the earlier dragover snapshot's DataTransfer is protected!
    protectedDt = false;
    const dropDt = h.makeDataTransfer(t0);
    h.dnd.handle_dragover(
      h.makeDragEvent("dragover", { target: t3, clientY: t3._rect.top + 21, dataTransfer: dt, isTrusted: true })
    );
    protectedDt = true;
    h.dnd.handle_drop(
      h.makeDragEvent("drop", { target: t3, clientY: t3._rect.top + 21, dataTransfer: dropDt, isTrusted: true })
    );
    assert.equal(
      h.TreeTabsService.getParent(t0)?.label,
      "t3",
      "handle_drop #flushPendingDragOver succeeds when queued dragover's DataTransfer is protected"
    );
  }

  // 2. Dragged <tab-group> header (elementToMove(label) !== label) keeps its transform across rows
  //    in both non-stationary and stationary strip modes!
  for (const stationaryStrip of [false, true]) {
    const h = buildTestHarness({ stationaryStrip });
    const headerTop = h.getCursorY() + 6.67;
    h.setCursorY(headerTop + 30.7);
    const gm0 = h.createTab({ label: "gm0" });
    const grp = h.createGroup({
      label: "DragMe",
      noncontiguous: false,
      collapsed: true,
      members: [gm0],
      headerY: headerTop,
      headerHeight: 24,
    });
    const t1 = h.createTab({ label: "t1" });
    const t2 = h.createTab({ label: "t2" });
    const dt = h.makeDataTransfer();
    h.dnd.startTabDrag(
      h.makeDragEvent("dragstart", {
        target: grp.labelElement,
        clientY: headerTop + 12,
        dataTransfer: dt,
      }),
      grp.labelElement
    );
    h.dnd._updateTabStylesOnDrag(grp.labelElement, "move");

    // Drag group header down past t1 and t2 -> dropElement / newDropElementIndex changes.
    h.dnd.handle_dragover(
      h.makeDragEvent("dragover", {
        target: t1,
        clientY: t1._rect.bottom - 2,
        dataTransfer: dt,
        isTrusted: false,
      })
    );
    assert.ok(
      grp.labelContainerElement.style.transform.startsWith("translateY(") &&
        grp.labelContainerElement.style.transform !== "translateY(0px)",
      `stationary=${stationaryStrip}: dragged group header retains non-zero transform after row change (got "${grp.labelContainerElement.style.transform}")`
    );

    h.dnd.handle_dragover(
      h.makeDragEvent("dragover", {
        target: t2,
        clientY: t2._rect.bottom - 2,
        dataTransfer: dt,
        isTrusted: false,
      })
    );
    assert.ok(
      grp.labelContainerElement.style.transform.startsWith("translateY(") &&
        grp.labelContainerElement.style.transform !== "translateY(0px)",
      `stationary=${stationaryStrip}: dragged group header still retains transform on subsequent row change`
    );

    h.dnd.finishAnimateTabMove();
    assert.equal(
      grp.labelContainerElement.style.transform,
      "",
      `stationary=${stationaryStrip}: finishAnimateTabMove clears group header transform`
    );
  }

  // 3. _updateStickySelectedVisibility syncs data-tree-hidden on tab-groups attached under a candidate tab.
  {
    const h = buildTestHarness({ stickyActiveTab: true });
    const root = h.createTab({ label: "root" });
    const child = h.createTab({ label: "child", parent: root });
    const other = h.createTab({ label: "other" });
    const attachedGrp = h.createGroup({ label: "ChildGrp", noncontiguous: true, members: [] });
    attachedGrp.parentTab = child;
    h.TreeTabsService.collapseSubtree(root);
    child.dataset.treeHidden = "true";
    attachedGrp.toggleAttribute("data-tree-hidden", true);

    // Selecting child unhides child AND its attached group (since child itself is expanded).
    h.uiController._handleTabSelect({
      target: child,
      detail: { previousTab: other },
      isTrusted: false,
    });
    assert.equal(child.dataset.treeHidden, undefined);
    assert.equal(
      attachedGrp.hasAttribute("data-tree-hidden"),
      false,
      "group attached under revealed sticky active tab is unhidden"
    );

    // Selecting away re-hides child AND its attached group.
    h.uiController._handleTabSelect({
      target: other,
      detail: { previousTab: child },
      isTrusted: false,
    });
    assert.equal(child.dataset.treeHidden, "true");
    assert.equal(
      attachedGrp.hasAttribute("data-tree-hidden"),
      true,
      "group attached under re-hidden descendant is re-hidden"
    );
  }
});
