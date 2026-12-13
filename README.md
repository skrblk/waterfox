# Waterfox

```
Browsers are not my area of expertise. This is a bunch of modifications and bugfix attempts.
-> do not interpret this fork as meticulously engineered production software
                                                                 (or do so at your own peril)
```

Waterfox is a customisable browser based on Mozilla Firefox. This repository contains Mozilla platform code, Waterfox product code, branding, features, packaging, and release files.

## Changes in this fork

This repository is Waterfox with a few changes on top of the upstream
release it tracks. [Releases](https://github.com/skrblk/waterfox/releases) of this fork are
named after the upstream release they are built on plus `.v.1` (and `.v.1.<N>`
for subsequent updates on the same base), and carry the changes as a patch series.

- **In-place tab ungrouping, explicit Child/Sibling creation & duplication, and compact inward-anchored tab context menu.** Ungrouping an interior tab from a contiguous `<tab-group>` splits the group in place instead of moving the tab out of position; the tab context menu splits creation and duplication into explicit **New Child Tab** / **New Sibling Tab** and **Duplicate as Child** / **Duplicate as Sibling** actions; the bottom `+` new-tab button always appends an independent root tab at the end; and `#tabContextMenu` is compacted into a 5-zone tree-first layout clamped to `calc(100vh - 24px)` with inward sidebar anchoring (`start_before` / `end_before`, `flip="slide"`) so it never spills off-monitor.
- **Tab-owned and Sync-safe nested tab groups with HiDPI Wayland drag coalescing and workspace isolation.** Native `<tab-group>` headers attach under parent tabs or nest explicitly inside outer groups while regressing nested metadata cleanly across Sync; HiDPI Wayland drag frames coalesce onto `requestAnimationFrame` with group-chip drop targets; tab groups stay strictly isolated to their owning workspace with a **Move Group to Workspace** action; the All-Tabs saved-groups view adds a stay-open pin toggle and zero-refocus **Open in Workspace** submenu; and vertical tree tabs render 4-phase periodic Oklch depth strata with clickable ancestor lineage rails.
- **Hardened workspaces, private tabs, linked tabs, SessionStore, and page-data boundaries.** Non-destructive entry-by-entry workspace restoration (up to 1,024 workspaces / 256-char names), incremental 1,024-entry LRU gutter-rail eviction, deeper SessionStore undo defaults (`256` closed tabs / `16` closed windows / `6` upgrade backups), complete split-view and group-ownership preservation across workspace moves, parent-boundary rejection of private-container form history and page-data leaks, unload-cancellation safety for private tabs and workspaces, stale-family guards for linked-tab consolidation/unlinking, empty-value snapshot cleanup in `TabStateCache`, and full worker draining in `SessionTabRecords`.
- **Tree-tab resize, scroll, bulk-fold, leaf-close, move, and workspace-switch paths avoid full-strip render storms.** Reads sidebar width directly from `ResizeObserver` entries and only re-renders on `requestAnimationFrame` when the clamped visual indent depth changes, coalesces scroll sticky-edge updates onto `requestAnimationFrame`, scans the tree state to collect sticky tabs, and then sorts and measures the sticky/selected candidate subset, batches `collapseAll`/`expandAll`/recursive-fold/flatten/auto-collapse inside `withFinalTreeRender`, separates sticky-only pending refreshes from full tree re-renders on `TabHide`/`TabShow`, and updates only affected ancestors/siblings instead of all tabs on leaf closes, opens, and moves.
- **Collapsed tree counters keep favicons aligned, bulk expands preserve scroll position, and large context-menu tree closes confirm.** Orders the collapsed descendant count pill after the tab label and before sticky/close controls so favicons stay fixed when folding trees, skips per-tab `scrollIntoView` during bulk expand-all passes, and guards **Close Tree** / **Close Children** with the same 25-tab confirmation prompt used by collapsed close buttons.
- **Tab context menu is reorganized into five visual groups with Move to Workspace and Tree submenus.** Places **Stick Tab to Edges** beside **Pin Tab**, adds a live **Move to Workspace ▸** submenu alongside Groups and Split View, folds non-destructive tree actions into a three-section **Tree ▸** submenu (Structure / Fold / Subtree Actions), moves **Close Tree** and **Close Children** directly beneath **Close Tab**, hides leaf-tab duplicate subtree commands (`Reload/Mute/Unload/Bookmark Tree`) and redundant recursive-fold options, scopes **Indent Under Previous Tab** and **Collapse/Expand All Trees** to the active workspace, normalizes menu separators, and removes the duplicate `popupshown` handler in `TabFeatures`.
- **Workspace strip adds active-pill visibility, cross-workspace isolation, drag/drop, counts, reordering, and shortcuts.** Uses a theme-independent active pill background and accent indicator, hides the raw overflow scrollbar in favor of wheel-scrolling and auto-scroll-into-view, renders per-workspace tab counts, detaches moved child tabs from parents left behind in another workspace, filters hidden-workspace groups out of **Move Tab to Group** and hidden-workspace tabs out of **Close Duplicate Tabs**, skips full-strip `apply()` on single-tab opens/closes, and adds drag-tab-to-workspace/`+`, drag-reorder and **Move workspace left/right**, double-click rename, middle-click close, and `Alt+Shift+1..9` / `Alt+Shift+PageUp`/`PageDown` shortcuts.
- **Workspace switching avoids `O(N²)` reflows and repeated sorting on large tab strips.** Batches workspace hide/show transitions inside `TreeTabsUI.withFinalTreeRender()`, caches per-pass tab membership in `TreeTabsWorkspaces.apply()`, reads non-flushing vertical strip widths in `_updateAllTabs()` / `_updateTab()`, coalesces `TabHide`/`TabShow` sticky-tab refreshes to one frame instead of rebuilding all tabs per event, and defers `ctrlTab` MRU sorting on bulk `TabShow` until `tabList` is read.
- **Workspace strip renders a visible `+` icon and right-click creation entry.** Replaces the Fluent-cleared `label="+"` on `.waterfox-tree-workspace-add` with a theme-aware native `plus.svg` icon, localized `aria-label` / tooltip, hover/active states, and a **New workspace** context-menu item on workspace chips and empty workspace-strip space.
- **Vertical tree-tab `dragover` resolves drop targets in `O(1)` / `O(log N)` without duplicate passes or post-mutation flushes.** Deduplicates `dragover` handling across capture, native drag-and-drop, and outer `#vertical-tabs` listeners, resolves hovered row targets in `O(1)` and flow neighbors via sticky-aware `O(log N)` binary search instead of scanning all tabs, dirty-checks drop attributes before mutating the DOM, and reads non-flushing vertical bounds in `_getDropIndex` and `_getDragTarget`.
- **Sticky-tab rendering reads the existing window state.** Fixes a missing accessor call in `TreeTabsService.getStickyTabs()` that threw a JavaScript exception during sticky-tab updates while tree tabs were enabled.
- **Workspace refreshes preserve the selected pinned tab.** Pinning a tab and opening or closing background tabs keep the pinned page selected; explicitly switching workspaces still selects a tab in the chosen workspace.
- **Workspace menus keep the restored workspace state.** Restoring unchanged workspace names and IDs rebuilds their menu bindings, so renaming a workspace afterward updates and saves the restored workspace.
- **Canceling a page unload preserves its workspace.** Workspace closing checks page `beforeunload` handlers before removing workspace metadata or tabs, so canceling an unsaved-changes prompt—or tabs entering or leaving the workspace while unload checks are pending—leaves the workspace intact.
- **Recovery checkpoints verify and repair damaged tab records after restart.** Before reusing a referenced disk record, the writer decompresses it on demand and verifies its SHA-256 digest, rewriting missing, unreadable, or mismatched records from the available session state while checking valid records once per writer.
- **Vertical tree-tab dragover, tab selection, sticky-tab, and workspace updates avoid full-strip reflows.**
  Reads non-flushing frame bounds and inline `translateY` offsets during `dragover`, replaces `#vertical-tabs:has([data-tree-drop-position])` with a direct `[data-tree-has-drop-slot]` state attribute, skips full-strip hidden/sticky scans on `TabSelect` when `sticky.activeTab` is off or no tabs are sticky, and coalesces burst workspace `apply()` / `render()` passes.
- **External file-manager and link drags into vertical tree tabs show drop highlights and insert at slots.**
  Accepts Wayland/GTK file-manager drags (`Files` / `application/x-moz-file` with `copyMove` actions and `text/uri-list` CRLF payloads), uses window-relative viewport coordinates across the full vertical tab width, previews target-tab outlines and indented between-row drop-slot lines for external files and links, and opens files or links dropped into a tree slot or empty sidebar strip space directly at that tree position.
- **Vertical tree tabs and a right-hand sidebar are enabled by default.**
  New profiles start with the revamped sidebar positioned on the right
  (`sidebar.position_start` = `false`), vertical tabs active
  (`sidebar.verticalTabs` = `true`), and native tree tabs enabled
  (`browser.tabs.verticalTabs.tree.enabled` = `true`).
- **Tab groups offer seven additional palette colors with perceptual Sync and extension mapping.**
  Adds **Teal**, **Indigo**, **Magenta**, **Coral**, **Lime**, **Brown**, and
  **Slate** to the tab-group editor swatches alongside the nine built-in colors,
  and maps extended or custom CSS group colors to their nearest standard
  9-color Sync and WebExtension `tabGroups` counterparts in sRGB-gamut-mapped
  Oklch space (keeping low-chroma tones on `gray`).
- **Vertical tree tabs include a horizontal workspace strip.** Create, rename,
  switch, merge, or close named workspaces inside a browser window without
  closing inactive tab sets or pinned tabs, move a tab together with its tree
  branch and group to another workspace, and keep each tab group within a single
  workspace across window restoration.
- **Tabs inherited into a group are visually distinguished from founding members.**
  Tabs that enter a group automatically through an opener or automatic new-tab
  grouping carry a group-tinted inset marker (`data-group-inherited`) in
  vertical tree tabs, cleared whenever a tab is ungrouped or manually moved to
  another group.
- **Configurable default group-tab closing behavior, unchecked on parent close.**
  Adds Settings controls under **Browser layout → Tree tabs** and a **Use as
  default** button on internal group tabs (`group-tab.xhtml`) for when automatic
  group tabs close (`0` never / leave both checkboxes unchecked, `1` when empty,
  `2` when one tab remains). Group tabs created by closing a parent tab
  (`browser.tabs.verticalTabs.tree.groupTab.lifetimeOnParentClose`) now default
  to `0` (unchecked), while other automatic group tabs
  (`browser.tabs.verticalTabs.tree.groupTab.defaultLifetime`) default to `1`.
- **Dragging tabs onto a scattered group header moves them to the header.**
  Choosing **Add Tab to Group** from the context menu continues to keep tabs in
  their existing strip positions when **Keep members in their own positions**
  is enabled, while dragging a tab or tree branch onto the group's header joins
  the group and moves the dragged tabs directly beneath that header without
  gathering existing scattered members.
- **Per-trigger new-tab attachment, group-tab, collapsed-parent, and tab-reuse flags.**
  Adds `browser.tabs.verticalTabs.tree.autoAttach.{openedWithOwner,newTabCommand,contextNewTab,duplicated,sameSiteOrphan,openedFromExternal,other}`
  supporting independent root, first/last child, next/last sibling, and next-root
  placement; `browser.tabs.verticalTabs.tree.groupTab.temporaryByDefault` to
  disable automatic group-tab dissolution;
  `browser.tabs.verticalTabs.tree.closeParentBehavior.collapsed` to decouple
  collapsed parent closing from whole-subtree deletion; and
  `browser.tabs.disableSwitchToTab` (`0`/`1`/`2`) to prevent Settings and
  extension options from jumping across the tab strip.
- **Direct structural tree commands in the tab context menu.** Right-clicking
  a tab or selection in vertical tree mode exposes **Promote Tab Up One Level**,
  **Indent Under Previous Tab**, **Flatten Tree** (supporting partial flattening
  on non-root branches), and **Attach Under New Group Tab**.
- **Cross-window tree drags preserve multiselected forests and drop directly onto targets.**
  Dragging a single subtree or a Shift-/Ctrl-selected forest into another
  window canonicalizes overlapping selections into topmost roots, preserves
  every subtree's internal hierarchy, collapsed state, and sticky state, and
  attaches the adopted roots directly onto the hovered parent or insertion slot
  in the destination window.
- **Tree-tab drag previews show exact drop slots, respect depth limits, and fix 6.6 migration.**
  Edge-gap drags draw an indented insertion line at the exact target depth,
  require a full indent step before horizontal depth shifts, validate
  `maxDepth` and `Ctrl`/`Alt` solo moves during preview, and add preferences
  for first- vs. last-child drop insertion
  (`browser.tabs.verticalTabs.tree.insertDroppedTabsAt`), stationary-strip
  dragging (`browser.tabs.verticalTabs.tree.drag.stationaryStrip`), and
  visual-only indentation caps
  (`browser.tabs.verticalTabs.tree.maxVisualIndentLevel`). Legacy 6.6 migration
  now translates `treeDoubleClickBehavior` by meaning and maps `maxTreeLevel`
  to the visual cap rather than hard structural `maxDepth`.
- **Parent tabs can be swapped under their own descendants by dragging.**
  Dragging a parent tab onto the body of a child or deeper descendant in
  vertical tree tabs previews a swap target, promotes the parent's children in
  place, and attaches only the dragged parent beneath that descendant
  (`browser.tabs.verticalTabs.tree.moveSoloTabOnDropParentToDescendant`,
  enabled by default).

- **Tree-tab strip updates run in a single pass and coalesce bulk operations.**
  Full strip projection computes tree levels, descendant counts, and subtree
  sound indicators in one linear pass, skips redundant DOM and CSS writes on
  unchanged rows, avoids full repaints when vertical scroll height changes
  without a sidebar width change, and coalesces multi-tab closes and moves into
  a single render pass.
- **Closed tree-tab tracking avoids full closed-tab state clones.** Closing a
  tree branch collects live tab states directly instead of JSON round-tripping
  them, and pruning closed tree sets reads lightweight closed-tab metadata
  summaries instead of deep-cloning every closed tab's history and icons.
- **Oversized sessions fall back to a recovery checkpoint on shutdown.** When a
  clean shutdown session exceeds SpiderMonkey's single-string serialization
  limit, Waterfox writes a compact recovery checkpoint with deduplicated tab
  records instead of failing the final save, prunes stale recovery records, and
  avoids re-serializing the expanded state on startup unless an observer listens
  for `sessionstore-state-read`.
- **Recovery checkpoints compact saved groups, icons, and repeated policies.**
  Closing unloaded tabs and saving tab groups release stale closing markers so
  their histories move out of the hot recovery checkpoint immediately. Large tab
  icons, repeated serialized security policies, and principals are deduplicated
  on disk and shared in memory, and restarts reuse existing record files without
  rewriting them.
- **Recovery saves reuse closed and unloaded tabs’ data.** Waterfox saves their
  navigation history, form data, scroll position and session storage in separate
  compressed files. Later recovery saves reuse those files while the contents
  stay the same. Unloaded tabs keep their place, and closed tabs remain available
  through Undo Close Tab. A clean shutdown writes a self-contained session.
- **Startup release notes follow upstream Waterfox versions.** The changelog
  opens when the profile first advances to a newer upstream Waterfox release.
- **Disk-full cookie writes preserve the database.** Waterfox retries saving
  cookies when space returns. A startup schema upgrade can retry on reopening.
- **Creating a tab group preserves nesting.** Native group membership no
  longer removes a tab's tree parent. Nested relationships also survive
  ungrouping and session restoration.
- **Opening a child from an ungrouped tab keeps it ungrouped.** The last
  descendant can belong to another group. A new child follows that descendant
  in a scattered group, or follows the whole group when its tabs stay together.
- **Tab groups keep their members in place by default and enforce destination blocklists.**
  Creating a group in the tab strip keeps its tabs in place by default; clear
  **Keep members in their own positions** to gather them together. **Blocked
  destinations** prevent matching hostnames (including subdomains unless
  prefixed with `=`) and URL patterns from joining a group when opened from
  inside it—including across initial redirects and blank-first opens—whether or
  not **Restrict new tabs from this group** is enabled, without affecting
  intentional group additions or later in-tab navigation. Strict groups
  additionally keep newly opened tabs outside unless admitted by **Allowed
  destinations**.
- **Tabs can be hard-linked to one live page.** Copy a tab as a linked entry,
  consolidate selected tabs onto one live document, or break a link into an
  independent copy while keeping separate strip, group, split-view, and tree
  positions.
- **Multi-selected tabs can be dragged onto a tab to attach as children.**
  Dragging a Shift- or Ctrl-selected set of tabs onto a vertical tree row
  attaches the selected branches beneath that parent in strip order while
  preserving internal subtrees.
- **Tabs can be named.** Rename a tab independently of the page title; the name
  survives navigation, restoration, duplication, and window moves.
- **Move tabs to an existing window.** The tab context menu lists window IDs,
  tab counts, and titles. Moving a branch preserves its descendants and order.
- **Sticky tabs remain at the vertical strip's edges.** Mark individual tabs or
  a selection without pinning them or changing their tree relationships.
  Manually stuck tabs carry a subtle accent outline and theme-aware pin
  indicator, mask scrolled rows cleanly across full strip width, pad
  scroll-into-view targets, and survive restoration and window moves.
- **Tab branches can have separate site data.** Isolate a tab and its descendants
  without managing containers. New tabs and windows inherit the isolation;
  leaving it returns to the original site-data contexts. See
  [tab controls](waterfox/docs/tab-controls.md) for behavior and reload details.

- **Closing a tab does not restore unloaded tabs.** When the selected tab
  closes, the next tab is chosen among loaded tabs only. When none is left,
  Firefox View or a new tab opens, as explicit unloading already did. A pinned
  tab is never chosen by position when an unpinned tab closes. Details:
  [waterfox/docs/tab-close-policy.md](waterfox/docs/tab-close-policy.md).
- **Tree tabs line up by level.** The disclosure chevron sits in the row's
  start padding instead of a reserved content slot, so a root tab no longer
  moves when it gains or loses children, and parents line up with leaves of
  the same level.
- **Emptied group tabs close after a window restore.** With
  `browser.tabs.verticalTabs.tree.closeParentBehavior` set to 4, a closed
  parent is replaced by a group tab, and the group tab closes once it holds
  one child or none. While a window was restoring (up to ten seconds after it
  opens or is restored) that cleanup was skipped and its request dropped, so
  group tabs emptied in that time, by a bulk close for example, stayed, nested
  ones included, until something else rescanned all group tabs: a tab
  finishing its restore, such as an unloaded tab being selected, or tree tabs
  being turned on. The request is now kept and run once the restore ends.

- **Tree exports preserve pending addresses.** Bookmarking a tree and copying
  its links use the pending session address, including a replaced pending
  state, without loading the tabs.
- **Nested group cleanup preserves promoted children.** Redundant temporary
  groups are removed deepest-first, and their parents count the children
  that remain. Cleanup follows temporary child groups without entering
  unrelated permanent groups.
- **Middle-clicking the tree disclosure keeps the tab open.** Primary clicks
  still collapse or expand the tree, and middle-clicking the ordinary row
  still closes the tab.
- **Tree edits made during the restore guard are saved afterward.** Once all
  restore blockers clear, both window structure and per-tab metadata catch
  up. An unresolved saved snapshot remains protected.
- **Pinned-opener groups retain their position.** Opening related tabs after
  switching tabs appends them after the existing subtree.
- **Group replacements preserve their tree and strip position.** Root groups
  replace the original root slot after pinned tabs. Subgroups preserve
  their first member's slot unless an explicit position is supplied.
- **Automatic group cleanup leaves undo history alone.** Removing redundant
  temporary groups does not add closed-tab entries. Deliberate group
  closes remain undoable.
- **The disclosure context menu opens on its first use.** Right-clicking
  a tree disclosure opens that tab's native context menu before any row
  context menu has been opened, and after the sidebar target is reset.
- **Restore transitions retain catch-up bookkeeping.** Stale saves are
  canceled before manual restoration, and a queued save blocked by a
  closed-tree restore retains its dirty marker. These are defensive
  safeguards; production save loss from those interleavings was not
  reproduced.
- **Creating a group leaves a selected folded group collapsed.** Internal
  chrome pages are excluded from same-site auto-attachment, so a new
  group is not briefly attached under the selected group.
- **Initial requests identify pending tabs without accepting drafts.** New
  group tabs are recognized before their documents load. Tree bookmarks
  and copied links retain an uncommitted first navigation through
  immediate discard, while unsubmitted address-bar drafts do not replace
  the page or pending navigation address.
- **Navigation keeps earlier history.** Redirect hops, replacement navigations
  and state replacements retain their previous entries. New branches keep
  existing forward history. The per-tab cap is one billion entries, and saved
  sessions retain all Back and Forward entries. Details and native regression
  checks: [tools/history-preservation](tools/history-preservation/README.md).
- **Back and Forward retain separate branches.** Navigating from an earlier
  entry creates another continuation without joining or deleting its siblings.
  Back follows the parent; Forward follows the last selected continuation.
  The Back/Forward history menu exposes an expandable tree, with native entry
  restoration and branch duplication into another tab. Relationships survive
  session restoration. Details: [history tree](tools/history-preservation/README.md#branching-history).
- **Private tabs survive a move to a new window.** Moving private container
  tabs, or a tree holding them, to a new window kept none of them: the
  cleanup that drops private tabs left over from a restored session also
  removed the tabs that had just moved in, and opened a new tab when
  nothing else was left. Tabs that arrive from another window are now
  exempt from that cleanup.
- **On Linux, the interface gets its own CPU and memory share.** Process
  priorities, which Linux builds only used for the OOM score, also place
  processes in cgroup v2 groups, inside a scope that the systemd user manager
  delegates to Waterfox at startup: the parent and GPU processes in `ui`,
  content processes in `foreground` or `background`, others in `helpers`.
  `ui` gets a higher `cpu.weight` and a `memory.low`, background content a
  lower `cpu.weight`. `memory.low` only protects as much as the user's slices
  also protect (`MemoryLow=`), so without that only the CPU weights apply.
  Preferences: `dom.ipc.processPriorityManager.linuxCgroups.*`.
- **A tab released where its drag began stays in its window.** A tab drag
  that no target accepted moves the tab, with its tree, to a new window
  unless it ended close to the tab strip. On Wayland a drag released before
  the pointer moved on ends that way, and the position reported for the end
  of such a drag is unreliable: it is the last one inside the window even
  after the pointer went outside, and with fractional scaling it was
  multiplied by the rounded-up scale, which placed every such release far
  from a vertical tab strip on the end side. The tab strip now decides
  from what the window saw of the drag: where the pointer last was, and
  whether it had left the window.
- **The end of a drag without a drop is reported at the window's scale.**
  With fractional scaling on Wayland, `dragend` gave a position multiplied
  by the rounded-up scale (4/3 too far out at 1.5) when nothing had accepted
  the drop. It now uses the scale the window is drawn at.

## Building

Waterfox uses the Mozilla build system. The usual `./mach` entry points apply:

```sh
./mach bootstrap
./mach build
./mach package
./mach test --auto
```

## Contributing

Most Firefox development documentation still applies to this tree. Use the Firefox Source Docs for the shared Mozilla build system, testing tools, and platform code.

## Resources

- [Waterfox website](https://www.waterfox.net/)
- [Firefox Source Docs](https://firefox-source-docs.mozilla.org/)
