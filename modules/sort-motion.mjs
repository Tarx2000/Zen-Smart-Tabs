// Shared motion primitives for Zen Tab Sorting animations.
// Runs in Firefox/Zen browser chrome and unit-test environments.

// Damped native Gecko linear() spring curves (Firefox 112+).
// SPRING_EASE: brisk physical spring with subtle ~1.8% settle overshoot.
export const SPRING_EASE =
  "linear(0, 0.012, 0.045, 0.098, 0.168, 0.251, 0.343, 0.439, 0.535, 0.627, 0.713, 0.789, 0.855, 0.909, 0.952, 0.984, 1.005, 1.016, 1.019, 1.017, 1.012, 1.007, 1.003, 1.001, 1)";

// SETTLE_EASE: critically damped zero-overshoot deceleration for layout shifts,
// opacity cross-fades, and off-screen exits.
export const SETTLE_EASE =
  "linear(0, 0.015, 0.058, 0.123, 0.205, 0.298, 0.396, 0.494, 0.588, 0.674, 0.75, 0.816, 0.87, 0.913, 0.946, 0.97, 0.986, 0.995, 0.999, 1)";

// Zen-aligned enter/exit curves & standard overlay timings.
export const EASE_OUT_EXPO = "cubic-bezier(0.22, 1, 0.36, 1)";
export const EASE_IN_EXIT = "cubic-bezier(0.4, 0, 1, 1)";
export const OVERLAY_ENTER_MS = 180;
export const OVERLAY_EXIT_MS = 150;

const ACTIVE_SORT_ANIMATIONS = new WeakMap();
const ACTIVE_OVERLAY_ANIMATIONS = new WeakMap();

export const prefersReducedMotion = (win = globalThis.window) =>
  Boolean(win?.gReduceMotion || win?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);

/** Distance-adaptive flight duration: clamp(min, 175 + sqrt(dist) * 9, max). */
export const computeFlightDuration = (distPx, { min = 210, max = 420 } = {}) => {
  const dist = Number.isFinite(distPx) ? Math.max(0, distPx) : 0;
  const raw = Math.round(175 + Math.sqrt(dist) * 9);
  return Math.max(min, Math.min(max, raw));
};

const trackNodeAnimation = (registry, node, animation) => {
  if (!node || !animation) return;
  let set = registry.get(node);
  if (!set) {
    set = new Set();
    registry.set(node, set);
  }
  set.add(animation);
};

const untrackNodeAnimation = (registry, node, animation) => {
  const set = registry.get(node);
  if (!set) return;
  set.delete(animation);
  if (set.size === 0) registry.delete(node);
};

export const cancelActiveSortAnimations = (node) => {
  const set = node ? ACTIVE_SORT_ANIMATIONS.get(node) : null;
  if (!set) return;
  ACTIVE_SORT_ANIMATIONS.delete(node);
  for (const animation of set) {
    try { animation?.cancel?.(); } catch {}
  }
};

export const cancelOverlayAnimation = (node) => {
  const entry = node ? ACTIVE_OVERLAY_ANIMATIONS.get(node) : null;
  if (!entry) return;
  ACTIVE_OVERLAY_ANIMATIONS.delete(node);
  entry.cancel();
};

/**
 * Shared cancellation scope for sort presentations.
 * Cancels cleanly on meaningful scroll (> 4px), resize, unload, pointerdown,
 * dragstart, TabMove, TabGroupMoved, ZenWorkspaceChange, AbortSignal, or
 * reduced-motion changes.
 */
export const createPresentationScope = (
  win,
  { container = null, signal, checkActive = null, scrollThreshold = 4 } = {},
) => {
  let resolveInterrupted;
  let frame = null;
  let disposed = false;

  const interrupted = new Promise((done) => {
    resolveInterrupted = done;
  });

  const scope = {
    cancelled: false,
    interrupted,
    cancel: () => {},
    dispose: () => {},
  };

  const stopFrame = () => {
    if (frame != null && typeof win?.cancelAnimationFrame === "function") {
      try { win.cancelAnimationFrame(frame); } catch {}
      frame = null;
    }
  };

  const cancel = () => {
    if (scope.cancelled) return;
    scope.cancelled = true;
    stopFrame();
    resolveInterrupted();
  };
  scope.cancel = cancel;

  const effectiveSignal = signal !== undefined ? signal : win?._zaoSortSession?.controller?.signal;

  // Short-circuit BEFORE attaching any DOM listeners if already aborted/closed/reduced-motion.
  if (effectiveSignal?.aborted || win?.closed || prefersReducedMotion(win)) {
    cancel();
    scope.dispose = () => {
      disposed = true;
    };
    return scope;
  }

  const eventRoot = container || win?.document || null;

  // Snapshot initial scroll offsets on known scrollers (including XUL
  // arrowscrollbox's inner shadow `.scrollbox`) so sub-4px layout reflows
  // do not abort the choreography while real user scroll does.
  const scrollOrigins = new WeakMap();
  const recordScrollOrigin = (el) => {
    if (!el || typeof el.scrollTop !== "number") return;
    if (!scrollOrigins.has(el)) {
      scrollOrigins.set(el, { top: el.scrollTop, left: el.scrollLeft || 0 });
    }
    if (el.scrollbox && el.scrollbox !== el) {
      recordScrollOrigin(el.scrollbox);
    }
  };
  if (container) {
    recordScrollOrigin(container);
    recordScrollOrigin(container.closest?.("arrowscrollbox"));
    try {
      for (const scroller of container.querySelectorAll?.("arrowscrollbox, .zen-library-space-body") || []) {
        recordScrollOrigin(scroller);
      }
    } catch { /* Non-DOM test containers may omit querySelectorAll. */ }
  }

  const onScroll = (event) => {
    if (scrollThreshold <= 0) {
      cancel();
      return;
    }
    const target = event?.target;
    if (!target || typeof target.scrollTop !== "number") {
      cancel();
      return;
    }
    const origin = scrollOrigins.get(target);
    if (!origin) {
      cancel();
      return;
    }
    const dy = Math.abs(target.scrollTop - origin.top);
    const dx = Math.abs((target.scrollLeft || 0) - origin.left);
    if (dy > scrollThreshold || dx > scrollThreshold || (event.isTrusted === false && dx === 0 && dy === 0)) {
      cancel();
    }
  };

  const onMotionChange = (event) => {
    if (event?.matches !== false) cancel();
  };

  const listeners = [];
  const listen = (target, name, handler) => {
    if (!target || typeof target.addEventListener !== "function") return;
    target.addEventListener(name, handler, { capture: true, passive: true });
    listeners.push([target, name, handler]);
  };

  listen(win, "resize", cancel);
  listen(win, "unload", cancel);
  listen(win, "TabMove", cancel);
  listen(win, "TabGroupMoved", cancel);
  listen(win, "ZenWorkspaceChange", cancel);
  listen(eventRoot, "pointerdown", cancel);
  listen(eventRoot, "dragstart", cancel);
  listen(eventRoot, "scroll", onScroll);

  if (effectiveSignal && typeof effectiveSignal.addEventListener === "function") {
    effectiveSignal.addEventListener("abort", cancel, { once: true });
  }

  const motionQuery = win?.matchMedia?.("(prefers-reduced-motion: reduce)") || null;
  if (motionQuery && typeof motionQuery.addEventListener === "function") {
    motionQuery.addEventListener("change", onMotionChange);
  }

  const checkFrame = () => {
    frame = null;
    if (scope.cancelled || disposed) return;
    if (win?.closed || (typeof checkActive === "function" && !checkActive())) {
      cancel();
      return;
    }
    if (typeof win?.requestAnimationFrame === "function") {
      frame = win.requestAnimationFrame(checkFrame);
    }
  };

  if (typeof win?.requestAnimationFrame === "function") {
    frame = win.requestAnimationFrame(checkFrame);
  }

  scope.dispose = () => {
    if (disposed) return;
    disposed = true;
    cancel();
    stopFrame();
    for (const [target, name, handler] of listeners) {
      try { target.removeEventListener(name, handler, true); } catch {}
    }
    listeners.length = 0;
    try { effectiveSignal?.removeEventListener?.("abort", cancel); } catch {}
    try { motionQuery?.removeEventListener?.("change", onMotionChange); } catch {}
  };

  return scope;
};

/**
 * Run a bounded WAAPI animation on `node`.
 * Captures the native Animation object directly from `node.animate(...)` for
 * deterministic `.finished` and `.cancel()` control, cancelling any stale
 * overlapping sort animation on the same node, and falling back to
 * `gZenUIManager.elementAnimate` only when `node.animate` is unavailable.
 */
export const animateSortElement = async (win, node, frames, options = {}, interrupted = null, signal = null) => {
  if (!node || win?.closed || signal?.aborted || prefersReducedMotion(win)) return;

  cancelActiveSortAnimations(node);

  let directAnimation = null;
  let fallbackControls = [];
  let timer = null;
  let onAbort = null;

  try {
    const duration = Number.isFinite(options.duration) ? options.duration : 0;
    const delay = Number.isFinite(options.delay) ? options.delay : 0;

    let finished;
    if (typeof node.animate === "function") {
      directAnimation = node.animate(frames, options);
      trackNodeAnimation(ACTIVE_SORT_ANIMATIONS, node, directAnimation);
      finished = directAnimation?.finished;
    } else {
      const helper = win?.gZenUIManager?.elementAnimate;
      if (typeof helper !== "function") return;
      const previous = new Set(node.getAnimations?.() || []);
      finished = helper.call(win.gZenUIManager, node, frames, options);
      fallbackControls = (node.getAnimations?.() || []).filter((animation) => !previous.has(animation));
      for (const animation of fallbackControls) {
        trackNodeAnimation(ACTIVE_SORT_ANIMATIONS, node, animation);
      }
    }

    const racers = [
      Promise.resolve(finished).catch(() => {}),
      new Promise((resolve) => {
        const setTimer = typeof win?.setTimeout === "function" ? win.setTimeout.bind(win) : setTimeout;
        timer = setTimer(resolve, Math.max(0, delay) + Math.max(0, duration) + 120);
      }),
    ];

    if (interrupted) racers.push(Promise.resolve(interrupted).catch(() => {}));
    if (signal && typeof signal.addEventListener === "function") {
      racers.push(new Promise((resolve) => {
        onAbort = () => resolve();
        if (signal.aborted) resolve();
        else signal.addEventListener("abort", onAbort, { once: true });
      }));
    }

    await Promise.race(racers);
  } catch {
    /* Presentation failure cannot change a completed native mutation. */
  } finally {
    if (timer != null) {
      const clearTimer = typeof win?.clearTimeout === "function" ? win.clearTimeout.bind(win) : clearTimeout;
      clearTimer(timer);
    }
    if (onAbort && signal && typeof signal.removeEventListener === "function") {
      try { signal.removeEventListener("abort", onAbort); } catch {}
    }
    if (directAnimation) {
      untrackNodeAnimation(ACTIVE_SORT_ANIMATIONS, node, directAnimation);
      try { directAnimation.cancel?.(); } catch {}
    }
    for (const animation of fallbackControls) {
      untrackNodeAnimation(ACTIVE_SORT_ANIMATIONS, node, animation);
      try { animation.cancel?.(); } catch {}
    }
  }
};

/**
 * Run a bounded, interruptible WAAPI enter/exit animation on an overlay node
 * (modal, popover, toast, inline confirmation).
 *
 * When `keepFinalFrame` is true (exit animations), the final frame is held via
 * `fill: "forwards"` until the caller removes the element and calls
 * `cancelOverlayAnimation(node)` — eliminating any 1-frame flash before removal.
 */
export const animateOverlay = (
  win,
  node,
  frames,
  {
    duration = OVERLAY_ENTER_MS,
    delay = 0,
    easing = EASE_OUT_EXPO,
    keepFinalFrame = false,
    signal = null,
  } = {},
) => {
  if (!node || win?.closed || signal?.aborted || prefersReducedMotion(win) || typeof node.animate !== "function") {
    return Promise.resolve();
  }

  cancelOverlayAnimation(node);

  const safeDuration = Number.isFinite(duration) ? Math.max(0, duration) : OVERLAY_ENTER_MS;
  const safeDelay = Number.isFinite(delay) ? Math.max(0, delay) : 0;

  let anim = null;
  try {
    anim = node.animate(frames, {
      duration: safeDuration,
      delay: safeDelay,
      easing,
      fill: keepFinalFrame ? "forwards" : "both",
    });
  } catch {
    return Promise.resolve();
  }

  if (!anim) return Promise.resolve();

  const setTimer = typeof win?.setTimeout === "function" ? win.setTimeout.bind(win) : setTimeout;
  const clearTimer = typeof win?.clearTimeout === "function" ? win.clearTimeout.bind(win) : clearTimeout;

  return new Promise((resolve) => {
    let settled = false;
    let timer = null;

    const cleanupListeners = () => {
      if (timer != null) {
        clearTimer(timer);
        timer = null;
      }
      if (signal && typeof signal.removeEventListener === "function") {
        try { signal.removeEventListener("abort", onCancel); } catch {}
      }
    };

    const finish = (cancelAnim) => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      if (ACTIVE_OVERLAY_ANIMATIONS.get(node)?.anim === anim && (!keepFinalFrame || cancelAnim)) {
        ACTIVE_OVERLAY_ANIMATIONS.delete(node);
      }
      if (cancelAnim) {
        try { anim.cancel?.(); } catch {}
      }
      resolve();
    };

    const onCancel = () => finish(true);

    ACTIVE_OVERLAY_ANIMATIONS.set(node, {
      anim,
      cancel: () => {
        try { anim.cancel?.(); } catch {}
        finish(true);
      },
    });

    if (signal && typeof signal.addEventListener === "function") {
      if (signal.aborted) {
        finish(true);
        return;
      }
      signal.addEventListener("abort", onCancel, { once: true });
    }

    timer = setTimer(() => finish(!keepFinalFrame), safeDelay + safeDuration + 90);
    Promise.resolve(anim.finished).then(
      () => finish(!keepFinalFrame),
      () => finish(true),
    );
  });
};
