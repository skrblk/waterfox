/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

add_task(async function test_hidden_tab_keeps_tree_links() {
  await enableTreeTabs();

  const parentTab = gBrowser.selectedTab;
  const childTab = await openTabWithTree(parentTab, "about:blank");
  const grandchildTab = await openTabWithTree(childTab, "about:blank");

  is(getTreeParent(childTab), parentTab, "Child is under parent before hide");
  is(
    getTreeParent(grandchildTab),
    childTab,
    "Grandchild is under child before hide"
  );

  // Hidden tabs cannot be selected.
  if (gBrowser.selectedTab != parentTab) {
    await BrowserTestUtils.switchTab(gBrowser, parentTab);
  }
  gBrowser.hideTab(childTab);
  await waitForTreeCondition(
    () => childTab.hidden,
    "Waiting for tab to become hidden"
  );
  await waitForTreeUpdate();

  is(getTreeParent(childTab), parentTab, "Hidden child keeps its tree parent");
  is(
    getTreeParent(grandchildTab),
    childTab,
    "Grandchild stays under hidden child"
  );

  gBrowser.showTab(childTab);
  await waitForTreeCondition(
    () => !childTab.hidden,
    "Waiting for tab to become visible"
  );
  await waitForTreeUpdate();

  is(
    getTreeParent(childTab),
    parentTab,
    "Shown child is still under its parent"
  );
  is(
    getTreeParent(grandchildTab),
    childTab,
    "Grandchild still under child after show"
  );

  BrowserTestUtils.removeTab(grandchildTab);
  BrowserTestUtils.removeTab(childTab);
});

add_task(async function test_new_child_placed_before_trailing_hidden_tab() {
  await enableTreeTabs();

  const parentTab = gBrowser.selectedTab;
  const visibleChild = await openTabWithTree(parentTab, "about:blank");
  const hiddenChild = await openTabWithTree(parentTab, "about:blank");

  if (gBrowser.selectedTab != parentTab) {
    await BrowserTestUtils.switchTab(gBrowser, parentTab);
  }
  gBrowser.hideTab(hiddenChild);
  await waitForTreeCondition(
    () => hiddenChild.hidden,
    "Waiting for tab to become hidden"
  );
  await waitForTreeUpdate();

  const anchor = gBrowser.TreeTabsService.getSubtreeEndAnchor(parentTab);
  is(
    anchor,
    visibleChild,
    "Subtree anchor skips the trailing hidden child, so new tabs land before it"
  );

  gBrowser.showTab(hiddenChild);
  BrowserTestUtils.removeTab(hiddenChild);
  BrowserTestUtils.removeTab(visibleChild);
});

add_task(async function test_hidden_tab_parent_closed_while_hidden() {
  await enableTreeTabs();

  const parentTab = BrowserTestUtils.addTab(
    gBrowser,
    "about:blank?hidden-parent"
  );
  if (gBrowser.selectedTab != parentTab) {
    await BrowserTestUtils.switchTab(gBrowser, parentTab);
  }
  const childTab = await openTabWithTree(parentTab, "about:blank");

  // Hidden tabs cannot be selected.
  if (gBrowser.selectedTab != parentTab) {
    await BrowserTestUtils.switchTab(gBrowser, parentTab);
  }
  gBrowser.hideTab(childTab);
  await waitForTreeCondition(
    () => childTab.hidden,
    "Waiting for tab to become hidden"
  );
  await waitForTreeUpdate();

  BrowserTestUtils.removeTab(parentTab);
  await waitForTreeCondition(
    () => !gBrowser.tabs.includes(parentTab),
    "Waiting for parent to close"
  );
  await waitForTreeUpdate();

  is(
    getTreeParent(childTab),
    null,
    "Only child is promoted to root when its parent closes"
  );

  gBrowser.showTab(childTab);
  await waitForTreeCondition(
    () => !childTab.hidden,
    "Waiting for tab to become visible"
  );
  await waitForTreeUpdate();

  is(getTreeParent(childTab), null, "Shown child stays a root");

  BrowserTestUtils.removeTab(childTab);
});

async function openPlacementLink(source, label) {
  const url = "https://example.org/?tree-placement=" + label;
  await SpecialPowers.spawn(source.linkedBrowser, [url], href => {
    const link = content.document.createElement("a");
    link.id = "tree-placement-link";
    link.textContent = "Open child";
    link.href = href;
    content.document.body.replaceChildren(link);
  });

  let initial;
  const snapshot = event => {
    initial = { tab: event.target, tabs: Array.from(gBrowser.tabs) };
  };
  const container = gBrowser.tabContainer;
  container.addEventListener("TabOpen", snapshot, { capture: true, once: true });
  try {
    const opened = BrowserTestUtils.waitForNewTab(gBrowser, url, true);
    await BrowserTestUtils.synthesizeMouseAtCenter(
      "#tree-placement-link",
      { button: 1 },
      source.linkedBrowser
    );
    const tab = await opened;
    is(initial.tab, tab, "The captured open is the requested destination");
    is(tab.openerTab, source, "The link retained its opener");
    is(getTreeParent(tab), source, "The new tab belongs to the source");
    is(gBrowser.selectedTab, source, "Background open preserved selection");
    return initial;
  } finally {
    container.removeEventListener("TabOpen", snapshot, true);
  }
}

function placementRoot(url = "about:blank") {
  return gBrowser.addTrustedTab(url, {
    tabIndex: gBrowser.tabs.length,
    relatedToCurrent: false,
    fromExternal: true,
    skipAnimation: true,
  });
}

function assertPlacementSequence(actual, expected, message) {
  is(actual.length, expected.length, message + " length");
  for (const [index, tab] of expected.entries()) {
    is(actual[index], tab, message + " at " + index);
  }
}

function openPlacementSource(mode) {
  return BrowserTestUtils.openNewForegroundTab(gBrowser, () => {
    gBrowser.selectedTab = placementRoot(
      "https://example.com/?tree-placement=" + mode
    );
  });
}

add_task(async function test_middle_click_after_folded_tail() {
  for (const mode of ["expanded", "parent", "nested", "stay-folded"]) {
    info("Middle-click fixture " + mode);
    await enableTreeTabs();
    const old = Array.from(gBrowser.tabs);
    const tree = gBrowser.TreeTabsService;
    const autoExpand = mode !== "stay-folded";
    await SpecialPowers.pushPrefEnv({
      set: [
        [PREF_TREE_AUTO_ATTACH, 1],
        [PREF_TREE_AUTO_COLLAPSE_ON_SELECT, false],
        ["browser.tabs.verticalTabs.tree.autoExpand.onAttach", autoExpand],
        ["browser.tabs.loadInBackground", true],
        ["browser.tabs.opentabfor.middleclick", true],
      ],
    });
    try {
      const a = await openPlacementSource(mode);
      const b = placementRoot();
      ok(tree.attachTab(b, a), "B attached to A");
      const branch = [a, b];
      if (mode === "nested") {
        const e = placementRoot();
        ok(tree.attachTab(e, b), "E attached to B");
        branch.push(e);
      }
      const x = placementRoot();
      const y = placementRoot();
      const tail = branch.at(-1);
      const folded = mode === "nested" ? b : a;
      if (mode !== "expanded") {
        tree.collapseSubtree(folded);
        await waitForTreeCondition(
          () => isTreeHidden(tail) && !tail.visible,
          "The last descendant has no row"
        );
      }
      ok(!tail.hidden, "Folding does not natively hide a tab");
      assertPlacementSequence(
        Array.from(gBrowser.tabs),
        [...old, ...branch, x, y],
        "Fixture before opening"
      );

      const added = [];
      for (const label of ["C", "D"]) {
        const { tab, tabs } = await openPlacementLink(a, mode + label);
        added.push(tab);
        const expected = [...old, ...branch, ...added, x, y];
        assertPlacementSequence(tabs, expected, "Order at TabOpen");
        assertPlacementSequence(
          Array.from(gBrowser.tabs),
          expected,
          "Order after attachment"
        );
        assertPlacementSequence(
          tree.getChildren(a),
          [b, ...added],
          "Sibling order"
        );
        is(tree.isCollapsed(a), !autoExpand, "Parent expansion policy");
        is(tree.isCollapsed(b), mode === "nested", "Nested fold preserved");
        is(tab.visible, autoExpand, "New child's visibility");
        const rows = gBrowser.visibleTabs.filter(t => !old.includes(t));
        const visible = autoExpand ? [a, b, ...added, x, y] : [a, x, y];
        assertPlacementSequence(rows, visible, "Visible strip");
      }
      if (mode !== "expanded") {
        tree.expandSubtree(folded);
        await waitForTreeCondition(
          () => tail.visible && added.every(t => t.visible),
          "Manual expansion revealed the entire branch"
        );
        assertPlacementSequence(
          Array.from(gBrowser.tabs),
          [...old, ...branch, ...added, x, y],
          "Order after expansion"
        );
      }
    } finally {
      await SpecialPowers.popPrefEnv();
      await disableTreeTabs({ strict: false });
      for (const tab of Array.from(gBrowser.tabs).reverse()) {
        if (!old.includes(tab)) {
          await BrowserTestUtils.removeTab(tab);
        }
      }
      clearTreeTestPrefs();
    }
  }
});
