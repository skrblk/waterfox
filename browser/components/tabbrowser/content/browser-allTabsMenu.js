/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

ChromeUtils.defineESModuleGetters(this, {
  BrowserUsageTelemetry: "resource:///modules/BrowserUsageTelemetry.sys.mjs",
  GroupsPanel: "moz-src:///browser/components/tabbrowser/GroupsList.sys.mjs",
  NimbusFeatures: "resource://nimbus/ExperimentAPI.sys.mjs",
  TabsPanel: "moz-src:///browser/components/tabbrowser/TabsList.sys.mjs",
  UrlbarShared: "chrome://browser/content/urlbar/UrlbarShared.mjs",
});

var gTabsPanel = {
  kElements: {
    allTabsButton: "alltabs-button",
    allTabsView: "allTabsMenu-allTabsView",
    allTabsViewTabs: "allTabsMenu-allTabsView-tabs",
    dropIndicator: "allTabsMenu-dropIndicator",
    containerTabsView: "allTabsMenu-containerTabsView",
    hiddenTabsButton: "allTabsMenu-hiddenTabsButton",
    hiddenTabsView: "allTabsMenu-hiddenTabsView",
    hiddenTabsViewTabs: "allTabsMenu-hiddenTabsView-tabs",
    hiddenAudioTabs: "allTabsMenu-allTabsView-hiddenAudio-tabs",
    groupsView: "allTabsMenu-groupsView",
    groupsSubView: "allTabsMenu-groupsSubView",
  },
  _initialized: false,
  _initializedElements: false,
  pinned: false,
  _allowExplicitClose: false,
  _attachedPopupGuardPanel: null,

  setPinned(nextPinned) {
    this.pinned = Boolean(nextPinned);
    for (const view of [this.allTabsView, this.groupsSubView, this.hiddenTabsView]) {
      if (!view) {
        continue;
      }
      view.toggleAttribute("data-pinned", this.pinned);
      if (this.pinned) {
        view.setAttribute("closemenu", "none");
      } else {
        view.removeAttribute("closemenu");
      }
    }
    for (const btnId of ["allTabsMenu-pinButton", "allTabsMenu-subViewPinButton"]) {
      const btn = document.getElementById(btnId);
      if (btn) {
        btn.setAttribute("aria-pressed", String(this.pinned));
        btn.toggleAttribute("checked", this.pinned);
        btn.setAttribute(
          "label",
          this.pinned ? "Pinned Open (Esc to close)" : "Pin Menu Open"
        );
        btn.setAttribute(
          "tooltiptext",
          this.pinned
            ? "Menu stays open across multiple group/tab actions (Click or press Esc to unpin)"
            : "Pin menu open to restore multiple closed groups without reopening (Middle-click header also toggles)"
        );
        btn.style.fontWeight = this.pinned ? "600" : "";
        btn.style.backgroundColor = this.pinned
          ? "color-mix(in srgb, var(--focus-outline-color, AccentColor) 18%, transparent)"
          : "";
      }
    }
  },

  _ensurePinControls(view, btnId) {
    if (!view || document.getElementById(btnId)) {
      return;
    }
    const pinBtn = document.createXULElement("toolbarbutton");
    pinBtn.id = btnId;
    pinBtn.setAttribute("class", "subviewbutton subviewbutton-iconic");
    pinBtn.setAttribute("closemenu", "none");
    pinBtn.style.listStyleImage = 'url("chrome://browser/skin/pin-12.svg")';
    pinBtn.style.MozContextProperties = "fill";
    pinBtn.style.fill = "currentColor";
    pinBtn.addEventListener("command", event => {
      event.stopPropagation();
      this.setPinned(!this.pinned);
    });
    const searchBtn = view.querySelector("#allTabsMenu-searchTabs");
    const header = view.querySelector(".panel-header");
    if (header) {
      header.append(pinBtn);
    } else if (searchBtn) {
      searchBtn.before(pinBtn);
    } else {
      view.prepend(pinBtn);
    }
    // CK3-style middle-click anywhere on the header / pin area locks/unlocks
    (header || view).addEventListener("auxclick", event => {
      if (
        event.button === 1 &&
        !event.target?.closest?.(".all-tabs-item")
      ) {
        event.preventDefault();
        event.stopPropagation();
        this.setPinned(!this.pinned);
      }
    });
    this.setPinned(this.pinned);
  },

  _attachPanelPinGuard() {
    const panel = this.allTabsView?.closest("panel");
    if (!panel || this._attachedPopupGuardPanel === panel) {
      return;
    }
    this._attachedPopupGuardPanel = panel;
    panel.addEventListener("popuphiding", event => {
      if (event.target !== panel) {
        return;
      }
      if (this.pinned && !this._allowExplicitClose) {
        event.preventDefault();
      }
    });
    panel.addEventListener("popuphidden", event => {
      if (event.target === panel) {
        this._allowExplicitClose = false;
        this.setPinned(false);
      }
    });
    panel.addEventListener(
      "keydown",
      event => {
        if (event.key === "Escape" && this.pinned) {
          this._allowExplicitClose = true;
          this.setPinned(false);
          PanelMultiView.hidePopup(panel);
        }
      },
      true
    );
  },

  _installGroupContextWorkspaceMenus() {
    const setupWorkspaceSubmenu = (popupId, menuId, isSaved) => {
      const popup = document.getElementById(popupId);
      if (!popup || document.getElementById(menuId)) {
        return;
      }
      const menu = document.createXULElement("menu");
      menu.id = menuId;
      menu.setAttribute(
        "label",
        isSaved ? "Open in Workspace" : "Move Group to Workspace"
      );
      const sub = document.createXULElement("menupopup");
      menu.append(sub);
      popup.prepend(document.createXULElement("menuseparator"));
      popup.prepend(menu);

      popup.addEventListener("popupshowing", event => {
        if (event.target !== popup) {
          return;
        }
        const wsInfo = gBrowser.TreeTabsWorkspaces?.getWorkspaces?.(window);
        const controller = gBrowser.TreeTabsWorkspaces?.getController?.(window);
        const trigger = popup.triggerNode;
        const groupId =
          trigger?.dataset?.tabGroupId ||
          trigger?.closest?.("[data-tab-group-id]")?.dataset?.tabGroupId ||
          null;
        if (!wsInfo || !controller?.enabled || !groupId) {
          menu.hidden = true;
          return;
        }
        menu.hidden = false;
        sub.replaceChildren();
        for (let idx = 0; idx < wsInfo.workspaces.length; idx++) {
          const ws = wsInfo.workspaces[idx];
          const item = document.createXULElement("menuitem");
          const wsName = ws.name || `Workspace ${idx + 1}`;
          item.setAttribute(
            "label",
            ws.active ? `${wsName} (Current)` : wsName
          );
          item.addEventListener("command", () => {
            if (isSaved) {
              const sourceType = trigger?.dataset?.closedSourceType || "saved";
              if (sourceType === "closed") {
                SessionStore.undoCloseTabGroup(window, groupId, window, {
                  select: false,
                  workspaceId: ws.id,
                });
              } else {
                SessionStore.openSavedTabGroup(groupId, window, {
                  select: false,
                  workspaceId: ws.id,
                });
              }
            } else {
              const liveGroup = gBrowser.getTabGroupById(groupId);
              if (liveGroup) {
                controller.moveGroupToWorkspace(liveGroup, ws.id, {
                  switchToTarget: false,
                });
              }
            }
          });
          sub.append(item);
        }
        sub.append(document.createXULElement("menuseparator"));
        const createItem = document.createXULElement("menuitem");
        createItem.setAttribute("label", "+ New Workspace");
        createItem.addEventListener("command", async () => {
          if (isSaved) {
            const newId = await controller.createWithTabs([], {
              switchToTarget: false,
            });
            const wsTarget = newId || controller.state.workspaces.at(-1)?.id;
            const sourceType = trigger?.dataset?.closedSourceType || "saved";
            if (sourceType === "closed") {
              SessionStore.undoCloseTabGroup(window, groupId, window, {
                select: false,
                workspaceId: wsTarget,
              });
            } else {
              SessionStore.openSavedTabGroup(groupId, window, {
                select: false,
                workspaceId: wsTarget,
              });
            }
          } else {
            const liveGroup = gBrowser.getTabGroupById(groupId);
            if (liveGroup) {
              await controller.createWithTabs(
                liveGroup.allDescendantTabs || liveGroup.tabs,
                { switchToTarget: false }
              );
            }
          }
        });
        sub.append(createItem);
      });
    };

    setupWorkspaceSubmenu(
      "saved-tab-group-context-menu",
      "saved-tab-group-context-open-in-workspace",
      true
    );
    setupWorkspaceSubmenu(
      "open-tab-group-context-menu",
      "open-tab-group-context-move-to-workspace",
      false
    );
  },

  initElements() {
    if (this._initializedElements) {
      return;
    }
    let template = document.getElementById("allTabsMenu-container");
    template.replaceWith(template.content);

    for (let [name, id] of Object.entries(this.kElements)) {
      this[name] = document.getElementById(id);
    }
    this._initializedElements = true;
  },

  hasHiddenTabsExcludingFxView() {
    // Exclude Firefox View, see Bug 1880138.
    return gBrowser.tabs.some(
      tab => tab.hidden && tab != FirefoxViewHandler.tab
    );
  },

  init() {
    if (this._initialized) {
      return;
    }

    this.initElements();

    this.hiddenAudioTabsPopup = new TabsPanel({
      view: this.allTabsView,
      containerNode: this.hiddenAudioTabs,
      filterFn: tab => tab.soundPlaying,
      onlyHiddenTabs: true,
    });
    this.allTabsPanel = new TabsPanel({
      view: this.allTabsView,
      containerNode: this.allTabsViewTabs,
      filterFn: tab => !tab.hidden,
      dropIndicator: this.dropIndicator,
      onlyHiddenTabs: false,
    });
    this.groupsPanel = new GroupsPanel({
      view: this.allTabsView,
      containerNode: this.groupsView,
    });
    this.showAllGroupsPanel = new GroupsPanel({
      view: this.groupsSubView,
      containerNode: document.getElementById("allTabsMenu-groupsSubView-body"),
      showAll: true,
    });

    this.allTabsView.addEventListener("ViewShowing", () => {
      PanelUI._ensureShortcutsShown(this.allTabsView);
      this._ensurePinControls(this.allTabsView, "allTabsMenu-pinButton");
      this._installGroupContextWorkspaceMenus();
      this._attachPanelPinGuard();

      let containersEnabled =
        Services.prefs.getBoolPref("privacy.userContext.enabled") &&
        !PrivateBrowsingUtils.isWindowPrivate(window);
      document.getElementById("allTabsMenu-containerTabsButton").hidden =
        !containersEnabled;

      const hasHiddenTabs = this.hasHiddenTabsExcludingFxView();
      document.getElementById("allTabsMenu-hiddenTabsButton").hidden =
        !hasHiddenTabs;
      document.getElementById("allTabsMenu-hiddenTabsSeparator").hidden =
        !hasHiddenTabs;

      let closeDuplicateTabsItem = document.getElementById(
        "allTabsMenu-closeDuplicateTabs"
      );
      closeDuplicateTabsItem.disabled =
        !gBrowser.getAllDuplicateTabsToClose().length;

      let syncedTabs = document.getElementById("allTabsMenu-syncedTabs");
      syncedTabs.hidden =
        !PlacesUIUtils.shouldShowTabsFromOtherComputersMenuitem();
    });

    this.allTabsView.addEventListener("ViewShown", () =>
      this.allTabsView
        .querySelector(".all-tabs-item[selected]")
        ?.scrollIntoView({ block: "center" })
    );

    this.allTabsView.addEventListener("command", event => {
      let { target } = event;
      let { PanelUI } = target.documentGlobal;
      switch (target.id) {
        case "allTabsMenu-searchTabs":
          Glean.browserUiInteraction.listAllTabsAction.search_tabs.add(1);
          this.searchTabs();
          break;
        case "allTabsMenu-closeDuplicateTabs":
          Glean.browserUiInteraction.listAllTabsAction.close_all_duplicates.add(
            1
          );
          gBrowser.removeAllDuplicateTabs();
          break;
        case "allTabsMenu-containerTabsButton":
          PanelUI.showSubView(this.kElements.containerTabsView, target);
          break;
        case "allTabsMenu-hiddenTabsButton":
          PanelUI.showSubView(this.kElements.hiddenTabsView, target);
          break;
        case "allTabsMenu-syncedTabs":
          Glean.browserUiInteraction.listAllTabsAction.tabs_from_devices.add(1);
          SidebarController.show("viewTabsSidebar");
          break;
        case "allTabsMenu-groupsViewShowMore":
          PanelUI.showSubView(this.kElements.groupsSubView, target);
          break;
      }
    });

    let containerTabsMenuSeparator =
      this.containerTabsView.querySelector("toolbarseparator");
    this.containerTabsView.addEventListener("ViewShowing", e => {
      let elements = [];
      let frag = document.createDocumentFragment();

      ContextualIdentityService.getPublicIdentities().forEach(identity => {
        let menuitem = document.createXULElement("toolbarbutton");
        menuitem.setAttribute("class", "subviewbutton subviewbutton-iconic");
        if (identity.name) {
          menuitem.setAttribute("label", identity.name);
        } else {
          document.l10n.setAttributes(menuitem, identity.l10nId);
        }
        // The styles depend on this.
        menuitem.setAttribute("usercontextid", identity.userContextId);
        // The command handler depends on this.
        menuitem.setAttribute("data-usercontextid", identity.userContextId);
        menuitem.classList.add("identity-icon-" + identity.icon);
        menuitem.classList.add("identity-color-" + identity.color);

        menuitem.setAttribute("command", "Browser:NewUserContextTab");

        frag.appendChild(menuitem);
        elements.push(menuitem);
      });

      e.target.addEventListener(
        "ViewHiding",
        () => {
          for (let element of elements) {
            element.remove();
          }
        },
        { once: true }
      );
      containerTabsMenuSeparator.parentNode.insertBefore(
        frag,
        containerTabsMenuSeparator
      );
    });

    this.hiddenTabsPopup = new TabsPanel({
      view: this.hiddenTabsView,
      containerNode: this.hiddenTabsViewTabs,
      filterFn: tab => tab != FirefoxViewHandler.tab,
      onlyHiddenTabs: true,
    });

    this.groupsSubView?.addEventListener("ViewShown", () => {
      this._ensurePinControls(
        this.groupsSubView,
        "allTabsMenu-subViewPinButton"
      );
      this._attachPanelPinGuard();
    });

    this._initialized = true;
  },

  get canOpen() {
    this.initElements();
    return isElementVisible(this.allTabsButton);
  },

  showAllTabsPanel(event, entrypoint = "unknown") {
    // Note that event may be null.

    // Only space and enter should open the popup, ignore other keypresses:
    if (event?.type == "keypress" && event.key != "Enter" && event.key != " ") {
      return;
    }
    this.init();
    const existingPanel = this.allTabsView?.closest("panel");
    if (
      this.pinned &&
      existingPanel &&
      (existingPanel.state === "open" || existingPanel.state === "showing")
    ) {
      this._allowExplicitClose = true;
      this.setPinned(false);
      PanelMultiView.hidePopup(existingPanel);
      return;
    }
    if (this.canOpen) {
      Glean.browserUiInteraction.allTabsPanelEntrypoint[entrypoint].add(1);
      BrowserUsageTelemetry.recordInteractionEvent(
        entrypoint,
        "all-tabs-panel-entrypoint"
      );
      PanelUI.showSubView(
        this.kElements.allTabsView,
        this.allTabsButton,
        event
      );
    }
  },

  hideAllTabsPanel() {
    let panel = this.allTabsView?.closest("panel");
    if (panel) {
      this._allowExplicitClose = true;
      this.setPinned(false);
      PanelMultiView.hidePopup(panel);
    }
  },

  showHiddenTabsPanel(event, entrypoint = "unknown") {
    this.init();
    if (!this.canOpen) {
      return;
    }
    this.allTabsView.addEventListener(
      "ViewShown",
      () => {
        PanelUI.showSubView(
          this.kElements.hiddenTabsView,
          this.hiddenTabsButton
        );
      },
      { once: true }
    );
    this.showAllTabsPanel(event, entrypoint);
  },

  searchTabs() {
    gURLBar.search(UrlbarShared.RESTRICT_TOKENS.OPENPAGE, {
      searchModeEntry: "tabmenu",
    });
  },
};
