/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const PERM_ID = "bg-tab-autoload";
const DEFAULT_DEFER_PREF = "browser.tabs.deferBackgroundLoad.default";
const APPLY_TO_EXTENSIONS_PREF =
  "browser.tabs.deferBackgroundLoad.applyToExtensions";

const STATE_DEFAULT = 0; // Services.perms.UNKNOWN_ACTION
const STATE_ALLOW = 1; // Services.perms.ALLOW_ACTION (load automatically)
const STATE_BLOCK = 2; // Services.perms.DENY_ACTION (stop loading automatically / load on select)

const MAX_LAZY_TITLE_LENGTH = 160;
const DEFERRABLE_SCHEMES = new Set(["http", "https"]);

const lazy = {};
if (typeof ChromeUtils !== "undefined" && ChromeUtils.defineESModuleGetters) {
  ChromeUtils.defineESModuleGetters(lazy, {
    E10SUtils: "resource://gre/modules/E10SUtils.sys.mjs",
    SitePermissions: "resource:///modules/SitePermissions.sys.mjs",
  });
}

function defaultEnv() {
  return {
    Services: globalThis.Services,
    SitePermissions: lazy.SitePermissions,
    E10SUtils: lazy.E10SUtils,
  };
}

export function sanitizeLazyTitle(rawTitle, linkText = "") {
  for (const candidate of [rawTitle, linkText]) {
    if (typeof candidate !== "string") {
      continue;
    }
    const normalized = candidate.replace(/\s+/g, " ").trim();
    if (normalized) {
      return normalized.length > MAX_LAZY_TITLE_LENGTH
        ? normalized.slice(0, MAX_LAZY_TITLE_LENGTH - 1).trimEnd() + "\u2026"
        : normalized;
    }
  }
  return undefined;
}

export function createBackgroundTabDeferral(overrides = {}) {
  const getEnv = () => ({ ...defaultEnv(), ...overrides });

  function parseDeferrableURI(uriOrString) {
    if (!uriOrString) {
      return null;
    }
    const { Services } = getEnv();
    let uri = uriOrString;
    if (typeof uriOrString === "string") {
      const trimmed = uriOrString.trim();
      if (!trimmed) {
        return null;
      }
      try {
        uri = Services.io.newURI(trimmed);
      } catch {
        return null;
      }
    }
    if (!uri || !DEFERRABLE_SCHEMES.has(uri.scheme)) {
      return null;
    }
    let host = "";
    try {
      host = uri.host || "";
    } catch {
      return null;
    }
    if (!host) {
      return null;
    }
    return uri;
  }

  function resolvePrincipal(target, { privateBrowsingId = 0 } = {}) {
    if (!target) {
      return null;
    }
    const { Services } = getEnv();
    if (typeof target === "object" && "origin" in target && "URI" in target) {
      const uri = parseDeferrableURI(target.URI);
      if (!uri) {
        return null;
      }
      return target;
    }
    const uri = parseDeferrableURI(target);
    if (!uri) {
      return null;
    }
    try {
      return Services.scriptSecurityManager.createContentPrincipal(uri, {
        privateBrowsingId: privateBrowsingId ? 1 : 0,
      });
    } catch {
      return null;
    }
  }

  function getDefaultDefer() {
    const { Services } = getEnv();
    return Boolean(Services.prefs.getBoolPref(DEFAULT_DEFER_PREF, false));
  }

  function getDefaultState() {
    return getDefaultDefer() ? STATE_BLOCK : STATE_ALLOW;
  }

  function setDefaultDefer(defer) {
    const { Services } = getEnv();
    Services.prefs.setBoolPref(DEFAULT_DEFER_PREF, Boolean(defer));
  }

  function getApplyToExtensions() {
    const { Services } = getEnv();
    return Boolean(Services.prefs.getBoolPref(APPLY_TO_EXTENSIONS_PREF, false));
  }

  function getSiteRule(target, { privateBrowsingId = 0 } = {}) {
    const principal = resolvePrincipal(target, { privateBrowsingId });
    const defaultState = getDefaultState();
    if (!principal) {
      return {
        supported: false,
        host: "",
        origin: "",
        explicitState: STATE_DEFAULT,
        effectiveState: defaultState,
        shouldDefer: false,
        defaultState,
      };
    }

    const { Services } = getEnv();
    let explicitState = STATE_DEFAULT;
    let exactState = STATE_DEFAULT;
    let inheritedHost = "";
    let matchedPrincipal = null;
    let scope = "persistent";
    try {
      const exactPerm = Services.perms.getPermissionObject(
        principal,
        PERM_ID,
        true
      );
      if (
        exactPerm &&
        (exactPerm.capability === STATE_ALLOW ||
          exactPerm.capability === STATE_BLOCK)
      ) {
        exactState = exactPerm.capability;
      }
      // exactHostMatch = false so rules set on example.com apply to subdomains,
      // while an explicit rule on sub.example.com takes precedence over example.com.
      const perm = Services.perms.getPermissionObject(principal, PERM_ID, false);
      if (
        perm &&
        (perm.capability === STATE_ALLOW || perm.capability === STATE_BLOCK)
      ) {
        explicitState = perm.capability;
        matchedPrincipal = perm.principal || principal;
        if (
          exactState === STATE_DEFAULT &&
          matchedPrincipal.origin !== principal.origin
        ) {
          inheritedHost =
            matchedPrincipal.URI?.displayHost ||
            matchedPrincipal.URI?.host ||
            "";
        }
        if (perm.expireType === Services.perms.EXPIRE_SESSION) {
          scope = "session";
        } else if (perm.expireType === Services.perms.EXPIRE_POLICY) {
          scope = "policy";
        }
      }
    } catch {}

    const effectiveState =
      explicitState === STATE_DEFAULT ? defaultState : explicitState;

    let host = "";
    try {
      host = principal.URI?.displayHost || principal.URI?.host || "";
    } catch {}

    return {
      supported: true,
      host,
      origin: principal.origin || "",
      principal,
      matchedPrincipal,
      inheritedHost,
      exactState,
      explicitState,
      effectiveState,
      shouldDefer: effectiveState === STATE_BLOCK,
      defaultState,
      scope,
    };
  }

  function setSiteRule(target, state, { isPrivate = false } = {}) {
    const numericState = Number(state);
    if (
      numericState !== STATE_DEFAULT &&
      numericState !== STATE_ALLOW &&
      numericState !== STATE_BLOCK
    ) {
      throw new RangeError(`Invalid bg-tab-autoload state: ${state}`);
    }
    const principal = resolvePrincipal(target, {
      privateBrowsingId: isPrivate ? 1 : 0,
    });
    if (!principal) {
      return false;
    }
    const { SitePermissions, Services } = getEnv();
    if (numericState === STATE_DEFAULT) {
      if (SitePermissions?.removeFromPrincipal) {
        SitePermissions.removeFromPrincipal(principal, PERM_ID);
      } else {
        Services.perms.removeFromPrincipal(principal, PERM_ID);
      }
      return true;
    }
    const scope = isPrivate
      ? SitePermissions?.SCOPE_SESSION ?? Services.perms.EXPIRE_SESSION
      : SitePermissions?.SCOPE_PERSISTENT ?? Services.perms.EXPIRE_NEVER;
    if (SitePermissions?.setForPrincipal) {
      SitePermissions.setForPrincipal(principal, PERM_ID, numericState, scope);
    } else {
      Services.perms.addFromPrincipal(principal, PERM_ID, numericState, scope);
    }
    return true;
  }

  function shouldDeferBackgroundLoad(uriString, options = {}) {
    const {
      inBackground = false,
      createLazyBrowser,
      skipLoad = false,
      forceNotRemote = false,
      postData = null,
      openWindowInfo = null,
      initialBrowsingContextGroupId = null,
      fromExtension = false,
      privateBrowsingId = 0,
    } = options;

    if (!inBackground) {
      return false;
    }
    // Never override an explicit lazy/eager decision from the caller.
    if (createLazyBrowser !== undefined) {
      return false;
    }
    // Never defer loads that rely on POST bodies, live window.opener IPC, or
    // non-standard process constraints.
    if (
      skipLoad ||
      forceNotRemote ||
      postData ||
      openWindowInfo ||
      initialBrowsingContextGroupId
    ) {
      return false;
    }
    if (fromExtension && !getApplyToExtensions()) {
      return false;
    }
    if (!parseDeferrableURI(uriString)) {
      return false;
    }
    return getSiteRule(uriString, { privateBrowsingId }).shouldDefer;
  }

  function buildInitialTabState({
    url,
    title,
    triggeringPrincipal,
    referrerInfo = null,
    policyContainer = null,
    userContextId = 0,
  }) {
    const { E10SUtils } = getEnv();
    const entry = {
      url: url || "about:blank",
    };
    const cleanTitle = sanitizeLazyTitle(title);
    if (cleanTitle) {
      entry.title = cleanTitle;
    }
    if (triggeringPrincipal && E10SUtils?.serializePrincipal) {
      entry.triggeringPrincipal_base64 =
        E10SUtils.serializePrincipal(triggeringPrincipal);
    }
    if (referrerInfo && E10SUtils?.serializeReferrerInfo) {
      const serializedReferrer = E10SUtils.serializeReferrerInfo(referrerInfo);
      if (serializedReferrer) {
        entry.referrerInfo = serializedReferrer;
      }
    }
    if (policyContainer && E10SUtils?.serializePolicyContainer) {
      const serializedPolicy =
        E10SUtils.serializePolicyContainer(policyContainer);
      if (serializedPolicy) {
        entry.policyContainer = serializedPolicy;
      }
    }
    return {
      entries: [entry],
      index: 1,
      userContextId: userContextId || 0,
    };
  }

  function populateContextSubmenu({
    doc,
    menu,
    popup,
    target,
    isPrivate = false,
    l10n,
  }) {
    const rule = getSiteRule(target, { privateBrowsingId: isPrivate ? 1 : 0 });
    if (!rule.supported) {
      menu.hidden = true;
      return rule;
    }
    menu.hidden = false;
    menu.setAttribute(
      "label",
      l10n.formatValueSync("waterfox-bg-tab-autoload-menu-host", {
        host: rule.host,
      })
    );

    while (popup.firstChild) {
      popup.firstChild.remove();
    }

    const defaultDesc = l10n.formatValueSync(
      rule.defaultState === STATE_BLOCK
        ? "waterfox-bg-tab-autoload-state-block"
        : "waterfox-bg-tab-autoload-state-allow"
    );

    const inheritedDesc = rule.inheritedHost
      ? l10n.formatValueSync("waterfox-bg-tab-autoload-option-inherited", {
          host: rule.inheritedHost,
          behavior: l10n.formatValueSync(
            rule.explicitState === STATE_BLOCK
              ? "waterfox-bg-tab-autoload-state-block"
              : "waterfox-bg-tab-autoload-state-allow"
          ),
        })
      : l10n.formatValueSync("waterfox-bg-tab-autoload-option-default", {
          defaultBehavior: defaultDesc,
        });

    const choices = [
      {
        state: STATE_DEFAULT,
        label: inheritedDesc,
      },
      {
        state: STATE_ALLOW,
        label: l10n.formatValueSync("waterfox-bg-tab-autoload-option-allow"),
      },
      {
        state: STATE_BLOCK,
        label: l10n.formatValueSync("waterfox-bg-tab-autoload-option-block"),
      },
    ];

    for (const choice of choices) {
      const item = doc.createXULElement("menuitem");
      item.setAttribute("type", "radio");
      item.setAttribute("name", "bg-tab-autoload-rule");
      item.setAttribute("label", choice.label);
      item.setAttribute("value", String(choice.state));
      if (rule.exactState === choice.state) {
        item.setAttribute("checked", "true");
      }
      item.addEventListener("command", () => {
        setSiteRule(rule.principal, choice.state, { isPrivate });
      });
      popup.appendChild(item);
    }

    return rule;
  }

  return {
    PERM_ID,
    DEFAULT_DEFER_PREF,
    APPLY_TO_EXTENSIONS_PREF,
    STATE_DEFAULT,
    STATE_ALLOW,
    STATE_BLOCK,
    sanitizeLazyTitle,
    parseDeferrableURI,
    resolvePrincipal,
    getDefaultDefer,
    getDefaultState,
    setDefaultDefer,
    getApplyToExtensions,
    getSiteRule,
    setSiteRule,
    shouldDeferBackgroundLoad,
    buildInitialTabState,
    populateContextSubmenu,
  };
}

export const BackgroundTabDeferral = createBackgroundTabDeferral();
