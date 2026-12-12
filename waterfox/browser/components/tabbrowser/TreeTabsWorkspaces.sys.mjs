/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  SessionStore: "resource:///modules/sessionstore/SessionStore.sys.mjs",
  TreeTabsService: "resource:///modules/TreeTabsService.sys.mjs",
  TreeTabsUI: "resource:///modules/TreeTabsUI.sys.mjs",
});

const PREF_ENABLED = "browser.tabs.verticalTabs.tree.enabled";
const WINDOW_KEY = "waterfox:tree-workspaces";
const TAB_KEY = "waterfox:tree-workspace-id";
const HIDDEN_BY = "waterfox-tree-workspace";
const TAB_DROP_TYPE = "application/x-moz-tabbrowser-tab";
const WORKSPACE_DROP_TYPE = "application/x-waterfox-tree-workspace";
const MAX_WORKSPACES = 1024;
const MAX_WORKSPACE_ID_LENGTH = 256;
const MAX_WORKSPACE_NAME_LENGTH = 256;
const controllers = new WeakMap();

function parseState(raw) {
  try {
    const state = JSON.parse(raw);
    if (state && Array.isArray(state.workspaces) && state.workspaces.length > 0) {
      const seenIds = new Set();
      const workspaces = [];
      for (const item of state.workspaces) {
        if (workspaces.length >= MAX_WORKSPACES) {
          break;
        }
        if (
          !item ||
          typeof item.id != "string" ||
          item.id.length === 0 ||
          item.id.length > MAX_WORKSPACE_ID_LENGTH ||
          typeof item.name != "string" ||
          seenIds.has(item.id)
        ) {
          continue;
        }
        seenIds.add(item.id);
        workspaces.push({
          ...item,
          id: item.id,
          name: item.name.slice(0, MAX_WORKSPACE_NAME_LENGTH),
        });
      }
      if (workspaces.length > 0) {
        const active =
          typeof state.active == "string" && seenIds.has(state.active)
            ? state.active
            : workspaces[0].id;
        return {
          ...state,
          active,
          workspaces,
        };
      }
    }
  } catch (error) {}
  return {
    active: "default",
    workspaces: [{ id: "default", name: "" }],
  };
}

function isTrivialBlankTab(window, tab) {
  const spec = tab?.linkedBrowser?.currentURI?.spec || "";
  return !spec || Boolean(window?.isBlankPageURL?.(spec));
}

class WorkspaceController {
  constructor(window) {
    this.window = window;
    this.browser = window.gBrowser;
    this.box = window.document.getElementById("vertical-tabs");
    this.state = parseState(
      lazy.SessionStore.getCustomWindowValue(window, WINDOW_KEY)
    );
    this.restoring = false;
    this.applying = false;
    this.pendingWorkspace = null;
    this.lastSelected = new Map();
    this.creating = false;
    this.row = null;
    this.tabs = null;
    this.addButton = null;
    this.countTimer = null;
    this._lastRenderedActive = null;
    this._draggingWorkspaceId = null;
    this.enabled = false;
    this.init();
  }

  init() {
    const container = this.browser.tabContainer;
    for (const type of [
      "TabOpen",
      "TabClose",
      "TabSelect",
      "TabPinned",
      "TabUnpinned",
      "TabGrouped",
      "TabUngrouped",
      "SSTabRestored",
    ]) {
      container.addEventListener(type, this);
    }
    this.window.addEventListener("SSWindowRestoring", this, true);
    this.window.addEventListener("SSWindowRestored", this, true);
    this.window.addEventListener("keydown", this, true);
    this.window.addEventListener("unload", this, { once: true });
    this.orientationObserver = new this.window.MutationObserver(() =>
      this.refresh()
    );
    this.orientationObserver.observe(container, {
      attributes: true,
      attributeFilter: ["orient"],
    });
    Services.prefs.addObserver(PREF_ENABLED, this);
    this.refresh();
  }

  destroy() {
    if (this.applyTimer) {
      this.window.clearTimeout(this.applyTimer);
      this.applyTimer = null;
    }
    if (this.countTimer) {
      this.window.clearTimeout(this.countTimer);
      this.countTimer = null;
    }
    const container = this.browser.tabContainer;
    for (const type of [
      "TabOpen",
      "TabClose",
      "TabSelect",
      "TabPinned",
      "TabUnpinned",
      "TabGrouped",
      "TabUngrouped",
      "SSTabRestored",
    ]) {
      container.removeEventListener(type, this);
    }
    this.window.removeEventListener("SSWindowRestoring", this, true);
    this.window.removeEventListener("SSWindowRestored", this, true);
    this.window.removeEventListener("keydown", this, true);
    Services.prefs.removeObserver(PREF_ENABLED, this);
    this.orientationObserver.disconnect();
    controllers.delete(this.window);
  }

  observe(_subject, topic) {
    if (topic == "nsPref:changed") {
      this.refresh();
    }
  }

  fallbackWorkspaceId() {
    return (
      this.state.workspaces.find(item => item.id == "default")?.id ||
      this.state.workspaces[0]?.id ||
      "default"
    );
  }

  handleEvent(event) {
    switch (event.type) {
      case "SSWindowRestoring":
        this.restoring = true;
        break;
      case "SSWindowRestored":
        this.restoring = false;
        this.state = parseState(
          lazy.SessionStore.getCustomWindowValue(this.window, WINDOW_KEY)
        );
        this._lastRenderedActive = null;
        if (
          !this.browser.tabs.some(
            tab => !tab.pinned && this.membership(tab) == this.state.active
          )
        ) {
          this.state.active = this.membership(this.browser.selectedTab);
          this.save();
        }
        this.apply();
        break;
      case "keydown":
        this.handleKeyDown(event);
        break;
      case "TabOpen": {
        const tab = event.target;
        if (!this.restoring && !tab.pinned) {
          let id = lazy.SessionStore.getCustomTabValue(tab, TAB_KEY);
          if (!id || !this.state.workspaces.some(item => item.id == id)) {
            const opener = tab.openerTab || this.browser.selectedTab;
            id = this.pendingWorkspace || this.membership(opener);
            lazy.SessionStore.setCustomTabValue(tab, TAB_KEY, id);
          }
          if (
            this.enabled &&
            !this.applying &&
            id == this.state.active &&
            !tab.hidden &&
            !tab.group
          ) {
            this.scheduleCountUpdate();
          } else {
            this.scheduleApply();
          }
        }
        break;
      }
      case "TabSelect":
        if (this.enabled && !this.applying && !this.restoring) {
          const id = this.membership(event.target);
          if (!event.target.pinned) {
            this.lastSelected.set(id, event.target);
          }
          if (id != this.state.active) {
            this.state.active = id;
            this.save();
            this.apply();
          }
        }
        break;
      case "TabClose": {
        const closedTab = event.target;
        for (const [id, tab] of this.lastSelected) {
          if (tab == closedTab) {
            this.lastSelected.delete(id);
          }
        }
        if (!this.restoring) {
          if (
            this.enabled &&
            !this.applying &&
            (closedTab.pinned ||
              closedTab.hidden ||
              this.browser.tabs.some(
                tab =>
                  tab != closedTab &&
                  !tab.pinned &&
                  !tab.closing &&
                  !tab.hidden
              ))
          ) {
            this.scheduleCountUpdate();
          } else {
            this.scheduleApply();
          }
        }
        break;
      }
      case "TabPinned":
      case "TabUnpinned":
      case "TabUngrouped":
      case "SSTabRestored":
        if (!this.restoring) {
          this.scheduleApply();
        }
        break;
      case "TabGrouped":
        if (!this.restoring) {
          const group = event.target.group;
          const owner = group?.tabs.includes(this.browser.selectedTab)
            ? this.browser.selectedTab
            : group?.tabs[0];
          this.normalizeGroup(group, this.membership(owner));
          this.scheduleApply();
        }
        break;
      case "unload":
        this.destroy();
        break;
    }
  }

  membership(tab) {
    if (!tab || tab.pinned) {
      return this.state.active;
    }
    const id = lazy.SessionStore.getCustomTabValue(tab, TAB_KEY);
    return this.state.workspaces.some(item => item.id == id)
      ? id
      : this.fallbackWorkspaceId();
  }

  normalizeGroup(group, id) {
    if (!group || !this.state.workspaces.some(item => item.id == id)) {
      return;
    }
    for (const tab of group.tabs) {
      if (!tab.pinned && this.membership(tab) != id) {
        lazy.SessionStore.setCustomTabValue(tab, TAB_KEY, id);
      }
    }
  }

  save() {
    lazy.SessionStore.setCustomWindowValue(
      this.window,
      WINDOW_KEY,
      JSON.stringify(this.state)
    );
  }

  refresh() {
    this.enabled = !!(
      this.box &&
      Services.prefs.getBoolPref(PREF_ENABLED, false) &&
      this.browser.tabContainer.verticalMode
    );
    if (this.enabled) {
      this.ensureRow();
      this.row.hidden = false;
      this.apply();
      this.window.MozTabbrowserTabGroup?.refreshHierarchy?.(this.window);
      this.browser.tabContainer?._invalidateCachedVisibleTabs?.();
      this.browser.updateTitlebar?.();
    } else {
      if (this.row) {
        this.row.hidden = true;
      }
      lazy.TreeTabsUI.withFinalTreeRender(this.window, () => {
        for (const tab of this.browser.tabs) {
          if (this.ownsHidden(tab)) {
            this.browser.showTab(tab);
          }
        }
        for (const group of this.browser.tabGroups) {
          group.removeAttribute("data-workspace-hidden");
        }
      });
      this.browser.tabContainer?._invalidateCachedVisibleTabs?.();
      this.browser.updateTitlebar?.();
    }
  }

  ownsHidden(tab) {
    return (
      tab.hidden &&
      lazy.SessionStore.getCustomTabValue(tab, "hiddenBy") == HIDDEN_BY
    );
  }

  handleKeyDown(event) {
    if (
      !this.enabled ||
      event.defaultPrevented ||
      !event.altKey ||
      !event.shiftKey ||
      event.ctrlKey ||
      event.metaKey
    ) {
      return;
    }
    const digitMatch = /^Digit([1-9])$/.exec(event.code || "");
    if (digitMatch) {
      const index = Number(digitMatch[1]) - 1;
      if (index < this.state.workspaces.length) {
        event.preventDefault();
        event.stopPropagation();
        this.switchTo(this.state.workspaces[index].id);
      }
      return;
    }
    if (
      (event.code == "PageUp" || event.code == "PageDown") &&
      this.state.workspaces.length > 1
    ) {
      event.preventDefault();
      event.stopPropagation();
      this.switchByOffset(event.code == "PageDown" ? 1 : -1);
    }
  }

  switchByOffset(delta) {
    const count = this.state.workspaces.length;
    if (count <= 1) {
      return false;
    }
    const currentIndex = this.state.workspaces.findIndex(
      item => item.id == this.state.active
    );
    const nextIndex = (Math.max(0, currentIndex) + delta + count) % count;
    this.switchTo(this.state.workspaces[nextIndex].id);
    return true;
  }

  getDraggedTabs(event) {
    const dt = event.dataTransfer;
    if (!dt) {
      return [];
    }
    const hasTabType =
      typeof dt.types?.contains == "function"
        ? dt.types.contains(TAB_DROP_TYPE)
        : Array.from(dt.types || []).includes(TAB_DROP_TYPE);
    if (!hasTabType) {
      return [];
    }
    let draggedTab = null;
    try {
      draggedTab = dt.mozGetDataAt(TAB_DROP_TYPE, 0);
    } catch {
      return [];
    }
    if (!draggedTab || draggedTab.documentGlobal != this.window) {
      return [];
    }
    if (this.browser.isTabGroupLabel?.(draggedTab)) {
      const grp = draggedTab.group;
      return (grp?.allDescendantTabs || grp?.tabs || []).filter(
        tab => !tab.pinned && !tab.closing && tab.documentGlobal == this.window
      );
    }
    if (this.browser.isTabGroup?.(draggedTab)) {
      return (draggedTab.allDescendantTabs || draggedTab.tabs || []).filter(
        tab => !tab.pinned && !tab.closing && tab.documentGlobal == this.window
      );
    }
    if (draggedTab.pinned || draggedTab.closing) {
      return [];
    }
    if (draggedTab.multiselected) {
      return this.browser.selectedTabs.filter(
        tab => !tab.pinned && !tab.closing && tab.documentGlobal == this.window
      );
    }
    return [draggedTab];
  }

  getDraggedWorkspaceId(event) {
    if (this._draggingWorkspaceId) {
      return this._draggingWorkspaceId;
    }
    const dt = event.dataTransfer;
    if (!dt) {
      return null;
    }
    const hasWorkspaceType =
      typeof dt.types?.contains == "function"
        ? dt.types.contains(WORKSPACE_DROP_TYPE)
        : Array.from(dt.types || []).includes(WORKSPACE_DROP_TYPE);
    if (!hasWorkspaceType) {
      return null;
    }
    try {
      return dt.getData(WORKSPACE_DROP_TYPE) || null;
    } catch {
      return null;
    }
  }

  clearDragIndicators() {
    for (const el of this.row?.querySelectorAll(
      "[data-drop-target], [data-reorder-position]"
    ) || []) {
      el.removeAttribute("data-drop-target");
      el.removeAttribute("data-reorder-position");
    }
  }

  ensureRow() {
    if (this.row) {
      return;
    }
    const document = this.window.document;
    this.row = document.createXULElement("hbox");
    this.row.id = "waterfox-tree-workspaces";
    this.row.setAttribute("role", "group");
    document.l10n.setAttributes(this.row, "waterfox-tree-workspaces");
    this.tabs = document.createXULElement("hbox");
    this.tabs.className = "waterfox-tree-workspace-list";
    this.tabs.addEventListener(
      "wheel",
      event => {
        if (this.tabs.scrollWidth <= this.tabs.clientWidth) {
          return;
        }
        const delta =
          Math.abs(event.deltaY) >= Math.abs(event.deltaX)
            ? event.deltaY
            : event.deltaX;
        if (!delta) {
          return;
        }
        event.preventDefault();
        this.tabs.scrollLeft += delta;
      },
      { passive: false }
    );
    this.row.append(this.tabs);
    const add = document.createXULElement("toolbarbutton");
    add.className = "waterfox-tree-workspace-add";
    document.l10n.setAttributes(add, "waterfox-tree-workspace-add");
    add.addEventListener("command", () => this.create());
    add.addEventListener("dragover", event => {
      if (!this.getDraggedTabs(event).length) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = "move";
      add.dataset.dropTarget = "true";
    });
    add.addEventListener("dragleave", () => {
      add.removeAttribute("data-drop-target");
    });
    add.addEventListener("drop", event => {
      add.removeAttribute("data-drop-target");
      const draggedTabs = this.getDraggedTabs(event);
      if (!draggedTabs.length) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      void this.createWithTabs(draggedTabs, { switchToTarget: true });
    });
    this.addButton = add;
    this.row.addEventListener("contextmenu", event => {
      if (event.target?.closest?.(".waterfox-tree-workspace")) {
        return;
      }
      event.preventDefault();
      this.openMenu(event, null);
    });
    this.row.append(add);
    this.box.prepend(this.row);
  }

  scheduleApply() {
    if (this.applyTimer || this.restoring) {
      return;
    }
    if (this.countTimer) {
      this.window.clearTimeout(this.countTimer);
      this.countTimer = null;
    }
    this.applyTimer = this.window.setTimeout(() => {
      this.applyTimer = null;
      this.apply();
    }, 0);
  }

  scheduleCountUpdate() {
    if (this.applyTimer || this.countTimer || this.restoring || !this.enabled) {
      return;
    }
    this.countTimer = this.window.setTimeout(() => {
      this.countTimer = null;
      if (this.enabled && !this.restoring && !this.applying) {
        this.render();
      }
    }, 0);
  }

  computeCounts(cachedMembership = null) {
    const counts = new Map();
    for (const item of this.state.workspaces) {
      counts.set(item.id, 0);
    }
    const workspaceIds = new Set(counts.keys());
    const fallbackId = this.fallbackWorkspaceId();
    for (const tab of this.browser.tabs) {
      if (tab.pinned || tab.closing) {
        continue;
      }
      let id = cachedMembership?.get(tab);
      if (id === undefined) {
        const raw = lazy.SessionStore.getCustomTabValue(tab, TAB_KEY);
        id = workspaceIds.has(raw) ? raw : fallbackId;
      }
      counts.set(id, (counts.get(id) || 0) + 1);
    }
    return counts;
  }

  _updateWorkspaceButton(button, item, count) {
    const document = this.window.document;
    button._workspaceItem = item;
    button.dataset.workspaceId = item.id;
    button.dataset.tabCount = String(count);
    if (item.id == "default" && !item.name) {
      if (
        button.getAttribute("data-l10n-id") !=
        "waterfox-tree-workspace-default-name"
      ) {
        button.removeAttribute("label");
        button.removeAttribute("tooltiptext");
        document.l10n.setAttributes(
          button,
          "waterfox-tree-workspace-default-name"
        );
      }
    } else {
      if (button.hasAttribute("data-l10n-id")) {
        button.removeAttribute("data-l10n-id");
      }
      if (button.getAttribute("label") !== item.name) {
        button.setAttribute("label", item.name);
      }
      if (button.getAttribute("tooltiptext") !== item.name) {
        button.setAttribute("tooltiptext", item.name);
      }
    }
    const pressed = String(item.id == this.state.active);
    if (button.getAttribute("aria-pressed") !== pressed) {
      button.setAttribute("aria-pressed", pressed);
    }
  }

  _createWorkspaceButton(item, count) {
    const document = this.window.document;
    const button = document.createXULElement("toolbarbutton");
    button.className = "waterfox-tree-workspace";
    button.setAttribute("draggable", "true");
    this._updateWorkspaceButton(button, item, count);
    button.addEventListener("command", () => {
      const current = button._workspaceItem;
      if (current) {
        this.switchTo(current.id);
      }
    });
    button.addEventListener("dblclick", event => {
      if (event.button != 0) {
        return;
      }
      const current = button._workspaceItem;
      if (current) {
        event.preventDefault();
        event.stopPropagation();
        void this.rename(current);
      }
    });
    button.addEventListener("auxclick", event => {
      if (event.button != 1) {
        return;
      }
      const current = button._workspaceItem;
      if (current && this.state.workspaces.length > 1) {
        event.preventDefault();
        event.stopPropagation();
        void this.closeWorkspace(current.id);
      }
    });
    button.addEventListener("contextmenu", event => {
      event.preventDefault();
      const current = button._workspaceItem;
      if (current) {
        this.openMenu(event, current);
      }
    });
    button.addEventListener("dragstart", event => {
      const current = button._workspaceItem;
      if (!current || this.state.workspaces.length <= 1) {
        return;
      }
      this._draggingWorkspaceId = current.id;
      event.dataTransfer.setData(WORKSPACE_DROP_TYPE, current.id);
      event.dataTransfer.effectAllowed = "move";
    });
    button.addEventListener("dragend", () => {
      this._draggingWorkspaceId = null;
      this.clearDragIndicators();
    });
    button.addEventListener("dragover", event => {
      const current = button._workspaceItem;
      if (!current) {
        return;
      }
      const draggedWsId = this.getDraggedWorkspaceId(event);
      if (draggedWsId && draggedWsId != current.id) {
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "move";
        const rect = button.getBoundingClientRect();
        const after = event.clientX >= rect.left + rect.width / 2;
        button.removeAttribute("data-drop-target");
        button.dataset.reorderPosition = after ? "after" : "before";
        return;
      }
      if (current.id != this.state.active && this.getDraggedTabs(event).length) {
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "move";
        button.removeAttribute("data-reorder-position");
        button.dataset.dropTarget = "true";
      }
    });
    button.addEventListener("dragleave", () => {
      button.removeAttribute("data-drop-target");
      button.removeAttribute("data-reorder-position");
    });
    button.addEventListener("drop", event => {
      const current = button._workspaceItem;
      const reorderPos = button.dataset.reorderPosition;
      this.clearDragIndicators();
      if (!current) {
        return;
      }
      const draggedWsId = this.getDraggedWorkspaceId(event);
      if (draggedWsId && draggedWsId != current.id) {
        event.preventDefault();
        event.stopPropagation();
        this._draggingWorkspaceId = null;
        this.reorderWorkspace(draggedWsId, current.id, reorderPos == "after");
        return;
      }
      const draggedTabs = this.getDraggedTabs(event);
      if (current.id != this.state.active && draggedTabs.length) {
        event.preventDefault();
        event.stopPropagation();
        this.moveTabsToWorkspace(draggedTabs, current.id, {
          switchToTarget: false,
        });
      }
    });
    return button;
  }

  render(counts = null) {
    if (!this.row || !this.tabs) {
      return;
    }
    const tabCounts = counts || this.computeCounts();
    const existing = Array.from(this.tabs.children);
    const canReuse =
      existing.length == this.state.workspaces.length &&
      existing.every(
        (button, index) =>
          button.dataset.workspaceId == this.state.workspaces[index].id
      );
    let activeButton = null;
    if (canReuse) {
      for (let i = 0; i < this.state.workspaces.length; i++) {
        const item = this.state.workspaces[i];
        const button = existing[i];
        this._updateWorkspaceButton(button, item, tabCounts.get(item.id) || 0);
        if (item.id == this.state.active) {
          activeButton = button;
        }
      }
    } else {
      this.tabs.replaceChildren();
      for (const item of this.state.workspaces) {
        const button = this._createWorkspaceButton(
          item,
          tabCounts.get(item.id) || 0
        );
        if (item.id == this.state.active) {
          activeButton = button;
        }
        this.tabs.append(button);
      }
    }
    if (this._lastRenderedActive !== this.state.active) {
      this._lastRenderedActive = this.state.active;
      const targetButton = activeButton;
      if (targetButton?.scrollIntoView) {
        this.window.requestAnimationFrame(() => {
          if (targetButton.isConnected) {
            targetButton.scrollIntoView({ block: "nearest", inline: "nearest" });
          }
        });
      }
    }
  }

  openMenu(event, item) {
    const document = this.window.document;
    const popup = document.createXULElement("menupopup");
    const addItem = (l10nId, action, { disabled = false } = {}) => {
      const menuitem = document.createXULElement("menuitem");
      document.l10n.setAttributes(menuitem, l10nId);
      if (disabled) {
        menuitem.disabled = true;
      } else {
        menuitem.addEventListener("command", action);
      }
      popup.append(menuitem);
    };
    if (item) {
      const index = this.state.workspaces.findIndex(w => w.id == item.id);
      addItem("waterfox-tree-workspace-rename", () => this.rename(item));
      if (item.id != this.state.active) {
        addItem("waterfox-tree-workspace-move-tab", () =>
          this.moveCurrentTab(item.id)
        );
      }
      if (this.state.workspaces.length > 1) {
        popup.append(document.createXULElement("menuseparator"));
        addItem(
          "waterfox-tree-workspace-move-left",
          () => this.moveWorkspaceBy(item.id, -1),
          { disabled: index <= 0 }
        );
        addItem(
          "waterfox-tree-workspace-move-right",
          () => this.moveWorkspaceBy(item.id, 1),
          { disabled: index < 0 || index >= this.state.workspaces.length - 1 }
        );
        popup.append(document.createXULElement("menuseparator"));
        if (item.id != this.state.active) {
          addItem("waterfox-tree-workspace-merge", () =>
            this.mergeWorkspace(item.id, this.state.active)
          );
        }
        addItem("waterfox-tree-workspace-close", () =>
          this.closeWorkspace(item.id)
        );
      }
      popup.append(document.createXULElement("menuseparator"));
    }
    addItem("waterfox-tree-workspace-new", () => this.create());
    popup.addEventListener("popuphidden", () => popup.remove(), { once: true });
    document.getElementById("mainPopupSet").append(popup);
    popup.openPopupAtScreen(event.screenX, event.screenY, true);
  }

  reorderWorkspace(sourceId, targetId, insertAfter = false) {
    if (sourceId == targetId) {
      return false;
    }
    const fromIndex = this.state.workspaces.findIndex(w => w.id == sourceId);
    const toIndex = this.state.workspaces.findIndex(w => w.id == targetId);
    if (fromIndex < 0 || toIndex < 0) {
      return false;
    }
    const [moved] = this.state.workspaces.splice(fromIndex, 1);
    let insertIndex = this.state.workspaces.findIndex(w => w.id == targetId);
    if (insertAfter) {
      insertIndex += 1;
    }
    this.state.workspaces.splice(insertIndex, 0, moved);
    this.save();
    this.render();
    return true;
  }

  moveWorkspaceBy(id, delta) {
    const index = this.state.workspaces.findIndex(w => w.id == id);
    const targetIndex = index + delta;
    if (
      index < 0 ||
      targetIndex < 0 ||
      targetIndex >= this.state.workspaces.length
    ) {
      return false;
    }
    const [moved] = this.state.workspaces.splice(index, 1);
    this.state.workspaces.splice(targetIndex, 0, moved);
    this.save();
    this.render();
    return true;
  }

  async displayName(item, index = 0) {
    if (item.name) {
      return item.name;
    }
    return this.window.document.l10n.formatValue(
      "waterfox-tree-workspace-name",
      { number: index + 1 }
    );
  }

  async rename(item) {
    const index = Math.max(0, this.state.workspaces.indexOf(item));
    const [defaultName, title, prompt] = await Promise.all([
      this.displayName(item, index),
      this.window.document.l10n.formatValue(
        "waterfox-tree-workspace-rename-title"
      ),
      this.window.document.l10n.formatValue(
        "waterfox-tree-workspace-rename-prompt"
      ),
    ]);
    const input = { value: item.name || defaultName };
    if (
      !Services.prompt.prompt(
        this.window,
        title,
        prompt,
        input,
        null,
        {}
      )
    ) {
      return;
    }
    const name = input.value.trim().slice(0, MAX_WORKSPACE_NAME_LENGTH);
    if (name) {
      item.name = name;
      this.save();
      this.render();
      this.browser.updateTitlebar?.();
    }
  }

  async create({ switchToTarget = true, withInitialTab = true } = {}) {
    if (this.creating || this.state.workspaces.length >= MAX_WORKSPACES) {
      return null;
    }
    this.creating = true;
    const id = Services.uuid.generateUUID().toString();
    try {
      const name = await this.window.document.l10n.formatValue(
        "waterfox-tree-workspace-name",
        { number: this.state.workspaces.length + 1 }
      );
      if (this.window.closed) {
        return null;
      }
      this.state.workspaces.push({ id, name });
      if (!withInitialTab && !switchToTarget) {
        this.save();
        this.render();
        return id;
      }
      this.pendingWorkspace = id;
      const tab = this.browser.addTab("about:newtab", {
        triggeringPrincipal:
          Services.scriptSecurityManager.getSystemPrincipal(),
      });
      lazy.SessionStore.setCustomTabValue(tab, TAB_KEY, id);
      if (switchToTarget) {
        this.switchTo(id, tab);
      } else {
        this.save();
        this.apply();
      }
      return id;
    } catch (error) {
      this.state.workspaces = this.state.workspaces.filter(
        item => item.id != id
      );
      Cu.reportError(error);
      return null;
    } finally {
      this.pendingWorkspace = null;
      this.creating = false;
    }
  }

  getMovableTabs(tabs) {
    return (Array.isArray(tabs) ? tabs : [tabs])
      .flatMap(tab => {
        if (this.browser.isSplitViewWrapper(tab)) {
          return tab.tabs;
        }
        if (this.browser.isTabGroupLabel?.(tab)) {
          return tab.group?.allDescendantTabs || tab.group?.tabs || [];
        }
        if (this.browser.isTabGroup?.(tab)) {
          return tab.allDescendantTabs || tab.tabs || [];
        }
        return [tab];
      })
      .filter(
        tab =>
          tab &&
          !tab.pinned &&
          !tab.closing &&
          tab.documentGlobal == this.window
      );
  }

  moveGroupToWorkspace(group, targetId, { switchToTarget = false } = {}) {
    if (
      !group ||
      group.documentGlobal != this.window ||
      !this.state.workspaces.some(item => item.id == targetId)
    ) {
      return false;
    }
    const movingGroups = new Set([group, ...(group.descendantGroups || [])]);
    if (group.parentGroup && !movingGroups.has(group.parentGroup)) {
      group.parentGroupId = null;
    }
    for (const mg of movingGroups) {
      mg.workspaceId = targetId;
    }
    const seedTabs = [...movingGroups].flatMap(g => g.tabs || []);
    if (!seedTabs.length) {
      const pTab = group.parentTab;
      if (pTab && this.membership(pTab) != targetId) {
        group.parentTabId = null;
      }
      if (switchToTarget) {
        this.switchTo(targetId);
      } else {
        this.apply();
      }
      return true;
    }
    const moved = this.moveTabsToWorkspace(seedTabs, targetId, {
      switchToTarget,
    });
    const pTab = group.parentTab;
    if (pTab && this.membership(pTab) != targetId) {
      group.detachFromParentTab?.();
    }
    return moved;
  }

  async createWithTabs(
    tabs,
    { switchToTarget = true, withInitialTab = true } = {}
  ) {
    const seedTabs = this.getMovableTabs(tabs);
    if (!seedTabs.length) {
      return this.create({
        switchToTarget,
        withInitialTab: switchToTarget && withInitialTab,
      });
    }
    if (this.creating || this.state.workspaces.length >= MAX_WORKSPACES) {
      return null;
    }
    this.creating = true;
    const id = Services.uuid.generateUUID().toString();
    try {
      const name = await this.window.document.l10n.formatValue(
        "waterfox-tree-workspace-name",
        { number: this.state.workspaces.length + 1 }
      );
      if (this.window.closed) {
        return null;
      }
      this.state.workspaces.push({ id, name });
      this.save();
      this.moveTabsToWorkspace(seedTabs, id, { switchToTarget });
      return id;
    } catch (error) {
      this.state.workspaces = this.state.workspaces.filter(
        item => item.id != id
      );
      Cu.reportError(error);
      return null;
    } finally {
      this.creating = false;
    }
  }

  moveTabsToWorkspace(tabs, targetId, { switchToTarget = false } = {}) {
    if (!this.state.workspaces.some(item => item.id == targetId)) {
      return false;
    }
    const seedTabs = this.getMovableTabs(tabs);
    if (!seedTabs.length) {
      return false;
    }
    const members = new Set(seedTabs);
    const movingGroups = new Set();
    const visitedTreeTabs = new Set();
    const groupParents = new Map();
    const groupOwners = new Map();
    const childGroups = new Map();
    const ownedGroups = new Map();
    for (const group of this.browser.tabGroups || []) {
      const parent = group.parentGroup;
      const owner = group.parentTab;
      groupParents.set(group, parent);
      groupOwners.set(group, owner);
      if (parent) {
        if (!childGroups.has(parent)) {
          childGroups.set(parent, []);
        }
        childGroups.get(parent).push(group);
      }
      if (owner) {
        if (!ownedGroups.has(owner)) {
          ownedGroups.set(owner, []);
        }
        ownedGroups.get(owner).push(group);
      }
    }
    const includeGroup = group => {
      const pending = [group];
      while (pending.length) {
        const current = pending.pop();
        if (movingGroups.has(current)) {
          continue;
        }
        movingGroups.add(current);
        pending.push(...(childGroups.get(current) || []));
        for (const tab of current.tabs || []) {
          if (!tab.pinned && !tab.closing) {
            members.add(tab);
          }
        }
      }
    };
    for (const member of members) {
      const pending = [member];
      while (pending.length) {
        const current = pending.pop();
        if (visitedTreeTabs.has(current)) {
          continue;
        }
        visitedTreeTabs.add(current);
        for (const child of lazy.TreeTabsService.getChildren(current)) {
          pending.push(child);
          if (!child.pinned && !child.closing) {
            members.add(child);
          }
        }
      }
      for (const companion of member.splitview?.tabs || []) {
        if (!companion.pinned && !companion.closing) {
          members.add(companion);
        }
      }
      if (member.group) {
        includeGroup(member.group);
      }
      for (const group of ownedGroups.get(member) || []) {
        includeGroup(group);
      }
    }
    lazy.TreeTabsUI.withFinalTreeRender(this.window, () => {
      for (const group of movingGroups) {
        const parentGroup = groupParents.get(group);
        if (
          parentGroup &&
          !movingGroups.has(parentGroup) &&
          parentGroup.workspaceId != targetId
        ) {
          group.parentGroupId = null;
        }
        const parentTab = groupOwners.get(group);
        if (
          parentTab &&
          !members.has(parentTab) &&
          this.membership(parentTab) != targetId
        ) {
          group.parentTabId = null;
        }
        group.workspaceId = targetId;
      }
      // Detach moved subtree roots whose parent remains in another workspace so
      // they cannot retain hidden cross-workspace ancestors or vanish on fold.
      for (const member of members) {
        const parent = lazy.TreeTabsService.getParent(member);
        if (
          parent &&
          !members.has(parent) &&
          this.membership(parent) != targetId
        ) {
          lazy.TreeTabsService.detachTab(member);
        }
      }
      for (const member of members) {
        if (!member.pinned) {
          lazy.SessionStore.setCustomTabValue(member, TAB_KEY, targetId);
        }
      }
    });
    for (const [wsId, lastTab] of this.lastSelected) {
      if (wsId != targetId && members.has(lastTab)) {
        this.lastSelected.delete(wsId);
      }
    }
    const hasRemainingActive = this.browser.tabs.some(
      tab =>
        !tab.pinned &&
        !tab.closing &&
        this.membership(tab) == this.state.active
    );
    if (switchToTarget || !hasRemainingActive) {
      this.switchTo(targetId, seedTabs[0]);
    } else {
      this.apply();
    }
    return true;
  }

  moveCurrentTab(id) {
    const tab = this.browser.selectedTab;
    if (!tab || tab.pinned || id == this.state.active) {
      return;
    }
    this.moveTabsToWorkspace([tab], id, { switchToTarget: true });
  }

  mergeWorkspace(id, targetId = null) {
    if (this.state.workspaces.length <= 1) {
      return false;
    }
    const index = this.state.workspaces.findIndex(item => item.id == id);
    if (index < 0) {
      return false;
    }
    const destination =
      (targetId &&
        targetId != id &&
        this.state.workspaces.find(item => item.id == targetId)?.id) ||
      this.state.workspaces[index > 0 ? index - 1 : 1]?.id;
    if (!destination) {
      return false;
    }
    for (const tab of this.browser.tabs) {
      if (!tab.pinned && !tab.closing && this.membership(tab) == id) {
        lazy.SessionStore.setCustomTabValue(tab, TAB_KEY, destination);
      }
    }
    for (const group of this.browser.tabGroups || []) {
      if (group?.isConnected && group.workspaceId == id) {
        group.workspaceId = destination;
      }
    }
    this.lastSelected.delete(id);
    this.state.workspaces.splice(index, 1);
    if (this.state.active == id) {
      this.state.active = destination;
    }
    this.save();
    this.switchTo(this.state.active);
    return true;
  }

  async closeWorkspace(id, { confirm = true } = {}) {
    if (this.state.workspaces.length <= 1) {
      return false;
    }
    const index = this.state.workspaces.findIndex(item => item.id == id);
    if (index < 0) {
      return false;
    }
    const item = this.state.workspaces[index];
    const tabsToClose = this.browser.tabs.filter(
      tab => !tab.pinned && !tab.closing && this.membership(tab) == id
    );
    const nonTrivial =
      tabsToClose.length > 1 ||
      (tabsToClose.length === 1 &&
        !isTrivialBlankTab(this.window, tabsToClose[0]));
    if (confirm && nonTrivial) {
      const [name, title] = await Promise.all([
        this.displayName(item, index),
        this.window.document.l10n.formatValue(
          "waterfox-tree-workspace-close-title"
        ),
      ]);
      const message = await this.window.document.l10n.formatValue(
        "waterfox-tree-workspace-close-prompt",
        { name, count: tabsToClose.length }
      );
      if (!Services.prompt.confirm(this.window, title, message)) {
        return false;
      }
      if (this.window.closed || this.state.workspaces.length <= 1) {
        return false;
      }
    }

    if (await this.browser.runBeforeUnloadForTabs(tabsToClose)) {
      return false;
    }
    if (this.window.closed || this.state.workspaces.length <= 1) {
      return false;
    }
    const currentIndex = this.state.workspaces.findIndex(
      entry => entry.id == id
    );
    if (currentIndex < 0) {
      return false;
    }
    const currentTabs = this.browser.tabs.filter(
      tab => !tab.pinned && !tab.closing && this.membership(tab) == id
    );
    const checkedTabs = new Set(tabsToClose);
    if (
      currentTabs.length != checkedTabs.size ||
      currentTabs.some(tab => !checkedTabs.has(tab))
    ) {
      return false;
    }

    const nextWorkspace =
      this.state.active != id
        ? this.state.active
        : this.state.workspaces[currentIndex > 0 ? currentIndex - 1 : 1]?.id;
    if (!nextWorkspace) {
      return false;
    }
    const wasActive = this.state.active == id;
    if (wasActive) {
      this.switchTo(nextWorkspace);
    }

    const liveRemovals = this.browser.tabs.filter(
      tab =>
        !tab.pinned &&
        !tab.closing &&
        tab !== this.browser.selectedTab &&
        checkedTabs.has(tab)
    );
    if (liveRemovals.length) {
      this.browser.removeTabs(liveRemovals, { skipPermitUnload: true });
    }
    const survivingTabs = this.browser.tabs.filter(
      tab => !tab.pinned && !tab.closing && this.membership(tab) == id
    );
    if (survivingTabs.length) {
      if (wasActive && this.state.active == nextWorkspace) {
        this.switchTo(id);
      } else {
        this.apply();
      }
      return false;
    }
    for (const group of [...(this.browser.tabGroups || [])]) {
      if (!group?.isConnected || group.workspaceId != id) {
        continue;
      }
      const desc = group.allDescendantTabs || group.tabs || [];
      if (!desc.some(t => t.isConnected && !t.closing)) {
        if (typeof this.browser.removeTabGroup === "function") {
          this.browser.removeTabGroup(group, { skipPermitUnload: true });
        } else {
          group.remove?.();
        }
      }
    }
    const finalIndex = this.state.workspaces.findIndex(entry => entry.id == id);
    if (finalIndex >= 0) {
      this.state.workspaces.splice(finalIndex, 1);
      this.lastSelected.delete(id);
      this.save();
    }
    this.apply();
    return true;
  }

  switchTo(id, preferredTab = null) {
    if (!this.state.workspaces.some(item => item.id == id)) {
      return;
    }
    const selected = this.browser.selectedTab;
    if (selected && !selected.pinned) {
      this.lastSelected.set(this.membership(selected), selected);
    }
    this.state.active = id;
    this.save();
    if (
      !preferredTab &&
      !this.browser.tabs.some(
        tab =>
          !tab.pinned &&
          !tab.closing &&
          this.membership(tab) == id &&
          (!tab.hidden || this.ownsHidden(tab))
      )
    ) {
      this.pendingWorkspace = id;
      try {
        preferredTab = this.browser.addTab("about:newtab", {
          triggeringPrincipal:
            Services.scriptSecurityManager.getSystemPrincipal(),
        });
      } finally {
        this.pendingWorkspace = null;
      }
      lazy.SessionStore.setCustomTabValue(preferredTab, TAB_KEY, id);
    }
    this.apply(preferredTab, { selectWorkspaceTab: true });
  }

  apply(preferredTab = null, { selectWorkspaceTab = false } = {}) {
    if (!this.enabled || this.restoring || this.applying) {
      return;
    }
    this.applying = true;
    try {
      lazy.TreeTabsUI.withFinalTreeRender(this.window, () => {
        const activeId = this.state.active;
        const workspaceIds = new Set(this.state.workspaces.map(item => item.id));
        const fallbackId = this.fallbackWorkspaceId();
        const cachedMembership = new Map();
        const membershipOf = tab => {
          if (!tab || tab.pinned) {
            return activeId;
          }
          let id = cachedMembership.get(tab);
          if (id === undefined) {
            const raw = lazy.SessionStore.getCustomTabValue(tab, TAB_KEY);
            id = workspaceIds.has(raw) ? raw : fallbackId;
            cachedMembership.set(tab, id);
          }
          return id;
        };

        for (const group of this.browser.tabGroups) {
          const allTabs = group.allDescendantTabs || group.tabs;
          const first = allTabs.find(tab => !tab.pinned && !tab.closing);
          if (first) {
            const targetId = membershipOf(first);
            group.workspaceId = targetId;
            for (const tab of allTabs) {
              if (!tab.pinned && membershipOf(tab) != targetId) {
                lazy.SessionStore.setCustomTabValue(tab, TAB_KEY, targetId);
                cachedMembership.set(tab, targetId);
              }
            }
          } else if (
            !group.workspaceId ||
            !workspaceIds.has(group.workspaceId)
          ) {
            const pGroup = group.parentGroup;
            group.workspaceId =
              (pGroup?.workspaceId && workspaceIds.has(pGroup.workspaceId)
                ? pGroup.workspaceId
                : null) || activeId;
          }
        }

        const tabs = this.browser.tabs;
        const tabSet = new Set(tabs);
        const available = tab =>
          !!tab &&
          tabSet.has(tab) &&
          !tab.pinned &&
          !tab.closing &&
          membershipOf(tab) == activeId &&
          (this.ownsHidden(tab) || !tab.hidden);
        const target =
          (available(preferredTab) && preferredTab) ||
          (available(this.lastSelected.get(activeId)) &&
            this.lastSelected.get(activeId)) ||
          tabs.find(available);
        if (target && this.ownsHidden(target)) {
          this.browser.showTab(target);
        }
        if (
          target &&
          (target == preferredTab ||
            (selectWorkspaceTab && this.browser.selectedTab.pinned) ||
            membershipOf(this.browser.selectedTab) != activeId)
        ) {
          this.browser.selectedTab = target;
        }
        if (target) {
          this.lastSelected.set(activeId, target);
        }
        for (const tab of tabs) {
          if (tab.pinned || tab.closing) {
            continue;
          }
          if (membershipOf(tab) == activeId) {
            if (this.ownsHidden(tab)) {
              this.browser.showTab(tab);
            }
          } else if (!tab.hidden && !tab.selected) {
            this.browser.hideTab(tab, HIDDEN_BY);
          }
        }
        let groupVisibilityChanged = false;
        for (const group of this.browser.tabGroups) {
          const allTabs = (group.allDescendantTabs || group.tabs).filter(
            tab => !tab.pinned && !tab.closing
          );
          const groupWsId = allTabs.length
            ? membershipOf(allTabs[0])
            : workspaceIds.has(group.workspaceId)
              ? group.workspaceId
              : activeId;
          group.workspaceId = groupWsId;
          const shouldHide = groupWsId != activeId;
          if (
            typeof group.hasAttribute === "function" &&
            typeof group.toggleAttribute === "function" &&
            group.hasAttribute("data-workspace-hidden") !== shouldHide
          ) {
            group.toggleAttribute("data-workspace-hidden", shouldHide);
            groupVisibilityChanged = true;
          }
        }
        if (groupVisibilityChanged) {
          this.browser.tabContainer?._invalidateCachedVisibleTabs?.();
        }
        this.render(this.computeCounts(cachedMembership));
        this.browser.updateTitlebar?.();
      });
    } finally {
      this.applying = false;
    }
  }
}

export const TreeTabsWorkspaces = {
  onWindowOpened(window) {
    if (window?.gBrowser && !controllers.has(window)) {
      controllers.set(window, new WorkspaceController(window));
    }
  },
  getController(window) {
    return controllers.get(window) || null;
  },
  getWorkspaces(window) {
    const controller = controllers.get(window);
    if (!controller || !controller.enabled) {
      return null;
    }
    const counts = controller.computeCounts();
    return {
      active: controller.state.active,
      workspaces: controller.state.workspaces.map(item => ({
        id: item.id,
        name: item.name,
        active: item.id == controller.state.active,
        count: counts.get(item.id) || 0,
      })),
    };
  },
  moveTabsToWorkspace(window, tabs, targetId, options = {}) {
    const controller = controllers.get(window);
    return controller
      ? controller.moveTabsToWorkspace(tabs, targetId, options)
      : false;
  },
  moveGroupToWorkspace(window, group, targetId, options = {}) {
    const controller = controllers.get(window);
    return controller
      ? controller.moveGroupToWorkspace(group, targetId, options)
      : false;
  },
  createWorkspaceWithTabs(window, tabs, options = {}) {
    const controller = controllers.get(window);
    return controller
      ? controller.createWithTabs(tabs, options)
      : Promise.resolve(null);
  },
  switchToWorkspace(window, id) {
    const controller = controllers.get(window);
    if (controller) {
      controller.switchTo(id);
    }
  },
};

