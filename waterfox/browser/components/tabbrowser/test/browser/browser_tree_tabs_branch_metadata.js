/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

add_task(async function test_incremental_branch_markers_match_full_render() {
  await enableTreeTabs();
  Services.prefs.setIntPref(PREF_TREE_AUTO_ATTACH, 0);
  Services.prefs.setBoolPref(PREF_TREE_AUTO_COLLAPSE_ON_SELECT, false);
  const win = await BrowserTestUtils.openNewBrowserWindow();
  try {
    const { TreeTabsUI } = ChromeUtils.importESModule(
      "resource:///modules/TreeTabsUI.sys.mjs"
    );
    const { TreeTabsStore } = ChromeUtils.importESModule(
      "resource:///modules/TreeTabsStore.sys.mjs"
    );
    TreeTabsUI.onWindowOpened(win);
    TreeTabsStore.clearRestoreGuard(win);
    const controller = TreeTabsUI._controllers.get(win);
    const browser = win.gBrowser;
    const service = browser.TreeTabsService;
    const open = name => BrowserTestUtils.addTab(browser, `about:blank?${name}`);
    const root = open("root");
    const branches = [open("first"), open("second"), open("third")];
    const leaves = [open("first-leaf"), open("second-leaf"), open("third-leaf")];
    const unrelated = open("unrelated");
    const unrelatedLeaf = open("unrelated-leaf");
    TreeTabsUI.withFinalTreeRender(win, () => {
      for (let index = 0; index < branches.length; index++) {
        service.attachTab(branches[index], root);
        service.attachTab(leaves[index], branches[index]);
      }
      service.attachTab(unrelatedLeaf, unrelated);
    });
    controller._updateAllTabs();

    const check = () => {
      const snapshot = controller._buildTreeRenderSnapshot(browser.tabs);
      for (const tab of browser.tabs) {
        const indented = !tab.pinned && snapshot.levelByTab.get(tab) >= 1;
        is(
          tab.getAttribute("data-tree-branch-parity") || "",
          indented ? snapshot.branchParityByTab.get(tab) || "" : "",
          `Incremental branch color agrees for ${tab.linkedPanel}`
        );
        is(
          tab.getAttribute("data-tree-subtree-end") || "",
          indented && snapshot.subtreeEndSet.has(tab) ? "true" : "",
          `Incremental branch ending agrees for ${tab.linkedPanel}`
        );
      }
    };
    is(branches[1].getAttribute("data-tree-branch-parity"), "odd", "Second branch has alternating shading");

    const metadataRefresh = controller._refreshBranchMetadata;
    const reads = new Set();
    controller._refreshBranchMetadata = function (...args) {
      const getChildren = service.getChildren;
      service.getChildren = function (tab) {
        reads.add(tab);
        return getChildren.call(this, tab);
      };
      try {
        return metadataRefresh.apply(this, args);
      } finally {
        service.getChildren = getChildren;
      }
    };
    try {
      service.collapseSubtree(branches[1]);
    } finally {
      controller._refreshBranchMetadata = metadataRefresh;
    }
    ok(
      !reads.has(unrelated),
      "The metadata refresh does not request unrelated child lists"
    );
    is(branches[1].getAttribute("data-tree-branch-parity"), "odd", "Folding retains the branch color");
    check();
    service.expandSubtree(branches[1]);
    check();

    service.detachTab(branches[0]);
    check();
    ok(
      !branches[1].hasAttribute("data-tree-branch-parity"),
      "Following branches change parity after detachment"
    );
    service.moveTabSubtree(branches[2], 0);
    check();
    await BrowserTestUtils.removeTab(leaves[1]);
    check();

    const refresh = controller._refreshBranchMetadata;
    let refreshes = 0;
    controller._refreshBranchMetadata = function (...args) {
      refreshes++;
      return refresh.apply(this, args);
    };
    try {
      TreeTabsUI.withFinalTreeRender(win, () => {
        service.attachTab(branches[0], branches[2]);
        service.attachTab(branches[1], root, { index: 0 });
      });
    } finally {
      controller._refreshBranchMetadata = refresh;
    }
    is(refreshes, 1, "A batch refreshes the affected branch markers once");
    check();
  } finally {
    await BrowserTestUtils.closeWindow(win);
    await disableTreeTabs();
  }
});
