/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* global gSubDialog */

import MozInputNumber from "chrome://global/content/elements/moz-input-number.mjs";
import { Preferences } from "chrome://global/content/preferences/Preferences.mjs";
import { SettingGroupManager } from "chrome://browser/content/preferences/config/SettingGroupManager.mjs";

const TABBAR_POSITION_PREF = "browser.tabs.toolbarposition";
const BOOKMARKS_POSITION_PREF = "browser.bookmarks.toolbarposition";
const VERTICAL_TABS_PREF = "sidebar.verticalTabs";
const SIDEBAR_AUTO_HIDE_PREF = "sidebar.autoHide";
const SIDEBAR_VISIBILITY_PREF = "sidebar.visibility";
const AUTO_GROUP_PREF = "browser.tabs.autoGroupNewTabs";
const PLACEMENT_PREF = "browser.tabs.autoGroupNewTabs.placement";
const BG_DEFER_DEFAULT_PREF = "browser.tabs.deferBackgroundLoad.default";
const BG_DEFER_EXTENSIONS_PREF =
  "browser.tabs.deferBackgroundLoad.applyToExtensions";
const BG_DEFER_RULES_PREF = "browser.tabs.deferBackgroundLoad.rules";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  BackgroundTabDeferral: "resource:///modules/BackgroundTabDeferral.sys.mjs",
});

const TREE_ENABLED_PREF = "browser.tabs.verticalTabs.tree.enabled";
const TREE_MAX_DEPTH_PREF = "browser.tabs.verticalTabs.tree.maxDepth";
const TREE_INDENT_PREF = "browser.tabs.verticalTabs.tree.indentPx";
const MAX_INT_PREF = 2147483647;
let lastTreeMaxDepth = 6;

/** moz-input-number does not yet forward numeric bounds or validate changes. */
class WaterfoxInputInteger extends MozInputNumber {
  static properties = { min: { type: Number } };

  constructor() {
    super();
    this.min = 0;
    this.required = true;
  }

  updated(changedProperties) {
    super.updated(changedProperties);
    this.inputEl.required = true;
    this.inputEl.min = this.min;
    this.inputEl.max = MAX_INT_PREF;
    this.inputEl.step = 1;
  }

  redispatchEvent(event) {
    if (event.type == "change" && !this.inputEl.reportValidity()) {
      event.stopPropagation();
      return;
    }
    super.redispatchEvent(event);
  }
}
customElements.define("waterfox-input-integer", WaterfoxInputInteger);

/**
 * Collapsible progressive-disclosure editor for the Per-Site Background-Tab
 * Deferral Matrix (TO/FROM + Same-site/Cross-site + Exact-host/*.domain +
 * live Active Match readout) inside about:preferences.
 */
class WaterfoxBgDeferAdvanced extends HTMLElement {
  constructor() {
    super();
    this._boundRefresh = () => this._refresh();
    this._rendered = false;
  }

  connectedCallback() {
    if (!this._rendered) {
      this._render();
      this._rendered = true;
    }
    try {
      Services.prefs.addObserver(BG_DEFER_RULES_PREF, this._boundRefresh);
      Services.prefs.addObserver(BG_DEFER_DEFAULT_PREF, this._boundRefresh);
    } catch {}
    this._refresh();
  }

  disconnectedCallback() {
    try {
      Services.prefs.removeObserver(BG_DEFER_RULES_PREF, this._boundRefresh);
      Services.prefs.removeObserver(BG_DEFER_DEFAULT_PREF, this._boundRefresh);
    } catch {}
  }

  _render() {
    const root = this.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = `
      :host { display: block; margin-top: 6px; }
      details {
        border: 1px solid var(--border-color, color-mix(in srgb, currentColor 18%, transparent));
        border-radius: 6px;
        padding: 8px 10px;
        background: var(--background-color-box, transparent);
      }
      summary {
        cursor: pointer;
        font-weight: 600;
        user-select: none;
        list-style-position: outside;
      }
      .body { display: flex; flex-direction: column; gap: 10px; margin-top: 10px; }
      .row { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
      input, select, button {
        font: inherit;
        color: inherit;
        background: var(--in-content-box-background, Field);
        border: 1px solid var(--border-color, color-mix(in srgb, currentColor 25%, transparent));
        border-radius: 4px;
        padding: 4px 8px;
      }
      input.url { flex: 1 1 180px; min-width: 140px; }
      button { cursor: pointer; }
      .readout {
        font-size: 0.92em;
        padding: 6px 8px;
        border-radius: 4px;
        background: color-mix(in srgb, currentColor 6%, transparent);
      }
      .hint {
        font-size: 0.85em;
        color: var(--text-color-deemphasized, GrayText);
      }
      .list { display: flex; flex-direction: column; gap: 4px; }
      .rule-item {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 8px;
        padding: 4px 8px;
        border-radius: 4px;
        border: 1px solid color-mix(in srgb, currentColor 12%, transparent);
      }
      .rule-meta { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
      .badge {
        font-size: 0.85em;
        padding: 1px 6px;
        border-radius: 999px;
        background: color-mix(in srgb, currentColor 10%, transparent);
      }
      .empty { font-size: 0.9em; color: var(--text-color-deemphasized, GrayText); }
    `;

    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent =
      "Advanced rules (TO / FROM, same-site / cross-site, *.domain)";
    details.appendChild(summary);

    const body = document.createElement("div");
    body.className = "body";

    const readout = document.createElement("div");
    readout.className = "readout";
    readout.textContent = "Active: Default policy (no site rule matched)";

    const formRow = document.createElement("div");
    formRow.className = "row";

    const targetInput = document.createElement("input");
    targetInput.className = "url";
    targetInput.type = "text";
    targetInput.placeholder = "Site host or URL (e.g. drive.example.com)";

    const dirSelect = document.createElement("select");
    for (const [value, text] of [
      ["to", "Opening TO"],
      ["from", "Opening FROM"],
      ["both", "Both (TO & FROM)"],
    ]) {
      const opt = document.createElement("option");
      opt.value = value;
      opt.textContent = text;
      dirSelect.appendChild(opt);
    }

    const relSelect = document.createElement("select");
    for (const [value, text] of [
      ["any", "Any"],
      ["same-site", "Same-site only"],
      ["cross-site", "Cross-site only"],
    ]) {
      const opt = document.createElement("option");
      opt.value = value;
      opt.textContent = text;
      relSelect.appendChild(opt);
    }

    const scopeSelect = document.createElement("select");
    for (const [value, text] of [
      ["host", "Exact host"],
      ["domain", "Entire domain (*.domain)"],
    ]) {
      const opt = document.createElement("option");
      opt.value = value;
      opt.textContent = text;
      scopeSelect.appendChild(opt);
    }

    const actionSelect = document.createElement("select");
    for (const [value, text] of [
      ["defer", "Defer background tabs"],
      ["eager", "Load immediately"],
    ]) {
      const opt = document.createElement("option");
      opt.value = value;
      opt.textContent = text;
      actionSelect.appendChild(opt);
    }

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.textContent = "Save rule";

    formRow.append(
      targetInput,
      dirSelect,
      relSelect,
      scopeSelect,
      actionSelect,
      addBtn
    );

    const previewRow = document.createElement("div");
    previewRow.className = "row";
    const openerInput = document.createElement("input");
    openerInput.className = "url";
    openerInput.type = "text";
    openerInput.placeholder =
      "Optional opener URL for live match preview (e.g. https://news.example.org)";
    previewRow.appendChild(openerInput);

    const hint = document.createElement("div");
    hint.className = "hint";
    hint.textContent =
      "Precedence: exact host > *.domain, same-site/cross-site > any, explicit TO/FROM > both (TO wins ties).";

    const list = document.createElement("div");
    list.className = "list";

    body.append(readout, formRow, previewRow, hint, list);
    details.appendChild(body);
    root.append(style, details);

    this._summary = summary;
    this._readout = readout;
    this._targetInput = targetInput;
    this._openerInput = openerInput;
    this._dirSelect = dirSelect;
    this._relSelect = relSelect;
    this._scopeSelect = scopeSelect;
    this._actionSelect = actionSelect;
    this._list = list;

    const updatePreview = () => this._updatePreview();
    targetInput.addEventListener("input", updatePreview);
    openerInput.addEventListener("input", updatePreview);
    dirSelect.addEventListener("change", updatePreview);
    relSelect.addEventListener("change", updatePreview);
    scopeSelect.addEventListener("change", updatePreview);
    actionSelect.addEventListener("change", updatePreview);

    addBtn.addEventListener("click", () => {
      const btd = lazy.BackgroundTabDeferral;
      const raw = targetInput.value.trim();
      const hasWildcard = raw.startsWith("*.");
      const host = btd.normalizeHost(raw);
      if (!host) {
        return;
      }
      const scope = hasWildcard ? btd.SCOPE_DOMAIN : scopeSelect.value;
      const target =
        scope === btd.SCOPE_DOMAIN
          ? hasWildcard
            ? host
            : btd.getBaseDomain(host)
          : host;
      try {
        btd.setMatrixRule({
          target,
          scope,
          direction: dirSelect.value,
          relation: relSelect.value,
          action: actionSelect.value,
        });
        targetInput.value = "";
        this._refresh();
      } catch {}
    });
  }

  _updatePreview() {
    const btd = lazy.BackgroundTabDeferral;
    const rawTarget = (this._targetInput?.value || "").trim();
    const hasWildcard = rawTarget.startsWith("*.");
    const host = btd.normalizeHost(rawTarget);
    const domainTarget = host
      ? hasWildcard
        ? host
        : btd.getBaseDomain(host)
      : "";
    const domainValid = Boolean(
      domainTarget && btd.isValidDomainScopeTarget(domainTarget)
    );

    const hostOpt = this._scopeSelect?.querySelector('option[value="host"]');
    const domainOpt = this._scopeSelect?.querySelector('option[value="domain"]');
    if (hostOpt) {
      hostOpt.textContent = host ? `Exact host (${host})` : "Exact host";
    }
    if (domainOpt) {
      domainOpt.textContent = domainValid
        ? `Entire domain (*.${domainTarget})`
        : "Entire domain (*.domain)";
      domainOpt.disabled = Boolean(host && !domainValid);
      if (domainOpt.disabled && this._scopeSelect.value === "domain") {
        this._scopeSelect.value = "host";
      }
    }
    if (hasWildcard && domainValid) {
      this._scopeSelect.value = "domain";
    }

    const dir = this._dirSelect?.value || "to";
    const rel = this._relSelect?.value || "any";
    if (this._openerInput) {
      this._openerInput.placeholder =
        dir === "from"
          ? "Optional destination URL for live match preview (e.g. https://drive.example.com)"
          : "Optional opener URL for live match preview (e.g. https://news.example.org)";
    }

    if (!host) {
      const defDefer = btd.getDefaultDefer();
      this._readout.textContent = `Active: Default policy (${defDefer ? "Defer" : "Load immediately"}) — enter a site to preview rule match`;
      return;
    }
    const formatUrlHost = h =>
      btd.formatHostForURL
        ? btd.formatHostForURL(h)
        : h.includes(":") && !h.startsWith("[")
          ? `[${h}]`
          : h;
    const siteUrl = /^[a-z][a-z0-9+.-]*:\/\//i.test(rawTarget)
      ? rawTarget
      : `https://${formatUrlHost(host)}/`;
    const rawOpener = (this._openerInput?.value || "").trim();
    const counterpartHost = btd.normalizeHost(rawOpener);
    const counterpartUrl = counterpartHost
      ? /^[a-z][a-z0-9+.-]*:\/\//i.test(rawOpener)
        ? rawOpener
        : `https://${formatUrlHost(counterpartHost)}/`
      : null;

    let previewTargetUrl;
    let previewOpenerUrl;
    const crossSiteSynthetic = host.endsWith(".invalid")
      ? "https://preview-peer.example/"
      : "https://preview-peer.invalid/";
    if (dir === "from") {
      previewOpenerUrl = siteUrl;
      previewTargetUrl =
        counterpartUrl ||
        (rel === "same-site" ? siteUrl : crossSiteSynthetic);
    } else {
      previewTargetUrl = siteUrl;
      previewOpenerUrl =
        counterpartUrl ||
        (rel === "same-site"
          ? siteUrl
          : rel === "cross-site"
            ? crossSiteSynthetic
            : null);
    }
    const decision = btd.explainDeferralDecision(
      previewTargetUrl,
      previewOpenerUrl
    );
    this._readout.textContent = `Active: ${decision.summary}`;
  }

  _refresh() {
    if (!this._rendered) {
      return;
    }
    const btd = lazy.BackgroundTabDeferral;
    const rules = btd.getMatrixRules();
    this._summary.textContent = rules.length
      ? `Advanced rules (TO / FROM, same-site / cross-site, *.domain) — ${rules.length} active`
      : "Advanced rules (TO / FROM, same-site / cross-site, *.domain)";

    while (this._list.firstChild) {
      this._list.firstChild.remove();
    }
    if (!rules.length) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = "No advanced deferral rules configured.";
      this._list.appendChild(empty);
    } else {
      for (const rule of rules) {
        const row = document.createElement("div");
        row.className = "rule-item";
        const meta = document.createElement("div");
        meta.className = "rule-meta";
        const label = document.createElement("span");
        label.textContent = btd.formatRuleLabel(rule);
        const badge = document.createElement("span");
        badge.className = "badge";
        badge.textContent =
          rule.action === btd.ACTION_DEFER ? "Defer" : "Load immediately";
        meta.append(label, badge);

        const removeBtn = document.createElement("button");
        removeBtn.type = "button";
        removeBtn.textContent = "Remove";
        removeBtn.addEventListener("click", () => {
          btd.removeMatrixRule(rule);
          this._refresh();
        });
        row.append(meta, removeBtn);
        this._list.appendChild(row);
      }
    }
    this._updatePreview();
  }
}
customElements.define("waterfox-bg-defer-advanced", WaterfoxBgDeferAdvanced);

const TOGGLES = [
  {
    id: "waterfox-tabs-close-by-double-click",
    l10nId: "waterfox-tabs-close-by-double-click-toggle",
    pref: "browser.tabs.closeTabByDblclick",
    fieldset: "display",
  },
  {
    id: "waterfox-tabs-duplicate-menu",
    l10nId: "waterfox-tabs-duplicate-menu-toggle",
    pref: "browser.tabs.duplicateTab",
    fieldset: "menu",
  },
  {
    id: "waterfox-tabs-copy-url-menu",
    l10nId: "waterfox-tabs-copy-url-menu-toggle",
    pref: "browser.tabs.copyurl",
    fieldset: "menu",
  },
  {
    id: "waterfox-tabs-copy-active-url",
    l10nId: "waterfox-tabs-copy-active-url-toggle",
    pref: "browser.tabs.copyurl.activetab",
    fieldset: "menu",
  },
  {
    id: "waterfox-tabs-copy-all-urls-menu",
    l10nId: "waterfox-tabs-copy-all-urls-menu-toggle",
    pref: "browser.tabs.copyallurls",
    fieldset: "menu",
  },
  {
    id: "waterfox-tabs-restart-menu",
    l10nId: "waterfox-tabs-restart-menu-toggle",
    pref: "browser.restart_menu.showpanelmenubtn",
    fieldset: "restart",
  },
  {
    id: "waterfox-tabs-restart-confirm",
    l10nId: "waterfox-tabs-restart-confirm-toggle",
    pref: "browser.restart_menu.requireconfirm",
    fieldset: "restart",
  },
  {
    id: "waterfox-tabs-restart-clear-cache",
    l10nId: "waterfox-tabs-restart-clear-cache-toggle",
    pref: "browser.restart_menu.purgecache",
    fieldset: "restart",
  },
  {
    id: "waterfox-tabs-pinned-icon-only",
    l10nId: "waterfox-tabs-pinned-icon-only-toggle",
    pref: "browser.tabs.pinnedIconOnly",
    fieldset: "display",
  },
  {
    id: "waterfox-tabs-italicize-unread",
    l10nId: "waterfox-tabs-italicize-unread-toggle",
    pref: "browser.tabs.italicizeUnread",
    fieldset: "display",
  },
  {
    id: "waterfox-tabs-hide-close-buttons",
    l10nId: "waterfox-tabs-hide-close-buttons-toggle",
    pref: "browser.tabs.closeButtons",
    fieldset: "display",
  },
  {
    id: "waterfox-tabs-keep-window-open-with-last-tab",
    l10nId: "waterfox-tabs-keep-window-open-with-last-tab",
    pref: "browser.tabs.closeWindowWithLastTab",
    fieldset: "display",
    inverted: true,
  },
  {
    id: "waterfox-tabs-private-new-tab-button",
    l10nId: "waterfox-tabs-private-new-tab-button-toggle",
    pref: "browser.privateTab.showNewTabButton",
    fieldset: "display",
    supportPage: "waterfox-private-tabs",
  },
];

const TREE_CONTROLS = [
  {
    id: "waterfox-tree-auto-attach",
    l10nId: "waterfox-tabs-tree-auto-attach-select",
    pref: "browser.tabs.verticalTabs.tree.autoAttach",
    control: "moz-select",
    options: [
      {
        value: 0,
        l10nId: "waterfox-tabs-tree-auto-attach-option-root",
      },
      {
        value: 1,
        l10nId: "waterfox-tabs-tree-auto-attach-option-child",
      },
      {
        value: 2,
        l10nId: "waterfox-tabs-tree-auto-attach-option-sibling",
      },
    ],
  },
  {
    id: "waterfox-tree-auto-collapse-on-select",
    l10nId: "waterfox-tabs-tree-auto-collapse-on-select-toggle",
    pref: "browser.tabs.verticalTabs.tree.autoCollapse.onSelect",
    control: "moz-toggle",
    controlAttrs: {
      searchkeywords:
        "auto collapse auto-collapse automatic collapse expand tree tabs branches selection switch",
    },
  },
  {
    id: "waterfox-tree-auto-collapse-on-attach",
    l10nId: "waterfox-tabs-tree-auto-collapse-on-attach-toggle",
    pref: "browser.tabs.verticalTabs.tree.autoExpand.onAttach",
    control: "moz-toggle",
  },
  {
    id: "waterfox-tree-expand-native-group",
    l10nId: "waterfox-tabs-tree-expand-native-group-toggle",
    pref: "browser.tabs.verticalTabs.tree.expandNativeGroupOnTreeExpand",
    control: "moz-toggle",
    controlAttrs: {
      searchkeywords: "expand open branch native tab group tree",
    },
  },
  {
    id: "waterfox-tree-close-parent",
    l10nId: "waterfox-tabs-tree-close-parent-select",
    pref: "browser.tabs.verticalTabs.tree.closeParentBehavior",
    control: "moz-select",
    options: [
      {
        value: 0,
        l10nId: "waterfox-tabs-tree-close-parent-option-promote-first",
      },
      {
        value: 1,
        l10nId: "waterfox-tabs-tree-close-parent-option-promote-all",
      },
      {
        value: 2,
        l10nId: "waterfox-tabs-tree-close-parent-option-close-all",
      },
      {
        value: 3,
        l10nId: "waterfox-tabs-tree-close-parent-option-detach",
      },
      {
        value: 4,
        l10nId: "waterfox-tabs-tree-close-parent-option-group",
      },
    ],
  },
  {
    id: "waterfox-tree-group-parent-close-lifetime",
    l10nId: "waterfox-tabs-tree-group-parent-close-lifetime-select",
    pref: "browser.tabs.verticalTabs.tree.groupTab.lifetimeOnParentClose",
    control: "moz-select",
    controlAttrs: {
      searchkeywords:
        "group tab close closing parent replacement checkbox temporary default",
    },
    options: [
      {
        value: 0,
        l10nId: "waterfox-tabs-tree-group-lifetime-option-never",
      },
      {
        value: 1,
        l10nId: "waterfox-tabs-tree-group-lifetime-option-empty",
      },
      {
        value: 2,
        l10nId: "waterfox-tabs-tree-group-lifetime-option-single",
      },
    ],
  },
  {
    id: "waterfox-tree-group-default-lifetime",
    l10nId: "waterfox-tabs-tree-group-default-lifetime-select",
    pref: "browser.tabs.verticalTabs.tree.groupTab.defaultLifetime",
    control: "moz-select",
    controlAttrs: {
      searchkeywords:
        "group tab close closing automatic pinned bookmarks checkbox temporary default",
    },
    options: [
      {
        value: 0,
        l10nId: "waterfox-tabs-tree-group-lifetime-option-never",
      },
      {
        value: 1,
        l10nId: "waterfox-tabs-tree-group-lifetime-option-empty",
      },
      {
        value: 2,
        l10nId: "waterfox-tabs-tree-group-lifetime-option-single",
      },
    ],
  },
  {
    id: "waterfox-tree-successor",
    l10nId: "waterfox-tabs-tree-successor-toggle",
    pref: "browser.tabs.verticalTabs.tree.successorControl",
    control: "moz-toggle",
    controlAttrs: {
      searchkeywords: "successor close next active selected tab tree",
    },
  },
  {
    id: "waterfox-tree-drop-links",
    l10nId: "waterfox-tabs-tree-drop-links-select",
    pref: "browser.tabs.verticalTabs.tree.dropLinksOnTab",
    control: "moz-select",
    controlAttrs: {
      searchkeywords: "drag drop links ask remember child tabs tree",
    },
    options: [
      { value: 0, l10nId: "waterfox-tabs-tree-drop-links-option-load" },
      { value: 1, l10nId: "waterfox-tabs-tree-drop-links-option-ask" },
      {
        value: 2,
        l10nId: "waterfox-tabs-tree-drop-links-option-child",
      },
    ],
  },
  {
    id: "waterfox-tree-double-click",
    l10nId: "waterfox-tabs-tree-double-click-select",
    pref: "browser.tabs.verticalTabs.tree.doubleClickBehavior",
    control: "moz-select",
    options: [
      {
        value: 0,
        l10nId: "waterfox-tabs-tree-double-click-option-toggle",
      },
      {
        value: 1,
        l10nId: "waterfox-tabs-tree-double-click-option-close",
      },
      {
        value: 2,
        l10nId: "waterfox-tabs-tree-double-click-option-none",
      },
    ],
  },
  {
    id: "waterfox-tree-auto-group-pinned",
    l10nId: "waterfox-tabs-tree-auto-group-pinned-toggle",
    pref: "browser.tabs.verticalTabs.tree.autoGroup.pinnedOpener",
    control: "moz-toggle",
  },
  {
    id: "waterfox-tree-bookmark-restore",
    l10nId: "waterfox-tabs-tree-bookmark-restore-toggle",
    pref: "browser.tabs.verticalTabs.tree.bookmarks.restoreTree",
    control: "moz-toggle",
  },
  {
    id: "waterfox-tree-bookmark-group",
    l10nId: "waterfox-tabs-tree-bookmark-group-toggle",
    pref: "browser.tabs.verticalTabs.tree.bookmarks.autoGroup",
    control: "moz-toggle",
  },
  {
    id: "waterfox-tree-sticky-active",
    l10nId: "waterfox-tabs-tree-sticky-active-toggle",
    pref: "browser.tabs.verticalTabs.tree.sticky.activeTab",
    control: "moz-toggle",
  },
  {
    id: "waterfox-tree-propagate-muted",
    l10nId: "waterfox-tabs-tree-propagate-muted-toggle",
    pref: "browser.tabs.verticalTabs.tree.propagateMutedState",
    control: "moz-toggle",
  },
];

// sidebar.verticalTabs is already registered by the Mozilla pane module,
// so the dependency watches the pref directly instead of re adding it.
Preferences.addAll([
  { id: TABBAR_POSITION_PREF, type: "string" },
  { id: BOOKMARKS_POSITION_PREF, type: "string" },
  { id: SIDEBAR_AUTO_HIDE_PREF, type: "bool" },
  { id: AUTO_GROUP_PREF, type: "bool" },
  { id: PLACEMENT_PREF, type: "string" },
  { id: BG_DEFER_DEFAULT_PREF, type: "bool" },
  { id: BG_DEFER_EXTENSIONS_PREF, type: "bool" },
  { id: TREE_MAX_DEPTH_PREF, type: "int" },
  { id: TREE_INDENT_PREF, type: "int" },
  ...TREE_CONTROLS.map(({ pref, control }) => ({
    id: pref,
    type: control == "moz-toggle" ? "bool" : "int",
  })),
  ...TOGGLES.map(toggle => ({
    id: toggle.pref,
    type: "bool",
    inverted: toggle.inverted,
  })),
]);

Preferences.addSetting({
  id: "waterfox-vertical-tabs-active",
  get: () => Services.prefs.getBoolPref(VERTICAL_TABS_PREF, false),
  setup(emitChange) {
    Services.prefs.addObserver(VERTICAL_TABS_PREF, emitChange);
    return () => Services.prefs.removeObserver(VERTICAL_TABS_PREF, emitChange);
  },
});

Preferences.addSetting({
  id: "waterfox-sidebar-auto-hide",
  pref: SIDEBAR_AUTO_HIDE_PREF,
  deps: ["waterfox-vertical-tabs-active"],
  disabled: deps => !deps["waterfox-vertical-tabs-active"].value,
  get: value =>
    value &&
    Services.prefs.getStringPref(SIDEBAR_VISIBILITY_PREF) == "expand-on-hover",
  set(value) {
    if (value) {
      Services.prefs.setStringPref(SIDEBAR_VISIBILITY_PREF, "expand-on-hover");
    }
    return value;
  },
  setup(emitChange) {
    Services.prefs.addObserver(SIDEBAR_VISIBILITY_PREF, emitChange);
    return () =>
      Services.prefs.removeObserver(SIDEBAR_VISIBILITY_PREF, emitChange);
  },
});

Preferences.addSetting({
  id: "waterfox-tab-bar-position",
  pref: TABBAR_POSITION_PREF,
  deps: ["waterfox-vertical-tabs-active"],
  // The position pref only applies to the horizontal strip.
  disabled: deps => deps["waterfox-vertical-tabs-active"].value,
});

Preferences.addSetting({
  id: "waterfox-bookmarks-bar-position",
  pref: BOOKMARKS_POSITION_PREF,
});

Preferences.addSetting({
  id: "waterfox-auto-group-tabs",
  pref: AUTO_GROUP_PREF,
});

Preferences.addSetting({
  id: "waterfox-auto-group-placement",
  pref: PLACEMENT_PREF,
  deps: ["waterfox-auto-group-tabs"],
  disabled: deps => !deps["waterfox-auto-group-tabs"].value,
});

for (let toggle of TOGGLES) {
  Preferences.addSetting({ id: toggle.id, pref: toggle.pref });
}

// The tree master switch turns vertical tabs on alongside the tree, since the
// tree only renders in vertical mode. Turning it off leaves vertical tabs as is.
Preferences.addSetting({
  id: "waterfox-tree-tabs-enabled",
  get: () => Services.prefs.getBoolPref(TREE_ENABLED_PREF, false),
  set: value => {
    if (value) {
      Services.prefs.setBoolPref(VERTICAL_TABS_PREF, true);
    }
    Services.prefs.setBoolPref(TREE_ENABLED_PREF, !!value);
  },
  setup(emitChange) {
    Services.prefs.addObserver(TREE_ENABLED_PREF, emitChange);
    return () => Services.prefs.removeObserver(TREE_ENABLED_PREF, emitChange);
  },
});

// Every tree behavior control follows the master switch and greys out while
// the tree is off.
for (let { id, pref } of TREE_CONTROLS) {
  Preferences.addSetting({
    id,
    pref,
    deps: ["waterfox-tree-tabs-enabled"],
    disabled: deps => !deps["waterfox-tree-tabs-enabled"].value,
  });
}

Preferences.addSetting({
  id: "waterfox-tree-limit-depth",
  pref: TREE_MAX_DEPTH_PREF,
  get(value) {
    if (value >= 0) {
      lastTreeMaxDepth = value;
    }
    return value >= 0;
  },
  set: enabled => (enabled ? lastTreeMaxDepth : -1),
  deps: ["waterfox-tree-tabs-enabled"],
  disabled: deps => !deps["waterfox-tree-tabs-enabled"].value,
});

for (let [id, pref, min] of [
  ["waterfox-tree-max-depth", TREE_MAX_DEPTH_PREF, 0],
  ["waterfox-tree-indent", TREE_INDENT_PREF, 1],
]) {
  Preferences.addSetting({
    id,
    pref,
    get: value =>
      pref == TREE_MAX_DEPTH_PREF && value < 0 ? lastTreeMaxDepth : value,
    set(value, deps, setting) {
      const number = Number(value);
      return String(value).trim() &&
        Number.isInteger(number) &&
        number >= min &&
        number <= MAX_INT_PREF
        ? number
        : setting.pref.value;
    },
    deps: ["waterfox-tree-tabs-enabled", "waterfox-tree-limit-depth"],
    disabled: deps =>
      !deps["waterfox-tree-tabs-enabled"].value ||
      (pref == TREE_MAX_DEPTH_PREF && !deps["waterfox-tree-limit-depth"].value),
  });
}

for (let fieldset of [
  "waterfox-tabs-position",
  "waterfox-tabs-bg-load",
  "waterfox-tabs-menu",
  "waterfox-tabs-restart",
  "waterfox-tabs-display",
  "waterfox-tabs-grouping",
  "waterfox-tabs-tree",
]) {
  Preferences.addSetting({ id: fieldset });
}

Preferences.addSetting({
  id: "waterfox-bg-load-defer-default",
  pref: BG_DEFER_DEFAULT_PREF,
});

Preferences.addSetting({
  id: "waterfox-bg-load-apply-extensions",
  pref: BG_DEFER_EXTENSIONS_PREF,
});

Preferences.addSetting({
  id: "waterfox-bg-load-exceptions",
  onUserClick(e) {
    e.preventDefault();
    gSubDialog.open(
      "chrome://browser/content/preferences/dialogs/permissions.xhtml",
      undefined,
      {
        permissionType: "bg-tab-autoload",
        allowVisible: true,
        blockVisible: true,
        hideStatusColumn: false,
        prefilledHost: "",
      }
    );
  },
});

Preferences.addSetting({
  id: "waterfox-bg-load-advanced",
});

function toggleItems(fieldset) {
  return TOGGLES.filter(toggle => toggle.fieldset == fieldset).map(toggle => ({
    id: toggle.id,
    l10nId: toggle.l10nId,
    ...(toggle.supportPage && { supportPage: toggle.supportPage }),
    control: "moz-toggle",
  }));
}

SettingGroupManager.registerGroups({
  waterfoxTabs: {
    l10nId: "waterfox-tabs-group",
    headingLevel: 2,
    controlAttrs: { badge: "waterfox-exclusive" },
    items: [
      {
        id: "waterfox-tabs-position",
        control: "moz-fieldset",
        l10nId: "waterfox-tabs-position-heading",
        supportPage: "waterfox-tab-and-toolbar-layout",
        headingLevel: 3,
        items: [
          {
            id: "waterfox-tab-bar-position",
            l10nId: "waterfox-tabs-tab-bar-position-select",
            control: "moz-select",
            controlAttrs: {
              searchkeywords: "tab bar position bottom toolbar",
            },
            options: [
              {
                value: "topabove",
                l10nId: "waterfox-tabs-tab-bar-option-top-above",
              },
              {
                value: "topbelow",
                l10nId: "waterfox-tabs-tab-bar-option-top-below",
              },
              {
                value: "bottomabove",
                l10nId: "waterfox-tabs-tab-bar-option-bottom-above",
              },
              {
                value: "bottombelow",
                l10nId: "waterfox-tabs-tab-bar-option-bottom-below",
              },
            ],
          },
          {
            id: "waterfox-bookmarks-bar-position",
            l10nId: "waterfox-tabs-bookmarks-bar-position-select",
            control: "moz-select",
            controlAttrs: {
              searchkeywords: "bookmarks toolbar position bottom",
            },
            options: [
              {
                value: "top",
                l10nId: "waterfox-tabs-bookmarks-bar-option-top",
              },
              {
                value: "bottom",
                l10nId: "waterfox-tabs-bookmarks-bar-option-bottom",
              },
            ],
          },
        ],
      },
      {
        id: "waterfox-tabs-menu",
        control: "moz-fieldset",
        l10nId: "waterfox-tabs-menu-heading",
        supportPage: "waterfox-tab-menu-and-display-controls",
        headingLevel: 3,
        items: toggleItems("menu"),
      },
      {
        id: "waterfox-tabs-restart",
        control: "moz-fieldset",
        l10nId: "waterfox-tabs-restart-heading",
        supportPage: "restart-waterfox",
        headingLevel: 3,
        items: toggleItems("restart"),
      },
      {
        id: "waterfox-tabs-display",
        control: "moz-fieldset",
        l10nId: "waterfox-tabs-display-heading",
        supportPage: "waterfox-tab-menu-and-display-controls",
        headingLevel: 3,
        items: toggleItems("display"),
      },
      {
        id: "waterfox-tabs-bg-load",
        control: "moz-fieldset",
        l10nId: "waterfox-tabs-bg-load-heading",
        headingLevel: 3,
        items: [
          {
            id: "waterfox-bg-load-defer-default",
            l10nId: "waterfox-tabs-bg-load-defer-default-toggle",
            control: "moz-toggle",
            controlAttrs: {
              searchkeywords:
                "background tab defer lazy unload select middle click autoload stop loading",
            },
          },
          {
            id: "waterfox-bg-load-apply-extensions",
            l10nId: "waterfox-tabs-bg-load-apply-extensions-toggle",
            control: "moz-toggle",
            controlAttrs: {
              searchkeywords:
                "background tab defer extensions userscripts middle click",
            },
          },
          {
            id: "waterfox-bg-load-exceptions",
            l10nId: "waterfox-tabs-bg-load-exceptions-button",
            control: "moz-box-button",
            controlAttrs: {
              "search-l10n-ids":
                "permissions-exceptions-bg-tab-autoload-window.title,permissions-exceptions-bg-tab-autoload-desc",
            },
          },
          {
            id: "waterfox-bg-load-advanced",
            l10nId: "waterfox-tabs-bg-load-advanced-rules",
            control: "waterfox-bg-defer-advanced",
            controlAttrs: {
              searchkeywords:
                "background tab defer advanced rules to from same-site cross-site domain wildcard matrix",
            },
          },
        ],
      },
      {
        id: "waterfox-tabs-grouping",
        control: "moz-fieldset",
        l10nId: "waterfox-tabs-grouping-heading",
        supportPage: "waterfox-automatic-tab-grouping",
        headingLevel: 3,
        items: [
          {
            id: "waterfox-auto-group-tabs",
            l10nId: "waterfox-tabs-auto-group-toggle",
            control: "moz-toggle",
            controlAttrs: {
              searchkeywords: "automatic tab grouping group new tabs",
            },
          },
          {
            id: "waterfox-auto-group-placement",
            l10nId: "waterfox-tabs-auto-group-placement-select",
            control: "moz-select",
            options: [
              {
                value: "after",
                l10nId: "waterfox-tabs-auto-group-placement-option-after",
              },
              {
                value: "first",
                l10nId: "waterfox-tabs-auto-group-placement-option-first",
              },
              {
                value: "last",
                l10nId: "waterfox-tabs-auto-group-placement-option-last",
              },
            ],
          },
        ],
      },
      {
        id: "waterfox-tabs-tree",
        control: "moz-fieldset",
        l10nId: "waterfox-tabs-tree-heading",
        supportPage: "waterfox-tree-tabs",
        headingLevel: 3,
        items: [
          {
            id: "waterfox-tree-tabs-enabled",
            l10nId: "waterfox-tabs-tree-enable-toggle",
            control: "moz-toggle",
            controlAttrs: {
              searchkeywords: "tree style tabs nesting vertical",
            },
          },
          ...TREE_CONTROLS.map(({ pref: _pref, ...item }) => item),
          {
            id: "waterfox-tree-indent",
            l10nId: "waterfox-tabs-tree-indent-input",
            control: "waterfox-input-integer",
            controlAttrs: {
              min: 1,
              searchkeywords: "tree indentation spacing pixels level",
            },
          },
          {
            id: "waterfox-tree-limit-depth",
            l10nId: "waterfox-tabs-tree-limit-depth-toggle",
            control: "moz-toggle",
            controlAttrs: {
              searchkeywords:
                "tree maximum depth nesting levels limit unlimited",
            },
            items: [
              {
                id: "waterfox-tree-max-depth",
                l10nId: "waterfox-tabs-tree-max-depth-input",
                control: "waterfox-input-integer",
                controlAttrs: { min: 0 },
              },
            ],
          },
        ],
      },
    ],
  },
});

// Tree style tabs is a vertical tabs layout feature, so its controls render in
// the Firefox Browser layout group beneath the Show sidebar toggle instead of
// the Waterfox tabs section. Move the fieldset there and tag it as exclusive.
try {
  const tabsGroup = SettingGroupManager.get("waterfoxTabs");
  const layoutGroup = SettingGroupManager.get("browserLayout");
  const treeIndex = tabsGroup.items.findIndex(
    item => item.id == "waterfox-tabs-tree"
  );
  const alreadyMoved = layoutGroup.items.some(
    item => item.id == "waterfox-tabs-tree"
  );
  if (treeIndex != -1 && !alreadyMoved) {
    const [treeFieldset] = tabsGroup.items.splice(treeIndex, 1);
    treeFieldset.controlAttrs = {
      ...treeFieldset.controlAttrs,
      badge: "waterfox-exclusive",
    };
    const sidebarIndex = layoutGroup.items.findIndex(
      item => item.id == "browserLayoutShowSidebar"
    );
    layoutGroup.items.splice(
      sidebarIndex == -1 ? layoutGroup.items.length : sidebarIndex + 1,
      0,
      {
        id: "waterfox-sidebar-auto-hide",
        l10nId: "waterfox-appearance-autohide-sidebar-toggle",
        control: "moz-toggle",
      },
      treeFieldset
    );
  }
} catch (_ex) {
  // Browser layout group unavailable; leave the tree controls in place.
}
