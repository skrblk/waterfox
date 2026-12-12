/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Basic tests for the page data service.
 */

const TEST_URL = "https://example.com/";
const TEST_URL2 = "https://example.com/browser";

add_task(async function test_pagedata_no_data() {
  let promise = PageDataService.once("page-data");

  await BrowserTestUtils.withNewTab(TEST_URL, async browser => {
    let pageData = await promise;
    Assert.equal(pageData.url, TEST_URL, "Should have returned the loaded URL");
    Assert.deepEqual(pageData.data, {}, "Should have returned no data");
    Assert.deepEqual(
      PageDataService.getCached(TEST_URL),
      pageData,
      "Should return the same data from the cache"
    );

    promise = PageDataService.once("page-data");
    BrowserTestUtils.startLoadingURIString(browser, TEST_URL2);
    await BrowserTestUtils.browserLoaded(browser, false, TEST_URL2);
    pageData = await promise;
    Assert.equal(
      pageData.url,
      TEST_URL2,
      "Should have returned the loaded URL"
    );
    Assert.deepEqual(pageData.data, {}, "Should have returned no data");
    Assert.deepEqual(
      PageDataService.getCached(TEST_URL2),
      pageData,
      "Should return the same data from the cache"
    );

    info("Test going back still triggers collection");

    promise = PageDataService.once("page-data");
    let locationChangePromise = BrowserTestUtils.waitForLocationChange(
      gBrowser,
      TEST_URL
    );
    browser.goBack();
    await locationChangePromise;
    pageData = await promise;

    Assert.equal(
      pageData.url,
      TEST_URL,
      "Should have returned the URL of the previous page"
    );
    Assert.deepEqual(pageData.data, {}, "Should have returned no data");
    Assert.deepEqual(
      PageDataService.getCached(TEST_URL),
      pageData,
      "Should return the same data from the cache"
    );
  });
});

add_task(async function test_pagedata_check_loaded_document() {
  const url = `${TEST_URL}?pagedata-check-loaded`;
  const firstCollection = PageDataService.once("page-data");
  await BrowserTestUtils.withNewTab(url, async browser => {
    Assert.equal(
      (await firstCollection).url,
      url,
      "The initial collection has completed"
    );
    Assert.equal(
      await SpecialPowers.spawn(browser, [], () => content.document.readyState),
      "complete",
      "The document has finished loading before the startup check"
    );
    const checkedCollection = PageDataService.once("page-data");
    browser.browsingContext.currentWindowGlobal
      .getActor("PageData")
      .sendAsyncMessage("PageData:CheckLoaded");
    Assert.equal(
      (await checkedCollection).url,
      url,
      "The startup check reports an already loaded document"
    );
  });
});

add_task(async function test_pagedata_parent_checks_source_privacy() {
  const { PrivateTab } = ChromeUtils.importESModule(
    "resource:///modules/PrivateTab.sys.mjs"
  );
  const { ContextualIdentityService } = ChromeUtils.importESModule(
    "resource://gre/modules/ContextualIdentityService.sys.mjs"
  );
  const tabs = [];
  const identities = [];
  let privateWindow;
  const verify = async (tab, label, expected) => {
    const browser = tab.linkedBrowser;
    const actor = browser.browsingContext.currentWindowGlobal.getActor(
      "PageData"
    );
    const originalCollect = actor.collectPageData;
    const url = `${TEST_URL}?parent-privacy=${encodeURIComponent(label)}`;
    let collections = 0;
    actor.collectPageData = async () => {
      collections++;
      return { url, data: {} };
    };
    try {
      await PageDataService.pageLoaded(actor, url);
      Assert.equal(collections, expected, label);
      Assert.equal(
        PageDataService.getCached(url)?.url ?? null,
        expected ? url : null,
        "Only an accepted source enters the page-data cache"
      );
    } finally {
      actor.collectPageData = originalCollect;
      PageDataService.unlockEntry(browser, url);
    }
  };
  try {
    const normal = await BrowserTestUtils.openNewForegroundTab(
      gBrowser,
      TEST_URL
    );
    tabs.push(normal);
    for (const privateTab of [false, true]) {
      identities.push(
        await ContextualIdentityService.createTabIsolation(
          privateTab ? PrivateTab.userContextId : 0,
          { privateTab }
        )
      );
    }
    for (const { id, label, expected } of [
      {
        id: PrivateTab.userContextId,
        label: "background private container",
        expected: 0,
      },
      {
        id: identities[0].userContextId,
        label: "ordinary isolation",
        expected: 1,
      },
      {
        id: identities[1].userContextId,
        label: "private isolation",
        expected: 0,
      },
    ]) {
      const tab = BrowserTestUtils.addTab(gBrowser, TEST_URL, {
        userContextId: id,
      });
      tabs.push(tab);
      await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, TEST_URL);
      Assert.equal(
        gBrowser.selectedTab,
        normal,
        "The ordinary tab remains selected"
      );
      await verify(tab, label, expected);
    }
    await BrowserTestUtils.switchTab(gBrowser, tabs[1]);
    await verify(normal, "ordinary source with a private tab selected", 1);
    privateWindow = await BrowserTestUtils.openNewBrowserWindow({
      private: true,
    });
    const privateTab = await BrowserTestUtils.openNewForegroundTab(
      privateWindow.gBrowser,
      TEST_URL
    );
    await verify(privateTab, "native private window", 0);
  } finally {
    if (privateWindow && !privateWindow.closed) {
      await BrowserTestUtils.closeWindow(privateWindow);
    }
    for (const tab of tabs.reverse()) {
      if (tab.isConnected && !tab.closing) {
        await BrowserTestUtils.removeTab(tab);
      }
    }
    for (const identity of identities) {
      ContextualIdentityService.removeTabIsolation(identity.userContextId);
    }
  }
});

add_task(async function test_pagedata_discards_collection_from_closed_tab() {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, TEST_URL);
  const browser = tab.linkedBrowser;
  const actor = browser.browsingContext.currentWindowGlobal.getActor(
    "PageData"
  );
  const originalCollect = actor.collectPageData;
  const url = `${TEST_URL}?closed-during-page-data-collection`;
  let release;
  const pending = new Promise(resolve => {
    release = resolve;
  });
  let collections = 0;
  actor.collectPageData = () => {
    collections++;
    return pending;
  };
  try {
    const collection = PageDataService.pageLoaded(actor, url);
    Assert.equal(
      collections,
      1,
      "Collection starts before closing the source"
    );
    await BrowserTestUtils.removeTab(tab);
    release({ url, data: {} });
    await collection;
    Assert.equal(
      PageDataService.getCached(url),
      null,
      "The closed source is not cached"
    );
  } finally {
    release(null);
    actor.collectPageData = originalCollect;
    PageDataService.unlockEntry(browser, url);
    if (tab.isConnected && !tab.closing) {
      await BrowserTestUtils.removeTab(tab);
    }
  }
});
