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

async function openControlsWindowMenu(tab) {
  await openControlsMenu(tab);
  const win = tab.documentGlobal;
  const popup = win.document.getElementById("moveTabOptionsMenu");
  const shown = BrowserTestUtils.waitForPopupEvent(popup, "shown");
  win.document.getElementById("context_moveTabOptions").openMenu(true);
  await shown;
  return popup;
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

function assertControlsOrder(actual, expected, message) {
  is(actual.length, expected.length, `${message}: length`);
  expected.forEach((tab, index) =>
    is(actual[index], tab, `${message}: ${index}`)
  );
}

async function removeControlsTabs(originalTabs) {
  await closeControlsMenu(document.getElementById("tabContextMenu"));
  for (const tab of Array.from(gBrowser.tabs).reverse()) {
    if (!originalTabs.has(tab)) {
      await BrowserTestUtils.removeTab(tab);
    }
  }
}

async function enableControlsTree(win) {
  const { TreeTabsStore } = ChromeUtils.importESModule(
    "resource:///modules/TreeTabsStore.sys.mjs"
  );
  await TestUtils.waitForCondition(
    () => win.gBrowser.tabContainer.verticalMode,
    "Vertical tabs enabled"
  );
  win.gBrowser.TreeTabsService.init(win);
  TreeTabsStore.clearRestoreGuard(win);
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

add_task(async function test_window_menu_ids_counts_and_compatibility() {
  const { BrowserWindowTracker } = ChromeUtils.importESModule(
    "resource:///modules/BrowserWindowTracker.sys.mjs"
  );
  const { ExtensionParent } = ChromeUtils.importESModule(
    "resource://gre/modules/ExtensionParent.sys.mjs"
  );
  const originalTabs = new Set(gBrowser.tabs);
  let destination;
  let privateWindow;
  try {
    destination = await BrowserTestUtils.openNewBrowserWindow();
    privateWindow = await BrowserTestUtils.openNewBrowserWindow({
      private: true,
    });
    const hiddenTab = BrowserTestUtils.addTab(
      destination.gBrowser,
      "about:blank"
    );
    destination.gBrowser.hideTab(hiddenTab);
    const lazyTab = destination.gBrowser.addTrustedTab(
      "https://example.com/unloaded",
      {
        createLazyBrowser: true,
        skipAnimation: true,
      }
    );
    ok(hiddenTab.hidden, "The count fixture includes a hidden tab");
    ok(!lazyTab.linkedPanel, "The count fixture includes an unloaded tab");
    const tab = BrowserTestUtils.addTab(gBrowser, "about:blank");
    await BrowserTestUtils.switchTab(gBrowser, tab);
    const popup = await openControlsWindowMenu(tab);
    const entries = [...popup.querySelectorAll(".tab-move-window")];
    const expected = BrowserWindowTracker.orderedWindows.filter(
      win =>
        !win.closed &&
        win.gBrowser &&
        win.toolbar.visible &&
        !win.document.documentElement.hasAttribute("taskbartab")
    );
    is(entries.length, expected.length, "Every normal browser window appears");
    for (const win of expected) {
      const id = ExtensionParent.apiManager.global.windowTracker.getId(win);
      const item = entries.find(
        entry => entry.getAttribute("data-window-id") == id
      );
      ok(item, "Window entry uses the WebExtensions window ID");
      ok(item.label.includes(String(id)), "Window ID is visible in its label");
    }
    const currentItem = entries.find(
      item =>
        item.getAttribute("data-window-id") == window.docShell.outerWindowID
    );
    ok(currentItem.disabled, "The current window is listed but disabled");
    const privateItem = entries.find(
      item =>
        item.getAttribute("data-window-id") ==
        privateWindow.docShell.outerWindowID
    );
    ok(
      privateItem.disabled,
      "A window with incompatible privacy mode is disabled"
    );
    const targetItem = entries.find(
      item =>
        item.getAttribute("data-window-id") ==
        destination.docShell.outerWindowID
    );
    ok(!targetItem.disabled, "A compatible destination is enabled");
    ok(
      targetItem.label.includes("3 tabs"),
      "Window count includes hidden and unloaded tabs"
    );

    await BrowserTestUtils.closeWindow(destination);
    is(
      Controls.moveTabsToWindow(window, destination, [tab]).size,
      0,
      "A closed destination rejects a stale command"
    );
    ok(tab.isConnected, "A rejected move retains its source tab");
  } finally {
    await closeControlsMenu(document.getElementById("tabContextMenu"));
    if (privateWindow && !privateWindow.closed) {
      await BrowserTestUtils.closeWindow(privateWindow);
    }
    if (destination && !destination.closed) {
      await BrowserTestUtils.closeWindow(destination);
    }
    await removeControlsTabs(originalTabs);
  }
});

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

add_task(async function test_window_menu_keeps_profile_sections_stable() {
  const tab = BrowserTestUtils.addTab(gBrowser, "about:blank");
  const popup = document.getElementById("moveTabOptionsMenu");
  const profileSeparator = document.getElementById("moveTabSeparator");
  const windowSeparator = document.getElementById("moveTabToWindowSeparator");
  const profileItems = [];
  const wasHidden = profileSeparator.hidden;
  try {
    await openControlsMenu(tab);
    await closeControlsMenu(document.getElementById("tabContextMenu"));
    for (let index = 0; index < 2; index++) {
      const item = document.createXULElement("menuitem");
      item.setAttribute("profileid", `test-window-menu-profile-${index}`);
      item.setAttribute("label", `Test profile ${index}`);
      popup.appendChild(item);
      profileItems.push(item);
    }
    profileSeparator.hidden = false;
    for (let iteration = 0; iteration < 2; iteration++) {
      Controls.populateWindowMenu(window, popup);
      const items = [...popup.children];
      const windows = [...popup.querySelectorAll(".tab-move-window")];
      ok(
        windows.length > 0,
        "Window entries are populated beside profile entries"
      );
      ok(
        windows.every(
          item => items.indexOf(windowSeparator) < items.indexOf(item)
        ),
        "The window separator precedes every window entry"
      );
      ok(
        windows.every(
          item => items.indexOf(item) < items.indexOf(profileSeparator)
        ),
        "Window entries remain before the profile separator across refreshes"
      );
      ok(
        profileItems.every(
          item => items.indexOf(profileSeparator) < items.indexOf(item)
        ),
        "Profile entries keep their own section after the windows"
      );
    }
  } finally {
    profileItems.forEach(item => item.remove());
    profileSeparator.hidden = wasHidden;
    for (const item of popup.querySelectorAll(".tab-move-window")) {
      item.remove();
    }
    await BrowserTestUtils.removeTab(tab);
  }
});

add_task(
  async function test_move_with_tree_disabled_preserves_saved_metadata() {
    const originalTabs = new Set(gBrowser.tabs);
    const { TreeTabsStore } = ChromeUtils.importESModule(
      "resource:///modules/TreeTabsStore.sys.mjs"
    );
    let destination;
    await SpecialPowers.pushPrefEnv({
      set: [
        ["sidebar.revamp", true],
        ["sidebar.verticalTabs", true],
        ["browser.tabs.verticalTabs.tree.enabled", true],
        ["browser.tabs.verticalTabs.tree.autoAttach", 0],
      ],
    });
    try {
      destination = await BrowserTestUtils.openNewBrowserWindow();
      await enableControlsTree(window);
      await enableControlsTree(destination);
      const tree = gBrowser.TreeTabsService;
      const parent = BrowserTestUtils.addTab(gBrowser, "about:blank");
      const child = BrowserTestUtils.addTab(gBrowser, "about:blank");
      tree.attachTab(child, parent);
      tree.setSticky(child, true);
      TreeTabsStore.saveTabState(parent);
      TreeTabsStore.saveTabState(child);
      TreeTabsStore.saveWindowStructure(window);

      Services.prefs.setBoolPref(
        "browser.tabs.verticalTabs.tree.enabled",
        false
      );
      const moved = Controls.moveTabsToWindow(window, destination, [
        parent,
        child,
      ]);
      is(moved.size, 2, "Moving tabs works with tree tabs disabled");
      Services.prefs.setBoolPref(
        "browser.tabs.verticalTabs.tree.enabled",
        true
      );
      await TestUtils.waitForCondition(
        () =>
          tree.getParent(moved.get(child)) == moved.get(parent) &&
          tree.isSticky(moved.get(child)),
        "Reenabling trees restores the moved hierarchy and sticky choice"
      );
      is(
        tree.getParent(moved.get(child)),
        moved.get(parent),
        "The saved relationship survives the move"
      );
      ok(
        tree.isSticky(moved.get(child)),
        "The saved sticky choice survives the move"
      );
    } finally {
      if (destination && !destination.closed) {
        await BrowserTestUtils.closeWindow(destination);
      }
      await removeControlsTabs(originalTabs);
      await SpecialPowers.popPrefEnv();
    }
  }
);

add_task(
  async function test_move_selection_preserves_nested_branches_and_pins() {
    const originalTabs = new Set(gBrowser.tabs);
    let destination;
    await SpecialPowers.pushPrefEnv({
      set: [
        ["sidebar.revamp", true],
        ["sidebar.verticalTabs", true],
        ["browser.tabs.verticalTabs.tree.enabled", true],
        ["browser.tabs.verticalTabs.tree.autoAttach", 0],
      ],
    });
    try {
      destination = await BrowserTestUtils.openNewBrowserWindow();
      await enableControlsTree(window);
      await enableControlsTree(destination);
      const tree = gBrowser.TreeTabsService;
      const makeTab = () => BrowserTestUtils.addTab(gBrowser, "about:blank");
      const pinned = makeTab();
      gBrowser.pinTab(pinned);
      const parent = makeTab();
      const before = makeTab();
      const branch = makeTab();
      const child = makeTab();
      const grandchild = makeTab();
      const after = makeTab();
      const other = makeTab();
      for (const [tab, owner] of [
        [before, parent],
        [branch, parent],
        [child, branch],
        [grandchild, child],
        [after, parent],
      ]) {
        ok(tree.attachTab(tab, owner), "Tree fixture attaches its child");
      }
      tree.collapseSubtree(branch);
      Controls.setCustomTitle(branch, "Moved branch");
      await BrowserTestUtils.switchTab(gBrowser, branch);
      const existing = [...destination.gBrowser.tabs];
      const moved = Controls.moveTabsToWindow(window, destination, [
        pinned,
        branch,
        other,
      ]);
      is(
        moved.size,
        5,
        "Moving separated selections includes the complete descendant branch"
      );
      ok(moved.get(pinned).pinned, "Adoption preserves the pinned tab");
      is(
        tree.getParent(moved.get(branch)),
        null,
        "A moved branch becomes a destination root"
      );
      is(
        tree.getParent(moved.get(child)),
        moved.get(branch),
        "Child remains under the moved branch"
      );
      is(
        tree.getParent(moved.get(grandchild)),
        moved.get(child),
        "Grandchild retains its parent"
      );
      ok(
        tree.isCollapsed(moved.get(branch)),
        "The branch keeps its collapsed state"
      );
      is(
        moved.get(branch).label,
        "Moved branch",
        "Moving preserves the custom title"
      );
      is(
        destination.gBrowser.selectedTab,
        moved.get(branch),
        "The selected source tab remains selected"
      );
      assertControlsOrder(
        tree.getChildren(parent),
        [before, after],
        "Unmoved siblings retain their source parent and order"
      );
      assertControlsOrder(
        Array.from(gBrowser.tabs).filter(tab =>
          [parent, before, after].includes(tab)
        ),
        [parent, before, after],
        "The surviving source subtree keeps strip order"
      );
      assertControlsOrder(
        Array.from(destination.gBrowser.tabs),
        [
          moved.get(pinned),
          ...existing,
          moved.get(branch),
          moved.get(child),
          moved.get(grandchild),
          moved.get(other),
        ],
        "Destination strip preserves pinned placement and complete branch order"
      );
    } finally {
      if (destination && !destination.closed) {
        await BrowserTestUtils.closeWindow(destination);
      }
      await removeControlsTabs(originalTabs);
      await SpecialPowers.popPrefEnv();
    }
  }
);

add_task(async function test_single_tab_window_can_move_from_menu() {
  let source;
  const originalTabs = new Set(gBrowser.tabs);
  try {
    source = await BrowserTestUtils.openNewBrowserWindow();
    const sourceTab = source.gBrowser.selectedTab;
    is(source.gBrowser.tabs.length, 1, "The source has only one tab");
    Controls.setCustomTitle(sourceTab, "Last window tab");
    const popup = await openControlsWindowMenu(sourceTab);
    ok(
      !source.document.getElementById("context_moveTabOptions").disabled,
      "Move Tab remains available for the last tab"
    );
    const targetItem = [...popup.querySelectorAll(".tab-move-window")].find(
      item =>
        item.getAttribute("data-window-id") == window.docShell.outerWindowID
    );
    ok(
      targetItem && !targetItem.disabled,
      "An existing destination is available"
    );
    popup.activateItem(targetItem);
    await TestUtils.waitForCondition(
      () =>
        Array.from(gBrowser.tabs).some(
          tab => !originalTabs.has(tab) && tab.label == "Last window tab"
        ),
      "The menu moves the last tab to the selected window"
    );
    await TestUtils.waitForCondition(
      () => source.closed || !source.gBrowser.tabs.includes(sourceTab),
      "The adopted tab leaves its source window"
    );
  } finally {
    if (source && !source.closed) {
      await BrowserTestUtils.closeWindow(source);
    }
    await removeControlsTabs(originalTabs);
  }
});

add_task(async function test_partial_split_move_keeps_transferred_tree() {
  const originalTabs = new Set(gBrowser.tabs);
  let destination;
  let originalAdopt;
  await SpecialPowers.pushPrefEnv({
    set: [
      ["sidebar.revamp", true],
      ["sidebar.verticalTabs", true],
      ["browser.tabs.verticalTabs.tree.enabled", true],
      ["browser.tabs.verticalTabs.tree.autoAttach", 0],
    ],
  });
  try {
    destination = await BrowserTestUtils.openNewBrowserWindow();
    await enableControlsTree(window);
    await enableControlsTree(destination);
    const first = BrowserTestUtils.addTab(gBrowser, "about:blank");
    const second = BrowserTestUtils.addTab(gBrowser, "about:blank");
    const child = BrowserTestUtils.addTab(gBrowser, "about:blank");
    const split = gBrowser.addTabSplitView([first, second], {
      insertBefore: first,
    });
    const tree = gBrowser.TreeTabsService;
    tree.attachTab(child, first);
    await TestUtils.waitForCondition(
      () => tree.getParent(child) == first && first.splitview == split,
      "The split row owns its child before transfer"
    );
    originalAdopt = destination.gBrowser.adoptTab;
    const transferred = new Map();
    destination.gBrowser.adoptTab = function (tab, options) {
      if (tab == second) {
        return null;
      }
      const result = originalAdopt.call(this, tab, options);
      if (result) {
        transferred.set(tab, result);
      }
      return result;
    };
    let moved = new Map();
    let error;
    try {
      moved = Controls.moveTabsToWindow(window, destination, [first]);
    } catch (caught) {
      error = caught;
    }
    ok(
      !error,
      "A rejected pane does not abort finalization of already adopted tabs"
    );
    is(
      moved.get(first),
      transferred.get(first),
      "The result tracks the successfully moved pane"
    );
    is(
      moved.get(child),
      transferred.get(child),
      "The result tracks the successfully moved child"
    );
    is(
      tree.getParent(transferred.get(child)),
      transferred.get(first),
      "The transferred child retains its parent after partial failure"
    );
    ok(
      second.isConnected && second.documentGlobal == window,
      "The rejected pane remains in the source window"
    );
  } finally {
    if (destination && !destination.closed) {
      if (originalAdopt) {
        destination.gBrowser.adoptTab = originalAdopt;
      }
      await BrowserTestUtils.closeWindow(destination);
    }
    await removeControlsTabs(originalTabs);
    await SpecialPowers.popPrefEnv();
  }
});

add_task(
  async function test_move_complete_split_preserves_panes_and_selection() {
    const originalTabs = new Set(gBrowser.tabs);
    let destination;
    await SpecialPowers.pushPrefEnv({
      set: [
        ["sidebar.revamp", true],
        ["sidebar.verticalTabs", true],
        ["browser.tabs.verticalTabs.tree.enabled", true],
        ["browser.tabs.verticalTabs.tree.autoAttach", 0],
      ],
    });
    try {
      destination = await BrowserTestUtils.openNewBrowserWindow();
      await enableControlsTree(window);
      await enableControlsTree(destination);
      const first = BrowserTestUtils.addTab(gBrowser, "about:blank");
      const second = BrowserTestUtils.addTab(gBrowser, "about:blank");
      const child = BrowserTestUtils.addTab(gBrowser, "about:blank");
      const split = gBrowser.addTabSplitView([first, second], {
        insertBefore: first,
      });
      const splitId = split.splitViewId;
      const tree = gBrowser.TreeTabsService;
      tree.attachTab(child, first);
      await BrowserTestUtils.switchTab(gBrowser, second);
      const existing = [...destination.gBrowser.tabs];
      const moved = Controls.moveTabsToWindow(window, destination, [second]);
      is(
        moved.size,
        3,
        "Moving either split pane carries both panes and their child"
      );
      const newSplit = moved.get(first).splitview;
      ok(newSplit, "The destination reconstructs the complete split view");
      is(
        newSplit,
        moved.get(second).splitview,
        "Both panes share the same destination split"
      );
      is(newSplit.splitViewId, splitId, "The split view keeps its identity");
      assertControlsOrder(
        [...newSplit.tabs],
        [moved.get(first), moved.get(second)],
        "Split pane order survives transfer"
      );
      is(
        destination.gBrowser.selectedTab,
        moved.get(second),
        "The selected secondary pane stays selected"
      );
      is(
        tree.getParent(moved.get(child)),
        moved.get(first),
        "The split row retains its tree child"
      );
      assertControlsOrder(
        [...destination.gBrowser.tabs],
        [...existing, moved.get(first), moved.get(second), moved.get(child)],
        "The split row and child follow existing destination tabs"
      );
    } finally {
      if (destination && !destination.closed) {
        await BrowserTestUtils.closeWindow(destination);
      }
      await removeControlsTabs(originalTabs);
      await SpecialPowers.popPrefEnv();
    }
  }
);
