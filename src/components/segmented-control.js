"use strict";

/**
 * attachSegmentedIndicator — 为 iOS 分段控件（Segmented Control）挂载平滑滑动胶囊。
 * 纯 DOM、零框架依赖，在 Obsidian、Web 与独立 App 中均可直接复用。
 * 在无真实布局的 Node 测试宿主中自动安全降级。
 */
function attachSegmentedIndicator(container) {
  if (!container || typeof container.createDiv !== "function") {
    return { sync() {}, dispose() {} };
  }
  container.addClass?.("pnx-seg-control");
  const thumb = container.createDiv({ cls: "pnx-seg-thumb", attr: { "aria-hidden": "true" } });
  let disposed = false;
  let initialized = false;

  const sync = (animate = true) => {
    if (disposed) return;
    const active = container.querySelector?.("button.is-on");
    if (!active || typeof active.offsetWidth !== "number" || active.offsetWidth <= 0) {
      thumb.removeClass?.("is-ready");
      container.removeClass?.("has-thumb");
      return;
    }
    const left = active.offsetLeft || 0;
    const width = active.offsetWidth;
    if (animate && initialized) thumb.addClass?.("is-animated");
    else thumb.removeClass?.("is-animated");
    thumb.style.width = `${width}px`;
    thumb.style.transform = `translateX(${left}px)`;
    thumb.addClass?.("is-ready");
    container.addClass?.("has-thumb");
    initialized = true;
  };

  let observer = null;
  const ResizeObs = container.ownerDocument?.defaultView?.ResizeObserver || globalThis.ResizeObserver;
  if (typeof ResizeObs === "function" && container.nodeType === 1) {
    try {
      observer = new ResizeObs(() => sync(false));
      observer.observe(container);
    } catch (_) {
      observer = null;
    }
  }

  return {
    sync(animate = true) {
      const raf = container.ownerDocument?.defaultView?.requestAnimationFrame;
      if (typeof raf === "function") raf(() => sync(animate));
      else sync(animate);
    },
    dispose() {
      disposed = true;
      observer?.disconnect();
    },
  };
}

module.exports = { attachSegmentedIndicator };
