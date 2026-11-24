/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const HIERARCHICAL_SCHEMES = new Set([
  "http",
  "https",
  "ftp",
  "ws",
  "wss",
  "file",
  "chrome",
  "resource",
  "moz-extension",
]);
const DEFAULT_PORTS = {
  "http:": "80",
  "https:": "443",
  "ftp:": "21",
  "ws:": "80",
  "wss:": "443",
};

function invalid(message) {
  throw new TypeError(message);
}

function withoutFragment(url) {
  return url.href.split("#", 1)[0];
}

function parsePattern(input) {
  const text = input.trim();
  if (!text || /\s/.test(text)) {
    invalid("URL rules cannot be empty or contain unescaped whitespace");
  }

  if (/^about:/i.test(text)) {
    if (text.includes("*")) {
      invalid("Use an exact about: URL without wildcards");
    }
    const normalized = withoutFragment(new URL(text));
    return { normalized, matches: url => withoutFragment(url) == normalized };
  }

  const prefix = text.match(/^([a-z][a-z0-9+.-]*|\*):\/\//i);
  const scheme = prefix ? prefix[1].toLowerCase() : "*";
  if (scheme != "*" && !HIERARCHICAL_SCHEMES.has(scheme)) {
    invalid("Unsupported URL scheme");
  }
  const remainder = prefix ? text.slice(prefix[0].length) : text;
  const separator = remainder.search(/[/?#]/);
  const authority = separator < 0 ? remainder : remainder.slice(0, separator);
  const suffix = separator < 0 ? "" : remainder.slice(separator);
  if (authority.includes("@")) {
    invalid("URL rules cannot contain a username or password");
  }

  let host;
  let port;
  if (authority.startsWith("[")) {
    const end = authority.indexOf("]");
    if (end < 0) {
      invalid("Invalid IPv6 address");
    }
    host = authority.slice(0, end + 1);
    const tail = authority.slice(end + 1);
    if (tail && !/^:(?:\d+|\*)$/.test(tail)) {
      invalid("Invalid port");
    }
    port = tail ? tail.slice(1) : undefined;
  } else {
    const parts = authority.split(":");
    if (parts.length > 2) {
      invalid("IPv6 addresses must be enclosed in brackets");
    }
    [host, port] = parts;
  }
  if (port !== undefined && port != "*") {
    if (!/^\d+$/.test(port) || Number(port) > 65535) {
      invalid("Use a port from 0 to 65535, or * for any port");
    }
    port = String(Number(port));
  }
  if (scheme == "file" && port !== undefined) {
    invalid("File URL rules cannot specify a port");
  }

  const anyHost = host == "*";
  const exactHostOnly = host.startsWith("=");
  const wildcardPrefix = host.startsWith("*.");
  const leadingDot = !wildcardPrefix && host.startsWith(".");
  const baseHost = exactHostOnly
    ? host.slice(1)
    : wildcardPrefix
      ? host.slice(2)
      : leadingDot
        ? host.slice(1)
        : host;
  if (
    (!baseHost && scheme != "file") ||
    (!anyHost &&
      (baseHost.includes("*") ||
        baseHost.startsWith(".") ||
        baseHost.startsWith("=")))
  ) {
    invalid("Use a hostname, =hostname, *, or a leading *. hostname wildcard");
  }
  const normalizedHost =
    anyHost || !baseHost ? baseHost : new URL(`https://${baseHost}/`).hostname;
  const isIPLiteral =
    normalizedHost.startsWith("[") || /^(?:\d+\.){3}\d+$/.test(normalizedHost);
  const matchSubdomains = !anyHost && !exactHostOnly && !isIPLiteral && !!normalizedHost;
  const hostPrefix = exactHostOnly ? "=" : wildcardPrefix || leadingDot ? "*." : "";
  const normalizedAuthority = `${hostPrefix}${normalizedHost}${port !== undefined ? `:${port}` : ""}`;
  const sampleHost = anyHost ? "example.invalid" : normalizedHost;
  const samplePort = port !== undefined && port != "*" ? `:${port}` : "";
  const pathURL = new URL(
    `${scheme == "*" ? "https" : scheme}://${sampleHost}${samplePort}${suffix || "/"}`
  );
  // An omitted or root-only slash path is a site rule. A supplied non-root
  // path/query is exact unless it contains *. Fragments never participate in
  // new-tab admission.
  const path =
    !suffix ||
    suffix == "/" ||
    suffix.startsWith("/#") ||
    suffix.startsWith("#")
      ? "/*"
      : pathURL.pathname + pathURL.search;
  const pathMatcher = new RegExp(
    "^" + path.replace(/[|\\{}()[\]^$+?.]/g, "\\$&").replace(/\*/g, ".*") + "$"
  );
  const normalized = `${scheme}://${normalizedAuthority}${path}`;
  return {
    normalized,
    matches(url) {
      if (
        scheme == "*"
          ? !["http:", "https:"].includes(url.protocol)
          : url.protocol != `${scheme}:`
      ) {
        return false;
      }
      if (
        !anyHost &&
        url.hostname != normalizedHost &&
        !(matchSubdomains && url.hostname.endsWith(`.${normalizedHost}`))
      ) {
        return false;
      }
      if (
        port !== undefined &&
        port != "*" &&
        port != (url.port || DEFAULT_PORTS[url.protocol] || "")
      ) {
        return false;
      }
      return pathMatcher.test(url.pathname + url.search);
    },
  };
}

function parseList(value, list) {
  if (!Array.isArray(value)) {
    const error = new TypeError(`${list} must be a list of URL rules`);
    error.list = list;
    throw error;
  }
  const result = [];
  const seen = new Set();
  for (const [index, pattern] of value.entries()) {
    if (typeof pattern == "string" && !pattern.trim()) {
      continue;
    }
    try {
      if (typeof pattern != "string") {
        invalid("A URL rule must be text");
      }
      const parsed = parsePattern(pattern);
      if (!seen.has(parsed.normalized)) {
        seen.add(parsed.normalized);
        result.push(parsed);
      }
    } catch (error) {
      error.list = list;
      error.index = index;
      error.pattern = pattern;
      throw error;
    }
  }
  return result;
}

export const TabGroupPolicy = {
  /**
   * Validate editable rules and return only serializable group state.
   * Hostname rules (example.com, *.example.com, .example.com) cover the host
   * and its subdomains across every path/query; =example.com matches only that
   * exact hostname. Explicit non-root paths and queries are exact unless they
   * contain *. Scheme * means HTTP or HTTPS. Omitted ports and :* cover every
   * port; numeric ports also match an equivalent implicit default port.
   * Fragments are ignored. about: rules must be exact, without wildcards.
   */
  normalize({ strict = false, allowlist = [], blocklist = [] } = {}) {
    if (typeof strict != "boolean") {
      invalid("Strict group mode must be a boolean");
    }
    return {
      strict,
      allowlist: parseList(allowlist, "allowlist").map(rule => rule.normalized),
      blocklist: parseList(blocklist, "blocklist").map(rule => rule.normalized),
    };
  },

  /**
   * Decide automatic group inheritance for tabs opened from inside a group.
   * Blocklist rules always exclude matching destinations whether strict mode is
   * on or off; strict mode additionally restricts admission to allowlist rules.
   */
  admits(policy, initialURL) {
    if (!policy) {
      return true;
    }
    const strict = policy.strict === true;
    if (!strict && policy.strict !== undefined && policy.strict !== false) {
      return false;
    }
    const rawBlock = policy.blocklist ?? [];
    if (!strict && Array.isArray(rawBlock) && !rawBlock.length) {
      return true;
    }
    try {
      const block = parseList(rawBlock, "blocklist");
      const allow = strict ? parseList(policy.allowlist ?? [], "allowlist") : [];
      if (!strict && !block.length) {
        return true;
      }
      if (strict && !allow.length && !block.length) {
        return false;
      }
      if (typeof initialURL != "string" || !initialURL.trim()) {
        return !strict;
      }
      const url = new URL(initialURL);
      if (block.some(rule => rule.matches(url))) {
        return false;
      }
      return strict && allow.length
        ? allow.some(rule => rule.matches(url))
        : true;
    } catch {
      // Corrupt persisted rules must not silently broaden group admission.
      return false;
    }
  },
};
