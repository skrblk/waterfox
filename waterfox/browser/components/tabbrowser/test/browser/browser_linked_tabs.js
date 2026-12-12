/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { LinkedTabs } = ChromeUtils.importESModule("resource:///modules/LinkedTabs.sys.mjs");

add_task(async function linked_entries_share_one_live_document() {
  const before = new Set(gBrowser.tabs);
  try {
    const source = gBrowser.addTrustedTab("data:text/html,<title>Linked page</title><input id=input>", { userContextId: 0 });
    await BrowserTestUtils.switchTab(gBrowser, source);
    await BrowserTestUtils.browserLoaded(source.linkedBrowser);
    await SpecialPowers.spawn(source.linkedBrowser, [], () => {
      content.wrappedJSObject.linkedState = { count: 1 };
      content.document.getElementById("input").value = "unsaved content";
    });
    const contextId = source.linkedBrowser.browsingContext.id;
    const innerId = source.linkedBrowser.browsingContext.currentWindowGlobal.innerWindowId;
    const alias = LinkedTabs.copy(source);
    ok(alias && alias != source, "Copy creates a separate logical entry");
    ok(alias.linkedBrowser != source.linkedBrowser, "Native browser-to-tab ownership remains one-to-one");
    is(LinkedTabs.getOwner(alias), source, "The original initially owns the live page");
    await BrowserTestUtils.switchTab(gBrowser, alias);
    is(LinkedTabs.getOwner(source), alias, "Selecting an alias transfers the live page");
    is(alias.linkedBrowser.browsingContext.id, contextId, "The same browsing context moves to the alias");
    is(alias.linkedBrowser.browsingContext.currentWindowGlobal.innerWindowId, innerId, "The same document survives the switch");
    const state = await SpecialPowers.spawn(alias.linkedBrowser, [], () => {
      content.wrappedJSObject.linkedState.count++;
      return { count: content.wrappedJSObject.linkedState.count, input: content.document.getElementById("input").value };
    });
    is(state.count, 2, "The original JavaScript object is still live");
    is(state.input, "unsaved content", "Unsubmitted input survives without restoration");
    await BrowserTestUtils.switchTab(gBrowser, source);
    is(source.linkedBrowser.browsingContext.id, contextId, "Switching back retains the same live context");
    is(await SpecialPowers.spawn(source.linkedBrowser, [], () => content.wrappedJSObject.linkedState.count), 2, "Changes through either entry address the same page");
    await BrowserTestUtils.removeTab(source);
    is(LinkedTabs.getOwner(alias), alias, "Closing the owner transfers the page to a surviving entry");
    is(alias.linkedBrowser.browsingContext.id, contextId, "Closing one entry preserves the live document");
  } finally {
    for (const tab of [...gBrowser.tabs].reverse()) {
      if (!before.has(tab)) await BrowserTestUtils.removeTab(tab);
    }
  }
});

add_task(async function linked_entries_session_undo_and_duplicate() {
  const { SessionStore: Store } = ChromeUtils.importESModule("resource:///modules/sessionstore/SessionStore.sys.mjs");
  const { TabStateFlusher } = ChromeUtils.importESModule("resource:///modules/sessionstore/TabStateFlusher.sys.mjs");
  const before = new Set(gBrowser.tabs);
  const url = "data:text/html,<title>Linked history</title>shared";
  try {
    const source = gBrowser.addTrustedTab(url, { userContextId: 0 });
    await BrowserTestUtils.switchTab(gBrowser, source);
    await BrowserTestUtils.browserLoaded(source.linkedBrowser);
    await TabStateFlusher.flush(source.linkedBrowser);
    const contextId = source.linkedBrowser.browsingContext.id;
    const alias = LinkedTabs.copy(source);
    const state = JSON.parse(Store.getTabState(alias));
    is(state.entries.at(-1).url, url, "An inactive entry saves the canonical page history");
    ok(state.extData["waterfox-linked-page"], "The session carries shared page identity");
    await BrowserTestUtils.removeTab(alias);
    const restored = Store.undoCloseTab(window, 0);
    ok(LinkedTabs.getEntries(restored).includes(source), "Undo close rejoins the live page");
    is(LinkedTabs.getContentBrowser(restored).browsingContext.id, contextId, "Undoing an entry does not reload the page");
    const duplicate = gBrowser.duplicateTab(restored, true);
    await BrowserTestUtils.browserLoaded(duplicate.linkedBrowser, false, url);
    ok(!LinkedTabs.isLinked(duplicate), "Ordinary Duplicate creates independent content");
    isnot(duplicate.linkedBrowser.browsingContext.id, contextId, "The duplicate has a separate document context");
    ok(!JSON.parse(Store.getTabState(duplicate)).extData?.["waterfox-linked-page"], "Ordinary Duplicate strips the linkage identifier");
  } finally {
    for (const tab of [...gBrowser.tabs].reverse()) {
      if (!before.has(tab)) await BrowserTestUtils.removeTab(tab);
    }
  }
});

add_task(async function linked_entries_cross_window_and_failed_swap() {
  const before = new Set(gBrowser.tabs);
  let other;
  try {
    other = await BrowserTestUtils.openNewBrowserWindow();
    const source = gBrowser.addTrustedTab("data:text/html,<title>Linked windows</title>shared", { userContextId: 0 });
    await BrowserTestUtils.switchTab(gBrowser, source);
    await BrowserTestUtils.browserLoaded(source.linkedBrowser);
    const contextId = source.linkedBrowser.browsingContext.id;
    const alias = LinkedTabs.copy(source);
    const moved = other.gBrowser.adoptTab(alias, { tabIndex: other.gBrowser.tabs.length });
    is(LinkedTabs.getOwner(moved), source, "Moving an inactive entry keeps the original live owner");
    await BrowserTestUtils.switchTab(other.gBrowser, moved);
    is(moved.linkedBrowser.browsingContext.id, contextId, "Activating in another window moves the same live page");
    ok(source.linkedBrowser.parentNode.querySelector(".linked-tab-placeholder"), "The simultaneously visible inactive entry has an explicit placeholder");
    const nativeSwap = gBrowser.swapBrowsers;
    try {
      gBrowser.swapBrowsers = () => { throw new Error("Injected linked page swap failure"); };
      ok(!LinkedTabs.activate(source), "A failed native swap reports failure");
      is(LinkedTabs.getOwner(source), moved, "A failed swap retains the live owner");
      is(moved.linkedBrowser.browsingContext.id, contextId, "The original page survives a failed swap");
    } finally {
      gBrowser.swapBrowsers = nativeSwap;
    }
    ok(LinkedTabs.beforeWindowClose(other), "Window close transfers ownership to a surviving entry");
    is(source.linkedBrowser.browsingContext.id, contextId, "Window closure preserves the same page in another window");
    await BrowserTestUtils.closeWindow(other);
    other = null;
    is(LinkedTabs.getOwner(source), source, "The surviving entry is the live owner after window close");
  } finally {
    if (other && !other.closed) await BrowserTestUtils.closeWindow(other);
    for (const tab of [...gBrowser.tabs].reverse()) {
      if (!before.has(tab)) await BrowserTestUtils.removeTab(tab);
    }
  }
});

add_task(async function linked_entries_lazy_restore_loads_once() {
  const { SessionStore: Store } = ChromeUtils.importESModule("resource:///modules/sessionstore/SessionStore.sys.mjs");
  const { TabStateFlusher } = ChromeUtils.importESModule("resource:///modules/sessionstore/TabStateFlusher.sys.mjs");
  const before = new Set(gBrowser.tabs);
  try {
    const source = gBrowser.addTrustedTab("data:text/html,<title>Lazy linked page</title>restored", { userContextId: 0 });
    await BrowserTestUtils.browserLoaded(source.linkedBrowser);
    await TabStateFlusher.flush(source.linkedBrowser);
    ok(gBrowser.discardBrowser(source, true), "The source page is genuinely unloaded before copying");
    const alias = LinkedTabs.copy(source);
    await BrowserTestUtils.switchTab(gBrowser, alias);
    await TestUtils.waitForCondition(() => LinkedTabs.getOwner(alias) == alias, "The selected alias receives the restored live page");
    await BrowserTestUtils.browserLoaded(alias.linkedBrowser, false, url => url.startsWith("data:text/html,"));
    is(source.linkedBrowser.currentURI.spec, "about:blank", "The former owner contains only a blank slot");
    ok(!Store.isTabRestoring(source), "The former owner has no second restore queued");
    const contextId = alias.linkedBrowser.browsingContext.id;
    await BrowserTestUtils.switchTab(gBrowser, source);
    is(source.linkedBrowser.browsingContext.id, contextId, "A restored linked page remains one shared context");
  } finally {
    for (const tab of [...gBrowser.tabs].reverse()) {
      if (!before.has(tab)) await BrowserTestUtils.removeTab(tab);
    }
  }
});

add_task(async function linked_entries_full_session_restore_and_split() {
  const { SessionStore: Store } = ChromeUtils.importESModule("resource:///modules/sessionstore/SessionStore.sys.mjs");
  const { TabStateFlusher } = ChromeUtils.importESModule("resource:///modules/sessionstore/TabStateFlusher.sys.mjs");
  const before = new Set(gBrowser.tabs);
  let other;
  const url = "data:text/html,<title>Restored linked family</title><input>";
  try {
    const source = gBrowser.addTrustedTab(url, { userContextId: 0 });
    await BrowserTestUtils.switchTab(gBrowser, source);
    await BrowserTestUtils.browserLoaded(source.linkedBrowser);
    await TabStateFlusher.flush(source.linkedBrowser);
    const alias = LinkedTabs.copy(source);
    const states = [source, alias].map(tab => JSON.parse(Store.getTabState(tab)));
    await BrowserTestUtils.removeTab(alias);
    await BrowserTestUtils.removeTab(source);
    other = await BrowserTestUtils.openNewBrowserWindow();
    Store.setWindowState(other, { windows: [{ tabs: states, selected: 2 }] }, true);
    await TestUtils.waitForCondition(() => other.gBrowser.tabs.length == 2 && LinkedTabs.isLinked(other.gBrowser.tabs[0]), "Both restored entries rejoin one family");
    const [first, second] = other.gBrowser.tabs;
    await BrowserTestUtils.browserLoaded(LinkedTabs.getContentBrowser(first), false, url);
    is(LinkedTabs.getEntries(first).length, 2, "Session restoration preserves the two logical entries");
    is(other.gBrowser.tabs.filter(tab => tab.linkedBrowser.currentURI.spec == url).length, 1, "Session restoration loads only one copy of the page");
    const contextId = LinkedTabs.getContentBrowser(first).browsingContext.id;
    const split = other.gBrowser.addTabSplitView([first, second], { insertBefore: first });
    await BrowserTestUtils.switchTab(other.gBrowser, first);
    is(first.splitview, split, "A linked entry retains its split-view position");
    is(second.splitview, split, "The other logical entry remains in the split");
    is(first.linkedBrowser.browsingContext.id, contextId, "Activating a split pane keeps the same live document");
    const placeholder = second.linkedBrowser.parentNode.querySelector(".linked-tab-placeholder");
    ok(placeholder, "The other visible split pane explains where its page is active");
    placeholder.querySelector("button").click();
    is(second.linkedBrowser.browsingContext.id, contextId, "Activate Here moves the existing page to the other split pane");
    is(first.linkedBrowser.currentURI.spec, "about:blank", "The former pane becomes a placeholder instead of another document");
  } finally {
    if (other && !other.closed) await BrowserTestUtils.closeWindow(other);
    for (const tab of [...gBrowser.tabs].reverse()) {
      if (!before.has(tab)) await BrowserTestUtils.removeTab(tab);
    }
  }
});

add_task(
  async function linked_unloaded_owner_close_unlink_and_consolidate() {
    const { SessionStore: Store } = ChromeUtils.importESModule(
      "resource:///modules/sessionstore/SessionStore.sys.mjs"
    );
    const { TabStateFlusher } = ChromeUtils.importESModule(
      "resource:///modules/sessionstore/TabStateFlusher.sys.mjs"
    );
    const { TabFeatures } = ChromeUtils.importESModule(
      "resource:///modules/TabFeatures.sys.mjs"
    );
    const before = new Set(gBrowser.tabs);
    try {
      // 1. Closing an unloaded owner hands off saved state synchronously without loading.
      const unloadedUrl =
        "data:text/html,<title>Unloaded owner handoff</title>handoff";
      const unloadedOwner = gBrowser.addTrustedTab(unloadedUrl, {
        userContextId: 0,
      });
      await BrowserTestUtils.browserLoaded(unloadedOwner.linkedBrowser);
      await TabStateFlusher.flush(unloadedOwner.linkedBrowser);
      ok(
        gBrowser.discardBrowser(unloadedOwner, true),
        "Owner is unloaded before copying and closing"
      );
      const survivingAlias = LinkedTabs.copy(unloadedOwner);
      await BrowserTestUtils.removeTab(unloadedOwner);
      ok(
        survivingAlias.isConnected && !LinkedTabs.isLinked(survivingAlias),
        "Closing one of two unloaded linked entries leaves the survivor standalone"
      );
      ok(
        survivingAlias.hasAttribute("pending") &&
          !survivingAlias.hasAttribute("busy"),
        "Handoff from an unloaded owner keeps the surviving entry pending without force-loading"
      );
      await BrowserTestUtils.switchTab(gBrowser, survivingAlias);
      await BrowserTestUtils.browserLoaded(
        survivingAlias.linkedBrowser,
        false,
        unloadedUrl
      );
      is(
        survivingAlias.linkedBrowser.currentURI.spec,
        unloadedUrl,
        "Surviving entry restores the handed-off canonical history on selection"
      );
      await BrowserTestUtils.removeTab(survivingAlias);

      // 2. Break Link (unlink) separates aliases into independent live tabs.
      const unlinkUrl =
        "data:text/html,<title>Unlink test</title><input id=field>";
      const liveOwner = gBrowser.addTrustedTab(unlinkUrl, { userContextId: 0 });
      await BrowserTestUtils.switchTab(gBrowser, liveOwner);
      await BrowserTestUtils.browserLoaded(liveOwner.linkedBrowser);
      await SpecialPowers.spawn(liveOwner.linkedBrowser, [], () => {
        content.wrappedJSObject.liveMarker = "owner-live";
      });
      await TabStateFlusher.flush(liveOwner.linkedBrowser);
      const liveContextId = liveOwner.linkedBrowser.browsingContext.id;
      const linkedCopy = LinkedTabs.copy(liveOwner);
      const unlinked = await LinkedTabs.unlink([linkedCopy]);
      is(
        unlinked.length,
        2,
        "Unlinking one of two entries releases both tabs from the linked family"
      );
      ok(
        !LinkedTabs.isLinked(liveOwner) && !LinkedTabs.isLinked(linkedCopy),
        "Unlinking a two-entry family leaves both tabs independent"
      );
      is(
        liveOwner.linkedBrowser.browsingContext.id,
        liveContextId,
        "Unlinking preserves the live owner's BrowsingContext without reloading"
      );
      is(
        await SpecialPowers.spawn(
          liveOwner.linkedBrowser,
          [],
          () => content.wrappedJSObject.liveMarker
        ),
        "owner-live",
        "Unlinking preserves live JS heap state on the owner"
      );
      await BrowserTestUtils.switchTab(gBrowser, linkedCopy);
      await BrowserTestUtils.browserLoaded(
        linkedCopy.linkedBrowser,
        false,
        unlinkUrl
      );
      isnot(
        linkedCopy.linkedBrowser.browsingContext.id,
        liveContextId,
        "Unlinked copy loads its own independent BrowsingContext"
      );
      ok(
        !JSON.parse(Store.getTabState(linkedCopy)).extData?.[
          "waterfox-linked-page"
        ],
        "Unlinked copy clears the shared linked-page identifier"
      );
      await BrowserTestUtils.removeTab(linkedCopy);
      await BrowserTestUtils.removeTab(liveOwner);

      // 3. Consolidate (Link Selected Tabs to This Page) merges existing open tabs onto one live page.
      const sharedUrl =
        "data:text/html,<title>Consolidated page</title>consolidated";
      const primary = gBrowser.addTrustedTab(sharedUrl, { userContextId: 0 });
      const gap = gBrowser.addTrustedTab("data:text/html,<title>Gap</title>", {
        userContextId: 0,
      });
      const dupOne = gBrowser.addTrustedTab(sharedUrl, { userContextId: 0 });
      const dupTwo = gBrowser.addTrustedTab(sharedUrl, { userContextId: 0 });
      await Promise.all(
        [primary, gap, dupOne, dupTwo].map(tab =>
          BrowserTestUtils.browserLoaded(tab.linkedBrowser)
        )
      );
      await BrowserTestUtils.switchTab(gBrowser, primary);
      await SpecialPowers.spawn(primary.linkedBrowser, [], () => {
        content.wrappedJSObject.consolidatedState = 42;
      });
      TabFeatures.setCustomTitle(dupOne, "Custom slot label");
      const group = gBrowser.addTabGroup([dupTwo], {
        insertBefore: dupTwo,
        label: "Kept group",
      });
      const stripBefore = [primary, gap, dupOne, dupTwo];
      const primaryContextId = primary.linkedBrowser.browsingContext.id;

      const consolidated = await LinkedTabs.consolidate(
        [primary, dupOne, dupTwo],
        primary
      );
      ok(
        consolidated,
        "Consolidate converts both duplicate tabs into linked entries"
      );
      Assert.deepEqual(
        LinkedTabs.getEntries(primary),
        [primary, dupOne, dupTwo],
        "Primary and both consolidated tabs form one linked family"
      );
      Assert.deepEqual(
        Array.from(gBrowser.tabs).filter(tab => stripBefore.includes(tab)),
        stripBefore,
        "Consolidation preserves strip positions and interleaved tabs"
      );
      is(dupTwo.group, group, "Consolidation preserves native group membership");
      is(
        dupOne.getAttribute("waterfox-custom-title"),
        "Custom slot label",
        "Consolidation preserves per-slot custom tab titles"
      );
      await BrowserTestUtils.switchTab(gBrowser, dupOne);
      is(
        dupOne.linkedBrowser.browsingContext.id,
        primaryContextId,
        "Switching to a consolidated tab transfers the primary live BrowsingContext"
      );
      is(
        await SpecialPowers.spawn(
          dupOne.linkedBrowser,
          [],
          () => content.wrappedJSObject.consolidatedState
        ),
        42,
        "Consolidated tab shares the primary live JavaScript heap"
      );
    } finally {
      for (const tab of [...gBrowser.tabs].reverse()) {
        if (!before.has(tab)) await BrowserTestUtils.removeTab(tab);
      }
    }
  }
);

async function withConsolidationPreflight(test) {
  const win = await BrowserTestUtils.openNewBrowserWindow();
  const browser = win.gBrowser;
  const originalBeforeUnload = browser.runBeforeUnloadForTabs;
  const pending = [];
  const operations = [];
  try {
    const tabs = [];
    for (const title of ["Anchor", "First target", "Second target"]) {
      tabs.push(
        await BrowserTestUtils.openNewForegroundTab(
          browser,
          `data:text/html,<title>${title}</title>${title}`
        )
      );
    }
    const [anchor] = tabs;
    await BrowserTestUtils.switchTab(browser, anchor);
    await test({
      tabs,
      pending,
      pause() {
        browser.runBeforeUnloadForTabs = () =>
          new Promise(resolve => pending.push(resolve));
      },
      start(target) {
        const operation = LinkedTabs.consolidate([anchor, target], anchor);
        operations.push(operation);
        return operation;
      },
    });
  } finally {
    for (const resolve of pending) {
      resolve(false);
    }
    await Promise.allSettled(operations);
    browser.runBeforeUnloadForTabs = originalBeforeUnload;
    try {
      await BrowserTestUtils.closeWindow(win);
    } finally {
      for (const [id, group] of LinkedTabs._groups) {
        if (
          group.owner.documentGlobal == win &&
          [...group.entries].every(tab => tab.documentGlobal == win)
        ) {
          for (const tab of group.entries) {
            LinkedTabs._tabs.delete(tab);
          }
          LinkedTabs._groups.delete(id);
        }
      }
    }
  }
}

add_task(async function linked_concurrent_consolidation_keeps_one_family() {
  await withConsolidationPreflight(async ({ tabs, pending, pause, start }) => {
    const [anchor, first, second] = tabs;
    const secondContext = second.linkedBrowser.browsingContext.id;
    pause();
    const older = start(first);
    const newer = start(second);
    is(pending.length, 2, "Both operations wait at the unload boundary");
    pending[0](false);
    ok(await older, "The first operation creates the linked family");
    pending[1](false);
    ok(!(await newer), "A stale family snapshot requires a new attempt");
    Assert.deepEqual(LinkedTabs.getEntries(anchor), [anchor, first]);
    Assert.deepEqual(LinkedTabs.getEntries(first), [anchor, first]);
    ok(!LinkedTabs.isLinked(second), "The second target remains independent");
    is(
      second.linkedBrowser.browsingContext.id,
      secondContext,
      "The refused operation leaves the target's live page intact"
    );
  });
});

add_task(async function linked_unlink_during_consolidation_keeps_target_page() {
  await withConsolidationPreflight(async ({ tabs, pending, pause, start }) => {
    const [anchor, alias, target] = tabs;
    ok(await start(alias), "The initial linked family exists");
    const targetContext = target.linkedBrowser.browsingContext.id;
    pause();
    const operation = start(target);
    await LinkedTabs.unlink([alias]);
    pending[0](false);
    ok(!(await operation), "An unlinked anchor invalidates the pending operation");
    ok(!LinkedTabs.isLinked(anchor), "The anchor stays independent");
    ok(!LinkedTabs.isLinked(target), "The target stays independent");
    is(
      target.linkedBrowser.browsingContext.id,
      targetContext,
      "The refused operation preserves the target's live page"
    );
    ok(!LinkedTabs._tabs.has(target), "The target has no orphan family entry");
  });
});

add_task(async function linked_concurrent_consolidation_on_existing_family_preserves_rotated_owner() {
  await withConsolidationPreflight(async ({ tabs, pending, pause, start }) => {
    const [anchor, alias, target] = tabs;
    ok(await start(alias), "The initial linked family exists");
    await BrowserTestUtils.switchTab(target.documentGlobal.gBrowser, target);
    pause();
    const first = start(target);
    const duplicate = start(target);
    is(pending.length, 2, "Both consolidations into an existing family wait at unload");
    pending[0](false);
    ok(await first, "The first operation links and activates the selected target as new owner");
    is(LinkedTabs.getOwner(anchor), target, "The selected target now owns the live family page");
    const ownerContext = target.linkedBrowser.browsingContext.id;
    pending[1](false);
    ok(!(await duplicate), "Stale duplicate consolidation aborts after owner rotation");
    is(LinkedTabs.getOwner(anchor), target, "Rotated owner remains the live family owner");
    is(
      target.linkedBrowser.browsingContext.id,
      ownerContext,
      "Stale consolidation never resets the live owner's BrowsingContext"
    );
  });
});

add_task(async function linked_consolidation_during_unlink_keeps_new_family() {
  const { TabStateFlusher } = ChromeUtils.importESModule(
    "resource:///modules/sessionstore/TabStateFlusher.sys.mjs"
  );
  await withConsolidationPreflight(async ({ tabs, start }) => {
    const [anchor, alias, target] = tabs;
    ok(await start(alias), "The initial linked family exists");
    const browser = anchor.documentGlobal.gBrowser;
    await BrowserTestUtils.switchTab(browser, target);
    const originalFlush = TabStateFlusher.flush;
    const sourceBrowser = anchor.linkedBrowser;
    let release;
    let operation;
    const pending = new Promise(resolve => {
      release = resolve;
    });
    TabStateFlusher.flush = function (contentBrowser) {
      return contentBrowser == sourceBrowser
        ? pending
        : originalFlush.call(this, contentBrowser);
    };
    try {
      operation = LinkedTabs.unlink([anchor, alias]);
      ok(
        await LinkedTabs.consolidate([target, anchor, alias], target),
        "A newer operation moves every old entry into another family"
      );
      const group = LinkedTabs._tabs.get(target);
      const ownerContext = group.owner.linkedBrowser.browsingContext.id;
      release();
      Assert.deepEqual(await operation, [], "The stale unlink is canceled");
      for (const tab of [target, anchor, alias]) {
        is(LinkedTabs._tabs.get(tab), group, "Every entry keeps its new family");
        Assert.deepEqual(LinkedTabs.getEntries(tab), [target, anchor, alias]);
      }
      is(
        group.owner.linkedBrowser.browsingContext.id,
        ownerContext,
        "The newer family's live page remains intact"
      );
    } finally {
      release();
      await Promise.allSettled([operation]);
      TabStateFlusher.flush = originalFlush;
    }
  });
});

add_task(async function linked_owner_rotation_cancels_pending_unlink() {
  const { TabStateFlusher } = ChromeUtils.importESModule(
    "resource:///modules/sessionstore/TabStateFlusher.sys.mjs"
  );
  await withConsolidationPreflight(async ({ tabs, start }) => {
    const [anchor, alias] = tabs;
    ok(await start(alias), "The initial linked family exists");
    const originalFlush = TabStateFlusher.flush;
    const sourceBrowser = anchor.linkedBrowser;
    let release;
    let operation;
    const pending = new Promise(resolve => {
      release = resolve;
    });
    TabStateFlusher.flush = function (contentBrowser) {
      return contentBrowser == sourceBrowser
        ? pending
        : originalFlush.call(this, contentBrowser);
    };
    try {
      operation = LinkedTabs.unlink([alias]);
      ok(LinkedTabs.activate(alias), "The live owner rotates during the flush");
      const ownerContext = alias.linkedBrowser.browsingContext.id;
      release();
      Assert.deepEqual(await operation, [], "The stale owner snapshot is canceled");
      is(LinkedTabs.getOwner(anchor), alias, "The rotated owner remains active");
      Assert.deepEqual(LinkedTabs.getEntries(anchor), [anchor, alias]);
      is(
        alias.linkedBrowser.browsingContext.id,
        ownerContext,
        "The rotated live page is not restored or replaced"
      );
    } finally {
      release?.();
      await Promise.allSettled([operation]);
      TabStateFlusher.flush = originalFlush;
    }
  });
});
