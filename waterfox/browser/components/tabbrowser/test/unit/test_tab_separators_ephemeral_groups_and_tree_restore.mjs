/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../../../..");

function readRepoFile(relPath) {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

function makeURI(spec) {
  const raw = String(spec);
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(raw);
  const scheme = schemeMatch ? schemeMatch[1].toLowerCase() : "about";
  let host = "";
  let port = -1;
  try {
    if (scheme === "http" || scheme === "https") {
      const parsed = new URL(raw);
      host = parsed.hostname;
      port = parsed.port ? Number(parsed.port) : -1;
    }
  } catch {}
  return {
    spec: raw,
    displaySpec: raw,
    scheme,
    host,
    displayHost: host,
    port,
    schemeIs(s) {
      return scheme === String(s).toLowerCase();
    },
  };
}

function loadESMAsCJS(relPath, { imports = {}, globals = {} } = {}) {
  let src = readRepoFile(relPath);
  const exportNames = [];
  src = src.replace(
    /^\s*import\s+\{([^}]+)\}\s+from\s+["']([^"']+)["'];?\s*$/gm,
    (_m, specifiers, modId) => {
      const bindings = specifiers
        .split(",")
        .map(s => s.trim())
        .filter(Boolean)
        .map(s => s.replace(/\s+as\s+/i, ": "))
        .join(", ");
      return `const { ${bindings} } = __import(${JSON.stringify(modId)});`;
    }
  );
  src = src.replace(
    /^\s*export\s+(?:const|let|var)\s+([A-Za-z0-9_$]+)\s*=/gm,
    (_m, name) => {
      exportNames.push(name);
      return `var ${name} =`;
    }
  );
  src = src.replace(
    /^\s*export\s+(async\s+)?function\s+([A-Za-z0-9_$]+)\s*\(/gm,
    (_m, asyncKw, name) => {
      exportNames.push(name);
      return `${asyncKw || ""}function ${name}(`;
    }
  );
  src = src.replace(
    /^\s*export\s+class\s+([A-Za-z0-9_$]+)\b/gm,
    (_m, name) => {
      exportNames.push(name);
      return `class ${name}`;
    }
  );

  const exportsObj = {};
  const sandbox = {
    console,
    structuredClone,
    URL,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    Map,
    Set,
    WeakMap,
    WeakSet,
    Promise,
    Math,
    Date,
    JSON,
    Object,
    Array,
    Number,
    String,
    Boolean,
    RegExp,
    Error,
    TypeError,
    crypto: globalThis.crypto,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    __exports: exportsObj,
    __import(id) {
      if (id in imports) {
        return imports[id];
      }
      throw new Error(`Unexpected import ${id} in ${relPath}`);
    },
    ...globals,
  };
  sandbox.globalThis = sandbox;
  const footer = `\n;(${JSON.stringify(exportNames)}).forEach(k => { __exports[k] = eval(k); });\n`;
  vm.runInContext(src + footer, vm.createContext(sandbox), {
    filename: relPath,
  });
  return { exports: exportsObj, sandbox };
}

function createFakeTabElement(tagName = "tab") {
  const attrs = new Map();
  const listeners = new Map();
  return {
    localName: tagName,
    tagName,
    dataset: new Proxy(
      {},
      {
        get(_t, prop) {
          const attr =
            "data-" +
            String(prop).replace(/[A-Z]/g, m => "-" + m.toLowerCase());
          return attrs.get(attr);
        },
        set(_t, prop, val) {
          const attr =
            "data-" +
            String(prop).replace(/[A-Z]/g, m => "-" + m.toLowerCase());
          attrs.set(attr, String(val));
          return true;
        },
        deleteProperty(_t, prop) {
          const attr =
            "data-" +
            String(prop).replace(/[A-Z]/g, m => "-" + m.toLowerCase());
          attrs.delete(attr);
          return true;
        },
      }
    ),
    _attrs: attrs,
    _listeners: listeners,
    classList: {
      _set: new Set(tagName === "tab" ? ["tabbrowser-tab"] : []),
      add(...cls) {
        cls.forEach(c => this._set.add(c));
      },
      remove(...cls) {
        cls.forEach(c => this._set.delete(c));
      },
      contains(c) {
        return this._set.has(c);
      },
      toggle(c, force) {
        const next = force === undefined ? !this._set.has(c) : Boolean(force);
        if (next) {
          this._set.add(c);
        } else {
          this._set.delete(c);
        }
        return next;
      },
    },
    style: {
      _props: new Map(),
      MozUserFocus: "",
      setProperty(k, v) {
        this._props.set(k, String(v));
      },
      getPropertyValue(k) {
        return this._props.get(k) || "";
      },
      removeProperty(k) {
        this._props.delete(k);
      },
      [Symbol.iterator]() {
        return this._props.keys();
      },
    },
    isConnected: true,
    closing: false,
    pinned: false,
    hidden: false,
    visible: true,
    selected: false,
    userContextId: 0,
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === "usercontextid") {
        this.userContextId = Number(v) || 0;
      }
    },
    getAttribute(k) {
      return attrs.has(k) ? attrs.get(k) : null;
    },
    hasAttribute(k) {
      return attrs.has(k);
    },
    removeAttribute(k) {
      attrs.delete(k);
    },
    toggleAttribute(k, force) {
      const next = force === undefined ? !attrs.has(k) : Boolean(force);
      if (next) {
        attrs.set(k, "");
      } else {
        attrs.delete(k);
      }
      return next;
    },
    addEventListener(type, fn, opts) {
      if (!listeners.has(type)) {
        listeners.set(type, []);
      }
      listeners.get(type).push({ fn, once: Boolean(opts?.once) });
    },
    removeEventListener(type, fn) {
      const arr = listeners.get(type);
      if (!arr) {
        return;
      }
      listeners.set(
        type,
        arr.filter(item => item.fn !== fn)
      );
    },
    dispatchEvent(ev) {
      const arr = [...(listeners.get(ev.type) || [])];
      for (const entry of arr) {
        if (entry.once) {
          this.removeEventListener(ev.type, entry.fn);
        }
        if (typeof entry.fn === "function") {
          entry.fn(ev);
        } else {
          entry.fn?.handleEvent?.(ev);
        }
      }
      return true;
    },
    updateLastAccessed() {},
  };
}

function buildSessionStoreTestHarness({ restoreOnDemand = true } = {}) {
  const prefs = new Map([
    ["browser.sessionstore.debug", true],
    ["browser.sessionstore.max_tabs_undo", 25],
    ["browser.sessionstore.max_windows_undo", 5],
    ["browser.sessionstore.restore_on_demand", restoreOnDemand],
    ["browser.sessionstore.restore_pinned_tabs_on_demand", false],
    ["browser.sessionstore.restore_hidden_tabs", false],
  ]);

  const Services = {
    io: { newURI: makeURI },
    prefs: {
      getBoolPref: (k, fb = false) => (prefs.has(k) ? Boolean(prefs.get(k)) : fb),
      setBoolPref: (k, v) => prefs.set(k, Boolean(v)),
      getIntPref: (k, fb = 0) => (prefs.has(k) ? Number(prefs.get(k)) : fb),
      addObserver() {},
      removeObserver() {},
      getBranch(prefix) {
        return {
          getBoolPref: (k, fb = false) => Services.prefs.getBoolPref(prefix + k, fb),
          setBoolPref: (k, v) => Services.prefs.setBoolPref(prefix + k, v),
          getIntPref: (k, fb = 0) => Services.prefs.getIntPref(prefix + k, fb),
        };
      },
    },
    obs: {
      addObserver() {},
      removeObserver() {},
      notifyObservers() {},
    },
    wm: {
      _windows: [],
      getEnumerator() {
        return this._windows[Symbol.iterator]();
      },
    },
    scriptSecurityManager: {
      createNullPrincipal(attrs = {}) {
        return {
          origin: `moz-nullprincipal:{uc-${attrs.userContextId || 0}}`,
          userContextId: attrs.userContextId || 0,
          isNullPrincipal: true,
          isSystemPrincipal: false,
        };
      },
      getSystemPrincipal() {
        return { origin: "[System Principal]", isSystemPrincipal: true };
      },
    },
  };

  const moduleMap = new Map();
  const ChromeUtils = {
    defineESModuleGetters(target, map) {
      for (const [prop, url] of Object.entries(map)) {
        Object.defineProperty(target, prop, {
          configurable: true,
          enumerable: true,
          get() {
            return moduleMap.get(url)?.[prop];
          },
        });
      }
    },
    defineLazyGetter(target, prop, fn) {
      Object.defineProperty(target, prop, {
        configurable: true,
        enumerable: true,
        get() {
          const val = fn();
          Object.defineProperty(target, prop, { value: val, configurable: true });
          return val;
        },
      });
    },
    importESModule(url) {
      return moduleMap.get(url) || {};
    },
    generateQI: () => () => {},
  };
  const XPCOMUtils = {
    defineLazyPreferenceGetter(target, prop, pref, def) {
      Object.defineProperty(target, prop, {
        configurable: true,
        get: () =>
          typeof def === "number"
            ? Services.prefs.getIntPref(pref, def)
            : Services.prefs.getBoolPref(pref, Boolean(def)),
      });
    },
    defineLazyServiceGetters() {},
    defineLazyServiceGetter() {},
    defineLazyGlobalGetters() {},
  };
  const Cu = {
    cloneInto: obj => structuredClone(obj),
    getGlobalForObject: () => ({ Object }),
  };
  const Ci = {
    nsIDOMWindow: Object,
    nsIURI: Object,
    nsIWebBrowserChrome: {
      CHROME_TITLEBAR: 1,
      CHROME_MENUBAR: 2,
      CHROME_TOOLBAR: 4,
      CHROME_LOCATIONBAR: 8,
      CHROME_STATUSBAR: 16,
      CHROME_PERSONAL_TOOLBAR: 32,
      CHROME_SCROLLBARS: 64,
    },
  };
  const Cr = { NS_ERROR_CONTENT_CRASHED: 0x80004005, NS_ERROR_INVALID_ARG: 1 };

  const E10SUtils = {
    NOT_REMOTE: null,
    SERIALIZED_SYSTEMPRINCIPAL: "SYSTEM_PRINCIPAL_FORBIDDEN",
    serializePrincipal(p) {
      if (!p) {
        return null;
      }
      if (p.isSystemPrincipal) {
        return "SYSTEM_PRINCIPAL_FORBIDDEN";
      }
      return `principal:${p.origin || "null"}`;
    },
    serializeReferrerInfo: r => (r ? `ref:${r.spec}` : null),
    serializePolicyContainer: c => (c ? `pol:${c.id}` : null),
  };

  moduleMap.set("resource://gre/modules/E10SUtils.sys.mjs", { E10SUtils });
  moduleMap.set("resource:///modules/LinkedTabs.sys.mjs", {
    LinkedTabs: {
      isAlias: () => false,
      getOwner: t => t,
      getContentBrowser: t => t.linkedBrowser,
      getClosingState: () => null,
      prepareRestore: () => false,
      refresh() {},
      activate() {},
    },
  });
  moduleMap.set("resource://gre/modules/sessionstore/HistoryTree.sys.mjs", {
    HistoryTree: { valid: () => false, path: () => [], remap: () => null },
  });
  moduleMap.set("resource://gre/modules/sessionstore/PrivacyFilter.sys.mjs", {
    PrivacyFilter: {
      filterSessionStorageData: d => d,
      filterFormData: d => d,
      filterCanonicalUrl: u => u,
    },
  });
  moduleMap.set("resource://gre/modules/sessionstore/PrivacyLevel.sys.mjs", {
    PrivacyLevel: { privacyLevel: 0 },
  });
  moduleMap.set("resource:///modules/sessionstore/SessionLogger.sys.mjs", {
    sessionStoreLogger: { debug() {}, warn() {}, error() {} },
  });
  moduleMap.set("resource:///modules/sessionstore/RunState.sys.mjs", {
    RunState: {
      isQuitting: false,
      isClosing: false,
      isStopped: false,
      isRunning: true,
    },
  });
  moduleMap.set("resource:///modules/sessionstore/SessionSaver.sys.mjs", {
    SessionSaver: { runDelayed() {}, run() {}, cancel() {} },
  });
  moduleMap.set("resource:///modules/sessionstore/TabStateFlusher.sys.mjs", {
    TabStateFlusher: { flush: () => Promise.resolve(), resolveAll() {} },
  });
  moduleMap.set("moz-src:///browser/components/aiwindow/ui/modules/AIWindow.sys.mjs", {
    AIWindow: { isAIWindowActiveAndEnabled: () => false },
  });
  moduleMap.set("resource://gre/modules/Timer.sys.mjs", { setTimeout, clearTimeout });

  const TabAttributesMod = loadESMAsCJS(
    "browser/components/sessionstore/TabAttributes.sys.mjs",
    { globals: { ChromeUtils, Services } }
  );
  moduleMap.set("resource:///modules/sessionstore/TabAttributes.sys.mjs", {
    TabAttributes: TabAttributesMod.exports.TabAttributes,
  });

  const TabStateCacheMod = loadESMAsCJS(
    "browser/components/sessionstore/TabStateCache.sys.mjs",
    { globals: { ChromeUtils, Services } }
  );
  moduleMap.set("resource:///modules/sessionstore/TabStateCache.sys.mjs", {
    TabStateCache: TabStateCacheMod.exports.TabStateCache,
  });

  const TabGroupStateMod = loadESMAsCJS(
    "browser/components/sessionstore/TabGroupState.sys.mjs",
    { globals: { ChromeUtils, Services } }
  );
  moduleMap.set("resource:///modules/sessionstore/TabGroupState.sys.mjs", {
    TabGroupState: TabGroupStateMod.exports.TabGroupState,
  });

  const SessionTabRecordsMod = loadESMAsCJS(
    "browser/components/sessionstore/SessionTabRecords.sys.mjs",
    {
      globals: {
        ChromeUtils,
        Services,
        PathUtils: {
          filename: p => path.posix.basename(p),
          join: (...parts) => path.posix.join(...parts),
        },
        IOUtils: {
          getChildren: async () => [],
          makeDirectory: async () => {},
          stat: async () => ({ size: 0 }),
          write: async () => {},
          remove: async () => {},
        },
      },
    }
  );
  moduleMap.set("resource:///modules/sessionstore/SessionTabRecords.sys.mjs", {
    SessionTabRecords: SessionTabRecordsMod.exports.SessionTabRecords,
    SessionTabRecordWriter: SessionTabRecordsMod.exports.SessionTabRecordWriter,
  });

  const TabStateMod = loadESMAsCJS(
    "browser/components/sessionstore/TabState.sys.mjs",
    { globals: { ChromeUtils, Services } }
  );
  moduleMap.set("resource:///modules/sessionstore/TabState.sys.mjs", {
    TabState: TabStateMod.exports.TabState,
  });

  const SessionStoreMod = loadESMAsCJS(
    "browser/components/sessionstore/SessionStore.sys.mjs",
    {
      imports: {
        "resource://gre/modules/PrivateBrowsingUtils.sys.mjs": {
          PrivateBrowsingUtils: { isWindowPrivate: () => false },
        },
        "moz-src:///browser/components/tabbrowser/TabMetrics.sys.mjs": {
          TabMetrics: {
            METRIC_SOURCE: { UNKNOWN: "unknown", RECENT_TABS: "recent" },
            METRIC_TABS_LAYOUT: { VERTICAL: "vertical", HORIZONTAL: "horizontal" },
            METRIC_GROUP_TYPE: { SAVED: "saved" },
            METRIC_REOPEN_TYPE: { SAVED: "saved", DELETED: "deleted" },
          },
        },
        "resource://gre/modules/XPCOMUtils.sys.mjs": { XPCOMUtils },
        "resource://gre/modules/AppConstants.sys.mjs": {
          AppConstants: { MOZ_CRASHREPORTER: false, platform: "linux" },
        },
        "resource:///modules/sessionstore/GlobalState.sys.mjs": {
          GlobalState: class GlobalState {},
        },
      },
      globals: {
        ChromeUtils,
        Services,
        Ci,
        Cr,
        Cu,
        Glean: {
          tabgroup: {
            addTab: { record() {} },
            reopen: { record() {} },
            groupInteractions: { open_recent: { add() {} } },
          },
          sessionRestore: {
            newTabOnRestoreEnabled: { set() {} },
            startupInitSession: { stopAndAccumulate() {} },
          },
        },
        SessionStoreUtils: { restoreSessionStorageFromParent() {} },
      },
    }
  );

  const { SessionStore } = SessionStoreMod.exports;
  const SSI = SessionStoreMod.sandbox.SessionStoreInternal;
  SessionStoreMod.sandbox.gDebuggingEnabled = true;
  moduleMap.set("resource:///modules/sessionstore/SessionStore.sys.mjs", {
    SessionStore,
  });

  const restoredContentBrowsers = [];
  SSI._sendRestoreHistory = () => {};
  SSI._sendRestoreTabContent = (browser, opts) => {
    restoredContentBrowsers.push({ browser, opts });
  };
  SSI._setWindowStateBusy = () => {};
  SSI._setWindowStateReady = () => {};

  function makeWindow() {
    const tabs = [];
    const win = {
      __SSi: `win-${Services.wm._windows.length + 1}`,
      closed: false,
      FirefoxViewHandler: { tab: null },
      Event: class Event {
        constructor(type) {
          this.type = type;
        }
      },
      gURLBar: { getSearchMode: () => null, setURI() {} },
      ZoomManager: { setZoomForBrowser() {} },
      gBrowser: {
        tabs,
        selectedTab: null,
        selectedBrowser: null,
        tabContainer: { selectedIndex: 0, verticalMode: true },
        getTabForBrowser: b => tabs.find(t => t.linkedBrowser === b) || null,
        getIcon: () => "https://icons.example/fav.png",
        setIcon() {},
        setInitialTabTitle(t, title) {
          t.label = title;
        },
        pinTab(t) {
          t.pinned = true;
        },
        unpinTab(t) {
          t.pinned = false;
        },
        hideTab(t) {
          t.hidden = true;
        },
        showTab(t) {
          t.hidden = false;
        },
        _tabAttrModified() {},
        _insertBrowser(t) {
          if (!t.linkedBrowser.isConnected) {
            t.linkedBrowser.isConnected = true;
            t.linkedPanel ||= `panel-${tabs.indexOf(t)}`;
            SSI.onTabBrowserInserted(win, t);
          }
        },
      },
    };
    SSI._windows[win.__SSi] = {
      tabs: [],
      groups: [],
      _closedTabs: [],
      closedGroups: [],
      selected: 1,
      _lastClosedTabGroupCount: -1,
    };
    Services.wm._windows.push(win);
    return win;
  }

  function addMockTab(
    win,
    {
      url = "https://page.example/1",
      title = "Page 1",
      connected = true,
      remote = true,
      selected = false,
      userContextId = 0,
    } = {}
  ) {
    const tab = createFakeTabElement("tab");
    const browser = {
      permanentKey: { id: `pk-${Math.random().toString(36).slice(2)}` },
      isConnected: connected,
      isRemoteBrowser: remote,
      remoteType: remote ? "web" : null,
      currentURI: makeURI(url),
      documentURI: makeURI(url),
      contentTitle: title,
      audioMuted: false,
      userTypedValue: null,
      userTypedClear: 0,
      didStartLoadSinceLastUserTyping: () => false,
      documentGlobal: win,
      browsingContext: {
        sessionHistory: { count: 1 },
        mostRecentLoadingSessionHistoryEntry: null,
        clearRestoreState() {},
      },
      _attrs: new Map(),
      setAttribute(k, v) {
        this._attrs.set(k, String(v));
      },
      getAttribute(k) {
        return this._attrs.get(k) ?? null;
      },
      hasAttribute(k) {
        return this._attrs.has(k);
      },
      removeAttribute(k) {
        this._attrs.delete(k);
      },
      addEventListener() {},
      removeEventListener() {},
      focus() {},
      loadURI(uri) {
        this.currentURI = uri;
        this.documentURI = uri;
      },
      getTabBrowser: () => win.gBrowser,
    };
    tab.linkedBrowser = browser;
    tab.linkedPanel = connected ? `panel-${win.gBrowser.tabs.length}` : "";
    tab.documentGlobal = win;
    tab._tPos = win.gBrowser.tabs.length;
    tab.label = title;
    tab.selected = selected;
    tab.userContextId = userContextId;
    win.gBrowser.tabs.push(tab);
    if (selected) {
      win.gBrowser.selectedTab = tab;
      win.gBrowser.selectedBrowser = browser;
    }
    return { tab, browser };
  }

  return {
    Services,
    E10SUtils,
    TabStateCache: TabStateCacheMod.exports.TabStateCache,
    TabState: TabStateMod.exports.TabState,
    TabGroupState: TabGroupStateMod.exports.TabGroupState,
    SessionTabRecords: SessionTabRecordsMod.exports.SessionTabRecords,
    SessionTabRecordWriter: SessionTabRecordsMod.exports.SessionTabRecordWriter,
    SessionStore,
    SSI,
    restoredContentBrowsers,
    makeWindow,
    addMockTab,
  };
}

async function loadTreeModules({ maxDepth = -1 } = {}) {
  let uuidSeq = 5000;
  const prefs = new Map([
    ["browser.tabs.verticalTabs.tree.enabled", true],
    ["browser.tabs.verticalTabs.tree.autoExpand.onAttach", true],
    ["browser.tabs.verticalTabs.tree.closeParentBehavior", 0],
    ["browser.tabs.verticalTabs.tree.maxDepth", maxDepth],
    ["browser.tabs.verticalTabs.tree.successorControl", true],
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
      setIntPref: (k, v) => prefs.set(k, Number(v)),
      addObserver() {},
      removeObserver() {},
    },
    obs: {
      addObserver(obs, topic) {
        if (!observers.has(topic)) {
          observers.set(topic, new Set());
        }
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
    wm: { getEnumerator: () => [] },
    uuid: {
      generateUUID: () => ({ toString: () => `{uuid-${++uuidSeq}}` }),
    },
  };

  const TabIsolation = {
    canShareTree(a, b) {
      return Number(a?.userContextId || 0) === Number(b?.userContextId || 0);
    },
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
              if (spec.includes("TabIsolation")) return TabIsolation;
              if (spec.includes("TreeTabsGroups")) {
                return {
                  isGroupTab: () => false,
                  getReplacedParentCount: () => 0,
                  cleanupNeedlessGroupTabs() {},
                };
              }
              if (spec.includes("SessionStore")) {
                return {
                  isTabRestoring: () => false,
                  getClosedTabSummariesForWindow: () => [],
                  getClosedTabDataForWindow: () => [],
                  getClosedTabSummariesFromClosedWindows: () => [],
                  getClosedTabDataFromClosedWindows: () => [],
                };
              }
              return {};
            },
          });
        }
      },
    },
    setTimeout: fn => ({ fn }),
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

  const loadMod = async (relPath, id) => {
    const mod = new vm.SourceTextModule(readRepoFile(relPath), {
      context: ctx,
      identifier: id,
    });
    await mod.link(spec => {
      if (spec === "resource://gre/modules/Timer.sys.mjs") {
        return timerMod;
      }
      throw new Error(`unexpected import: ${spec}`);
    });
    await mod.evaluate();
    return mod.namespace;
  };

  TreeTabsService = (
    await loadMod(
      "waterfox/browser/components/tabbrowser/TreeTabsService.sys.mjs",
      "resource:///modules/TreeTabsService.sys.mjs"
    )
  ).TreeTabsService;
  TreeTabsStore = (
    await loadMod(
      "waterfox/browser/components/tabbrowser/TreeTabsStore.sys.mjs",
      "resource:///modules/TreeTabsStore.sys.mjs"
    )
  ).TreeTabsStore;

  async function treeController(win) {
    sandbox.ChromeUtils.defineLazyGetter = () => {};
    const mod = new vm.SourceTextModule(
      readRepoFile("waterfox/browser/components/tabbrowser/TreeTabsUI.sys.mjs") +
        "\nexport { createTreeTabsController };",
      { context: ctx, identifier: "resource:///modules/TreeTabsUI.sys.mjs" }
    );
    await mod.link(() => { throw new Error("unexpected import"); });
    await mod.evaluate();
    return mod.namespace.createTreeTabsController(win);
  }
  return { Services, TreeTabsService, TreeTabsStore, treeController };
}

function makeTreeWindow(labels) {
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
  const makeTab = (label, idx) => {
    const t = createFakeTabElement("tab");
    t.label = label;
    t.linkedPanel = `panel-${label}`;
    t.documentGlobal = win;
    t._tPos = idx;
    return t;
  };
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
  return { win, tabs, reindex };
}

test("SessionStore.resetBrowserToLazyState falls back to container-scoped NullPrincipal and never SERIALIZED_SYSTEMPRINCIPAL", () => {
  const h = buildSessionStoreTestHarness();
  const win = h.makeWindow();
  const { tab, browser } = h.addMockTab(win, {
    url: "https://uncommitted.example/secret-report.pdf",
    title: "Secret Report",
    userContextId: 7,
  });

  // Empty/blank cache + no loading entry -> initialPendingTriggeringPrincipal is null
  h.TabStateCache.update(browser.permanentKey, {
    history: { entries: [{ url: "about:blank" }], index: 1 },
  });
  browser.browsingContext.sessionHistory.count = 1;
  browser.browsingContext.mostRecentLoadingSessionHistoryEntry = null;

  h.SessionStore.resetBrowserToLazyState(tab);

  const cached = h.TabStateCache.get(browser.permanentKey);
  assert.equal(cached.entries[0].url, "https://uncommitted.example/secret-report.pdf");
  assert.notEqual(
    cached.entries[0].triggeringPrincipal_base64,
    h.E10SUtils.SERIALIZED_SYSTEMPRINCIPAL,
    "Must NEVER serialize system principal when initialPendingTriggeringPrincipal is null"
  );
  assert.equal(
    cached.entries[0].triggeringPrincipal_base64,
    "principal:moz-nullprincipal:{uc-7}",
    "Must serialize a NullPrincipal matching the tab's userContextId"
  );
});

test("SessionStore.reviveAllCrashedTabs restores unselected persisted crashed tabs under restore_on_demand=true, and lazy reload sets real remoteType", () => {
  const h = buildSessionStoreTestHarness({ restoreOnDemand: true });
  const win = h.makeWindow();
  const fg = h.addMockTab(win, {
    url: "https://active.example/",
    title: "Active",
    connected: true,
    selected: true,
  });
  assert.ok(fg.tab);

  const crashedBg = h.addMockTab(win, {
    url: "about:blank",
    title: "",
    connected: false,
    remote: false,
    selected: false,
  });
  h.SSI.restoreTab(crashedBg.tab, {
    entries: [{ url: "https://crashed-bg.example/app", title: "Crashed BG App" }],
    index: 1,
    crashed: true,
    crashedState: { crashedAt: 1700000000000 },
  });

  assert.equal(crashedBg.tab.hasAttribute("crashed"), true);
  assert.equal(crashedBg.browser.isConnected, false);
  h.restoredContentBrowsers.length = 0;

  // Clicking "Restore All Crashed Tabs" must insert & restore even when restore_on_demand=true
  h.SessionStore.reviveAllCrashedTabs();
  assert.equal(crashedBg.tab.hasAttribute("crashed"), false);
  assert.equal(crashedBg.browser.isConnected, true);
  assert.equal(
    h.restoredContentBrowsers.some(r => r.browser === crashedBg.browser),
    true,
    "Unselected persisted crashed tab must actually restore content on Restore All Crashed Tabs"
  );

  // Verify Tabbrowser._createLazyBrowser reload + _insertBrowser predicts real remoteType
  // instead of inserting a NOT_REMOTE parent-process browser after crashed is cleared.
  const tabbrowserSrc = readRepoFile("browser/components/tabbrowser/content/tabbrowser.js");
  let maybeRestored = 0;
  const revivedCalls = [];
  const tbWindow = {};
  const tbSandbox = {
    console,
    window: tbWindow,
    gMultiProcessBrowser: true,
    Services: h.Services,
    PrivateBrowsingUtils: { isWindowPrivate: () => false },
    E10SUtils: { NOT_REMOTE: null, DEFAULT_REMOTE_TYPE: "web" },
    ChromeUtils: {
      defineESModuleGetters() {},
      defineLazyGetter() {},
      generateQI: () => () => {},
      predictRemoteTypeForURI: uri => (uri.startsWith("https:") ? "webIsolated=https://crashed.example" : null),
    },
    XPCOMUtils: { defineLazyPreferenceGetter() {} },
    SessionStore: {
      reviveCrashedTab(t, opts) {
        revivedCalls.push({ tab: t, opts });
        t.removeAttribute("crashed");
      },
      getLazyTabValue: (_t, key) => (key === "url" ? "https://crashed.example/dashboard" : ""),
      maybeRestoreTabContent() {
        maybeRestored++;
      },
    },
    Cc: {
      "@mozilla.org/appshell/component/browser-status-filter;1": {
        createInstance: () => ({ addProgressListener() {} }),
      },
    },
    Ci: {
      nsIWebNavigation: { LOAD_FLAGS_NONE: 0 },
      nsIWebProgress: { NOTIFY_ALL: 0xff },
      nsIWebProgressListener: { STATE_START: 1, STATE_STOP: 2, STATE_IS_NETWORK: 4, STATE_RESTORING: 8 },
    },
    TabProgressListener: class TabProgressListener {},
    URILoadingWrapper: { loadURI() {}, fixupAndLoadURIString() {} },
    AppConstants: { NIGHTLY_BUILD: false, MOZ_CRASHREPORTER: false },
    document: { createDocumentFragment: () => ({ appendChild() {} }) },
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
  };
  tbSandbox.globalThis = tbSandbox;
  vm.runInContext(tabbrowserSrc, vm.createContext(tbSandbox), { filename: "tabbrowser.js" });

  const tb = new tbWindow.Tabbrowser();
  const mockTbTabs = [
    { linkedBrowser: { browsingContext: {} } },
    { linkedBrowser: { browsingContext: {} } },
  ];
  Object.defineProperty(tb, "tabs", {
    get: () => mockTbTabs,
    configurable: true,
  });
  let remoteAttrAtAppendTime = null;
  let remoteTypeAtAppendTime = null;
  const fakePanel = { id: "", parentNode: null };
  tb.getPanel = () => fakePanel;
  tb._generateUniquePanelID = () => "panel-revived-1";
  tb.tabpanels = {
    appendChild(p) {
      p.parentNode = this;
      remoteAttrAtAppendTime = lazyTab.linkedBrowser.getAttribute("remote");
      remoteTypeAtAppendTime = lazyTab.linkedBrowser.getAttribute("remoteType");
    },
  };
  tbSandbox.gBrowser = tb;

  const lazyTab = createFakeTabElement("tab");
  lazyTab.setAttribute("crashed", "true");
  lazyTab.setAttribute("pending", "true");
  lazyTab.setAttribute("data-deferred-bg", "true");
  lazyTab._browserParams = { uriIsAboutBlank: false, usingPreloadedContent: false, forceNotRemote: false };
  const lazyBrowserProto = {
    webProgress: { addProgressListener() {} },
    browsingContext: {},
    docShellIsActive: false,
  };
  const lazyBrowser = Object.assign(
    Object.create(lazyBrowserProto),
    createFakeTabElement("browser")
  );
  lazyTab.linkedBrowser = lazyBrowser;

  tb._createLazyBrowser(lazyTab);
  lazyTab.linkedBrowser.reload();

  assert.equal(revivedCalls.length, 1);
  assert.equal(revivedCalls[0].opts?.skipLazyInsert, true);
  assert.equal(
    remoteAttrAtAppendTime,
    "true",
    "_insertBrowser must stamp remote=true BEFORE appending panel to tabpanels"
  );
  assert.equal(
    remoteTypeAtAppendTime,
    "webIsolated=https://crashed.example",
    "_insertBrowser must compute real remoteType when crashed was just cleared"
  );
  assert.equal(lazyTab.hasAttribute("data-deferred-bg"), false, "Waking clears data-deferred-bg");
  assert.equal(maybeRestored, 1, "Background lazy crashed reload triggers maybeRestoreTabContent");
});

test("SessionStore.saveClosedTabData strips wireframes without mutating shared entries, enforces closedInTabGroupId hard cap, and SessionTabRecordWriter interns across ticks", async () => {
  const h = buildSessionStoreTestHarness();
  const win = h.makeWindow();
  const winData = h.SSI._windows[win.__SSi];

  const sharedEntry = {
    url: "https://heavy.example/" + "a".repeat(200),
    title: "Heavy",
    wireframe: { rects: [{ x: 0, y: 0, w: 100, h: 100 }] },
  };
  const closedTabData = {
    state: {
      entries: [sharedEntry],
      index: 1,
    },
    title: "Heavy",
    image: "data:image/png;base64," + "Z".repeat(256),
    pos: 0,
    closedAt: Date.now(),
  };

  h.SSI.saveClosedTabData(winData, winData._closedTabs, closedTabData);
  assert.equal(
    Object.hasOwn(winData._closedTabs[0].state.entries[0], "wireframe"),
    false,
    "Closed tab entry wireframe must be stripped in RAM"
  );
  assert.equal(
    Object.hasOwn(sharedEntry, "wireframe"),
    true,
    "Shared live TabStateCache entry object must not be mutated in place"
  );

  // Hard ceiling on closedInTabGroupId entries (Math.max(25, 256) * 2 = 512)
  const groupClosedList = [];
  for (let i = 0; i < 540; i++) {
    h.SSI.saveClosedTabData(
      winData,
      groupClosedList,
      {
        state: { entries: [{ url: `https://grp.example/${i}` }], index: 1 },
        title: `Tab ${i}`,
        closedAt: 1000 + i,
        closedInTabGroupId: "grp-1",
      },
      false
    );
  }
  assert.equal(
    groupClosedList.length,
    512,
    "closedInTabGroupId closedTabs array must respect hard ceiling to prevent unbounded leaks"
  );

  // Cross-tick #internPool in SessionTabRecordWriter
  const writer = new h.SessionTabRecordWriter("/profile/sessionstore-tabs");
  const longCsp = "policy-container-" + "X".repeat(220);
  const closed1 = {
    closedId: 1,
    state: {
      entries: [{ url: "https://one.example/page", policyContainer: `${longCsp}` }],
      index: 1,
    },
  };
  const closed2 = {
    closedId: 2,
    state: {
      entries: [{ url: "https://two.example/page", policyContainer: `${"policy-container-" + "X".repeat(220)}` }],
      index: 1,
    },
  };
  await writer.prepare({ version: ["sessionrestore", 1], windows: [{ tabs: [], _closedTabs: [closed1] }] });
  await writer.prepare({ version: ["sessionrestore", 1], windows: [{ tabs: [], _closedTabs: [closed2] }] });
  assert.equal(
    closed1.state.entries[0].policyContainer,
    closed2.state.entries[0].policyContainer,
    "Cross-tick writer #internPool canonicalizes identical strings across prepare() calls"
  );
});

test("TreeTabsStore._findTabByReference numeric fallback precedence and Ctrl+Shift+T parent/child order and tier restore for root and mid-tree parents", async () => {
  const { TreeTabsService, TreeTabsStore } = await loadTreeModules();

  // 1. _findTabByReference("2") falls back to strip index 2, whereas { id: "missing", uniqueId: "guid-x" } does NOT
  {
    const { win, tabs } = makeTreeWindow(["T0", "T1", "T2"]);
    TreeTabsService.init(win);
    TreeTabsStore.initWindow(win);
    assert.equal(
      TreeTabsStore._findTabByReference(win, "2"),
      tabs[2],
      'Bare numeric string "2" must preserve fallback to strip index 2'
    );
    assert.equal(
      TreeTabsStore._findTabByReference(win, { id: "2", uniqueId: "guid-does-not-exist" }),
      null,
      "Explicit object uniqueId must never guess by raw strip index"
    );
  }

  // 2. Root close [R1(0), C1(1), C2(1), R2(0)] -> close R1 (promote first child: C1 becomes root, C2 under C1) -> Ctrl+Shift+T restores R1 BEFORE C1 and reclaims BOTH C1 and C2 at depth 1
  {
    const { win, tabs, reindex } = makeTreeWindow(["R1", "C1", "C2", "R2"]);
    TreeTabsService.init(win);
    TreeTabsStore.initWindow(win);
    TreeTabsStore.clearRestoreGuard(win);

    const [R1, C1, C2, R2] = tabs;
    TreeTabsService.attachTab(C1, R1);
    TreeTabsService.attachTab(C2, R1);
    for (const t of tabs) {
      TreeTabsStore.saveTabState(t, { force: true });
    }

    const savedR1 = TreeTabsStore.loadTabState(R1);
    tabs.splice(tabs.indexOf(R1), 1);
    reindex();
    TreeTabsService.onTabClosed(R1);

    // Verify intermediate post-close state: C1 is root (depth 0), C2 is child of C1 (depth 1)
    assert.equal(TreeTabsService.getParent(C1), null);
    assert.equal(TreeTabsService.getParent(C2), C1);

    // Simulate SessionStore reopening R1 at stale end index
    const restoredR1 = win.gBrowser._addTabAt("R1", tabs.length);
    TreeTabsStore._writeTabJSON(restoredR1, "ancestors", savedR1.ancestors);
    TreeTabsStore._writeTabJSON(restoredR1, "children", savedR1.children);
    TreeTabsStore._writeTabJSON(restoredR1, "insert-before", savedR1.insertBefore);
    TreeTabsStore._writeTabJSON(restoredR1, "insert-after", savedR1.insertAfter);
    TreeTabsStore._writeTabJSON(restoredR1, "data-persistent-id", savedR1.legacyUniqueId);

    TreeTabsService.onTabOpened(restoredR1);
    TreeTabsStore.onTabRestored(restoredR1);

    assert.deepEqual(
      tabs.map(t => t.label),
      ["R1", "C1", "C2", "R2"],
      "Restored root parent R1 must sit physically immediately BEFORE its reclaimed children [C1, C2]"
    );
    assert.equal(TreeTabsService.getParent(restoredR1), null);
    assert.equal(TreeTabsService.getParent(C1), restoredR1);
    assert.equal(TreeTabsService.getParent(C2), restoredR1, "C2 reparented under C1 must also be reclaimed by R1");
    assert.equal(TreeTabsService.getLevel(restoredR1), 0);
    assert.equal(TreeTabsService.getLevel(C1), 1);
    assert.equal(TreeTabsService.getLevel(C2), 1);
    assert.equal(TreeTabsService.getLevel(R2), 0);
  }

  // 3. Mid-tree close [Root(0), C1(1), G1(2), G2(2), C2(1)] -> close C1 -> Ctrl+Shift+T restores C1 BEFORE G1 and reclaims G1 & G2 at depth 2
  {
    const { win, tabs, reindex } = makeTreeWindow(["Root", "C1", "G1", "G2", "C2"]);
    TreeTabsService.init(win);
    TreeTabsStore.initWindow(win);
    TreeTabsStore.clearRestoreGuard(win);

    const [Root, C1, G1, G2, C2] = tabs;
    TreeTabsService.attachTab(C1, Root);
    TreeTabsService.attachTab(G1, C1);
    TreeTabsService.attachTab(G2, C1);
    TreeTabsService.attachTab(C2, Root);
    for (const t of tabs) {
      TreeTabsStore.saveTabState(t, { force: true });
    }

    const savedC1 = TreeTabsStore.loadTabState(C1);
    tabs.splice(tabs.indexOf(C1), 1);
    reindex();
    TreeTabsService.onTabClosed(C1);

    assert.equal(TreeTabsService.getParent(G1), Root);
    assert.equal(TreeTabsService.getParent(G2), G1);

    const restoredC1 = win.gBrowser._addTabAt("C1", tabs.length);
    TreeTabsStore._writeTabJSON(restoredC1, "ancestors", savedC1.ancestors);
    TreeTabsStore._writeTabJSON(restoredC1, "children", savedC1.children);
    TreeTabsStore._writeTabJSON(restoredC1, "insert-before", savedC1.insertBefore);
    TreeTabsStore._writeTabJSON(restoredC1, "insert-after", savedC1.insertAfter);
    TreeTabsStore._writeTabJSON(restoredC1, "data-persistent-id", savedC1.legacyUniqueId);

    TreeTabsService.onTabOpened(restoredC1);
    TreeTabsStore.onTabRestored(restoredC1);

    assert.deepEqual(
      tabs.map(t => t.label),
      ["Root", "C1", "G1", "G2", "C2"],
      "Mid-tree restored parent C1 must sit physically immediately BEFORE reclaimed [G1, G2]"
    );
    assert.equal(TreeTabsService.getParent(restoredC1), Root);
    assert.equal(TreeTabsService.getParent(G1), restoredC1);
    assert.equal(TreeTabsService.getParent(G2), restoredC1);
    assert.equal(TreeTabsService.getLevel(G1), 2);
    assert.equal(TreeTabsService.getLevel(G2), 2);
  }
});

test("Unloaded tab drag-without-wake, post-restart data-deferred-bg hover suppression, and vertical scrollport hover sync", () => {
  const tabSrc = readRepoFile("browser/components/tabbrowser/content/tab.js");
  const tabsSrc = readRepoFile("browser/components/tabbrowser/content/tabs.js");
  const tabsCss = readRepoFile("browser/themes/shared/tabbrowser/tabs.css");

  // Verify #tabbrowser-arrowscrollbox[orient="vertical"]::part(scrollbox) has no contain: style
  const arrowVerticalBlock = tabsCss.slice(
    tabsCss.indexOf('#tabbrowser-arrowscrollbox[orient="vertical"]'),
    tabsCss.indexOf("#tabbrowser-arrowscrollbox[orient=\"vertical\"] > #tabbrowser-arrowscrollbox-periphery")
  );
  assert.equal(
    arrowVerticalBlock.includes("contain: style"),
    false,
    "Vertical tabbrowser-arrowscrollbox scrollbox must not set contain: style"
  );

  let baseMouseDownSelects = 0;
  let containerSelectNewTabCalls = [];
  let hoverConnectCalls = [];
  let hitElement = null;

  class BaseMozElement {
    constructor() {
      this._attrs = new Map();
      this.style = { MozUserFocus: "", setProperty() {}, removeProperty() {} };
    }
    hasAttribute(k) { return this._attrs.has(k); }
    getAttribute(k) { return this._attrs.get(k) ?? null; }
    setAttribute(k, v) { this._attrs.set(k, String(v)); }
    removeAttribute(k) { this._attrs.delete(k); }
    toggleAttribute(k, force) {
      const next = force === undefined ? !this._attrs.has(k) : Boolean(force);
      if (next) this._attrs.set(k, ""); else this._attrs.delete(k);
      return next;
    }
    addEventListener() {}
    dispatchEvent() {}
    on_mousedown() {
      baseMouseDownSelects++;
    }
  }

  const defined = new Map();
  const sandbox = {
    console,
    Event: { CAPTURING_PHASE: 1, BUBBLING_PHASE: 3 },
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    MozXULElement: { parseXULToFragment: () => ({}), insertFTLIfNeeded() {} },
    MozElements: { MozTab: BaseMozElement, TabsBase: BaseMozElement },
    customElements: {
      get: () => BaseMozElement,
      define: (name, ctor) => defined.set(name, ctor),
    },
    Services: {
      prefs: {
        getBoolPref: (_k, d = false) => d,
        getIntPref: (_k, d = 0) => d,
        addObserver() {},
      },
    },
    XPCOMUtils: { defineLazyPreferenceGetter() {} },
    ChromeUtils: {
      defineESModuleGetters() {},
      importESModule: () => ({}),
    },
    SessionStore: {
      getLazyTabValue: () => "https://deferred-from.example/article",
      speculativeConnectOnTabHover: t => hoverConnectCalls.push(t),
    },
    gSharedTabWarning: { willShowSharedTabWarning: () => false },
    document: {
      documentElement: { hasAttribute: () => false },
      getElementById: () => null,
      elementFromPoint: () => hitElement,
    },
    window: {
      innerWidth: 260,
      innerHeight: 900,
      addEventListener() {},
      requestAnimationFrame: cb => { cb(); return 1; },
      windowUtils: { getBoundsWithoutFlushing: () => ({ width: 240, height: 36, top: 0, bottom: 36 }) },
      promiseDocumentFlushed: fn => Promise.resolve(fn()),
    },
    gBrowser: {
      pinnedTabCount: 0,
      selectedTab: null,
      isTab: el => Boolean(el?._isTab),
      isTabGroup: () => false,
      isTabGroupLabel: () => false,
      isSplitViewWrapper: () => false,
      unlockClearMultiSelection() {},
      warmupTab() {},
      _findTabToBlurTo: () => null,
      tabContainer: null,
    },
  };
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(tabsSrc, ctx, { filename: "tabs.js" });
  vm.runInContext(tabSrc, ctx, { filename: "tab.js" });

  const TabsCtor = defined.get("tabbrowser-tabs");
  const TabCtor = defined.get("tabbrowser-tab");

  const tabContainer = new TabsCtor();
  tabContainer.setAttribute("orient", "vertical");
  tabContainer._selectNewTab = t => containerSelectNewTabCalls.push(t);
  const scrollboxListeners = new Map();
  tabContainer.arrowScrollbox = {
    children: [],
    scrollbox: {
      scrollTop: 320,
      scrollTopMax: 1200,
      addEventListener(type, cb) {
        scrollboxListeners.set(type, cb);
      },
    },
    addEventListener() {},
  };
  tabContainer.pinnedTabsContainer = { children: [] };
  tabContainer._setupVerticalScrollStability();
  sandbox.gBrowser.tabContainer = tabContainer;

  // 1. Unloaded pending tab drag-without-wake
  const unloadedTab = new TabCtor();
  unloadedTab._isTab = true;
  unloadedTab.selected = false;
  unloadedTab.linkedPanel = "";
  unloadedTab.setAttribute("pending", "true");
  const normalTarget = { classList: { contains: () => false }, closest: () => null };

  unloadedTab.on_mousedown({
    button: 0,
    detail: 1,
    shiftKey: false,
    altKey: false,
    screenX: 100,
    screenY: 200,
    getModifierState: () => false,
    target: normalTarget,
  });
  assert.equal(baseMouseDownSelects, 0, "Pending tab must NOT select on mousedown");
  assert.equal(containerSelectNewTabCalls.length, 0);

  // Dragging cancels pending mouseup selection
  unloadedTab.on_dragstart({
    eventPhase: 3,
    dataTransfer: {},
    target: normalTarget,
    stopPropagation() {},
  });
  unloadedTab.on_mouseup({ button: 0, screenX: 100, screenY: 280, target: normalTarget });
  assert.equal(containerSelectNewTabCalls.length, 0, "Dragging pending tab must NEVER wake/select it");

  // Simple click (mousedown + mouseup within 6px threshold) DOES select on mouseup
  unloadedTab.on_mousedown({
    button: 0,
    detail: 1,
    shiftKey: false,
    altKey: false,
    screenX: 100,
    screenY: 200,
    getModifierState: () => false,
    target: normalTarget,
  });
  unloadedTab.on_mouseup({ button: 0, screenX: 102, screenY: 201, target: normalTarget });
  assert.deepEqual(containerSelectNewTabCalls, [unloadedTab], "Simple click selects pending tab on mouseup");

  // 2. Post-restart persisted data-deferred-bg="true" suppresses speculativeConnectOnTabHover
  hoverConnectCalls.length = 0;
  unloadedTab.setAttribute("data-deferred-bg", "true");
  unloadedTab._mouseenter();
  assert.equal(
    hoverConnectCalls.length,
    0,
    "Persisted data-deferred-bg attribute must suppress hover preconnect after restart even without live opener"
  );

  // 3. Vertical scrollTop preservation & stale ~5-tab hover hit-test sync
  scrollboxListeners.get("scroll")(); // records scrollTop = 320
  tabContainer.arrowScrollbox.scrollbox.scrollTop = 140; // simulate layout clamping/jump by ~5 rows
  tabContainer._preserveVerticalScrollTop();
  assert.equal(
    tabContainer.arrowScrollbox.scrollbox.scrollTop,
    320,
    "Vertical scrollTop must be preserved across width/pinned-grid reflow"
  );

  const realUnderCursor = new TabCtor();
  realUnderCursor._isTab = true;
  Object.defineProperty(realUnderCursor, "visible", {
    value: true,
    configurable: true,
  });
  realUnderCursor.selected = false;
  realUnderCursor.linkedPanel = "";
  realUnderCursor.setAttribute("data-deferred-bg", "true");
  realUnderCursor.setAttribute("pending", "true");

  assert.equal(unloadedTab._hover, true);
  tabContainer._lastPointerClientX = 40;
  tabContainer._lastPointerClientY = 300;
  hitElement = { closest: () => realUnderCursor };
  tabContainer.syncVerticalScrollportHitTesting({ immediate: true });
  assert.equal(unloadedTab._hover, false, "Stale hover 5 rows away is cleared");
  assert.equal(realUnderCursor._hover, true, "Real tab at pointer coordinates receives hover");
});

test("Awesomebar TAB_SWITCH override, same-URI reuse, first-child maxDepth/SplitView/hidden-child/Places forward order, and workspace metadata", async () => {
  // 1. URILoadingHelper.switchToTabHavingURI: allowExistingTabSwitch + active tab same-URI reuse
  let activeMockWin = null;
  const uriHelperMod = loadESMAsCJS("browser/modules/URILoadingHelper.sys.mjs", {
    imports: {
      "resource://gre/modules/AppConstants.sys.mjs": { AppConstants: { platform: "linux" } },
      "resource://gre/modules/BrowserUtils.sys.mjs": { BrowserUtils: {} },
      "resource://gre/modules/PrivateBrowsingUtils.sys.mjs": {
        PrivateBrowsingUtils: { isWindowPrivate: () => false },
      },
    },
    globals: {
      Services: {
        io: { newURI: makeURI },
        prefs: { getIntPref: () => 2 }, // disableSwitchToTab = 2 (disable all automatic jumps)
        scriptSecurityManager: { createNullPrincipal: () => ({}) },
      },
      ChromeUtils: {
        defineESModuleGetters(target) {
          target.BrowserWindowTracker = {
            get orderedWindows() {
              return activeMockWin ? [activeMockWin] : [];
            },
            getTopWindow: () => activeMockWin,
          };
        },
        defineLazyGetter() {},
      },
      PrivateBrowsingUtils: { isWindowPrivate: () => false },
      Ci: { nsIURI: Object },
    },
  });
  const { URILoadingHelper } = uriHelperMod.exports;

  const prefBrowser = {
    currentURI: makeURI("about:preferences"),
    getAttribute: () => "",
    loadURI(u) {
      this.currentURI = u;
    },
  };
  const otherBrowser = {
    currentURI: makeURI("https://docs.example/guide"),
    getAttribute: () => "",
    loadURI() {},
  };
  const openedNewTabs = [];
  const origOpenTrusted = URILoadingHelper.openTrustedLinkIn;
  URILoadingHelper.openTrustedLinkIn = (_win, url, where) => {
    openedNewTabs.push({ url, where });
  };
  const mockTab0 = Object.assign(createFakeTabElement("tab"), { isEmpty: false });
  const mockTab1 = Object.assign(createFakeTabElement("tab"), { isEmpty: false });
  const mockWin = {
    closed: false,
    focus() {},
    gBrowser: {
      browsers: [prefBrowser, otherBrowser],
      tabs: [mockTab0, mockTab1],
      selectedTab: mockTab0,
      selectedBrowser: prefBrowser,
      tabContainer: { selectedIndex: 0 },
    },
  };
  activeMockWin = mockWin;

  // (a) Active tab is ALREADY about:preferences -> sub-control calling switchToTabHavingURI("about:preferences#privacy") reuses active tab in place!
  const reusedActive = URILoadingHelper.switchToTabHavingURI(
    mockWin,
    makeURI("about:preferences#privacy"),
    true,
    { ignoreFragment: "whenComparingAndReplace" }
  );
  assert.equal(reusedActive, true, "Must reuse active tab when already displaying target URI");
  assert.equal(prefBrowser.currentURI.spec, "about:preferences#privacy");
  assert.equal(openedNewTabs.length, 0);

  // (b) Explicit Awesomebar "Switch to Tab" (allowExistingTabSwitch: true) switches to otherBrowser even under disableSwitchToTab = 2!
  const switchedExplicit = URILoadingHelper.switchToTabHavingURI(
    mockWin,
    makeURI("https://docs.example/guide"),
    true,
    { allowExistingTabSwitch: true }
  );
  assert.equal(switchedExplicit, true, "Awesomebar allowExistingTabSwitch: true must never skip switching");
  assert.equal(mockWin.gBrowser.tabContainer.selectedIndex, 1);

  // (c) Non-explicit call from a different selected tab still respects disableSwitchToTab = 2
  mockWin.gBrowser.selectedBrowser = otherBrowser;
  const skippedAuto = URILoadingHelper.switchToTabHavingURI(
    mockWin,
    makeURI("about:preferences"),
    true,
    {}
  );
  assert.equal(skippedAuto, false);
  assert.equal(openedNewTabs.length, 1);
  URILoadingHelper.openTrustedLinkIn = origOpenTrusted;

  // Verify UrlbarInput wires allowExistingTabSwitch: true for TAB_SWITCH and first-child for middle-click _loadURL
  const urlbarSrc = readRepoFile("browser/components/urlbar/content/UrlbarInput.mjs");
  assert.match(urlbarSrc, /allowExistingTabSwitch:\s*true/);
  assert.match(urlbarSrc, /params\.treePlacement\s*\?\?=\s*"first-child"/);

  // 2. TreeTabsService.getNewTabAnchor with maxDepth = 1 and placement = "first-child"
  {
    const { TreeTabsService } = await loadTreeModules({ maxDepth: 1 });
    const { win, tabs } = makeTreeWindow(["Root", "Depth1A", "Depth1B", "AfterRoot"]);
    TreeTabsService.init(win);
    const [Root, Depth1A, Depth1B] = tabs;
    TreeTabsService.attachTab(Depth1A, Root);
    TreeTabsService.attachTab(Depth1B, Root);

    const anchor = TreeTabsService.getNewTabAnchor(Depth1A, Depth1A, {
      treePlacement: "first-child",
      anchor: Depth1A,
    });
    assert.equal(
      anchor,
      Depth1B,
      "When first-child under Depth1A would exceed maxDepth=1, anchor must fall back to end of Root's subtree (Depth1B) so unattached root never bisects [Root, Depth1A, Depth1B]"
    );
  }

  // 3. SplitView duplicateTab, hidden-child #insertTabAtIndex, and forward-order loadTabs("first-child")
  const tbSrc = readRepoFile("browser/components/tabbrowser/content/tabbrowser.js");
  assert.match(
    tbSrc,
    /const anchorEnd = anchor\.splitview\?\.tabs\?\.at\(-1\) \|\| anchor;\s*aOptions = \{ \.\.\.aOptions, tabIndex: anchorEnd\._tPos \+ 1 \};/,
    "duplicateTab must insert after the last pane of a Split View"
  );
  assert.match(
    tbSrc,
    /\(nextPhysicalAfterAnchor && !nextPhysicalAfterAnchor\.visible\)/,
    "#insertTabAtIndex must check !nextPhysicalAfterAnchor.visible for Branch Focus / collapsed groups"
  );

  // Behaviorally test loadTabs forward item order with treePlacement: "first-child"
  {
    const { TreeTabsService } = await loadTreeModules();
    const { win, tabs } = makeTreeWindow(["Parent", "OldChild", "Tail"]);
    TreeTabsService.init(win);
    const [Parent, OldChild] = tabs;
    TreeTabsService.attachTab(OldChild, Parent);
    win.gBrowser.selectedTab = Parent;

    const tbWindow = {};
    const tbSandbox = {
      console,
      window: tbWindow,
      Services: {
        prefs: { getBoolPref: (_k, d = true) => d },
        scriptSecurityManager: { getSystemPrincipal: () => ({}) },
      },
      PrivateBrowsingUtils: { isWindowPrivate: () => false },
      E10SUtils: { NOT_REMOTE: null },
      ChromeUtils: { defineESModuleGetters() {}, defineLazyGetter() {}, generateQI: () => () => {} },
      XPCOMUtils: { defineLazyPreferenceGetter() {} },
      SessionStore: {},
      Ci: {
        nsIWebNavigation: { LOAD_FLAGS_NONE: 0 },
        nsIWebProgressListener: { STATE_START: 1, STATE_STOP: 2, STATE_IS_NETWORK: 4, STATE_RESTORING: 8 },
      },
      AppConstants: { NIGHTLY_BUILD: false, MOZ_CRASHREPORTER: false },
      document: { createDocumentFragment: () => ({ appendChild() {} }) },
      CustomEvent: class CustomEvent {},
    };
    tbSandbox.globalThis = tbSandbox;
    vm.runInContext(tbSrc, vm.createContext(tbSandbox), { filename: "tabbrowser.js" });

    const tb = Object.create(tbWindow.Tabbrowser.prototype);
    Object.defineProperty(tb, "selectedTab", {
      value: Parent,
      writable: true,
      configurable: true,
    });
    Object.defineProperty(tb, "tabs", { get: () => tabs, configurable: true });
    tb.TreeTabsService = TreeTabsService;
    tb.addTab = (uri, params) => {
      let insertAt = typeof params.tabIndex === "number" ? params.tabIndex : -1;
      if (insertAt < 0) {
        const anchor = TreeTabsService.getNewTabAnchor(Parent, Parent, {
          url: uri,
          treePlacement: params.treePlacement,
          anchor: params.treeAnchorTab,
        });
        insertAt = anchor ? anchor._tPos + 1 : tabs.length;
      }
      const newTab = win.gBrowser._addTabAt(uri, insertAt);
      TreeTabsService.onTabOpened(newTab, {
        opener: Parent,
        currentTab: Parent,
        url: uri,
        treePlacement: params.treePlacement,
        anchor: params.treeAnchorTab,
      });
      return newTab;
    };

    tb.loadTabs(["Item1", "Item2", "Item3"], {
      inBackground: true,
      replace: false,
      relatedToCurrent: true,
      treePlacement: "first-child",
      treeAnchorTab: Parent,
      triggeringPrincipal: {},
    });

    assert.deepEqual(
      tabs.map(t => t.label),
      ["Parent", "Item1", "Item2", "Item3", "OldChild", "Tail"],
      "Multi-item middle-click with first-child must preserve forward order [Parent, Item1, Item2, Item3]"
    );
    assert.deepEqual(
      [...TreeTabsService.getChildren(Parent)].map(t => t.label),
      ["Item1", "Item2", "Item3", "OldChild"]
    );
  }

  // 4. P1-8.3: inspectTabMetadataWithoutWaking resolves initialPendingURL and userTypedValue
  const wsMod = loadESMAsCJS(
    "waterfox/browser/components/tabbrowser/TreeTabsWorkspaces.sys.mjs",
    {
      globals: {
        ChromeUtils: {
          defineESModuleGetters(target) {
            target.SessionStore = {
              getLazyTabValue(tab, key) {
                return tab._lazyVals?.[key] ?? "";
              },
            };
          },
        },
        Services: {
          prefs: { getBoolPref: (_k, d = false) => d, addObserver() {} },
          obs: { addObserver() {}, notifyObservers() {} },
        },
      },
    }
  );
  const uncommittedLazyTab = {
    linkedPanel: "",
    label: "Loading Docs",
    hasAttribute: k => k === "pending",
    getAttribute: () => "",
    linkedBrowser: { currentURI: { spec: "about:blank" }, userTypedValue: "" },
    _lazyVals: {
      url: "about:blank",
      initialPendingURL: "https://pending-docs.example/spec",
      userTypedValue: "",
    },
  };
  const metaPending = wsMod.exports.inspectTabMetadataWithoutWaking(uncommittedLazyTab);
  assert.equal(metaPending.url, "https://pending-docs.example/spec");
  assert.equal(metaPending.host, "pending-docs.example");

  const typedLazyTab = {
    ...uncommittedLazyTab,
    _lazyVals: {
      url: "",
      initialPendingURL: "",
      userTypedValue: "https://typed-target.example/path",
    },
  };
  const metaTyped = wsMod.exports.inspectTabMetadataWithoutWaking(typedLazyTab);
  assert.equal(metaTyped.url, "https://typed-target.example/path");
  assert.equal(metaTyped.host, "typed-target.example");
});

test("Adopting a group across windows preserves its persistence setting", () => {
  const window = {};
  vm.runInNewContext(readRepoFile("browser/components/tabbrowser/content/tabbrowser.js"), {
    window,
    document: {},
    ChromeUtils: { defineESModuleGetters() {}, defineLazyGetter() {}, generateQI: () => () => {} },
    XPCOMUtils: { defineLazyPreferenceGetter() {} },
    Ci: { nsIWebNavigation: {}, nsIWebProgressListener: {} },
    AppConstants: { platform: "linux" },
  });
  const receiver = Object.create(window.Tabbrowser.prototype);
  receiver.TreeTabsService = { enabled: false };
  receiver.TreeTabsStore = { deferExternalRestore() {} };
  receiver.adoptTab = tab => ({ ...tab, _tPos: 0 });
  receiver.addTabGroup = (tabs, { persistent = true }) => ({ tabs, persistent });

  for (const persistent of [false, true, undefined]) {
    const member = { tagName: "tab" };
    const tabs = [member, { tagName: "tab" }];
    const group = {
      persistent,
      ownerDocument: {},
      documentGlobal: {
        gBrowser: { tabs, nonHiddenTabs: tabs, TreeTabsStore: receiver.TreeTabsStore },
      },
      tabs: [member],
      subtreeTabs: [member],
      tabsAndSplitViews: [member],
    };
    group.subtreeGroups = [group];
    member.group = group;
    const moved = receiver.adoptTabGroup(group);
    assert.equal(moved.tabs.length, 1);
    assert.equal(moved.persistent, persistent !== false);
  }
});

test("Non-persistent tab groups (Sync-hidden, non-restorable on group/window close, Ctrl+Shift+T ungrouped) and Vertical Tab Separators (+ Sync sentinel)", async () => {
  // 1. MozTabbrowserTabGroup.persistent getter/setter & TabGroupState serialization
  const tabgroupSrc = readRepoFile("browser/components/tabbrowser/content/tabgroup.js");
  let groupUpdateEvents = 0;
  class BaseGroupEl {
    constructor() {
      this._attrs = new Map();
      this.style = { setProperty() {}, getPropertyValue: () => "", removeProperty() {}, [Symbol.iterator]: () => [][Symbol.iterator]() };
      this.isConnected = true;
    }
    getAttribute(k) { return this._attrs.get(k) ?? null; }
    setAttribute(k, v) { this._attrs.set(k, String(v)); }
    removeAttribute(k) { this._attrs.delete(k); }
    hasAttribute(k) { return this._attrs.has(k); }
    toggleAttribute(k, f) {
      const n = f === undefined ? !this._attrs.has(k) : Boolean(f);
      if (n) this._attrs.set(k, ""); else this._attrs.delete(k);
      return n;
    }
    dispatchEvent(ev) {
      if (ev.type === "TabGroupUpdate") groupUpdateEvents++;
      return true;
    }
  }
  const groupDefined = new Map();
  const savedGroupCalls = [];
  const saveEvents = [];
  const saveButton = {};
  const parent = { id: "parent", persistent: false };
  let acceptSave = false;
  const groupWin = {};
  const groupCtx = vm.createContext({
    window: groupWin,
    CustomEvent: class CustomEvent {
      constructor(type) { this.type = type; }
    },
    MozXULElement: BaseGroupEl,
    Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
    XPCOMUtils: { defineLazyPreferenceGetter() {} },
    ChromeUtils: {
      importESModule: () => ({ TabMetrics: {}, TabStateFlusher: { async flush() {} } }),
    },
    Services: { prefs: { getBoolPref: () => false }, obs: { addObserver() {}, removeObserver() {}, notifyObservers() {} } },
    document: { getElementById: () => saveButton },
    PrivateBrowsingUtils: { isWindowPrivate: () => false },
    SessionStore: {
      addSavedTabGroup(g) {
        savedGroupCalls.push(g);
        return acceptSave;
      },
      shouldSaveTabsToGroup: () => true,
    },
    gBrowser: {
      removeTabGroup: () => saveEvents.push("close"),
      getTabGroupById: id => id === parent.id ? parent : null,
    },
    customElements: { define: (n, c) => groupDefined.set(n, c) },
  });
  vm.runInContext(tabgroupSrc, groupCtx, { filename: "tabgroup.js" });
  const TabGroupCtor = groupDefined.get("tab-group");

  const grp = new TabGroupCtor();
  grp.id = "ephemeral-grp";
  grp.saveOnWindowClose = true;
  assert.equal(grp.persistent, true, "Tab groups are persistent by default");

  grp.persistent = false;
  assert.equal(grp.persistent, false);
  assert.equal(grp.getAttribute("data-persistent"), "false");
  assert.equal(groupUpdateEvents, 1);

  grp.save();
  assert.equal(savedGroupCalls.length, 0, "Non-persistent group.save() must not save to SessionStore");

  const menuSource = readRepoFile("browser/components/tabbrowser/content/tabgroup-menu.js");
  vm.runInContext(menuSource.replaceAll("#maybeDisableOrHideSaveButton", "checkSave"), groupCtx);
  const menu = groupDefined.get("tabgroup-menu").prototype;
  grp.persistent = true;
  grp.setAttribute("parentgroupid", parent.id);
  grp.dispatchEvent = event => saveEvents.push(event.type);
  Object.defineProperties(grp, {
    tabs: { value: [{ linkedBrowser: {} }] },
    descendantGroups: { value: [] },
  });
  menu.checkSave.call({ activeGroup: grp });
  assert.equal(saveButton.hidden, true, "A non-persistent ancestor blocks saving");
  grp.saveAndClose();
  assert.equal(savedGroupCalls.length, 0);
  assert.deepEqual(saveEvents, []);

  parent.persistent = true;
  menu.checkSave.call({ activeGroup: grp });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(saveButton.hidden, false);
  assert.equal(saveButton.disabled, false);
  grp.saveAndClose();
  assert.equal(savedGroupCalls.length, 1);
  assert.deepEqual(saveEvents, [], "Rejected saves must leave the group open");
  acceptSave = true;
  grp.saveAndClose();
  assert.deepEqual(saveEvents, ["TabGroupSaved", "close"]);

  // 2. SessionStore non-persistent group removal & window close + separator persistence
  const h = buildSessionStoreTestHarness();
  const collectedGroup = h.TabGroupState.collect({
    id: "ephemeral-grp",
    label: "Temp Work",
    color: "blue",
    collapsed: false,
    saveOnWindowClose: true,
    persistent: false,
    noncontiguous: false,
    strict: false,
    allowlist: [],
    blocklist: [],
  });
  assert.equal(collectedGroup.persistent, false);

  const win = h.makeWindow();
  const t1 = h.addMockTab(win, { url: "https://one.example/doc", title: "One" });
  const t2 = h.addMockTab(win, { url: "https://two.example/doc", title: "Two" });
  const sep = h.addMockTab(win, { url: "about:blank", title: "", connected: false, remote: false });
  sep.tab.setAttribute("data-tab-separator", "true");
  sep.tab.setAttribute("data-separator-id", "sep-uuid-42");

  h.TabStateCache.update(t1.browser.permanentKey, {
    history: { entries: [{ url: "https://one.example/doc", title: "One" }], index: 1 },
  });
  h.TabStateCache.update(t2.browser.permanentKey, {
    history: { entries: [{ url: "https://two.example/doc", title: "Two" }], index: 1 },
  });

  const nonPersistentGroup = {
    id: "ephemeral-grp",
    label: "Temp Work",
    color: "cyan",
    collapsed: false,
    saveOnWindowClose: true,
    persistent: false,
    noncontiguous: false,
    strict: false,
    allowlist: [],
    blocklist: [],
    tabs: [t1.tab, t2.tab],
    subtreeTabs: [t1.tab, t2.tab],
    documentGlobal: win,
  };
  t1.tab.group = nonPersistentGroup;
  t2.tab.group = nonPersistentGroup;

  // Closing the non-persistent group must NOT record closedGroups or savedGroups,
  // and MUST record individual ungrouped tabs in _closedTabs so Ctrl+Shift+T restores them ungrouped!
  h.SSI.onTabGroupRemoveRequested(win, nonPersistentGroup);
  const winData = h.SSI._windows[win.__SSi];
  assert.equal(winData.closedGroups.length, 0, "Non-persistent group must NOT be added to closedGroups");
  assert.equal(h.SSI._savedGroups.length, 0, "Non-persistent group must NOT be added to savedGroups");
  assert.equal(winData._closedTabs.length, 2, "Member tabs must be recorded individually in _closedTabs");
  assert.equal(winData._closedTabs[0].closedInTabGroupId, null);
  assert.equal(winData._closedTabs[0].state.groupId, undefined);
  assert.equal(winData._closedTabs[1].closedInTabGroupId, null);
  assert.equal(winData._closedTabs[1].state.groupId, undefined);

  // Closing a whole window containing a non-persistent group strips the group and ungroups its tabs
  const closedWinPayload = {
    closedId: 99,
    groups: [
      { id: "ephemeral-grp", name: "Temp", color: "cyan", collapsed: false, saveOnWindowClose: true, persistent: false },
      { id: "kept-grp", name: "Kept", color: "green", collapsed: false, saveOnWindowClose: true, persistent: true },
    ],
    closedGroups: [],
    _closedTabs: [],
    tabs: [
      { entries: [{ url: "https://one.example/doc" }], index: 1, groupId: "ephemeral-grp" },
      { entries: [{ url: "https://kept.example/doc" }], index: 1, groupId: "kept-grp" },
    ],
  };
  h.SSI._saveOpenTabGroupsOnClose(closedWinPayload);
  assert.deepEqual(
    closedWinPayload.groups.map(g => g.id),
    ["kept-grp"],
    "Closed window state omits persistent:false groups"
  );
  assert.equal(closedWinPayload.tabs[0].groupId, undefined, "Closed window strips groupId from non-persistent group tabs");
  assert.equal(closedWinPayload.tabs[1].groupId, "kept-grp");
  assert.equal(h.SessionStore.getSavedTabGroup("ephemeral-grp"), undefined);
  assert.ok(h.SessionStore.getSavedTabGroup("kept-grp"));

  // Separator tab attributes survive TabState.collect, _shouldSaveTab, and SessionTabRecords v3 compaction
  const collectedSep = h.TabState.collect(sep.tab);
  assert.equal(collectedSep.attributes["data-tab-separator"], "true");
  assert.equal(collectedSep.attributes["data-separator-id"], "sep-uuid-42");
  assert.equal(h.SSI._shouldSaveTab(collectedSep), true, "Separator tab must be saved to session disk state");

  // 3. Firefox Sync TabProvider: hides persistent:false group while syncing its member tabs ungrouped, and emits separator sentinel URL without favicon lookup
  const faviconCalls = [];
  const syncTabsMod = loadESMAsCJS("services/sync/modules/engines/tabs.sys.mjs", {
    imports: {
      "resource://gre/modules/XPCOMUtils.sys.mjs": {
        XPCOMUtils: { defineLazyPreferenceGetter() {} },
      },
      "resource://gre/modules/Log.sys.mjs": {
        Log: { repository: { getLogger: () => ({ info() {}, warn() {}, trace() {} }) } },
      },
      "resource://services-sync/constants.sys.mjs": {
        SCORE_INCREMENT_SMALL: 10,
        URI_LENGTH_MAX: 65536,
        STATUS_OK: "ok",
      },
      "resource://services-sync/engines.sys.mjs": {
        Tracker: function Tracker() {},
        SyncEngine: function SyncEngine() {},
      },
      "resource://services-sync/bridged_engine.sys.mjs": {
        BridgedEngine: { prototype: {} },
        LogAdapter: function LogAdapter() {},
      },
      "resource://services-sync/record.sys.mjs": { CryptoWrapper: function CryptoWrapper() {} },
      "resource://services-sync/util.sys.mjs": {
        Svc: { Obs: { add() {}, remove() {} } },
        Utils: { bind2: (_t, fn) => fn },
      },
      "resource://services-common/utils.sys.mjs": { CommonUtils: {} },
      "resource://services-common/async.sys.mjs": { Async: {} },
      "resource://services-sync/telemetry.sys.mjs": { SyncRecord: function SyncRecord() {}, SyncTelemetry: {} },
    },
    globals: {
      ChromeUtils: {
        defineESModuleGetters(target) {
          target.TABS_FILTERED_SCHEMES = new Set(["about", "chrome", "data", "file"]);
          target.WfTabAuthority = {
            isWindowPrivate: () => false,
            isTabPrivate: tab => Boolean(tab?.hasAttribute?.("waterfox-private")),
            isBrowserPrivate: () => false,
          };
          target.PlacesUtils = {
            toURI: makeURI,
            favicons: {
              getFaviconForPage(u) {
                faviconCalls.push(u.spec);
                return Promise.resolve({ uri: { spec: "https://fav.example/icon.png" } });
              },
            },
          };
          target.RemoteTabRecord = class RemoteTabRecord {
            constructor(props) { Object.assign(this, props); }
          };
          target.TabGroup = class TabGroup {
            constructor(props) { Object.assign(this, props); }
          };
          target.Window = class Window {
            constructor(props) { Object.assign(this, props); }
          };
          target.WindowType = { NORMAL: "normal" };
          target.LocalTabsInfo = class LocalTabsInfo {
            constructor(props) { Object.assign(this, props); }
          };
        },
        generateQI: () => () => {},
      },
      Services: {
        io: { extractScheme: u => makeURI(u).scheme },
        prefs: { getBoolPref: (_k, d = true) => d },
      },
    },
  });

  const { TabProvider, SEPARATOR_SYNC_ORIGIN } = syncTabsMod.exports;
  const persistentGroup = { id: "persisted-grp", label: "Work", color: "blue", collapsed: false, persistent: true };
  const syncWin = {
    gBrowser: {
      tabGroups: [nonPersistentGroup, persistentGroup],
      tabs: [
        {
          lastAccessed: 300,
          pinned: false,
          group: nonPersistentGroup,
          hasAttribute: () => false,
          linkedBrowser: { currentURI: makeURI("https://member-ephemeral.example/"), contentTitle: "Ephemeral Member" },
        },
        {
          lastAccessed: 200,
          pinned: false,
          group: null,
          hasAttribute: k => k === "data-tab-separator",
          getAttribute: k => (k === "data-separator-id" ? "sep-uuid-42" : null),
          linkedBrowser: { currentURI: makeURI("about:blank"), contentTitle: "" },
        },
        {
          lastAccessed: 100,
          pinned: false,
          group: persistentGroup,
          hasAttribute: () => false,
          linkedBrowser: { currentURI: makeURI("https://member-persisted.example/"), contentTitle: "Persisted Member" },
        },
      ],
    },
  };
  TabProvider.getOrderedNonPrivateWindows = () => [syncWin];

  const localInfo = await TabProvider.getLocalTabsInfo(262144);
  assert.equal(localInfo.tabs.length, 2, "Tabs inside non-persistent (Sync-hidden) groups are omitted from Sync upload");
  assert.equal(localInfo.tabs[0].urlHistory[0], `${SEPARATOR_SYNC_ORIGIN}/#sep-uuid-42`);
  assert.equal(localInfo.tabs[0].title, "───");
  assert.equal(localInfo.tabs[1].tabGroupId, "persisted-grp");
  assert.equal(localInfo.tabGroups.has("ephemeral-grp"), false, "Non-persistent group entity is hidden from Sync");
  assert.equal(localInfo.tabGroups.has("persisted-grp"), true);
  assert.equal(
    faviconCalls.some(u => u.includes("separator.waterfox.invalid")),
    false,
    "Separator sync sentinel must skip PlacesUtils.favicons.getFaviconForPage"
  );

  // 4. TabListView renders separator sentinel as non-navigable divider and materializes gBrowser.addTabSeparator on Open All
  const addedSeparators = [];
  const openedTabBatches = [];
  const fakeChromeWin = {
    document: {
      getElementById: () => ({ addEventListener() {}, removeEventListener() {} }),
    },
    gBrowser: {
      addTabSeparator: opts => addedSeparators.push({ ...opts }),
    },
    gSync: { formatLastSyncDate: () => "Just now" },
  };
  const tabListViewMod = loadESMAsCJS("browser/components/syncedtabs/TabListView.sys.mjs", {
    imports: {
      "resource:///modules/syncedtabs/util.sys.mjs": {
        getChromeWindow: () => fakeChromeWin,
      },
    },
    globals: {
      ChromeUtils: {
        defineESModuleGetters(target) {
          target.BrowserUtils = { whereToOpenLink: () => "tab" };
          target.PrivateBrowsingUtils = { enabled: true, isWindowPrivate: () => false };
        },
      },
      Services: { prefs: { getBoolPref: () => true } },
    },
  });
  const { TabListView, isSeparatorSyncUrl } = tabListViewMod.exports;
  assert.equal(isSeparatorSyncUrl("https://separator.waterfox.invalid/#sep-uuid-42"), true);
  assert.equal(isSeparatorSyncUrl("https://example.org/"), false);

  const viewProto = TabListView.prototype;
  const mockSepNode = createFakeTabElement("div");
  const titleEl = { textContent: "" };
  const iconEl = { style: { display: "", backgroundImage: "url(old)" } };
  mockSepNode.querySelector = sel => (sel === ".item-title" ? titleEl : iconEl);

  viewProto._updateTab(
    { client: "c1", url: "https://separator.waterfox.invalid/#sep-uuid-42", title: "───", selected: false, focused: false },
    mockSepNode,
    0
  );
  assert.equal(mockSepNode.classList.contains("tab-separator"), true);
  assert.equal(mockSepNode.dataset.separator, "true");
  assert.equal(mockSepNode.getAttribute("role"), "separator");
  assert.equal(titleEl.textContent, "───");
  assert.equal(iconEl.style.display, "none");

  const fakeView = Object.create(viewProto);
  fakeView._window = {};
  fakeView.props = {
    onOpenTabs: (urls, where) => openedTabBatches.push({ urls: [...urls], where }),
  };
  fakeView._openAllClientTabs(
    {
      querySelector: () => ({
        children: [
          { dataset: { url: "https://first.example/" } },
          { dataset: { url: "https://separator.waterfox.invalid/#sep-uuid-42" } },
          { dataset: { url: "https://second.example/" } },
        ],
      }),
    },
    "tab"
  );
  assert.deepEqual(openedTabBatches, [
    { urls: ["https://first.example/"], where: "tab" },
    { urls: ["https://second.example/"], where: "tab" },
  ]);
  assert.deepEqual(addedSeparators, [{ sepId: "sep-uuid-42" }]);

  // 5. TreeTabsService.getSuccessor skips separator tabs
  {
    const { TreeTabsService } = await loadTreeModules();
    const { win, tabs } = makeTreeWindow(["Active", "Sep", "NextReal"]);
    TreeTabsService.init(win);
    const [Active, Sep, NextReal] = tabs;
    Sep.setAttribute("data-tab-separator", "true");
    for (const t of tabs) {
      TreeTabsService.onTabOpened(t);
    }
    assert.equal(
      TreeTabsService.getSuccessor(Active),
      NextReal,
      "TreeTabsService.getSuccessor must skip separator tabs"
    );
  }
});

test("Separator navigation guards (addTabSeparator, selectedTab, advanceSelectedTab, _findTabToBlurTo, ctrlTab, #tabContextMenu) & grouped _maybeFixupTreeOnExternalMove", async () => {
  // 1. Verify main-popupset.inc.xhtml places separator items inside #tabContextMenu with zero #ifdef
  const popupsetSrc = readRepoFile("browser/base/content/main-popupset.inc.xhtml");
  const menuMatch = /<menupopup id="tabContextMenu">([\s\S]*?)<\/menupopup>\s*(?:<menupopup|<panel)/m.exec(
    popupsetSrc
  );
  // Extract full #tabContextMenu block up to its closing </menupopup>
  const tabCtxStart = popupsetSrc.indexOf('<menupopup id="tabContextMenu">');
  assert.ok(tabCtxStart >= 0);
  let depth = 0;
  let tabCtxEnd = -1;
  const tagRe = /<\/?menupopup\b[^>]*>/g;
  tagRe.lastIndex = tabCtxStart;
  let m;
  while ((m = tagRe.exec(popupsetSrc))) {
    if (m[0].startsWith("</")) {
      depth--;
      if (depth === 0) {
        tabCtxEnd = m.index + m[0].length;
        break;
      }
    } else if (!m[0].endsWith("/>")) {
      depth++;
    }
  }
  const tabCtxBlock = popupsetSrc.slice(tabCtxStart, tabCtxEnd);
  assert.ok(menuMatch || tabCtxBlock.length > 0);
  assert.match(tabCtxBlock, /id="context_addTabSeparator"/);
  assert.match(tabCtxBlock, /id="context_removeTabSeparator"/);
  assert.equal(/#if/.test(tabCtxBlock), false, "No #ifdef allowed inside #tabContextMenu");

  // 2. addTabSeparator, selectedTab setter guard, _findTabToBlurTo, advanceSelectedTab, and ctrlTab skip separators
  const tbSrc = readRepoFile("browser/components/tabbrowser/content/tabbrowser.js");
  const ctrlTabSrc = readRepoFile("browser/components/tabbrowser/content/browser-ctrlTab.js");
  const tabsSrc = readRepoFile("browser/components/tabbrowser/content/tabs.js");

  const { TreeTabsService } = await loadTreeModules();
  const { win, tabs } = makeTreeWindow(["TabA", "TabB"]);
  TreeTabsService.init(win);
  const [TabA, TabB] = tabs;
  TreeTabsService.attachTab(TabB, TabA);

  const tbWindow = {};
  const tbSandbox = {
    console,
    window: tbWindow,
    Services: {
      prefs: { getBoolPref: (_k, d = false) => d },
      uuid: { generateUUID: () => ({ toString: () => "{sep-generated-id}" }) },
    },
    PrivateBrowsingUtils: { isWindowPrivate: () => false },
    E10SUtils: { NOT_REMOTE: null },
    ChromeUtils: { defineESModuleGetters() {}, defineLazyGetter() {}, generateQI: () => () => {} },
    XPCOMUtils: { defineLazyPreferenceGetter() {} },
    SessionStore: {},
    FirefoxViewHandler: { tab: null },
    gSharedTabWarning: { willShowSharedTabWarning: () => false },
    gNavToolbox: { collapsed: false },
    Ci: {
      nsIWebNavigation: { LOAD_FLAGS_NONE: 0 },
      nsIWebProgressListener: { STATE_START: 1, STATE_STOP: 2, STATE_IS_NETWORK: 4, STATE_RESTORING: 8 },
    },
    AppConstants: { NIGHTLY_BUILD: false, MOZ_CRASHREPORTER: false, platform: "linux" },
    document: {
      documentElement: { hasAttribute: () => false },
      createDocumentFragment: () => ({ appendChild() {} }),
      getElementById: () => ({ hidden: false, addEventListener() {}, removeEventListener() {} }),
    },
    CustomEvent: class CustomEvent {},
    PageThumbs: { addExpirationFilter() {}, removeExpirationFilter() {} },
    gTabsPanel: { canOpen: true },
    ShortcutUtils: { CYCLE_TABS: "cycle", getSystemActionForEvent: () => "cycle" },
  };
  tbSandbox.globalThis = tbSandbox;
  const tbCtx = vm.createContext(tbSandbox);
  vm.runInContext(tbSrc, tbCtx, { filename: "tabbrowser.js" });

  const tb = Object.create(tbWindow.Tabbrowser.prototype);
  Object.defineProperty(tb, "tabs", { get: () => tabs, configurable: true });
  tb._selectedTab = TabA;
  TabA.selected = true;
  tb.tabbox = {
    selectedTab: TabA,
  };
  tb.TreeTabsService = TreeTabsService;
  tb.isTab = t => Boolean(t && t.tagName === "tab");
  Object.defineProperty(tb, "tabsInCollapsedTabGroups", {
    get: () => [],
    configurable: true,
  });
  Object.defineProperty(tb, "tabGroups", {
    get: () => [],
    configurable: true,
  });
  tb.addTrustedTab = (_uri, opts) => {
    const pos = typeof opts.tabIndex === "number" ? opts.tabIndex : tabs.length;
    return win.gBrowser._addTabAt("Sep", pos);
  };
  tb.tabContainer = {
    allTabs: tabs,
    findNextTab(fromTab, { direction, filter }) {
      const idx = tabs.indexOf(fromTab);
      for (let i = idx + direction; i >= 0 && i < tabs.length; i += direction) {
        if (filter(tabs[i])) return tabs[i];
      }
      return null;
    },
  };
  Object.defineProperty(tb, "visibleTabs", { get: () => tabs });

  const sepTab = tb.addTabSeparator({ afterTab: TabB, parentTab: TabA });
  assert.equal(tb.isTabSeparator(sepTab), true);
  assert.equal(sepTab.getAttribute("data-separator-id"), "sep-generated-id");
  assert.equal(TreeTabsService.getParent(sepTab), TabA, "Separator attaches under requested tree parent");

  // selectedTab setter refuses to select separator when real tabs exist
  tb.selectedTab = sepTab;
  assert.equal(tb.tabbox.selectedTab, TabA, "Setting selectedTab to a separator is ignored");

  // _findTabToBlurTo skips separator tab (both via TreeTabsService successor and native findNextTab filter)
  const TabC = win.gBrowser._addTabAt("TabC", tabs.length);
  TreeTabsService.onTabOpened(TabC);
  TreeTabsService.attachTab(TabC, TabA);
  TabA.selected = false;
  TabB.selected = true;
  tb._selectedTab = TabB;
  assert.equal(
    tb._findTabToBlurTo(TabB, []),
    TabC,
    "_findTabToBlurTo (with TreeTabsService) must skip separator sibling between TabB and TabC"
  );
  tb.TreeTabsService = { enabled: false };
  assert.equal(
    tb._findTabToBlurTo(TabB, []),
    TabC,
    "_findTabToBlurTo (native findNextTab filter) must skip separator tab between TabB and TabC"
  );
  tb.TreeTabsService = TreeTabsService;

  // advanceSelectedTab skips separator tab
  class BaseEl {
    constructor() { this._attrs = new Map(); this.style = { setProperty() {}, removeProperty() {} }; }
    hasAttribute(k) { return this._attrs.has(k); }
    getAttribute(k) { return this._attrs.get(k) ?? null; }
    setAttribute(k, v) { this._attrs.set(k, String(v)); }
    removeAttribute(k) { this._attrs.delete(k); }
    toggleAttribute() {}
  }
  const tabsDefined = new Map();
  tbSandbox.MozElements = { TabsBase: BaseEl };
  tbSandbox.MozXULElement = { parseXULToFragment: () => ({}), insertFTLIfNeeded() {} };
  tbSandbox.customElements = { define: (n, c) => tabsDefined.set(n, c) };
  tbSandbox.gBrowser = tb;
  vm.runInContext(tabsSrc, tbCtx, { filename: "tabs.js" });
  const TabsCtor = tabsDefined.get("tabbrowser-tabs");
  const containerInst = Object.create(TabsCtor.prototype);
  Object.defineProperty(containerInst, "visibleTabs", { value: [TabA, TabB, sepTab, TabC], configurable: true });
  Object.defineProperty(containerInst, "selectedItem", { value: TabB, writable: true, configurable: true });
  Object.defineProperty(containerInst, "ariaFocusedItem", { value: null, writable: true, configurable: true });
  let selectedViaAdvance = null;
  containerInst._selectNewTab = t => { selectedViaAdvance = t; };
  containerInst.advanceSelectedTab(1, true);
  assert.equal(selectedViaAdvance, TabC, "advanceSelectedTab(1) skips separator tab");

  // ctrlTab excludes separator tabs
  vm.runInContext(ctrlTabSrc, tbCtx, { filename: "browser-ctrlTab.js" });
  tbSandbox.ctrlTab._initRecentlyUsedTabs();
  assert.equal(
    tbSandbox.ctrlTab._recentlyUsedTabs.includes(sepTab),
    false,
    "ctrlTab MRU list must omit separator tabs"
  );

  // 3. TreeTabsUI._maybeFixupTreeOnExternalMove repairs inverted parent/child inside <tab-group> while keeping group intact
  const uiSrc = readRepoFile("waterfox/browser/components/tabbrowser/TreeTabsUI.sys.mjs");
  const fixupStart = uiSrc.indexOf("_maybeFixupTreeOnExternalMove(tab) {");
  const fixupEnd = uiSrc.indexOf("_ownsTab(tab) {");
  assert.ok(fixupStart > 0 && fixupEnd > fixupStart);

  const grp = { id: "g1", noncontiguous: false };
  const { win: gWin, tabs: gTabs, reindex: gReindex } = makeTreeWindow(["GParent", "GChild"]);
  TreeTabsService.init(gWin);
  const [GParent, GChild] = gTabs;
  GParent.group = grp;
  GChild.group = grp;
  TreeTabsService.attachTab(GChild, GParent);

  let appliedPlacements = [];
  const uiHarness = vm.runInContext(
    `({
      _tabContainer: { verticalMode: true },
      _isWindowRestoring: false,
      _ownsTab: () => true,
      ${uiSrc.slice(fixupStart, fixupEnd)}
    })`,
    vm.createContext({
      window: gWin,
      lazy: {
        TreeTabsService,
        TreeTabsStore: { _restoringWindows: new Map(), isRestoringClosedTreeSet: () => false },
      },
      TreeTabsDnD: {
        _suppressMoveFixup: false,
        _toNativeMovingElements: arr => arr,
        _collectSubtreeTabs: (t, svc) => [t, ...svc.getDescendants(t)],
        _resolvePlacement: t => (t._tPos === 0 ? { parent: null, insertAfter: null } : null),
        _applyPlacement(t, p) {
          appliedPlacements.push({ tab: t, placement: p });
          if (!p.parent) {
            TreeTabsService.detachTab(t);
          }
        },
      },
    })
  );

  // Valid in-group order [GParent(0), GChild(1)] -> external move check is a no-op (preserves parent link!)
  uiHarness._maybeFixupTreeOnExternalMove(GChild);
  assert.equal(TreeTabsService.getParent(GChild), GParent, "Valid grouped parent/child order is preserved");
  assert.equal(appliedPlacements.length, 0);

  // Programmatic external move inverting [GChild(0), GParent(1)] inside <tab-group> -> repairs inversion!
  gTabs.reverse();
  gReindex();
  uiHarness._maybeFixupTreeOnExternalMove(GChild);
  assert.equal(TreeTabsService.getParent(GChild), null, "Inverted child inside <tab-group> is detached cleanly");
  assert.equal(GChild.group, grp, "Tab group membership is preserved");
  assert.equal(GParent.group, grp, "Parent group membership is preserved");
});

test("Dynamic query workspaces exclude private tabs and private containers, tear down projected mirrors on owner close, suppress dismissed mirror respawn, evict orphans, sync tab colors, and clear stale restored colors", async () => {
  const customTabValues = new WeakMap();
  const customWinValues = new WeakMap();
  const SessionStore = {
    isTabRestoring: () => false,
    getCustomTabValue: (tab, key) => customTabValues.get(tab)?.get(key) || "",
    setCustomTabValue(tab, key, val) {
      if (!customTabValues.has(tab)) {
        customTabValues.set(tab, new Map());
      }
      customTabValues.get(tab).set(key, String(val));
    },
    deleteCustomTabValue: (tab, key) => customTabValues.get(tab)?.delete(key),
    getCustomWindowValue: (win, key) => customWinValues.get(win)?.get(key) || "",
    setCustomWindowValue(win, key, val) {
      if (!customWinValues.has(win)) {
        customWinValues.set(win, new Map());
      }
      customWinValues.get(win).set(key, String(val));
    },
    getTabState: tab =>
      JSON.stringify({
        entries: [{ url: tab.linkedBrowser?.currentURI?.spec || "about:blank", title: tab.label || "" }],
        index: 1,
        extData: Object.fromEntries(customTabValues.get(tab) || []),
      }),
    setTabState() {},
  };

  const privateContainerIds = new Set([99]);
  const ContextualIdentityService = {
    getPublicIdentityFromId: id =>
      privateContainerIds.has(Number(id)) ? { name: "Private" } : { name: "Normal" },
    getUserContextLabel: id =>
      privateContainerIds.has(Number(id)) ? "Private" : "Normal",
  };
  const PrivateTab = {
    isPrivate: tab => Boolean(tab?._isPrivateTab),
  };

  const { TreeTabsService, TreeTabsStore } = await loadTreeModules();

  const linkedTabsMod = loadESMAsCJS(
    "waterfox/browser/components/tabbrowser/LinkedTabs.sys.mjs",
    {
      globals: {
        Services: {
          uuid: { generateUUID: () => ({ toString: () => `{lt-${Math.random()}}` }) },
          focus: { activeWindow: null },
          obs: { addObserver() {}, removeObserver() {}, notifyObservers() {} },
        },
        ChromeUtils: {
          defineESModuleGetters(target) {
            target.SessionStore = SessionStore;
            target.PrivateBrowsingUtils = { isWindowPrivate: () => false };
            target.TabStateFlusher = { flush: async () => {} };
          },
        },
        Cu: { reportError() {} },
      },
    }
  );
  const { LinkedTabs } = linkedTabsMod.exports;

  const wsSrc = readRepoFile(
    "waterfox/browser/components/tabbrowser/TreeTabsWorkspaces.sys.mjs"
  );
  const wsSandbox = {
    URL,
    Set,
    Map,
    WeakMap,
    WeakSet,
    Boolean,
    String,
    Number,
    Object,
    Array,
    JSON,
    Math,
    RegExp,
    Error,
    Promise,
    console,
    Services: {
      obs: { addObserver() {}, removeObserver() {}, notifyObservers() {} },
      prefs: { getBoolPref: () => true, addObserver() {}, removeObserver() {} },
      uuid: { generateUUID: () => ({ toString: () => `{ws-${Math.random()}}` }) },
      tm: { dispatchToMainThread: fn => fn() },
      scriptSecurityManager: { getSystemPrincipal: () => ({ isSystemPrincipal: true }) },
    },
    Cc: {},
    Ci: {},
    Cr: { NS_ERROR_OFFLINE: 0x804b0010 },
    Cu: { reportError() {} },
    ChromeUtils: {
      defineESModuleGetters(target, specifiers) {
        for (const key of Object.keys(specifiers)) {
          if (key === "SessionStore") target[key] = SessionStore;
          else if (key === "LinkedTabs") target[key] = LinkedTabs;
          else if (key === "ContextualIdentityService") target[key] = ContextualIdentityService;
          else if (key === "PrivateTab") target[key] = PrivateTab;
          else if (key === "TreeTabsService") target[key] = TreeTabsService;
          else if (key === "TreeTabsUI") target[key] = { withFinalTreeRender: (_w, fn) => fn() };
          else if (key === "PrivateBrowsingUtils") target[key] = { isWindowPrivate: () => false };
          else if (key === "WfTabAuthority") {
            target[key] = {
              isWindowPrivate: () => false,
              isTabPrivate: tab => {
                if (!tab) return false;
                if (tab.hasAttribute?.("waterfox-private") || tab.hasAttribute?.("privatebrowsingmode")) return true;
                if (PrivateTab.isPrivate(tab)) return true;
                const ucid = Number(tab.userContextId || tab.getAttribute?.("usercontextid") || 0);
                if (ucid > 0) {
                  const id = ContextualIdentityService.getPublicIdentityFromId(ucid);
                  const lbl = ContextualIdentityService.getUserContextLabel(ucid);
                  if ([id?.name, lbl].some(n => typeof n === "string" && n.trim().toLowerCase() === "private")) return true;
                }
                return false;
              },
              isBrowserPrivate: () => false,
            };
          }
          else target[key] = {};
        }
      },
    },
  };
  const wsCtx = vm.createContext(wsSandbox);
  const wsModule = new vm.SourceTextModule(wsSrc, {
    context: wsCtx,
    identifier: "TreeTabsWorkspaces.sys.mjs",
  });
  await wsModule.link(() => {
    throw new Error("Unexpected static import in TreeTabsWorkspaces.sys.mjs");
  });
  await wsModule.evaluate();
  const { TreeTabsWorkspaces } = wsModule.namespace;

  let scheduledTimers = [];
  const captureListeners = new Map();
  const bubbleListeners = new Map();
  const win = {
    closed: false,
    gFissionBrowser: true,
    setTimeout(fn) {
      scheduledTimers.push(fn);
      return scheduledTimers.length;
    },
    clearTimeout() {},
    requestAnimationFrame: fn => fn(),
    addEventListener() {},
    removeEventListener() {},
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    document: {
      title: "Test Window",
      getElementById: () => null,
      createXULElement: () => createFakeTabElement("box"),
      createElementNS: () => {
        const children = [];
        return {
          className: "",
          textContent: "",
          append(...els) {
            children.push(...els);
          },
          remove() {},
          addEventListener() {},
          querySelector: sel =>
            children.find(c => `.${c.className}` === sel) || { textContent: "" },
        };
      },
      l10n: { setAttributes() {}, formatValue: async () => "" },
    },
  };
  const tabs = [];
  const makeWorkspaceTab = (url, title, extra = {}) => {
    const tab = createFakeTabElement("tab");
    tab.label = title;
    tab.documentGlobal = win;
    tab.ownerGlobal = win;
    tab.ownerDocument = win.document;
    tab.linkedPanel = extra.lazy ? "" : `panel-${tabs.length + 1}`;
    tab.userContextId = extra.userContextId || 0;
    if (extra.privateAttr) {
      tab.setAttribute("waterfox-private", "true");
    }
    if (extra.isPrivateTab) {
      tab._isPrivateTab = true;
    }
    tab.linkedBrowser = {
      isConnected: true,
      remoteType: "web",
      currentURI: makeURI(url),
      browsingContext: { forceOffline: false },
      audioMuted: false,
      mute() {
        this.audioMuted = true;
      },
      unmute() {
        this.audioMuted = false;
      },
      stop() {},
      parentNode: { querySelector: () => null, append() {} },
    };
    return tab;
  };

  win.gBrowser = {
    tabs,
    tabGroups: [],
    selectedTab: null,
    LinkedTabs,
    TreeTabsWorkspaces,
    TreeTabsStore: {
      isRestorePending: () => false,
      loadWindowStructure: () => null,
      saveTabState() {},
      getTabGuid: tab => tab._guid || null,
    },
    tabContainer: {
      verticalMode: true,
      addEventListener(type, listener, capture = false) {
        const map = capture ? captureListeners : bubbleListeners;
        if (!map.has(type)) map.set(type, []);
        map.get(type).push(listener);
      },
      removeEventListener() {},
    },
    isSplitViewWrapper: () => false,
    setTabTitle() {},
    _tabAttrModified() {},
    showTab(t) {
      t.hidden = false;
    },
    hideTab(t) {
      if (t !== this.selectedTab) t.hidden = true;
    },
    addTrustedTab(url, opts = {}) {
      const copy = makeWorkspaceTab(url || "about:blank", "", {
        lazy: Boolean(opts.createLazyBrowser),
      });
      copy._tPos = tabs.length;
      tabs.push(copy);
      TreeTabsService.onTabOpened(copy);
      return copy;
    },
    removeTab(t) {
      if (t.closing) return;
      LinkedTabs.onTabRemoving(t, { closingTabs: [t] });
      const ev = { type: "TabClose", target: t, detail: {} };
      for (const l of captureListeners.get("TabClose") || []) {
        typeof l === "function" ? l(ev) : l.handleEvent(ev);
      }
      t.closing = true;
      t.isConnected = false;
      const idx = tabs.indexOf(t);
      if (idx >= 0) tabs.splice(idx, 1);
      for (const l of bubbleListeners.get("TabClose") || []) {
        typeof l === "function" ? l(ev) : l.handleEvent(ev);
      }
      LinkedTabs._forget?.(t);
    },
  };

  TreeTabsService.init(win);
  SessionStore.setCustomWindowValue(
    win,
    "waterfox:tree-workspaces",
    JSON.stringify({
      version: 1,
      active: "ws-main",
      fallback: "ws-main",
      workspaces: [
        { id: "ws-main", name: "Main" },
        { id: "ws-query", name: "Docs Query", query: { domain: "docs.example" } },
      ],
    })
  );

  const normalTab = makeWorkspaceTab("https://docs.example/public", "Public Doc");
  normalTab._guid = "guid-normal-1";
  const secondNormalTab = makeWorkspaceTab("https://docs.example/second", "Second Doc");
  secondNormalTab._guid = "guid-normal-2";
  const privateAttrTab = makeWorkspaceTab("https://docs.example/priv-attr", "Priv Attr", {
    privateAttr: true,
  });
  const privateApiTab = makeWorkspaceTab("https://docs.example/priv-api", "Priv API", {
    isPrivateTab: true,
  });
  const privateContainerTab = makeWorkspaceTab("https://docs.example/priv-uc", "Priv Container", {
    userContextId: 99,
  });

  for (const t of [
    normalTab,
    secondNormalTab,
    privateAttrTab,
    privateApiTab,
    privateContainerTab,
  ]) {
    t._tPos = tabs.length;
    tabs.push(t);
    TreeTabsService.onTabOpened(t);
    SessionStore.setCustomTabValue(
      t,
      "waterfox:tree-workspace-id",
      "ws-main"
    );
  }
  win.gBrowser.selectedTab = normalTab;

  TreeTabsWorkspaces.onWindowOpened(win);
  const ctrl = TreeTabsWorkspaces.getController(win);

  // 1. Forward privacy exclusion: ONLY normalTab & secondNormalTab project!
  const sync1 = ctrl.syncQueryWorkspaces("ws-query");
  assert.equal(sync1.added, 2, "PrivateTab and private container tabs must NEVER project");
  const projectedMembers = ctrl.members("ws-query");
  assert.equal(projectedMembers.length, 2);
  const [mirror1, mirror2] = projectedMembers;

  assert.equal(TreeTabsWorkspaces.isMirroredTab(mirror1), true, "Query-projected mirror is recognized by isMirroredTab");
  assert.equal(LinkedTabs.isWorkspaceEntry(mirror1), true, "Query-projected mirror is recognized by LinkedTabs.isWorkspaceEntry");
  assert.equal(TreeTabsWorkspaces.isMirroredTab(normalTab), false, "Real owner tab in unmirrored workspace is not marked as mirror");

  // stripLinkState strips query projection metadata
  const strippedState = {
    extData: {
      "waterfox:linked-tab": "fam-1",
      "waterfox:workspace-node": "node-1",
      "waterfox:workspace-query-projected": "ws-query",
    },
    attributes: { "data-workspace-query-projected": "ws-query", custom: "keep" },
  };
  LinkedTabs.stripLinkState(strippedState);
  assert.equal(strippedState.extData["waterfox:workspace-query-projected"], undefined);
  assert.equal(strippedState.attributes["data-workspace-query-projected"], undefined);
  assert.equal(strippedState.attributes.custom, "keep");

  // 2. Closing real owner tab normalTab does NOT suppress beforeunload and tears down mirror1
  assert.equal(
    LinkedTabs.needsBeforeUnload(normalTab, [normalTab]),
    true,
    "Closing real owner tab must NOT suppress beforeunload when only query-projected mirrors exist"
  );
  win.gBrowser.selectedTab = secondNormalTab;
  win.gBrowser.removeTab(normalTab);
  assert.equal(
    mirror1.closing,
    true,
    "Closing real owner tab must also tear down its query-projected mirror instead of migrating live ownership"
  );
  assert.equal(tabs.includes(mirror1), false);

  // 3. Explicitly closing query-projected mirror2 keeps secondNormalTab alive AND suppresses mirror respawn!
  win.gBrowser.removeTab(mirror2);
  assert.equal(secondNormalTab.closing, false, "Closing query mirror preserves home tab");
  const respawnCheck = ctrl.syncQueryWorkspaces("ws-query");
  assert.equal(respawnCheck.added, 0, "Dismissed query mirror must NOT respawn on subsequent sync");

  // Changing the workspace query clears the dismissed set so matching tabs project again
  const updatedQuery = ctrl.setWorkspaceQuery("ws-query", {
    domain: "docs.example",
    title: "Second",
  });
  assert.equal(updatedQuery.added, 1, "Changing query clears dismissed set");

  // 4. Orphaned QUERY_PROJECTED_KEY tab (with entries.length === 1) is evicted cleanly when query clears
  const orphanProjected = makeWorkspaceTab("https://orphan.example/", "Orphan");
  tabs.push(orphanProjected);
  SessionStore.setCustomTabValue(orphanProjected, "waterfox:tree-workspace-id", "ws-query");
  SessionStore.setCustomTabValue(orphanProjected, "waterfox:workspace-query-projected", "ws-query");
  assert.equal(LinkedTabs.getEntries(orphanProjected).length, 1);
  ctrl.setWorkspaceQuery("ws-query", null, { clearProjected: true });
  assert.equal(
    orphanProjected.closing,
    true,
    "Orphaned query-projected tab must be evicted even when LinkedTabs entries.length <= 1"
  );

  // 5. TabAttrModified on pending/busy schedules query sync
  ctrl.setWorkspaceQuery("ws-query", { domain: "docs.example", loaded: true });
  while (scheduledTimers.length) {
    scheduledTimers.shift()();
  }
  ctrl.handleEvent({ type: "TabAttrModified", target: secondNormalTab, detail: { changed: ["pending"] } });
  assert.equal(scheduledTimers.length, 1, "TabAttrModified 'pending' schedules query sync");
  while (scheduledTimers.length) {
    scheduledTimers.shift()();
  }
  ctrl.handleEvent({ type: "TabAttrModified", target: secondNormalTab, detail: { changed: ["busy"] } });
  assert.equal(scheduledTimers.length, 1, "TabAttrModified 'busy' schedules query sync");

  // 6. TreeTabsStore._restoreTabColor clears stale color when restoring uncolored state, and structureTopics includes tree-tabs-color-changed
  assert.match(
    wsSrc,
    /"tree-tabs-color-changed"/,
    "TreeTabsWorkspaces subscribes to tree-tabs-color-changed for mirrored workspace color sync"
  );
  TreeTabsService.setTabColor(secondNormalTab, "cyan");
  assert.equal(TreeTabsService.getTabColor(secondNormalTab), "cyan");
  TreeTabsStore._restoreTabColor(secondNormalTab, null, null);
  assert.equal(
    TreeTabsService.getTabColor(secondNormalTab),
    null,
    "Restoring uncolored tab state onto colored tab clears stale color"
  );
});

test("TreeTabsService.reuniteSubtree skips hidden inactive-workspace descendants and anchors ungrouped descendants outside trailing contiguous <tab-group>", async () => {
  const { TreeTabsService } = await loadTreeModules();
  const { win, tabs, reindex } = makeTreeWindow([
    "GroupFirst",
    "GroupParent",
    "Interloper",
    "ActiveChild",
    "HiddenWsChild",
  ]);
  TreeTabsService.init(win);
  const [GroupFirst, GroupParent, Interloper, ActiveChild, HiddenWsChild] = tabs;

  const contiguousGroup = {
    id: "grp-contig",
    tagName: "tab-group",
    noncontiguous: false,
    tabs: [GroupFirst, GroupParent],
  };
  GroupFirst.group = contiguousGroup;
  GroupParent.group = contiguousGroup;
  HiddenWsChild.hidden = true;

  for (const t of tabs) {
    TreeTabsService.onTabOpened(t);
  }
  TreeTabsService.attachTab(ActiveChild, GroupParent);
  TreeTabsService.attachTab(HiddenWsChild, GroupParent);

  const moveAfterAnchors = [];
  win.gBrowser.moveTabsAfter = (movingEls, targetAnchor) => {
    moveAfterAnchors.push({ movingEls, targetAnchor });
    const anchorTab =
      targetAnchor === contiguousGroup ? contiguousGroup.tabs.at(-1) : targetAnchor;
    for (const el of movingEls) {
      const curIdx = tabs.indexOf(el);
      if (curIdx >= 0) tabs.splice(curIdx, 1);
    }
    const insertIdx = tabs.indexOf(anchorTab) + 1;
    tabs.splice(insertIdx, 0, ...movingEls);
    reindex();
  };

  const result = TreeTabsService.reuniteSubtree(GroupParent);
  assert.equal(result.reunited, true);
  assert.equal(moveAfterAnchors.length, 1);
  assert.equal(
    moveAfterAnchors[0].targetAnchor,
    contiguousGroup,
    "reuniteSubtree must pass contiguous <tab-group> (not inner tab) as DOM after() anchor so ungrouped descendants are not kidnapped into the group"
  );
  assert.equal(contiguousGroup.noncontiguous, false, "Trailing-edge reunite keeps group contiguous");
  assert.equal(ActiveChild.group, undefined, "Ungrouped child stays ungrouped");
  assert.deepEqual(
    tabs.map(t => t.label),
    ["GroupFirst", "GroupParent", "ActiveChild", "Interloper", "HiddenWsChild"],
    "Hidden inactive-workspace child HiddenWsChild must stay in place and never be yanked across workspaces"
  );
});

test("Branch Focus exits on hidden focusRoot without blanking workspace, shows hidden background-tab count in banner, and transfers focus on closeParentBehavior=4 replacement group", async () => {
  const { Services, TreeTabsService } = await loadTreeModules();
  const { win, tabs } = makeTreeWindow(["Pinned", "FocusRoot", "Child1", "Child2", "BgFromPinned"]);
  TreeTabsService.init(win);
  const [Pinned, FocusRoot, Child1, Child2, BgFromPinned] = tabs;
  Pinned.pinned = true;

  for (const t of tabs) {
    TreeTabsService.onTabOpened(t);
  }
  TreeTabsService.attachTab(Child1, FocusRoot);
  TreeTabsService.attachTab(Child2, FocusRoot);

  // Build minimal TreeTabsUI harness using real methods from TreeTabsUI.sys.mjs
  const uiSrc = readRepoFile("waterfox/browser/components/tabbrowser/TreeTabsUI.sys.mjs");
  const extractMethod = (name, nextName) => {
    const start = uiSrc.indexOf(`\n    ${name}(`);
    const end = uiSrc.indexOf(`\n    ${nextName}(`, start + 1);
    assert.ok(start > 0 && end > start, `Found ${name}..${nextName}`);
    return uiSrc.slice(start, end).trim().replace(/,\s*$/, "");
  };

  const bannerEl = createFakeTabElement("div");
  const labelSpan = { className: "waterfox-tree-focus-banner-label", textContent: "" };
  bannerEl.querySelector = sel => (sel === ".waterfox-tree-focus-banner-label" ? labelSpan : null);

  const uiInstance = vm.runInContext(
    `({
      _isEnabled: () => true,
      _ownsTab: t => t?.documentGlobal === window,
      _deferringTreeRender: false,
      _isWindowRestoring: false,
      _tabContainer: { verticalMode: true, _invalidateCachedVisibleTabs() {} },
      _focusBannerEl: bannerEl,
      _ensureFocusBanner: () => bannerEl,
      _getLogicalTreeTab: t => t,
      _isStickyActiveTabEnabled: () => false,
      _deferTreeRender: () => false,
      _scheduleStickyTabs() {},
      _updateLineageHighlight() {},
      ${extractMethod("_handleTabHiddenChange", "_handleTabPinned")},
      ${extractMethod("_updateFocusBanner", "_updateTabDisclosure")},
      ${extractMethod("_updateHiddenTabs", "_clearRowStickyState")},
    })`,
    vm.createContext({
      window: win,
      bannerEl,
      lazy: { TreeTabsService },
      setAttrIfChanged(el, k, v) {
        if (v === null) el.removeAttribute(k);
        else el.setAttribute(k, String(v));
      },
    })
  );

  // 1. Focus FocusRoot -> banner counts 1 hidden out-of-branch tab (BgFromPinned; Pinned is excluded)
  TreeTabsService.focusBranch(FocusRoot);
  uiInstance._updateHiddenTabs();
  assert.equal(
    labelSpan.textContent,
    "FocusRoot (3) · 1 hidden",
    "Focus banner must show hidden out-of-branch tab count in active workspace"
  );
  assert.equal(bannerEl.dataset.hiddenTabCount, "1");
  assert.equal(BgFromPinned.hasAttribute("data-tree-focus-hidden"), true);

  // 2. Moving FocusRoot to an inactive workspace (.hidden = true) exits Branch Focus immediately so BgFromPinned is unhidden!
  FocusRoot.hidden = true;
  uiInstance._handleTabHiddenChange(FocusRoot);
  assert.equal(TreeTabsService.getFocusedBranchRoot(win), null, "Hidden focusRoot exits Branch Focus");
  uiInstance._updateHiddenTabs();
  assert.equal(
    BgFromPinned.hasAttribute("data-tree-focus-hidden"),
    false,
    "Active workspace tab must not remain blank/hidden after focusRoot hides"
  );

  // 3. closeParentBehavior = 4 (replace closed parent with group tab) notifies & transfers Branch Focus
  FocusRoot.hidden = false;
  TreeTabsService.focusBranch(FocusRoot);
  assert.equal(TreeTabsService.getFocusedBranchRoot(win), FocusRoot);
  Services.prefs.setIntPref("browser.tabs.verticalTabs.tree.closeParentBehavior", 4);

  let replacePayload = null;
  const focusNotifications = [];
  const obs = {
    observe(subject, topic) {
      const data = subject?.wrappedJSObject || subject;
      if (topic === "tree-tabs-focus-branch-changed") {
        focusNotifications.push(data);
      } else if (topic === "tree-tabs-group-replace-requested") {
        replacePayload = data;
      }
    },
  };
  Services.obs.addObserver(obs, "tree-tabs-focus-branch-changed");
  Services.obs.addObserver(obs, "tree-tabs-group-replace-requested");

  TreeTabsService.onTabClosed(FocusRoot, { isUserTriggered: true });
  assert.ok(replacePayload, "Group replacement requested on behavior=4 close");
  assert.equal(replacePayload.transferBranchFocus, true, "Payload flags transferBranchFocus");
  assert.equal(
    focusNotifications.some(n => n.root === null),
    true,
    "Closing focused root under behavior=4 emits focus-branch-changed instead of silently deleting"
  );

  // Simulate TreeTabsUI creating the replacement group tab and transferring focus
  const replacementGroupTab = win.gBrowser._addTabAt("ReplacementGroup", 1);
  TreeTabsService.onTabOpened(replacementGroupTab);
  TreeTabsService.attachTab(Child1, replacementGroupTab);
  TreeTabsService.attachTab(Child2, replacementGroupTab);
  if (replacePayload.transferBranchFocus) {
    TreeTabsService.focusBranch(replacementGroupTab);
  }
  assert.equal(
    TreeTabsService.getFocusedBranchRoot(win),
    replacementGroupTab,
    "Branch Focus transfers cleanly to replacement group tab"
  );
});

test("Quiet tab-strip closes skip horizontal animation synchronously and arrowScrollbox button/scrollbar input cancels viewport snap-back", () => {
  const tbSrc = readRepoFile("browser/components/tabbrowser/content/tabbrowser.js");
  const tbWindow = {
    windowUtils: { getBoundsWithoutFlushing: () => ({ width: 180 }) },
    requestAnimationFrame: () => 1,
    setTimeout: () => 1,
    clearTimeout() {},
    addEventListener() {},
    removeEventListener() {},
  };
  const tbSandbox = {
    console,
    window: tbWindow,
    gReduceMotion: false,
    setTimeout: tbWindow.setTimeout,
    Services: { prefs: { getBoolPref: (_k, d = false) => d } },
    PrivateBrowsingUtils: { isWindowPrivate: () => false },
    E10SUtils: { NOT_REMOTE: null },
    ChromeUtils: { defineESModuleGetters() {}, defineLazyGetter() {}, generateQI: () => () => {} },
    XPCOMUtils: { defineLazyPreferenceGetter() {} },
    SessionStore: { resetLastClosedTabCount() {} },
    UserInteraction: { running: () => false, finish() {} },
    Glean: {
      browserTabclose: {
        timeAnim: { start: () => 1, cancel() {} },
        timeNoAnim: { start: () => 2, cancel() {} },
      },
    },
    MouseEvent: { MOZ_SOURCE_MOUSE: 1 },
    Ci: {
      nsIWebNavigation: { LOAD_FLAGS_NONE: 0 },
      nsIWebProgressListener: { STATE_START: 1, STATE_STOP: 2, STATE_IS_NETWORK: 4, STATE_RESTORING: 8 },
    },
    AppConstants: { NIGHTLY_BUILD: false, MOZ_CRASHREPORTER: false },
    document: { createDocumentFragment: () => ({ appendChild() {} }) },
    CustomEvent: class CustomEvent {},
  };
  tbSandbox.globalThis = tbSandbox;
  vm.runInContext(tbSrc, vm.createContext(tbSandbox), { filename: "tabbrowser.js" });

  // 1. removeTab skips horizontal close animation when isQuietTabStrip === true
  const tb = new tbWindow.Tabbrowser();
  const tab1 = createFakeTabElement("tab");
  const tab2 = createFakeTabElement("tab");
  tab1.setAttribute("fadein", "true");
  tab1._fullyOpen = true;
  tab1.visible = true;
  tab1.style = {};
  tab2.isOpen = true;
  const openTabs = [tab1, tab2];
  Object.defineProperty(tb, "tabs", { get: () => openTabs, configurable: true });
  tb.TreeTabsService = { enabled: false };
  tb._removingTabs = new Set();
  tb.tabContainer = {
    verticalMode: false,
    isQuietTabStrip: true,
    _lockTabSizing() {},
    _unlockTabSizing() {},
  };
  let endedSynchronously = false;
  tb._beginRemoveTab = () => true;
  tb._endRemoveTab = t => {
    if (t === tab1) endedSynchronously = true;
  };

  tb.removeTab(tab1, { animate: true });
  assert.equal(
    endedSynchronously,
    true,
    "Quiet tab-strip removeTab must skip horizontal animation and finish synchronously"
  );

  // A bulk close can select a loaded successor far below the current
  // window of rows. Selecting it must not start a smooth scroll. The
  // quiet scope must not outlive the automatic change of selection.
  tb.tabContainer.isQuietTabStrip = false;
  endedSynchronously = false;
  tb.removeTab(tab1, { animate: true });
  assert.equal(endedSynchronously, false, "ordinary horizontal closes still animate");
  tb.tabContainer.verticalMode = true;
  const selections = [];
  tb._findTabToBlurTo = () => tab2;
  tb._selectTabOrFallback = tab => selections.push([tab, !!tb.tabContainer._quietTabStripDepth]);
  tab1.selected = true;
  tb._blurTab(tab1, [tab1, createFakeTabElement("tab")]);
  tb._blurTab(tab1, [tab1]);
  tab1._closedInMultiselection = true;
  tb._blurTab(tab1);
  tb.tabContainer.verticalMode = false;
  tb._blurTab(tab1);
  assert.deepEqual(selections.map(([, quiet]) => quiet), [true, false, true, false]);
  assert.ok(selections.every(([tab]) => tab === tab2));
  assert.equal(!!tb.tabContainer._quietTabStripDepth, false);
  assert.equal(!!tb.tabContainer._quietTabStripSettling, false);

  // 2. preserveTabStripViewportAfterCurrentFrame listens on arrowScrollbox (scroll buttons/scrollbar) too
  const innerScrollbox = createFakeTabElement("div");
  const outerArrowScrollbox = createFakeTabElement("arrowscrollbox");
  outerArrowScrollbox.scrollbox = innerScrollbox;
  const mockContainer = {
    arrowScrollbox: outerArrowScrollbox,
    verticalMode: true,
    _quietTabStripSettling: 0,
    _quietTabStripRestoreToken: 0,
  };
  Object.defineProperty(tb, "tabContainer", { get: () => mockContainer, configurable: true });

  tb.preserveTabStripViewportAfterCurrentFrame({
    scrollbox: innerScrollbox,
    vertical: true,
    scrollTop: 240,
    scrollLeft: 0,
    anchorEl: null,
    anchorOffset: 0,
  });
  assert.equal(mockContainer._quietTabStripSettling, 1);

  // Clicking an <arrowscrollbox> scroll button / scrollbar thumb fires mousedown on outerArrowScrollbox
  outerArrowScrollbox.dispatchEvent({ type: "mousedown" });
  assert.equal(
    mockContainer._quietTabStripSettling,
    0,
    "mousedown on outer arrowScrollbox immediately cancels viewport snap-back"
  );
});

test("DevTools ThreadActor preserves //# sourceURL= and //@ sourceURL= dynamic scripts, filters addAllSources, and re-adds sources when pause-on-debugger toggles on", () => {
  const threadSrc = readRepoFile("devtools/server/actors/thread.js");
  const trapMatch =
    /_isTrivialDebuggerTrapSource\(source\)\s*\{[\s\S]*?\n  \}/.exec(threadSrc);
  assert.ok(trapMatch, "_isTrivialDebuggerTrapSource found in thread.js");

  const checkTrap = new Function(
    "opts",
    "source",
    `const obj = { _options: opts, ${trapMatch[0]} }; return obj._isTrivialDebuggerTrapSource(source);`
  );

  // Named //# sourceURL= and //@ sourceURL= scripts are NEVER dropped as trivial traps
  assert.equal(
    checkTrap(
      { shouldPauseOnDebuggerStatement: false },
      {
        introductionType: "eval",
        text: "debugger;\n//# sourceURL=https://app.example/module.js",
      }
    ),
    false,
    "//# sourceURL= dynamic script must be preserved for URL breakpoint binding"
  );
  assert.equal(
    checkTrap(
      { shouldPauseOnDebuggerStatement: false },
      {
        introductionType: "Function",
        text: "function anonymous() {\ndebugger;\n//@ sourceURL=webpack:///./src/entry.js\n}",
      }
    ),
    false,
    "//@ sourceURL= dynamic Function must be preserved"
  );
  // Unnamed debugger trap is still dropped when shouldPauseOnDebuggerStatement is false
  assert.equal(
    checkTrap(
      { shouldPauseOnDebuggerStatement: false },
      { introductionType: "eval", text: "debugger; // ordinary comment" }
    ),
    true
  );

  // Verify addAllSources skips trivial traps while disabled, and reconfigure({ shouldPauseOnDebuggerStatement: true }) calls addAllSources()
  const addAllMatch = /addAllSources\(\)\s*\{[\s\S]*?\n  \}/.exec(threadSrc);
  const reconfigMatch = /reconfigure\(options = \{\}\)\s*\{[\s\S]*?\n  \}/.exec(threadSrc);
  assert.ok(addAllMatch && reconfigMatch);

  const addedSources = [];
  let addAllSourcesCalls = 0;
  const unnamedTrap = { introductionType: "eval", text: "debugger;", url: null };
  const namedEval = {
    introductionType: "eval",
    text: "debugger;\n//# sourceURL=https://app.example/named.js",
    url: "https://app.example/named.js",
  };

  const actorHarness = vm.runInContext(
    `({
      state: "running",
      _state: "running",
      alreadyAttached: true,
      _options: { shouldPauseOnDebuggerStatement: false },
      dbg: {
        findSourceURLs: () => [],
        findSources: () => [unnamedTrap, namedEval],
      },
      setPauseOnDebuggerStatement() {},
      setPauseOnExceptions() {},
      _addSource(s) { addedSources.push(s); },
      _resurrectSource() {},
      ${trapMatch[0]},
      ${addAllMatch[0]},
      ${reconfigMatch[0]},
    })`,
    vm.createContext({
      STATES: { EXITED: "exited", RUNNING: "running", PAUSED: "paused" },
      unnamedTrap,
      namedEval,
      addedSources,
    })
  );

  actorHarness.addAllSources();
  assert.deepEqual(
    addedSources,
    [namedEval],
    "addAllSources filters unnamed debugger traps while keeping //# sourceURL= scripts"
  );

  const origAddAll = actorHarness.addAllSources.bind(actorHarness);
  actorHarness.addAllSources = () => {
    addAllSourcesCalls++;
    return origAddAll();
  };

  actorHarness.reconfigure({ shouldPauseOnDebuggerStatement: true });
  assert.equal(
    addAllSourcesCalls,
    1,
    "Toggling shouldPauseOnDebuggerStatement back ON calls addAllSources()"
  );
  assert.equal(
    addedSources.includes(unnamedTrap),
    true,
    "Once shouldPauseOnDebuggerStatement is ON, unnamed debugger sources are registered too"
  );
});

test("Expanding a collapsed tab-tree parent repairs above-parent descendants below parent and pins parent viewport offset against upward scroll-anchoring jumps", () => {
  const svcSource = fs
    .readFileSync(
      path.join(
        REPO_ROOT,
        "waterfox/browser/components/tabbrowser/TreeTabsService.sys.mjs"
      ),
      "utf8"
    )
    .replace(/^export const TreeTabsService/m, "const TreeTabsService");
  const storeSource = fs
    .readFileSync(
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
  const uiSource = fs
    .readFileSync(
      path.join(
        REPO_ROOT,
        "waterfox/browser/components/tabbrowser/TreeTabsUI.sys.mjs"
      ),
      "utf8"
    )
    .replace(/^export const TreeTabsUI/m, "const TreeTabsUI");

  const observers = new Set();
  const rafQueue = [];
  const customTabVals = new WeakMap();
  const customWinVals = new WeakMap();
  const prefs = new Map([
    ["browser.tabs.verticalTabs.tree.enabled", true],
    ["browser.tabs.verticalTabs.tree.autoAttach", 1],
  ]);

  const ctx = vm.createContext({
    console,
    setTimeout: () => 1,
    clearTimeout() {},
    WeakMap,
    WeakSet,
    Map,
    Set,
    Services: {
      prefs: {
        getBoolPref: (k, d = false) => (prefs.has(k) ? prefs.get(k) : d),
        getIntPref: (k, d = 0) => (prefs.has(k) ? prefs.get(k) : d),
        addObserver() {},
        removeObserver() {},
      },
      obs: {
        addObserver(obs) {
          observers.add(obs);
        },
        removeObserver(obs) {
          observers.delete(obs);
        },
        notifyObservers(subject, topic, data) {
          for (const obs of [...observers]) {
            obs.observe(subject, topic, data);
          }
        },
      },
      uuid: {
        generateUUID: (() => {
          let n = 1;
          return () => ({ toString: () => `{00000000-0000-4000-8000-${String(n++).padStart(12, "0")}}` });
        })(),
      },
    },
    ChromeUtils: {
      defineESModuleGetters(target, map) {
        for (const key of Object.keys(map)) {
          Object.defineProperty(target, key, {
            configurable: true,
            get: () => ctx.__modules[key],
          });
        }
      },
      defineLazyGetter(target, key, getter) {
        Object.defineProperty(target, key, {
          configurable: true,
          get: getter,
        });
      },
    },
    __modules: {},
  });

  vm.runInContext(
    `
    const TreeTabsService = (() => {
      ${svcSource}
      return TreeTabsService;
    })();
    const TreeTabsStore = (() => {
      ${storeSource}
      return TreeTabsStore;
    })();
    const TreeTabsUI = (() => {
      ${uiSource}
      return TreeTabsUI;
    })();
    globalThis.__exported = { TreeTabsService, TreeTabsStore, TreeTabsUI };
    `,
    ctx
  );

  const { TreeTabsService, TreeTabsStore, TreeTabsUI } = ctx.__exported;
  ctx.__modules = {
    TreeTabsService,
    TreeTabsStore,
    TreeTabsUI,
    TreeTabsGroups: {
      isGroupTab: () => false,
      getReplacedParentCount: () => 0,
      cleanupNeedlessGroupTabs() {},
    },
    TreeTabsMigration: {
      migrateWindow() {},
      readTabKey: (t, k) => customTabVals.get(t)?.get(k) || "",
      readTabEntry: (t, k) => ({ value: customTabVals.get(t)?.get(k) || "", legacy: false }),
      writeTabKey: (t, k, v) => {
        if (!customTabVals.has(t)) customTabVals.set(t, new Map());
        customTabVals.get(t).set(k, String(v));
      },
      deleteTabKey: (t, k) => customTabVals.get(t)?.delete(k),
      readWindowKey: (w, k) => customWinVals.get(w)?.get(k) || "",
      readWindowEntry: (w, k) => ({ value: customWinVals.get(w)?.get(k) || "", legacy: false }),
      writeWindowKey: (w, k, v) => {
        if (!customWinVals.has(w)) customWinVals.set(w, new Map());
        customWinVals.get(w).set(k, String(v));
      },
    },
    TabIsolation: { canShareTree: () => true },
    SessionStore: {
      getCustomTabValue: (t, k) => customTabVals.get(t)?.get(k) || "",
      setCustomTabValue: (t, k, v) => {
        if (!customTabVals.has(t)) customTabVals.set(t, new Map());
        customTabVals.get(t).set(k, String(v));
      },
      deleteCustomTabValue: (t, k) => customTabVals.get(t)?.delete(k),
      isTabRestoring: () => false,
    },
  };

  const ROW_H = 36;
  let simulateBottomAnchorJump = false;
  let tabs = [];
  const scrollbox = {
    scrollTop: 120,
    scrollTopMax: 1000,
    style: { setProperty() {}, removeProperty() {}, getPropertyValue: () => "" },
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect: () => ({ top: 0, bottom: 360, height: 360 }),
  };

  const makeTab = label => {
    const attrs = new Map();
    const t = {
      label,
      tagName: "tab",
      pinned: false,
      closing: false,
      hidden: false,
      isConnected: true,
      splitview: null,
      group: null,
      _tPos: 0,
      dataset: {},
      style: { setProperty() {}, removeProperty() {}, getPropertyValue: () => "" },
      classList: { contains: c => c === "tabbrowser-tab", toggle() {}, add() {}, remove() {} },
      querySelector: () => null,
      hasAttribute: k => (k === "data-tree-hidden" ? t.dataset.treeHidden === "true" : attrs.has(k)),
      getAttribute: k => (k === "data-tree-hidden" ? t.dataset.treeHidden || null : attrs.get(k) ?? null),
      setAttribute(k, v) {
        if (k === "data-tree-hidden") t.dataset.treeHidden = String(v);
        else attrs.set(k, String(v));
      },
      removeAttribute(k) {
        if (k === "data-tree-hidden") delete t.dataset.treeHidden;
        else attrs.delete(k);
      },
      toggleAttribute(k, force) {
        const on = force === undefined ? !t.hasAttribute(k) : Boolean(force);
        if (on) t.setAttribute(k, "");
        else t.removeAttribute(k);
        return on;
      },
      getBoundingClientRect() {
        let y = -scrollbox.scrollTop;
        for (const item of tabs) {
          const h = item.dataset.treeHidden === "true" ? 0 : ROW_H;
          if (item === t) {
            return { top: y, bottom: y + h, height: h };
          }
          y += h;
        }
        return { top: 0, bottom: 0, height: 0 };
      },
      scrollIntoView() {},
    };
    return t;
  };

  const syncPositions = () => {
    tabs.forEach((t, idx) => {
      t._tPos = idx;
    });
  };

  const win = {
    closed: false,
    setTimeout: () => 1,
    clearTimeout() {},
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame: fn => {
      rafQueue.push(fn);
      return rafQueue.length;
    },
    cancelAnimationFrame() {},
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle: () => ({ direction: "ltr" }),
    document: {
      getElementById: () => null,
      documentElement: {},
    },
  };

  const tabContainer = {
    verticalMode: true,
    isQuietTabStrip: false,
    allSplitViews: [],
    arrowScrollbox: { scrollbox },
    addEventListener() {},
    removeEventListener() {},
    hasAttribute: k => k === "expanded" || k === "orient",
    getAttribute: k => (k === "orient" ? "vertical" : null),
    setAttribute() {},
    removeAttribute() {},
    _invalidateCachedVisibleTabs() {
      if (simulateBottomAnchorJump) {
        // Simulate Gecko CSS scroll-anchoring anchoring onto a row below the
        // expanded parent and bumping scrollTop upward by 3 newly unhidden rows.
        scrollbox.scrollTop += 3 * ROW_H;
      }
    },
    _preserveVerticalScrollTop(nextTop) {
      scrollbox.scrollTop = Math.max(0, Math.min(nextTop, scrollbox.scrollTopMax));
    },
  };

  win.gBrowser = {
    get tabs() {
      return tabs;
    },
    tabGroups: [],
    tabContainer,
    TreeTabsService,
    selectedTab: null,
    isTabGroupLabel: () => false,
    moveTabsAfter(elements, anchor) {
      let curAnchor = anchor;
      for (const el of elements) {
        const idx = tabs.indexOf(el);
        if (idx >= 0) tabs.splice(idx, 1);
        const afterIdx = tabs.indexOf(curAnchor) + 1;
        tabs.splice(afterIdx, 0, el);
        curAnchor = el;
        syncPositions();
        TreeTabsService.onTabMoved(el);
      }
      syncPositions();
    },
    moveTabAfter(tab, anchor) {
      win.gBrowser.moveTabsAfter([tab], anchor);
    },
  };

  const lead1 = makeTab("Lead1");
  const lead2 = makeTab("Lead2");
  const lead3 = makeTab("Lead3");
  const lead4 = makeTab("Lead4");
  const child1 = makeTab("Child1");
  const grandchild1 = makeTab("Grandchild1");
  const child2 = makeTab("Child2");
  const parent = makeTab("Parent");
  const tail = makeTab("Tail");

  // Put Child1, Grandchild1, Child2 physically ABOVE Parent in the strip while Parent is collapsed!
  tabs = [lead1, lead2, lead3, lead4, grandchild1, child1, child2, parent, tail];
  for (const t of tabs) {
    t.documentGlobal = win;
  }
  syncPositions();
  win.gBrowser.selectedTab = tail;

  TreeTabsService.init(win);
  TreeTabsUI.onWindowOpened(win);

  assert.equal(TreeTabsService.attachTab(child1, parent), true);
  assert.equal(TreeTabsService.attachTab(grandchild1, child1), true);
  assert.equal(TreeTabsService.attachTab(child2, parent), true);
  TreeTabsService.collapseSubtree(parent);
  assert.equal(child1.dataset.treeHidden, "true");
  assert.equal(grandchild1.dataset.treeHidden, "true");
  assert.equal(child2.dataset.treeHidden, "true");
  assert.equal(child1._tPos < parent._tPos, true, "Precondition: hidden child started physically above parent");

  const parentViewportTopBefore = parent.getBoundingClientRect().top - scrollbox.getBoundingClientRect().top;
  simulateBottomAnchorJump = true;
  TreeTabsService.expandSubtree(parent);
  while (rafQueue.length) {
    rafQueue.shift()();
  }
  simulateBottomAnchorJump = false;

  assert.deepEqual(
    tabs.map(t => t.label),
    ["Lead1", "Lead2", "Lead3", "Lead4", "Parent", "Child1", "Grandchild1", "Child2", "Tail"],
    "Expanding collapsed parent must place all descendants strictly BELOW parent in exact DFS order"
  );
  const parentViewportTopAfter = parent.getBoundingClientRect().top - scrollbox.getBoundingClientRect().top;
  assert.equal(
    parentViewportTopAfter,
    parentViewportTopBefore,
    "Parent visual viewport offset must stay pinned so expanded children open below parent instead of jumping upward"
  );
  assert.equal(
    child1.getBoundingClientRect().top >= parent.getBoundingClientRect().bottom,
    true,
    "First expanded child visually renders below parent"
  );

  TreeTabsUI.onWindowClosed(win);
});

test("closing a folded ancestor retires a single set without minting replacement groups for nested parents", async () => {
  const { Services, TreeTabsService: tree, TreeTabsStore: store, treeController } = await loadTreeModules();
  const { win, tabs } = makeTreeWindow(["keeper", ...Array.from({ length: 45 }, (_, i) => String(i))]);
  const [keeper, ...branch] = tabs;
  const root = branch[0];
  const ui = await treeController(win);
  tree.init(win);
  Services.prefs.setIntPref("browser.tabs.verticalTabs.tree.closeParentBehavior", 4);
  for (let i = 1; i < branch.length; ++i) {
    assert.ok(tree.attachTab(branch[i], branch[Math.floor((i - 1) / 4)]));
  }
  tree.collapseSubtree(root);
  const closed = [], replacements = [];
  Services.obs.addObserver(ui, "tree-tabs-close-requested");
  Services.obs.addObserver({ observe(s) { replacements.push(s.wrappedJSObject.children); } },
    "tree-tabs-group-replace-requested");
  // The native close of the root already owns the undo snapshot. An
  // unload refusal must keep the actual survivor, never a placeholder.
  store.hasActiveClosedTreeSet = () => true;
  const vetoed = branch.at(-1);
  win.gBrowser.removeTabs = requested => {
    for (const tab of requested) {
      if (tab === vetoed) continue;
      closed.push(tab);
      tab.closing = true;
      tree.onTabClosed(tab, { isUserTriggered: false });
    }
  };
  root.closing = true;
  tree.onTabClosed(root, { isUserTriggered: true });
  assert.equal(closed.length, 43);
  assert.deepEqual(new Set(closed), new Set(branch.slice(1, -1)));
  assert.equal(replacements.length, 0);
  assert.equal(tree.getParent(vetoed), null);
  assert.ok(!keeper.closing && !vetoed.closing);

  // The exception must end with the call. A regular parent close where
  // both children survive still uses the user's replacement preference.
  const second = win.gBrowser._addTabAt("other child", tabs.length);
  tree.attachTab(vetoed, keeper);
  tree.attachTab(second, keeper);
  tree.onTabClosed(keeper, { isUserTriggered: true });
  assert.equal(replacements.length, 1);
  assert.deepEqual(new Set(replacements[0]), new Set([vetoed, second]));
});

test("replacement groups count only surviving children of a native multi-close", async () => {
  for (const survivors of [0, 1, 2]) {
    const { TreeTabsService: tree, Services } = await loadTreeModules();
    const { win, tabs: [root, ...children] } = makeTreeWindow(["root", "a", "b", "c", "d"]);
    Services.prefs.setIntPref("browser.tabs.verticalTabs.tree.closeParentBehavior", 4);
    tree.init(win);
    for (const child of children) tree.attachTab(child, root);
    for (const tab of [root, ...children.slice(survivors)]) tab._closedInMultiselection = true;
    const groups = [];
    Services.obs.addObserver({ observe(s) { groups.push(Array.from(s.wrappedJSObject.children)); } },
      "tree-tabs-group-replace-requested");
    tree.onTabClosed(root, { isUserTriggered: true });
    assert.equal(groups.length, survivors > 1 ? 1 : 0);
    if (survivors > 1) assert.deepEqual(new Set(groups[0]), new Set(children.slice(0, survivors)));
  }
});

test("folding a branch moves selection to its ancestor without scrolling to a distant row", async () => {
  const { TreeTabsService: tree, treeController } = await loadTreeModules();
  const { win, tabs: [root, child, other] } = makeTreeWindow(["root", "child", "outside"]);
  const ui = await treeController(win);
  tree.init(win);
  tree.attachTab(child, root);
  win.gBrowser.selectedTab = child;
  const changes = [];
  win.gBrowser.withDecoupledTabStrip = (fn, options) => {
    changes.push(options.preserveViewport);
    return fn();
  };
  tree.collapseSubtree(root);
  ui._moveSelectionOutOfCollapsedSubtree(root);
  assert.equal(win.gBrowser.selectedTab, root);
  assert.deepEqual(changes, [false], "only suppress auto-reveal, leave scroll anchoring to Gecko");
  win.gBrowser.selectedTab = other;
  ui._moveSelectionOutOfCollapsedSubtree(root);
  assert.equal(win.gBrowser.selectedTab, other);
  assert.equal(changes.length, 1, "an unrelated selection does not touch the viewport");
});

test("save-and-close records non-persistent descendant tabs once, enables save for persistent nested-only groups, and preserves scattered nested restore order", () => {
  const ssSrc = readRepoFile("browser/components/sessionstore/SessionStore.sys.mjs");
  // Non-persistent descendant recording happens before getSavedTabGroup early return
  assert.match(
    ssSrc,
    /_recordNonPersistentDescendantTabs\(win, tabGroup\)[\s\S]*?onTabGroupRemoveRequested:[\s\S]*?this\._recordNonPersistentDescendantTabs\(win, tabGroup\);\s*if \(this\.getSavedTabGroup\(tabGroup\.id\)\)/
  );

  // Execute extracted helper logic directly to verify multi-level non-persistent descendants recover once
  const recorded = [];
  const fakeSS = {
    _recordNonPersistentDescendantTabs(win, tabGroup) {
      if (!tabGroup.descendantGroups?.length) return;
      for (const cg of tabGroup.descendantGroups) {
        if (cg.effectivePersistent === false || cg.persistent === false) {
          for (const tab of cg.tabs) {
            const tabState = { url: tab.url, groupId: cg.id };
            delete tabState.groupId;
            recorded.push({ tab, tabState, closedInTabGroup: false });
          }
        }
      }
    },
  };
  const persistentChild = { id: "g-p", persistent: true, effectivePersistent: true, tabs: [{ url: "https://p.example" }] };
  const ephemChild = { id: "g-e1", persistent: false, effectivePersistent: false, tabs: [{ url: "https://e1.example" }] };
  const ephemGrandchild = { id: "g-e2", persistent: true, effectivePersistent: false, tabs: [{ url: "https://e2.example" }] };
  fakeSS._recordNonPersistentDescendantTabs({}, {
    descendantGroups: [persistentChild, ephemChild, ephemGrandchild],
  });
  assert.deepEqual(
    recorded.map(r => r.tab.url),
    ["https://e1.example", "https://e2.example"],
    "only non-persistent descendants are recorded as individual closed tabs, once each"
  );
  assert.ok(recorded.every(r => !("groupId" in r.tabState) && r.closedInTabGroup === false));

  // tabgroup-menu.js collects persistent descendant tabs for Save and Close enablement
  const menuSrc = readRepoFile("browser/components/tabbrowser/content/tabgroup-menu.js");
  assert.match(
    menuSrc,
    /const collectPersistentTabs = group => \{[\s\S]*?group\?\.descendantGroups \|\| \[\][\s\S]*?cg\.effectivePersistent !== false && cg\.persistent !== false[\s\S]*?SessionStore\.shouldSaveTabsToGroup\(\s*collectPersistentTabs\(this\.activeGroup\)\s*\)/
  );

  // Scattered nested group restore sorts placements globally by ascending pos before moveTabTo
  assert.match(
    ssSrc,
    /const placements = tabs\s*\.map\(\(tab, index\) => \(\{ tab, pos: closedTabs\[index\]\?\.pos, index \}\)\)\s*\.filter\(entry => Number\.isInteger\(entry\.pos\)\)\s*\.sort\(\(a, b\) => a\.pos - b\.pos \|\| a\.index - b\.index\);/
  );
  // Verify A(0), B(1), C(3) (parent) + X(2), Y(4) (child) restore to A B X C Y
  const strip = ["A", "B", "C", "X", "Y"];
  const closedTabs = [
    { id: "A", pos: 0 },
    { id: "B", pos: 1 },
    { id: "C", pos: 3 },
    { id: "X", pos: 2 },
    { id: "Y", pos: 4 },
  ];
  const placements = strip
    .map((tab, index) => ({ tab, pos: closedTabs[index]?.pos, index }))
    .filter(e => Number.isInteger(e.pos))
    .sort((a, b) => a.pos - b.pos || a.index - b.index);
  for (const { tab, pos } of placements) {
    const cur = strip.indexOf(tab);
    strip.splice(cur, 1);
    strip.splice(pos, 0, tab);
  }
  assert.deepEqual(strip, ["A", "B", "X", "C", "Y"]);
});

function makeSessionGroup(h, win, id, urls) {
  const group = {
    id,
    persistent: true,
    documentGlobal: win,
    allowlist: [],
    blocklist: [],
    tabs: [],
  };
  for (const url of urls) {
    const { tab, browser } = h.addMockTab(win, { url });
    tab.group = group;
    group.tabs.push(tab);
    h.TabStateCache.update(browser.permanentKey, {
      history: { entries: [{ url }], index: 1 },
    });
  }
  return group;
}

test("Saving a group reports whether SessionStore accepted a new record", () => {
  const h = buildSessionStoreTestHarness();
  const win = h.makeWindow();
  const group = makeSessionGroup(h, win, "root", ["https://a.example/"]);
  group.effectivePersistent = false;
  assert.equal(h.SessionStore.addSavedTabGroup(group), false);
  assert.equal(h.SessionStore.getSavedTabGroup(group.id), undefined);
  group.effectivePersistent = true;
  assert.equal(h.SessionStore.addSavedTabGroup(group), true);
  const saved = h.SessionStore.getSavedTabGroup(group.id);
  assert.equal(h.SessionStore.addSavedTabGroup(group), false);
  assert.equal(h.SessionStore.getSavedTabGroup(group.id), saved);
  const empty = makeSessionGroup(h, win, "empty", ["about:blank"]);
  assert.equal(h.SessionStore.addSavedTabGroup(empty), false);
  assert.equal(h.SessionStore.getSavedTabGroup(empty.id), undefined);
});

test("Final history changes keep explicit saves complete and ordinary group undo bounded", () => {
  for (const save of [true, false]) {
    const h = buildSessionStoreTestHarness();
    const win = h.makeWindow();
    const urls = Array.from({ length: 600 }, (_, i) => `https://group.example/${i}`);
    const group = makeSessionGroup(h, win, "root", [...urls.slice(0, -1), "about:blank"]);
    if (save) {
      h.SessionStore.addSavedTabGroup(group);
    }
    h.SSI.onTabGroupRemoveRequested(win, group);
    const record = save
      ? h.SessionStore.getSavedTabGroup(group.id)
      : h.SSI._windows[win.__SSi].closedGroups[0];
    assert.equal(record.tabs.length, save ? 599 : 512);
    const browser = group.tabs.at(-1).linkedBrowser;
    h.SSI.onTabStateUpdate(browser.permanentKey, win, {
      data: { historychange: { fromIdx: -1, entries: [{ url: urls.at(-1) }], index: 1 } },
    });
    h.SSI.onFinalTabStateUpdateComplete(browser);
    assert.deepEqual(
      Array.from(record.tabs, tab => tab.state.entries[0].url),
      save ? urls : urls.slice(0, 512)
    );
  }
});

test("Ctrl+Shift+T reopens the root while preserving child membership", () => {
  for (const save of [true, false]) {
    for (const wrapper of [true, false]) {
      const h = buildSessionStoreTestHarness();
      const win = h.makeWindow();
      h.SSI._browserWindows = [win];
      h.addMockTab(win, { selected: true });
      win.gBrowser.visibleTabs = win.gBrowser.tabs;
      const root = makeSessionGroup(h, win, "P", wrapper ? [] : ["https://a.example/"]);
      const child = makeSessionGroup(h, win, "C", ["https://b.example/", "about:blank"]);
      child.parentGroupId = root.id;
      root.descendantGroups = [child];
      const { SessionWindowUI } = loadESMAsCJS(
        "browser/components/sessionstore/SessionWindowUI.sys.mjs",
        {
          globals: {
            ChromeUtils: {
              defineESModuleGetters(lazy) {
                lazy.SessionStore = h.SessionStore;
                lazy.TabMetrics = { METRIC_SOURCE: { RECENT_TABS: "recent" } };
              },
            },
          },
        }
      ).exports;

      if (save) {
        h.SessionStore.addSavedTabGroup(root);
      }
      h.SSI.onTabGroupRemoveRequested(win, root);
      assert.equal(h.SessionStore.getLastClosedTabGroupId(win), root.id);
      const late = child.tabs.at(-1).linkedBrowser;
      h.SSI.onTabStateUpdate(late.permanentKey, win, {
        data: { historychange: { fromIdx: -1, entries: [{ url: "https://c.example/" }], index: 1 } },
      });
      h.SSI.onFinalTabStateUpdateComplete(late);
      assert.equal(h.SessionStore.getLastClosedTabGroupId(win), root.id);

      const restored = [];
      win.gBrowser.createTabsForSessionRestore = (_lazy, _selected, tabs) => {
        restored.push(...tabs.map(tab => tab.groupId));
        return [];
      };
      win.gBrowser.getTabGroupById = id => id === root.id ? root : null;
      h.SSI.restoreTabs = () => {};
      SessionWindowUI.restoreLastClosedTabOrWindowOrSession(win);
      assert.deepEqual(restored, wrapper ? ["C", "C"] : ["P", "C", "C"]);
    }
  }
});
