/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

add_task(async function linked_entries_resolve_extension_content_operations() {
  const { LinkedTabs } = ChromeUtils.importESModule("resource:///modules/LinkedTabs.sys.mjs");
  const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
  const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
  const originalTabs = new Set(gBrowser.tabs);
  const directory = PathUtils.join(PathUtils.profileDir,
    "linked-tab-extension-" + Services.uuid.generateUUID().toString().slice(1, -1));
  const addonId = "linked-tab-native-test@waterfox.invalid";
  const url = window.ISOLATION_TEST_URL ||
    "http://example.com/browser/waterfox/browser/components/tabbrowser/test/browser/file_tab_isolation.html";
  let addon;
  try {
    const source = gBrowser.addTrustedTab(url, { userContextId: 0 });
    await BrowserTestUtils.switchTab(gBrowser, source);
    await BrowserTestUtils.browserLoaded(source.linkedBrowser, false, url);
    await SpecialPowers.spawn(source.linkedBrowser, [], () => {
      content.wrappedJSObject.linkedExtensionValue = 7;
    });
    const alias = LinkedTabs.copy(source);
    await ExtensionParent.apiManager.lazyInit();
    const helpers = ExtensionParent.apiManager.global;
    const aliasId = helpers.tabTracker.getId(alias);
    is(helpers.getContentTabForTab(alias), source, "Extension targeting resolves the live owner");
    is(helpers.getContentBrowserForTab(alias), source.linkedBrowser, "Extension wrappers use the live browser");

    await IOUtils.makeDirectory(directory);
    await IOUtils.writeUTF8(PathUtils.join(directory, "manifest.json"), JSON.stringify({
      manifest_version: 2,
      name: "Linked tab API regression",
      version: "1.0",
      browser_specific_settings: { gecko: { id: addonId } },
      permissions: ["tabs", "<all_urls>"],
      background: { scripts: ["background.js"], persistent: true },
    }));
    await IOUtils.writeUTF8(PathUtils.join(directory, "background.js"), `
      (async () => {
        try {
          const id = ${JSON.stringify(aliasId)};
          const originalURL = ${JSON.stringify(url)};
          const changedURL = originalURL + "?linked-extension";
          const waitForURL = async expected => {
            for (let i = 0; i < 200; i++) {
              const tab = await browser.tabs.get(id);
              if (tab.url === expected && tab.status === "complete") return;
              await new Promise(resolve => setTimeout(resolve, 50));
            }
            throw new Error("Timed out waiting for linked navigation");
          };
          const result = { firstURL: (await browser.tabs.get(id)).url };
          result.value = (await browser.tabs.executeScript(id, {
            code: "++window.wrappedJSObject.linkedExtensionValue"
          }))[0];
          await browser.tabs.executeScript(id, { code:
            "browser.runtime.onMessage.addListener(() => Promise.resolve({value: window.wrappedJSObject.linkedExtensionValue, url: location.href}));"
          });
          result.message = await browser.tabs.sendMessage(id, { linked: true });
          await browser.tabs.update(id, { url: changedURL });
          await waitForURL(changedURL);
          result.changedURL = (await browser.tabs.executeScript(id, {code: "location.href"}))[0];
          await browser.tabs.goBack(id);
          await waitForURL(originalURL);
          result.backURL = (await browser.tabs.get(id)).url;
          await browser.tabs.goForward(id);
          await waitForURL(changedURL);
          result.forwardURL = (await browser.tabs.get(id)).url;
          await browser.tabs.reload(id);
          await waitForURL(changedURL);
          result.reloadedURL = (await browser.tabs.executeScript(id, {code: "location.href"}))[0];
          document.title = JSON.stringify({ done: true, result });
        } catch (error) {
          document.title = JSON.stringify({ done: true, error: String(error), stack: error.stack });
        }
      })();
    `);
    const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
    file.initWithPath(directory);
    addon = await AddonManager.installTemporaryAddon(file);
    let background;
    await TestUtils.waitForCondition(() => {
      background = ExtensionParent.GlobalManager.extensionMap.get(addonId)?.backgroundContext?.xulBrowser;
      return background;
    }, "The temporary test extension has a background page");
    let receipt;
    for (let attempt = 0; attempt < 300 && !receipt?.done; attempt++) {
      const title = await SpecialPowers.spawn(background, [], () => content.document.title);
      try { receipt = JSON.parse(title); } catch {}
      if (!receipt?.done) await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (!receipt?.done) throw new Error("Extension content operations timed out");
    ok(!receipt.error, receipt.error || "Extension operations succeed");
    if (receipt.error) {
      info(receipt.stack || "");
      return;
    }
    const result = receipt.result;
    is(result.firstURL, url, "tabs.get reports the shared page URL");
    is(result.value, 8, "Script injection addresses the existing live object");
    is(result.message.value, 8, "Tab messaging reaches the same content receiver");
    is(result.message.url, url, "Messaging resolves the live document");
    is(result.changedURL, url + "?linked-extension", "Background update navigates the shared page");
    is(result.backURL, url, "Back uses the shared navigation history");
    is(result.forwardURL, url + "?linked-extension", "Forward uses the shared navigation history");
    is(result.reloadedURL, result.changedURL, "Reload operates on the shared page");
    is(LinkedTabs.getOwner(alias), source, "Background extension operations do not change the active entry");
    is(alias.linkedBrowser.currentURI.spec, "about:blank", "The alias slot never becomes a second loaded page");
  } finally {
    await addon?.uninstall();
    for (const tab of [...gBrowser.tabs].reverse()) {
      if (!originalTabs.has(tab)) await BrowserTestUtils.removeTab(tab);
    }
    await IOUtils.remove(directory, { recursive: true, ignoreAbsent: true });
  }
});
