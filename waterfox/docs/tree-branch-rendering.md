# Incremental branch rendering

Branch shading and subtree-ending markers must agree after incremental updates
and a full tree render. An update without a render snapshot is not evidence that
the tab has no branch color or ending marker.

The existing full renderer determines a non-root branch's alternating shade by
its position among sibling branches. Leaf children inherit their parent's shade;
deeper branches select their own shade among their own siblings. A non-root tab
ends a subtree when it is a last child and is either a leaf or collapsed.

## Incremental policy

The assistant-selected repair keeps existing snapshot-derived markers during an
ordinary incremental tab repaint, then refreshes affected sibling neighborhoods
after a tree operation. A reparent or leaf close also refreshes the old parent's
neighborhood, because gaining or losing the last child changes whether that tab
counts as a branch. Split-view wrappers receive their first pane's markers.

Bulk operations collect these neighborhoods in the existing render batch. If a
full render is already required, its snapshot supplies all markers and clears the
pending work. Otherwise, the batch refreshes markers once after the tab updates.
Window teardown discards pending neighborhoods.

This avoids rebuilding a full-window snapshot just to repair two attributes.
Child lists and branch ranks are cached only inside one refresh; no hierarchy
cache survives the operation. Work follows affected sibling neighborhoods and
their immediate children, which can still be large in a broad tree. Other tree
rendering and descendant-tooltip costs are unchanged.

`_updateBranchMetadata` and `_refreshBranchMetadata` in `TreeTabsUI.sys.mjs` are
the incremental implementation. `_buildTreeRenderSnapshot` remains the reference
for full renders. If branch styling rules change, both paths must change together.

## Coverage

The native browser regression checks folding, detaching, sibling movement, leaf
closure, batch coalescing, and exclusion of unrelated roots. Deterministic
production-module fixtures additionally check split-row markers and compare
incremental output with full snapshots across 500 seeded open, close, reparent,
fold, and reorder transitions. These checks establish attribute/model agreement;
native rendering still requires the browser test runtime.
