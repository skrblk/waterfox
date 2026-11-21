/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

add_task(
  async function test_closed_tree_capture_and_pruning_avoid_full_state_clones() {
    await enableTreeTabs();
    const { TreeTabsService } = ChromeUtils.importESModule(
      "resource:///modules/TreeTabsService.sys.mjs"
    );
    const { TreeTabsStore } = ChromeUtils.importESModule(
      "resource:///modules/TreeTabsStore.sys.mjs"
    );
    const { TreeTabsUI } = ChromeUtils.importESModule(
      "resource:///modules/TreeTabsUI.sys.mjs"
    );
    const { TabState } = ChromeUtils.importESModule(
      "resource:///modules/sessionstore/TabState.sys.mjs"
    );
    const { SessionStore: RealSessionStore } = ChromeUtils.importESModule(
      "resource:///modules/sessionstore/SessionStore.sys.mjs"
    );
    const controller = TreeTabsUI._controllers.get(window);

    const parent = BrowserTestUtils.addTab(
      gBrowser,
      "https://example.com/#wf0068-parent",
      { createLazyBrowser: true, skipAnimation: true }
    );
    const child = BrowserTestUtils.addTab(
      gBrowser,
      "https://example.com/#wf0068-child",
      { createLazyBrowser: true, skipAnimation: true }
    );
    const single = BrowserTestUtils.addTab(
      gBrowser,
      "https://example.com/#wf0068-single",
      { createLazyBrowser: true, skipAnimation: true }
    );
    const bigIcon = "data:image/png;base64," + "W".repeat(4096);
    for (const [tab, slug] of [
      [parent, "wf0068-parent"],
      [child, "wf0068-child"],
      [single, "wf0068-single"],
    ]) {
      gBrowser.setIcon(tab, bigIcon);
      TabState.update(tab.linkedBrowser.permanentKey, {
        data: {
          history: {
            entries: [{ url: `https://example.com/#${slug}`, title: slug }],
            index: 1,
          },
          formdata: {
            url: `https://example.com/#${slug}`,
            id: { draft: `draft-${slug}` },
          },
          image: bigIcon,
        },
      });
    }

    TreeTabsService.detachTab(parent);
    TreeTabsService.detachTab(single);
    TreeTabsService.attachTab(child, parent);
    TreeTabsService.collapseSubtree(parent);

    const cachedParentEntries = TabState.collect(parent).entries;

    try {
      const setCountBefore = TreeTabsStore._closedTreeSets.size;
      controller._closeTrees([parent]);
      Assert.equal(
        TreeTabsStore._closedTreeSets.size,
        setCountBefore + 1,
        "Closed branch is recorded as an undoable tree set"
      );
      const snapshot = Array.from(TreeTabsStore._closedTreeSets.values()).at(
        -1
      );
      Assert.strictEqual(
        snapshot.entries[0].state.entries,
        cachedParentEntries,
        "Closed-tree snapshot shares cached entries array instead of JSON round-tripping a second full copy"
      );

      // Closing an unrelated single tab while a closed tree set exists
      // schedules _pruneClosedTreeSets().
      gBrowser.removeTab(single, { animate: false });
      await new Promise(resolve => setTimeout(resolve, 30));

      const undoSummary = TreeTabsStore._getClosedTreeSetUndoData();
      Assert.greaterOrEqual(
        undoSummary.closedTabs.length,
        3,
        "Undo summary sees all closed tabs"
      );
      Assert.ok(
        undoSummary.closedTabs.every(
          c => !c.state?.entries && !c.state?.formdata && !c.image
        ),
        "Undo pruning summary carries only closedId and extData without cloning entries, formdata, or icons"
      );
      const byGuid = TreeTabsStore._getClosedTabsByGuid(window);
      Assert.ok(
        Array.from(byGuid.values()).every(
          c => !c.state?.entries && !c.state?.formdata && !c.image
        ),
        "GUID lookup carries only lightweight closed-tab metadata"
      );

      const reopenedSingle = RealSessionStore.undoCloseTab(window, 0);
      // Drop one branch member from SessionStore's closed-tab list to exercise
      // the snapshot's fallback state restoration too.
      RealSessionStore.forgetClosedTab(window, 0);
      const reopenedBranchMember = RealSessionStore.undoCloseTab(window, 0);
      await waitForTreeCondition(
        () =>
          gBrowser.tabs.some(
            t =>
              TreeTabsService.getChildren(t).length === 1 &&
              TreeTabsService.isCollapsed(t)
          ),
        "Undoing the closed branch restores both members and their collapsed parent-child structure"
      );

      const restoredParent = gBrowser.tabs.find(
        t => TreeTabsService.getChildren(t).length === 1
      );
      const restoredChild = TreeTabsService.getChildren(restoredParent)[0];
      for (const t of [
        reopenedSingle,
        reopenedBranchMember,
        restoredChild,
        restoredParent,
      ]) {
        if (t?.isConnected && !t.closing) {
          await BrowserTestUtils.removeTab(t);
        }
      }
    } finally {
      for (const t of [single, child, parent]) {
        if (t?.isConnected && !t.closing) {
          await BrowserTestUtils.removeTab(t);
        }
      }
      await disableTreeTabs({ strict: false });
      clearTreeTestPrefs();
    }
  }
);
