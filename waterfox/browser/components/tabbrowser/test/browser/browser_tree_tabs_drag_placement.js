/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

async function withTreeDragFixture(task) {
  await enableTreeTabs();
  Services.prefs.setIntPref(PREF_TREE_AUTO_ATTACH, 0);
  Services.prefs.setBoolPref(PREF_TREE_AUTO_COLLAPSE_ON_SELECT, false);
  const initialTab = gBrowser.selectedTab;
  const reduceMotion = gReduceMotionOverride;
  gReduceMotionOverride = true;
  const tabs = [];
  const add = (name, parent = null) => {
    const tab = BrowserTestUtils.addTab(gBrowser, `about:blank?drag-${name}`, {
      skipAnimation: true,
    });
    tabs.push(tab);
    gBrowser.TreeTabsService.detachTab(tab);
    if (parent) {
      ok(
        gBrowser.TreeTabsService.attachTab(tab, parent),
        `${name} is attached`
      );
    }
    return tab;
  };

  try {
    await task(add);
  } finally {
    window.windowUtils.dragSession?.endDragSession(true, 0);
    window.TreeTabsDnD._endDrop();
    gBrowser.tabContainer.tabDragAndDrop.finishAnimateTabMove();
    gBrowser.tabContainer.tabDragAndDrop._resetTabsAfterDrop();
    for (const wrapper of new Set(
      tabs.map(tab => tab.splitview).filter(Boolean)
    )) {
      wrapper.unsplitTabs();
    }
    gBrowser.selectedTab = initialTab;
    for (const tab of tabs.reverse()) {
      if (tab.isConnected && !tab.closing) {
        gBrowser.TreeTabsService.expandSubtree(tab);
        await BrowserTestUtils.removeTab(tab);
      }
    }
    gReduceMotionOverride = reduceMotion;
  }
}

async function withNativeGroupDragFixture(task) {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["browser.tabs.groups.enabled", true],
      ["browser.tabs.dragDrop.moveOverThresholdPercent", 80],
      // Exercise insertion gaps without timed group entry or expansion.
      ["browser.tabs.dragDrop.createGroup.delayMS", 60_000],
      ["browser.tabs.dragDrop.expandGroup.delayMS", 60_000],
    ],
  });
  try {
    await withTreeDragFixture(task);
  } finally {
    await SpecialPowers.popPrefEnv();
  }
}

async function dragTreeTab(
  source,
  target,
  {
    edge = "center",
    initialEdge,
    steps = 0,
    altKey = false,
    checkDrag,
    checkDrop,
  } = {}
) {
  await waitForTreeUpdate();
  await window.promiseDocumentFlushed(() => {});
  const sourceRect = source.getBoundingClientRect();
  const targetRow =
    target.splitview || target.closest(".tab-group-label-container") || target;
  const targetRect = targetRow.getBoundingClientRect();
  const rtl = window.getComputedStyle(gBrowser.tabContainer).direction == "rtl";
  const indent = Services.prefs.getIntPref(PREF_TREE_INDENT_PX, 16);
  const positions = {
    before: targetRect.top + 1,
    after: targetRect.bottom - 1,
    center: targetRect.top + targetRect.height / 2,
  };
  const event = {
    clientX:
      sourceRect.x + sourceRect.width / 2 + steps * indent * (rtl ? -1 : 1),
    clientY: positions[edge],
    altKey,
  };
  let dragOverScreenX;
  const recordDragOver = dragEvent => {
    dragOverScreenX = dragEvent.screenX;
  };
  EventUtils.startDragSession(window, "move");
  gBrowser.tabContainer.addEventListener("dragover", recordDragOver, true);
  try {
    let [result, dataTransfer] = EventUtils.synthesizeDragOver(
      source,
      target,
      null,
      "move",
      window,
      window,
      initialEdge ? { ...event, clientY: positions[initialEdge] } : event
    );
    if (initialEdge) {
      await waitForTreeCondition(
        () =>
          new DOMMatrixReadOnly(window.getComputedStyle(targetRow).transform)
            .m42 != 0,
        "Waiting for the native insertion gap to displace the target row"
      );
      result = EventUtils.sendDragEvent(
        EventUtils.createDragEventObject(
          "dragover",
          target,
          window,
          dataTransfer,
          event
        ),
        target,
        window
      );
    }
    const draggedItem = source.splitview || source;
    ok(draggedItem._dragData, "Native dragstart initialized the moving item");
    // Gecko records dragstart at mousedown, not at the threshold-crossing move.
    is(
      Math.round(
        ((dragOverScreenX - draggedItem._dragData.screenX) * (rtl ? -1 : 1)) /
          indent
      ) + 0,
      steps,
      "The drag event carries exactly the requested horizontal nesting steps"
    );
    ok(
      gBrowser.tabContainer.hasAttribute("movingtab"),
      "Native dragover started the tab animation"
    );
    checkDrag?.(draggedItem._dragData);
    is(
      EventUtils.synthesizeDropAfterDragOver(
        result,
        dataTransfer,
        target,
        window,
        event
      ),
      "move",
      "The native drop handler accepted the move"
    );
    checkDrop?.(draggedItem);
  } finally {
    gBrowser.tabContainer.removeEventListener("dragover", recordDragOver, true);
    window.windowUtils.dragSession?.endDragSession(
      true,
      EventUtils._parseModifiers(event)
    );
  }
  await waitForTreeCondition(
    () =>
      !window.TreeTabsDnD._dropPending &&
      !gBrowser.tabContainer.hasAttribute("movingtab"),
    "Waiting for native movement and the tree handoff to finish"
  );
  ok(
    !window.TreeTabsDnD._suppressMoveFixup,
    "Move fixup is released after drop"
  );
}

function assertTreeDragOrder(tabs, message) {
  Assert.deepEqual(
    Array.from(gBrowser.tabs).filter(tab => tabs.includes(tab)),
    tabs,
    message
  );
}

add_task(async function test_reorder_branches_at_native_insertion_gap() {
  await withTreeDragFixture(async add => {
    const parent = add("reorder-parent");
    const first = add("reorder-first", parent);
    const firstChild = add("reorder-first-child", first);
    const moving = add("reorder-moving", parent);
    const movingChild = add("reorder-moving-child", moving);
    const last = add("reorder-last", parent);

    await dragTreeTab(moving, first, {
      edge: "before",
      checkDrag(data) {
        ok(data.dropElement, "Native animation resolved an insertion target");
        is(parent.dataset.treeDropTarget, "child", "The parent is previewed");
      },
    });
    Assert.deepEqual(
      gBrowser.TreeTabsService.getChildren(parent),
      [moving, first, last],
      "The branch is inserted first, not appended to the previewed parent"
    );
    is(getTreeParent(movingChild), moving, "The branch keeps its descendant");
    assertTreeDragOrder(
      [parent, moving, movingChild, first, firstChild, last],
      "The strip follows the reordered complete branches"
    );

    await dragTreeTab(moving, last, {
      edge: "before",
      checkDrag(data) {
        ok(
          (data.dropElement == last && data.dropBefore === true) ||
            (data.dropElement == firstChild && data.dropBefore === false),
          "Native placement targets the gap between the first subtree and last sibling"
        );
        is(
          parent.dataset.treeDropTarget,
          "child",
          "The outer parent remains previewed"
        );
      },
    });
    is(
      getTreeParent(moving),
      parent,
      "The downward move keeps the same tree parent"
    );
    is(
      getTreeParent(movingChild),
      moving,
      "The downward move keeps its descendant attached"
    );
    Assert.deepEqual(
      gBrowser.TreeTabsService.getChildren(parent),
      [first, moving, last],
      "The branch can also be inserted between siblings"
    );
    assertTreeDragOrder(
      [parent, first, firstChild, moving, movingChild, last],
      "The downward move leaves both subtrees contiguous"
    );
  });
});

add_task(
  async function test_drop_on_ancestor_reparents_without_displacing_target() {
    await withTreeDragFixture(async add => {
      const ancestor = add("ancestor");
      const parent = add("parent", ancestor);
      const moving = add("grandchild", parent);
      const descendant = add("descendant", moving);
      const trailing = add("ancestor-trailing");

      await dragTreeTab(moving, ancestor, {
        checkDrag(data) {
          is(
            data.dropElement,
            ancestor,
            "Native placement uses the hovered ancestor"
          );
          is(
            data.animDropElementIndex,
            moving.elementIndex,
            "Attaching does not animate a misleading sibling insertion gap"
          );
          is(
            ancestor.dataset.treeDropTarget,
            "child",
            "The ancestor is outlined"
          );
        },
      });
      is(
        getTreeParent(moving),
        ancestor,
        "The grandchild moves up one tree level"
      );
      is(getTreeParent(descendant), moving, "Its own child remains attached");
      is(
        gBrowser.TreeTabsService.getLevel(moving),
        1,
        "The moved row has the new depth"
      );
      assertTreeDragOrder(
        [ancestor, parent, moving, descendant, trailing],
        "The drop repairs strip order even when nesting changes without reordering"
      );
    });
  }
);

add_task(
  async function test_middle_drop_does_not_use_stale_translated_bounds() {
    await withTreeDragFixture(async add => {
      const target = add("translated-target");
      const moving = add("translated-moving");
      add("translated-trailing");
      await dragTreeTab(moving, target, { initialEdge: "before" });
      is(
        getTreeParent(moving),
        target,
        "A middle-row drop attaches directly to the row"
      );
      assertTreeDragOrder([target, moving], "The child follows its parent");
    });
  }
);

add_task(
  async function test_collapsed_subtree_drop_waits_only_for_animated_rows() {
    await withTreeDragFixture(async add => {
      const first = gBrowser.tabs[0];
      const parent = add("animated-parent");
      const child = add("animated-child", parent);
      const hidden = add("animated-hidden", parent);
      add("animated-trailing");
      gBrowser.selectedTab = parent;
      gBrowser.hideTab(hidden);
      gBrowser.TreeTabsService.collapseSubtree(parent);
      await waitForTreeCondition(
        () => isTreeHidden(child) && hidden.hidden,
        "Waiting for descendants to be hidden before the drag"
      );
      gReduceMotionOverride = false;

      await dragTreeTab(parent, first, {
        edge: "before",
        checkDrag(data) {
          Assert.deepEqual(
            data.movingTabs,
            [parent],
            "Only the visible root was animated"
          );
        },
        checkDrop(item) {
          ok(
            item.hasAttribute("tabdrop-samewindow"),
            "The native transition path is exercised"
          );
          ok(
            window.TreeTabsDnD._dropPending,
            "Tree placement waits for native movement"
          );
          ok(
            !child.hasAttribute("tabdrop-samewindow"),
            "Tree-hidden children are not awaited"
          );
          ok(
            !hidden.hasAttribute("tabdrop-samewindow"),
            "Explicitly hidden children are not awaited"
          );
          ok(
            !item._dragData,
            "Native cleanup has discarded the original drag data"
          );
        },
      });
      is(
        gBrowser.tabs[0],
        parent,
        "The animated drop really completed before the first tab"
      );
      assertTreeDragOrder(
        [parent, child, hidden, first],
        "Hidden descendants follow the root"
      );
      is(
        getTreeParent(child),
        parent,
        "The tree-hidden child retains its parent"
      );
      is(
        getTreeParent(hidden),
        parent,
        "The explicitly hidden child retains its parent"
      );
      ok(
        hidden.hidden,
        "Moving the subtree does not reveal explicitly hidden tabs"
      );
      ok(
        gBrowser.TreeTabsService.isCollapsed(parent),
        "The moved subtree stays collapsed"
      );
    });
  }
);

add_task(
  async function test_horizontal_placement_survives_native_drag_cleanup() {
    await withTreeDragFixture(async add => {
      const moving = add("indent-moving");
      const child = add("indent-child", moving);
      const target = add("indent-target");
      gReduceMotionOverride = false;
      await dragTreeTab(moving, target, {
        edge: "after",
        steps: 1,
        checkDrop(item) {
          ok(
            item.hasAttribute("tabdrop-samewindow"),
            "Placement is deferred until the transition ends"
          );
          ok(!item._dragData, "The gesture origin has already been discarded");
        },
      });
      is(
        getTreeParent(moving),
        target,
        "The inline gesture still nests at the end of the strip"
      );
      is(
        getTreeParent(child),
        moving,
        "The newly nested branch keeps its child"
      );
      assertTreeDragOrder(
        [target, moving, child],
        "The deferred drop preserves full subtree order"
      );
    });
  }
);

add_task(async function test_alt_drag_leaves_children_and_places_only_parent() {
  await withTreeDragFixture(async add => {
    const target = add("alt-target");
    const parent = add("alt-parent");
    const first = add("alt-first", parent);
    const second = add("alt-second", parent);

    await dragTreeTab(parent, target, { altKey: true });
    is(
      getTreeParent(parent),
      target,
      "The detached parent is placed at the hovered target"
    );
    is(
      getTreeParent(first),
      null,
      "The first child is promoted where it was left"
    );
    is(
      getTreeParent(second),
      first,
      "Remaining children stay under the promoted child"
    );
    assertTreeDragOrder(
      [target, parent, first, second],
      "The children do not travel with the parent"
    );
  });
});

add_task(async function test_split_row_drop_preserves_preorder_and_wrapper() {
  await withTreeDragFixture(async add => {
    const ancestor = add("split-ancestor");
    const primary = add("split-primary", ancestor);
    const child = add("split-child", primary);
    const secondary = add("split-secondary", ancestor);
    const secondaryChild = add("split-secondary-child", secondary);
    const wrapper = gBrowser.addTabSplitView([primary, secondary]);
    await waitForTreeCondition(
      () => getTreeParent(secondaryChild) == primary,
      "Waiting for both split panes to share one tree"
    );
    Assert.greater(
      primary._tPos,
      child._tPos,
      "The split API appends the wrapper by default"
    );

    await dragTreeTab(primary, ancestor, {
      checkDrag(data) {
        Assert.deepEqual(
          data.movingTabs,
          [wrapper],
          "The native drag moves the wrapper"
        );
      },
    });
    is(primary.splitview, wrapper, "The primary remains in the same wrapper");
    is(secondary.splitview, wrapper, "The companion moves atomically with it");
    Assert.deepEqual(
      gBrowser.TreeTabsService.getChildren(primary),
      [child, secondaryChild],
      "Both shared descendants retain their logical order"
    );
    assertTreeDragOrder(
      [ancestor, primary, secondary, child, secondaryChild],
      "The wrapper precedes its descendants after the native drop"
    );
  });
});

async function dragSoleNativeGroupRow(split = false) {
  await withNativeGroupDragFixture(async add => {
    const before = add("group-self-before");
    const moving = add("group-self-moving");
    const companion = split ? add("group-self-companion") : null;
    const after = add("group-self-after");
    const members = companion ? [moving, companion] : [moving];
    const wrapper = split
      ? gBrowser.addTabSplitView(members, { insertBefore: moving })
      : null;
    const row = wrapper || moving;
    const group = gBrowser.addTabGroup([row], {
      insertBefore: row,
      label: "Sole moving row",
    });

    await dragTreeTab(moving, group.labelElement, {
      edge: "after",
      checkDrag(data) {
        // Expanded group-label drops target the first pane, not its wrapper.
        is(
          data.dropElement,
          group.tabs[0],
          "Native placement targets the first tab inside its own group"
        );
        is(
          data.dropBefore,
          true,
          "The insertion gap is before that tab, below its own header"
        );
      },
    });
    ok(group.isConnected, "The native group survives the self-drop");
    Assert.deepEqual(group.tabs, members, "The group keeps all of its panes");
    for (const tab of members) {
      is(tab.group, group, "The dropped pane remains in its native group");
    }
    is(getTreeParent(moving), null, "The grouped row remains a tree root");
    if (wrapper) {
      is(moving.splitview, wrapper, "The primary retains its split wrapper");
      is(companion.splitview, wrapper, "The companion moves atomically");
    }
    assertTreeDragOrder(
      [before, ...members, after],
      "A self-drop does not append the row to the outer strip"
    );
  });
}

add_task(async function test_sole_tab_native_group_self_drop_stays_grouped() {
  await dragSoleNativeGroupRow();
});

add_task(
  async function test_sole_split_row_native_group_self_drop_stays_grouped() {
    await dragSoleNativeGroupRow(true);
  }
);

async function dragTreeBranchBetweenCollapsedGroups(edge) {
  await withNativeGroupDragFixture(async add => {
    const before = add("group-boundary-before");
    let moving;
    let movingChild;
    const addMovingBranch = () => {
      moving = add("group-boundary-moving");
      movingChild = add("group-boundary-moving-child", moving);
    };
    if (edge == "after") {
      addMovingBranch();
    }
    const left = add("group-boundary-left");
    const leftChild = add("group-boundary-left-child", left);
    const right = add("group-boundary-right");
    const rightChild = add("group-boundary-right-child", right);
    if (edge == "before") {
      addMovingBranch();
    }
    const after = add("group-boundary-after");
    const leftGroup = gBrowser.addTabGroup([left, leftChild], {
      insertBefore: left,
      label: "Left collapsed group",
    });
    const rightGroup = gBrowser.addTabGroup([right, rightChild], {
      insertBefore: right,
      label: "Right collapsed group",
    });
    const groups = [leftGroup, rightGroup];
    gBrowser.selectedTab = moving;
    for (const group of groups) {
      group.collapsed = true;
    }
    await waitForTreeCondition(
      () =>
        groups.every(
          group => group.collapsed && group.tabs.every(tab => !tab.visible)
        ),
      "Waiting for both native groups to hide their member rows"
    );

    const targetGroup = edge == "before" ? rightGroup : leftGroup;
    await dragTreeTab(moving, targetGroup.labelElement, {
      edge,
      checkDrag(data) {
        ok(
          ((data.dropElement == leftGroup ||
            data.dropElement == leftGroup.labelElement) &&
            data.dropBefore === false) ||
            ((data.dropElement == rightGroup ||
              data.dropElement == rightGroup.labelElement) &&
              data.dropBefore === true),
          "Native placement resolves the gap between the collapsed groups"
        );
        ok(
          !data.shouldDropIntoCollapsedTabGroup,
          "The gesture inserts beside the groups, not into one"
        );
      },
    });
    is(getTreeParent(moving), null, "The moved branch remains a root");
    is(getTreeParent(movingChild), moving, "The branch keeps its child");
    is(moving.group, null, "The branch stays outside both native groups");
    is(movingChild.group, null, "Its child also stays outside both groups");
    is(getTreeParent(leftChild), left, "The left group keeps its tree");
    is(getTreeParent(rightChild), right, "The right group keeps its tree");
    for (const [group, members] of [
      [leftGroup, [left, leftChild]],
      [rightGroup, [right, rightChild]],
    ]) {
      ok(group.collapsed, "The native group remains collapsed after drop");
      Assert.deepEqual(group.tabs, members, "Group membership is unchanged");
    }
    const roots = [before, left, moving, right, after];
    Assert.deepEqual(
      gBrowser.TreeTabsService.getRootTabs(window).filter(tab =>
        roots.includes(tab)
      ),
      roots,
      "Tree roots retain the same native group boundary as the strip"
    );
    assertTreeDragOrder(
      [before, left, leftChild, moving, movingChild, right, rightChild, after],
      `Dropping ${edge} a collapsed group keeps complete trees in preorder`
    );
  });
}

add_task(async function test_tree_drag_before_collapsed_native_group() {
  await dragTreeBranchBetweenCollapsedGroups("before");
});

add_task(async function test_tree_drag_after_collapsed_native_group() {
  await dragTreeBranchBetweenCollapsedGroups("after");
});

add_task(async function test_rtl_branch_drag_keeps_preorder() {
  await BrowserTestUtils.enableRtlLocale();
  try {
    await withTreeDragFixture(async add => {
      const parent = add("rtl-parent");
      const first = add("rtl-first", parent);
      const moving = add("rtl-moving", parent);
      const child = add("rtl-child", moving);
      const last = add("rtl-last", parent);
      await dragTreeTab(moving, first, { edge: "before" });
      Assert.deepEqual(
        gBrowser.TreeTabsService.getChildren(parent),
        [moving, first, last],
        "RTL vertical dragging preserves sibling placement"
      );
      assertTreeDragOrder(
        [parent, moving, child, first, last],
        "RTL does not reverse the subtree"
      );
    });
  } finally {
    await BrowserTestUtils.disableRtlLocale();
  }
});

add_task(
  async function test_shift_multiselect_drag_onto_tab_attaches_all_as_children() {
    await withTreeDragFixture(async add => {
      const before = add("multi-before");
      const target = add("multi-target");
      const first = add("multi-first");
      const firstChild = add("multi-first-child", first);
      const second = add("multi-second");
      const third = add("multi-third");
      const after = add("multi-after");

      await selectTabByClick(first);
      EventUtils.synthesizeMouseAtCenter(third, { shiftKey: true }, window);
      Assert.deepEqual(
        gBrowser.selectedTabs,
        [first, firstChild, second, third],
        "Shift-clicking selects the contiguous tab range including nested rows"
      );

      await dragTreeTab(second, target, {
        edge: "center",
        checkDrag() {
          is(
            target.dataset.treeDropTarget,
            "child",
            "Dragging a Shift-selected tab range onto a row previews child attachment"
          );
        },
      });

      Assert.deepEqual(
        gBrowser.TreeTabsService.getChildren(target),
        [first, second, third],
        "All Shift-selected root branches attach as children in strip order"
      );
      is(
        getTreeParent(firstChild),
        first,
        "Internal subtree structure within the Shift-selected range stays intact"
      );
      assertTreeDragOrder(
        [before, target, first, firstChild, second, third, after],
        "The attached selection moves cleanly beneath the target parent"
      );
    });
  }
);

add_task(
  async function test_discontiguous_multiselect_attach_and_isolation_guard() {
    const { TabIsolation } = ChromeUtils.importESModule(
      "resource:///modules/TabIsolation.sys.mjs"
    );
    await withTreeDragFixture(async add => {
      const target = add("ctrl-target");
      const first = add("ctrl-first");
      const gap = add("ctrl-gap");
      const second = add("ctrl-second");

      await selectTabByClick(second);
      gBrowser.addToMultiSelectedTabs(first);
      Assert.deepEqual(
        gBrowser.selectedTabs,
        [first, second],
        "Discontiguous tabs are multiselected"
      );

      await dragTreeTab(second, target, {
        edge: "center",
        checkDrag() {
          is(
            target.dataset.treeDropTarget,
            "child",
            "Discontiguous multiselection also previews child attachment"
          );
        },
      });

      Assert.deepEqual(
        gBrowser.TreeTabsService.getChildren(target),
        [first, second],
        "Discontiguous selected tabs attach in strip order"
      );
      is(getTreeParent(gap), null, "Unselected intervening tab stays a root");
      assertTreeDragOrder(
        [target, first, second, gap],
        "Only selected tabs move under the target parent"
      );

      let isolatedTarget = add("iso-target");
      await BrowserTestUtils.browserLoaded(isolatedTarget.linkedBrowser);
      const isolatedMap = await TabIsolation.isolateTabs([isolatedTarget]);
      isolatedTarget = isolatedMap.get(isolatedTarget);
      ok(isolatedTarget, "Target tab is isolated");

      const ordinaryA = add("iso-ordinary-a");
      const ordinaryB = add("iso-ordinary-b");
      await selectTabByClick(ordinaryA);
      EventUtils.synthesizeMouseAtCenter(ordinaryB, { shiftKey: true }, window);

      await dragTreeTab(ordinaryA, isolatedTarget, {
        edge: "center",
        checkDrag() {
          isnot(
            isolatedTarget.dataset.treeDropTarget,
            "child",
            "Ordinary multiselected tabs do not preview attachment onto an isolated parent"
          );
        },
      });
      is(
        getTreeParent(ordinaryA),
        null,
        "Incompatible isolation context blocks multiselect attachment (first)"
      );
      is(
        getTreeParent(ordinaryB),
        null,
        "Incompatible isolation context blocks multiselect attachment (second)"
      );
      if (isolatedTarget.isConnected) {
        await BrowserTestUtils.removeTab(isolatedTarget);
      }
    });
  }
);

add_task(
  async function test_noncontiguous_group_label_drop_moves_to_header_while_menu_keeps_in_place() {
    await withNativeGroupDragFixture(async add => {
      const first = add("scattered-dnd-first");
      const gap = add("scattered-dnd-gap");
      const second = add("scattered-dnd-second");
      const menuAdded = add("scattered-menu-added");
      const moving = add("scattered-dnd-moving");
      const movingChild = add("scattered-dnd-moving-child", moving);
      const group = gBrowser.addTabGroup([first, second], {
        noncontiguous: true,
        insertBefore: first,
        label: "Scattered DnD",
      });

      gBrowser.moveTabToExistingGroup(menuAdded, group);
      is(
        menuAdded.group,
        group,
        "Menu-driven addition joins the scattered group"
      );
      assertTreeDragOrder(
        [first, gap, second, menuAdded, moving, movingChild],
        "Adding via Move Tab to Group keeps the tab in its existing strip slot"
      );

      await dragTreeTab(moving, group.labelElement, { edge: "center" });
      is(
        moving.group,
        group,
        "Dropping onto a scattered group header adds the dragged root to the group"
      );
      is(
        movingChild.group,
        group,
        "Dragged subtree descendants also join the scattered group"
      );
      is(
        getTreeParent(movingChild),
        moving,
        "Dragged subtree keeps its internal parent-child hierarchy"
      );
      is(gap.group, null, "Interleaved nonmember remains ungrouped");
      assertTreeDragOrder(
        [moving, movingChild, first, gap, second, menuAdded],
        "Dragging onto a scattered group header moves the dragged branch to the header while keeping existing scattered members in place"
      );
    });
  }
);

add_task(
  async function test_drop_parent_onto_descendant_swaps_and_promotes_children() {
    await withTreeDragFixture(async add => {
      const before = add("swap-before");
      const parent = add("swap-parent");
      const firstChild = add("swap-first-child", parent);
      const secondChild = add("swap-second-child", parent);
      const grandchild = add("swap-grandchild", secondChild);
      const after = add("swap-after");

      // Direct child swap with sibling preservation: drag parent onto secondChild.
      await dragTreeTab(parent, secondChild, {
        edge: "center",
        checkDrag(data) {
          is(
            data.dropElement,
            secondChild,
            "Native drag targets the descendant row"
          );
          is(
            secondChild.dataset.treeDropTarget,
            "swap",
            "Hovering a parent over its descendant previews swap mode"
          );
        },
      });

      is(getTreeParent(firstChild), null, "First child is promoted to root");
      is(
        getTreeParent(secondChild),
        null,
        "Target descendant is promoted to root"
      );
      is(
        getTreeParent(grandchild),
        secondChild,
        "Descendant keeps its own child"
      );
      is(
        getTreeParent(parent),
        secondChild,
        "Former parent becomes a child of the target descendant"
      );
      Assert.deepEqual(
        gBrowser.TreeTabsService.getChildren(secondChild),
        [grandchild, parent],
        "Former parent appends beneath the target descendant's existing children"
      );
      assertTreeDragOrder(
        [before, firstChild, secondChild, grandchild, parent, after],
        "Strip order stays in preorder after parent-to-descendant swap"
      );

      // Deeper descendant swap: secondChild -> grandchild -> (none), now drag secondChild onto grandchild.
      await dragTreeTab(secondChild, grandchild, {
        edge: "center",
        checkDrag() {
          is(
            grandchild.dataset.treeDropTarget,
            "swap",
            "Dragging onto a child previews swap"
          );
        },
      });
      is(getTreeParent(grandchild), null, "Grandchild promotes to root");
      is(getTreeParent(parent), null, "Former sibling promotes alongside it");
      is(
        getTreeParent(secondChild),
        grandchild,
        "Former parent attaches under grandchild"
      );

      // Disabling the pref turns parent-onto-descendant drop into a safe no-op.
      Services.prefs.setBoolPref(
        "browser.tabs.verticalTabs.tree.moveSoloTabOnDropParentToDescendant",
        false
      );
      try {
        await dragTreeTab(grandchild, secondChild, {
          edge: "center",
          checkDrag() {
            isnot(
              secondChild.dataset.treeDropTarget,
              "swap",
              "Swap preview is disabled when the pref is false"
            );
          },
        });
        is(
          getTreeParent(grandchild),
          null,
          "Parent stays root when swap pref is disabled"
        );
        is(
          getTreeParent(secondChild),
          grandchild,
          "Child stays attached when swap pref is disabled"
        );
      } finally {
        Services.prefs.clearUserPref(
          "browser.tabs.verticalTabs.tree.moveSoloTabOnDropParentToDescendant"
        );
      }
    });
  }
);

add_task(
  async function test_drop_slot_indicator_insert_at_top_stationary_and_maxdepth_preview() {
    await withTreeDragFixture(async add => {
      const parent = add("slot-parent");
      const first = add("slot-first", parent);
      const second = add("slot-second", parent);
      const moving = add("slot-moving");

      // 1. Edge-gap drop shows indented drop-slot indicator and clears on drop.
      await dragTreeTab(moving, first, {
        edge: "before",
        checkDrag() {
          is(
            parent.dataset.treeDropPosition,
            "after",
            "Edge gap sets data-tree-drop-position on the anchor row"
          );
          is(
            parent.style.getPropertyValue("--tree-drop-level"),
            "1",
            "Drop-slot line is indented to the exact target depth"
          );
        },
      });
      ok(
        !parent.hasAttribute("data-tree-drop-position"),
        "Drop-slot indicator clears after drop"
      );
      Assert.deepEqual(
        gBrowser.TreeTabsService.getChildren(parent),
        [moving, first, second],
        "Moving tab landed as first child in the previewed slot"
      );

      // 2. insertDroppedTabsAt = 0 inserts dropped tab as first child.
      const newcomer = add("slot-newcomer");
      Services.prefs.setIntPref(
        "browser.tabs.verticalTabs.tree.insertDroppedTabsAt",
        0
      );
      try {
        await dragTreeTab(newcomer, parent, { edge: "center" });
        Assert.deepEqual(
          gBrowser.TreeTabsService.getChildren(parent),
          [newcomer, moving, first, second],
          "insertDroppedTabsAt = 0 attaches as first child"
        );
      } finally {
        Services.prefs.clearUserPref(
          "browser.tabs.verticalTabs.tree.insertDroppedTabsAt"
        );
      }

      // 3. Stationary strip mode keeps non-dragged rows unshifted during drag.
      Services.prefs.setBoolPref(
        "browser.tabs.verticalTabs.tree.drag.stationaryStrip",
        true
      );
      try {
        await dragTreeTab(second, first, {
          edge: "before",
          checkDrag() {
            is(
              new DOMMatrixReadOnly(window.getComputedStyle(first).transform)
                .m42,
              0,
              "Stationary strip mode keeps target rows unshifted during drag"
            );
          },
        });
        Assert.deepEqual(
          gBrowser.TreeTabsService.getChildren(parent),
          [newcomer, moving, second, first],
          "Stationary strip drag still commits the exact reordered slot"
        );
      } finally {
        Services.prefs.clearUserPref(
          "browser.tabs.verticalTabs.tree.drag.stationaryStrip"
        );
      }

      // 4. Preview respects maxDepth (including moving subtree height).
      const deepParent = add("depth-parent");
      const deepChild = add("depth-child", deepParent);
      const branchRoot = add("branch-root");
      const branchLeaf = add("branch-leaf", branchRoot);
      Services.prefs.setIntPref("browser.tabs.verticalTabs.tree.maxDepth", 2);
      try {
        await dragTreeTab(branchRoot, deepChild, {
          edge: "center",
          checkDrag() {
            isnot(
              deepChild.dataset.treeDropTarget,
              "child",
              "Preview does not outline a parent that would exceed maxDepth"
            );
          },
        });
        isnot(
          getTreeParent(branchRoot),
          deepChild,
          "Attachment exceeding maxDepth is rejected consistently"
        );
        is(
          getTreeParent(branchLeaf),
          branchRoot,
          "Rejected branch keeps its child"
        );
      } finally {
        Services.prefs.clearUserPref("browser.tabs.verticalTabs.tree.maxDepth");
      }

      // 5. maxVisualIndentLevel caps visual indentation without blocking logical nesting.
      Services.prefs.setIntPref(
        "browser.tabs.verticalTabs.tree.maxVisualIndentLevel",
        1
      );
      try {
        ok(
          gBrowser.TreeTabsService.attachTab(branchRoot, deepChild),
          "Logical nesting deeper than maxVisualIndentLevel is still allowed"
        );
        await waitForTreeUpdate();
        is(
          gBrowser.TreeTabsService.getLevel(branchLeaf),
          3,
          "Logical depth reaches level 3"
        );
        is(
          branchLeaf.style.getPropertyValue("--tree-level"),
          "1",
          "Visual indentation is capped at maxVisualIndentLevel"
        );
      } finally {
        Services.prefs.clearUserPref(
          "browser.tabs.verticalTabs.tree.maxVisualIndentLevel"
        );
      }
    });
  }
);

add_task(
  async function test_cross_window_multiselect_forest_and_target_parent_drop() {
    await enableTreeTabs();
    Services.prefs.setIntPref(PREF_TREE_AUTO_ATTACH, 0);
    const otherWin = await BrowserTestUtils.openNewBrowserWindow();
    const reduceMotion = gReduceMotionOverride;
    gReduceMotionOverride = true;
    const otherReduceMotion = otherWin.gReduceMotionOverride;
    otherWin.gReduceMotionOverride = true;
    try {
      await waitForTreeCondition(
        () => otherWin.gBrowser.TreeTabsService.isActive(otherWin),
        "Waiting for tree tabs in second window"
      );
      const destTarget = BrowserTestUtils.addTab(
        otherWin.gBrowser,
        "about:blank?cw-dest-parent",
        { skipAnimation: true }
      );
      otherWin.gBrowser.TreeTabsService.detachTab(destTarget);

      // Build a forest in source window: A (sticky) -> A1 -> A2, and B -> B1.
      const tabA = BrowserTestUtils.addTab(gBrowser, "about:blank?cw-a", {
        skipAnimation: true,
      });
      const tabA1 = BrowserTestUtils.addTab(gBrowser, "about:blank?cw-a1", {
        skipAnimation: true,
      });
      const tabA2 = BrowserTestUtils.addTab(gBrowser, "about:blank?cw-a2", {
        skipAnimation: true,
      });
      const tabB = BrowserTestUtils.addTab(gBrowser, "about:blank?cw-b", {
        skipAnimation: true,
      });
      const tabB1 = BrowserTestUtils.addTab(gBrowser, "about:blank?cw-b1", {
        skipAnimation: true,
      });
      gBrowser.TreeTabsService.detachTab(tabA);
      gBrowser.TreeTabsService.attachTab(tabA1, tabA);
      gBrowser.TreeTabsService.attachTab(tabA2, tabA1);
      gBrowser.TreeTabsService.setSticky(tabA, true);
      gBrowser.TreeTabsService.detachTab(tabB);
      gBrowser.TreeTabsService.attachTab(tabB1, tabB);

      // Select overlapping ancestor+descendant (A, A1) plus separate root (B).
      gBrowser.selectedTab = tabA;
      gBrowser.addToMultiSelectedTabs(tabA);
      gBrowser.addToMultiSelectedTabs(tabA1);
      gBrowser.addToMultiSelectedTabs(tabB);
      await waitForTreeUpdate();

      const destRect = destTarget.getBoundingClientRect();
      const dropEvent = {
        clientX: destRect.left + destRect.width / 2,
        clientY: destRect.top + destRect.height / 2,
      };
      EventUtils.startDragSession(window, "move");
      let [result, dt] = EventUtils.synthesizeDragOver(
        tabA,
        destTarget,
        null,
        "move",
        window,
        otherWin,
        dropEvent
      );
      is(
        EventUtils.synthesizeDropAfterDragOver(
          result,
          dt,
          destTarget,
          otherWin,
          dropEvent
        ),
        "move",
        "Cross-window multiselect forest drop accepted"
      );

      const findInOther = url =>
        Array.from(otherWin.gBrowser.tabs).find(
          t => t.linkedBrowser?.currentURI?.spec == url
        );
      await waitForTreeCondition(
        () =>
          findInOther("about:blank?cw-a") &&
          findInOther("about:blank?cw-a1") &&
          findInOther("about:blank?cw-a2") &&
          findInOther("about:blank?cw-b") &&
          findInOther("about:blank?cw-b1"),
        "All forest tabs adopted into destination window"
      );
      const newA = findInOther("about:blank?cw-a");
      const newA1 = findInOther("about:blank?cw-a1");
      const newA2 = findInOther("about:blank?cw-a2");
      const newB = findInOther("about:blank?cw-b");
      const newB1 = findInOther("about:blank?cw-b1");
      const otherSvc = otherWin.gBrowser.TreeTabsService;

      is(
        otherSvc.getParent(newA),
        destTarget,
        "First adopted forest root attaches directly under destination target"
      );
      is(
        otherSvc.getParent(newB),
        destTarget,
        "Second adopted forest root attaches directly under destination target"
      );
      is(
        otherSvc.getParent(newA1),
        newA,
        "Adopted subtree A -> A1 preserved across windows"
      );
      is(
        otherSvc.getParent(newA2),
        newA1,
        "Adopted subtree A1 -> A2 preserved across windows"
      );
      is(
        otherSvc.getParent(newB1),
        newB,
        "Adopted subtree B -> B1 preserved across windows"
      );
      ok(
        otherSvc.isSticky(newA),
        "Sticky state survives cross-window tree drag"
      );
    } finally {
      gReduceMotionOverride = reduceMotion;
      otherWin.gReduceMotionOverride = otherReduceMotion;
      await BrowserTestUtils.closeWindow(otherWin);
    }
  }
);

add_task(
  async function test_external_file_and_link_drop_preview_and_slot_insertion() {
    await withTreeDragFixture(async add => {
      const parent = add("ext-parent");
      const child = add("ext-child", parent);

      const tmpFile = Services.dirsvc.get("TmpD", Ci.nsIFile);
      tmpFile.append("waterfox-tree-external-drop.txt");
      tmpFile.createUnique(Ci.nsIFile.NORMAL_FILE_TYPE, 0o600);
      registerCleanupFunction(() => {
        if (tmpFile.exists()) {
          tmpFile.remove(false);
        }
      });
      const expectedFileSpec = Services.io.newFileURI(tmpFile).spec;

      const parentRect = parent.getBoundingClientRect();
      const childRect = child.getBoundingClientRect();

      // 1. Wayland file-manager dragover ("Files" type before files list is populated, copyMove effectAllowed)
      //    over the center of a tab shows the child drop-target outline.
      const hoverDt = new DataTransfer();
      hoverDt.mozSetDataAt("application/x-moz-file", tmpFile, 0);
      hoverDt.effectAllowed = "copyMove";
      const centerEvent = new DragEvent("dragover", {
        bubbles: true,
        cancelable: true,
        clientX: Math.round(parentRect.left + 12),
        clientY: Math.round(parentRect.top + parentRect.height / 2),
        dataTransfer: hoverDt,
      });
      gBrowser.tabContainer.dispatchEvent(centerEvent);
      ok(centerEvent.defaultPrevented, "External file dragover is accepted");
      is(
        hoverDt.dropEffect,
        "copy",
        "copyMove file-manager drag negotiates a compatible copy dropEffect"
      );
      is(
        parent.dataset.treeDropTarget,
        "child",
        "Hovering a tab body during an external file drag outlines the target tab"
      );

      // 2. Edge-gap dragover between parent and child shows the indented drop-slot highlight.
      const slotEvent = new DragEvent("dragover", {
        bubbles: true,
        cancelable: true,
        clientX: Math.round(childRect.left + 12),
        clientY: Math.round(childRect.top + 2),
        dataTransfer: hoverDt,
      });
      gBrowser.tabContainer.dispatchEvent(slotEvent);
      is(
        parent.dataset.treeDropPosition,
        "after",
        "External file dragover on an edge gap highlights the exact insertion slot"
      );
      is(
        parent.style.getPropertyValue("--tree-drop-level"),
        "1",
        "External file drop-slot indicator is indented to the target tree depth"
      );

      // 3. Dropping the local file at that slot opens file:// directly at the previewed tree position.
      const dropEvent = new DragEvent("drop", {
        bubbles: true,
        cancelable: true,
        clientX: Math.round(childRect.left + 12),
        clientY: Math.round(childRect.top + 2),
        dataTransfer: hoverDt,
      });
      gBrowser.tabContainer.dispatchEvent(dropEvent);

      await waitForTreeCondition(
        () =>
          Array.from(gBrowser.tabs).some(
            t => t.linkedBrowser?.currentURI?.spec == expectedFileSpec
          ),
        "Dropped local file opened in a new tab"
      );
      const droppedTab = Array.from(gBrowser.tabs).find(
        t => t.linkedBrowser?.currentURI?.spec == expectedFileSpec
      );
      is(
        gBrowser.TreeTabsService.getParent(droppedTab),
        parent,
        "File dropped into a child slot attaches under the previewed parent"
      );
      Assert.deepEqual(
        gBrowser.TreeTabsService.getChildren(parent),
        [droppedTab, child],
        "Dropped file tab is placed at the exact previewed child slot"
      );
      ok(
        !parent.hasAttribute("data-tree-drop-position") &&
          !parent.hasAttribute("data-tree-drop-target"),
        "External drop clears all tree drop indicators"
      );
    });
  }
);
