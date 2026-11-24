/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

function groupPropertyTabs(count) {
  return Array.from({ length: count }, (_, index) =>
    gBrowser.addTrustedTab(`about:blank?group-property-${index}`, {
      skipAnimation: true,
      relatedToCurrent: false,
    })
  );
}

function groupPropertyOrder(tabs, expected, message) {
  const actual = Array.from(gBrowser.tabs).filter(tab => tabs.includes(tab));
  is(actual.length, expected.length, `${message}: count`);
  expected.forEach((tab, index) => is(actual[index], tab, `${message}: ${index}`));
}

async function cleanupGroupProperties(originalTabs) {
  gBrowser.tabGroupMenu.close();
  await disableTreeTabs({ strict: false });
  for (const tab of Array.from(gBrowser.tabs).reverse()) {
    if (!originalTabs.has(tab)) {
      await BrowserTestUtils.removeTab(tab);
    }
  }
  clearTreeTestPrefs();
}

add_task(async function test_scattered_members_keep_order_and_tree() {
  const original = new Set(gBrowser.tabs);
  await enableTreeTabs();
  Services.prefs.setIntPref(PREF_TREE_AUTO_ATTACH, 0);
  try {
    const tabs = groupPropertyTabs(6);
    const [parent, child, grandchild, sibling, unrelated, tail] = tabs;
    gBrowser.TreeTabsService.attachTab(child, parent);
    gBrowser.TreeTabsService.attachTab(grandchild, child);
    gBrowser.TreeTabsService.attachTab(sibling, parent);
    const before = Array.from(gBrowser.tabs);
    const group = gBrowser.addTabGroup([parent, grandchild, tail], {
      noncontiguous: true, label: "Scattered", color: "blue", insertBefore: parent,
    });
    groupPropertyOrder(tabs, tabs, "Membership preserves actual strip order");
    is(gBrowser.tabs.length, before.length, "Enumeration does not duplicate members");
    is(group.tabs.length, 3, "One group owns exactly three scattered tabs");
    is(parent.group, group, "Parent is a member");
    is(grandchild.group, group, "Grandchild shares the same native identity");
    is(child.group, null, "Intervening child is not accidentally included");
    is(getTreeParent(child), parent, "Child keeps its tree parent");
    is(getTreeParent(grandchild), child, "Grandchild keeps its tree parent");
    is(getTreeParent(sibling), parent, "Sibling keeps its tree parent");
    is(new Set(gBrowser.tabContainer.dragAndDropElements).size,
      gBrowser.tabContainer.dragAndDropElements.length, "Drag enumeration has no duplicates");
    await BrowserTestUtils.switchTab(gBrowser, unrelated);
    group.collapsed = true;
    ok(!parent.visible && !grandchild.visible && !tail.visible, "Collapse hides every member");
    ok(child.visible && sibling.visible && unrelated.visible, "Collapse leaves nonmembers visible");
    is(getComputedStyle(grandchild).display, "none", "Scattered hidden state affects layout");
    group.collapsed = false;
    ok(parent.visible && grandchild.visible && tail.visible, "Expand reveals members");
    gBrowser.ungroupTab(grandchild);
    is(grandchild.group, null, "Ungroup removes only chosen membership");
    is(getTreeParent(grandchild), child, "Ungroup preserves tree parent");
    groupPropertyOrder(tabs, tabs, "Ungroup preserves strip order");
    group.ungroupTabs();
    await TestUtils.waitForCondition(() => !group.isConnected);
    groupPropertyOrder(tabs, tabs, "Ungroup all preserves strip order");
  } finally {
    await cleanupGroupProperties(original);
  }
});

add_task(async function test_extracting_physical_member_preserves_both_groups() {
  const original = new Set(gBrowser.tabs);
  try {
    const tabs = groupPropertyTabs(5);
    const first = gBrowser.addTabGroup(tabs.slice(0, 3), { insertBefore: tabs[0] });
    const second = gBrowser.addTabGroup([tabs[4]], { noncontiguous: true, insertBefore: tabs[4] });
    second.addTabs([tabs[1]]);
    ok(first.noncontiguous, "The former group is unwrapped to preserve positions");
    is(first.tabs.length, 2, "Former group retains its other two members");
    is(tabs[1].group, second, "Middle tab now belongs to the requested identity");
    is(tabs[0].group, first, "First tab retains original group identity");
    is(tabs[2].group, first, "Third tab retains original group identity");
    groupPropertyOrder(tabs, tabs, "Extracting middle member does not reorder anything");
    second.noncontiguous = false;
    groupPropertyOrder(tabs, [tabs[0], tabs[1], tabs[4], tabs[2], tabs[3]],
      "Turning off scattered mode deliberately gathers members");
    is(tabs[1].closest("tab-group"), second, "Contiguous mode uses native physical group");
    ok(!tabs[1].hasAttribute("data-logical-group"), "Conversion clears logical decoration");
  } finally {
    await cleanupGroupProperties(original);
  }
});

add_task(async function test_strict_group_initial_destination_and_navigation() {
  const original = new Set(gBrowser.tabs);
  try {
    const [opener, other] = groupPropertyTabs(2);
    const group = gBrowser.addTabGroup([opener, other], { insertBefore: opener, strict: true });
    await BrowserTestUtils.switchTab(gBrowser, opener);
    const outside = gBrowser.addTrustedTab("about:blank?strict-out", { openerBrowser: opener.linkedBrowser });
    is(outside.group, null, "Strict group with no rules rejects a new related tab");
    group.allowlist = ["example.com"];
    group.blocklist = ["https://example.com/private/*"];
    const inside = gBrowser.addTrustedTab("about:blank?strict-in", {
      openerBrowser: opener.linkedBrowser, policyURL: "https://example.com/work/one",
    });
    is(inside.group, group, "Allow rule matches the destination, not the source");
    const blocked = gBrowser.addTrustedTab("about:blank?strict-block", {
      openerBrowser: opener.linkedBrowser, policyURL: "https://example.com/private/one",
    });
    is(blocked.group, null, "Block rule wins a matching allow rule");
    const load = BrowserTestUtils.browserLoaded(inside.linkedBrowser, false, "about:blank?later-navigation");
    inside.linkedBrowser.loadURI(Services.io.newURI("about:blank?later-navigation"), {
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
    });
    await load;
    is(inside.group, group, "Later navigation retains group membership");
    group.strict = false;
    const unchanged = gBrowser.addTrustedTab("about:blank?strict-off", { openerBrowser: opener.linkedBrowser });
    is(unchanged.group, group, "Turning restriction off restores inherited membership for non-blocked destinations");
    const stillBlocked = gBrowser.addTrustedTab("about:blank?strict-off-blocked", {
      openerBrowser: opener.linkedBrowser,
      policyURL: "https://sub.example.com/private/two",
    });
    is(stillBlocked.group, null, "Blocklist still excludes matching destinations when strict mode is off");
  } finally {
    await cleanupGroupProperties(original);
  }
});

add_task(async function test_group_properties_panel_and_default_creation() {
  const original = new Set(gBrowser.tabs);
  try {
    const tabs = groupPropertyTabs(5);
    gBrowser.selectedTabs = [tabs[0], tabs[2]];
    const menu = await openTabContextMenu(tabs[0]);
    const newGroup = menu.querySelector("#context_moveTabToNewGroup");
    const command = newGroup.hidden
      ? menu.querySelector("#context_moveTabToGroupNewGroup")
      : newGroup;
    command.click();
    menu.hidePopup();
    await TestUtils.waitForCondition(() => gBrowser.tabGroupMenu.panel.state == "open");
    const group = tabs[0].group;
    is(tabs[2].group, group, "Both selected tabs join the group");
    is(tabs[1].group, null, "The intervening tab stays outside the group");
    groupPropertyOrder(tabs, tabs, "Opening the group editor preserves tab order");
    const control = document.getElementById("group-properties-scattered");
    await TestUtils.waitForCondition(() => !!control.label);
    ok(control.label.includes("positions"), "The property has a visible localized label");
    ok(control.checked, "Keep members in their own positions starts checked");
    const strict = document.getElementById("group-properties-strict");
    strict.checked = true;
    strict.dispatchEvent(new Event("change", { bubbles: true }));
    const allow = document.getElementById("group-properties-allow");
    allow.value = "example.com\n*.example.org";
    document.getElementById("group-properties-apply").click();
    is(group.allowlist.length, 2, "Apply stores valid rules");
    allow.value = "http://foo*bar.example/*";
    document.getElementById("group-properties-apply").click();
    is(group.allowlist.length, 2, "Invalid rule preserves prior policy");
    ok(!document.getElementById("group-properties-error").hidden, "Invalid input has visible feedback");
    document.getElementById("tab-group-editor-button-create").click();
    is(
      gBrowser.tabGroupMenu.panel.state,
      "open",
      "Done keeps the creation panel open while unapplied invalid rules remain"
    );
    allow.value = "example.com\n*.example.org";
    allow.dispatchEvent(new Event("input", { bubbles: true }));
    document.getElementById("tab-group-editor-button-create").click();
    await TestUtils.waitForCondition(() => gBrowser.tabGroupMenu.panel.state == "closed");
    ok(group.noncontiguous && group.strict, "Properties remain enabled after committing creation");
    groupPropertyOrder(tabs, tabs, "Accepting the default leaves members in place");

    const addMenu = await openTabContextMenu(tabs[4]);
    addMenu.querySelector(`#context_moveTabToGroup [tab-group-id="${group.id}"]`).click();
    addMenu.hidePopup();
    is(tabs[4].group, group, "The existing group accepts the new member");
    groupPropertyOrder(tabs, tabs, "Adding to the group leaves every tab in place");
  } finally {
    await cleanupGroupProperties(original);
  }
});

add_task(async function test_scattered_group_restore_preserves_gaps_and_properties() {
  await enableTreeTabs();
  const { SessionStore } = ChromeUtils.importESModule("resource:///modules/sessionstore/SessionStore.sys.mjs");
  const { TreeTabsStore } = ChromeUtils.importESModule("resource:///modules/TreeTabsStore.sys.mjs");
  const win = await BrowserTestUtils.openNewBrowserWindow();
  try {
    const structure = [
      { id: "scattered-parent", parent: null },
      { id: "scattered-child", parent: 0, collapsed: true },
      { id: "scattered-grandchild", parent: 1 },
      { id: "scattered-sibling", parent: 0 },
      { id: "scattered-outside", parent: null },
    ];
    const state = { windows: [{
      selected: 5,
      tabs: structure.map((entry, index) => ({
        entries: [{ url: `about:blank#${entry.id}` }], index: 1,
        ...([0, 2, 3].includes(index) ? { groupId: "scattered-restored" } : {}),
        extData: { "treeTabs:data-persistent-id": JSON.stringify(entry.id) },
      })),
      groups: [{ id: "scattered-restored", name: "Scattered", color: "purple", collapsed: true,
        noncontiguous: true, strict: true, allowlist: ["example.com"], blocklist: ["https://example.com/private/*"] }],
      extData: { "treeTabs:tree-structure": JSON.stringify(structure) },
    }] };
    const restored = BrowserTestUtils.waitForEvent(win, "SSWindowRestored");
    SessionStore.setWindowState(win, JSON.stringify(state), true);
    await restored;
    await TestUtils.waitForCondition(() => !TreeTabsStore.isRestorePending(win));
    const browser = win.gBrowser;
    const tabs = Array.from(browser.tabs);
    is(tabs.length, 5, "Restore keeps all five tab slots");
    tabs.forEach((tab, index) => is(JSON.parse(SessionStore.getTabState(tab)).entries[0].url,
      `about:blank#${structure[index].id}`, `Restored strip position ${index}`));
    const group = tabs[0].group;
    ok(group.noncontiguous && group.strict && group.collapsed, "All three properties restore");
    is(group.allowlist[0], "example.com", "Allow rules restore");
    is(group.blocklist[0], "https://example.com/private/*", "Block rules restore");
    is(tabs[1].group, null, "Restored gap stays outside group");
    is(tabs[2].group, group, "Restored grandchild shares original group identity");
    is(browser.TreeTabsService.getParent(tabs[2]), tabs[1], "Tree parent survives scattered restore");
    ok(browser.TreeTabsService.isCollapsed(tabs[1]), "Tree collapse state restores independently");
    group.collapsed = false;
    ok(!tabs[2].visible, "Expanding the group does not expand its collapsed tree ancestor");
    browser.TreeTabsService.expandSubtree(tabs[1]);
    await TestUtils.waitForCondition(() => tabs[2].visible);
    const saved = SessionStore.getWindowState(win).windows[0];
    ok(saved.groups[0].noncontiguous && saved.groups[0].strict, "Window-state collection preserves properties");
    is(saved.tabs[2].groupId, group.id, "Tab-state collection records scattered membership");
  } finally {
    await BrowserTestUtils.closeWindow(win);
    await disableTreeTabs({ strict: false });
    clearTreeTestPrefs();
  }
});

add_task(async function test_scattered_split_group_move_close_and_pin() {
  const original = new Set(gBrowser.tabs);
  await SpecialPowers.pushPrefEnv({ set: [["browser.tabs.splitView.enabled", true]] });
  try {
    const tabs = groupPropertyTabs(6);
    const split = gBrowser.addTabSplitView([tabs[1], tabs[2]], { insertBefore: tabs[1] });
    const group = gBrowser.addTabGroup([split, tabs[4]], {
      noncontiguous: true, insertBefore: tabs[1], label: "Split members",
    });
    is(split.group, group, "Split wrapper exposes logical group");
    is(group.tabs.length, 3, "Both split panes count as members");
    is(group.tabsAndSplitViews.length, 2, "Split wrapper moves as one item");
    groupPropertyOrder(tabs, tabs, "Grouping leaves split and gaps in place");
    gBrowser.moveTabAfter(group, tabs[5]);
    groupPropertyOrder(tabs, [tabs[0], tabs[3], tabs[5], tabs[1], tabs[2], tabs[4]],
      "Explicit group move moves only its members");
    is(tabs[1].splitview, split, "Group movement retains split panes");
    gBrowser.pinTab(tabs[4]);
    is(tabs[4].group, null, "Pinning removes logical membership");
    ok(group.isConnected && group.tabs.length == 2, "Group survives pinning one member");
    await gBrowser.removeTabGroup(group, { skipPermitUnload: true, animate: false });
    await TestUtils.waitForCondition(() => !group.isConnected);
    ok(gBrowser.tabs.includes(tabs[0]) && gBrowser.tabs.includes(tabs[3]) && gBrowser.tabs.includes(tabs[5]),
      "Closing a group keeps every interleaved nonmember");
    ok(gBrowser.tabs.includes(tabs[4]), "Pinned former member is not closed");
    gBrowser.unpinTab(tabs[4]);
  } finally {
    await cleanupGroupProperties(original);
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function test_opt_out_gathers_group_members() {
  const original = new Set(gBrowser.tabs);
  try {
    const tabs = groupPropertyTabs(5);
    const group = gBrowser.addTabGroup([tabs[0], tabs[2]], { insertBefore: tabs[0], isUserTriggered: true });
    await TestUtils.waitForCondition(() => gBrowser.tabGroupMenu.panel.state == "open");
    const control = document.getElementById("group-properties-scattered");
    control.click();
    groupPropertyOrder(tabs, tabs, "The editor waits for confirmation before gathering members");
    document.getElementById("tab-group-editor-button-create").click();
    await TestUtils.waitForCondition(() => gBrowser.tabGroupMenu.panel.state == "closed");
    ok(!group.noncontiguous && !group.strict, "Unchecking the position option creates a contiguous group");
    group.addTabs([tabs[4]]);
    groupPropertyOrder(tabs, [tabs[0], tabs[2], tabs[4], tabs[1], tabs[3]],
      "Both initial and subsequently added members gather under the header");
    gBrowser.tabGroupMenu.openEditModal(group);
    await TestUtils.waitForCondition(() => gBrowser.tabGroupMenu.panel.state == "open");
    ok(!control.checked, "Reopening the group editor shows the saved opt-out");
  } finally {
    await cleanupGroupProperties(original);
  }
});

add_task(async function test_cancel_contiguous_creation_keeps_tab_order() {
  const original = new Set(gBrowser.tabs);
  try {
    const tabs = groupPropertyTabs(3);
    const group = gBrowser.addTabGroup([tabs[0], tabs[2]], {
      insertBefore: tabs[0], isUserTriggered: true, noncontiguous: false,
    });
    await TestUtils.waitForCondition(() => gBrowser.tabGroupMenu.panel.state == "open");
    const control = document.getElementById("group-properties-scattered");
    ok(!control.checked, "An explicit contiguous request opens unchecked");
    control.click();
    await control.updateComplete;
    control.click();
    document.getElementById("tab-group-editor-button-cancel").click();
    await TestUtils.waitForCondition(() => !group.isConnected);
    groupPropertyOrder(tabs, tabs, "Canceling creation keeps the original tab order");
    ok(tabs.every(tab => !tab.group), "Canceling removes the draft group");
  } finally {
    await cleanupGroupProperties(original);
  }
});

add_task(async function test_contiguous_and_legacy_group_restore() {
  const { SessionStore } = ChromeUtils.importESModule("resource:///modules/sessionstore/SessionStore.sys.mjs");
  const win = await BrowserTestUtils.openNewBrowserWindow();
  try {
    const groups = [
      { id: "saved-contiguous", noncontiguous: false },
      { id: "legacy-contiguous" },
    ];
    const state = {
      selected: 1,
      groups: groups.map(group => ({ name: group.id, color: "blue", collapsed: false, ...group })),
      tabs: groups.flatMap(group => [0, 1].map(index => ({
        entries: [{ url: `about:blank#${group.id}-${index}` }], index: 1, groupId: group.id,
      }))),
    };
    const restored = BrowserTestUtils.waitForEvent(win, "SSWindowRestored");
    SessionStore.setWindowState(win, JSON.stringify({ windows: [state] }), true);
    await restored;
    for (const { id } of groups) {
      const group = win.gBrowser.getTabGroupById(id);
      ok(!group.noncontiguous, `${id} restores contiguous membership`);
      is(group.tabs.length, 2, `${id} restores both members`);
      ok(group.tabs.every(tab => tab.parentElement == group), `${id} retains its native group container`);
    }
  } finally {
    await BrowserTestUtils.closeWindow(win);
  }
});

add_task(async function test_scattered_group_adoption_preserves_internal_forest() {
  const original = new Set(gBrowser.tabs);
  await enableTreeTabs();
  Services.prefs.setIntPref(PREF_TREE_AUTO_ATTACH, 0);
  const target = await BrowserTestUtils.openNewBrowserWindow();
  try {
    const [parent, outsideChild, grandchild, sibling, outside] = groupPropertyTabs(5);
    const tree = gBrowser.TreeTabsService;
    tree.attachTab(outsideChild, parent);
    tree.attachTab(grandchild, outsideChild);
    tree.attachTab(sibling, parent);
    tree.collapseSubtree(parent);
    const group = gBrowser.addTabGroup([parent, grandchild, sibling], {
      insertBefore: parent, noncontiguous: true, strict: true, allowlist: ["example.com"],
    });
    await BrowserTestUtils.switchTab(gBrowser, outside);
    group.collapsed = true;
    const id = group.id;
    const moved = target.gBrowser.adoptTabGroup(group, { tabIndex: target.gBrowser.tabs.length });
    is(moved.id, id, "Adoption preserves one group identity");
    ok(moved.noncontiguous && moved.strict && moved.collapsed, "Adoption preserves group properties");
    is(moved.allowlist[0], "example.com", "Adoption preserves rules");
    is(moved.tabs.length, 3, "Only actual members are adopted");
    const [newParent, newGrandchild, newSibling] = moved.tabs;
    is(tree.getParent(newSibling), newParent, "An internal parent relationship follows the group");
    is(tree.getParent(newGrandchild), null, "A child of a nonmoving parent becomes a root in destination");
    ok(tree.isCollapsed(newParent), "Tree collapse follows its tab");
    ok(gBrowser.tabs.includes(outsideChild) && gBrowser.tabs.includes(outside), "Nonmember descendants stay in source");
    is(tree.getParent(outsideChild), null, "Surviving child is promoted after its parent moves");
  } finally {
    await BrowserTestUtils.closeWindow(target);
    await cleanupGroupProperties(original);
  }
});

add_task(async function test_scattered_close_undo_restores_original_slots() {
  const original = new Set(gBrowser.tabs);
  const { SessionStore } = ChromeUtils.importESModule("resource:///modules/sessionstore/SessionStore.sys.mjs");
  try {
    const tabs = groupPropertyTabs(5);
    for (let index = 0; index < tabs.length; index++) {
      const uri = `data:text/html,<title>Undo member ${index}</title>`;
      const loaded = BrowserTestUtils.browserLoaded(tabs[index].linkedBrowser, false, uri);
      tabs[index].linkedBrowser.loadURI(Services.io.newURI(uri), {
        triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
      });
      await loaded;
    }
    const group = gBrowser.addTabGroup([tabs[0], tabs[2], tabs[4]], {
      insertBefore: tabs[0], noncontiguous: true, strict: true,
      blocklist: ["example.com"], label: "Undo scattered",
    });
    await Promise.all(group.tabs.map(tab => gBrowser.TabStateFlusher.flush(tab.linkedBrowser)));
    const positions = group.tabs.map(tab => tab._tPos);
    const id = group.id;
    await gBrowser.removeTabGroup(group, { skipPermitUnload: true, animate: false });
    await TestUtils.waitForCondition(() => !group.isConnected);
    ok(gBrowser.tabs.includes(tabs[1]) && gBrowser.tabs.includes(tabs[3]), "Close retains the gaps' tabs");
    const restored = SessionStore.undoCloseTabGroup(window, id, window);
    is(restored.tabs.length, 3, "Undo restores exact membership");
    ok(restored.noncontiguous && restored.strict, "Undo restores mode and restriction");
    is(restored.blocklist[0], "example.com", "Undo restores block rules");
    restored.tabs.forEach((tab, index) => is(tab._tPos, positions[index], `Undo restores member slot ${index}`));
    is(gBrowser.tabs[positions[0] + 1], tabs[1], "First nonmember remains between restored members");
    is(gBrowser.tabs[positions[1] + 1], tabs[3], "Second nonmember remains between restored members");
  } finally {
    await cleanupGroupProperties(original);
  }
});

add_task(async function test_window_open_uses_initial_policy_destination() {
  const original = new Set(gBrowser.tabs);
  await SpecialPowers.pushPrefEnv({ set: [["dom.disable_open_during_load", false]] });
  try {
    const [opener] = groupPropertyTabs(1);
    await BrowserTestUtils.switchTab(gBrowser, opener);
    const group = gBrowser.addTabGroup([opener], {
      insertBefore: opener, noncontiguous: true, strict: true, allowlist: ["about:blank"],
    });
    let opened = BrowserTestUtils.waitForNewTab(gBrowser);
    await SpecialPowers.spawn(opener.linkedBrowser, [], () => { content.open("about:blank", "_blank"); });
    const allowed = await opened;
    is(allowed.group, group, "window.open admission receives its initial about:blank destination");
    group.blocklist = ["about:blank"];
    opened = BrowserTestUtils.waitForNewTab(gBrowser);
    await SpecialPowers.spawn(opener.linkedBrowser, [], () => { content.open("about:blank", "_blank"); });
    const blocked = await opened;
    is(blocked.group, null, "window.open block rule overrides its matching allow rule");
  } finally {
    await cleanupGroupProperties(original);
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function test_group_close_does_not_close_unrelated_tree_descendants() {
  const original = new Set(gBrowser.tabs);
  await enableTreeTabs();
  Services.prefs.setIntPref(PREF_TREE_AUTO_ATTACH, 0);
  Services.prefs.setIntPref(PREF_TREE_CLOSE_PARENT_BEHAVIOR, 2);
  try {
    const [parent, outsideChild, groupedGrandchild, outside] = groupPropertyTabs(4);
    const tree = gBrowser.TreeTabsService;
    tree.attachTab(outsideChild, parent);
    tree.attachTab(groupedGrandchild, outsideChild);
    tree.collapseSubtree(parent);
    const group = gBrowser.addTabGroup([parent, groupedGrandchild], {
      insertBefore: parent, noncontiguous: true,
    });
    await BrowserTestUtils.switchTab(gBrowser, outside);
    await gBrowser.removeTabGroup(group, { skipPermitUnload: true, animate: false, isUserTriggered: true });
    await TestUtils.waitForCondition(() => !group.isConnected);
    ok(gBrowser.tabs.includes(outsideChild), "Group close keeps a nonmember descendant even with close-subtree preference");
    ok(gBrowser.tabs.includes(outside), "Unrelated root remains open");
    is(tree.getParent(outsideChild), null, "Surviving nonmember child is promoted");
  } finally {
    await cleanupGroupProperties(original);
  }
});

add_task(
  async function test_group_rules_enter_newline_dirty_dismiss_and_auto_grouping_policy() {
    const original = new Set(gBrowser.tabs);
    await SpecialPowers.pushPrefEnv({
      set: [["browser.tabs.autoGroupNewTabs", true]],
    });
    try {
      const [opener, second] = groupPropertyTabs(2);
      const group = gBrowser.addTabGroup([opener, second], {
        insertBefore: opener,
        strict: true,
        label: "Rules UX",
      });
      gBrowser.tabGroupMenu.openEditModal(group);
      await TestUtils.waitForCondition(
        () => gBrowser.tabGroupMenu.panel.state == "open"
      );
      const allow = document.getElementById("group-properties-allow");
      allow.focus();
      allow.value = "example.com";
      allow.selectionStart = allow.selectionEnd = allow.value.length;
      allow.dispatchEvent(new Event("input", { bubbles: true }));
      EventUtils.synthesizeKey("KEY_Enter", {}, window);
      is(
        gBrowser.tabGroupMenu.panel.state,
        "open",
        "Pressing Enter inside the rule textarea keeps the properties panel open"
      );
      allow.value = "example.com\nexample.org";
      allow.dispatchEvent(new Event("input", { bubbles: true }));
      gBrowser.tabGroupMenu.close();
      await TestUtils.waitForCondition(
        () => gBrowser.tabGroupMenu.panel.state == "closed"
      );
      Assert.deepEqual(
        group.allowlist,
        ["*://example.com/*", "*://example.org/*"],
        "Closing the panel saves valid unapplied rule edits"
      );

      group.blocklist = ["https://example.com/blocked/*"];
      await BrowserTestUtils.switchTab(gBrowser, opener);
      const blockedAuto = gBrowser.addTrustedTab("about:blank?auto-blocked", {
        openerBrowser: opener.linkedBrowser,
        policyURL: "https://example.com/blocked/item",
      });
      await new Promise(resolve => setTimeout(resolve, 50));
      is(
        blockedAuto.group,
        null,
        "Automatic tab grouping respects strict group blocklist rejection"
      );

      group.strict = false;
      gBrowser.tabGroupMenu.openEditModal(group);
      await TestUtils.waitForCondition(
        () => gBrowser.tabGroupMenu.panel.state == "open"
      );
      const block = document.getElementById("group-properties-block");
      block.value = "blocked.example\nabout:robots";
      block.dispatchEvent(new Event("input", { bubbles: true }));
      document.getElementById("group-properties-apply").click();
      gBrowser.tabGroupMenu.close();
      await TestUtils.waitForCondition(
        () => gBrowser.tabGroupMenu.panel.state == "closed"
      );
      ok(!group.strict, "Group remains non-strict");

      await SpecialPowers.pushPrefEnv({
        set: [
          ["browser.tabs.autoGroupNewTabs.delayEnabled", true],
          ["browser.tabs.autoGroupNewTabs.delayMs", 120],
        ],
      });
      try {
        await BrowserTestUtils.switchTab(gBrowser, opener);
        const delayedBlocked = gBrowser.addTrustedTab("about:blank", {
          relatedToCurrent: false,
        });
        const loadedDelayed = BrowserTestUtils.browserLoaded(
          delayedBlocked.linkedBrowser,
          false,
          "about:robots"
        );
        delayedBlocked.linkedBrowser.loadURI(
          Services.io.newURI("about:robots"),
          {
            triggeringPrincipal:
              Services.scriptSecurityManager.getSystemPrincipal(),
          }
        );
        await loadedDelayed;
        const nonStrictBlocked = gBrowser.addTrustedTab(
          "about:blank?nonstrict-blocked",
          {
            openerBrowser: opener.linkedBrowser,
            policyURL: "https://www.blocked.example/video",
          }
        );
        const nonStrictAllowed = gBrowser.addTrustedTab(
          "about:blank?nonstrict-allowed",
          {
            openerBrowser: opener.linkedBrowser,
            policyURL: "https://allowed.example/article",
          }
        );
        await new Promise(resolve => setTimeout(resolve, 180));
        is(
          delayedBlocked.group,
          null,
          "Delayed auto-grouping rejects a blank tab that navigated to a blocked destination"
        );
        is(
          nonStrictBlocked.group,
          null,
          "Non-strict blocklist excludes matching subdomain destinations under auto-grouping"
        );
        is(
          nonStrictAllowed.group,
          group,
          "Non-strict blocklist admits non-matching destinations"
        );
      } finally {
        await SpecialPowers.popPrefEnv();
      }
    } finally {
      await cleanupGroupProperties(original);
      await SpecialPowers.popPrefEnv();
    }
  }
);
