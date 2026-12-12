/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { PrivateTab } = ChromeUtils.importESModule(
  "resource:///modules/PrivateTab.sys.mjs"
);

const TEST_URL = "https://example.com/";

registerCleanupFunction(() => {
  Services.prefs.clearUserPref("browser.tabs.selectedTabPrivate");
});

add_task(async function test_container_exists() {
  ok(PrivateTab.container, "The private container exists");
  is(PrivateTab.container.name, "Private", "The container keeps its 140 name");
  Assert.greater(
    PrivateTab.userContextId,
    0,
    "The container has a user context id"
  );
});

add_task(async function test_move_last_private_tab_keeps_container_data() {
  const tab = BrowserTestUtils.addTab(gBrowser, TEST_URL, {
    userContextId: PrivateTab.userContextId,
  });
  const clearData = PrivateTab.clearData;
  let clearCount = 0;
  let newWindow;
  try {
    await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, TEST_URL);
    await BrowserTestUtils.switchTab(gBrowser, tab);
    const storageKey = "waterfox-private-tab-move";
    await SpecialPowers.spawn(tab.linkedBrowser, [storageKey], key => {
      content.localStorage.setItem(key, "preserved");
    });

    let privateTabCount = 0;
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      if (!win.closed && win.gBrowser) {
        privateTabCount += win.gBrowser.tabs.filter(otherTab =>
          PrivateTab.isPrivate(otherTab)
        ).length;
      }
    }
    is(privateTabCount, 1, "Only the tab being moved is private");

    PrivateTab.clearData = function () {
      clearCount++;
      return clearData.call(this);
    };

    const delayedStartup = BrowserTestUtils.waitForNewWindow();
    newWindow = gBrowser.replaceTabWithWindow(tab);
    await delayedStartup;
    await new Promise(resolve => Services.tm.dispatchToMainThread(resolve));

    is(
      newWindow.gBrowser.selectedTab.userContextId,
      PrivateTab.userContextId,
      "The moved tab keeps the private container"
    );
    is(clearCount, 0, "Moving the last private tab does not clear its data");
    const storedValue = await SpecialPowers.spawn(
      newWindow.gBrowser.selectedBrowser,
      [storageKey],
      key => content.localStorage.getItem(key)
    );
    is(storedValue, "preserved", "The moved tab retains local storage");
    await BrowserTestUtils.closeWindow(newWindow);
    Assert.greater(
      clearCount,
      0,
      "Closing the destination window clears its private container data"
    );
  } finally {
    PrivateTab.clearData = clearData;
    try {
      if (newWindow && !newWindow.closed) {
        await BrowserTestUtils.closeWindow(newWindow);
      }
    } finally {
      if (tab.isConnected && !tab.closing) {
        await BrowserTestUtils.removeTab(tab);
      }
    }
  }
});

add_task(async function test_toggle_private_and_back() {
  let tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, TEST_URL);

  let privateTab = await PrivateTab.togglePrivate(window, tab);
  is(
    privateTab.userContextId,
    PrivateTab.userContextId,
    "The toggled tab joins the private container"
  );
  await BrowserTestUtils.browserLoaded(
    privateTab.linkedBrowser,
    false,
    null,
    true
  );
  is(
    privateTab.linkedBrowser.currentURI.spec,
    TEST_URL,
    "The page survives the toggle"
  );
  ok(
    privateTab.hasAttribute("waterfox-private"),
    "The tab carries the styling attribute"
  );
  is(gBrowser.selectedTab, privateTab, "The toggled tab stays selected");
  ok(gURLBar.isPrivate, "The urlbar treats the private tab as private");
  is(
    Services.prefs.getBoolPref("browser.tabs.selectedTabPrivate"),
    true,
    "The selected tab private pref follows the selection"
  );
  ok(
    document.documentElement.hasAttribute("waterfox-private-tab"),
    "The window indicator attribute is set"
  );

  let normalTab = await PrivateTab.togglePrivate(window, privateTab);
  is(normalTab.userContextId, 0, "Toggling back leaves the container");
  await BrowserTestUtils.browserLoaded(
    normalTab.linkedBrowser,
    false,
    null,
    true
  );
  ok(!gURLBar.isPrivate, "The urlbar returns to normal");

  BrowserTestUtils.removeTab(normalTab);
});

add_task(async function test_cancel_private_toggle_preserves_original_tab() {
  await SpecialPowers.pushPrefEnv({
    set: [["dom.require_user_interaction_for_beforeunload", false]],
  });
  try {
    for (const userContextId of [0, PrivateTab.userContextId]) {
      const existing = new Set(gBrowser.tabs);
      const tab = BrowserTestUtils.addTab(gBrowser, TEST_URL, { userContextId });
      try {
        await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, TEST_URL);
        await BrowserTestUtils.switchTab(gBrowser, tab);
        await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
          content.onbeforeunload = event => {
            event.preventDefault();
            event.returnValue = "keep this page";
          };
        });
        const tabsBefore = Array.from(gBrowser.tabs);
        const prompt = BrowserTestUtils.promiseAlertDialogOpen("cancel");
        const conversion = PrivateTab.togglePrivate(window, tab);
        await prompt;
        is(await conversion, null, "Canceling unload cancels the privacy change");
        is(gBrowser.selectedTab, tab, "The original page remains selected");
        is(tab.userContextId, userContextId, "The original privacy is unchanged");
        ok(!tab.closing, "The original tab remains open");
        is(gBrowser.tabs.length, tabsBefore.length, "No replacement tab remains");
        ok(
          tabsBefore.every((item, index) => gBrowser.tabs[index] === item),
          "The original tabs retain their positions"
        );
      } finally {
        if (tab.isConnected && !tab.closing) {
          await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
            content.onbeforeunload = null;
          });
        }
        for (const added of Array.from(gBrowser.tabs)) {
          if (!existing.has(added) && !added.closing) {
            await BrowserTestUtils.removeTab(added);
          }
        }
      }
    }
  } finally {
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function test_new_private_tab() {
  let tab = PrivateTab.openNewPrivateTab(window);
  is(
    tab.userContextId,
    PrivateTab.userContextId,
    "The new tab opens in the private container"
  );
  BrowserTestUtils.removeTab(tab);
  is(
    Services.prefs.getBoolPref("browser.tabs.selectedTabPrivate"),
    false,
    "The pref clears once a normal tab is selected again"
  );
});

add_task(async function test_move_private_tabs_to_new_window() {
  const urls = [
    "about:blank?waterfox-private-move-a",
    "about:blank?waterfox-private-move-b",
  ];
  const tabs = urls.map(url =>
    BrowserTestUtils.addTab(gBrowser, url, {
      userContextId: PrivateTab.userContextId,
    })
  );
  await Promise.all(
    tabs.map((tab, i) =>
      BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, urls[i])
    )
  );
  await BrowserTestUtils.switchTab(gBrowser, tabs[0]);
  gBrowser.addToMultiSelectedTabs(tabs[1]);

  const delayedStartup = BrowserTestUtils.waitForNewWindow();
  const newWindow = gBrowser.replaceTabsWithWindow(tabs[1]);
  await delayedStartup;

  try {
    const movedURLs = newWindow.gBrowser.tabs
      .filter(tab => tab.userContextId == PrivateTab.userContextId)
      .map(tab => tab.linkedBrowser.currentURI.spec);
    Assert.deepEqual(
      movedURLs,
      urls,
      "Moved private tabs stay open in the new window"
    );
    is(
      newWindow.gBrowser.tabs.length,
      urls.length,
      "The new window holds only the moved tabs"
    );
  } finally {
    await BrowserTestUtils.closeWindow(newWindow);
  }
});

add_task(async function test_content_window_private_pref() {
  Services.prefs.setBoolPref("browser.tabs.selectedTabPrivate", true);
  ok(
    PrivateBrowsingUtils.isContentWindowPrivate(window),
    "isContentWindowPrivate honors the selected tab pref"
  );
  Services.prefs.setBoolPref("browser.tabs.selectedTabPrivate", false);
  ok(
    !PrivateBrowsingUtils.isContentWindowPrivate(window),
    "isContentWindowPrivate returns to the load context"
  );
});

add_task(async function test_open_link_in_private_tab() {
  const sourceURL =
    "https://example.org/document-builder.sjs?html=" +
    encodeURIComponent(`<a id="link" href="${TEST_URL}">link</a>`);

  await BrowserTestUtils.withNewTab(sourceURL, async browser => {
    const popupShown = BrowserTestUtils.waitForEvent(
      document,
      "popupshown",
      false,
      event => event.target.id == "contentAreaContextMenu"
    );
    await BrowserTestUtils.synthesizeMouseAtCenter(
      "#link",
      { type: "contextmenu" },
      browser
    );
    await popupShown;

    const contextMenu = document.getElementById("contentAreaContextMenu");
    const menuItem = document.getElementById("openLinkInPrivateTab");
    ok(!menuItem.hidden, "The private tab menu item is visible for links");
    is(
      menuItem.previousElementSibling.id,
      "context-openlinkintab",
      "The private tab menu item follows the regular tab item"
    );

    const tabOpened = BrowserTestUtils.waitForNewTab(gBrowser, TEST_URL, true);
    contextMenu.activateItem(menuItem);
    const tab = await tabOpened;

    is(
      tab.userContextId,
      PrivateTab.userContextId,
      "The link opens in the private container"
    );
    BrowserTestUtils.removeTab(tab);
  });
});

add_task(async function test_menu_items_exist() {
  for (let id of [
    "toggleTabPrivateState",
    "menu_newPrivateTab",
    "openLinkInPrivateTab",
    "openPrivate",
    "openAllPrivate",
    "openAllLinksPrivate",
  ]) {
    ok(document.getElementById(id), `The ${id} menu item exists`);
  }
});

add_task(async function test_private_toggle_rechecks_after_context_creation() {
  const { TabIsolation } = ChromeUtils.importESModule(
    "resource:///modules/TabIsolation.sys.mjs"
  );
  const { TabStateFlusher } = ChromeUtils.importESModule(
    "resource:///modules/sessionstore/TabStateFlusher.sys.mjs"
  );
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, TEST_URL);
  const originalContext = TabIsolation.contextForPrivacy;
  const originalFlush = TabStateFlusher.flush;
  let releaseContext;
  let contextStarted;
  const contextReady = new Promise(resolve => { contextStarted = resolve; });
  const context = new Promise(resolve => { releaseContext = resolve; });
  let closed = false;
  let staleFlushes = 0;
  try {
    TabIsolation.contextForPrivacy = async target => {
      Assert.strictEqual(target, tab);
      contextStarted();
      return context;
    };
    TabStateFlusher.flush = function (target) {
      if (closed) {
        staleFlushes++;
        return Promise.resolve();
      }
      return originalFlush.call(this, target);
    };
    const conversion = PrivateTab.togglePrivate(window, tab);
    await contextReady;
    await BrowserTestUtils.removeTab(tab);
    closed = true;
    releaseContext(PrivateTab.userContextId);
    Assert.equal(await conversion, null, "The closed source cancels the toggle");
    Assert.equal(staleFlushes, 0, "A canceled toggle does not flush a closed browser");
  } finally {
    releaseContext(PrivateTab.userContextId);
    TabIsolation.contextForPrivacy = originalContext;
    TabStateFlusher.flush = originalFlush;
    if (tab.isConnected && !tab.closing) {
      await BrowserTestUtils.removeTab(tab);
    }
  }
});

add_task(async function test_form_history_parent_uses_submitting_tab_privacy() {
  const { ContextualIdentityService } = ChromeUtils.importESModule(
    "resource://gre/modules/ContextualIdentityService.sys.mjs"
  );
  const { FormHistory } = ChromeUtils.importESModule(
    "resource://gre/modules/FormHistory.sys.mjs"
  );
  const fieldname = "waterfox-private-form-history-parent";
  const tabs = [];
  const identities = [];
  let privateWindow;
  await FormHistory.update({ op: "remove", fieldname });
  const submit = async (tab, value, expected) => {
    const actor = tab.linkedBrowser.browsingContext.currentWindowGlobal.getActor(
      "FormHistory"
    );
    await actor.receiveMessage({
      name: "FormHistory:FormSubmitEntries",
      data: [{ name: fieldname, value }],
    });
    is(await FormHistory.count({ fieldname, value }), expected, value);
  };
  try {
    const normal = await BrowserTestUtils.openNewForegroundTab(
      gBrowser,
      TEST_URL
    );
    tabs.push(normal);
    for (const privateTab of [false, true]) {
      identities.push(
        await ContextualIdentityService.createTabIsolation(
          privateTab ? PrivateTab.userContextId : 0,
          { privateTab }
        )
      );
    }
    const contexts = [
      {
        id: PrivateTab.userContextId,
        label: "background private container",
        expected: 0,
      },
      {
        id: identities[0].userContextId,
        label: "background ordinary isolation",
        expected: 1,
      },
      {
        id: identities[1].userContextId,
        label: "background private isolation",
        expected: 0,
      },
    ];
    for (const { id, label, expected } of contexts) {
      const tab = BrowserTestUtils.addTab(gBrowser, TEST_URL, {
        userContextId: id,
      });
      tabs.push(tab);
      await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, TEST_URL);
      is(gBrowser.selectedTab, normal, "The ordinary tab remains selected");
      await submit(tab, label, expected);
    }
    await BrowserTestUtils.switchTab(gBrowser, tabs[1]);
    await submit(normal, "ordinary source with a private tab selected", 1);

    privateWindow = await BrowserTestUtils.openNewBrowserWindow({
      private: true,
    });
    const privateTab = await BrowserTestUtils.openNewForegroundTab(
      privateWindow.gBrowser,
      TEST_URL
    );
    await submit(privateTab, "native private window", 0);
  } finally {
    if (privateWindow && !privateWindow.closed) {
      await BrowserTestUtils.closeWindow(privateWindow);
    }
    for (const tab of tabs.reverse()) {
      if (tab.isConnected && !tab.closing) {
        await BrowserTestUtils.removeTab(tab);
      }
    }
    for (const identity of identities) {
      ContextualIdentityService.removeTabIsolation(identity.userContextId);
    }
    await FormHistory.update({ op: "remove", fieldname });
  }
});

add_task(async function test_form_history_parent_ignores_closing_private_isolation() {
  const { ContextualIdentityService } = ChromeUtils.importESModule(
    "resource://gre/modules/ContextualIdentityService.sys.mjs"
  );
  const { FormHistory } = ChromeUtils.importESModule(
    "resource://gre/modules/FormHistory.sys.mjs"
  );
  const fieldname = "waterfox-closing-private-form-history-parent";
  const value = "submitted while the closing browser is still connected";
  await FormHistory.update({ op: "remove", fieldname });
  ok(!PrivateTab._anyPrivateTabs(), "No private tabs remain from earlier tests");
  const identity = await ContextualIdentityService.createTabIsolation(
    PrivateTab.userContextId,
    { privateTab: true }
  );
  const tab = BrowserTestUtils.addTab(gBrowser, TEST_URL, {
    userContextId: identity.userContextId,
  });
  let write;
  let onClose;
  let sawClose = false;
  try {
    await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, TEST_URL);
    const actor = tab.linkedBrowser.browsingContext.currentWindowGlobal.getActor(
      "FormHistory"
    );
    onClose = event => {
      if (event.target != tab) {
        return;
      }
      sawClose = true;
      ok(tab.closing, "The tab is closing before its browser is removed");
      ok(tab.linkedBrowser.isConnected, "The browser remains connected");
      is(
        ContextualIdentityService.getTabIsolation(identity.userContextId),
        null,
        "The final private tab has already cleared its isolation identity"
      );
      write = actor.receiveMessage({
        name: "FormHistory:FormSubmitEntries",
        data: [{ name: fieldname, value }],
      });
    };
    gBrowser.tabContainer.addEventListener("TabClose", onClose);
    await BrowserTestUtils.removeTab(tab);
    ok(sawClose, "The submission was tested during TabClose");
    await write;
    is(await FormHistory.count({ fieldname, value }), 0, "No value was saved");
  } finally {
    if (onClose) {
      gBrowser.tabContainer.removeEventListener("TabClose", onClose);
    }
    if (tab.isConnected && !tab.closing) {
      await BrowserTestUtils.removeTab(tab);
    }
    ContextualIdentityService.removeTabIsolation(identity.userContextId);
    await FormHistory.update({ op: "remove", fieldname });
  }
});
