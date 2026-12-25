/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import * as Resolver from "../../MiddleClickResolver.sys.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../../../..");

function loadESMInVM(relPath, { imports = {}, globals = {} } = {}) {
  const fullPath = path.join(REPO_ROOT, relPath);
  const raw = fs.readFileSync(fullPath, "utf8");
  const lines = raw.split(/\r?\n/);
  const out = [];
  const exportedNames = [];
  let inImport = false;
  let importBuf = "";

  const flushImport = stmt => {
    const m = /^import\s+([\s\S]+?)\s+from\s+["']([^"']+)["'];?$/.exec(
      stmt.trim()
    );
    if (!m) {
      throw new Error(`Unsupported import in ${relPath}: ${stmt}`);
    }
    const spec = m[2];
    const binding = m[1].trim();
    if (binding.startsWith("{")) {
      const inner = binding
        .slice(1, -1)
        .split(",")
        .map(s => s.trim())
        .filter(Boolean)
        .map(s => s.replace(/\s+as\s+/, ": "))
        .join(", ");
      out.push(`const { ${inner} } = __imports[${JSON.stringify(spec)}];`);
    } else if (binding.startsWith("* as ")) {
      const name = binding.slice(5).trim();
      out.push(`const ${name} = __imports[${JSON.stringify(spec)}];`);
    } else {
      out.push(`const ${binding} = __imports[${JSON.stringify(spec)}].default;`);
    }
  };

  for (const line of lines) {
    if (inImport) {
      importBuf += " " + line;
      if (line.includes(";") || /\bfrom\s+["'][^"']+["']\s*$/.test(line)) {
        flushImport(importBuf);
        inImport = false;
        importBuf = "";
      }
      continue;
    }
    if (/^\s*import\s+/.test(line)) {
      if (line.includes(";") || /\bfrom\s+["'][^"']+["']\s*$/.test(line)) {
        flushImport(line);
      } else {
        inImport = true;
        importBuf = line;
      }
      continue;
    }
    let replaced = line;
    const expMatch = /^export\s+(?:async\s+)?(function|class|const|let|var)\s+([A-Za-z0-9_$]+)/.exec(
      line
    );
    if (expMatch) {
      exportedNames.push(expMatch[2]);
      replaced = line.replace(/^export\s+/, "");
    }
    out.push(replaced);
  }

  const transformed = `${out.join("\n")}\n;__exports = { ${exportedNames.join(", ")} };`;
  const sandbox = {
    URL,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Promise,
    WeakMap,
    Map,
    Set,
    Symbol,
    Math,
    Date,
    Object,
    Array,
    Number,
    String,
    Boolean,
    RegExp,
    Error,
    TypeError,
    __imports: imports,
    __exports: {},
    ...globals,
  };
  vm.createContext(sandbox);
  vm.runInContext(transformed, sandbox, { filename: fullPath });
  return { exports: sandbox.__exports, sandbox };
}

function makeMockDom(href = "https://fixture.example/dir/page") {
  const loc = new URL(href);
  const location = {
    get href() {
      return loc.href;
    },
    get origin() {
      return loc.origin;
    },
    get protocol() {
      return loc.protocol;
    },
    get pathname() {
      return loc.pathname;
    },
    get search() {
      return loc.search;
    },
    get hash() {
      return loc.hash;
    },
  };
  const doc = {
    baseURI: href,
    location,
    designMode: "off",
    readyState: "complete",
    visibilityState: "visible",
    children: [],
    _byId: new Map(),
    _canonical: null,
    getElementById(id) {
      return this._byId.get(id) || null;
    },
    querySelector(sel) {
      if (sel.includes("canonical")) {
        return this._canonical ? { href: this._canonical } : null;
      }
      return this.querySelectorAll(sel)[0] || null;
    },
    querySelectorAll(sel) {
      return queryTree(this.children, sel);
    },
  };
  const win = {
    location,
    document: doc,
    performance: { now: () => 1000 },
    get top() {
      return win;
    },
  };
  doc.defaultView = win;

  function matchesSimple(el, sel) {
    const s = sel.trim();
    if (s === "*") {
      return true;
    }
    if (s === "a, area") {
      return el.localName === "a" || el.localName === "area";
    }
    if (s === '[role="link" i]') {
      return (el.getAttribute("role") || "").toLowerCase() === "link";
    }
    if (s === "[aria-current],[class]") {
      return el.getAttribute("aria-current") !== null || el.getAttribute("class") !== null;
    }
    if (s === 'a,button,[role="button"],span,li') {
      return (
        ["a", "button", "span", "li"].includes(el.localName) ||
        el.getAttribute("role") === "button"
      );
    }
    if (s === ":disabled") {
      return el.getAttribute("disabled") !== null;
    }
    return el.localName === s.toLowerCase();
  }

  function queryTree(roots, sel, acc = []) {
    for (const child of roots) {
      if (matchesSimple(child, sel)) {
        acc.push(child);
      }
      if (child.children?.length) {
        queryTree(child.children, sel, acc);
      }
    }
    return acc;
  }

  function createElement(
    tag,
    attrs = {},
    { parent = null, root = doc, namespaceURI = Resolver.HTML_NS, textContent = "" } = {}
  ) {
    const attrMap = new Map(Object.entries(attrs));
    const el = {
      nodeType: 1,
      localName: tag.toLowerCase(),
      tagName: tag.toUpperCase(),
      namespaceURI,
      ownerDocument: doc,
      parentNode: parent || root,
      parentElement: parent,
      children: [],
      isConnected: true,
      isContentEditable: false,
      textContent,
      shadowRoot: null,
      openOrClosedShadowRoot: null,
      get attributes() {
        return Array.from(attrMap.entries()).map(([name, value]) => ({
          name,
          value: String(value),
        }));
      },
      getAttribute(name) {
        return attrMap.has(name) ? String(attrMap.get(name)) : null;
      },
      setAttribute(name, value) {
        attrMap.set(name, String(value));
        if (name === "id") {
          doc._byId.set(String(value), el);
        }
      },
      removeAttribute(name) {
        attrMap.delete(name);
      },
      getAttributeNS(_ns, name) {
        return attrMap.has("xlink:" + name) ? String(attrMap.get("xlink:" + name)) : null;
      },
      getRootNode() {
        return root;
      },
      matches(sel) {
        return matchesSimple(el, sel);
      },
      querySelectorAll(sel) {
        return queryTree(el.children, sel);
      },
      get flattenedTreeParentNode() {
        if (el.parentElement) {
          return el.parentElement;
        }
        if (root && root !== doc && root.host) {
          return root.host;
        }
        return doc;
      },
    };
    if (attrMap.has("id")) {
      doc._byId.set(String(attrMap.get("id")), el);
    }
    if (parent) {
      parent.children.push(el);
    } else if (root && Array.isArray(root.children)) {
      root.children.push(el);
    }
    return el;
  }

  function attachShadow(host, mode = "closed") {
    const shadow = {
      host,
      mode,
      children: [],
      getElementById(id) {
        return queryTree(this.children, "*").find(n => n.getAttribute("id") === id) || null;
      },
      querySelectorAll(sel) {
        return queryTree(this.children, sel);
      },
    };
    host.openOrClosedShadowRoot = shadow;
    host.shadowRoot = mode === "open" ? shadow : null;
    return shadow;
  }

  return { doc, win, ctx: { window: win, document: doc }, createElement, attachShadow };
}

test("shared Core MMB modules remain hostname-free and free of non-core static imports", () => {
  const files = [
    "waterfox/browser/components/tabbrowser/MiddleClickResolver.sys.mjs",
    "waterfox/browser/components/tabbrowser/MiddleClickSmartOpenChild.sys.mjs",
    "waterfox/browser/components/tabbrowser/MiddleClickSmartOpenParent.sys.mjs",
  ];
  const allowedUrlHostRe =
    /^(?:(?:www\.)?mozilla\.org|(?:www\.)?w3\.org|(?:[a-z0-9-]+\.)*example\.(?:com|org|net)|(?:[a-z0-9-]+\.)*(?:example|invalid|test))$/i;
  const allowedStaticImports = new Set([
    "resource://gre/modules/XPCOMUtils.sys.mjs",
    "resource:///modules/MiddleClickResolver.sys.mjs",
    "resource:///modules/MiddleClickSmartOpenChild.sys.mjs",
    "resource:///modules/MiddleClickSmartOpenParent.sys.mjs",
  ]);
  for (const rel of files) {
    const src = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
    for (const m of src.matchAll(/\bhttps?:\/\/([a-z0-9.-]+)/gi)) {
      const host = m[1].replace(/\.+$/, "");
      assert.equal(
        allowedUrlHostRe.test(host),
        true,
        `Shared module ${rel} must not hardcode third-party URL host "${host}"`
      );
    }
    for (const m of src.matchAll(/^\s*import\s+[^"']*["']([^"']+)["']/gm)) {
      assert.equal(
        allowedStaticImports.has(m[1]),
        true,
        `Shared module ${rel} must only statically import public core modules (found "${m[1]}")`
      );
    }
  }
});

test("MiddleClickResolver: closed Shadow DOM piercing for native links, child-link unwrap, and role=link replay", () => {
  const dom = makeMockDom("https://components.example/feed");

  // 1. Native <a> inside a CLOSED shadow root
  const host1 = dom.createElement("x-link-host");
  const closed1 = dom.attachShadow(host1, "closed");
  const innerA = dom.createElement("a", { href: "/article/42" }, { root: closed1 });
  const innerSpan = dom.createElement("span", {}, { parent: innerA, root: closed1, textContent: "Read" });

  assert.equal(host1.shadowRoot, null, "Shadow root must be closed");
  const nativeTarget = Resolver.resolveMiddleClickTarget(
    { target: host1, composedTarget: innerSpan },
    dom.ctx
  );
  assert.deepEqual(nativeTarget, {
    element: innerA,
    href: "https://components.example/article/42",
    native: true,
  });

  // 2. role="link" wrapper whose unique child <a> lives inside a CLOSED shadow root
  const card = dom.createElement("x-card", { role: "link" });
  const cardShadow = dom.attachShadow(card, "closed");
  dom.createElement("a", { href: "/card/99" }, { root: cardShadow });
  const cardLabel = dom.createElement("span", {}, { parent: card, textContent: "Card title" });

  const unwrapped = Resolver.resolveMiddleClickTarget(
    { target: cardLabel, composedTarget: cardLabel },
    dom.ctx
  );
  assert.deepEqual(unwrapped, {
    element: card,
    href: "https://components.example/card/99",
    native: false,
  });

  // 3. URL-less role="link" inside a CLOSED shadow root -> fingerprint & match via openOrClosedShadowRoot
  const shell = dom.createElement("x-shell", { "data-panel": "accounts" });
  const closedShell = dom.attachShadow(shell, "closed");
  const roleLink = dom.createElement(
    "div",
    { role: "link", "data-account-id": "acct-7" },
    { root: closedShell, textContent: "Work Account" }
  );

  const replayTarget = Resolver.resolveMiddleClickTarget(
    { target: shell, composedTarget: roleLink },
    dom.ctx
  );
  assert.ok(replayTarget?.replay, "Expected replay fingerprint through closed Shadow DOM");
  assert.equal(replayTarget.href, "https://components.example/feed");
  assert.equal(replayTarget.replay.shadowPath.length, 1);
  assert.equal(replayTarget.replay.shadowPath[0].tag, "x-shell");

  const matched = Resolver.matchReplayFingerprint(replayTarget.replay, dom.ctx);
  assert.equal(matched.status, "unique");
  assert.equal(matched.element, roleLink);
});

test("MiddleClickResolver: declared precedence, Base64, guards, designMode, and multilingual pagination", () => {
  const dom = makeMockDom("https://shop.example/items?page=3&sort=asc");
  dom.doc._canonical = "https://shop.example/items?page=3&sort=asc";

  // Base64 obfuscated data-href
  const b64 = Buffer.from("https://dest.example/path?a=1").toString("base64");
  const obf = dom.createElement("div", { "data-href": b64 });
  assert.equal(
    Resolver.resolveMiddleClickTarget({ target: obf }, dom.ctx)?.href,
    "https://dest.example/path?a=1"
  );

  // Invalid data-mmb-href is a hard boundary (never falls through to enclosing data-href)
  const outer = dom.createElement("div", { "data-href": "/outer" });
  const badInner = dom.createElement("div", { "data-mmb-href": "javascript:alert(1)" }, { parent: outer });
  assert.equal(Resolver.resolveMiddleClickTarget({ target: badInner }, dom.ctx), null);

  // Own-page share payload blocked
  const share = dom.createElement("div", { "data-href": "https://shop.example/items?page=3&sort=asc" });
  assert.equal(Resolver.resolveMiddleClickTarget({ target: share }, dom.ctx), null);

  // Multilingual pagination (Czech "Další" inside pagination group)
  const pager = dom.createElement("nav", { class: "pagination" });
  const nextBtn = dom.createElement("button", {}, { parent: pager, textContent: "Další" });
  assert.equal(
    Resolver.resolveMiddleClickTarget({ target: nextBtn }, dom.ctx)?.href,
    "https://shop.example/items?page=4&sort=asc"
  );

  // Numbered pagination respects 1-based current marker
  dom.createElement("button", { "aria-current": "page" }, { parent: pager, textContent: "3" });
  const page7 = dom.createElement("button", {}, { parent: pager, textContent: "7" });
  assert.equal(
    Resolver.resolveMiddleClickTarget({ target: page7 }, dom.ctx)?.href,
    "https://shop.example/items?page=7&sort=asc"
  );

  // Non-page unit ("Next slide") rejected
  const nextSlide = dom.createElement("button", {}, { parent: pager, textContent: "Next slide" });
  assert.equal(Resolver.resolveMiddleClickTarget({ target: nextSlide }, dom.ctx), null);

  // designMode = "on" blocks everything
  dom.doc.designMode = "on";
  const a = dom.createElement("a", { href: "/edit" });
  assert.equal(Resolver.resolveMiddleClickTarget({ target: a }, dom.ctx), null);
});

test("MiddleClickSmartOpenChild: never calls preventDefault on pointerdown, shields native <a>, diverts window.navigation, and replays via Services.els", async () => {
  const prefs = new Map([
    ["browser.tabs.middleClickSmartOpen.shieldNativeLinks", true],
    ["browser.tabs.middleClickSmartOpen.declaredTargets", true],
    ["browser.tabs.middleClickSmartOpen.pagination", true],
    ["browser.tabs.middleClickSmartOpen.divertScriptedOpen", true],
    ["browser.tabs.middleClickSmartOpen.roleLinkReplay", true],
    ["browser.tabs.middleClickSmartOpen.debug", false],
  ]);

  const elsListeners = new WeakMap();
  const sentMessages = [];
  const chromeListeners = new Map();
  const navListeners = [];

  class FakeJSWindowActorChild {
    sendAsyncMessage(name, data) {
      sentMessages.push({ name, data });
    }
  }

  const dom = makeMockDom("https://app.example/dashboard");
  let time = 1000;
  dom.win.performance = { now: () => time };
  dom.win.setInterval = fn => {
    dom.win._intervalFn = fn;
    return 42;
  };
  dom.win.clearInterval = () => {
    dom.win._intervalFn = null;
  };
  dom.win._timeouts = [];
  dom.win.setTimeout = fn => {
    dom.win._timeouts.push(fn);
    return dom.win._timeouts.length;
  };
  dom.win.clearTimeout = id => {
    dom.win._timeouts[id - 1] = null;
  };
  dom.win.addEventListener = () => {};
  dom.win.removeEventListener = () => {};
  dom.win.navigation = {
    addEventListener(type, fn) {
      if (type === "navigate") {
        navListeners.push(fn);
      }
    },
    removeEventListener(type, fn) {
      const idx = navListeners.indexOf(fn);
      if (idx >= 0) {
        navListeners.splice(idx, 1);
      }
    },
  };

  const chromeEventHandler = {
    addEventListener(type, fn, opts) {
      const list = chromeListeners.get(type) || [];
      list.push({ fn, opts });
      chromeListeners.set(type, list);
    },
    removeEventListener(type, fn) {
      const list = chromeListeners.get(type) || [];
      chromeListeners.set(
        type,
        list.filter(entry => entry.fn !== fn)
      );
    },
  };

  const Services = {
    io: {
      extractScheme: href => new URL(href).protocol.replace(/:$/, ""),
    },
    scriptSecurityManager: {
      checkLoadURIStrWithPrincipal() {},
    },
    els: {
      getListenerInfoFor: node => elsListeners.get(node) || [],
    },
    prefs: {
      getBoolPref: (k, d) => (prefs.has(k) ? prefs.get(k) : d),
    },
  };

  const Cc = {
    "@mozilla.org/referrer-info;1": {
      createInstance: () => ({
        initWithElement() {},
        initWithDocument() {},
      }),
    },
  };

  const { exports } = loadESMInVM(
    "waterfox/browser/components/tabbrowser/MiddleClickSmartOpenChild.sys.mjs",
    {
      imports: {
        "resource://gre/modules/XPCOMUtils.sys.mjs": {
          XPCOMUtils: {
            defineLazyPreferenceGetter(target, name, pref, def) {
              Object.defineProperty(target, name, {
                get: () => Services.prefs.getBoolPref(pref, def),
                configurable: true,
              });
            },
          },
        },
        "resource:///modules/MiddleClickResolver.sys.mjs": Resolver,
      },
      globals: {
        JSWindowActorChild: FakeJSWindowActorChild,
        Services,
        Cc,
        Ci: { nsIReferrerInfo: {} },
        ChromeUtils: {
          defineESModuleGetters(target) {
            target.E10SUtils = {
              serializePolicyContainer: p => ({ serializedPolicy: p }),
              serializeReferrerInfo: () => "serialized-ref",
            };
          },
        },
      },
    }
  );

  const actor = new exports.MiddleClickSmartOpenChild();
  actor.contentWindow = dom.win;
  actor.document = dom.doc;
  actor.docShell = { chromeEventHandler };

  function makeEvent(type, node, extra = {}) {
    const ev = {
      type,
      target: node,
      composedTarget: node,
      button: 1,
      buttons: type.endsWith("down") ? 4 : 0,
      pointerId: type.startsWith("pointer") ? 3 : undefined,
      pointerType: type.startsWith("pointer") ? "mouse" : undefined,
      clientX: 20,
      clientY: 20,
      shiftKey: false,
      isTrusted: true,
      cancelable: true,
      defaultPrevented: false,
      stopped: false,
      eventPhase: 1,
      preventDefault() {
        if (this.type === "pointerdown") {
          throw new Error("BUG: preventDefault() must NEVER be called on pointerdown!");
        }
        if (this.cancelable) {
          this.defaultPrevented = true;
        }
      },
      stopPropagation() {
        this.stopped = true;
      },
      stopImmediatePropagation() {
        this.stopped = true;
      },
      ...extra,
    };
    return ev;
  }

  function dispatch(ev) {
    if (["pointerdown", "mousedown", "auxclick", "click"].includes(ev.type)) {
      actor.handleEvent(ev);
    }
    for (const entry of [...(chromeListeners.get(ev.type) || [])]) {
      if (!entry.opts?.mozSystemGroup) {
        entry.fn(ev);
      }
    }
    return ev;
  }

  // 1. Custom data-href: pointerdown NEVER preventDefault; mousedown preventDefault; pointerup opens ONCE
  const customCard = dom.createElement("div", { "data-href": "/items/123" }, { textContent: "Item 123" });
  const pd = dispatch(makeEvent("pointerdown", customCard));
  assert.equal(pd.defaultPrevented, false, "pointerdown must never be preventDefaulted");
  assert.equal(pd.stopped, true);
  const md = dispatch(makeEvent("mousedown", customCard));
  assert.equal(md.defaultPrevented, true, "mousedown on custom target blocks autoscroll");
  dispatch(makeEvent("pointerup", customCard));
  dispatch(makeEvent("mouseup", customCard));
  dispatch(makeEvent("auxclick", customCard));

  const openMsgs = sentMessages.filter(m => m.name === "MiddleClickSmartOpen:Open");
  assert.equal(openMsgs.length, 1);
  assert.equal(openMsgs[0].data.href, "https://app.example/items/123");
  assert.equal(openMsgs[0].data.linkText, "Item 123");

  // 2. Native <a> shielding: leaves pointerdown/mousedown unstopped for MMB-drag gesture
  //    extensions while shielding stationary pointerup/mouseup/auxclick WITHOUT preventDefault
  sentMessages.length = 0;
  const nativeA = dom.createElement("a", { href: "/native/1" }, { textContent: "Native Link" });
  for (const type of ["pointerdown", "mousedown"]) {
    const ev = dispatch(makeEvent(type, nativeA));
    assert.equal(ev.stopped, false, `native ${type} must remain observable to MMB-drag gesture extensions`);
    assert.equal(ev.defaultPrevented, false, `native ${type} must preserve native default`);
  }
  for (const type of ["pointerup", "mouseup", "auxclick"]) {
    const ev = dispatch(makeEvent(type, nativeA));
    assert.equal(ev.stopped, true, `stationary native ${type} must be shielded from page JS`);
    assert.equal(ev.defaultPrevented, false, `stationary native ${type} must preserve native default`);
  }
  assert.equal(
    sentMessages.filter(m => m.name === "MiddleClickSmartOpen:Open").length,
    0,
    "native auxclick delegates to ClickHandlerChild when not defaultPrevented"
  );

  // 3. Undeclared surface: sends Hint + diverts synchronous cross-doc window.navigation "navigate",
  //    survives per-callback microtask checkpoints & TextNode pointerdown -> Element auxclick retargeting,
  //    while NEVER aborting same-document pushState or POST forms!
  sentMessages.length = 0;
  const plainDiv = dom.createElement("div", {}, { textContent: "JS Card" });
  const textChild = {
    nodeType: 3,
    parentNode: plainDiv,
    parentElement: plainDiv,
    flattenedTreeParentNode: plainDiv,
    ownerDocument: dom.doc,
  };
  dispatch(makeEvent("pointerdown", textChild));
  assert.equal(
    sentMessages.some(m => m.name === "MiddleClickSmartOpen:Hint" && m.data.phase === "down"),
    true
  );

  const auxEv = dispatch(makeEvent("auxclick", plainDiv));
  // Simulate Gecko's HTML-spec per-callback microtask checkpoint between our capture
  // listener and the page's auxclick listener: guard MUST remain armed!
  await Promise.resolve();
  assert.equal(navListeners.length, 1, "navigate capture listener stays armed across microtask checkpoint");

  // 3a. Same-document pushState MUST NOT be cancelled!
  let sameDocCancelled = false;
  navListeners[0]({
    navigationType: "push",
    cancelable: true,
    defaultPrevented: false,
    destination: { sameDocument: true, url: "https://app.example/spa-route" },
    formData: null,
    downloadRequest: null,
    preventDefault() {
      sameDocCancelled = true;
    },
    stopImmediatePropagation() {},
  });
  assert.equal(sameDocCancelled, false, "same-document pushState must NEVER be cancelled");

  // 3b. POST formData MUST NOT be cancelled!
  let postCancelled = false;
  navListeners[0]({
    navigationType: "push",
    cancelable: true,
    defaultPrevented: false,
    destination: { sameDocument: false, url: "https://app.example/submit" },
    formData: { entries: [] },
    downloadRequest: null,
    preventDefault() {
      postCancelled = true;
    },
    stopImmediatePropagation() {},
  });
  assert.equal(postCancelled, false, "POST form submission must NEVER be diverted");

  // 3c. Cross-document hard location.href IS cancelled & opened in background tab!
  let hardNavCancelled = false;
  navListeners[0]({
    navigationType: "push",
    cancelable: true,
    defaultPrevented: false,
    destination: { sameDocument: false, url: "https://app.example/hard-dest" },
    formData: null,
    downloadRequest: null,
    preventDefault() {
      hardNavCancelled = true;
    },
    stopImmediatePropagation() {},
  });
  assert.equal(hardNavCancelled, true, "cross-document hard navigation diverted");
  assert.equal(auxEv.defaultPrevented, true);
  const hardOpen = sentMessages.filter(m => m.name === "MiddleClickSmartOpen:Open");
  assert.equal(hardOpen.length, 1);
  assert.equal(hardOpen[0].data.href, "https://app.example/hard-dest");

  // System-group bubble listener disarms navigate guard cleanly after dispatch finishes
  for (const entry of [...(chromeListeners.get("auxclick") || [])]) {
    if (entry.opts?.mozSystemGroup) {
      entry.fn(auxEv);
    }
  }
  assert.equal(navListeners.length, 0, "navigate guard disarmed cleanly in System Group bubble phase");

  // 4. Native clone-and-replay without URL hash + Services.els hydration detection
  sentMessages.length = 0;
  const shadowHost = dom.createElement("x-list", { "data-list": "main" });
  const closedRoot = dom.attachShadow(shadowHost, "closed");
  const replayNode = dom.createElement(
    "div",
    { role: "link", "data-item-id": "row-42" },
    { root: closedRoot, textContent: "Secret Closure Row" }
  );
  let clickedCount = 0;
  replayNode.click = () => {
    clickedCount++;
  };

  // Source click -> sends Replay with clean URL (no #__mmb_replay hash!)
  dispatch(makeEvent("pointerdown", replayNode));
  dispatch(makeEvent("mousedown", replayNode));
  dispatch(makeEvent("pointerup", replayNode));
  const replayMsg = sentMessages.find(m => m.name === "MiddleClickSmartOpen:Replay");
  assert.ok(replayMsg, "Expected MiddleClickSmartOpen:Replay message");
  assert.equal(replayMsg.data.cleanUrl, "https://app.example/dashboard");
  assert.ok(!replayMsg.data.cleanUrl.includes("__mmb_replay"), "Zero URL hash pollution");

  // Destination receive ExecuteReplay: system-only listener does NOT trigger early; real click listener DOES!
  sentMessages.length = 0;
  elsListeners.set(replayNode, [{ type: "click", inSystemEventGroup: true }]);
  actor.receiveMessage({
    name: "MiddleClickSmartOpen:ExecuteReplay",
    data: {
      expectedOrigin: replayMsg.data.expectedOrigin,
      expectedPathAndSearch: replayMsg.data.expectedPathAndSearch,
      expectedHash: replayMsg.data.expectedHash,
      fingerprint: replayMsg.data.fingerprint,
    },
  });
  assert.equal(clickedCount, 0, "System group listener must not count as page hydration");

  // Page attaches real click listener via addEventListener -> Services.els sees it immediately!
  elsListeners.set(replayNode, [{ type: "click", inSystemEventGroup: false }]);
  dom.win._intervalFn();
  assert.equal(clickedCount, 1, "Replay activates target exactly once upon hydration");
  const resultMsg = sentMessages.find(m => m.name === "MiddleClickSmartOpen:ReplayResult");
  assert.equal(resultMsg?.data?.status, "activated");

  actor.didDestroy();
});

test("MiddleClickSmartOpenParent + BrowserDOMWindow: openLinkIn chrome tagging, window.open MMB hint, and post-commit auto-discard", async () => {
  const prefs = new Map([
    ["browser.tabs.middleClickSmartOpen.enabled", true],
    ["browser.tabs.middleClickSmartOpen.divertScriptedOpen", true],
    ["browser.tabs.middleClickSmartOpen.replayAutoDiscard", true],
    ["browser.tabs.middleClickSmartOpen.replayCloneSessionStorage", false],
    ["browser.tabs.loadInBackground", true],
    ["browser.tabs.loadDivertedInBackground", false],
  ]);

  let deferRule = true;
  let flushedBrowsers = [];
  let discardedTabs = [];
  const openLinkCalls = [];

  class FakeJSWindowActorParent {}

  const Ci = {
    nsIWebProgressListener: {
      STATE_STOP: 0x10,
      STATE_IS_DOCUMENT: 0x20000,
      STATE_IS_NETWORK: 0x40000,
    },
    nsIWebProgress: {
      NOTIFY_STATE_DOCUMENT: 1,
      NOTIFY_STATE_NETWORK: 2,
      NOTIFY_LOCATION: 4,
    },
    nsIBrowserDOMWindow: {
      OPEN_DEFAULTWINDOW: 0,
      OPEN_CURRENTWINDOW: 1,
      OPEN_NEWWINDOW: 2,
      OPEN_NEWTAB: 3,
      OPEN_NEWTAB_BACKGROUND: 4,
      OPEN_NEWTAB_FOREGROUND: 5,
      OPEN_NEWTAB_AFTER_CURRENT: 6,
      OPEN_EXTERNAL: 1,
      OPEN_NEW: 0,
    },
    nsIScriptSecurityManager: { DEFAULT_USER_CONTEXT_ID: 0 },
    nsIReferrerInfo: { EMPTY: 0 },
  };

  const Services = {
    prefs: {
      getBoolPref: (k, d = false) => (prefs.has(k) ? prefs.get(k) : d),
      getIntPref: (_k, d = 3) => d,
    },
    io: {
      newURI: spec => ({ spec, schemeIs: () => false }),
    },
  };

  const { exports: parentExports } = loadESMInVM(
    "waterfox/browser/components/tabbrowser/MiddleClickSmartOpenParent.sys.mjs",
    {
      globals: {
        JSWindowActorParent: FakeJSWindowActorParent,
        Ci,
        Services,
        ChromeUtils: {
          generateQI: () => () => {},
          defineESModuleGetters(target) {
            target.BackgroundTabDeferral = {
              getSiteRule: () => ({ shouldDefer: deferRule }),
            };
            target.BrowserUtils = {
              whereToOpenLink: data => (data.shiftKey ? "tabshifted" : "tab"),
            };
            target.E10SUtils = {
              deserializeReferrerInfo: v => ({ ref: v }),
              deserializePolicyContainer: v => ({ policy: v }),
            };
            target.PlacesUIUtils = { markPageAsFollowedLink() {} };
            target.PrivateBrowsingUtils = { isWindowPrivate: () => false };
            target.TabStateFlusher = {
              flush: async b => {
                flushedBrowsers.push(b);
              },
            };
            target.WebNavigationFrames = { getFrameId: () => 0 };
            target.WfTabAuthority = {
              isWindowPrivate: () => false,
              isTabPrivate: () => false,
              isBrowserPrivate: () => false,
            };
          },
        },
      },
    }
  );

  const ParentClass = parentExports.MiddleClickSmartOpenParent;

  // Test BrowserDOMWindow.#openURIInNewTab consuming MMB hint
  const bdwAddTabs = [];
  const { exports: bdwExports } = loadESMInVM(
    "browser/modules/BrowserDOMWindow.sys.mjs",
    {
      imports: {
        "resource:///modules/BrowserWindowTracker.sys.mjs": {
          BrowserWindowTracker: { getTopWindow: () => null },
        },
        "resource://gre/modules/AppConstants.sys.mjs": {
          AppConstants: { BROWSER_CHROME_URL: "chrome://browser/content/browser.xhtml" },
        },
        "resource://gre/modules/PrivateBrowsingUtils.sys.mjs": {
          PrivateBrowsingUtils: { isWindowPrivate: () => false },
        },
        "resource://gre/modules/XPCOMUtils.sys.mjs": {
          XPCOMUtils: {
            defineLazyPreferenceGetter(t, n, p) {
              Object.defineProperty(t, n, {
                get: () => Services.prefs.getBoolPref(p, false),
              });
            },
          },
        },
      },
      globals: {
        Ci,
        Cr: { NS_ERROR_FAILURE: 1 },
        Components: {
          Constructor: () => function () {},
          Exception: () => new Error("exc"),
        },
        Services,
        ChromeUtils: {
          generateQI: () => () => {},
          defineLazyGetter(t, n, fn) {
            Object.defineProperty(t, n, { get: fn });
          },
          defineESModuleGetters(target) {
            target.BackgroundTabDeferral = {
              shouldDeferBackgroundLoad: (_url, opts) =>
                Boolean(opts.inBackground && !opts.openWindowInfo && !opts.skipLoad),
            };
            target.MiddleClickSmartOpenParent = ParentClass;
            target.NimbusFeatures = {
              externalLinkHandling: { recordExposureEvent() {}, getVariable: () => -1 },
            };
            target.TabIsolation = { resolveContext: () => 0 };
            target.TaskbarTabsUtils = { isTaskbarTabWindow: () => false };
            target.URILoadingHelper = { guessUserContextId: () => 0 };
            target.WfTabAuthority = {
              isWindowPrivate: () => false,
              isTabPrivate: () => false,
              isBrowserPrivate: () => false,
            };
          },
        },
      },
    }
  );

  const openerBrowser = { id: "opener-1" };
  const fakeWin = {
    toolbar: { visible: true },
    focus() {},
    gBrowser: {
      selectedTab: { id: "source-tab" },
      addTab(uri, opts) {
        const tab = { uri, opts, linkedBrowser: { browsingContext: { id: "bc" } } };
        bdwAddTabs.push(tab);
        return tab;
      },
      getBrowserForTab: t => t.linkedBrowser,
    },
  };
  const bdw = new bdwExports.BrowserDOMWindow(fakeWin);

  // Without MMB hint: loadDivertedInBackground=false -> opens foreground
  bdw.openURIInFrame(
    { spec: "https://site.example/popup" },
    { isPrivate: false, openerBrowser, openWindowInfo: null },
    Ci.nsIBrowserDOMWindow.OPEN_NEWTAB,
    Ci.nsIBrowserDOMWindow.OPEN_NEW,
    ""
  );
  assert.equal(bdwAddTabs[0].opts.inBackground, false);
  assert.equal(bdwAddTabs[0].opts.createLazyBrowser, undefined);

  // With MMB hint (no Shift): noopener opens in background AND gets deferred!
  ParentClass.recordMiddleClickHint(openerBrowser, { shiftKey: false, phase: "released" });
  bdw.openURIInFrame(
    { spec: "https://site.example/mmb-noopener" },
    { isPrivate: false, openerBrowser, openWindowInfo: null },
    Ci.nsIBrowserDOMWindow.OPEN_NEWTAB,
    Ci.nsIBrowserDOMWindow.OPEN_NEW,
    ""
  );
  assert.equal(bdwAddTabs[1].opts.inBackground, true);
  assert.equal(bdwAddTabs[1].opts.createLazyBrowser, true);

  // With MMB hint + openWindowInfo (caller needs WindowProxy): STILL background, NO lazy deferral!
  ParentClass.recordMiddleClickHint(openerBrowser, { shiftKey: false, phase: "released" });
  bdw.createContentWindowInFrame(
    { spec: "https://site.example/mmb-with-opener" },
    { isPrivate: false, openerBrowser, openWindowInfo: { isRemote: true } },
    Ci.nsIBrowserDOMWindow.OPEN_NEWTAB,
    Ci.nsIBrowserDOMWindow.OPEN_NEW,
    ""
  );
  assert.equal(bdwAddTabs[2].opts.inBackground, true);
  assert.equal(bdwAddTabs[2].opts.createLazyBrowser, undefined);

  // Test Parent Replay + Post-Commit Auto-Discard
  const childExecMessages = [];
  let replayProgressListener = null;
  const replayTab = {
    id: "replay-tab",
    closing: false,
    addEventListener() {},
    removeEventListener() {},
  };
  const replayBrowser = {
    currentURI: { spec: "https://spa.example/inbox" },
    browsingContext: {
      currentWindowGlobal: {
        innerWindowId: 101,
        getActor: () => ({
          sendAsyncMessage: (name, data) => childExecMessages.push({ name, data }),
        }),
      },
    },
    webProgress: {
      isLoadingDocument: true,
      addProgressListener(l) {
        replayProgressListener = l;
      },
      removeProgressListener() {
        replayProgressListener = null;
      },
    },
  };
  replayTab.linkedBrowser = replayBrowser;

  const sourceTab = { id: "source-tab" };
  const parentWin = {
    closed: false,
    setTimeout: () => 1,
    clearTimeout() {},
    gBrowser: {
      selectedTab: sourceTab,
      tabContainer: { addEventListener() {}, removeEventListener() {} },
      getTabForBrowser: b => (b === replayBrowser ? replayTab : sourceTab),
      discardBrowser(tab, force) {
        discardedTabs.push({ tab, force });
      },
    },
    openLinkIn(url, where, params) {
      openLinkCalls.push({ url, where, params });
      params.resolveOnNewTabCreated?.(replayBrowser);
    },
  };
  const sourceBrowser = {
    characterSet: "UTF-8",
    documentGlobal: parentWin,
  };

  const parentActor = new ParentClass();
  parentActor.manager = {
    browsingContext: {
      usePrivateBrowsing: false,
      top: { embedderElement: sourceBrowser },
    },
    documentPrincipal: { originAttributes: { userContextId: 2 } },
    documentStoragePrincipal: {},
    domProcess: { remoteType: "webIsolated=https://spa.example" },
  };

  parentActor.receiveMessage({
    name: "MiddleClickSmartOpen:Replay",
    data: {
      cleanUrl: "https://spa.example/inbox",
      expectedOrigin: "https://spa.example",
      expectedPathAndSearch: "/inbox",
      expectedHash: "",
      fingerprint: { tag: "div", id: "", label: "Msg 1", text: "Msg 1", attrs: [], identityAttrs: [], shadowPath: [] },
      shiftKey: false,
      linkText: "Msg 1",
    },
  });

  assert.equal(openLinkCalls.length, 1);
  assert.equal(openLinkCalls[0].url, "https://spa.example/inbox");
  assert.equal(openLinkCalls[0].params.createLazyBrowser, false);
  assert.equal(openLinkCalls[0].params.fromUserChromeAction, true);
  assert.equal(openLinkCalls[0].params.userContextId, 2);

  // Document finishes loading -> dispatches ExecuteReplay to child
  replayProgressListener.onStateChange(
    { isTopLevel: true },
    null,
    Ci.nsIWebProgressListener.STATE_STOP | Ci.nsIWebProgressListener.STATE_IS_DOCUMENT
  );
  assert.equal(childExecMessages.length, 1);
  assert.equal(childExecMessages[0].name, "MiddleClickSmartOpen:ExecuteReplay");

  // Destination child reports activated
  const destActor = new ParentClass();
  destActor.manager = {
    browsingContext: { top: { embedderElement: replayBrowser } },
  };
  destActor.receiveMessage({
    name: "MiddleClickSmartOpen:ReplayResult",
    data: { status: "activated" },
  });

  // New URL commits while tab stays backgrounded -> flush + discardBrowser!
  replayBrowser.currentURI = { spec: "https://spa.example/inbox/thread-99" };
  replayProgressListener.onLocationChange(
    { isTopLevel: true },
    null,
    { spec: "https://spa.example/inbox/thread-99" }
  );
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(flushedBrowsers.length, 1);
  assert.equal(flushedBrowsers[0], replayBrowser);
  assert.equal(discardedTabs.length, 1);
  assert.equal(discardedTabs[0].tab, replayTab);
  assert.equal(discardedTabs[0].force, true);

  // Verify pure in-memory SPA replay (URL does NOT change) is NEVER discarded!
  discardedTabs.length = 0;
  flushedBrowsers.length = 0;
  replayBrowser.currentURI = { spec: "https://spa.example/inbox" };
  let commitTimeoutFn = null;
  parentWin.setTimeout = fn => {
    commitTimeoutFn = fn;
    return 99;
  };
  parentActor.receiveMessage({
    name: "MiddleClickSmartOpen:Replay",
    data: {
      cleanUrl: "https://spa.example/inbox",
      expectedOrigin: "https://spa.example",
      expectedPathAndSearch: "/inbox",
      expectedHash: "",
      fingerprint: { tag: "div", id: "", label: "InMem", text: "InMem", attrs: [], identityAttrs: [], shadowPath: [] },
      shiftKey: false,
    },
  });
  destActor.receiveMessage({
    name: "MiddleClickSmartOpen:ReplayResult",
    data: { status: "activated" },
  });
  commitTimeoutFn?.();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(discardedTabs.length, 0, "In-memory SPA view with unchanged URL must NEVER be discarded");
});

test("uBO no-popups protection: trusted chrome opens suppressed ONLY for uBlock0; untrusted synthetic clicks & site popups still delivered", () => {
  // 1. Verify ClickHandlerChild tags isTrusted accurately (true for trusted, false for untrusted w/ transient activation)
  const sentFromClickChild = [];
  class FakeJSWindowActorChild {
    sendAsyncMessage(name, data) {
      sentFromClickChild.push({ name, data });
    }
  }
  const { exports: chChildExports } = loadESMInVM(
    "browser/actors/ClickHandlerChild.sys.mjs",
    {
      imports: {
        "resource://gre/modules/XPCOMUtils.sys.mjs": {
          XPCOMUtils: {
            defineLazyPreferenceGetter(t, n, _p, d) {
              t[n] = d;
            },
          },
        },
      },
      globals: {
        JSWindowActorChild: FakeJSWindowActorChild,
        Services: {
          io: { extractScheme: () => "https" },
          scriptSecurityManager: { checkLoadURIStrWithPrincipal() {} },
        },
        Cc: {
          "@mozilla.org/referrer-info;1": {
            createInstance: () => ({ initWithElement() {}, initWithDocument() {} }),
          },
        },
        Ci: { nsIReferrerInfo: {} },
        ChromeUtils: {
          getClassName: () => "HTMLAnchorElement",
          defineESModuleGetters(target) {
            target.BrowserUtils = {
              hrefAndLinkNodeForClickEvent: () => [
                "https://dest.example/page",
                { getAttribute: () => null, textContent: "Link" },
                {},
              ],
              whereToOpenLink: () => "tab",
            };
            target.E10SUtils = {
              serializePolicyContainer: p => p,
              serializeReferrerInfo: () => "ref",
            };
          },
        },
      },
    }
  );

  const clickChild = new chChildExports.ClickHandlerChild();
  const fakeDoc = {
    designMode: "off",
    documentURI: "https://site.example/",
    URL: "https://site.example/",
    hasValidTransientUserGestureActivation: true,
    consumeTransientUserGestureActivation() {},
  };
  const fakeNode = { isContentEditable: false, ownerDocument: fakeDoc };

  clickChild.handleClickEvent({
    defaultPrevented: false,
    button: 1,
    isTrusted: true,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    composedTarget: fakeNode,
    originalTarget: fakeNode,
    preventMultipleActions() {},
  });
  assert.equal(sentFromClickChild[0].data.isTrusted, true);

  clickChild.handleClickEvent({
    defaultPrevented: false,
    button: 0,
    ctrlKey: true,
    isTrusted: false, // Spoofed synthetic click with valid transient user activation!
    shiftKey: false,
    metaKey: false,
    altKey: false,
    composedTarget: fakeNode,
    originalTarget: fakeNode,
    preventMultipleActions() {},
  });
  assert.equal(sentFromClickChild[1].data.isTrusted, false);

  // 2. Verify ClickHandlerParent forwards fromUserChromeAction = Boolean(data.isTrusted)
  const parentOpenCalls = [];
  class FakeJSWindowActorParent {}
  const { exports: chParentExports } = loadESMInVM(
    "browser/actors/ClickHandlerParent.sys.mjs",
    {
      globals: {
        JSWindowActorParent: FakeJSWindowActorParent,
        ChromeUtils: {
          defineESModuleGetters(target) {
            target.BrowserUtils = { whereToOpenLink: () => "tab" };
            target.E10SUtils = {
              deserializeReferrerInfo: r => r,
              deserializePolicyContainer: p => p,
            };
            target.PlacesUIUtils = { markPageAsFollowedLink() {} };
            target.PrivateBrowsingUtils = { isWindowPrivate: () => false };
            target.WebNavigationFrames = { getFrameId: () => 0 };
            target.WfTabAuthority = {
              isWindowPrivate: () => false,
              isTabPrivate: () => false,
              isBrowserPrivate: () => false,
            };
          },
        },
      },
    }
  );
  const clickParent = new chParentExports.ClickHandlerParent();
  clickParent.manager = {
    browsingContext: {
      usePrivateBrowsing: false,
      top: {
        embedderElement: {
          characterSet: "UTF-8",
          getAttribute: () => null,
          documentGlobal: {
            openLinkIn: (href, where, params) => parentOpenCalls.push({ href, where, params }),
          },
        },
      },
    },
    documentPrincipal: { originAttributes: {} },
    documentStoragePrincipal: {},
    domProcess: { remoteType: "web" },
  };
  clickParent.receiveMessage({ name: "Content:Click", data: { ...sentFromClickChild[0].data } });
  clickParent.receiveMessage({ name: "Content:Click", data: { ...sentFromClickChild[1].data } });
  assert.equal(parentOpenCalls[0].params.fromUserChromeAction, true);
  assert.equal(parentOpenCalls[1].params.fromUserChromeAction, false);

  // 3. Verify ext-webNavigation.js suppression matrix (loads REAL ext-webNavigation.js!)
  const extWebNavSrc = fs.readFileSync(
    path.join(REPO_ROOT, "toolkit/components/extensions/parent/ext-webNavigation.js"),
    "utf8"
  );
  const registeredListeners = [];
  let protectPref = true;
  const fakeTab = { id: 1 };
  const sandbox = {
    ChromeUtils: {
      defineESModuleGetters(target) {
        target.ExtensionDocumentId = {};
        target.MatchURLFilters = class {
          matches() {
            return true;
          }
        };
        target.PrivateBrowsingUtils = { isBrowserPrivate: () => false };
        target.WebNavigation = {
          onCreatedNavigationTarget: {
            addListener(fn) {
              registeredListeners.push({ event: "onCreatedNavigationTarget", fn });
            },
            removeListener() {},
          },
          onBeforeNavigate: {
            addListener(fn) {
              registeredListeners.push({ event: "onBeforeNavigate", fn });
            },
            removeListener() {},
          },
        };
        target.WebNavigationFrames = { getFrame: () => null, getAllFrames: () => [] };
      },
    },
    ExtensionUtils: { ExtensionError: Error },
    ExtensionAPIPersistent: class {
      constructor(extension) {
        this.extension = extension;
      }
    },
    Services: {
      prefs: {
        getBoolPref: (k, d) =>
          k === "browser.tabs.protectUserOpensFromUboNoPopups" ? protectPref : d,
      },
    },
    tabTracker: {
      getBrowserData: () => ({ tabId: 7 }),
      getTab: () => fakeTab,
      getTabForBrowser: () => fakeTab,
      getId: () => 1,
    },
    Date,
    Object,
  };
  vm.createContext(sandbox);
  vm.runInContext(extWebNavSrc, sandbox, { filename: "ext-webNavigation.js" });

  function makeHarness(extId, eventName = "onCreatedNavigationTarget") {
    const fired = [];
    const ext = {
      id: extId,
      privateBrowsingAllowed: true,
      tabManager: { canAccessTab: () => true },
    };
    const api = new sandbox.webNavigation(ext);
    const register = api.makeEventHandler(eventName);
    const beforeLen = registeredListeners.length;
    register({ fire: { async: d => fired.push(d) } }, [null]);
    const listener = registeredListeners[beforeLen].fn;
    return { listener, fired };
  }

  const fakeBrowser = { documentGlobal: {} };

  // 3a. uBO + trusted user chrome open + pref ON -> SUPPRESSED!
  protectPref = true;
  const uboTarget = makeHarness("uBlock0@raymondhill.net", "onCreatedNavigationTarget");
  uboTarget.listener({
    browser: fakeBrowser,
    url: "https://dest.example/page",
    fromUserChromeAction: true,
  });
  assert.equal(uboTarget.fired.length, 0, "uBO must NOT receive onCreatedNavigationTarget for trusted user chrome open");

  // 3b. uBO + untrusted synthetic click (fromUserChromeAction: false) -> DELIVERED!
  uboTarget.listener({
    browser: fakeBrowser,
    url: "https://ad.example/spoof",
    fromUserChromeAction: false,
  });
  assert.equal(uboTarget.fired.length, 1, "uBO MUST receive untrusted synthetic click so no-popups kills it");

  // 3c. uBO + site-initiated popup (WebNavigationContent.cpp, fromUserChromeAction undefined) -> DELIVERED!
  uboTarget.listener({
    browser: fakeBrowser,
    url: "https://ad.example/popup",
  });
  assert.equal(uboTarget.fired.length, 2, "uBO MUST receive real site-initiated popups");

  // 3d. uBO + pref OFF -> DELIVERED even for trusted user chrome open!
  protectPref = false;
  uboTarget.listener({
    browser: fakeBrowser,
    url: "https://dest.example/page",
    fromUserChromeAction: true,
  });
  assert.equal(uboTarget.fired.length, 3, "Disabling pref restores upstream delivery to uBO");

  // 3e. Other extension + trusted user chrome open + pref ON -> DELIVERED!
  protectPref = true;
  const otherExt = makeHarness("other-extension@example.org", "onCreatedNavigationTarget");
  otherExt.listener({
    browser: fakeBrowser,
    url: "https://dest.example/page",
    fromUserChromeAction: true,
  });
  assert.equal(otherExt.fired.length, 1, "Non-uBO extensions must still receive event");

  // 3f. uBO onBeforeNavigate -> NEVER suppressed!
  const uboBeforeNav = makeHarness("uBlock0@raymondhill.net", "onBeforeNavigate");
  uboBeforeNav.listener({
    browser: fakeBrowser,
    url: "https://dest.example/page",
    fromUserChromeAction: true,
  });
  assert.equal(uboBeforeNav.fired.length, 1, "uBO onBeforeNavigate must remain 100% intact");

  // 4. Verify WebNavigation.sys.mjs, URILoadingHelper.sys.mjs, nsContextMenu.sys.mjs wiring
  const webNavSrc = fs.readFileSync(
    path.join(REPO_ROOT, "toolkit/components/extensions/WebNavigation.sys.mjs"),
    "utf8"
  );
  assert.match(webNavSrc, /fromUserChromeAction:\s*Boolean\(fromUserChromeAction\)/);

  const uriHelperSrc = fs.readFileSync(
    path.join(REPO_ROOT, "browser/modules/URILoadingHelper.sys.mjs"),
    "utf8"
  );
  assert.equal(
    (uriHelperSrc.match(/fromUserChromeAction:\s*Boolean\(params\.fromUserChromeAction\)/g) || [])
      .length,
    2,
    "URILoadingHelper must forward fromUserChromeAction in both openInWindow and openLinkIn"
  );

  const ctxMenuSrc = fs.readFileSync(
    path.join(REPO_ROOT, "browser/base/content/nsContextMenu.sys.mjs"),
    "utf8"
  );
  assert.match(ctxMenuSrc, /_openLinkInParameters[\s\S]{0,450}fromUserChromeAction:\s*true/);
});
