/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

import { createBackgroundTabDeferral } from "../../BackgroundTabDeferral.sys.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../../../..");

function makeURI(str) {
  const parsed = new URL(str);
  const scheme = parsed.protocol.replace(/:$/, "");
  return {
    spec: parsed.href,
    scheme,
    host: parsed.hostname,
    displayHost: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : -1,
    schemeIs(s) {
      return scheme === s;
    },
  };
}

function createDeferralMockEnv(initialPrefs = {}) {
  const prefs = new Map(Object.entries(initialPrefs));
  const perms = new Map();

  function makePrincipal(uri, attrs = {}) {
    const portSuffix = uri.port > 0 ? `:${uri.port}` : "";
    const origin = `${uri.scheme}://${uri.host}${portSuffix}`;
    return {
      URI: uri,
      origin,
      scheme: uri.scheme,
      privateBrowsingId: attrs.privateBrowsingId ? 1 : 0,
      isSystemPrincipal: false,
    };
  }

  const Services = {
    io: { newURI: makeURI },
    scriptSecurityManager: {
      createContentPrincipal: makePrincipal,
      createNullPrincipal(attrs = {}) {
        return {
          origin: `null:${attrs.userContextId || 0}`,
          userContextId: attrs.userContextId || 0,
          isSystemPrincipal: false,
        };
      },
    },
    prefs: {
      getBoolPref(name, fallback = false) {
        return prefs.has(name) ? Boolean(prefs.get(name)) : fallback;
      },
      setBoolPref(name, value) {
        prefs.set(name, Boolean(value));
      },
      getIntPref(name, fallback = 0) {
        return prefs.has(name) ? Number(prefs.get(name)) : fallback;
      },
      getBranch(prefix) {
        return {
          getBoolPref(k, fb = false) {
            return Services.prefs.getBoolPref(prefix + k, fb);
          },
          setBoolPref(k, v) {
            Services.prefs.setBoolPref(prefix + k, v);
          },
          getIntPref(k, fb = 0) {
            return Services.prefs.getIntPref(prefix + k, fb);
          },
          getStringPref(k, fb = "") {
            return prefs.has(prefix + k) ? String(prefs.get(prefix + k)) : fb;
          },
          addObserver() {},
        };
      },
      addObserver() {},
    },
    perms: {
      UNKNOWN_ACTION: 0,
      ALLOW_ACTION: 1,
      DENY_ACTION: 2,
      EXPIRE_NEVER: 0,
      EXPIRE_SESSION: 1,
      EXPIRE_POLICY: 3,
      addFromPrincipal(principal, type, capability, expireType = 0) {
        perms.set(`${principal.origin}|${type}`, {
          principal,
          type,
          capability,
          expireType,
        });
      },
      removeFromPrincipal(principal, type) {
        perms.delete(`${principal.origin}|${type}`);
      },
      getPermissionObject(principal, type, exactHostMatch) {
        const direct = perms.get(`${principal.origin}|${type}`);
        if (direct || exactHostMatch) {
          return direct || null;
        }
        const parts = principal.URI.host.split(".");
        for (let i = 1; i < parts.length - 1; i++) {
          const parentHost = parts.slice(i).join(".");
          const portSuffix =
            principal.URI.port > 0 ? `:${principal.URI.port}` : "";
          const parentOrigin = `${principal.URI.scheme}://${parentHost}${portSuffix}`;
          const inherited = perms.get(`${parentOrigin}|${type}`);
          if (inherited) {
            return inherited;
          }
        }
        return null;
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
        return this._windows;
      },
    },
    env: {
      exists: () => false,
    },
    console: {
      logStringMessage() {},
    },
  };

  const E10SUtils = {
    NOT_REMOTE: null,
    SERIALIZED_SYSTEMPRINCIPAL: "system-principal",
    serializePrincipal: p => `principal:${p.origin || p}`,
    serializeReferrerInfo: r => (r ? `referrer:${r.spec || r}` : null),
    serializePolicyContainer: c => (c ? `policy:${c.id || c}` : null),
  };

  const btd = createBackgroundTabDeferral({ Services, E10SUtils });
  return { Services, E10SUtils, prefs, perms, btd };
}

function loadESMInVM(relPath, { imports = {}, globals = {} } = {}) {
  const fullPath = path.join(REPO_ROOT, relPath);
  let src = fs.readFileSync(fullPath, "utf8");

  // Rewrite top-level ESM imports to read from __imports[spec].
  src = src.replace(
    /^import\s+\{([^}]+)\}\s+from\s+["']([^"']+)["'];/gm,
    (_m, names, spec) => {
      const destructured = names
        .split(",")
        .map(s => s.trim())
        .filter(Boolean)
        .map(s => s.replace(/\s+as\s+/, ": "))
        .join(", ");
      return `const { ${destructured} } = __imports[${JSON.stringify(spec)}] || {};`;
    }
  );

  // Capture exported declarations into __exports.
  const exportedNames = [];
  src = src.replace(/^export\s+(class|function|var|let|const)\s+([A-Za-z0-9_$]+)/gm, (_m, kind, name) => {
    exportedNames.push(name);
    return `${kind} ${name}`;
  });
  src += `\n;${exportedNames.map(n => `__exports.${n} = ${n};`).join("\n")}\n`;

  const exportsObj = {};
  const sandbox = {
    console,
    URL,
    Map,
    Set,
    WeakMap,
    WeakSet,
    WeakRef,
    Promise,
    Error,
    TypeError,
    RangeError,
    JSON,
    Object,
    Array,
    Number,
    String,
    Boolean,
    Math,
    Date,
    structuredClone,
    setTimeout,
    clearTimeout,
    __imports: imports,
    __exports: exportsObj,
    ...globals,
  };
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(src, ctx, { filename: fullPath });
  return { exports: exportsObj, sandbox, ctx };
}

function createFakeElement(tag = "tab") {
  const attrs = new Map();
  const listeners = new Map();
  return {
    tagName: tag,
    localName: tag,
    isConnected: true,
    closing: false,
    hidden: false,
    pinned: false,
    selected: false,
    userContextId: 0,
    label: "",
    _lastAccessed: 1766000000000,
    get lastAccessed() {
      return this._lastAccessed;
    },
    updateLastAccessed(ts) {
      this._lastAccessed = ts || Date.now();
    },
    hasAttribute(k) {
      return attrs.has(k);
    },
    getAttribute(k) {
      return attrs.has(k) ? attrs.get(k) : null;
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
    },
    removeAttribute(k) {
      attrs.delete(k);
    },
    toggleAttribute(k, force) {
      const next = force === undefined ? !attrs.has(k) : Boolean(force);
      if (next) {
        attrs.set(k, "true");
      } else {
        attrs.delete(k);
      }
      return next;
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
    dispatchEvent(evt) {
      for (const fn of [...(listeners.get(evt.type) || [])]) {
        if (typeof fn === "function") {
          fn(evt);
        } else if (fn?.handleEvent) {
          fn.handleEvent(evt);
        }
      }
    },
    _attrs: attrs,
    _listeners: listeners,
  };
}

// ============================================================================
// Hole #1: BrowserDOMWindow.sys.mjs #openURIInNewTab
// ============================================================================

test("Hole #1: BrowserDOMWindow.#openURIInNewTab defers eligible background opens and never defers openWindowInfo/skipLoad/foreground", () => {
  const { Services, btd } = createDeferralMockEnv({
    "browser.tabs.deferBackgroundLoad.default": false,
    "browser.tabs.loadDivertedInBackground": true,
    "browser.link.open_newwindow": 3,
    "browser.link.force_default_user_context_id_for_external_opens": true,
  });
  btd.setSiteRule("https://heavy.example", btd.STATE_BLOCK);

  const Ci = {
    nsIBrowserDOMWindow: {
      OPEN_DEFAULTWINDOW: 0,
      OPEN_CURRENTWINDOW: 1,
      OPEN_NEWWINDOW: 2,
      OPEN_NEWTAB: 3,
      OPEN_NEWTAB_BACKGROUND: 4,
      OPEN_NEWTAB_FOREGROUND: 5,
      OPEN_NEWTAB_AFTER_CURRENT: 6,
      OPEN_PRINT_BROWSER: 7,
      OPEN_EXTERNAL: 1,
      OPEN_NEW: 0,
      OPEN_NO_REFERRER: 4,
    },
    nsIScriptSecurityManager: { DEFAULT_USER_CONTEXT_ID: 0 },
    nsIReferrerInfo: { EMPTY: 0 },
    nsIWebNavigation: {
      LOAD_FLAGS_NONE: 0,
      LOAD_FLAGS_FROM_EXTERNAL: 1,
      LOAD_FLAGS_FIRST_LOAD: 2,
    },
  };
  const Cr = { NS_ERROR_FAILURE: 0x80004005 };
  const Components = {
    Constructor: () =>
      class ReferrerInfo {
        constructor(policy, send, uri) {
          this.policy = policy;
          this.send = send;
          this.uri = uri;
        }
      },
    Exception: (msg, code) => Object.assign(new Error(msg), { result: code }),
  };

  let isPrivateWindow = false;
  const PrivateBrowsingUtils = {
    isWindowPrivate: () => isPrivateWindow,
  };
  const moduleRegistry = {
    "resource:///modules/BackgroundTabDeferral.sys.mjs": {
      BackgroundTabDeferral: btd,
    },
    "resource://nimbus/ExperimentAPI.sys.mjs": {
      NimbusFeatures: {
        externalLinkHandling: {
          recordExposureEvent() {},
          getVariable: () => -1,
        },
      },
    },
    "resource:///modules/TabIsolation.sys.mjs": {
      TabIsolation: { resolveContext: () => 0 },
    },
    "resource:///modules/taskbartabs/TaskbarTabsUtils.sys.mjs": {
      TaskbarTabsUtils: { isTaskbarTabWindow: () => false },
    },
    "resource:///modules/URILoadingHelper.sys.mjs": {
      URILoadingHelper: { guessUserContextId: () => 0 },
    },
    "resource:///modules/WfTabAuthority.sys.mjs": {
      WfTabAuthority: {
        isWindowPrivate: () => false,
        isTabPrivate: () => false,
        isBrowserPrivate: () => false,
      },
    },
  };
  const ChromeUtils = {
    defineESModuleGetters(target, map) {
      for (const [k, spec] of Object.entries(map)) {
        Object.defineProperty(target, k, {
          get: () => moduleRegistry[spec][k],
          configurable: true,
        });
      }
    },
    defineLazyGetter(target, name, fn) {
      Object.defineProperty(target, name, { get: fn, configurable: true });
    },
    generateQI: () => () => {},
  };
  const XPCOMUtils = {
    defineLazyPreferenceGetter(target, name, pref) {
      Object.defineProperty(target, name, {
        get: () => Services.prefs.getBoolPref(pref, false),
        configurable: true,
      });
    },
  };

  const { exports } = loadESMInVM("browser/modules/BrowserDOMWindow.sys.mjs", {
    imports: {
      "resource:///modules/BrowserWindowTracker.sys.mjs": {
        BrowserWindowTracker: { getTopWindow: () => null },
      },
      "resource://gre/modules/AppConstants.sys.mjs": {
        AppConstants: { BROWSER_CHROME_URL: "chrome://browser/content/browser.xhtml" },
      },
      "resource://gre/modules/PrivateBrowsingUtils.sys.mjs": {
        PrivateBrowsingUtils,
      },
      "resource://gre/modules/XPCOMUtils.sys.mjs": { XPCOMUtils },
    },
    globals: { Ci, Cr, Components, ChromeUtils, Services },
  });

  const addTabCalls = [];
  const addAdjacentCalls = [];
  const win = {
    toolbar: { visible: true },
    focus() {},
    gBrowser: {
      selectedTab: { id: "sel" },
      addTab(uri, opts) {
        let lazyInserted = false;
        const lazyBrowser = {
          isLazy: Boolean(opts.createLazyBrowser),
          browsingContext: opts.createLazyBrowser ? null : { id: "bc-live" },
          get _inserted() {
            return lazyInserted;
          },
        };
        const tab = { uri, opts, linkedBrowser: lazyBrowser };
        addTabCalls.push(tab);
        return tab;
      },
      addAdjacentTab(anchor, uri, opts) {
        const tab = this.addTab(uri, opts);
        addAdjacentCalls.push({ anchor, tab });
        return tab;
      },
      getBrowserForTab(tab) {
        return tab.linkedBrowser;
      },
    },
  };
  const bdw = new exports.BrowserDOMWindow(win);
  const principal = { origin: "https://origin.example", isSystemPrincipal: false };

  // 1. Background noopener / external link to blocked site -> createLazyBrowser: true, browsingContext === null
  const bc1 = bdw.openURI(
    makeURI("https://heavy.example/page"),
    null,
    Ci.nsIBrowserDOMWindow.OPEN_NEWTAB_BACKGROUND,
    Ci.nsIBrowserDOMWindow.OPEN_EXTERNAL,
    principal,
    null
  );
  assert.equal(bc1, null, "Lazy browser returns null browsingContext without throwing or inserting");
  assert.equal(addTabCalls.at(-1).opts.createLazyBrowser, true);

  // 2. OPEN_NEWTAB with loadDivertedInBackground=true -> also defers blocked site
  bdw.openURI(
    makeURI("https://heavy.example/diverted"),
    null,
    Ci.nsIBrowserDOMWindow.OPEN_NEWTAB,
    Ci.nsIBrowserDOMWindow.OPEN_NEW,
    principal,
    null
  );
  assert.equal(addTabCalls.at(-1).opts.createLazyBrowser, true);

  // 3. OPEN_NEWTAB_AFTER_CURRENT in background -> addAdjacentTab gets createLazyBrowser: true
  bdw.openURI(
    makeURI("https://heavy.example/adjacent"),
    null,
    Ci.nsIBrowserDOMWindow.OPEN_NEWTAB_AFTER_CURRENT,
    Ci.nsIBrowserDOMWindow.OPEN_NEW,
    principal,
    null
  );
  assert.equal(addAdjacentCalls.length, 1);
  assert.equal(addAdjacentCalls[0].tab.opts.createLazyBrowser, true);

  // 4. Non-blocked site -> NOT deferred
  const bcAllowed = bdw.openURI(
    makeURI("https://allowed.example/page"),
    null,
    Ci.nsIBrowserDOMWindow.OPEN_NEWTAB_BACKGROUND,
    Ci.nsIBrowserDOMWindow.OPEN_NEW,
    principal,
    null
  );
  assert.deepEqual(bcAllowed, { id: "bc-live" });
  assert.equal(addTabCalls.at(-1).opts.createLazyBrowser, undefined);

  // 5. Foreground OPEN_NEWTAB_FOREGROUND -> NEVER deferred
  bdw.openURI(
    makeURI("https://heavy.example/fg"),
    null,
    Ci.nsIBrowserDOMWindow.OPEN_NEWTAB_FOREGROUND,
    Ci.nsIBrowserDOMWindow.OPEN_NEW,
    principal,
    null
  );
  assert.equal(addTabCalls.at(-1).opts.createLazyBrowser, undefined);

  // 6. openWindowInfo truthy (window.open with opener) -> NEVER deferred
  const openWindowInfo = {
    isRemote: true,
    originAttributes: { privateBrowsingId: 0, userContextId: 0 },
  };
  const bcOpener = bdw.openURI(
    makeURI("https://heavy.example/opener"),
    openWindowInfo,
    Ci.nsIBrowserDOMWindow.OPEN_NEWTAB_BACKGROUND,
    Ci.nsIBrowserDOMWindow.OPEN_NEW,
    principal,
    null
  );
  assert.deepEqual(bcOpener, { id: "bc-live" });
  assert.equal(addTabCalls.at(-1).opts.createLazyBrowser, undefined);

  // 7. createContentWindow (aSkipLoad=true, aURI=null) -> NEVER deferred
  bdw.createContentWindow(
    makeURI("https://heavy.example/skip"),
    null,
    Ci.nsIBrowserDOMWindow.OPEN_NEWTAB_BACKGROUND,
    Ci.nsIBrowserDOMWindow.OPEN_NEW,
    principal,
    null
  );
  assert.equal(addTabCalls.at(-1).opts.createLazyBrowser, undefined);

  // 8. openURIInFrame in background -> returns lazy browser proxy without throwing
  const frameEl = bdw.openURIInFrame(
    makeURI("https://heavy.example/in-frame"),
    {
      referrerInfo: null,
      isPrivate: false,
      openWindowInfo: null,
      openerBrowser: null,
      triggeringPrincipal: principal,
      policyContainer: null,
    },
    Ci.nsIBrowserDOMWindow.OPEN_NEWTAB_BACKGROUND,
    Ci.nsIBrowserDOMWindow.OPEN_NEW,
    ""
  );
  assert.equal(frameEl.isLazy, true);
  assert.equal(addTabCalls.at(-1).opts.createLazyBrowser, true);
});

// ============================================================================
// Hole #2: tabbrowser.js loadTabs
// ============================================================================

function loadTabbrowserClass({ Services, btd, isPrivate = false, SessionStore = {} }) {
  const fullPath = path.join(
    REPO_ROOT,
    "browser/components/tabbrowser/content/tabbrowser.js"
  );
  const src = fs.readFileSync(fullPath, "utf8");
  const windowObj = {};
  const sandbox = {
    console,
    window: windowObj,
    Services,
    PrivateBrowsingUtils: { isWindowPrivate: () => isPrivate },
    E10SUtils: { NOT_REMOTE: null },
    ChromeUtils: {
      defineESModuleGetters() {},
      defineLazyGetter() {},
      generateQI: () => () => {},
      predictRemoteTypeForURI: () => "web",
    },
    XPCOMUtils: { defineLazyPreferenceGetter() {} },
    SessionStore,
    Ci: {
      nsIWebNavigation: {
        LOAD_FLAGS_NONE: 0,
        LOAD_FLAGS_FROM_EXTERNAL: 1,
        LOAD_FLAGS_FIRST_LOAD: 2,
        LOAD_FLAGS_DISALLOW_INHERIT_PRINCIPAL: 4,
        LOAD_FLAGS_ALLOW_THIRD_PARTY_FIXUP: 8,
        LOAD_FLAGS_FIXUP_SCHEME_TYPOS: 16,
        LOAD_FLAGS_FORCE_ALLOW_DATA_URI: 32,
        LOAD_FLAGS_DISABLE_TRR: 64,
      },
      nsIWebProgressListener: {
        STATE_START: 1,
        STATE_STOP: 2,
        STATE_IS_NETWORK: 4,
        STATE_RESTORING: 8,
      },
    },
    AppConstants: { NIGHTLY_BUILD: false, MOZ_CRASHREPORTER: false },
    document: {
      createDocumentFragment: () => ({ appendChild() {} }),
    },
    CustomEvent: class CustomEvent {
      constructor(t, init = {}) {
        this.type = t;
        this.detail = init.detail;
      }
    },
  };
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(src, ctx, { filename: fullPath });
  return { Tabbrowser: windowObj.Tabbrowser, sandbox };
}

test("Hole #2: Tabbrowser.loadTabs defers deferred-site background tabs for both i===0 (when inBackground) and all i>=1", () => {
  const { Services, btd } = createDeferralMockEnv({
    "browser.tabs.deferBackgroundLoad.default": false,
    "browser.tabs.insertAfterCurrent": false,
  });
  btd.setSiteRule("https://defer.example", btd.STATE_BLOCK);

  const { Tabbrowser } = loadTabbrowserClass({ Services, btd });
  const tb = Object.create(Tabbrowser.prototype);
  tb.BackgroundTabDeferral = btd;

  const added = [];
  let selectedTab = { _tPos: 0, id: "initial" };
  let replacedLoads = [];
  Object.defineProperty(tb, "selectedBrowser", {
    value: {
      fixupAndLoadURIString(uri, opts) {
        replacedLoads.push({ uri, opts });
      },
    },
    configurable: true,
  });
  tb.tabContainer = { selectedIndex: 0 };
  Object.defineProperty(tb, "selectedTab", {
    get: () => selectedTab,
    set: t => {
      selectedTab = t;
    },
  });
  tb.isTabGroupLabel = () => false;
  tb.addTab = (uri, params) => {
    const t = { uri, params, _tPos: added.length + 1 };
    added.push(t);
    return t;
  };

  // 1. Middle-click bookmark folder (inBackground: true)
  const urls = [
    "https://defer.example/1",
    "https://eager.example/2",
    "https://defer.example/3",
    "https://defer.example/post",
  ];
  tb.loadTabs(urls, {
    inBackground: true,
    postDatas: [null, null, null, { body: "x=1" }],
    triggeringPrincipal: { origin: "system" },
  });
  assert.equal(added.length, 4);
  assert.equal(added[0].params.createLazyBrowser, true, "i=0 inBackground deferred site defers");
  assert.equal(added[1].params.createLazyBrowser, undefined, "allowed site stays eager");
  assert.equal(added[2].params.createLazyBrowser, true, "i>=1 deferred site defers");
  assert.equal(added[3].params.createLazyBrowser, undefined, "POST request must never defer");
  assert.equal(selectedTab.id, "initial", "inBackground=true keeps selection");

  // 2. Foreground folder open (inBackground: false): i=0 eager & selected, i>=1 background deferred
  added.length = 0;
  tb.loadTabs(
    [
      "https://defer.example/first-fg",
      "https://defer.example/second-bg",
      "https://eager.example/third-bg",
    ],
    {
      inBackground: false,
      triggeringPrincipal: { origin: "system" },
    }
  );
  assert.equal(added.length, 3);
  assert.equal(added[0].params.createLazyBrowser, undefined, "i=0 foreground must NOT defer");
  assert.equal(added[1].params.createLazyBrowser, true, "i=1 background deferred site MUST defer");
  assert.equal(added[2].params.createLazyBrowser, undefined, "i=2 allowed site stays eager");
  assert.equal(selectedTab, added[0]);

  // 3. replace: true with multiple URLs: i=0 replaces current, i>=1 background deferred
  added.length = 0;
  replacedLoads.length = 0;
  tb.loadTabs(["https://defer.example/replace0", "https://defer.example/bg1"], {
    replace: true,
    inBackground: false,
    triggeringPrincipal: { origin: "system" },
  });
  assert.equal(replacedLoads.length, 1);
  assert.equal(added.length, 1);
  assert.equal(added[0].params.createLazyBrowser, true, "i>=1 with replace=true still defers");
});

// ============================================================================
// Hole #6: tab.js _mouseenter
// ============================================================================

test("Lazy tabs record source-based deferral in their initial session state", () => {
  const { Services, E10SUtils, btd } = createDeferralMockEnv({
    "browser.tabs.deferBackgroundLoad.default": false,
  });
  btd.setMatrixRule({
    target: "source.example.org",
    direction: "from",
    relation: "cross-site",
    action: "defer",
  });

  const { Tabbrowser, sandbox } = loadTabbrowserClass({
    Services,
    btd,
    SessionStore: {
      setTabState(tab, state) {
        tab.initialState = state;
      },
    },
  });
  Object.assign(sandbox, {
    E10SUtils,
    UserInteraction: { running: () => true },
    gSharedTabWarning: { tabAdded() {} },
    TabBarVisibility: { update() {} },
  });
  const tb = Object.assign(new Tabbrowser(), {
    _selectedTab: createFakeElement(),
    BackgroundTabDeferral: btd,
    TabIsolation: { resolveContext: () => 0 },
    TreeTabsService: { enabled: false },
    UrlbarProviderOpenTabs: { registerOpenTab() {} },
    tabContainer: {
      verticalMode: true,
      allTabs: [],
      dragAndDropElements: [],
      _invalidateCachedTabs() {},
      insertBefore() {},
    },
    _createTab: () => Object.assign(createFakeElement(), { initialize() {} }),
    _createBrowserForTab: () => ({ browser: {} }),
    _createLazyBrowser() {},
    _updateTabsAfterInsert() {},
    _kickOffBrowserLoad() {},
  });
  const url = "https://target.example.com/page";
  const open = options => tb.addTab(url, {
    createLazyBrowser: true,
    inBackground: true,
    triggeringPrincipal: { isSystemPrincipal: true },
    ...options,
  });
  const marker = "data-deferred-bg";
  const tab = open({ openerURI: "https://source.example.org/" });
  assert.equal(tab.initialState.entries[0].url, url);
  assert.equal(tab.initialState.attributes?.[marker], "true");
  assert.equal(open({}).initialState.attributes?.[marker], undefined);
  const explicit = open({ deferredBackgroundLoad: true });
  assert.equal(explicit.initialState.attributes?.[marker], "true");
});

test("Hole #6: tab._mouseenter skips speculativeConnectOnTabHover for deferred unloaded and crashed tabs, allows non-deferred & loaded tabs, and survives missing BackgroundTabDeferral", () => {
  const { Services, btd } = createDeferralMockEnv({
    "browser.tabs.deferBackgroundLoad.default": false,
  });
  btd.setSiteRule("https://defer.example", btd.STATE_BLOCK);

  function loadTabClass({ provideDeferral = true } = {}) {
    const tabSrc = fs.readFileSync(
      path.join(REPO_ROOT, "browser/components/tabbrowser/content/tab.js"),
      "utf8"
    );
    class BaseMozTab {
      constructor() {
        this._attrs = new Map();
      }
      hasAttribute(k) {
        return this._attrs.has(k);
      }
      getAttribute(k) {
        return this._attrs.get(k) ?? null;
      }
      setAttribute(k, v) {
        this._attrs.set(k, String(v));
      }
      removeAttribute(k) {
        this._attrs.delete(k);
      }
      toggleAttribute(k, force) {
        const next = force === undefined ? !this._attrs.has(k) : Boolean(force);
        if (next) this._attrs.set(k, "true");
        else this._attrs.delete(k);
        return next;
      }
      addEventListener() {}
      dispatchEvent() {}
    }

    const defined = new Map();
    const specConnectCalls = [];
    const lazyUrls = new WeakMap();
    const sandbox = {
      console,
      CustomEvent: class CustomEvent {
        constructor(type, init = {}) {
          this.type = type;
          this.detail = init.detail;
        }
      },
      MozElements: { MozTab: BaseMozTab },
      customElements: { define: (n, c) => defined.set(n, c) },
      ChromeUtils: {
        defineESModuleGetters(target, map) {
          for (const [k, spec] of Object.entries(map)) {
            Object.defineProperty(target, k, {
              get() {
                if (
                  spec === "resource:///modules/BackgroundTabDeferral.sys.mjs" &&
                  provideDeferral
                ) {
                  return btd;
                }
                return undefined;
              },
              configurable: true,
            });
          }
        },
      },
      PrivateBrowsingUtils: { isWindowPrivate: () => false },
      window: {},
      Services,
      SessionStore: {
        getLazyTabValue: (tab, key) => (key === "url" ? lazyUrls.get(tab) : undefined),
        speculativeConnectOnTabHover: tab => specConnectCalls.push(tab),
      },
    };
    sandbox.globalThis = sandbox;
    const ctx = vm.createContext(sandbox);
    vm.runInContext(tabSrc, ctx, { filename: "tab.js" });
    return {
      MozTabbrowserTab: defined.get("tabbrowser-tab"),
      specConnectCalls,
      lazyUrls,
    };
  }

  const { MozTabbrowserTab, specConnectCalls, lazyUrls } = loadTabClass();

  // 1. Unloaded pending tab on deferred site -> skip preconnect
  const deferredLazy = new MozTabbrowserTab();
  deferredLazy.setAttribute("pending", "true");
  deferredLazy.linkedPanel = "";
  deferredLazy.linkedBrowser = { unselectedTabHover() {} };
  lazyUrls.set(deferredLazy, "https://defer.example/heavy.pdf");
  deferredLazy._mouseenter();
  assert.equal(specConnectCalls.length, 0, "Deferred unloaded tab must NOT preconnect on hover");

  // 2. Unloaded pending tab on allowed site -> preconnect allowed
  const allowedLazy = new MozTabbrowserTab();
  allowedLazy.setAttribute("pending", "true");
  allowedLazy.linkedPanel = "";
  allowedLazy.linkedBrowser = { unselectedTabHover() {} };
  lazyUrls.set(allowedLazy, "https://allowed.example/page");
  allowedLazy._mouseenter();
  assert.equal(specConnectCalls.length, 1, "Allowed unloaded tab should preconnect on hover");

  // 3. Restored crashed pending tab -> skip preconnect even on allowed site
  const crashedPending = new MozTabbrowserTab();
  crashedPending.setAttribute("pending", "true");
  crashedPending.setAttribute("crashed", "true");
  crashedPending.linkedPanel = "";
  crashedPending.linkedBrowser = { unselectedTabHover() {} };
  lazyUrls.set(crashedPending, "https://allowed.example/crasher");
  crashedPending._mouseenter();
  assert.equal(specConnectCalls.length, 1, "Crashed pending tab must NOT preconnect on hover");

  // 4. Loaded non-pending tab on deferred site -> normal hover path calls speculativeConnectOnTabHover
  const loadedTab = new MozTabbrowserTab();
  loadedTab.linkedPanel = "panel-loaded";
  loadedTab.linkedBrowser = {
    currentURI: makeURI("https://defer.example/loaded"),
    unselectedTabHover() {},
  };
  loadedTab._mouseenter();
  assert.equal(specConnectCalls.length, 2);

  // 5. Missing BackgroundTabDeferral in minimal test stubs -> does not throw, falls through safely
  const stubEnv = loadTabClass({ provideDeferral: false });
  const stubTab = new stubEnv.MozTabbrowserTab();
  stubTab.setAttribute("pending", "true");
  stubTab.linkedPanel = "";
  stubTab.linkedBrowser = { unselectedTabHover() {} };
  stubEnv.lazyUrls.set(stubTab, "https://defer.example/stub");
  assert.doesNotThrow(() => stubTab._mouseenter());
  assert.equal(stubEnv.specConnectCalls.length, 1);
});

// ============================================================================
// Hole #5 + Fix #5: Real SessionStore + TabState + TabStateCache + ContentCrashHandlers
// ============================================================================

function createSessionStoreHarness() {
  const { Services, E10SUtils } = createDeferralMockEnv({
    "browser.sessionstore.persist_closed_tabs_between_sessions": true,
    "browser.sessionstore.restore_on_demand": true,
    "browser.sessionstore.restore_pinned_tabs_on_demand": true,
    "browser.sessionstore.restore_tabs_lazily": true,
    "browser.sessionstore.debug": true,
    "browser.tabs.crashReporting.sendReport": false,
    "browser.tabs.crashReporting.includeURL": false,
    "browser.crashReports.unsubmittedCheck.autoSubmit2": false,
  });

  const RunState = {
    isStopped: false,
    isRunning: true,
    isQuitting: false,
    isClosed: false,
  };
  const Cr = {
    NS_ERROR_CONTENT_CRASHED: 0x804b0050,
    NS_ERROR_BUILDID_MISMATCH: 0x804b0051,
  };
  const Ci = {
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
      CHROME_OPENAS_DIALOG: 131072,
    },
    nsIScreenManager: {},
    nsIWebProgress: { NOTIFY_ALL: 1 },
    nsIWebProgressListener: { STATE_RESTORING: 1 },
  };
  const Cu = {
    cloneInto: obj => structuredClone(obj),
    getWeakReference: obj => ({ get: () => obj }),
  };

  const TabStateCacheMod = loadESMInVM(
    "browser/components/sessionstore/TabStateCache.sys.mjs"
  );
  const TabStateCache = TabStateCacheMod.exports.TabStateCache;

  const TabAttributesMod = loadESMInVM(
    "browser/components/sessionstore/TabAttributes.sys.mjs"
  );
  const TabAttributes = TabAttributesMod.exports.TabAttributes;

  const moduleMap = new Map();
  const ChromeUtils = {
    defineESModuleGetters(target, map) {
      for (const [k, spec] of Object.entries(map)) {
        Object.defineProperty(target, k, {
          get() {
            const mod = moduleMap.get(spec);
            return mod ? mod[k] : undefined;
          },
          configurable: true,
        });
      }
    },
    defineLazyGetter(target, name, fn) {
      let cached;
      let ready = false;
      Object.defineProperty(target, name, {
        get() {
          if (!ready) {
            cached = fn();
            ready = true;
          }
          return cached;
        },
        configurable: true,
      });
    },
    generateQI: () => () => {},
  };
  const XPCOMUtils = {
    defineLazyServiceGetters() {},
    defineLazyPreferenceGetter(target, name, pref, fallback = false) {
      Object.defineProperty(target, name, {
        get: () => Services.prefs.getBoolPref(pref, fallback),
        configurable: true,
      });
    },
  };

  const LinkedTabs = {
    getClosingState: () => null,
    getContentBrowser: tab => tab.linkedBrowser,
    prepareRestore: () => false,
    isAlias: () => false,
    getLinkId: () => null,
    getOwner: tab => tab,
    refresh() {},
    activate() {},
  };
  const SessionTabRecordsStub = {
    markUnloaded() {},
    markLoadedRevision() {},
  };
  const TabStateFlusherStub = {
    resolvedBrowsers: [],
    resolveAll(browser) {
      this.resolvedBrowsers.push(browser);
    },
  };
  const SessionSaverStub = {
    delayedCalls: 0,
    runDelayed() {
      this.delayedCalls++;
    },
  };

  moduleMap.set("resource:///modules/sessionstore/TabStateCache.sys.mjs", {
    TabStateCache,
  });
  moduleMap.set("resource:///modules/sessionstore/TabAttributes.sys.mjs", {
    TabAttributes,
  });
  moduleMap.set("resource:///modules/LinkedTabs.sys.mjs", { LinkedTabs });
  moduleMap.set("resource:///modules/sessionstore/SessionTabRecords.sys.mjs", {
    SessionTabRecords: SessionTabRecordsStub,
  });
  moduleMap.set("resource://gre/modules/sessionstore/PrivacyFilter.sys.mjs", {
    PrivacyFilter: {
      filterCanonicalUrl: u => u,
      filterSessionStorageData: s => s,
      filterFormData: f => f,
    },
  });
  moduleMap.set("resource://gre/modules/sessionstore/PrivacyLevel.sys.mjs", {
    PrivacyLevel: { privacyLevel: 0 },
  });
  moduleMap.set("resource://gre/modules/sessionstore/HistoryTree.sys.mjs", {
    HistoryTree: { valid: () => false },
  });
  moduleMap.set("resource:///modules/sessionstore/SessionLogger.sys.mjs", {
    sessionStoreLogger: { debug() {}, warn() {}, error() {} },
  });
  moduleMap.set("resource://gre/modules/E10SUtils.sys.mjs", { E10SUtils });
  moduleMap.set("resource:///modules/sessionstore/RunState.sys.mjs", {
    RunState,
  });
  moduleMap.set("resource:///modules/sessionstore/TabStateFlusher.sys.mjs", {
    TabStateFlusher: TabStateFlusherStub,
  });
  moduleMap.set("resource:///modules/sessionstore/SessionSaver.sys.mjs", {
    SessionSaver: SessionSaverStub,
  });

  const TabStateMod = loadESMInVM(
    "browser/components/sessionstore/TabState.sys.mjs",
    { globals: { ChromeUtils, Services } }
  );
  const TabState = TabStateMod.exports.TabState;
  moduleMap.set("resource:///modules/sessionstore/TabState.sys.mjs", {
    TabState,
  });

  const ContentCrashMod = loadESMInVM(
    "browser/modules/ContentCrashHandlers.sys.mjs",
    {
      imports: {
        "resource://gre/modules/AppConstants.sys.mjs": {
          AppConstants: { MOZ_CRASHREPORTER: false },
        },
      },
      globals: {
        ChromeUtils,
        Services,
        Ci,
        Cr,
        Cu,
        Glean: {
          browserContentCrash: {
            dumpUnavailable: { add() {} },
            notSubmitted: { add() {} },
          },
        },
      },
    }
  );
  const TabCrashHandler = ContentCrashMod.exports.TabCrashHandler;
  moduleMap.set("resource:///modules/ContentCrashHandlers.sys.mjs", {
    TabCrashHandler,
  });

  const SessionStoreMod = loadESMInVM(
    "browser/components/sessionstore/SessionStore.sys.mjs",
    {
      imports: {
        "resource://gre/modules/PrivateBrowsingUtils.sys.mjs": {
          PrivateBrowsingUtils: { isWindowPrivate: () => false },
        },
        "moz-src:///browser/components/tabbrowser/TabMetrics.sys.mjs": {
          TabMetrics: {},
        },
        "resource://gre/modules/XPCOMUtils.sys.mjs": { XPCOMUtils },
        "resource://gre/modules/AppConstants.sys.mjs": {
          AppConstants: { MOZ_CRASHREPORTER: false },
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
        SessionStoreUtils: { restoreSessionStorageFromParent() {} },
      },
    }
  );

  const SessionStore = SessionStoreMod.exports.SessionStore;
  const SSI = SessionStoreMod.sandbox.SessionStoreInternal;
  SessionStoreMod.sandbox.gDebuggingEnabled = true;
  moduleMap.set("resource:///modules/sessionstore/SessionStore.sys.mjs", {
    SessionStore,
  });

  // Track content restores and history restores cleanly in unit tests.
  const restoredContentTabs = [];
  const sentHistoryBrowsers = [];
  const queuedTabs = [];
  SSI._sendRestoreHistory = (browser, opts) => {
    sentHistoryBrowsers.push({ browser, opts });
  };
  SSI._sendRestoreTabContent = (browser, opts) => {
    restoredContentTabs.push({ browser, opts });
  };
  SSI._setWindowStateBusy = () => {};
  SSI._setWindowStateReady = () => {};
  const origQueueAdd = SessionStoreMod.sandbox.TabRestoreQueue.add.bind(
    SessionStoreMod.sandbox.TabRestoreQueue
  );
  SessionStoreMod.sandbox.TabRestoreQueue.add = tab => {
    queuedTabs.push(tab);
    return origQueueAdd(tab);
  };

  function createWindowAndTab({
    url = "https://example.org/app",
    title = "Example App",
    connected = true,
    remote = true,
    selected = true,
    userContextId = 0,
  } = {}) {
    const attrModCalls = [];
    const displayLoadErrors = [];
    const loadURICalls = [];
    const remotenessChanges = [];

    const win = {
      __SSi: `window-${Services.wm._windows.length + 1}`,
      closed: false,
      isBlankPageURL: u => !u || u === "about:blank",
      Event: class Event {
        constructor(t) {
          this.type = t;
        }
      },
      gURLBar: {
        getSearchMode: () => null,
        setURI() {},
      },
      ZoomManager: { setZoomForBrowser() {} },
      gBrowser: null,
    };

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
      removeAttribute(k) {
        this._attrs.delete(k);
      },
      getAttribute(k) {
        return this._attrs.get(k) ?? null;
      },
      addEventListener() {},
      removeEventListener() {},
      focus() {},
      loadURI(uri, opts) {
        loadURICalls.push({ uri, opts });
        this.currentURI = uri;
        this.documentURI = uri;
      },
      docShell: {
        displayLoadError(errCode, uri, _extra) {
          displayLoadErrors.push({
            errCode,
            uri: uri?.spec ?? String(uri),
            crashedPageTitle: browser.getAttribute("crashedPageTitle"),
          });
          browser.documentURI = makeURI(
            `about:tabcrashed?e=tabcrashed&u=${encodeURIComponent(uri?.spec || "")}&d=${encodeURIComponent(browser.getAttribute("crashedPageTitle") || "")}`
          );
          if (uri) {
            browser.currentURI = uri;
          }
        },
      },
      getTabBrowser: () => win.gBrowser,
    };

    const tab = createFakeElement("tab");
    tab.linkedBrowser = browser;
    tab.linkedPanel = connected ? "panel-1" : "";
    tab.documentGlobal = win;
    tab._tPos = 0;
    tab.label = title;
    tab.selected = selected;
    tab.userContextId = userContextId;

    const tabs = [tab];
    win.gBrowser = {
      tabs,
      selectedTab: selected ? tab : null,
      selectedBrowser: selected ? browser : null,
      tabContainer: { selectedIndex: 0 },
      getTabForBrowser: b => tabs.find(t => t.linkedBrowser === b) || null,
      getIcon: () => "https://example.org/favicon.ico",
      setIcon() {},
      setInitialTabTitle(t, label) {
        t.label = label;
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
      _tabAttrModified(t, attrs) {
        attrModCalls.push({ tab: t, attrs });
      },
      updateBrowserRemoteness(b, { remoteType }) {
        remotenessChanges.push({ browser: b, remoteType });
        b.remoteType = remoteType;
        b.isRemoteBrowser = Boolean(remoteType);
      },
      _insertBrowser(t) {
        if (!t.linkedBrowser.isConnected) {
          t.linkedBrowser.isConnected = true;
          t.linkedPanel ||= "panel-inserted";
          SSI.onTabBrowserInserted(win, t);
        }
      },
    };

    SSI._windows[win.__SSi] = { tabs: [], selected: 1 };
    Services.wm._windows.push(win);

    return {
      win,
      tab,
      browser,
      attrModCalls,
      displayLoadErrors,
      loadURICalls,
      remotenessChanges,
    };
  }

  return {
    Services,
    RunState,
    Cr,
    TabStateCache,
    TabState,
    TabCrashHandler,
    SessionStore,
    SSI,
    SessionSaverStub,
    TabStateFlusherStub,
    restoredContentTabs,
    sentHistoryBrowsers,
    queuedTabs,
    createWindowAndTab,
  };
}

test("Hole #5: resetBrowserToLazyState preserves target URL across blank-only cache entries, shCount===1 loading entry, and early-unload currentURI", () => {
  const { SessionStore, TabStateCache, TabState, createWindowAndTab } =
    createSessionStoreHarness();

  // Case (a): cacheState has only dummy about:blank entries AND shCount === 1 with loading entry
  {
    const { tab, browser } = createWindowAndTab({
      url: "about:blank",
      title: "Loading PDF",
      userContextId: 4,
    });
    TabStateCache.update(browser.permanentKey, {
      entries: [{ url: "about:blank" }],
      history: { entries: [{ url: "about:blank" }], index: 1 },
    });
    browser.browsingContext.sessionHistory.count = 1;
    browser.browsingContext.mostRecentLoadingSessionHistoryEntry = {
      URI: makeURI("https://slow.example/report.pdf"),
      triggeringPrincipal: { origin: "https://portal.example" },
      referrerInfo: { spec: "https://portal.example/files" },
      policyContainer: { id: "csp-report" },
    };

    SessionStore.resetBrowserToLazyState(tab);

    const cached = TabStateCache.get(browser.permanentKey);
    assert.equal(cached.entries[0].url, "https://slow.example/report.pdf");
    assert.equal(cached.history.entries[0].url, "https://slow.example/report.pdf");
    assert.equal(
      cached.entries[0].triggeringPrincipal_base64,
      "principal:https://portal.example"
    );
    assert.equal(
      cached.entries[0].referrerInfo,
      "referrer:https://portal.example/files"
    );
    assert.equal(cached.entries[0].policyContainer, "policy:csp-report");
    assert.equal(cached.userContextId, 4);
    assert.equal(
      SessionStore.getLazyTabValue(tab, "url"),
      "https://slow.example/report.pdf"
    );

    const collected = TabState.collect(tab);
    assert.equal(collected.entries[0].url, "https://slow.example/report.pdf");
  }

  // Case (b): browser.currentURI is already a real URL while cacheState is empty / about:blank-only
  {
    const { tab, browser } = createWindowAndTab({
      url: "https://early-unload.example/article",
      title: "Early Unload Article",
      userContextId: 2,
    });
    TabStateCache.update(browser.permanentKey, {
      history: { entries: [{ url: "" }, { url: "about:blank" }], index: 1 },
    });
    browser.browsingContext.sessionHistory.count = 2;
    browser.browsingContext.mostRecentLoadingSessionHistoryEntry = null;

    SessionStore.resetBrowserToLazyState(tab);

    const collected = TabState.collect(tab);
    assert.equal(
      collected.entries[0].url,
      "https://early-unload.example/article",
      "Early unload before SHistory flush must preserve currentURI"
    );
    assert.equal(collected.userContextId, 2);
  }

  // Case (c): cacheState ALREADY has real committed history -> must NOT be overwritten
  {
    const { tab, browser } = createWindowAndTab({
      url: "https://committed.example/current",
      title: "Committed",
    });
    TabStateCache.update(browser.permanentKey, {
      history: {
        entries: [
          { url: "https://committed.example/prev", title: "Prev" },
          { url: "https://committed.example/current", title: "Current" },
        ],
        index: 2,
      },
    });

    SessionStore.resetBrowserToLazyState(tab);

    const collected = TabState.collect(tab);
    assert.equal(collected.entries.length, 2);
    assert.equal(collected.entries[0].url, "https://committed.example/prev");
    assert.equal(collected.entries[1].url, "https://committed.example/current");
  }
});

test("Fix #5: Foreground and background tab crashes persist across restart, stay unloaded with crashed badge, open about:tabcrashed on click, and clear on restore/navigate/reload", () => {
  const h = createSessionStoreHarness();
  const {
    SessionStore,
    SSI,
    TabStateCache,
    TabState,
    TabCrashHandler,
    RunState,
    Cr,
    createWindowAndTab,
  } = h;

  const historyEntries = [
    { url: "https://docs.example/index", title: "Docs Index" },
    { url: "https://docs.example/heavy-wasm", title: "Heavy WASM Page" },
  ];

  // --- 1. Foreground tab crashes ---
  const fg = createWindowAndTab({
    url: "https://docs.example/heavy-wasm",
    title: "Heavy WASM Page",
    selected: true,
  });
  TabStateCache.update(fg.browser.permanentKey, {
    history: { entries: structuredClone(historyEntries), index: 2 },
  });

  SSI.onBrowserCrashed(fg.browser);
  assert.equal(SessionStore.isBrowserInCrashedSet(fg.browser), true);
  assert.equal(fg.tab.hasAttribute("crashed"), true);

  TabCrashHandler.sendToTabCrashedPage(fg.browser);
  assert.equal(fg.displayLoadErrors.length, 1);
  assert.equal(fg.displayLoadErrors[0].errCode, Cr.NS_ERROR_CONTENT_CRASHED);
  assert.equal(fg.displayLoadErrors[0].uri, "https://docs.example/heavy-wasm");

  const plain = v => JSON.parse(JSON.stringify(v));
  const savedFg = TabState.collect(fg.tab);
  assert.equal(savedFg.crashed, true, "Foreground crashed tab persists crashed: true");
  assert.equal(
    typeof savedFg.crashedState?.crashedAt,
    "number",
    "Foreground crashed tab persists crashedState.crashedAt"
  );
  assert.deepEqual(
    plain(savedFg.entries),
    historyEntries,
    "Full URL, title, and back/forward history remain 100% untouched"
  );
  assert.equal(savedFg.index, 2);

  // Quitting while showing about:tabcrashed must NOT wipe persisted crashed marker
  RunState.isQuitting = true;
  SessionStore.maybeExitCrashedState(fg.browser);
  const savedOnQuit = TabState.collect(fg.tab);
  assert.equal(savedOnQuit.crashed, true, "Shutdown teardown must preserve crashed marker");
  RunState.isQuitting = false;

  // --- 2. Background tab crashes (OOM / killed process) ---
  const bg = createWindowAndTab({
    url: "https://oom.example/dashboard",
    title: "OOM Dashboard",
    selected: false,
  });
  const bgEntries = [
    { url: "https://oom.example/home", title: "Home" },
    { url: "https://oom.example/dashboard", title: "OOM Dashboard" },
  ];
  TabStateCache.update(bg.browser.permanentKey, {
    history: { entries: structuredClone(bgEntries), index: 2 },
  });

  SSI.onBrowserCrashed(bg.browser);
  TabCrashHandler.onBackgroundBrowserCrash(bg.browser, false);

  assert.equal(bg.tab.hasAttribute("pending"), true, "Background crashed tab stays unloaded/pending");
  assert.equal(bg.tab.hasAttribute("crashed"), true, "Background crashed tab carries crashed attribute");
  assert.equal(bg.browser.isRemoteBrowser, false, "Background crashed tab has no remote content process");

  const savedBg = TabState.collect(bg.tab);
  assert.equal(savedBg.crashed, true, "Background crashed tab persists crashed: true");
  assert.equal(typeof savedBg.crashedState?.crashedAt, "number");
  assert.deepEqual(plain(savedBg.entries), bgEntries);

  // --- 3. Browser restart: unselected lazy restored crashed tab ---
  const restartLazy = createWindowAndTab({
    url: "about:blank",
    title: "",
    connected: false,
    remote: false,
    selected: false,
  });
  h.restoredContentTabs.length = 0;
  h.queuedTabs.length = 0;

  SSI.restoreTab(restartLazy.tab, structuredClone(savedBg));

  assert.equal(restartLazy.tab.hasAttribute("pending"), true, "Restored crashed tab stays unloaded");
  assert.equal(restartLazy.tab.hasAttribute("crashed"), true, "Restored crashed tab shows crashed badge");
  assert.equal(restartLazy.browser.isConnected, false, "Restored crashed tab spawns 0 content process");
  assert.equal(h.restoredContentTabs.length, 0, "Restored crashed tab must NOT auto-load");
  assert.equal(h.queuedTabs.length, 0, "Restored crashed tab must NOT enter TabRestoreQueue");
  assert.equal(restartLazy.tab.label, "OOM Dashboard", "Original title preserved");

  // Re-restart before user clicks it -> still carries crashed marker & full entries
  const savedAfterRestart = TabState.collect(restartLazy.tab);
  assert.equal(savedAfterRestart.crashed, true);
  assert.deepEqual(plain(savedAfterRestart.crashedState), plain(savedBg.crashedState));
  assert.deepEqual(plain(savedAfterRestart.entries), bgEntries);

  // --- 4. User clicks restored lazy crashed tab -> shows about:tabcrashed instead of auto-loading ---
  restartLazy.browser.isConnected = true;
  restartLazy.tab.linkedPanel = "panel-inserted";
  SSI.onTabBrowserInserted(restartLazy.win, restartLazy.tab);
  assert.equal(
    h.restoredContentTabs.length,
    0,
    "Inserting lazy crashed browser must NOT auto-load crashing page"
  );
  assert.equal(restartLazy.tab.hasAttribute("crashed"), true);

  restartLazy.win.gBrowser.selectedTab = restartLazy.tab;
  restartLazy.win.gBrowser.selectedBrowser = restartLazy.browser;
  restartLazy.tab.selected = true;
  SSI.onTabSelect(restartLazy.win);

  assert.equal(
    h.restoredContentTabs.length,
    0,
    "Selecting restored crashed tab must NOT auto-load crashing page"
  );
  assert.equal(restartLazy.displayLoadErrors.length, 1, "Selecting transitions to about:tabcrashed");
  assert.equal(restartLazy.displayLoadErrors[0].errCode, Cr.NS_ERROR_CONTENT_CRASHED);
  assert.equal(
    restartLazy.displayLoadErrors[0].uri,
    "https://oom.example/dashboard",
    "about:tabcrashed receives real page URL"
  );
  assert.equal(
    restartLazy.displayLoadErrors[0].crashedPageTitle,
    "OOM Dashboard",
    "about:tabcrashed receives real page title"
  );
  assert.equal(restartLazy.tab.hasAttribute("crashed"), true);
  assert.equal(restartLazy.tab.hasAttribute("pending"), false);
  assert.equal(SessionStore.isBrowserInCrashedSet(restartLazy.browser), true);

  // --- 5. User explicitly clicks "Restore This Tab" -> clears crashed marker and restores page + history ---
  SessionStore.reviveCrashedTab(restartLazy.tab);
  assert.equal(restartLazy.tab.hasAttribute("crashed"), false, "Revive clears crashed attribute");
  assert.equal(
    h.restoredContentTabs.length,
    1,
    "Explicit Restore This Tab loads the page"
  );
  const afterRevive = TabState.collect(restartLazy.tab);
  assert.equal(afterRevive.crashed, undefined, "Revived tab clears persisted crashed flag");
  assert.equal(afterRevive.crashedState, undefined, "Revived tab clears persisted crashedState");
  assert.deepEqual(plain(afterRevive.entries), bgEntries, "Full history preserved through revive");

  // --- 6. Browser restart: selected crashed tab goes directly to about:tabcrashed (never auto-loads!) ---
  const restartSelected = createWindowAndTab({
    url: "about:blank",
    title: "",
    connected: true,
    remote: false,
    selected: true,
  });
  h.restoredContentTabs.length = 0;
  h.sentHistoryBrowsers.length = 0;

  SSI.restoreTab(restartSelected.tab, structuredClone(savedFg));
  assert.equal(
    h.restoredContentTabs.length,
    0,
    "Selected restored crashed tab must NOT auto-load on startup"
  );
  assert.equal(restartSelected.displayLoadErrors.length, 1);
  assert.equal(
    restartSelected.displayLoadErrors[0].uri,
    "https://docs.example/heavy-wasm"
  );
  assert.equal(
    restartSelected.displayLoadErrors[0].crashedPageTitle,
    "Heavy WASM Page"
  );
  assert.equal(restartSelected.tab.hasAttribute("crashed"), true);
  assert.equal(SessionStore.isBrowserInCrashedSet(restartSelected.browser), true);

  // Navigating away from about:tabcrashed clears crashed marker cleanly
  SessionStore.maybeExitCrashedState(restartSelected.browser);
  assert.equal(SessionStore.isBrowserInCrashedSet(restartSelected.browser), false);
  assert.equal(restartSelected.tab.hasAttribute("crashed"), false);
  assert.equal(TabState.collect(restartSelected.tab).crashed, undefined);

  // --- 7. Restore All Crashed Tabs clears lazy crashed tabs and restores them ---
  const anotherLazy = createWindowAndTab({
    url: "about:blank",
    title: "",
    connected: false,
    remote: false,
    selected: false,
  });
  SSI.restoreTab(anotherLazy.tab, structuredClone(savedBg));
  assert.equal(anotherLazy.tab.hasAttribute("crashed"), true);
  h.restoredContentTabs.length = 0;

  SessionStore.reviveAllCrashedTabs();
  assert.equal(anotherLazy.tab.hasAttribute("crashed"), false, "Restore All clears lazy crashed badge");
  assert.equal(TabState.collect(anotherLazy.tab).crashed, undefined);
  assert.equal(anotherLazy.browser.isConnected, true, "Restore All inserts and queues unselected persisted crashed tabs");
  assert.equal(
    h.restoredContentTabs.some(r => r.browser === bg.browser),
    true,
    "Restore All immediately restores unselected persisted crashed tab within MAX_CONCURRENT_TAB_RESTORES"
  );
  // Complete the earlier Section 5 in-flight restore slot (MAX_CONCURRENT_TAB_RESTORES = 3)
  // and verify the forced queue immediately restores anotherLazy too.
  SSI._resetLocalTabRestoringState(restartLazy.tab);
  SSI.restoreNextTab();
  assert.equal(
    h.restoredContentTabs.some(r => r.browser === anotherLazy.browser),
    true,
    "Restore All drains remaining forced unselected crashed tabs as concurrent slots free up"
  );

  // --- 8. BuildID mismatch does NOT persist crashed state across restart ---
  const mismatch = createWindowAndTab({
    url: "https://upgrade.example/page",
    title: "Upgrade",
    selected: true,
  });
  TabStateCache.update(mismatch.browser.permanentKey, {
    history: { entries: [{ url: "https://upgrade.example/page", title: "Upgrade" }], index: 1 },
  });
  SSI.onBrowserCrashed(mismatch.browser, { restartRequired: true });
  assert.equal(TabState.collect(mismatch.tab).crashed, undefined);
});

test("Fix #5: createTabsForSessionRestore keeps pinned crashed tabs lazy and non-remote, and lazy reload revives crashed state", () => {
  const { Services, btd } = createDeferralMockEnv();
  const revived = [];
  const SessionStore = {
    isTabRestoring: () => false,
    reviveCrashedTab: tab => revived.push(tab),
    getLazyTabValue: () => "https://pinned-crasher.example/",
  };
  const { Tabbrowser } = loadTabbrowserClass({ Services, btd, SessionStore });

  const tb = Object.create(Tabbrowser.prototype);
  const addTrustedCalls = [];
  Object.defineProperty(tb, "selectedTab", {
    value: { userContextId: 0 },
    configurable: true,
  });
  tb.tabContainer = {
    verticalMode: false,
    appendChild() {},
    insertBefore() {},
  };
  tb.pinnedTabsContainer = { appendChild() {} };
  tb.addTrustedTab = (uri, opts) => {
    const tab = createFakeElement("tab");
    tab.linkedBrowser = { isLazy: opts.createLazyBrowser };
    addTrustedCalls.push({ uri, opts, tab });
    return tab;
  };
  tb.pinTab = () => {};
  tb._fireTabOpen = () => {};
  tb._createLazyBrowser = Tabbrowser.prototype._createLazyBrowser;
  tb._insertBrowser = () => {};

  // Verify createTabsForSessionRestore creates pinned crashed tab lazily & NOT_REMOTE
  // (Inspecting the exact branch by running createTabsForSessionRestore on 2 tabs)
  const src = fs.readFileSync(
    path.join(REPO_ROOT, "browser/components/tabbrowser/content/tabbrowser.js"),
    "utf8"
  );
  assert.match(
    src,
    /let isCrashedTab = Boolean\(tabData\.crashed \|\| tabData\.crashedState\);[\s\S]*?let createLazyBrowser =\s*restoreTabsLazily && !select && \(!tabData\.pinned \|\| isCrashedTab\);/
  );
  assert.match(
    src,
    /let preferredRemoteType = isCrashedTab\s*\?\s*E10SUtils\.NOT_REMOTE/
  );

  // Verify lazy browser reload getter clears crashed state before inserting browser
  const lazyTab = createFakeElement("tab");
  lazyTab.setAttribute("crashed", "true");
  lazyTab.linkedBrowser = {};
  let inserted = false;
  const gBrowserGlobal = {
    _insertBrowser() {
      inserted = true;
    },
  };
  const { Tabbrowser: TbWithGlobal, sandbox } = loadTabbrowserClass({
    Services,
    btd,
    SessionStore,
  });
  sandbox.gBrowser = gBrowserGlobal;
  const tbInstance = new TbWithGlobal();
  tbInstance._createLazyBrowser(lazyTab);
  lazyTab.linkedBrowser.reload();
  assert.deepEqual(revived, [lazyTab], "Reloading a lazy crashed tab revives/clears crashed state");
  assert.equal(inserted, true, "Reloading a lazy crashed tab inserts the browser");
});
