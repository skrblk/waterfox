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
    const ordinary = tabs[4];
    const activeAutoSticky = tabs[18];
    const bottomSticky = tabs[33];
    await SpecialPowers.pushPrefEnv({
      set: [["browser.tabs.verticalTabs.tree.sticky.activeTab", true]],
    });
    try {
      gBrowser.selectedTab = activeAutoSticky;
      service.setSticky(topSticky, true);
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
        parseFloat(stickyBg.borderLeftWidth) >= 2 &&
          stickyBg.borderLeftColor != ordinaryBg.borderLeftColor,
        "User-sticky tab renders a distinct accent border compared to ordinary tabs"
      );

      scroller.scrollTo({
        top: scroller.scrollTopMax / 2,
        behavior: "instant",
      });
      await stickyRepaint();
      is(
        topSticky.getAttribute("data-tree-stuck"),
        "top",
        "Scrolled-past upper sticky row reports top stuck state"
      );
      is(
        bottomSticky.getAttribute("data-tree-stuck"),
        "bottom",
        "Scrolled-above lower sticky row reports bottom stuck state"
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
        !topSticky.hasAttribute("data-tree-stuck"),
        "Sticky row at its natural position clears stuck shadow state"
      );
      is(
        bottomSticky.getAttribute("data-tree-stuck"),
        "bottom",
        "Bottom sticky row remains stuck while scrolled to the top"
      );
    } finally {
      await SpecialPowers.popPrefEnv();
      for (const tab of tabs.toReversed()) {
        if (tab.isConnected) BrowserTestUtils.removeTab(tab);
      }
    }
  }
);
