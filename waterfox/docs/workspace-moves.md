# Workspace move invariants

Moving a tab also moves its tree descendants, split-view companions, native group
members, descendant groups, and groups owned by those tabs. Group and tree links
must describe the resulting workspace membership before the next visibility pass.

## Ownership at the workspace boundary

The assistant-selected repair keeps a parent link when the parent moves with the
child or already belongs to the destination workspace. It removes links to native
parent groups, group-owning tabs, and tree parents that remain in another workspace.
Nested links wholly inside the moved set remain intact, including empty descendant
groups. Moving to the current workspace does not flatten existing tree parents.

Keeping a cross-workspace native group link is unsafe: the normal workspace
refresh traverses the old parent's descendant tabs and assigns those tabs back to
its workspace. Keeping a cross-workspace tab owner also leaves the group under a
hidden or collapsed ancestor. Automatically moving that ancestor instead would
expand the selected move into unrelated tabs. The repair therefore cuts only the
links that cross the resulting workspace boundary.

This behavior is implemented in `WorkspaceController.moveTabsToWorkspace` in
`TreeTabsWorkspaces.sys.mjs`. The destination membership check is the revision
point if the product later permits cross-workspace ownership.

## Regression coverage

`browser_tree_tabs_workspaces_hierarchy.js` covers moving one member of a nested
group, retaining nesting inside the moved group, clearing an unmoved tab owner,
moving the owner and group together, preserving same-workspace tree links, and
joining an existing destination group. The tests also check that a later workspace
refresh preserves the move.
