/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { TabGroupPolicy } = ChromeUtils.importESModule(
  "resource:///modules/TabGroupPolicy.sys.mjs"
);

add_task(function strict_group_rule_validation() {
  Assert.deepEqual(
    TabGroupPolicy.normalize(),
    {
      strict: false,
      allowlist: [],
      blocklist: [],
    },
    "New groups have inactive empty rules"
  );
  Assert.deepEqual(
    TabGroupPolicy.normalize({
      strict: true,
      allowlist: [
        " EXAMPLE.com ",
        "example.com",
        "",
        "https://BÜCHER.example:0443/docs/*#ignored",
      ],
      blocklist: ["*.example.com/private/*"],
    }),
    {
      strict: true,
      allowlist: [
        "*://example.com/*",
        "https://xn--bcher-kva.example:443/docs/*",
      ],
      blocklist: ["*://*.example.com/private/*"],
    },
    "Rules trim, deduplicate and canonicalize host, port and fragment"
  );
  for (const pattern of [
    "https://",
    "https://user:password@example.com/*",
    "https://ex*ample.com/*",
    "https://*.example.*/*",
    "https://example.com:65536/*",
    "https://example.com:abc/*",
    "https://example.com:/*",
    "https://[::1/*",
    "https://example.com/a b",
    "about:*",
    "javascript:alert(1)",
    "file://:80/a",
    42,
  ]) {
    let failure;
    try {
      TabGroupPolicy.normalize({ allowlist: ["example.com", pattern] });
    } catch (error) {
      failure = error;
    }
    is(failure?.name, "TypeError", `Reject invalid rule ${String(pattern)}`);
    is(failure?.list, "allowlist", "Validation identifies the list");
    is(failure?.index, 1, "Validation identifies the line");
    is(failure?.pattern, pattern, "Validation retains the original rule");
  }
  Assert.throws(
    () => TabGroupPolicy.normalize({ blocklist: "example.com" }),
    /list/,
    "A persisted list must be an array"
  );
  Assert.throws(
    () => TabGroupPolicy.normalize({ strict: "true" }),
    /boolean/,
    "Strict state cannot be an ambiguous truthy value"
  );
});

add_task(function strict_group_admission() {
  const check = (pattern, url, expected) => {
    const policy = TabGroupPolicy.normalize({
      strict: true,
      allowlist: [pattern],
    });
    is(
      TabGroupPolicy.admits(policy, url),
      expected,
      `${pattern} admits ${url}: ${expected}`
    );
  };
  for (const [pattern, url, expected] of [
    ["example.com", "https://example.com/a?x=1#hash", true],
    ["example.com", "http://example.com:8080/a", true],
    ["example.com", "https://www.example.com/a", true],
    ["example.com", "https://sub.example.com/a", true],
    ["example.com", "https://notexample.com/", false],
    ["example.com", "https://example.com.attacker.test/", false],
    ["sub.example.com", "https://sub.example.com/a", true],
    ["sub.example.com", "https://deep.sub.example.com/a", true],
    ["sub.example.com", "https://example.com/a", false],
    ["sub.example.com", "https://www.example.com/a", false],
    ["=example.com", "https://example.com/a", true],
    ["=example.com", "https://www.example.com/a", false],
    ["=example.com", "https://sub.example.com/a", false],
    [".example.com", "https://example.com/", true],
    [".example.com", "https://a.b.example.com/", true],
    ["*.example.com", "https://example.com/", true],
    ["*.example.com", "https://a.b.example.com/", true],
    ["*.example.com", "https://notexample.com/", false],
    ["*.example.com", "https://example.com.attacker.test/", false],
    ["https://example.com", "http://example.com/", false],
    ["*://example.com/*", "ftp://example.com/a", false],
    ["https://example.com/", "https://example.com/", true],
    ["https://example.com/", "https://example.com/docs", true],
    ["https://example.com/", "https://www.example.com/docs?x=1", true],
    ["https://example.com/docs", "https://example.com/docs#section", true],
    ["https://example.com/docs", "https://example.com/docs?mode=1", false],
    [
      "https://example.com/docs?mode=1",
      "https://example.com/docs?mode=1#section",
      true,
    ],
    [
      "https://example.com/docs?mode=*",
      "https://example.com/docs?mode=1&x=2",
      true,
    ],
    ["https://example.com/docs*", "https://example.com/docs?mode=1", true],
    ["https://example.com/a.b+(c)", "https://example.com/axbcccc", false],
    ["https://example.com/a.b+(c)", "https://example.com/a.b+(c)", true],
    ["https://BÜCHER.example/*", "https://xn--bcher-kva.example/a", true],
    ["https://example.com:443/*", "https://example.com/a", true],
    ["https://example.com:443/*", "https://example.com:8443/a", false],
    ["http://example.com:80/*", "http://example.com/a", true],
    ["example.com:8080", "http://example.com:8080/a", true],
    ["example.com:8080", "http://example.com/a", false],
    ["https://example.com:*/*", "https://example.com:8443/a", true],
    ["http://[::1]:80/*", "http://[::1]/a", true],
    ["file:///documents/*", "file:///documents/a.pdf", true],
    ["about:newtab", "about:newtab#fragment", true],
    ["about:newtab#", "about:newtab", true],
    ["https://example.com/a%23b", "https://example.com/a%23b#ignored", true],
    ["https://example.com/a%23b", "https://example.com/a#b", false],
    ["about:newtab", "about:blank", false],
    ["about:blank?x=1", "about:blank?x=2", false],
  ]) {
    check(pattern, url, expected);
  }
  const policy = {
    strict: true,
    allowlist: ["example.com"],
    blocklist: ["example.com/private/*"],
  };
  ok(
    TabGroupPolicy.admits(policy, "https://example.com/public"),
    "Allowlist admits a matching destination"
  );
  ok(
    !TabGroupPolicy.admits(policy, "https://example.com/private/a"),
    "Blocklist wins over a matching allowlist"
  );
  ok(
    !TabGroupPolicy.admits(policy, "https://other.example/"),
    "Nonempty allowlist excludes other destinations"
  );
  ok(
    TabGroupPolicy.admits(
      { ...policy, strict: false, allowlist: [] },
      "https://other.example/"
    ),
    "Non-strict blocklist alone permits unmatched destinations"
  );
  ok(
    !TabGroupPolicy.admits(
      { ...policy, allowlist: [] },
      "https://other.example/"
    ),
    "Strict mode with empty allowlist denies unmatched destinations even when blocklist is present"
  );
  ok(
    !TabGroupPolicy.admits({ strict: true }, "https://example.com/"),
    "Strict with no rules places every new tab outside"
  );
  ok(
    !TabGroupPolicy.admits(
      { ...policy, strict: false },
      "https://example.com/private/a"
    ),
    "Blocklist remains active even when strict mode is off"
  );
  ok(
    !TabGroupPolicy.admits(
      { strict: false, allowlist: [], blocklist: ["youtube.com"] },
      "https://www.youtube.com/watch?v=abc"
    ),
    "Non-strict blocklist excludes matching hostnames and subdomains"
  );
  ok(
    TabGroupPolicy.admits(
      { strict: false, allowlist: ["example.com"], blocklist: ["youtube.com"] },
      "https://other.example/article"
    ),
    "Strict off leaves allowlist inactive while enforcing blocklist"
  );
  ok(
    TabGroupPolicy.admits(
      { strict: false, allowlist: [], blocklist: ["youtube.com"] },
      ""
    ),
    "Non-strict blocklist defers unknown pending destinations until navigation"
  );
  ok(
    !TabGroupPolicy.admits(
      { strict: false, blocklist: ["https://"] },
      "https://example.com/"
    ),
    "Corrupt non-strict blocklist rules fail closed"
  );
  ok(
    TabGroupPolicy.admits({ strict: false, allowlist: [42] }, ""),
    "Inactive corrupt allowlist rules cannot change non-strict behavior"
  );
  ok(
    !TabGroupPolicy.admits(
      { strict: true, blocklist: ["https://"] },
      "https://example.com/"
    ),
    "Corrupt strict rules fail closed"
  );
  ok(
    !TabGroupPolicy.admits({ strict: true, blocklist: ["example.com"] }, ""),
    "Unknown initial destination does not bypass strict rules"
  );
  ok(
    !TabGroupPolicy.admits(policy, "not a URL"),
    "Malformed destinations fail closed"
  );
  Assert.throws(
    () => TabGroupPolicy.normalize({ strict: false, blocklist: ["https://"] }),
    /./,
    "Saving inactive rules still validates them before they can be enabled"
  );
});
