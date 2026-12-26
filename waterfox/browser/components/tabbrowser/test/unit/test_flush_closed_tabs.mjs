/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../../../..");
const SESSIONSTORE_DIR = path.join(REPO_ROOT, "browser/components/sessionstore");
const TABBROWSER_DIR = path.join(
  REPO_ROOT,
  "waterfox/browser/components/tabbrowser"
);

if (typeof DOMException.isInstance !== "function") {
  DOMException.isInstance = err => err instanceof DOMException;
}

const prefs = new Map([
  ["browser.sessionstore.persist_closed_tabs_between_sessions", true],
  ["browser.sessionstore.max_tabs_undo", 25],
  ["browser.sessionstore.max_windows_undo", 5],
  ["browser.sessionstore.closedTabsFromAllWindows", false],
  ["browser.sessionstore.closedTabsFromClosedWindows", true],
  ["browser.sessionstore.interval", 15000],
  ["browser.sessionstore.interval.idle", 3600000],
  ["browser.sessionstore.idleDelay", 180],
  ["browser.sessionstore.max_upgrade_backups", 3],
  ["browser.sessionstore.upgradeBackup.maxUpgradeBackups", 3],
  ["browser.sessionstore.max_serialize_back", 10],
  ["browser.sessionstore.max_serialize_forward", -1],
  ["browser.sessionstore.resume_from_crash", true],
  ["browser.sessionstore.resume_session_once", false],
  ["browser.sessionstore.cleanup.forget_closed_after", 1209600000],
  ["browser.startup.page", 3],
  ["privacy.sanitize.sanitizeOnShutdown", false],
  ["privacy.clearOnShutdown.cookies", false],
  ["browser.tabs.verticalTabs.tree.enabled", true],
]);
const prefListeners = new Map();

function setPref(name, value) {
  const prev = prefs.get(name);
  prefs.set(name, value);
  for (const fn of prefListeners.get(name) || []) {
    fn(name, prev, value);
  }
}

const observers = new Map();
const openBrowserWindows = [];

const vfsFiles = new Map();
const vfsDirs = new Set(["/profile"]);

function normPosix(p) {
  return path.posix.normalize(p);
}

globalThis.PathUtils = {
  profileDir: "/profile",
  join: (...parts) => normPosix(path.posix.join(...parts)),
  filename: p => path.posix.basename(p),
  parent: p => path.posix.dirname(p),
};

globalThis.IOUtils = {
  profileBeforeChange: {
    addBlocker() {},
    removeBlocker() {},
  },
  async makeDirectory(p) {
    vfsDirs.add(normPosix(p));
  },
  async getChildren(p, { ignoreAbsent = false } = {}) {
    const dir = normPosix(p);
    if (!vfsDirs.has(dir)) {
      if (ignoreAbsent) {
        return [];
      }
      throw new DOMException(`Missing dir ${dir}`, "NotFoundError");
    }
    const out = [];
    for (const file of vfsFiles.keys()) {
      if (path.posix.dirname(file) === dir) {
        out.push(file);
      }
    }
    return out;
  },
  async read(p) {
    const np = normPosix(p);
    if (!vfsFiles.has(np)) {
      throw new DOMException(`Not found: ${np}`, "NotFoundError");
    }
    return new Uint8Array(vfsFiles.get(np));
  },
  async readUTF8(p) {
    return new TextDecoder().decode(await globalThis.IOUtils.read(p));
  },
  async write(p, bytes, options = {}) {
    const np = normPosix(p);
    vfsDirs.add(path.posix.dirname(np));
    if (options.backupFile && vfsFiles.has(np)) {
      const bp = normPosix(options.backupFile);
      vfsDirs.add(path.posix.dirname(bp));
      vfsFiles.set(bp, new Uint8Array(vfsFiles.get(np)));
    }
    vfsFiles.set(np, new Uint8Array(bytes));
    return bytes.byteLength;
  },
  async writeUTF8(p, text, options = {}) {
    return globalThis.IOUtils.write(
      p,
      new TextEncoder().encode(text),
      options
    );
  },
  async writeJSON(p, obj, options = {}) {
    return globalThis.IOUtils.writeUTF8(p, JSON.stringify(obj), options);
  },
  async stat(p) {
    const np = normPosix(p);
    if (vfsFiles.has(np)) {
      return { type: "regular", size: vfsFiles.get(np).byteLength };
    }
    if (vfsDirs.has(np)) {
      return { type: "directory", size: 0 };
    }
    throw new DOMException(`Not found: ${np}`, "NotFoundError");
  },
  async move(src, dst) {
    const ns = normPosix(src);
    const nd = normPosix(dst);
    if (!vfsFiles.has(ns)) {
      throw new DOMException(`Not found: ${ns}`, "NotFoundError");
    }
    vfsDirs.add(path.posix.dirname(nd));
    vfsFiles.set(nd, vfsFiles.get(ns));
    vfsFiles.delete(ns);
  },
  async copy(src, dst) {
    const ns = normPosix(src);
    const nd = normPosix(dst);
    if (!vfsFiles.has(ns)) {
      throw new DOMException(`Not found: ${ns}`, "NotFoundError");
    }
    vfsDirs.add(path.posix.dirname(nd));
    vfsFiles.set(nd, new Uint8Array(vfsFiles.get(ns)));
  },
  async remove(p, { recursive = false, ignoreAbsent = true } = {}) {
    const np = normPosix(p);
    if (vfsFiles.has(np)) {
      vfsFiles.delete(np);
      return;
    }
    if (recursive) {
      for (const f of Array.from(vfsFiles.keys())) {
        if (f.startsWith(np + "/")) {
          vfsFiles.delete(f);
        }
      }
      vfsDirs.delete(np);
      return;
    }
    if (!ignoreAbsent) {
      throw new DOMException(`Not found: ${np}`, "NotFoundError");
    }
  },
};

class FakeDOMWindow {}

let uuidSeq = 1;
globalThis.Ci = {
  nsIDOMWindow: FakeDOMWindow,
  nsIUserIdleService: {},
  nsIInterfaceRequestor: {},
  nsIAppWindow: {},
  nsIWebBrowserChrome: {
    CHROME_TITLEBAR: 1,
    CHROME_WINDOW_CLOSE: 2,
    CHROME_TOOLBAR: 4,
    CHROME_LOCATIONBAR: 8,
    CHROME_PERSONAL_TOOLBAR: 16,
    CHROME_STATUSBAR: 32,
    CHROME_MENUBAR: 64,
    CHROME_WINDOW_RESIZE: 128,
    CHROME_WINDOW_MINIMIZE: 256,
    CHROME_SCROLLBARS: 512,
    CHROME_PRIVATE_WINDOW: 1024,
    CHROME_NON_PRIVATE_WINDOW: 2048,
    CHROME_ALWAYS_ON_TOP: 4096,
    CHROME_EXTRA: 8192,
    CHROME_CENTER_SCREEN: 16384,
    CHROME_DEPENDENT: 32768,
    CHROME_MODAL: 65536,
  },
};
globalThis.Cr = { NS_ERROR_INVALID_ARG: 0x80070057 };
globalThis.Cc = {
  "@mozilla.org/widget/useridleservice;1": {
    getService: () => ({
      addIdleObserver() {},
      removeIdleObserver() {},
    }),
  },
};
globalThis.Cu = {
  cloneInto: obj => structuredClone(obj),
  reportError() {},
};
globalThis.Components = {
  returnCode: 0,
  Exception(message, result) {
    const err = new Error(message);
    err.result = result;
    return err;
  },
};
globalThis.Glean = new Proxy(
  {},
  {
    get: () =>
      new Proxy(
        {},
        {
          get: () => ({
            start: () => 1,
            stopAndAccumulate() {},
            accumulateSingleSample() {},
            accumulate() {},
            record() {},
            set() {},
            add() {},
            true: { add() {} },
            false: { add() {} },
            open_recent: { add() {} },
            sessionRestoreInitialized: { set() {} },
          }),
        }
      ),
  }
);

const L10N_STRINGS = {
  "recently-closed-menu-reopen-all-tabs": "Reopen All Tabs",
  "recently-closed-menu-reopen-all-windows": "Reopen All Windows",
  "recently-closed-menu-clear-all-tabs": "Clear Recently Closed Tabs",
  "recently-closed-menu-clear-all-windows": "Clear Recently Closed Windows",
  "recently-closed-panel-reopen-all-tabs": "Reopen all tabs",
  "recently-closed-panel-reopen-all-windows": "Reopen all windows",
  "recently-closed-panel-clear-all-tabs": "Clear recently closed tabs",
  "recently-closed-panel-clear-all-windows": "Clear recently closed windows",
  "recently-closed-window-panel-tooltip": "Closed Window",
};

globalThis.Localization = class {
  formatValueSync(id) {
    return L10N_STRINGS[id] || id;
  }
};

globalThis.Services = {
  appinfo: { platformBuildID: "20261226000000" },
  telemetry: { msSinceProcessStart: () => 42 },
  prefs: {
    getBoolPref: (k, d = false) => (prefs.has(k) ? Boolean(prefs.get(k)) : d),
    setBoolPref: (k, v) => setPref(k, Boolean(v)),
    getIntPref: (k, d = 0) => (prefs.has(k) ? Number(prefs.get(k)) : d),
    getCharPref: (k, d = "") => (prefs.has(k) ? String(prefs.get(k)) : d),
    setCharPref: (k, v) => setPref(k, String(v)),
    prefHasUserValue: k => prefs.has(k),
    clearUserPref: k => prefs.delete(k),
    addObserver() {},
    removeObserver() {},
    getBranch(prefix) {
      return {
        getBoolPref: (k, d = false) =>
          globalThis.Services.prefs.getBoolPref(prefix + k, d),
        setBoolPref: (k, v) =>
          globalThis.Services.prefs.setBoolPref(prefix + k, v),
        getIntPref: (k, d = 0) =>
          globalThis.Services.prefs.getIntPref(prefix + k, d),
        addObserver() {},
        removeObserver() {},
      };
    },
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
      for (const obs of Array.from(observers.get(topic) || [])) {
        if (typeof obs === "function") {
          obs(subject, topic, data);
        } else {
          obs.observe?.(subject, topic, data);
        }
      }
    },
  },
  wm: {
    getEnumerator: () => openBrowserWindows,
    getMostRecentBrowserWindow: () => openBrowserWindows[0] || null,
  },
  uuid: {
    generateUUID: () => ({ toString: () => `{uuid-${uuidSeq++}}` }),
  },
  io: {
    newURI(spec) {
      const u = new URL(spec);
      const scheme = u.protocol.replace(/:$/, "");
      return {
        spec: u.href,
        scheme,
        asciiHost: u.hostname,
        displayHost: u.hostname,
        schemeIs: s => scheme === s,
      };
    },
  },
};

globalThis.__mockModules = {
  PrivateBrowsingUtils: {
    permanentPrivateBrowsing: false,
    isWindowPrivate: win => Boolean(win?.isPrivate),
    isBrowserPrivate: br => Boolean(br?.ownerGlobal?.isPrivate),
  },
  XPCOMUtils: {
    defineLazyServiceGetters(target, services) {
      for (const prop of Object.keys(services || {})) {
        target[prop] = {};
      }
    },
    defineLazyPreferenceGetter(target, prop, pref, def = false, onUpdate) {
      Object.defineProperty(target, prop, {
        configurable: true,
        get: () => (prefs.has(pref) ? prefs.get(pref) : def),
      });
      if (typeof onUpdate === "function") {
        if (!prefListeners.has(pref)) {
          prefListeners.set(pref, []);
        }
        prefListeners.get(pref).push((_name, prev, latest) =>
          onUpdate(pref, prev, latest)
        );
      }
    },
  },
  AppConstants: { platform: "linux", NIGHTLY_BUILD: false },
  TabMetrics: {
    METRIC_SOURCE: { UNKNOWN: "unknown", RECENT_TABS: "recent" },
    METRIC_TABS_LAYOUT: { VERTICAL: "vertical", HORIZONTAL: "horizontal" },
    METRIC_GROUP_TYPE: { SAVED: "saved" },
    METRIC_REOPEN_TYPE: { SAVED: "saved", DELETED: "deleted" },
  },
  PrivacyLevel: {
    privacyLevel: 0,
    canSave: () => true,
  },
  PrivacyFilter: {
    filterPrivateWindowsAndTabs(state) {
      state.windows = (state.windows || []).filter(w => !w.isPrivate);
    },
    filterFormData: d => d,
    filterSessionStorageData: d => d,
    filterCanonicalUrl: u => u,
  },
  HistoryTree: {
    valid: () => false,
  },
  LinkedTabs: {
    isAlias: () => false,
    getClosingState: () => null,
    getOwner: t => t,
    getLinkId: () => null,
    getContentBrowser: t => t?.linkedBrowser || null,
  },
  TabIsolation: {
    canShareTree: () => true,
    isIsolated: () => false,
  },
  PlacesUIUtils: {
    getImageURL: u => u,
  },
  AIWindow: {
    isAIWindowActiveAndEnabled: () => false,
    isAIWindowActive: () => false,
  },
  TabStateFlusher: {
    resolveAll() {},
    flush: () => Promise.resolve(),
    flushWindow: () => Promise.resolve(),
  },
  SessionCookies: {
    collect: () => [],
    restore() {},
  },
  SessionStartup: {
    NO_SESSION: 0,
    DEFER_SESSION: 3,
    sessionType: 0,
    state: null,
    willRestore: () => false,
    isAutomaticRestoreEnabled: () => false,
    onceInitialized: Promise.resolve(),
    previousRestore: false,
  },
  TabCrashHandler: {
    willShowCrashedTab: () => false,
  },
  ViewSourceBrowser: {
    isViewSource: () => false,
  },
  setTimeout: globalThis.setTimeout,
  sessionStoreLogger: {
    isDebug: false,
    debug() {},
    info() {},
    warn() {},
    error() {},
  },
  AboutNewTab: { newTabURL: "about:newtab" },
  HomePage: { get: () => "about:home" },
  DevToolsShim: { saveDevToolsSession() {}, restoreDevToolsSession() {} },
  BrowserWindowTracker: {
    getTopWindow: () => openBrowserWindows[0] || null,
    orderedWindows: openBrowserWindows,
  },
  AsyncShutdown: {
    profileBeforeChange: { addBlocker() {}, removeBlocker() {} },
    quitApplicationGranted: { addBlocker() {}, removeBlocker() {} },
  },
  E10SUtils: {
    serializePrincipal: () => "principal",
    serializeReferrerInfo: () => null,
    serializePolicyContainer: () => null,
  },
  SessionStoreHelper: {
    buildSessionHistory: () => null,
  },
  TreeTabsGroups: {
    isGroupTab: () => false,
    cleanupEmptyGroupTabs() {},
  },
  CustomizableUI: {
    addShortcut() {},
  },
};

const REAL_MODULE_MAP = new Map([
  [
    "resource:///modules/sessionstore/GlobalState.sys.mjs",
    pathToFileURL(path.join(SESSIONSTORE_DIR, "GlobalState.sys.mjs")).href,
  ],
  [
    "resource:///modules/sessionstore/RunState.sys.mjs",
    pathToFileURL(path.join(SESSIONSTORE_DIR, "RunState.sys.mjs")).href,
  ],
  [
    "resource:///modules/sessionstore/SessionFile.sys.mjs",
    pathToFileURL(path.join(SESSIONSTORE_DIR, "SessionFile.sys.mjs")).href,
  ],
  [
    "resource:///modules/sessionstore/SessionWriter.sys.mjs",
    pathToFileURL(path.join(SESSIONSTORE_DIR, "SessionWriter.sys.mjs")).href,
  ],
  [
    "resource:///modules/sessionstore/SessionSaver.sys.mjs",
    pathToFileURL(path.join(SESSIONSTORE_DIR, "SessionSaver.sys.mjs")).href,
  ],
  [
    "resource:///modules/sessionstore/SessionTabRecords.sys.mjs",
    pathToFileURL(path.join(SESSIONSTORE_DIR, "SessionTabRecords.sys.mjs")).href,
  ],
  [
    "resource:///modules/sessionstore/SessionStore.sys.mjs",
    pathToFileURL(path.join(SESSIONSTORE_DIR, "SessionStore.sys.mjs")).href,
  ],
  [
    "resource:///modules/sessionstore/TabAttributes.sys.mjs",
    pathToFileURL(path.join(SESSIONSTORE_DIR, "TabAttributes.sys.mjs")).href,
  ],
  [
    "resource:///modules/sessionstore/TabState.sys.mjs",
    pathToFileURL(path.join(SESSIONSTORE_DIR, "TabState.sys.mjs")).href,
  ],
  [
    "resource:///modules/sessionstore/TabStateCache.sys.mjs",
    pathToFileURL(path.join(SESSIONSTORE_DIR, "TabStateCache.sys.mjs")).href,
  ],
  [
    "resource:///modules/sessionstore/TabGroupState.sys.mjs",
    pathToFileURL(path.join(SESSIONSTORE_DIR, "TabGroupState.sys.mjs")).href,
  ],
  [
    "resource:///modules/sessionstore/SessionWindowUI.sys.mjs",
    pathToFileURL(path.join(SESSIONSTORE_DIR, "SessionWindowUI.sys.mjs")).href,
  ],
  [
    "resource:///modules/TreeTabsMigration.sys.mjs",
    pathToFileURL(path.join(TABBROWSER_DIR, "TreeTabsMigration.sys.mjs")).href,
  ],
  [
    "resource:///modules/TreeTabsService.sys.mjs",
    pathToFileURL(path.join(TABBROWSER_DIR, "TreeTabsService.sys.mjs")).href,
  ],
  [
    "resource:///modules/TreeTabsStore.sys.mjs",
    pathToFileURL(path.join(TABBROWSER_DIR, "TreeTabsStore.sys.mjs")).href,
  ],
]);

const VIRTUAL_STUBS = new Map([
  [
    "resource://gre/modules/Timer.sys.mjs",
    `export const setTimeout = (...args) => {
       const t = globalThis.setTimeout(...args);
       t?.unref?.();
       return t;
     };
     export const clearTimeout = globalThis.clearTimeout;
     export const requestIdleCallback = fn => setTimeout(fn, 0);
     export const cancelIdleCallback = id => globalThis.clearTimeout(id);`,
  ],
  [
    "resource://gre/modules/XPCOMUtils.sys.mjs",
    "export const XPCOMUtils = globalThis.__mockModules.XPCOMUtils;",
  ],
  [
    "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
    "export const PrivateBrowsingUtils = globalThis.__mockModules.PrivateBrowsingUtils;",
  ],
  [
    "resource://gre/modules/AppConstants.sys.mjs",
    "export const AppConstants = globalThis.__mockModules.AppConstants;",
  ],
  [
    "moz-src:///browser/components/tabbrowser/TabMetrics.sys.mjs",
    "export const TabMetrics = globalThis.__mockModules.TabMetrics;",
  ],
  [
    "resource://gre/modules/sessionstore/PrivacyFilter.sys.mjs",
    "export const PrivacyFilter = globalThis.__mockModules.PrivacyFilter;",
  ],
  [
    "resource://gre/modules/sessionstore/HistoryTree.sys.mjs",
    "export const HistoryTree = globalThis.__mockModules.HistoryTree;",
  ],
  [
    "resource:///modules/sessionstore/SessionLogger.sys.mjs",
    `export const sessionStoreLogger = {
       isDebug: false,
       debug() {},
       warn() {},
       error() {},
     };`,
  ],
]);

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (REAL_MODULE_MAP.has(specifier)) {
      return { url: REAL_MODULE_MAP.get(specifier), shortCircuit: true };
    }
    if (VIRTUAL_STUBS.has(specifier)) {
      return {
        url: `data:text/javascript,${encodeURIComponent(VIRTUAL_STUBS.get(specifier))}`,
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});

const loadedRegistry = new Map();

globalThis.ChromeUtils = {
  encodeURIForSrcset: u => u,
  shouldResistFingerprinting: () => false,
  generateQI: () =>
    function () {
      return this;
    },
  defineLazyGetter(target, prop, getter) {
    let computed = false;
    let value;
    Object.defineProperty(target, prop, {
      configurable: true,
      get() {
        if (!computed) {
          value = getter();
          computed = true;
        }
        return value;
      },
    });
  },
  defineESModuleGetters(target, specifiers) {
    for (const [prop, spec] of Object.entries(specifiers)) {
      Object.defineProperty(target, prop, {
        configurable: true,
        get() {
          if (prop in globalThis.__mockModules) {
            return globalThis.__mockModules[prop];
          }
          const mod = loadedRegistry.get(spec);
          if (mod && prop in mod) {
            return mod[prop];
          }
          return {};
        },
      });
    }
  },
};

// Direct ESM imports of all real modules without source carving or node:vm.
const RunStateMod = await import(
  pathToFileURL(path.join(SESSIONSTORE_DIR, "RunState.sys.mjs")).href
);
const SessionTabRecordsMod = await import(
  pathToFileURL(path.join(SESSIONSTORE_DIR, "SessionTabRecords.sys.mjs")).href
);
const SessionWriterMod = await import(
  pathToFileURL(path.join(SESSIONSTORE_DIR, "SessionWriter.sys.mjs")).href
);
const SessionFileMod = await import(
  pathToFileURL(path.join(SESSIONSTORE_DIR, "SessionFile.sys.mjs")).href
);
const SessionSaverMod = await import(
  pathToFileURL(path.join(SESSIONSTORE_DIR, "SessionSaver.sys.mjs")).href
);
const TabStateCacheMod = await import(
  pathToFileURL(path.join(SESSIONSTORE_DIR, "TabStateCache.sys.mjs")).href
);
const TabAttributesMod = await import(
  pathToFileURL(path.join(SESSIONSTORE_DIR, "TabAttributes.sys.mjs")).href
);
const TabStateMod = await import(
  pathToFileURL(path.join(SESSIONSTORE_DIR, "TabState.sys.mjs")).href
);
const TabGroupStateMod = await import(
  pathToFileURL(path.join(SESSIONSTORE_DIR, "TabGroupState.sys.mjs")).href
);
const SessionStoreMod = await import(
  pathToFileURL(path.join(SESSIONSTORE_DIR, "SessionStore.sys.mjs")).href
);
const RecentlyClosedMod = await import(
  pathToFileURL(
    path.join(SESSIONSTORE_DIR, "RecentlyClosedTabsAndWindowsMenuUtils.sys.mjs")
  ).href
);
const CustomizableWidgetsMod = await import(
  pathToFileURL(
    path.join(
      REPO_ROOT,
      "browser/components/customizableui/CustomizableWidgets.sys.mjs"
    )
  ).href
);
const TreeTabsMigrationMod = await import(
  pathToFileURL(path.join(TABBROWSER_DIR, "TreeTabsMigration.sys.mjs")).href
);
const TreeTabsServiceMod = await import(
  pathToFileURL(path.join(TABBROWSER_DIR, "TreeTabsService.sys.mjs")).href
);
const TreeTabsStoreMod = await import(
  pathToFileURL(path.join(TABBROWSER_DIR, "TreeTabsStore.sys.mjs")).href
);
const TreeTabsUIMod = await import(
  pathToFileURL(path.join(TABBROWSER_DIR, "TreeTabsUI.sys.mjs")).href
);

for (const [spec, mod] of [
  ["resource:///modules/sessionstore/RunState.sys.mjs", RunStateMod],
  [
    "resource:///modules/sessionstore/SessionTabRecords.sys.mjs",
    SessionTabRecordsMod,
  ],
  ["resource:///modules/sessionstore/SessionWriter.sys.mjs", SessionWriterMod],
  ["resource:///modules/sessionstore/SessionFile.sys.mjs", SessionFileMod],
  ["resource:///modules/sessionstore/SessionSaver.sys.mjs", SessionSaverMod],
  ["resource:///modules/sessionstore/TabStateCache.sys.mjs", TabStateCacheMod],
  ["resource:///modules/sessionstore/TabAttributes.sys.mjs", TabAttributesMod],
  ["resource:///modules/sessionstore/TabState.sys.mjs", TabStateMod],
  ["resource:///modules/sessionstore/TabGroupState.sys.mjs", TabGroupStateMod],
  ["resource:///modules/sessionstore/SessionStore.sys.mjs", SessionStoreMod],
  [
    "resource:///modules/sessionstore/RecentlyClosedTabsAndWindowsMenuUtils.sys.mjs",
    RecentlyClosedMod,
  ],
  ["resource:///modules/TreeTabsMigration.sys.mjs", TreeTabsMigrationMod],
  ["resource:///modules/TreeTabsService.sys.mjs", TreeTabsServiceMod],
  ["resource:///modules/TreeTabsStore.sys.mjs", TreeTabsStoreMod],
]) {
  loadedRegistry.set(spec, mod);
}

const { RunState } = RunStateMod;
const { SessionTabRecords } = SessionTabRecordsMod;
const { SessionFile } = SessionFileMod;
const { SessionSaver } = SessionSaverMod;
const { TabStateCache } = TabStateCacheMod;
const { SessionStore } = SessionStoreMod;
const { RecentlyClosedTabsAndWindowsMenuUtils } = RecentlyClosedMod;
const { TreeTabsService } = TreeTabsServiceMod;
const { TreeTabsStore } = TreeTabsStoreMod;
const { TreeTabsUI } = TreeTabsUIMod;

SessionStore.init();
await SessionFile.read();
if (RunState.isStopped) {
  RunState.setRunning();
}

function makeElement(tagName) {
  const attrs = new Map();
  const classes = new Set();
  const listeners = new Map();
  const children = [];
  const el = {
    tagName,
    localName: tagName,
    id: "",
    className: "",
    hidden: false,
    disabled: false,
    children,
    get childElementCount() {
      return children.length;
    },
    style: {
      setProperty() {},
    },
    classList: {
      add: (...tokens) => tokens.forEach(t => classes.add(t)),
      remove: (...tokens) => tokens.forEach(t => classes.delete(t)),
      contains: t => classes.has(t),
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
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
    addEventListener(type, fn) {
      if (!listeners.has(type)) {
        listeners.set(type, []);
      }
      listeners.get(type).push(fn);
    },
    dispatchCommand(win) {
      for (const fn of listeners.get("command") || []) {
        fn({ target: { documentGlobal: win, ownerGlobal: win }, view: win });
      }
    },
    appendChild(child) {
      if (child?.isFragment) {
        children.push(...child.children);
        child.children.length = 0;
      } else {
        children.push(child);
      }
      return child;
    },
  };
  return el;
}

function createRegisteredWindow({ isPrivate = false } = {}) {
  const win = new FakeDOMWindow();
  win.isPrivate = isPrivate;
  win.closed = false;
  win.browsingContext = { isDocumentPiP: false };
  win.toolbar = { visible: true };
  win.screenX = 0;
  win.screenY = 0;
  win.outerWidth = 1280;
  win.outerHeight = 800;
  win.windowState = 3;
  win.STATE_MAXIMIZED = 1;
  win.STATE_MINIMIZED = 2;
  win.docShell = {
    treeOwner: {
      QueryInterface: () => ({
        getInterface: () => ({ chromeFlags: 0 }),
      }),
    },
  };
  win.addEventListener = () => {};
  win.removeEventListener = () => {};
  win.dispatchEvent = () => {};
  win.workspaceID = null;
  win.getWorkspaceID = () => null;
  win.SidebarController = { getUIState: () => ({}) };
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;

  const containerListeners = new Map();
  const tabContainer = {
    documentGlobal: win,
    selectedIndex: 0,
    verticalMode: true,
    addEventListener(type, listener) {
      if (!containerListeners.has(type)) {
        containerListeners.set(type, new Set());
      }
      containerListeners.get(type).add(listener);
    },
    removeEventListener(type, listener) {
      containerListeners.get(type)?.delete(listener);
    },
    dispatchEvent(ev) {
      const event = {
        detail: {},
        ...ev,
        currentTarget: tabContainer,
        originalTarget: ev.originalTarget || ev.target,
        target: ev.target || ev.originalTarget,
      };
      for (const l of Array.from(containerListeners.get(event.type) || [])) {
        if (typeof l === "function") {
          l(event);
        } else {
          l.handleEvent?.(event);
        }
      }
    },
  };

  win.document = {
    defaultView: win,
    documentGlobal: win,
    readyState: "complete",
    documentElement: {
      hasAttribute: () => false,
      getAttribute: k => {
        if (k === "width") return "1280";
        if (k === "height") return "800";
        if (k === "screenX") return "0";
        if (k === "screenY") return "0";
        if (k === "sizemode") return "normal";
        return null;
      },
    },
    l10n: {
      setAttributes(el, l10nId) {
        el.setAttribute("data-l10n-id", l10nId);
      },
    },
    getElementById: () => null,
    createEvent: () => ({ initEvent() {} }),
    createXULElement: tag => {
      const el = makeElement(tag);
      el.documentGlobal = win;
      el.ownerGlobal = win;
      return el;
    },
    createDocumentFragment: () => {
      const children = [];
      return {
        isFragment: true,
        children,
        get childElementCount() {
          return children.length;
        },
        appendChild(child) {
          children.push(child);
          return child;
        },
      };
    },
  };

  win.FirefoxViewHandler = { tab: null };
  win.gURLBar = {
    getSearchMode: () => null,
  };
  win.gBrowser = {
    tabs: [],
    tabGroups: [],
    splitViews: [],
    openTabs: [],
    get browsers() {
      return this.tabs.map(t => t.linkedBrowser);
    },
    tabbox: { selectedIndex: 0 },
    pinnedTabCount: 0,
    selectedTab: null,
    selectedBrowser: null,
    tabContainer,
    getIcon: () => null,
    addEventListener() {},
    removeEventListener() {},
    addTabsProgressListener() {},
    removeTabsProgressListener() {},
    getTabForBrowser: br =>
      win.gBrowser.tabs.find(t => t.linkedBrowser === br) || null,
  };

  // Seed one open tab so window has non-empty open tabs
  addTabToWindow(win, "https://open-anchor.example.com/");

  openBrowserWindows.push(win);
  globalThis.Services.obs.notifyObservers(win, "browser-window-before-show");
  if (!SessionStore.getWindows({ private: isPrivate }).includes(win)) {
    SessionStore.onBrowserWindowDelayedStartup(win);
  }
  return win;
}

function addTabToWindow(win, url, { title = url, group = null } = {}) {
  const attrs = new Map();
  const permanentKey = {};
  const browser = {
    permanentKey,
    isConnected: true,
    isRemoteBrowser: true,
    documentGlobal: win,
    ownerGlobal: win,
    currentURI: globalThis.Services.io.newURI(url),
    userTypedValue: "",
    userTypedClear: 0,
    addEventListener() {},
    removeEventListener() {},
    getAttribute: () => null,
    hasAttribute: () => false,
  };
  const tab = {
    label: title,
    localName: "tab",
    pinned: false,
    hidden: false,
    closing: false,
    isEmpty: false,
    customizable: false,
    documentGlobal: win,
    ownerGlobal: win,
    linkedPanel: `panel-${Math.random()}`,
    linkedBrowser: browser,
    group,
    splitview: null,
    userContextId: 0,
    _tPos: win.gBrowser.tabs.length,
    hasAttribute: k => attrs.has(k),
    getAttribute: k => (attrs.has(k) ? attrs.get(k) : null),
    setAttribute: (k, v) => attrs.set(k, String(v)),
    removeAttribute: k => attrs.delete(k),
  };
  TabStateCache.update(permanentKey, {
    history: {
      entries: [{ url, title }],
      index: 1,
    },
  });
  win.gBrowser.tabs.push(tab);
  win.gBrowser.openTabs = win.gBrowser.tabs;
  if (!win.gBrowser.selectedTab) {
    win.gBrowser.selectedTab = tab;
    win.gBrowser.selectedBrowser = browser;
  }
  return { tab, browser, permanentKey };
}

function closeTabInWindow(win, tab, { finalize = true } = {}) {
  tab.closing = true;
  win.gBrowser.tabContainer.dispatchEvent({
    type: "TabClose",
    originalTarget: tab,
    detail: {},
  });
  const idx = win.gBrowser.tabs.indexOf(tab);
  if (idx >= 0) {
    win.gBrowser.tabs.splice(idx, 1);
  }
  win.gBrowser.openTabs = win.gBrowser.tabs;
  tab.closing = false;
  if (finalize) {
    globalThis.Services.obs.notifyObservers(
      tab.linkedBrowser,
      "browser-shutdown-tabstate-updated"
    );
  }
}

function closeGroupInWindow(win, group, { finalize = true } = {}) {
  win.gBrowser.tabContainer.dispatchEvent({
    type: "TabGroupRemoveRequested",
    originalTarget: group,
    detail: {},
  });
  const allTabs = [
    ...(group.tabs || []),
    ...(group.descendantGroups || []).flatMap(cg => cg.tabs || []),
  ];
  for (const t of allTabs) {
    const idx = win.gBrowser.tabs.indexOf(t);
    if (idx >= 0) {
      win.gBrowser.tabs.splice(idx, 1);
    }
    if (finalize) {
      globalThis.Services.obs.notifyObservers(
        t.linkedBrowser,
        "browser-shutdown-tabstate-updated"
      );
    }
  }
  win.gBrowser.openTabs = win.gBrowser.tabs;
}

test("flushClosedTabs drains window/global closed tabs & nested closed groups, guards in-flight _closingTabMap races, preserves open tabs + Saved Groups, clears closedTabInternPool, and rotates recovery.jsonlz4 + recovery.baklz4 + tab-records", async () => {
  const win1 = createRegisteredWindow();
  const win2 = createRegisteredWindow();

  // 1. Explicitly Saved Group in win1 (including one in-flight tab awaiting final history update!)
  const savedGroup = {
    id: "saved-grp-keep",
    name: "Saved Keep",
    color: "blue",
    collapsed: false,
    persistent: true,
    effectivePersistent: true,
    documentGlobal: win1,
    allowlist: [],
    blocklist: [],
    tabs: [],
  };
  const savedTab1 = addTabToWindow(
    win1,
    "https://saved-keep.example.com/" + "s".repeat(180),
    { group: savedGroup }
  );
  const savedTabInFlight = addTabToWindow(win1, "about:blank", {
    group: savedGroup,
  });
  savedGroup.tabs.push(savedTab1.tab, savedTabInFlight.tab);
  assert.equal(SessionStore.addSavedTabGroup(savedGroup), true);
  // Remove saved group's open tabs from win1 strip (as saveAndClose does without adding to closedGroups)
  for (const t of savedGroup.tabs) {
    const idx = win1.gBrowser.tabs.indexOf(t);
    if (idx >= 0) {
      win1.gBrowser.tabs.splice(idx, 1);
    }
  }

  // 2. Close standalone tabs + nested non-saved group + in-flight about:blank tab in win1
  const closedStandalone = addTabToWindow(
    win1,
    "https://flushed-standalone.example.com/" + "f".repeat(190)
  );
  closeTabInWindow(win1, closedStandalone.tab, { finalize: true });

  const closedParentGroup = {
    id: "closed-parent-grp",
    name: "Unsaved Group",
    color: "red",
    collapsed: false,
    persistent: true,
    effectivePersistent: true,
    documentGlobal: win1,
    allowlist: [],
    blocklist: [],
    tabs: [],
    descendantGroups: [],
  };
  const closedChildGroup = {
    id: "closed-child-grp",
    name: "Unsaved Child",
    color: "green",
    collapsed: false,
    persistent: true,
    effectivePersistent: true,
    parentGroupId: closedParentGroup.id,
    documentGlobal: win1,
    allowlist: [],
    blocklist: [],
    tabs: [],
  };
  closedParentGroup.descendantGroups.push(closedChildGroup);
  const grpTabA = addTabToWindow(
    win1,
    "https://flushed-grp-a.example.com/" + "g".repeat(190),
    { group: closedParentGroup }
  );
  const grpTabB = addTabToWindow(
    win1,
    "https://flushed-grp-b.example.com/" + "h".repeat(190),
    { group: closedChildGroup }
  );
  closedParentGroup.tabs.push(grpTabA.tab);
  closedChildGroup.tabs.push(grpTabB.tab);
  closeGroupInWindow(win1, closedParentGroup, { finalize: true });

  // In-flight closing tab in win1: initially about:blank (not in _closedTabs yet, only in _closingTabMap!)
  const inFlightRaceTab = addTabToWindow(win1, "about:blank");
  closeTabInWindow(win1, inFlightRaceTab.tab, { finalize: false });
  assert.equal(SessionStore.isClosingTab(inFlightRaceTab.permanentKey), true);
  assert.equal(SessionStore.hasClosingTabsForWindow(win1), true);

  // Close a tab in win2 so window-scoped flush on win1 leaves win2 untouched
  const win2Closed = addTabToWindow(
    win2,
    "https://win2-closed.example.com/" + "w".repeat(190)
  );
  closeTabInWindow(win2, win2Closed.tab, { finalize: true });

  assert.equal(SessionStore.getClosedTabCountForWindow(win1), 3);
  assert.equal(SessionStore.hasClosedTabsOrGroupsForWindow(win1), true);
  assert.equal(SessionStore.getClosedTabCountForWindow(win2), 1);
  assert.ok(SessionTabRecords.getClosedTabInternPoolSize() > 0);

  // Write initial recovery checkpoint to disk so closed tabs produce tab-records/*.jsonlz4
  await SessionSaver.run();
  const preFlushRecordFiles = await globalThis.IOUtils.getChildren(
    "/profile/sessionstore-backups/tab-records",
    { ignoreAbsent: true }
  );
  assert.ok(
    preFlushRecordFiles.length >= 3,
    "Closed tab records written to tab-records/ before flush"
  );

  // Track synchronous notification count
  let closedObjectsNotifyCount = 0;
  const obs = () => {
    closedObjectsNotifyCount++;
  };
  globalThis.Services.obs.addObserver(
    obs,
    "sessionstore-closed-objects-changed"
  );

  // 3. Flush ONLY win1
  const win1Flush = SessionStore.flushClosedTabs({ window: win1 });
  globalThis.Services.obs.removeObserver(
    obs,
    "sessionstore-closed-objects-changed"
  );

  assert.equal(closedObjectsNotifyCount, 1, "Notifies synchronously");
  assert.equal(win1Flush.flushedTabs, 3);
  assert.equal(win1Flush.flushedGroups, 1);
  assert.equal(win1Flush.flushedWindows, 0);
  assert.equal(SessionStore.getClosedTabCountForWindow(win1), 0);
  assert.equal(SessionStore.hasClosedTabsOrGroupsForWindow(win1), false);
  assert.equal(SessionStore.getLastClosedTabCount(win1), 0);
  assert.equal(SessionStore.getLastClosedTabGroupId(win1), null);
  assert.equal(SessionStore.isClosingTab(inFlightRaceTab.permanentKey), false);
  assert.equal(SessionStore.hasClosingTabsForWindow(win1), false);

  // win2's closed tab and win1's open tabs + Saved Group remain untouched!
  assert.equal(SessionStore.getClosedTabCountForWindow(win2), 1);
  assert.equal(win1.gBrowser.tabs.length, 1);
  assert.equal(
    win1.gBrowser.tabs[0].linkedBrowser.currentURI.spec,
    "https://open-anchor.example.com/"
  );
  assert.ok(
    SessionStore.getSavedTabGroup("saved-grp-keep"),
    "Explicitly Saved Group MUST survive flushClosedTabs"
  );

  // 4. Late final update for flushed inFlightRaceTab MUST NOT resurrect it,
  //    while late final update for savedTabInFlight MUST still complete into Saved Group!
  SessionStore.updateSessionStoreFromTablistener(
    inFlightRaceTab.browser,
    { top: null },
    inFlightRaceTab.permanentKey,
    {
      epoch: SessionStore.getCurrentEpoch(inFlightRaceTab.browser),
      data: {
        historychange: {
          fromIdx: -1,
          entries: [
            { url: "https://zombie-resurrect.example.com/", title: "Zombie" },
          ],
          index: 1,
        },
      },
    }
  );
  globalThis.Services.obs.notifyObservers(
    inFlightRaceTab.browser,
    "browser-shutdown-tabstate-updated"
  );
  assert.equal(
    SessionStore.getClosedTabCountForWindow(win1),
    0,
    "Late final update must never resurrect a flushed closing tab"
  );

  const savedLateUrl = "https://saved-late-complete.example.com/" + "z".repeat(150);
  SessionStore.updateSessionStoreFromTablistener(
    savedTabInFlight.browser,
    { top: null },
    savedTabInFlight.permanentKey,
    {
      epoch: SessionStore.getCurrentEpoch(savedTabInFlight.browser),
      data: {
        historychange: {
          fromIdx: -1,
          entries: [{ url: savedLateUrl, title: "Saved Late" }],
          index: 1,
        },
      },
    }
  );
  globalThis.Services.obs.notifyObservers(
    savedTabInFlight.browser,
    "browser-shutdown-tabstate-updated"
  );
  assert.deepEqual(
    SessionStore.getSavedTabGroup("saved-grp-keep").tabs.map(
      t => t.state.entries[0].url
    ),
    [
      "https://saved-keep.example.com/" + "s".repeat(180),
      savedLateUrl,
    ]
  );

  // 5. Forget the saved group and flush all remaining windows -> closedTabInternPool drops to 0,
  //    and awaiting savePromise rotates BOTH recovery.jsonlz4 and recovery.baklz4 so tab-records/ is empty!
  await win1Flush.savePromise;
  SessionStore.forgetSavedTabGroup("saved-grp-keep");
  const allFlush = SessionStore.flushClosedTabs();
  assert.equal(allFlush.flushedTabs, 1);
  assert.equal(SessionTabRecords.getClosedTabInternPoolSize(), 0);
  await allFlush.savePromise;

  const postFlushRecordFiles = await globalThis.IOUtils.getChildren(
    "/profile/sessionstore-backups/tab-records",
    { ignoreAbsent: true }
  );
  assert.deepEqual(
    postFlushRecordFiles,
    [],
    "Double-pass SessionSaver rotation must GC all flushed tab-records/*.jsonlz4 files"
  );
  for (const recoveryPath of [
    "/profile/sessionstore-backups/recovery.jsonlz4",
    "/profile/sessionstore-backups/recovery.baklz4",
  ]) {
    const raw = JSON.parse(await globalThis.IOUtils.readUTF8(recoveryPath));
    for (const w of raw.windows || []) {
      assert.equal((w._closedTabs || []).length, 0);
      assert.equal((w.closedGroups || []).length, 0);
    }
  }
});

test("TreeTabsStore immediately prunes confirmed, provisional, and active closedTreeSets on sessionstore-closed-objects-changed and TreeTabsUI keeps context_clearClosedTabs visible", () => {
  const win = openBrowserWindows[0];
  TreeTabsService.init(win);
  TreeTabsStore.init();

  const tA = addTabToWindow(win, "https://tree-a.example.com/");
  const tB = addTabToWindow(win, "https://tree-b.example.com/");
  TreeTabsService.onTabOpened(tA.tab);
  TreeTabsService.onTabOpened(tB.tab);
  TreeTabsService.attachTab(tB.tab, tA.tab);

  // Close [tA, tB] as a multi-tab closed tree set
  TreeTabsStore.beginClosedTreeSet(win, [tA.tab, tB.tab]);
  tA.tab.closing = true;
  tB.tab.closing = true;
  TreeTabsService.onTabClosed(tA.tab);
  TreeTabsService.onTabClosed(tB.tab);
  closeTabInWindow(win, tA.tab, { finalize: true });
  closeTabInWindow(win, tB.tab, { finalize: true });
  const snapConfirmed = TreeTabsStore.finishClosedTreeSet(win);
  assert.ok(snapConfirmed);
  assert.equal(TreeTabsStore._closedTreeSets.has(snapConfirmed.id), true);

  // Also create a provisional closed tree set (tabs closed as about:blank before final update)
  const tC = addTabToWindow(win, "about:blank");
  const tD = addTabToWindow(win, "about:blank");
  TreeTabsService.onTabOpened(tC.tab);
  TreeTabsService.onTabOpened(tD.tab);
  TreeTabsService.attachTab(tD.tab, tC.tab);
  TreeTabsStore.beginClosedTreeSet(win, [tC.tab, tD.tab]);
  tC.tab.closing = true;
  tD.tab.closing = true;
  TreeTabsService.onTabClosed(tC.tab);
  TreeTabsService.onTabClosed(tD.tab);
  // Finalize tC/tD as in-flight (not saved yet)
  closeTabInWindow(win, tC.tab, { finalize: false });
  closeTabInWindow(win, tD.tab, { finalize: false });
  // Simulate finishClosedTreeSet retaining provisional entries when closing flag was seen
  tC.tab.closing = true;
  tD.tab.closing = true;
  const snapProvisional = TreeTabsStore.finishClosedTreeSet(win);
  tC.tab.closing = false;
  tD.tab.closing = false;
  assert.ok(snapProvisional);
  assert.equal(TreeTabsStore._closedTreeSets.has(snapProvisional.id), true);

  // Synchronous flushClosedTabs must prune BOTH confirmed and provisional _closedTreeSets immediately!
  SessionStore.flushClosedTabs({ window: win });
  assert.equal(
    TreeTabsStore._closedTreeSets.size,
    0,
    "_closedTreeSets must be pruned synchronously on flushClosedTabs"
  );
  assert.equal(TreeTabsStore._activeClosedTreeSets.size, 0);

  // Verify TreeTabsUI context menu filtering never hides #context_clearClosedTabs
  const clearMenuItem = makeElement("menuitem");
  clearMenuItem.id = "context_clearClosedTabs";
  clearMenuItem.hidden = false;
  const prevGetById = win.document.getElementById;
  win.document.getElementById = id =>
    id === "context_clearClosedTabs" ? clearMenuItem : null;
  try {
    const ui = TreeTabsUI.createController(win, {
      TreeTabsService,
      TreeTabsStore,
    });
    ui._updateTreeContextMenuVisibility();
    assert.equal(
      clearMenuItem.hidden,
      false,
      "TreeTabsUI must keep #context_clearClosedTabs visible"
    );
  } finally {
    win.document.getElementById = prevGetById;
  }
});

test("RecentlyClosedTabsAndWindowsMenuUtils appends Clear Recently Closed Tabs / Windows footer items and scopes flushClosedTabs accurately", async () => {
  const [win1, win2] = openBrowserWindows;

  // Close 1 tab in win1 and 1 tab in win2
  const t1 = addTabToWindow(win1, "https://menu-w1.example.com/");
  const t2 = addTabToWindow(win2, "https://menu-w2.example.com/");
  closeTabInWindow(win1, t1.tab, { finalize: true });
  closeTabInWindow(win2, t2.tab, { finalize: true });

  // Close a 3rd window so _closedWindows has 1 entry
  const win3 = createRegisteredWindow();
  addTabToWindow(win3, "https://closed-window.example.com/");
  const idx3 = openBrowserWindows.indexOf(win3);
  if (idx3 >= 0) {
    openBrowserWindows.splice(idx3, 1);
  }
  win3.closed = true;
  globalThis.Services.obs.notifyObservers(win3, "domwindowclosed");
  await new Promise(r => setTimeout(r, 0));
  assert.equal(SessionStore.getClosedWindowCount(), 1);

  // 1. closedTabsFromAllWindows = false -> menuitem & toolbarbutton fragments include Clear right under Reopen All
  setPref("browser.sessionstore.closedTabsFromAllWindows", false);
  setPref("browser.sessionstore.closedTabsFromClosedWindows", false);

  const menuFrag = RecentlyClosedTabsAndWindowsMenuUtils.getTabsFragment(
    win1,
    "menuitem"
  );
  const menuItems = menuFrag.children.filter(c => c.tagName === "menuitem");
  assert.equal(menuItems.at(-2)?.getAttribute("label"), "Reopen All Tabs");
  assert.equal(
    menuItems.at(-1)?.getAttribute("label"),
    "Clear Recently Closed Tabs"
  );
  assert.equal(menuItems.at(-1)?.classList.contains("clearcloseditem"), true);

  const panelFrag = RecentlyClosedTabsAndWindowsMenuUtils.getTabsFragment(
    win1,
    "toolbarbutton"
  );
  assert.equal(
    panelFrag.children.at(-2)?.getAttribute("label"),
    "Reopen all tabs"
  );
  assert.equal(
    panelFrag.children.at(-1)?.getAttribute("label"),
    "Clear recently closed tabs"
  );
  assert.equal(
    panelFrag.children
      .at(-1)
      ?.classList.contains("panel-subview-footer-button"),
    true
  );

  // Dispatch Clear Recently Closed Tabs on win1 -> flushes win1 only, leaving win2 and _closedWindows intact!
  panelFrag.children.at(-1).dispatchCommand(win1);
  assert.equal(SessionStore.getClosedTabCountForWindow(win1), 0);
  assert.equal(SessionStore.getClosedTabCountForWindow(win2), 1);
  assert.equal(SessionStore.getClosedWindowCount(), 1);
  assert.equal(
    RecentlyClosedTabsAndWindowsMenuUtils.getTabsFragment(win1, "menuitem")
      .childElementCount,
    0
  );

  // 2. closedTabsFromAllWindows = true -> flushes all same-privacy open windows, still keeping _closedWindows intact!
  const t1b = addTabToWindow(win1, "https://menu-w1b.example.com/");
  closeTabInWindow(win1, t1b.tab, { finalize: true });
  setPref("browser.sessionstore.closedTabsFromAllWindows", true);

  const allTabsFrag = RecentlyClosedTabsAndWindowsMenuUtils.getTabsFragment(
    win1,
    "menuitem"
  );
  allTabsFrag.children.at(-1).dispatchCommand(win1);
  assert.equal(SessionStore.getClosedTabCountForWindow(win1), 0);
  assert.equal(SessionStore.getClosedTabCountForWindow(win2), 0);
  assert.equal(SessionStore.getClosedWindowCount(), 1);

  // 3. Clear Recently Closed Windows -> drains _closedWindows while keeping open windows' closed tabs intact!
  const t1c = addTabToWindow(win1, "https://keep-closed-tab.example.com/");
  closeTabInWindow(win1, t1c.tab, { finalize: true });
  assert.equal(SessionStore.getClosedTabCountForWindow(win1), 1);

  const winFrag = RecentlyClosedTabsAndWindowsMenuUtils.getWindowsFragment(
    win1,
    "toolbarbutton"
  );
  assert.equal(
    winFrag.children.at(-2)?.getAttribute("label"),
    "Reopen all windows"
  );
  assert.equal(
    winFrag.children.at(-1)?.getAttribute("label"),
    "Clear recently closed windows"
  );
  winFrag.children.at(-1).dispatchCommand(win1);

  assert.equal(SessionStore.getClosedWindowCount(), 0);
  assert.equal(
    SessionStore.getClosedTabCountForWindow(win1),
    1,
    "Clear Recently Closed Windows must leave closed tabs untouched"
  );
  assert.equal(
    RecentlyClosedTabsAndWindowsMenuUtils.getWindowsFragment(win1, "menuitem")
      .childElementCount,
    0
  );

  // 4. CustomizableWidgets history-panelmenu places both Reopen all tabs and Clear recently closed tabs in the panel footer after toolbarseparator
  const historyWidget = CustomizableWidgetsMod.CustomizableWidgets.find(
    w => w.id === "history-panelmenu"
  );
  assert.ok(historyWidget, "history-panelmenu widget exists");
  const panelview = win1.document.createXULElement("panelview");
  panelview.id = historyWidget.recentlyClosedTabsPanel;
  panelview.ownerDocument = win1.document;
  const widgetInst = Object.assign(Object.create(historyWidget), {
    _panelMenuView: {
      clearAllContents(node) {
        node.children.length = 0;
      },
      _setEmptyPopupStatus() {},
    },
  });
  // Override appendChild on vbox/panelview so re-parenting footer elements removes them from body.children just like real DOM!
  const origCreate = win1.document.createXULElement;
  win1.document.createXULElement = tag => {
    const el = origCreate(tag);
    el.appendChild = child => {
      if (child?.isFragment) {
        for (const c of child.children) {
          c.parentNode = el;
          el.children.push(c);
        }
        child.children.length = 0;
      } else {
        if (child?.parentNode?.children) {
          const i = child.parentNode.children.indexOf(child);
          if (i >= 0) {
            child.parentNode.children.splice(i, 1);
          }
        }
        child.parentNode = el;
        el.children.push(child);
      }
      return child;
    };
    return el;
  };
  try {
    widgetInst.onSubViewShowing({ target: panelview });
  } finally {
    win1.document.createXULElement = origCreate;
  }
  assert.equal(panelview.children[0]?.tagName, "vbox");
  assert.equal(panelview.children[1]?.tagName, "toolbarseparator");
  assert.equal(
    panelview.children[2]?.getAttribute("label"),
    "Reopen all tabs"
  );
  assert.equal(
    panelview.children[3]?.getAttribute("label"),
    "Clear recently closed tabs"
  );
});
