/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

add_task(async function test_workspace_close_respects_unload_cancellation() {
  await enableTreeTabs();
  const win = await BrowserTestUtils.openNewBrowserWindow();
  const runBeforeUnload = win.gBrowser.runBeforeUnloadForTabs;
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
    const original = win.gBrowser.selectedTab;
    await controller.create();
    const id = controller.state.active;
    const selected = win.gBrowser.selectedTab;
    const background = BrowserTestUtils.addTab(win.gBrowser, "about:blank");
    await BrowserTestUtils.waitForCondition(
      () => !controller.applyTimer,
      "Both workspace tabs have been registered"
    );

    let preflights = 0;
    win.gBrowser.runBeforeUnloadForTabs = async tabs => {
      preflights++;
      Assert.deepEqual(
        tabs,
        [selected, background],
        "Unload checks include only the closing workspace's tabs"
      );
      return true;
    };
    for (const active of [true, false]) {
      controller.switchTo(active ? id : controller.fallbackWorkspaceId());
      const stateBefore = SessionStore.getCustomWindowValue(
        win,
        "waterfox:tree-workspaces"
      );
      ok(
        !(await controller.closeWorkspace(id, { confirm: false })),
        "A canceled unload does not report a closed workspace"
      );
      is(
        SessionStore.getCustomWindowValue(win, "waterfox:tree-workspaces"),
        stateBefore,
        "Canceling preserves the saved workspace state"
      );
      for (const tab of [original, selected, background]) {
        ok(win.gBrowser.tabs.includes(tab), "Canceling keeps every tab open");
      }
      is(controller.membership(selected), id, "The selected tab keeps its workspace");
      is(controller.membership(background), id, "The background tab keeps its workspace");
    }
    is(preflights, 2, "Both active and inactive closes check unload permission");

    win.gBrowser.runBeforeUnloadForTabs = runBeforeUnload;
    ok(
      await controller.closeWorkspace(id, { confirm: false }),
      "An unblocked workspace still closes"
    );
    await BrowserTestUtils.waitForCondition(
      () => !win.gBrowser.tabs.includes(selected) && !win.gBrowser.tabs.includes(background),
      "The closing workspace's tabs were removed"
    );
    ok(win.gBrowser.tabs.includes(original), "The other workspace remains open");
    is(controller.state.workspaces.length, 1, "Only the closed workspace was removed");
  } finally {
    win.gBrowser.runBeforeUnloadForTabs = runBeforeUnload;
    await BrowserTestUtils.closeWindow(win);
    await disableTreeTabs();
  }
});

add_task(async function test_workspace_native_close_veto_keeps_survivors() {
  await enableTreeTabs();
  const { TreeTabsWorkspaces } = ChromeUtils.importESModule(
    "resource:///modules/TreeTabsWorkspaces.sys.mjs"
  );
  const { LinkedTabs } = ChromeUtils.importESModule(
    "resource:///modules/LinkedTabs.sys.mjs"
  );
  const { SessionStore } = ChromeUtils.importESModule(
    "resource:///modules/sessionstore/SessionStore.sys.mjs"
  );
  const originalRemoving = LinkedTabs.onTabRemoving;
  const protectedTabs = new Set();
  LinkedTabs.onTabRemoving = function (tab, options) {
    return protectedTabs.has(tab)
      ? false
      : originalRemoving.call(this, tab, options);
  };
  try {
    for (const active of [false, true]) {
      const win = await BrowserTestUtils.openNewBrowserWindow();
      try {
        TreeTabsWorkspaces.onWindowOpened(win);
        const controller = TreeTabsWorkspaces.getController(win);
        await BrowserTestUtils.waitForCondition(
          () => controller.enabled && !controller.applyTimer,
          "Workspace controller is ready"
        );
        const original = win.gBrowser.selectedTab;
        await controller.create();
        const id = controller.state.active;
        const survivor = win.gBrowser.selectedTab;
        const background = BrowserTestUtils.addTab(win.gBrowser, "about:blank");
        await BrowserTestUtils.waitForCondition(
          () => !controller.applyTimer,
          "Workspace tabs are registered"
        );
        if (!active) {
          controller.switchTo(controller.fallbackWorkspaceId());
        }
        protectedTabs.add(survivor);
        ok(
          !(await controller.closeWorkspace(id, { confirm: false })),
          "A native refusal after preflight does not report a closed workspace"
        );
        ok(win.gBrowser.tabs.includes(survivor), "The refused tab remains open");
        is(controller.membership(survivor), id, "The survivor keeps its workspace");
        is(controller.state.active, active ? id : controller.fallbackWorkspaceId());
        ok(
          JSON.parse(SessionStore.getCustomWindowValue(
            win,
            "waterfox:tree-workspaces"
          )).workspaces.some(item => item.id == id),
          "Persisted workspace metadata is retained"
        );
        await BrowserTestUtils.waitForCondition(
          () => !win.gBrowser.tabs.includes(background),
          "An accepted tab closure is not rolled back"
        );
        protectedTabs.delete(survivor);
        ok(
          await controller.closeWorkspace(id, { confirm: false }),
          "Retrying after the native refusal clears succeeds"
        );
        ok(win.gBrowser.tabs.includes(original), "The other workspace remains open");
      } finally {
        protectedTabs.clear();
        await BrowserTestUtils.closeWindow(win);
      }
    }
  } finally {
    LinkedTabs.onTabRemoving = originalRemoving;
    await disableTreeTabs();
  }
});

add_task(async function test_workspace_close_revalidates_tabs_after_unload() {
  await enableTreeTabs();
  const { TreeTabsWorkspaces } = ChromeUtils.importESModule(
    "resource:///modules/TreeTabsWorkspaces.sys.mjs"
  );
  const { SessionStore } = ChromeUtils.importESModule(
    "resource:///modules/sessionstore/SessionStore.sys.mjs"
  );
  try {
    for (const change of ["move-out", "move-in"]) {
      const win = await BrowserTestUtils.openNewBrowserWindow();
      const runBeforeUnload = win.gBrowser.runBeforeUnloadForTabs;
      try {
        TreeTabsWorkspaces.onWindowOpened(win);
        const controller = TreeTabsWorkspaces.getController(win);
        await BrowserTestUtils.waitForCondition(
          () => controller.enabled && !controller.applyTimer,
          "Workspace controller is ready"
        );
        const original = win.gBrowser.selectedTab;
        await controller.create();
        const id = controller.state.active;
        const other = win.gBrowser.selectedTab;
        let allowClose;
        win.gBrowser.runBeforeUnloadForTabs = () =>
          new Promise(resolve => {
            allowClose = resolve;
          });

        const pending = controller.closeWorkspace(id, { confirm: false });
        is(typeof allowClose, "function", "The unload check is pending");
        SessionStore.setCustomTabValue(
          change == "move-out" ? other : original,
          "waterfox:tree-workspace-id",
          change == "move-out" ? controller.fallbackWorkspaceId() : id
        );
        allowClose(false);
        ok(!(await pending), "A changed tab set cancels the stale close");
        ok(
          controller.state.workspaces.some(item => item.id == id),
          "The workspace survives a tab-set change during the unload check"
        );
        for (const tab of [original, other]) {
          ok(win.gBrowser.tabs.includes(tab), "No current tab was closed");
        }
        is(
          controller.membership(change == "move-out" ? other : original),
          change == "move-out" ? controller.fallbackWorkspaceId() : id,
          "The concurrent workspace move is preserved"
        );
      } finally {
        win.gBrowser.runBeforeUnloadForTabs = runBeforeUnload;
        await BrowserTestUtils.closeWindow(win);
      }
    }
  } finally {
    await disableTreeTabs();
  }
});
