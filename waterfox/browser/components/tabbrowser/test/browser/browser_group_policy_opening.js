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

function startLocalPolicyHTTPServer() {
  const ServerSocket = Components.Constructor(
    "@mozilla.org/network/server-socket;1",
    "nsIServerSocket",
    "init"
  );
  const BinaryInputStream = Components.Constructor(
    "@mozilla.org/binaryinputstream;1",
    "nsIBinaryInputStream",
    "setInputStream"
  );
  const socket = new ServerSocket(-1, true, -1);
  const port = socket.port;
  const pageHTML = `<!doctype html><html><head><meta charset="utf-8"><title>Policy Host Page</title></head><body>
    <a id="child" href="/">Child</a>
    <a id="blank" href="/" target="_blank">Blank</a>
    <a id="noopener" href="/" target="_blank" rel="noopener">Noopener</a>
    <form id="blankform" method="get" target="_blank" action="/"><input name="q" value="1"><button id="submit" type="submit">Go</button></form>
  </body></html>`;

  socket.asyncListen({
    onSocketAccepted(_serv, transport) {
      const input = transport.openInputStream(0, 0, 0);
      const output = transport.openOutputStream(0, 0, 0);
      const pump = Cc["@mozilla.org/network/input-stream-pump;1"].createInstance(
        Ci.nsIInputStreamPump
      );
      let raw = "";
      pump.init(input, 0, 0, false);
      pump.asyncRead({
        onStartRequest() {},
        onDataAvailable(_req, stream, _offset, count) {
          const bis = new BinaryInputStream(stream);
          raw += bis.readBytes(count);
          if (!raw.includes("\r\n\r\n")) {
            return;
          }
          const requestLine = raw.split("\r\n", 1)[0] || "GET / HTTP/1.1";
          const reqPath = requestLine.split(" ")[1] || "/";
          let response;
          if (reqPath.startsWith("/redirect?to=")) {
            const target = decodeURIComponent(
              reqPath.slice("/redirect?to=".length)
            );
            response =
              `HTTP/1.1 302 Found\r\n` +
              `Location: ${target}\r\n` +
              `Content-Length: 0\r\n` +
              `Connection: close\r\n\r\n`;
          } else {
            const bytes = new TextEncoder().encode(pageHTML);
            response =
              `HTTP/1.1 200 OK\r\n` +
              `Content-Type: text/html; charset=utf-8\r\n` +
              `Content-Length: ${bytes.length}\r\n` +
              `Connection: close\r\n\r\n` +
              pageHTML;
          }
          output.write(response, response.length);
          output.close();
          input.close();
        },
        onStopRequest() {},
      });
    },
    onStopListening() {},
  });

  return {
    port,
    url(host, path = "/") {
      return `http://${host}:${port}${path}`;
    },
    close() {
      socket.close();
    },
  };
}

add_task(
  async function nonstrict_hostname_blocklist_excludes_inside_opens_and_redirects_while_preserving_intentional_adds() {
    const { SessionStore } = ChromeUtils.importESModule(
      "resource:///modules/sessionstore/SessionStore.sys.mjs"
    );
    const { TabStateFlusher } = ChromeUtils.importESModule(
      "resource:///modules/sessionstore/TabStateFlusher.sys.mjs"
    );
    const original = new Set(gBrowser.tabs);
    const server = startLocalPolicyHTTPServer();
    await SpecialPowers.pushPrefEnv({
      set: [
        [
          "network.dns.localDomains",
          "source.example,allowed.example,blocked.example,www.blocked.example,exact.example,sub.exact.example,redirect.example",
        ],
        ["dom.disable_open_during_load", false],
      ],
    });

    try {
      const sourceURL = server.url("source.example", "/source");
      const source = gBrowser.addTrustedTab(sourceURL, { userContextId: 0 });
      await BrowserTestUtils.switchTab(gBrowser, source);
      await BrowserTestUtils.browserLoaded(
        source.linkedBrowser,
        false,
        sourceURL
      );

      // Normal (non-strict!) group with hostname blocklist only.
      const group = gBrowser.addTabGroup([source], {
        insertBefore: source,
        noncontiguous: true,
        strict: false,
        blocklist: ["blocked.example", "=exact.example"],
        label: "NonStrict Blocklist",
      });
      ok(!group.strict, "Group uses normal non-strict mode");

      const clickInSource = async (elementId, href, button = 0) => {
        await BrowserTestUtils.switchTab(gBrowser, source);
        await SpecialPowers.spawn(
          source.linkedBrowser,
          [elementId, href, button],
          async (id, targetHref, btn) => {
            const el = content.document.getElementById(id);
            if (el.tagName == "FORM") {
              el.action = targetHref;
              content.document.getElementById("submit").click();
              return;
            }
            el.href = targetHref;
            el.scrollIntoView();
            await new Promise(resolve => content.requestAnimationFrame(resolve));
            const rect = el.getBoundingClientRect();
            for (const type of ["mousedown", "mouseup"]) {
              content.synthesizeMouseEvent(
                type,
                rect.x + rect.width / 2,
                rect.y + rect.height / 2,
                {
                  button: btn,
                  clickCount: 1,
                  inputSource: content.MouseEvent.MOZ_SOURCE_MOUSE,
                },
                {
                  isDOMEventSynthesized: true,
                  isWidgetEventSynthesized: false,
                  isAsyncEnabled: false,
                }
              );
            }
          }
        );
      };

      // 1. Middle-click on blocked subdomain (www.blocked.example), exact host, allowed sub-host, and unblocked host.
      for (const [url, shouldJoin, desc] of [
        [
          server.url("www.blocked.example", "/watch?v=1"),
          false,
          "Middle-clicked subdomain of blacklisted hostname stays outside non-strict group",
        ],
        [
          server.url("blocked.example", "/root"),
          false,
          "Middle-clicked apex blacklisted hostname stays outside non-strict group",
        ],
        [
          server.url("exact.example", "/only-apex"),
          false,
          "Exact-host rule (=exact.example) excludes apex host",
        ],
        [
          server.url("sub.exact.example", "/sub-allowed"),
          true,
          "Exact-host rule (=exact.example) admits subdomains",
        ],
        [
          server.url("allowed.example", "/article"),
          true,
          "Unlisted hostname joins non-strict group normally",
        ],
      ]) {
        const opened = BrowserTestUtils.waitForNewTab(gBrowser, url);
        await clickInSource("child", url, 1);
        const tab = await opened;
        is(tab.group, shouldJoin ? group : null, desc);
      }

      // 2. Left-click target="_blank" and target="_blank" rel="noopener".
      for (const id of ["blank", "noopener"]) {
        const url = server.url("www.blocked.example", `/${id}`);
        const opened = BrowserTestUtils.waitForNewTab(gBrowser, url);
        await clickInSource(id, url, 0);
        const tab = await opened;
        is(
          tab.group,
          null,
          `Left-click ${id} to blacklisted hostname is not added to the group`
        );
      }

      // 3. HTTP 302 redirect from unlisted host to blacklisted hostname vs allowed hostname.
      const blockedLanding = server.url("www.blocked.example", "/redirected");
      const redirectToBlocked = server.url(
        "redirect.example",
        `/redirect?to=${encodeURIComponent(blockedLanding)}`
      );
      const redirectedBlockedPromise = BrowserTestUtils.waitForNewTab(
        gBrowser,
        blockedLanding
      );
      await clickInSource("child", redirectToBlocked, 1);
      const redirectedBlockedTab = await redirectedBlockedPromise;
      await TestUtils.waitForCondition(
        () => !redirectedBlockedTab.group,
        "Redirected tab to blacklisted hostname is removed from the group"
      );
      is(
        redirectedBlockedTab.group,
        null,
        "HTTP 302 redirect to blacklisted hostname does not stay in the group"
      );

      const allowedLanding = server.url("allowed.example", "/redirected-ok");
      const redirectToAllowed = server.url(
        "redirect.example",
        `/redirect?to=${encodeURIComponent(allowedLanding)}`
      );
      const redirectedAllowedPromise = BrowserTestUtils.waitForNewTab(
        gBrowser,
        allowedLanding
      );
      await clickInSource("child", redirectToAllowed, 1);
      const redirectedAllowedTab = await redirectedAllowedPromise;
      is(
        redirectedAllowedTab.group,
        group,
        "HTTP 302 redirect to unlisted hostname stays in the non-strict group"
      );

      // 4. Blank-first window.open("", "_blank") + location assignment, and <form target="_blank">.
      const jsBlockedURL = server.url("www.blocked.example", "/js-blank-open");
      const jsTabEvent = BrowserTestUtils.waitForEvent(
        gBrowser.tabContainer,
        "TabOpen"
      );
      await BrowserTestUtils.switchTab(gBrowser, source);
      await SpecialPowers.spawn(
        source.linkedBrowser,
        [jsBlockedURL],
        targetURL => {
          const popup = content.open("", "_blank");
          popup.location.href = targetURL;
        }
      );
      const { target: jsPopupTab } = await jsTabEvent;
      await BrowserTestUtils.browserLoaded(
        jsPopupTab.linkedBrowser,
        false,
        jsBlockedURL
      );
      is(
        jsPopupTab.group,
        null,
        "Blank-first window.open navigating to blacklisted hostname leaves the group"
      );

      const formBlockedURL = server.url("blocked.example", "/form-submit?q=1");
      const formTabEvent = BrowserTestUtils.waitForEvent(
        gBrowser.tabContainer,
        "TabOpen"
      );
      await clickInSource(
        "blankform",
        server.url("blocked.example", "/form-submit"),
        0
      );
      const { target: formTab } = await formTabEvent;
      await BrowserTestUtils.browserLoaded(
        formTab.linkedBrowser,
        false,
        formBlockedURL
      );
      is(
        formTab.group,
        null,
        "form[target=_blank] submitting to blacklisted hostname leaves the group"
      );

      // 5. Tab context menu "New Tab Below" (#context_openANewTab) from inside group vs Group menu "New tab in group".
      const tabMenuOpen = BrowserTestUtils.waitForEvent(
        gBrowser.tabContainer,
        "TabOpen"
      );
      TabContextMenu.contextTab = source;
      gBrowser.addAdjacentNewTab(source);
      const { target: adjacentTab } = await tabMenuOpen;
      const typedBlockedURL = server.url("www.blocked.example", "/typed-below");
      const adjacentLoaded = BrowserTestUtils.browserLoaded(
        adjacentTab.linkedBrowser,
        false,
        typedBlockedURL
      );
      adjacentTab.linkedBrowser.loadURI(Services.io.newURI(typedBlockedURL), {
        triggeringPrincipal:
          Services.scriptSecurityManager.getSystemPrincipal(),
      });
      await adjacentLoaded;
      is(
        adjacentTab.group,
        null,
        "Blank tab opened from a grouped tab leaves the group when its first destination is blacklisted"
      );

      // Intentional addition 1: Group editor "New tab in group" (#tabGroupEditor_addNewTabInGroup) keeps blacklisted destination.
      gBrowser.tabGroupMenu.openEditModal(group);
      await TestUtils.waitForCondition(
        () => gBrowser.tabGroupMenu.panel.state == "open"
      );
      const explicitNewTabEvent = BrowserTestUtils.waitForEvent(
        gBrowser.tabContainer,
        "TabOpen"
      );
      const groupMenuClosed = BrowserTestUtils.waitForPopupEvent(
        gBrowser.tabGroupMenu.panel,
        "hidden"
      );
      document.getElementById("tabGroupEditor_addNewTabInGroup").doCommand();
      const { target: explicitGroupNewTab } = await explicitNewTabEvent;
      await groupMenuClosed;
      const explicitTypedURL = server.url(
        "www.blocked.example",
        "/explicit-new-tab-in-group"
      );
      const explicitLoaded = BrowserTestUtils.browserLoaded(
        explicitGroupNewTab.linkedBrowser,
        false,
        explicitTypedURL
      );
      explicitGroupNewTab.linkedBrowser.loadURI(
        Services.io.newURI(explicitTypedURL),
        {
          triggeringPrincipal:
            Services.scriptSecurityManager.getSystemPrincipal(),
        }
      );
      await explicitLoaded;
      is(
        explicitGroupNewTab.group,
        group,
        "Explicit 'New tab in group' keeps a blacklisted hostname inside the group"
      );

      // Intentional addition 2: Existing ungrouped tab on blacklisted hostname explicitly added via group.addTabs / context menu, then navigated in-tab.
      const standaloneBlockedURL = server.url(
        "www.blocked.example",
        "/standalone"
      );
      const standaloneBlocked = gBrowser.addTrustedTab(standaloneBlockedURL, {
        userContextId: 0,
      });
      await BrowserTestUtils.browserLoaded(
        standaloneBlocked.linkedBrowser,
        false,
        standaloneBlockedURL
      );
      is(standaloneBlocked.group, null, "Standalone tab starts ungrouped");
      group.addTabs([standaloneBlocked]);
      is(
        standaloneBlocked.group,
        group,
        "Intentionally adding an existing blacklisted tab to the group succeeds"
      );
      const inTabNextURL = server.url("www.blocked.example", "/next-video");
      const inTabLoaded = BrowserTestUtils.browserLoaded(
        standaloneBlocked.linkedBrowser,
        false,
        inTabNextURL
      );
      standaloneBlocked.linkedBrowser.loadURI(
        Services.io.newURI(inTabNextURL),
        {
          triggeringPrincipal:
            Services.scriptSecurityManager.getSystemPrincipal(),
        }
      );
      await inTabLoaded;
      is(
        standaloneBlocked.group,
        group,
        "Subsequent in-tab navigation on a blacklisted hostname retains intentional group membership"
      );

      // Intentional addition 3: Creating a brand-new group from a blacklisted tab.
      const freshBlockedURL = server.url("blocked.example", "/fresh-group");
      const freshBlocked = gBrowser.addTrustedTab(freshBlockedURL, {
        userContextId: 0,
      });
      await BrowserTestUtils.browserLoaded(
        freshBlocked.linkedBrowser,
        false,
        freshBlockedURL
      );
      const secondGroup = gBrowser.addTabGroup([freshBlocked], {
        insertBefore: freshBlocked,
        noncontiguous: true,
        blocklist: ["blocked.example"],
      });
      is(
        freshBlocked.group,
        secondGroup,
        "Creating a new group with a blacklisted tab succeeds"
      );

      // Intentional addition 4: Dropping a blacklisted link directly onto the group's header via loadTabs({ tabGroup, preserveGroupMembership: true }).
      const droppedBlockedURL = server.url(
        "www.blocked.example",
        "/dropped-on-group"
      );
      const [droppedTab] = gBrowser.loadTabs([droppedBlockedURL], {
        inBackground: true,
        replace: false,
        tabGroup: group,
        preserveGroupMembership: true,
        triggeringPrincipal:
          Services.scriptSecurityManager.getSystemPrincipal(),
      });
      await BrowserTestUtils.browserLoaded(
        droppedTab.linkedBrowser,
        false,
        droppedBlockedURL
      );
      is(
        droppedTab.group,
        group,
        "Intentionally dropping/loading a blacklisted link into a group keeps it in the group"
      );

      // Intentional addition 5: Undo-close of an intentionally grouped blacklisted tab restores it into the group.
      await TabStateFlusher.flush(standaloneBlocked.linkedBrowser);
      await BrowserTestUtils.removeTab(standaloneBlocked);
      const restoredBlocked = SessionStore.undoCloseTab(window, 0, window);
      if (restoredBlocked.hasAttribute("pending")) {
        await BrowserTestUtils.switchTab(gBrowser, restoredBlocked);
      }
      if (restoredBlocked.linkedBrowser.currentURI?.spec != inTabNextURL) {
        await BrowserTestUtils.browserLoaded(
          restoredBlocked.linkedBrowser,
          false,
          inTabNextURL
        );
      }
      is(
        restoredBlocked.group,
        group,
        "Undo-close preserves intentional group membership of a blacklisted hostname"
      );
    } finally {
      server.close();
      await SpecialPowers.popPrefEnv();
      await cleanupGroupOpening(original);
    }
  }
);
