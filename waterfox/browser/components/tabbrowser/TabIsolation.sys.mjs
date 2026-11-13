/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  ContextualIdentityService:
    "resource://gre/modules/ContextualIdentityService.sys.mjs",
  E10SUtils: "resource://gre/modules/E10SUtils.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  PrivateTab: "resource:///modules/PrivateTab.sys.mjs",
  SessionStore: "resource:///modules/sessionstore/SessionStore.sys.mjs",
  TabStateFlusher: "resource:///modules/sessionstore/TabStateFlusher.sys.mjs",
  TreeTabsService: "resource:///modules/TreeTabsService.sys.mjs",
  TreeTabsStore: "resource:///modules/TreeTabsStore.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

const SOURCE_CONTEXT_KEY = "waterfox-isolation-source-context";

export const TabIsolation = {
  _changingWindows: new WeakSet(),

  getContext(tab) {
    return lazy.ContextualIdentityService.getTabIsolation(tab?.userContextId);
  },

  isIsolated(tab) {
    return !!this.getContext(tab);
  },

  canShareTree(first, second) {
    const a = this.getContext(first);
    const b = this.getContext(second);
    if (!b) {
      return true;
    }
    return (
      !!a &&
      !!b &&
      (a.isolationGroupId || a.userContextId) ==
        (b.isolationGroupId || b.userContextId)
    );
  },

  resolveContext({
    userContextId,
    openerTab,
    openerBrowser,
    originPrincipal,
    triggeringPrincipal,
    selectedTab,
    fromExternal,
    skipLoad,
    isPrivate,
    window,
  }) {
    if (
      isPrivate ||
      (window && lazy.PrivateBrowsingUtils.isWindowPrivate(window))
    ) {
      return Ci.nsIScriptSecurityManager.DEFAULT_USER_CONTEXT_ID;
    }
    if (userContextId != null && Number.isInteger(Number(userContextId))) {
      return userContextId;
    }
    if (fromExternal || skipLoad) {
      return undefined;
    }
    if (openerBrowser) {
      const id = Number(openerBrowser.getAttribute("usercontextid")) || 0;
      return lazy.ContextualIdentityService.getTabIsolation(id)
        ? id
        : undefined;
    }
    const principal = originPrincipal || triggeringPrincipal;
    if (principal?.isContentPrincipal) {
      const id = principal.originAttributes.userContextId;
      return lazy.ContextualIdentityService.getTabIsolation(id)
        ? id
        : undefined;
    }
    const source = openerTab || selectedTab;
    return this.isIsolated(source) ? source.userContextId : undefined;
  },

  isolateTabs(roots) {
    return this._changeContext(roots, false);
  },

  leaveIsolation(roots) {
    return this._changeContext(roots, true);
  },

  async contextForPrivacy(tab, privateTab) {
    const context = this.getContext(tab);
    const originContextId = privateTab
      ? lazy.PrivateTab.ensureUserContextId()
      : 0;
    if (!context) {
      return originContextId;
    }
    const existing = lazy.ContextualIdentityService.getTabIsolations().find(
      identity =>
        identity.isolationGroupId == context.isolationGroupId &&
        identity.privateTab == privateTab
    );
    if (existing) {
      return existing.userContextId;
    }
    const identity = await lazy.ContextualIdentityService.createTabIsolation(
      originContextId,
      {
        privateTab,
        isolationGroupId: context.isolationGroupId,
        isolationDisplayId: context.isolationDisplayId,
      }
    );
    return identity.userContextId;
  },

  sanitizeState(state, userContextId, privateBrowsingId = 0) {
    const result = structuredClone(state);
    result.userContextId = userContextId;
    for (const key of ["storage", "formdata", "cookies", "image"]) {
      delete result[key];
    }
    const principal = lazy.E10SUtils.serializePrincipal(
      Services.scriptSecurityManager.createNullPrincipal({
        userContextId,
        privateBrowsingId,
      })
    );
    const cleanEntry = entry => {
      const clean = { triggeringPrincipal_base64: principal };
      for (const key of [
        "url",
        "title",
        "scroll",
        "historyNodeId",
        "subframe",
        "dynamicallyAdded",
        "staticChildOrdinal",
      ]) {
        if (key in entry) {
          clean[key] = entry[key];
        }
      }
      if (/^(about|chrome|resource):/.test(entry.url)) {
        const original = lazy.E10SUtils.deserializePrincipal(
          entry.triggeringPrincipal_base64
        );
        if (original?.isSystemPrincipal) {
          clean.triggeringPrincipal_base64 = entry.triggeringPrincipal_base64;
        }
      }
      if (entry.children) {
        clean.children = entry.children.map(cleanEntry);
      }
      return clean;
    };
    result.entries = (result.entries || []).map(cleanEntry);
    if (result.extData) {
      for (const key of Object.keys(result.extData)) {
        if (
          key.startsWith("treeTabs:") ||
          key.startsWith("extension:sidebar@waterfox.net:")
        ) {
          delete result.extData[key];
        }
      }
    }
    return result;
  },

  _getOfflineChildrenMap(window, ignoreTabs = null) {
    const childrenMap = new Map();
    const allTabs = (window?.gBrowser?.tabs || []).filter(
      tab => !ignoreTabs?.has(tab)
    );
    const openTabs = allTabs.filter(
      tab => tab?.isConnected && !tab.closing && !tab.pinned
    );
    if (!openTabs.length) {
      return childrenMap;
    }
    const addChild = (parent, child) => {
      if (
        !parent ||
        !child ||
        parent == child ||
        !parent.isConnected ||
        parent.closing ||
        parent.pinned ||
        child.pinned
      ) {
        return;
      }
      let children = childrenMap.get(parent);
      if (!children) {
        children = [];
        childrenMap.set(parent, children);
      }
      if (!children.includes(child)) {
        children.push(child);
      }
    };
    const structure = lazy.TreeTabsStore.loadWindowStructure(window);
    const resolved = Array.isArray(structure)
      ? lazy.TreeTabsStore._resolveStructureTabs(allTabs, structure)
      : null;
    const covered = new Set();
    for (const { entry, tab } of resolved || []) {
      if (!entry || !tab) {
        continue;
      }
      covered.add(tab);
      if (Number.isInteger(entry.parent) && entry.parent >= 0) {
        addChild(resolved[entry.parent]?.tab, tab);
      }
    }
    const byGuid = new Map();
    const byPanel = new Map();
    for (const tab of openTabs) {
      const guid = lazy.TreeTabsStore.getTabGuid(tab);
      if (guid && !byGuid.has(guid)) {
        byGuid.set(guid, tab);
      }
      if (tab.linkedPanel && !byPanel.has(tab.linkedPanel)) {
        byPanel.set(tab.linkedPanel, tab);
      }
    }
    for (const tab of openTabs) {
      if (covered.has(tab)) {
        continue;
      }
      const ref = lazy.TreeTabsStore.loadTabState(tab)?.ancestors?.[0];
      const refGuid = typeof ref == "string" ? ref : ref?.uniqueId;
      const refPanel = typeof ref == "object" ? ref?.id : null;
      const parent =
        (refGuid && byGuid.get(refGuid)) ||
        (refPanel && byPanel.get(refPanel)) ||
        null;
      addChild(parent, tab);
    }
    return childrenMap;
  },

  async _changeContext(roots, leave) {
    roots = [...new Set(roots)].filter(tab => tab?.isConnected && !tab.closing);
    const tree = lazy.TreeTabsService;
    roots = roots.filter(
      tab => !tree.getAncestors(tab).some(parent => roots.includes(parent))
    );
    if (leave) {
      roots = roots.filter(tab => this.isIsolated(tab));
    }
    const window = roots[0]?.documentGlobal;
    if (!window || this._changingWindows.has(window)) {
      return new Map();
    }
    if (roots.some(tab => tab.documentGlobal != window)) {
      throw new Error("A branch operation must use tabs from one window");
    }
    const browser = window.gBrowser;
    const offlineByWindow = new Map();
    const branches = [];
    for (const root of roots) {
      const entries = new Set();
      const queue = [root];
      while (queue.length) {
        const tab = queue.pop();
        if (!tab?.isConnected || tab.closing || entries.has(tab)) {
          continue;
        }
        entries.add(tab);
        queue.push(
          ...this._getBranchChildren(tab, offlineByWindow).toReversed()
        );
      }
      for (let i = branches.length - 1; i >= 0; i--) {
        if (branches[i].some(tab => entries.has(tab))) {
          for (const tab of branches.splice(i, 1)[0]) {
            entries.add(tab);
          }
        }
      }
      branches.push({ root, tabs: [...entries] });
    }
    const tabs = branches.flatMap(branch => branch.tabs);
    const tabSet = new Set(tabs);
    const replacements = new Map();
    const unchanged = () => {
      const currentOffline = tree.enabled ? null : new Map();
      const replacementSet = replacements.size
        ? new Set(replacements.values())
        : null;
      return tabs.every(
        tab =>
          tab.isConnected &&
          !tab.closing &&
          tab.documentGlobal == window &&
          this._getBranchChildren(tab, currentOffline, replacementSet).every(
            child => tabSet.has(child)
          )
      );
    };
    this._changingWindows.add(window);
    const cancelHistoryWaits = [];
    let removingOriginals = false;
    try {
      if (await browser.runBeforeUnloadForTabs(tabs)) {
        return replacements;
      }
      await Promise.all(
        tabs.map(tab => lazy.TabStateFlusher.flush(tab.linkedBrowser))
      );
      if (!unchanged()) {
        return replacements;
      }
      const states = new Map(
        tabs.map(tab => [tab, JSON.parse(lazy.SessionStore.getTabState(tab))])
      );
      const snapshots = tabs
        .filter(
          tab => !tree.getAncestors(tab).some(parent => tabSet.has(parent))
        )
        .map(tab => tree.snapshotSubtree(tab));
      const selected = browser.selectedTab;
      const contexts = new Map();
      const historiesReady = [];
      for (const branch of branches) {
        const privacyPartitions = new Map();
        let group;
        for (const tab of branch.tabs) {
          const isPrivate = lazy.PrivateTab.isPrivate(tab);
          if (!leave && !privacyPartitions.has(isPrivate)) {
            const identity =
              await lazy.ContextualIdentityService.createTabIsolation(
                tab.userContextId,
                {
                  privateTab: isPrivate,
                  isolationGroupId: group?.isolationGroupId,
                  isolationDisplayId: group?.isolationDisplayId,
                }
              );
            group ||= identity;
            privacyPartitions.set(isPrivate, identity);
          }
          const context = this.getContext(tab);
          const savedSource = states.get(tab).extData?.[SOURCE_CONTEXT_KEY];
          let target = leave
            ? Number(savedSource ?? context?.originContextId ?? 0)
            : privacyPartitions.get(isPrivate).userContextId;
          if (
            leave &&
            target &&
            !lazy.ContextualIdentityService.getIdentityForDisplay(target)
          ) {
            target = isPrivate ? lazy.PrivateTab.ensureUserContextId() : 0;
          }
          contexts.set(tab, target);
        }
      }
      for (const tab of tabs) {
        const replacement = browser.addTrustedTab(null, {
          userContextId: contexts.get(tab),
          tabIndex: tab._tPos + 1,
          tabGroup: tab.group ?? undefined,
          skipLoad: true,
          skipAnimation: true,
          pinned: tab.pinned,
          preserveGroupMembership: true,
        });
        if (!replacement) {
          throw new Error("Could not create an isolated tab");
        }
        replacements.set(tab, replacement);
        tree.detachTab(replacement);
        const state = this.sanitizeState(
          states.get(tab),
          contexts.get(tab),
          tab.linkedBrowser.browsingContext?.originAttributes
            .privateBrowsingId || 0
        );
        state.extData ||= {};
        if (!tree.enabled && states.get(tab)?.extData) {
          for (const [key, value] of Object.entries(states.get(tab).extData)) {
            if (key.startsWith("treeTabs:")) {
              state.extData[key] = value;
            }
          }
        }
        if (leave) {
          delete state.extData[SOURCE_CONTEXT_KEY];
        } else {
          state.extData[SOURCE_CONTEXT_KEY] = String(tab.userContextId);
        }
        historiesReady.push(
          new Promise((resolve, reject) => {
            const restored = () => {
              lazy.clearTimeout(timeout);
              replacement.removeEventListener("SSTabRestoring", restored);
              resolve();
            };
            const timeout = lazy.setTimeout(() => {
              replacement.removeEventListener("SSTabRestoring", restored);
              reject(new Error("Timed out restoring the isolated tab history"));
            }, 15000);
            replacement.addEventListener("SSTabRestoring", restored, {
              once: true,
            });
            cancelHistoryWaits.push(restored);
          })
        );
        lazy.SessionStore.setTabState(replacement, state);
      }
      await Promise.all(historiesReady);
      if (!unchanged()) {
        throw new Error(
          "The branch changed while isolation was being prepared"
        );
      }
      removingOriginals = true;
      for (const tab of tabs.toReversed()) {
        if (tab.splitview) {
          tab.splitview.addTabs([replacements.get(tab)], {
            indexOfReplacedTab: tab.splitview.tabs.indexOf(tab),
          });
        }
        tree.detachTab(tab);
        browser.removeTab(tab, {
          animate: false,
          skipPermitUnload: true,
          skipSessionStore: true,
        });
      }
      if (tree.enabled) {
        const tabMap = new Map(browser.tabs.map(tab => [tab, tab]));
        for (const [tab, replacement] of replacements) {
          tabMap.set(tab, replacement);
        }
        for (const snapshot of snapshots) {
          tree.restoreSubtreeSnapshot(snapshot, tabMap);
        }
      } else {
        for (const [tab, replacement] of replacements) {
          const savedGuid =
            states.get(tab)?.extData?.["treeTabs:data-persistent-id"];
          if (savedGuid) {
            lazy.SessionStore.setCustomTabValue(
              replacement,
              "treeTabs:data-persistent-id",
              savedGuid
            );
            lazy.TreeTabsStore.getTabGuid(replacement, { refresh: true });
          }
        }
      }
      lazy.TreeTabsStore[
        tree.enabled ? "completeExternalRestore" : "deferExternalRestore"
      ](window);
      if (replacements.has(selected)) {
        browser.selectedTab = replacements.get(selected);
      }
      return replacements;
    } catch (error) {
      // Originals remain available until every replacement has a restorable state.
      if (!removingOriginals) {
        for (const replacement of replacements.values()) {
          if (!replacement.isConnected || replacement.closing) {
            continue;
          }
          tree.detachTab(replacement);
          browser.removeTab(replacement, {
            animate: false,
            skipPermitUnload: true,
            skipSessionStore: true,
          });
        }
      }
      throw error;
    } finally {
      for (const cancel of cancelHistoryWaits) {
        cancel();
      }
      this._changingWindows.delete(window);
    }
  },
};
