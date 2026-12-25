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

export function isTabPrivate(tab, win = null) {
  const w = win || tab?.ownerDocument?.defaultView || tab?.ownerGlobal || tab?.documentGlobal || null;
  if (w && isWindowPrivate(w)) { return true; }
  if (!tab) { return false; }
  if (tab.private === true || tab.privateTab === true) { return true; }
  try {
    if (
      tab.hasAttribute?.("waterfox-private") ||
      tab.hasAttribute?.("privatebrowsingmode") ||
      tab.hasAttribute?.("private")
    ) { return true; }
  } catch {}
  if (tab.linkedBrowser && isBrowserPrivate(tab.linkedBrowser, { skipTabLookup: true })) { return true; }
  try {
    if (lazy.PrivateTab?.isPrivate?.(tab)) { return true; }
  } catch {}
  const tabUcid = Number(tab.userContextId || tab.getAttribute?.("usercontextid") || 0);
  return tabUcid > 0 && isPrivateContainerId(tabUcid);
}

export function isBrowserPrivate(browser, opts = null) {
  if (!browser) { return false; }
  if (browser.browsingContext?.usePrivateBrowsing) { return true; }
  try {
    if (browser.contentPrincipal?.originAttributes?.privateBrowsingId > 0) { return true; }
  } catch {}
  try {
    if (lazy.PrivateBrowsingUtils?.isBrowserPrivate?.(browser)) { return true; }
  } catch {}
  const win = browser.ownerGlobal || browser.ownerDocument?.defaultView || null;
  if (win && isWindowPrivate(win)) { return true; }
  if (!opts?.skipTabLookup) {
    try {
      const tab = win?.gBrowser?.getTabForBrowser?.(browser) || null;
      if (tab && isTabPrivate(tab, win)) { return true; }
    } catch {}
  }
  const ucid = Number(
    browser.getAttribute?.("usercontextid") ||
    browser.contentPrincipal?.originAttributes?.userContextId ||
    0
  );
  return ucid > 0 && isPrivateContainerId(ucid);
}

export function assertNotPrivate(target, operation = "operation") {
  if (!target) { return; }
  const isTabLike = Boolean(target.linkedBrowser || target.tagName === "tab" || target.localName === "tab");
  if (isTabLike ? isTabPrivate(target) : isBrowserPrivate(target)) {
    throw new Error(`Refusing ${operation} on a private tab or window`);
  }
}

export const WfTabAuthority = {
  isWindowPrivate,
  isPrivateContainerId,
  isTabPrivate,
  isBrowserPrivate,
  assertNotPrivate,
};
