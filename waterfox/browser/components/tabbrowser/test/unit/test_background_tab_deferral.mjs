/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

import {
  createBackgroundTabDeferral,
  formatRuleLabel,
  formatRuleSummary,
  sanitizeLazyTitle,
} from "../../BackgroundTabDeferral.sys.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../../../..");

function makeURI(str) {
  const parsed = new URL(str);
  const scheme = parsed.protocol.replace(/:$/, "");
  return {
    spec: parsed.href,
    scheme,
    host: parsed.hostname,
    displayHost: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : -1,
    schemeIs(s) {
      return scheme === s;
    },
  };
}

function createMockEnv(initialPrefs = {}, { withETLD = false } = {}) {
  const prefs = new Map(Object.entries(initialPrefs));
  // Key: `${origin}|${type}` -> { principal, capability, expireType }
  const perms = new Map();
  const obsListeners = new Map();

  function makePrincipal(uri, attrs = {}) {
    const portSuffix = uri.port > 0 ? `:${uri.port}` : "";
    const origin = `${uri.scheme}://${uri.host}${portSuffix}`;
    return {
      URI: uri,
      origin,
      scheme: uri.scheme,
      privateBrowsingId: attrs.privateBrowsingId ? 1 : 0,
      isSystemPrincipal: false,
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
      getStringPref(name, fallback = "") {
        return prefs.has(name) ? String(prefs.get(name)) : fallback;
      },
      setStringPref(name, value) {
        prefs.set(name, String(value));
      },
      getIntPref(name, fallback = 0) {
        return prefs.has(name) ? Number(prefs.get(name)) : fallback;
      },
      addObserver() {},
    },
    obs: {
      addObserver(obs, topic) {
        if (!obsListeners.has(topic)) {
          obsListeners.set(topic, new Set());
        }
        obsListeners.get(topic).add(obs);
      },
      removeObserver(obs, topic) {
        obsListeners.get(topic)?.delete(obs);
      },
      notifyObservers(subject, topic, data) {
        for (const obs of obsListeners.get(topic) || []) {
          obs.observe(subject, topic, data);
        }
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

  if (withETLD) {
    Services.eTLD = {
      getBaseDomainFromHost(host) {
        const parts = host.toLowerCase().split(".");
        if (parts.length <= 1) {
          throw new Error("NS_ERROR_INSUFFICIENT_DOMAIN_LEVELS");
        }
        const lastTwo = parts.slice(-2).join(".");
        if (lastTwo === "co.uk" || lastTwo === "org.uk") {
          if (parts.length < 3) {
            throw new Error("NS_ERROR_INSUFFICIENT_DOMAIN_LEVELS");
          }
          return parts.slice(-3).join(".");
        }
        return lastTwo;
      },
      getPublicSuffixFromHost(host) {
        const parts = host.toLowerCase().split(".");
        const lastTwo = parts.slice(-2).join(".");
        if (lastTwo === "co.uk" || lastTwo === "org.uk") {
          return lastTwo;
        }
        return parts.at(-1);
      },
    };
  }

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
    NOT_REMOTE: null,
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

function makeXulEl(tag) {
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
    findAll(pred) {
      const out = [];
      for (const child of this.children) {
        if (pred(child)) {
          out.push(child);
        }
        out.push(...child.findAll(pred));
      }
      return out;
    },
  };
  return el;
}

function loadESMInVM(relPath, { imports = {}, globals = {} } = {}) {
  const fullPath = path.join(REPO_ROOT, relPath);
  let src = fs.readFileSync(fullPath, "utf8");

  src = src.replace(
    /^import\s+\{([^}]+)\}\s+from\s+["']([^"']+)["'];/gm,
    (_m, names, spec) => {
      const destructured = names
        .split(",")
        .map(s => s.trim())
        .filter(Boolean)
        .map(s => s.replace(/\s+as\s+/, ": "))
        .join(", ");
      return `const { ${destructured} } = __imports[${JSON.stringify(spec)}] || {};`;
    }
  );

  const exportedNames = [];
  src = src.replace(
    /^export\s+(class|function|var|let|const)\s+([A-Za-z0-9_$]+)/gm,
    (_m, kind, name) => {
      exportedNames.push(name);
      return `${kind} ${name}`;
    }
  );
  src += `\n;${exportedNames.map(n => `__exports.${n} = ${n};`).join("\n")}\n`;

  const exportsObj = {};
  const sandbox = {
    console,
    URL,
    Map,
    Set,
    WeakMap,
    WeakSet,
    WeakRef,
    Promise,
    Error,
    TypeError,
    RangeError,
    JSON,
    Object,
    Array,
    Number,
    String,
    Boolean,
    Math,
    Date,
    structuredClone,
    setTimeout,
    clearTimeout,
    __imports: imports,
    __exports: exportsObj,
    ...globals,
  };
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(src, ctx, { filename: fullPath });
  return { exports: exportsObj, sandbox, ctx };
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

  btd.setSiteRule("https://forum.example.org", btd.STATE_BLOCK);
  assert.equal(
    btd.shouldDeferBackgroundLoad("https://forum.example.org/t/1", {
      inBackground: true,
    }),
    true
  );
  assert.equal(
    btd.shouldDeferBackgroundLoad("https://old.forum.example.org/t/1", {
      inBackground: true,
    }),
    true
  );

  // Specific subdomain ALLOW overrides parent domain BLOCK
  btd.setSiteRule("https://old.forum.example.org", btd.STATE_ALLOW);
  assert.equal(
    btd.shouldDeferBackgroundLoad("https://old.forum.example.org/t/1", {
      inBackground: true,
    }),
    false
  );
  assert.equal(
    btd.shouldDeferBackgroundLoad("https://www.forum.example.org/t/1", {
      inBackground: true,
    }),
    true
  );
});

test("default=true defers unset sites, explicit ALLOW/BLOCK survive flipping default", () => {
  const { btd } = createMockEnv({
    "browser.tabs.deferBackgroundLoad.default": false,
  });

  // Explicitly mark lms.dept.example.edu as ALLOW while default is already ALLOW (false)
  btd.setSiteRule("https://lms.dept.example.edu", btd.STATE_ALLOW);
  // Flip global default to defer (true)
  btd.setDefaultDefer(true);

  assert.equal(
    btd.shouldDeferBackgroundLoad("https://news.example.org/", {
      inBackground: true,
    }),
    true
  );
  // Explicit ALLOW must survive the global default flip!
  assert.equal(
    btd.shouldDeferBackgroundLoad("https://lms.dept.example.edu/course/1", {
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
    "blob:https://app.example.com/1234",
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
  // Even with applyToExtensions=true, blob: tabs still never defer
  assert.equal(
    btd.shouldDeferBackgroundLoad("blob:https://app.example.com/reader", {
      inBackground: true,
      fromExtension: true,
    }),
    false
  );
});

test("private browsing sets session-scoped legacy & matrix rules without polluting persistent scope", () => {
  const { btd, perms, prefs, Services } = createMockEnv({
    "browser.tabs.deferBackgroundLoad.default": false,
  });

  btd.setSiteRule("https://private.example.org/doc.pdf", btd.STATE_BLOCK, {
    isPrivate: true,
  });
  const stored = perms.get("https://private.example.org|bg-tab-autoload");
  assert.ok(stored);
  assert.equal(stored.expireType, Services.perms.EXPIRE_SESSION);
  assert.equal(stored.capability, btd.STATE_BLOCK);

  // Private matrix rule stays out of persistent rules pref and normal windows
  btd.setMatrixRule(
    {
      target: "news.example.org",
      scope: "host",
      direction: "from",
      relation: "cross-site",
      action: "defer",
    },
    { isPrivate: true }
  );
  assert.equal(prefs.has(btd.RULES_PREF), false);
  assert.equal(
    btd.shouldDeferBackgroundLoad("https://drive.example.com/a", {
      inBackground: true,
      openerURI: "https://news.example.org/feed",
      privateBrowsingId: 0,
    }),
    false
  );
  assert.equal(
    btd.shouldDeferBackgroundLoad("https://drive.example.com/a", {
      inBackground: true,
      openerURI: "https://news.example.org/feed",
      privateBrowsingId: 1,
    }),
    true
  );

  // Exiting last private window clears private session matrix rules automatically
  Services.obs.notifyObservers(null, "last-pb-context-exited", "");
  assert.equal(
    btd.shouldDeferBackgroundLoad("https://drive.example.com/a", {
      inBackground: true,
      openerURI: "https://news.example.org/feed",
      privateBrowsingId: 1,
    }),
    false
  );
});

test("legacy flat rules formats auto-normalize to TO / any / exact-host (or *.domain)", () => {
  const { btd, Services } = createMockEnv({
    "browser.tabs.deferBackgroundLoad.default": false,
    "browser.tabs.deferBackgroundLoad.rules": JSON.stringify({
      "docs.example.com": "defer",
      "*.archive.example.org": 2,
      "fast.example.edu": "allow",
    }),
  });

  const parsed = btd.getMatrixRules();
  assert.equal(parsed.length, 3);
  assert.deepEqual(
    parsed.find(r => r.target === "docs.example.com"),
    {
      target: "docs.example.com",
      scope: "host",
      direction: "to",
      relation: "any",
      action: "defer",
      session: false,
    }
  );
  assert.deepEqual(
    parsed.find(r => r.target === "archive.example.org"),
    {
      target: "archive.example.org",
      scope: "domain",
      direction: "to",
      relation: "any",
      action: "defer",
      session: false,
    }
  );

  // Exact host rule from legacy flat entry does NOT bleed to subdomains
  assert.equal(
    btd.shouldDeferBackgroundLoad("https://docs.example.com/page", {
      inBackground: true,
    }),
    true
  );
  assert.equal(
    btd.shouldDeferBackgroundLoad("https://sub.docs.example.com/page", {
      inBackground: true,
    }),
    false
  );
  // Wildcard *.archive.example.org DOES cover subdomains
  assert.equal(
    btd.shouldDeferBackgroundLoad("https://deep.archive.example.org/page", {
      inBackground: true,
    }),
    true
  );

  // Sparse array legacy entries also normalize cleanly & invalid entries are skipped
  Services.prefs.setStringPref(
    btd.RULES_PREF,
    JSON.stringify([
      { host: "portal.example.edu", state: 2 },
      { target: "co.uk", scope: "domain", action: "defer" },
      { target: "127.0.0.1", scope: "domain", action: "defer" },
      { target: "localhost", scope: "domain", action: "defer" },
    ])
  );
  assert.deepEqual(btd.getMatrixRules(), [
    {
      target: "portal.example.edu",
      scope: "host",
      direction: "to",
      relation: "any",
      action: "defer",
      session: false,
    },
  ]);
  assert.throws(() =>
    btd.setMatrixRule({ target: "co.uk", scope: "domain", action: "defer" })
  );
});

test("matrix 2x3 TO/FROM/Both + same-site/cross-site + host/*.domain evaluation & eTLD+1", () => {
  for (const withETLD of [false, true]) {
    const { btd } = createMockEnv(
      { "browser.tabs.deferBackgroundLoad.default": false },
      { withETLD }
    );

    // 1. FROM *.example.org cross-site -> defer
    btd.setMatrixRule({
      target: "example.org",
      scope: "domain",
      direction: "from",
      relation: "cross-site",
      action: "defer",
    });

    // Cross-site from subdomain of example.org -> defers!
    const crossFrom = btd.explainDeferralDecision(
      "https://drive.example.com/doc",
      "https://news.example.org/story"
    );
    assert.equal(crossFrom.shouldDefer, true);
    assert.equal(crossFrom.relation, "cross-site");
    assert.equal(crossFrom.source, "rule");
    assert.equal(
      crossFrom.summary,
      "Matched: FROM example.org (cross-site, *.domain) \u2192 Defer"
    );

    // Same-site within example.org -> does NOT match cross-site rule!
    const sameFrom = btd.explainDeferralDecision(
      "https://blog.example.org/post",
      "https://news.example.org/story"
    );
    assert.equal(sameFrom.shouldDefer, false);
    assert.equal(sameFrom.relation, "same-site");
    assert.equal(sameFrom.source, "default");
    assert.equal(sameFrom.summary, "Default policy (no site rule matched)");

    // Opening TO example.org with no opener -> does NOT match FROM or cross-site!
    const noOpener = btd.explainDeferralDecision("https://news.example.org/story", null);
    assert.equal(noOpener.shouldDefer, false);
    assert.equal(noOpener.relation, "none");
    assert.equal(noOpener.source, "default");

    // 2. Same-site across sibling subdomains (mail.example.com -> drive.example.com)
    btd.setDefaultDefer(true);
    btd.setMatrixRule({
      target: "example.com",
      scope: "domain",
      direction: "both",
      relation: "same-site",
      action: "eager",
    });
    const sameSub = btd.explainDeferralDecision(
      "https://drive.example.com/file",
      "https://mail.example.com/inbox"
    );
    assert.equal(sameSub.shouldDefer, false);
    assert.equal(sameSub.relation, "same-site");
    assert.equal(
      sameSub.summary,
      "Matched: BOTH example.com (same-site, *.domain) \u2192 Load immediately"
    );

    // Multi-part public suffix (co.uk): mail.site.co.uk -> docs.site.co.uk is same-site,
    // while other.co.uk -> docs.site.co.uk is cross-site.
    assert.equal(
      btd.computeSiteRelation("docs.site.co.uk", "mail.site.co.uk"),
      "same-site"
    );
    assert.equal(
      btd.computeSiteRelation("docs.site.co.uk", "other.co.uk"),
      "cross-site"
    );

    // 3. Scope "host" matches exact host ONLY (not subdomains)
    btd.setDefaultDefer(false);
    btd.setMatrixRule({
      target: "app.example.edu",
      scope: "host",
      direction: "to",
      relation: "any",
      action: "defer",
    });
    assert.equal(
      btd.shouldDeferBackgroundLoad("https://app.example.edu/x", {
        inBackground: true,
      }),
      true
    );
    assert.equal(
      btd.shouldDeferBackgroundLoad("https://sub.app.example.edu/x", {
        inBackground: true,
      }),
      false
    );

    // 4. Setting action="default" removes the rule cleanly
    btd.setMatrixRule({
      target: "app.example.edu",
      scope: "host",
      direction: "to",
      relation: "any",
      action: "default",
    });
    assert.equal(
      btd.shouldDeferBackgroundLoad("https://app.example.edu/x", {
        inBackground: true,
      }),
      false
    );
  }
});

test("deterministic specificity precedence and TO-beats-FROM tie-break", () => {
  const { btd } = createMockEnv({
    "browser.tabs.deferBackgroundLoad.default": false,
  });

  // Rule A: *.domain + cross-site + FROM -> defer
  btd.setMatrixRule({
    target: "example.org",
    scope: "domain",
    direction: "from",
    relation: "cross-site",
    action: "defer",
  });
  // Rule B: exact host + any + TO -> eager
  btd.setMatrixRule({
    target: "drive.example.com",
    scope: "host",
    direction: "to",
    relation: "any",
    action: "eager",
  });

  // Precedence #1: exact host > *.domain
  const p1 = btd.explainDeferralDecision(
    "https://drive.example.com/sheet",
    "https://news.example.org/feed"
  );
  assert.equal(p1.shouldDefer, false);
  assert.equal(p1.matchedRule.scope, "host");
  assert.equal(
    p1.summary,
    "Matched: TO drive.example.com (any, exact host) \u2192 Load immediately"
  );

  // Precedence #2: same-site/cross-site > any (at equal host scope)
  btd.setMatrixRule({
    target: "news.example.org",
    scope: "host",
    direction: "from",
    relation: "cross-site",
    action: "defer",
  });
  const p2 = btd.explainDeferralDecision(
    "https://drive.example.com/sheet",
    "https://news.example.org/feed"
  );
  assert.equal(p2.shouldDefer, true);
  assert.equal(p2.matchedRule.direction, "from");
  assert.equal(p2.matchedRule.relation, "cross-site");
  assert.equal(p2.tieBroken, false);

  // Precedence #3: explicit TO/FROM > BOTH (at equal host scope + cross-site)
  btd.setMatrixRule({
    target: "drive.example.com",
    scope: "host",
    direction: "both",
    relation: "cross-site",
    action: "eager",
  });
  const p3 = btd.explainDeferralDecision(
    "https://drive.example.com/sheet",
    "https://news.example.org/feed"
  );
  assert.equal(p3.shouldDefer, true, "explicit FROM beats BOTH at equal scope+relation");
  assert.equal(p3.matchedRule.direction, "from");

  // Precedence #4: equal-specificity conflict between explicit TO and explicit FROM -> TO wins tie!
  btd.setMatrixRule({
    target: "drive.example.com",
    scope: "host",
    direction: "to",
    relation: "cross-site",
    action: "eager",
  });
  const p4 = btd.explainDeferralDecision(
    "https://drive.example.com/sheet",
    "https://news.example.org/feed"
  );
  assert.equal(p4.shouldDefer, false, "TO beats FROM on equal-rank conflict");
  assert.equal(p4.matchedRule.direction, "to");
  assert.equal(p4.matchedRule.target, "drive.example.com");
  assert.equal(p4.tieBroken, true);

  // Deeper *.domain suffix beats shallower *.domain suffix
  btd.setMatrixRule({
    target: "example.edu",
    scope: "domain",
    direction: "to",
    relation: "any",
    action: "defer",
  });
  btd.setMatrixRule({
    target: "dept.example.edu",
    scope: "domain",
    direction: "to",
    relation: "any",
    action: "eager",
  });
  const deeper = btd.explainDeferralDecision("https://lms.dept.example.edu/a", null);
  assert.equal(deeper.shouldDefer, false);
  assert.equal(deeper.matchedRule.target, "dept.example.edu");

  // formatRuleLabel / formatRuleSummary helpers
  assert.equal(
    formatRuleLabel({
      target: "example.org",
      scope: "domain",
      direction: "from",
      relation: "cross-site",
      action: "defer",
    }),
    "*.example.org (FROM \u00b7 Cross-site)"
  );
  assert.equal(formatRuleSummary(null), "Default policy (no site rule matched)");
});

test("top-level setSiteRule clears shadowing (host, to, any) matrix entry while keeping orthogonal rules", () => {
  const { btd } = createMockEnv({
    "browser.tabs.deferBackgroundLoad.default": false,
  });

  btd.setMatrixRule({
    target: "docs.example.com",
    scope: "host",
    direction: "to",
    relation: "any",
    action: "defer",
  });
  btd.setMatrixRule({
    target: "docs.example.com",
    scope: "host",
    direction: "from",
    relation: "cross-site",
    action: "defer",
  });

  // Top-level quick toggle to ALLOW must not be shadowed by old (host, to, any) matrix entry
  btd.setSiteRule("https://docs.example.com", btd.STATE_ALLOW);
  assert.equal(
    btd.shouldDeferBackgroundLoad("https://docs.example.com/a", {
      inBackground: true,
    }),
    false
  );
  // Orthogonal FROM cross-site rule remains intact!
  assert.equal(
    btd.shouldDeferBackgroundLoad("https://other.example.org/b", {
      inBackground: true,
      openerURI: "https://docs.example.com/a",
    }),
    true
  );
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
    url: "https://portal.example.edu/courses/doc.pdf",
    title: "  Course Syllabus  ",
    triggeringPrincipal: { origin: "https://portal.example.edu" },
    referrerInfo: { spec: "https://portal.example.edu/courses/" },
    policyContainer: { id: "csp-1" },
    userContextId: 3,
  });

  assert.deepEqual(state, {
    entries: [
      {
        url: "https://portal.example.edu/courses/doc.pdf",
        title: "Course Syllabus",
        triggeringPrincipal_base64: "principal:https://portal.example.edu",
        referrerInfo: "referrer:https://portal.example.edu/courses/",
        policyContainer: "policy:csp-1",
      },
    ],
    index: 1,
    userContextId: 3,
  });
});

test("populateContextSubmenu keeps top level fast and exposes Advanced rules (readout, scope toggle, 2x3 TO/FROM + relation)", () => {
  const { btd } = createMockEnv({
    "browser.tabs.deferBackgroundLoad.default": false,
  });
  btd.setSiteRule("https://example.edu", btd.STATE_BLOCK);

  const doc = { createXULElement: makeXulEl };
  const menu = makeXulEl("menu");
  const popup = makeXulEl("menupopup");
  const l10n = {
    formatValueSync(id, args = {}) {
      return `${id}:${JSON.stringify(args)}`;
    },
  };

  const rule = btd.populateContextSubmenu({
    doc,
    menu,
    popup,
    target: "https://courses.example.edu/mod/resource/view.php?id=1",
    opener: "https://news.example.org/link",
    l10n,
  });

  assert.equal(menu.hidden, false);
  assert.equal(rule.inheritedHost, "example.edu");
  assert.equal(rule.exactState, btd.STATE_DEFAULT);
  assert.equal(rule.effectiveState, btd.STATE_BLOCK);
  // Top level: 3 fast radios + separator + Advanced rules submenu
  assert.equal(popup.children.length, 5);
  assert.equal(popup.children[0].getAttribute("checked"), "true");
  assert.ok(
    popup.children[0]
      .getAttribute("label")
      .includes("waterfox-bg-tab-autoload-option-inherited")
  );
  assert.equal(popup.children[3].tag, "menuseparator");
  const advMenu = popup.children[4];
  assert.equal(advMenu.getAttribute("class"), "bg-tab-autoload-advanced-menu");
  const advPopup = advMenu.children[0];

  // Active match readout is first item inside Advanced and disabled
  const readout = advPopup.children[0];
  assert.equal(readout.getAttribute("disabled"), "true");
  assert.equal(readout.getAttribute("class"), "bg-tab-autoload-active-match");
  assert.ok(
    readout
      .getAttribute("label")
      .includes("Matched: TO example.edu (any, *.domain)")
  );

  // Scope toggle is shown because courses.example.edu !== example.edu
  const scopeHost = advPopup.findAll(
    el => el.getAttribute("class") === "bg-tab-autoload-scope-host"
  )[0];
  const scopeDomain = advPopup.findAll(
    el => el.getAttribute("class") === "bg-tab-autoload-scope-domain"
  )[0];
  assert.ok(scopeHost && scopeDomain);
  assert.equal(scopeHost.getAttribute("checked"), "true");
  assert.equal(scopeDomain.getAttribute("closemenu"), "none");

  // Toggle scope to *.example.edu live inside Advanced menu
  scopeDomain.listeners.get("command")();
  const dirMenus = advPopup.findAll(
    el => el.getAttribute("class") === "bg-tab-autoload-dir-menu"
  );
  assert.deepEqual(
    dirMenus.map(m => [
      m.getAttribute("data-direction"),
      m.getAttribute("data-scope"),
      m.getAttribute("data-target"),
    ]),
    [
      ["to", "domain", "example.edu"],
      ["from", "domain", "example.edu"],
      ["both", "domain", "example.edu"],
    ]
  );

  // Click FROM -> Cross-site only -> Defer inside *.example.edu
  const fromCrossDefer = dirMenus[1].findAll(
    el =>
      el.getAttribute("class") === "bg-tab-autoload-matrix-action" &&
      el.getAttribute("data-relation") === "cross-site" &&
      el.getAttribute("value") === "defer"
  )[0];
  assert.ok(fromCrossDefer);
  fromCrossDefer.listeners.get("command")();

  assert.equal(
    btd.shouldDeferBackgroundLoad("https://external.example.com/doc", {
      inBackground: true,
      openerURI: "https://courses.example.edu/page",
    }),
    true
  );

  // Re-opening menu on apex domain (example.edu === baseDomain) hides scope toggle
  // and shows Clear advanced rules item
  btd.populateContextSubmenu({
    doc,
    menu,
    popup,
    target: "https://example.edu/",
    l10n,
  });
  const advPopupApex = popup.children[4].children[0];
  assert.equal(
    advPopupApex.findAll(
      el => el.getAttribute("class") === "bg-tab-autoload-scope-domain"
    ).length,
    0,
    "Scope toggle must be hidden when host === baseDomain"
  );
  const clearItem = advPopupApex.findAll(
    el => el.getAttribute("class") === "bg-tab-autoload-clear-advanced"
  )[0];
  assert.ok(clearItem);
  clearItem.listeners.get("command")();
  assert.equal(btd.getMatrixRules().length, 0);

  // Clicking top-level "Allow" sets an exact override on courses.example.edu
  btd.populateContextSubmenu({
    doc,
    menu,
    popup,
    target: "https://courses.example.edu/mod/resource/view.php?id=1",
    l10n,
  });
  popup.children[1].listeners.get("command")();
  const updated = btd.getSiteRule(
    "https://courses.example.edu/mod/resource/view.php?id=1"
  );
  assert.equal(updated.exactState, btd.STATE_ALLOW);
  assert.equal(updated.shouldDefer, false);
});

test("end-to-end openerURI propagation through BrowserDOMWindow, URILoadingHelper, tabbrowser, tab._mouseenter, MiddleClickSmartOpenParent, and nsContextMenu", () => {
  const { Services, btd } = createMockEnv({
    "browser.tabs.deferBackgroundLoad.default": false,
    "browser.tabs.loadDivertedInBackground": true,
    "browser.tabs.loadInBackground": true,
    "browser.tabs.insertAfterCurrent": false,
    "browser.link.open_newwindow": 3,
    "browser.link.force_default_user_context_id_for_external_opens": true,
  });

  // FROM *.example.org cross-site -> defer; same-site -> stays default (eager)
  btd.setMatrixRule({
    target: "example.org",
    scope: "domain",
    direction: "from",
    relation: "cross-site",
    action: "defer",
  });

  // 1. BrowserDOMWindow.#openURIInNewTab propagates openerURI from aOpenerBrowser / aTriggeringPrincipal
  const Ci = {
    nsIBrowserDOMWindow: {
      OPEN_DEFAULTWINDOW: 0,
      OPEN_CURRENTWINDOW: 1,
      OPEN_NEWWINDOW: 2,
      OPEN_NEWTAB: 3,
      OPEN_NEWTAB_BACKGROUND: 4,
      OPEN_NEWTAB_FOREGROUND: 5,
      OPEN_NEWTAB_AFTER_CURRENT: 6,
      OPEN_PRINT_BROWSER: 7,
      OPEN_EXTERNAL: 1,
      OPEN_NEW: 0,
      OPEN_NO_REFERRER: 4,
    },
    nsIScriptSecurityManager: { DEFAULT_USER_CONTEXT_ID: 0 },
    nsIReferrerInfo: { EMPTY: 0 },
    nsIWebNavigation: {
      LOAD_FLAGS_NONE: 0,
      LOAD_FLAGS_FROM_EXTERNAL: 1,
      LOAD_FLAGS_FIRST_LOAD: 2,
    },
  };
  const Cr = { NS_ERROR_FAILURE: 0x80004005 };
  const Components = {
    Constructor: () =>
      class ReferrerInfo {
        constructor(policy, send, uri) {
          this.policy = policy;
          this.send = send;
          this.uri = uri;
        }
      },
    Exception: (msg, code) => Object.assign(new Error(msg), { result: code }),
  };
  const moduleRegistry = {
    "resource:///modules/BackgroundTabDeferral.sys.mjs": {
      BackgroundTabDeferral: btd,
    },
    "resource:///modules/MiddleClickSmartOpenParent.sys.mjs": {
      MiddleClickSmartOpenParent: { consumeMiddleClickHint: () => null },
    },
    "resource://nimbus/ExperimentAPI.sys.mjs": {
      NimbusFeatures: {
        externalLinkHandling: {
          recordExposureEvent() {},
          getVariable: () => -1,
        },
      },
    },
    "resource:///modules/TabIsolation.sys.mjs": {
      TabIsolation: { resolveContext: () => 0 },
    },
    "resource:///modules/taskbartabs/TaskbarTabsUtils.sys.mjs": {
      TaskbarTabsUtils: { isTaskbarTabWindow: () => false },
    },
    "resource:///modules/URILoadingHelper.sys.mjs": {
      URILoadingHelper: { guessUserContextId: () => 0 },
    },
    "resource:///modules/WfTabAuthority.sys.mjs": {
      WfTabAuthority: {
        isWindowPrivate: () => false,
        isTabPrivate: () => false,
        isBrowserPrivate: () => false,
      },
    },
  };
  const ChromeUtils = {
    defineESModuleGetters(target, map) {
      for (const [k, spec] of Object.entries(map)) {
        Object.defineProperty(target, k, {
          get: () => moduleRegistry[spec]?.[k],
          configurable: true,
        });
      }
    },
    defineLazyGetter(target, name, fn) {
      Object.defineProperty(target, name, { get: fn, configurable: true });
    },
    generateQI: () => () => {},
  };
  const XPCOMUtils = {
    defineLazyPreferenceGetter(target, name, pref) {
      Object.defineProperty(target, name, {
        get: () => Services.prefs.getBoolPref(pref, false),
        configurable: true,
      });
    },
  };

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
        "resource://gre/modules/XPCOMUtils.sys.mjs": { XPCOMUtils },
      },
      globals: { Ci, Cr, Components, ChromeUtils, Services },
    }
  );

  const bdwTabs = [];
  const bdwWin = {
    toolbar: { visible: true },
    focus() {},
    gBrowser: {
      selectedTab: { id: "sel" },
      addTab(uri, opts) {
        const tab = {
          uri,
          opts,
          linkedBrowser: {
            isLazy: Boolean(opts.createLazyBrowser),
            browsingContext: opts.createLazyBrowser ? null : { id: "live" },
          },
        };
        bdwTabs.push(tab);
        return tab;
      },
      getBrowserForTab: t => t.linkedBrowser,
    },
  };
  const bdw = new bdwExports.BrowserDOMWindow(bdwWin);

  // Cross-site FROM news.example.org -> drive.example.com => DEFERRED!
  bdw.openURIInFrame(
    makeURI("https://drive.example.com/file"),
    {
      referrerInfo: null,
      isPrivate: false,
      openWindowInfo: null,
      openerBrowser: { currentURI: makeURI("https://news.example.org/post") },
      triggeringPrincipal: { origin: "https://news.example.org", isSystemPrincipal: false },
      policyContainer: null,
    },
    Ci.nsIBrowserDOMWindow.OPEN_NEWTAB_BACKGROUND,
    Ci.nsIBrowserDOMWindow.OPEN_NEW,
    ""
  );
  assert.equal(bdwTabs.at(-1).opts.createLazyBrowser, true);
  assert.equal(bdwTabs.at(-1).opts.openerURI, "https://news.example.org/post");

  // Same-site FROM news.example.org -> blog.example.org => EAGER!
  bdw.openURIInFrame(
    makeURI("https://blog.example.org/article"),
    {
      referrerInfo: null,
      isPrivate: false,
      openWindowInfo: null,
      openerBrowser: { currentURI: makeURI("https://news.example.org/post") },
      triggeringPrincipal: { origin: "https://news.example.org", isSystemPrincipal: false },
      policyContainer: null,
    },
    Ci.nsIBrowserDOMWindow.OPEN_NEWTAB_BACKGROUND,
    Ci.nsIBrowserDOMWindow.OPEN_NEW,
    ""
  );
  assert.equal(bdwTabs.at(-1).opts.createLazyBrowser, undefined);

  // External link (system principal, no opener) => EAGER!
  bdw.openURI(
    makeURI("https://drive.example.com/external"),
    null,
    Ci.nsIBrowserDOMWindow.OPEN_NEWTAB_BACKGROUND,
    Ci.nsIBrowserDOMWindow.OPEN_EXTERNAL,
    { origin: "[System Principal]", isSystemPrincipal: true },
    null
  );
  assert.equal(bdwTabs.at(-1).opts.createLazyBrowser, undefined);
  assert.equal(bdwTabs.at(-1).opts.openerURI, null);

  // 2. Tabbrowser.loadTabs propagates openerURI to both i===0 and i>=1
  const tabbrowserSrc = fs.readFileSync(
    path.join(REPO_ROOT, "browser/components/tabbrowser/content/tabbrowser.js"),
    "utf8"
  );
  const tbWindow = {};
  const tbSandbox = {
    console,
    window: tbWindow,
    Services,
    PrivateBrowsingUtils: { isWindowPrivate: () => false },
    E10SUtils: { NOT_REMOTE: null },
    ChromeUtils: {
      defineESModuleGetters() {},
      defineLazyGetter() {},
      generateQI: () => () => {},
      predictRemoteTypeForURI: () => "web",
    },
    XPCOMUtils: { defineLazyPreferenceGetter() {} },
    SessionStore: {},
    Ci: {
      nsIWebNavigation: {
        LOAD_FLAGS_NONE: 0,
        LOAD_FLAGS_FROM_EXTERNAL: 1,
        LOAD_FLAGS_FIRST_LOAD: 2,
        LOAD_FLAGS_DISALLOW_INHERIT_PRINCIPAL: 4,
        LOAD_FLAGS_ALLOW_THIRD_PARTY_FIXUP: 8,
        LOAD_FLAGS_FIXUP_SCHEME_TYPOS: 16,
        LOAD_FLAGS_FORCE_ALLOW_DATA_URI: 32,
        LOAD_FLAGS_DISABLE_TRR: 64,
      },
      nsIWebProgressListener: {
        STATE_START: 1,
        STATE_STOP: 2,
        STATE_IS_NETWORK: 4,
        STATE_RESTORING: 8,
      },
    },
    AppConstants: { NIGHTLY_BUILD: false, MOZ_CRASHREPORTER: false },
    document: { createDocumentFragment: () => ({ appendChild() {} }) },
    CustomEvent: class CustomEvent {
      constructor(t, init = {}) {
        this.type = t;
        this.detail = init.detail;
      }
    },
  };
  tbSandbox.globalThis = tbSandbox;
  vm.runInContext(tabbrowserSrc, vm.createContext(tbSandbox), {
    filename: "tabbrowser.js",
  });
  const tb = Object.create(tbWindow.Tabbrowser.prototype);
  tb.BackgroundTabDeferral = btd;
  tb.isTabGroupLabel = () => false;
  const loadedTabs = [];
  tb.addTab = (uri, params) => {
    const t = { uri, params, _tPos: loadedTabs.length + 1 };
    loadedTabs.push(t);
    return t;
  };
  tb.loadTabs(
    ["https://drive.example.com/a", "https://blog.example.org/b", "https://docs.example.com/c"],
    {
      inBackground: true,
      openerURI: "https://news.example.org/index",
      triggeringPrincipal: { origin: "https://news.example.org", isSystemPrincipal: false },
    }
  );
  assert.equal(loadedTabs[0].params.createLazyBrowser, true, "i=0 cross-site FROM defers");
  assert.equal(loadedTabs[0].params.openerURI, "https://news.example.org/index");
  assert.equal(loadedTabs[1].params.createLazyBrowser, undefined, "i=1 same-site FROM stays eager");
  assert.equal(loadedTabs[2].params.createLazyBrowser, true, "i=2 cross-site FROM defers");

  // 3. tab._mouseenter respects _deferralOpenerURI so FROM-deferred tabs skip hover preconnect
  const tabSrc = fs.readFileSync(
    path.join(REPO_ROOT, "browser/components/tabbrowser/content/tab.js"),
    "utf8"
  );
  class BaseMozTab {
    constructor() {
      this._attrs = new Map();
    }
    hasAttribute(k) {
      return this._attrs.has(k);
    }
    getAttribute(k) {
      return this._attrs.get(k) ?? null;
    }
    setAttribute(k, v) {
      this._attrs.set(k, String(v));
    }
    removeAttribute(k) {
      this._attrs.delete(k);
    }
    addEventListener() {}
    dispatchEvent() {}
  }
  const definedTabs = new Map();
  const hoverConnects = [];
  const lazyUrls = new WeakMap();
  const tabSandbox = {
    console,
    CustomEvent: class CustomEvent {
      constructor(t, init = {}) {
        this.type = t;
        this.detail = init.detail;
      }
    },
    MozElements: { MozTab: BaseMozTab },
    customElements: { define: (n, c) => definedTabs.set(n, c) },
    ChromeUtils: {
      defineESModuleGetters(target, map) {
        for (const [k, spec] of Object.entries(map)) {
          Object.defineProperty(target, k, {
            get: () =>
              spec === "resource:///modules/BackgroundTabDeferral.sys.mjs"
                ? btd
                : undefined,
            configurable: true,
          });
        }
      },
    },
    PrivateBrowsingUtils: { isWindowPrivate: () => false },
    window: {},
    Services,
    SessionStore: {
      getLazyTabValue: (tab, key) => (key === "url" ? lazyUrls.get(tab) : undefined),
      speculativeConnectOnTabHover: tab => hoverConnects.push(tab),
    },
  };
  tabSandbox.globalThis = tabSandbox;
  vm.runInContext(tabSrc, vm.createContext(tabSandbox), { filename: "tab.js" });
  const MozTabbrowserTab = definedTabs.get("tabbrowser-tab");
  const fromDeferredTab = new MozTabbrowserTab();
  fromDeferredTab.setAttribute("pending", "true");
  fromDeferredTab.linkedPanel = "";
  fromDeferredTab.linkedBrowser = { unselectedTabHover() {} };
  fromDeferredTab._deferralOpenerURI = "https://news.example.org/story";
  lazyUrls.set(fromDeferredTab, "https://drive.example.com/heavy");
  fromDeferredTab._mouseenter();
  assert.equal(
    hoverConnects.length,
    0,
    "FROM-deferred unloaded tab must NOT preconnect on hover"
  );

  // 4. MiddleClickSmartOpenParent propagates openerURI to openLinkIn
  const openLinkCalls = [];
  const mmbRegistry = {
    "resource:///modules/BackgroundTabDeferral.sys.mjs": {
      BackgroundTabDeferral: btd,
    },
    "resource://gre/modules/BrowserUtils.sys.mjs": {
      BrowserUtils: { whereToOpenLink: () => "tab" },
    },
    "resource://gre/modules/E10SUtils.sys.mjs": {
      E10SUtils: {
        deserializeReferrerInfo: () => null,
        deserializePolicyContainer: () => null,
      },
    },
    "moz-src:///browser/components/places/PlacesUIUtils.sys.mjs": {
      PlacesUIUtils: { markPageAsFollowedLink() {} },
    },
    "resource://gre/modules/PrivateBrowsingUtils.sys.mjs": {
      PrivateBrowsingUtils: { isWindowPrivate: () => false },
    },
    "resource:///modules/sessionstore/TabStateFlusher.sys.mjs": {
      TabStateFlusher: { flush: async () => {} },
    },
    "resource://gre/modules/WebNavigationFrames.sys.mjs": {
      WebNavigationFrames: { getFrameId: () => 0 },
    },
    "resource:///modules/WfTabAuthority.sys.mjs": {
      WfTabAuthority: {
        isWindowPrivate: () => false,
        isTabPrivate: () => false,
        isBrowserPrivate: () => false,
      },
    },
  };
  const { exports: mmbExports } = loadESMInVM(
    "waterfox/browser/components/tabbrowser/MiddleClickSmartOpenParent.sys.mjs",
    {
      globals: {
        JSWindowActorParent: class {},
        ChromeUtils: {
          defineESModuleGetters(target, map) {
            for (const [k, spec] of Object.entries(map)) {
              Object.defineProperty(target, k, {
                get: () => mmbRegistry[spec]?.[k],
                configurable: true,
              });
            }
          },
          generateQI: () => () => {},
        },
        Services,
        Ci: {
          nsIWebProgress: {
            NOTIFY_STATE_DOCUMENT: 1,
            NOTIFY_STATE_NETWORK: 2,
            NOTIFY_LOCATION: 4,
          },
          nsIWebProgressListener: {
            STATE_STOP: 1,
            STATE_IS_DOCUMENT: 2,
            STATE_IS_NETWORK: 4,
          },
        },
      },
    }
  );
  const mmbActor = new mmbExports.MiddleClickSmartOpenParent();
  mmbActor.manager = {
    documentPrincipal: {
      URI: makeURI("https://news.example.org/list"),
      originAttributes: {},
    },
    documentStoragePrincipal: {},
    browsingContext: {
      usePrivateBrowsing: false,
      top: {
        embedderElement: {
          characterSet: "UTF-8",
          currentURI: makeURI("https://news.example.org/list"),
          documentGlobal: {
            openLinkIn(href, where, params) {
              openLinkCalls.push({ href, where, params });
            },
          },
        },
      },
    },
  };
  mmbActor.receiveMessage({
    name: "MiddleClickSmartOpen:Open",
    data: { href: "https://drive.example.com/item", shiftKey: false },
  });
  assert.equal(openLinkCalls.length, 1);
  assert.equal(
    openLinkCalls[0].params.openerURI,
    "https://news.example.org/list"
  );

  // 5. URILoadingHelper.openLinkIn propagates openerURI to shouldDeferBackgroundLoad AND gBrowser.addTab
  const ulhRegistry = {
    "resource:///modules/AboutNewTab.sys.mjs": {
      AboutNewTab: { willNotifyUser: false },
    },
    "resource:///modules/BackgroundTabDeferral.sys.mjs": {
      BackgroundTabDeferral: btd,
    },
    "resource:///modules/BrowserWindowTracker.sys.mjs": {
      BrowserWindowTracker: { getTopWindow: () => null },
    },
    "resource:///modules/TabIsolation.sys.mjs": {
      TabIsolation: { resolveContext: () => 0 },
    },
  };
  const { exports: ulhExports } = loadESMInVM(
    "browser/modules/URILoadingHelper.sys.mjs",
    {
      imports: {
        "resource://gre/modules/AppConstants.sys.mjs": {
          AppConstants: { BROWSER_CHROME_URL: "chrome://browser/content/browser.xhtml" },
        },
        "resource://gre/modules/BrowserUtils.sys.mjs": {
          BrowserUtils: {
            willLoadInBackground: (_where, p) => Boolean(p.inBackground),
          },
        },
        "resource://gre/modules/PrivateBrowsingUtils.sys.mjs": {
          PrivateBrowsingUtils: { isWindowPrivate: () => false },
        },
      },
      globals: {
        Ci: {
          nsIScriptSecurityManager: { DEFAULT_USER_CONTEXT_ID: 0 },
          nsIReferrerInfo: { EMPTY: 0 },
        },
        Components,
        ChromeUtils: {
          defineESModuleGetters(target, map) {
            for (const [k, spec] of Object.entries(map)) {
              Object.defineProperty(target, k, {
                get: () => ulhRegistry[spec]?.[k],
                configurable: true,
              });
            }
          },
          defineLazyGetter(target, name, fn) {
            Object.defineProperty(target, name, { get: fn, configurable: true });
          },
        },
        Services,
      },
    }
  );
  const ulhAdded = [];
  const ulhWin = {
    toolbar: { visible: true },
    document: {
      activeElement: null,
      documentElement: {
        getAttribute: k => (k === "windowtype" ? "navigator:browser" : null),
        hasAttribute: () => false,
      },
    },
    gURLBar: {
      inputField: {},
      controller: { engagementEvent: { handleBounceEventTrigger() {} } },
    },
    isBlankPageURL: () => false,
    focus() {},
    gBrowser: {
      selectedBrowser: { currentURI: makeURI("https://news.example.org/home") },
      addTab(uri, opts) {
        const tab = { uri, opts, linkedBrowser: { isLazy: Boolean(opts.createLazyBrowser) } };
        ulhAdded.push(tab);
        return tab;
      },
    },
  };
  ulhWin.top = ulhWin;
  ulhExports.URILoadingHelper.openLinkIn(
    ulhWin,
    "https://drive.example.com/report",
    "tab",
    {
      inBackground: true,
      openerURI: "https://news.example.org/home",
      triggeringPrincipal: { origin: "https://news.example.org", isSystemPrincipal: false },
    }
  );
  assert.equal(ulhAdded.at(-1).opts.createLazyBrowser, true);
  assert.equal(ulhAdded.at(-1).opts.openerURI, "https://news.example.org/home");

  ulhExports.URILoadingHelper.openLinkIn(
    ulhWin,
    "https://blog.example.org/local",
    "tab",
    {
      inBackground: true,
      openerURI: "https://news.example.org/home",
      triggeringPrincipal: { origin: "https://news.example.org", isSystemPrincipal: false },
    }
  );
  assert.equal(ulhAdded.at(-1).opts.createLazyBrowser, undefined);

  // 6. Source wiring checks for nsContextMenu, URILoadingHelper, TabFeatures, permissions.js, waterfoxTabs.mjs
  const nsContextMenu = fs.readFileSync(
    path.join(REPO_ROOT, "browser/base/content/nsContextMenu.sys.mjs"),
    "utf8"
  );
  assert.match(nsContextMenu, /this\.principal\.URI\?\.spec/);
  assert.match(nsContextMenu, /this\.browser\?\.currentURI\?\.spec/);
  assert.match(nsContextMenu, /openerURI:\s*this\._resolveOpenerURI\(\)/);

  const uriLoadingHelper = fs.readFileSync(
    path.join(REPO_ROOT, "browser/modules/URILoadingHelper.sys.mjs"),
    "utf8"
  );
  assert.match(uriLoadingHelper, /resolveOpenerURI\?\.\(/);
  assert.match(uriLoadingHelper, /openerURI,\s*\n\s*openerBrowser: params\.openerBrowser/);

  const tabFeatures = fs.readFileSync(
    path.join(REPO_ROOT, "waterfox/browser/components/tabfeatures/TabFeatures.sys.mjs"),
    "utf8"
  );
  assert.match(tabFeatures, /opener:\s*openerUrl/);

  const permissionsJs = fs.readFileSync(
    path.join(REPO_ROOT, "browser/components/preferences/dialogs/permissions.js"),
    "utf8"
  );
  assert.match(permissionsJs, /_initBgDeferMatrixUI/);
  assert.match(permissionsJs, /bgDeferActiveReadout/);

  const waterfoxTabs = fs.readFileSync(
    path.join(REPO_ROOT, "waterfox/browser/components/settings/waterfoxTabs.mjs"),
    "utf8"
  );
  assert.match(waterfoxTabs, /waterfox-bg-defer-advanced/);
  assert.match(waterfoxTabs, /explainDeferralDecision/);
});

test("deferral engine, UI, localization, and tests are 100% real-hostname-free", () => {
  const realHosts = [
    ["red", "dit.com"],
    ["goo", "gle.com"],
    ["you", "tube.com"],
    ["chat", "gpt.com"],
    ["ycombi", "nator.com"],
    ["git", "hub.com"],
    ["face", "book.com"],
    ["twit", "ter.com"],
    ["wiki", "pedia.org"],
    ["ama", "zon.com"],
    ["net", "flix.com"],
  ].map(parts => parts.join("").replace(/\./g, "\\."));
  const forbiddenHostRe = new RegExp(`\\b(?:${realHosts.join("|")})\\b`, "i");

  for (const rel of [
    "waterfox/browser/components/tabbrowser/BackgroundTabDeferral.sys.mjs",
    "waterfox/browser/components/settings/waterfoxTabs.mjs",
    "browser/components/preferences/dialogs/permissions.js",
    "browser/locales/en-US/browser/tab-controls.ftl",
    "browser/locales/en-US/browser/preferences/permissions.ftl",
    "waterfox/browser/components/tabbrowser/test/unit/test_background_tab_deferral.mjs",
  ]) {
    const content = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
    const match = content.match(forbiddenHostRe);
    assert.equal(
      match,
      null,
      `${rel} must not contain real hostnames (found: ${match?.[0]})`
    );
  }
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
  assert.match(sessionStore, /hasRealCachedEntry/);
  assert.match(sessionStore, /shCount <= 1/);

  const browserDomWindow = fs.readFileSync(
    path.join(REPO_ROOT, "browser/modules/BrowserDOMWindow.sys.mjs"),
    "utf8"
  );
  assert.match(browserDomWindow, /BackgroundTabDeferral/);
  assert.match(browserDomWindow, /tabOptions\.createLazyBrowser = true/);

  const tabbrowserJs = fs.readFileSync(
    path.join(REPO_ROOT, "browser/components/tabbrowser/content/tabbrowser.js"),
    "utf8"
  );
  assert.match(tabbrowserJs, /BackgroundTabDeferral:\s*"resource:\/\/\/modules\/BackgroundTabDeferral\.sys\.mjs"/);
  assert.match(tabbrowserJs, /shouldDeferBackgroundLoad\?\.\(aURIs\[0\]/);
  assert.match(tabbrowserJs, /shouldDeferBackgroundLoad\?\.\(aURIs\[i\]/);

  const tabJs = fs.readFileSync(
    path.join(REPO_ROOT, "browser/components/tabbrowser/content/tab.js"),
    "utf8"
  );
  assert.match(tabJs, /BackgroundTabDeferral:\s*"resource:\/\/\/modules\/BackgroundTabDeferral\.sys\.mjs"/);
  assert.match(tabJs, /skipSpeculativeConnect/);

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
