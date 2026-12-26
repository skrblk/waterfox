/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const lazy = {};
if (
  typeof ChromeUtils !== "undefined" &&
  typeof ChromeUtils.defineESModuleGetters === "function"
) {
  ChromeUtils.defineESModuleGetters(lazy, {
    ContextualIdentityService:
      "resource://gre/modules/ContextualIdentityService.sys.mjs",
    LinkedTabs: "resource:///modules/LinkedTabs.sys.mjs",
    PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
    PrivateTab: "resource:///modules/PrivateTab.sys.mjs",
    SessionStore: "resource:///modules/sessionstore/SessionStore.sys.mjs",
    TreeTabsService: "resource:///modules/TreeTabsService.sys.mjs",
    TreeTabsUI: "resource:///modules/TreeTabsUI.sys.mjs",
    WfTabAuthority: "resource:///modules/WfTabAuthority.sys.mjs",
  });
}

export function setWorkspaceTestLazy(overrides = {}) {
  if (!overrides || typeof overrides !== "object") {
    return;
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value !== undefined) {
      Object.defineProperty(lazy, key, {
        value,
        writable: true,
        configurable: true,
        enumerable: true,
      });
    }
  }
}

const PREF_ENABLED = "browser.tabs.verticalTabs.tree.enabled";
const WINDOW_KEY = "waterfox:tree-workspaces";
const TAB_KEY = "waterfox:tree-workspace-id";
const HIDDEN_BY = "waterfox-tree-workspace";
const TAB_DROP_TYPE = "application/x-moz-tabbrowser-tab";
const WORKSPACE_DROP_TYPE = "application/x-waterfox-tree-workspace";
const MAX_WORKSPACES = 1024;
const MAX_WORKSPACE_ID_LENGTH = 256;
const MAX_WORKSPACE_NAME_LENGTH = 256;
const WORKSPACE_MUTE_REASON = "waterfox-tree-workspace";
const OFFLINE_TOPICS = ["http-on-opening-request", "http-on-modify-request"];
const controllers = new WeakMap();
const badgeProviders = new Set();

const windows = new Set();
const openingWindows = new WeakMap();
let draggingWorkspace = null;
const NODE_KEY = "waterfox:workspace-node";
const QUERY_PROJECTED_KEY = "waterfox:workspace-query-projected";
const QUERY_PROJECTED_ATTR = "data-workspace-query-projected";
const MAX_QUERY_FIELD_LENGTH = 512;

function isQueryProjectedTab(tab) {
  if (!tab) {
    return false;
  }
  if (tab.hasAttribute?.(QUERY_PROJECTED_ATTR)) {
    return true;
  }
  try {
    return Boolean(
      lazy.SessionStore?.getCustomTabValue?.(tab, QUERY_PROJECTED_KEY)
    );
  } catch {
    return false;
  }
}

function clearQueryProjectedMarker(tab) {
  if (!tab) {
    return;
  }
  try {
    lazy.SessionStore?.deleteCustomTabValue?.(tab, QUERY_PROJECTED_KEY);
  } catch {}
  tab.removeAttribute?.(QUERY_PROJECTED_ATTR);
}

function isSeparatorTab(tab, browser = null) {
  if (!tab) {
    return false;
  }
  try {
    if (browser?.isTabSeparator?.(tab)) {
      return true;
    }
  } catch {}
  try {
    return Boolean(
      tab.hasAttribute?.("data-tab-separator") ||
        tab.hasAttribute?.("waterfox-tab-separator")
    );
  } catch {
    return false;
  }
}

function isSelectableWorkspaceTab(tab, browser = null) {
  return Boolean(
    tab && !tab.pinned && !tab.closing && !isSeparatorTab(tab, browser)
  );
}

function isTabExcludedFromQueryProjection(controller, tab) {
  return (
    !tab ||
    isSeparatorTab(tab, controller?.browser) ||
    lazy.WfTabAuthority.isTabPrivate(tab)
  );
}

export function normalizeWorkspaceQuery(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const out = {};
  for (const key of ["domain", "url", "title", "group"]) {
    if (typeof raw[key] === "string") {
      const trimmed = raw[key].trim().slice(0, MAX_QUERY_FIELD_LENGTH);
      if (trimmed) {
        out[key] = trimmed;
      }
    }
  }
  if (typeof raw.loaded === "boolean") {
    out.loaded = raw.loaded;
  }
  if (typeof raw.audible === "boolean") {
    out.audible = raw.audible;
  }
  return Object.keys(out).length > 0 ? out : null;
}

function globOrSubstrMatches(text, pattern) {
  const hay = String(text || "").toLowerCase();
  const pat = String(pattern || "").toLowerCase();
  if (!pat) {
    return true;
  }
  if (!pat.includes("*")) {
    return hay.includes(pat);
  }
  const parts = pat.split("*");
  let offset = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part) {
      continue;
    }
    const idx = hay.indexOf(part, offset);
    if (idx < 0 || (i === 0 && idx !== 0)) {
      return false;
    }
    offset = idx + part.length;
  }
  const last = parts[parts.length - 1];
  return !last || hay.endsWith(last);
}

export function inspectTabMetadataWithoutWaking(tab) {
  const isLoaded = Boolean(
    tab?.linkedPanel &&
      !tab.hasAttribute?.("pending") &&
      tab.linkedBrowser?.currentURI
  );
  let url = "";
  let stateTitle = "";
  if (tab?.linkedBrowser?.currentURI?.spec) {
    url = String(tab.linkedBrowser.currentURI.spec || "");
  }
  if ((!url || url === "about:blank") && !isLoaded) {
    const lazyUrl =
      tab?.__SS_lazyData?.url ||
      tab?.linkedBrowser?.userTypedValue ||
      "";
    if (lazyUrl) {
      url = String(lazyUrl);
    } else {
      const ss = lazy.SessionStore;
      let resolvedViaFastApi = false;
      if (typeof ss?.getLazyTabValue === "function") {
        resolvedViaFastApi = true;
        try {
          const fastUrl = ss.getLazyTabValue(tab, "url");
          if (fastUrl) {
            url = String(fastUrl);
          }
          if (!tab?.label) {
            const fastTitle = ss.getLazyTabValue(tab, "title");
            if (fastTitle) {
              stateTitle = String(fastTitle);
            }
          }
        } catch {}
      }
      if ((!url || url === "about:blank") && typeof ss?.collectTabStateObject === "function") {
        resolvedViaFastApi = true;
        try {
          const parsed = ss.collectTabStateObject(tab);
          const entries = Array.isArray(parsed?.entries) ? parsed.entries : [];
          const idx = Math.max(0, Math.min(entries.length - 1, (parsed?.index || entries.length) - 1));
          if (entries[idx]?.url && entries[idx].url !== "about:blank") {
            url = String(entries[idx].url);
          } else if (parsed?.userTypedValue) {
            url = String(parsed.userTypedValue);
          }
          if (!stateTitle && entries[idx]?.title) {
            stateTitle = String(entries[idx].title);
          }
        } catch {}
      }
      if ((!url || url === "about:blank") && typeof ss?.getLazyTabValue === "function") {
        try {
          const pendingUrl =
            ss.getLazyTabValue(tab, "initialPendingURL") ||
            ss.getLazyTabValue(tab, "userTypedValue");
          if (pendingUrl) {
            url = String(pendingUrl);
          }
        } catch {}
      }
      // Fall back to JSON getTabState ONLY when neither zero-JSON fast API exists
      // (e.g., stripped test mocks); serializing full history JSON per tab stalls
      // the main thread for >10s across 1,000+ lazy tabs.
      if ((!url || url === "about:blank") && !resolvedViaFastApi && typeof ss?.getTabState === "function") {
        try {
          const rawState = ss.getTabState(tab);
          if (rawState) {
            const parsed = typeof rawState === "string" ? JSON.parse(rawState) : rawState;
            const entries = Array.isArray(parsed?.entries) ? parsed.entries : [];
            const idx = Math.max(0, Math.min(entries.length - 1, (parsed?.index || entries.length) - 1));
            if (entries[idx]?.url) {
              url = String(entries[idx].url);
            }
            if (!stateTitle && entries[idx]?.title) {
              stateTitle = String(entries[idx].title);
            }
          }
        } catch {}
      }
    }
  }
  let host = "";
  if (url) {
    try {
      host = new URL(url).hostname.toLowerCase().replace(/\.$/, "");
    } catch {}
  }
  const title = String(
    tab?.getAttribute?.("waterfox-custom-title") ||
      tab?.label ||
      tab?.__SS_lazyData?.title ||
      stateTitle ||
      ""
  );
  const groupLabel = String(tab?.group?.label || "");
  const groupId = tab?.group?.id != null ? String(tab.group.id) : "";
  const audible = Boolean(tab?.soundPlaying || tab?.hasAttribute?.("soundplaying"));
  return { url, host, title, groupLabel, groupId, loaded: isLoaded, audible };
}

export function tabMatchesWorkspaceQuery(tab, query, { structuralTab = tab } = {}) {
  const q = normalizeWorkspaceQuery(query);
  if (!q || !tab || tab.pinned || tab.closing || isSeparatorTab(tab)) {
    return false;
  }
  const meta = inspectTabMetadataWithoutWaking(tab);
  if (typeof q.loaded === "boolean" && meta.loaded !== q.loaded) {
    return false;
  }
  if (typeof q.audible === "boolean" && meta.audible !== q.audible) {
    return false;
  }
  if (q.domain) {
    const wanted = q.domain.toLowerCase().replace(/^\.+|\.+$/g, "");
    if (!meta.host || (meta.host !== wanted && !meta.host.endsWith("." + wanted))) {
      return false;
    }
  }
  if (q.url && !globOrSubstrMatches(meta.url, q.url)) {
    return false;
  }
  if (q.title && !meta.title.toLowerCase().includes(q.title.toLowerCase())) {
    return false;
  }
  if (q.group) {
    const groupHost = structuralTab || tab;
    const groupLabel = String(groupHost?.group?.label || "");
    const groupId = groupHost?.group?.id != null ? String(groupHost.group.id) : "";
    const wantedGroup = q.group.toLowerCase();
    if (
      groupId.toLowerCase() !== wantedGroup &&
      !groupLabel.toLowerCase().includes(wantedGroup)
    ) {
      return false;
    }
  }
  return true;
}
const viewEvents = [
  "TabMove", "TabGroupCreate", "TabGroupUpdate", "TabGroupRemoved",
  "SplitViewCreated", "SplitViewRemoved",
];
const structureTopics = [
  "tree-tabs-attached", "tree-tabs-detached", "tree-tabs-structure-changed",
  "tree-tabs-sticky-changed", "tree-tabs-color-changed",
];

function isTabMutedByAnyWorkspace(tab) {
  if (!tab || tab.closing) {
    return false;
  }
  const entries = tab.documentGlobal?.gBrowser?.LinkedTabs?.getEntries?.(tab) || [tab];
  return entries.some(entry => {
    if (!entry || entry.pinned || entry.closing) {
      return false;
    }
    const c = controllers.get(entry.documentGlobal);
    return Boolean(c?.item(c.membership(entry))?.muted);
  });
}

function applyTabMute(tab, { explicitUnmute = false } = {}) {
  if (!tab?.isConnected || tab.closing) {
    return;
  }
  const owner = tab.documentGlobal?.gBrowser?.LinkedTabs?.getOwner?.(tab) || tab;
  if (!owner?.isConnected || owner.closing) {
    return;
  }
  const shouldMute = isTabMutedByAnyWorkspace(owner);
  const currentlyMuted =
    owner.hasAttribute("muted") ||
    (owner.linkedPanel ? Boolean(owner.linkedBrowser?.audioMuted) : false);
  if (shouldMute) {
    if (!currentlyMuted) {
      owner.toggleMuteAudio?.(WORKSPACE_MUTE_REASON);
    } else if (owner.linkedPanel && !owner.linkedBrowser?.audioMuted) {
      owner.linkedBrowser.mute?.();
    }
  } else if (
    currentlyMuted &&
    (explicitUnmute || owner.muteReason === WORKSPACE_MUTE_REASON)
  ) {
    owner.toggleMuteAudio?.();
  }
}

const networkGuard = {
  observing: false,

  isWorkspaceOfflineForEntry(tab) {
    if (!tab || tab.pinned || tab.closing) {
      return false;
    }
    const c = controllers.get(tab.documentGlobal);
    if (!c) {
      return false;
    }
    return Boolean(c.item(c.membership(tab))?.offline);
  },

  isTabOffline(tab) {
    if (!tab || tab.closing) {
      return false;
    }
    const entries = tab.documentGlobal?.gBrowser?.LinkedTabs?.getEntries?.(tab) || [tab];
    return entries.some(entry => this.isWorkspaceOfflineForEntry(entry));
  },

  refresh() {
    let anyOffline = false;
    for (const c of windows) {
      if (!c.window.closed && c.state.workspaces.some(item => item.offline)) {
        anyOffline = true;
        break;
      }
    }
    if (anyOffline === this.observing) {
      return;
    }
    for (const topic of OFFLINE_TOPICS) {
      try {
        if (anyOffline) {
          Services.obs.addObserver(this, topic);
        } else {
          Services.obs.removeObserver(this, topic);
        }
      } catch (error) {
        Cu.reportError(error);
      }
    }
    this.observing = anyOffline;
  },

  observe(subject, topic) {
    if (!OFFLINE_TOPICS.includes(topic)) {
      return;
    }
    let channel;
    try {
      channel = subject.QueryInterface(Ci.nsIHttpChannel);
    } catch {
      return;
    }
    const loadInfo = channel.loadInfo;
    const topBC = loadInfo?.topBrowsingContext || loadInfo?.browsingContext?.top;
    const embedder = topBC?.embedderElement;
    if (!embedder) {
      return;
    }
    const win = embedder.ownerGlobal;
    const tab = win?.gBrowser?.getTabForBrowser?.(embedder);
    if (tab && this.isTabOffline(tab)) {
      try {
        channel.cancel(Cr.NS_ERROR_OFFLINE);
      } catch {}
    }
  },

  applyTabOffline(tab, { stopOnOffline = false } = {}) {
    if (!tab?.isConnected || tab.closing) {
      return;
    }
    const owner = tab.documentGlobal?.gBrowser?.LinkedTabs?.getOwner?.(tab) || tab;
    if (!owner?.isConnected || owner.closing || !owner.linkedPanel) {
      return;
    }
    const offline = this.isTabOffline(owner);
    const bc = owner.linkedBrowser?.browsingContext;
    if (bc && "forceOffline" in bc) {
      try {
        if (bc.forceOffline !== offline) {
          bc.forceOffline = offline;
        }
      } catch {}
    }
    if (offline && stopOnOffline) {
      try {
        owner.linkedBrowser?.stop?.();
      } catch {}
    }
  },
};

function newId() {
  return Services.uuid.generateUUID().toString();
}

function compatible(a, b) {
  return !a.window.closed && !b.window.closed &&
    a.window.gFissionBrowser == b.window.gFissionBrowser &&
    lazy.PrivateBrowsingUtils.isWindowPrivate(a.window) ==
      lazy.PrivateBrowsingUtils.isWindowPrivate(b.window);
}

const views = {
  busy: false,
  listening: false,
  shorthand: new Map(),
  pending: new Map(),
  pendingTree: new Map(),
  editSequence: 0,
  known: new WeakMap(),
  groupKeys: new WeakMap(),
  groupState: new WeakMap(),
  pendingGroups: new Map(),

  peers(c, id) {
    const item = c.item(id);
    if (!item?.mirror) {
      return [];
    }
    return [...windows].filter(other =>
      other != c && other.item(id)?.mirror === item.mirror && compatible(c, other)
    );
  },

  refresh() {
    const ids = new Set();
    let shared = false;
    for (const c of windows) {
      for (const item of c.state.workspaces) {
        ids.add(item.id);
        shared ||= !!item.mirror && this.peers(c, item.id).length > 0;
      }
      const history = this.known.get(c);
      if (history) {
        for (const id of history.keys()) {
          if (!this.peers(c, id).length) {
            history.delete(id);
          }
        }
      }
    }
    if (shared != this.listening) {
      for (const topic of structureTopics) {
        if (shared) {
          Services.obs.addObserver(this, topic);
        } else {
          Services.obs.removeObserver(this, topic);
        }
      }
      this.listening = shared;
    }
    const keys = [...ids].map(id => [id, id.replace(/^\{([a-f0-9-]+)\}$/i, "$1")]);
    keys.sort((a, b) => a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0);
    this.shorthand.clear();
    keys.forEach(([id, value], i) => {
      let n = 8;
      const prev = keys[i - 1]?.[1];
      const next = keys[i + 1]?.[1];
      while (n < value.length &&
             (prev?.startsWith(value.slice(0, n)) || next?.startsWith(value.slice(0, n)))) {
        n++;
      }
      this.shorthand.set(id, prev == value || next == value ? id : value.slice(0, n));
    });
    for (const c of windows) {
      if (c.enabled && !c.restoring) {
        c.render();
        c.browser.updateTitlebar?.();
      }
    }
  },

  remove(c) {
    this.pending.delete(c);
    this.pendingTree.delete(c);
    this.pendingGroups.delete(c);
    this.known.delete(c);
  },

  observe(subject, topic) {
    const event = subject?.wrappedJSObject || subject;
    const c = controllers.get(event?.window || event?.tab?.documentGlobal);
    const tab = event?.tab;
    const id = tab && c ? c.membership(tab) : null;
    this.queue(c, id);
    this.noteEdit(c, id, tab, topic);
  },

  noteEdit(c, id, tab, topic) {
    if (!tab || this.busy || !this.pending.get(c)?.has(id) || c.restoring) {
      return;
    }
    const updates = this.pendingTree.get(c) || new Map();
    const update = updates.get(tab) || {};
    const seq = ++this.editSequence;
    if (topic == "tree-tabs-sticky-changed") {
      update.sticky = lazy.TreeTabsService.isSticky(tab);
      update.stickyAt = seq;
    } else if (topic == "tree-tabs-color-changed") {
      update.color = lazy.TreeTabsService.getTabColor?.(tab) ?? null;
      update.colorAt = seq;
    } else if (topic == "TabMove") {
      update.stripAt = seq;
      // During the startup restore guard, a physical move can update
      // the roots without a tab-specific tree notification. Include the
      // observed sibling anchors when merging simultaneous gestures.
      // Keep any explicit independent tree reorder in the same batch.
      if (!update.siblingsAt && c.browser.TreeTabsStore?.isRestorePending?.(c.window)) {
        update.siblingsAt = seq;
      }
    } else {
      if (topic == "tree-tabs-attached" || topic == "tree-tabs-detached") {
        update.parent = lazy.TreeTabsService.getParent(tab) || null;
        update.parentAt = seq;
      }
      update.siblingsAt = seq;
    }
    updates.set(tab, update);
    this.pendingTree.set(c, updates);
  },

  groupFields(group) {
    return { label: group.label, color: group.color, strict: group.strict,
      noncontiguous: group.noncontiguous, allowlist: [...(group.allowlist || [])],
      blocklist: [...(group.blocklist || [])] };
  },

  noteGroup(c, group) {
    if (this.busy || c.restoring || !this.pending.has(c) || !group?.tabs) { return; }
    const saved = this.groupState.get(group);
    const current = this.groupFields(group);
    this.groupState.set(group, current);
    const key = this.groupKeys.get(group);
    if (!key) { return; }
    const groups = this.pendingGroups.get(c) || new Map();
    const update = groups.get(key) || {};
    for (const [field, value] of Object.entries(current)) {
      if (!saved || JSON.stringify(saved[field]) !== JSON.stringify(value)) {
        update[field] = { seq: ++this.editSequence, value };
      }
    }
    groups.set(key, update);
    this.pendingGroups.set(c, groups);
  },

  queue(c, id = null) {
    if (!this.listening || !c || c.restoring || this.busy) {
      return;
    }
    const ids = this.pending.get(c) || new Set();
    for (const item of c.state.workspaces) {
      if ((!id || item.id == id) && item.mirror && this.peers(c, item.id).length) {
        ids.add(item.id);
      }
    }
    if (!ids.size) {
      return;
    }
    if (!this.pending.size) {
      Services.tm.dispatchToMainThread(() => this.flush());
    }
    this.pending.set(c, ids);
  },

  transaction(fn) {
    this.busy = true;
    try {
      return fn();
    } finally {
      this.busy = false;
    }
  },

  keys(c, id) {
    const nodes = new Map();
    for (const tab of c.members(id)) {
      let key = lazy.SessionStore.getCustomTabValue(tab, NODE_KEY);
      if (!key || nodes.has(key)) {
        key = newId();
        lazy.SessionStore.setCustomTabValue(tab, NODE_KEY, key);
      }
      nodes.set(key, tab);
    }
    return nodes;
  },

  remember(c, id, nodes) {
    if (!this.known.has(c)) {
      this.known.set(c, new Map());
    }
    this.known.get(c).set(id, nodes);
  },

  resume(c) {
    for (const item of c.state.workspaces) {
      const [peer] = this.peers(c, item.id);
      if (!peer || peer.restoring) {
        continue;
      }
      const id = item.id;
      const a = this.keys(c, id);
      const b = this.keys(peer, id);
      if (a.size != b.size || [...a].some(([key, tab]) =>
          !c.browser.LinkedTabs.getEntries(tab).includes(b.get(key)))) {
        // An older undo-window snapshot must never delete newer live tabs.
        item.id = newId();
        delete item.mirror;
        for (const tab of a.values()) {
          lazy.SessionStore.setCustomTabValue(tab, TAB_KEY, item.id);
        }
        for (const group of c.browser.tabGroups) {
          if (group.workspaceId == id) {
            group.workspaceId = item.id;
          }
        }
        if (c.state.active == id) {
          c.state.active = item.id;
        }
        if (c.state.fallback == id) {
          c.state.fallback = item.id;
        }
        c.save();
        this.refresh();
        continue;
      }
      this.remember(c, id, a);
      this.remember(peer, id, b);
      this.queue(peer, id);
    }
  },

  flush() {
    if (this.busy || !this.pending.size) {
      return;
    }
    const pending = [...this.pending];
    this.pending.clear();
    const treeEdits = this.pendingTree;
    this.pendingTree = new Map();
    const groupEdits = new Map();
    for (const [c, groups] of this.pendingGroups) {
      if (c.window.closed || !windows.has(c) || c.restoring) { continue; }
      for (const [key, values] of groups) {
        const merged = groupEdits.get(key) || {};
        for (const [field, update] of Object.entries(values)) {
          if (update.seq > (merged[field]?.seq || 0)) { merged[field] = update; }
        }
        groupEdits.set(key, merged);
      }
    }
    this.pendingGroups.clear();
    this.editSequence = 0;
    this.transaction(() => {
      // Snapshot departures in every dirty window before creating ANY aliases.
      // Otherwise projecting A can undo an independent close in B in this turn.
      const batches = [];
      const repair = new Map();
      const changes = new Map();
      const snapshots = new Map();
      for (const [c, ids] of pending) {
        if (c.window.closed || !windows.has(c) || c.restoring) {
          continue;
        }
        for (const id of ids) {
          const peers = this.peers(c, id);
          if (!peers.length || peers.some(p => p.restoring)) {
            continue;
          }
          const previous = this.known.get(c)?.get(id) || new Map();
          const current = this.keys(c, id);
          const left = [...previous].filter(([key, tab]) =>
            !current.has(key) && (tab.closing || !tab.isConnected || tab.pinned ||
              c.membership(tab) != id)
          );
          if (!current.size && left.length && !c.browser.tabs.some(t => !t.closing)) {
            continue;
          }
          // Capture edits by logical node before projecting any sibling view.
          // An independent TabOpen in a peer must not restore a stale parent.
          const token = c.item(id).mirror;
          const edits = changes.get(token) || new Map();
          changes.set(token, edits);
          const keys = new Map([...current].map(([key, tab]) => [tab, key]));
          const snapshot = snapshots.get(token) || { parents: new Map(), strip: new Set(), siblings: new Set() };
          snapshots.set(token, snapshot);
          const tree = lazy.TreeTabsService;
          const addSiblings = list => {
            for (const t of list) {
              if (keys.has(t)) { snapshot.siblings.add(keys.get(t)); }
            }
          };
          addSiblings(tree.getRootTabs(c.window));
          for (const [key, tab] of current) {
            snapshot.strip.add(key);
            if (!snapshot.parents.has(key)) {
              snapshot.parents.set(key, keys.get(tree.getParent(tab)) || null);
            }
            addSiblings(tree.getChildren(tab));
          }
          const updates = treeEdits.get(c);
          if (updates?.size) {
            // Store positions by neighbouring logical nodes. Raw positions
            // also count local tabs and differ between mirrored windows.
            const order = new Map();
            const location = (sequence, tab, getTabs) => {
              if (!order.has(sequence)) {
                const members = getTabs().filter(t => keys.has(t));
                order.set(sequence, new Map(members.map((member, i) => [member, {
                  previous: keys.get(members[i - 1]), next: keys.get(members[i + 1]),
                }])));
              }
              return order.get(sequence).get(tab);
            };
            for (const [tab, update] of updates) {
              const key = keys.get(tab);
              if (!key) {
                continue;
              }
              const merged = edits.get(key) || {};
              // First-dirtied window order says nothing about which of
              // two writes to a given property was the more recent one.
              if (update.parentAt > (merged.parentAt || 0)) {
                merged.parent = keys.get(update.parent) || null;
                merged.parentAt = update.parentAt;
              }
              if (update.stickyAt > (merged.stickyAt || 0)) {
                merged.sticky = update.sticky;
                merged.stickyAt = update.stickyAt;
              }
              if (update.colorAt > (merged.colorAt || 0)) {
                merged.color = update.color;
                merged.colorAt = update.colorAt;
              }
              if (update.stripAt > (merged.strip?.seq || 0)) {
                merged.strip = { seq: update.stripAt, ...location("strip", tab, () => [...keys.keys()]) };
              }
              if (update.siblingsAt > (merged.siblings?.seq || 0)) {
                const tree = lazy.TreeTabsService;
                const parent = tree.getParent(tab);
                const neighbors = location(parent || "roots", tab,
                  () => parent ? tree.getChildren(parent) : tree.getRootTabs(c.window));
                merged.siblings = { seq: update.siblingsAt, ...neighbors };
              }
              edits.set(key, merged);
            }
          }
          batches.push({ c, id, peers, left });
        }
      }
      // Every projection consumes the same result. Replaying a move on a
      // source changed by the preceding projection can rotate the order.
      for (const [token, snapshot] of snapshots) {
        const edits = changes.get(token);
        this.resolveParents(snapshot.parents, edits);
        for (const kind of ["strip", "siblings"]) {
          const order = this.applyMoves([...snapshot[kind]], edits, kind);
          snapshot[kind] = new Map(order.map((key, rank) => [key, rank]));
        }
      }
      for (const { id, peers, left } of batches) {
        for (const peer of peers) {
          const known = this.known.get(peer)?.get(id);
          for (const [key] of left) {
            const tab = known?.get(key);
            if (!tab?.isConnected || tab.closing || tab.pinned ||
                peer.membership(tab) != id ||
                lazy.SessionStore.getCustomTabValue(tab, NODE_KEY) != key) {
              continue;
            }
            try {
              lazy.TreeTabsService.withExplicitClose([tab], () => {
                peer.browser.removeTab(tab, {
                  animate: false, closeWindowWithLastTab: false,
                  skipSessionStore: true,
                });
              });
            } catch (error) {
              Cu.reportError(error);
            }
            if (tab.isConnected && !tab.closing) {
              repair.set(tab, { c: peer, id, peers: this.peers(peer, id) });
            }
          }
        }
      }
      for (const { c, id, peers } of [...repair.values(), ...batches]) {
        for (const peer of peers) {
          if (c.window.closed || peer.window.closed || !peer.item(id) || !c.item(id)) {
            continue;
          }
          try {
            const token = c.item(id).mirror;
            this.project(c, peer, id, changes.get(token), snapshots.get(token), groupEdits);
          } catch (error) {
            Cu.reportError(error);
          }
        }
      }
    });
  },

  resolveParents(parents, edits) {
    // Individually legal attachments can form a cycle in the merged
    // forest. Keep the latest intent and clear the oldest competing edge
    // before asking any tree service to attach a child.
    for (const [key, edit] of edits) {
      if ("parent" in edit) { parents.set(key, edit.parent); }
    }
    const done = new Set();
    for (const origin of parents.keys()) {
      if (done.has(origin)) { continue; }
      const path = new Map();
      let key = origin;
      while (key && parents.has(key) && !done.has(key)) {
        if (path.has(key)) {
          const cycle = [...path.keys()].slice(path.get(key));
          const candidates = cycle.filter(node => edits.get(node)?.parentAt);
          const drop = candidates.length
            ? candidates.reduce((a, b) => edits.get(a).parentAt < edits.get(b).parentAt ? a : b)
            : cycle.slice().sort()[0];
          parents.set(drop, null);
          edits.set(drop, { ...edits.get(drop), parent: null });
          break;
        }
        path.set(key, path.size);
        key = parents.get(key);
      }
      for (const node of path.keys()) { done.add(node); }
    }
  },

  applyMoves(tabs, positions, kind) {
    if (!positions?.size || tabs.length < 2) {
      return tabs;
    }
    const moves = tabs.filter(t => positions.get(t)?.[kind]);
    moves.sort((a, b) => positions.get(a)[kind].seq - positions.get(b)[kind].seq);
    for (const tab of moves) {
      const { next, previous } = positions.get(tab)[kind];
      const index = tabs.indexOf(tab);
      const anchor = tabs.includes(next) ? next : tabs.includes(previous) ? previous : null;
      if (!anchor || anchor == tab) {
        continue;
      }
      tabs.splice(index, 1);
      tabs.splice(tabs.indexOf(anchor) + (anchor == next ? 0 : 1), 0, tab);
    }
    return tabs;
  },

  orderSiblings(source, target, map, positions) {
    // Tree-only reorders can leave the physical tab strip untouched. Keep
    // unrelated siblings in their own slots, including inactive workspaces.
    const tree = lazy.TreeTabsService;
    const entries = new Set(map.values());
    const order = (from, to) => {
      const expected = positions.size
        ? to.filter(tab => entries.has(tab)).sort((a, b) => positions.get(a).siblings - positions.get(b).siblings)
        : from.map(t => map.get(t)).filter(Boolean);
      let i = 0;
      const desired = to.map(t => entries.has(t) ? expected[i++] : t);
      if (i != expected.length) {
        return;
      }
      for (let n = 0; n < desired.length; n++) {
        const tab = desired[n];
        if (to[n] != tab) {
          const old = to.indexOf(tab, n + 1);
          if (old < 0) {
            return;
          }
          tree.moveTabSubtree(tab, n);
          to.splice(old, 1);
          to.splice(n, 0, tab);
        }
      }
    };
    order(tree.getRootTabs(source.window), tree.getRootTabs(target.window));
    for (const [tab, other] of map) {
      const children = tree.getChildren(tab);
      if (children.length > 1 || (positions.size && tree.getChildren(other).length > 1)) {
        order(children, tree.getChildren(other));
      }
    }
  },

  project(source, target, id, edits = null, snapshot = null, groupEdits = null) {
    const from = this.keys(source, id);
    const to = this.keys(target, id);
    const map = new Map();
    const overrides = new Map();
    const browser = target.browser;
    const tree = lazy.TreeTabsService;
    const selection = browser.selectedTab;
    const added = new Set();
    target.pendingWorkspace = id;
    try {
      lazy.TreeTabsUI.withFinalTreeRender(target.window, () => {
        for (const [key, tab] of from) {
          let other = to.get(key);
          if (other && !browser.LinkedTabs.getEntries(tab).includes(other)) {
            throw new Error("Workspace entries no longer share a page");
          }
          if (!other) {
            other = browser.LinkedTabs.copy(tab, {
              targetWindow: target.window,
              tabIndex: browser.tabs.length,
            });
            if (!other) {
              throw new Error("Unable to create a linked workspace entry");
            }
            lazy.SessionStore.setCustomTabValue(other, TAB_KEY, id);
            lazy.SessionStore.setCustomTabValue(other, NODE_KEY, key);
            const projectedBy = lazy.SessionStore.getCustomTabValue(
              tab,
              QUERY_PROJECTED_KEY
            );
            if (projectedBy) {
              const sourceWsId = source.membership(tab);
              const targetProjectedBy =
                projectedBy == sourceWsId ? id : projectedBy;
              lazy.SessionStore.setCustomTabValue(
                other,
                QUERY_PROJECTED_KEY,
                targetProjectedBy
              );
              other.setAttribute?.(QUERY_PROJECTED_ATTR, targetProjectedBy);
            }
            to.set(key, other);
            added.add(tab);
            if (tab.hasAttribute("waterfox-custom-title")) {
              other.setAttribute("waterfox-custom-title", tab.getAttribute("waterfox-custom-title"));
              browser.setTabTitle(other);
              browser._tabAttrModified(other, ["waterfox-custom-title"]);
            }
          }
          map.set(tab, other);
          if (edits?.has(key)) {
            overrides.set(tab, edits.get(key));
          }
        }
        const positions = new Map();
        if (snapshot) {
          for (const [key, tab] of from) {
            positions.set(map.get(tab), {
              strip: snapshot.strip.get(key) ?? Infinity,
              siblings: snapshot.siblings.get(key) ?? Infinity,
            });
          }
        }
        this.layout(source, target, id, map, positions, groupEdits);
        const parents = new Map();
        for (const [tab, other] of map) {
          const override = overrides.get(tab);
          const parent = override && "parent" in override
            ? to.get(override.parent) : map.get(tree.getParent(tab));
          if (override?.parent && !parent) {
            continue;
          }
          parents.set(other, parent);
          if ((tree.getParent(other) || null) != (parent || null)) {
            tree.detachTab(other);
          }
        }
        for (const [tab, other] of map) {
          const parent = parents.get(other);
          if (parent && tree.getParent(other) != parent &&
              !tree.attachTab(other, parent, { suppressAutoExpand: true })) {
            throw new Error("Workspace parent could not be restored");
          }
          tree.setSticky(other, overrides.get(tab)?.sticky ?? tree.isSticky(tab));
          if (
            typeof tree.setTabColor === "function" &&
            typeof tree.getTabColor === "function"
          ) {
            const override = overrides.get(tab);
            const desiredColor =
              override && "color" in override
                ? override.color
                : tree.getTabColor(tab);
            tree.setTabColor(other, desiredColor);
          }
        }
        this.orderSiblings(source, target, map, positions);
        for (const tab of added) {
          if (tree.isCollapsed(tab)) {
            tree.collapseSubtree(map.get(tab));
          }
        }
        if (selection?.isConnected && !selection.closing && !selection.hidden &&
            browser.selectedTab != selection) {
          browser.selectedTab = selection;
        }
      });
      // A new window can still be waiting for its initial SessionStore
      // callback. Save the new tree edges now if there is no older tree
      // to restore. The store still rejects writes during native restore.
      for (const [c, nodes] of [[source, from], [target, to]]) {
        const store = c.browser.TreeTabsStore;
        if (store.isRestorePending(c.window) && !store.loadWindowStructure(c.window)) {
          const options = { force: true, siblingHints: new Map() };
          for (const t of nodes.values()) {
            store.saveTabState(t, options);
          }
        }
      }
      this.remember(source, id, from);
      this.remember(target, id, to);
      networkGuard.refresh();
    } finally {
      target.pendingWorkspace = null;
      target.apply();
    }
    return map;
  },

  layout(source, target, id, map, positions, groupEdits) {
    const gb = target.browser;
    const desired = [...map.values()];
    if (positions.size) { desired.sort((a, b) => positions.get(a).strip - positions.get(b).strip); }
    const wanted = new Set(desired);
    const groupMap = new Map();
    const groups = new Set();
    for (const [tab, other] of map) {
      if (tab.group) {
        groups.add(tab.group);
      }
      if (other.splitview &&
          (!tab.splitview || tab.splitview.tabs.some((part, i) =>
            map.get(part) != other.splitview.tabs[i]))) {
        other.splitview.unsplitTabs("menu_separate");
      }
    }
    for (const [tab, other] of map) {
      if (tab.splitview && !other.splitview) {
        const parts = tab.splitview.tabs.map(part => map.get(part));
        if (parts.some(t => !t) || !gb.addTabSplitView(parts, { insertBefore: other.group || other })) {
          throw new Error("Incomplete workspace split");
        }
      }
    }
    for (const group of groups) {
      if (group.parentGroup && group.parentGroup.workspaceId == id) {
        groups.add(group.parentGroup);
      }
    }
    const used = new Set();
    for (const group of groups) {
      const sample = group.tabs.map(t => map.get(t)).find(t => t?.group && !used.has(t.group));
      const key = this.groupKeys.get(group);
      const existing = key && gb.tabGroups.find(g => this.groupKeys.get(g) == key);
      const peer = existing || (sample && !this.groupKeys.has(sample.group) && sample.group);
      if (peer && !used.has(peer) && peer.tabs.every(tab => wanted.has(tab))) {
        groupMap.set(group, peer);
        used.add(peer);
      }
    }
    for (const [tab, other] of map) {
      if (other.group && other.group != groupMap.get(tab.group)) {
        if (other.splitview) {
          gb.ungroupSplitView(other.splitview);
        } else {
          gb.ungroupTab(other);
        }
      }
    }
    const ensure = group => {
      let peer = groupMap.get(group);
      const tabs = group.tabs.map(t => map.get(t)).filter(Boolean);
      const rows = [...new Set(tabs.map(t => t.splitview || t))];
      if (!peer?.isConnected) {
        const children = rows.length ? [] : group.childGroups.filter(g => groups.has(g)).map(ensure);
        peer = gb.addTabGroup(rows, {
          label: group.label, color: group.color, workspaceId: id,
          noncontiguous: group.noncontiguous,
          insertBefore: rows[0] || children[0], childGroups: children,
        });
        if (!peer) {
          throw new Error("Workspace group could not be represented");
        }
        groupMap.set(group, peer);
      } else {
        const added = tabs.filter(t => t.group != peer);
        if (added.length) {
          peer.addTabs([...new Set(added.map(t => t.splitview || t))]);
        }
      }
      const key = this.groupKeys.get(group) || newId();
      this.groupKeys.set(group, key);
      this.groupKeys.set(peer, key);
      const updates = groupEdits?.get(key);
      for (const [prop, fallback] of Object.entries(this.groupFields(group))) {
        const value = updates?.[prop] ? updates[prop].value : fallback;
        if (JSON.stringify(peer[prop]) !== JSON.stringify(value)) {
          peer[prop] = Array.isArray(value) ? [...value] : value;
        }
      }
      this.groupState.set(group, this.groupFields(group));
      this.groupState.set(peer, this.groupFields(peer));
      return peer;
    };
    for (const group of groups) {
      ensure(group);
    }
    for (const [group, peer] of groupMap) {
      peer.parentGroupId = groupMap.get(group.parentGroup)?.id || null;
      const owner = map.get(group.parentTab);
      peer.parentTabId = owner ? gb.TreeTabsStore.getTabGuid(owner, { create: true }) : null;
    }
    const order = gb.tabs.filter(tab => wanted.has(tab));
    for (let i = 0; i < desired.length; i++) {
      if (order[i] == desired[i]) {
        continue;
      }
      const entry = desired[i];
      const wrapper = entry.group && !entry.group.noncontiguous &&
        entry.group != order[i]?.group ? entry.group : entry.splitview || entry;
      gb.moveTabTo(wrapper, {
        tabIndex: order[i]._tPos,
        forceUngrouped: !entry.group,
      });
      order.splice(0, order.length, ...gb.tabs.filter(tab => wanted.has(tab)));
    }
  },

  release(c, peer, id) {
    const members = c.members(id);
    const other = new Set(peer.members(id));
    const links = c.browser.LinkedTabs;
    const survives = tab => links.getEntries(tab).some(entry =>
      other.has(entry) && lazy.SessionStore.getCustomTabValue(tab, NODE_KEY) ==
        lazy.SessionStore.getCustomTabValue(entry, NODE_KEY)
    );
    if (members.some(t => !survives(t))) {
      return false;
    }
    const wasActive = c.state.active == id;
    const selected = c.browser.selectedTab;
    const selectedKey = lazy.SessionStore.getCustomTabValue(selected, NODE_KEY);
    let next = c.state.workspaces.find(w => w.id != id);
    const temporary = !next;
    if (temporary) {
      next = { id: newId(), name: "" };
      c.state.workspaces.push(next);
    }
    if (wasActive) {
      c.switchTo(next.id);
    }
    const spare = temporary && c.browser.selectedTab;
    lazy.TreeTabsUI.withFinalTreeRender(c.window, () =>
      lazy.TreeTabsService.withExplicitClose(members, () => {
        for (const tab of members.reverse()) {
          if (tab.isConnected && !tab.closing && survives(tab)) {
            c.browser.removeTab(tab, { animate: false, skipSessionStore: true });
          }
        }
      })
    );
    if (c.members(id).length) {
      this.project(peer, c, id);
      if (wasActive) {
        c.switchTo(id, this.known.get(c)?.get(id)?.get(selectedKey));
        if (selected.pinned && selected.isConnected) {
          c.browser.selectedTab = selected;
        }
      }
      if (spare && c.members(next.id).length == 1 &&
          c.members(next.id)[0] == spare && isTrivialBlankTab(c.window, spare)) {
        c.browser.removeTab(spare, { animate: false, skipSessionStore: true });
        if (spare.closing || !spare.isConnected) {
          c.state.workspaces = c.state.workspaces.filter(w => w != next);
          c.save();
        }
      }
      return false;
    }
    c.state.workspaces = c.state.workspaces.filter(w => w.id != id);
    if (c.state.fallback == id) {
      c.state.fallback = next.id;
    }
    c.lastSelected.delete(id);
    this.known.get(c)?.delete(id);
    c.save();
    networkGuard.refresh();
    c.apply();
    return true;
  },
};


function parseState(raw) {
  try {
    const state = JSON.parse(raw);
    if (state && Array.isArray(state.workspaces) && state.workspaces.length > 0) {
      const seenIds = new Set();
      const workspaces = [];
      for (const item of state.workspaces) {
        if (workspaces.length >= MAX_WORKSPACES) {
          break;
        }
        if (
          !item ||
          typeof item.id != "string" ||
          item.id.length === 0 ||
          item.id.length > MAX_WORKSPACE_ID_LENGTH ||
          typeof item.name != "string" ||
          seenIds.has(item.id)
        ) {
          continue;
        }
        seenIds.add(item.id);
        const normalized = {
          ...item,
          id: item.id,
          name: item.name.slice(0, MAX_WORKSPACE_NAME_LENGTH),
        };
        if (item.muted) {
          normalized.muted = true;
        } else {
          delete normalized.muted;
        }
        if (item.offline) {
          normalized.offline = true;
        } else {
          delete normalized.offline;
        }
        const normalizedQuery = normalizeWorkspaceQuery(item.query);
        if (normalizedQuery) {
          normalized.query = normalizedQuery;
        } else {
          delete normalized.query;
        }
        workspaces.push(normalized);
      }
      if (workspaces.length > 0) {
        const active =
          typeof state.active == "string" && seenIds.has(state.active)
            ? state.active
            : workspaces[0].id;
        return {
          ...state,
          active,
          workspaces,
        };
      }
    }
  } catch (error) {}
  return {
    active: "default",
    workspaces: [{ id: "default", name: "" }],
  };
}

function isTrivialBlankTab(window, tab) {
  if (isSeparatorTab(tab, window?.gBrowser)) {
    return false;
  }
  const contentTab =
    tab?.documentGlobal?.gBrowser?.LinkedTabs?.getOwner?.(tab) || tab;
  const spec = contentTab?.linkedBrowser?.currentURI?.spec || "";
  return !spec || Boolean(window?.isBlankPageURL?.(spec));
}

export class WorkspaceController {
  constructor(window) {
    this.window = window;
    this.browser = window.gBrowser;
    this.box = window.document.getElementById("vertical-tabs");
    this.state = parseState(
      lazy.SessionStore.getCustomWindowValue(window, WINDOW_KEY)
    );
    this.restoring = false;
    this.applying = false;
    this.pendingWorkspace = null;
    this.lastSelected = new Map();
    this.creating = false;
    this.row = null;
    this.tabs = null;
    this.addButton = null;
    this.countTimer = null;
    this._lastRenderedActive = null;
    this._draggingWorkspaceId = null;
    this._closingWorkspaceId = null;
    this._dismissedQueryTargets = new Map();
    this._closingLinkedPeers = new WeakMap();
    this._destroyed = false;
    this._pendingProjectedReaps = new Map();
    this._projectedReapMicrotaskQueued = false;
    this._projectedReapInTimer = false;
    this._projectedReapRetries = 0;
    this.projectedReapTimer = null;
    this._onTabCloseCapture = event => {
      const closedTab = event?.target;
      const links = this.browser?.LinkedTabs || lazy.LinkedTabs;
      if (!closedTab || !links?.getEntries) {
        return;
      }
      const peers = (links.getEntries(closedTab) || []).filter(
        entry => entry && entry !== closedTab && entry.isConnected && !entry.closing
      );
      if (peers.length) {
        this._closingLinkedPeers.set(closedTab, peers);
      }
      if (
        !this._syncingQuery &&
        !this._closingWorkspaceId &&
        !this.restoring &&
        !views.busy
      ) {
        const projectedWorkspaceId =
          lazy.SessionStore?.getCustomTabValue?.(
            closedTab,
            QUERY_PROJECTED_KEY
          ) ||
          closedTab.getAttribute?.(QUERY_PROJECTED_ATTR) ||
          "";
        if (projectedWorkspaceId) {
          for (const peer of peers) {
            if (!isQueryProjectedTab(peer)) {
              this.dismissTabFromQueryWorkspace(projectedWorkspaceId, peer);
            }
          }
        } else if (peers.length) {
          const nonProjectedSurvivors = peers.filter(
            peer => !isQueryProjectedTab(peer)
          );
          const projectedMirrors = peers.filter(peer =>
            isQueryProjectedTab(peer)
          );
          if (!nonProjectedSurvivors.length && projectedMirrors.length) {
            for (const mirror of projectedMirrors) {
              if (mirror.isConnected && !mirror.closing) {
                const mirrorCtrl = controllers.get(mirror.documentGlobal);
                const prevMirrorSync = mirrorCtrl
                  ? mirrorCtrl._syncingQuery
                  : false;
                if (mirrorCtrl) {
                  mirrorCtrl._syncingQuery = true;
                }
                try {
                  mirror.documentGlobal?.gBrowser?.removeTab?.(mirror, {
                    animate: false,
                    skipSessionStore: true,
                    skipPermitUnload: true,
                    closeWindowWithLastTab: false,
                  });
                } finally {
                  if (mirrorCtrl) {
                    mirrorCtrl._syncingQuery = prevMirrorSync;
                  }
                }
              }
            }
          }
        }
      }
    };
    this.enabled = false;
    this.restoreIdentities();
    windows.add(this);
    this.init();
    views.refresh();
    views.resume(this);
  }

  item(id) {
    return this.state.workspaces.find(item => item.id == id);
  }

  members(id) {
    return this.browser.tabs.filter(tab =>
      !tab.pinned && !tab.closing && this.membership(tab) == id
    );
  }

  label(item) {
    const key = views.shorthand.get(item.id) || item.id;
    return item.name && !item.legacyNumber ? key + " · " + item.name : key;
  }

  restoreIdentities() {
    const remap = new Map();
    const seen = new Set(this.state.workspaces.map(item => item.id));
    for (const item of this.state.workspaces) {
      if (!this.state.identityVersion && /^Workspace [1-9][0-9]*$/.test(item.name)) {
        item.legacyNumber = true;
      }
      const collision = [...windows].some(other => {
        if (other == this) {
          return false;
        }
        const old = other.item(item.id);
        return old && !(item.mirror && old.mirror == item.mirror && compatible(this, other));
      });
      if (item.id == "default" || collision) {
        const old = item.id;
        do {
          item.id = newId();
        } while (seen.has(item.id));
        seen.add(item.id);
        remap.set(old, item.id);
        if (old == "default") {
          this.state.fallback = item.id;
        }
        delete item.mirror;
      }
    }
    const translate = id => remap.get(id) || id;
    this.state.identityVersion = 1;
    this.state.active = translate(this.state.active);
    this.state.fallback = translate(this.state.fallback) || this.state.workspaces[0].id;
    const fallback = this.fallbackWorkspaceId();
    for (const tab of this.browser.tabs) {
      if (tab.pinned || tab.closing) {
        continue;
      }
      const raw = lazy.SessionStore.getCustomTabValue(tab, TAB_KEY);
      const id = raw ? translate(raw) : fallback;
      if (id != raw) {
        lazy.SessionStore.setCustomTabValue(tab, TAB_KEY, id);
      }
    }
    for (const group of this.browser.tabGroups || []) {
      if (remap.has(group.workspaceId)) {
        group.workspaceId = translate(group.workspaceId);
      }
    }
    this.save();
  }

  windowMenus(popup, item) {
    const doc = this.window.document;
    for (const mirror of [false, true]) {
      const menu = doc.createXULElement("menu");
      doc.l10n.setAttributes(menu, mirror
        ? "waterfox-tree-workspace-mirror-window"
        : "waterfox-tree-workspace-move-window");
      const list = doc.createXULElement("menupopup");
      const command = target => {
        const button = doc.createXULElement("menuitem");
        if (target) {
          const winId = target.window.browsingContext.id;
          button.setAttribute("label", target.window.document.title + " · #" + winId);
          button.disabled = !!target.item(item.id) ||
            target.state.workspaces.length >= MAX_WORKSPACES;
        } else {
          doc.l10n.setAttributes(button, "waterfox-tree-workspace-new-window");
        }
        button.addEventListener("command", async () => {
          try {
            const dest = target?.window ?? this.window.OpenBrowserWindow({
              private: lazy.PrivateBrowsingUtils.isWindowPrivate(this.window),
            });
            if (!target && !controllers.has(dest)) {
              await new Promise(resolve => openingWindows.set(dest, resolve));
            }
            if (this.item(item.id) == item &&
                this.transfer(item.id, dest, { mirror, newWindow: !target })) {
              return;
            }
          } catch (error) {
            Cu.reportError(error);
          }
          if (!this.window.closed) {
            Services.prompt.alert(this.window, "Waterfox",
              await doc.l10n.formatValue("waterfox-tree-workspace-unavailable"));
          }
        });
        list.append(button);
      };
      command(null);
      for (const target of windows) {
        if (target !== this && target.enabled && compatible(this, target)) {
          command(target);
        }
      }
      menu.append(list);
      popup.append(menu);
    }
  }

  transfer(id, dest, { mirror = false, newWindow = false } = {}) {
    const target = controllers.get(dest);
    const item = this.item(id);
    if (!item || !target || this == target || !compatible(this, target) ||
        !this.enabled || !target.enabled || this.restoring || target.restoring ||
        target.item(id) || target.state.workspaces.length >= MAX_WORKSPACES ||
        views.busy || this.creating || target.creating) {
      return false;
    }
    views.flush();
    const initial = newWindow && target.browser.tabs.length == 1 &&
      target.state.workspaces.length == 1 && target.browser.selectedTab;
    const blankId = target.state.active;
    const selected = this.lastSelected.get(id) || this.browser.selectedTab;
    return views.transaction(() => {
      const oldToken = item.mirror;
      item.mirror ||= newId();
      target.state.workspaces.push({ ...item });
      let map;
      try {
        map = views.project(this, target, id);
      } catch (error) {
        Cu.reportError(error);
        const rolledBack = views.release(target, this, id);
        if (rolledBack) {
          item.mirror = oldToken;
        }
        this.save();
        target.save();
        views.refresh();
        return false;
      }
      this.save();
      target.save();
      const isSelectableTarget = candidate =>
        Boolean(
          candidate &&
            !candidate.closing &&
            (!candidate.hidden || target.ownsHidden(candidate)) &&
            !isSeparatorTab(candidate, target.browser)
        );
      const inactive = mirror && [...map].find(([tab, copy]) => {
        const owner = this.browser.LinkedTabs.getOwner(tab);
        return !tab.selected && !owner.selected && !tab.hidden &&
          !isSeparatorTab(tab, this.browser) && isSelectableTarget(copy) &&
          !!owner.linkedPanel && !owner.hasAttribute("pending");
      });
      const selectedMapped = map.get(selected);
      const preferred =
        inactive?.[1] ||
        (isSelectableTarget(selectedMapped) ? selectedMapped : null) ||
        [...map.values()].find(isSelectableTarget) ||
        null;
      if (preferred) {
        target.switchTo(id, preferred);
      } else {
        target.apply();
      }
      if (initial && preferred && !initial.pinned && !initial.group &&
          !initial.closing && initial.isConnected && isTrivialBlankTab(dest, initial) &&
          !initial.linkedBrowser.webProgress?.isLoadingDocument &&
          target.members(blankId).length == 1 && target.membership(initial) == blankId) {
        target.browser.removeTab(initial, { animate: false, skipSessionStore: true });
        if (!initial.isConnected || initial.closing) {
          target.state.workspaces = target.state.workspaces.filter(w => w.id != blankId);
          target.state.fallback = id;
          target.save();
        }
      }
      const ok = mirror || views.release(this, target, id);
      views.refresh();
      return ok;
    });
  }

  detachView(id) {
    views.flush();
    const [peer] = views.peers(this, id);
    if (!peer || views.busy || this.restoring || peer.restoring) {
      return false;
    }
    return views.transaction(() => {
      const ok = views.release(this, peer, id);
      views.refresh();
      return ok;
    });
  }


  init() {
    const container = this.browser.tabContainer;
    for (const type of [
      ...viewEvents,
      "TabOpen",
      "TabBrowserInserted",
      "TabBrowserDiscarded",
      "TabClose",
      "TabSelect",
      "TabPinned",
      "TabUnpinned",
      "TabGrouped",
      "TabUngrouped",
      "TabAttrModified",
      "SSTabRestored",
    ]) {
      container.addEventListener(type, this);
    }
    container.addEventListener("TabClose", this._onTabCloseCapture, true);
    this.window.addEventListener("SSWindowRestoring", this, true);
    this.window.addEventListener("SSWindowRestored", this, true);
    this.window.addEventListener("keydown", this, true);
    this.window.addEventListener("unload", this, { once: true });
    this.orientationObserver = new this.window.MutationObserver(() =>
      this.refresh()
    );
    this.orientationObserver.observe(container, {
      attributes: true,
      attributeFilter: ["orient"],
    });
    Services.prefs.addObserver(PREF_ENABLED, this);
    networkGuard.refresh();
    this.enforceAllWorkspacePolicies();
    this.refresh();
  }

  destroy() {
    this._destroyed = true;
    this._pendingProjectedReaps.clear();
    this._projectedReapMicrotaskQueued = false;
    this._projectedReapRetries = 0;
    if (this.projectedReapTimer) {
      this.window.clearTimeout(this.projectedReapTimer);
      this.projectedReapTimer = null;
    }
    if (this.applyTimer) {
      this.window.clearTimeout(this.applyTimer);
      this.applyTimer = null;
    }
    if (this.countTimer) {
      this.window.clearTimeout(this.countTimer);
      this.countTimer = null;
    }
    if (this.querySyncTimer) {
      this.window.clearTimeout(this.querySyncTimer);
      this.querySyncTimer = null;
    }
    const container = this.browser.tabContainer;
    for (const type of [
      ...viewEvents,
      "TabOpen",
      "TabBrowserInserted",
      "TabBrowserDiscarded",
      "TabClose",
      "TabSelect",
      "TabPinned",
      "TabUnpinned",
      "TabGrouped",
      "TabUngrouped",
      "TabAttrModified",
      "SSTabRestored",
    ]) {
      container.removeEventListener(type, this);
    }
    container.removeEventListener("TabClose", this._onTabCloseCapture, true);
    this.window.removeEventListener("SSWindowRestoring", this, true);
    this.window.removeEventListener("SSWindowRestored", this, true);
    this.window.removeEventListener("keydown", this, true);
    Services.prefs.removeObserver(PREF_ENABLED, this);
    this.orientationObserver.disconnect();
    controllers.delete(this.window);
    windows.delete(this);
    views.remove(this);
    views.refresh();
    networkGuard.refresh();
  }

  enforceAllWorkspacePolicies() {
    for (const tab of this.browser.tabs) {
      if (tab.pinned || tab.closing) {
        continue;
      }
      const ws = this.item(this.membership(tab));
      if (ws?.muted) {
        applyTabMute(tab);
      }
      if (ws?.offline) {
        networkGuard.applyTabOffline(tab);
      }
    }
  }

  observe(_subject, topic) {
    if (topic == "nsPref:changed") {
      this.refresh();
    }
  }

  fallbackWorkspaceId() {
    return (
      this.state.workspaces.find(item => item.id == this.state.fallback)?.id ||
      this.state.workspaces[0]?.id ||
      "default"
    );
  }

  handleEvent(event) {
    switch (event.type) {
      case "SSWindowRestoring":
        this.restoring = true;
        break;
      case "SSWindowRestored":
        this.restoring = false;
        this.state = parseState(
          lazy.SessionStore.getCustomWindowValue(this.window, WINDOW_KEY)
        );
        this.restoreIdentities();
        this.lastSelected.clear();
        views.refresh();
        views.resume(this);
        networkGuard.refresh();
        this.enforceAllWorkspacePolicies();
        this._lastRenderedActive = null;
        if (
          !this.browser.tabs.some(
            tab =>
              isSelectableWorkspaceTab(tab, this.browser) &&
              (!tab.hidden || this.ownsHidden(tab)) &&
              this.membership(tab) == this.state.active
          )
        ) {
          const fallbackTab =
            (isSelectableWorkspaceTab(this.browser.selectedTab, this.browser) &&
            (!this.browser.selectedTab.hidden ||
              this.ownsHidden(this.browser.selectedTab))
              ? this.browser.selectedTab
              : null) ||
            this.browser.tabs.find(
              tab =>
                isSelectableWorkspaceTab(tab, this.browser) &&
                (!tab.hidden || this.ownsHidden(tab))
            ) ||
            this.browser.selectedTab;
          if (fallbackTab) {
            this.state.active = this.membership(fallbackTab);
            this.save();
          }
        }
        this.apply();
        break;
      case "keydown":
        this.handleKeyDown(event);
        break;
      case "TabOpen": {
        const tab = event.target;
        if (!this.restoring && !tab.pinned) {
          let id =
            lazy.SessionStore.getCustomTabValue(tab, TAB_KEY) ||
            event.detail?.restoredWorkspaceId ||
            null;
          if (!id || !this.state.workspaces.some(item => item.id == id)) {
            const opener = tab.openerTab || this.browser.selectedTab;
            id = this.pendingWorkspace || this.membership(opener);
            lazy.SessionStore.setCustomTabValue(tab, TAB_KEY, id);
          }
          const ws = this.item(id);
          if (ws?.muted) {
            applyTabMute(tab);
          }
          if (ws?.offline) {
            networkGuard.applyTabOffline(tab, { stopOnOffline: true });
          }
          if (
            this.enabled &&
            !this.applying &&
            id == this.state.active &&
            !tab.hidden &&
            !tab.group
          ) {
            this.scheduleCountUpdate();
          } else {
            this.scheduleApply();
          }
        }
        break;
      }
      case "TabSelect": {
        const selectedTab = event.target;
        const previousTab = event.detail?.previousTab || this._lastSelectedTab || null;
        this._lastSelectedTab = selectedTab;
        if (
          previousTab &&
          previousTab !== selectedTab &&
          previousTab.isConnected &&
          !previousTab.closing &&
          !this.restoring &&
          !this._syncingQuery
        ) {
          const projectedBy =
            lazy.SessionStore.getCustomTabValue(
              previousTab,
              QUERY_PROJECTED_KEY
            ) ||
            previousTab.getAttribute?.(QUERY_PROJECTED_ATTR) ||
            "";
          if (
            projectedBy &&
            !this._shouldKeepProjectedTab(previousTab, projectedBy)
          ) {
            this._reapDeselectedProjectedTab(previousTab, projectedBy);
          }
        }
        if (this.enabled && !this.applying && !this.restoring) {
          const id = this.membership(selectedTab);
          if (!selectedTab.pinned && !isSeparatorTab(selectedTab, this.browser)) {
            this.lastSelected.set(id, selectedTab);
          }
          if (id != this.state.active) {
            this.state.active = id;
            this.save();
            this.apply();
          }
        }
        break;
      }
      case "TabClose": {
        const closedTab = event.target;
        const stashedPeers = this._closingLinkedPeers.get(closedTab) || [];
        this._closingLinkedPeers.delete(closedTab);
        this.refreshLinkedPeers([closedTab], stashedPeers);
        for (const [id, tab] of this.lastSelected) {
          if (tab == closedTab) {
            this.lastSelected.delete(id);
          }
        }
        if (!this.restoring) {
          if (
            this.enabled &&
            !this.applying &&
            (closedTab.pinned ||
              closedTab.hidden ||
              this.browser.tabs.some(
                tab =>
                  tab != closedTab &&
                  !tab.pinned &&
                  !tab.closing &&
                  !tab.hidden &&
                  !isSeparatorTab(tab, this.browser)
              ))
          ) {
            this.scheduleCountUpdate();
          } else {
            this.scheduleApply();
          }
        }
        break;
      }
      case "TabBrowserInserted": {
        const tab = event.target;
        if (tab && !tab.pinned && !tab.closing) {
          applyTabMute(tab);
          networkGuard.applyTabOffline(tab);
        }
        break;
      }
      case "TabBrowserDiscarded":
        if (!this.restoring && !this._syncingQuery && this.hasQueryWorkspaces()) {
          this.scheduleQuerySync();
        }
        break;
      case "TabPinned":
      case "TabUnpinned":
        applyTabMute(event.target);
        networkGuard.applyTabOffline(event.target);
        if (!this.restoring) {
          this.scheduleApply();
        }
        break;
      case "TabUngrouped":
        if (!this.restoring) {
          this.scheduleApply();
        }
        break;
      case "TabAttrModified": {
        if (!this.restoring && !this._syncingQuery && this.hasQueryWorkspaces()) {
          const changed = event.detail?.changed || [];
          if (
            changed.includes("label") ||
            changed.includes("soundplaying") ||
            changed.includes("waterfox-custom-title") ||
            changed.includes("pending") ||
            changed.includes("busy")
          ) {
            this.scheduleQuerySync();
          }
        }
        break;
      }
      case "SSTabRestored":
        applyTabMute(event.target);
        networkGuard.applyTabOffline(event.target);
        if (!this.restoring) {
          this.scheduleApply();
          this.scheduleQuerySync();
        }
        break;
      case "TabGrouped":
        if (!this.restoring) {
          const group = event.target.group;
          const owner = group?.tabs.includes(this.browser.selectedTab)
            ? this.browser.selectedTab
            : group?.tabs[0];
          this.normalizeGroup(group, this.membership(owner));
          this.scheduleApply();
        }
        break;
      case "unload":
        this.destroy();
        break;
    }
    // Only structural events can publish a view. A title/paint update from a
    // stale peer must never win over a pending edit in another window.
    if (["TabOpen", "TabClose", "TabMove"].includes(event.type)) {
      if (event.type == "TabClose" && event.detail?.adoptedBy) {
        // SessionStore may already have moved TAB_CUSTOM_VALUES off the closing
        // tab during TabOpen in the adopting window, causing membership() to
        // fall back to default instead of the tab's prior mirrored workspace.
        views.queue(this);
      } else {
        const id = this.membership(event.target);
        views.queue(this, id);
        if (event.type == "TabMove") {
          views.noteEdit(this, id, event.target, event.type);
        }
      }
    } else if (event.type == "TabGroupUpdate") {
      views.queue(this, event.target?.workspaceId || null);
      views.noteGroup(this, event.target);
    } else if (viewEvents.includes(event.type) ||
        ["TabPinned", "TabUnpinned", "TabGrouped", "TabUngrouped", "SSTabRestored"].includes(event.type)) {
      views.queue(this);
    }
    if (!["TabSelect", "unload", "keydown", "TabBrowserInserted"].includes(event.type)) {
      if (
        !this.restoring &&
        !this._syncingQuery &&
        event.type !== "TabAttrModified" &&
        this.hasQueryWorkspaces()
      ) {
        this.scheduleQuerySync();
      }
    }
  }

  refreshLinkedPeers(closedTabs, extraPeers = []) {
    const links = this.browser?.LinkedTabs || lazy.LinkedTabs;
    const closedSet = new Set(closedTabs);
    const seen = new Set();
    const visit = peer => {
      if (
        !peer ||
        closedSet.has(peer) ||
        !peer.isConnected ||
        peer.closing ||
        seen.has(peer)
      ) {
        return;
      }
      seen.add(peer);
      applyTabMute(peer);
      networkGuard.applyTabOffline(peer);
    };
    for (const peer of extraPeers || []) {
      visit(peer);
    }
    if (!links?.getEntries) {
      return;
    }
    for (const tab of closedSet) {
      if (!tab) {
        continue;
      }
      for (const peer of links.getEntries(tab) || []) {
        visit(peer);
      }
    }
  }

  hasQueryWorkspaces() {
    return this.state.workspaces.some(item => Boolean(item.query));
  }

  scheduleQuerySync() {
    if (this.querySyncTimer || this.restoring || this._syncingQuery || !this.hasQueryWorkspaces()) {
      return;
    }
    this.querySyncTimer = this.window.setTimeout(() => {
      this.querySyncTimer = null;
      this.syncQueryWorkspaces();
    }, 60);
  }

  dismissTabFromQueryWorkspace(workspaceId, tab) {
    if (!workspaceId || !tab) {
      return;
    }
    let record = this._dismissedQueryTargets.get(workspaceId);
    if (!record) {
      record = { tabs: new WeakSet(), guids: new Set() };
      this._dismissedQueryTargets.set(workspaceId, record);
    }
    record.tabs.add(tab);
    const guid = this.browser?.TreeTabsStore?.getTabGuid?.(tab);
    if (guid) {
      if (record.guids.size >= 256) {
        const oldest = record.guids.values().next().value;
        record.guids.delete(oldest);
      }
      record.guids.add(guid);
    }
  }

  isTabDismissedFromQueryWorkspace(workspaceId, ...candidates) {
    const record = this._dismissedQueryTargets.get(workspaceId);
    if (!record) {
      return false;
    }
    for (const candidate of candidates) {
      if (!candidate) {
        continue;
      }
      if (record.tabs.has(candidate)) {
        return true;
      }
      if (record.guids.size) {
        const guid = this.browser?.TreeTabsStore?.getTabGuid?.(candidate);
        if (guid && record.guids.has(guid)) {
          return true;
        }
      }
    }
    return false;
  }

  _isLinkedTabsSwitching() {
    return Boolean(
      this.browser?.LinkedTabs?._switching || lazy.LinkedTabs?._switching
    );
  }

  _scheduleDeselectedProjectedTabReap(previousTab, projectedBy = "") {
    if (
      this._destroyed ||
      this.window?.closed ||
      !previousTab?.isConnected ||
      previousTab.closing
    ) {
      return;
    }
    this._pendingProjectedReaps.set(previousTab, projectedBy);
    if (this._projectedReapMicrotaskQueued || this.projectedReapTimer) {
      return;
    }
    this._projectedReapMicrotaskQueued = true;
    Promise.resolve().then(() => {
      this._projectedReapMicrotaskQueued = false;
      this._flushPendingProjectedReaps();
    });
  }

  _flushPendingProjectedReaps() {
    if (this._destroyed || this.window?.closed) {
      this._pendingProjectedReaps.clear();
      this._projectedReapRetries = 0;
      return;
    }
    if (!this._pendingProjectedReaps.size) {
      this._projectedReapRetries = 0;
      return;
    }
    if (this._isLinkedTabsSwitching()) {
      if (
        !this.projectedReapTimer &&
        !this._projectedReapInTimer &&
        this._projectedReapRetries < 8 &&
        typeof this.window?.setTimeout === "function"
      ) {
        this._projectedReapRetries++;
        let firedSync = false;
        this._projectedReapInTimer = true;
        try {
          const timerId = this.window.setTimeout(() => {
            firedSync = true;
            this.projectedReapTimer = null;
            this._flushPendingProjectedReaps();
          }, 0);
          if (!firedSync) {
            this.projectedReapTimer = timerId;
          }
        } finally {
          this._projectedReapInTimer = false;
        }
      }
      return;
    }
    this._projectedReapRetries = 0;
    const batch = [...this._pendingProjectedReaps.entries()];
    this._pendingProjectedReaps.clear();
    for (const [tab, projectedBy] of batch) {
      this._reapDeselectedProjectedTab(tab, projectedBy);
    }
  }

  _reapDeselectedProjectedTab(previousTab, fallbackProjectedBy = "") {
    if (
      this._destroyed ||
      this.window?.closed ||
      this.restoring ||
      !previousTab?.isConnected ||
      previousTab.closing ||
      previousTab === this.browser?.selectedTab
    ) {
      return false;
    }
    const projectedBy =
      lazy.SessionStore.getCustomTabValue(previousTab, QUERY_PROJECTED_KEY) ||
      previousTab.getAttribute?.(QUERY_PROJECTED_ATTR) ||
      fallbackProjectedBy ||
      "";
    if (!projectedBy || this._shouldKeepProjectedTab(previousTab, projectedBy)) {
      return false;
    }
    if (this._isLinkedTabsSwitching()) {
      this._scheduleDeselectedProjectedTabReap(previousTab, projectedBy);
      return false;
    }
    const links = this.browser?.LinkedTabs || lazy.LinkedTabs;
    const peers = (links?.getEntries?.(previousTab) || []).filter(
      peer =>
        peer &&
        peer !== previousTab &&
        peer.isConnected &&
        !peer.closing
    );
    const prevSyncing = this._syncingQuery;
    this._syncingQuery = true;
    try {
      this.browser.removeTab(previousTab, {
        animate: false,
        skipSessionStore: true,
        skipPermitUnload: true,
        closeWindowWithLastTab: false,
      });
    } finally {
      this._syncingQuery = prevSyncing;
    }
    if (
      previousTab.isConnected &&
      !previousTab.closing &&
      this._isLinkedTabsSwitching()
    ) {
      this._scheduleDeselectedProjectedTabReap(previousTab, projectedBy);
      return false;
    }
    for (const peer of peers) {
      if (peer.isConnected && !peer.closing) {
        applyTabMute(peer);
        networkGuard.applyTabOffline(peer);
      }
    }
    return !previousTab.isConnected || Boolean(previousTab.closing);
  }

  _shouldKeepProjectedTab(projectedTab, projectedWorkspaceId) {
    if (
      !projectedTab ||
      !projectedWorkspaceId ||
      projectedTab.closing ||
      !projectedTab.isConnected ||
      this.membership(projectedTab) != projectedWorkspaceId
    ) {
      return false;
    }
    const ws = this.item(projectedWorkspaceId);
    const q = normalizeWorkspaceQuery(ws?.query);
    if (!q) {
      return false;
    }
    const links = this.browser?.LinkedTabs || lazy.LinkedTabs;
    const canonical = links?.getOwner?.(projectedTab) || projectedTab;
    if (isTabExcludedFromQueryProjection(this, canonical)) {
      return false;
    }
    for (const member of this.members(projectedWorkspaceId)) {
      if (member === projectedTab || member.closing) {
        continue;
      }
      const memberCanonical = links?.getOwner?.(member) || member;
      if (memberCanonical === canonical) {
        return false;
      }
    }
    const peerEntries = links?.getEntries?.(projectedTab);
    const candidates =
      Array.isArray(peerEntries) && peerEntries.length
        ? peerEntries
        : this.browser.tabs;
    for (const tab of candidates) {
      if (
        !tab ||
        tab === projectedTab ||
        tab.pinned ||
        tab.closing ||
        !tab.isConnected
      ) {
        continue;
      }
      if (
        tab.documentGlobal &&
        this.window &&
        tab.documentGlobal !== this.window
      ) {
        continue;
      }
      if (!tab.documentGlobal && !this.browser.tabs.includes(tab)) {
        continue;
      }
      if (this.membership(tab) == projectedWorkspaceId) {
        continue;
      }
      if (isQueryProjectedTab(tab)) {
        continue;
      }
      const tabCanonical = links?.getOwner?.(tab) || tab;
      if (
        tabCanonical !== canonical ||
        isTabExcludedFromQueryProjection(this, tab) ||
        this.isTabDismissedFromQueryWorkspace(
          projectedWorkspaceId,
          canonical,
          tab
        )
      ) {
        continue;
      }
      if (tabMatchesWorkspaceQuery(canonical, q, { structuralTab: tab })) {
        return true;
      }
    }
    return false;
  }

  syncQueryWorkspaces(onlyWorkspaceId = null, { clearProjectedWhenUnset = false } = {}) {
    if (this._syncingQuery || this.restoring || this.window.closed) {
      return { synced: 0, added: 0, removed: 0 };
    }
    const links = this.browser?.LinkedTabs || lazy.LinkedTabs;
    if (!links) {
      return { synced: 0, added: 0, removed: 0 };
    }
    this._syncingQuery = true;
    let synced = 0;
    let totalAdded = 0;
    let totalRemoved = 0;
    try {
      const targets = onlyWorkspaceId
        ? this.state.workspaces.filter(item => item.id == onlyWorkspaceId)
        : this.state.workspaces.filter(item => Boolean(item.query));
      for (const item of targets) {
        const q = normalizeWorkspaceQuery(item.query);
        if (!q && !clearProjectedWhenUnset) {
          continue;
        }
        synced++;
        const desiredFamilies = new Map();
        if (q) {
          for (const tab of this.browser.tabs) {
            if (!tab || tab.pinned || tab.closing) {
              continue;
            }
            if (this.membership(tab) == item.id) {
              continue;
            }
            if (isQueryProjectedTab(tab)) {
              continue;
            }
            const canonical = links.getOwner?.(tab) || tab;
            if (
              isTabExcludedFromQueryProjection(this, tab) ||
              (canonical !== tab &&
                isTabExcludedFromQueryProjection(this, canonical))
            ) {
              continue;
            }
            if (
              this.isTabDismissedFromQueryWorkspace(item.id, canonical, tab)
            ) {
              continue;
            }
            if (
              !desiredFamilies.has(canonical) &&
              tabMatchesWorkspaceQuery(canonical, q, { structuralTab: tab })
            ) {
              desiredFamilies.set(canonical, tab);
            }
          }
        }

        const existingFamilies = new Set();
        const toRemove = [];
        for (const tab of this.members(item.id)) {
          const canonical = links.getOwner?.(tab) || tab;
          const projectedBy = lazy.SessionStore.getCustomTabValue(tab, QUERY_PROJECTED_KEY);
          if (projectedBy == item.id) {
            if (q && desiredFamilies.has(canonical) && !existingFamilies.has(canonical)) {
              existingFamilies.add(canonical);
            } else if (tab === this.browser.selectedTab) {
              if (!q && clearProjectedWhenUnset) {
                const isEligibleReplacement = candidate =>
                  Boolean(
                    candidate &&
                      candidate !== tab &&
                      !candidate.closing &&
                      (!candidate.hidden || this.ownsHidden(candidate)) &&
                      !isSeparatorTab(candidate, this.browser) &&
                      !isQueryProjectedTab(candidate)
                  );
                const replacement =
                  this.members(item.id).find(isEligibleReplacement) ||
                  this.browser.tabs.find(isEligibleReplacement) ||
                  null;
                if (replacement) {
                  if (replacement.hidden && this.ownsHidden(replacement)) {
                    this.browser.showTab(replacement);
                  }
                  this.browser.selectedTab = replacement;
                  if (this.browser.selectedTab !== tab) {
                    const nextWsId = this.membership(this.browser.selectedTab);
                    if (
                      !this.browser.selectedTab?.pinned &&
                      nextWsId &&
                      nextWsId != this.state.active &&
                      item.id == this.state.active &&
                      !this.members(item.id).some(
                        candidate =>
                          candidate !== tab &&
                          isSelectableWorkspaceTab(candidate, this.browser) &&
                          (!candidate.hidden || this.ownsHidden(candidate))
                      )
                    ) {
                      this.state.active = nextWsId;
                      this.save();
                    }
                    toRemove.push(tab);
                    continue;
                  }
                }
              }
              existingFamilies.add(canonical);
            } else {
              toRemove.push(tab);
            }
          } else {
            existingFamilies.add(canonical);
          }
        }

        const prevPending = this.pendingWorkspace;
        this.pendingWorkspace = item.id;
        const peersToRefresh = new Set();
        try {
          lazy.TreeTabsUI.withFinalTreeRender(this.window, () => {
            for (const stale of toRemove) {
              if (!stale.closing && stale !== this.browser.selectedTab) {
                if (this._isLinkedTabsSwitching()) {
                  this._scheduleDeselectedProjectedTabReap(stale, item.id);
                  continue;
                }
                for (const peer of links.getEntries?.(stale) || []) {
                  if (peer && peer !== stale && peer.isConnected && !peer.closing) {
                    peersToRefresh.add(peer);
                  }
                }
                this.browser.removeTab(stale, {
                  animate: false,
                  skipSessionStore: true,
                  skipPermitUnload: true,
                  closeWindowWithLastTab: false,
                });
                if (
                  stale.isConnected &&
                  !stale.closing &&
                  this._isLinkedTabsSwitching()
                ) {
                  this._scheduleDeselectedProjectedTabReap(stale, item.id);
                } else {
                  totalRemoved++;
                }
              }
            }
            for (const peer of peersToRefresh) {
              if (peer.isConnected && !peer.closing) {
                applyTabMute(peer);
                networkGuard.applyTabOffline(peer);
              }
            }
            for (const [canonical, sourceTab] of desiredFamilies) {
              if (existingFamilies.has(canonical)) {
                continue;
              }
              const copy = links.copy(sourceTab, {
                targetWindow: this.window,
                tabIndex: this.browser.tabs.length,
              });
              if (!copy) {
                continue;
              }
              lazy.SessionStore.setCustomTabValue(copy, TAB_KEY, item.id);
              lazy.SessionStore.setCustomTabValue(copy, QUERY_PROJECTED_KEY, item.id);
              copy.setAttribute?.(QUERY_PROJECTED_ATTR, item.id);
              if (sourceTab.hasAttribute?.("waterfox-custom-title")) {
                copy.setAttribute(
                  "waterfox-custom-title",
                  sourceTab.getAttribute("waterfox-custom-title")
                );
                this.browser.setTabTitle?.(copy);
                this.browser._tabAttrModified?.(copy, ["waterfox-custom-title"]);
              }
              existingFamilies.add(canonical);
              totalAdded++;
            }
          });
        } finally {
          this.pendingWorkspace = prevPending;
        }
      }
      if (totalAdded > 0 || totalRemoved > 0) {
        this.apply();
      }
    } finally {
      this._syncingQuery = false;
    }
    return { synced, added: totalAdded, removed: totalRemoved };
  }

  setWorkspaceQuery(id, rawQuery, { clearProjected = true } = {}) {
    const item = this.item(id);
    if (!item) {
      return null;
    }
    const normalized = normalizeWorkspaceQuery(rawQuery);
    const previousQueryJson = JSON.stringify(item.query || null);
    const nextQueryJson = JSON.stringify(normalized || null);
    if (previousQueryJson !== nextQueryJson) {
      this._dismissedQueryTargets.delete(id);
    }
    if (normalized) {
      item.query = normalized;
    } else {
      delete item.query;
    }
    this.save();
    const stats = this.syncQueryWorkspaces(id, {
      clearProjectedWhenUnset: !normalized && clearProjected,
    });
    this.render();
    return {
      id: item.id,
      query: item.query || null,
      count: this.members(item.id).length,
      ...stats,
    };
  }

  membership(tab) {
    if (!tab || tab.pinned) {
      return this.state.active;
    }
    const id = lazy.SessionStore.getCustomTabValue(tab, TAB_KEY);
    return this.state.workspaces.some(item => item.id == id)
      ? id
      : this.fallbackWorkspaceId();
  }

  normalizeGroup(group, id) {
    if (!group || !this.state.workspaces.some(item => item.id == id)) {
      return;
    }
    for (const tab of group.tabs) {
      if (!tab.pinned && this.membership(tab) != id) {
        lazy.SessionStore.setCustomTabValue(tab, TAB_KEY, id);
        clearQueryProjectedMarker(tab);
      }
    }
  }

  save() {
    lazy.SessionStore.setCustomWindowValue(
      this.window,
      WINDOW_KEY,
      JSON.stringify(this.state)
    );
  }

  refresh() {
    this.enabled = !!(
      this.box &&
      Services.prefs.getBoolPref(PREF_ENABLED, false) &&
      this.browser.tabContainer.verticalMode
    );
    if (this.enabled) {
      this.ensureRow();
      this.row.hidden = false;
      this.apply();
      this.window.MozTabbrowserTabGroup?.refreshHierarchy?.(this.window);
      this.browser.tabContainer?._invalidateCachedVisibleTabs?.();
      this.browser.updateTitlebar?.();
    } else {
      if (this.row) {
        this.row.hidden = true;
      }
      lazy.TreeTabsUI.withFinalTreeRender(this.window, () => {
        for (const tab of this.browser.tabs) {
          if (this.ownsHidden(tab)) {
            this.browser.showTab(tab);
          }
        }
        for (const group of this.browser.tabGroups) {
          group.removeAttribute("data-workspace-hidden");
        }
      });
      this.browser.tabContainer?._invalidateCachedVisibleTabs?.();
      this.browser.updateTitlebar?.();
    }
  }

  ownsHidden(tab) {
    return (
      tab.hidden &&
      lazy.SessionStore.getCustomTabValue(tab, "hiddenBy") == HIDDEN_BY
    );
  }

  handleKeyDown(event) {
    if (
      !this.enabled ||
      event.defaultPrevented ||
      !event.altKey ||
      !event.shiftKey ||
      event.ctrlKey ||
      event.metaKey
    ) {
      return;
    }
    const digitMatch = /^Digit([1-9])$/.exec(event.code || "");
    if (digitMatch) {
      const index = Number(digitMatch[1]) - 1;
      if (index < this.state.workspaces.length) {
        event.preventDefault();
        event.stopPropagation();
        this.switchTo(this.state.workspaces[index].id);
      }
      return;
    }
    if (
      (event.code == "PageUp" || event.code == "PageDown") &&
      this.state.workspaces.length > 1
    ) {
      event.preventDefault();
      event.stopPropagation();
      this.switchByOffset(event.code == "PageDown" ? 1 : -1);
    }
  }

  switchByOffset(delta) {
    const count = this.state.workspaces.length;
    if (count <= 1) {
      return false;
    }
    const currentIndex = this.state.workspaces.findIndex(
      item => item.id == this.state.active
    );
    const nextIndex = (Math.max(0, currentIndex) + delta + count) % count;
    this.switchTo(this.state.workspaces[nextIndex].id);
    return true;
  }

  getDraggedTabs(event) {
    const dt = event.dataTransfer;
    if (!dt) {
      return [];
    }
    const hasTabType =
      typeof dt.types?.contains == "function"
        ? dt.types.contains(TAB_DROP_TYPE)
        : Array.from(dt.types || []).includes(TAB_DROP_TYPE);
    if (!hasTabType) {
      return [];
    }
    let draggedTab = null;
    try {
      draggedTab = dt.mozGetDataAt(TAB_DROP_TYPE, 0);
    } catch {
      return [];
    }
    if (!draggedTab || draggedTab.documentGlobal != this.window) {
      return [];
    }
    if (this.browser.isTabGroupLabel?.(draggedTab)) {
      const grp = draggedTab.group;
      return (grp?.subtreeTabs || []).filter(
        tab => !tab.pinned && !tab.closing && tab.documentGlobal == this.window
      );
    }
    if (this.browser.isTabGroup?.(draggedTab)) {
      return (draggedTab.subtreeTabs || draggedTab.tabs || []).filter(
        tab => !tab.pinned && !tab.closing && tab.documentGlobal == this.window
      );
    }
    if (draggedTab.pinned || draggedTab.closing) {
      return [];
    }
    if (draggedTab.multiselected) {
      return this.browser.selectedTabs.filter(
        tab => !tab.pinned && !tab.closing && tab.documentGlobal == this.window
      );
    }
    return [draggedTab];
  }

  getDraggedWorkspaceId(event) {
    if (this._draggingWorkspaceId) {
      return this._draggingWorkspaceId;
    }
    const dt = event.dataTransfer;
    if (!dt) {
      return null;
    }
    const hasWorkspaceType =
      typeof dt.types?.contains == "function"
        ? dt.types.contains(WORKSPACE_DROP_TYPE)
        : Array.from(dt.types || []).includes(WORKSPACE_DROP_TYPE);
    if (!hasWorkspaceType) {
      return null;
    }
    try {
      return dt.getData(WORKSPACE_DROP_TYPE) || null;
    } catch {
      return null;
    }
  }

  getDraggedWorkspaceInfo(event) {
    if (draggingWorkspace && draggingWorkspace.controller && !draggingWorkspace.controller.window?.closed) {
      return draggingWorkspace;
    }
    const localId = this.getDraggedWorkspaceId(event);
    return localId ? { id: localId, controller: this } : null;
  }

  clearDragIndicators() {
    for (const el of this.row?.querySelectorAll(
      "[data-drop-target], [data-reorder-position]"
    ) || []) {
      el.removeAttribute("data-drop-target");
      el.removeAttribute("data-reorder-position");
    }
  }

  openDropTransferMenu(
    event,
    sourceController,
    workspaceId,
    { targetId = null, insertAfter = false } = {}
  ) {
    if (
      !sourceController ||
      sourceController === this ||
      !compatible(sourceController, this) ||
      !sourceController.item(workspaceId) ||
      this.item(workspaceId)
    ) {
      return;
    }
    const document = this.window.document;
    const popup = document.createXULElement("menupopup");
    const addChoice = (l10nId, mirror) => {
      const menuitem = document.createXULElement("menuitem");
      document.l10n.setAttributes(menuitem, l10nId);
      menuitem.addEventListener("command", () => {
        if (
          sourceController.transfer(workspaceId, this.window, { mirror }) &&
          targetId &&
          targetId != workspaceId &&
          this.item(workspaceId)
        ) {
          this.reorderWorkspace(workspaceId, targetId, insertAfter);
        }
      });
      popup.append(menuitem);
    };
    addChoice("waterfox-tree-workspace-drop-move", false);
    addChoice("waterfox-tree-workspace-drop-mirror", true);
    popup.addEventListener("popuphidden", e => {
      if (e.target == popup) {
        popup.remove();
      }
    });
    document.getElementById("mainPopupSet").append(popup);
    popup.openPopupAtScreen(event.screenX, event.screenY, true);
  }

  ensureRow() {
    if (this.row) {
      return;
    }
    const document = this.window.document;
    this.row = document.createXULElement("hbox");
    this.row.id = "waterfox-tree-workspaces";
    this.row.setAttribute("role", "group");
    document.l10n.setAttributes(this.row, "waterfox-tree-workspaces");
    this.tabs = document.createXULElement("hbox");
    this.tabs.className = "waterfox-tree-workspace-list";
    this.tabs.addEventListener(
      "wheel",
      event => {
        if (this.tabs.scrollWidth <= this.tabs.clientWidth) {
          return;
        }
        const delta =
          Math.abs(event.deltaY) >= Math.abs(event.deltaX)
            ? event.deltaY
            : event.deltaX;
        if (!delta) {
          return;
        }
        event.preventDefault();
        this.tabs.scrollLeft += delta;
      },
      { passive: false }
    );
    this.row.append(this.tabs);
    const add = document.createXULElement("toolbarbutton");
    add.className = "waterfox-tree-workspace-add";
    document.l10n.setAttributes(add, "waterfox-tree-workspace-add");
    add.addEventListener("command", () => this.create());
    add.addEventListener("dragover", event => {
      const draggedWs = this.getDraggedWorkspaceInfo(event);
      if (
        draggedWs &&
        draggedWs.controller !== this &&
        compatible(draggedWs.controller, this) &&
        !this.item(draggedWs.id)
      ) {
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "move";
        add.dataset.dropTarget = "true";
        return;
      }
      if (!this.getDraggedTabs(event).length) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = "move";
      add.dataset.dropTarget = "true";
    });
    add.addEventListener("dragleave", () => {
      add.removeAttribute("data-drop-target");
    });
    add.addEventListener("drop", event => {
      add.removeAttribute("data-drop-target");
      const draggedWs = this.getDraggedWorkspaceInfo(event);
      if (
        draggedWs &&
        draggedWs.controller !== this &&
        compatible(draggedWs.controller, this) &&
        !this.item(draggedWs.id)
      ) {
        event.preventDefault();
        event.stopPropagation();
        const { controller: srcCtrl, id: wsId } = draggedWs;
        draggingWorkspace = null;
        this.openDropTransferMenu(event, srcCtrl, wsId);
        return;
      }
      const draggedTabs = this.getDraggedTabs(event);
      if (!draggedTabs.length) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      void this.createWithTabs(draggedTabs, { switchToTarget: true });
    });
    this.addButton = add;
    this.row.addEventListener("contextmenu", event => {
      if (event.target?.closest?.(".waterfox-tree-workspace")) {
        return;
      }
      event.preventDefault();
      this.openMenu(event, null);
    });
    this.row.append(add);
    this.box.prepend(this.row);
  }

  scheduleApply() {
    if (this.applyTimer || this.restoring) {
      return;
    }
    if (this.countTimer) {
      this.window.clearTimeout(this.countTimer);
      this.countTimer = null;
    }
    this.applyTimer = this.window.setTimeout(() => {
      this.applyTimer = null;
      this.apply();
    }, 0);
  }

  scheduleCountUpdate() {
    if (this.applyTimer || this.countTimer || this.restoring || !this.enabled) {
      return;
    }
    this.countTimer = this.window.setTimeout(() => {
      this.countTimer = null;
      if (this.enabled && !this.restoring && !this.applying) {
        this.render();
      }
    }, 0);
  }

  computeCounts(cachedMembership = null) {
    const counts = new Map();
    for (const item of this.state.workspaces) {
      counts.set(item.id, 0);
    }
    const workspaceIds = new Set(counts.keys());
    const fallbackId = this.fallbackWorkspaceId();
    for (const tab of this.browser.tabs) {
      if (tab.pinned || tab.closing) {
        continue;
      }
      let id = cachedMembership?.get(tab);
      if (id === undefined) {
        const raw = lazy.SessionStore.getCustomTabValue(tab, TAB_KEY);
        id = workspaceIds.has(raw) ? raw : fallbackId;
      }
      counts.set(id, (counts.get(id) || 0) + 1);
    }
    return counts;
  }

  _updateWorkspaceButton(button, item, count) {
    button._workspaceItem = item;
    button.dataset.workspaceId = item.id;
    button.dataset.tabCount = String(count);
    const linked = !!item.mirror && views.peers(this, item.id).length > 0;
    const muted = Boolean(item.muted);
    const offline = Boolean(item.offline);
    const extraTooltips = [];
    for (const provider of badgeProviders) {
      try {
        const info = provider(item, this);
        if (Array.isArray(info?.tooltips)) {
          extraTooltips.push(...info.tooltips.filter(Boolean));
        }
      } catch (error) {
        Cu.reportError(error);
      }
    }
    const prefixes = [];
    if (linked) {
      prefixes.push("⇄");
    }
    if (offline) {
      prefixes.push("⊘");
    }
    if (muted) {
      prefixes.push("🔇");
    }
    const label = (prefixes.length ? prefixes.join("") + " " : "") + this.label(item);
    const statusParts = [];
    if (muted) {
      statusParts.push("Muted");
    }
    if (offline) {
      statusParts.push("Offline");
    }
    statusParts.push(...extraTooltips);
    const tip = [item.name, item.id, ...statusParts].filter(Boolean).join(" · ");
    button.toggleAttribute("data-mirrored", linked);
    button.toggleAttribute("data-muted", muted);
    button.toggleAttribute("data-offline", offline);
    if (button.getAttribute("label") != label) {
      button.setAttribute("label", label);
    }
    if (button.getAttribute("tooltiptext") != tip) {
      button.setAttribute("tooltiptext", tip);
    }
    const pressed = String(item.id == this.state.active);
    if (button.getAttribute("aria-pressed") !== pressed) {
      button.setAttribute("aria-pressed", pressed);
    }
  }

  _createWorkspaceButton(item, count) {
    const document = this.window.document;
    const button = document.createXULElement("toolbarbutton");
    button.className = "waterfox-tree-workspace";
    button.setAttribute("draggable", "true");
    this._updateWorkspaceButton(button, item, count);
    button.addEventListener("command", () => {
      const current = button._workspaceItem;
      if (current) {
        this.switchTo(current.id);
      }
    });
    button.addEventListener("dblclick", event => {
      if (event.button != 0) {
        return;
      }
      const current = button._workspaceItem;
      if (current) {
        event.preventDefault();
        event.stopPropagation();
        void this.rename(current);
      }
    });
    button.addEventListener("auxclick", event => {
      if (event.button != 1) {
        return;
      }
      const current = button._workspaceItem;
      if (current && this.state.workspaces.length > 1) {
        event.preventDefault();
        event.stopPropagation();
        void this.closeWorkspace(current.id);
      }
    });
    button.addEventListener("contextmenu", event => {
      event.preventDefault();
      const current = button._workspaceItem;
      if (current) {
        this.openMenu(event, current);
      }
    });
    button.addEventListener("dragstart", event => {
      const current = button._workspaceItem;
      if (!current || (this.state.workspaces.length <= 1 && windows.size <= 1)) {
        return;
      }
      this._draggingWorkspaceId = current.id;
      draggingWorkspace = { id: current.id, controller: this };
      event.dataTransfer.setData(WORKSPACE_DROP_TYPE, current.id);
      event.dataTransfer.effectAllowed = "move";
    });
    button.addEventListener("dragend", () => {
      this._draggingWorkspaceId = null;
      if (draggingWorkspace?.controller === this) {
        draggingWorkspace = null;
      }
      this.clearDragIndicators();
    });
    button.addEventListener("dragover", event => {
      const current = button._workspaceItem;
      if (!current) {
        return;
      }
      const draggedWs = this.getDraggedWorkspaceInfo(event);
      if (draggedWs) {
        if (draggedWs.controller === this) {
          if (draggedWs.id != current.id) {
            event.preventDefault();
            event.stopPropagation();
            event.dataTransfer.dropEffect = "move";
            const rect = button.getBoundingClientRect();
            const after = event.clientX >= rect.left + rect.width / 2;
            button.removeAttribute("data-drop-target");
            button.dataset.reorderPosition = after ? "after" : "before";
          }
          return;
        }
        if (compatible(draggedWs.controller, this) && !this.item(draggedWs.id)) {
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = "move";
          const rect = button.getBoundingClientRect();
          const after = event.clientX >= rect.left + rect.width / 2;
          button.dataset.reorderPosition = after ? "after" : "before";
          button.dataset.dropTarget = "true";
          return;
        }
      }
      if (current.id != this.state.active && this.getDraggedTabs(event).length) {
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "move";
        button.removeAttribute("data-reorder-position");
        button.dataset.dropTarget = "true";
      }
    });
    button.addEventListener("dragleave", () => {
      button.removeAttribute("data-drop-target");
      button.removeAttribute("data-reorder-position");
    });
    button.addEventListener("drop", event => {
      const current = button._workspaceItem;
      const reorderPos = button.dataset.reorderPosition;
      this.clearDragIndicators();
      if (!current) {
        return;
      }
      const draggedWs = this.getDraggedWorkspaceInfo(event);
      if (draggedWs) {
        if (draggedWs.controller === this) {
          if (draggedWs.id != current.id) {
            event.preventDefault();
            event.stopPropagation();
            this._draggingWorkspaceId = null;
            draggingWorkspace = null;
            this.reorderWorkspace(draggedWs.id, current.id, reorderPos == "after");
          }
          return;
        }
        if (compatible(draggedWs.controller, this) && !this.item(draggedWs.id)) {
          event.preventDefault();
          event.stopPropagation();
          const { controller: srcCtrl, id: wsId } = draggedWs;
          draggingWorkspace = null;
          this.openDropTransferMenu(event, srcCtrl, wsId, {
            targetId: current.id,
            insertAfter: reorderPos == "after",
          });
          return;
        }
      }
      const draggedTabs = this.getDraggedTabs(event);
      if (current.id != this.state.active && draggedTabs.length) {
        event.preventDefault();
        event.stopPropagation();
        this.moveTabsToWorkspace(draggedTabs, current.id, {
          switchToTarget: false,
        });
      }
    });
    return button;
  }

  render(counts = null) {
    if (!this.row || !this.tabs) {
      return;
    }
    const tabCounts = counts || this.computeCounts();
    const existing = Array.from(this.tabs.children);
    const canReuse =
      existing.length == this.state.workspaces.length &&
      existing.every(
        (button, index) =>
          button.dataset.workspaceId == this.state.workspaces[index].id
      );
    let activeButton = null;
    if (canReuse) {
      for (let i = 0; i < this.state.workspaces.length; i++) {
        const item = this.state.workspaces[i];
        const button = existing[i];
        this._updateWorkspaceButton(button, item, tabCounts.get(item.id) || 0);
        if (item.id == this.state.active) {
          activeButton = button;
        }
      }
    } else {
      this.tabs.replaceChildren();
      for (const item of this.state.workspaces) {
        const button = this._createWorkspaceButton(
          item,
          tabCounts.get(item.id) || 0
        );
        if (item.id == this.state.active) {
          activeButton = button;
        }
        this.tabs.append(button);
      }
    }
    if (this._lastRenderedActive !== this.state.active) {
      this._lastRenderedActive = this.state.active;
      const targetButton = activeButton;
      if (targetButton?.scrollIntoView) {
        this.window.requestAnimationFrame(() => {
          if (targetButton.isConnected) {
            targetButton.scrollIntoView({ block: "nearest", inline: "nearest" });
          }
        });
      }
    }
  }

  openMenu(event, item) {
    const document = this.window.document;
    const popup = document.createXULElement("menupopup");
    const addItem = (l10nId, action, { disabled = false } = {}) => {
      const menuitem = document.createXULElement("menuitem");
      document.l10n.setAttributes(menuitem, l10nId);
      if (disabled) {
        menuitem.disabled = true;
      } else {
        menuitem.addEventListener("command", action);
      }
      popup.append(menuitem);
    };
    if (item) {
      const index = this.state.workspaces.findIndex(w => w.id == item.id);
      addItem("waterfox-tree-workspace-rename", () => this.rename(item));
      addItem("waterfox-tree-workspace-copy-id", () =>
        Cc["@mozilla.org/widget/clipboardhelper;1"]
          .getService(Ci.nsIClipboardHelper).copyString(item.id)
      );
      this.windowMenus(popup, item);
      const shared = views.peers(this, item.id).length > 0;
      if (shared) {
        addItem("waterfox-tree-workspace-detach", () => this.detachView(item.id));
      }
      if (item.id != this.state.active) {
        addItem("waterfox-tree-workspace-move-tab", () =>
          this.moveCurrentTab(item.id)
        );
      }
      popup.append(document.createXULElement("menuseparator"));
      const hasCollapsible =
        lazy.TreeTabsService?.enabled &&
        this.members(item.id).some(
          tab => lazy.TreeTabsService.getChildren(tab).length > 0
        );
      addItem(
        "waterfox-tree-workspace-collapse-recursive",
        () => this.collapseWorkspaceTabsRecursively(item.id),
        { disabled: !hasCollapsible }
      );
      addItem(
        item.muted
          ? "waterfox-tree-workspace-unmute"
          : "waterfox-tree-workspace-mute",
        () => this.setWorkspaceMuted(item.id, !item.muted)
      );
      addItem(
        item.offline
          ? "waterfox-tree-workspace-online"
          : "waterfox-tree-workspace-offline",
        () => this.setWorkspaceOffline(item.id, !item.offline)
      );
      if (this.state.workspaces.length > 1) {
        popup.append(document.createXULElement("menuseparator"));
        addItem(
          "waterfox-tree-workspace-move-left",
          () => this.moveWorkspaceBy(item.id, -1),
          { disabled: index <= 0 }
        );
        addItem(
          "waterfox-tree-workspace-move-right",
          () => this.moveWorkspaceBy(item.id, 1),
          { disabled: index < 0 || index >= this.state.workspaces.length - 1 }
        );
        popup.append(document.createXULElement("menuseparator"));
        if (!shared && item.id != this.state.active) {
          addItem("waterfox-tree-workspace-merge", () =>
            this.mergeWorkspace(item.id, this.state.active)
          );
        }
        if (!shared) {
          addItem("waterfox-tree-workspace-close", () =>
            this.closeWorkspace(item.id)
          );
        }
      }
      popup.append(document.createXULElement("menuseparator"));
    }
    addItem("waterfox-tree-workspace-new", () => this.create());
    try {
      this.window.dispatchEvent(
        new this.window.CustomEvent("waterfox-workspace-contextmenu", {
          detail: {
            popup,
            item,
            workspaceId: item?.id || this.state.active,
            window: this.window,
          },
        })
      );
    } catch {}
    popup.addEventListener("popuphidden", e => {
      if (e.target == popup) {
        popup.remove();
      }
    });
    document.getElementById("mainPopupSet").append(popup);
    popup.openPopupAtScreen(event.screenX, event.screenY, true);
  }

  reorderWorkspace(sourceId, targetId, insertAfter = false) {
    if (sourceId == targetId) {
      return false;
    }
    const fromIndex = this.state.workspaces.findIndex(w => w.id == sourceId);
    const toIndex = this.state.workspaces.findIndex(w => w.id == targetId);
    if (fromIndex < 0 || toIndex < 0) {
      return false;
    }
    const [moved] = this.state.workspaces.splice(fromIndex, 1);
    let insertIndex = this.state.workspaces.findIndex(w => w.id == targetId);
    if (insertAfter) {
      insertIndex += 1;
    }
    this.state.workspaces.splice(insertIndex, 0, moved);
    this.save();
    this.render();
    return true;
  }

  moveWorkspaceBy(id, delta) {
    const index = this.state.workspaces.findIndex(w => w.id == id);
    const targetIndex = index + delta;
    if (
      index < 0 ||
      targetIndex < 0 ||
      targetIndex >= this.state.workspaces.length
    ) {
      return false;
    }
    const [moved] = this.state.workspaces.splice(index, 1);
    this.state.workspaces.splice(targetIndex, 0, moved);
    this.save();
    this.render();
    return true;
  }

  async displayName(item) {
    return this.label(item);
  }

  renameWorkspace(id, name) {
    const item = this.item(id);
    if (!item || !this.state.workspaces.includes(item)) {
      return false;
    }
    const cleanName = String(name ?? "")
      .trim()
      .slice(0, MAX_WORKSPACE_NAME_LENGTH);
    item.name = cleanName;
    delete item.legacyNumber;
    for (const other of views.peers(this, item.id)) {
      const peerItem = other.item(item.id);
      if (peerItem) {
        peerItem.name = cleanName;
        delete peerItem.legacyNumber;
        other.save();
        other.render();
        other.browser.updateTitlebar?.();
      }
    }
    this.save();
    this.render();
    this.browser.updateTitlebar?.();
    return true;
  }

  async rename(item) {
    const [title, prompt] = await Promise.all([
      this.window.document.l10n.formatValue(
        "waterfox-tree-workspace-rename-title"
      ),
      this.window.document.l10n.formatValue(
        "waterfox-tree-workspace-rename-prompt"
      ),
    ]);
    const input = { value: item.name || "" };
    if (
      !Services.prompt.prompt(
        this.window,
        title,
        prompt,
        input,
        null,
        {}
      )
    ) {
      return;
    }
    this.renameWorkspace(item.id, input.value);
  }

  async create({ switchToTarget = true, withInitialTab = true, name = "" } = {}) {
    if (this.creating || this.state.workspaces.length >= MAX_WORKSPACES) {
      return null;
    }
    this.creating = true;
    const id = newId();
    try {
      const trimmedName = typeof name === "string" ? name.trim() : "";
      await Promise.resolve();
      if (this.window.closed) {
        return null;
      }
      this.state.workspaces.push({ id, name: trimmedName });
      views.refresh();
      if (!withInitialTab && !switchToTarget) {
        this.save();
        this.render();
        return id;
      }
      this.pendingWorkspace = id;
      const tab = this.browser.addTab("about:newtab", {
        triggeringPrincipal:
          Services.scriptSecurityManager.getSystemPrincipal(),
      });
      lazy.SessionStore.setCustomTabValue(tab, TAB_KEY, id);
      if (switchToTarget) {
        this.switchTo(id, tab);
      } else {
        this.save();
        this.apply();
      }
      return id;
    } catch (error) {
      this.state.workspaces = this.state.workspaces.filter(
        item => item.id != id
      );
      Cu.reportError(error);
      return null;
    } finally {
      this.pendingWorkspace = null;
      this.creating = false;
    }
  }

  getMovableTabs(tabs) {
    return (Array.isArray(tabs) ? tabs : [tabs])
      .flatMap(tab => {
        if (this.browser.isSplitViewWrapper(tab)) {
          return tab.tabs;
        }
        if (this.browser.isTabGroupLabel?.(tab)) {
          return tab.group?.subtreeTabs || [];
        }
        if (this.browser.isTabGroup?.(tab)) {
          return tab.subtreeTabs || tab.tabs || [];
        }
        return [tab];
      })
      .filter(
        tab =>
          tab &&
          !tab.pinned &&
          !tab.closing &&
          tab.documentGlobal == this.window
      );
  }

  notifyMembershipChanged() {
    this.browser?.tabContainer?.dispatchEvent?.(
      new this.window.Event("WorkspaceMembershipChanged")
    );
  }

  moveGroupToWorkspace(group, targetId, { switchToTarget = false } = {}) {
    if (
      !group ||
      group.documentGlobal != this.window ||
      !this.state.workspaces.some(item => item.id == targetId)
    ) {
      return false;
    }
    const movingGroups = new Set(group.subtreeGroups);
    if (group.parentGroup && !movingGroups.has(group.parentGroup)) {
      group.parentGroupId = null;
    }
    for (const mg of movingGroups) {
      mg.workspaceId = targetId;
    }
    const seedTabs = [...movingGroups].flatMap(g => g.tabs || []);
    if (!seedTabs.length) {
      const pTab = group.parentTab;
      if (pTab && this.membership(pTab) != targetId) {
        group.parentTabId = null;
      }
      if (switchToTarget) {
        this.switchTo(targetId);
      } else {
        this.apply();
      }
      this.notifyMembershipChanged();
      return true;
    }
    const moved = this.moveTabsToWorkspace(seedTabs, targetId, {
      switchToTarget,
    });
    const pTab = group.parentTab;
    if (pTab && this.membership(pTab) != targetId) {
      group.detachFromParentTab?.();
    }
    return moved;
  }

  async createWithTabs(
    tabs,
    { switchToTarget = true, withInitialTab = true, name = "", quiet = false } = {}
  ) {
    const seedTabs = this.getMovableTabs(tabs);
    if (!seedTabs.length) {
      return this.create({
        switchToTarget,
        withInitialTab: switchToTarget && withInitialTab,
        name,
      });
    }
    if (this.creating || this.state.workspaces.length >= MAX_WORKSPACES) {
      return null;
    }
    this.creating = true;
    const id = newId();
    try {
      const trimmedName = typeof name === "string" ? name.trim() : "";
      await Promise.resolve();
      if (this.window.closed) {
        return null;
      }
      this.state.workspaces.push({ id, name: trimmedName });
      views.refresh();
      this.save();
      const move = () => this.moveTabsToWorkspace(seedTabs, id, { switchToTarget });
      if (quiet && !switchToTarget && typeof this.browser?.withDecoupledTabStrip === "function") {
        this.browser.withDecoupledTabStrip(move);
      } else {
        move();
      }
      return id;
    } catch (error) {
      this.state.workspaces = this.state.workspaces.filter(
        item => item.id != id
      );
      Cu.reportError(error);
      return null;
    } finally {
      this.creating = false;
    }
  }

  moveTabsToWorkspace(tabs, targetId, { switchToTarget = false } = {}) {
    if (!this.state.workspaces.some(item => item.id == targetId)) {
      return false;
    }
    const seedTabs = this.getMovableTabs(tabs);
    if (!seedTabs.length) {
      return false;
    }
    const members = new Set(seedTabs);
    const movingGroups = new Set();
    const visitedTreeTabs = new Set();
    const groupParents = new Map();
    const groupOwners = new Map();
    const childGroups = new Map();
    const ownedGroups = new Map();
    for (const group of this.browser.tabGroups || []) {
      const parent = group.parentGroup;
      const owner = group.parentTab;
      groupParents.set(group, parent);
      groupOwners.set(group, owner);
      if (parent) {
        if (!childGroups.has(parent)) {
          childGroups.set(parent, []);
        }
        childGroups.get(parent).push(group);
      }
      if (owner) {
        if (!ownedGroups.has(owner)) {
          ownedGroups.set(owner, []);
        }
        ownedGroups.get(owner).push(group);
      }
    }
    const includeGroup = group => {
      const pending = [group];
      while (pending.length) {
        const current = pending.pop();
        if (movingGroups.has(current)) {
          continue;
        }
        movingGroups.add(current);
        pending.push(...(childGroups.get(current) || []));
        for (const tab of current.tabs || []) {
          if (!tab.pinned && !tab.closing) {
            members.add(tab);
          }
        }
      }
    };
    for (const member of members) {
      const pending = [member];
      while (pending.length) {
        const current = pending.pop();
        if (visitedTreeTabs.has(current)) {
          continue;
        }
        visitedTreeTabs.add(current);
        for (const child of lazy.TreeTabsService.getChildren(current)) {
          pending.push(child);
          if (!child.pinned && !child.closing) {
            members.add(child);
          }
        }
      }
      for (const companion of member.splitview?.tabs || []) {
        if (!companion.pinned && !companion.closing) {
          members.add(companion);
        }
      }
      if (member.group) {
        includeGroup(member.group);
      }
      for (const group of ownedGroups.get(member) || []) {
        includeGroup(group);
      }
    }
    lazy.TreeTabsUI.withFinalTreeRender(this.window, () => {
      for (const group of movingGroups) {
        const parentGroup = groupParents.get(group);
        if (
          parentGroup &&
          !movingGroups.has(parentGroup) &&
          parentGroup.workspaceId != targetId
        ) {
          group.parentGroupId = null;
        }
        const parentTab = groupOwners.get(group);
        if (
          parentTab &&
          !members.has(parentTab) &&
          this.membership(parentTab) != targetId
        ) {
          group.parentTabId = null;
        }
        group.workspaceId = targetId;
      }
      // Detach moved subtree roots whose parent remains in another workspace so
      // they cannot retain hidden cross-workspace ancestors or vanish on fold.
      for (const member of members) {
        const parent = lazy.TreeTabsService.getParent(member);
        if (
          parent &&
          !members.has(parent) &&
          this.membership(parent) != targetId
        ) {
          lazy.TreeTabsService.detachTab(member);
        }
      }
      for (const member of members) {
        if (!member.pinned) {
          lazy.SessionStore.setCustomTabValue(member, TAB_KEY, targetId);
          clearQueryProjectedMarker(member);
        }
      }
    });
    const targetOffline = Boolean(this.item(targetId)?.offline);
    for (const member of members) {
      if (!member.pinned) {
        applyTabMute(member);
        networkGuard.applyTabOffline(member, { stopOnOffline: targetOffline });
      }
    }
    views.queue(this);
    for (const [wsId, lastTab] of this.lastSelected) {
      if (wsId != targetId && members.has(lastTab)) {
        this.lastSelected.delete(wsId);
      }
    }
    const isSelectableTargetTab = candidate =>
      Boolean(
        isSelectableWorkspaceTab(candidate, this.browser) &&
          (!candidate.hidden || this.ownsHidden(candidate))
      );
    const hasRemainingActive = this.browser.tabs.some(
      tab =>
        isSelectableTargetTab(tab) &&
        this.membership(tab) == this.state.active
    );
    if (switchToTarget || !hasRemainingActive) {
      const preferred =
        seedTabs.find(isSelectableTargetTab) ||
        [...members].find(isSelectableTargetTab) ||
        null;
      this.switchTo(targetId, preferred);
    } else {
      this.apply();
    }
    this.notifyMembershipChanged();
    return true;
  }

  moveCurrentTab(id) {
    const tab = this.browser.selectedTab;
    if (!isSelectableWorkspaceTab(tab, this.browser) || id == this.state.active) {
      return;
    }
    this.moveTabsToWorkspace([tab], id, { switchToTarget: true });
  }

  mergeWorkspace(id, targetId = null) {
    if (views.peers(this, id).length) {
      return false;
    }
    if (this.state.workspaces.length <= 1) {
      return false;
    }
    const index = this.state.workspaces.findIndex(item => item.id == id);
    if (index < 0) {
      return false;
    }
    const destination =
      (targetId &&
        targetId != id &&
        this.state.workspaces.find(item => item.id == targetId)?.id) ||
      this.state.workspaces[index > 0 ? index - 1 : 1]?.id;
    if (!destination) {
      return false;
    }
    const movedTabs = [];
    for (const tab of this.browser.tabs) {
      if (!tab.pinned && !tab.closing && this.membership(tab) == id) {
        lazy.SessionStore.setCustomTabValue(tab, TAB_KEY, destination);
        clearQueryProjectedMarker(tab);
        movedTabs.push(tab);
      }
    }
    this._dismissedQueryTargets.delete(id);
    for (const group of this.browser.tabGroups || []) {
      if (group?.isConnected && group.workspaceId == id) {
        group.workspaceId = destination;
      }
    }
    this.lastSelected.delete(id);
    this.state.workspaces.splice(index, 1);
    if (this.state.active == id) {
      this.state.active = destination;
    }
    networkGuard.refresh();
    const destOffline = Boolean(this.item(destination)?.offline);
    for (const tab of movedTabs) {
      applyTabMute(tab);
      networkGuard.applyTabOffline(tab, { stopOnOffline: destOffline });
    }
    this.save();
    this.switchTo(this.state.active);
    views.queue(this);
    this.notifyMembershipChanged();
    return true;
  }

  async closeWorkspace(id, { confirm = true } = {}) {
    if (views.peers(this, id).length) {
      return this.detachView(id);
    }
    if (this.state.workspaces.length <= 1) {
      return false;
    }
    const index = this.state.workspaces.findIndex(item => item.id == id);
    if (index < 0) {
      return false;
    }
    const item = this.state.workspaces[index];
    const tabsToClose = this.browser.tabs.filter(
      tab => !tab.pinned && !tab.closing && this.membership(tab) == id
    );
    const nonTrivial =
      tabsToClose.length > 1 ||
      (tabsToClose.length === 1 &&
        !isTrivialBlankTab(this.window, tabsToClose[0]));
    if (confirm && nonTrivial) {
      const [name, title] = await Promise.all([
        this.displayName(item, index),
        this.window.document.l10n.formatValue(
          "waterfox-tree-workspace-close-title"
        ),
      ]);
      const message = await this.window.document.l10n.formatValue(
        "waterfox-tree-workspace-close-prompt",
        { name, count: tabsToClose.length }
      );
      if (!Services.prompt.confirm(this.window, title, message)) {
        return false;
      }
      if (this.window.closed || this.state.workspaces.length <= 1) {
        return false;
      }
    }

    if (await this.browser.runBeforeUnloadForTabs(tabsToClose)) {
      return false;
    }
    if (this.window.closed || this.state.workspaces.length <= 1) {
      return false;
    }
    const currentIndex = this.state.workspaces.findIndex(
      entry => entry.id == id
    );
    if (currentIndex < 0 || views.peers(this, id).length) {
      return false;
    }
    const currentTabs = this.browser.tabs.filter(
      tab => !tab.pinned && !tab.closing && this.membership(tab) == id
    );
    const checkedTabs = new Set(tabsToClose);
    if (
      currentTabs.length != checkedTabs.size ||
      currentTabs.some(tab => !checkedTabs.has(tab))
    ) {
      return false;
    }

    const nextWorkspace =
      this.state.active != id
        ? this.state.active
        : this.state.workspaces[currentIndex > 0 ? currentIndex - 1 : 1]?.id;
    if (!nextWorkspace) {
      return false;
    }
    const wasActive = this.state.active == id;
    if (wasActive) {
      this.switchTo(nextWorkspace);
    }

    const liveRemovals = this.browser.tabs.filter(
      tab =>
        !tab.pinned &&
        !tab.closing &&
        tab !== this.browser.selectedTab &&
        checkedTabs.has(tab)
    );
    const links = this.browser?.LinkedTabs || lazy.LinkedTabs;
    const liveRemovalSet = new Set(liveRemovals);
    const survivingLinkedPeers = new Set();
    if (links?.getEntries) {
      for (const tab of liveRemovals) {
        for (const peer of links.getEntries(tab) || []) {
          if (peer && !liveRemovalSet.has(peer) && peer.isConnected && !peer.closing) {
            survivingLinkedPeers.add(peer);
          }
        }
      }
    }
    const refreshSurvivingPeers = () => {
      for (const peer of survivingLinkedPeers) {
        if (peer.isConnected && !peer.closing) {
          applyTabMute(peer);
          networkGuard.applyTabOffline(peer);
        }
      }
    };
    if (liveRemovals.length) {
      const prevClosingWs = this._closingWorkspaceId;
      this._closingWorkspaceId = id;
      try {
        this.browser.removeTabs(liveRemovals, { skipPermitUnload: true });
      } finally {
        this._closingWorkspaceId = prevClosingWs;
      }
    }
    const survivingTabs = this.browser.tabs.filter(
      tab => !tab.pinned && !tab.closing && this.membership(tab) == id
    );
    if (survivingTabs.length) {
      refreshSurvivingPeers();
      if (wasActive && this.state.active == nextWorkspace) {
        this.switchTo(id);
      } else {
        this.apply();
      }
      return false;
    }
    for (const group of [...(this.browser.tabGroups || [])]) {
      if (!group?.isConnected || group.workspaceId != id) {
        continue;
      }
      const desc = group.subtreeTabs;
      if (!desc.some(t => t.isConnected && !t.closing)) {
        if (typeof this.browser.removeTabGroup === "function") {
          this.browser.removeTabGroup(group, { skipPermitUnload: true });
        } else {
          group.remove?.();
        }
      }
    }
    const finalIndex = this.state.workspaces.findIndex(entry => entry.id == id);
    if (finalIndex >= 0) {
      this.state.workspaces.splice(finalIndex, 1);
      this.lastSelected.delete(id);
      this._dismissedQueryTargets.delete(id);
      this.save();
    }
    networkGuard.refresh();
    refreshSurvivingPeers();
    this.apply();
    return true;
  }

  collapseWorkspaceTabsRecursively(id) {
    if (!this.item(id) || !lazy.TreeTabsService?.enabled) {
      return 0;
    }
    const parents = this.members(id).filter(
      tab => lazy.TreeTabsService.getChildren(tab).length > 0
    );
    if (!parents.length) {
      return 0;
    }
    parents.sort(
      (a, b) =>
        lazy.TreeTabsService.getLevel(a) - lazy.TreeTabsService.getLevel(b)
    );
    let collapsedCount = 0;
    lazy.TreeTabsUI.withFinalTreeRender(this.window, () => {
      for (const tab of parents) {
        if (!lazy.TreeTabsService.isCollapsed(tab)) {
          lazy.TreeTabsService.collapseSubtree(tab);
          collapsedCount++;
        }
      }
    });
    return collapsedCount;
  }

  setWorkspaceMuted(id, muted, { syncPeers = true } = {}) {
    const item = this.item(id);
    if (!item) {
      return false;
    }
    const flag = Boolean(muted);
    if (flag) {
      item.muted = true;
    } else {
      delete item.muted;
    }
    if (syncPeers) {
      for (const other of views.peers(this, id)) {
        const peerItem = other.item(id);
        if (!peerItem) {
          continue;
        }
        if (flag) {
          peerItem.muted = true;
        } else {
          delete peerItem.muted;
        }
        other.save();
        other.render();
      }
    }
    for (const tab of this.members(id)) {
      applyTabMute(tab, { explicitUnmute: !flag });
    }
    this.save();
    this.render();
    return true;
  }

  setWorkspaceOffline(id, offline, { syncPeers = true } = {}) {
    const item = this.item(id);
    if (!item) {
      return false;
    }
    const flag = Boolean(offline);
    if (flag) {
      item.offline = true;
    } else {
      delete item.offline;
    }
    if (syncPeers) {
      for (const other of views.peers(this, id)) {
        const peerItem = other.item(id);
        if (!peerItem) {
          continue;
        }
        if (flag) {
          peerItem.offline = true;
        } else {
          delete peerItem.offline;
        }
        other.save();
        other.render();
      }
    }
    networkGuard.refresh();
    for (const tab of this.members(id)) {
      networkGuard.applyTabOffline(tab, { stopOnOffline: flag });
    }
    this.save();
    this.render();
    return true;
  }

  switchTo(id, preferredTab = null) {
    if (!this.state.workspaces.some(item => item.id == id)) {
      return;
    }
    const selected = this.browser.selectedTab;
    if (
      isSelectableWorkspaceTab(selected, this.browser) &&
      (!selected.hidden || this.ownsHidden(selected))
    ) {
      this.lastSelected.set(this.membership(selected), selected);
    }
    this.state.active = id;
    this.save();
    if (
      !isSelectableWorkspaceTab(preferredTab, this.browser) ||
      (preferredTab.hidden && !this.ownsHidden(preferredTab)) ||
      this.membership(preferredTab) != id
    ) {
      preferredTab = null;
    }
    if (
      !preferredTab &&
      !this.browser.tabs.some(
        tab =>
          isSelectableWorkspaceTab(tab, this.browser) &&
          this.membership(tab) == id &&
          (!tab.hidden || this.ownsHidden(tab))
      )
    ) {
      this.pendingWorkspace = id;
      try {
        preferredTab = this.browser.addTab("about:newtab", {
          triggeringPrincipal:
            Services.scriptSecurityManager?.getSystemPrincipal?.(),
        });
      } finally {
        this.pendingWorkspace = null;
      }
      lazy.SessionStore.setCustomTabValue(preferredTab, TAB_KEY, id);
    }
    this.apply(preferredTab, { selectWorkspaceTab: true });
  }

  apply(preferredTab = null, { selectWorkspaceTab = false } = {}) {
    if (!this.enabled || this.restoring || this.applying) {
      return;
    }
    this.applying = true;
    try {
      lazy.TreeTabsUI.withFinalTreeRender(this.window, () => {
        const activeId = this.state.active;
        const workspaceIds = new Set(this.state.workspaces.map(item => item.id));
        const fallbackId = this.fallbackWorkspaceId();
        const cachedMembership = new Map();
        const membershipOf = tab => {
          if (!tab || tab.pinned) {
            return activeId;
          }
          let id = cachedMembership.get(tab);
          if (id === undefined) {
            const raw = lazy.SessionStore.getCustomTabValue(tab, TAB_KEY);
            id = workspaceIds.has(raw) ? raw : fallbackId;
            cachedMembership.set(tab, id);
          }
          return id;
        };

        for (const group of this.browser.tabGroups) {
          const allTabs = group.subtreeTabs;
          const first = allTabs.find(tab => !tab.pinned && !tab.closing);
          if (first) {
            const targetId = membershipOf(first);
            group.workspaceId = targetId;
            for (const tab of allTabs) {
              if (!tab.pinned && membershipOf(tab) != targetId) {
                lazy.SessionStore.setCustomTabValue(tab, TAB_KEY, targetId);
                cachedMembership.set(tab, targetId);
              }
            }
          } else if (
            !group.workspaceId ||
            !workspaceIds.has(group.workspaceId)
          ) {
            const pGroup = group.parentGroup;
            group.workspaceId =
              (pGroup?.workspaceId && workspaceIds.has(pGroup.workspaceId)
                ? pGroup.workspaceId
                : null) || activeId;
          }
        }

        const tabs = this.browser.tabs;
        const tabSet = new Set(tabs);
        const available = tab =>
          !!tab &&
          tabSet.has(tab) &&
          isSelectableWorkspaceTab(tab, this.browser) &&
          membershipOf(tab) == activeId &&
          (this.ownsHidden(tab) || !tab.hidden);
        const remembered = this.lastSelected.get(activeId);
        if (remembered && !available(remembered)) {
          this.lastSelected.delete(activeId);
        }
        const target =
          (available(preferredTab) && preferredTab) ||
          (available(remembered) && remembered) ||
          tabs.find(available);
        if (target && this.ownsHidden(target)) {
          this.browser.showTab(target);
        }
        const currentSelected = this.browser.selectedTab;
        if (
          target &&
          (target == preferredTab ||
            (selectWorkspaceTab && currentSelected?.pinned) ||
            !currentSelected ||
            currentSelected.closing ||
            isSeparatorTab(currentSelected, this.browser) ||
            (currentSelected.hidden && !this.ownsHidden(currentSelected)) ||
            membershipOf(currentSelected) != activeId)
        ) {
          this.browser.selectedTab = target;
        }
        const activeSelected = this.browser.selectedTab;
        if (
          isSelectableWorkspaceTab(activeSelected, this.browser) &&
          tabSet.has(activeSelected) &&
          (!activeSelected.hidden || this.ownsHidden(activeSelected)) &&
          membershipOf(activeSelected) == activeId
        ) {
          this.lastSelected.set(activeId, activeSelected);
        }
        for (const tab of tabs) {
          if (tab.pinned || tab.closing) {
            continue;
          }
          if (membershipOf(tab) == activeId) {
            if (this.ownsHidden(tab)) {
              this.browser.showTab(tab);
            }
          } else if (!tab.hidden && !tab.selected) {
            this.browser.hideTab(tab, HIDDEN_BY);
          }
        }
        let groupVisibilityChanged = false;
        for (const group of this.browser.tabGroups) {
          const allTabs = group.subtreeTabs.filter(
            tab => !tab.pinned && !tab.closing
          );
          const groupWsId = allTabs.length
            ? membershipOf(allTabs[0])
            : workspaceIds.has(group.workspaceId)
              ? group.workspaceId
              : activeId;
          group.workspaceId = groupWsId;
          const shouldHide = groupWsId != activeId;
          if (
            typeof group.hasAttribute === "function" &&
            typeof group.toggleAttribute === "function" &&
            group.hasAttribute("data-workspace-hidden") !== shouldHide
          ) {
            group.toggleAttribute("data-workspace-hidden", shouldHide);
            groupVisibilityChanged = true;
          }
        }
        if (groupVisibilityChanged) {
          this.browser.tabContainer?._invalidateCachedVisibleTabs?.();
        }
        this.render(this.computeCounts(cachedMembership));
        this.browser.updateTitlebar?.();
      });
    } finally {
      this.applying = false;
    }
  }
}

export const TreeTabsWorkspaces = {
  onWindowOpened(window) {
    if (window?.gBrowser && !controllers.has(window)) {
      controllers.set(window, new WorkspaceController(window));
      openingWindows.get(window)?.();
      openingWindows.delete(window);
    }
  },
  getController(window) {
    return controllers.get(window) || null;
  },
  getWorkspaces(window) {
    const controller = controllers.get(window);
    if (!controller || !controller.enabled) {
      return null;
    }
    const counts = controller.computeCounts();
    return {
      active: controller.state.active,
      workspaces: controller.state.workspaces.map(item => {
        const peerCtrls = item.mirror ? views.peers(controller, item.id) : [];
        const mounted = [controller.window, ...peerCtrls.map(p => p.window)];
        return {
          id: item.id,
          name: controller.label(item),
          customName: item.name,
          mirrored: peerCtrls.length > 0,
          mirrorCount: mounted.length,
          windows: mounted.map(w => w.browsingContext?.id).filter(Boolean),
          active: item.id == controller.state.active,
          muted: Boolean(item.muted),
          offline: Boolean(item.offline),
          query: item.query || null,
          count: counts.get(item.id) || 0,
        };
      }),
    };
  },
  getDisplayName(window, id) {
    const controller = controllers.get(window);
    const item = controller?.item(id);
    return item ? controller.label(item) : id;
  },
  getMountedWindows(id) {
    const out = [];
    for (const c of windows) {
      if (!c.window.closed && c.item(id)) {
        out.push(c.window);
      }
    }
    return out;
  },
  isMirrored(id) {
    for (const c of windows) {
      if (!c.window.closed && c.item(id)?.mirror && views.peers(c, id).length > 0) {
        return true;
      }
    }
    return false;
  },
  getMirrorCount(id) {
    return this.getMountedWindows(id).length;
  },
  isMirroredTab(tab) {
    if (!tab || tab.pinned) {
      return false;
    }
    if (isQueryProjectedTab(tab)) {
      return true;
    }
    const c = controllers.get(tab?.documentGlobal);
    return !!c && views.peers(c, c.membership(tab)).length > 0;
  },
  transferWorkspace(window, id, destinationWindow, options = {}) {
    return controllers.get(window)?.transfer(id, destinationWindow, options) ?? false;
  },
  async moveWorkspaceToWindow(window, destinationWindow, id, options = {}) {
    return controllers.get(window)?.transfer(id, destinationWindow, { ...options, mirror: false }) ?? false;
  },
  async mirrorWorkspaceToWindow(window, destinationWindow, id, options = {}) {
    return controllers.get(window)?.transfer(id, destinationWindow, { ...options, mirror: true }) ?? false;
  },
  async _openTransferTargetWindow(srcWin) {
    const dest = srcWin.OpenBrowserWindow({
      private: lazy.PrivateBrowsingUtils.isWindowPrivate(srcWin),
    });
    if (!controllers.has(dest)) {
      await new Promise(resolve => openingWindows.set(dest, resolve));
    }
    return dest;
  },
  async moveWorkspaceToNewWindow(srcWin, id) {
    const ctrl = controllers.get(srcWin);
    if (!ctrl?.item(id)) {
      return null;
    }
    const dest = await this._openTransferTargetWindow(srcWin);
    if (!ctrl.transfer(id, dest, { mirror: false, newWindow: true })) {
      if (!dest.closed) {
        dest.close();
      }
      return null;
    }
    return dest;
  },
  async mirrorWorkspaceToNewWindow(srcWin, id) {
    const ctrl = controllers.get(srcWin);
    if (!ctrl?.item(id)) {
      return null;
    }
    const dest = await this._openTransferTargetWindow(srcWin);
    if (!ctrl.transfer(id, dest, { mirror: true, newWindow: true })) {
      if (!dest.closed) {
        dest.close();
      }
      return null;
    }
    return dest;
  },
  detachMirroredWorkspace(window, id) {
    return controllers.get(window)?.detachView(id) ?? false;
  },
  moveTabsToWorkspace(window, tabs, targetId, options = {}) {
    const controller = controllers.get(window);
    return controller
      ? controller.moveTabsToWorkspace(tabs, targetId, options)
      : false;
  },
  moveGroupToWorkspace(window, group, targetId, options = {}) {
    const controller = controllers.get(window);
    return controller
      ? controller.moveGroupToWorkspace(group, targetId, options)
      : false;
  },
  createWorkspaceWithTabs(window, tabs, options = {}) {
    const controller = controllers.get(window);
    return controller
      ? controller.createWithTabs(tabs, options)
      : Promise.resolve(null);
  },
  renameWorkspace(window, id, name) {
    const controller = controllers.get(window);
    return controller ? controller.renameWorkspace(id, name) : false;
  },
  mergeWorkspace(window, id, targetId = null) {
    const controller = controllers.get(window);
    return controller ? controller.mergeWorkspace(id, targetId) : false;
  },
  switchToWorkspace(window, id) {
    const controller = controllers.get(window);
    if (controller) {
      controller.switchTo(id);
    }
  },
  collapseWorkspaceTabsRecursively(window, id) {
    const controller = controllers.get(window);
    return controller ? controller.collapseWorkspaceTabsRecursively(id) : 0;
  },
  setWorkspaceMuted(window, id, muted) {
    const controller = controllers.get(window);
    return controller ? controller.setWorkspaceMuted(id, muted) : false;
  },
  isWorkspaceMuted(window, id) {
    const controller = controllers.get(window);
    return Boolean(controller?.item(id)?.muted);
  },
  setWorkspaceOffline(window, id, offline) {
    const controller = controllers.get(window);
    return controller ? controller.setWorkspaceOffline(id, offline) : false;
  },
  isWorkspaceOffline(window, id) {
    const controller = controllers.get(window);
    return Boolean(controller?.item(id)?.offline);
  },
  setWorkspaceQuery(window, id, query, options = {}) {
    const controller = controllers.get(window);
    return controller ? controller.setWorkspaceQuery(id, query, options) : null;
  },
  getWorkspaceQuery(window, id) {
    const controller = controllers.get(window);
    return controller?.item(id)?.query || null;
  },
  syncQueryWorkspaces(window, id = null) {
    const controller = controllers.get(window);
    return controller
      ? controller.syncQueryWorkspaces(id)
      : { synced: 0, added: 0, removed: 0 };
  },
  registerBadgeProvider(provider) {
    if (typeof provider === "function") {
      badgeProviders.add(provider);
      this.refreshBadges();
    }
  },
  unregisterBadgeProvider(provider) {
    if (badgeProviders.delete(provider)) {
      this.refreshBadges();
    }
  },
  refreshBadges() {
    for (const c of windows) {
      if (!c.window.closed && c.enabled && !c.restoring) {
        c.render();
      }
    }
  },
};
