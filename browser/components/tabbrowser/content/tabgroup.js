/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

// This is loaded into chrome windows with the subscript loader. Wrap in
// a block to prevent accidentally leaking globals onto `window`.
{
  const { TabMetrics } = ChromeUtils.importESModule(
    "moz-src:///browser/components/tabbrowser/TabMetrics.sys.mjs"
  );

  class MozTabbrowserTabGroup extends MozXULElement {
    static markup = `
      <vbox class="tab-group-label-container" pack="center">
        <vbox class="tab-group-label-hover-highlight" pack="center">
          <label class="tab-group-label" role="button" />
        </vbox>
      </vbox>
      <html:slot/>
      <vbox class="tab-group-overflow-count-container" pack="center">
        <label class="tab-group-overflow-count" role="button" />
      </vbox>
      `;

    /** @type {string} */
    #defaultGroupName = "";

    /** @type {string} */
    #label;

    /** @type {MozTextLabel} */
    #labelElement;

    /** @type {MozXULElement} */
    #labelContainerElement;

    /** @type {MozTextLabel} */
    #overflowCountLabel;

    /** @type {MozXULElement} */
    overflowContainer;

    /** @type {string} */
    #colorCode;

    /** @type {MutationObserver} */
    #tabChangeObserver;

    /** @type {boolean} */
    #wasCreatedByAdoption = false;

    #observerRemoved = false;

    #logicalMembers = new Set();

    strict = false;
    allowlist = [];
    blocklist = [];

    constructor() {
      super();

      XPCOMUtils.defineLazyPreferenceGetter(
        this,
        "_showTabGroupHoverPreview",
        "browser.tabs.groups.hoverPreview.enabled",
        false
      );
    }

    static get inheritedAttributes() {
      return {
        ".tab-group-label": "text=label,tooltiptext=data-tooltip",
      };
    }

    connectedCallback() {
      // Always set the mutation observer to listen for tab change events, even
      // if we are already initialized.
      // This is needed to ensure events continue to fire even if the tab group is
      // moved from the horizontal to vertical tab layout or vice-versa, which
      // causes the component to be repositioned in the DOM.
      this.#observeTabChanges();

      // Similar to above, always set up TabSelect listener, as this gets
      // removed in disconnectedCallback
      this.documentGlobal.addEventListener("TabSelect", this);
      this.documentGlobal.addEventListener("TabClose", this);
      this.documentGlobal.addEventListener("TabPinned", this);
      this.addEventListener("SplitViewTabChange", this);

      if (this._initialized) {
        return;
      }

      this._initialized = true;
      this.saveOnWindowClose = true;

      this.textContent = "";
      this.appendChild(this.constructor.fragment);
      this.initializeAttributeInheritance();

      Services.obs.addObserver(
        this.resetDefaultGroupName,
        "intl:app-locales-changed"
      );
      this.documentGlobal.addEventListener("unload", this.#removeObserver);

      this.addEventListener("click", this);

      this.#labelElement = this.querySelector(".tab-group-label");
      this.#labelContainerElement = this.querySelector(
        ".tab-group-label-container"
      );
      // Mirroring MozTabbrowserTab
      this.#labelElement.container = gBrowser.tabContainer;
      this.#labelElement.group = this;

      this.#labelContainerElement.addEventListener("mouseover", this);
      this.#labelContainerElement.addEventListener("mouseout", this);
      this.#labelElement.addEventListener("contextmenu", e => {
        e.preventDefault();
        gBrowser.tabGroupMenu.openEditModal(this);
        return false;
      });

      this.#updateLabelAriaAttributes();

      this.overflowContainer = this.querySelector(
        ".tab-group-overflow-count-container"
      );
      this.#overflowCountLabel = this.overflowContainer.querySelector(
        ".tab-group-overflow-count"
      );

      let tabGroupCreateDetail = this.#wasCreatedByAdoption
        ? { isAdoptingGroup: true }
        : {};
      this.dispatchEvent(
        new CustomEvent("TabGroupCreate", {
          bubbles: true,
          detail: tabGroupCreateDetail,
        })
      );
      // Reset `wasCreatedByAdoption` to default of false so that we only
      // claim that a tab group was created by adoption the first time it
      // mounts after getting created by `Tabbrowser.adoptTabGroup`.
      this.#wasCreatedByAdoption = false;
    }

    resetDefaultGroupName = () => {
      this.#defaultGroupName = "";
      this.#updateLabelAriaAttributes();
      this.#updateTooltip();
    };

    #removeObserver = () => {
      if (this.#observerRemoved) {
        return;
      }
      this.#observerRemoved = true;
      Services.obs.removeObserver(
        this.resetDefaultGroupName,
        "intl:app-locales-changed"
      );
    };

    disconnectedCallback() {
      this.documentGlobal.removeEventListener("TabSelect", this);
      this.documentGlobal.removeEventListener("TabClose", this);
      this.documentGlobal.removeEventListener("TabPinned", this);
      this.documentGlobal.removeEventListener("unload", this.#removeObserver);
      this.removeEventListener("SplitViewTabChange", this);
      this.#tabChangeObserver?.disconnect();
      this.#removeObserver();
    }

    appendChild(node) {
      return this.insertBefore(node, this.overflowContainer);
    }

    get persistent() {
      return this.getAttribute("data-persistent") !== "false";
    }

    get effectivePersistent() {
      for (let grp = this; grp; grp = grp.parentGroup) {
        if (!grp.persistent) {
          return false;
        }
      }
      return true;
    }

    set persistent(value) {
      const next = value !== false;
      const prev = this.persistent;
      if (next) {
        this.removeAttribute("data-persistent");
      } else {
        this.setAttribute("data-persistent", "false");
      }
      if (next !== prev && this.isConnected) {
        this.dispatchEvent(
          new CustomEvent("TabGroupUpdate", { bubbles: true })
        );
      }
    }

    get noncontiguous() {
      return this.hasAttribute("noncontiguous");
    }

    set noncontiguous(value) {
      value = !!value;
      if (value == this.noncontiguous) {
        return;
      }
      const members = this.tabs;
      const elements = this.tabsAndSplitViews;
      this.toggleAttribute("noncontiguous", value);
      if (value) {
        for (const tab of members) {
          this.#logicalMembers.add(tab);
          tab._setLogicalGroup(this);
        }
        // Unwrap at the existing location. No member changes strip position.
        let anchor = this;
        for (const element of elements) {
          anchor.after(element);
          anchor = element;
        }
      } else {
        // Turning this option off deliberately gathers the members here.
        for (const element of elements) {
          this.appendChild(element);
        }
        for (const tab of members) {
          tab._setLogicalGroup(null);
          this.#clearLogicalAppearance(tab);
        }
        this.#logicalMembers.clear();
      }
      this._refreshLogicalMembers();
      if (this.isConnected) {
        gBrowser.tabContainer._invalidateCachedTabs();
        gBrowser._updateTabsAfterInsert();
        gBrowser.TreeTabsService.syncTabOrder(this.documentGlobal);
        this.dispatchEvent(new CustomEvent("TabGroupUpdate", { bubbles: true }));
      }
    }

    _addLogicalTabs(elements) {
      const tabs = elements.flatMap(element =>
        gBrowser.isSplitViewWrapper(element) ? element.tabs : [element]
      );
      for (const tab of tabs) {
        const previous = tab.group;
        if (previous == this) {
          continue;
        }
        // A tab cannot remain physically inside another group's container.
        // Unwrap that group too, preserving all of its tabs' positions.
        if (previous && !previous.noncontiguous) {
          previous.noncontiguous = true;
        }
        previous?._removeLogicalTab(tab);
        this.#logicalMembers.add(tab);
        tab._setLogicalGroup(this);
      }
      this._refreshLogicalMembers();
      gBrowser.tabContainer._invalidateCachedTabs();
    }

    _removeLogicalTab(tab) {
      delete tab._initialGroupPolicyState;
      if (!this.#logicalMembers.delete(tab)) {
        return;
      }
      tab._setLogicalGroup(null);
      this.#clearLogicalAppearance(tab);
      this._refreshLogicalMembers();
      gBrowser.tabContainer._invalidateCachedTabs();
    }

    #clearLogicalAppearance(tab) {
      tab.removeAttribute("data-logical-group");
      tab.removeAttribute("data-logical-group-hidden");
      tab.removeAttribute("last-tab-or-split-view");
      tab.removeAttribute("aria-posinset");
      tab.removeAttribute("aria-setsize");
      tab.removeAttribute("aria-level");
      tab.removeAttribute("aria-hidden");
      if (tab.splitview) {
        tab.splitview.removeAttribute("last-tab-or-split-view");
        const allHidden = tab.splitview.tabs.every(
          splitTab => splitTab.group && !splitTab.group.isTabVisibleInGroup(splitTab)
        );
        tab.splitview.toggleAttribute("data-logical-group-hidden", allHidden);
        if (!allHidden) {
          tab.splitview.removeAttribute("aria-hidden");
        }
      }
      for (const name of this.style) {
        if (name.startsWith("--tab-group-")) {
          tab.style.removeProperty(name);
        }
      }
    }

    _refreshLogicalMembers() {
      if (!this.noncontiguous) {
        return;
      }
      const tabs = this.tabs;
      for (let index = 0; index < tabs.length; index++) {
        const tab = tabs[index];
        tab.setAttribute("data-logical-group", this.id);
        tab.setAttribute("aria-posinset", index + 1);
        tab.setAttribute("aria-setsize", tabs.length);
        tab.setAttribute("aria-level", 2);
        tab.toggleAttribute("data-logical-group-hidden", !this.isTabVisibleInGroup(tab));
        if (tab.splitview) {
          tab.splitview.toggleAttribute(
            "data-logical-group-hidden",
            tab.splitview.tabs.every(
              splitTab => splitTab.group && !splitTab.group.isTabVisibleInGroup(splitTab)
            )
          );
        }
        for (const name of this.style) {
          if (name.startsWith("--tab-group-")) {
            tab.style.setProperty(name, this.style.getPropertyValue(name));
          }
        }
        this.#updateTabAriaHidden(tab);
      }
      this.hasActiveTab = tabs.some(tab => tab.selected);
      this.#updateOverflowLabel();
      this.#updateLastTabOrSplitViewAttr();
      gBrowser.tabContainer._invalidateCachedTabs();
      // The header is anchored to the first member, never the other way round.
      const first = tabs[0]?.splitview ?? tabs[0];
      if (this.isConnected && first?.isConnected && first.previousElementSibling != this) {
        first.before(this);
      }
      if (
        this.isConnected &&
        !tabs.length &&
        !this.childGroups.length &&
        this._hadLogicalMembers
      ) {
        this.#promoteChildGroupsOnRemoval();
        this.dispatchEvent(new CustomEvent("TabGroupRemoved", { bubbles: true }));
        this.remove();
        Services.obs.notifyObservers(this, "browser-tabgroup-removed-from-dom");
      }
      this._hadLogicalMembers ||= !!tabs.length;
    }

    #promoteChildGroupsOnRemoval() {
      const outerId = this.parentGroupId;
      for (const child of this.childGroups) {
        child.parentGroupId = outerId;
      }
    }

    #observeTabChanges() {
      if (!this.#tabChangeObserver) {
        this.#tabChangeObserver = new window.MutationObserver(mutations => {
          if (this.noncontiguous) {
            this._refreshLogicalMembers();
            return;
          }
          if (!this.tabs.length && !this.childGroups.length) {
            this.#promoteChildGroupsOnRemoval();
            this.dispatchEvent(
              new CustomEvent("TabGroupRemoved", { bubbles: true })
            );
            this.remove();
            Services.obs.notifyObservers(
              this,
              "browser-tabgroup-removed-from-dom"
            );
          } else {
            let tabs = this.tabs;
            let tabCount = tabs.length;
            let hasActiveTab = false;
            tabs.forEach((tab, index) => {
              if (tab.selected) {
                hasActiveTab = true;
              }

              // Renumber tabs so that a11y tools can tell users that a given
              // tab is "2 of 7" in the group, for example.
              tab.setAttribute("aria-posinset", index + 1);
              tab.setAttribute("aria-setsize", tabCount);
            });
            this.hasActiveTab = hasActiveTab;
            this.#updateOverflowLabel();
            this.#updateLastTabOrSplitViewAttr();
          }
          for (const mutation of mutations) {
            for (const addedNode of mutation.addedNodes) {
              if (gBrowser.isTab(addedNode)) {
                this.#updateTabAriaHidden(addedNode);
              } else if (gBrowser.isSplitViewWrapper(addedNode)) {
                for (const splitViewTab of addedNode.tabs) {
                  this.#updateTabAriaHidden(splitViewTab);
                }
              }
            }
            for (const removedNode of mutation.removedNodes) {
              if (gBrowser.isTab(removedNode)) {
                this.#updateTabAriaHidden(removedNode);
              } else if (gBrowser.isSplitViewWrapper(removedNode)) {
                for (const splitViewTab of removedNode.tabs) {
                  this.#updateTabAriaHidden(splitViewTab);
                }
              }
            }
          }
        });
      }
      this.#tabChangeObserver.observe(this, { childList: true });
    }

    get color() {
      return this.#colorCode;
    }

    set color(code) {
      let diff = code !== this.#colorCode;
      this.#colorCode = code;
      this.style.setProperty(
        "--tab-group-color",
        `var(--tab-group-color-${code})`
      );
      this.style.setProperty(
        "--tab-group-color-invert",
        Services.prefs.getBoolPref("browser.nova.enabled")
          ? `var(--tab-group-${code}-invert)`
          : `var(--tab-group-color-${code}-invert)`
      );
      this.style.setProperty(
        "--tab-group-color-pale",
        `var(--tab-group-color-${code}-pale)`
      );
      this.style.setProperty(
        "--tab-group-background-color",
        `var(--tab-group-${code})`
      );
      this.style.setProperty(
        "--tab-group-text-color",
        `var(--tab-group-${code}-text)`
      );
      this.style.setProperty(
        "--tab-group-text-color-invert",
        `var(--tab-group-${code}-text-invert)`
      );
      this.style.setProperty(
        "--tab-group-background-color-hover",
        `var(--tab-group-${code}-hover)`
      );
      if (diff) {
        this._refreshLogicalMembers();
        this.dispatchEvent(
          new CustomEvent("TabGroupUpdate", { bubbles: true })
        );
      }
    }

    get defaultGroupName() {
      if (!this.#defaultGroupName) {
        this.#defaultGroupName = gBrowser.tabLocalization.formatValueSync(
          "tab-group-name-default"
        );
      }
      return this.#defaultGroupName;
    }

    get id() {
      return this.getAttribute("id");
    }

    set id(val) {
      this.setAttribute("id", val);
    }

    /**
     * @returns {boolean}
     */
    get hasActiveTab() {
      return this.hasAttribute("hasactivetab");
    }

    /**
     * @param {boolean} val
     */
    set hasActiveTab(val) {
      this.toggleAttribute("hasactivetab", val);
    }

    get label() {
      return this.#label;
    }

    set label(val) {
      let diff = val !== this.#label;
      this.#label = val;

      // If the group name is empty, use a zero width space so we
      // always create a text node and get consistent layout.
      this.setAttribute("label", val || "\u200b");
      this.#updateLabelAriaAttributes();
      this.#updateTooltip();
      if (diff) {
        this.dispatchEvent(
          new CustomEvent("TabGroupUpdate", { bubbles: true })
        );
      }
    }

    // alias for label
    get name() {
      return this.label;
    }

    set name(newName) {
      this.label = newName;
    }

    get collapsed() {
      return this.hasAttribute("collapsed");
    }

    set collapsed(val) {
      if (!!val == this.collapsed) {
        return;
      }
      if (val) {
        for (let tab of this.subtreeTabs) {
          // Unlock tab sizes.
          tab.style.maxWidth = "";
        }
      }
      this.toggleAttribute("collapsed", val);
      MozTabbrowserTabGroup.refreshHierarchy(this.documentGlobal);
      this.#updateLabelAriaAttributes();
      this.#updateTooltip();
      this.#updateOverflowLabel();
      for (const tab of this.subtreeTabs) {
        tab.group?.#updateTabAriaHidden(tab);
      }
      this._refreshLogicalMembers();
      for (const desc of this.descendantGroups) {
        desc._refreshLogicalMembers();
      }
      gBrowser.tabContainer._invalidateCachedVisibleTabs();
      gBrowser.tabContainer.previewPanel?.deactivate(this, { force: true });
      const eventName = val ? "TabGroupCollapse" : "TabGroupExpand";
      this.dispatchEvent(new CustomEvent(eventName, { bubbles: true }));

      let pendingAnimationPromises = this.subtreeTabs.flatMap(tab =>
        tab
          .getAnimations()
          .filter(anim =>
            ["min-width", "max-width"].includes(anim.transitionProperty)
          )
          .map(anim => anim.finished)
      );
      Promise.allSettled(pendingAnimationPromises).then(() => {
        this.dispatchEvent(
          new CustomEvent("TabGroupAnimationComplete", { bubbles: true })
        );
      });
    }

    #lastAddedTo = 0;
    get lastSeenActive() {
      return Math.max(
        this.#lastAddedTo,
        ...this.subtreeTabs.map(t => t.lastSeenActive)
      );
    }

    async #updateLabelAriaAttributes() {
      let tabGroupName = this.#label || this.defaultGroupName;

      this.#labelElement?.setAttribute("aria-label", tabGroupName);
      this.#labelElement?.setAttribute("aria-level", 1);

      let tabGroupDescriptionL10nID;
      if (this.collapsed) {
        this.#labelElement?.setAttribute("aria-haspopup", "menu");
        this.#labelElement?.setAttribute("aria-expanded", "false");
        tabGroupDescriptionL10nID = this.hasAttribute("previewpanelactive")
          ? "tab-group-preview-open-description"
          : "tab-group-preview-closed-description";
      } else {
        this.#labelElement?.removeAttribute("aria-haspopup");
        this.#labelElement?.setAttribute("aria-expanded", "true");
        tabGroupDescriptionL10nID = "tab-group-description";
      }
      let tabGroupDescription = await gBrowser.tabLocalization.formatValue(
        tabGroupDescriptionL10nID,
        {
          tabGroupName,
        }
      );
      this.#labelElement?.setAttribute("aria-description", tabGroupDescription);
    }

    async #updateTooltip() {
      // Disable the tooltip for collapsed groups when tab group hover preview is enabled
      if (this._showTabGroupHoverPreview && this.collapsed) {
        delete this.dataset.tooltip;
        return;
      }

      let tabGroupName = this.#label || this.defaultGroupName;
      let tooltipKey = this.collapsed
        ? "tab-group-label-tooltip-collapsed"
        : "tab-group-label-tooltip-expanded";
      await gBrowser.tabLocalization
        .formatValue(tooltipKey, {
          tabGroupName,
        })
        .then(result => {
          this.dataset.tooltip = result;
        });
    }

    /**
     * @param {MozTabbrowserTab} tab
     */
    #updateTabAriaHidden(tab) {
      if (tab.splitview) {
        if (
          tab.group?.collapsed &&
          !tab.splitview.tabs.some(splitViewTab => splitViewTab.selected)
        ) {
          tab.splitview.setAttribute("aria-hidden", "true");
        } else {
          tab.splitview.removeAttribute("aria-hidden");
        }
      } else if (tab.group?.collapsed && !tab.selected) {
        tab.setAttribute("aria-hidden", "true");
      } else {
        tab.removeAttribute("aria-hidden");
      }
    }

    #updateOverflowLabel() {
      // When a group containing the active tab is collapsed,
      // the overflow count displays the number of additional tabs
      // in the group adjacent to the active tab.
      if (this.overflowContainer) {
        let overflowCountLabel = this.overflowContainer.querySelector(
          ".tab-group-overflow-count"
        );
        let tabs = this.tabs;
        let tabCount = tabs.length;
        const overflowOffset =
          this.hasActiveTab && gBrowser.selectedTab.splitview ? 2 : 1;

        this.toggleAttribute("hasmultipletabs", tabCount > overflowOffset);

        gBrowser.tabLocalization
          .formatValue("tab-group-overflow-count", {
            tabCount: tabCount - overflowOffset,
          })
          .then(result => (overflowCountLabel.textContent = result));
        gBrowser.tabLocalization
          .formatValue("tab-group-overflow-count-tooltip", {
            tabCount: tabCount - overflowOffset,
          })
          .then(result => {
            overflowCountLabel.setAttribute("tooltiptext", result);
            overflowCountLabel.setAttribute("aria-description", result);
          });
      }
    }

    #updateLastTabOrSplitViewAttr() {
      const LAST_ITEM_ATTRIBUTE = "last-tab-or-split-view";
      let lastTab = this.tabs[this.tabs.length - 1];
      let currentLastTabOrSplitView = lastTab
        ? lastTab.splitview || lastTab
        : null;

      for (const prev of this.querySelectorAll(`[${LAST_ITEM_ATTRIBUTE}]`)) {
        if (prev !== currentLastTabOrSplitView) {
          prev.removeAttribute(LAST_ITEM_ATTRIBUTE);
        }
      }
      for (const member of this.#logicalMembers) {
        for (const candidate of [member, member.splitview]) {
          if (candidate && candidate !== currentLastTabOrSplitView) {
            candidate.removeAttribute(LAST_ITEM_ATTRIBUTE);
          }
        }
      }
      if (currentLastTabOrSplitView) {
        currentLastTabOrSplitView.setAttribute(LAST_ITEM_ATTRIBUTE, true);
      }
    }

    /**
     * @returns {MozTabbrowserTab[]}
     */
    get tabs() {
      if (this.noncontiguous) {
        return [...this.#logicalMembers].sort((a, b) =>
          a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
        );
      }
      let childrenArray = Array.from(this.children);
      for (let i = childrenArray.length - 1; i >= 0; i--) {
        if (childrenArray[i].tagName == "tab-split-view-wrapper") {
          childrenArray.splice(i, 1, ...childrenArray[i].tabs);
        }
      }
      return childrenArray.filter(node => node.matches("tab"));
    }

    /**
     * @returns {MozTabbrowserTab|MozTabSplitViewWrapper[]}
     */
    get tabsAndSplitViews() {
      if (this.noncontiguous) {
        return [...new Set(this.tabs.map(tab => tab.splitview ?? tab))];
      }
      return Array.from(this.children).filter(
        node => node.matches("tab") || node.tagName == "tab-split-view-wrapper"
      );
    }

    get visible() {
      return (
        this.isConnected &&
        !this.hasAttribute("data-workspace-hidden") &&
        !this.hasAttribute("data-tree-hidden") &&
        !this.hasAttribute("data-ancestor-group-collapsed") &&
        !this.hasAttribute("data-ancestor-group-moving")
      );
    }

    get workspaceId() {
      return this.getAttribute("data-workspace-id") || null;
    }

    set workspaceId(val) {
      if (val) {
        this.setAttribute("data-workspace-id", String(val));
      } else {
        this.removeAttribute("data-workspace-id");
      }
    }

    get parentGroupId() {
      return this.getAttribute("parentgroupid") || null;
    }

    set parentGroupId(val) {
      const next = val ? String(val) : null;
      if (next === this.parentGroupId) {
        return;
      }
      if (next) {
        if (next === this.id) {
          return;
        }
        let cursor = gBrowser.getTabGroupById(next);
        let hops = 0;
        while (cursor && hops++ < 32) {
          if (cursor === this || cursor.id === this.id) {
            return;
          }
          const pid = cursor.parentGroupId;
          cursor = pid ? gBrowser.getTabGroupById(pid) : null;
        }
        this.setAttribute("parentgroupid", next);
      } else {
        this.removeAttribute("parentgroupid");
      }
      if (this.isConnected) {
        MozTabbrowserTabGroup.refreshHierarchy(this.documentGlobal);
        gBrowser.tabContainer._invalidateCachedTabs();
        gBrowser.tabContainer._invalidateCachedVisibleTabs();
        this.dispatchEvent(new CustomEvent("TabGroupUpdate", { bubbles: true }));
      }
    }

    get parentGroup() {
      const pid = this.parentGroupId;
      if (!pid || pid === this.id) {
        return null;
      }
      const parent = gBrowser.getTabGroupById(pid);
      if (!parent || parent === this) {
        return null;
      }
      return parent;
    }

    get childGroups() {
      const myId = this.id;
      if (!myId) {
        return [];
      }
      return gBrowser.tabGroups.filter(
        group => group !== this && group.parentGroupId === myId
      );
    }

    get descendantGroups() {
      const result = [];
      const seen = new Set([this]);
      const visit = group => {
        for (const child of group.childGroups) {
          if (!seen.has(child)) {
            seen.add(child);
            result.push(child);
            visit(child);
          }
        }
      };
      visit(this);
      return result;
    }

    get groupDepth() {
      let depth = 0;
      const seen = new Set([this]);
      let cur = this.parentGroup;
      while (cur && !seen.has(cur) && depth < 16) {
        seen.add(cur);
        depth++;
        cur = cur.parentGroup;
      }
      return depth;
    }

    get subtreeGroups() {
      return [this, ...this.descendantGroups];
    }

    get subtreeTabs() {
      const out = [...this.tabs];
      for (const child of this.descendantGroups) {
        out.push(...child.tabs);
      }
      return out;
    }

    get allDescendantTabs() {
      return this.subtreeTabs;
    }

    get parentTabId() {
      return this.getAttribute("parenttabid") || null;
    }

    set parentTabId(val) {
      const next = val ? String(val) : null;
      if (next === this.parentTabId) {
        return;
      }
      if (next) {
        this.setAttribute("parenttabid", next);
      } else {
        this.removeAttribute("parenttabid");
      }
      if (this.isConnected) {
        MozTabbrowserTabGroup.refreshHierarchy(this.documentGlobal);
        this.dispatchEvent(new CustomEvent("TabGroupUpdate", { bubbles: true }));
      }
    }

    get parentTab() {
      const guid = this.parentTabId;
      if (!guid) {
        return null;
      }
      const store = gBrowser.TreeTabsStore;
      if (!store?.getTabGuid) {
        return null;
      }
      return (
        gBrowser.tabs.find(
          tab => !tab.closing && store.getTabGuid(tab) === guid
        ) || null
      );
    }

    static refreshHierarchy(win = window) {
      const gb = win?.gBrowser;
      if (!gb?.tabGroups) {
        return;
      }
      const byId = new Map(gb.tabGroups.map(g => [g.id, g]));
      for (const group of gb.tabGroups) {
        let depth = 0;
        let ancestorCollapsed = false;
        let ancestorMoving = false;
        const seen = new Set([group.id]);
        let pid = group.getAttribute("parentgroupid") || null;
        while (pid && !seen.has(pid) && depth < 16) {
          const parent = byId.get(pid);
          if (!parent) {
            group.removeAttribute("parentgroupid");
            break;
          }
          seen.add(pid);
          depth++;
          if (parent.collapsed) {
            ancestorCollapsed = true;
          }
          if (parent.isBeingDragged) {
            ancestorMoving = true;
          }
          pid = parent.getAttribute("parentgroupid") || null;
        }
        if (depth > 0) {
          group.setAttribute("data-group-depth", String(depth));
          group.style.setProperty("--group-depth", String(depth));
        } else {
          group.removeAttribute("data-group-depth");
          group.style.removeProperty("--group-depth");
        }
        group.toggleAttribute("data-ancestor-group-collapsed", ancestorCollapsed);
        group.toggleAttribute("data-ancestor-group-moving", ancestorMoving);
      }
    }

    nestIntoGroup(targetGroup) {
      if (
        !targetGroup ||
        targetGroup === this ||
        targetGroup.documentGlobal !== this.documentGlobal
      ) {
        return false;
      }
      if (this.descendantGroups.includes(targetGroup)) {
        return false;
      }
      const pTab = this.parentTab;
      if (pTab && pTab.group !== targetGroup) {
        this.detachFromParentTab();
      }
      this.parentGroupId = targetGroup.id;
      const targetBlock = targetGroup.subtreeGroups.filter(
        g => g !== this && !this.descendantGroups.includes(g)
      );
      const anchorGroup = targetBlock.at(-1) || targetGroup;
      const anchorNode = anchorGroup.noncontiguous
        ? anchorGroup.tabsAndSplitViews.at(-1) || anchorGroup
        : anchorGroup;
      const movingBlock = this.subtreeGroups;
      let curAnchor = anchorNode;
      for (const grp of movingBlock) {
        if (curAnchor && curAnchor !== grp) {
          curAnchor.after(grp);
        }
        if (grp.noncontiguous) {
          let memberAnchor = grp;
          for (const el of grp.tabsAndSplitViews) {
            if (memberAnchor !== el && !el.contains?.(memberAnchor)) {
              memberAnchor.after(el);
            }
            memberAnchor = el;
          }
          curAnchor = memberAnchor;
        } else {
          curAnchor = grp;
        }
      }
      const ws = gBrowser.TreeTabsWorkspaces?.getController?.(this.documentGlobal);
      if (ws) {
        const targetWs =
          (targetGroup.allDescendantTabs.find(t => !t.pinned) &&
            ws.membership(targetGroup.allDescendantTabs.find(t => !t.pinned))) ||
          targetGroup.workspaceId ||
          ws.state.active;
        this.workspaceId = targetWs;
        const movingTabs = this.allDescendantTabs;
        if (
          movingTabs.length &&
          movingTabs.some(t => !t.pinned && ws.membership(t) !== targetWs)
        ) {
          ws.moveTabsToWorkspace(movingTabs, targetWs, { switchToTarget: false });
        } else {
          ws.apply();
        }
      }
      MozTabbrowserTabGroup.refreshHierarchy(this.documentGlobal);
      gBrowser.tabContainer._invalidateCachedTabs();
      gBrowser.tabContainer._invalidateCachedVisibleTabs();
      gBrowser._updateTabsAfterInsert();
      Services.obs.notifyObservers(
        { wrappedJSObject: { window: this.documentGlobal } },
        "tree-tabs-structure-changed"
      );
      return true;
    }

    unnestFromParentGroup() {
      const parent = this.parentGroup;
      if (!parent) {
        return false;
      }
      const outerParent = parent.parentGroup;
      let rootGroup = parent;
      while (rootGroup.parentGroup && !outerParent) {
        rootGroup = rootGroup.parentGroup;
      }
      const targetOuterBlock = [parent, ...parent.descendantGroups].filter(
        g => g !== this && !this.descendantGroups.includes(g)
      );
      const afterGroup = targetOuterBlock.at(-1) || parent;
      const afterNode = afterGroup.noncontiguous
        ? afterGroup.tabsAndSplitViews.at(-1) || afterGroup
        : afterGroup;
      this.parentGroupId = outerParent ? outerParent.id : null;
      const movingBlock = [this, ...this.descendantGroups];
      let curAnchor = afterNode;
      for (const grp of movingBlock) {
        if (curAnchor && curAnchor !== grp) {
          curAnchor.after(grp);
        }
        if (grp.noncontiguous) {
          let memberAnchor = grp;
          for (const el of grp.tabsAndSplitViews) {
            if (memberAnchor !== el && !el.contains?.(memberAnchor)) {
              memberAnchor.after(el);
            }
            memberAnchor = el;
          }
          curAnchor = memberAnchor;
        } else {
          curAnchor = grp;
        }
      }
      MozTabbrowserTabGroup.refreshHierarchy(this.documentGlobal);
      gBrowser.tabContainer._invalidateCachedTabs();
      gBrowser.tabContainer._invalidateCachedVisibleTabs();
      gBrowser._updateTabsAfterInsert();
      Services.obs.notifyObservers(
        { wrappedJSObject: { window: this.documentGlobal } },
        "tree-tabs-structure-changed"
      );
      return true;
    }

    attachUnderTab(parentTab) {
      if (
        !parentTab ||
        !gBrowser.isTab(parentTab) ||
        parentTab.pinned ||
        parentTab.closing ||
        parentTab.documentGlobal !== this.documentGlobal
      ) {
        return false;
      }
      const allMyTabs = new Set(this.allDescendantTabs);
      if (allMyTabs.has(parentTab)) {
        return false;
      }
      const service = gBrowser.TreeTabsService;
      if (service?.enabled) {
        for (const anc of service.getAncestors(parentTab)) {
          if (allMyTabs.has(anc)) {
            return false;
          }
        }
      }
      const guid = gBrowser.TreeTabsStore?.getTabGuid?.(parentTab, {
        create: true,
      });
      if (!guid) {
        return false;
      }
      if (
        parentTab.group &&
        parentTab.group !== this &&
        !this.descendantGroups.includes(parentTab.group)
      ) {
        if (!parentTab.group.noncontiguous) {
          const lastInOuter = parentTab.group.tabs.at(-1);
          const parentSubtree = service?.enabled
            ? [parentTab, ...service.getDescendants(parentTab)]
            : [parentTab];
          if (lastInOuter && !parentSubtree.includes(lastInOuter)) {
            parentTab.group.noncontiguous = true;
          }
        }
        this.parentGroupId = parentTab.group.id;
      } else if (!parentTab.group && this.parentGroupId) {
        this.parentGroupId = null;
      }
      this.parentTabId = guid;

      if (service?.enabled) {
        const rootMembers = this.tabs.filter(tab => {
          const p = service.getParent(tab);
          return !p || !allMyTabs.has(p);
        });
        let prevChild = service.getChildren(parentTab).findLast(
          c => !allMyTabs.has(c)
        ) || null;
        for (const member of rootMembers) {
          service.attachTab(
            member,
            parentTab,
            prevChild ? { insertAfter: prevChild } : { index: 0 }
          );
          prevChild = member;
        }
      }

      const existingDescendants = service?.enabled
        ? service.getDescendants(parentTab).filter(t => !allMyTabs.has(t))
        : [];
      let anchor = existingDescendants.at(-1) || parentTab;
      anchor = anchor.splitview || anchor;
      if (
        anchor.group &&
        !anchor.group.noncontiguous &&
        anchor.group !== this &&
        anchor.group.tabs.at(-1) === (anchor.tabs?.at(-1) || anchor)
      ) {
        anchor = anchor.group;
      }
      const movingBlock = [this, ...this.descendantGroups];
      let curAnchor = anchor;
      for (const grp of movingBlock) {
        if (curAnchor && curAnchor !== grp && !grp.contains(curAnchor)) {
          curAnchor.after(grp);
        }
        if (grp.noncontiguous) {
          let memberAnchor = grp;
          for (const el of grp.tabsAndSplitViews) {
            if (memberAnchor !== el && !el.contains?.(memberAnchor)) {
              memberAnchor.after(el);
            }
            memberAnchor = el;
          }
          curAnchor = memberAnchor;
        } else {
          curAnchor = grp;
        }
      }

      MozTabbrowserTabGroup.refreshHierarchy(this.documentGlobal);
      gBrowser.tabContainer._invalidateCachedTabs();
      gBrowser.tabContainer._invalidateCachedVisibleTabs();
      gBrowser._updateTabsAfterInsert();
      Services.obs.notifyObservers(
        { wrappedJSObject: { window: this.documentGlobal } },
        "tree-tabs-structure-changed"
      );
      return true;
    }

    detachFromParentTab() {
      if (!this.parentTabId) {
        return false;
      }
      const oldParent = this.parentTab;
      this.parentTabId = null;
      const service = gBrowser.TreeTabsService;
      if (service?.enabled && oldParent) {
        const allMyTabs = new Set(this.allDescendantTabs);
        for (const member of this.tabs) {
          if (service.getParent(member) === oldParent) {
            service.detachTab(member);
          } else {
            const p = service.getParent(member);
            if (p && !allMyTabs.has(p)) {
              service.detachTab(member);
            }
          }
        }
      }
      MozTabbrowserTabGroup.refreshHierarchy(this.documentGlobal);
      Services.obs.notifyObservers(
        { wrappedJSObject: { window: this.documentGlobal } },
        "tree-tabs-structure-changed"
      );
      return true;
    }

    /**
     * @param {MozTabbrowserTab} tab
     * @returns {boolean}
     */
    isTabVisibleInGroup(tab) {
      if (
        this.isBeingDragged ||
        this.hasAttribute("data-ancestor-group-moving") ||
        this.hasAttribute("data-workspace-hidden") ||
        (this.hasAttribute("data-tree-hidden") &&
          gBrowser.tabContainer?.verticalMode)
      ) {
        return false;
      }
      const isSelected =
        tab.selected || tab.multiselected || tab.splitview?.hasActiveTab;
      if ((this.collapsed || this.hasAttribute("data-ancestor-group-collapsed")) && !isSelected) {
        return false;
      }
      return true;
    }

    /**
     * @returns {MozTextLabel}
     */
    get labelElement() {
      return this.#labelElement;
    }

    /**
     * @returns {MozXULElement}
     */
    get labelContainerElement() {
      return this.#labelContainerElement;
    }

    get overflowCountLabel() {
      return this.#overflowCountLabel;
    }

    /**
     * @param {boolean} value
     */
    set wasCreatedByAdoption(value) {
      this.#wasCreatedByAdoption = value;
    }

    /**
     * @returns {boolean}
     */
    get isBeingDragged() {
      return this.hasAttribute("movingtabgroup");
    }

    /**
     * @param {boolean} val
     */
    set isBeingDragged(val) {
      this.toggleAttribute("movingtabgroup", val);
      MozTabbrowserTabGroup.refreshHierarchy(this.documentGlobal);
      this._refreshLogicalMembers();
      for (const desc of this.descendantGroups) {
        desc._refreshLogicalMembers();
      }
    }

    /**
     * @returns {boolean}
     */
    get hoverPreviewPanelActive() {
      return this.hasAttribute("previewpanelactive");
    }

    /**
     * @param {boolean} val
     */
    set hoverPreviewPanelActive(val) {
      this.toggleAttribute("previewpanelactive", val);
      this.#updateLabelAriaAttributes();
    }

    /**
     * add tabs to the group
     *
     * @param {MozTabbrowserTab[] | MozSplitViewWrapper} tabsOrSplitViews
     * @param {TabMetricsContext} [metricsContext]
     *   Optional context to record for metrics purposes.
     */
    addTabs(tabsOrSplitViews, metricsContext = null) {
      for (let tabOrSplitView of tabsOrSplitViews) {
        if (gBrowser.isSplitViewWrapper(tabOrSplitView)) {
          for (const splitTab of tabOrSplitView.tabs) {
            delete splitTab._initialGroupPolicyState;
            delete splitTab._rejectedByGroupPolicy;
          }
          let splitViewToMove =
            this.documentGlobal === tabOrSplitView.documentGlobal
              ? tabOrSplitView
              : gBrowser.adoptSplitView(tabOrSplitView, {
                  tabIndex: gBrowser.tabs.at(-1)._tPos + 1,
                });
          gBrowser.moveSplitViewToExistingGroup(
            splitViewToMove,
            this,
            metricsContext
          );
        } else {
          delete tabOrSplitView._initialGroupPolicyState;
          delete tabOrSplitView._rejectedByGroupPolicy;
          if (tabOrSplitView.pinned) {
            tabOrSplitView.documentGlobal.gBrowser.unpinTab(tabOrSplitView);
          }
          let tabToMove =
            this.documentGlobal === tabOrSplitView.documentGlobal
              ? tabOrSplitView
              : gBrowser.adoptTab(tabOrSplitView, {
                  tabIndex: gBrowser.tabs.at(-1)._tPos + 1,
                  selectTab: tabOrSplitView.selected,
                });
          gBrowser.moveTabToExistingGroup(tabToMove, this, metricsContext);
        }
      }
      this.#lastAddedTo = Date.now();
    }

    /**
     * Remove all tabs from the group and delete the group.
     *
     * @param {TabMetricsContext} [metricsContext]
     */
    ungroupTabs(
      metricsContext = {
        isUserTriggered: false,
        telemetrySource: TabMetrics.METRIC_SOURCE.UNKNOWN,
      }
    ) {
      this.#promoteChildGroupsOnRemoval();
      this.dispatchEvent(
        new CustomEvent("TabGroupUngroup", {
          bubbles: true,
          detail: metricsContext,
        })
      );
      if (!this.tabsAndSplitViews.length) {
        this.dispatchEvent(
          new CustomEvent("TabGroupRemoved", { bubbles: true })
        );
        this.remove();
        Services.obs.notifyObservers(this, "browser-tabgroup-removed-from-dom");
        MozTabbrowserTabGroup.refreshHierarchy(this.documentGlobal);
        return;
      }
      for (let i = this.tabsAndSplitViews.length - 1; i >= 0; i--) {
        if (gBrowser.isSplitViewWrapper(this.tabsAndSplitViews[i])) {
          gBrowser.ungroupSplitView(this.tabsAndSplitViews[i]);
        } else if (gBrowser.isTab(this.tabsAndSplitViews[i])) {
          gBrowser.ungroupTab(this.tabsAndSplitViews[i]);
        }
      }
      MozTabbrowserTabGroup.refreshHierarchy(this.documentGlobal);
    }

    /**
     * Save group data to session store.
     *
     * @param {object} [options]
     * @param {boolean} [options.isUserTriggered]
     *   Whether or not the save operation was explicitly called by the user.
     *   Used for telemetry. Default is false.
     * @returns {boolean} Whether the group was saved.
     */
    save({ isUserTriggered = false } = {}) {
      if (!this.effectivePersistent || !SessionStore.addSavedTabGroup(this)) {
        return false;
      }
      this.dispatchEvent(
        new CustomEvent("TabGroupSaved", {
          bubbles: true,
          detail: { isUserTriggered },
        })
      );
      return true;
    }

    saveAndClose({ isUserTriggered } = {}) {
      if (this.save({ isUserTriggered })) {
        gBrowser.removeTabGroup(this);
      }
    }

    /**
     * @param {PointerEvent} event
     */
    on_click(event) {
      let isToggleElement =
        event.target === this.#labelElement ||
        event.target === this.#overflowCountLabel;
      if (isToggleElement && event.button === 0) {
        event.preventDefault();
        this.collapsed = !this.collapsed;
        gBrowser.tabGroupMenu.close();

        /** @type {GleanCounter} */
        let interactionMetric = this.collapsed
          ? Glean.tabgroup.groupInteractions.collapse
          : Glean.tabgroup.groupInteractions.expand;
        interactionMetric.add(1);
      }
    }

    /**
     * @param {CustomEvent} event
     */
    on_mouseover(event) {
      // Only fire the event if we are entering the tab group label.
      // mouseover also fires events when moving between elements inside the tab group.
      if (!this.#labelContainerElement.contains(event.relatedTarget)) {
        this.#labelElement.dispatchEvent(
          new CustomEvent("TabGroupLabelHoverStart", { bubbles: true })
        );
      }
    }

    /**
     * @param {CustomEvent} event
     */
    on_mouseout(event) {
      // Only fire the event if we are leaving the tab group label.
      // mouseout also fires events when moving between elements inside the tab group.
      if (!this.#labelContainerElement.contains(event.relatedTarget)) {
        this.#labelElement.dispatchEvent(
          new CustomEvent("TabGroupLabelHoverEnd", { bubbles: true })
        );
      }
    }

    /**
     * @param {CustomEvent} event
     */
    on_TabSelect(event) {
      const previousTab = event.detail?.previousTab;
      const isTargetInGroup = event.target?.group === this;
      const wasPreviousInGroup = previousTab?.group === this;
      if (!isTargetInGroup && !wasPreviousInGroup && !this.hasActiveTab) {
        return;
      }
      this.hasActiveTab = isTargetInGroup;
      if (isTargetInGroup) {
        this.#updateTabAriaHidden(event.target);
      }
      if (wasPreviousInGroup) {
        this.#updateTabAriaHidden(previousTab);
      }

      if (this.noncontiguous) {
        this._refreshLogicalMembers();
      } else {
        this.#updateOverflowLabel();
      }
    }

    on_TabClose(event) {
      if (event.target.group == this && this.noncontiguous) {
        // SessionStore collects the closing tab's group before membership ends.
        queueMicrotask(() => this._removeLogicalTab(event.target));
      }
    }

    on_TabPinned(event) {
      if (event.target.group == this && this.noncontiguous) {
        this._removeLogicalTab(event.target);
      }
    }

    on_SplitViewTabChange(event) {
      for (const splitViewTab of event.target.tabs) {
        this.#updateTabAriaHidden(splitViewTab);
      }

      this.#updateOverflowLabel();
    }

    /**
     * If one of this group's tabs is the selected tab, this will do nothing.
     * Otherwise, it will expand the group if collapsed, and select the first
     * tab in its list.
     */
    select() {
      let anc = this.parentGroup;
      let guard = 0;
      while (anc && guard++ < 16) {
        anc.collapsed = false;
        anc = anc.parentGroup;
      }
      this.collapsed = false;
      const candidates = this.allDescendantTabs;
      if (!candidates.length || candidates.includes(gBrowser.selectedTab)) {
        return;
      }
      gBrowser.selectedTab = candidates[0];
    }
  }

  window.MozTabbrowserTabGroup = MozTabbrowserTabGroup;
  customElements.define("tab-group", MozTabbrowserTabGroup);
}
