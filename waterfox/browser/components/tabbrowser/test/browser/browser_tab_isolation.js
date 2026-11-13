/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { TabIsolation } = ChromeUtils.importESModule(
  "resource:///modules/TabIsolation.sys.mjs"
);
const { ContextualIdentityService: IsolationIdentities } =
  ChromeUtils.importESModule(
    "resource://gre/modules/ContextualIdentityService.sys.mjs"
  );
const { SessionStore: IsolationSessionStore } = ChromeUtils.importESModule(
  "resource:///modules/sessionstore/SessionStore.sys.mjs"
);
const ISOLATION_URL =
  window.ISOLATION_TEST_URL ||
  "http://example.com/browser/waterfox/browser/components/tabbrowser/test/browser/file_tab_isolation.html";

async function isolationPage(tab) {
  await BrowserTestUtils.switchTab(gBrowser, tab);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url =>
    url.startsWith(ISOLATION_URL)
  );
}

async function isolationRead(tab) {
  return SpecialPowers.spawn(tab.linkedBrowser, [], () => ({
    cookie: content.document.cookie,
    local: content.localStorage.getItem("isolation-test"),
    session: content.sessionStorage.getItem("isolation-test"),
  }));
}

async function isolationDatabase(tab, value = null) {
  return SpecialPowers.spawn(tab.linkedBrowser, [value], async value => {
    const database = await new Promise((resolve, reject) => {
      const request = content.indexedDB.open("tab-isolation-test", 1);
      request.onupgradeneeded = () =>
        request.result.createObjectStore("values");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const transaction = database.transaction(
          "values",
          value === null ? "readonly" : "readwrite"
        );
        const request =
          value === null
            ? transaction.objectStore("values").get("value")
            : transaction.objectStore("values").put(value, "value");
        transaction.oncomplete = () => resolve(request.result ?? null);
        transaction.onerror = () => reject(transaction.error);
      });
    } finally {
      database.close();
    }
  });
}

async function isolationWorker(tab) {
  const url = ISOLATION_URL.replace(
    "file_tab_isolation.html",
    "file_tab_isolation_worker.js"
  );
  return SpecialPowers.spawn(
    tab.linkedBrowser,
    [url],
    url =>
      new Promise((resolve, reject) => {
        const worker = new content.SharedWorker(url);
        content.wrappedJSObject.isolationWorker = worker;
        worker.onerror = () => reject(new Error("SharedWorker failed"));
        worker.port.onmessage = event => resolve(event.data);
        worker.port.start();
        worker.port.postMessage("instance");
      })
  );
}

async function isolationCache(tab, value = null) {
  return SpecialPowers.spawn(tab.linkedBrowser, [value], async value => {
    const cache = await content.caches.open("tab-isolation-test");
    if (value !== null) {
      await cache.put("/isolation-cache", new content.Response(value));
    }
    const response = await cache.match("/isolation-cache");
    return response ? response.text() : null;
  });
}

add_task(async function isolation_history_sanitization() {
  const state = {
    entries: [
      {
        url: ISOLATION_URL,
        title: "Kept",
        postdata_b64: "secret",
        structuredCloneState: "secret",
        principalToInherit_base64: "secret",
        children: [{ url: ISOLATION_URL, postdata_b64: "secret" }],
      },
    ],
    index: 1,
    storage: { secret: 1 },
    formdata: { secret: 1 },
    extData: { "treeTabs:data-persistent-id": "old-id", "tab-title": "Custom" },
  };
  const clean = TabIsolation.sanitizeState(state, 77);
  is(clean.userContextId, 77, "State uses target origin attributes");
  is(clean.entries[0].title, "Kept", "History title is preserved");
  ok(
    !clean.storage && !clean.formdata,
    "Storage and form state do not cross partitions"
  );
  ok(
    !clean.entries[0].postdata_b64 && !clean.entries[0].structuredCloneState,
    "POST and script state do not cross partitions"
  );
  ok(
    !clean.entries[0].principalToInherit_base64 &&
      !clean.entries[0].children[0].postdata_b64,
    "Principals and subframe POST data are sanitized"
  );
  is(
    clean.extData["tab-title"],
    "Custom",
    "Browser title customization is retained"
  );
  ok(
    !clean.extData["treeTabs:data-persistent-id"],
    "Replacement tabs do not duplicate persistent tree IDs"
  );
  is(
    state.entries[0].postdata_b64,
    "secret",
    "Sanitization leaves the original state intact"
  );
});

add_task(async function isolated_branch_storage_and_lifecycle() {
  await enableTreeTabs();
  const before = new Set(gBrowser.tabs);
  const opened = [];
  try {
    const normal = gBrowser.addTrustedTab(ISOLATION_URL, { userContextId: 0 });
    const root = gBrowser.addTrustedTab(ISOLATION_URL + "?root", {
      userContextId: 0,
    });
    const child = gBrowser.addTrustedTab(ISOLATION_URL + "?child", {
      userContextId: 0,
    });
    for (const tab of [normal, root, child]) {
      await isolationPage(tab);
    }
    gBrowser.TreeTabsService.attachTab(child, root);
    await SpecialPowers.spawn(root.linkedBrowser, [], () => {
      content.document.cookie = "isolation=normal;path=/";
      content.localStorage.setItem("isolation-test", "normal");
      content.sessionStorage.setItem("isolation-test", "normal-session");
    });
    is(
      (await isolationRead(normal)).local,
      "normal",
      "Ordinary same-site tabs share local storage before isolation"
    );
    await isolationDatabase(root, "normal-database");
    is(
      await isolationDatabase(normal),
      "normal-database",
      "Ordinary IndexedDB sharing is observable"
    );
    const ordinaryWorker = await isolationWorker(normal);
    is(
      await isolationWorker(root),
      ordinaryWorker,
      "Ordinary tabs share a SharedWorker instance"
    );
    await isolationCache(normal, "normal-cache");
    is(
      await isolationCache(root),
      "normal-cache",
      "Ordinary tabs share CacheStorage"
    );
    const replacements = await TabIsolation.isolateTabs([root]);
    const isolated = replacements.get(root);
    const isolatedChild = replacements.get(child);
    ok(isolated && isolatedChild, "The root and child are both replaced");
    ok(
      !root.isConnected && !child.isConnected,
      "Original documents are closed"
    );
    ok(TabIsolation.isIsolated(isolated), "Root has an isolation identity");
    is(
      isolated.userContextId,
      isolatedChild.userContextId,
      "Whole branch shares one identity"
    );
    is(
      gBrowser.TreeTabsService.getParent(isolatedChild),
      isolated,
      "Child relationship is preserved"
    );
    ok(
      !IsolationIdentities.getPublicIdentities().some(
        identity => identity.userContextId == isolated.userContextId
      ),
      "Automatic identity is absent from manual container lists"
    );
    for (const tab of [isolated, isolatedChild]) {
      await isolationPage(tab);
      const data = await isolationRead(tab);
      is(data.local, null, "Old local storage is not carried across");
      is(data.session, null, "Old session storage is not carried across");
      ok(
        !data.cookie.includes("isolation=normal"),
        "Old cookies are not carried across"
      );
      is(
        await isolationDatabase(tab),
        null,
        "Old IndexedDB is not carried across"
      );
      is(
        await isolationCache(tab),
        null,
        "Old CacheStorage is not carried across"
      );
    }
    await SpecialPowers.spawn(isolated.linkedBrowser, [], () => {
      content.document.cookie = "isolation=branch;path=/";
      content.localStorage.setItem("isolation-test", "branch");
    });
    is(
      (await isolationRead(isolatedChild)).local,
      "branch",
      "Children share branch storage"
    );
    is(
      (await isolationRead(normal)).local,
      "normal",
      "Ordinary tabs retain their separate storage"
    );
    ok(
      (await isolationRead(normal)).cookie.includes("isolation=normal"),
      "Branch cookie does not replace ordinary cookie"
    );
    await isolationDatabase(isolated, "branch-database");
    is(
      await isolationDatabase(isolatedChild),
      "branch-database",
      "Children share branch IndexedDB"
    );
    is(
      await isolationDatabase(normal),
      "normal-database",
      "Ordinary IndexedDB stays separate"
    );
    const branchWorker = await isolationWorker(isolated);
    isnot(
      branchWorker,
      ordinaryWorker,
      "Isolation creates a separate SharedWorker instance"
    );
    is(
      await isolationWorker(isolatedChild),
      branchWorker,
      "Children share the branch SharedWorker"
    );
    await isolationCache(isolated, "branch-cache");
    is(
      await isolationCache(isolatedChild),
      "branch-cache",
      "Children share branch CacheStorage"
    );
    is(
      await isolationCache(normal),
      "normal-cache",
      "Ordinary CacheStorage stays separate"
    );

    for (const tab of [normal, isolatedChild]) {
      await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
        content.wrappedJSObject.isolationMessages = [];
        const channel = new content.BroadcastChannel("tab-isolation-test");
        channel.onmessage = event =>
          content.wrappedJSObject.isolationMessages.push(event.data);
        content.wrappedJSObject.isolationChannel = channel;
      });
    }
    await SpecialPowers.spawn(isolated.linkedBrowser, [], () => {
      const channel = new content.BroadcastChannel("tab-isolation-test");
      channel.postMessage("branch");
      channel.close();
    });
    await SpecialPowers.spawn(isolatedChild.linkedBrowser, [], async () => {
      for (
        let attempts = 0;
        !content.wrappedJSObject.isolationMessages.length && attempts < 100;
        attempts++
      ) {
        await new Promise(resolve => content.setTimeout(resolve, 20));
      }
    });
    const messages = tab =>
      SpecialPowers.spawn(tab.linkedBrowser, [], () =>
        Array.from(content.wrappedJSObject.isolationMessages)
      );
    is(
      (await messages(isolatedChild)).join(),
      "branch",
      "BroadcastChannel reaches a same-partition child"
    );
    is(
      (await messages(normal)).length,
      0,
      "BroadcastChannel cannot reach an ordinary same-origin tab"
    );

    await BrowserTestUtils.switchTab(gBrowser, isolated);
    const uiChild = gBrowser.addTrustedTab(ISOLATION_URL + "?ui");
    opened.push(uiChild);
    is(
      uiChild.userContextId,
      isolated.userContextId,
      "A UI-created tab inherits the selected isolation"
    );
    const contextMenuTab = gBrowser.addTrustedTab(
      ISOLATION_URL + "?contextmenu",
      { userContextId: NaN }
    );
    opened.push(contextMenuTab);
    is(
      contextMenuTab.userContextId,
      isolated.userContextId,
      "An unset context-menu attribute does not escape isolation"
    );
    const { URILoadingHelper } = ChromeUtils.importESModule(
      "resource:///modules/URILoadingHelper.sys.mjs"
    );
    const sourcePrincipal = isolated.linkedBrowser.contentPrincipal;
    await BrowserTestUtils.switchTab(gBrowser, normal);
    const delayedOpen = BrowserTestUtils.waitForNewTab(gBrowser);
    URILoadingHelper.openLinkIn(window, ISOLATION_URL + "?source", "tab", {
      triggeringPrincipal: sourcePrincipal,
    });
    const sourcedTab = await delayedOpen;
    opened.push(sourcedTab);
    is(
      sourcedTab.userContextId,
      isolated.userContextId,
      "The originating document takes precedence over a different selected tab"
    );
    await BrowserTestUtils.switchTab(gBrowser, isolated);
    const explicitNormal = gBrowser.addTrustedTab(ISOLATION_URL + "?explicit", {
      userContextId: 0,
    });
    opened.push(explicitNormal);
    is(
      explicitNormal.userContextId,
      0,
      "Explicit context choices remain explicit"
    );
    const external = gBrowser.addTrustedTab(ISOLATION_URL + "?external", {
      fromExternal: true,
    });
    opened.push(external);
    is(
      external.userContextId,
      0,
      "An external open does not inherit the selected isolation"
    );
    ok(
      !gBrowser.TreeTabsService.attachTab(explicitNormal, isolated),
      "A foreign tab cannot silently join an isolated tree"
    );

    const saved = IsolationSessionStore.getTabState(isolated);
    const restored = gBrowser.addTrustedTab(null, {
      userContextId: isolated.userContextId,
      skipLoad: true,
    });
    opened.push(restored);
    IsolationSessionStore.setTabState(restored, saved);
    await isolationPage(restored);
    is(
      (await isolationRead(restored)).local,
      "branch",
      "Restored state returns to the same partition"
    );
    const closedContextId = restored.userContextId;
    is(
      gBrowser.TreeTabsService.getParent(isolatedChild),
      isolated,
      "Content restoration preserves the isolated child's tree relationship"
    );
    await BrowserTestUtils.removeTab(restored);
    const undone = IsolationSessionStore.undoCloseTab(window, 0);
    opened.push(undone);
    await isolationPage(undone);
    is(
      undone.userContextId,
      closedContextId,
      "Undo close restores the same isolation identity"
    );
    is(
      (await isolationRead(undone)).local,
      "branch",
      "Undo close retains isolated site data"
    );
    const onPopup = BrowserTestUtils.waitForNewTab(gBrowser);
    await SpecialPowers.spawn(isolated.linkedBrowser, [ISOLATION_URL], url => {
      content.window.open(url + "?noopener", "_blank", "noopener");
    });
    const popup = await onPopup;
    opened.push(popup);
    is(
      popup.userContextId,
      isolated.userContextId,
      "A script-created noopener tab inherits isolation"
    );
    const newWindow = BrowserTestUtils.waitForNewWindow();
    await BrowserTestUtils.switchTab(gBrowser, isolated);
    window.openTrustedLinkIn(ISOLATION_URL + "?window", "window", {});
    const otherWindow = await newWindow;
    try {
      is(
        otherWindow.gBrowser.selectedTab.userContextId,
        isolated.userContextId,
        "A UI-created browser window inherits isolation"
      );
    } finally {
      await BrowserTestUtils.closeWindow(otherWindow);
    }
    const blankWindow = await BrowserTestUtils.openNewBrowserWindow();
    try {
      is(
        blankWindow.gBrowser.selectedTab.userContextId,
        isolated.userContextId,
        "The New Window command inherits isolation"
      );
    } finally {
      await BrowserTestUtils.closeWindow(blankWindow);
    }
    await SpecialPowers.spawn(normal.linkedBrowser, [], () => {
      content.name = "isolation-existing-target";
    });
    const namedOpen = BrowserTestUtils.waitForNewTab(gBrowser);
    await SpecialPowers.spawn(isolated.linkedBrowser, [ISOLATION_URL], url => {
      content.open(url + "?named", "isolation-existing-target");
    });
    const named = await namedOpen;
    opened.push(named);
    is(
      named.userContextId,
      isolated.userContextId,
      "A named target cannot reuse a foreign-context tab"
    );
    const identityData = await IOUtils.readJSON(
      PathUtils.join(PathUtils.profileDir, "containers.json")
    );
    ok(
      identityData.identities.some(
        identity =>
          identity.tabIsolation &&
          identity.userContextId == isolated.userContextId
      ),
      "Isolation identity is persisted before its first tab exists"
    );
    const left = await TabIsolation.leaveIsolation([isolated]);
    await isolationPage(left.get(isolated));
    is(
      left.get(isolated).userContextId,
      0,
      "Leaving restores the original context"
    );
    is(
      (await isolationRead(left.get(isolated))).local,
      "normal",
      "Leaving reuses original storage without merging branch data"
    );
  } finally {
    for (const tab of [...gBrowser.tabs].reverse()) {
      if (!before.has(tab)) {
        gBrowser.TreeTabsService.detachTab(tab);
        await BrowserTestUtils.removeTab(tab);
      }
    }
    await disableTreeTabs();
  }
});

add_task(async function isolation_private_tabs_and_split_view() {
  const { PrivateTab } = ChromeUtils.importESModule(
    "resource:///modules/PrivateTab.sys.mjs"
  );
  const before = new Set(gBrowser.tabs);
  try {
    await enableTreeTabs();
    const ordinaryRoot = gBrowser.addTrustedTab("about:blank", {
      userContextId: 0,
    });
    const privateTab = PrivateTab.openNewPrivateTab(window);
    gBrowser.TreeTabsService.attachTab(privateTab, ordinaryRoot);
    const privateResult = await TabIsolation.isolateTabs([ordinaryRoot]);
    const isolatedPrivate = privateResult.get(privateTab);
    const isolatedOrdinary = privateResult.get(ordinaryRoot);
    ok(
      PrivateTab.isPrivate(isolatedPrivate),
      "An isolated private tab retains private-tab behavior"
    );
    ok(
      !PrivateTab.isPrivate(isolatedOrdinary),
      "Ordinary tabs in a mixed branch retain ordinary behavior"
    );
    is(
      gBrowser.TreeTabsService.getParent(isolatedPrivate),
      isolatedOrdinary,
      "A mixed-privacy branch preserves its child relationship"
    );
    is(
      TabIsolation.getContext(isolatedPrivate).isolationGroupId,
      TabIsolation.getContext(isolatedOrdinary).isolationGroupId,
      "Private and ordinary partitions belong to one isolation group"
    );
    isnot(
      isolatedPrivate.userContextId,
      isolatedOrdinary.userContextId,
      "Private and ordinary storage remains distinct within the group"
    );
    const left = await TabIsolation.leaveIsolation([isolatedOrdinary]);
    ok(
      PrivateTab.isPrivate(left.get(isolatedPrivate)),
      "Leaving private isolation returns to the private container"
    );
    is(
      left.get(isolatedOrdinary).userContextId,
      0,
      "Leaving a mixed branch returns its ordinary root to the default context"
    );
    const first = gBrowser.addTrustedTab("about:blank", { userContextId: 0 });
    const second = gBrowser.addTrustedTab("about:blank", { userContextId: 0 });
    const split = gBrowser.addTabSplitView([first, second], {
      insertBefore: first,
    });
    const result = await TabIsolation.isolateTabs([first]);
    is(
      result.get(first).splitview,
      split,
      "Isolation preserves split-view membership"
    );
    ok(split.tabs.includes(second), "The untouched split pane remains present");
    is(second.userContextId, 0, "The other split pane retains its own context");
    const isolatedId = result.get(first).userContextId;
    await BrowserTestUtils.switchTab(gBrowser, result.get(first));
    const freshPrivate = await PrivateTab.openNewPrivateTab(window);
    ok(
      PrivateTab.isPrivate(freshPrivate),
      "New Private Tab still creates a private tab"
    );
    is(
      TabIsolation.getContext(freshPrivate).isolationGroupId,
      TabIsolation.getContext(result.get(first)).isolationGroupId,
      "New Private Tab stays inside the selected isolation group"
    );
    const toggled = await PrivateTab.togglePrivate(window, freshPrivate);
    ok(
      !PrivateTab.isPrivate(toggled) && TabIsolation.isIsolated(toggled),
      "Making an isolated private tab ordinary keeps isolation"
    );
    is(
      toggled.userContextId,
      isolatedId,
      "Privacy toggles reuse the ordinary partition in the group"
    );
    Services.prefs.setBoolPref("privacy.userContext.enabled", true);
    Services.prefs.setBoolPref("privacy.userContext.enabled", false);
    await TestUtils.waitForCondition(
      () => !left.get(isolatedPrivate).isConnected,
      "Manual private container closes when containers are disabled"
    );
    ok(
      result.get(first).isConnected,
      "Disabling manual containers does not close an isolated tab"
    );
    ok(
      IsolationIdentities.getTabIsolation(isolatedId),
      "Disabling manual containers preserves isolation metadata"
    );
    Services.prefs.setBoolPref("privacy.userContext.enabled", true);
  } finally {
    for (const tab of [...gBrowser.tabs].reverse()) {
      if (!before.has(tab)) {
        gBrowser.TreeTabsService.detachTab(tab);
        await BrowserTestUtils.removeTab(tab);
      }
    }
    await disableTreeTabs();
  }
});

add_task(async function isolation_private_link_and_bookmark_commands() {
  const { PrivateTab } = ChromeUtils.importESModule(
    "resource:///modules/PrivateTab.sys.mjs"
  );
  const before = new Set(gBrowser.tabs);
  const oldContext = window.gContextMenu;
  try {
    const source = gBrowser.addTrustedTab(ISOLATION_URL, { userContextId: 0 });
    await isolationPage(source);
    const isolated = (await TabIsolation.isolateTabs([source])).get(source);
    await isolationPage(isolated);
    const group = TabIsolation.getContext(isolated).isolationGroupId;
    const opened = BrowserTestUtils.waitForNewTab(
      gBrowser,
      ISOLATION_URL + "?private-link"
    );
    const referrerInfo = Cc["@mozilla.org/referrer-info;1"].createInstance(
      Ci.nsIReferrerInfo
    );
    referrerInfo.init(0, true, Services.io.newURI(ISOLATION_URL));
    window.gContextMenu = {
      browser: isolated.linkedBrowser,
      linkURL: ISOLATION_URL + "?private-link",
      _getGlobalHistoryOptions: () => ({}),
      _openLinkInParameters: () => ({
        triggeringPrincipal: isolated.linkedBrowser.contentPrincipal,
        referrerInfo,
      }),
    };
    document
      .getElementById("openLinkInPrivateTab")
      .dispatchEvent(new CustomEvent("command"));
    window.gContextMenu = oldContext;
    const linkTab = await opened;
    ok(
      PrivateTab.isPrivate(linkTab),
      "Open Link in Private Tab remains private"
    );
    is(
      TabIsolation.getContext(linkTab)?.isolationGroupId,
      group,
      "The private link command retains its source isolation after the menu closes"
    );
    is(
      await SpecialPowers.spawn(
        linkTab.linkedBrowser,
        [],
        () => content.document.referrer
      ),
      "",
      "Changing to the private partition suppresses the source referrer"
    );

    await BrowserTestUtils.switchTab(gBrowser, isolated);
    const view = document.createXULElement("panelview");
    view._placesView = {
      selectedNode: { uri: ISOLATION_URL + "?private-bookmark" },
    };
    const bookmarkOpened = BrowserTestUtils.waitForNewTab(
      gBrowser,
      ISOLATION_URL + "?private-bookmark"
    );
    await PrivateTab._openPlacesPrivate(
      {
        gBrowser,
        document: { getElementById: () => ({ triggerNode: view }) },
      },
      "single"
    );
    const bookmarkTab = await bookmarkOpened;
    ok(
      PrivateTab.isPrivate(bookmarkTab),
      "A private bookmark command remains private"
    );
    is(
      bookmarkTab.userContextId,
      linkTab.userContextId,
      "A private bookmark command reuses the selected branch's private partition"
    );
  } finally {
    window.gContextMenu = oldContext;
    for (const tab of [...gBrowser.tabs].reverse()) {
      if (!before.has(tab)) {
        gBrowser.TreeTabsService.detachTab(tab);
        await BrowserTestUtils.removeTab(tab);
      }
    }
  }
});

add_task(async function isolation_private_new_window_and_restore_cleanup() {
  const { PrivateTab } = ChromeUtils.importESModule(
    "resource:///modules/PrivateTab.sys.mjs"
  );
  const before = new Set(gBrowser.tabs);
  let otherWindow;
  try {
    const identity = await IsolationIdentities.createTabIsolation(
      PrivateTab.ensureUserContextId(),
      { privateTab: true }
    );
    const source = gBrowser.addTrustedTab(ISOLATION_URL, {
      userContextId: identity.userContextId,
    });
    await isolationPage(source);
    await SpecialPowers.spawn(source.linkedBrowser, [], () => {
      content.document.cookie = "isolation-private-live=kept; path=/";
      content.localStorage.setItem("isolation-test", "private-live");
    });
    const opened = BrowserTestUtils.waitForNewWindow();
    window.openTrustedLinkIn(ISOLATION_URL + "?private-window", "window", {});
    otherWindow = await opened;
    await TestUtils.waitForCondition(
      () =>
        otherWindow.gBrowser.tabs.some(
          tab =>
            tab.linkedBrowser.currentURI.spec ==
            ISOLATION_URL + "?private-window"
        ),
      "A fresh private-isolated window retains the requested address"
    );
    const destination = otherWindow.gBrowser.tabs.find(
      tab =>
        tab.linkedBrowser.currentURI.spec == ISOLATION_URL + "?private-window"
    );
    is(
      destination.userContextId,
      identity.userContextId,
      "A fresh window retains its live private isolation"
    );
    is(
      (await isolationRead(source)).local,
      "private-live",
      "Opening a private-isolated window preserves source localStorage"
    );
    ok(
      (await isolationRead(source)).cookie.includes(
        "isolation-private-live=kept"
      ),
      "Opening a private-isolated window preserves source cookies"
    );

    const restored = otherWindow.gBrowser.addTrustedTab(null, {
      userContextId: identity.userContextId,
      skipLoad: true,
    });
    IsolationSessionStore.setTabState(restored, {
      entries: [{ url: ISOLATION_URL + "?restored-private" }],
      userContextId: identity.userContextId,
      index: 1,
    });
    ok(
      IsolationSessionStore.isTabRestoring(restored),
      "The cleanup regression uses an actual SessionStore restoration"
    );
    PrivateTab._discardRestoredPrivateTabs(otherWindow);
    ok(
      restored.closing || !restored.isConnected,
      "Startup cleanup removes a pending restored private tab"
    );
    ok(
      destination.isConnected && !destination.closing,
      "Startup cleanup preserves freshly opened private tabs"
    );
    is(
      (await isolationRead(source)).local,
      "private-live",
      "Removing restored private tabs does not clear another live private context"
    );
  } finally {
    if (otherWindow && !otherWindow.closed) {
      await BrowserTestUtils.closeWindow(otherWindow);
    }
    for (const tab of [...gBrowser.tabs].reverse()) {
      if (!before.has(tab)) {
        await BrowserTestUtils.removeTab(tab);
      }
    }
  }
});

add_task(async function isolation_cancellation_keeps_originals() {
  const tab = gBrowser.addTrustedTab("about:blank", { userContextId: 0 });
  const original = gBrowser.runBeforeUnloadForTabs;
  const count = IsolationIdentities.getTabIsolations().length;
  try {
    gBrowser.runBeforeUnloadForTabs = async () => true;
    const result = await TabIsolation.isolateTabs([tab]);
    is(result.size, 0, "A cancelled beforeunload check makes no replacement");
    ok(
      tab.isConnected && !tab.closing,
      "Cancellation retains the original tab"
    );
    is(
      IsolationIdentities.getTabIsolations().length,
      count,
      "Cancellation does not allocate an unused isolation"
    );
  } finally {
    gBrowser.runBeforeUnloadForTabs = original;
    await BrowserTestUtils.removeTab(tab);
  }
});

add_task(async function isolation_beforeunload_dialog_cancellation() {
  await SpecialPowers.pushPrefEnv({
    set: [["dom.require_user_interaction_for_beforeunload", false]],
  });
  const tab = gBrowser.addTrustedTab(ISOLATION_URL + "?beforeunload", {
    userContextId: 0,
  });
  let dialogs = 0;
  const cancelDialog = prompt => {
    dialogs++;
    prompt.Dialog.ui.button1.click();
  };
  Services.obs.addObserver(cancelDialog, "common-dialog-loaded");
  try {
    await isolationPage(tab);
    await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
      content.onbeforeunload = event => {
        event.preventDefault();
        return "";
      };
    });
    await TestUtils.waitForCondition(
      () => gBrowser._hasBeforeUnload(tab),
      "Browser has received the beforeunload handler"
    );
    const result = await TabIsolation.isolateTabs([tab]);
    is(dialogs, 1, "A real beforeunload prompt was shown");
    is(result.size, 0, "Cancel in the real prompt aborts isolation");
    ok(tab.isConnected && !tab.closing, "The live page survives cancellation");
  } finally {
    Services.obs.removeObserver(cancelDialog, "common-dialog-loaded");
    await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
      content.onbeforeunload = null;
    });
    await BrowserTestUtils.removeTab(tab);
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function isolated_branch_movement() {
  await enableTreeTabs();
  const root = gBrowser.addTrustedTab("about:blank?isolated-move-root", {
    userContextId: 0,
  });
  const child = gBrowser.addTrustedTab("about:blank?isolated-move-child", {
    userContextId: 0,
  });
  await Promise.all(
    [root, child].map(tab =>
      BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url =>
        url.includes("isolated-move-")
      )
    )
  );
  gBrowser.TreeTabsService.attachTab(child, root);
  const result = await TabIsolation.isolateTabs([root]);
  const id = result.get(root).userContextId;
  const opened = BrowserTestUtils.waitForNewWindow();
  gBrowser.replaceTabsWithWindow(result.get(root));
  const otherWindow = await opened;
  try {
    await TestUtils.waitForCondition(
      () =>
        otherWindow.gBrowser.tabs.some(tab =>
          tab.linkedBrowser.currentURI.spec.includes("isolated-move-root")
        ),
      "Moved source address becomes available"
    );
    const movedRoot = otherWindow.gBrowser.tabs.find(tab =>
      tab.linkedBrowser.currentURI.spec.includes("isolated-move-root")
    );
    const movedChild = otherWindow.gBrowser.tabs.find(tab =>
      tab.linkedBrowser.currentURI.spec.includes("isolated-move-child")
    );
    ok(movedRoot && movedChild, "Moving an isolated branch moves both tabs");
    is(movedRoot.userContextId, id, "The root keeps its isolation when moved");
    is(
      movedChild.userContextId,
      id,
      "The child keeps its isolation when moved"
    );
    await TestUtils.waitForCondition(
      () =>
        otherWindow.gBrowser.TreeTabsService.getParent(movedChild) == movedRoot,
      "The moved hierarchy finishes restoring"
    );
    is(
      otherWindow.gBrowser.TreeTabsService.getParent(movedChild),
      movedRoot,
      "The moved branch keeps its hierarchy"
    );
  } finally {
    await BrowserTestUtils.closeWindow(otherWindow);
    await disableTreeTabs();
  }
});

add_task(async function isolating_nested_branch_preserves_placement() {
  await enableTreeTabs();
  const tabs = [0, 1, 2, 3].map(() =>
    gBrowser.addTrustedTab("about:blank", { userContextId: 0 })
  );
  const [parent, siblingBefore, child, siblingAfter] = tabs;
  const service = gBrowser.TreeTabsService;
  for (const tab of [siblingBefore, child, siblingAfter]) {
    service.attachTab(tab, parent);
  }
  const position = child._tPos;
  let replacement;
  try {
    replacement = (await TabIsolation.isolateTabs([child])).get(child);
    is(
      service.getParent(replacement),
      parent,
      "An isolated branch retains its ordinary ancestor"
    );
    is(
      replacement._tPos,
      position,
      "An isolated branch retains its strip position"
    );
    const siblings = service.getChildren(parent);
    is(
      siblings[siblings.indexOf(replacement) - 1],
      siblingBefore,
      "The previous sibling remains before the isolated branch"
    );
    is(
      siblings[siblings.indexOf(replacement) + 1],
      siblingAfter,
      "The next sibling remains after the isolated branch"
    );
  } finally {
    for (const tab of [...tabs, replacement]
      .filter(tab => tab?.isConnected)
      .reverse()) {
      service.detachTab(tab);
      await BrowserTestUtils.removeTab(tab);
    }
    await disableTreeTabs();
  }
});

add_task(
  async function private_isolation_cleanup_and_offline_tree_preservation() {
    const { ContextualIdentityService } = ChromeUtils.importESModule(
      "resource://gre/modules/ContextualIdentityService.sys.mjs"
    );
    const { PrivateTab } = ChromeUtils.importESModule(
      "resource:///modules/PrivateTab.sys.mjs"
    );
    const { TreeTabsStore } = ChromeUtils.importESModule(
      "resource:///modules/TreeTabsStore.sys.mjs"
    );
    await enableTreeTabs();
    const parent = gBrowser.addTrustedTab("about:blank?offline-parent", {
      userContextId: 0,
    });
    const child = gBrowser.addTrustedTab("about:blank?offline-child", {
      userContextId: 0,
    });
    await Promise.all(
      [parent, child].map(tab =>
        BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url =>
          url.includes("offline-")
        )
      )
    );
    gBrowser.TreeTabsService.attachTab(child, parent);
    TreeTabsStore.saveTabState(parent);
    TreeTabsStore.saveTabState(child);
    TreeTabsStore.saveWindowStructure(window);
    await disableTreeTabs();

    let currentParent = parent;
    let currentChild = child;
    try {
      const isolated = await TabIsolation.isolateTabs([currentParent]);
      currentParent = isolated.get(currentParent);
      currentChild = isolated.get(currentChild) || currentChild;

      await enableTreeTabs();
      await TestUtils.waitForCondition(
        () => gBrowser.TreeTabsService.getParent(currentChild) == currentParent,
        "Saved tree parentage survives isolation while TreeTabsService was disabled"
      );
      await disableTreeTabs();

      const privateTab = await PrivateTab.togglePrivate(window, currentParent);
      currentParent = privateTab;
      const privateIsoId = privateTab.userContextId;
      ok(
        ContextualIdentityService.getTabIsolation(privateIsoId)?.privateTab,
        "Toggling an isolated tab private allocates a privateTab isolation identity"
      );
      await BrowserTestUtils.removeTab(privateTab);
      currentParent = null;
      await TestUtils.waitForCondition(
        () => !ContextualIdentityService.getTabIsolation(privateIsoId),
        "Closing the last private tab purges privateTab isolation identities via clearData"
      );
    } finally {
      for (const tab of [currentChild, currentParent].filter(
        tab => tab?.isConnected
      )) {
        await BrowserTestUtils.removeTab(tab);
      }
      await disableTreeTabs({ strict: false });
    }
  }
);
