/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const REUSE_PREF = "browser.tabs.disableSwitchToTab";

add_setup(async function testOriginalReuseMode() {
  await SpecialPowers.pushPrefEnv({ set: [[REUSE_PREF, 0]] });
});

add_task(async function testNoOtherTabsPresent() {
  let addonsWin = await loadInitialView("extension");
  let preferencesButton =
    addonsWin.document.querySelector("#preferencesButton");

  let preferencesPromise = BrowserTestUtils.waitForNewTab(
    gBrowser,
    "about:preferences"
  );

  preferencesButton.shadowRoot.querySelector("a").click();

  let preferencesTab = await preferencesPromise;

  is(
    gBrowser.currentURI.spec,
    "about:preferences",
    "about:preferences should open if neither it nor about:settings are present"
  );

  gBrowser.removeTab(preferencesTab);

  await closeView(addonsWin);
});

async function ensurePreferencesButtonFocusesTab(expectedUri) {
  let addonsWin = await loadInitialView("extension");
  let preferencesButton =
    addonsWin.document.querySelector("#preferencesButton");

  let tabCountBeforeClick = gBrowser.tabCount;
  EventUtils.synthesizeMouseAtCenter(preferencesButton, {}, addonsWin);
  let tabCountAfterClick = gBrowser.tabCount;

  is(
    tabCountAfterClick,
    tabCountBeforeClick,
    "preferences button should not open new tabs"
  );
  is(
    gBrowser.currentURI.spec,
    expectedUri,
    "the correct tab should be focused"
  );

  addonsWin.focus();
  await closeView(addonsWin);
}

add_task(async function testAboutPreferencesPresent() {
  await BrowserTestUtils.withNewTab("about:preferences", async () => {
    await ensurePreferencesButtonFocusesTab("about:preferences");
  });
});

add_task(async function testAboutSettingsPresent() {
  await BrowserTestUtils.withNewTab("about:settings", async () => {
    await ensurePreferencesButtonFocusesTab("about:settings");
  });
});

add_task(async function testAboutSettingsAndPreferencesPresent() {
  await BrowserTestUtils.withNewTab("about:settings", async () => {
    await BrowserTestUtils.withNewTab("about:preferences", async () => {
      await ensurePreferencesButtonFocusesTab("about:settings");
    });
  });
});

add_task(async function testLocalSettingsWhenReuseDisabled() {
  const other = await BrowserTestUtils.openNewBrowserWindow();
  try {
    const original = other.gBrowser.selectedTab;
    await BrowserTestUtils.openNewForegroundTab(other.gBrowser, "about:settings");
    other.gBrowser.selectedTab = original;
    await promiseFocus(window);
    // Unknown values must follow the same policy as openPreferences.
    for (const mode of [1, 2, -1, 3]) {
      await SpecialPowers.pushPrefEnv({ set: [[REUSE_PREF, mode]] });
      const addonsWin = await loadInitialView("extension");
      try {
        const before = gBrowser.tabCount;
        const opening = BrowserTestUtils.waitForNewTab(
          gBrowser,
          "about:preferences"
        );
        addonsWin.document
          .querySelector("#preferencesButton")
          .shadowRoot.querySelector("a")
          .click();
        const tab = await opening;
        try {
          is(gBrowser.tabCount, before + 1, "Opened one local tab");
          is(gBrowser.selectedTab, tab, "Settings opened in the caller");
          is(other.gBrowser.selectedTab, original, "Other window left alone");
        } finally {
          await BrowserTestUtils.removeTab(tab);
        }
      } finally {
        await closeView(addonsWin);
        await SpecialPowers.popPrefEnv();
      }
    }
  } finally {
    await BrowserTestUtils.closeWindow(other);
  }
});
