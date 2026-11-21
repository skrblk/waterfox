/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

add_task(async function test_update_all_tabs_single_pass_and_dirty_guarded() {
  await enableTreeTabs();
  const { TreeTabsService } = ChromeUtils.importESModule(
    "resource:///modules/TreeTabsService.sys.mjs"
  );
  const { TreeTabsUI } = ChromeUtils.importESModule(
    "resource:///modules/TreeTabsUI.sys.mjs"
  );
  const controller = TreeTabsUI._controllers.get(window);

  const created = [];
  const makeTab = (slug, attrs = {}) => {
    const tab = BrowserTestUtils.addTab(
      gBrowser,
      `https://example.com/#${slug}`,
      { createLazyBrowser: true, skipAnimation: true }
    );
    tab.label = slug;
    for (const [k, v] of Object.entries(attrs)) {
      tab.setAttribute(k, v);
    }
    created.push(tab);
    return tab;
  };

  try {
    const root = makeTab("perf-root");
    const childA = makeTab("perf-child-a");
    const grandA = makeTab("perf-grand-a", { soundplaying: "true" });
    const childB = makeTab("perf-child-b");
    const grandBMuted = makeTab("perf-grand-b-muted", {
      muted: "true",
      soundplaying: "true",
    });
    const grandBSound = makeTab("perf-grand-b-sound", { soundplaying: "true" });

    TreeTabsService.detachTab(root);
    TreeTabsService.attachTab(childA, root);
    TreeTabsService.attachTab(grandA, childA);
    TreeTabsService.attachTab(childB, root);
    TreeTabsService.attachTab(grandBMuted, childB);
    TreeTabsService.attachTab(grandBSound, childB);
    TreeTabsService.collapseSubtree(childB);

    // 1. Verify _updateAllTabs uses a single tree pass without per-tab getDescendants.
    let getDescendantsCalls = 0;
    const origGetDescendants = TreeTabsService.getDescendants;
    TreeTabsService.getDescendants = function (...args) {
      getDescendantsCalls++;
      return origGetDescendants.apply(this, args);
    };
    try {
      controller._updateAllTabs();
    } finally {
      TreeTabsService.getDescendants = origGetDescendants;
    }

    Assert.equal(
      getDescendantsCalls,
      0,
      "_updateAllTabs projects tree state in one linear pass without per-tab getDescendants calls"
    );
    Assert.equal(
      root.dataset.treeLevel,
      "0",
      "Root receives level 0"
    );
    Assert.equal(
      grandA.dataset.treeLevel,
      "2",
      "Grandchild receives level 2"
    );
    Assert.ok(
      root.hasAttribute("data-tree-has-sound-member"),
      "Root aggregates descendant soundplaying state"
    );
    Assert.ok(
      root.hasAttribute("data-tree-has-muted-member"),
      "Root aggregates descendant muted state"
    );
    Assert.ok(
      childA.hasAttribute("data-tree-has-sound-member"),
      "Expanded parent aggregates soundplaying descendant"
    );
    Assert.ok(
      !childA.hasAttribute("data-tree-has-muted-member"),
      "Expanded parent without muted descendant omits muted indicator"
    );
    Assert.ok(
      childB.hasAttribute("data-tree-has-sound-member") &&
        childB.hasAttribute("data-tree-has-muted-member"),
      "Collapsed parent aggregates both sound and muted descendants"
    );
    Assert.equal(
      childB.querySelector(".tab-content").getAttribute("data-tree-counter"),
      "2",
      "Collapsed parent shows accurate descendant count"
    );
    Assert.equal(
      childB._treeDescendantsTooltip,
      "  perf-grand-b-muted\n  perf-grand-b-sound",
      "Collapsed parent computes accurate indented descendant tooltip"
    );

    // 2. Verify unchanged re-render performs zero redundant DOM attribute/style writes.
    const observedEls = [
      controller._verticalTabsBox,
      ...created,
      ...created.map(t => t.querySelector(".tab-content")).filter(Boolean),
      ...created
        .map(t => t.querySelector(".tab-tree-disclosure"))
        .filter(Boolean),
    ];
    const writes = [];
    const restorers = [];
    for (const el of observedEls) {
      for (const method of ["setAttribute", "removeAttribute", "toggleAttribute"]) {
        const orig = el[method];
        el[method] = function (...args) {
          writes.push(`${el.tagName}:${method}(${args[0]})`);
          return orig.apply(this, args);
        };
        restorers.push(() => {
          el[method] = orig;
        });
      }
      const style = el.style;
      const origSetProp = style.setProperty;
      style.setProperty = function (...args) {
        writes.push(`${el.tagName}:style.setProperty(${args[0]})`);
        return origSetProp.apply(this, args);
      };
      restorers.push(() => {
        style.setProperty = origSetProp;
      });
    }
    try {
      controller._updateAllTabs();
    } finally {
      for (const restore of restorers) {
        restore();
      }
    }

    Assert.equal(
      writes.length,
      0,
      `Unchanged _updateAllTabs performs zero redundant DOM writes (got: ${writes.slice(0, 8).join(", ")})`
    );
  } finally {
    for (const tab of created.reverse()) {
      if (tab?.isConnected && !tab.closing) {
        await BrowserTestUtils.removeTab(tab);
      }
    }
    await disableTreeTabs({ strict: false });
    clearTreeTestPrefs();
  }
});

add_task(async function test_bulk_close_and_move_coalesce_tree_renders() {
  await enableTreeTabs();
  const { TreeTabsService } = ChromeUtils.importESModule(
    "resource:///modules/TreeTabsService.sys.mjs"
  );
  const { TreeTabsUI } = ChromeUtils.importESModule(
    "resource:///modules/TreeTabsUI.sys.mjs"
  );
  const controller = TreeTabsUI._controllers.get(window);

  const created = [];
  const makeTab = slug => {
    const tab = BrowserTestUtils.addTab(
      gBrowser,
      `https://example.com/#${slug}`,
      { createLazyBrowser: true, skipAnimation: true }
    );
    created.push(tab);
    return tab;
  };

  let fullPasses = 0;
  const origUpdateAllTabs = controller._updateAllTabs;
  controller._updateAllTabs = function (...args) {
    if (!this._deferringTreeRender && !this._isWindowRestoring) {
      fullPasses++;
    }
    return origUpdateAllTabs.apply(this, args);
  };

  try {
    // 1. Bulk close of a 4-tab tree branch coalesces to 1 full pass.
    const branchRoot = makeTab("coalesce-root");
    const b1 = makeTab("coalesce-b1");
    const b2 = makeTab("coalesce-b2");
    const b3 = makeTab("coalesce-b3");
    TreeTabsService.detachTab(branchRoot);
    TreeTabsService.attachTab(b1, branchRoot);
    TreeTabsService.attachTab(b2, branchRoot);
    TreeTabsService.attachTab(b3, b2);

    fullPasses = 0;
    controller._closeTrees([branchRoot]);
    Assert.equal(
      fullPasses,
      1,
      "Closing a 4-tab tree branch runs a single coalesced _updateAllTabs pass"
    );

    // 2. Bulk gBrowser.removeTabs of 4 independent tabs coalesces to 1 full pass.
    const bulkTabs = [
      makeTab("bulk-1"),
      makeTab("bulk-2"),
      makeTab("bulk-3"),
      makeTab("bulk-4"),
    ];
    for (const tab of bulkTabs) {
      TreeTabsService.detachTab(tab);
    }
    fullPasses = 0;
    gBrowser.removeTabs(bulkTabs, { animate: false, skipPermitUnload: true });
    Assert.equal(
      fullPasses,
      1,
      "gBrowser.removeTabs on 4 tabs runs a single coalesced _updateAllTabs pass"
    );

    // 3. Bulk gBrowser.moveTabsAfter of 3 tabs coalesces to 1 full pass.
    const anchor = makeTab("move-anchor");
    const moveTabs = [
      makeTab("move-1"),
      makeTab("move-2"),
      makeTab("move-3"),
    ];
    for (const tab of [anchor, ...moveTabs]) {
      TreeTabsService.detachTab(tab);
    }
    fullPasses = 0;
    gBrowser.moveTabsAfter(moveTabs, anchor);
    Assert.equal(
      fullPasses,
      1,
      "gBrowser.moveTabsAfter on 3 tabs runs a single coalesced _updateAllTabs pass"
    );

    // 4. Single tab close runs 1 pass instead of 2 (TabClose + onTabClosed).
    const singleTab = makeTab("single-close");
    TreeTabsService.detachTab(singleTab);
    fullPasses = 0;
    gBrowser.removeTab(singleTab, { animate: false, skipPermitUnload: true });
    Assert.equal(
      fullPasses,
      1,
      "Closing a single tab runs one coalesced _updateAllTabs pass instead of two"
    );
  } finally {
    controller._updateAllTabs = origUpdateAllTabs;
    for (const tab of created.reverse()) {
      if (tab?.isConnected && !tab.closing) {
        await BrowserTestUtils.removeTab(tab);
      }
    }
    await disableTreeTabs({ strict: false });
    clearTreeTestPrefs();
  }
});
