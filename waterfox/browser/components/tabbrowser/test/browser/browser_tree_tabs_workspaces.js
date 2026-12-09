/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

add_task(async function test_workspace_menus_follow_restored_state() {
  await enableTreeTabs();
  const win = await BrowserTestUtils.openNewBrowserWindow();
  try {
    const { TreeTabsWorkspaces } = ChromeUtils.importESModule(
      "resource:///modules/TreeTabsWorkspaces.sys.mjs"
    );
    const { SessionStore } = ChromeUtils.importESModule(
      "resource:///modules/sessionstore/SessionStore.sys.mjs"
    );
    TreeTabsWorkspaces.onWindowOpened(win);
    const controller = TreeTabsWorkspaces.getController(win);
    await BrowserTestUtils.waitForCondition(
      () => controller.enabled && !controller.applyTimer,
      "Workspace controller is ready"
    );
    const list = win.document.querySelector(".waterfox-tree-workspace-list");
    const previousButton = list.firstElementChild;
    const previousItem = controller.state.workspaces[0];
    controller.apply();
    is(
      list.firstElementChild,
      previousButton,
      "An ordinary refresh reuses unchanged workspace buttons"
    );

    controller.save();
    controller.handleEvent({ type: "SSWindowRestoring" });
    controller.handleEvent({ type: "SSWindowRestored" });
    const currentItem = controller.state.workspaces[0];
    isnot(currentItem, previousItem, "Restoration replaced the state objects");

    const openMenu = controller.openMenu;
    let menuItem;
    try {
      controller.openMenu = (_event, item) => {
        menuItem = item;
      };
      list.firstElementChild.dispatchEvent(
        new win.MouseEvent("contextmenu", { bubbles: true, cancelable: true })
      );
    } finally {
      controller.openMenu = openMenu;
    }
    is(menuItem, currentItem, "The workspace menu uses the restored item");
    menuItem.name = "Restored workspace";
    controller.save();
    controller.render();
    is(
      JSON.parse(
        SessionStore.getCustomWindowValue(win, "waterfox:tree-workspaces")
      ).workspaces[0].name,
      "Restored workspace",
      "A name edited through the menu item is saved in the current state"
    );
    is(
      list.firstElementChild.getAttribute("label"),
      "Restored workspace",
      "The workspace button reflects the edited name"
    );
  } finally {
    await BrowserTestUtils.closeWindow(win);
    await disableTreeTabs();
  }
});

add_task(async function test_workspace_strip_lifecycle_and_groups() {
  await enableTreeTabs();
  const win = await BrowserTestUtils.openNewBrowserWindow();
  try {
    const { TreeTabsWorkspaces } = ChromeUtils.importESModule(
      "resource:///modules/TreeTabsWorkspaces.sys.mjs"
    );
    const { SessionStore } = ChromeUtils.importESModule(
      "resource:///modules/sessionstore/SessionStore.sys.mjs"
    );
    TreeTabsWorkspaces.onWindowOpened(win);
    await BrowserTestUtils.waitForCondition(
      () => win.document.querySelector("#waterfox-tree-workspaces:not([hidden])"),
      "Workspace strip is visible"
    );

    const controller = TreeTabsWorkspaces.getController(win);
    ok(controller, "Workspace controller attached to window");

    const original = win.gBrowser.selectedTab;
    const row = win.document.getElementById("waterfox-tree-workspaces");
    row.querySelector(".waterfox-tree-workspace-add").doCommand();
    await BrowserTestUtils.waitForCondition(
      () => win.gBrowser.tabs.length === 2 && original.hidden,
      "New workspace hides the previous tab without closing it"
    );
    const other = win.gBrowser.selectedTab;
    ok(other && other !== original, "New workspace selects its own tab");
    is(win.gBrowser.tabs.length, 2, "Both workspaces retain their tabs");

    row
      .querySelector('.waterfox-tree-workspace[data-workspace-id="default"]')
      .doCommand();
    await BrowserTestUtils.waitForCondition(
      () => win.gBrowser.selectedTab === original && other.hidden,
      "Switching back restores the original tab set"
    );
    ok(!original.hidden, "Original tab is visible again");

    const secondButton = row.querySelector(
      '.waterfox-tree-workspace:not([data-workspace-id="default"])'
    );
    const secondId = secondButton.dataset.workspaceId;
    SessionStore.setCustomTabValue(
      original,
      "waterfox:tree-workspace-id",
      secondId
    );
    secondButton.doCommand();
    row
      .querySelector('.waterfox-tree-workspace[data-workspace-id="default"]')
      .doCommand();
    await BrowserTestUtils.waitForCondition(
      () => win.gBrowser.selectedTab !== original && original.hidden,
      "A moved tab is not restored from the old workspace's selection memory"
    );

    // Merge second workspace back into default without closing tabs.
    const countBeforeMerge = win.gBrowser.tabs.length;
    ok(
      controller.mergeWorkspace(secondId, "default"),
      "Merged second workspace into default"
    );
    is(
      win.gBrowser.tabs.length,
      countBeforeMerge,
      "Merging workspace preserves all open tabs"
    );
    is(
      row.querySelectorAll(".waterfox-tree-workspace").length,
      1,
      "Merged workspace button removed"
    );

    // Create another workspace and close it cleanly.
    await controller.create();
    const thirdButton = row.querySelector(
      '.waterfox-tree-workspace:not([data-workspace-id="default"])'
    );
    ok(thirdButton, "Created third workspace");
    const thirdId = thirdButton.dataset.workspaceId;
    const closed = await controller.closeWorkspace(thirdId, { confirm: false });
    ok(closed, "Closed workspace cleanly");
    is(
      row.querySelectorAll(".waterfox-tree-workspace").length,
      1,
      "Closed workspace button removed"
    );
    is(
      win.gBrowser.tabs.length,
      countBeforeMerge,
      "Closing workspace removed its transient tab while preserving default workspace tabs"
    );
  } finally {
    await BrowserTestUtils.closeWindow(win);
    await disableTreeTabs();
  }
});

add_task(async function test_workspace_refresh_preserves_pinned_selection() {
  await enableTreeTabs();
  const win = await BrowserTestUtils.openNewBrowserWindow();
  try {
    const { TreeTabsWorkspaces } = ChromeUtils.importESModule(
      "resource:///modules/TreeTabsWorkspaces.sys.mjs"
    );
    TreeTabsWorkspaces.onWindowOpened(win);
    const controller = TreeTabsWorkspaces.getController(win);
    await BrowserTestUtils.waitForCondition(
      () => controller.enabled && !controller.applyTimer,
      "Workspace controller is ready"
    );

    const pinned = win.gBrowser.selectedTab;
    const ordinary = BrowserTestUtils.addTab(win.gBrowser, "about:blank");
    win.gBrowser.pinTab(pinned);
    await BrowserTestUtils.waitForCondition(
      () => !controller.applyTimer,
      "Pinning has finished refreshing the workspace"
    );
    is(win.gBrowser.selectedTab, pinned, "Pinning keeps the active tab selected");

    const background = BrowserTestUtils.addTab(win.gBrowser, "about:blank");
    await BrowserTestUtils.waitForCondition(
      () => !controller.applyTimer,
      "Opening a background tab has refreshed the workspace"
    );
    is(
      win.gBrowser.selectedTab,
      pinned,
      "A background open does not replace the selected pinned tab"
    );
    await BrowserTestUtils.removeTab(background);
    await BrowserTestUtils.waitForCondition(
      () => !controller.applyTimer,
      "Closing a background tab has refreshed the workspace"
    );
    is(
      win.gBrowser.selectedTab,
      pinned,
      "A background close does not replace the selected pinned tab"
    );

    await controller.create();
    const secondId = controller.state.active;
    const secondTab = win.gBrowser.selectedTab;
    isnot(secondTab, pinned, "Creating a workspace selects its new tab");
    await BrowserTestUtils.switchTab(win.gBrowser, pinned);
    controller.switchTo("default");
    is(
      win.gBrowser.selectedTab,
      ordinary,
      "An explicit workspace switch still selects the destination tab"
    );
    ok(secondTab.hidden, "The inactive workspace tab is hidden");

    await BrowserTestUtils.switchTab(win.gBrowser, pinned);
    controller.switchTo(secondId);
    is(
      win.gBrowser.selectedTab,
      secondTab,
      "Switching back from a pinned tab restores the workspace selection"
    );
  } finally {
    await BrowserTestUtils.closeWindow(win);
    await disableTreeTabs();
  }
});

add_task(async function test_workspace_add_button_renders_visible_icon() {
  await enableTreeTabs();
  const win = await BrowserTestUtils.openNewBrowserWindow();
  try {
    const row = await TestUtils.waitForCondition(
      () => win.document.querySelector("#waterfox-tree-workspaces:not([hidden])"),
      "Waiting for workspace strip"
    );
    await win.document.l10n.translateFragment(row);
    const add = row.querySelector(".waterfox-tree-workspace-add");
    ok(add, "Workspace add button exists");
    const style = win.getComputedStyle(add);
    ok(
      style.listStyleImage.includes("plus.svg"),
      `Add button uses visible plus.svg icon (got ${style.listStyleImage})`
    );
    const icon = add.querySelector(".toolbarbutton-icon");
    ok(icon, "Add button renders its toolbarbutton icon element");
    const iconRect = icon.getBoundingClientRect();
    ok(
      iconRect.width >= 12 && iconRect.height >= 12,
      `Add button icon has visible dimensions (${iconRect.width}x${iconRect.height})`
    );
    is(
      add.getAttribute("aria-label"),
      "New workspace",
      "Add button exposes localized aria-label"
    );
    is(
      add.getAttribute("tooltiptext"),
      "New workspace",
      "Add button exposes localized tooltiptext"
    );
  } finally {
    await BrowserTestUtils.closeWindow(win);
    await disableTreeTabs();
  }
});
