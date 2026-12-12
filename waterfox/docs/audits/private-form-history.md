# Private tab form-history persistence

## Repair

Submitted form values are persisted by
`toolkit/components/satchel/FormHistoryParent.sys.mjs`. The desktop parent now
checks the submitting top-level browser with the existing
`PrivateTab._isPrivateBrowser` classifier before writing. This recognizes both
the private container and isolated private contexts, independent of the selected
tab. Native private windows retain their original rejection rule.

A closing tab is rejected while its browser is still connected. This matters
because `PrivateTab` clears the last private isolation identity during
`TabClose`, before animated browser removal finishes. A later identity lookup
alone could then report that closing context as ordinary.

The assistant-selected failure policy also rejects writes when the browsing
context or desktop embedder is missing or the browser is disconnected. Losing
one late autocomplete value is preferable to saving a value whose private
context can no longer be established. Android keeps its native private-browsing
check and does not load the desktop `PrivateTab` module. These choices can be
revised in `FormHistoryParent.#onFormSubmitEntries`.

The submit message returns the existing `FormHistory.update` promise. This lets
native regression tests await actual database completion without changing the
child's asynchronous message protocol.

## Validation

The source regression runner executes the actual `FormHistoryParent` and
`PrivateTab` modules with native dependencies replaced by controlled adapters.
It covers ordinary tabs, ordinary containers, ordinary isolation, background
private containers and private isolation, native private windows, absent and
disconnected contexts, a closing private isolation whose identity has already
been removed, and Android's module boundary. Against the pinned baseline it
passes 7 of 12 cases; with this repair it passes all 12.

The native tasks in
`waterfox/browser/components/privatetab/test/browser/browser_privatetab.js`
use real tabs, actors and form-history storage. They cover background private
contexts, ordinary isolation, an ordinary sender while a private tab is selected,
native private windows, and the final private isolation's actual `TabClose`
event before browser detachment. They are **NOT RUN** in this audit environment:
no built Waterfox browser is available. The source runner does not substitute
for native lifecycle or browser integration validation.

Native validation command:

```sh
./mach test waterfox/browser/components/privatetab/test/browser/browser_privatetab.js
```

## Open finding: content privacy follows global selection

The parent persistence repair does not correct every content-process caller of
`PrivateBrowsingUtils.isContentWindowPrivate`.

At audit baseline
[`7f0eed52c20f1e782e8c4d27f03a3c8387f59891`](https://github.com/skrblk/waterfox-personal/commit/7f0eed52c20f1e782e8c4d27f03a3c8387f59891),
that helper combines the queried window's native private flag with the global
`browser.tabs.selectedTabPrivate` preference. `PrivateTab._updatePrivateUI`
writes the preference on tab selection and window activation. A background
private container can therefore be classified as ordinary while an ordinary tab
is selected. An ordinary content window can likewise be classified as private
while a private tab is selected. Tab selection is not the queried document's
identity.

Inspected callers and their remaining scope:

| Caller | Source behavior | Remaining validation |
| --- | --- | --- |
| `toolkit/components/satchel/FormHistoryChild.sys.mjs` | Checks the helper before sending submitted form values. | The parent blocks private writes after this repair; the child can still omit ordinary submissions when another private tab is selected. Exercise actual background submission and selection changes. |
| `browser/components/places/InteractionsChild.sys.mjs` | Caches the helper's result in `actorCreated` and gates its interaction events with it. | Verify actor creation, subsequent selection changes and the parent persistence boundary with real private and ordinary contexts. |
| `browser/components/pagedata/PageDataChild.sys.mjs` | Caches the result in `actorCreated` and gates document-ready events and collection requests with it. | Verify real actor creation, collection, tab movement, privacy conversion and process changes; inspect the downstream consumers before claiming stored data exposure. |

The helper and these three callers were read from the pinned personal source.
The public repository's inspected copies of `PrivateBrowsingUtils`,
`InteractionsChild` and `PageDataChild` had identical Git blob identities; no
public files or pull requests were changed.

This is an open source-backed classification finding. Native end-to-end effects
for Interactions and PageData are **NOT VERIFIED**. A complete repair needs
authoritative per-context identity available to each consumer, with lifecycle
tests for initial creation, background tabs, window activation, adoption, close,
privacy conversion and process changes. Replacing the preference without that
identity would lose private-container coverage; new shared IPC state has not been
introduced or claimed necessary by this patch.
