/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  SessionStore: "resource:///modules/sessionstore/SessionStore.sys.mjs",
  TabStateFlusher: "resource:///modules/sessionstore/TabStateFlusher.sys.mjs",
});

const STATE_KEY = "waterfox-linked-page";
const PAGE_ATTRIBUTES = [
  "busy",
  "image",
  "soundplaying",
  "muted",
  "activemedia-blocked",
  "sharing",
  "pictureinpicture",
];

export const LinkedTabs = {
  _groups: new Map(),
  _tabs: new WeakMap(),
  _windows: new WeakSet(),
  _closingStates: new WeakMap(),
  _closingWindows: new WeakSet(),
  _switching: false,
  _syncing: false,

  getOwner(tab) {
    return this._tabs.get(tab)?.owner || tab;
  },

  getContentBrowser(tab) {
    return this.getOwner(tab)?.linkedBrowser;
  },

  getEntries(tab) {
    return [...(this._tabs.get(tab)?.entries || [tab])].filter(
      entry => entry?.isConnected && !entry.closing
    );
  },

  isLinked(tab) {
    return this.getEntries(tab).length > 1;
  },

  isAlias(tab) {
    return this.getOwner(tab) != tab;
  },

  getLinkId(tab) {
    return this._tabs.get(tab)?.id || null;
  },

  findPeerInWindow(tab, targetWin) {
    if (!tab || !targetWin) {
      return null;
    }
    return (
      this.getEntries(tab).find(
        entry => entry != tab && entry.documentGlobal == targetWin
      ) || null
    );
  },

  onWindowOpened(win) {
    if (this._windows.has(win)) {
      return;
    }
    this._windows.add(win);
    if (!this._observingWindows) {
      Services.obs.addObserver(this, "domwindowclosed");
      Services.obs.addObserver(this, "quit-application-cancelled");
      this._observingWindows = true;
    }
    win.addEventListener("activate", () => {
      const current = win.gBrowser.selectedTab;
      const group = this._tabs.get(current);
      // The user returned to the original window while its page was loading.
      // A completion for a previous destination no longer owns this choice.
      if (group?.owner == current && group?.pendingActivation) {
        delete group.pendingActivation;
      }
      this.activate(current);
    });
    win.gBrowser.tabContainer.addEventListener("TabSelect", event => {
      const prev = event.detail?.previousTab;
      const current = this._tabs.get(event.target);
      if (current?.owner == event.target && current.pendingActivation &&
          Services.focus.activeWindow == win) {
        delete current.pendingActivation;
      }
      const pending = this._tabs.get(prev);
      if (prev && prev != event.target && pending?.pendingActivation == prev) {
        delete pending.pendingActivation;
      }
      if (
        prev &&
        prev != event.target &&
        !this._switching &&
        prev.linkedPanel &&
        !prev.hasAttribute("pending")
      ) {
        const prevGroup = this._tabs.get(prev);
        if (prevGroup && prevGroup.owner == prev) {
          const waitingPeer = [...prevGroup.entries].find(
            entry =>
              entry != prev &&
              entry.isConnected &&
              !entry.closing &&
              entry.selected &&
              entry.documentGlobal != win
          );
          if (waitingPeer) {
            this.activate(waitingPeer);
          }
        }
      }
    });
    win.addEventListener(
      "unload",
      () => {
        for (const group of this._groups.values()) {
          if (group.owner?.documentGlobal != win) {
            continue;
          }
          const survivor = [...group.entries].find(
            tab =>
              tab.isConnected &&
              !tab.closing &&
              tab.documentGlobal != win &&
              !this.isQueryProjectedEntry(tab)
          );
          if (survivor) {
            try {
              this._transferOwnership(group.owner, survivor);
            } catch (error) {
              Cu.reportError(error);
            }
          }
        }
      },
      { once: true }
    );
    win.gBrowser.tabContainer.addEventListener("TabAttrModified", event => {
      const group = this._tabs.get(event.target);
      if (group?.owner == event.target && !this._syncing && !this._switching) {
        this._sync(group);
      }
    });
    win.gBrowser.tabContainer.addEventListener("TabBrowserInserted", event => {
      const tab = event.target;
      const group = this._tabs.get(tab);
      if (group && group.owner != tab && !this._switching) {
        this._updatePlaceholder(tab, group.owner);
      }
    });
    win.gBrowser.tabContainer.addEventListener("TabClose", event => {
      if (event.detail?.adoptedBy) {
        this.onAdopted(event.target, event.detail.adoptedBy);
      } else {
        this._forget(event.target);
      }
    });
    win.addEventListener("SSTabRestored", event => {
      const group = this._tabs.get(event.target);
      if (!group) {
        return;
      }
      this._sync(group);
      if (group.pendingActivation && group.owner == event.target) {
        const target = group.pendingActivation;
        delete group.pendingActivation;
        if (this._stillSelected(target, group)) {
          this.activate(target);
        }
      }
    });
  },

  _stillSelected(tab, group) {
    return tab?.isConnected && !tab.closing && !tab.documentGlobal.closed &&
      this._tabs.get(tab) == group && tab.documentGlobal.gBrowser.selectedTab == tab;
  },

  observe(win, topic) {
    if (topic == "quit-application-cancelled") {
      this._closingStates = new WeakMap();
      this._closingWindows = new WeakSet();
      return;
    }
    if (topic != "domwindowclosed") {
      return;
    }
    this.clearClosingState(win);
    for (const group of [...this._groups.values()]) {
      for (const tab of [...group.entries]) {
        if (tab.documentGlobal == win) {
          this._forget(tab);
        }
      }
    }
  },

  _register(tab, group, persist = true) {
    this.onWindowOpened(tab.documentGlobal);
    group.entries.add(tab);
    this._tabs.set(tab, group);
    if (persist) {
      lazy.SessionStore.setCustomTabValue(tab, STATE_KEY, group.id);
    }
  },

  _forget(tab) {
    const group = this._tabs.get(tab);
    if (!group) {
      return;
    }
    if (group.pendingActivation == tab) {
      delete group.pendingActivation;
    }
    this._tabs.delete(tab);
    group.entries.delete(tab);
    if (!group.entries.size) {
      this._groups.delete(group.id);
    } else {
      if (group.owner == tab) {
        group.owner = group.entries.values().next().value;
      }
      this._sync(group);
    }
  },

  copy(tab, { tabIndex, tabGroup, targetWindow } = {}) {
    if (!tab?.isConnected || tab.closing) {
      return null;
    }
    const owner = this.getOwner(tab);
    const target = targetWindow || tab.documentGlobal;
    if (!target.gBrowser || target.closed ||
        target.gFissionBrowser != owner.documentGlobal.gFissionBrowser ||
        lazy.PrivateBrowsingUtils.isWindowPrivate(target) !=
          lazy.PrivateBrowsingUtils.isWindowPrivate(owner.documentGlobal)) {
      return null;
    }
    const browser = target.gBrowser;
    let group = this._tabs.get(tab);
    if (!group) {
      group = { id: Services.uuid.generateUUID().toString(), owner, entries: new Set() };
      this._groups.set(group.id, group);
      this._register(tab, group);
    }
    const copy = browser.addTrustedTab("about:blank", {
      userContextId: owner.userContextId,
      policyURL: owner.linkedBrowser.currentURI.spec,
      createLazyBrowser: true,
      skipSessionStoreInit: true,
      skipLoad: true,
      skipAnimation: true,
      tabIndex: tabIndex ?? (browser.TreeTabsService.getSubtreeEndAnchor(tab) || tab)._tPos + 1,
      tabGroup: tabGroup ?? (targetWindow ? undefined : tab.group) ?? undefined,
      ...(targetWindow ? { treePlacement: "root-end" } : {}),
    });
    if (!copy) {
      return null;
    }
    if (copy.userContextId != owner.userContextId) {
      browser.removeTab(copy, { skipSessionStore: true });
      return null;
    }
    this._register(copy, group);
    const sourceContext = lazy.SessionStore.getCustomTabValue(owner, "waterfox-isolation-source-context");
    if (sourceContext) {
      lazy.SessionStore.setCustomTabValue(copy, "waterfox-isolation-source-context", sourceContext);
    }
    if (!targetWindow) {
      browser.TreeTabsService.onTabOpened(copy, { opener: tab, currentTab: tab, duplicate: true });
    }
    this._sync(group);
    return copy;
  },

  activate(tab) {
    const group = this._tabs.get(tab);
    if (!group || group.owner == tab) {
      return true;
    }
    if (this._switching || !tab?.isConnected || tab.closing) {
      return false;
    }
    const owner = group.owner;
    if (!owner?.isConnected || owner.closing ||
        tab.userContextId != owner.userContextId ||
        lazy.PrivateBrowsingUtils.isWindowPrivate(tab.documentGlobal) !=
          lazy.PrivateBrowsingUtils.isWindowPrivate(owner.documentGlobal) ||
        tab.documentGlobal.gFissionBrowser != owner.documentGlobal.gFissionBrowser) {
      return false;
    }
    if (
      owner.hasAttribute("pending") ||
      !owner.linkedPanel ||
      lazy.SessionStore.isTabRestoring(owner)
    ) {
      group.pendingActivation = tab;
      try {
        lazy.SessionStore.restoreLinkedTabContent(owner);
      } catch (error) {
        if (group.pendingActivation == tab) {
          delete group.pendingActivation;
        }
        Cu.reportError(error);
        return group.owner == tab;
      }
      // Insertion and restoration can synchronously re-enter activate() or
      // cancel this request. Never swap the old owner's new placeholder back.
      if (group.owner != owner || group.pendingActivation != tab ||
          this._tabs.get(tab) != group || !tab.isConnected || tab.closing ||
          tab.documentGlobal.closed || owner.documentGlobal.closed) {
        return group.owner == tab && this._tabs.get(tab) == group;
      }
      if (
        owner.hasAttribute("pending") ||
        !owner.linkedPanel ||
        lazy.SessionStore.isTabRestoring(owner)
      ) {
        this._sync(group);
        return false;
      }
      if (group.pendingActivation == tab) {
        delete group.pendingActivation;
      }
    }
    const targetBrowser = tab.documentGlobal.gBrowser;
    const sourceBrowser = owner.documentGlobal.gBrowser;
    const liveContext = owner.linkedBrowser.browsingContext;
    this._switching = true;
    try {
      if (!tab.linkedPanel) {
        const b = tab.linkedBrowser;
        const ownerRemote = owner.linkedBrowser.remoteType;
        if (ownerRemote) {
          b.setAttribute("remoteType", ownerRemote);
          b.setAttribute("remote", "true");
        } else {
          b.removeAttribute("remoteType");
          b.removeAttribute("remote");
        }
        const bcGroupId = owner.linkedBrowser.browsingContext?.group?.id;
        if (bcGroupId) {
          b.setAttribute("initialBrowsingContextGroupId", bcGroupId);
        } else {
          b.removeAttribute("initialBrowsingContextGroupId");
        }
      }
      targetBrowser._insertBrowser(tab);
      if (tab.linkedBrowser.remoteType != owner.linkedBrowser.remoteType) {
        targetBrowser.updateBrowserRemoteness(tab.linkedBrowser, {
          remoteType: owner.linkedBrowser.remoteType,
        });
      }
      targetBrowser.swapBrowsers(tab, owner);
      if (tab.linkedBrowser.browsingContext != liveContext) {
        throw new Error("The linked page could not be transferred");
      }
      group.owner = tab;
      if (sourceBrowser != targetBrowser && owner.selected) {
        sourceBrowser.updateCurrentBrowser(true);
      }
      if (tab.selected) {
        targetBrowser.updateCurrentBrowser(true);
      }
      return true;
    } catch (error) {
      // A failure after the native frame swap must not abandon the live page.
      if (tab.linkedBrowser?.browsingContext == liveContext) {
        group.owner = tab;
      }
      Cu.reportError(error);
      return group.owner == tab;
    } finally {
      this._switching = false;
      this._sync(group);
    }
  },

  _handoffUnloadedOwner(owner, survivor) {
    const group = this._tabs.get(owner);
    if (
      !group ||
      group.owner != owner ||
      !survivor?.isConnected ||
      survivor.closing ||
      survivor.userContextId != owner.userContextId ||
      lazy.PrivateBrowsingUtils.isWindowPrivate(survivor.documentGlobal) !=
        lazy.PrivateBrowsingUtils.isWindowPrivate(owner.documentGlobal) ||
      survivor.documentGlobal.gFissionBrowser != owner.documentGlobal.gFissionBrowser
    ) {
      return false;
    }
    const ownerState = JSON.parse(lazy.SessionStore.getTabState(owner));
    const survivorState = JSON.parse(lazy.SessionStore.getTabState(survivor));
    const mergedState = {
      ...ownerState,
      pinned: !!survivor.pinned,
      hidden: !!survivor.hidden,
      attributes: { ...(survivorState.attributes || {}) },
      extData: {
        ...(survivorState.extData || {}),
        [STATE_KEY]: group.id,
      },
    };
    if (survivor.group) {
      mergedState.groupId = survivor.group.id;
    } else {
      delete mergedState.groupId;
    }
    if (group.pendingActivation == owner) {
      delete group.pendingActivation;
    }
    group.owner = survivor;
    try {
      lazy.SessionStore.setTabState(survivor, mergedState, {
        forceOnDemand: !survivor.selected,
      });
    } catch (error) {
      // Retain a recoverable source when the destination rejects its state.
      if (group.owner == survivor && this._tabs.get(owner) == group) {
        group.owner = owner;
      }
      Cu.reportError(error);
      return false;
    }
    if (group.pendingActivation) {
      const pendingTarget = group.pendingActivation;
      delete group.pendingActivation;
      if (pendingTarget != survivor && this._stillSelected(pendingTarget, group)) {
        this.activate(pendingTarget);
      }
    }
    this._sync(group);
    return true;
  },

  _transferOwnership(owner, survivor) {
    if (
      owner.hasAttribute("pending") ||
      !owner.linkedPanel ||
      lazy.SessionStore.isTabRestoring(owner)
    ) {
      return this._handoffUnloadedOwner(owner, survivor);
    }
    return this.activate(survivor);
  },

  isQueryProjectedEntry(tab) {
    if (!tab) {
      return false;
    }
    if (tab.hasAttribute?.("data-workspace-query-projected")) {
      return true;
    }
    try {
      return Boolean(
        lazy.SessionStore?.getCustomTabValue?.(
          tab,
          "waterfox:workspace-query-projected"
        )
      );
    } catch {
      return false;
    }
  },

  isWorkspaceEntry(tab) {
    return (
      this.isQueryProjectedEntry(tab) ||
      !!tab?.documentGlobal?.gBrowser?.TreeTabsWorkspaces?.isMirroredTab?.(tab)
    );
  },

  async unlink(tabs) {
    const targets = [...new Set(tabs)].filter(
      tab => tab?.isConnected && !tab.closing && this.isLinked(tab)
    );
    if (!targets.length || targets.some(tab => this.isWorkspaceEntry(tab))) {
      return [];
    }
    const groups = new Set(targets.map(tab => this._tabs.get(tab)).filter(Boolean));
    const unlinked = [];
    for (const group of groups) {
      const owner = group.owner;
      const unchanged = () =>
        this._groups.get(group.id) == group &&
        this._tabs.get(owner) == group &&
        group.owner == owner &&
        owner?.isConnected &&
        !owner.closing;
      let entries = this.getEntries(owner);
      if (!unchanged() || entries.length < 2) {
        continue;
      }
      if (
        owner.linkedPanel &&
        owner.linkedBrowser?.isConnected &&
        !owner.hasAttribute("pending")
      ) {
        await lazy.TabStateFlusher.flush(owner.linkedBrowser);
      }
      if (!unchanged()) {
        continue;
      }
      entries = this.getEntries(owner);
      if (entries.length < 2 || targets.some(tab => this.isWorkspaceEntry(tab))) {
        continue;
      }
      const baseState = JSON.parse(lazy.SessionStore.getTabState(group.owner));
      this.stripLinkState(baseState);
      const removing = entries.filter(tab => targets.includes(tab));
      const survivors = entries.filter(tab => !removing.includes(tab));

      const clearTabLink = tab => {
        this._tabs.delete(tab);
        group.entries.delete(tab);
        lazy.SessionStore.deleteCustomTabValue(tab, STATE_KEY);
        tab.removeAttribute("waterfox-linked-tab");
        tab.removeAttribute("waterfox-linked-active");
        if (tab.linkedPanel) {
          tab.linkedBrowser?.parentNode
            ?.querySelector(".linked-tab-placeholder")
            ?.remove();
        }
      };

      const buildCopyState = ownState => {
        const copy = structuredClone(baseState);
        copy.pinned = !!ownState.pinned;
        copy.hidden = !!ownState.hidden;
        if (ownState.groupId) {
          copy.groupId = ownState.groupId;
        } else {
          delete copy.groupId;
        }
        copy.attributes = { ...(ownState.attributes || {}) };
        delete copy.attributes["waterfox-linked-tab"];
        delete copy.attributes["waterfox-linked-active"];
        const ownExtData = { ...(ownState.extData || {}) };
        delete ownExtData[STATE_KEY];
        if (Object.keys(ownExtData).length) {
          copy.extData = ownExtData;
        } else {
          delete copy.extData;
        }
        return copy;
      };

      if (survivors.length <= 1) {
        const currentOwner = group.owner;
        const ownStates = new Map(
          entries.map(tab => [tab, JSON.parse(lazy.SessionStore.getTabState(tab))])
        );
        for (const tab of entries) {
          clearTabLink(tab);
        }
        this._groups.delete(group.id);
        for (const tab of entries) {
          if (tab != currentOwner) {
            lazy.SessionStore.setTabState(tab, buildCopyState(ownStates.get(tab)));
          }
          unlinked.push(tab);
        }
        continue;
      }

      if (removing.includes(group.owner)) {
        const nextOwner = survivors.find(tab => tab.selected) || survivors[0];
        if (!this._transferOwnership(group.owner, nextOwner)) {
          continue;
        }
      }
      const ownStates = new Map(
        removing.map(tab => [tab, JSON.parse(lazy.SessionStore.getTabState(tab))])
      );
      for (const tab of removing) {
        clearTabLink(tab);
        lazy.SessionStore.setTabState(tab, buildCopyState(ownStates.get(tab)));
        unlinked.push(tab);
      }
      this._sync(group);
    }
    return unlinked;
  },

  async consolidate(tabs, primaryTab = tabs?.[0]) {
    const candidates = [...new Set(tabs || [])].filter(
      tab => tab?.isConnected && !tab.closing && !tab.hasAttribute("customizemode")
    );
    if (candidates.length < 2) {
      return false;
    }
    const anchor = candidates.includes(primaryTab) ? primaryTab : candidates[0];
    const owner = this.getOwner(anchor);
    if (!owner?.isConnected || owner.closing) {
      return false;
    }
    const isPrivate = lazy.PrivateBrowsingUtils.isWindowPrivate(owner.documentGlobal);
    const fission = owner.documentGlobal.gFissionBrowser;
    if (
      candidates.some(
        tab =>
          tab.userContextId != owner.userContextId ||
          lazy.PrivateBrowsingUtils.isWindowPrivate(tab.documentGlobal) != isPrivate ||
          tab.documentGlobal.gFissionBrowser != fission
      )
    ) {
      return false;
    }
    let group = this._tabs.get(anchor);
    const toLink = candidates.filter(tab => tab != anchor && (!group || !group.entries.has(tab)));
    if (!toLink.length) {
      return true;
    }
    if (toLink.some(tab => this.isWorkspaceEntry(tab))) {
      return false;
    }
    const byBrowser = new Map();
    for (const tab of toLink) {
      const gBrowser = tab.documentGlobal.gBrowser;
      if (!byBrowser.has(gBrowser)) {
        byBrowser.set(gBrowser, []);
      }
      byBrowser.get(gBrowser).push(tab);
    }
    for (const [gBrowser, winTabs] of byBrowser) {
      if (await gBrowser.runBeforeUnloadForTabs(winTabs)) {
        return false;
      }
    }
    if (
      !owner.isConnected ||
      owner.closing ||
      toLink.some(tab => this.isWorkspaceEntry(tab)) ||
      this._tabs.get(anchor) != group ||
      this.getOwner(anchor) != owner
    ) {
      return false;
    }
    if (!group) {
      group = { id: Services.uuid.generateUUID().toString(), owner, entries: new Set() };
      this._groups.set(group.id, group);
      this._register(anchor, group);
      if (owner != anchor) {
        this._register(owner, group);
      }
    }
    const sourceContext = lazy.SessionStore.getCustomTabValue(
      owner,
      "waterfox-isolation-source-context"
    );
    for (const tab of toLink) {
      if (
        !tab.isConnected ||
        tab.closing ||
        tab.userContextId != owner.userContextId ||
        lazy.PrivateBrowsingUtils.isWindowPrivate(tab.documentGlobal) != isPrivate ||
        tab.documentGlobal.gFissionBrowser != fission
      ) {
        continue;
      }
      const existingGroup = this._tabs.get(tab);
      if (existingGroup == group) {
        continue;
      }
      if (existingGroup && existingGroup != group) {
        if (!this.onTabRemoving(tab, { closingTabs: toLink })) {
          continue;
        }
        this._forget(tab);
      }
      const prevState = JSON.parse(lazy.SessionStore.getTabState(tab));
      const tabBrowser = tab.documentGlobal.gBrowser;
      if (tab.linkedPanel && tab.linkedBrowser?.isConnected) {
        tabBrowser.resetBrowserSharing(tab.linkedBrowser);
        tab.documentGlobal.webrtcUI?.forgetStreamsFromBrowserContext(
          tab.linkedBrowser.browsingContext
        );
        tabBrowser.getTabDialogBox(tab.linkedBrowser)?.abortAllDialogs();
        tabBrowser.updateBrowserRemoteness(tab.linkedBrowser, {
          newFrameloader: true,
          remoteType: owner.linkedBrowser.remoteType,
        });
      }
      const extData = { ...(prevState.extData || {}), [STATE_KEY]: group.id };
      if (sourceContext) {
        extData["waterfox-isolation-source-context"] = sourceContext;
      }
      const attributes = { ...(prevState.attributes || {}) };
      const aliasState = {
        entries: [],
        pinned: !!tab.pinned,
        hidden: !!tab.hidden,
        userContextId: owner.userContextId,
        attributes,
        extData,
      };
      if (tab.group) {
        aliasState.groupId = tab.group.id;
      }
      this._register(tab, group);
      lazy.SessionStore.setTabState(tab, aliasState);
    }
    this._sync(group);
    const activeSelected = this.getEntries(group.owner).find(
      tab => tab.selected && tab.documentGlobal == Services.focus.activeWindow
    ) || this.getEntries(group.owner).find(tab => tab.selected);
    if (activeSelected && activeSelected != group.owner) {
      this.activate(activeSelected);
    }
    return true;
  },

  onTabRemoving(tab, { adoptedByTab, closingTabs = [] } = {}) {
    const group = this._tabs.get(tab);
    if (!group || adoptedByTab) {
      return true;
    }
    const remainingEntries = this.getEntries(tab).filter(
      entry => entry != tab && !closingTabs.includes(entry)
    );
    const durableSurvivors = remainingEntries.filter(
      entry => !this.isQueryProjectedEntry(entry)
    );
    const projectedMirrors = remainingEntries.filter(entry =>
      this.isQueryProjectedEntry(entry)
    );

    if (!durableSurvivors.length && !this.isQueryProjectedEntry(tab)) {
      for (const mirror of projectedMirrors) {
        this._tabs.delete(mirror);
        group.entries.delete(mirror);
        try {
          lazy.SessionStore?.deleteCustomTabValue?.(mirror, STATE_KEY);
        } catch {}
        mirror.removeAttribute?.("waterfox-linked-tab");
        mirror.removeAttribute?.("waterfox-linked-active");
        if (mirror.isConnected && !mirror.closing) {
          mirror.documentGlobal?.gBrowser?.removeTab?.(mirror, {
            animate: false,
            skipSessionStore: true,
            skipPermitUnload: true,
            closeWindowWithLastTab: false,
          });
        }
      }
      return true;
    }

    if (group.owner != tab) {
      return true;
    }
    const nextOwner = durableSurvivors[0] || remainingEntries[0] || null;
    return !nextOwner || this._transferOwnership(tab, nextOwner);
  },

  needsBeforeUnload(tab, closingTabs = [tab]) {
    const group = this._tabs.get(tab);
    if (!group) {
      return true;
    }
    if (this.isQueryProjectedEntry(tab)) {
      return false;
    }
    if (group.owner != tab) {
      return false;
    }
    const durableSurvivors = this.getEntries(tab).filter(
      entry =>
        entry != tab &&
        !closingTabs.includes(entry) &&
        !this.isQueryProjectedEntry(entry)
    );
    return durableSurvivors.length === 0;
  },

  isWindowClosing(win) {
    return Boolean(win && this._closingWindows.has(win));
  },

  clearClosingState(win) {
    if (!win) {
      this._closingStates = new WeakMap();
      this._closingWindows = new WeakSet();
      return;
    }
    this._closingWindows.delete(win);
    for (const tab of win.gBrowser?.tabs || []) {
      this._closingStates.delete(tab);
    }
  },

  beforeWindowClose(win) {
    this._closingWindows.add(win);
    for (const group of this._groups.values()) {
      if (group.owner.documentGlobal != win) {
        continue;
      }
      const survivor = [...group.entries].find(
        tab =>
          tab.isConnected &&
          !tab.closing &&
          tab.documentGlobal != win &&
          !this._closingWindows.has(tab.documentGlobal) &&
          !this.isQueryProjectedEntry(tab)
      );
      if (survivor && !this._transferOwnership(group.owner, survivor)) {
        this.clearClosingState(win);
        return false;
      }
    }
    for (const tab of win.gBrowser.tabs) {
      if (this._tabs.has(tab)) {
        this._closingStates.set(tab, JSON.parse(lazy.SessionStore.getTabState(tab)));
      }
    }
    return true;
  },

  getClosingState(tab) {
    return this._closingStates.get(tab);
  },

  onAdopted(oldTab, newTab) {
    const group = this._tabs.get(oldTab);
    if (!group) {
      return;
    }
    this._register(newTab, group);
    if (group.owner == oldTab) {
      group.owner = newTab;
    }
    if (group.pendingActivation == oldTab) {
      delete group.pendingActivation;
    }
    this._tabs.delete(oldTab);
    group.entries.delete(oldTab);
    newTab.documentGlobal.setTimeout(() => this._sync(group), 0);
  },

  replaceEntries(replacements) {
    const groups = new Set([...replacements.keys()].map(tab => this._tabs.get(tab)).filter(Boolean));
    for (const group of groups) {
      const owner = replacements.get(group.owner);
      if (!owner?.isConnected || owner.closing) {
        throw new Error("A linked page replacement requires its live owner");
      }
      for (const entry of group.entries) {
        const replacement = replacements.get(entry);
        if (!replacement?.isConnected || replacement.closing ||
            replacement.userContextId != owner.userContextId ||
            lazy.PrivateBrowsingUtils.isWindowPrivate(replacement.documentGlobal) !=
              lazy.PrivateBrowsingUtils.isWindowPrivate(owner.documentGlobal)) {
          throw new Error("All linked entries must be replaced in the same browsing context");
        }
      }
    }
    for (const group of groups) {
      for (const entry of group.entries) {
        const replacement = replacements.get(entry);
        this.onWindowOpened(replacement.documentGlobal);
        lazy.SessionStore.setCustomTabValue(replacement, STATE_KEY, group.id);
      }
    }
    for (const group of groups) {
      const entries = [...group.entries];
      group.owner = replacements.get(group.owner);
      group.entries.clear();
      for (const entry of entries) {
        this._tabs.delete(entry);
        const replacement = replacements.get(entry);
        group.entries.add(replacement);
        this._tabs.set(replacement, group);
      }
    }
    for (const group of groups) {
      try {
        this._sync(group);
      } catch (error) {
        Cu.reportError(error);
      }
    }
  },

  prepareRestore(tab, state) {
    const id = state.extData?.[STATE_KEY];
    let group = this._tabs.get(tab);
    if (group && group.id != id) {
      if (!this.onTabRemoving(tab)) {
        throw new Error("Cannot replace a linked entry while its page is restoring");
      }
      this._forget(tab);
      group = null;
    }
    if (!id) {
      return false;
    }
    group ||= this._groups.get(id);
    if (group && (group.owner.userContextId != (state.userContextId || 0) ||
        lazy.PrivateBrowsingUtils.isWindowPrivate(group.owner.documentGlobal) !=
          lazy.PrivateBrowsingUtils.isWindowPrivate(tab.documentGlobal))) {
      delete state.extData[STATE_KEY];
      return false;
    }
    if (!group) {
      group = { id, owner: tab, entries: new Set() };
      this._groups.set(id, group);
    }
    this._register(tab, group, false);
    return group.owner != tab;
  },

  stripLinkState(state) {
    if (state.extData) {
      state.extData = { ...state.extData };
      delete state.extData[STATE_KEY];
      delete state.extData["waterfox:workspace-node"];
      delete state.extData["waterfox:workspace-query-projected"];
    }
    if (state.attributes) {
      state.attributes = { ...state.attributes };
      delete state.attributes["data-workspace-query-projected"];
    }
  },

  refresh(tab) {
    const group = this._tabs.get(tab);
    if (group) {
      this._sync(group);
    }
  },

  _sync(group) {
    if (this._syncing || !group.owner?.linkedBrowser) {
      return;
    }
    this._syncing = true;
    try {
      const owner = group.owner;
      for (const tab of group.entries) {
        if (!tab.isConnected || tab.closing) {
          continue;
        }
        const browser = tab.documentGlobal.gBrowser;
        tab.toggleAttribute("waterfox-linked-tab", group.entries.size > 1);
        tab.toggleAttribute("waterfox-linked-active", tab == owner);
        if (tab != owner) {
          for (const attribute of PAGE_ATTRIBUTES) {
            if (owner.hasAttribute(attribute)) {
              tab.setAttribute(attribute, owner.getAttribute(attribute));
            } else {
              tab.removeAttribute(attribute);
            }
          }
          tab.muteReason = owner.muteReason;
          browser.setTabTitle(tab);
          browser._tabAttrModified(tab, PAGE_ATTRIBUTES);
        }
        this._updatePlaceholder(tab, owner);
      }
    } finally {
      this._syncing = false;
    }
  },

  _updatePlaceholder(tab, owner) {
    if (!tab?.linkedPanel) {
      return;
    }
    const browser = tab.linkedBrowser;
    if (!browser?.isConnected) {
      return;
    }
    const stack = browser.parentNode;
    let placeholder = stack.querySelector(".linked-tab-placeholder");
    if (tab == owner) {
      placeholder?.remove();
      return;
    }
    const doc = tab.ownerDocument;
    if (!placeholder) {
      placeholder = doc.createElementNS("http://www.w3.org/1999/xhtml", "div");
      placeholder.className = "linked-tab-placeholder";
      for (const className of ["linked-tab-placeholder-title", "linked-tab-placeholder-url", "linked-tab-placeholder-message"]) {
        const item = doc.createElementNS("http://www.w3.org/1999/xhtml", "p");
        item.className = className;
        placeholder.append(item);
      }
      const activate = doc.createElementNS("http://www.w3.org/1999/xhtml", "button");
      doc.l10n.setAttributes(activate, "linked-tab-activate-here");
      activate.addEventListener("click", () => {
        if (this.activate(tab)) {
          tab.documentGlobal.gBrowser.selectedTab = tab;
        }
      });
      placeholder.append(activate);
      stack.append(placeholder);
    }
    const pageTitle = owner.hasAttribute("waterfox-custom-title")
      ? owner.linkedBrowser.contentTitle || owner.linkedBrowser.currentURI.spec
      : owner.label;
    placeholder.querySelector(".linked-tab-placeholder-title").textContent = pageTitle;
    placeholder.querySelector(".linked-tab-placeholder-url").textContent = owner.linkedBrowser.currentURI.spec;
    doc.l10n.setAttributes(placeholder.querySelector(".linked-tab-placeholder-message"), "linked-tab-active-elsewhere", {
      window: owner.documentGlobal.document.title,
    });
  },
};
