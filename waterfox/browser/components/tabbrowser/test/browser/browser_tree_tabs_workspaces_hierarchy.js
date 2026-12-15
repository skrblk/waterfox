/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

async function withWorkspaceHierarchyWindow(callback) {
  await enableTreeTabs();
  Services.prefs.setIntPref(PREF_TREE_AUTO_ATTACH, 0);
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
    controller.state.workspaces.push({ id: "target", name: "Target" });
    controller.save();
    await callback(win.gBrowser, controller);
  } finally {
    await BrowserTestUtils.closeWindow(win);
    await disableTreeTabs();
  }
}

add_task(async function test_moving_a_nested_group_member_keeps_its_workspace() {
  await withWorkspaceHierarchyWindow(async (browser, controller) => {
    const original = browser.selectedTab;
    const member = BrowserTestUtils.addTab(browser, "about:blank?member");
    const descendant = BrowserTestUtils.addTab(browser, "about:blank?descendant");
    const outer = browser.addTabGroup([original]);
    const inner = browser.addTabGroup([member]);
    const nested = browser.addTabGroup([descendant]);
    inner.parentGroupId = outer.id;
    nested.parentGroupId = inner.id;
    controller.apply();

    ok(controller.moveTabsToWorkspace([member], "target"), "Moved group member");
    is(controller.membership(member), "target", "The member stays moved");
    is(controller.membership(descendant), "target", "Nested members move too");
    is(controller.membership(original), controller.fallbackWorkspaceId(), "The old ancestor stays put");
    is(inner.parentGroup, null, "The old workspace cannot reclaim the child group");
    is(nested.parentGroup, inner, "Nesting within the moved group is preserved");
    ok(member.hidden && descendant.hidden, "Moved groups leave the source view");

    controller.switchTo("target", member);
    controller.apply();
    ok(!member.hidden && !descendant.hidden, "Moved groups appear in the target");
    ok(original.hidden, "The source group remains in its original workspace");
    await BrowserTestUtils.waitForCondition(
      () => !controller.applyTimer,
      "Queued workspace events have settled"
    );
    is(controller.membership(member), "target", "Later refreshes retain the move");
  });
});

add_task(async function test_moving_a_tab_owned_group_clears_only_the_old_owner() {
  await withWorkspaceHierarchyWindow((browser, controller) => {
    const owner = browser.selectedTab;
    const member = BrowserTestUtils.addTab(browser, "about:blank?owned");
    const group = browser.addTabGroup([member]);
    ok(group.attachUnderTab(owner), "The group is attached under its owner");
    controller.apply();

    controller.moveTabsToWorkspace([member], "target");
    is(group.parentTabId, null, "Moving a member clears the unmoved group owner");
    is(browser.TreeTabsService.getParent(member), null, "The tree owner is cleared");
    is(controller.membership(owner), controller.fallbackWorkspaceId(), "The former owner stays put");
    is(controller.membership(member), "target", "The member stays moved");

    controller.moveTabsToWorkspace([member], controller.fallbackWorkspaceId());
    ok(group.attachUnderTab(owner), "The group can be attached again");
    controller.moveTabsToWorkspace([owner], "target");
    is(group.parentTab, owner, "Moving the owner and group preserves ownership");
    is(browser.TreeTabsService.getParent(member), owner, "The tree link is retained");
    is(controller.membership(member), "target", "The group follows its owner");
  });
});

add_task(async function test_workspace_moves_keep_links_inside_the_destination() {
  await withWorkspaceHierarchyWindow((browser, controller) => {
    const parent = browser.selectedTab;
    const child = BrowserTestUtils.addTab(browser, "about:blank?child");
    browser.TreeTabsService.attachTab(child, parent);
    controller.moveTabsToWorkspace([child], controller.fallbackWorkspaceId());
    is(browser.TreeTabsService.getParent(child), parent, "Same-workspace moves keep parents");

    const outer = browser.addTabGroup([parent]);
    const inner = browser.addTabGroup([child]);
    inner.parentGroupId = outer.id;
    controller.apply();
    controller.moveTabsToWorkspace([parent], "target");
    is(inner.parentGroup, outer, "Moving an entire group keeps nested groups");
    is(controller.membership(parent), "target", "The outer member moves");
    is(controller.membership(child), "target", "The nested member moves");

    const newcomer = BrowserTestUtils.addTab(browser, "about:blank?newcomer");
    const group = browser.addTabGroup([newcomer]);
    controller.moveTabsToWorkspace([newcomer], controller.fallbackWorkspaceId());
    group.parentGroupId = outer.id;
    controller.moveTabsToWorkspace([newcomer], "target");
    is(group.parentGroup, outer, "An existing destination parent is retained");
    is(controller.membership(newcomer), "target", "The new member joins the target");
  });
});
