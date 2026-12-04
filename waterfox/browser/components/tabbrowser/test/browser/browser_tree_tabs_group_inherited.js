/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

add_task(async function test_inherited_group_membership_badge() {
  await enableTreeTabs();
  const win = await BrowserTestUtils.openNewBrowserWindow();
  try {
    const root = BrowserTestUtils.addTab(win.gBrowser, "https://example.com/");
    const group = win.gBrowser.addTabGroup([root], {
      color: "blue",
      label: "Origin Group",
    });
    await BrowserTestUtils.waitForCondition(
      () => root.hasAttribute("data-tree-level"),
      "Root tab projected in tree strip"
    );
    ok(
      !root.hasAttribute("data-group-inherited"),
      "Explicitly grouped founding tab is not marked inherited"
    );

    const child = BrowserTestUtils.addTab(
      win.gBrowser,
      "https://example.com/child",
      { openerTab: root }
    );
    await BrowserTestUtils.waitForCondition(
      () => child.group === group && child.getAttribute("data-group-inherited") === "true",
      "Child tab opened from grouped opener is marked as group-inherited"
    );

    win.gBrowser.ungroupTab(child);
    await BrowserTestUtils.waitForCondition(
      () => !child.group && !child.hasAttribute("data-group-inherited"),
      "Ungrouping clears inherited group marker"
    );

    group.addTabs([child]);
    await BrowserTestUtils.waitForCondition(
      () => child.group === group,
      "Child tab manually added back to group"
    );
    ok(
      !child.hasAttribute("data-group-inherited"),
      "Manual group assignment does not resurrect stale inherited marker"
    );
  } finally {
    await BrowserTestUtils.closeWindow(win);
    await disableTreeTabs();
  }
});
