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
const controllers = new WeakMap();

function parseState(raw) {
  try {
    const state = JSON.parse(raw);
    if (
      state &&
      Array.isArray(state.workspaces) &&
      state.workspaces.length > 0 &&
      state.workspaces.length <= 100 &&
      state.workspaces.every(
        item =>
          item &&
          typeof item.id == "string" &&
          item.id.length > 0 &&
          item.id.length <= 80 &&
          typeof item.name == "string" &&
          item.name.length <= 80
      ) &&
      new Set(state.workspaces.map(item => item.id)).size ==
        state.workspaces.length &&
      state.workspaces.some(item => item.id == state.active)
    ) {
      return state;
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
        this._renderedSig = null;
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
      case "TabOpen": {
        const tab = event.target;
        if (!this.restoring && !tab.pinned) {
          const existing = lazy.SessionStore.getCustomTabValue(tab, TAB_KEY);
          if (
            !existing ||
            !this.state.workspaces.some(item => item.id == existing)
          ) {
            const opener = tab.openerTab || this.browser.selectedTab;
            const id = this.pendingWorkspace || this.membership(opener);
            lazy.SessionStore.setCustomTabValue(tab, TAB_KEY, id);
          }
          this.scheduleApply();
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
      case "TabClose":
        for (const [id, tab] of this.lastSelected) {
          if (tab == event.target) {
            this.lastSelected.delete(id);
          }
        }
        if (!this.restoring) {
          this.scheduleApply();
        }
        break;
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
    }
  }

  ownsHidden(tab) {
    return (
      tab.hidden &&
      lazy.SessionStore.getCustomTabValue(tab, "hiddenBy") == HIDDEN_BY
    );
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
    this.row.append(this.tabs);
    const add = document.createXULElement("toolbarbutton");
    add.className = "waterfox-tree-workspace-add";
    document.l10n.setAttributes(add, "waterfox-tree-workspace-add");
    add.addEventListener("command", () => this.create());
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
    this.applyTimer = this.window.setTimeout(() => {
      this.applyTimer = null;
      this.apply();
    }, 0);
  }

  render() {
    if (!this.row) {
      return;
    }
    const sig = `${this.state.active}|${this.state.workspaces
      .map(w => `${w.id}:${w.name || ""}`)
      .join("\x1f")}`;
    if (this._renderedSig === sig && this.tabs?.childElementCount === this.state.workspaces.length) {
      return;
    }
    this._renderedSig = sig;
    const document = this.window.document;
    this.tabs.replaceChildren();
    for (const item of this.state.workspaces) {
      const button = document.createXULElement("toolbarbutton");
      button.className = "waterfox-tree-workspace";
      button.dataset.workspaceId = item.id;
      if (item.id == "default" && !item.name) {
        document.l10n.setAttributes(
          button,
          "waterfox-tree-workspace-default-name"
        );
      } else {
        button.setAttribute("label", item.name);
        button.setAttribute("tooltiptext", item.name);
      }
      button.setAttribute("aria-pressed", String(item.id == this.state.active));
      button.addEventListener("command", () => this.switchTo(item.id));
      button.addEventListener("contextmenu", event => {
        event.preventDefault();
        this.openMenu(event, item);
      });
      this.tabs.append(button);
    }
  }

  openMenu(event, item) {
    const document = this.window.document;
    const popup = document.createXULElement("menupopup");
    const addItem = (l10nId, action) => {
      const menuitem = document.createXULElement("menuitem");
      document.l10n.setAttributes(menuitem, l10nId);
      menuitem.addEventListener("command", action);
      popup.append(menuitem);
    };
    if (item) {
      addItem("waterfox-tree-workspace-rename", () => this.rename(item));
      if (item.id != this.state.active) {
        addItem("waterfox-tree-workspace-move-tab", () =>
          this.moveCurrentTab(item.id)
        );
      }
      if (this.state.workspaces.length > 1) {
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
    const name = input.value.trim().slice(0, 80);
    if (name) {
      item.name = name;
      this.save();
      this.render();
    }
  }

  async create() {
    if (this.creating || this.state.workspaces.length >= 100) {
      return;
    }
    this.creating = true;
    const id = Services.uuid.generateUUID().toString();
    try {
      const name = await this.window.document.l10n.formatValue(
        "waterfox-tree-workspace-name",
        { number: this.state.workspaces.length + 1 }
      );
      if (this.window.closed) {
        return;
      }
      this.state.workspaces.push({ id, name });
      this.pendingWorkspace = id;
      const tab = this.browser.addTab("about:newtab", {
        triggeringPrincipal:
          Services.scriptSecurityManager.getSystemPrincipal(),
      });
      lazy.SessionStore.setCustomTabValue(tab, TAB_KEY, id);
      this.switchTo(id, tab);
    } catch (error) {
      this.state.workspaces = this.state.workspaces.filter(
        item => item.id != id
      );
      Cu.reportError(error);
    } finally {
      this.pendingWorkspace = null;
      this.creating = false;
    }
  }

  moveCurrentTab(id) {
    const tab = this.browser.selectedTab;
    if (!tab || tab.pinned || id == this.state.active) {
      return;
    }
    const members = new Set([tab]);
    for (const member of members) {
      for (const child of lazy.TreeTabsService.getDescendants(member)) {
        members.add(child);
      }
      for (const grouped of member.group?.tabs || []) {
        members.add(grouped);
      }
    }
    for (const member of members) {
      if (!member.pinned) {
        lazy.SessionStore.setCustomTabValue(member, TAB_KEY, id);
      }
    }
    this.switchTo(id, tab);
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
    if (this.state.active == id) {
      this.switchTo(nextWorkspace);
    }
    this.state.workspaces.splice(currentIndex, 1);
    this.lastSelected.delete(id);
    this.save();

    const liveRemovals = this.browser.tabs.filter(
      tab => !tab.pinned && !tab.closing && tab !== this.browser.selectedTab && tabsToClose.includes(tab)
    );
    if (liveRemovals.length) {
      this.browser.removeTabs(liveRemovals, { skipPermitUnload: true });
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
          const first = group.tabs.find(tab => !tab.pinned);
          if (first) {
            const targetId = membershipOf(first);
            for (const tab of group.tabs) {
              if (!tab.pinned && membershipOf(tab) != targetId) {
                lazy.SessionStore.setCustomTabValue(tab, TAB_KEY, targetId);
                cachedMembership.set(tab, targetId);
              }
            }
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
        for (const group of this.browser.tabGroups) {
          group.toggleAttribute(
            "data-workspace-hidden",
            group.tabs.length > 0 &&
              group.tabs.every(tab => this.ownsHidden(tab))
          );
        }
        this.render();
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
};
