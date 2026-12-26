/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const lazy = {};

if (typeof ChromeUtils !== "undefined") {
  ChromeUtils.defineESModuleGetters?.(lazy, {
    OpenInTabsUtils:
      "moz-src:///browser/components/tabbrowser/OpenInTabsUtils.sys.mjs",
    PlacesUIUtils: "moz-src:///browser/components/places/PlacesUIUtils.sys.mjs",
    SessionStore: "resource:///modules/sessionstore/SessionStore.sys.mjs",
    TabIsolation: "resource:///modules/TabIsolation.sys.mjs",
    TreeTabsBookmarks: "resource:///modules/TreeTabsBookmarks.sys.mjs",
    TreeTabsGroups: "resource:///modules/TreeTabsGroups.sys.mjs",
    TreeTabsService: "resource:///modules/TreeTabsService.sys.mjs",
    TreeTabsStore: "resource:///modules/TreeTabsStore.sys.mjs",
    TreeTabsWorkspaces: "resource:///modules/TreeTabsWorkspaces.sys.mjs",
  });

  ChromeUtils.defineLazyGetter?.(
    lazy,
    "l10n",
    () => new Localization(["browser/waterfox/tree-tabs.ftl"], true)
  );

  ChromeUtils.defineLazyGetter?.(
    lazy,
    "tabControlsL10n",
    () => new Localization(["browser/tab-controls.ftl"], true)
  );
}

function setTreeTabsUITestLazy(overrides = {}) {
  if (!overrides || typeof overrides !== "object") {
    return;
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value !== undefined) {
      Object.defineProperty(lazy, key, {
        value,
        writable: true,
        configurable: true,
        enumerable: true,
      });
    }
  }
}

const PREF_ENABLED = "browser.tabs.verticalTabs.tree.enabled";
const PREF_INDENT_PX = "browser.tabs.verticalTabs.tree.indentPx";
const PREF_AUTO_COLLAPSE_ON_SELECT =
  "browser.tabs.verticalTabs.tree.autoCollapse.onSelect";
const PREF_DOUBLE_CLICK_BEHAVIOR =
  "browser.tabs.verticalTabs.tree.doubleClickBehavior";
const PREF_STICKY_ACTIVE_TAB =
  "browser.tabs.verticalTabs.tree.sticky.activeTab";
const PREF_PROPAGATE_MUTED_STATE =
  "browser.tabs.verticalTabs.tree.propagateMutedState";
const PREF_DROP_LINKS_ON_TAB = "browser.tabs.verticalTabs.tree.dropLinksOnTab";
const PREF_AUTO_GROUP_PINNED_OPENER =
  "browser.tabs.verticalTabs.tree.autoGroup.pinnedOpener";
const PREF_EXPAND_NATIVE_GROUP =
  "browser.tabs.verticalTabs.tree.expandNativeGroupOnTreeExpand";
const PREF_MOVE_SOLO_ON_DROP_PARENT_TO_DESCENDANT =
  "browser.tabs.verticalTabs.tree.moveSoloTabOnDropParentToDescendant";
const PREF_INSERT_DROPPED_TABS_AT =
  "browser.tabs.verticalTabs.tree.insertDroppedTabsAt";
const PREF_DRAG_STATIONARY_STRIP =
  "browser.tabs.verticalTabs.tree.drag.stationaryStrip";
const PREF_MAX_VISUAL_INDENT_LEVEL =
  "browser.tabs.verticalTabs.tree.maxVisualIndentLevel";
const PREF_VERTICAL_ROW_HEIGHT_PX = "browser.tabs.verticalTabs.rowHeightPx";
const PREF_DYNAMIC_VIEWPORT_OUTDENT =
  "browser.tabs.verticalTabs.tree.dynamicViewportOutdent";
const OUTDENT_SCROLL_DEBOUNCE_MS = 75;
const OUTDENT_OUTER_HYSTERESIS_PX = 8;
const OUTDENT_INNER_HYSTERESIS_PX = 4;
const TAB_DROP_TYPE = "application/x-moz-tabbrowser-tab";
const RESTORE_RETRY_TIMEOUT_MS = 10000;
const handledDragOverEvents = new WeakSet();

function setAttrIfChanged(element, name, value) {
  if (!element) {
    return;
  }
  if (value == null) {
    if (element.hasAttribute?.(name)) {
      element.removeAttribute?.(name);
    }
    return;
  }
  const next = String(value);
  if (element.getAttribute?.(name) !== next) {
    element.setAttribute?.(name, next);
  }
}

function toggleAttrIfChanged(element, name, force) {
  if (!element) {
    return;
  }
  const want = Boolean(force);
  if (element.hasAttribute?.(name) !== want) {
    element.toggleAttribute?.(name, want);
  }
}

function setStylePropIfChanged(element, name, value) {
  if (!element?.style) {
    return;
  }
  if (value == null) {
    if (
      typeof element.style.getPropertyValue !== "function" ||
      element.style.getPropertyValue(name) !== ""
    ) {
      element.style.removeProperty?.(name);
    }
    return;
  }
  const next = String(value);
  if (
    typeof element.style.getPropertyValue !== "function" ||
    element.style.getPropertyValue(name) !== next
  ) {
    element.style.setProperty?.(name, next);
  }
}

const TREE_CONTEXT_MENU = {
  separator: "context_treeTabCommandsSeparator",
  items: [
    {
      id: "context_toggleSticky",
      l10nId: "waterfox-tab-context-stick-to-edges",
    },
    {
      id: "context_focusBranch",
      l10nId: "waterfox-tab-context-focus-branch",
    },
    {
      id: "context_jumpToTreeParent",
      l10nId: "waterfox-tab-context-jump-to-parent",
    },
    {
      id: "context_reuniteTree",
      l10nId: "waterfox-tab-context-reunite-tree",
    },
    {
      id: "context_outdentTree",
      l10nId: "waterfox-tab-context-outdent-tree",
    },
    {
      id: "context_indentTree",
      l10nId: "waterfox-tab-context-indent-tree",
    },
    {
      id: "context_flattenTree",
      l10nId: "waterfox-tab-context-flatten-tree",
    },
    {
      id: "context_groupTabsUnderNewGroupTab",
      l10nId: "waterfox-tab-context-group-under-new-group-tab",
    },
    {
      id: "context_reloadTree",
      l10nId: "waterfox-tab-context-reload-tree",
    },
    {
      id: "context_toggleMuteTree",
      l10nId: "waterfox-tab-context-mute-tree",
    },
    {
      id: "context_unloadTree",
      l10nId: "waterfox-tab-context-unload-tree",
    },
    {
      id: "context_collapseTree",
      l10nId: "waterfox-tab-context-collapse-tree",
    },
    {
      id: "context_expandTree",
      l10nId: "waterfox-tab-context-expand-tree",
    },
    {
      id: "context_collapseTreeRecursively",
      l10nId: "waterfox-tab-context-collapse-tree-recursively",
    },
    {
      id: "context_expandTreeRecursively",
      l10nId: "waterfox-tab-context-expand-tree-recursively",
    },
    {
      id: "context_collapseOtherBranches",
      l10nId: "waterfox-tab-context-collapse-other-branches",
    },
    {
      id: "context_closeTree",
      l10nId: "waterfox-tab-context-close-tree",
    },
    {
      id: "context_closeDescendants",
      l10nId: "waterfox-tab-context-close-descendants",
    },
    {
      id: "context_bookmarkTree",
      l10nId: "waterfox-tab-context-bookmark-tree",
    },
    {
      id: "context_copyTreeLinks",
      l10nId: "waterfox-tab-context-copy-tree-links",
    },
    {
      id: "context_copyDescendantsLinks",
      l10nId: "waterfox-tab-context-copy-descendants-links",
    },
    {
      id: "context_collapseAll",
      l10nId: "waterfox-tab-context-collapse-all-trees",
    },
    {
      id: "context_expandAll",
      l10nId: "waterfox-tab-context-expand-all-trees",
    },
  ],
};

// Each browser window gets its own controller, built here and torn down on
// unload. The window scoped globals window.TreeTabsDnD and window.TreeTabsNav
// stay the contract that the Mozilla drag and keyboard hooks reach through.
function createTreeTabsController(window, deps = null) {
  if (deps) {
    setTreeTabsUITestLazy(deps);
  }
  const document = window.document;

  const TreeTabsDnD = {
    // Set while a tree drag is being dropped. Firefox moves the dropped tabs
    // one at a time, so the TabMove fixup would see half-moved subtrees.
    _suppressMoveFixup: false,

    // Track the parent outlined during dragover.
    _lastPreviewParent: null,

    // Keep move fixup suppressed until the matching after* hook; the generation
    // guards the delayed dragend fallback.
    _dropPending: false,
    _dropGeneration: 0,

    withSuppressedMoveFixup(callback) {
      const previous = this._suppressMoveFixup;
      this._suppressMoveFixup = true;
      try {
        return callback();
      } finally {
        this._suppressMoveFixup = previous;
      }
    },

    onDragStart(tabContainer, event, draggedTab) {
      if (
        !this._isEnabled(tabContainer) ||
        !draggedTab?.multiselected ||
        draggedTab.pinned ||
        !draggedTab._dragData
      ) {
        return;
      }
      const service = this._getService(tabContainer);
      if (!service) {
        return;
      }
      const selectedTabs = [
        ...new Set(
          window.gBrowser.selectedElements
            .map(item => this._getLogicalTab(item))
            .filter(
              tab =>
                tab?.classList?.contains("tabbrowser-tab") &&
                !tab.pinned &&
                !tab.closing
            )
        ),
      ].sort((a, b) => a._tPos - b._tPos);
      const selectedSet = new Set(selectedTabs);
      const roots = selectedTabs.filter(
        tab =>
          !service
            .getAncestors(tab)
            .some(ancestor => selectedSet.has(ancestor))
      );
      draggedTab._dragData.treeSelection = {
        selectedTabs,
        roots,
      };
    },

    _getService(tabContainer) {
      return tabContainer?.documentGlobal?.gBrowser?.TreeTabsService || null;
    },

    _getLogicalTab(item) {
      if (item?.matches?.("tab-split-view-wrapper")) {
        return item.tabs?.[0] || null;
      }
      return item?.splitview?.tabs?.[0] || item || null;
    },

    _isEnabled(tabContainer) {
      return (
        !!tabContainer?.verticalMode &&
        Services.prefs.getBoolPref(PREF_ENABLED, false) &&
        !!this._getService(tabContainer)
      );
    },

    isStationaryStripEnabled(tabContainer) {
      return (
        this._isEnabled(tabContainer) &&
        Services.prefs.getBoolPref(PREF_DRAG_STATIONARY_STRIP, false)
      );
    },

    _shouldInsertDroppedAtTop() {
      return Services.prefs.getIntPref(PREF_INSERT_DROPPED_TABS_AT, 1) === 0;
    },

    _getDraggedTab(event) {
      if (event?._draggedTab) {
        return event._draggedTab;
      }
      const dt = event?.dataTransfer;
      if (!dt || !dt.mozItemCount) {
        return null;
      }
      let types;
      try {
        types = dt.mozTypesAt(0);
      } catch (error) {
        return null;
      }
      if (!types || types[0] != TAB_DROP_TYPE) {
        return null;
      }
      try {
        return dt.mozGetDataAt(TAB_DROP_TYPE, 0) || null;
      } catch (error) {
        return null;
      }
    },

    _isPlacementCandidate(tab, movingSet) {
      return !!(
        tab &&
        tab.classList?.contains("tabbrowser-tab") &&
        !tab.pinned &&
        !tab.closing &&
        !tab.hidden &&
        tab.visible &&
        tab.dataset?.treeHidden != "true" &&
        // Only the first pane of a split view pair carries tree links.
        (!tab.splitview || tab.splitview.tabs?.[0] == tab) &&
        !movingSet.has(tab)
      );
    },

    // The dragged tab plus the descendants that travel with it. The drop path
    // gets the expanded list from prepareDrop; the dragover preview rebuilds it
    // from the live tree (and respects Ctrl/Alt solo-move modifiers).
    _getMovingSet(draggedTab, state, event = null) {
      const moving = new Set();
      if (draggedTab) {
        moving.add(draggedTab);
      }
      if (Array.isArray(state?.movingTabs) && state.movingTabs.length) {
        for (const item of state.movingTabs) {
          if (item?.tabs?.length) {
            for (const tab of item.tabs) {
              moving.add(tab);
            }
          } else {
            moving.add(item);
          }
        }
      } else if (draggedTab) {
        const detachChildren = !!(event?.ctrlKey || event?.altKey);
        const service = draggedTab.documentGlobal?.gBrowser?.TreeTabsService;
        const tabs = draggedTab.multiselected
          ? draggedTab.documentGlobal.gBrowser.selectedElements.flatMap(
              item => {
                const logical = this._getLogicalTab(item);
                return detachChildren
                  ? logical
                    ? [logical]
                    : []
                  : this._collectSubtreeTabs(logical, service);
              }
            )
          : detachChildren
            ? [draggedTab]
            : this._collectSubtreeTabs(draggedTab, service);
        for (const item of this._toNativeMovingElements(tabs)) {
          for (const tab of item.tabs || [item]) {
            moving.add(tab);
          }
        }
      }
      return moving;
    },

    _getIndentUnit() {
      const px = Services.prefs.getIntPref(PREF_INDENT_PX, 16);
      return px > 0 ? px : 16;
    },

    _isRTL(dragData = this._currentDragData) {
      if (dragData && typeof dragData._treeIsRTL === "boolean") {
        return dragData._treeIsRTL;
      }
      const rtl =
        window.getComputedStyle(window.gBrowser.tabContainer).direction == "rtl";
      if (dragData) {
        dragData._treeIsRTL = rtl;
      }
      return rtl;
    },

    _clampVisualLevel(level) {
      const raw = Math.max(0, Number(level) || 0);
      const indentPx = this._getIndentUnit();
      const width =
        controller._lastObservedBoxWidth ||
        window.windowUtils?.getBoundsWithoutFlushing?.(
          controller._verticalTabsBox
        )?.width ||
        250;
      const maxVisual = controller._computeMaxVisualLevel(width, indentPx);
      const baseLevel = controller._getActiveViewportBaseLevel?.() || 0;
      return Math.min(raw, Math.max(0, maxVisual + baseLevel));
    },

    resolveDropColumnLevel(
      visualColumn,
      { minLevel = 0, maxLevel = Infinity } = {}
    ) {
      const baseLevel = controller._getActiveViewportBaseLevel?.() || 0;
      const wanted = Math.max(0, Math.trunc(Number(visualColumn) || 0)) + baseLevel;
      return Math.max(minLevel, Math.min(maxLevel, wanted));
    },

    _isVirtualGroupTab(tab) {
      try {
        return Boolean(tab && lazy.TreeTabsGroups?.isGroupTab?.(tab));
      } catch {
        return false;
      }
    },

    _findLastRootBeforePos(service, maxPos, movingSet) {
      const tabs = window.gBrowser.tabs;
      const start = Math.min((maxPos ?? 0) - 1, tabs.length - 1);
      for (let i = start; i >= 0; i--) {
        const tab = tabs[i];
        if (
          !tab ||
          tab.pinned ||
          tab.closing ||
          movingSet.has(tab) ||
          this._getLogicalTab(tab) != tab
        ) {
          continue;
        }
        if (!service.getParent(tab)) {
          return tab;
        }
      }
      return null;
    },

    _getVerticalStripEntries(
      tabContainer,
      dragData,
      movingSet,
      { baseClientRects = null, detachKey = 0 } = {}
    ) {
      const dndElements = tabContainer.dragAndDropElements || [];
      const cached = dragData?.treeStripCache;
      if (
        cached &&
        cached.elementsCount === dndElements.length &&
        cached.detachKey === detachKey &&
        cached.movingSize === movingSet.size
      ) {
        return cached;
      }

      const isTab = el => window.gBrowser.isTab(el);
      const isGroupLabel = el => window.gBrowser.isTabGroupLabel(el);
      const isSplitView = el => window.gBrowser.isSplitViewWrapper(el);
      const stickyRows = controller._stickyRows;
      const entries = [];
      const stickyEntries = [];
      const tabEntries = [];
      const getRect = el => {
        const b = baseClientRects?.get?.(el);
        if (b && b.height > 0) {
          return b;
        }
        const wu = window.windowUtils?.getBoundsWithoutFlushing?.(el);
        if (wu && wu.height > 0) {
          return wu;
        }
        return el.getBoundingClientRect?.() || { top: 0, bottom: 0, height: 0 };
      };

      for (let i = 0; i < dndElements.length; i++) {
        const rawEl = dndElements[i];
        if (!rawEl || rawEl.pinned) {
          continue;
        }
        if (isGroupLabel(rawEl)) {
          const group = rawEl.group;
          if (
            !group ||
            !group.isConnected ||
            group.hasAttribute?.("data-tree-hidden") ||
            group.hasAttribute?.("data-tree-focus-hidden") ||
            group.hasAttribute?.("data-workspace-hidden")
          ) {
            continue;
          }
          const container =
            rawEl.closest?.(".tab-group-label-container") ||
            group.labelContainerElement ||
            rawEl;
          const rect = getRect(container);
          if (!(rect.height > 0)) {
            continue;
          }
          entries.push({
            kind: "group-label",
            rawEl,
            moveEl: container,
            group,
            baseTop: rect.top,
            baseBottom: rect.bottom,
            height: rect.height,
            elementIndex: rawEl.elementIndex ?? i,
            isSticky: false,
          });
          continue;
        }
        if (isTab(rawEl) || isSplitView(rawEl)) {
          const logicalTab = isSplitView(rawEl)
            ? rawEl.tabs?.[0] || null
            : rawEl;
          if (
            !logicalTab ||
            logicalTab.pinned ||
            logicalTab.closing ||
            logicalTab.hidden ||
            !logicalTab.visible ||
            logicalTab.dataset?.treeHidden == "true" ||
            movingSet.has(logicalTab)
          ) {
            continue;
          }
          const rect = getRect(rawEl);
          if (!(rect.height > 0)) {
            continue;
          }
          const isSticky = Boolean(stickyRows?.has(rawEl));
          const entry = {
            kind: "tab",
            rawEl,
            moveEl: rawEl,
            tab: logicalTab,
            isVirtualGroup: this._isVirtualGroupTab(logicalTab),
            baseTop: rect.top,
            baseBottom: rect.bottom,
            height: rect.height,
            elementIndex: rawEl.elementIndex ?? i,
            isSticky,
          };
          entries.push(entry);
          tabEntries.push(entry);
          if (isSticky) {
            stickyEntries.push(entry);
          }
        }
      }

      const snapshot = {
        elementsCount: dndElements.length,
        detachKey,
        movingSize: movingSet.size,
        entries,
        stickyEntries,
        tabEntries,
      };
      if (dragData) {
        dragData.treeStripCache = snapshot;
      }
      return snapshot;
    },

    _resolveVerticalStripHit(
      snapshot,
      clientY,
      scrollDelta = 0,
      useVisualBounds = true
    ) {
      const { entries, stickyEntries } = snapshot;
      if (!entries.length) {
        return {
          hitEntry: null,
          hitIndex: -1,
          hitRect: null,
          prevIndex: -1,
          nextIndex: -1,
        };
      }

      if (stickyEntries.length) {
        for (const entry of stickyEntries) {
          if (!entry.moveEl.hasAttribute?.("data-tree-stuck")) {
            continue;
          }
          const live =
            window.windowUtils?.getBoundsWithoutFlushing?.(entry.moveEl) ||
            entry.moveEl.getBoundingClientRect?.();
          if (
            live &&
            live.height > 0 &&
            clientY >= live.top &&
            clientY <= live.bottom
          ) {
            const idx = entries.indexOf(entry);
            return {
              hitEntry: entry,
              hitIndex: idx,
              hitRect: {
                top: live.top,
                bottom: live.bottom,
                height: live.height,
              },
              prevIndex: idx - 1,
              nextIndex: idx + 1 < entries.length ? idx + 1 : -1,
            };
          }
        }
      }

      const getRectFor = (entry, shifted) => {
        const shift = shifted ? entry.moveEl._dragTargetShift || 0 : 0;
        const top = entry.baseTop - scrollDelta + shift;
        return { top, bottom: top + entry.height, height: entry.height };
      };

      const binarySearch = shifted => {
        let lo = 0;
        let hi = entries.length - 1;
        let prevIndex = -1;
        let nextIndex = -1;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          const entry = entries[mid];
          const rect = getRectFor(entry, shifted);
          if (clientY < rect.top) {
            nextIndex = mid;
            hi = mid - 1;
          } else if (clientY > rect.bottom) {
            prevIndex = mid;
            lo = mid + 1;
          } else {
            let chosen = mid;
            let chosenRect = rect;
            const midCenter = rect.top + rect.height / 2;
            if (mid > 0) {
              const prevRect = getRectFor(entries[mid - 1], shifted);
              if (
                clientY >= prevRect.top &&
                clientY <= prevRect.bottom &&
                Math.abs(clientY - (prevRect.top + prevRect.height / 2)) <
                  Math.abs(clientY - midCenter)
              ) {
                chosen = mid - 1;
                chosenRect = prevRect;
              }
            }
            if (chosen === mid && mid + 1 < entries.length) {
              const nextRect = getRectFor(entries[mid + 1], shifted);
              if (
                clientY >= nextRect.top &&
                clientY <= nextRect.bottom &&
                Math.abs(clientY - (nextRect.top + nextRect.height / 2)) <=
                  Math.abs(clientY - midCenter)
              ) {
                chosen = mid + 1;
                chosenRect = nextRect;
              }
            }
            return {
              hitEntry: entries[chosen],
              hitIndex: chosen,
              hitRect: chosenRect,
              prevIndex: chosen - 1,
              nextIndex: chosen + 1 < entries.length ? chosen + 1 : -1,
            };
          }
        }
        return {
          hitEntry: null,
          hitIndex: -1,
          hitRect: null,
          prevIndex,
          nextIndex,
        };
      };

      if (useVisualBounds) {
        const visualHit = binarySearch(true);
        if (visualHit.hitEntry) {
          return visualHit;
        }
        const baseHit = binarySearch(false);
        if (baseHit.hitEntry) {
          return baseHit;
        }
        return visualHit;
      }
      return binarySearch(false);
    },

    _findNeighborTabEntry(entries, startIndex, step) {
      for (let i = startIndex; i >= 0 && i < entries.length; i += step) {
        if (entries[i].kind === "tab") {
          return entries[i];
        }
      }
      return null;
    },

    _hasCollapsedGroupBetween(entries, prevTabIndex, nextTabIndex) {
      const start = prevTabIndex >= 0 ? prevTabIndex + 1 : 0;
      const end = nextTabIndex >= 0 ? nextTabIndex : entries.length;
      for (let i = start; i < end; i++) {
        if (
          entries[i].kind === "group-label" &&
          entries[i].group?.collapsed &&
          !entries[i].group?.hasActiveTab
        ) {
          return true;
        }
      }
      return false;
    },

    _isStuckAtTop(row) {
      return row?.getAttribute?.("data-tree-stuck") === "top";
    },

    // Unified pointer-Y classifier for vertical tree tabs (tabs, split views,
    // virtual group tabs, and contiguous + noncontiguous native <tab-group>s).
    classifyVerticalDragOver(
      tabContainer,
      event,
      draggedTab,
      {
        baseClientRects = null,
        scrollDelta = 0,
        oldDropElementIndex = null,
        draggedElementIndex = null,
        state = null,
      } = {}
    ) {
      const service = this._getService(tabContainer);
      const dragData = draggedTab?._dragData || null;
      this._currentDragData = dragData;
      const logicalTab = this._getLogicalTab(draggedTab);
      const isExternal = !draggedTab;
      const movingSet = isExternal
        ? new Set()
        : this._getMovingSet(logicalTab, state, event);
      const detachKey = event?.ctrlKey || event?.altKey ? 1 : 0;
      const snapshot = this._getVerticalStripEntries(
        tabContainer,
        dragData,
        movingSet,
        {
          baseClientRects: baseClientRects || dragData?.baseClientRects || null,
          detachKey,
        }
      );
      const { entries } = snapshot;
      const fallbackIndex =
        oldDropElementIndex ??
        dragData?.animDropElementIndex ??
        draggedElementIndex ??
        draggedTab?.elementIndex ??
        0;
      const modifiersMask =
        (event?.shiftKey ? 1 : 0) |
        (event?.altKey ? 2 : 0) |
        (event?.ctrlKey ? 4 : 0);

      const finalize = result => ({
        ...result,
        clientX: event?.clientX,
        clientY: event?.clientY,
        modifiersMask,
        scrollDelta,
      });

      const makeSwapResult = swapTarget => {
        const insertAtTop = this._shouldInsertDroppedAtTop();
        const swapRow = swapTarget.splitview || swapTarget;
        return finalize({
          mode: "attach",
          dropElement: swapRow,
          dropBefore: false,
          newDropElementIndex: fallbackIndex,
          targetGroup: swapTarget.group || null,
          headerTargetGroup: null,
          shouldDropIntoCollapsedTabGroup: false,
          dropIntoNoncontiguousGroupLabel: false,
          placement: {
            parent: swapTarget,
            swapParentToDescendant: true,
            mode: "attach",
            targetGroup: swapTarget.group || null,
            targetLevel: this._clampVisualLevel(service.getLevel(swapTarget)),
            insertAfter: insertAtTop
              ? null
              : service
                  .getChildren(swapTarget)
                  .findLast(tab => tab != logicalTab) || null,
          },
        });
      };

      if (!entries.length) {
        if (!isExternal) {
          const swapTarget = this._getDescendantSwapTarget(
            tabContainer,
            event,
            draggedTab
          );
          if (swapTarget) {
            return makeSwapResult(swapTarget);
          }
        }
        return finalize({
          mode: "slot",
          dropElement: null,
          dropBefore: false,
          newDropElementIndex: fallbackIndex,
          targetGroup: null,
          headerTargetGroup: null,
          shouldDropIntoCollapsedTabGroup: false,
          dropIntoNoncontiguousGroupLabel: false,
          placement: {
            parent: null,
            insertAfter: null,
            mode: "slot",
            slotRow: null,
            slotEdge: null,
            inGroup: false,
            targetGroup: null,
            targetLevel: 0,
          },
        });
      }

      const ignoreSubtreeHeight = !!(event?.ctrlKey || event?.altKey);
      const allowCrossWindow = !isExternal && draggedTab.container != tabContainer;
      const selectionRoots = state?.multiselectRoots?.length
        ? state.multiselectRoots
        : logicalTab?._dragData?.treeSelection?.roots ||
          (logicalTab ? [logicalTab] : []);
      const canAttachCandidate = candidate => {
        if (isExternal) {
          return true;
        }
        return selectionRoots.every(root =>
          service.canAttachTab(root, candidate, {
            ignoreSubtreeHeight,
            allowCrossWindow,
          })
        );
      };

      const useVisual = !isExternal && tabContainer.hasAttribute("movingtab");
      const { hitEntry, hitIndex, hitRect, prevIndex, nextIndex } =
        this._resolveVerticalStripHit(
          snapshot,
          event.clientY,
          scrollDelta,
          useVisual
        );

      const makeSlotBetween = ({
        prevTab,
        nextTab,
        slotRow,
        slotEdge,
        targetGroup,
        dropElement,
        dropBefore,
        newDropElementIndex,
        forceRootIndex = null,
        hasCollapsedIntervening = false,
      }) => {
        let basePlacement;
        if (forceRootIndex !== null || hasCollapsedIntervening) {
          const idx =
            forceRootIndex !== null
              ? forceRootIndex
              : nextTab
                ? nextTab._tPos
                : prevTab
                  ? prevTab._tPos + 1
                  : 0;
          const insertAfter = this._findLastRootBeforePos(
            service,
            idx,
            movingSet
          );
          basePlacement = {
            parent: null,
            insertAfter,
            targetLevel: 0,
          };
        } else {
          basePlacement = this._placementBetween(
            service,
            prevTab,
            nextTab,
            isExternal ? null : draggedTab,
            isExternal ? null : event,
            movingSet
          ) || { parent: null, insertAfter: null, targetLevel: 0 };
        }
        const anchoredRow = slotRow?.splitview || slotRow || null;
        return finalize({
          mode: "slot",
          dropElement,
          dropBefore,
          newDropElementIndex,
          targetGroup: targetGroup || null,
          headerTargetGroup: null,
          shouldDropIntoCollapsedTabGroup: false,
          dropIntoNoncontiguousGroupLabel: false,
          placement: {
            ...basePlacement,
            mode: "slot",
            slotRow: anchoredRow,
            slotEdge,
            inGroup: Boolean(targetGroup),
            targetGroup: targetGroup || null,
            targetLevel: this._clampVisualLevel(basePlacement.targetLevel ?? 0),
            prevRow: prevTab || null,
            nextRow: nextTab || null,
          },
        });
      };

      const makeGroupHeaderBefore = (groupEntry, entryIdx) => {
        const G = groupEntry.group;
        const anchorMembers = (G.tabs || []).filter(t => !movingSet.has(t));
        const members = anchorMembers.length ? anchorMembers : G.tabs || [];
        const firstPos = members.length
          ? members[0]._tPos
          : (this._findNeighborTabEntry(entries, entryIdx - 1, -1)?.tab?._tPos ??
              -1) + 1;
        return makeSlotBetween({
          prevTab: this._findNeighborTabEntry(entries, entryIdx - 1, -1)?.tab || null,
          nextTab: members[0] || null,
          slotRow: G.labelContainerElement || groupEntry.moveEl,
          slotEdge: "before",
          targetGroup: null,
          dropElement: G,
          dropBefore: true,
          newDropElementIndex: groupEntry.elementIndex,
          forceRootIndex: firstPos,
        });
      };

      const makeCollapsedGroupAfter = (groupEntry, entryIdx) => {
        const G = groupEntry.group;
        const anchorMembers = (G.tabs || []).filter(t => !movingSet.has(t));
        const members = anchorMembers.length ? anchorMembers : G.tabs || [];
        const afterPos = members.length
          ? members.at(-1)._tPos + 1
          : (this._findNeighborTabEntry(entries, entryIdx - 1, -1)?.tab?._tPos ??
              -1) + 1;
        return makeSlotBetween({
          prevTab: members.at(-1) || null,
          nextTab: this._findNeighborTabEntry(entries, entryIdx + 1, 1)?.tab || null,
          slotRow: G.labelContainerElement || groupEntry.moveEl,
          slotEdge: "after",
          targetGroup: null,
          dropElement: G,
          dropBefore: false,
          newDropElementIndex: groupEntry.elementIndex + 1,
          forceRootIndex: afterPos,
        });
      };

      const makeGroupHeaderInto = groupEntry => {
        const G = groupEntry.group;
        const isCollapsed = Boolean(G.collapsed);
        const isNoncontiguous = Boolean(G.noncontiguous);
        const hasActiveTab = Boolean(G.hasActiveTab);
        const anchorMembers = (G.tabs || []).filter(t => !movingSet.has(t));
        const members = anchorMembers.length ? anchorMembers : G.tabs || [];
        const firstPos = members.length ? members[0]._tPos : 0;
        const firstVisible =
          !isCollapsed || hasActiveTab
            ? anchorMembers.find(
                t => t.visible && t.dataset?.treeHidden != "true"
              ) ||
              (G.tabs || []).find(
                t => t.visible && t.dataset?.treeHidden != "true"
              ) ||
              null
            : null;

        let parent = null;
        let insertAfter = this._findLastRootBeforePos(
          service,
          firstPos,
          movingSet
        );
        if (!isExternal && logicalTab) {
          const existingParent = service.getParent(logicalTab);
          if (
            existingParent &&
            existingParent.group == G &&
            !movingSet.has(existingParent) &&
            existingParent._tPos < firstPos
          ) {
            parent = existingParent;
            insertAfter = null;
          }
        }

        let dropElement;
        let dropBefore;
        let shouldDropIntoCollapsedTabGroup = false;
        let dropIntoNoncontiguousGroupLabel = false;
        if (isCollapsed) {
          dropElement = G.labelElement || groupEntry.rawEl;
          dropBefore = false;
          shouldDropIntoCollapsedTabGroup = true;
          dropIntoNoncontiguousGroupLabel = isNoncontiguous;
        } else if (isNoncontiguous) {
          dropElement = G.labelElement || groupEntry.rawEl;
          dropBefore = false;
          dropIntoNoncontiguousGroupLabel = true;
        } else {
          // Expanded contiguous group: target G.tabs[0] with dropBefore = true
          // (preserves sole-tab self-drop and inserts at start of group).
          dropElement = G.tabs?.[0] || G.labelElement || groupEntry.rawEl;
          dropBefore = true;
        }

        const slotRow = firstVisible
          ? firstVisible.splitview || firstVisible
          : null;
        return finalize({
          mode: "group",
          dropElement,
          dropBefore,
          newDropElementIndex: fallbackIndex,
          targetGroup: G,
          headerTargetGroup: G,
          shouldDropIntoCollapsedTabGroup,
          dropIntoNoncontiguousGroupLabel,
          placement: {
            mode: "group",
            group: G,
            targetGroup: G,
            headerTargetGroup: G,
            parent,
            insertAfter,
            slotRow,
            slotEdge: slotRow ? "before" : null,
            inGroup: Boolean(slotRow),
            targetLevel: firstVisible
              ? this._clampVisualLevel(service.getLevel(firstVisible))
              : 0,
          },
        });
      };

      // Case 1: Pointer is on a native <tab-group> header (contiguous OR noncontiguous).
      if (hitEntry?.kind === "group-label") {
        const G = hitEntry.group;
        const relY =
          hitRect.height > 0
            ? (event.clientY - hitRect.top) / hitRect.height
            : 0.5;
        if (relY < 0.2) {
          return makeGroupHeaderBefore(hitEntry, hitIndex);
        }
        if (G.collapsed && !G.hasActiveTab && relY > 0.8) {
          return makeCollapsedGroupAfter(hitEntry, hitIndex);
        }
        return makeGroupHeaderInto(hitEntry);
      }

      // Check parent-to-descendant swap before falling through when hovering a
      // descendant (descendants are in movingSet and excluded from entries).
      if (!isExternal && !hitEntry) {
        const swapTarget = this._getDescendantSwapTarget(
          tabContainer,
          event,
          draggedTab
        );
        if (swapTarget) {
          return makeSwapResult(swapTarget);
        }
      }

      // Case 2: Pointer is on a tab or split-view row.
      if (hitEntry?.kind === "tab") {
        const tab = hitEntry.tab;
        const row = hitEntry.moveEl;
        const relY =
          hitRect.height > 0
            ? (event.clientY - hitRect.top) / hitRect.height
            : 0.5;
        const edgeRatio = hitEntry.isVirtualGroup ? 0.18 : 0.25;
        const inMiddle = relY >= edgeRatio && relY <= 1 - edgeRatio;

        if (inMiddle && canAttachCandidate(tab)) {
          const insertAtTop = this._shouldInsertDroppedAtTop();
          return finalize({
            mode: "attach",
            dropElement: row,
            dropBefore: false,
            newDropElementIndex: fallbackIndex,
            targetGroup: tab.group || null,
            headerTargetGroup: null,
            shouldDropIntoCollapsedTabGroup: false,
            dropIntoNoncontiguousGroupLabel: false,
            placement: {
              parent: tab,
              swapParentToDescendant: false,
              mode: "attach",
              targetGroup: tab.group || null,
              targetLevel: this._clampVisualLevel(service.getLevel(tab) + 1),
              insertAfter: insertAtTop
                ? null
                : service
                    .getChildren(tab)
                    .findLast(
                      child => child != logicalTab && !movingSet.has(child)
                    ) || null,
            },
          });
        }

        const isBefore = relY < 0.5;
        const tabGroup = tab.group || null;
        if (isBefore) {
          const prevEntry = hitIndex > 0 ? entries[hitIndex - 1] : null;
          const prevTabEntry = this._findNeighborTabEntry(
            entries,
            hitIndex - 1,
            -1
          );
          const prevTab = prevTabEntry?.tab || null;
          const prevTabIndex = prevTabEntry
            ? entries.indexOf(prevTabEntry)
            : -1;
          const hasCollapsedIntervening = this._hasCollapsedGroupBetween(
            entries,
            prevTabIndex,
            hitIndex
          );
          const isFirstMemberOfGroup = Boolean(
            tabGroup &&
              ((prevEntry?.kind === "group-label" &&
                prevEntry.group === tabGroup) ||
                prevTab?.group !== tabGroup)
          );
          const isBetweenSameGroupMembers = Boolean(
            tabGroup && prevTab?.group === tabGroup && !hasCollapsedIntervening
          );
          const targetGroup =
            isFirstMemberOfGroup || isBetweenSameGroupMembers
              ? tabGroup
              : null;

          let slotRow;
          let slotEdge;
          if (
            !prevTabEntry ||
            isFirstMemberOfGroup ||
            prevTab?.group !== tabGroup ||
            prevEntry?.kind === "group-label" ||
            this._isStuckAtTop(prevTabEntry.moveEl)
          ) {
            slotRow = row;
            slotEdge = "before";
          } else {
            slotRow = prevTabEntry.moveEl;
            slotEdge = "after";
          }

          return makeSlotBetween({
            prevTab,
            nextTab: tab,
            slotRow,
            slotEdge,
            targetGroup,
            dropElement: row,
            dropBefore: true,
            newDropElementIndex: hitEntry.elementIndex,
            hasCollapsedIntervening,
          });
        }

        // Bottom edge (after `tab`):
        const nextEntry =
          hitIndex + 1 < entries.length ? entries[hitIndex + 1] : null;
        const nextTabEntry = this._findNeighborTabEntry(
          entries,
          hitIndex + 1,
          1
        );
        const nextTab = nextTabEntry?.tab || null;
        const nextTabIndex = nextTabEntry
          ? entries.indexOf(nextTabEntry)
          : entries.length;
        const hasCollapsedIntervening = this._hasCollapsedGroupBetween(
          entries,
          hitIndex,
          nextTabIndex
        );
        // Bottom 25% of ANY member of G (including g_last) stays INTO G.
        const targetGroup = tabGroup;
        let slotRow = row;
        let slotEdge = "after";
        if (this._isStuckAtTop(row)) {
          if (
            targetGroup &&
            nextTabEntry &&
            nextTab?.group === targetGroup &&
            nextEntry?.kind !== "group-label"
          ) {
            slotRow = nextTabEntry.moveEl;
            slotEdge = "before";
          } else if (!targetGroup && nextEntry) {
            slotRow = nextEntry.moveEl;
            slotEdge = "before";
          }
        }
        return makeSlotBetween({
          prevTab: tab,
          nextTab,
          slotRow,
          slotEdge,
          targetGroup,
          dropElement: row,
          dropBefore: false,
          newDropElementIndex: hitEntry.elementIndex + 1,
          hasCollapsedIntervening,
        });
      }

      // Case 3: Pointer is in a CSS margin gap, above the first item, or past strip end.
      const prevEntry = prevIndex >= 0 ? entries[prevIndex] : null;
      const nextEntry = nextIndex >= 0 ? entries[nextIndex] : null;

      // Above first item
      if (!prevEntry && nextEntry) {
        if (nextEntry.kind === "group-label") {
          return makeGroupHeaderBefore(nextEntry, nextIndex);
        }
        return makeSlotBetween({
          prevTab: null,
          nextTab: nextEntry.tab,
          slotRow: nextEntry.moveEl,
          slotEdge: "before",
          targetGroup: null,
          dropElement: nextEntry.rawEl,
          dropBefore: true,
          newDropElementIndex: nextEntry.elementIndex,
        });
      }

      // Past strip end: always OUTSIDE any trailing group, after G.
      if (prevEntry && !nextEntry) {
        if (prevEntry.kind === "group-label") {
          return makeCollapsedGroupAfter(prevEntry, prevIndex);
        }
        const prevGroup = prevEntry.tab.group || null;
        const dropEl =
          prevGroup && !prevGroup.noncontiguous ? prevGroup : prevEntry.rawEl;
        return makeSlotBetween({
          prevTab: prevEntry.tab,
          nextTab: null,
          slotRow: prevEntry.moveEl,
          slotEdge: "after",
          targetGroup: null,
          dropElement: dropEl,
          dropBefore: false,
          newDropElementIndex: prevEntry.elementIndex + 1,
          forceRootIndex: prevGroup ? prevEntry.tab._tPos + 1 : null,
        });
      }

      // Thin margin gap between prevEntry and nextEntry (e.g. 6.67px above group header).
      if (nextEntry?.kind === "group-label") {
        return makeGroupHeaderBefore(nextEntry, nextIndex);
      }
      if (prevEntry?.kind === "group-label") {
        const G = prevEntry.group;
        if (G.collapsed && !G.hasActiveTab) {
          return makeCollapsedGroupAfter(prevEntry, prevIndex);
        }
        // Between expanded header and its first member -> INTO G before g0.
        if (nextEntry?.kind === "tab" && nextEntry.tab.group === G) {
          return makeSlotBetween({
            prevTab:
              this._findNeighborTabEntry(entries, prevIndex - 1, -1)?.tab ||
              null,
            nextTab: nextEntry.tab,
            slotRow: nextEntry.moveEl,
            slotEdge: "before",
            targetGroup: G,
            dropElement: nextEntry.rawEl,
            dropBefore: true,
            newDropElementIndex: nextEntry.elementIndex,
          });
        }
      }

      // Between two tabs
      const prevTabEntry =
        prevEntry?.kind === "tab"
          ? prevEntry
          : this._findNeighborTabEntry(entries, prevIndex, -1);
      const nextTabEntry =
        nextEntry?.kind === "tab"
          ? nextEntry
          : this._findNeighborTabEntry(entries, nextIndex, 1);
      const prevTab = prevTabEntry?.tab || null;
      const nextTab = nextTabEntry?.tab || null;
      const sameGroup =
        prevTab?.group && prevTab.group === nextTab?.group
          ? prevTab.group
          : null;
      const slotRow =
        !prevTabEntry ||
        !sameGroup && prevTab?.group !== nextTab?.group ||
        this._isStuckAtTop(prevTabEntry.moveEl)
          ? nextTabEntry?.moveEl || prevTabEntry?.moveEl || null
          : prevTabEntry.moveEl;
      const slotEdge =
        slotRow === nextTabEntry?.moveEl && slotRow !== prevTabEntry?.moveEl
          ? "before"
          : "after";
      return makeSlotBetween({
        prevTab,
        nextTab,
        slotRow,
        slotEdge,
        targetGroup: sameGroup,
        dropElement: nextTabEntry?.rawEl || prevTabEntry?.rawEl || null,
        dropBefore: Boolean(nextTabEntry),
        newDropElementIndex: nextTabEntry
          ? nextTabEntry.elementIndex
          : (prevTabEntry?.elementIndex ?? fallbackIndex) + 1,
      });
    },

    // How far the gesture has travelled along the inline axis since it began,
    // in CSS pixels. Same-window drags use fractional viewport clientX;
    // cross-window drags anchor clientX on first entry into this window so
    // mixed-scale multi-monitor boundaries (e.g. 1.5x eDP-1 <-> 1.0x DP-3)
    // never inject cross-output screenX offsets into tree indentation.
    _getHorizontalDrag(draggedTab, event) {
      const dragData = draggedTab?._dragData;
      if (!event || !dragData) {
        return 0;
      }
      let delta = 0;
      if (
        draggedTab.documentGlobal === window &&
        typeof dragData.clientX == "number"
      ) {
        delta = event.clientX - dragData.clientX;
      } else if (draggedTab.documentGlobal !== window) {
        if (dragData.crossWindowAnchorWin !== window) {
          dragData.crossWindowAnchorWin = window;
          dragData.crossWindowAnchorClientX = event.clientX;
        }
        delta = event.clientX - dragData.crossWindowAnchorClientX;
      } else if (typeof dragData.screenX == "number") {
        delta = event.screenX - dragData.screenX;
      }
      return this._isRTL() ? -delta : delta;
    },

    // A vertical drag follows the next row's depth, or root at the end;
    // deliberate horizontal movement (at least one full indent unit) adjusts it
    // within the levels allowed by neighboring rows.
    _chooseLevel(service, prev, next, draggedTab, event) {
      const prevLevel = service.getLevel(prev);
      const steps = Math.trunc(
        this._getHorizontalDrag(draggedTab, event) / this._getIndentUnit()
      );
      const minLevel = next ? service.getLevel(next) : 0;
      const maxLevel = prevLevel + 1;
      const baseLevel = controller._getActiveViewportBaseLevel?.() || 0;
      const neutral = next ? minLevel : Math.min(baseLevel, maxLevel);
      return Math.max(minLevel, Math.min(neutral + steps, maxLevel));
    },

    // Gesture placement is captured before native cleanup deletes _dragData.
    // External moves instead resolve placement from the final flat order.
    _resolvePlacement(draggedTab, event, state) {
      const service = this._getService(window.gBrowser.tabContainer);
      const draggedItem = draggedTab;
      draggedTab = this._getLogicalTab(draggedTab);
      if (!service || !draggedTab || draggedTab.pinned) {
        return null;
      }
      if (event && state?.placement) {
        if (state.placement.preserveExisting) {
          return state.placement;
        }
        const { parent, insertAfter, swapParentToDescendant } = state.placement;
        const movingSet = this._getMovingSet(draggedTab, state);
        if (
          swapParentToDescendant &&
          parent?.isConnected &&
          !parent.closing &&
          !parent.pinned &&
          parent.documentGlobal == window &&
          parent != draggedTab
        ) {
          return state.placement;
        }
        if (
          [parent, insertAfter].every(
            tab =>
              !tab ||
              (tab.isConnected &&
                !tab.closing &&
                !tab.pinned &&
                tab.documentGlobal == window &&
                !movingSet.has(tab))
          )
        ) {
          return state.placement;
        }
      }
      const tabs = Array.from(window.gBrowser.tabs);
      const draggedIndex = tabs.indexOf(draggedTab);
      if (draggedIndex < 0) {
        return null;
      }
      const movingSet = this._getMovingSet(draggedTab, state);

      let prev = null;
      for (let i = draggedIndex - 1; i >= 0; i -= 1) {
        if (this._isPlacementCandidate(tabs[i], movingSet)) {
          prev = tabs[i];
          break;
        }
      }
      if (!prev) {
        return { parent: null, insertAfter: null };
      }

      let next = null;
      for (let i = draggedIndex + 1; i < tabs.length; i += 1) {
        if (this._isPlacementCandidate(tabs[i], movingSet)) {
          next = tabs[i];
          break;
        }
      }

      return this._placementBetween(
        service,
        prev,
        next,
        draggedItem,
        event,
        movingSet
      );
    },

    _placementBetween(service, prev, next, draggedItem, event, movingSet) {
      const slotRow = prev || next || null;
      const slotEdge = prev ? "after" : next ? "before" : null;
      if (!prev) {
        return {
          parent: null,
          insertAfter: null,
          mode: "slot",
          slotRow,
          slotEdge,
          targetLevel: 0,
        };
      }
      const prevLevel = service.getLevel(prev);
      const level = this._chooseLevel(service, prev, next, draggedItem, event);
      const isGroupDrag = Boolean(
        window.gBrowser?.isTabGroupLabel?.(draggedItem) && draggedItem?.group
      );
      const groupSampleTab = isGroupDrag ? draggedItem.group.tabs?.[0] || null : null;
      const logicalTab = isGroupDrag
        ? groupSampleTab
        : this._getLogicalTab(draggedItem);
      const ignoreSubtreeHeight = isGroupDrag || !!(event?.ctrlKey || event?.altKey);
      const allowCrossWindow =
        (isGroupDrag && draggedItem.documentGlobal != window) ||
        (!!logicalTab && logicalTab.documentGlobal != window);
      const canAttachTo = candidateParent => {
        if (!candidateParent) {
          return true;
        }
        if (isGroupDrag) {
          if (
            candidateParent.pinned ||
            candidateParent.closing ||
            movingSet.has(candidateParent) ||
            service.getAncestors(candidateParent).some(anc => movingSet.has(anc))
          ) {
            return false;
          }
          return (
            !groupSampleTab ||
            service.canAttachTab(groupSampleTab, candidateParent, {
              ignoreSubtreeHeight: true,
              allowCrossWindow,
            })
          );
        }
        return (
          !logicalTab ||
          service.canAttachTab(logicalTab, candidateParent, {
            ignoreSubtreeHeight,
            allowCrossWindow,
          })
        );
      };

      const buildResult = targetLevel => {
        if (targetLevel > prevLevel) {
          return {
            parent: prev,
            insertAfter: null,
            mode: "slot",
            slotRow: prev,
            slotEdge: "after",
            targetLevel: prevLevel + 1,
          };
        }
        const chain = [prev, ...service.getAncestors(prev)];
        const atLevel = wanted => chain[prevLevel - wanted] || null;
        if (targetLevel <= 0) {
          return {
            parent: null,
            insertAfter: atLevel(0),
            mode: "slot",
            slotRow: prev,
            slotEdge: "after",
            targetLevel: 0,
          };
        }
        const parent = atLevel(targetLevel - 1);
        if (!parent || movingSet.has(parent)) {
          return null;
        }
        return {
          parent,
          insertAfter: atLevel(targetLevel),
          mode: "slot",
          slotRow: prev,
          slotEdge: "after",
          targetLevel,
        };
      };

      const minLevel = next ? service.getLevel(next) : 0;
      for (let candidateLevel = level; candidateLevel >= minLevel; candidateLevel--) {
        const result = buildResult(candidateLevel);
        if (result && canAttachTo(result.parent)) {
          return result;
        }
      }
      return buildResult(minLevel);
    },

    _applyPlacement(draggedTab, placement) {
      const service = this._getService(window.gBrowser.tabContainer);
      draggedTab = this._getLogicalTab(draggedTab);
      if (!service || !draggedTab || !placement) {
        return false;
      }
      const { parent, insertAfter, swapParentToDescendant } = placement;
      if (swapParentToDescendant && parent) {
        return service.moveSoloParentUnderDescendant(
          draggedTab,
          parent,
          insertAfter ? { insertAfter } : { index: 0 }
        );
      }
      if (parent) {
        return service.attachTab(
          draggedTab,
          parent,
          insertAfter ? { insertAfter } : { index: 0 }
        );
      }

      service.detachTab(draggedTab);
      const roots = service.getRootTabs(window);
      const currentIndex = roots.indexOf(draggedTab);
      let target = 0;
      if (insertAfter) {
        const anchorIndex = roots.indexOf(insertAfter);
        if (anchorIndex >= 0) {
          target = anchorIndex + 1;
        }
      }
      if (currentIndex >= 0 && currentIndex < target) {
        target -= 1;
      }
      if (currentIndex != target) {
        service.moveTabSubtree(draggedTab, target);
      }
      return true;
    },

    _getRowBounds(tab, activeDragData = null) {
      const row = tab.splitview || tab;
      if (
        !row._moveTogetherSelectedTabsData &&
        window.gBrowser?.tabContainer?.hasAttribute("movingtab")
      ) {
        const dragData = activeDragData || this._currentDragData;
        const base = dragData?.baseClientRects?.get?.(row);
        if (base && base.height > 0) {
          const scrollDelta =
            typeof dragData.scrollDelta == "number"
              ? dragData.scrollDelta
              : window.gBrowser.tabContainer.arrowScrollbox.scrollPosition -
                (dragData.baseScrollPos || 0);
          return {
            top: base.top - scrollDelta,
            bottom: base.bottom - scrollDelta,
            height: base.height,
          };
        }
      }
      const cachedRect = window.windowUtils?.getBoundsWithoutFlushing?.(row);
      const rect =
        cachedRect && (cachedRect.height > 0 || cachedRect.width > 0)
          ? cachedRect
          : row.getBoundingClientRect();
      if (row._moveTogetherSelectedTabsData) {
        return {
          top: rect.top,
          bottom: rect.bottom,
          height: rect.height,
        };
      }
      if (!window.gBrowser?.tabContainer?.hasAttribute("movingtab")) {
        return {
          top: rect.top,
          bottom: rect.bottom,
          height: rect.height,
        };
      }
      if (typeof row._dragTargetShift == "number") {
        return {
          top: rect.top - row._dragTargetShift,
          bottom: rect.bottom - row._dragTargetShift,
          height: rect.height,
        };
      }
      const inlineTransform = row.style?.transform || "";
      if (!inlineTransform || inlineTransform == "none") {
        return {
          top: rect.top,
          bottom: rect.bottom,
          height: rect.height,
        };
      }
      const match = /^translateY\(([+-]?(?:\d+\.?\d*|\.\d+))px\)$/.exec(
        inlineTransform.trim()
      );
      if (match) {
        const dy = Number(match[1]) || 0;
        return {
          top: rect.top - dy,
          bottom: rect.bottom - dy,
          height: rect.height,
        };
      }
      // Native gap animation must not change which row the pointer targets.
      const transform = new window.DOMMatrixReadOnly(
        window.getComputedStyle(row).transform
      );
      return {
        top: rect.top - transform.m42,
        bottom: rect.bottom - transform.m42,
        height: rect.height,
      };
    },

    _findCandidateNeighborsByY(candidates, clientY, movingSet = new Set()) {
      let hit = null;
      let prev = null;
      let next = null;
      if (!candidates.length) {
        return { hit, prev, next };
      }

      const stickyRows = controller._stickyRows;
      if (stickyRows?.size) {
        for (const row of stickyRows) {
          const tab = this._getLogicalTab(row);
          if (!this._isPlacementCandidate(tab, movingSet)) {
            continue;
          }
          const rect = this._getRowBounds(tab);
          if (
            rect.height &&
            clientY >= rect.top + rect.height / 4 &&
            clientY <= rect.bottom - rect.height / 4
          ) {
            hit = tab;
            break;
          }
        }
      }

      let lo = 0;
      let hi = candidates.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        let index = -1;
        let rect = null;
        for (let step = 0; mid - step >= lo || mid + step <= hi; step++) {
          for (const candidateIndex of step === 0
            ? [mid]
            : [mid + step, mid - step]) {
            if (candidateIndex < lo || candidateIndex > hi) {
              continue;
            }
            const tab = candidates[candidateIndex];
            if (stickyRows?.has(tab.splitview || tab)) {
              continue;
            }
            const candidateRect = this._getRowBounds(tab);
            if (candidateRect.height) {
              index = candidateIndex;
              rect = candidateRect;
              break;
            }
          }
          if (index >= 0) {
            break;
          }
        }
        if (index < 0 || !rect) {
          for (let i = lo; i <= hi; i++) {
            const tab = candidates[i];
            const r = this._getRowBounds(tab);
            if (!r.height) {
              continue;
            }
            if (
              !hit &&
              clientY >= r.top + r.height / 4 &&
              clientY <= r.bottom - r.height / 4
            ) {
              hit = tab;
            }
            if (r.top + r.height / 2 <= clientY) {
              prev = tab;
            } else {
              next ??= tab;
              break;
            }
          }
          break;
        }

        const tab = candidates[index];
        if (
          !hit &&
          clientY >= rect.top + rect.height / 4 &&
          clientY <= rect.bottom - rect.height / 4
        ) {
          hit = tab;
        }
        if (rect.top + rect.height / 2 <= clientY) {
          prev = tab;
          lo = index + 1;
        } else {
          next = tab;
          hi = index - 1;
        }
      }
      return { hit, prev, next };
    },

    _getDescendantSwapTarget(tabContainer, event, draggedTab) {
      const logicalTab = this._getLogicalTab(draggedTab);
      if (
        !this._isEnabled(tabContainer) ||
        !Services.prefs.getBoolPref(
          PREF_MOVE_SOLO_ON_DROP_PARENT_TO_DESCENDANT,
          true
        ) ||
        !logicalTab?.classList?.contains("tabbrowser-tab") ||
        logicalTab.pinned ||
        draggedTab?.multiselected ||
        event?.ctrlKey ||
        event?.altKey ||
        draggedTab?.container != tabContainer ||
        this._isDropIntoPinnedArea(tabContainer, event)
      ) {
        return null;
      }
      const service = this._getService(tabContainer);
      if (!service) {
        return null;
      }
      for (const tab of service.getDescendants(logicalTab)) {
        if (
          !tab ||
          !tab.classList?.contains("tabbrowser-tab") ||
          tab.pinned ||
          tab.closing ||
          tab.hidden ||
          !tab.visible ||
          tab.dataset?.treeHidden == "true" ||
          (tab.splitview && tab.splitview.tabs?.[0] != tab) ||
          !service.canSwapParentToDescendant(logicalTab, tab)
        ) {
          continue;
        }
        const rect = this._getRowBounds(tab);
        if (
          rect.height &&
          event.clientY >= rect.top + rect.height / 4 &&
          event.clientY <= rect.bottom - rect.height / 4
        ) {
          return tab;
        }
      }
      return null;
    },

    getAttachTarget(tabContainer, event, draggedTab, state = null) {
      this._currentDragData = draggedTab?._dragData || null;
      const isGroupDrag = Boolean(
        window.gBrowser?.isTabGroupLabel?.(draggedTab) && draggedTab?.group
      );
      if (isGroupDrag) {
        if (
          !this._isEnabled(tabContainer) ||
          draggedTab._dragData?.groupNestTarget ||
          this._isDropIntoPinnedArea(tabContainer, event)
        ) {
          return null;
        }
        const service = this._getService(tabContainer);
        const draggedGroup = draggedTab.group;
        const movingSet = new Set(draggedGroup.allDescendantTabs || []);
        const sampleTab = draggedGroup.tabs?.[0] || null;
        const allowCrossWindow = draggedTab.container != tabContainer;
        const canAttachGroup = tab =>
          !tab.pinned &&
          !tab.closing &&
          !movingSet.has(tab) &&
          !service.getAncestors(tab).some(anc => movingSet.has(anc)) &&
          (!sampleTab ||
            service.canAttachTab(sampleTab, tab, {
              ignoreSubtreeHeight: true,
              allowCrossWindow,
            }));
        const dragData = draggedTab._dragData || null;
        const snapshot = this._getVerticalStripEntries(
          tabContainer,
          dragData,
          movingSet,
          { baseClientRects: dragData?.baseClientRects || null }
        );
        const { hitEntry, hitRect } = this._resolveVerticalStripHit(
          snapshot,
          event.clientY,
          dragData?.scrollDelta || 0,
          tabContainer.hasAttribute("movingtab")
        );
        if (hitEntry?.kind === "tab" && hitRect?.height > 0) {
          const edgeRatio = hitEntry.isVirtualGroup ? 0.18 : 0.25;
          const relY = (event.clientY - hitRect.top) / hitRect.height;
          if (
            relY >= edgeRatio &&
            relY <= 1 - edgeRatio &&
            canAttachGroup(hitEntry.tab)
          ) {
            return hitEntry.tab;
          }
        }
        return null;
      }
      const logicalTab = this._getLogicalTab(draggedTab);
      if (
        !this._isEnabled(tabContainer) ||
        !logicalTab?.classList?.contains("tabbrowser-tab") ||
        logicalTab.pinned ||
        this._isDropIntoPinnedArea(tabContainer, event)
      ) {
        return null;
      }
      const dragData = draggedTab?._dragData || logicalTab._dragData || null;
      const modifiersMask =
        (event?.shiftKey ? 1 : 0) |
        (event?.altKey ? 2 : 0) |
        (event?.ctrlKey ? 4 : 0);
      const cached = !state && dragData?.treeDragClassification;
      if (
        cached &&
        cached.clientY === event?.clientY &&
        cached.clientX === event?.clientX &&
        cached.modifiersMask === modifiersMask &&
        cached.scrollDelta === (dragData?.scrollDelta || 0)
      ) {
        return cached.mode === "attach" ? cached.placement?.parent || null : null;
      }
      const classified = this.classifyVerticalDragOver(
        tabContainer,
        event,
        draggedTab,
        {
          baseClientRects: dragData?.baseClientRects || null,
          scrollDelta: dragData?.scrollDelta || 0,
          state,
        }
      );
      return classified.mode === "attach"
        ? classified.placement?.parent || null
        : null;
    },

    _getNativeDropGap(dragData, tabs, movingSet, logicalDraggedTab = null) {
      if (typeof dragData?.dropBefore != "boolean") {
        return null;
      }
      const dropElement = dragData.dropElement;
      const dropTab = this._getLogicalTab(dropElement);
      const isGroupLabel = window.gBrowser.isTabGroupLabel(dropElement);
      let dropGroup = null;
      if (window.gBrowser.isTabGroup(dropElement)) {
        dropGroup = dropElement;
      } else if (isGroupLabel) {
        dropGroup = dropElement.group;
      }
      const joiningGroup =
        isGroupLabel &&
        dropGroup?.isConnected &&
        dropGroup.documentGlobal == window &&
        (dragData.shouldDropIntoCollapsedTabGroup ||
          dragData.dropIntoNoncontiguousGroupLabel ||
          (!dragData.dropBefore && !dropGroup.collapsed));
      let index;
      let atStart = false;
      if (
        dropGroup?.isConnected &&
        dropGroup.documentGlobal == window &&
        dropGroup.tabs.length
      ) {
        const stationaryMembers = dropGroup.tabs.filter(
          tab => !movingSet.has(tab)
        );
        const anchorMembers = stationaryMembers.length
          ? stationaryMembers
          : dropGroup.tabs;
        atStart =
          Boolean(dragData.dropIntoNoncontiguousGroupLabel) ||
          (!(isGroupLabel && dragData.shouldDropIntoCollapsedTabGroup) &&
            (dragData.dropBefore || (isGroupLabel && !dropGroup.collapsed)));
        index = atStart
          ? anchorMembers[0]._tPos
          : anchorMembers.at(-1)._tPos + 1;
      } else if (tabs.includes(dropTab) && !movingSet.has(dropTab)) {
        index = dropTab._tPos + (dragData.dropBefore ? 0 : 1);
      } else {
        return null;
      }
      const logicalTabs = tabs.filter(
        tab =>
          !tab.pinned &&
          !tab.closing &&
          !movingSet.has(tab) &&
          this._getLogicalTab(tab) == tab
      );
      const previous = logicalTabs.findLast(tab => tab._tPos < index);
      const following = logicalTabs.find(tab => tab._tPos >= index);
      if (
        dropGroup ||
        (previous?.group != following?.group &&
          ((previous?.group?.collapsed && !previous.group.noncontiguous) ||
            (following?.group?.collapsed && !following.group.noncontiguous)))
      ) {
        // Hidden group members still delimit root-level insertion gaps, unless
        // joining a group whose member already owns the dragged child.
        const service = this._getService(window.gBrowser.tabContainer);
        const firstVisibleMember =
          dropGroup && (!dropGroup.collapsed || dropGroup.hasActiveTab)
            ? dropGroup.tabs.find(
                t =>
                  !movingSet.has(t) &&
                  t.visible &&
                  t.dataset?.treeHidden != "true"
              ) || null
            : null;
        const visualMeta = joiningGroup
          ? {
              mode: "group",
              group: dropGroup,
              targetGroup: dropGroup,
              headerTargetGroup: dropGroup,
              slotRow: firstVisibleMember
                ? firstVisibleMember.splitview || firstVisibleMember
                : null,
              slotEdge: firstVisibleMember ? "before" : null,
              inGroup: Boolean(firstVisibleMember),
              targetLevel: firstVisibleMember
                ? this._clampVisualLevel(service.getLevel(firstVisibleMember))
                : 0,
            }
          : dropGroup
            ? {
                mode: "slot",
                targetGroup: null,
                slotRow: dropGroup.labelContainerElement || null,
                slotEdge: dragData.dropBefore ? "before" : "after",
                inGroup: false,
                targetLevel: 0,
              }
            : {
                mode: "slot",
                targetGroup: null,
                slotRow:
                  (following && following.visible
                    ? following.splitview || following
                    : previous?.splitview || previous) || null,
                slotEdge: following && following.visible ? "before" : "after",
                inGroup: false,
                targetLevel: 0,
              };
        if (joiningGroup && logicalDraggedTab && service) {
          const existingParent = service.getParent(logicalDraggedTab);
          if (
            existingParent &&
            existingParent.group == dropGroup &&
            !movingSet.has(existingParent) &&
            existingParent._tPos < index
          ) {
            return {
              index,
              placement: {
                ...visualMeta,
                parent: existingParent,
                insertAfter: atStart
                  ? null
                  : service
                      .getChildren(existingParent)
                      .findLast(
                        tab => !movingSet.has(tab) && tab._tPos < index
                      ) || null,
              },
            };
          }
        }
        return {
          index,
          placement: {
            ...visualMeta,
            parent: null,
            insertAfter: this._findLastRootBeforePos(service, index, movingSet),
          },
        };
      }
      return { index };
    },

    // The middle half attaches to the row; edges follow the native insertion
    // gap, retaining both its parent and its preceding sibling.
    _previewDropPlacement(event, draggedTab, state = null) {
      this._currentDragData = draggedTab?._dragData || null;
      const tabContainer = window.gBrowser.tabContainer;
      const service = this._getService(tabContainer);
      const isGroupDrag = Boolean(
        window.gBrowser?.isTabGroupLabel?.(draggedTab) && draggedTab?.group
      );
      if (isGroupDrag) {
        if (
          !this._isEnabled(tabContainer) ||
          draggedTab._dragData?.groupNestTarget ||
          this._isDropIntoPinnedArea(tabContainer, event)
        ) {
          return null;
        }
        const draggedGroup = draggedTab.group;
        const movingSet = new Set(draggedGroup.allDescendantTabs || []);
        const parent = this.getAttachTarget(
          tabContainer,
          event,
          draggedTab,
          state
        );
        if (parent) {
          const insertAtTop = this._shouldInsertDroppedAtTop();
          return {
            parent,
            swapParentToDescendant: false,
            mode: "attach",
            targetLevel: this._clampVisualLevel(service.getLevel(parent) + 1),
            insertAfter: insertAtTop
              ? null
              : service
                  .getChildren(parent)
                  .findLast(tab => !movingSet.has(tab)) || null,
          };
        }
        const dragData = draggedTab._dragData || null;
        const snapshot = this._getVerticalStripEntries(
          tabContainer,
          dragData,
          movingSet,
          { baseClientRects: dragData?.baseClientRects || null }
        );
        const { entries } = snapshot;
        const { hitEntry, hitIndex, hitRect, prevIndex, nextIndex } =
          this._resolveVerticalStripHit(
            snapshot,
            event.clientY,
            dragData?.scrollDelta || 0,
            tabContainer.hasAttribute("movingtab")
          );
        let prev = null;
        let next = null;
        if (hitEntry?.kind === "tab" && hitRect) {
          if (event.clientY < hitRect.top + hitRect.height / 2) {
            next = hitEntry.tab;
            prev =
              this._findNeighborTabEntry(entries, hitIndex - 1, -1)?.tab ||
              null;
          } else {
            prev = hitEntry.tab;
            next =
              this._findNeighborTabEntry(entries, hitIndex + 1, 1)?.tab || null;
          }
        } else {
          prev = this._findNeighborTabEntry(entries, prevIndex, -1)?.tab || null;
          next = this._findNeighborTabEntry(entries, nextIndex, 1)?.tab || null;
        }
        const placement = this._placementBetween(
          service,
          prev,
          next,
          draggedTab,
          event,
          movingSet
        );
        if (placement) {
          placement.targetLevel = this._clampVisualLevel(
            placement.targetLevel ?? 0
          );
          if (placement.slotRow?.splitview) {
            placement.slotRow = placement.slotRow.splitview;
          }
        }
        return placement;
      }
      const logicalTab = this._getLogicalTab(draggedTab);
      if (
        !this._isEnabled(tabContainer) ||
        !logicalTab?.classList?.contains("tabbrowser-tab") ||
        logicalTab.pinned ||
        this._isDropIntoPinnedArea(tabContainer, event)
      ) {
        return null;
      }
      const dragData = draggedTab._dragData || logicalTab._dragData || null;
      const modifiersMask =
        (event?.shiftKey ? 1 : 0) |
        (event?.altKey ? 2 : 0) |
        (event?.ctrlKey ? 4 : 0);
      const cached = !state && dragData?.treeDragClassification;
      if (
        cached &&
        cached.clientY === event?.clientY &&
        cached.clientX === event?.clientX &&
        cached.modifiersMask === modifiersMask &&
        cached.scrollDelta === (dragData?.scrollDelta || 0)
      ) {
        return cached.placement;
      }
      const classified = this.classifyVerticalDragOver(
        tabContainer,
        event,
        draggedTab,
        {
          baseClientRects: dragData?.baseClientRects || null,
          scrollDelta: dragData?.scrollDelta || 0,
          state,
        }
      );
      if (!state && dragData) {
        dragData.treeDragClassification = classified;
      }
      return classified.placement;
    },

    _previewExternalDropPlacement(event) {
      const tabContainer = window.gBrowser.tabContainer;
      if (
        !this._isEnabled(tabContainer) ||
        !event?.dataTransfer ||
        this._getDraggedTab(event) ||
        !Services.droppedLinkHandler.canDropLink(event, true) ||
        this._isDropIntoPinnedArea(tabContainer, event)
      ) {
        return null;
      }
      return this.classifyVerticalDragOver(tabContainer, event, null).placement;
    },

    _previewDropParent(event, draggedTab) {
      this._lastPreviewParent =
        this._previewDropPlacement(event, draggedTab)?.parent || null;
      return this._lastPreviewParent;
    },

    updateDragOver(tabContainer, event) {
      if (this._isEnabled(tabContainer)) {
        controller._updateDropTarget(event);
      }
    },

    _collectSubtreeTabs(rootTab, treeService) {
      rootTab = this._getLogicalTab(rootTab);
      if (!rootTab || !treeService) {
        return rootTab ? [rootTab] : [];
      }

      let descendants = [];
      try {
        descendants = treeService.getDescendants(rootTab);
      } catch (error) {
        descendants = [];
      }

      if (!descendants.length) {
        return [rootTab];
      }

      return [rootTab, ...descendants];
    },

    _toNativeMovingElements(tabs) {
      return [...new Set(tabs.map(tab => tab.splitview || tab))];
    },

    _dropElementContainsAnyTab(dropElement, tabs) {
      return (
        tabs.includes(dropElement) ||
        Array.from(dropElement?.tabs || []).some(tab => tabs.includes(tab))
      );
    },

    _isDropIntoPinnedArea(tabContainer, event) {
      const pinnedContainer = tabContainer?.pinnedTabsContainer;
      return !!pinnedContainer?.contains(event.target);
    },

    prepareDrop(tabContainer, event, { draggedTab, movingTabs, dropEffect }) {
      if (!draggedTab) {
        return null;
      }

      const logicalDraggedTab = this._getLogicalTab(draggedTab);
      const state = {
        movingTabs,
        crossWindowSnapshot: null,
        logicalDraggedTab,
        multiselect: false,
      };

      if (dropEffect != "move" || !this._isEnabled(tabContainer)) {
        return state;
      }

      if (window.gBrowser?.isTabGroupLabel?.(draggedTab) && draggedTab?.group) {
        if (!draggedTab._dragData?.groupNestTarget) {
          const groupPlacement = this._previewDropPlacement(
            event,
            draggedTab,
            state
          );
          if (groupPlacement?.parent) {
            state.groupAttachTab = groupPlacement.parent;
          } else if (groupPlacement && !groupPlacement.parent) {
            state.groupDetachFromTab = true;
          }
        }
        return state;
      }

      const sourceService =
        logicalDraggedTab?.documentGlobal?.gBrowser?.TreeTabsService;
      if (
        !sourceService ||
        !logicalDraggedTab?.classList?.contains("tabbrowser-tab") ||
        logicalDraggedTab.pinned
      ) {
        return state;
      }

      // Firefox moves selected tabs incrementally, so suppress fixup until the
      // native drop and transition-driven moves finish.
      this._suppressMoveFixup = true;
      this._dropPending = true;
      this._dropGeneration += 1;

      if (draggedTab.multiselected) {
        state.multiselect = true;
        const dragData = draggedTab._dragData || logicalDraggedTab._dragData;
        const selection = dragData?.treeSelection;
        const selectedTabs = (
          selection?.selectedTabs ||
          [
            ...new Set(
              movingTabs
                .map(item => this._getLogicalTab(item))
                .filter(
                  tab =>
                    tab?.classList?.contains("tabbrowser-tab") &&
                    !tab.pinned &&
                    !tab.closing
                )
            ),
          ].sort((a, b) => a._tPos - b._tPos)
        ).filter(tab => tab?.isConnected && !tab.closing && !tab.pinned);
        const selectedSet = new Set(selectedTabs);
        const detachChildren = !!(event.ctrlKey || event.altKey);
        state.detachChildren = detachChildren;

        if (detachChildren) {
          for (const tab of [...selectedTabs].reverse()) {
            for (const child of sourceService.getChildren(tab)) {
              if (!selectedSet.has(child)) {
                const parent = sourceService.getParent(tab);
                if (parent && !selectedSet.has(parent)) {
                  sourceService.attachTab(child, parent, { insertAfter: tab });
                } else {
                  sourceService.detachTab(child);
                }
              }
            }
          }
        }

        const roots = (
          selection?.roots ||
          selectedTabs.filter(
            tab =>
              !sourceService
                .getAncestors(tab)
                .some(ancestor => selectedSet.has(ancestor))
          )
        ).filter(tab => tab?.isConnected && !tab.closing && !tab.pinned);
        state.multiselectRoots = roots;

        const expandedTabs = detachChildren
          ? selectedTabs
          : roots.flatMap(root => this._collectSubtreeTabs(root, sourceService));
        const expandedElements = this._toNativeMovingElements(
          expandedTabs.length ? expandedTabs : selectedTabs
        );
        if (
          expandedElements.length &&
          !this._isDropIntoPinnedArea(tabContainer, event)
        ) {
          state.movingTabs = expandedElements;
        }
        if (
          dragData?.dropElement &&
          this._dropElementContainsAnyTab(dragData.dropElement, [
            ...this._getMovingSet(draggedTab, state),
          ])
        ) {
          dragData.dropElement = null;
        }
        if (draggedTab.container == tabContainer) {
          state.placement = this._previewDropPlacement(event, draggedTab, state);
        } else {
          state.crossWindowPlacement = this._previewDropPlacement(
            event,
            draggedTab,
            state
          );
          if (!detachChildren && roots.length) {
            state.crossWindowSnapshots = roots
              .map(root => sourceService.onTabDetached(root))
              .filter(Boolean);
          }
        }
        return state;
      }

      // Ctrl detaches the dragged tab's children before the move so they stay
      // behind instead of travelling with it. Alt does the same where Ctrl
      // turns the drag into a copy (Windows and Linux).
      if (event.ctrlKey || event.altKey) {
        sourceService.onTabMoved(logicalDraggedTab, { detachChildren: true });
        state.placement = this._previewDropPlacement(event, draggedTab, state);
        return state;
      }

      const subtreeTabs = this._collectSubtreeTabs(
        logicalDraggedTab,
        sourceService
      );
      const subtreeElements = this._toNativeMovingElements(subtreeTabs);
      const dragData = draggedTab._dragData || logicalDraggedTab._dragData;
      const swapTarget =
        draggedTab.container == tabContainer
          ? this._getDescendantSwapTarget(tabContainer, event, draggedTab)
          : null;
      if (swapTarget) {
        const insertAtTop = this._shouldInsertDroppedAtTop();
        state.movingTabs = [logicalDraggedTab.splitview || logicalDraggedTab];
        state.placement = {
          parent: swapTarget,
          swapParentToDescendant: true,
          mode: "attach",
          insertAfter: insertAtTop
            ? null
            : sourceService
                .getChildren(swapTarget)
                .findLast(tab => tab != logicalDraggedTab) || null,
        };
        if (dragData) {
          dragData.dropElement = swapTarget.splitview || swapTarget;
          dragData.dropBefore = false;
        }
        return state;
      }

      if (
        dragData?.dropElement &&
        this._dropElementContainsAnyTab(dragData.dropElement, subtreeTabs)
      ) {
        if (
          !Services.prefs.getBoolPref(
            PREF_MOVE_SOLO_ON_DROP_PARENT_TO_DESCENDANT,
            true
          ) ||
          this._dropElementContainsAnyTab(dragData.dropElement, [
            logicalDraggedTab,
          ])
        ) {
          dragData.dropElement = null;
          state.movingTabs = [logicalDraggedTab.splitview || logicalDraggedTab];
          state.placement = { preserveExisting: true };
          return state;
        }
        sourceService.onTabMoved(logicalDraggedTab, {
          detachChildren: true,
        });
        state.movingTabs = [logicalDraggedTab.splitview || logicalDraggedTab];
      } else if (
        subtreeElements.length > movingTabs.length &&
        !this._isDropIntoPinnedArea(tabContainer, event)
      ) {
        state.movingTabs = subtreeElements;
      }

      if (
        dragData?.dropElement &&
        this._dropElementContainsAnyTab(dragData.dropElement, [
          ...this._getMovingSet(draggedTab, state),
        ])
      ) {
        dragData.dropElement = null;
      }

      if (draggedTab.container == tabContainer) {
        state.placement = this._previewDropPlacement(event, draggedTab, state);
      } else {
        state.crossWindowPlacement = this._previewDropPlacement(
          event,
          draggedTab,
          state
        );
        if (subtreeTabs.length > 1) {
          state.crossWindowSnapshot =
            sourceService.onTabDetached(logicalDraggedTab);
        }
      }

      return state;
    },

    afterSameWindowDrop(
      tabContainer,
      event,
      { draggedTab, dropEffect, state }
    ) {
      if (dropEffect != "move" || !this._isEnabled(tabContainer)) {
        this._endDrop();
        return;
      }

      this._suppressMoveFixup = true;
      let changed = false;
      try {
        if (window.gBrowser?.isTabGroupLabel?.(draggedTab) && draggedTab?.group) {
          if (state?.groupDetachFromTab && draggedTab.group.parentTabId) {
            changed = draggedTab.group.detachFromParentTab() || changed;
          }
        } else if (state?.multiselect || draggedTab?.multiselected) {
          if (event && state?.multiselectRoots?.length) {
            const placement = this._resolvePlacement(draggedTab, event, state);
            if (placement && !placement.preserveExisting) {
              let currentInsertAfter = placement.insertAfter;
              for (const root of state.multiselectRoots) {
                if (!root?.isConnected || root.closing || root.pinned) {
                  continue;
                }
                const stepPlacement = {
                  parent: placement.parent,
                  insertAfter: currentInsertAfter,
                };
                if (this._applyPlacement(root, stepPlacement)) {
                  changed = true;
                  this._syncSubtreeStripPosition(root);
                  currentInsertAfter = root;
                }
              }
            }
          } else {
            // Rebuild links from the final strip order after external or
            // gesture-less multiselect moves.
            const moved = [
              ...new Set(
                (state?.movingTabs || [])
                  .flatMap(item => (item?.tabs?.length ? item.tabs : [item]))
                  .map(tab => tab?.splitview?.tabs?.[0] || tab)
              ),
            ]
              .filter(tab => tab?.isConnected && !tab.closing && !tab.pinned)
              .sort((a, b) => a._tPos - b._tPos);
            for (const tab of moved) {
              const placement = this._resolvePlacement(tab, null, null);
              if (placement && !placement.preserveExisting) {
                changed = this._applyPlacement(tab, placement) || changed;
              }
            }
          }
        } else {
          // Ctrl/Alt leaves children behind, but the dragged tab still needs
          // placement.
          const logicalDraggedTab =
            state?.logicalDraggedTab || this._getLogicalTab(draggedTab);
          const placement = this._resolvePlacement(draggedTab, event, state);
          if (
            placement &&
            !placement.preserveExisting &&
            this._applyPlacement(logicalDraggedTab, placement)
          ) {
            changed = true;
            this._syncSubtreeStripPosition(logicalDraggedTab);
          } else if (
            !(event?.ctrlKey || event?.altKey) &&
            controller._repairDescendantsAboveParent?.(logicalDraggedTab)
          ) {
            changed = true;
          }
        }
      } finally {
        this._endDrop();
      }

      if (changed) {
        // A child attach only fires events for the moved tab and its parents,
        // so announce a structure change to refresh every row and fix up the
        // indentation of any descendants that came along with it.
        Services.obs.notifyObservers(
          { wrappedJSObject: { window } },
          "tree-tabs-structure-changed"
        );
      }
    },

    _endDrop() {
      this._suppressMoveFixup = false;
      this._lastPreviewParent = null;
      this._currentDragData = null;
      this._dropPending = false;
      controller._restoreDragAutoExpandedTabs();
      controller._scheduleViewportOutdentUpdate?.();
    },

    // Native drop can place a previewed attachment above its target; move the
    // subtree to restore tree order in the strip.
    _syncSubtreeStripPosition(tab) {
      const service = this._getService(window.gBrowser.tabContainer);
      tab = this._getLogicalTab(tab);
      if (!service || !tab) {
        return;
      }
      const parent = service.getParent(tab);
      const children = parent
        ? service.getChildren(parent)
        : service
            .getRootTabs(window)
            .filter(root => !root.pinned && this._getLogicalTab(root) == root);
      const index = children.indexOf(tab);
      let anchor = parent;
      if (index > 0) {
        const previousSibling = children[index - 1];
        const descendants = service.getDescendants(previousSibling);
        anchor = descendants[descendants.length - 1] || previousSibling;
      }

      const physicalGroup = item =>
        item?.group && !item.group.noncontiguous ? item.group : null;
      let tabPhysicalGroup = physicalGroup(tab);
      const subtree = this._collectSubtreeTabs(tab, service);
      const subtreeSet = new Set(subtree);
      const ownedChildGroups = new Set();
      for (const moving of subtree) {
        const grp = physicalGroup(moving);
        if (grp && grp !== tabPhysicalGroup && subtreeSet.has(grp.parentTab)) {
          ownedChildGroups.add(grp);
        }
      }
      if (subtree.some(moving => moving.pinned)) {
        return;
      }
      // Groups are logical overlays and must never block tree-order strip sync:
      // unwrap any foreign contiguous group encountered inside the moving
      // subtree or at the target anchor boundary in place.
      for (const moving of subtree) {
        const grp = physicalGroup(moving);
        if (grp && grp !== tabPhysicalGroup && !ownedChildGroups.has(grp)) {
          grp.noncontiguous = true;
        }
      }
      const anchorGroup = physicalGroup(anchor);
      let insertBeforeGroupStart = null;
      if (tabPhysicalGroup && anchor && anchorGroup !== tabPhysicalGroup) {
        const anchorEnd = anchor.splitview?.tabs?.at(-1) || anchor;
        const firstStationaryInGroup = (tabPhysicalGroup.tabs || []).find(
          item => !subtreeSet.has(item)
        );
        const allTabs = window.gBrowser.tabs;
        let adjacentBeforeGroup = false;
        if (firstStationaryInGroup) {
          adjacentBeforeGroup = true;
          for (
            let i = anchorEnd._tPos + 1;
            i < firstStationaryInGroup._tPos;
            i++
          ) {
            const between = allTabs[i];
            if (between && !subtreeSet.has(between)) {
              adjacentBeforeGroup = false;
              break;
            }
          }
        } else if (tabPhysicalGroup.tabs?.length) {
          adjacentBeforeGroup =
            tabPhysicalGroup.tabs[0]._tPos === anchorEnd._tPos + 1;
        }
        if (adjacentBeforeGroup) {
          insertBeforeGroupStart = firstStationaryInGroup
            ? firstStationaryInGroup.splitview || firstStationaryInGroup
            : elements[0];
        } else {
          tabPhysicalGroup.noncontiguous = true;
          tabPhysicalGroup = null;
        }
      }
      if (!tabPhysicalGroup && anchor && anchorGroup) {
        const anchorEnd = anchor.splitview?.tabs?.at(-1) || anchor;
        if (anchorGroup.tabs?.at(-1) === anchorEnd) {
          anchor = anchorGroup;
        } else {
          anchorGroup.noncontiguous = true;
        }
      }

      const elements = [];
      const pushedGroups = new Set();
      for (const item of subtree) {
        const grp = physicalGroup(item);
        if (grp && ownedChildGroups.has(grp)) {
          if (!pushedGroups.has(grp)) {
            pushedGroups.add(grp);
            elements.push(grp);
          }
          continue;
        }
        const moveEl = item.splitview || item;
        if (!elements.includes(moveEl)) {
          elements.push(moveEl);
        }
      }
      const wasSuppressingMoveFixup = this._suppressMoveFixup;
      this._suppressMoveFixup = true;
      try {
        if (insertBeforeGroupStart) {
          if (insertBeforeGroupStart !== elements[0]) {
            window.gBrowser.moveTabsBefore(elements, insertBeforeGroupStart);
          }
        } else if (anchor) {
          window.gBrowser.moveTabsAfter(elements, anchor.splitview || anchor);
        } else {
          const movingSet = this._getMovingSet(tab, { movingTabs: elements });
          let next = Array.from(window.gBrowser.tabs).find(
            item =>
              !item.pinned &&
              !movingSet.has(item) &&
              (!tabPhysicalGroup || physicalGroup(item) == tabPhysicalGroup)
          );
          next = next?.splitview || next;
          if (!next && tabPhysicalGroup) {
            // Anchor a sole grouped subtree to itself, not the outer strip.
            next = elements[0];
          } else if (!tabPhysicalGroup && physicalGroup(next)) {
            next = physicalGroup(next);
          } else if (
            !tabPhysicalGroup &&
            next?.group?.noncontiguous &&
            next.group.tabs[0] == (next.tabs?.[0] || next)
          ) {
            next = next.group;
          }
          window.gBrowser.moveTabsBefore(elements, next);
        }
      } finally {
        this._suppressMoveFixup = wasSuppressingMoveFixup;
      }
    },

    _restoreAdoptedSubtree(tabContainer, snapshot, adoptedTabMap) {
      if (
        !snapshot ||
        !snapshot.root ||
        !adoptedTabMap ||
        !adoptedTabMap.size ||
        !this._isEnabled(tabContainer)
      ) {
        return;
      }

      const service = this._getService(tabContainer);
      if (!service) {
        return;
      }

      const oldNodesByTab = new Map();
      for (const node of snapshot.nodes || []) {
        oldNodesByTab.set(node.tab, node);
      }

      const oldRootTab = snapshot.root;
      const newRootTab = adoptedTabMap.get(oldRootTab);
      if (!newRootTab) {
        return;
      }

      service.detachTab(newRootTab);

      const attachChildren = oldParentTab => {
        const oldParentNode = oldNodesByTab.get(oldParentTab);
        const newParentTab = adoptedTabMap.get(oldParentTab);
        if (!oldParentNode || !newParentTab) {
          return;
        }

        let previousNewChild = null;
        for (const oldChildTab of oldParentNode.children || []) {
          const newChildTab = adoptedTabMap.get(oldChildTab);
          if (!newChildTab) {
            continue;
          }

          if (previousNewChild) {
            service.attachTab(newChildTab, newParentTab, {
              insertAfter: previousNewChild,
            });
          } else {
            service.attachTab(newChildTab, newParentTab, { index: 0 });
          }

          attachChildren(oldChildTab);
          previousNewChild = newChildTab;
        }
      };

      attachChildren(oldRootTab);

      for (const node of snapshot.nodes || []) {
        const newTab = adoptedTabMap.get(node.tab);
        if (!newTab) {
          continue;
        }
        if (node.sticky) {
          service.setSticky(newTab, true);
        }
        if (node.color) {
          service.setTabColor(newTab, node.color);
        }
        if (node.collapsed) {
          service.collapseSubtree(newTab);
        } else {
          service.expandSubtree(newTab);
        }
      }
      return newRootTab;
    },

    afterCrossWindowDrop(
      tabContainer,
      event,
      { draggedTab, dropEffect, adoptedTabMap, state }
    ) {
      if (
        dropEffect != "move" ||
        !this._isEnabled(tabContainer) ||
        !adoptedTabMap?.size
      ) {
        this._endDrop();
        return;
      }

      this._suppressMoveFixup = true;
      let changed = false;
      try {
        const snapshots = state?.crossWindowSnapshots?.length
          ? state.crossWindowSnapshots
          : state?.crossWindowSnapshot
            ? [state.crossWindowSnapshot]
            : [];
        const adoptedRoots = [];
        for (const snapshot of snapshots) {
          const newRoot = this._restoreAdoptedSubtree(
            tabContainer,
            snapshot,
            adoptedTabMap
          );
          if (newRoot) {
            adoptedRoots.push(newRoot);
            changed = true;
          }
        }
        if (!adoptedRoots.length) {
          if (state?.multiselectRoots?.length) {
            for (const oldRoot of state.multiselectRoots) {
              const newRoot = adoptedTabMap.get(oldRoot);
              if (newRoot?.isConnected && !newRoot.closing && !newRoot.pinned) {
                adoptedRoots.push(newRoot);
              }
            }
          } else {
            const logicalOld =
              state?.logicalDraggedTab || this._getLogicalTab(draggedTab);
            const newRoot = adoptedTabMap.get(logicalOld);
            if (newRoot?.isConnected && !newRoot.closing && !newRoot.pinned) {
              adoptedRoots.push(newRoot);
            }
          }
        }

        const placement = state?.crossWindowPlacement;
        if (
          adoptedRoots.length &&
          placement?.parent &&
          !placement.preserveExisting &&
          placement.parent.isConnected &&
          !placement.parent.closing &&
          !placement.parent.pinned &&
          placement.parent.documentGlobal == window
        ) {
          let currentInsertAfter =
            placement.insertAfter?.isConnected &&
            !placement.insertAfter.closing &&
            placement.insertAfter.documentGlobal == window
              ? placement.insertAfter
              : null;
          for (const root of adoptedRoots) {
            const stepPlacement = {
              parent: placement.parent,
              insertAfter: currentInsertAfter,
            };
            if (this._applyPlacement(root, stepPlacement)) {
              changed = true;
              this._syncSubtreeStripPosition(root);
              currentInsertAfter = root;
            }
          }
        } else if (adoptedRoots.length) {
          const service = this._getService(tabContainer);
          if (service?.syncTabOrder(window)) {
            changed = true;
          }
        }
      } finally {
        this._endDrop();
      }

      if (changed) {
        Services.obs.notifyObservers(
          { wrappedJSObject: { window } },
          "tree-tabs-structure-changed"
        );
      }
      for (const newTab of adoptedTabMap.values()) {
        if (newTab?.isConnected && !newTab.closing) {
          controller._updateUserStickyTab(newTab);
          controller._updateTabColor(newTab);
        }
      }
      controller._scheduleStickyTabs();
    },
  };

  window.TreeTabsDnD = TreeTabsDnD;

  const TreeTabsNav = {
    _patchedTabContainer: null,
    _originalCanAdvanceToTab: null,

    patch(tabContainer) {
      if (!tabContainer || this._patchedTabContainer == tabContainer) {
        return;
      }

      this.unpatch(this._patchedTabContainer);

      const originalCanAdvanceToTab = tabContainer._canAdvanceToTab;
      if (typeof originalCanAdvanceToTab != "function") {
        return;
      }

      this._originalCanAdvanceToTab = originalCanAdvanceToTab;
      this._patchedTabContainer = tabContainer;

      tabContainer._canAdvanceToTab = function (tab) {
        const canAdvance = originalCanAdvanceToTab.call(this, tab);
        if (!canAdvance) {
          return false;
        }
        return !window.TreeTabsNav?.shouldSkipTab?.(tab);
      };
    },

    unpatch(tabContainer) {
      if (!tabContainer || this._patchedTabContainer != tabContainer) {
        return;
      }
      if (this._originalCanAdvanceToTab) {
        tabContainer._canAdvanceToTab = this._originalCanAdvanceToTab;
      }
      this._originalCanAdvanceToTab = null;
      this._patchedTabContainer = null;
    },

    shouldSkipTab(tab) {
      if (!Services.prefs.getBoolPref(PREF_ENABLED, false)) {
        return false;
      }
      // Collapse state can linger from vertical mode, but the horizontal
      // strip shows every tab, so none of them may be skipped there.
      if (!window.gBrowser?.tabContainer?.verticalMode) {
        return false;
      }
      return (
        tab?.dataset?.treeHidden == "true" ||
        tab?.hasAttribute?.("data-tree-focus-hidden")
      );
    },
  };

  window.TreeTabsNav = TreeTabsNav;

  const isolateDisclosureKeyEvent = event => {
    if (
      !controller._isEnabled() ||
      !controller._tabContainer?.verticalMode ||
      !["Enter", " "].includes(event.key) ||
      !event.target?.closest?.(".tab-tree-disclosure")
    ) {
      return false;
    }
    event.stopPropagation();
    return true;
  };

  const controller = {
    _initialized: false,
    _tabContainer: null,
    _verticalTabsBox: null,
    _dropTargetTab: null,
    _dropGroupTarget: null,
    _dropGroupLabelEl: null,
    _lastStickySelectedTab: null,
    _resizeObserver: null,
    _orientationObserver: null,
    _tabContextMenu: null,
    _isWindowRestoring: false,
    _deferringTreeRender: false,
    _treeRenderPending: false,
    _stickyRenderPending: false,
    _pendingTabUpdates: new Set(),
    _pendingBranchMetadata: new Set(),
    _autoCollapseInProgress: false,
    _autoCollapseSuppressDepth: 0,
    _restoreRetryActive: false,
    _restoreRetryTimerId: null,
    _inheritedMuteTabs: new WeakSet(),
    _manuallyExpandedTabs: new WeakSet(),
    _newTabActionButton: null,
    _dragAutoExpandedTabs: new Set(),
    _dragHoverExpandTab: null,
    _dragHoverExpandTimer: null,
    _dragAutoExpandedGroups: new Set(),
    _dragHoverExpandGroup: null,
    _dragHoverExpandGroupTimer: null,
    _splitViewMains: new Map(),
    _splitViewPanes: new Map(),
    _groupCleanupTabs: new Set(),
    _groupCleanupScanAll: false,
    _groupCleanupTimer: null,
    _nativeGroupReconcileTimer: null,
    _switchingExpandTimer: null,
    _switchingModifierHeld: false,
    _stickyRows: new Set(),
    _stickyEntries: [],
    _stickyFrame: null,
    _stickyEdgeFrame: null,
    _focusFilterFrame: null,
    _stickyOverflow: false,
    _lastObservedBoxWidth: null,
    _lastMaxVisualLevel: null,
    _resizeFrame: null,
    _tabContentCache: new WeakMap(),
    _tabDisclosureCache: new WeakMap(),
    _gutterRailsCache: new Map(),
    _lineageHighlightedTabs: new Set(),
    _hoveredTreeTab: null,
    _parentWhisperEl: null,
    _parentWhisperTarget: null,
    _focusBannerEl: null,
    _lineagePulseTimer: null,
    _lineagePulsedTab: null,
    _viewportBaseLevel: 0,
    _outdentFrozenAfterClose: false,
    _outdentScrollTimer: null,
    _outdentUpdateFrame: null,
    _outdentPillEl: null,
    _outdentPillTarget: null,
    _cachedOutdentRows: null,
    _lastAppliedRowHeightPx: 0,

    init() {
      if (this._initialized) {
        return;
      }

      if (!window.gBrowser?.tabContainer) {
        window.setTimeout(() => this.init(), 50);
        return;
      }

      this._initialized = true;
      this._tabContainer = window.gBrowser.tabContainer;
      this._verticalTabsBox = document.getElementById("vertical-tabs");
      this._tabContextMenu = document.getElementById("tabContextMenu");
      TreeTabsNav.patch(this._tabContainer);

      lazy.TreeTabsStore.initWindow(window);

      Services.prefs.addObserver(PREF_ENABLED, this);
      Services.prefs.addObserver(PREF_INDENT_PX, this);
      Services.prefs.addObserver(PREF_MAX_VISUAL_INDENT_LEVEL, this);
      Services.prefs.addObserver(PREF_STICKY_ACTIVE_TAB, this);
      Services.prefs.addObserver(PREF_VERTICAL_ROW_HEIGHT_PX, this);
      Services.prefs.addObserver(PREF_DYNAMIC_VIEWPORT_OUTDENT, this);
      Services.obs.addObserver(this, "tree-tabs-attached");
      Services.obs.addObserver(this, "tree-tabs-detached");
      Services.obs.addObserver(this, "tree-tabs-subtree-collapsed-changed");
      Services.obs.addObserver(this, "tree-tabs-sticky-changed");
      Services.obs.addObserver(this, "tree-tabs-color-changed");
      Services.obs.addObserver(this, "tree-tabs-focus-branch-changed");
      Services.obs.addObserver(this, "tree-tabs-structure-changed");
      Services.obs.addObserver(this, "tree-tabs-close-requested");
      Services.obs.addObserver(this, "tree-tabs-group-replace-requested");
      window.addEventListener("SSWindowRestoring", this, true);
      window.addEventListener("SSWindowRestored", this, true);

      this._tabContainer.addEventListener("TabOpen", this);
      this._tabContainer.addEventListener("TabClose", this);
      this._tabContainer.addEventListener("SplitViewCreated", this);
      this._tabContainer.addEventListener("SplitViewRemoved", this);
      this._tabContainer.addEventListener("SplitViewTabChange", this);
      this._tabContainer.addEventListener("TabGrouped", this);
      this._tabContainer.addEventListener("TabUngrouped", this);
      this._tabContainer.addEventListener("TabGroupMoved", this);
      this._tabContainer.addEventListener("TabMove", this);
      this._tabContainer.addEventListener("TabPinned", this);
      this._tabContainer.addEventListener("TabUnpinned", this);
      this._tabContainer.addEventListener("TabGroupCollapse", this);
      this._tabContainer.addEventListener("TabGroupExpand", this);
      this._tabContainer.arrowScrollbox.scrollbox.addEventListener(
        "scroll",
        this
      );
      this._tabContainer.arrowScrollbox.scrollbox.addEventListener(
        "scrollend",
        this
      );
      this._tabContainer.addEventListener("TabAttrModified", this);
      this._tabContainer.addEventListener("TabHide", this);
      this._tabContainer.addEventListener("TabShow", this);
      this._tabContainer.addEventListener("TabSelect", this);
      this._tabContainer.addEventListener("TabGroupUpdate", this);
      this._tabContainer.addEventListener("SSTabRestored", this);
      this._tabContainer.addEventListener("mouseover", this);
      this._tabContainer.addEventListener("mouseleave", this);
      this._tabContainer.addEventListener("mousedown", this, true);
      this._tabContainer.addEventListener("click", this, true);
      this._tabContainer.addEventListener("contextmenu", this);
      this._tabContainer.addEventListener("dblclick", this, true);
      this._tabContainer.addEventListener("dblclick", this);
      this._tabContainer.addEventListener("keydown", this);
      this._tabContainer.addEventListener("dragover", this, true);
      this._tabContainer.addEventListener("drop", this);
      this._tabContainer.addEventListener("drop", this, true);
      this._tabContainer.addEventListener("dragleave", this);
      this._tabContainer.addEventListener("dragend", this);
      window.addEventListener("keydown", this, true);
      window.addEventListener("keyup", this, true);
      // Native tab key handlers run in the separate system event group.
      for (const type of ["keydown", "keyup"]) {
        window.addEventListener(type, isolateDisclosureKeyEvent, {
          capture: true,
          mozSystemGroup: true,
        });
      }
      this._newTabActionButton = document.getElementById(
        "waterfox-tree-newtab-action-button"
      );
      this._newTabActionButton?.addEventListener("command", this);
      this._newTabActionButton?.addEventListener("popupshowing", this);
      this._newTabCommandEl = document.getElementById("cmd_newNavigatorTab");
      this._newTabCommandEl?.addEventListener("command", this, true);

      if (this._verticalTabsBox) {
        for (const type of ["dragenter", "dragover", "dragleave", "drop"]) {
          this._verticalTabsBox.addEventListener(type, this);
        }
        this._resizeObserver = new window.ResizeObserver(entries => {
          if (!this._isEnabled()) {
            return;
          }
          let boxWidth = null;
          for (const entry of entries) {
            if (entry.target == this._verticalTabsBox) {
              boxWidth =
                entry.borderBoxSize?.[0]?.inlineSize ||
                entry.contentRect?.width ||
                null;
            }
          }
          const width = Math.round(
            boxWidth ??
              window.windowUtils?.getBoundsWithoutFlushing?.(
                this._verticalTabsBox
              )?.width ??
              this._lastObservedBoxWidth ??
              0
          );
          if (width !== this._lastObservedBoxWidth) {
            const prevWidth = this._lastObservedBoxWidth;
            this._lastObservedBoxWidth = width;
            const savedScrollTop =
              prevWidth != null
                ? this._tabContainer?.arrowScrollbox?.scrollbox?.scrollTop ??
                  null
                : null;
            const indentPx = Services.prefs.getIntPref(PREF_INDENT_PX, 16);
            const nextMaxVisualLevel = this._computeMaxVisualLevel(
              width,
              indentPx
            );
            if (nextMaxVisualLevel !== this._lastMaxVisualLevel) {
              if (this._resizeFrame === null) {
                this._resizeFrame = window.requestAnimationFrame(() => {
                  this._resizeFrame = null;
                  if (this._initialized && this._isEnabled()) {
                    this._updateAllTabs();
                    if (savedScrollTop !== null) {
                      this._tabContainer?._preserveVerticalScrollTop?.(
                        savedScrollTop
                      );
                    }
                    this._tabContainer?.syncVerticalScrollportHitTesting?.();
                  }
                });
              }
              return;
            }
            if (savedScrollTop !== null) {
              this._tabContainer?._preserveVerticalScrollTop?.(savedScrollTop);
            }
            this._tabContainer?.syncVerticalScrollportHitTesting?.();
          }
          this._scheduleStickyTabs();
        });
        this._resizeObserver.observe(this._verticalTabsBox);
        this._resizeObserver.observe(
          this._tabContainer.arrowScrollbox.scrollbox
        );
      }

      this._orientationObserver = new window.MutationObserver(() => {
        this._cancelSwitchingExpand();
        this._applyVerticalRowHeightPref();
        this._updateNewTabActionButton();
        if (this._isEnabled()) {
          this._withFinalTreeRender(() => {
            this._revealSelectedTab(window.gBrowser.selectedTab);
            this._updateAllTabs();
          });
        } else {
          this._resetViewportOutdent();
        }
      });
      this._orientationObserver.observe(this._tabContainer, {
        attributes: true,
        attributeFilter: ["orient"],
      });

      this._tabContextMenu?.addEventListener("popupshowing", this);
      this._tabContextMenu?.addEventListener("command", this);

      this._applyVerticalRowHeightPref();
      this._updateEnabledState();
    },

    // eslint-disable-next-line complexity
    destroy() {
      if (!this._initialized) {
        return;
      }
      this._initialized = false;

      lazy.TreeTabsStore.uninitWindow(window);
      lazy.TreeTabsService.uninit(window);

      Services.prefs.removeObserver(PREF_ENABLED, this);
      Services.prefs.removeObserver(PREF_INDENT_PX, this);
      Services.prefs.removeObserver(PREF_MAX_VISUAL_INDENT_LEVEL, this);
      Services.prefs.removeObserver(PREF_STICKY_ACTIVE_TAB, this);
      Services.prefs.removeObserver(PREF_VERTICAL_ROW_HEIGHT_PX, this);
      Services.prefs.removeObserver(PREF_DYNAMIC_VIEWPORT_OUTDENT, this);
      Services.obs.removeObserver(this, "tree-tabs-attached");
      Services.obs.removeObserver(this, "tree-tabs-detached");
      Services.obs.removeObserver(this, "tree-tabs-subtree-collapsed-changed");
      Services.obs.removeObserver(this, "tree-tabs-sticky-changed");
      Services.obs.removeObserver(this, "tree-tabs-color-changed");
      Services.obs.removeObserver(this, "tree-tabs-focus-branch-changed");
      Services.obs.removeObserver(this, "tree-tabs-structure-changed");
      Services.obs.removeObserver(this, "tree-tabs-close-requested");
      Services.obs.removeObserver(this, "tree-tabs-group-replace-requested");
      window.removeEventListener("SSWindowRestoring", this, true);
      window.removeEventListener("SSWindowRestored", this, true);

      this._tabContainer?.removeEventListener("TabOpen", this);
      this._tabContainer?.removeEventListener("TabClose", this);
      this._tabContainer?.removeEventListener("SplitViewCreated", this);
      this._tabContainer?.removeEventListener("SplitViewRemoved", this);
      this._tabContainer?.removeEventListener("SplitViewTabChange", this);
      this._tabContainer?.removeEventListener("TabGrouped", this);
      this._tabContainer?.removeEventListener("TabUngrouped", this);
      this._tabContainer?.removeEventListener("TabGroupMoved", this);
      this._tabContainer?.removeEventListener("TabMove", this);
      this._tabContainer?.removeEventListener("TabPinned", this);
      this._tabContainer?.removeEventListener("TabUnpinned", this);
      this._tabContainer?.removeEventListener("TabGroupCollapse", this);
      this._tabContainer?.removeEventListener("TabGroupExpand", this);
      this._tabContainer?.arrowScrollbox.scrollbox.removeEventListener(
        "scroll",
        this
      );
      this._tabContainer?.arrowScrollbox.scrollbox.removeEventListener(
        "scrollend",
        this
      );
      this._clearStickyTabs();
      this._resetViewportOutdent({ removeElement: true });
      this._clearVerticalRowHeightStyles();
      this._tabContainer?.removeEventListener("TabAttrModified", this);
      this._tabContainer?.removeEventListener("TabHide", this);
      this._tabContainer?.removeEventListener("TabShow", this);
      this._tabContainer?.removeEventListener("TabSelect", this);
      this._tabContainer?.removeEventListener("TabGroupUpdate", this);
      this._tabContainer?.removeEventListener("SSTabRestored", this);
      this._tabContainer?.removeEventListener("mouseover", this);
      this._tabContainer?.removeEventListener("mouseleave", this);
      this._tabContainer?.removeEventListener("mousedown", this, true);
      this._clearLineageHighlight();
      if (this._parentWhisperEl) {
        this._parentWhisperEl.remove();
        this._parentWhisperEl = null;
        this._parentWhisperTarget = null;
      }
      if (this._focusBannerEl) {
        this._focusBannerEl.remove();
        this._focusBannerEl = null;
      }
      this._tabContainer?.removeEventListener("click", this, true);
      this._tabContainer?.removeEventListener("contextmenu", this);
      this._tabContainer?.removeEventListener("dblclick", this, true);
      this._tabContainer?.removeEventListener("dblclick", this);
      this._tabContainer?.removeEventListener("keydown", this);
      this._tabContainer?.removeEventListener("dragover", this, true);
      this._tabContainer?.removeEventListener("drop", this);
      this._tabContainer?.removeEventListener("drop", this, true);
      this._tabContainer?.removeEventListener("dragleave", this);
      this._tabContainer?.removeEventListener("dragend", this);
      window.removeEventListener("keydown", this, true);
      window.removeEventListener("keyup", this, true);
      for (const type of ["keydown", "keyup"]) {
        window.removeEventListener(type, isolateDisclosureKeyEvent, {
          capture: true,
          mozSystemGroup: true,
        });
      }
      this._newTabActionButton?.removeEventListener("command", this);
      this._newTabActionButton?.removeEventListener("popupshowing", this);
      this._newTabActionButton = null;
      this._newTabCommandEl?.removeEventListener("command", this, true);
      this._newTabCommandEl = null;
      if (this._verticalTabsBox) {
        for (const type of ["dragenter", "dragover", "dragleave", "drop"]) {
          this._verticalTabsBox.removeEventListener(type, this);
        }
      }
      this._resizeObserver?.disconnect();
      this._resizeObserver = null;
      if (this._resizeFrame !== null) {
        window.cancelAnimationFrame(this._resizeFrame);
        this._resizeFrame = null;
      }
      if (this._focusFilterFrame != null) {
        window.cancelAnimationFrame(this._focusFilterFrame);
        this._focusFilterFrame = null;
      }
      this._lastMaxVisualLevel = null;
      this._orientationObserver?.disconnect();
      this._orientationObserver = null;

      this._tabContextMenu?.removeEventListener("popupshowing", this);
      this._tabContextMenu?.removeEventListener("command", this);

      this._restoreDragAutoExpandedTabs();
      this._clearDropTarget();
      this._setTreeContextMenuHidden(true);
      this._stopRestoreRetry({ clearGuard: true });
      TreeTabsNav.unpatch(this._tabContainer);

      this._tabContainer = null;
      this._verticalTabsBox = null;
      this._tabContextMenu = null;
      this._isWindowRestoring = false;
      this._deferringTreeRender = false;
      this._treeRenderPending = false;
      this._stickyRenderPending = false;
      this._pendingTabUpdates.clear();
      this._pendingBranchMetadata.clear();
      this._autoCollapseInProgress = false;
      this._autoCollapseSuppressDepth = 0;
      this._restoreRetryActive = false;
      this._restoreRetryTimerId = null;
      this._inheritedMuteTabs = new WeakSet();
      this._manuallyExpandedTabs = new WeakSet();
      if (this._groupCleanupTimer) {
        window.clearTimeout(this._groupCleanupTimer);
        this._groupCleanupTimer = null;
      }
      if (this._nativeGroupReconcileTimer) {
        window.clearTimeout(this._nativeGroupReconcileTimer);
        this._nativeGroupReconcileTimer = null;
      }
      this._groupCleanupTabs.clear();
      this._groupCleanupScanAll = false;
      this._dragAutoExpandedGroups.clear();
      this._splitViewMains.clear();
      this._splitViewPanes.clear();

      if (window.TreeTabsDnD == TreeTabsDnD) {
        delete window.TreeTabsDnD;
      }
      if (window.TreeTabsNav == TreeTabsNav) {
        delete window.TreeTabsNav;
      }
    },

    _handleTabOpen(event) {
      if (!this._isEnabled()) {
        return;
      }
      if (event.detail?.adoptedTab) {
        lazy.TreeTabsService.setSticky(
          event.target,
          lazy.TreeTabsService.isSticky(event.detail.adoptedTab)
        );
        const adoptedColor =
          lazy.TreeTabsService.getTabColor?.(event.detail.adoptedTab) ?? null;
        if (adoptedColor) {
          lazy.TreeTabsService.setTabColor?.(event.target, adoptedColor);
        }
      }
      const rendered = this._withFinalTreeRender(() => {
        if (this._maybeTryManualRestore()) {
          this._syncSplitViewTrees();
          this._updateAllTabs();
        }
      });
      if (!rendered) {
        const parent = lazy.TreeTabsService.getParent(event.target);
        if (
          parent &&
          !this._isWindowRestoring &&
          !lazy.TreeTabsStore.isRestorePending?.(window) &&
          Number.isInteger(event.target._tPos) &&
          Number.isInteger(parent._tPos) &&
          event.target._tPos < parent._tPos
        ) {
          this._repairDescendantsAboveParent(parent);
        }
        this._updateTab(event.target);
        this._updateBranchMetadata([event.target]);
        if (parent && lazy.TreeTabsService.isSubtreeCollapsed(event.target)) {
          this._updateHiddenTabs();
        } else {
          if (event.target.hasAttribute("data-tree-hidden")) {
            event.target.removeAttribute("data-tree-hidden");
            this._tabContainer?._invalidateCachedVisibleTabs?.();
          }
          if (
            lazy.TreeTabsService.getFocusedBranchRoot?.(window) &&
            this._focusFilterFrame == null
          ) {
            this._focusFilterFrame = window.requestAnimationFrame(() => {
              this._focusFilterFrame = null;
              if (
                this._initialized &&
                this._isEnabled() &&
                lazy.TreeTabsService.getFocusedBranchRoot?.(window)
              ) {
                this._updateHiddenTabs();
              }
            });
          }
          this._scheduleStickyTabs();
        }
      }
    },

    // A split view pair occupies one tree row, owned by its first pane. The
    // other panes carry no tree links of their own, so their children are
    // folded into the shared row and links follow a reordered first pane.
    _syncSplitViewTrees() {
      if (!this._isEnabled()) {
        return false;
      }
      let changed = false;
      const wrappers = new Set(this._tabContainer?.allSplitViews || []);
      for (const [wrapper, main] of this._splitViewMains) {
        if (!wrappers.has(wrapper)) {
          this._handleSplitViewRemoved(
            main,
            this._splitViewPanes.get(wrapper) || []
          );
          this._splitViewMains.delete(wrapper);
          this._splitViewPanes.delete(wrapper);
          changed = true;
        }
      }

      for (const wrapper of wrappers) {
        const tabs = Array.from(wrapper.tabs || []);
        const main = tabs[0];
        if (!main) {
          continue;
        }
        const previousMain = this._splitViewMains.get(wrapper);
        const previousPanes = this._splitViewPanes.get(wrapper);
        const subPanes = tabs.slice(1);
        if (
          previousMain == main &&
          previousPanes?.length == tabs.length &&
          tabs.every((tab, index) => tab == previousPanes[index]) &&
          subPanes.every(
            tab =>
              !lazy.TreeTabsService.getParent(tab) &&
              !lazy.TreeTabsService.getChildren(tab).length &&
              !lazy.TreeTabsService.isCollapsed(tab) &&
              !this._manuallyExpandedTabs.has(tab)
          )
        ) {
          continue;
        }
        changed = true;
        if (
          previousMain &&
          previousMain != main &&
          tabs.includes(previousMain)
        ) {
          this._transferTreeLinks(previousMain, main);
        }
        for (const sub of subPanes) {
          this._mergeSplitTreeLinks(main, sub);
        }
        this._splitViewMains.set(wrapper, main);
        this._splitViewPanes.set(wrapper, tabs);
      }
      return changed;
    },

    _handleSplitViewRemoved(main, panes) {
      const service = lazy.TreeTabsService;
      const livePanes = panes.filter(
        tab => this._ownsTab(tab) && !tab.closing && !tab.splitview
      );
      if (!main || !livePanes.includes(main) || livePanes.length < 2) {
        return;
      }

      const companions = livePanes.filter(tab => tab != main);
      const parent = service.getParent(main);
      let previous = main;
      for (const companion of companions) {
        service.expandSubtree(companion);
        if (parent) {
          service.attachTab(companion, parent, {
            insertAfter: previous,
            suppressAutoExpand: true,
          });
        } else {
          service.detachTab(companion);
          const roots = service.getRootTabs(window);
          service.moveTabSubtree(companion, roots.indexOf(previous) + 1);
        }
        previous = companion;
      }

      const anchor = [main, ...service.getDescendants(main)].reduce(
        (last, tab) => (tab._tPos > last._tPos ? tab : last),
        main
      );
      const wasSuppressingMoveFixup = TreeTabsDnD._suppressMoveFixup;
      TreeTabsDnD._suppressMoveFixup = true;
      try {
        window.gBrowser.moveTabsAfter(companions, anchor);
      } finally {
        TreeTabsDnD._suppressMoveFixup = wasSuppressingMoveFixup;
      }
    },

    _mergeSplitTreeLinks(main, sub) {
      const service = lazy.TreeTabsService;
      const subChildren = service.getChildren(sub);
      const shouldCollapse =
        service.isCollapsed(main) ||
        (!!subChildren.length && service.isCollapsed(sub));
      const manuallyExpanded =
        this._manuallyExpandedTabs.has(main) ||
        (!!subChildren.length && this._manuallyExpandedTabs.has(sub));
      this._manuallyExpandedTabs.delete(sub);

      if (service.getAncestors(main).includes(sub)) {
        this._transferTreeLinks(sub, main);
      } else {
        let previousChild = service.getChildren(main).at(-1) || null;
        for (const child of subChildren) {
          if (
            service.attachTab(child, main, {
              insertAfter: previousChild,
              suppressAutoExpand: true,
            })
          ) {
            previousChild = child;
          }
        }
        if (service.getChildren(sub).length) {
          service.onTabMoved(sub, { detachChildren: true });
        }
        if (service.getParent(sub)) {
          service.detachTab(sub);
        }
        service.expandSubtree(sub);
        if (service.getFocusedBranchRoot?.(window) === sub) {
          service.transferBranchFocus?.(sub, main);
        }
      }

      if (shouldCollapse) {
        this._manuallyExpandedTabs.delete(main);
        service.collapseSubtree(main);
      } else if (manuallyExpanded) {
        this._manuallyExpandedTabs.add(main);
      }
    },

    _transferTreeLinks(from, to) {
      const service = lazy.TreeTabsService;
      const parent = service.getParent(from);
      const children = service.getChildren(from);
      const collapsed = service.isCollapsed(from);
      const manuallyExpanded =
        !collapsed &&
        (this._manuallyExpandedTabs.has(from) ||
          this._manuallyExpandedTabs.has(to));
      this._manuallyExpandedTabs.delete(from);
      this._manuallyExpandedTabs.delete(to);
      const siblings = parent
        ? service.getChildren(parent)
        : service.getRootTabs(window);
      const siblingIndex = siblings.indexOf(from);

      if (parent && parent != to) {
        service.attachTab(to, parent, {
          insertBefore: siblings[siblingIndex + 1] || null,
          insertAfter: siblings[siblingIndex - 1] || null,
          index: siblingIndex,
          suppressAutoExpand: true,
        });
      } else if (!parent) {
        service.detachTab(to);
        service.moveTabSubtree(to, siblingIndex);
      }

      let previousChild = null;
      for (const child of children) {
        if (child == to) {
          continue;
        }
        service.attachTab(
          child,
          to,
          previousChild
            ? { insertAfter: previousChild, suppressAutoExpand: true }
            : { index: 0, suppressAutoExpand: true }
        );
        previousChild = child;
      }
      if (parent || children.length) {
        service.detachTab(from);
      }
      service.expandSubtree(from);
      if (collapsed) {
        service.collapseSubtree(to);
      } else {
        service.expandSubtree(to);
        if (manuallyExpanded) {
          this._manuallyExpandedTabs.add(to);
        }
      }
      if (service.getFocusedBranchRoot?.(window) === from) {
        service.transferBranchFocus?.(from, to);
      }
    },

    // TabClose fires before the model applies the close behaviour, so a
    // closing pane can hand its tree links to the surviving pane first.
    _handleSplitPaneClose(tab) {
      const wrapper = tab.splitview;
      if (!wrapper) {
        return;
      }
      const owner = this._splitViewMains.get(wrapper) || wrapper.tabs?.[0];
      if (owner != tab) {
        return;
      }
      const heir = Array.from(wrapper.tabs || []).find(
        other =>
          other != tab && !other.closing && !other._closedInMultiselection
      );
      if (!heir) {
        return;
      }
      this._transferTreeLinks(tab, heir);
      this._splitViewMains.set(wrapper, heir);
    },

    _handleTabClose(event) {
      this._inheritedMuteTabs.delete(event.target);
      if (!this._isEnabled()) {
        return;
      }
      const cleanupChain =
        event.target._treeTabsCleanupAncestors ||
        lazy.TreeTabsService.getAncestors(event.target);
      delete event.target._treeTabsCleanupAncestors;
      this._scheduleGroupCleanup(cleanupChain);
      this._handleSplitPaneClose(event.target);
      if (event.detail?.adoptedBy) {
        // Adoption closes the source tab through _beginRemoveTab and skips
        // removeTab, so the model never hears about it there.
        lazy.TreeTabsService.onTabClosed(event.target, { adopted: true });
      }
      if (!this._deferringTreeRender && !this._isWindowRestoring) {
        this._scheduleStickyTabs();
      } else {
        this._stickyRenderPending = true;
      }
    },

    // eslint-disable-next-line complexity
    handleEvent(event) {
      switch (event.type) {
        case "scroll":
          if (this._stickyOverflow) {
            this._scheduleStickyTabs();
          } else if (this._stickyRows.size && this._stickyFrame === null) {
            this._scheduleStickyEdgeState();
          }
          this._outdentFrozenAfterClose = false;
          this._scheduleViewportOutdentFromScroll();
          this._updateParentWhisperPill();
          break;
        case "scrollend":
          this._outdentFrozenAfterClose = false;
          this.updateViewportOutdentNow();
          this._updateParentWhisperPill();
          break;
        case "TabGroupUpdate":
          if (this._isEnabled()) {
            this._updateAllTabs();
          }
          break;
        case "mouseover": {
          const hovered = this._getLogicalTreeTab(this._getTabFromEvent(event));
          if (hovered !== this._hoveredTreeTab) {
            this._hoveredTreeTab = hovered;
            this._updateLineageHighlight();
          }
          break;
        }
        case "mouseleave":
          if (this._hoveredTreeTab !== null) {
            this._hoveredTreeTab = null;
            this._updateLineageHighlight();
          }
          if (this._outdentFrozenAfterClose) {
            this._outdentFrozenAfterClose = false;
            this._scheduleViewportOutdentUpdate();
          }
          break;
        case "TabUnpinned":
          this._cachedOutdentRows = null;
          this._updateUserStickyTab(event.target);
          this._scheduleStickyTabs();
          this._scheduleViewportOutdentUpdate();
          break;
        case "TabGroupCollapse":
        case "TabGroupExpand":
          this._cachedOutdentRows = null;
          this._scheduleStickyTabs();
          this._scheduleViewportOutdentUpdate();
          break;
        case "TabOpen":
          this._cachedOutdentRows = null;
          this._handleTabOpen(event);
          break;
        case "TabClose":
          if (this._hoveredTreeTab !== null) {
            this._outdentFrozenAfterClose = true;
          }
          this._cachedOutdentRows = null;
          this._handleTabClose(event);
          break;
        case "SplitViewCreated":
        case "SplitViewRemoved":
        case "SplitViewTabChange":
          this._withFinalTreeRender(() => {
            if (this._syncSplitViewTrees()) {
              this._updateAllTabs();
            }
          });
          this._scheduleNativeGroupReconcile();
          break;
        case "TabGrouped": {
          const tab = event.target;
          if (tab?.tagName === "tab") {
            const inherited = lazy.SessionStore.getCustomTabValue(
              tab,
              "waterfox-group-inherited"
            );
            if (inherited && inherited !== tab.group?.id) {
              lazy.SessionStore.deleteCustomTabValue(
                tab,
                "waterfox-group-inherited"
              );
              tab.removeAttribute("data-group-inherited");
            } else if (this._isEnabled()) {
              setAttrIfChanged(
                tab,
                "data-group-inherited",
                inherited && inherited === tab.group?.id ? "true" : null
              );
            }
          }
          this._scheduleNativeGroupReconcile();
          break;
        }
        case "TabUngrouped": {
          const tab = event.target;
          if (tab?.tagName === "tab") {
            lazy.SessionStore.deleteCustomTabValue(
              tab,
              "waterfox-group-inherited"
            );
            tab.removeAttribute("data-group-inherited");
          }
          this._scheduleNativeGroupReconcile();
          break;
        }
        case "TabGroupMoved":
          this._scheduleNativeGroupReconcile();
          break;
        case "TabMove":
          if (!this._isEnabled()) {
            return;
          }
          if (
            event.detail?.previousTabState?.splitViewId == null &&
            !event.detail?.preserveTreeParents &&
            event.detail?.previousTabState?.tabGroupId ==
              event.detail?.currentTabState?.tabGroupId
          ) {
            this._maybeFixupTreeOnExternalMove(event.target);
          } else if (
            !TreeTabsDnD._suppressMoveFixup &&
            !event.detail?.preserveTreeParents &&
            event.target &&
            lazy.TreeTabsService.isCollapsed(event.target)
          ) {
            this._repairDescendantsAboveParent(event.target);
          }
          if (this._maybeTryManualRestore()) {
            this._withFinalTreeRender(() => {
              this._syncSplitViewTrees();
              this._updateAllTabs();
            });
          } else {
            this._scheduleStickyTabs();
          }
          break;
        case "TabPinned":
          this._handleTabPinned(event.target);
          break;
        case "SSTabRestored":
          this._withFinalTreeRender(() => {
            const restored = this._maybeTryManualRestore();
            const changed = this._syncSplitViewTrees();
            if (restored || changed) {
              this._updateAllTabs();
            }
          });
          this._scheduleNativeGroupReconcile();
          this._scheduleAllGroupCleanup(1000);
          break;
        case "SSWindowRestoring":
          this._isWindowRestoring = true;
          break;
        case "SSWindowRestored":
          this._isWindowRestoring = false;
          if (this._isEnabled()) {
            this._withFinalTreeRender(() => {
              this._maybeRestoreTreeStructure();
              this._syncSplitViewTrees();
              this._updateAllTabs();
            });
            this._scheduleNativeGroupReconcile();
            this._scheduleAllGroupCleanup(1000);
          }
          break;
        case "TabSelect":
          this._handleTabSelect(event);
          this._updateLineageHighlight();
          break;
        case "TabAttrModified":
          this._handleTabAttrModified(event);
          break;
        case "TabHide":
        case "TabShow":
          this._handleTabHiddenChange(event.target);
          break;
        case "mousedown":
          this._handleTabTwistyMouseDown(event);
          break;
        case "click":
          if (
            event.currentTarget == this._tabContainer &&
            (this._handleTreeCloseButtonClick(event) ||
              this._handleTreeAudioButtonClick(event) ||
              this._handleGutterRailClick(event))
          ) {
            return;
          }
          this._handleTabTwistyClick(event);
          break;
        case "contextmenu":
          this._handleTabTwistyContextMenu(event);
          break;
        case "dblclick":
          if (event.eventPhase == Event.CAPTURING_PHASE) {
            this._handleTabTwistyMouseDown(event);
          } else {
            this._handleTabDoubleClick(event);
          }
          break;
        case "keydown":
        case "keyup":
          this._handleKeyEvent(event);
          break;
        case "dragenter":
        case "dragover":
          if (!this._isEnabled()) {
            this._clearDropTarget();
            return;
          }
          if (event.currentTarget == this._verticalTabsBox) {
            if (
              !this._tabContainer.contains(event.target) &&
              this._tabContainer?.verticalMode &&
              !TreeTabsDnD._getDraggedTab(event) &&
              Services.droppedLinkHandler.canDropLink(event, true)
            ) {
              event.preventDefault();
              event.stopPropagation();
              const allowed = event.dataTransfer?.effectAllowed;
              if (
                allowed &&
                ![
                  "all",
                  "uninitialized",
                  "link",
                  "copyLink",
                  "linkMove",
                ].includes(allowed)
              ) {
                event.dataTransfer.dropEffect = allowed.includes("copy")
                  ? "copy"
                  : "move";
              }
              this._updateDropTarget(event);
            }
            return;
          }
          if (event.type == "dragenter") {
            return;
          }
          this._updateDropTarget(event);
          break;
        case "dragleave":
          if (
            event.currentTarget == this._verticalTabsBox &&
            this._verticalTabsBox.contains(event.relatedTarget)
          ) {
            return;
          }
          TreeTabsDnD._lastPreviewParent = null;
          this._clearDropTarget();
          if (
            !this._tabContainer.contains(event.relatedTarget) &&
            !this._verticalTabsBox?.contains(event.relatedTarget)
          ) {
            window.setTimeout(() => this._restoreDragAutoExpandedTabs());
          }
          break;
        case "drop":
          if (
            event.currentTarget == this._verticalTabsBox &&
            !this._tabContainer.contains(event.target)
          ) {
            this._maybeInterceptLinkDrop(event);
            return;
          }
          if (event.eventPhase == Event.CAPTURING_PHASE) {
            this._maybeInterceptLinkDrop(event);
            return;
          }
          this._clearDropTarget();
          window.setTimeout(() => this._restoreDragAutoExpandedTabs());
          break;
        case "dragend":
          this._handleDragEnd();
          break;
        case "popupshowing":
          if (event.target == this._tabContextMenu) {
            this._updateTreeContextMenuVisibility();
          } else if (event.currentTarget == this._newTabActionButton) {
            this._updateNewTabActionPopup();
          }
          break;
        case "command":
          if (event.currentTarget == this._newTabCommandEl) {
            this._handleStripNewTabButtonCommand(event);
          } else if (event.currentTarget == this._newTabActionButton) {
            this._handleNewTabActionCommand(event);
          } else {
            this._handleTreeContextMenuCommand(event);
          }
          break;
        default:
          break;
      }
    },

    // eslint-disable-next-line complexity
    observe(subject, topic, data) {
      if (topic == "nsPref:changed") {
        if (data == PREF_ENABLED) {
          this._updateEnabledState();
        } else if (data == PREF_VERTICAL_ROW_HEIGHT_PX) {
          this._applyVerticalRowHeightPref();
        } else if (data == PREF_DYNAMIC_VIEWPORT_OUTDENT) {
          this._outdentFrozenAfterClose = false;
          this.updateViewportOutdentNow();
        } else if (
          (data == PREF_INDENT_PX || data == PREF_MAX_VISUAL_INDENT_LEVEL) &&
          this._isEnabled()
        ) {
          this._updateAllTabs();
        } else if (data == PREF_STICKY_ACTIVE_TAB && this._isEnabled()) {
          this._updateHiddenTabs();
        }
        return;
      }

      if (topic == "tree-tabs-group-replace-requested") {
        const payload = subject?.wrappedJSObject ?? subject;
        if (payload?.window != window || !this._isEnabled()) {
          return;
        }
        const groupTab = lazy.TreeTabsGroups.groupTabs(
          window,
          payload.children || [],
          {
            title: payload.title,
            origin: "parentClose",
            replacedParentCount: payload.replacedParentCount,
            parent: payload.parent,
            insertBefore: payload.insertBefore,
            insertAfter: payload.insertAfter,
            siblingIndex: payload.siblingIndex,
          }
        );
        if (groupTab && payload.transferBranchFocus) {
          lazy.TreeTabsService.focusBranch(groupTab);
        }
        if (groupTab && lazy.TreeTabsGroups.getTemporaryState(groupTab) > 0) {
          this._scheduleGroupCleanup([groupTab], 1000);
        }
        return;
      }

      if (topic == "tree-tabs-close-requested") {
        const payload = subject?.wrappedJSObject ?? subject;
        if (payload?.window != window) {
          return;
        }
        this._withAutoCollapseSuppressed(() => {
          const tabsToClose = (payload.tabs || []).filter(
            tab => tab && !tab.closing
          );
          this._removeTreeTabs(tabsToClose, payload.baseTab || null);
        });
        return;
      }

      if (!this._isEnabled()) {
        return;
      }

      const payload = subject?.wrappedJSObject ?? subject;
      switch (topic) {
        case "tree-tabs-sticky-changed":
          if (this._ownsTab(payload?.tab)) {
            this._updateUserStickyTab(payload.tab);
            this._scheduleStickyTabs();
          }
          break;
        case "tree-tabs-color-changed":
          if (this._ownsTab(payload?.tab)) {
            this._updateTabColor(payload.tab);
          }
          break;
        case "tree-tabs-focus-branch-changed":
          if (!payload?.window || payload.window === window) {
            this._updateHiddenTabs();
            this._updateLineageHighlight();
          }
          break;
        case "tree-tabs-attached":
        case "tree-tabs-detached": {
          const service = lazy.TreeTabsService;
          if (
            payload?.previousParent &&
            this._ownsTab(payload.previousParent)
          ) {
            this._scheduleGroupCleanup([
              payload.previousParent,
              ...service.getAncestors(payload.previousParent),
            ]);
          }
          const toUpdate = new Set();
          if (payload?.tab && this._ownsTab(payload.tab)) {
            this._syncOpenerTab(topic == "tree-tabs-attached", payload);
            toUpdate.add(payload.tab);
            for (const desc of service.getDescendants(payload.tab)) {
              if (this._ownsTab(desc)) {
                toUpdate.add(desc);
              }
            }
          }
          if (payload?.parent && this._ownsTab(payload.parent)) {
            toUpdate.add(payload.parent);
            for (const ancestor of service.getAncestors(payload.parent)) {
              if (this._ownsTab(ancestor)) {
                toUpdate.add(ancestor);
              }
            }
          }
          if (
            payload?.previousParent &&
            this._ownsTab(payload.previousParent)
          ) {
            toUpdate.add(payload.previousParent);
            for (const ancestor of service.getAncestors(
              payload.previousParent
            )) {
              if (this._ownsTab(ancestor)) {
                toUpdate.add(ancestor);
              }
            }
          }
          for (const targetTab of toUpdate) {
            this._updateTab(targetTab);
          }
          this._updateBranchMetadata([
            payload?.tab,
            payload?.parent,
            payload?.previousParent,
          ]);
          const needsVisibilityPass =
            payload?.tab?.dataset?.treeHidden == "true" ||
            (payload?.tab && service.isSubtreeCollapsed(payload.tab)) ||
            (payload?.parent && service.isCollapsed(payload.parent)) ||
            (payload?.previousParent &&
              service.isCollapsed(payload.previousParent)) ||
            Boolean(service.getFocusedBranchRoot?.(window));
          if (needsVisibilityPass) {
            this._updateHiddenTabs();
          } else if (!this._deferringTreeRender && !this._isWindowRestoring) {
            this._scheduleStickyTabs();
          } else {
            this._stickyRenderPending = true;
          }
          break;
        }
        case "tree-tabs-subtree-collapsed-changed":
          if (payload?.tab && this._ownsTab(payload.tab)) {
            const shouldAnchorRow =
              this._tabContainer?.verticalMode &&
              !payload.bulk &&
              !payload.quiet &&
              !this._deferringTreeRender &&
              !this._tabContainer?.isQuietTabStrip;
            const scrollbox = shouldAnchorRow
              ? this._tabContainer?.arrowScrollbox?.scrollbox || null
              : null;
            const anchorRow = payload.tab.splitview || payload.tab;
            let pinnedTopOffset = null;
            if (
              scrollbox &&
              typeof scrollbox.getBoundingClientRect === "function" &&
              typeof anchorRow?.getBoundingClientRect === "function"
            ) {
              const sbRect = scrollbox.getBoundingClientRect();
              const rowRect = anchorRow.getBoundingClientRect();
              if (
                sbRect.height > 0 &&
                rowRect.height > 0 &&
                rowRect.bottom > sbRect.top + 1 &&
                rowRect.top < sbRect.bottom - 1
              ) {
                pinnedTopOffset = rowRect.top - sbRect.top;
              }
            }
            if (!payload.collapsed) {
              if (
                Services.prefs.getBoolPref(PREF_EXPAND_NATIVE_GROUP, true) &&
                payload.tab.group?.collapsed
              ) {
                payload.tab.group.collapsed = false;
              }
              if (this._repairDescendantsAboveParent(payload.tab)) {
                for (const desc of lazy.TreeTabsService.getDescendants(
                  payload.tab
                )) {
                  if (this._ownsTab(desc)) {
                    this._updateTab(desc);
                  }
                }
              }
            }
            this._updateTab(payload.tab);
            this._updateBranchMetadata([payload.tab]);
            if (payload.collapsed) {
              this._moveSelectionOutOfCollapsedSubtree(payload.tab);
            }
            this._updateHiddenTabs();
            if (shouldAnchorRow) {
              const restorePinnedRowOffset = () => {
                if (
                  !anchorRow?.isConnected ||
                  this._tabContainer?.isQuietTabStrip
                ) {
                  return;
                }
                if (
                  pinnedTopOffset !== null &&
                  scrollbox &&
                  typeof scrollbox.getBoundingClientRect === "function" &&
                  typeof anchorRow.getBoundingClientRect === "function"
                ) {
                  const sbNow = scrollbox.getBoundingClientRect();
                  const rowNow = anchorRow.getBoundingClientRect();
                  if (sbNow.height > 0 && rowNow.height > 0) {
                    const drift = rowNow.top - sbNow.top - pinnedTopOffset;
                    if (Math.abs(drift) > 0.5) {
                      const nextScrollTop = Math.max(
                        0,
                        (scrollbox.scrollTop || 0) + drift
                      );
                      if (
                        typeof this._tabContainer
                          ?._preserveVerticalScrollTop === "function"
                      ) {
                        this._tabContainer._preserveVerticalScrollTop(
                          nextScrollTop
                        );
                      } else {
                        scrollbox.scrollTop = nextScrollTop;
                      }
                    }
                  }
                } else if (!payload.collapsed) {
                  anchorRow.scrollIntoView?.({ block: "nearest" });
                }
              };
              restorePinnedRowOffset();
              window.requestAnimationFrame(restorePinnedRowOffset);
            }
          }
          break;
        case "tree-tabs-structure-changed":
          if (payload?.window == window) {
            if (payload.leafOnly) {
              const updated = new Set();
              if (
                payload.previousParent &&
                this._ownsTab(payload.previousParent)
              ) {
                updated.add(payload.previousParent);
              }
              for (const ancestor of payload.ancestors || []) {
                if (ancestor && this._ownsTab(ancestor)) {
                  updated.add(ancestor);
                }
              }
              if (this._deferringTreeRender || this._isWindowRestoring) {
                for (const targetTab of updated) {
                  this._pendingTabUpdates.add(targetTab);
                }
                this._stickyRenderPending = true;
              } else {
                for (const targetTab of updated) {
                  this._updateTab(targetTab);
                }
                this._scheduleStickyTabs();
              }
              this._updateBranchMetadata([
                payload.tab,
                payload.previousParent,
              ]);
            } else {
              this._updateAllTabs();
            }
          }
          break;
        default:
          break;
      }
    },

    _isEnabled() {
      return Services.prefs.getBoolPref(PREF_ENABLED, false);
    },

    _getLogicalTreeTab(tab) {
      if (tab?.matches?.("tab-split-view-wrapper")) {
        return tab.tabs?.[0] || null;
      }
      return tab?.splitview?.tabs?.[0] || tab || null;
    },

    _getTreeNodeTabs(tab) {
      const logicalTab = this._getLogicalTreeTab(tab);
      return logicalTab?.splitview?.tabs?.length
        ? Array.from(logicalTab.splitview.tabs)
        : [logicalTab].filter(Boolean);
    },

    _getTreeCommandTabs(tab, { descendantsOnly = false } = {}) {
      const logicalTab = this._getLogicalTreeTab(tab);
      if (!logicalTab) {
        return [];
      }
      const nodes = descendantsOnly
        ? lazy.TreeTabsService.getDescendants(logicalTab)
        : [logicalTab, ...lazy.TreeTabsService.getDescendants(logicalTab)];
      return [...new Set(nodes.flatMap(node => this._getTreeNodeTabs(node)))];
    },

    _getTreeContextRoots() {
      const contextMenu = window.TabContextMenu;
      const tabs = contextMenu?.multiselected
        ? contextMenu.contextTabs
        : [contextMenu?.contextTab];
      const roots = [
        ...new Set(
          tabs
            .map(tab => this._getLogicalTreeTab(tab))
            .filter(tab => tab && !tab.closing && !tab.pinned)
        ),
      ];
      const rootSet = new Set(roots);
      return roots.filter(
        tab =>
          !lazy.TreeTabsService.getAncestors(tab).some(ancestor =>
            rootSet.has(ancestor)
          )
      );
    },

    _getStickyContextTabs() {
      const context = window.TabContextMenu;
      return [
        ...new Set(
          (context?.multiselected ? context.contextTabs : [context?.contextTab])
            .map(tab => this._getLogicalTreeTab(tab))
            .filter(tab => tab && !tab.closing && !tab.pinned)
        ),
      ];
    },

    _isStickyTreeTab(tab) {
      return this._getTreeNodeTabs(tab).some(pane =>
        lazy.TreeTabsService.isSticky(pane)
      );
    },

    _getTreeContextTabs(roots, options) {
      return [
        ...new Set(
          roots.flatMap(root => this._getTreeCommandTabs(root, options))
        ),
      ];
    },

    _setManuallyExpanded(tab, expanded) {
      if (expanded) {
        this._manuallyExpandedTabs.add(tab);
      } else {
        this._manuallyExpandedTabs.delete(tab);
      }
    },

    _updateNewTabActionButton() {
      if (this._newTabActionButton) {
        this._newTabActionButton.hidden = !(
          this._isEnabled() && this._tabContainer?.verticalMode
        );
      }
    },

    _updateNewTabActionPopup() {
      const base = this._getLogicalTreeTab(window.gBrowser?.selectedTab);
      const relationshipAvailable = !!(
        this._isEnabled() &&
        this._tabContainer?.verticalMode &&
        base &&
        !base.closing &&
        !base.pinned &&
        this._ownsTab(base)
      );
      for (const item of this._newTabActionButton?.querySelectorAll(
        "[data-tree-newtab-action]"
      ) || []) {
        item.disabled =
          item.dataset.treeNewtabAction != "independent" &&
          !relationshipAvailable;
      }
    },

    // Mirror the tree parent into openerTab, so extensions reading
    // openerTabId see the tree structure.
    _syncOpenerTab(attached, payload) {
      const tab = payload.tab;
      if (attached) {
        tab.openerTab = payload.parent;
      } else if (tab.openerTab == payload.previousParent) {
        tab.openerTab = null;
      }
    },

    _getDoubleClickBehavior() {
      return Services.prefs.getIntPref(PREF_DOUBLE_CLICK_BEHAVIOR, 0);
    },

    _isStickyActiveTabEnabled() {
      return Services.prefs.getBoolPref(PREF_STICKY_ACTIVE_TAB, false);
    },

    _shouldPropagateMutedState() {
      return Services.prefs.getBoolPref(PREF_PROPAGATE_MUTED_STATE, true);
    },

    _confirmCloseTreeTabCount(tabCount) {
      if (tabCount < 25) {
        return true;
      }
      const [title, button] = window.gBrowser.tabLocalization.formatValuesSync([
        {
          id: "tabbrowser-confirm-close-tabs-title",
          args: { tabCount },
        },
        { id: "tabbrowser-confirm-close-tabs-button" },
      ]);
      const flags =
        Services.prompt.BUTTON_POS_0 * Services.prompt.BUTTON_TITLE_IS_STRING +
        Services.prompt.BUTTON_POS_1 * Services.prompt.BUTTON_TITLE_CANCEL;
      return (
        Services.prompt.confirmEx(
          window,
          title,
          null,
          flags,
          button,
          null,
          null,
          null,
          {}
        ) == 0
      );
    },

    _handleTreeCloseButtonClick(event) {
      const path = event.composedPath();
      if (!path.some(node => node?.classList?.contains("tab-close-button"))) {
        return false;
      }
      const tab = path.find(node =>
        node?.classList?.contains("tabbrowser-tab")
      );
      if (
        !tab ||
        this._getLogicalTreeTab(tab) != tab ||
        !lazy.TreeTabsService.isCollapsed(tab)
      ) {
        return false;
      }
      const tabCount = lazy.TreeTabsService.getDescendants(tab).length + 1;
      if (this._confirmCloseTreeTabCount(tabCount)) {
        return false;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      return true;
    },

    _handleTreeAudioButtonClick(event) {
      const path = event.composedPath();
      const audioButton = path.find(node =>
        node?.classList?.contains("tab-audio-button")
      );
      const tab = this._getLogicalTreeTab(
        path.find(node => node?.classList?.contains("tabbrowser-tab"))
      );
      if (
        !audioButton ||
        !tab ||
        !lazy.TreeTabsService.isCollapsed(tab) ||
        tab.hasAttribute("soundplaying") ||
        tab.hasAttribute("muted") ||
        tab.hasAttribute("activemedia-blocked")
      ) {
        return false;
      }

      const descendants = lazy.TreeTabsService.getDescendants(tab);
      const unmute = descendants.some(
        descendant => descendant.linkedBrowser?.audioMuted
      );
      for (const descendant of descendants) {
        if (!descendant.linkedBrowser || descendant.closing) {
          continue;
        }
        if (unmute) {
          if (descendant.linkedBrowser.audioMuted) {
            descendant.toggleMuteAudio();
          }
          this._inheritedMuteTabs.delete(descendant);
        } else if (
          descendant.hasAttribute("soundplaying") &&
          !descendant.linkedBrowser.audioMuted
        ) {
          descendant.toggleMuteAudio();
          this._inheritedMuteTabs.add(descendant);
        }
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      return true;
    },

    _handleMutedStateChange(tab) {
      if (
        !this._isEnabled() ||
        !this._shouldPropagateMutedState() ||
        !tab ||
        tab.closing ||
        !this._ownsTab(tab)
      ) {
        return;
      }

      const descendants = lazy.TreeTabsService.getDescendants(tab);
      if (!descendants.length) {
        return;
      }

      const isMuted = tab.linkedBrowser?.audioMuted;
      if (isMuted && !lazy.TreeTabsService.isCollapsed(tab)) {
        return;
      }

      for (const child of descendants) {
        if (!child?.linkedBrowser || child.closing || !this._ownsTab(child)) {
          continue;
        }

        if (isMuted) {
          if (
            child.dataset.treeHidden != "true" ||
            !child.hasAttribute("soundplaying")
          ) {
            continue;
          }
          if (!child.linkedBrowser.audioMuted) {
            child.toggleMuteAudio();
            this._inheritedMuteTabs.add(child);
          }
          continue;
        }

        if (!this._inheritedMuteTabs.has(child)) {
          continue;
        }

        if (child.linkedBrowser.audioMuted) {
          child.toggleMuteAudio();
        }
        this._inheritedMuteTabs.delete(child);
      }
    },

    _handleTabHiddenChange(tab) {
      if (!this._isEnabled() || !tab || !this._ownsTab(tab) || tab.closing) {
        return;
      }

      // Ignore tree visibility state managed by data-tree-hidden.
      if (tab.hasAttribute("data-tree-hidden")) {
        return;
      }

      // Hidden tabs keep their tree links; if Branch Focus is active, ensure a
      // hidden focusRoot immediately exits focus (never blanking the strip) and
      // refresh the hidden out-of-branch tab count in the banner.
      const focusRoot =
        lazy.TreeTabsService.getFocusedBranchRoot?.(window) || null;
      if (focusRoot) {
        if (
          focusRoot.hidden ||
          focusRoot.hasAttribute?.("data-workspace-hidden")
        ) {
          lazy.TreeTabsService.exitBranchFocus(window);
          return;
        }
        if (!this._deferringTreeRender && !this._isWindowRestoring) {
          this._updateHiddenTabs();
          return;
        }
      }

      if (this._deferringTreeRender || this._isWindowRestoring) {
        this._stickyRenderPending = true;
        return;
      }
      this._scheduleStickyTabs();
    },

    _handleTabPinned(tab) {
      if (!this._isEnabled() || !tab || !this._ownsTab(tab)) {
        return;
      }
      this._withAutoCollapseSuppressed(() => {
        const service = lazy.TreeTabsService;
        const groups = lazy.TreeTabsGroups;
        const parent = service.getParent(tab);
        if (!service.isActive(window)) {
          service.detachAllChildren(tab, parent ? { reparentTo: parent } : {});
          service.detachTab(tab);
          return;
        }
        service.expandSubtree(tab);
        const children = service.getChildren(tab);
        const siblings = parent
          ? service.getChildren(parent)
          : service.getRootTabs(window);
        const siblingIndex = siblings.indexOf(tab);
        const options = {
          automaticTitle: true,
          parent,
          insertBefore: siblings[siblingIndex + 1] || null,
          insertAfter: siblings[siblingIndex - 1] || null,
          siblingIndex,
        };

        if (children.length && groups.isGroupTab(tab)) {
          const alias = groups.groupTabs(window, children, {
            ...options,
            temporary: false,
          });
          if (alias) {
            groups.updateGroupTabURI(tab, {
              temporary: null,
              temporaryAggressive: null,
              aliasGuid: lazy.TreeTabsStore.getTabGuid(alias, { create: true }),
            });
          }
        } else if (
          children.length &&
          Services.prefs.getBoolPref(PREF_AUTO_GROUP_PINNED_OPENER, true)
        ) {
          groups.groupTabs(window, children, {
            ...options,
            openerGuid: lazy.TreeTabsStore.getTabGuid(tab, { create: true }),
            origin: "auto",
          });
        } else {
          service.detachAllChildren(tab, parent ? { reparentTo: parent } : {});
        }
        service.detachTab(tab);
      });
      this._updateAllTabs();
    },

    _scheduleNativeGroupReconcile() {
      if (!this._isEnabled()) {
        return;
      }
      if (this._nativeGroupReconcileTimer) {
        window.clearTimeout(this._nativeGroupReconcileTimer);
      }
      this._nativeGroupReconcileTimer = window.setTimeout(() => {
        this._nativeGroupReconcileTimer = null;
        if (!this._isEnabled()) {
          return;
        }
        this._withFinalTreeRender(() => {
          const store = lazy.TreeTabsStore;
          let changed = false;
          if (store.isRestorePending(window)) {
            if (store.tryManualRestore(window)) {
              changed = true;
              this._syncSplitViewTrees();
              this._stopRestoreRetry();
              this._scheduleAllGroupCleanup();
            }
            if (store.isRestorePending(window)) {
              return;
            }
          }
          if (lazy.TreeTabsService.syncTabOrder(window) || changed) {
            this._updateAllTabs();
          }
        });
      });
    },

    _scheduleAllGroupCleanup(delay = 100) {
      if (!lazy.TreeTabsService.isActive(window)) {
        return;
      }
      this._groupCleanupScanAll = true;
      this._scheduleGroupCleanup([], delay);
    },

    _scheduleGroupCleanup(tabs, delay = 100) {
      if (!lazy.TreeTabsService.isActive(window)) {
        return;
      }
      for (const tab of tabs) {
        if (tab && !tab.closing && this._ownsTab(tab)) {
          this._groupCleanupTabs.add(tab);
        }
      }
      if (!this._groupCleanupScanAll && !this._groupCleanupTabs.size) {
        return;
      }
      if (this._groupCleanupTimer) {
        window.clearTimeout(this._groupCleanupTimer);
      }
      this._groupCleanupTimer = window.setTimeout(() => {
        this._groupCleanupTimer = null;
        const scanAll = this._groupCleanupScanAll;
        this._groupCleanupScanAll = false;
        const pending = this._groupCleanupTabs;
        this._groupCleanupTabs = new Set();
        if (!lazy.TreeTabsService.isActive(window)) {
          return;
        }
        // cleanupNeedlessGroupTabs does nothing while a window restores.
        // Keep the request and try again, rather than dropping it: a group
        // tab whose children closed meanwhile would otherwise stay for good.
        if (lazy.TreeTabsStore.isRestorePending(window)) {
          for (const tab of pending) {
            this._groupCleanupTabs.add(tab);
          }
          this._groupCleanupScanAll ||= scanAll;
          this._scheduleGroupCleanup([], 1000);
          return;
        }
        if (scanAll) {
          for (const tab of window.gBrowser.tabs) {
            if (!tab.closing && lazy.TreeTabsGroups.isGroupTab(tab)) {
              pending.add(tab);
            }
          }
        }
        if (pending.size) {
          lazy.TreeTabsGroups.cleanupNeedlessGroupTabs(
            window,
            Array.from(pending)
          );
        }
      }, delay);
    },

    _hasTreeStructure() {
      for (const tab of window.gBrowser.tabs) {
        if (lazy.TreeTabsService.getParent(tab)) {
          return true;
        }
        if (lazy.TreeTabsService.getChildren(tab).length) {
          return true;
        }
      }
      return false;
    },

    _maybeRestoreTreeStructure() {
      if (!this._isEnabled() || !window.gBrowser?.tabs?.length) {
        return false;
      }

      if (
        this._hasTreeStructure() &&
        !lazy.TreeTabsStore.isRestorePending(window)
      ) {
        return false;
      }

      this._startRestoreRetry();
      return this._maybeTryManualRestore();
    },

    _startRestoreRetry() {
      if (this._restoreRetryActive) {
        return;
      }

      this._restoreRetryActive = true;
      lazy.TreeTabsStore.ensureRestoreGuard(window);

      this._restoreRetryTimerId = window.setTimeout(() => {
        this._stopRestoreRetry({ clearGuard: true });
      }, RESTORE_RETRY_TIMEOUT_MS);
    },

    _stopRestoreRetry({ clearGuard = false } = {}) {
      this._restoreRetryActive = false;

      if (this._restoreRetryTimerId) {
        window.clearTimeout(this._restoreRetryTimerId);
        this._restoreRetryTimerId = null;
      }

      if (clearGuard) {
        lazy.TreeTabsStore.clearRestoreGuard(window);
      }
    },

    _maybeTryManualRestore() {
      if (
        !this._restoreRetryActive ||
        !this._isEnabled() ||
        !window.gBrowser?.tabs?.length ||
        !lazy.TreeTabsStore.tryManualRestore(window)
      ) {
        return false;
      }
      this._stopRestoreRetry();
      return true;
    },

    _isAutoCollapseOnSelectEnabled() {
      return Services.prefs.getBoolPref(PREF_AUTO_COLLAPSE_ON_SELECT, false);
    },

    _withAutoCollapseSuppressed(callback) {
      this._autoCollapseSuppressDepth += 1;
      try {
        return callback();
      } finally {
        this._autoCollapseSuppressDepth = Math.max(
          0,
          this._autoCollapseSuppressDepth - 1
        );
      }
    },

    _isUserInitiatedTabSelection(event) {
      if (!event?.isTrusted) {
        return false;
      }
      if (!window.windowUtils?.isHandlingUserInput) {
        return false;
      }
      if (this._isWindowRestoring || this._autoCollapseInProgress) {
        return false;
      }
      if (this._autoCollapseSuppressDepth > 0) {
        return false;
      }
      if (this._tabContainer?.hasAttribute("movingtab")) {
        return false;
      }
      return true;
    },

    _getTreeRoot(tab) {
      if (!tab) {
        return null;
      }
      let root = tab;
      let parent = lazy.TreeTabsService.getParent(root);
      while (parent) {
        root = parent;
        parent = lazy.TreeTabsService.getParent(root);
      }
      return root;
    },

    _maybeAutoCollapseOnSelect(event) {
      if (
        !this._isEnabled() ||
        !this._tabContainer?.verticalMode ||
        !this._isAutoCollapseOnSelectEnabled()
      ) {
        return;
      }
      if (!this._isUserInitiatedTabSelection(event)) {
        return;
      }

      const selectedTab = this._getLogicalTreeTab(event?.target);
      if (!selectedTab || !this._ownsTab(selectedTab) || selectedTab.closing) {
        return;
      }
      this._applyAutoCollapseForTab(selectedTab);
    },

    _applyAutoCollapseForTab(selectedTab) {
      this._autoCollapseInProgress = true;
      try {
        this._withFinalTreeRender(() => {
          const service = lazy.TreeTabsService;
          const ancestors = service.getAncestors(selectedTab);
          for (let i = ancestors.length - 1; i >= 0; i -= 1) {
            service.expandSubtree(ancestors[i]);
          }
          service.expandSubtree(selectedTab);

          const selectedRoot = this._getTreeRoot(selectedTab);
          if (!selectedRoot) {
            return;
          }
          service.expandSubtree(selectedRoot);

          const path = new Set([selectedTab, ...ancestors]);
          for (const ancestor of ancestors) {
            for (const child of service.getChildren(ancestor)) {
              if (
                !path.has(child) &&
                service.getChildren(child).length &&
                !service.isCollapsed(child) &&
                !this._manuallyExpandedTabs.has(child)
              ) {
                service.collapseSubtree(child);
              }
            }
          }

          for (const root of service.getRootTabs(window)) {
            if (root == selectedRoot || root.hidden) {
              continue;
            }
            if (
              service.getChildren(root).length &&
              !service.isCollapsed(root) &&
              !this._manuallyExpandedTabs.has(root)
            ) {
              service.collapseSubtree(root);
            }
          }
        });
      } finally {
        this._autoCollapseInProgress = false;
      }
    },

    _handleTabSelect(event) {
      if (!this._isEnabled()) {
        return;
      }
      const focusRoot = lazy.TreeTabsService.getFocusedBranchRoot(window);
      const selectedLogical = this._getLogicalTreeTab(event.target);
      if (
        focusRoot &&
        selectedLogical &&
        !selectedLogical.pinned &&
        !lazy.TreeTabsService.isTabInFocusedBranch(selectedLogical)
      ) {
        lazy.TreeTabsService.exitBranchFocus(window);
      }
      this._maybeAutoCollapseOnSelect(event);
      this._maybeScheduleSwitchingExpand(event.target);
      this._revealSelectedTab(event.target);
      if (this._isStickyActiveTabEnabled()) {
        this._updateStickySelectedVisibility(
          event.detail?.previousTab,
          event.target
        );
      }
    },

    _updateStickySelectedVisibility(previousTab, selectedTab) {
      if (this._deferTreeRender()) {
        return;
      }
      const selectedLogical = this._getLogicalTreeTab(selectedTab);
      const prevLogical = this._getLogicalTreeTab(previousTab);
      const candidates = new Set();
      if (prevLogical) {
        candidates.add(prevLogical);
      }
      if (
        this._lastStickySelectedTab &&
        this._lastStickySelectedTab !== selectedLogical
      ) {
        candidates.add(this._lastStickySelectedTab);
      }
      if (selectedLogical) {
        candidates.add(selectedLogical);
      }
      this._lastStickySelectedTab = selectedLogical;

      let changed = false;
      for (const anchor of candidates) {
        if (!anchor || anchor.closing || !this._ownsTab(anchor)) {
          continue;
        }
        const hasCollapsedAncestor = Boolean(
          lazy.TreeTabsService.getParent(anchor) &&
            lazy.TreeTabsService.isSubtreeCollapsed(anchor)
        );
        const wantHidden = hasCollapsedAncestor && anchor != selectedLogical;
        for (const pane of this._getTreeNodeTabs(anchor)) {
          if ((pane.dataset.treeHidden == "true") != wantHidden) {
            if (wantHidden) {
              pane.dataset.treeHidden = "true";
            } else {
              pane.removeAttribute("data-tree-hidden");
            }
            changed = true;
          }
        }
        if (anchor.splitview) {
          if (anchor.splitview.hasAttribute("data-tree-hidden") != wantHidden) {
            anchor.splitview.toggleAttribute("data-tree-hidden", wantHidden);
            changed = true;
          }
        }
      }
      if (changed) {
        for (const group of window.gBrowser.tabGroups || []) {
          const pTab = group.parentTab;
          if (!pTab || !candidates.has(pTab)) {
            continue;
          }
          const hidden = Boolean(
            pTab.isConnected &&
              !pTab.closing &&
              (pTab.dataset.treeHidden == "true" ||
                lazy.TreeTabsService.isCollapsed(pTab))
          );
          if (group.hasAttribute("data-tree-hidden") != hidden) {
            group.toggleAttribute("data-tree-hidden", hidden);
          }
        }
        this._tabContainer?._invalidateCachedVisibleTabs?.();
      }
      this._scheduleStickyTabs();
    },

    _handleTabAttrModified(event) {
      const changed = event.detail?.changed || [];
      if (!Array.isArray(changed)) {
        return;
      }
      if (changed.includes("muted")) {
        this._handleMutedStateChange(event.target);
      }
      if (changed.includes("muted") || changed.includes("soundplaying")) {
        this._updateAncestorSoundIndicators(event.target);
      }
      if (changed.includes("openerTab")) {
        this._handleOpenerChange(event.target);
      }
      if (changed.includes("label") && this._isEnabled()) {
        this._updateTabDisclosureLabel(event.target);
        if (lazy.TreeTabsService.getFocusedBranchRoot(window) === event.target) {
          this._updateFocusBanner(event.target);
        }
        for (const ancestor of lazy.TreeTabsService.getAncestors(
          event.target
        )) {
          this._updateTabTooltip(ancestor);
        }
      }
    },

    _updateAncestorSoundIndicators(tab) {
      if (!this._isEnabled() || !tab || !this._ownsTab(tab)) {
        return;
      }
      for (const ancestor of lazy.TreeTabsService.getAncestors(tab)) {
        this._updateTabSoundIndicator(ancestor);
      }
    },

    // A parent advertises the audio state of its subtree, so a collapsed
    // tree still shows that something inside it is playing or muted.
    _updateTabSoundIndicator(tab, descendants = null, soundState = null) {
      let hasSound = false;
      let hasMuted = false;
      if (soundState) {
        hasSound = soundState.hasSound;
        hasMuted = soundState.hasMuted;
      } else {
        descendants ??= lazy.TreeTabsService.getDescendants(tab);
        for (const descendant of descendants) {
          if (descendant.hasAttribute("muted")) {
            hasMuted = true;
          } else if (descendant.hasAttribute("soundplaying")) {
            hasSound = true;
          }
          if (hasSound && hasMuted) {
            break;
          }
        }
      }
      toggleAttrIfChanged(tab, "data-tree-has-sound-member", hasSound);
      toggleAttrIfChanged(tab, "data-tree-has-muted-member", hasMuted);
    },

    // An extension changed openerTabId on an existing tab; mirror the new
    // opener into the tree, the reverse of _syncOpenerTab. Our own writes
    // assign openerTab directly and never raise this notification.
    _handleOpenerChange(tab) {
      if (!this._isEnabled() || !tab || tab.closing || !this._ownsTab(tab)) {
        return;
      }
      const service = lazy.TreeTabsService;
      const currentParent = service.getParent(tab);
      const parent = this._getLogicalTreeTab(tab.openerTab);
      const valid = !!(
        this._getLogicalTreeTab(tab) == tab &&
        parent &&
        parent != tab &&
        !parent.closing &&
        !parent.pinned &&
        !tab.pinned &&
        this._ownsTab(parent)
      );
      if (!valid) {
        if (currentParent) {
          service.detachTab(tab);
        }
        return;
      }
      if (currentParent == parent) {
        return;
      }

      const children = service
        .getChildren(parent)
        .filter(child => child != tab)
        .sort((a, b) => a._tPos - b._tPos);
      const insertBefore = children.find(child => child._tPos > tab._tPos);
      const insertAfter = children.findLast(child => child._tPos < tab._tPos);
      let options = { index: 0 };
      if (insertBefore) {
        options = { insertBefore };
      } else if (insertAfter) {
        options = { insertAfter };
      }
      if (service.attachTab(tab, parent, options)) {
        TreeTabsDnD._syncSubtreeStripPosition(tab);
      }
    },

    _handleKeyEvent(event) {
      if (isolateDisclosureKeyEvent(event)) {
        return;
      }
      if (
        event.type == "keydown" &&
        event.currentTarget == window &&
        this._handleGlobalTreeKeyDown(event)
      ) {
        return;
      }
      const switchingModifier =
        Services.appinfo.OS == "Darwin" ? "Meta" : "Control";
      if (event.key == switchingModifier) {
        if (event.type == "keydown") {
          this._switchingModifierHeld = true;
        } else {
          this._switchingModifierHeld = false;
          this._cancelSwitchingExpand();
        }
      }
      if (event.type == "keydown" && event.currentTarget != window) {
        this._handleTabTreeKeyDown(event);
      }
    },

    _handleGlobalTreeKeyDown(event) {
      if (
        !this._isEnabled() ||
        !this._tabContainer?.verticalMode ||
        event.defaultPrevented ||
        event.isComposing ||
        !event.shiftKey
      ) {
        return false;
      }
      if (
        event
          .composedPath()
          .some(
            node =>
              node?.isContentEditable ||
              ["input", "textarea"].includes(node?.localName)
          )
      ) {
        return false;
      }
      const mac = Services.appinfo.OS == "Darwin";
      if (
        (mac && (!event.ctrlKey || event.altKey || event.metaKey)) ||
        (!mac && (!event.altKey || event.ctrlKey || event.metaKey))
      ) {
        return false;
      }
      if (
        !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)
      ) {
        return false;
      }

      const service = lazy.TreeTabsService;
      const tab = this._getLogicalTreeTab(window.gBrowser.selectedTab);
      if (!tab || tab.pinned) {
        return false;
      }
      let target = null;
      if (event.key == "ArrowLeft") {
        if (service.getChildren(tab).length && !service.isCollapsed(tab)) {
          service.collapseSubtree(tab);
          this._setManuallyExpanded(tab, false);
        } else {
          target = service.getParent(tab);
        }
      } else if (event.key == "ArrowRight") {
        if (service.isCollapsed(tab)) {
          service.expandSubtree(tab);
          this._setManuallyExpanded(tab, true);
        } else {
          target = service.getChildren(tab)[0] || null;
        }
      } else {
        const visible = service.getVisibleTabs(window);
        const index = visible.indexOf(tab);
        target = visible[index + (event.key == "ArrowUp" ? -1 : 1)] || null;
      }
      if (target && !target.closing) {
        this._focusTab(target);
      }
      event.preventDefault();
      event.stopPropagation();
      return true;
    },

    _handleDragEnd() {
      // Some drops skip the after* hook, while transition-driven moves may
      // reach it after dragend; delay the fallback reset for pending drops.
      if (TreeTabsDnD._dropPending) {
        const generation = TreeTabsDnD._dropGeneration;
        window.setTimeout(() => {
          if (
            TreeTabsDnD._dropPending &&
            TreeTabsDnD._dropGeneration == generation
          ) {
            TreeTabsDnD._endDrop();
          }
        }, 2000);
      } else {
        TreeTabsDnD._endDrop();
      }
      this._clearDropTarget();
      this._restoreDragAutoExpandedTabs();
    },

    // A link dropped onto a tab natively replaces that tab's page. Offer
    // opening it as a child of the tab instead: 0 load, 1 ask, 2 child.
    _maybeInterceptLinkDrop(event) {
      if (!this._isEnabled() || !this._tabContainer?.verticalMode) {
        return;
      }
      const types = event.dataTransfer?.types;
      if (!types || types.includes(TAB_DROP_TYPE)) {
        return;
      }

      const placement = TreeTabsDnD._previewExternalDropPlacement(event);
      if (placement?.mode == "group" && placement.group) {
        this._openDroppedLinksInGroup(event, placement.group);
        return;
      }

      const target = this._tabContainer.tabDragAndDrop?._getDragTarget?.(
        event,
        { ignoreSides: true }
      );
      const isGroupLabel = window.gBrowser.isTabGroupLabel?.(target);
      const targetTab =
        placement?.mode == "attach" && placement.parent
          ? placement.parent
          : target?.classList?.contains("tabbrowser-tab")
            ? target
            : null;
      const targetGroup = target?.group || targetTab?.group || null;
      if (isGroupLabel && targetGroup) {
        this._openDroppedLinksInGroup(event, targetGroup);
        return;
      }

      if (placement?.mode == "slot") {
        const dropped = this._readDroppedLinks(event);
        if (!dropped) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        this._clearDropTarget();
        this._openDroppedLinksAtSlot({
          ...dropped,
          inBackground: this._getDropInBackground(event),
          placement,
        });
        return;
      }

      const behavior = Services.prefs.getIntPref(PREF_DROP_LINKS_ON_TAB, 1);
      if (
        !targetTab ||
        targetTab.pinned ||
        targetTab.closing ||
        (behavior === 0 && !targetGroup)
      ) {
        return;
      }

      const dropped = this._readDroppedLinks(event);
      if (!dropped) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      this._clearDropTarget();
      this._openDroppedLinksOnTab({
        ...dropped,
        behavior,
        inBackground: this._getDropInBackground(event),
        targetGroup,
        targetTab,
      });
    },

    _readDroppedLinks(event) {
      let links;
      try {
        links = Services.droppedLinkHandler.dropLinks(event, true);
      } catch {
        return null;
      }
      if (!links?.length) {
        return null;
      }
      return {
        urls: links.map(link => link.url),
        triggeringPrincipal:
          Services.droppedLinkHandler.getTriggeringPrincipal(event),
        policyContainer: Services.droppedLinkHandler.getPolicyContainer(event),
      };
    },

    _getDropInBackground(event) {
      const configured = Services.prefs.getBoolPref(
        "browser.tabs.loadInBackground"
      );
      return event.shiftKey ? !configured : configured;
    },

    async _confirmDroppedLinks(urls) {
      return lazy.OpenInTabsUtils.promiseConfirmOpenInTabs(urls.length, window);
    },

    async _openDroppedLinksOnTab({
      behavior,
      inBackground,
      policyContainer,
      targetGroup,
      targetTab,
      triggeringPrincipal,
      urls,
    }) {
      targetTab = this._getLogicalTreeTab(targetTab);
      targetGroup ||= targetTab?.group || null;
      try {
        let action = behavior;
        if (action === 1) {
          action = await this._promptDropLinkAction();
        }
        if (targetTab.closing || !(await this._confirmDroppedLinks(urls))) {
          return;
        }
        if (action !== 2) {
          window.gBrowser.loadTabs(urls, {
            inBackground: true,
            replace: true,
            allowThirdPartyFixup: true,
            targetTab,
            tabGroup: targetGroup,
            triggeringPrincipal,
            policyContainer,
            userContextId: targetTab.userContextId,
          });
          return;
        }

        const service = lazy.TreeTabsService;
        let previousChild = service.getChildren(targetTab).at(-1) || null;
        let firstTab = null;
        for (const url of urls) {
          const tab = window.gBrowser.addTab(url, {
            triggeringPrincipal,
            policyContainer,
            allowThirdPartyFixup: true,
            openerBrowser: targetTab.linkedBrowser,
            tabGroup: targetGroup,
            userContextId: targetTab.userContextId,
          });
          service.attachTab(
            tab,
            targetTab,
            previousChild ? { insertAfter: previousChild } : { index: 0 }
          );
          TreeTabsDnD._syncSubtreeStripPosition(tab);
          previousChild = tab;
          firstTab ||= tab;
        }
        if (firstTab && !inBackground) {
          window.gBrowser.selectedTab = firstTab;
        }
      } finally {
        this._restoreDragAutoExpandedTabs();
      }
    },

    async _openDroppedLinksAtSlot({
      inBackground,
      placement,
      policyContainer,
      triggeringPrincipal,
      urls,
    }) {
      const parent =
        placement?.parent?.isConnected && !placement.parent.closing
          ? this._getLogicalTreeTab(placement.parent)
          : null;
      const contiguousGroup = row =>
        row?.group && !row.group.noncontiguous ? row.group : null;
      const targetGroup =
        placement && "targetGroup" in placement
          ? placement.targetGroup
          : parent?.group ||
            (contiguousGroup(placement?.prevRow) &&
            contiguousGroup(placement?.prevRow) ==
              contiguousGroup(placement?.nextRow)
              ? contiguousGroup(placement.prevRow)
              : null);
      const userContextId =
        Number(
          (parent || window.gBrowser.selectedTab)?.getAttribute(
            "usercontextid"
          ) || 0
        ) || 0;
      try {
        if (!(await this._confirmDroppedLinks(urls))) {
          return;
        }
        let insertAfter =
          placement?.insertAfter?.isConnected && !placement.insertAfter.closing
            ? placement.insertAfter
            : null;
        let firstTab = null;
        for (const url of urls) {
          const tab = window.gBrowser.addTab(url, {
            triggeringPrincipal,
            policyContainer,
            allowThirdPartyFixup: true,
            ...(parent ? { openerBrowser: parent.linkedBrowser } : {}),
            ...(targetGroup ? { tabGroup: targetGroup } : {}),
            userContextId,
          });
          TreeTabsDnD._applyPlacement(tab, {
            parent,
            insertAfter,
          });
          TreeTabsDnD._syncSubtreeStripPosition(tab);
          insertAfter = tab;
          firstTab ||= tab;
        }
        if (firstTab && !inBackground) {
          window.gBrowser.selectedTab = firstTab;
        }
      } finally {
        this._restoreDragAutoExpandedTabs();
      }
    },

    async _openDroppedLinksInGroup(event, group) {
      const dropped = this._readDroppedLinks(event);
      if (!group || !dropped) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      this._clearDropTarget();
      const inBackground = this._getDropInBackground(event);
      try {
        if (!(await this._confirmDroppedLinks(dropped.urls))) {
          return;
        }
        const tabs = window.gBrowser.loadTabs(dropped.urls, {
          inBackground,
          replace: false,
          allowThirdPartyFixup: true,
          tabGroup: group,
          preserveGroupMembership: true,
          triggeringPrincipal: dropped.triggeringPrincipal,
          policyContainer: dropped.policyContainer,
        });
        if (tabs.length && !inBackground) {
          window.gBrowser.selectedTab = tabs[0];
        }
      } finally {
        this._restoreDragAutoExpandedTabs();
      }
    },

    async _promptDropLinkAction() {
      const [title, message, loadLabel, childLabel, remember] =
        await window.document.l10n.formatValues([
          { id: "waterfox-tree-drop-link-title" },
          { id: "waterfox-tree-drop-link-message" },
          { id: "waterfox-tree-drop-link-load" },
          { id: "waterfox-tree-drop-link-child" },
          { id: "waterfox-tree-drop-link-remember" },
        ]);
      const flags =
        Services.prompt.BUTTON_POS_0 * Services.prompt.BUTTON_TITLE_IS_STRING +
        Services.prompt.BUTTON_POS_1 * Services.prompt.BUTTON_TITLE_IS_STRING;
      const checkState = { value: false };
      const choice = Services.prompt.confirmEx(
        window,
        title,
        message,
        flags,
        childLabel,
        loadLabel,
        null,
        remember,
        checkState
      );
      const action = choice === 0 ? 2 : 0;
      if (checkState.value) {
        Services.prefs.setIntPref(PREF_DROP_LINKS_ON_TAB, action);
      }
      return action;
    },

    _handleNewTabActionCommand(event) {
      const action = event.target?.dataset?.treeNewtabAction;
      if (!action || !this._isEnabled() || !this._tabContainer?.verticalMode) {
        return;
      }
      const gBrowser = window.gBrowser;
      const service = lazy.TreeTabsService;
      const base = this._getLogicalTreeTab(gBrowser.selectedTab);
      if (!base || (action != "independent" && base.pinned)) {
        return;
      }

      let anchor = null;
      let parent = null;
      if (action == "child") {
        parent = base;
        anchor = service.getSubtreeEndAnchor(base);
      } else if (action == "next-sibling") {
        parent = service.getParent(base);
        anchor = service.getSubtreeEndAnchor(base);
      } else if (action == "sibling") {
        parent = service.getParent(base);
        anchor = parent
          ? service.getSubtreeEndAnchor(parent)
          : base.group?.tabs.at(-1) ||
            Array.from(gBrowser.tabs).findLast(tab => !tab.pinned);
      }

      const newTab = gBrowser.addTrustedTab(
        window.BROWSER_NEW_TAB_URL || "about:newtab",
        {
          tabIndex: anchor ? anchor._tPos + 1 : undefined,
          tabGroup: action == "independent" ? null : base.group,
          focusUrlBar: true,
        }
      );
      if (action == "child") {
        service.attachTab(newTab, base);
      } else if (action == "next-sibling") {
        service.onTabOpened(newTab, { nextSiblingOf: base });
      } else if (action == "sibling" && parent) {
        service.attachTab(newTab, parent);
      } else {
        service.detachTab(newTab);
      }
      gBrowser.selectedTab = newTab;
    },

    // Landing on a collapsed parent while cycling tabs with the accelerator
    // held expands it after a short hold, so the next cycle can reach inside.
    _maybeScheduleSwitchingExpand(tab) {
      this._cancelSwitchingExpand();
      tab = this._getLogicalTreeTab(tab);
      if (
        !lazy.TreeTabsService.isActive(window) ||
        !this._switchingModifierHeld ||
        !tab ||
        !this._ownsTab(tab) ||
        !lazy.TreeTabsService.isCollapsed(tab) ||
        !lazy.TreeTabsService.getChildren(tab).length
      ) {
        return;
      }
      this._switchingExpandTimer = window.setTimeout(() => {
        this._switchingExpandTimer = null;
        if (
          !lazy.TreeTabsService.isActive(window) ||
          tab.closing ||
          this._getLogicalTreeTab(window.gBrowser?.selectedTab) != tab ||
          !lazy.TreeTabsService.isCollapsed(tab)
        ) {
          return;
        }
        this._withAutoCollapseSuppressed(() => {
          if (this._isAutoCollapseOnSelectEnabled()) {
            this._applyAutoCollapseForTab(tab);
          } else {
            lazy.TreeTabsService.expandSubtree(tab);
          }
        });
      }, 800);
    },

    _cancelSwitchingExpand() {
      if (this._switchingExpandTimer) {
        window.clearTimeout(this._switchingExpandTimer);
        this._switchingExpandTimer = null;
      }
    },

    // Selection can land on a tab hidden by a collapsed ancestor, e.g. the
    // successor picked when the active tab closes, since Firefox does not
    // know about tree visibility. An invisible active tab is worse than
    // expanding the tree, so reveal it.
    _revealSelectedTab(tab) {
      tab = this._getLogicalTreeTab(tab);
      if (
        !lazy.TreeTabsService.isActive(window) ||
        !tab ||
        tab.closing ||
        !this._ownsTab(tab) ||
        this._isWindowRestoring ||
        this._isStickyActiveTabEnabled() ||
        !lazy.TreeTabsService.isSubtreeCollapsed(tab)
      ) {
        return;
      }
      this._withAutoCollapseSuppressed(() => {
        const ancestors = lazy.TreeTabsService.getAncestors(tab);
        for (let i = ancestors.length - 1; i >= 0; i -= 1) {
          lazy.TreeTabsService.expandSubtree(ancestors[i]);
        }
      });
    },

    // The inverse case: a collapse is hiding the active tab, so selection
    // moves to the nearest visible ancestor, like closing a folder in a
    // file manager.
    _moveSelectionOutOfCollapsedSubtree(collapsedRoot) {
      if (
        !lazy.TreeTabsService.isActive(window) ||
        this._isStickyActiveTabEnabled()
      ) {
        return;
      }
      const selected = window.gBrowser?.selectedTab;
      const logicalSelected = this._getLogicalTreeTab(selected);
      if (
        !logicalSelected ||
        logicalSelected == collapsedRoot ||
        !lazy.TreeTabsService.getAncestors(logicalSelected).includes(
          collapsedRoot
        ) ||
        !lazy.TreeTabsService.isSubtreeCollapsed(logicalSelected)
      ) {
        return;
      }
      let target = collapsedRoot;
      while (target && lazy.TreeTabsService.isSubtreeCollapsed(target)) {
        target = lazy.TreeTabsService.getParent(target);
      }
      if (target && !target.closing) {
        // Moving focus out of hidden descendants is an automatic selection.
        // Keep native anchoring, without scheduling a scroll to the ancestor.
        this._withAutoCollapseSuppressed(() =>
          window.gBrowser.withDecoupledTabStrip(() => this._focusTab(target), {
            preserveViewport: false,
          })
        );
      }
    },

    // Repair the tree after a move the tree DnD did not make, e.g. "Move
    // Tab to Start" or an extension calling tabs.move. The moved tab keeps
    // children that still sit directly behind it, sheds the rest, and then
    // re-attaches by the same neighbour rules as a gesture-less drop.
    _maybeFixupTreeOnExternalMove(tab) {
      if (
        TreeTabsDnD._suppressMoveFixup ||
        !tab ||
        tab.pinned ||
        tab.splitview ||
        tab.closing ||
        !this._ownsTab(tab) ||
        this._isWindowRestoring ||
        lazy.TreeTabsStore._restoringWindows?.has(window) ||
        lazy.TreeTabsStore.isRestoringClosedTreeSet(window)
      ) {
        return;
      }
      const service = lazy.TreeTabsService;
      const hasBrokenChildren =
        service.getChildren(tab).length > 0 && !this._isSubtreeContiguous(tab);
      if (tab.group) {
        const currentParent = service.getParent(tab);
        const hasBrokenParent = Boolean(
          currentParent &&
            (currentParent._tPos >= tab._tPos ||
              !this._isSubtreeContiguous(currentParent))
        );
        const nextInStrip = Number.isInteger(tab._tPos)
          ? window.gBrowser?.tabs?.[tab._tPos + 1] || null
          : null;
        const bisectsExistingSubtree = Boolean(
          !currentParent &&
            nextInStrip &&
            !nextInStrip.pinned &&
            service.getParent(nextInStrip) &&
            service
              .getAncestors(nextInStrip)
              .some(anc => Number.isInteger(anc._tPos) && anc._tPos < tab._tPos)
        );
        if (!hasBrokenChildren && !hasBrokenParent && !bisectsExistingSubtree) {
          return;
        }
      }
      if (hasBrokenChildren) {
        const canMoveCollapsedSubtree =
          service.isCollapsed(tab) &&
          this._tabContainer?.verticalMode &&
          (!tab.group ||
            tab.group.noncontiguous ||
            service.getDescendants(tab).every(desc => desc.group === tab.group));
        if (canMoveCollapsedSubtree) {
          // A collapsed subtree moves as one unit, so bring the descendants
          // along, hidden ones included. With no visible tree the subtree
          // stays behind under the promoted first child instead.
          this._moveSubtreeAfter(tab);
        } else {
          service.onTabMoved(tab, { detachChildren: true });
        }
      }
      const placement = TreeTabsDnD._resolvePlacement(tab, null, null);
      if (placement) {
        TreeTabsDnD._applyPlacement(tab, placement);
      }
    },

    _moveSubtreeAfter(tab) {
      const descendants = TreeTabsDnD._toNativeMovingElements(
        lazy.TreeTabsService.getDescendants(tab)
      );
      if (!descendants.length) {
        return;
      }
      const wasSuppressed = TreeTabsDnD._suppressMoveFixup;
      TreeTabsDnD._suppressMoveFixup = true;
      try {
        window.gBrowser.moveTabsAfter(descendants, tab.splitview || tab);
      } finally {
        TreeTabsDnD._suppressMoveFixup = wasSuppressed;
      }
    },

    _isSubtreeContiguous(tab) {
      const elements = TreeTabsDnD._toNativeMovingElements(
        TreeTabsDnD._collectSubtreeTabs(tab, lazy.TreeTabsService)
      );
      const tabs = elements.flatMap(item => item.tabs || [item]);
      return tabs.every((item, index) => item._tPos == tab._tPos + index);
    },

    // Guarantee every descendant of `rootTab` sits physically below its tree
    // parent on the strip (never at `_tPos < parent._tPos`) while preserving
    // intentional separated-descendant gaps that are already below `parent`.
    _repairDescendantsAboveParent(rootTab) {
      const logicalRoot = this._getLogicalTreeTab(rootTab);
      if (
        !logicalRoot ||
        logicalRoot.pinned ||
        logicalRoot.closing ||
        !this._ownsTab(logicalRoot) ||
        this._isWindowRestoring ||
        lazy.TreeTabsStore?._sessionRestoringWindows?.has?.(window) ||
        lazy.TreeTabsStore?.isRestoringClosedTreeSet?.(window) ||
        typeof window.gBrowser?.moveTabsAfter !== "function"
      ) {
        return false;
      }
      const service = lazy.TreeTabsService;
      const descendants = service.getDescendants(logicalRoot);
      if (!descendants.length) {
        return false;
      }
      // Snapshot logical sibling order before any strip move triggers
      // `TreeTabsService.onTabMoved`, which temporarily re-sorts `children`
      // by intermediate `_tPos` while later siblings are still above `parent`.
      const originalChildrenByParent = new Map([
        [logicalRoot, service.getChildren(logicalRoot)],
      ]);
      const originalSubtreeDescendants = new Map();
      for (const d of descendants) {
        const children = service.getChildren(d);
        if (children.length) {
          originalChildrenByParent.set(d, children);
        }
        originalSubtreeDescendants.set(d, service.getDescendants(d));
      }
      let movedAny = false;
      const wasSuppressed = TreeTabsDnD._suppressMoveFixup;
      TreeTabsDnD._suppressMoveFixup = true;
      try {
        for (const node of descendants) {
          if (!node || node.pinned || node.closing || !this._ownsTab(node)) {
            continue;
          }
          const parent = service.getParent(node);
          if (
            !parent ||
            parent.pinned ||
            parent.closing ||
            !Number.isInteger(node._tPos) ||
            !Number.isInteger(parent._tPos) ||
            node._tPos > parent._tPos
          ) {
            continue;
          }
          const siblings =
            originalChildrenByParent.get(parent) || service.getChildren(parent);
          const idx = siblings.indexOf(node);
          let anchor = parent;
          let anchorEndPos = (parent.splitview?.tabs?.at(-1) || parent)._tPos;
          for (let i = 0; i < idx; i++) {
            const prev = siblings[i];
            if (
              !prev ||
              prev.pinned ||
              prev.closing ||
              !Number.isInteger(prev._tPos) ||
              prev._tPos <= parent._tPos
            ) {
              continue;
            }
            let prevEnd = prev;
            let prevEndPos = (prev.splitview?.tabs?.at(-1) || prev)._tPos;
            for (const d of originalSubtreeDescendants.get(prev) ||
              service.getDescendants(prev)) {
              const dEnd = d?.splitview?.tabs?.at(-1) || d;
              if (
                d &&
                !d.pinned &&
                !d.closing &&
                Number.isInteger(dEnd?._tPos) &&
                dEnd._tPos > prevEndPos
              ) {
                prevEnd = d;
                prevEndPos = dEnd._tPos;
              }
            }
            if (prevEndPos >= anchorEndPos) {
              anchor = prevEnd;
              anchorEndPos = prevEndPos;
            }
          }
          const moveEl = node.splitview || node;
          const anchorEl = anchor.splitview || anchor;
          if (moveEl !== anchorEl) {
            window.gBrowser.moveTabsAfter([moveEl], anchorEl);
            movedAny = true;
          }
        }
      } finally {
        TreeTabsDnD._suppressMoveFixup = wasSuppressed;
      }
      return movedAny;
    },

    _ownsTab(tab) {
      return tab?.documentGlobal == window;
    },

    _getTabFromEvent(event) {
      let node = event?.target;
      while (node && node != this._tabContainer) {
        if (node.classList?.contains("tabbrowser-tab")) {
          return node;
        }
        node = node.parentNode;
      }
      return null;
    },

    _getTwistyTabFromEvent(event) {
      if (
        !this._isEnabled() ||
        !this._tabContainer?.verticalMode ||
        !this._tabContainer.hasAttribute("expanded") ||
        (event?.button != 0 && event?.button != 1)
      ) {
        return null;
      }
      const disclosure = event.target?.closest?.(".tab-tree-disclosure");
      const tab = disclosure?.closest(".tabbrowser-tab");
      return disclosure &&
        !disclosure.hidden &&
        this._ownsTab(tab) &&
        !tab.closing &&
        !tab.pinned &&
        lazy.TreeTabsService.getChildren(tab).length
        ? tab
        : null;
    },

    _handleTabTwistyMouseDown(event) {
      if (!this._getTwistyTabFromEvent(event)) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
    },

    _handleTabTwistyClick(event) {
      const tab = this._getTwistyTabFromEvent(event);
      if (!tab) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      if (event.button != 0) {
        return;
      }
      this._withAutoCollapseSuppressed(() => {
        const expand = lazy.TreeTabsService.isCollapsed(tab);
        lazy.TreeTabsService.toggleCollapsed(tab);
        this._setManuallyExpanded(tab, expand);
      });
    },

    _handleStripNewTabButtonCommand(event) {
      const src = event.sourceEvent;
      if (src?.shiftKey || src?.ctrlKey || src?.metaKey || src?.altKey) {
        return;
      }
      const selector =
        "#tabs-newtab-button, #vertical-tabs-newtab-button, #new-tab-button";
      const originNode =
        src?.composedTarget ||
        src?.originalTarget ||
        src?.target ||
        event?.explicitOriginalTarget ||
        null;
      const fromStripBtn =
        originNode?.closest?.(selector) ||
        (src?.type === "keydown" &&
          document.activeElement?.closest?.(selector));
      if (!fromStripBtn) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      const targetWin =
        fromStripBtn.ownerGlobal &&
        !fromStripBtn.ownerGlobal.closed &&
        fromStripBtn.ownerGlobal.gBrowser
          ? fromStripBtn.ownerGlobal
          : window;
      targetWin.focus?.();
      targetWin.gBrowser?.addNewTabAtEnd?.();
    },

    _handleTabTwistyContextMenu(event) {
      if (!this._isEnabled() || !this._tabContainer?.verticalMode) {
        return;
      }
      if (event.target?.closest?.(".tab-tree-disclosure")) {
        // .tab-tree-disclosure is a direct child of <tab>, so in vertical tabs its
        // two-hop flattenedTreeParentNode is the <slot> inside #tabbrowser-arrowscrollbox's
        // shadow root rather than an element under #vertical-tabs. Stop default-group
        // bubbling at #tabbrowser-tabs so #sidebar-container's onSidebarPopupShowing
        // does not call preventDefault() before <tab>'s system-group popup listener runs.
        event.stopPropagation();
      }
      if (
        event.button !== 2 ||
        !Services.prefs.getBoolPref("browser.tabs.contextMenu.anchorToTab", true)
      ) {
        return;
      }
      const tab = event.target?.closest?.("tab.tabbrowser-tab");
      if (!tab || !this._tabContextMenu) {
        return;
      }
      // Anchor the popup flush against the inner edge of the vertical tab strip
      // so right-side sidebars flare inward over the page instead of spilling off-monitor.
      const tabRect = tab.getBoundingClientRect();
      const isRightSidebar =
        tabRect.left + tabRect.width / 2 > window.innerWidth / 2;
      this._tabContextMenu.setAttribute("flip", "slide");
      event.preventDefault();
      event.stopPropagation();
      this._tabContextMenu.openPopup(
        tab,
        isRightSidebar ? "start_before" : "end_before",
        0,
        0,
        true,
        false,
        event
      );
    },

    _closeTreeTabs(tab) {
      this._closeTrees([this._getLogicalTreeTab(tab)]);
    },

    _withClosedTreeSet(tabs, callback) {
      const store = lazy.TreeTabsStore;
      const ownsSnapshot =
        !store.hasActiveClosedTreeSet(window) &&
        store.beginClosedTreeSet(window, tabs);
      try {
        return callback();
      } finally {
        if (ownsSnapshot) {
          store.finishClosedTreeSet(window);
        }
      }
    },

    async _closeTrees(roots, { descendantsOnly = false, confirm = true } = {}) {
      const tabsToClose = this._getTreeContextTabs(roots, {
        descendantsOnly,
      }).filter(tab => this._ownsTab(tab) && !tab.closing && !tab.pinned);
      if (
        !tabsToClose.length ||
        (confirm && !this._confirmCloseTreeTabCount(tabsToClose.length))
      ) {
        return;
      }
      // Native group removal must not defer beyond the explicit-close scope.
      const needsPreflight = tabsToClose.some(
        tab => tab.group || window.gBrowser._hasBeforeUnload?.(tab)
      );
      if (needsPreflight) {
        if (await window.gBrowser.runBeforeUnloadForTabs(tabsToClose)) {
          return;
        }
      }
      if (window.closed) {
        return;
      }
      const checkedTabs = new Set(tabsToClose);
      const currentTabs = this._getTreeContextTabs(roots, {
        descendantsOnly,
      }).filter(tab => this._ownsTab(tab) && !tab.closing && !tab.pinned);
      if (
        currentTabs.length != checkedTabs.size ||
        currentTabs.some(tab => !checkedTabs.has(tab))
      ) {
        return;
      }
      this._withClosedTreeSet(tabsToClose, () => {
        this._withFinalTreeRender(() => {
          lazy.TreeTabsService.withExplicitClose(tabsToClose, () => {
            window.gBrowser.removeTabs(tabsToClose, {
              skipPermitUnload: needsPreflight,
            });
          });
        });
      });
    },

    _removeTreeTabs(tabsToClose, baseTab = null) {
      tabsToClose = [
        ...new Set(tabsToClose.flatMap(tab => this._getTreeNodeTabs(tab))),
      ].filter(tab => tab && !tab.closing);
      const members = baseTab
        ? [...this._getTreeNodeTabs(baseTab), ...tabsToClose]
        : tabsToClose;
      this._withClosedTreeSet(members, () => {
        if (tabsToClose.length) {
          // The parent already chose the entire subtree. Reapplying each
          // descendant's normal parent-close policy would create new group
          // tabs for children that are also being closed. Keep native unload
          // checks, so a descendant can still veto its own removal.
          lazy.TreeTabsService.withExplicitClose(tabsToClose, () => {
            window.gBrowser.removeTabs(tabsToClose);
          });
        }
      });
    },

    _handleTabDoubleClick(event) {
      if (this._getTwistyTabFromEvent(event)) {
        return;
      }

      if (
        !this._isEnabled() ||
        !this._tabContainer?.verticalMode ||
        event?.button != 0
      ) {
        return;
      }

      const tab = this._getLogicalTreeTab(this._getTabFromEvent(event));
      if (!tab || !this._ownsTab(tab) || tab.closing) {
        return;
      }

      const behavior = this._getDoubleClickBehavior();
      if (behavior == 2) {
        return;
      }

      if (behavior == 0 && !lazy.TreeTabsService.getChildren(tab).length) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();

      this._withAutoCollapseSuppressed(() => {
        if (behavior == 1) {
          this._closeTreeTabs(tab);
          return;
        }
        const expand = lazy.TreeTabsService.isCollapsed(tab);
        lazy.TreeTabsService.toggleCollapsed(tab);
        this._setManuallyExpanded(tab, expand);
      });
    },

    _focusTab(tab) {
      if (!tab || tab.closing || tab == window.gBrowser.selectedTab) {
        return;
      }
      window.gBrowser.selectedTab = tab;
    },

    _handleTabTreeKeyDown(event) {
      if (
        !this._isEnabled() ||
        !this._tabContainer?.verticalMode ||
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      ) {
        return;
      }

      if (event.key != "ArrowLeft" && event.key != "ArrowRight") {
        return;
      }

      const tab = this._getLogicalTreeTab(
        this._getTabFromEvent(event) || window.gBrowser?.selectedTab
      );
      if (!tab || !this._ownsTab(tab) || tab.closing) {
        return;
      }

      const children = lazy.TreeTabsService.getChildren(tab);
      const hasChildren = !!children.length;
      const isCollapsed = hasChildren && lazy.TreeTabsService.isCollapsed(tab);

      if (event.key == "ArrowLeft") {
        if (hasChildren && !isCollapsed) {
          event.preventDefault();
          event.stopPropagation();
          lazy.TreeTabsService.collapseSubtree(tab);
          this._setManuallyExpanded(tab, false);
          return;
        }

        const parent = lazy.TreeTabsService.getParent(tab);
        if (parent && !parent.closing) {
          event.preventDefault();
          event.stopPropagation();
          this._focusTab(parent);
        }
        return;
      }

      if (!hasChildren) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();

      if (isCollapsed) {
        lazy.TreeTabsService.expandSubtree(tab);
        this._setManuallyExpanded(tab, true);
        return;
      }

      const firstChild = children[0];
      if (firstChild && !firstChild.closing) {
        this._focusTab(firstChild);
      }
    },

    _updateEnabledState() {
      const enabled = this._isEnabled();
      if (enabled) {
        lazy.TreeTabsService.init(window);
      }

      if (this._verticalTabsBox) {
        this._verticalTabsBox.toggleAttribute("tree-tabs-enabled", enabled);
      }

      this._updateTreeContextMenuVisibility();
      this._updateNewTabActionButton();

      this._clearDropTarget();
      if (enabled) {
        this._withFinalTreeRender(() => {
          this._maybeRestoreTreeStructure();
          this._syncSplitViewTrees();
          this._updateAllTabs();
        });
        this._scheduleNativeGroupReconcile();
        this._scheduleAllGroupCleanup(1000);
      } else {
        // Keep the model so toggling the pref back on brings the tree back.
        this._treeRenderPending = false;
        this._inheritedMuteTabs = new WeakSet();
        this._clearAllTabs();
      }
    },

    // Restore and normalization own their final synchronous projection, including
    // updates requested by model observers and selection repair along the way.
    _withFinalTreeRender(callback) {
      const wasDeferring = this._deferringTreeRender;
      this._deferringTreeRender = true;
      let pending;
      try {
        callback();
      } finally {
        this._deferringTreeRender = wasDeferring;
        pending = this._treeRenderPending;
        if (!wasDeferring && !this._isWindowRestoring) {
          if (pending) {
            this._pendingTabUpdates.clear();
            this._stickyRenderPending = false;
            this._updateAllTabs();
          } else if (this._pendingTabUpdates.size) {
            const tabsToUpdate = [...this._pendingTabUpdates];
            this._pendingTabUpdates.clear();
            this._stickyRenderPending = false;
            for (const targetTab of tabsToUpdate) {
              if (targetTab?.isConnected && !targetTab.closing) {
                this._updateTab(targetTab);
              }
            }
            this._scheduleStickyTabs();
          } else if (this._stickyRenderPending) {
            this._stickyRenderPending = false;
            this._scheduleStickyTabs();
          }
          if (!pending && this._pendingBranchMetadata.size) {
            const parents = this._pendingBranchMetadata;
            this._pendingBranchMetadata = new Set();
            this._refreshBranchMetadata(parents);
          }
        }
      }
      return pending;
    },

    _deferTreeRender() {
      if (this._deferringTreeRender || this._isWindowRestoring) {
        this._treeRenderPending = true;
        return true;
      }
      return false;
    },

    _getTabContent(tab) {
      let content = this._tabContentCache.get(tab);
      if (!content?.isConnected) {
        content = tab.querySelector(".tab-content");
        if (content) {
          this._tabContentCache.set(tab, content);
        }
      }
      return content;
    },

    _getTabDisclosure(tab) {
      let disclosure = this._tabDisclosureCache.get(tab);
      if (!disclosure?.isConnected) {
        disclosure = tab.querySelector(".tab-tree-disclosure");
        if (disclosure) {
          this._tabDisclosureCache.set(tab, disclosure);
        }
      }
      return disclosure;
    },

    _buildTreeRenderSnapshot(tabs) {
      const service = lazy.TreeTabsService;
      const parentByTab = new Map();
      const childrenByTab = new Map();
      const levelByTab = new Map();
      const collapsedByTab = new Map();
      const descendantCountByTab = new Map();
      const soundByTab = new Map();

      for (const tab of tabs) {
        parentByTab.set(tab, service.getParent(tab));
        childrenByTab.set(tab, service.getChildren(tab));
        collapsedByTab.set(tab, service.isCollapsed(tab));
      }

      const resolveLevel = tab => {
        if (levelByTab.has(tab)) {
          return levelByTab.get(tab);
        }
        const chain = [];
        const seen = new Set();
        let cursor = tab;
        let baseLevel = 0;
        while (cursor && !seen.has(cursor)) {
          if (levelByTab.has(cursor)) {
            baseLevel = levelByTab.get(cursor);
            break;
          }
          seen.add(cursor);
          chain.push(cursor);
          const parent = parentByTab.has(cursor)
            ? parentByTab.get(cursor)
            : service.getParent(cursor);
          if (!parent) {
            baseLevel = 0;
            break;
          }
          cursor = parent;
        }
        for (let i = chain.length - 1; i >= 0; i--) {
          baseLevel = i === chain.length - 1 && !parentByTab.get(chain[i])
            ? 0
            : baseLevel + 1;
          levelByTab.set(chain[i], baseLevel);
        }
        return levelByTab.get(tab) ?? 0;
      };

      const computingSubtree = new Set();
      const resolveSubtree = tab => {
        if (descendantCountByTab.has(tab)) {
          return;
        }
        if (computingSubtree.has(tab)) {
          descendantCountByTab.set(tab, 0);
          soundByTab.set(tab, { hasSound: false, hasMuted: false });
          return;
        }
        computingSubtree.add(tab);
        const children = childrenByTab.get(tab) || service.getChildren(tab);
        let count = 0;
        let hasSound = false;
        let hasMuted = false;
        for (const child of children) {
          resolveSubtree(child);
          count += 1 + (descendantCountByTab.get(child) || 0);
          if (child.hasAttribute("muted")) {
            hasMuted = true;
          } else if (child.hasAttribute("soundplaying")) {
            hasSound = true;
          }
          const childSound = soundByTab.get(child);
          if (childSound?.hasMuted) {
            hasMuted = true;
          }
          if (childSound?.hasSound) {
            hasSound = true;
          }
        }
        computingSubtree.delete(tab);
        descendantCountByTab.set(tab, count);
        soundByTab.set(tab, { hasSound, hasMuted });
      };

      for (const tab of tabs) {
        resolveLevel(tab);
        resolveSubtree(tab);
      }

      const getDescendants = root => {
        const descendants = [];
        const stack = [...(childrenByTab.get(root) || [])].reverse();
        const visited = new Set([root]);
        while (stack.length) {
          const current = stack.pop();
          if (!current || visited.has(current)) {
            continue;
          }
          visited.add(current);
          descendants.push(current);
          const children =
            childrenByTab.get(current) || service.getChildren(current);
          for (let i = children.length - 1; i >= 0; i--) {
            stack.push(children[i]);
          }
        }
        return descendants;
      };

      const branchParityByTab = new Map();
      const subtreeEndSet = new Set();
      const rootsList = tabs.filter(
        tab => !tab.pinned && !parentByTab.get(tab)
      );
      const assignBranchMetadata = (siblings, inheritedParity = null) => {
        let branchCounter = 0;
        for (const sib of siblings) {
          const kids = childrenByTab.get(sib) || [];
          const lvl = levelByTab.get(sib) ?? 0;
          let parity = inheritedParity;
          if (lvl >= 1 && (kids.length > 0 || siblings.length > 1)) {
            if (kids.length > 0) {
              branchCounter += 1;
              parity = branchCounter % 2 === 0 ? "odd" : "even";
            }
          }
          if (parity === "odd") {
            branchParityByTab.set(sib, "odd");
          }
          if (kids.length > 0) {
            assignBranchMetadata(kids, parity);
            let tail = kids.at(-1);
            while (tail) {
              const tailKids = childrenByTab.get(tail) || [];
              if (!tailKids.length || collapsedByTab.get(tail)) {
                break;
              }
              tail = tailKids.at(-1);
            }
            if (tail) {
              subtreeEndSet.add(tail);
            }
          }
        }
      };
      assignBranchMetadata(rootsList, null);

      return {
        enabled: this._isEnabled(),
        verticalMode: Boolean(this._tabContainer?.verticalMode),
        parentByTab,
        childrenByTab,
        levelByTab,
        collapsedByTab,
        descendantCountByTab,
        soundByTab,
        branchParityByTab,
        subtreeEndSet,
        getDescendants,
      };
    },

    _getGutterRailsImage(clampedLevel, indentPx, activeCol = -1) {
      if (clampedLevel <= 0 || indentPx <= 0) {
        return null;
      }
      const key = `${indentPx}:${clampedLevel}:${activeCol}`;
      let cached = this._gutterRailsCache.get(key);
      if (cached !== undefined) {
        this._gutterRailsCache.delete(key);
        this._gutterRailsCache.set(key, cached);
        return cached;
      }
      const layers = [];
      for (let c = 0; c < clampedLevel; c++) {
        const x = c === 0 ? 4 : c * indentPx;
        const isActive = c === activeCol;
        const w = isActive ? 2 : 1;
        const colorVar =
          c === 0
            ? isActive
              ? "var(--tree-root-rail-active)"
              : "var(--tree-root-rail)"
            : isActive
              ? `var(--tree-phase-${(c - 1) % 4}-rail-active)`
              : `var(--tree-phase-${(c - 1) % 4}-rail)`;
        layers.push(
          `linear-gradient(${colorVar}, ${colorVar}) ${x}px 0 / ${w}px 100% no-repeat`
        );
      }
      cached = layers.join(", ");
      if (this._gutterRailsCache.size >= 1024) {
        this._gutterRailsCache.delete(
          this._gutterRailsCache.keys().next().value
        );
      }
      this._gutterRailsCache.set(key, cached);
      return cached;
    },

    _ensureParentWhisperPill() {
      if (this._parentWhisperEl?.isConnected) {
        return this._parentWhisperEl;
      }
      if (!this._verticalTabsBox) {
        return null;
      }
      const pill = document.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "button"
      );
      pill.id = "waterfox-tree-parent-whisper";
      pill.type = "button";
      pill.hidden = true;
      pill.setAttribute("tabindex", "-1");
      const dot = document.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "span"
      );
      dot.className = "waterfox-tree-parent-whisper-dot";
      const label = document.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "span"
      );
      label.className = "waterfox-tree-parent-whisper-text";
      pill.append(dot, label);
      pill.addEventListener("click", ev => {
        ev.preventDefault();
        ev.stopPropagation();
        const target = this._parentWhisperTarget;
        if (target?.isConnected && !target.closing) {
          this._jumpToAncestorTab(target, { select: ev.altKey || ev.shiftKey });
        }
      });
      this._verticalTabsBox.appendChild(pill);
      this._parentWhisperEl = pill;
      return pill;
    },

    _jumpToAncestorTab(ancestorTab, { select = false } = {}) {
      if (!ancestorTab?.isConnected || ancestorTab.closing) {
        return;
      }
      const service = lazy.TreeTabsService;
      for (const higher of service.getAncestors(ancestorTab).reverse()) {
        if (service.isCollapsed(higher)) {
          service.expandSubtree(higher);
        }
      }
      if (ancestorTab.group?.collapsed) {
        ancestorTab.group.collapsed = false;
      }
      const row = ancestorTab.splitview || ancestorTab;
      row.scrollIntoView({ behavior: "smooth", block: "center" });
      if (this._lineagePulseTimer) {
        window.clearTimeout(this._lineagePulseTimer);
        this._lineagePulseTimer = null;
      }
      if (this._lineagePulsedTab) {
        this._lineagePulsedTab.removeAttribute("data-tree-lineage-pulse");
      }
      this._lineagePulsedTab = ancestorTab;
      ancestorTab.setAttribute("data-tree-lineage-pulse", "true");
      this._lineagePulseTimer = window.setTimeout(() => {
        this._lineagePulseTimer = null;
        ancestorTab.removeAttribute("data-tree-lineage-pulse");
        if (this._lineagePulsedTab === ancestorTab) {
          this._lineagePulsedTab = null;
        }
      }, 900);
      if (select) {
        this._focusTab(ancestorTab);
      }
    },

    _handleGutterRailClick(event) {
      if (
        event.button !== 0 ||
        !this._isEnabled() ||
        !this._tabContainer?.verticalMode ||
        !this._tabContainer.hasAttribute("expanded")
      ) {
        return false;
      }
      if (this._getTabFromEvent(event)) {
        return false;
      }
      if (!this._tabContainer.arrowScrollbox?.contains(event.target)) {
        return false;
      }
      const indentPx = Math.max(1, Services.prefs.getIntPref(PREF_INDENT_PX, 16));
      let matchedTab = null;
      let matchedRowRect = null;
      for (const tab of window.gBrowser.tabs) {
        if (!tab.visible || tab.pinned || tab.closing) {
          continue;
        }
        const logical = this._getLogicalTreeTab(tab);
        if (logical !== tab) {
          continue;
        }
        const row = tab.splitview || tab;
        const rect =
          window.windowUtils?.getBoundsWithoutFlushing?.(row) ||
          row.getBoundingClientRect();
        if (
          rect.height > 0 &&
          event.clientY >= rect.top &&
          event.clientY <= rect.bottom
        ) {
          matchedTab = tab;
          matchedRowRect = rect;
          break;
        }
      }
      if (!matchedTab || !matchedRowRect) {
        return false;
      }
      const ancestors = lazy.TreeTabsService.getAncestors(matchedTab);
      if (!ancestors.length) {
        return false;
      }
      const baseLevel = this._getActiveViewportBaseLevel();
      const effectiveLevel = Math.min(
        Math.max(0, ancestors.length - baseLevel),
        this._lastMaxVisualLevel ?? ancestors.length
      );
      if (effectiveLevel <= 0) {
        return false;
      }
      const gutterWidth = effectiveLevel * indentPx;
      const isRTL =
        window.getComputedStyle(this._tabContainer).direction == "rtl";
      const offsetFromGutterOrigin = isRTL
        ? matchedRowRect.right + gutterWidth - event.clientX
        : event.clientX - (matchedRowRect.left - gutterWidth);
      if (offsetFromGutterOrigin < -2 || offsetFromGutterOrigin >= gutterWidth) {
        return false;
      }
      const visualCol = Math.max(
        0,
        Math.min(
          effectiveLevel - 1,
          Math.floor((offsetFromGutterOrigin + indentPx * 0.35) / indentPx)
        )
      );
      const col = Math.min(ancestors.length - 1, visualCol + baseLevel);
      const chainFromRoot = [...ancestors].reverse();
      const targetAncestor = chainFromRoot[col] || ancestors[0];
      if (!targetAncestor) {
        return false;
      }
      event.preventDefault();
      event.stopPropagation();
      this._jumpToAncestorTab(targetAncestor, {
        select: event.altKey || event.detail >= 2,
      });
      return true;
    },

    _clearLineageHighlight() {
      for (const node of this._lineageHighlightedTabs) {
        node.removeAttribute("data-tree-lineage");
        if (node._treeDefaultRails !== undefined) {
          setStylePropIfChanged(
            node,
            "--tree-rails-background",
            node._treeDefaultRails
          );
          if (node.splitview?.tabs?.[0] === node) {
            setStylePropIfChanged(
              node.splitview,
              "--tree-rails-background",
              node._treeDefaultRails
            );
          }
        }
      }
      this._lineageHighlightedTabs.clear();
      if (this._parentWhisperEl) {
        this._parentWhisperEl.hidden = true;
      }
      this._parentWhisperTarget = null;
    },

    _updateLineageHighlight() {
      if (
        !this._isEnabled() ||
        !this._tabContainer?.verticalMode ||
        this._deferringTreeRender ||
        this._isWindowRestoring
      ) {
        this._clearLineageHighlight();
        return;
      }
      for (const node of this._lineageHighlightedTabs) {
        node.removeAttribute("data-tree-lineage");
        if (node._treeDefaultRails !== undefined) {
          setStylePropIfChanged(
            node,
            "--tree-rails-background",
            node._treeDefaultRails
          );
          if (node.splitview?.tabs?.[0] === node) {
            setStylePropIfChanged(
              node.splitview,
              "--tree-rails-background",
              node._treeDefaultRails
            );
          }
        }
      }
      this._lineageHighlightedTabs.clear();

      const focusTab =
        (this._hoveredTreeTab?.isConnected &&
        !this._hoveredTreeTab.closing &&
        !this._hoveredTreeTab.pinned
          ? this._hoveredTreeTab
          : null) ||
        this._getLogicalTreeTab(window.gBrowser?.selectedTab);
      if (!focusTab || focusTab.pinned || focusTab.closing) {
        this._updateParentWhisperPill(null, []);
        return;
      }

      const ancestors = lazy.TreeTabsService.getAncestors(focusTab);
      if (!ancestors.length) {
        this._updateParentWhisperPill(focusTab, []);
        return;
      }

      const directParent = ancestors[0];
      setAttrIfChanged(directParent, "data-tree-lineage", "parent");
      this._lineageHighlightedTabs.add(directParent);
      for (let i = 1; i < ancestors.length; i++) {
        setAttrIfChanged(ancestors[i], "data-tree-lineage", "ancestor");
        this._lineageHighlightedTabs.add(ancestors[i]);
      }

      const indentPx = Services.prefs.getIntPref(PREF_INDENT_PX, 16);
      const maxVisual = this._lastMaxVisualLevel ?? 12;
      const parentLevel = Math.max(0, ancestors.length - 1);
      const activeCol = Math.min(parentLevel, Math.max(0, maxVisual - 1));
      const focusClamped = Math.min(ancestors.length, maxVisual);
      if (focusClamped > 0) {
        const activeRails = this._getGutterRailsImage(
          focusClamped,
          indentPx,
          activeCol
        );
        setStylePropIfChanged(focusTab, "--tree-rails-background", activeRails);
        if (focusTab.splitview?.tabs?.[0] === focusTab) {
          setStylePropIfChanged(
            focusTab.splitview,
            "--tree-rails-background",
            activeRails
          );
        }
        this._lineageHighlightedTabs.add(focusTab);
      }

      this._updateParentWhisperPill(focusTab, ancestors);
    },

    _updateParentWhisperPill(focusTab = undefined, ancestors = undefined) {
      if (
        !this._isEnabled() ||
        !this._tabContainer?.verticalMode ||
        !this._tabContainer.hasAttribute("expanded")
      ) {
        if (this._parentWhisperEl) {
          this._parentWhisperEl.hidden = true;
        }
        this._parentWhisperTarget = null;
        return;
      }
      if (focusTab === undefined) {
        focusTab =
          (this._hoveredTreeTab?.isConnected &&
          !this._hoveredTreeTab.closing &&
          !this._hoveredTreeTab.pinned
            ? this._hoveredTreeTab
            : null) ||
          this._getLogicalTreeTab(window.gBrowser?.selectedTab);
      }
      if (!focusTab || focusTab.pinned || focusTab.closing) {
        if (this._parentWhisperEl) {
          this._parentWhisperEl.hidden = true;
        }
        this._parentWhisperTarget = null;
        return;
      }
      ancestors ??= lazy.TreeTabsService.getAncestors(focusTab);
      const directParent = ancestors[0];
      if (!directParent || !directParent.isConnected || directParent.closing) {
        if (this._parentWhisperEl) {
          this._parentWhisperEl.hidden = true;
        }
        this._parentWhisperTarget = null;
        return;
      }

      const scrollbox = this._tabContainer.arrowScrollbox?.scrollbox;
      if (!scrollbox) {
        return;
      }
      const getRect = el =>
        window.windowUtils?.getBoundsWithoutFlushing?.(el) ||
        el.getBoundingClientRect();
      const viewport = getRect(scrollbox);
      const parentRow = directParent.splitview || directParent;
      const parentRect = getRect(parentRow);
      const topPad =
        parseFloat(scrollbox.style.getPropertyValue("scroll-padding-top")) || 0;
      const isOffscreen =
        !directParent.visible ||
        parentRect.height <= 0 ||
        parentRect.bottom <= viewport.top + topPad + 4 ||
        parentRect.top >= viewport.bottom - 4;

      if (!isOffscreen) {
        if (this._parentWhisperEl) {
          this._parentWhisperEl.hidden = true;
        }
        this._parentWhisperTarget = null;
        return;
      }

      const pill = this._ensureParentWhisperPill();
      if (!pill) {
        return;
      }
      const parentLevel = Math.max(0, ancestors.length - 1);
      const parentPhase =
        parentLevel >= 1 ? String((parentLevel - 1) % 4) : "root";
      setAttrIfChanged(pill, "data-tree-phase", parentPhase);
      const rootTab = ancestors.at(-1);
      const parentTitle = (directParent.label || "").trim() || "Parent";
      let crumbText;
      if (ancestors.length === 1) {
        crumbText = `\u2191 ${parentTitle}`;
      } else if (ancestors.length === 2) {
        const rootTitle = (rootTab?.label || "").trim() || "Root";
        crumbText = `\u2191 ${rootTitle} \u203a ${parentTitle}`;
      } else {
        const rootTitle = (rootTab?.label || "").trim() || "Root";
        crumbText = `\u2191 ${rootTitle} \u203a \u2026 \u203a ${parentTitle}`;
      }
      const textSpan = pill.querySelector(".waterfox-tree-parent-whisper-text");
      if (textSpan && textSpan.textContent !== crumbText) {
        textSpan.textContent = crumbText;
      }
      pill.title = ancestors
        .slice()
        .reverse()
        .map((anc, idx) => `${"  ".repeat(idx)}${anc.label || ""}`)
        .join("\n");
      this._parentWhisperTarget = directParent;
      pill.hidden = false;
    },

    _getVerticalTabsWidth() {
      const box = this._verticalTabsBox;
      if (!box) {
        return 250;
      }
      const cached = window.windowUtils?.getBoundsWithoutFlushing?.(box);
      return (
        cached?.width ||
        this._lastObservedBoxWidth ||
        box.getBoundingClientRect().width ||
        250
      );
    },

    _computeMaxVisualLevel(containerWidth, indentPx) {
      const minTabContentWidth = 120;
      const maxIndent = Math.max(0, containerWidth - minTabContentWidth);
      const widthVisualCap = Math.floor(maxIndent / Math.max(1, indentPx));
      const prefVisualCap = Services.prefs.getIntPref(
        PREF_MAX_VISUAL_INDENT_LEVEL,
        -1
      );
      return prefVisualCap >= 0
        ? Math.min(widthVisualCap, prefVisualCap)
        : widthVisualCap;
    },

    _clearVerticalRowHeightStyles() {
      this._lastAppliedRowHeightPx = 0;
      if (this._verticalTabsBox) {
        setStylePropIfChanged(this._verticalTabsBox, "--tab-min-height", null);
        setAttrIfChanged(this._verticalTabsBox, "data-custom-row-height", null);
      }
      if (this._tabContainer) {
        setStylePropIfChanged(this._tabContainer, "--tab-min-height", null);
        setAttrIfChanged(this._tabContainer, "data-custom-row-height", null);
      }
    },

    _applyVerticalRowHeightPref() {
      const raw = Services.prefs.getIntPref(PREF_VERTICAL_ROW_HEIGHT_PX, 0);
      const clamped =
        raw > 0 ? Math.min(48, Math.max(18, Math.trunc(Number(raw) || 0))) : 0;
      const vertical = Boolean(this._tabContainer?.verticalMode);
      const effective = vertical ? clamped : 0;
      const heightValue = effective > 0 ? `${effective}px` : null;
      const attrValue = effective > 0 ? String(effective) : null;

      if (this._verticalTabsBox) {
        setStylePropIfChanged(
          this._verticalTabsBox,
          "--tab-min-height",
          heightValue
        );
        setAttrIfChanged(
          this._verticalTabsBox,
          "data-custom-row-height",
          attrValue
        );
      }
      if (this._tabContainer) {
        setStylePropIfChanged(
          this._tabContainer,
          "--tab-min-height",
          heightValue
        );
        setAttrIfChanged(
          this._tabContainer,
          "data-custom-row-height",
          attrValue
        );
      }

      if (this._lastAppliedRowHeightPx !== effective) {
        this._lastAppliedRowHeightPx = effective;
        if (this._initialized && this._isEnabled() && vertical) {
          this._clearStickyTabs();
          this._scheduleStickyTabs();
          this._scheduleViewportOutdentUpdate();
        }
      }
      return effective;
    },

    _getActiveViewportBaseLevel() {
      return Number(this._viewportBaseLevel) || 0;
    },

    _isViewportOutdentFrozen() {
      if (this._outdentFrozenAfterClose) {
        return true;
      }
      if (
        TreeTabsDnD._dropPending ||
        TreeTabsDnD._currentDragData ||
        this._dropTargetTab ||
        this._dropSlotTab ||
        this._dropGroupTarget
      ) {
        return true;
      }
      return Boolean(
        this._tabContainer?.hasAttribute?.("movingtab") ||
          this._tabContainer?.hasAttribute?.("movingtab-group")
      );
    },

    _ensureOutdentPill() {
      if (this._outdentPillEl?.isConnected) {
        return this._outdentPillEl;
      }
      if (!this._verticalTabsBox) {
        return null;
      }
      const pill = document.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "button"
      );
      pill.id = "waterfox-tree-outdent-pill";
      pill.type = "button";
      pill.hidden = true;
      pill.setAttribute("tabindex", "-1");
      pill.addEventListener("click", ev => {
        ev.preventDefault();
        ev.stopPropagation();
        const target = this._outdentPillTarget;
        if (target?.isConnected && !target.closing) {
          this._jumpToAncestorTab(target, { select: ev.altKey || ev.shiftKey });
        }
      });
      this._verticalTabsBox.appendChild(pill);
      this._outdentPillEl = pill;
      return pill;
    },

    _resetViewportOutdent({ removeElement = false } = {}) {
      if (this._outdentScrollTimer) {
        window.clearTimeout(this._outdentScrollTimer);
        this._outdentScrollTimer = null;
      }
      if (this._outdentUpdateFrame !== null) {
        window.cancelAnimationFrame?.(this._outdentUpdateFrame);
        this._outdentUpdateFrame = null;
      }
      this._viewportBaseLevel = 0;
      this._outdentFrozenAfterClose = false;
      this._cachedOutdentRows = null;
      this._outdentPillTarget = null;
      if (this._verticalTabsBox) {
        setStylePropIfChanged(
          this._verticalTabsBox,
          "--tree-viewport-base-level",
          null
        );
        setAttrIfChanged(
          this._verticalTabsBox,
          "data-tree-viewport-outdented",
          null
        );
      }
      if (this._outdentPillEl) {
        if (removeElement) {
          this._outdentPillEl.remove();
          this._outdentPillEl = null;
        } else {
          this._outdentPillEl.hidden = true;
        }
      }
    },

    _getOutdentCandidateRows() {
      if (this._cachedOutdentRows) {
        return this._cachedOutdentRows;
      }
      const rows = [];
      const seen = new Set();
      for (const tab of window.gBrowser?.tabs || []) {
        if (
          !tab ||
          tab.pinned ||
          tab.closing ||
          tab.hidden ||
          !tab.visible ||
          tab.dataset?.treeHidden == "true" ||
          tab.hasAttribute?.("data-tree-focus-hidden") ||
          tab.hasAttribute?.("data-workspace-hidden") ||
          tab.group?.collapsed
        ) {
          continue;
        }
        const logical = this._getLogicalTreeTab(tab);
        if (!logical || logical !== tab) {
          continue;
        }
        const row = tab.splitview || tab;
        if (seen.has(row)) {
          continue;
        }
        seen.add(row);
        rows.push({ row, tab });
      }
      this._cachedOutdentRows = rows;
      return rows;
    },

    _measureVisibleViewportDepths() {
      const scrollbox = this._tabContainer?.arrowScrollbox?.scrollbox;
      if (!scrollbox) {
        return {
          minInnerDepth: 0,
          minOuterDepth: 0,
          topVisibleTab: null,
          inspectedRows: 0,
        };
      }
      const getRect = el => {
        const cached = window.windowUtils?.getBoundsWithoutFlushing?.(el);
        return cached && cached.height > 0
          ? cached
          : el.getBoundingClientRect?.() || { top: 0, bottom: 0, height: 0 };
      };
      const viewport = getRect(scrollbox);
      if (!(viewport.height > 0)) {
        return {
          minInnerDepth: 0,
          minOuterDepth: 0,
          topVisibleTab: null,
          inspectedRows: 0,
        };
      }
      const topPad =
        parseFloat(
          scrollbox.style?.getPropertyValue?.("scroll-padding-top") || "0"
        ) || 0;
      const bottomPad =
        parseFloat(
          scrollbox.style?.getPropertyValue?.("scroll-padding-bottom") || "0"
        ) || 0;
      const viewTop = viewport.top + topPad;
      const viewBottom = Math.max(viewTop + 1, viewport.bottom - bottomPad);
      const outerTop = viewTop - OUTDENT_OUTER_HYSTERESIS_PX;
      const outerBottom = viewBottom + OUTDENT_OUTER_HYSTERESIS_PX;
      const innerTop = Math.min(
        viewBottom,
        viewTop + OUTDENT_INNER_HYSTERESIS_PX
      );
      const innerBottom = Math.max(
        innerTop,
        viewBottom - OUTDENT_INNER_HYSTERESIS_PX
      );

      const candidates = this._getOutdentCandidateRows();
      if (!candidates.length) {
        return {
          minInnerDepth: 0,
          minOuterDepth: 0,
          topVisibleTab: null,
          inspectedRows: 0,
        };
      }

      let inspectedRows = 0;
      const readRect = item => {
        inspectedRows++;
        return getRect(item.row);
      };
      const isActivelyStuck = row => Boolean(row.hasAttribute?.("data-tree-stuck"));

      // Binary search for the first in-flow row whose bottom > outerTop in O(log N).
      let lo = 0;
      let hi = candidates.length - 1;
      let startIdx = candidates.length;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        let probeIdx = -1;
        let probeRect = null;
        for (let step = 0; mid - step >= lo || mid + step <= hi; step++) {
          for (const idx of step === 0 ? [mid] : [mid - step, mid + step]) {
            if (idx < lo || idx > hi) {
              continue;
            }
            if (isActivelyStuck(candidates[idx].row)) {
              continue;
            }
            const r = readRect(candidates[idx]);
            if (r.height > 0) {
              probeIdx = idx;
              probeRect = r;
              break;
            }
          }
          if (probeIdx >= 0) {
            break;
          }
        }
        if (probeIdx < 0 || !probeRect) {
          startIdx = lo;
          break;
        }
        if (probeRect.bottom > outerTop) {
          startIdx = Math.min(startIdx, probeIdx);
          hi = probeIdx - 1;
        } else {
          lo = probeIdx + 1;
        }
      }

      let minOuterDepth = Infinity;
      let minInnerDepth = Infinity;
      let topVisibleTab = null;

      for (let i = startIdx; i < candidates.length; i++) {
        const item = candidates[i];
        if (isActivelyStuck(item.row)) {
          continue;
        }
        const rect = readRect(item);
        if (!(rect.height > 0)) {
          continue;
        }
        if (rect.bottom <= outerTop) {
          continue;
        }
        if (rect.top >= outerBottom) {
          break;
        }
        const rawAttr = item.tab.getAttribute?.("data-tree-level");
        const depth =
          rawAttr != null && rawAttr !== ""
            ? Number(rawAttr) || 0
            : lazy.TreeTabsService.getLevel(item.tab);
        if (depth < minOuterDepth) {
          minOuterDepth = depth;
        }
        if (rect.bottom > innerTop && rect.top < innerBottom) {
          if (topVisibleTab === null) {
            topVisibleTab = item.tab;
          }
          if (depth < minInnerDepth) {
            minInnerDepth = depth;
          }
        }
      }

      if (!Number.isFinite(minInnerDepth)) {
        minInnerDepth = Number.isFinite(minOuterDepth) ? minOuterDepth : 0;
      }
      if (!Number.isFinite(minOuterDepth)) {
        minOuterDepth = minInnerDepth;
      }
      return {
        minInnerDepth,
        minOuterDepth,
        topVisibleTab,
        inspectedRows,
      };
    },

    _scheduleViewportOutdentFromScroll() {
      if (
        !this._initialized ||
        !this._isEnabled() ||
        !this._tabContainer?.verticalMode
      ) {
        return;
      }
      if (this._outdentScrollTimer) {
        window.clearTimeout(this._outdentScrollTimer);
      }
      this._outdentScrollTimer = window.setTimeout(() => {
        this._outdentScrollTimer = null;
        this.updateViewportOutdentNow();
      }, OUTDENT_SCROLL_DEBOUNCE_MS);
    },

    _scheduleViewportOutdentUpdate() {
      if (!this._initialized) {
        return;
      }
      if (typeof window.requestAnimationFrame !== "function") {
        this.updateViewportOutdentNow();
        return;
      }
      if (this._outdentUpdateFrame !== null) {
        return;
      }
      this._outdentUpdateFrame = window.requestAnimationFrame(() => {
        this._outdentUpdateFrame = null;
        this.updateViewportOutdentNow();
      });
    },

    updateViewportOutdentNow() {
      if (this._outdentScrollTimer) {
        window.clearTimeout(this._outdentScrollTimer);
        this._outdentScrollTimer = null;
      }
      if (this._outdentUpdateFrame !== null) {
        window.cancelAnimationFrame?.(this._outdentUpdateFrame);
        this._outdentUpdateFrame = null;
      }
      const prefEnabled = Services.prefs.getBoolPref(
        PREF_DYNAMIC_VIEWPORT_OUTDENT,
        true
      );
      if (
        !this._initialized ||
        !prefEnabled ||
        !this._isEnabled() ||
        !this._tabContainer?.verticalMode ||
        !this._tabContainer.hasAttribute("expanded")
      ) {
        this._resetViewportOutdent();
        return { baseLevel: 0, inspectedRows: 0, frozen: false };
      }

      if (this._isViewportOutdentFrozen()) {
        return {
          baseLevel: this._viewportBaseLevel,
          inspectedRows: 0,
          frozen: true,
        };
      }

      const { minInnerDepth, minOuterDepth, topVisibleTab, inspectedRows } =
        this._measureVisibleViewportDepths();
      const rawOuterBase = minOuterDepth >= 2 ? minOuterDepth - 1 : 0;
      const rawInnerBase = minInnerDepth >= 2 ? minInnerDepth - 1 : 0;
      const prev = this._viewportBaseLevel || 0;
      let nextBase = prev;
      if (prev > rawInnerBase) {
        nextBase = rawInnerBase;
      } else if (prev < rawOuterBase) {
        nextBase = rawOuterBase;
      }

      this._viewportBaseLevel = nextBase;
      if (this._verticalTabsBox) {
        setStylePropIfChanged(
          this._verticalTabsBox,
          "--tree-viewport-base-level",
          nextBase > 0 ? String(nextBase) : null
        );
        setAttrIfChanged(
          this._verticalTabsBox,
          "data-tree-viewport-outdented",
          nextBase > 0 ? String(nextBase) : null
        );
      }

      if (nextBase > 0) {
        const refTab =
          topVisibleTab ||
          this._getLogicalTreeTab(window.gBrowser?.selectedTab);
        const ancestors = refTab
          ? lazy.TreeTabsService.getAncestors(refTab)
          : [];
        const chainFromRoot = [...ancestors].reverse();
        const targetAncestor =
          chainFromRoot[Math.max(0, nextBase - 1)] || chainFromRoot[0] || null;
        if (targetAncestor?.isConnected && !targetAncestor.closing) {
          const pill = this._ensureOutdentPill();
          if (pill) {
            const label = `\u00ab L${nextBase}`;
            if (pill.textContent !== label) {
              pill.textContent = label;
            }
            setAttrIfChanged(pill, "data-base-level", String(nextBase));
            const targetTitle =
              (targetAncestor.label || "").trim() || "Ancestor";
            pill.title = `Jump to off-screen ancestor: ${targetTitle}`;
            this._outdentPillTarget = targetAncestor;
            pill.hidden = false;
          }
        } else if (this._outdentPillEl) {
          this._outdentPillEl.hidden = true;
          this._outdentPillTarget = null;
        }
      } else if (this._outdentPillEl) {
        this._outdentPillEl.hidden = true;
        this._outdentPillTarget = null;
      }

      return { baseLevel: nextBase, inspectedRows, frozen: false };
    },

    _updateAllTabs() {
      if (this._deferTreeRender()) {
        return;
      }
      this._treeRenderPending = false;
      this._stickyRenderPending = false;
      this._pendingBranchMetadata.clear();
      this._cachedOutdentRows = null;
      this._applyVerticalRowHeightPref?.();
      const indentPx = Services.prefs.getIntPref(PREF_INDENT_PX, 16);
      // Feed the per level indent into the stylesheet variable so the pref
      // drives the visual step, not just the depth clamp below.
      setStylePropIfChanged(
        this._verticalTabsBox,
        "--tree-indent-unit",
        `${indentPx}px`
      );
      const containerWidth = this._getVerticalTabsWidth();
      this._lastObservedBoxWidth = Math.round(containerWidth);
      const maxVisualLevel = this._computeMaxVisualLevel(
        containerWidth,
        indentPx
      );
      this._lastMaxVisualLevel = maxVisualLevel;
      setStylePropIfChanged(
        this._verticalTabsBox,
        "--tree-max-visual-level",
        String(maxVisualLevel)
      );
      const tabs = window.gBrowser.tabs;
      const snapshot = this._buildTreeRenderSnapshot(tabs);
      for (const tab of tabs) {
        this._updateTab(tab, indentPx, maxVisualLevel, snapshot);
      }
      for (const group of window.gBrowser.tabGroups || []) {
        const pTab = group.parentTab;
        if (pTab && pTab.isConnected && !pTab.closing) {
          const pLevel =
            snapshot.levelByTab.get(pTab) ?? lazy.TreeTabsService.getLevel(pTab);
          const rawGroupIndentLevel = Math.max(
            1,
            pLevel + 1 + (group.groupDepth || 0)
          );
          setStylePropIfChanged(
            group,
            "--group-effective-indent",
            `calc(min(${maxVisualLevel}, max(0, ${rawGroupIndentLevel} - var(--tree-viewport-base-level, 0))) * var(--tree-indent-unit, 16px))`
          );
          setAttrIfChanged(group, "data-group-tree-phase", String(pLevel % 4));
        } else {
          setStylePropIfChanged(group, "--group-effective-indent", null);
          setAttrIfChanged(group, "data-group-tree-phase", null);
        }
      }
      this._updateHiddenTabs();
      this._updateLineageHighlight();
      this._scheduleViewportOutdentUpdate?.();
    },

    _updateBranchMetadata(tabs) {
      const parents = new Set();
      for (const tab of tabs) {
        if (!this._ownsTab(tab) || tab.closing) {
          continue;
        }
        parents.add(tab);
        const parent = lazy.TreeTabsService.getParent(tab);
        if (parent) {
          parents.add(parent);
        }
      }
      if (this._deferringTreeRender || this._isWindowRestoring) {
        for (const parent of parents) {
          this._pendingBranchMetadata.add(parent);
        }
        return;
      }
      this._refreshBranchMetadata(parents);
    },

    _refreshBranchMetadata(parents) {
      if (!this._isEnabled()) {
        return;
      }
      const service = lazy.TreeTabsService;
      const childLists = new Map();
      const childrenOf = tab => {
        if (!childLists.has(tab)) {
          childLists.set(tab, service.getChildren(tab));
        }
        return childLists.get(tab);
      };
      const rankedParents = new Set();
      const branchParities = new Map();
      const parityOf = branch => {
        const parent = service.getParent(branch);
        if (!parent) {
          return null;
        }
        if (!rankedParents.has(parent)) {
          let ordinal = 0;
          for (const sibling of childrenOf(parent)) {
            if (childrenOf(sibling).length) {
              branchParities.set(sibling, ++ordinal % 2 === 0 ? "odd" : null);
            }
          }
          rankedParents.add(parent);
        }
        return branchParities.get(branch) ?? null;
      };
      const update = (tab, parity, end) => {
        if (!this._ownsTab(tab) || tab.closing) {
          return;
        }
        if (tab.pinned || !service.getParent(tab)) {
          parity = null;
          end = false;
        }
        const targets = [tab];
        if (tab.splitview?.tabs?.[0] == tab) {
          targets.push(tab.splitview);
        }
        for (const target of targets) {
          setAttrIfChanged(target, "data-tree-branch-parity", parity);
          setAttrIfChanged(target, "data-tree-subtree-end", end ? "true" : null);
        }
      };
      for (const parent of parents) {
        if (!this._ownsTab(parent) || parent.closing) {
          continue;
        }
        if (!service.getParent(parent)) {
          update(parent, null, false);
        }
        const children = childrenOf(parent);
        const inheritedParity = children.length ? parityOf(parent) : null;
        let ordinal = 0;
        for (const child of children) {
          const grandchildren = childrenOf(child);
          const parity = grandchildren.length
            ? ++ordinal % 2 === 0
              ? "odd"
              : null
            : inheritedParity;
          update(
            child,
            parity,
            child == children.at(-1) &&
              (!grandchildren.length || service.isCollapsed(child))
          );
          for (const grandchild of grandchildren) {
            if (!childrenOf(grandchild).length) {
              update(grandchild, parity, grandchild == grandchildren.at(-1));
            }
          }
        }
      }
    },

    _clearAllTabs() {
      this._clearStickyTabs();
      this._clearLineageHighlight();
      this._resetViewportOutdent?.();
      if (this._focusBannerEl) {
        this._focusBannerEl.hidden = true;
      }
      if (this._verticalTabsBox) {
        setStylePropIfChanged(
          this._verticalTabsBox,
          "--tree-max-visual-level",
          null
        );
      }
      for (const tab of window.gBrowser.tabs) {
        this._clearTab(tab);
      }
      for (const group of window.gBrowser.tabGroups || []) {
        setStylePropIfChanged(group, "--group-effective-indent", null);
        setAttrIfChanged(group, "data-group-tree-phase", null);
        group.removeAttribute("data-tree-hidden");
        group.removeAttribute("data-tree-focus-hidden");
      }
      this._tabContainer?._invalidateCachedVisibleTabs?.();
    },

    _updateTab(tab, indentPx, maxVisualLevel, snapshot = null) {
      if (!tab) {
        return;
      }
      if (this._deferringTreeRender || this._isWindowRestoring) {
        this._pendingTabUpdates.add(tab);
        this._stickyRenderPending = true;
        return;
      }

      const level = snapshot
        ? (snapshot.levelByTab.get(tab) ?? 0)
        : lazy.TreeTabsService.getLevel(tab);
      let maxLevel = maxVisualLevel;
      if (maxLevel == null) {
        const widthCap = Math.floor(
          Math.max(0, this._getVerticalTabsWidth() - 120) /
            (indentPx ?? Services.prefs.getIntPref(PREF_INDENT_PX, 16))
        );
        const prefCap = Services.prefs.getIntPref(
          PREF_MAX_VISUAL_INDENT_LEVEL,
          -1
        );
        maxLevel = prefCap >= 0 ? Math.min(widthCap, prefCap) : widthCap;
      }
      const clampedLevel = Math.min(level, maxLevel);
      const effectiveIndentPx =
        indentPx ?? Services.prefs.getIntPref(PREF_INDENT_PX, 16);
      const phase = !tab.pinned && level >= 1 ? String((level - 1) % 4) : null;
      const branchParity =
        phase !== null ? (snapshot?.branchParityByTab?.get(tab) ?? null) : null;
      const isSubtreeEnd =
        phase !== null && snapshot?.subtreeEndSet?.has(tab) ? "true" : null;
      const clampedDepth =
        phase !== null && level > clampedLevel ? String(level) : null;
      const defaultRails = this._getGutterRailsImage(
        !tab.pinned ? clampedLevel : 0,
        effectiveIndentPx,
        -1
      );
      tab._treeDefaultRails = defaultRails;

      setAttrIfChanged(tab, "data-tree-level", level);
      setAttrIfChanged(tab, "data-tree-phase", phase);
      if (snapshot || phase === null) {
        setAttrIfChanged(tab, "data-tree-branch-parity", branchParity);
        setAttrIfChanged(tab, "data-tree-subtree-end", isSubtreeEnd);
      }
      setAttrIfChanged(tab, "data-tree-clamped-depth", clampedDepth);
      const inheritedGroup =
        tab.group &&
        lazy.SessionStore.getCustomTabValue(tab, "waterfox-group-inherited");
      setAttrIfChanged(
        tab,
        "data-group-inherited",
        inheritedGroup && inheritedGroup === tab.group.id ? "true" : null
      );
      setStylePropIfChanged(tab, "--tree-level", clampedLevel);
      setStylePropIfChanged(tab, "--tree-raw-level", level);
      setStylePropIfChanged(tab, "--tree-rails-background", defaultRails);

      // The pair's wrapper takes the indent of its tree-bearing first pane;
      // the panes themselves stay flush inside it.
      const wrapper = tab.splitview;
      if (wrapper && wrapper.tabs?.[0] == tab) {
        setAttrIfChanged(wrapper, "data-tree-level", level);
        setAttrIfChanged(wrapper, "data-tree-phase", phase);
        if (snapshot || phase === null) {
          setAttrIfChanged(wrapper, "data-tree-branch-parity", branchParity);
          setAttrIfChanged(wrapper, "data-tree-subtree-end", isSubtreeEnd);
        }
        setStylePropIfChanged(wrapper, "--tree-level", clampedLevel);
        setStylePropIfChanged(wrapper, "--tree-raw-level", level);
        setStylePropIfChanged(wrapper, "--tree-rails-background", defaultRails);
      }

      const parent = snapshot
        ? snapshot.parentByTab.get(tab)
        : lazy.TreeTabsService.getParent(tab);
      setAttrIfChanged(tab, "data-tree-parent", parent?.linkedPanel || null);

      const children = snapshot
        ? snapshot.childrenByTab.get(tab) || []
        : lazy.TreeTabsService.getChildren(tab);
      setAttrIfChanged(
        tab,
        "data-tree-has-children",
        children.length ? "true" : null
      );

      const collapsed = snapshot
        ? Boolean(snapshot.collapsedByTab.get(tab))
        : lazy.TreeTabsService.isCollapsed(tab);
      let descendants = null;
      if (snapshot) {
        this._updateTabSoundIndicator(tab, null, snapshot.soundByTab.get(tab));
      } else {
        descendants = lazy.TreeTabsService.getDescendants(tab);
        this._updateTabSoundIndicator(tab, descendants);
      }
      this._updateTabDisclosure(tab, !!children.length, collapsed, snapshot);

      const tabContent = this._getTabContent(tab);
      if (collapsed) {
        const descendantCount = snapshot
          ? snapshot.descendantCountByTab.get(tab) ?? 0
          : descendants.length;
        setAttrIfChanged(tab, "data-tree-collapsed", "true");
        setAttrIfChanged(tabContent, "data-tree-counter", descendantCount);
      } else {
        setAttrIfChanged(tab, "data-tree-collapsed", null);
        setAttrIfChanged(tabContent, "data-tree-counter", null);
      }
      this._updateUserStickyTab(tab, snapshot);
      this._updateTabColor(tab, snapshot);
      if (collapsed && !descendants && snapshot) {
        descendants = snapshot.getDescendants(tab);
      }
      this._updateTabTooltip(tab, descendants, level, collapsed, snapshot);
    },

    _updateUserStickyTab(tab, snapshot = null) {
      if (!tab) {
        return;
      }
      const enabled = !!(
        (snapshot ? snapshot.enabled : this._isEnabled()) &&
        (snapshot ? snapshot.verticalMode : this._tabContainer?.verticalMode) &&
        !tab.pinned &&
        !tab.closing
      );
      toggleAttrIfChanged(
        tab,
        "data-tree-user-sticky",
        enabled && lazy.TreeTabsService.isSticky(tab)
      );
      if (tab.splitview) {
        const wrapperSticky =
          enabled &&
          tab.splitview.tabs.some(pane => lazy.TreeTabsService.isSticky(pane));
        toggleAttrIfChanged(tab.splitview, "data-tree-user-sticky", wrapperSticky);
      }
    },

    _updateTabColor(tab, snapshot = null) {
      if (!tab) {
        return;
      }
      const enabled = !!(
        (snapshot ? snapshot.enabled : this._isEnabled()) &&
        !tab.closing
      );
      const color = enabled
        ? (lazy.TreeTabsService.getTabColor?.(tab) ?? null)
        : null;
      setAttrIfChanged(tab, "data-tree-tab-color", color);
      if (tab.splitview) {
        const wrapperColor = enabled
          ? tab.splitview.tabs
              .map(pane => lazy.TreeTabsService.getTabColor?.(pane) ?? null)
              .find(Boolean) || null
          : null;
        setAttrIfChanged(tab.splitview, "data-tree-tab-color", wrapperColor);
      }
    },

    _ensureFocusBanner() {
      if (this._focusBannerEl?.isConnected) {
        return this._focusBannerEl;
      }
      if (!this._verticalTabsBox) {
        return null;
      }
      const banner = document.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "div"
      );
      banner.id = "waterfox-tree-focus-banner";
      banner.hidden = true;
      banner.setAttribute("role", "status");
      const label = document.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "span"
      );
      label.className = "waterfox-tree-focus-banner-label";
      const exitBtn = document.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "button"
      );
      exitBtn.type = "button";
      exitBtn.className = "waterfox-tree-focus-banner-exit";
      let exitText = "Exit Focus";
      try {
        exitText =
          lazy.tabControlsL10n.formatValueSync("waterfox-tree-focus-banner-exit") ||
          exitText;
      } catch {}
      exitBtn.textContent = exitText;
      exitBtn.addEventListener("click", ev => {
        ev.preventDefault();
        ev.stopPropagation();
        lazy.TreeTabsService.exitBranchFocus(window);
      });
      banner.append(label, exitBtn);
      if (
        this._tabContainer &&
        this._tabContainer.parentNode === this._verticalTabsBox
      ) {
        this._verticalTabsBox.insertBefore(banner, this._tabContainer);
      } else {
        this._verticalTabsBox.prepend(banner);
      }
      this._focusBannerEl = banner;
      return banner;
    },

    _updateFocusBanner(focusRoot) {
      if (
        !focusRoot ||
        !this._isEnabled() ||
        !this._tabContainer?.verticalMode
      ) {
        if (this._focusBannerEl) {
          this._focusBannerEl.hidden = true;
        }
        return;
      }
      const banner = this._ensureFocusBanner();
      if (!banner) {
        return;
      }
      const count = 1 + lazy.TreeTabsService.getDescendants(focusRoot).length;
      let hiddenOutOfBranchCount = 0;
      for (const candidate of window.gBrowser?.tabs || []) {
        if (
          !candidate ||
          candidate.pinned ||
          candidate.closing ||
          candidate.hidden ||
          candidate.hasAttribute?.("data-workspace-hidden") ||
          candidate.hasAttribute?.("data-tab-separator")
        ) {
          continue;
        }
        const logicalCandidate = this._getLogicalTreeTab(candidate);
        if (logicalCandidate !== candidate) {
          continue;
        }
        if (!lazy.TreeTabsService.isTabInFocusedBranch(logicalCandidate)) {
          hiddenOutOfBranchCount += 1;
        }
      }
      const title = (focusRoot.label || "").trim() || "Branch";
      const label = banner.querySelector(".waterfox-tree-focus-banner-label");
      const text = `${title} (${count}) · ${hiddenOutOfBranchCount} hidden`;
      if (label && label.textContent !== text) {
        label.textContent = text;
      }
      banner.dataset.hiddenTabCount = String(hiddenOutOfBranchCount);
      banner.title = `Focused branch: ${title} (${count} ${count === 1 ? "tab" : "tabs"}, ${hiddenOutOfBranchCount} hidden in workspace)`;
      banner.hidden = false;
    },

    _updateTabDisclosure(tab, hasChildren, collapsed, snapshot = null) {
      const verticalMode = snapshot
        ? snapshot.verticalMode
        : this._tabContainer?.verticalMode;
      const available = hasChildren && !tab.pinned && verticalMode;
      setAttrIfChanged(tab, "aria-expanded", available ? !collapsed : null);
      const disclosure = this._getTabDisclosure(tab);
      if (!disclosure) {
        return;
      }
      const wantHidden = !available;
      if (disclosure.hidden !== wantHidden) {
        disclosure.hidden = wantHidden;
      }
      if (!available) {
        setAttrIfChanged(disclosure, "aria-expanded", null);
        setAttrIfChanged(disclosure, "aria-label", null);
      } else if (
        disclosure.getAttribute("aria-expanded") != String(!collapsed)
      ) {
        disclosure.setAttribute("aria-expanded", String(!collapsed));
        this._updateTabDisclosureLabel(tab, disclosure);
      }
    },

    _updateTabDisclosureLabel(
      tab,
      disclosure = this._getTabDisclosure(tab)
    ) {
      if (!disclosure || disclosure.hidden) {
        return;
      }
      setAttrIfChanged(
        disclosure,
        "aria-label",
        lazy.l10n.formatValueSync(
          disclosure.getAttribute("aria-expanded") == "false"
            ? "waterfox-tree-disclosure-expand"
            : "waterfox-tree-disclosure-collapse",
          { tabTitle: tab.label }
        )
      );
    },

    _updateTabTooltip(
      tab,
      descendants = null,
      level = undefined,
      collapsed = undefined,
      snapshot = null
    ) {
      if (this._deferTreeRender()) {
        return;
      }
      const logicalTab = this._getLogicalTreeTab(tab);
      let tooltip;
      if (logicalTab != tab) {
        tooltip = logicalTab?._treeDescendantsTooltip;
      } else {
        const isCollapsed =
          collapsed !== undefined
            ? collapsed
            : lazy.TreeTabsService.isCollapsed(tab);
        if (isCollapsed) {
          descendants ??= snapshot
            ? snapshot.getDescendants(tab)
            : lazy.TreeTabsService.getDescendants(tab);
          level ??= snapshot
            ? (snapshot.levelByTab.get(tab) ?? 0)
            : lazy.TreeTabsService.getLevel(tab);
          tooltip = descendants
            .map(descendant => {
              const descendantLevel = snapshot
                ? (snapshot.levelByTab.get(descendant) ??
                  lazy.TreeTabsService.getLevel(descendant))
                : lazy.TreeTabsService.getLevel(descendant);
              const relativeLevel = descendantLevel - level;
              return `${"  ".repeat(relativeLevel)}${descendant.label}`;
            })
            .join("\n");
        }
      }
      for (const pane of logicalTab == tab
        ? this._getTreeNodeTabs(tab)
        : [tab]) {
        if (tooltip !== undefined) {
          if (pane._treeDescendantsTooltip !== tooltip) {
            pane._treeDescendantsTooltip = tooltip;
          }
          setAttrIfChanged(pane, "data-tree-descendants-tooltip", "true");
        } else {
          if ("_treeDescendantsTooltip" in pane) {
            delete pane._treeDescendantsTooltip;
          }
          setAttrIfChanged(pane, "data-tree-descendants-tooltip", null);
        }
      }
    },

    _updateHiddenTabs() {
      if (this._deferTreeRender()) {
        return;
      }
      const visible = new Set(lazy.TreeTabsService.getVisibleTabs(window));
      const stickyActiveTabEnabled = this._isStickyActiveTabEnabled();
      const selectedTab = stickyActiveTabEnabled
        ? window.gBrowser?.selectedTab
        : null;
      const selectedLogicalTab = this._getLogicalTreeTab(selectedTab);
      let changed = false;
      const setHidden = (tab, hidden) => {
        if ((tab.dataset.treeHidden == "true") == hidden) {
          return;
        }
        if (hidden) {
          tab.dataset.treeHidden = "true";
        } else {
          tab.removeAttribute("data-tree-hidden");
        }
        changed = true;
      };

      let focusRoot = lazy.TreeTabsService.getFocusedBranchRoot(window);
      if (
        focusRoot &&
        (focusRoot.hidden || focusRoot.hasAttribute("data-workspace-hidden"))
      ) {
        lazy.TreeTabsService.exitBranchFocus(window);
        focusRoot = null;
      }
      const setFocusHidden = (el, hidden) => {
        if (!el || typeof el.hasAttribute != "function") {
          return;
        }
        if (el.hasAttribute("data-tree-focus-hidden") == hidden) {
          return;
        }
        if (typeof el.toggleAttribute == "function") {
          el.toggleAttribute("data-tree-focus-hidden", hidden);
        } else if (hidden) {
          el.setAttribute("data-tree-focus-hidden", "");
        } else {
          el.removeAttribute("data-tree-focus-hidden");
        }
        changed = true;
      };

      for (const tab of window.gBrowser.tabs) {
        // A split pane row follows the visibility of its tree-bearing pane.
        const mainPane = tab.splitview?.tabs?.[0];
        const anchor = mainPane && mainPane != tab ? mainPane : tab;
        // TabOpen can precede model registration. A tab without a tree parent
        // cannot be hidden by a collapsed ancestor.
        const shouldShow =
          visible.size === 0 ||
          visible.has(anchor) ||
          !lazy.TreeTabsService.getParent(anchor) ||
          (stickyActiveTabEnabled && anchor == selectedLogicalTab);
        setHidden(tab, !shouldShow);
        const focusHidden = Boolean(
          focusRoot &&
            !anchor.pinned &&
            !lazy.TreeTabsService.isTabInFocusedBranch(anchor)
        );
        setFocusHidden(tab, focusHidden);
      }
      for (const wrapper of this._tabContainer?.allSplitViews || []) {
        const hidden = wrapper.tabs?.[0]?.dataset.treeHidden == "true";
        if (wrapper.hasAttribute("data-tree-hidden") != hidden) {
          wrapper.toggleAttribute("data-tree-hidden", hidden);
          changed = true;
        }
        const focusHidden = Boolean(
          wrapper.tabs?.[0]?.hasAttribute("data-tree-focus-hidden")
        );
        setFocusHidden(wrapper, focusHidden);
      }
      for (const group of window.gBrowser.tabGroups || []) {
        const pTab = group.parentTab;
        const hidden = Boolean(
          pTab &&
            pTab.isConnected &&
            !pTab.closing &&
            (pTab.dataset.treeHidden == "true" ||
              lazy.TreeTabsService.isCollapsed(pTab))
        );
        if (group.hasAttribute("data-tree-hidden") != hidden) {
          group.toggleAttribute("data-tree-hidden", hidden);
          changed = true;
        }
        const focusHidden = Boolean(
          focusRoot &&
            !(group.tabs || []).some(
              t =>
                !t.closing &&
                lazy.TreeTabsService.isTabInFocusedBranch(
                  this._getLogicalTreeTab(t)
                )
            )
        );
        setFocusHidden(group, focusHidden);
      }
      this._updateFocusBanner?.(focusRoot);

      // data-tree-hidden affects tab.visible, so invalidate its dependent
      // caches.
      if (changed) {
        this._cachedOutdentRows = null;
        this._tabContainer?._invalidateCachedVisibleTabs?.();
      }
      this._scheduleStickyTabs();
      this._scheduleViewportOutdentUpdate?.();
    },

    _clearRowStickyState(row) {
      setAttrIfChanged(row, "data-tree-sticky", null);
      setAttrIfChanged(row, "data-tree-stuck", null);
      setAttrIfChanged(row, "data-tree-stuck-edge", null);
      setStylePropIfChanged(row, "--tree-sticky-top", null);
      setStylePropIfChanged(row, "--tree-sticky-bottom", null);
    },

    _clearStickyTabs() {
      if (this._stickyFrame !== null) {
        window.cancelAnimationFrame(this._stickyFrame);
        this._stickyFrame = null;
      }
      if (this._stickyEdgeFrame !== null) {
        window.cancelAnimationFrame(this._stickyEdgeFrame);
        this._stickyEdgeFrame = null;
      }
      for (const row of this._stickyRows) {
        this._clearRowStickyState(row);
      }
      this._stickyRows.clear();
      this._stickyEntries = [];
      this._stickyOverflow = false;
      const scrollbox = this._tabContainer?.arrowScrollbox?.scrollbox;
      if (scrollbox) {
        setStylePropIfChanged(scrollbox, "scroll-padding-top", null);
        setStylePropIfChanged(scrollbox, "scroll-padding-bottom", null);
      }
    },

    _scheduleStickyTabs() {
      if (this._stickyFrame !== null || !this._initialized) {
        return;
      }
      if (this._stickyEdgeFrame !== null) {
        window.cancelAnimationFrame(this._stickyEdgeFrame);
        this._stickyEdgeFrame = null;
      }
      this._stickyFrame = window.requestAnimationFrame(() => {
        this._stickyFrame = null;
        this._updateStickyTabs();
      });
    },

    _scheduleStickyEdgeState() {
      if (
        this._stickyEdgeFrame !== null ||
        this._stickyFrame !== null ||
        !this._initialized
      ) {
        return;
      }
      this._stickyEdgeFrame = window.requestAnimationFrame(() => {
        this._stickyEdgeFrame = null;
        this._updateStickyEdgeState();
      });
    },

    _updateStickyEdgeState() {
      const scrollbox = this._tabContainer?.arrowScrollbox?.scrollbox;
      if (!scrollbox || !this._stickyEntries.length) {
        return;
      }
      const getRect = el =>
        window.windowUtils?.getBoundsWithoutFlushing?.(el) ||
        el.getBoundingClientRect();
      const viewport = getRect(scrollbox);
      if (!viewport.height) {
        return;
      }
      const canScrollUp = scrollbox.scrollTop > 0.5;
      const canScrollDown =
        scrollbox.scrollTop < scrollbox.scrollTopMax - 0.5;
      let topPad = 0;
      let bottomPad = 0;
      let lastTopStuckRow = null;
      let firstBottomStuckRow = null;
      const states = this._stickyEntries.map(entry => {
        const liveRect = getRect(entry.row);
        if (!liveRect.height) {
          return { row: entry.row, side: null };
        }
        const atTop = liveRect.top <= viewport.top + entry.top + 1;
        const atBottom = liveRect.bottom >= viewport.bottom - entry.bottom - 1;
        if (atTop) {
          topPad += entry.height;
          if (canScrollUp) {
            lastTopStuckRow = entry.row;
            return { row: entry.row, side: "top" };
          }
        } else if (atBottom) {
          bottomPad += entry.height;
          if (canScrollDown) {
            firstBottomStuckRow ??= entry.row;
            return { row: entry.row, side: "bottom" };
          }
        }
        return { row: entry.row, side: null };
      });
      for (const { row, side } of states) {
        setAttrIfChanged(row, "data-tree-stuck", side);
        const edge =
          row === lastTopStuckRow
            ? "top"
            : row === firstBottomStuckRow
              ? "bottom"
              : null;
        setAttrIfChanged(row, "data-tree-stuck-edge", edge);
      }
      setStylePropIfChanged(
        scrollbox,
        "scroll-padding-top",
        topPad > 0 ? `${topPad}px` : null
      );
      setStylePropIfChanged(
        scrollbox,
        "scroll-padding-bottom",
        bottomPad > 0 ? `${bottomPad}px` : null
      );
    },

    _updateStickyTabs() {
      if (this._stickyFrame !== null) {
        window.cancelAnimationFrame(this._stickyFrame);
        this._stickyFrame = null;
      }
      if (this._stickyEdgeFrame !== null) {
        window.cancelAnimationFrame(this._stickyEdgeFrame);
        this._stickyEdgeFrame = null;
      }
      const enabledVertical = !!(
        this._isEnabled() && this._tabContainer?.verticalMode
      );
      if (!enabledVertical) {
        for (const tab of lazy.TreeTabsService.getStickyTabs(window)) {
          this._updateUserStickyTab(tab);
        }
        this._clearStickyTabs();
        return;
      }
      const selected = this._isStickyActiveTabEnabled()
        ? this._getLogicalTreeTab(window.gBrowser.selectedTab)
        : null;
      const stickyTabs = lazy.TreeTabsService.getStickyTabs(window);
      if (!stickyTabs.length && !selected) {
        if (this._stickyRows.size || this._stickyEntries.length) {
          this._clearStickyTabs();
        }
        return;
      }
      const stickySet = new Set(stickyTabs);
      if (selected) {
        stickySet.add(selected);
      }
      const getRect = el => {
        const cached = window.windowUtils?.getBoundsWithoutFlushing?.(el);
        return cached?.height ? cached : el.getBoundingClientRect();
      };
      const sortedSticky = [...stickySet].sort(
        (a, b) => (a._tPos ?? 0) - (b._tPos ?? 0)
      );
      const rows = [];
      const seenRows = new Set();
      for (const tab of sortedSticky) {
        if (!tab || !this._ownsTab(tab) || !tab.isConnected) {
          continue;
        }
        const mainPane = tab.splitview?.tabs?.[0] || tab;
        if (
          mainPane.pinned ||
          mainPane.closing ||
          mainPane.hidden ||
          mainPane.dataset.treeHidden == "true" ||
          mainPane.hasAttribute("data-tree-focus-hidden")
        ) {
          continue;
        }
        const row = mainPane.splitview || mainPane;
        if (seenRows.has(row)) {
          continue;
        }
        seenRows.add(row);
        const rect = getRect(row);
        if (rect.height) {
          rows.push({ row, tab: mainPane, rect });
        }
      }
      if (!rows.length) {
        this._clearStickyTabs();
        return;
      }
      const viewport = getRect(this._tabContainer.arrowScrollbox.scrollbox);
      const reserve = Math.max(...rows.map(({ rect }) => rect.height));
      let height = rows.reduce((sum, { rect }) => sum + rect.height, 0);
      let eligible = rows;
      this._stickyOverflow = height > viewport.height - reserve;
      if (this._stickyOverflow) {
        if (this._stickyRows.size) {
          for (const row of this._stickyRows) {
            row.removeAttribute("data-tree-sticky");
          }
          for (const item of rows) {
            item.rect = item.row.getBoundingClientRect();
          }
        }
        // Leave one ordinary row scrollable when the anchors cannot all fit.
        const middle = (viewport.top + viewport.bottom) / 2;
        const nearest = [...rows].sort(
          (a, b) =>
            (a.tab == selected ? -Infinity : Math.abs(a.rect.top - middle)) -
            (b.tab == selected ? -Infinity : Math.abs(b.rect.top - middle))
        );
        const accepted = new Set();
        height = 0;
        for (const item of nearest) {
          if (height + item.rect.height <= viewport.height - reserve) {
            accepted.add(item);
            height += item.rect.height;
          }
        }
        eligible = rows.filter(item => accepted.has(item));
      }
      const scrollbox = this._tabContainer?.arrowScrollbox?.scrollbox;
      const savedScrollTop = scrollbox?.scrollTop ?? null;
      const nextStickyRows = new Set();
      let stickyMembershipChanged = false;
      let top = 0;
      const entries = [];
      for (const { row, rect } of eligible) {
        height -= rect.height;
        setStylePropIfChanged(row, "--tree-sticky-top", `${top}px`);
        setStylePropIfChanged(row, "--tree-sticky-bottom", `${height}px`);
        if (!this._stickyRows.has(row)) {
          stickyMembershipChanged = true;
        }
        setAttrIfChanged(row, "data-tree-sticky", "true");
        nextStickyRows.add(row);
        entries.push({ row, top, bottom: height, height: rect.height });
        top += rect.height;
      }
      for (const oldRow of this._stickyRows) {
        if (!nextStickyRows.has(oldRow)) {
          stickyMembershipChanged = true;
          this._clearRowStickyState(oldRow);
        }
      }
      this._stickyRows = nextStickyRows;
      this._stickyEntries = entries;
      this._updateStickyEdgeState();
      if (stickyMembershipChanged) {
        if (
          scrollbox &&
          savedScrollTop !== null &&
          Math.abs((scrollbox.scrollTop || 0) - savedScrollTop) > 1
        ) {
          this._tabContainer?._preserveVerticalScrollTop?.(savedScrollTop);
        }
        this._tabContainer?.syncVerticalScrollportHitTesting?.();
      }
    },

    _clearTab(tab) {
      tab.removeAttribute("data-tree-level");
      tab.removeAttribute("data-tree-phase");
      tab.removeAttribute("data-tree-branch-parity");
      tab.removeAttribute("data-tree-subtree-end");
      tab.removeAttribute("data-tree-clamped-depth");
      tab.removeAttribute("data-tree-lineage");
      tab.removeAttribute("data-tree-lineage-pulse");
      delete tab._treeDefaultRails;
      tab.removeAttribute("data-group-inherited");
      tab.removeAttribute("data-tree-parent");
      tab.removeAttribute("data-tree-has-children");
      tab.removeAttribute("data-tree-collapsed");
      tab.removeAttribute("data-tree-user-sticky");
      tab.removeAttribute("data-tree-tab-color");
      tab.removeAttribute("data-tree-focus-hidden");
      tab.removeAttribute("data-tree-stuck");
      tab.removeAttribute("data-tree-stuck-edge");
      this._updateTabDisclosure(tab, false, false);
      tab.querySelector(".tab-content")?.removeAttribute("data-tree-counter");
      tab.removeAttribute("data-tree-hidden");
      tab.removeAttribute("data-tree-drop-target");
      tab.removeAttribute("data-tree-drop-slot-muted");
      tab.removeAttribute("data-tree-drop-position");
      tab.removeAttribute("data-tree-drop-in-group");
      tab.style.removeProperty("--tree-drop-level");
      tab.style.removeProperty("--tree-rails-background");
      tab.removeAttribute("data-tree-has-sound-member");
      tab.removeAttribute("data-tree-has-muted-member");
      delete tab._treeDescendantsTooltip;
      tab.removeAttribute("data-tree-descendants-tooltip");
      if (tab.splitview) {
        tab.splitview.removeAttribute("data-tree-level");
        tab.splitview.removeAttribute("data-tree-phase");
        tab.splitview.removeAttribute("data-tree-branch-parity");
        tab.splitview.removeAttribute("data-tree-subtree-end");
        tab.splitview.removeAttribute("data-tree-hidden");
        tab.splitview.removeAttribute("data-tree-user-sticky");
        tab.splitview.removeAttribute("data-tree-stuck");
        tab.splitview.removeAttribute("data-tree-stuck-edge");
        tab.splitview.removeAttribute("data-tree-drop-target");
        tab.splitview.removeAttribute("data-tree-drop-slot-muted");
        tab.splitview.removeAttribute("data-tree-drop-position");
        tab.splitview.removeAttribute("data-tree-drop-in-group");
        tab.splitview.style.removeProperty("--tree-drop-level");
        tab.splitview.style.removeProperty("--tree-level");
        tab.splitview.style.removeProperty("--tree-raw-level");
        tab.splitview.style.removeProperty("--tree-rails-background");
      }
      tab.style.removeProperty("--tree-level");
      tab.style.removeProperty("--tree-raw-level");
    },

    _updateDropTarget(event) {
      if (event && handledDragOverEvents.has(event)) {
        return;
      }
      const draggedTab = TreeTabsDnD._getDraggedTab(event);
      const isSameWindowTabDrag = Boolean(
        draggedTab?.container == this._tabContainer && !draggedTab.pinned
      );
      if (
        event.eventPhase == window.Event.CAPTURING_PHASE &&
        TreeTabsDnD._isEnabled(this._tabContainer) &&
        isSameWindowTabDrag &&
        !(
          draggedTab.multiselected &&
          draggedTab._moveTogetherSelectedTabsData &&
          !draggedTab._moveTogetherSelectedTabsData.finished
        ) &&
        !draggedTab._dragData?.fromTabList &&
        this._tabContainer.tabDragAndDrop.getDropEffectForTabDrag(event) ==
          "move"
      ) {
        // The native dragover hook updates the outline after resolving its gap.
        return;
      }
      if (event) {
        handledDragOverEvents.add(event);
      }
      const placement = draggedTab
        ? TreeTabsDnD._previewDropPlacement(event, draggedTab)
        : TreeTabsDnD._previewExternalDropPlacement(event);
      const parent = placement?.parent || null;
      TreeTabsDnD._lastPreviewParent = parent;
      const hoverTab = parent;

      if (this._dropTargetTab && this._dropTargetTab != parent) {
        setAttrIfChanged(this._dropTargetTab, "data-tree-drop-target", null);
        setAttrIfChanged(
          this._dropTargetTab,
          "data-tree-drop-slot-muted",
          null
        );
        this._dropTargetTab = null;
      }

      if (parent) {
        setAttrIfChanged(
          parent,
          "data-tree-drop-target",
          placement?.swapParentToDescendant ? "swap" : "child"
        );
        this._dropTargetTab = parent;
      }

      const headerGroup =
        placement?.mode == "group" && placement.targetGroup?.isConnected
          ? placement.targetGroup
          : placement?.headerTargetGroup?.isConnected
            ? placement.headerTargetGroup
            : null;
      const groupContainer = headerGroup?.labelContainerElement?.isConnected
        ? headerGroup.labelContainerElement
        : null;
      if (this._dropGroupTarget && this._dropGroupTarget != groupContainer) {
        setAttrIfChanged(this._dropGroupTarget, "data-tree-drop-target", null);
        this._dropGroupTarget = null;
      }
      if (groupContainer) {
        setAttrIfChanged(groupContainer, "data-tree-drop-target", "group");
        this._dropGroupTarget = groupContainer;
      }

      const externalGroupLabel =
        !isSameWindowTabDrag && headerGroup?.labelElement?.isConnected
          ? headerGroup.labelElement
          : null;
      if (
        this._dropGroupLabelEl &&
        this._dropGroupLabelEl != externalGroupLabel
      ) {
        this._dropGroupLabelEl.removeAttribute("dragover-groupTarget");
        this._dropGroupLabelEl = null;
      }
      if (externalGroupLabel) {
        toggleAttrIfChanged(externalGroupLabel, "dragover-groupTarget", true);
        this._dropGroupLabelEl = externalGroupLabel;
      }

      const rawSlotRow =
        (placement?.mode == "slot" || placement?.mode == "group") &&
        placement.slotRow?.isConnected
          ? placement.slotRow
          : null;
      const slotRow = rawSlotRow?.splitview?.isConnected
        ? rawSlotRow.splitview
        : rawSlotRow;
      if (this._dropSlotTab && this._dropSlotTab != slotRow) {
        setAttrIfChanged(this._dropSlotTab, "data-tree-drop-position", null);
        setAttrIfChanged(this._dropSlotTab, "data-tree-drop-in-group", null);
        setStylePropIfChanged(this._dropSlotTab, "--tree-drop-level", null);
        this._dropSlotTab = null;
      }
      if (slotRow && placement.slotEdge) {
        setAttrIfChanged(
          slotRow,
          "data-tree-drop-position",
          placement.slotEdge
        );
        setAttrIfChanged(
          slotRow,
          "data-tree-drop-in-group",
          placement.inGroup ? "true" : null
        );
        setStylePropIfChanged(
          slotRow,
          "--tree-drop-level",
          String(TreeTabsDnD._clampVisualLevel(placement.targetLevel ?? 0))
        );
        this._dropSlotTab = slotRow;
      }

      if (this._dropTargetTab) {
        setAttrIfChanged(
          this._dropTargetTab,
          "data-tree-drop-slot-muted",
          this._dropSlotTab ? "true" : null
        );
      }

      if (hoverTab) {
        this._scheduleDragHoverExpand(hoverTab);
      } else {
        this._cancelDragHoverExpand();
      }

      this._maybeScheduleGroupHoverExpand(
        event,
        headerGroup ? headerGroup.labelElement : null
      );
    },

    _maybeScheduleGroupHoverExpand(event, precomputedTarget = undefined) {
      if (!event?.dataTransfer?.types?.length && precomputedTarget === undefined) {
        return;
      }
      const target =
        precomputedTarget !== undefined
          ? precomputedTarget
          : this._tabContainer.tabDragAndDrop?._getDragTarget?.(event, {
              ignoreSides: true,
            });
      const group = target?.group || null;
      if (!group || !group.collapsed) {
        this._cancelGroupHoverExpand();
        return;
      }
      if (this._dragHoverExpandGroup == group) {
        return;
      }
      this._cancelGroupHoverExpand();
      this._dragHoverExpandGroup = group;
      const delay = Services.prefs.getIntPref(
        "browser.tabs.dragDrop.expandGroup.delayMS",
        500
      );
      this._dragHoverExpandGroupTimer = window.setTimeout(() => {
        this._dragHoverExpandGroupTimer = null;
        this._dragHoverExpandGroup = null;
        if (group.isConnected && group.collapsed) {
          this._dragAutoExpandedGroups.add(group);
          group.collapsed = false;
        }
      }, delay);
    },

    _cancelGroupHoverExpand() {
      if (this._dragHoverExpandGroupTimer) {
        window.clearTimeout(this._dragHoverExpandGroupTimer);
        this._dragHoverExpandGroupTimer = null;
      }
      this._dragHoverExpandGroup = null;
    },

    // Lingering over a collapsed parent while dragging expands it, so the
    // drop can land inside; trees expanded this way fold back after the drag.
    _scheduleDragHoverExpand(tab) {
      if (this._dragHoverExpandTab == tab) {
        return;
      }
      this._cancelDragHoverExpand();
      if (!lazy.TreeTabsService.isCollapsed(tab)) {
        return;
      }
      this._dragHoverExpandTab = tab;
      this._dragHoverExpandTimer = window.setTimeout(() => {
        this._dragHoverExpandTimer = null;
        this._dragHoverExpandTab = null;
        if (
          !tab.isConnected ||
          tab.closing ||
          !lazy.TreeTabsService.isCollapsed(tab)
        ) {
          return;
        }
        this._withAutoCollapseSuppressed(() => {
          lazy.TreeTabsService.expandSubtree(tab);
        });
        this._dragAutoExpandedTabs.add(tab);
      }, 500);
    },

    _cancelDragHoverExpand() {
      if (this._dragHoverExpandTimer) {
        window.clearTimeout(this._dragHoverExpandTimer);
        this._dragHoverExpandTimer = null;
      }
      this._dragHoverExpandTab = null;
    },

    _restoreDragAutoExpandedTabs() {
      this._cancelDragHoverExpand();
      this._cancelGroupHoverExpand();
      if (TreeTabsDnD._dropPending) {
        return;
      }
      for (const group of this._dragAutoExpandedGroups) {
        if (group.isConnected && !group.collapsed) {
          group.collapsed = true;
        }
      }
      this._dragAutoExpandedGroups.clear();
      if (!this._dragAutoExpandedTabs.size) {
        return;
      }
      const service = lazy.TreeTabsService;
      const selected = this._getLogicalTreeTab(window.gBrowser?.selectedTab);
      for (const tab of this._dragAutoExpandedTabs) {
        if (tab.closing || !tab.isConnected) {
          continue;
        }
        // Keep a tree open when the drag left the active tab inside it.
        if (
          selected &&
          (selected == tab || service.getAncestors(selected).includes(tab))
        ) {
          continue;
        }
        this._withAutoCollapseSuppressed(() => {
          service.collapseSubtree(tab);
        });
      }
      this._dragAutoExpandedTabs.clear();
    },

    _clearDropTarget() {
      if (this._dropTargetTab) {
        this._dropTargetTab.removeAttribute("data-tree-drop-target");
        this._dropTargetTab.removeAttribute("data-tree-drop-slot-muted");
        this._dropTargetTab = null;
      }
      if (this._dropGroupTarget) {
        this._dropGroupTarget.removeAttribute("data-tree-drop-target");
        this._dropGroupTarget = null;
      }
      if (this._dropGroupLabelEl) {
        this._dropGroupLabelEl.removeAttribute("dragover-groupTarget");
        this._dropGroupLabelEl = null;
      }
      if (this._dropSlotTab) {
        this._dropSlotTab.removeAttribute("data-tree-drop-position");
        this._dropSlotTab.removeAttribute("data-tree-drop-in-group");
        this._dropSlotTab.style.removeProperty("--tree-drop-level");
        this._dropSlotTab = null;
      }
      this._cancelDragHoverExpand();
      this._cancelGroupHoverExpand();
    },

    _getTreeContextMenuElements() {
      const separator = document.getElementById(TREE_CONTEXT_MENU.separator);
      const structureSeparator = document.getElementById(
        "context_treeTabStructureSeparator"
      );
      const treeMenu = document.getElementById("context_treeTabMenu");
      const treePopup = document.getElementById("context_treeTabMenuPopup");
      const tabColorMenu = document.getElementById("context_tabColorMenu");
      const workspaceMenu = document.getElementById(
        "context_moveTabToWorkspace"
      );
      const items = TREE_CONTEXT_MENU.items
        .map(info => document.getElementById(info.id))
        .filter(Boolean);
      return {
        separator,
        structureSeparator,
        treeMenu,
        treePopup,
        tabColorMenu,
        workspaceMenu,
        items,
      };
    },

    _setTreeContextMenuHidden(hidden) {
      const {
        separator,
        structureSeparator,
        treeMenu,
        tabColorMenu,
        workspaceMenu,
        items,
      } = this._getTreeContextMenuElements();
      if (separator) {
        separator.hidden = hidden;
      }
      if (structureSeparator) {
        structureSeparator.hidden = hidden;
      }
      if (treeMenu) {
        treeMenu.hidden = hidden;
      }
      if (tabColorMenu) {
        tabColorMenu.hidden = hidden;
      }
      if (workspaceMenu && hidden) {
        workspaceMenu.hidden = true;
      }
      for (const item of items) {
        item.hidden = hidden;
      }
    },

    _normalizeMenuSeparators(popup, managedIds = []) {
      if (!popup) {
        return;
      }
      const managedSet = new Set(managedIds);
      for (const child of popup.children) {
        if (child.localName == "menuseparator" && managedSet.has(child.id)) {
          child.hidden = false;
        }
      }
      let hasVisibleItem = false;
      let lastVisibleSeparator = null;
      for (const child of popup.children) {
        if (child.localName == "menuseparator") {
          if (child.hidden) {
            continue;
          }
          if (!hasVisibleItem) {
            child.hidden = true;
          } else {
            lastVisibleSeparator = child;
            hasVisibleItem = false;
          }
        } else if (!child.hidden) {
          hasVisibleItem = true;
          lastVisibleSeparator = null;
        }
      }
      if (lastVisibleSeparator) {
        lastVisibleSeparator.hidden = true;
      }
    },

    _getWorkspaceContextTabs() {
      const contextMenu = window.TabContextMenu;
      const tabs = contextMenu?.multiselected
        ? contextMenu.contextTabs
        : [contextMenu?.contextTab];
      return (tabs || []).filter(tab => tab && !tab.closing && !tab.pinned);
    },

    _updateWorkspaceContextMenu() {
      const workspaceMenu = document.getElementById(
        "context_moveTabToWorkspace"
      );
      const workspacePopup = document.getElementById(
        "context_moveTabToWorkspacePopup"
      );
      if (!workspaceMenu || !workspacePopup) {
        return;
      }
      const wsInfo =
        this._isEnabled() && this._tabContainer?.verticalMode
          ? lazy.TreeTabsWorkspaces.getWorkspaces(window)
          : null;
      const movableTabs = this._getWorkspaceContextTabs();
      if (!wsInfo || !movableTabs.length) {
        workspaceMenu.hidden = true;
        workspacePopup.replaceChildren();
        return;
      }
      workspaceMenu.hidden = false;
      workspacePopup.replaceChildren();
      for (const ws of wsInfo.workspaces) {
        const item = document.createXULElement("menuitem");
        const name = ws.name;
        item.setAttribute("label", `${name} (${ws.count})`);
        item.dataset.workspaceTarget = ws.id;
        if (ws.active) {
          item.setAttribute("type", "checkbox");
          item.setAttribute("checked", "true");
          item.disabled = true;
        }
        workspacePopup.append(item);
      }
      workspacePopup.append(document.createXULElement("menuseparator"));
      const createItem = document.createXULElement("menuitem");
      createItem.dataset.workspaceNew = "true";
      document.l10n.setAttributes(
        createItem,
        "tab-context-move-to-new-workspace"
      );
      workspacePopup.append(createItem);
    },

    _updateTabColorContextMenu(targetTabs) {
      const colorMenu = document.getElementById("context_tabColorMenu");
      const colorPopup = document.getElementById("context_tabColorMenuPopup");
      if (!colorMenu || !colorPopup) {
        return;
      }
      if (!targetTabs?.length) {
        colorMenu.hidden = true;
        return;
      }
      colorMenu.hidden = false;
      colorPopup.textContent = "";
      const service = lazy.TreeTabsService;
      const colors = service.getTabColors();
      const activeColors = new Set(
        targetTabs.map(tab => service.getTabColor(tab))
      );
      const uniformColor =
        activeColors.size === 1 ? [...activeColors][0] : undefined;
      for (const color of colors) {
        const item = document.createXULElement("menuitem");
        item.setAttribute("type", "radio");
        item.setAttribute("name", "waterfox-tree-tab-color");
        item.dataset.treeTabColor = color;
        document.l10n.setAttributes(
          item,
          `waterfox-tab-context-tab-color-${color}`
        );
        if (uniformColor === color) {
          item.setAttribute("checked", "true");
        }
        colorPopup.append(item);
      }
      if ([...activeColors].some(Boolean)) {
        colorPopup.append(document.createXULElement("menuseparator"));
        const clearItem = document.createXULElement("menuitem");
        clearItem.dataset.treeTabColor = "";
        document.l10n.setAttributes(
          clearItem,
          "waterfox-tab-context-tab-color-clear"
        );
        colorPopup.append(clearItem);
      }
    },

    _updateTreeContextMenuVisibility() {
      const { separator, treeMenu, treePopup } =
        this._getTreeContextMenuElements();
      const managedTopSeparators = [
        "context_tabStateSeparator",
        "context_tabTreeSeparator",
        "context_tabIdentitySeparator",
        "context_tabOrganizeSeparator",
        "context_tabCloseSeparator",
      ];
      const syncSubmenuVisibility = (menuId, popupId) => {
        const menuEl = document.getElementById(menuId);
        const popupEl = document.getElementById(popupId);
        if (!menuEl || !popupEl) {
          return;
        }
        this._normalizeMenuSeparators(popupEl);
        menuEl.hidden = !Array.from(popupEl.children).some(
          child => child.localName != "menuseparator" && !child.hidden
        );
      };
      if (!separator) {
        return;
      }

      this._updateWorkspaceContextMenu();

      const treeService = window.gBrowser?.TreeTabsService;
      const contextRoots = this._getTreeContextRoots();
      const treeContextEnabled =
        this._isEnabled() &&
        this._tabContainer?.verticalMode &&
        !!treeService &&
        !!contextRoots.length;

      if (!treeContextEnabled) {
        this._setTreeContextMenuHidden(true);
        syncSubmenuVisibility("context_tabModeMenu", "context_tabModeMenuPopup");
        syncSubmenuVisibility(
          "context_moreTabActions",
          "context_moreTabActionsPopup"
        );
        this._normalizeMenuSeparators(
          this._tabContextMenu,
          managedTopSeparators
        );
        return;
      }

      const contextReloadTree = document.getElementById("context_reloadTree");
      const contextSticky = document.getElementById("context_toggleSticky");
      const stickyTabs = this._getStickyContextTabs();
      const unstick = stickyTabs.every(tab => this._isStickyTreeTab(tab));
      document.l10n.setAttributes(
        contextSticky,
        stickyTabs.length > 1
          ? unstick
            ? "waterfox-tab-context-unstick-selected-from-edges"
            : "waterfox-tab-context-stick-selected-to-edges"
          : unstick
            ? "waterfox-tab-context-unstick-from-edges"
            : "waterfox-tab-context-stick-to-edges"
      );
      contextSticky.hidden = false;
      const contextOutdentTree = document.getElementById("context_outdentTree");
      const contextIndentTree = document.getElementById("context_indentTree");
      const contextFocusBranch = document.getElementById("context_focusBranch");
      const contextJumpToTreeParent = document.getElementById(
        "context_jumpToTreeParent"
      );
      const contextReuniteTree = document.getElementById("context_reuniteTree");
      const contextCollapseOtherBranches = document.getElementById(
        "context_collapseOtherBranches"
      );
      const contextFlattenTree = document.getElementById("context_flattenTree");
      const contextGroupUnderNewGroupTab = document.getElementById(
        "context_groupTabsUnderNewGroupTab"
      );
      const contextToggleMuteTree = document.getElementById(
        "context_toggleMuteTree"
      );
      const contextUnloadTree = document.getElementById("context_unloadTree");
      const contextCollapseTree = document.getElementById(
        "context_collapseTree"
      );
      const contextExpandTree = document.getElementById("context_expandTree");
      const contextCollapseTreeRecursively = document.getElementById(
        "context_collapseTreeRecursively"
      );
      const contextExpandTreeRecursively = document.getElementById(
        "context_expandTreeRecursively"
      );
      const contextCloseTree = document.getElementById("context_closeTree");
      const contextCloseDescendants = document.getElementById(
        "context_closeDescendants"
      );
      const contextCollapseAll = document.getElementById("context_collapseAll");
      const contextExpandAll = document.getElementById("context_expandAll");
      const contextBookmarkTree = document.getElementById(
        "context_bookmarkTree"
      );
      const contextCopyTreeLinks = document.getElementById(
        "context_copyTreeLinks"
      );
      const contextCopyDescendantsLinks = document.getElementById(
        "context_copyDescendantsLinks"
      );

      const descendantNodes = [
        ...new Set(
          contextRoots.flatMap(root => treeService.getDescendants(root))
        ),
      ];
      const hasDescendants = !!descendantNodes.length;
      const hasNestedChildren = descendantNodes.some(
        node => treeService.getChildren(node).length > 0
      );
      const treeTabs = this._getTreeContextTabs(contextRoots);
      const allMuted = treeTabs.every(tab => tab.linkedBrowser?.audioMuted);
      document.l10n.setAttributes(
        contextToggleMuteTree,
        allMuted
          ? "waterfox-tab-context-unmute-tree"
          : "waterfox-tab-context-mute-tree"
      );

      let hasAnyTree = false;
      let hasAnyCollapsed = false;
      for (const tab of window.gBrowser.tabs) {
        if (tab.hidden || tab.closing) {
          continue;
        }
        if (!hasAnyTree && !!treeService.getChildren(tab).length) {
          hasAnyTree = true;
        }
        if (!hasAnyCollapsed && treeService.isCollapsed(tab)) {
          hasAnyCollapsed = true;
        }
        if (hasAnyTree && hasAnyCollapsed) {
          break;
        }
      }

      const getPrecedingSibling = tab => {
        const parent = treeService.getParent(tab);
        const siblings = parent
          ? treeService.getChildren(parent)
          : treeService
              .getRootTabs(window)
              .filter(
                root =>
                  !root.pinned &&
                  !root.hidden &&
                  this._getLogicalTreeTab(root) == root
              );
        const idx = siblings.indexOf(tab);
        return idx > 0 ? siblings[idx - 1] : null;
      };
      if (contextOutdentTree) {
        contextOutdentTree.hidden = !contextRoots.some(
          root => treeService.getParent(root) != null
        );
      }
      if (contextIndentTree) {
        contextIndentTree.hidden = !contextRoots.some(root => {
          const prev = getPrecedingSibling(root);
          return !!prev && treeService.canAttachTab(root, prev);
        });
      }
      if (contextFlattenTree) {
        contextFlattenTree.hidden = !hasDescendants;
      }
      if (contextGroupUnderNewGroupTab) {
        contextGroupUnderNewGroupTab.hidden = !contextRoots.length;
      }
      const focusRoot = treeService.getFocusedBranchRoot(window);
      const primaryRoot = contextRoots[0] || null;
      if (contextFocusBranch) {
        const isExiting = Boolean(
          focusRoot && (contextRoots.length !== 1 || focusRoot === primaryRoot)
        );
        document.l10n.setAttributes(
          contextFocusBranch,
          isExiting
            ? "waterfox-tab-context-exit-branch-focus"
            : "waterfox-tab-context-focus-branch"
        );
        contextFocusBranch.hidden = !(
          (contextRoots.length === 1 && primaryRoot && !primaryRoot.pinned) ||
          Boolean(focusRoot)
        );
      }
      if (contextJumpToTreeParent) {
        contextJumpToTreeParent.hidden = !(
          contextRoots.length === 1 &&
          primaryRoot &&
          treeService.getParent(primaryRoot) != null
        );
      }
      if (contextReuniteTree) {
        contextReuniteTree.hidden = !contextRoots.some(root =>
          treeService.hasSeparatedDescendants(root)
        );
      }
      if (contextCollapseOtherBranches) {
        let hasOtherCollapsible = false;
        if (primaryRoot) {
          const keep = new Set([
            primaryRoot,
            ...treeService.getAncestors(primaryRoot),
            ...treeService.getDescendants(primaryRoot),
          ]);
          for (const tab of window.gBrowser.tabs) {
            if (
              tab.hidden ||
              tab.closing ||
              tab.hasAttribute("data-workspace-hidden") ||
              keep.has(tab)
            ) {
              continue;
            }
            if (
              treeService.getChildren(tab).length &&
              !treeService.isCollapsed(tab)
            ) {
              hasOtherCollapsible = true;
              break;
            }
          }
        }
        contextCollapseOtherBranches.hidden = !hasOtherCollapsible;
      }
      this._updateTabColorContextMenu(stickyTabs);

      contextReloadTree.hidden = !hasDescendants;
      contextToggleMuteTree.hidden = !hasDescendants;
      contextUnloadTree.hidden = !(
        hasDescendants &&
        treeTabs.some(tab => !tab.pinned && !tab.discarded && tab.linkedPanel)
      );
      contextCollapseTree.hidden = !contextRoots.some(
        root =>
          treeService.getChildren(root).length && !treeService.isCollapsed(root)
      );
      contextExpandTree.hidden = !contextRoots.some(
        root =>
          treeService.getChildren(root).length && treeService.isCollapsed(root)
      );
      contextCollapseTreeRecursively.hidden = !(
        hasNestedChildren &&
        [...contextRoots, ...descendantNodes].some(
          node =>
            treeService.getChildren(node).length &&
            !treeService.isCollapsed(node)
        )
      );
      contextExpandTreeRecursively.hidden = !(
        descendantNodes.some(node => treeService.isCollapsed(node)) ||
        (hasNestedChildren &&
          contextRoots.some(root => treeService.isCollapsed(root)))
      );
      contextCloseTree.hidden = !hasDescendants;
      contextCloseDescendants.hidden = !hasDescendants;
      contextBookmarkTree.hidden = !hasDescendants;
      contextCopyTreeLinks.hidden = !hasDescendants;
      contextCopyDescendantsLinks.hidden = !hasDescendants;
      contextCollapseAll.hidden = !hasAnyTree;
      contextExpandAll.hidden = !hasAnyCollapsed;

      if (treeMenu && treePopup) {
        const hasVisibleTreeSubItem = Array.from(treePopup.children).some(
          child => child.localName != "menuseparator" && !child.hidden
        );
        treeMenu.hidden = !hasVisibleTreeSubItem;
        this._normalizeMenuSeparators(treePopup, [
          "context_treeTabStructureSeparator",
          "context_treeTabCommandsSeparator",
        ]);
      } else {
        separator.hidden =
          contextReloadTree.hidden &&
          contextToggleMuteTree.hidden &&
          contextUnloadTree.hidden &&
          contextCollapseTree.hidden &&
          contextExpandTree.hidden &&
          contextCollapseTreeRecursively.hidden &&
          contextExpandTreeRecursively.hidden &&
          contextCloseTree.hidden &&
          contextCloseDescendants.hidden &&
          contextBookmarkTree.hidden &&
          contextCopyTreeLinks.hidden &&
          contextCopyDescendantsLinks.hidden &&
          contextCollapseAll.hidden &&
          contextExpandAll.hidden;
      }
      syncSubmenuVisibility("context_tabModeMenu", "context_tabModeMenuPopup");
      syncSubmenuVisibility(
        "context_moreTabActions",
        "context_moreTabActionsPopup"
      );
      this._normalizeMenuSeparators(this._tabContextMenu, managedTopSeparators);
    },

    _handleTreeContextMenuCommand(event) {
      const target = event.target;
      const cmdId = target?.id;
      const ctxMenu = window.TabContextMenu;
      const treeMenuActive =
        this._isEnabled() &&
        this._tabContainer?.verticalMode &&
        !!ctxMenu?.contextTab &&
        !ctxMenu.contextTab.pinned;
      if (cmdId === "context_openNewChildTab" && ctxMenu?.contextTab) {
        event.stopPropagation();
        window.focus();
        window.gBrowser.addChildNewTab(ctxMenu.contextTab);
        return;
      }
      if (cmdId === "context_openANewTab" && treeMenuActive) {
        event.stopPropagation();
        window.focus();
        window.gBrowser.addAdjacentNewTab(ctxMenu.contextTab, {
          treePlacement: "next-sibling",
        });
        return;
      }
      if (
        (cmdId === "context_duplicateTabAsChild" ||
          cmdId === "context_duplicateTabsAsChild") &&
        ctxMenu?.contextTab
      ) {
        event.stopPropagation();
        ctxMenu.duplicateTabWithPlacement("child");
        return;
      }
      if (
        (cmdId === "context_duplicateTab" || cmdId === "context_duplicateTabs") &&
        treeMenuActive
      ) {
        event.stopPropagation();
        ctxMenu.duplicateTabWithPlacement("next-sibling");
        return;
      }
      if (cmdId === "context_reloadTabMore" && ctxMenu?.contextTab) {
        event.stopPropagation();
        window.gBrowser.reloadTab(ctxMenu.contextTab);
        return;
      }
      if (cmdId === "context_toggleMuteTabMore" && ctxMenu?.contextTab) {
        event.stopPropagation();
        ctxMenu.contextTab.toggleMuteAudio();
        return;
      }
      if (target?.dataset?.treeTabColor !== undefined) {
        const treeService = window.gBrowser?.TreeTabsService;
        if (
          this._isEnabled() &&
          this._tabContainer?.verticalMode &&
          treeService
        ) {
          const color = target.dataset.treeTabColor || null;
          const colorTabs = this._getStickyContextTabs().flatMap(root =>
            this._getTreeNodeTabs(root)
          );
          for (const tab of colorTabs) {
            treeService.setTabColor(tab, color);
            lazy.TreeTabsStore.saveTabState(tab);
          }
        }
        return;
      }

      if (target?.dataset?.workspaceTarget || target?.dataset?.workspaceNew) {
        const movableTabs = this._getWorkspaceContextTabs();
        if (!movableTabs.length) {
          return;
        }
        if (target.dataset.workspaceNew) {
          void lazy.TreeTabsWorkspaces.createWorkspaceWithTabs(
            window,
            movableTabs,
            { switchToTarget: true }
          );
        } else {
          lazy.TreeTabsWorkspaces.moveTabsToWorkspace(
            window,
            movableTabs,
            target.dataset.workspaceTarget,
            { switchToTarget: false }
          );
        }
        return;
      }

      const commandId = target?.id;
      if (!TREE_CONTEXT_MENU.items.some(item => item.id == commandId)) {
        return;
      }

      if (
        !this._isEnabled() ||
        !this._tabContainer?.verticalMode ||
        !window.gBrowser?.TreeTabsService
      ) {
        return;
      }

      const treeService = window.gBrowser.TreeTabsService;
      const contextRoots = this._getTreeContextRoots();
      if (
        !contextRoots.length &&
        commandId != "context_collapseAll" &&
        commandId != "context_expandAll" &&
        commandId != "context_focusBranch"
      ) {
        return;
      }
      const treeNodes = [
        ...new Set(
          contextRoots.flatMap(root => [
            root,
            ...treeService.getDescendants(root),
          ])
        ),
      ];
      const treeTabs = this._getTreeContextTabs(contextRoots);

      this._withAutoCollapseSuppressed(() => {
        switch (commandId) {
          case "context_toggleSticky": {
            const tabs = this._getStickyContextTabs();
            const sticky = tabs.some(tab => !this._isStickyTreeTab(tab));
            for (const tab of tabs.flatMap(root =>
              this._getTreeNodeTabs(root)
            )) {
              treeService.setSticky(tab, sticky);
              lazy.TreeTabsStore.saveTabState(tab);
            }
            break;
          }
          case "context_focusBranch": {
            const focusRoot = treeService.getFocusedBranchRoot(window);
            const primaryRoot = contextRoots[0] || null;
            if (
              focusRoot &&
              (contextRoots.length !== 1 || focusRoot === primaryRoot)
            ) {
              treeService.exitBranchFocus(window);
            } else if (primaryRoot && !primaryRoot.pinned) {
              const selectedLogical = this._getLogicalTreeTab(
                window.gBrowser.selectedTab
              );
              const selectedInTarget =
                selectedLogical === primaryRoot ||
                treeService.getAncestors(selectedLogical).includes(primaryRoot) ||
                treeService.getAncestors(primaryRoot).includes(selectedLogical);
              if (!selectedInTarget) {
                window.gBrowser.selectedTab = primaryRoot;
              }
              treeService.focusBranch(primaryRoot);
            }
            break;
          }
          case "context_jumpToTreeParent": {
            const parent = contextRoots[0]
              ? treeService.getParent(contextRoots[0])
              : null;
            if (parent) {
              this._jumpToAncestorTab(parent, { select: true });
            }
            break;
          }
          case "context_reuniteTree": {
            for (const root of contextRoots) {
              treeService.reuniteSubtree(root);
            }
            break;
          }
          case "context_collapseOtherBranches": {
            if (contextRoots[0]) {
              treeService.collapseOtherBranches(contextRoots[0], {
                activeWorkspaceOnly: true,
              });
            }
            break;
          }
          case "context_outdentTree": {
            let changed = false;
            for (const root of [...contextRoots].reverse()) {
              const parent = treeService.getParent(root);
              if (!parent) {
                continue;
              }
              const grandparent = treeService.getParent(parent);
              if (grandparent) {
                if (
                  treeService.attachTab(root, grandparent, {
                    insertAfter: parent,
                  })
                ) {
                  TreeTabsDnD._syncSubtreeStripPosition(root);
                  changed = true;
                }
              } else {
                treeService.detachTab(root);
                const roots = treeService.getRootTabs(window);
                const parentIdx = roots.indexOf(parent);
                const currentIdx = roots.indexOf(root);
                if (parentIdx >= 0) {
                  let targetIdx = parentIdx + 1;
                  if (currentIdx >= 0 && currentIdx < targetIdx) {
                    targetIdx -= 1;
                  }
                  treeService.moveTabSubtree(root, targetIdx);
                }
                TreeTabsDnD._syncSubtreeStripPosition(root);
                changed = true;
              }
            }
            if (changed) {
              Services.obs.notifyObservers(
                { wrappedJSObject: { window } },
                "tree-tabs-structure-changed"
              );
            }
            break;
          }
          case "context_indentTree": {
            let changed = false;
            for (const root of contextRoots) {
              const parent = treeService.getParent(root);
              const siblings = parent
                ? treeService.getChildren(parent)
                : treeService
                    .getRootTabs(window)
                    .filter(
                      candidate =>
                        !candidate.pinned &&
                        !candidate.hidden &&
                        this._getLogicalTreeTab(candidate) == candidate
                    );
              const idx = siblings.indexOf(root);
              const prev = idx > 0 ? siblings[idx - 1] : null;
              if (prev && treeService.attachTab(root, prev)) {
                TreeTabsDnD._syncSubtreeStripPosition(root);
                changed = true;
              }
            }
            if (changed) {
              Services.obs.notifyObservers(
                { wrappedJSObject: { window } },
                "tree-tabs-structure-changed"
              );
            }
            break;
          }
          case "context_flattenTree": {
            this._withFinalTreeRender(() => {
              let changed = false;
              for (const root of contextRoots) {
                const descendants = treeService.getDescendants(root);
                if (!descendants.length) {
                  continue;
                }
                treeService.expandSubtree(root);
                const targetParent = treeService.getParent(root);
                let anchor = root;
                for (const desc of descendants) {
                  treeService.expandSubtree(desc);
                  if (targetParent) {
                    treeService.attachTab(desc, targetParent, {
                      insertAfter: anchor,
                      suppressAutoExpand: true,
                    });
                  } else {
                    treeService.detachTab(desc);
                    const roots = treeService.getRootTabs(window);
                    const anchorIdx = roots.indexOf(anchor);
                    const currentIdx = roots.indexOf(desc);
                    if (anchorIdx >= 0) {
                      let targetIdx = anchorIdx + 1;
                      if (currentIdx >= 0 && currentIdx < targetIdx) {
                        targetIdx -= 1;
                      }
                      treeService.moveTabSubtree(desc, targetIdx);
                    }
                  }
                  TreeTabsDnD._syncSubtreeStripPosition(desc);
                  anchor = desc;
                  changed = true;
                }
              }
              if (changed) {
                Services.obs.notifyObservers(
                  { wrappedJSObject: { window } },
                  "tree-tabs-structure-changed"
                );
              }
            });
            break;
          }
          case "context_groupTabsUnderNewGroupTab": {
            const groupTab = lazy.TreeTabsGroups.groupTabs(
              window,
              contextRoots,
              { temporary: false }
            );
            if (groupTab) {
              TreeTabsDnD._syncSubtreeStripPosition(groupTab);
              Services.obs.notifyObservers(
                { wrappedJSObject: { window } },
                "tree-tabs-structure-changed"
              );
            }
            break;
          }
          case "context_reloadTree":
            window.gBrowser.reloadTabs(treeTabs);
            break;
          case "context_toggleMuteTree": {
            const mute = treeTabs.some(tab => !tab.linkedBrowser?.audioMuted);
            for (const tab of treeTabs.toReversed()) {
              if (!!tab.linkedBrowser?.audioMuted != mute) {
                tab.toggleMuteAudio();
              }
            }
            break;
          }
          case "context_unloadTree":
            void window.gBrowser.explicitUnloadTabs(
              treeTabs.filter(tab => !tab.pinned && !tab.discarded)
            );
            break;
          case "context_collapseTree":
            for (const root of contextRoots) {
              treeService.collapseSubtree(root);
              this._setManuallyExpanded(root, false);
            }
            break;
          case "context_expandTree":
            for (const root of contextRoots) {
              treeService.expandSubtree(root);
              this._setManuallyExpanded(root, true);
            }
            break;
          case "context_collapseTreeRecursively":
            this._withFinalTreeRender(() => {
              for (const tab of treeNodes.toReversed()) {
                if (treeService.getChildren(tab).length) {
                  treeService.collapseSubtree(tab);
                  this._setManuallyExpanded(tab, false);
                }
              }
            });
            break;
          case "context_expandTreeRecursively":
            this._withFinalTreeRender(() => {
              for (const tab of treeNodes) {
                treeService.expandSubtree(tab);
                this._setManuallyExpanded(tab, true);
              }
            });
            break;
          case "context_closeTree":
            this._closeTrees(contextRoots);
            break;
          case "context_closeDescendants":
            this._closeTrees(contextRoots, { descendantsOnly: true });
            break;
          case "context_bookmarkTree":
            this._bookmarkTree(contextRoots);
            break;
          case "context_copyTreeLinks":
            this._copyTreeAsLinks(contextRoots);
            break;
          case "context_copyDescendantsLinks":
            this._copyTreeAsLinks(contextRoots, { descendantsOnly: true });
            break;
          case "context_collapseAll":
            treeService.collapseAll(window, { activeWorkspaceOnly: true });
            for (const tab of window.gBrowser.tabs) {
              if (!tab.hidden) {
                this._setManuallyExpanded(tab, false);
              }
            }
            break;
          case "context_expandAll":
            treeService.expandAll(window, { activeWorkspaceOnly: true });
            for (const tab of window.gBrowser.tabs) {
              if (!tab.hidden) {
                this._setManuallyExpanded(tab, true);
              }
            }
            break;
          default:
            break;
        }
      });
    },

    async _bookmarkTree(contextRoots) {
      const roots = Array.isArray(contextRoots)
        ? contextRoots
        : [this._getLogicalTreeTab(contextRoots)];
      const tabs = roots.flatMap(root => {
        const tree = [root, ...lazy.TreeTabsService.getDescendants(root)];
        return lazy.TreeTabsGroups.isGroupTab(root) && tree.length > 1
          ? tree.slice(1)
          : tree;
      });
      const items = lazy.TreeTabsBookmarks.encodeTabs(tabs);
      if (!items.length) {
        return;
      }
      const URIList = items.map(item => ({
        title: item.title,
        uri: Services.io.createExposableURI(Services.io.newURI(item.url)),
      }));
      await lazy.PlacesUIUtils.showBookmarkPagesDialog(URIList, [], window);
    },

    // The whole tree as an indented link list: plain text gets a bullet
    // outline of URLs, HTML a nested list of titled links, like TST's
    // "Copy this Tree as Links". Collapsed descendants are included, and
    // both panes of a split view pair are emitted for their tree row.
    _copyTreeAsLinks(contextRoots, { descendantsOnly = false } = {}) {
      const service = lazy.TreeTabsService;
      contextRoots = Array.isArray(contextRoots)
        ? contextRoots
        : [this._getLogicalTreeTab(contextRoots)];
      const roots = descendantsOnly
        ? contextRoots.flatMap(tab => service.getChildren(tab))
        : contextRoots;
      if (!roots.length) {
        return;
      }

      const escapeForHTML = text =>
        String(text).replace(
          /[&<>"']/g,
          ch =>
            ({
              "&": "&amp;",
              "<": "&lt;",
              ">": "&gt;",
              '"': "&quot;",
              "'": "&#39;",
            })[ch]
        );

      const buildItem = itemTab => {
        const paneTabs = itemTab.splitview?.tabs?.length
          ? itemTab.splitview.tabs
          : [itemTab];
        const plainLines = [];
        const richLinks = [];
        for (const paneTab of paneTabs) {
          const url = lazy.TreeTabsGroups.getTabURL(paneTab);
          plainLines.push(`* ${url}`);
          richLinks.push(
            `<a href="${escapeForHTML(url)}">${escapeForHTML(paneTab.label)}</a>`
          );
        }
        let plain = plainLines.join("\n");
        let rich = `<li>${richLinks.join("</li>\n<li>")}`;
        const children = service.getChildren(itemTab).map(buildItem);
        if (children.length) {
          plain +=
            "\n" +
            children.map(child => child.plain.replace(/^/gm, "  ")).join("\n");
          rich += `\n<ul>\n${children.map(child => child.rich).join("\n")}\n</ul>`;
        }
        rich += "</li>";
        return { plain, rich };
      };

      const items = roots.map(buildItem);
      const plainText = items.map(item => item.plain).join("\n");
      const richText = `<ul>\n${items.map(item => item.rich).join("\n")}\n</ul>`;

      const transferable = Cc[
        "@mozilla.org/widget/transferable;1"
      ].createInstance(Ci.nsITransferable);
      transferable.init(window.docShell.QueryInterface(Ci.nsILoadContext));
      for (const [flavor, data] of [
        ["text/html", richText],
        ["text/plain", plainText],
      ]) {
        const supportsString = Cc[
          "@mozilla.org/supports-string;1"
        ].createInstance(Ci.nsISupportsString);
        supportsString.data = data;
        transferable.addDataFlavor(flavor);
        transferable.setTransferData(flavor, supportsString);
      }
      Services.clipboard.setData(
        transferable,
        null,
        Services.clipboard.kGlobalClipboard
      );
    },
  };

  return controller;
}

export const TreeTabsUI = {
  _controllers: new WeakMap(),

  createController(window, deps = null) {
    return createTreeTabsController(window, deps);
  },

  setTestLazy(overrides = {}) {
    setTreeTabsUITestLazy(overrides);
  },

  getController(window) {
    return this._controllers.get(window) || null;
  },

  onWindowOpened(window) {
    if (!window || this._controllers.has(window)) {
      return;
    }
    const controller = createTreeTabsController(window);
    this._controllers.set(window, controller);
    controller.init();
    window.addEventListener("unload", () => this.onWindowClosed(window), {
      once: true,
    });
  },

  onWindowClosed(window) {
    const controller = this._controllers.get(window);
    if (!controller) {
      return;
    }
    controller.destroy();
    this._controllers.delete(window);
  },

  withFinalTreeRender(window, callback) {
    const controller = this._controllers.get(window);
    if (!controller) {
      return callback();
    }
    let result;
    controller._withFinalTreeRender(() => {
      result = callback();
    });
    return result;
  },
};
