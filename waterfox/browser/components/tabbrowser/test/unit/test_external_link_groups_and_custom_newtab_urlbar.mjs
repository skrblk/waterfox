import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";

const REPO_ROOT = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  "../../../../../../"
);

function extractMethod(source, start, indent = "    ") {
  const marker = "\n" + indent + start;
  const i = source.indexOf(marker);
  if (i < 0 || source.lastIndexOf(marker) !== i) {
    throw new Error(`Could not locate method ${start}`);
  }
  // Walk to the matching closing brace of the method body, skipping destructured
  // parameter blocks in the signature.
  let parenDepth = 0;
  let sawParams = false;
  let bodyStart = -1;
  for (let k = i + 1; k < source.length; k++) {
    const ch = source[k];
    if (ch === "(") {
      parenDepth++;
      sawParams = true;
    } else if (ch === ")") {
      parenDepth--;
    } else if (ch === "{" && sawParams && parenDepth === 0) {
      bodyStart = k;
      break;
    }
  }
  if (bodyStart < 0) {
    throw new Error(`Could not locate body start for ${start}`);
  }
  const closePattern = new RegExp(`\\n${indent}\\},?(?=\\n)`);
  const rest = source.slice(bodyStart);
  const match = closePattern.exec(rest);
  if (!match) {
    throw new Error(`Could not locate body end for ${start}`);
  }
  return source.slice(i + 1, bodyStart + match.index + match[0].length);
}

// ---------------------------------------------------------------------------
// Issue #4578 harness: real addAdjacentTab, #insertTabAtIndex, TabGroupPolicy,
// TreeTabsService, and TabGrouping extracted from source.
// ---------------------------------------------------------------------------
function buildExternalGroupHarness({
  treeEnabled = false,
  autoAttach = 1,
  insertAfterCurrent = false,
  insertAfterCurrentExceptPinned = true,
  autoGroupNewTabs = false,
} = {}) {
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
  const svcSource = readFileSync(
    path.join(
      REPO_ROOT,
      "waterfox/browser/components/tabbrowser/TreeTabsService.sys.mjs"
    ),
    "utf8"
  ).replace(/^export const TreeTabsService/m, "const TreeTabsService");
  const policySource = readFileSync(
    path.join(
      REPO_ROOT,
      "waterfox/browser/components/tabbrowser/TabGroupPolicy.sys.mjs"
    ),
    "utf8"
  ).replace(/^export const TabGroupPolicy/m, "const TabGroupPolicy");
  const groupingSource =
    "const TabGrouping = (() => {\n" +
    readFileSync(
      path.join(
        REPO_ROOT,
        "waterfox/browser/components/tabgrouping/TabGrouping.sys.mjs"
      ),
      "utf8"
    ).replace(/^export const TabGrouping/m, "const TabGrouping") +
    "\nreturn TabGrouping;\n})();";

  const customTabValues = new WeakMap();
  const prefs = {
    "browser.tabs.verticalTabs.tree.enabled": treeEnabled,
    "browser.tabs.verticalTabs.tree.autoAttach": autoAttach,
    "browser.tabs.insertAfterCurrent": insertAfterCurrent,
    "browser.tabs.insertAfterCurrentExceptPinned":
      insertAfterCurrentExceptPinned,
    "browser.tabs.insertRelatedAfterCurrent": true,
    "browser.tabs.autoGroupNewTabs": autoGroupNewTabs,
    "browser.tabs.autoGroupNewTabs.placement": "after",
    "browser.tabs.autoGroupNewTabs.delayEnabled": false,
  };

  const scriptSrc = [
    policySource,
    svcSource,
    groupingSource,
    "const tree = TreeTabsService; lazy.TreeTabsService = tree;",
    "const isTab = t => t instanceof Tab;",
    "const isTabGroup = t => !!t?.wrapper;",
    "const isSplitViewWrapper = t => !!t?.isSplitView;",
    "const FirefoxViewHandler = { tab: null };",
    "const TabBarVisibility = { update() {} };",
    "const isBlankPageURL = u => !u || u === 'about:blank' || u === 'about:newtab';",
    "class Browser {",
    "  #lastRelatedTabMap = new Map();",
    "  pinnedTabCount = 0;",
    "  TreeTabsService = tree;",
    "  TabGroupPolicy = TabGroupPolicy;",
    "  isTab(t) { return isTab(t); }",
    "  isTabGroup(t) { return isTabGroup(t); }",
    "  isTabGroupLabel(t) { return !!t?.isGroupLabel; }",
    "  isSplitViewWrapper(t) { return isSplitViewWrapper(t); }",
    "  _updateTabsAfterInsert() {",
    "    this.tabs.forEach((t, i) => { t._tPos = i; });",
    "    this.pinnedTabCount = this.tabs.filter(t => t.pinned).length;",
    "  }",
    "  addTab(uriString, options = {}) {",
    "    const t = new Tab(options._name || uriString);",
    "    t.pinned = !!options.pinned;",
    "    t.openerTab = options.openerTab || null;",
    "    this.#insertTabAtIndex(t, {",
    "      tabIndex: options.tabIndex,",
    "      elementIndex: options.elementIndex,",
    "      ownerTab: options.ownerTab,",
    "      openerTab: options.openerTab,",
    "      pinned: options.pinned,",
    "      bulkOrderedOpen: options.bulkOrderedOpen,",
    "      tabGroup: options.tabGroup,",
    "      uriString: options.policyURL ?? uriString,",
    "      loadedURIString: uriString,",
    "      hasExplicitPolicyURL: Boolean(options.policyURL),",
    "      fromExternal: options.fromExternal,",
    "      skipGroupPolicy: options.preserveGroupMembership,",
    "    });",
    "    this.tabContainer._dispatch('TabOpen', { target: t, detail: { fromExternal: options.fromExternal } });",
    "    if (this.TreeTabsService.enabled) {",
    "      this.TreeTabsService.onTabOpened(t, {",
    "        opener: t.openerTab,",
    "        currentTab: this.selectedTab,",
    "        url: uriString,",
    "        fromExternal: options.fromExternal,",
    "      });",
    "    }",
    "    if (!options.inBackground) {",
    "      this.selectedTab = t;",
    "      this.tabContainer._dispatch('TabSelect', { target: t });",
    "    }",
    "    return t;",
    "  }",
    "  moveTabToExistingGroup(tab, group) {",
    "    if (tab.group === group) return;",
    "    if (group.noncontiguous) {",
    "      group._addLogicalTabs([tab]);",
    "    } else {",
    "      group.appendChild(tab);",
    "    }",
    "    this._updateTabsAfterInsert();",
    "  }",
    "  moveTabAfter(tab, target) {",
    "    const idx = this.tabs.indexOf(tab);",
    "    if (idx >= 0) this.tabs.splice(idx, 1);",
    "    const targetIdx = this.tabs.indexOf(target);",
    "    this.tabs.splice(targetIdx + 1, 0, tab);",
    "    this._updateTabsAfterInsert();",
    "  }",
    "  ungroupTab(tab) {",
    "    const g = tab.group;",
    "    if (!g) return;",
    "    g.tabs = g.tabs.filter(t => t !== tab);",
    "    tab.group = null;",
    "  }",
    extractMethod(tbSource, "addAdjacentTab("),
    extractMethod(tbSource, "#insertTabAtIndex("),
    "}",
    "class Strip {",
    "  #dragAndDropElements = null;",
    "  #mustUpdateTabMinHeight = false;",
    "  verticalMode = true;",
    "  _listeners = new Map();",
    "  pinnedTabsContainer = { children: [], insertBefore(tab, ref) { tab.container.insertBefore(tab, ref); } };",
    "  addEventListener(type, fn) {",
    "    if (!this._listeners.has(type)) this._listeners.set(type, []);",
    "    this._listeners.get(type).push(fn);",
    "  }",
    "  _dispatch(type, event) {",
    "    for (const fn of this._listeners.get(type) || []) fn(event);",
    "  }",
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
    "  get selected() { return window.gBrowser.selectedTab === this; }",
    "  hasAttribute(name) { return this._attrs.has(name); }",
    "  getAttribute(name) { return this._attrs.get(name) ?? null; }",
    "  setAttribute(name, v) { this._attrs.set(name, String(v)); }",
    "  removeAttribute(name) { this._attrs.delete(name); }",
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
    "function makeSplitView(tabs) {",
    "  const sv = {",
    "    isSplitView: true,",
    "    tabs: [...tabs],",
    "    get group() { return this.tabs[0]?.group ?? null; },",
    "    get nextElementSibling() {",
    "      const last = this.tabs.at(-1);",
    "      return last ? window.gBrowser.tabs[last._tPos + 1] || null : null;",
    "    },",
    "    closest(name) { return this.tabs[0]?.closest(name) ?? null; },",
    "    before(tab) { this.tabs[0].before(tab); },",
    "  };",
    "  for (const t of tabs) t.splitview = sv;",
    "  return sv;",
    "}",
    "function makeGroup(id, members, { noncontiguous = false, collapsed = false, strict = false, allowlist = [], blocklist = [] } = {}) {",
    "  const g = {",
    "    id, wrapper: true, visible: true, collapsed, noncontiguous, strict, allowlist, blocklist,",
    "    labelElement: { isGroupLabel: true, closest(n) { return n === 'tab-group' && !g.noncontiguous ? g : null; } },",
    "    tabs: [...members],",
    "    get subtreeTabs() { return [...this.tabs]; },",
    "    get subtreeGroups() { return [this]; },",
    "    get tabsAndSplitViews() { return [...this.tabs]; },",
    "    isTabVisibleInGroup(t) { return !this.collapsed || t.selected; },",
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
    "({ tree, TabGroupPolicy, TabGrouping, Browser, Strip, Tab, makeGroup, makeSplitView, FirefoxViewHandler })",
  ].join("\n");

  const winListeners = new Map();
  const windowObj = {
    docShell: { outerWindowID: 1 },
    isBlankPageURL: u => !u || u === "about:blank" || u === "about:newtab",
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    _dispatch(type, event) {
      for (const fn of winListeners.get(type) || []) fn(event);
    },
  };
  const sessionStore = {
    setCustomTabValue(tab, key, val) {
      if (!customTabValues.has(tab)) customTabValues.set(tab, new Map());
      customTabValues.get(tab).set(key, String(val));
    },
    getCustomTabValue(tab, key) {
      return customTabValues.get(tab)?.get(key) || "";
    },
  };
  const ctx = vm.createContext({
    URL,
    window: windowObj,
    lazy: {},
    SessionStore: sessionStore,
    console: {
      ...console,
      createInstance: () => ({ debug() {}, info() {}, warn() {}, error() {} }),
    },
    Services: {
      prefs: {
        getBoolPref(key, fb) {
          return key in prefs ? Boolean(prefs[key]) : fb;
        },
        getIntPref(key, fb) {
          return key in prefs ? Number(prefs[key]) : fb;
        },
        getStringPref(key, fb) {
          return key in prefs ? String(prefs[key]) : fb;
        },
        addObserver() {},
      },
      obs: { notifyObservers() {}, addObserver() {}, removeObserver() {} },
    },
    ChromeUtils: {
      defineESModuleGetters(o) {
        o.TabIsolation = { canShareTree: () => true };
        o.TreeTabsStore = {};
        o.TreeTabsGroups = {};
        o.SessionStore = sessionStore;
        o.setTimeout = setTimeout;
        o.clearTimeout = clearTimeout;
      },
      defineLazyGetter(o, prop, fn) {
        o[prop] = fn();
      },
    },
  });

  const env = new vm.Script(scriptSrc, {
    filename: "external-group-harness.js",
  }).runInContext(ctx);
  const browser = (windowObj.gBrowser = new env.Browser());
  const strip = (browser.tabContainer = new env.Strip());
  const end = {
    before(t) {
      const idx = browser.tabs.indexOf(t);
      if (idx >= 0) browser.tabs.splice(idx, 1);
      browser.tabs.push(t);
    },
  };
  strip.arrowScrollbox = {
    get children() {
      const nodes = [];
      const seenGroups = new Set();
      for (const t of browser.tabs) {
        if (t.pinned) continue;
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
  return {
    ...env,
    window: windowObj,
    browser,
    strip,
    prefs,
    sessionStore,
  };
}

// ---------------------------------------------------------------------------
// Issue #4609 harness: real TabFeatures._initNewTabFocus and real UrlbarInput
// selection/setURI/event handlers extracted from source.
// ---------------------------------------------------------------------------
function buildCustomNewTabUrlbarHarness({
  customURL = "https://www.google.com/",
  trimURLs = true,
  trimHttps = true,
} = {}) {
  const urlbarSource = readFileSync(
    path.join(REPO_ROOT, "browser/components/urlbar/content/UrlbarInput.mjs"),
    "utf8"
  );
  const tabFeaturesSource = readFileSync(
    path.join(
      REPO_ROOT,
      "waterfox/browser/components/tabfeatures/TabFeatures.sys.mjs"
    ),
    "utf8"
  );

  const methodNames = [
    "#clearCustomNewTabState(",
    "saveSelectionStateForBrowser(",
    "restoreSelectionStateForBrowser(",
    "setURI(",
    "handleRevert(",
    "_on_blur(",
    "_on_mousedown(",
    "_on_input(",
  ];
  const extractedUrlbarMethods = methodNames
    .map(name => extractMethod(urlbarSource, name, "  "))
    .join("\n");
  const initNewTabFocusMethod = extractMethod(
    tabFeaturesSource,
    "_initNewTabFocus(",
    "  "
  );

  const scriptSrc = [
    "class MockURI {",
    "  constructor(spec) {",
    "    this.spec = spec;",
    "    const parsed = new URL(spec);",
    "    this.prePath = parsed.origin;",
    "    this.filePath = parsed.pathname;",
    "    this.displaySpec = spec;",
    "  }",
    "}",
    "const BrowserUIUtils = {",
    "  get trimURLProtocol() { return globalThis.__trimHttps ? 'https://' : 'http://'; },",
    "  trimURL(url) {",
    "    if (!globalThis.__trimURLs) return url;",
    "    let out = url;",
    "    if (out.startsWith(this.trimURLProtocol)) out = out.slice(this.trimURLProtocol.length);",
    "    return out;",
    "  },",
    "  checkEmptyPageOrigin(browser, uri = browser.currentURI) {",
    "    if (browser.hasContentOpener) return false;",
    "    const cp = browser.contentPrincipal;",
    "    if (!cp || cp.spec === 'about:blank') return true;",
    "    // Mirrors BasePrincipal::EqualsURI -> EqualsExceptRef (query differences return false).",
    "    return cp.spec.split('#')[0] === uri.spec.split('#')[0];",
    "  },",
    "};",
    "const lazy = {",
    "  BrowserUIUtils,",
    "  ExtensionUtils: { isExtensionUrl: () => false },",
    "  ExtensionSearchHandler: { hasActiveInputSession: () => false },",
    "  UrlbarPrefs: {",
    "    getScotchBonnetPref: () => false,",
    "    get: () => false,",
    "  },",
    "  UrlbarSearchTermsPersistence: { searchModeMatchesState: () => true },",
    "  UrlbarUtils: { COMPOSITION: { NONE: 0, COMPOSING: 1, CANCELED: 2 }, isPasteEvent: () => false },",
    "  logger: { debug() {} },",
    "};",
    "const Services = {",
    "  io: { createExposableURI: uri => uri },",
    "  obs: { notifyObservers() {} },",
    "};",
    "const losslessDecodeURI = uri => uri.spec;",
    "class CustomEvent {",
    "  constructor(type, init = {}) { this.type = type; this.bubbles = !!init.bubbles; }",
    "}",
    "class MockUrlbarInput {",
    "  #isAddressbar = true;",
    "  #isOpenedPageInBlankTargetLoading = null;",
    "  #preventClickSelectsAll = false;",
    "  #compositionState = 0;",
    "  #compositionClosedPopup = false;",
    "  #compositionHadText = false;",
    "  _browserStates = new WeakMap();",
    "  _untrimmedValue = '';",
    "  _protocolIsTrimmed = false;",
    "  _attrs = new Map();",
    "  focused = false;",
    "  focusedViaMousedown = false;",
    "  valueIsTyped = false;",
    "  searchMode = null;",
    "  _lastValidURLStr = '';",
    "  _autofillPlaceholder = null;",
    "  _resultForCurrentValue = null;",
    "  _inputContainer = {};",
    "  controller = { userSelectionBehavior: 'none', engagementEvent: { record() {} } };",
    "  view = { isOpen: false, autoOpen() {}, close() {}, clear() {}, maybeRollupPopups() {}, removeAccessibleFocus() {} };",
    "  constructor(win) {",
    "    this.window = win;",
    "    const self = this;",
    "    this._inputListeners = new Map();",
    "    this.inputField = {",
    "      value: '',",
    "      selectionStart: 0,",
    "      selectionEnd: 0,",
    "      setSelectionRange(s, e) { this.selectionStart = s; this.selectionEnd = e; },",
    "      addEventListener(type, fn, opts) {",
    "        if (!self._inputListeners.has(type)) self._inputListeners.set(type, []);",
    "        self._inputListeners.get(type).push({ fn, once: !!opts?.once });",
    "      },",
    "      dispatchEvent(evt) {",
    "        const list = (self._inputListeners.get(evt.type) || []).slice();",
    "        for (const entry of list) {",
    "          if (entry.once) {",
    "            const arr = self._inputListeners.get(evt.type);",
    "            const idx = arr.indexOf(entry);",
    "            if (idx >= 0) arr.splice(idx, 1);",
    "          }",
    "          entry.fn(evt);",
    "        }",
    "      },",
    "    };",
    "  }",
    "  get value() { return this.inputField.value; }",
    "  set value(v) { this.inputField.value = v; }",
    "  get untrimmedValue() { return this._untrimmedValue; }",
    "  get selectionStart() { return this.inputField.selectionStart; }",
    "  get selectionEnd() { return this.inputField.selectionEnd; }",
    "  get userTypedValue() { return this.window.gBrowser.selectedBrowser.userTypedValue; }",
    "  set userTypedValue(v) { this.window.gBrowser.selectedBrowser.userTypedValue = v; }",
    "  getBrowserState(browser) {",
    "    if (!this._browserStates.has(browser)) this._browserStates.set(browser, {});",
    "    return this._browserStates.get(browser);",
    "  }",
    "  focus() { this.focused = true; this.setAttribute('focused', 'true'); }",
    "  select() { this.setSelectionRange(0, this.value.length); }",
    "  setSelectionRange(s, e) { this.inputField.setSelectionRange(s, e); }",
    "  setAttribute(k, v) { this._attrs.set(k, String(v)); }",
    "  getAttribute(k) { return this._attrs.get(k) ?? null; }",
    "  removeAttribute(k) { this._attrs.delete(k); }",
    "  toggleAttribute(k, force) { if (force) this.setAttribute(k, ''); else this.removeAttribute(k); }",
    "  hasAttribute(k) { return this._attrs.has(k); }",
    "  formatValue() {}",
    "  _resetSearchState() {}",
    "  _clearActionOverride() {}",
    "  #maybeUntrimUrl() { this.inputField.value = this._untrimmedValue; this._protocolIsTrimmed = false; }",
    "  #handlePersistedSearchTerms() {}",
    "  #canHandleAsBlankPage(spec) { return this.window.isBlankPageURL(spec); }",
    "  _setValue(val, { allowTrim = false, valueIsTyped = false } = {}) {",
    "    this._untrimmedValue = val;",
    "    this._protocolIsTrimmed = false;",
    "    if (allowTrim) {",
    "      const trimmed = lazy.BrowserUIUtils.trimURL(val);",
    "      this._protocolIsTrimmed = val.startsWith(lazy.BrowserUIUtils.trimURLProtocol) && !trimmed.startsWith(lazy.BrowserUIUtils.trimURLProtocol);",
    "      val = trimmed;",
    "    }",
    "    this.valueIsTyped = valueIsTyped;",
    "    this.inputField.value = val;",
    "    return val;",
    "  }",
    "  setPageProxyState(state) { this.setAttribute('pageproxystate', state); if (state === 'valid') this._lastValidURLStr = this.value; }",
    "  startQuery() {}",
    "  _maybeAutofillPlaceholder() { return false; }",
    "  getSearchSource() { return 'urlbar'; }",
    "  restoreSearchModeState() {}",
    "  _updateSearchModeUI() {}",
    "  handleNavigation() {",
    "    if (this.#isAddressbar && this.window.gBrowser?.selectedBrowser) {",
    "      this.#clearCustomNewTabState(this.getBrowserState(this.window.gBrowser.selectedBrowser));",
    "    }",
    "  }",
    "  typeText(str) {",
    "    const cur = this.inputField.value;",
    "    const s = this.inputField.selectionStart;",
    "    const e = this.inputField.selectionEnd;",
    "    this.inputField.value = cur.slice(0, s) + str + cur.slice(e);",
    "    const nextPos = s + str.length;",
    "    this.inputField.setSelectionRange(nextPos, nextPos);",
    "    this._on_input({ inputType: 'insertText', data: str });",
    "  }",
    extractedUrlbarMethods,
    "}",
    "const TabFeatures = {",
    "  _customNewTabURL: globalThis.__customURL,",
    initNewTabFocusMethod,
    "};",
    "({ MockURI, MockUrlbarInput, TabFeatures })",
  ].join("\n");

  const ctx = vm.createContext({
    URL,
    __customURL: customURL,
    __trimURLs: trimURLs,
    __trimHttps: trimHttps,
    console: {
      ...console,
      createInstance: () => ({ debug() {}, info() {}, warn() {}, error() {} }),
    },
  });
  const env = new vm.Script(scriptSrc, {
    filename: "custom-newtab-urlbar-harness.js",
  }).runInContext(ctx);

  const tabContainerListeners = new Map();
  let docHasFocus = true;
  const win = {
    BROWSER_NEW_TAB_URL: customURL,
    browsingContext: { isDocumentPiP: false },
    document: {
      hasFocus: () => docHasFocus,
    },
    setTimeout(fn) {
      fn();
    },
    isBlankPageURL(spec) {
      return (
        spec === "about:blank" ||
        spec === "about:home" ||
        spec === win.BROWSER_NEW_TAB_URL
      );
    },
    isInitialPage(uri) {
      const nonQuery = uri.prePath + uri.filePath;
      return (
        nonQuery === "about:blank" ||
        nonQuery === "about:newtab" ||
        nonQuery === win.BROWSER_NEW_TAB_URL
      );
    },
    gBrowser: {
      selectedBrowser: null,
      get currentURI() {
        return this.selectedBrowser.currentURI;
      },
      getBrowserForTab(tab) {
        return tab.linkedBrowser;
      },
      tabContainer: {
        addEventListener(type, fn) {
          if (!tabContainerListeners.has(type))
            tabContainerListeners.set(type, []);
          tabContainerListeners.get(type).push(fn);
        },
        dispatchTabOpen(tab) {
          for (const fn of tabContainerListeners.get("TabOpen") || []) {
            fn({ target: tab });
          }
        },
      },
    },
  };

  const urlbar = (win.gURLBar = new env.MockUrlbarInput(win));
  env.TabFeatures._initNewTabFocus(win);

  function makeBrowser(initialSpec = "about:blank") {
    const loadListeners = [];
    let contentFocused = false;
    const browser = {
      currentURI: new env.MockURI(initialSpec),
      contentPrincipal: { spec: "about:blank" },
      hasContentOpener: false,
      userTypedValue: null,
      contentWindow: {
        focus() {
          contentFocused = true;
        },
      },
      get contentFocused() {
        return contentFocused;
      },
      addEventListener(type, fn) {
        if (type === "load") loadListeners.push(fn);
      },
      fireLoad() {
        for (const fn of loadListeners.splice(0)) fn();
      },
    };
    return browser;
  }

  function openCustomNewTab({
    initialPolicyURL = win.BROWSER_NEW_TAB_URL,
    focusUrlBar = true,
  } = {}) {
    const browser = makeBrowser("about:blank");
    const tab = {
      linkedBrowser: browser,
      _policyInitialURL: initialPolicyURL,
    };
    if (focusUrlBar) {
      urlbar.getBrowserState(browser).urlbarFocused = true;
    }
    win.gBrowser.tabContainer.dispatchTabOpen(tab);
    return { tab, browser };
  }

  return {
    ...env,
    win,
    urlbar,
    makeBrowser,
    openCustomNewTab,
    setDocHasFocus(v) {
      docHasFocus = v;
    },
  };
}

// ===========================================================================
// Issue #4578 Tests
// ===========================================================================
test("Issue #4578: external link next to active tab stays inside contiguous group at interior, trailing, and group-boundary slots", () => {
  const h = buildExternalGroupHarness();
  const [g1, g2, o1, o2, tail] = ["G1", "G2", "O1", "O2", "T3"].map(
    n => new h.Tab(n)
  );
  h.browser.tabs = [g1, g2, o1, o2, tail];
  h.browser._updateTabsAfterInsert();
  const groupA = h.makeGroup("group-a", [g1, g2]);
  const groupB = h.makeGroup("group-b", [o1, o2]);

  // 1. Active tab is the LAST tab of groupA (directly before groupB).
  h.browser.selectedTab = g2;
  const extTrailing = h.browser.addAdjacentTab(g2, "https://allowed.example/1", {
    fromExternal: true,
    _name: "EXT1",
  });
  assert.equal(extTrailing.group, groupA, "Trailing external link joins active tab's group");
  assert.equal(groupA.noncontiguous, false, "groupA stays contiguous");
  assert.equal(groupB.noncontiguous, false, "Adjacent groupB stays contiguous");
  assert.equal(
    h.browser.tabs.map(t => t.name).join(" "),
    "G1 G2 EXT1 O1 O2 T3"
  );
  assert.equal(
    h.sessionStore.getCustomTabValue(extTrailing, "waterfox-group-inherited"),
    "group-a",
    "External link inherited into active group is marked group-inherited"
  );
  assert.equal(
    extTrailing._initialGroupPolicyState?.group,
    groupA,
    "Initial group policy state is attached for redirect enforcement"
  );

  // 2. Active tab is an INTERIOR tab of groupA (g1 before g2).
  h.browser.selectedTab = g1;
  const extInterior = h.browser.addAdjacentTab(g1, "https://allowed.example/2", {
    fromExternal: true,
    _name: "EXT2",
  });
  assert.equal(extInterior.group, groupA, "Interior external link stays in groupA");
  assert.equal(groupA.noncontiguous, false, "groupA remains contiguous");
  assert.equal(
    h.browser.tabs.map(t => t.name).join(" "),
    "G1 EXT2 G2 EXT1 O1 O2 T3"
  );
  assert.equal(
    extInterior._initialGroupPolicyState?.group,
    groupA,
    "Interior external link also records initial group policy state"
  );
});

test("Issue #4578: external link next to active tab respects TabGroupPolicy blocklists and strict allowlists", () => {
  // Blocklist on non-strict group: interior rejection unwraps in place; trailing rejection stays contiguous.
  const h = buildExternalGroupHarness();
  const [g1, g2, o1, o2] = ["G1", "G2", "O1", "O2"].map(n => new h.Tab(n));
  h.browser.tabs = [g1, g2, o1, o2];
  h.browser._updateTabsAfterInsert();
  const groupA = h.makeGroup("group-a", [g1, g2], {
    strict: false,
    blocklist: ["blocked.example"],
  });
  const groupB = h.makeGroup("group-b", [o1, o2]);

  h.browser.selectedTab = g2;
  const blockedTrailing = h.browser.addAdjacentTab(
    g2,
    "https://sub.blocked.example/path",
    { fromExternal: true, _name: "BLK_END" }
  );
  assert.equal(blockedTrailing.group, null, "Blocked URL stays outside groupA");
  assert.equal(blockedTrailing._rejectedByGroupPolicy, true);
  assert.equal(groupA.noncontiguous, false, "Trailing rejection preserves groupA contiguity");
  assert.equal(groupB.noncontiguous, false, "Trailing rejection preserves groupB contiguity");
  assert.equal(
    h.browser.tabs.map(t => t.name).join(" "),
    "G1 G2 BLK_END O1 O2"
  );

  h.browser.selectedTab = g1;
  const blockedInterior = h.browser.addAdjacentTab(
    g1,
    "https://blocked.example/item",
    { fromExternal: true, _name: "BLK_MID" }
  );
  assert.equal(blockedInterior.group, null, "Blocked interior external link stays ungrouped");
  assert.equal(blockedInterior._rejectedByGroupPolicy, true);
  assert.equal(groupA.noncontiguous, true, "Non-blocking group unwraps in place at interior slot");
  assert.equal(
    h.browser.tabs.map(t => t.name).join(" "),
    "G1 BLK_MID G2 BLK_END O1 O2"
  );

  // Strict allowlist group: allowed URL joins; non-allowlisted URL stays outside.
  const hs = buildExternalGroupHarness();
  const [s1, s2, u1] = ["S1", "S2", "U1"].map(n => new hs.Tab(n));
  hs.browser.tabs = [s1, s2, u1];
  hs.browser._updateTabsAfterInsert();
  const strictGroup = hs.makeGroup("strict-g", [s1, s2], {
    strict: true,
    allowlist: ["docs.example"],
  });

  hs.browser.selectedTab = s2;
  const strictRejected = hs.browser.addAdjacentTab(
    s2,
    "https://other.example/page",
    { fromExternal: true, _name: "DENY" }
  );
  assert.equal(strictRejected.group, null);
  assert.equal(strictRejected._rejectedByGroupPolicy, true);
  assert.equal(strictGroup.noncontiguous, false);

  hs.browser.selectedTab = s2;
  const strictAllowed = hs.browser.addAdjacentTab(
    s2,
    "https://api.docs.example/guide",
    { fromExternal: true, _name: "ALLOW" }
  );
  assert.equal(strictAllowed.group, strictGroup);
  assert.equal(strictGroup.noncontiguous, false);
  assert.equal(
    hs.browser.tabs.map(t => t.name).join(" "),
    "S1 S2 ALLOW DENY U1"
  );
});

test("Issue #4578: noncontiguous groups, collapsed groups, split views, pinned/ungrouped anchors, insertAfterCurrent, and TreeTabs autoAttach=2", () => {
  // 1. Noncontiguous group [G1, U1, G2]: external link next to G1 joins G logically in place.
  const hn = buildExternalGroupHarness();
  const [g1, u1, g2] = ["G1", "U1", "G2"].map(n => new hn.Tab(n));
  hn.browser.tabs = [g1, u1, g2];
  hn.browser._updateTabsAfterInsert();
  const scattered = hn.makeGroup("scattered", [g1, g2], { noncontiguous: true });
  hn.browser.selectedTab = g1;
  const extScattered = hn.browser.addAdjacentTab(g1, "https://ok.example/a", {
    fromExternal: true,
    _name: "EXT_SCAT",
  });
  assert.equal(extScattered.group, scattered);
  assert.equal(hn.browser.tabs.map(t => t.name).join(" "), "G1 EXT_SCAT U1 G2");

  // 2. Collapsed group expands when admitted external link joins it.
  const hc = buildExternalGroupHarness();
  const [c1, c2, afterC] = ["C1", "C2", "T"].map(n => new hc.Tab(n));
  hc.browser.tabs = [c1, c2, afterC];
  hc.browser._updateTabsAfterInsert();
  const collapsedGroup = hc.makeGroup("col", [c1, c2], { collapsed: true });
  hc.browser.selectedTab = c1;
  const extCol = hc.browser.addAdjacentTab(c1, "https://ok.example/c", {
    fromExternal: true,
    _name: "EXT_C",
  });
  assert.equal(extCol.group, collapsedGroup);
  assert.equal(collapsedGroup.collapsed, false, "Collapsed group expands when external link joins");

  // 3. Split view inside group + pinned tab + ungrouped tab before group + explicit tabGroup: null opt-out.
  const hs = buildExternalGroupHarness();
  const [p1, u0, sv1, sv2, afterSv] = ["P1", "U0", "SV1", "SV2", "T"].map(
    n => new hs.Tab(n)
  );
  p1.pinned = true;
  hs.browser.tabs = [p1, u0, sv1, sv2, afterSv];
  hs.browser._updateTabsAfterInsert();
  hs.makeSplitView([sv1, sv2]);
  const svGroup = hs.makeGroup("svg", [sv1, sv2], {
    blocklist: ["nope.example"],
  });

  // First pane of splitview -> blocked external link lands right after SV2 outside svGroup without unwrapping.
  hs.browser.selectedTab = sv1;
  const svBlocked = hs.browser.addAdjacentTab(sv1, "https://nope.example/x", {
    fromExternal: true,
    _name: "SV_BLK",
  });
  assert.equal(svBlocked.group, null);
  assert.equal(svGroup.noncontiguous, false);
  assert.equal(
    hs.browser.tabs.map(t => t.name).join(" "),
    "P1 U0 SV1 SV2 SV_BLK T"
  );

  // Admitted external link from SV1 lands right after SV2 inside svGroup.
  hs.browser.selectedTab = sv1;
  const svOk = hs.browser.addAdjacentTab(sv1, "https://yes.example/x", {
    fromExternal: true,
    _name: "SV_OK",
  });
  assert.equal(svOk.group, svGroup);
  assert.equal(svGroup.noncontiguous, false);
  assert.equal(
    hs.browser.tabs.map(t => t.name).join(" "),
    "P1 U0 SV1 SV2 SV_OK SV_BLK T"
  );

  // Pinned active tab -> opens as first unpinned tab, ungrouped.
  hs.browser.selectedTab = p1;
  const fromPinned = hs.browser.addAdjacentTab(p1, "https://yes.example/p", {
    fromExternal: true,
    _name: "FROM_PIN",
  });
  assert.equal(fromPinned.group, null);
  assert.equal(fromPinned._tPos, 1);

  // Ungrouped active tab right before svGroup -> stays ungrouped before svGroup.
  hs.browser.selectedTab = u0;
  const fromUngrouped = hs.browser.addAdjacentTab(u0, "https://yes.example/u", {
    fromExternal: true,
    _name: "FROM_U",
  });
  assert.equal(fromUngrouped.group, null);
  assert.equal(svGroup.noncontiguous, false);

  // Explicit tabGroup: null opt-out on interior grouped tab stays ungrouped.
  hs.browser.selectedTab = sv2;
  const optOut = hs.browser.addAdjacentTab(sv2, "https://yes.example/optout", {
    fromExternal: true,
    tabGroup: null,
    _name: "OPTOUT",
  });
  assert.equal(optOut.group, null);

  // 4. insertAfterCurrent = true without override.external=7 (direct addTab with fromExternal).
  const hi = buildExternalGroupHarness({ insertAfterCurrent: true });
  const [i1, i2, i3] = ["I1", "I2", "I3"].map(n => new hi.Tab(n));
  hi.browser.tabs = [i1, i2, i3];
  hi.browser._updateTabsAfterInsert();
  const ig = hi.makeGroup("ig", [i1, i2], { blocklist: ["bad.example"] });
  hi.browser.selectedTab = i2;
  const iacOk = hi.browser.addTab("https://good.example/", {
    fromExternal: true,
    _name: "IAC_OK",
  });
  assert.equal(iacOk.group, ig);
  hi.browser.selectedTab = i2;
  const iacBad = hi.browser.addTab("https://bad.example/", {
    fromExternal: true,
    _name: "IAC_BAD",
  });
  assert.equal(iacBad.group, null);
  assert.equal(iacBad._rejectedByGroupPolicy, true);

  // 5. TreeTabs enabled with autoAttach=2 (matching issue #4578 user config) + subtree under G1.
  const ht = buildExternalGroupHarness({
    treeEnabled: true,
    autoAttach: 2,
    insertAfterCurrent: true,
  });
  const [tg1, tc1, tg2, tx] = ["G1", "C1", "G2", "X"].map(n => new ht.Tab(n));
  ht.browser.tabs = [tg1, tc1, tg2, tx];
  ht.browser._updateTabsAfterInsert();
  ht.tree.init(ht.window);
  assert.ok(ht.tree.attachTab(tc1, tg1));
  const tg = ht.makeGroup("tg", [tg1, tc1, tg2]);
  ht.browser.selectedTab = tg1;
  const extTree = ht.browser.addAdjacentTab(tg1, "https://ok.example/tree", {
    fromExternal: true,
    _name: "EXT_T",
  });
  assert.equal(extTree.group, tg, "External link stays in active tab's group with TreeTabs autoAttach=2");
  assert.equal(
    ht.browser.tabs.map(t => t.name).join(" "),
    "G1 C1 EXT_T G2 X",
    "External link lands after G1's child C1 without splitting G1 from C1"
  );
});

test("Issue #4578: TabGrouping collapse state does not ungroup tabs in other expanded groups or when autoGroupNewTabs is off", () => {
  // Case A: autoGroupNewTabs = false (default) — collapsing groupA must never ungroup tabs opened in groupB.
  const hOff = buildExternalGroupHarness({ autoGroupNewTabs: false });
  const [a1, b1] = ["A1", "B1"].map(n => new hOff.Tab(n));
  hOff.browser.tabs = [a1, b1];
  hOff.browser._updateTabsAfterInsert();
  const groupA = hOff.makeGroup("ga", [a1]);
  const groupB = hOff.makeGroup("gb", [b1]);
  hOff.TabGrouping._suspended = false;
  hOff.TabGrouping.onWindowOpened(hOff.window);

  groupA.collapsed = true;
  hOff.window._dispatch("TabGroupCollapse", { target: groupA });
  hOff.browser.selectedTab = b1;
  const extB = hOff.browser.addAdjacentTab(b1, "https://ok.example/b", {
    fromExternal: true,
    _name: "EXT_B",
  });
  assert.equal(extB.group, groupB, "Disabled TabGrouping never strips groupB after groupA collapsed");

  // Case B: autoGroupNewTabs = true — collapsing groupA does not strip/block expanded groupB.
  const hOn = buildExternalGroupHarness({ autoGroupNewTabs: true });
  const [a2, b2] = ["A2", "B2"].map(n => new hOn.Tab(n));
  hOn.browser.tabs = [a2, b2];
  hOn.browser._updateTabsAfterInsert();
  const gA = hOn.makeGroup("ga2", [a2]);
  const gB = hOn.makeGroup("gb2", [b2]);
  hOn.TabGrouping._suspended = false;
  hOn.TabGrouping.onWindowOpened(hOn.window);

  gA.collapsed = true;
  hOn.window._dispatch("TabGroupCollapse", { target: gA });
  hOn.browser.selectedTab = b2;
  hOn.TabGrouping._onTabActivated(b2);
  const extB2 = hOn.browser.addAdjacentTab(b2, "https://ok.example/b2", {
    fromExternal: true,
    _name: "EXT_B2",
  });
  assert.equal(extB2.group, gB, "Collapsing groupA does not strip external link opened inside expanded groupB");

  // Meanwhile, opening a plain tab after collapsing gA while gA is source still stays outside collapsed gA.
  gA.collapsed = true;
  hOn.window._dispatch("TabGroupCollapse", { target: gA });
  hOn.browser.selectedTab = a2;
  hOn.TabGrouping._onTabActivated(a2);
  const plainFromCollapsed = hOn.browser.addTab("https://ok.example/from-col", {
    inBackground: true,
    _name: "PLAIN_COL",
  });
  assert.equal(plainFromCollapsed.group, null, "Plain new tab is not pulled into a collapsed group");
});

// ===========================================================================
// Issue #4609 Tests
// ===========================================================================
test("Issue #4609: custom New Tab URL stays empty on clean canonical load, and selects full URL on ?zx= replaceState (trimmed & untrimmed)", () => {
  for (const trimURLs of [true, false]) {
    const h = buildCustomNewTabUrlbarHarness({
      customURL: "https://www.google.com/",
      trimURLs,
      trimHttps: true,
    });
    const { browser } = h.openCustomNewTab();
    h.win.gBrowser.selectedBrowser = browser;

    // 1. Initial tab switch to canonical URL (no query yet): stays empty, focused at (0, 0).
    browser.currentURI = new h.MockURI("https://www.google.com/");
    browser.contentPrincipal = { spec: "https://www.google.com/" };
    h.urlbar.setURI({ uri: browser.currentURI, dueToTabSwitch: true });
    h.urlbar.restoreSelectionStateForBrowser(browser);
    assert.equal(h.urlbar.focused, true);
    assert.equal(h.urlbar.value, "");
    assert.equal(h.urlbar.selectionStart, 0);
    assert.equal(h.urlbar.selectionEnd, 0);

    // 2. Google appends ?zx=... via history.replaceState (same-document): full URL is selected.
    browser.currentURI = new h.MockURI(
      "https://www.google.com/?zx=1795638186978"
    );
    h.urlbar.setURI({ uri: browser.currentURI, isSameDocument: true });
    const expectedShown = trimURLs
      ? "www.google.com/?zx=1795638186978"
      : "https://www.google.com/?zx=1795638186978";
    assert.equal(h.urlbar.value, expectedShown);
    assert.equal(h.urlbar.selectionStart, 0, `trimURLs=${trimURLs}: selectionStart is 0`);
    assert.equal(
      h.urlbar.selectionEnd,
      expectedShown.length,
      `trimURLs=${trimURLs}: entire URL is selected`
    );

    // 3. A second replaceState (e.g. Google mutating query params again) keeps the entire URL selected!
    browser.currentURI = new h.MockURI(
      "https://www.google.com/?zx=1795638186978&no_sw_cr=1"
    );
    h.urlbar.setURI({ uri: browser.currentURI, isSameDocument: true });
    assert.equal(h.urlbar.selectionStart, 0);
    assert.equal(h.urlbar.selectionEnd, h.urlbar.value.length);

    // 4. Typing replaces the selected URL cleanly instead of prepending before it.
    h.urlbar.typeText("weather Albuquerque");
    assert.equal(h.urlbar.value, "weather Albuquerque");
    assert.equal(browser.userTypedValue, "weather Albuquerque");
  }
});

test("Issue #4609: HTTP redirect (!isSameDocument), cross-host/path redirect, and async tab-switch race all select the entire URL", () => {
  // 1. Cross-host + query HTTP redirect (isSameDocument = false): https://google.com/ -> https://www.google.com/?zx=123
  const h = buildCustomNewTabUrlbarHarness({
    customURL: "https://google.com/",
    trimURLs: true,
    trimHttps: true,
  });
  const { browser } = h.openCustomNewTab();
  h.win.gBrowser.selectedBrowser = browser;
  h.urlbar.restoreSelectionStateForBrowser(browser);
  assert.equal(h.urlbar.focused, true);

  browser.currentURI = new h.MockURI("https://www.google.com/?zx=123");
  browser.contentPrincipal = { spec: "https://www.google.com/?zx=123" };
  h.urlbar.setURI({ uri: browser.currentURI, isSameDocument: false });
  assert.equal(h.urlbar.value, "www.google.com/?zx=123");
  assert.equal(h.urlbar.selectionStart, 0);
  assert.equal(h.urlbar.selectionEnd, h.urlbar.value.length);

  // Follow-up redirect to /webhp?hl=en still stays fully selected.
  browser.currentURI = new h.MockURI("https://www.google.com/webhp?hl=en");
  browser.contentPrincipal = { spec: "https://www.google.com/webhp?hl=en" };
  h.urlbar.setURI({ uri: browser.currentURI, isSameDocument: false });
  assert.equal(h.urlbar.value, "www.google.com/webhp?hl=en");
  assert.equal(h.urlbar.selectionStart, 0);
  assert.equal(h.urlbar.selectionEnd, h.urlbar.value.length);

  // 2. Async tab-switch race: setURI runs BEFORE focus arrives (focused === false),
  //    then the SetURI listener calls restoreSelectionStateForBrowser(browser).
  const ha = buildCustomNewTabUrlbarHarness({
    customURL: "https://www.google.com/?hl=en",
    trimURLs: false,
  });
  const { browser: ab } = ha.openCustomNewTab();
  ha.win.gBrowser.selectedBrowser = ab;
  assert.equal(ha.urlbar.focused, false, "Before SetURI, urlbar is not yet focused");
  ha.urlbar.inputField.addEventListener(
    "SetURI",
    () => ha.urlbar.restoreSelectionStateForBrowser(ab),
    { once: true }
  );
  ab.currentURI = new ha.MockURI("https://www.google.com/?hl=en");
  ab.contentPrincipal = { spec: "https://www.google.com/?hl=en" };
  ha.urlbar.setURI({ uri: ab.currentURI, dueToTabSwitch: true });
  assert.equal(ha.urlbar.focused, true);
  assert.equal(ha.urlbar.value, "https://www.google.com/?hl=en");
  assert.equal(ha.urlbar.selectionStart, 0);
  assert.equal(ha.urlbar.selectionEnd, "https://www.google.com/?hl=en".length);

  // 3. Fallback when state.selection is absent on restoreSelectionStateForBrowser.
  const hf = buildCustomNewTabUrlbarHarness({
    customURL: "https://www.google.com/?hl=en",
    trimURLs: false,
  });
  const { browser: fb } = hf.openCustomNewTab();
  hf.win.gBrowser.selectedBrowser = fb;
  delete hf.urlbar.getBrowserState(fb).selection;
  fb.currentURI = new hf.MockURI("https://www.google.com/?hl=en");
  fb.contentPrincipal = { spec: "https://www.google.com/?hl=en" };
  hf.urlbar.setURI({ uri: fb.currentURI, dueToTabSwitch: true });
  hf.urlbar.restoreSelectionStateForBrowser(fb);
  assert.equal(hf.urlbar.selectionStart, 0);
  assert.equal(hf.urlbar.selectionEnd, hf.urlbar.value.length);

  // 4. Opening a custom new tab when the previous tab ALREADY had focus on the exact same URL!
  const hs = buildCustomNewTabUrlbarHarness({
    customURL: "https://www.google.com/?hl=en",
    trimURLs: false,
  });
  const oldBrowser = hs.makeBrowser("https://www.google.com/?hl=en");
  hs.win.gBrowser.selectedBrowser = oldBrowser;
  hs.urlbar.focus();
  hs.urlbar._setValue("https://www.google.com/?hl=en", { allowTrim: false });
  hs.urlbar.setSelectionRange(5, 5); // mid-string caret on old tab
  const { browser: nb } = hs.openCustomNewTab();
  hs.win.gBrowser.selectedBrowser = nb;
  nb.currentURI = new hs.MockURI("https://www.google.com/?hl=en");
  nb.contentPrincipal = { spec: "https://www.google.com/?hl=en" };
  hs.urlbar.setURI({ uri: nb.currentURI, dueToTabSwitch: true });
  assert.equal(hs.urlbar.selectionStart, 0);
  assert.equal(hs.urlbar.selectionEnd, hs.urlbar.value.length);
});

test("Issue #4609: never clobbers user typing, respects manual caret moves/clicks/blurs, survives OS window Alt+Tab, and never steals focus on load", () => {
  // 1. User types before redirect finishes -> redirect must NOT overwrite or select over typed text.
  const h = buildCustomNewTabUrlbarHarness({
    customURL: "https://www.google.com/",
  });
  const { browser } = h.openCustomNewTab();
  h.win.gBrowser.selectedBrowser = browser;
  h.urlbar.restoreSelectionStateForBrowser(browser);
  h.urlbar.typeText("weather");
  assert.equal(h.urlbar.value, "weather");
  assert.equal(h.urlbar.getBrowserState(browser).customNewTabURL, undefined);

  browser.currentURI = new h.MockURI(
    "https://www.google.com/?zx=1795638186978"
  );
  browser.contentPrincipal = { spec: "https://www.google.com/" };
  h.urlbar.setURI({ uri: browser.currentURI, isSameDocument: true });
  assert.equal(h.urlbar.value, "weather", "Typed text is preserved");
  assert.equal(h.urlbar.selectionStart, 7);
  assert.equal(h.urlbar.selectionEnd, 7);

  // Non-remote load event while urlbar is focused does NOT steal focus to contentWindow.
  browser.fireLoad();
  assert.equal(browser.contentFocused, false, "load listener does not steal focus from focused urlbar");

  // 2. Manual caret move (deselecting URL) prevents later replaceState from re-selecting.
  const h2 = buildCustomNewTabUrlbarHarness({
    customURL: "https://www.google.com/",
    trimURLs: false,
  });
  const { browser: b2 } = h2.openCustomNewTab();
  h2.win.gBrowser.selectedBrowser = b2;
  h2.urlbar.restoreSelectionStateForBrowser(b2);
  b2.currentURI = new h2.MockURI("https://www.google.com/?zx=1");
  b2.contentPrincipal = { spec: "https://www.google.com/" };
  h2.urlbar.setURI({ uri: b2.currentURI, isSameDocument: true });
  assert.equal(h2.urlbar.selectionStart, 0);
  assert.equal(h2.urlbar.selectionEnd, h2.urlbar.value.length);

  // User presses RightArrow -> caret at index 10, no selection.
  h2.urlbar.setSelectionRange(10, 10);
  b2.currentURI = new h2.MockURI("https://www.google.com/?zx=2");
  h2.urlbar.setURI({ uri: b2.currentURI, isSameDocument: true });
  assert.equal(
    h2.urlbar.selectionStart,
    h2.urlbar.selectionEnd,
    "Subsequent replaceState does not re-select over a manual caret"
  );
  assert.equal(h2.urlbar.getBrowserState(b2).customNewTabURL, undefined);

  // 3. In-window blur (clicking page) clears customNewTabURL; OS Alt+Tab blur (document.hasFocus()=false) preserves it.
  const h3 = buildCustomNewTabUrlbarHarness({
    customURL: "https://www.google.com/",
  });
  const { browser: b3 } = h3.openCustomNewTab();
  h3.win.gBrowser.selectedBrowser = b3;
  h3.urlbar.restoreSelectionStateForBrowser(b3);
  h3.setDocHasFocus(false);
  h3.urlbar.focused = false;
  h3.urlbar._on_blur({});
  assert.equal(
    h3.urlbar.getBrowserState(b3).customNewTabURL,
    "https://www.google.com/",
    "OS window blur preserves customNewTabURL while loading"
  );
  h3.setDocHasFocus(true);
  h3.urlbar.focus();
  h3.urlbar._on_blur({});
  assert.equal(
    h3.urlbar.getBrowserState(b3).customNewTabURL,
    undefined,
    "In-window blur (focus moved to page) clears customNewTabURL"
  );

  // 4. Mousedown in urlbar, handleNavigation, handleRevert, and saveSelectionStateForBrowser clear customNewTabURL.
  for (const action of ["mousedown", "navigation", "revert", "tabswitch"]) {
    const h4 = buildCustomNewTabUrlbarHarness({
      customURL: "https://www.google.com/",
    });
    const { browser: b4 } = h4.openCustomNewTab();
    h4.win.gBrowser.selectedBrowser = b4;
    h4.urlbar.restoreSelectionStateForBrowser(b4);
    assert.equal(
      h4.urlbar.getBrowserState(b4).customNewTabURL,
      "https://www.google.com/"
    );
    if (action === "mousedown") {
      h4.urlbar._on_mousedown({
        currentTarget: h4.urlbar,
        composedTarget: h4.urlbar.inputField,
        button: 0,
      });
    } else if (action === "navigation") {
      h4.urlbar.handleNavigation();
    } else if (action === "revert") {
      h4.urlbar.handleRevert();
    } else {
      h4.urlbar.saveSelectionStateForBrowser(b4);
    }
    assert.equal(
      h4.urlbar.getBrowserState(b4).customNewTabURL,
      undefined,
      `${action} clears customNewTabURL`
    );
  }
});
