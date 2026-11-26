/* Any copyright is dedicated to the Public Domain.
 * https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

async function stickyRepaint() {
  await new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))
  );
}

add_task(async function test_sticky_edges_preserve_native_tree_rows() {
  await enableTreeTabs();
  Services.prefs.setIntPref(PREF_TREE_AUTO_ATTACH, 0);
  const service = gBrowser.TreeTabsService;
  const tabs = Array.from({ length: 48 }, () =>
    gBrowser.addTrustedTab("about:blank", { skipAnimation: true })
  );
  const scroller = gBrowser.tabContainer.arrowScrollbox.scrollbox;
  const anchors = [tabs[2], tabs[3], tabs[43], tabs[44]];
  try {
    service.attachTab(tabs[3], tabs[2]);
    for (const tab of anchors) {
      service.setSticky(tab, true);
    }
    await stickyRepaint();
    const order = Array.from(gBrowser.tabs);
    for (const position of [
      0,
      scroller.scrollTopMax / 2,
      scroller.scrollTopMax,
    ]) {
      scroller.scrollTo({ top: position, behavior: "instant" });
      await stickyRepaint();
      const port = scroller.getBoundingClientRect();
      const rects = anchors.map(tab => tab.getBoundingClientRect());
      for (let index = 0; index < rects.length; index++) {
        const rect = rects[index];
        ok(rect.top >= port.top - 1, "Sticky row remains below the top edge");
        ok(
          rect.bottom <= port.bottom + 1,
          "Sticky row remains above the bottom edge"
        );
        is(
          document
            .elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
            ?.closest(".tabbrowser-tab"),
          anchors[index],
          "The native sticky tab receives pointer input above scrolled content"
        );
        if (index) {
          ok(
            rect.top >= rects[index - 1].bottom - 1,
            "Sticky rows never overlap"
          );
        }
        ok(!anchors[index].pinned, "Sticking does not pin a native tab");
      }
      is(
        service.getParent(tabs[3]),
        tabs[2],
        "Scrolling preserves tree ancestry"
      );
      Assert.deepEqual(
        Array.from(gBrowser.tabs),
        order,
        "Scrolling preserves strip order"
      );
    }
    service.collapseSubtree(tabs[2]);
    await stickyRepaint();
    ok(isTreeHidden(tabs[3]), "Manually sticky children respect tree collapse");
    ok(
      !tabs[3].hasAttribute("data-tree-sticky"),
      "Hidden descendants reserve no edge space"
    );
    service.expandSubtree(tabs[2]);
    await stickyRepaint();
    ok(
      tabs[3].hasAttribute("data-tree-sticky"),
      "Expansion restores the sticky child"
    );

    gBrowser.pinTab(tabs[43]);
    await stickyRepaint();
    ok(
      !tabs[43].hasAttribute("data-tree-sticky"),
      "Pinned tabs reserve no edge space"
    );
    gBrowser.unpinTab(tabs[43]);
    await stickyRepaint();
    ok(
      tabs[43].hasAttribute("data-tree-sticky"),
      "Unpinning restores sticky state"
    );

    Services.prefs.setBoolPref(PREF_VERTICAL_TABS, false);
    await waitForTreeCondition(
      () => !gBrowser.tabContainer.verticalMode,
      "Horizontal tabs"
    );
    await stickyRepaint();
    ok(
      anchors.every(tab => !tab.hasAttribute("data-tree-sticky")),
      "Horizontal tabs clear edge layout"
    );
    ok(
      anchors.every(tab => service.isSticky(tab)),
      "Horizontal mode retains manual sticky choices"
    );
    await ensureVerticalTabs();
    await stickyRepaint();
    ok(
      anchors.every(tab => tab.hasAttribute("data-tree-sticky")),
      "Returning to vertical restores anchors"
    );
  } finally {
    for (const tab of tabs) {
      if (tab.isConnected) {
        BrowserTestUtils.removeTab(tab);
      }
    }
  }
});

add_task(async function test_sticky_context_selection_and_persistence() {
  await enableTreeTabs();
  Services.prefs.setIntPref(PREF_TREE_AUTO_ATTACH, 0);
  const service = gBrowser.TreeTabsService;
  const { TreeTabsStore } = ChromeUtils.importESModule(
    "resource:///modules/TreeTabsStore.sys.mjs"
  );
  const parent = gBrowser.addTrustedTab("about:blank", { skipAnimation: true });
  const child = gBrowser.addTrustedTab("about:blank", { skipAnimation: true });
  try {
    service.attachTab(child, parent);
    gBrowser.selectedTab = parent;
    gBrowser.addToMultiSelectedTabs(parent);
    gBrowser.addToMultiSelectedTabs(child);
    await openTabContextMenu(parent);
    const item = document.getElementById("context_toggleSticky");
    ok(!item.hidden, "Stick to Edges appears in the native tree context menu");
    is(
      item.getAttribute("data-l10n-id"),
      "waterfox-tab-context-stick-selected-to-edges",
      "Menu addresses selected tabs"
    );
    item.doCommand();
    await closeTabContextMenu();
    ok(
      service.isSticky(parent) && service.isSticky(child),
      "Both selected ancestor and descendant become sticky"
    );
    is(
      service.getParent(child),
      parent,
      "The menu command preserves hierarchy"
    );
    ok(
      TreeTabsStore.loadTabState(child).specialStates.includes("sticky"),
      "The command persists the legacy-compatible sticky state immediately"
    );
    await openTabContextMenu(parent);
    is(
      item.getAttribute("data-l10n-id"),
      "waterfox-tab-context-unstick-selected-from-edges",
      "Sticky selection offers Unstick"
    );
    item.doCommand();
    await closeTabContextMenu();
    ok(
      !service.isSticky(parent) && !service.isSticky(child),
      "Unstick clears both selected tabs"
    );
    ok(
      !TreeTabsStore.loadTabState(child).specialStates.includes("sticky"),
      "Unstick persists removal"
    );
  } finally {
    await closeTabContextMenu();
    gBrowser.clearMultiSelectedTabs();
    BrowserTestUtils.removeTab(child);
    BrowserTestUtils.removeTab(parent);
  }
});

add_task(async function test_sticky_duplicate_and_window_adoption() {
  await enableTreeTabs();
  Services.prefs.setIntPref(PREF_TREE_AUTO_ATTACH, 0);
  const service = gBrowser.TreeTabsService;
  const { TreeTabsStore } = ChromeUtils.importESModule(
    "resource:///modules/TreeTabsStore.sys.mjs"
  );
  const source = gBrowser.addTrustedTab("about:blank", { skipAnimation: true });
  let duplicate;
  let destination;
  try {
    service.setSticky(source, true);
    TreeTabsStore.saveTabState(source);
    duplicate = gBrowser.duplicateTab(source);
    await waitForTreeCondition(
      () => service.isSticky(duplicate),
      "Duplicate restores sticky metadata"
    );
    ok(service.isSticky(source), "Duplicating retains the source anchor");
    destination = await BrowserTestUtils.openNewBrowserWindow();
    const adopted = destination.gBrowser.adoptTab(duplicate, {
      tabIndex: 1,
      selectTab: true,
    });
    ok(adopted, "A native tab adoption succeeds");
    ok(
      service.isSticky(adopted),
      "Window adoption carries sticky state with the browser"
    );
    await waitForTreeCondition(
      () => adopted.hasAttribute("data-tree-sticky"),
      "Destination projects the adopted anchor"
    );
    TreeTabsStore.saveTabState(adopted);
    ok(
      TreeTabsStore.loadTabState(adopted).specialStates.includes("sticky"),
      "The destination persists the adopted sticky state"
    );
  } finally {
    if (destination) await BrowserTestUtils.closeWindow(destination);
    if (duplicate?.isConnected) BrowserTestUtils.removeTab(duplicate);
    if (source.isConnected) BrowserTestUtils.removeTab(source);
  }
});

add_task(async function test_sticky_groups_split_views_and_small_viewports() {
  await enableTreeTabs();
  Services.prefs.setIntPref(PREF_TREE_AUTO_ATTACH, 0);
  const service = gBrowser.TreeTabsService;
  const tabs = Array.from({ length: 36 }, () =>
    gBrowser.addTrustedTab("about:blank", { skipAnimation: true })
  );
  const group = gBrowser.addTabGroup([tabs[1], tabs[2]], {
    label: "Sticky group",
  });
  const split = gBrowser.addTabSplitView([tabs[30], tabs[31]]);
  const scroller = gBrowser.tabContainer.arrowScrollbox.scrollbox;
  const oldDir = document.documentElement.getAttribute("dir");
  try {
    gBrowser.selectedTab = tabs[15];
    service.setSticky(tabs[1], true);
    service.setSticky(tabs[31], true);
    await stickyRepaint();
    for (const dir of ["ltr", "rtl"]) {
      document.documentElement.setAttribute("dir", dir);
      scroller.scrollTo({
        top: scroller.scrollTopMax / 2,
        behavior: "instant",
      });
      await stickyRepaint();
      const port = scroller.getBoundingClientRect();
      for (const row of [tabs[1], split]) {
        const rect = row.getBoundingClientRect();
        ok(
          rect.top >= port.top - 1 && rect.bottom <= port.bottom + 1,
          `${dir}: grouped and split rows remain accessible`
        );
      }
      is(tabs[1].group, group, "Sticking retains the native group");
      is(tabs[31].splitview, split, "Sticking retains both split panes");
      ok(
        !tabs[31].hasAttribute("data-tree-sticky"),
        "The split wrapper occupies one sticky row"
      );
    }
    group.collapsed = true;
    await stickyRepaint();
    ok(
      !tabs[1].hasAttribute("data-tree-sticky"),
      "Collapsed native groups reserve no sticky space"
    );
    group.collapsed = false;
    await stickyRepaint();
    ok(
      tabs[1].hasAttribute("data-tree-sticky"),
      "Expanding the native group restores the anchor"
    );

    await SpecialPowers.pushPrefEnv({
      set: [["browser.tabs.verticalTabs.tree.sticky.activeTab", true]],
    });
    try {
      scroller.scrollTo({ top: scroller.scrollTopMax, behavior: "instant" });
      await stickyRepaint();
      ok(
        tabs[15].hasAttribute("data-tree-sticky"),
        "The active-tab preference also sticks to viewport edges"
      );
      ok(
        !service.isSticky(tabs[15]),
        "Automatic active-tab sticking is not persisted as a manual choice"
      );
    } finally {
      await SpecialPowers.popPrefEnv();
    }

    for (const tab of tabs) service.setSticky(tab, true);
    await stickyRepaint();
    const stuck = () =>
      Array.from(document.querySelectorAll("[data-tree-sticky]"));
    ok(
      stuck().length > 0 && stuck().length < tabs.length - 1,
      "Too many anchors leave ordinary scroll space"
    );
    scroller.scrollTo({ top: scroller.scrollTopMax, behavior: "instant" });
    await stickyRepaint();
    const port = scroller.getBoundingClientRect();
    const height = stuck().reduce(
      (total, row) => total + row.getBoundingClientRect().height,
      0
    );
    ok(height < port.height, "Sticky rows never consume the entire viewport");
  } finally {
    if (oldDir === null) document.documentElement.removeAttribute("dir");
    else document.documentElement.setAttribute("dir", oldDir);
    if (split.isConnected) split.unsplitTabs("menu_separate");
    group.collapsed = false;
    for (const tab of tabs.toReversed()) {
      if (tab.isConnected) BrowserTestUtils.removeTab(tab);
    }
  }
});

add_task(
  async function test_sticky_visual_distinction_edge_state_and_scroll_padding() {
    await enableTreeTabs();
    Services.prefs.setIntPref(PREF_TREE_AUTO_ATTACH, 0);
    const service = gBrowser.TreeTabsService;
    const tabs = Array.from({ length: 36 }, () =>
      gBrowser.addTrustedTab("about:blank", { skipAnimation: true })
    );
    const scroller = gBrowser.tabContainer.arrowScrollbox.scrollbox;
    const topSticky = tabs[2];
    const topStickyChild = tabs[3];
    const ordinary = tabs[5];
    const activeAutoSticky = tabs[18];
    const bottomStickyFirst = tabs[32];
    const bottomSticky = tabs[33];
    const oldDir = document.documentElement.getAttribute("dir");
    await SpecialPowers.pushPrefEnv({
      set: [["browser.tabs.verticalTabs.tree.sticky.activeTab", true]],
    });
    try {
      service.attachTab(topStickyChild, topSticky);
      gBrowser.selectedTab = activeAutoSticky;
      service.setSticky(topSticky, true);
      service.setSticky(topStickyChild, true);
      service.setSticky(bottomStickyFirst, true);
      service.setSticky(bottomSticky, true);
      await stickyRepaint();

      ok(
        topSticky.hasAttribute("data-tree-user-sticky"),
        "Manually stuck tab carries the user-sticky visual attribute"
      );
      ok(
        !ordinary.hasAttribute("data-tree-user-sticky"),
        "Ordinary tab does not carry the user-sticky visual attribute"
      );
      ok(
        !activeAutoSticky.hasAttribute("data-tree-user-sticky"),
        "Automatically stuck active tab is visually distinct from manual user-sticky tabs"
      );
      const stickyBg = getComputedStyle(
        topSticky.querySelector(".tab-background")
      );
      const ordinaryBg = getComputedStyle(
        ordinary.querySelector(".tab-background")
      );
      ok(
        parseFloat(stickyBg.outlineWidth) >= 1 &&
          stickyBg.outlineColor != ordinaryBg.outlineColor &&
          stickyBg.backgroundColor != ordinaryBg.backgroundColor,
        "User-sticky tab renders a distinct accent outline and surface tint compared to ordinary tabs"
      );
      is(
        stickyBg.borderInlineStartWidth,
        ordinaryBg.borderInlineStartWidth,
        "Sticking a tab does not alter border-box width or shift pill geometry"
      );

      const pinAfter = getComputedStyle(
        topSticky.querySelector(".tab-content"),
        "::after"
      );
      ok(
        pinAfter.maskImage.includes("pin-12.svg"),
        "Pin indicator uses a CSS mask so it follows currentColor across light and dark themes"
      );
      gBrowser.selectedTab = topSticky;
      await stickyRepaint();
      const stickyCloseEnd = topSticky
        .querySelector(".tab-close-button")
        .getBoundingClientRect().right;
      gBrowser.selectedTab = ordinary;
      await stickyRepaint();
      const ordinaryCloseEnd = ordinary
        .querySelector(".tab-close-button")
        .getBoundingClientRect().right;
      ok(
        Math.abs(stickyCloseEnd - ordinaryCloseEnd) <= 0.5,
        "Pin indicator sits before the close button so close targets remain column-aligned"
      );
      gBrowser.selectedTab = activeAutoSticky;
      await stickyRepaint();

      const childRowStyle = getComputedStyle(topStickyChild);
      const childBackdrop = getComputedStyle(topStickyChild, "::before");
      is(
        childRowStyle.overflow,
        "visible",
        "Sticky row unclips its full-strip backdrop across the tree indentation gutter"
      );
      ok(
        childBackdrop.backgroundImage != "none" &&
          parseFloat(childBackdrop.insetInlineStart) < 0,
        "Indented sticky row paints an opaque backdrop extending across its leading indent gutter"
      );

      for (const dir of ["ltr", "rtl"]) {
        document.documentElement.setAttribute("dir", dir);
        scroller.scrollTo({
          top: scroller.scrollTopMax / 2,
          behavior: "instant",
        });
        await stickyRepaint();
        ok(
          scroller.scrollWidth <= scroller.clientWidth + 1,
          `${dir}: full-strip sticky backdrop introduces no horizontal overflow`
        );
      }
      if (oldDir === null) document.documentElement.removeAttribute("dir");
      else document.documentElement.setAttribute("dir", oldDir);
      await stickyRepaint();

      is(
        topSticky.getAttribute("data-tree-stuck"),
        "top",
        "Scrolled-past upper sticky parent reports top stuck state"
      );
      is(
        topStickyChild.getAttribute("data-tree-stuck"),
        "top",
        "Scrolled-past upper sticky child reports top stuck state"
      );
      ok(
        !topSticky.hasAttribute("data-tree-stuck-edge"),
        "Interior row in a top sticky stack suppresses internal divider shadows"
      );
      is(
        topStickyChild.getAttribute("data-tree-stuck-edge"),
        "top",
        "Boundary row of a top sticky stack carries the viewport-facing edge divider"
      );
      is(
        bottomStickyFirst.getAttribute("data-tree-stuck"),
        "bottom",
        "Scrolled-above lower sticky row reports bottom stuck state"
      );
      is(
        bottomSticky.getAttribute("data-tree-stuck"),
        "bottom",
        "Scrolled-above lower sticky row reports bottom stuck state"
      );
      is(
        bottomStickyFirst.getAttribute("data-tree-stuck-edge"),
        "bottom",
        "Boundary row of a bottom sticky stack carries the viewport-facing edge divider"
      );
      ok(
        !bottomSticky.hasAttribute("data-tree-stuck-edge"),
        "Interior row in a bottom sticky stack suppresses internal divider shadows"
      );
      const scrollerStyle = getComputedStyle(scroller);
      ok(
        parseFloat(scrollerStyle.scrollPaddingTop) > 0 &&
          parseFloat(scrollerStyle.scrollPaddingBottom) > 0,
        "Scroll container reserves top and bottom scroll-padding for sticky stacks"
      );

      scroller.scrollTo({ top: 0, behavior: "instant" });
      await stickyRepaint();
      ok(
        !topSticky.hasAttribute("data-tree-stuck") &&
          !topStickyChild.hasAttribute("data-tree-stuck-edge"),
        "Sticky stack at its natural position clears stuck and edge-divider states"
      );
      is(
        bottomSticky.getAttribute("data-tree-stuck"),
        "bottom",
        "Bottom sticky row remains stuck while scrolled to the top"
      );
      is(
        activeAutoSticky.getAttribute("data-tree-stuck-edge"),
        "bottom",
        "Topmost row of the bottom sticky stack (including auto-sticky active tab) carries the bottom boundary divider"
      );
      ok(
        !bottomStickyFirst.hasAttribute("data-tree-stuck-edge") &&
          !bottomSticky.hasAttribute("data-tree-stuck-edge"),
        "Lower rows inside the bottom sticky stack suppress duplicate internal dividers"
      );
    } finally {
      if (oldDir === null) document.documentElement.removeAttribute("dir");
      else document.documentElement.setAttribute("dir", oldDir);
      await SpecialPowers.popPrefEnv();
      for (const tab of tabs.toReversed()) {
        if (tab.isConnected) BrowserTestUtils.removeTab(tab);
      }
    }
  }
);
