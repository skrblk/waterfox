/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../../../..");

function extractMethodSource(source, signature, nextMarker) {
  const start = source.indexOf(signature);
  assert.ok(start >= 0, `Found signature: ${signature}`);
  const end = source.indexOf(nextMarker, start + signature.length);
  assert.ok(end > start, `Found end marker: ${nextMarker}`);
  return source.slice(start, end);
}

test("L-12a: MozTabbrowserTabs debounces rapid second middle-click tab closes pre-close without blocking empty-strip new-tab or deliberate closes", async () => {
  const prefText = await readFile(
    path.join(REPO_ROOT, "waterfox/browser/app/profile/05-treetabs.js"),
    "utf8"
  );
  assert.match(
    prefText,
    /pref\("browser\.tabs\.middleClickCloseDebounceMs",\s*220\);/
  );

  const tabsJs = await readFile(
    path.join(REPO_ROOT, "browser/components/tabbrowser/content/tabs.js"),
    "utf8"
  );
  const methodsBlock = extractMethodSource(
    tabsJs,
    "    _getMiddleClickCloseDebounceMs() {",
    "    on_keydown(event) {"
  );

  let debouncePref = 220;
  let fakeNow = 1000;
  const removedTabs = [];
  const openedTabEvents = [];

  const sandbox = {
    Event: { CAPTURING_PHASE: 1, BUBBLING_PHASE: 3 },
    Services: {
      prefs: {
        getIntPref: (k, d) =>
          k === "browser.tabs.middleClickCloseDebounceMs" ? debouncePref : d,
        getBoolPref: (k, d) =>
          k === "widget.gtk.titlebar-action-middle-click-enabled" ? false : d,
      },
    },
    performance: { now: () => fakeNow },
    Date: { now: () => fakeNow },
    BrowserCommands: {
      openTab(arg) {
        openedTabEvents.push(arg);
      },
    },
    gBrowser: {
      removeTab(tab) {
        removedTabs.push(tab);
      },
      removeMultiSelectedTabs() {
        removedTabs.push("multi");
      },
    },
    isTabGroupLabel: () => false,
    window: {
      windowUtils: {
        getBoundsWithoutFlushing: () => ({ bottom: 120, right: 200, left: 0 }),
      },
    },
  };
  sandbox.globalThis = sandbox;

  const StripClass = vm.runInNewContext(
    `(class {
      #rtlMode = false;
      verticalMode = true;
      visibleTabs = [{ id: "last-visible" }];
      ${methodsBlock}
    })`,
    sandbox
  );

  const strip = new StripClass();
  const tabA = { id: "tab-a", multiselected: false, closest: sel => (sel === "tab" ? tabA : null) };
  const tabB = { id: "tab-b", multiselected: false, closest: sel => (sel === "tab" ? tabB : null) };
  const scrollboxTarget = {
    closest: sel => (sel === "scrollbox" ? {} : null),
  };

  const makeMiddleClick = (target, clientY = 40) => {
    let prevented = false;
    let stopped = false;
    return {
      eventPhase: 3,
      button: 1,
      clientY,
      clientX: 20,
      target,
      originalTarget: target,
      preventDefault() {
        prevented = true;
      },
      stopPropagation() {
        stopped = true;
      },
      get prevented() {
        return prevented;
      },
      get stopped() {
        return stopped;
      },
    };
  };

  // 1. First middle-click closes tabA normally
  const ev1 = makeMiddleClick(tabA);
  strip.on_click(ev1);
  assert.deepEqual(removedTabs, [tabA]);
  assert.equal(ev1.prevented, true);

  // 2. Rapid second middle-click 80ms later (tabB slid under cursor) is suppressed pre-close
  fakeNow = 1080;
  const ev2 = makeMiddleClick(tabB);
  strip.on_click(ev2);
  assert.deepEqual(
    removedTabs,
    [tabA],
    "adjacent tabB must NOT be passed to removeTab during 220ms cooldown"
  );
  assert.equal(ev2.prevented, true);
  assert.equal(ev2.stopped, true);

  // 3. Empty-strip middle-click below last tab still opens a new tab even during cooldown
  fakeNow = 1100;
  const evEmpty = makeMiddleClick(scrollboxTarget, 240);
  strip.on_click(evEmpty);
  assert.equal(openedTabEvents.length, 1);
  assert.equal(openedTabEvents[0].event, evEmpty);

  // 4. Deliberate middle-click after cooldown (> 220ms) closes tabB cleanly
  fakeNow = 1250;
  const ev3 = makeMiddleClick(tabB);
  strip.on_click(ev3);
  assert.deepEqual(removedTabs, [tabA, tabB]);

  // 5. Setting pref to 0 disables debounce completely
  debouncePref = 0;
  fakeNow = 2000;
  strip.on_click(makeMiddleClick(tabA));
  strip.on_click(makeMiddleClick(tabB));
  assert.deepEqual(removedTabs, [tabA, tabB, tabA, tabB]);
});

test("L-12b: gSavePageShortcutPref toggles disabled on #key_savePage live while keeping Browser:SavePage command active", async () => {
  const featuresPref = await readFile(
    path.join(REPO_ROOT, "waterfox/browser/app/profile/03-features.js"),
    "utf8"
  );
  assert.match(
    featuresPref,
    /pref\("waterfox\.shortcuts\.disableSavePage",\s*false\);/
  );

  const browserJs = await readFile(
    path.join(REPO_ROOT, "browser/base/content/browser.js"),
    "utf8"
  );
  const start = browserJs.indexOf("var gSavePageShortcutPref = {");
  assert.ok(start >= 0);
  const block = browserJs.slice(start);

  let prefDisabled = false;
  const observers = new Map();
  const unloadCallbacks = [];
  const makeAttrEl = id => {
    const attrs = new Map();
    return {
      id,
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: k => attrs.get(k) ?? null,
      hasAttribute: k => attrs.has(k),
      removeAttribute: k => attrs.delete(k),
      toggleAttribute: (k, f) => (f ? attrs.set(k, "") : attrs.delete(k)),
    };
  };
  const keySavePage = makeAttrEl("key_savePage");
  const cmdSavePage = makeAttrEl("Browser:SavePage");

  const ctx = vm.createContext({
    Services: {
      prefs: {
        getBoolPref: (k, d) =>
          k === "waterfox.shortcuts.disableSavePage" ? prefDisabled : d,
        addObserver(k, obs) {
          observers.set(k, obs);
        },
        removeObserver(k) {
          observers.delete(k);
        },
      },
    },
    document: {
      readyState: "complete",
      getElementById: id =>
        id === "key_savePage"
          ? keySavePage
          : id === "Browser:SavePage"
            ? cmdSavePage
            : null,
      addEventListener() {},
    },
    window: {
      addEventListener(type, fn) {
        if (type === "unload") {
          unloadCallbacks.push(fn);
        }
      },
    },
  });

  vm.runInContext(block, ctx);
  assert.equal(keySavePage.hasAttribute("disabled"), false);
  assert.equal(observers.has("waterfox.shortcuts.disableSavePage"), true);

  prefDisabled = true;
  observers
    .get("waterfox.shortcuts.disableSavePage")
    .observe(null, "nsPref:changed", "waterfox.shortcuts.disableSavePage");
  assert.equal(keySavePage.getAttribute("disabled"), "true");
  assert.equal(
    cmdSavePage.hasAttribute("disabled"),
    false,
    "File -> Save Page As command must remain enabled when Ctrl+S key is disabled"
  );

  prefDisabled = false;
  observers
    .get("waterfox.shortcuts.disableSavePage")
    .observe(null, "nsPref:changed", "waterfox.shortcuts.disableSavePage");
  assert.equal(keySavePage.hasAttribute("disabled"), false);

  for (const fn of unloadCallbacks) {
    fn();
  }
  assert.equal(observers.has("waterfox.shortcuts.disableSavePage"), false);
});

test("L-12c: about:config preserves values on row Ctrl+C copy and exports filtered JSON and Markdown without file-picker dialogs", async () => {
  const aboutConfigJs = await readFile(
    path.join(REPO_ROOT, "toolkit/components/aboutconfig/content/aboutconfig.js"),
    "utf8"
  );

  const prefDefs = new Map([
    ["waterfox.test.alpha", { type: 128, def: false, user: true, val: true }],
    ["waterfox.test.count", { type: 64, def: 10, user: false, val: 10 }],
    [
      "waterfox.test.pipe_html",
      { type: 32, def: "a", user: true, val: "x | <b>y</b>" },
    ],
    ["other.branch.setting", { type: 128, def: true, user: true, val: false }],
  ]);

  function makeDomEl(tag) {
    const attrs = new Map();
    const listeners = new Map();
    const children = [];
    const classes = new Set();
    let textVal = "";
    const el = {
      nodeType: 1,
      localName: tag.toLowerCase(),
      tagName: tag.toUpperCase(),
      hidden: false,
      disabled: false,
      checked: false,
      value: "",
      dataset: {},
      style: {},
      parentElement: null,
      children,
      get childNodes() {
        return children;
      },
      get firstElementChild() {
        return children[0] || null;
      },
      get nextElementSibling() {
        if (!this.parentElement) {
          return null;
        }
        const siblings = this.parentElement.children;
        const idx = siblings.indexOf(this);
        return idx >= 0 && idx + 1 < siblings.length ? siblings[idx + 1] : null;
      },
      get className() {
        return [...classes].join(" ");
      },
      set className(v) {
        classes.clear();
        for (const token of String(v || "").split(/\s+/).filter(Boolean)) {
          classes.add(token);
        }
      },
      classList: {
        add: c => classes.add(c),
        remove: c => classes.delete(c),
        contains: c => classes.has(c),
        toggle(c, force) {
          const on = force === undefined ? !classes.has(c) : Boolean(force);
          if (on) {
            classes.add(c);
          } else {
            classes.delete(c);
          }
          return on;
        },
      },
      get textContent() {
        return textVal;
      },
      set textContent(v) {
        textVal = String(v ?? "");
        if (textVal === "") {
          children.length = 0;
        }
      },
      append(...nodes) {
        for (const n of nodes) {
          if (n && typeof n === "object") {
            if (n.isFragment) {
              this.append(...n.children);
            } else {
              n.parentElement = this;
              children.push(n);
            }
          }
        }
      },
      appendChild(node) {
        this.append(node);
        return node;
      },
      insertBefore(node, ref) {
        node.parentElement = this;
        const idx = children.indexOf(ref);
        if (idx >= 0) {
          children.splice(idx, 0, node);
        } else {
          children.push(node);
        }
        return node;
      },
      remove() {
        if (!this.parentElement) {
          return;
        }
        const idx = this.parentElement.children.indexOf(this);
        if (idx >= 0) {
          this.parentElement.children.splice(idx, 1);
        }
        this.parentElement = null;
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: k => attrs.get(k) ?? null,
      hasAttribute: k => attrs.has(k),
      removeAttribute: k => attrs.delete(k),
      toggleAttribute: (k, f) => (f ? attrs.set(k, "") : attrs.delete(k)),
      closest(sel) {
        const targets = sel.split(",").map(s => s.trim().toLowerCase());
        let cur = this;
        while (cur) {
          if (targets.includes(cur.localName)) {
            return cur;
          }
          cur = cur.parentElement;
        }
        return null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) {
          listeners.set(type, new Set());
        }
        listeners.get(type).add(fn);
      },
      dispatchEvent(ev) {
        ev.target ??= this;
        for (const fn of [...(listeners.get(ev.type) || [])]) {
          fn(ev);
        }
        return !ev.defaultPrevented;
      },
      click(shiftKey = false) {
        const ev = {
          type: "click",
          target: this,
          shiftKey,
          defaultPrevented: false,
          preventDefault() {
            this.defaultPrevented = true;
          },
        };
        this.dispatchEvent(ev);
      },
      focus() {
        doc.activeElement = this;
      },
      select() {},
    };
    return el;
  }

  const searchEl = makeDomEl("input");
  searchEl.id = "about-config-search";
  const modifiedEl = makeDomEl("input");
  modifiedEl.id = "about-config-show-only-modified";
  const exportJsonBtn = makeDomEl("button");
  exportJsonBtn.id = "about-config-export-json";
  const exportMdBtn = makeDomEl("button");
  exportMdBtn.id = "about-config-export-md";
  const exportStatusEl = makeDomEl("span");
  exportStatusEl.id = "about-config-export-status";
  const prefsTable = makeDomEl("table");
  prefsTable.id = "prefs";
  const showAllBtn = makeDomEl("button");
  showAllBtn.id = "show-all";

  const byId = new Map([
    ["about-config-search", searchEl],
    ["about-config-show-only-modified", modifiedEl],
    ["about-config-export-json", exportJsonBtn],
    ["about-config-export-md", exportMdBtn],
    ["about-config-export-status", exportStatusEl],
    ["prefs", prefsTable],
    ["show-all", showAllBtn],
  ]);

  const templateContent = {
    isFragment: true,
    children: [
      searchEl,
      modifiedEl,
      exportJsonBtn,
      exportMdBtn,
      exportStatusEl,
      prefsTable,
      showAllBtn,
    ],
  };
  byId.set("main", { content: templateContent });

  let copiedToSystemClipboard = "";
  let selectedRowsForRange = [];
  const docListeners = new Map();
  const body = makeDomEl("body");
  const doc = {
    body,
    activeElement: null,
    styleSheets: [{ title: "infop", disabled: false }],
    l10n: { setAttributes() {} },
    getElementById: id => byId.get(id) || null,
    createElement: tag => makeDomEl(tag),
    createDocumentFragment: () => ({
      isFragment: true,
      children: [],
      appendChild(n) {
        this.children.push(n);
      },
    }),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) {
        docListeners.set(type, new Set());
      }
      docListeners.get(type).add(fn);
    },
    dispatchEvent(ev) {
      for (const fn of [...(docListeners.get(ev.type) || [])]) {
        fn(ev);
      }
    },
  };

  const win = {
    __skipAboutConfigClipboardCopy: false,
    addEventListener() {},
    dispatchEvent() {},
    getSelection: () => ({
      isCollapsed: selectedRowsForRange.length === 0,
      rangeCount: selectedRowsForRange.length ? 1 : 0,
      getRangeAt: () => ({
        startContainer: null,
        endContainer: null,
        startOffset: 0,
        endOffset: 0,
        intersectsNode: node => selectedRowsForRange.includes(node),
      }),
    }),
  };

  const Ci = {
    nsIPrefBranch: {
      PREF_INVALID: 0,
      PREF_STRING: 32,
      PREF_INT: 64,
      PREF_BOOL: 128,
    },
    nsIPrefLocalizedString: {},
    nsIClipboardHelper: {},
  };

  const ctx = vm.createContext({
    ChromeUtils: {
      importESModule(spec) {
        if (spec.endsWith("DeferredTask.sys.mjs")) {
          return {
            DeferredTask: class {
              constructor(fn) {
                this.fn = fn;
              }
              arm() {
                this.fn();
              }
              disarm() {}
            },
          };
        }
        return {
          Preferences: {
            get: k => (k === "browser.aboutConfig.showWarning" ? false : null),
            set() {},
          },
        };
      },
    },
    Services: {
      obs: { notifyObservers() {} },
      prefs: {
        getDefaultBranch: () => ({
          getBoolPref: k => prefDefs.get(k).def,
          getIntPref: k => prefDefs.get(k).def,
          getStringPref: k => prefDefs.get(k).def,
        }),
        getChildList: () => [...prefDefs.keys()],
        getPrefType: k => prefDefs.get(k)?.type || 0,
        prefHasUserValue: k => Boolean(prefDefs.get(k)?.user),
        prefIsLocked: () => false,
        getBoolPref: k => prefDefs.get(k).val,
        getIntPref: k => prefDefs.get(k).val,
        getStringPref: k => prefDefs.get(k).val,
        addObserver() {},
        removeObserver() {},
      },
    },
    Cc: {
      "@mozilla.org/widget/clipboardhelper;1": {
        getService: () => ({
          copyString(str) {
            copiedToSystemClipboard = str;
          },
        }),
      },
    },
    Ci,
    CustomEvent: class {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    document: doc,
    window: win,
    setTimeout: () => 1,
    clearTimeout() {},
  });

  vm.runInContext(aboutConfigJs, ctx);
  doc.dispatchEvent({ type: "DOMContentLoaded" });

  // Filter to "waterfox.test" and render rows
  searchEl.value = "waterfox.test";
  searchEl.dispatchEvent({ type: "input" });
  assert.equal(prefsTable.children.length >= 3, true);

  // 1. Copy while #about-config-search <input> is focused must NOT be hijacked
  searchEl.focus();
  selectedRowsForRange = prefsTable.children.slice(0, 3);
  const clipInput = new Map();
  let inputCopyPrevented = false;
  doc.dispatchEvent({
    type: "copy",
    target: searchEl,
    clipboardData: { setData: (k, v) => clipInput.set(k, v) },
    preventDefault() {
      inputCopyPrevented = true;
    },
  });
  assert.equal(inputCopyPrevented, false);
  assert.equal(clipInput.size, 0);

  // 2. Copy with focus on table rows emits exact `pref = value` plain text & semantic HTML table
  doc.activeElement = body;
  const clipMap = new Map();
  let rowCopyPrevented = false;
  doc.dispatchEvent({
    type: "copy",
    target: prefsTable,
    clipboardData: { setData: (k, v) => clipMap.set(k, v) },
    preventDefault() {
      rowCopyPrevented = true;
    },
  });
  assert.equal(rowCopyPrevented, true);
  assert.equal(
    clipMap.get("text/plain"),
    [
      "waterfox.test.alpha = true",
      "waterfox.test.count = 10",
      "waterfox.test.pipe_html = x | <b>y</b>",
    ].join("\n")
  );
  assert.equal(
    clipMap.get("text/html"),
    "<table><tbody>" +
      "<tr><td>waterfox.test.alpha</td><td>true</td></tr>" +
      "<tr><td>waterfox.test.count</td><td>10</td></tr>" +
      "<tr><td>waterfox.test.pipe_html</td><td>x | &lt;b&gt;y&lt;/b&gt;</td></tr>" +
      "</tbody></table>"
  );

  // 3. Check "Show only modified preferences" and click Export JSON & Export Markdown
  modifiedEl.checked = true;
  modifiedEl.dispatchEvent({ type: "change" });

  exportJsonBtn.click();
  const jsonExport = JSON.parse(win.__lastAboutConfigExport.text);
  assert.equal(jsonExport.count, 2);
  assert.equal(jsonExport.onlyModified, true);
  assert.deepEqual(
    jsonExport.preferences.map(p => [p.name, p.value]),
    [
      ["waterfox.test.alpha", true],
      ["waterfox.test.pipe_html", "x | <b>y</b>"],
    ]
  );
  assert.equal(copiedToSystemClipboard, win.__lastAboutConfigExport.text);
  assert.match(exportStatusEl.textContent, /Copied 2 preferences \(JSON\)/);

  exportMdBtn.click();
  assert.equal(win.__lastAboutConfigExport.format, "markdown");
  assert.match(
    win.__lastAboutConfigExport.text,
    /\| `waterfox\.test\.pipe_html` \| `x \\\| <b>y<\/b>` \| String \| modified \|/
  );
});

test("L-12d & L-12f: TreeTabsUI rowHeightPx live binding and O(log N + K) dynamic deep-tab viewport outdent across 1,600 tabs", async () => {
  const prefText = await readFile(
    path.join(REPO_ROOT, "waterfox/browser/app/profile/05-treetabs.js"),
    "utf8"
  );
  assert.match(prefText, /pref\("browser\.tabs\.verticalTabs\.rowHeightPx",\s*0\);/);
  assert.match(
    prefText,
    /pref\("browser\.tabs\.verticalTabs\.tree\.dynamicViewportOutdent",\s*true\);/
  );

  const intPrefs = new Map([
    ["browser.tabs.verticalTabs.tree.indentPx", 16],
    ["browser.tabs.verticalTabs.tree.maxVisualIndentLevel", 5],
    ["browser.tabs.verticalTabs.rowHeightPx", 0],
    ["browser.tabs.verticalTabs.tree.autoAttach", 1],
    ["browser.tabs.verticalTabs.tree.maxDepth", -1],
  ]);
  const boolPrefs = new Map([
    ["browser.tabs.verticalTabs.tree.enabled", true],
    ["browser.tabs.verticalTabs.tree.dynamicViewportOutdent", true],
    ["browser.tabs.verticalTabs.tree.sticky.activeTab", false],
  ]);
  const prefObservers = new Map();
  const obsObservers = new Map();

  const prevGlobals = {
    Services: globalThis.Services,
    ChromeUtils: globalThis.ChromeUtils,
    Localization: globalThis.Localization,
  };

  globalThis.Localization = class {
    formatValueSync(id) {
      return id;
    }
  };
  globalThis.Services = {
    prefs: {
      getBoolPref: (k, d = false) => (boolPrefs.has(k) ? boolPrefs.get(k) : d),
      getIntPref: (k, d = 0) => (intPrefs.has(k) ? intPrefs.get(k) : d),
      setIntPref: (k, v) => intPrefs.set(k, v),
      addObserver(k, obs) {
        if (!prefObservers.has(k)) {
          prefObservers.set(k, new Set());
        }
        prefObservers.get(k).add(obs);
      },
      removeObserver(k, obs) {
        prefObservers.get(k)?.delete(obs);
      },
    },
    obs: {
      addObserver(obs, topic) {
        if (!obsObservers.has(topic)) {
          obsObservers.set(topic, new Set());
        }
        obsObservers.get(topic).add(obs);
      },
      removeObserver(obs, topic) {
        obsObservers.get(topic)?.delete(obs);
      },
      notifyObservers(subj, topic, data) {
        for (const obs of [...(obsObservers.get(topic) || [])]) {
          obs.observe(subj, topic, data);
        }
      },
    },
    droppedLinkHandler: { canDropLink: () => false },
  };

  const lazyModules = {};
  globalThis.ChromeUtils = {
    defineESModuleGetters(target, specifiers) {
      for (const key of Object.keys(specifiers)) {
        Object.defineProperty(target, key, {
          configurable: true,
          get: () => lazyModules[key] || {},
        });
      }
    },
    defineLazyGetter(target, name, fn) {
      Object.defineProperty(target, name, {
        configurable: true,
        get: () => fn(),
      });
    },
  };

  try {
    const serviceMod = await import("../../TreeTabsService.sys.mjs?m25=1");
    const { TreeTabsService } = serviceMod;
    lazyModules.TreeTabsService = TreeTabsService;
    lazyModules.TabIsolation = { canShareTree: () => true };
    lazyModules.SessionStore = {
      getCustomTabValue: () => "",
      setCustomTabValue() {},
      deleteCustomTabValue() {},
    };
    lazyModules.TreeTabsStore = {
      initWindow() {},
      uninitWindow() {},
      isRestorePending: () => false,
      ensureRestoreGuard() {},
      clearRestoreGuard() {},
      tryManualRestore: () => false,
      hasActiveClosedTreeSet: () => false,
      beginClosedTreeSet: () => false,
      finishClosedTreeSet() {},
      getTabGuid: t => t?._guid || "g",
    };
    lazyModules.TreeTabsGroups = {
      isGroupTab: () => false,
      getTemporaryState: () => 0,
      cleanupNeedlessGroupTabs() {},
    };

    const uiMod = await import("../../TreeTabsUI.sys.mjs?m25=1");
    const { TreeTabsUI } = uiMod;

    function makeNode(tag) {
      const attrs = new Map();
      const styles = new Map();
      const listeners = new Map();
      const children = [];
      const classes = new Set();
      return {
        localName: tag,
        tagName: tag,
        hidden: false,
        isConnected: true,
        dataset: new Proxy(
          {},
          {
            get: (_t, prop) =>
              attrs.get(
                "data-" + String(prop).replace(/[A-Z]/g, m => "-" + m.toLowerCase())
              ),
            set: (_t, prop, val) => {
              attrs.set(
                "data-" + String(prop).replace(/[A-Z]/g, m => "-" + m.toLowerCase()),
                String(val)
              );
              return true;
            },
          }
        ),
        classList: {
          add: c => classes.add(c),
          remove: c => classes.delete(c),
          contains: c => classes.has(c),
        },
        style: {
          getPropertyValue: k => styles.get(k) || "",
          setProperty: (k, v) => styles.set(k, String(v)),
          removeProperty: k => styles.delete(k),
        },
        children,
        append(...ns) {
          for (const n of ns) {
            if (n && typeof n === "object") {
              n.parentNode = this;
              children.push(n);
            }
          }
        },
        appendChild(n) {
          this.append(n);
          return n;
        },
        prepend(n) {
          n.parentNode = this;
          children.unshift(n);
        },
        insertBefore(n) {
          this.append(n);
          return n;
        },
        remove() {
          this.isConnected = false;
        },
        querySelector: sel => {
          if (sel === ".waterfox-tree-parent-whisper-text") {
            return children[1] || null;
          }
          return null;
        },
        setAttribute: (k, v) => attrs.set(k, String(v)),
        getAttribute: k => attrs.get(k) ?? null,
        hasAttribute: k => attrs.has(k),
        removeAttribute: k => attrs.delete(k),
        toggleAttribute: (k, f) =>
          (f === undefined ? !attrs.has(k) : Boolean(f))
            ? (attrs.set(k, ""), true)
            : (attrs.delete(k), false),
        contains(other) {
          return other === this || children.includes(other);
        },
        addEventListener(type, fn) {
          if (!listeners.has(type)) {
            listeners.set(type, new Set());
          }
          listeners.get(type).add(fn);
        },
        removeEventListener(type, fn) {
          listeners.get(type)?.delete(fn);
        },
        dispatch(type, extra = {}) {
          const ev = {
            type,
            target: this,
            currentTarget: this,
            preventDefault() {},
            stopPropagation() {},
            stopImmediatePropagation() {},
            ...extra,
          };
          for (const l of [...(listeners.get(type) || [])]) {
            if (typeof l === "function") {
              l(ev);
            } else {
              l.handleEvent(ev);
            }
          }
        },
      };
    }

    let scrollTop = 0;
    let rowHeight = 32;
    const VIEWPORT_HEIGHT = 320; // ~10 visible rows out of 1,600!
    const scrolledIntoViewCalls = [];

    const scrollbox = makeNode("scrollbox");
    Object.defineProperty(scrollbox, "scrollTop", {
      get: () => scrollTop,
      set: v => {
        scrollTop = v;
      },
    });
    scrollbox.scrollTopMax = 50000;
    scrollbox.getBoundingClientRect = () => ({
      top: 0,
      bottom: VIEWPORT_HEIGHT,
      left: 0,
      right: 220,
      width: 220,
      height: VIEWPORT_HEIGHT,
    });

    const verticalTabsBox = makeNode("vbox");
    verticalTabsBox.id = "vertical-tabs";
    verticalTabsBox.getBoundingClientRect = () => ({
      top: 0,
      bottom: VIEWPORT_HEIGHT,
      left: 0,
      right: 220,
      width: 220,
      height: VIEWPORT_HEIGHT,
    });

    const tabContainer = makeNode("tabs");
    tabContainer.verticalMode = true;
    tabContainer.setAttribute("orient", "vertical");
    tabContainer.setAttribute("expanded", "");
    tabContainer.arrowScrollbox = {
      scrollbox,
      contains: () => true,
    };
    tabContainer.allSplitViews = [];
    tabContainer._canAdvanceToTab = () => true;
    tabContainer._invalidateCachedVisibleTabs = () => {};
    verticalTabsBox.appendChild(tabContainer);

    let win = null;
    const tabs = [];
    for (let i = 0; i < 1600; i++) {
      const t = makeNode("tab");
      t.classList.add("tabbrowser-tab");
      t._guid = `tab-${i}`;
      t._tPos = i;
      t.label = `Tab ${i}`;
      t.pinned = false;
      t.closing = false;
      t.hidden = false;
      t.visible = true;
      t.linkedPanel = `panel-${i}`;
      t.linkedBrowser = { audioMuted: false };
      const idx = i;
      t.getBoundingClientRect = () => {
        const top = idx * rowHeight - scrollTop;
        const effLvl = Math.max(
          0,
          (Number(t.style.getPropertyValue("--tree-raw-level")) || 0) -
            (Number(verticalTabsBox.style.getPropertyValue("--tree-viewport-base-level")) || 0)
        );
        const left = Math.min(5, effLvl) * 16;
        return {
          top,
          bottom: top + rowHeight,
          left,
          right: 220,
          width: 220 - left,
          height: rowHeight,
        };
      };
      t.scrollIntoView = opts => {
        scrolledIntoViewCalls.push({ tab: t, opts });
      };
      tabs.push(t);
    }

    const parentGroup = {
      parentTab: tabs[803],
      groupDepth: 0,
      tabs: [tabs[804]],
      style: makeNode("tab-group").style,
      setAttribute() {},
      getAttribute: () => null,
      hasAttribute: () => false,
      removeAttribute() {},
      toggleAttribute() {},
    };

    win = {
      closed: false,
      Event: { CAPTURING_PHASE: 1, BUBBLING_PHASE: 3 },
      ResizeObserver: class {
        observe() {}
        disconnect() {}
      },
      MutationObserver: class {
        constructor(cb) {
          win._orientMutationCb = cb;
        }
        observe() {}
        disconnect() {}
      },
      requestAnimationFrame: fn => {
        fn();
        return 1;
      },
      cancelAnimationFrame() {},
      setTimeout: fn => {
        win._lastTimerFn = fn;
        return 1;
      },
      clearTimeout() {},
      getComputedStyle: () => ({ direction: "ltr", transform: "none" }),
      addEventListener() {},
      removeEventListener() {},
      document: {
        getElementById: id => (id === "vertical-tabs" ? verticalTabsBox : null),
        createElementNS: (_ns, tag) => makeNode(tag),
      },
      gBrowser: {
        tabs,
        tabGroups: [parentGroup],
        selectedTab: tabs[0],
        tabContainer,
        TreeTabsService,
        isTab: el => el?.localName === "tab",
        isTabGroupLabel: () => false,
        isSplitViewWrapper: () => false,
      },
    };
    for (const t of tabs) {
      t.documentGlobal = win;
      t.container = tabContainer;
    }

    TreeTabsUI.onWindowOpened(win);
    const ctrl = TreeTabsUI.getController(win);
    assert.ok(ctrl);

    // Build a deep subtree at rows 800..830:
    // 800 (L0) -> 801 (L1) -> 802 (L2) -> 803 (L3) -> 804..825 (L4..L6)
    TreeTabsService.attachTab(tabs[801], tabs[800]);
    TreeTabsService.attachTab(tabs[802], tabs[801]);
    TreeTabsService.attachTab(tabs[803], tabs[802]);
    for (let i = 804; i <= 812; i++) {
      TreeTabsService.attachTab(tabs[i], tabs[803]); // L4
    }
    for (let i = 813; i <= 822; i++) {
      TreeTabsService.attachTab(tabs[i], tabs[812]); // L5
    }
    for (let i = 823; i <= 830; i++) {
      TreeTabsService.attachTab(tabs[i], tabs[822]); // L6
    }

    const notifyPref = name => {
      for (const obs of [...(prefObservers.get(name) || [])]) {
        obs.observe(null, "nsPref:changed", name);
      }
    };

    // --- L-12d: Configurable Vertical Tab Row Height ---
    assert.equal(verticalTabsBox.style.getPropertyValue("--tab-min-height"), "");
    assert.equal(verticalTabsBox.hasAttribute("data-custom-row-height"), false);

    intPrefs.set("browser.tabs.verticalTabs.rowHeightPx", 22);
    rowHeight = 22;
    notifyPref("browser.tabs.verticalTabs.rowHeightPx");
    assert.equal(verticalTabsBox.style.getPropertyValue("--tab-min-height"), "22px");
    assert.equal(verticalTabsBox.getAttribute("data-custom-row-height"), "22");
    assert.equal(tabContainer.style.getPropertyValue("--tab-min-height"), "22px");

    // Clamping lower/upper bounds (18..48) and 0 stock reset
    intPrefs.set("browser.tabs.verticalTabs.rowHeightPx", 12);
    notifyPref("browser.tabs.verticalTabs.rowHeightPx");
    assert.equal(verticalTabsBox.style.getPropertyValue("--tab-min-height"), "18px");

    intPrefs.set("browser.tabs.verticalTabs.rowHeightPx", 0);
    rowHeight = 32;
    notifyPref("browser.tabs.verticalTabs.rowHeightPx");
    assert.equal(verticalTabsBox.style.getPropertyValue("--tab-min-height"), "");
    assert.equal(verticalTabsBox.hasAttribute("data-custom-row-height"), false);

    // --- L-12f: Dynamic Deep-Tab Viewport Outdent ---
    // 1. Top of strip (L0 visible): baseLevel === 0
    scrollTop = 0;
    const topRes = ctrl.updateViewportOutdentNow();
    assert.equal(topRes.baseLevel, 0);
    assert.equal(
      verticalTabsBox.style.getPropertyValue("--tree-viewport-base-level"),
      ""
    );

    // 2. Scrolled deep into rows 805..825 (only L4..L6 visible -> minVisibleDepth = 4 -> baseLevel = 3!)
    scrollTop = 806 * rowHeight;
    scrollbox.dispatch("scrollend");
    const deepRes = ctrl.updateViewportOutdentNow();
    assert.equal(
      deepRes.baseLevel,
      3,
      "minVisibleDepth=4 must outdent by baseLevel = 4 - 1 = 3 (preserving 1 gutter step)"
    );
    assert.ok(
      deepRes.inspectedRows < 80,
      `O(log N + K) viewport scan must inspect < 80 of 1,600 rows (actual: ${deepRes.inspectedRows})`
    );
    assert.equal(
      verticalTabsBox.style.getPropertyValue("--tree-viewport-base-level"),
      "3"
    );
    // True phase colors stay bound to true depth, never shifted!
    assert.equal(tabs[805].getAttribute("data-tree-phase"), "3"); // L4 -> (4-1)%4 = 3
    assert.equal(tabs[815].getAttribute("data-tree-phase"), "0"); // L5 -> (5-1)%4 = 0
    assert.equal(tabs[825].getAttribute("data-tree-phase"), "1"); // L6 -> (6-1)%4 = 1
    // Attached group indent CSS expression subtracts --tree-viewport-base-level
    assert.match(
      parentGroup.style.getPropertyValue("--group-effective-indent"),
      /--tree-viewport-base-level/
    );

    // 3. Ancestor jump pill « L3 is visible and clicking it scrolls smoothly to off-screen ancestor
    assert.ok(ctrl._outdentPillEl && !ctrl._outdentPillEl.hidden);
    assert.equal(ctrl._outdentPillEl.textContent, "\u00ab L3");
    ctrl._outdentPillEl.dispatch("click");
    assert.equal(scrolledIntoViewCalls.length, 1);
    assert.equal(scrolledIntoViewCalls[0].tab, tabs[802]); // L2 ancestor right above outdented L4..L6 view
    assert.equal(scrolledIntoViewCalls[0].opts.behavior, "smooth");

    // 4. Hysteresis: 3px boundary nudge inside [-8px, +4px] deadband does NOT jitter baseLevel
    scrollTop = 804 * rowHeight - 3; // tabs[803] (L3) protrudes only 3px (< 4px inner hysteresis)
    assert.equal(ctrl.updateViewportOutdentNow().baseLevel, 3);

    // 5. Horizontal drag drop-column math & gutter rail click add + baseLevel, and active drag freezes baseLevel
    assert.equal(
      win.TreeTabsDnD.resolveDropColumnLevel(1, { minLevel: 0, maxLevel: 8 }),
      4,
      "visual drop column 1 + baseLevel 3 must target true tree level 4"
    );
    tabContainer.setAttribute("movingtab", "");
    scrollTop = 0; // Even if viewport scrolled to L0 mid-drag, baseLevel stays frozen!
    const dragFrozen = ctrl.updateViewportOutdentNow();
    assert.equal(dragFrozen.frozen, true);
    assert.equal(dragFrozen.baseLevel, 3);
    tabContainer.removeAttribute("movingtab");

    // 6. Hover-after-close freeze keeps rows stationary until mouseleave
    scrollTop = 806 * rowHeight;
    ctrl.updateViewportOutdentNow();
    assert.equal(ctrl._viewportBaseLevel, 3);
    ctrl._hoveredTreeTab = tabs[806];
    tabContainer.dispatch("TabClose", { target: tabs[806] });
    scrollTop = 0;
    assert.equal(ctrl.updateViewportOutdentNow().frozen, true);
    assert.equal(ctrl._viewportBaseLevel, 3);
    tabContainer.dispatch("mouseleave");
    assert.equal(ctrl._viewportBaseLevel, 0);

    // 7. Turning pref off resets baseLevel to 0 immediately
    scrollTop = 806 * rowHeight;
    ctrl.updateViewportOutdentNow();
    assert.equal(ctrl._viewportBaseLevel, 3);
    boolPrefs.set("browser.tabs.verticalTabs.tree.dynamicViewportOutdent", false);
    notifyPref("browser.tabs.verticalTabs.tree.dynamicViewportOutdent");
    assert.equal(ctrl._viewportBaseLevel, 0);
    assert.equal(
      verticalTabsBox.style.getPropertyValue("--tree-viewport-base-level"),
      ""
    );

    TreeTabsUI.onWindowClosed(win);
  } finally {
    for (const [k, v] of Object.entries(prevGlobals)) {
      if (v === undefined) {
        delete globalThis[k];
      } else {
        globalThis[k] = v;
      }
    }
  }
});

test("L-12e: Secondary Niri window + New Tab stays strictly in owning window and pre-commit crashed tabs preserve requested URL through revive", async () => {
  // Part A: Multi-window BrowserCommands.openTab + URILoadingHelper target-window affinity
  const commandsJs = await readFile(
    path.join(REPO_ROOT, "browser/base/content/browser-commands.js"),
    "utf8"
  );
  const openTabMethod = extractMethodSource(
    commandsJs,
    "  openTab({ event, url } = {}) {",
    "  openFileWindow() {"
  );
  const uriHelperSrc = await readFile(
    path.join(REPO_ROOT, "browser/modules/URILoadingHelper.sys.mjs"),
    "utf8"
  );

  const makeBrowserWindow = name => {
    const addedTabs = [];
    let focusCalls = 0;
    const win = {
      name,
      closed: false,
      BROWSER_NEW_TAB_URL: "about:newtab",
      toolbar: { visible: true },
      focus() {
        focusCalls++;
      },
      get focusCalls() {
        return focusCalls;
      },
      isBlankPageURL: u => u === "about:newtab" || u === "about:blank",
      document: {
        activeElement: null,
        documentElement: {
          getAttribute: attr => (attr === "windowtype" ? "navigator:browser" : null),
          hasAttribute: () => false,
        },
      },
      gURLBar: {
        inputField: {},
        controller: { engagementEvent: { handleBounceEventTrigger() {} } },
      },
      FirefoxViewHandler: { tab: null },
      gBrowser: {
        tabs: addedTabs,
        selectedTab: { pinned: false },
        selectedBrowser: { focus() {} },
        addTab(url, opts) {
          const tab = {
            ownerWin: name,
            url,
            opts,
            linkedBrowser: { focus() {} },
          };
          addedTabs.push(tab);
          return tab;
        },
      },
    };
    win.top = win;
    return win;
  };

  const win1 = makeBrowserWindow("win1-primary-monitor");
  const win2 = makeBrowserWindow("win2-secondary-niri-monitor");

  const uriCtx = vm.createContext({
    URL,
    Object,
    Boolean,
    String,
    Number,
    Error,
    Promise,
    Ci: {
      nsIReferrerInfo: { EMPTY: 0 },
      nsIScriptSecurityManager: { DEFAULT_USER_CONTEXT_ID: 0 },
      nsIURI: class {},
    },
    Services: {
      obs: { notifyObservers() {} },
      prefs: { getBoolPref: () => false, getIntPref: () => 0 },
      scriptSecurityManager: {
        getSystemPrincipal: () => ({ isSystemPrincipal: true }),
        createNullPrincipal: () => ({ isNullPrincipal: true }),
      },
    },
    PrivateBrowsingUtils: { isWindowPrivate: () => false },
    BrowserUtils: {
      getRootEvent: e => e,
      whereToOpenLink: () => "tab",
      willLoadInBackground: () => false,
    },
    Components: {
      Constructor: () => function () {},
    },
    ChromeUtils: {
      defineLazyGetter(target, name, fn) {
        Object.defineProperty(target, name, {
          configurable: true,
          enumerable: true,
          get: fn,
        });
      },
      importESModule: () => ({
        AppConstants: { platform: "linux" },
        XPCOMUtils: { defineLazyPreferenceGetter() {} },
      }),
      defineESModuleGetters(target) {
        // Simulate Niri multi-monitor where getTopWindow() still points to win1!
        target.BrowserWindowTracker = {
          getTopWindow: () => win1,
          orderedWindows: [win1, win2],
        };
        target.AboutNewTab = { willNotifyUser: false };
        target.BackgroundTabDeferral = {
          resolveOpenerURI: () => null,
          shouldDeferBackgroundLoad: () => false,
        };
        target.ReferrerInfo = function () {};
        target.TabIsolation = { resolveContext: () => 0 };
      },
    },
  });

  const uriTransformed =
    uriHelperSrc
      .replace(/^import\s+[\s\S]*?from\s+["'][^"']+["'];?/gm, "")
      .replace(/export\s+const\s+URILoadingHelper\s*=/, "globalThis.URILoadingHelper =") +
    "\n;globalThis.URILoadingHelper;";
  const URILoadingHelper = vm.runInContext(uriTransformed, uriCtx);

  const wireCommandsFor = w => {
    const cmdCtx = vm.createContext({
      window: w,
      BROWSER_NEW_TAB_URL: "about:newtab",
      gMiddleClickNewTabUsesPasteboard: false,
      BrowserUtils: { whereToOpenLink: () => "tab" },
      Services: {
        prefs: { getBoolPref: () => false },
        obs: { notifyObservers() {} },
        scriptSecurityManager: {
          getSystemPrincipal: () => ({ isSystemPrincipal: true }),
        },
      },
      openTrustedLinkIn(url, where, params) {
        URILoadingHelper.openLinkIn(w, url, where, {
          ...params,
          triggeringPrincipal: { isSystemPrincipal: true },
        });
      },
      Promise,
    });
    w.BrowserCommands = vm.runInContext(`({ ${openTabMethod} })`, cmdCtx);
  };
  wireCommandsFor(win1);
  wireCommandsFor(win2);

  // Clicking + New Tab in win2 (even if BrowserWindowTracker.getTopWindow() === win1,
  // and even if dispatched via win1's command listener with an event targeting win2's button!)
  const win2NewTabButton = { id: "tabs-newtab-button", ownerGlobal: win2 };
  win2.BrowserCommands.openTab({
    event: { button: 0, target: win2NewTabButton },
  });
  await Promise.resolve();
  assert.equal(
    win2.gBrowser.tabs.length,
    1,
    "New tab clicked in secondary Niri window must be created in win2"
  );
  assert.equal(
    win1.gBrowser.tabs.length,
    0,
    "Primary monitor win1 must NOT steal win2's new tab"
  );
  assert.equal(win2.focusCalls >= 1, true);

  // Even cross-window command dispatch with sourceEvent targeting win2 routes strictly to win2
  win1.BrowserCommands.openTab({
    event: { button: 0, sourceEvent: { target: win2NewTabButton } },
  });
  await Promise.resolve();
  assert.equal(win2.gBrowser.tabs.length, 2);
  assert.equal(win1.gBrowser.tabs.length, 0);

  // Part B: Pre-commit crashed tab preserves uncommitted destination URL through crash & display/revive
  const ssSrc = await readFile(
    path.join(REPO_ROOT, "browser/components/sessionstore/SessionStore.sys.mjs"),
    "utf8"
  );
  const preserveMethod = extractMethodSource(
    ssSrc,
    "  _preserveUncommittedPendingStateOnCrash(browser, tab = null) {",
    "  _markTabCrashed(browser"
  );
  const displayMethod = extractMethodSource(
    ssSrc,
    "  getCrashedTabDisplayInfo(tab, tabData = null) {",
    "  _showPersistedCrashedTab(tab"
  );

  const cacheMap = new Map();
  const ssCtx = vm.createContext({
    Array,
    Boolean,
    Number,
    String,
    Math,
    TAB_LAZY_STATES: new WeakMap(),
    TAB_CUSTOM_VALUES: new WeakMap(),
    Services: {
      scriptSecurityManager: {
        createNullPrincipal: ({ userContextId }) => ({
          isNullPrincipal: true,
          userContextId,
        }),
      },
    },
    lazy: {
      TabStateCache: {
        get: key => cacheMap.get(key) || null,
        update(key, patch) {
          cacheMap.set(key, { ...(cacheMap.get(key) || {}), ...patch });
        },
      },
      TabState: {
        collect: tab => cacheMap.get(tab.linkedBrowser.permanentKey) || { entries: [] },
      },
      E10SUtils: {
        serializePrincipal: p => JSON.stringify(p),
        serializeReferrerInfo: r => JSON.stringify(r),
        serializePolicyContainer: c => JSON.stringify(c),
      },
    },
  });
  const CrashHelper = vm.runInContext(
    `({ ${preserveMethod}\n${displayMethod} })`,
    ssCtx
  );

  const permanentKey = {};
  const uncommittedBrowser = {
    permanentKey,
    currentURI: { spec: "about:blank" },
    userTypedValue: "https://example.org/middle-clicked-before-commit",
    userTypedClear: 2,
    browsingContext: {
      sessionHistory: { count: 0 },
      mostRecentLoadingSessionHistoryEntry: null,
    },
  };
  const uncommittedTab = {
    label: "New Tab",
    userContextId: 0,
    _policyInitialURL: "https://example.org/middle-clicked-before-commit",
    linkedBrowser: uncommittedBrowser,
  };
  uncommittedBrowser.documentGlobal = {
    gBrowser: { getTabForBrowser: () => uncommittedTab },
  };

  CrashHelper._preserveUncommittedPendingStateOnCrash(
    uncommittedBrowser,
    uncommittedTab
  );
  // Simulate reviveCrashedTab / about:tabcrashed wiping browser.userTypedValue on about:blank load
  uncommittedBrowser.userTypedValue = null;
  uncommittedBrowser.userTypedClear = 0;

  const cachedAfterCrash = cacheMap.get(permanentKey);
  assert.ok(cachedAfterCrash);
  assert.equal(
    cachedAfterCrash.entries[0].url,
    "https://example.org/middle-clicked-before-commit"
  );
  assert.equal(
    cachedAfterCrash.userTypedValue,
    "https://example.org/middle-clicked-before-commit"
  );
  const displayInfo = CrashHelper.getCrashedTabDisplayInfo(uncommittedTab);
  assert.equal(
    displayInfo.url,
    "https://example.org/middle-clicked-before-commit"
  );
});
