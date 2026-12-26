ChromeUtils.defineESModuleGetters(this, {
  SessionStore: "resource:///modules/sessionstore/SessionStore.sys.mjs",
});

add_task(async function () {
  await BrowserTestUtils.withNewTab(
    "https://example.com",
    async function (aBrowser) {
      BrowserTestUtils.startLoadingURIString(aBrowser, "https://example.org");
      await BrowserTestUtils.browserLoaded(aBrowser);

      let windowOpened = BrowserTestUtils.waitForNewWindow(
        "https://example.org"
      );
      let newWindow = gBrowser.replaceTabWithWindow(
        gBrowser.getTabForBrowser(aBrowser)
      );
      await windowOpened;
      let newTab = SessionStore.duplicateTab(
        newWindow,
        newWindow.gBrowser.selectedTab
      );

      await BrowserTestUtils.browserLoaded(newTab.linkedBrowser);

      await SpecialPowers.spawn(
        newTab.linkedBrowser,
        ["https://example.org"],
        async ORIGIN => {
          is(content.window.origin, ORIGIN);
        }
      );

      BrowserTestUtils.closeWindow(newWindow);
    }
  );
});

add_task(async function test_duplicate_grouped_tab_across_windows() {
  const inheritedKey = "waterfox-group-inherited";
  const otherWindow = await BrowserTestUtils.openNewBrowserWindow();
  try {
    for (const noncontiguous of [false, true]) {
      await BrowserTestUtils.withNewTab(
        { gBrowser, url: "https://example.com/" },
        async browser => {
          const source = gBrowser.getTabForBrowser(browser);
          const group = gBrowser.addTabGroup([source], { noncontiguous });
          SessionStore.setCustomTabValue(source, inheritedKey, group.id);
          const copy = SessionStore.duplicateTab(otherWindow, source);
          await promiseTabRestored(copy);

          is(copy.documentGlobal, otherWindow, "Copy belongs to target window");
          ok(
            otherWindow.gBrowser.tabs.includes(copy),
            "Copy is in the target strip"
          );
          is(copy.group, null, "Copy is independent of the source group");
          is(
            SessionStore.getCustomTabValue(copy, inheritedKey),
            "",
            "Copy has no inherited group marker"
          );
          is(
            SessionStore.getCustomTabValue(source, inheritedKey),
            group.id,
            "Source keeps its inherited group marker"
          );
          is(group.tabs.length, 1, "Source group still has one member");
          is(group.tabs[0], source, "The original tab stayed in its group");

          const local = SessionStore.duplicateTab(window, source);
          try {
            await promiseTabRestored(local);
            is(local.group, group, "Same-window copies inherit the group");
          } finally {
            BrowserTestUtils.removeTab(local);
          }
        }
      );
    }
  } finally {
    await BrowserTestUtils.closeWindow(otherWindow);
  }
});
