/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const PREF_ENABLED = "browser.tabs.verticalTabs.tree.enabled";
const PREF_AUTO_ATTACH = "browser.tabs.verticalTabs.tree.autoAttach";
const PREF_AUTO_ATTACH_OPENED_WITH_OWNER =
  "browser.tabs.verticalTabs.tree.autoAttach.openedWithOwner";
const PREF_AUTO_ATTACH_NEW_TAB_COMMAND =
  "browser.tabs.verticalTabs.tree.autoAttach.newTabCommand";
const PREF_AUTO_ATTACH_CONTEXT_NEW_TAB =
  "browser.tabs.verticalTabs.tree.autoAttach.contextNewTab";
const PREF_AUTO_ATTACH_DUPLICATED =
  "browser.tabs.verticalTabs.tree.autoAttach.duplicated";
const PREF_AUTO_ATTACH_SAME_SITE_ORPHAN =
  "browser.tabs.verticalTabs.tree.autoAttach.sameSiteOrphan";
const PREF_AUTO_ATTACH_OPENED_FROM_EXTERNAL =
  "browser.tabs.verticalTabs.tree.autoAttach.openedFromExternal";
const PREF_AUTO_ATTACH_OTHER =
  "browser.tabs.verticalTabs.tree.autoAttach.other";
const PREF_AUTO_EXPAND_ON_ATTACH =
  "browser.tabs.verticalTabs.tree.autoExpand.onAttach";
const PREF_CLOSE_PARENT_BEHAVIOR =
  "browser.tabs.verticalTabs.tree.closeParentBehavior";
const PREF_CLOSE_PARENT_BEHAVIOR_COLLAPSED =
  "browser.tabs.verticalTabs.tree.closeParentBehavior.collapsed";
const PREF_MAX_DEPTH = "browser.tabs.verticalTabs.tree.maxDepth";
const PREF_SUCCESSOR_CONTROL =
  "browser.tabs.verticalTabs.tree.successorControl";
const PREF_AUTO_GROUP_PINNED_OPENER =
  "browser.tabs.verticalTabs.tree.autoGroup.pinnedOpener";

const TAB_COLORS = Object.freeze([
  "red",
  "orange",
  "yellow",
  "green",
  "cyan",
  "blue",
  "purple",
  "pink",
  "gray",
]);

function normalizeTabColor(color) {
  if (color == null || color === "") {
    return null;
  }
  const normalized = String(color).trim().toLowerCase();
  if (!normalized || normalized === "none" || normalized === "clear") {
    return null;
  }
  return TAB_COLORS.includes(normalized) ? normalized : undefined;
}

function getBoolPref(name, fallback) {
  try {
    return Services.prefs.getBoolPref(name, fallback);
  } catch (error) {
    return fallback;
  }
}

function getIntPref(name, fallback) {
  try {
    return Services.prefs.getIntPref(name, fallback);
  } catch (error) {
    return fallback;
  }
}

function clampIndex(index, length) {
  if (!Number.isFinite(index)) {
    return length;
  }
  if (index < 0) {
    return 0;
  }
  if (index > length) {
    return length;
  }
  return index;
}

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  TabIsolation: "resource:///modules/TabIsolation.sys.mjs",
  TreeTabsGroups: "resource:///modules/TreeTabsGroups.sys.mjs",
  TreeTabsStore: "resource:///modules/TreeTabsStore.sys.mjs",
  TreeTabsUI: "resource:///modules/TreeTabsUI.sys.mjs",
});

function withFinalTreeRender(window, callback) {
  if (typeof window?.document?.getElementById == "function") {
    let treeTabsUI;
    try {
      treeTabsUI = lazy.TreeTabsUI;
    } catch {}
    if (treeTabsUI) {
      return treeTabsUI.withFinalTreeRender(window, callback);
    }
  }
  return callback();
}

export const TreeTabsService = {
  _windowStates: new Map(),
  _explicitCloseTabs: new WeakSet(),
  _focusedBranches: new WeakMap(),
  _enabledCache: undefined,
  _enabledPrefsRef: null,
  _enabledObserverInstalled: false,

  get enabled() {
    return this._isEnabled();
  },

  isActive(window) {
    return this._isEnabled() && this._isVerticalMode(window);
  },

  init(window) {
    if (!window) {
      return;
    }
    const state = this._getWindowState(window, { create: true });
    this._reconcile(state, window);
  },

  uninit(window) {
    if (!window) {
      return;
    }
    this._focusedBranches.delete(window);
    this._windowStates.delete(window);
  },

  getParent(tab) {
    if (!this._isEnabled()) {
      return null;
    }
    const node = this._getNode(tab);
    return node?.parent ?? null;
  },

  getChildren(tab) {
    if (!this._isEnabled()) {
      return [];
    }
    const node = this._getNode(tab);
    return node ? node.children.slice() : [];
  },

  getDescendants(tab) {
    if (!this._isEnabled()) {
      return [];
    }
    const { state } = this._getStateForTab(tab);
    if (!state || !tab) {
      return [];
    }
    return this._getDescendantsFromState(state, tab);
  },

  getAncestors(tab) {
    if (!this._isEnabled()) {
      return [];
    }
    const { state } = this._getStateForTab(tab);
    if (!state || !tab) {
      return [];
    }
    return this._getAncestorsFromState(state, tab);
  },

  getLevel(tab) {
    if (!this._isEnabled()) {
      return 0;
    }
    const { state } = this._getStateForTab(tab);
    if (!state || !tab) {
      return 0;
    }
    return this._getLevelFromState(state, tab);
  },

  isCollapsed(tab) {
    if (!this._isEnabled()) {
      return false;
    }
    const node = this._getNode(tab);
    return Boolean(node?.collapsed);
  },

  isSticky(tab) {
    return this._isEnabled() && Boolean(this._getNode(tab)?.sticky);
  },

  getStickyTabs(window) {
    if (!this._isEnabled()) {
      return [];
    }
    const state = this._getWindowState(window);
    if (!state) {
      return [];
    }
    const sticky = [];
    for (const [tab, node] of state.nodes) {
      if (node?.sticky && tab && !tab.closing) {
        sticky.push(tab);
      }
    }
    return sticky;
  },

  setSticky(tab, sticky) {
    if (!this._isEnabled() || !tab) {
      return;
    }
    const node = this._getNode(tab, { create: true });
    sticky = !!sticky;
    if (!node || node.sticky == sticky) {
      return;
    }
    node.sticky = sticky;
    this._notify("tree-tabs-sticky-changed", { tab, sticky });
  },

  getTabColors() {
    return TAB_COLORS;
  },

  getTabColor(tab) {
    if (!this._isEnabled() || !tab) {
      return null;
    }
    return this._getNode(tab)?.color || null;
  },

  setTabColor(tab, color) {
    if (!this._isEnabled() || !tab) {
      return false;
    }
    const normalized = normalizeTabColor(color);
    if (normalized === undefined) {
      return false;
    }
    const node = this._getNode(tab, { create: true });
    if (!node) {
      return false;
    }
    if (node.color === normalized) {
      return true;
    }
    node.color = normalized;
    this._notify("tree-tabs-color-changed", { tab, color: normalized });
    return true;
  },

  getFocusedBranchRoot(window) {
    if (!this._isEnabled() || !window) {
      return null;
    }
    const root = this._focusedBranches.get(window) || null;
    if (!root) {
      return null;
    }
    const state = this._getWindowState(window);
    if (
      !state ||
      !state.nodes.has(root) ||
      root.closing ||
      root.pinned ||
      root.isConnected === false ||
      root.hidden ||
      root.hasAttribute?.("data-workspace-hidden")
    ) {
      this._focusedBranches.delete(window);
      this._notify("tree-tabs-focus-branch-changed", { window, root: null });
      return null;
    }
    return root;
  },

  focusBranch(tab) {
    if (!this._isEnabled() || !tab || tab.closing || tab.pinned) {
      return null;
    }
    const { state, window } = this._getStateForTab(tab, { create: true });
    if (!state || !window) {
      return null;
    }
    this._ensureNode(state, tab);
    withFinalTreeRender(window, () => {
      for (const ancestor of this._getAncestorsFromState(state, tab).reverse()) {
        if (this.isCollapsed(ancestor)) {
          this.expandSubtree(ancestor);
        }
      }
      if (this.isCollapsed(tab)) {
        this.expandSubtree(tab);
      }
    });
    const previous = this._focusedBranches.get(window) || null;
    this._focusedBranches.set(window, tab);
    if (previous !== tab) {
      this._notify("tree-tabs-focus-branch-changed", { window, root: tab });
    }
    return tab;
  },

  exitBranchFocus(window) {
    if (!window || !this._focusedBranches.has(window)) {
      return false;
    }
    this._focusedBranches.delete(window);
    this._notify("tree-tabs-focus-branch-changed", { window, root: null });
    return true;
  },

  transferBranchFocus(fromTab, toTab) {
    if (!this._isEnabled() || !fromTab || !toTab || fromTab === toTab) {
      return false;
    }
    if (toTab.closing || toTab.pinned) {
      return false;
    }
    const { state, window } = this._getStateForTab(fromTab);
    if (!state || !window || this._getWindowForTab(toTab) !== window) {
      return false;
    }
    if (this._focusedBranches.get(window) !== fromTab) {
      return false;
    }
    this._ensureNode(state, toTab);
    this._focusedBranches.set(window, toTab);
    this._notify("tree-tabs-focus-branch-changed", { window, root: toTab });
    return true;
  },

  isTabInFocusedBranch(tab) {
    if (!this._isEnabled() || !tab) {
      return true;
    }
    const { state, window } = this._getStateForTab(tab);
    const focusRoot = this.getFocusedBranchRoot(window);
    if (!focusRoot || !state) {
      return true;
    }
    if (tab.pinned || tab === focusRoot) {
      return true;
    }
    // Descendant check (walk up from tab).
    let cursor = state.nodes.get(tab)?.parent || null;
    let guard = state.nodes.size + 1;
    while (cursor && guard-- > 0) {
      if (cursor === focusRoot) {
        return true;
      }
      cursor = state.nodes.get(cursor)?.parent || null;
    }
    // Ancestor spine check (walk up from focusRoot so lineage context stays visible).
    cursor = state.nodes.get(focusRoot)?.parent || null;
    guard = state.nodes.size + 1;
    while (cursor && guard-- > 0) {
      if (cursor === tab) {
        return true;
      }
      cursor = state.nodes.get(cursor)?.parent || null;
    }
    return false;
  },

  isSubtreeCollapsed(tab) {
    if (!this._isEnabled()) {
      return false;
    }
    const { state } = this._getStateForTab(tab);
    if (!state || !tab) {
      return false;
    }
    let current = this._getNode(tab)?.parent;
    while (current) {
      const parentNode = state.nodes.get(current);
      if (!parentNode) {
        break;
      }
      if (parentNode.collapsed) {
        return true;
      }
      current = parentNode.parent;
    }
    return false;
  },

  getRootTabs(window) {
    if (!this._isEnabled()) {
      return [];
    }
    const state = this._getWindowState(window);
    return state ? state.roots.slice() : [];
  },

  getVisibleTabs(window) {
    if (!this._isEnabled()) {
      return [];
    }
    const state = this._getWindowState(window);
    if (!state) {
      return [];
    }
    const visible = [];
    const visit = (tab, ancestorCollapsed) => {
      const node = state.nodes.get(tab);
      if (!node) {
        return;
      }
      if (ancestorCollapsed) {
        return;
      }
      visible.push(tab);
      const nextAncestorCollapsed = node.collapsed;
      if (nextAncestorCollapsed) {
        return;
      }
      for (const child of node.children) {
        visit(child, nextAncestorCollapsed);
      }
    };

    for (const root of state.roots) {
      visit(root, false);
    }

    return visible;
  },

  attachTab(child, parent, options = {}) {
    if (!this._isEnabled()) {
      return false;
    }
    if (!child || !parent || child === parent) {
      return false;
    }
    if (
      parent.pinned ||
      child.pinned ||
      parent.closing ||
      child.closing ||
      parent.isConnected === false ||
      child.isConnected === false
    ) {
      return false;
    }
    const { state, window } = this._getStateForTab(child, { create: true });
    if (!state) {
      return false;
    }
    const parentWindow = this._getWindowForTab(parent);
    if (parentWindow && parentWindow !== window) {
      return false;
    }
    if (!lazy.TabIsolation.canShareTree(child, parent)) {
      return false;
    }
    if (this._isAncestor(state, child, parent)) {
      return false;
    }
    if (this._wouldExceedMaxDepth(state, parent, child)) {
      return false;
    }
    const childNode = this._ensureNode(state, child);
    const parentNode = this._ensureNode(state, parent);
    const previousParent = childNode.parent;
    const affectedSiblings = this._getAdjacentSiblings(state, child);

    if (previousParent) {
      const previousParentNode = state.nodes.get(previousParent);
      if (previousParentNode) {
        this._removeFromArray(previousParentNode.children, child);
      }
    } else {
      this._removeFromArray(state.roots, child);
    }

    childNode.parent = parent;

    const insertIndex = this._resolveInsertIndex(parentNode.children, options);
    parentNode.children.splice(insertIndex, 0, child);
    affectedSiblings.push(...this._getAdjacentSiblings(state, child));

    if (
      !options.suppressAutoExpand &&
      !window?.gBrowser?.tabContainer?.isQuietTabStrip &&
      getBoolPref(PREF_AUTO_EXPAND_ON_ATTACH, true)
    ) {
      this.expandSubtree(parent);
    }

    this._notify("tree-tabs-attached", {
      tab: child,
      parent,
      previousParent,
      affectedSiblings,
    });

    return true;
  },

  canAttachTab(
    child,
    parent,
    { ignoreSubtreeHeight = false, allowCrossWindow = false } = {}
  ) {
    if (!this._isEnabled() || !child || !parent || child === parent) {
      return false;
    }
    if (parent.pinned || child.pinned) {
      return false;
    }
    const { state, window } = this._getStateForTab(child);
    if (!state) {
      return false;
    }
    const parentWindow = this._getWindowForTab(parent);
    if (!allowCrossWindow && parentWindow && parentWindow !== window) {
      return false;
    }
    if (!lazy.TabIsolation.canShareTree(child, parent)) {
      return false;
    }
    if (!allowCrossWindow && this._isAncestor(state, child, parent)) {
      return false;
    }
    const maxDepth = getIntPref(PREF_MAX_DEPTH, -1);
    if (maxDepth >= 0) {
      const { state: parentState } = this._getStateForTab(parent);
      const parentLevel = parentState
        ? this._getLevelFromState(parentState, parent)
        : 0;
      const childHeight = ignoreSubtreeHeight
        ? 0
        : this._getSubtreeHeight(state, child);
      if (parentLevel + 1 + childHeight > maxDepth) {
        return false;
      }
    }
    return true;
  },

  canSwapParentToDescendant(parentTab, targetDescendant) {
    if (
      !this._isEnabled() ||
      !parentTab ||
      !targetDescendant ||
      parentTab === targetDescendant ||
      parentTab.pinned ||
      targetDescendant.pinned
    ) {
      return false;
    }
    const { state, window } = this._getStateForTab(parentTab);
    if (!state || this._getWindowForTab(targetDescendant) !== window) {
      return false;
    }
    if (!lazy.TabIsolation.canShareTree(parentTab, targetDescendant)) {
      return false;
    }
    if (!this._isAncestor(state, parentTab, targetDescendant)) {
      return false;
    }
    const maxDepth = getIntPref(PREF_MAX_DEPTH, -1);
    if (maxDepth >= 0) {
      // Promoting parentTab's children reduces targetDescendant's level by 1,
      // so attaching solo parentTab under it places parentTab at targetDescendant's
      // current level.
      const targetLevel = this._getLevelFromState(state, targetDescendant);
      if (targetLevel > maxDepth) {
        return false;
      }
    }
    return true;
  },

  moveSoloParentUnderDescendant(parentTab, targetDescendant, options = {}) {
    if (!this.canSwapParentToDescendant(parentTab, targetDescendant)) {
      return false;
    }
    const { state, window } = this._getStateForTab(parentTab);
    const parentNode = state?.nodes.get(parentTab);
    if (!parentNode) {
      return false;
    }
    this._promoteAllChildren(state, parentTab);
    parentNode.parent = null;
    parentNode.collapsed = false;
    const attached = this.attachTab(parentTab, targetDescendant, options);
    if (!attached) {
      if (!state.roots.includes(parentTab)) {
        this._addRoot(state, parentTab, state.roots.length);
      }
      this._notifyStructureChanged(window);
      return false;
    }
    this._notifyStructureChanged(window);
    return true;
  },

  detachTab(tab) {
    if (!this._isEnabled()) {
      return;
    }
    const { state } = this._getStateForTab(tab, { create: true });
    if (!state || !tab) {
      return;
    }
    const node = this._ensureNode(state, tab);
    const previousParent = node.parent;
    const affectedSiblings = this._getAdjacentSiblings(state, tab);

    if (previousParent) {
      const parentNode = state.nodes.get(previousParent);
      if (parentNode) {
        this._removeFromArray(parentNode.children, tab);
      }
    }

    node.parent = null;

    if (previousParent) {
      const rootAncestor = this._getRootAncestor(state, previousParent);
      const rootIndex = state.roots.indexOf(rootAncestor);
      const insertAfterRoot =
        rootIndex === -1 ? state.roots.length : rootIndex + 1;
      this._addRoot(state, tab, insertAfterRoot);
    } else if (!state.roots.includes(tab)) {
      this._addRoot(state, tab, state.roots.length);
    }

    if (previousParent) {
      affectedSiblings.push(...this._getAdjacentSiblings(state, tab));
      this._notify("tree-tabs-detached", {
        tab,
        previousParent,
        affectedSiblings,
      });
    }
  },

  detachAllChildren(tab, options = {}) {
    if (!this._isEnabled()) {
      return;
    }
    const { state } = this._getStateForTab(tab, { create: true });
    if (!state || !tab) {
      return;
    }
    const node = this._ensureNode(state, tab);
    const children = node.children.slice();

    const reparentTo = options.reparentTo || null;
    for (const child of children) {
      if (reparentTo) {
        this.attachTab(child, reparentTo, options);
      } else {
        this.detachTab(child);
      }
    }
  },

  moveTabSubtree(tab, newIndex) {
    if (!this._isEnabled()) {
      return;
    }
    const { state, window } = this._getStateForTab(tab);
    if (!state || !tab) {
      return;
    }
    const node = state.nodes.get(tab);
    const parent = node?.parent || null;
    const affectedSiblings = this._moveWithinContainer(state, tab, newIndex);
    const ancestors = [];
    let cursor = parent;
    while (cursor) {
      ancestors.push(cursor);
      cursor = state.nodes.get(cursor)?.parent || null;
    }
    this._notify("tree-tabs-structure-changed", {
      window,
      leafOnly: true,
      tab,
      previousParent: parent,
      ancestors,
      affectedSiblings,
    });
  },

  collapseSubtree(tab) {
    if (!this._isEnabled()) {
      return;
    }
    const node = this._getNode(tab, { create: true });
    if (!node || node.collapsed) {
      return;
    }
    node.collapsed = true;
    this._notify("tree-tabs-subtree-collapsed-changed", {
      tab,
      collapsed: true,
    });
  },

  expandSubtree(tab, options = {}) {
    if (!this._isEnabled()) {
      return;
    }
    const node = this._getNode(tab, { create: true });
    if (!node || !node.collapsed) {
      return;
    }
    node.collapsed = false;
    const window = this._getWindowForTab(tab);
    const quiet = Boolean(
      options?.quiet || window?.gBrowser?.tabContainer?.isQuietTabStrip
    );
    this._notify("tree-tabs-subtree-collapsed-changed", {
      tab,
      collapsed: false,
      ...(options?.bulk ? { bulk: true } : {}),
      ...(quiet ? { quiet: true } : {}),
    });
  },

  toggleCollapsed(tab) {
    if (!this._isEnabled()) {
      return;
    }
    if (this.isCollapsed(tab)) {
      this.expandSubtree(tab);
    } else {
      this.collapseSubtree(tab);
    }
  },

  // Apply a per-trigger positional placement mode:
  // 0 root (end), 1 first child, 2 last child, 3 next sibling, 4 last sibling,
  // 5 independent root right after the anchor's tree.
  _applyTriggerPlacement(state, tab, anchor, mode, window, attachOptions = {}) {
    if (mode === 0 || !anchor || anchor.pinned) {
      this.detachTab(tab);
      return;
    }
    if (mode === 1) {
      const attached = this.attachTab(tab, anchor, {
        ...attachOptions,
        index: 0,
      });
      if (attached === false) {
        this.detachTab(tab);
        const rootAncestor = this._getRootAncestor?.(state, anchor) || anchor;
        const rootIndex = state?.roots?.indexOf(rootAncestor) ?? -1;
        if (rootIndex !== -1 && typeof this.moveTabSubtree === "function") {
          const currentIndex = state.roots.indexOf(tab);
          let targetIndex = rootIndex + 1;
          if (currentIndex !== -1 && currentIndex < targetIndex) {
            targetIndex -= 1;
          }
          this.moveTabSubtree(tab, targetIndex);
        }
      }
      return;
    }
    if (mode === 2) {
      this.attachTab(tab, anchor, attachOptions);
      return;
    }
    if (mode === 3) {
      this._placeNextSibling(state, tab, anchor, window, attachOptions);
      return;
    }
    if (mode === 4) {
      const parent = state.nodes.get(anchor)?.parent || null;
      if (parent) {
        this.attachTab(tab, parent, attachOptions);
      } else {
        this.detachTab(tab);
      }
      return;
    }
    if (mode === 5) {
      this.detachTab(tab);
      const rootAncestor = this._getRootAncestor(state, anchor);
      const rootIndex = state.roots.indexOf(rootAncestor);
      if (rootIndex !== -1) {
        const currentIndex = state.roots.indexOf(tab);
        let targetIndex = rootIndex + 1;
        if (currentIndex !== -1 && currentIndex < targetIndex) {
          targetIndex -= 1;
        }
        this.moveTabSubtree(tab, targetIndex);
      }
      return;
    }
    this.detachTab(tab);
  },

  _resolveTriggerPolicy(info, window) {
    const opener = info.opener || info.openerTab || null;
    const current = info.currentTab || window?.gBrowser?.selectedTab || null;

    if (info.treePlacement === "root-end") {
      return { mode: 0, anchor: null };
    }
    if (info.treePlacement === "first-child") {
      const anchor = info.anchor || opener || current;
      if (anchor && !anchor.pinned) {
        return { mode: 1, anchor };
      }
      return { mode: 0, anchor: null };
    }
    if (info.treePlacement === "child") {
      const anchor = info.anchor || opener || current;
      if (anchor && !anchor.pinned) {
        return { mode: 2, anchor };
      }
      return { mode: 0, anchor: null };
    }
    if (info.treePlacement === "next-sibling") {
      const anchor = info.anchor || info.nextSiblingOf || opener || current;
      if (anchor && !anchor.pinned) {
        return { mode: 3, anchor };
      }
      return { mode: 0, anchor: null };
    }

    if (info.duplicate && opener) {
      const mode = getIntPref(PREF_AUTO_ATTACH_DUPLICATED, -1);
      return mode >= 0
        ? { mode, anchor: opener }
        : { mode: 3, anchor: opener };
    }
    if (info.nextSiblingOf) {
      const mode = getIntPref(PREF_AUTO_ATTACH_CONTEXT_NEW_TAB, -1);
      return mode >= 0
        ? { mode, anchor: info.nextSiblingOf }
        : { mode: 3, anchor: info.nextSiblingOf };
    }
    if (info.fromExternal) {
      const mode = getIntPref(PREF_AUTO_ATTACH_OPENED_FROM_EXTERNAL, -1);
      if (mode >= 0) {
        return { mode, anchor: current };
      }
      return null;
    }
    if (opener && !opener.pinned) {
      const mode = getIntPref(PREF_AUTO_ATTACH_OPENED_WITH_OWNER, -1);
      if (mode >= 0) {
        return { mode, anchor: opener };
      }
      return null;
    }
    const isNewTabCommand =
      !opener &&
      !info.fromExternal &&
      !info.bulk &&
      (!info.url ||
        info.url === "about:newtab" ||
        info.url === "about:home" ||
        info.url === "about:blank");
    if (isNewTabCommand) {
      const mode = getIntPref(PREF_AUTO_ATTACH_NEW_TAB_COMMAND, -1);
      if (mode >= 0) {
        return { mode, anchor: current };
      }
      return null;
    }
    if (!opener) {
      const sameSiteBase = this._getSameSiteBase(info, window);
      if (sameSiteBase) {
        const mode = getIntPref(PREF_AUTO_ATTACH_SAME_SITE_ORPHAN, -1);
        if (mode >= 0) {
          return { mode, anchor: sameSiteBase };
        }
        return null;
      }
      if (!info.bulk) {
        const mode = getIntPref(PREF_AUTO_ATTACH_OTHER, -1);
        if (mode >= 0) {
          return { mode, anchor: current };
        }
      }
    }
    return null;
  },

  getTriggerStripAnchor(opener, currentTab, info = {}) {
    const window = this._getWindowForTab(opener || currentTab);
    if (!this.isActive(window)) {
      return null;
    }
    const resolved = this._resolveTriggerPolicy(
      { ...info, opener, currentTab },
      window
    );
    if (!resolved) {
      return undefined;
    }
    const { mode, anchor } = resolved;
    if (mode === 0 || !anchor || anchor.pinned) {
      return null;
    }
    const { state } = this._getStateForTab(anchor);
    if (mode === 1 || mode === 2) {
      const exceedsDepth = Boolean(
        state && this._wouldExceedMaxDepth?.(state, anchor, info.tab || null)
      );
      const cannotShare = Boolean(
        typeof lazy !== "undefined" &&
          lazy.TabIsolation?.canShareTree &&
          (info.tab
            ? !lazy.TabIsolation.canShareTree(info.tab, anchor)
            : info.userContextId !== undefined &&
              anchor.userContextId !== undefined &&
              Number(info.userContextId || 0) !==
                Number(anchor.userContextId || 0) &&
              !lazy.TabIsolation.canShareTree(
                {
                  userContextId: Number(info.userContextId || 0),
                  getAttribute: () => null,
                },
                anchor
              ))
      );
      if (exceedsDepth || cannotShare) {
        const rootAncestor =
          (state && this._getRootAncestor?.(state, anchor)) || anchor;
        return this.getSubtreeEndAnchor(rootAncestor);
      }
    }
    if (mode === 1) {
      return anchor;
    }
    if (mode === 2 || mode === 3) {
      return this.getSubtreeEndAnchor(anchor);
    }
    if (mode === 4) {
      const parent = this.getParent(anchor);
      return parent ? this.getSubtreeEndAnchor(parent) : null;
    }
    if (mode === 5) {
      const { state } = this._getStateForTab(anchor);
      const rootAncestor = state
        ? this._getRootAncestor(state, anchor)
        : anchor;
      return this.getSubtreeEndAnchor(rootAncestor);
    }
    return null;
  },

  onTabOpened(tab, info = {}) {
    if (!this._isEnabled()) {
      return;
    }
    const { state, window } = this._getStateForTab(tab, { create: true });
    if (!state || !tab) {
      return;
    }
    this._ensureNode(state, tab);

    if (!this.isActive(window)) {
      return;
    }

    const quietAttach = Boolean(
      info.quiet ||
        info.suppressAutoExpand ||
        window?.gBrowser?.tabContainer?.isQuietTabStrip
    );
    const quietAttachOpts = quietAttach ? { suppressAutoExpand: true } : {};

    const effectiveInfo = {
      ...info,
      opener: info.opener || info.openerTab || tab.openerTab,
    };
    const triggerPolicy = this._resolveTriggerPolicy(effectiveInfo, window);
    if (triggerPolicy) {
      this._applyTriggerPlacement(
        state,
        tab,
        triggerPolicy.anchor,
        triggerPolicy.mode,
        window,
        quietAttachOpts
      );
      return;
    }

    const autoAttach = getIntPref(PREF_AUTO_ATTACH, 1);

    if (autoAttach === 0) {
      this.detachTab(tab);
      return;
    }

    if (autoAttach === 1) {
      const opener = info.opener || info.openerTab || tab.openerTab;
      if (opener && !opener.pinned) {
        let options = { ...quietAttachOpts };
        if (info.insertAfter) {
          options.insertAfter = info.insertAfter;
        } else {
          // Preserve strip position, so a duplicate stays directly after its
          // opener.
          const anchor = this._getChildAnchorByPosition(state, opener, tab);
          if (anchor !== undefined) {
            if (anchor) {
              options.insertAfter = anchor;
            } else {
              options.index = 0;
            }
          }
        }
        this.attachTab(tab, opener, options);
        return;
      }
      if (opener?.pinned && getBoolPref(PREF_AUTO_GROUP_PINNED_OPENER, true)) {
        const openerGuid = lazy.TreeTabsStore.getTabGuid(opener, {
          create: true,
        });
        const existingGroup = lazy.TreeTabsGroups.findGroupTabForOpener(
          window,
          openerGuid
        );
        if (existingGroup) {
          this.attachTab(tab, existingGroup, quietAttachOpts);
          return;
        }
        const relatedTabs = Array.from(window.gBrowser.tabs).filter(
          candidate =>
            candidate !== tab &&
            !candidate.pinned &&
            !candidate.closing &&
            candidate.openerTab === opener &&
            !lazy.TreeTabsGroups.isGroupTab(candidate)
        );
        if (relatedTabs.length) {
          lazy.TreeTabsGroups.groupTabs(window, [...relatedTabs, tab], {
            automaticTitle: true,
            openerGuid,
            origin: "auto",
          });
          return;
        }
      }
      const sameSiteBase = this._getSameSiteBase(info, window);
      if (sameSiteBase) {
        // An openerless tab on the same site as the current tab reads as
        // opened from it, so it becomes its last child.
        this.attachTab(tab, sameSiteBase, quietAttachOpts);
        return;
      }
      this.detachTab(tab);
      return;
    }

    if (autoAttach === 2) {
      const current =
        info.currentTab || tab.documentGlobal?.gBrowser?.selectedTab;
      if (current) {
        const parent = this.getParent(current);
        if (parent) {
          this.attachTab(tab, parent, {
            ...quietAttachOpts,
            insertAfter: current,
          });
        } else {
          const { state: currentState } = this._getStateForTab(current, {
            create: true,
          });
          const index = currentState?.roots.indexOf(current);
          if (currentState && index !== undefined && index !== -1) {
            this._addRoot(currentState, tab, index + 1);
          } else {
            this.detachTab(tab);
          }
        }
        return;
      }
      this.detachTab(tab);
      return;
    }

    this.detachTab(tab);
  },

  // The tab after which a new tab should be inserted so its strip position
  // matches where onTabOpened will attach it (the end of the subtree).
  // Returns null when the default Firefox placement should apply.
  getNewTabAnchor(opener, currentTab, info = {}) {
    if (!this.isActive(this._getWindowForTab(opener || currentTab))) {
      return null;
    }
    const triggerAnchor = this.getTriggerStripAnchor(opener, currentTab, info);
    if (triggerAnchor !== undefined) {
      return triggerAnchor;
    }
    const autoAttach = getIntPref(PREF_AUTO_ATTACH, 1);
    let base = null;
    let useLocalContiguous = false;
    if (autoAttach === 1) {
      base = opener && !opener.pinned ? opener : null;
      if (base) {
        useLocalContiguous = true;
      } else if (!opener) {
        base = this._getSameSiteBase(
          { ...info, currentTab },
          this._getWindowForTab(currentTab)
        );
      }
    } else if (autoAttach === 2) {
      base = currentTab && !currentTab.pinned ? currentTab : null;
    }
    if (!base) {
      return null;
    }
    const { state } = this._getStateForTab(base);
    if (!state) {
      return null;
    }
    // If the attach is going to be refused, leave the placement alone too.
    if (this._wouldExceedMaxDepth(state, base, null)) {
      return null;
    }
    return useLocalContiguous
      ? this.getLocalSubtreeEndAnchor(base)
      : this.getSubtreeEndAnchor(base);
  },

  // A tab opened from a pinned tab stays a root but is grouped at the top of
  // the normal area: after the subtree of the last tab opened from the same
  // pinned tab, or right after the pinned block.
  getPinnedOpenerAnchor(opener, lastRelatedTab, window) {
    const tabs = window?.gBrowser?.tabs;
    if (
      !this.isActive(window) ||
      !opener?.pinned ||
      opener.closing ||
      opener.documentGlobal != window ||
      !tabs?.includes(opener)
    ) {
      return null;
    }
    if (
      getIntPref(PREF_AUTO_ATTACH, 1) === 1 &&
      getBoolPref(PREF_AUTO_GROUP_PINNED_OPENER, true)
    ) {
      const group = lazy.TreeTabsGroups.findGroupTabForOpener(
        window,
        lazy.TreeTabsStore.getTabGuid(opener)
      );
      if (group) {
        return this.getSubtreeEndAnchor(group);
      }
    }
    if (
      lastRelatedTab &&
      !lastRelatedTab.pinned &&
      !lastRelatedTab.closing &&
      lastRelatedTab.documentGlobal == window &&
      tabs.includes(lastRelatedTab)
    ) {
      return this.getSubtreeEndAnchor(lastRelatedTab);
    }
    let relatedAnchor = null;
    let lastPinned = null;
    for (const tab of tabs) {
      if (tab.pinned) {
        lastPinned = tab;
      } else if (
        !tab.closing &&
        tab.openerTab === opener &&
        !this.getParent(tab)
      ) {
        relatedAnchor = this.getSubtreeEndAnchor(tab);
      }
    }
    return relatedAnchor || lastPinned;
  },

  // The active tab counts as the opener of an openerless tab pointed at the
  // same site, mirroring how such tabs are usually opened from it.
  _getSameSiteBase(info, window) {
    if (info.fromExternal || info.bulk || !info.url) {
      return null;
    }
    const current = info.currentTab || window?.gBrowser?.selectedTab || null;
    if (!current || current.pinned || current.closing) {
      return null;
    }
    const currentSpec = current.linkedBrowser?.currentURI?.spec;
    if (!currentSpec || info.url === currentSpec) {
      return null;
    }
    const siteMatcher = /^(?!chrome:\/\/)\w+:\/\/([^/]+)(?:$|\/)/i;
    const newSite = info.url.match(siteMatcher);
    const currentSite = currentSpec.match(siteMatcher);
    if (!newSite || !currentSite || newSite[1] !== currentSite[1]) {
      return null;
    }
    return current;
  },

  // The last tab of the subtree in strip order, skipping closing tabs and
  // hidden ones so insertions land before trailing hidden tabs.
  getSubtreeEndAnchor(base) {
    if (!base || !this.isActive(this._getWindowForTab(base))) {
      return null;
    }
    const { state } = this._getStateForTab(base);
    if (!state) {
      return null;
    }
    let anchor = base;
    for (const descendant of this._getDescendantsFromState(state, base)) {
      if (descendant.closing || descendant.hidden) {
        continue;
      }
      if (descendant._tPos > anchor._tPos) {
        anchor = descendant;
      }
    }
    return anchor;
  },

  // The last physical descendant in `base`'s local contiguous subtree run.
  // Counts folded descendants, split-view panes, and grouped descendants,
  // skips closing / natively-hidden / inactive-workspace tabs, and stops
  // before the first unrelated tab so a previously separated descendant cannot
  // pull newly opened children across an existing gap.
  getLocalSubtreeEndAnchor(base) {
    const window = this._getWindowForTab(base);
    if (!base || !this.isActive(window)) {
      return null;
    }
    const { state } = this._getStateForTab(base);
    if (!state) {
      return null;
    }
    const tabs = window?.gBrowser?.tabs;
    const baseEnd = base.splitview?.tabs?.at(-1) || base;
    if (!tabs || !Number.isInteger(baseEnd._tPos)) {
      return this.getSubtreeEndAnchor(base);
    }
    const descendants = this._getDescendantsFromState(state, base);
    if (!descendants.length) {
      return base;
    }
    const descendantSet = new Set(descendants);
    let anchor = base;
    for (let i = baseEnd._tPos + 1; i < tabs.length; i += 1) {
      const candidate = tabs[i];
      if (
        !candidate ||
        candidate.closing ||
        candidate.hidden ||
        candidate.hasAttribute?.("data-workspace-hidden")
      ) {
        continue;
      }
      const logical = candidate.splitview?.tabs?.[0] || candidate;
      if (!descendantSet.has(logical)) {
        break;
      }
      const endTab = candidate.splitview?.tabs?.at(-1) || candidate;
      anchor = logical;
      if (Number.isInteger(endTab._tPos) && endTab._tPos > i) {
        i = endTab._tPos;
      }
    }
    return anchor;
  },

  // True when at least one live descendant of `base` sits physically outside
  // `base`'s contiguous local run (either before `base` or past an unrelated
  // visible tab in the same workspace).
  hasSeparatedDescendants(base) {
    const window = this._getWindowForTab(base);
    if (!base || !this.isActive(window)) {
      return false;
    }
    const { state } = this._getStateForTab(base);
    const tabs = window?.gBrowser?.tabs;
    if (!state || !tabs || !Number.isInteger(base._tPos)) {
      return false;
    }
    const liveDescendants = this._getDescendantsFromState(state, base).filter(
      desc =>
        desc &&
        !desc.closing &&
        !desc.hidden &&
        !desc.hasAttribute?.("data-workspace-hidden") &&
        Number.isInteger(desc._tPos)
    );
    if (!liveDescendants.length) {
      return false;
    }
    const descendantSet = new Set(liveDescendants);
    const seen = new Set();
    const baseEnd = base.splitview?.tabs?.at(-1) || base;
    for (let i = baseEnd._tPos + 1; i < tabs.length; i += 1) {
      const candidate = tabs[i];
      if (
        !candidate ||
        candidate.closing ||
        candidate.hidden ||
        candidate.hasAttribute?.("data-workspace-hidden")
      ) {
        continue;
      }
      const logical = candidate.splitview?.tabs?.[0] || candidate;
      if (!descendantSet.has(logical)) {
        break;
      }
      seen.add(logical);
      const endTab = candidate.splitview?.tabs?.at(-1) || candidate;
      if (Number.isInteger(endTab._tPos) && endTab._tPos > i) {
        i = endTab._tPos;
      }
    }
    return seen.size < liveDescendants.length;
  },

  // Gather any physically separated descendants of `base` directly back under
  // `base` in tree pre-order without waking unloaded tabs or destroying group
  // membership (blocking contiguous groups unwrap in place).
  reuniteSubtree(base) {
    const window = this._getWindowForTab(base);
    const gBrowser = window?.gBrowser;
    if (!base || !gBrowser || !this.isActive(window)) {
      return { moved: 0, reunited: false };
    }
    const { state } = this._getStateForTab(base);
    if (!state) {
      return { moved: 0, reunited: false };
    }
    const descendants = this._getDescendantsFromState(state, base).filter(
      desc =>
        desc &&
        !desc.closing &&
        !desc.pinned &&
        !desc.hidden &&
        !desc.hasAttribute?.("data-workspace-hidden")
    );
    if (!descendants.length || !this.hasSeparatedDescendants(base)) {
      return { moved: 0, reunited: false };
    }
    const baseGroup =
      base.group && !base.group.noncontiguous ? base.group : null;
    const elements = [];
    const seenEl = new Set();
    for (const desc of descendants) {
      const descGroup =
        desc.group && !desc.group.noncontiguous ? desc.group : null;
      if (descGroup && descGroup !== baseGroup) {
        descGroup.noncontiguous = true;
      }
      const el = desc.splitview || desc;
      if (!seenEl.has(el)) {
        seenEl.add(el);
        elements.push(el);
      }
    }
    const anchor = base.splitview || base;
    let useOuterGroupAnchor = false;
    if (baseGroup) {
      const anchorEnd = base.splitview?.tabs?.at(-1) || base;
      const nextAfterAnchor =
        Number.isInteger(anchorEnd._tPos)
          ? gBrowser.tabs[anchorEnd._tPos + 1]
          : null;
      const anyForeignDescendant = descendants.some(
        desc => desc.group !== baseGroup
      );
      if (anyForeignDescendant) {
        if (nextAfterAnchor?.group === baseGroup) {
          baseGroup.noncontiguous = true;
        } else if (!baseGroup.noncontiguous) {
          useOuterGroupAnchor = true;
        }
      }
    }
    const movedBefore = descendants.map(desc => desc._tPos);
    const runMove = () => {
      if (typeof gBrowser.moveTabsAfter != "function") {
        return;
      }
      if (useOuterGroupAnchor && baseGroup) {
        const sameGroupElements = elements.filter(
          el => (el.tabs?.[0] || el).group === baseGroup
        );
        const outsideGroupElements = elements.filter(
          el => (el.tabs?.[0] || el).group !== baseGroup
        );
        if (sameGroupElements.length) {
          gBrowser.moveTabsAfter(sameGroupElements, anchor);
        }
        if (outsideGroupElements.length) {
          gBrowser.moveTabsAfter(outsideGroupElements, baseGroup);
        }
      } else {
        gBrowser.moveTabsAfter(elements, anchor);
      }
    };
    const dnd = window.TreeTabsDnD;
    if (dnd?.withSuppressedMoveFixup) {
      dnd.withSuppressedMoveFixup(runMove);
    } else {
      runMove();
    }
    this.syncTabOrder(window);
    let moved = 0;
    for (let i = 0; i < descendants.length; i += 1) {
      if (descendants[i]._tPos !== movedBefore[i]) {
        moved += 1;
      }
    }
    if (moved > 0) {
      this._notifyStructureChanged(window);
    }
    return { moved, reunited: moved > 0 };
  },

  // Tree-aware pick for the tab to select when the active tab goes away:
  // the first surviving child, then the next sibling, then the visually
  // previous tab, so selection stays inside the tree while it has members.
  // A pinned tab hands off to another pinned tab.
  getSuccessor(tab, excludeTabs = new Set()) {
    if (
      !this.isActive(this._getWindowForTab(tab)) ||
      !getBoolPref(PREF_SUCCESSOR_CONTROL, true)
    ) {
      return null;
    }
    const { state, window } = this._getStateForTab(tab);
    if (!state || !tab) {
      return null;
    }
    const tabs = window?.gBrowser?.tabs;
    if (!tabs) {
      return null;
    }
    const acceptable = candidate =>
      candidate &&
      candidate !== tab &&
      !candidate.closing &&
      !candidate.hidden &&
      !candidate.hasAttribute?.("data-tab-separator") &&
      !excludeTabs.has(candidate);

    if (tab.pinned) {
      const pinned = Array.from(tabs).filter(other => other.pinned);
      const index = pinned.indexOf(tab);
      for (let i = index + 1; i < pinned.length; i += 1) {
        if (acceptable(pinned[i])) {
          return pinned[i];
        }
      }
      for (let i = index - 1; i >= 0; i -= 1) {
        if (acceptable(pinned[i])) {
          return pinned[i];
        }
      }
      return null;
    }

    const node = state.nodes.get(tab);
    if (!node) {
      return null;
    }

    if (this._getEffectiveCloseBehavior(node, window) !== 2) {
      for (const child of node.children) {
        if (acceptable(child)) {
          return child;
        }
      }
    }

    const siblings = node.parent
      ? state.nodes.get(node.parent)?.children || []
      : state.roots;
    for (let i = siblings.indexOf(tab) + 1; i < siblings.length; i += 1) {
      if (acceptable(siblings[i])) {
        return siblings[i];
      }
    }

    const visible = this.getVisibleTabs(window);
    for (let i = visible.indexOf(tab) - 1; i >= 0; i -= 1) {
      if (acceptable(visible[i])) {
        return visible[i];
      }
    }
    return null;
  },

  getTabsClosingWith(tab, info = {}) {
    if (tab?._closingNativeGroup || this._explicitCloseTabs.has(tab)) {
      return [tab];
    }
    if (!this._isEnabled()) {
      return [tab].filter(Boolean);
    }
    const { state, window } = this._getStateForTab(tab);
    const node = state?.nodes.get(tab);
    if (!node) {
      return [tab].filter(Boolean);
    }
    const behavior = this._getEffectiveCloseBehavior(
      node,
      window,
      info.isUserTriggered !== false
    );
    return behavior === 2
      ? [tab, ...this._getDescendantsFromState(state, tab)]
      : [tab];
  },

  onTabClosed(tab, info = {}) {
    if (!this._isEnabled()) {
      return [];
    }
    const { state, window } = this._getStateForTab(tab);
    if (!state || !tab) {
      return [];
    }
    const node = state.nodes.get(tab);
    if (!node) {
      return [];
    }

    let behavior;
    if (
      info.adopted ||
      tab._closingNativeGroup ||
      this._explicitCloseTabs.has(tab)
    ) {
      // Adoption and explicit close sets preserve surviving children instead
      // of applying another close or replacement-group policy.
      behavior = 1;
    } else {
      behavior = this._getEffectiveCloseBehavior(
        node,
        window,
        info.isUserTriggered !== false
      );
    }
    const wasFocusedRoot = this._focusedBranches.get(window) === tab;
    const promotedFocusCandidate =
      wasFocusedRoot &&
      behavior === 0 &&
      node.children.length > 0 &&
      !(node.parent && this._isLastChild(state, tab))
        ? node.children.find(child => !child.closing && !child.pinned) || null
        : null;
    if (behavior === 2) {
      const descendants = this._getDescendantsFromState(state, tab);
      this._detachChildrenToRoots(state, tab);
      this._removeNode(state, tab);
      if (wasFocusedRoot) {
        this._focusedBranches.delete(window);
        this._notify("tree-tabs-focus-branch-changed", { window, root: null });
      }
      this._notifyStructureChanged(window);
      if (descendants.length) {
        this._notify("tree-tabs-close-requested", {
          window,
          tabs: descendants,
          baseTab: tab,
        });
      }
      return descendants;
    }

    if (behavior === 4) {
      // Native multi-close marks its whole set before removing the first
      // member. A later member still has a live node at this point.
      const children = node.children.filter(
        child =>
          !child.closing &&
          !(tab._closedInMultiselection && child._closedInMultiselection)
      );
      const replacedParentCount =
        lazy.TreeTabsGroups.getReplacedParentCount(tab);
      if (children.length > 1 && replacedParentCount < 1) {
        const siblings = node.parent
          ? state.nodes.get(node.parent)?.children || []
          : state.roots;
        const siblingIndex = siblings.indexOf(tab);
        const payload = {
          window,
          title: tab.label,
          parent: node.parent,
          children,
          insertBefore: siblings[siblingIndex + 1] || null,
          insertAfter: siblings[siblingIndex - 1] || null,
          siblingIndex,
          replacedParentCount: replacedParentCount + 1,
          transferBranchFocus: wasFocusedRoot,
        };
        this._promoteAllChildren(state, tab);
        this._removeNode(state, tab);
        if (wasFocusedRoot) {
          this._focusedBranches.delete(window);
          this._notify("tree-tabs-focus-branch-changed", {
            window,
            root: null,
          });
        }
        this._notifyStructureChanged(window);
        this._notify("tree-tabs-group-replace-requested", payload);
        return [];
      }
      behavior = node.parent ? 1 : 0;
    }

    const hadChildren = node.children.length > 0;
    const previousParent = node.parent || null;
    let ancestors = null;
    let affectedSiblings = null;
    if (!hadChildren) {
      ancestors = [];
      let cursor = previousParent;
      while (cursor) {
        ancestors.push(cursor);
        cursor = state.nodes.get(cursor)?.parent || null;
      }
      const siblings = previousParent
        ? state.nodes.get(previousParent)?.children
        : state.roots;
      const siblingIndex = siblings ? siblings.indexOf(tab) : -1;
      affectedSiblings = [
        siblingIndex > 0 ? siblings[siblingIndex - 1] : null,
        siblingIndex >= 0 && siblingIndex + 1 < siblings.length
          ? siblings[siblingIndex + 1]
          : null,
      ].filter(Boolean);
    }

    if (hadChildren) {
      switch (behavior) {
        case 0:
          // A parent closed as the last child leaves no following sibling to
          // absorb the tree shape, so all children join the grandparent.
          if (node.parent && this._isLastChild(state, tab)) {
            this._promoteAllChildren(state, tab);
          } else {
            this._promoteFirstChild(state, tab);
          }
          break;
        case 1:
          this._promoteAllChildren(state, tab);
          break;
        case 3:
          this._detachChildrenToRoots(state, tab);
          break;
        default:
          this._promoteAllChildren(state, tab);
          break;
      }
    }

    this._removeNode(state, tab);
    if (wasFocusedRoot) {
      if (promotedFocusCandidate && state.nodes.has(promotedFocusCandidate)) {
        this._focusedBranches.set(window, promotedFocusCandidate);
        this._notify("tree-tabs-focus-branch-changed", {
          window,
          root: promotedFocusCandidate,
        });
      } else {
        this._focusedBranches.delete(window);
        this._notify("tree-tabs-focus-branch-changed", { window, root: null });
      }
    }
    if (!hadChildren) {
      this._notify("tree-tabs-structure-changed", {
        window,
        leafOnly: true,
        tab,
        previousParent,
        ancestors,
        affectedSiblings,
      });
    } else {
      this._notifyStructureChanged(window);
    }
    return [];
  },

  onTabMoved(tab, info = {}) {
    if (!this._isEnabled()) {
      return;
    }
    const { state, window } = this._getStateForTab(tab);
    if (!state || !tab) {
      return;
    }

    if (info.detachChildren) {
      this._promoteFirstChild(state, tab);
    }

    let newIndex = info.newIndex;
    if (!Number.isFinite(newIndex)) {
      newIndex = this._getVisualSiblingIndex(state, tab);
    }

    if (Number.isFinite(newIndex)) {
      this._moveWithinContainer(state, tab, newIndex);
    }

    this._notifyStructureChanged(window);
  },

  snapshotSubtree(tab) {
    if (!this._isEnabled()) {
      return null;
    }
    const { state } = this._getStateForTab(tab);
    return state && tab ? this._snapshotSubtree(state, tab) : null;
  },

  syncTabOrder(window) {
    const state = this._getWindowState(window);
    if (!this._isEnabled() || !state) {
      return false;
    }
    let changed = false;
    for (const siblings of [
      state.roots,
      ...Array.from(state.nodes.values(), node => node.children),
    ]) {
      if (
        siblings.some(
          (tab, index) => index && siblings[index - 1]._tPos > tab._tPos
        )
      ) {
        siblings.sort((left, right) => left._tPos - right._tPos);
        changed = true;
      }
    }
    if (changed) {
      this._notifyStructureChanged(window);
    }
    return changed;
  },

  onTabDetached(tab) {
    if (!this._isEnabled()) {
      return null;
    }
    const { state, window } = this._getStateForTab(tab);
    if (!state || !tab) {
      return null;
    }

    const snapshot = this._snapshotSubtree(state, tab);
    this._removeSubtree(state, tab);
    this._notifyStructureChanged(window);
    return snapshot;
  },

  restoreSubtreeSnapshot(snapshot, adoptedTabMap) {
    if (!snapshot?.root || !snapshot.nodes?.length || !adoptedTabMap?.size) {
      return null;
    }
    const firstMappedNode = snapshot.nodes.find(node =>
      adoptedTabMap.has(node.tab)
    );
    const firstTab = adoptedTabMap.get(firstMappedNode?.tab);
    const { window } = this._getStateForTab(firstTab, { create: true });
    if (!window) {
      return null;
    }

    const nodesByTab = new Map(snapshot.nodes.map(node => [node.tab, node]));
    for (const node of snapshot.nodes) {
      const tab = adoptedTabMap.get(node.tab);
      if (tab?.documentGlobal == window) {
        this.detachTab(tab);
      }
    }

    const previousByParent = new Map();
    const restoreNode = oldTab => {
      const node = nodesByTab.get(oldTab);
      if (!node) {
        return;
      }
      const tab = adoptedTabMap.get(oldTab);
      if (tab?.documentGlobal == window) {
        let oldParent = node.parent;
        while (oldParent && !adoptedTabMap.has(oldParent)) {
          oldParent = nodesByTab.get(oldParent)?.parent || null;
        }
        const parent = adoptedTabMap.get(oldParent);
        if (parent?.documentGlobal == window && parent != tab) {
          let options;
          if (oldTab == snapshot.root) {
            const insertBefore = adoptedTabMap.get(snapshot.insertBefore);
            const insertAfter = adoptedTabMap.get(snapshot.insertAfter);
            options = {
              insertBefore,
              insertAfter,
              index: snapshot.siblingIndex,
              suppressAutoExpand: true,
            };
          } else {
            const previous = previousByParent.get(parent);
            options = previous
              ? { insertAfter: previous, suppressAutoExpand: true }
              : { index: 0, suppressAutoExpand: true };
          }
          this.attachTab(tab, parent, options);
          previousByParent.set(parent, tab);
        } else {
          const previous = previousByParent.get(null);
          const roots = this.getRootTabs(window);
          const currentIndex = roots.indexOf(tab);
          let targetIndex = 0;
          if (oldTab == snapshot.root) {
            const insertBefore = adoptedTabMap.get(snapshot.insertBefore);
            const insertAfter = adoptedTabMap.get(snapshot.insertAfter);
            if (insertBefore && roots.includes(insertBefore)) {
              targetIndex = roots.indexOf(insertBefore);
            } else if (insertAfter && roots.includes(insertAfter)) {
              targetIndex = roots.indexOf(insertAfter) + 1;
            } else if (Number.isInteger(snapshot.siblingIndex)) {
              targetIndex = snapshot.siblingIndex;
            }
          } else if (previous && roots.includes(previous)) {
            targetIndex = roots.indexOf(previous) + 1;
          }
          if (currentIndex >= 0 && currentIndex < targetIndex) {
            targetIndex -= 1;
          }
          this.moveTabSubtree(tab, targetIndex);
          previousByParent.set(null, tab);
        }
      }
      for (const child of node.children || []) {
        restoreNode(child);
      }
    };
    restoreNode(snapshot.root);

    for (const node of snapshot.nodes) {
      const tab = adoptedTabMap.get(node.tab);
      if (!tab || tab.documentGlobal != window) {
        continue;
      }
      this.setSticky(tab, node.sticky);
      if (node.color) {
        this.setTabColor(tab, node.color);
      }
      if (node.collapsed) {
        this.collapseSubtree(tab);
      } else {
        this.expandSubtree(tab);
      }
    }
    this._notifyStructureChanged(window);
    return adoptedTabMap.get(snapshot.root) || firstTab;
  },

  onTabRestored(tab) {
    if (!this._isEnabled()) {
      return;
    }
    const { state, window } = this._getStateForTab(tab, { create: true });
    if (!state || !tab) {
      return;
    }
    const node = this._ensureNode(state, tab);
    if (!node.parent && !state.roots.includes(tab)) {
      this._addRoot(state, tab, state.roots.length);
    }
    this._notifyStructureChanged(window);
  },

  removeGroupTab(tab, { skipSessionStore = false } = {}) {
    if (!this._isEnabled() || !lazy.TreeTabsGroups.isGroupTab(tab)) {
      return false;
    }
    const { state, window } = this._getStateForTab(tab);
    if (!state || !window || !state.nodes.has(tab)) {
      return false;
    }
    tab._treeTabsCleanupAncestors = this.getAncestors(tab);
    this._promoteAllChildren(state, tab);
    this._removeNode(state, tab);
    this._notifyStructureChanged(window);
    window.gBrowser.removeTab(tab, { skipSessionStore });
    return true;
  },

  // Keep the intended targets scoped to one synchronous native close batch.
  withExplicitClose(tabs, callback) {
    const added = tabs.filter(tab => !this._explicitCloseTabs.has(tab));
    for (const tab of added) {
      this._explicitCloseTabs.add(tab);
    }
    try {
      return callback();
    } finally {
      for (const tab of added) {
        this._explicitCloseTabs.delete(tab);
      }
    }
  },

  closeTree(tab) {
    if (!this._isEnabled()) {
      return [];
    }
    const { state, window } = this._getStateForTab(tab);
    if (!state || !tab) {
      return [];
    }
    const removed = this._removeSubtree(state, tab);
    this._notifyStructureChanged(window);
    return removed;
  },

  closeDescendants(tab) {
    if (!this._isEnabled()) {
      return [];
    }
    const { state, window } = this._getStateForTab(tab);
    if (!state || !tab) {
      return [];
    }
    const node = state.nodes.get(tab);
    if (!node || node.children.length === 0) {
      return [];
    }
    const descendants = this._getDescendantsFromState(state, tab);
    for (const child of node.children.slice()) {
      this._removeSubtree(state, child);
    }
    node.children = [];
    this._notifyStructureChanged(window);
    return descendants;
  },

  collapseAll(window, { activeWorkspaceOnly = false } = {}) {
    if (!this._isEnabled()) {
      return;
    }
    const state = this._getWindowState(window);
    if (!state) {
      return;
    }
    withFinalTreeRender(window, () => {
      for (const node of state.nodes.values()) {
        if (activeWorkspaceOnly && node.tab.hidden) {
          continue;
        }
        if (node.children.length && !node.collapsed) {
          node.collapsed = true;
          this._notify("tree-tabs-subtree-collapsed-changed", {
            tab: node.tab,
            collapsed: true,
            bulk: true,
          });
        }
      }
    });
  },

  expandAll(window, { activeWorkspaceOnly = false } = {}) {
    if (!this._isEnabled()) {
      return;
    }
    const state = this._getWindowState(window);
    if (!state) {
      return;
    }
    withFinalTreeRender(window, () => {
      for (const node of state.nodes.values()) {
        if (activeWorkspaceOnly && node.tab.hidden) {
          continue;
        }
        if (node.collapsed) {
          node.collapsed = false;
          this._notify("tree-tabs-subtree-collapsed-changed", {
            tab: node.tab,
            collapsed: false,
            bulk: true,
          });
        }
      }
    });
  },

  collapseOtherBranches(tab, { activeWorkspaceOnly = true } = {}) {
    if (!this._isEnabled() || !tab) {
      return 0;
    }
    const { state, window } = this._getStateForTab(tab);
    if (!state || !window) {
      return 0;
    }
    const keep = new Set([
      tab,
      ...this._getAncestorsFromState(state, tab),
      ...this._getDescendantsFromState(state, tab),
    ]);
    let collapsedCount = 0;
    withFinalTreeRender(window, () => {
      for (const node of state.nodes.values()) {
        if (keep.has(node.tab)) {
          continue;
        }
        if (
          activeWorkspaceOnly &&
          (node.tab.hidden || node.tab.hasAttribute?.("data-workspace-hidden"))
        ) {
          continue;
        }
        if (node.children.length && !node.collapsed) {
          node.collapsed = true;
          collapsedCount += 1;
          this._notify("tree-tabs-subtree-collapsed-changed", {
            tab: node.tab,
            collapsed: true,
            bulk: true,
          });
        }
      }
    });
    return collapsedCount;
  },

  _isEnabled() {
    const prefs = typeof Services !== "undefined" ? Services.prefs : null;
    if (!prefs) {
      return false;
    }
    if (this._enabledPrefsRef === prefs && this._enabledCache !== undefined) {
      return this._enabledCache;
    }
    const value = getBoolPref(PREF_ENABLED, false);
    // Only cache when backed by a real XPCOM pref branch (QueryInterface +
    // addObserver) so Node test stubs with no-op addObserver never go stale.
    if (
      typeof prefs.QueryInterface === "function" &&
      typeof prefs.addObserver === "function"
    ) {
      if (this._enabledPrefsRef !== prefs) {
        this._enabledPrefsRef = prefs;
        this._enabledObserverInstalled = false;
      }
      if (!this._enabledObserverInstalled) {
        try {
          prefs.addObserver(PREF_ENABLED, () => {
            this._enabledCache = getBoolPref(PREF_ENABLED, false);
          });
          this._enabledObserverInstalled = true;
          this._enabledCache = value;
        } catch {
          this._enabledCache = undefined;
        }
      } else {
        this._enabledCache = value;
      }
    }
    return value;
  },

  _getEffectiveCloseBehavior(node, window, userTriggered = true) {
    if (!this._isVerticalMode(window)) {
      return 1;
    }
    let behavior = getIntPref(PREF_CLOSE_PARENT_BEHAVIOR, 0);
    if (userTriggered && node.children.length && node.collapsed) {
      const collapsedOverride = getIntPref(
        PREF_CLOSE_PARENT_BEHAVIOR_COLLAPSED,
        -1
      );
      // A collapsed subtree reads as one item on the strip by default (-1 ->
      // close whole subtree), unless overridden by closeParentBehavior.collapsed.
      behavior = collapsedOverride >= 0 ? collapsedOverride : 2;
    }
    return behavior;
  },

  _isVerticalMode(window) {
    const tabContainer = window?.gBrowser?.tabContainer;
    return tabContainer ? !!tabContainer.verticalMode : true;
  },

  // Bring the node map in line with the window's tabs. Tabs opened or
  // closed while the pref was off are missed by the event hooks.
  _reconcile(state, window) {
    const tabs = window.gBrowser?.tabs;
    if (!tabs) {
      return;
    }
    const live = new Set(tabs);
    const dead = [];
    for (const tab of state.nodes.keys()) {
      if (!live.has(tab)) {
        dead.push(tab);
      }
    }
    for (const tab of dead) {
      this._promoteAllChildren(state, tab);
      this._removeNode(state, tab);
    }
    for (const tab of tabs) {
      this._ensureNode(state, tab);
    }
  },

  _getWindowForTab(tab) {
    return tab?.documentGlobal || null;
  },

  _getWindowState(window, { create = false } = {}) {
    if (!window) {
      return null;
    }
    let state = this._windowStates.get(window);
    if (!state && create) {
      state = { nodes: new Map(), roots: [] };
      this._windowStates.set(window, state);
    }
    return state || null;
  },

  _getStateForTab(tab, options = {}) {
    const window = this._getWindowForTab(tab);
    const state = this._getWindowState(window, options);
    return { state, window };
  },

  _getNode(tab, options = {}) {
    const { state } = this._getStateForTab(tab, options);
    if (!state || !tab) {
      return null;
    }
    if (options.create) {
      return this._ensureNode(state, tab);
    }
    return state.nodes.get(tab) || null;
  },

  _ensureNode(state, tab) {
    let node = state.nodes.get(tab);
    if (!node) {
      node = {
        tab,
        parent: null,
        children: [],
        collapsed: false,
        sticky: false,
        color: null,
      };
      state.nodes.set(tab, node);
      if (!state.roots.includes(tab)) {
        state.roots.push(tab);
      }
    }
    return node;
  },

  _addRoot(state, tab, index = state.roots.length) {
    const existingIndex = state.roots.indexOf(tab);
    const targetIndex = clampIndex(index, state.roots.length);
    if (existingIndex === -1) {
      state.roots.splice(targetIndex, 0, tab);
      return;
    }
    if (existingIndex !== targetIndex) {
      state.roots.splice(existingIndex, 1);
      state.roots.splice(clampIndex(targetIndex, state.roots.length), 0, tab);
    }
  },

  _removeNode(state, tab) {
    const node = state.nodes.get(tab);
    if (!node) {
      return;
    }
    if (node.parent) {
      const parentNode = state.nodes.get(node.parent);
      if (parentNode) {
        this._removeFromArray(parentNode.children, tab);
      }
    } else {
      this._removeFromArray(state.roots, tab);
    }
    node.parent = null;
    node.children = [];
    state.nodes.delete(tab);
  },

  _removeFromArray(array, item) {
    const index = array.indexOf(item);
    if (index !== -1) {
      array.splice(index, 1);
    }
  },

  // Return null to prepend, undefined when position is unavailable and callers
  // should append, or the preceding direct child otherwise.
  _getChildAnchorByPosition(state, parent, tab) {
    if (!Number.isInteger(tab._tPos)) {
      return undefined;
    }
    const parentNode = state.nodes.get(parent);
    let anchor = null;
    for (const child of parentNode?.children || []) {
      if (Number.isInteger(child._tPos) && child._tPos < tab._tPos) {
        anchor = child;
      }
    }
    return anchor;
  },

  _resolveInsertIndex(children, options) {
    if (options.insertBefore) {
      const index = children.indexOf(options.insertBefore);
      if (index !== -1) {
        return index;
      }
    }
    if (options.insertAfter) {
      const index = children.indexOf(options.insertAfter);
      if (index !== -1) {
        return index + 1;
      }
    }
    if (Number.isFinite(options.index)) {
      return clampIndex(options.index, children.length);
    }
    return children.length;
  },

  _getAncestorsFromState(state, tab) {
    const ancestors = [];
    let current = state.nodes.get(tab)?.parent || null;
    while (current) {
      ancestors.push(current);
      const node = state.nodes.get(current);
      current = node?.parent || null;
    }
    return ancestors;
  },

  _getDescendantsFromState(state, tab) {
    const result = [];
    const startNode = state.nodes.get(tab);
    if (!startNode) {
      return result;
    }
    const stack = startNode.children.slice().reverse();
    while (stack.length) {
      const current = stack.pop();
      result.push(current);
      const node = state.nodes.get(current);
      if (node && node.children.length) {
        for (let i = node.children.length - 1; i >= 0; i -= 1) {
          stack.push(node.children[i]);
        }
      }
    }
    return result;
  },

  _getLevelFromState(state, tab) {
    let level = 0;
    let current = state.nodes.get(tab)?.parent || null;
    while (current) {
      level += 1;
      current = state.nodes.get(current)?.parent || null;
    }
    return level;
  },

  _isLastChild(state, tab) {
    const node = state.nodes.get(tab);
    const siblings = node?.parent
      ? state.nodes.get(node.parent)?.children
      : state.roots;
    return siblings ? siblings[siblings.length - 1] === tab : false;
  },

  _isAncestor(state, possibleAncestor, tab) {
    let current = tab;
    while (current) {
      if (current === possibleAncestor) {
        return true;
      }
      const node = state.nodes.get(current);
      current = node?.parent || null;
    }
    return false;
  },

  _wouldExceedMaxDepth(state, parent, child) {
    const maxDepth = getIntPref(PREF_MAX_DEPTH, -1);
    if (maxDepth < 0) {
      return false;
    }
    const parentLevel = this._getLevelFromState(state, parent);
    // The child brings its own subtree along, so count its height too.
    return parentLevel + 1 + this._getSubtreeHeight(state, child) > maxDepth;
  },

  _getSubtreeHeight(state, tab) {
    const node = state.nodes.get(tab);
    if (!node || !node.children.length) {
      return 0;
    }
    let height = 0;
    for (const child of node.children) {
      const childHeight = 1 + this._getSubtreeHeight(state, child);
      if (childHeight > height) {
        height = childHeight;
      }
    }
    return height;
  },

  _getVisualSiblingIndex(state, tab) {
    const node = state.nodes.get(tab);
    if (!node) {
      return null;
    }

    const siblings = node.parent
      ? state.nodes.get(node.parent)?.children
      : state.roots;
    if (!siblings?.length) {
      return null;
    }

    const window = this._getWindowForTab(tab);
    const windowTabs = window?.gBrowser?.tabs;
    if (!windowTabs) {
      return null;
    }

    const siblingSet = new Set(siblings);
    const orderedSiblings = Array.from(windowTabs).filter(candidate =>
      siblingSet.has(candidate)
    );
    return orderedSiblings.indexOf(tab);
  },

  _getAdjacentSiblings(state, tab) {
    const parent = state.nodes.get(tab)?.parent;
    const siblings = parent ? state.nodes.get(parent)?.children : state.roots;
    const index = siblings?.indexOf(tab) ?? -1;
    return index < 0
      ? []
      : [siblings[index - 1], siblings[index + 1]].filter(Boolean);
  },

  _moveWithinContainer(state, tab, newIndex) {
    const node = state.nodes.get(tab);
    if (!node) {
      return [];
    }
    const container = node.parent
      ? state.nodes.get(node.parent)?.children
      : state.roots;
    if (!container) {
      return [];
    }
    const currentIndex = container.indexOf(tab);
    if (currentIndex === -1) {
      return [];
    }
    const targetIndex = clampIndex(newIndex, container.length - 1);
    if (targetIndex === currentIndex) {
      return [];
    }
    const affectedSiblings = [
      container[currentIndex - 1],
      container[currentIndex + 1],
    ];
    container.splice(currentIndex, 1);
    container.splice(clampIndex(targetIndex, container.length), 0, tab);
    const movedIndex = container.indexOf(tab);
    affectedSiblings.push(
      container[movedIndex - 1],
      container[movedIndex + 1]
    );
    return [...new Set(affectedSiblings.filter(Boolean))];
  },

  _promoteAllChildren(state, tab) {
    const node = state.nodes.get(tab);
    if (!node || node.children.length === 0) {
      return;
    }
    const children = node.children.slice();
    node.children = [];
    const parent = node.parent;
    let container = null;
    if (parent) {
      const parentNode = state.nodes.get(parent);
      container = parentNode?.children || null;
    } else {
      container = state.roots;
    }
    if (container) {
      const index = container.indexOf(tab);
      if (index !== -1) {
        container.splice(index, 1, ...children);
      } else {
        for (const child of children) {
          this._addRoot(state, child);
        }
      }
    }
    for (const child of children) {
      const childNode = this._ensureNode(state, child);
      childNode.parent = parent;
    }
  },

  // Leave the original tab in its container for the caller to remove or move.
  _promoteFirstChild(state, tab) {
    const node = state.nodes.get(tab);
    if (!node || node.children.length === 0) {
      return;
    }
    const [first, ...rest] = node.children;
    node.children = [];
    const parentNode = state.nodes.get(node.parent);
    const container = parentNode?.children || state.roots;
    const index = container.indexOf(tab);
    container.splice(index === -1 ? container.length : index + 1, 0, first);

    const firstNode = this._ensureNode(state, first);
    firstNode.parent = parentNode ? node.parent : null;
    firstNode.children = firstNode.children.concat(rest);
    for (const child of rest) {
      const childNode = this._ensureNode(state, child);
      childNode.parent = first;
    }
  },

  // Duplicated tabs and "New Tab to the Right" become the next sibling of
  // their base tab: same parent, right after it.
  _placeNextSibling(state, tab, source, window, attachOptions = {}) {
    const parent = state.nodes.get(source)?.parent || null;
    if (parent) {
      this.attachTab(tab, parent, { ...attachOptions, insertAfter: source });
      return;
    }
    this.detachTab(tab);
    const sourceIndex = state.roots.indexOf(source);
    if (sourceIndex !== -1) {
      this._addRoot(state, tab, sourceIndex + 1);
    }
    this._notifyStructureChanged(window);
  },

  _detachChildrenToRoots(state, tab) {
    const node = state.nodes.get(tab);
    if (!node || node.children.length === 0) {
      return;
    }
    const children = node.children.slice();
    node.children = [];
    let insertIndex = state.roots.length;
    if (!node.parent) {
      const rootIndex = state.roots.indexOf(tab);
      if (rootIndex !== -1) {
        insertIndex = rootIndex + 1;
      }
    }
    for (const child of children) {
      const childNode = this._ensureNode(state, child);
      childNode.parent = null;
      this._addRoot(state, child, insertIndex);
      insertIndex += 1;
    }
  },

  _removeSubtree(state, tab) {
    const removed = [];
    const stack = [tab];
    const rootNode = state.nodes.get(tab);
    if (rootNode?.parent) {
      const parentNode = state.nodes.get(rootNode.parent);
      if (parentNode) {
        this._removeFromArray(parentNode.children, tab);
      }
    } else {
      this._removeFromArray(state.roots, tab);
    }

    while (stack.length) {
      const current = stack.pop();
      const node = state.nodes.get(current);
      if (!node) {
        continue;
      }
      removed.push(current);
      for (const child of node.children) {
        stack.push(child);
      }
      node.parent = null;
      node.children = [];
      state.nodes.delete(current);
      this._removeFromArray(state.roots, current);
    }

    return removed;
  },

  _snapshotSubtree(state, tab) {
    const rootNode = state.nodes.get(tab);
    const siblings = rootNode?.parent
      ? state.nodes.get(rootNode.parent)?.children || []
      : state.roots;
    const siblingIndex = siblings.indexOf(tab);
    const nodes = [];
    const stack = [tab];
    while (stack.length) {
      const current = stack.pop();
      const node = state.nodes.get(current);
      if (!node) {
        continue;
      }
      nodes.push({
        tab: node.tab,
        parent: node.parent,
        children: node.children.slice(),
        collapsed: node.collapsed,
        sticky: node.sticky,
        color: node.color || null,
      });
      for (const child of node.children) {
        stack.push(child);
      }
    }
    return {
      root: tab,
      nodes,
      insertBefore: siblings[siblingIndex + 1] || null,
      insertAfter: siblings[siblingIndex - 1] || null,
      siblingIndex,
    };
  },

  _getRootAncestor(state, tab) {
    let current = tab;
    while (current) {
      const node = state.nodes.get(current);
      if (!node || !node.parent) {
        return current;
      }
      current = node.parent;
    }
    return tab;
  },

  _notify(topic, payload) {
    Services.obs.notifyObservers({ wrappedJSObject: payload }, topic);
  },

  _notifyStructureChanged(window) {
    this._notify("tree-tabs-structure-changed", { window });
  },
};
