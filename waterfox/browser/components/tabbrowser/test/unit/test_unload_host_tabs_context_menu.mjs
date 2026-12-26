/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import test from "node:test";

import {
  WfTabAuthority,
  formatUnloadHostDisplay,
  getTabHostInfo,
  getUnloadableHostTabs,
} from "../../WfTabAuthority.sys.mjs";
import { TreeTabsUI } from "../../TreeTabsUI.sys.mjs";

function makeURI(spec) {
  const parsed = new URL(spec);
  const scheme = parsed.protocol.replace(/:$/, "").toLowerCase();
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  return {
    spec: parsed.href,
    scheme,
    host,
    asciiHost: host,
    displayHost: host,
    schemeIs(s) {
      return scheme === String(s || "").toLowerCase();
    },
  };
}

function makeTab(
  win,
  {
    label = "",
    url = "https://docs.example.com/",
    loaded = true,
    remote = true,
    pinned = false,
    selected = false,
    multiselected = false,
    closing = false,
    isPrivate = false,
    isSeparator = false,
    lazyUrl = "",
    group = null,
    splitview = null,
  } = {}
) {
  const attrs = new Map();
  if (!loaded) {
    attrs.set("pending", "true");
  }
  if (isPrivate) {
    attrs.set("waterfox-private", "true");
  }
  if (isSeparator) {
    attrs.set("data-tab-separator", "true");
  }
  const tab = {
    label,
    localName: "tab",
    documentGlobal: win,
    ownerGlobal: win,
    pinned,
    selected,
    multiselected,
    closing,
    discarded: !loaded,
    group,
    splitview,
    dataset: {},
    linkedPanel: loaded ? `panel-${label || Math.random()}` : "",
    linkedBrowser: loaded
      ? { isRemoteBrowser: remote, currentURI: makeURI(url) }
      : { isRemoteBrowser: false, currentURI: { spec: "about:blank", schemeIs: s => s === "about" } },
    __SS_lazyData: !loaded ? { url: lazyUrl || url } : null,
    hasAttribute: k => attrs.has(k),
    getAttribute: k => (attrs.has(k) ? attrs.get(k) : null),
    setAttribute: (k, v) => attrs.set(k, String(v)),
    removeAttribute: k => attrs.delete(k),
    toggleAttribute: (k, force) => {
      const next = force === undefined ? !attrs.has(k) : Boolean(force);
      if (next) {
        attrs.set(k, "true");
      } else {
        attrs.delete(k);
      }
      return next;
    },
  };
  return tab;
}

function makeWindow({ isPrivate = false } = {}) {
  const unloadedCalls = [];
  const win = {
    closed: false,
    isPrivate,
    gBrowser: {
      tabs: [],
      selectedTab: null,
      isTabSeparator: tab => Boolean(tab?.hasAttribute?.("data-tab-separator")),
      explicitUnloadTabs(tabs) {
        unloadedCalls.push([...tabs]);
        for (const tab of tabs) {
          const preservedUrl = tab.linkedBrowser?.currentURI?.spec || "";
          tab.linkedPanel = "";
          tab.discarded = true;
          tab.setAttribute("pending", "true");
          tab.__SS_lazyData = { url: preservedUrl };
          tab.linkedBrowser = {
            isRemoteBrowser: false,
            currentURI: { spec: "about:blank", schemeIs: s => s === "about" },
          };
        }
      },
    },
  };
  return { win, unloadedCalls };
}

test("getTabHostInfo extracts clean HTTP(S) hostnames, resolves lazy URLs, and rejects system/non-HTTP(S)/invalid URLs", () => {
  const { win } = makeWindow();

  const httpsTab = makeTab(win, { url: "https://Docs.Example.COM:8443/guide?q=1" });
  assert.deepEqual(getTabHostInfo(httpsTab), {
    asciiHost: "docs.example.com",
    displayHost: "docs.example.com",
  });

  const lazyTab = makeTab(win, {
    url: "http://sub.example.org/page",
    loaded: false,
    lazyUrl: "http://Sub.Example.ORG/lazy-target",
  });
  assert.deepEqual(
    getTabHostInfo(lazyTab, {
      getLazyTabUrl: t => t.__SS_lazyData?.url || "",
    }),
    {
      asciiHost: "sub.example.org",
      displayHost: "sub.example.org",
    }
  );

  for (const nonHttpUrl of [
    "about:preferences",
    "about:blank",
    "chrome://browser/content/browser.xhtml",
    "moz-extension://12345678-1234-1234-1234-1234567890ab/popup.html",
    "file:///tmp/local.html",
    "data:text/html,<h1>hi</h1>",
    "javascript:void(0)",
  ]) {
    const sysTab = {
      linkedPanel: "panel-sys",
      linkedBrowser: {
        isRemoteBrowser: false,
        currentURI: {
          spec: nonHttpUrl,
          scheme: nonHttpUrl.split(":")[0],
          schemeIs: s => s === nonHttpUrl.split(":")[0],
        },
      },
    };
    assert.equal(getTabHostInfo(sysTab), null, `Must reject ${nonHttpUrl}`);
  }

  const invalidLazyTab = {
    linkedPanel: "",
    __SS_lazyData: { url: ":::not-a-valid-url:::" },
  };
  assert.equal(getTabHostInfo(invalidLazyTab), null);
  assert.equal(getTabHostInfo(null), null);

  assert.equal(formatUnloadHostDisplay("docs.example.com"), "docs.example.com");
  const longHost = "very-long-subdomain-name-for-testing.example.com";
  const truncated = formatUnloadHostDisplay(longHost);
  assert.equal(truncated.length, 36);
  assert.ok(truncated.endsWith("\u2026"));
});

test("getUnloadableHostTabs returns 0 when only active/selected, pinned, separator, or already-unloaded tabs exist for host", () => {
  const { win } = makeWindow();
  const activeHostTab = makeTab(win, {
    label: "active",
    url: "https://docs.example.com/active",
    selected: true,
  });
  const pinnedHostTab = makeTab(win, {
    label: "pinned",
    url: "https://docs.example.com/pinned",
    pinned: true,
  });
  const multiSelectedHostTab = makeTab(win, {
    label: "multi",
    url: "https://docs.example.com/multi",
    multiselected: true,
  });
  const splitActiveHostTab = makeTab(win, {
    label: "split",
    url: "https://docs.example.com/split",
    splitview: { hasActiveTab: true },
  });
  const unloadedHostTab = makeTab(win, {
    label: "unloaded",
    url: "https://docs.example.com/unloaded",
    loaded: false,
  });
  const separatorTab = makeTab(win, {
    label: "sep",
    url: "https://docs.example.com/sep",
    isSeparator: true,
  });
  const otherHostLoaded = makeTab(win, {
    label: "other",
    url: "https://other.example.com/1",
  });

  win.gBrowser.tabs = [
    pinnedHostTab,
    activeHostTab,
    multiSelectedHostTab,
    splitActiveHostTab,
    unloadedHostTab,
    separatorTab,
    otherHostLoaded,
  ];
  win.gBrowser.selectedTab = activeHostTab;

  for (const ctx of [activeHostTab, pinnedHostTab, unloadedHostTab]) {
    const res = getUnloadableHostTabs(win, ctx);
    assert.equal(res.hostInfo?.asciiHost, "docs.example.com");
    assert.deepEqual(res.tabs, []);
  }
});

test("Unload host tabs unloads matching loaded window tabs while respecting pinned, active/selected, privacy, LinkedTabs aliases, lazy URLs, groups, and TreeTabs hierarchy", async () => {
  const { win, unloadedCalls } = makeWindow();
  const { win: otherWin } = makeWindow();

  const group = { id: "grp-docs", tabs: [] };
  const activeTab = makeTab(win, {
    label: "active-docs",
    url: "https://docs.example.com/reading-now",
    selected: true,
    group,
  });
  const pinnedDocs = makeTab(win, {
    label: "pinned-docs",
    url: "https://docs.example.com/home",
    pinned: true,
  });
  const bgDocs1 = makeTab(win, {
    label: "bg-docs-1",
    url: "https://docs.example.com/api",
    group,
  });
  const bgDocs2 = makeTab(win, {
    label: "bg-docs-2",
    url: "https://docs.example.com/reference",
    group,
  });
  const alreadyUnloadedDocs = makeTab(win, {
    label: "lazy-docs",
    url: "https://docs.example.com/cold",
    loaded: false,
  });
  const privateDocsTab = makeTab(win, {
    label: "private-docs",
    url: "https://docs.example.com/private-note",
    isPrivate: true,
  });
  const otherHostTab = makeTab(win, {
    label: "mail",
    url: "https://mail.example.com/inbox",
  });
  const otherWinDocsTab = makeTab(otherWin, {
    label: "other-win-docs",
    url: "https://docs.example.com/other-window",
  });
  // LinkedTabs alias in win pointing to bgDocs1 (must deduplicate) and alias pointing to otherWinDocsTab (must stay window-local)
  const localAlias = makeTab(win, {
    label: "alias-local",
    url: "https://docs.example.com/api",
    loaded: false,
  });
  const crossWinAlias = makeTab(win, {
    label: "alias-cross-win",
    url: "https://docs.example.com/other-window",
    loaded: false,
  });
  win.gBrowser.LinkedTabs = {
    getOwner(tab) {
      if (tab === localAlias) {
        return bgDocs1;
      }
      if (tab === crossWinAlias) {
        return otherWinDocsTab;
      }
      return tab;
    },
  };

  group.tabs.push(activeTab, bgDocs1, bgDocs2);
  win.gBrowser.tabs = [
    pinnedDocs,
    activeTab,
    bgDocs1,
    bgDocs2,
    alreadyUnloadedDocs,
    privateDocsTab,
    otherHostTab,
    localAlias,
    crossWinAlias,
  ];
  win.gBrowser.selectedTab = activeTab;

  // Wire parent/child relationships in a simple tree stub + verify TreeTabsUI context menu never hides #context_unloadHostTabs
  const treeParents = new Map([
    [bgDocs1, activeTab],
    [bgDocs2, bgDocs1],
  ]);
  const unloadHostMenuItem = makeTab(win, { label: "menuitem" });
  unloadHostMenuItem.hidden = false;
  win.document = {
    getElementById(id) {
      if (id === "context_unloadHostTabs") {
        return unloadHostMenuItem;
      }
      return null;
    },
  };
  const treeUi = TreeTabsUI.createController(win, {
    TreeTabsService: {
      getParent: t => treeParents.get(t) || null,
      getChildren: t =>
        [...treeParents.entries()]
          .filter(([, p]) => p === t)
          .map(([c]) => c),
    },
  });
  treeUi._updateTreeContextMenuVisibility();
  assert.equal(
    unloadHostMenuItem.hidden,
    false,
    "TreeTabsUI context-menu filtering must never hide #context_unloadHostTabs"
  );

  // Right-clicking an already-unloaded docs.example.com tab still finds [bgDocs1, bgDocs2]
  const fromLazy = WfTabAuthority.getUnloadableHostTabs(win, alreadyUnloadedDocs);
  assert.equal(fromLazy.hostInfo?.asciiHost, "docs.example.com");
  assert.deepEqual(fromLazy.tabs, [bgDocs1, bgDocs2]);

  // Right-clicking the private docs.example.com tab only matches private tabs (and never normal tabs)
  const fromPrivate = WfTabAuthority.getUnloadableHostTabs(win, privateDocsTab);
  assert.deepEqual(fromPrivate.tabs, [privateDocsTab]);

  // Unload from activeTab context -> unloads [bgDocs1, bgDocs2], preserving active, pinned, private, other-host, lazy URL, group, and tree links
  const { tabs: toUnload } = getUnloadableHostTabs(win, activeTab);
  assert.deepEqual(toUnload, [bgDocs1, bgDocs2]);
  win.gBrowser.explicitUnloadTabs(toUnload);

  assert.equal(unloadedCalls.length, 1);
  assert.deepEqual(unloadedCalls[0], [bgDocs1, bgDocs2]);
  assert.equal(activeTab.discarded, false, "Active tab stays loaded");
  assert.equal(pinnedDocs.discarded, false, "Pinned tab stays loaded");
  assert.equal(privateDocsTab.discarded, false, "Private tab stays untouched");
  assert.equal(otherHostTab.discarded, false, "Non-matching host tab stays loaded");
  assert.equal(otherWinDocsTab.discarded, false, "Other window tab stays loaded");

  assert.equal(bgDocs1.discarded, true);
  assert.equal(bgDocs2.discarded, true);
  assert.equal(bgDocs1.__SS_lazyData?.url, "https://docs.example.com/api");
  assert.equal(bgDocs2.__SS_lazyData?.url, "https://docs.example.com/reference");
  assert.equal(bgDocs1.group, group);
  assert.equal(bgDocs2.group, group);
  assert.equal(treeParents.get(bgDocs1), activeTab);
  assert.equal(treeParents.get(bgDocs2), bgDocs1);

  // Subsequent check now reports 0 unloadable tabs for docs.example.com
  assert.deepEqual(getUnloadableHostTabs(win, activeTab).tabs, []);
});
