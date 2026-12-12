# Page-data startup and private context boundaries

## Behavior

When page-data collection starts, it asks existing tabs whether their documents
have already loaded. `PageDataChild` now checks the DOM's `readyState` property;
the former `readystate` spelling never recognized an ordinary complete document.
Loaded tabs can report their metadata without requiring another navigation.

The startup loop also skips tabs without a browsing context or current window
global and continues checking the remaining tabs. A missing actor previously
caused a property-access exception and stopped initialization before the idle
observer was registered. Skipping these tabs leaves their lazy browsers unloaded;
their normal document events report readiness if they are loaded later.

## Parent acceptance

Restoring an inactive startup path must preserve private-tab boundaries.
`PageDataService.pageLoaded` now checks the native private-browsing flag and the
existing `PrivateTab._isPrivateBrowser` classifier before requesting metadata.
Private containers and private isolation are rejected even when another ordinary
tab is selected. Missing or disconnected embedders and closing tabs are rejected.

The same checks run again after the asynchronous collection result arrives,
before cache insertion or `page-data` notification. A source that closes,
detaches, moves to a different embedder, or changes privacy while collection is
pending cannot publish that result. The closing-tab check also covers the period
after the last private isolation identity has been removed but before its browser
is detached.

These are assistant-selected bounded failure policies: a late metadata result
is discarded when the source's eligibility changes. The implementation points
are `PageDataService.#canCollectFrom` and the checks around `collectPageData`.
No additional identity store or IPC protocol is introduced. Explicit ordinary
hidden-browser fetches continue to work; `HiddenBrowserManager` attaches their
browser elements before use, and they take the existing hidden-fetch path.

The content-process `PrivateBrowsingUtils.isContentWindowPrivate` helper still
uses the global selected-private-tab preference. This repair protects the
PageData parent acceptance boundary, but does not change that helper, repair
ordinary documents incorrectly suppressed by it, or fix Interactions callers.
The broader finding remains in
[the form-history audit](https://github.com/skrblk/waterfox-personal/blob/ddcaf440a32c54c141d698338bab2974ba45f4ec/waterfox/docs/audits/private-form-history.md).

## Validation and scope

The source checks use baseline
`7f0eed52c20f1e782e8c4d27f03a3c8387f59891` and execute the actual modules with
controlled native adapters:

| Check | Baseline | Repaired |
| --- | ---: | ---: |
| Child readiness dispatch, including loading/private/event/collection controls | 6/7 | 7/7 |
| Parent privacy, teardown, asynchronous state changes and ordinary hidden fetch | 6/16 | 16/16 |
| Startup with loaded, unloaded and missing-window-global tabs; disabled/closed controls | 3/5 | 5/5 |

The browser regression file
`browser/components/pagedata/tests/browser/browser_pagedata_basic.js` adds a
completed-document check through the real actors, ordinary/private-container and
isolation controls, a native private-window control, and a real tab closed while
collection is pending. Native browser tests are **NOT RUN** because this audit
environment has no built Waterfox browser. Existing background-fetch and cache
tests remain part of the relevant native suite:

```sh
./mach test browser/components/pagedata/tests/browser/
```

The JavaScript source checks do not prove native IPC timing, startup ordering or
browser lifecycle behavior. No benchmark or measured performance gain is claimed.
The public repository's inspected child and service sources matched the baseline;
only the private personal repository receives this repair.
