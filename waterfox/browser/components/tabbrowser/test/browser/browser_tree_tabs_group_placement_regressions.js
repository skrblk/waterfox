/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { TreeTabsGroups: PlacementGroups } = ChromeUtils.importESModule(
  "resource:///modules/TreeTabsGroups.sys.mjs"
);

function assertPlacementOrder(actual, expected, message) {
  is(actual.length, expected.length, `${message}: same number of tabs`);
  for (let i = 0; i < expected.length; i++) {
    is(actual[i], expected[i], `${message}: tab ${i}`);
  }
}

async function cleanupPlacementTabs(originalTabs) {
  await disableTreeTabs({ strict: false });
  for (const tab of Array.from(gBrowser.tabs).reverse()) {
    if (!originalTabs.has(tab)) {
      if (tab.pinned) {
        gBrowser.unpinTab(tab);
      }
      await BrowserTestUtils.removeTab(tab);
    }
  }
  clearTreeTestPrefs();
}

add_task(async function test_pinned_opener_placement_survives_tab_switches() {
  await enableTreeTabs();
  const originalTabs = new Set(gBrowser.tabs);
  Services.prefs.setIntPref(PREF_TREE_AUTO_ATTACH, 1);
  Services.prefs.setBoolPref(
    "browser.tabs.verticalTabs.tree.autoGroup.pinnedOpener",
    true
  );
  try {
    const opener = BrowserTestUtils.addTab(gBrowser, "about:blank");
    gBrowser.pinTab(opener);
    await BrowserTestUtils.switchTab(gBrowser, opener);
    const first = gBrowser.addTrustedTab("about:blank?placement-first", {
      relatedToCurrent: true,
      skipAnimation: true,
    });

    await BrowserTestUtils.switchTab(gBrowser, first);
    await BrowserTestUtils.switchTab(gBrowser, opener);
    const second = gBrowser.addTrustedTab("about:blank?placement-second", {
      relatedToCurrent: true,
      skipAnimation: true,
    });
    const group = getTreeParent(second);
    await waitForTreeCondition(
      () => group && PlacementGroups.isGroupTab(group),
      "Waiting for the pinned opener's group page"
    );
    is(getTreeParent(first), group, "The first tab belongs to the same group");
    ok(group._tPos < first._tPos, "The group precedes its first child");
    ok(first._tPos < second._tPos, "The second related tab follows the first");

    const descendant = gBrowser.addTrustedTab(
      "about:blank?placement-descendant",
      { openerBrowser: second.linkedBrowser, skipAnimation: true }
    );
    is(getTreeParent(descendant), second, "The second tab has a descendant");
    await BrowserTestUtils.switchTab(gBrowser, second);
    await BrowserTestUtils.switchTab(gBrowser, opener);
    const third = gBrowser.addTrustedTab("about:blank?placement-third", {
      relatedToCurrent: true,
      skipAnimation: true,
    });

    is(getTreeParent(third), group, "A later tab reuses the existing group");
    ok(
      descendant._tPos < third._tPos,
      "A later related tab follows the group's complete existing subtree"
    );
    assertPlacementOrder(
      gBrowser.TreeTabsService.getChildren(group),
      [first, second, third],
      "Tree sibling order follows the order the tabs opened"
    );
    assertPlacementOrder(
      Array.from(gBrowser.tabs).filter(tab =>
        [group, first, second, descendant, third].includes(tab)
      ),
      [group, first, second, descendant, third],
      "Strip order follows the grouped tree"
    );
    is(gBrowser.selectedTab, opener, "Background openings preserve selection");
  } finally {
    await cleanupPlacementTabs(originalTabs);
  }
});

add_task(async function test_pinning_root_parent_preserves_group_root_slot() {
  await enableTreeTabs();
  const originalTabs = new Set(gBrowser.tabs);
  Services.prefs.setBoolPref(
    "browser.tabs.verticalTabs.tree.autoGroup.pinnedOpener",
    true
  );
  try {
    const parent = BrowserTestUtils.addTab(gBrowser, "about:blank");
    gBrowser.moveTabTo(parent, { tabIndex: gBrowser.pinnedTabCount });
    const first = gBrowser.addTrustedTab("about:blank?pin-placement-first", {
      openerBrowser: parent.linkedBrowser,
      skipAnimation: true,
    });
    const second = gBrowser.addTrustedTab("about:blank?pin-placement-second", {
      openerBrowser: parent.linkedBrowser,
      skipAnimation: true,
    });
    const following = BrowserTestUtils.addTab(gBrowser, "about:blank");
    const last = BrowserTestUtils.addTab(gBrowser, "about:blank");
    const firstOriginalTab = originalTabs.values().next().value;
    if (gBrowser.selectedTab !== firstOriginalTab) {
      await BrowserTestUtils.switchTab(gBrowser, firstOriginalTab);
    }

    is(
      Array.from(gBrowser.tabs).find(tab => !tab.pinned),
      parent,
      "The parent is the first unpinned tab before pinning"
    );
    is(first._tPos, parent._tPos + 1, "The first child follows its parent");
    is(second._tPos, first._tPos + 1, "The second child follows the first");
    gBrowser.pinTab(parent);
    const group = getTreeParent(first);
    await waitForTreeCondition(
      () => group && PlacementGroups.isGroupTab(group),
      "Waiting for the pinned parent's replacement group"
    );
    is(getTreeParent(second), group, "Both children stay in their group");

    const roots = gBrowser.TreeTabsService.getRootTabs(window).filter(
      tab => !tab.pinned
    );
    const stripRoots = Array.from(gBrowser.tabs).filter(
      tab => !tab.pinned && !getTreeParent(tab)
    );
    is(roots[0], group, "The replacement retains the first unpinned root slot");
    assertPlacementOrder(roots, stripRoots, "Root model and strip order agree");
    ok(group._tPos < first._tPos, "The replacement precedes its children");
    ok(
      second._tPos < following._tPos,
      "The following roots stay after the tree"
    );

    await BrowserTestUtils.switchTab(gBrowser, last);
    last.owner = null;
    gBrowser.setSuccessor(last, null);
    await BrowserTestUtils.removeTab(last, { isUserTriggered: true });
    is(
      gBrowser.selectedTab,
      following,
      "Closing the last root selects its previous neighbor"
    );
  } finally {
    await cleanupPlacementTabs(originalTabs);
  }
});

add_task(async function test_group_under_parent_uses_first_members_slot() {
  await enableTreeTabs();
  const originalTabs = new Set(gBrowser.tabs);
  try {
    const parent = BrowserTestUtils.addTab(gBrowser, "about:blank");
    const first = await openTabWithTree(parent);
    const middle = await openTabWithTree(parent);
    const last = await openTabWithTree(parent);
    const selected = gBrowser.selectedTab;

    const group = PlacementGroups.groupTabs(window, [middle], {
      temporary: false,
    });

    assertPlacementOrder(
      gBrowser.TreeTabsService.getChildren(parent),
      [first, group, last],
      "The group takes its first member's position under the parent"
    );
    assertPlacementOrder(
      Array.from(gBrowser.tabs).filter(tab =>
        [parent, first, group, middle, last].includes(tab)
      ),
      [parent, first, group, middle, last],
      "The grouped subtree keeps its strip position"
    );
    is(getTreeParent(middle), group, "The grouped member becomes a child");
    is(gBrowser.selectedTab, selected, "Grouping preserves the selected tab");
  } finally {
    await cleanupPlacementTabs(originalTabs);
  }
});

add_task(async function test_child_opened_across_native_group_boundary() {
  for (const noncontiguous of [true, false]) {
    await enableTreeTabs();
    const originalTabs = new Set(gBrowser.tabs);
    try {
      const parent = BrowserTestUtils.addTab(gBrowser, "about:blank");
      const openChild = opener =>
        gBrowser.addTrustedTab("about:blank", {
          openerBrowser: opener.linkedBrowser,
          skipAnimation: true,
        });
      const first = openChild(parent);
      const last = openChild(parent);
      const grandchild = openChild(last);
      const nextRoot = BrowserTestUtils.addTab(gBrowser, "about:blank", {
        tabIndex: grandchild._tPos + 1,
      });
      const members = [last, grandchild, nextRoot];
      const group = gBrowser.addTabGroup(members, {
        insertBefore: last,
        noncontiguous,
      });
      await BrowserTestUtils.switchTab(gBrowser, parent);
      const newest = await openLinkInNewTab(parent, "about:blank?new-child");

      is(newest.group, null, "A child of the ungrouped opener stays ungrouped");
      assertPlacementOrder(group.tabs, members, "Existing group membership");
      assertPlacementOrder(
        gBrowser.TreeTabsService.getChildren(parent),
        [first, last, newest],
        "Children of the original opener"
      );
      is(getTreeParent(grandchild), last, "The nested branch is preserved");
      is(
        group.noncontiguous,
        true,
        "An interior ungrouped child unwraps a contiguous group in place"
      );
      is(
        newest._tPos,
        grandchild._tPos + 1,
        "Child lands immediately after its opener's subtree without jumping past the group"
      );
      is(
        openChild(grandchild).group,
        group,
        "A grouped opener passes on its group"
      );
    } finally {
      await cleanupPlacementTabs(originalTabs);
    }
  }
});

add_task(async function test_grouped_opener_with_split_in_another_group() {
  await enableTreeTabs();
  const originalTabs = new Set(gBrowser.tabs);
  await SpecialPowers.pushPrefEnv({
    set: [["browser.tabs.splitView.enabled", true]],
  });
  try {
    const parent = BrowserTestUtils.addTab(gBrowser, "about:blank");
    const child = await openTabWithTree(parent);
    const left = BrowserTestUtils.addTab(gBrowser, "about:blank");
    const right = BrowserTestUtils.addTab(gBrowser, "about:blank");
    const split = gBrowser.addTabSplitView([left, right], { insertBefore: left });
    const source = gBrowser.addTabGroup([parent], { insertBefore: parent });
    const other = gBrowser.addTabGroup([child, split], { insertBefore: child });
    const newest = gBrowser.addTrustedTab("about:blank", {
      openerBrowser: parent.linkedBrowser,
    });
    is(newest.group, source, "The child joins its opener's group");
    is(getTreeParent(newest), parent, "The opener is still the tree parent");
    assertPlacementOrder(other.tabs, [child, left, right], "Neighboring group");
    is(left.splitview, split, "The split view is preserved");
  } finally {
    await cleanupPlacementTabs(originalTabs);
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function test_native_group_keeps_nested_child_and_descendants() {
  await enableTreeTabs();
  const originalTabs = new Set(gBrowser.tabs);
  try {
    const service = gBrowser.TreeTabsService;
    const parent = BrowserTestUtils.addTab(gBrowser, "about:blank");
    const before = await openTabWithTree(parent);
    const child = await openTabWithTree(parent);
    const grandchild = await openTabWithTree(child);
    const after = await openTabWithTree(parent);
    await BrowserTestUtils.switchTab(gBrowser, parent);
    service.collapseSubtree(child);
    const order = Array.from(gBrowser.tabs);
    const group = gBrowser.addTabGroup([child], {
      label: "Nested child",
      insertBefore: child,
    });
    await waitForTreeUpdate();

    is(
      getTreeParent(child),
      parent,
      "Creating a native group retains the child's exact parent"
    );
    is(
      getTreeParent(grandchild),
      child,
      "A descendant outside the native group retains its parent"
    );
    assertPlacementOrder(
      service.getChildren(parent),
      [before, child, after],
      "Grouping retains sibling order"
    );
    assertPlacementOrder(
      Array.from(gBrowser.tabs),
      order,
      "Grouping retains actual strip order"
    );
    ok(
      service.isCollapsed(child),
      "Creating the group retains tree collapse state"
    );
    ok(
      isTreeHidden(grandchild),
      "A collapsed tree hides its ungrouped descendant"
    );
    group.collapsed = true;
    service.expandSubtree(child);
    await waitForTreeCondition(
      () => !group.collapsed && !isTreeHidden(grandchild),
      "Expanding the tree reveals both the native group and descendant"
    );
    is(getTreeLevel(child), 1, "The group member keeps its nested indentation");
    is(getTreeLevel(grandchild), 2, "The ungrouped descendant keeps its depth");

    group.addTabs([grandchild]);
    await waitForTreeUpdate();
    is(
      getTreeParent(grandchild),
      child,
      "Adding a descendant to the native group preserves its parent"
    );
    gBrowser.ungroupTab(grandchild);
    await waitForTreeUpdate();
    is(
      getTreeParent(grandchild),
      child,
      "Ungrouping a descendant preserves its parent"
    );
    gBrowser.ungroupTab(child);
    await waitForTreeUpdate();
    is(
      getTreeParent(child),
      parent,
      "Ungrouping the child preserves its parent"
    );
    is(
      getTreeParent(grandchild),
      child,
      "Ungrouping preserves the complete branch"
    );
    assertPlacementOrder(
      Array.from(gBrowser.tabs),
      order,
      "Group and ungroup round trip retains strip order"
    );
  } finally {
    await cleanupPlacementTabs(originalTabs);
  }
});

add_task(async function test_native_group_sibling_move_keeps_tree_links() {
  await enableTreeTabs();
  const originalTabs = new Set(gBrowser.tabs);
  try {
    const service = gBrowser.TreeTabsService;
    const parent = BrowserTestUtils.addTab(gBrowser, "about:blank");
    const first = await openTabWithTree(parent);
    const grandchild = await openTabWithTree(first);
    const second = await openTabWithTree(parent);
    const parentGroup = gBrowser.addTabGroup([parent], {
      label: "Parent",
      insertBefore: parent,
    });
    const firstGroup = gBrowser.addTabGroup([first, grandchild], {
      label: "First",
      insertBefore: first,
    });
    const secondGroup = gBrowser.addTabGroup([second], {
      label: "Second",
      insertBefore: second,
    });
    await waitForTreeUpdate();
    is(
      getTreeParent(first),
      parent,
      "Parent and child can retain different native groups"
    );
    is(
      getTreeParent(second),
      parent,
      "The second colored group retains the same parent"
    );

    gBrowser.moveTabsBefore([secondGroup], firstGroup);
    await waitForTreeUpdate();
    assertPlacementOrder(
      service.getChildren(parent),
      [second, first],
      "Moving a colored group updates sibling order without unparenting"
    );
    is(
      getTreeParent(grandchild),
      first,
      "Moving sibling groups preserves descendants"
    );
    assertPlacementOrder(
      Array.from(gBrowser.tabs).filter(tab =>
        [parent, second, first, grandchild].includes(tab)
      ),
      [parent, second, first, grandchild],
      "Native groups retain the requested actual strip order"
    );
    ok(
      service.attachTab(first, second),
      "Explicit reparenting may cross native group boundaries"
    );
    is(
      getTreeParent(first),
      second,
      "Explicit reparenting uses the requested parent"
    );
    is(
      getTreeParent(grandchild),
      first,
      "Explicit reparenting retains descendants"
    );
    ok(
      !service.attachTab(parent, grandchild),
      "Cycle protection remains in effect across native groups"
    );
    is(
      getTreeParent(parent),
      null,
      "Rejected cycle leaves the original root intact"
    );
    service.detachTab(first);
    is(
      getTreeParent(first),
      null,
      "Explicit detaching still promotes a grouped tab to a root"
    );
    ok(
      service.attachTab(first, parent),
      "A detached group can be reattached explicitly"
    );
    is(
      parent.group,
      parentGroup,
      "Tree changes preserve the parent's native group"
    );
    is(
      first.group,
      firstGroup,
      "Tree changes preserve the child's native group"
    );
    is(
      second.group,
      secondGroup,
      "Tree changes preserve the sibling's native group"
    );
  } finally {
    await cleanupPlacementTabs(originalTabs);
  }
});

add_task(async function test_native_group_cross_group_lazy_restore() {
  await enableTreeTabs();
  await SpecialPowers.pushPrefEnv({
    set: [
      ["browser.sessionstore.restore_on_demand", true],
      ["browser.sessionstore.restore_tabs_lazily", true],
      [PREF_TREE_AUTO_COLLAPSE_ON_SELECT, false],
    ],
  });
  const { SessionStore } = ChromeUtils.importESModule(
    "resource:///modules/sessionstore/SessionStore.sys.mjs"
  );
  const { TreeTabsStore } = ChromeUtils.importESModule(
    "resource:///modules/TreeTabsStore.sys.mjs"
  );
  const win = await BrowserTestUtils.openNewBrowserWindow();
  try {
    const structure = [
      { id: "native-restore-parent", parent: null },
      { id: "native-restore-child", parent: 0, collapsed: true },
      { id: "native-restore-grandchild", parent: 1 },
      { id: "native-restore-sibling", parent: 0 },
    ];
    const state = {
      windows: [
        {
          tabs: structure.map((entry, index) => ({
            entries: [{ url: `about:blank#${entry.id}` }],
            index: 1,
            ...(index < 2 ? { groupId: `native-restore-group-${index}` } : {}),
            extData: {
              "treeTabs:data-persistent-id": JSON.stringify(entry.id),
            },
          })),
          selected: 1,
          groups: [0, 1].map(index => ({
            id: `native-restore-group-${index}`,
            name: `Restored ${index}`,
            color: "blue",
            collapsed: false,
          })),
          extData: { "treeTabs:tree-structure": JSON.stringify(structure) },
        },
      ],
    };
    const restored = BrowserTestUtils.waitForEvent(win, "SSWindowRestored");
    SessionStore.setWindowState(win, JSON.stringify(state), true);
    await restored;
    const browser = win.gBrowser;
    await TestUtils.waitForCondition(
      () => browser.tabs.length == 4 && !TreeTabsStore.isRestorePending(win),
      "Cross-group tree restoration completes"
    );
    const [parent, child, grandchild, sibling] = browser.tabs;
    is(
      browser.TreeTabsService.getParent(child),
      parent,
      "Lazy child restores under its differently grouped parent"
    );
    is(
      browser.TreeTabsService.getParent(grandchild),
      child,
      "Ungrouped lazy grandchild restores under its grouped parent"
    );
    is(
      browser.TreeTabsService.getParent(sibling),
      parent,
      "Ungrouped sibling restores under its grouped parent"
    );
    ok(
      parent.group && child.group && parent.group != child.group,
      "Restoration retains both native groups"
    );
    ok(
      child.hasAttribute("pending") && grandchild.hasAttribute("pending"),
      "Tree restoration does not activate lazy children"
    );
    ok(
      browser.TreeTabsService.isCollapsed(child),
      "Restoration retains tree collapse state"
    );
    ok(
      grandchild.dataset.treeHidden == "true",
      "A lazy descendant outside the group remains collapsed"
    );
    browser.TreeTabsService.expandSubtree(child);
    await TestUtils.waitForCondition(
      () => grandchild.dataset.treeHidden != "true",
      "Expanding the restored tree reveals the external descendant"
    );
  } finally {
    await BrowserTestUtils.closeWindow(win);
    await SpecialPowers.popPrefEnv();
    clearTreeTestPrefs();
  }
});

add_task(
  async function test_explicit_subgroup_position_preserves_native_group() {
    await enableTreeTabs();
    const originalTabs = new Set(gBrowser.tabs);
    await SpecialPowers.pushPrefEnv({
      set: [["browser.tabs.groups.enabled", true]],
    });
    try {
      const parent = BrowserTestUtils.addTab(gBrowser, "about:blank");
      const first = await openTabWithTree(parent);
      const middle = await openTabWithTree(parent);
      const last = await openTabWithTree(parent);
      const nativeGroup = gBrowser.addTabGroup([parent, first, middle, last], {
        label: "Placement regression",
      });
      const selected = gBrowser.selectedTab;

      const group = PlacementGroups.groupTabs(window, [middle], {
        temporary: false,
        parent,
        insertBefore: middle,
      });

      assertPlacementOrder(
        gBrowser.TreeTabsService.getChildren(parent),
        [first, group, last],
        "An explicit position under the parent remains authoritative"
      );
      for (const tab of [parent, first, group, middle, last]) {
        is(
          tab.group,
          nativeGroup,
          "Grouping preserves native group membership"
        );
      }
      is(getTreeParent(middle), group, "The subgroup owns its member");
      is(gBrowser.selectedTab, selected, "Grouping preserves selection");
    } finally {
      await cleanupPlacementTabs(originalTabs);
      await SpecialPowers.popPrefEnv();
    }
  }
);

add_task(
  async function test_grouping_while_folded_group_is_selected_preserves_collapse() {
    await enableTreeTabs();
    const originalTabs = new Set(gBrowser.tabs);
    Services.prefs.setIntPref(PREF_TREE_AUTO_ATTACH, 1);
    try {
      const firstMember = BrowserTestUtils.addTab(gBrowser, "about:blank");
      const firstGroup = PlacementGroups.groupTabs(window, [firstMember], {
        title: "Folded Group",
        temporary: false,
      });
      await waitForTreeCondition(
        () =>
          firstGroup.linkedBrowser?.currentURI?.spec?.startsWith(
            "chrome://browser/content/treegroup/group-tab.xhtml"
          ),
        "Waiting for the first group page URI to commit"
      );
      gBrowser.TreeTabsService.collapseSubtree(firstGroup);
      ok(
        gBrowser.TreeTabsService.isCollapsed(firstGroup),
        "The first group starts collapsed"
      );
      await BrowserTestUtils.switchTab(gBrowser, firstGroup);

      const secondMember = BrowserTestUtils.addTab(gBrowser, "about:blank", {
        relatedToCurrent: false,
      });
      const secondGroup = PlacementGroups.groupTabs(window, [secondMember], {
        title: "Second Group",
        temporary: false,
      });

      ok(
        gBrowser.TreeTabsService.isCollapsed(firstGroup),
        "Creating another group while a folded group is selected keeps the folded group collapsed"
      );
      is(
        getTreeParent(secondGroup),
        null,
        "The second group stays an independent root"
      );
      is(
        getTreeParent(secondMember),
        secondGroup,
        "The second group owns its member"
      );
    } finally {
      await cleanupPlacementTabs(originalTabs);
    }
  }
);
