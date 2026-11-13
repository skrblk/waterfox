# Tab controls

## Nested tabs and colored groups

Creating or removing a native colored group retains the tabs' existing tree
parents. A child can belong to a different colored group from its parent without
becoming a top-level tab. Group membership and tree nesting remain distinct.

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
at the corresponding edge. This preserves their positions and relationships in
the tree; it does not pin or reorder them. **Unstick Tab from Edges** restores
ordinary scrolling.

Collapsed descendants stay hidden. Native pinned tabs use the pinned area.
Switching to horizontal tabs retains the sticky choices for the next time
vertical tabs are enabled. Sticky state survives session restoration and movement
to another window.
