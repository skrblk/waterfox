/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  HistoryTree: "resource://gre/modules/sessionstore/HistoryTree.sys.mjs",
  SessionTabRecordWriter:
    "resource:///modules/sessionstore/SessionTabRecords.sys.mjs",
  sessionStoreLogger: "resource:///modules/sessionstore/SessionLogger.sys.mjs",
});

/**
 * We just started (we haven't written anything to disk yet) from
 * `Paths.clean`. The backup directory may not exist.
 */
const STATE_CLEAN = "clean";
/**
 * We know that `Paths.recovery` is good, either because we just read
 * it (we haven't written anything to disk yet) or because have
 * already written once to `Paths.recovery` during this session.
 * `Paths.clean` is absent or invalid. The backup directory exists.
 */
const STATE_RECOVERY = "recovery";
/**
 * We just started from `Paths.upgradeBackup` (we haven't written
 * anything to disk yet). Both `Paths.clean`, `Paths.recovery` and
 * `Paths.recoveryBackup` are absent or invalid. The backup directory
 * exists.
 */
const STATE_UPGRADE_BACKUP = "upgradeBackup";
/**
 * We just started without a valid session store file (we haven't
 * written anything to disk yet). The backup directory may not exist.
 */
const STATE_EMPTY = "empty";

var sessionFileIOMutex = Promise.resolve();
// Ensure that we don't do concurrent I/O on the same file.
// Example usage:
// const unlock = await lockIOWithMutex();
// try {
//   ... (Do I/O work here.)
// } finally { unlock(); }
function lockIOWithMutex() {
  // Return a Promise that resolves when the mutex is free.
  return new Promise(unlock => {
    // Overwrite the mutex variable with a chained-on, new Promise. The Promise
    // we returned to the caller can be called to resolve that new Promise
    // and unlock the mutex.
    sessionFileIOMutex = sessionFileIOMutex.then(() => {
      return new Promise(unlock);
    });
  });
}

/**
 * Interface dedicated to handling I/O for Session Store.
 */
export const SessionWriter = {
  init(
    origin,
    useOldExtension,
    paths,
    prefs = {},
    cleanSource = null,
    verifiedTabRecords = null
  ) {
    return SessionWriterInternal.init(
      origin,
      useOldExtension,
      paths,
      prefs,
      cleanSource,
      verifiedTabRecords
    );
  },

  async withIOLock(operation) {
    const unlock = await lockIOWithMutex();
    try {
      return await operation();
    } finally {
      unlock();
    }
  },

  /**
   * Write the contents of the session file.
   *
   * @param state - May get changed on shutdown.
   */
  async write(state, options = {}) {
    return SessionWriter.withIOLock(() =>
      SessionWriterInternal.write(state, options)
    );
  },

  async wipe() {
    return SessionWriter.withIOLock(() => SessionWriterInternal.wipe());
  },
};

const SessionWriterInternal = {
  // Path to the files used by the SessionWriter
  Paths: null,

  /**
   * The current state of the session file, as one of the following strings:
   * - "empty" if we have started without any sessionstore;
   * - one of "clean", "recovery", "recoveryBackup", "cleanBackup",
   *   "upgradeBackup" if we have started by loading the corresponding file.
   */
  state: null,

  /**
   * A flag that indicates we loaded a session file with the deprecated .js extension.
   */
  useOldExtension: false,

  /**
   * Number of old upgrade backups that are being kept
   */
  maxUpgradeBackups: null,

  /**
   * Initialize (or reinitialize) the writer.
   *
   * @param {string} origin Which of sessionstore.js or its backups
   *   was used. One of the `STATE_*` constants defined above.
   * @param {boolean} a flag indicate whether we loaded a session file with ext .js
   * @param {object} paths The paths at which to find the various files.
   * @param {object} prefs The preferences the writer needs to know.
   */
  init(origin, useOldExtension, paths, prefs, cleanSource, verifiedTabRecords = null) {
    if (!(origin in paths || origin == STATE_EMPTY)) {
      throw new TypeError("Invalid origin: " + origin);
    }

    // Check that all required preference values were passed.
    for (let pref of [
      "maxUpgradeBackups",
      "maxSerializeBack",
      "maxSerializeForward",
    ]) {
      if (!prefs.hasOwnProperty(pref)) {
        throw new TypeError(`Missing preference value for ${pref}`);
      }
    }

    this.useOldExtension = useOldExtension;
    this.cleanSource = cleanSource;
    this.state = origin;
    this.Paths = paths;
    this.tabRecords = new lazy.SessionTabRecordWriter(
      paths.tabRecords,
      verifiedTabRecords
    );
    this.maxUpgradeBackups = prefs.maxUpgradeBackups;
    this.maxSerializeBack = prefs.maxSerializeBack;
    this.maxSerializeForward = prefs.maxSerializeForward;
    this.upgradeBackupNeeded = paths.nextUpgradeBackup != paths.upgradeBackup;
    return { result: true };
  },

  /**
   * Write the session to disk.
   * Write the session to disk, performing any necessary backup
   * along the way.
   *
   * @param {object} state The state to write to disk.
   * @param {object} options
   *  - performShutdownCleanup If |true|, we should
   *    perform shutdown-time cleanup to ensure that private data
   *    is not left lying around;
   *  - isFinalWrite If |true|, write to Paths.clean instead of
   *    Paths.recovery
   */
  async write(state, options) {
    let exn;
    let telemetry = {};
    let movedClean = false;
    let recoveryWriteAttempted = false;
    let checkpointWritten = false;
    let shutdownRecoveryRefs = null;

    // Cap the number of backward and forward shistory entries on shutdown.
    if (options.isFinalWrite) {
      for (let window of state.windows) {
        for (let tab of window.tabs) {
          if (lazy.HistoryTree.valid(tab.historyTree, tab.entries)) {
            if (
              tab.entries.length &&
              (this.maxSerializeBack > -1 || this.maxSerializeForward > -1)
            ) {
              const current = Number.isInteger(tab.index)
                ? Math.max(0, Math.min(tab.entries.length - 1, tab.index - 1))
                : tab.entries.length - 1;
              const kept = lazy.HistoryTree.retained(
                tab.historyTree,
                current,
                this.maxSerializeBack,
                this.maxSerializeForward
              );
              if (kept) {
                tab.historyTree = lazy.HistoryTree.remap(tab.historyTree, kept);
                tab.entries = kept.map(index => tab.entries[index]);
                tab.index = kept.indexOf(current) + 1;
              }
            }
            continue;
          }
          let lower = 0;
          let upper = tab.entries.length;

          if (this.maxSerializeBack > -1) {
            lower = Math.max(lower, tab.index - this.maxSerializeBack - 1);
          }
          if (this.maxSerializeForward > -1) {
            upper = Math.min(upper, tab.index + this.maxSerializeForward);
          }

          tab.historyTree = null;
          tab.entries = tab.entries.slice(lower, upper);
          tab.index -= lower;
        }
      }
    }

    try {
      if (this.state == STATE_CLEAN || this.state == STATE_EMPTY) {
        // The backups directory may not exist yet. In all other cases,
        // we have either already read from or already written to this
        // directory, so we are satisfied that it exists.
        await IOUtils.makeDirectory(this.Paths.backups);
      }

      if (this.state == STATE_CLEAN) {
        // Move $Path.clean out of the way, to avoid any ambiguity as
        // to which file is more recent.
        if (this.cleanSource !== null) {
          // A recovery file manually restored as clean must yield portable
          // previous and upgrade backups, independent of the recovery records.
          await IOUtils.writeUTF8(this.Paths.cleanBackup, this.cleanSource, {
            tmpPath: this.Paths.cleanBackup + ".tmp",
            compress: true,
            flush: true,
          });
          const clean = this.useOldExtension
            ? this.Paths.clean.replace("jsonlz4", "js")
            : this.Paths.clean;
          await IOUtils.remove(clean);
          this.cleanSource = null;
        } else if (!this.useOldExtension) {
          await IOUtils.move(this.Paths.clean, this.Paths.cleanBackup);
        } else {
          // Since we are migrating from .js to .jsonlz4,
          // we need to compress the deprecated $Path.clean
          // and write it to $Path.cleanBackup.
          let oldCleanPath = this.Paths.clean.replace("jsonlz4", "js");
          let d = await IOUtils.read(oldCleanPath);
          await IOUtils.write(this.Paths.cleanBackup, d, { compress: true });
        }
        movedClean = true;
      }

      let startWriteMs = Date.now();
      let fileStat;

      if (options.isFinalWrite) {
        // We are shutting down. At this stage, we know that
        // $Paths.clean is either absent or corrupted. If it was
        // originally present and valid, it has been moved to
        // $Paths.cleanBackup a long time ago. We can therefore write
        // with the guarantees that we erase no important data.
        try {
          await IOUtils.writeJSON(this.Paths.clean, state, {
            tmpPath: this.Paths.clean + ".tmp",
            compress: true,
          });
          fileStat = await IOUtils.stat(this.Paths.clean);
        } catch (error) {
          if (
            error.name !== "InternalError" ||
            error.message !== "allocation size overflow"
          ) {
            throw error;
          }
          let checkpoint = state;
          let refs = new Set();
          try {
            ({ checkpoint, refs } = await this.tabRecords.prepare(state));
          } catch (prepareError) {
            lazy.sessionStoreLogger.warn(
              "Could not prepare tab records during shutdown overflow fallback, attempting inline recovery checkpoint",
              prepareError
            );
          }
          await IOUtils.writeJSON(this.Paths.recovery, checkpoint, {
            tmpPath: this.Paths.recovery + ".tmp",
            compress: true,
            flush: true,
          });
          checkpointWritten = true;
          shutdownRecoveryRefs = refs;
          fileStat = await IOUtils.stat(this.Paths.recovery);
          lazy.sessionStoreLogger.debug(
            "Final session saved as a recovery checkpoint"
          );
        }
      } else {
        let checkpoint = state;
        let refs = new Set();
        try {
          ({ checkpoint, refs } = await this.tabRecords.prepare(state));
        } catch (error) {
          lazy.sessionStoreLogger.warn(
            "Could not write tab records, writing an inline recovery checkpoint",
            error
          );
        }
        const rotated = this.state == STATE_RECOVERY;
        const writeOptions = {
          tmpPath: this.Paths.recovery + ".tmp",
          compress: true,
        };
        if (rotated) {
          writeOptions.backupFile = this.Paths.recoveryBackup;
        }
        recoveryWriteAttempted = true;
        await IOUtils.writeJSON(this.Paths.recovery, checkpoint, writeOptions);
        checkpointWritten = true;
        await this.tabRecords.committed(refs, rotated);
        fileStat = await IOUtils.stat(this.Paths.recovery);
      }

      telemetry.writeFileMs = Date.now() - startWriteMs;
      telemetry.fileSizeBytes = fileStat.size;
      lazy.sessionStoreLogger.debug(
        `SessionWriter.write wrote ${telemetry.fileSizeBytes} bytes in ${telemetry.writeFileMs}ms`
      );
    } catch (ex) {
      // Don't throw immediately
      lazy.sessionStoreLogger.warn(
        "SessionWriter.write, Caught exception:",
        ex
      );
      exn = exn || ex;
    }

    // If necessary, perform an upgrade backup
    let upgradeBackupComplete = false;
    if (
      this.upgradeBackupNeeded &&
      (movedClean || this.state == STATE_UPGRADE_BACKUP)
    ) {
      try {
        // If we loaded from `clean`, the file has since then been renamed to `cleanBackup`.
        let path =
          this.state == STATE_CLEAN
            ? this.Paths.cleanBackup
            : this.Paths.upgradeBackup;
        await IOUtils.copy(path, this.Paths.nextUpgradeBackup);
        this.upgradeBackupNeeded = false;
        upgradeBackupComplete = true;
      } catch (ex) {
        // Don't throw immediately
        lazy.sessionStoreLogger.warn(
          "SessionWriter.write, Caught exception doing upgrade backup:",
          ex
        );
        exn = exn || ex;
      }

      // Find all backups
      let backups = [];

      try {
        let children = await IOUtils.getChildren(this.Paths.backups);
        backups = children.filter(path =>
          path.startsWith(this.Paths.upgradeBackupPrefix)
        );
      } catch (ex) {
        // Don't throw immediately
        lazy.sessionStoreLogger.warn(
          "SessionWriter.write, Caught exception looking for backups:",
          ex
        );
        exn = exn || ex;
      }

      // If too many backups exist, delete them
      if (backups.length > this.maxUpgradeBackups) {
        lazy.sessionStoreLogger.debug(
          `SessionWriter.write, cleaning up ${backups.length - this.maxUpgradeBackups} backup files`
        );
        // Use alphanumerical sort since dates are in YYYYMMDDHHMMSS format
        backups.sort();
        // remove backup file if it is among the first (n-maxUpgradeBackups) files
        for (let i = 0; i < backups.length - this.maxUpgradeBackups; i++) {
          try {
            await IOUtils.remove(backups[i]);
          } catch (ex) {
            lazy.sessionStoreLogger.warn(
              "SessionWriter.write, exception on removing backup file",
              ex
            );
            exn = exn || ex;
          }
        }
      }
    }

    if (options.performShutdownCleanup && !exn) {
      // During shutdown, if auto-restore is disabled, we need to
      // remove possibly sensitive data that has been stored purely
      // for crash recovery. Note that this slightly decreases our
      // ability to recover from OS-level/hardware-level issue.

      // If an exception was raised, we assume that we still need
      // these files.
      await IOUtils.remove(this.Paths.recoveryBackup);
      if (shutdownRecoveryRefs) {
        await this.tabRecords.committed(shutdownRecoveryRefs, false, true);
      } else {
        await IOUtils.remove(this.Paths.recovery);
        await IOUtils.remove(this.Paths.tabRecords, { recursive: true });
      }
    }

    if (checkpointWritten || !exn) {
      this.state = STATE_RECOVERY;
    } else if (movedClean) {
      this.state = "cleanBackup";
    } else if (recoveryWriteAttempted && this.state == STATE_RECOVERY) {
      // An interrupted replacement may already have moved recovery to backup.
      this.state = "recoveryBackup";
    }

    if (exn) {
      throw exn;
    }

    return {
      result: {
        upgradeBackup: upgradeBackupComplete,
      },
      telemetry,
    };
  },

  /**
   * Wipes all files holding session data from disk.
   */
  async wipe() {
    // Don't stop immediately in case of error.
    let exn = null;

    // Erase main session state file
    try {
      await IOUtils.remove(this.Paths.clean);
      // Remove old extension ones.
      let oldCleanPath = this.Paths.clean.replace("jsonlz4", "js");
      await IOUtils.remove(oldCleanPath, {
        ignoreAbsent: true,
      });
    } catch (ex) {
      // Don't stop immediately.
      exn = exn || ex;
    }

    // Wipe the Session Restore directory
    try {
      await IOUtils.remove(this.Paths.backups, { recursive: true });
    } catch (ex) {
      exn = exn || ex;
    }

    // Wipe legacy Session Restore files from the profile directory
    try {
      await this._wipeFromDir(PathUtils.profileDir, "sessionstore.bak");
    } catch (ex) {
      exn = exn || ex;
    }

    this.state = STATE_EMPTY;
    this.cleanSource = null;
    this.tabRecords = new lazy.SessionTabRecordWriter(this.Paths.tabRecords);
    if (exn) {
      throw exn;
    }

    return { result: true };
  },

  /**
   * Wipe a number of files from a directory.
   *
   * @param {string} path The directory.
   * @param {string} prefix Remove files whose
   * name starts with the prefix.
   */
  async _wipeFromDir(path, prefix) {
    // Sanity check
    if (!prefix) {
      throw new TypeError("Must supply prefix");
    }

    let exn = null;

    let children = await IOUtils.getChildren(path, {
      ignoreAbsent: true,
    });
    for (let entryPath of children) {
      if (!PathUtils.filename(entryPath).startsWith(prefix)) {
        continue;
      }
      try {
        let { type } = await IOUtils.stat(entryPath);
        if (type == "directory") {
          continue;
        }
        await IOUtils.remove(entryPath);
      } catch (ex) {
        // Don't stop immediately
        exn = exn || ex;
      }
    }

    if (exn) {
      throw exn;
    }
  },
};
