/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

do_get_profile();
const { SessionFile } = ChromeUtils.importESModule(
  "resource:///modules/sessionstore/SessionFile.sys.mjs"
);
const { SessionWriter } = ChromeUtils.importESModule(
  "resource:///modules/sessionstore/SessionWriter.sys.mjs"
);
const { SessionTabRecords, SessionTabRecordWriter } = ChromeUtils.importESModule(
  "resource:///modules/sessionstore/SessionTabRecords.sys.mjs"
);
const { Paths } = SessionFile;

async function resetWriter() {
  SessionWriter.init("empty", false, Paths, {
    maxUpgradeBackups: 3,
    maxSerializeBack: -1,
    maxSerializeForward: -1,
  });
  await SessionWriter.wipe();
}

function closedState(value) {
  return {
    version: ["sessionrestore", 1],
    windows: [
      {
        tabs: [],
        _closedTabs: [
          {
            state: {
              entries: [{ url: "https://example.com/" }],
              index: 1,
              formdata: { id: { note: value } },
            },
          },
        ],
      },
    ],
  };
}

function readCompressed(path) {
  return IOUtils.readJSON(path, { decompress: true });
}

async function recordPath() {
  const checkpoint = await readCompressed(Paths.recovery);
  const id = checkpoint.windows[0]._closedTabs[0].state._recoveryTabRecord;
  return PathUtils.join(Paths.tabRecords, id + ".jsonlz4");
}

add_task(async function test_keep_both_recovery_generations() {
  await resetWriter();
  const older = closedState("older");
  const newer = closedState("newer");
  await SessionWriter.write(older);
  const oldPath = await recordPath();
  await SessionWriter.write(newer);
  const newPath = await recordPath();
  Assert.notEqual(oldPath, newPath);
  Assert.ok(await IOUtils.exists(oldPath), "The backup still uses this record");
  Assert.deepEqual((await SessionFile.read()).parsed, newer);

  // A valid compressed file with the wrong contents must fail verification.
  await IOUtils.writeJSON(newPath, await readCompressed(oldPath), {
    compress: true,
  });
  const recovered = await SessionFile.read();
  Assert.equal(recovered.origin, "recoveryBackup");
  Assert.deepEqual(recovered.parsed, older);
  Assert.deepEqual(JSON.parse(recovered.source), older);
  await IOUtils.remove(newPath);
  Assert.equal((await SessionFile.read()).origin, "recoveryBackup");
  const damaged = await readCompressed(Paths.recovery);
  damaged.windows[0]._closedTabs[0].state._recoveryTabRecord = "../invalid";
  await IOUtils.writeJSON(Paths.recovery, damaged, { compress: true });
  Assert.equal((await SessionFile.read()).origin, "recoveryBackup");

  await IOUtils.remove(oldPath);
  const partial = await SessionFile.read();
  Assert.equal(partial.origin, "recovery");
  Assert.deepEqual(partial.parsed.windows[0]._closedTabs[0].state, {
    entries: [{ url: "https://example.com/" }],
    index: 1,
  });
});

add_task(async function test_reuse_prune_and_wipe() {
  await resetWriter();
  const state = closedState("draft");
  await SessionWriter.write(state);
  const path = await recordPath();
  await IOUtils.setModificationTime(path, 1000000);
  await SessionWriter.write(state);
  Assert.equal((await IOUtils.stat(path)).lastModified, 1000000);
  const empty = { windows: [{ tabs: [] }] };
  await SessionWriter.write(empty);
  Assert.ok(await IOUtils.exists(path));
  await SessionWriter.write(empty);
  Assert.ok(!(await IOUtils.exists(path)));
  // Reusing an in-memory object after pruning must recreate the record.
  await SessionWriter.write(state);
  Assert.deepEqual((await SessionFile.read()).parsed, state);
  await SessionWriter.wipe();
  Assert.ok(!(await IOUtils.exists(Paths.tabRecords)));
  await SessionWriter.write(state);
  Assert.deepEqual((await SessionFile.read()).parsed, state);
});

add_task(async function test_storage_removed_after_collection() {
  await resetWriter();
  const state = { windows: [{ tabs: [] }] };
  const tab = { entries: [], storage: { site: { name: "value" } } };
  state.windows[0].tabs.push(tab);
  SessionTabRecords.markUnloaded(tab, {});
  await SessionWriter.write(state);
  delete tab.storage;
  await SessionWriter.write(state);
  Assert.deepEqual((await SessionFile.read()).parsed, state);
});

add_task(async function test_manual_clean_restore_keeps_portable_backups() {
  await SessionFile.read();
  await SessionFile.wipe();
  await resetWriter();
  const state = closedState("manual restore");
  await SessionWriter.write(state);
  const path = await recordPath();
  await IOUtils.copy(Paths.recovery, Paths.clean);
  Services.prefs.clearUserPref(
    "browser.sessionstore.upgradeBackup.latestBuildID"
  );
  const restored = await SessionFile.read();
  Assert.equal(restored.origin, "clean");
  Assert.deepEqual(restored.parsed, state);
  const empty = { windows: [{ tabs: [] }] };
  await SessionFile.write(empty);
  await SessionFile.write(empty);
  Assert.ok(!(await IOUtils.exists(path)));
  Assert.deepEqual(await readCompressed(Paths.cleanBackup), state);
  Assert.deepEqual(await readCompressed(Paths.nextUpgradeBackup), state);
});

add_task(async function test_write_failures_and_cleanup() {
  await resetWriter();
  const state = closedState("draft");
  await IOUtils.makeDirectory(Paths.backups);
  // A record directory that cannot be created must not prevent recovery.
  await IOUtils.writeUTF8(Paths.tabRecords, "blocked");
  await SessionWriter.write(state);
  Assert.deepEqual(await readCompressed(Paths.recovery), state);
  await IOUtils.remove(Paths.tabRecords);
  await SessionWriter.write(state);
  const path = await recordPath();
  const options = { isFinalWrite: true, performShutdownCleanup: true };
  await IOUtils.makeDirectory(Paths.clean + ".tmp");
  await Assert.rejects(SessionWriter.write(state, options), /./);
  Assert.ok(await IOUtils.exists(path));
  Assert.deepEqual((await SessionFile.read()).parsed, state);
  await IOUtils.remove(Paths.clean + ".tmp", { recursive: true });
  await SessionWriter.write(state, options);
  Assert.deepEqual(await readCompressed(Paths.clean), state);
  Assert.ok(!(await IOUtils.exists(Paths.recovery)));
  Assert.ok(!(await IOUtils.exists(Paths.recoveryBackup)));
  Assert.ok(!(await IOUtils.exists(Paths.tabRecords)));
  await SessionWriter.wipe();
});

add_task(async function test_stale_permanent_keys_and_favicons_compact() {
  await resetWriter();
  const iconA = "data:image/png;base64," + "A".repeat(4096);
  const iconB = "data:image/png;base64," + "B".repeat(4096);
  const iconC = "data:image/png;base64," + "C".repeat(4096);
  const input = {
    version: ["sessionrestore", 1],
    windows: [
      {
        tabs: [],
        _closedTabs: [
          {
            permanentKey: {},
            image: iconA,
            title: "Closed unloaded",
            state: {
              entries: [{ url: "https://example.com/closed", title: "Closed" }],
              index: 1,
              formdata: { id: { draft: "closed-zombie-draft" } },
              image: iconA,
            },
          },
          {
            image: iconC,
            title: "Wrapper-only icon",
            state: {
              entries: [{ url: "https://example.com/wrap", title: "Wrap" }],
              index: 1,
              formdata: { id: { draft: "wrap-draft" } },
            },
          },
        ],
      },
    ],
    savedGroups: [
      {
        id: "group-1",
        name: "Saved group",
        color: "blue",
        saved: true,
        closedAt: 1700000000000,
        tabs: [
          {
            permanentKey: {},
            image: iconB,
            title: "Grouped tab",
            state: {
              entries: [
                { url: "https://example.com/grouped", title: "Grouped" },
              ],
              index: 1,
              storage: { "https://example.com": { key: "grouped-value" } },
              image: iconB,
            },
          },
        ],
      },
    ],
  };

  await SessionWriter.write(input);
  const rawCheckpointText = await IOUtils.readUTF8(Paths.recovery, {
    decompress: true,
  });
  const checkpoint = JSON.parse(rawCheckpointText);

  Assert.ok(
    checkpoint.windows[0]._closedTabs[0].state._recoveryTabRecord,
    "Closed tab with deserialized permanentKey {} must compact to a tab record"
  );
  Assert.ok(
    !Object.hasOwn(checkpoint.windows[0]._closedTabs[0], "permanentKey"),
    "Stale permanentKey {} is omitted from the checkpoint wrapper"
  );
  Assert.ok(
    checkpoint.savedGroups[0].tabs[0].state._recoveryTabRecord,
    "Saved group tab with deserialized permanentKey {} must compact to a tab record"
  );
  Assert.ok(
    !Object.hasOwn(checkpoint.savedGroups[0].tabs[0], "permanentKey"),
    "Stale permanentKey {} is omitted from the saved group tab wrapper"
  );
  Assert.ok(
    !rawCheckpointText.includes("A".repeat(256)) &&
      !rawCheckpointText.includes("B".repeat(256)) &&
      !rawCheckpointText.includes("C".repeat(256)),
    "Large data: favicons on both state and wrapper are offloaded from the hot checkpoint"
  );

  const expected = structuredClone(input);
  delete expected.windows[0]._closedTabs[0].permanentKey;
  delete expected.savedGroups[0].tabs[0].permanentKey;
  Assert.deepEqual((await SessionFile.read()).parsed, expected);
});

add_task(async function test_restart_writer_reuses_existing_disk_records() {
  await resetWriter();
  const state = closedState("persisted across restart");
  await SessionWriter.write(state);
  const path = await recordPath();
  await IOUtils.setModificationTime(path, 1000000);

  // Re-initialize SessionWriter with a fresh SessionTabRecordWriter instance
  // to simulate the first recovery checkpoint after a browser restart.
  SessionWriter.init("recovery", false, Paths, {
    maxUpgradeBackups: 3,
    maxSerializeBack: -1,
    maxSerializeForward: -1,
  });
  await SessionWriter.write(state);
  Assert.equal(
    (await IOUtils.stat(path)).lastModified,
    1000000,
    "Fresh writer after restart must reuse valid SHA-256 record files without rewriting"
  );

  // A truncated leftover file on disk must not be trusted on init.
  await IOUtils.write(path, new Uint8Array([1, 2, 3, 4]));
  SessionWriter.init("recovery", false, Paths, {
    maxUpgradeBackups: 3,
    maxSerializeBack: -1,
    maxSerializeForward: -1,
  });
  await SessionWriter.write(state);
  Assert.greater(
    (await IOUtils.stat(path)).size,
    12,
    "Truncated record file must be rewritten on next checkpoint"
  );
  Assert.deepEqual((await SessionFile.read()).parsed, state);
});

add_task(async function test_restart_writer_repairs_corrupt_records() {
  await resetWriter();
  const state = closedState("available for repair");
  await SessionWriter.write(state);
  const path = await recordPath();
  const wrongPayload = { entries: [{ url: "https://wrong.example/" }] };

  for (const corrupt of [
    () => IOUtils.writeJSON(path, wrongPayload, { compress: true }),
    () => IOUtils.write(path, new Uint8Array(64).fill(1)),
  ]) {
    await corrupt();
    Assert.greater((await IOUtils.stat(path)).size, 12);
    const writer = new SessionTabRecordWriter(Paths.tabRecords);
    const { checkpoint } = await writer.prepare(state);
    const expanded = await SessionTabRecords.expand(checkpoint, Paths.tabRecords);
    Assert.ok(!expanded.incomplete, "The next checkpoint repairs the record");
    Assert.deepEqual(expanded.state, state);
  }
});

add_task(async function test_restart_writer_validates_only_referenced_records() {
  await resetWriter();
  const state = closedState("shared valid payload");
  await SessionWriter.write(state);
  const path = await recordPath();
  const unusedPath = PathUtils.join(
    Paths.tabRecords,
    "f".repeat(64) + ".jsonlz4"
  );
  await IOUtils.write(unusedPath, new Uint8Array(64).fill(1));
  await IOUtils.setModificationTime(path, 1000000);
  state.windows[0]._closedTabs.push(
    structuredClone(state.windows[0]._closedTabs[0])
  );

  const reads = [];
  const originalRead = IOUtils.read;
  IOUtils.read = async (file, options) => {
    reads.push(file);
    return originalRead.call(IOUtils, file, options);
  };
  try {
    const writer = new SessionTabRecordWriter(Paths.tabRecords);
    await writer.prepare(state);
    await writer.prepare(structuredClone(state));
    Assert.deepEqual(reads, [path], "Validate each referenced record only once");
  } finally {
    IOUtils.read = originalRead;
  }
  Assert.equal((await IOUtils.stat(path)).lastModified, 1000000);
});

add_task(async function test_restart_writer_repairs_disappeared_record() {
  await resetWriter();
  const state = closedState("record removed before reuse");
  await SessionWriter.write(state);
  const path = await recordPath();
  const writer = new SessionTabRecordWriter(Paths.tabRecords);
  await writer.prepare(closedState("initialize with a different payload"));
  await IOUtils.remove(path);

  const { checkpoint } = await writer.prepare(state);
  const expanded = await SessionTabRecords.expand(checkpoint, Paths.tabRecords);
  Assert.ok(!expanded.incomplete, "A listed but missing record must be rewritten");
  Assert.deepEqual(expanded.state, state);
});

add_task(async function test_restart_writer_retries_failed_record_repair() {
  await resetWriter();
  const state = closedState("retry available payload");
  await SessionWriter.write(state);
  const path = await recordPath();
  await IOUtils.write(path, new Uint8Array(64).fill(1));
  const writer = new SessionTabRecordWriter(Paths.tabRecords);
  const originalWrite = IOUtils.write;
  IOUtils.write = async (file, ...args) => {
    if (file == path) {
      throw new Error("Record repair blocked");
    }
    return originalWrite.call(IOUtils, file, ...args);
  };
  try {
    await Assert.rejects(writer.prepare(state), /Record repair blocked/);
  } finally {
    IOUtils.write = originalWrite;
  }

  const { checkpoint } = await writer.prepare(state);
  const expanded = await SessionTabRecords.expand(checkpoint, Paths.tabRecords);
  Assert.ok(
    !expanded.incomplete,
    "Failed repair must not cache an invalid record"
  );
  Assert.deepEqual(expanded.state, state);
});

add_task(async function test_repeated_policies_and_principals_deduplicated() {
  await resetWriter();
  const longPolicy = "CSP_" + "P".repeat(16384);
  const longPrincipal = "PRIN_" + "Q".repeat(512);
  const makeEntries = prefix =>
    Array.from({ length: 16 }, (_, idx) => ({
      url: `https://example.org/${prefix}/${idx}`,
      title: `${prefix} ${idx}`,
      policyContainer: longPolicy,
      triggeringPrincipal_base64: longPrincipal,
      principalToInherit_base64: longPrincipal,
      children: [
        {
          url: `https://example.org/${prefix}/${idx}/frame`,
          policyContainer: longPolicy,
          triggeringPrincipal_base64: longPrincipal,
        },
      ],
    }));

  const state = {
    version: ["sessionrestore", 1],
    windows: [
      {
        tabs: [
          {
            entries: makeEntries("hot-loaded"),
            index: 16,
          },
        ],
        _closedTabs: [
          {
            state: {
              entries: makeEntries("cold-closed"),
              index: 16,
            },
          },
        ],
      },
    ],
  };

  await SessionWriter.write(state);
  Assert.strictEqual(
    state.windows[0].tabs[0].entries[0].policyContainer,
    longPolicy,
    "Live SessionStore input entries are never mutated into integer indices"
  );
  const rawCheckpointText = await IOUtils.readUTF8(Paths.recovery, {
    decompress: true,
  });
  const recPath = await recordPath();
  const rawRecordText = await IOUtils.readUTF8(recPath, { decompress: true });

  // Without deduplication, 32 occurrences (16 top + 16 child frames) of a 16 KB
  // policy exceed 520 KB per container; deduplicated, it appears once (~17 KB).
  Assert.less(
    rawCheckpointText.length,
    45000,
    "Hot checkpoint deduplicates repeated policyContainer and principal strings across inline entries and child frames"
  );
  Assert.less(
    rawRecordText.length,
    45000,
    "Cold tab record deduplicates repeated policyContainer and principal strings across entries and child frames"
  );

  const restored = (await SessionFile.read()).parsed;
  Assert.deepEqual(restored, state);
  const hotEntries = restored.windows[0].tabs[0].entries;
  Assert.strictEqual(
    hotEntries[0].policyContainer,
    longPolicy,
    "Restored policyContainer matches byte-for-byte"
  );
});

add_task(async function test_oversized_shutdown_falls_back_to_recovery_checkpoint() {
  await resetWriter();
  const stale = closedState("stale-record");
  await SessionWriter.write(stale);
  const staleRecord = await recordPath();
  Assert.ok(await IOUtils.exists(staleRecord), "Stale record exists initially");

  const finalState = closedState("shutdown-oversized");
  const originalWriteJSON = IOUtils.writeJSON.bind(IOUtils);
  IOUtils.writeJSON = async (path, value, options) => {
    if (path === Paths.clean) {
      const err = new InternalError("allocation size overflow");
      throw err;
    }
    return originalWriteJSON(path, value, options);
  };
  try {
    await SessionWriter.write(finalState, {
      isFinalWrite: true,
      performShutdownCleanup: true,
    });
  } finally {
    IOUtils.writeJSON = originalWriteJSON;
  }

  Assert.ok(
    !(await IOUtils.exists(Paths.clean)),
    "Oversized clean file was not written"
  );
  Assert.ok(
    await IOUtils.exists(Paths.recovery),
    "Shutdown fallback preserved recovery checkpoint"
  );
  Assert.ok(
    !(await IOUtils.exists(Paths.recoveryBackup)),
    "Shutdown cleanup removed recoveryBackup"
  );
  const activeRecord = await recordPath();
  Assert.ok(
    await IOUtils.exists(activeRecord),
    "Referenced shutdown tab record survived cleanup"
  );
  Assert.ok(
    !(await IOUtils.exists(staleRecord)),
    "Unreferenced previous-generation tab record was pruned"
  );

  const readResult = await SessionFile.read();
  Assert.equal(readResult.origin, "recovery");
  Assert.deepEqual(readResult.parsed, finalState);

  let sourceAccessed = false;
  const fakeFile = {
    get source() {
      sourceAccessed = true;
      throw new InternalError("allocation size overflow");
    },
    parsed: null,
    noFilesFound: true,
  };
  const { SessionStartup } = ChromeUtils.importESModule(
    "resource:///modules/sessionstore/SessionStartup.sys.mjs"
  );
  SessionStartup._onSessionFileRead(fakeFile);
  Assert.ok(
    !sourceAccessed,
    "SessionStartup skips eager JSON serialization when no sessionstore-state-read observer exists"
  );
});

async function checkPendingRecordWrites(failFirst) {
  const directory = PathUtils.join(
    Paths.tabRecords,
    failFirst ? "failed-workers" : "successful-workers"
  );
  const writer = new SessionTabRecordWriter(directory);
  const state = closedState("failed worker");
  state.windows[0]._closedTabs.push(
    closedState("delayed worker").windows[0]._closedTabs[0]
  );
  const originalWrite = IOUtils.write;
  let release;
  const blocked = new Promise(resolve => {
    release = resolve;
  });
  let entered;
  const bothStarted = new Promise(resolve => {
    entered = resolve;
  });
  let started = 0;
  let completed = 0;
  let settled = false;
  let finishWrite;
  const writeFinished = new Promise(resolve => {
    finishWrite = resolve;
  });
  IOUtils.write = async (path, data, options) => {
    if (PathUtils.parent(path) != directory) {
      return originalWrite.call(IOUtils, path, data, options);
    }
    const index = ++started;
    if (index == 1) {
      await bothStarted;
      if (failFirst) {
        throw new Error("First record write failed");
      }
      return originalWrite.call(IOUtils, path, data, options);
    }
    entered();
    await blocked;
    try {
      const result = await originalWrite.call(IOUtils, path, data, options);
      completed++;
      return result;
    } finally {
      finishWrite();
    }
  };
  const preparation = writer.prepare(state);
  const observed = preparation.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    }
  );
  try {
    try {
      await bothStarted;
      await new Promise(resolve => do_execute_soon(resolve));
      Assert.ok(
        !settled,
        "The writer cannot settle while one of its record writes is pending"
      );
      Assert.equal(completed, 0, "The second write is still deliberately blocked");
    } finally {
      release();
      await Promise.allSettled([preparation, writeFinished, observed]);
    }
    if (failFirst) {
      await Assert.rejects(preparation, /First record write failed/);
    } else {
      await preparation;
    }
    IOUtils.write = originalWrite;
    Assert.equal(completed, 1, "All started writes finish before prepare settles");
    const { checkpoint } = await writer.prepare(state);
    const restored = await SessionTabRecords.expand(checkpoint, directory);
    Assert.ok(!restored.incomplete, "A retry has every record available");
    Assert.deepEqual(restored.state, state);
  } finally {
    IOUtils.write = originalWrite;
    await IOUtils.remove(directory, { recursive: true });
  }
}

add_task(async function test_record_failure_waits_for_other_workers() {
  await checkPendingRecordWrites(true);
});

add_task(async function test_record_success_waits_for_other_workers() {
  await checkPendingRecordWrites(false);
});
