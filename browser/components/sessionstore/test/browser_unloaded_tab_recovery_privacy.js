/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

add_task(async function test_pending_record_honors_changed_privacy_level() {
  const { TabState } = ChromeUtils.importESModule(
    "resource:///modules/sessionstore/TabState.sys.mjs"
  );
  const { SessionTabRecordWriter, SessionTabRecords } =
    ChromeUtils.importESModule(
      "resource:///modules/sessionstore/SessionTabRecords.sys.mjs"
    );
  const tab = gBrowser.addTrustedTab("https://example.org/", {
    createLazyBrowser: true,
  });
  const directory = PathUtils.join(
    PathUtils.profileDir,
    "test-unloaded-records"
  );
  const writer = new SessionTabRecordWriter(directory);
  try {
    Assert.ok(!tab.linkedPanel || tab.hasAttribute("pending"));
    TabState.update(tab.linkedBrowser.permanentKey, {
      data: {
        history: { entries: [{ url: "https://example.org/" }], index: 1 },
        formdata: { url: "https://example.org/", id: { draft: "sample" } },
        storage: { "https://example.org": { draft: "sample" } },
      },
    });

    for (const level of [0, 2, 0]) {
      await SpecialPowers.pushPrefEnv({
        set: [["browser.sessionstore.privacy_level", level]],
      });
      try {
        const tabData = TabState.collect(tab);
        const { checkpoint } = await writer.prepare({
          windows: [{ tabs: [tabData] }],
        });
        Assert.ok(checkpoint.windows[0].tabs[0]._recoveryTabRecord);
        const { state } = await SessionTabRecords.expand(checkpoint, directory);
        const restored = state.windows[0].tabs[0];
        Assert.equal(restored.formdata?.id.draft, level ? undefined : "sample");
        Assert.equal(
          restored.storage?.["https://example.org"]?.draft,
          level ? undefined : "sample"
        );
      } finally {
        await SpecialPowers.popPrefEnv();
      }
    }
  } finally {
    gBrowser.removeTab(tab);
    await IOUtils.remove(directory, { recursive: true });
  }
});
