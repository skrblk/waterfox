/* Any copyright is dedicated to the Public Domain.
 * https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

add_task(async function test_per_trigger_attachment_flags() {
  await enableTreeTabs();
  const service = gBrowser.TreeTabsService;
  const created = [];
  const track = tab => {
    if (tab) {
      created.push(tab);
    }
    return tab;
  };

  try {
    const parent = track(
      gBrowser.addTrustedTab("https://example.com/parent", {
        skipAnimation: true,
      })
    );
    service.detachTab(parent);
    const existingChild = track(
      gBrowser.addTrustedTab("https://example.com/existing", {
        skipAnimation: true,
      })
    );
    service.attachTab(existingChild, parent);
    const trailing = track(
      gBrowser.addTrustedTab("https://other.example/trailing", {
        skipAnimation: true,
      })
    );
    service.detachTab(trailing);
    gBrowser.selectedTab = parent;

    // 1. contextNewTab = 1 (first child) while newTabCommand stays default (root).
    Services.prefs.setIntPref(
      "browser.tabs.verticalTabs.tree.autoAttach.contextNewTab",
      1
    );
    gBrowser.addAdjacentNewTab(parent);
    await waitForTreeCondition(
      () => service.getChildren(parent).length === 2,
      "Context New Tab attaches as first child"
    );
    const ctxTab = track(service.getChildren(parent)[0]);
    is(
      service.getParent(ctxTab),
      parent,
      "Context New Tab becomes child of target tab"
    );
    is(
      service.getChildren(parent)[0],
      ctxTab,
      "Context New Tab is inserted as FIRST child"
    );
    is(
      ctxTab._tPos,
      parent._tPos + 1,
      "Context New Tab sits directly below parent in the strip"
    );

    // 2. sameSiteOrphan = 0 disables hardcoded same-host nesting.
    gBrowser.selectedTab = parent;
    Services.prefs.setIntPref(
      "browser.tabs.verticalTabs.tree.autoAttach.sameSiteOrphan",
      0
    );
    const sameSiteOrphan = track(
      gBrowser.addTrustedTab("https://example.com/orphan", {
        skipAnimation: true,
      })
    );
    is(
      service.getParent(sameSiteOrphan),
      null,
      "sameSiteOrphan = 0 keeps same-host openerless tab as root"
    );

    // 3. other = 5 (next root) places openerless browser UI tabs right after
    // the current tree instead of at the end of the strip.
    gBrowser.selectedTab = existingChild;
    Services.prefs.setIntPref(
      "browser.tabs.verticalTabs.tree.autoAttach.other",
      5
    );
    const uiTab = track(
      gBrowser.addTrustedTab("about:addons", { skipAnimation: true })
    );
    is(
      service.getParent(uiTab),
      null,
      "other = 5 keeps browser UI tab as an independent root"
    );
    Assert.less(
      uiTab._tPos,
      trailing._tPos,
      "other = 5 places the new root right after the current tree, before trailing tabs"
    );

    // 4. duplicated = 1 (first child) attaches duplicate as first child.
    Services.prefs.setIntPref(
      "browser.tabs.verticalTabs.tree.autoAttach.duplicated",
      1
    );
    const dupTab = track(gBrowser.duplicateTab(parent));
    await waitForTreeCondition(
      () => service.getParent(dupTab) == parent,
      "Waiting for duplicated tab to attach as first child"
    );
    is(
      service.getChildren(parent)[0],
      dupTab,
      "duplicated = 1 places duplicate as first child"
    );
  } finally {
    for (const pref of [
      "browser.tabs.verticalTabs.tree.autoAttach.contextNewTab",
      "browser.tabs.verticalTabs.tree.autoAttach.sameSiteOrphan",
      "browser.tabs.verticalTabs.tree.autoAttach.other",
      "browser.tabs.verticalTabs.tree.autoAttach.duplicated",
    ]) {
      Services.prefs.clearUserPref(pref);
    }
    for (const tab of created.reverse()) {
      if (tab.isConnected) {
        BrowserTestUtils.removeTab(tab);
      }
    }
  }
});

add_task(
  async function test_group_tab_temporary_default_and_collapsed_close_override() {
    await enableTreeTabs();
    const service = gBrowser.TreeTabsService;
    const { TreeTabsGroups } = ChromeUtils.importESModule(
      "resource:///modules/TreeTabsGroups.sys.mjs"
    );
    const created = [];
    try {
      // 1. groupTab.temporaryByDefault = false makes auto-created group tabs permanent.
      Services.prefs.setBoolPref(
        "browser.tabs.verticalTabs.tree.groupTab.temporaryByDefault",
        false
      );
      const a = gBrowser.addTrustedTab("about:blank?gt-a", {
        skipAnimation: true,
      });
      const b = gBrowser.addTrustedTab("about:blank?gt-b", {
        skipAnimation: true,
      });
      created.push(a, b);
      service.detachTab(a);
      service.detachTab(b);
      const groupTab = TreeTabsGroups.groupTabs(window, [a, b], {
        title: "Permanent Group",
        temporaryAggressive: true,
      });
      created.push(groupTab);
      is(
        TreeTabsGroups.getTemporaryState(groupTab),
        0,
        "groupTab.temporaryByDefault = false prevents temporary/auto-dissolve flags"
      );

      // 2. closeParentBehavior.collapsed = 1 promotes children instead of closing subtree.
      Services.prefs.setIntPref(
        "browser.tabs.verticalTabs.tree.closeParentBehavior.collapsed",
        1
      );
      const p = gBrowser.addTrustedTab("about:blank?cp-parent", {
        skipAnimation: true,
      });
      const c = gBrowser.addTrustedTab("about:blank?cp-child", {
        skipAnimation: true,
      });
      created.push(p, c);
      service.detachTab(p);
      service.attachTab(c, p);
      service.collapseSubtree(p);
      await waitForTreeCondition(
        () => service.isCollapsed(p),
        "Parent collapsed"
      );
      gBrowser.removeTab(p, { isUserTriggered: true });
      await waitForTreeCondition(
        () => !p.isConnected,
        "Collapsed parent closed"
      );
      ok(
        c.isConnected,
        "closeParentBehavior.collapsed = 1 kept collapsed child alive instead of closing whole subtree"
      );
      is(
        service.getParent(c),
        null,
        "Surviving child was promoted to root"
      );
    } finally {
      Services.prefs.clearUserPref(
        "browser.tabs.verticalTabs.tree.groupTab.temporaryByDefault"
      );
      Services.prefs.clearUserPref(
        "browser.tabs.verticalTabs.tree.closeParentBehavior.collapsed"
      );
      for (const tab of created.reverse()) {
        if (tab?.isConnected) {
          BrowserTestUtils.removeTab(tab);
        }
      }
    }
  }
);

add_task(async function test_disable_switch_to_tab_reuse_flag() {
  const created = [];
  try {
    const existing = gBrowser.addTrustedTab("about:preferences", {
      skipAnimation: true,
    });
    created.push(existing);
    await BrowserTestUtils.browserLoaded(
      existing.linkedBrowser,
      false,
      "about:preferences"
    );
    const other = gBrowser.addTrustedTab("data:text/html,stay-here", {
      skipAnimation: true,
    });
    created.push(other);
    await BrowserTestUtils.browserLoaded(other.linkedBrowser);
    gBrowser.selectedTab = other;

    // Mode 0 (default): switches to existing about:preferences tab.
    Services.prefs.setIntPref("browser.tabs.disableSwitchToTab", 0);
    const countBefore0 = gBrowser.tabs.length;
    const switched0 = switchToTabHavingURI("about:preferences", true);
    ok(switched0, "Mode 0 switches to existing about:preferences tab");
    is(
      gBrowser.selectedTab,
      existing,
      "Mode 0 focuses the existing about:preferences tab"
    );
    is(gBrowser.tabs.length, countBefore0, "Mode 0 does not open a duplicate");

    // Mode 1: disables reuse for about: and moz-extension: pages.
    gBrowser.selectedTab = other;
    Services.prefs.setIntPref("browser.tabs.disableSwitchToTab", 1);
    const countBefore1 = gBrowser.tabs.length;
    const switched1 = switchToTabHavingURI("about:preferences", true);
    ok(!switched1, "Mode 1 refuses to jump to existing about:preferences tab");
    is(
      gBrowser.tabs.length,
      countBefore1 + 1,
      "Mode 1 opens a fresh about:preferences tab instead"
    );
    created.push(gBrowser.selectedTab);
    isnot(
      gBrowser.selectedTab,
      existing,
      "Mode 1 selects the newly opened about:preferences tab"
    );
  } finally {
    Services.prefs.clearUserPref("browser.tabs.disableSwitchToTab");
    for (const tab of created.reverse()) {
      if (tab?.isConnected) {
        BrowserTestUtils.removeTab(tab);
      }
    }
  }
});
