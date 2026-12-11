/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { PrivateBrowsingUtils } from "resource://gre/modules/PrivateBrowsingUtils.sys.mjs";
import { TabMetrics } from "moz-src:///browser/components/tabbrowser/TabMetrics.sys.mjs";

const MAX_INITIAL_ITEMS = 5;

export class GroupsPanel {
  constructor({ view, containerNode, showAll = false }) {
    this.view = view;
    this.#showAll = showAll;
    this.containerNode = containerNode;
    this.win = containerNode.documentGlobal;
    this.doc = containerNode.ownerDocument;
    this.panelMultiView = null;
    this.view.addEventListener("ViewShowing", this);
  }

  handleEvent(event) {
    switch (event.type) {
      case "ViewShowing":
        if (event.target == this.view) {
          this.panelMultiView = this.view.panelMultiView;
          this.#populate();
          this.#addObservers();
          this.win.addEventListener("unload", this);
        }
        break;
      case "PanelMultiViewHidden":
        if (this.panelMultiView == event.target) {
          this.#cleanup();
          this.#removeObservers();
          this.panelMultiView = null;
        }
        break;
      case "TabGroupCreate":
      case "TabGroupRemoved":
      case "TabGroupUpdate":
        this.#refreshInPlace();
        break;
      case "unload":
        if (this.panelMultiView) {
          this.#removeObservers();
        }
        break;
      case "command":
        this.#handleCommand(event);
        break;
      case "auxclick":
        this.#handleAuxClick(event);
        break;
    }
  }

  #addObservers() {
    Services.obs.addObserver(this, "sessionstore-closed-objects-changed");
    Services.obs.addObserver(this, "sessionstore-saved-tab-groups-changed");
    Services.obs.addObserver(this, "browser-tabgroup-removed-from-dom");
    this.win.addEventListener("TabGroupCreate", this);
    this.win.addEventListener("TabGroupRemoved", this);
    this.win.addEventListener("TabGroupUpdate", this);
  }

  #removeObservers() {
    Services.obs.removeObserver(this, "sessionstore-closed-objects-changed");
    Services.obs.removeObserver(this, "sessionstore-saved-tab-groups-changed");
    Services.obs.removeObserver(this, "browser-tabgroup-removed-from-dom");
    this.win.removeEventListener("TabGroupCreate", this);
    this.win.removeEventListener("TabGroupRemoved", this);
    this.win.removeEventListener("TabGroupUpdate", this);
  }

  observe(aSubject, aTopic) {
    switch (aTopic) {
      case "sessionstore-closed-objects-changed":
      case "sessionstore-saved-tab-groups-changed":
      case "browser-tabgroup-removed-from-dom":
        this.#refreshInPlace();
        break;
    }
  }

  #refreshInPlace() {
    const scrollBox = this.view?.querySelector(".panel-subview-body");
    const prevScroll = scrollBox ? scrollBox.scrollTop : 0;
    this.#cleanup();
    this.#populate();
    if (scrollBox) {
      scrollBox.scrollTop = prevScroll;
    }
  }

  #restoreGroupById(tabGroupId, sourceType = "saved", workspaceId = null) {
    if (sourceType === "closed") {
      this.win.SessionStore.undoCloseTabGroup(
        this.win,
        tabGroupId,
        this.win,
        { select: false, workspaceId }
      );
    } else {
      this.win.SessionStore.openSavedTabGroup(tabGroupId, this.win, {
        source: TabMetrics.METRIC_SOURCE.TAB_OVERFLOW_MENU,
        select: false,
        workspaceId,
      });
    }
    this.#refreshInPlace();
  }

  #openWorkspacePickerForClosedGroup(anchor, tabGroupId, sourceType) {
    const wsModule = this.win.gBrowser?.TreeTabsWorkspaces;
    const controller = wsModule?.getController?.(this.win);
    const wsInfo = wsModule?.getWorkspaces?.(this.win);
    if (!controller?.enabled || !wsInfo) {
      return;
    }
    const popup = this.doc.createXULElement("menupopup");
    popup.setAttribute("closemenu", "none");
    wsInfo.workspaces.forEach((ws, idx) => {
      const item = this.doc.createXULElement("menuitem");
      item.setAttribute("closemenu", "none");
      const labelText = ws.name || `Workspace ${idx + 1}`;
      item.setAttribute(
        "label",
        ws.active ? `Open in ${labelText} (Current)` : `Open in ${labelText}`
      );
      item.addEventListener("command", event => {
        event.stopPropagation();
        this.#restoreGroupById(tabGroupId, sourceType, ws.id);
      });
      popup.append(item);
    });
    popup.append(this.doc.createXULElement("menuseparator"));
    const newWsItem = this.doc.createXULElement("menuitem");
    newWsItem.setAttribute("closemenu", "none");
    newWsItem.setAttribute("label", "Open in + New Workspace");
    newWsItem.addEventListener("command", async event => {
      event.stopPropagation();
      const newId = await controller.createWithTabs([], {
        switchToTarget: false,
      });
      const targetId = newId || controller.state.workspaces.at(-1)?.id || null;
      this.#restoreGroupById(tabGroupId, sourceType, targetId);
    });
    popup.append(newWsItem);
    popup.addEventListener("popuphidden", () => popup.remove(), { once: true });
    this.doc.getElementById("mainPopupSet").append(popup);
    popup.openPopup(anchor, "after_end");
  }

  #handleAuxClick(event) {
    if (event.button !== 1) {
      return;
    }
    const btn = event.target?.closest?.("[data-tab-group-id]");
    if (!btn) {
      return;
    }
    const { tabGroupId, command, closedSourceType } = btn.dataset;
    if (command === "allTabsGroupView_restoreGroup") {
      event.preventDefault();
      event.stopPropagation();
      this.#restoreGroupById(tabGroupId, closedSourceType || "saved", null);
    }
  }

  #handleCommand(event) {
    let { tabGroupId, command, closedSourceType } = event.target.dataset;

    switch (command) {
      case "allTabsGroupView_selectGroup": {
        let group = this.win.gBrowser.getTabGroupById(tabGroupId);
        if (group) {
          group.select();
          group.documentGlobal.focus();
        }
        break;
      }

      case "allTabsGroupView_restoreGroup":
        this.#restoreGroupById(tabGroupId, closedSourceType || "saved", null);
        break;

      case "allTabsGroupView_restoreGroupInWorkspace":
        event.stopPropagation();
        this.#openWorkspacePickerForClosedGroup(
          event.target,
          tabGroupId,
          closedSourceType || "saved"
        );
        break;
    }
  }

  #setupListeners() {
    this.view.addEventListener("command", this);
    this.view.addEventListener("auxclick", this);
    this.panelMultiView.addEventListener("PanelMultiViewHidden", this);
  }

  #cleanup() {
    this.containerNode.innerHTML = "";
    this.view.removeEventListener("command", this);
    this.view.removeEventListener("auxclick", this);
  }

  #showAll;
  #populate() {
    let fragment = this.doc.createDocumentFragment();

    let openGroups = this.win.gBrowser.getAllTabGroups({
      sortByLastSeenActive: true,
    });
    let savedGroups = [];
    if (!PrivateBrowsingUtils.isWindowPrivate(this.win)) {
      const saved = (this.win.SessionStore.savedGroups || []).map(g => ({
        ...g,
        _closedSourceType: "saved",
      }));
      const seenIds = new Set([
        ...openGroups.map(g => g.id),
        ...saved.map(g => g.id),
      ]);
      const closed = (
        this.win.SessionStore.getClosedTabGroups?.({
          sourceWindow: this.win,
        }) || []
      )
        .filter(g => g && !seenIds.has(g.id))
        .map(g => ({ ...g, _closedSourceType: "closed" }));
      savedGroups = [...saved, ...closed].toSorted(
        (group1, group2) => (group2.closedAt || 0) - (group1.closedAt || 0)
      );
    }

    let totalItemCount = savedGroups.length + openGroups.length;
    if (totalItemCount && !this.#showAll) {
      let header = this.doc.createElement("h2");
      header.setAttribute("class", "subview-subheader");
      this.doc.l10n.setAttributes(
        header,
        "all-tabs-menu-recent-tab-groups-header"
      );
      fragment.appendChild(header);
    }

    let addShowAllButton = !this.#showAll && totalItemCount > MAX_INITIAL_ITEMS;
    let itemCount = addShowAllButton ? 1 : 0;
    for (let groupData of openGroups) {
      if (itemCount >= MAX_INITIAL_ITEMS && !this.#showAll) {
        break;
      }
      itemCount++;
      let row = this.#createRow(groupData);
      fragment.appendChild(row);
    }

    for (let groupData of savedGroups) {
      if (itemCount >= MAX_INITIAL_ITEMS && !this.#showAll) {
        break;
      }
      itemCount++;
      let row = this.#createRow(groupData, { isOpen: false });
      fragment.appendChild(row);
    }

    if (addShowAllButton) {
      let button = this.doc.createXULElement("toolbarbutton");
      button.setAttribute("id", "allTabsMenu-groupsViewShowMore");
      button.setAttribute("class", "subviewbutton subviewbutton-nav");
      button.setAttribute("closemenu", "none");
      button.setAttribute("flex", "1");
      this.doc.l10n.setAttributes(button, "all-tabs-menu-tab-groups-show-all");
      fragment.appendChild(button);
    }

    this.containerNode.replaceChildren(fragment);
    this.#setupListeners();
  }

  /**
   * @param {TabGroupStateData} group
   * @param {object} [options]
   * @param {boolean} [options.isOpen]
   *   Set to true if the group is currently open, and false if it's saved
   * @returns {XULElement}
   */
  #createRow(group, { isOpen = true } = {}) {
    let { doc } = this;
    let row = doc.createXULElement("toolbaritem");
    row.setAttribute("class", "all-tabs-item all-tabs-group-item");

    row.style.setProperty(
      "--tab-group-color",
      `var(--tab-group-color-${group.color})`
    );
    row.style.setProperty(
      "--tab-group-color-invert",
      `var(--tab-group-color-${group.color}-invert)`
    );
    row.style.setProperty(
      "--tab-group-color-pale",
      `var(--tab-group-color-${group.color}-pale)`
    );
    row.style.setProperty(
      "--tab-group-background-color",
      `var(--tab-group-${group.color})`
    );
    let button = doc.createXULElement("toolbarbutton");
    button.setAttribute(
      "class",
      "all-tabs-button subviewbutton subviewbutton-iconic all-tabs-group-action-button tab-group-icon"
    );
    button.dataset.tabGroupId = group.id;
    const isPinned = this.view?.hasAttribute("data-pinned");
    if (isPinned) {
      button.setAttribute("closemenu", "none");
    }
    button.addEventListener(
      "click",
      event => {
        if (event.ctrlKey || event.metaKey || event.shiftKey) {
          button.setAttribute("closemenu", "none");
        } else if (!this.view?.hasAttribute("data-pinned")) {
          button.removeAttribute("closemenu");
        }
      },
      true
    );
    if (!isOpen) {
      button.classList.add(
        "all-tabs-group-saved-group",
        "tab-group-icon-closed"
      );
      button.dataset.command = "allTabsGroupView_restoreGroup";
      button.dataset.closedSourceType = group._closedSourceType || "saved";
      button.setAttribute("context", "saved-tab-group-context-menu");
    } else {
      button.dataset.command = "allTabsGroupView_selectGroup";
      button.setAttribute("context", "open-tab-group-context-menu");
    }
    button.setAttribute("flex", "1");
    button.setAttribute("crop", "end");

    const wsInfo =
      isOpen && group.documentGlobal === this.win
        ? this.win.gBrowser?.TreeTabsWorkspaces?.getWorkspaces?.(this.win)
        : null;
    let wsBadge = "";
    if (wsInfo && wsInfo.workspaces.length > 1) {
      const controller = this.win.gBrowser.TreeTabsWorkspaces.getController(
        this.win
      );
      const allTabs = (group.allDescendantTabs || group.tabs || []).filter(
        t => !t.pinned && !t.closing
      );
      const gid = allTabs.length
        ? controller?.membership(allTabs[0])
        : group.workspaceId;
      const wsIndex = wsInfo.workspaces.findIndex(w => w.id === gid);
      if (wsIndex >= 0 && !wsInfo.workspaces[wsIndex].active) {
        wsBadge = ` [${wsInfo.workspaces[wsIndex].name || `WS ${wsIndex + 1}`}]`;
      }
    }

    let setName = tabGroupName => {
      const fullLabel = `${tabGroupName}${wsBadge}`;
      if (group.saved) {
        doc.l10n.setAttributes(button, "tabbrowser-manager-closed-tab-group", {
          tabGroupName: fullLabel,
        });
      } else {
        button.setAttribute("label", fullLabel);
        button.setAttribute("tooltiptext", fullLabel);
      }
    };

    if (group.name) {
      setName(group.name);
    } else {
      doc.l10n
        .formatValues([{ id: "tab-group-name-default" }])
        .then(([msg]) => {
          setName(msg);
        });
    }
    row.appendChild(button);

    if (!isOpen) {
      const allWs = this.win.gBrowser?.TreeTabsWorkspaces?.getWorkspaces?.(
        this.win
      );
      if (allWs && allWs.workspaces.length > 1) {
        const wsBtn = doc.createXULElement("toolbarbutton");
        wsBtn.setAttribute(
          "class",
          "subviewbutton subviewbutton-iconic all-tabs-secondary-button"
        );
        wsBtn.setAttribute("closemenu", "none");
        wsBtn.setAttribute("label", "▾");
        wsBtn.setAttribute(
          "tooltiptext",
          "Open closed group directly into a specific workspace"
        );
        wsBtn.dataset.tabGroupId = group.id;
        wsBtn.dataset.closedSourceType = group._closedSourceType || "saved";
        wsBtn.dataset.command = "allTabsGroupView_restoreGroupInWorkspace";
        row.appendChild(wsBtn);
      }
    }
    return row;
  }
}
