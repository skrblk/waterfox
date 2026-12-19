import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../../../..");
const TABS_JS_PATH = path.join(
  REPO_ROOT,
  "browser/components/tabbrowser/content/tabs.js"
);
const TAB_JS_PATH = path.join(
  REPO_ROOT,
  "browser/components/tabbrowser/content/tab.js"
);

function loadTabClasses() {
  const tabsSrc = fs.readFileSync(TABS_JS_PATH, "utf8");
  const tabSrc = fs.readFileSync(TAB_JS_PATH, "utf8");

  class BaseMozElement {
    constructor() {
      this._attrs = new Map();
      this.style = { setProperty() {}, removeProperty() {} };
    }
    getAttribute(k) {
      return this._attrs.has(k) ? this._attrs.get(k) : null;
    }
    setAttribute(k, v) {
      this._attrs.set(k, String(v));
    }
    removeAttribute(k) {
      this._attrs.delete(k);
    }
    hasAttribute(k) {
      return this._attrs.has(k);
    }
    toggleAttribute(k, force) {
      const next = force === undefined ? !this._attrs.has(k) : Boolean(force);
      if (next) {
        this._attrs.set(k, "");
      } else {
        this._attrs.delete(k);
      }
      return next;
    }
    addEventListener() {}
    dispatchEvent() {}
  }

  const defined = new Map();
  const sandbox = {
    console,
    setTimeout: fn => {
      // keep highlight cleanup passive in unit harness
      return 1;
    },
    clearTimeout() {},
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    MozXULElement: {
      parseXULToFragment: () => ({}),
      insertFTLIfNeeded() {},
    },
    MozElements: {
      BaseControl: BaseMozElement,
      MozTab: BaseMozElement,
      MozTabs: BaseMozElement,
      TabsBase: BaseMozElement,
      MozTabBase: BaseMozElement,
      MozTabbrowserTabBase: BaseMozElement,
    },
    customElements: {
      get: name => {
        if (name === "tabs" || name === "tab") {
          return BaseMozElement;
        }
        return defined.get(name);
      },
      define: (name, ctor) => defined.set(name, ctor),
    },
    Services: {
      prefs: {
        getBoolPref: (_k, d = false) => d,
        getIntPref: (_k, d = 0) => d,
        addObserver() {},
      },
    },
    XPCOMUtils: {
      defineLazyPreferenceGetter() {},
    },
    ChromeUtils: {
      defineESModuleGetters() {},
      importESModule: () => ({}),
    },
    SessionStore: {
      speculativeConnectOnTabHover() {},
    },
    document: {
      getElementById: () => null,
      addEventListener() {},
    },
    window: {
      windowUtils: {
        getBoundsWithoutFlushing: el => el.getBoundingClientRect(),
      },
      promiseDocumentFlushed: fn => Promise.resolve(fn()),
      requestAnimationFrame: cb => cb(),
    },
    gBrowser: {
      pinnedTabCount: 0,
      _initialized: true,
    },
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;

  const ctx = vm.createContext(sandbox);
  vm.runInContext(tabsSrc, ctx, { filename: TABS_JS_PATH });
  vm.runInContext(tabSrc, ctx, { filename: TAB_JS_PATH });

  return {
    MozTabbrowserTabs: defined.get("tabbrowser-tabs"),
    MozTabbrowserTab: defined.get("tabbrowser-tab"),
    sandbox,
  };
}

function makeScrollbox({
  overflowing = true,
  scrollTopMax = 500,
  scrollLeftMax = 0,
  rect = { top: 100, bottom: 500, left: 0, right: 240, width: 240, height: 400 },
  smoothScroll = true,
} = {}) {
  const ensured = [];
  const scrolledBy = [];
  const innerScrollbox = {
    scrollTopMax,
    scrollLeftMax,
    getBoundingClientRect: () => rect,
  };
  const arrowScrollbox = {
    overflowing,
    smoothScroll,
    scrollbox: innerScrollbox,
    scrollClientRect: rect,
    ensureElementIsVisible(el, instant) {
      ensured.push({ el, instant });
    },
    scrollByPixels(px) {
      scrolledBy.push(px);
    },
    _ensured: ensured,
    _scrolledBy: scrolledBy,
    _attrs: new Map(),
    hasAttribute(k) {
      return this._attrs.has(k);
    },
    toggleAttribute(k, v) {
      if (v) this._attrs.set(k, "");
      else this._attrs.delete(k);
    },
    removeAttribute(k) {
      this._attrs.delete(k);
    },
  };
  return arrowScrollbox;
}

function makeTab(MozTabbrowserTab, {
  pinned = false,
  sticky = false,
  selected = false,
  visible = true,
  rect = { top: 120, bottom: 156, left: 0, right: 240, width: 240, height: 36 },
  arrowScrollbox,
  container,
} = {}) {
  const tab = new MozTabbrowserTab();
  Object.defineProperty(tab, "pinned", { get: () => pinned, configurable: true });
  Object.defineProperty(tab, "selected", { get: () => selected, configurable: true });
  Object.defineProperty(tab, "visible", { get: () => visible, configurable: true });
  tab.isConnected = true;
  if (sticky) {
    tab.setAttribute("data-tree-sticky", "true");
  }
  tab.getBoundingClientRect = () => rect;
  tab.closest = sel => (sel === "arrowscrollbox" ? arrowScrollbox : null);
  Object.defineProperty(tab, "container", { get: () => container, configurable: true });
  tab.linkedPanel = "panel-1";
  tab.linkedBrowser = { unselectedTabHover() {} };
  return tab;
}

test("pinned tabs that fit in #pinned-tabs-container do not invoke scrollIntoView on select or hover", () => {
  const { MozTabbrowserTabs, MozTabbrowserTab } = loadTabClasses();
  const container = new MozTabbrowserTabs();
  container.setAttribute("orient", "vertical");

  // Simulate #pinned-tabs-container transiently flagged overflowing despite fitting (maxScroll=0)
  const pinnedBox = makeScrollbox({
    overflowing: true,
    scrollTopMax: 0,
    rect: { top: 40, bottom: 112, left: 0, right: 240, width: 240, height: 72 },
  });
  const pinnedTab = makeTab(MozTabbrowserTab, {
    pinned: true,
    selected: true,
    rect: { top: 40, bottom: 76, left: 0, right: 48, width: 48, height: 36 },
    arrowScrollbox: pinnedBox,
    container,
  });
  Object.defineProperty(container, "selectedItem", { get: () => pinnedTab });

  container._handleTabSelect(false);
  assert.equal(pinnedBox._ensured.length, 0, "non-overflowing pinned tab must not scroll");

  // Hovering a selected pinned tab must also not scroll
  pinnedTab._mouseenter();
  assert.equal(pinnedBox._ensured.length, 0, "hovering selected pinned tab must not scroll");
});

test("genuinely overflowing off-screen pinned tab still scrolls into view on select", () => {
  const { MozTabbrowserTabs, MozTabbrowserTab } = loadTabClasses();
  const container = new MozTabbrowserTabs();
  container.setAttribute("orient", "vertical");

  const pinnedBox = makeScrollbox({
    overflowing: true,
    scrollTopMax: 120,
    rect: { top: 40, bottom: 112, left: 0, right: 240, width: 240, height: 72 },
  });
  const offscreenPinnedTab = makeTab(MozTabbrowserTab, {
    pinned: true,
    selected: true,
    rect: { top: 160, bottom: 196, left: 0, right: 48, width: 48, height: 36 },
    arrowScrollbox: pinnedBox,
    container,
  });
  Object.defineProperty(container, "selectedItem", { get: () => offscreenPinnedTab });

  container._handleTabSelect(false);
  assert.equal(pinnedBox._ensured.length, 1, "off-screen pinned tab in overflowing container still scrolls");
});

test("sticky Tree Tabs already visible in viewport do not yank main strip on select or hover", () => {
  const { MozTabbrowserTabs, MozTabbrowserTab } = loadTabClasses();
  const container = new MozTabbrowserTabs();
  container.setAttribute("orient", "vertical");

  const mainBox = makeScrollbox({
    overflowing: true,
    scrollTopMax: 8000,
    rect: { top: 100, bottom: 700, left: 0, right: 240, width: 240, height: 600 },
  });
  const stickyTab = makeTab(MozTabbrowserTab, {
    pinned: false,
    sticky: true,
    selected: true,
    rect: { top: 100, bottom: 136, left: 0, right: 240, width: 240, height: 36 },
    arrowScrollbox: mainBox,
    container,
  });
  Object.defineProperty(container, "selectedItem", { get: () => stickyTab });

  container._handleTabSelect(false);
  assert.equal(mainBox._ensured.length, 0, "sticky tab already visible must not call scrollIntoView");

  stickyTab._mouseenter();
  assert.equal(mainBox._ensured.length, 0, "hovering selected sticky tab must not yank strip");
});

test("normal off-screen unpinned tab still scrolls into view on select", () => {
  const { MozTabbrowserTabs, MozTabbrowserTab } = loadTabClasses();
  const container = new MozTabbrowserTabs();
  container.setAttribute("orient", "vertical");

  const mainBox = makeScrollbox({
    overflowing: true,
    scrollTopMax: 8000,
    rect: { top: 100, bottom: 700, left: 0, right: 240, width: 240, height: 600 },
  });
  const normalOffscreen = makeTab(MozTabbrowserTab, {
    pinned: false,
    sticky: false,
    selected: true,
    rect: { top: 920, bottom: 956, left: 0, right: 240, width: 240, height: 36 },
    arrowScrollbox: mainBox,
    container,
  });
  Object.defineProperty(container, "selectedItem", { get: () => normalOffscreen });

  container._handleTabSelect(false);
  assert.equal(mainBox._ensured.length, 1, "off-screen normal tab still calls ensureElementIsVisible");
});

test("_notifyBackgroundTab does not scroll main unpinned strip when selected tab is pinned", async () => {
  const { MozTabbrowserTabs, MozTabbrowserTab } = loadTabClasses();
  const container = new MozTabbrowserTabs();
  container.setAttribute("orient", "vertical");
  container.setAttribute("overflow", "true");

  const pinnedBox = makeScrollbox({
    overflowing: false,
    scrollTopMax: 0,
    rect: { top: 40, bottom: 112, left: 0, right: 240, width: 240, height: 72 },
  });
  const mainBox = makeScrollbox({
    overflowing: true,
    scrollTopMax: 8000,
    rect: { top: 120, bottom: 720, left: 0, right: 240, width: 240, height: 600 },
  });
  container.arrowScrollbox = mainBox;
  container._animateElement = mainBox;

  const selectedPinned = makeTab(MozTabbrowserTab, {
    pinned: true,
    selected: true,
    rect: { top: 40, bottom: 76, left: 0, right: 48, width: 48, height: 36 },
    arrowScrollbox: pinnedBox,
    container,
  });
  const bgTab = makeTab(MozTabbrowserTab, {
    pinned: false,
    selected: false,
    rect: { top: 1500, bottom: 1536, left: 0, right: 240, width: 240, height: 36 },
    arrowScrollbox: mainBox,
    container,
  });
  Object.defineProperty(container, "selectedItem", { get: () => selectedPinned });

  container._notifyBackgroundTab(bgTab);
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(mainBox._ensured.length, 0, "must not scroll unpinned strip when active tab is pinned");
  assert.equal(mainBox._scrolledBy.length, 0, "must not scrollByPixels when active tab is pinned");
  assert.equal(mainBox.hasAttribute("highlight"), true, "still highlights scroll indicator");
});
