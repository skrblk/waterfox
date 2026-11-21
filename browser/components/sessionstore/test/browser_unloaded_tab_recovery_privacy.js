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

add_task(
  async function test_closing_unloaded_tab_and_saving_group_compact_immediately() {
    const { TabState } = ChromeUtils.importESModule(
      "resource:///modules/sessionstore/TabState.sys.mjs"
    );
    const { SessionTabRecordWriter, SessionTabRecords } =
      ChromeUtils.importESModule(
        "resource:///modules/sessionstore/SessionTabRecords.sys.mjs"
      );
    const directory = PathUtils.join(
      PathUtils.profileDir,
      "test-closed-unloaded-records"
    );
    const writer = new SessionTabRecordWriter(directory);
    const icon = "data:image/png;base64," + "Z".repeat(4096);

    const closedCandidate = gBrowser.addTrustedTab("https://example.org/one", {
      createLazyBrowser: true,
    });
    const groupedCandidate = gBrowser.addTrustedTab("https://example.org/two", {
      createLazyBrowser: true,
    });
    try {
      for (const [candidate, slug] of [
        [closedCandidate, "one"],
        [groupedCandidate, "two"],
      ]) {
        gBrowser.setIcon(candidate, icon);
        TabState.update(candidate.linkedBrowser.permanentKey, {
          data: {
            history: {
              entries: [{ url: `https://example.org/${slug}`, title: slug }],
              index: 1,
            },
            formdata: {
              url: `https://example.org/${slug}`,
              id: { field: `draft-${slug}` },
            },
            image: icon,
          },
        });
      }

      gBrowser.removeTab(closedCandidate, { animate: false });

      const group = gBrowser.addTabGroup([groupedCandidate], {
        label: "ColdGroup",
        color: "blue",
      });
      const groupId = group.id;
      await group.saveAndClose({ isUserTriggered: true });

      const current = SessionStore.getCurrentState(true);
      const { checkpoint } = await writer.prepare(current);
      const closedEntry = checkpoint.windows[0]._closedTabs.find(
        c => c.state?.entries?.[0]?.url === "https://example.org/one"
      );
      Assert.ok(closedEntry, "Found closed unloaded tab in checkpoint");
      Assert.ok(
        closedEntry.state._recoveryTabRecord,
        "Closed unloaded tab compacts immediately without waiting for a non-existent content unload flush"
      );

      const savedGroup = checkpoint.savedGroups?.find(g => g.id === groupId);
      Assert.ok(savedGroup, "Found saved group in checkpoint");
      Assert.ok(
        savedGroup.tabs[0].state._recoveryTabRecord,
        "Saved group containing an unloaded tab compacts immediately"
      );

      Assert.ok(
        !JSON.stringify(checkpoint).includes("Z".repeat(256)),
        "Base64 tab icons are excluded from the hot checkpoint"
      );

      const { state: expanded } = await SessionTabRecords.expand(
        checkpoint,
        directory
      );
      const restoredClosed = expanded.windows[0]._closedTabs.find(
        c => c.state?.entries?.[0]?.url === "https://example.org/one"
      );
      Assert.equal(restoredClosed.state.formdata.id.field, "draft-one");
      Assert.equal(restoredClosed.image, icon);
      Assert.equal(restoredClosed.state.image, icon);

      const restoredGroup = expanded.savedGroups.find(g => g.id === groupId);
      Assert.equal(restoredGroup.tabs[0].state.formdata.id.field, "draft-two");
      SessionStore.forgetSavedTabGroup(groupId);
    } finally {
      for (const t of [closedCandidate, groupedCandidate]) {
        if (t?.isConnected && !t.closing) {
          gBrowser.removeTab(t, { animate: false });
        }
      }
      await IOUtils.remove(directory, { recursive: true, ignoreAbsent: true });
    }
  }
);

add_task(async function test_loaded_tab_collect_reuses_filtered_cache_revision() {
  const { TabState } = ChromeUtils.importESModule(
    "resource:///modules/sessionstore/TabState.sys.mjs"
  );
  await SpecialPowers.pushPrefEnv({
    set: [["browser.sessionstore.privacy_level", 1]],
  });
  try {
    const selected = gBrowser.selectedTab;
    TabState.update(selected.linkedBrowser.permanentKey, {
      data: {
        history: { entries: [{ url: "http://example.org/live" }], index: 1 },
        formdata: {
          url: "http://example.org/live",
          id: { note: "live-draft" },
        },
        storage: { "http://example.org": { k: "v1" } },
      },
    });
    const first = TabState.collect(selected);
    const second = TabState.collect(selected);
    Assert.strictEqual(
      first.formdata,
      second.formdata,
      "Unchanged loaded tab reuses filtered formdata object across collects"
    );
    Assert.strictEqual(
      first.storage,
      second.storage,
      "Unchanged loaded tab reuses filtered storage object across collects"
    );

    TabState.update(selected.linkedBrowser.permanentKey, {
      data: {
        storagechange: { "http://example.org": { k: "v2" } },
      },
    });
    const third = TabState.collect(selected);
    Assert.equal(third.storage["http://example.org"].k, "v2");
    Assert.equal(first.storage["http://example.org"].k, "v1");
  } finally {
    await SpecialPowers.popPrefEnv();
  }
});
