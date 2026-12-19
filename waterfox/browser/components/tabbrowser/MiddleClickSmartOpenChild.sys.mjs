/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";
import {
  cleanCurrentHttpUrl,
  eventPath,
  extractLinkTitleAndText,
  isUndeclaredSurface,
  isUnsteppablePageControl,
  matchReplayFingerprint,
  resolveHref,
  resolveMiddleClickTarget,
} from "resource:///modules/MiddleClickResolver.sys.mjs";

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  E10SUtils: "resource://gre/modules/E10SUtils.sys.mjs",
});

XPCOMUtils.defineLazyPreferenceGetter(
  lazy,
  "shieldNativeLinks",
  "browser.tabs.middleClickSmartOpen.shieldNativeLinks",
  true
);
XPCOMUtils.defineLazyPreferenceGetter(
  lazy,
  "declaredTargets",
  "browser.tabs.middleClickSmartOpen.declaredTargets",
  true
);
XPCOMUtils.defineLazyPreferenceGetter(
  lazy,
  "pagination",
  "browser.tabs.middleClickSmartOpen.pagination",
  true
);
XPCOMUtils.defineLazyPreferenceGetter(
  lazy,
  "divertScriptedOpen",
  "browser.tabs.middleClickSmartOpen.divertScriptedOpen",
  true
);
XPCOMUtils.defineLazyPreferenceGetter(
  lazy,
  "roleLinkReplay",
  "browser.tabs.middleClickSmartOpen.roleLinkReplay",
  true
);
XPCOMUtils.defineLazyPreferenceGetter(
  lazy,
  "debugLogging",
  "browser.tabs.middleClickSmartOpen.debug",
  false
);

const GESTURE_TTL_MS = 1500;
const DRAG_DISTANCE_PX = 8;
const SYNTHETIC_CLICK_GUARD_MS = 500;
const REPLAY_READY_WAIT_MS = 15000;
const REPLAY_HIDDEN_WAIT_MS = 45000;
const REPLAY_LOAD_WAIT_MS = 300000;
const REPLAY_SETTLE_MS = 500;

const DYNAMIC_EVENTS = [
  "pointermove",
  "mousemove",
  "pointerup",
  "mouseup",
  "dragstart",
  "pointercancel",
  "blur",
  "pagehide",
  "keydown",
];

function sameCarrier(record, target) {
  return Boolean(
    record &&
      target &&
      record.element === target.element &&
      record.href === target.href
  );
}

function isMiddleButton(event) {
  const pointerType = event?.pointerType;
  return (
    event?.button === 1 &&
    (!pointerType || pointerType === "mouse") &&
    (event.buttons & ~4) === 0
  );
}

function pointerMatches(event, current) {
  return (
    !event.type.startsWith("pointer") ||
    current.pointerId === null ||
    typeof event.pointerId !== "number" ||
    event.pointerId === current.pointerId
  );
}

export class MiddleClickSmartOpenChild extends JSWindowActorChild {
  #gesture = null;
  #lastHandled = null;
  #openIntent = null;
  #hintActive = false;
  #dynamicAttached = false;
  #dispatchingUndeclaredEvent = null;
  #navigateGuardActive = false;
  #navigateBubbleCleanup = null;
  #navigateTimeoutId = null;
  #navCancelSandbox = null;
  #navCancelFn = null;
  #pageStepGapReported = false;
  #activeReplayCleanup = null;

  #boundHandleDynamic = event => this.#handleDynamicEvent(event);
  #boundOnNavigate = event => this.#onNavigate(event);

  #now() {
    try {
      return this.contentWindow?.performance?.now?.() ?? Date.now();
    } catch {
      return Date.now();
    }
  }

  #dragCancelPx() {
    try {
      if (typeof Services?.prefs?.getIntPref === "function") {
        const val = Services.prefs.getIntPref(
          "browser.tabs.middleClickSmartOpen.dragCancelPx",
          DRAG_DISTANCE_PX
        );
        if (Number.isFinite(val) && val >= 0) {
          return val;
        }
      }
    } catch {}
    return DRAG_DISTANCE_PX;
  }

  #ctx() {
    return {
      window: this.contentWindow,
      document: this.document,
    };
  }

  #resolverOptions() {
    return {
      shieldNativeLinks: Boolean(lazy.shieldNativeLinks),
      declaredTargets: Boolean(lazy.declaredTargets),
      pagination: Boolean(lazy.pagination),
      roleLinkReplay: Boolean(lazy.roleLinkReplay),
    };
  }

  #chromeEventTarget() {
    return this.docShell?.chromeEventHandler || this.contentWindow;
  }

  #attachDynamicListeners() {
    if (this.#dynamicAttached) {
      return;
    }
    const target = this.#chromeEventTarget();
    if (!target?.addEventListener) {
      return;
    }
    for (const type of DYNAMIC_EVENTS) {
      target.addEventListener(type, this.#boundHandleDynamic, {
        capture: true,
      });
    }
    this.#dynamicAttached = true;
  }

  #detachDynamicListeners() {
    if (!this.#dynamicAttached) {
      return;
    }
    this.#dynamicAttached = false;
    const target = this.#chromeEventTarget();
    if (!target?.removeEventListener) {
      return;
    }
    for (const type of DYNAMIC_EVENTS) {
      try {
        target.removeEventListener(type, this.#boundHandleDynamic, {
          capture: true,
        });
      } catch {}
    }
  }

  #maybeDetachDynamicListeners() {
    const g = this.#liveGesture();
    const intent = this.#liveOpenIntent();
    if (!g && !intent) {
      this.#detachDynamicListeners();
    }
  }

  #suppress(event, preventDefault = true) {
    // CRITICAL GECKO INVARIANT: Never call preventDefault() on pointerdown
    // (triggers MOZ_ASSERT in WidgetEventImpl.cpp on debug builds).
    if (
      preventDefault &&
      event.type !== "pointerdown" &&
      event.cancelable
    ) {
      event.preventDefault();
    }
    event.stopPropagation();
    event.stopImmediatePropagation();
  }

  #liveGesture() {
    if (
      this.#gesture &&
      this.#gesture.phase !== "down" &&
      this.#now() > this.#gesture.expiresAt
    ) {
      this.#gesture = null;
    }
    return this.#gesture;
  }

  #liveOpenIntent() {
    if (
      this.#openIntent &&
      this.#openIntent.phase !== "down" &&
      this.#now() > this.#openIntent.expiresAt
    ) {
      this.#openIntent = null;
    }
    return this.#openIntent;
  }

  #liveLastHandled() {
    if (!this.#lastHandled) {
      return null;
    }
    if (this.#now() > this.#lastHandled.expiresAt) {
      this.#lastHandled = null;
    }
    return this.#lastHandled;
  }

  #markHandled(target) {
    this.#lastHandled = {
      element: target.element,
      href: target.href,
      native: Boolean(target.native),
      expiresAt: this.#now() + SYNTHETIC_CLICK_GUARD_MS,
    };
  }

  #isHandledFollowup(event) {
    const handled = this.#liveLastHandled();
    return Boolean(handled && eventPath(event).includes(handled.element));
  }

  #rememberGesture(target, event) {
    this.#gesture = {
      target,
      pointerId:
        typeof event.pointerId === "number" ? event.pointerId : null,
      downType: event.type,
      startX: event.clientX,
      startY: event.clientY,
      phase: "down",
      dragged: false,
      attempted: false,
      expiresAt: this.#now() + GESTURE_TTL_MS,
    };
    return this.#gesture;
  }

  #sendHint(shiftKey, phase) {
    if (!lazy.divertScriptedOpen) {
      return;
    }
    this.#hintActive = true;
    try {
      this.sendAsyncMessage("MiddleClickSmartOpen:Hint", {
        shiftKey: Boolean(shiftKey),
        phase,
      });
    } catch {}
  }

  #clearHint() {
    if (!this.#hintActive) {
      return;
    }
    this.#hintActive = false;
    try {
      this.sendAsyncMessage("MiddleClickSmartOpen:ClearHint", {});
    } catch {}
  }

  #armNavigateGuard(event) {
    if (!lazy.divertScriptedOpen) {
      return;
    }
    let nav = null;
    try {
      nav = this.contentWindow?.navigation || null;
    } catch {
      nav = null;
    }
    if (!nav || typeof nav.addEventListener !== "function") {
      return;
    }
    this.#disarmNavigateGuard();
    this.#dispatchingUndeclaredEvent = event;
    try {
      nav.addEventListener("navigate", this.#boundOnNavigate, {
        capture: true,
      });
      this.#navigateGuardActive = true;
    } catch {
      this.#dispatchingUndeclaredEvent = null;
      return;
    }

    const chromeTarget = this.#chromeEventTarget();
    const expectedEvent = event;
    const cleanup = () => {
      if (this.#dispatchingUndeclaredEvent === expectedEvent) {
        this.#disarmNavigateGuard();
      }
    };
    if (chromeTarget?.addEventListener) {
      const bubbleListener = bubbleEvent => {
        if (bubbleEvent === expectedEvent) {
          cleanup();
        }
      };
      this.#navigateBubbleCleanup = () => {
        try {
          chromeTarget.removeEventListener(expectedEvent.type, bubbleListener, {
            mozSystemGroup: true,
          });
        } catch {}
      };
      try {
        chromeTarget.addEventListener(expectedEvent.type, bubbleListener, {
          mozSystemGroup: true,
        });
      } catch {
        this.#navigateBubbleCleanup = null;
      }
    }
    // Use a macrotask fallback (NEVER a Promise microtask, which Gecko drains
    // immediately after our capture listener returns before page listeners run!).
    try {
      if (typeof this.contentWindow?.setTimeout === "function") {
        this.#navigateTimeoutId = this.contentWindow.setTimeout(cleanup, 0);
      }
    } catch {}
  }

  #disarmNavigateGuard() {
    this.#dispatchingUndeclaredEvent = null;
    if (this.#navigateTimeoutId !== null) {
      try {
        this.contentWindow?.clearTimeout?.(this.#navigateTimeoutId);
      } catch {}
      this.#navigateTimeoutId = null;
    }
    if (this.#navigateBubbleCleanup) {
      const fn = this.#navigateBubbleCleanup;
      this.#navigateBubbleCleanup = null;
      fn();
    }
    if (this.#navigateGuardActive) {
      this.#navigateGuardActive = false;
      try {
        this.contentWindow?.navigation?.removeEventListener(
          "navigate",
          this.#boundOnNavigate,
          { capture: true }
        );
      } catch {}
    }
  }

  #cancelNavigateEvent(navEvent) {
    // Navigation.cpp dispatches "navigate" with CallerType::NonSystem, which
    // checks mDefaultPreventedByContent rather than mDefaultPreventedByChrome.
    // Cancel via a lazy content-principal Xray sandbox (immune to page CSP and
    // prototype tampering) so nsDocShell::InternalLoad synchronously aborts.
    if (typeof Cu !== "undefined" && typeof Cu.Sandbox === "function") {
      try {
        if (!this.#navCancelFn) {
          this.#navCancelSandbox = Cu.Sandbox(
            this.document?.nodePrincipal || this.contentWindow,
            {
              sandboxPrototype: this.contentWindow,
              wantXrays: true,
            }
          );
          this.#navCancelFn = Cu.evalInSandbox(
            "(function(ev) { ev.preventDefault(); ev.stopImmediatePropagation(); })",
            this.#navCancelSandbox
          );
        }
        this.#navCancelFn(navEvent);
        return;
      } catch {}
    }
    navEvent.preventDefault();
    navEvent.stopImmediatePropagation();
  }

  #onNavigate(navEvent) {
    const activeMouseEvent = this.#dispatchingUndeclaredEvent;
    const intent = this.#liveOpenIntent();
    if (
      !activeMouseEvent ||
      activeMouseEvent.eventPhase === 0 ||
      !intent ||
      intent.phase !== "released"
    ) {
      return;
    }
    if (navEvent.defaultPrevented || navEvent.cancelable === false) {
      return;
    }
    if (
      navEvent.navigationType !== "push" &&
      navEvent.navigationType !== "replace"
    ) {
      return;
    }
    // Only divert cross-document hard navigations; never abort same-document
    // SPA history.pushState calls (which cannot roll back JS heap mutations).
    if (!navEvent.destination || navEvent.destination.sameDocument !== false) {
      return;
    }
    // Never turn POST form submissions or explicit downloads into GET tabs.
    if (navEvent.formData || navEvent.downloadRequest) {
      return;
    }
    const rawUrl = navEvent.destination.url;
    if (typeof rawUrl !== "string" || !rawUrl) {
      return;
    }
    const href = resolveHref(this.document?.documentElement, rawUrl, this.#ctx());
    if (!href || !/^https?:/.test(href)) {
      return;
    }
    if (!this.#isLoadAllowedByPrincipal(href)) {
      return;
    }
    if (
      intent.handledHref &&
      intent.handledHref !== "window.open" &&
      intent.handledHref !== href
    ) {
      return;
    }

    this.#cancelNavigateEvent(navEvent);
    this.#suppress(activeMouseEvent, true);
    this.#clearHint();

    if (!intent.handledHref) {
      intent.handledHref = href;
      this.#markHandled({
        element: intent.origin,
        href,
        native: false,
      });
      this.#sendOpen(href, activeMouseEvent.shiftKey, intent.origin);
    }
  }

  #isLoadAllowedByPrincipal(href) {
    try {
      if (Services.io.extractScheme(href) == "javascript") {
        return false;
      }
      const principal = this.document?.nodePrincipal;
      if (principal) {
        Services.scriptSecurityManager.checkLoadURIStrWithPrincipal(
          principal,
          href
        );
      }
      return true;
    } catch {
      return false;
    }
  }

  #serializeNavigationContext(node) {
    const ownerDoc = node?.ownerDocument || this.document;
    let policyContainer = ownerDoc?.policyContainer || null;
    if (policyContainer) {
      try {
        policyContainer =
          lazy.E10SUtils.serializePolicyContainer(policyContainer);
      } catch {
        policyContainer = null;
      }
    }

    let referrerInfo = null;
    try {
      const ref = Cc["@mozilla.org/referrer-info;1"].createInstance(
        Ci.nsIReferrerInfo
      );
      if (node && typeof node.getAttribute === "function") {
        ref.initWithElement(node);
      } else if (ownerDoc) {
        ref.initWithDocument(ownerDoc);
      }
      referrerInfo = lazy.E10SUtils.serializeReferrerInfo(ref);
    } catch {
      referrerInfo = null;
    }

    const { title, linkText } = extractLinkTitleAndText(node);
    return { policyContainer, referrerInfo, title, linkText };
  }

  #sendOpen(href, shiftKey, node) {
    if (!this.#isLoadAllowedByPrincipal(href)) {
      return;
    }
    const { policyContainer, referrerInfo, title, linkText } =
      this.#serializeNavigationContext(node);
    this.sendAsyncMessage("MiddleClickSmartOpen:Open", {
      href,
      shiftKey: Boolean(shiftKey),
      policyContainer,
      referrerInfo,
      title,
      linkText,
    });
  }

  #sendReplay(target, shiftKey) {
    const cleanUrl = cleanCurrentHttpUrl(this.#ctx());
    if (!cleanUrl || !this.#isLoadAllowedByPrincipal(cleanUrl)) {
      return;
    }
    let parsed;
    try {
      parsed = new URL(cleanUrl);
    } catch {
      return;
    }
    const { policyContainer, referrerInfo, title, linkText } =
      this.#serializeNavigationContext(target.element);
    this.sendAsyncMessage("MiddleClickSmartOpen:Replay", {
      cleanUrl,
      expectedOrigin: parsed.origin,
      expectedPathAndSearch: parsed.pathname + parsed.search,
      expectedHash: parsed.hash || "",
      fingerprint: target.replay,
      shiftKey: Boolean(shiftKey),
      policyContainer,
      referrerInfo,
      title,
      linkText,
    });
  }

  #sendSiteAction(target, shiftKey) {
    if (!this.#isLoadAllowedByPrincipal(target.href)) {
      return;
    }
    let parsed;
    try {
      parsed = new URL(target.href);
    } catch {
      return;
    }
    const { policyContainer, referrerInfo, title, linkText } =
      this.#serializeNavigationContext(target.element);
    this.sendAsyncMessage("MiddleClickSmartOpen:SiteAction", {
      cleanUrl: target.href,
      expectedOrigin: parsed.origin,
      expectedPathAndSearch: parsed.pathname + parsed.search,
      expectedHash: parsed.hash || "",
      siteAction: target.siteAction,
      shiftKey: Boolean(shiftKey),
      policyContainer,
      referrerInfo,
      title,
      linkText,
    });
  }

  #openTarget(target, shiftKey) {
    if (target.siteAction) {
      this.#sendSiteAction(target, shiftKey);
      return;
    }
    if (target.replay) {
      this.#sendReplay(target, shiftKey);
      return;
    }
    this.#sendOpen(target.href, shiftKey, target.element);
  }

  #cancelGesture(event) {
    if (!event.isTrusted) {
      return;
    }
    if (event.type === "blur" && event.target !== this.contentWindow) {
      return;
    }
    const current = this.#liveGesture();
    if (current && pointerMatches(event, current)) {
      const waitingForRelease =
        current.phase === "down" || current.expiresAt === Infinity;
      current.phase = "cancelled";
      current.expiresAt = waitingForRelease
        ? Infinity
        : this.#now() + GESTURE_TTL_MS;
    }
    const intent = this.#liveOpenIntent();
    if (intent && pointerMatches(event, intent)) {
      const waitingForRelease =
        intent.phase === "down" || intent.expiresAt === Infinity;
      intent.phase = "cancelled";
      intent.expiresAt = waitingForRelease
        ? Infinity
        : this.#now() + GESTURE_TTL_MS;
      this.#clearHint();
    }
    this.#disarmNavigateGuard();
  }

  #onMiddleDown(event) {
    if (!event.isTrusted) {
      return;
    }
    if (!isMiddleButton(event)) {
      this.#lastHandled = null;
      this.#cancelGesture(event);
      if (event.button === 1) {
        this.#rememberGesture(null, event).phase = "cancelled";
        this.#attachDynamicListeners();
      }
      return;
    }

    const ctx = this.#ctx();
    const opts = this.#resolverOptions();
    const current = this.#liveGesture();

    if (
      event.type === "mousedown" &&
      current?.phase === "down" &&
      current.downType === "pointerdown"
    ) {
      if (current.target && !current.target.native) {
        this.#suppress(event, true);
      }
      return;
    }

    this.#lastHandled = null;
    this.#disarmNavigateGuard();
    const target = resolveMiddleClickTarget(event, ctx, opts);
    this.#rememberGesture(target, event);
    this.#attachDynamicListeners();

    if (target) {
      this.#openIntent = null;
      this.#clearHint();
      // Do not stopPropagation on pointerdown/mousedown for native links so
      // MMB-drag gesture extensions on window/document still receive down events.
      // For non-native custom targets, pointerdown never preventDefaults while
      // mousedown preventDefault() blocks AutoScroll.
      if (!target.native) {
        this.#suppress(event, true);
      }
      return;
    }

    // Undeclared surface: track open intent for window.open hint + window.navigation diversion.
    if (lazy.divertScriptedOpen && isUndeclaredSurface(event, ctx, opts)) {
      const rawOrigin = event.composedTarget || event.target;
      const origin =
        rawOrigin && typeof rawOrigin.getAttribute !== "function"
          ? rawOrigin.parentElement || rawOrigin.flattenedTreeParentNode || rawOrigin
          : rawOrigin;
      this.#openIntent = {
        origin,
        pointerId:
          typeof event.pointerId === "number" ? event.pointerId : null,
        downType: event.type,
        x: event.clientX,
        y: event.clientY,
        phase: "down",
        shiftKey: Boolean(event.shiftKey),
        expiresAt: this.#now() + GESTURE_TTL_MS,
        handledHref: null,
      };
      this.#sendHint(event.shiftKey, "down");
    } else {
      this.#openIntent = null;
      this.#clearHint();
      if (
        lazy.debugLogging &&
        !this.#pageStepGapReported &&
        isUnsteppablePageControl(event, ctx, opts)
      ) {
        this.#pageStepGapReported = true;
        console.warn(
          "[MiddleClickSmartOpen] Page-step control detected, but the URL has no single whole-number page parameter to step."
        );
      }
    }
  }

  #openAndSuppress(event) {
    if (!isMiddleButton(event)) {
      return;
    }
    if (!event.isTrusted) {
      if (this.#isHandledFollowup(event)) {
        this.#suppress(event, true);
      }
      return;
    }

    const ctx = this.#ctx();
    const opts = this.#resolverOptions();
    const target = resolveMiddleClickTarget(event, ctx, opts);
    let current = this.#liveGesture();

    if (current && !pointerMatches(event, current)) {
      return;
    }
    if (!current) {
      if (!target) {
        this.#handleUndeclaredRelease(event, ctx, opts);
        return;
      }
      if (sameCarrier(this.#liveLastHandled(), target)) {
        this.#suppress(event, true);
        return;
      }
      current = this.#rememberGesture(target, event);
    }

    if (!current.target && !target) {
      if (current.phase !== "cancelled") {
        this.#handleUndeclaredRelease(event, ctx, opts);
      }
      return;
    }

    const finalEvent = event.type === "auxclick" || event.type === "click";
    const dragCancelPx = this.#dragCancelPx();

    if (current.phase === "cancelled" || !sameCarrier(current.target, target)) {
      current.phase = "cancelled";
      current.expiresAt = this.#now() + GESTURE_TTL_MS;
      if (current.target || target) {
        const isNativeDragRelease =
          Boolean(current.dragged) &&
          Boolean(current.target?.native || target?.native) &&
          !finalEvent;
        if (!isNativeDragRelease) {
          this.#suppress(event, true);
        }
      }
      this.#clearHint();
      return;
    }

    if (!target) {
      this.#handleUndeclaredRelease(event, ctx, opts);
      return;
    }

    if (
      Math.hypot(
        event.clientX - current.startX,
        event.clientY - current.startY
      ) > dragCancelPx
    ) {
      current.dragged = true;
      current.phase = "cancelled";
      current.expiresAt = this.#now() + GESTURE_TTL_MS;
      if (!target.native || finalEvent) {
        this.#suppress(event, true);
      }
      return;
    }

    current.phase = "released";
    current.expiresAt = this.#now() + GESTURE_TTL_MS;
    if (current.attempted) {
      this.#suppress(event, true);
      return;
    }

    if (target.native && !finalEvent) {
      // Stop JS listeners from seeing pointerup/mouseup; retain native Gecko auxclick semantics.
      this.#suppress(event, false);
      return;
    }

    const nativeDefault =
      target.native && event.type === "auxclick" && !event.defaultPrevented;
    this.#suppress(event, !nativeDefault);
    current.attempted = true;
    this.#markHandled(target);
    if (!nativeDefault) {
      this.#openTarget(target, event.shiftKey);
    }
  }

  #handleUndeclaredRelease(event, ctx, opts) {
    if (!lazy.divertScriptedOpen) {
      return;
    }
    let intent = this.#liveOpenIntent();
    if (intent && !pointerMatches(event, intent)) {
      return;
    }
    if (!intent && isUndeclaredSurface(event, ctx, opts)) {
      const rawOrigin = event.composedTarget || event.target;
      const origin =
        rawOrigin && typeof rawOrigin.getAttribute !== "function"
          ? rawOrigin.parentElement || rawOrigin.flattenedTreeParentNode || rawOrigin
          : rawOrigin;
      intent = {
        origin,
        pointerId:
          typeof event.pointerId === "number" ? event.pointerId : null,
        downType: event.type,
        x: event.clientX,
        y: event.clientY,
        phase: "down",
        shiftKey: Boolean(event.shiftKey),
        expiresAt: this.#now() + GESTURE_TTL_MS,
        handledHref: null,
      };
      this.#openIntent = intent;
    }
    if (!intent) {
      return;
    }
    const withinDrag =
      Math.hypot(event.clientX - intent.x, event.clientY - intent.y) <=
      this.#dragCancelPx();
    if (
      intent.phase !== "cancelled" &&
      withinDrag &&
      eventPath(event).includes(intent.origin) &&
      isUndeclaredSurface(event, ctx, opts)
    ) {
      intent.phase = "released";
      intent.shiftKey = Boolean(event.shiftKey);
      intent.expiresAt = this.#now() + GESTURE_TTL_MS;
      if (intent.handledHref) {
        this.#suppress(event, true);
        return;
      }
      this.#sendHint(event.shiftKey, "released");
      this.#armNavigateGuard(event);
    } else {
      intent.phase = "cancelled";
      intent.expiresAt = this.#now() + GESTURE_TTL_MS;
      this.#clearHint();
      this.#disarmNavigateGuard();
    }
  }

  #onMove(event) {
    if (!event.isTrusted) {
      return;
    }
    const dragCancelPx = this.#dragCancelPx();
    const current = this.#liveGesture();
    if (
      current &&
      current.phase === "down" &&
      pointerMatches(event, current) &&
      current.target &&
      event.buttons & 4 &&
      Math.hypot(
        event.clientX - current.startX,
        event.clientY - current.startY
      ) > dragCancelPx
    ) {
      current.dragged = true;
      this.#cancelGesture(event);
      return;
    }
    const intent = this.#liveOpenIntent();
    if (
      intent &&
      intent.phase === "down" &&
      pointerMatches(event, intent) &&
      event.buttons & 4 &&
      Math.hypot(event.clientX - intent.x, event.clientY - intent.y) >
        dragCancelPx
    ) {
      this.#cancelGesture(event);
    }
  }

  #handleDynamicEvent(event) {
    switch (event.type) {
      case "pointermove":
      case "mousemove":
        this.#onMove(event);
        break;
      case "pointerup":
      case "mouseup":
        this.#openAndSuppress(event);
        break;
      case "dragstart":
      case "pointercancel":
      case "blur":
      case "pagehide":
        this.#cancelGesture(event);
        this.#maybeDetachDynamicListeners();
        break;
      case "keydown":
        if (event.isTrusted) {
          this.#lastHandled = null;
          this.#clearHint();
          this.#maybeDetachDynamicListeners();
        }
        break;
    }
  }

  handleEvent(event) {
    switch (event.type) {
      case "pointerdown":
      case "mousedown":
        this.#onMiddleDown(event);
        break;
      case "auxclick":
        this.#openAndSuppress(event);
        this.#maybeDetachDynamicListeners();
        break;
      case "click":
        if (event.button === 1) {
          this.#openAndSuppress(event);
          this.#maybeDetachDynamicListeners();
        } else if (!event.isTrusted && this.#isHandledFollowup(event)) {
          this.#suppress(event, true);
        }
        break;
    }
  }

  #hasDirectClickHandler(node) {
    // 1. Framework-agnostic Gecko nsIEventListenerService inspection (works on
    //    vanilla addEventListener, Lit, Svelte, Solid, Angular, jQuery, etc.).
    try {
      const infos = Services.els?.getListenerInfoFor?.(node) || [];
      for (const info of infos) {
        if (!info || info.inSystemEventGroup) {
          continue;
        }
        if (
          info.type === "click" ||
          info.type === "mouseup" ||
          info.type === "pointerup"
        ) {
          return true;
        }
      }
    } catch {}

    // 2. React / Vue / inline handler property check through wrappedJSObject.
    try {
      const exposed = node.wrappedJSObject || node;
      if (typeof exposed.onclick === "function") {
        return true;
      }
      const vue = exposed._vei;
      if (vue && typeof vue.onClick === "function") {
        return true;
      }
      for (const key of Object.keys(exposed)) {
        if (!key.startsWith("__reactProps$")) {
          continue;
        }
        const props = exposed[key];
        if (
          props &&
          (typeof props.onClick === "function" ||
            typeof props.onMouseUp === "function" ||
            typeof props.onPointerUp === "function")
        ) {
          return true;
        }
      }
    } catch {}
    return false;
  }

  #activateReplayElement(node) {
    if (typeof node.click === "function") {
      node.click();
      return;
    }
    const MouseEventCtor = this.contentWindow?.MouseEvent;
    if (
      typeof MouseEventCtor === "function" &&
      typeof node.dispatchEvent === "function"
    ) {
      node.dispatchEvent(
        new MouseEventCtor("click", {
          bubbles: true,
          cancelable: true,
          composed: true,
          button: 0,
        })
      );
    }
  }

  #startReplay(spec) {
    this.#stopActiveReplay();
    const win = this.contentWindow;
    const doc = this.document;
    if (!win || !doc || !spec?.fingerprint) {
      return;
    }
    if (
      win.location?.origin !== spec.expectedOrigin ||
      win.location?.pathname + win.location?.search !==
        spec.expectedPathAndSearch
    ) {
      this.#reportReplayResult("mismatch");
      return;
    }

    const start = this.#now();
    let finished = false;
    let domReadyAt = doc.readyState === "complete" ? this.#now() : null;
    let matchedEl = null;
    let matchedSince = null;
    let observer = null;
    let timer = null;

    const finish = (status = null) => {
      if (finished) {
        return;
      }
      finished = true;
      if (timer !== null) {
        try {
          win.clearInterval(timer);
        } catch {}
        timer = null;
      }
      try {
        observer?.disconnect();
      } catch {}
      observer = null;
      try {
        win.removeEventListener("pointerdown", onCancel, true);
        win.removeEventListener("keydown", onCancel, true);
        win.removeEventListener("pagehide", onPageHide, true);
        win.removeEventListener("load", scan);
        doc.removeEventListener?.("DOMContentLoaded", scan);
        doc.removeEventListener?.("visibilitychange", scan);
      } catch {}
      if (this.#activeReplayCleanup === finish) {
        this.#activeReplayCleanup = null;
      }
      if (status) {
        this.#reportReplayResult(status);
      }
    };

    const onCancel = event => {
      if (event.isTrusted) {
        finish("cancelled");
      }
    };
    const onPageHide = () => {
      finish("pagehide");
    };

    const scan = () => {
      if (finished) {
        return;
      }
      if (
        win.location?.origin !== spec.expectedOrigin ||
        win.location?.pathname + win.location?.search !==
          spec.expectedPathAndSearch
      ) {
        finish("navigated");
        return;
      }
      if (doc.readyState === "complete" && domReadyAt === null) {
        domReadyAt = this.#now();
      }
      if (domReadyAt !== null) {
        const result = matchReplayFingerprint(spec.fingerprint, this.#ctx());
        if (result.status === "unique") {
          if (result.element !== matchedEl) {
            matchedEl = result.element;
            matchedSince = this.#now();
          }
          const ready =
            this.#hasDirectClickHandler(result.element) ||
            (matchedSince !== null &&
              this.#now() - Math.max(domReadyAt, matchedSince) >=
                REPLAY_SETTLE_MS);
          if (ready) {
            const target = result.element;
            finish("activated");
            this.#activateReplayElement(target);
            return;
          }
        } else {
          matchedEl = null;
          matchedSince = null;
        }
        const readyLimit =
          doc.visibilityState === "hidden"
            ? REPLAY_HIDDEN_WAIT_MS
            : REPLAY_READY_WAIT_MS;
        if (this.#now() - domReadyAt > readyLimit) {
          finish("timeout");
          if (lazy.debugLogging) {
            console.warn(
              '[MiddleClickSmartOpen] Could not uniquely activate the middle-clicked role="link" target.'
            );
          }
          return;
        }
      }
      if (this.#now() - start > REPLAY_LOAD_WAIT_MS) {
        finish("timeout");
      }
    };

    this.#activeReplayCleanup = finish;
    if (typeof win.MutationObserver === "function") {
      try {
        observer = new win.MutationObserver(scan);
        observer.observe(doc, {
          subtree: true,
          childList: true,
          attributes: true,
        });
      } catch {
        observer = null;
      }
    }
    timer = win.setInterval(scan, 100);
    win.addEventListener("pointerdown", onCancel, true);
    win.addEventListener("keydown", onCancel, true);
    win.addEventListener("pagehide", onPageHide, true);
    doc.addEventListener?.("DOMContentLoaded", scan, { once: true });
    doc.addEventListener?.("visibilitychange", scan);
    win.addEventListener("load", scan, { once: true });
    scan();
  }

  #stopActiveReplay() {
    if (this.#activeReplayCleanup) {
      const cleanup = this.#activeReplayCleanup;
      this.#activeReplayCleanup = null;
      cleanup(null);
    }
  }

  #reportReplayResult(status) {
    try {
      this.sendAsyncMessage("MiddleClickSmartOpen:ReplayResult", { status });
    } catch {}
  }

  receiveMessage(message) {
    if (message.name === "MiddleClickSmartOpen:HintConsumed") {
      const intent = this.#liveOpenIntent();
      if (intent) {
        intent.handledHref = "window.open";
      }
      this.#hintActive = false;
    } else if (message.name === "MiddleClickSmartOpen:ExecuteReplay") {
      this.#startReplay(message.data);
    }
  }

  didDestroy() {
    this.#stopActiveReplay();
    this.#disarmNavigateGuard();
    this.#detachDynamicListeners();
    if (this.#navCancelSandbox) {
      try {
        Cu.nukeSandbox(this.#navCancelSandbox);
      } catch {}
      this.#navCancelSandbox = null;
      this.#navCancelFn = null;
    }
    this.#gesture = null;
    this.#openIntent = null;
    this.#lastHandled = null;
    this.#hintActive = false;
  }
}
