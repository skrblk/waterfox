# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

tab-controls-rename =
    .label = Rename Tab…
tab-controls-reset-title =
    .label = Restore Page Title
tab-controls-rename-title = Rename Tab
tab-controls-rename-prompt = Enter a name for this tab. Leave it empty to restore the page title.
# $windowId is the browser window ID used by extensions.
# $tabCount includes hidden and unloaded tabs.
tab-controls-window = Window { $windowId } — { $tabCount ->
    [one] 1 tab
   *[other] { $tabCount } tabs
    } — { $title }
tab-controls-window-current = Current window
tab-controls-window-private = Different private browsing mode
tab-controls-window-unavailable = Window cannot accept these tabs
tab-controls-move-failed-title = Could Not Complete Tab Move
tab-controls-move-failed = Some tabs could not be moved or their split view could not be restored. Tabs already transferred remain in the destination window; tabs that were not transferred remain in the source window.
waterfox-tab-context-stick-to-edges =
    .label = Stick Tab to Edges
    .accesskey = k
waterfox-tab-context-unstick-from-edges =
    .label = Unstick Tab from Edges
    .accesskey = k
waterfox-tab-context-stick-selected-to-edges =
    .label = Stick Selected Tabs to Edges
    .accesskey = k
waterfox-tab-context-unstick-selected-from-edges =
    .label = Unstick Selected Tabs from Edges
    .accesskey = k
waterfox-tab-context-outdent-tree =
    .label = Promote Tab Up One Level
waterfox-tab-context-indent-tree =
    .label = Indent Under Previous Tab
waterfox-tab-context-flatten-tree =
    .label = Flatten Tree
waterfox-tab-context-group-under-new-group-tab =
    .label = Attach Under New Group Tab
tab-isolation-enter =
    .label = Isolate Tab and Children…
    .tooltiptext = Reload this branch with separate site data. Unsaved page state will not be carried across.
tab-isolation-leave =
    .label = Leave Isolation…
    .tooltiptext = Reload this branch in its original site-data context. Unsaved page state will not be carried across.
tab-isolation-prompt-title = Tab Isolation
tab-isolation-enter-prompt = Reload this branch with separate cookies and site storage? Navigation history is retained, but unsaved page state is not carried across. Sites may ask you to sign in again.
tab-isolation-leave-prompt = Reload this branch in its original site-data context? Navigation history is retained, but unsaved page state and isolated site data are not copied across.
tab-isolation-enter-linked-prompt = Reload this branch, its linked entries, and their children in all windows with separate cookies and site storage? Navigation history is retained, but unsaved page state is not carried across. Sites may ask you to sign in again.
tab-isolation-leave-linked-prompt = Reload this branch, its linked entries, and their children in all windows in their original site-data contexts? Navigation history is retained, but unsaved page state and isolated site data are not copied across.
tab-isolation-failed = The branch could not be changed: { $reason }
tab-isolation-name = Isolated branch { $id }
linked-tab-copy =
    .label = Copy as Linked Tab
    .tooltiptext = Add another tab entry sharing this live page and its navigation.
linked-tab-consolidate =
    .label = Link Selected Tabs to This Page
    .tooltiptext = Point the selected tabs at this live page while keeping their strip positions.
linked-tab-break =
    .label = Break Link (Keep Separate Copy)
    .tooltiptext = Turn this linked tab into an independent copy of the page.
linked-tab-active-elsewhere = This linked page is active in Window { $window }.
linked-tab-activate-here = Show Page Here
waterfox-tabs-tree-group-parent-close-lifetime-select =
    .label = Close replacement group tabs
    .description = Default closing behavior when a closed parent tab is replaced with a group tab.
waterfox-tabs-tree-group-default-lifetime-select =
    .label = Close other automatic group tabs
    .description = Default closing behavior for group tabs created from pinned openers or bookmark folders.
waterfox-tabs-tree-group-lifetime-option-never =
    .label = Never automatically (leave unchecked)
waterfox-tabs-tree-group-lifetime-option-empty =
    .label = When it has no tabs
waterfox-tabs-tree-group-lifetime-option-single =
    .label = When one tab remains
waterfox-tree-group-save-parent-close-default = Use as default when closing a parent tab
waterfox-tree-group-saved-parent-close-default = Default when closing a parent tab
waterfox-tree-group-save-auto-default = Use as default for automatic group tabs
waterfox-tree-group-saved-auto-default = Default for automatic group tabs
waterfox-tree-workspaces =
    .aria-label = Tab workspaces
waterfox-tree-workspace-add =
    .tooltiptext = New workspace
waterfox-tree-workspace-default-name =
    .label = Workspace 1
    .tooltiptext = Workspace 1
waterfox-tree-workspace-name = Workspace { $number }
waterfox-tree-workspace-rename =
    .label = Rename workspace
waterfox-tree-workspace-move-tab =
    .label = Move current tab here
waterfox-tree-workspace-rename-title = Rename workspace
waterfox-tree-workspace-rename-prompt = Workspace name
