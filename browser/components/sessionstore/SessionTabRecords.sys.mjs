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
const ALLOWED_RECORD_KEYS = new Set([
  ...FIELDS,
  "wrapperImage",
  "_shared",
  "_wireframes",
  "_entries",
  "_imageBlob",
  "_wrapperImageBlob",
]);
const ENTRY_SHARED_FIELDS = [
  "policyContainer",
  "triggeringPrincipal_base64",
  "principalToInherit_base64",
  "referrerInfo",
  "url",
  "title",
  "originalURI",
  "resultPrincipalURI",
  "srcdocData",
  "baseURI",
  "structuredCloneState",
  "docshellUUID",
];
const WIREFRAME_TYPES = {
  background: 0,
  image: 1,
  text: 2,
};
const WIREFRAME_TYPE_NAMES = ["background", "image", "text"];
const MIN_SHARED_STRING_LEN = 24;
const MIN_INTERN_STRING_LEN = 128;
const MIN_DELTA_STRING_LEN = 512;
const DELTA_PREFIX_LEN = 64;
const DELTA_BLOCK_SIZE = 64;
const DELTA_MERGE_GAP = 32;
const MAX_DELTA_BUCKET_BASES = 8;
const IMAGE_BLOB_MIN_LEN = 4096;
const LOADED_OFFLOAD_MIN_ENTRIES = 5;
const LOADED_OFFLOAD_LONG_STR = 1024;
const LOADED_OFFLOAD_SRCDOC_STR = 512;
const READ_CONCURRENCY = 16;
const WRITE_CONCURRENCY = 16;
const MAX_RUNTIME_INTERN_POOL_SIZE = 32768;
const RECORD_ID = /^[0-9a-f]{64}$/;
const RECORD_FILE_RE = /^((?:b-)?[0-9a-f]{64})\.jsonlz4(\.tmp)?$/;
const unloadedRevisions = new WeakMap();
const loadedRevisions = new WeakMap();
const restoredRecords = new WeakMap();
const closedTabInternPool = new Map();

function hasAnyWireframe(entries) {
  if (!Array.isArray(entries)) {
    return false;
  }
  for (const entry of entries) {
    if (!entry || typeof entry != "object") {
      continue;
    }
    if (
      Object.hasOwn(entry, "wireframe") ||
      (Array.isArray(entry.children) && hasAnyWireframe(entry.children))
    ) {
      return true;
    }
  }
  return false;
}

function stripEntryWireframes(entries) {
  if (!hasAnyWireframe(entries)) {
    return entries;
  }
  return entries.map(entry => {
    if (!entry || typeof entry != "object") {
      return entry;
    }
    const nextChildren = Array.isArray(entry.children)
      ? stripEntryWireframes(entry.children)
      : entry.children;
    if (!Object.hasOwn(entry, "wireframe") && nextChildren === entry.children) {
      return entry;
    }
    const copy = { ...entry };
    delete copy.wireframe;
    if (nextChildren !== entry.children) {
      copy.children = nextChildren;
    }
    return copy;
  });
}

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
    nextWrapper.state = transform(
      wrapper.state,
      !activelyClosing,
      nextWrapper,
      wrapper
    );
    return nextWrapper;
  }
  function group(original) {
    const copy = { ...original };
    mapList(copy, "tabs", closedTab);
    mapList(copy, "childGroups", group);
    return copy;
  }
  const copy = { ...state };
  for (const key of ["windows", "_closedWindows"]) {
    mapList(copy, key, original => {
      const win = { ...original };
      mapList(win, "tabs", tab =>
        transform(tab, key == "_closedWindows", null, null)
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
  if (typeof value != "string" || value.length < MIN_INTERN_STRING_LEN) {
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
  if (tab.extData && typeof tab.extData == "object") {
    for (const key of Object.keys(tab.extData)) {
      if (typeof tab.extData[key] == "string") {
        tab.extData[key] = internString(pool, tab.extData[key]);
      }
    }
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
    if (Array.isArray(grp?.childGroups)) {
      for (const child of grp.childGroups) {
        visitGroup(child);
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

function commonPrefixSuffix(base, value) {
  const bl = base.length;
  const vl = value.length;
  const maxP = Math.min(bl, vl);
  let p = 0;
  const step = 256;
  while (
    p + step <= maxP &&
    base.slice(p, p + step) === value.slice(p, p + step)
  ) {
    p += step;
  }
  while (p < maxP && base.charCodeAt(p) === value.charCodeAt(p)) {
    p++;
  }
  const maxQ = Math.min(bl - p, vl - p);
  let q = 0;
  while (
    q + step <= maxQ &&
    base.slice(bl - q - step, bl - q) === value.slice(vl - q - step, vl - q)
  ) {
    q += step;
  }
  while (q < maxQ && base.charCodeAt(bl - 1 - q) === value.charCodeAt(vl - 1 - q)) {
    q++;
  }
  return [p, q];
}

// Compute a lossless unified patch [off1, del1, ins1, ...] transforming `base` into `value`,
// or null if the patch does not meaningfully shrink `value`.
function computeStringPatch(base, value) {
  const maxBudget = Math.floor(value.length * 0.7) - 24;
  if (maxBudget <= 0) {
    return null;
  }
  if (base.length === value.length) {
    const len = base.length;
    const spans = [];
    for (let i = 0; i < len; i += DELTA_BLOCK_SIZE) {
      const end = Math.min(len, i + DELTA_BLOCK_SIZE);
      if (base.slice(i, end) !== value.slice(i, end)) {
        if (spans.length && i <= spans[spans.length - 1][1] + DELTA_MERGE_GAP) {
          spans[spans.length - 1][1] = end;
        } else {
          spans.push([i, end]);
        }
      }
    }
    if (!spans.length) {
      return null;
    }
    const patch = [];
    let cost = 0;
    for (let [start, end] of spans) {
      while (start < end && base.charCodeAt(start) === value.charCodeAt(start)) {
        start++;
      }
      while (end > start && base.charCodeAt(end - 1) === value.charCodeAt(end - 1)) {
        end--;
      }
      if (start < end) {
        const rep = value.slice(start, end);
        cost += rep.length + 16;
        if (cost >= maxBudget) {
          return null;
        }
        patch.push(start, end - start, rep);
      }
    }
    return patch.length ? { patch, cost } : null;
  }

  const [p, q] = commonPrefixSuffix(base, value);
  const del = base.length - p - q;
  const ins = value.slice(p, value.length - q);
  const cost = ins.length + 16;
  if (cost >= maxBudget) {
    return null;
  }
  return { patch: [p, del, ins], cost };
}

function recordStringCount(val, counts, longBuckets, longSeen, hasNumericConflict) {
  if (typeof val == "number") {
    hasNumericConflict.value = true;
  } else if (typeof val == "string" && val.length >= MIN_SHARED_STRING_LEN) {
    counts.set(val, (counts.get(val) || 0) + 1);
    if (longBuckets && val.length >= MIN_DELTA_STRING_LEN && !longSeen.has(val)) {
      longSeen.add(val);
      const bucketKey = val.slice(0, DELTA_PREFIX_LEN);
      let list = longBuckets.get(bucketKey);
      if (!list) {
        list = [];
        longBuckets.set(bucketKey, list);
      }
      list.push(val);
    }
  }
}

function countEntryStrings(
  entries,
  counts,
  hasNumericConflict,
  longBuckets = null,
  longSeen = null,
  wfConflict = null,
  childConflict = null
) {
  if (!Array.isArray(entries)) {
    return;
  }
  for (const entry of entries) {
    if (typeof entry == "number") {
      if (childConflict) {
        childConflict.value = true;
      }
      continue;
    }
    if (!entry || typeof entry != "object") {
      continue;
    }
    if (wfConflict && typeof entry.wireframe == "number") {
      wfConflict.value = true;
    }
    for (const field of ENTRY_SHARED_FIELDS) {
      recordStringCount(
        entry[field],
        counts,
        longBuckets,
        longSeen,
        hasNumericConflict
      );
    }
    if (Array.isArray(entry.children)) {
      countEntryStrings(
        entry.children,
        counts,
        hasNumericConflict,
        longBuckets,
        longSeen,
        wfConflict,
        childConflict
      );
    }
  }
}

function buildSharedIndex(counts, longBuckets = null) {
  const indexMap = new Map();
  const shared = [];
  const handled = new Set();

  if (longBuckets) {
    for (const strs of longBuckets.values()) {
      if (strs.length < 2) {
        continue;
      }
      const bases = [];
      const assignments = [];
      for (const s of strs) {
        let best = null;
        for (let bi = 0; bi < bases.length; bi++) {
          const res = computeStringPatch(bases[bi], s);
          if (res && (!best || res.cost < best.cost)) {
            best = { bi, patch: res.patch, cost: res.cost };
          }
        }
        if (best) {
          assignments.push({ s, bi: best.bi, patch: best.patch });
        } else if (bases.length < MAX_DELTA_BUCKET_BASES) {
          bases.push(s);
        }
      }
      if (assignments.length) {
        const usedBases = new Set(assignments.map(a => a.bi));
        const baseToSharedIdx = new Map();
        for (let bi = 0; bi < bases.length; bi++) {
          if (!usedBases.has(bi)) {
            continue;
          }
          const bstr = bases[bi];
          const idx = shared.length;
          indexMap.set(bstr, idx);
          shared.push(bstr);
          handled.add(bstr);
          baseToSharedIdx.set(bi, idx);
        }
        for (const { s, bi, patch } of assignments) {
          indexMap.set(s, shared.length);
          shared.push([baseToSharedIdx.get(bi), ...patch]);
          handled.add(s);
        }
      }
    }
  }

  for (const [value, count] of counts) {
    if (count >= 2 && !handled.has(value)) {
      indexMap.set(value, shared.length);
      shared.push(value);
    }
  }
  return shared.length ? { indexMap, shared } : null;
}

function packWireframe(wf) {
  if (!wf || typeof wf != "object" || Array.isArray(wf)) {
    return null;
  }
  const keys = Object.keys(wf);
  if (
    keys.length !== 3 ||
    !Object.hasOwn(wf, "version") ||
    !Object.hasOwn(wf, "canvasBackground") ||
    !Object.hasOwn(wf, "rects")
  ) {
    return null;
  }
  const { version, canvasBackground, rects } = wf;
  if (
    !Number.isInteger(version) ||
    !Number.isInteger(canvasBackground) ||
    !Array.isArray(rects)
  ) {
    return null;
  }
  const colors = [];
  const colorIdx = new Map();
  const flat = new Array(rects.length * 6);
  let pos = 0;
  for (const r of rects) {
    if (!r || typeof r != "object" || Array.isArray(r)) {
      return null;
    }
    const rKeys = Object.keys(r);
    if (
      rKeys.length !== 6 ||
      !Object.hasOwn(r, "x") ||
      !Object.hasOwn(r, "y") ||
      !Object.hasOwn(r, "width") ||
      !Object.hasOwn(r, "height") ||
      !Object.hasOwn(r, "type") ||
      !Object.hasOwn(r, "color")
    ) {
      return null;
    }
    const typeIdx = Object.hasOwn(WIREFRAME_TYPES, r.type)
      ? WIREFRAME_TYPES[r.type]
      : -1;
    if (typeIdx < 0 || !Number.isInteger(r.color)) {
      return null;
    }
    const { x, y, width, height } = r;
    if (
      typeof x != "number" ||
      !Number.isFinite(x) ||
      typeof y != "number" ||
      !Number.isFinite(y) ||
      typeof width != "number" ||
      !Number.isFinite(width) ||
      typeof height != "number" ||
      !Number.isFinite(height)
    ) {
      return null;
    }
    let ci = colorIdx.get(r.color);
    if (ci === undefined) {
      ci = colors.length;
      colorIdx.set(r.color, ci);
      colors.push(r.color);
    }
    flat[pos++] = x;
    flat[pos++] = y;
    flat[pos++] = width;
    flat[pos++] = height;
    flat[pos++] = typeIdx;
    flat[pos++] = ci;
  }
  return [version, canvasBackground, colors, flat];
}

function unpackWireframe(packed) {
  if (!Array.isArray(packed) || packed.length !== 4) {
    throw new Error("Invalid wireframe table entry");
  }
  const [version, canvasBackground, colors, flat] = packed;
  if (
    !Number.isInteger(version) ||
    !Number.isInteger(canvasBackground) ||
    !Array.isArray(colors) ||
    !Array.isArray(flat) ||
    flat.length % 6 !== 0
  ) {
    throw new Error("Invalid wireframe table entry");
  }
  for (const c of colors) {
    if (!Number.isInteger(c)) {
      throw new Error("Invalid wireframe color");
    }
  }
  const rects = new Array(flat.length / 6);
  for (let i = 0, j = 0; i < flat.length; i += 6, j++) {
    const x = flat[i];
    const y = flat[i + 1];
    const width = flat[i + 2];
    const height = flat[i + 3];
    const typeIdx = flat[i + 4];
    const colorIdx = flat[i + 5];
    if (
      typeof x != "number" ||
      !Number.isFinite(x) ||
      typeof y != "number" ||
      !Number.isFinite(y) ||
      typeof width != "number" ||
      !Number.isFinite(width) ||
      typeof height != "number" ||
      !Number.isFinite(height) ||
      !Number.isInteger(typeIdx) ||
      typeIdx < 0 ||
      typeIdx >= WIREFRAME_TYPE_NAMES.length ||
      !Number.isInteger(colorIdx) ||
      colorIdx < 0 ||
      colorIdx >= colors.length
    ) {
      throw new Error("Invalid wireframe rect");
    }
    rects[j] = {
      x,
      y,
      width,
      height,
      type: WIREFRAME_TYPE_NAMES[typeIdx],
      color: colors[colorIdx],
    };
  }
  return { version, canvasBackground, rects };
}

function cloneWireframe(wf) {
  return {
    version: wf.version,
    canvasBackground: wf.canvasBackground,
    rects: wf.rects.map(r => ({ ...r })),
  };
}

function cloneEntry(entry) {
  if (!entry || typeof entry != "object") {
    return entry;
  }
  const copy = { ...entry };
  if (copy.wireframe && typeof copy.wireframe == "object") {
    copy.wireframe = Array.isArray(copy.wireframe.rects)
      ? cloneWireframe(copy.wireframe)
      : structuredClone(copy.wireframe);
  }
  if (Array.isArray(copy.children)) {
    copy.children = copy.children.map(cloneEntry);
  }
  return copy;
}

function clonePayload(payload) {
  const copy = { ...payload };
  if (Array.isArray(copy.entries)) {
    copy.entries = copy.entries.map(cloneEntry);
  }
  if (copy.historyTree != null) {
    copy.historyTree = structuredClone(copy.historyTree);
  }
  if (copy.formdata != null) {
    copy.formdata = structuredClone(copy.formdata);
  }
  if (copy.storage != null) {
    copy.storage = structuredClone(copy.storage);
  }
  if (copy.scroll != null) {
    copy.scroll = structuredClone(copy.scroll);
  }
  return copy;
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

function compactRecordPayload(rawPayload, blobCandidates = null) {
  if (
    Object.hasOwn(rawPayload, "_shared") ||
    Object.hasOwn(rawPayload, "_wireframes") ||
    Object.hasOwn(rawPayload, "_entries") ||
    Object.hasOwn(rawPayload, "_imageBlob") ||
    Object.hasOwn(rawPayload, "_wrapperImageBlob")
  ) {
    return { payload: rawPayload, blobs: [] };
  }

  let out = null;
  const blobs = [];
  if (blobCandidates) {
    for (const [imgKey, blobKey] of [
      ["image", "_imageBlob"],
      ["wrapperImage", "_wrapperImageBlob"],
    ]) {
      const val = rawPayload[imgKey];
      if (typeof val == "string" && val.length >= IMAGE_BLOB_MIN_LEN) {
        out ??= { ...rawPayload };
        delete out[imgKey];
        blobs.push({ imgKey, blobKey, value: val });
      }
    }
  }

  const working = out || rawPayload;
  const counts = new Map();
  const longBuckets = new Map();
  const longSeen = new Set();
  const conflict = { value: false };
  const wfConflict = { value: false };
  const childConflict = { value: false };

  for (const key of ["image", "wrapperImage"]) {
    recordStringCount(
      working[key],
      counts,
      longBuckets,
      longSeen,
      conflict
    );
  }
  countEntryStrings(
    working.entries,
    counts,
    conflict,
    longBuckets,
    longSeen,
    wfConflict,
    childConflict
  );

  const table = conflict.value ? null : buildSharedIndex(counts, longBuckets);
  const indexMap = table?.indexMap || null;
  const wfMap = new Map();
  const wfList = [];
  const childKeyToCid = new Map();
  const childRecords = []; // indexed by cid (strictly bottom-up): { obj, count }
  let entriesChanged = false;
  let tokenizedChildren = false;

  const transformEntry = (entry, isChild) => {
    if (!entry || typeof entry != "object") {
      return isChild ? { cid: -1, raw: entry } : entry;
    }
    let copy = null;
    if (indexMap) {
      for (const field of ENTRY_SHARED_FIELDS) {
        const idx = indexMap.get(entry[field]);
        if (idx !== undefined) {
          copy ??= { ...entry };
          copy[field] = idx;
        }
      }
    }
    if (!wfConflict.value && entry.wireframe != null) {
      const packed = packWireframe(entry.wireframe);
      if (packed) {
        const wkey = JSON.stringify(packed);
        let widx = wfMap.get(wkey);
        if (widx === undefined) {
          widx = wfList.length;
          wfMap.set(wkey, widx);
          wfList.push(packed);
        }
        copy ??= { ...entry };
        copy.wireframe = widx;
      }
    }
    if (Array.isArray(entry.children)) {
      if (!childConflict.value) {
        const childTokens = entry.children.map(child =>
          transformEntry(child, true)
        );
        copy ??= { ...entry };
        copy.children = childTokens;
        tokenizedChildren = true;
      } else {
        const nextChildren = entry.children.map(child =>
          transformEntry(child, false)
        );
        if (
          nextChildren.length !== entry.children.length ||
          nextChildren.some((c, i) => c !== entry.children[i])
        ) {
          copy ??= { ...entry };
          copy.children = nextChildren;
        }
      }
    }
    const result = copy || entry;
    if (copy) {
      entriesChanged = true;
    }
    if (isChild && !childConflict.value) {
      // Build canonical key with integer child IDs so nested subtrees never collide.
      let keyObj = result;
      if (Array.isArray(result.children)) {
        keyObj = {
          ...result,
          children: result.children.map(t => (t.cid >= 0 ? t.cid : t.raw)),
        };
      }
      const ck = JSON.stringify(keyObj);
      let cid = childKeyToCid.get(ck);
      if (cid === undefined) {
        cid = childRecords.length;
        childKeyToCid.set(ck, cid);
        childRecords.push({ obj: result, count: 1 });
      } else {
        childRecords[cid].count++;
      }
      return { cid, raw: null };
    }
    return result;
  };

  let finalEntries = working.entries;
  let entryTable = null;
  if (Array.isArray(working.entries)) {
    const pass1 = working.entries.map(e => transformEntry(e, false));
    if (!childConflict.value && (childRecords.length || tokenizedChildren)) {
      const cidToTableIdx = new Int32Array(childRecords.length).fill(-1);
      const builtTable = [];
      const resolveChildToken = token => {
        if (token.cid < 0) {
          return token.raw;
        }
        const tableIdx = cidToTableIdx[token.cid];
        if (tableIdx >= 0) {
          return tableIdx;
        }
        return resolveEntryChildren(childRecords[token.cid].obj);
      };
      const resolveEntryChildren = node => {
        if (node && typeof node == "object" && Array.isArray(node.children)) {
          return { ...node, children: node.children.map(resolveChildToken) };
        }
        return node;
      };
      // childRecords is strictly bottom-up: nested child indices < parent index.
      for (let cid = 0; cid < childRecords.length; cid++) {
        if (childRecords[cid].count >= 2) {
          const resolvedObj = resolveEntryChildren(childRecords[cid].obj);
          cidToTableIdx[cid] = builtTable.length;
          builtTable.push(resolvedObj);
        }
      }
      if (builtTable.length) {
        entryTable = builtTable;
        finalEntries = pass1.map(resolveEntryChildren);
        entriesChanged = true;
      } else if (entriesChanged) {
        finalEntries = pass1.map(resolveEntryChildren);
      }
    } else if (entriesChanged) {
      finalEntries = pass1;
    }
  }

  if (table || wfList.length || entryTable || entriesChanged || out) {
    out ??= { ...rawPayload };
    if (indexMap) {
      for (const key of ["image", "wrapperImage"]) {
        const idx = indexMap.get(out[key]);
        if (idx !== undefined) {
          out[key] = idx;
        }
      }
    }
    if (entriesChanged) {
      out.entries = finalEntries;
    }
    if (table) {
      out._shared = table.shared;
    }
    if (wfList.length) {
      out._wireframes = wfList;
    }
    if (entryTable) {
      out._entries = entryTable;
    }
  }

  return { payload: out || rawPayload, blobs };
}

function compactCheckpointStrings(checkpoint) {
  if (Object.hasOwn(checkpoint, "_shared")) {
    return checkpoint;
  }
  const counts = new Map();
  const longBuckets = new Map();
  const longSeen = new Set();
  const conflict = { value: false };
  const countTab = (tab, _closed, wrapper) => {
    if (wrapper) {
      recordStringCount(
        wrapper.image,
        counts,
        longBuckets,
        longSeen,
        conflict
      );
    }
    if (tab && typeof tab == "object") {
      recordStringCount(tab.image, counts, longBuckets, longSeen, conflict);
      if (tab.extData && typeof tab.extData == "object") {
        for (const key of Object.keys(tab.extData)) {
          recordStringCount(
            tab.extData[key],
            counts,
            longBuckets,
            longSeen,
            conflict
          );
        }
      }
      countEntryStrings(tab.entries, counts, conflict, longBuckets, longSeen);
    }
    return tab;
  };
  mapTabs(checkpoint, countTab);
  if (conflict.value) {
    return checkpoint;
  }
  const table = buildSharedIndex(counts, longBuckets);
  if (!table) {
    return checkpoint;
  }
  const compacted = mapTabs(checkpoint, (tab, _closed, wrapper) => {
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
    if (tab.extData && typeof tab.extData == "object") {
      let nextExtData = null;
      for (const key of Object.keys(tab.extData)) {
        const val = tab.extData[key];
        if (typeof val == "string") {
          const eIdx = table.indexMap.get(val);
          if (eIdx !== undefined) {
            nextExtData ??= { ...tab.extData };
            nextExtData[key] = eIdx;
          }
        }
      }
      if (nextExtData) {
        nextTab ??= { ...tab };
        nextTab.extData = nextExtData;
      }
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

function expandEntryTreeInPlace(
  entries,
  shared,
  wireframes = null,
  entryTable = null,
  pool = null,
  usedWireframes = null,
  usedEntries = null
) {
  if (!Array.isArray(entries)) {
    return;
  }
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (typeof entry == "number") {
      if (
        !entryTable ||
        !Number.isInteger(entry) ||
        entry < 0 ||
        entry >= entryTable.length
      ) {
        throw new Error("Invalid shared entry reference");
      }
      if (usedEntries && !usedEntries[entry]) {
        usedEntries[entry] = 1;
        entries[i] = entryTable[entry];
      } else {
        entries[i] = cloneEntry(entryTable[entry]);
      }
      continue;
    }
    if (!entry || typeof entry != "object") {
      continue;
    }
    for (const field of ENTRY_SHARED_FIELDS) {
      const val = entry[field];
      if (shared && typeof val == "number") {
        entry[field] = resolveSharedString(val, shared);
      } else if (pool && typeof val == "string" && val.length >= MIN_INTERN_STRING_LEN) {
        entry[field] = internString(pool, val);
      }
    }
    if (wireframes && typeof entry.wireframe == "number") {
      const wIdx = entry.wireframe;
      if (!Number.isInteger(wIdx) || wIdx < 0 || wIdx >= wireframes.length) {
        throw new Error("Invalid wireframe reference");
      }
      if (usedWireframes && !usedWireframes[wIdx]) {
        usedWireframes[wIdx] = 1;
        entry.wireframe = wireframes[wIdx];
      } else {
        entry.wireframe = cloneWireframe(wireframes[wIdx]);
      }
    }
    if (Array.isArray(entry.children)) {
      expandEntryTreeInPlace(
        entry.children,
        shared,
        wireframes,
        entryTable,
        pool,
        usedWireframes,
        usedEntries
      );
    }
  }
}

function validateSharedTable(shared, pool) {
  if (!Array.isArray(shared)) {
    throw new Error("Invalid shared string table");
  }
  const resolved = new Array(shared.length);
  for (let i = 0; i < shared.length; i++) {
    const item = shared[i];
    if (typeof item == "string") {
      resolved[i] = internString(pool, item);
      continue;
    }
    if (
      !Array.isArray(item) ||
      item.length < 4 ||
      (item.length - 1) % 3 !== 0
    ) {
      throw new Error("Invalid shared string table");
    }
    const baseIdx = item[0];
    if (!Number.isInteger(baseIdx) || baseIdx < 0 || baseIdx >= i) {
      throw new Error("Invalid shared string delta reference");
    }
    const base = resolved[baseIdx];
    let str;
    if (item.length === 4) {
      const off = item[1];
      const del = item[2];
      const ins = item[3];
      if (
        !Number.isInteger(off) ||
        !Number.isInteger(del) ||
        typeof ins != "string" ||
        off < 0 ||
        del < 0 ||
        off + del > base.length
      ) {
        throw new Error("Invalid shared string delta patch");
      }
      str = base.slice(0, off) + ins + base.slice(off + del);
    } else {
      let pos = 0;
      const parts = [];
      for (let j = 1; j < item.length; j += 3) {
        const off = item[j];
        const del = item[j + 1];
        const ins = item[j + 2];
        if (
          !Number.isInteger(off) ||
          !Number.isInteger(del) ||
          typeof ins != "string" ||
          off < pos ||
          del < 0 ||
          off + del > base.length
        ) {
          throw new Error("Invalid shared string delta patch");
        }
        if (off > pos) {
          parts.push(base.slice(pos, off));
        }
        if (ins.length) {
          parts.push(ins);
        }
        pos = off + del;
      }
      if (pos < base.length) {
        parts.push(base.slice(pos));
      }
      str = parts.join("");
    }
    resolved[i] = internString(pool, str);
  }
  return resolved;
}

function expandWireframeTable(rawWireframes) {
  if (!Array.isArray(rawWireframes)) {
    throw new Error("Invalid wireframe table");
  }
  return rawWireframes.map(unpackWireframe);
}

function expandEntryTable(rawEntries, shared, wireframes, pool, usedWireframes = null) {
  if (!Array.isArray(rawEntries)) {
    throw new Error("Invalid shared entry table");
  }
  const resolved = [];
  for (let i = 0; i < rawEntries.length; i++) {
    const item = rawEntries[i];
    if (!item || typeof item != "object" || Array.isArray(item)) {
      throw new Error("Invalid shared entry table item");
    }
    for (const field of ENTRY_SHARED_FIELDS) {
      const val = item[field];
      if (shared && typeof val == "number") {
        item[field] = resolveSharedString(val, shared);
      } else if (pool && typeof val == "string" && val.length >= MIN_INTERN_STRING_LEN) {
        item[field] = internString(pool, val);
      }
    }
    if (wireframes && typeof item.wireframe == "number") {
      const wIdx = item.wireframe;
      if (!Number.isInteger(wIdx) || wIdx < 0 || wIdx >= wireframes.length) {
        throw new Error("Invalid wireframe reference");
      }
      if (usedWireframes && !usedWireframes[wIdx]) {
        usedWireframes[wIdx] = 1;
        item.wireframe = wireframes[wIdx];
      } else {
        item.wireframe = cloneWireframe(wireframes[wIdx]);
      }
    }
    if (Array.isArray(item.children)) {
      // Pass `resolved` whose current length is `i`, enforcing strict DAG order (idx < i).
      expandEntryTreeInPlace(
        item.children,
        shared,
        wireframes,
        resolved,
        pool,
        usedWireframes,
        null
      );
    }
    resolved.push(item);
  }
  return resolved;
}

function shouldOffloadLoadedTab(tab) {
  if (!Array.isArray(tab.entries)) {
    return false;
  }
  if (tab.entries.length >= LOADED_OFFLOAD_MIN_ENTRIES) {
    return true;
  }
  if (typeof tab.image == "string" && tab.image.length >= IMAGE_BLOB_MIN_LEN) {
    return true;
  }
  if (tab.historyTree && tab.entries.length > 1) {
    return true;
  }
  for (const entry of tab.entries) {
    if (!entry || typeof entry != "object") {
      continue;
    }
    if (
      (Array.isArray(entry.children) && entry.children.length > 0) ||
      entry.wireframe != null ||
      (typeof entry.url == "string" &&
        entry.url.length >= LOADED_OFFLOAD_LONG_STR) ||
      (typeof entry.policyContainer == "string" &&
        entry.policyContainer.length >= LOADED_OFFLOAD_LONG_STR) ||
      (typeof entry.referrerInfo == "string" &&
        entry.referrerInfo.length >= LOADED_OFFLOAD_LONG_STR) ||
      (typeof entry.srcdocData == "string" &&
        entry.srcdocData.length >= LOADED_OFFLOAD_SRCDOC_STR) ||
      (typeof entry.structuredCloneState == "string" &&
        entry.structuredCloneState.length >= LOADED_OFFLOAD_SRCDOC_STR)
    ) {
      return true;
    }
  }
  return false;
}

async function digest(bytes) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), byte =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}

async function runPool(items, concurrency, workerFn) {
  if (!items.length) {
    return;
  }
  let cursor = 0;
  const count = Math.min(concurrency, items.length);
  const workers = Array.from({ length: count }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      await workerFn(items[idx], idx);
    }
  });
  try {
    await Promise.all(workers);
  } catch (error) {
    await Promise.allSettled(workers);
    throw error;
  }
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

function snapshotRawPayload(rawPayload) {
  const snap = {};
  for (const field of FIELDS) {
    if (Object.hasOwn(rawPayload, field)) {
      snap[field] = rawPayload[field];
    }
  }
  if (Object.hasOwn(rawPayload, "wrapperImage")) {
    snap.wrapperImage = rawPayload.wrapperImage;
  }
  return snap;
}

function sameRawPayload(a, b) {
  for (const field of FIELDS) {
    if (Object.hasOwn(a, field) !== Object.hasOwn(b, field) || a[field] !== b[field]) {
      return false;
    }
  }
  if (
    Object.hasOwn(a, "wrapperImage") !== Object.hasOwn(b, "wrapperImage") ||
    a.wrapperImage !== b.wrapperImage
  ) {
    return false;
  }
  return true;
}

export const SessionTabRecords = {
  markUnloaded(tabState, revision) {
    unloadedRevisions.set(tabState, revision);
  },

  compactClosedTabData(tabData) {
    if (!tabData || typeof tabData != "object") {
      return tabData;
    }
    if (closedTabInternPool.size > MAX_RUNTIME_INTERN_POOL_SIZE) {
      closedTabInternPool.clear();
    }
    if (!Object.isFrozen(tabData) && typeof tabData.image == "string") {
      tabData.image = internString(closedTabInternPool, tabData.image);
    }
    const tabState = tabData.state;
    if (tabState && typeof tabState == "object" && !Object.isFrozen(tabState)) {
      if (Array.isArray(tabState.entries)) {
        tabState.entries = stripEntryWireframes(tabState.entries);
      }
      try {
        internTabStringsInPlace(tabState, closedTabInternPool);
      } catch {}
    }
    return tabData;
  },

  clearClosedTabInternPool(retainedTabDatas = null) {

    closedTabInternPool.clear();
    if (Array.isArray(retainedTabDatas)) {
      for (const tabData of retainedTabDatas) {
        this.compactClosedTabData(tabData);
      }
    }
  },

  getClosedTabInternPoolSize() {
    return closedTabInternPool.size;
  },

  markLoadedRevision(tabState, revision) {
    loadedRevisions.set(tabState, revision);
  },

  internStateStrings(state) {
    return internStateStringsInPlace(state);
  },

  isCheckpoint(state) {
    return (
      state?.version?.[0] == FORMAT &&
      (state.version[1] === 1 ||
        state.version[1] === 2 ||
        state.version[1] === 3)
    );
  },

  async expand(checkpoint, directory) {
    const pool = new Map();
    const checkpointVersion = checkpoint?.version?.[1] ?? 1;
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
          if (inlineCopy.extData && typeof inlineCopy.extData == "object") {
            let nextExtData = null;
            for (const key of Object.keys(inlineCopy.extData)) {
              if (typeof inlineCopy.extData[key] == "number") {
                nextExtData ??= { ...inlineCopy.extData };
                nextExtData[key] = resolveSharedString(
                  inlineCopy.extData[key],
                  checkpointShared
                );
              }
            }
            if (nextExtData) {
              inlineCopy.extData = nextExtData;
            }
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
      if (checkpointShared) {
        if (restored.extData && typeof restored.extData == "object") {
          let nextExtData = null;
          for (const key of Object.keys(restored.extData)) {
            if (typeof restored.extData[key] == "number") {
              nextExtData ??= { ...restored.extData };
              nextExtData[key] = resolveSharedString(
                restored.extData[key],
                checkpointShared
              );
            }
          }
          if (nextExtData) {
            restored.extData = nextExtData;
          }
        }
        if (Array.isArray(restored.entries)) {
          restored.entries = structuredClone(restored.entries);
          expandEntryTreeInPlace(restored.entries, checkpointShared);
        }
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

    const recordEntries = Array.from(records.entries());
    const verifiedFiles = new Set();
    const decoder = new TextDecoder();
    const loadedRecords = new Map();
    const neededBlobs = new Set();

    await runPool(recordEntries, READ_CONCURRENCY, async ([id]) => {
      try {
        if (typeof id != "string" || !RECORD_ID.test(id)) {
          throw new Error("Invalid tab record identifier");
        }
        const fileName = id + ".jsonlz4";
        const path = PathUtils.join(directory, fileName);
        const data = await IOUtils.read(path, { decompress: true });
        if ((await digest(data)) != id) {
          throw new Error("Invalid tab record digest");
        }
        const payload = JSON.parse(decoder.decode(data));
        if (
          !payload ||
          typeof payload != "object" ||
          !Array.isArray(payload.entries) ||
          Object.keys(payload).some(key => !ALLOWED_RECORD_KEYS.has(key))
        ) {
          throw new Error("Invalid tab record");
        }
        for (const bk of ["_imageBlob", "_wrapperImageBlob"]) {
          if (Object.hasOwn(payload, bk)) {
            const bid = payload[bk];
            if (typeof bid != "string" || !RECORD_ID.test(bid)) {
              throw new Error("Invalid image blob identifier");
            }
            neededBlobs.add(bid);
          }
        }
        verifiedFiles.add(fileName);
        loadedRecords.set(id, payload);
      } catch {
        loadedRecords.set(id, null);
      }
    });

    const loadedBlobs = new Map();
    if (neededBlobs.size) {
      await runPool(Array.from(neededBlobs), READ_CONCURRENCY, async bid => {
        try {
          const fileName = "b-" + bid + ".jsonlz4";
          const path = PathUtils.join(directory, fileName);
          const data = await IOUtils.read(path, { decompress: true });
          if ((await digest(data)) != bid) {
            throw new Error("Invalid image blob digest");
          }
          const value = JSON.parse(decoder.decode(data));
          if (typeof value != "string") {
            throw new Error("Invalid image blob payload");
          }
          verifiedFiles.add(fileName);
          loadedBlobs.set(bid, internString(pool, value));
        } catch {
          loadedBlobs.set(bid, null);
        }
      });
    }

    for (const [id, targets] of recordEntries) {
      const payload = loadedRecords.get(id);
      try {
        if (!payload) {
          throw new Error("Missing or invalid tab record");
        }
        const blobRefs = [];
        for (const [imgKey, blobKey] of [
          ["image", "_imageBlob"],
          ["wrapperImage", "_wrapperImageBlob"],
        ]) {
          if (Object.hasOwn(payload, blobKey)) {
            const bid = payload[blobKey];
            const blobVal = loadedBlobs.get(bid);
            if (typeof blobVal != "string") {
              throw new Error("Missing or invalid image blob");
            }
            payload[imgKey] = blobVal;
            delete payload[blobKey];
            blobRefs.push("b-" + bid);
          }
        }
        const recordShared = Object.hasOwn(payload, "_shared")
          ? validateSharedTable(payload._shared, pool)
          : null;
        const recordWireframes = Object.hasOwn(payload, "_wireframes")
          ? expandWireframeTable(payload._wireframes)
          : null;
        const usedWireframes = recordWireframes
          ? new Uint8Array(recordWireframes.length)
          : null;
        const recordEntriesTable = Object.hasOwn(payload, "_entries")
          ? expandEntryTable(
              payload._entries,
              recordShared,
              recordWireframes,
              pool,
              usedWireframes
            )
          : null;
        const usedEntries = recordEntriesTable
          ? new Uint8Array(recordEntriesTable.length)
          : null;
        if (recordShared) {
          if (typeof payload.image == "number") {
            payload.image = resolveSharedString(payload.image, recordShared);
          }
          if (typeof payload.wrapperImage == "number") {
            payload.wrapperImage = resolveSharedString(
              payload.wrapperImage,
              recordShared
            );
          }
          delete payload._shared;
        }
        delete payload._wireframes;
        delete payload._entries;
        if (typeof payload.image == "string") {
          payload.image = internString(pool, payload.image);
        }
        const wrapperImage =
          typeof payload.wrapperImage == "string"
            ? internString(pool, payload.wrapperImage)
            : undefined;
        delete payload.wrapperImage;
        expandEntryTreeInPlace(
          payload.entries,
          recordShared,
          recordWireframes,
          recordEntriesTable,
          pool,
          usedWireframes,
          usedEntries
        );

        for (let i = 0; i < targets.length; i++) {
          const { tab, wrapper } = targets[i];
          const assigned = i == 0 ? payload : clonePayload(payload);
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
          // Record exact v3 restored snapshots so subsequent saves of unmodified
          // cold tabs skip re-serialization and hashing.
          if (checkpointVersion === 3) {
            const snap = snapshotRawPayload(
              wrapperImage !== undefined
                ? { ...assigned, wrapperImage }
                : assigned
            );
            restoredRecords.set(wrapperImage !== undefined ? wrapper : tab, {
              id,
              rawPayload: snap,
              blobRefs,
            });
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
    return { state, incomplete, verifiedFiles };
  },
};

export class SessionTabRecordWriter {
  #directory;
  #cache = new WeakMap();
  #written = new Set();
  #preVerified;
  #blobIdCache = new Map();
  #internPool = new Map();
  #files;
  #previous;

  constructor(directory, verifiedFiles = null) {
    this.#directory = directory;
    this.#preVerified = verifiedFiles ? new Set(verifiedFiles) : null;
  }

  async #ensureInitialized() {
    if (this.#files) {
      return;
    }
    const children = await IOUtils.getChildren(this.#directory, {
      ignoreAbsent: true,
    });
    this.#files = new Set(children.map(path => PathUtils.filename(path)));
    if (this.#preVerified) {
      for (const fileName of this.#preVerified) {
        if (this.#files.has(fileName)) {
          const match = RECORD_FILE_RE.exec(fileName);
          if (match && !match[2]) {
            this.#written.add(match[1]);
          }
        }
      }
      this.#preVerified = null;
    }
  }

  async prepare(state) {
    const refs = new Set();
    const pending = [];
    let conflict = Object.hasOwn(state, "_shared");
    let strippedWrapperMetadata = false;
    const checkpoint = mapTabs(
      state,
      (tab, closed, wrapper, originalWrapper) => {
        // A closing tab still receiving content updates must stay inline.
        const unloadedRev = !wrapper && !closed && unloadedRevisions.get(tab);
        const loadedRev =
          !wrapper &&
          !closed &&
          !unloadedRev &&
          loadedRevisions.get(tab) &&
          shouldOffloadLoadedTab(tab)
            ? loadedRevisions.get(tab)
            : null;
        const revision = unloadedRev || loadedRev;
        if (
          Object.hasOwn(tab, "_recoveryTabRecord") ||
          Object.hasOwn(tab, "_imageBlob") ||
          Object.hasOwn(tab, "_wrapperImageBlob")
        ) {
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
        const stableWrapper = originalWrapper || wrapper;
        pending.push({
          key: rawPayload.wrapperImage ? stableWrapper : revision || tab,
          restoredKey: rawPayload.wrapperImage ? stableWrapper : tab,
          rawPayload,
          stub,
          closed: Boolean(closed),
          originalTab: tab,
          originalWrapper: stableWrapper,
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
      compactedInline.version = [FORMAT, 3, state.version];
      return { checkpoint: compactedInline, refs };
    }

    await this.#ensureInitialized();

    const encoder = new TextEncoder();
    if (this.#internPool.size > MAX_RUNTIME_INTERN_POOL_SIZE) {
      this.#internPool.clear();
    }
    const runtimeInternPool = this.#internPool;
    const toVerify = new Map();
    const toWrite = [];
    const queuedKeys = new Set();

    const queueArtifact = (refKey, expectedDigest, data) => {
      if (this.#written.has(refKey) || queuedKeys.has(refKey)) {
        return;
      }
      const fileName = refKey + ".jsonlz4";
      if (this.#files.has(fileName)) {
        if (!toVerify.has(refKey)) {
          toVerify.set(refKey, { refKey, fileName, expectedDigest, data });
        }
      } else {
        queuedKeys.add(refKey);
        toWrite.push({ refKey, fileName, data });
      }
    };

    for (const item of pending) {
      const {
        key,
        restoredKey,
        rawPayload,
        stub,
        closed,
        originalTab,
        originalWrapper,
      } = item;
      let cached = this.#cache.get(key);
      if (!cached) {
        const restored = restoredRecords.get(restoredKey);
        if (
          restored &&
          this.#written.has(restored.id) &&
          restored.blobRefs.every(bref => this.#written.has(bref)) &&
          sameRawPayload(restored.rawPayload, rawPayload)
        ) {
          cached = restored;
          this.#cache.set(key, cached);
        }
      }
      let id = cached?.id;
      let blobRefs = cached?.blobRefs;
      if (
        !id ||
        (!this.#written.has(id) &&
          !queuedKeys.has(id) &&
          !toVerify.has(id)) ||
        blobRefs.some(
          bref =>
            !this.#written.has(bref) &&
            !queuedKeys.has(bref) &&
            !toVerify.has(bref)
        ) ||
        !sameRawPayload(cached.rawPayload, rawPayload)
      ) {
        if (!Object.isFrozen(rawPayload)) {
          try {
            internTabStringsInPlace(rawPayload, runtimeInternPool);
          } catch {}
        }
        if (closed) {
          if (
            originalWrapper &&
            !Object.isFrozen(originalWrapper) &&
            typeof originalWrapper.image == "string"
          ) {
            originalWrapper.image = internString(
              runtimeInternPool,
              originalWrapper.image
            );
          }
          if (originalTab && !Object.isFrozen(originalTab)) {
            try {
              internTabStringsInPlace(originalTab, runtimeInternPool);
            } catch {}
          }
        }
        const { payload: compactedPayload, blobs } = compactRecordPayload(
          rawPayload,
          true
        );
        blobRefs = [];
        for (const { blobKey, value } of blobs) {
          let blobInfo = this.#blobIdCache.get(value);
          if (!blobInfo) {
            const bdata = encoder.encode(JSON.stringify(value));
            const bid = await digest(bdata);
            blobInfo = { bid, bdata };
            if (this.#blobIdCache.size > 2048) {
              this.#blobIdCache.clear();
            }
            this.#blobIdCache.set(value, blobInfo);
          }
          const bref = "b-" + blobInfo.bid;
          compactedPayload[blobKey] = blobInfo.bid;
          blobRefs.push(bref);
          queueArtifact(bref, blobInfo.bid, blobInfo.bdata);
        }
        const data = encoder.encode(JSON.stringify(compactedPayload));
        id = await digest(data);
        queueArtifact(id, id, data);
        this.#cache.set(key, {
          id,
          rawPayload: snapshotRawPayload(rawPayload),
          blobRefs,
        });
      }
      stub._recoveryTabRecord = id;
      refs.add(id);
      for (const bref of blobRefs) {
        refs.add(bref);
      }
    }

    if (toVerify.size) {
      await runPool(
        Array.from(toVerify.values()),
        READ_CONCURRENCY,
        async ({ refKey, fileName, expectedDigest, data }) => {
          let valid = false;
          try {
            const path = PathUtils.join(this.#directory, fileName);
            const existing = await IOUtils.read(path, { decompress: true });
            if ((await digest(existing)) == expectedDigest) {
              this.#written.add(refKey);
              valid = true;
            }
          } catch {}
          if (!valid && !queuedKeys.has(refKey)) {
            queuedKeys.add(refKey);
            toWrite.push({ refKey, fileName, data });
          }
        }
      );
    }

    if (toWrite.length) {
      await IOUtils.makeDirectory(this.#directory, {
        permissions: 0o700,
      });
      await runPool(toWrite, WRITE_CONCURRENCY, async ({ refKey, fileName, data }) => {
        const path = PathUtils.join(this.#directory, fileName);
        this.#files.add(fileName + ".tmp");
        await IOUtils.write(path, data, {
          tmpPath: path + ".tmp",
          compress: true,
        });
        this.#written.add(refKey);
        this.#files.delete(fileName + ".tmp");
        this.#files.add(fileName);
      });
    }

    const finalCheckpoint = compactCheckpointStrings(checkpoint);
    finalCheckpoint.version = [FORMAT, 3, state.version];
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
    for (const name of Array.from(this.#files)) {
      const match = RECORD_FILE_RE.exec(name);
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
