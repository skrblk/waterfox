/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

add_task(async function isolation_cookie_store_round_trip() {
  const { ContextualIdentityService } = ChromeUtils.importESModule(
    "resource://gre/modules/ContextualIdentityService.sys.mjs"
  );
  const { ExtensionParent } = ChromeUtils.importESModule(
    "resource://gre/modules/ExtensionParent.sys.mjs"
  );
  const manager = ExtensionParent.apiManager;
  await manager.lazyInit();
  const helpers = manager.global;
  const publicIds = ContextualIdentityService.getPublicUserContextIds();
  const identity = await ContextualIdentityService.createTabIsolation(0);
  const tab = gBrowser.addTrustedTab("about:blank", {
    userContextId: identity.userContextId,
  });
  const storeId = helpers.getCookieStoreIdForTab({ incognito: false }, tab);
  const CookieAPI = await manager.asyncLoadModule("cookies");
  // Exercise the native parent API with a restricted extension context. No
  // extension installation or background page is needed for cookie operations.
  const extension = {
    once() {},
    allowedOrigins: new helpers.MatchPatternSet(["https://example.com/*"]),
    privateBrowsingAllowed: false,
  };
  const context = {
    extension,
    envType: "addon_parent",
    isBackgroundContext: false,
    incognito: false,
    privateBrowsingAllowed: false,
  };
  const cookies = new CookieAPI(extension).getAPI(context).cookies;
  const details = {
    url: "https://example.com/",
    name: "tab-isolation-extension",
    value: "isolated",
    storeId,
    domain: null,
    path: null,
    secure: true,
    httpOnly: false,
    expirationDate: null,
    sameSite: "unspecified",
    firstPartyDomain: "",
    partitionKey: null,
  };

  try {
    is(
      storeId,
      `firefox-container-${identity.userContextId}`,
      "A real isolated tab exposes its partition as a cookie store"
    );
    is(
      helpers.getContainerForCookieStoreId(storeId),
      identity.userContextId,
      "The exposed store ID resolves back to the isolation identity"
    );
    Assert.deepEqual(
      ContextualIdentityService.getPublicUserContextIds(),
      publicIds,
      "Automatic isolation does not appear in manual container enumeration"
    );
    for (const id of publicIds) {
      is(
        helpers.getContainerForCookieStoreId(`firefox-container-${id}`),
        id,
        "Existing manual container IDs remain valid"
      );
    }
    const reserved = ContextualIdentityService.getPrivateIdentity(
      "userContextIdInternal.thumbnail"
    );
    is(
      helpers.getContainerForCookieStoreId(
        `firefox-container-${reserved.userContextId}`
      ),
      null,
      "Unrelated internal identities remain inaccessible"
    );
    is(
      helpers.getContainerForCookieStoreId("firefox-container-4294967294"),
      null,
      "An unknown identity is still rejected"
    );

    const written = await cookies.set(details);
    is(written.storeId, storeId, "Cookie writes accept the exposed store ID");
    is(
      (await cookies.get(details)).value,
      "isolated",
      "Cookie reads return the isolated partition's data"
    );
    const listed = await cookies.getAll({
      ...details,
      domain: null,
      path: null,
      secure: null,
      session: null,
    });
    is(listed.length, 1, "Cookie enumeration sees the isolated cookie");
    is(
      await cookies.get({ ...details, storeId: "firefox-default" }),
      null,
      "The same cookie is absent from the ordinary partition"
    );
    await Promise.resolve()
      .then(() => cookies.set({ ...details, url: "https://example.org/" }))
      .then(
        () => ok(false, "A host outside extension permissions is rejected"),
        error =>
          ok(
            error.message.includes("Permission denied"),
            "Isolation does not bypass extension host permissions"
          )
      );
    Assert.throws(
      () => cookies.get({ ...details, storeId: "firefox-private" }),
      /disallowed access to the private cookies/,
      "Isolation does not grant private-browsing cookie access"
    );
    await cookies.remove(details);
    is(await cookies.get(details), null, "The isolated cookie can be removed");
  } finally {
    Services.clearData.deleteDataFromOriginAttributesPattern({
      userContextId: identity.userContextId,
    });
    await BrowserTestUtils.removeTab(tab);
  }
});
