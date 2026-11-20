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
const { SessionTabRecords } = ChromeUtils.importESModule(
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
