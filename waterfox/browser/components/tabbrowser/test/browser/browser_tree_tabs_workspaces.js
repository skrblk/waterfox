/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

add_task(async function test_workspace_strip_keeps_tab_sets_open() {
  await enableTreeTabs();
  const win = await BrowserTestUtils.openNewBrowserWindow();
  try {
    const { TreeTabsWorkspaces } = ChromeUtils.importESModule(
      "resource:///modules/TreeTabsWorkspaces.sys.mjs"
    );
    TreeTabsWorkspaces.onWindowOpened(win);
    await BrowserTestUtils.waitForCondition(
      () => win.document.querySelector("#waterfox-tree-workspaces:not([hidden])"),
      "Workspace strip is visible"
    );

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

    row.querySelector('.waterfox-tree-workspace[data-workspace-id="default"]')
      .doCommand();
    await BrowserTestUtils.waitForCondition(
      () => win.gBrowser.selectedTab === original && other.hidden,
      "Switching back restores the original tab set"
    );
    ok(!original.hidden, "Original tab is visible again");
    is(win.gBrowser.tabs.length, 2, "Switching does not close either tab");

    const second = row.querySelector(
      '.waterfox-tree-workspace:not([data-workspace-id="default"])'
    );
    const { SessionStore } = ChromeUtils.importESModule(
      "resource:///modules/sessionstore/SessionStore.sys.mjs"
    );
    SessionStore.setCustomTabValue(
      original,
      "waterfox:tree-workspace-id",
      second.dataset.workspaceId
    );
    second.doCommand();
    row.querySelector('.waterfox-tree-workspace[data-workspace-id="default"]')
      .doCommand();
    await BrowserTestUtils.waitForCondition(
      () => win.gBrowser.selectedTab !== original && original.hidden,
      "A moved tab is not restored from the old workspace's selection memory"
    );
  } finally {
    await BrowserTestUtils.closeWindow(win);
    await disableTreeTabs();
  }
});
