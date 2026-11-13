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
tab-isolation-enter =
    .label = Isolate Tab and Children…
    .tooltiptext = Reload this branch with separate site data. Unsaved page state will not be carried across.
tab-isolation-leave =
    .label = Leave Isolation…
    .tooltiptext = Reload this branch in its original site-data context. Unsaved page state will not be carried across.
tab-isolation-prompt-title = Tab Isolation
tab-isolation-enter-prompt = Reload this branch with separate cookies and site storage? Navigation history is retained, but unsaved page state is not carried across. Sites may ask you to sign in again.
tab-isolation-leave-prompt = Reload this branch in its original site-data context? Navigation history is retained, but unsaved page state and isolated site data are not copied across.
tab-isolation-failed = The branch could not be changed: { $reason }
tab-isolation-name = Isolated branch { $id }
