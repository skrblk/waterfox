# Waterfox

```
Browsers are not my area of expertise. This is a bunch of modifications and bugfix attempts.
-> do not interpret this fork as meticulously engineered production software
                                                                 (or do so at your own peril)
```

Personal fork of [Waterfox](https://github.com/BrowserWorks/waterfox) (based on Firefox ESR) with changes for large vertical tab trees, multi-window workspaces, branching navigation history, session recovery, and Linux/Wayland behavior.

[Releases](https://github.com/skrblk/waterfox/releases) are tagged `<upstream>.v.1` (and `.v.1.<N>` for updates on the same base) with a patch file against upstream.

## Main changes

### Vertical tree tabs and workspaces

- Vertical tree tabs on the right by default, with depth colors, ancestor rails, sticky parent headers when scrolling deep branches, automatic deep-branch viewport outdent (`browser.tabs.verticalTabs.tree.dynamicViewportOutdent`), configurable row height (`browser.tabs.verticalTabs.rowHeightPx`), and middle-click on collapse chevrons to toggle a branch.
- Horizontal workspace strip with per-workspace tab counts, drag reordering, keyboard switching (`Alt+Shift+1..9`, `Alt+Shift+PageUp`/`PageDown`), moving or mirroring a workspace across windows, dynamic query workspaces, and per-workspace mute / offline toggles.
- Tree and tab controls: sticky tabs, per-tab colors, custom tab titles, branch focus mode, visual strip separators, structural actions (promote, indent, flatten, reunite descendants), and configurable child/sibling placement. See [tab controls](waterfox/docs/tab-controls.md).
- Drag-and-drop improvements for nested trees, vertical tab groups, cross-window multiselected moves, and external Wayland/GTK drops.

### Tab groups

- Native tab groups can attach under a parent tab or nest inside another group, while staying compatible with Firefox Sync.
- Groups keep members in their current strip positions by default, support per-group allowed/blocked URL rules, stay scoped to their workspace, and can be marked local-only (`group.persistent = false`) so they do not upload to Sync.
- Seven extra group colors (Teal, Indigo, Magenta, Coral, Lime, Brown, Slate) mapped to standard Sync/WebExtension colors when needed.

### Tab behavior and isolation

- **Hard-linked tabs:** show one live page in multiple strip, group, split-view, or tree positions, consolidate duplicates onto one document, or unlink into separate tabs.
- **Branch isolation:** isolate a tab and its descendants into separate storage contexts automatically. See [tab controls](waterfox/docs/tab-controls.md#isolate-a-branch).
- **Background-tab deferral:** optionally defer loading background tabs until selected, globally or per site (by destination or opener host, for same-site, cross-site, or all links), while keeping link titles, referrers, and containers intact.
- **Middle-click and popup handling:** opt-in middle-click handling for custom JS/Shadow-DOM links, configurable middle-click tab-close cooldown (`browser.tabs.middleClickCloseDebounceMs`), protection for user-initiated opens against extension popup blockers, and cleanup of temporary opened documents on exit.
- **Shortcuts and `about:config`:** optional `Ctrl+S` Save Page shortcut disablement (`waterfox.shortcuts.disableSavePage`) while keeping `File -> Save Page As` active, plus value-preserving `about:config` row copy and 1-click JSON/Markdown filtered preference export.
- **Tab closing:** closing a tab moves focus to an already-loaded tab instead of waking unloaded neighbours or jumping to pinned tabs. See [tab close policy](waterfox/docs/tab-close-policy.md).

### Navigation history

- Keeps prior entries across redirects, `location.replace`, and `history.replaceState` across restarts.
- Navigating from an earlier entry creates a branch instead of discarding forward history, accessible from the Back/Forward menu. See [history preservation](tools/history-preservation/README.md).

### Session recovery and storage

- Stores unloaded and closed tab state in out-of-line compressed, hash-verified recovery files with deduplicated icons and metadata, falling back to a recovery checkpoint if a shutdown save exceeds the single-string serialization limit.
- Larger default undo limits (`256` closed tabs, `16` closed windows), `beforeunload` checks across tree and workspace actions, target-URL preservation when newly opened tabs crash before first commit, private-tab preservation when moving between windows (without leaking form history or page data), and cookie database retries on disk-full errors.

### Linux and Wayland

- Optional systemd user cgroup v2 priority scopes (`ui`, `foreground`, `background`, `helpers`) under `dom.ipc.processPriorityManager.linuxCgroups.*`.
- Fractional-scale Wayland drag coordinate fixes and batched tree-strip updates during scrolling, resizing, and workspace switching.

## Documentation

- [Tab controls, placement, hard-linked tabs, and branch isolation](waterfox/docs/tab-controls.md)
- [Tab close policy](waterfox/docs/tab-close-policy.md)
- [History preservation](tools/history-preservation/README.md)
- [Workspace move invariants](waterfox/docs/workspace-moves.md)
- [Tree-branch rendering invariants](waterfox/docs/tree-branch-rendering.md)
- [Private form history](waterfox/docs/audits/private-form-history.md) · [Page-data readiness](waterfox/docs/audits/page-data-readiness.md)

## Building

Waterfox uses the Mozilla build system:

```sh
./mach bootstrap
./mach build
./mach package
./mach test --auto
```

## Resources

- [Waterfox website](https://www.waterfox.net/)
- [Firefox Source Docs](https://firefox-source-docs.mozilla.org/)
