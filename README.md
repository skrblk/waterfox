# Waterfox

```
Browsers are not my area of expertise. This is a bunch of modifications and bugfix attempts.
-> do not interpret this fork as meticulously engineered production software
                                                                 (or do so at your own peril)
```

Waterfox is a customisable browser based on Mozilla Firefox. This fork tracks upstream Waterfox releases with focused changes for large vertical tab trees, multi-window workspaces, lossless branching history, session resilience, and Linux/Wayland behavior.

[Releases](https://github.com/skrblk/waterfox/releases) are named `<upstream>.v.1` (and `.v.1.<N>` for updates on the same base) and carry the changes as a patch series.

## Highlights

### Vertical Tree Tabs & Workspaces

- **Tree-first vertical sidebar by default.** New profiles start with vertical tree tabs on the right, color-coded nesting depth levels, clickable ancestor rails, a floating parent header when scrolling deep subtrees past their root, and level-aligned collapse/expand chevrons (middle-clicking a chevron toggles the branch without closing the tab).
- **Multi-window workspaces with live mirroring.** A horizontal workspace strip gives each workspace a unique persistent ID, tab counter, drag-reorder, wheel scroll, double-click rename, middle-click close, and `Alt+Shift+1..9` / `Alt+Shift+PageUp`/`PageDown` switching. Workspaces can be **moved between windows** or **live-mirrored across multiple windows** simultaneously with independent active tab focuses (without duplicating loaded pages), and right-clicking a workspace provides **Collapse Tabs Recursively**, **Mute Workspace**, and **Disconnect from the Internet**.
- **Tree controls & compact inward-anchored context menu.** Includes sticky tabs anchored to the vertical strip edges independently of pinning, persistent custom tab names, **Move to Existing Window**, explicit **New Child / New Sibling** and **Duplicate as Child / Duplicate as Sibling** actions, direct structural commands (**Promote**, **Indent**, **Flatten**, **Attach Under New Group Tab**), and a compact 5-zone tab context menu clamped inside the viewport and anchored inward from the sidebar.
- **Full tree drag-and-drop.** Supports indented drop-slot previews, cross-window multiselected forest moves, swapping a parent tab under its own descendant, and dropping external Wayland/GTK files and links directly into tree slots.
- **Fine-grained tab placement rules.** Exposes per-trigger attachment policies (`browser.tabs.verticalTabs.tree.autoAttach.*`), configurable automatic group-tab lifetimes, decoupled collapsed-parent closing, and `browser.tabs.disableSwitchToTab`. See [tab controls](waterfox/docs/tab-controls.md).

### Upgraded Native Tab Groups

- **Tab-owned & Sync-safe nested groups.** Native tab groups can attach under a parent tab or nest inside outer groups while degrading cleanly across Firefox Sync. Grouping and ungrouping preserve tree ancestry, and ungrouping a middle tab splits the group in place instead of moving the tab out of position.
- **Scattered membership & URL routing policies.** Groups keep members in their existing strip positions by default, visually mark opener-inherited tabs, and enforce per-group **Blocked** and **Allowed** destination host/URL patterns—including across initial redirects and blank-first opens.
- **Workspace isolation, saved-group panel & extended palette.** Tab groups stay isolated to their owning workspace with a **Move Group to Workspace** submenu. The All-Tabs saved-groups panel adds a stay-open pin toggle and zero-refocus **Open in Workspace**. Seven additional palette colors (**Teal**, **Indigo**, **Magenta**, **Coral**, **Lime**, **Brown**, **Slate**) map perceptually in Oklch to standard 9-color Sync and WebExtension `tabGroups` values.

### Hard-Linked Tabs, Branch Isolation & Safe Tab Closing

- **Hard-linked tabs.** Share one live page across multiple strip, group, split-view, or tree positions; consolidate duplicate tabs onto one document; or unlink an entry into an independent copy.
- **Per-branch site-data isolation.** Isolate a tab and all of its descendants into separate storage contexts without manually managing containers; leaving the isolated branch restores normal contexts. See [tab controls](waterfox/docs/tab-controls.md#isolate-a-branch).
- **Per-site background tab deferral & clean "Always ask" PDF viewing.** Stop middle-clicked background links from loading until you switch to them—configurable with a global default and per-site Allow/Block overrides in **Settings → Tabs**, the address-bar site permissions popup, Page Info, and tab/link/page context menus—while preserving link titles, referrers, and containers without extension discard races. Uncommitted initial loads survive early discarding, and choosing **Open in Waterfox** from an "Always ask" PDF/document prompt opens from a private OS temp folder cleaned on exit instead of saving permanent clutter into `Downloads/`.
- **Closing never wakes unloaded tabs.** Closing the active tab chooses the next tab among already-loaded tabs only (never waking unloaded neighbours and never jumping by position to pinned tabs). See [tab close policy](waterfox/docs/tab-close-policy.md).

### Lossless, Branching Back/Forward History

- **No silent history loss.** Redirect hops, `location.replace`, and `history.replaceState` keep prior entries intact, with a per-tab cap of one billion entries persisted across restarts.
- **Branching navigation trees.** Navigating from an earlier history entry creates a parallel branch instead of discarding forward history. The Back/Forward menu renders an expandable tree with direct entry restoration and branch duplication into another tab. See [history preservation](tools/history-preservation/README.md).

### SessionStore & Storage Resilience

- **Deduplicated, hash-verified recovery checkpoints.** Unloaded and closed tabs store navigation history, form data, scroll state, and session storage in out-of-line compressed files verified by SHA-256 on reuse, with deduplicated icons, principals, and policies. If a clean shutdown session exceeds SpiderMonkey's single-string serialization limit, Waterfox falls back to a compact recovery checkpoint instead of losing the session.
- **Deeper undo & non-destructive recovery.** Raises default undo retention to `256` closed tabs, `16` closed windows, and `6` upgrade backups; restores large workspace sets non-destructively (up to `1,024` workspaces); honors `beforeunload` cancellation across tab, tree, workspace, and privacy-toggle operations; preserves private tabs moved between windows while blocking private-container form-history and page-data leaks; and retries cookie database writes and schema upgrades after disk-full errors.

### Linux & Wayland Platform

- **cgroup v2 process priority partitioning.** Places Waterfox processes into delegated systemd user cgroups (`ui`, `foreground`, `background`, `helpers`) so the parent and GPU processes retain CPU weight and optional `memory.low` protection under heavy background tab load (`dom.ipc.processPriorityManager.linuxCgroups.*`).
- **Wayland HiDPI drag & large-strip smoothness.** Fixes fractional-scale Wayland `dragend` coordinates and cross-DPI window drag anchoring, and batches tree-tab resize, scroll, dragover, fold, and workspace-switch updates onto `requestAnimationFrame` without full-strip reflow storms.

## Documentation

- [Tab controls, placement flags, hard-linked tabs & branch isolation](waterfox/docs/tab-controls.md)
- [Tab close policy (never waking unloaded tabs)](waterfox/docs/tab-close-policy.md)
- [Lossless & branching navigation history](tools/history-preservation/README.md)
- [Workspace move invariants](waterfox/docs/workspace-moves.md)
- [Incremental tree-branch rendering invariants](waterfox/docs/tree-branch-rendering.md)
- [Private form history & page-data boundary notes](waterfox/docs/audits/private-form-history.md) · [Page-data readiness](waterfox/docs/audits/page-data-readiness.md)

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
