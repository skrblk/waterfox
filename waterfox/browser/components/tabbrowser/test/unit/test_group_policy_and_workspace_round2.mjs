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
const TABBROWSER_DIR = path.resolve(__dirname, "../..");

async function loadTabGroupPolicy() {
  const srcPath = path.join(TABBROWSER_DIR, "TabGroupPolicy.sys.mjs");
  const raw = fs.readFileSync(srcPath, "utf8");
  const context = vm.createContext({ URL, RegExp, Set, Array, Object, String, Boolean, Error });
  const mod = new vm.SourceTextModule(raw, { context, identifier: srcPath });
  await mod.link(() => {
    throw new Error("Unexpected import in TabGroupPolicy.sys.mjs");
  });
  await mod.evaluate();
  return mod.namespace.TabGroupPolicy;
}

async function createWorkspacesFixture() {
  const tabValues = new WeakMap();
  const winValues = new WeakMap();
  const observers = new Map();
  const removeTabCalls = [];
  const removeTabsCalls = [];

  const SessionStore = {
    getCustomTabValue: (t, k) => tabValues.get(t)?.get(k) || "",
    setCustomTabValue: (t, k, v) => {
      if (!tabValues.has(t)) tabValues.set(t, new Map());
      tabValues.get(t).set(k, String(v));
    },
    deleteCustomTabValue: (t, k) => {
      tabValues.get(t)?.delete(k);
    },
    getCustomWindowValue: (w, k) => winValues.get(w)?.get(k) || "",
    setCustomWindowValue: (w, k, v) => {
      if (!winValues.has(w)) winValues.set(w, new Map());
      winValues.get(w).set(k, String(v));
    },
  };

  let nextFam = 1;
  const LinkedTabs = {
    getOwner(tab) {
      return tab?._family?.owner || tab;
    },
    getEntries(tab) {
      if (!tab?._family) return tab && !tab.closing && tab.isConnected ? [tab] : [];
      return [...tab._family.entries].filter(t => t?.isConnected && !t.closing);
    },
    swapOwner(tab) {
      if (!tab?._family) return;
      const oldOwner = tab._family.owner;
      if (oldOwner === tab) return;
      const sharedBrowser = oldOwner.linkedBrowser;
      const sharedPanel = oldOwner.linkedPanel;
      const sharedMuted = oldOwner.hasAttribute("muted");
      const sharedMuteReason = oldOwner.muteReason;
      tab._family.owner = tab;
      tab.linkedBrowser = sharedBrowser;
      tab.linkedPanel = sharedPanel;
      if (sharedMuted) tab.setAttribute("muted", "true");
      else tab.removeAttribute("muted");
      tab.muteReason = sharedMuteReason;
    },
    copy(sourceTab, { targetWindow }) {
      let fam = sourceTab._family;
      if (!fam) {
        fam = { id: `fam-${nextFam++}`, owner: sourceTab, entries: new Set([sourceTab]) };
        sourceTab._family = fam;
      }
      const alias = makeTab({
        url: sourceTab.linkedBrowser?.currentURI?.spec || "about:blank",
        title: sourceTab.label,
        win: targetWindow,
        group: null, // LinkedTabs.copy always creates an ungrouped mirror
      });
      alias._family = fam;
      fam.entries.add(alias);
      targetWindow.gBrowser.tabs.push(alias);
      return alias;
    },
  };

  function makeTab({ url = "https://example.org/", title = "Example", group = null, win = null }) {
    const attrs = new Map();
    const bc = { forceOffline: false };
    const browser = {
      currentURI: { spec: url },
      browsingContext: bc,
      audioMuted: false,
      mute() {
        this.audioMuted = true;
      },
      stop() {},
    };
    const tab = {
      label: title,
      pinned: false,
      closing: false,
      hidden: false,
      isConnected: true,
      group,
      documentGlobal: win,
      linkedPanel: "panel-live",
      linkedBrowser: browser,
      muteReason: null,
      hasAttribute: k => attrs.has(k),
      getAttribute: k => attrs.get(k) ?? null,
      setAttribute: (k, v) => attrs.set(k, String(v)),
      removeAttribute: k => attrs.delete(k),
      toggleAttribute: (k, force) => {
        const next = force === undefined ? !attrs.has(k) : Boolean(force);
        if (next) attrs.set(k, "");
        else attrs.delete(k);
        return next;
      },
      toggleMuteAudio(reason) {
        if (attrs.has("muted")) {
          attrs.delete("muted");
          browser.audioMuted = false;
          this.muteReason = null;
        } else {
          attrs.set("muted", "true");
          browser.audioMuted = true;
          this.muteReason = reason ?? null;
        }
      },
    };
    return tab;
  }

  function makeElement(tag = "hbox") {
    const attrs = new Map();
    const children = [];
    const el = {
      tagName: tag,
      hidden: false,
      textContent: "",
      dataset: {},
      classList: {
        add() {},
        remove() {},
        toggle() {},
        contains: () => false,
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: k => attrs.get(k) ?? null,
      removeAttribute: k => attrs.delete(k),
      hasAttribute: k => attrs.has(k),
      toggleAttribute: (k, f) => {
        if (f) attrs.set(k, "");
        else attrs.delete(k);
      },
      addEventListener() {},
      removeEventListener() {},
      append(...nodes) {
        children.push(...nodes);
      },
      prepend(...nodes) {
        children.unshift(...nodes);
      },
      replaceChildren(...nodes) {
        children.length = 0;
        children.push(...nodes);
      },
      querySelector: () => null,
      querySelectorAll: () => [],
      remove() {},
      get children() {
        return children;
      },
    };
    return el;
  }

  const TreeTabsService = {
    enabled: true,
    getParent: () => null,
    getChildren: () => [],
    getDescendants: () => [],
    getLevel: () => 0,
    detachTab: () => {},
  };

  let uuidSeq = 1;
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
      obs: {
        addObserver(obs, topic) {
          if (!observers.has(topic)) observers.set(topic, new Set());
          observers.get(topic).add(obs);
        },
        removeObserver(obs, topic) {
          observers.get(topic)?.delete(obs);
        },
        notifyObservers() {},
      },
      prefs: { getBoolPref: () => true, addObserver() {}, removeObserver() {} },
      uuid: {
        generateUUID: () => ({
          toString: () => `{00000000-0000-0000-0000-${String(uuidSeq++).padStart(12, "0")}}`,
        }),
      },
      prompt: { confirm: () => true },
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
          else if (key === "TreeTabsService") target[key] = TreeTabsService;
          else if (key === "TreeTabsUI") target[key] = { withFinalTreeRender: (_w, fn) => fn() };
          else if (key === "PrivateBrowsingUtils") target[key] = { isWindowPrivate: () => false };
          else if (key === "WfTabAuthority") {
            target[key] = { isWindowPrivate: () => false, isTabPrivate: () => false, isBrowserPrivate: () => false };
          }
          else target[key] = {};
        }
      },
    },
  });

  const srcPath = path.join(TABBROWSER_DIR, "TreeTabsWorkspaces.sys.mjs");
  const raw = fs.readFileSync(srcPath, "utf8");
  const mod = new vm.SourceTextModule(raw, { context, identifier: srcPath });
  await mod.link(() => {
    throw new Error("Unexpected static import in TreeTabsWorkspaces.sys.mjs");
  });
  await mod.evaluate();

  const tabBubbleListeners = new Map();
  const tabCaptureListeners = new Map();
  const verticalTabs = makeElement("vbox");
  const invokeListener = (fn, ev) => {
    if (typeof fn === "function") fn(ev);
    else fn.handleEvent(ev);
  };
  const dispatchTabEvent = (type, target) => {
    const ev = { type, target };
    for (const fn of [...(tabCaptureListeners.get(type) || [])]) {
      invokeListener(fn, ev);
    }
    for (const fn of [...(tabBubbleListeners.get(type) || [])]) {
      invokeListener(fn, ev);
    }
  };
  const win = {
    closed: false,
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    setTimeout: fn => {
      fn();
      return 1;
    },
    clearTimeout() {},
    addEventListener() {},
    removeEventListener() {},
    document: {
      l10n: {
        setAttributes() {},
        formatValue: async key => key,
      },
      getElementById: id => (id === "vertical-tabs" ? verticalTabs : null),
      createXULElement: tag => makeElement(tag),
      createElement: tag => makeElement(tag),
      documentElement: makeElement("window"),
    },
    gBrowser: {
      tabs: [],
      tabGroups: [],
      selectedTab: null,
      LinkedTabs,
      tabContainer: {
        addEventListener(type, listener, capture = false) {
          const map = capture ? tabCaptureListeners : tabBubbleListeners;
          if (!map.has(type)) map.set(type, new Set());
          map.get(type).add(listener);
        },
        removeEventListener(type, listener, capture = false) {
          const map = capture ? tabCaptureListeners : tabBubbleListeners;
          map.get(type)?.delete(listener);
        },
      },
      showTab(t) {
        t.hidden = false;
      },
      hideTab(t) {
        t.hidden = true;
      },
      addTrustedTab: () => makeTab({ win }),
      isSplitViewWrapper: () => false,
      runBeforeUnloadForTabs: async () => false,
      removeTab(tab, opts = {}) {
        removeTabCalls.push({ tab, opts });
        tab.closing = true;
        dispatchTabEvent("TabClose", tab);
        tab.isConnected = false;
        tab._family?.entries?.delete(tab);
        const idx = this.tabs.indexOf(tab);
        if (idx >= 0) this.tabs.splice(idx, 1);
      },
      removeTabs(tabs, opts = {}) {
        removeTabsCalls.push({ tabs: [...tabs], opts });
        for (const tab of [...tabs]) {
          this.removeTab(tab, opts);
        }
      },
    },
  };

  function dispatchTabClose(tab) {
    tab.closing = true;
    dispatchTabEvent("TabClose", tab);
    tab.isConnected = false;
    tab._family?.entries?.delete(tab);
    const idx = win.gBrowser.tabs.indexOf(tab);
    if (idx >= 0) win.gBrowser.tabs.splice(idx, 1);
  }

  return {
    wsMod: mod.namespace,
    SessionStore,
    LinkedTabs,
    win,
    makeTab: opts => makeTab({ ...opts, win }),
    dispatchTabClose,
    removeTabCalls,
    removeTabsCalls,
  };
}

test("TabGroupPolicy.admits enforces strict deny-all when allowlist is empty even with a blocklist", async () => {
  const TabGroupPolicy = await loadTabGroupPolicy();

  // Bug 1: strict=true, allowlist=[], blocklist=["ads.example"] must NOT become allow-all!
  const strictBlockOnly = { strict: true, allowlist: [], blocklist: ["ads.example"] };
  assert.equal(TabGroupPolicy.admits(strictBlockOnly, "https://ads.example/banner"), false);
  assert.equal(TabGroupPolicy.admits(strictBlockOnly, "https://other.example/page"), false);
  assert.equal(TabGroupPolicy.admits(strictBlockOnly, ""), false);

  // Strict with non-empty allowlist still admits matching non-blocked URLs.
  const strictBoth = {
    strict: true,
    allowlist: ["docs.example"],
    blocklist: ["docs.example/private/*"],
  };
  assert.equal(TabGroupPolicy.admits(strictBoth, "https://docs.example/guide"), true);
  assert.equal(TabGroupPolicy.admits(strictBoth, "https://docs.example/private/secret"), false);
  assert.equal(TabGroupPolicy.admits(strictBoth, "https://other.example/"), false);

  // Non-strict blocklist alone still permits unmatched destinations.
  const nonStrictBlock = { strict: false, allowlist: [], blocklist: ["ads.example"] };
  assert.equal(TabGroupPolicy.admits(nonStrictBlock, "https://ads.example/"), false);
  assert.equal(TabGroupPolicy.admits(nonStrictBlock, "https://other.example/"), true);
});

test("syncQueryWorkspaces with group filter does not self-evict active mirror and removes stale mirrors with skipSessionStore", async () => {
  const f = await createWorkspacesFixture();
  const group = { id: "grp-research", label: "Research", tabs: [], isConnected: true };
  const sourceTab = f.makeTab({
    url: "https://arxiv.org/abs/2601.00001",
    title: "Paper",
    group,
  });
  const otherTab = f.makeTab({
    url: "https://news.example/",
    title: "News",
    group: null,
  });
  group.tabs.push(sourceTab);
  f.win.gBrowser.tabs.push(sourceTab, otherTab);
  f.win.gBrowser.selectedTab = sourceTab;

  f.SessionStore.setCustomWindowValue(
    f.win,
    "waterfox:tree-workspaces",
    JSON.stringify({
      version: 1,
      active: "ws-main",
      fallback: "ws-main",
      workspaces: [
        { id: "ws-main", name: "Main" },
        { id: "ws-query", name: "Research Query", query: { group: "Research" } },
      ],
    })
  );
  f.SessionStore.setCustomTabValue(sourceTab, "waterfox:tree-workspace-id", "ws-main");
  f.SessionStore.setCustomTabValue(otherTab, "waterfox:tree-workspace-id", "ws-main");

  f.wsMod.TreeTabsWorkspaces.onWindowOpened(f.win);
  const ctrl = f.wsMod.TreeTabsWorkspaces.getController(f.win);

  // Initial sync projects sourceTab into ws-query as an ungrouped mirror.
  const first = ctrl.syncQueryWorkspaces("ws-query");
  assert.equal(first.added, 1);
  assert.equal(first.removed, 0);
  const mirror = ctrl.members("ws-query")[0];
  assert.ok(mirror && mirror !== sourceTab);
  assert.equal(mirror.group, null);

  // User clicks mirror in ws-query -> LinkedTabs swaps ownership to mirror (whose .group is null).
  f.LinkedTabs.swapOwner(mirror);
  f.win.gBrowser.selectedTab = mirror;
  assert.equal(f.LinkedTabs.getOwner(sourceTab), mirror);

  // Re-sync must match group against sourceTab and MUST NOT evict the active mirror.
  const second = ctrl.syncQueryWorkspaces("ws-query");
  assert.equal(second.removed, 0);
  assert.equal(mirror.closing, false);
  assert.equal(ctrl.members("ws-query").includes(mirror), true);

  // Even if sourceTab leaves the group while mirror is selected, sync must not auto-evict selectedTab.
  sourceTab.group = null;
  const third = ctrl.syncQueryWorkspaces("ws-query");
  assert.equal(third.removed, 0);
  assert.equal(mirror.closing, false);

  // Once user selects another tab, sync evicts stale mirror with skipSessionStore flags.
  f.win.gBrowser.selectedTab = otherTab;
  const fourth = ctrl.syncQueryWorkspaces("ws-query");
  assert.equal(fourth.removed, 1);
  assert.equal(mirror.closing, true);
  assert.equal(f.removeTabCalls.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(f.removeTabCalls[0].opts)), {
    animate: false,
    skipSessionStore: true,
    skipPermitUnload: true,
    closeWindowWithLastTab: false,
  });
});

test("closing a tab, workspace, or stale query projection in an offline+muted workspace restores surviving LinkedTabs peers", async () => {
  // Case A: TabClose where LinkedTabs._forget runs on bubble BEFORE WorkspaceController's bubble listener
  {
    const f = await createWorkspacesFixture();
    const tabMain = f.makeTab({ url: "https://app.example/", title: "App" });
    f.win.gBrowser.tabs.push(tabMain);
    f.win.gBrowser.selectedTab = tabMain;
    const tabMutedOffline = f.LinkedTabs.copy(tabMain, { targetWindow: f.win });

    // Register LinkedTabs bubble-phase _forget BEFORE TreeTabsWorkspaces.onWindowOpened (real Gecko order).
    let forgetRanBeforeWorkspaceBubble = false;
    f.win.gBrowser.tabContainer.addEventListener("TabClose", event => {
      const closed = event.target;
      if (closed._family) {
        closed._family.entries.delete(closed);
        delete closed._family;
        forgetRanBeforeWorkspaceBubble = true;
      }
    });

    f.SessionStore.setCustomWindowValue(
      f.win,
      "waterfox:tree-workspaces",
      JSON.stringify({
        version: 1,
        active: "ws-main",
        fallback: "ws-main",
        workspaces: [
          { id: "ws-main", name: "Main" },
          { id: "ws-quarantine", name: "Quarantine", muted: true, offline: true },
        ],
      })
    );
    f.SessionStore.setCustomTabValue(tabMain, "waterfox:tree-workspace-id", "ws-main");
    f.SessionStore.setCustomTabValue(tabMutedOffline, "waterfox:tree-workspace-id", "ws-quarantine");

    f.wsMod.TreeTabsWorkspaces.onWindowOpened(f.win);
    const ctrl = f.wsMod.TreeTabsWorkspaces.getController(f.win);
    ctrl.setWorkspaceMuted("ws-quarantine", true);
    ctrl.setWorkspaceOffline("ws-quarantine", true);

    assert.equal(tabMain.hasAttribute("muted"), true);
    assert.equal(tabMain.linkedBrowser.browsingContext.forceOffline, true);

    f.dispatchTabClose(tabMutedOffline);
    assert.equal(forgetRanBeforeWorkspaceBubble, true);
    assert.deepEqual(f.LinkedTabs.getEntries(tabMutedOffline), []);
    assert.equal(tabMain.hasAttribute("muted"), false, "TabClose must unmute surviving LinkedTabs peer even after LinkedTabs._forget");
    assert.equal(
      tabMain.linkedBrowser.browsingContext.forceOffline,
      false,
      "TabClose must clear forceOffline on surviving LinkedTabs peer even after LinkedTabs._forget"
    );
  }

  // Case B: closeWorkspace
  {
    const f = await createWorkspacesFixture();
    const tabMain = f.makeTab({ url: "https://app.example/", title: "App" });
    f.win.gBrowser.tabs.push(tabMain);
    f.win.gBrowser.selectedTab = tabMain;
    const tabMutedOffline = f.LinkedTabs.copy(tabMain, { targetWindow: f.win });

    f.SessionStore.setCustomWindowValue(
      f.win,
      "waterfox:tree-workspaces",
      JSON.stringify({
        version: 1,
        active: "ws-main",
        fallback: "ws-main",
        workspaces: [
          { id: "ws-main", name: "Main" },
          { id: "ws-quarantine", name: "Quarantine", muted: true, offline: true },
        ],
      })
    );
    f.SessionStore.setCustomTabValue(tabMain, "waterfox:tree-workspace-id", "ws-main");
    f.SessionStore.setCustomTabValue(tabMutedOffline, "waterfox:tree-workspace-id", "ws-quarantine");

    f.wsMod.TreeTabsWorkspaces.onWindowOpened(f.win);
    const ctrl = f.wsMod.TreeTabsWorkspaces.getController(f.win);
    ctrl.setWorkspaceMuted("ws-quarantine", true);
    ctrl.setWorkspaceOffline("ws-quarantine", true);

    assert.equal(tabMain.hasAttribute("muted"), true);
    assert.equal(tabMain.linkedBrowser.browsingContext.forceOffline, true);

    const closed = await ctrl.closeWorkspace("ws-quarantine", { confirm: false });
    assert.equal(closed, true);
    assert.equal(tabMain.hasAttribute("muted"), false, "closeWorkspace must unmute surviving peer");
    assert.equal(
      tabMain.linkedBrowser.browsingContext.forceOffline,
      false,
      "closeWorkspace must clear forceOffline on surviving peer"
    );
  }

  // Case C: syncQueryWorkspaces evicting a stale projected tab from an offline+muted query workspace
  {
    const f = await createWorkspacesFixture();
    const tabMain = f.makeTab({ url: "https://docs.example/spec", title: "Spec" });
    f.win.gBrowser.tabs.push(tabMain);
    f.win.gBrowser.selectedTab = tabMain;

    f.SessionStore.setCustomWindowValue(
      f.win,
      "waterfox:tree-workspaces",
      JSON.stringify({
        version: 1,
        active: "ws-main",
        fallback: "ws-main",
        workspaces: [
          { id: "ws-main", name: "Main" },
          {
            id: "ws-query-offline",
            name: "Offline Docs",
            muted: true,
            offline: true,
            query: { domain: "docs.example" },
          },
        ],
      })
    );
    f.SessionStore.setCustomTabValue(tabMain, "waterfox:tree-workspace-id", "ws-main");

    f.wsMod.TreeTabsWorkspaces.onWindowOpened(f.win);
    const ctrl = f.wsMod.TreeTabsWorkspaces.getController(f.win);
    ctrl.syncQueryWorkspaces("ws-query-offline");
    ctrl.setWorkspaceMuted("ws-query-offline", true);
    ctrl.setWorkspaceOffline("ws-query-offline", true);

    assert.equal(tabMain.hasAttribute("muted"), true);
    assert.equal(tabMain.linkedBrowser.browsingContext.forceOffline, true);

    // Navigate tabMain out of docs.example so query evicts its projected alias.
    tabMain.linkedBrowser.currentURI.spec = "https://other.example/";
    const stats = ctrl.syncQueryWorkspaces("ws-query-offline");
    assert.equal(stats.removed, 1);
    assert.equal(tabMain.hasAttribute("muted"), false);
    assert.equal(tabMain.linkedBrowser.browsingContext.forceOffline, false);
  }
});

test("moveTabsToWorkspace and mergeWorkspace clear waterfox:workspace-query-projected so tabs rejoin future queries", async () => {
  const f = await createWorkspacesFixture();
  const tabA = f.makeTab({ url: "https://docs.example/a", title: "A" });
  const tabB = f.makeTab({ url: "https://docs.example/b", title: "B" });
  const tabC = f.makeTab({ url: "https://other.example/c", title: "C" });
  f.win.gBrowser.tabs.push(tabA, tabB, tabC);
  f.win.gBrowser.selectedTab = tabC;

  f.SessionStore.setCustomWindowValue(
    f.win,
    "waterfox:tree-workspaces",
    JSON.stringify({
      version: 1,
      active: "ws-main",
      fallback: "ws-main",
      workspaces: [
        { id: "ws-main", name: "Main" },
        { id: "ws-q1", name: "Query 1" },
        { id: "ws-q2", name: "Query 2" },
        { id: "ws-future-query", name: "Future Query", query: { domain: "docs.example" } },
      ],
    })
  );
  f.SessionStore.setCustomTabValue(tabA, "waterfox:tree-workspace-id", "ws-q1");
  f.SessionStore.setCustomTabValue(tabA, "waterfox:workspace-query-projected", "ws-q1");
  f.SessionStore.setCustomTabValue(tabB, "waterfox:tree-workspace-id", "ws-q2");
  f.SessionStore.setCustomTabValue(tabB, "waterfox:workspace-query-projected", "ws-q2");
  f.SessionStore.setCustomTabValue(tabC, "waterfox:tree-workspace-id", "ws-main");

  f.wsMod.TreeTabsWorkspaces.onWindowOpened(f.win);
  const ctrl = f.wsMod.TreeTabsWorkspaces.getController(f.win);

  // Before move/merge, both tabs are skipped by future query workspace due to QUERY_PROJECTED_KEY.
  assert.equal(ctrl.syncQueryWorkspaces("ws-future-query").added, 0);

  // moveTabsToWorkspace clears QUERY_PROJECTED_KEY on tabA.
  assert.equal(ctrl.moveTabsToWorkspace([tabA], "ws-main", { switchToTarget: false }), true);
  assert.equal(f.SessionStore.getCustomTabValue(tabA, "waterfox:workspace-query-projected"), "");

  // mergeWorkspace clears QUERY_PROJECTED_KEY on tabB.
  assert.equal(ctrl.mergeWorkspace("ws-q2", "ws-main"), true);
  assert.equal(f.SessionStore.getCustomTabValue(tabB, "waterfox:workspace-query-projected"), "");

  // Both moved/merged tabs are now eligible and projected into ws-future-query!
  const synced = ctrl.syncQueryWorkspaces("ws-future-query");
  assert.equal(synced.added, 2);
});
