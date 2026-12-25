/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Single authority for tab/window/browser privacy checks across Waterfox
 * (native Private Browsing windows + Waterfox Private Tabs).
 */

const lazy = {};
if (typeof ChromeUtils !== "undefined" && typeof ChromeUtils.defineESModuleGetters === "function") {
  ChromeUtils.defineESModuleGetters(lazy, {
    ContextualIdentityService: "resource://gre/modules/ContextualIdentityService.sys.mjs",
    PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
    PrivateTab: "resource:///modules/PrivateTab.sys.mjs",
  });
}

export function isWindowPrivate(win) {
  if (!win) { return false; }
  if (win.isPrivate === true) { return true; }
  try {
    if (win.document?.documentElement?.getAttribute?.("privatebrowsingmode") === "temporary") { return true; }
  } catch {}
  try {
    if (lazy.PrivateBrowsingUtils?.isWindowPrivate?.(win)) { return true; }
  } catch {}
  return false;
}

export function isPrivateContainerId(containerId) {
  const id = Number(containerId || 0);
  if (!Number.isInteger(id) || id <= 0) { return false; }
  try {
    if (lazy.PrivateTab?.container?.userContextId != null && Number(lazy.PrivateTab.container.userContextId) === id) { return true; }
  } catch {}
  try {
    if (lazy.ContextualIdentityService?.getTabIsolation?.(id)?.privateTab) { return true; }
  } catch {}
  try {
    if (lazy.ContextualIdentityService?.getUserContextLabel?.(id) === "Private") { return true; }
  } catch {}
  return false;
}

export function isLazyTab(tab) {
  if (!tab || typeof tab !== "object") {
    return false;
  }
  try {
    if (tab.__SS_lazyData) {
      return true;
    }
  } catch {}
  try {
    if (tab.hasAttribute?.("pending")) {
      return true;
    }
  } catch {}
  try {
    if ("linkedPanel" in tab && !tab.linkedPanel) {
      return true;
    }
  } catch {}
  return false;
}

function isWindowLike(target) {
  if (!target || typeof target !== "object") {
    return false;
  }
  try {
    if (
      target.gBrowser ||
      target.document?.documentElement ||
      (target.window && target.window === target)
    ) {
      return true;
    }
  } catch {}
  try {
    return Boolean(
      "isPrivate" in target &&
        !("ownerDocument" in target) &&
        !("ownerGlobal" in target) &&
        !("browsingContext" in target) &&
        !("contentPrincipal" in target) &&
        !("linkedPanel" in target) &&
        !("linkedBrowser" in target) &&
        !("userContextId" in target)
    );
  } catch {
    return false;
  }
}

function isTabLikeObject(target) {
  if (!target || typeof target !== "object") {
    return false;
  }
  try {
    const tag = String(target.localName || target.tagName || "").toLowerCase();
    if (tag === "tab") {
      return true;
    }
  } catch {}
  if (isLazyTab(target)) {
    return true;
  }
  try {
    if (
      "linkedPanel" in target ||
      "linkedBrowser" in target ||
      "_tPos" in target ||
      "privateTab" in target ||
      target.private === true ||
      target.hasAttribute?.("waterfox-private")
    ) {
      return true;
    }
  } catch {}
  return false;
}

export function isTabPrivate(tab, win = null) {
  let w = win;
  if (!w) {
    try {
      w = tab?.ownerDocument?.defaultView || tab?.ownerGlobal || tab?.documentGlobal || null;
    } catch {}
  }
  if (w && isWindowPrivate(w)) { return true; }
  if (!tab || typeof tab !== "object") { return false; }
  try {
    if (
      tab.private === true ||
      tab.privateTab === true ||
      tab.__SS_lazyData?.isPrivate === true
    ) { return true; }
  } catch {}
  try {
    if (
      tab.hasAttribute?.("waterfox-private") ||
      tab.hasAttribute?.("privatebrowsingmode") ||
      tab.hasAttribute?.("private")
    ) { return true; }
  } catch {}
  if (!isLazyTab(tab)) {
    let browser = null;
    try {
      browser = tab.linkedBrowser;
    } catch {}
    if (browser && isBrowserPrivate(browser, { skipTabLookup: true })) { return true; }
  }
  try {
    if (lazy.PrivateTab?.isPrivate?.(tab)) { return true; }
  } catch {}
  let tabUcidRaw = 0;
  try {
    tabUcidRaw =
      tab.userContextId ||
      tab.getAttribute?.("usercontextid") ||
      tab.__SS_lazyData?.userContextId ||
      0;
  } catch {}
  const tabUcid = Number(tabUcidRaw);
  return tabUcid > 0 && isPrivateContainerId(tabUcid);
}

export function isBrowserPrivate(browser, opts = null) {
  if (!browser || typeof browser !== "object") { return false; }
  let win = null;
  try {
    win = browser.ownerGlobal || browser.ownerDocument?.defaultView || null;
  } catch {}
  if (win && isWindowPrivate(win)) { return true; }
  if (!opts?.skipTabLookup) {
    let tab = null;
    try {
      tab = win?.gBrowser?.getTabForBrowser?.(browser) || null;
    } catch {}
    if (tab) {
      if (isTabPrivate(tab, win)) { return true; }
      if (isLazyTab(tab)) {
        let lazyAttrUcid = 0;
        try {
          lazyAttrUcid = browser.getAttribute?.("usercontextid") || 0;
        } catch {}
        const lazyUcid = Number(lazyAttrUcid);
        return lazyUcid > 0 && isPrivateContainerId(lazyUcid);
      }
    }
  }
  try {
    if (browser.browsingContext?.usePrivateBrowsing) { return true; }
  } catch {}
  let principal = null;
  try {
    principal = browser.contentPrincipal;
  } catch {}
  if (principal?.originAttributes?.privateBrowsingId > 0) { return true; }
  try {
    if (lazy.PrivateBrowsingUtils?.isBrowserPrivate?.(browser)) { return true; }
  } catch {}
  let attrUcid = 0;
  try {
    attrUcid = browser.getAttribute?.("usercontextid") || 0;
  } catch {}
  const ucid = Number(
    attrUcid ||
    principal?.originAttributes?.userContextId ||
    0
  );
  return ucid > 0 && isPrivateContainerId(ucid);
}

export function assertNotPrivate(target, operation = "operation") {
  if (!target || typeof target !== "object") { return; }
  let isPrivate = false;
  if (isWindowLike(target)) {
    isPrivate = isWindowPrivate(target);
  } else if (isTabLikeObject(target)) {
    isPrivate = isTabPrivate(target);
  } else {
    isPrivate = isBrowserPrivate(target);
  }
  if (isPrivate) {
    throw new Error(`Refusing ${operation} on a private tab or window`);
  }
}

export const WfTabAuthority = {
  isWindowPrivate,
  isPrivateContainerId,
  isLazyTab,
  isTabPrivate,
  isBrowserPrivate,
  assertNotPrivate,
};
