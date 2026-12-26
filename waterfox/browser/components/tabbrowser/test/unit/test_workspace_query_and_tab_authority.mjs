/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import test from "node:test";

let importSeq = 0;

async function importTabAuthority(stubs = {}) {
  const prevChromeUtils = globalThis.ChromeUtils;
  globalThis.ChromeUtils = {
    defineESModuleGetters(target, specifiers) {
      for (const key of Object.keys(specifiers)) {
        if (key in stubs) {
          target[key] = stubs[key];
        } else if (key === "PrivateTab") {
          target[key] = {
            container: { userContextId: 9 },
            isPrivate: tab => Number(tab?.userContextId || 0) === 9,
          };
        } else if (key === "PrivateBrowsingUtils") {
          target[key] = {
            isWindowPrivate: win => Boolean(win?.isPrivate),
            isBrowserPrivate: br => Boolean(br?._pbuPrivate),
          };
        } else if (key === "ContextualIdentityService") {
          target[key] = {
            getTabIsolation: id => (Number(id) === 11 ? { privateTab: true } : null),
            getUserContextLabel: id => (Number(id) === 9 ? "Private" : "Personal"),
          };
        } else {
          target[key] = {};
        }
      }
    },
  };
  try {
    const url = new URL(
      `../../WfTabAuthority.sys.mjs?seq=${++importSeq}`,
      import.meta.url
    );
    return await import(url.href);
  } finally {
    if (prevChromeUtils === undefined) {
      delete globalThis.ChromeUtils;
    } else {
      globalThis.ChromeUtils = prevChromeUtils;
    }
  }
}

async function withWorkspaces(env, fn) {
  const prev = {
    ChromeUtils: globalThis.ChromeUtils,
    Services: globalThis.Services,
    Cc: globalThis.Cc,
    Ci: globalThis.Ci,
    Cr: globalThis.Cr,
    Cu: globalThis.Cu,
  };
  globalThis.Services = env.Services;
  globalThis.Cc = {};
  globalThis.Ci = {};
  globalThis.Cr = { NS_ERROR_OFFLINE: 0x804b0010 };
  globalThis.Cu = { reportError() {} };
  globalThis.ChromeUtils = {
    defineESModuleGetters(target, specifiers) {
      for (const key of Object.keys(specifiers)) {
        target[key] = env.modules[key] || {};
      }
    },
  };
  try {
    const url = new URL(
      `../../TreeTabsWorkspaces.sys.mjs?seq=${++importSeq}`,
      import.meta.url
    );
    const mod = await import(url.href);
    return await fn(mod);
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) {
        delete globalThis[k];
      } else {
        globalThis[k] = v;
      }
    }
  }
}

function createWorkspaceTestHarness(
  authority,
  { simulateLinkedTabSwitching = false, asyncTimers = false } = {}
) {
  const customTabValues = new WeakMap();
  const customWinValues = new WeakMap();
  const timerQueue = [];
  let timerIdSeq = 1;
  let uuidCounter = 1;
  let abortedRemovalsWhileSwitching = 0;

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
  };

  let familySeq = 1;
  const LinkedTabs = {
    _switching: false,
    getOwner(tab) {
      return tab?._family?.owner || tab;
    },
    getEntries(tab) {
      return tab?._family
        ? [...tab._family.entries].filter(t => t.isConnected && !t.closing)
        : tab
          ? [tab]
          : [];
    },
    copy(sourceTab, { targetWindow }) {
      let fam = sourceTab._family;
      if (!fam) {
        fam = {
          id: `fam-${familySeq++}`,
          owner: sourceTab,
          entries: new Set([sourceTab]),
        };
        sourceTab._family = fam;
      }
      const owner = fam.owner || sourceTab;
      const copy = makeTab({
        win: targetWindow,
        url: owner.linkedBrowser.currentURI.spec,
        title: owner.label,
      });
      copy._family = fam;
      fam.entries.add(copy);
      targetWindow.gBrowser.tabs.push(copy);
      return copy;
    },
    activate(tab, { onSwitched } = {}) {
      const fam = tab?._family;
      if (!fam || fam.owner === tab) {
        return true;
      }
      if (this._switching || !tab?.isConnected || tab.closing) {
        return false;
      }
      const prevOwner = fam.owner;
      if (!prevOwner?.isConnected || prevOwner.closing) {
        return false;
      }
      this._switching = true;
      try {
        const prevBrowser = prevOwner.linkedBrowser;
        prevOwner.linkedBrowser = tab.linkedBrowser;
        tab.linkedBrowser = prevBrowser;
        fam.owner = tab;
        if (typeof onSwitched === "function") {
          onSwitched(tab, prevOwner);
        }
        return true;
      } finally {
        this._switching = false;
      }
    },
    onTabRemoving(tab) {
      if (!simulateLinkedTabSwitching) {
        return true;
      }
      const fam = tab?._family;
      if (!fam) {
        return true;
      }
      const remaining = [...fam.entries].filter(
        entry => entry !== tab && entry.isConnected && !entry.closing
      );
      if (fam.owner !== tab || !remaining.length) {
        return true;
      }
      const durable = remaining.filter(
        entry => !entry.hasAttribute?.("data-workspace-query-projected")
      );
      const nextOwner = durable[0] || remaining[0];
      const transferred = this.activate(nextOwner);
      if (!transferred && this._switching) {
        abortedRemovalsWhileSwitching++;
      }
      return transferred;
    },
  };

  const TreeTabsService = {
    enabled: false,
    getRootTabs: () => [],
    getChildren: () => [],
    getParent: () => null,
    isSticky: () => false,
    isCollapsed: () => false,
    withExplicitClose: (_tabs, fn) => fn(),
  };

  function makeElement(tag) {
    const attrs = new Map();
    const children = [];
    const listeners = new Map();
    return {
      localName: tag,
      tagName: tag,
      hidden: false,
      disabled: false,
      className: "",
      dataset: {},
      isConnected: true,
      children,
      append(...nodes) {
        children.push(...nodes);
      },
      prepend(...nodes) {
        children.unshift(...nodes);
      },
      replaceChildren(...nodes) {
        children.splice(0, children.length, ...nodes);
      },
      querySelectorAll: () => [],
      setAttribute(k, v) {
        attrs.set(k, String(v));
      },
      getAttribute(k) {
        return attrs.get(k) ?? null;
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
      addEventListener(type, fn) {
        if (!listeners.has(type)) {
          listeners.set(type, new Set());
        }
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
    };
  }

  const captureListeners = new Map();
  const bubbleListeners = new Map();
  const windowListeners = new Map();
  const verticalBox = makeElement("vbox");

  const dispatchWindowEvent = type => {
    const event = { type, target: win };
    for (const listener of [...(windowListeners.get(type) || [])]) {
      if (typeof listener === "function") {
        listener(event);
      } else {
        listener.handleEvent(event);
      }
    }
  };

  const dispatchTabEvent = (type, target, detail = null) => {
    const event = { type, target, detail };
    for (const listener of [...(captureListeners.get(type) || [])]) {
      if (typeof listener === "function") {
        listener(event);
      } else {
        listener.handleEvent(event);
      }
    }
    for (const listener of [...(bubbleListeners.get(type) || [])]) {
      if (typeof listener === "function") {
        listener(event);
      } else {
        listener.handleEvent(event);
      }
    }
  };

  let currentSelectedTab = null;
  const win = {
    closed: false,
    gFissionBrowser: true,
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    setTimeout(fn) {
      if (asyncTimers) {
        const id = timerIdSeq++;
        timerQueue.push({ id, fn, cancelled: false });
        return id;
      }
      fn();
      return timerIdSeq++;
    },
    clearTimeout(id) {
      if (asyncTimers) {
        for (const item of timerQueue) {
          if (item.id === id) {
            item.cancelled = true;
          }
        }
      }
    },
    requestAnimationFrame(fn) {
      fn();
    },
    addEventListener(type, listener) {
      if (!windowListeners.has(type)) {
        windowListeners.set(type, new Set());
      }
      windowListeners.get(type).add(listener);
    },
    removeEventListener(type, listener) {
      windowListeners.get(type)?.delete(listener);
    },
    isBlankPageURL: spec => !spec || spec === "about:blank" || spec === "about:newtab",
    document: {
      title: "Workspace Window",
      documentElement: makeElement("window"),
      getElementById: id => (id === "vertical-tabs" ? verticalBox : null),
      createXULElement: tag => makeElement(tag),
      createElement: tag => makeElement(tag),
      l10n: {
        setAttributes() {},
        formatValue: async key => key,
      },
    },
    gBrowser: {
      tabs: [],
      tabGroups: [],
      LinkedTabs,
      TreeTabsStore: {
        isRestorePending: () => false,
        getTabGuid: tab => tab?._guid || "",
      },
      tabContainer: {
        verticalMode: true,
        _invalidateCachedVisibleTabs() {},
        addEventListener(type, listener, capture = false) {
          const table = capture ? captureListeners : bubbleListeners;
          if (!table.has(type)) {
            table.set(type, new Set());
          }
          table.get(type).add(listener);
        },
        removeEventListener(type, listener, capture = false) {
          const table = capture ? captureListeners : bubbleListeners;
          table.get(type)?.delete(listener);
        },
      },
      get selectedTab() {
        return currentSelectedTab;
      },
      set selectedTab(next) {
        if (!next || next.hidden || this.isTabSeparator(next)) {
          return;
        }
        const prev = currentSelectedTab;
        if (prev === next) {
          return;
        }
        const commitSelection = () => {
          if (prev) {
            prev.selected = false;
          }
          currentSelectedTab = next;
          next.selected = true;
          dispatchTabEvent("TabSelect", next, { previousTab: prev });
        };
        if (
          simulateLinkedTabSwitching &&
          next._family &&
          next._family.owner !== next &&
          !LinkedTabs._switching
        ) {
          let committed = false;
          LinkedTabs.activate(next, {
            onSwitched: () => {
              committed = true;
              commitSelection();
            },
          });
          if (!committed) {
            commitSelection();
          }
          return;
        }
        commitSelection();
      },
      isTabSeparator(tab) {
        return Boolean(tab?.hasAttribute?.("data-tab-separator"));
      },
      isSplitViewWrapper: () => false,
      updateTitlebar() {},
      showTab(tab) {
        tab.hidden = false;
        SessionStore.deleteCustomTabValue(tab, "hiddenBy");
      },
      hideTab(tab, source) {
        if (tab === currentSelectedTab) {
          return;
        }
        tab.hidden = true;
        if (source) {
          SessionStore.setCustomTabValue(tab, "hiddenBy", source);
        }
      },
      addTab(url = "about:newtab") {
        const tab = makeTab({ win, url, title: url });
        this.tabs.push(tab);
        dispatchTabEvent("TabOpen", tab);
        return tab;
      },
      removeTab(tab) {
        if (!tab || tab.closing) {
          return false;
        }
        if (!LinkedTabs.onTabRemoving(tab)) {
          return false;
        }
        tab.closing = true;
        dispatchTabEvent("TabClose", tab);
        tab.isConnected = false;
        tab._family?.entries?.delete(tab);
        const idx = this.tabs.indexOf(tab);
        if (idx >= 0) {
          this.tabs.splice(idx, 1);
        }
        return true;
      },
      removeTabs(tabs) {
        for (const tab of [...tabs]) {
          this.removeTab(tab);
        }
      },
    },
  };

  let guidSeq = 1;
  function makeTab({
    win: ownerWin = win,
    url = "https://example.org/",
    title = "Example",
    separator = false,
    hidden = false,
  } = {}) {
    const el = makeElement("tab");
    el._guid = `guid-${guidSeq++}`;
    el.label = title;
    el.pinned = false;
    el.closing = false;
    el.hidden = hidden;
    el.selected = false;
    el.documentGlobal = ownerWin;
    el.ownerGlobal = ownerWin;
    el.ownerDocument = ownerWin.document;
    el.linkedPanel = `panel-${el._guid}`;
    if (separator) {
      el.setAttribute("data-tab-separator", "true");
    }
    const browserObj = {
      _spec: url,
      currentURI: {
        get spec() {
          return browserObj._spec;
        },
      },
      browsingContext: { forceOffline: false },
      audioMuted: false,
      mute() {
        this.audioMuted = true;
      },
      stop() {},
    };
    el.setUrl = nextUrl => {
      const targetTab = LinkedTabs.getOwner(el) || el;
      if (targetTab?.linkedBrowser) {
        targetTab.linkedBrowser._spec = nextUrl;
      }
      browserObj._spec = nextUrl;
    };
    el.linkedBrowser = browserObj;
    return el;
  }

  const Services = {
    obs: { addObserver() {}, removeObserver() {}, notifyObservers() {} },
    prefs: { getBoolPref: () => true, addObserver() {}, removeObserver() {} },
    uuid: {
      generateUUID: () => ({
        toString: () => `{00000000-0000-0000-0000-${String(uuidCounter++).padStart(12, "0")}}`,
      }),
    },
    tm: { dispatchToMainThread: fn => fn() },
    scriptSecurityManager: { getSystemPrincipal: () => ({}) },
  };

  const flushTimers = () => {
    const batch = timerQueue.splice(0, timerQueue.length);
    for (const item of batch) {
      if (!item.cancelled) {
        item.fn();
      }
    }
  };

  return {
    win,
    SessionStore,
    LinkedTabs,
    makeTab,
    dispatchTabEvent,
    dispatchWindowEvent,
    flushTimers,
    getAbortedRemovalsWhileSwitching: () => abortedRemovalsWhileSwitching,
    env: {
      Services,
      modules: {
        SessionStore,
        LinkedTabs,
        TreeTabsService,
        TreeTabsUI: { withFinalTreeRender: (_w, fn) => fn() },
        PrivateBrowsingUtils: { isWindowPrivate: () => false },
        WfTabAuthority: authority,
      },
    },
  };
}

test("WfTabAuthority guards __SS_lazyData, pending, and unlinked lazy tabs in isTabPrivate, isBrowserPrivate, and assertNotPrivate", async () => {
  const authority = await importTabAuthority();
  const {
    isLazyTab,
    isTabPrivate,
    isBrowserPrivate,
    assertNotPrivate,
  } = authority;

  let browserGetterCount = 0;
  const makeGuardedLazyTab = extra => ({
    localName: "tab",
    tagName: "tab",
    linkedPanel: "panel-preallocated",
    get linkedBrowser() {
      browserGetterCount++;
      throw new Error("linkedBrowser getter must not be invoked on lazy/pending tabs");
    },
    hasAttribute: () => false,
    getAttribute: () => null,
    ...extra,
  });

  // 1. Tab with __SS_lazyData (even when linkedPanel is truthy) is recognized as lazy
  const ssLazyNormalTab = makeGuardedLazyTab({
    __SS_lazyData: { url: "https://docs.example.org/spec", title: "Spec" },
  });
  assert.equal(isLazyTab(ssLazyNormalTab), true);
  assert.equal(isTabPrivate(ssLazyNormalTab), false);
  assert.doesNotThrow(() => assertNotPrivate(ssLazyNormalTab, "syncTab"));
  assert.equal(browserGetterCount, 0);

  // 2. Tab with pending attribute is recognized as lazy and detects private container without touching linkedBrowser
  const pendingNormalTab = makeGuardedLazyTab({
    hasAttribute: name => name === "pending",
  });
  assert.equal(isLazyTab(pendingNormalTab), true);
  assert.equal(isTabPrivate(pendingNormalTab), false);
  assert.doesNotThrow(() => assertNotPrivate(pendingNormalTab, "inspectPending"));
  assert.equal(browserGetterCount, 0);

  const pendingPrivateContainerTab = makeGuardedLazyTab({
    userContextId: 9,
    hasAttribute: name => name === "pending",
  });
  assert.equal(isLazyTab(pendingPrivateContainerTab), true);
  assert.equal(isTabPrivate(pendingPrivateContainerTab), true);
  assert.throws(
    () => assertNotPrivate(pendingPrivateContainerTab, "recordPending"),
    /Refusing recordPending on a private tab or window/
  );
  assert.equal(browserGetterCount, 0);

  // 3. Lazy tab carrying private userContextId in __SS_lazyData or waterfox-private attribute
  const ssLazyPrivateTab = makeGuardedLazyTab({
    linkedPanel: null,
    __SS_lazyData: { url: "https://example.org/secret", userContextId: 11 },
  });
  assert.equal(isTabPrivate(ssLazyPrivateTab), true);
  assert.throws(
    () => assertNotPrivate(ssLazyPrivateTab, "exportTab"),
    /Refusing exportTab on a private tab or window/
  );
  assert.equal(browserGetterCount, 0);

  // 4. Raw lazy browser stub passed to isBrowserPrivate / assertNotPrivate does not wake lazy getters
  let lazyStubBindingTouches = 0;
  const lazyOwnerWin = {
    isPrivate: false,
    gBrowser: {
      getTabForBrowser: () => pendingNormalTab,
    },
  };
  const lazyBrowserStub = {
    ownerGlobal: lazyOwnerWin,
    get browsingContext() {
      lazyStubBindingTouches++;
      throw new Error("must not touch browsingContext on lazy browser stub");
    },
    get contentPrincipal() {
      lazyStubBindingTouches++;
      throw new Error("must not touch contentPrincipal on lazy browser stub");
    },
    getAttribute: () => null,
  };
  assert.equal(isBrowserPrivate(lazyBrowserStub), false);
  assert.doesNotThrow(() => assertNotPrivate(lazyBrowserStub, "checkStub"));
  assert.equal(lazyStubBindingTouches, 0);

  // 5. assertNotPrivate handles null, undefined, normal/private windows, and raw normal/private browsers
  assert.doesNotThrow(() => assertNotPrivate(null, "noop"));
  assert.doesNotThrow(() => assertNotPrivate(undefined, "noop"));
  assert.doesNotThrow(() =>
    assertNotPrivate({ isPrivate: false, gBrowser: {} }, "checkNormalWin")
  );
  assert.throws(
    () => assertNotPrivate({ isPrivate: true, gBrowser: {} }, "checkPrivateWin"),
    /Refusing checkPrivateWin on a private tab or window/
  );
  assert.doesNotThrow(() =>
    assertNotPrivate(
      {
        browsingContext: { usePrivateBrowsing: false },
        contentPrincipal: { originAttributes: { privateBrowsingId: 0, userContextId: 0 } },
        getAttribute: () => null,
      },
      "checkNormalBrowser"
    )
  );
  assert.throws(
    () =>
      assertNotPrivate(
        {
          browsingContext: { usePrivateBrowsing: true },
          getAttribute: () => null,
        },
        "checkPrivateBrowser"
      ),
    /Refusing checkPrivateBrowser on a private tab or window/
  );
});

test("TreeTabsWorkspaces reaps deselected projected tabs on narrowed or cleared queries without falsely dismissing canonical peers", async () => {
  const authority = await importTabAuthority();
  const harness = createWorkspaceTestHarness(authority);
  const { win, makeTab } = harness;
  await withWorkspaces(harness.env, async ({ TreeTabsWorkspaces }) => {
    const tabAlpha = makeTab({
      url: "https://alpha.example.org/guide",
      title: "Alpha Guide",
    });
    const tabDocs = makeTab({
      url: "https://docs.example.org/api",
      title: "Docs API",
    });
    win.gBrowser.tabs.push(tabAlpha, tabDocs);
    win.gBrowser.selectedTab = tabAlpha;

    TreeTabsWorkspaces.onWindowOpened(win);
    const ctrl = TreeTabsWorkspaces.getController(win);
    assert.ok(ctrl);
    const mainWsId = ctrl.state.active;

    const queryWsId = await ctrl.create({
      switchToTarget: false,
      withInitialTab: false,
      name: "Docs Query",
    });
    assert.ok(queryWsId);

    const initialStats = TreeTabsWorkspaces.setWorkspaceQuery(win, queryWsId, {
      domain: "example.org",
    });
    assert.equal(initialStats.added, 2);
    assert.equal(ctrl.members(queryWsId).length, 2);

    TreeTabsWorkspaces.switchToWorkspace(win, queryWsId);
    const projectedMembers = ctrl.members(queryWsId);
    const projAlpha = projectedMembers.find(t =>
      t.linkedBrowser.currentURI.spec.includes("alpha.example.org")
    );
    const projDocs = projectedMembers.find(t =>
      t.linkedBrowser.currentURI.spec.includes("docs.example.org")
    );
    assert.ok(projAlpha && projDocs);
    win.gBrowser.selectedTab = projAlpha;

    TreeTabsWorkspaces.setWorkspaceQuery(win, queryWsId, {
      domain: "docs.example.org",
    });
    assert.equal(
      ctrl.members(queryWsId).includes(projAlpha),
      true,
      "selected projected tab stays alive while still focused"
    );

    win.gBrowser.selectedTab = projDocs;
    assert.equal(
      ctrl.members(queryWsId).includes(projAlpha),
      false,
      "deselected projected tab that no longer matches narrowed query must be reaped"
    );
    assert.equal(projAlpha.isConnected, false);
    assert.equal(
      ctrl.isTabDismissedFromQueryWorkspace(queryWsId, tabAlpha),
      false,
      "TabSelect reaping must NOT mark canonical tabAlpha as user-dismissed"
    );

    tabAlpha.setUrl("https://docs.example.org/migrated");
    const resync = TreeTabsWorkspaces.syncQueryWorkspaces(win, queryWsId);
    assert.equal(
      resync.added,
      1,
      "canonical tabAlpha must re-project once it matches the narrowed query"
    );
    assert.equal(ctrl.members(queryWsId).length, 2);

    win.gBrowser.selectedTab = mainWsId ? tabDocs : projDocs;
    assert.equal(
      ctrl.isTabDismissedFromQueryWorkspace(queryWsId, tabDocs),
      false
    );
    ctrl.destroy();
  });
});

test("TreeTabsWorkspaces skips tab separators and hidden tabs across query-clear replacement and workspace fallback selection", async () => {
  const authority = await importTabAuthority();
  const harness = createWorkspaceTestHarness(authority);
  const { win, SessionStore, makeTab } = harness;
  await withWorkspaces(harness.env, async ({ TreeTabsWorkspaces }) => {
    const mainTab = makeTab({
      url: "https://main.example.org/",
      title: "Main Tab",
    });
    win.gBrowser.tabs.push(mainTab);
    win.gBrowser.selectedTab = mainTab;

    TreeTabsWorkspaces.onWindowOpened(win);
    const ctrl = TreeTabsWorkspaces.getController(win);

    const queryWsId = await ctrl.create({
      switchToTarget: false,
      withInitialTab: false,
      name: "Filtered",
    });

    const sepInWs = makeTab({
      url: "about:blank",
      title: "",
      separator: true,
    });
    const legacyAttrSepInWs = makeTab({
      url: "about:blank",
      title: "",
    });
    legacyAttrSepInWs.setAttribute("waterfox-tab-separator", "true");
    const hiddenInWs = makeTab({
      url: "https://hidden.example.org/",
      title: "Collapsed Child",
      hidden: true,
    });
    const realNativeInWs = makeTab({
      url: "https://native.example.org/",
      title: "Native Workspace Tab",
    });
    for (const t of [sepInWs, legacyAttrSepInWs, hiddenInWs, realNativeInWs]) {
      SessionStore.setCustomTabValue(t, "waterfox:tree-workspace-id", queryWsId);
      win.gBrowser.tabs.push(t);
    }

    TreeTabsWorkspaces.switchToWorkspace(win, queryWsId);
    assert.equal(
      win.gBrowser.selectedTab,
      realNativeInWs,
      "workspace switch must skip separator and hidden tabs when choosing fallback target"
    );

    const qStats = TreeTabsWorkspaces.setWorkspaceQuery(win, queryWsId, {
      loaded: true,
    });
    assert.equal(
      qStats.added,
      1,
      "only mainTab should project; separator tabs must be excluded from query projection"
    );
    const projectedTab = ctrl
      .members(queryWsId)
      .find(
        t =>
          t !== sepInWs &&
          t !== legacyAttrSepInWs &&
          t !== hiddenInWs &&
          t !== realNativeInWs
      );
    assert.ok(projectedTab);

    win.gBrowser.selectedTab = projectedTab;
    TreeTabsWorkspaces.setWorkspaceQuery(win, queryWsId, null, {
      clearProjected: true,
    });

    assert.equal(
      win.gBrowser.selectedTab,
      realNativeInWs,
      "clearing query must skip separator and hidden candidates and select realNativeInWs"
    );
    assert.equal(
      projectedTab.isConnected,
      false,
      "projectedTab must be removed once selection moves to valid non-separator replacement"
    );
    assert.equal(
      ctrl.isTabDismissedFromQueryWorkspace(queryWsId, mainTab),
      false,
      "clearing query must not mark canonical mainTab as dismissed"
    );
    ctrl.destroy();
  });
});

test("Pure query workspace clear un-hides workspace-hidden cross-workspace replacement and reaps selected projected tab (L-01a)", async () => {
  const authority = await importTabAuthority();
  const harness = createWorkspaceTestHarness(authority);
  const { win, makeTab } = harness;
  await withWorkspaces(harness.env, async ({ TreeTabsWorkspaces }) => {
    // Seed mainWs with a separator, a collapsed/foreign-hidden tab, and one real tab
    const sepInMain = makeTab({ url: "about:blank", title: "", separator: true });
    const collapsedInMain = makeTab({
      url: "https://collapsed.example.org/",
      title: "Collapsed",
      hidden: true,
    });
    const mainTab = makeTab({
      url: "https://docs.example.org/handbook",
      title: "Handbook",
    });
    win.gBrowser.tabs.push(sepInMain, collapsedInMain, mainTab);
    win.gBrowser.selectedTab = mainTab;

    TreeTabsWorkspaces.onWindowOpened(win);
    const ctrl = TreeTabsWorkspaces.getController(win);
    const mainWsId = ctrl.state.active;

    // Create a PURE query workspace (0 native tabs!)
    const pureQueryWsId = await ctrl.create({
      switchToTarget: false,
      withInitialTab: false,
      name: "Pure Query",
    });
    const stats = TreeTabsWorkspaces.setWorkspaceQuery(win, pureQueryWsId, {
      domain: "docs.example.org",
    });
    assert.equal(stats.added, 1);
    const [projTab] = ctrl.members(pureQueryWsId);
    assert.ok(projTab);

    // Switch to pureQueryWsId: apply() hides mainTab via workspace hiding (ownsHidden(mainTab) === true)
    TreeTabsWorkspaces.switchToWorkspace(win, pureQueryWsId);
    assert.equal(ctrl.state.active, pureQueryWsId);
    assert.equal(win.gBrowser.selectedTab, projTab);
    assert.equal(mainTab.hidden, true, "inactive workspace tab is hidden by workspace controller");
    assert.equal(ctrl.ownsHidden(mainTab), true);
    assert.equal(ctrl.ownsHidden(collapsedInMain), false);

    // Clear query on active pureQueryWsId: must skip sepInMain & foreign-hidden collapsedInMain,
    // showTab(mainTab) first, select mainTab, reap projTab immediately, and transition active workspace!
    TreeTabsWorkspaces.setWorkspaceQuery(win, pureQueryWsId, null, {
      clearProjected: true,
    });

    assert.equal(projTab.isConnected, false, "selected projected tab in pure query workspace must be reaped immediately");
    assert.equal(mainTab.hidden, false, "workspace-hidden replacement tab must be unhidden before selection");
    assert.equal(win.gBrowser.selectedTab, mainTab, "selection must move to mainTab");
    assert.equal(ctrl.state.active, mainWsId, "active workspace must follow selected cross-workspace replacement");
    assert.equal(collapsedInMain.hidden, true, "foreign-hidden collapsed tab must remain hidden");
    assert.equal(ctrl.isTabDismissedFromQueryWorkspace(pureQueryWsId, mainTab), false);
    ctrl.destroy();
  });
});

test("moveTabsToWorkspace, switchTo, SSWindowRestored, and apply never strand workspaces on separators or foreign-hidden tabs (L-01b & L-01c)", async () => {
  const authority = await importTabAuthority();
  const harness = createWorkspaceTestHarness(authority);
  const { win, SessionStore, makeTab, dispatchWindowEvent } = harness;
  await withWorkspaces(harness.env, async ({ TreeTabsWorkspaces }) => {
    const sepMain = makeTab({ url: "about:blank", title: "", separator: true });
    const hiddenMain = makeTab({
      url: "https://foreign-hidden.example.org/",
      title: "Foreign Hidden",
      hidden: true,
    });
    const realMain = makeTab({
      url: "https://active.example.org/",
      title: "Active Real",
    });
    win.gBrowser.tabs.push(sepMain, hiddenMain, realMain);
    win.gBrowser.selectedTab = realMain;

    TreeTabsWorkspaces.onWindowOpened(win);
    const ctrl = TreeTabsWorkspaces.getController(win);
    const mainWsId = ctrl.state.active;

    const ws2Id = await ctrl.create({
      switchToTarget: false,
      withInitialTab: false,
      name: "Second",
    });
    const ws3Id = await ctrl.create({
      switchToTarget: false,
      withInitialTab: false,
      name: "Separator Only",
    });

    // L-01b (1): Moving the last selectable tab out of mainWs (which still holds sepMain + hiddenMain)
    // with switchToTarget: false must NOT strand active workspace on mainWs with 0 selectable tabs!
    const moved = TreeTabsWorkspaces.moveTabsToWorkspace(win, [realMain], ws2Id, {
      switchToTarget: false,
    });
    assert.equal(moved, true);
    assert.equal(
      ctrl.state.active,
      ws2Id,
      "moving last selectable tab out of separator-bearing active workspace must switch active workspace"
    );
    assert.equal(win.gBrowser.selectedTab, realMain);

    // L-01b (2): Moving [sepTab, secondReal] with seedTabs[0] as a separator selects secondReal, not sepTab
    const moveSep = makeTab({ url: "about:blank", title: "", separator: true });
    const secondReal = makeTab({ url: "https://second.example.org/", title: "Second Real" });
    SessionStore.setCustomTabValue(moveSep, "waterfox:tree-workspace-id", ws2Id);
    SessionStore.setCustomTabValue(secondReal, "waterfox:tree-workspace-id", ws2Id);
    win.gBrowser.tabs.push(moveSep, secondReal);
    TreeTabsWorkspaces.moveTabsToWorkspace(win, [moveSep, secondReal], mainWsId, {
      switchToTarget: true,
    });
    assert.equal(ctrl.state.active, mainWsId);
    assert.equal(win.gBrowser.selectedTab, secondReal);

    // L-01c (1): switchTo(ws3Id, sepInWs3) where ws3Id only has a separator and preferredTab is that separator
    // must null out unselectable preferredTab, open about:newtab, and select it!
    const sepInWs3 = makeTab({ url: "about:blank", title: "", separator: true });
    SessionStore.setCustomTabValue(sepInWs3, "waterfox:tree-workspace-id", ws3Id);
    win.gBrowser.tabs.push(sepInWs3);
    ctrl.switchTo(ws3Id, sepInWs3);
    assert.equal(ctrl.state.active, ws3Id);
    assert.notEqual(win.gBrowser.selectedTab, sepInWs3);
    assert.equal(win.gBrowser.isTabSeparator(win.gBrowser.selectedTab), false);
    assert.equal(ctrl.membership(win.gBrowser.selectedTab), ws3Id);

    // L-01c (2): Stale separator in lastSelected is evicted during apply()
    ctrl.lastSelected.set(mainWsId, sepMain);
    ctrl.switchTo(mainWsId);
    assert.equal(win.gBrowser.selectedTab, secondReal);
    assert.equal(ctrl.lastSelected.get(mainWsId), secondReal);

    // L-01c (3): SSWindowRestored when saved active workspace only contains separators falls back to selectable tab's workspace
    const ws4Id = await ctrl.create({
      switchToTarget: false,
      withInitialTab: false,
      name: "Restored Sep Only",
    });
    const sepInWs4 = makeTab({ url: "about:blank", title: "", separator: true });
    SessionStore.setCustomTabValue(sepInWs4, "waterfox:tree-workspace-id", ws4Id);
    win.gBrowser.tabs.push(sepInWs4);
    ctrl.state.active = ws4Id;
    ctrl.save();
    dispatchWindowEvent("SSWindowRestored");
    assert.equal(
      ctrl.state.active,
      mainWsId,
      "SSWindowRestored must not keep active workspace on a separator-only workspace"
    );
    ctrl.destroy();
  });
});

test("TreeTabsWorkspaces defers TabSelect projected-tab reaping while LinkedTabs._switching is active and transfers live owner back cleanly (L-01 real-Gecko reopen)", async () => {
  const authority = await importTabAuthority();
  const harness = createWorkspaceTestHarness(authority, {
    simulateLinkedTabSwitching: true,
    asyncTimers: true,
  });
  const {
    win,
    LinkedTabs,
    makeTab,
    flushTimers,
    getAbortedRemovalsWhileSwitching,
  } = harness;

  await withWorkspaces(harness.env, async ({ TreeTabsWorkspaces }) => {
    const peerTab = makeTab({
      url: "http://127.0.0.1:8080/ok?ws_id=peer",
      title: "Peer Tab",
    });
    const srcTab = makeTab({
      url: "http://127.0.0.1:8080/ok?ws_id=src",
      title: "Source Tab",
    });
    win.gBrowser.tabs.push(peerTab, srcTab);
    win.gBrowser.selectedTab = srcTab;

    TreeTabsWorkspaces.onWindowOpened(win);
    const ctrl = TreeTabsWorkspaces.getController(win);
    flushTimers();

    const qWsId = await ctrl.create({
      switchToTarget: false,
      withInitialTab: false,
      name: "Query Re-entrancy",
    });

    // 1. Project both peerTab and srcTab into qWsId, then select projPeer so projPeer becomes LinkedTabs family owner!
    const stats = TreeTabsWorkspaces.setWorkspaceQuery(win, qWsId, {
      domain: "127.0.0.1",
      url: "*ws_id=*",
    });
    assert.equal(stats.added, 2);

    const qMembers = ctrl
      .members(qWsId)
      .filter(t => t.hasAttribute("data-workspace-query-projected"));
    const projPeer = qMembers.find(t => LinkedTabs.getOwner(t) === peerTab);
    const projSrc = qMembers.find(t => LinkedTabs.getOwner(t) === srcTab);
    assert.ok(projPeer && projSrc);

    ctrl.switchTo(qWsId, projPeer);
    assert.equal(win.gBrowser.selectedTab, projPeer);
    assert.equal(
      LinkedTabs.getOwner(peerTab),
      projPeer,
      "selecting projPeer activates it as LinkedTabs group.owner"
    );
    assert.equal(
      LinkedTabs.getOwner(srcTab),
      srcTab,
      "srcTab still owns its LinkedTabs group until projSrc is selected"
    );

    // 2. Narrow query to *ws_id=src* while projPeer (group.owner) is selected, then select projSrc (firing TabSelect while LinkedTabs._switching === true)
    TreeTabsWorkspaces.setWorkspaceQuery(win, qWsId, {
      domain: "127.0.0.1",
      url: "*ws_id=src*",
    });
    assert.equal(ctrl.members(qWsId).includes(projPeer), true);

    win.gBrowser.selectedTab = projSrc;
    assert.equal(
      getAbortedRemovalsWhileSwitching(),
      0,
      "TabSelect must not call removeTab synchronously while LinkedTabs._switching is true"
    );

    await Promise.resolve();
    assert.equal(
      projPeer.isConnected,
      false,
      "projPeer must be reaped as soon as LinkedTabs._switching clears"
    );
    assert.equal(ctrl.members(qWsId).includes(projPeer), false);
    assert.equal(
      LinkedTabs.getOwner(peerTab),
      peerTab,
      "live LinkedTabs ownership must transfer cleanly back to canonical peerTab"
    );
    assert.equal(
      ctrl.isTabDismissedFromQueryWorkspace(qWsId, peerTab),
      false,
      "deferred TabSelect reaping must keep _syncingQuery guard so peerTab is never falsely dismissed"
    );

    // 3. Re-selection cancellation guard: if user re-selects the deselected projected tab before deferred reap runs, keep it alive
    TreeTabsWorkspaces.setWorkspaceQuery(win, qWsId, {
      domain: "127.0.0.1",
      url: "*ws_id=*",
    });
    const projPeer2 = ctrl
      .members(qWsId)
      .find(t => t !== projSrc && t.hasAttribute("data-workspace-query-projected"));
    assert.ok(projPeer2);
    win.gBrowser.selectedTab = projPeer2;
    assert.equal(LinkedTabs.getOwner(peerTab), projPeer2);

    // Reset srcTab as owner so selecting projSrc triggers LinkedTabs._switching again
    LinkedTabs.activate(srcTab);
    assert.equal(LinkedTabs.getOwner(srcTab), srcTab);

    TreeTabsWorkspaces.setWorkspaceQuery(win, qWsId, {
      domain: "127.0.0.1",
      url: "*ws_id=src*",
    });
    win.gBrowser.selectedTab = projSrc;
    win.gBrowser.selectedTab = projPeer2;
    await Promise.resolve();
    flushTimers();
    assert.equal(
      projPeer2.isConnected,
      true,
      "re-selected projected tab must not be reaped by stale deferred callback"
    );

    // 4. Macrotask setTimeout fallback when LinkedTabs._switching remains true across the microtask checkpoint
    LinkedTabs.activate(srcTab);
    win.gBrowser.selectedTab = projSrc;
    LinkedTabs._switching = true;
    await Promise.resolve();
    assert.equal(
      projPeer2.isConnected,
      true,
      "reaping waits while LinkedTabs._switching is still true"
    );
    LinkedTabs._switching = false;
    flushTimers();
    assert.equal(
      projPeer2.isConnected,
      false,
      "0ms setTimeout fallback reaps projPeer2 once LinkedTabs._switching clears"
    );
    assert.equal(
      ctrl.isTabDismissedFromQueryWorkspace(qWsId, peerTab),
      false
    );

    ctrl.destroy();
  });
});

test("WorkspaceController exports directly as ESM and dispatches WorkspaceMembershipChanged on group/tab moves and mergeWorkspace", async () => {
  const { WorkspaceController, setWorkspaceTestLazy } = await import(
    `../../TreeTabsWorkspaces.sys.mjs?direct-esm=${++importSeq}`
  );
  setWorkspaceTestLazy({
    SessionStore: {
      getCustomTabValue: tab => tab._workspaceId || "",
      setCustomTabValue(tab, _key, value) {
        tab._workspaceId = value;
      },
      deleteCustomTabValue() {},
    },
    TreeTabsService: {
      getChildren: () => [],
      getParent: () => null,
      detachTab() {},
    },
    TreeTabsUI: {
      withFinalTreeRender: (_win, fn) => fn(),
    },
    WfTabAuthority: {
      isTabPrivate: () => false,
    },
  });

  const events = [];
  const win = {
    closed: false,
    Event,
    gBrowser: {
      tabs: [],
      tabGroups: [],
      isSplitViewWrapper: () => false,
      tabContainer: {
        dispatchEvent(ev) {
          events.push(ev.type);
        },
      },
    },
  };
  const makeTab = (label, wsId) => ({
    label,
    pinned: false,
    closing: false,
    hidden: wsId !== "home",
    documentGlobal: win,
    _workspaceId: wsId,
    hasAttribute: () => false,
    removeAttribute() {},
  });
  const tHome = makeTab("home", "home");
  const tFrom = makeTab("from", "from");
  win.gBrowser.tabs = [tHome, tFrom];
  win.gBrowser.selectedTab = tHome;

  const group = {
    documentGlobal: win,
    isConnected: true,
    workspaceId: "from",
    tabs: [tFrom],
  };
  group.subtreeGroups = [group];
  tFrom.group = group;
  win.gBrowser.tabGroups = [group];

  const controller = Object.assign(Object.create(WorkspaceController.prototype), {
    window: win,
    browser: win.gBrowser,
    enabled: true,
    lastSelected: new Map(),
    _dismissedQueryTargets: new Map(),
    state: {
      active: "home",
      workspaces: ["home", "from", "to"].map(id => ({ id, name: id })),
    },
    apply() {},
    save() {},
    switchTo(id) {
      this.state.active = id;
    },
  });

  assert.equal(controller.moveGroupToWorkspace(group, "to"), true);
  assert.equal(tFrom._workspaceId, "to");
  assert.equal(group.workspaceId, "to");
  assert.deepEqual(events, ["WorkspaceMembershipChanged"]);

  const emptyGroup = {
    documentGlobal: win,
    isConnected: true,
    workspaceId: "to",
    tabs: [],
  };
  emptyGroup.subtreeGroups = [emptyGroup];
  assert.equal(controller.moveGroupToWorkspace(emptyGroup, "from"), true);
  assert.deepEqual(events, [
    "WorkspaceMembershipChanged",
    "WorkspaceMembershipChanged",
  ]);

  assert.equal(controller.mergeWorkspace("to", "home"), true);
  assert.equal(tFrom._workspaceId, "home");
  assert.deepEqual(events, [
    "WorkspaceMembershipChanged",
    "WorkspaceMembershipChanged",
    "WorkspaceMembershipChanged",
  ]);
});
