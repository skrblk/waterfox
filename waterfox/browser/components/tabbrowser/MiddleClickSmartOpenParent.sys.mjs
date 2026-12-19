/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  BackgroundTabDeferral: "resource:///modules/BackgroundTabDeferral.sys.mjs",
  BrowserUtils: "resource://gre/modules/BrowserUtils.sys.mjs",
  E10SUtils: "resource://gre/modules/E10SUtils.sys.mjs",
  PlacesUIUtils: "moz-src:///browser/components/places/PlacesUIUtils.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  TabStateFlusher: "resource:///modules/sessionstore/TabStateFlusher.sys.mjs",
  WebNavigationFrames: "resource://gre/modules/WebNavigationFrames.sys.mjs",
});

const HINT_DOWN_TTL_MS = 5000;
const HINT_RELEASED_TTL_MS = 350;
const HINT_CONSUMED_GUARD_MS = 750;
const REPLAY_LOAD_TIMEOUT_MS = 300000;
const REPLAY_POST_ACTIVATE_COMMIT_WAIT_MS = 5000;

// In-memory parent state: zero disk storage, zero URL hash mutation, GC-safe.
const gMiddleClickHints = new WeakMap();
const gRecentlyConsumedHints = new WeakMap();
const gPendingReplays = new WeakMap();

function isHttpUrl(spec) {
  return typeof spec === "string" && /^https?:\/\//i.test(spec);
}

function stripUrlHash(spec) {
  return typeof spec === "string" ? spec.split("#")[0] : "";
}

function isParentLoadAllowed(wgp, href) {
  if (!wgp || !isHttpUrl(href)) {
    return false;
  }
  if (
    wgp.documentPrincipal &&
    typeof Services?.scriptSecurityManager?.checkLoadURIStrWithPrincipal ===
      "function"
  ) {
    try {
      const flags =
        Ci?.nsIScriptSecurityManager?.DISALLOW_INHERIT_PRINCIPAL ?? 0;
      Services.scriptSecurityManager.checkLoadURIStrWithPrincipal(
        wgp.documentPrincipal,
        href,
        flags
      );
    } catch {
      return false;
    }
  }
  return true;
}

function resolveActorOpenerURI(wgp, browser, fallback = undefined) {
  const browserSpec = browser?.currentURI?.spec || "";
  const principal = wgp?.documentPrincipal;
  if (principal && !principal.isSystemPrincipal && !principal.isNullPrincipal) {
    const pSpec = principal.URI?.spec || "";
    if (/^https?:\/\/|^about:reader\?/i.test(pSpec)) {
      return pSpec;
    }
    const pOrigin = principal.origin || "";
    if (/^https?:\/\//i.test(pOrigin)) {
      if (
        /^https?:\/\//i.test(browserSpec) &&
        (browserSpec === pOrigin || browserSpec.startsWith(`${pOrigin}/`))
      ) {
        return browserSpec;
      }
      return pOrigin;
    }
  }
  return browserSpec || principal?.URI?.spec || fallback;
}

function isActorContextPrivate(wgp, browser, win) {
  const tab = win?.gBrowser?.getTabForBrowser?.(browser);
  return Boolean(
    wgp?.browsingContext?.usePrivateBrowsing ||
      browser?.browsingContext?.usePrivateBrowsing ||
      tab?.hasAttribute?.("waterfox-private-tab") ||
      (win && lazy.PrivateBrowsingUtils.isWindowPrivate(win))
  );
}

function buildOpenLinkParams(actor, browser, data, extra = {}) {
  const wgp = actor.manager;
  const win = browser?.documentGlobal || browser?.ownerGlobal;
  const originAttributes = wgp.documentPrincipal?.originAttributes ?? {};
  const params = {
    charset: browser.characterSet,
    referrerInfo: data.referrerInfo
      ? lazy.E10SUtils.deserializeReferrerInfo(data.referrerInfo)
      : null,
    isContentWindowPrivate: isActorContextPrivate(wgp, browser, win),
    originPrincipal: wgp.documentPrincipal,
    originStoragePrincipal: wgp.documentStoragePrincipal,
    triggeringPrincipal: wgp.documentPrincipal,
    policyContainer: data.policyContainer
      ? lazy.E10SUtils.deserializePolicyContainer(data.policyContainer)
      : null,
    frameID: lazy.WebNavigationFrames.getFrameId(wgp.browsingContext),
    openerBrowser: browser,
    openerURI: resolveActorOpenerURI(wgp, browser, undefined),
    relatedToCurrent: true,
    hasValidUserGestureActivation: true,
    textDirectiveUserActivation: true,
    fromUserChromeAction: true,
    allowInheritPrincipal: false,
    triggeringRemoteType: wgp.domProcess?.remoteType,
    ...extra,
  };

  if (originAttributes.userContextId) {
    params.userContextId = originAttributes.userContextId;
  }

  if (data.title || data.linkText) {
    params.lazyTabTitle = data.title || data.linkText;
  }

  return params;
}

function cleanupReplayJob(browser) {
  const job = gPendingReplays.get(browser);
  if (!job) {
    return;
  }
  gPendingReplays.delete(browser);
  job.destroyed = true;
  if (job.loadTimer !== null && job.win?.clearTimeout) {
    try {
      job.win.clearTimeout(job.loadTimer);
    } catch {}
    job.loadTimer = null;
  }
  if (job.commitTimer !== null && job.win?.clearTimeout) {
    try {
      job.win.clearTimeout(job.commitTimer);
    } catch {}
    job.commitTimer = null;
  }
  if (job.progressListener && browser?.webProgress?.removeProgressListener) {
    try {
      browser.webProgress.removeProgressListener(job.progressListener);
    } catch {}
    job.progressListener = null;
  }
  if (job.tab && job.onTabClose) {
    try {
      job.tab.removeEventListener("TabClose", job.onTabClose);
    } catch {}
    job.onTabClose = null;
  }
  if (job.win?.gBrowser?.tabContainer && job.onTabSelect) {
    try {
      job.win.gBrowser.tabContainer.removeEventListener(
        "TabSelect",
        job.onTabSelect
      );
    } catch {}
    job.onTabSelect = null;
  }
}

async function maybeAutoDiscardReplayTab(job, committedUrl) {
  if (job.destroyed || !job.allowAutoDiscard) {
    return;
  }
  const { win, tab, browser, privateBrowsingId, cleanUrl } = job;
  if (!win || !tab || !browser || tab.closing || win.closed) {
    cleanupReplayJob(browser);
    return;
  }
  if (
    !isHttpUrl(committedUrl) ||
    committedUrl === cleanUrl ||
    tab === win.gBrowser?.selectedTab
  ) {
    return;
  }
  let shouldDefer = false;
  try {
    shouldDefer = Boolean(
      lazy.BackgroundTabDeferral.explainDeferralDecision
        ? lazy.BackgroundTabDeferral.explainDeferralDecision(
            committedUrl,
            job.openerURI || null,
            { privateBrowsingId }
          ).shouldDefer
        : lazy.BackgroundTabDeferral.getSiteRule(committedUrl, {
            privateBrowsingId,
          }).shouldDefer
    );
  } catch {
    shouldDefer = false;
  }
  if (!shouldDefer) {
    cleanupReplayJob(browser);
    return;
  }

  // Stop listening before async flush so re-entrant events do not double-run.
  cleanupReplayJob(browser);

  try {
    if (lazy.TabStateFlusher?.flush) {
      await lazy.TabStateFlusher.flush(browser);
    }
  } catch {}

  if (
    tab.closing ||
    win.closed ||
    tab === win.gBrowser?.selectedTab ||
    browser.currentURI?.spec !== committedUrl
  ) {
    return;
  }

  try {
    win.gBrowser.discardBrowser(tab, true);
  } catch {}
}

function dispatchReplayToBrowser(job) {
  if (job.destroyed || job.activated) {
    return;
  }
  const { browser, messageName, payload } = job;
  const wgp = browser?.browsingContext?.currentWindowGlobal;
  if (!wgp) {
    return;
  }
  const currentSpec = browser.currentURI?.spec || "";
  if (
    job.expectedOrigin &&
    job.expectedPathAndSearch &&
    stripUrlHash(currentSpec) !== job.expectedOrigin + job.expectedPathAndSearch
  ) {
    return;
  }
  if (job.dispatchedWindowGlobalId === wgp.innerWindowId) {
    return;
  }
  job.dispatchedWindowGlobalId = wgp.innerWindowId;
  try {
    const actor = wgp.getActor("MiddleClickSmartOpen");
    actor.sendAsyncMessage(messageName, payload);
  } catch {
    job.dispatchedWindowGlobalId = null;
  }
}

function attachReplayJob(win, tab, browser, jobSpec) {
  cleanupReplayJob(browser);

  const job = {
    ...jobSpec,
    win,
    tab,
    browser,
    destroyed: false,
    activated: false,
    dispatchedWindowGlobalId: null,
    loadTimer: null,
    commitTimer: null,
    progressListener: null,
    onTabClose: null,
    onTabSelect: null,
  };

  job.onTabClose = () => cleanupReplayJob(browser);
  if (tab?.addEventListener) {
    tab.addEventListener("TabClose", job.onTabClose, { once: true });
  }

  job.onTabSelect = () => {
    if (job.activated && win.gBrowser?.selectedTab === tab) {
      cleanupReplayJob(browser);
    }
  };
  win.gBrowser?.tabContainer?.addEventListener?.("TabSelect", job.onTabSelect);

  const progressListener = {
    QueryInterface: ChromeUtils.generateQI([
      "nsIWebProgressListener",
      "nsISupportsWeakReference",
    ]),
    onStateChange(aWebProgress, aRequest, aStateFlags) {
      if (job.destroyed || !aWebProgress?.isTopLevel) {
        return;
      }
      const STATE_STOP = Ci.nsIWebProgressListener.STATE_STOP;
      const STATE_IS_DOCUMENT = Ci.nsIWebProgressListener.STATE_IS_DOCUMENT;
      const STATE_IS_NETWORK = Ci.nsIWebProgressListener.STATE_IS_NETWORK;
      if (
        !job.activated &&
        aStateFlags & STATE_STOP &&
        (aStateFlags & STATE_IS_DOCUMENT || aStateFlags & STATE_IS_NETWORK)
      ) {
        dispatchReplayToBrowser(job);
      }
    },
    onLocationChange(aWebProgress, aRequest, aLocation) {
      if (job.destroyed || !aWebProgress?.isTopLevel) {
        return;
      }
      const committedUrl = aLocation?.spec || browser.currentURI?.spec || "";
      if (job.activated) {
        if (committedUrl && committedUrl !== job.cleanUrl) {
          maybeAutoDiscardReplayTab(job, committedUrl);
        }
      }
    },
    onProgressChange() {},
    onStatusChange() {},
    onSecurityChange() {},
    onContentBlockingEvent() {},
  };

  job.progressListener = progressListener;
  gPendingReplays.set(browser, job);

  try {
    browser.webProgress?.addProgressListener?.(
      progressListener,
      Ci.nsIWebProgress.NOTIFY_STATE_DOCUMENT |
        Ci.nsIWebProgress.NOTIFY_STATE_NETWORK |
        Ci.nsIWebProgress.NOTIFY_LOCATION
    );
  } catch {}

  if (win.setTimeout) {
    job.loadTimer = win.setTimeout(() => {
      if (!job.activated) {
        cleanupReplayJob(browser);
      }
    }, REPLAY_LOAD_TIMEOUT_MS);
  }

  // Handle already-loaded duplicate/instant tabs immediately.
  if (
    browser.currentURI?.spec &&
    stripUrlHash(browser.currentURI.spec) ===
      job.expectedOrigin + job.expectedPathAndSearch &&
    !browser.webProgress?.isLoadingDocument
  ) {
    dispatchReplayToBrowser(job);
  }
}

export class MiddleClickSmartOpenParent extends JSWindowActorParent {
  static recordMiddleClickHint(
    browser,
    { shiftKey = false, phase = "down", actor = null } = {}
  ) {
    if (!browser) {
      return;
    }
    if (phase === "down") {
      gRecentlyConsumedHints.delete(browser);
    }
    const ttl = phase === "released" ? HINT_RELEASED_TTL_MS : HINT_DOWN_TTL_MS;
    gMiddleClickHints.set(browser, {
      shiftKey: Boolean(shiftKey),
      expiresAt: Date.now() + ttl,
      actor,
    });
  }

  static clearMiddleClickHint(browser) {
    if (browser) {
      gMiddleClickHints.delete(browser);
    }
  }

  static consumeMiddleClickHint(browser) {
    if (!browser) {
      return null;
    }
    if (
      !Services.prefs.getBoolPref(
        "browser.tabs.middleClickSmartOpen.enabled",
        true
      ) ||
      !Services.prefs.getBoolPref(
        "browser.tabs.middleClickSmartOpen.divertScriptedOpen",
        true
      )
    ) {
      gMiddleClickHints.delete(browser);
      return null;
    }
    const hint = gMiddleClickHints.get(browser);
    if (!hint) {
      return null;
    }
    gMiddleClickHints.delete(browser);
    if (Date.now() > hint.expiresAt) {
      return null;
    }
    gRecentlyConsumedHints.set(browser, {
      expiresAt: Date.now() + HINT_CONSUMED_GUARD_MS,
    });
    const notifyActor = targetActor => {
      try {
        targetActor?.sendAsyncMessage?.(
          "MiddleClickSmartOpen:HintConsumed",
          {}
        );
      } catch {}
    };
    notifyActor(hint.actor);
    try {
      const topActor =
        browser.browsingContext?.currentWindowGlobal?.getActor?.(
          "MiddleClickSmartOpen"
        );
      if (topActor && topActor !== hint.actor) {
        notifyActor(topActor);
      }
    } catch {}
    return { shiftKey: hint.shiftKey };
  }

  static getPendingReplayForTesting(browser) {
    return gPendingReplays.get(browser) || null;
  }

  #topBrowser() {
    return this.manager?.browsingContext?.top?.embedderElement || null;
  }

  #handleOpen(data) {
    const wgp = this.manager;
    const browser = this.#topBrowser();
    if (!browser || !isParentLoadAllowed(wgp, data?.href)) {
      return;
    }
    const consumed = gRecentlyConsumedHints.get(browser);
    if (consumed) {
      if (Date.now() <= consumed.expiresAt) {
        return;
      }
      gRecentlyConsumedHints.delete(browser);
    }
    const win = browser.documentGlobal || browser.ownerGlobal;
    if (!win || typeof win.openLinkIn !== "function") {
      return;
    }

    const isPrivate = isActorContextPrivate(wgp, browser, win);
    try {
      if (!isPrivate) {
        lazy.PlacesUIUtils.markPageAsFollowedLink(data.href);
      }
    } catch {}

    const where = lazy.BrowserUtils.whereToOpenLink({
      button: 1,
      shiftKey: Boolean(data.shiftKey),
      ctrlKey: false,
      metaKey: false,
      altKey: false,
    });
    if (where == "current") {
      return;
    }

    const params = buildOpenLinkParams(this, browser, data);
    win.openLinkIn(data.href, where, params);
  }

  #handleReplay(data, messageName = "MiddleClickSmartOpen:ExecuteReplay", payload = null) {
    const wgp = this.manager;
    const browser = this.#topBrowser();
    if (!browser || !isParentLoadAllowed(wgp, data?.cleanUrl)) {
      return;
    }
    const win = browser.documentGlobal || browser.ownerGlobal;
    if (!win || !win.gBrowser || typeof win.openLinkIn !== "function") {
      return;
    }

    const where = lazy.BrowserUtils.whereToOpenLink({
      button: 1,
      shiftKey: Boolean(data.shiftKey),
      ctrlKey: false,
      metaKey: false,
      altKey: false,
    });
    if (where == "current") {
      return;
    }

    const cloneSessionStorage = Boolean(
      data?.replayCloneSessionStorage ??
        Services.prefs.getBoolPref(
          "browser.tabs.middleClickSmartOpen.replayCloneSessionStorage",
          false
        )
    );
    const allowAutoDiscard = Services.prefs.getBoolPref(
      "browser.tabs.middleClickSmartOpen.replayAutoDiscard",
      true
    );
    const isPrivate = isActorContextPrivate(wgp, browser, win);
    const privateBrowsingId = isPrivate ? 1 : 0;

    const replayPayload = payload || {
      expectedOrigin: data.expectedOrigin,
      expectedPathAndSearch: data.expectedPathAndSearch,
      expectedHash: data.expectedHash || "",
      fingerprint: data.fingerprint,
    };

    const jobSpec = {
      cleanUrl: data.cleanUrl,
      openerURI: resolveActorOpenerURI(wgp, browser, data.cleanUrl),
      expectedOrigin: data.expectedOrigin,
      expectedPathAndSearch: data.expectedPathAndSearch,
      expectedHash: data.expectedHash || "",
      allowAutoDiscard,
      privateBrowsingId,
      messageName,
      payload: replayPayload,
    };

    const sourceTab = win.gBrowser.getTabForBrowser?.(browser);
    const sourceBaseUrl = stripUrlHash(browser.currentURI?.spec || "");
    const targetBaseUrl = stripUrlHash(data.cleanUrl);
    if (
      cloneSessionStorage &&
      sourceTab &&
      sourceBaseUrl &&
      sourceBaseUrl === targetBaseUrl &&
      typeof win.gBrowser.duplicateTab === "function"
    ) {
      const loadInBackground =
        where == "tab"
          ? Services.prefs.getBoolPref("browser.tabs.loadInBackground", true)
          : !Services.prefs.getBoolPref("browser.tabs.loadInBackground", true);
      const newTab = win.gBrowser.duplicateTab(sourceTab, true, {
        inBackground: loadInBackground,
      });
      const targetBrowser = newTab?.linkedBrowser;
      if (targetBrowser) {
        attachReplayJob(win, newTab, targetBrowser, jobSpec);
      }
      return;
    }

    const params = buildOpenLinkParams(this, browser, data, {
      // Replay tabs must load immediately so the destination child can activate
      // the target element; post-commit auto-discard reclaims RAM afterwards.
      createLazyBrowser: false,
      resolveOnNewTabCreated: targetBrowser => {
        if (!targetBrowser) {
          return;
        }
        const newTab = win.gBrowser.getTabForBrowser?.(targetBrowser);
        attachReplayJob(win, newTab, targetBrowser, jobSpec);
      },
    });
    win.openLinkIn(data.cleanUrl, where, params);
  }

  #handleReplayResult(data) {
    const browser = this.#topBrowser();
    if (!browser) {
      return;
    }
    const job = gPendingReplays.get(browser);
    if (!job) {
      return;
    }
    if (data?.status !== "activated") {
      cleanupReplayJob(browser);
      return;
    }
    job.activated = true;
    if (job.loadTimer !== null && job.win?.clearTimeout) {
      try {
        job.win.clearTimeout(job.loadTimer);
      } catch {}
      job.loadTimer = null;
    }
    if (!job.allowAutoDiscard) {
      cleanupReplayJob(browser);
      return;
    }
    // Check if the URL already committed synchronously during click activation.
    const currentSpec = browser.currentURI?.spec || "";
    if (currentSpec && currentSpec !== job.cleanUrl) {
      maybeAutoDiscardReplayTab(job, currentSpec);
      return;
    }
    if (job.win?.setTimeout) {
      job.commitTimer = job.win.setTimeout(() => {
        // If the URL never changed (pure in-memory SPA view), do NOT discard.
        cleanupReplayJob(browser);
      }, REPLAY_POST_ACTIVATE_COMMIT_WAIT_MS);
    }
  }

  receiveMessage(message) {
    switch (message.name) {
      case "MiddleClickSmartOpen:Open":
        this.#handleOpen(message.data);
        break;
      case "MiddleClickSmartOpen:Hint":
        MiddleClickSmartOpenParent.recordMiddleClickHint(this.#topBrowser(), {
          ...message.data,
          actor: this,
        });
        break;
      case "MiddleClickSmartOpen:ClearHint":
        MiddleClickSmartOpenParent.clearMiddleClickHint(this.#topBrowser());
        break;
      case "MiddleClickSmartOpen:Replay":
        this.#handleReplay(message.data);
        break;
      case "MiddleClickSmartOpen:SiteAction":
        this.#handleReplay(
          message.data,
          "MiddleClickSmartOpen:ExecuteSiteAction",
          {
            expectedOrigin: message.data?.expectedOrigin,
            expectedPathAndSearch: message.data?.expectedPathAndSearch,
            expectedHash: message.data?.expectedHash || "",
            siteAction: message.data?.siteAction,
          }
        );
        break;
      case "MiddleClickSmartOpen:ReplayResult":
        this.#handleReplayResult(message.data);
        break;
    }
  }
}
