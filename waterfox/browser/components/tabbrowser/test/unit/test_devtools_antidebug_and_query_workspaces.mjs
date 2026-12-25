/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../../../..");

async function loadWorkspacesModule(sessionStoreMock, linkedTabsMock) {
  const srcPath = path.join(
    REPO_ROOT,
    "waterfox/browser/components/tabbrowser/TreeTabsWorkspaces.sys.mjs"
  );
  const raw = fs.readFileSync(srcPath, "utf8");
  const context = vm.createContext({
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
      uuid: { generateUUID: () => ({ toString: () => "{mock-uuid-1}" }) },
    },
    Cc: {},
    Ci: {},
    Cr: { NS_ERROR_OFFLINE: 0x804b0010 },
    Cu: { reportError() {} },
    ChromeUtils: {
      defineESModuleGetters(target, specifiers) {
        for (const key of Object.keys(specifiers)) {
          if (key === "SessionStore") {
            target[key] = sessionStoreMock;
          } else if (key === "LinkedTabs") {
            target[key] = linkedTabsMock;
          } else if (key === "TreeTabsUI") {
            target[key] = { withFinalTreeRender: (_w, fn) => fn() };
          } else if (key === "PrivateBrowsingUtils") {
            target[key] = { isWindowPrivate: () => false };
          } else {
            target[key] = {};
          }
        }
      },
    },
  });
  const mod = new vm.SourceTextModule(raw, {
    context,
    identifier: srcPath,
  });
  await mod.link(() => {
    throw new Error("Unexpected static import in TreeTabsWorkspaces.sys.mjs");
  });
  await mod.evaluate();
  return mod.namespace;
}

test("DevTools anti-debugger defaults, Inspector focus-hijack suppression, and eval debugger-trap filtering", () => {
  const generalPrefs = fs.readFileSync(
    path.join(REPO_ROOT, "waterfox/browser/app/profile/00-general.js"),
    "utf8"
  );
  const debuggerPrefs = fs.readFileSync(
    path.join(REPO_ROOT, "devtools/client/preferences/debugger.js"),
    "utf8"
  );
  assert.match(
    generalPrefs,
    /pref\("devtools\.debugger\.pause-on-debugger-statement",\s*false\);/
  );
  assert.match(
    generalPrefs,
    /pref\("devtools\.debugger\.focus-on-debugger-statement",\s*false\);/
  );
  assert.match(
    debuggerPrefs,
    /pref\("devtools\.debugger\.pause-on-debugger-statement",\s*false\);/
  );
  assert.match(
    debuggerPrefs,
    /pref\("devtools\.debugger\.focus-on-debugger-statement",\s*false\);/
  );

  const toolboxSrc = fs.readFileSync(
    path.join(REPO_ROOT, "devtools/client/framework/toolbox.js"),
    "utf8"
  );
  assert.match(
    toolboxSrc,
    /"devtools\.debugger\.pause-on-debugger-statement":\s*\{\s*name:\s*"shouldPauseOnDebuggerStatement",\s*thread:\s*true/
  );
  assert.match(toolboxSrc, /reason !== "debuggerStatement"/);
  assert.match(toolboxSrc, /this\.currentToolId === "jsdebugger"/);
  assert.match(toolboxSrc, /devtools\.debugger\.focus-on-debugger-statement/);

  const threadSrc = fs.readFileSync(
    path.join(REPO_ROOT, "devtools/server/actors/thread.js"),
    "utf8"
  );
  const match =
    /_isTrivialDebuggerTrapSource\(source\)\s*\{[\s\S]*?\n  \}/.exec(threadSrc);
  assert.ok(match, "_isTrivialDebuggerTrapSource method exists in thread.js");
  const fn = new Function(
    "opts",
    "source",
    `const obj = { _options: opts, ${match[0]} }; return obj._isTrivialDebuggerTrapSource(source);`
  );

  // Drops dynamic anti-inspect debugger spam when pause-on-debugger-statement is false
  assert.equal(
    fn(
      { shouldPauseOnDebuggerStatement: false },
      { introductionType: "eval", text: "debugger;" }
    ),
    true
  );
  assert.equal(
    fn(
      { shouldPauseOnDebuggerStatement: false },
      {
        introductionType: "Function",
        text: "function anonymous(\n) {\n/* anti-devtools */ debugger; // spam\n}",
      }
    ),
    true
  );
  assert.equal(
    fn(
      { shouldPauseOnDebuggerStatement: false },
      { introductionType: "setInterval", text: "{ debugger; debugger }" }
    ),
    true
  );

  // Never drops real code that contains statements alongside debugger, static scriptElements, or when user explicitly enabled pause-on-debugger-statement
  assert.equal(
    fn(
      { shouldPauseOnDebuggerStatement: false },
      {
        introductionType: "eval",
        text: "const x = computeState(); debugger; return x;",
      }
    ),
    false
  );
  assert.equal(
    fn(
      { shouldPauseOnDebuggerStatement: false },
      { introductionType: "scriptElement", text: "debugger;" }
    ),
    false
  );
  assert.equal(
    fn(
      { shouldPauseOnDebuggerStatement: true },
      { introductionType: "eval", text: "debugger;" }
    ),
    false
  );
});

test("TreeTabsWorkspaces matches unloaded SessionStore tabs without waking them and projects LinkedTabs cleanly", async () => {
  const customTabValues = new WeakMap();
  const customWinValues = new WeakMap();
  let getTabStateCalls = 0;

  const SessionStore = {
    getCustomTabValue(tab, key) {
      return customTabValues.get(tab)?.get(key) || "";
    },
    setCustomTabValue(tab, key, val) {
      if (!customTabValues.has(tab)) {
        customTabValues.set(tab, new Map());
      }
      customTabValues.get(tab).set(key, String(val));
    },
    deleteCustomTabValue(tab, key) {
      customTabValues.get(tab)?.delete(key);
    },
    getCustomWindowValue(win, key) {
      return customWinValues.get(win)?.get(key) || "";
    },
    setCustomWindowValue(win, key, val) {
      if (!customWinValues.has(win)) {
        customWinValues.set(win, new Map());
      }
      customWinValues.get(win).set(key, String(val));
    },
    getTabState(tab) {
      getTabStateCalls++;
      return JSON.stringify({
        entries: [{ url: tab._ssUrl || "about:blank", title: tab.label || "" }],
        index: 1,
      });
    },
  };

  const families = new Map();
  let nextFam = 1;
  const LinkedTabs = {
    getOwner(tab) {
      return tab._family?.owner || tab;
    },
    getEntries(tab) {
      return tab._family ? [...tab._family.entries].filter(t => !t.closing) : [tab];
    },
    copy(sourceTab, { targetWindow }) {
      let fam = sourceTab._family;
      if (!fam) {
        fam = { id: `fam-${nextFam++}`, owner: sourceTab, entries: new Set([sourceTab]) };
        families.set(fam.id, fam);
        sourceTab._family = fam;
      }
      const alias = makeTab({
        url: sourceTab.linkedBrowser?.currentURI?.spec || "about:blank",
        lazyUrl: sourceTab.__SS_lazyData?.url,
        title: sourceTab.label,
        pending: sourceTab.hasAttribute("pending"),
        win: targetWindow,
      });
      alias._family = fam;
      fam.entries.add(alias);
      targetWindow.gBrowser.tabs.push(alias);
      return alias;
    },
  };

  function makeTab({ url, lazyUrl, ssUrl, title = "", pending = false, group = null, win = null }) {
    const attrs = new Map();
    if (pending) {
      attrs.set("pending", "true");
    }
    let woke = false;
    const tab = {
      label: title,
      pinned: false,
      closing: false,
      isConnected: true,
      group,
      documentGlobal: win,
      linkedPanel: pending ? null : "panel-1",
      __SS_lazyData: lazyUrl ? { url: lazyUrl, title } : undefined,
      _ssUrl: ssUrl,
      hasAttribute: k => attrs.has(k),
      getAttribute: k => attrs.get(k) || null,
      setAttribute: (k, v) => attrs.set(k, String(v)),
      removeAttribute: k => attrs.delete(k),
      get woke() {
        return woke;
      },
      linkedBrowser: {
        currentURI: {
          get spec() {
            return url;
          },
        },
        reload() {
          woke = true;
        },
      },
    };
    return tab;
  }

  const wsMod = await loadWorkspacesModule(SessionStore, LinkedTabs);
  const {
    normalizeWorkspaceQuery,
    inspectTabMetadataWithoutWaking,
    tabMatchesWorkspaceQuery,
  } = wsMod;

  assert.equal(normalizeWorkspaceQuery(null), null);
  assert.equal(normalizeWorkspaceQuery({ domain: "   " }), null);
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(
        normalizeWorkspaceQuery({
          domain: " docs.example.org ",
          loaded: false,
          title: "RFC",
        })
      )
    ),
    { domain: "docs.example.org", loaded: false, title: "RFC" }
  );

  const unloadedLazyTab = makeTab({
    url: "about:blank",
    lazyUrl: "https://sub.research.org/papers/42",
    title: "Distributed Consensus Notes",
    pending: true,
  });
  const unloadedSsTab = makeTab({
    url: "about:blank",
    ssUrl: "https://archive.research.org/rfc/9000.pdf",
    title: "QUIC Transport Specification",
    pending: true,
  });
  const loadedOtherTab = makeTab({
    url: "https://mail.other.net/inbox",
    title: "Inbox",
    pending: false,
  });

  const metaLazy = inspectTabMetadataWithoutWaking(unloadedLazyTab);
  assert.equal(metaLazy.loaded, false);
  assert.equal(metaLazy.host, "sub.research.org");
  assert.equal(unloadedLazyTab.woke, false);

  assert.equal(
    tabMatchesWorkspaceQuery(unloadedLazyTab, { domain: "research.org", loaded: false }),
    true
  );
  assert.equal(
    tabMatchesWorkspaceQuery(unloadedSsTab, { url: "*/rfc/*.pdf" }),
    true
  );
  assert.equal(getTabStateCalls, 1);
  assert.equal(unloadedSsTab.woke, false);
  assert.equal(
    tabMatchesWorkspaceQuery(loadedOtherTab, { domain: "research.org" }),
    false
  );
});

test("inspectTabMetadataWithoutWaking uses zero-JSON SessionStore fast APIs across 1,200 lazy tabs", async () => {
  let getTabStateCalls = 0;
  let getLazyTabValueCalls = 0;
  let collectObjCalls = 0;

  const fastSessionStore = {
    getLazyTabValue(tab, key) {
      getLazyTabValueCalls++;
      return key === "url" ? (tab._fastLazyUrl || "") : (tab._fastLazyTitle || "");
    },
    collectTabStateObject(tab) {
      collectObjCalls++;
      return tab._objUrl ? { index: 1, entries: [{ url: tab._objUrl, title: tab._objTitle || "" }] } : null;
    },
    getTabState() {
      getTabStateCalls++;
      throw new Error("getTabState must NEVER be called when fast zero-JSON APIs exist");
    },
  };

  const { inspectTabMetadataWithoutWaking } = await loadWorkspacesModule(fastSessionStore, {});

  const tabs = [];
  for (let i = 0; i < 1200; i++) {
    const useObjFallback = i % 100 === 0;
    tabs.push({
      linkedPanel: null,
      label: useObjFallback ? "" : `Lazy Tab ${i}`,
      _fastLazyUrl: useObjFallback ? "" : `https://host-${i % 25}.example.org/item/${i}`,
      _fastLazyTitle: "",
      _objUrl: useObjFallback ? `https://fallback.example.net/doc/${i}` : "",
      _objTitle: useObjFallback ? `Fallback Doc ${i}` : "",
      hasAttribute(name) { return name === "pending"; },
      getAttribute() { return ""; },
      linkedBrowser: { currentURI: { spec: "about:blank" }, userTypedValue: "" },
    });
  }

  const t0 = performance.now();
  const metas = tabs.map(t => inspectTabMetadataWithoutWaking(t));
  const elapsedMs = performance.now() - t0;

  assert.equal(getTabStateCalls, 0, "must make ZERO JSON getTabState calls across 1,200 lazy tabs");
  assert.equal(getLazyTabValueCalls, 1200 + 12, "uses getLazyTabValue for URL + missing-label title");
  assert.equal(collectObjCalls, 12, "falls back to collectTabStateObject only when getLazyTabValue is empty");
  assert.equal(metas[0].host, "fallback.example.net");
  assert.equal(metas[0].title, "Fallback Doc 0");
  assert.equal(metas[1].host, "host-1.example.org");
  assert.equal(metas[1199].loaded, false);
  assert.ok(elapsedMs < 250, `expected < 250ms for 1,200 lazy tabs, took ${elapsedMs.toFixed(1)}ms`);
});

test("WfTabAuthority never throws on lazy, discarded, non-remote, or tearing-down tabs/browsers", async () => {
  const prevChromeUtils = globalThis.ChromeUtils;
  globalThis.ChromeUtils = {
    defineESModuleGetters(target, specifiers) {
      for (const key of Object.keys(specifiers)) {
        if (key === "PrivateTab") {
          target[key] = { container: { userContextId: 7 }, isPrivate: () => false };
        } else if (key === "PrivateBrowsingUtils") {
          target[key] = { isWindowPrivate: () => false, isBrowserPrivate: () => false };
        } else if (key === "ContextualIdentityService") {
          target[key] = {
            getTabIsolation: id => (id === 7 ? { privateTab: true } : null),
            getUserContextLabel: id => (id === 7 ? "Private" : "Personal"),
          };
        } else {
          target[key] = {};
        }
      }
    },
  };
  let isTabPrivate;
  let isBrowserPrivate;
  try {
    const modUrl = new URL(
      "../../WfTabAuthority.sys.mjs?test-authority=1",
      import.meta.url
    );
    ({ isTabPrivate, isBrowserPrivate } = await import(modUrl.href));
  } finally {
    if (prevChromeUtils === undefined) {
      delete globalThis.ChromeUtils;
    } else {
      globalThis.ChromeUtils = prevChromeUtils;
    }
  }

  let principalReads = 0;
  const nonRemoteBrowser = {
    get browsingContext() {
      throw new TypeError("browsingContext unavailable");
    },
    get contentPrincipal() {
      principalReads++;
      throw new TypeError("this.contentDocument is null");
    },
    getAttribute() {
      throw new TypeError("disconnected node");
    },
  };
  assert.equal(isBrowserPrivate(nonRemoteBrowser), false);
  assert.equal(principalReads, 1, "contentPrincipal must be read at most once");

  let privatePrincipalReads = 0;
  const privateContainerBrowser = {
    browsingContext: { usePrivateBrowsing: false },
    get contentPrincipal() {
      privatePrincipalReads++;
      return { originAttributes: { privateBrowsingId: 0, userContextId: 7 } };
    },
    getAttribute() {
      return "";
    },
  };
  assert.equal(isBrowserPrivate(privateContainerBrowser), true);
  assert.equal(privatePrincipalReads, 1);

  let lazyBrowserAccessed = false;
  const lazyTab = {
    linkedPanel: null,
    get linkedBrowser() {
      lazyBrowserAccessed = true;
      throw new Error("must not touch linkedBrowser on lazy tabs");
    },
    hasAttribute: () => false,
    get userContextId() {
      throw new TypeError("tearing down");
    },
    getAttribute() {
      throw new TypeError("tearing down");
    },
  };
  assert.equal(isTabPrivate(lazyTab), false);
  assert.equal(lazyBrowserAccessed, false, "lazy tab must not trigger _insertBrowser");

  const lazyPrivateTab = {
    linkedPanel: null,
    get linkedBrowser() {
      lazyBrowserAccessed = true;
      throw new Error("must not touch linkedBrowser on lazy tabs");
    },
    hasAttribute: () => false,
    userContextId: 7,
    getAttribute: () => "7",
  };
  assert.equal(isTabPrivate(lazyPrivateTab), true);
  assert.equal(lazyBrowserAccessed, false);
});

test("TreeTabsWorkspaces clears selected projected tabs, preserves projected markers on copy, and reacts to TabBrowserDiscarded", async () => {
  const src = await fs.promises.readFile(
    path.join(
      REPO_ROOT,
      "waterfox/browser/components/tabbrowser/TreeTabsWorkspaces.sys.mjs"
    ),
    "utf8"
  );
  // TabBrowserDiscarded is registered in init, removed in destroy, and handled in handleEvent
  const discardedMatches = src.match(/"TabBrowserDiscarded"/g) || [];
  assert.ok(
    discardedMatches.length >= 3,
    "TabBrowserDiscarded must appear in init, destroy, and handleEvent"
  );
  assert.match(
    src,
    /case "TabBrowserDiscarded":\s*if \(!this\.restoring && !this\._syncingQuery && this\.hasQueryWorkspaces\(\)\) \{\s*this\.scheduleQuerySync\(\);\s*\}\s*break;/
  );
  // LinkedTabs.copy preserves QUERY_PROJECTED_KEY and remaps source workspace ID
  assert.match(
    src,
    /const projectedBy = lazy\.SessionStore\.getCustomTabValue\(\s*tab,\s*QUERY_PROJECTED_KEY\s*\);\s*if \(projectedBy\) \{\s*const sourceWsId = source\.membership\(tab\);\s*const targetProjectedBy =\s*projectedBy == sourceWsId \? id : projectedBy;/
  );
  // Clearing a query moves selection off a selected projected tab when a replacement exists,
  // and TabSelect reaps stale projected tabs once deselected
  assert.match(src, /if \(!q && clearProjectedWhenUnset\)/);
  assert.match(src, /this\.browser\.selectedTab = replacement;/);
  assert.match(src, /const previousTab = event\.detail\?\.previousTab \|\| this\._lastSelectedTab \|\| null;/);
});
