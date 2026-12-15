/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

async function withWorkspaceMoveCostWindow(callback) {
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

add_task(async function test_workspace_move_visits_tree_edges_once() {
  await withWorkspaceMoveCostWindow(async (browser, controller) => {
    const { TreeTabsUI } = ChromeUtils.importESModule(
      "resource:///modules/TreeTabsUI.sys.mjs"
    );
    const service = browser.TreeTabsService;
    const tabs = Array.from({ length: 40 }, () =>
      BrowserTestUtils.addTab(browser, "about:blank")
    );
    TreeTabsUI.withFinalTreeRender(controller.window, () => {
      for (let index = 1; index < tabs.length; index++) {
        service.attachTab(tabs[index], tabs[index - 1]);
      }
    });
    await BrowserTestUtils.waitForCondition(
      () => !controller.applyTimer,
      "Setup has finished refreshing the workspace"
    );

    const getDescendants = service.getDescendants;
    const getChildren = service.getChildren;
    const apply = controller.apply;
    let visited = 0;
    service.getDescendants = function (...args) {
      const result = getDescendants.apply(this, args);
      visited += result.length;
      return result;
    };
    service.getChildren = function (...args) {
      const result = getChildren.apply(this, args);
      visited += result.length;
      return result;
    };
    controller.apply = () => {};
    try {
      controller.moveTabsToWorkspace([tabs[0]], "target");
    } finally {
      service.getDescendants = getDescendants;
      service.getChildren = getChildren;
      controller.apply = apply;
    }
    is(visited, tabs.length - 1, "Move closure visits each tree edge once");
    for (const tab of tabs) {
      is(controller.membership(tab), "target", "The entire chain moves");
    }
    controller.apply();
  });
});

add_task(async function test_workspace_move_resolves_group_owners_once() {
  await withWorkspaceMoveCostWindow(async (browser, controller) => {
    const tabs = Array.from({ length: 30 }, () =>
      BrowserTestUtils.addTab(browser, "about:blank")
    );
    browser.addTabGroup(tabs);
    browser.addTabGroup([
      BrowserTestUtils.addTab(browser, "about:blank?unrelated"),
    ]);
    await BrowserTestUtils.waitForCondition(
      () => !controller.applyTimer,
      "Setup has finished refreshing the workspace"
    );
    const groups = [...browser.tabGroups];
    let ownerReads = 0;
    for (const group of groups) {
      const descriptor = Object.getOwnPropertyDescriptor(
        Object.getPrototypeOf(group),
        "parentTab"
      );
      Object.defineProperty(group, "parentTab", {
        configurable: true,
        get() {
          ownerReads++;
          return descriptor.get.call(this);
        },
      });
    }
    const apply = controller.apply;
    controller.apply = () => {};
    try {
      controller.moveTabsToWorkspace([tabs[0]], "target");
    } finally {
      controller.apply = apply;
      for (const group of groups) {
        delete group.parentTab;
      }
    }
    is(ownerReads, groups.length, "Each native group owner is resolved once");
    for (const tab of tabs) {
      is(controller.membership(tab), "target", "Every group member moves");
    }
    controller.apply();
  });
});
