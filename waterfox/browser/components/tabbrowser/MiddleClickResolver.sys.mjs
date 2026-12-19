/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Pure, hostname-free DOM + URL resolver for Gecko Core Middle-Click Smart Open.
 *
 * Designed to run both inside content JSWindowActors (using privileged Gecko
 * APIs like `event.composedTarget`, `flattenedTreeParentNode`, and
 * `openOrClosedShadowRoot` when available) and in offline Node.js unit tests
 * without any ChromeUtils/Services dependency at import time.
 */

export const HTML_NS = "http://www.w3.org/1999/xhtml";
export const SVG_NS = "http://www.w3.org/2000/svg";
export const XLINK_NS = "http://www.w3.org/1999/xlink";

export const MAX_CHILD_LINKS = 64;
export const MAX_SHADOW_SCAN_NODES = 400;
export const PAGE_STEP_TEXT_MAX = 32;
export const PAGE_STEP_CONTAINER_DEPTH = 4;
export const REPLAY_MAX_CANDIDATES = 400;
export const REPLAY_MAX_ATTRS = 16;
export const REPLAY_MAX_TEXT = 256;
export const REPLAY_MAX_ATTR_VALUE = 200;
export const REPLAY_MAX_SHADOW_DEPTH = 8;

export const SVG_RESOURCE_NAMES = new Set([
  "use",
  "image",
  "textpath",
  "mpath",
  "feimage",
  "script",
]);

export const CONTROL_NAMES = new Set([
  "button",
  "input",
  "textarea",
  "select",
  "option",
  "label",
  "summary",
  "audio",
  "video",
]);

export const CONTROL_ROLES = new Set([
  "button",
  "tab",
  "checkbox",
  "radio",
  "switch",
  "slider",
  "textbox",
  "searchbox",
  "combobox",
  "spinbutton",
  "menuitemcheckbox",
  "menuitemradio",
  "menuitem",
  "option",
  "listbox",
  "treeitem",
]);

// Base64 of "http://" is "aHR0cDovL", of "https://" is "aHR0cHM6Ly".
const OBFUSCATED_ADDRESS = /^aHR0c(?:DovL|HM6Ly)[A-Za-z0-9+/_-]*={0,2}$/;

function fold(value) {
  return value.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();
}

const wordSet = list => new Set(list.map(fold));

const PAGE_STEP_NEXT = wordSet([
  "next",
  "další",
  "následující",
  "ďalšia",
  "nasledujúca",
  "weiter",
  "nächste",
  "nächster",
  "nächstes",
  "naechste",
  "suivant",
  "suivante",
  "siguiente",
  "próxima",
  "próximo",
  "seguinte",
  "successiva",
  "successivo",
  "prossima",
  "prossimo",
  "avanti",
  "volgende",
  "następna",
  "następny",
  "dalej",
  "следующая",
  "следующий",
  "след",
  "вперёд",
  "далее",
  "次",
  "次へ",
  "次のページ",
  "次のページへ",
  "下一页",
  "下一頁",
  "下页",
  "下頁",
]);

const PAGE_STEP_PREVIOUS = wordSet([
  "prev",
  "previous",
  "předchozí",
  "předešlá",
  "predchádzajúca",
  "predošlá",
  "zurück",
  "zurueck",
  "vorherige",
  "vorheriger",
  "vorige",
  "précédent",
  "précédente",
  "precedente",
  "anterior",
  "indietro",
  "poprzednia",
  "poprzedni",
  "wstecz",
  "предыдущая",
  "предыдущий",
  "пред",
  "назад",
  "前",
  "前へ",
  "前のページ",
  "前のページへ",
  "上一页",
  "上一頁",
  "上页",
  "上頁",
]);

const PAGINATION_WORDS = wordSet([
  "pagination",
  "paginator",
  "paginate",
  "pager",
  "paging",
  "pagenavi",
  "pagenav",
  "pagelinks",
  "pagenumbers",
  "stránkování",
  "stránkovanie",
  "paginierung",
  "paginación",
  "paginação",
  "paginazione",
  "paginacja",
  "пагинация",
]);

const PAGE_NOUNS = wordSet([
  "page",
  "pages",
  "stránka",
  "stránku",
  "stránky",
  "strana",
  "stranu",
  "seite",
  "seiten",
  "página",
  "páginas",
  "pagine",
  "strona",
  "strony",
  "stronę",
  "страница",
  "страницы",
  "страницу",
  "ページ",
  "次のページ",
  "次のページへ",
  "前のページ",
  "前のページへ",
  "页",
  "頁",
  "下一页",
  "下一頁",
  "下页",
  "下頁",
  "上一页",
  "上一頁",
  "上页",
  "上頁",
]);

const OTHER_UNIT_WORDS = wordSet([
  "month",
  "months",
  "week",
  "weeks",
  "day",
  "days",
  "year",
  "years",
  "slide",
  "slides",
  "image",
  "images",
  "photo",
  "photos",
  "picture",
  "pictures",
  "post",
  "posts",
  "entry",
  "entries",
  "article",
  "articles",
  "story",
  "stories",
  "chapter",
  "chapters",
  "episode",
  "episodes",
  "step",
  "steps",
  "video",
  "videos",
  "track",
  "tracks",
  "song",
  "songs",
  "question",
  "questions",
  "item",
  "items",
  "product",
  "products",
  "tab",
  "tabs",
  "měsíc",
  "týden",
  "snímek",
  "obrázek",
  "fotka",
  "článek",
  "příspěvek",
  "kapitola",
  "krok",
  "produkt",
  "položka",
]);

const PAGE_WORDS = new Set([...PAGINATION_WORDS, ...PAGE_NOUNS]);
const PAGE_GROUP_WORDS = new Set([
  "nav",
  "navi",
  "links",
  "numbers",
  "list",
  "switcher",
  "selector",
]);
const CURRENT_WORDS = new Set(["current", "active", "selected"]);
const PICKER_NAMES = new Set(["select", "option", "input", "textarea", "label"]);
const PICKER_ROLES = new Set([
  "combobox",
  "listbox",
  "option",
  "textbox",
  "searchbox",
  "spinbutton",
  "slider",
  "menu",
  "menuitem",
  "menuitemradio",
  "menuitemcheckbox",
  "radio",
  "checkbox",
  "switch",
  "tab",
]);
const PAGE_STEP_SPOKEN_ATTRIBUTES = [
  "aria-label",
  "title",
  "tooltip",
  "data-tooltip",
];
const PAGE_STEP_NAME_ATTRIBUTES = [
  "data-testid",
  "data-test",
  "data-qa",
  "data-cy",
  "id",
  "name",
  "class",
];
const PAGE_STEP_CONTAINER_ATTRIBUTES = [
  "aria-label",
  "class",
  "id",
  "data-testid",
];
const PAGE_PARAMETERS = new Set([
  "p",
  "page",
  "pg",
  "paged",
  "pageno",
  "page_no",
  "pagenum",
  "page_num",
  "pagenumber",
  "page_number",
  "pageindex",
  "page_index",
  "currentpage",
  "current_page",
  "strana",
  "stranka",
  "pagina",
  "seite",
  "pagenr",
  "page_nr",
  "pgn",
  "_pgn",
]);
const PAGE_PARAMETER_PATTERN = /^pagen_\d+$/;
const OFFSET_PARAMETERS = new Set([
  "start",
  "offset",
  "limitstart",
  "skip",
  "from",
]);
const SIZE_PARAMETERS = new Set([
  "limit",
  "per_page",
  "perpage",
  "pagesize",
  "page_size",
  "size",
  "count",
  "rows",
  "ipp",
]);
const PAGE_SEGMENT_WORDS = new Set([
  "page",
  "seite",
  "strana",
  "stranka",
  "pagina",
  "strona",
]);
const PAGE_SEGMENT =
  /^(page|seite|strana|stranka|pagina|strona)([-_]?)(\d{1,9})(\.html?|\.php)?$/i;

const ARROWS = {
  ">": [1, false],
  "›": [1, false],
  "→": [1, false],
  "▶": [1, false],
  "►": [1, false],
  "▸": [1, false],
  "❯": [1, false],
  "»": [1, true],
  ">>": [1, true],
  "››": [1, true],
  "<": [-1, false],
  "‹": [-1, false],
  "←": [-1, false],
  "◀": [-1, false],
  "◄": [-1, false],
  "◂": [-1, false],
  "❮": [-1, false],
  "«": [-1, true],
  "<<": [-1, true],
  "‹‹": [-1, true],
};

const REPLAY_VOLATILE_ATTRS = new Set([
  "id",
  "class",
  "style",
  "role",
  "tabindex",
  "draggable",
  "spellcheck",
  "translate",
  "dir",
  "lang",
  "contenteditable",
  "inert",
  "hidden",
  "disabled",
  "download",
  "href",
  "xlink:href",
  "data-href",
  "data-url",
  "data-mmb-href",
  "aria-selected",
  "aria-current",
  "aria-busy",
  "aria-hidden",
  "aria-live",
  "aria-atomic",
  "aria-relevant",
  "aria-describedby",
  "aria-details",
  "aria-errormessage",
  "aria-flowto",
  "aria-owns",
  "aria-controls",
  "aria-activedescendant",
  "aria-posinset",
  "aria-setsize",
  "data-ved",
  "data-hveid",
  "data-ei",
  "data-iml",
  "data-atf",
  "data-state",
  "data-open",
  "data-closed",
  "data-active",
  "data-selected",
  "data-focused",
  "data-focus",
  "data-hover",
  "data-hovered",
  "data-pressed",
  "data-highlighted",
  "data-nonce",
  "data-timestamp",
  "data-ts",
]);

const REPLAY_VOLATILE_PREFIXES = [
  "on",
  "data-csa-",
  "data-tracking",
  "data-analytics",
  "data-focus-",
  "data-hover-",
  "data-active-",
  "data-csrf",
  "data-token",
  "data-session",
  "data-sentry-",
  "data-dd-",
  "data-gtm-",
  "data-ga-",
];

const REPLAY_IDENTITY_TOKEN =
  /(?:^|[-_])(?:id|identifier|ogid|testid|test|qa|cy|key|slug|route|path|account|email|user|uid|item|entity|node|target|index|value|code|ref|handle|name|type)(?:$|[-_])/i;

const REPLAY_LANDMARK_TAGS = new Set([
  "nav",
  "main",
  "header",
  "footer",
  "aside",
  "dialog",
  "form",
  "section",
  "article",
]);

const REPLAY_LANDMARK_ROLES = new Set([
  "navigation",
  "main",
  "banner",
  "contentinfo",
  "complementary",
  "dialog",
  "alertdialog",
  "region",
  "search",
  "menu",
  "menubar",
  "listbox",
  "list",
  "grid",
  "table",
  "tablist",
]);

function resolveContext(ctx, fallbackNode = null) {
  const doc = ctx?.document || fallbackNode?.ownerDocument || null;
  const win = ctx?.window || doc?.defaultView || null;
  return { doc, win };
}

export function getShadowRoot(node) {
  if (!node) {
    return null;
  }
  try {
    if ("openOrClosedShadowRoot" in node && node.openOrClosedShadowRoot) {
      return node.openOrClosedShadowRoot;
    }
  } catch {}
  try {
    return node.shadowRoot || null;
  } catch {
    return null;
  }
}

export function eventPath(event) {
  if (!event) {
    return [];
  }
  // Prefer Gecko's privileged composedTarget + flattenedTreeParentNode so we
  // pierce closed Shadow DOM identically to BrowserUtils.hrefAndLinkNodeForClickEvent.
  if (event.composedTarget) {
    const path = [];
    const seen = new Set();
    let node = event.composedTarget;
    while (node && !seen.has(node)) {
      seen.add(node);
      path.push(node);
      let next = null;
      try {
        next = node.flattenedTreeParentNode || null;
      } catch {}
      if (!next) {
        const root =
          typeof node.getRootNode === "function" ? node.getRootNode() : null;
        next = node.assignedSlot || node.parentNode || root?.host || null;
      }
      node = next;
    }
    if (path.length) {
      return path;
    }
  }

  if (typeof event.composedPath === "function") {
    const path = event.composedPath();
    if (Array.isArray(path) && path.length) {
      return path;
    }
  }

  const path = [];
  const seen = new Set();
  let node = event.target || null;
  while (node && !seen.has(node)) {
    seen.add(node);
    path.push(node);
    const root =
      typeof node.getRootNode === "function" ? node.getRootNode() : null;
    node = node.assignedSlot || node.parentNode || root?.host || null;
  }
  return path;
}

export function attribute(node, name) {
  if (!node || typeof node.getAttribute !== "function") {
    return null;
  }
  const value = node.getAttribute(name);
  return typeof value === "string" ? value : null;
}

export function localName(node) {
  return String(node?.localName || node?.tagName || "").toLowerCase();
}

export function isNativeLink(node) {
  if (!node) {
    return false;
  }
  const name = localName(node);
  return (
    (node.namespaceURI === HTML_NS && (name === "a" || name === "area")) ||
    (node.namespaceURI === SVG_NS && name === "a")
  );
}

export function isResource(node) {
  if (!node) {
    return false;
  }
  const name = localName(node);
  return (
    (node.namespaceURI === SVG_NS && SVG_RESOURCE_NAMES.has(name)) ||
    (node.namespaceURI === HTML_NS &&
      (name === "base" || name === "link" || name === "script"))
  );
}

export function linkHref(node) {
  return (
    attribute(node, "href") ??
    (node?.namespaceURI === SVG_NS
      ? (node.getAttributeNS?.(XLINK_NS, "href") ??
        attribute(node, "xlink:href"))
      : null)
  );
}

export function words(value) {
  if (!value) {
    return [];
  }
  return value
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

export function plainAddress(raw) {
  const text = raw.trim();
  if (!OBFUSCATED_ADDRESS.test(text)) {
    return raw;
  }
  const alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let bits = 0;
  let count = 0;
  let out = "";
  for (const char of text
    .replace(/=+$/, "")
    .replace(/-/g, "+")
    .replace(/_/g, "/")) {
    bits = (bits << 6) | alphabet.indexOf(char);
    count += 6;
    if (count >= 8) {
      count -= 8;
      out += String.fromCharCode((bits >> count) & 255);
    }
  }
  return /^https?:\/\/[\x21-\x7e]+$/.test(out) ? out : raw;
}

export function isNonRouteHashPlaceholder(raw) {
  if (typeof raw !== "string") {
    return false;
  }
  const trimmed = raw.trim();
  if (!trimmed.startsWith("#")) {
    return false;
  }
  // Allow explicit SPA hash routes like "#/", "#!/", "#/inbox", "#!/messages/42".
  if (/^#!?\/(?:$|\S)/.test(trimmed)) {
    return false;
  }
  return true;
}

function hasUsableNativeHref(node) {
  const raw = linkHref(node);
  return (
    raw !== null && Boolean(raw.trim()) && !isNonRouteHashPlaceholder(raw)
  );
}

export function resolveHref(node, raw, ctx = null) {
  if (
    typeof raw !== "string" ||
    !raw.trim() ||
    isNonRouteHashPlaceholder(raw)
  ) {
    return null;
  }
  const { doc, win } = resolveContext(ctx, node);
  try {
    const base =
      node?.baseURI ||
      node?.ownerDocument?.baseURI ||
      doc?.baseURI ||
      win?.location?.href ||
      doc?.location?.href;
    const url = new URL(raw, base);
    if (url.protocol === "http:" || url.protocol === "https:") {
      return url.href;
    }
    const page = node?.ownerDocument?.location || doc?.location || win?.location;
    if (url.protocol === "file:" && page?.protocol === "file:") {
      return url.href;
    }
    if (
      url.protocol === "blob:" &&
      url.origin !== "null" &&
      url.origin === page?.origin
    ) {
      return url.href;
    }
    return null;
  } catch {
    return null;
  }
}

export function literalNavigation(code) {
  if (!code) {
    return null;
  }
  const patterns = [
    /^(?:window\.|self\.|document\.)?location(?:\.href)?\s*=\s*(?:"([^"\\\r\n]*)"|'([^'\\\r\n]*)')\s*;?\s*(?:return\s+false\s*;?)?$/,
    /^(?:window\.|self\.|document\.)?location\.(?:assign|replace)\(\s*(?:"([^"\\\r\n]*)"|'([^'\\\r\n]*)')\s*\)\s*;?\s*(?:return\s+false\s*;?)?$/,
    /^(?:window\.)?open\(\s*(?:"([^"\\\r\n]*)"|'([^'\\\r\n]*)')\s*(?:,\s*(?:"(?:_blank|_self)"|'(?:_blank|_self)'))?\s*\)\s*;?\s*(?:return\s+false\s*;?)?$/,
  ];
  const trimmed = code.trim();
  for (const pattern of patterns) {
    const match = pattern.exec(trimmed);
    if (match) {
      return match[1] ?? match[2];
    }
  }
  return null;
}

export function declaresOwnPage(node, ctx = null) {
  if (isNativeLink(node)) {
    return false;
  }
  const { doc, win } = resolveContext(ctx, node);
  const declared = [
    isResource(node) ? null : linkHref(node),
    attribute(node, "data-href"),
    attribute(node, "role") === "link" ? attribute(node, "data-url") : null,
  ];
  const here = [];
  const locHref = win?.location?.href || doc?.location?.href;
  if (locHref) {
    here.push(locHref);
  }
  const canonical =
    typeof doc?.querySelector === "function"
      ? doc.querySelector('link[rel~="canonical" i][href]')?.href
      : null;
  if (canonical) {
    here.push(canonical);
  }
  const bare = value => value.split("#")[0];
  return declared.some(raw => {
    const plain = raw === null ? null : plainAddress(raw);
    if (plain === null || plain.includes("#")) {
      return false;
    }
    const href = resolveHref(node, plain, ctx);
    return !!href && here.some(address => bare(address) === href);
  });
}

export function hasNonNavigationAction(
  node,
  declaredNavigation = false,
  ctx = null
) {
  const blockedAttrs = [
    "data-copy-link",
    "data-clipboard-text",
    "data-clipboard-target",
    "data-clipboard-action",
    "aria-pressed",
    "aria-checked",
    ...(declaredNavigation ? [] : ["aria-expanded"]),
  ];
  if (blockedAttrs.some(name => attribute(node, name) !== null)) {
    return true;
  }
  const popup = attribute(node, "aria-haspopup");
  if (popup !== null && popup.toLowerCase() !== "false") {
    return true;
  }
  const action = words(attribute(node, "data-action")).join("-");
  if (["copy", "copy-link", "like", "recommend"].includes(action)) {
    return true;
  }
  const classes = (attribute(node, "class") || "").split(/\s+/);
  if (
    attribute(node, "data-href") !== null &&
    classes.some(value =>
      /(?:^|[-_])(?:like|comments|share|share-button|iframe[-_]widget)$/.test(
        value
      )
    )
  ) {
    return true;
  }
  return !declaredNavigation && declaresOwnPage(node, ctx);
}

export function resolveNativeAnchor(node, ctx = null) {
  if (!isNativeLink(node) || isResource(node)) {
    return null;
  }
  const raw = linkHref(node);
  if (raw === null) {
    return null;
  }
  const href = resolveHref(node, raw, ctx);
  return href ? { element: node, href, native: true } : null;
}

export function extractExplicitAttrUrl(node, ctx = null, options = {}) {
  if (options.declaredTargets === false) {
    return null;
  }
  const declaredNavigation = attribute(node, "data-mmb-href");
  if (declaredNavigation !== null) {
    if (isResource(node) || hasNonNavigationAction(node, true, ctx)) {
      return null;
    }
    const destination = resolveHref(node, declaredNavigation, ctx);
    return destination && /^https?:/.test(destination)
      ? { element: node, href: destination, native: false }
      : null;
  }
  if (hasNonNavigationAction(node, false, ctx)) {
    return null;
  }
  if (!isNativeLink(node) && !isResource(node)) {
    const raw = linkHref(node);
    const href =
      raw === null ? null : resolveHref(node, plainAddress(raw), ctx);
    if (href) {
      return { element: node, href, native: false };
    }
  }
  const declared = [
    attribute(node, "data-href"),
    attribute(node, "role") === "link" ? attribute(node, "data-url") : null,
    literalNavigation(attribute(node, "onclick")),
  ];
  for (const value of declared) {
    if (value === null) {
      continue;
    }
    const resolved = resolveHref(node, plainAddress(value), ctx);
    if (resolved) {
      return { element: node, href: resolved, native: false };
    }
  }
  return null;
}

export function directTarget(node, ctx = null, options = {}) {
  return (
    resolveNativeAnchor(node, ctx) ||
    extractExplicitAttrUrl(node, ctx, options)
  );
}

export function parentElementOrHost(node) {
  if (!node) {
    return null;
  }
  if (node.parentElement) {
    return node.parentElement;
  }
  const parent = node.parentNode;
  if (!parent) {
    try {
      const flat = node.flattenedTreeParentNode;
      if (flat && typeof flat.getAttribute === "function") {
        return flat;
      }
    } catch {}
    return null;
  }
  if (typeof parent.getAttribute === "function") {
    return parent;
  }
  return parent.host && typeof parent.host.getAttribute === "function"
    ? parent.host
    : null;
}

function childLinkIsUsable(child, wrapper) {
  if (attribute(child, "download") !== null) {
    return false;
  }
  const seen = new Set();
  for (
    let node = child;
    node && node !== wrapper && !seen.has(node);
    node = parentElementOrHost(node)
  ) {
    seen.add(node);
    if (
      attribute(node, "inert") !== null ||
      attribute(node, "disabled") !== null ||
      attribute(node, "aria-disabled") === "true" ||
      node.matches?.(":disabled") ||
      node.isContentEditable
    ) {
      return false;
    }
    if (
      node !== child &&
      (CONTROL_NAMES.has(localName(node)) ||
        CONTROL_ROLES.has(attribute(node, "role") || "") ||
        attribute(node, "aria-haspopup") !== null)
    ) {
      return false;
    }
  }
  return true;
}

function collectDescendantNativeLinks(node, predicate, maxLinks = MAX_CHILD_LINKS) {
  const results = [];
  const seenLinks = new Set();
  const seenRoots = new Set();
  let shadowNodesVisited = 0;

  function scanRoot(root, depth) {
    if (!root || seenRoots.has(root) || depth > REPLAY_MAX_SHADOW_DEPTH) {
      return false;
    }
    seenRoots.add(root);
    if (typeof root.querySelectorAll !== "function") {
      return false;
    }
    for (const child of Array.from(root.querySelectorAll("a, area"))) {
      if (isNativeLink(child) && predicate(child) && !seenLinks.has(child)) {
        seenLinks.add(child);
        results.push(child);
        if (results.length > maxLinks) {
          return true;
        }
      }
    }
    if (shadowNodesVisited < MAX_SHADOW_SCAN_NODES) {
      const descendants = Array.from(root.querySelectorAll("*"));
      for (const el of descendants) {
        if (++shadowNodesVisited > MAX_SHADOW_SCAN_NODES) {
          break;
        }
        const shadow = getShadowRoot(el);
        if (shadow && scanRoot(shadow, depth + 1)) {
          return true;
        }
      }
    }
    return false;
  }

  const ownShadow = getShadowRoot(node);
  if (ownShadow && scanRoot(ownShadow, 1)) {
    return null;
  }
  if (scanRoot(node, 0)) {
    return null;
  }
  return results;
}

export function eligibleNodes(event, ctx = null) {
  const path = eventPath(event);
  const nodes = path.filter(node => typeof node?.getAttribute === "function");
  const { doc } = resolveContext(ctx, nodes[0] || event?.composedTarget || event?.target);
  if (doc?.designMode === "on") {
    return null;
  }
  if (
    nodes.some(
      node =>
        attribute(node, "inert") !== null ||
        attribute(node, "disabled") !== null ||
        attribute(node, "aria-disabled") === "true" ||
        node.matches?.(":disabled")
    )
  ) {
    return null;
  }
  if (nodes[0]?.isContentEditable) {
    return null;
  }
  for (const node of nodes) {
    const editable = attribute(node, "contenteditable")?.toLowerCase();
    if (editable === "false") {
      break;
    }
    if (
      editable === "" ||
      editable === "true" ||
      editable === "plaintext-only"
    ) {
      return null;
    }
  }
  return nodes;
}

export function uniqueChildDestination(node, ctx = null) {
  if (!node?.querySelectorAll && !getShadowRoot(node)) {
    return null;
  }
  const links = collectDescendantNativeLinks(
    node,
    child => hasUsableNativeHref(child),
    MAX_CHILD_LINKS
  );
  if (!links || !links.length) {
    return null;
  }
  let destination = null;
  for (const link of links) {
    if (!childLinkIsUsable(link, node)) {
      return null;
    }
    const target = directTarget(link, ctx);
    if (!target || (destination !== null && destination !== target.href)) {
      return null;
    }
    destination = target.href;
  }
  return destination;
}

function isPageStepCarrier(node) {
  const name = localName(node);
  const focus = attribute(node, "tabindex");
  return (
    name === "button" ||
    (name === "input" && attribute(node, "type")?.toLowerCase() === "button") ||
    attribute(node, "role")?.toLowerCase() === "button" ||
    isNativeLink(node) ||
    (focus !== null && focus.trim() !== "-1")
  );
}

function namesPagination(node) {
  if (
    (attribute(node, "class") || "")
      .split(/\s+/)
      .some(name => name.toLowerCase() === "pages")
  ) {
    return true;
  }
  return PAGE_STEP_CONTAINER_ATTRIBUTES.some(name => {
    const found = words(attribute(node, name));
    return found.some(
      (word, i) =>
        PAGINATION_WORDS.has(word) ||
        ((word === "page" || word === "pages") &&
          (PAGE_GROUP_WORDS.has(found[i + 1]) ||
            PAGE_GROUP_WORDS.has(found[i - 1])))
    );
  });
}

function paginationGroup(node, nodes) {
  const index = nodes.indexOf(node);
  return (
    nodes
      .slice(index + 1, index + 1 + PAGE_STEP_CONTAINER_DEPTH)
      .find(namesPagination) || null
  );
}

function arrowOf(text) {
  if (typeof text !== "string" || text.length > 12) {
    return null;
  }
  const glyph = text.replace(/[\s\uFE0E\uFE0F]+/g, "");
  return Object.hasOwn(ARROWS, glyph) ? ARROWS[glyph] : null;
}

function arrowStep(text, group) {
  const arrow = arrowOf(text);
  if (!arrow) {
    return null;
  }
  if (arrow[1] && group.querySelectorAll) {
    for (const peer of Array.from(
      group.querySelectorAll('a,button,[role="button"],span,li')
    ).slice(0, 200)) {
      const other = arrowOf(peer.textContent);
      if (other && !other[1] && other[0] === arrow[0]) {
        return null;
      }
    }
  }
  return arrow[0];
}

export function pageStepDirection(node, nodes) {
  const rel = words(attribute(node, "rel"));
  const related =
    (rel.includes("next") ? 1 : 0) -
    (rel.includes("prev") || rel.includes("previous") ? 1 : 0);
  if (related) {
    return related;
  }
  const text = typeof node.textContent === "string" ? node.textContent.trim() : "";
  const group = paginationGroup(node, nodes);

  const read = (values, spoken) => {
    let next = false;
    let previous = false;
    for (const value of values) {
      const found = words(value);
      const paged = found.some(word => PAGE_WORDS.has(word));
      if (!group && !paged) {
        continue;
      }
      if (!paged && spoken && found.some(word => OTHER_UNIT_WORDS.has(word))) {
        if (
          found.some(
            word => PAGE_STEP_NEXT.has(word) || PAGE_STEP_PREVIOUS.has(word)
          )
        ) {
          return null;
        }
        continue;
      }
      if (found.some(word => PAGE_STEP_NEXT.has(word))) {
        next = true;
      }
      if (found.some(word => PAGE_STEP_PREVIOUS.has(word))) {
        previous = true;
      }
    }
    return next === previous ? 0 : next ? 1 : -1;
  };

  const spokenOf = source =>
    PAGE_STEP_SPOKEN_ATTRIBUTES.map(name => attribute(source, name));
  const namedOf = source =>
    PAGE_STEP_NAME_ATTRIBUTES.map(name => attribute(source, name));
  const own = spokenOf(node);
  if (localName(node) === "input") {
    own.push(attribute(node, "value"));
  }
  if (text.length <= PAGE_STEP_TEXT_MAX) {
    own.push(text);
  }
  const wrapper = nodes[nodes.indexOf(node) + 1];
  const sources = [node, ...(wrapper?.children?.length === 1 ? [wrapper] : [])];
  const numbered = /^\d{1,6}$/.test(text);
  for (const source of sources) {
    const said = read(source === node ? own : spokenOf(source), true);
    const named = numbered ? 0 : read(namedOf(source), false);
    if (said === null || (said && named && said !== named)) {
      return null;
    }
    if (said || named) {
      return said || named;
    }
  }
  return group ? arrowStep(text, group) : null;
}

export function pagePosition(ctx = null) {
  const { doc, win } = resolveContext(ctx);
  const rawHref = win?.location?.href || doc?.location?.href;
  if (!rawHref) {
    return null;
  }
  let url;
  try {
    url = new URL(rawHref);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return null;
  }
  const parts = url.search.slice(1).split("&");
  const segments = url.pathname.split("/");
  const address = () =>
    url.origin +
    segments.join("/") +
    (url.search ? "?" + parts.join("&") : "") +
    url.hash;
  const pages = [];
  const offsets = [];
  const sizes = [];
  const others = [];
  for (let i = 0; i < parts.length; i++) {
    const eq = parts[i].indexOf("=");
    if (eq < 1) {
      continue;
    }
    let key;
    try {
      key = decodeURIComponent(parts[i].slice(0, eq)).toLowerCase();
    } catch {
      continue;
    }
    const slot = {
      raw: parts[i].slice(eq + 1),
      write: text => {
        parts[i] = parts[i].slice(0, eq + 1) + text;
      },
    };
    if (PAGE_PARAMETERS.has(key) || PAGE_PARAMETER_PATTERN.test(key)) {
      pages.push(slot);
    } else if (OFFSET_PARAMETERS.has(key)) {
      offsets.push(slot);
    } else if (SIZE_PARAMETERS.has(key)) {
      sizes.push(slot);
    } else {
      others.push(slot.raw);
    }
  }
  for (let i = 1; i < segments.length; i++) {
    const whole = PAGE_SEGMENT.exec(segments[i]);
    if (whole) {
      pages.push({
        raw: whole[3],
        write: text => {
          segments[i] = whole[1] + whole[2] + text + (whole[4] || "");
        },
      });
    } else if (
      PAGE_SEGMENT_WORDS.has(segments[i].toLowerCase()) &&
      /^\d{1,9}$/.test(segments[i + 1] || "")
    ) {
      pages.push({
        raw: segments[i + 1],
        write: text => {
          segments[i + 1] = text;
        },
      });
    }
  }
  const whole = slot => /^\d{1,9}$/.test(slot.raw);
  if (pages.length > 1) {
    return null;
  }
  if (pages.length === 1) {
    const slot = pages[0];
    return whole(slot)
      ? {
          value: Number(slot.raw),
          size: 1,
          write: value => {
            slot.write(String(value));
            return address();
          },
        }
      : null;
  }
  if (
    offsets.length !== 1 ||
    sizes.length !== 1 ||
    !whole(offsets[0]) ||
    !whole(sizes[0])
  ) {
    return null;
  }
  const offset = offsets[0];
  const size = Number(sizes[0].raw);
  if (size < 1 || Number(offset.raw) % size !== 0) {
    return null;
  }
  if (Number(offset.raw) > 0 && others.some(raw => raw === offset.raw)) {
    return null;
  }
  return {
    value: Number(offset.raw),
    size,
    write: value => {
      offset.write(String(value));
      return address();
    },
  };
}

function steppedLocation(step, ctx = null) {
  const position = pagePosition(ctx);
  if (!position) {
    return null;
  }
  const value = position.value + step * position.size;
  return value < 0 ? null : position.write(value);
}

function declaredPageNumber(node) {
  const text = typeof node.textContent === "string" ? node.textContent.trim() : "";
  if (/^\d{1,6}$/.test(text)) {
    return Number(text);
  }
  const worded = text
    ? [text.length <= PAGE_STEP_TEXT_MAX ? text : null]
    : ["aria-label", "title"].map(name => attribute(node, name));
  for (const value of worded) {
    const found = words(value);
    const numbers = found.filter(word => /^\d{1,6}$/.test(word));
    if (
      numbers.length === 1 &&
      found.some(word => PAGE_WORDS.has(word)) &&
      !found.some(
        word => PAGE_STEP_NEXT.has(word) || PAGE_STEP_PREVIOUS.has(word)
      )
    ) {
      return Number(numbers[0]);
    }
  }
  return null;
}

function isMarkedCurrent(node) {
  const current = attribute(node, "aria-current");
  return (
    (current !== null && current.toLowerCase() !== "false") ||
    words(attribute(node, "class")).some(word => CURRENT_WORDS.has(word))
  );
}

function numberedLocation(node, nodes, ctx = null) {
  const index = nodes.indexOf(node);
  const groups = nodes
    .slice(index + 1, index + 1 + PAGE_STEP_CONTAINER_DEPTH)
    .filter(namesPagination);
  if (!groups.length || isMarkedCurrent(node)) {
    return null;
  }
  for (const inner of nodes.slice(index, nodes.indexOf(groups[0]))) {
    const popup = attribute(inner, "aria-haspopup");
    if (
      PICKER_NAMES.has(localName(inner)) ||
      PICKER_ROLES.has(attribute(inner, "role")?.toLowerCase() || "") ||
      (popup !== null && popup.toLowerCase() !== "false") ||
      attribute(inner, "aria-expanded") !== null
    ) {
      return null;
    }
  }
  const number = declaredPageNumber(node);
  if (number === null) {
    return null;
  }
  const marked = new Set();
  for (const group of groups) {
    if (!group.querySelectorAll) {
      continue;
    }
    for (const item of Array.from(
      group.querySelectorAll("[aria-current],[class]")
    ).slice(0, 400)) {
      if (!isMarkedCurrent(item)) {
        continue;
      }
      const current = declaredPageNumber(item);
      if (current !== null) {
        marked.add(current);
      }
    }
    if (marked.size) {
      break;
    }
  }
  const position = pagePosition(ctx);
  if (marked.size !== 1 || !position) {
    return null;
  }
  const current = Array.from(marked)[0];
  const base = position.value / position.size - current;
  if (number === current || (base !== 0 && base !== -1)) {
    return null;
  }
  const value = (number + base) * position.size;
  return value < 0 ? null : position.write(value);
}

export function pageStepTarget(node, nodes, ctx = null, options = {}) {
  if (options.pagination === false || !isPageStepCarrier(node)) {
    return null;
  }
  let href = numberedLocation(node, nodes, ctx);
  if (!href) {
    const step = pageStepDirection(node, nodes);
    href = step ? steppedLocation(step, ctx) : null;
  }
  return href ? { element: node, href, native: false } : null;
}

export function isUnsteppablePageControl(event, ctx = null, options = {}) {
  if (options.pagination === false) {
    return false;
  }
  const nodes = eligibleNodes(event, ctx);
  const control = nodes?.find(isPageStepCarrier);
  return Boolean(
    nodes &&
      control &&
      !hasNonNavigationAction(control, false, ctx) &&
      !directTarget(control, ctx, options) &&
      pageStepDirection(control, nodes)
  );
}

export function normalizeText(value, maxLen = REPLAY_MAX_TEXT) {
  if (typeof value !== "string") {
    return "";
  }
  return value.replace(/\s+/g, " ").trim().slice(0, maxLen);
}

export function isTopHttpDocument(ctx = null) {
  const { doc, win } = resolveContext(ctx);
  const loc = win?.location || doc?.location;
  const protocol = loc?.protocol;
  if (protocol !== "http:" && protocol !== "https:") {
    return false;
  }
  if (win) {
    try {
      return !win.top || win.top === win;
    } catch {
      return false;
    }
  }
  return true;
}

export function cleanCurrentHttpUrl(ctx = null) {
  if (!isTopHttpDocument(ctx)) {
    return null;
  }
  const { doc, win } = resolveContext(ctx);
  const rawHref = win?.location?.href || doc?.location?.href;
  if (!rawHref) {
    return null;
  }
  try {
    const url = new URL(rawHref);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }
    return url.origin + url.pathname + url.search + url.hash;
  } catch {
    return null;
  }
}

export function isNodeActionable(node) {
  let cur = node;
  const seen = new Set();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    if (
      attribute(cur, "inert") !== null ||
      attribute(cur, "disabled") !== null ||
      attribute(cur, "aria-disabled") === "true" ||
      cur.matches?.(":disabled")
    ) {
      return false;
    }
    cur = parentElementOrHost(cur);
  }
  if (node?.isContentEditable) {
    return false;
  }
  cur = node;
  seen.clear();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const editable = attribute(cur, "contenteditable")?.toLowerCase();
    if (editable === "false") {
      break;
    }
    if (
      editable === "" ||
      editable === "true" ||
      editable === "plaintext-only"
    ) {
      return false;
    }
    cur = parentElementOrHost(cur);
  }
  return true;
}

export function isElementVisible(node, ctx = null) {
  if (!node || node.isConnected === false) {
    return false;
  }
  const { win } = resolveContext(ctx, node);
  let cur = node;
  const seen = new Set();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    if (
      attribute(cur, "hidden") !== null ||
      attribute(cur, "aria-hidden")?.toLowerCase() === "true"
    ) {
      return false;
    }
    if (
      typeof win?.getComputedStyle === "function" &&
      typeof cur.nodeType === "number"
    ) {
      try {
        const style = win.getComputedStyle(cur);
        if (
          style.display === "none" ||
          style.visibility === "hidden" ||
          style.visibility === "collapse"
        ) {
          return false;
        }
      } catch {}
    }
    cur = parentElementOrHost(cur);
  }
  return true;
}

function hasNativeChildLinks(node) {
  if (!node?.querySelectorAll && !getShadowRoot(node)) {
    return false;
  }
  const links = collectDescendantNativeLinks(
    node,
    child => hasUsableNativeHref(child) || attribute(child, "download") !== null,
    1
  );
  // Null indicates overflow (> 1 matching link), so native child links exist.
  return links === null || links.length > 0;
}

export function isReplayRoleLink(node, ctx = null) {
  if (attribute(node, "role")?.toLowerCase() !== "link") {
    return false;
  }
  if (isResource(node) || attribute(node, "download") !== null) {
    return false;
  }
  if (
    linkHref(node) !== null ||
    attribute(node, "data-href") !== null ||
    attribute(node, "data-url") !== null ||
    attribute(node, "data-mmb-href") !== null
  ) {
    return false;
  }
  if (literalNavigation(attribute(node, "onclick")) !== null) {
    return false;
  }
  if (
    hasNonNavigationAction(node, false, ctx) ||
    !isNodeActionable(node) ||
    hasNativeChildLinks(node)
  ) {
    return false;
  }
  return true;
}

function extractAccessibleLabel(node, root, doc) {
  const aria = normalizeText(attribute(node, "aria-label"));
  if (aria) {
    return aria;
  }
  const labelledBy = attribute(node, "aria-labelledby");
  if (labelledBy) {
    const parts = [];
    for (const token of labelledBy.trim().split(/\s+/)) {
      if (!token) {
        continue;
      }
      const ref =
        root?.getElementById?.(token) || doc?.getElementById?.(token) || null;
      const text = normalizeText(ref?.textContent);
      if (text) {
        parts.push(text);
      }
    }
    if (parts.length) {
      return normalizeText(parts.join(" "));
    }
  }
  return normalizeText(attribute(node, "title"));
}

function extractStableAttrs(node) {
  const attrs = [];
  const rawList = node?.attributes ? Array.from(node.attributes) : [];
  for (const entry of rawList) {
    if (
      !entry ||
      typeof entry.name !== "string" ||
      typeof entry.value !== "string"
    ) {
      continue;
    }
    const name = entry.name.toLowerCase();
    if (!name || name.length > 64 || REPLAY_VOLATILE_ATTRS.has(name)) {
      continue;
    }
    if (REPLAY_VOLATILE_PREFIXES.some(prefix => name.startsWith(prefix))) {
      continue;
    }
    const value = entry.value.trim();
    if (!value || value.length > REPLAY_MAX_ATTR_VALUE) {
      continue;
    }
    attrs.push([name, value]);
  }
  attrs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const bounded = attrs.slice(0, REPLAY_MAX_ATTRS);
  const identityAttrs = bounded.filter(
    ([name]) =>
      name === "name" ||
      name === "itemprop" ||
      name === "jsname" ||
      (name.startsWith("data-") && REPLAY_IDENTITY_TOKEN.test(name))
  );
  return { attrs: bounded, identityAttrs };
}

function extractLandmark(node, root, doc) {
  let cur =
    node.parentElement ||
    (node.parentNode && typeof node.parentNode.getAttribute === "function"
      ? node.parentNode
      : null);
  const seen = new Set();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const tag = localName(cur);
    const role = (attribute(cur, "role") || "").trim().toLowerCase();
    if (
      REPLAY_LANDMARK_TAGS.has(tag) ||
      (role && REPLAY_LANDMARK_ROLES.has(role))
    ) {
      return {
        tag,
        role,
        id: (attribute(cur, "id") || "").trim().slice(0, 100),
        label: extractAccessibleLabel(cur, root, doc),
      };
    }
    cur =
      cur.parentElement ||
      (cur.parentNode && typeof cur.parentNode.getAttribute === "function"
        ? cur.parentNode
        : null);
  }
  return null;
}

function extractShadowPath(node, doc) {
  const immediateRoot =
    typeof node.getRootNode === "function" ? node.getRootNode() : doc;
  if (!immediateRoot || typeof immediateRoot.querySelectorAll !== "function") {
    return null;
  }
  const steps = [];
  let root = immediateRoot;
  const seen = new Set();
  while (root && root !== doc && !seen.has(root)) {
    seen.add(root);
    const host = root.host;
    if (
      !host ||
      getShadowRoot(host) !== root ||
      steps.length >= REPLAY_MAX_SHADOW_DEPTH
    ) {
      return null;
    }
    const { attrs } = extractStableAttrs(host);
    steps.push({
      tag: localName(host),
      id: (attribute(host, "id") || "").trim().slice(0, 100),
      attrs,
    });
    root = typeof host.getRootNode === "function" ? host.getRootNode() : doc;
  }
  if (root !== doc) {
    return null;
  }
  steps.reverse();
  return { root: immediateRoot, shadowPath: steps };
}

function attrsMatchAll(node, expected) {
  for (const [name, value] of expected) {
    const actual = attribute(node, name);
    if (actual === null || actual.trim() !== value) {
      return false;
    }
  }
  return true;
}

function attrsEqual(actual, expected) {
  if (actual.length !== expected.length) {
    return false;
  }
  for (let i = 0; i < actual.length; i++) {
    if (actual[i][0] !== expected[i][0] || actual[i][1] !== expected[i][1]) {
      return false;
    }
  }
  return true;
}

function landmarkMatches(actual, expected, strictId) {
  if (!expected) {
    return true;
  }
  if (!actual) {
    return false;
  }
  if (
    actual.tag !== expected.tag ||
    actual.role !== expected.role ||
    actual.label !== expected.label
  ) {
    return false;
  }
  if (strictId && expected.id && actual.id !== expected.id) {
    return false;
  }
  return true;
}

export function resolveShadowRoot(shadowPath, doc) {
  let root = doc;
  for (const step of shadowPath || []) {
    if (!root || typeof root.querySelectorAll !== "function") {
      return { status: "none" };
    }
    const hosts = Array.from(root.querySelectorAll(step.tag))
      .slice(0, REPLAY_MAX_CANDIDATES)
      .filter(host => {
        const shadow = getShadowRoot(host);
        if (!shadow) {
          return false;
        }
        const hostId = (attribute(host, "id") || "").trim();
        if (step.id && hostId !== step.id) {
          return false;
        }
        return attrsMatchAll(host, step.attrs);
      });
    if (!hosts.length) {
      return { status: "none" };
    }
    if (hosts.length > 1) {
      return { status: "ambiguous" };
    }
    root = getShadowRoot(hosts[0]);
  }
  return { status: "unique", root };
}

function collectReplayCandidates(root, tag, ctx) {
  if (!root || typeof root.querySelectorAll !== "function") {
    return [];
  }
  const list = Array.from(root.querySelectorAll('[role="link" i]')).slice(
    0,
    REPLAY_MAX_CANDIDATES
  );
  return list.filter(
    el =>
      localName(el) === tag &&
      isReplayRoleLink(el, ctx) &&
      isElementVisible(el, ctx)
  );
}

function filterReplayCandidates(candidates, root, doc, fp, tier) {
  return candidates.filter(candidate => {
    if (extractAccessibleLabel(candidate, root, doc) !== fp.label) {
      return false;
    }
    if (normalizeText(candidate.textContent) !== fp.text) {
      return false;
    }
    if (
      !landmarkMatches(
        extractLandmark(candidate, root, doc),
        fp.landmark,
        tier === "exact"
      )
    ) {
      return false;
    }
    if (tier === "exact") {
      const candidateId = (attribute(candidate, "id") || "").trim();
      if (fp.id !== candidateId) {
        return false;
      }
      if (!attrsEqual(extractStableAttrs(candidate).attrs, fp.attrs)) {
        return false;
      }
    } else if (tier === "identity") {
      if (!attrsMatchAll(candidate, fp.identityAttrs)) {
        return false;
      }
    }
    return true;
  });
}

export function buildReplayFingerprint(node, ctx = null) {
  const { doc } = resolveContext(ctx, node);
  if (!doc) {
    return null;
  }
  const shadow = extractShadowPath(node, doc);
  if (!shadow) {
    return null;
  }
  if (shadow.shadowPath.length) {
    const resolved = resolveShadowRoot(shadow.shadowPath, doc);
    if (resolved.status !== "unique" || resolved.root !== shadow.root) {
      return null;
    }
  }
  const tag = localName(node);
  const id = (attribute(node, "id") || "").trim().slice(0, 100);
  const label = extractAccessibleLabel(node, shadow.root, doc);
  const text = normalizeText(node.textContent);
  const { attrs, identityAttrs } = extractStableAttrs(node);
  if (!id && !label && !text && !attrs.length) {
    return null;
  }
  const landmark = extractLandmark(node, shadow.root, doc);
  const fp = {
    tag,
    id,
    label,
    text,
    attrs,
    identityAttrs,
    landmark,
    shadowPath: shadow.shadowPath,
    semanticUnique: false,
    identityAttrUnique: false,
  };
  const candidates = collectReplayCandidates(shadow.root, tag, ctx);
  const exact = filterReplayCandidates(candidates, shadow.root, doc, fp, "exact");
  if (exact.length !== 1 || exact[0] !== node) {
    return null;
  }
  if (identityAttrs.length) {
    const byIdentity = filterReplayCandidates(
      candidates,
      shadow.root,
      doc,
      fp,
      "identity"
    );
    fp.identityAttrUnique = byIdentity.length === 1 && byIdentity[0] === node;
  }
  if (label || text) {
    const bySemantic = filterReplayCandidates(
      candidates,
      shadow.root,
      doc,
      fp,
      "semantic"
    );
    fp.semanticUnique = bySemantic.length === 1 && bySemantic[0] === node;
  }
  return fp;
}

export function matchReplayFingerprint(fp, ctx = null) {
  const { doc } = resolveContext(ctx);
  if (!doc || !fp || typeof fp !== "object") {
    return { status: "none" };
  }
  const resolved = resolveShadowRoot(fp.shadowPath, doc);
  if (resolved.status !== "unique") {
    return { status: resolved.status };
  }
  const candidates = collectReplayCandidates(resolved.root, fp.tag, ctx);
  if (!candidates.length) {
    return { status: "none" };
  }
  const exact = filterReplayCandidates(
    candidates,
    resolved.root,
    doc,
    fp,
    "exact"
  );
  if (exact.length === 1) {
    return { status: "unique", element: exact[0] };
  }
  if (exact.length > 1) {
    return { status: "ambiguous" };
  }
  if (fp.identityAttrUnique && fp.identityAttrs?.length) {
    const byIdentity = filterReplayCandidates(
      candidates,
      resolved.root,
      doc,
      fp,
      "identity"
    );
    if (byIdentity.length === 1) {
      return { status: "unique", element: byIdentity[0] };
    }
    if (byIdentity.length > 1) {
      return { status: "ambiguous" };
    }
  }
  if (fp.semanticUnique && (fp.label || fp.text)) {
    const bySemantic = filterReplayCandidates(
      candidates,
      resolved.root,
      doc,
      fp,
      "semantic"
    );
    if (bySemantic.length === 1) {
      return { status: "unique", element: bySemantic[0] };
    }
    if (bySemantic.length > 1) {
      return { status: "ambiguous" };
    }
  }
  return { status: "none" };
}

export function roleLinkReplayTarget(nodes, ctx = null, options = {}) {
  if (options.roleLinkReplay === false) {
    return null;
  }
  const href = cleanCurrentHttpUrl(ctx);
  if (!href) {
    return null;
  }
  for (const node of nodes) {
    const name = localName(node);
    const role = attribute(node, "role")?.toLowerCase();
    if (
      name === "textarea" ||
      name === "select" ||
      name === "option" ||
      (name === "input" && attribute(node, "type")?.toLowerCase() !== "button")
    ) {
      return null;
    }
    if (
      isNativeLink(node) &&
      (hasUsableNativeHref(node) || attribute(node, "download") !== null)
    ) {
      return null;
    }
    if (attribute(node, "data-mmb-href") !== null) {
      return null;
    }
    if (role === "link") {
      if (!isReplayRoleLink(node, ctx) || !isElementVisible(node, ctx)) {
        return null;
      }
      const fingerprint = buildReplayFingerprint(node, ctx);
      return fingerprint
        ? { element: node, href, native: false, replay: fingerprint }
        : null;
    }
    if (
      hasNonNavigationAction(node, false, ctx) ||
      isNativeLink(node) ||
      CONTROL_NAMES.has(name) ||
      CONTROL_ROLES.has(role || "") ||
      attribute(node, "aria-haspopup") !== null ||
      attribute(node, "aria-expanded") !== null ||
      attribute(node, "data-href") !== null ||
      (!isResource(node) && attribute(node, "href") !== null)
    ) {
      return null;
    }
  }
  return null;
}

export function genericHrefTargetFromEvent(event, ctx = null, options = {}) {
  const nodes = eligibleNodes(event, ctx);
  if (!nodes) {
    return null;
  }
  for (const node of nodes) {
    const name = localName(node);
    const role = attribute(node, "role")?.toLowerCase();
    if (
      name === "textarea" ||
      name === "select" ||
      name === "option" ||
      (name === "input" && attribute(node, "type")?.toLowerCase() !== "button")
    ) {
      return null;
    }
    if (isNativeLink(node) && attribute(node, "download") !== null) {
      return null;
    }
    const target = directTarget(node, ctx, options);
    if (target) {
      return target;
    }
    if (attribute(node, "data-mmb-href") !== null) {
      return null;
    }
    if (hasNonNavigationAction(node, false, ctx)) {
      return null;
    }
    if (
      options.declaredTargets !== false &&
      role === "link" &&
      (node.querySelectorAll || getShadowRoot(node))
    ) {
      const href = uniqueChildDestination(node, ctx);
      if (href) {
        return { element: node, href, native: false };
      }
    }
    const step = pageStepTarget(node, nodes, ctx, options);
    if (step) {
      return step;
    }
    if (
      (isNativeLink(node) && hasUsableNativeHref(node)) ||
      CONTROL_NAMES.has(name) ||
      CONTROL_ROLES.has(role || "") ||
      role === "link" ||
      attribute(node, "aria-haspopup") !== null ||
      attribute(node, "aria-expanded") !== null ||
      attribute(node, "data-href") !== null ||
      (!isResource(node) &&
        attribute(node, "href") !== null &&
        !isNonRouteHashPlaceholder(attribute(node, "href")))
    ) {
      return null;
    }
  }
  return null;
}

export function resolveMiddleClickTarget(event, ctx = null, options = {}) {
  const generic = genericHrefTargetFromEvent(event, ctx, options);
  if (generic) {
    if (generic.native && options.shieldNativeLinks === false) {
      return null;
    }
    return generic;
  }
  const nodes = eligibleNodes(event, ctx);
  if (!nodes || nodes.some(node => attribute(node, "data-mmb-href") !== null)) {
    return null;
  }
  if (typeof options.siteResolver === "function") {
    const siteTarget = options.siteResolver(nodes, ctx);
    if (siteTarget) {
      return siteTarget;
    }
  }
  return roleLinkReplayTarget(nodes, ctx, options);
}

export function isUndeclaredSurface(event, ctx = null, options = {}) {
  const nodes = eligibleNodes(event, ctx);
  if (!nodes?.length) {
    return false;
  }
  if (nodes.some(node => attribute(node, "data-mmb-href") !== null)) {
    return false;
  }
  if (resolveMiddleClickTarget(event, ctx, options)) {
    return false;
  }
  return !nodes.some(
    node =>
      hasNonNavigationAction(node, false, ctx) ||
      (isNativeLink(node) &&
        (hasUsableNativeHref(node) || attribute(node, "download") !== null)) ||
      CONTROL_NAMES.has(localName(node)) ||
      CONTROL_ROLES.has(attribute(node, "role") || "") ||
      attribute(node, "aria-haspopup") !== null ||
      attribute(node, "aria-expanded") !== null
  );
}

export function extractLinkTitleAndText(node) {
  if (!node) {
    return { title: null, linkText: null };
  }
  const title = attribute(node, "title");
  let linkText = null;
  const rawText =
    typeof node.textContent === "string"
      ? node.textContent
      : attribute(node, "aria-label");
  if (typeof rawText === "string") {
    const collapsed = rawText.replace(/\s+/g, " ").trim();
    if (collapsed) {
      linkText =
        collapsed.length > 160
          ? collapsed.slice(0, 159).trimEnd() + "\u2026"
          : collapsed;
    }
  }
  return { title, linkText };
}
