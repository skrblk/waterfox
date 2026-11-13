/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const GROUP_OPENING_URL = window.ISOLATION_TEST_URL ||
  "http://example.com/browser/waterfox/browser/components/tabbrowser/test/browser/file_tab_isolation.html";

async function groupOpeningSource() {
  const tab = gBrowser.addTrustedTab(GROUP_OPENING_URL + "?source", { userContextId: 0 });
  await BrowserTestUtils.switchTab(gBrowser, tab);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, GROUP_OPENING_URL + "?source");
  const group = gBrowser.addTabGroup([tab], {
    insertBefore: tab,
    strict: true,
    allowlist: [GROUP_OPENING_URL + "?allowed"],
    blocklist: [GROUP_OPENING_URL + "?blocked"],
  });
  return { tab, group };
}

async function cleanupGroupOpening(original) {
  for (const tab of [...gBrowser.tabs].reverse()) {
    if (!original.has(tab)) {
      gBrowser.TreeTabsService.detachTab(tab);
      await BrowserTestUtils.removeTab(tab);
    }
  }
}

add_task(async function strict_group_native_middle_click_uses_destination() {
  const original = new Set(gBrowser.tabs);
  try {
    const { tab: source, group } = await groupOpeningSource();
    for (const allowed of [true, false]) {
      await BrowserTestUtils.switchTab(gBrowser, source);
      const url = GROUP_OPENING_URL + (allowed ? "?allowed" : "?blocked");
      const opened = BrowserTestUtils.waitForNewTab(gBrowser, url);
      await SpecialPowers.spawn(source.linkedBrowser, [url], async url => {
        const link = content.document.getElementById("child");
        link.href = url;
        link.scrollIntoView();
        await new Promise(resolve => content.requestAnimationFrame(resolve));
        const rect = link.getBoundingClientRect();
        /* These are native test events in this disposable content window;
           widget/operating-system input is explicitly disabled. */
        for (const type of ["mousedown", "mouseup"]) {
          content.synthesizeMouseEvent(type,
            rect.x + rect.width / 2, rect.y + rect.height / 2,
            { button: 1, clickCount: 1, inputSource: content.MouseEvent.MOZ_SOURCE_MOUSE },
            { isDOMEventSynthesized: true, isWidgetEventSynthesized: false, isAsyncEnabled: false });
        }
      });
      const target = await opened;
      is(target.group, allowed ? group : null,
        `A real middle-click evaluates the ${allowed ? "allowed" : "blocked"} destination`);
      is(source.group, group, "Opening a link never reclassifies the source tab");
    }
  } finally {
    await cleanupGroupOpening(original);
  }
});

add_task(async function strict_group_window_open_uses_nonblank_initial_destination() {
  const original = new Set(gBrowser.tabs);
  try {
    const { tab: source, group } = await groupOpeningSource();
    for (const allowed of [true, false]) {
      await BrowserTestUtils.switchTab(gBrowser, source);
      const url = GROUP_OPENING_URL + (allowed ? "?allowed" : "?blocked");
      const opened = BrowserTestUtils.waitForNewTab(gBrowser, url);
      await SpecialPowers.spawn(source.linkedBrowser, [url], url => {
        content.open(url, "_blank");
      });
      const target = await opened;
      is(target.group, allowed ? group : null,
        `window.open uses its ${allowed ? "allowed" : "blocked"} URL despite the initial empty browser`);
    }
  } finally {
    await cleanupGroupOpening(original);
  }
});

add_task(async function strict_group_duplicate_uses_selected_history_entry() {
  const { SessionStore } = ChromeUtils.importESModule("resource:///modules/sessionstore/SessionStore.sys.mjs");
  const { TabStateFlusher } = ChromeUtils.importESModule("resource:///modules/sessionstore/TabStateFlusher.sys.mjs");
  const original = new Set(gBrowser.tabs);
  try {
    const { tab: source, group } = await groupOpeningSource();
    const allowed = GROUP_OPENING_URL + "?allowed";
    const blocked = GROUP_OPENING_URL + "?blocked";
    const loaded = BrowserTestUtils.browserLoaded(source.linkedBrowser, false, blocked);
    SessionStore.setTabState(source, { entries: [{ url: allowed }, { url: blocked }], index: 2 });
    await loaded;
    await TabStateFlusher.flush(source.linkedBrowser);
    is(source.group, group, "Restoring history into an existing tab retains membership");
    const previous = SessionStore.duplicateTab(window, source, -1, true);
    await BrowserTestUtils.browserLoaded(previous.linkedBrowser, false, allowed);
    is(previous.group, group, "Duplicating the allowed previous history entry joins the group");
    const current = SessionStore.duplicateTab(window, source, 0, true);
    await BrowserTestUtils.browserLoaded(current.linkedBrowser, false, blocked);
    is(current.group, null, "Duplicating the blocked current entry stays outside");
  } finally {
    await cleanupGroupOpening(original);
  }
});

add_task(async function strict_group_existing_entries_survive_replacement_and_adoption() {
  const { TabIsolation } = ChromeUtils.importESModule("resource:///modules/TabIsolation.sys.mjs");
  const { SessionStore } = ChromeUtils.importESModule("resource:///modules/sessionstore/SessionStore.sys.mjs");
  const { TabStateFlusher } = ChromeUtils.importESModule("resource:///modules/sessionstore/TabStateFlusher.sys.mjs");
  const original = new Set(gBrowser.tabs);
  let otherWindow;
  try {
    const { tab: source, group } = await groupOpeningSource();
    group.allowlist = [];
    group.blocklist = [];
    let replacement = (await TabIsolation.isolateTabs([source])).get(source);
    is(replacement.group, group, "Isolation replacement retains existing strict group membership");
    replacement = (await TabIsolation.leaveIsolation([replacement])).get(replacement);
    is(replacement.group, group, "Leaving isolation also retains existing membership");
    const opened = BrowserTestUtils.waitForNewWindow();
    OpenBrowserWindow();
    otherWindow = await opened;
    const moving = otherWindow.gBrowser.addTrustedTab(GROUP_OPENING_URL + "?blocked", { userContextId: 0 });
    await BrowserTestUtils.browserLoaded(moving.linkedBrowser, false, GROUP_OPENING_URL + "?blocked");
    await TabStateFlusher.flush(moving.linkedBrowser);
    const adopted = gBrowser.adoptTab(moving, { tabIndex: replacement._tPos });
    is(adopted.group, group, "Adopting an existing tab into a strict group is an explicit move");
    await TestUtils.waitForCondition(
      () =>
        JSON.parse(SessionStore.getTabState(adopted)).entries?.some(entry =>
          entry.url.includes("?blocked")
        ),
      "Waiting for adopted tab session state to transfer"
    );
    await BrowserTestUtils.removeTab(adopted);
    const undone = SessionStore.undoCloseTab(window, 0, window);
    opened_undone: {
      if (undone.hasAttribute("pending")) {
        await BrowserTestUtils.switchTab(gBrowser, undone);
      }
      if (undone.linkedBrowser.currentURI?.spec != GROUP_OPENING_URL + "?blocked") {
        await BrowserTestUtils.browserLoaded(
          undone.linkedBrowser,
          false,
          GROUP_OPENING_URL + "?blocked"
        );
      }
      break opened_undone;
    }
    is(undone.group, group, "Undo-close restores existing group membership without readmission");
  } finally {
    if (otherWindow && !otherWindow.closed) {
      await BrowserTestUtils.closeWindow(otherWindow);
    }
    await cleanupGroupOpening(original);
  }
});
