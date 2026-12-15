/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

add_task(async function test_tree_tabs_context_menu_commands() {
  await enableTreeTabs();

  const parentTab = gBrowser.selectedTab;
  const childOne = await openTabWithTree(
    parentTab,
    "https://example.com/?waterfox-tree-context-child-1"
  );
  const childTwo = await openTabWithTree(
    parentTab,
    "https://example.com/?waterfox-tree-context-child-2"
  );

  let menu = await openTabContextMenu(parentTab);
  const separator = document.getElementById("context_treeTabCommandsSeparator");
  const collapseItem = document.getElementById("context_collapseTree");
  const expandItem = document.getElementById("context_expandTree");
  const closeTreeItem = document.getElementById("context_closeTree");
  const closeDescendantsItem = document.getElementById(
    "context_closeDescendants"
  );

  ok(separator, "Tree context separator exists");
  ok(collapseItem, "Collapse tree menu item exists");
  ok(expandItem, "Expand tree menu item exists");
  ok(closeTreeItem, "Close tree menu item exists");
  ok(closeDescendantsItem, "Close descendants menu item exists");

  ok(!collapseItem.hidden, "Collapse This Tree is visible when expanded");
  ok(expandItem.hidden, "Expand This Tree is hidden while expanded");

  await activateTabContextItem(menu, collapseItem);

  await waitForTreeCondition(
    () => gBrowser.TreeTabsService.isCollapsed(parentTab),
    "Waiting for collapse command to apply"
  );
  ok(
    gBrowser.TreeTabsService.isCollapsed(parentTab),
    "Collapse command collapses tree"
  );

  menu = await openTabContextMenu(parentTab);
  ok(
    collapseItem.hidden,
    "Collapse This Tree is hidden when already collapsed"
  );
  ok(!expandItem.hidden, "Expand This Tree is visible when collapsed");

  await activateTabContextItem(menu, closeDescendantsItem);

  await waitForTreeCondition(
    () =>
      !gBrowser.tabs.includes(childOne) && !gBrowser.tabs.includes(childTwo),
    "Waiting for descendants to close"
  );

  ok(
    gBrowser.tabs.includes(parentTab),
    "Parent tab remains after Close Descendants"
  );
  is(
    gBrowser.TreeTabsService.getChildren(parentTab).length,
    0,
    "Parent no longer has descendants"
  );

  await disableTreeTabs();
  menu = await openTabContextMenu(parentTab);

  ok(separator.hidden, "Tree menu separator hidden when feature is disabled");
  ok(collapseItem.hidden, "Collapse menu item hidden when feature is disabled");
  ok(expandItem.hidden, "Expand menu item hidden when feature is disabled");
  ok(
    closeTreeItem.hidden,
    "Close tree menu item hidden when feature is disabled"
  );
  ok(
    closeDescendantsItem.hidden,
    "Close descendants menu item hidden when feature is disabled"
  );

  await closeTabContextMenu();
});

add_task(async function test_tree_tabs_context_menu_copy_links() {
  await enableTreeTabs();

  const parentURL = "https://example.com/?waterfox-tree-context-copy-parent";
  const childOneURL = "https://example.com/?waterfox-tree-context-copy-child-1";
  const grandchildURL =
    "https://example.com/?waterfox-tree-context-copy-grandchild";
  const childTwoURL = "https://example.com/?waterfox-tree-context-copy-child-2";
  const parentTab = BrowserTestUtils.addTab(gBrowser, parentURL);
  await BrowserTestUtils.browserLoaded(
    parentTab.linkedBrowser,
    false,
    parentURL
  );
  const childOne = await openTabWithTree(parentTab, childOneURL);
  const grandchild = await openTabWithTree(childOne, grandchildURL);
  const childTwo = await openTabWithTree(parentTab, childTwoURL);

  let menu = await openTabContextMenu(parentTab);
  const bookmarkTreeItem = document.getElementById("context_bookmarkTree");
  const copyTreeItem = document.getElementById("context_copyTreeLinks");
  const copyDescendantsItem = document.getElementById(
    "context_copyDescendantsLinks"
  );

  ok(bookmarkTreeItem, "Bookmark Tree menu item exists");
  ok(copyTreeItem, "Copy Tree menu item exists");
  ok(copyDescendantsItem, "Copy Descendants menu item exists");
  ok(!bookmarkTreeItem.hidden, "Bookmark Tree is visible for a tree");
  ok(!copyTreeItem.hidden, "Copy Tree is visible for a tree");
  ok(!copyDescendantsItem.hidden, "Copy Descendants is visible for a tree");

  await activateTabContextItem(menu, copyTreeItem);

  is(
    SpecialPowers.getClipboardData("text/plain"),
    [
      `* ${parentURL}`,
      `  * ${childOneURL}`,
      `    * ${grandchildURL}`,
      `  * ${childTwoURL}`,
    ].join("\n"),
    "Copy Tree writes the exact recursive plain-text tree"
  );

  menu = await openTabContextMenu(parentTab);
  await activateTabContextItem(menu, copyDescendantsItem);

  const copiedDescendants = SpecialPowers.getClipboardData("text/plain");
  is(
    copiedDescendants,
    [`* ${childOneURL}`, `  * ${grandchildURL}`, `* ${childTwoURL}`].join("\n"),
    "Copy Descendants writes the exact recursive descendants"
  );
  ok(
    !copiedDescendants.includes(parentURL),
    "Copy Descendants omits the parent"
  );

  await closeTabContextMenu();
  BrowserTestUtils.removeTab(childTwo);
  BrowserTestUtils.removeTab(grandchild);
  BrowserTestUtils.removeTab(childOne);
  BrowserTestUtils.removeTab(parentTab);
});

add_task(async function test_recursive_and_native_tree_context_actions() {
  await enableTreeTabs();

  const rootTab = BrowserTestUtils.addTab(
    gBrowser,
    "about:blank?waterfox-tree-context-actions-root"
  );
  const childTab = await openTabWithTree(
    rootTab,
    "about:blank?waterfox-tree-context-actions-child"
  );
  const grandchildTab = await openTabWithTree(
    childTab,
    "about:blank?waterfox-tree-context-actions-grandchild"
  );
  const collapseRecursive = document.getElementById(
    "context_collapseTreeRecursively"
  );
  const expandRecursive = document.getElementById(
    "context_expandTreeRecursively"
  );
  const unloadTree = document.getElementById("context_unloadTree");

  let menu = await openTabContextMenu(rootTab);
  await activateTabContextItem(menu, collapseRecursive);
  await waitForTreeCondition(
    () =>
      gBrowser.TreeTabsService.isCollapsed(rootTab) &&
      gBrowser.TreeTabsService.isCollapsed(childTab),
    "Waiting for recursive collapse"
  );
  ok(
    gBrowser.TreeTabsService.isCollapsed(childTab),
    "Recursive collapse folds nested branches"
  );

  menu = await openTabContextMenu(rootTab);
  await activateTabContextItem(menu, expandRecursive);
  await waitForTreeCondition(
    () =>
      !gBrowser.TreeTabsService.isCollapsed(rootTab) &&
      !gBrowser.TreeTabsService.isCollapsed(childTab),
    "Waiting for recursive expansion"
  );

  const originalExplicitUnloadTabs = gBrowser.explicitUnloadTabs;
  let unloadedTabs = null;
  gBrowser.explicitUnloadTabs = tabs => {
    unloadedTabs = tabs;
    return Promise.resolve();
  };
  try {
    menu = await openTabContextMenu(rootTab);
    await activateTabContextItem(menu, unloadTree);
    Assert.deepEqual(
      unloadedTabs,
      [rootTab, childTab, grandchildTab],
      "Unload Tree delegates the complete tree to Firefox's explicit unload path"
    );
  } finally {
    gBrowser.explicitUnloadTabs = originalExplicitUnloadTabs;
  }

  BrowserTestUtils.removeTab(grandchildTab);
  BrowserTestUtils.removeTab(childTab);
  BrowserTestUtils.removeTab(rootTab);
});

add_task(async function test_structural_tree_context_menu_actions() {
  await enableTreeTabs();
  Services.prefs.setIntPref(PREF_TREE_AUTO_ATTACH, 0);
  const service = gBrowser.TreeTabsService;
  const { TreeTabsGroups } = ChromeUtils.importESModule(
    "resource:///modules/TreeTabsGroups.sys.mjs"
  );

  const root = BrowserTestUtils.addTab(gBrowser, "about:blank?struct-root");
  const childA = BrowserTestUtils.addTab(gBrowser, "about:blank?struct-a");
  const childB = BrowserTestUtils.addTab(gBrowser, "about:blank?struct-b");
  const grandB = BrowserTestUtils.addTab(gBrowser, "about:blank?struct-gb");
  let createdGroupTab = null;

  try {
    service.detachTab(root);
    service.attachTab(childA, root);
    service.attachTab(childB, root);
    service.attachTab(grandB, childB);
    await waitForTreeUpdate();

    // 1. Indent childB under its preceding sibling childA.
    let menu = await openTabContextMenu(childB);
    const indentItem = document.getElementById("context_indentTree");
    ok(indentItem && !indentItem.hidden, "Indent Under Previous Tab is visible");
    await activateTabContextItem(menu, indentItem);
    is(getTreeParent(childB), childA, "childB indented under childA");
    is(getTreeParent(grandB), childB, "childB kept its own child");

    // 2. Partial flatten on non-root childA (flattens childB & grandB to childA's level under root).
    menu = await openTabContextMenu(childA);
    const flattenItem = document.getElementById("context_flattenTree");
    ok(flattenItem && !flattenItem.hidden, "Flatten Tree is visible on non-root parent");
    await activateTabContextItem(menu, flattenItem);
    is(getTreeParent(childA), root, "childA remains under root");
    is(getTreeParent(childB), root, "childB flattened to root's level");
    is(getTreeParent(grandB), root, "grandB flattened to root's level");

    // 3. Outdent / Promote childB up one level (to root).
    menu = await openTabContextMenu(childB);
    const outdentItem = document.getElementById("context_outdentTree");
    ok(outdentItem && !outdentItem.hidden, "Promote Tab Up One Level is visible");
    await activateTabContextItem(menu, outdentItem);
    is(getTreeParent(childB), null, "childB promoted to root");

    // 4. Attach Under New Group Tab on childB.
    menu = await openTabContextMenu(childB);
    const groupItem = document.getElementById("context_groupTabsUnderNewGroupTab");
    ok(groupItem && !groupItem.hidden, "Attach Under New Group Tab is visible");
    await activateTabContextItem(menu, groupItem);
    createdGroupTab = getTreeParent(childB);
    ok(
      createdGroupTab && TreeTabsGroups.isGroupTab(createdGroupTab),
      "Attach Under New Group Tab wraps the tab under a new internal group tab"
    );
    is(
      TreeTabsGroups.getTemporaryState(createdGroupTab),
      0,
      "User-created group tab is permanent by default"
    );
  } finally {
    await closeTabContextMenu();
    for (const tab of [grandB, childB, childA, createdGroupTab, root]) {
      if (tab?.isConnected) {
        BrowserTestUtils.removeTab(tab);
      }
    }
  }
});

async function withTreeClosePermissionFixture(callback) {
  const win = await BrowserTestUtils.openNewBrowserWindow();
  const browser = win.gBrowser;
  const originalHasBeforeUnload = browser._hasBeforeUnload;
  const originalRunBeforeUnload = browser.runBeforeUnloadForTabs;
  const originalRemoveTabs = browser.removeTabs;
  try {
    const { TreeTabsUI } = ChromeUtils.importESModule(
      "resource:///modules/TreeTabsUI.sys.mjs"
    );
    await BrowserTestUtils.waitForCondition(
      () => TreeTabsUI._controllers.get(win)?._initialized,
      "The tree controller is initialized"
    );
    const controller = TreeTabsUI._controllers.get(win);
    const service = browser.TreeTabsService;
    const parent = browser.selectedTab;
    const child = BrowserTestUtils.addTab(browser, "about:blank?close-child");
    const grandchild = BrowserTestUtils.addTab(
      browser,
      "about:blank?close-grandchild"
    );
    service.attachTab(child, parent);
    service.attachTab(grandchild, child);
    const removals = [];
    browser._hasBeforeUnload = tab => [parent, child, grandchild].includes(tab);
    browser.removeTabs = (tabs, options) => {
      removals.push({ tabs: [...tabs], options });
    };
    await callback({
      win,
      browser,
      controller,
      service,
      parent,
      child,
      grandchild,
      removals,
      nativeRemoveTabs: originalRemoveTabs,
    });
  } finally {
    browser._hasBeforeUnload = originalHasBeforeUnload;
    browser.runBeforeUnloadForTabs = originalRunBeforeUnload;
    browser.removeTabs = originalRemoveTabs;
    await BrowserTestUtils.closeWindow(win);
  }
}

add_task(async function test_tree_close_unload_veto_preserves_relationships() {
  await enableTreeTabs();
  try {
    for (const descendantsOnly of [false, true]) {
      await withTreeClosePermissionFixture(async fixture => {
        const {
          browser,
          controller,
          service,
          parent,
          child,
          grandchild,
          removals,
        } = fixture;
        let preflights = 0;
        browser.runBeforeUnloadForTabs = async tabs => {
          preflights++;
          is(
            tabs.length,
            descendantsOnly ? 2 : 3,
            "Checks the intended tree tabs"
          );
          is(
            service.getParent(child),
            parent,
            "Preflight precedes model mutation"
          );
          return true;
        };
        await controller._closeTrees([parent], { descendantsOnly });
        is(preflights, 1, "The command checks unload permission once");
        is(removals.length, 0, "A veto prevents removal");
        is(service.getParent(child), parent, "The live child keeps its parent");
        is(
          service.getParent(grandchild),
          child,
          "The live grandchild keeps its parent"
        );
        ok(
          !browser.TreeTabsStore.hasActiveClosedTreeSet(fixture.win),
          "A canceled close leaves no closed-tree transaction"
        );
      });
    }
  } finally {
    await disableTreeTabs();
  }
});

add_task(async function test_tree_close_revalidates_approved_targets() {
  await enableTreeTabs();
  try {
    for (const changed of [false, true]) {
      await withTreeClosePermissionFixture(async fixture => {
        const {
          browser,
          controller,
          service,
          parent,
          child,
          grandchild,
          removals,
        } = fixture;
        browser.runBeforeUnloadForTabs = async () => {
          if (changed) {
            service.detachTab(child);
          }
          return false;
        };
        await controller._closeTrees([parent]);
        if (changed) {
          is(
            removals.length,
            0,
            "A changed tree invalidates the checked close set"
          );
          is(
            service.getParent(grandchild),
            child,
            "The detached branch keeps its internal links"
          );
        } else {
          is(removals.length, 1, "The approved tree is removed in one batch");
          is(
            removals[0].tabs.length,
            3,
            "The approved batch contains all tree tabs"
          );
          ok(
            removals[0].options.skipPermitUnload,
            "The tab-close branch receives the existing permission result"
          );
        }
      });
    }
  } finally {
    await disableTreeTabs();
  }
});

add_task(async function test_tree_close_native_window_veto_preserves_tree() {
  await enableTreeTabs();
  await SpecialPowers.pushPrefEnv({
    set: [["browser.tabs.closeWindowWithLastTab", true]],
  });
  try {
    await withTreeClosePermissionFixture(async fixture => {
      const { win, browser, controller, service, parent, child, grandchild } =
        fixture;
      const originalCloseWindow = win.closeWindow;
      let windowCloseRequests = 0;
      try {
        browser.removeTabs = fixture.nativeRemoveTabs;
        browser.runBeforeUnloadForTabs = async () => false;
        service.setSticky(parent, true);
        win.closeWindow = () => {
          windowCloseRequests++;
          is(service.getParent(child), parent, "Window prompts see the live tree");
          return false;
        };
        await controller._closeTrees([parent]);
        is(windowCloseRequests, 1, "Native removal reaches its window-close path");
        ok(!win.closed, "The window veto leaves the window open");
        is(service.getParent(child), parent, "The live child keeps its parent");
        is(service.getParent(grandchild), child, "The grandchild keeps its parent");
        ok(service.isSticky(parent), "The surviving root keeps its sticky state");
        ok(!browser.TreeTabsStore.hasActiveClosedTreeSet(win));
      } finally {
        win.closeWindow = originalCloseWindow;
      }
    });
  } finally {
    await SpecialPowers.popPrefEnv();
    await disableTreeTabs();
  }
});

add_task(async function test_tree_close_native_group_keeps_undo_scope() {
  await enableTreeTabs();
  try {
    await withTreeClosePermissionFixture(async fixture => {
      const { win, browser, controller, parent, child, grandchild } = fixture;
      const survivor = BrowserTestUtils.addTab(browser, "about:blank?survivor");
      browser.selectedTab = survivor;
      browser.addTabGroup([parent, child, grandchild]);
      browser.removeTabs = fixture.nativeRemoveTabs;
      browser._hasBeforeUnload = () => false;
      let preflights = 0;
      browser.runBeforeUnloadForTabs = async () => {
        preflights++;
        return false;
      };
      let closed = 0;
      const onClose = event => {
        if ([parent, child, grandchild].includes(event.target)) {
          closed++;
          ok(
            browser.TreeTabsStore.hasActiveClosedTreeSet(win),
            "Native group removals stay inside the captured undo set"
          );
        }
      };
      browser.tabContainer.addEventListener("TabClose", onClose);
      try {
        await controller._closeTrees([parent]);
        is(preflights, 1, "Grouped tabs preflight even without unload flags");
        is(closed, 3, "The explicit tree close finishes its native group batch");
        ok(browser.tabs.includes(survivor), "The unrelated tab remains");
        ok(!browser.TreeTabsStore.hasActiveClosedTreeSet(win));
      } finally {
        browser.tabContainer.removeEventListener("TabClose", onClose);
      }
    });
  } finally {
    await disableTreeTabs();
  }
});
