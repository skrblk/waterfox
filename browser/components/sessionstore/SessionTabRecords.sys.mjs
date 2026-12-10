/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  SessionStore: "resource:///modules/sessionstore/SessionStore.sys.mjs",
});

const FORMAT = "waterfox-session-recovery";
const FIELDS = [
  "entries",
  "historyTree",
  "formdata",
  "storage",
  "scroll",
  "image",
];
const ALLOWED_RECORD_KEYS = new Set([...FIELDS, "wrapperImage", "_shared"]);
const ENTRY_SHARED_FIELDS = [
  "policyContainer",
  "triggeringPrincipal_base64",
  "principalToInherit_base64",
];
const MIN_SHARED_STRING_LEN = 128;
const WRITE_CONCURRENCY = 16;
const RECORD_ID = /^[0-9a-f]{64}$/;
const unloadedRevisions = new WeakMap();

function mapList(owner, key, transform) {
  if (Array.isArray(owner[key])) {
    owner[key] = owner[key].map(transform);
  }
}

// Copy the session containers, leaving SessionStore's live objects untouched.
function mapTabs(
  state,
  transform,
  { stripInactivePermanentKey = false, onStripPermanentKey = null } = {}
) {
  function closedTab(wrapper) {
    if (!wrapper?.state) {
      return wrapper;
    }
    const activelyClosing = Boolean(
      wrapper.permanentKey && lazy.SessionStore.isClosingTab(wrapper.permanentKey)
    );
    const nextWrapper = { ...wrapper };
    if (
      stripInactivePermanentKey &&
      !activelyClosing &&
      Object.hasOwn(nextWrapper, "permanentKey")
    ) {
      delete nextWrapper.permanentKey;
      onStripPermanentKey?.();
    }
    nextWrapper.state = transform(wrapper.state, !activelyClosing, nextWrapper);
    return nextWrapper;
  }
  function group(original) {
    const copy = { ...original };
    mapList(copy, "tabs", closedTab);
    return copy;
  }
  const copy = { ...state };
  for (const key of ["windows", "_closedWindows"]) {
    mapList(copy, key, original => {
      const win = { ...original };
      mapList(win, "tabs", tab =>
        transform(tab, key == "_closedWindows", null)
      );
      mapList(win, "_closedTabs", closedTab);
      mapList(win, "closedGroups", group);
      mapList(win, "groups", group);
      return win;
    });
  }
  mapList(copy, "savedGroups", group);
  for (const key of ["lastSessionState", "deferredInitialState"]) {
    if (copy[key]) {
      copy[key] = mapTabs(copy[key], transform, {
        stripInactivePermanentKey,
        onStripPermanentKey,
      });
    }
  }
  return copy;
}

function internString(pool, value) {
  if (typeof value != "string" || value.length < MIN_SHARED_STRING_LEN) {
    return value;
  }
  const existing = pool.get(value);
  if (existing !== undefined) {
    return existing;
  }
  pool.set(value, value);
  return value;
}

function internEntryTreeInPlace(entries, pool) {
  if (!Array.isArray(entries)) {
    return;
  }
  for (const entry of entries) {
    if (!entry || typeof entry != "object") {
      continue;
    }
    for (const field of ENTRY_SHARED_FIELDS) {
      if (typeof entry[field] == "string") {
        entry[field] = internString(pool, entry[field]);
      }
    }
    if (Array.isArray(entry.children)) {
      internEntryTreeInPlace(entry.children, pool);
    }
  }
}

function internTabStringsInPlace(tab, pool) {
  if (!tab || typeof tab != "object") {
    return;
  }
  if (typeof tab.image == "string") {
    tab.image = internString(pool, tab.image);
  }
  internEntryTreeInPlace(tab.entries, pool);
}

function internStateStringsInPlace(state, pool = new Map()) {
  if (!state || typeof state != "object") {
    return state;
  }
  const visitClosedWrapper = wrapper => {
    if (!wrapper || typeof wrapper != "object") {
      return;
    }
    if (typeof wrapper.image == "string") {
      wrapper.image = internString(pool, wrapper.image);
    }
    internTabStringsInPlace(wrapper.state, pool);
  };
  const visitGroup = grp => {
    if (Array.isArray(grp?.tabs)) {
      for (const wrapper of grp.tabs) {
        visitClosedWrapper(wrapper);
      }
    }
  };
  for (const key of ["windows", "_closedWindows"]) {
    if (!Array.isArray(state[key])) {
      continue;
    }
    for (const win of state[key]) {
      if (Array.isArray(win?.tabs)) {
        for (const tab of win.tabs) {
          internTabStringsInPlace(tab, pool);
        }
      }
      if (Array.isArray(win?._closedTabs)) {
        for (const wrapper of win._closedTabs) {
          visitClosedWrapper(wrapper);
        }
      }
      if (Array.isArray(win?.closedGroups)) {
        for (const grp of win.closedGroups) {
          visitGroup(grp);
        }
      }
      if (Array.isArray(win?.groups)) {
        for (const grp of win.groups) {
          visitGroup(grp);
        }
      }
    }
  }
  if (Array.isArray(state.savedGroups)) {
    for (const grp of state.savedGroups) {
      visitGroup(grp);
    }
  }
  for (const key of ["lastSessionState", "deferredInitialState"]) {
    if (state[key]) {
      internStateStringsInPlace(state[key], pool);
    }
  }
  return state;
}

function countEntryStrings(entries, counts, hasNumericConflict) {
  if (!Array.isArray(entries)) {
    return;
  }
  for (const entry of entries) {
    if (!entry || typeof entry != "object") {
      continue;
    }
    for (const field of ENTRY_SHARED_FIELDS) {
      const val = entry[field];
      if (typeof val == "number") {
        hasNumericConflict.value = true;
      } else if (typeof val == "string" && val.length >= MIN_SHARED_STRING_LEN) {
        counts.set(val, (counts.get(val) || 0) + 1);
      }
    }
    if (Array.isArray(entry.children)) {
      countEntryStrings(entry.children, counts, hasNumericConflict);
    }
  }
}

function buildSharedIndex(counts) {
  const indexMap = new Map();
  const shared = [];
  for (const [value, count] of counts) {
    if (count >= 2) {
      indexMap.set(value, shared.length);
      shared.push(value);
    }
  }
  return shared.length ? { indexMap, shared } : null;
}

function compactEntryTree(entries, indexMap) {
  if (!Array.isArray(entries)) {
    return entries;
  }
  let changed = false;
  const mapped = entries.map(entry => {
    if (!entry || typeof entry != "object") {
      return entry;
    }
    let entryCopy = null;
    for (const field of ENTRY_SHARED_FIELDS) {
      const idx = indexMap.get(entry[field]);
      if (idx !== undefined) {
        entryCopy ??= { ...entry };
        entryCopy[field] = idx;
      }
    }
    if (Array.isArray(entry.children)) {
      const nextChildren = compactEntryTree(entry.children, indexMap);
      if (nextChildren !== entry.children) {
        entryCopy ??= { ...entry };
        entryCopy.children = nextChildren;
      }
    }
    if (entryCopy) {
      changed = true;
      return entryCopy;
    }
    return entry;
  });
  return changed ? mapped : entries;
}

function compactRecordPayload(rawPayload) {
  if (Object.hasOwn(rawPayload, "_shared")) {
    return rawPayload;
  }
  const counts = new Map();
  const conflict = { value: false };
  for (const key of ["image", "wrapperImage"]) {
    const val = rawPayload[key];
    if (typeof val == "number") {
      conflict.value = true;
    } else if (typeof val == "string" && val.length >= MIN_SHARED_STRING_LEN) {
      counts.set(val, (counts.get(val) || 0) + 1);
    }
  }
  countEntryStrings(rawPayload.entries, counts, conflict);
  if (conflict.value) {
    return rawPayload;
  }
  const table = buildSharedIndex(counts);
  if (!table) {
    return rawPayload;
  }
  const out = { ...rawPayload };
  for (const key of ["image", "wrapperImage"]) {
    const idx = table.indexMap.get(out[key]);
    if (idx !== undefined) {
      out[key] = idx;
    }
  }
  out.entries = compactEntryTree(out.entries, table.indexMap);
  out._shared = table.shared;
  return out;
}

function compactCheckpointStrings(checkpoint) {
  if (Object.hasOwn(checkpoint, "_shared")) {
    return checkpoint;
  }
  const counts = new Map();
  const conflict = { value: false };
  const countTab = (tab, closed, wrapper) => {
    if (wrapper) {
      const wImg = wrapper.image;
      if (typeof wImg == "number") {
        conflict.value = true;
      } else if (typeof wImg == "string" && wImg.length >= MIN_SHARED_STRING_LEN) {
        counts.set(wImg, (counts.get(wImg) || 0) + 1);
      }
    }
    if (tab && typeof tab == "object") {
      const tImg = tab.image;
      if (typeof tImg == "number") {
        conflict.value = true;
      } else if (typeof tImg == "string" && tImg.length >= MIN_SHARED_STRING_LEN) {
        counts.set(tImg, (counts.get(tImg) || 0) + 1);
      }
      countEntryStrings(tab.entries, counts, conflict);
    }
    return tab;
  };
  mapTabs(checkpoint, countTab);
  if (conflict.value) {
    return checkpoint;
  }
  const table = buildSharedIndex(counts);
  if (!table) {
    return checkpoint;
  }
  const compacted = mapTabs(checkpoint, (tab, closed, wrapper) => {
    if (wrapper && typeof wrapper.image == "string") {
      const wIdx = table.indexMap.get(wrapper.image);
      if (wIdx !== undefined) {
        wrapper.image = wIdx;
      }
    }
    if (!tab || typeof tab != "object") {
      return tab;
    }
    let nextTab = null;
    const tIdx = table.indexMap.get(tab.image);
    if (tIdx !== undefined) {
      nextTab = { ...tab, image: tIdx };
    }
    const nextEntries = compactEntryTree(tab.entries, table.indexMap);
    if (nextEntries !== tab.entries) {
      nextTab ??= { ...tab };
      nextTab.entries = nextEntries;
    }
    return nextTab || tab;
  });
  compacted._shared = table.shared;
  return compacted;
}

function resolveSharedString(val, shared) {
  if (typeof val == "number") {
    if (!Number.isInteger(val) || val < 0 || val >= shared.length) {
      throw new Error("Invalid shared string reference");
    }
    return shared[val];
  }
  return val;
}

function expandEntryTreeInPlace(entries, shared) {
  if (!Array.isArray(entries)) {
    return;
  }
  for (const entry of entries) {
    if (!entry || typeof entry != "object") {
      continue;
    }
    for (const field of ENTRY_SHARED_FIELDS) {
      if (typeof entry[field] == "number") {
        entry[field] = resolveSharedString(entry[field], shared);
      }
    }
    if (Array.isArray(entry.children)) {
      expandEntryTreeInPlace(entry.children, shared);
    }
  }
}

function validateSharedTable(shared, pool) {
  if (
    !Array.isArray(shared) ||
    shared.some(item => typeof item != "string")
  ) {
    throw new Error("Invalid shared string table");
  }
  return shared.map(item => internString(pool, item));
}

async function digest(bytes) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), byte =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}

function currentEntry(tab) {
  const index = (tab.index || tab.entries.length) - 1;
  const entry = tab.entries[index];
  if (!entry) {
    return [];
  }
  const { url, triggeringPrincipal_base64 } = entry;
  const title = entry.title?.slice(0, 1024);
  // Keep even data: URLs and serialized principals out of the hot checkpoint
  // when they are large. The full entry always lives in the tab record.
  if (url?.length > 4096 || triggeringPrincipal_base64?.length > 4096) {
    return [{ url: "about:blank", title }];
  }
  return [{ url, title, triggeringPrincipal_base64 }];
}

export const SessionTabRecords = {
  markUnloaded(tabState, revision) {
    unloadedRevisions.set(tabState, revision);
  },

  internStateStrings(state) {
    return internStateStringsInPlace(state);
  },

  isCheckpoint(state) {
    return (
      state?.version?.[0] == FORMAT &&
      (state.version[1] === 1 || state.version[1] === 2)
    );
  },

  async expand(checkpoint, directory) {
    const pool = new Map();
    const checkpointShared = Object.hasOwn(checkpoint, "_shared")
      ? validateSharedTable(checkpoint._shared, pool)
      : null;
    const records = new Map();
    let incomplete = false;
    const state = mapTabs(checkpoint, (tab, _closed, wrapper) => {
      if (checkpointShared && wrapper && typeof wrapper.image == "number") {
        wrapper.image = resolveSharedString(wrapper.image, checkpointShared);
      }
      if (!Object.hasOwn(tab, "_recoveryTabRecord")) {
        const inlineCopy = { ...tab };
        if (checkpointShared) {
          if (typeof inlineCopy.image == "number") {
            inlineCopy.image = resolveSharedString(
              inlineCopy.image,
              checkpointShared
            );
          }
          if (Array.isArray(inlineCopy.entries)) {
            inlineCopy.entries = structuredClone(inlineCopy.entries);
            expandEntryTreeInPlace(inlineCopy.entries, checkpointShared);
          }
        }
        internTabStringsInPlace(inlineCopy, pool);
        return inlineCopy;
      }
      const { _recoveryTabRecord: id, ...restored } = tab;
      if (checkpointShared && Array.isArray(restored.entries)) {
        restored.entries = structuredClone(restored.entries);
        expandEntryTreeInPlace(restored.entries, checkpointShared);
      }
      if (!records.has(id)) {
        records.set(id, []);
      }
      records.get(id).push({ tab: restored, wrapper });
      return restored;
    });
    delete state._shared;
    if (checkpoint.version[2]) {
      state.version = checkpoint.version[2];
    } else {
      delete state.version;
    }

    for (const [id, targets] of records) {
      try {
        if (typeof id != "string" || !RECORD_ID.test(id)) {
          throw new Error("Invalid tab record identifier");
        }
        const path = PathUtils.join(directory, id + ".jsonlz4");
        const data = await IOUtils.read(path, { decompress: true });
        if ((await digest(data)) != id) {
          throw new Error("Invalid tab record digest");
        }
        const payload = JSON.parse(new TextDecoder().decode(data));
        if (
          !Array.isArray(payload.entries) ||
          Object.keys(payload).some(key => !ALLOWED_RECORD_KEYS.has(key))
        ) {
          throw new Error("Invalid tab record");
        }
        if (Object.hasOwn(payload, "_shared")) {
          const recordShared = validateSharedTable(payload._shared, pool);
          if (typeof payload.image == "number") {
            payload.image = resolveSharedString(payload.image, recordShared);
          }
          if (typeof payload.wrapperImage == "number") {
            payload.wrapperImage = resolveSharedString(
              payload.wrapperImage,
              recordShared
            );
          }
          expandEntryTreeInPlace(payload.entries, recordShared);
          delete payload._shared;
        }
        const wrapperImage =
          typeof payload.wrapperImage == "string"
            ? internString(pool, payload.wrapperImage)
            : undefined;
        delete payload.wrapperImage;
        internTabStringsInPlace(payload, pool);

        for (let i = 0; i < targets.length; i++) {
          const { tab, wrapper } = targets[i];
          const assigned = i == 0 ? payload : structuredClone(payload);
          if (i > 0) {
            internTabStringsInPlace(assigned, pool);
          }
          Object.assign(tab, assigned);
          if (wrapper) {
            if (wrapper._recoveryTabImage === 1) {
              delete wrapper._recoveryTabImage;
              if (Object.hasOwn(assigned, "image")) {
                wrapper.image = assigned.image;
              }
            } else if (wrapper._recoveryTabImage === 2) {
              delete wrapper._recoveryTabImage;
              if (wrapperImage !== undefined) {
                wrapper.image = wrapperImage;
              }
            }
          }
        }
      } catch {
        incomplete = true;
        for (const { tab, wrapper } of targets) {
          tab.index = tab.entries.length;
          delete tab.requestedIndex;
          if (wrapper) {
            delete wrapper._recoveryTabImage;
          }
        }
      }
    }
    internStateStringsInPlace(state, pool);
    return { state, incomplete };
  },
};

export class SessionTabRecordWriter {
  #directory;
  #cache = new WeakMap();
  #written = new Set();
  #files;
  #previous;

  constructor(directory) {
    this.#directory = directory;
  }

  async #ensureInitialized() {
    if (this.#files) {
      return;
    }
    const children = await IOUtils.getChildren(this.#directory, {
      ignoreAbsent: true,
    });
    this.#files = new Set(children.map(path => PathUtils.filename(path)));
  }

  async prepare(state) {
    const refs = new Set();
    const pending = [];
    let conflict = Object.hasOwn(state, "_shared");
    let strippedWrapperMetadata = false;
    const checkpoint = mapTabs(
      state,
      (tab, closed, wrapper) => {
        // A closing tab still receiving content updates must stay inline.
        const revision = !wrapper && !closed && unloadedRevisions.get(tab);
        if (Object.hasOwn(tab, "_recoveryTabRecord")) {
          conflict = true;
        }
        if (wrapper && Object.hasOwn(wrapper, "_recoveryTabImage")) {
          conflict = true;
        }
        if (
          !(closed || revision) ||
          !Array.isArray(tab.entries) ||
          tab.isPrivate
        ) {
          return tab;
        }
        const stub = { ...tab };
        const rawPayload = {};
        for (const field of FIELDS) {
          if (Object.hasOwn(stub, field)) {
            rawPayload[field] = stub[field];
            delete stub[field];
          }
        }
        if (wrapper && typeof wrapper.image == "string") {
          if (wrapper.image === rawPayload.image) {
            delete wrapper.image;
            wrapper._recoveryTabImage = 1;
          } else if (wrapper.image.length >= MIN_SHARED_STRING_LEN) {
            rawPayload.wrapperImage = wrapper.image;
            delete wrapper.image;
            wrapper._recoveryTabImage = 2;
          }
        }
        stub.entries = currentEntry(tab);
        pending.push({
          key: rawPayload.wrapperImage ? wrapper : revision || tab,
          rawPayload,
          stub,
        });
        return stub;
      },
      {
        stripInactivePermanentKey: true,
        onStripPermanentKey: () => {
          strippedWrapperMetadata = true;
        },
      }
    );
    if (conflict) {
      return { checkpoint: state, refs };
    }
    if (!pending.length) {
      const compactedInline = compactCheckpointStrings(checkpoint);
      if (compactedInline === checkpoint && !strippedWrapperMetadata) {
        return { checkpoint: state, refs };
      }
      compactedInline.version = [FORMAT, 2, state.version];
      return { checkpoint: compactedInline, refs };
    }

    await this.#ensureInitialized();

    const toWrite = [];
    const queuedIds = new Set();
    for (const item of pending) {
      const { key, rawPayload, stub } = item;
      const previous = this.#cache.get(key);
      let id = previous?.id;
      if (
        !id ||
        (!this.#written.has(id) && !queuedIds.has(id)) ||
        FIELDS.some(field => previous.rawPayload[field] !== rawPayload[field]) ||
        previous.rawPayload.wrapperImage !== rawPayload.wrapperImage
      ) {
        const compactedPayload = compactRecordPayload(rawPayload);
        const data = new TextEncoder().encode(JSON.stringify(compactedPayload));
        id = await digest(data);
        if (!this.#written.has(id) && !queuedIds.has(id)) {
          const name = id + ".jsonlz4";
          if (this.#files.has(name)) {
            try {
              const path = PathUtils.join(this.#directory, name);
              const existing = await IOUtils.read(path, { decompress: true });
              if ((await digest(existing)) == id) {
                this.#written.add(id);
              }
            } catch {}
          }
          if (!this.#written.has(id)) {
            queuedIds.add(id);
            toWrite.push({ id, data });
          }
        }
        this.#cache.set(key, { id, rawPayload });
      }
      stub._recoveryTabRecord = id;
      refs.add(id);
    }

    if (toWrite.length) {
      await IOUtils.makeDirectory(this.#directory, {
        permissions: 0o700,
      });
      let cursor = 0;
      const workerCount = Math.min(WRITE_CONCURRENCY, toWrite.length);
      const workers = Array.from({ length: workerCount }, async () => {
        while (cursor < toWrite.length) {
          const { id, data } = toWrite[cursor++];
          const name = id + ".jsonlz4";
          const path = PathUtils.join(this.#directory, name);
          this.#files.add(name + ".tmp");
          await IOUtils.write(path, data, {
            tmpPath: path + ".tmp",
            compress: true,
          });
          this.#written.add(id);
          this.#files.delete(name + ".tmp");
          this.#files.add(name);
        }
      });
      try {
        await Promise.all(workers);
      } catch (error) {
        await Promise.allSettled(workers);
        throw error;
      }
    }

    const finalCheckpoint = compactCheckpointStrings(checkpoint);
    finalCheckpoint.version = [FORMAT, 2, state.version];
    return { checkpoint: finalCheckpoint, refs };
  }

  // Both recovery generations must have been published by this writer before
  // pruning. Across a restart or failed rotation the backup's refs are unknown.
  // Shutdown cleanup can discard those refs after removing the backup.
  async committed(refs, rotated, discardBackup = false) {
    const previous = discardBackup ? null : this.#previous;
    this.#previous = refs;
    if (!discardBackup && (!rotated || !previous)) {
      return;
    }
    await this.#ensureInitialized();
    for (const name of this.#files) {
      const match = /^([0-9a-f]{64})\.jsonlz4(\.tmp)?$/.exec(name);
      if (
        !match ||
        (!match[2] && (refs.has(match[1]) || previous?.has(match[1])))
      ) {
        continue;
      }
      await IOUtils.remove(PathUtils.join(this.#directory, name));
      this.#files.delete(name);
      if (!match[2]) {
        this.#written.delete(match[1]);
      }
    }
  }
}
