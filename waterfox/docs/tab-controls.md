# Tab controls

## Nested tabs and colored groups

Creating or removing a native colored group retains the tabs' existing tree
parents. A child can belong to a different colored group from its parent without
becoming a top-level tab. Group membership and tree nesting remain distinct.

Dragging a Shift- or Ctrl-selected set of tabs onto the body of a row in
vertical tree tabs attaches all selected branches as children of that tab in
strip order while preserving any internal parent-child structure inside the
selection. Holding `Alt` (or `Ctrl`) while dropping detaches the selected roots
to top level. Cross-window drags preserve both single subtrees and
multiselected forests (canonicalizing overlapping ancestor/descendant
selections into topmost roots), retain sticky state across adoption, and place
the adopted roots directly onto the hovered destination parent or gap in the
target window.

Dragging a parent tab onto the body of one of its own descendants (controlled by
`browser.tabs.verticalTabs.tree.moveSoloTabOnDropParentToDescendant`, enabled by
default) previews swap mode, promotes the parent's children into the parent's
former slot without losing sibling structure, and attaches only the dragged
parent beneath the target descendant. Setting the preference to `false` turns
dropping a parent onto its own descendant into a no-op.

Edge-gap drags in vertical tree tabs display an indented horizontal insertion
line (`data-tree-drop-position` + `--tree-drop-level`) showing the exact target
slot and nesting depth before release, require a full indentation step before
changing depth horizontally, and validate `maxDepth` and `Ctrl`/`Alt` solo-move
modifiers during preview. `browser.tabs.verticalTabs.tree.insertDroppedTabsAt`
selects first (`0`) vs. last (`1`) child insertion on drop,
`browser.tabs.verticalTabs.tree.drag.stationaryStrip` keeps non-dragged rows
stationary during drag, and `browser.tabs.verticalTabs.tree.maxVisualIndentLevel`
caps visual indentation without blocking logical tree depth.

The vertical tree tab context menu also provides direct structural commands:
**Promote Tab Up One Level**, **Indent Under Previous Tab**, **Flatten Tree**
(which works on both root and non-root subtrees for partial flattening), and
**Attach Under New Group Tab** (wrapping the tab or selected branches under a
new permanent internal `TreeTabsGroups` tab).

## Per-trigger placement, group-tab, parent-close, and tab-reuse flags

Fine-grained `about:config` flags restore 6.6-era control over where new tabs
land and how trees behave:

- **Per-trigger attachment (`browser.tabs.verticalTabs.tree.autoAttach.*`):**
  Separate preferences for `openedWithOwner`, `newTabCommand`, `contextNewTab`,
  `duplicated`, `sameSiteOrphan` (gates same-host openerless attachment),
  `openedFromExternal`, and `other` (bookmarks, history, `about:` and extension
  pages). Values: `-1` inherit default, `0` independent root at end, `1` first
  child, `2` last child, `3` next sibling, `4` last sibling, `5` independent
  root immediately after the current tree.
- **Group-tab closing lifetime defaults (`browser.tabs.verticalTabs.tree.groupTab.lifetimeOnParentClose` and `defaultLifetime`):**
  Both Settings (`about:preferences`, under **Browser layout → Tree tabs**) and
  each internal group tab's **Use as default** button configure when automatic
  group tabs close: `0` never automatically (both checkboxes unchecked), `1`
  when the group has no tabs, `2` when one tab remains. Replacement group tabs
  created by closing a parent tab (`closeParentBehavior = 4`) default to `0`
  (unchecked), while other automatic group tabs (pinned openers and bookmark
  folders) default to `1`. Setting
  `browser.tabs.verticalTabs.tree.groupTab.temporaryByDefault` to `false`
  forces all automatically created group tabs to `0`.
- **Collapsed parent close override (`browser.tabs.verticalTabs.tree.closeParentBehavior.collapsed`):**
  Defaults to `-1` (always close the whole collapsed subtree); set to `0`–`4` to
  apply that close policy even when the parent is collapsed.
- **Disable tab-reuse jumping (`browser.tabs.disableSwitchToTab`):** `1` default
  (disable `switchToTabHavingURI`, `openAddonsMgr` EM-ping, and `openPreferences`
  `aOpenNew=false` tab-reuse jumping for `about:` and `moz-extension:` pages so
  Settings, Add-ons, and extension options open locally), `0` upstream Firefox
  behavior, `2` disable tab-reuse jumping for all URLs.

## Colored group membership and rules

The tab-group menu provides two independent group properties:

- **Keep members in their own positions** (`group.noncontiguous`) is checked
  when creating a group in the tab strip. Tabs added to the group stay in place
  and share its header and color. Clear the checkbox to gather them together.
  Existing groups reopen with their saved setting. Interleaved non-member tabs
  keep their strip and tree positions across grouping, collapse/expand, group
  close, undo-close, window adoption, and session restoration. Adding tabs via
  **Add Tab to Group** keeps them in their existing positions, whereas dragging
  tabs onto a scattered group's header moves the dragged tabs right under that
  header while leaving existing scattered members in place. Extracting a middle
  tab from a contiguous group into a scattered group converts the former group
  to scattered mode so its remaining tabs keep their positions.
- **Blocked destinations** (`group.blocklist`) and **Restrict new tabs from this
  group** (`group.strict` + `group.allowlist`, `TabGroupPolicy.sys.mjs`) govern
  only automatic group inheritance when new tabs are opened from inside a group
  (including initial HTTP redirects and blank-first opens such as
  `window.open("", "_blank")`, `form[target="_blank"]`, or opening a blank tab
  from a grouped tab). **Blocked destinations** are always active even when
  strict mode is off, always override allowlist rules, and match both the
  hostname and its subdomains by default (use `=example.com` for exact-host-only
  matching). Intentional group additions—creating a group, **Add Tab to Group**,
  dragging tabs or links onto a group, **New tab in group** on the group menu,
  tab adoption, undo-close, and later in-tab navigation—are unaffected. When
  strict mode is enabled, a populated allowlist admits only matching
  unblocked destinations, a blocklist alone admits unmatched destinations, and
  empty lists place every newly opened tab outside the group.

## Hard-linked tabs

**Copy as Linked Tab** creates another tab entry backed by the same live page
(`BrowsingContext`, JavaScript heap, form state, and navigation history) without
duplicating the document. Selecting a linked entry moves the live page into that
slot; if another entry is simultaneously visible (such as in a split view or
second window), the inactive slot shows an explanatory placeholder with a **Show
Page Here** button.

Selecting two or more compatible tabs and choosing **Link Selected Tabs to This
Page** consolidates the other selected tabs onto the right-clicked tab's live
document while keeping each entry's strip position, group, split view, tree
relationships, sticky state, and custom title. **Break Link (Keep Separate
Copy)** detaches selected entries into independent tabs restored from the shared
session state while keeping the surviving owner's live document running. Closing
one linked entry keeps the page alive (or hands off saved session state when
unloaded) as long as another entry remains.

**Break Link** waits for the live page's latest session state before creating
independent copies. If another operation replaces the family or transfers its
live page while that wait is pending, the command leaves the current family
intact. Run **Break Link** again against the current entries.

## Move to an existing window

The tab context menu's **Move Tab** submenu lists the open browser windows with
their window IDs, total tab counts, and selected tab titles. IDs match the
WebExtensions window IDs and remain valid for that window's lifetime. Counts
include hidden and unloaded tabs. The current window and incompatible private
browsing windows remain listed but cannot be selected as destinations.

Moving a parent includes its descendants, including collapsed descendants.
Multiple selected branches retain their relative order. Pinned tabs stay pinned,
and split views move together. Moving the final tab closes its source window.

## Rename a tab

**Rename Tab…** sets a browser label independent of the page's title. The label
survives navigation, duplication, session restoration, and movement between
windows. **Restore Page Title**, or an empty name, removes the override. Renaming
does not change the page's document title or a bookmark's title. Authentication
prompts can temporarily display their origin in place of a custom name.

## Stick tabs to the edges

In vertical tree tabs, **Stick Tab to Edges** keeps the tab visible when its
ordinary position scrolls above or below the viewport. Several sticky tabs stack
at the corresponding edge over an opaque full-strip backdrop (including leading
tree and group indentation gutters), draw a single divider along the stack edge
facing scrolled content, reserve scroll padding so scrolled-to rows are not
hidden behind the stack, and display a subtle accent outline and pin indicator on
manually stuck tabs without shifting close buttons. This preserves their
positions and relationships in the tree; it does not pin or reorder them.
**Unstick Tab from Edges** restores ordinary scrolling.

Collapsed descendants stay hidden. Native pinned tabs use the pinned area.
Switching to horizontal tabs retains the sticky choices for the next time
vertical tabs are enabled. Sticky state survives session restoration and movement
to another window.

## Isolate a branch

**Isolate Tab and Children…** reloads the branch using separate site data.
Storage contexts are allocated automatically and do not appear in the ordinary
container-management list. Cookies, site storage, workers, and browser-side
cross-tab communication are separated from ordinary tabs and other isolated
branches. Tabs within one isolated branch share that branch's site data; ordinary
and private tabs retain separate storage even when they belong to the same
logical branch.

New tabs and windows opened from the isolated context inherit it. Browser
commands used while an isolated tab is selected also inherit it; an explicitly
chosen different container or a link arriving from an external application keeps
its own context. Moving a tab between windows retains its isolation.

Entering or leaving isolation reloads pages. Navigation history and tab structure
are retained, but form contents, POST bodies, session storage, and script history
state are not copied into the other context. **Leave Isolation…** returns tabs to
their original site-data contexts without copying or merging the isolated data.
An ordinary isolated branch's data remains available for session restoration and
undo-close. Isolation does not change the network address or prevent a server
from associating sessions signed into the same account.
