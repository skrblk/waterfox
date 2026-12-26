#filter dumbComments emptyLines

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

// Native tree tabs, shown while vertical tabs are on. On by default;
// the master switch lives beside Mozilla's own sidebar.verticalTabs pref.
pref("browser.tabs.verticalTabs.tree.enabled", true);
pref("browser.tabs.verticalTabs.tree.migrated", false);

// How a freshly opened tab joins the tree: 0 always a root, 1 child of its
// opener, 2 sibling of the current tab.
pref("browser.tabs.verticalTabs.tree.autoAttach", 1);

// Per-trigger placement overrides (-1 inherit default, 0 root at end,
// 1 first child, 2 last child, 3 next sibling, 4 last sibling,
// 5 independent root right after the current tree).
pref("browser.tabs.verticalTabs.tree.autoAttach.openedWithOwner", -1);
pref("browser.tabs.verticalTabs.tree.autoAttach.newTabCommand", -1);
pref("browser.tabs.verticalTabs.tree.autoAttach.contextNewTab", -1);
pref("browser.tabs.verticalTabs.tree.autoAttach.duplicated", -1);
pref("browser.tabs.verticalTabs.tree.autoAttach.sameSiteOrphan", -1);
pref("browser.tabs.verticalTabs.tree.autoAttach.openedFromExternal", -1);
pref("browser.tabs.verticalTabs.tree.autoAttach.other", -1);

// Middle-clicking browser chrome items (bookmarks bar/menus/sidebars, history,
// synced tabs, feeds, back/forward/reload) opens the new tab as the first child
// of the currently focused tab, pushing existing children down.
pref("browser.tabs.verticalTabs.tree.middleClickOpenAsFirstChild", true);

pref("browser.tabs.verticalTabs.tree.autoCollapse.onSelect", false);
// Expand a collapsed parent when a tab is attached under it.
pref("browser.tabs.verticalTabs.tree.autoExpand.onAttach", true);

// What happens to children when their parent closes: 0 promote the first
// child, 1 promote them all, 2 close the whole subtree, 3 detach to roots,
// 4 replace the parent with a group tab.
// A collapsed parent always closes its whole subtree unless overridden by
// closeParentBehavior.collapsed (-1 always close subtree, or 0-4).
pref("browser.tabs.verticalTabs.tree.closeParentBehavior", 0);
pref("browser.tabs.verticalTabs.tree.closeParentBehavior.collapsed", -1);

// Whether automatically created group tabs auto-close when emptied.
pref("browser.tabs.verticalTabs.tree.groupTab.temporaryByDefault", true);
// Default closing lifetime for automatically created group tabs:
// 0 never close automatically (neither checkbox checked),
// 1 close when it has no tabs,
// 2 close when one tab remains.
// Parent-close replacement group tabs default to 0 (unchecked).
pref("browser.tabs.verticalTabs.tree.groupTab.lifetimeOnParentClose", 0);
pref("browser.tabs.verticalTabs.tree.groupTab.defaultLifetime", 1);

// Disable switchToTabHavingURI tab reuse/jumping:
// 0 default, 1 disable for about: and moz-extension: pages, 2 disable for all.
pref("browser.tabs.disableSwitchToTab", 0);

pref("browser.tabs.verticalTabs.tree.sticky.activeTab", false);
pref("browser.tabs.verticalTabs.tree.propagateMutedState", true);

// Tree-aware pick of the next selected tab when the active tab closes.
pref("browser.tabs.verticalTabs.tree.successorControl", true);

// A link dropped onto a tab: 0 load in that tab, 1 ask, 2 open as child.
pref("browser.tabs.verticalTabs.tree.dropLinksOnTab", 1);
pref("browser.tabs.verticalTabs.tree.autoGroup.pinnedOpener", true);
pref("browser.tabs.verticalTabs.tree.bookmarks.restoreTree", true);
pref("browser.tabs.verticalTabs.tree.bookmarks.autoGroup", true);
pref("browser.tabs.verticalTabs.tree.expandNativeGroupOnTreeExpand", true);

// Deepest nesting level allowed, -1 for no limit.
pref("browser.tabs.verticalTabs.tree.maxDepth", -1);
// Maximum visual indentation level (does not block logical nesting), -1 for no cap.
pref("browser.tabs.verticalTabs.tree.maxVisualIndentLevel", -1);

// Double click on a tab: 0 collapse or expand, 1 close the tree, 2 nothing.
pref("browser.tabs.verticalTabs.tree.doubleClickBehavior", 0);

// Pixels of indent added per nesting level.
pref("browser.tabs.verticalTabs.tree.indentPx", 16);

// Dropping a parent tab onto one of its own descendants promotes its children
// and attaches only the dragged parent under that descendant (#4360).
pref("browser.tabs.verticalTabs.tree.moveSoloTabOnDropParentToDescendant", true);

// Where a tab dropped onto another tab is inserted among its children:
// 0 first child, 1 last child.
pref("browser.tabs.verticalTabs.tree.insertDroppedTabsAt", 1);

// Keep vertical tree rows stationary during drag instead of sliding them out
// of the way while relying on the indented drop-line and target outline.
pref("browser.tabs.verticalTabs.tree.drag.stationaryStrip", false);

// Defer selecting unloaded/pending tabs from mousedown to mouseup so grabbing
// and dragging an unloaded tab reorders it without waking or network-loading it.
pref("browser.tabs.deferPendingSelectUntilMouseUp", true);

// Sync vertical tab separators across Firefox Sync using a non-routable
// sentinel URL (https://separator.waterfox.invalid/#<id>).
pref("browser.tabs.separators.sync", true);

// Millisecond cooldown ignoring accidental rapid second middle-click tab closes
// when an adjacent tab slides under the cursor (0 disables, clamped 0..2000).
pref("browser.tabs.middleClickCloseDebounceMs", 220);

// Custom vertical tab row height in CSS pixels (0 keeps theme default;
// non-zero values clamp to 18..48, e.g. 22-24 for ultra-compact strips).
pref("browser.tabs.verticalTabs.rowHeightPx", 0);

// Dynamically reclaim leading gutter space when scrolled exclusively into deep
// tree branches (depth >= 2), preserving one indent step and an ancestor jump pill.
pref("browser.tabs.verticalTabs.tree.dynamicViewportOutdent", true);
