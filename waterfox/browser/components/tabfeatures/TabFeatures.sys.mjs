/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { AppConstants } from "resource://gre/modules/AppConstants.sys.mjs";

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  AboutNewTab: "resource:///modules/AboutNewTab.sys.mjs",
  BackgroundTabDeferral: "resource:///modules/BackgroundTabDeferral.sys.mjs",
  StyleSheetUtils: "resource:///modules/StyleSheetUtils.sys.mjs",
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  SessionStore: "resource:///modules/sessionstore/SessionStore.sys.mjs",
  LinkedTabs: "resource:///modules/LinkedTabs.sys.mjs",
  TabIsolation: "resource:///modules/TabIsolation.sys.mjs",
});

const INVISIBLE_TITLE_RE =
  /^[\s\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u2800\u3164\ufeff\uffa0]*$/u;

const NEWTAB_PREF = "browser.newtab.url";
const ACTIVETAB_PREF = "browser.tabs.copyurl.activetab";
const SHORTCUT_PREF = "browser.tabs.copyurl.shortcut";
const CONFIRM_PREF = "browser.restart_menu.requireconfirm";
const PURGECACHE_PREF = "browser.restart_menu.purgecache";

const CSS_URI = "chrome://browser/content/waterfox/tabfeatures/tabfeatures.css";

export const TabFeatures = {
  _initialized: false,
  _windows: new WeakSet(),
  _customNewTabURL: null,

  init() {
    if (this._initialized) {
      return;
    }
    this._initialized = true;

    lazy.StyleSheetUtils.registerStylesheet(
      CSS_URI,
      Ci.nsIStyleSheetService.AUTHOR_SHEET
    );

    this._applyNewTabURL();
    Services.prefs.addObserver(NEWTAB_PREF, () => this._applyNewTabURL());
  },

  _applyNewTabURL() {
    let url = Services.prefs.getStringPref(NEWTAB_PREF, "");
    if (url) {
      try {
        url = Services.io.newURI(url.trim()).spec;
      } catch {}
      lazy.AboutNewTab.newTabURL = url;
      this._customNewTabURL = lazy.AboutNewTab.newTabURL;
    } else {
      if (
        this._customNewTabURL !== null &&
        lazy.AboutNewTab.newTabURL === this._customNewTabURL
      ) {
        lazy.AboutNewTab.resetNewTabURL();
      }
      this._customNewTabURL = null;
    }
  },


  onWindowOpened(win) {
    if (this._windows.has(win)) {
      return;
    }
    this._windows.add(win);
    lazy.LinkedTabs.onWindowOpened(win);

    const doc = win.document;

    const tabContextMenu = doc.getElementById("tabContextMenu");
    tabContextMenu.addEventListener("popupshowing", event =>
      this.onMenuShowing(event)
    );

    const contentContextMenu = doc.getElementById("contentAreaContextMenu");
    if (contentContextMenu) {
      contentContextMenu.addEventListener("popupshowing", event =>
        this.onContentContextMenuShowing(event)
      );
    }

    doc.getElementById("context_copyTabUrl").addEventListener("command", () => {
      const tab = win.TabContextMenu?.contextTab;
      const browser = tab ? win.gBrowser.getTabContentBrowser(tab) : null;
      if (browser) {
        this.copyTabUrl(win, browser.currentURI.spec);
      }
    });

    doc
      .getElementById("context_copyAllTabUrls")
      .addEventListener("command", () => this.copyAllTabUrls(win));

    doc.getElementById("context_renameTab").addEventListener("command", () => {
      this.renameTab(win, win.TabContextMenu.contextTab);
    });
    doc
      .getElementById("context_addTabSeparator")
      ?.addEventListener("command", () => {
        const tab = win.TabContextMenu?.contextTab;
        if (!tab || tab.pinned) {
          return;
        }
        const parentTab =
          win.gBrowser.TreeTabsService?.getParent?.(tab) || null;
        win.gBrowser.addTabSeparator?.({
          afterTab: tab,
          tabGroup: tab.group || null,
          parentTab,
        });
      });
    doc
      .getElementById("context_removeTabSeparator")
      ?.addEventListener("command", () => {
        const tabs = win.TabContextMenu?.contextTabs?.length
          ? win.TabContextMenu.contextTabs
          : [win.TabContextMenu?.contextTab];
        const separators = tabs.filter(t =>
          t?.hasAttribute?.("data-tab-separator")
        );
        for (const sep of separators) {
          win.gBrowser.removeTab(sep, { animate: false });
        }
      });
    doc.getElementById("context_copyLinkedTab").addEventListener("command", () => {
      lazy.LinkedTabs.copy(win.TabContextMenu.contextTab);
    });
    doc
      .getElementById("context_linkSelectedTabs")
      .addEventListener("command", () => {
        lazy.LinkedTabs.consolidate(
          win.TabContextMenu.contextTabs,
          win.TabContextMenu.contextTab
        );
      });
    doc.getElementById("context_breakTabLink").addEventListener("command", () => {
      lazy.LinkedTabs.unlink(win.TabContextMenu.contextTabs);
    });
    doc
      .getElementById("context_resetTabTitle")
      .addEventListener("command", () => {
        const tabs = win.TabContextMenu.contextTabs?.length
          ? win.TabContextMenu.contextTabs
          : [win.TabContextMenu.contextTab];
        for (const tab of tabs) {
          if (tab?.hasAttribute("waterfox-custom-title")) {
            this.setCustomTitle(tab, "");
          }
        }
      });
    for (const [id, leave] of [
      ["context_isolateTab", false],
      ["context_leaveTabIsolation", true],
    ]) {
      doc.getElementById(id).addEventListener("command", () => {
        this.changeIsolation(win, leave);
      });
    }
    for (const type of ["SSTabRestoring", "SSTabRestored"]) {
      win.addEventListener(type, event => {
        if (event.target.hasAttribute("waterfox-custom-title")) {
          win.gBrowser.setTabTitle(event.target);
        }
      });
    }

    if (AppConstants.platform == "macosx") {
      const restartItem = doc.getElementById("app_restartBrowser");
      restartItem.hidden = !Services.prefs.getBoolPref(
        "browser.restart_menu.showpanelmenubtn",
        true
      );
      restartItem.addEventListener("command", () => this.restartBrowser(win));
    } else {
      // The app menu instantiates from a template, so the button only
      // exists, and needs its listener again, once the menu first opens.
      doc
        .getElementById("appMenu-popup")
        .addEventListener("popupshowing", event => this.onMenuShowing(event));
    }

    this._initNewTabFocus(win);
    this._initCopyShortcut(win);
  },

  onMenuShowing(event) {
    // event.view can be null for popups driven by the native macOS menus.
    const win = event.target.documentGlobal;
    const doc = win.document;

    if (event.target.id == "tabContextMenu") {
      const tab = win.TabContextMenu.contextTab;
      if (tab) {
        const tabs = win.TabContextMenu.contextTabs?.length
          ? win.TabContextMenu.contextTabs
          : [tab];
        const isSeparatorTab = Boolean(tab.hasAttribute("data-tab-separator"));
        const addSepItem = doc.getElementById("context_addTabSeparator");
        const removeSepItem = doc.getElementById("context_removeTabSeparator");
        if (addSepItem) {
          addSepItem.hidden = Boolean(tab.pinned);
        }
        if (removeSepItem) {
          removeSepItem.hidden = !tabs.some(t =>
            t.hasAttribute("data-tab-separator")
          );
        }
        if (isSeparatorTab) {
          for (const item of event.target.children) {
            if (!item || item.localName === "menuseparator") {
              continue;
            }
            const id = item.id;
            if (
              id !== "context_addTabSeparator" &&
              id !== "context_removeTabSeparator" &&
              id !== "context_moveTabToWorkspace" &&
              id !== "context_moveTabToGroup" &&
              id !== "context_moveTabToNewGroup" &&
              id !== "context_ungroupTab"
            ) {
              item.hidden = true;
            }
          }
          let prevWasSep = true;
          for (const item of event.target.children) {
            if (item.localName === "menuseparator") {
              item.hidden = prevWasSep;
              if (!item.hidden) {
                prevWasSep = true;
              }
            } else if (!item.hidden) {
              prevWasSep = false;
            }
          }
          return;
        }
        doc.getElementById("context_resetTabTitle").hidden = !tabs.some(t =>
          t.hasAttribute("waterfox-custom-title")
        );
        doc.getElementById("context_renameTab").disabled =
          tab.hasAttribute("customizemode");
        doc.getElementById("context_copyLinkedTab").disabled =
          tab.hasAttribute("customizemode");
        const breakItem = doc.getElementById("context_breakTabLink");
        breakItem.hidden = !tabs.some(t => lazy.LinkedTabs.isLinked(t));
        // An entry in a shared tree needs its page in each view. Removing
        // a view is an explicit action on the workspace menu.
        breakItem.disabled = tabs.some(t => t.hasAttribute("customizemode") ||
          lazy.LinkedTabs.isWorkspaceEntry(t));
        const consolidateItem = doc.getElementById("context_linkSelectedTabs");
        const linkedEntries = lazy.LinkedTabs.getEntries(tab);
        const canConsolidate =
          tabs.length > 1 &&
          tabs.every(
            t =>
              !t.hasAttribute("customizemode") &&
              (linkedEntries.includes(t) || !lazy.LinkedTabs.isWorkspaceEntry(t)) &&
              t.userContextId == tab.userContextId
          ) &&
          !tabs.every(t => linkedEntries.includes(t));
        consolidateItem.hidden = tabs.length <= 1;
        consolidateItem.disabled = !canConsolidate;
        const isolated = lazy.TabIsolation.isIsolated(tab);
        doc.getElementById("context_isolateTab").hidden = isolated;
        doc.getElementById("context_leaveTabIsolation").hidden = !isolated;

        const bgMenu = doc.getElementById("context_bgTabAutoload");
        const bgPopup = doc.getElementById("context_bgTabAutoloadPopup");
        if (bgMenu && bgPopup) {
          const browser = win.gBrowser.getTabContentBrowser(tab);
          let tabUrl = browser?.currentURI?.spec || "";
          if (!tabUrl || tabUrl == "about:blank") {
            tabUrl = lazy.SessionStore.getLazyTabValue(tab, "url") || tabUrl;
          }
          const l10n = new Localization(["browser/tab-controls.ftl"], true);
          const openerUrl =
            tab._deferralOpenerURI ||
            tab.openerTab?.linkedBrowser?.currentURI?.spec ||
            null;
          lazy.BackgroundTabDeferral.populateContextSubmenu({
            doc,
            menu: bgMenu,
            popup: bgPopup,
            target: tabUrl,
            opener: openerUrl,
            isPrivate:
              lazy.PrivateBrowsingUtils.isWindowPrivate(win) ||
              tab.hasAttribute("waterfox-private-tab"),
            l10n,
          });
        }
      }
    }

    for (const el of doc.getElementsByClassName("tabFeature")) {
      const pref = el.getAttribute("preference");
      if (pref) {
        el.hidden = !Services.prefs.getBoolPref(pref, false);
      }
    }

    const restartButton = doc.getElementById("appMenu-restart-button");
    if (
      restartButton &&
      !restartButton.hasAttribute("data-restart-handler-attached")
    ) {
      restartButton.addEventListener("command", () => this.restartBrowser(win));
      restartButton.setAttribute("data-restart-handler-attached", "true");
    }
  },

  onContentContextMenuShowing(event) {
    if (event.target.id != "contentAreaContextMenu") {
      return;
    }
    const win = event.target.documentGlobal;
    const doc = win.document;
    const contextMenu = win.gContextMenu;
    if (!contextMenu) {
      return;
    }

    let bgMenu = doc.getElementById("context-bg-tab-autoload");
    let bgPopup = doc.getElementById("context-bg-tab-autoload-popup");
    if (!bgMenu) {
      bgMenu = doc.createXULElement("menu");
      bgMenu.id = "context-bg-tab-autoload";
      bgMenu.hidden = true;
      bgPopup = doc.createXULElement("menupopup");
      bgPopup.id = "context-bg-tab-autoload-popup";
      bgMenu.appendChild(bgPopup);
      event.target.appendChild(bgMenu);
    }

    const onLink = Boolean(contextMenu.onLink && contextMenu.linkURL);
    const targetUrl = onLink
      ? contextMenu.linkURL
      : win.gBrowser?.selectedBrowser?.currentURI?.spec || "";

    const showOnPage =
      !onLink &&
      !contextMenu.onTextInput &&
      !contextMenu.isTextSelected &&
      !contextMenu.onImage &&
      !contextMenu.onVideo &&
      !contextMenu.onAudio;

    if (!onLink && !showOnPage) {
      bgMenu.hidden = true;
      return;
    }

    const anchor = onLink
      ? doc.getElementById("context-sep-open")
      : doc.getElementById("context-savepage")?.nextSibling ||
        doc.getElementById("context-sep-viewbgimage");
    if (anchor && anchor.parentNode === event.target) {
      event.target.insertBefore(bgMenu, anchor);
    }

    const selectedTab = win.gBrowser?.selectedTab;
    const currentPageUrl = win.gBrowser?.selectedBrowser?.currentURI?.spec || "";
    const openerUrl = onLink
      ? currentPageUrl || null
      : selectedTab?._deferralOpenerURI ||
        selectedTab?.openerTab?.linkedBrowser?.currentURI?.spec ||
        null;
    const l10n = new Localization(["browser/tab-controls.ftl"], true);
    lazy.BackgroundTabDeferral.populateContextSubmenu({
      doc,
      menu: bgMenu,
      popup: bgPopup,
      target: targetUrl,
      opener: openerUrl,
      isPrivate:
        lazy.PrivateBrowsingUtils.isWindowPrivate(win) ||
        Boolean(selectedTab?.hasAttribute("waterfox-private-tab")),
      l10n,
    });
  },

  async changeIsolation(win, leave) {
    const l10n = new Localization(["browser/tab-controls.ftl"], true);
    const title = l10n.formatValueSync("tab-isolation-prompt-title");
    const linked = win.TabContextMenu.contextTabs.some(tab =>
      [tab, ...win.gBrowser.TreeTabsService.getDescendants(tab)].some(entry =>
        lazy.LinkedTabs.isLinked(entry)
      )
    );
    const prompt = `tab-isolation-${leave ? "leave" : "enter"}${linked ? "-linked" : ""}-prompt`;
    if (
      !Services.prompt.confirm(
        win,
        title,
        l10n.formatValueSync(prompt)
      )
    ) {
      return;
    }
    try {
      await lazy.TabIsolation[leave ? "leaveIsolation" : "isolateTabs"](
        win.TabContextMenu.contextTabs
      );
    } catch (error) {
      Cu.reportError(error);
      Services.prompt.alert(
        win,
        title,
        l10n.formatValueSync("tab-isolation-failed", {
          reason: error.message,
        })
      );
    }
  },

  setCustomTitle(tab, title) {
    title = title.trim();
    const browser = tab.documentGlobal.gBrowser;
    if (title && !INVISIBLE_TITLE_RE.test(title)) {
      tab.setAttribute("waterfox-custom-title", title);
      browser.setTabTitle(tab);
    } else {
      tab.removeAttribute("waterfox-custom-title");
      delete tab._labelIsInitialTitle;
      let restoredPendingTitle = false;
      if (
        tab.hasAttribute("pending") &&
        tab.linkedPanel &&
        !lazy.LinkedTabs.isAlias(tab)
      ) {
        try {
          const tabData = JSON.parse(lazy.SessionStore.getTabState(tab));
          const activeIndex = Math.max(
            0,
            Math.min(
              (tabData.entries?.length || 1) - 1,
              (tabData.index || tabData.entries?.length || 1) - 1
            )
          );
          const entry = tabData.entries?.[activeIndex];
          if (entry) {
            if (entry.title && entry.title != entry.url) {
              browser.setInitialTabTitle(tab, entry.title, {
                isContentTitle: true,
              });
            } else if (entry.url) {
              browser.setInitialTabTitle(tab, entry.url);
            }
            restoredPendingTitle = !!(entry.title || entry.url);
          }
        } catch (_e) {}
      }
      if (!restoredPendingTitle) {
        browser.setTabTitle(tab);
      }
    }
    browser._tabAttrModified(tab, ["waterfox-custom-title"]);
    lazy.LinkedTabs.refresh(tab);
  },

  renameTab(win, tab) {
    const l10n = new Localization(["browser/tab-controls.ftl"], true);
    const name = {
      value: tab.getAttribute("waterfox-custom-title") || tab.label,
    };
    if (
      Services.prompt.prompt(
        win,
        l10n.formatValueSync("tab-controls-rename-title"),
        l10n.formatValueSync("tab-controls-rename-prompt"),
        name,
        null,
        {}
      )
    ) {
      this.setCustomTitle(tab, name.value);
    }
  },

  getWindows() {
    return lazy.BrowserWindowTracker.orderedWindows.filter(
      win =>
        !win.closed &&
        win.gBrowser &&
        win.toolbar.visible &&
        !win.document.documentElement.hasAttribute("taskbartab")
    );
  },

  canMoveToWindow(source, target) {
    return (
      source != target &&
      !target.closed &&
      !!target.gBrowser &&
      target.toolbar.visible &&
      source.gFissionBrowser == target.gFissionBrowser &&
      lazy.PrivateBrowsingUtils.isWindowPrivate(source) ==
        lazy.PrivateBrowsingUtils.isWindowPrivate(target)
    );
  },

  hasMoveTarget(source) {
    return this.getWindows().some(target =>
      this.canMoveToWindow(source, target)
    );
  },

  populateWindowMenu(win, popup) {
    for (const item of popup.querySelectorAll(".tab-move-window")) {
      item.remove();
    }
    const separator = win.document.getElementById("moveTabToWindowSeparator");
    const windows = this.getWindows();
    separator.hidden = !windows.length;
    const l10n = new Localization(["browser/tab-controls.ftl"], true);
    for (const target of windows) {
      const item = win.document.createXULElement("menuitem");
      item.classList.add("tab-move-window");
      const windowId = target.docShell.outerWindowID;
      item.setAttribute("data-window-id", windowId);
      item.setAttribute(
        "label",
        l10n.formatValueSync("tab-controls-window", {
          windowId: String(windowId),
          tabCount: target.gBrowser.tabs.length,
          title: target.gBrowser.selectedTab.label,
        })
      );
      item.disabled =
        !this.canMoveToWindow(win, target) ||
        win.TabContextMenu.contextTabs.some(tab =>
          tab.hasAttribute("customizemode")
        );
      if (item.disabled) {
        const reason =
          target == win
            ? "current"
            : lazy.PrivateBrowsingUtils.isWindowPrivate(win) !=
                lazy.PrivateBrowsingUtils.isWindowPrivate(target)
              ? "private"
              : "unavailable";
        item.setAttribute(
          "tooltiptext",
          l10n.formatValueSync(`tab-controls-window-${reason}`)
        );
      }
      item.addEventListener("command", () => {
        this.moveTabsToWindow(win, target, win.TabContextMenu.contextTabs, {
          reportErrors: true,
        });
      });
      popup.insertBefore(item, win.document.getElementById("moveTabSeparator"));
    }
  },

  moveTabsToWindow(source, target, contextTabs, { reportErrors = false } = {}) {
    if (!this.canMoveToWindow(source, target)) {
      return new Map();
    }
    const from = source.gBrowser;
    const to = target.gBrowser;
    const tree = from.TreeTabsService;
    const moving = new Set();
    const collect = tab => {
      if (
        moving.has(tab) ||
        !tab?.isConnected ||
        tab.closing ||
        tab.documentGlobal != source
      ) {
        return;
      }
      moving.add(tab);
      if (tree.enabled) {
        tree.getDescendants(tab).forEach(collect);
      }
      tab.splitview?.tabs.forEach(collect);
    };
    contextTabs.forEach(collect);
    const tabs = from.tabs.filter(tab => moving.has(tab));
    if (!tabs.length || tabs.some(tab => tab.hasAttribute("customizemode"))) {
      return new Map();
    }
    const roots = tabs.filter(tab => !moving.has(tree.getParent(tab)));
    const snapshots = tree.enabled
      ? roots.map(tab => tree.snapshotSubtree(tab))
      : [];
    const survivors = new Map(
      from.tabs.filter(tab => !moving.has(tab)).map(tab => [tab, tab])
    );
    const existingRoots = tree.getRootTabs(target);
    const existingPinnedRoots = existingRoots.filter(tab => tab.pinned).length;
    const existingTotalRoots = existingRoots.length;
    const movedPinnedRoots = snapshots.filter(
      (_, idx) => roots[idx]?.pinned
    ).length;
    const selected = moving.has(from.selectedTab) ? from.selectedTab : tabs[0];
    const elements = [...new Set(tabs.map(tab => tab.splitview ?? tab))];
    const selectedElement = selected.splitview ?? selected;
    const adopted = new Map();
    const errors = [];
    const attempt = callback => {
      try {
        return callback();
      } catch (error) {
        errors.push(error);
        return null;
      }
    };
    // Keep the selected source browser alive until the other transfers finish.
    const transferOrder = elements.filter(
      element => element != selectedElement
    );
    transferOrder.push(selectedElement);
    for (const element of transferOrder) {
      const split = from.isSplitViewWrapper(element);
      const splitId = split ? element.splitViewId : null;
      const oldTabs = split ? [...element.tabs] : [element];
      const newTabs = [];
      try {
        for (const tab of oldTabs) {
          if (split) {
            tab.removedByAdoption = true;
          }
          try {
            attempt(() => {
              const newTab = to.adoptTab(tab, {
                tabIndex: tab.pinned ? to.pinnedTabCount : to.tabs.length,
              });
              if (!newTab) {
                throw new Error(
                  "The destination window could not adopt a tab."
                );
              }
              adopted.set(tab, newTab);
              newTabs.push(newTab);
              if (split) {
                newTab.addedByAdoption = true;
              }
            });
          } finally {
            if (split) {
              delete tab.removedByAdoption;
            }
          }
        }
        if (split && newTabs.length == oldTabs.length) {
          attempt(() =>
            to.addTabSplitView(newTabs, {
              id: splitId,
              insertBefore: newTabs[0],
            })
          );
        }
      } finally {
        for (const tab of newTabs) {
          delete tab.addedByAdoption;
        }
      }
    }
    const positioned = new Set();
    for (const tab of tabs) {
      const newTab = adopted.get(tab);
      const element = newTab?.splitview ?? newTab;
      if (!element || positioned.has(element)) {
        continue;
      }
      positioned.add(element);
      attempt(() =>
        to.moveTabTo(element, {
          tabIndex: newTab.pinned ? to.pinnedTabCount - 1 : to.tabs.length - 1,
          forceUngrouped: true,
        })
      );
    }
    let pinnedOffset = 0;
    let unpinnedOffset = 0;
    for (let index = 0; index < snapshots.length; index++) {
      const snapshot = snapshots[index];
      const siblingIndex = roots[index]?.pinned
        ? existingPinnedRoots + pinnedOffset++
        : existingTotalRoots + movedPinnedRoots + unpinnedOffset++;
      attempt(() =>
        tree.restoreSubtreeSnapshot(
          {
            ...snapshot,
            insertBefore: null,
            insertAfter: null,
            siblingIndex,
          },
          adopted
        )
      );
      if (!source.closed) {
        const remaining = new Map(survivors);
        tabs
          .filter(tab => !adopted.has(tab))
          .forEach(tab => remaining.set(tab, tab));
        attempt(() => tree.restoreSubtreeSnapshot(snapshot, remaining));
      }
    }
    if (adopted.has(selected)) {
      attempt(() => {
        to.selectedTab = adopted.get(selected);
      });
    }
    const finish = tree.enabled
      ? "completeExternalRestore"
      : "deferExternalRestore";
    attempt(() => to.TreeTabsStore[finish](target));
    if (!source.closed) {
      attempt(() => from.TreeTabsStore[finish](source));
    }
    if (errors.length) {
      errors.forEach(error => Cu.reportError(error));
      if (reportErrors) {
        const l10n = new Localization(["browser/tab-controls.ftl"], true);
        Services.prompt.alert(
          source.closed ? target : source,
          l10n.formatValueSync("tab-controls-move-failed-title"),
          l10n.formatValueSync("tab-controls-move-failed")
        );
      }
    }
    return adopted;
  },

  copyTabUrl(win, url) {
    const clipboard = Cc["@mozilla.org/widget/clipboardhelper;1"].getService(
      Ci.nsIClipboardHelper
    );
    if (Services.prefs.getBoolPref(ACTIVETAB_PREF, false)) {
      url = win.gBrowser.currentURI.spec;
    }
    clipboard.copyString(url);
  },

  copyAllTabUrls(win) {
    const clipboard = Cc["@mozilla.org/widget/clipboardhelper;1"].getService(
      Ci.nsIClipboardHelper
    );
    const urls = win.gBrowser.tabs
      .map(tab => win.gBrowser.getTabContentBrowser(tab).currentURI.spec)
      .filter(spec => !/^about:/i.test(spec));
    clipboard.copyString(urls.join("\n").trim());
  },

  _initNewTabFocus(win) {
    win.gBrowser.tabContainer.addEventListener("TabOpen", event => {
      const tab = event.target;
      const browser = win.gBrowser.getBrowserForTab(tab);
      const url = this._customNewTabURL;
      if (
        url &&
        url === win.BROWSER_NEW_TAB_URL &&
        (!tab._policyInitialURL || tab._policyInitialURL === url)
      ) {
        const state = win.gURLBar.getBrowserState(browser);
        if (state.urlbarFocused) {
          state.customNewTabURL = url;
          state.selection ??= {
            start: 0,
            end: Number.MAX_SAFE_INTEGER,
            shouldUntrim: false,
            fromCustomNewTab: true,
          };
        }
      }
      browser.addEventListener(
        "load",
        () => {
          win.setTimeout(() => {
            if (!win.gURLBar?.focused) {
              browser.contentWindow?.focus();
            }
          }, 0);
        },
        { once: true }
      );
    });
  },

  _initCopyShortcut(win) {
    win.document.addEventListener(
      "keydown",
      event => {
        if (!Services.prefs.getBoolPref(SHORTCUT_PREF, true)) {
          return;
        }
        const accel =
          AppConstants.platform == "macosx" ? event.metaKey : event.ctrlKey;
        if (
          !accel ||
          !event.shiftKey ||
          (event.key?.toLowerCase() != "u" && event.code != "KeyU")
        ) {
          return;
        }
        const url = win.gBrowser.currentURI?.spec;
        if (!url) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        this.copyTabUrl(win, url);
        this._showCopyNotification(win, url);
      },
      true
    );
  },

  async _showCopyNotification(win, url) {
    try {
      const l10n = new Localization(["browser/waterfox/tabs.ftl"], true);
      const title = l10n.formatValueSync("waterfox-copy-url-notification");
      const text = url.length > 50 ? url.substring(0, 47) + "..." : url;
      Cc["@mozilla.org/alerts-service;1"]
        .getService(Ci.nsIAlertsService)
        .showAlertNotification(
          null,
          title,
          text,
          false,
          "",
          null,
          "tabfeatures-copyurl"
        );
    } catch (_e) {}
  },

  async restartBrowser(win) {
    if (Services.prefs.getBoolPref(CONFIRM_PREF, true)) {
      const l10n = new Localization([
        "branding/brand.ftl",
        "browser/waterfox/tabs.ftl",
      ]);
      const [title, question] = (
        await l10n.formatMessages([
          { id: "restart-prompt-title" },
          { id: "restart-prompt-question" },
        ])
      ).map(message => message.value);
      if (!Services.prompt.confirm(win, title, question)) {
        return;
      }
    }

    if (Services.prefs.getBoolPref(PURGECACHE_PREF, false)) {
      Services.appinfo.invalidateCachesOnRestart();
    }
    Services.startup.quit(
      Services.startup.eRestart | Services.startup.eAttemptQuit
    );
  },
};
