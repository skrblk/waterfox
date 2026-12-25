/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const PERM_ID = "bg-tab-autoload";
const DEFAULT_DEFER_PREF = "browser.tabs.deferBackgroundLoad.default";
const APPLY_TO_EXTENSIONS_PREF =
  "browser.tabs.deferBackgroundLoad.applyToExtensions";
const RULES_PREF = "browser.tabs.deferBackgroundLoad.rules";

const STATE_DEFAULT = 0; // Services.perms.UNKNOWN_ACTION
const STATE_ALLOW = 1; // Services.perms.ALLOW_ACTION (load automatically)
const STATE_BLOCK = 2; // Services.perms.DENY_ACTION (stop loading automatically / load on select)

const SCOPE_HOST = "host";
const SCOPE_DOMAIN = "domain";
const DIR_TO = "to";
const DIR_FROM = "from";
const DIR_BOTH = "both";
const REL_ANY = "any";
const REL_SAME_SITE = "same-site";
const REL_CROSS_SITE = "cross-site";
const ACTION_DEFER = "defer";
const ACTION_EAGER = "eager";
const ACTION_DEFAULT = "default";

const MAX_LAZY_TITLE_LENGTH = 160;
const DEFERRABLE_SCHEMES = new Set(["http", "https"]);

// Common multi-label public suffixes used as a deterministic fallback when
// Services.eTLD is unavailable (e.g. standalone Node unit tests).
const MULTI_PART_PUBLIC_SUFFIXES = new Set([
  "ac.jp",
  "ac.nz",
  "ac.uk",
  "co.id",
  "co.il",
  "co.in",
  "co.jp",
  "co.kr",
  "co.nz",
  "co.th",
  "co.uk",
  "co.za",
  "com.ar",
  "com.au",
  "com.br",
  "com.cn",
  "com.co",
  "com.es",
  "com.hk",
  "com.mx",
  "com.my",
  "com.ng",
  "com.pe",
  "com.ph",
  "com.pk",
  "com.pl",
  "com.pt",
  "com.sa",
  "com.sg",
  "com.tr",
  "com.tw",
  "com.ua",
  "com.vn",
  "edu.au",
  "edu.cn",
  "edu.tw",
  "go.jp",
  "gov.au",
  "gov.uk",
  "ne.jp",
  "net.au",
  "or.jp",
  "org.au",
  "org.eu",
  "org.uk",
]);

const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const VALID_HOST_CHARS_RE = /^[a-z0-9.\-:[\]]+$/;

const lazy = {};
if (typeof ChromeUtils !== "undefined" && ChromeUtils.defineESModuleGetters) {
  ChromeUtils.defineESModuleGetters(lazy, {
    E10SUtils: "resource://gre/modules/E10SUtils.sys.mjs",
    SitePermissions: "resource:///modules/SitePermissions.sys.mjs",
  });
}

function defaultEnv() {
  return {
    Services: globalThis.Services,
    SitePermissions: lazy.SitePermissions,
    E10SUtils: lazy.E10SUtils,
  };
}

export function sanitizeLazyTitle(rawTitle, linkText = "") {
  for (const candidate of [rawTitle, linkText]) {
    if (typeof candidate !== "string") {
      continue;
    }
    const normalized = candidate.replace(/\s+/g, " ").trim();
    if (normalized) {
      return normalized.length > MAX_LAZY_TITLE_LENGTH
        ? normalized.slice(0, MAX_LAZY_TITLE_LENGTH - 1).trimEnd() + "\u2026"
        : normalized;
    }
  }
  return undefined;
}

function isIpAddress(host) {
  if (!host) {
    return false;
  }
  return IPV4_RE.test(host) || host.includes(":");
}

function stripIpv6Brackets(host) {
  if (host.startsWith("[") && host.endsWith("]")) {
    return host.slice(1, -1);
  }
  return host;
}

export function formatHostForURL(host) {
  if (!host) {
    return "";
  }
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

function unwrapReaderSpec(spec) {
  if (typeof spec !== "string") {
    return null;
  }
  const match = /^about:reader\?([^#]*)/i.exec(spec.trim());
  if (!match) {
    return null;
  }
  try {
    const inner = new URLSearchParams(match[1]).get("url");
    if (!inner) {
      return null;
    }
    const trimmed = inner.trim();
    if (/^https?:\/\//i.test(trimmed)) {
      return trimmed;
    }
    const decoded = decodeURIComponent(trimmed);
    if (/^https?:\/\//i.test(decoded)) {
      return decoded;
    }
  } catch {}
  return null;
}

function ruleKey(rule) {
  return `${rule.target}|${rule.scope}|${rule.direction}|${rule.relation}`;
}

function normalizeAction(raw) {
  if (raw === undefined || raw === null || raw === "") {
    return ACTION_DEFAULT;
  }
  if (typeof raw === "number") {
    if (raw === STATE_BLOCK) {
      return ACTION_DEFER;
    }
    if (raw === STATE_ALLOW) {
      return ACTION_EAGER;
    }
    if (raw === STATE_DEFAULT) {
      return ACTION_DEFAULT;
    }
    return null;
  }
  const s = String(raw).trim().toLowerCase();
  if (s === ACTION_DEFER || s === "block" || s === "deny" || s === "2") {
    return ACTION_DEFER;
  }
  if (s === ACTION_EAGER || s === "allow" || s === "load" || s === "1") {
    return ACTION_EAGER;
  }
  if (s === ACTION_DEFAULT || s === "unknown" || s === "none" || s === "0") {
    return ACTION_DEFAULT;
  }
  return null;
}

function normalizeScope(raw, hadWildcardPrefix = false) {
  if (raw === undefined || raw === null || raw === "") {
    return hadWildcardPrefix ? SCOPE_DOMAIN : SCOPE_HOST;
  }
  const s = String(raw).trim().toLowerCase();
  if (s === SCOPE_HOST || s === "exact" || s === "exact-host") {
    return SCOPE_HOST;
  }
  if (
    s === SCOPE_DOMAIN ||
    s === "base-domain" ||
    s === "subdomain" ||
    s === "*.domain" ||
    s === "wildcard"
  ) {
    return SCOPE_DOMAIN;
  }
  return null;
}

function normalizeDirection(raw) {
  if (raw === undefined || raw === null || raw === "") {
    return DIR_TO;
  }
  const s = String(raw).trim().toLowerCase();
  if (s === DIR_TO || s === DIR_FROM || s === DIR_BOTH) {
    return s;
  }
  return null;
}

function normalizeRelation(raw) {
  if (raw === undefined || raw === null || raw === "") {
    return REL_ANY;
  }
  const s = String(raw).trim().toLowerCase();
  if (s === REL_ANY || s === REL_SAME_SITE || s === REL_CROSS_SITE) {
    return s;
  }
  return null;
}

function matchesRelation(ruleRelation, actualRelation) {
  if (ruleRelation === REL_ANY) {
    return true;
  }
  return ruleRelation === actualRelation;
}

/**
 * Deterministic specificity rank tuple (higher tuple wins lexicographically):
 *   0. scope:            exact "host" (2) > "*.domain" (1)
 *   1. domainDepth:      more specific suffix label count (for "domain" scope)
 *   2. relation:         "same-site" / "cross-site" (2) > "any" (1)
 *   3. directionExplicit: explicit "to" / "from" (2) > "both" (1)
 *   4. sideTieBreak:     destination "to" (2) > source "from" (1)
 *                        (explicit destination override wins equal-rank ties)
 *   5. session:          private session rule (2) > persistent rule (1)
 *   6. layer:            structured matrix rule (2) > legacy permission (1)
 */
function candidateRank(candidate) {
  const scopeRank = candidate.scope === SCOPE_HOST ? 2 : 1;
  const domainDepth =
    candidate.scope === SCOPE_DOMAIN ? candidate.target.split(".").length : 0;
  const relationRank = candidate.relation === REL_ANY ? 1 : 2;
  const directionExplicitRank = candidate.direction === DIR_BOTH ? 1 : 2;
  const sideTieBreakRank = candidate.matchedSide === DIR_TO ? 2 : 1;
  const sessionRank = candidate.session ? 2 : 1;
  const layerRank = candidate.legacy ? 1 : 2;
  return [
    scopeRank,
    domainDepth,
    relationRank,
    directionExplicitRank,
    sideTieBreakRank,
    sessionRank,
    layerRank,
  ];
}

function compareCandidates(a, b) {
  const ra = candidateRank(a);
  const rb = candidateRank(b);
  for (let i = 0; i < ra.length; i++) {
    if (ra[i] !== rb[i]) {
      return rb[i] - ra[i];
    }
  }
  return a.target.localeCompare(b.target);
}

export function formatRuleSummary(matchedRule) {
  if (!matchedRule) {
    return "Default policy (no site rule matched)";
  }
  const dirLabel =
    matchedRule.direction === DIR_TO
      ? "TO"
      : matchedRule.direction === DIR_FROM
        ? "FROM"
        : "BOTH";
  const scopeLabel =
    matchedRule.scope === SCOPE_DOMAIN ? "*.domain" : "exact host";
  const actionLabel =
    matchedRule.action === ACTION_DEFER ? "Defer" : "Load immediately";
  return `Matched: ${dirLabel} ${matchedRule.target} (${matchedRule.relation}, ${scopeLabel}) \u2192 ${actionLabel}`;
}

export function formatRuleLabel(rule) {
  if (!rule) {
    return "";
  }
  const hostDisplay =
    rule.scope === SCOPE_DOMAIN ? `*.${rule.target}` : rule.target;
  const dirLabel =
    rule.direction === DIR_TO
      ? "TO"
      : rule.direction === DIR_FROM
        ? "FROM"
        : "BOTH";
  const relLabel =
    rule.relation === REL_SAME_SITE
      ? "Same-site"
      : rule.relation === REL_CROSS_SITE
        ? "Cross-site"
        : "Any";
  return `${hostDisplay} (${dirLabel} \u00b7 ${relLabel})`;
}

function formatL10n(l10n, id, args, fallback) {
  if (l10n?.formatValueSync) {
    try {
      const value =
        args !== undefined
          ? l10n.formatValueSync(id, args)
          : l10n.formatValueSync(id);
      if (value) {
        return value;
      }
    } catch {}
  }
  return fallback;
}

export function createBackgroundTabDeferral(overrides = {}) {
  const getEnv = () => ({ ...defaultEnv(), ...overrides });

  // Fallback in-memory pref storage when minimal test mocks omit getStringPref.
  let fallbackRulesJson = "[]";
  let cachedRawPref = null;
  let cachedPersistentIndex = null;

  // Private-browsing session-only matrix rules (never persisted to prefs).
  const privateRulesMap = new Map();
  let privateVersion = 0;
  let cachedPrivateVersion = -1;
  let cachedPrivateIndex = null;
  let pbObserverRegistered = false;

  function ensurePrivateBrowsingObserver() {
    if (pbObserverRegistered) {
      return;
    }
    const { Services } = getEnv();
    if (!Services?.obs?.addObserver) {
      return;
    }
    pbObserverRegistered = true;
    try {
      Services.obs.addObserver(
        {
          observe(_subject, topic) {
            if (topic === "last-pb-context-exited") {
              clearPrivateRules();
            }
          },
        },
        "last-pb-context-exited"
      );
    } catch {}
  }

  function toAsciiHostname(rawHost) {
    if (!rawHost) {
      return "";
    }
    if (!/[^\x00-\x7f]/.test(rawHost)) {
      return rawHost;
    }
    const { Services } = getEnv();
    try {
      const uri = Services?.io?.newURI?.(`http://${rawHost}`);
      const ascii = uri?.asciiHost || "";
      if (ascii && !/[^\x00-\x7f]/.test(ascii)) {
        return ascii.toLowerCase().replace(/\.+$/, "");
      }
    } catch {}
    try {
      const ascii = new URL(`http://${rawHost}`).hostname;
      if (ascii && !/[^\x00-\x7f]/.test(ascii)) {
        return ascii.toLowerCase().replace(/\.+$/, "");
      }
    } catch {}
    return "";
  }

  function parseDeferrableURI(
    uriOrString,
    { allowReaderWrapper = true } = {}
  ) {
    if (!uriOrString) {
      return null;
    }
    if (allowReaderWrapper) {
      const readerInner = unwrapReaderSpec(
        typeof uriOrString === "string" ? uriOrString : uriOrString?.spec
      );
      if (readerInner) {
        return parseDeferrableURI(readerInner, { allowReaderWrapper: false });
      }
    }
    const { Services } = getEnv();
    let uri = uriOrString;
    if (typeof uriOrString === "string") {
      const trimmed = uriOrString.trim();
      if (!trimmed) {
        return null;
      }
      try {
        if (Services?.io?.newURI) {
          uri = Services.io.newURI(trimmed);
        } else {
          const parsed = new URL(trimmed);
          const asciiHost = stripIpv6Brackets(parsed.hostname);
          uri = {
            spec: parsed.href,
            scheme: parsed.protocol.replace(/:$/, ""),
            host: asciiHost,
            asciiHost,
            displayHost: asciiHost,
            port: parsed.port ? Number(parsed.port) : -1,
          };
        }
      } catch {
        return null;
      }
    }
    if (!uri || !DEFERRABLE_SCHEMES.has(uri.scheme)) {
      return null;
    }
    let host = "";
    try {
      host = uri.asciiHost || uri.host || "";
    } catch {
      return null;
    }
    if (!host) {
      return null;
    }
    return uri;
  }

  function normalizeHost(input) {
    if (!input) {
      return "";
    }
    if (typeof input === "object") {
      if ("URI" in input && input.URI) {
        return normalizeHost(input.URI);
      }
      if ("spec" in input && typeof input.spec === "string") {
        const readerInner = unwrapReaderSpec(input.spec);
        if (readerInner) {
          return normalizeHost(readerInner);
        }
      }
      if ("asciiHost" in input || "host" in input) {
        try {
          return normalizeHost(
            input.asciiHost || input.host || input.displayHost || ""
          );
        } catch {
          return "";
        }
      }
      if ("origin" in input && typeof input.origin === "string") {
        return normalizeHost(input.origin);
      }
      return "";
    }
    let raw = String(input).trim();
    if (!raw) {
      return "";
    }
    if (raw.startsWith("*.")) {
      raw = raw.slice(2);
    }
    const readerUnwrapped = unwrapReaderSpec(raw);
    if (readerUnwrapped) {
      raw = readerUnwrapped;
    }
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
      const uri = parseDeferrableURI(raw);
      if (!uri) {
        return "";
      }
      raw = uri.asciiHost || uri.host || "";
    } else if (raw.includes("/") || raw.includes("?") || raw.includes("#")) {
      const uri = parseDeferrableURI(`https://${raw}`);
      if (!uri) {
        return "";
      }
      raw = uri.asciiHost || uri.host || "";
    } else if (raw.startsWith("[")) {
      const closeIdx = raw.indexOf("]");
      if (closeIdx === -1) {
        return "";
      }
      const rest = raw.slice(closeIdx + 1);
      if (rest && !/^:\d+$/.test(rest)) {
        return "";
      }
      raw = raw.slice(1, closeIdx);
    } else if (raw.includes(":")) {
      // Strip optional host:port for IPv4 or domain inputs (leave raw IPv6 alone).
      const colonCount = raw.split(":").length - 1;
      if (colonCount === 1) {
        const portPart = raw.slice(raw.indexOf(":") + 1);
        if (!/^\d+$/.test(portPart)) {
          return "";
        }
        raw = raw.slice(0, raw.indexOf(":"));
      }
    }
    raw = stripIpv6Brackets(raw).toLowerCase().replace(/\.+$/, "");
    if (/[^\x00-\x7f]/.test(raw)) {
      raw = toAsciiHostname(raw);
    }
    if (!raw || raw.startsWith(".") || raw.includes("..")) {
      return "";
    }
    if (!VALID_HOST_CHARS_RE.test(raw)) {
      return "";
    }
    return raw;
  }

  function getBaseDomain(uriOrHost) {
    const host = normalizeHost(uriOrHost);
    if (!host) {
      return "";
    }
    if (isIpAddress(host) || !host.includes(".")) {
      return host;
    }
    const { Services } = getEnv();
    if (Services?.eTLD) {
      try {
        if (typeof Services.eTLD.getBaseDomainFromHost === "function") {
          const base = Services.eTLD.getBaseDomainFromHost(host);
          if (base) {
            return String(base).toLowerCase().replace(/\.+$/, "");
          }
        } else if (typeof Services.eTLD.getBaseDomain === "function") {
          const uri = parseDeferrableURI(`https://${formatHostForURL(host)}`);
          if (uri) {
            const base = Services.eTLD.getBaseDomain(uri);
            if (base) {
              return String(base).toLowerCase().replace(/\.+$/, "");
            }
          }
        }
      } catch {
        // Fall through to deterministic suffix calculation when host is an IP,
        // single-label domain, public suffix, or mock eTLD throws.
      }
    }
    const parts = host.split(".");
    if (parts.length <= 2) {
      return host;
    }
    const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
    if (MULTI_PART_PUBLIC_SUFFIXES.has(lastTwo) && parts.length >= 3) {
      return parts.slice(-3).join(".");
    }
    return lastTwo;
  }

  function isValidDomainScopeTarget(host) {
    if (!host || isIpAddress(host) || !host.includes(".")) {
      return false;
    }
    if (MULTI_PART_PUBLIC_SUFFIXES.has(host)) {
      return false;
    }
    const { Services } = getEnv();
    if (typeof Services?.eTLD?.getPublicSuffixFromHost === "function") {
      try {
        const ps = Services.eTLD.getPublicSuffixFromHost(host);
        if (ps && String(ps).toLowerCase().replace(/\.+$/, "") === host) {
          return false;
        }
      } catch {}
    }
    return true;
  }

  function computeSiteRelation(targetHostOrURI, openerHostOrURI) {
    const targetHost = normalizeHost(targetHostOrURI);
    const openerHost = normalizeHost(openerHostOrURI);
    if (!targetHost || !openerHost) {
      return "none";
    }
    const targetBase = getBaseDomain(targetHost);
    const openerBase = getBaseDomain(openerHost);
    if (!targetBase || !openerBase) {
      return "none";
    }
    return targetBase === openerBase ? REL_SAME_SITE : REL_CROSS_SITE;
  }

  function resolveOpenerURI(sources = null) {
    if (!sources) {
      return null;
    }
    if (typeof sources === "string") {
      const uri = parseDeferrableURI(sources);
      return uri ? uri.spec : null;
    }
    if ("scheme" in sources && "spec" in sources) {
      const uri = parseDeferrableURI(sources);
      return uri ? uri.spec : null;
    }
    if (
      "origin" in sources &&
      ("URI" in sources || "isSystemPrincipal" in sources)
    ) {
      if (sources.isSystemPrincipal || sources.isNullPrincipal) {
        return null;
      }
      const uri = parseDeferrableURI(sources.URI || sources.origin);
      return uri ? uri.spec : null;
    }

    const {
      openerURI,
      openerBrowser,
      openerTab,
      originPrincipal,
      triggeringPrincipal,
      referrerInfo,
    } = sources;

    const tryCandidate = candidate => {
      if (!candidate) {
        return null;
      }
      const uri = parseDeferrableURI(candidate);
      return uri ? uri.spec : null;
    };

    let resolved = tryCandidate(openerURI);
    if (resolved) {
      return resolved;
    }

    let browserSpec = null;
    if (openerBrowser) {
      try {
        browserSpec =
          tryCandidate(
            openerBrowser.browsingContext?.currentWindowGlobal
              ?.documentPrincipal?.URI
          ) || tryCandidate(openerBrowser.currentURI);
      } catch {}
    }
    if (!browserSpec && openerTab) {
      try {
        browserSpec = tryCandidate(openerTab.linkedBrowser?.currentURI);
      } catch {}
    }

    for (const principal of [originPrincipal, triggeringPrincipal]) {
      if (
        !principal ||
        principal.isSystemPrincipal ||
        principal.isNullPrincipal
      ) {
        continue;
      }
      try {
        const principalUriSpec = tryCandidate(principal.URI);
        if (principalUriSpec) {
          return principalUriSpec;
        }
        const principalOriginSpec = tryCandidate(principal.origin);
        if (principalOriginSpec) {
          if (
            browserSpec &&
            normalizeHost(browserSpec) === normalizeHost(principalOriginSpec)
          ) {
            return browserSpec;
          }
          return principalOriginSpec;
        }
      } catch {}
    }

    if (browserSpec) {
      return browserSpec;
    }

    if (referrerInfo) {
      try {
        resolved =
          tryCandidate(referrerInfo.originalReferrer) ||
          tryCandidate(referrerInfo.computedReferrer) ||
          tryCandidate(referrerInfo.uri) ||
          tryCandidate(referrerInfo.spec);
        if (resolved) {
          return resolved;
        }
      } catch {}
    }

    return null;
  }

  function normalizeRule(raw, { allowDefaultAction = false } = {}) {
    if (!raw || typeof raw !== "object") {
      return null;
    }
    const rawTarget = raw.target ?? raw.host ?? raw.domain ?? raw.site ?? "";
    const trimmedTarget =
      typeof rawTarget === "string" ? rawTarget.trim() : rawTarget;
    const hadWildcardPrefix =
      typeof trimmedTarget === "string" && trimmedTarget.startsWith("*.");
    const target = normalizeHost(trimmedTarget);
    if (!target) {
      return null;
    }
    const scope = normalizeScope(raw.scope, hadWildcardPrefix);
    const direction = normalizeDirection(raw.direction);
    const relation = normalizeRelation(raw.relation);
    const action = normalizeAction(
      raw.action !== undefined
        ? raw.action
        : raw.state !== undefined
          ? raw.state
          : raw.capability
    );
    if (!scope || !direction || !relation || !action) {
      return null;
    }
    if (scope === SCOPE_DOMAIN && !isValidDomainScopeTarget(target)) {
      return null;
    }
    if (!allowDefaultAction && action === ACTION_DEFAULT) {
      return null;
    }
    return { target, scope, direction, relation, action };
  }

  function parseRulesData(raw) {
    let parsed = raw;
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      if (!trimmed) {
        return [];
      }
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        return [];
      }
    }
    if (!parsed || typeof parsed !== "object") {
      return [];
    }

    const entries = [];
    if (Array.isArray(parsed)) {
      entries.push(...parsed);
    } else if (Array.isArray(parsed.rules)) {
      entries.push(...parsed.rules);
    } else {
      // Legacy flat map compatibility: { "example.com": "defer", "*.example.org": 1 }
      for (const [key, value] of Object.entries(parsed)) {
        if (value && typeof value === "object" && !Array.isArray(value)) {
          entries.push({ target: key, ...value });
        } else {
          entries.push({ target: key, action: value });
        }
      }
    }

    const dedup = new Map();
    for (const entry of entries) {
      const normalized = normalizeRule(entry);
      if (normalized) {
        dedup.set(ruleKey(normalized), normalized);
      }
    }
    return [...dedup.values()];
  }

  function readRawRulesPref() {
    const { Services } = getEnv();
    if (typeof Services?.prefs?.getStringPref === "function") {
      try {
        return Services.prefs.getStringPref(RULES_PREF, "[]");
      } catch {
        return "[]";
      }
    }
    return fallbackRulesJson;
  }

  function writeRawRulesPref(json) {
    const { Services } = getEnv();
    if (typeof Services?.prefs?.setStringPref === "function") {
      Services.prefs.setStringPref(RULES_PREF, json);
    } else {
      fallbackRulesJson = json;
    }
    cachedRawPref = null;
    cachedPersistentIndex = null;
  }

  function buildIndex(rules, { session = false } = {}) {
    const hostMap = new Map();
    const domainMap = new Map();
    for (const rule of rules) {
      const indexed = { ...rule, legacy: false, session };
      const bucketMap = rule.scope === SCOPE_DOMAIN ? domainMap : hostMap;
      let list = bucketMap.get(rule.target);
      if (!list) {
        list = [];
        bucketMap.set(rule.target, list);
      }
      list.push(indexed);
    }
    return { rules, hostMap, domainMap };
  }

  function getPersistentIndex() {
    const raw = readRawRulesPref();
    if (cachedPersistentIndex && raw === cachedRawPref) {
      return cachedPersistentIndex;
    }
    const rules = parseRulesData(raw);
    cachedRawPref = raw;
    cachedPersistentIndex = buildIndex(rules, { session: false });
    return cachedPersistentIndex;
  }

  function getPrivateIndex() {
    if (cachedPrivateIndex && cachedPrivateVersion === privateVersion) {
      return cachedPrivateIndex;
    }
    cachedPrivateVersion = privateVersion;
    cachedPrivateIndex = buildIndex([...privateRulesMap.values()], {
      session: true,
    });
    return cachedPrivateIndex;
  }

  function clearPrivateRules() {
    if (privateRulesMap.size) {
      privateRulesMap.clear();
      privateVersion++;
      cachedPrivateIndex = null;
    }
    const { Services } = getEnv();
    if (
      Services?.perms?.removeFromPrincipal &&
      Array.isArray(Services.perms.all)
    ) {
      for (const perm of [...Services.perms.all]) {
        if (
          perm?.type === PERM_ID &&
          perm.principal &&
          (perm.expireType === Services.perms.EXPIRE_SESSION ||
            (perm.principal.privateBrowsingId ?? 0) > 0)
        ) {
          try {
            Services.perms.removeFromPrincipal(perm.principal, PERM_ID);
          } catch {}
        }
      }
    }
  }

  function getMatrixRules({ includePrivate = false } = {}) {
    const persistent = getPersistentIndex().rules.map(r => ({
      ...r,
      session: false,
    }));
    if (!includePrivate || !privateRulesMap.size) {
      return persistent;
    }
    const merged = new Map(persistent.map(r => [ruleKey(r), r]));
    for (const rule of privateRulesMap.values()) {
      merged.set(ruleKey(rule), { ...rule, session: true });
    }
    return [...merged.values()];
  }

  function buildHostPrincipals(host, { privateBrowsingId = 0 } = {}) {
    const out = [];
    if (!host) {
      return out;
    }
    const urlHost = formatHostForURL(host);
    for (const scheme of ["https", "http"]) {
      const p = resolvePrincipal(`${scheme}://${urlHost}/`, {
        privateBrowsingId,
      });
      if (p) {
        out.push(p);
      }
    }
    return out;
  }

  function findExactLegacyPermForHost(host, { isPrivate = false } = {}) {
    if (!host) {
      return null;
    }
    const { Services } = getEnv();
    if (!Services?.perms?.getPermissionObject) {
      return null;
    }
    const privateBrowsingId = isPrivate ? 1 : 0;
    const candidates = [];
    for (const p of buildHostPrincipals(host, { privateBrowsingId })) {
      try {
        const perm = Services.perms.getPermissionObject(p, PERM_ID, true);
        if (
          perm &&
          (perm.capability === STATE_ALLOW || perm.capability === STATE_BLOCK)
        ) {
          candidates.push({
            capability: perm.capability,
            session: perm.expireType === Services.perms.EXPIRE_SESSION,
            expireType: perm.expireType,
            principal: perm.principal || p,
          });
        }
      } catch {}
    }
    if (!candidates.length && Array.isArray(Services.perms.all)) {
      for (const perm of Services.perms.all) {
        if (
          !perm ||
          perm.type !== PERM_ID ||
          (perm.capability !== STATE_ALLOW && perm.capability !== STATE_BLOCK)
        ) {
          continue;
        }
        const pbMatch = isPrivate
          ? perm.expireType === Services.perms.EXPIRE_SESSION ||
            (perm.principal?.privateBrowsingId ?? 0) > 0
          : (perm.principal?.privateBrowsingId ?? 0) === 0 &&
            perm.expireType !== Services.perms.EXPIRE_SESSION;
        if (!pbMatch) {
          continue;
        }
        if (normalizeHost(perm.principal) === host) {
          candidates.push({
            capability: perm.capability,
            session: perm.expireType === Services.perms.EXPIRE_SESSION,
            expireType: perm.expireType,
            principal: perm.principal,
          });
        }
      }
    }
    if (!candidates.length) {
      return null;
    }
    // Prefer session override over persistent when inspecting private context.
    if (isPrivate) {
      const sessionHit = candidates.find(c => c.session);
      if (sessionHit) {
        return sessionHit;
      }
    }
    return candidates[0];
  }

  function clearLegacyPermsForHost(
    host,
    { isPrivate = false, extraPrincipal = null, excludePrincipal = null } = {}
  ) {
    if (!host) {
      return;
    }
    if (isPrivate) {
      ensurePrivateBrowsingObserver();
    }
    const { SitePermissions, Services } = getEnv();
    if (!Services?.perms) {
      return;
    }
    const privateBrowsingId = isPrivate ? 1 : 0;
    const principals = buildHostPrincipals(host, { privateBrowsingId });
    if (extraPrincipal) {
      principals.push(extraPrincipal);
    }
    if (Array.isArray(Services.perms.all)) {
      for (const perm of Services.perms.all) {
        if (
          perm &&
          perm.type === PERM_ID &&
          perm.principal &&
          normalizeHost(perm.principal) === host
        ) {
          principals.push(perm.principal);
        }
      }
    }
    const removeFn = p => {
      if (SitePermissions?.removeFromPrincipal) {
        SitePermissions.removeFromPrincipal(p, PERM_ID);
      } else if (Services.perms.removeFromPrincipal) {
        Services.perms.removeFromPrincipal(p, PERM_ID);
      }
    };
    const seen = new Set();
    for (const p of principals) {
      if (!p) {
        continue;
      }
      const id = `${p.origin || ""}|${p.privateBrowsingId || 0}`;
      if (seen.has(id)) {
        continue;
      }
      seen.add(id);
      if (
        excludePrincipal &&
        p.origin === excludePrincipal.origin &&
        (p.privateBrowsingId || 0) === (excludePrincipal.privateBrowsingId || 0)
      ) {
        continue;
      }
      try {
        if (Services.perms.getPermissionObject) {
          const exactPerm = Services.perms.getPermissionObject(
            p,
            PERM_ID,
            true
          );
          if (!exactPerm) {
            continue;
          }
          if (exactPerm.expireType === Services.perms.EXPIRE_POLICY) {
            continue;
          }
          if (isPrivate) {
            const isSessionOrPb =
              exactPerm.expireType === Services.perms.EXPIRE_SESSION ||
              (exactPerm.principal?.privateBrowsingId ?? 0) > 0;
            if (!isSessionOrPb) {
              continue;
            }
          } else if ((exactPerm.principal?.privateBrowsingId ?? 0) > 0) {
            continue;
          }
          removeFn(exactPerm.principal || p);
        } else {
          removeFn(p);
        }
      } catch {}
    }
  }

  function getMatrixRule(
    { target, scope = SCOPE_HOST, direction = DIR_TO, relation = REL_ANY },
    { isPrivate = false, includeLegacy = true } = {}
  ) {
    const probe = normalizeRule(
      { target, scope, direction, relation, action: ACTION_DEFER },
      { allowDefaultAction: false }
    );
    if (!probe) {
      return null;
    }
    const key = ruleKey(probe);
    if (isPrivate && privateRulesMap.has(key)) {
      return { ...privateRulesMap.get(key), session: true };
    }
    const legacyPerm =
      includeLegacy &&
      probe.scope === SCOPE_HOST &&
      probe.direction === DIR_TO &&
      probe.relation === REL_ANY
        ? findExactLegacyPermForHost(probe.target, { isPrivate })
        : null;
    if (isPrivate && legacyPerm?.session) {
      return {
        target: probe.target,
        scope: probe.scope,
        direction: probe.direction,
        relation: probe.relation,
        action:
          legacyPerm.capability === STATE_BLOCK ? ACTION_DEFER : ACTION_EAGER,
        session: true,
        legacy: true,
      };
    }
    const found = getPersistentIndex().rules.find(r => ruleKey(r) === key);
    if (found) {
      return { ...found, session: false };
    }
    if (legacyPerm) {
      return {
        target: probe.target,
        scope: probe.scope,
        direction: probe.direction,
        relation: probe.relation,
        action:
          legacyPerm.capability === STATE_BLOCK ? ACTION_DEFER : ACTION_EAGER,
        session: Boolean(legacyPerm.session),
        legacy: true,
      };
    }
    return null;
  }

  function setMatrixRule(
    ruleSpec,
    { isPrivate = false, syncLegacyPerms = true } = {}
  ) {
    const normalized = normalizeRule(ruleSpec, { allowDefaultAction: true });
    if (!normalized) {
      throw new RangeError(
        `Invalid deferral matrix rule: ${JSON.stringify(ruleSpec)}`
      );
    }
    const key = ruleKey(normalized);
    if (isPrivate) {
      ensurePrivateBrowsingObserver();
      if (normalized.action === ACTION_DEFAULT) {
        privateRulesMap.delete(key);
      } else {
        privateRulesMap.set(key, normalized);
      }
      privateVersion++;
      cachedPrivateIndex = null;
    } else {
      const current = getPersistentIndex().rules;
      const map = new Map(current.map(r => [ruleKey(r), r]));
      if (normalized.action === ACTION_DEFAULT) {
        map.delete(key);
      } else {
        map.set(key, normalized);
      }
      writeRawRulesPref(JSON.stringify([...map.values()]));
    }
    if (
      syncLegacyPerms &&
      normalized.scope === SCOPE_HOST &&
      normalized.direction === DIR_TO &&
      normalized.relation === REL_ANY
    ) {
      clearLegacyPermsForHost(normalized.target, { isPrivate });
    }
    return true;
  }

  function removeMatrixRule(
    ruleSpec,
    { isPrivate = false, syncLegacyPerms = true } = {}
  ) {
    return setMatrixRule(
      { ...ruleSpec, action: ACTION_DEFAULT },
      { isPrivate, syncLegacyPerms }
    );
  }

  function replaceMatrixRules(rules, { isPrivate = false } = {}) {
    const normalized = parseRulesData(rules);
    if (isPrivate) {
      ensurePrivateBrowsingObserver();
      privateRulesMap.clear();
      for (const rule of normalized) {
        privateRulesMap.set(ruleKey(rule), rule);
      }
      privateVersion++;
      cachedPrivateIndex = null;
      return normalized.length;
    }
    writeRawRulesPref(JSON.stringify(normalized));
    return normalized.length;
  }

  function clearMatrixRulesForSite(
    targetOrHost,
    { isPrivate = false, includeBaseDomain = true, clearLegacyPerms = true } = {}
  ) {
    const host = normalizeHost(targetOrHost);
    if (!host) {
      return 0;
    }
    const targets = new Set([host]);
    if (includeBaseDomain) {
      const base = getBaseDomain(host);
      if (base) {
        targets.add(base);
      }
    }
    let removed = 0;
    if (isPrivate) {
      for (const [k, r] of privateRulesMap.entries()) {
        if (targets.has(r.target)) {
          privateRulesMap.delete(k);
          removed++;
        }
      }
      if (removed) {
        privateVersion++;
        cachedPrivateIndex = null;
      }
    } else {
      const current = getPersistentIndex().rules;
      const kept = current.filter(r => !targets.has(r.target));
      removed = current.length - kept.length;
      if (removed) {
        writeRawRulesPref(JSON.stringify(kept));
      }
    }
    if (clearLegacyPerms) {
      for (const t of targets) {
        clearLegacyPermsForHost(t, { isPrivate });
      }
    }
    return removed;
  }

  function resolvePrincipal(target, { privateBrowsingId = 0 } = {}) {
    if (!target) {
      return null;
    }
    const { Services } = getEnv();
    if (typeof target === "object" && "origin" in target && "URI" in target) {
      const uri = parseDeferrableURI(target.URI);
      if (!uri) {
        return null;
      }
      return target;
    }
    const uri = parseDeferrableURI(target);
    if (!uri) {
      return null;
    }
    try {
      return Services.scriptSecurityManager.createContentPrincipal(uri, {
        privateBrowsingId: privateBrowsingId ? 1 : 0,
      });
    } catch {
      return null;
    }
  }

  function getDefaultDefer() {
    const { Services } = getEnv();
    return Boolean(Services.prefs.getBoolPref(DEFAULT_DEFER_PREF, false));
  }

  function getDefaultState() {
    return getDefaultDefer() ? STATE_BLOCK : STATE_ALLOW;
  }

  function setDefaultDefer(defer) {
    const { Services } = getEnv();
    Services.prefs.setBoolPref(DEFAULT_DEFER_PREF, Boolean(defer));
  }

  function getApplyToExtensions() {
    const { Services } = getEnv();
    return Boolean(Services.prefs.getBoolPref(APPLY_TO_EXTENSIONS_PREF, false));
  }

  function collectLegacyPermCandidates(
    principal,
    targetHost,
    permsOverride = null
  ) {
    const results = [];
    if (!principal) {
      return results;
    }
    const { Services } = getEnv();
    if (Array.isArray(permsOverride)) {
      let bestInherited = null;
      let bestInheritedDepth = -1;
      for (const perm of permsOverride) {
        if (
          !perm ||
          (perm.capability !== STATE_ALLOW && perm.capability !== STATE_BLOCK)
        ) {
          continue;
        }
        const permPrincipal = perm.principal;
        const permHost = normalizeHost(
          permPrincipal?.URI?.asciiHost ||
            permPrincipal?.URI?.host ||
            permPrincipal?.origin ||
            perm.origin ||
            ""
        );
        if (!permHost) {
          continue;
        }
        const isSession =
          perm.expireType === Services?.perms?.EXPIRE_SESSION;
        if (permHost === targetHost) {
          results.push({
            target: targetHost,
            scope: SCOPE_HOST,
            direction: DIR_TO,
            relation: REL_ANY,
            action:
              perm.capability === STATE_BLOCK ? ACTION_DEFER : ACTION_EAGER,
            matchedSide: DIR_TO,
            legacy: true,
            session: isSession,
            expireType: perm.expireType,
            matchedPrincipal: permPrincipal || principal,
          });
        } else if (
          !isIpAddress(targetHost) &&
          targetHost.endsWith(`.${permHost}`)
        ) {
          const depth = permHost.split(".").length;
          if (depth > bestInheritedDepth) {
            bestInheritedDepth = depth;
            bestInherited = {
              target: permHost,
              scope: SCOPE_DOMAIN,
              direction: DIR_TO,
              relation: REL_ANY,
              action:
                perm.capability === STATE_BLOCK ? ACTION_DEFER : ACTION_EAGER,
              matchedSide: DIR_TO,
              legacy: true,
              session: isSession,
              expireType: perm.expireType,
              matchedPrincipal: permPrincipal || principal,
            };
          }
        }
      }
      if (bestInherited) {
        results.push(bestInherited);
      }
      return results;
    }
    if (!Services?.perms?.getPermissionObject) {
      return results;
    }
    try {
      let exactPerm = Services.perms.getPermissionObject(
        principal,
        PERM_ID,
        true
      );
      if (!exactPerm && targetHost) {
        const alt = findExactLegacyPermForHost(targetHost, {
          isPrivate: Boolean(principal.privateBrowsingId),
        });
        if (alt) {
          exactPerm = alt;
        }
      }
      if (
        exactPerm &&
        (exactPerm.capability === STATE_ALLOW ||
          exactPerm.capability === STATE_BLOCK)
      ) {
        results.push({
          target: targetHost,
          scope: SCOPE_HOST,
          direction: DIR_TO,
          relation: REL_ANY,
          action:
            exactPerm.capability === STATE_BLOCK ? ACTION_DEFER : ACTION_EAGER,
          matchedSide: DIR_TO,
          legacy: true,
          session:
            Boolean(exactPerm.session) ||
            exactPerm.expireType === Services.perms.EXPIRE_SESSION,
          expireType: exactPerm.expireType,
          matchedPrincipal: exactPerm.principal || principal,
        });
      }

      const inheritedPerm = Services.perms.getPermissionObject(
        principal,
        PERM_ID,
        false
      );
      if (
        inheritedPerm &&
        (inheritedPerm.capability === STATE_ALLOW ||
          inheritedPerm.capability === STATE_BLOCK)
      ) {
        const permPrincipal = inheritedPerm.principal || principal;
        const permHost = normalizeHost(
          permPrincipal.URI?.asciiHost ||
            permPrincipal.URI?.host ||
            permPrincipal.origin ||
            ""
        );
        if (permHost && permHost !== targetHost) {
          results.push({
            target: permHost,
            scope: SCOPE_DOMAIN,
            direction: DIR_TO,
            relation: REL_ANY,
            action:
              inheritedPerm.capability === STATE_BLOCK
                ? ACTION_DEFER
                : ACTION_EAGER,
            matchedSide: DIR_TO,
            legacy: true,
            session: inheritedPerm.expireType === Services.perms.EXPIRE_SESSION,
            expireType: inheritedPerm.expireType,
            matchedPrincipal: permPrincipal,
          });
        }
      }
    } catch {}
    return results;
  }

  function collectIndexCandidates(
    index,
    targetHost,
    openerHost,
    siteRelation,
    out
  ) {
    if (!index || (!index.hostMap.size && !index.domainMap.size)) {
      return;
    }
    const seenBothKeys = new Set();

    const pushIfMatches = (rule, side) => {
      if (!matchesRelation(rule.relation, siteRelation)) {
        return;
      }
      if (rule.direction === DIR_BOTH) {
        const dedupId = `${ruleKey(rule)}|${rule.session ? 1 : 0}`;
        if (seenBothKeys.has(dedupId)) {
          return;
        }
        seenBothKeys.add(dedupId);
      }
      out.push({
        target: rule.target,
        scope: rule.scope,
        direction: rule.direction,
        relation: rule.relation,
        action: rule.action,
        matchedSide: side,
        legacy: false,
        session: rule.session,
      });
    };

    // Target (TO / BOTH) exact-host & domain-suffix lookups (O(1)).
    const targetExact = index.hostMap.get(targetHost);
    if (targetExact) {
      for (const rule of targetExact) {
        if (rule.direction === DIR_TO || rule.direction === DIR_BOTH) {
          pushIfMatches(rule, DIR_TO);
        }
      }
    }
    if (index.domainMap.size && targetHost.includes(".") && !isIpAddress(targetHost)) {
      const parts = targetHost.split(".");
      for (let i = 0; i < parts.length - 1; i++) {
        const suffix = parts.slice(i).join(".");
        const bucket = index.domainMap.get(suffix);
        if (bucket) {
          for (const rule of bucket) {
            if (rule.direction === DIR_TO || rule.direction === DIR_BOTH) {
              pushIfMatches(rule, DIR_TO);
            }
          }
        }
      }
    }

    // Opener (FROM / BOTH) exact-host & domain-suffix lookups (O(1)).
    if (openerHost) {
      const openerExact = index.hostMap.get(openerHost);
      if (openerExact) {
        for (const rule of openerExact) {
          if (rule.direction === DIR_FROM || rule.direction === DIR_BOTH) {
            pushIfMatches(rule, DIR_FROM);
          }
        }
      }
      if (
        index.domainMap.size &&
        openerHost.includes(".") &&
        !isIpAddress(openerHost)
      ) {
        const parts = openerHost.split(".");
        for (let i = 0; i < parts.length - 1; i++) {
          const suffix = parts.slice(i).join(".");
          const bucket = index.domainMap.get(suffix);
          if (bucket) {
            for (const rule of bucket) {
              if (rule.direction === DIR_FROM || rule.direction === DIR_BOTH) {
                pushIfMatches(rule, DIR_FROM);
              }
            }
          }
        }
      }
    }
  }

  function explainDeferralDecision(
    targetURI,
    openerURI = null,
    options = {}
  ) {
    const {
      privateBrowsingId = 0,
      fromExternal = false,
      openerBrowser = null,
      openerTab = null,
      originPrincipal = null,
      triggeringPrincipal = null,
      referrerInfo = null,
      rulesOverride = null,
      permsOverride = null,
    } = options;

    const targetPrincipal = resolvePrincipal(targetURI, { privateBrowsingId });
    const defaultDefer = getDefaultDefer();
    if (!targetPrincipal) {
      return {
        supported: false,
        shouldDefer: false,
        action: ACTION_EAGER,
        source: "unsupported",
        matchedRule: null,
        targetHost: "",
        targetBaseDomain: "",
        openerHost: "",
        openerBaseDomain: "",
        relation: "none",
        candidates: [],
        tieBroken: false,
        summary: "Not deferrable (unsupported URL)",
      };
    }

    const targetHost = normalizeHost(
      targetPrincipal.URI?.asciiHost ||
        targetPrincipal.URI?.host ||
        targetPrincipal.URI?.displayHost ||
        ""
    );
    const targetBaseDomain = getBaseDomain(targetHost);

    const resolvedOpenerSpec = resolveOpenerURI(
      openerURI || {
        openerURI: options.openerURI,
        openerBrowser,
        openerTab,
        originPrincipal,
        triggeringPrincipal,
        referrerInfo,
      }
    );
    const openerHost = resolvedOpenerSpec
      ? normalizeHost(resolvedOpenerSpec)
      : "";
    const openerBaseDomain = openerHost ? getBaseDomain(openerHost) : "";
    const relation =
      !openerHost && fromExternal
        ? REL_CROSS_SITE
        : computeSiteRelation(targetHost, openerHost);

    const persistentIdx = Array.isArray(rulesOverride)
      ? buildIndex(parseRulesData(rulesOverride), { session: false })
      : getPersistentIndex();

    const candidates = [];
    collectIndexCandidates(
      persistentIdx,
      targetHost,
      openerHost,
      relation,
      candidates
    );
    if (privateBrowsingId && privateRulesMap.size) {
      collectIndexCandidates(
        getPrivateIndex(),
        targetHost,
        openerHost,
        relation,
        candidates
      );
    }
    candidates.push(
      ...collectLegacyPermCandidates(targetPrincipal, targetHost, permsOverride)
    );

    candidates.sort(compareCandidates);

    const winner = candidates[0] || null;
    let tieBroken = false;
    if (candidates.length >= 2) {
      const a = candidates[0];
      const b = candidates[1];
      const ra = candidateRank(a);
      const rb = candidateRank(b);
      // Tie-break fired when scope, domainDepth, relation, and direction
      // explicitness were equal but TO beat FROM with opposite action.
      if (
        a.action !== b.action &&
        ra[0] === rb[0] &&
        ra[1] === rb[1] &&
        ra[2] === rb[2] &&
        ra[3] === rb[3] &&
        ra[4] !== rb[4]
      ) {
        tieBroken = true;
      }
    }

    if (!winner) {
      return {
        supported: true,
        shouldDefer: defaultDefer,
        action: defaultDefer ? ACTION_DEFER : ACTION_EAGER,
        source: "default",
        matchedRule: null,
        targetHost,
        targetBaseDomain,
        openerHost,
        openerBaseDomain,
        relation,
        candidates,
        tieBroken: false,
        summary: formatRuleSummary(null),
      };
    }

    const matchedRule = {
      target: winner.target,
      scope: winner.scope,
      direction: winner.direction,
      relation: winner.relation,
      action: winner.action,
      matchedSide: winner.matchedSide,
      legacy: winner.legacy,
      session: winner.session,
    };
    const shouldDefer = winner.action === ACTION_DEFER;

    return {
      supported: true,
      shouldDefer,
      action: winner.action,
      source: winner.legacy ? "legacy-permission" : "rule",
      matchedRule,
      targetHost,
      targetBaseDomain,
      openerHost,
      openerBaseDomain,
      relation,
      candidates,
      tieBroken,
      summary: formatRuleSummary(matchedRule),
    };
  }

  function getSiteRule(target, options = {}) {
    const { privateBrowsingId = 0, openerURI = null } = options;
    const principal = resolvePrincipal(target, { privateBrowsingId });
    const defaultState = getDefaultState();
    if (!principal) {
      return {
        supported: false,
        host: "",
        baseDomain: "",
        canUseDomainScope: false,
        origin: "",
        explicitState: STATE_DEFAULT,
        effectiveState: defaultState,
        shouldDefer: false,
        defaultState,
        decision: explainDeferralDecision(target, openerURI, options),
      };
    }

    const { Services } = getEnv();
    const isPrivate = Boolean(privateBrowsingId);
    let host = "";
    try {
      host = normalizeHost(
        principal.URI?.asciiHost ||
          principal.URI?.host ||
          principal.URI?.displayHost ||
          ""
      );
    } catch {}
    const normalizedHost = normalizeHost(host);
    const baseDomain = getBaseDomain(normalizedHost);
    const canUseDomainScope = Boolean(
      normalizedHost &&
        baseDomain &&
        normalizedHost !== baseDomain &&
        isValidDomainScopeTarget(baseDomain)
    );

    let explicitState = STATE_DEFAULT;
    let exactState = STATE_DEFAULT;
    let inheritedHost = "";
    let matchedPrincipal = null;
    let scope = "persistent";

    // Reconcile exact (host, to, any) state using actual effective precedence
    // across private/persistent matrix rules and legacy permissions.
    const exactEntry = normalizedHost
      ? getMatrixRule(
          {
            target: normalizedHost,
            scope: SCOPE_HOST,
            direction: DIR_TO,
            relation: REL_ANY,
          },
          { isPrivate, includeLegacy: true }
        )
      : null;
    if (exactEntry) {
      exactState =
        exactEntry.action === ACTION_DEFER ? STATE_BLOCK : STATE_ALLOW;
      explicitState = exactState;
      if (exactEntry.session) {
        scope = "session";
      }
    }

    try {
      // exactHostMatch = false so rules set on example.com apply to subdomains,
      // while an explicit rule on sub.example.com takes precedence over example.com.
      const perm = Services.perms.getPermissionObject(principal, PERM_ID, false);
      if (
        perm &&
        (perm.capability === STATE_ALLOW || perm.capability === STATE_BLOCK)
      ) {
        matchedPrincipal = perm.principal || principal;
        const permHost = normalizeHost(
          matchedPrincipal.URI?.asciiHost ||
            matchedPrincipal.URI?.host ||
            matchedPrincipal.URI?.displayHost ||
            ""
        );
        if (exactState === STATE_DEFAULT) {
          explicitState = perm.capability;
          if (permHost && permHost !== normalizedHost) {
            inheritedHost = permHost;
          }
          if (perm.expireType === Services.perms.EXPIRE_SESSION) {
            scope = "session";
          } else if (perm.expireType === Services.perms.EXPIRE_POLICY) {
            scope = "policy";
          }
        } else if (
          permHost === normalizedHost &&
          perm.expireType === Services.perms.EXPIRE_POLICY
        ) {
          scope = "policy";
        }
      }
    } catch {}

    const decision = explainDeferralDecision(principal, openerURI, options);

    // Reflect winning structured rule transparently without mislabeling
    // opener FROM rules as inherited target domains.
    if (decision.matchedRule) {
      const m = decision.matchedRule;
      const stateFromAction =
        m.action === ACTION_DEFER ? STATE_BLOCK : STATE_ALLOW;
      if (explicitState === STATE_DEFAULT) {
        explicitState = stateFromAction;
      }
      if (
        exactState === STATE_DEFAULT &&
        !inheritedHost &&
        m.matchedSide === DIR_TO &&
        m.direction === DIR_TO &&
        m.relation === REL_ANY &&
        m.scope === SCOPE_DOMAIN &&
        m.target !== normalizedHost
      ) {
        inheritedHost = m.target;
        explicitState = stateFromAction;
      }
      if (m.session) {
        scope = "session";
      }
    }

    const effectiveState = decision.shouldDefer ? STATE_BLOCK : STATE_ALLOW;

    return {
      supported: true,
      host,
      baseDomain,
      canUseDomainScope,
      origin: principal.origin || "",
      principal,
      matchedPrincipal,
      inheritedHost,
      exactState,
      explicitState,
      effectiveState,
      shouldDefer: decision.shouldDefer,
      defaultState,
      scope,
      decision,
    };
  }

  function setSiteRule(target, state, { isPrivate = false } = {}) {
    const numericState = Number(state);
    if (
      numericState !== STATE_DEFAULT &&
      numericState !== STATE_ALLOW &&
      numericState !== STATE_BLOCK
    ) {
      throw new RangeError(`Invalid bg-tab-autoload state: ${state}`);
    }
    const principal = resolvePrincipal(target, {
      privateBrowsingId: isPrivate ? 1 : 0,
    });
    if (!principal) {
      return false;
    }
    const host = normalizeHost(
      principal.URI?.asciiHost ||
        principal.URI?.host ||
        principal.URI?.displayHost ||
        ""
    );
    // Keep top-level quick overrides unsuppressed by any identical
    // (host, to, any) matrix entry.
    if (host) {
      try {
        removeMatrixRule(
          {
            target: host,
            scope: SCOPE_HOST,
            direction: DIR_TO,
            relation: REL_ANY,
          },
          { isPrivate, syncLegacyPerms: false }
        );
      } catch {}
    }

    if (isPrivate) {
      ensurePrivateBrowsingObserver();
    }
    const { SitePermissions, Services } = getEnv();
    if (numericState === STATE_DEFAULT) {
      clearLegacyPermsForHost(host, {
        isPrivate,
        extraPrincipal: principal,
      });
      return true;
    }
    clearLegacyPermsForHost(host, {
      isPrivate,
      excludePrincipal: principal,
    });
    const scope = isPrivate
      ? SitePermissions?.SCOPE_SESSION ?? Services.perms.EXPIRE_SESSION
      : SitePermissions?.SCOPE_PERSISTENT ?? Services.perms.EXPIRE_NEVER;
    if (SitePermissions?.setForPrincipal) {
      SitePermissions.setForPrincipal(principal, PERM_ID, numericState, scope);
    } else {
      Services.perms.addFromPrincipal(principal, PERM_ID, numericState, scope);
    }
    return true;
  }

  function shouldDeferBackgroundLoad(uriString, options = {}) {
    const {
      inBackground = false,
      createLazyBrowser,
      skipLoad = false,
      forceNotRemote = false,
      postData = null,
      openWindowInfo = null,
      initialBrowsingContextGroupId = null,
      fromExtension = false,
      fromExternal = false,
      privateBrowsingId = 0,
      openerURI = null,
      openerBrowser = null,
      openerTab = null,
      originPrincipal = null,
      triggeringPrincipal = null,
      referrerInfo = null,
    } = options;

    if (!inBackground) {
      return false;
    }
    // Never override an explicit lazy/eager decision from the caller.
    if (createLazyBrowser !== undefined) {
      return false;
    }
    // Never defer loads that rely on POST bodies, live window.opener IPC, or
    // non-standard process constraints.
    if (
      skipLoad ||
      forceNotRemote ||
      postData ||
      openWindowInfo ||
      initialBrowsingContextGroupId
    ) {
      return false;
    }
    if (fromExtension && !getApplyToExtensions()) {
      return false;
    }
    if (!parseDeferrableURI(uriString, { allowReaderWrapper: false })) {
      return false;
    }
    const resolvedOpener = resolveOpenerURI({
      openerURI,
      openerBrowser,
      openerTab,
      originPrincipal,
      triggeringPrincipal,
      referrerInfo,
    });
    return explainDeferralDecision(uriString, resolvedOpener, {
      privateBrowsingId,
      fromExternal: Boolean(fromExternal),
    }).shouldDefer;
  }

  function buildInitialTabState({
    url,
    title,
    triggeringPrincipal,
    referrerInfo = null,
    policyContainer = null,
    userContextId = 0,
  }) {
    const { E10SUtils } = getEnv();
    const entry = {
      url: url || "about:blank",
    };
    const cleanTitle = sanitizeLazyTitle(title);
    if (cleanTitle) {
      entry.title = cleanTitle;
    }
    if (triggeringPrincipal && E10SUtils?.serializePrincipal) {
      entry.triggeringPrincipal_base64 =
        E10SUtils.serializePrincipal(triggeringPrincipal);
    }
    if (referrerInfo && E10SUtils?.serializeReferrerInfo) {
      const serializedReferrer = E10SUtils.serializeReferrerInfo(referrerInfo);
      if (serializedReferrer) {
        entry.referrerInfo = serializedReferrer;
      }
    }
    if (policyContainer && E10SUtils?.serializePolicyContainer) {
      const serializedPolicy =
        E10SUtils.serializePolicyContainer(policyContainer);
      if (serializedPolicy) {
        entry.policyContainer = serializedPolicy;
      }
    }
    return {
      entries: [entry],
      index: 1,
      userContextId: userContextId || 0,
    };
  }

  function summarizeDirectionRules(targetHost, scope, direction, isPrivate) {
    const active = [];
    for (const rel of [REL_ANY, REL_SAME_SITE, REL_CROSS_SITE]) {
      const existing = getMatrixRule(
        { target: targetHost, scope, direction, relation: rel },
        { isPrivate }
      );
      if (existing) {
        const relShort =
          rel === REL_SAME_SITE
            ? "Same-site"
            : rel === REL_CROSS_SITE
              ? "Cross-site"
              : "Any";
        const actShort =
          existing.action === ACTION_DEFER ? "Defer" : "Load";
        active.push(`${relShort}: ${actShort}`);
      }
    }
    return active.join(", ");
  }

  function hasAnyAdvancedRulesForSite(host, baseDomain, isPrivate) {
    const all = getMatrixRules({ includePrivate: isPrivate });
    return all.some(r => r.target === host || (baseDomain && r.target === baseDomain));
  }

  function populateContextSubmenu({
    doc,
    menu,
    popup,
    target,
    opener = null,
    isPrivate = false,
    l10n,
  }) {
    const privateBrowsingId = isPrivate ? 1 : 0;
    const rule = getSiteRule(target, { privateBrowsingId, openerURI: opener });
    if (!rule.supported) {
      menu.hidden = true;
      return rule;
    }
    menu.hidden = false;
    menu.setAttribute(
      "label",
      formatL10n(
        l10n,
        "waterfox-bg-tab-autoload-menu-host",
        { host: rule.host },
        `Background Loading (${rule.host})`
      )
    );

    while (popup.firstChild) {
      popup.firstChild.remove();
    }

    const defaultDesc = formatL10n(
      l10n,
      rule.defaultState === STATE_BLOCK
        ? "waterfox-bg-tab-autoload-state-block"
        : "waterfox-bg-tab-autoload-state-allow",
      undefined,
      rule.defaultState === STATE_BLOCK
        ? "Load on select"
        : "Load automatically"
    );

    const inheritedDesc = rule.inheritedHost
      ? formatL10n(
          l10n,
          "waterfox-bg-tab-autoload-option-inherited",
          {
            host: rule.inheritedHost,
            behavior: formatL10n(
              l10n,
              rule.explicitState === STATE_BLOCK
                ? "waterfox-bg-tab-autoload-state-block"
                : "waterfox-bg-tab-autoload-state-allow",
              undefined,
              rule.explicitState === STATE_BLOCK
                ? "Load on select"
                : "Load automatically"
            ),
          },
          `Inherit from ${rule.inheritedHost}`
        )
      : formatL10n(
          l10n,
          "waterfox-bg-tab-autoload-option-default",
          { defaultBehavior: defaultDesc },
          `Use default (${defaultDesc})`
        );

    const choices = [
      {
        state: STATE_DEFAULT,
        label: inheritedDesc,
      },
      {
        state: STATE_ALLOW,
        label: formatL10n(
          l10n,
          "waterfox-bg-tab-autoload-option-allow",
          undefined,
          "Always load automatically in background"
        ),
      },
      {
        state: STATE_BLOCK,
        label: formatL10n(
          l10n,
          "waterfox-bg-tab-autoload-option-block",
          undefined,
          "Stop loading automatically in background"
        ),
      },
    ];

    const activeMatchedRule = rule.decision?.matchedRule || null;
    const isConditionalAdvancedMatch = Boolean(
      activeMatchedRule &&
        !(
          activeMatchedRule.matchedSide === DIR_TO &&
          activeMatchedRule.direction === DIR_TO &&
          activeMatchedRule.relation === REL_ANY
        )
    );

    for (const choice of choices) {
      const item = doc.createXULElement("menuitem");
      item.setAttribute("type", "radio");
      item.setAttribute("name", "bg-tab-autoload-rule");
      item.setAttribute("label", choice.label);
      item.setAttribute("value", String(choice.state));
      if (!isConditionalAdvancedMatch && rule.exactState === choice.state) {
        item.setAttribute("checked", "true");
      }
      item.addEventListener("command", () => {
        setSiteRule(rule.principal, choice.state, { isPrivate });
      });
      popup.appendChild(item);
    }

    // Progressive disclosure: keep top level 1-click and place the 2x3 TO/FROM
    // + Same-site/Cross-site + Exact-host/*.domain matrix under Advanced rules.
    const advSep = doc.createXULElement("menuseparator");
    advSep.setAttribute("class", "bg-tab-autoload-advanced-separator");
    popup.appendChild(advSep);

    const advMenu = doc.createXULElement("menu");
    advMenu.setAttribute("class", "bg-tab-autoload-advanced-menu");
    const baseAdvLabel = formatL10n(
      l10n,
      "waterfox-bg-tab-autoload-advanced-menu",
      undefined,
      "Advanced rules\u2026"
    );
    if (isConditionalAdvancedMatch) {
      const advAct =
        activeMatchedRule.action === ACTION_DEFER ? "Defer" : "Load";
      const advSummary = `${formatRuleLabel(activeMatchedRule)} \u2192 ${advAct}`;
      advMenu.setAttribute(
        "label",
        formatL10n(
          l10n,
          "waterfox-bg-tab-autoload-dir-with-summary",
          { label: baseAdvLabel, summary: advSummary },
          `${baseAdvLabel} [${advSummary}]`
        )
      );
      advMenu.setAttribute("data-active-rule", "true");
      advMenu.setAttribute("tooltiptext", rule.decision.summary);
    } else {
      advMenu.setAttribute("label", baseAdvLabel);
    }
    const advPopup = doc.createXULElement("menupopup");
    advPopup.setAttribute("class", "bg-tab-autoload-advanced-popup");
    advMenu.appendChild(advPopup);
    popup.appendChild(advMenu);

    const normalizedHost = normalizeHost(rule.principal?.URI || rule.host);
    let activeScope = SCOPE_HOST;

    const renderAdvancedPopup = () => {
      while (advPopup.firstChild) {
        advPopup.firstChild.remove();
      }

      // 1-line live active-match readout (disabled info item).
      const liveDecision = explainDeferralDecision(target, opener, {
        privateBrowsingId,
      });
      const readoutItem = doc.createXULElement("menuitem");
      readoutItem.setAttribute("disabled", "true");
      readoutItem.setAttribute("class", "bg-tab-autoload-active-match");
      readoutItem.setAttribute(
        "label",
        formatL10n(
          l10n,
          "waterfox-bg-tab-autoload-active-match",
          { summary: liveDecision.summary },
          `Active: ${liveDecision.summary}`
        )
      );
      readoutItem.setAttribute(
        "tooltiptext",
        formatL10n(
          l10n,
          "waterfox-bg-tab-autoload-precedence-tooltip",
          undefined,
          "Precedence: exact host > *.domain, same-site/cross-site > any, explicit TO/FROM > both (TO wins ties)."
        )
      );
      advPopup.appendChild(readoutItem);

      advPopup.appendChild(doc.createXULElement("menuseparator"));

      // Scope toggle: shown ONLY when host !== baseDomain.
      if (rule.canUseDomainScope) {
        const hostScopeItem = doc.createXULElement("menuitem");
        hostScopeItem.setAttribute("type", "radio");
        hostScopeItem.setAttribute("name", "bg-tab-autoload-scope");
        hostScopeItem.setAttribute("closemenu", "none");
        hostScopeItem.setAttribute("value", SCOPE_HOST);
        hostScopeItem.setAttribute("class", "bg-tab-autoload-scope-host");
        hostScopeItem.setAttribute(
          "label",
          formatL10n(
            l10n,
            "waterfox-bg-tab-autoload-scope-host",
            { host: normalizedHost },
            `Scope: Exact host (${normalizedHost})`
          )
        );
        if (activeScope === SCOPE_HOST) {
          hostScopeItem.setAttribute("checked", "true");
        }
        hostScopeItem.addEventListener("command", () => {
          activeScope = SCOPE_HOST;
          renderAdvancedPopup();
        });
        advPopup.appendChild(hostScopeItem);

        const domainScopeItem = doc.createXULElement("menuitem");
        domainScopeItem.setAttribute("type", "radio");
        domainScopeItem.setAttribute("name", "bg-tab-autoload-scope");
        domainScopeItem.setAttribute("closemenu", "none");
        domainScopeItem.setAttribute("value", SCOPE_DOMAIN);
        domainScopeItem.setAttribute("class", "bg-tab-autoload-scope-domain");
        domainScopeItem.setAttribute(
          "label",
          formatL10n(
            l10n,
            "waterfox-bg-tab-autoload-scope-domain",
            { domain: rule.baseDomain },
            `Scope: Entire domain (*.${rule.baseDomain})`
          )
        );
        if (activeScope === SCOPE_DOMAIN) {
          domainScopeItem.setAttribute("checked", "true");
        }
        domainScopeItem.addEventListener("command", () => {
          activeScope = SCOPE_DOMAIN;
          renderAdvancedPopup();
        });
        advPopup.appendChild(domainScopeItem);

        advPopup.appendChild(doc.createXULElement("menuseparator"));
      }

      const scopeTarget =
        activeScope === SCOPE_DOMAIN && rule.canUseDomainScope
          ? rule.baseDomain
          : normalizedHost;
      const scopeTargetDisplay =
        activeScope === SCOPE_DOMAIN && rule.canUseDomainScope
          ? `*.${rule.baseDomain}`
          : normalizedHost;

      const directionSpecs = [
        {
          dir: DIR_TO,
          l10nId: "waterfox-bg-tab-autoload-dir-to",
          fallback: `Opening TO ${scopeTargetDisplay}`,
        },
        {
          dir: DIR_FROM,
          l10nId: "waterfox-bg-tab-autoload-dir-from",
          fallback: `Opening FROM ${scopeTargetDisplay}`,
        },
        {
          dir: DIR_BOTH,
          l10nId: "waterfox-bg-tab-autoload-dir-both",
          fallback: `Both (TO & FROM) ${scopeTargetDisplay}`,
        },
      ];

      const relationSpecs = [
        {
          rel: REL_ANY,
          l10nId: "waterfox-bg-tab-autoload-rel-any",
          fallback: "Any navigation",
        },
        {
          rel: REL_SAME_SITE,
          l10nId: "waterfox-bg-tab-autoload-rel-same-site",
          fallback: "Same-site only",
        },
        {
          rel: REL_CROSS_SITE,
          l10nId: "waterfox-bg-tab-autoload-rel-cross-site",
          fallback: "Cross-site only",
        },
      ];

      const actionSpecs = [
        {
          action: ACTION_DEFAULT,
          l10nId: "waterfox-bg-tab-autoload-action-default",
          fallback: "Default",
        },
        {
          action: ACTION_DEFER,
          l10nId: "waterfox-bg-tab-autoload-action-defer",
          fallback: "Defer background tabs",
        },
        {
          action: ACTION_EAGER,
          l10nId: "waterfox-bg-tab-autoload-action-eager",
          fallback: "Load immediately",
        },
      ];

      for (const dirSpec of directionSpecs) {
        const baseLabel = formatL10n(
          l10n,
          dirSpec.l10nId,
          { target: scopeTargetDisplay },
          dirSpec.fallback
        );
        const activeSummary = summarizeDirectionRules(
          scopeTarget,
          activeScope,
          dirSpec.dir,
          isPrivate
        );
        const dirLabel = activeSummary
          ? formatL10n(
              l10n,
              "waterfox-bg-tab-autoload-dir-with-summary",
              { label: baseLabel, summary: activeSummary },
              `${baseLabel} [${activeSummary}]`
            )
          : baseLabel;

        const dirMenu = doc.createXULElement("menu");
        dirMenu.setAttribute("class", "bg-tab-autoload-dir-menu");
        dirMenu.setAttribute("data-direction", dirSpec.dir);
        dirMenu.setAttribute("data-scope", activeScope);
        dirMenu.setAttribute("data-target", scopeTarget);
        dirMenu.setAttribute("label", dirLabel);

        const dirPopup = doc.createXULElement("menupopup");
        dirPopup.setAttribute("class", "bg-tab-autoload-dir-popup");
        dirMenu.appendChild(dirPopup);

        relationSpecs.forEach((relSpec, relIdx) => {
          if (relIdx > 0) {
            dirPopup.appendChild(doc.createXULElement("menuseparator"));
          }
          const relHeader = doc.createXULElement("menuitem");
          relHeader.setAttribute("disabled", "true");
          relHeader.setAttribute("class", "bg-tab-autoload-rel-header");
          relHeader.setAttribute("data-relation", relSpec.rel);
          relHeader.setAttribute(
            "label",
            formatL10n(l10n, relSpec.l10nId, undefined, relSpec.fallback)
          );
          dirPopup.appendChild(relHeader);

          const current = getMatrixRule(
            {
              target: scopeTarget,
              scope: activeScope,
              direction: dirSpec.dir,
              relation: relSpec.rel,
            },
            { isPrivate }
          );
          const currentAction = current ? current.action : ACTION_DEFAULT;

          for (const actSpec of actionSpecs) {
            const actItem = doc.createXULElement("menuitem");
            actItem.setAttribute("type", "radio");
            actItem.setAttribute(
              "name",
              `bg-tab-autoload-${activeScope}-${dirSpec.dir}-${relSpec.rel}`
            );
            actItem.setAttribute("class", "bg-tab-autoload-matrix-action");
            actItem.setAttribute("data-scope", activeScope);
            actItem.setAttribute("data-target", scopeTarget);
            actItem.setAttribute("data-direction", dirSpec.dir);
            actItem.setAttribute("data-relation", relSpec.rel);
            actItem.setAttribute("value", actSpec.action);
            actItem.setAttribute(
              "label",
              formatL10n(l10n, actSpec.l10nId, undefined, actSpec.fallback)
            );
            if (currentAction === actSpec.action) {
              actItem.setAttribute("checked", "true");
            }
            actItem.addEventListener("command", () => {
              setMatrixRule(
                {
                  target: scopeTarget,
                  scope: activeScope,
                  direction: dirSpec.dir,
                  relation: relSpec.rel,
                  action: actSpec.action,
                },
                { isPrivate }
              );
            });
            dirPopup.appendChild(actItem);
          }
        });

        advPopup.appendChild(dirMenu);
      }

      if (hasAnyAdvancedRulesForSite(normalizedHost, rule.baseDomain, isPrivate)) {
        advPopup.appendChild(doc.createXULElement("menuseparator"));
        const clearItem = doc.createXULElement("menuitem");
        clearItem.setAttribute("class", "bg-tab-autoload-clear-advanced");
        const clearTarget = rule.baseDomain || normalizedHost;
        clearItem.setAttribute(
          "label",
          formatL10n(
            l10n,
            "waterfox-bg-tab-autoload-clear-advanced",
            { target: clearTarget },
            `Clear advanced rules for ${clearTarget}`
          )
        );
        clearItem.addEventListener("command", () => {
          clearMatrixRulesForSite(normalizedHost, {
            isPrivate,
            includeBaseDomain: true,
            clearLegacyPerms: false,
          });
        });
        advPopup.appendChild(clearItem);
      }
    };

    renderAdvancedPopup();
    return rule;
  }

  return {
    PERM_ID,
    DEFAULT_DEFER_PREF,
    APPLY_TO_EXTENSIONS_PREF,
    RULES_PREF,
    STATE_DEFAULT,
    STATE_ALLOW,
    STATE_BLOCK,
    SCOPE_HOST,
    SCOPE_DOMAIN,
    DIR_TO,
    DIR_FROM,
    DIR_BOTH,
    REL_ANY,
    REL_SAME_SITE,
    REL_CROSS_SITE,
    ACTION_DEFER,
    ACTION_EAGER,
    ACTION_DEFAULT,
    sanitizeLazyTitle,
    formatHostForURL,
    formatRuleSummary,
    formatRuleLabel,
    parseDeferrableURI,
    normalizeHost,
    getBaseDomain,
    isValidDomainScopeTarget,
    computeSiteRelation,
    resolveOpenerURI,
    normalizeRule,
    parseRulesData,
    resolvePrincipal,
    getDefaultDefer,
    getDefaultState,
    setDefaultDefer,
    getApplyToExtensions,
    getMatrixRules,
    getMatrixRule,
    setMatrixRule,
    removeMatrixRule,
    replaceMatrixRules,
    clearMatrixRulesForSite,
    clearPrivateRules,
    explainDeferralDecision,
    getSiteRule,
    setSiteRule,
    shouldDeferBackgroundLoad,
    buildInitialTabState,
    populateContextSubmenu,
  };
}

export const BackgroundTabDeferral = createBackgroundTabDeferral();
