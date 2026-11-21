/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SESSIONSTORE_DIR = path.resolve(__dirname, "../..");

if (typeof DOMException.isInstance !== "function") {
  DOMException.isInstance = err => err instanceof DOMException;
}

// In-memory virtual filesystem mimicking Gecko's IOUtils & PathUtils.
function createVirtualFS() {
  const files = new Map(); // path -> { bytes: Uint8Array, mtime: number }
  const dirs = new Set(["/profile"]);
  const stats = { reads: [], writes: [], removes: [], maxConcurrentReads: 0 };
  let activeReads = 0;

  function norm(p) {
    return path.posix.normalize(p);
  }

  function notFound(p) {
    const err = new DOMException(`Not found: ${p}`, "NotFoundError");
    return err;
  }

  const PathUtils = {
    profileDir: "/profile",
    join(...parts) {
      return norm(path.posix.join(...parts));
    },
    filename(p) {
      return path.posix.basename(p);
    },
    parent(p) {
      return path.posix.dirname(p);
    },
  };

  let readDelayMs = 0;
  let customRead = null;
  let customWrite = null;
  let customWriteJSON = null;
  const blockers = new Set();

  const IOUtils = {
    profileBeforeChange: {
      addBlocker(_name, promise) {
        blockers.add(promise);
      },
      removeBlocker(promise) {
        blockers.delete(promise);
      },
    },
    async makeDirectory(dirPath) {
      const p = norm(dirPath);
      if (files.has(p)) {
        throw new Error(`File blocks directory: ${p}`);
      }
      dirs.add(p);
    },
    async exists(p) {
      const np = norm(p);
      return files.has(np) || dirs.has(np);
    },
    async stat(p) {
      const np = norm(p);
      if (dirs.has(np)) {
        return { type: "directory", size: 0, lastModified: 0 };
      }
      const entry = files.get(np);
      if (!entry) {
        throw notFound(np);
      }
      return {
        type: "regular",
        size: entry.bytes.byteLength,
        lastModified: entry.mtime,
      };
    },
    async setModificationTime(p, mtime) {
      const np = norm(p);
      const entry = files.get(np);
      if (!entry) {
        throw notFound(np);
      }
      entry.mtime = mtime;
    },
    async getChildren(dirPath, options = {}) {
      const np = norm(dirPath);
      if (!dirs.has(np)) {
        if (options.ignoreAbsent) {
          return [];
        }
        throw notFound(np);
      }
      const prefix = np.endsWith("/") ? np : np + "/";
      const out = [];
      for (const fp of files.keys()) {
        if (fp.startsWith(prefix) && !fp.slice(prefix.length).includes("/")) {
          out.push(fp);
        }
      }
      for (const dp of dirs) {
        if (dp !== np && dp.startsWith(prefix) && !dp.slice(prefix.length).includes("/")) {
          out.push(dp);
        }
      }
      return out;
    },
    async read(p, options = {}) {
      const np = norm(p);
      if (customRead) {
        return customRead(np, options, defaultRead);
      }
      return defaultRead(np, options);
    },
    async readUTF8(p, options = {}) {
      const bytes = await IOUtils.read(p, options);
      return new TextDecoder().decode(bytes);
    },
    async readJSON(p, options = {}) {
      return JSON.parse(await IOUtils.readUTF8(p, options));
    },
    async write(p, bytes, options = {}) {
      const np = norm(p);
      if (customWrite) {
        return customWrite(np, bytes, options, defaultWrite);
      }
      return defaultWrite(np, bytes, options);
    },
    async writeUTF8(p, str, options = {}) {
      return IOUtils.write(p, new TextEncoder().encode(str), options);
    },
    async writeJSON(p, obj, options = {}) {
      const np = norm(p);
      if (customWriteJSON) {
        return customWriteJSON(np, obj, options, defaultWriteJSON);
      }
      return defaultWriteJSON(np, obj, options);
    },
    async move(src, dst) {
      const ns = norm(src);
      const nd = norm(dst);
      const entry = files.get(ns);
      if (!entry) {
        throw notFound(ns);
      }
      files.set(nd, entry);
      files.delete(ns);
    },
    async copy(src, dst) {
      const ns = norm(src);
      const nd = norm(dst);
      const entry = files.get(ns);
      if (!entry) {
        throw notFound(ns);
      }
      files.set(nd, { bytes: new Uint8Array(entry.bytes), mtime: Date.now() });
    },
    async remove(p, options = {}) {
      const np = norm(p);
      stats.removes.push(np);
      if (files.has(np)) {
        files.delete(np);
        return;
      }
      if (dirs.has(np)) {
        const prefix = np + "/";
        if (options.recursive) {
          for (const fp of Array.from(files.keys())) {
            if (fp.startsWith(prefix)) {
              files.delete(fp);
            }
          }
          for (const dp of Array.from(dirs)) {
            if (dp.startsWith(prefix)) {
              dirs.delete(dp);
            }
          }
        }
        dirs.delete(np);
        return;
      }
      if (!options.ignoreAbsent) {
        return;
      }
    },
  };

  async function defaultRead(np) {
    activeReads++;
    if (activeReads > stats.maxConcurrentReads) {
      stats.maxConcurrentReads = activeReads;
    }
    stats.reads.push(np);
    try {
      if (readDelayMs > 0) {
        await new Promise(r => setTimeout(r, readDelayMs));
      }
      const entry = files.get(np);
      if (!entry) {
        throw notFound(np);
      }
      return new Uint8Array(entry.bytes);
    } finally {
      activeReads--;
    }
  }

  async function defaultWrite(np, bytes, options = {}) {
    if (options.tmpPath && dirs.has(norm(options.tmpPath))) {
      throw new Error(`tmpPath is directory: ${options.tmpPath}`);
    }
    const parent = PathUtils.parent(np);
    if (!dirs.has(parent)) {
      if (files.has(parent)) {
        throw new Error(`Parent is a file: ${parent}`);
      }
      dirs.add(parent);
    }
    if (options.backupFile && files.has(np)) {
      files.set(norm(options.backupFile), files.get(np));
    }
    stats.writes.push(np);
    files.set(np, { bytes: new Uint8Array(bytes), mtime: Date.now() });
  }

  async function defaultWriteJSON(np, obj, options = {}) {
    return defaultWrite(
      np,
      new TextEncoder().encode(JSON.stringify(obj)),
      options
    );
  }

  return {
    files,
    dirs,
    stats,
    blockers,
    PathUtils,
    IOUtils,
    setReadDelay(ms) {
      readDelayMs = ms;
    },
    setCustomRead(fn) {
      customRead = fn;
    },
    setCustomWrite(fn) {
      customWrite = fn;
    },
    setCustomWriteJSON(fn) {
      customWriteJSON = fn;
    },
    resetStats() {
      stats.reads.length = 0;
      stats.writes.length = 0;
      stats.removes.length = 0;
      stats.maxConcurrentReads = 0;
    },
  };
}

// Load real Gecko .sys.mjs modules with a clean isolated mock environment.
let loadCounter = 0;
async function loadSessionModules(overrides = {}) {
  const vfs = createVirtualFS();
  const prefs = new Map([
    ["browser.sessionstore.upgradeBackup.maxUpgradeBackups", 3],
    ["browser.sessionstore.max_serialize_back", -1],
    ["browser.sessionstore.max_serialize_forward", -1],
    ["browser.sessionstore.interval", 15000],
    ["browser.sessionstore.interval.idle", 3600000],
    ["browser.sessionstore.idleDelay", 180],
    ...(overrides.prefs || []),
  ]);
  const logs = { error: [], warn: [], debug: [] };
  const observers = [];
  const closingKeys = new Set();

  const sessionStoreLogger = {
    isDebug: false,
    error(...args) {
      logs.error.push(args);
    },
    warn(...args) {
      logs.warn.push(args);
    },
    debug(...args) {
      logs.debug.push(args);
    },
  };

  let privacyLevel = 0;
  let currentState = { windows: [{ tabs: [] }], _closedWindows: [] };
  const SessionStoreStub = {
    isClosingTab(key) {
      return closingKeys.has(key);
    },
    isFormatVersionCompatible(version) {
      return Array.isArray(version);
    },
    willAutoRestore: false,
    getCurrentState() {
      return structuredClone(currentState);
    },
    keepOnlyWorthSavingTabs() {},
    ...(overrides.SessionStore || {}),
  };

  const PrivacyFilterStub = {
    filterPrivateWindowsAndTabs() {},
    filterCanonicalUrl(u) {
      return u;
    },
    filterSessionStorageData(v) {
      return privacyLevel >= 2 ? null : v;
    },
    filterFormData(v) {
      return privacyLevel >= 2 ? null : v;
    },
  };

  const LinkedTabsStub = {
    getClosingState() {
      return null;
    },
    getContentBrowser(tab) {
      return tab.linkedBrowser;
    },
  };

  const TabAttributesStub = {
    get() {
      return {};
    },
  };

  const HistoryTreeStub = {
    valid() {
      return false;
    },
  };

  const loadedBySpec = new Map();
  const cacheBust = `?t=${++loadCounter}`;

  globalThis.PathUtils = vfs.PathUtils;
  globalThis.IOUtils = vfs.IOUtils;
  globalThis.Services = {
    appinfo: { platformBuildID: "20261218010000" },
    prefs: {
      getIntPref(k, def) {
        return prefs.has(k) ? prefs.get(k) : def;
      },
      getCharPref(k) {
        if (!prefs.has(k)) {
          throw new Error(`Missing pref ${k}`);
        }
        return prefs.get(k);
      },
      setCharPref(k, v) {
        prefs.set(k, v);
      },
      getBoolPref(k, def = false) {
        return prefs.has(k) ? prefs.get(k) : def;
      },
      clearUserPref(k) {
        prefs.delete(k);
      },
    },
    obs: {
      notifyObservers(subject, topic) {
        observers.push({ subject, topic });
      },
    },
  };
  globalThis.Glean = {
    sessionRestore: {
      backupCanBeLoadedSessionFile: { record() {} },
      corruptFile: { true: { add() {} }, false: { add() {} } },
      allFilesCorrupt: { true: { add() {} }, false: { add() {} } },
      readFile: { accumulateSingleSample() {} },
      writeFile: { accumulateSingleSample() {} },
      fileSizeBytes: { accumulate() {} },
      collectData: { start: () => 1, stopAndAccumulate() {} },
    },
  };
  globalThis.Cc = {
    "@mozilla.org/widget/useridleservice;1": {
      getService() {
        return {
          addIdleObserver() {},
          removeIdleObserver() {},
        };
      },
    },
  };
  globalThis.Ci = { nsIUserIdleService: {} };
  globalThis.ChromeUtils = {
    defineESModuleGetters(target, map) {
      for (const [name, spec] of Object.entries(map)) {
        Object.defineProperty(target, name, {
          configurable: true,
          enumerable: true,
          get() {
            const mod = loadedBySpec.get(spec);
            if (!mod) {
              throw new Error(`Unregistered module spec: ${spec}`);
            }
            return mod[name];
          },
        });
      }
    },
  };

  const RunStateMod = await import(
    pathToFileURL(path.join(SESSIONSTORE_DIR, "RunState.sys.mjs")).href + cacheBust
  );
  const TabStateCacheMod = await import(
    pathToFileURL(path.join(SESSIONSTORE_DIR, "TabStateCache.sys.mjs")).href + cacheBust
  );
  const SessionTabRecordsMod = await import(
    pathToFileURL(path.join(SESSIONSTORE_DIR, "SessionTabRecords.sys.mjs")).href +
      cacheBust
  );
  const SessionWriterMod = await import(
    pathToFileURL(path.join(SESSIONSTORE_DIR, "SessionWriter.sys.mjs")).href +
      cacheBust
  );
  const SessionFileMod = await import(
    pathToFileURL(path.join(SESSIONSTORE_DIR, "SessionFile.sys.mjs")).href +
      cacheBust
  );
  const TabStateMod = await import(
    pathToFileURL(path.join(SESSIONSTORE_DIR, "TabState.sys.mjs")).href + cacheBust
  );

  loadedBySpec.set("resource:///modules/sessionstore/RunState.sys.mjs", RunStateMod);
  loadedBySpec.set(
    "resource:///modules/sessionstore/TabStateCache.sys.mjs",
    TabStateCacheMod
  );
  loadedBySpec.set(
    "resource:///modules/sessionstore/SessionTabRecords.sys.mjs",
    SessionTabRecordsMod
  );
  loadedBySpec.set(
    "resource:///modules/sessionstore/SessionWriter.sys.mjs",
    SessionWriterMod
  );
  loadedBySpec.set(
    "resource:///modules/sessionstore/SessionFile.sys.mjs",
    SessionFileMod
  );
  loadedBySpec.set("resource:///modules/sessionstore/SessionStore.sys.mjs", {
    SessionStore: SessionStoreStub,
  });
  loadedBySpec.set("resource:///modules/sessionstore/SessionLogger.sys.mjs", {
    sessionStoreLogger,
  });
  loadedBySpec.set("resource://gre/modules/sessionstore/PrivacyFilter.sys.mjs", {
    PrivacyFilter: PrivacyFilterStub,
  });
  loadedBySpec.set("resource://gre/modules/sessionstore/PrivacyLevel.sys.mjs", {
    PrivacyLevel: {
      get privacyLevel() {
        return privacyLevel;
      },
    },
  });
  loadedBySpec.set("resource://gre/modules/sessionstore/HistoryTree.sys.mjs", {
    HistoryTree: HistoryTreeStub,
  });
  loadedBySpec.set("resource:///modules/LinkedTabs.sys.mjs", {
    LinkedTabs: LinkedTabsStub,
  });
  loadedBySpec.set("resource:///modules/sessionstore/TabAttributes.sys.mjs", {
    TabAttributes: TabAttributesStub,
  });
  loadedBySpec.set("resource://gre/modules/PrivateBrowsingUtils.sys.mjs", {
    PrivateBrowsingUtils: { permanentPrivateBrowsing: false },
  });

  return {
    vfs,
    logs,
    observers,
    closingKeys,
    setPrivacyLevel(v) {
      privacyLevel = v;
    },
    setCurrentState(s) {
      currentState = s;
    },
    RunState: RunStateMod.RunState,
    TabStateCache: TabStateCacheMod.TabStateCache,
    TabState: TabStateMod.TabState,
    SessionTabRecords: SessionTabRecordsMod.SessionTabRecords,
    SessionTabRecordWriter: SessionTabRecordsMod.SessionTabRecordWriter,
    SessionWriter: SessionWriterMod.SessionWriter,
    SessionFile: SessionFileMod.SessionFile,
    SessionStoreStub,
    loadedBySpec,
  };
}

// Helper to test SessionSaver.sys.mjs by rewriting its three resource:// static
// imports into a temp shim-backed ESM module via vm/data URL.
async function loadSessionSaverWithEnv(env) {
  const src = fs.readFileSync(
    path.join(SESSIONSTORE_DIR, "SessionSaver.sys.mjs"),
    "utf8"
  );
  const timers = {
    timeouts: new Map(),
    idleCallbacks: new Map(),
    nextId: 1,
    firedTimeouts: 0,
    firedIdle: 0,
  };
  globalThis.__WF_TEST_SAVER_DEPS__ = {
    setTimeout(fn, delay) {
      const id = timers.nextId++;
      timers.timeouts.set(id, { fn, delay });
      return id;
    },
    clearTimeout(id) {
      timers.timeouts.delete(id);
    },
    requestIdleCallback(fn) {
      const id = timers.nextId++;
      timers.idleCallbacks.set(id, fn);
      return id;
    },
    cancelIdleCallback(id) {
      timers.idleCallbacks.delete(id);
    },
    XPCOMUtils: {
      defineLazyPreferenceGetter(obj, prop, _pref, defaultValue) {
        obj[prop] = defaultValue;
      },
    },
    AppConstants: { platform: "linux" },
  };
  const rewritten = src
    .replace(
      /import\s*\{[\s\S]*?\}\s*from\s*"resource:\/\/gre\/modules\/Timer\.sys\.mjs";/,
      "const { cancelIdleCallback, clearTimeout, requestIdleCallback, setTimeout } = globalThis.__WF_TEST_SAVER_DEPS__;"
    )
    .replace(
      /import\s*\{\s*XPCOMUtils\s*\}\s*from\s*"resource:\/\/gre\/modules\/XPCOMUtils\.sys\.mjs";/,
      "const { XPCOMUtils } = globalThis.__WF_TEST_SAVER_DEPS__;"
    )
    .replace(
      /import\s*\{\s*AppConstants\s*\}\s*from\s*"resource:\/\/gre\/modules\/AppConstants\.sys\.mjs";/,
      "const { AppConstants } = globalThis.__WF_TEST_SAVER_DEPS__;"
    );
  const dataUrl =
    "data:text/javascript;base64," + Buffer.from(rewritten, "utf8").toString("base64");
  const mod = await import(dataUrl);
  return {
    SessionSaver: mod.SessionSaver,
    timers,
    flushTimeouts() {
      const list = Array.from(timers.timeouts.entries());
      timers.timeouts.clear();
      for (const [, { fn }] of list) {
        timers.firedTimeouts++;
        fn();
      }
    },
    flushIdle() {
      const list = Array.from(timers.idleCallbacks.entries());
      timers.idleCallbacks.clear();
      for (const [, fn] of list) {
        timers.firedIdle++;
        fn();
      }
    },
  };
}

test("1. Delta-encoded _shared handles multi-span equal-length and unequal-length CSP strings losslessly", async () => {
  const env = await loadSessionModules();
  const { SessionTabRecordWriter, SessionTabRecords, vfs } = env;
  const dir = "/profile/sessionstore-backups/tab-records";
  const writer = new SessionTabRecordWriter(dir);

  // Replicate exact real-world pathology: 400 x 19KB base64 CSP strings differing
  // in a 640-byte nonce region AND a 1-byte trailing char at the end!
  const prefix = "POLICY_HEADER_PREFIX_" + "A".repeat(2200);
  const midFixed = "MID_BODY_" + "B".repeat(16000);
  const entries = [];
  for (let i = 0; i < 120; i++) {
    const nonce = ("NONCE" + String(i).padStart(6, "0")).repeat(50).slice(0, 640);
    const tailChar = i % 2 === 0 ? "X" : "Y";
    const policy = prefix + nonce + midFixed + tailChar + "=";
    // Also test unequal-length delta variant
    const altPolicy =
      prefix + "ALT_" + String(i) + "_" + "C".repeat(i % 17) + midFixed + "Z=";
    entries.push({
      url: `https://app.example.test/page/${i % 10}`,
      title: `App Page Title Repeated Across Entries ${i % 5}`,
      policyContainer: i % 3 === 0 ? altPolicy : policy,
      referrerInfo: "REFERRER_INFO_" + "R".repeat(200),
      docshellUUID: "{11111111-2222-3333-4444-555555555555}",
    });
  }

  const state = {
    version: ["sessionrestore", 1],
    windows: [
      {
        tabs: [],
        _closedTabs: [{ state: { entries, index: entries.length } }],
      },
    ],
  };

  const rawJsonLen = JSON.stringify(state).length;
  const { checkpoint } = await writer.prepare(state);
  const recId = checkpoint.windows[0]._closedTabs[0].state._recoveryTabRecord;
  assert.ok(recId, "Closed tab offloaded to tab-record");
  assert.equal(checkpoint.version[1], 3, "Checkpoint uses format v3");

  const recPath = `${dir}/${recId}.jsonlz4`;
  const recText = await vfs.IOUtils.readUTF8(recPath);
  const recObj = JSON.parse(recText);
  assert.ok(
    recObj._shared.some(item => Array.isArray(item)),
    "_shared uses unified delta patch tuples"
  );
  // 120 x 19KB = ~2.3MB raw -> should shrink below 200KB (>90% reduction!)
  assert.ok(
    recText.length < rawJsonLen * 0.15,
    `Expected >85% reduction, got ${recText.length} vs ${rawJsonLen}`
  );

  // Verify live state was NOT mutated
  assert.equal(typeof state.windows[0]._closedTabs[0].state.entries[0].policyContainer, "string");

  // Verify 100% lossless round-trip
  const { state: expanded, incomplete } = await SessionTabRecords.expand(checkpoint, dir);
  assert.equal(incomplete, false);
  assert.deepEqual(expanded, state);
});

test("2. Lossless wireframe packing, deduplication, and non-standard fallback", async () => {
  const env = await loadSessionModules();
  const { SessionTabRecordWriter, SessionTabRecords, vfs } = env;
  const dir = "/profile/sessionstore-backups/tab-records";
  const writer = new SessionTabRecordWriter(dir);

  const makeWf = seed => ({
    version: 1,
    canvasBackground: 4294967295,
    rects: Array.from({ length: 80 }, (_, idx) => ({
      x: idx * 12.5 + seed,
      y: idx * 8.25,
      width: 120.5,
      height: 18,
      type: idx % 3 === 0 ? "background" : idx % 3 === 1 ? "image" : "text",
      color: idx % 2 === 0 ? 4294967295 : 4278190080,
    })),
  });

  const sharedWf = makeWf(0);
  const customWf = { version: 2, canvasBackground: 0, rects: [], extraFutureField: "keep-me" };
  const state = {
    version: ["sessionrestore", 1],
    windows: [
      {
        tabs: [],
        _closedTabs: [
          {
            state: {
              entries: [
                { url: "https://example.org/wf/1", wireframe: sharedWf },
                { url: "https://example.org/wf/2", wireframe: structuredClone(sharedWf) },
                { url: "https://example.org/wf/3", wireframe: makeWf(5) },
                { url: "https://example.org/wf/4", wireframe: customWf },
              ],
              index: 4,
            },
          },
        ],
      },
    ],
  };

  const rawLen = JSON.stringify(state).length;
  const { checkpoint } = await writer.prepare(state);
  const recId = checkpoint.windows[0]._closedTabs[0].state._recoveryTabRecord;
  const recText = await vfs.IOUtils.readUTF8(`${dir}/${recId}.jsonlz4`);
  const recObj = JSON.parse(recText);
  assert.equal(recObj._wireframes.length, 2, "Identical wireframes deduplicated into 2 packed entries");
  assert.equal(recObj.entries[0].wireframe, 0);
  assert.equal(recObj.entries[1].wireframe, 0);
  assert.equal(recObj.entries[2].wireframe, 1);
  assert.deepEqual(recObj.entries[3].wireframe, customWf, "Non-standard wireframe kept verbatim");
  assert.ok(recText.length < rawLen * 0.45, `Wireframe packing shrunk ${rawLen} -> ${recText.length}`);

  const { state: expanded, incomplete } = await SessionTabRecords.expand(checkpoint, dir);
  assert.equal(incomplete, false);
  assert.deepEqual(expanded, state);
  // Expanded wireframes must not alias across entries
  assert.notEqual(
    expanded.windows[0]._closedTabs[0].state.entries[0].wireframe,
    expanded.windows[0]._closedTabs[0].state.entries[1].wireframe
  );
});

test("3. Bottom-up child entry subtree deduplication (_entries) slashes repeated iframe history trees", async () => {
  const env = await loadSessionModules();
  const { SessionTabRecordWriter, SessionTabRecords, vfs } = env;
  const dir = "/profile/sessionstore-backups/tab-records";
  const writer = new SessionTabRecordWriter(dir);

  const deepChild = {
    url: "https://frames.example.org/inner/widget",
    title: "Nested Widget",
    srcdocData: "<html><body>" + "D".repeat(400) + "</body></html>",
    baseURI: "https://frames.example.org/base/",
    docshellUUID: "{aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee}",
  };
  const midChildren = Array.from({ length: 15 }, (_, k) => ({
    url: `https://frames.example.org/slot/${k}`,
    title: `Iframe Slot ${k}`,
    children: [structuredClone(deepChild)],
  }));
  const entries = Array.from({ length: 40 }, (_, i) => ({
    url: `https://site.example.org/step/${i}`,
    title: `Step ${i}`,
    children: structuredClone(midChildren),
  }));

  const state = {
    version: ["sessionrestore", 1],
    windows: [{ tabs: [], _closedTabs: [{ state: { entries, index: 40 } }] }],
  };
  const rawLen = JSON.stringify(state).length;
  const { checkpoint } = await writer.prepare(state);
  const recId = checkpoint.windows[0]._closedTabs[0].state._recoveryTabRecord;
  const recText = await vfs.IOUtils.readUTF8(`${dir}/${recId}.jsonlz4`);
  const recObj = JSON.parse(recText);
  assert.ok(Array.isArray(recObj._entries) && recObj._entries.length >= 16);
  assert.ok(
    recText.length < rawLen * 0.05,
    `Expected >95% child-tree reduction, got ${recText.length} vs ${rawLen}`
  );

  const { state: expanded, incomplete } = await SessionTabRecords.expand(checkpoint, dir);
  assert.equal(incomplete, false);
  assert.deepEqual(expanded, state);
  // Verify expanded children are independent objects (no accidental aliasing)
  assert.notEqual(
    expanded.windows[0]._closedTabs[0].state.entries[0].children[0],
    expanded.windows[0]._closedTabs[0].state.entries[1].children[0]
  );

  // Regression: entries containing ONLY non-object children (e.g. [null]) must not
  // leak internal child tokens into the serialized record!
  const nonObjChildState = {
    version: ["sessionrestore", 1],
    windows: [
      {
        tabs: [],
        _closedTabs: [
          {
            state: {
              entries: [
                { url: "https://site.example.org/null-child", children: [null] },
              ],
              index: 1,
            },
          },
        ],
      },
    ],
  };
  const { checkpoint: nullChildCkpt } = await writer.prepare(nonObjChildState);
  const nullRecId =
    nullChildCkpt.windows[0]._closedTabs[0].state._recoveryTabRecord;
  const nullRecObj = JSON.parse(
    await vfs.IOUtils.readUTF8(`${dir}/${nullRecId}.jsonlz4`)
  );
  assert.deepEqual(nullRecObj.entries[0].children, [null]);
  const { state: nullExpanded, incomplete: nullInc } =
    await SessionTabRecords.expand(nullChildCkpt, dir);
  assert.equal(nullInc, false);
  assert.deepEqual(nullExpanded, nonObjChildState);
});

test("4. Cross-record large image blob deduplication, refcounting, pruning, and corruption fallback", async () => {
  const env = await loadSessionModules();
  const { SessionWriter, SessionFile, vfs } = env;
  const { Paths } = SessionFile;

  SessionWriter.init("empty", false, Paths, {
    maxUpgradeBackups: 3,
    maxSerializeBack: -1,
    maxSerializeForward: -1,
  });

  const sharedIcon = "data:image/png;base64," + "I".repeat(8192);
  const wrapperIcon = "data:image/png;base64," + "W".repeat(6144);
  const state = {
    version: ["sessionrestore", 1],
    windows: [
      {
        tabs: [],
        _closedTabs: Array.from({ length: 12 }, (_, i) => ({
          image: i === 0 ? wrapperIcon : sharedIcon,
          title: `Closed ${i}`,
          state: {
            entries: [{ url: `https://example.org/tab/${i}`, title: `T${i}` }],
            index: 1,
            image: sharedIcon,
          },
        })),
      },
    ],
  };

  await SessionWriter.write(state);
  const children = await vfs.IOUtils.getChildren(Paths.tabRecords);
  const blobFiles = children.filter(p => vfs.PathUtils.filename(p).startsWith("b-"));
  assert.equal(blobFiles.length, 2, "12 tabs sharing 2 large icons store only 2 blob files on disk");

  // Round-trip via SessionFile.read()
  const restored = await SessionFile.read();
  assert.equal(restored.origin, "recovery");
  assert.deepEqual(restored.parsed, state);

  // Write a second generation (different state without those icons), then corrupt the newer blob
  const iconNew = "data:image/png;base64," + "N".repeat(8192);
  const newer = {
    version: ["sessionrestore", 1],
    windows: [
      {
        tabs: [],
        _closedTabs: [
          {
            image: iconNew,
            state: {
              entries: [{ url: "https://example.org/new", title: "New" }],
              index: 1,
              image: iconNew,
            },
          },
        ],
      },
    ],
  };
  await SessionWriter.write(newer);
  // Both old blobs and new blob exist (two-generation protection)
  let allBlobs = (await vfs.IOUtils.getChildren(Paths.tabRecords)).filter(p =>
    vfs.PathUtils.filename(p).startsWith("b-")
  );
  assert.equal(allBlobs.length, 3);

  // Corrupt the newer blob -> SessionFile.read() must detect corruption and fall back to recoveryBackup!
  const newBlobPath = allBlobs.find(p => !blobFiles.includes(p));
  await vfs.IOUtils.writeUTF8(newBlobPath, JSON.stringify("corrupted"));
  const fallback = await SessionFile.read();
  assert.equal(fallback.origin, "recoveryBackup");
  assert.deepEqual(fallback.parsed, state);

  // Two empty writes prune all unreferenced blobs and records
  const empty = { version: ["sessionrestore", 1], windows: [{ tabs: [] }] };
  await SessionWriter.write(empty);
  await SessionWriter.write(empty);
  const remaining = await vfs.IOUtils.getChildren(Paths.tabRecords, { ignoreAbsent: true });
  assert.equal(remaining.length, 0, "All unreferenced records and blobs pruned after 2 rotations");
});

test("5. Heavy loaded tabs offload cleanly via TabState.collect while tiny loaded tabs stay inline", async () => {
  const env = await loadSessionModules();
  const { TabState, TabStateCache, SessionTabRecordWriter, SessionTabRecords, vfs } = env;
  const dir = "/profile/sessionstore-backups/tab-records";
  const writer = new SessionTabRecordWriter(dir);

  function makeMockTab({ pending = false, icon = "" } = {}) {
    const permanentKey = {};
    const tab = {
      lastAccessed: 1700000000000,
      pinned: false,
      hidden: false,
      userContextId: 0,
      linkedPanel: pending ? null : "panel-1",
      hasAttribute(attr) {
        return attr === "pending" && pending;
      },
      documentGlobal: {
        gBrowser: { getIcon: () => icon },
      },
      linkedBrowser: {
        permanentKey,
        audioMuted: false,
        documentGlobal: {
          gURLBar: { getSearchMode: () => null },
        },
        userTypedValue: "",
        didStartLoadSinceLastUserTyping: () => false,
      },
    };
    return tab;
  }

  const smallLoaded = makeMockTab({ pending: false, icon: "https://example.org/favicon.ico" });
  TabStateCache.update(smallLoaded.linkedBrowser.permanentKey, {
    history: {
      entries: [{ url: "https://example.org/small", title: "Small" }],
      index: 1,
    },
  });

  const heavyLoaded = makeMockTab({
    pending: false,
    icon: "data:image/png;base64," + "H".repeat(6000),
  });
  TabStateCache.update(heavyLoaded.linkedBrowser.permanentKey, {
    history: {
      entries: Array.from({ length: 25 }, (_, i) => ({
        url: `https://heavy.example.org/page/${i}`,
        title: `Heavy ${i}`,
        policyContainer: "CSP_" + "P".repeat(4000),
      })),
      index: 25,
    },
  });

  const smallData = TabState.collect(smallLoaded);
  const heavyData = TabState.collect(heavyLoaded);
  const state = {
    version: ["sessionrestore", 1],
    windows: [{ tabs: [smallData, heavyData] }],
  };

  const { checkpoint } = await writer.prepare(state);
  assert.equal(
    checkpoint.windows[0].tabs[0]._recoveryTabRecord,
    undefined,
    "Tiny loaded tab stays inline to avoid file churn"
  );
  assert.ok(
    checkpoint.windows[0].tabs[1]._recoveryTabRecord,
    "Heavy loaded tab offloads to tab-records so recovery.jsonlz4 stays tiny"
  );

  // Unchanged second save hits WeakMap revision cache with zero writes
  vfs.resetStats();
  const secondState = {
    version: ["sessionrestore", 1],
    windows: [{ tabs: [TabState.collect(smallLoaded), TabState.collect(heavyLoaded)] }],
  };
  await writer.prepare(secondState);
  assert.equal(vfs.stats.writes.length, 0, "Unchanged heavy loaded tab hits cache with 0 writes");

  // Mutating the loaded tab's history creates a new snapshot and writes updated record
  TabStateCache.update(heavyLoaded.linkedBrowser.permanentKey, {
    historychange: {
      fromIdx: 24,
      entries: [{ url: "https://heavy.example.org/page/25", title: "Heavy 25" }],
      index: 26,
    },
  });
  const thirdState = {
    version: ["sessionrestore", 1],
    windows: [{ tabs: [TabState.collect(smallLoaded), TabState.collect(heavyLoaded)] }],
  };
  const { checkpoint: ckpt3 } = await writer.prepare(thirdState);
  assert.ok(vfs.stats.writes.length >= 1, "Updated heavy loaded tab writes new record");

  const { state: expanded, incomplete } = await SessionTabRecords.expand(ckpt3, dir);
  assert.equal(incomplete, false);
  assert.deepEqual(expanded, thirdState);
});

test("6. extData string deduplication in checkpoint + numeric extData conflict safety", async () => {
  const env = await loadSessionModules();
  const { SessionTabRecordWriter, SessionTabRecords } = env;
  const dir = "/profile/sessionstore-backups/tab-records";
  const writer = new SessionTabRecordWriter(dir);

  const wsId = "workspace-uuid-12345678-1234-1234-1234-123456789abc";
  const ancestors = JSON.stringify(["tab-root-0001", "tab-parent-0002", "tab-child-0003"]);
  const state = {
    version: ["sessionrestore", 1],
    windows: [
      {
        tabs: Array.from({ length: 10 }, (_, i) => ({
          entries: [{ url: `https://example.org/t/${i}` }],
          index: 1,
          extData: {
            "waterfox:tree-workspace-id": wsId,
            "treeTabs:ancestors": ancestors,
          },
        })),
      },
    ],
  };

  const { checkpoint } = await writer.prepare(state);
  assert.ok(Array.isArray(checkpoint._shared));
  assert.equal(typeof checkpoint.windows[0].tabs[0].extData["waterfox:tree-workspace-id"], "number");
  // Live state extData must not be mutated
  assert.equal(state.windows[0].tabs[0].extData["waterfox:tree-workspace-id"], wsId);

  const { state: expanded, incomplete } = await SessionTabRecords.expand(checkpoint, dir);
  assert.equal(incomplete, false);
  assert.deepEqual(expanded, state);

  // Numeric extData value triggers conflict guard -> stays completely lossless!
  const numericState = {
    version: ["sessionrestore", 1],
    windows: [
      {
        tabs: [
          {
            entries: [{ url: "https://example.org/num/0" }],
            index: 1,
            extData: { numericKey: 0, "waterfox:tree-workspace-id": wsId },
          },
          {
            entries: [{ url: "https://example.org/num/1" }],
            index: 1,
            extData: { "waterfox:tree-workspace-id": wsId },
          },
        ],
      },
    ],
  };
  const { checkpoint: numCkpt } = await writer.prepare(numericState);
  assert.equal(numCkpt._shared, undefined, "Numeric extData value safely disables _shared indexing");
  assert.deepEqual(numCkpt, numericState);
});

test("7. Security/integrity: corrupt or cyclic _shared delta, _wireframes, and _entries fail cleanly", async () => {
  const env = await loadSessionModules();
  const { SessionTabRecords, vfs } = env;
  const dir = "/profile/sessionstore-backups/tab-records";
  await vfs.IOUtils.makeDirectory(dir);

  async function writeRawRecord(obj) {
    const bytes = new TextEncoder().encode(JSON.stringify(obj));
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    const id = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
    await vfs.IOUtils.write(`${dir}/${id}.jsonlz4`, bytes);
    return {
      version: ["waterfox-session-recovery", 3, ["sessionrestore", 1]],
      windows: [{ tabs: [{ entries: [{ url: "https://fallback.example/" }], index: 1, _recoveryTabRecord: id }] }],
    };
  }

  // Forward/cyclic delta reference in _shared
  const badDelta = await writeRawRecord({
    entries: [{ url: 0 }],
    _shared: [[0, 0, 0, "x"]],
  });
  assert.equal((await SessionTabRecords.expand(badDelta, dir)).incomplete, true);

  // Out-of-bounds delta offset
  const badPatch = await writeRawRecord({
    entries: [{ url: 1 }],
    _shared: ["hello", [0, 10, 1, "z"]],
  });
  assert.equal((await SessionTabRecords.expand(badPatch, dir)).incomplete, true);

  // Cyclic/forward child reference in _entries
  const badEntries = await writeRawRecord({
    entries: [{ url: "https://a.test/", children: [0] }],
    _entries: [{ url: "https://b.test/", children: [0] }],
  });
  assert.equal((await SessionTabRecords.expand(badEntries, dir)).incomplete, true);

  // Invalid wireframe rect type index
  const badWf = await writeRawRecord({
    entries: [{ url: "https://a.test/", wireframe: 0 }],
    _wireframes: [[1, 0, [0], [0, 0, 10, 10, 99, 0]]],
  });
  assert.equal((await SessionTabRecords.expand(badWf, dir)).incomplete, true);
});

test("8. Backward compatibility: v1 and v2 checkpoints expand cleanly and upgrade to v3", async () => {
  const env = await loadSessionModules();
  const { SessionTabRecords, SessionTabRecordWriter, vfs } = env;
  const dir = "/profile/sessionstore-backups/tab-records";
  await vfs.IOUtils.makeDirectory(dir);

  const policy = "V2_POLICY_" + "P".repeat(256);
  const v2Payload = {
    entries: [
      { url: "https://v2.example/1", policyContainer: 0 },
      { url: "https://v2.example/2", policyContainer: 0 },
    ],
    _shared: [policy],
  };
  const bytes = new TextEncoder().encode(JSON.stringify(v2Payload));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const id = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
  await vfs.IOUtils.write(`${dir}/${id}.jsonlz4`, bytes);

  const v2Ckpt = {
    version: ["waterfox-session-recovery", 2, ["sessionrestore", 1]],
    windows: [
      {
        tabs: [],
        _closedTabs: [
          {
            state: {
              entries: [{ url: "https://v2.example/2" }],
              index: 2,
              _recoveryTabRecord: id,
            },
          },
        ],
      },
    ],
  };
  assert.equal(SessionTabRecords.isCheckpoint(v2Ckpt), true);
  const { state, incomplete } = await SessionTabRecords.expand(v2Ckpt, dir);
  assert.equal(incomplete, false);
  assert.equal(state.windows[0]._closedTabs[0].state.entries[0].policyContainer, policy);

  // Re-preparing upgrades to v3 seamlessly
  const writer = new SessionTabRecordWriter(dir);
  const { checkpoint: v3Ckpt } = await writer.prepare(state);
  assert.equal(v3Ckpt.version[1], 3);
  const { state: roundTripped, incomplete: inc3 } = await SessionTabRecords.expand(v3Ckpt, dir);
  assert.equal(inc3, false);
  assert.deepEqual(roundTripped, state);
});

test("9. Parallel expand() + verifiedFiles handoff eliminates redundant first-save disk reads", async () => {
  const env = await loadSessionModules();
  const { SessionFile, SessionWriter, vfs } = env;
  const { Paths } = SessionFile;

  SessionWriter.init("empty", false, Paths, {
    maxUpgradeBackups: 3,
    maxSerializeBack: -1,
    maxSerializeForward: -1,
  });

  const bigIcon = "data:image/png;base64," + "K".repeat(5000);
  const state = {
    version: ["sessionrestore", 1],
    windows: [
      {
        tabs: [],
        _closedTabs: Array.from({ length: 24 }, (_, i) => ({
          image: bigIcon,
          state: {
            entries: [{ url: `https://parallel.example/${i}`, title: `P${i}` }],
            index: 1,
            image: bigIcon,
            formdata: { id: { f: `val-${i}` } },
          },
        })),
      },
    ],
  };

  await SessionWriter.write(state);

  // Simulate fresh boot with SessionFile.read() + artificial 5ms read latency to verify concurrency
  const env2 = await loadSessionModules();
  // Copy virtual disk files from env to env2
  for (const d of env.vfs.dirs) env2.vfs.dirs.add(d);
  for (const [k, v] of env.vfs.files) env2.vfs.files.set(k, { bytes: new Uint8Array(v.bytes), mtime: v.mtime });

  env2.vfs.setReadDelay(5);
  const readRes = await env2.SessionFile.read();
  assert.equal(readRes.origin, "recovery");
  assert.deepEqual(readRes.parsed, state);
  assert.ok(
    env2.vfs.stats.maxConcurrentReads > 1,
    `Expected parallel expand() reads, observed maxConcurrentReads=${env2.vfs.stats.maxConcurrentReads}`
  );

  // First periodic write after boot reuses verified v3 records with ZERO tab-record reads or writes!
  env2.vfs.setReadDelay(0);
  env2.vfs.resetStats();
  await env2.SessionFile.write(readRes.parsed);
  const recReads = env2.vfs.stats.reads.filter(p => p.includes("/tab-records/"));
  const recWrites = env2.vfs.stats.writes.filter(p => p.includes("/tab-records/"));
  assert.equal(recReads.length, 0, "First save after read() skipped redundant tab-record reads");
  assert.equal(recWrites.length, 0, "First save after read() skipped redundant tab-record writes");

  // If a record disappears from disk before a fresh boot save, it must still be detected and rewritten!
  const env3 = await loadSessionModules();
  for (const d of env.vfs.dirs) env3.vfs.dirs.add(d);
  for (const [k, v] of env.vfs.files) env3.vfs.files.set(k, { bytes: new Uint8Array(v.bytes), mtime: v.mtime });
  const readRes3 = await env3.SessionFile.read();
  const oneRec = (await env3.vfs.IOUtils.getChildren(env3.SessionFile.Paths.tabRecords)).find(
    p => !env3.vfs.PathUtils.filename(p).startsWith("b-")
  );
  await env3.vfs.IOUtils.remove(oneRec);
  await env3.SessionFile.write(readRes3.parsed);
  assert.equal(await env3.vfs.IOUtils.exists(oneRec), true, "Disappeared pre-verified record was rewritten");
});

test("10. SessionFile early-writer guard awaits in-flight read() cleanly and rejects only if read() was never called", async () => {
  // Case A: write() called when read() was NEVER started -> still rejects cleanly
  const envNeverRead = await loadSessionModules();
  await envNeverRead.SessionFile.write({ windows: [{ tabs: [] }] });
  assert.equal(envNeverRead.logs.error.length, 1);
  assert.match(String(envNeverRead.logs.error[0][1]), /called too early/);

  // Case B: write() called WHILE a slow SessionFile.read() is in flight -> awaits read() and succeeds!
  const envRace = await loadSessionModules();
  const initial = {
    version: ["sessionrestore", 1],
    windows: [{ tabs: [{ entries: [{ url: "https://existing.example/" }], index: 1 }] }],
  };
  await envRace.vfs.IOUtils.makeDirectory(envRace.SessionFile.Paths.backups);
  await envRace.vfs.IOUtils.writeJSON(envRace.SessionFile.Paths.recovery, initial);

  let releaseRead;
  const readBlocked = new Promise(r => {
    releaseRead = r;
  });
  let readEntered;
  const enteredPromise = new Promise(r => {
    readEntered = r;
  });
  envRace.vfs.setCustomRead(async (np, opts, fallback) => {
    if (np === envRace.SessionFile.Paths.recovery) {
      readEntered();
      await readBlocked;
    }
    return fallback(np, opts);
  });

  // Spy on SessionWriter.init to ensure concurrent racing getWriter() calls
  // initialize SessionWriter strictly ONCE (never double-init with cleared state).
  let initCalls = 0;
  const origWriterInit = envRace.SessionWriter.init.bind(envRace.SessionWriter);
  envRace.SessionWriter.init = (...args) => {
    initCalls++;
    return origWriterInit(...args);
  };

  const readPromise = envRace.SessionFile.read();
  await enteredPromise;

  const updated = {
    version: ["sessionrestore", 1],
    windows: [{ tabs: [{ entries: [{ url: "https://updated.example/" }], index: 1 }] }],
  };
  // Launch TWO concurrent writes while read() is still in-flight!
  const write1 = envRace.SessionFile.write(updated);
  const write2 = envRace.SessionFile.write(updated);

  releaseRead();
  const [readOut] = await Promise.all([readPromise, write1, write2]);
  assert.equal(readOut.origin, "recovery");
  assert.deepEqual(readOut.parsed, initial);
  assert.equal(initCalls, 1, "Concurrent getWriter() calls must call SessionWriter.init strictly once");
  assert.equal(
    envRace.logs.error.length,
    0,
    `Expected zero errors when write() races in-flight read(), got: ${JSON.stringify(envRace.logs.error)}`
  );
  // Confirm the queued writes actually persisted after read() completed
  envRace.vfs.setCustomRead(null);
  const after = await envRace.SessionFile.read();
  assert.deepEqual(after.parsed, updated);
});

test("11. SessionSaver guards premature saves while RunState.isStopped and late callbacks after RunState.isClosed", async () => {
  const env = await loadSessionModules();
  const { SessionSaver, timers, flushTimeouts, flushIdle } =
    await loadSessionSaverWithEnv(env);

  let writeCalls = 0;
  const origWrite = env.SessionFile.write.bind(env.SessionFile);
  env.loadedBySpec.set("resource:///modules/sessionstore/SessionFile.sys.mjs", {
    SessionFile: {
      ...env.SessionFile,
      write(data) {
        writeCalls++;
        return origWrite(data);
      },
    },
  });

  // 1. While RunState.isStopped (boot read still in progress), runDelayed() must not schedule a timer!
  assert.equal(env.RunState.isStopped, true);
  SessionSaver.runDelayed();
  assert.equal(timers.timeouts.size, 0, "runDelayed() does not schedule while RunState.isStopped");
  assert.equal(writeCalls, 0);

  // 2. Once RunState.setRunning() happens, runDelayed() schedules normally
  env.RunState.setRunning();
  await env.SessionFile.read();
  SessionSaver.runDelayed();
  assert.equal(timers.timeouts.size, 1, "runDelayed() schedules once RunState.isRunning");

  // 3. If shutdown closes RunState BEFORE the idle callback fires, saveStateAsyncWhenIdle must no-op (zero 'SessionFile is closed' errors!)
  flushTimeouts();
  assert.equal(timers.idleCallbacks.size, 1);
  env.RunState.setQuitting();
  env.RunState.setClosing();
  env.RunState.setClosed();
  flushIdle();
  assert.equal(writeCalls, 0, "Idle callback after RunState.isClosed does not call SessionFile.write");
  assert.equal(env.logs.error.length, 0, "Zero SessionFile-is-closed errors logged");

  // 4. Subsequent runDelayed() and run() after RunState.isClosed must also be clean no-ops
  SessionSaver.runDelayed();
  assert.equal(timers.timeouts.size, 0);
  await SessionSaver.run();
  assert.equal(writeCalls, 0);
  assert.equal(env.logs.error.length, 0);
});

test("12. SessionStore.saveStateDelayed guards RunState.isStopped / isClosed and replays deferred save on fresh profile", () => {
  const src = fs.readFileSync(
    path.join(SESSIONSTORE_DIR, "SessionStore.sys.mjs"),
    "utf8"
  );
  assert.match(src, /_saveDeferredWhileStopped:\s*false/);
  assert.match(
    src,
    /saveStateDelayed\(aWindow = null\)\s*\{[\s\S]*?if \(lazy\.RunState\.isClosed\)\s*\{\s*return;\s*\}[\s\S]*?if \(lazy\.RunState\.isStopped\)\s*\{\s*this\._saveDeferredWhileStopped = true;\s*return;\s*\}/
  );
  assert.match(
    src,
    /if \(this\._saveDeferredWhileStopped\)\s*\{\s*this\._saveDeferredWhileStopped = false;\s*lazy\.SessionSaver\.runDelayed\(\);\s*\}/
  );
});

test("13. All legacy xpcshell tasks in test_recovery_tab_records.js and test_tab_state_cache.js pass against updated modules", async () => {
  async function runXpcshellFile(filename) {
    const env = await loadSessionModules();
    const tasks = [];
    const Assert = {
      ok(cond, msg) {
        assert.ok(cond, msg);
      },
      equal(a, b, msg) {
        assert.equal(a, b, msg);
      },
      notEqual(a, b, msg) {
        assert.notEqual(a, b, msg);
      },
      strictEqual(a, b, msg) {
        assert.strictEqual(a, b, msg);
      },
      deepEqual(a, b, msg) {
        assert.deepEqual(a, b, msg);
      },
      greater(a, b, msg) {
        assert.ok(a > b, msg || `Expected ${a} > ${b}`);
      },
      less(a, b, msg) {
        assert.ok(a < b, msg || `Expected ${a} < ${b}`);
      },
      async rejects(promise, regex, msg) {
        await assert.rejects(promise, regex, msg);
      },
    };
    const InternalError = class InternalError extends Error {
      constructor(message) {
        super(message);
        this.name = "InternalError";
      }
    };
    // SessionStartup mock for test_oversized_shutdown_falls_back_to_recovery_checkpoint
    const SessionStartupStub = {
      _onSessionFileRead(file) {
        // Real SessionStartup only accesses file.source when observers exist.
        void file.parsed;
      },
    };
    env.loadedBySpec.set(
      "resource:///modules/sessionstore/SessionStartup.sys.mjs",
      { SessionStartup: SessionStartupStub }
    );
    const ChromeUtilsForTest = {
      ...globalThis.ChromeUtils,
      importESModule(spec) {
        const mod = env.loadedBySpec.get(spec);
        if (!mod) {
          throw new Error(`Unregistered importESModule spec: ${spec}`);
        }
        return mod;
      },
    };
    const sandbox = {
      console,
      Promise,
      Set,
      Map,
      WeakMap,
      Uint8Array,
      Array,
      Object,
      Number,
      String,
      Boolean,
      Error,
      TypeError,
      InternalError,
      JSON,
      structuredClone,
      crypto,
      TextEncoder,
      TextDecoder,
      DOMException,
      Assert,
      IOUtils: env.vfs.IOUtils,
      PathUtils: env.vfs.PathUtils,
      Services: globalThis.Services,
      ChromeUtils: ChromeUtilsForTest,
      do_get_profile() {},
      do_execute_soon(fn) {
        setTimeout(fn, 0);
      },
      add_task(fn) {
        tasks.push(fn);
      },
    };
    const code = fs.readFileSync(path.join(__dirname, filename), "utf8");
    const keys = Object.keys(sandbox);
    const vals = keys.map(k => sandbox[k]);
    const fn = new Function(...keys, code);
    fn(...vals);
    assert.ok(tasks.length > 0, `Loaded tasks from ${filename}`);
    for (const taskFn of tasks) {
      await taskFn();
    }
    return tasks.length;
  }

  const recoveryTaskCount = await runXpcshellFile("test_recovery_tab_records.js");
  const cacheTaskCount = await runXpcshellFile("test_tab_state_cache.js");
  assert.equal(recoveryTaskCount, 15, "All 15 legacy recovery_tab_records tasks ran and passed");
  assert.equal(cacheTaskCount, 2, "All 2 legacy tab_state_cache tasks ran and passed");
});

test("14. SessionTabRecords v3 compaction preserves crashed and crashedState on stub alongside full entries", async () => {
  const { SessionTabRecordWriter, SessionTabRecords } = await loadSessionModules();
  const dir = "/profile/sessionstore-backups/tab-records";
  const writer = new SessionTabRecordWriter(dir);
  const crashedAt = 1766000000123;
  const fullEntries = [
    { url: "https://example.org/step-1", title: "Step 1" },
    { url: "https://example.org/step-2", title: "Step 2" },
    { url: "https://example.org/heavy-crasher", title: "Heavy Crasher" },
  ];
  const crashedTab = {
    entries: structuredClone(fullEntries),
    index: 3,
    lastAccessed: 1766000000000,
    userContextId: 2,
    crashed: true,
    crashedState: { crashedAt },
  };
  const normalTab = {
    entries: [{ url: "https://example.org/ok", title: "Healthy Tab" }],
    index: 1,
    lastAccessed: 1766000000001,
    userContextId: 0,
  };
  const revisionA = { privacyLevel: 0, content: {} };
  const revisionB = { privacyLevel: 0, content: {} };
  SessionTabRecords.markUnloaded(crashedTab, revisionA);
  SessionTabRecords.markUnloaded(normalTab, revisionB);

  const state = {
    version: ["sessionrestore", 1],
    windows: [
      {
        selected: 2,
        tabs: [crashedTab, normalTab],
        _closedTabs: [],
      },
    ],
    _closedWindows: [],
  };

  const { checkpoint } = await writer.prepare(state);
  const stub = checkpoint.windows[0].tabs[0];
  assert.ok(stub._recoveryTabRecord, "Unloaded crashed tab should be compacted to a v3 recovery record");
  assert.equal(stub.crashed, true, "v3 stub must retain crashed: true");
  assert.deepEqual(stub.crashedState, { crashedAt }, "v3 stub must retain crashedState");
  assert.equal(checkpoint.windows[0].tabs[1].crashed, undefined, "Normal tab must not acquire crashed flag");

  const { state: restored, incomplete } = await SessionTabRecords.expand(
    structuredClone(checkpoint),
    dir
  );
  assert.equal(incomplete, false);
  const restoredCrashed = restored.windows[0].tabs[0];
  assert.equal(restoredCrashed.crashed, true, "Hydrated crashed tab must retain crashed: true");
  assert.deepEqual(restoredCrashed.crashedState, { crashedAt }, "Hydrated crashed tab must retain crashedState");
  assert.deepEqual(restoredCrashed.entries, fullEntries, "Hydrated crashed tab must preserve full back/forward history");
  assert.equal(restoredCrashed.index, 3);
  assert.equal(restoredCrashed.userContextId, 2);
});
