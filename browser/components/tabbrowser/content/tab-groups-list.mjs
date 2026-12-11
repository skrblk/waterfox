/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  html,
  nothing,
  repeat,
  styleMap,
} from "chrome://global/content/vendor/lit.all.mjs";
import { MozLitElement } from "chrome://global/content/lit-utils.mjs";
// eslint-disable-next-line import/no-unassigned-import
import "chrome://global/content/elements/moz-button.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  TabMetrics: "moz-src:///browser/components/tabbrowser/TabMetrics.sys.mjs",
});

class TabGroupsList extends MozLitElement {
  static properties = {
    _openGroups: { type: Array, state: true },
    _savedGroups: { type: Array, state: true },
    _defaultGroupName: { type: String, state: true },
    _pinned: { type: Boolean, state: true },
  };

  constructor() {
    super();
    this._openGroups = [];
    this._savedGroups = [];
    this._defaultGroupName = "";
    this._pinned = false;
    this._allowExplicitClose = false;
  }

  createRenderRoot() {
    return this;
  }

  get #win() {
    return this.documentGlobal;
  }

  observe = (_subject, topic) => {
    if (
      topic === "sessionstore-saved-tab-groups-changed" ||
      topic === "sessionstore-closed-objects-changed" ||
      topic === "browser-tabgroup-removed-from-dom"
    ) {
      this.#populate();
    }
  };

  connectedCallback() {
    super.connectedCallback();
    Services.obs.addObserver(this, "sessionstore-saved-tab-groups-changed");
    Services.obs.addObserver(this, "sessionstore-closed-objects-changed");
    Services.obs.addObserver(this, "browser-tabgroup-removed-from-dom");
    this.#populate();
    const panel = this.closest("panel");
    if (panel && !panel._ck3PinWired) {
      panel._ck3PinWired = true;
      panel.addEventListener("popuphiding", e => {
        if (e.target === panel && this._pinned && !this._allowExplicitClose) {
          e.preventDefault();
        }
      });
      panel.addEventListener("popuphidden", e => {
        if (e.target === panel) {
          this._pinned = false;
          this._allowExplicitClose = false;
          this.removeAttribute("closemenu");
        }
      });
      panel.addEventListener(
        "keydown",
        e => {
          if (e.key === "Escape" && this._pinned) {
            this._allowExplicitClose = true;
            this._pinned = false;
            this.removeAttribute("closemenu");
            panel.hidePopup();
          }
        },
        true
      );
    }
  }

  disconnectedCallback() {
    Services.obs.removeObserver(this, "sessionstore-saved-tab-groups-changed");
    Services.obs.removeObserver(this, "sessionstore-closed-objects-changed");
    Services.obs.removeObserver(this, "browser-tabgroup-removed-from-dom");
    super.disconnectedCallback();
  }

  #togglePin(e) {
    e?.stopPropagation();
    this._pinned = !this._pinned;
    if (this._pinned) {
      this.setAttribute("closemenu", "none");
    } else {
      this.removeAttribute("closemenu");
    }
  }

  async firstUpdated() {
    [this._defaultGroupName] = await this.ownerDocument.l10n.formatValues([
      { id: "tab-group-name-default" },
    ]);
  }

  #populate() {
    const win = this.#win;
    this._openGroups = win.gBrowser.getAllTabGroups({
      sortByLastSeenActive: true,
    });
    if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
      this._savedGroups = [];
      return;
    }
    const saved = (win.SessionStore.savedGroups || []).map(g => ({
      ...g,
      _closedSourceType: "saved",
    }));
    const seen = new Set([
      ...this._openGroups.map(g => g.id),
      ...saved.map(g => g.id),
    ]);
    const closed = (
      win.SessionStore.getClosedTabGroups?.({ sourceWindow: win }) || []
    )
      .filter(g => g && !seen.has(g.id))
      .map(g => ({ ...g, _closedSourceType: "closed" }));
    this._savedGroups = [...saved, ...closed].toSorted(
      (a, b) => (b.closedAt || 0) - (a.closedAt || 0)
    );
  }

  #handleGroupClick(event, group, isOpen) {
    const keepOpen =
      this._pinned ||
      event?.ctrlKey ||
      event?.metaKey ||
      event?.shiftKey ||
      event?.button === 1;
    if (!keepOpen) {
      this.closest("panel")?.hidePopup();
    }
    if (isOpen) {
      group.select();
      group.documentGlobal.focus();
    } else {
      if (group._closedSourceType === "closed") {
        this.#win.SessionStore.undoCloseTabGroup(
          this.#win,
          group.id,
          this.#win,
          { select: false }
        );
      } else {
        this.#win.SessionStore.openSavedTabGroup(group.id, this.#win, {
          source: lazy.TabMetrics.METRIC_SOURCE.TAB_OVERFLOW_MENU,
          select: false,
        });
      }
      this.#populate();
    }
  }

  #handleContextMenu(event, isOpen) {
    event.preventDefault();
    const menuId = isOpen
      ? "open-tab-group-context-menu"
      : "saved-tab-group-context-menu";
    const popup = this.ownerDocument.getElementById(menuId);
    popup.openPopupAtScreen(event.screenX, event.screenY, true, event);
  }

  #groupRow(group, isOpen) {
    const groupName = group.name || this._defaultGroupName;
    const style = styleMap({
      "--tab-group-color": `var(--tab-group-color-${group.color})`,
      "--tab-group-color-invert": `var(--tab-group-color-${group.color}-invert)`,
      "--tab-group-color-pale": `var(--tab-group-color-${group.color}-pale)`,
      "--tab-group-background-color": `var(--tab-group-${group.color})`,
    });
    return html`
      <button
        class="tab-group-row subviewbutton"
        closemenu=${this._pinned ? "none" : nothing}
        data-tab-group-id=${group.id}
        data-closed-source-type=${group._closedSourceType || "saved"}
        ?data-saved=${!isOpen}
        data-l10n-id=${!isOpen ? "tab-group-menu-closed-tab-group" : nothing}
        data-l10n-args=${!isOpen
          ? JSON.stringify({ tabGroupName: groupName })
          : nothing}
        style=${style}
        @click=${e => this.#handleGroupClick(e, group, isOpen)}
        @auxclick=${e => {
          if (e.button === 1 && !isOpen) {
            e.preventDefault();
            this.#handleGroupClick(e, group, isOpen);
          }
        }}
        @contextmenu=${e => this.#handleContextMenu(e, isOpen)}
      >
        <img
          class="tab-group-row-icon${isOpen ? "" : " tab-group-icon-closed"}"
          src="chrome://browser/skin/tabbrowser/tab-group-chicklet.svg"
          width="16"
          height="16"
        />
        <span class="tab-group-row-label">${groupName}</span>
      </button>
    `;
  }

  #emptyState() {
    return html`
      <div class="tab-groups-list-empty-state">
        <img
          class="tab-groups-list-empty-state-image"
          src="chrome://browser/skin/illustrations/tab-groups.svg"
          role="presentation"
          alt=""
          loading="lazy"
        />
        <p
          class="tab-groups-list-empty-state-header"
          data-l10n-id="tab-groups-list-empty-header"
        ></p>
        <p
          class="tab-groups-list-empty-state-description"
          data-l10n-id="tab-groups-list-empty-description"
        ></p>
        <moz-button
          type="primary"
          data-l10n-id="tab-groups-list-empty-button"
          @click=${this.#handleCreateTabGroup}
        ></moz-button>
      </div>
    `;
  }

  #handleCreateTabGroup() {
    this.closest("panel")?.hidePopup();
    const win = this.#win;
    const newTab = win.gBrowser.addTrustedTab(win.BROWSER_NEW_TAB_URL);
    win.gBrowser.addTabGroup([newTab], {
      isUserTriggered: true,
      telemetryUserCreateSource:
        lazy.TabMetrics.METRIC_SOURCE.TAB_OVERFLOW_MENU,
    });
  }

  render() {
    if (!this._openGroups.length && !this._savedGroups.length) {
      return this.#emptyState();
    }
    return html`
      <div style="display:flex;align-items:center;gap:4px;">
        <button
          id="tab-groups-list-create-group"
          class="subviewbutton"
          style="flex:1;"
          data-l10n-id="tab-groups-list-create-group-button"
          @click=${this.#handleCreateTabGroup}
        ></button>
        <button
          id="tab-groups-list-pin-button"
          class="subviewbutton"
          closemenu="none"
          aria-pressed=${String(this._pinned)}
          title="Pin panel open to restore multiple closed groups without closing"
          style=${styleMap({
            fontWeight: this._pinned ? "600" : "normal",
            backgroundColor: this._pinned
              ? "color-mix(in srgb, var(--focus-outline-color, AccentColor) 18%, transparent)"
              : "transparent",
          })}
          @click=${e => this.#togglePin(e)}
        >
          ${this._pinned ? "Pinned" : "Pin"}
        </button>
      </div>
      <hr />
      ${repeat(
        this._openGroups,
        group => group.id,
        group => this.#groupRow(group, true)
      )}
      ${repeat(
        this._savedGroups,
        group => group.id,
        group => this.#groupRow(group, false)
      )}
    `;
  }
}

customElements.define("tab-groups-list", TabGroupsList);
