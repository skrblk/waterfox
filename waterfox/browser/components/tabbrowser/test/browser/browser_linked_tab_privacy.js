/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { TabIsolation: LinkedIsolation } = ChromeUtils.importESModule(
  "resource:///modules/TabIsolation.sys.mjs"
);
const { LinkedTabs: PrivacyLinkedTabs } = ChromeUtils.importESModule(
  "resource:///modules/LinkedTabs.sys.mjs"
);
const { PrivateTab: LinkedPrivateTab } = ChromeUtils.importESModule(
  "resource:///modules/PrivateTab.sys.mjs"
);
const LINKED_PRIVACY_URL =
  window.ISOLATION_TEST_URL ||
  "http://example.com/browser/waterfox/browser/components/tabbrowser/test/browser/file_tab_isolation.html";

async function linkedPrivacyFamily() {
  const owner = gBrowser.addTrustedTab(LINKED_PRIVACY_URL, {
    userContextId: 0,
  });
  await BrowserTestUtils.switchTab(gBrowser, owner);
  await BrowserTestUtils.browserLoaded(
    owner.linkedBrowser,
    false,
    LINKED_PRIVACY_URL
  );
  const alias = PrivacyLinkedTabs.copy(owner);
  const opened = BrowserTestUtils.waitForNewWindow();
  OpenBrowserWindow();
  const otherWindow = await opened;
  const movedAlias = otherWindow.gBrowser.adoptTab(alias, {
    tabIndex: otherWindow.gBrowser.tabs.length,
  });
  return { owner, alias: movedAlias, otherWindow };
}

add_task(async function linked_context_changes_preserve_one_page_and_slots() {
  await enableTreeTabs();
  const before = new Set(gBrowser.tabs);
  let otherWindow;
  try {
    const family = await linkedPrivacyFamily();
    otherWindow = family.otherWindow;
    let { owner, alias } = family;
    const parent = gBrowser.addTrustedTab("about:blank", { userContextId: 0 });
    const otherParent = otherWindow.gBrowser.selectedTab;
    const child = gBrowser.addTrustedTab("about:blank?linked-descendant", {
      userContextId: 0,
    });
    gBrowser.TreeTabsService.attachTab(owner, parent);
    gBrowser.TreeTabsService.attachTab(child, owner);
    gBrowser.TreeTabsService.attachTab(alias, otherParent);
    owner.setAttribute("waterfox-custom-title", "First entry");
    alias.setAttribute("waterfox-custom-title", "Second entry");
    gBrowser.TreeTabsService.setSticky(owner, true);
    const ownerPosition = owner._tPos;
    const aliasPosition = alias._tPos;
    const groupId = JSON.parse(
      ChromeUtils.importESModule(
        "resource:///modules/sessionstore/SessionStore.sys.mjs"
      ).SessionStore.getTabState(owner)
    ).extData["waterfox-linked-page"];

    const isolated = await LinkedIsolation.isolateTabs([alias]);
    owner = isolated.get(owner);
    alias = isolated.get(alias);
    ok(
      owner && alias,
      "Isolating either entry replaces the whole cross-window family"
    );
    is(
      PrivacyLinkedTabs.getOwner(alias),
      owner,
      "The family retains one canonical live page"
    );
    is(
      PrivacyLinkedTabs.getEntries(owner).length,
      2,
      "Both entries remain linked"
    );
    is(
      owner.userContextId,
      alias.userContextId,
      "Both entries share the new partition"
    );
    ok(LinkedIsolation.isIsolated(owner), "The live page enters isolation");
    is(
      alias.linkedBrowser.currentURI.spec,
      "about:blank",
      "The inactive alias does not load a second page"
    );
    is(owner._tPos, ownerPosition, "The owner entry keeps its strip position");
    is(alias._tPos, aliasPosition, "The remote entry keeps its strip position");
    is(
      gBrowser.TreeTabsService.getParent(owner),
      parent,
      "The owner keeps its ordinary ancestor"
    );
    is(
      gBrowser.TreeTabsService.getParent(alias),
      otherParent,
      "The remote entry keeps its ordinary ancestor"
    );
    is(
      gBrowser.TreeTabsService.getParent(isolated.get(child)),
      owner,
      "Family descendants retain their tree relation"
    );
    is(
      isolated.get(child).userContextId,
      owner.userContextId,
      "Isolation includes descendants of every family entry"
    );
    is(
      owner.getAttribute("waterfox-custom-title"),
      "First entry",
      "The owner's custom title survives"
    );
    is(
      alias.getAttribute("waterfox-custom-title"),
      "Second entry",
      "The alias's custom title survives"
    );
    ok(
      gBrowser.TreeTabsService.isSticky(owner),
      "Sticky entry state survives isolation"
    );
    const { SessionStore } = ChromeUtils.importESModule(
      "resource:///modules/sessionstore/SessionStore.sys.mjs"
    );
    is(
      SessionStore.getCustomTabValue(alias, "waterfox-linked-page"),
      groupId,
      "The family identity survives replacement"
    );

    const ordinaryPartition = owner.userContextId;
    const isolationGroup = LinkedIsolation.getContext(owner).isolationGroupId;
    const isolatedPrivateAlias = await LinkedPrivateTab.togglePrivate(
      otherWindow,
      alias
    );
    owner = PrivacyLinkedTabs.getOwner(isolatedPrivateAlias);
    alias = isolatedPrivateAlias;
    ok(
      LinkedPrivateTab.isPrivate(owner),
      "A linked isolated page can enter its private partition"
    );
    is(
      LinkedIsolation.getContext(owner).isolationGroupId,
      isolationGroup,
      "Linked privacy conversion retains the logical isolation group"
    );
    is(
      alias.userContextId,
      owner.userContextId,
      "Every alias uses the same private isolation partition"
    );
    owner = await LinkedPrivateTab.togglePrivate(window, owner);
    alias = PrivacyLinkedTabs.getEntries(owner).find(
      entry => entry.documentGlobal == otherWindow
    );
    is(
      owner.userContextId,
      ordinaryPartition,
      "Returning from private mode reuses the original ordinary isolation partition"
    );
    is(
      alias.userContextId,
      ordinaryPartition,
      "The remote alias returns to that same isolation partition"
    );

    const left = await LinkedIsolation.leaveIsolation([alias]);
    owner = left.get(owner);
    alias = left.get(alias);
    is(
      owner.userContextId,
      0,
      "Leaving restores the original ordinary context"
    );
    is(alias.userContextId, 0, "Leaving changes every family entry");
    is(
      PrivacyLinkedTabs.getOwner(alias),
      owner,
      "Leaving does not fork the live page"
    );

    const privateAlias = await LinkedPrivateTab.togglePrivate(
      otherWindow,
      alias
    );
    const privateOwner = PrivacyLinkedTabs.getOwner(privateAlias);
    ok(
      LinkedPrivateTab.isPrivate(privateOwner) &&
        LinkedPrivateTab.isPrivate(privateAlias),
      "Privacy changes apply to the whole family"
    );
    is(
      PrivacyLinkedTabs.getEntries(privateOwner).length,
      2,
      "Private conversion retains both entries"
    );
    is(
      privateAlias.linkedBrowser.currentURI.spec,
      "about:blank",
      "Private conversion leaves the inactive alias empty"
    );
    is(
      gBrowser.TreeTabsService.getParent(privateOwner),
      parent,
      "Privacy conversion retains the owner's tree position"
    );
    is(
      gBrowser.TreeTabsService.getParent(privateAlias),
      otherParent,
      "Privacy conversion retains the alias's tree position"
    );
    const ordinaryOwner = await LinkedPrivateTab.togglePrivate(
      window,
      privateOwner
    );
    ok(
      !LinkedPrivateTab.isPrivate(ordinaryOwner),
      "The linked page can return to ordinary browsing"
    );
    is(
      PrivacyLinkedTabs.getEntries(ordinaryOwner).length,
      2,
      "Returning to ordinary browsing retains one family"
    );
  } finally {
    if (otherWindow && !otherWindow.closed) {
      await BrowserTestUtils.closeWindow(otherWindow);
    }
    for (const tab of [...gBrowser.tabs].reverse()) {
      if (!before.has(tab)) {
        gBrowser.TreeTabsService.detachTab(tab);
        await BrowserTestUtils.removeTab(tab);
      }
    }
    await disableTreeTabs();
  }
});

add_task(async function linked_context_change_cancel_keeps_every_entry() {
  await SpecialPowers.pushPrefEnv({
    set: [["dom.require_user_interaction_for_beforeunload", false]],
  });
  const before = new Set(gBrowser.tabs);
  let otherWindow;
  let owner;
  let prompts = 0;
  const cancelDialog = subject => {
    prompts++;
    subject.Dialog.ui.button1.click();
  };
  Services.obs.addObserver(cancelDialog, "common-dialog-loaded");
  try {
    const family = await linkedPrivacyFamily();
    ({ owner, otherWindow } = family);
    const { alias } = family;
    const liveContext = owner.linkedBrowser.browsingContext;
    await SpecialPowers.spawn(owner.linkedBrowser, [], () => {
      content.onbeforeunload = event => event.preventDefault();
      content.wrappedJSObject.linkedUnchanged = "kept";
    });
    await TestUtils.waitForCondition(
      () => gBrowser._hasBeforeUnload(owner),
      "The owner has registered its beforeunload handler"
    );
    const isolated = await LinkedIsolation.isolateTabs([alias]);
    is(isolated.size, 0, "Cancel aborts the whole isolation transaction");
    is(prompts, 1, "Isolation asks once for the live page across both entries");
    is(
      PrivacyLinkedTabs.getOwner(alias),
      owner,
      "Cancel preserves family ownership"
    );
    is(
      owner.linkedBrowser.browsingContext,
      liveContext,
      "Cancel preserves the original live context"
    );
    ok(
      owner.isConnected && alias.isConnected,
      "Cancel preserves entries in both windows"
    );
    const result = await LinkedPrivateTab.togglePrivate(otherWindow, alias);
    is(result, null, "Cancel aborts the whole privacy transaction");
    is(prompts, 2, "Privacy conversion asks only once more for that same page");
    is(owner.userContextId, 0, "Cancel retains the original context ID");
    is(
      await SpecialPowers.spawn(
        owner.linkedBrowser,
        [],
        () => content.wrappedJSObject.linkedUnchanged
      ),
      "kept",
      "Cancel preserves live JavaScript state"
    );
  } finally {
    Services.obs.removeObserver(cancelDialog, "common-dialog-loaded");
    if (owner?.isConnected) {
      await SpecialPowers.spawn(owner.linkedBrowser, [], () => {
        content.onbeforeunload = null;
      });
    }
    if (otherWindow && !otherWindow.closed) {
      await BrowserTestUtils.closeWindow(otherWindow);
    }
    for (const tab of [...gBrowser.tabs].reverse()) {
      if (!before.has(tab)) {
        await BrowserTestUtils.removeTab(tab);
      }
    }
    await SpecialPowers.popPrefEnv();
  }
});
