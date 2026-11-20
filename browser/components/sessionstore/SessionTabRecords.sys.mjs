/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

const FORMAT = "waterfox-session-recovery";
const FIELDS = ["entries", "historyTree", "formdata", "storage", "scroll"];
const RECORD_ID = /^[0-9a-f]{64}$/;
const unloadedRevisions = new WeakMap();

function mapList(owner, key, transform) {
  if (Array.isArray(owner[key])) {
    owner[key] = owner[key].map(transform);
  }
}

// Copy the session containers, leaving SessionStore's live objects untouched.
function mapTabs(state, transform) {
  function closedTab(wrapper) {
    return wrapper?.state
      ? {
          ...wrapper,
          state: transform(wrapper.state, !wrapper.permanentKey, true),
        }
      : wrapper;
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
        transform(tab, key == "_closedWindows", false)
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
      copy[key] = mapTabs(copy[key], transform);
    }
  }
  return copy;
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

  isCheckpoint(state) {
    return state.version?.[0] == FORMAT && state.version[1] === 1;
  },

  async expand(checkpoint, directory) {
    const records = new Map();
    let incomplete = false;
    const state = mapTabs(checkpoint, tab => {
      if (!Object.hasOwn(tab, "_recoveryTabRecord")) {
        return tab;
      }
      const { _recoveryTabRecord: id, ...restored } = tab;
      if (!records.has(id)) {
        records.set(id, []);
      }
      records.get(id).push(restored);
      return restored;
    });
    if (checkpoint.version[2]) {
      state.version = checkpoint.version[2];
    } else {
      delete state.version;
    }

    for (const [id, tabs] of records) {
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
          Object.keys(payload).some(key => !FIELDS.includes(key))
        ) {
          throw new Error("Invalid tab record");
        }
        for (let i = 0; i < tabs.length; i++) {
          Object.assign(tabs[i], i == 0 ? payload : structuredClone(payload));
        }
      } catch {
        incomplete = true;
        for (const tab of tabs) {
          tab.index = tab.entries.length;
          delete tab.requestedIndex;
        }
      }
    }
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

  async prepare(state) {
    const refs = new Set();
    const pending = [];
    let conflict = false;
    const checkpoint = mapTabs(state, (tab, closed, wrapped) => {
      // A closing tab still receiving content updates must stay inline.
      const revision = !wrapped && !closed && unloadedRevisions.get(tab);
      if (Object.hasOwn(tab, "_recoveryTabRecord")) {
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
      const payload = {};
      for (const field of FIELDS) {
        if (Object.hasOwn(stub, field)) {
          payload[field] = stub[field];
          delete stub[field];
        }
      }
      stub.entries = currentEntry(tab);
      pending.push({ key: revision || tab, payload, stub });
      return stub;
    });
    if (!pending.length || conflict) {
      return { checkpoint: state, refs };
    }
    for (const { key, payload, stub } of pending) {
      const previous = this.#cache.get(key);
      let id = previous?.id;
      if (
        !this.#written.has(id) ||
        FIELDS.some(field => previous.payload[field] !== payload[field])
      ) {
        const data = new TextEncoder().encode(JSON.stringify(payload));
        id = await digest(data);
        if (!this.#written.has(id)) {
          if (!this.#written.size) {
            await IOUtils.makeDirectory(this.#directory, {
              permissions: 0o700,
            });
          }
          const name = id + ".jsonlz4";
          const path = PathUtils.join(this.#directory, name);
          this.#files?.add(name + ".tmp");
          await IOUtils.write(path, data, {
            tmpPath: path + ".tmp",
            compress: true,
            flush: true,
          });
          this.#written.add(id);
          this.#files?.delete(name + ".tmp");
          this.#files?.add(name);
        }
        this.#cache.set(key, { id, payload });
      }
      stub._recoveryTabRecord = id;
      refs.add(id);
    }
    checkpoint.version = [FORMAT, 1, state.version];
    return { checkpoint, refs };
  }

  // Both recovery generations must have been published by this writer before
  // pruning. Across a restart or failed rotation the backup's refs are unknown.
  async committed(refs, rotated) {
    const previous = this.#previous;
    this.#previous = refs;
    if (!rotated || !previous) {
      return;
    }
    if (!this.#files) {
      const children = await IOUtils.getChildren(this.#directory, {
        ignoreAbsent: true,
      });
      this.#files = new Set(children.map(path => PathUtils.filename(path)));
    }
    for (const name of this.#files) {
      const match = /^([0-9a-f]{64})\.jsonlz4(\.tmp)?$/.exec(name);
      if (
        !match ||
        (!match[2] && (refs.has(match[1]) || previous.has(match[1])))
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
