/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { BackgroundTabDeferral } = ChromeUtils.importESModule(
  "resource:///modules/BackgroundTabDeferral.sys.mjs"
);
const { SitePermissions } = ChromeUtils.importESModule(
  "resource:///modules/SitePermissions.sys.mjs"
);

const ORIGIN_A = "https://example.com";
const ORIGIN_B = "https://example.org";
const URL_A = `${ORIGIN_A}/browser/browser/base/content/test/general/dummy_page.html`;
const URL_B = `${ORIGIN_B}/browser/browser/base/content/test/general/dummy_page.html`;

add_setup(async function () {
  registerCleanupFunction(() => {
    Services.prefs.clearUserPref(BackgroundTabDeferral.DEFAULT_DEFER_PREF);
    Services.prefs.clearUserPref(BackgroundTabDeferral.APPLY_TO_EXTENSIONS_PREF);
    BackgroundTabDeferral.setSiteRule(ORIGIN_A, BackgroundTabDeferral.STATE_DEFAULT);
    BackgroundTabDeferral.setSiteRule(ORIGIN_B, BackgroundTabDeferral.STATE_DEFAULT);
  });
});

add_task(async function test_openLinkIn_defers_blocked_site_and_loads_on_select() {
  Services.prefs.setBoolPref(BackgroundTabDeferral.DEFAULT_DEFER_PREF, false);
  BackgroundTabDeferral.setSiteRule(ORIGIN_A, BackgroundTabDeferral.STATE_BLOCK);

  let referrerInfo = Cc["@mozilla.org/referrer-info;1"].createInstance(
    Ci.nsIReferrerInfo
  );
  referrerInfo.init(
    Ci.nsIReferrerInfo.STRICT_ORIGIN_WHEN_CROSS_ORIGIN,
    true,
    Services.io.newURI(`${ORIGIN_B}/source`)
  );

  let beforeCount = gBrowser.tabs.length;
  openLinkIn(URL_A, "tab", {
    inBackground: true,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
    referrerInfo,
    lazyTabTitle: "Deferred Sample Document",
  });

  is(gBrowser.tabs.length, beforeCount + 1, "Background tab created");
  let tab = gBrowser.tabs[gBrowser.tabs.length - 1];
  ok(tab.hasAttribute("pending"), "Blocked site background tab starts pending");
  ok(!tab.linkedBrowser.isConnected, "Lazy browser is not yet instantiated");

  // Selecting the tab wakes it up and loads the target URL cleanly.
  let loaded = BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, URL_A);
  gBrowser.selectedTab = tab;
  await loaded;

  ok(!tab.hasAttribute("pending"), "Tab is active and loaded after select");
  is(tab.linkedBrowser.currentURI.spec, URL_A, "Loaded exact target URL");
  BrowserTestUtils.removeTab(tab);
});

add_task(async function test_explicit_allow_survives_global_default_flip() {
  Services.prefs.setBoolPref(BackgroundTabDeferral.DEFAULT_DEFER_PREF, false);
  BackgroundTabDeferral.setSiteRule(ORIGIN_B, BackgroundTabDeferral.STATE_ALLOW);
  Services.prefs.setBoolPref(BackgroundTabDeferral.DEFAULT_DEFER_PREF, true);

  let principalB = Services.scriptSecurityManager.createContentPrincipal(
    Services.io.newURI(URL_B),
    {}
  );
  is(
    SitePermissions.getForPrincipal(principalB, BackgroundTabDeferral.PERM_ID).state,
    SitePermissions.ALLOW,
    "Explicit ALLOW survives toggling global default to defer"
  );

  let tab = null;
  let loadedPromise = BrowserTestUtils.waitForNewTab(gBrowser, URL_B, true);
  openLinkIn(URL_B, "tab", {
    inBackground: true,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  tab = await loadedPromise;
  ok(!tab.hasAttribute("pending"), "Explicitly allowed site loads automatically");
  BrowserTestUtils.removeTab(tab);
});
