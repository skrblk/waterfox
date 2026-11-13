/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { TabFeatures: Controls } = ChromeUtils.importESModule(
  "resource:///modules/TabFeatures.sys.mjs"
);
const { SessionStore: ControlsSessionStore } = ChromeUtils.importESModule(
  "resource:///modules/sessionstore/SessionStore.sys.mjs"
);

async function openControlsMenu(tab) {
  const win = tab.documentGlobal;
  const menu = win.document.getElementById("tabContextMenu");
  const shown = BrowserTestUtils.waitForPopupEvent(menu, "shown");
  EventUtils.synthesizeMouseAtCenter(
    tab,
    { type: "contextmenu", button: 2 },
    win
  );
  await shown;
  return menu;
}

async function closeControlsMenu(menu) {
  if (menu && menu.state != "closed") {
    const hidden = BrowserTestUtils.waitForPopupEvent(menu, "hidden");
    menu.hidePopup();
    await hidden;
  }
}

async function addControlsTab(browser, title) {
  const url = `data:text/html,<title>${encodeURIComponent(title)}</title>`;
  const tab = BrowserTestUtils.addTab(browser, url);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  await TestUtils.waitForCondition(
    () => tab.label == title,
    "Page title applied"
  );
  return tab;
}

async function removeControlsTabs(originalTabs) {
  await closeControlsMenu(document.getElementById("tabContextMenu"));
  for (const tab of Array.from(gBrowser.tabs).reverse()) {
    if (!originalTabs.has(tab)) {
      await BrowserTestUtils.removeTab(tab);
    }
  }
}

add_task(async function test_custom_title_updates_auth_and_reset_menu() {
  const originalTabs = new Set(gBrowser.tabs);
  try {
    const tab = await addControlsTab(gBrowser, "Original page title");
    await BrowserTestUtils.switchTab(gBrowser, tab);
    Controls.setCustomTitle(tab, "  Project notes  ");
    is(tab.label, "Project notes", "Renaming trims surrounding whitespace");

    await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
      content.document.title = "Updated page title";
    });
    await TestUtils.waitForCondition(
      () => tab.linkedBrowser.contentTitle == "Updated page title",
      "The page changed its own title"
    );
    gBrowser.setTabTitle(tab);
    is(
      tab.label,
      "Project notes",
      "Page title changes preserve the custom title"
    );
    gBrowser.setInitialTabTitle(tab, "Restored initial title");
    is(
      tab.label,
      "Project notes",
      "Initial-title updates preserve the custom title"
    );

    gBrowser.setTabLabelForAuthPrompts(tab, "Authentication: auth.example");
    is(
      tab.label,
      "Authentication: auth.example",
      "Authentication origin overrides a custom title"
    );
    gBrowser.setTabTitle(tab);
    is(
      tab.label,
      "Project notes",
      "Normal title resumes after the authentication label"
    );

    const menu = await openControlsMenu(tab);
    const reset = document.getElementById("context_resetTabTitle");
    ok(!reset.hidden, "Restore Page Title is offered for a renamed tab");
    const hidden = BrowserTestUtils.waitForPopupEvent(menu, "hidden");
    menu.activateItem(reset);
    await hidden;
    is(
      tab.label,
      "Updated page title",
      "The menu restores the current page title"
    );
    ok(
      !tab.hasAttribute("waterfox-custom-title"),
      "Reset removes the saved override"
    );
    await openControlsMenu(tab);
    ok(reset.hidden, "Restore Page Title hides after the override is removed");
  } finally {
    await removeControlsTabs(originalTabs);
  }
});

add_task(
  async function test_custom_title_session_restore_duplicate_and_adoption() {
    const originalTabs = new Set(gBrowser.tabs);
    let destination;
    try {
      const tab = await addControlsTab(gBrowser, "Session page title");
      Controls.setCustomTitle(tab, "Saved project title");
      await gBrowser.TabStateFlusher.flush(tab.linkedBrowser);
      const state = JSON.parse(ControlsSessionStore.getTabState(tab));
      is(
        state.attributes["waterfox-custom-title"],
        "Saved project title",
        "SessionStore serializes the override"
      );

      const restored = BrowserTestUtils.addTab(gBrowser, "about:blank");
      const restoredEvent = BrowserTestUtils.waitForEvent(
        restored,
        "SSTabRestored"
      );
      ControlsSessionStore.setTabState(restored, JSON.stringify(state));
      await BrowserTestUtils.switchTab(gBrowser, restored);
      await restoredEvent;
      is(
        restored.label,
        "Saved project title",
        "Restoration reapplies the custom label"
      );

      const duplicate = ControlsSessionStore.duplicateTab(window, tab);
      const duplicatedEvent = BrowserTestUtils.waitForEvent(
        duplicate,
        "SSTabRestored"
      );
      await BrowserTestUtils.switchTab(gBrowser, duplicate);
      await duplicatedEvent;
      is(
        duplicate.getAttribute("waterfox-custom-title"),
        "Saved project title",
        "Duplication retains the override"
      );
      is(
        duplicate.label,
        "Saved project title",
        "Duplicated tab displays the override"
      );

      destination = await BrowserTestUtils.openNewBrowserWindow();
      const adopted = destination.gBrowser.adoptTab(duplicate, {
        tabIndex: destination.gBrowser.tabs.length,
        selectTab: true,
      });
      ok(adopted, "The duplicate can be adopted by another window");
      is(
        adopted.getAttribute("waterfox-custom-title"),
        "Saved project title",
        "Adoption retains the saved override"
      );
      destination.gBrowser.setTabTitle(adopted);
      is(
        adopted.label,
        "Saved project title",
        "Adopted tab displays the custom title"
      );

      delete state.attributes["waterfox-custom-title"];
      const resetEvent = BrowserTestUtils.waitForEvent(
        restored,
        "SSTabRestored"
      );
      ControlsSessionStore.setTabState(restored, JSON.stringify(state));
      await BrowserTestUtils.switchTab(gBrowser, restored);
      await resetEvent;
      ok(
        !restored.hasAttribute("waterfox-custom-title"),
        "Restoring ordinary state clears a stale override"
      );
      is(
        restored.label,
        "Session page title",
        "Ordinary restored state uses the page title"
      );
    } finally {
      if (destination && !destination.closed) {
        await BrowserTestUtils.closeWindow(destination);
      }
      await removeControlsTabs(originalTabs);
    }
  }
);

add_task(async function test_custom_title_clears_before_lazy_restore_label() {
  const tab = gBrowser.addTrustedTab("https://example.com/lazy-title", {
    createLazyBrowser: true,
    skipAnimation: true,
  });
  try {
    const state = {
      entries: [
        { url: "https://example.com/lazy-title", title: "Saved page title" },
      ],
      index: 1,
      attributes: { "waterfox-custom-title": "Saved custom title" },
    };
    ControlsSessionStore.setTabState(tab, JSON.stringify(state));
    await TestUtils.waitForCondition(
      () => tab.label == "Saved custom title",
      "The lazy tab displays its restored custom title"
    );
    ok(!tab.linkedPanel, "Restoring a custom title does not load the lazy tab");

    delete state.attributes;
    ControlsSessionStore.setTabState(tab, JSON.stringify(state));
    await TestUtils.waitForCondition(
      () => tab.label == "Saved page title",
      "An omitted attributes object clears the override before the lazy label is restored"
    );
    ok(
      !tab.hasAttribute("waterfox-custom-title"),
      "Ordinary state clears the old custom title"
    );
    ok(!tab.linkedPanel, "Clearing the custom title leaves the tab unloaded");
  } finally {
    await BrowserTestUtils.removeTab(tab);
  }
});
