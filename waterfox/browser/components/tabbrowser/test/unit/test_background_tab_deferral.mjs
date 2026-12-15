/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  createBackgroundTabDeferral,
  sanitizeLazyTitle,
} from "../../BackgroundTabDeferral.sys.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../../../..");

function createMockEnv(initialPrefs = {}) {
  const prefs = new Map(Object.entries(initialPrefs));
  // Key: `${origin}|${type}` -> { principal, capability, expireType }
  const perms = new Map();

  function makeURI(str) {
    const parsed = new URL(str);
    return {
      spec: parsed.href,
      scheme: parsed.protocol.replace(/:$/, ""),
      host: parsed.hostname,
      displayHost: parsed.hostname,
      port: parsed.port ? Number(parsed.port) : -1,
    };
  }

  function makePrincipal(uri, attrs = {}) {
    const portSuffix = uri.port > 0 ? `:${uri.port}` : "";
    const origin = `${uri.scheme}://${uri.host}${portSuffix}`;
    return {
      URI: uri,
      origin,
      scheme: uri.scheme,
      privateBrowsingId: attrs.privateBrowsingId ? 1 : 0,
    };
  }

  const Services = {
    io: {
      newURI: makeURI,
    },
    scriptSecurityManager: {
      createContentPrincipal: makePrincipal,
    },
    prefs: {
      getBoolPref(name, fallback = false) {
        return prefs.has(name) ? Boolean(prefs.get(name)) : fallback;
      },
      setBoolPref(name, value) {
        prefs.set(name, Boolean(value));
      },
    },
    perms: {
      UNKNOWN_ACTION: 0,
      ALLOW_ACTION: 1,
      DENY_ACTION: 2,
      EXPIRE_NEVER: 0,
      EXPIRE_SESSION: 1,
      EXPIRE_POLICY: 3,
      addFromPrincipal(principal, type, capability, expireType = 0) {
        perms.set(`${principal.origin}|${type}`, {
          principal,
          type,
          capability,
          expireType,
        });
      },
      removeFromPrincipal(principal, type) {
        perms.delete(`${principal.origin}|${type}`);
      },
      getPermissionObject(principal, type, exactHostMatch) {
        const direct = perms.get(`${principal.origin}|${type}`);
        if (direct || exactHostMatch) {
          return direct || null;
        }
        // Walk parent domains matching Gecko's nsIPermissionManager fallback.
        const parts = principal.URI.host.split(".");
        for (let i = 1; i < parts.length - 1; i++) {
          const parentHost = parts.slice(i).join(".");
          const portSuffix =
            principal.URI.port > 0 ? `:${principal.URI.port}` : "";
          const parentOrigin = `${principal.URI.scheme}://${parentHost}${portSuffix}`;
          const inherited = perms.get(`${parentOrigin}|${type}`);
          if (inherited) {
            return inherited;
          }
        }
        return null;
      },
    },
  };

  const SitePermissions = {
    UNKNOWN: 0,
    ALLOW: 1,
    BLOCK: 2,
    SCOPE_PERSISTENT: "persistent",
    SCOPE_SESSION: "session",
    setForPrincipal(principal, id, state, scope = "persistent") {
      if (state === 0) {
        Services.perms.removeFromPrincipal(principal, id);
        return;
      }
      const expireType =
        scope === "session"
          ? Services.perms.EXPIRE_SESSION
          : Services.perms.EXPIRE_NEVER;
      Services.perms.addFromPrincipal(principal, id, state, expireType);
    },
    removeFromPrincipal(principal, id) {
      Services.perms.removeFromPrincipal(principal, id);
    },
  };

  const E10SUtils = {
    serializePrincipal: p => `principal:${p.origin || p}`,
    serializeReferrerInfo: r => (r ? `referrer:${r.spec || r}` : null),
    serializePolicyContainer: c => (c ? `policy:${c.id || c}` : null),
  };

  return {
    Services,
    SitePermissions,
    E10SUtils,
    perms,
    prefs,
    btd: createBackgroundTabDeferral({ Services, SitePermissions, E10SUtils }),
  };
}

test("default=false loads unset sites automatically and defers only blocked sites + subdomains", () => {
  const { btd } = createMockEnv({
    "browser.tabs.deferBackgroundLoad.default": false,
  });

  assert.equal(
    btd.shouldDeferBackgroundLoad("https://example.com/a", {
      inBackground: true,
    }),
    false
  );

  btd.setSiteRule("https://reddit.com", btd.STATE_BLOCK);
  assert.equal(
    btd.shouldDeferBackgroundLoad("https://reddit.com/r/linux", {
      inBackground: true,
    }),
    true
  );
  assert.equal(
    btd.shouldDeferBackgroundLoad("https://old.reddit.com/r/linux", {
      inBackground: true,
    }),
    true
  );

  // Specific subdomain ALLOW overrides parent domain BLOCK
  btd.setSiteRule("https://old.reddit.com", btd.STATE_ALLOW);
  assert.equal(
    btd.shouldDeferBackgroundLoad("https://old.reddit.com/r/linux", {
      inBackground: true,
    }),
    false
  );
  assert.equal(
    btd.shouldDeferBackgroundLoad("https://www.reddit.com/r/linux", {
      inBackground: true,
    }),
    true
  );
});

test("default=true defers unset sites, explicit ALLOW/BLOCK survive flipping default", () => {
  const { btd } = createMockEnv({
    "browser.tabs.deferBackgroundLoad.default": false,
  });

  // Explicitly mark moodle as ALLOW while default is already ALLOW (false)
  btd.setSiteRule("https://moodle.it.pedf.cuni.cz", btd.STATE_ALLOW);
  // Flip global default to defer (true)
  btd.setDefaultDefer(true);

  assert.equal(
    btd.shouldDeferBackgroundLoad("https://news.ycombinator.com/", {
      inBackground: true,
    }),
    true
  );
  // Explicit ALLOW must survive the global default flip!
  assert.equal(
    btd.shouldDeferBackgroundLoad("https://moodle.it.pedf.cuni.cz/course/1", {
      inBackground: true,
    }),
    false
  );

  // Explicitly mark docs.example.com as BLOCK while default is BLOCK, then flip default back to false
  btd.setSiteRule("https://docs.example.com", btd.STATE_BLOCK);
  btd.setDefaultDefer(false);
  assert.equal(
    btd.shouldDeferBackgroundLoad("https://docs.example.com/paper.pdf", {
      inBackground: true,
    }),
    true
  );

  // Clearing to STATE_DEFAULT restores inheritance from global default
  btd.setSiteRule("https://docs.example.com", btd.STATE_DEFAULT);
  assert.equal(
    btd.shouldDeferBackgroundLoad("https://docs.example.com/paper.pdf", {
      inBackground: true,
    }),
    false
  );
});

test("hard safety exclusions never defer foreground, non-HTTP(S), POST, opener, or unopted extension tabs", () => {
  const { btd, Services } = createMockEnv({
    "browser.tabs.deferBackgroundLoad.default": true,
    "browser.tabs.deferBackgroundLoad.applyToExtensions": false,
  });

  // Foreground never deferred
  assert.equal(
    btd.shouldDeferBackgroundLoad("https://example.com/file.pdf", {
      inBackground: false,
    }),
    false
  );

  // Explicit caller decision respected
  assert.equal(
    btd.shouldDeferBackgroundLoad("https://example.com/file.pdf", {
      inBackground: true,
      createLazyBrowser: false,
    }),
    false
  );

  // Non-HTTP(S) schemes never deferred
  for (const url of [
    "about:blank",
    "about:preferences",
    "blob:https://chatgpt.com/1234",
    "data:application/pdf;base64,JVBERi0=",
    "file:///tmp/paper.pdf",
    "javascript:void(0)",
    "moz-extension://abc/page.html",
  ]) {
    assert.equal(
      btd.shouldDeferBackgroundLoad(url, { inBackground: true }),
      false,
      `must never defer ${url}`
    );
  }

  // POST, openWindowInfo, initialBrowsingContextGroupId, skipLoad, forceNotRemote never deferred
  for (const extra of [
    { postData: {} },
    { openWindowInfo: {} },
    { initialBrowsingContextGroupId: 42 },
    { skipLoad: true },
    { forceNotRemote: true },
  ]) {
    assert.equal(
      btd.shouldDeferBackgroundLoad("https://example.com/submit", {
        inBackground: true,
        ...extra,
      }),
      false
    );
  }

  // Extension background tabs only defer when applyToExtensions is true
  assert.equal(
    btd.shouldDeferBackgroundLoad("https://example.com/ext", {
      inBackground: true,
      fromExtension: true,
    }),
    false
  );
  Services.prefs.setBoolPref(btd.APPLY_TO_EXTENSIONS_PREF, true);
  assert.equal(
    btd.shouldDeferBackgroundLoad("https://example.com/ext", {
      inBackground: true,
      fromExtension: true,
    }),
    true
  );
  // Even with applyToExtensions=true, blob: tabs (e.g. ChatGPT QoL Reader) still never defer
  assert.equal(
    btd.shouldDeferBackgroundLoad("blob:https://chatgpt.com/reader", {
      inBackground: true,
      fromExtension: true,
    }),
    false
  );
});

test("private browsing sets session-scoped rules without polluting persistent scope", () => {
  const { btd, perms, Services } = createMockEnv({
    "browser.tabs.deferBackgroundLoad.default": false,
  });

  btd.setSiteRule("https://private.example.org/doc.pdf", btd.STATE_BLOCK, {
    isPrivate: true,
  });
  const stored = perms.get("https://private.example.org|bg-tab-autoload");
  assert.ok(stored);
  assert.equal(stored.expireType, Services.perms.EXPIRE_SESSION);
  assert.equal(stored.capability, btd.STATE_BLOCK);
});

test("sanitizeLazyTitle and buildInitialTabState preserve link titles, referrerInfo, and policyContainer", () => {
  assert.equal(sanitizeLazyTitle("  Explicit Title  ", "Ignored"), "Explicit Title");
  assert.equal(sanitizeLazyTitle(null, "  Line 1\n\tLine 2  "), "Line 1 Line 2");
  assert.equal(sanitizeLazyTitle("   ", "   "), undefined);

  const longText = "A".repeat(200);
  const truncated = sanitizeLazyTitle(null, longText);
  assert.equal(truncated.length, 160);
  assert.ok(truncated.endsWith("\u2026"));

  const { btd } = createMockEnv();
  const state = btd.buildInitialTabState({
    url: "https://is.cuni.cz/studium/doc.pdf",
    title: "  Course Syllabus  ",
    triggeringPrincipal: { origin: "https://is.cuni.cz" },
    referrerInfo: { spec: "https://is.cuni.cz/studium/" },
    policyContainer: { id: "csp-1" },
    userContextId: 3,
  });

  assert.deepEqual(state, {
    entries: [
      {
        url: "https://is.cuni.cz/studium/doc.pdf",
        title: "Course Syllabus",
        triggeringPrincipal_base64: "principal:https://is.cuni.cz",
        referrerInfo: "referrer:https://is.cuni.cz/studium/",
        policyContainer: "policy:csp-1",
      },
    ],
    index: 1,
    userContextId: 3,
  });
});

test("populateContextSubmenu distinguishes exact vs inherited parent rules and toggles live", () => {
  const { btd } = createMockEnv({
    "browser.tabs.deferBackgroundLoad.default": false,
  });
  btd.setSiteRule("https://cuni.cz", btd.STATE_BLOCK);

  function makeEl(tag) {
    const el = {
      tag,
      attrs: new Map(),
      children: [],
      listeners: new Map(),
      hidden: false,
      get firstChild() {
        return this.children[0] || null;
      },
      setAttribute(k, v) {
        this.attrs.set(k, v);
      },
      getAttribute(k) {
        return this.attrs.get(k);
      },
      appendChild(child) {
        child.parent = this;
        this.children.push(child);
      },
      remove() {
        if (this.parent) {
          this.parent.children = this.parent.children.filter(c => c !== this);
        }
      },
      addEventListener(evt, fn) {
        this.listeners.set(evt, fn);
      },
    };
    return el;
  }

  const doc = { createXULElement: makeEl };
  const menu = makeEl("menu");
  const popup = makeEl("menupopup");
  const l10n = {
    formatValueSync(id, args = {}) {
      return `${id}:${JSON.stringify(args)}`;
    },
  };

  const rule = btd.populateContextSubmenu({
    doc,
    menu,
    popup,
    target: "https://dl1.cuni.cz/mod/resource/view.php?id=1",
    l10n,
  });

  assert.equal(menu.hidden, false);
  assert.equal(rule.inheritedHost, "cuni.cz");
  assert.equal(rule.exactState, btd.STATE_DEFAULT);
  assert.equal(rule.effectiveState, btd.STATE_BLOCK);
  assert.equal(popup.children.length, 3);
  assert.equal(popup.children[0].getAttribute("checked"), "true");
  assert.ok(
    popup.children[0]
      .getAttribute("label")
      .includes("waterfox-bg-tab-autoload-option-inherited")
  );

  // Clicking "Allow" sets an exact override on dl1.cuni.cz
  popup.children[1].listeners.get("command")();
  const updated = btd.getSiteRule("https://dl1.cuni.cz/mod/resource/view.php?id=1");
  assert.equal(updated.exactState, btd.STATE_ALLOW);
  assert.equal(updated.shouldDefer, false);
});

test("source contracts for Bug 1347495 SessionStore fix and Bug 1758844 Always-Ask PDF temp fix", () => {
  const sessionStore = fs.readFileSync(
    path.join(REPO_ROOT, "browser/components/sessionstore/SessionStore.sys.mjs"),
    "utf8"
  );
  assert.match(sessionStore, /initialLoadingEntry/);
  assert.match(sessionStore, /initialPendingTriggeringPrincipal/);
  assert.match(sessionStore, /Bug 1347495 \/ 1110297/);
  assert.match(sessionStore, /TabStateCache\.update\(browser\.permanentKey,\s*\{\s*entries:\s*\[pendingEntry\]/s);

  const helperAppDlg = fs.readFileSync(
    path.join(REPO_ROOT, "toolkit/mozapps/downloads/HelperAppDlg.sys.mjs"),
    "utf8"
  );
  assert.match(helperAppDlg, /browser\.download\.alwaysAskOpenInternallyInTmp/);
  assert.match(helperAppDlg, /buildInternalViewTempTarget/);
  assert.match(helperAppDlg, /setDownloadToLaunch\(\s*this\.handleInternally,\s*internalTempTarget/s);
  assert.match(helperAppDlg, /!candidate\.isSymlink\(\)/);

  const downloadCore = fs.readFileSync(
    path.join(REPO_ROOT, "toolkit/components/downloads/DownloadCore.sys.mjs"),
    "utf8"
  );
  assert.match(downloadCore, /tmpDir\.contains\(targetFile\)/);
  assert.match(downloadCore, /browser\.download\.alwaysAskOpenInternallyInTmp/);

  const extHandlerCpp = fs.readFileSync(
    path.join(REPO_ROOT, "uriloader/exthandler/nsExternalHelperAppService.cpp"),
    "utf8"
  );
  assert.match(extHandlerCpp, /browser_download_alwaysAskOpenInternallyInTmp/);
  assert.match(extHandlerCpp, /startInTmpForAlwaysAsk/);
});
