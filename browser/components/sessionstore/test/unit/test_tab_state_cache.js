/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */
"use strict";

const { TabStateCache } = ChromeUtils.importESModule(
  "resource:///modules/sessionstore/TabStateCache.sys.mjs"
);

add_task(function test_partial_updates_preserve_an_in_progress_save() {
  const tab = {};
  const entries = [
    { url: "https://example.org/a" },
    { url: "https://example.org/b" },
  ];
  const storage = { "https://example.org": { draft: "first" } };
  TabStateCache.update(tab, { history: { entries, index: 2 }, storage });
  const first = TabStateCache.get(tab);
  Assert.equal(TabStateCache.get(tab), first);

  const next = { url: "https://example.org/c" };
  TabStateCache.update(tab, {
    historychange: { entries: [next], fromIdx: 0, index: 1 },
    storagechange: { "https://example.org": { draft: "updated" } },
  });
  const second = TabStateCache.get(tab);
  Assert.deepEqual(second.history, { entries: [entries[0], next], index: 1 });
  Assert.equal(second.storage["https://example.org"].draft, "updated");
  Assert.deepEqual(first.history.entries.map(entry => entry.url), [
    "https://example.org/a",
    "https://example.org/b",
  ]);
  Assert.equal(first.history.index, 2);
  Assert.equal(first.storage["https://example.org"].draft, "first");

  TabStateCache.update(tab, {
    storagechange: { "https://example.org": null },
    historychange: {
      fromIdx: Number.MAX_SAFE_INTEGER - 1,
      entries: [],
      index: 2,
    },
  });
  const third = TabStateCache.get(tab);
  Assert.deepEqual(third.storage, {});
  Assert.equal(second.storage["https://example.org"].draft, "updated");
  Assert.equal(third.history.entries, second.history.entries);
  Assert.equal(second.history.index, 1);
});

add_task(function test_removing_empty_session_storage_values() {
  const tab = {};
  const origin = "https://example.org";
  const otherOrigin = "https://example.net";
  TabStateCache.update(tab, {
    storage: {
      [origin]: { empty: "", remove: "value", keep: "kept" },
      [otherOrigin]: { empty: "" },
    },
  });
  const first = TabStateCache.get(tab);

  TabStateCache.update(tab, {
    storagechange: {
      [origin]: { empty: null, remove: null, absent: null },
      "https://missing.example": { absent: null },
    },
  });
  Assert.deepEqual(TabStateCache.get(tab).storage, {
    [origin]: { keep: "kept" },
    [otherOrigin]: { empty: "" },
  });
  Assert.deepEqual(
    first.storage,
    {
      [origin]: { empty: "", remove: "value", keep: "kept" },
      [otherOrigin]: { empty: "" },
    },
    "An in-progress save keeps its original storage snapshot"
  );
});
